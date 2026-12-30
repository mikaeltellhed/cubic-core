import React from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import type { ReportKpiItem } from '../../services/reports/parser';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';

interface ReportKpiGridProps {
  items: ReportKpiItem[];
  queryResults: Record<string, SqlQueryResult>;
}

export const ReportKpiGrid: React.FC<ReportKpiGridProps> = ({ items, queryResults }) => {
  const colsClass =
    items.length === 1
      ? 'grid-cols-1 max-w-sm'
      : items.length === 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : items.length === 3
          ? 'grid-cols-1 sm:grid-cols-3'
          : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';

  return (
    <div className={`grid ${colsClass} gap-3 my-4`}>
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

        const sparkRows = item.sparklineQuery ? queryResults[item.sparklineQuery]?.rows : undefined;
        const sparkValues =
          sparkRows && item.sparklineY
            ? sparkRows
                .map((r) => Number(r[item.sparklineY!]))
                .filter((v) => Number.isFinite(v))
            : [];

        return (
          <div
            key={`${item.query}-${item.value}-${idx}`}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 flex flex-col justify-between gap-2"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] truncate">
                {item.label || item.value}
              </span>
              {sparkValues.length >= 2 && <MiniSparkline values={sparkValues} />}
            </div>

            {res?.error ? (
              <div className="text-[12px] text-[var(--danger)] truncate" title={res.error}>
                Query error
              </div>
            ) : !res ? (
              <div className="text-[12px] text-[var(--text-muted)]">
                Missing query <code className="font-mono-tabular">{item.query}</code>
              </div>
            ) : (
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
                    {isPositive ? '+' : ''}
                    {formatReportValue(deltaNum, item.deltaFormat ?? item.format)}
                    {item.deltaLabel ? (
                      <span className="ml-1 text-[var(--text-muted)] font-normal">
                        {item.deltaLabel}
                      </span>
                    ) : null}
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

const MiniSparkline: React.FC<{ values: number[] }> = ({ values }) => {
  const width = 64;
  const height = 22;
  const pad = 2;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => {
      const x = pad + (i / Math.max(1, values.length - 1)) * (width - pad * 2);
      const y = height - pad - ((v - min) / span) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 overflow-visible"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
};
