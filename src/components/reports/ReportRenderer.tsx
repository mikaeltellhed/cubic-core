import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { getWorkspaceEpoch } from '../../db/database';
import { useAuthSession, waitForAuthConfig } from '../../services/authSession';
import { DEFAULT_GITHUB_APP_SLUG } from '../../services/githubDeviceAuth';
import { compileReport } from '../../services/reports/compiler';
import {
  loadReportSources,
  type CrossRepoApprovalNeeded,
  type LoadedSourceMeta,
  type MissingSourceAccess,
  type SourceLoadError,
} from '../../services/reports/dataLoader';
import {
  evaluateAst,
  evaluateTemplateString,
  isOverlayOpenValue,
  isTruthyValue,
  type ExprEvalContext,
  type QueryEvalSnapshot,
} from '../../services/reports/expr';
import type { ReportSourceColumnSchema } from '../../services/reports/parser';
import type { ReportNode, StateAction, StateValue } from '../../services/reports/schema';
import {
  createReportSqlSession,
  type ReportSqlSession,
  type SessionQueryRequest,
  type SqlQueryResult,
} from '../../services/reports/sqlEngine';
import { buildSqlBindParams } from '../../services/reports/sqlParams';
import {
  applyStateActions,
  buildReportStateQueryString,
  hydrateStateFromSearchParams,
} from '../../services/reports/stateStore';
import { syncEngine } from '../../services/syncEngine';
import { ReportNodeRenderer, type ReportNodeRuntime } from './ReportNodeRenderer';
import { ReportOverlay } from './ReportOverlay';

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
        <div className="my-3 rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger-fg)]">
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
  /** Namespaced `?r.*` query string owned by the app router */
  reportStateSearch?: string;
  onReportStateSearchChange?: (nextSearch: string, mode?: 'replace' | 'push') => void;
  /** Optional local tables override for `pnpm report:preview` (bypasses GitHub source fetch) */
  overrideTables?: Record<string, Record<string, unknown>[]>;
  onClickIssueRef?: (issueNumber: number) => void;
  onEngineStatus?: (info: ReportEngineStatus) => void;
}

