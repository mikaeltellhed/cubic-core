import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  ExternalLink,
  Search,
} from 'lucide-react';
import type {
  ReportTableColumnConfig,
  ReportTableConfig,
} from '../../services/reports/parser';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';

interface ReportDataTableProps {
  config: ReportTableConfig;
  result?: SqlQueryResult;
  sqlText?: string;
  compactMargin?: boolean;
  rowKey?: string;
  onRowClick?: (row: Record<string, unknown>, anchorEl: HTMLElement | null) => void;
  isRowActive?: (row: Record<string, unknown>) => boolean;
  onClickIssueRef?: (issueNumber: number) => void;
}

type SemanticTone = 'green' | 'red' | 'amber' | 'blue' | 'neutral';

const TONE_PILL_CLASS: Record<SemanticTone, string> = {
  green: 'text-[var(--success-fg)] bg-[var(--success-soft)]',
  red: 'text-[var(--danger-fg)] bg-[var(--danger-soft)]',
  amber: 'text-[var(--warning-fg)] bg-[var(--warning-soft)]',
  blue: 'text-[var(--accent-fg)] bg-[var(--accent-soft)]',
  neutral: 'text-[var(--text-secondary)] bg-[var(--bg-hover)]',
};

const EXACT_STATUS_TONE: Record<string, SemanticTone> = {
  accepted: 'green',
  pass: 'green',
  passed: 'green',
  ok: 'green',
  success: 'green',
  steady: 'green',
  stable: 'green',
  healthy: 'green',
  done: 'blue',
  merged: 'blue',
  fail: 'red',
  failed: 'red',
  error: 'red',
  moved: 'red',
  regressed: 'red',
  alert: 'red',
  'not accepted': 'amber',
  rejected: 'red',
  warn: 'amber',
  warning: 'amber',
  flaky: 'amber',
  pending: 'amber',
  skip: 'neutral',
  skipped: 'neutral',
};

const STATUS_LIKE_COLUMN_RE = /^(status|state|result|outcome|health|verdict)$/i;
const NUMERIC_STRING_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function toSortableNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.trim();
    if (NUMERIC_STRING_RE.test(t)) {
      const n = Number(t);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function compareCellValues(va: unknown, vb: unknown, dir: 1 | -1): number {
  if (va === vb) return 0;
  if (va === null || va === undefined || va === '') return 1;
  if (vb === null || vb === undefined || vb === '') return -1;
  const na = toSortableNumber(va);
  const nb = toSortableNumber(vb);
  if (na !== null && nb !== null) {
    return (na - nb) * dir;
  }
  return String(va).localeCompare(String(vb), undefined, { numeric: true }) * dir;
}

function parseSafeHttpsUrl(raw: unknown): { href: string; hostname: string; isGitHub: boolean } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const isGitHub = host === 'github.com' || host.endsWith('.github.com');
    return { href: parsed.href, hostname: host, isGitHub };
  } catch {
    return null;
  }
}

function resolveSemanticTone(rawValue: unknown, explicitTone?: unknown): SemanticTone | null {
  if (typeof explicitTone === 'string') {
    const t = explicitTone.trim().toLowerCase();
    if (t === 'green' || t === 'success' || t === 'ok' || t === 'steady' || t === 'pass') return 'green';
    if (t === 'red' || t === 'danger' || t === 'error' || t === 'moved' || t === 'fail') return 'red';
    if (t === 'amber' || t === 'yellow' || t === 'warn' || t === 'warning') return 'amber';
    if (t === 'blue' || t === 'accent' || t === 'info') return 'blue';
    if (t === 'neutral' || t === 'gray' || t === 'muted') return 'neutral';
  }
  if (typeof rawValue !== 'string') return null;
  const lower = rawValue.trim().toLowerCase();
  if (!lower) return null;
  if (EXACT_STATUS_TONE[lower]) return EXACT_STATUS_TONE[lower];
  if (
    lower.includes('accepted run') ||
    lower.includes('no baseline') ||
    lower.includes('without baseline') ||
    lower.includes('insufficient')
  ) {
    return 'amber';
  }
  return null;
}

interface SparklinePoint {
  value: number | null;
  label?: string;
}

function parseLabelArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => (x == null ? '' : String(x)));
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t) return [];
    if (t.startsWith('[')) {
      try {
        const parsed = JSON.parse(t);
        if (Array.isArray(parsed)) return parsed.map((x) => (x == null ? '' : String(x)));
      } catch {
        // fall through
      }
    }
    return t.split(',').map((s) => s.trim());
  }
  return [];
}

