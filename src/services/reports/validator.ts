import { compileReport, findClosestMatch } from './compiler';
import {
  evaluateAst,
  evaluateTemplate,
  evaluateTemplateString,
  extractAstDependencies,
  extractTemplateDependencies,
  isEmptyValue,
  isTruthyValue,
  parseTemplate,
  type ExprEvalContext,
  type QueryEvalSnapshot,
} from './expr';
import type { ReportLayoutMode, ReportSourceColumnSchema } from './parser';
import type { CompiledReport, ReportNode, StateValue } from './schema';
import { createReportSqlSession, formatReportValue, type SqlQueryResult } from './sqlEngine';
import { buildSqlBindParams } from './sqlParams';
import {
  applyCliStateOverrides,
  buildReportStateQueryString,
  buildRowPartitionMap,
  createInitialState,
  decodeSafeJsonArray,
  lookupPartitionRows,
} from './stateStore';

export interface ReportValidationIssue {
  severity: 'error' | 'warning';
  block: string;
  message: string;
  code?: string;
  line?: number;
  column?: number;
  suggestion?: string;
  available?: string[];
}

export interface ReportQuerySummary {
  name: string;
  rowCount: number;
  columns: string[];
  durationMs: number;
  lazy?: boolean;
  skipped?: boolean;
  truncated?: boolean;
  error?: string;
}

export interface RenderedNodeSnapshot {
  kind: string;
  id: string;
  visible: boolean;
  summary?: string;
  details?: Record<string, unknown>;
  children?: RenderedNodeSnapshot[];
}

export interface RenderedReportSnapshot {
  state: Record<string, StateValue>;
  shareUrlQuery: string;
  nodes: RenderedNodeSnapshot[];
  overlays: {
    id: string;
    presentation: string;
    bind: string;
    open: boolean;
    title?: string;
    subtitle?: string;
    children?: RenderedNodeSnapshot[];
  }[];
}

export interface ReportValidationResult {
  ok: boolean;
  reportVersion: 1 | 2;
  isCubicReport: boolean;
  isInteractive: boolean;
  title?: string;
  layout: ReportLayoutMode;
  errors: ReportValidationIssue[];
  warnings: ReportValidationIssue[];
  queries: ReportQuerySummary[];
  blocks: {
    sql: number;
    kpi: number;
    chart: number;
    table: number;
    repeat: number;
    overlay: number;
    controls: number;
  };
  render?: RenderedReportSnapshot;
}

function buildQuerySnapshots(
  results: Record<string, SqlQueryResult>
): Record<string, QueryEvalSnapshot> {
  const out: Record<string, QueryEvalSnapshot> = {};
  for (const [name, res] of Object.entries(results)) {
    out[name] = {
      rows: res.rows,
      first: res.rows[0] ?? null,
      count: res.rows.length,
      loading: false,
      truncated: Boolean(res.truncated),
      error: res.error ?? null,
    };
  }
  return out;
}

function getExactColumnError(
  columns: readonly string[],
  colName: string
): { exact: boolean; caseMismatch?: string; suggestion?: string } {
  if (columns.includes(colName)) return { exact: true };
  const ci = columns.find((c) => c.toLowerCase() === colName.toLowerCase());
  if (ci) return { exact: false, caseMismatch: ci, suggestion: ci };
  return { exact: false, suggestion: findClosestMatch(colName, columns) };
}

