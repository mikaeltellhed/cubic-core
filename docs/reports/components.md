# Components & Catalog

Every visual element in a Cubic Report is declared as a fenced YAML block (or nested inside `controls`, `repeat`, `overlay`, or `view`). Components render **frameless by default** on the page canvas for a calm, editorial look — set `framed: true` on charts/tables or `variant: cards` on KPIs when you want bordered containers.

**Jump to:** [19 Primitives](#all-19-composable-primitives) · [KPI Metrics](#kpi-metrics-minimal-summary-strips) · [Charts](#charts-observable-plot) · [Tables & Scorecards](#data-tables-grouped-analytical-scorecards) · [Controls & Icons](#controls-layout-primitives-v2) · [Formatters](#value-formatters)

## All 19 Composable Primitives

| Category | Primitive | Summary |
|---|---|---|
| **Layout** *(5)* | `row` | Horizontal flex container (`gap`, `justify`, `align`, `wrap`, `reveal`) |
| | `stack` | Vertical flex container (`framed`, `divided`, `tone`, `onClick`, `reveal`) |
| | `grid` | Responsive 1–4 column grid (`columns: 1 \| 2 \| 3 \| 4`) |
| | `details` | Collapsible disclosure section (`label`, `defaultOpen`) |
| | `repeat` | Data-driven `list` or `grid` repeater (`query` / `fromJson`, `as`, `rowKey`, `pageSize`, inline `expand`) |
| **Overlay** *(1)* | `overlay` | Unified `<dialog>` popup (`presentation: modal \| drawer \| popover`, `size: sm..xl`) |
| **Controls** *(5)* | `select` | `dropdown`, `segmented`, or automatic multi-select (when bound to `string[]` / `number[]`) |
| | `search` | Debounced text filter bound to `string` / `string?` |
| | `toggle` | Boolean switch bound to `boolean` / `boolean?` |
| | `date_range` | Start/end date picker bound to `date_range` or `[fromVar, toVar]` |
| | `button` | Action or link button (`primary \| subtle \| ghost`, `icon`, `iconOnly`, `tooltip`, `reveal`) |
| **Display** *(8)* | `text` | Inline text (static or dynamic `tone`), monospace `<pre>` block (`block: true`, `maxHeight`), or link |
| | `markdown` | Sanitized GFM Markdown with post-parse text-node interpolation |
| | `badge` | Semantic status pill (`default \| muted \| info \| success \| warning \| danger`) |
| | `progress` | Compact horizontal progress bar with formatted label |
| | `sparkline` | Compact inline SVG `line` or `bar` chart (`fromJson:` or `query:` + `match:`, per-point `tone`, tooltip, `onClick`) |
| | `kpi` | `frameless`, `minimal`, or `cards` metric strip (query-backed, literal, or mixed) |
| | `chart` | 6 Observable Plot SVG chart types (`line`, `area`, `bar`, `bar_horizontal`, `stacked_bar`, `scatter`) |
| | `table` | Searchable, sortable, paginated, or `groupBy` analytical scorecard |

::: tip Inspect live prop definitions
Run `pnpm report:check --schema` or `pnpm report:check --schema <primitive>` (e.g. `--schema button`) for the exact compiler grammar, allowed enums, and defaults.
:::

---

## KPI Metrics & Minimal Summary Strips

The `kpi` block displays row 0 of a named SQL query (or literal v2 template expressions like <code v-pre>"{{queries.meta.first.score}}"</code>) as **frameless** headline numbers (default), a compact **`minimal`** horizontal counter strip, or bordered **`cards`**.

<figure class="cubic-shot">
  <img src="/images/reports/kpi-and-charts.png" alt="Frameless KPI metrics with sparkline alongside Observable Plot bar and gradient area charts" width="1463" height="1312" loading="lazy" decoding="async" />
  <figcaption>Frameless KPI strip with inline sparkline paired above horizontal bar and gradient area Observable Plot charts.</figcaption>
</figure>

| Option | Type | Description |
|---|---|---|
| `variant` | `'frameless' \| 'minimal' \| 'cards'` | Visual style (`frameless` default; use top-level `items:` when setting `variant`) |
| `query` | string | Name of a `sql` query block (row 0 is displayed; omit for literal v2 items) |
| `value` | string *(required)* | SQL column name (query-backed) or template string (literal) |
| `label` | string | Metric caption (defaults to `value`) |
| `format`, `precision` | string / number | Any [Value Formatter](#value-formatters) and optional decimals (`0`–`20`) |
| `delta` | string | Optional change badge column (`frameless` and `cards` — not `minimal`) |
| `deltaFormat`, `deltaLabel` | string | Formatter for `delta` and optional suffix (e.g. `vs prev`) |
| `invertDelta` | boolean | `true` treats negative deltas as green (latency, cost, errors) |
| `sparklineQuery`, `sparklineX`, `sparklineY` | string | Optional interactive hover sparkline (`frameless` and `cards` — not `minimal`) |

::: code-group

````markdown [KPI Cards with Deltas & Sparklines]
```kpi
variant: cards
items:
  - query: latest
    value: pass_rate
    label: Pass Rate
    format: percent
    delta: pass_delta
    deltaFormat: signed_percent
    deltaLabel: vs prev
    sparklineQuery: trend
    sparklineX: run_date
    sparklineY: pass_rate
  - query: latest
    value: avg_latency_s
    label: Avg Latency
    format: duration_s
    delta: latency_delta
    invertDelta: true
```
````

````markdown [Minimal Editorial Strip]
```kpi
variant: minimal
items:
  - { query: summary, value: cases, label: cases, format: integer }
  - { query: summary, value: steady, label: steady, format: integer }
  - { query: summary, value: moved, label: moved, format: integer }
  - { query: summary, value: no_baseline, label: without a baseline, format: integer }
```
````

:::

---

## Charts *(Observable Plot)*

The `chart` block renders responsive, light/dark-themed **Observable Plot** SVG charts with pointer tooltips. ISO date columns (`YYYY-MM-DD`) automatically use a time axis, and `null` values leave clean gaps instead of dropping to zero. Categorical `bar`, `stacked_bar`, and `bar_horizontal` charts **preserve your SQL query's row order** instead of sorting labels alphabetically (so `12-31` stays before `01-02`).

| Option | Type | Description |
|---|---|---|
| `query` | string *(required)* | Name of a `sql` query block |
| `type` | string | `line` \| `area` \| `bar` \| `bar_horizontal` \| `stacked_bar` \| `scatter` |
| `x`, `y` | string *(required)* | Column names (`bar_horizontal` uses numeric `x` and categorical `y`) |
| `series` | string | Categorical column for multi-series lines, stacked areas/bars, and legend |
| `color` / `colors` | string / map | Semantic name (`green`, `red`, `amber`, `blue`, `orange`, `purple`, `cyan`, `gray`) or hex |
| `title`, `subtitle` | string | Heading and caption |
| `xLabel`, `yLabel` | string | Axis labels |
| `yFormat`, `yPrecision` | string / number | [Value Formatter](#value-formatters) + fixed axis decimals (applies to `x` on `bar_horizontal`; `integer` keeps whole ticks) |
| `yDomain` | `[min, max]` | Explicit numeric axis bounds (e.g. `[0, 1]`) |
| `curve` | `'monotone' \| 'straight' \| 'step'` | Interpolation mode (`straight` or `step` avoids smoothing discrete runs) |
| `dateGaps` | boolean | Insert `null` gaps for missing calendar days on daily ISO-date `line`/`area` charts |
| `referenceLines` | list | `[{ y: 0.9, label: "Target", color: green, dashed: true }]` |
| `referenceBands` | list | `[{ y1: 0.85, y2: 0.95, label: "Tolerance", color: green }]` |
| `height` | number | Pixel height (`140`–`720` in v1, `120`–`720` in v2; default `240`) |
| `width` | `'full' \| 'half'` | Consecutive `width: half` charts/tables pair side-by-side |
| `framed` | boolean | Wrap in a bordered surface card (default `false`) |
| `match`, `onClick` | map / actions | v2 small-multiples filter & click-to-crossfilter (`row` = clicked point) |

::: code-group

````markdown [line]
```chart
query: trend_by_suite
type: line
x: run_date
y: pass_rate
series: suite
curve: straight
dateGaps: true
yFormat: percent
yPrecision: 0
yDomain: [0, 1]
referenceBands:
  - { y1: 0.9, y2: 1.0, label: "Target zone", color: green }
referenceLines:
  - { y: 0.9, label: "90% SLA", color: green }
title: Pass Rate by Suite
```
````

````markdown [area]
```chart
query: created_daily
type: area
x: day
y: issues_created
title: Issues Created Over Time
yLabel: Created per day
height: 230
```
````

````markdown [bar]
```chart
query: runs_per_week
type: bar
x: week
y: total_runs
title: Eval Runs per Week
yLabel: Runs
height: 220
```
````

````markdown [bar_horizontal]
```chart
query: by_status
type: bar_horizontal
x: issues
y: status
title: Issues by Status
xLabel: Issue count
height: 220
```
````

````markdown [stacked_bar]
```chart
query: outcomes_by_day
type: stacked_bar
x: run_date
y: cases
series: outcome
yFormat: integer
colors:
  Accepted: green
  Not accepted: amber
  Failed: red
title: Daily Case Outcomes
```
````

````markdown [scatter]
```chart
query: latency_vs_cost
type: scatter
x: avg_latency_s
y: cost_usd
series: model
title: Latency vs. Run Cost
xLabel: Latency (s)
yFormat: currency
```
````

:::

---

## Data Tables & Grouped Analytical Scorecards

The `table` block renders either a searchable, sortable, paginated table (zero column config required) or a **grouped analytical scorecard** with inline hover sparklines, subtext units, tag pills, clickable links, and semantic badges.

<figure class="cubic-shot">
  <img src="/images/reports/eval-scorecard.png" alt="Grouped analytical scorecard showing section headers, tag pills, inline hover sparklines with tooltip, subtext units, and status badges" width="1645" height="1571" loading="lazy" decoding="async" />
  <figcaption>A <code>groupBy: category</code> scorecard combining <code>tagColumn</code>, <code>type: sparkline</code>, <code>subtextColumn</code>, and <code>type: badge</code>.</figcaption>
</figure>

| Table Option | Type | Description |
|---|---|---|
| `query` | string *(required)* | Name of a `sql` query block |
| `title`, `subtitle`, `rightLabel` | string | Header (`title` + muted `subtitle` on left, `rightLabel` on right) |
| `groupBy` | string | Group rows under full-width section headers (sorting stays within each group) |
| `search` | boolean | Show live filter input (default `true`; `false` for clean scorecards) |
| `pageSize` | number | Rows per page for ungrouped tables (default `25`) |
| `sortBy`, `sortDir` | string | Default sort column and direction (`asc` \| `desc`) |
| `width`, `framed` | string / boolean | `'full' \| 'half'` and bordered card toggle (`false` default) |
| `columns` | list | Ordered column keys or rich column objects (defaults to all query columns) |
| `match`, `rowKey`, `onRowClick`, `active` | v2 props | Small multiples, row selection highlight, and click actions |

### Rich Column Options

| Option | Type | Description |
|---|---|---|
| `key`, `label` | string | Column key and header label |
| `type` | `'text' \| 'sparkline' \| 'badge'` | Cell primitive (`text` default; disables auto-badging when explicit) |
| `format`, `precision` | string / number | Any [Value Formatter](#value-formatters) + optional decimals |
| `align` | `'left' \| 'right' \| 'center'` | Numeric columns auto-right-align with `tabular-nums` |
| `bold`, `nowrap`, `width` | boolean / string | Emphasis, `whitespace-nowrap`, and fixed width (`140`, `12rem`, `20%`) |
| `tagColumn` | string | Renders a subtle pill beside primary text (e.g. `Sample`) |
| `subtextColumn` | string | Muted second line under primary value or `badge` (e.g. unit or date) |
| `linkColumn` | string | `https://` URL — `github.com` opens directly; external hosts prompt for confirmation on each click |
| `toneColumn` | string | Colors a `badge` (`green`, `red`, `amber`, `blue`, `neutral`) or `sparkline` terminal dot |
| `sparklineLabelsColumn` | string | JSON array of X labels (e.g. `["20 Dec", "21 Dec"]`) for hover tooltips |
| `nullLabel` | string | Tooltip label for `null` points in a sparkline (default `"No run"`) |

### Cell Primitive Behavior

- **`type: text` *(default)*:** Formats numbers, ISO dates, and clickable `#123` issue chips. Omitted `type` on status-named columns only auto-badges when *every* non-empty value matches a known status tone (all-or-nothing).
- **`type: sparkline`:** Inline SVG trend line with hover crosshair, tooltip, terminal tone dot, and gap handling (`null` renders isolated dots). Accepts a JSON array of numbers/nulls (`"[2.61, 2.60, null, 2.62]"`), `{ x, y }` objects, or comma-separated numbers.
- **`type: badge`:** Semantic status pill auto-colored from keywords (`Accepted`/`Steady`/`Pass`/`OK` → green, `Moved`/`Fail`/`Failed`/`Error` → red, `Not accepted`/`Warning`/`Flaky` → amber, `Done`/`Merged` → blue) or explicitly via `toneColumn`.

---

## Controls & Layout Primitives (v2)

Quick YAML copy snippets for interactive controls and inline display nodes:

```yaml
# Top-level toolbar controls inside ```controls (scoped to state.*, not row.*)
- select: { bind: model, as: dropdown, optionsQuery: models_list, placeholder: "All models", clearable: true }
- select: { bind: outcome, as: segmented, options: [{ label: All, value: null }, { label: Failed, value: Failed }] }
- search: { bind: search, placeholder: "Filter cases..." }
- toggle: { bind: only_failed, label: "Only failed" }
- date_range: { bind: [from_date, to_date], label: "Window" }
- button: { id: reset, icon: rotate-ccw, label: "Reset filters", variant: ghost, onClick: { reset: all } }

# Row-scoped controls & display primitives inside repeat.item
- button: { id: trends, icon: chart-line, iconOnly: true, label: "Inspect trends", tooltip: "Open 30d modal", variant: primary, onClick: { set: { selected_case: row.case_id } } }
- text: { value: "{{row.name}}", size: md, weight: semibold, tone: "{{row.tone}}", mono: false }
- markdown: { value: "**{{row.title}}** — see details below" }
- badge: { value: "{{row.outcome}}", tone: "{{row.outcome_tone}}" }
- progress: { value: "{{row.pass_rate}}", max: 1, label: "30d pass", format: percent, tone: success, width: 110 }
- sparkline: { type: bar, fromJson: row.runs_json, format: duration_s, width: 120, height: 30, nullLabel: "No run", onClick: { set: { selected_run: row.run_id } } }
- sparkline: { type: line, query: case_runs, match: { case_id: row.case_id }, valueField: duration_s, labelField: run_date, toneField: status_tone, format: duration_s, height: 28, onClick: { set: { selected_run: row.run_id } } }
- details: { label: "Show raw trace", defaultOpen: false, children: [ { text: { value: "{{row.log}}", block: true, maxHeight: 240 } } ] }
```

### Compact Inline Bars & Interactive Sparklines

`sparkline` supports both `line` (default, `22px` tall) and `bar` (`30px` tall) modes with zero axes, legends, or titles — ideal inside `repeat` rows for nightly test-case scorecards:

- **Data source (mutually exclusive, capped at 500 points):** `fromJson:` accepts scalar arrays (`[1.2, null, 2.4]`, wrapped as `{ value, index }` with 0-based `index` and `#1`-based default tooltip labels) or object arrays (`[{ value, label?, tone?, ... }]`), or use `query:` + optional `match:` with `valueField` (default `value`), `labelField` (default `label`), and `toneField` (default `tone`).
- **Uniform bar widths & alignment:** `type: bar` caps bar width to `12px` by default (configurable via `maxBarWidth: 2..64`) and right-aligns sparse runs so the latest run aligns vertically across rows. Set `slots: N` (`1..500`) to divide the full width into `max(N, points)` uniform slots filled from the right.
- **Per-point/bar colors (including missing values):** Set `tone` (or `toneField`) on each datum (semantic names like `success`/`danger`/`warning`/`info`/`muted` or color aliases like `green`/`red`/`amber`/`blue`/`gray`). Line sparklines automatically render colored dots when points carry per-point tones, and missing-value runs (`value: null`) preserve their datum `tone` as a colored marker instead of turning grey.
- **Click & keyboard actions:** Add `onClick` to receive the clicked datum as `row` (note: `row` is shadowed by the clicked datum — set `as:` on any enclosing `repeat` if you also need the repeat row). Points use a roving `tabIndex` (`ArrowLeft`/`ArrowRight`/`Home`/`End`, `Enter`/`Space`) with dialog-aware hover/focus tooltips.
- **Dynamic `text` tone:** `text` accepts template expressions for `tone` (e.g. <code v-pre>tone: "{{row.tone}}"</code>) normalized at runtime while keeping strict validation on static literals.
- **Inline row expansion:** Add `expand:` directly on a `repeat` block (recommended with `rowKey`) to render a built-in leading chevron toggle on each row. Clicking the row toggles expansion unless `repeat` defines `onClick` or `href`; expanded state is local UI state and is not persisted in the URL.

### Curated Icon Names (36)

`button` accepts only literal names from this compile-time checked Lucide registry:

```text
chart-line     bar-chart      trending-up     trending-down   activity      git-compare
layers         sparkles       table           eye             external-link arrow-up-right
chevron-right  chevron-down   filter          sliders         search        refresh
rotate-ccw     copy           download        plus            minus         check
x              info           alert-triangle  alert-circle    check-circle  x-circle
clock          calendar       code            link            star          pin
```

---

## Value Formatters

Available in `kpi` (`format`, `deltaFormat`), `chart` (`yFormat`), `table` columns (`format`), `progress`, `sparkline`, and expression pipes (<code v-pre>{{x | format}}</code>):

| Format | Scale / Behavior | Example Input → Output |
|---|---|---|
| `number` | Locale-formatted decimal (optional `precision`) | `1240.5` → `1,240.5` |
| `integer` | Rounded whole number | `1240.7` → `1,241` |
| `signed_number` | Explicit `+` / `−` sign | `12.3` → `+12.3`, `-12.3` → `−12.3` |
| `percent` | **Ratio** (`× 100`) | `0.942` → `94.2%`, `2.0` → `200%` |
| `signed_percent` | **Ratio** (`× 100`) with explicit sign | `0.076` → `+7.6%`, `-0.005` → `−0.5%` |
| `percent_points` | **0–100 scale** (no `× 100`) | `94.2` → `94.2%` |
| `signed_percent_points` | **0–100 scale** with explicit sign | `0.8` → `+0.8%`, `-1.2` → `−1.2%` |
| `currency` | USD formatting | `4.5` → `$4.50` |
| `compact` | Short locale notation | `12480` → `12.5K` |
| `date` | ISO calendar date (`YYYY-MM-DD`) | `"2026-12-30T14:22:00Z"` → `2026-12-30` |
| `duration_s` | Auto-scales `ms` / `s` / `m s` from seconds | `0.45` → `450ms`, `125` → `2m 5s`, `4500` → `75m 0s` |
| `bytes` | Auto-scales `B` / `KB` / `MB` / `GB` / `TB` | `2048` → `2.0 KB` |

::: tip Percent scale rule
Use `percent` / `signed_percent` when SQL returns ratios (`0.942`, `0.076`). Use `percent_points` / `signed_percent_points` when SQL already returns 0–100 values (`94.2`, `7.6`).
:::

## Markdown Prose, Issue Links & Details

Everything outside declarative blocks renders as GitHub-flavored Markdown:
- **Issue references:** Mentioning `#42` in prose or table cells turns into an interactive chip that opens issue `#42` inside Cubic (inline code `` `#42` `` and fenced code remain literal).
- **Collapsible sections:** Standard `<details><summary>…</summary>…</details>` blocks are supported for methodology notes and verbose logs; other raw HTML is safely escaped.
- **Regular code blocks:** Unnamed ```` ```sql ```` or any other language fence renders as standard syntax-highlighted code.
