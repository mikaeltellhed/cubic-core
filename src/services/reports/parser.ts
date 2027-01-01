import { slugifyHeading } from '../../utils/markdown';

export type ReportSourceFormat = 'json' | 'jsonl' | 'ndjson' | 'csv';

export type ReportLayoutMode = 'report' | 'dashboard';
export type ReportBlockWidth = 'full' | 'half';

export interface ReportHeading {
  id: string;
  text: string;
  level: 2 | 3;
}

export interface ReportSourceColumnSchema {
  name: string;
  type?: 'TEXT' | 'INTEGER' | 'REAL';
}

export interface ReportSourceSpec {
  /** SQLite table name (must be a valid SQL identifier) */
  name: string;
  /** GitHub repository `owner/repo` (defaults to the current Discussion's repo if omitted) */
  repo?: string;
  /** File or directory path inside the repository (e.g. `runs/latest.json` or `runs/`) */
  path: string;
  /** Optional branch, tag, or commit SHA (defaults to repo default branch) */
  ref?: string;
  /** File format override (auto-inferred from extension if omitted) */
  format?: ReportSourceFormat;
  /** Optional dot-path inside a JSON object pointing to the array of rows (e.g. `results` or `data.cases`) */
  pathKey?: string;
  /** Maximum files to load when `path` is a directory (default 60, max 200) */
  limit?: number;
  /** Optional column schema so empty `[]` sources or all-null columns still materialize in SQLite */
  columns?: ReportSourceColumnSchema[];
}

export type ReportValueFormat =
  | 'number'
  | 'integer'
  | 'percent'
  | 'percent_points'
  | 'signed_percent'
  | 'signed_percent_points'
  | 'signed_number'
  | 'currency'
  | 'duration_s'
  | 'bytes'
  | 'compact'
  | 'date';

export type ReportKpiVariant = 'frameless' | 'cards' | 'minimal';

export interface ReportKpiItem {
  query: string;
  value: string;
  label?: string;
  format?: ReportValueFormat;
  precision?: number;
  delta?: string;
  deltaFormat?: ReportValueFormat;
  deltaLabel?: string;
  invertDelta?: boolean;
  sparklineQuery?: string;
  sparklineX?: string;
  sparklineY?: string;
}

export type ReportChartType =
  | 'line'
  | 'area'
  | 'bar'
  | 'bar_horizontal'
  | 'scatter'
  | 'stacked_bar';

export type ReportChartCurve = 'monotone' | 'straight' | 'step';

export interface ReportReferenceLine {
  y: number;
  label?: string;
  color?: string;
  dashed?: boolean;
}

export interface ReportReferenceBand {
  y1: number;
  y2: number;
  label?: string;
  color?: string;
}

export interface ReportChartConfig {
  query: string;
  type: ReportChartType;
  x: string;
  y: string;
  series?: string;
  color?: string;
  colors?: Record<string, string>;
  title?: string;
  subtitle?: string;
  xLabel?: string;
  yLabel?: string;
  yFormat?: ReportValueFormat;
  yPrecision?: number;
  yDomain?: [number, number];
  curve?: ReportChartCurve;
  dateGaps?: boolean;
  referenceLines?: ReportReferenceLine[];
  referenceBands?: ReportReferenceBand[];
  height?: number;
  grid?: boolean;
  width?: ReportBlockWidth;
  framed?: boolean;
}

export interface ReportTableColumnConfig {
  key: string;
  label?: string;
  type?: 'text' | 'sparkline' | 'badge';
  format?: ReportValueFormat;
  precision?: number;
  align?: 'left' | 'right' | 'center';
  bold?: boolean;
  nowrap?: boolean;
  width?: string;
  subtextColumn?: string;
  tagColumn?: string;
  toneColumn?: string;
  sparklineLabelsColumn?: string;
  nullLabel?: string;
  linkColumn?: string;
}

export interface ReportTableConfig {
  query: string;
  title?: string;
  subtitle?: string;
  rightLabel?: string;
  groupBy?: string;
  columns?: (string | ReportTableColumnConfig)[];
  search?: boolean;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  width?: ReportBlockWidth;
  framed?: boolean;
}

