import { describe, expect, it } from 'vitest';
import { parseLooseYaml, parseReportMarkdown } from './parser';
import { parseCsv, parseTextToRows, parseTextToRowsWithWarnings } from './dataLoader';
import { executeReportQueries, formatReportValue } from './sqlEngine';
import { validateReadOnlySingleStatement } from './sqlWorker';
import { validateReportDocument } from './validator';
import { validateRepoContentsTarget } from '../githubApi';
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
          nowrap: undefined,
          width: undefined,
          subtextColumn: undefined,
          tagColumn: undefined,
          toneColumn: undefined,
          sparklineLabelsColumn: undefined,
          nullLabel: undefined,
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
          nowrap: undefined,
          width: undefined,
          subtextColumn: undefined,
          tagColumn: undefined,
          toneColumn: undefined,
          sparklineLabelsColumn: undefined,
          nullLabel: undefined,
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

  it('parses YAML comments, quoted strings, unindented sequences, apostrophes, and flow arrays cleanly', () => {
    const res = parseLooseYaml(`
# leading comment
title: "Nightly: Eval #1"
subtitle: What's new # trailing comment
enabled: true
bounds: [0, 100] # trailing comment
labels: ['a, b', "c, d"]
columns:
- key: id
  label: ID
- key: score
  label: Score
`);
    expect(res).toEqual({
      title: 'Nightly: Eval #1',
      subtitle: "What's new",
      enabled: true,
      bounds: [0, 100],
      labels: ['a, b', 'c, d'],
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'score', label: 'Score' },
      ],
    });
  });

  it('ignores inline triple backticks and unclosed fences, warns on duplicate SQL names, and clamps precision', () => {
    const md = `Intro mentioning \`\`\`sql fake\`\`\` inline.

\`\`\`sql dup
SELECT 1 AS a
\`\`\`

\`\`\`sql dup
SELECT 2 AS a
\`\`\`

\`\`\`kpi
- query: dup
  value: a
  precision: 99
- query: dup
  value: a
  precision: -5
\`\`\`

\`\`\`sql unclosed
SELECT 3 AS b`;

    const parsed = parseReportMarkdown(md);
    expect(parsed.isCubicReport).toBe(true);
    // Inline fake fence & unclosed fence are ignored; duplicate SQL warns while preserving both blocks
    expect(parsed.sqlQueries).toHaveLength(2);
    expect(parsed.warnings.some((w) => w.includes('Duplicate SQL query name'))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes('Ignored unclosed'))).toBe(true);
    const kpi = parsed.blocks.find((b) => b.kind === 'kpi');
    expect(kpi?.kind).toBe('kpi');
    if (kpi?.kind === 'kpi') {
      expect(kpi.variant).toBe('frameless');
      expect(kpi.items[0].precision).toBe(20);
      expect(kpi.items[1].precision).toBe(0);
    }
  });

  it('parses layout mode, width: half, framed option, and extracts H2/H3 headings while skipping fenced code blocks', () => {
    const md = `---
title: Ops Dashboard
layout: dashboard
---

## Summary

\`\`\`md
## Not A Real Heading
\`\`\`

### By Region

## Summary

\`\`\`chart
query: trend
type: area
x: day
y: count
width: half
framed: true
\`\`\`

\`\`\`table
query: top
span: 1/2
\`\`\`
`;
    const parsed = parseReportMarkdown(md);
    expect(parsed.layout).toBe('dashboard');
    expect(parsed.headings).toEqual([
      { id: 'summary', text: 'Summary', level: 2 },
      { id: 'by-region', text: 'By Region', level: 3 },
      { id: 'summary-2', text: 'Summary', level: 2 },
    ]);
    const chart = parsed.blocks.find((b) => b.kind === 'chart');
    expect(chart?.kind).toBe('chart');
    if (chart?.kind === 'chart') {
      expect(chart.config?.width).toBe('half');
      expect(chart.config?.framed).toBe(true);
    }
    const tbl = parsed.blocks.find((b) => b.kind === 'table');
    expect(tbl?.kind).toBe('table');
    if (tbl?.kind === 'table') {
      expect(tbl.config?.width).toBe('half');
      expect(tbl.config?.framed).toBe(false);
    }
  });
});

