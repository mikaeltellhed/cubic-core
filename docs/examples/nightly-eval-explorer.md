---
reportVersion: 2
title: Nightly Eval Explorer
layout: dashboard
sources:
  results:
    repo: example-org/eval-results
    path: nightly/results.json
    columns:
      - { name: run_date, type: TEXT }
      - { name: case_id, type: TEXT }
      - { name: case_name, type: TEXT }
      - { name: model, type: TEXT }
      - { name: outcome, type: TEXT }
      - { name: score, type: REAL }
      - { name: duration_sec, type: REAL }
      - { name: cost_usd, type: REAL }
state:
  model:         { type: "string?",  default: null, url: true }
  outcome:       { type: "string?",  default: null, url: true }
  search:        { type: string,     default: "",   url: q }
  selected_case: { type: "string?",  default: null, url: case }
  compare_cases: { type: "string[]", default: [],   url: cmp, maxItems: 6 }
  trend_days:    { type: number,     default: 30,   url: days, enum: [7, 30, 90] }
---

Interactive nightly evaluation scorecard. Filter by model or latest outcome, toggle **Compare** on multiple cases to plot them together, or click **Trends** to inspect a case's multi-metric history.

```sql models_list
SELECT DISTINCT model
FROM results
ORDER BY model ASC
```

```sql summary
WITH latest_per_case AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY run_date DESC) AS rn
  FROM results
  WHERE ($model IS NULL OR model = $model)
)
SELECT
  COUNT(*) AS total_cases,
  COALESCE(SUM(CASE WHEN outcome = 'Accepted' THEN 1 ELSE 0 END), 0) AS accepted_cases,
  AVG(score) AS avg_score,
  AVG(duration_sec) AS avg_duration
FROM latest_per_case
WHERE rn = 1
  AND ($outcome IS NULL OR outcome = $outcome)
  AND ($search = '' OR LOWER(case_name) LIKE '%' || LOWER($search) || '%' OR LOWER(case_id) LIKE '%' || LOWER($search) || '%')
```

```sql case_cards
WITH filtered AS (
  SELECT *
  FROM results
  WHERE ($model IS NULL OR model = $model)
),
latest AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY run_date DESC) AS rn
  FROM filtered
),
window_stats AS (
  SELECT
    case_id,
    COUNT(*) AS total_runs,
    AVG(CASE WHEN outcome = 'Accepted' THEN 1.0 ELSE 0.0 END) AS pass_rate_30d,
    json_group_array(ROUND(score, 3) ORDER BY run_date ASC) AS score_history
  FROM filtered
  WHERE run_date >= DATE((SELECT MAX(run_date) FROM results), '-29 days')
  GROUP BY case_id
)
SELECT
  l.case_id,
  l.case_name,
  l.model,
  l.outcome,
  CASE l.outcome WHEN 'Accepted' THEN 'success' WHEN 'Failed' THEN 'danger' ELSE 'warning' END AS outcome_tone,
  CASE WHEN w.pass_rate_30d >= 0.85 THEN 'success' WHEN w.pass_rate_30d >= 0.6 THEN 'warning' ELSE 'danger' END AS rate_tone,
  l.run_date AS last_run,
  l.score,
  l.duration_sec,
  l.cost_usd,
  w.total_runs,
  w.pass_rate_30d,
  w.score_history
FROM latest l
JOIN window_stats w ON w.case_id = l.case_id
WHERE l.rn = 1
  AND ($outcome IS NULL OR l.outcome = $outcome)
  AND ($search = '' OR LOWER(l.case_name) LIKE '%' || LOWER($search) || '%' OR LOWER(l.case_id) LIKE '%' || LOWER($search) || '%')
ORDER BY
  CASE l.outcome WHEN 'Failed' THEN 0 WHEN 'Not accepted' THEN 1 ELSE 2 END,
  l.score ASC
```

