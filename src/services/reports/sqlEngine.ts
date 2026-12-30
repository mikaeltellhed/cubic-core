import type { SqlQueryResult, SqlWorkerRequest, SqlWorkerResponse } from './sqlWorker';

export type { SqlQueryResult };

export interface ExecuteReportQueriesResult {
  results: Record<string, SqlQueryResult>;
  totalDurationMs: number;
}

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<
  number,
  {
    resolve: (res: ExecuteReportQueriesResult) => void;
    reject: (err: Error) => void;
  }
>();

function getWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('./sqlWorker.ts', import.meta.url), { type: 'module' });
    sharedWorker.onmessage = (ev: MessageEvent<SqlWorkerResponse>) => {
      const { id, results, totalDurationMs, fatalError } = ev.data;
      const pending = pendingRequests.get(id);
      if (!pending) return;
      pendingRequests.delete(id);
      if (fatalError) {
        pending.reject(new Error(fatalError));
      } else {
        pending.resolve({ results, totalDurationMs });
      }
    };
    sharedWorker.onerror = (err) => {
      const error = new Error(err.message || 'SQLite report worker crashed.');
      for (const [, p] of pendingRequests) {
        p.reject(error);
      }
      pendingRequests.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
    };
  }
  return sharedWorker;
}

/**
 * Execute all named SQLite queries for a Cubic Report inside an isolated Web Worker
 * running self-hosted `sql.js` (`:memory:` SQLite-WASM).
 * Falls back to direct in-thread `sql.js` execution in non-browser environments (e.g. Vitest).
 */
export async function executeReportQueries(
  tables: Record<string, Record<string, unknown>[]>,
  queries: { name: string; sql: string }[]
): Promise<ExecuteReportQueriesResult> {
  if (queries.length === 0) {
    return { results: {}, totalDurationMs: 0 };
  }

  // Browser path: run off main thread in dedicated Web Worker
  if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
    const worker = getWorker();
    const id = nextRequestId++;
    return new Promise<ExecuteReportQueriesResult>((resolve, reject) => {
      pendingRequests.set(id, { resolve, reject });
      const payload: SqlWorkerRequest = { id, tables, queries };
      worker.postMessage(payload);
    });
  }

  // Fallback path (Vitest / Node): run real sql.js directly in-thread
  const [{ default: initSqlJs }, { runQueriesOnDatabase }] = await Promise.all([
    import('sql.js'),
    import('./sqlWorker'),
  ]);
  const SQL = await initSqlJs();
  return runQueriesOnDatabase(SQL, tables, queries);
}

/** Format a numeric/scalar value using Cubic Report format presets */
export function formatReportValue(
  val: unknown,
  format?:
    | 'number'
    | 'integer'
    | 'percent'
    | 'signed_percent'
    | 'signed_number'
    | 'currency'
    | 'duration_s'
    | 'bytes',
  precision?: number
): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return String(val);

  switch (format) {
    case 'percent': {
      // Values between -1.5 and 1.5 are treated as ratios (0.942 -> 94.2%) unless > 1.5 (94.2 -> 94.2%)
      const pct = Math.abs(num) <= 1.5 ? num * 100 : num;
      const digits = precision ?? (Math.abs(pct) >= 100 ? 0 : 1);
      return `${pct.toFixed(digits)}%`;
    }
    case 'signed_percent': {
      const pct = Math.abs(num) <= 1.5 ? num * 100 : num;
      const digits = precision ?? 1;
      const sign = pct < 0 ? '−' : '+';
      return `${sign}${Math.abs(pct).toFixed(digits)}%`;
    }
    case 'signed_number': {
      const sign = num < 0 ? '−' : '+';
      const formatted = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: precision ?? 0,
        maximumFractionDigits: precision ?? 2,
      }).format(Math.abs(num));
      return `${sign}${formatted}`;
    }
    case 'integer':
      return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Math.round(num));
    case 'currency':
      return new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: precision ?? 2,
        maximumFractionDigits: precision ?? 2,
      }).format(num);
    case 'duration_s': {
      if (Math.abs(num) < 1) return `${Math.round(num * 1000)}ms`;
      if (Math.abs(num) < 60) return `${num.toFixed(precision ?? 1)}s`;
      const mins = Math.floor(num / 60);
      const secs = Math.round(num % 60);
      return `${mins}m ${secs}s`;
    }
    case 'bytes': {
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let v = Math.abs(num);
      let u = 0;
      while (v >= 1024 && u < units.length - 1) {
        v /= 1024;
        u += 1;
      }
      const sign = num < 0 ? '-' : '';
      return `${sign}${v.toFixed(u === 0 ? 0 : (precision ?? 1))} ${units[u]}`;
    }
    case 'number':
    default: {
      if (Number.isInteger(num) && precision === undefined) {
        return new Intl.NumberFormat().format(num);
      }
      return new Intl.NumberFormat(undefined, {
        minimumFractionDigits: precision ?? 0,
        maximumFractionDigits: precision ?? 2,
      }).format(num);
    }
  }
}