describe('Cubic Reports — security & path validation', () => {
  it('blocks path traversal, encoded dots, backslashes, and unsafe repo segments', () => {
    expect(validateRepoContentsTarget('acme', 'evals', '../secret.json')).toBeNull();
    expect(validateRepoContentsTarget('acme', 'evals', 'runs/../../secret.json')).toBeNull();
    expect(validateRepoContentsTarget('acme', 'evals', 'runs/%2e%2e/secret.json')).toBeNull();
    expect(validateRepoContentsTarget('acme', 'evals', 'runs\\file.json')).toBeNull();
    expect(validateRepoContentsTarget('acme', '..', 'runs/a.json')).toBeNull();
    expect(validateRepoContentsTarget('.', 'evals', 'runs/a.json')).toBeNull();
    expect(validateRepoContentsTarget('acme/evil', 'evals', 'runs/a.json')).toBeNull();

    expect(validateRepoContentsTarget('acme', 'evals', '/runs/2026-12-30.json/')).toEqual({
      encodedOwner: 'acme',
      encodedRepo: 'evals',
      encodedPath: 'runs/2026-12-30.json',
      cleanPath: 'runs/2026-12-30.json',
    });
  });

  it('rejects stacked statements, mutating CTEs, PRAGMA, and ATTACH while allowing read-only replace() and release columns', () => {
    expect(validateReadOnlySingleStatement('SELECT 1; DROP TABLE runs;')).toBeTruthy();
    expect(validateReadOnlySingleStatement('WITH x AS (SELECT 1) DELETE FROM runs')).toBeTruthy();
    expect(validateReadOnlySingleStatement('PRAGMA query_only = OFF')).toBeTruthy();
    expect(validateReadOnlySingleStatement("ATTACH DATABASE ':memory:' AS aux")).toBeTruthy();
    expect(validateReadOnlySingleStatement("REPLACE INTO runs VALUES (1)")).toBeTruthy();
    expect(validateReadOnlySingleStatement('RELEASE SAVEPOINT sp1')).toBeTruthy();
    expect(validateReadOnlySingleStatement('COMMIT')).toBeTruthy();
    expect(validateReadOnlySingleStatement('BEGIN TRANSACTION')).toBeTruthy();
    expect(
      validateReadOnlySingleStatement(
        "-- leading comment ; drop\nSELECT replace(model, '-', ' ') AS m, release, \"commit\", 'hello; drop' AS s, /* block ; */ 1 AS n FROM runs;"
      )
    ).toBeNull();
  });
});