/**
 * Parse a sparkline cell value:
 * - JS array or JSON array of numbers/nulls: `[2.61, 2.60, null, 2.62]`
 * - Array of `{ x, y }` or `{ label, value }` objects: `[{"x":"26 Dec","y":95.2}]`
 * - Comma-separated numbers/nulls: `"2.61,2.60,,2.62"`
 */
function parseSparklineSeries(raw: unknown, labelsRaw?: unknown): SparklinePoint[] {
  let arr: unknown[] | null = null;
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) arr = parsed;
      } catch {
        arr = null;
      }
    }
    if (!arr) {
      arr = trimmed.split(',').map((s) => {
        const v = s.trim();
        if (!v || v === 'null' || v === '—' || v === '-') return null;
        return Number(v);
      });
    }
  }
  if (!arr) return [];

  const extLabels = labelsRaw !== undefined ? parseLabelArray(labelsRaw) : [];

  return arr.map((item, idx) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      const rawVal = o.y ?? o.value ?? o.v;
      const rawLbl = o.x ?? o.label ?? o.date ?? extLabels[idx];
      const n =
        rawVal === null || rawVal === undefined || rawVal === '' ? NaN : Number(rawVal);
      return {
        value: Number.isFinite(n) ? n : null,
        label: rawLbl !== undefined && rawLbl !== null ? String(rawLbl) : undefined,
      };
    }
    if (item === null || item === undefined || item === '') {
      return { value: null, label: extLabels[idx] || undefined };
    }
    const n = Number(item);
    return {
      value: Number.isFinite(n) ? n : null,
      label: extLabels[idx] || undefined,
    };
  });
}