export type ReportBlock =
  | { kind: 'markdown'; id: string; content: string }
  | { kind: 'sql'; id: string; name: string; sql: string }
  | {
      kind: 'kpi';
      id: string;
      items: ReportKpiItem[];
      variant?: ReportKpiVariant;
      parseError?: string;
    }
  | { kind: 'chart'; id: string; config: ReportChartConfig | null; parseError?: string }
  | { kind: 'table'; id: string; config: ReportTableConfig | null; parseError?: string };

export interface ParsedReport {
  isCubicReport: boolean;
  title?: string;
  description?: string;
  layout: ReportLayoutMode;
  headings: ReportHeading[];
  sources: ReportSourceSpec[];
  blocks: ReportBlock[];
  sqlQueries: { name: string; sql: string }[];
  warnings: string[];
}

const VALID_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Parse a Markdown report body (with optional YAML frontmatter and declarative
 * `sql <name>`, `kpi`, `chart`, `table` fenced code blocks) into a typed AST.
 */
export function parseReportMarkdown(rawMarkdown: string, defaultRepo?: string): ParsedReport {
  const warnings: string[] = [];
  const sources: ReportSourceSpec[] = [];
  let title: string | undefined;
  let description: string | undefined;
  let layout: ReportLayoutMode = 'report';
  let body = rawMarkdown ?? '';

  // 1. Extract optional YAML frontmatter at top of document
  const fmMatch = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    body = body.slice(fmMatch[0].length);
    try {
      const fm = parseLooseYaml(fmMatch[1]);
      if (fm && typeof fm === 'object' && !Array.isArray(fm)) {
        const obj = fm as Record<string, unknown>;
        if (typeof obj.title === 'string') title = obj.title;
        if (typeof obj.description === 'string') description = obj.description;
        if (typeof obj.layout === 'string') {
          const l = obj.layout.trim().toLowerCase();
          if (l === 'dashboard' || l === 'report') layout = l;
        }
        if (obj.sources && typeof obj.sources === 'object' && !Array.isArray(obj.sources)) {
          for (const [tableName, rawSpec] of Object.entries(obj.sources as Record<string, unknown>)) {
            if (!VALID_IDENT.test(tableName)) {
              warnings.push(`Ignored source "${tableName}": table names must be valid SQL identifiers.`);
              continue;
            }
            if (rawSpec && typeof rawSpec === 'object' && !Array.isArray(rawSpec)) {
              const s = rawSpec as Record<string, unknown>;
              const path = typeof s.path === 'string' ? s.path.trim() : '';
              if (!path) {
                warnings.push(`Source "${tableName}" is missing a "path" field.`);
                continue;
              }
              const repo =
                typeof s.repo === 'string' && s.repo.trim()
                  ? s.repo.trim()
                  : defaultRepo;
              const rawFmt = typeof s.format === 'string' ? s.format.toLowerCase() : undefined;
              const format: ReportSourceFormat | undefined =
                rawFmt === 'json' || rawFmt === 'jsonl' || rawFmt === 'ndjson' || rawFmt === 'csv'
                  ? rawFmt
                  : undefined;
              const limitNum =
                typeof s.limit === 'number' && Number.isFinite(s.limit)
                  ? Math.max(1, Math.min(200, Math.floor(s.limit)))
                  : undefined;
              const declaredColumns = normalizeSourceColumns(s.columns);
              sources.push({
                name: tableName,
                repo,
                path,
                ref: typeof s.ref === 'string' && s.ref.trim() ? s.ref.trim() : undefined,
                format,
                pathKey: typeof s.pathKey === 'string' && s.pathKey.trim() ? s.pathKey.trim() : undefined,
                limit: limitNum,
                columns: declaredColumns,
              });
            }
          }
        }
      }
    } catch (err) {
      warnings.push(
        `Could not parse YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 2. Walk line-by-line to split Markdown prose vs declarative fenced blocks
  const lines = body.split(/\r?\n/);
  const blocks: ReportBlock[] = [];
  const sqlQueries: { name: string; sql: string }[] = [];
  let mdBuffer: string[] = [];
  let blockIndex = 0;

  const flushMarkdown = () => {
    const joined = mdBuffer.join('\n').trim();
    if (joined) {
      blocks.push({ kind: 'markdown', id: `md-${blockIndex++}`, content: joined });
    }
    mdBuffer = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^(`{3,}|~{3,})\s*(.*)$/);
    // Per CommonMark, backtick fence info strings cannot contain backticks (prevents matching inline ```code```)
    if (!fenceMatch || (fenceMatch[1][0] === '`' && fenceMatch[2].includes('`'))) {
      mdBuffer.push(line);
      i += 1;
      continue;
    }

    const fenceToken = fenceMatch[1];
    const fenceChar = fenceToken[0];
    const fenceLen = fenceToken.length;
    const info = fenceMatch[2].trim();

    // Check if this fence is one of Cubic's declarative blocks
    const sqlMatch = info.match(/^sql\s+([a-zA-Z_][a-zA-Z0-9_]*)$/i);
    const lowerInfo = info.toLowerCase();
    const isSpecial =
      Boolean(sqlMatch) || lowerInfo === 'kpi' || lowerInfo === 'chart' || lowerInfo === 'table';

    // Collect lines until matching closing fence
    const innerLines: string[] = [];
    let j = i + 1;
    let closed = false;
    while (j < lines.length) {
      const closeRe = new RegExp(`^${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      if (closeRe.test(lines[j])) {
        closed = true;
        break;
      }
      innerLines.push(lines[j]);
      j += 1;
    }

    if (!isSpecial || !closed) {
      if (isSpecial && !closed) {
        warnings.push(`Ignored unclosed \`${info}\` block (missing closing fence).`);
      }
      // Regular code fence (e.g. ```ts, ```json, plain ```sql without query name) -> keep as Markdown
      mdBuffer.push(line);
      mdBuffer.push(...innerLines);
      if (closed) mdBuffer.push(lines[j]);
      i = closed ? j + 1 : j;
      continue;
    }

    flushMarkdown();
    const rawContent = innerLines.join('\n').trim();

    if (sqlMatch) {
      const queryName = sqlMatch[1];
      if (sqlQueries.some((q) => q.name === queryName)) {
        warnings.push(`Duplicate SQL query name "${queryName}" — later query overrides the earlier one.`);
      }
      blocks.push({ kind: 'sql', id: `sql-${blockIndex++}`, name: queryName, sql: rawContent });
      sqlQueries.push({ name: queryName, sql: rawContent });
    } else if (lowerInfo === 'kpi') {
      try {
        const parsed = parseBlockConfig(rawContent);
        const { items, variant } = normalizeKpiBlock(parsed);
        blocks.push({ kind: 'kpi', id: `kpi-${blockIndex++}`, items, variant });
      } catch (err) {
        blocks.push({
          kind: 'kpi',
          id: `kpi-${blockIndex++}`,
          items: [],
          parseError: err instanceof Error ? err.message : 'Invalid KPI block configuration.',
        });
      }
    } else if (lowerInfo === 'chart') {
      try {
        const parsed = parseBlockConfig(rawContent);
        const config = normalizeChartConfig(parsed);
        blocks.push({ kind: 'chart', id: `chart-${blockIndex++}`, config });
      } catch (err) {
        blocks.push({
          kind: 'chart',
          id: `chart-${blockIndex++}`,
          config: null,
          parseError: err instanceof Error ? err.message : 'Invalid chart block configuration.',
        });
      }
    } else if (lowerInfo === 'table') {
      try {
        const parsed = parseBlockConfig(rawContent);
        const config = normalizeTableConfig(parsed);
        blocks.push({ kind: 'table', id: `table-${blockIndex++}`, config });
      } catch (err) {
        blocks.push({
          kind: 'table',
          id: `table-${blockIndex++}`,
          config: null,
          parseError: err instanceof Error ? err.message : 'Invalid table block configuration.',
        });
      }
    }

    i = closed ? j + 1 : j;
  }

  flushMarkdown();

  const hasInteractiveBlocks = blocks.some((b) => b.kind !== 'markdown');
  const isCubicReport = sources.length > 0 || hasInteractiveBlocks;

  // Extract H2/H3 section headings across all markdown prose blocks (skipping fenced code blocks)
  const headings: ReportHeading[] = [];
  const slugCounts = new Map<string, number>();
  for (const b of blocks) {
    if (b.kind !== 'markdown') continue;
    const mdLines = b.content.split(/\r?\n/);
    let inFenceChar: string | null = null;
    let inFenceLen = 0;
    for (const rawLine of mdLines) {
      const trimmed = rawLine.trim();
      if (!inFenceChar) {
        const fm = rawLine.match(/^\s*(`{3,}|~{3,})/);
        if (fm) {
          inFenceChar = fm[1][0];
          inFenceLen = fm[1].length;
          continue;
        }
      } else {
        const closeRe = new RegExp(`^\\s*${inFenceChar === '`' ? '`' : '~'}{${inFenceLen},}\\s*$`);
        if (closeRe.test(rawLine)) {
          inFenceChar = null;
          inFenceLen = 0;
        }
        continue;
      }
      const hm = trimmed.match(/^(#{2,3})\s+(.+?)\s*#*$/);
      if (hm) {
        const level = hm[1].length as 2 | 3;
        const cleanText = hm[2]
          .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .replace(/[`*_~]/g, '')
          .trim();
        if (!cleanText) continue;
        const base = slugifyHeading(cleanText);
        const count = (slugCounts.get(base) ?? 0) + 1;
        slugCounts.set(base, count);
        headings.push({
          id: count === 1 ? base : `${base}-${count}`,
          text: cleanText,
          level,
        });
      }
    }
  }

  return {
    isCubicReport,
    title,
    description,
    layout,
    headings,
    sources,
    blocks,
    sqlQueries,
    warnings,
  };
}

