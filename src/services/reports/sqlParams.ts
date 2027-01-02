import type { StateVarSpec } from './schema';

export type SqlTokenKind =
  | 'word'
  | 'param'
  | 'unsupported_param'
  | 'number'
  | 'string'
  | 'ident'
  | 'punct'
  | 'comment'
  | 'whitespace';

export interface SqlToken {
  kind: SqlTokenKind;
  value: string;
  start: number;
  end: number;
  line: number;
  column: number;
}

export interface SqlParamRef {
  name: string;
  /** Full token text including `$` */
  raw: string;
  line: number;
  column: number;
  /** Set if the author wrote dotted syntax like `$row.col` or `$dates.start` */
  dottedSuffix?: string;
}

export interface SqlAnalysisIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  line: number;
  column: number;
  suggestion?: string;
}

export interface SqlQueryAnalysis {
  params: SqlParamRef[];
  uniqueParamNames: string[];
  issues: SqlAnalysisIssue[];
}

const VALID_PARAM_IDENT_CHAR = /[a-zA-Z0-9_]/;
const VALID_PARAM_START_CHAR = /[a-zA-Z_]/;

/**
 * Span-aware SQLite tokenizer that skips comments and quoted literals/identifiers accurately,
 * preserving exact line & column offsets for static diagnostics.
 */
