import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Code2 } from 'lucide-react';
import type { Markish } from '@observablehq/plot';
import type { ReportChartConfig } from '../../services/reports/parser';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';

interface ReportChartProps {
  config: ReportChartConfig;
  result?: SqlQueryResult;
  sqlText?: string;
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

function maybeParseDate(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  // ISO date (YYYY-MM-DD or YYYY-MM-DDTHH:mm...) -> Date object for crisp time axes
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2})?/.test(val)) {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return val;
}

export const ReportChart: React.FC<ReportChartProps> = ({ config, result, sqlText }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(640);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const [showSql, setShowSql] = useState(false);

  // Observe container resize so Observable Plot SVGs stay razor-sharp at any width
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 120) setContainerWidth(w);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Re-render Plot SVG when user toggles Light / Dark theme
  useEffect(() => {
    const root = document.documentElement;
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  const preparedRows = useMemo(() => {
    if (!result || result.rows.length === 0) return [];
    const shouldParseXDates = config.type !== 'bar_horizontal';
    return result.rows.map((row) => {
      const copy: Record<string, unknown> = { ...row };
      if (shouldParseXDates) {
        copy[config.x] = maybeParseDate(row[config.x]);
      }
      const yNum = Number(row[config.y]);
      if (Number.isFinite(yNum)) {
        copy[config.y] = yNum;
      }
      if (config.type === 'bar_horizontal') {
        const xNum = Number(row[config.x]);
        if (Number.isFinite(xNum)) copy[config.x] = xNum;
      }
      return copy;
    });
  }, [result, config.x, config.y, config.type]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    if (!result || result.error || preparedRows.length === 0) {
      el.replaceChildren();
      return;
    }

    let cancelled = false;
    setRenderError(null);

    void import('@observablehq/plot')
      .then((Plot) => {
        if (cancelled || !hostRef.current) return;

        const styles = getComputedStyle(document.documentElement);
        const textSecondary = styles.getPropertyValue('--text-secondary').trim() || '#8b8f9a';
        const borderDefault = styles.getPropertyValue('--border-default').trim() || 'rgba(128,128,128,0.2)';
        const accent = config.color || styles.getPropertyValue('--accent').trim() || '#5e6ad2';
        const bgElevated = styles.getPropertyValue('--bg-elevated').trim() || '#1b1c21';
        const textPrimary = styles.getPropertyValue('--text-primary').trim() || '#f2f3f5';

        const seriesField = config.series;
        const formatY = config.yFormat
          ? (d: unknown) => formatReportValue(d, config.yFormat)
          : undefined;

        const marks: unknown[] = [];

        if (config.type === 'line') {
          marks.push(
            Plot.lineY(preparedRows, {
              x: config.x,
              y: config.y,
              stroke: seriesField ? seriesField : accent,
              strokeWidth: 2,
              curve: 'catmull-rom',
            }),
            Plot.dot(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              r: preparedRows.length > 40 ? 2 : 3,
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
          marks.push(
            Plot.areaY(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              fillOpacity: 0.18,
              curve: 'catmull-rom',
            }),
            Plot.lineY(preparedRows, {
              x: config.x,
              y: config.y,
              stroke: seriesField ? seriesField : accent,
              strokeWidth: 2,
              curve: 'catmull-rom',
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
        } else if (config.type === 'bar' || config.type === 'stacked_bar') {
          marks.push(
            Plot.barY(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              rx: 3,
              tip: { fill: bgElevated, stroke: borderDefault },
            }),
            Plot.ruleY([0], { stroke: borderDefault })
          );
        } else if (config.type === 'bar_horizontal') {
          marks.push(
            Plot.barX(preparedRows, {
              x: config.x,
              y: config.y,
              fill: seriesField ? seriesField : accent,
              rx: 3,
              tip: { fill: bgElevated, stroke: borderDefault },
            }),
            Plot.ruleX([0], { stroke: borderDefault })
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

        const plotEl = Plot.plot({
          width: Math.max(260, containerWidth),
          height: config.height ?? 260,
          marginLeft: config.type === 'bar_horizontal' ? 120 : 54,
          marginRight: 18,
          marginTop: 18,
          marginBottom: 38,
          style: {
            background: 'transparent',
            color: textSecondary,
            fontFamily: "'Inter', system-ui, sans-serif",
            fontSize: '11.5px',
            overflow: 'visible',
          },
          x: {
            label: config.xLabel ?? null,
            grid: config.type === 'bar_horizontal' ? config.grid !== false : false,
          },
          y: {
            label: config.yLabel ?? null,
            grid: config.type === 'bar_horizontal' ? false : config.grid !== false,
            domain: config.yDomain,
            tickFormat: formatY,
          },
          color: seriesField
            ? {
                legend: true,
                range: SERIES_PALETTE,
              }
            : undefined,
          marks: marks as Markish[],
        });

        // Apply crisp text color to SVG tooltips/legends
        plotEl.style.color = textPrimary;
        hostRef.current.replaceChildren(plotEl);
      })
      .catch((err) => {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : 'Failed to render chart.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [config, result, preparedRows, containerWidth, themeTick]);

  return (
    <div className="my-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 group">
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
                : 'opacity-45 group-hover:opacity-100 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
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
                  : `${result.rows.length.toLocaleString()} ${result.rows.length === 1 ? 'row' : 'rows'} · ${result.durationMs}ms`}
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
      ) : (
        <div ref={hostRef} className="w-full overflow-x-auto" />
      )}
    </div>
  );
};
