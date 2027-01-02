import { describe, expect, it } from 'vitest';
import { compileReport } from './compiler';
import {
  computeBarBandDomain,
  computeBarSlotGeometry,
  DEFAULT_MAX_BAR_WIDTH,
  MAX_SPARKLINE_POINTS,
  normalizeSparklinePoints,
} from './chartHelpers';
import { getReportSchemaDoc, type StateVarSpec } from './schema';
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

  it('supports compact bar/line sparklines with per-point tone + onClick, dynamic text tone, and repeat expand:', async () => {
    const scorecardMd = `---
reportVersion: 2
title: Nightly Test Scorecard
state:
  selected_run: { type: "string?", default: null, url: run }
---

\`\`\`sql test_cases
SELECT
  'TC-01' AS case_id,
  'Checkout flow' AS name,
  'danger' AS row_tone,
  'Timeout at step 3' AS error_log,
  '[{"value":12.4,"label":"12-30","tone":"success","run_id":"r1"},{"value":45.0,"label":"12-31","tone":"danger","run_id":"r2"},{"value":11.8,"label":"01-02","tone":"success","run_id":"r3"}]' AS runs_json
UNION ALL
SELECT
  'TC-02' AS case_id,
  'Login flow' AS name,
  'success' AS row_tone,
  '' AS error_log,
  '[{"value":4.2,"label":"12-30","tone":"success","run_id":"r4"},{"value":4.5,"label":"12-31","tone":"success","run_id":"r5"}]' AS runs_json
\`\`\`

\`\`\`sql test_runs
SELECT 'TC-01' AS case_id, '12-31' AS run_date, 45.0 AS duration_s, 'danger' AS status_tone, 'r2' AS run_id
UNION ALL
SELECT 'TC-01' AS case_id, '01-02' AS run_date, 11.8 AS duration_s, 'success' AS status_tone, 'r3' AS run_id
\`\`\`

\`\`\`repeat
id: cases
query: test_cases
rowKey: case_id
as: tc
item:
  row:
    justify: between
    gap: md
    children:
      - text: { value: "{{tc.name}}", weight: semibold, tone: "{{tc.row_tone}}" }
      - sparkline:
          id: duration_bars
          type: bar
          fromJson: tc.runs_json
          format: duration_s
          width: 120
          height: 30
          maxBarWidth: 10
          slots: 8
          onClick:
            set: { selected_run: row.run_id }
      - sparkline:
          id: duration_line
          type: line
          query: test_runs
          match: { case_id: tc.case_id }
          valueField: duration_s
          labelField: run_date
          toneField: status_tone
          format: duration_s
          height: 28
          onClick:
            set: { selected_run: row.run_id }
expand:
  stack:
    gap: xs
    children:
      - text: { value: "Log: {{tc.error_log}}", size: sm, mono: true, tone: "{{tc.row_tone}}" }
      - button:
          id: open_latest
          label: Inspect latest
          onClick:
            set: { selected_run: "'r2'" }
\`\`\`

\`\`\`overlay
bind: selected_run
presentation: modal
title: "Run {{state.selected_run}}"
children:
  - text: "Details for {{state.selected_run}}"
\`\`\`
`;

    const ok = await validateReportDocument(
      scorecardMd,
      {},
      {
        clicks: ['cases@TC-01.duration_bars[1]'],
        render: true,
      }
    );
    expect(ok.ok).toBe(true);
    expect(ok.errors).toEqual([]);
    // Clicking bar index 1 (r2) via --click sets state from clicked datum and opens modal
    expect(ok.clickTrace?.[0].stateDiff.selected_run?.after).toBe('r2');
    expect(ok.render?.overlays[0]?.open).toBe(true);

    // Clicking query-backed line sparkline point index 1 (r3) and expand button independently
    const okLine = await validateReportDocument(
      scorecardMd,
      {},
      { clicks: ['cases@TC-01.duration_line[1]'], render: true }
    );
    expect(okLine.ok).toBe(true);
    expect(okLine.clickTrace?.[0].stateDiff.selected_run?.after).toBe('r3');

    const okExpandBtn = await validateReportDocument(
      scorecardMd,
      {},
      { clicks: ['cases@TC-01.open_latest'], render: true }
    );
    expect(okExpandBtn.ok).toBe(true);
    expect(okExpandBtn.clickTrace?.[0].stateDiff.selected_run?.after).toBe('r2');

    const repeatNode = ok.render?.nodes.find((n) => n.kind === 'repeat');
    expect(repeatNode?.details?.expandable).toBe(true);
    expect(repeatNode?.children?.[0]?.expand?.kind).toBe('stack');

    const rowChildren = repeatNode?.children?.[0]?.children ?? [];
    expect(rowChildren[0]?.details?.tone).toBe('danger');
    expect(rowChildren[1]?.details?.type).toBe('bar');
    expect(rowChildren[1]?.details?.height).toBe(30);
    expect(rowChildren[1]?.details?.clickable).toBe(true);
    expect(rowChildren[2]?.details?.type).toBe('line');
    expect(rowChildren[2]?.details?.query).toBe('test_runs');
    expect(rowChildren[2]?.details?.pointCount).toBe(2);

    // Schema docs expose new props cleanly & keep stack.tone as static enum (H3)
    const sparkSchema = getReportSchemaDoc('sparkline') as { props: Record<string, unknown> };
    expect(sparkSchema.props).toHaveProperty('type');
    expect(sparkSchema.props).toHaveProperty('query');
    expect(sparkSchema.props).toHaveProperty('match');
    expect(sparkSchema.props).toHaveProperty('valueField');
    expect(sparkSchema.props).toHaveProperty('labelField');
    expect(sparkSchema.props).toHaveProperty('toneField');
    expect(sparkSchema.props).toHaveProperty('height');
    expect(sparkSchema.props).toHaveProperty('maxBarWidth');
    expect(sparkSchema.props).toHaveProperty('slots');
    expect(sparkSchema.props).toHaveProperty('onClick');
    const repeatSchema = getReportSchemaDoc('repeat') as { props: Record<string, unknown> };
    expect(repeatSchema.props).toHaveProperty('expand');
    const textSchema = getReportSchemaDoc('text') as { props: Record<string, unknown> };
    expect(String(textSchema.props.tone)).toContain('dynamic templates');
    const stackSchema = getReportSchemaDoc('stack') as { props: { tone: { enum?: string[] } } };
    expect(Array.isArray(stackSchema.props.tone?.enum)).toBe(true);

    // M1: --render agrees with browser on fromJson + custom valueField/labelField/toneField
    const customFieldMd = `---
reportVersion: 2
state:
  run: { type: "string?", default: null }
---
\`\`\`sql q
SELECT '[{"dur":10,"day":"12-31","st":"danger","id":"r1"}]' AS arr, 'tc1' AS case_id
\`\`\`
\`\`\`repeat
id: r
query: q
item:
  sparkline:
    id: sp
    type: bar
    fromJson: row.arr
    valueField: dur
    labelField: day
    toneField: st
    onClick:
      set: { run: row.case_id }
expand:
  text: "details"
\`\`\`
`;
    const customRes = await validateReportDocument(customFieldMd, {}, { render: true });
    expect(customRes.ok).toBe(true);
    const customSpark = customRes.render?.nodes.find((n) => n.kind === 'repeat')?.children?.[0];
    expect(customSpark?.summary).toContain('min=10, max=10');
    expect(customSpark?.summary).toContain('tones:danger');
    // M3: warns when sparkline.onClick references shadowed enclosing row column
    expect(
      customRes.warnings.some((w) => w.code === 'UNKNOWN_SPARKLINE_CLICK_FIELD' && w.message.includes('shadowed'))
    ).toBe(true);
    // M9: warns when expand is used without rowKey
    expect(customRes.warnings.some((w) => w.code === 'EXPAND_WITHOUT_ROW_KEY')).toBe(true);

    // Negative compiler & validator checks: invalid static text tone, sparkline dual source, match+fromJson,
    // out-of-range height, bad type, missing default `value` column on query sparkline, unmatched query in repeat
    const badMd = `---
reportVersion: 2
state:
  run: { type: "string?", default: null }
---

\`\`\`sql q
SELECT 1 AS a, '[]' AS arr
\`\`\`

\`\`\`view
stack:
  children:
    - text: { value: "oops", tone: neon }
    - sparkline: { fromJson: queries.q.first.arr, query: q }
    - sparkline: { fromJson: queries.q.first.arr, match: { a: 1 } }
    - sparkline: { type: pie, fromJson: queries.q.first.arr, height: 900, maxBarWidth: 200, slots: 0 }
    - sparkline: { type: bar, query: q }
    - sparkline: { type: bar, query: q, valueField: missing_val, labelField: missing_lbl, toneField: missing_tone, onClick: { set: { run: row.missing_id } } }
    - repeat:
        query: q
        item:
          sparkline: { query: q, valueField: a }
\`\`\`
`;
    const bad = await validateReportDocument(badMd);
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => e.code === 'INVALID_ENUM_VALUE' && e.block.endsWith('.tone'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'SPARKLINE_DATA_SOURCE')).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_MATCH_WITH_FROM_JSON')).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_ENUM_VALUE' && e.block.endsWith('.type'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_HEIGHT')).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_MAX_BAR_WIDTH')).toBe(true);
    expect(bad.errors.some((e) => e.code === 'INVALID_SLOTS')).toBe(true);
    // H4: default `value` column is verified when valueField is omitted
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_COLUMN' && e.message.includes('value (default)'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_COLUMN' && e.message.includes('missing_val'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_COLUMN' && e.message.includes('missing_lbl'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_COLUMN' && e.message.includes('missing_tone'))).toBe(true);
    expect(bad.errors.some((e) => e.code === 'UNKNOWN_COLUMN' && e.message.includes('missing_id'))).toBe(true);
    // M5: warns when query-backed sparkline inside repeat has no match:
    expect(bad.warnings.some((w) => w.code === 'UNMATCHED_QUERY_IN_REPEAT')).toBe(true);
  });

  it('preserves SQL query order in bar band domains and normalizes sparkline points consistently', () => {
    // Feature #3: chronological year-boundary labels stay in query order, not lexicographical
    const yearBoundaryRows = [
      { day: '12-30', n: 3 },
      { day: '12-31', n: 5 },
      { day: '01-01', n: 4 },
      { day: '01-02', n: 6 },
      { day: '12-31', n: 2 }, // duplicate preserves first-seen position
      { day: null, n: 1 },
    ];
    expect(computeBarBandDomain(yearBoundaryRows, 'day')).toEqual([
      '12-30',
      '12-31',
      '01-01',
      '01-02',
      '',
    ]);
    expect(computeBarBandDomain([], 'day')).toBeUndefined();
    // bar_horizontal categorical y-axis preserves order too
    expect(
      computeBarBandDomain([{ status: 'Blocked' }, { status: 'In Progress' }, { status: 'Done' }], 'status')
    ).toEqual(['Blocked', 'In Progress', 'Done']);

    // Shared sparkline point normalization: custom fields, scalars, nulls, negative values, 500-pt cap
    const norm = normalizeSparklinePoints(
      [
        { dur: 0, day: '12-31', st: 'danger', run_id: 'r0' },
        { dur: -5, day: '01-01', st: 'warning', run_id: 'r1' },
        { dur: null, day: '01-02', st: null, run_id: 'r2' },
      ],
      { valueField: 'dur', labelField: 'day', toneField: 'st' }
    );
    expect(norm.truncated).toBe(false);
    expect(norm.points.map((p) => p.value)).toEqual([0, -5, null]);
    expect(norm.points.map((p) => p.label)).toEqual(['12-31', '01-01', '01-02']);
    expect(norm.points.map((p) => p.tone)).toEqual(['danger', 'warning', null]);

    const scalars = normalizeSparklinePoints([1.5, null, 2.5]);
    expect(scalars.points[0]).toEqual({ value: 1.5, label: '#1', tone: null, rawItem: { value: 1.5, index: 0 } });
    expect(scalars.points[1]).toEqual({ value: null, label: '#2', tone: null, rawItem: { value: null, index: 1 } });

    const capped = normalizeSparklinePoints(Array.from({ length: MAX_SPARKLINE_POINTS + 25 }, (_, i) => i));
    expect(capped.truncated).toBe(true);
    expect(capped.points).toHaveLength(MAX_SPARKLINE_POINTS);

    // Compact bar slot geometry: default 12px maxBarWidth cap + right alignment + fixed slots
    const singleRun = computeBarSlotGeometry({ pointCount: 1, svgWidth: 200 });
    expect(singleRun.barW).toBe(DEFAULT_MAX_BAR_WIDTH);
    expect(singleRun.originX).toBeGreaterThan(180); // right-aligned, not a 200px block

    const fourRuns = computeBarSlotGeometry({ pointCount: 4, svgWidth: 200 });
    const tenRuns = computeBarSlotGeometry({ pointCount: 10, svgWidth: 200 });
    expect(fourRuns.barW).toBe(DEFAULT_MAX_BAR_WIDTH);
    expect(tenRuns.barW).toBe(DEFAULT_MAX_BAR_WIDTH);
    // Right edge of latest bar aligns identically across 1, 4, and 10 runs
    expect(singleRun.originX + singleRun.totalUsedW).toBeCloseTo(199);
    expect(fourRuns.originX + fourRuns.totalUsedW).toBeCloseTo(199);
    expect(tenRuns.originX + tenRuns.totalUsedW).toBeCloseTo(199);

    // Explicit `slots: 10` gives identical bar width for 4-run and 10-run cases
    const slots4 = computeBarSlotGeometry({ pointCount: 4, svgWidth: 160, slots: 10 });
    const slots10 = computeBarSlotGeometry({ pointCount: 10, svgWidth: 160, slots: 10 });
    expect(slots4.barW).toBeCloseTo(slots10.barW);
    expect(slots4.slotW).toBeCloseTo(slots10.slotW);
    expect(slots4.originX).toBeGreaterThan(slots10.originX);
    expect(slots4.originX + slots4.totalUsedW).toBeCloseTo(slots10.originX + slots10.totalUsedW);

    // Explicit `maxBarWidth` caps below the default
    const thin = computeBarSlotGeometry({ pointCount: 4, svgWidth: 140, maxBarWidth: 6 });
    expect(thin.barW).toBe(6);
  });
});