const InlineCellSparkline: React.FC<{
  series: SparklinePoint[];
  tone?: SemanticTone | null;
  format?: ReportTableColumnConfig['format'];
  precision?: number;
  nullLabel?: string;
}> = ({ series, tone, format, precision, nullLabel }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number; below: boolean } | null>(
    null
  );

  // Dismiss floating tooltip on scroll or viewport resize
  useEffect(() => {
    if (hoverIdx === null) return;
    const dismiss = () => {
      setHoverIdx(null);
      setTooltipPos(null);
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [hoverIdx]);

  const numeric = series.map((s) => s.value).filter((v): v is number => v !== null);
  if (numeric.length === 0) {
    return <span className="text-[var(--text-faint)]">—</span>;
  }

  const width = 108;
  const height = 24;
  const padX = 4;
  const padY = 4;
  const rawMin = Math.min(...numeric);
  const rawMax = Math.max(...numeric);
  const mid = (rawMin + rawMax) / 2;
  // Keep nearly-steady series visually calm instead of blowing up tiny 0.1% jitter
  const minSpan = Math.max(Math.abs(mid) * 0.08, 1e-6);
  const span = Math.max(rawMax - rawMin, minSpan);
  const lo = mid - span / 2;

  const xForIndex = (idx: number) =>
    series.length === 1
      ? width / 2
      : padX + (idx / Math.max(1, series.length - 1)) * (width - padX * 2);

  const coords: ({ x: number; y: number } | null)[] = series.map((pt, idx) => {
    if (pt.value === null) return null;
    const x = xForIndex(idx);
    const y = height - padY - ((pt.value - lo) / span) * (height - padY * 2);
    return { x, y };
  });

  // Split into contiguous polyline segments and isolated single dots (handles missing nights cleanly)
  const segments: { x: number; y: number }[][] = [];
  const isolatedDots: { x: number; y: number }[] = [];
  let current: { x: number; y: number }[] = [];
  let lastPoint: { x: number; y: number } | null = null;

  for (const pt of coords) {
    if (pt) {
      current.push(pt);
      lastPoint = pt;
    } else if (current.length > 0) {
      if (current.length === 1) isolatedDots.push(current[0]);
      else segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    if (current.length === 1) isolatedDots.push(current[0]);
    else segments.push(current);
  }

  const strokeColor = 'var(--accent)';
  const endDotColor =
    tone === 'red'
      ? 'var(--danger)'
      : tone === 'amber'
        ? 'var(--warning-fg)'
        : 'var(--accent)';

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const clampedX = Math.max(padX, Math.min(width - padX, (relX / rect.width) * width));
    const idx =
      series.length === 1
        ? 0
        : Math.round(((clampedX - padX) / (width - padX * 2)) * (series.length - 1));
    const safeIdx = Math.max(0, Math.min(series.length - 1, idx));
    setHoverIdx(safeIdx);
    const ptX = (xForIndex(safeIdx) / width) * rect.width;
    const rawLeft = rect.left + ptX;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const clampedLeft = Math.max(84, Math.min(vw - 84, rawLeft));
    const below = rect.top < 44;
    setTooltipPos({
      left: clampedLeft,
      top: below ? rect.bottom + 8 : rect.top - 8,
      below,
    });
  };

  const handlePointerLeave = () => {
    setHoverIdx(null);
    setTooltipPos(null);
  };

  const hoveredPoint = hoverIdx !== null ? series[hoverIdx] : null;
  const hoveredCoord = hoverIdx !== null ? coords[hoverIdx] : null;
  const hoveredX = hoverIdx !== null ? xForIndex(hoverIdx) : null;

  return (
    <>
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        className="inline-block align-middle overflow-visible cursor-crosshair select-none"
        aria-label="Trend sparkline"
      >
        <rect x={0} y={0} width={width} height={height} fill="transparent" />

        {hoveredX !== null && (
          <line
            x1={hoveredX}
            y1={1}
            x2={hoveredX}
            y2={height - 1}
            stroke="var(--border-strong)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}

        {segments.map((seg, idx) => (
          <polyline
            key={idx}
            fill="none"
            stroke={strokeColor}
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
          />
        ))}
        {isolatedDots.map((p, idx) => (
          <circle key={`iso-${idx}`} cx={p.x} cy={p.y} r={3} fill={strokeColor} />
        ))}
        {lastPoint && (
          <circle cx={lastPoint.x} cy={lastPoint.y} r={3.2} fill={endDotColor} />
        )}

        {hoveredCoord && (
          <circle
            cx={hoveredCoord.x}
            cy={hoveredCoord.y}
            r={4}
            fill="var(--bg-elevated)"
            stroke={endDotColor}
            strokeWidth="2"
          />
        )}
      </svg>

      {hoveredPoint &&
        tooltipPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              left: tooltipPos.left,
              top: tooltipPos.top,
              transform: tooltipPos.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            }}
            className="pointer-events-none z-[120] px-2 py-1 rounded-md border border-[var(--border-popover)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[11.5px] whitespace-nowrap flex items-center gap-1.5"
          >
            <span className="text-[var(--text-muted)]">
              {hoveredPoint.label || `#${(hoverIdx ?? 0) + 1}`}
            </span>
            <span className="font-semibold tabular-nums text-[var(--text-primary)]">
              {hoveredPoint.value === null
                ? (nullLabel || 'No run')
                : formatReportValue(hoveredPoint.value, format ?? 'number', precision)}
            </span>
          </div>,
          (svgRef.current?.closest('dialog') as HTMLElement | null) ?? document.body
        )}
    </>
  );
};

