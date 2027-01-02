import type { Database, SqlJsStatic } from 'sql.js';
import type { ReportSourceColumnSchema, ReportValueFormat } from './parser';
import type { SqlQueryInput, SqlQueryResult, SqlWorkerRequest, SqlWorkerResponse } from './sqlWorker';

export type { SqlQueryInput, SqlQueryResult };

export interface ExecuteReportQueriesResult {
  results: Record<string, SqlQueryResult>;
  tableErrors?: Record<string, string>;
  totalDurationMs: number;
}

const DEFAULT_QUERY_TIMEOUT_MS = 10_000;

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<
  number,
  {
    resolve: (res: ExecuteReportQueriesResult) => void;
    reject: (err: Error) => void;
    cleanup: () => void;
  }
>();

function resetWorkerWithError(error: Error): void {
  const entries = Array.from(pendingRequests.values());
  pendingRequests.clear();
  for (const p of entries) {
    p.cleanup();
    p.reject(error);
  }
  sharedWorker?.terminate();
  sharedWorker = null;
}

function getWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('./sqlWorker.ts', import.meta.url), { type: 'module' });
    sharedWorker.onmessage = (ev: MessageEvent<SqlWorkerResponse>) => {
      const { id, results, tableErrors, totalDurationMs, fatalError } = ev.data;
      const pending = pendingRequests.get(id);
      if (!pending) return;
      pendingRequests.delete(id);
      pending.cleanup();
      if (fatalError) {
        pending.reject(new Error(fatalError));
      } else {
        pending.resolve({ results, tableErrors, totalDurationMs });
      }
    };
    sharedWorker.onerror = (err) => {
      resetWorkerWithError(new Error(err.message || 'SQLite report worker crashed.'));
    };
    sharedWorker.onmessageerror = () => {
      resetWorkerWithError(new Error('SQLite report worker failed to deserialize response.'));
    };
  }
  return sharedWorker;
}

let cachedNodeSqlJs: Promise<SqlJsStatic> | null = null;

/**
 * Execute all named SQLite queries for a Cubic Report inside an isolated Web Worker
 * running self-hosted `sql.js` (`:memory:` SQLite-WASM) with a watchdog timeout and AbortSignal
 * recovery so a runaway query can never freeze subsequent reports.
 * Falls back to direct in-thread `sql.js` execution in non-browser environments (e.g. Vitest).
 */
export async function executeReportQueries(
  tables: Record<string, Record<string, unknown>[]>,
  queries: SqlQueryInput[],
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    maxRowsPerQuery?: number;
    tableSchemas?: Record<string, ReportSourceColumnSchema[]>;
  } = {}
): Promise<ExecuteReportQueriesResult> {
  if (queries.length === 0) {
    return { results: {}, totalDurationMs: 0 };
  }
  if (options.signal?.aborted) {
    throw new DOMException('Report execution aborted.', 'AbortError');
  }

  // Browser path: run off main thread in dedicated Web Worker with watchdog + abort recovery
  if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
    const worker = getWorker();
    const id = nextRequestId++;
    const timeoutMs = options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;

    return new Promise<ExecuteReportQueriesResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pendingRequests.has(id)) return;
        resetWorkerWithError(
          new Error(
            `Report SQL execution exceeded ${Math.round(timeoutMs / 1000)}s timeout and was terminated.`
          )
        );
      }, timeoutMs);

      const onAbort = () => {
        if (!pendingRequests.has(id)) return;
        // Terminate worker if this was the active execution so runaway SQL stops consuming CPU
        pendingRequests.delete(id);
        cleanup();
        if (pendingRequests.size === 0) {
          sharedWorker?.terminate();
          sharedWorker = null;
        }
        reject(new DOMException('Report execution aborted.', 'AbortError'));
      };

      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      options.signal?.addEventListener('abort', onAbort, { once: true });
      pendingRequests.set(id, { resolve, reject, cleanup });

      const payload: SqlWorkerRequest = {
        id,
        tables,
        tableSchemas: options.tableSchemas,
        queries,
        maxRowsPerQuery: options.maxRowsPerQuery,
      };
      try {
        worker.postMessage(payload);
      } catch (err) {
        pendingRequests.delete(id);
        cleanup();
        reject(err instanceof Error ? err : new Error('Failed to send report data to SQLite worker.'));
      }
    });
  }

  // Fallback path (Vitest / Node): run real sql.js directly in-thread (cached)
  const [{ default: initSqlJs }, { runQueriesOnDatabase }] = await Promise.all([
    import('sql.js'),
    import('./sqlWorker'),
  ]);
  if (!cachedNodeSqlJs) {
    cachedNodeSqlJs = initSqlJs().catch((err) => {
      cachedNodeSqlJs = null;
      throw err;
    });
  }
  const SQL = await cachedNodeSqlJs;
  return runQueriesOnDatabase(
    SQL,
    tables,
    queries,
    options.maxRowsPerQuery,
    options.tableSchemas
  );
}

