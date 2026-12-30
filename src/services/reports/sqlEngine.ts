import type { SqlJsStatic } from 'sql.js';
import type { ReportSourceColumnSchema, ReportValueFormat } from './parser';
import type { SqlQueryResult, SqlWorkerRequest, SqlWorkerResponse } from './sqlWorker';

export type { SqlQueryResult };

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
  queries: { name: string; sql: string }[],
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
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return String(val);

  const safePrecision = clampPrecision(precision);
  // Normalize -0 / tiny floating-point dust near zero so we never display "−0.0%"
  const cleanNum = Math.abs(num) < 1e-12 ? 0 : num;

  switch (format) {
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
        new Intl.NumberFormat(undefined, {
          style: 'currency',
          currency: 'USD',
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
