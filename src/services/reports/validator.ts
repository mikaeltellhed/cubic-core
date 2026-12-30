import {
  parseReportMarkdown,
  type ParsedReport,
  type ReportSourceColumnSchema,
} from './parser';
import { executeReportQueries, type SqlQueryResult } from './sqlEngine';

export interface ReportValidationIssue {
  severity: 'error' | 'warning';
  block: string;
  message: string;
}

export interface ReportQuerySummary {
  name: string;
  rowCount: number;
  columns: string[];
  durationMs: number;
  truncated?: boolean;
  error?: string;
}

export interface ReportValidationResult {
  ok: boolean;
  isCubicReport: boolean;
  title?: string;
  layout: ParsedReport['layout'];
  errors: ReportValidationIssue[];
  warnings: ReportValidationIssue[];
  queries: ReportQuerySummary[];
  blocks: {
    sql: number;
    kpi: number;
    chart: number;
    table: number;
  };
}

/**
 * Validate a Cubic Report Markdown document end-to-end against local data tables:
 * 1. Parses YAML frontmatter and all declarative `sql`, `kpi`, `chart`, `table` blocks.
 * 2. Executes every SQL query in real in-memory SQLite (`sql.js`) with read-only validation.
 * 3. Cross-checks every KPI, chart, and table column/query reference against actual SQL results.
 */
