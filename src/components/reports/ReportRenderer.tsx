import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { MarkdownRenderer } from '../MarkdownRenderer';
import {
  parseReportMarkdown,
  type ReportBlock,
  type ReportSourceColumnSchema,
} from '../../services/reports/parser';
import {
  loadReportSources,
  type CrossRepoApprovalNeeded,
  type LoadedSourceMeta,
  type MissingSourceAccess,
  type SourceLoadError,
} from '../../services/reports/dataLoader';
import { executeReportQueries, type SqlQueryResult } from '../../services/reports/sqlEngine';
import { syncEngine } from '../../services/syncEngine';
import { ReportKpiGrid } from './ReportKpiGrid';
import { ReportChart } from './ReportChart';
import { ReportDataTable } from './ReportDataTable';

class ReportBlockErrorBoundary extends React.Component<
  { label: string; resetKey: string; children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="my-3 rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
          {this.props.label} failed to render: {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

export interface ReportEngineStatus {
  isCubicReport: boolean;
  loading: boolean;
  totalDurationMs: number;
  sourcesCount: number;
  queriesCount: number;
  loadedMeta: LoadedSourceMeta[];
}

interface ReportRendererProps {
  markdown: string;
  repoFullName?: string;
  defaultBranch?: string;
  refreshNonce?: number;
  onClickIssueRef?: (issueNumber: number) => void;
  onEngineStatus?: (info: ReportEngineStatus) => void;
}

export const ReportRenderer: React.FC<ReportRendererProps> = ({
  markdown,
  repoFullName,
  defaultBranch,
  refreshNonce = 0,
  onClickIssueRef,
  onEngineStatus,
}) => {
  const parsed = useMemo(
    () => parseReportMarkdown(markdown, repoFullName),
    [markdown, repoFullName]
  );

  // Keep callback in a ref so inline arrow callbacks never trigger re-fetch loops
  const onEngineStatusRef = useRef(onEngineStatus);
  onEngineStatusRef.current = onEngineStatus;
  const lastReportKeyRef = useRef<string>('');

  const [needsApproval, setNeedsApproval] = useState<CrossRepoApprovalNeeded[]>([]);
  const [missingAccess, setMissingAccess] = useState<MissingSourceAccess[]>([]);
  const [sourceErrors, setSourceErrors] = useState<SourceLoadError[]>([]);
  const [sourceWarnings, setSourceWarnings] = useState<string[]>([]);
  const [blockedQueries, setBlockedQueries] = useState<Set<string>>(() => new Set());
  const [queryResults, setQueryResults] = useState<Record<string, SqlQueryResult>>({});
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [localReloadTick, setLocalReloadTick] = useState(0);

  const sqlByName = useMemo(() => {
    const map: Record<string, string> = {};
    for (const q of parsed.sqlQueries) map[q.name] = q.sql;
    return map;
  }, [parsed.sqlQueries]);

  // Per-repo Fine-Grained PAT inline connection form state (errors scoped per repo)
  const [tokenInputs, setTokenInputs] = useState<Record<string, string>>({});
  const [savingRepo, setSavingRepo] = useState<string | null>(null);
  const [tokenErrors, setTokenErrors] = useState<Record<string, string | null>>({});
  const [approvingPair, setApprovingPair] = useState<string | null>(null);

  const runPipeline = useCallback(
    async (signal: AbortSignal) => {
      const reportKey = `${repoFullName ?? ''}::${markdown}`;
      const isDifferentReport = lastReportKeyRef.current !== reportKey;
      lastReportKeyRef.current = reportKey;

      // Clear stale results immediately when switching reports, but preserve visible charts on same-report Re-run
      if (isDifferentReport || !parsed.isCubicReport) {
        setNeedsApproval([]);
        setMissingAccess([]);
        setSourceErrors([]);
        setSourceWarnings([]);
        setBlockedQueries(new Set());
        setQueryResults({});
      }
      setFatalError(null);

      if (!parsed.isCubicReport) {
        onEngineStatusRef.current?.({
          isCubicReport: false,
          loading: false,
          totalDurationMs: 0,
          sourcesCount: 0,
          queriesCount: 0,
          loadedMeta: [],
        });
        return;
      }

      onEngineStatusRef.current?.({
        isCubicReport: true,
        loading: true,
        totalDurationMs: 0,
        sourcesCount: parsed.sources.length,
        queriesCount: parsed.sqlQueries.length,
        loadedMeta: [],
      });

      try {
        const loaded = await loadReportSources(parsed.sources, repoFullName, {
          signal,
          queriesSql: parsed.sqlQueries.map((q) => q.sql),
        });
        if (signal.aborted) return;

        setNeedsApproval(loaded.needsApproval);
        setMissingAccess(loaded.missingAccess);
        setSourceErrors(loaded.errors);

        const notices = [...loaded.warnings];

        // Skip executing SQL queries that depend on sources awaiting user approval or a data token
        // so the report stays clean instead of showing noisy "no such table" errors.
        const pendingSourceNames = [
          ...loaded.needsApproval.map((a) => a.sourceName),
          ...loaded.missingAccess.map((m) => m.sourceName),
        ];
        const nextBlocked = new Set<string>();
        const runnableQueries = parsed.sqlQueries.filter((q) => {
          const usesPending = pendingSourceNames.some((src) =>
            new RegExp(`\\b${src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q.sql)
          );
          if (usesPending) {
            nextBlocked.add(q.name);
            return false;
          }
          return true;
        });
        setBlockedQueries(nextBlocked);

        const tableSchemas: Record<string, ReportSourceColumnSchema[]> = {};
        for (const s of parsed.sources) {
          if (s.columns && s.columns.length > 0) {
            tableSchemas[s.name] = s.columns;
          }
        }

        if (runnableQueries.length > 0) {
          const execRes = await executeReportQueries(loaded.tables, runnableQueries, {
            signal,
            tableSchemas,
          });
          if (signal.aborted) return;
          if (execRes.tableErrors) {
            for (const [tbl, msg] of Object.entries(execRes.tableErrors)) {
              notices.push(`Table "${tbl}" failed to load into SQLite: ${msg}`);
            }
          }
          for (const [qName, qRes] of Object.entries(execRes.results)) {
            if (qRes.truncated) {
              notices.push(
                `Query "${qName}" returned more than ${qRes.rows.length.toLocaleString()} rows and was truncated for responsiveness.`
              );
            }
          }
          setSourceWarnings(notices);
          setQueryResults(execRes.results);
          onEngineStatusRef.current?.({
            isCubicReport: true,
            loading: false,
            totalDurationMs: execRes.totalDurationMs,
            sourcesCount: loaded.loadedMeta.length,
            queriesCount: runnableQueries.length,
            loadedMeta: loaded.loadedMeta,
          });
        } else {
          setSourceWarnings(notices);
          setQueryResults({});
          onEngineStatusRef.current?.({
            isCubicReport: true,
            loading: false,
            totalDurationMs: 0,
            sourcesCount: loaded.loadedMeta.length,
            queriesCount: 0,
            loadedMeta: loaded.loadedMeta,
          });
        }
      } catch (err) {
        if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
        setQueryResults({});
        setFatalError(err instanceof Error ? err.message : 'Failed to execute report.');
        onEngineStatusRef.current?.({
          isCubicReport: true,
          loading: false,
          totalDurationMs: 0,
          sourcesCount: 0,
          queriesCount: parsed.sqlQueries.length,
          loadedMeta: [],
        });
      }
    },
    [parsed, repoFullName, markdown]
  );

  useEffect(() => {
    const controller = new AbortController();
    void runPipeline(controller.signal);
    return () => controller.abort();
  }, [runPipeline, refreshNonce, localReloadTick]);

  // Deduplicate cross-repo approval prompts by (reportRepo -> dataRepo)
  const approvalsByPair = useMemo(() => {
    const map = new Map<string, CrossRepoApprovalNeeded[]>();
    for (const a of needsApproval) {
      const key = `${a.reportRepo.toLowerCase()}->${a.dataRepo.toLowerCase()}`;
      const list = map.get(key) ?? [];
      list.push(a);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [needsApproval]);

  // Deduplicate missingAccess by repoFullName so we show one clean connect card per private data repo
  const missingByRepo = useMemo(() => {
    const map = new Map<string, MissingSourceAccess[]>();
    for (const m of missingAccess) {
      const key = m.repoFullName.toLowerCase();
      const list = map.get(key) ?? [];
      list.push(m);
      map.set(key, list);
    }
    return Array.from(map.values());
  }, [missingAccess]);

  const handleApproveCrossRepo = async (pairKey: string, reportRepo: string, dataRepo: string) => {
    setApprovingPair(pairKey);
    try {
      await syncEngine.grantReportSourceAccess(reportRepo, dataRepo);
      setLocalReloadTick((t) => t + 1);
    } finally {
      setApprovingPair(null);
    }
  };

  const handleSaveDataToken = async (targetRepo: string) => {
    const raw = (tokenInputs[targetRepo] ?? '').trim();
    if (!raw) return;
    setSavingRepo(targetRepo);
    setTokenErrors((prev) => ({ ...prev, [targetRepo]: null }));
    try {
      await syncEngine.saveReportDataToken(targetRepo, raw);
      // Also record explicit cross-repo consent so the report loads immediately in one step
      if (repoFullName && repoFullName.toLowerCase() !== targetRepo.toLowerCase()) {
        await syncEngine.grantReportSourceAccess(repoFullName, targetRepo);
      }
      setTokenInputs((prev) => ({ ...prev, [targetRepo]: '' }));
      setLocalReloadTick((t) => t + 1);
    } catch (err) {
      setTokenErrors((prev) => ({
        ...prev,
        [targetRepo]: err instanceof Error ? err.message : 'Failed to save data token.',
      }));
    } finally {
      setSavingRepo(null);
    }
  };

  if (!parsed.isCubicReport) {
    return (
      <MarkdownRenderer
        markdown={markdown}
        repoFullName={repoFullName}
        defaultBranch={defaultBranch}
        onClickIssueRef={onClickIssueRef}
      />
    );
  }

  const allNotices = [...parsed.warnings, ...sourceWarnings];
  const resetKey = `${repoFullName ?? ''}::${markdown.length}::${localReloadTick}::${refreshNonce}`;

  return (
    <div className="space-y-3">
      {/* Cross-repo data source consent prompt (prevents untrusted Discussions from reading other repos silently) */}
      {approvalsByPair.map(([pairKey, entries]) => {
        const first = entries[0];
        return (
          <div
            key={pairKey}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-2.5"
          >
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 mt-0.5">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Approve cross-repository data access
                </div>
                <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                  Reports in <code className="font-mono-tabular">{first.reportRepo}</code> want to
                  read data from <code className="font-mono-tabular">{first.dataRepo}</code>.
                  Approve once to allow reports in this repository to load data from{' '}
                  <code className="font-mono-tabular">{first.dataRepo}</code>.
                </p>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  Paths requested:{' '}
                  {entries.map((e) => (
                    <code key={e.sourceName} className="font-mono-tabular mr-2">
                      {e.path}
                    </code>
                  ))}
                  · Visualizations using this data will render once approved.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={approvingPair === pairKey}
                onClick={() =>
                  void handleApproveCrossRepo(pairKey, first.reportRepo, first.dataRepo)
                }
                className="px-3 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12.5px] font-medium disabled:opacity-40 cursor-pointer"
              >
                {approvingPair === pairKey ? 'Approving…' : `Approve & Load ${first.dataRepo}`}
              </button>
            </div>
          </div>
        );
      })}

      {/* Inline per-repo Fine-Grained PAT connect card when a private data repo returns 401/403/404 */}
      {missingByRepo.map((entries) => {
        const first = entries[0];
        const repoKey = first.repoFullName;
        const val = tokenInputs[repoKey] ?? '';
        const repoError = tokenErrors[repoKey];
        return (
          <div
            key={repoKey}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 mt-0.5">
                <KeyRound className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Connect data repo <code className="font-mono-tabular">{repoKey}</code>
                </div>
                <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                  Cubic intentionally does not request repository source-code access on its main GitHub App.
                  {first.hadDedicatedToken
                    ? ' Your saved token for this repository was rejected or could not find the path.'
                    : ' To load private report data from this repo, create a GitHub Fine-Grained token scoped strictly to '}
                  {!first.hadDedicatedToken && (
                    <>
                      <code className="font-mono-tabular">{repoKey}</code> with{' '}
                      <strong>Contents: Read-only</strong> and paste it below.
                    </>
                  )}
                </p>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  Paths requested:{' '}
                  {entries.map((e) => (
                    <code key={e.sourceName} className="font-mono-tabular mr-2">
                      {e.path}
                    </code>
                  ))}
                  · Visualizations using this data will render once approved.
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="password"
                autoComplete="off"
                aria-label={`GitHub Fine-Grained token for ${repoKey}`}
                value={val}
                onChange={(e) =>
                  setTokenInputs((prev) => ({ ...prev, [repoKey]: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && val.trim()) {
                    void handleSaveDataToken(repoKey);
                  }
                }}
                placeholder="github_pat_…"
                className="flex-1 min-w-[220px] px-3 py-1.5 text-[12.5px] rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-primary)] font-mono-tabular placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                disabled={!val.trim() || savingRepo === repoKey}
                onClick={() => void handleSaveDataToken(repoKey)}
                className="px-3 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12.5px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                {savingRepo === repoKey ? 'Saving…' : 'Save & Load'}
              </button>
              <a
                href="https://github.com/settings/personal-access-tokens/new"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)]"
              >
                Create token on GitHub
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="text-[11px] text-[var(--text-muted)]">
              Stored locally in your browser&apos;s IndexedDB only (never sent to Cubic servers, never embedded in Discussions, and automatically cleared when you sign out). Manage anytime in Settings.
            </div>
            {repoError && <div className="text-[12px] text-[var(--danger)]">{repoError}</div>}
          </div>
        );
      })}

      {/* Parse warnings / source errors / fatal errors */}
      {(allNotices.length > 0 || sourceErrors.length > 0 || fatalError) && (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-[12px] text-[var(--warning-fg)] space-y-1">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            Report notices
          </div>
          {fatalError && <div>{fatalError}</div>}
          {allNotices.map((w, idx) => (
            <div key={`w-${idx}`}>{w}</div>
          ))}
          {sourceErrors.map((e, idx) => (
            <div key={`e-${idx}`}>
              Source <code className="font-mono-tabular">{e.sourceName}</code> ({e.repoFullName}/{e.path}): {e.message}
            </div>
          ))}
        </div>
      )}

      {/* Render blocks in document order, pairing consecutive width: half charts/tables into 2-column rows */}
      {(() => {
        const isBlockedBlock = (b: ReportBlock): boolean => {
          if (blockedQueries.size === 0) return false;
          if (b.kind === 'sql') return blockedQueries.has(b.name);
          if (b.kind === 'kpi') {
            return b.items.length > 0 && b.items.every((item) => blockedQueries.has(item.query));
          }
          if (b.kind === 'chart' && b.config) return blockedQueries.has(b.config.query);
          if (b.kind === 'table' && b.config) return blockedQueries.has(b.config.query);
          return false;
        };

        const isHalfVisual = (b: ReportBlock) =>
          !isBlockedBlock(b) &&
          ((b.kind === 'chart' && b.config?.width === 'half') ||
            (b.kind === 'table' && b.config?.width === 'half'));

        const renderBlock = (block: ReportBlock, compactMargin = false): React.ReactNode => {
          if (isBlockedBlock(block)) return null;
          if (block.kind === 'markdown') {
            return (
              <MarkdownRenderer
                key={block.id}
                markdown={block.content}
                repoFullName={repoFullName}
                defaultBranch={defaultBranch}
                onClickIssueRef={onClickIssueRef}
              />
            );
          }

          if (block.kind === 'sql') {
            const res = queryResults[block.name];
            // Keep the document clean: successful SQL definitions are inspectable via the </>
            // icon on each visualization; only surface inline cards here if a query errored.
            if (!res?.error) return null;
            return (
              <div
                key={block.id}
                className="rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3.5 py-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between text-[11.5px] font-mono-tabular text-[var(--danger)]">
                  <span className="font-semibold">SQL error · {block.name}</span>
                  <span>{res.durationMs}ms</span>
                </div>
                <div className="text-[12px] text-[var(--danger)]">{res.error}</div>
                <pre className="m-0 pt-1 text-[11.5px] font-mono-tabular text-[var(--text-secondary)] overflow-x-auto whitespace-pre-wrap">
                  {block.sql}
                </pre>
              </div>
            );
          }

          if (block.kind === 'kpi') {
            if (block.parseError) {
              return (
                <div
                  key={block.id}
                  className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]"
                >
                  KPI block error: {block.parseError}
                </div>
              );
            }
            return (
              <ReportBlockErrorBoundary key={block.id} label="KPI block" resetKey={resetKey}>
                <ReportKpiGrid
                  items={block.items}
                  variant={block.variant}
                  queryResults={queryResults}
                  sqlByName={sqlByName}
                />
              </ReportBlockErrorBoundary>
            );
          }

          if (block.kind === 'chart') {
            if (block.parseError || !block.config) {
              return (
                <div
                  key={block.id}
                  className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]"
                >
                  Chart block error: {block.parseError ?? 'Invalid chart config.'}
                </div>
              );
            }
            return (
              <ReportBlockErrorBoundary key={block.id} label="Chart block" resetKey={resetKey}>
                <ReportChart
                  config={block.config}
                  result={queryResults[block.config.query]}
                  sqlText={sqlByName[block.config.query]}
                  compactMargin={compactMargin}
                />
              </ReportBlockErrorBoundary>
            );
          }

          if (block.kind === 'table') {
            if (block.parseError || !block.config) {
              return (
                <div
                  key={block.id}
                  className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]"
                >
                  Table block error: {block.parseError ?? 'Invalid table config.'}
                </div>
              );
            }
            return (
              <ReportBlockErrorBoundary key={block.id} label="Table block" resetKey={resetKey}>
                <ReportDataTable
                  config={block.config}
                  result={queryResults[block.config.query]}
                  sqlText={sqlByName[block.config.query]}
                  compactMargin={compactMargin}
                  onClickIssueRef={onClickIssueRef}
                />
              </ReportBlockErrorBoundary>
            );
          }

          return null;
        };

        // Group consecutive half-width visuals (skipping hidden valid SQL blocks between them)
        const nodes: React.ReactNode[] = [];
        let halfGroup: ReportBlock[] = [];
        const flushHalfGroup = () => {
          if (halfGroup.length === 0) return;
          const groupKey = halfGroup.map((b) => b.id).join('+');
          nodes.push(
            <div
              key={`row-${groupKey}`}
              className="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-6 my-6 items-start"
            >
              {halfGroup.map((hb) => (
                <div key={hb.id} className="min-w-0">
                  {renderBlock(hb, true)}
                </div>
              ))}
            </div>
          );
          halfGroup = [];
        };

        for (const block of parsed.blocks) {
          if (isBlockedBlock(block)) continue;
          if (block.kind === 'sql' && !queryResults[block.name]?.error) {
            continue;
          }
          if (isHalfVisual(block)) {
            halfGroup.push(block);
          } else {
            flushHalfGroup();
            const rendered = renderBlock(block, false);
            if (rendered !== null) nodes.push(rendered);
          }
        }
        flushHalfGroup();
        return nodes;
      })()}
    </div>
  );
};