function parseBlockConfig(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Empty block configuration.');
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  return parseLooseYaml(trimmed);
}

function normalizeKpiBlock(raw: unknown): {
  items: ReportKpiItem[];
  variant: ReportKpiVariant;
} {
  let list: unknown[];
  let variant: ReportKpiVariant = 'frameless';
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).items)) {
    const obj = raw as Record<string, unknown>;
    list = obj.items as unknown[];
    if (obj.variant === 'minimal' || obj.variant === 'cards' || obj.variant === 'frameless') {
      variant = obj.variant;
    }
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (obj.variant === 'minimal' || obj.variant === 'cards' || obj.variant === 'frameless') {
      variant = obj.variant;
    }
    list = [raw];
  } else {
    throw new Error('KPI block must be an object or a list of KPI items.');
  }

  const items: ReportKpiItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const o = entry as Record<string, unknown>;
    const query = typeof o.query === 'string' ? o.query.trim() : '';
    const value = typeof o.value === 'string' ? o.value.trim() : '';
    if (!query || !value) {
      throw new Error('Each KPI item requires "query" and "value" column names.');
    }
    items.push({
      query,
      value,
      label: typeof o.label === 'string' ? o.label : undefined,
      format: normalizeValueFormat(o.format),
      precision: clampPrecisionOpt(o.precision),
      delta: typeof o.delta === 'string' ? o.delta.trim() : undefined,
      deltaFormat: normalizeValueFormat(o.deltaFormat),
      deltaLabel: typeof o.deltaLabel === 'string' ? o.deltaLabel : undefined,
      invertDelta: Boolean(o.invertDelta),
      sparklineQuery: typeof o.sparklineQuery === 'string' ? o.sparklineQuery.trim() : undefined,
      sparklineX: typeof o.sparklineX === 'string' ? o.sparklineX.trim() : undefined,
      sparklineY: typeof o.sparklineY === 'string' ? o.sparklineY.trim() : undefined,
    });
  }
  if (items.length === 0) {
    throw new Error('KPI block contained no valid items.');
  }
  return { items, variant };
}