export async function validateReportDocument(
  markdown: string,
  localTables: Record<string, Record<string, unknown>[]> = {},
  options: { contextRepo?: string } = {}
): Promise<ReportValidationResult> {
  const parsed = parseReportMarkdown(markdown, options.contextRepo);
  const errors: ReportValidationIssue[] = [];
  const warnings: ReportValidationIssue[] = [];

  for (const w of parsed.warnings) {
    warnings.push({ severity: 'warning', block: 'frontmatter', message: w });
  }

  // Hydrate tables: user-supplied local tables + empty tables for declared sources & built-in tables
  const tables: Record<string, Record<string, unknown>[]> = {
    cubic_issues: [],
    cubic_pull_requests: [],
  };
  const tableSchemas: Record<string, ReportSourceColumnSchema[]> = {};

  for (const spec of parsed.sources) {
    tables[spec.name] = [];
    if (spec.columns && spec.columns.length > 0) {
      tableSchemas[spec.name] = spec.columns;
    }
  }
  for (const [name, rows] of Object.entries(localTables)) {
    tables[name] = rows;
  }

  // Warn if a declared source has no supplied local data and no columns schema
  for (const spec of parsed.sources) {
    if (!(spec.name in localTables)) {
      warnings.push({
        severity: 'warning',
        block: `source:${spec.name}`,
        message: `No local data supplied for source "${spec.name}" (pass --data ${spec.name}=<file-or-dir>). Validating against empty table.`,
      });
    }
  }

  const execRes = await executeReportQueries(tables, parsed.sqlQueries, { tableSchemas });

  if (execRes.tableErrors) {
    for (const [tbl, msg] of Object.entries(execRes.tableErrors)) {
      errors.push({
        severity: 'error',
        block: `table:${tbl}`,
        message: `Failed to populate SQLite table "${tbl}": ${msg}`,
      });
    }
  }

  const querySummaries: ReportQuerySummary[] = parsed.sqlQueries.map((q) => {
    const res: SqlQueryResult | undefined = execRes.results[q.name];
    if (!res) {
      return { name: q.name, rowCount: 0, columns: [], durationMs: 0, error: 'Query did not run.' };
    }
    if (res.error) {
      errors.push({
        severity: 'error',
        block: `sql:${q.name}`,
        message: res.error,
      });
    } else if (res.truncated) {
      warnings.push({
        severity: 'warning',
        block: `sql:${q.name}`,
        message: `Query "${q.name}" exceeded ${res.rows.length.toLocaleString()} rows and was truncated.`,
      });
    }
    return {
      name: q.name,
      rowCount: res.rows.length,
      columns: res.columns,
      durationMs: res.durationMs,
      truncated: res.truncated,
      error: res.error,
    };
  });

  const blockCounts = { sql: parsed.sqlQueries.length, kpi: 0, chart: 0, table: 0 };

  const checkColumn = (
    blockLabel: string,
    queryName: string,
    fieldRole: string,
    colName: string | undefined
  ) => {
    if (!colName) return;
    const res = execRes.results[queryName];
    if (!res) {
      errors.push({
        severity: 'error',
        block: blockLabel,
        message: `References unknown query "${queryName}".`,
      });
      return;
    }
    if (res.error) return; // SQL error already reported
    // Empty query results in sql.js may still report column names; skip only if columns list is empty
    if (res.columns.length === 0) return;
    const hasCol = res.columns.some((c) => c === colName || c.toLowerCase() === colName.toLowerCase());
    if (!hasCol) {
      errors.push({
        severity: 'error',
        block: blockLabel,
        message: `${fieldRole} "${colName}" not found in query "${queryName}" columns [${res.columns.join(', ')}].`,
      });
    }
  };

  for (const block of parsed.blocks) {
    if (block.kind === 'kpi') {
      blockCounts.kpi += 1;
      const label = `kpi#${blockCounts.kpi}`;
      if (block.parseError) {
        errors.push({ severity: 'error', block: label, message: block.parseError });
        continue;
      }
      for (const item of block.items) {
        const itemLabel = item.label ? `${label} (${item.label})` : label;
        if (!execRes.results[item.query]) {
          errors.push({
            severity: 'error',
            block: itemLabel,
            message: `References unknown query "${item.query}".`,
          });
        } else {
          checkColumn(itemLabel, item.query, 'value', item.value);
          checkColumn(itemLabel, item.query, 'delta', item.delta);
        }
        if (item.sparklineQuery) {
          if (!execRes.results[item.sparklineQuery]) {
            errors.push({
              severity: 'error',
              block: itemLabel,
              message: `sparklineQuery references unknown query "${item.sparklineQuery}".`,
            });
          } else {
            checkColumn(itemLabel, item.sparklineQuery, 'sparklineY', item.sparklineY);
            checkColumn(itemLabel, item.sparklineQuery, 'sparklineX', item.sparklineX);
          }
        }
      }
    } else if (block.kind === 'chart') {
      blockCounts.chart += 1;
      const label = block.config?.title ? `chart (${block.config.title})` : `chart#${blockCounts.chart}`;
      if (block.parseError || !block.config) {
        errors.push({
          severity: 'error',
          block: label,
          message: block.parseError ?? 'Invalid chart configuration.',
        });
        continue;
      }
      const cfg = block.config;
      if (!execRes.results[cfg.query]) {
        errors.push({
          severity: 'error',
          block: label,
          message: `References unknown query "${cfg.query}".`,
        });
        continue;
      }
      checkColumn(label, cfg.query, 'x', cfg.x);
      checkColumn(label, cfg.query, 'y', cfg.y);
      checkColumn(label, cfg.query, 'series', cfg.series);
    } else if (block.kind === 'table') {
      blockCounts.table += 1;
      const label = block.config?.title ? `table (${block.config.title})` : `table#${blockCounts.table}`;
      if (block.parseError || !block.config) {
        errors.push({
          severity: 'error',
          block: label,
          message: block.parseError ?? 'Invalid table configuration.',
        });
        continue;
      }
      const cfg = block.config;
      if (!execRes.results[cfg.query]) {
        errors.push({
          severity: 'error',
          block: label,
          message: `References unknown query "${cfg.query}".`,
        });
        continue;
      }
      checkColumn(label, cfg.query, 'groupBy', cfg.groupBy);
      checkColumn(label, cfg.query, 'sortBy', cfg.sortBy);
      for (const col of cfg.columns ?? []) {
        if (typeof col === 'string') {
          checkColumn(label, cfg.query, 'column', col);
        } else {
          checkColumn(label, cfg.query, 'column.key', col.key);
          checkColumn(label, cfg.query, 'subtextColumn', col.subtextColumn);
          checkColumn(label, cfg.query, 'tagColumn', col.tagColumn);
          checkColumn(label, cfg.query, 'toneColumn', col.toneColumn);
          checkColumn(label, cfg.query, 'sparklineLabelsColumn', col.sparklineLabelsColumn);
          checkColumn(label, cfg.query, 'linkColumn', col.linkColumn);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    isCubicReport: parsed.isCubicReport,
    title: parsed.title,
    layout: parsed.layout,
    errors,
    warnings,
    queries: querySummaries,
    blocks: blockCounts,
  };
}