export const ReportDataTable: React.FC<ReportDataTableProps> = ({
  config,
  result,
  sqlText,
  compactMargin = false,
  rowKey,
  onRowClick,
  isRowActive,
  onClickIssueRef,
}) => {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<string | null>(config.sortBy ?? null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(config.sortDir ?? 'desc');
  const [page, setPage] = useState(0);
  const [showSql, setShowSql] = useState(false);

  // Reset interactive table controls when the report block config changes (e.g. switching reports or live preview edits)
  useEffect(() => {
    setSearch('');
    setSortBy(config.sortBy ?? null);
    setSortDir(config.sortDir ?? 'desc');
    setPage(0);
  }, [config.query, config.sortBy, config.sortDir, config.groupBy]);

  const columns: ReportTableColumnConfig[] = useMemo(() => {
    if (config.columns && config.columns.length > 0) {
      return config.columns.map((c) =>
        typeof c === 'string' ? { key: c, label: c } : { ...c, label: c.label ?? c.key }
      );
    }
    return (result?.columns ?? [])
      .filter((col) => col !== config.groupBy)
      .map((col) => ({ key: col, label: col }));
  }, [config.columns, config.groupBy, result?.columns]);

  // Detect numeric columns so numbers automatically right-align with tabular-nums
  const numericCols = useMemo(() => {
    const set = new Set<string>();
    const rows = result?.rows ?? [];
    for (const col of columns) {
      if (col.type === 'sparkline' || col.type === 'badge') continue;
      if (col.format) {
        set.add(col.key);
        continue;
      }
      let sawNumeric = false;
      let sawText = false;
      for (let i = 0; i < Math.min(rows.length, 30); i++) {
        const v = rows[i][col.key];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v === 'number') sawNumeric = true;
        else {
          sawText = true;
          break;
        }
      }
      if (sawNumeric && !sawText) set.add(col.key);
    }
    return set;
  }, [columns, result?.rows]);

  // All-or-nothing implicit badging: only auto-badge a status-like column (when `type` is omitted)
  // if EVERY non-empty value resolves to a known status tone. Explicit `type: text` never auto-badges.
  const autoBadgeCols = useMemo(() => {
    const set = new Set<string>();
    const rows = result?.rows ?? [];
    for (const col of columns) {
      if (col.type !== undefined) continue;
      if (col.subtextColumn || col.tagColumn) continue;
      if (!col.toneColumn && !STATUS_LIKE_COLUMN_RE.test(col.key)) continue;
      let sawValue = false;
      let allMatched = true;
      for (const row of rows) {
        const v = row[col.key];
        if (v === null || v === undefined || v === '') continue;
        sawValue = true;
        const explicitTone = col.toneColumn ? row[col.toneColumn] : undefined;
        if (!resolveSemanticTone(v, explicitTone)) {
          allMatched = false;
          break;
        }
      }
      if (sawValue && allMatched) set.add(col.key);
    }
    return set;
  }, [columns, result?.rows]);

  const filteredRows = useMemo(() => {
    const rows = result?.rows ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      if (
        config.groupBy &&
        String(row[config.groupBy] ?? '')
          .toLowerCase()
          .includes(q)
      ) {
        return true;
      }
      return columns.some((col) => {
        if (String(row[col.key] ?? '').toLowerCase().includes(q)) return true;
        if (
          col.subtextColumn &&
          String(row[col.subtextColumn] ?? '').toLowerCase().includes(q)
        ) {
          return true;
        }
        if (
          col.tagColumn &&
          String(row[col.tagColumn] ?? '').toLowerCase().includes(q)
        ) {
          return true;
        }
        return false;
      });
    });
  }, [result?.rows, search, columns, config.groupBy]);

  const filteredSorted = useMemo(() => {
    if (!sortBy) return filteredRows;
    const dir: 1 | -1 = sortDir === 'asc' ? 1 : -1;

    // When groupBy is active, keep groups intact and sort rows *within* each group
    if (config.groupBy) {
      const groupMap = new Map<string, Record<string, unknown>[]>();
      for (const row of filteredRows) {
        const rawGroup = row[config.groupBy];
        const label =
          rawGroup === null || rawGroup === undefined || rawGroup === ''
            ? 'Other'
            : String(rawGroup);
        const list = groupMap.get(label) ?? [];
        list.push(row);
        groupMap.set(label, list);
      }
      const out: Record<string, unknown>[] = [];
      for (const list of groupMap.values()) {
        list.sort((a, b) => compareCellValues(a[sortBy], b[sortBy], dir));
        out.push(...list);
      }
      return out;
    }

    return [...filteredRows].sort((a, b) => compareCellValues(a[sortBy], b[sortBy], dir));
  }, [filteredRows, config.groupBy, sortBy, sortDir]);

  const isGrouped = Boolean(config.groupBy);
  const pageSize = isGrouped ? 200 : (config.pageSize ?? 25);
  const totalPages = Math.max(1, Math.ceil(filteredSorted.length / pageSize));
  const clampedPage = Math.min(page, totalPages - 1);
  const pageRows = filteredSorted.slice(clampedPage * pageSize, (clampedPage + 1) * pageSize);

  const groupedSections = useMemo(() => {
    if (!config.groupBy) return null;
    const map = new Map<string, Record<string, unknown>[]>();
    for (const row of pageRows) {
      const rawGroup = row[config.groupBy];
      const label =
        rawGroup === null || rawGroup === undefined || rawGroup === ''
          ? 'Other'
          : String(rawGroup);
      const list = map.get(label) ?? [];
      list.push(row);
      map.set(label, list);
    }
    return Array.from(map.entries());
  }, [pageRows, config.groupBy]);

  const toggleSort = (key: string) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir('desc');
    }
    setPage(0);
  };

  const renderCell = (row: Record<string, unknown>, col: ReportTableColumnConfig) => {
    const val = row[col.key];
    const subtext = col.subtextColumn ? row[col.subtextColumn] : undefined;
    const tag = col.tagColumn ? row[col.tagColumn] : undefined;
    const explicitTone = col.toneColumn ? row[col.toneColumn] : undefined;
    const safeLink = col.linkColumn ? parseSafeHttpsUrl(row[col.linkColumn]) : null;

    if (col.type === 'sparkline') {
      const labelsRaw = col.sparklineLabelsColumn ? row[col.sparklineLabelsColumn] : undefined;
      const series = parseSparklineSeries(val, labelsRaw);
      const tone = resolveSemanticTone(explicitTone ?? row.status, explicitTone);
      return (
        <InlineCellSparkline
          series={series}
          tone={tone}
          format={col.format}
          precision={col.precision}
          nullLabel={col.nullLabel}
        />
      );
    }

    if (col.type === 'badge') {
      if (val === null || val === undefined || val === '') {
        return <span className="text-[var(--text-faint)]">—</span>;
      }
      const tone = resolveSemanticTone(val, explicitTone) ?? 'neutral';
      const pill = (
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11.5px] font-medium whitespace-nowrap ${TONE_PILL_CLASS[tone]}`}
        >
          {String(val)}
        </span>
      );
      if (subtext !== null && subtext !== undefined && String(subtext).trim() !== '') {
        return (
          <div
            className={`flex flex-col leading-snug gap-0.5 ${
              col.align === 'right'
                ? 'items-end'
                : col.align === 'center'
                  ? 'items-center'
                  : 'items-start'
            }`}
          >
            {pill}
            <span className="text-[11px] text-[var(--text-muted)] font-normal whitespace-nowrap">
              {String(subtext)}
            </span>
          </div>
        );
      }
      return pill;
    }

    const renderPrimary = () => {
      if (val === null || val === undefined || val === '') {
        return <span className="text-[var(--text-faint)]">—</span>;
      }
      if (col.format) {
        return formatReportValue(val, col.format, col.precision);
      }
      if (typeof val === 'string') {
        const autoTone = autoBadgeCols.has(col.key)
          ? resolveSemanticTone(val, explicitTone)
          : null;
        if (autoTone) {
          return (
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${TONE_PILL_CLASS[autoTone]}`}
            >
              {val}
            </span>
          );
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
          return (
            <span className="whitespace-nowrap tabular-nums text-[var(--text-secondary)]">
              {val.trim()}
            </span>
          );
        }
        const issueMatch = val.match(/^#(\d+)$/);
        if (issueMatch && onClickIssueRef) {
          const num = Number(issueMatch[1]);
          return (
            <button
              type="button"
              onClick={() => onClickIssueRef(num)}
              className="whitespace-nowrap font-mono-tabular text-[12px] text-[var(--accent-fg)] bg-[var(--accent-soft)] px-1.5 py-0.5 rounded hover:underline cursor-pointer"
            >
              #{num}
            </button>
          );
        }
        return val;
      }
      if (typeof val === 'number') {
        return formatReportValue(val, 'number', col.precision);
      }
      return String(val);
    };

    const baseText = (
      <span className={col.bold ? 'font-semibold text-[var(--text-primary)]' : undefined}>
        {renderPrimary()}
      </span>
    );

    const primaryNode = safeLink ? (
      <a
        href={safeLink.href}
        target="_blank"
        rel="noopener noreferrer"
        title={safeLink.isGitHub ? safeLink.href : `External link (${safeLink.hostname})`}
        onClick={(e) => {
          if (!safeLink.isGitHub) {
            const ok = window.confirm(
              `Open external link on ${safeLink.hostname}?\n\n${safeLink.href}`
            );
            if (!ok) e.preventDefault();
          }
        }}
        className="inline-flex items-center gap-1 hover:text-[var(--accent-fg)] hover:underline"
      >
        {baseText}
        {!safeLink.isGitHub && (
          <ExternalLink className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
        )}
      </a>
    ) : (
      baseText
    );

    if (tag !== null && tag !== undefined && String(tag).trim() !== '') {
      return (
        <div className="flex items-center gap-1.5 flex-wrap">
          {primaryNode}
          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-medium bg-[var(--bg-hover)] text-[var(--text-muted)]">
            {String(tag)}
          </span>
        </div>
      );
    }

    if (subtext !== null && subtext !== undefined && String(subtext).trim() !== '') {
      return (
        <div className="flex flex-col leading-snug">
          <span>{primaryNode}</span>
          <span className="text-[11px] text-[var(--text-muted)] font-normal">
            {String(subtext)}
          </span>
        </div>
      );
    }

    return primaryNode;
  };

  const isFramed = config.framed === true;

  const renderDataRow = (row: Record<string, unknown>, rIdx: number) => {
    const stableKey =
      rowKey && row[rowKey] !== undefined && row[rowKey] !== null
        ? `${String(row[rowKey])}::${rIdx}`
        : String(rIdx);
    const active = isRowActive ? isRowActive(row) : false;
    return (
      <tr
        key={stableKey}
        tabIndex={onRowClick ? 0 : undefined}
        onKeyDown={
          onRowClick
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onRowClick(row, e.currentTarget);
                }
              }
            : undefined
        }
        onClick={
          onRowClick
            ? (e) => {
                // Don't hijack clicks on links or issue ref buttons inside the row
                if ((e.target as HTMLElement | null)?.closest('a, button')) return;
                e.stopPropagation();
                onRowClick(row, e.currentTarget);
              }
            : undefined
        }
        className={`border-b border-[var(--border-subtle)] last:border-b-0 transition-colors ${
          onRowClick ? 'cursor-pointer' : ''
        } ${active ? 'bg-[var(--bg-selected-row)]' : 'hover:bg-[var(--bg-hover)]/60'}`}
      >
      {columns.map((col, colIdx) => {
        const isNumeric = col.align === 'right' || (!col.align && numericCols.has(col.key));
        const edgePad = !isFramed
          ? colIdx === 0
            ? 'pl-0 pr-3'
            : colIdx === columns.length - 1
              ? 'pl-3 pr-0'
              : 'px-3'
          : 'px-3';
        return (
          <td
            key={col.key}
            style={col.width ? { width: col.width, minWidth: col.width } : undefined}
            className={`${edgePad} py-2.5 align-middle text-[var(--text-primary)] ${
              col.nowrap ? 'whitespace-nowrap' : ''
            } ${
              isNumeric
                ? 'text-right tabular-nums'
                : col.align === 'center'
                  ? 'text-center'
                  : 'text-left'
            }`}
          >
            {renderCell(row, col)}
          </td>
        );
      })}
    </tr>
    );
  };

  const showHeader = Boolean(
    config.title || config.subtitle || config.rightLabel || config.search !== false || sqlText
  );

  const containerClass = isFramed
    ? `${compactMargin ? 'my-0' : 'my-5'} rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden group`
    : `${compactMargin ? 'my-0' : 'my-6'} group`;

  return (
    <div className={containerClass}>
      {showHeader && (
        <div
          className={`flex items-center justify-between gap-3 flex-wrap ${
            isFramed
              ? 'px-4 py-2.5 border-b border-[var(--border-subtle)]'
              : 'pb-2.5'
          }`}
        >
          <div className="flex items-baseline gap-2.5 min-w-0 flex-wrap">
            {config.title && (
              <h4 className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                {config.title}
              </h4>
            )}
            {config.subtitle ? (
              <span className="text-[12.5px] text-[var(--text-muted)] truncate">
                {config.subtitle}
              </span>
            ) : (
              <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                {filteredSorted.length.toLocaleString()}{' '}
                {filteredSorted.length === 1 ? 'row' : 'rows'}
                {result?.truncated ? ' (capped)' : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {config.rightLabel && (
              <span className="text-[12px] text-[var(--text-muted)]">{config.rightLabel}</span>
            )}

            {config.search !== false && (
              <div className="relative w-48 max-w-full">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                  placeholder="Filter rows…"
                  aria-label="Filter table rows"
                  className="w-full pl-7 pr-2.5 py-1 text-[12px] rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}

            {sqlText && (
              <button
                type="button"
                onClick={() => setShowSql((v) => !v)}
                title={
                  result
                    ? `Inspect SQL · ${config.query} (${result.rows.length} rows · ${result.durationMs}ms)`
                    : `Inspect SQL · ${config.query}`
                }
                aria-label={`Inspect SQL for ${config.query}`}
                className={`p-1 rounded transition-opacity cursor-pointer shrink-0 ${
                  showSql
                    ? 'opacity-100 bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'opacity-35 group-hover:opacity-100 focus:opacity-100 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {showSql && sqlText && (
        <div
          className={
            isFramed
              ? 'border-b border-[var(--border-subtle)] bg-[var(--code-bg)] px-4 py-2.5 space-y-1'
              : 'mb-3 rounded-md border border-[var(--border-subtle)] bg-[var(--code-bg)] px-3.5 py-2.5 space-y-1'
          }
        >
          <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)]">
            <span className="font-medium text-[var(--text-secondary)]">SQL · {config.query}</span>
            {result && (
              <span>
                {result.error
                  ? 'error'
                  : `${result.rows.length.toLocaleString()} ${result.rows.length === 1 ? 'row' : 'rows'}${result.truncated ? '+' : ''} · ${result.durationMs}ms`}
              </span>
            )}
          </div>
          <pre className="m-0 text-[11.5px] font-mono-tabular text-[var(--text-secondary)] overflow-x-auto whitespace-pre-wrap">
            {sqlText}
          </pre>
        </div>
      )}

      {!result ? (
        <div className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
          Waiting for query <code className="font-mono-tabular">{config.query}</code>…
        </div>
      ) : result.error ? (
        <div className="p-3 rounded-md text-[12px] text-[var(--danger)] bg-[var(--danger-soft)]">
          Query <code className="font-mono-tabular">{config.query}</code> failed: {result.error}
        </div>
      ) : pageRows.length === 0 ? (
        <div className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
          No matching rows.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr
                className={
                  isFramed
                    ? 'border-b border-[var(--border-subtle)] bg-[var(--bg-group)]'
                    : 'border-b border-[var(--border-default)]'
                }
              >
                {columns.map((col, colIdx) => {
                  const isNumeric = col.align === 'right' || (!col.align && numericCols.has(col.key));
                  const isSorted = sortBy === col.key;
                  const sortable = col.type !== 'sparkline';
                  const edgePad = !isFramed
                    ? colIdx === 0
                      ? 'pl-0 pr-3'
                      : colIdx === columns.length - 1
                        ? 'pl-3 pr-0'
                        : 'px-3'
                    : 'px-3';
                  return (
                    <th
                      key={col.key}
                      style={col.width ? { width: col.width, minWidth: col.width } : undefined}
                      className={`group/th ${edgePad} py-2 font-medium text-[12px] text-[var(--text-muted)] whitespace-nowrap select-none ${
                        isNumeric ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'
                      }`}
                    >
                      {sortable ? (
                        <button
                          type="button"
                          onClick={() => toggleSort(col.key)}
                          className={`inline-flex items-center gap-1 hover:text-[var(--text-primary)] transition-colors cursor-pointer ${
                            isNumeric ? 'flex-row-reverse' : ''
                          }`}
                        >
                          <span>{col.label || col.key}</span>
                          {isSorted ? (
                            sortDir === 'asc' ? (
                              <ArrowUp className="w-3 h-3 text-[var(--accent-fg)]" />
                            ) : (
                              <ArrowDown className="w-3 h-3 text-[var(--accent-fg)]" />
                            )
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-0 group-hover/th:opacity-45 transition-opacity" />
                          )}
                        </button>
                      ) : (
                        <span>{col.label || col.key}</span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {groupedSections
                ? groupedSections.map(([groupLabel, groupRows]) => (
                    <React.Fragment key={groupLabel}>
                      <tr
                        className={
                          isFramed
                            ? 'border-b border-[var(--border-subtle)] bg-[var(--bg-group)]/65'
                            : 'border-b border-[var(--border-subtle)]'
                        }
                      >
                        <td
                          colSpan={columns.length}
                          className={
                            isFramed
                              ? 'px-3.5 py-2 text-[12px] font-semibold text-[var(--text-primary)]'
                              : 'pt-4 pb-2 px-0 text-[12px] font-semibold text-[var(--text-primary)]'
                          }
                        >
                          {groupLabel}
                        </td>
                      </tr>
                      {groupRows.map((row, rIdx) => renderDataRow(row, rIdx))}
                    </React.Fragment>
                  ))
                : pageRows.map((row, rIdx) => renderDataRow(row, rIdx))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div
          className={`flex items-center justify-between py-2 border-t border-[var(--border-subtle)] text-[11.5px] text-[var(--text-muted)] ${
            isFramed ? 'px-4' : 'px-0 mt-1'
          }`}
        >
          <span className="tabular-nums">
            Page {clampedPage + 1} of {totalPages}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={clampedPage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              aria-label="Previous page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={clampedPage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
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
