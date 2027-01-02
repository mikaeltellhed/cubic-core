import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import type { ReportSourceColumnSchema } from './parser';
import { validateReadOnlySingleStatement } from './sqlParams';

export { validateReadOnlySingleStatement };

export interface SqlQueryInput {
  name: string;
  sql: string;
  params?: Record<string, string | number | null>;
}

export type SqlWorkerRequest =
  | {
      type?: 'oneshot';
      id: number;
      tables: Record<string, Record<string, unknown>[]>;
      tableSchemas?: Record<string, ReportSourceColumnSchema[]>;
      queries: SqlQueryInput[];
      maxRowsPerQuery?: number;
    }
  | {
      type: 'init_session';
      id: number;
      sessionId: string;
      tables: Record<string, Record<string, unknown>[]>;
      tableSchemas?: Record<string, ReportSourceColumnSchema[]>;
    }
  | {
      type: 'run_session';
      id: number;
      sessionId: string;
      queries: SqlQueryInput[];
      maxRowsPerQuery?: number;
    }
  | {
      type: 'dispose_session';
      id: number;
      sessionId: string;
    };

export interface SqlQueryResult {
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
  durationMs: number;
  truncated?: boolean;
  error?: string;
}

export interface SqlWorkerResponse {
  id: number;
  type?: 'oneshot' | 'init_session' | 'run_session' | 'dispose_session';
  results: Record<string, SqlQueryResult>;
  tableErrors?: Record<string, string>;
  totalDurationMs: number;
  fatalError?: string;
}

const DEFAULT_MAX_ROWS_PER_QUERY = 10_000;
const TYPE_SAMPLE_MAX_ROWS = 5_000;

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({
      locateFile: () => sqlWasmUrl,
    }).catch((err) => {
      // Reset cached promise so transient WASM fetch errors can recover on retry
      sqlJsPromise = null;
      throw err;
    });
  }
  return sqlJsPromise;
}

const VALID_TABLE_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const BUILTIN_TABLE_SCHEMAS: Record<string, string> = {
  cubic_issues:
    '"repo" TEXT, "number" INTEGER, "title" TEXT, "state" TEXT, "state_reason" TEXT, "status" TEXT, "status_category" TEXT, "type" TEXT, "author" TEXT, "assignees" TEXT, "labels" TEXT, "milestone" INTEGER, "comments" INTEGER, "created_at" TEXT, "updated_at" TEXT, "closed_at" TEXT, "url" TEXT',
  cubic_pull_requests:
    '"repo" TEXT, "number" INTEGER, "title" TEXT, "state" TEXT, "draft" INTEGER, "merged" INTEGER, "author" TEXT, "assignees" TEXT, "labels" TEXT, "head_ref" TEXT, "base_ref" TEXT, "additions" INTEGER, "deletions" INTEGER, "changed_files" INTEGER, "comments" INTEGER, "created_at" TEXT, "updated_at" TEXT, "merged_at" TEXT, "closed_at" TEXT, "url" TEXT',
};

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

/** Deduplicate case-insensitive column names, merge declared schema columns, & reject empty keys cleanly */
function normalizeTableColumns(
  rows: Record<string, unknown>[],
  declaredSchema?: ReportSourceColumnSchema[]
): {
  columns: { rawKey: string; sqlName: string }[];
  types: Record<string, 'INTEGER' | 'REAL' | 'TEXT'>;
} {
  const columns: { rawKey: string; sqlName: string }[] = [];
  const rawSeen = new Set<string>();
  const lowerUsed = new Set<string>();
  const declaredTypes = new Map<string, 'INTEGER' | 'REAL' | 'TEXT'>();

  if (declaredSchema) {
    for (const col of declaredSchema) {
      if (col.type) declaredTypes.set(col.name.toLowerCase(), col.type);
    }
  }

  for (let i = 0; i < rows.length; i++) {
    for (const rawKey of Object.keys(rows[i])) {
      if (rawSeen.has(rawKey)) continue;
      rawSeen.add(rawKey);
      const base = rawKey.trim() || 'col';
      let candidate = base;
      let suffix = 2;
      while (lowerUsed.has(candidate.toLowerCase())) {
        candidate = `${base}_${suffix++}`;
      }
      lowerUsed.add(candidate.toLowerCase());
      columns.push({ rawKey, sqlName: candidate });
    }
  }

  // Ensure any declared schema column not present in data rows still exists on the table
  if (declaredSchema) {
    for (const col of declaredSchema) {
      const name = col.name.trim();
      if (!name || lowerUsed.has(name.toLowerCase())) continue;
      lowerUsed.add(name.toLowerCase());
      columns.push({ rawKey: name, sqlName: name });
    }
  }

  const sampleLimit = Math.min(rows.length, TYPE_SAMPLE_MAX_ROWS);
  const types: Record<string, 'INTEGER' | 'REAL' | 'TEXT'> = {};
  for (const col of columns) {
    let sawInt = false;
    let sawFloat = false;
    let sawText = false;
    for (let i = 0; i < sampleLimit; i++) {
      const v = rows[i][col.rawKey];
      if (v === null || v === undefined) continue;
      if (typeof v === 'boolean') {
        sawInt = true;
      } else if (typeof v === 'number') {
        if (Number.isInteger(v)) sawInt = true;
        else sawFloat = true;
      } else {
        sawText = true;
        break;
      }
    }
    if (sawText) types[col.sqlName] = 'TEXT';
    else if (sawFloat) types[col.sqlName] = 'REAL';
    else if (sawInt) types[col.sqlName] = 'INTEGER';
    else types[col.sqlName] = declaredTypes.get(col.sqlName.toLowerCase()) ?? 'TEXT';
  }

  return { columns, types };
}

