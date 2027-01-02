import { describe, expect, it } from 'vitest';
import { compileReport } from './compiler';
import type { StateVarSpec } from './schema';
import {
  evaluateAst,
  evaluateTemplate,
  evaluateTemplateString,
  parseExpression,
  parseTemplate,
} from './expr';
import { createReportSqlSession } from './sqlEngine';
import { analyzeSqlQuery, buildSqlBindParams } from './sqlParams';
import {
  applyStateActions,
  buildReportStateQueryString,
  buildRowPartitionMap,
  createInitialState,
  decodeSafeJsonArray,
  hydrateStateFromSearchParams,
  lookupPartitionRows,
} from './stateStore';
import { validateReportDocument } from './validator';

describe('Zero-eval expression AST & templates', () => {
  const ctx = {
    state: {
      model: 'claude',
      emptyModel: null,
      compare: ['epd-001', 'epd-002'],
      emptyArr: [],
      count: 0,
    },
    queries: {
      summary: {
        rows: [{ pass_rate: 0.942, total: 14 }],
        first: { pass_rate: 0.942, total: 14 },
        count: 1,
        loading: false,
        truncated: false,
        error: null,
      },
      emptyQ: {
        rows: [],
        first: null,
        count: 0,
        loading: false,
        truncated: false,
        error: null,
      },
    },
    rows: {
      row: { case_id: 'epd-001', is_flaky: 1, zero: 0, score: 0.75 },
    },
  };

  it('evaluates ternary, nullish coalescing, structural equality, and array-only `in`', () => {
    expect(evaluateAst(parseExpression("state.model != null ? ' for ' : ''").parsed!.ast, ctx)).toBe(' for ');
    expect(evaluateAst(parseExpression("state.emptyModel ?? 'All'").parsed!.ast, ctx)).toBe('All');
    expect(evaluateAst(parseExpression('state.emptyArr == []').parsed!.ast, ctx)).toBe(true);
    expect(evaluateAst(parseExpression('state.compare != []').parsed!.ast, ctx)).toBe(true);
    expect(evaluateAst(parseExpression('row.case_id in state.compare').parsed!.ast, ctx)).toBe(true);
    // Array-only `in`: substring membership must evaluate to false
    expect(evaluateAst(parseExpression("'epd' in row.case_id").parsed!.ast, ctx)).toBe(false);
    // SQLite 0/1 truthiness
    expect(evaluateAst(parseExpression('!row.zero && row.is_flaky ? true : false').parsed!.ast, ctx)).toBe(true);
    // Empty query first returns null (never undefined)
    expect(evaluateAst(parseExpression('queries.emptyQ.first.total').parsed!.ast, ctx)).toBeNull();
    // Strict equality
    expect(evaluateAst(parseExpression('1 == "1"').parsed!.ast, ctx)).toBe(false);
    expect(evaluateAst(parseExpression('null == ""').parsed!.ast, ctx)).toBe(false);
  });

  it('blocks prototype traversal and function calls', () => {
    expect(parseExpression('state.__proto__').error).toMatch(/Disallowed/i);
    expect(parseExpression('row.constructor').error).toMatch(/Disallowed/i);
    expect(parseExpression('state.model.toUpperCase()').error).toMatch(/Function calls/i);
  });

  it('parses templates with `}}` inside string literals and applies formatting pipes', () => {
    const tpl = parseTemplate("{{state.emptyModel ?? 'a}}b'}} ({{queries.summary.first.pass_rate | percent}})");
    expect(tpl.error).toBeUndefined();
    expect(evaluateTemplateString(tpl.template!, ctx)).toBe('a}}b (94.2%)');

    // Single expression preserves native numeric type
    const numTpl = parseTemplate('{{row.score}}');
    expect(evaluateTemplate(numTpl.template!, ctx)).toBe(0.75);
  });
});

