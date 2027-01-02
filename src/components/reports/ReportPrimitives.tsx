import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Filter,
  GitCompare,
  Info,
  Layers,
  LineChart,
  Link2,
  Minus,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Table2,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { renderMarkdownToHtml } from '../../utils/markdown';
import { safeSetHTML } from '../../utils/sanitize';
import {
  computeBarSlotGeometry,
  normalizeSparklinePoints,
} from '../../services/reports/chartHelpers';
import {
  evaluateTemplateString,
  parseTemplate,
  type ExprEvalContext,
} from '../../services/reports/expr';
import type { ReportValueFormat } from '../../services/reports/parser';
import type { ReportIconName, SemanticTone } from '../../services/reports/schema';
import { formatReportValue } from '../../services/reports/sqlEngine';

const REPORT_ICON_MAP: Record<ReportIconName, LucideIcon> = {
  'chart-line': LineChart,
  'bar-chart': BarChart3,
  'trending-up': TrendingUp,
  'trending-down': TrendingDown,
  activity: Activity,
  'git-compare': GitCompare,
  layers: Layers,
  sparkles: Sparkles,
  table: Table2,
  eye: Eye,
  'external-link': ExternalLink,
  'arrow-up-right': ArrowUpRight,
  'chevron-right': ChevronRight,
  'chevron-down': ChevronDown,
  filter: Filter,
  sliders: SlidersHorizontal,
  search: Search,
  refresh: RefreshCw,
  'rotate-ccw': RotateCcw,
  copy: Copy,
  download: Download,
  plus: Plus,
  minus: Minus,
  check: Check,
  x: X,
  info: Info,
  'alert-triangle': AlertTriangle,
  'alert-circle': AlertCircle,
  'check-circle': CheckCircle2,
  'x-circle': XCircle,
  clock: Clock,
  calendar: Calendar,
  code: Code2,
  link: Link2,
  star: Star,
  pin: Pin,
};

export const ReportIcon: React.FC<{
  name: ReportIconName | string;
  className?: string;
}> = ({ name, className = 'w-3.5 h-3.5 shrink-0' }) => {
  const Icon = REPORT_ICON_MAP[name as ReportIconName];
  if (!Icon) return null;
  return <Icon className={className} aria-hidden="true" />;
};

/**
 * Lightweight, dialog-aware tooltip rendered into the nearest `<dialog>` or `document.body`
 * so button tooltips never clip inside modals, drawers, or overflow-hidden cards.
 */
export const ReportTooltip: React.FC<{
  text?: string | null;
  children: React.ReactNode;
}> = ({ text, children }) => {
  const tooltipId = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const [coords, setCoords] = useState<{ left: number; top: number; flipBelow: boolean } | null>(
    null
  );

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const hideNow = () => {
    clearTimer();
    setCoords(null);
  };

  const syncVisibility = () => {
    if (hoveredRef.current || focusedRef.current) {
      clearTimer();
      timerRef.current = setTimeout(() => {
        if (!hoveredRef.current && !focusedRef.current) return;
        const el = wrapRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;
        const flipBelow = rect.top < 42;
        setCoords({
          left: Math.max(80, Math.min(window.innerWidth - 80, rect.left + rect.width / 2)),
          top: flipBelow ? rect.bottom + 6 : rect.top - 6,
          flipBelow,
        });
      }, 90);
    } else {
      hideNow();
    }
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  if (!text) return <>{children}</>;

  const portalTarget =
    typeof document !== 'undefined'
      ? ((wrapRef.current?.closest('dialog') as HTMLElement | null) ?? document.body)
      : null;

  return (
    <span
      ref={wrapRef}
      className="inline-flex"
      aria-describedby={coords ? tooltipId : undefined}
      onMouseEnter={() => {
        hoveredRef.current = true;
        syncVisibility();
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        syncVisibility();
      }}
      onFocus={() => {
        focusedRef.current = true;
        syncVisibility();
      }}
      onBlur={() => {
        focusedRef.current = false;
        syncVisibility();
      }}
      onMouseDown={() => {
        hoveredRef.current = false;
        focusedRef.current = false;
        hideNow();
      }}
    >
      {children}
      {coords &&
        portalTarget &&
        createPortal(
          <span
            id={tooltipId}
            role="tooltip"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              transform: coords.flipBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
              pointerEvents: 'none',
            }}
            className="z-[200] px-2 py-1 rounded-[6px] text-[11px] font-medium leading-tight whitespace-nowrap bg-[var(--tooltip-bg)] text-[var(--tooltip-fg)] border border-[var(--tooltip-border)] shadow-md"
          >
            {text}
          </span>,
          portalTarget
        )}
    </span>
  );
};

