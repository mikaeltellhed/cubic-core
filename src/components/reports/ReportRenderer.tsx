import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { parseReportMarkdown } from '../../services/reports/parser';
import {
  loadReportSources,
  type LoadedSourceMeta,
  type MissingSourceAccess,
  type SourceLoadError,
} from '../../services/reports/dataLoader';
import { executeReportQueries, type SqlQueryResult } from '../../services/reports/sqlEngine';
import { syncEngine } from '../../services/syncEngine';
import { ReportKpiGrid } from './ReportKpiGrid';
import { ReportChart } from './ReportChart';
import { ReportDataTable } from './ReportDataTable';

interface ReportRendererProps {
  markdown: string;
  repoFullName?: string;
  defaultBranch?: string;
  refreshNonce?: number;
  onClickIssueRef?: (issueNumber: number) => void;
  onEngineStatus?: (info: {
    loading: boolean;
    totalDurationMs: number;
    sourcesCount: number;
    queriesCount: number;
  }) => void;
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

  const [loading, setLoading] = useState(false);
  const [loadedMeta, setLoadedMeta] = useState<LoadedSourceMeta[]>([]);
  const [missingAccess, setMissingAccess] = useState<MissingSourceAccess[]>([]);
  const [sourceErrors, setSourceErrors] = useState<SourceLoadError[]>([]);
  const [queryResults, setQueryResults] = useState<Record<string, SqlQueryResult>>({});
  const [totalDurationMs, setTotalDurationMs] = useState(0);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [expandedSqlIds, setExpandedSqlIds] = useState<Record<string, boolean>>({});
  const [localReloadTick, setLocalReloadTick] = useState(0);

