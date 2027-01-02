import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Code2 } from 'lucide-react';
import type { Markish } from '@observablehq/plot';
import { computeBarBandDomain } from '../../services/reports/chartHelpers';
import type { ReportChartConfig } from '../../services/reports/parser';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';

export interface ReportChartProps {
  config: ReportChartConfig;
  result?: SqlQueryResult;
  sqlText?: string;
  compactMargin?: boolean;
  onClickRow?: (row: Record<string, unknown>, anchorEl: HTMLElement | null) => void;
}

const SERIES_PALETTE = [
  '#5e6ad2',
  '#3fb950',
  '#eab308',
  '#e2833a',
  '#ec4899',
  '#06b6d4',
  '#a855f7',
  '#64748b',
];

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const DAY_MS = 86_400_000;
const MAX_DATE_GAP_DAYS = 730;
const MAX_DATE_GAP_TOTAL_POINTS = 25_000;

function maybeParseDate(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  const dateOnly = trimmed.match(ISO_DATE_ONLY_RE);
  if (dateOnly) {
    // Parse date-only ISO strings as UTC midnight so Observable Plot's UTC formatter shows `YYYY-MM-DD`
    const d = new Date(`${trimmed}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (ISO_DATETIME_RE.test(trimmed)) {
    const d = new Date(trimmed);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return val;
}

function toFiniteNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function resolveChartColor(raw: string | undefined, styles: CSSStyleDeclaration, fallback: string): string {
  if (!raw) return fallback;
  const lower = raw.trim().toLowerCase();
  const accent = styles.getPropertyValue('--accent').trim() || '#5e6ad2';
  const success = styles.getPropertyValue('--success').trim() || '#3fb950';
  const danger = styles.getPropertyValue('--danger').trim() || '#e5484d';
  const warning = styles.getPropertyValue('--warning-fg').trim() || '#d97706';
  switch (lower) {
    case 'green':
    case 'success':
      return success;
    case 'red':
    case 'danger':
      return danger;
    case 'amber':
    case 'yellow':
    case 'warning':
      return warning;
    case 'blue':
    case 'accent':
    case 'indigo':
      return accent;
    case 'orange':
      return '#e2833a';
    case 'pink':
      return '#ec4899';
    case 'cyan':
      return '#06b6d4';
    case 'purple':
      return '#a855f7';
    case 'gray':
    case 'grey':
    case 'neutral':
    case 'muted':
      return '#64748b';
    default:
      return raw.trim();
  }
}

/**
 * Prevent degenerate zero-span domains (`[1, 1]`) when all numeric values are identical
 * (e.g. a chart with a single day of data), which otherwise causes D3 to label ticks `1.000000`.
 */
function computeNumericDomain(
  rows: Record<string, unknown>[],
  field: string,
  explicitDomain?: [number, number],
  includeZero = false
): [number, number] | undefined {
  if (explicitDomain) {
    if (explicitDomain[0] !== explicitDomain[1]) return explicitDomain;
    const v = explicitDomain[0];
    const pad = Math.max(Math.abs(v) * 0.25, 0.5);
    return [v - pad, v + pad];
  }
  let min = Infinity;
  let max = -Infinity;
  for (const r of rows) {
    const v = r[field];
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  if (min !== max) return undefined;
  if (includeZero) {
    if (min === 0) return [0, 1];
    return min > 0 ? [0, min * 1.25] : [min * 1.25, 0];
  }
  if (min === 0) return [0, 1];
  const pad = Math.max(Math.abs(min) * 0.25, 0.5);
  return min > 0 ? [Math.max(0, min - pad), min + pad] : [min - pad, Math.min(0, min + pad)];
}

/** Generate clean whole-number ticks so small integer axes (e.g. 0-2) never repeat `0, 1, 1, 2, 2` */
function computeIntegerTicks(
  rows: Record<string, unknown>[],
  field: string,
  domain?: [number, number],
  includeZero = false
): number[] | undefined {
  let min = Infinity;
  let max = -Infinity;
  if (domain) {
    min = domain[0];
    max = domain[1];
  } else {
    for (const r of rows) {
      const v = r[field];
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (includeZero) {
      min = Math.min(0, min);
      max = Math.max(0, max);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  const lo = Math.floor(min);
  const hi = Math.ceil(max);
  const span = Math.max(1, hi - lo);
  const rawStep = span / 6;
  let step = 1;
  if (rawStep > 1) {
    const mag = 10 ** Math.floor(Math.log10(rawStep));
    const norm = rawStep / mag;
    if (norm <= 1) step = mag;
    else if (norm <= 2) step = 2 * mag;
    else if (norm <= 5) step = 5 * mag;
    else step = 10 * mag;
  }
  const start = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  for (let t = start; t <= hi + step * 0.001 && ticks.length < 30; t += step) {
    if (t >= lo && t <= hi) ticks.push(t);
  }
  if (ticks.length === 0) ticks.push(lo, hi);
  return ticks;
}

/**
 * When `dateGaps: true` is enabled on line/area charts with ISO `YYYY-MM-DD` dates,
 * insert explicit `null` points for missing UTC calendar days so lines break across gaps.
 */
function insertCalendarDateGaps(
  rows: Record<string, unknown>[],
  xField: string,
  yField: string,
  seriesField?: string
): Record<string, unknown>[] {
  const dayTimes: number[] = [];
  for (const r of rows) {
    const x = r[xField];
    if (x instanceof Date && !Number.isNaN(x.getTime())) {
      dayTimes.push(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
    }
  }
  if (dayTimes.length < 2) return rows;
  const minDay = Math.min(...dayTimes);
  const maxDay = Math.max(...dayTimes);
  const spanDays = Math.round((maxDay - minDay) / DAY_MS);
  if (spanDays <= 1 || spanDays > MAX_DATE_GAP_DAYS) return rows;

  const seriesKeys: (unknown | undefined)[] = seriesField
    ? Array.from(new Set(rows.map((r) => r[seriesField])))
    : [undefined];

  // Bound total expanded points to prevent high-cardinality series × wide date spans from freezing main thread
  if (seriesKeys.length * (spanDays + 1) > MAX_DATE_GAP_TOTAL_POINTS) {
    return rows;
  }

  const existing = new Set<string>();
  for (const r of rows) {
    const x = r[xField];
    if (x instanceof Date && !Number.isNaN(x.getTime())) {
      const d = Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
      const sk = seriesField ? String(r[seriesField] ?? '') : '';
      existing.add(`${sk}::${d}`);
    }
  }

  const out = [...rows];
  for (const skVal of seriesKeys) {
    const sk = seriesField ? String(skVal ?? '') : '';
    for (let d = minDay; d <= maxDay; d += DAY_MS) {
      if (!existing.has(`${sk}::${d}`)) {
        const gapRow: Record<string, unknown> = {
          [xField]: new Date(d),
          [yField]: null,
        };
        if (seriesField) gapRow[seriesField] = skVal;
        out.push(gapRow);
      }
    }
  }

  out.sort((a, b) => {
    const ta = a[xField] instanceof Date ? (a[xField] as Date).getTime() : 0;
    const tb = b[xField] instanceof Date ? (b[xField] as Date).getTime() : 0;
    return ta - tb;
  });
  return out;
}

export const ReportChart: React.FC<ReportChartProps> = ({
  config,
  result,
  sqlText,
  compactMargin = false,
  onClickRow,
}) => {
  const onClickRowRef = useRef(onClickRow);
  onClickRowRef.current = onClickRow;
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const areaGradId = `cubic-area-grad-${reactId}`;

  // Callback ref state ensures ResizeObserver attaches even when the chart container mounts asynchronously
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(640);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const [showSql, setShowSql] = useState(false);

  const preparedRows = useMemo(() => {
    if (!result || result.rows.length === 0) return [];
    const isHorizontal = config.type === 'bar_horizontal';
    // Keep x as categorical strings on bar/stacked_bar so Observable Plot's band scale never warns on Date objects
    const parseXDates =
      config.type === 'line' || config.type === 'area' || config.type === 'scatter';

    const mapped = result.rows.map((row) => {
      const copy: Record<string, unknown> = { ...row, __sourceRow: row };
      if (isHorizontal) {
        copy[config.x] = toFiniteNumberOrNull(row[config.x]);
        copy[config.y] = row[config.y] == null ? '' : String(row[config.y]);
      } else {
        copy[config.x] = parseXDates
          ? maybeParseDate(row[config.x])
          : row[config.x] == null
            ? ''
            : String(row[config.x]);
        copy[config.y] = toFiniteNumberOrNull(row[config.y]);
      }
      return copy;
    });

    if (config.dateGaps && (config.type === 'line' || config.type === 'area')) {
      return insertCalendarDateGaps(mapped, config.x, config.y, config.series);
    }
    return mapped;
  }, [result, config.x, config.y, config.type, config.dateGaps, config.series]);

  const canRenderPlot = Boolean(
    result && !result.error && !renderError && preparedRows.length > 0
  );

  // Observe container resize so Observable Plot SVGs stay full-width and razor-sharp
  useEffect(() => {
    if (!hostEl || !canRenderPlot) return;
    const update = () => {
      const w = Math.floor(hostEl.getBoundingClientRect().width);
      if (w > 120) setContainerWidth(w);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(hostEl);
    return () => ro.disconnect();
  }, [hostEl, canRenderPlot]);

  // Re-render Plot SVG when user toggles Light / Dark theme
  useEffect(() => {
    const root = document.documentElement;
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    if (!hostEl) return;
    if (!result || result.error || preparedRows.length === 0) {
      hostEl.replaceChildren();
      return;
    }

    let cancelled = false;
    setRenderError(null);

    void import('@observablehq/plot')
      .then((Plot) => {
        if (cancelled || !hostEl) return;

        const styles = getComputedStyle(document.documentElement);
        const textMuted =
          styles.getPropertyValue('--text-muted').trim() ||
          styles.getPropertyValue('--text-secondary').trim() ||
          '#8b8f9a';
        const borderSubtle =
          styles.getPropertyValue('--border-subtle').trim() || 'rgba(128,128,128,0.14)';
        const borderDefault =
          styles.getPropertyValue('--border-default').trim() || 'rgba(128,128,128,0.22)';
        const defaultAccent = styles.getPropertyValue('--accent').trim() || '#5e6ad2';
        const accent = resolveChartColor(config.color, styles, defaultAccent);
        const bgElevated = styles.getPropertyValue('--bg-elevated').trim() || '#1b1c21';
        const textPrimary = styles.getPropertyValue('--text-primary').trim() || '#f2f3f5';

        const seriesField = config.series;
        const isHorizontal = config.type === 'bar_horizontal';
        const isVerticalBar = config.type === 'bar' || config.type === 'stacked_bar';
        // Preserve SQL query row order on categorical band scales instead of sorting lexicographically
        const verticalBarDomain = isVerticalBar
          ? computeBarBandDomain(preparedRows, config.x)
          : undefined;
        const horizontalBarDomain = isHorizontal
          ? computeBarBandDomain(preparedRows, config.y)
          : undefined;
        const includesZero = isVerticalBar || isHorizontal || config.type === 'area';
        const numericField = isHorizontal ? config.x : config.y;
        const effectiveNumericDomain = computeNumericDomain(
          preparedRows,
          numericField,
          config.yDomain,
          includesZero
        );
        // Omitting `curve` in Observable Plot renders straight segments between points
        const plotCurve: 'monotone-x' | 'step-after' | undefined =
          config.curve === 'straight'
            ? undefined
            : config.curve === 'step'
              ? 'step-after'
              : 'monotone-x';

        const formatValue = config.yFormat
          ? (d: unknown) => formatReportValue(d, config.yFormat, config.yPrecision)
          : undefined;

        const integerTicks =
          config.yFormat === 'integer'
            ? computeIntegerTicks(
                preparedRows,
                numericField,
                effectiveNumericDomain,
                includesZero
              )
            : undefined;

        const marks: unknown[] = [];

        // Reference bands behind primary data marks (targets / tolerance bands)
        if (!isHorizontal && config.referenceBands && config.referenceBands.length > 0) {
          for (const band of config.referenceBands) {
            const bandColor = resolveChartColor(band.color, styles, defaultAccent);
            const lo = Math.min(band.y1, band.y2);
            const hi = Math.max(band.y1, band.y2);
            marks.push(
              Plot.rectY([{ y1: lo, y2: hi }], {
                y1: 'y1',
                y2: 'y2',
                fill: bandColor,
                fillOpacity: 0.1,
              })
            );
            if (band.label) {
              marks.push(
                Plot.text([{ y: hi, label: band.label }], {
                  y: 'y',
                  text: 'label',
                  frameAnchor: 'right',
                  dx: -4,
                  dy: -5,
                  fill: bandColor,
                  fontSize: 10.5,
                  fontWeight: 500,
                })
              );
            }
          }
        }

        if (config.type === 'line') {
          marks.push(
            Plot.lineY(preparedRows, {
              x: config.x,
              y: config.y,
              stroke: seriesField ? seriesField : accent,
              strokeWidth: 2,
              curve: plotCurve,
            }),
            Plot.dot(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              r: preparedRows.length > 40 ? 2 : 2.8,
            }),
            Plot.tip(
              preparedRows,
              Plot.pointerX({
                x: config.x,
                y: config.y,
                stroke: borderDefault,
                fill: bgElevated,
              })
            )
          );
        } else if (config.type === 'area') {
          const lineOptions = {
            x: config.x,
            y: config.y,
            stroke: seriesField ? seriesField : accent,
            strokeWidth: 2,
            curve: plotCurve,
          };
          marks.push(
            Plot.areaY(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : `url(#${areaGradId})`,
              fillOpacity: seriesField ? 0.2 : 1,
              curve: plotCurve,
            }),
            // Match Plot.areaY's upper stack boundary (y2) when multiple series are present
            Plot.lineY(
              preparedRows,
              seriesField ? Plot.stackY2(lineOptions) : lineOptions
            ),
            Plot.tip(
              preparedRows,
              Plot.pointerX({
                x: config.x,
                y: config.y,
                stroke: borderDefault,
                fill: bgElevated,
              })
            )
          );
        } else if (config.type === 'bar' || config.type === 'stacked_bar') {
          marks.push(
            Plot.barY(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              rx: 3,
              tip: { fill: bgElevated, stroke: borderDefault },
            }),
            Plot.ruleY([0], { stroke: borderSubtle })
          );
        } else if (isHorizontal) {
          marks.push(
            Plot.barX(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              rx: 3,
              tip: { fill: bgElevated, stroke: borderDefault },
            }),
            Plot.ruleX([0], { stroke: borderSubtle })
          );
        } else if (config.type === 'scatter') {
          marks.push(
            Plot.dot(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              fillOpacity: 0.85,
              r: 4,
              tip: { fill: bgElevated, stroke: borderDefault },
            })
          );
        }

        // Reference lines (targets / thresholds) drawn above data marks
        if (!isHorizontal && config.referenceLines && config.referenceLines.length > 0) {
          for (const line of config.referenceLines) {
            const lineColor = resolveChartColor(line.color, styles, textMuted);
            marks.push(
              Plot.ruleY([line.y], {
                stroke: lineColor,
                strokeWidth: 1.25,
                strokeDasharray: line.dashed !== false ? '4 4' : undefined,
              })
            );
            if (line.label) {
              marks.push(
                Plot.text([{ y: line.y, label: line.label }], {
                  y: 'y',
                  text: 'label',
                  frameAnchor: 'right',
                  dx: -4,
                  dy: -6,
                  fill: lineColor,
                  fontSize: 10.5,
                  fontWeight: 500,
                })
              );
            }
          }
        }

        // Build per-series explicit color domain/range when `colors:` map is specified
        let colorConfig:
          | { legend: true; domain?: string[]; range: string[] }
          | undefined;
        if (seriesField) {
          if (config.colors && Object.keys(config.colors).length > 0) {
            const domainSet = new Set<string>(Object.keys(config.colors));
            for (const r of preparedRows) {
              const sVal = r[seriesField];
              if (sVal !== null && sVal !== undefined && String(sVal) !== '') {
                domainSet.add(String(sVal));
              }
            }
            const domain = Array.from(domainSet);
            const range = domain.map((key, idx) =>
              config.colors![key]
                ? resolveChartColor(config.colors![key], styles, SERIES_PALETTE[idx % SERIES_PALETTE.length])
                : SERIES_PALETTE[idx % SERIES_PALETTE.length]
            );
            colorConfig = { legend: true, domain, range };
          } else {
            colorConfig = { legend: true, range: SERIES_PALETTE };
          }
        }

        const plotEl = Plot.plot({
          width: Math.max(240, containerWidth),
          height: config.height ?? 240,
          marginLeft: isHorizontal ? 116 : 44,
          marginRight: 14,
          // Give yLabel clear breathing room above the top tick label (e.g. `100%`)
          marginTop: config.yLabel ? 30 : 14,
          marginBottom: 32,
          style: {
            background: 'transparent',
            color: textMuted,
            fontFamily: "'Inter', system-ui, sans-serif",
            fontSize: '11px',
            overflow: 'visible',
          },
          x: {
            label: config.xLabel ?? null,
            tickSize: 0,
            tickPadding: 8,
            grid: isHorizontal ? config.grid !== false : false,
            ...(isVerticalBar
              ? {
                  type: 'band' as const,
                  ...(verticalBarDomain ? { domain: verticalBarDomain } : {}),
                }
              : {}),
            ...(isHorizontal
              ? {
                  domain: effectiveNumericDomain,
                  ticks: integerTicks,
                  tickFormat: formatValue,
                }
              : {}),
          },
          y: {
            label: config.yLabel ?? null,
            tickSize: 0,
            tickPadding: 8,
            grid: isHorizontal ? false : config.grid !== false,
            ...(isHorizontal
              ? {
                  type: 'band' as const,
                  ...(horizontalBarDomain ? { domain: horizontalBarDomain } : {}),
                }
              : {}),
            ...(!isHorizontal
              ? {
                  domain: effectiveNumericDomain,
                  ticks: integerTicks,
                  tickFormat: formatValue,
                }
              : {}),
          },
          color: colorConfig,
          marks: marks as Markish[],
        });

        // Inject soft vertical gradient for single-series area charts & quiet gridline hairlines
        const svgEl =
          plotEl.tagName.toLowerCase() === 'svg'
            ? (plotEl as SVGSVGElement)
            : plotEl.querySelector('svg');
        if (svgEl) {
          if (config.type === 'area' && !seriesField) {
            const ns = 'http://www.w3.org/2000/svg';
            const defs = document.createElementNS(ns, 'defs');
            const grad = document.createElementNS(ns, 'linearGradient');
            grad.setAttribute('id', areaGradId);
            grad.setAttribute('x1', '0');
            grad.setAttribute('y1', '0');
            grad.setAttribute('x2', '0');
            grad.setAttribute('y2', '1');
            const stopTop = document.createElementNS(ns, 'stop');
            stopTop.setAttribute('offset', '0%');
            stopTop.setAttribute('stop-color', accent);
            stopTop.setAttribute('stop-opacity', '0.24');
            const stopBot = document.createElementNS(ns, 'stop');
            stopBot.setAttribute('offset', '100%');
            stopBot.setAttribute('stop-color', accent);
            stopBot.setAttribute('stop-opacity', '0.01');
            grad.appendChild(stopTop);
            grad.appendChild(stopBot);
            defs.appendChild(grad);
            svgEl.prepend(defs);
          }
          svgEl.querySelectorAll('g[aria-label*="grid"] line').forEach((line) => {
            (line as SVGElement).style.stroke = borderSubtle;
            (line as SVGElement).style.strokeOpacity = '0.85';
          });
        }

        // Keep axis ticks subtly muted while giving interactive tooltips crisp primary contrast
        plotEl.querySelectorAll('g[aria-label="tip"]').forEach((g) => {
          (g as SVGElement).style.color = textPrimary;
        });

        // Interactive mark click -> dispatch original SQL source row (never synthetic gap rows)
        if (onClickRowRef.current) {
          plotEl.style.cursor = 'pointer';
          plotEl.addEventListener('click', (ev) => {
            const hovered = (plotEl as unknown as { value?: Record<string, unknown> }).value;
            const sourceRow = hovered?.__sourceRow as Record<string, unknown> | undefined;
            if (sourceRow && onClickRowRef.current) {
              ev.stopPropagation();
              const targetEl = (ev.target as HTMLElement | null) ?? (plotEl as unknown as HTMLElement);
              onClickRowRef.current(sourceRow, targetEl);
            }
          });
        }
        hostEl.replaceChildren(plotEl);
      })
      .catch((err) => {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : 'Failed to render chart.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [hostEl, config, result, preparedRows, containerWidth, themeTick, areaGradId]);

  const isFramed = config.framed === true;
  const wrapperClass = isFramed
    ? `${compactMargin ? 'my-0' : 'my-5'} rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 group`
    : `${compactMargin ? 'my-0' : 'my-6'} group`;

  return (
    <div className={wrapperClass}>
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="min-w-0">
          {config.title && (
            <h4 className="text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug">
              {config.title}
            </h4>
          )}
          {config.subtitle && (
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">{config.subtitle}</p>
          )}
        </div>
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

      {showSql && sqlText && (
        <div className="mb-3 rounded-md border border-[var(--border-subtle)] bg-[var(--code-bg)] px-3 py-2 space-y-1">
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
        <div className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
          Query <code className="font-mono-tabular">{config.query}</code> failed: {result.error}
        </div>
      ) : renderError ? (
        <div className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
          Chart render error: {renderError}
        </div>
      ) : preparedRows.length === 0 ? (
        <div className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
          No rows returned by <code className="font-mono-tabular">{config.query}</code>.
        </div>
      ) : null}

      {/* Keep the imperative Observable Plot host permanently isolated from React-managed children */}
      <div
        key="plot-host"
        ref={setHostEl}
        data-no-row-toggle={onClickRow ? 'true' : undefined}
        className={canRenderPlot ? 'w-full overflow-visible' : 'hidden'}
      />
    </div>
  );
};