function toSqlBinding(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function populateTable(
  db: Database,
  tableName: string,
  rows: Record<string, unknown>[],
  declaredSchema?: ReportSourceColumnSchema[]
): void {
  if (!VALID_TABLE_NAME.test(tableName)) return;
  if (rows.length === 0) {
    const knownSchema = BUILTIN_TABLE_SCHEMAS[tableName.toLowerCase()];
    if (declaredSchema && declaredSchema.length > 0) {
      const used = new Set<string>();
      const defs: string[] = [];
      for (const c of declaredSchema) {
        const name = c.name.trim();
        if (!name || used.has(name.toLowerCase())) continue;
        used.add(name.toLowerCase());
        defs.push(`${quoteIdent(name)} ${c.type ?? 'TEXT'}`);
      }
      if (defs.length > 0) {
        db.run(`CREATE TABLE ${quoteIdent(tableName)} (${defs.join(', ')})`);
        return;
      }
    }
    db.run(
      `CREATE TABLE ${quoteIdent(tableName)} (${knownSchema ?? '"_empty" INTEGER'})`
    );
    return;
  }

  const { columns, types } = normalizeTableColumns(rows, declaredSchema);
  if (columns.length === 0) {
    const knownSchema = BUILTIN_TABLE_SCHEMAS[tableName.toLowerCase()];
    db.run(
      `CREATE TABLE ${quoteIdent(tableName)} (${knownSchema ?? '"_empty" INTEGER'})`
    );
    return;
  }

  const colDefs = columns.map((c) => `${quoteIdent(c.sqlName)} ${types[c.sqlName]}`).join(', ');
  db.run(`CREATE TABLE ${quoteIdent(tableName)} (${colDefs})`);

  const placeholders = columns.map(() => '?').join(', ');
  const insertSql = `INSERT INTO ${quoteIdent(tableName)} (${columns.map((c) => quoteIdent(c.sqlName)).join(', ')}) VALUES (${placeholders})`;

  let inTx = false;
  let stmt: ReturnType<Database['prepare']> | null = null;
  try {
    stmt = db.prepare(insertSql);
    db.run('BEGIN TRANSACTION');
    inTx = true;
    for (const row of rows) {
      const vals = columns.map((c) => toSqlBinding(row[c.rawKey]));
      stmt.run(vals);
    }
    db.run('COMMIT');
    inTx = false;
  } catch (err) {
    if (inTx) {
      try {
        db.run('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    stmt?.free();
  }
}

function disambiguateResultColumns(cols: string[]): string[] {
  const used = new Set<string>();
  return cols.map((raw) => {
    let candidate = raw;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${raw}_${suffix}`;
      suffix += 1;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

const MAX_RESULT_BYTES_PER_QUERY = 8 * 1024 * 1024;

export function createPopulatedDatabase(
  SQL: SqlJsStatic,
  tables: Record<string, Record<string, unknown>[]>,
  tableSchemas?: Record<string, ReportSourceColumnSchema[]>
): { db: Database; tableErrors: Record<string, string>; durationMs: number } {
  const start = performance.now();
  const db = new SQL.Database();
  const tableErrors: Record<string, string> = {};

  for (const [name, rows] of Object.entries(tables)) {
    try {
      populateTable(db, name, rows, tableSchemas?.[name]);
    } catch (err) {
      tableErrors[name] = err instanceof Error ? err.message : String(err);
    }
  }

  // Enforce SQLite engine-level read-only mode before running any user-supplied SQL
  db.run('PRAGMA query_only = ON;');

  return {
    db,
    tableErrors,
    durationMs: Math.round((performance.now() - start) * 10) / 10,
  };
}

export function runPreparedQueriesOnOpenDb(
  db: Database,
  queries: SqlQueryInput[],
  maxRowsPerQuery = DEFAULT_MAX_ROWS_PER_QUERY
): { results: Record<string, SqlQueryResult>; totalDurationMs: number } {
  const totalStart = performance.now();
  const results: Record<string, SqlQueryResult> = {};

  for (const q of queries) {
    const start = performance.now();
    const validationErr = validateReadOnlySingleStatement(q.sql);
    if (validationErr) {
      results[q.name] = {
        name: q.name,
        columns: [],
        rows: [],
        durationMs: Math.round((performance.now() - start) * 10) / 10,
        error: validationErr,
      };
      continue;
    }

    try {
      const stmt = db.prepare(q.sql.trim());
      try {
        if (q.params && Object.keys(q.params).length > 0) {
          stmt.bind(q.params);
        }
        const rawCols = stmt.getColumnNames();
        const cols = disambiguateResultColumns(rawCols);
        const rows: Record<string, unknown>[] = [];
        let truncated = false;
        let approxBytes = 0;

        while (stmt.step()) {
          if (rows.length >= maxRowsPerQuery || approxBytes >= MAX_RESULT_BYTES_PER_QUERY) {
            truncated = true;
            break;
          }
          const tuple = stmt.get();
          const obj: Record<string, unknown> = Object.create(null);
          for (let c = 0; c < cols.length; c++) {
            const v = tuple[c];
            obj[cols[c]] = v;
            if (typeof v === 'string') approxBytes += v.length * 2;
            else approxBytes += 16;
          }
          rows.push(obj);
        }
        results[q.name] = {
          name: q.name,
          columns: cols,
          rows,
          durationMs: Math.round((performance.now() - start) * 10) / 10,
          ...(truncated ? { truncated: true } : {}),
        };
      } finally {
        stmt.free();
      }
    } catch (err) {
      results[q.name] = {
        name: q.name,
        columns: [],
        rows: [],
        durationMs: Math.round((performance.now() - start) * 10) / 10,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    results,
    totalDurationMs: Math.round((performance.now() - totalStart) * 10) / 10,
  };
}

export function runQueriesOnDatabase(
  SQL: SqlJsStatic,
  tables: Record<string, Record<string, unknown>[]>,
  queries: SqlQueryInput[],
  maxRowsPerQuery = DEFAULT_MAX_ROWS_PER_QUERY,
  tableSchemas?: Record<string, ReportSourceColumnSchema[]>
): {
  results: Record<string, SqlQueryResult>;
  tableErrors: Record<string, string>;
  totalDurationMs: number;
} {
  const totalStart = performance.now();
  const { db, tableErrors } = createPopulatedDatabase(SQL, tables, tableSchemas);

  try {
    const { results } = runPreparedQueriesOnOpenDb(db, queries, maxRowsPerQuery);
    return {
      results,
      tableErrors,
      totalDurationMs: Math.round((performance.now() - totalStart) * 10) / 10,
    };
  } finally {
    db.close();
  }
}

const residentSessions = new Map<string, Database>();

// Web Worker message handler (guarded so this module can also be imported in Node/Vitest tests)
if (
  typeof self !== 'undefined' &&
  typeof (self as unknown as Worker).postMessage === 'function' &&
  typeof window === 'undefined'
) {
  const workerSelf = self as unknown as {
    onmessage: ((ev: MessageEvent<SqlWorkerRequest>) => void) | null;
    postMessage: (msg: SqlWorkerResponse) => void;
  };
  workerSelf.onmessage = async (event: MessageEvent<SqlWorkerRequest>) => {
    const req = event.data;
    try {
      if (req.type === 'dispose_session') {
        const prev = residentSessions.get(req.sessionId);
        if (prev) {
          prev.close();
          residentSessions.delete(req.sessionId);
        }
        workerSelf.postMessage({
          id: req.id,
          type: 'dispose_session',
          results: {},
          totalDurationMs: 0,
        });
        return;
      }

      const SQL = await getSqlJs();

      if (req.type === 'init_session') {
        const prev = residentSessions.get(req.sessionId);
        if (prev) {
          prev.close();
          residentSessions.delete(req.sessionId);
        }
        const { db, tableErrors, durationMs } = createPopulatedDatabase(
          SQL,
          req.tables,
          req.tableSchemas
        );
        residentSessions.set(req.sessionId, db);
        workerSelf.postMessage({
          id: req.id,
          type: 'init_session',
          results: {},
          tableErrors,
          totalDurationMs: durationMs,
        });
        return;
      }

      if (req.type === 'run_session') {
        const db = residentSessions.get(req.sessionId);
        if (!db) {
          workerSelf.postMessage({
            id: req.id,
            type: 'run_session',
            results: {},
            totalDurationMs: 0,
            fatalError: `SQLite session "${req.sessionId}" is not initialized.`,
          });
          return;
        }
        const { results, totalDurationMs } = runPreparedQueriesOnOpenDb(
          db,
          req.queries,
          req.maxRowsPerQuery
        );
        workerSelf.postMessage({
          id: req.id,
          type: 'run_session',
          results,
          totalDurationMs,
        });
        return;
      }

      // Default legacy oneshot path
      const { results, tableErrors, totalDurationMs } = runQueriesOnDatabase(
        SQL,
        req.tables,
        req.queries,
        req.maxRowsPerQuery,
        req.tableSchemas
      );
      workerSelf.postMessage({
        id: req.id,
        type: 'oneshot',
        results,
        tableErrors,
        totalDurationMs,
      });
    } catch (err) {
      workerSelf.postMessage({
        id: req.id,
        type: req.type ?? 'oneshot',
        results: {},
        totalDurationMs: 0,
        fatalError: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
