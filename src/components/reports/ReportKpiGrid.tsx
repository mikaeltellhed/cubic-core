import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownRight, ArrowUpRight, Code2, Minus } from 'lucide-react';
import type { ReportKpiItem, ReportKpiVariant, ReportValueFormat } from '../../services/reports/parser';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';

interface ReportKpiGridProps {
  items: ReportKpiItem[];
  variant?: ReportKpiVariant;
  queryResults: Record<string, SqlQueryResult>;
  sqlByName?: Record<string, string>;
}

function isSignedFormat(fmt?: ReportValueFormat): boolean {
  return (
    fmt === 'signed_percent' ||
    fmt === 'signed_percent_points' ||
    fmt === 'signed_number'
  );
}

export const ReportKpiGrid: React.FC<ReportKpiGridProps> = ({
  items,
  variant = 'frameless',
  queryResults,
  sqlByName = {},
}) => {
  const [showSql, setShowSql] = useState(false);

  const uniqueQueries = Array.from(
    new Set(
      items
        .flatMap((i) => [i.query, i.sparklineQuery].filter((q): q is string => Boolean(q)))
        .filter((q) => Boolean(sqlByName[q]))
    )
  );

  const colsClass =
    items.length === 1
      ? 'grid-cols-1 max-w-xs'
      : items.length === 2
        ? 'grid-cols-2'
        : items.length === 3
          ? 'grid-cols-2 sm:grid-cols-3'
          : 'grid-cols-2 sm:grid-cols-2 lg:grid-cols-4';

  const sqlInspector = showSql && uniqueQueries.length > 0 && (
    <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] px-3.5 py-2.5 space-y-2.5">
      {uniqueQueries.map((qName) => {
        const res = queryResults[qName];
        return (
          <div key={qName} className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono-tabular">
              <span className="font-medium text-[var(--text-secondary)]">SQL · {qName}</span>
              {res && (
                <span>
                  {res.error
                    ? 'error'
                    : `${res.rows.length.toLocaleString()} ${res.rows.length === 1 ? 'row' : 'rows'}${res.truncated ? '+' : ''} · ${res.durationMs}ms`}
                </span>
              )}
            </div>
            <pre className="m-0 text-[11.5px] font-mono-tabular text-[var(--text-secondary)] overflow-x-auto whitespace-pre-wrap">
              {sqlByName[qName]}
            </pre>
            {res?.error && <div className="text-[11.5px] text-[var(--danger)]">{res.error}</div>}
          </div>
        );
      })}
    </div>
  );

  if (variant === 'minimal') {
    return (
      <div className="my-5 group relative">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-baseline gap-8 flex-wrap">
            {items.map((item, idx) => {
              const res = queryResults[item.query];
              const row = res?.rows[0];
              const rawVal = row ? row[item.value] : undefined;
              const formatted = formatReportValue(rawVal, item.format, item.precision);
              return (
                <div key={`${item.query}-${item.value}-${idx}`} className="flex flex-col gap-0.5">
                  <span className="text-[26px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums leading-tight">
                    {res?.error ? '!' : formatted}
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">
                    {item.label || item.value}
                  </span>
                </div>
              );
            })}
          </div>
          {uniqueQueries.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSql((v) => !v)}
              title="Inspect SQL query"
              aria-label="Inspect SQL query"
              className={`p-1.5 rounded-md transition-opacity cursor-pointer shrink-0 ${
                showSql
                  ? 'opacity-100 bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'opacity-35 group-hover:opacity-100 focus:opacity-100 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {sqlInspector}
      </div>
    );
  }

  const isFramed = variant === 'cards';

  return (
    <div className="my-6 group relative">
      <div className={`grid ${colsClass} ${isFramed ? 'gap-3' : 'gap-x-8 gap-y-5'}`}>
        {items.map((item, idx) => {
          const res = queryResults[item.query];
          const row = res?.rows[0];
          const rawVal = row ? row[item.value] : undefined;
          const formatted = formatReportValue(rawVal, item.format, item.precision);

          const rawDelta = item.delta && row ? row[item.delta] : undefined;
          const deltaNum =
            rawDelta !== null && rawDelta !== undefined && rawDelta !== ''
              ? Number(rawDelta)
              : NaN;
          const hasDelta = Number.isFinite(deltaNum);
          const isPositive = hasDelta && deltaNum > 0;
          const isNegative = hasDelta && deltaNum < 0;
          const isGood = item.invertDelta ? isNegative : isPositive;
          const isBad = item.invertDelta ? isPositive : isNegative;
          const deltaFmt = item.deltaFormat ?? item.format;

          const sparkRows = item.sparklineQuery ? queryResults[item.sparklineQuery]?.rows : undefined;
          const sparkPoints =
            sparkRows && item.sparklineY
              ? sparkRows.flatMap((r, i) => {
                  const raw = r[item.sparklineY!];
                  if (raw === null || raw === undefined || raw === '') return [];
                  const n = Number(raw);
                  if (!Number.isFinite(n)) return [];
                  return [
                    {
                      value: n,
                      label:
                        item.sparklineX && r[item.sparklineX] != null
                          ? String(r[item.sparklineX])
                          : `#${i + 1}`,
                    },
                  ];
                })
              : [];

          const isLastCard = idx === items.length - 1;

          return (
            <div
              key={`${item.query}-${item.value}-${idx}`}
              className={
                isFramed
                  ? 'rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 flex flex-col justify-between gap-2 relative'
                  : 'flex flex-col justify-start gap-1 relative min-w-0'
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-normal text-[var(--text-muted)] truncate">
                  {item.label || item.value}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {sparkPoints.length >= 2 && (
                    <MiniSparkline
                      points={sparkPoints}
                      format={item.format}
                      precision={item.precision}
                    />
                  )}
                  {isLastCard && uniqueQueries.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowSql((v) => !v)}
                      title="Inspect SQL query"
                      aria-label="Inspect SQL query"
                      className={`p-1 -mr-1 rounded transition-opacity cursor-pointer ${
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

              {res?.error ? (
                <div className="text-[12px] text-[var(--danger)] truncate" title={res.error}>
                  Query error
                </div>
              ) : !res ? (
                <div className="text-[12px] text-[var(--text-muted)]">
                  Missing query <code className="font-mono-tabular">{item.query}</code>
                </div>
              ) : isFramed ? (
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                  <span className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums leading-none">
                    {formatted}
                  </span>

                  {hasDelta && (
                    <span
                      className={`inline-flex items-center gap-0.5 text-[11.5px] font-medium tabular-nums px-1.5 py-0.5 rounded-md ${
                        isGood
                          ? 'text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_12%,transparent)]'
                          : isBad
                            ? 'text-[var(--danger)] bg-[var(--danger-soft)]'
                            : 'text-[var(--text-muted)] bg-[var(--bg-hover)]'
                      }`}
                    >
                      {isPositive ? (
                        <ArrowUpRight className="w-3 h-3" />
                      ) : isNegative ? (
                        <ArrowDownRight className="w-3 h-3" />
                      ) : (
                        <Minus className="w-3 h-3" />
                      )}
                      {isPositive && !isSignedFormat(deltaFmt) ? '+' : ''}
                      {formatReportValue(deltaNum, deltaFmt, item.precision)}
                      {item.deltaLabel ? (
                        <span className="ml-1 text-[var(--text-muted)] font-normal">
                          {item.deltaLabel}
                        </span>
                      ) : null}
                    </span>
                  )}
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="text-[28px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums leading-tight">
                    {formatted}
                  </div>
                  {hasDelta && (
                    <div
                      className={`inline-flex items-center gap-1 text-[12px] font-medium tabular-nums ${
                        isGood
                          ? 'text-[var(--success)]'
                          : isBad
                            ? 'text-[var(--danger)]'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <span className="text-[9px] leading-none" aria-hidden="true">
                        {isPositive ? '▲' : isNegative ? '▼' : '–'}
                      </span>
                      <span>
                        {isPositive && !isSignedFormat(deltaFmt) ? '+' : ''}
                        {formatReportValue(deltaNum, deltaFmt, item.precision)}
                      </span>
                      {item.deltaLabel ? (
                        <span className="text-[var(--text-muted)] font-normal">
                          {item.deltaLabel}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {sqlInspector}
    </div>
  );
};

const MiniSparkline: React.FC<{
  points: { value: number; label: string }[];
  format?: ReportKpiItem['format'];
  precision?: number;
}> = ({ points, format, precision }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number; below: boolean } | null>(
    null
  );

  // Dismiss floating tooltip on scroll or viewport resize so it never detaches from the sparkline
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

  const width = 64;
  const height = 22;
  const pad = 2;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const rawSpan = max - min;
  const coords = points.map((p, i) => ({
    x: pad + (i / Math.max(1, points.length - 1)) * (width - pad * 2),
    y:
      rawSpan === 0
        ? height / 2
        : height - pad - ((p.value - min) / rawSpan) * (height - pad * 2),
  }));

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    const clampedX = Math.max(pad, Math.min(width - pad, relX));
    const idx = Math.round(((clampedX - pad) / (width - pad * 2)) * (points.length - 1));
    const safeIdx = Math.max(0, Math.min(points.length - 1, idx));
    setHoverIdx(safeIdx);
    const rawLeft = rect.left + (coords[safeIdx].x / width) * rect.width;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const clampedLeft = Math.max(72, Math.min(vw - 72, rawLeft));
    const below = rect.top < 44;
    setTooltipPos({
      left: clampedLeft,
      top: below ? rect.bottom + 8 : rect.top - 8,
      below,
    });
  };

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const hoveredCoord = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <>
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => {
          setHoverIdx(null);
          setTooltipPos(null);
        }}
        className="shrink-0 overflow-visible cursor-crosshair select-none"
        aria-label="Metric trend sparkline"
      >
        <rect x={0} y={0} width={width} height={height} fill="transparent" />
        <polyline
          fill="none"
          stroke="var(--accent)"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')}
        />
        {hoveredCoord && (
          <circle
            cx={hoveredCoord.x}
            cy={hoveredCoord.y}
            r={3.2}
            fill="var(--bg-elevated)"
            stroke="var(--accent)"
            strokeWidth="1.8"
          />
        )}
      </svg>
      {hovered &&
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
            className="pointer-events-none z-[120] px-2 py-1 rounded-md border border-[var(--border-popover)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[11px] whitespace-nowrap flex items-center gap-1.5"
          >
            <span className="text-[var(--text-muted)]">{hovered.label}</span>
            <span className="font-semibold tabular-nums text-[var(--text-primary)]">
              {formatReportValue(hovered.value, format ?? 'number', precision)}
            </span>
          </div>,
          (svgRef.current?.closest('dialog') as HTMLElement | null) ?? document.body
        )}
    </>
  );
};