```sql compare_series
SELECT
  run_date,
  case_name,
  score
FROM results
WHERE case_id IN (SELECT value FROM json_each($compare_cases))
  AND ($model IS NULL OR model = $model)
  AND run_date >= DATE((SELECT MAX(run_date) FROM results), '-' || ($trend_days - 1) || ' days')
ORDER BY run_date ASC
```

```sql selected_case_meta
SELECT
  case_id,
  case_name,
  model,
  outcome,
  CASE outcome WHEN 'Accepted' THEN 'success' WHEN 'Failed' THEN 'danger' ELSE 'warning' END AS outcome_tone,
  run_date AS last_run,
  score,
  duration_sec,
  cost_usd
FROM results
WHERE case_id = $selected_case
  AND ($model IS NULL OR model = $model)
ORDER BY run_date DESC
LIMIT 1
```

```sql selected_case_history
SELECT
  run_date,
  outcome,
  score,
  duration_sec,
  cost_usd
FROM results
WHERE case_id = $selected_case
  AND ($model IS NULL OR model = $model)
  AND run_date >= DATE((SELECT MAX(run_date) FROM results), '-' || ($trend_days - 1) || ' days')
ORDER BY run_date ASC
```

```controls
- select:
    label: Model
    bind: model
    optionsQuery: models_list
    placeholder: All models
    clearable: true
- select:
    label: Outcome
    bind: outcome
    as: segmented
    options:
      - { value: null, label: All }
      - { value: Accepted, label: Accepted }
      - { value: "Not accepted", label: "Not accepted" }
      - { value: Failed, label: Failed }
- search:
    bind: search
    placeholder: "Filter cases..."
- button:
    id: reset_filters
    icon: rotate-ccw
    label: Reset
    tooltip: "Clear all filters and comparison"
    variant: ghost
    when: "state.model != null || state.outcome != null || state.search != '' || state.compare_cases.length > 0"
    onClick:
      reset: [model, outcome, search, compare_cases]
```

Showing **{{queries.case_cards.count}}** cases{{state.model != null ? ' for ' : ''}}{{state.model ?? ''}}{{state.outcome != null ? ' · ' : ''}}{{state.outcome ?? ''}}.

```kpi
variant: frameless
items:
  - { query: summary, value: total_cases, label: "Matching cases", format: integer }
  - { query: summary, value: accepted_cases, label: "Accepted (latest)", format: integer }
  - { query: summary, value: avg_score, label: "Mean score", format: percent }
  - { query: summary, value: avg_duration, label: "Mean runtime (s)", format: number, precision: 1 }
```

```view
when: "state.compare_cases.length > 0"
stack:
  gap: sm
  framed: true
  children:
    - row:
        justify: between
        align: center
        children:
          - text:
              value: "Comparing {{state.compare_cases.length}} selected cases (last {{state.trend_days}}d)"
              size: lg
              weight: semibold
          - button:
              id: clear_compare
              icon: x
              label: "Clear comparison"
              variant: ghost
              onClick:
                reset: [compare_cases]
    - chart:
        query: compare_series
        type: line
        curve: straight
        dateGaps: true
        x: run_date
        y: score
        series: case_name
        yFormat: percent
        height: 240
        referenceLines:
          - { y: 0.85, label: "Target 85%", color: green }
```

### Eval Cases