export function parseSafeReportHref(
  raw: unknown
): { href: string; hostname: string; isGitHub: boolean } | null {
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

export function normalizeSemanticTone(raw?: string | null): SemanticTone {
  const t = (raw ?? '').trim().toLowerCase();
  if (t === 'success' || t === 'green' || t === 'ok' || t === 'pass' || t === 'steady') return 'success';
  if (t === 'danger' || t === 'red' || t === 'error' || t === 'fail' || t === 'moved') return 'danger';
  if (t === 'warning' || t === 'amber' || t === 'yellow' || t === 'warn' || t === 'flaky') return 'warning';
  if (t === 'info' || t === 'blue' || t === 'accent') return 'info';
  if (t === 'muted' || t === 'neutral' || t === 'gray') return 'muted';
  return 'default';
}

export const TONE_BADGE_CLASS: Record<SemanticTone, string> = {
  success: 'text-[var(--success-fg)] bg-[var(--success-soft)]',
  danger: 'text-[var(--danger-fg)] bg-[var(--danger-soft)]',
  warning: 'text-[var(--warning-fg)] bg-[var(--warning-soft)]',
  info: 'text-[var(--accent-fg)] bg-[var(--accent-soft)]',
  muted: 'text-[var(--text-secondary)] bg-[var(--bg-hover)]',
  default: 'text-[var(--text-primary)] bg-[var(--bg-hover)]',
};

export const TONE_TEXT_CLASS: Record<SemanticTone, string> = {
  success: 'text-[var(--success-fg)]',
  danger: 'text-[var(--danger-fg)]',
  warning: 'text-[var(--warning-fg)]',
  info: 'text-[var(--accent-fg)]',
  muted: 'text-[var(--text-muted)]',
  default: 'text-[var(--text-primary)]',
};

export const TONE_BAR_COLOR: Record<SemanticTone, string> = {
  success: 'var(--success)',
  danger: 'var(--danger)',
  warning: 'var(--warning)',
  info: 'var(--accent)',
  muted: 'var(--text-muted)',
  default: 'var(--accent)',
};

export const ReportBadge: React.FC<{
  value: string;
  tone?: string | null;
}> = ({ value, tone }) => {
  const resolved = normalizeSemanticTone(tone);
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium leading-tight whitespace-nowrap ${TONE_BADGE_CLASS[resolved]}`}
    >
      {value}
    </span>
  );
};

export const ReportProgressBar: React.FC<{
  value: number | null;
  max?: number;
  format?: ReportValueFormat;
  tone?: string | null;
  label?: string;
  width?: number | string;
}> = ({ value, max = 1, format = 'percent', tone, label, width }) => {
  const resolvedTone = normalizeSemanticTone(tone);
  const safeVal = value !== null && Number.isFinite(value) ? value : null;
  const pct = safeVal !== null && max > 0 ? Math.max(0, Math.min(100, (safeVal / max) * 100)) : 0;
  const formatted = safeVal !== null ? formatReportValue(safeVal, format) : '—';

  return (
    <div
      style={width ? { width: typeof width === 'number' ? `${width}px` : width } : undefined}
      className="flex flex-col gap-1 min-w-[72px]"
    >
      <div className="flex items-baseline justify-between gap-2 text-[11.5px] leading-none">
        {label ? (
          <span className="text-[var(--text-secondary)] truncate">{label}</span>
        ) : (
          <span />
        )}
        <span className="font-medium tabular-nums text-[var(--text-primary)] shrink-0">
          {formatted}
        </span>
      </div>
      <div className="h-[5px] w-full rounded-full bg-[var(--border-subtle)] overflow-hidden">
        <div
          className="h-full rounded-full transition-[width] duration-200"
          style={{
            width: `${pct}%`,
            backgroundColor: TONE_BAR_COLOR[resolvedTone],
          }}
        />
      </div>
    </div>
  );
};

/**
 * Shared frameless interactive line or bar sparkline with per-point/bar semantic tones,
 * roving-tabindex keyboard navigation, and a dialog-aware tooltip portal so hover/focus
 * tooltips render cleanly both inline and inside `<dialog>` overlays.
 */
export const ReportInlineSparkline: React.FC<{
  values: unknown[];
  type?: 'line' | 'bar';
  format?: ReportValueFormat;
  tone?: string | null;
  width?: number;
  height?: number;
  maxBarWidth?: number;
  slots?: number;
  valueField?: string;
  labelField?: string;
  toneField?: string;
  nullLabel?: string;
  onClickPoint?: (item: Record<string, unknown>, anchorEl: HTMLElement | null) => void;
}> = ({
  values,
  type = 'line',
  format,
  tone,
  width,
  height,
  maxBarWidth,
  slots,
  valueField = 'value',
  labelField = 'label',
  toneField = 'tone',
  nullLabel = 'No run',
  onClickPoint,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const itemRefs = useRef<(SVGRectElement | null)[]>([]);
  const pointerDownRef = useRef(false);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);
  const [rovingIdx, setRovingIdx] = useState(0);
  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number; below: boolean } | null>(
    null
  );

  const isBar = type === 'bar';
  const svgWidth = width ?? (isBar ? 120 : 104);
  const svgHeight = height ?? (isBar ? 30 : 22);
  const baseTone = normalizeSemanticTone(tone);
  const baseColor = TONE_BAR_COLOR[baseTone];
  const interactive = Boolean(onClickPoint);

  const { points } = useMemo(
    () => normalizeSparklinePoints(values, { valueField, labelField, toneField }),
    [values, valueField, labelField, toneField]
  );

  const valid = points.map((p) => p.value).filter((v): v is number => v !== null);
  const hasPerPointTone = points.some((p) => p.tone !== null);
  if (points.length === 0 || (valid.length === 0 && !hasPerPointTone)) {
    return <span className="text-[11px] text-[var(--text-faint)]">—</span>;
  }

  const safeRovingIdx = Math.max(0, Math.min(points.length - 1, rovingIdx));
  const fmtVal = (v: number | null) =>
    v === null ? nullLabel : formatReportValue(v, format ?? 'number');

  // Shared coordinate geometry for both `line` and `bar`
  const padX = isBar ? 1 : 3;
  const padY = isBar ? 2 : 3;
  const plotW = Math.max(4, svgWidth - padX * 2);
  const plotH = Math.max(6, svgHeight - padY * 2);

  // Line geometry
  const lineMin = valid.length > 0 ? Math.min(...valid) : 0;
  const lineMax = valid.length > 0 ? Math.max(...valid) : 1;
  const lineSpan = lineMax - lineMin || 1;
  const stepX = points.length > 1 ? plotW / (points.length - 1) : 0;

  // Bar geometry (anchored at zero; all-zero / all-null series sits on the bottom baseline)
  const barMin = valid.length > 0 ? Math.min(0, ...valid) : 0;
  const barMax = valid.length > 0 ? Math.max(0, ...valid) : 0;
  const barSpan = barMax - barMin || 1;
  const baselineY = barMax === barMin ? svgHeight - padY : padY + (barMax / barSpan) * plotH;
  const barGeom = computeBarSlotGeometry({
    pointCount: points.length,
    svgWidth,
    padX,
    maxBarWidth,
    slots,
  });
  const { slotW, barW, barRx, originX, totalUsedW } = barGeom;

  const coords = points.map((pt, i) => {
    const resolvedTone = pt.tone ? normalizeSemanticTone(pt.tone) : baseTone;
    const color = TONE_BAR_COLOR[resolvedTone];
    if (isBar) {
      const slotX = originX + i * slotW;
      const x = slotX + (slotW - barW) / 2;
      const cx = x + barW / 2;
      let y: number | null = null;
      let barH = 0;
      if (pt.value !== null) {
        const rawH = (Math.abs(pt.value) / barSpan) * plotH;
        barH = pt.value === 0 ? 2 : Math.max(3, rawH);
        y =
          pt.value >= 0
            ? Math.max(padY, baselineY - barH)
            : Math.min(svgHeight - padY - barH, baselineY);
      }
      return { ...pt, x, slotX, hitW: slotW, cx, y, barH, color, resolvedTone };
    }
    const cx = points.length > 1 ? padX + i * stepX : svgWidth / 2;
    const slotLeft = points.length <= 1 ? 0 : i === 0 ? 0 : cx - stepX / 2;
    const slotRight = points.length <= 1 ? svgWidth : i === points.length - 1 ? svgWidth : cx + stepX / 2;
    const y =
      pt.value === null
        ? null
        : padY + (1 - (pt.value - lineMin) / lineSpan) * plotH;
    return {
      ...pt,
      x: cx,
      slotX: slotLeft,
      hitW: Math.max(1, slotRight - slotLeft),
      cx,
      y,
      barH: 0,
      color,
      resolvedTone,
    };
  });

  const segments: string[] = [];
  const singletonDots: { x: number; y: number; color: string }[] = [];
  if (!isBar) {
    let current = '';
    let currentPoints: { x: number; y: number; color: string }[] = [];
    const flushSegment = () => {
      if (currentPoints.length === 1) {
        singletonDots.push(currentPoints[0]);
      } else if (current) {
        segments.push(current);
      }
      current = '';
      currentPoints = [];
    };
    for (const c of coords) {
      if (c.y === null) {
        flushSegment();
        continue;
      }
      currentPoints.push({ x: c.cx, y: c.y, color: c.color });
      current += current
        ? ` L ${c.cx.toFixed(1)} ${c.y.toFixed(1)}`
        : `M ${c.cx.toFixed(1)} ${c.y.toFixed(1)}`;
    }
    flushSegment();
  }

  const updateTooltip = (idx: number) => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width === 0) return;
    const pt = coords[idx];
    if (!pt) return;
    const scaleX = svgWidth > 0 ? rect.width / svgWidth : 1;
    const below = rect.top < 44;
    setActiveIdx(idx);
    setTooltipPos({
      left: Math.max(64, Math.min(window.innerWidth - 64, rect.left + pt.cx * scaleX)),
      top: below ? rect.bottom + 6 : rect.top - 6,
      below,
    });
  };

  const hideTooltip = () => {
    setActiveIdx(null);
    setFocusedIdx(null);
    setTooltipPos(null);
  };

  const triggerClick = (idx: number, anchorEl: HTMLElement | null) => {
    if (!onClickPoint) return;
    const pt = coords[idx];
    if (!pt) return;
    onClickPoint(pt.rawItem, anchorEl);
  };

  const moveFocusTo = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(points.length - 1, nextIdx));
    setRovingIdx(clamped);
    const el = itemRefs.current[clamped];
    if (el) {
      pointerDownRef.current = false;
      el.focus();
    }
  };

  const hovered = activeIdx !== null ? coords[activeIdx] : null;
  const portalTarget =
    (svgRef.current?.closest('dialog') as HTMLElement | null) ??
    (typeof document !== 'undefined' ? document.body : null);

  return (
    <span
      className="inline-flex items-center shrink-0"
      data-no-row-toggle={interactive ? 'true' : undefined}
    >
      <svg
        ref={svgRef}
        width={svgWidth}
        height={svgHeight}
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        role={interactive ? 'group' : 'img'}
        aria-label={`${isBar ? 'Bar' : 'Line'} sparkline with ${points.length} ${points.length === 1 ? 'point' : 'points'}`}
        className={`overflow-visible ${interactive ? 'cursor-pointer' : 'cursor-crosshair'}`}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * svgWidth;
          if (isBar) {
            if (relX < originX || relX > originX + totalUsedW) {
              if (focusedIdx === null) hideTooltip();
              return;
            }
            const idx = Math.max(
              0,
              Math.min(points.length - 1, Math.floor((relX - originX) / Math.max(0.001, slotW)))
            );
            updateTooltip(idx);
          } else {
            const idx =
              points.length <= 1
                ? 0
                : Math.max(0, Math.min(points.length - 1, Math.round((relX - padX) / Math.max(0.001, stepX))));
            updateTooltip(idx);
          }
        }}
        onMouseLeave={() => {
          if (focusedIdx === null) hideTooltip();
          else updateTooltip(focusedIdx);
        }}
      >
        {isBar ? (
          <>
            <line
              x1={padX}
              x2={svgWidth - padX}
              y1={baselineY}
              y2={baselineY}
              stroke="var(--border-subtle)"
              strokeWidth={1}
            />
            {coords.map((c, idx) => {
              const isHighlighted = activeIdx === idx || focusedIdx === idx;
              // Keep full opacity (1) at rest for WCAG 1.4.11 >= 3:1 contrast in Light mode; dim non-hovered siblings on hover
              const barOpacity = activeIdx === null || isHighlighted ? 1 : 0.45;
              const isFocused = focusedIdx === idx;
              return (
                <g key={idx}>
                  {c.y !== null ? (
                    <rect
                      x={c.x}
                      y={c.y}
                      width={barW}
                      height={c.barH}
                      rx={barRx}
                      fill={c.color}
                      opacity={barOpacity}
                      stroke={isFocused ? 'var(--text-primary)' : undefined}
                      strokeWidth={isFocused ? 1.25 : undefined}
                      className="transition-opacity duration-100 motion-reduce:transition-none"
                    />
                  ) : (
                    <>
                      {/* Preserve explicit datum tone on missing-value runs so aborted failures stay visible */}
                      <rect
                        x={c.x}
                        y={baselineY - (c.tone ? 3.5 : 1.5)}
                        width={barW}
                        height={c.tone ? 3.5 : 1.5}
                        rx={c.tone ? barRx : 0.5}
                        fill={c.tone ? c.color : 'var(--border-default)'}
                        opacity={c.tone ? barOpacity : isHighlighted ? 1 : 0.7}
                        className="transition-opacity duration-100 motion-reduce:transition-none"
                      />
                      {isFocused && (
                        <rect
                          x={c.slotX + 0.5}
                          y={1}
                          width={Math.max(2, c.hitW - 1)}
                          height={svgHeight - 2}
                          rx={1.5}
                          fill="none"
                          stroke="var(--text-primary)"
                          strokeWidth={1.25}
                        />
                      )}
                    </>
                  )}
                </g>
              );
            })}
          </>
        ) : (
          <>
            {segments.map((d, idx) => (
              <path
                key={idx}
                d={d}
                fill="none"
                stroke={baseColor}
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
            {hasPerPointTone
              ? coords.map((c, idx) => {
                  const isHighlighted = activeIdx === idx || focusedIdx === idx;
                  if (c.y === null) {
                    if (!c.tone) return null;
                    return (
                      <circle
                        key={`pt-${idx}`}
                        cx={c.cx}
                        cy={svgHeight - padY - 1.5}
                        r={isHighlighted ? 2.8 : 2.1}
                        fill="var(--bg-canvas)"
                        stroke={c.color}
                        strokeWidth={1.5}
                      />
                    );
                  }
                  const isAccentPoint = c.tone !== null && c.resolvedTone !== baseTone;
                  return (
                    <circle
                      key={`pt-${idx}`}
                      cx={c.cx}
                      cy={c.y}
                      r={isHighlighted ? 3.2 : isAccentPoint ? 2.6 : 2}
                      fill={c.color}
                      stroke="var(--bg-canvas)"
                      strokeWidth={isHighlighted ? 1.4 : 0.9}
                    />
                  );
                })
              : singletonDots.map((dot, idx) => (
                  <circle
                    key={`dot-${idx}`}
                    cx={dot.x}
                    cy={dot.y}
                    r={2}
                    fill={dot.color}
                  />
                ))}
            {hovered && (hovered.y !== null || focusedIdx === activeIdx) && (
              <circle
                cx={hovered.cx}
                cy={hovered.y ?? svgHeight / 2}
                r={3.2}
                fill={
                  hovered.y === null
                    ? 'transparent'
                    : hasPerPointTone
                      ? hovered.color
                      : 'var(--bg-canvas)'
                }
                stroke={
                  hovered.y === null || hasPerPointTone ? 'var(--text-primary)' : hovered.color
                }
                strokeWidth={1.6}
                pointerEvents="none"
              />
            )}
          </>
        )}

        {/* Non-overlapping per-slot interactive hit targets with roving tabindex & direct click handlers */}
        {interactive &&
          coords.map((c, idx) => {
            const toneSuffix = c.tone ? ` (${c.resolvedTone})` : '';
            const ariaLabel = `${c.label}: ${fmtVal(c.value)}${toneSuffix}`;
            return (
              <rect
                key={`hit-${idx}`}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                x={c.slotX}
                y={0}
                width={c.hitW}
                height={svgHeight}
                fill="transparent"
                role="button"
                tabIndex={idx === safeRovingIdx ? 0 : -1}
                aria-label={ariaLabel}
                data-no-row-toggle="true"
                className="outline-none"
                onPointerDown={() => {
                  pointerDownRef.current = true;
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setRovingIdx(idx);
                  triggerClick(idx, e.currentTarget as unknown as HTMLElement);
                }}
                onFocus={() => {
                  setRovingIdx(idx);
                  // Pointer clicks shouldn't lock keyboard focus tooltip after mouseLeave
                  if (pointerDownRef.current) {
                    pointerDownRef.current = false;
                    return;
                  }
                  setFocusedIdx(idx);
                  updateTooltip(idx);
                }}
                onBlur={() => {
                  setFocusedIdx((cur) => (cur === idx ? null : cur));
                  setActiveIdx((cur) => (cur === idx ? null : cur));
                  setTooltipPos(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    e.stopPropagation();
                    moveFocusTo(idx + 1);
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    e.stopPropagation();
                    moveFocusTo(idx - 1);
                  } else if (e.key === 'Home') {
                    e.preventDefault();
                    e.stopPropagation();
                    moveFocusTo(0);
                  } else if (e.key === 'End') {
                    e.preventDefault();
                    e.stopPropagation();
                    moveFocusTo(points.length - 1);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    triggerClick(idx, e.currentTarget as unknown as HTMLElement);
                  } else if (e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    triggerClick(idx, e.currentTarget as unknown as HTMLElement);
                  }
                }}
              />
            );
          })}
      </svg>

      {hovered &&
        tooltipPos &&
        portalTarget &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              left: tooltipPos.left,
              top: tooltipPos.top,
              transform: tooltipPos.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            }}
            className="pointer-events-none z-[140] px-2 py-1 rounded-md border border-[var(--border-popover)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[11.5px] whitespace-nowrap flex items-center gap-1.5"
          >
            {(hovered.tone !== null || (hasPerPointTone && hovered.value !== null)) && (
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: hovered.color }}
                aria-hidden="true"
              />
            )}
            <span className="text-[var(--text-muted)]">{hovered.label}</span>
            <span className="font-semibold tabular-nums text-[var(--text-primary)]">
              {fmtVal(hovered.value)}
            </span>
          </div>,
          portalTarget
        )}
    </span>
  );
};

// ==================== SAFE POST-PARSE MARKDOWN INTERPOLATION ====================

/**
 * Replace `{{ ... }}` tokens outside inline code spans / fenced blocks with inert Unicode
 * sentinels BEFORE Markdown parsing, then substitute evaluated results strictly into DOM
 * Text nodes AFTER HTML sanitization. Untrusted data (e.g. issue titles containing `[link](evil)`)
 * can NEVER become Markdown links, images, HTML tags, or attributes.
 */
function extractMarkdownExpressions(rawMarkdown: string): {
  sentinelMarkdown: string;
  expressions: { sentinel: string; templateRaw: string }[];
} {
  if (!rawMarkdown.includes('{{')) {
    return { sentinelMarkdown: rawMarkdown, expressions: [] };
  }

  const expressions: { sentinel: string; templateRaw: string }[] = [];
  let out = '';
  let i = 0;
  const n = rawMarkdown.length;

  while (i < n) {
    // Skip inline code spans (`...`)
    if (rawMarkdown[i] === '`') {
      let ticks = 0;
      while (i + ticks < n && rawMarkdown[i + ticks] === '`') ticks += 1;
      const closeSeq = '`'.repeat(ticks);
      const endIdx = rawMarkdown.indexOf(closeSeq, i + ticks);
      if (endIdx >= 0) {
        out += rawMarkdown.slice(i, endIdx + ticks);
        i = endIdx + ticks;
        continue;
      }
    }

    if (rawMarkdown[i] === '{' && rawMarkdown[i + 1] === '{') {
      let j = i + 2;
      let inQuote: "'" | '"' | null = null;
      let closed = false;
      while (j < n) {
        const c = rawMarkdown[j];
        if (inQuote) {
          if (c === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          if (c === inQuote) inQuote = null;
          j += 1;
          continue;
        }
        if (c === "'" || c === '"') {
          inQuote = c;
          j += 1;
          continue;
        }
        if (c === '}' && rawMarkdown[j + 1] === '}') {
          const templateRaw = rawMarkdown.slice(i, j + 2);
          const sentinel = `\uE000CUBIC_EXPR_${expressions.length}\uE001`;
          expressions.push({ sentinel, templateRaw });
          out += sentinel;
          i = j + 2;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) continue;
    }

    out += rawMarkdown[i];
    i += 1;
  }

  return { sentinelMarkdown: out, expressions };
}

export const SafeInterpolatedMarkdown: React.FC<{
  markdown: string;
  interpolate: boolean;
  evalCtx: ExprEvalContext;
  repoFullName?: string;
  defaultBranch?: string;
  onClickIssueRef?: (issueNumber: number) => void;
  className?: string;
}> = React.memo(({ markdown, interpolate, evalCtx, repoFullName, defaultBranch, onClickIssueRef, className = '' }) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const prepared = useMemo(() => {
    const mdOpts = repoFullName || defaultBranch ? { repoFullName, defaultBranch } : undefined;
    if (!interpolate) {
      return {
        html: renderMarkdownToHtml(markdown, mdOpts),
        parsedExprs: [] as { sentinel: string; template: ReturnType<typeof parseTemplate>['template'] }[],
      };
    }
    const { sentinelMarkdown, expressions } = extractMarkdownExpressions(markdown);
    const html = renderMarkdownToHtml(sentinelMarkdown, mdOpts);
    const parsedExprs = expressions.map((e) => ({
      sentinel: e.sentinel,
      template: parseTemplate(e.templateRaw).template,
    }));
    return { html, parsedExprs };
  }, [markdown, interpolate, repoFullName, defaultBranch]);

  const resolvedValues = useMemo(() => {
    if (prepared.parsedExprs.length === 0) return null;
    const map = new Map<string, string>();
    for (const item of prepared.parsedExprs) {
      const text = item.template ? evaluateTemplateString(item.template, evalCtx) : '';
      map.set(item.sentinel, text);
    }
    return map;
  }, [prepared.parsedExprs, evalCtx]);

  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let active = true;
    void safeSetHTML(el, prepared.html).then(() => {
      if (!active) return;
      // Keep rendered task checkboxes read-only inside reports
      el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((cb) => {
        cb.disabled = true;
      });
      if (!resolvedValues || resolvedValues.size === 0) return;
      // Walk strictly Text nodes inside the sanitized DOM so interpolated data is always inert text
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = node.nodeValue ?? '';
        if (text.includes('\uE000CUBIC_EXPR_')) {
          node.nodeValue = text.replace(/\uE000CUBIC_EXPR_\d+\uE001/g, (token) =>
            resolvedValues.get(token) ?? ''
          );
        }
        node = walker.nextNode();
      }
    });
    return () => {
      active = false;
    };
  }, [prepared.html, resolvedValues]);

  return (
    <div
      ref={containerRef}
      onClick={(e) => {
        if (!onClickIssueRef) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        const target = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>(
          'a[data-issue-ref]'
        );
        if (target) {
          e.preventDefault();
          const num = Number(target.dataset.issueRef);
          if (num > 0) onClickIssueRef(num);
        }
      }}
      className={`cubic-prose ${className}`}
    />
  );
});

SafeInterpolatedMarkdown.displayName = 'SafeInterpolatedMarkdown';
