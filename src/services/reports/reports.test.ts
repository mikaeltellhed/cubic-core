import { describe, expect, it } from 'vitest';
import { parseLooseYaml, parseReportMarkdown } from './parser';
import { parseCsv, parseTextToRows } from './dataLoader';
import { executeReportQueries, formatReportValue } from './sqlEngine';
import { renderMarkdownToHtml } from '../../utils/markdown';

describe('Cubic Reports — parser & YAML subset', () => {
  it('parses frontmatter sources, SQL, KPI, chart, table, and prose blocks in document order', () => {
    const md = `---
title: Nightly Eval Dashboard
sources:
  runs:
    repo: madetrail/eval-results
    path: runs/
    format: json
    limit: 30
  latest:
    repo: madetrail/eval-results
    path: latest.json
    pathKey: data.cases
---

# Overview

Summary prose with a regular code block:

\`\`\`ts
const x = 1;
\`\`\`

\`\`\`sql summary
SELECT COUNT(*) AS n, AVG(pass_rate) AS avg_pass FROM runs
\`\`\`

\`\`\`kpi
- query: summary
  value: avg_pass
  label: Avg Pass Rate
  format: percent
- query: summary
  value: n
  label: Total Runs
  format: integer
\`\`\`

\`\`\`chart
query: summary
type: line
x: run_date
y: pass_rate
yDomain: [0, 1]
yFormat: percent
title: Trend
\`\`\`

\`\`\`table
query: summary
title: Runs Table
sortBy: run_date
sortDir: desc
columns:
  - key: run_date
    label: Date
  - key: pass_rate
    label: Pass Rate
    format: percent
\`\`\`
`;

    const parsed = parseReportMarkdown(md, 'madetrail/madetrail-core');
    expect(parsed.isCubicReport).toBe(true);
    expect(parsed.title).toBe('Nightly Eval Dashboard');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.sources).toEqual([
      {
        name: 'runs',
        repo: 'madetrail/eval-results',
        path: 'runs/',
        ref: undefined,
        format: 'json',
        pathKey: undefined,
        limit: 30,
      },
      {
        name: 'latest',
        repo: 'madetrail/eval-results',
        path: 'latest.json',
        ref: undefined,
        format: undefined,
        pathKey: 'data.cases',
        limit: undefined,
      },
    ]);

    expect(parsed.blocks.map((b) => b.kind)).toEqual([
      'markdown',
      'sql',
      'kpi',
      'chart',
      'table',
    ]);
    expect(parsed.sqlQueries).toHaveLength(1);
    expect(parsed.sqlQueries[0].name).toBe('summary');

    const kpiBlock = parsed.blocks[2];
    expect(kpiBlock.kind).toBe('kpi');
    if (kpiBlock.kind === 'kpi') {
      expect(kpiBlock.items).toHaveLength(2);
      expect(kpiBlock.items[0]).toMatchObject({
        query: 'summary',
        value: 'avg_pass',
        format: 'percent',
      });
    }

    const chartBlock = parsed.blocks[3];
    expect(chartBlock.kind).toBe('chart');
    if (chartBlock.kind === 'chart') {
      expect(chartBlock.config).toMatchObject({
        type: 'line',
        yDomain: [0, 1],
        yFormat: 'percent',
        title: 'Trend',
      });
    }

    const tableBlock = parsed.blocks[4];
    expect(tableBlock.kind).toBe('table');
    if (tableBlock.kind === 'table') {
      expect(tableBlock.config?.columns).toEqual([
        {
          key: 'run_date',
          label: 'Date',
          type: undefined,
          format: undefined,
          precision: undefined,
          align: undefined,
          bold: undefined,
          subtextColumn: undefined,
          tagColumn: undefined,
          toneColumn: undefined,
          sparklineLabelsColumn: undefined,
          linkColumn: undefined,
        },
        {
          key: 'pass_rate',
          label: 'Pass Rate',
          type: undefined,
          format: 'percent',
          precision: undefined,
          align: undefined,
          bold: undefined,
          subtextColumn: undefined,
          tagColumn: undefined,
          toneColumn: undefined,
          sparklineLabelsColumn: undefined,
          linkColumn: undefined,
        },
      ]);
    }
  });

  it('parses minimal KPI variant and grouped analytical table columns (sparkline, subtext, tag, badge)', () => {
    const md = `\`\`\`kpi
variant: minimal
items:
  - query: counts
    value: total
    label: cases
\`\`\`

\`\`\`table
query: eval_grid
title: EPD evals
subtitle: Night of 27 December 2026
rightLabel: GWP-total, A1–A3
groupBy: category
search: false
columns:
  - key: case_name
    label: Case
    bold: true
    tagColumn: tag
    linkColumn: detail_url
  - key: series
    label: Last 8 nights
    type: sparkline
    sparklineLabelsColumn: nights
    toneColumn: status
  - key: latest
    label: Latest result
    format: number
    precision: 1
    subtextColumn: unit
  - key: delta
    label: Against previous 5
    format: signed_percent
  - key: status
    label: Status
    type: badge
\`\`\`
`;
    const parsed = parseReportMarkdown(md);
    const kpi = parsed.blocks[0];
    expect(kpi.kind).toBe('kpi');
    if (kpi.kind === 'kpi') {
      expect(kpi.variant).toBe('minimal');
      expect(kpi.items[0].label).toBe('cases');
    }
    const tbl = parsed.blocks[1];
    expect(tbl.kind).toBe('table');
    if (tbl.kind === 'table') {
      expect(tbl.config?.subtitle).toBe('Night of 27 December 2026');
      expect(tbl.config?.rightLabel).toBe('GWP-total, A1–A3');
      expect(tbl.config?.groupBy).toBe('category');
      expect(tbl.config?.search).toBe(false);
      expect(tbl.config?.columns?.[0]).toMatchObject({
        key: 'case_name',
        linkColumn: 'detail_url',
      });
      expect(tbl.config?.columns?.[1]).toMatchObject({
        key: 'series',
        type: 'sparkline',
        sparklineLabelsColumn: 'nights',
        toneColumn: 'status',
      });
      expect(tbl.config?.columns?.[2]).toMatchObject({
        key: 'latest',
        precision: 1,
        subtextColumn: 'unit',
      });
      expect(tbl.config?.columns?.[3]).toMatchObject({
        key: 'delta',
        format: 'signed_percent',
      });
    }
  });

  it('marks plain discussions without frontmatter sources or declarative blocks as non-Cubic reports', () => {
    const plain = `Just a regular discussion.\n\n\`\`\`sql\nSELECT 1;\n\`\`\``;
    const parsed = parseReportMarkdown(plain);
    expect(parsed.isCubicReport).toBe(false);
    expect(parsed.blocks).toHaveLength(1);
    expect(parsed.blocks[0].kind).toBe('markdown');
  });

  it('parses YAML comments, quoted strings, and inline arrays cleanly', () => {
    const res = parseLooseYaml(`
# leading comment
title: "Nightly: Eval #1"
enabled: true
bounds: [0, 100] # trailing comment
`);
    expect(res).toEqual({
      title: 'Nightly: Eval #1',
      enabled: true,
      bounds: [0, 100],
    });
  });
});

