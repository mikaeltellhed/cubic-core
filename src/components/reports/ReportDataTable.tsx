import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type {
  ReportTableColumnConfig,
  ReportTableConfig,
} from '../../services/reports/parser';
import { formatReportValue, type SqlQueryResult } from '../../services/reports/sqlEngine';

interface ReportDataTableProps {
  config: ReportTableConfig;
  result?: SqlQueryResult;
  onClickIssueRef?: (issueNumber: number) => void;
}

const STATUS_BADGE_MAP: Record<string, string> = {
  pass: 'text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_13%,transparent)]',
  passed: 'text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_13%,transparent)]',
  ok: 'text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_13%,transparent)]',
  success: 'text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_13%,transparent)]',
  done: 'text-[var(--status-done)] bg-[var(--accent-soft)]',
  merged: 'text-[var(--status-done)] bg-[var(--accent-soft)]',
  fail: 'text-[var(--danger)] bg-[var(--danger-soft)]',
  failed: 'text-[var(--danger)] bg-[var(--danger-soft)]',
  error: 'text-[var(--danger)] bg-[var(--danger-soft)]',
  warn: 'text-[var(--warning-fg)] bg-[var(--warning-soft)]',
  warning: 'text-[var(--warning-fg)] bg-[var(--warning-soft)]',
  flaky: 'text-[var(--warning-fg)] bg-[var(--warning-soft)]',
  skip: 'text-[var(--text-muted)] bg-[var(--bg-hover)]',
  skipped: 'text-[var(--text-muted)] bg-[var(--bg-hover)]',
};

export const ReportDataTable: React.FC<ReportDataTableProps> = ({
  config,
  result,
  onClickIssueRef,
}) => {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<string | null>(config.sortBy ?? null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(config.sortDir ?? 'desc');
  const [page, setPage] = useState(0);

  const columns: ReportTableColumnConfig[] = useMemo(() => {
    if (config.columns && config.columns.length > 0) {
      return config.columns.map((c) =>
        typeof c === 'string' ? { key: c, label: c } : { ...c, label: c.label ?? c.key }
      );
    }
    return (result?.columns ?? []).map((col) => ({ key: col, label: col }));
  }, [config.columns, result?.columns]);

  // Detect numeric columns so numbers automatically right-align with tabular-nums
  const numericCols = useMemo(() => {
    const set = new Set<string>();
    const rows = result?.rows ?? [];
    for (const col of columns) {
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

  const filteredSorted = useMemo(() => {
    const rows = result?.rows ?? [];
    const q = search.trim().toLowerCase();
    const filtered = q
      ? rows.filter((row) =>
          columns.some((col) =>
            String(row[col.key] ?? '')
              .toLowerCase()
              .includes(q)
          )
        )
      : rows;

    if (!sortBy) return filtered;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const va = a[sortBy];
      const vb = b[sortBy];
      if (va === vb) return 0;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * dir;
      }
      return String(va).localeCompare(String(vb), undefined, { numeric: true }) * dir;
    });
  }, [result?.rows, search, columns, sortBy, sortDir]);

  const pageSize = config.pageSize ?? 20;
  const totalPages = Math.max(1, Math.ceil(filteredSorted.length / pageSize));
  const clampedPage = Math.min(page, totalPages - 1);
  const pageRows = filteredSorted.slice(clampedPage * pageSize, (clampedPage + 1) * pageSize);

  const toggleSort = (key: string) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir('desc');
    }
    setPage(0);
  };

  const renderCell = (val: unknown, col: ReportTableColumnConfig) => {
    if (val === null || val === undefined || val === '') {
      return <span className="text-[var(--text-faint)]">—</span>;
    }
    if (col.format) {
      return formatReportValue(val, col.format);
    }
    if (typeof val === 'string') {
      const badgeClass = STATUS_BADGE_MAP[val.trim().toLowerCase()];
      if (badgeClass) {
        return (
          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium ${badgeClass}`}>
            {val}
          </span>
        );
      }
      // ISO date string (YYYY-MM-DD) stays on one crisp line
      if (/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
        return <span className="whitespace-nowrap tabular-nums text-[var(--text-secondary)]">{val.trim()}</span>;
      }
      // Clickable #123 issue ref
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
      return formatReportValue(val, 'number');
    }
    return String(val);
  };

  return (
    <div className="my-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
      {(config.title || config.search !== false) && (
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 border-b border-[var(--border-subtle)] flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            {config.title && (
              <h4 className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                {config.title}
              </h4>
            )}
            <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
              {filteredSorted.length.toLocaleString()} {filteredSorted.length === 1 ? 'row' : 'rows'}
            </span>
          </div>

          {config.search !== false && (
            <div className="relative w-52 max-w-full">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
                placeholder="Filter rows…"
                className="w-full pl-7 pr-2.5 py-1 text-[12px] rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)]"
              />
            </div>
          )}
        </div>
      )}

      {!result ? (
        <div className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
          Waiting for query <code className="font-mono-tabular">{config.query}</code>…
        </div>
      ) : result.error ? (
        <div className="p-3 text-[12px] text-[var(--danger)] bg-[var(--danger-soft)]">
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
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-group)]">
                {columns.map((col) => {
                  const isNumeric = col.align === 'right' || (!col.align && numericCols.has(col.key));
                  const isSorted = sortBy === col.key;
                  return (
                    <th
                      key={col.key}
                      className={`px-3 py-2 font-medium text-[var(--text-secondary)] whitespace-nowrap select-none ${
                        isNumeric ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'
                      }`}
                    >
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
                          <ArrowUpDown className="w-3 h-3 opacity-35" />
                        )}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row, rIdx) => (
                <tr
                  key={rIdx}
                  className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-hover)]"
                >
                  {columns.map((col) => {
                    const isNumeric = col.align === 'right' || (!col.align && numericCols.has(col.key));
                    return (
                      <td
                        key={col.key}
                        className={`px-3 py-2 text-[var(--text-primary)] ${
                          isNumeric
                            ? 'text-right tabular-nums'
                            : col.align === 'center'
                              ? 'text-center'
                              : 'text-left'
                        }`}
                      >
                        {renderCell(row[col.key], col)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between px-3.5 py-2 border-t border-[var(--border-subtle)] text-[11.5px] text-[var(--text-muted)]">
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