function renderNodeToSnapshot(
  node: ReportNode,
  ctx: ExprEvalContext,
  results: Record<string, SqlQueryResult>,
  depth = 0
): RenderedNodeSnapshot {
  if (depth > 14) {
    return { kind: node.kind, id: node.id, visible: false, summary: '(max depth)' };
  }

  if (node.when && !isTruthyValue(evaluateAst(node.when.ast, ctx))) {
    return { kind: node.kind, id: node.id, visible: false };
  }

  const resolveMatchedRows = (
    queryName: string,
    match?: Record<string, { ast: import('./expr').ExprAst }>
  ): Record<string, unknown>[] => {
    const res = results[queryName];
    if (!res) return [];
    if (!match) return res.rows;
    const matchVals: Record<string, unknown> = {};
    for (const [col, expr] of Object.entries(match)) {
      matchVals[col] = evaluateAst(expr.ast, ctx);
    }
    const pMap = buildRowPartitionMap(res.rows, Object.keys(matchVals));
    return lookupPartitionRows(pMap, matchVals);
  };

  switch (node.kind) {
    case 'prose': {
      let text = node.markdown.trim();
      if (node.interpolate && text.includes('{{')) {
        const parsed = parseTemplate(text);
        if (parsed.template) {
          text = evaluateTemplateString(parsed.template, ctx);
        }
      }
      return { kind: 'prose', id: node.id, visible: true, summary: text.slice(0, 120) };
    }
    case 'row':
    case 'stack':
    case 'grid':
      return {
        kind: node.kind,
        id: node.id,
        visible: true,
        children: node.children.map((c) => renderNodeToSnapshot(c, ctx, results, depth + 1)),
      };
    case 'details':
      return {
        kind: 'details',
        id: node.id,
        visible: true,
        summary: evaluateTemplateString(node.label, ctx),
        children: node.children.map((c) => renderNodeToSnapshot(c, ctx, results, depth + 1)),
      };
    case 'select': {
      const val = ctx.state[node.bind];
      const dynCount = node.optionsQuery ? (results[node.optionsQuery]?.rows.length ?? 0) : undefined;
      return {
        kind: 'select',
        id: node.id,
        visible: true,
        summary: `bind=${node.bind} (${node.as}) = ${JSON.stringify(val)}`,
        details: {
          bind: node.bind,
          as: node.as,
          value: val,
          optionsCount: dynCount ?? node.options?.length ?? 0,
        },
      };
    }
    case 'search':
      return {
        kind: 'search',
        id: node.id,
        visible: true,
        summary: `bind=${node.bind} = ${JSON.stringify(ctx.state[node.bind])}`,
      };
    case 'toggle':
      return {
        kind: 'toggle',
        id: node.id,
        visible: true,
        summary: `${node.label} (${node.bind}=${JSON.stringify(ctx.state[node.bind])})`,
      };
    case 'date_range':
      return {
        kind: 'date_range',
        id: node.id,
        visible: true,
        summary: Array.isArray(node.bind)
          ? `${node.bind[0]}=${JSON.stringify(ctx.state[node.bind[0]])} .. ${node.bind[1]}=${JSON.stringify(ctx.state[node.bind[1]])}`
          : `${node.bind}=${JSON.stringify(ctx.state[node.bind])}`,
      };
    case 'button': {
      const active = node.active ? isTruthyValue(evaluateAst(node.active.ast, ctx)) : false;
      const label = evaluateTemplateString(node.label, ctx);
      return {
        kind: 'button',
        id: node.id,
        visible: true,
        summary: `[${label}]${active ? ' (active)' : ''}`,
      };
    }
    case 'text':
    case 'markdown': {
      const val = evaluateTemplateString(node.value, ctx);
      return {
        kind: node.kind,
        id: node.id,
        visible: true,
        summary: val.slice(0, 120),
      };
    }
    case 'badge': {
      const val = evaluateTemplateString(node.value, ctx);
      const tone = node.tone ? evaluateTemplateString(node.tone, ctx) : 'default';
      return {
        kind: 'badge',
        id: node.id,
        visible: true,
        summary: `${val} (${tone})`,
      };
    }
    case 'progress': {
      const raw = evaluateTemplate(node.value, ctx);
      const num = typeof raw === 'number' ? raw : Number(raw);
      const max = node.max ?? 1;
      const formatted = Number.isFinite(num)
        ? formatReportValue(num, node.format ?? 'percent')
        : '—';
      return {
        kind: 'progress',
        id: node.id,
        visible: true,
        summary: `${formatted} (${Number.isFinite(num) ? Math.round((num / max) * 100) : 0}%)`,
      };
    }
    case 'sparkline': {
      const raw = evaluateAst(node.fromJson.ast, ctx);
      const decoded = decodeSafeJsonArray(raw);
      const nums = decoded.rawValues
        .map((v) => (v === null || v === undefined ? null : Number(v)))
        .filter((v): v is number => v !== null && Number.isFinite(v));
      return {
        kind: 'sparkline',
        id: node.id,
        visible: true,
        summary:
          nums.length > 0
            ? `${decoded.rawValues.length} pts (min=${Math.min(...nums)}, max=${Math.max(...nums)})`
            : `${decoded.rawValues.length} pts (empty)`,
      };
    }
    case 'chart': {
      const cfg = node.config;
      if (!cfg) return { kind: 'chart', id: node.id, visible: true, summary: '(invalid config)' };
      const rows = resolveMatchedRows(cfg.query, node.match);
      const series = cfg.series
        ? Array.from(new Set(rows.map((r) => String(r[cfg.series!] ?? ''))))
        : [];
      const yNums = rows
        .map((r) => Number(r[cfg.y]))
        .filter((v) => Number.isFinite(v));
      return {
        kind: 'chart',
        id: node.id,
        visible: true,
        summary: `${cfg.title ?? cfg.query} (${cfg.type}) — ${rows.length} pts${
          yNums.length > 0 ? `, y=[${Math.min(...yNums)}..${Math.max(...yNums)}]` : ''
        }`,
        details: {
          query: cfg.query,
          type: cfg.type,
          pointCount: rows.length,
          series,
        },
      };
    }
    case 'table': {
      const cfg = node.config;
      if (!cfg) return { kind: 'table', id: node.id, visible: true, summary: '(invalid config)' };
      const rows = resolveMatchedRows(cfg.query, node.match);
      const cols = results[cfg.query]?.columns ?? [];
      return {
        kind: 'table',
        id: node.id,
        visible: true,
        summary: `${cfg.title ?? cfg.query} — ${rows.length} rows [${cols.join(', ')}]`,
        details: { query: cfg.query, rowCount: rows.length, columns: cols },
      };
    }
    case 'kpi': {
      const renderedItems: string[] = [];
      for (const it of node.items) {
        const first = results[it.query]?.rows[0];
        const v = first ? formatReportValue(first[it.value], it.format, it.precision) : '—';
        renderedItems.push(`${it.label ?? it.value}: ${v}`);
      }
      for (const lit of node.literalItems ?? []) {
        const raw = evaluateTemplate(lit.value, ctx);
        const v = lit.format ? formatReportValue(raw, lit.format, lit.precision) : String(raw ?? '—');
        const lbl = lit.label ? evaluateTemplateString(lit.label, ctx) : '';
        renderedItems.push(lbl ? `${lbl}: ${v}` : v);
      }
      return {
        kind: 'kpi',
        id: node.id,
        visible: true,
        summary: renderedItems.join(' · '),
      };
    }
    case 'repeat': {
      let rows: Record<string, unknown>[] = [];
      if (node.query) {
        rows = resolveMatchedRows(node.query, node.match);
      } else if (node.fromJson) {
        rows = decodeSafeJsonArray(evaluateAst(node.fromJson.ast, ctx)).items;
      }
      const sampleCount = Math.min(rows.length, 5);
      const sampleChildren: RenderedNodeSnapshot[] = [];
      for (let i = 0; i < sampleCount; i++) {
        const r = rows[i];
        const nextRows: Record<string, Record<string, unknown>> = {
          ...(ctx.rows ?? {}),
          row: r,
        };
        if (node.as) nextRows[node.as] = r;
        const itemSnap = renderNodeToSnapshot(
          node.item,
          { ...ctx, rows: nextRows },
          results,
          depth + 1
        );
        sampleChildren.push({
          ...itemSnap,
          id: `${node.id}[${i}]`,
        });
      }
      return {
        kind: 'repeat',
        id: node.id,
        visible: true,
        summary: `${node.query ?? 'fromJson'} (${node.layout}) — ${rows.length} items (showing first ${sampleCount})`,
        details: { totalItems: rows.length, layout: node.layout },
        children: sampleChildren,
      };
    }
    case 'overlay': {
      const open = !isEmptyValue(ctx.state[node.bind]);
      return {
        kind: 'overlay',
        id: node.id,
        visible: open,
        summary: `${node.presentation} (bind=${node.bind}, ${open ? 'OPEN' : 'closed'})`,
      };
    }
  }
}

