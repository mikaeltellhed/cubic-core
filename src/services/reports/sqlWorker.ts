import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

export interface SqlWorkerRequest {
  id: number;
  tables: Record<string, Record<string, unknown>[]>;
  queries: { name: string; sql: string }[];
}

export interface SqlQueryResult {
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
  durationMs: number;
  error?: string;
}

export interface SqlWorkerResponse {
  id: number;
  results: Record<string, SqlQueryResult>;
  totalDurationMs: number;
  fatalError?: string;
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({
      locateFile: () => sqlWasmUrl,
    });
  }
  return sqlJsPromise;
}

const VALID_TABLE_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const ALLOWED_READ_ONLY_SQL = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:SELECT|WITH|EXPLAIN|PRAGMA)\b/i;

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function inferSqliteColumnTypes(rows: Record<string, unknown>[]): {
  columns: string[];
  types: Record<string, 'INTEGER' | 'REAL' | 'TEXT'>;
} {
  const colOrder: string[] = [];
  const colSet = new Set<string>();
  const sampleLimit = Math.min(rows.length, 200);

  for (let i = 0; i < sampleLimit; i++) {
    for (const k of Object.keys(rows[i])) {
      if (!colSet.has(k)) {
        colSet.add(k);
        colOrder.push(k);
      }
    }
  }
  // Ensure any columns that only appear later are also captured
  for (let i = sampleLimit; i < rows.length; i++) {
    for (const k of Object.keys(rows[i])) {
      if (!colSet.has(k)) {
        colSet.add(k);
        colOrder.push(k);
      }
    }
  }

  const types: Record<string, 'INTEGER' | 'REAL' | 'TEXT'> = {};
  for (const col of colOrder) {
    let sawInt = false;
    let sawFloat = false;
    let sawText = false;
    for (let i = 0; i < sampleLimit; i++) {
      const v = rows[i][col];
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
    if (sawText) types[col] = 'TEXT';
    else if (sawFloat) types[col] = 'REAL';
    else if (sawInt) types[col] = 'INTEGER';
    else types[col] = 'TEXT';
  }

  return { columns: colOrder, types };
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

const BUILTIN_TABLE_SCHEMAS: Record<string, string> = {
  cubic_issues:
    '"repo" TEXT, "number" INTEGER, "title" TEXT, "state" TEXT, "state_reason" TEXT, "status" TEXT, "status_category" TEXT, "type" TEXT, "author" TEXT, "assignees" TEXT, "labels" TEXT, "milestone" INTEGER, "comments" INTEGER, "created_at" TEXT, "updated_at" TEXT, "closed_at" TEXT, "url" TEXT',
  cubic_pull_requests:
    '"repo" TEXT, "number" INTEGER, "title" TEXT, "state" TEXT, "draft" INTEGER, "merged" INTEGER, "author" TEXT, "assignees" TEXT, "labels" TEXT, "head_ref" TEXT, "base_ref" TEXT, "additions" INTEGER, "deletions" INTEGER, "changed_files" INTEGER, "comments" INTEGER, "created_at" TEXT, "updated_at" TEXT, "merged_at" TEXT, "closed_at" TEXT, "url" TEXT',
};

function populateTable(db: Database, tableName: string, rows: Record<string, unknown>[]): void {
  if (!VALID_TABLE_NAME.test(tableName)) return;
  if (rows.length === 0) {
    const knownSchema = BUILTIN_TABLE_SCHEMAS[tableName];
    db.run(
      `CREATE TABLE ${quoteIdent(tableName)} (${knownSchema ?? '"_empty" INTEGER'})`
    );
    return;
  }

  const { columns, types } = inferSqliteColumnTypes(rows);
  if (columns.length === 0) {
    db.run(`CREATE TABLE ${quoteIdent(tableName)} ("_empty" INTEGER)`);
    return;
  }

  const colDefs = columns.map((c) => `${quoteIdent(c)} ${types[c]}`).join(', ');
  db.run(`CREATE TABLE ${quoteIdent(tableName)} (${colDefs})`);

  const placeholders = columns.map(() => '?').join(', ');
  const insertSql = `INSERT INTO ${quoteIdent(tableName)} (${columns.map(quoteIdent).join(', ')}) VALUES (${placeholders})`;

  db.run('BEGIN TRANSACTION');
  const stmt = db.prepare(insertSql);
  try {
    for (const row of rows) {
      const vals = columns.map((c) => toSqlBinding(row[c]));
      stmt.run(vals);
    }
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  } finally {
    stmt.free();
  }
}

export function runQueriesOnDatabase(
  SQL: SqlJsStatic,
  tables: Record<string, Record<string, unknown>[]>,
  queries: { name: string; sql: string }[]
): { results: Record<string, SqlQueryResult>; totalDurationMs: number } {
  const totalStart = performance.now();
  const db = new SQL.Database();
  const results: Record<string, SqlQueryResult> = {};

  try {
    for (const [name, rows] of Object.entries(tables)) {
      populateTable(db, name, rows);
    }

    for (const q of queries) {
      const start = performance.now();
      const trimmed = q.sql.trim();
      if (!ALLOWED_READ_ONLY_SQL.test(trimmed)) {
        results[q.name] = {
          name: q.name,
          columns: [],
          rows: [],
          durationMs: Math.round((performance.now() - start) * 10) / 10,
          error: 'Only read-only SELECT / WITH / EXPLAIN / PRAGMA queries are allowed in reports.',
        };
        continue;
      }

      try {
        const execResults = db.exec(trimmed);
        if (execResults.length === 0) {
          results[q.name] = {
            name: q.name,
            columns: [],
            rows: [],
            durationMs: Math.round((performance.now() - start) * 10) / 10,
          };
          continue;
        }
        const first = execResults[0];
        const rows = first.values.map((tuple) => {
          const obj: Record<string, unknown> = {};
          for (let c = 0; c < first.columns.length; c++) {
            obj[first.columns[c]] = tuple[c];
          }
          return obj;
        });
        results[q.name] = {
          name: q.name,
          columns: first.columns,
          rows,
          durationMs: Math.round((performance.now() - start) * 10) / 10,
        };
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
  } finally {
    db.close();
  }

  return {
    results,
    totalDurationMs: Math.round((performance.now() - totalStart) * 10) / 10,
  };
}

// Web Worker message handler (guarded so this module can also be imported in Node/Vitest tests)
if (typeof self !== 'undefined' && typeof (self as unknown as Worker).postMessage === 'function' && typeof window === 'undefined') {
  const workerSelf = self as unknown as {
    onmessage: ((ev: MessageEvent<SqlWorkerRequest>) => void) | null;
    postMessage: (msg: SqlWorkerResponse) => void;
  };
  workerSelf.onmessage = async (event: MessageEvent<SqlWorkerRequest>) => {
    const { id, tables, queries } = event.data;
    try {
      const SQL = await getSqlJs();
      const { results, totalDurationMs } = runQueriesOnDatabase(SQL, tables, queries);
      workerSelf.postMessage({ id, results, totalDurationMs });
    } catch (err) {
      workerSelf.postMessage({
        id,
        results: {},
        totalDurationMs: 0,
        fatalError: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