describe('Cubic Reports — data parsers (JSON, JSONL, CSV)', () => {
  it('parses CSV with quoted commas, escaped quotes, and numeric/boolean coercion', () => {
    const csv = `run_date,suite,pass_rate,passed,notes
2026-12-29,"core, ""v2""",0.95,true,clean
2026-12-30,harvester,0.88,false,"timeout, retry"`;
    const rows = parseCsv(csv, 'evals.csv');
    expect(rows).toEqual([
      {
        run_date: '2026-12-29',
        suite: 'core, "v2"',
        pass_rate: 0.95,
        passed: 1,
        notes: 'clean',
        _source_file: 'evals.csv',
      },
      {
        run_date: '2026-12-30',
        suite: 'harvester',
        pass_rate: 0.88,
        passed: 0,
        notes: 'timeout, retry',
        _source_file: 'evals.csv',
      },
    ]);
  });

  it('extracts nested arrays via pathKey and handles JSONL', () => {
    const json = JSON.stringify({ meta: { version: 2 }, data: { cases: [{ id: 1, ok: true }] } });
    expect(parseTextToRows(json, 'json', 'data.cases', 'run.json')).toEqual([
      { id: 1, ok: true, _source_file: 'run.json' },
    ]);

    const jsonl = `{"id":"a","score":0.9}\n{"id":"b","score":1.0}\n`;
    expect(parseTextToRows(jsonl, 'jsonl')).toEqual([
      { id: 'a', score: 0.9 },
      { id: 'b', score: 1.0 },
    ]);
  });
});

