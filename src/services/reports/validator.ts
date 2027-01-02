import { compileReport, findClosestMatch } from './compiler';
import { MAX_SPARKLINE_POINTS, normalizeSparklinePoints } from './chartHelpers';
import {
  evaluateAst,
  evaluateTemplate,
  evaluateTemplateString,
  extractAstDependencies,
  extractTemplateDependencies,
  isOverlayOpenValue,
  isTruthyValue,
  parseTemplate,
  type ExprEvalContext,
  type QueryEvalSnapshot,
} from './expr';
import type { ReportLayoutMode, ReportSourceColumnSchema } from './parser';
import type { CompiledReport, ReportNode, StateAction, StateValue } from './schema';
import { createReportSqlSession, formatReportValue, type SqlQueryResult } from './sqlEngine';
import { buildSqlBindParams } from './sqlParams';
import {
  applyCliStateOverrides,
  applyStateActions,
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
  expand?: RenderedNodeSnapshot;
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

export interface SampleQueryRowsSnapshot {
  totalRows: number;
  columns: { name: string; types: string[]; nulls: number }[];
  rows: Record<string, unknown>[];
}

export interface ClickTraceEntry {
  target: string;
  matchedId?: string;
  matchedLabel?: string;
  changedKeys: string[];
  stateDiff: Record<string, { before: StateValue; after: StateValue }>;
  shareUrlQuery: string;
  error?: string;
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
  sampleRows?: Record<string, SampleQueryRowsSnapshot>;
  clickTrace?: ClickTraceEntry[];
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
    return { kind: node.kind, id: node.id, visible: false, summary: `when: ${node.when.source}` };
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
        // Match browser behavior: do not interpolate inside inline code spans
        const codeSpans: string[] = [];
        const masked = text.replace(/`[^`]*`/g, (m) => {
          codeSpans.push(m);
          return `\uE002CODE_${codeSpans.length - 1}\uE003`;
        });
        const parsed = parseTemplate(masked);
        if (parsed.template) {
          text = evaluateTemplateString(parsed.template, ctx).replace(
            /\uE002CODE_(\d+)\uE003/g,
            (_, idx) => codeSpans[Number(idx)] ?? ''
          );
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
      const tags: string[] = [];
      if (node.icon) tags.push(`icon: ${node.icon}`);
      if (node.iconOnly) tags.push('icon-only');
      if (node.reveal === 'hover') tags.push('hover');
      const actionDesc = (node.onClick ?? [])
        .map((a) =>
          a.kind === 'reset'
            ? `reset(${a.targets === 'all' ? 'all' : a.targets.join(',')})`
            : `${a.kind}(${Object.keys(a.values).join(',')})`
        )
        .join('; ');
      const tagStr = tags.length > 0 ? `(${tags.join(', ')}) ` : '';
      return {
        kind: 'button',
        id: node.id,
        visible: true,
        summary: `${tagStr}[${label}]${active ? ' (active)' : ''}${actionDesc ? ` → ${actionDesc}` : ''}`,
      };
    }
    case 'text': {
      const val = evaluateTemplateString(node.value, ctx);
      const tone = node.tone ? evaluateTemplateString(node.tone, ctx) : undefined;
      return {
        kind: node.kind,
        id: node.id,
        visible: true,
        summary: val.slice(0, 120),
        ...(tone ? { details: { tone } } : {}),
      };
    }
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
      const isBlank = raw === null || raw === undefined || raw === '';
      const num = isBlank ? NaN : typeof raw === 'number' ? raw : Number(raw);
      const max = node.max ?? 1;
      const formatted = Number.isFinite(num)
        ? formatReportValue(num, node.format ?? 'percent')
        : '—';
      return {
        kind: 'progress',
        id: node.id,
        visible: true,
        summary: Number.isFinite(num) ? `${formatted} (${Math.round((num / max) * 100)}%)` : '—',
      };
    }
    case 'sparkline': {
      const sparkType = node.type ?? 'line';
      let rawInput: unknown[] = [];
      if (node.query) {
        rawInput = resolveMatchedRows(node.query, node.match);
      } else if (node.fromJson) {
        rawInput = decodeSafeJsonArray(evaluateAst(node.fromJson.ast, ctx)).rawValues;
      }
      const { points, truncated } = normalizeSparklinePoints(rawInput, {
        valueField: node.valueField,
        labelField: node.labelField,
        toneField: node.toneField,
      });
      const nums = points
        .map((p) => p.value)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const tones = points
        .map((p) => p.tone)
        .filter((t): t is string => t !== null);
      const tags: string[] = [sparkType];
      if (node.height) tags.push(`${node.height}px`);
      if (node.onClick) tags.push('clickable');
      if (tones.length > 0) tags.push(`tones:${Array.from(new Set(tones)).join('/')}`);
      if (truncated) tags.push(`capped:${MAX_SPARKLINE_POINTS}`);
      return {
        kind: 'sparkline',
        id: node.id,
        visible: true,
        summary:
          nums.length > 0
            ? `${tags.join(', ')} — ${points.length} pts (min=${Math.min(...nums)}, max=${Math.max(...nums)})`
            : `${tags.join(', ')} — ${points.length} pts (empty)`,
        details: {
          type: sparkType,
          pointCount: points.length,
          clickable: Boolean(node.onClick),
          ...(truncated ? { truncated: true } : {}),
          ...(node.query ? { query: node.query } : {}),
          ...(node.height ? { height: node.height } : {}),
        },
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
        const expandSnap = node.expand
          ? renderNodeToSnapshot(node.expand, { ...ctx, rows: nextRows }, results, depth + 1)
          : undefined;
        sampleChildren.push({
          ...itemSnap,
          id: `${node.id}[${i}]`,
          ...(expandSnap ? { expand: expandSnap } : {}),
        });
      }
      return {
        kind: 'repeat',
        id: node.id,
        visible: true,
        summary: `${node.query ?? 'fromJson'} (${node.layout}${node.expand ? ', expandable' : ''}) — ${rows.length} items (showing first ${sampleCount})`,
        details: { totalItems: rows.length, layout: node.layout, ...(node.expand ? { expandable: true } : {}) },
        children: sampleChildren,
      };
    }
    case 'overlay': {
      const open = isOverlayOpenValue(ctx.state[node.bind]);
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
      lines.push(`${indent}· [${node.kind}] (hidden${node.summary ? `: ${node.summary}` : ''})`);
      return;
    }
    const label = node.summary ? `[${node.kind}] ${node.summary}` : `[${node.kind}]`;
    lines.push(`${indent}${label}`);
    if (node.children) {
      for (const child of node.children) {
        printNode(child, `${indent}  `);
      }
    }
    if (node.expand) {
      lines.push(`${indent}  ▸ expand:`);
      printNode(node.expand, `${indent}    `);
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
 * Find a clickable node (button, repeat item, or clickable stack) matching a CLI `--click` selector:
 * - `<nodeId>` or `<buttonLabel>` (matches top-level or open-overlay controls)
 * - `<repeatId>[<idx>].<labelOrId>` or `<repeatId>@<rowKey>.<labelOrId>` (matches inside a repeat row)
 * - `<repeatId>[<idx>]` or `<repeatId>@<rowKey>` (clicks the repeat item itself if it has `onClick`)
 */
function findClickTarget(
  compiled: CompiledReport,
  activeState: Record<string, StateValue>,
  results: Record<string, SqlQueryResult>,
  selector: string
): { id: string; label: string; actions: StateAction[]; evalCtx: ExprEvalContext } | null {
  const querySnapshots = buildQuerySnapshots(results);
  const rootCtx: ExprEvalContext = { state: activeState, queries: querySnapshots };

  // Parse optional repeat prefix: `eval_cases@007.Trends`, `eval_cases[0].Trends`, or sparkline point `eval_cases@007.bars[1]` / `bars[1]`
  const repeatMatch = selector.match(/^([a-zA-Z0-9_-]+)(?:@([^.]+)|\[(\d+)\])(?:\.(.+))?$/);
  const wantRepeatId = repeatMatch?.[1];
  const wantRowKey = repeatMatch?.[2];
  const wantRowIdx = repeatMatch?.[3] !== undefined ? Number(repeatMatch[3]) : undefined;
  const wantChildTarget = repeatMatch ? repeatMatch[4] : selector;

  const parseSparklineTarget = (needle: string): { baseId: string; pointIdx: number } => {
    const m = needle.match(/^(.+)\[(\d+)\]$/);
    if (m) return { baseId: m[1], pointIdx: Number(m[2]) };
    return { baseId: needle, pointIdx: 0 };
  };

  const resolveSparklineClick = (
    node: Extract<ReportNode, { kind: 'sparkline' }>,
    ctx: ExprEvalContext,
    pointIdx: number
  ): { id: string; label: string; actions: StateAction[]; evalCtx: ExprEvalContext } | null => {
    if (!node.onClick) return null;
    let rawInput: unknown[] = [];
    if (node.query) {
      const res = results[node.query];
      if (res && !res.error) {
        if (node.match) {
          const mv: Record<string, unknown> = {};
          for (const [col, ex] of Object.entries(node.match)) mv[col] = evaluateAst(ex.ast, ctx);
          rawInput = lookupPartitionRows(buildRowPartitionMap(res.rows, Object.keys(mv)), mv);
        } else {
          rawInput = res.rows;
        }
      }
    } else if (node.fromJson) {
      rawInput = decodeSafeJsonArray(evaluateAst(node.fromJson.ast, ctx)).rawValues;
    }
    const { points } = normalizeSparklinePoints(rawInput, {
      valueField: node.valueField,
      labelField: node.labelField,
      toneField: node.toneField,
    });
    if (pointIdx < 0 || pointIdx >= points.length) return null;
    const pt = points[pointIdx];
    const nextRows: Record<string, Record<string, unknown>> = {
      ...(ctx.rows ?? {}),
      row: pt.rawItem,
    };
    return {
      id: `${node.id}[${pointIdx}]`,
      label: `${node.id}[${pointIdx}] (${pt.label})`,
      actions: node.onClick,
      evalCtx: { ...ctx, rows: nextRows },
    };
  };

  const matchesLabelOrId = (node: ReportNode, ctx: ExprEvalContext, needle: string): string | null => {
    if (node.id.toLowerCase() === needle.toLowerCase()) {
      return node.kind === 'button' ? evaluateTemplateString(node.label, ctx) : node.id;
    }
    if (node.kind === 'button') {
      const lbl = evaluateTemplateString(node.label, ctx).trim();
      if (lbl.toLowerCase() === needle.toLowerCase()) return lbl;
    }
    return null;
  };

  const searchNodes = (
    nodes: ReportNode[],
    ctx: ExprEvalContext,
    inSelectedRepeat: boolean
  ): { id: string; label: string; actions: StateAction[]; evalCtx: ExprEvalContext } | null => {
    for (const n of nodes) {
      if (n.when && !isTruthyValue(evaluateAst(n.when.ast, ctx))) continue;

      if (n.kind === 'repeat') {
        if (wantRepeatId && n.id !== wantRepeatId) continue;
        let rows: Record<string, unknown>[] = [];
        if (n.query) {
          const res = results[n.query];
          if (res && !res.error) {
            if (n.match) {
              const mv: Record<string, unknown> = {};
              for (const [col, ex] of Object.entries(n.match)) mv[col] = evaluateAst(ex.ast, ctx);
              rows = lookupPartitionRows(buildRowPartitionMap(res.rows, Object.keys(mv)), mv);
            } else {
              rows = res.rows;
            }
          }
        } else if (n.fromJson) {
          rows = decodeSafeJsonArray(evaluateAst(n.fromJson.ast, ctx)).items;
        }

        const candidateIdxs: number[] = [];
        if (wantRowKey !== undefined) {
          if (!n.rowKey) continue;
          const idx = rows.findIndex((r) => String(r[n.rowKey!] ?? '') === wantRowKey);
          if (idx >= 0) candidateIdxs.push(idx);
        } else if (wantRowIdx !== undefined) {
          if (wantRowIdx >= 0 && wantRowIdx < rows.length) candidateIdxs.push(wantRowIdx);
        } else {
          for (let i = 0; i < rows.length; i++) candidateIdxs.push(i);
        }

        for (const idx of candidateIdxs) {
          const r = rows[idx];
          const nextRows: Record<string, Record<string, unknown>> = { ...(ctx.rows ?? {}), row: r };
          if (n.as) nextRows[n.as] = r;
          const rowCtx: ExprEvalContext = { ...ctx, rows: nextRows };
          if (!wantChildTarget) {
            if (n.onClick) {
              return { id: `${n.id}[${idx}]`, label: `${n.id}[${idx}]`, actions: n.onClick, evalCtx: rowCtx };
            }
            continue;
          }
          const hit = searchNodes([n.item], rowCtx, true);
          if (hit) return hit;
          if (n.expand) {
            const expandHit = searchNodes([n.expand], rowCtx, true);
            if (expandHit) return expandHit;
          }
        }
        continue;
      }

      if ((!wantRepeatId || inSelectedRepeat) && wantChildTarget) {
        if ((n.kind === 'button' || n.kind === 'stack') && n.onClick) {
          const matchedLbl = matchesLabelOrId(n, ctx, wantChildTarget);
          if (matchedLbl !== null) {
            return { id: n.id, label: matchedLbl, actions: n.onClick, evalCtx: ctx };
          }
        }
        if (n.kind === 'sparkline' && n.onClick) {
          const parsed = parseSparklineTarget(wantChildTarget);
          if (n.id.toLowerCase() === parsed.baseId.toLowerCase()) {
            const hit = resolveSparklineClick(n, ctx, parsed.pointIdx);
            if (hit) return hit;
          }
        }
      }
      // Also allow standalone top-level sparkline selector `sparkId[idx]` (which matched `repeatMatch` above with no dot)
      if (!inSelectedRepeat && wantRepeatId && wantRowIdx !== undefined && !wantChildTarget && n.kind === 'sparkline' && n.onClick) {
        if (n.id.toLowerCase() === wantRepeatId.toLowerCase()) {
          const hit = resolveSparklineClick(n, ctx, wantRowIdx);
          if (hit) return hit;
        }
      }

      if (n.kind === 'row' || n.kind === 'stack' || n.kind === 'grid' || n.kind === 'details') {
        const hit = searchNodes(n.children, ctx, inSelectedRepeat);
        if (hit) return hit;
      }
    }
    return null;
  };

  // If any overlay is open (respecting `when:` guard), restrict clicks to open overlays (top-layer inert background)
  const openOverlays = compiled.overlays.filter(
    (ov) =>
      isOverlayOpenValue(activeState[ov.bind]) &&
      (!ov.when || isTruthyValue(evaluateAst(ov.when.ast, rootCtx)))
  );
  if (openOverlays.length > 0) {
    for (const ov of openOverlays) {
      const hit = searchNodes(ov.children, rootCtx, false);
      if (hit) return hit;
    }
    return null;
  }
  return searchNodes(compiled.nodes, rootCtx, false);
}

/**
 * Validate (and optionally headless test-render / simulate clicks / sample rows on) a Cubic Report Markdown document.
 */
export async function validateReportDocument(
  markdown: string,
  localTables: Record<string, Record<string, unknown>[]> = {},
  options: {
    contextRepo?: string;
    stateOverrides?: Record<string, string[]>;
    clicks?: string[];
    sampleRows?: { query: string; limit: number }[];
    render?: boolean;
  } = {}
): Promise<ReportValidationResult> {
  const compiled: CompiledReport = compileReport(markdown, options.contextRepo);
  const errors: ReportValidationIssue[] = [];
  const warnings: ReportValidationIssue[] = [];
  const compilerSqlErrorQueries = new Set<string>();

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
    if (d.severity === 'error') {
      errors.push(issue);
      if (d.path.startsWith('sql.')) {
        compilerSqlErrorQueries.add(d.path.slice(4));
      }
    } else {
      warnings.push(issue);
    }
  }

  if (!compiled.isCubicReport) {
    warnings.push({
      severity: 'warning',
      block: 'document',
      code: 'NOT_A_CUBIC_REPORT',
      message: 'Document has no Cubic report frontmatter, SQL queries, or interactive blocks (plain Markdown).',
    });
  }

  const missingDataSources = compiled.sources.filter(
    (s) => !Object.prototype.hasOwnProperty.call(localTables, s.name)
  );
  if (missingDataSources.length > 0) {
    warnings.push({
      severity: 'warning',
      block: 'data',
      code: 'UNVERIFIED_EXTERNAL_SOURCES',
      message: `No --data fixture supplied for source(s): ${missingDataSources
        .map((s) => s.name)
        .join(', ')}. Queries ran against empty tables.`,
    });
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
  const clickTrace: ClickTraceEntry[] = [];

  const executeQueriesForState = async (
    state: Record<string, StateValue>,
    recordErrors: boolean
  ): Promise<Set<string>> => {
    const toExecute = [];
    const lazySkipped = new Set<string>();

    for (const q of compiled.sqlQueries) {
      const dep = compiled.queryDeps[q.name];
      const overlayOpen =
        dep && dep.overlayBinds.length > 0
          ? dep.overlayBinds.some((b) => isOverlayOpenValue(state[b]))
          : false;

      const bindRes = buildSqlBindParams(q.params, compiled.state, state);
      if (bindRes.error) {
        results[q.name] = { name: q.name, columns: [], rows: [], durationMs: 0, error: bindRes.error };
        if (recordErrors && !compilerSqlErrorQueries.has(q.name)) {
          errors.push({
            severity: 'error',
            block: `sql:${q.name}`,
            code: 'SQL_BIND_ERROR',
            line: q.line,
            message: bindRes.error,
          });
        }
        continue;
      }

      if (dep?.lazy && !overlayOpen) {
        lazySkipped.add(q.name);
      }
      toExecute.push({
        name: q.name,
        sql: q.sql,
        params: bindRes.bindings,
        paramKey: bindRes.canonicalKey,
      });
    }

    const execResults = await session.runQueries(toExecute);
    Object.assign(results, execResults);
    return lazySkipped;
  };

  try {
    for (const [tbl, msg] of Object.entries(session.tableErrors)) {
      errors.push({
        severity: 'error',
        block: `table:${tbl}`,
        message: `Failed to populate SQLite table "${tbl}": ${msg}`,
      });
    }

    let lazySkipped = await executeQueriesForState(activeState, true);

    // Optional interactive `--click` simulations using real `applyStateActions`
    for (const target of options.clicks ?? []) {
      const hit = findClickTarget(compiled, activeState, results, target);
      if (!hit) {
        const msg = `Click target "${target}" not found in visible report controls/repeaters.`;
        errors.push({ severity: 'error', block: 'click', code: 'CLICK_TARGET_NOT_FOUND', message: msg });
        clickTrace.push({
          target,
          changedKeys: [],
          stateDiff: {},
          shareUrlQuery: buildReportStateQueryString(compiled.state, activeState),
          error: msg,
        });
        continue;
      }
      const before = { ...activeState };
      const applied = applyStateActions(compiled.state, activeState, hit.actions, hit.evalCtx);
      if (applied.error) {
        errors.push({
          severity: 'error',
          block: `click:${target}`,
          code: 'CLICK_ACTION_FAILED',
          message: applied.error,
        });
        clickTrace.push({
          target,
          matchedId: hit.id,
          matchedLabel: hit.label,
          changedKeys: [],
          stateDiff: {},
          shareUrlQuery: buildReportStateQueryString(compiled.state, activeState),
          error: applied.error,
        });
        continue;
      }
      activeState = applied.state;
      const stateDiff: Record<string, { before: StateValue; after: StateValue }> = {};
      for (const k of applied.changedKeys) {
        stateDiff[k] = { before: before[k], after: activeState[k] };
      }
      lazySkipped = await executeQueriesForState(activeState, true);
      // Record any SQL execution errors surfaced during intermediate click states too!
      for (const q of compiled.sqlQueries) {
        const qRes = results[q.name];
        if (qRes?.error && !compilerSqlErrorQueries.has(q.name)) {
          errors.push({
            severity: 'error',
            block: `sql:${q.name} (after click "${target}")`,
            code: 'SQL_EXEC_ERROR',
            line: q.line,
            message: qRes.error,
          });
        }
      }
      clickTrace.push({
        target,
        matchedId: hit.id,
        matchedLabel: hit.label,
        changedKeys: applied.changedKeys,
        stateDiff,
        shareUrlQuery: buildReportStateQueryString(compiled.state, activeState),
      });
    }

    for (const q of compiled.sqlQueries) {
      const dep = compiled.queryDeps[q.name];
      const res = results[q.name];
      if (!res) {
        errors.push({
          severity: 'error',
          block: `sql:${q.name}`,
          code: 'SQL_MISSING_RESULT',
          line: q.line,
          message: `Query "${q.name}" did not produce a result.`,
        });
        querySummaries.push({ name: q.name, rowCount: 0, columns: [], durationMs: 0, error: 'Query did not run.' });
        continue;
      }
      if (res.error) {
        if (!compilerSqlErrorQueries.has(q.name)) {
          errors.push({
            severity: 'error',
            block: `sql:${q.name}`,
            code: 'SQL_EXEC_ERROR',
            line: q.line,
            message: res.error,
          });
        }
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
    for (const qRef of deps.queryColRefs) {
      checkColumn(blockLabel, qRef.query, `queries.${qRef.query}.first.${qRef.column}`, qRef.column, line);
    }
  };

  const checkActionCols = (
    actions: StateAction[] | undefined,
    rowScopeQueries: Record<string, string>,
    blockLabel: string,
    line?: number
  ) => {
    const aliases = new Set(Object.keys(rowScopeQueries));
    for (const act of actions ?? []) {
      if (act.kind === 'set' || act.kind === 'toggle') {
        for (const expr of Object.values(act.values)) {
          checkExprRowCols(extractAstDependencies(expr.ast, aliases), rowScopeQueries, blockLabel, line);
        }
      }
    }
  };

  const walkNode = (node: ReportNode, rowScopeQueries: Record<string, string>) => {
    const aliases = new Set(Object.keys(rowScopeQueries));
    if (node.when) checkExprRowCols(extractAstDependencies(node.when.ast, aliases), rowScopeQueries, node.id, node.line);
    if (node.active && node.kind !== 'repeat' && node.kind !== 'table' && node.kind !== 'chart') {
      checkExprRowCols(extractAstDependencies(node.active.ast, aliases), rowScopeQueries, node.id, node.line);
    }

    switch (node.kind) {
      case 'select':
        blockCounts.controls += 1;
        if (node.optionsQuery) {
          checkColumn(node.id, node.optionsQuery, 'valueField', node.valueField, node.line);
          checkColumn(node.id, node.optionsQuery, 'labelField', node.labelField, node.line);
        }
        break;
      case 'search':
      case 'toggle':
      case 'date_range':
        blockCounts.controls += 1;
        break;
      case 'row':
      case 'grid':
      case 'details':
        if (node.kind === 'details') {
          checkExprRowCols(extractTemplateDependencies(node.label, aliases), rowScopeQueries, node.id, node.line);
        }
        for (const c of node.children) walkNode(c, rowScopeQueries);
        break;
      case 'stack':
        checkActionCols(node.onClick, rowScopeQueries, node.id, node.line);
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
        if (node.kind === 'text' && node.tone) {
          checkExprRowCols(extractTemplateDependencies(node.tone, aliases), rowScopeQueries, node.id, node.line);
        }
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
        if (node.label) checkExprRowCols(extractTemplateDependencies(node.label, aliases), rowScopeQueries, node.id, node.line);
        if (node.tone) checkExprRowCols(extractTemplateDependencies(node.tone, aliases), rowScopeQueries, node.id, node.line);
        break;
      case 'sparkline': {
        if (node.fromJson) {
          checkExprRowCols(extractAstDependencies(node.fromJson.ast, aliases), rowScopeQueries, node.id, node.line);
        }
        if (node.query) {
          const effectiveValField = node.valueField ?? 'value';
          checkColumn(
            node.id,
            node.query,
            node.valueField ? 'valueField' : 'value (default)',
            effectiveValField,
            node.line
          );
          checkColumn(node.id, node.query, 'labelField', node.labelField, node.line);
          checkColumn(node.id, node.query, 'toneField', node.toneField, node.line);
          if (node.match) {
            for (const [mCol, expr] of Object.entries(node.match)) {
              checkColumn(node.id, node.query, `match.${mCol}`, mCol, node.line);
              checkExprRowCols(extractAstDependencies(expr.ast, aliases), rowScopeQueries, node.id, node.line);
            }
          }
        }
        if (node.tone) checkExprRowCols(extractTemplateDependencies(node.tone, aliases), rowScopeQueries, node.id, node.line);
        if (node.onClick) {
          const pointScope = { ...rowScopeQueries };
          if (node.query) pointScope.row = node.query;
          else delete pointScope.row;
          checkActionCols(node.onClick, pointScope, node.id, node.line);
        }
        // Validate explicit fields & `onClick` `row.*` keys against decoded sample JSON objects when fixture rows exist
        if (node.fromJson && node.fromJson.ast.kind === 'path' && node.fromJson.ast.segments.length >= 2) {
          const [rootAlias, colName] = node.fromJson.ast.segments;
          const srcQuery = rowScopeQueries[rootAlias];
          const srcRows = srcQuery ? results[srcQuery]?.rows : undefined;
          if (srcRows && srcRows.length > 0) {
            const sampleKeys = new Set<string>();
            let sawObjectItem = false;
            for (const r of srcRows.slice(0, 10)) {
              const decoded = decodeSafeJsonArray(r[colName]);
              for (const rawItem of decoded.rawValues.slice(0, 20)) {
                if (rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)) {
                  sawObjectItem = true;
                  for (const k of Object.keys(rawItem as Record<string, unknown>)) sampleKeys.add(k);
                }
              }
            }
            if (sawObjectItem) {
              const checkJsonKey = (role: string, key: string | undefined) => {
                if (!key || sampleKeys.has(key)) return;
                warnings.push({
                  severity: 'warning',
                  block: node.id,
                  code: 'UNKNOWN_SPARKLINE_FIELD',
                  line: node.line,
                  message: `${role} "${key}" was not found in decoded JSON items (available keys: [${Array.from(sampleKeys).join(', ')}]).`,
                  suggestion: findClosestMatch(key, Array.from(sampleKeys)),
                  available: Array.from(sampleKeys),
                });
              };
              checkJsonKey('valueField', node.valueField);
              checkJsonKey('labelField', node.labelField);
              checkJsonKey('toneField', node.toneField);

              const enclosingQuery = rowScopeQueries.row;
              const enclosingCols = enclosingQuery ? results[enclosingQuery]?.columns ?? [] : [];
              for (const act of node.onClick ?? []) {
                if (act.kind !== 'set' && act.kind !== 'toggle') continue;
                for (const expr of Object.values(act.values)) {
                  const deps = extractAstDependencies(expr.ast, new Set(['row']));
                  for (const ref of deps.rowRefs) {
                    if (ref.alias !== 'row' || sampleKeys.has(ref.column)) continue;
                    const shadowed = enclosingCols.includes(ref.column);
                    warnings.push({
                      severity: 'warning',
                      block: node.id,
                      code: 'UNKNOWN_SPARKLINE_CLICK_FIELD',
                      line: node.line,
                      message: shadowed
                        ? `sparkline.onClick references "row.${ref.column}", which is not in the clicked JSON item [${Array.from(sampleKeys).join(', ')}]. "row" is shadowed by the clicked datum here — use an "as:" alias on the enclosing repeat to read the repeat row.`
                        : `sparkline.onClick references "row.${ref.column}", which was not found in decoded JSON items [${Array.from(sampleKeys).join(', ')}].`,
                      suggestion: findClosestMatch(ref.column, Array.from(sampleKeys)),
                      available: Array.from(sampleKeys),
                    });
                  }
                }
              }
            }
          }
        }
        break;
      }
      case 'button':
        checkExprRowCols(extractTemplateDependencies(node.label, aliases), rowScopeQueries, node.id, node.line);
        if (node.tooltip) checkExprRowCols(extractTemplateDependencies(node.tooltip, aliases), rowScopeQueries, node.id, node.line);
        if (node.href) checkExprRowCols(extractTemplateDependencies(node.href, aliases), rowScopeQueries, node.id, node.line);
        checkActionCols(node.onClick, rowScopeQueries, node.id, node.line);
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
        for (const lit of node.literalItems ?? []) {
          checkExprRowCols(extractTemplateDependencies(lit.value, aliases), rowScopeQueries, node.id, node.line);
          if (lit.label) checkExprRowCols(extractTemplateDependencies(lit.label, aliases), rowScopeQueries, node.id, node.line);
          if (lit.delta) checkExprRowCols(extractTemplateDependencies(lit.delta, aliases), rowScopeQueries, node.id, node.line);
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
          const pointScope = { ...rowScopeQueries, row: cfg.query };
          if (node.active) {
            checkExprRowCols(extractAstDependencies(node.active.ast, new Set(Object.keys(pointScope))), pointScope, label, node.line);
          }
          checkActionCols(node.onClick, pointScope, label, node.line);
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
          const tblScope = { ...rowScopeQueries, row: cfg.query };
          if (node.active) {
            checkExprRowCols(extractAstDependencies(node.active.ast, new Set(Object.keys(tblScope))), tblScope, label, node.line);
          }
          checkActionCols(node.onRowClick, tblScope, label, node.line);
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
          if (node.match) {
            for (const [mCol, expr] of Object.entries(node.match)) {
              checkColumn(node.id, node.query, `match.${mCol}`, mCol, node.line);
              checkExprRowCols(extractAstDependencies(expr.ast, aliases), rowScopeQueries, node.id, node.line);
            }
          }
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
        const nextAliases = new Set(Object.keys(nextScope));
        if (node.active) {
          checkExprRowCols(extractAstDependencies(node.active.ast, nextAliases), nextScope, node.id, node.line);
        }
        if (node.href) {
          checkExprRowCols(extractTemplateDependencies(node.href, nextAliases), nextScope, node.id, node.line);
        }
        checkActionCols(node.onClick, nextScope, node.id, node.line);
        walkNode(node.item, nextScope);
        if (node.expand) walkNode(node.expand, nextScope);
        break;
      }
      case 'prose':
        if (node.interpolate && node.markdown.includes('{{')) {
          const parsed = parseTemplate(node.markdown);
          if (parsed.template) {
            checkExprRowCols(extractTemplateDependencies(parsed.template, aliases), rowScopeQueries, node.id, node.line);
          }
        }
        break;
    }
  };

  for (const n of compiled.nodes) walkNode(n, {});
  for (const ov of compiled.overlays) walkNode(ov, {});

  // Optional `--rows <query>[:N]` sample row inspection
  let sampleRows: Record<string, SampleQueryRowsSnapshot> | undefined;
  if (options.sampleRows && options.sampleRows.length > 0) {
    sampleRows = {};
    for (const req of options.sampleRows) {
      const res = results[req.query];
      if (!res) {
        errors.push({
          severity: 'error',
          block: 'rows',
          code: 'UNKNOWN_QUERY',
          message: `--rows requested unknown query "${req.query}".`,
          suggestion: findClosestMatch(req.query, compiled.sqlQueries.map((q) => q.name)),
          available: compiled.sqlQueries.map((q) => q.name),
        });
        continue;
      }
      const colStats = res.columns.map((name) => {
        const types = new Set<string>();
        let nulls = 0;
        for (const r of res.rows) {
          const v = r[name];
          if (v === null || v === undefined) {
            nulls += 1;
          } else {
            types.add(typeof v);
          }
        }
        return { name, types: Array.from(types), nulls };
      });
      sampleRows[req.query] = {
        totalRows: res.rows.length,
        columns: colStats,
        rows: res.rows.slice(0, Math.max(1, Math.min(50, req.limit))),
      };
    }
  }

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
        const open =
          isOverlayOpenValue(activeState[ov.bind]) &&
          (!ov.when || isTruthyValue(evaluateAst(ov.when.ast, evalCtx)));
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
    sampleRows,
    clickTrace: clickTrace.length > 0 ? clickTrace : undefined,
    render,
  };
}