function normalizeChartConfig(raw: unknown): ReportChartConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Chart block must be a YAML or JSON object.');
  }
  const o = raw as Record<string, unknown>;
  const query = typeof o.query === 'string' ? o.query.trim() : '';
  const x = typeof o.x === 'string' ? o.x.trim() : '';
  const y = typeof o.y === 'string' ? o.y.trim() : '';
  if (!query || !x || !y) {
    throw new Error('Chart block requires "query", "x", and "y" fields.');
  }
  const rawType = typeof o.type === 'string' ? o.type.trim().toLowerCase() : 'line';
  const validTypes: ReportChartType[] = [
    'line',
    'area',
    'bar',
    'bar_horizontal',
    'scatter',
    'stacked_bar',
  ];
  const type: ReportChartType = validTypes.includes(rawType as ReportChartType)
    ? (rawType as ReportChartType)
    : 'line';

  let yDomain: [number, number] | undefined;
  if (
    Array.isArray(o.yDomain) &&
    o.yDomain.length === 2 &&
    typeof o.yDomain[0] === 'number' &&
    typeof o.yDomain[1] === 'number'
  ) {
    yDomain = [o.yDomain[0], o.yDomain[1]];
  }

  let colors: Record<string, string> | undefined;
  if (o.colors && typeof o.colors === 'object' && !Array.isArray(o.colors)) {
    const entries = Object.entries(o.colors as Record<string, unknown>).filter(
      ([k, v]) => Boolean(k.trim()) && typeof v === 'string' && Boolean(v.trim())
    );
    if (entries.length > 0) {
      colors = {};
      for (const [k, v] of entries) colors[k.trim()] = (v as string).trim();
    }
  }

  let curve: ReportChartCurve | undefined;
  if (typeof o.curve === 'string') {
    const c = o.curve.trim().toLowerCase();
    if (c === 'monotone' || c === 'straight' || c === 'step') curve = c;
  }

  let referenceLines: ReportReferenceLine[] | undefined;
  if (Array.isArray(o.referenceLines)) {
    const lines: ReportReferenceLine[] = [];
    for (const item of o.referenceLines) {
      if (typeof item === 'number' && Number.isFinite(item)) {
        lines.push({ y: item });
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const ro = item as Record<string, unknown>;
        if (typeof ro.y === 'number' && Number.isFinite(ro.y)) {
          lines.push({
            y: ro.y,
            label: typeof ro.label === 'string' ? ro.label : undefined,
            color: typeof ro.color === 'string' ? ro.color.trim() : undefined,
            dashed: ro.dashed !== false,
          });
        }
      }
    }
    if (lines.length > 0) referenceLines = lines;
  }

  let referenceBands: ReportReferenceBand[] | undefined;
  if (Array.isArray(o.referenceBands)) {
    const bands: ReportReferenceBand[] = [];
    for (const item of o.referenceBands) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const ro = item as Record<string, unknown>;
        if (
          typeof ro.y1 === 'number' &&
          typeof ro.y2 === 'number' &&
          Number.isFinite(ro.y1) &&
          Number.isFinite(ro.y2)
        ) {
          bands.push({
            y1: ro.y1,
            y2: ro.y2,
            label: typeof ro.label === 'string' ? ro.label : undefined,
            color: typeof ro.color === 'string' ? ro.color.trim() : undefined,
          });
        }
      }
    }
    if (bands.length > 0) referenceBands = bands;
  }

  return {
    query,
    type,
    x,
    y,
    series: typeof o.series === 'string' ? o.series.trim() : undefined,
    color: typeof o.color === 'string' ? o.color.trim() : undefined,
    colors,
    title: typeof o.title === 'string' ? o.title : undefined,
    subtitle: typeof o.subtitle === 'string' ? o.subtitle : undefined,
    xLabel: typeof o.xLabel === 'string' ? o.xLabel : undefined,
    yLabel: typeof o.yLabel === 'string' ? o.yLabel : undefined,
    yFormat: normalizeValueFormat(o.yFormat),
    yPrecision: clampPrecisionOpt(o.yPrecision),
    yDomain,
    curve,
    dateGaps: o.dateGaps === true,
    referenceLines,
    referenceBands,
    height:
      typeof o.height === 'number' && Number.isFinite(o.height)
        ? Math.max(140, Math.min(720, Math.round(o.height)))
        : undefined,
    grid: o.grid !== false,
    width: normalizeBlockWidth(o.width ?? o.span),
    framed: o.framed === true,
  };
}