describe('Cubic Reports — sql.js execution engine', () => {
  it('executes SELECT, window functions, CTEs, and JSON1 extraction in-memory', async () => {
    const tables = {
      runs: [
        { run_date: '2026-12-28', pass_rate: 0.85, meta: { p95_ms: 420 } },
        { run_date: '2026-12-29', pass_rate: 0.9, meta: { p95_ms: 390 } },
        { run_date: '2026-12-30', pass_rate: 0.95, meta: { p95_ms: 350 } },
      ],
    };

    const { results } = await executeReportQueries(tables, [
      {
        name: 'latest',
        sql: `
          WITH ordered AS (
            SELECT
              run_date,
              pass_rate,
              pass_rate - LAG(pass_rate) OVER (ORDER BY run_date) AS delta,
              json_extract(meta, '$.p95_ms') AS p95_ms
            FROM runs
          )
          SELECT * FROM ordered ORDER BY run_date DESC LIMIT 1
        `,
      },
      {
        name: 'blocked_write',
        sql: `DROP TABLE runs`,
      },
    ]);

    expect(results.latest.error).toBeUndefined();
    expect(results.latest.rows).toHaveLength(1);
    expect(results.latest.rows[0].run_date).toBe('2026-12-30');
    expect(Number(results.latest.rows[0].pass_rate)).toBeCloseTo(0.95, 4);
    expect(Number(results.latest.rows[0].delta)).toBeCloseTo(0.05, 4);
    expect(results.latest.rows[0].p95_ms).toBe(350);

    // Non-read-only SQL is rejected cleanly
    expect(results.blocked_write.error).toContain('read-only');
  });

  it('creates empty built-in cubic_issues and cubic_pull_requests tables with full schemas', async () => {
    const { results } = await executeReportQueries(
      { cubic_issues: [], cubic_pull_requests: [] },
      [
        {
          name: 'empty_check',
          sql: `SELECT COUNT(*) AS merged_prs FROM cubic_pull_requests WHERE merged = 1`,
        },
        {
          name: 'empty_list',
          sql: `SELECT number, title, state, author, head_ref FROM cubic_pull_requests ORDER BY updated_at DESC`,
        },
      ]
    );
    expect(results.empty_check.error).toBeUndefined();
    expect(results.empty_check.rows).toEqual([{ merged_prs: 0 }]);
    expect(results.empty_list.error).toBeUndefined();
    expect(results.empty_list.rows).toEqual([]);
  });

  it('formats KPI and table values accurately', () => {
    expect(formatReportValue(0.942, 'percent')).toBe('94.2%');
    expect(formatReportValue(94.2, 'percent')).toBe('94.2%');
    expect(formatReportValue(0.076, 'signed_percent')).toBe('+7.6%');
    expect(formatReportValue(-0.005, 'signed_percent')).toBe('−0.5%');
    expect(formatReportValue(0, 'signed_percent')).toBe('+0.0%');
    expect(formatReportValue(-12.3, 'signed_number', 1)).toBe('−12.3');
    expect(formatReportValue(0.45, 'duration_s')).toBe('450ms');
    expect(formatReportValue(12.34, 'duration_s')).toBe('12.3s');
    expect(formatReportValue(125, 'duration_s')).toBe('2m 5s');
    expect(formatReportValue(2048, 'bytes')).toBe('2.0 KB');
    expect(formatReportValue(null, 'number')).toBe('—');
  });
});

describe('Markdown rendering polish for Reports', () => {
  it('links #123 in prose while preserving #123 inside inline code and fenced code blocks', () => {
    const html = renderMarkdownToHtml(
      'Fixed #42 and kept `#99` literal.\n\n```sql\n-- comment #77\nSELECT 1;\n```',
      { repoFullName: 'acme/app' }
    );
    expect(html).toContain('data-issue-ref="42"');
    expect(html).not.toContain('data-issue-ref="99"');
    expect(html).not.toContain('data-issue-ref="77"');
  });

  it('allows safe <details>/<summary> tags while escaping other raw HTML', () => {
    const html = renderMarkdownToHtml(
      '<details><summary>Trace</summary>\n\nHello\n\n</details>\n\n<script>alert(1)</script>'
    );
    expect(html).toContain('<details>');
    expect(html).toContain('<summary>Trace</summary>');
    expect(html).toContain('</details>');
    expect(html).not.toContain('<script>');
  });
});