  // Per-repo Fine-Grained PAT inline connection form state
  const [tokenInputs, setTokenInputs] = useState<Record<string, string>>({});
  const [savingRepo, setSavingRepo] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const runPipeline = useCallback(
    async (signal: AbortSignal, forceRefresh: boolean) => {
      if (!parsed.isCubicReport) {
        setLoading(false);
        setQueryResults({});
        setLoadedMeta([]);
        setMissingAccess([]);
        setSourceErrors([]);
        setFatalError(null);
        return;
      }

      setLoading(true);
      setFatalError(null);
      onEngineStatus?.({
        loading: true,
        totalDurationMs: 0,
        sourcesCount: parsed.sources.length,
        queriesCount: parsed.sqlQueries.length,
      });

      try {
        const loaded = await loadReportSources(parsed.sources, repoFullName, {
          signal,
          forceRefresh,
        });
        if (signal.aborted) return;

        setLoadedMeta(loaded.loadedMeta);
        setMissingAccess(loaded.missingAccess);
        setSourceErrors(loaded.errors);

        if (parsed.sqlQueries.length > 0) {
          const execRes = await executeReportQueries(loaded.tables, parsed.sqlQueries);
          if (signal.aborted) return;
          setQueryResults(execRes.results);
          setTotalDurationMs(execRes.totalDurationMs);
          onEngineStatus?.({
            loading: false,
            totalDurationMs: execRes.totalDurationMs,
            sourcesCount: loaded.loadedMeta.length,
            queriesCount: parsed.sqlQueries.length,
          });
        } else {
          setQueryResults({});
          setTotalDurationMs(0);
          onEngineStatus?.({
            loading: false,
            totalDurationMs: 0,
            sourcesCount: loaded.loadedMeta.length,
            queriesCount: 0,
          });
        }
      } catch (err) {
        if (signal.aborted) return;
        setFatalError(err instanceof Error ? err.message : 'Failed to execute report.');
        onEngineStatus?.({
          loading: false,
          totalDurationMs: 0,
          sourcesCount: 0,
          queriesCount: parsed.sqlQueries.length,
        });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [parsed, repoFullName, onEngineStatus]
  );

  useEffect(() => {
    const controller = new AbortController();
    void runPipeline(controller.signal, refreshNonce > 0);
    return () => controller.abort();
  }, [runPipeline, refreshNonce, localReloadTick]);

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

  const handleSaveDataToken = async (targetRepo: string) => {
    const raw = (tokenInputs[targetRepo] ?? '').trim();
    if (!raw) return;
    setSavingRepo(targetRepo);
    setTokenError(null);
    try {
      await syncEngine.saveReportDataToken(targetRepo, raw);
      setTokenInputs((prev) => ({ ...prev, [targetRepo]: '' }));
      setLocalReloadTick((t) => t + 1);
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Failed to save data token.');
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

  return (
    <div className="space-y-3">
      {/* Data source status strip */}
      {(loadedMeta.length > 0 || loading) && (
        <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-group)] text-[11.5px] text-[var(--text-muted)]">
          <div className="flex items-center gap-2 flex-wrap">
            {loading ? (
              <span className="inline-flex items-center gap-1.5 text-[var(--accent-fg)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading report data & running SQLite queries…
              </span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
                  <Database className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
                  Live Report
                </span>
                {loadedMeta.map((m) => (
                  <span
                    key={m.name}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tabular text-[11px]"
                    title={`${m.repoFullName}/${m.path} (${m.fileCount} ${m.fileCount === 1 ? 'file' : 'files'}, ${m.cachedBlobs} cached / ${m.fetchedBlobs} fetched)`}
                  >
                    {m.name}: {m.rowCount.toLocaleString()} rows
                    {m.cachedBlobs > 0 && m.fetchedBlobs === 0 ? ' · cached' : ''}
                  </span>
                ))}
                {totalDurationMs > 0 && (
                  <span className="tabular-nums text-[var(--text-faint)]">
                    SQLite {totalDurationMs}ms
                  </span>
                )}
              </>
            )}
          </div>
          {!loading && (
            <button
              type="button"
              onClick={() => setLocalReloadTick((t) => t + 1)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title="Re-fetch data sources and re-run queries"
            >
              <RefreshCw className="w-3 h-3" />
              Re-run
            </button>
          )}
        </div>
      )}

      {/* Inline per-repo Fine-Grained PAT connect card when a private data repo returns 401/403/404 */}
      {missingByRepo.map((entries) => {
        const first = entries[0];
        const repoKey = first.repoFullName;
        const val = tokenInputs[repoKey] ?? '';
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
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="password"
                autoComplete="off"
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
            {tokenError && (
              <div className="text-[12px] text-[var(--danger)]">{tokenError}</div>
            )}
          </div>
        );
      })}

      {/* Parse warnings / source errors / fatal errors */}
      {(parsed.warnings.length > 0 || sourceErrors.length > 0 || fatalError) && (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-[12px] text-[var(--warning-fg)] space-y-1">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            Report notices
          </div>
          {fatalError && <div>{fatalError}</div>}
          {parsed.warnings.map((w, idx) => (
            <div key={`w-${idx}`}>{w}</div>
          ))}
          {sourceErrors.map((e, idx) => (
            <div key={`e-${idx}`}>
              Source <code className="font-mono-tabular">{e.sourceName}</code> ({e.repoFullName}/{e.path}): {e.message}
            </div>
          ))}
        </div>
      )}

      {/* Render blocks in document order */}
      {parsed.blocks.map((block) => {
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
          const isOpen = Boolean(expandedSqlIds[block.id] || res?.error);
          return (
            <div
              key={block.id}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-group)] overflow-hidden"
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedSqlIds((prev) => ({ ...prev, [block.id]: !prev[block.id] }))
                }
                className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-[11.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="font-mono-tabular font-medium text-[var(--text-secondary)]">
                    SQL · {block.name}
                  </span>
                </span>
                <span className="tabular-nums shrink-0">
                  {loading && !res ? (
                    'running…'
                  ) : res?.error ? (
                    <span className="text-[var(--danger)]">error</span>
                  ) : res ? (
                    `${res.rows.length.toLocaleString()} ${res.rows.length === 1 ? 'row' : 'rows'} · ${res.durationMs}ms`
                  ) : (
                    'idle'
                  )}
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-[var(--border-subtle)] bg-[var(--code-bg)] px-3 py-2.5 space-y-2">
                  <pre className="m-0 text-[12px] font-mono-tabular text-[var(--text-secondary)] overflow-x-auto whitespace-pre-wrap">
                    {block.sql}
                  </pre>
                  {res?.error && (
                    <div className="text-[12px] text-[var(--danger)]">{res.error}</div>
                  )}
                </div>
              )}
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
          return <ReportKpiGrid key={block.id} items={block.items} queryResults={queryResults} />;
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
            <ReportChart
              key={block.id}
              config={block.config}
              result={queryResults[block.config.query]}
            />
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
            <ReportDataTable
              key={block.id}
              config={block.config}
              result={queryResults[block.config.query]}
              onClickIssueRef={onClickIssueRef}
            />
          );
        }

        return null;
      })}
    </div>
  );
};