function normalizeTableConfig(raw: unknown): ReportTableConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Table block must be a YAML or JSON object.');
  }
  const o = raw as Record<string, unknown>;
  const query = typeof o.query === 'string' ? o.query.trim() : '';
  if (!query) {
    throw new Error('Table block requires a "query" field.');
  }

  let columns: (string | ReportTableColumnConfig)[] | undefined;
  if (Array.isArray(o.columns)) {
    columns = [];
    for (const c of o.columns) {
      if (typeof c === 'string') {
        columns.push(c);
      } else if (c && typeof c === 'object' && !Array.isArray(c)) {
        const co = c as Record<string, unknown>;
        if (typeof co.key === 'string' && co.key.trim()) {
          const rawType = typeof co.type === 'string' ? co.type.trim().toLowerCase() : undefined;
          const colType: ReportTableColumnConfig['type'] =
            rawType === 'sparkline' || rawType === 'badge' || rawType === 'text'
              ? rawType
              : undefined;
          columns.push({
            key: co.key.trim(),
            label: typeof co.label === 'string' ? co.label : undefined,
            type: colType,
            format: normalizeValueFormat(co.format),
            precision: clampPrecisionOpt(co.precision),
            align:
              co.align === 'left' || co.align === 'right' || co.align === 'center'
                ? co.align
                : undefined,
            bold: typeof co.bold === 'boolean' ? co.bold : undefined,
            nowrap: typeof co.nowrap === 'boolean' ? co.nowrap : undefined,
            width: normalizeCssWidth(co.width),
            subtextColumn:
              typeof co.subtextColumn === 'string' && co.subtextColumn.trim()
                ? co.subtextColumn.trim()
                : undefined,
            tagColumn:
              typeof co.tagColumn === 'string' && co.tagColumn.trim()
                ? co.tagColumn.trim()
                : undefined,
            toneColumn:
              typeof co.toneColumn === 'string' && co.toneColumn.trim()
                ? co.toneColumn.trim()
                : undefined,
            sparklineLabelsColumn:
              typeof co.sparklineLabelsColumn === 'string' && co.sparklineLabelsColumn.trim()
                ? co.sparklineLabelsColumn.trim()
                : undefined,
            nullLabel:
              typeof co.nullLabel === 'string' && co.nullLabel.trim()
                ? co.nullLabel.trim()
                : undefined,
            linkColumn:
              typeof co.linkColumn === 'string' && co.linkColumn.trim()
                ? co.linkColumn.trim()
                : undefined,
          });
        }
      }
    }
  }

  return {
    query,
    title: typeof o.title === 'string' ? o.title : undefined,
    subtitle: typeof o.subtitle === 'string' ? o.subtitle : undefined,
    rightLabel: typeof o.rightLabel === 'string' ? o.rightLabel : undefined,
    groupBy: typeof o.groupBy === 'string' && o.groupBy.trim() ? o.groupBy.trim() : undefined,
    columns,
    search: o.search !== false,
    pageSize:
      typeof o.pageSize === 'number' && Number.isFinite(o.pageSize)
        ? Math.max(5, Math.min(200, Math.floor(o.pageSize)))
        : 25,
    sortBy: typeof o.sortBy === 'string' ? o.sortBy.trim() : undefined,
    sortDir: o.sortDir === 'asc' || o.sortDir === 'desc' ? o.sortDir : undefined,
    width: normalizeBlockWidth(o.width ?? o.span),
    framed: o.framed === true,
  };
}