// ==================== ISOLATED RESIDENT SQLITE SESSION ====================

export interface SessionQueryRequest {
  name: string;
  sql: string;
  params?: Record<string, string | number | null>;
  paramKey: string;
}

export interface ReportSqlSession {
  readonly tableErrors: Record<string, string>;
  readonly initDurationMs: number;
  readonly disposed: boolean;
  /**
   * Run a batch of parameterized queries against the resident SQLite database:
   * - Serves cache hits immediately by `(name, paramKey)`
   * - Coalesces rapid bursts (at most 1 execution in flight + 1 pending latest batch)
   * - Tracks per-query generations so stale replies never overwrite newer query results
   * - Quarantines timed-out `(name, paramKey)` pairs and transparently recovers the worker
   */
  runQueries: (
    queries: SessionQueryRequest[],
    options?: { force?: boolean }
  ) => Promise<Record<string, SqlQueryResult>>;
  getCachedResult: (name: string, paramKey: string) => SqlQueryResult | undefined;
  dispose: () => void;
}

/**
 * Create an isolated, report-owned resident SQLite session (dedicated Web Worker in browser;
 * resident in-memory `sql.js` Database in Node/Vitest) so interactive filter/overlay changes
 * execute in ~1-5ms without re-cloning or re-inserting tables.
 */