describe('SQLite parameter analysis & binding', () => {
  it('detects dotted params, constant ORDER BY, nullable LIMIT, and undeclared params', () => {
    const state = {
      model: { name: 'model', type: 'string?' as const, default: null },
      lim: { name: 'lim', type: 'number?' as const, default: null },
    };

    const a1 = analyzeSqlQuery('SELECT * FROM r WHERE case_id = $row.case_id', state);
    expect(a1.issues.some((i) => i.code === 'SQL_DOTTED_PARAM')).toBe(true);

    const a2 = analyzeSqlQuery('SELECT * FROM r ORDER BY $model LIMIT $lim', state);
    expect(a2.issues.some((i) => i.code === 'SQL_CONSTANT_ORDER_BY')).toBe(true);
    expect(a2.issues.some((i) => i.code === 'SQL_NULLABLE_LIMIT')).toBe(true);

    const a3 = analyzeSqlQuery('SELECT * FROM r WHERE model = $modle', state);
    expect(a3.issues.some((i) => i.code === 'UNKNOWN_SQL_PARAM')).toBe(true);
  });

  it('binds empty & populated arrays cleanly via json_each for both IN and NOT IN', async () => {
    const stateDefs = {
      included: { name: 'included', type: 'string[]' as const, default: [] },
      excluded: { name: 'excluded', type: 'string[]' as const, default: [] },
    };
    const session = await createReportSqlSession({
      items: [
        { id: '007', name: 'Bond' },
        { id: '008', name: 'Eight' },
      ],
    });
    try {
      const sql = `
        SELECT id FROM items
        WHERE (json_array_length($included) = 0 OR id IN (SELECT value FROM json_each($included)))
          AND id NOT IN (SELECT value FROM json_each($excluded))
        ORDER BY id
      `;
      const b1 = buildSqlBindParams(['included', 'excluded'], stateDefs, { included: [], excluded: [] });
      const r1 = await session.runQueries([{ name: 'q', sql, params: b1.bindings, paramKey: b1.canonicalKey }]);
      expect(r1.q.rows.map((r) => r.id)).toEqual(['007', '008']);

      const b2 = buildSqlBindParams(['included', 'excluded'], stateDefs, { included: ['007'], excluded: [] });
      const r2 = await session.runQueries([{ name: 'q', sql, params: b2.bindings, paramKey: b2.canonicalKey }]);
      expect(r2.q.rows.map((r) => r.id)).toEqual(['007']);

      const b3 = buildSqlBindParams(['included', 'excluded'], stateDefs, { included: [], excluded: ['007'] });
      const r3 = await session.runQueries([{ name: 'q', sql, params: b3.bindings, paramKey: b3.canonicalKey }]);
      expect(r3.q.rows.map((r) => r.id)).toEqual(['008']);
    } finally {
      session.dispose();
    }
  });
});

describe('State store, URL sync, & partitioning', () => {
  const defs = {
    model: { name: 'model', type: 'string?' as const, default: null, url: 'model' },
    selected_case: { name: 'selected_case', type: 'string?' as const, default: null, url: 'case' },
    days: { name: 'days', type: 'number' as const, default: 30, enum: [7, 30, 90], url: 'days' },
    compare: { name: 'compare', type: 'string[]' as const, default: [], maxItems: 3, url: 'compare' },
  };

  it('preserves leading-zero IDs and round-trips repeated list URL params while omitting defaults', () => {
    const initial = createInitialState(defs);
    expect(buildReportStateQueryString(defs, initial)).toBe('');

    const populated = {
      model: 'claude',
      selected_case: '007',
      days: 7,
      compare: ['007', 'a,b'],
    };
    const qs = buildReportStateQueryString(defs, populated);
    expect(qs).toContain('r.case=007');
    expect(qs).toContain('r.days=7');

    const hydrated = hydrateStateFromSearchParams(defs, qs);
    expect(hydrated.selected_case).toBe('007');
    expect(hydrated.days).toBe(7);
    expect(hydrated.compare).toEqual(['007', 'a,b']);

    // Invalid enum value falls back cleanly to default
    const bad = hydrateStateFromSearchParams(defs, '?r.days=999');
    expect(bad.days).toBe(30);
  });

  it('commits set / toggle / reset atomically and enforces constraints', () => {
    const state = createInitialState(defs);
    const step1 = applyStateActions(
      defs,
      state,
      [
        { kind: 'toggle', values: { compare: parseExpression("'007'").parsed! } },
        { kind: 'set', values: { selected_case: parseExpression("'007'").parsed! } },
      ],
      { queries: {} }
    );
    expect(step1.error).toBeUndefined();
    expect(step1.state.compare).toEqual(['007']);
    expect(step1.state.selected_case).toBe('007');

    // Toggle same list item removes it
    const step2 = applyStateActions(
      defs,
      step1.state,
      [{ kind: 'toggle', values: { compare: parseExpression("'007'").parsed! } }],
      { queries: {} }
    );
    expect(step2.state.compare).toEqual([]);

    // Invalid enum rejects entire transaction
    const badTx = applyStateActions(
      defs,
      step1.state,
      [
        { kind: 'set', values: { model: parseExpression("'gpt'").parsed! } },
        { kind: 'set', values: { days: parseExpression('42').parsed! } },
      ],
      { queries: {} }
    );
    expect(badTx.error).toMatch(/enum/i);
    expect(badTx.state.model).toBeNull();
  });

  it('partitions rows in O(N) for match: and safely decodes JSON arrays', () => {
    const pMap = buildRowPartitionMap(
      [
        { case_id: 'a', v: 1 },
        { case_id: 'b', v: 2 },
        { case_id: 'a', v: 3 },
      ],
      ['case_id']
    );
    expect(lookupPartitionRows(pMap, { case_id: 'a' })).toHaveLength(2);
    expect(lookupPartitionRows(pMap, { case_id: 'c' })).toHaveLength(0);

    const decoded = decodeSafeJsonArray('[1, 0, 1]');
    expect(decoded.rawValues).toEqual([1, 0, 1]);
    expect(decoded.items[0]).toEqual({ value: 1, index: 0 });
  });
});