function normalizeCssWidth(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 && raw <= 1200) {
    return `${Math.round(raw)}px`;
  }
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (/^\d+(?:\.\d+)?(?:px|rem|em|%|ch)$/.test(t)) return t;
  }
  return undefined;
}

function normalizeSourceColumns(raw: unknown): ReportSourceColumnSchema[] | undefined {
  const mapSqlType = (t: unknown): 'TEXT' | 'INTEGER' | 'REAL' | undefined => {
    if (typeof t !== 'string') return undefined;
    const u = t.trim().toUpperCase();
    if (u === 'INT' || u === 'INTEGER' || u === 'BOOL' || u === 'BOOLEAN') return 'INTEGER';
    if (u === 'REAL' || u === 'FLOAT' || u === 'DOUBLE' || u === 'NUMBER' || u === 'NUMERIC') return 'REAL';
    if (u === 'TEXT' || u === 'STRING' || u === 'DATE') return 'TEXT';
    return undefined;
  };
  if (Array.isArray(raw)) {
    const cols: ReportSourceColumnSchema[] = [];
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        cols.push({ name: item.trim() });
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const io = item as Record<string, unknown>;
        if (typeof io.name === 'string' && io.name.trim()) {
          cols.push({ name: io.name.trim(), type: mapSqlType(io.type) });
        }
      }
    }
    return cols.length > 0 ? cols : undefined;
  }
  if (raw && typeof raw === 'object') {
    const cols: ReportSourceColumnSchema[] = [];
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (k.trim()) cols.push({ name: k.trim(), type: mapSqlType(v) });
    }
    return cols.length > 0 ? cols : undefined;
  }
  return undefined;
}

