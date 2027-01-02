import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Search as SearchIcon,
  X,
} from 'lucide-react';
import { AnchoredPopover } from '../AnchoredPopover';
import { SelectMenu } from '../SelectMenu';
import {
  evaluateAst,
  evaluateTemplate,
  evaluateTemplateString,
  isTruthyValue,
  structuralEqual,
  type ExprEvalContext,
  type QueryEvalSnapshot,
} from '../../services/reports/expr';
import type {
  DateRangeValue,
  LayoutGap,
  RepeatNode,
  ReportNode,
  SearchNode,
  SelectNode,
  SelectOptionSpec,
  SemanticTone,
  StateAction,
  StateValue,
  StateVarSpec,
} from '../../services/reports/schema';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';
import {
  buildRowPartitionMap,
  decodeSafeJsonArray,
  lookupPartitionRows,
} from '../../services/reports/stateStore';
import { ReportChart } from './ReportChart';
import { ReportDataTable } from './ReportDataTable';
import { ReportKpiGrid } from './ReportKpiGrid';
import {
  normalizeSemanticTone,
  parseSafeReportHref,
  ReportBadge,
  ReportIcon,
  ReportInlineSparkline,
  ReportProgressBar,
  ReportTooltip,
  SafeInterpolatedMarkdown,
  TONE_TEXT_CLASS,
} from './ReportPrimitives';

export interface ReportNodeRuntime {
  stateDefs: Record<string, StateVarSpec>;
  state: Record<string, StateValue>;
  queryResults: Record<string, SqlQueryResult>;
  querySnapshots: Record<string, QueryEvalSnapshot>;
  sqlByName: Record<string, string>;
  blockedQueries: Set<string>;
  repoFullName?: string;
  defaultBranch?: string;
  onClickIssueRef?: (issueNumber: number) => void;
  onSetStateValue: (name: string, value: StateValue, anchorEl?: HTMLElement | null) => void;
  onSetStateValues?: (values: Record<string, StateValue>, anchorEl?: HTMLElement | null) => void;
  onToggleListValue: (name: string, item: string | number, anchorEl?: HTMLElement | null) => void;
  onRunActions: (
    actions: readonly StateAction[],
    rowsScope: Record<string, Record<string, unknown>> | undefined,
    anchorEl?: HTMLElement | null
  ) => void;
}

const GAP_CLASS: Record<LayoutGap, string> = {
  none: 'gap-0',
  xs: 'gap-1.5',
  sm: 'gap-2.5',
  md: 'gap-4',
  lg: 'gap-6',
};

const JUSTIFY_CLASS: Record<string, string> = {
  start: 'justify-start',
  between: 'justify-between',
  end: 'justify-end',
  center: 'justify-center',
};

const ALIGN_CLASS: Record<string, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
};

const STACK_TONE_CLASS: Record<SemanticTone, string> = {
  default: 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/45',
  muted: 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/35',
  info: 'border-[var(--accent)]/25 bg-[var(--accent-soft)]/50',
  success: 'border-[var(--success)]/30 bg-[var(--success-soft)]/60',
  warning: 'border-[var(--warning)]/35 bg-[var(--warning-soft)]/60',
  danger: 'border-[var(--danger)]/35 bg-[var(--danger-soft)]/60',
};

const INTERACTIVE_DESCENDANT_SELECTOR =
  'a, button, input, select, textarea, summary, [role="button"], [data-no-row-toggle]';

/**
 * Only ignore clicks originating from interactive descendants *inside* `container`,
 * never ancestors outside `container` (e.g. a nested repeat inside `expand:` or a clickable stack).
 */
function isInteractiveDescendant(target: EventTarget | null, container: HTMLElement): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  const hit = el.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return Boolean(hit && hit !== container && container.contains(hit));
}

function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.getSelection()?.toString().trim());
}

function openSafeExternalHref(raw: string): void {
  const safe = parseSafeReportHref(raw);
  if (!safe) return;
  if (!safe.isGitHub) {
    const ok = window.confirm(`Open external link to ${safe.hostname}?\n\n${safe.href}`);
    if (!ok) return;
  }
  window.open(safe.href, '_blank', 'noopener,noreferrer');
}

/** Memoize `match:` row partitions per SqlQueryResult identity + sorted column keys for true O(1) lookups */
const partitionMapCache = new WeakMap<
  SqlQueryResult,
  Map<string, Map<string, Record<string, unknown>[]>>
>();

function getMemoizedPartitionMap(
  result: SqlQueryResult,
  cols: string[]
): Map<string, Record<string, unknown>[]> {
  let byCols = partitionMapCache.get(result);
  if (!byCols) {
    byCols = new Map();
    partitionMapCache.set(result, byCols);
  }
  const cacheKey = cols.join('\u0000');
  let pMap = byCols.get(cacheKey);
  if (!pMap) {
    pMap = buildRowPartitionMap(result.rows, cols);
    byCols.set(cacheKey, pMap);
  }
  return pMap;
}

function getSliceResult(
  runtime: ReportNodeRuntime,
  queryName: string,
  match: Record<string, { ast: import('../../services/reports/expr').ExprAst }> | undefined,
  evalCtx: ExprEvalContext
): SqlQueryResult | undefined {
  if (runtime.blockedQueries.has(queryName)) return undefined;
  const full = runtime.queryResults[queryName];
  if (!full || !match) return full;
  if (full.truncated) {
    return {
      ...full,
      rows: [],
      error: `Query "${queryName}" hit the row limit and cannot be safely partitioned with "match:". Filter or aggregate it in SQL.`,
    };
  }
  const matchVals: Record<string, unknown> = {};
  const matchCols = Object.keys(match).sort();
  for (const col of matchCols) {
    matchVals[col] = evaluateAst(match[col].ast, evalCtx);
  }
  const pMap = getMemoizedPartitionMap(full, matchCols);
  const sliced = lookupPartitionRows(pMap, matchVals);
  return { ...full, rows: sliced };
}