export async function createReportSqlSession(
  tables: Record<string, Record<string, unknown>[]>,
  options: {
    tableSchemas?: Record<string, ReportSourceColumnSchema[]>;
    timeoutMs?: number;
    maxRowsPerQuery?: number;
  } = {}
): Promise<ReportSqlSession> {
  const sessionId = `rep-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const maxRowsPerQuery = options.maxRowsPerQuery;

  const isBrowserWorker = typeof Worker !== 'undefined' && typeof window !== 'undefined';
  let worker: Worker | null = null;
  let nodeDb: Database | null = null;
  let disposed = false;
  let reqSeq = 1;

  // Per-query cache keyed by `${name}::${paramKey}` (bounded to 200 entries)
  const resultCache = new Map<string, SqlQueryResult>();
  const quarantined = new Map<string, string>();
  const queryGeneration = new Map<string, number>();

  let tableErrors: Record<string, string> = {};
  let initDurationMs = 0;

  // Single-flight queue: at most 1 worker message active at a time so watchdog measures
  // true execution time (not queued wait time), and rapid bursts coalesce cleanly.
  let inFlight = false;
  let cancelActiveWorkerCall: (() => void) | null = null;
  let queuedWork: {
    requests: Map<string, { req: SessionQueryRequest; gen: number }>;
    waiters: {
      wanted: { name: string; paramKey: string; gen: number }[];
      resolve: (res: Record<string, SqlQueryResult>) => void;
    }[];
  } | null = null;

  const cacheKey = (name: string, paramKey: string) => `${name}::${paramKey}`;

  const putCache = (name: string, paramKey: string, res: SqlQueryResult) => {
    const k = cacheKey(name, paramKey);
    resultCache.delete(k);
    resultCache.set(k, res);
    if (resultCache.size > 200) {
      const oldest = resultCache.keys().next().value;
      if (oldest) resultCache.delete(oldest);
    }
  };

  const postToIsolatedWorker = (payload: SqlWorkerRequest): Promise<SqlWorkerResponse> => {
    return new Promise<SqlWorkerResponse>((resolve, reject) => {
      if (!worker || disposed) {
        reject(new Error('SQLite session disposed.'));
        return;
      }
      const id = payload.id;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        worker?.terminate();
        worker = null;
        reject(new Error(`Query timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);

      const onMsg = (ev: MessageEvent<SqlWorkerResponse>) => {
        if (ev.data.id !== id || settled) return;
        settled = true;
        cleanup();
        if (ev.data.fatalError) reject(new Error(ev.data.fatalError));
        else resolve(ev.data);
      };
      const onErr = (err: ErrorEvent) => {
        if (settled) return;
        settled = true;
        cleanup();
        worker?.terminate();
        worker = null;
        reject(new Error(err.message || 'SQLite report worker crashed.'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        if (cancelActiveWorkerCall === cancel) cancelActiveWorkerCall = null;
        worker?.removeEventListener('message', onMsg);
        worker?.removeEventListener('error', onErr);
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('SQLite session disposed.'));
      };
      cancelActiveWorkerCall = cancel;

      worker.addEventListener('message', onMsg);
      worker.addEventListener('error', onErr);
      try {
        worker.postMessage(payload);
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err instanceof Error ? err : new Error('Failed to post to SQLite worker.'));
        }
      }
    });
  };

  const ensureInitialized = async (): Promise<void> => {
    if (disposed) throw new Error('SQLite session disposed.');
    if (isBrowserWorker) {
      if (worker) return;
      worker = new Worker(new URL('./sqlWorker.ts', import.meta.url), { type: 'module' });
      try {
        const res = await postToIsolatedWorker({
          type: 'init_session',
          id: reqSeq++,
          sessionId,
          tables,
          tableSchemas: options.tableSchemas,
        });
        tableErrors = res.tableErrors ?? {};
        initDurationMs = res.totalDurationMs;
      } catch (err) {
        worker?.terminate();
        worker = null;
        throw err;
      }
      return;
    }

    if (nodeDb) return;
    const [{ default: initSqlJs }, { createPopulatedDatabase }] = await Promise.all([
      import('sql.js'),
      import('./sqlWorker'),
    ]);
    if (!cachedNodeSqlJs) {
      cachedNodeSqlJs = initSqlJs().catch((err) => {
        cachedNodeSqlJs = null;
        throw err;
      });
    }
    const SQL = await cachedNodeSqlJs;
    const created = createPopulatedDatabase(SQL, tables, options.tableSchemas);
    nodeDb = created.db;
    tableErrors = created.tableErrors;
    initDurationMs = created.durationMs;
  };

  await ensureInitialized();

  const executeBatchNow = async (
    batch: { req: SessionQueryRequest; gen: number }[]
  ): Promise<Map<string, SqlQueryResult>> => {
    if (disposed || batch.length === 0) return new Map();

    try {
      await ensureInitialized();
      const inputs: SqlQueryInput[] = batch.map(({ req }) => ({
        name: req.name,
        sql: req.sql,
        params: req.params,
      }));

      let rawResults: Record<string, SqlQueryResult>;
      if (isBrowserWorker) {
        const res = await postToIsolatedWorker({
          type: 'run_session',
          id: reqSeq++,
          sessionId,
          queries: inputs,
          maxRowsPerQuery,
        });
        rawResults = res.results;
      } else {
        const { runPreparedQueriesOnOpenDb } = await import('./sqlWorker');
        if (!nodeDb) throw new Error('SQLite database closed.');
        rawResults = runPreparedQueriesOnOpenDb(nodeDb, inputs, maxRowsPerQuery).results;
      }

      const accepted = new Map<string, SqlQueryResult>();
      for (const { req } of batch) {
        const res = rawResults[req.name];
        if (!res) continue;
        // Cache every completed result by (name, paramKey) even if superseded
        putCache(req.name, req.paramKey, res);
        accepted.set(cacheKey(req.name, req.paramKey), res);
      }
      return accepted;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const out = new Map<string, SqlQueryResult>();
      const isTimeout = msg.toLowerCase().includes('timed out');
      // Only quarantine when a single query timed out so innocent sibling queries in a batch are never poisoned
      const shouldQuarantine = isTimeout && batch.length === 1;
      for (const { req } of batch) {
        const k = cacheKey(req.name, req.paramKey);
        if (shouldQuarantine) {
          quarantined.set(k, msg);
        }
        out.set(k, {
          name: req.name,
          columns: [],
          rows: [],
          durationMs: 0,
          error: msg,
        });
      }
      return out;
    }
  };

  const drainQueue = async () => {
    if (inFlight || disposed) return;
    while (queuedWork && !disposed) {
      const current = queuedWork;
      queuedWork = null;
      inFlight = true;
      try {
        const batch = Array.from(current.requests.values());
        const batchMap = await executeBatchNow(batch);
        for (const waiter of current.waiters) {
          const out: Record<string, SqlQueryResult> = Object.create(null);
          for (const w of waiter.wanted) {
            if ((queryGeneration.get(w.name) ?? 0) !== w.gen) continue;
            const k = cacheKey(w.name, w.paramKey);
            const direct = batchMap.get(k) ?? resultCache.get(k);
            if (direct) {
              out[w.name] = direct;
            } else {
              const qErr = quarantined.get(k);
              if (qErr) {
                out[w.name] = { name: w.name, columns: [], rows: [], durationMs: 0, error: qErr };
              }
            }
          }
          waiter.resolve(out);
        }
      } finally {
        inFlight = false;
      }
    }
  };

  return {
    get tableErrors() {
      return tableErrors;
    },
    get initDurationMs() {
      return initDurationMs;
    },
    get disposed() {
      return disposed;
    },
    getCachedResult(name: string, paramKey: string) {
      return resultCache.get(cacheKey(name, paramKey));
    },
    async runQueries(
      queries: SessionQueryRequest[],
      runOpts: { force?: boolean } = {}
    ): Promise<Record<string, SqlQueryResult>> {
      if (disposed || queries.length === 0) return {};
      const immediate: Record<string, SqlQueryResult> = {};
      const toRun: { req: SessionQueryRequest; gen: number }[] = [];

      for (const req of queries) {
        const k = cacheKey(req.name, req.paramKey);
        const gen = (queryGeneration.get(req.name) ?? 0) + 1;
        queryGeneration.set(req.name, gen);

        if (!runOpts.force) {
          const qErr = quarantined.get(k);
          if (qErr) {
            immediate[req.name] = { name: req.name, columns: [], rows: [], durationMs: 0, error: qErr };
            continue;
          }
          const cached = resultCache.get(k);
          if (cached) {
            immediate[req.name] = cached;
            continue;
          }
        } else {
          quarantined.delete(k);
        }
        toRun.push({ req, gen });
      }

      if (toRun.length === 0) return immediate;

      const remote = await new Promise<Record<string, SqlQueryResult>>((resolve) => {
        if (!queuedWork) {
          queuedWork = { requests: new Map(), waiters: [] };
        }
        for (const item of toRun) {
          // Latest-wins per query name
          queuedWork.requests.set(item.req.name, item);
        }
        queuedWork.waiters.push({
          wanted: toRun.map((i) => ({ name: i.req.name, paramKey: i.req.paramKey, gen: i.gen })),
          resolve,
        });
        void drainQueue();
      });

      return { ...immediate, ...remote };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelActiveWorkerCall?.();
      cancelActiveWorkerCall = null;
      if (worker) {
        try {
          worker.postMessage({ type: 'dispose_session', id: reqSeq++, sessionId });
        } catch {
          // ignore
        }
        worker.terminate();
        worker = null;
      }
      if (nodeDb) {
        try {
          nodeDb.close();
        } catch {
          // ignore
        }
        nodeDb = null;
      }
      if (queuedWork) {
        for (const w of queuedWork.waiters) w.resolve({});
        queuedWork = null;
      }
      resultCache.clear();
    },
  };
}