function normalizeBlockWidth(raw: unknown): ReportBlockWidth | undefined {
  if (typeof raw !== 'string') return undefined;
  const w = raw.trim().toLowerCase();
  if (w === 'half' || w === '1/2' || w === '50%') return 'half';
  if (w === 'full' || w === '100%') return 'full';
  return undefined;
}

function clampPrecisionOpt(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.min(20, Math.floor(raw)));
}

function normalizeValueFormat(raw: unknown): ReportValueFormat | undefined {
  if (typeof raw !== 'string') return undefined;
  const f = raw.trim().toLowerCase();
  if (
    f === 'number' ||
    f === 'integer' ||
    f === 'percent' ||
    f === 'percent_points' ||
    f === 'signed_percent' ||
    f === 'signed_percent_points' ||
    f === 'signed_number' ||
    f === 'currency' ||
    f === 'duration_s' ||
    f === 'bytes'
  ) {
    return f;
  }
  return undefined;
}

/**
 * Lightweight, zero-dependency YAML subset parser tailored for Cubic Report frontmatter
 * and declarative config blocks (`kpi`, `chart`, `table`).
 * Supports nested maps, sequence items (`- scalar` and `- key: value`), inline arrays `[...]`,
 * quoted strings, booleans, numbers, nulls, and `#` comments.
 */