```repeat
id: eval_cases
query: case_cards
rowKey: case_id
as: eval_case
layout: list
gap: sm
divided: true
emptyText: "No evaluation cases match the current filters."
active: "eval_case.case_id == state.selected_case"
item:
  row:
    justify: between
    align: center
    wrap: true
    gap: md
    children:
      - stack:
          gap: xs
          grow: 1
          children:
            - row:
                gap: sm
                align: center
                wrap: true
                children:
                  - text:
                      value: "{{eval_case.case_id}}"
                      mono: true
                      tone: muted
                      size: sm
                  - text:
                      value: "{{eval_case.case_name}}"
                      weight: semibold
                  - badge:
                      value: "{{eval_case.outcome}}"
                      tone: "{{eval_case.outcome_tone}}"
                  - badge:
                      value: "{{eval_case.model}}"
                      tone: muted
            - text:
                value: "Latest {{eval_case.score | percent}} · {{eval_case.duration_sec | number}}s · ${{eval_case.cost_usd | number}} · {{eval_case.total_runs}} runs"
                size: sm
                tone: muted
                mono: true
      - row:
          gap: md
          align: center
          wrap: true
          children:
            - progress:
                value: "{{eval_case.pass_rate_30d}}"
                max: 1
                label: "30d pass"
                format: percent
                tone: "{{eval_case.rate_tone}}"
                width: 110
            - sparkline:
                fromJson: eval_case.score_history
                format: percent
                tone: "{{eval_case.outcome_tone}}"
                width: 120
            - row:
                gap: xs
                align: center
                reveal: hover
                children:
                  - button:
                      id: compare
                      icon: git-compare
                      label: "{{eval_case.case_id in state.compare_cases ? 'Remove from comparison' : 'Compare case'}}"
                      iconOnly: true
                      variant: subtle
                      active: "eval_case.case_id in state.compare_cases"
                      onClick:
                        toggle: { compare_cases: eval_case.case_id }
                  - button:
                      id: trends
                      icon: chart-line
                      label: "Inspect {{state.trend_days}}d trends"
                      iconOnly: true
                      variant: primary
                      onClick:
                        set: { selected_case: eval_case.case_id }
```

```overlay
bind: selected_case
presentation: modal
size: xl
title: "{{queries.selected_case_meta.first.case_name ?? state.selected_case}} — {{state.trend_days}}d Trends"
subtitle: "Case {{state.selected_case}} · Model {{queries.selected_case_meta.first.model ?? '—'}} · Latest {{queries.selected_case_meta.first.last_run ?? '—'}}"
children:
  - row:
      justify: between
      align: center
      wrap: true
      gap: sm
      children:
        - select:
            label: Window
            bind: trend_days
            as: segmented
            options:
              - { value: 7, label: 7d }
              - { value: 30, label: 30d }
              - { value: 90, label: 90d }
        - row:
            gap: sm
            align: center
            children:
              - badge:
                  value: "{{queries.selected_case_meta.first.outcome ?? 'Unknown'}}"
                  tone: "{{queries.selected_case_meta.first.outcome_tone ?? 'muted'}}"
              - button:
                  id: modal_compare
                  icon: git-compare
                  label: "{{state.selected_case in state.compare_cases ? 'In comparison' : 'Add to comparison'}}"
                  tooltip: "Toggle this case in the multi-case comparison chart"
                  variant: subtle
                  active: "state.selected_case in state.compare_cases"
                  onClick:
                    toggle: { compare_cases: state.selected_case }
  - kpi:
      variant: frameless
      items:
        - { label: "Latest score", value: "{{queries.selected_case_meta.first.score}}", format: percent }
        - { label: "Runtime (s)", value: "{{queries.selected_case_meta.first.duration_sec}}", format: number, precision: 1 }
        - { label: "Cost ($)", value: "{{queries.selected_case_meta.first.cost_usd}}", format: currency }
  - grid:
      columns: 2
      gap: md
      children:
        - chart:
            query: selected_case_history
            title: "Score over time"
            type: line
            curve: straight
            dateGaps: true
            x: run_date
            y: score
            yFormat: percent
            height: 210
            referenceLines:
              - { y: 0.85, label: "Target 85%", color: green }
        - chart:
            query: selected_case_history
            title: "Runtime (seconds)"
            type: line
            curve: straight
            dateGaps: true
            x: run_date
            y: duration_sec
            yFormat: number
            height: 210
  - table:
      query: selected_case_history
      title: "Recent nightly runs"
      pageSize: 10
      columns:
        - { key: run_date, label: Date, nowrap: true }
        - { key: outcome, label: Outcome, type: badge }
        - { key: score, label: Score, format: percent, align: right }
        - { key: duration_sec, label: "Runtime (s)", format: number, align: right }
        - { key: cost_usd, label: "Cost ($)", format: currency, align: right }
```