function clampPrecision(precision?: number): number | undefined {
  if (typeof precision !== 'number' || !Number.isFinite(precision)) return undefined;
  return Math.max(0, Math.min(20, Math.floor(precision)));
}

/** Normalize ASCII hyphen-minus into typographic Unicode minus (`−`) for visual consistency */
function withUnicodeMinus(str: string): string {
  return str.replace(/^-/, '−');
}

/**
 * Format a numeric/scalar value using explicit Cubic Report format presets:
 * - `percent` / `signed_percent`: ratio scale (`0.942` -> `94.2%`, `2.0` -> `200.0%`)
 * - `percent_points` / `signed_percent_points`: 0-100 scale (`94.2` -> `94.2%`, `0.8` -> `+0.8%`)
 */
export function formatReportValue(
  val: unknown,
  format?: ReportValueFormat,
  precision?: number
): string {
  if (val === null || val === undefined || val === '') return '—';
  if (format === 'date') {
    const raw = String(val).trim();
    const isoDate = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoDate) return isoDate[1];
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return raw;
  }
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return String(val);

  const safePrecision = clampPrecision(precision);
  // Normalize -0 / tiny floating-point dust near zero so we never display "−0.0%"
  const cleanNum = Math.abs(num) < 1e-12 ? 0 : num;

  switch (format) {
    case 'compact': {
      return withUnicodeMinus(
        new Intl.NumberFormat(undefined, {
          notation: 'compact',
          maximumFractionDigits: safePrecision ?? 1,
        }).format(cleanNum)
      );
    }
    case 'percent': {
      const pct = cleanNum * 100;
      const digits = safePrecision ?? (Math.abs(pct) >= 100 ? 0 : 1);
      const rounded = Number(pct.toFixed(digits));
      const safePct = Math.abs(rounded) === 0 ? 0 : pct;
      return withUnicodeMinus(`${safePct.toFixed(digits)}%`);
    }
    case 'percent_points': {
      const digits = safePrecision ?? (Math.abs(cleanNum) >= 100 ? 0 : 1);
      const rounded = Number(cleanNum.toFixed(digits));
      const safeVal = Math.abs(rounded) === 0 ? 0 : cleanNum;
      return withUnicodeMinus(`${safeVal.toFixed(digits)}%`);
    }
    case 'signed_percent': {
      const pct = cleanNum * 100;
      const digits = safePrecision ?? 1;
      const rounded = Number(pct.toFixed(digits));
      if (Math.abs(rounded) === 0) return `+${(0).toFixed(digits)}%`;
      const sign = rounded < 0 ? '−' : '+';
      return `${sign}${Math.abs(pct).toFixed(digits)}%`;
    }
    case 'signed_percent_points': {
      const digits = safePrecision ?? 1;
      const rounded = Number(cleanNum.toFixed(digits));
      if (Math.abs(rounded) === 0) return `+${(0).toFixed(digits)}%`;
      const sign = rounded < 0 ? '−' : '+';
      return `${sign}${Math.abs(cleanNum).toFixed(digits)}%`;
    }
    case 'signed_number': {
      const digitsMin = safePrecision ?? 0;
      const digitsMax = safePrecision ?? 2;
      const rounded = Number(cleanNum.toFixed(digitsMax));
      const sign = rounded < 0 ? '−' : '+';
      const formatted = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: digitsMin,
        maximumFractionDigits: digitsMax,
      }).format(Math.abs(rounded === 0 ? 0 : cleanNum));
      return `${sign}${formatted}`;
    }
    case 'integer': {
      const rounded = Math.round(cleanNum);
      return withUnicodeMinus(
        new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(
          rounded === 0 ? 0 : rounded
        )
      );
    }
    case 'currency':
      return withUnicodeMinus(
        new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD',
          currencyDisplay: 'narrowSymbol',
          minimumFractionDigits: safePrecision ?? 2,
          maximumFractionDigits: safePrecision ?? 2,
        }).format(cleanNum)
      );
    case 'duration_s': {
      const sign = cleanNum < 0 ? '−' : '';
      const abs = Math.abs(cleanNum);
      if (abs < 1) return `${sign}${Math.round(abs * 1000)}ms`;
      if (abs < 60) return `${sign}${abs.toFixed(safePrecision ?? 1)}s`;
      const totalSeconds = Math.round(abs);
      const mins = Math.floor(totalSeconds / 60);
      const secs = totalSeconds % 60;
      return `${sign}${mins}m ${secs}s`;
    }
    case 'bytes': {
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let v = Math.abs(cleanNum);
      let u = 0;
      while (v >= 1024 && u < units.length - 1) {
        v /= 1024;
        u += 1;
      }
      const sign = cleanNum < 0 ? '−' : '';
      return `${sign}${v.toFixed(u === 0 ? 0 : (safePrecision ?? 1))} ${units[u]}`;
    }
    case 'number':
    default: {
      if (Number.isInteger(cleanNum) && safePrecision === undefined) {
        return withUnicodeMinus(new Intl.NumberFormat().format(cleanNum));
      }
      return withUnicodeMinus(
        new Intl.NumberFormat(undefined, {
          minimumFractionDigits: safePrecision ?? 0,
          maximumFractionDigits: safePrecision ?? 2,
        }).format(cleanNum)
      );
    }
  }
}