export function parseLooseYaml(input: string): unknown {
  const rawLines = input.split(/\r?\n/);
  interface YLine {
    indent: number;
    text: string;
  }
  const lines: YLine[] = [];
  let openBrackets = 0;

  for (const raw of rawLines) {
    const stripped = stripInlineComment(raw);
    const trimmed = stripped.trim();
    if (!trimmed) continue;

    if (openBrackets > 0 && lines.length > 0) {
      lines[lines.length - 1].text += ` ${trimmed}`;
      openBrackets = Math.max(0, openBrackets + countBracketDelta(trimmed));
      continue;
    }

    const indent = stripped.length - stripped.trimStart().length;
    lines.push({ indent, text: trimmed });
    openBrackets = Math.max(0, countBracketDelta(trimmed));
  }
  if (openBrackets > 0) {
    throw new Error('Unclosed "[" in YAML bracketed list.');
  }
  if (lines.length === 0) return {};

  let idx = 0;

  const parseNode = (minIndent: number): unknown => {
    if (idx >= lines.length) return null;
    const first = lines[idx];
    if (first.text.startsWith('[') && first.text.endsWith(']')) {
      idx += 1;
      return parseScalar(first.text);
    }
    if (first.text.startsWith('- ') || first.text === '-') {
      return parseSequence(first.indent);
    }
    return parseMapping(Math.max(minIndent, first.indent));
  };

  const parseSequence = (seqIndent: number): unknown[] => {
    const arr: unknown[] = [];
    while (idx < lines.length) {
      const cur = lines[idx];
      if (cur.indent < seqIndent) break;
      if (cur.indent > seqIndent) break;
      if (!(cur.text.startsWith('- ') || cur.text === '-')) break;

      const rest = cur.text === '-' ? '' : cur.text.slice(2).trim();
      idx += 1;

      if (!rest) {
        if (idx < lines.length && lines[idx].indent > seqIndent) {
          arr.push(parseNode(lines[idx].indent));
        } else {
          arr.push(null);
        }
        continue;
      }

      const kv = splitKeyValue(rest);
      if (kv) {
        // Inline object starting on the `- key: val` line
        const obj: Record<string, unknown> = {};
        if (kv.value === '') {
          if (idx < lines.length && lines[idx].indent > seqIndent) {
            obj[kv.key] = parseNode(lines[idx].indent);
          } else {
            obj[kv.key] = null;
          }
        } else {
          obj[kv.key] = parseScalar(kv.value);
        }
        // Absorb subsequent indented sibling keys belonging to this list item
        while (idx < lines.length && lines[idx].indent > seqIndent) {
          const sub = lines[idx];
          const subKv = splitKeyValue(sub.text);
          if (!subKv) break;
          idx += 1;
          if (subKv.value === '') {
            if (idx < lines.length && lines[idx].indent > sub.indent) {
              obj[subKv.key] = parseNode(lines[idx].indent);
            } else {
              obj[subKv.key] = null;
            }
          } else {
            obj[subKv.key] = parseScalar(subKv.value);
          }
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
      }
    }
    return arr;
  };

  const parseMapping = (mapIndent: number): Record<string, unknown> => {
    const obj: Record<string, unknown> = {};
    while (idx < lines.length) {
      const cur = lines[idx];
      if (cur.indent < mapIndent) break;
      if (cur.indent > mapIndent) break;
      if (cur.text.startsWith('- ') || cur.text === '-') break;
      const kv = splitKeyValue(cur.text);
      if (!kv) {
        idx += 1;
        continue;
      }
      idx += 1;
      if (kv.value === '') {
        if (
          idx < lines.length &&
          (lines[idx].indent > cur.indent ||
            (lines[idx].indent === cur.indent &&
              (lines[idx].text.startsWith('- ') || lines[idx].text === '-')))
        ) {
          obj[kv.key] = parseNode(lines[idx].indent);
        } else {
          obj[kv.key] = null;
        }
      } else {
        obj[kv.key] = parseScalar(kv.value);
      }
    }
    return obj;
  };

  return parseNode(lines[0].indent);
}

function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    // Only enter quoted mode when the quote starts a token (prevents apostrophes like "Team's" from eating # comments)
    if ((ch === '"' || ch === "'") && (i === 0 || /[\s:[\],{]/.test(line[i - 1]))) {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitKeyValue(text: string): { key: string; value: string } | null {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ':' && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
      const rawKey = text.slice(0, i).trim();
      const key = unquoteString(rawKey);
      const value = text.slice(i + 1).trim();
      return { key, value };
    }
  }
  return null;
}

function unquoteString(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (!s || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return unquoteString(s);
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    try {
      return JSON.parse(s);
    } catch {
      const inner = s.slice(1, -1).trim();
      if (!inner) return [];
      return splitFlowArrayItems(inner).map((part) => parseScalar(part));
    }
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    try {
      return JSON.parse(s);
    } catch {
      return s;
    }
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function countBracketDelta(text: string): number {
  let delta = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if ((ch === '"' || ch === "'") && (i === 0 || /[\s:[\],{]/.test(text[i - 1]))) {
      quote = ch;
    } else if (ch === '[') {
      delta += 1;
    } else if (ch === ']') {
      delta -= 1;
    }
  }
  return delta;
}

function splitFlowArrayItems(inner: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"') {
        if (i + 1 < inner.length) cur += inner[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '[') {
      depth += 1;
      cur += ch;
    } else if (ch === ']') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  // Ignore Prettier-style trailing commas (`[a, b,]`) instead of pushing an empty/null item
  if (cur.trim().length > 0) parts.push(cur);
  return parts;
}