export const ReportRenderer: React.FC<ReportRendererProps> = ({
  markdown,
  repoFullName,
  defaultBranch,
  refreshNonce = 0,
  reportStateSearch = '',
  onReportStateSearchChange,
  overrideTables,
  onClickIssueRef,
  onEngineStatus,
}) => {
  const auth = useAuthSession();
  const patAllowed = auth.patPolicyStatus === 'allowed';
  const compiled = useMemo(
    () => compileReport(markdown, repoFullName),
    [markdown, repoFullName]
  );

  const onEngineStatusRef = useRef(onEngineStatus);
  onEngineStatusRef.current = onEngineStatus;
  const onReportStateSearchChangeRef = useRef(onReportStateSearchChange);
  onReportStateSearchChangeRef.current = onReportStateSearchChange;

  const sessionRef = useRef<ReportSqlSession | null>(null);
  const sessionEpochRef = useRef<number>(getWorkspaceEpoch());
  const lastReportKeyRef = useRef<string>('');
  const lastSyncedUrlSearchRef = useRef<string>(reportStateSearch);
  const overlayAnchorRectRef = useRef<Record<string, DOMRect | null>>({});

  // Stage 1 (Sources & Session) state
  const [sessionReadyTick, setSessionReadyTick] = useState(0);
  const [loadedMeta, setLoadedMeta] = useState<LoadedSourceMeta[]>([]);
  const [needsApproval, setNeedsApproval] = useState<CrossRepoApprovalNeeded[]>([]);
  const [missingAccess, setMissingAccess] = useState<MissingSourceAccess[]>([]);
  const [sourceErrors, setSourceErrors] = useState<SourceLoadError[]>([]);
  const [sourceWarnings, setSourceWarnings] = useState<string[]>([]);
  const [blockedQueries, setBlockedQueries] = useState<Set<string>>(() => new Set());
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [localReloadTick, setLocalReloadTick] = useState(0);

  // Stage 2 (Reactive Page State & Query Results)
  const [pageState, setPageState] = useState<Record<string, StateValue>>(() =>
    hydrateStateFromSearchParams(compiled.state, reportStateSearch)
  );
  const pageStateRef = useRef<Record<string, StateValue>>(pageState);
  pageStateRef.current = pageState;
  const [queryResults, setQueryResults] = useState<Record<string, SqlQueryResult>>(() =>
    Object.create(null)
  );
  const [loadingQueries, setLoadingQueries] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  // Per-repo Fine-Grained PAT inline connection form state
  const [tokenInputs, setTokenInputs] = useState<Record<string, string>>({});
  const [savingRepo, setSavingRepo] = useState<string | null>(null);
  const [tokenErrors, setTokenErrors] = useState<Record<string, string | null>>({});
  const [approvingPair, setApprovingPair] = useState<string | null>(null);

  const sqlByName = useMemo(() => {
    const map: Record<string, string> = Object.create(null);
    for (const q of compiled.sqlQueries) map[q.name] = q.sql;
    return map;
  }, [compiled.sqlQueries]);

  const overlayBindSet = useMemo(
    () => new Set(compiled.overlays.map((ov) => ov.bind)),
    [compiled.overlays]
  );

  // Re-hydrate page state whenever the report definition changes or browser Back/Forward updates `?r.*`
  useEffect(() => {
    if (reportStateSearch === lastSyncedUrlSearchRef.current && lastReportKeyRef.current === `${repoFullName ?? ''}::${markdown}`) {
      return;
    }
    lastSyncedUrlSearchRef.current = reportStateSearch;
    setPageState(hydrateStateFromSearchParams(compiled.state, reportStateSearch));
  }, [compiled.state, reportStateSearch, markdown, repoFullName]);

  // Reset state cleanly when switching to a different report markdown
  const prevMarkdownKeyRef = useRef<string>(`${repoFullName ?? ''}::${markdown}`);
  useEffect(() => {
    const key = `${repoFullName ?? ''}::${markdown}`;
    if (prevMarkdownKeyRef.current !== key) {
      prevMarkdownKeyRef.current = key;
      setPageState(hydrateStateFromSearchParams(compiled.state, reportStateSearch));
      setActionError(null);
      overlayAnchorRectRef.current = {};
    }
  }, [markdown, repoFullName, compiled.state, reportStateSearch]);

  // ==================== STAGE 1: LOAD SOURCES & INIT RESIDENT SQLITE SESSION ====================
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const startEpoch = getWorkspaceEpoch();
    sessionEpochRef.current = startEpoch;
    const reportKey = `${repoFullName ?? ''}::${markdown}`;
    const isDifferentReport = lastReportKeyRef.current !== reportKey;
    lastReportKeyRef.current = reportKey;

    // Always clear stale results & loading flags on session reload so revoked access never leaks data
    setQueryResults(Object.create(null));
    setLoadingQueries(new Set());
    if (isDifferentReport || !compiled.isCubicReport) {
      setNeedsApproval([]);
      setMissingAccess([]);
      setSourceErrors([]);
      setSourceWarnings([]);
      setBlockedQueries(new Set());
      setLoadedMeta([]);
    }
    setFatalError(null);
    setActionError(null);

    if (!compiled.isCubicReport) {
      sessionRef.current?.dispose();
      sessionRef.current = null;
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
      sourcesCount: compiled.sources.length,
      queriesCount: compiled.sqlQueries.length,
      loadedMeta: [],
    });

    void (async () => {
      try {
        let tables: Record<string, Record<string, unknown>[]> = {};
        let meta: LoadedSourceMeta[] = [];
        const notices: string[] = [];

        if (overrideTables) {
          tables = {
            cubic_issues: [],
            cubic_pull_requests: [],
            ...overrideTables,
          };
          meta = Object.entries(overrideTables).map(([name, rows]) => ({
            name,
            repoFullName: 'local',
            path: `${name} (local preview)`,
            rowCount: rows.length,
            fileCount: 1,
            cachedBlobs: 1,
            fetchedBlobs: 0,
            usedDedicatedToken: false,
          }));
          setNeedsApproval([]);
          setMissingAccess([]);
          setSourceErrors([]);
          setBlockedQueries(new Set());
        } else {
          const loaded = await loadReportSources(compiled.sources, repoFullName, {
            signal,
            queriesSql: compiled.sqlQueries.map((q) => q.sql),
          });
          if (signal.aborted || getWorkspaceEpoch() !== startEpoch) return;

          setNeedsApproval(loaded.needsApproval);
          setMissingAccess(loaded.missingAccess);
          setSourceErrors(loaded.errors);
          notices.push(...loaded.warnings);

          const pendingSourceNames = [
            ...loaded.needsApproval.map((a) => a.sourceName),
            ...loaded.missingAccess.map((m) => m.sourceName),
          ];
          const nextBlocked = new Set<string>();
          for (const q of compiled.sqlQueries) {
            const usesPending = pendingSourceNames.some((src) =>
              new RegExp(`\\b${src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q.sql)
            );
            if (usesPending) nextBlocked.add(q.name);
          }
          setBlockedQueries(nextBlocked);
          if (nextBlocked.size > 0) {
            setQueryResults((prev) => {
              const cleaned: Record<string, SqlQueryResult> = Object.create(null);
              for (const [k, v] of Object.entries(prev)) {
                if (!nextBlocked.has(k)) cleaned[k] = v;
              }
              return cleaned;
            });
          }
          tables = loaded.tables;
          meta = loaded.loadedMeta;
        }

        const tableSchemas: Record<string, ReportSourceColumnSchema[]> = {};
        for (const s of compiled.sources) {
          if (s.columns && s.columns.length > 0) tableSchemas[s.name] = s.columns;
        }

        const nextSession = await createReportSqlSession(tables, { tableSchemas });
        if (signal.aborted || getWorkspaceEpoch() !== startEpoch) {
          nextSession.dispose();
          return;
        }

        sessionRef.current?.dispose();
        sessionRef.current = nextSession;

        for (const [tbl, msg] of Object.entries(nextSession.tableErrors)) {
          notices.push(`Table "${tbl}" failed to load into SQLite: ${msg}`);
        }
        setSourceWarnings(notices);
        setLoadedMeta(meta);
        setSessionReadyTick((t) => t + 1);
      } catch (err) {
        if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
        setFatalError(err instanceof Error ? err.message : 'Failed to initialize report engine.');
        onEngineStatusRef.current?.({
          isCubicReport: true,
          loading: false,
          totalDurationMs: 0,
          sourcesCount: 0,
          queriesCount: compiled.sqlQueries.length,
          loadedMeta: [],
        });
      }
    })();

    return () => {
      controller.abort();
      sessionRef.current?.dispose();
      sessionRef.current = null;
    };
  }, [compiled, repoFullName, markdown, refreshNonce, localReloadTick, overrideTables]);

  // ==================== STAGE 2: REACTIVE PARAMETERIZED QUERY EXECUTION ====================
  const isOverlayOpenForState = useCallback(
    (
      ov: (typeof compiled.overlays)[number],
      stateObj: Record<string, StateValue>,
      qSnaps: Record<string, QueryEvalSnapshot>
    ): boolean => {
      if (!isOverlayOpenValue(stateObj[ov.bind])) return false;
      if (ov.when) {
        return isTruthyValue(evaluateAst(ov.when.ast, { state: stateObj, queries: qSnaps }));
      }
      return true;
    },
    []
  );

  const activeQueryPlan = useMemo(() => {
    const requests: SessionQueryRequest[] = [];
    const bindErrors: Record<string, SqlQueryResult> = Object.create(null);

    const openOverlayBinds = new Set<string>();
    for (const ov of compiled.overlays) {
      if (isOverlayOpenValue(pageState[ov.bind])) {
        if (!ov.when || isTruthyValue(evaluateAst(ov.when.ast, { state: pageState, queries: {} }))) {
          openOverlayBinds.add(ov.bind);
        }
      }
    }

    for (const q of compiled.sqlQueries) {
      if (blockedQueries.has(q.name)) continue;
      const dep = compiled.queryDeps[q.name];
      if (dep?.lazy) {
        const anyOverlayOpen = dep.overlayBinds.some((b) => openOverlayBinds.has(b));
        if (!anyOverlayOpen) continue;
      }
      const bound = buildSqlBindParams(q.params, compiled.state, pageState);
      if (bound.error) {
        bindErrors[q.name] = {
          name: q.name,
          columns: [],
          rows: [],
          durationMs: 0,
          error: bound.error,
        };
        continue;
      }
      requests.push({
        name: q.name,
        sql: q.sql,
        params: bound.bindings,
        paramKey: bound.canonicalKey,
      });
    }
    return { requests, bindErrors };
  }, [compiled.sqlQueries, compiled.queryDeps, compiled.state, compiled.overlays, blockedQueries, pageState]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || session.disposed || sessionReadyTick === 0) return;
    const expectedEpoch = sessionEpochRef.current;
    if (getWorkspaceEpoch() !== expectedEpoch) {
      setQueryResults(Object.create(null));
      setLoadingQueries(new Set());
      return;
    }

    const { requests, bindErrors } = activeQueryPlan;
    if (Object.keys(bindErrors).length > 0) {
      setQueryResults((prev) => Object.assign(Object.create(null), prev, bindErrors));
    }

    if (requests.length === 0) {
      setLoadingQueries(new Set());
      onEngineStatusRef.current?.({
        isCubicReport: true,
        loading: false,
        totalDurationMs: session.initDurationMs,
        sourcesCount: loadedMeta.length,
        queriesCount: 0,
        loadedMeta,
      });
      return;
    }

    // Serve immediate cache hits synchronously; only dispatch uncached queries to the worker
    const hits: Record<string, SqlQueryResult> = Object.create(null);
    const misses: SessionQueryRequest[] = [];
    for (const req of requests) {
      const cached = session.getCachedResult(req.name, req.paramKey);
      if (cached) hits[req.name] = cached;
      else misses.push(req);
    }

    if (Object.keys(hits).length > 0) {
      setQueryResults((prev) => {
        let changed = false;
        const next: Record<string, SqlQueryResult> = Object.assign(Object.create(null), prev);
        for (const [k, v] of Object.entries(hits)) {
          if (next[k] !== v) {
            next[k] = v;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }

    if (misses.length === 0) {
      setLoadingQueries(new Set());
      const hitMs = Object.values(hits).reduce((s, r) => s + r.durationMs, 0);
      onEngineStatusRef.current?.({
        isCubicReport: true,
        loading: false,
        totalDurationMs: Math.round(hitMs * 10) / 10,
        sourcesCount: loadedMeta.length,
        queriesCount: requests.length,
        loadedMeta,
      });
      return;
    }

    let cancelled = false;
    setLoadingQueries(new Set(misses.map((m) => m.name)));

    void session.runQueries(misses).then((res) => {
      if (cancelled || session.disposed || getWorkspaceEpoch() !== expectedEpoch) return;
      setLoadingQueries(new Set());
      setQueryResults((prev) => Object.assign(Object.create(null), prev, res));
      const totalMs = Object.values(res).reduce((sum, r) => sum + r.durationMs, 0);
      onEngineStatusRef.current?.({
        isCubicReport: true,
        loading: false,
        totalDurationMs: Math.round(totalMs * 10) / 10,
        sourcesCount: loadedMeta.length,
        queriesCount: requests.length,
        loadedMeta,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeQueryPlan, sessionReadyTick, loadedMeta]);

  // ==================== ATOMIC STATE MUTATORS + ROUTER URL SYNC ====================
  const commitNextState = useCallback(
    (
      nextState: Record<string, StateValue>,
      changedKeys: string[],
      anchorEl?: HTMLElement | null
    ) => {
      if (changedKeys.length === 0) return;
      const prevState = pageStateRef.current;

      let openedOverlay = false;
      for (const k of changedKeys) {
        if (overlayBindSet.has(k) && !isOverlayOpenValue(prevState[k]) && isOverlayOpenValue(nextState[k])) {
          openedOverlay = true;
          if (anchorEl) {
            const rect = anchorEl.getBoundingClientRect();
            if (rect.width > 0 || rect.height > 0) {
              overlayAnchorRectRef.current[k] = rect;
            }
          }
        }
      }

      setActionError(null);
      pageStateRef.current = nextState;
      setPageState(nextState);

      const nextSearch = buildReportStateQueryString(compiled.state, nextState);
      if (nextSearch !== lastSyncedUrlSearchRef.current) {
        lastSyncedUrlSearchRef.current = nextSearch;
        onReportStateSearchChangeRef.current?.(nextSearch, openedOverlay ? 'push' : 'replace');
      }
    },
    [compiled.state, overlayBindSet]
  );

  const querySnapshots = useMemo<Record<string, QueryEvalSnapshot>>(() => {
    const out: Record<string, QueryEvalSnapshot> = Object.create(null);
    for (const q of compiled.sqlQueries) {
      if (blockedQueries.has(q.name)) continue;
      const res = queryResults[q.name];
      out[q.name] = {
        rows: res?.rows ?? [],
        first: res?.rows[0] ?? null,
        count: res?.rows.length ?? 0,
        loading: loadingQueries.has(q.name),
        truncated: Boolean(res?.truncated),
        error: res?.error ?? null,
      };
    }
    return out;
  }, [compiled.sqlQueries, queryResults, loadingQueries, blockedQueries]);

  const querySnapshotsRef = useRef(querySnapshots);
  querySnapshotsRef.current = querySnapshots;

  const handleSetStateValues = useCallback(
    (values: Record<string, StateValue>, anchorEl?: HTMLElement | null) => {
      const current = pageStateRef.current;
      const exprMap: Record<string, { source: string; ast: import('../../services/reports/expr').ExprAst }> = {};
      const dateRangeUpdates: Record<string, StateValue> = {};

      for (const [name, value] of Object.entries(values)) {
        const spec = compiled.state[name];
        if (!spec) continue;
        if (spec.type === 'date_range') {
          dateRangeUpdates[name] = value;
          continue;
        }
        exprMap[name] = {
          source: JSON.stringify(value),
          ast: Array.isArray(value)
            ? { kind: 'array', elements: value.map((v) => ({ kind: 'literal', value: v })) }
            : { kind: 'literal', value: value as string | number | boolean | null },
        };
      }

      let nextState = current;
      const changedKeys: string[] = [];

      if (Object.keys(exprMap).length > 0) {
        const res = applyStateActions(
          compiled.state,
          current,
          [{ kind: 'set', values: exprMap }],
          { queries: querySnapshotsRef.current }
        );
        if (res.error) {
          setActionError(res.error);
          return;
        }
        nextState = res.state;
        changedKeys.push(...res.changedKeys);
      }

      if (Object.keys(dateRangeUpdates).length > 0) {
        nextState = { ...nextState, ...dateRangeUpdates };
        for (const k of Object.keys(dateRangeUpdates)) {
          if (!changedKeys.includes(k)) changedKeys.push(k);
        }
      }

      commitNextState(nextState, changedKeys, anchorEl);
    },
    [compiled.state, commitNextState]
  );

  const handleSetStateValue = useCallback(
    (name: string, value: StateValue, anchorEl?: HTMLElement | null) => {
      handleSetStateValues({ [name]: value }, anchorEl);
    },
    [handleSetStateValues]
  );

  const handleToggleListValue = useCallback(
    (name: string, item: string | number, anchorEl?: HTMLElement | null) => {
      const res = applyStateActions(
        compiled.state,
        pageStateRef.current,
        [
          {
            kind: 'toggle',
            values: {
              [name]: { source: JSON.stringify(item), ast: { kind: 'literal', value: item } },
            },
          },
        ],
        { queries: querySnapshotsRef.current }
      );
      if (res.error) {
        setActionError(res.error);
        return;
      }
      commitNextState(res.state, res.changedKeys, anchorEl);
    },
    [compiled.state, commitNextState]
  );

  const handleRunActions = useCallback(
    (
      actions: readonly StateAction[],
      rowsScope: Record<string, Record<string, unknown>> | undefined,
      anchorEl?: HTMLElement | null
    ) => {
      const res = applyStateActions(compiled.state, pageStateRef.current, actions, {
        queries: querySnapshotsRef.current,
        rows: rowsScope,
      });
      if (res.error) {
        setActionError(res.error);
        return;
      }
      commitNextState(res.state, res.changedKeys, anchorEl);
    },
    [compiled.state, commitNextState]
  );

  const runtime: ReportNodeRuntime = useMemo(
    () => ({
      stateDefs: compiled.state,
      state: pageState,
      queryResults,
      querySnapshots,
      sqlByName,
      blockedQueries,
      repoFullName,
      defaultBranch,
      onClickIssueRef,
      onSetStateValue: handleSetStateValue,
      onSetStateValues: handleSetStateValues,
      onToggleListValue: handleToggleListValue,
      onRunActions: handleRunActions,
    }),
    [
      compiled.state,
      pageState,
      queryResults,
      querySnapshots,
      sqlByName,
      blockedQueries,
      repoFullName,
      defaultBranch,
      onClickIssueRef,
      handleSetStateValue,
      handleSetStateValues,
      handleToggleListValue,
      handleRunActions,
    ]
  );

  const rootEvalCtx = useMemo<ExprEvalContext>(
    () => ({ state: pageState, queries: querySnapshots }),
    [pageState, querySnapshots]
  );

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

  const missingByRepo = useMemo(() => {
    const map = new Map<string, MissingSourceAccess[]>();
    for (const m of missingAccess) {
      const key = m.repoFullName.toLowerCase();
      const list = map.get(key) ?? [];
      list.push(m);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [missingAccess]);

  const handleApprovePair = async (reportRepo: string, dataRepo: string) => {
    const key = `${reportRepo.toLowerCase()}->${dataRepo.toLowerCase()}`;
    setApprovingPair(key);
    try {
      await syncEngine.grantReportSourceAccess(reportRepo, dataRepo);
      setLocalReloadTick((t) => t + 1);
    } finally {
      setApprovingPair(null);
    }
  };

  const handleSaveDataToken = async (repo: string) => {
    if (!patAllowed) {
      setTokenErrors((prev) => ({
        ...prev,
        [repo]: auth.patDisabled
          ? 'Personal Access Tokens are disabled on this instance. Grant Contents: Read-only on the GitHub App installation instead.'
          : 'Could not verify whether Personal Access Tokens are enabled on this host. Please click Retry.',
      }));
      return;
    }
    const raw = (tokenInputs[repo] ?? '').trim();
    if (!raw) {
      setTokenErrors((prev) => ({
        ...prev,
        [repo]: 'Paste a Fine-Grained Personal Access Token with Contents: Read-only.',
      }));
      return;
    }
    setSavingRepo(repo);
    setTokenErrors((prev) => ({ ...prev, [repo]: null }));
    try {
      await syncEngine.saveReportDataToken(repo, raw);
      if (repoFullName && repoFullName.toLowerCase() !== repo.toLowerCase()) {
        await syncEngine.grantReportSourceAccess(repoFullName, repo);
      }
      setTokenInputs((prev) => ({ ...prev, [repo]: '' }));
      setLocalReloadTick((t) => t + 1);
    } catch (err) {
      setTokenErrors((prev) => ({
        ...prev,
        [repo]: err instanceof Error ? err.message : 'Failed to validate token.',
      }));
    } finally {
      setSavingRepo(null);
    }
  };

  // Plain Markdown fallback when not a Cubic Report
  if (!compiled.isCubicReport) {
    return (
      <ReportNodeRenderer
        node={{
          id: 'plain-prose',
          kind: 'prose',
          markdown,
          interpolate: false,
        }}
        runtime={runtime}
        evalCtx={rootEvalCtx}
      />
    );
  }

  // Group consecutive `width: 'half'` top-level charts/tables into clean 2-column rows
  const renderRows: ({ kind: 'single'; node: ReportNode } | { kind: 'pair'; nodes: ReportNode[] })[] = [];
  for (let i = 0; i < compiled.nodes.length; i++) {
    const cur = compiled.nodes[i];
    const next = compiled.nodes[i + 1];
    const curHalf = (cur.kind === 'chart' || cur.kind === 'table') && cur.width === 'half';
    const nextHalf = next && (next.kind === 'chart' || next.kind === 'table') && next.width === 'half';
    if (curHalf && nextHalf) {
      renderRows.push({ kind: 'pair', nodes: [cur, next] });
      i += 1;
    } else {
      renderRows.push({ kind: 'single', node: cur });
    }
  }

  const compileErrors = compiled.diagnostics.filter((d) => d.severity === 'error');
  const compileWarnings = compiled.diagnostics.filter((d) => d.severity === 'warning');

  return (
    <div className="space-y-4">
      {/* Compiler Errors (especially helpful when authoring / previewing v2 reports) */}
      {compileErrors.length > 0 && (
        <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3.5 text-[12.5px] text-[var(--danger-fg)] space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Report definition has {compileErrors.length}{' '}
              {compileErrors.length === 1 ? 'error' : 'errors'}
            </span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-[12px]">
            {compileErrors.slice(0, 8).map((err, idx) => (
              <li key={idx}>
                <span className="font-mono-tabular">
                  {err.path}
                  {err.line ? `:${err.line}` : ''}
                </span>
                : {err.message}
                {err.suggestion ? ` (did you mean "${err.suggestion}"?)` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Cross-Repo Explicit Consent Cards */}
      {approvalsByPair.map(([pairKey, items]) => {
        const first = items[0];
        const busy = approvingPair === pairKey;
        return (
          <div
            key={pairKey}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-2.5"
          >
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-md bg-[var(--accent-soft)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 mt-0.5">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">
                  Approve cross-repository data access
                </h4>
                <p className="text-[12px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                  Reports in <code className="font-mono-tabular">{first.reportRepo}</code> want to
                  read data from <code className="font-mono-tabular">{first.dataRepo}</code>.
                  Approve once to allow reports in this repository to load data from{' '}
                  <code className="font-mono-tabular">{first.dataRepo}</code>.
                </p>
                <div className="text-[11.5px] text-[var(--text-muted)] mt-1.5 font-mono-tabular">
                  Paths requested: {items.map((x) => x.path).join(', ')}
                </div>
                <div className="mt-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleApprovePair(first.reportRepo, first.dataRepo)}
                    className="h-[30px] px-3 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                  >
                    {busy ? 'Approving…' : `Approve & Load ${first.dataRepo}`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {/* Missing Private Data-Repo Token Prompts */}
      {missingByRepo.map(([, items]) => {
        const repo = items[0].repoFullName;
        const saving = savingRepo === repo;
        const repoTokenErr = tokenErrors[repo];
        return (
          <div
            key={repo}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-md bg-[var(--accent-soft)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 mt-0.5">
                <KeyRound className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {!patAllowed
                    ? 'Private data repository access required: '
                    : 'Connect private data repository: '}
                  <code className="font-mono-tabular text-[12.5px]">{repo}</code>
                </h4>
                {!patAllowed ? (
                  <>
                    <p className="text-[12px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                      {auth.patDisabled
                        ? 'Personal Access Tokens are disabled on this instance.'
                        : 'Authentication policy is currently unavailable on this host.'}{' '}
                      To load{' '}
                      <code className="font-mono-tabular">
                        {items.map((x) => x.path).join(', ')}
                      </code>
                      , make sure your GitHub account has access to{' '}
                      <code className="font-mono-tabular">{repo}</code> and that the GitHub App is
                      installed on it with <strong>Contents: Read-only</strong> permission.
                    </p>
                    <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                      <a
                        href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-[30px] px-3 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
                      >
                        <span>Manage GitHub App access</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          void waitForAuthConfig({ force: true }).finally(() =>
                            setLocalReloadTick((t) => t + 1)
                          )
                        }
                        className="h-[30px] px-3 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-[12px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                      Cubic doesn&apos;t request source-code access for your main sign-in. To load{' '}
                      <code className="font-mono-tabular">
                        {items.map((x) => x.path).join(', ')}
                      </code>
                      , create a <strong>Fine-Grained PAT</strong> scoped only to{' '}
                      <code className="font-mono-tabular">{repo}</code> with{' '}
                      <strong>Contents: Read-only</strong>. It is stored locally in your browser.
                    </p>
                    <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                      <input
                        type="password"
                        value={tokenInputs[repo] ?? ''}
                        onChange={(e) =>
                          setTokenInputs((prev) => ({ ...prev, [repo]: e.target.value }))
                        }
                        placeholder="github_pat_..."
                        className="h-[32px] flex-1 min-w-[220px] px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border-default)] text-[12px] font-mono-tabular text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                      />
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveDataToken(repo)}
                        className="h-[32px] px-3 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                      >
                        {saving ? 'Verifying…' : 'Save & Load'}
                      </button>
                      <a
                        href="https://github.com/settings/personal-access-tokens/new"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-[32px] px-2.5 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1"
                      >
                        <span>Create token on GitHub</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </>
                )}
                {repoTokenErr && (
                  <p className="mt-2 text-[12px] text-[var(--danger-fg)]">{repoTokenErr}</p>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {/* Source / Fatal / Action Errors */}
      {sourceErrors.length > 0 && (
        <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3 text-[12px] text-[var(--danger-fg)] space-y-1">
          {sourceErrors.map((err, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                <strong>{err.sourceName}</strong> ({err.repoFullName}/{err.path}): {err.message}
              </span>
            </div>
          ))}
        </div>
      )}

      {fatalError && (
        <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3 text-[12.5px] text-[var(--danger-fg)]">
          {fatalError}
        </div>
      )}

      {actionError && (
        <div className="rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-soft)] px-3 py-2 text-[12px] text-[var(--warning-fg)]">
          {actionError}
        </div>
      )}

      {/* Warnings */}
      {(compileWarnings.length > 0 || sourceWarnings.length > 0) && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11.5px] text-[var(--text-muted)] space-y-0.5">
          {compileWarnings.map((w, i) => (
            <div key={`cw-${i}`}>Note: {w.message}</div>
          ))}
          {sourceWarnings.map((w, i) => (
            <div key={`sw-${i}`}>Note: {w}</div>
          ))}
        </div>
      )}

      {/* Main Document Flow */}
      <div className="space-y-4">
        {renderRows.map((entry, idx) => {
          if (entry.kind === 'pair') {
            return (
              <div key={`pair-${idx}`} className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                {entry.nodes.map((node) => (
                  <div key={node.id} className="min-w-0">
                    <ReportBlockErrorBoundary
                      label={node.kind}
                      resetKey={`${node.id}-${refreshNonce}-${localReloadTick}`}
                    >
                      <ReportNodeRenderer
                        node={node}
                        runtime={runtime}
                        evalCtx={rootEvalCtx}
                        compactMargin={true}
                      />
                    </ReportBlockErrorBoundary>
                  </div>
                ))}
              </div>
            );
          }

          const node = entry.node;
          return (
            <ReportBlockErrorBoundary
              key={node.id}
              label={node.kind}
              resetKey={`${node.id}-${refreshNonce}-${localReloadTick}`}
            >
              <ReportNodeRenderer
                node={node}
                runtime={runtime}
                evalCtx={rootEvalCtx}
              />
            </ReportBlockErrorBoundary>
          );
        })}
      </div>

      {/* Unified Overlays (`modal` | `drawer` | `popover`) */}
      {compiled.overlays.map((ov) => {
        const isOpen = isOverlayOpenForState(ov, pageState, querySnapshots);
        const title = ov.title ? evaluateTemplateString(ov.title, rootEvalCtx) : undefined;
        const subtitle = ov.subtitle ? evaluateTemplateString(ov.subtitle, rootEvalCtx) : undefined;
        return (
          <ReportOverlay
            key={ov.id}
            open={isOpen}
            presentation={ov.presentation}
            size={ov.size}
            title={title}
            subtitle={subtitle}
            anchorRect={overlayAnchorRectRef.current[ov.bind] ?? null}
            onDismiss={() => {
              const spec = compiled.state[ov.bind];
              if (!spec) return;
              let closedVal: StateValue = spec.default;
              if (isOverlayOpenValue(closedVal)) {
                if (spec.type === 'string?' || spec.type === 'number?' || spec.type === 'boolean?') {
                  closedVal = null;
                } else if (spec.type === 'boolean') {
                  closedVal = false;
                } else if (spec.type === 'string') {
                  closedVal = '';
                } else if (spec.type === 'string[]' || spec.type === 'number[]') {
                  closedVal = [];
                } else if (spec.type === 'date_range') {
                  closedVal = { start: null, end: null };
                }
              }
              handleSetStateValue(ov.bind, closedVal);
            }}
          >
            {isOpen &&
              ov.children.map((child) => (
                <ReportBlockErrorBoundary
                  key={child.id}
                  label={child.kind}
                  resetKey={`${child.id}-${String(pageState[ov.bind] ?? '')}`}
                >
                  <ReportNodeRenderer
                    node={child}
                    runtime={runtime}
                    evalCtx={rootEvalCtx}
                    compactMargin={true}
                  />
                </ReportBlockErrorBoundary>
              ))}
          </ReportOverlay>
        );
      })}
    </div>
  );
};