describe('Strict shared compiler & CLI validator (--render)', () => {
  it('catches unquoted templates, missing state types, misspelled binds, and exact column case mismatches', async () => {
    const badMd = `---
reportVersion: 2
state:
  model: { default: null }
---

\`\`\`sql q
SELECT 7 AS Total
\`\`\`

\`\`\`controls
- select:
    bind: modle
    options: [A, B]
\`\`\`

\`\`\`table
query: q
columns: [total]
\`\`\`
`;
    const res = await validateReportDocument(badMd);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.code === 'MISSING_STATE_TYPE')).toBe(true);
    expect(res.errors.some((e) => e.code === 'UNKNOWN_STATE_VAR')).toBe(true);
    expect(res.errors.some((e) => e.code === 'COLUMN_CASE_MISMATCH')).toBe(true);

    const unquotedMd = `---
reportVersion: 2
state:
  x: { default: "" }
---
\`\`\`view
text: {{state.x}}
\`\`\`
`;
    const compiled = compileReport(unquotedMd);
    expect(compiled.diagnostics.some((d) => d.code === 'YAML_UNQUOTED_TEMPLATE')).toBe(true);
  });

  it('compiles, validates, and test-renders the flagship Nightly Eval interactive app across states', async () => {
    const flagshipMd = `---
reportVersion: 2
title: Nightly EPD Evals
layout: dashboard
state:
  model:         { type: "string?", default: null, url: true }
  outcome:       { type: "string?", default: null, url: true }
  search:        { default: "" }
  selected_case: { type: "string?", default: null, url: case }
  detail_days:   { default: 30, enum: [7, 30, 90] }
  compare_cases: { type: "string[]", default: [], maxItems: 6 }
sources:
  results:
    path: epd-e2e/results.json
---

\`\`\`sql distinct_models
SELECT DISTINCT model FROM results ORDER BY model
\`\`\`

\`\`\`sql cases_list
WITH ranked AS (
  SELECT
    case_id, model, run_date, run_id, result, hours,
    CASE WHEN result = 'Accepted' THEN 1.0 ELSE 0.0 END AS passed,
    ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY run_date DESC, run_id DESC) AS rn
  FROM results
  WHERE ($model IS NULL OR model = $model)
    AND ($search = '' OR instr(lower(case_id), lower($search)) > 0)
),
cases AS (
  SELECT
    case_id,
    MAX(run_date) AS last_run,
    MAX(model) FILTER (WHERE rn = 1) AS latest_model,
    MAX(result) FILTER (WHERE rn = 1) AS latest_result,
    AVG(passed) AS pass_rate_14d,
    ROUND(AVG(hours), 2) AS avg_hours,
    json_group_array(passed ORDER BY run_date, run_id) AS sparkline_json
  FROM ranked
  GROUP BY case_id
)
SELECT
  *,
  CASE latest_result
    WHEN 'Accepted' THEN 'success'
    WHEN 'Failed' THEN 'danger'
    ELSE 'warning'
  END AS tone
FROM cases
WHERE $outcome IS NULL OR latest_result = $outcome
ORDER BY pass_rate_14d ASC, case_id ASC
\`\`\`

\`\`\`controls
- select:
    bind: model
    optionsQuery: distinct_models
    placeholder: All models
    clearable: true
- select:
    bind: outcome
    as: segmented
    options:
      - { label: All, value: null }
      - { label: Accepted, value: Accepted }
      - { label: Failed, value: Failed }
- search:
    bind: search
    placeholder: Filter cases…
- button:
    label: Reset
    variant: ghost
    when: "state.model != null || state.outcome != null || state.search != '' || state.compare_cases.length > 0"
    onClick:
      reset: all
\`\`\`

Showing **{{queries.cases_list.count}}** cases{{state.model != null ? ' for ' : ''}}{{state.model ?? ''}}.

\`\`\`repeat
id: eval_cases
query: cases_list
as: eval_case
rowKey: case_id
layout: list
divided: true
pageSize: 25
active: "row.case_id == state.selected_case"
item:
  row:
    justify: between
    align: center
    gap: md
    children:
      - stack:
          gap: none
          grow: 1
          children:
            - row:
                gap: sm
                children:
                  - text: "{{row.case_id}}"
                    weight: semibold
                  - badge: { value: "{{row.latest_result}}", tone: "{{row.tone}}" }
            - text: "{{row.latest_model}} · avg {{row.avg_hours | number}}h"
              size: sm
              tone: muted
      - sparkline: { fromJson: row.sparkline_json, format: percent, width: 110 }
      - progress: { value: "{{row.pass_rate_14d}}", max: 1, format: percent, tone: "{{row.tone}}", width: 120 }
      - button:
          label: Trends
          variant: subtle
          onClick:
            set: { selected_case: row.case_id }
\`\`\`

\`\`\`sql case_runs_history
SELECT run_date, hours, cost_usd, steps, result
FROM results
WHERE case_id = $selected_case
  AND ($model IS NULL OR model = $model)
ORDER BY run_date ASC, run_id ASC
\`\`\`

\`\`\`overlay
presentation: modal
bind: selected_case
size: xl
title: "{{state.selected_case}}"
subtitle: "Run metrics over the last {{state.detail_days}} days"
children:
  - row:
      justify: between
      children:
        - select:
            bind: detail_days
            as: segmented
            options:
              - { label: 7d, value: 7 }
              - { label: 30d, value: 30 }
              - { label: 90d, value: 90 }
        - text: "{{queries.case_runs_history.count}} runs"
          size: sm
          tone: muted
  - grid:
      columns: 2
      gap: lg
      children:
        - chart: { title: Hours per run, query: case_runs_history, type: line, x: run_date, y: hours, curve: straight }
        - chart: { title: Cost (USD), query: case_runs_history, type: line, x: run_date, y: cost_usd, yFormat: currency }
\`\`\`
`;

    const fixtureRows = [
      { run_id: 1, case_id: '007', model: 'A', run_date: '2026-12-27', result: 'Failed', hours: 2.0, cost_usd: 1.5, steps: 12 },
      { run_id: 2, case_id: '007', model: 'A', run_date: '2026-12-29', result: 'Accepted', hours: 1.0, cost_usd: 0.9, steps: 8 },
      { run_id: 3, case_id: '007', model: 'B', run_date: '2026-12-30', result: 'Failed', hours: 3.0, cost_usd: 2.2, steps: 18 },
      { run_id: 4, case_id: '008', model: 'A', run_date: '2026-12-30', result: 'Accepted', hours: 1.2, cost_usd: 1.0, steps: 9 },
    ];

    // 1. Default state: overlay closed, 2 cases visible
    const resDefault = await validateReportDocument(flagshipMd, { results: fixtureRows }, { render: true });
    expect(resDefault.ok).toBe(true);
    expect(resDefault.errors).toEqual([]);
    expect(resDefault.reportVersion).toBe(2);
    expect(resDefault.queries.find((q) => q.name === 'cases_list')?.rowCount).toBe(2);
    expect(resDefault.queries.find((q) => q.name === 'case_runs_history')?.lazy).toBe(true);
    expect(resDefault.render?.overlays[0]?.open).toBe(false);

    // 2. Model A + Accepted filter: case 007 retains 50% historical pass rate (1 Failed + 1 Accepted)
    const resFiltered = await validateReportDocument(
      flagshipMd,
      { results: fixtureRows },
      { stateOverrides: { model: ['A'], outcome: ['Accepted'] }, render: true }
    );
    expect(resFiltered.ok).toBe(true);
    expect(resFiltered.render?.shareUrlQuery).toBe('?r.model=A&r.outcome=Accepted');
    const repeatSnap = resFiltered.render?.nodes.find((n) => n.kind === 'repeat');
    expect(repeatSnap?.details?.totalItems).toBe(2);

    // 3. Open modal for case 007 + model A: overlay is OPEN, shows 2 runs for model A, share URL carries ?r.case=007
    const resModal = await validateReportDocument(
      flagshipMd,
      { results: fixtureRows },
      { stateOverrides: { model: ['A'], selected_case: ['007'], detail_days: ['7'] }, render: true }
    );
    expect(resModal.ok).toBe(true);
    expect(resModal.render?.shareUrlQuery).toBe('?r.model=A&r.case=007');
    expect(resModal.render?.overlays[0]?.open).toBe(true);
    expect(resModal.render?.overlays[0]?.title).toBe('007');
    expect(resModal.render?.overlays[0]?.subtitle).toBe('Run metrics over the last 7 days');
    expect(resModal.queries.find((q) => q.name === 'case_runs_history')?.rowCount).toBe(2);
  });

  it('catches silent validation gaps, validates icons/hover-reveal, and supports --click and --rows', async () => {
    const brokenMd = `---
reportVersion: 2
sources:
  results:
    path: r.json
    columns: { case_id: text, score: real }
state:
  outcome: { type: "string?", default: null, enum: [null, Accepted, Failed] }
  days:    { default: 30, enum: [7, 30, 90] }
  show_ov: { type: boolean, default: false }
  unused:  { default: "" }
---

\`\`\`sql q
SELECT case_id, score FROM results
\`\`\`

\`\`\`controls
- search:
    bind: days
- toggle:
    bind: days
    label: Bad toggle
- button:
    icon: close
    iconOnly: true
    label: Dismiss
    variant: loud
    onClick:
      set: { outcome: Failed }
\`\`\`

\`\`\`view
stack:
  children:
    - text: "{{queries.q.first.scroe}}"
    - grid:
        columns: 6
        children:
          - text: hi
\`\`\`

\`\`\`table
query: q
columns:
  - { key: case_id, widht: 120, width: 140 }
\`\`\`

\`\`\`overlay
bind: show_ov
presentation: modal
size: huge
children:
  - text: modal body
\`\`\`
`;
    const bad = await validateReportDocument(brokenMd, { results: [{ case_id: '007', score: 0.9 }] }, { render: true });
    expect(bad.ok).toBe(false);
    // Enum / icon / type / column checks all caught
    expect(bad.errors.some((e) => e.code === 'INVALID_BIND_TYPE' && e.message.includes('Search'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_BIND_TYPE' && e.message.includes('Toggle'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_ICON' && e.suggestion === 'x')).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_ENUM_VALUE' && e.block.endsWith('.variant'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_SCOPE_ROOT' && e.suggestion === `"'Failed'"`)).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_COLUMN' && e.message.includes('scroe'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_ENUM_VALUE' && e.block.endsWith('.columns'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_PROPERTY' && e.block.includes('widht'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_ENUM_VALUE' && e.block.endsWith('.size'))).toBe(true);
    expect(bad.warnings.some((w) => w.code === 'UNUSED_STATE_VAR' && w.block.endsWith('.unused'))).toBe(true);
    // Boolean overlay is closed when state is false
    expect(bad.render?.overlays[0]?.open).toBe(false);

    // Test icon-only hover-reveal button + --click + --rows on a valid interactive report
    const cleanMd = `---
reportVersion: 2
state:
  selected: { type: "string?", default: null, url: case }
  cmp:      { type: "string[]", default: [], url: cmp }
---

\`\`\`sql items
SELECT '007' AS case_id, 'Concrete' AS name, 0.92 AS score
UNION ALL
SELECT '042' AS case_id, 'Packaging' AS name, 0.48 AS score
\`\`\`

\`\`\`repeat
id: list
query: items
rowKey: case_id
item:
  row:
    justify: between
    children:
      - text: "{{row.name}}"
      - row:
          reveal: hover
          children:
            - button:
                id: cmp_btn
                icon: git-compare
                iconOnly: true
                label: "Compare {{row.name}}"
                active: "row.case_id in state.cmp"
                onClick:
                  toggle: { cmp: row.case_id }
            - button:
                id: open_btn
                icon: chart-line
                iconOnly: true
                label: "Inspect {{row.name}}"
                variant: primary
                onClick:
                  set: { selected: row.case_id }
\`\`\`

\`\`\`overlay
bind: selected
presentation: modal
title: "{{state.selected}}"
children:
  - text: "Inspecting {{state.selected}}"
\`\`\`
`;
    const ok = await validateReportDocument(
      cleanMd,
      {},
      {
        clicks: ['list@007.cmp_btn', 'list@007.open_btn'],
        sampleRows: [{ query: 'items', limit: 2 }],
        render: true,
      }
    );
    expect(ok.ok).toBe(true);
    expect(ok.clickTrace).toHaveLength(2);
    expect(ok.clickTrace?.[0].stateDiff.cmp?.after).toEqual(['007']);
    expect(ok.clickTrace?.[1].stateDiff.selected?.after).toBe('007');
    expect(ok.render?.shareUrlQuery).toBe('?r.case=007&r.cmp=007');
    expect(ok.render?.overlays[0]?.open).toBe(true);
    expect(ok.sampleRows?.items?.totalRows).toBe(2);
    expect(ok.sampleRows?.items?.rows[0]?.case_id).toBe('007');
  });

  it('preserves v0.3.0 backwards compat, URL cleared defaults, overlay guards, and compiler hardening', async () => {
    // 1. v0.3.0 single-object KPI + SQL inside outer markdown example fence ignored
    const v1Md = `---
title: Legacy v1 Report
---

\`\`\`\`markdown
\`\`\`sql ignored_example
SELECT 1 AS nope
\`\`\`
\`\`\`\`

\`\`\`sql summary
SELECT 42 AS total
\`\`\`

\`\`\`kpi
query: summary
value: total
label: Total
format: integer
\`\`\`
`;
    const v1 = await validateReportDocument(v1Md, {}, { render: true });
    expect(v1.ok).toBe(true);
    expect(v1.reportVersion).toBe(1);
    expect(v1.queries.map((q) => q.name)).toEqual(['summary']);
    const kpiSnap = v1.render?.nodes.find((n) => n.kind === 'kpi');
    expect(kpiSnap?.summary).toContain('Total: 42');

    // 2. URL serialization preserves explicit cleared values when defaults are non-empty
    const nonEmptyDefs: Record<string, StateVarSpec> = {
      only_open: { name: 'only_open', type: 'boolean?', default: true, url: 'open' },
      tags: { name: 'tags', type: 'string[]', default: ['a', 'b'], url: 'tag' },
      win: { name: 'win', type: 'date_range', default: { start: '2026-01-01', end: '2026-01-31' }, url: 'win' },
    };
    const clearedQs = buildReportStateQueryString(nonEmptyDefs, {
      only_open: null,
      tags: [],
      win: { start: null, end: null },
    });
    expect(clearedQs).toBe('?r.open=__null__&r.tag=__empty__&r.win=..');
    const rehydrated = hydrateStateFromSearchParams(nonEmptyDefs, clearedQs);
    expect(rehydrated.only_open).toBeNull();
    expect(rehydrated.tags).toEqual([]);
    expect(rehydrated.win).toEqual({ start: null, end: null });

    // 3. Hardening: reserved query names, unsupported :param, partially-invalid actions disabled, overlay when: false
    const hardMd = `---
reportVersion: 2
state:
  x: { type: "string?", default: "open" }
---

\`\`\`sql constructor
SELECT 1 AS a
\`\`\`

\`\`\`sql q
SELECT :bad AS a
\`\`\`

\`\`\`controls
- button:
    id: partial_btn
    label: Partial
    onClick:
      - set: { x: "'ok'" }
      - set: { undeclared_var: "'boom'" }
\`\`\`

\`\`\`overlay
bind: x
when: "false"
presentation: modal
children:
  - text: hidden modal
\`\`\`
`;
    const hard = await validateReportDocument(hardMd, {}, { render: true });
    expect(hard.ok).toBe(false);
    expect(hard.errors.some((e) => e.code === 'RESERVED_IDENTIFIER')).toBe(true);
    expect(hard.errors.some((e) => e.code === 'UNSUPPORTED_SQL_PARAM')).toBe(true);
    // Overlay with when: "false" stays closed even though state.x is "open"
    expect(hard.render?.overlays[0]?.open).toBe(false);
    // Partially-invalid action must be disabled (not compiled with half-valid set)
    const compiledHard = compileReport(hardMd);
    const controlsRow = compiledHard.nodes.find((n) => n.kind === 'row');
    const btn = controlsRow?.kind === 'row' ? controlsRow.children[0] : null;
    expect(btn?.kind === 'button' ? btn.onClick : 'bad').toBeUndefined();
  });
});