export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = sql.length;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++) {
      if (sql[i] === '\n') {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };

  while (i < n) {
    const start = i;
    const startLine = line;
    const startCol = col;
    const ch = sql[i];
    const next = sql[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      while (i < n && (sql[i] === ' ' || sql[i] === '\t' || sql[i] === '\r' || sql[i] === '\n')) {
        advance();
      }
      tokens.push({
        kind: 'whitespace',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Line comment (-- ...)
    if (ch === '-' && next === '-') {
      advance(2);
      while (i < n && sql[i] !== '\n') advance();
      tokens.push({
        kind: 'comment',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Block comment (/* ... */)
    if (ch === '/' && next === '*') {
      advance(2);
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) advance();
      if (i < n) advance(2);
      tokens.push({
        kind: 'comment',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      advance();
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            advance(2);
            continue;
          }
          advance();
          break;
        }
        advance();
      }
      tokens.push({
        kind: 'string',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Double-quoted or backtick identifier
    if (ch === '"' || ch === '`') {
      const quote = ch;
      advance();
      while (i < n) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            advance(2);
            continue;
          }
          advance();
          break;
        }
        advance();
      }
      tokens.push({
        kind: 'ident',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Bracket-quoted identifier [col name]
    if (ch === '[') {
      advance();
      while (i < n && sql[i] !== ']') advance();
      if (i < n) advance();
      tokens.push({
        kind: 'ident',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Named bind parameter ($name)
    if (ch === '$' && next && VALID_PARAM_START_CHAR.test(next)) {
      advance(2);
      while (i < n && VALID_PARAM_IDENT_CHAR.test(sql[i])) advance();
      tokens.push({
        kind: 'param',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Unsupported SQLite parameter syntaxes (:name, @name, ?) — reject explicitly instead of binding NULL
    if (((ch === ':' || ch === '@') && next && VALID_PARAM_START_CHAR.test(next)) || ch === '?') {
      if (ch === '?') {
        advance();
        while (i < n && sql[i] >= '0' && sql[i] <= '9') advance();
      } else {
        advance(2);
        while (i < n && VALID_PARAM_IDENT_CHAR.test(sql[i])) advance();
      }
      tokens.push({
        kind: 'unsupported_param',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Number literal
    if (ch >= '0' && ch <= '9') {
      while (i < n && sql[i] >= '0' && sql[i] <= '9') advance();
      if (i < n && sql[i] === '.' && i + 1 < n && sql[i + 1] >= '0' && sql[i + 1] <= '9') {
        advance();
        while (i < n && sql[i] >= '0' && sql[i] <= '9') advance();
      }
      tokens.push({
        kind: 'number',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Bare word / identifier
    if (VALID_PARAM_START_CHAR.test(ch)) {
      while (i < n && VALID_PARAM_IDENT_CHAR.test(sql[i])) advance();
      tokens.push({
        kind: 'word',
        value: sql.slice(start, i),
        start,
        end: i,
        line: startLine,
        column: startCol,
      });
      continue;
    }

    // Punctuation / operator
    advance();
    tokens.push({
      kind: 'punct',
      value: ch,
      start,
      end: i,
      line: startLine,
      column: startCol,
    });
  }

  return tokens;
}

/**
 * Analyze a standard SQLite report query:
 * - Extracts all `$param` bindings
 * - Flags SQLite-invalid dotted params (`$row.col`, `$dates.start`)
 * - Flags undeclared `$param` names when `declaredState` is provided
 * - Lints `ORDER BY $param` (constant sort trap) and nullable `LIMIT $param`
 */
export function analyzeSqlQuery(
  sql: string,
  declaredState?: Record<string, StateVarSpec>
): SqlQueryAnalysis {
  const allTokens = tokenizeSql(sql);
  const sig = allTokens.filter((t) => t.kind !== 'whitespace' && t.kind !== 'comment');
  const params: SqlParamRef[] = [];
  const uniqueSet = new Set<string>();
  const issues: SqlAnalysisIssue[] = [];

  for (let i = 0; i < sig.length; i++) {
    const tok = sig[i];

    // Check `ORDER BY $param` trap
    if (
      tok.kind === 'word' &&
      tok.value.toUpperCase() === 'ORDER' &&
      sig[i + 1]?.kind === 'word' &&
      sig[i + 1].value.toUpperCase() === 'BY' &&
      sig[i + 2]?.kind === 'param'
    ) {
      const pTok = sig[i + 2];
      issues.push({
        severity: 'error',
        code: 'SQL_CONSTANT_ORDER_BY',
        message: `ORDER BY ${pTok.value} sorts by a constant in SQLite. Use CASE WHEN ${pTok.value} = '...' THEN col END instead.`,
        line: pTok.line,
        column: pTok.column,
      });
    }

    // Check `LIMIT $param` with nullable state var
    if (
      tok.kind === 'word' &&
      tok.value.toUpperCase() === 'LIMIT' &&
      sig[i + 1]?.kind === 'param' &&
      declaredState
    ) {
      const pTok = sig[i + 1];
      const pName = pTok.value.slice(1);
      const spec = declaredState[pName];
      if (spec && (spec.type === 'number?' || spec.type === 'string?' || spec.type === 'boolean?')) {
        issues.push({
          severity: 'error',
          code: 'SQL_NULLABLE_LIMIT',
          message: `LIMIT ${pTok.value} uses nullable state "${pName}". SQLite throws "datatype mismatch" when LIMIT is NULL; use COALESCE(${pTok.value}, 100) or a non-nullable number.`,
          line: pTok.line,
          column: pTok.column,
        });
      }
    }

    if (tok.kind === 'unsupported_param') {
      const suggested =
        tok.value.length > 1 && (tok.value[0] === ':' || tok.value[0] === '@')
          ? `$${tok.value.slice(1)}`
          : undefined;
      issues.push({
        severity: 'error',
        code: 'UNSUPPORTED_SQL_PARAM',
        message: `Unsupported SQL parameter syntax "${tok.value}". Cubic Reports only supports $name parameters${
          suggested ? ` (use "${suggested}")` : ''
        }.`,
        suggestion: suggested,
        line: tok.line,
        column: tok.column,
      });
      continue;
    }

    if (tok.kind === 'param') {
      const name = tok.value.slice(1);
      let dottedSuffix: string | undefined;

      // Catch dotted syntax like `$row.case_id` or `$dates.start`
      if (sig[i + 1]?.kind === 'punct' && sig[i + 1].value === '.' && sig[i + 2]?.kind === 'word') {
        dottedSuffix = sig[i + 2].value;
        issues.push({
          severity: 'error',
          code: 'SQL_DOTTED_PARAM',
          message: `Dotted SQL parameter "${tok.value}.${dottedSuffix}" is invalid SQLite syntax. ${
            name === 'row'
              ? 'Use a single partitioned query and slice rows in the UI with `match:`.'
              : `Use json_extract(${tok.value}, '$.${dottedSuffix}') or separate scalar state variables.`
          }`,
          line: tok.line,
          column: tok.column,
        });
      }

      params.push({
        name,
        raw: tok.value,
        line: tok.line,
        column: tok.column,
        dottedSuffix,
      });
      uniqueSet.add(name);

      if (declaredState && !dottedSuffix && !Object.prototype.hasOwnProperty.call(declaredState, name)) {
        const available = Object.keys(declaredState);
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_SQL_PARAM',
          message: `SQL parameter "$${name}" is not declared in frontmatter state.${
            available.length > 0 ? ` Declared state: [${available.join(', ')}].` : ''
          }`,
          line: tok.line,
          column: tok.column,
        });
      }
    }
  }

  return {
    params,
    uniqueParamNames: Array.from(uniqueSet),
    issues,
  };
}

export type SqlBindScalar = string | number | null;

/**
 * Convert typed report page state values into deterministic SQLite bind scalars (`$name -> scalar`).
 * - Arrays (`string[]`, `number[]`) and `date_range` objects are serialized as JSON text for `json_each` / `json_extract`.
 * - Booleans are converted to `1` / `0` (preserving `null` for `boolean?`).
 * - Throws if any referenced `$param` is undeclared (never silently binds missing params to NULL).
 */
export function buildSqlBindParams(
  referencedParams: readonly string[],
  stateDefs: Record<string, StateVarSpec>,
  stateValues: Record<string, unknown>
): { bindings: Record<string, SqlBindScalar>; canonicalKey: string; error?: string } {
  const bindings: Record<string, SqlBindScalar> = {};
  const sorted = [...referencedParams].sort();

  for (const name of sorted) {
    if (!Object.prototype.hasOwnProperty.call(stateDefs, name)) {
      return {
        bindings: {},
        canonicalKey: '',
        error: `Undeclared SQL parameter "$${name}". Declare "${name}" in frontmatter state.`,
      };
    }
    const spec = stateDefs[name];
    const val = Object.prototype.hasOwnProperty.call(stateValues, name)
      ? stateValues[name]
      : spec.default;

    if (spec.type === 'string[]' || spec.type === 'number[]') {
      const arr = Array.isArray(val) ? val : [];
      bindings[`$${name}`] = JSON.stringify(arr);
    } else if (spec.type === 'date_range') {
      const obj =
        val && typeof val === 'object' && !Array.isArray(val)
          ? (val as { start?: string | null; end?: string | null })
          : { start: null, end: null };
      bindings[`$${name}`] = JSON.stringify({
        start: obj.start ?? null,
        end: obj.end ?? null,
      });
    } else if (val === null || val === undefined) {
      bindings[`$${name}`] = null;
    } else if (typeof val === 'boolean') {
      bindings[`$${name}`] = val ? 1 : 0;
    } else if (typeof val === 'number') {
      bindings[`$${name}`] = Number.isFinite(val) ? val : null;
    } else {
      bindings[`$${name}`] = String(val);
    }
  }

  return {
    bindings,
    canonicalKey: JSON.stringify(bindings),
  };
}

const FORBIDDEN_SQL_KEYWORDS =
  /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|VACUUM|REINDEX|PRAGMA|SAVEPOINT)\b/i;

/**
 * Strip SQL comments (`-- ...`, `/* ... *\/`) and quoted string/identifier literals so we can
 * accurately validate single-statement read-only SQL without false positives inside string values.
 */
function stripSqlCommentsAndLiterals(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i = Math.min(n, i + 2);
      out += ' ';
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' "" ';
      continue;
    }

    if (ch === '[') {
      i += 1;
      while (i < n && sql[i] !== ']') i += 1;
      i = Math.min(n, i + 1);
      out += ' "" ';
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Strictly validates that a query is a single read-only `SELECT` / `WITH` / `EXPLAIN` statement
 * with zero mutating keywords (`DELETE`, `INSERT`, `UPDATE`, `DROP`, `PRAGMA`, `ATTACH`, etc.)
 * and zero chained statements after `;`.
 */
export function validateReadOnlySingleStatement(sql: string): string | null {
  const cleaned = stripSqlCommentsAndLiterals(sql).trim();
  if (!cleaned) return 'Empty SQL query.';

  const withoutTrailingSemicolon = cleaned.replace(/;+\s*$/, '');
  if (withoutTrailingSemicolon.includes(';')) {
    return 'Only a single read-only SQL statement is allowed per query block.';
  }

  if (!/^(?:SELECT|WITH|EXPLAIN)\b/i.test(withoutTrailingSemicolon)) {
    return 'Only read-only SELECT / WITH / EXPLAIN queries are allowed in reports.';
  }

  if (FORBIDDEN_SQL_KEYWORDS.test(withoutTrailingSemicolon)) {
    return 'Write, schema, and PRAGMA statements are not allowed in read-only report queries.';
  }

  return null;
}