// ==================== INTERACTIVE CONTROLS ====================

const ReportSearchControl: React.FC<{
  node: SearchNode;
  runtime: ReportNodeRuntime;
}> = ({ node, runtime }) => {
  const current = String(runtime.state[node.bind] ?? '');
  const [localVal, setLocalVal] = useState(current);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSetRef = useRef(runtime.onSetStateValue);
  onSetRef.current = runtime.onSetStateValue;

  useEffect(() => {
    // External state change (Reset, Back/Forward, URL hydration) cancels pending debounce
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setLocalVal(current);
  }, [current]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const commit = (val: string) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const delay = node.debounce ?? 180;
    if (delay <= 0) {
      onSetRef.current(node.bind, val);
    } else {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        onSetRef.current(node.bind, val);
      }, delay);
    }
  };

  return (
    <div className="inline-flex items-center gap-1.5">
      {node.label && (
        <span className="text-[12px] text-[var(--text-muted)] shrink-0">{node.label}</span>
      )}
      <div className="relative flex items-center">
        <SearchIcon className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 pointer-events-none" />
        <input
          type="text"
          value={localVal}
          onChange={(e) => {
            const v = e.target.value;
            setLocalVal(v);
            commit(v);
          }}
          placeholder={node.placeholder ?? 'Search…'}
          aria-label={node.label ?? node.placeholder ?? node.bind}
          className="h-[29px] w-[190px] sm:w-[210px] pl-8 pr-7 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--border-strong)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors"
        />
        {localVal && (
          <button
            type="button"
            onClick={() => {
              setLocalVal('');
              if (timerRef.current) clearTimeout(timerRef.current);
              runtime.onSetStateValue(node.bind, '');
            }}
            aria-label="Clear search"
            className="absolute right-2 w-4 h-4 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
};

const ReportSelectControl: React.FC<{
  node: SelectNode;
  runtime: ReportNodeRuntime;
}> = ({ node, runtime }) => {
  const spec = runtime.stateDefs[node.bind];
  const isMulti = spec?.type === 'string[]' || spec?.type === 'number[]';
  const [multiOpen, setMultiOpen] = useState(false);
  const multiBtnRef = useRef<HTMLButtonElement>(null);

  const options = useMemo<SelectOptionSpec[]>(() => {
    const coerceOptionVal = (rawVal: unknown): string | number | boolean | null => {
      if (rawVal === null || rawVal === undefined) return null;
      if (spec?.type === 'boolean' || spec?.type === 'boolean?') {
        if (rawVal === 1 || rawVal === '1' || rawVal === true || rawVal === 'true') return true;
        if (rawVal === 0 || rawVal === '0' || rawVal === false || rawVal === 'false') return false;
      }
      if (spec?.type === 'number' || spec?.type === 'number?' || spec?.type === 'number[]') {
        const n = typeof rawVal === 'number' ? rawVal : Number(rawVal);
        if (Number.isFinite(n)) return n;
      }
      if (spec?.type === 'string' || spec?.type === 'string?' || spec?.type === 'string[]') {
        return String(rawVal);
      }
      return rawVal as string | number | boolean;
    };

    if (node.optionsQuery) {
      if (runtime.blockedQueries.has(node.optionsQuery)) return [];
      const res = runtime.queryResults[node.optionsQuery];
      if (!res || res.error || res.rows.length === 0) return [];
      const valCol = node.valueField ?? res.columns[0];
      const lblCol = node.labelField ?? valCol;
      const seen = new Set<string>();
      const list: SelectOptionSpec[] = [];
      for (const r of res.rows) {
        const rawVal = r[valCol];
        if (rawVal === null || rawVal === undefined) continue;
        const coerced = coerceOptionVal(rawVal);
        const key = JSON.stringify(coerced);
        if (seen.has(key)) continue;
        seen.add(key);
        const rawLbl = r[lblCol];
        list.push({
          label: rawLbl === null || rawLbl === undefined ? String(coerced) : String(rawLbl),
          value: coerced,
        });
      }
      return list;
    }
    return node.options ?? [];
  }, [
    node.optionsQuery,
    node.options,
    node.labelField,
    node.valueField,
    runtime.queryResults,
    runtime.blockedQueries,
    spec?.type,
  ]);

  const currentVal = runtime.state[node.bind];

  // Segmented capsule switcher
  if (node.as === 'segmented' && !isMulti) {
    return (
      <div className="inline-flex items-center gap-2">
        {node.label && (
          <span className="text-[12px] text-[var(--text-muted)] shrink-0">{node.label}</span>
        )}
        <div
          role="group"
          aria-label={node.label ?? node.bind}
          className="inline-flex items-center p-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
        >
          {options.map((opt) => {
            const active = structuralEqual(currentVal, opt.value);
            return (
              <button
                key={`${opt.label}::${String(opt.value)}`}
                type="button"
                aria-pressed={active}
                onClick={(e) => runtime.onSetStateValue(node.bind, opt.value, e.currentTarget)}
                className={`h-[24px] px-2.5 rounded-full text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Multi-select dropdown (when bound to string[] / number[])
  if (isMulti) {
    const selectedArr = Array.isArray(currentVal) ? (currentVal as (string | number)[]) : [];
    const summaryLabel =
      selectedArr.length === 0
        ? (node.placeholder ?? node.label ?? node.bind)
        : selectedArr.length === 1
          ? (options.find((o) => structuralEqual(o.value, selectedArr[0]))?.label ?? String(selectedArr[0]))
          : `${node.label ?? node.placeholder ?? node.bind} (${selectedArr.length})`;

    return (
      <div className="inline-flex items-center gap-1.5">
        <button
          ref={multiBtnRef}
          type="button"
          onClick={() => setMultiOpen((v) => !v)}
          className={`inline-flex items-center gap-1.5 h-[29px] px-3 rounded-full border text-[12.5px] transition-colors cursor-pointer ${
            selectedArr.length > 0
              ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--text-primary)] font-medium'
              : 'bg-[var(--bg-surface)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="truncate max-w-[180px]">{summaryLabel}</span>
          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        </button>
        <AnchoredPopover
          open={multiOpen}
          onClose={() => setMultiOpen(false)}
          anchorRef={multiBtnRef}
          width={230}
          placement="bottom-start"
          className="p-1.5"
        >
          <div className="max-h-[240px] overflow-y-auto space-y-0.5">
            {options.map((opt) => {
              if (opt.value === null || typeof opt.value === 'boolean') return null;
              const checked = selectedArr.some((s) => structuralEqual(s, opt.value));
              return (
                <button
                  key={`${opt.label}::${String(opt.value)}`}
                  type="button"
                  onClick={() => runtime.onToggleListValue(node.bind, opt.value as string | number)}
                  className="w-full flex items-center gap-2 px-2 h-[29px] rounded-[7px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                >
                  <span
                    className={`w-[14px] h-[14px] rounded-[3.5px] flex items-center justify-center shrink-0 ${
                      checked
                        ? 'bg-[var(--accent)] border border-[var(--accent)] text-white'
                        : 'border border-[var(--border-strong)] text-transparent'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5" strokeWidth={2.8} />
                  </span>
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
            {selectedArr.length > 0 && (
              <>
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => {
                    runtime.onSetStateValue(node.bind, []);
                    setMultiOpen(false);
                  }}
                  className="w-full px-2 h-[26px] rounded-[6px] text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  Clear selection
                </button>
              </>
            )}
          </div>
        </AnchoredPopover>
      </div>
    );
  }

  // Single-select dropdown using Cubic's SelectMenu (zero native `<select>`)
  const SENTINEL_NULL = '__cubic_null__';
  const menuOptions = [
    ...(node.clearable
      ? [{ value: SENTINEL_NULL, label: node.placeholder ?? 'All', muted: true }]
      : []),
    ...options.map((o) => ({
      value: o.value === null ? SENTINEL_NULL : JSON.stringify(o.value),
      label: o.label,
    })),
  ];

  const encodedCurrent =
    currentVal === null || currentVal === undefined ? SENTINEL_NULL : JSON.stringify(currentVal);

  return (
    <div className="inline-flex items-center gap-1.5">
      {node.label && (
        <span className="text-[12px] text-[var(--text-muted)] shrink-0">{node.label}</span>
      )}
      <SelectMenu
        ariaLabel={node.label ?? node.placeholder ?? node.bind}
        variant="pill"
        searchable={menuOptions.length > 8}
        menuWidth={220}
        value={encodedCurrent}
        onChange={(encoded) => {
          if (encoded === SENTINEL_NULL) {
            const isNullable =
              spec?.type === 'string?' || spec?.type === 'number?' || spec?.type === 'boolean?';
            runtime.onSetStateValue(node.bind, isNullable ? null : (spec?.default ?? ''));
            return;
          }
          const matched = options.find(
            (o) => (o.value === null ? SENTINEL_NULL : JSON.stringify(o.value)) === encoded
          );
          if (matched) {
            runtime.onSetStateValue(node.bind, matched.value);
          }
        }}
        options={menuOptions}
        triggerClassName="h-[29px] text-[12.5px]"
      />
    </div>
  );
};

// ==================== REPEAT (LIST / GRID REPEATER) ====================

const ReportRepeatBlock: React.FC<{
  node: RepeatNode;
  runtime: ReportNodeRuntime;
  evalCtx: ExprEvalContext;
  depth: number;
  maxExpandedItems: number;
}> = ({ node, runtime, evalCtx, depth, maxExpandedItems }) => {
  const [page, setPage] = useState(0);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const repeatUid = useId();

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const { rows, error } = useMemo(() => {
    if (node.query) {
      const sliced = getSliceResult(runtime, node.query, node.match, evalCtx);
      if (!sliced) return { rows: [] as Record<string, unknown>[], error: null as string | null };
      return { rows: sliced.rows, error: sliced.error ?? null };
    }
    if (node.fromJson) {
      const raw = evaluateAst(node.fromJson.ast, evalCtx);
      const decoded = decodeSafeJsonArray(raw);
      return { rows: decoded.items, error: decoded.error ?? null };
    }
    return { rows: [] as Record<string, unknown>[], error: null as string | null };
  }, [node.query, node.match, node.fromJson, runtime, evalCtx]);

  const pageSize = node.pageSize ?? 25;
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const pageSlice = rows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  // Immutable per-level cap (never mutates during render, safe under StrictMode & local toggles)
  const allowedCount = Math.max(0, Math.min(pageSlice.length, maxExpandedItems));
  const visibleRows = pageSlice.slice(0, allowedCount);
  const childMaxExpanded = Math.max(1, Math.floor(maxExpandedItems / Math.max(1, visibleRows.length)));
  const hitExpansionCap = allowedCount < pageSlice.length;

  useEffect(() => {
    if (page > 0 && page >= totalPages) setPage(0);
  }, [page, totalPages]);

  if (error) {
    return (
      <div className="my-2 rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger-fg)]">
        Repeater error: {error}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="py-6 text-center text-[13px] text-[var(--text-muted)]">
        {node.emptyText ?? 'No matching items.'}
      </div>
    );
  }

  const gridColsClass =
    node.columns === 4
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
      : node.columns === 3
        ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
        : 'grid-cols-1 md:grid-cols-2';

  const containerClass =
    node.layout === 'grid'
      ? `grid ${gridColsClass} ${GAP_CLASS[node.gap ?? 'md']}`
      : `flex flex-col ${node.divided !== false ? 'divide-y divide-[var(--border-subtle)]' : GAP_CLASS[node.gap ?? 'xs']}`;

  return (
    <div className="space-y-2">
      <div className={containerClass}>
        {visibleRows.map((row, idx) => {
          const absIdx = safePage * pageSize + idx;
          const keyVal =
            node.rowKey && row[node.rowKey] !== undefined && row[node.rowKey] !== null
              ? `${String(row[node.rowKey])}::${absIdx}`
              : `${node.id}::${absIdx}`;
          const nextRows: Record<string, Record<string, unknown>> = {
            ...(evalCtx.rows ?? {}),
            row,
          };
          if (node.as) nextRows[node.as] = row;
          const rowCtx: ExprEvalContext = { ...evalCtx, rows: nextRows };

          const isActive = node.active ? isTruthyValue(evaluateAst(node.active.ast, rowCtx)) : false;
          const hrefVal = node.href ? evaluateTemplateString(node.href, rowCtx) : '';
          const hasRowAction = Boolean(node.onClick || node.href);
          const clickable = Boolean(node.onClick || hrefVal);
          const hasExpandConfig = Boolean(node.expand);
          const expandVisible = Boolean(
            node.expand && (!node.expand.when || isTruthyValue(evaluateAst(node.expand.when.ast, rowCtx)))
          );
          const rowKeyStr =
            node.rowKey && row[node.rowKey] !== undefined && row[node.rowKey] !== null
              ? String(row[node.rowKey])
              : null;
          const expandKey = rowKeyStr ?? keyVal;
          const rowLabel = rowKeyStr ?? `#${absIdx + 1}`;
          const isExpanded = expandVisible && expandedKeys.has(expandKey);
          const panelId = `${repeatUid}-expand-${absIdx}`;
          const rowTogglesExpand = expandVisible && !hasRowAction;

          return (
            <div
              key={keyVal}
              onClick={
                clickable || rowTogglesExpand
                  ? (e) => {
                      if (isInteractiveDescendant(e.target, e.currentTarget)) return;
                      if (rowTogglesExpand && hasActiveTextSelection()) return;
                      e.stopPropagation();
                      if (node.onClick) {
                        runtime.onRunActions(node.onClick, nextRows, e.currentTarget);
                      } else if (hrefVal) {
                        openSafeExternalHref(hrefVal);
                      } else if (rowTogglesExpand) {
                        toggleExpand(expandKey);
                      }
                    }
                  : undefined
              }
              className={`group/item transition-colors ${
                node.layout === 'grid'
                  ? `rounded-[10px] border p-3.5 ${
                      isActive
                        ? 'border-[var(--accent)]/50 bg-[var(--bg-selected-row)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 hover:border-[var(--border-default)]'
                    }`
                  : `py-2.5 px-2 -mx-2 rounded-[7px] ${
                      isActive
                        ? 'bg-[var(--bg-selected-row)]'
                        : clickable || rowTogglesExpand
                          ? 'hover:bg-[var(--bg-hover)]/70'
                          : 'hover:bg-[var(--bg-hover)]/45'
                    }`
              } ${clickable || rowTogglesExpand ? 'cursor-pointer' : ''}`}
            >
              {hasExpandConfig ? (
                <>
                  <div className={`flex items-center gap-2 ${node.layout === 'grid' ? 'items-start' : ''}`}>
                    {expandVisible ? (
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        aria-controls={isExpanded ? panelId : undefined}
                        aria-label={`${isExpanded ? 'Collapse' : 'Expand'} row ${rowLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleExpand(expandKey);
                        }}
                        className="w-6 h-6 -ml-1 flex items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] cursor-pointer shrink-0 transition-colors"
                      >
                        <ChevronRight
                          className={`w-3.5 h-3.5 transition-transform duration-150 motion-reduce:transition-none ${
                            isExpanded ? 'rotate-90 text-[var(--text-primary)]' : ''
                          }`}
                          aria-hidden="true"
                        />
                      </button>
                    ) : (
                      <span className="w-6 h-6 -ml-1 shrink-0" aria-hidden="true" />
                    )}
                    <div className="flex-1 min-w-0">
                      <ReportNodeRenderer
                        node={node.item}
                        runtime={runtime}
                        evalCtx={rowCtx}
                        depth={depth + 1}
                        inRepeatItem={true}
                        maxExpandedItems={childMaxExpanded}
                      />
                    </div>
                  </div>
                  {isExpanded && node.expand && (
                    <div
                      id={panelId}
                      data-no-row-toggle="true"
                      className={
                        node.layout === 'grid'
                          ? 'mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] cursor-default'
                          : 'ml-7 mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] cursor-default'
                      }
                    >
                      <ReportNodeRenderer
                        node={node.expand}
                        runtime={runtime}
                        evalCtx={rowCtx}
                        depth={depth + 1}
                        compactMargin={true}
                        inRepeatItem={true}
                        maxExpandedItems={childMaxExpanded}
                      />
                    </div>
                  )}
                </>
              ) : (
                <ReportNodeRenderer
                  node={node.item}
                  runtime={runtime}
                  evalCtx={rowCtx}
                  depth={depth + 1}
                  inRepeatItem={true}
                  maxExpandedItems={childMaxExpanded}
                />
              )}
            </div>
          );
        })}
      </div>

      {hitExpansionCap && (
        <div className="text-[11.5px] text-[var(--warning-fg)] bg-[var(--warning-soft)] rounded-md px-2.5 py-1.5">
          Nested repeater display capped to keep the page responsive. Narrow filters or add pagination.
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-1 text-[12px] text-[var(--text-muted)]">
          <span className="tabular-nums">
            Showing {safePage * pageSize + 1}–{Math.min((safePage + 1) * pageSize, rows.length)} of{' '}
            {rows.length.toLocaleString()}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="w-7 h-7 flex items-center justify-center rounded-[6px] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              aria-label="Previous page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="px-2 tabular-nums">
              {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="w-7 h-7 flex items-center justify-center rounded-[6px] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              aria-label="Next page"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// ==================== RECURSIVE NODE RENDERER ====================

function hasActiveDescendant(node: ReportNode, evalCtx: ExprEvalContext, depth = 0): boolean {
  if (depth > 8) return false;
  if (node.when && !isTruthyValue(evaluateAst(node.when.ast, evalCtx))) return false;
  if (node.active && isTruthyValue(evaluateAst(node.active.ast, evalCtx))) return true;
  if (node.kind === 'row' || node.kind === 'stack' || node.kind === 'grid' || node.kind === 'details') {
    return node.children.some((c) => hasActiveDescendant(c, evalCtx, depth + 1));
  }
  return false;
}

const HOVER_REVEAL_CLASS =
  'opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-150';

export const ReportNodeRenderer: React.FC<{
  node: ReportNode;
  runtime: ReportNodeRuntime;
  evalCtx: ExprEvalContext;
  depth?: number;
  compactMargin?: boolean;
  inRepeatItem?: boolean;
  maxExpandedItems?: number;
}> = ({
  node,
  runtime,
  evalCtx,
  depth = 0,
  compactMargin = false,
  inRepeatItem = false,
  maxExpandedItems = 1500,
}) => {
  if (depth > 14) return null;
  if (node.when && !isTruthyValue(evaluateAst(node.when.ast, evalCtx))) {
    return null;
  }

  const revealCls =
    inRepeatItem && node.reveal === 'hover' && !hasActiveDescendant(node, evalCtx)
      ? HOVER_REVEAL_CLASS
      : '';

  const widthStyle: React.CSSProperties | undefined =
    typeof node.width === 'number'
      ? { width: `${node.width}px`, flexShrink: 0 }
      : typeof node.width === 'string' && node.width !== 'full' && node.width !== 'half'
        ? { width: node.width, flexShrink: 0 }
        : node.grow
          ? { flexGrow: node.grow, minWidth: 0 }
          : undefined;

  switch (node.kind) {
    case 'prose':
      return (
        <SafeInterpolatedMarkdown
          markdown={node.markdown}
          interpolate={node.interpolate}
          evalCtx={evalCtx}
          repoFullName={runtime.repoFullName}
          defaultBranch={runtime.defaultBranch}
          onClickIssueRef={runtime.onClickIssueRef}
          className="text-[14.5px] leading-[1.68] text-[var(--text-primary)] my-2.5"
        />
      );

    case 'row':
      return (
        <div
          style={widthStyle}
          className={`flex flex-row ${GAP_CLASS[node.gap ?? 'sm']} ${
            JUSTIFY_CLASS[node.justify ?? 'start']
          } ${ALIGN_CLASS[node.align ?? 'center']} ${node.wrap ? 'flex-wrap' : ''} ${revealCls}`}
        >
          {node.children.map((c) => (
            <ReportNodeRenderer
              key={c.id}
              node={c}
              runtime={runtime}
              evalCtx={evalCtx}
              depth={depth + 1}
              compactMargin={true}
              inRepeatItem={inRepeatItem}
              maxExpandedItems={maxExpandedItems}
            />
          ))}
        </div>
      );

    case 'stack': {
      const clickable = Boolean(node.onClick);
      const toneClass = node.framed || node.tone ? STACK_TONE_CLASS[node.tone ?? 'default'] : '';
      return (
        <div
          style={widthStyle}
          role={clickable ? 'button' : undefined}
          tabIndex={clickable ? 0 : undefined}
          onKeyDown={
            clickable
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    runtime.onRunActions(node.onClick!, evalCtx.rows, e.currentTarget);
                  }
                }
              : undefined
          }
          onClick={
            node.onClick
              ? (e) => {
                  if (isInteractiveDescendant(e.target, e.currentTarget)) return;
                  e.stopPropagation();
                  runtime.onRunActions(node.onClick!, evalCtx.rows, e.currentTarget);
                }
              : undefined
          }
          className={`flex flex-col ${
            node.divided
              ? 'divide-y divide-[var(--border-subtle)]'
              : GAP_CLASS[node.gap ?? 'sm']
          } ${ALIGN_CLASS[node.align ?? 'stretch']} ${
            node.framed || node.tone ? `rounded-[10px] border p-4 ${toneClass}` : ''
          } ${clickable ? 'cursor-pointer hover:border-[var(--border-default)] transition-colors' : ''} ${revealCls}`}
        >
          {node.children.map((c) => (
            <ReportNodeRenderer
              key={c.id}
              node={c}
              runtime={runtime}
              evalCtx={evalCtx}
              depth={depth + 1}
              compactMargin={true}
              inRepeatItem={inRepeatItem}
              maxExpandedItems={maxExpandedItems}
            />
          ))}
        </div>
      );
    }

    case 'grid': {
      const colCls =
        node.columns === 4
          ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
          : node.columns === 3
            ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
            : node.columns === 1
              ? 'grid-cols-1'
              : 'grid-cols-1 lg:grid-cols-2';
      return (
        <div className={`grid ${colCls} ${GAP_CLASS[node.gap ?? 'md']} items-start`}>
          {node.children.map((c) => (
            <div key={c.id} className="min-w-0">
              <ReportNodeRenderer
                node={c}
                runtime={runtime}
                evalCtx={evalCtx}
                depth={depth + 1}
                compactMargin={true}
                inRepeatItem={inRepeatItem}
                maxExpandedItems={maxExpandedItems}
              />
            </div>
          ))}
        </div>
      );
    }

    case 'details': {
      const labelText = evaluateTemplateString(node.label, evalCtx);
      return (
        <details
          open={node.defaultOpen}
          className="group rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/30"
        >
          <summary className="px-3.5 py-2.5 text-[13px] font-medium text-[var(--text-primary)] cursor-pointer select-none flex items-center gap-1.5 list-none">
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] transition-transform group-open:rotate-90 shrink-0" />
            <span>{labelText}</span>
          </summary>
          <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-[var(--border-subtle)]">
            {node.children.map((c) => (
              <ReportNodeRenderer
                key={c.id}
                node={c}
                runtime={runtime}
                evalCtx={evalCtx}
                depth={depth + 1}
                compactMargin={true}
                inRepeatItem={inRepeatItem}
                maxExpandedItems={maxExpandedItems}
              />
            ))}
          </div>
        </details>
      );
    }

    case 'repeat':
      return (
        <ReportRepeatBlock
          node={node}
          runtime={runtime}
          evalCtx={evalCtx}
          depth={depth}
          maxExpandedItems={maxExpandedItems}
        />
      );

    case 'overlay':
      // Overlays are rendered via the top-level overlay portal stack in ReportRenderer
      return null;

    case 'select':
      return <ReportSelectControl node={node} runtime={runtime} />;

    case 'search':
      return <ReportSearchControl node={node} runtime={runtime} />;

    case 'toggle': {
      const spec = runtime.stateDefs[node.bind];
      const checked = Boolean(runtime.state[node.bind]);
      const offVal = spec?.type === 'boolean?' ? null : false;
      return (
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          onClick={(e) => runtime.onSetStateValue(node.bind, checked ? offVal : true, e.currentTarget)}
          className="inline-flex items-center gap-2 h-[29px] px-2.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[12.5px] text-[var(--text-primary)] cursor-pointer transition-colors"
        >
          <span
            className={`w-7 h-[16px] rounded-full p-0.5 transition-colors flex items-center ${
              checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
            }`}
          >
            <span
              className={`block w-3 h-3 rounded-full bg-white transition-transform ${
                checked ? 'translate-x-3' : 'translate-x-0'
              }`}
            />
          </span>
          <span>{node.label}</span>
        </button>
      );
    }

    case 'date_range': {
      const isPair = Array.isArray(node.bind);
      const startVal = isPair
        ? String(runtime.state[node.bind[0]] ?? '')
        : String((runtime.state[node.bind as string] as DateRangeValue | null)?.start ?? '');
      const endVal = isPair
        ? String(runtime.state[node.bind[1]] ?? '')
        : String((runtime.state[node.bind as string] as DateRangeValue | null)?.end ?? '');

      const updateRange = (nextStart: string, nextEnd: string) => {
        if (isPair) {
          const [fromKey, toKey] = node.bind as [string, string];
          const fromSpec = runtime.stateDefs[fromKey];
          const toSpec = runtime.stateDefs[toKey];
          const fromVal = nextStart || (fromSpec?.type === 'string?' ? null : '');
          const toVal = nextEnd || (toSpec?.type === 'string?' ? null : '');
          if (runtime.onSetStateValues) {
            runtime.onSetStateValues({ [fromKey]: fromVal, [toKey]: toVal });
          } else {
            runtime.onSetStateValue(fromKey, fromVal);
            runtime.onSetStateValue(toKey, toVal);
          }
        } else {
          runtime.onSetStateValue(node.bind as string, {
            start: nextStart || null,
            end: nextEnd || null,
          });
        }
      };

      return (
        <div className="inline-flex items-center gap-1.5 h-[29px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)]">
          {node.label && <span className="text-[var(--text-muted)] mr-0.5">{node.label}</span>}
          <input
            type="date"
            value={startVal}
            onChange={(e) => updateRange(e.target.value, endVal)}
            aria-label={`${node.label ?? 'Date'} start`}
            className="bg-transparent outline-none text-[12px] tabular-nums"
          />
          <span className="text-[var(--text-muted)]">–</span>
          <input
            type="date"
            value={endVal}
            onChange={(e) => updateRange(startVal, e.target.value)}
            aria-label={`${node.label ?? 'Date'} end`}
            className="bg-transparent outline-none text-[12px] tabular-nums"
          />
        </div>
      );
    }

    case 'button': {
      const label = evaluateTemplateString(node.label, evalCtx);
      const isActive = node.active ? isTruthyValue(evaluateAst(node.active.ast, evalCtx)) : false;
      const hrefStr = node.href ? evaluateTemplateString(node.href, evalCtx) : '';
      const safeHref = hrefStr ? parseSafeReportHref(hrefStr) : null;
      const customTooltip = node.tooltip ? evaluateTemplateString(node.tooltip, evalCtx).trim() : '';
      const renderIconOnly = Boolean(node.iconOnly && node.icon);
      const tooltipText = customTooltip || (renderIconOnly ? label : '');

      const variantCls = isActive
        ? 'bg-[var(--accent-soft)] border border-[var(--accent)]/50 text-[var(--accent-fg)] font-medium'
        : node.variant === 'primary'
          ? 'bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white border border-transparent font-medium'
          : node.variant === 'ghost'
            ? 'bg-transparent hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
            : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border border-[var(--border-default)]';

      const sizeCls = renderIconOnly
        ? 'w-[28px] h-[28px] justify-center px-0'
        : 'h-[28px] px-2.5 gap-1.5';

      const baseCls = `inline-flex items-center rounded-[7px] text-[12px] transition-colors cursor-pointer shrink-0 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] ${sizeCls} ${variantCls} ${revealCls}`;

      const inner = (
        <>
          {node.icon && <ReportIcon name={node.icon} className="w-3.5 h-3.5 shrink-0" />}
          {!renderIconOnly && <span>{label}</span>}
          {!renderIconOnly && !node.icon && safeHref && !node.onClick && (
            <ExternalLink className="w-3 h-3 opacity-70" />
          )}
        </>
      );

      // Pure link buttons render as native `<a>` elements for right-click / Cmd-click support
      const control =
        safeHref && !node.onClick ? (
          <a
            href={safeHref.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={renderIconOnly ? label : undefined}
            onClick={(e) => {
              e.stopPropagation();
              if (!safeHref.isGitHub) {
                e.preventDefault();
                openSafeExternalHref(safeHref.href);
              }
            }}
            className={baseCls}
          >
            {inner}
          </a>
        ) : (
          <button
            type="button"
            aria-label={renderIconOnly ? label : undefined}
            aria-pressed={node.active ? isActive : undefined}
            onClick={(e) => {
              e.stopPropagation();
              if (node.onClick) {
                runtime.onRunActions(node.onClick, evalCtx.rows, e.currentTarget);
              } else if (safeHref) {
                openSafeExternalHref(safeHref.href);
              }
            }}
            className={baseCls}
          >
            {inner}
          </button>
        );

      return tooltipText ? <ReportTooltip text={tooltipText}>{control}</ReportTooltip> : control;
    }

    case 'text': {
      const text = evaluateTemplateString(node.value, evalCtx);
      const sizeCls =
        node.size === 'xs'
          ? 'text-[11px]'
          : node.size === 'sm'
            ? 'text-[12px]'
            : node.size === 'lg'
              ? 'text-[15.5px]'
              : 'text-[13.5px]';
      const weightCls =
        node.weight === 'semibold'
          ? 'font-semibold'
          : node.weight === 'medium'
            ? 'font-medium'
            : 'font-normal';
      const toneStr = node.tone ? evaluateTemplateString(node.tone, evalCtx) : undefined;
      const toneCls = TONE_TEXT_CLASS[normalizeSemanticTone(toneStr)];

      if (node.block) {
        return (
          <pre
            style={node.maxHeight ? { maxHeight: `${node.maxHeight}px` } : undefined}
            className={`p-3 rounded-[8px] bg-[var(--code-bg)] border border-[var(--border-subtle)] text-[12px] font-mono-tabular ${toneCls} overflow-auto leading-relaxed whitespace-pre-wrap break-words`}
          >
            {text}
          </pre>
        );
      }

      const hrefStr = node.href ? evaluateTemplateString(node.href, evalCtx) : '';
      const safeHref = hrefStr ? parseSafeReportHref(hrefStr) : null;
      if (safeHref) {
        return (
          <a
            href={safeHref.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.stopPropagation();
              if (!safeHref.isGitHub) {
                e.preventDefault();
                openSafeExternalHref(safeHref.href);
              }
            }}
            style={widthStyle}
            className={`inline-flex items-center gap-1 hover:underline ${sizeCls} ${weightCls} ${toneCls} ${
              node.mono ? 'font-mono-tabular' : ''
            }`}
          >
            <span className="truncate">{text}</span>
            <ExternalLink className="w-3 h-3 shrink-0 opacity-65" />
          </a>
        );
      }

      return (
        <span
          style={widthStyle}
          className={`${sizeCls} ${weightCls} ${toneCls} ${
            node.mono ? 'font-mono-tabular' : ''
          } leading-snug`}
        >
          {text}
        </span>
      );
    }

    case 'markdown': {
      // Pass the raw template so SafeInterpolatedMarkdown parses & sanitizes Markdown FIRST
      // and injects evaluated data strictly into inert DOM Text nodes (zero link/image injection!)
      return (
        <SafeInterpolatedMarkdown
          markdown={node.value.raw}
          interpolate={true}
          evalCtx={evalCtx}
          repoFullName={runtime.repoFullName}
          defaultBranch={runtime.defaultBranch}
          onClickIssueRef={runtime.onClickIssueRef}
          className="text-[13.5px] leading-relaxed text-[var(--text-primary)]"
        />
      );
    }

    case 'badge': {
      const val = evaluateTemplateString(node.value, evalCtx);
      const tone = node.tone ? evaluateTemplateString(node.tone, evalCtx) : undefined;
      return <ReportBadge value={val} tone={tone} />;
    }

    case 'progress': {
      const raw = evaluateTemplate(node.value, evalCtx);
      const num = typeof raw === 'number' ? raw : raw === null || raw === '' ? null : Number(raw);
      const tone = node.tone ? evaluateTemplateString(node.tone, evalCtx) : undefined;
      const label = node.label ? evaluateTemplateString(node.label, evalCtx) : undefined;
      return (
        <ReportProgressBar
          value={num !== null && Number.isFinite(num) ? num : null}
          max={node.max ?? 1}
          format={node.format ?? 'percent'}
          tone={tone}
          label={label}
          width={typeof node.width === 'number' || typeof node.width === 'string' ? node.width : undefined}
        />
      );
    }

    case 'sparkline': {
      let rawValues: unknown[] = [];
      if (node.query) {
        const sliced = getSliceResult(runtime, node.query, node.match, evalCtx);
        if (sliced?.error) {
          return (
            <span
              title={sliced.error}
              className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--danger-soft)] text-[11px] text-[var(--danger-fg)] max-w-[200px] truncate"
            >
              Sparkline error: {sliced.error}
            </span>
          );
        }
        if (sliced) rawValues = sliced.rows;
      } else if (node.fromJson) {
        const raw = evaluateAst(node.fromJson.ast, evalCtx);
        rawValues = decodeSafeJsonArray(raw).rawValues;
      }
      const tone = node.tone ? evaluateTemplateString(node.tone, evalCtx) : undefined;
      return (
        <ReportInlineSparkline
          values={rawValues}
          type={node.type ?? 'line'}
          format={node.format}
          tone={tone}
          width={typeof node.width === 'number' ? node.width : undefined}
          height={node.height}
          maxBarWidth={node.maxBarWidth}
          slots={node.slots}
          valueField={node.valueField}
          labelField={node.labelField}
          toneField={node.toneField}
          nullLabel={node.nullLabel}
          onClickPoint={
            node.onClick
              ? (clickedItem, anchorEl) => {
                  const nextRows = { ...(evalCtx.rows ?? {}), row: clickedItem };
                  runtime.onRunActions(node.onClick!, nextRows, anchorEl);
                }
              : undefined
          }
        />
      );
    }

    case 'chart': {
      if (!node.config) {
        return (
          <div className="my-2 rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger-fg)]">
            Chart block error: {node.parseError ?? 'Invalid chart configuration.'}
          </div>
        );
      }
      if (runtime.blockedQueries.has(node.config.query)) return null;
      const sliced = getSliceResult(runtime, node.config.query, node.match, evalCtx);
      return (
        <ReportChart
          config={node.config}
          result={sliced}
          sqlText={runtime.sqlByName[node.config.query]}
          compactMargin={compactMargin}
          onClickRow={
            node.onClick
              ? (clickedRow, anchorEl) => {
                  const nextRows = { ...(evalCtx.rows ?? {}), row: clickedRow };
                  runtime.onRunActions(node.onClick!, nextRows, anchorEl);
                }
              : undefined
          }
        />
      );
    }

    case 'table': {
      if (!node.config) {
        return (
          <div className="my-2 rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger-fg)]">
            Table block error: {node.parseError ?? 'Invalid table configuration.'}
          </div>
        );
      }
      if (runtime.blockedQueries.has(node.config.query)) return null;
      const sliced = getSliceResult(runtime, node.config.query, node.match, evalCtx);
      return (
        <ReportDataTable
          config={node.config}
          result={sliced}
          sqlText={runtime.sqlByName[node.config.query]}
          compactMargin={compactMargin}
          rowKey={node.rowKey}
          onClickIssueRef={runtime.onClickIssueRef}
          onRowClick={
            node.onRowClick
              ? (clickedRow, anchorEl) => {
                  const nextRows = { ...(evalCtx.rows ?? {}), row: clickedRow };
                  runtime.onRunActions(node.onRowClick!, nextRows, anchorEl);
                }
              : undefined
          }
          isRowActive={
            node.active
              ? (r) =>
                  isTruthyValue(
                    evaluateAst(node.active!.ast, {
                      ...evalCtx,
                      rows: { ...(evalCtx.rows ?? {}), row: r },
                    })
                  )
              : undefined
          }
        />
      );
    }

    case 'kpi': {
      const queryItems = node.items.filter((it) => !runtime.blockedQueries.has(it.query));
      const litItems = node.literalItems ?? [];
      if (queryItems.length === 0 && litItems.length === 0) return null;
      return (
        <div className="space-y-3">
          {queryItems.length > 0 && (
            <ReportKpiGrid
              items={queryItems}
              variant={node.variant}
              queryResults={runtime.queryResults}
              sqlByName={runtime.sqlByName}
            />
          )}
          {litItems.length > 0 && (
            <div className="flex flex-wrap gap-6 my-2">
              {litItems.map((lit, i) => {
                const rawVal = evaluateTemplate(lit.value, evalCtx);
                const displayVal = lit.format
                  ? formatReportValue(rawVal, lit.format, lit.precision)
                  : rawVal === null || rawVal === undefined || rawVal === ''
                    ? '—'
                    : String(rawVal);
                const label = lit.label ? evaluateTemplateString(lit.label, evalCtx) : undefined;
                return (
                  <div key={i} className="min-w-[110px]">
                    {label && (
                      <div className="text-[12px] text-[var(--text-muted)] mb-0.5">{label}</div>
                    )}
                    <div className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] tabular-nums leading-tight">
                      {displayVal}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    }
  }
};