/**
 * Format a `RenderedReportSnapshot` into a clean, compact, agent-friendly ASCII tree.
 */
export function formatRenderSnapshotText(snapshot: RenderedReportSnapshot): string {
  const lines: string[] = [];
  lines.push(`State: ${JSON.stringify(snapshot.state)}`);
  if (snapshot.shareUrlQuery) {
    lines.push(`Share URL query: ${snapshot.shareUrlQuery}`);
  }
  lines.push('');

  const printNode = (node: RenderedNodeSnapshot, indent: string) => {
    if (!node.visible) {
      lines.push(`${indent}· [${node.kind}] (hidden)`);
      return;
    }
    const label = node.summary ? `[${node.kind}] ${node.summary}` : `[${node.kind}]`;
    lines.push(`${indent}${label}`);
    if (node.children) {
      for (const child of node.children) {
        printNode(child, `${indent}  `);
      }
    }
  };

  for (const n of snapshot.nodes) printNode(n, '  ');

  if (snapshot.overlays.length > 0) {
    lines.push('');
    lines.push('Overlays:');
    for (const ov of snapshot.overlays) {
      lines.push(
        `  [${ov.presentation}] bind=${ov.bind} — ${ov.open ? 'OPEN' : 'closed'}${
          ov.open && ov.title ? ` · "${ov.title}"` : ''
        }`
      );
      if (ov.open && ov.children) {
        for (const c of ov.children) printNode(c, '    ');
      }
    }
  }

  return lines.join('\n');
}