describe('Cubic Reports — data parsers (JSON, JSONL, CSV)', () => {
  it('parses CSV with quoted commas, escaped quotes, BOM, preserved quoted strings, leading zeros, big ints, and duplicate headers', () => {
    const csv = `\uFEFFrun_date,zip,code,big_id,version,pass_rate,passed,score,score,score_2,notes
2026-12-29,"02134",007,12345678901234567890,"1.10",0.95,true,10,20,30,"core, ""v2"""
2026-12-30,"00123",008,42,"2.00",0.88,false,15,25,35,"timeout, retry"`;
    const rows = parseCsv(csv, 'evals.csv');
    expect(rows).toEqual([
      {
        run_date: '2026-12-29',
        zip: '02134',
        code: '007',
        big_id: '12345678901234567890',
        version: '1.10',
        pass_rate: 0.95,
        passed: 1,
        score: 10,
        score_2: 20,
        score_2_2: 30,
        notes: 'core, "v2"',
        _source_file: 'evals.csv',
      },
      {
        run_date: '2026-12-30',
        zip: '00123',
        code: '008',
        big_id: 42,
        version: '2.00',
        pass_rate: 0.88,
        passed: 0,
        score: 15,
        score_2: 25,
        score_2_2: 35,
        notes: 'timeout, retry',
        _source_file: 'evals.csv',
      },
    ]);
  });

  it('extracts nested arrays via pathKey and skips malformed JSONL lines with warnings', () => {
    const json = JSON.stringify({ meta: { version: 2 }, data: { cases: [{ id: 1, ok: true }] } });
    expect(parseTextToRows(json, 'json', 'data.cases', 'run.json')).toEqual([
      { id: 1, ok: true, _source_file: 'run.json' },
    ]);

    const jsonl = `{"id":"a","score":0.9}\n{bad json line\n{"id":"b","score":1.0}\n`;
    const parsedJsonl = parseTextToRowsWithWarnings(jsonl, 'jsonl', undefined, 'history.jsonl');
    expect(parsedJsonl.rows).toEqual([
      { id: 'a', score: 0.9, _source_file: 'history.jsonl' },
      { id: 'b', score: 1.0, _source_file: 'history.jsonl' },
    ]);
    expect(parsedJsonl.warnings.some((w) => w.includes('Skipped malformed JSONL at line 2'))).toBe(
      true
    );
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
      {
        name: 'blocked_stacked',
        sql: `SELECT 1; DROP TABLE runs;`,
      },
      {
        name: 'blocked_cte_write',
        sql: `WITH x AS (SELECT 1) DELETE FROM runs`,
      },
      {
        name: 'blocked_pragma',
        sql: `PRAGMA query_only = OFF`,
      },
    ]);

    expect(results.latest.error).toBeUndefined();
    expect(results.latest.rows).toHaveLength(1);
    expect(results.latest.rows[0].run_date).toBe('2026-12-30');
    expect(Number(results.latest.rows[0].pass_rate)).toBeCloseTo(0.95, 4);
    expect(Number(results.latest.rows[0].delta)).toBeCloseTo(0.05, 4);
    expect(results.latest.rows[0].p95_ms).toBe(350);

    // Non-read-only & stacked SQL is rejected cleanly
    expect(results.blocked_write.error).toContain('read-only');
    expect(results.blocked_stacked.error).toContain('single read-only SQL statement');
    expect(results.blocked_cte_write.error).toContain('read-only');
    expect(results.blocked_pragma.error).toContain('read-only');
  });

  it('handles case-insensitive duplicate columns, colliding JOIN columns (id, id, id_2), replace(), and maxRowsPerQuery truncation', async () => {
    const { results } = await executeReportQueries(
      {
        items: [
          { id: 1, id_2: 99, model: 'claude-opus', release: 'v1' },
          { id: 2, id_2: 100, model: 'gpt-astra', release: 'v2' },
          { id: 3, id_2: 101, model: 'gemini-pro', release: 'v3' },
        ],
        dups: [{ code: 'a', CODE: 'b' }],
      },
      [
        {
          name: 'joined',
          sql: "SELECT a.id, b.id, a.id_2, replace(a.model, '-', ' ') AS label, a.release FROM items a JOIN items b ON a.id = b.id ORDER BY a.id",
        },
        { name: 'capped', sql: 'SELECT id FROM items ORDER BY id' },
        { name: 'case_dups', sql: 'SELECT * FROM dups' },
      ],
      { maxRowsPerQuery: 2 }
    );

    expect(results.joined.error).toBeUndefined();
    expect(results.joined.columns).toEqual(['id', 'id_2', 'id_2_2', 'label', 'release']);
    expect(results.joined.rows).toHaveLength(2);
    expect(results.joined.truncated).toBe(true);
    expect(results.joined.rows[0]).toEqual({
      id: 1,
      id_2: 1,
      id_2_2: 99,
      label: 'claude opus',
      release: 'v1',
    });

    expect(results.capped.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(results.capped.truncated).toBe(true);
    expect(results.case_dups.columns).toEqual(['code', 'CODE_2']);
    expect(results.case_dups.rows).toEqual([{ code: 'a', CODE_2: 'b' }]);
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

  it('materializes declared source columns for empty [] sources and validates reports end-to-end', async () => {
    const md = `---
title: Eval Check
sources:
  results:
    repo: acme/eval-results
    path: results.json
    columns:
      - run_date
      - case_id
      - result
      - hours
---

\`\`\`sql summary
SELECT COUNT(*) AS n, SUM(CASE WHEN result = 'Accepted' THEN 1 ELSE 0 END) AS accepted, AVG(hours) AS avg_h
FROM results
\`\`\`

\`\`\`chart
query: summary
type: stacked_bar
x: run_date
y: n
curve: straight
dateGaps: true
yPrecision: 0
colors:
  Accepted: green
  Failed: red
referenceLines:
  - y: 10
    label: Target
    color: green
referenceBands:
  - y1: 8
    y2: 12
    label: Band
    color: green
\`\`\`

\`\`\`table
query: summary
columns:
  - key: n
    width: 120
    nowrap: true
  - key: accepted
    type: sparkline
    nullLabel: Not accepted
\`\`\`
`;
    const parsed = parseReportMarkdown(md);
    expect(parsed.sources[0].columns?.map((c) => c.name)).toEqual([
      'run_date',
      'case_id',
      'result',
      'hours',
    ]);
    const chartBlock = parsed.blocks.find((b) => b.kind === 'chart');
    expect(chartBlock?.kind).toBe('chart');
    if (chartBlock?.kind === 'chart') {
      expect(chartBlock.config?.colors).toEqual({ Accepted: 'green', Failed: 'red' });
      expect(chartBlock.config?.curve).toBe('straight');
      expect(chartBlock.config?.dateGaps).toBe(true);
      expect(chartBlock.config?.yPrecision).toBe(0);
      expect(chartBlock.config?.referenceLines?.[0]).toMatchObject({ y: 10, label: 'Target' });
      expect(chartBlock.config?.referenceBands?.[0]).toMatchObject({ y1: 8, y2: 12, label: 'Band' });
    }
    const tableBlock = parsed.blocks.find((b) => b.kind === 'table');
    expect(tableBlock?.kind).toBe('table');
    if (tableBlock?.kind === 'table') {
      expect(tableBlock.config?.columns?.[0]).toMatchObject({ width: '120px', nowrap: true });
      expect(tableBlock.config?.columns?.[1]).toMatchObject({ nullLabel: 'Not accepted' });
    }

    // Empty [] source succeeds SQL execution thanks to `columns:`, and validator flags the missing chart x column `run_date`
    const check = await validateReportDocument(md, { results: [] });
    expect(check.queries[0].error).toBeUndefined();
    expect(check.queries[0].rowCount).toBe(1);
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.message.includes('x "run_date" not found'))).toBe(true);
  });

  it('parses Prettier-formatted multi-line bracketed YAML lists with trailing commas (issue #8)', () => {
    const md = `---
title: Multi-line Arrays
sources:
  results:
    repo: a/b
    path: r.json
    columns:
      [
        day,
        n,
      ]
  inline_wrap:
    repo: a/b
    path: i.json
    columns: [
      'a, b',
      c,
    ]
---

\`\`\`sql q
SELECT day, n FROM results
\`\`\`
`;
    const parsed = parseReportMarkdown(md);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.sources[0].columns?.map((c) => c.name)).toEqual(['day', 'n']);
    expect(parsed.sources[1].columns?.map((c) => c.name)).toEqual(['a, b', 'c']);
  });

  it('formats KPI and table values accurately with explicit percent scales and edge-case rounding', () => {
    // Ratio scale (percent / signed_percent)
    expect(formatReportValue(0.942, 'percent')).toBe('94.2%');
    expect(formatReportValue(2.0, 'percent')).toBe('200%');
    expect(formatReportValue(0.076, 'signed_percent')).toBe('+7.6%');
    expect(formatReportValue(-0.005, 'signed_percent')).toBe('−0.5%');
    expect(formatReportValue(0, 'signed_percent')).toBe('+0.0%');
    expect(formatReportValue(-0.00001, 'signed_percent')).toBe('+0.0%');

    // Explicit 0-100 scale (percent_points / signed_percent_points)
    expect(formatReportValue(94.2, 'percent_points')).toBe('94.2%');
    expect(formatReportValue(0.8, 'signed_percent_points')).toBe('+0.8%');
    expect(formatReportValue(-0.001, 'signed_percent_points')).toBe('+0.0%');

    expect(formatReportValue(-12.3, 'signed_number', 1)).toBe('−12.3');
    expect(formatReportValue(-489, 'number', 1)).toBe('−489.0');
    expect(formatReportValue(-42, 'integer')).toBe('−42');
    expect(formatReportValue(0.8, 'percent', 0)).toBe('80%');
    expect(formatReportValue(1.0, 'percent', 0)).toBe('100%');
    expect(formatReportValue(0.45, 'duration_s')).toBe('450ms');
    expect(formatReportValue(12.34, 'duration_s')).toBe('12.3s');
    expect(formatReportValue(119.8, 'duration_s')).toBe('2m 0s');
    expect(formatReportValue(125, 'duration_s')).toBe('2m 5s');
    expect(formatReportValue(-125, 'duration_s')).toBe('−2m 5s');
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