/**
 * Validate (and optionally headless test-render) a Cubic Report Markdown document end-to-end:
 * 1. Compiles with the exact same `compileReport` shared with the browser runtime.
 * 2. Executes SQL queries in real in-memory SQLite (`sql.js`) with bound page state parameters
 *    (plus testing lazy overlay queries with sample bindings).
 * 3. Cross-checks exact column names across KPI/Chart/Table/Repeat/Expression references.
 * 4. Optionally produces a complete headless `RenderedReportSnapshot` for coding agents.
 */
export async function validateReportDocument(
  markdown: string,
  localTables: Record<string, Record<string, unknown>[]> = {},
  options: {
    contextRepo?: string;
    stateOverrides?: Record<string, string[]>;
    render?: boolean;
  } = {}
): Promise<ReportValidationResult> {
  const compiled: CompiledReport = compileReport(markdown, options.contextRepo);
  const errors: ReportValidationIssue[] = [];
  const warnings: ReportValidationIssue[] = [];

  for (const d of compiled.diagnostics) {
    const issue: ReportValidationIssue = {
      severity: d.severity,
      block: d.path,
      message: d.message,
      code: d.code,
      line: d.line,
      column: d.column,
      suggestion: d.suggestion,
      available: d.available,
    };
    if (d.severity === 'error') errors.push(issue);
    else warnings.push(issue);
  }

  // Hydrate initial state + CLI `--state` overrides
  let activeState = createInitialState(compiled.state);
  if (options.stateOverrides && Object.keys(options.stateOverrides).length > 0) {
    const applied = applyCliStateOverrides(compiled.state, activeState, options.stateOverrides);
    activeState = applied.state;
    for (const msg of applied.errors) {
      errors.push({ severity: 'error', block: 'state', code: 'INVALID_CLI_STATE', message: msg });
    }
  }

  // Hydrate tables
  const tables: Record<string, Record<string, unknown>[]> = {
    cubic_issues: [],
    cubic_pull_requests: [],
  };
  const tableSchemas: Record<string, ReportSourceColumnSchema[]> = {};

  for (const spec of compiled.sources) {
    tables[spec.name] = [];
    if (spec.columns && spec.columns.length > 0) {
      tableSchemas[spec.name] = spec.columns;
    }
  }
  for (const [name, rows] of Object.entries(localTables)) {
    tables[name] = rows;
  }

  for (const spec of compiled.sources) {
    if (!(spec.name in localTables)) {
      warnings.push({
        severity: 'warning',
        block: `source:${spec.name}`,
        message: `No local data supplied for source "${spec.name}" (pass --data ${spec.name}=<file-or-dir>). Validating against empty table.`,
      });
    }
  }

  const session = await createReportSqlSession(tables, { tableSchemas });
  const results: Record<string, SqlQueryResult> = {};
  const querySummaries: ReportQuerySummary[] = [];

  try {
    for (const [tbl, msg] of Object.entries(session.tableErrors)) {
      errors.push({
        severity: 'error',
        block: `table:${tbl}`,
        message: `Failed to populate SQLite table "${tbl}": ${msg}`,
      });
    }

    const toExecute = [];
    const lazySkipped = new Set<string>();

    for (const q of compiled.sqlQueries) {
      const dep = compiled.queryDeps[q.name];
      const overlayOpen =
        dep && dep.overlayBinds.length > 0
          ? dep.overlayBinds.some((b) => !isEmptyValue(activeState[b]))
          : false;
      const shouldSkipLazy = Boolean(dep?.lazy && !overlayOpen && !options.render);

      const bindRes = buildSqlBindParams(q.params, compiled.state, activeState);
      if (bindRes.error) {
        results[q.name] = { name: q.name, columns: [], rows: [], durationMs: 0, error: bindRes.error };
        errors.push({
          severity: 'error',
          block: `sql:${q.name}`,
          code: 'SQL_BIND_ERROR',
          line: q.line,
          message: bindRes.error,
        });
        continue;
      }

      if (dep?.lazy && !overlayOpen) {
        lazySkipped.add(q.name);
      }
      // Still execute lazy queries during validation (with current params) to catch SQL syntax/column errors!
      if (!shouldSkipLazy || true) {
        toExecute.push({
          name: q.name,
          sql: q.sql,
          params: bindRes.bindings,
          paramKey: bindRes.canonicalKey,
        });
      }
    }

    const execResults = await session.runQueries(toExecute);
    Object.assign(results, execResults);

    for (const q of compiled.sqlQueries) {
      const dep = compiled.queryDeps[q.name];
      const res = results[q.name];
      if (!res) {
        querySummaries.push({ name: q.name, rowCount: 0, columns: [], durationMs: 0, error: 'Query did not run.' });
        continue;
      }
      if (res.error) {
        errors.push({
          severity: 'error',
          block: `sql:${q.name}`,
          code: 'SQL_EXEC_ERROR',
          line: q.line,
          message: res.error,
        });
      } else if (res.truncated) {
        if (dep?.usedWithMatch) {
          errors.push({
            severity: 'error',
            block: `sql:${q.name}`,
            code: 'MATCH_QUERY_TRUNCATED',
            line: q.line,
            message: `Query "${q.name}" hit the row cap and is partitioned with "match:", which would starve later groups. Filter or aggregate it in SQL.`,
          });
        } else {
          warnings.push({
            severity: 'warning',
            block: `sql:${q.name}`,
            message: `Query "${q.name}" exceeded ${res.rows.length.toLocaleString()} rows and was truncated.`,
          });
        }
      }
      querySummaries.push({
        name: q.name,
        rowCount: res.rows.length,
        columns: res.columns,
        durationMs: res.durationMs,
        lazy: dep?.lazy,
        skipped: lazySkipped.has(q.name),
        truncated: res.truncated,
        error: res.error,
      });
    }
  } finally {
    session.dispose();
  }

  // Exact column verification across all compiled nodes (including overlays & repeaters!)
  const blockCounts = {
    sql: compiled.sqlQueries.length,
    kpi: 0,
    chart: 0,
    table: 0,
    repeat: 0,
    overlay: compiled.overlays.length,
    controls: 0,
  };

  const checkColumn = (
    blockLabel: string,
    queryName: string,
    fieldRole: string,
    colName: string | undefined,
    line?: number
  ) => {
    if (!colName) return;
    const res = results[queryName];
    if (!res || res.error || res.columns.length === 0) return;
    const check = getExactColumnError(res.columns, colName);
    if (!check.exact) {
      errors.push({
        severity: 'error',
        block: blockLabel,
        code: check.caseMismatch ? 'COLUMN_CASE_MISMATCH' : 'UNKNOWN_COLUMN',
        line,
        message: check.caseMismatch
          ? `${fieldRole} "${colName}" has wrong casing — query "${queryName}" returns "${check.caseMismatch}".`
          : `${fieldRole} "${colName}" not found in query "${queryName}" columns [${res.columns.join(', ')}].`,
        suggestion: check.suggestion,
        available: res.columns,
      });
    }
  };

  const checkExprRowCols = (
    deps: ReturnType<typeof extractAstDependencies>,
    rowScopeQueries: Record<string, string>,
    blockLabel: string,
    line?: number
  ) => {
    for (const ref of deps.rowRefs) {
      const qName = rowScopeQueries[ref.alias];
      if (!qName) continue;
      checkColumn(blockLabel, qName, `${ref.alias}.${ref.column}`, ref.column, line);
    }
  };

  const walkNode = (node: ReportNode, rowScopeQueries: Record<string, string>) => {
    const aliases = new Set(Object.keys(rowScopeQueries));
    if (node.when) checkExprRowCols(extractAstDependencies(node.when.ast, aliases), rowScopeQueries, node.id, node.line);
    if (node.active) checkExprRowCols(extractAstDependencies(node.active.ast, aliases), rowScopeQueries, node.id, node.line);

    switch (node.kind) {
      case 'select':
      case 'search':
      case 'toggle':
      case 'date_range':
        blockCounts.controls += 1;
        break;
      case 'row':
      case 'stack':
      case 'grid':
      case 'details':
        for (const c of node.children) walkNode(c, rowScopeQueries);
        break;
      case 'overlay':
        if (node.title) checkExprRowCols(extractTemplateDependencies(node.title, aliases), rowScopeQueries, node.id, node.line);
        if (node.subtitle) checkExprRowCols(extractTemplateDependencies(node.subtitle, aliases), rowScopeQueries, node.id, node.line);
        for (const c of node.children) walkNode(c, rowScopeQueries);
        break;
      case 'text':
      case 'markdown':
        checkExprRowCols(extractTemplateDependencies(node.value, aliases), rowScopeQueries, node.id, node.line);
        if (node.kind === 'text' && node.href) {
          checkExprRowCols(extractTemplateDependencies(node.href, aliases), rowScopeQueries, node.id, node.line);
        }
        break;
      case 'badge':
        checkExprRowCols(extractTemplateDependencies(node.value, aliases), rowScopeQueries, node.id, node.line);
        if (node.tone) checkExprRowCols(extractTemplateDependencies(node.tone, aliases), rowScopeQueries, node.id, node.line);
        break;
      case 'progress':
        checkExprRowCols(extractTemplateDependencies(node.value, aliases), rowScopeQueries, node.id, node.line);
        if (node.tone) checkExprRowCols(extractTemplateDependencies(node.tone, aliases), rowScopeQueries, node.id, node.line);
        break;
      case 'sparkline':
        checkExprRowCols(extractAstDependencies(node.fromJson.ast, aliases), rowScopeQueries, node.id, node.line);
        break;
      case 'button':
        checkExprRowCols(extractTemplateDependencies(node.label, aliases), rowScopeQueries, node.id, node.line);
        for (const act of node.onClick ?? []) {
          if (act.kind === 'set' || act.kind === 'toggle') {
            for (const expr of Object.values(act.values)) {
              checkExprRowCols(extractAstDependencies(expr.ast, aliases), rowScopeQueries, node.id, node.line);
            }
          }
        }
        break;
      case 'kpi':
        blockCounts.kpi += 1;
        for (const it of node.items) {
          const label = it.label ? `kpi (${it.label})` : node.id;
          checkColumn(label, it.query, 'value', it.value, node.line);
          checkColumn(label, it.query, 'delta', it.delta, node.line);
          if (it.sparklineQuery) {
            checkColumn(label, it.sparklineQuery, 'sparklineY', it.sparklineY, node.line);
            checkColumn(label, it.sparklineQuery, 'sparklineX', it.sparklineX, node.line);
          }
        }
        break;
      case 'chart': {
        blockCounts.chart += 1;
        const cfg = node.config;
        if (cfg) {
          const label = cfg.title ? `chart (${cfg.title})` : node.id;
          checkColumn(label, cfg.query, 'x', cfg.x, node.line);
          checkColumn(label, cfg.query, 'y', cfg.y, node.line);
          checkColumn(label, cfg.query, 'series', cfg.series, node.line);
          if (node.match) {
            for (const [mCol, expr] of Object.entries(node.match)) {
              checkColumn(label, cfg.query, `match.${mCol}`, mCol, node.line);
              checkExprRowCols(extractAstDependencies(expr.ast, aliases), rowScopeQueries, label, node.line);
            }
          }
        }
        break;
      }
      case 'table': {
        blockCounts.table += 1;
        const cfg = node.config;
        if (cfg) {
          const label = cfg.title ? `table (${cfg.title})` : node.id;
          checkColumn(label, cfg.query, 'groupBy', cfg.groupBy, node.line);
          checkColumn(label, cfg.query, 'sortBy', cfg.sortBy, node.line);
          checkColumn(label, cfg.query, 'rowKey', node.rowKey, node.line);
          if (node.match) {
            for (const [mCol, expr] of Object.entries(node.match)) {
              checkColumn(label, cfg.query, `match.${mCol}`, mCol, node.line);
              checkExprRowCols(extractAstDependencies(expr.ast, aliases), rowScopeQueries, label, node.line);
            }
          }
          for (const col of cfg.columns ?? []) {
            if (typeof col === 'string') {
              checkColumn(label, cfg.query, 'column', col, node.line);
            } else {
              checkColumn(label, cfg.query, 'column.key', col.key, node.line);
              checkColumn(label, cfg.query, 'column.subtextColumn', col.subtextColumn, node.line);
              checkColumn(label, cfg.query, 'column.tagColumn', col.tagColumn, node.line);
              checkColumn(label, cfg.query, 'column.toneColumn', col.toneColumn, node.line);
              checkColumn(label, cfg.query, 'column.linkColumn', col.linkColumn, node.line);
            }
          }
        }
        break;
      }
      case 'repeat': {
        blockCounts.repeat += 1;
        const nextScope = { ...rowScopeQueries };
        if (node.query) {
          nextScope.row = node.query;
          if (node.as) nextScope[node.as] = node.query;
          checkColumn(node.id, node.query, 'rowKey', node.rowKey, node.line);
          // Check duplicate rowKeys in fixture data
          if (node.rowKey && results[node.query] && !results[node.query].error) {
            const seen = new Set<string>();
            for (const r of results[node.query].rows) {
              const k = String(r[node.rowKey] ?? '');
              if (!k) {
                warnings.push({
                  severity: 'warning',
                  block: node.id,
                  code: 'NULL_ROW_KEY',
                  line: node.line,
                  message: `Repeat "${node.id}" has a null/empty rowKey "${node.rowKey}" in query "${node.query}".`,
                });
                break;
              }
              if (seen.has(k)) {
                warnings.push({
                  severity: 'warning',
                  block: node.id,
                  code: 'DUPLICATE_ROW_KEY',
                  line: node.line,
                  message: `Repeat "${node.id}" has duplicate rowKey "${node.rowKey}=${k}" in query "${node.query}".`,
                });
                break;
              }
              seen.add(k);
            }
          }
        } else {
          // `fromJson` row columns are dynamic at runtime; clear inherited `row` query binding
          delete nextScope.row;
          if (node.as) delete nextScope[node.as];
        }
        if (node.active) {
          checkExprRowCols(
            extractAstDependencies(node.active.ast, new Set(Object.keys(nextScope))),
            nextScope,
            node.id,
            node.line
          );
        }
        walkNode(node.item, nextScope);
        break;
      }
      case 'prose':
        break;
    }
  };

  for (const n of compiled.nodes) walkNode(n, {});
  for (const ov of compiled.overlays) walkNode(ov, {});

  // Build headless test-render snapshot when requested
  let render: RenderedReportSnapshot | undefined;
  if (options.render) {
    const querySnapshots = buildQuerySnapshots(results);
    const evalCtx: ExprEvalContext = { state: activeState, queries: querySnapshots };
    render = {
      state: activeState,
      shareUrlQuery: buildReportStateQueryString(compiled.state, activeState),
      nodes: compiled.nodes.map((n) => renderNodeToSnapshot(n, evalCtx, results)),
      overlays: compiled.overlays.map((ov) => {
        const open = !isEmptyValue(activeState[ov.bind]);
        return {
          id: ov.id,
          presentation: ov.presentation,
          bind: ov.bind,
          open,
          title: ov.title ? evaluateTemplateString(ov.title, evalCtx) : undefined,
          subtitle: ov.subtitle ? evaluateTemplateString(ov.subtitle, evalCtx) : undefined,
          children: open
            ? ov.children.map((c) => renderNodeToSnapshot(c, evalCtx, results))
            : undefined,
        };
      }),
    };
  }

  return {
    ok: errors.length === 0,
    reportVersion: compiled.reportVersion,
    isCubicReport: compiled.isCubicReport,
    isInteractive: compiled.isInteractive,
    title: compiled.title,
    layout: compiled.layout,
    errors,
    warnings,
    queries: querySummaries,
    blocks: blockCounts,
    render,
  };
}
