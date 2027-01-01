# Reports & Dashboards

Cubic Reports turn **GitHub Discussions** into live, browser-executed analytical dashboards — ideal for **nightly evals, harvester runs, scheduled agent summaries, and engineering metrics** — with zero backend servers, zero databases to operate, and zero source-code permissions on Cubic's GitHub App.

![Cubic grouped eval scorecard with minimal KPI strip and interactive sparkline hover tooltip](/images/reports/eval-scorecard.png)

```text
Nightly script / agent  ──pushes JSON/CSV──▶  eval-results repo (GitHub)
                                                      │
                                      Browser fetches via GitHub API
                                      (SHA-addressed LRU cache, 50 MB cap)
                                                      ▼
GitHub Discussion       ──Markdown + SQL──▶  sql.js (SQLite-WASM Worker)
  (Reports category)                                  │
                                                      ▼
                                      KPI strips · Observable Plot SVGs · Data Grids
```

---

## How It Works

1. **Report definitions ("the code")** live in **GitHub Discussions** (for example, in a `Reports` or `Dashboards` category). Discussions stay clean like documents — team comments live in a collapsible right-hand **Comments** sidebar (collapsed by default), and valid `sql` blocks tuck behind a subtle **`</>`** icon on each visualization.
2. **Report data ("pushed every night")** lives as `.json`, `.jsonl`/`.ndjson`, or `.csv` files (or a directory of per-run files like `runs/2026-12-30.json`) in any GitHub repository (e.g., `your-org/eval-results`).
3. **Execution happens 100% in your browser:** Cubic loads immutable file blobs directly from `https://api.github.com` (SHA-addressed in IndexedDB with a 50 MB LRU cap), hydrates an in-memory **SQLite (`sql.js`)** database inside a Web Worker, runs your read-only SQL queries, and renders interactive KPI cards, **Observable Plot** SVG charts, and grouped analytical data grids.

---

## Permissions & Security Model

- **GitHub Discussions:** Cubic only needs **`Discussions: Read-only`** to list, render, and read comments on reports. Granting **`Discussions: Read & write`** optionally enables creating, editing (with live preview), and commenting on reports directly inside Cubic.
- **Private data repositories (least-privilege):** The hosted `cubic-issues` GitHub App intentionally does **not** request repository `Contents` access. When a report references a private data repository (e.g. `your-org/eval-results`), Cubic prompts you inline — or lets you auto-discover repos in **Settings → GitHub → Report Data Source Tokens** — using a **Fine-Grained Personal Access Token** scoped strictly to:
  - Repository access: **Only select repositories → `your-org/eval-results`** *(one token can also cover multiple data repos)*
  - Repository permissions: **`Contents: Read-only`**
- **Cross-repository consent:** Same-organization reads (`your-org/app` → `your-org/eval-results`) are **automatically approved** when the report lives in a private repo of the same org (zero-click on self-hosted GitHub Apps with `Contents: Read-only`) or when you've bound a data token for that repo in Settings. Public-repo and cross-organization reads still prompt once before fetching any files, preventing untrusted Discussions from probing other repos.
- **Self-hosted teams:** If you [self-host Cubic](/self-hosting) with your own GitHub App, you can optionally grant **`Contents: Read-only`** on selected data repositories — Cubic automatically picks up your signed-in session without requiring each teammate to create a PAT.
- **Never embed tokens in Discussion Markdown.** Data tokens and cross-repo approvals are stored strictly in your browser's local IndexedDB, sent only to `https://api.github.com`, and wiped automatically when you sign out.

---

## Data Sources & SQL

Coding agents and humans build Cubic Reports by declaring data `sources:` in YAML frontmatter (optional when using built-in tables), writing named `sql` queries, and binding those queries to visual [Components](#components).

### Frontmatter `layout:` & `sources:`

Declare optional page layout (`layout: report` or `layout: dashboard`) and one or more GitHub data sources in YAML frontmatter at the top of the Discussion body. Each source key becomes a SQLite table name (`^[a-zA-Z_][a-zA-Z0-9_]*$`).

```yaml
---
title: Nightly Eval Dashboard
layout: report                    # report (default, with "On this page" outline) | dashboard (wide canvas, no outline)
sources:
  cases:
    repo: your-org/eval-results   # owner/repo (defaults to the Discussion's repo if omitted)
    path: epd-e2e/cases.json      # single file OR directory path
    ref: main                     # optional branch, tag, or commit SHA
    format: json                  # optional: json | jsonl | ndjson | csv (auto-inferred)
    pathKey: items                # optional dot-path into a JSON object (e.g. "data.cases")
  history:
    repo: your-org/eval-results
    path: epd-e2e/history.jsonl
  runs:
    repo: your-org/eval-results
    path: runs/                   # directory of per-run files
    limit: 60                     # max files when path is a directory (default 60, max 200)
    columns:                      # optional schema so empty [] files or all-null columns never break SQL
      - run_date
      - case_id
      - result
      - hours
---
```

**Page layouts:**
- **`layout: report` *(default)*** — Editorial reading width with an automatic sticky **"On this page"** outline on the right whenever the document contains 2+ `##` / `###` headings (automatically hides when you open the **Comments** sidebar).
- **`layout: dashboard`** — Full wide canvas with no outline, ideal for compact KPI strips paired with side-by-side (`width: half`) charts and tables.

**Supported source shapes:**
- **Single `.json` file:** Array of objects (`[{...}, {...}]`), single object (`{...}`), or nested object using `pathKey: "data.rows"`.
- **Single `.jsonl` / `.ndjson` file:** One JSON object per line (malformed lines are skipped with a notice instead of failing the report).
- **Single `.csv` file:** Standard RFC-4180 CSV with headers; numeric and boolean cells are automatically typed while quoted strings and leading-zero IDs are preserved as text.
- **Empty sources & optional `columns:`:** If a JSON/CSV file can be empty (`[]`) or a column is `null` across all rows, declare `columns: [col_a, col_b]` (or `{ col_a: text, hours: real }`) under the source so SQLite always creates the full table schema.
- **Directory of files (`path: runs/`):** Cubic lists the directory, sorts descending by filename (so ISO dates like `2026-12-30.json` come first), loads up to `limit` files, adds a `_source_file` column to each row, and caches immutable Git blobs by SHA in IndexedDB (bounded to 50 MB LRU).
- **Nested JSON columns:** Nested objects/arrays inside a row are stored as JSON text so you can query them with SQLite's built-in JSON1 functions (`json_extract(metrics, '$.p95_ms')`, `json_each(...)`).

### Built-in Tables (Zero Setup)

Even without a `sources:` block, every Cubic Report automatically includes two live SQLite tables populated from your repository's local cache (always initialized with their full schema, even when empty):

#### `cubic_issues`
| Column | Type | Description |
|---|---|---|
| `repo`, `number`, `title` | TEXT / INT | Repository, issue number, title |
| `state`, `state_reason` | TEXT | `open` / `closed`, reason |
| `status`, `status_category` | TEXT | Native GitHub Issue Status (`Backlog`, `Todo`, `In progress`, `In review`, `Done`) |
| `type`, `author`, `assignees`, `labels` | TEXT | Issue metadata (comma-separated for multi-value fields) |
| `milestone`, `comments` | INT | Milestone number and comment count |
| `created_at`, `updated_at`, `closed_at`, `url` | TEXT | ISO-8601 timestamps and GitHub URL |

#### `cubic_pull_requests`
| Column | Type | Description |
|---|---|---|
| `repo`, `number`, `title`, `state` | TEXT / INT | `open`, `closed`, or `merged` |
| `draft`, `merged` | INT | `1` or `0` |
| `author`, `assignees`, `labels`, `head_ref`, `base_ref` | TEXT | Branch and author metadata |
| `additions`, `deletions`, `changed_files`, `comments` | INT | Diff stats (when details have been loaded) |
| `created_at`, `updated_at`, `merged_at`, `closed_at`, `url` | TEXT | ISO-8601 timestamps and GitHub URL |

### Named SQL Blocks (` ```sql <name> `)

Define named, single-statement, read-only SQLite queries (`SELECT`, `WITH`, `EXPLAIN`). The worker enforces `PRAGMA query_only = ON`, blocks multi-statements, `PRAGMA`, `ATTACH`, and writes (`INSERT`, `UPDATE`, `DELETE`, `DROP`), caps results at 10,000 rows per query, and enforces a 10-second execution watchdog.

> **SQLite reserved keywords tip:** Common CI/eval field names like `case`, `group`, `order`, `index`, `values`, or `commit` are SQL keywords in SQLite. Quote them with double quotes (e.g. `SELECT "commit", "group", "case" FROM results`) or alias them in your data export to avoid syntax errors.

Valid `sql` blocks are hidden from the document flow so reports read cleanly. Every KPI strip, chart, and table has a subtle **`</>`** icon in its top-right corner so readers can expand and inspect the exact SQL query, row count, and runtime on demand:

![Expanded inline SQL inspector drawer triggered from the </> icon](/images/reports/sql-inspector.png)

````markdown
```sql latest
SELECT
  pass_rate,
  pass_rate - LAG(pass_rate) OVER (ORDER BY run_date) AS pass_delta,
  total_cases,
  avg_latency_s,
  cost_usd
FROM runs
ORDER BY run_date DESC
LIMIT 1
```
````

---

## Components

Every visual element in a Cubic Report is declared as a fenced Markdown block (YAML config) referencing one or more named `sql` queries. All components render **frameless by default** directly on the page canvas for a calm, editorial look (set `framed: true` on charts/tables or `variant: cards` on KPIs if you prefer bordered containers), and consecutive `width: half` charts or tables pair cleanly side-by-side.

### Component Catalog

| Component | Block & Variant / Type | Best For |
|---|---|---|
| **[KPI Metrics](#kpi-metrics--minimal-summary-strips)** | ```` ```kpi ```` (`frameless` default / `cards`) | Headline metrics with inline deltas (`▲ 18.2%`) and hover sparklines (1–4 columns) |
| **[Minimal Summary Strip](#minimal-editorial-summary-strip)** | ```` ```kpi ```` (`variant: minimal`) | Compact horizontal headline counters above a scorecard (`8 cases · 6 steady · 1 moved`) |
| **[Line Chart](#line-chart)** | ```` ```chart ```` (`type: line`) | Time-series trends, pass-rate curves, and multi-series comparisons |
| **[Area Chart](#area-chart)** | ```` ```chart ```` (`type: area`) | Cumulative or daily volume trends (auto-stacks when `series` is set) |
| **[Bar Chart](#bar-chart)** | ```` ```chart ```` (`type: bar`) | Vertical categorical or per-day comparisons |
| **[Horizontal Bar Chart](#horizontal-bar-chart)** | ```` ```chart ```` (`type: bar_horizontal`) | Ranked breakdowns with longer category names (e.g. status, suite, author) |
| **[Stacked Bar Chart](#stacked-bar-chart)** | ```` ```chart ```` (`type: stacked_bar`) | Part-to-whole composition across dates or categories (`series` column) |
| **[Scatter Plot](#scatter-plot)** | ```` ```chart ```` (`type: scatter`) | Two-variable correlations such as latency vs. cost across models |
| **[Data Table](#data-tables--grouped-eval-data-grids)** | ```` ```table ```` | Searchable, sortable, paginated tabular data with clickable `#123` issue links |
| **[Grouped Analytical Scorecard](#grouped-scorecards--rich-cell-types)** | ```` ```table ```` (`groupBy`) | Sectioned eval grids with inline hover sparklines, subtext units, tag pills, semantic badges, and drill-down links |
| **[Table Cell Primitives](#table-column-cell-types)** | `type: text \| sparkline \| badge` | Inline micro-visualizations and status pills inside any `table` column |
| **[Value Formatters](#value-formatters)** | `format:` / `yFormat:` | Consistent formatting for numbers, ratios, percentage points, currency, durations, and byte sizes |
| **[Markdown Prose & Details](#markdown-prose-issue-links--details)** | Standard Markdown | Narrative commentary, clickable `#123` issue chips, and collapsible `<details>` traces |

---

### KPI Metrics & Minimal Summary Strips

The `kpi` block reads row 0 of a named SQL query and renders **frameless** headline numbers by default (matching an editorial dashboard), a compact horizontal **`minimal`** summary strip, or optional bordered **`cards`**.

![Frameless KPI metrics with sparkline alongside Observable Plot bar and gradient area charts](/images/reports/kpi-and-charts.png)

| Option | Type | Description |
|---|---|---|
| `variant` | `'frameless' \| 'minimal' \| 'cards'` | Visual style (`frameless` default; use top-level `items:` array when setting `variant`) |
| `query` | string *(required)* | Name of a `sql` query block (row 0 is displayed) |
| `value` | string *(required)* | Column name for the primary metric |
| `label` | string | Metric caption (defaults to `value`) |
| `format`, `precision` | string / number | Any [Value Formatter](#value-formatters) and optional decimal places (`0`–`20`) |
| `delta` | string | Optional column name for the change badge (`cards` variant) |
| `deltaFormat` | string | Formatter for `delta` (defaults to `format`) |
| `deltaLabel` | string | Optional suffix next to delta (e.g. `vs prev`) |
| `invertDelta` | boolean | `true` treats negative deltas as green (ideal for latency, cost, or error count) |
| `sparklineQuery` | string | Optional series query rendered as an interactive hover sparkline (`cards` variant) |
| `sparklineX`, `sparklineY` | string | X tooltip label column and Y numeric column for the card sparkline |

#### Card Grid with Deltas & Sparklines
````markdown
```kpi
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

#### Minimal Editorial Summary Strip
````markdown
```kpi
variant: minimal
items:
  - query: summary
    value: cases
    label: cases
    format: integer
  - query: summary
    value: steady
    label: steady
    format: integer
  - query: summary
    value: moved
    label: moved
    format: integer
  - query: summary
    value: no_baseline
    label: without a baseline
    format: integer
```
````

---

### Charts (Observable Plot)

The `chart` block renders responsive, full-width, light/dark-themed **Observable Plot** SVG charts with interactive pointer tooltips. ISO date columns (`YYYY-MM-DD`) automatically render on a time axis, and `null` values leave clean gaps instead of dropping to zero.

| Option | Type | Description |
|---|---|---|
| `query` | string *(required)* | Name of a `sql` query block |
| `type` | string | `line` \| `area` \| `bar` \| `bar_horizontal` \| `stacked_bar` \| `scatter` |
| `x`, `y` | string *(required)* | Column names (`bar_horizontal` uses numeric `x` and categorical `y`) |
| `series` | string | Optional categorical column for multi-series lines, stacked areas/bars, and color legend |
| `color` | string | Single-series semantic name (`green`, `red`, `amber`, `blue`, `orange`, `purple`, `cyan`, `gray`) or hex color |
| `colors` | map | Explicit per-series color map, e.g. `{ Accepted: green, "Not accepted": amber, Failed: red }` |
| `title`, `subtitle` | string | Heading and caption |
| `xLabel`, `yLabel` | string | Axis labels |
| `yFormat`, `yPrecision` | string / number | Any [Value Formatter](#value-formatters) + fixed axis decimal places (applies to `x` on `bar_horizontal`; `integer` always uses whole-number ticks) |
| `yDomain` | `[min, max]` | Explicit numeric axis bounds, e.g. `[0, 1]` for pass rates (applies to `x` on `bar_horizontal`) |
| `curve` | `'monotone' \| 'straight' \| 'step'` | Line/area interpolation (`monotone` default; use `straight` or `step` to avoid smoothing between discrete runs) |
| `dateGaps` | boolean | When `true` on daily ISO-date `line`/`area` charts, inserts `null` gaps for missing calendar days instead of bridging across them |
| `referenceLines` | list | Horizontal target/threshold lines: `[{ y: 0.9, label: "Target", color: green, dashed: true }]` |
| `referenceBands` | list | Shaded tolerance bands: `[{ y1: 0.85, y2: 0.95, label: "Tolerance", color: green }]` |
| `height` | number | Pixel height (`140`–`720`, default `240`) |
| `grid` | boolean | Show subtle axis grid hairlines (default `true`) |
| `width` | `'full' \| 'half'` | Set `width: half` on consecutive charts/tables to place them side-by-side in a 2-column row |
| `framed` | boolean | Wrap the chart in a bordered surface card (default `false` — frameless) |

#### Line Chart
Supports `curve: monotone | straight | step`, `dateGaps: true` for missing calendar days, `colors:` per series, and `referenceLines` / `referenceBands`.
````markdown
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
  - y1: 0.9
    y2: 1.0
    label: Target zone
    color: green
referenceLines:
  - y: 0.9
    label: 90% SLA
    color: green
title: Pass Rate by Suite
```
````

#### Area Chart
Shaded trend curve; automatically stacks both fill and top stroke when `series` is provided.
````markdown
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

#### Bar Chart
Vertical bars with a zero baseline rule and hover tooltip.
````markdown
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

#### Horizontal Bar Chart
Horizontal bars with generous left margin (`120px`) for readable category labels.
````markdown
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

#### Stacked Bar Chart
Vertical bars grouped by `x` (ISO dates render cleanly on a band scale with no warning) and stacked by `series` with explicit semantic `colors:`.
````markdown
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

#### Scatter Plot
Plots two numeric variables with optional categorical color grouping via `series`.
````markdown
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

---

### Data Tables & Grouped Eval Data Grids

The `table` block renders either a standard searchable, sortable, paginated data table (zero column config required) or a **grouped analytical scorecard** with inline hover sparklines, subtext units, tag pills, clickable links, and semantic status badges.

| Table Option | Type | Description |
|---|---|---|
| `query` | string *(required)* | Name of a `sql` query block |
| `title`, `subtitle`, `rightLabel` | string | Card header (`title` + muted inline `subtitle` on left, `rightLabel` on right) |
| `groupBy` | string | Column name to group rows under full-width section headers (sorting stays within each group) |
| `search` | boolean | Show live filter input (default `true`; set `false` for clean scorecards) |
| `pageSize` | number | Rows per page for ungrouped tables (default `25`) |
| `sortBy`, `sortDir` | string | Default sort column and direction (`asc` \| `desc`) |
| `width` | `'full' \| 'half'` | Set `width: half` on consecutive tables/charts to place them side-by-side in a 2-column row |
| `framed` | boolean | Wrap the table in a bordered surface card (default `false` — frameless) |
| `columns` | list | Optional ordered list of column keys or rich column objects (defaults to all query columns) |

#### Simple Searchable Table
````markdown
```table
query: recent_open
title: Recently Updated Open Issues
sortBy: updated
sortDir: desc
pageSize: 15
```
````

#### Grouped Scorecards & Rich Cell Types

Configure `columns:` with objects to unlock rich analytical cells:

| Column Option | Type | Description |
|---|---|---|
| `key`, `label` | string | Column key and header label |
| `type` | `'text' \| 'sparkline' \| 'badge'` | Cell visualization primitive (default `text`) |
| `format`, `precision` | string / number | Any [Value Formatter](#value-formatters) and optional decimal places |
| `align` | `'left' \| 'right' \| 'center'` | Alignment (numeric columns auto-right-align with `tabular-nums`) |
| `bold` | boolean | Emphasize primary cell text |
| `nowrap` | boolean | Keep short cell values (e.g. case/model names) on a single line (`whitespace-nowrap`) |
| `width` | string / number | Fixed column width/min-width (e.g. `140` or `12rem` or `20%`) |
| `tagColumn` | string | Column whose value renders as a subtle pill beside the primary text (e.g. `Sample`) |
| `subtextColumn` | string | Column rendered as a muted second line under the primary value or `badge` (e.g. unit or run date) |
| `linkColumn` | string | Column containing an `https://` URL — `github.com` links open directly in a new tab; non-GitHub hosts show an external-link icon and ask for confirmation before opening |
| `toneColumn` | string | Colors a `badge` (`green`, `red`, `amber`, `blue`, `neutral`) or a `sparkline` terminal dot (`Moved`/`fail` → red) |
| `sparklineLabelsColumn` | string | Optional JSON array of X labels (e.g. `["20 Dec", "21 Dec", ...]`) displayed in the sparkline hover tooltip |
| `nullLabel` | string | Custom tooltip label for `null` points in a `sparkline` (default `"No run"`, e.g. `"Not accepted"`) |

#### Table Column Cell Types

1. **`type: text` *(default)*** — Formats numbers, dates (`YYYY-MM-DD`), clickable `#123` issue chips, optional `bold`, `nowrap`, `width`, `tagColumn`, `subtextColumn`, and `linkColumn`. Setting `type: text` explicitly disables auto-badging; omitted `type` on status-named columns only auto-badges when **every** non-empty value in the column matches a known status tone (all-or-nothing).
2. **`type: sparkline`** — Renders an inline SVG trend line with hover crosshair + floating tooltip, terminal tone dot, and gap handling (`null` entries render as isolated dots and display **`nullLabel`** or **`No run`** on hover). Accepts:
   - A JSON array of numbers/nulls (e.g. SQLite `json_group_array(value)`): `"[2.61, 2.60, null, 2.62]"` (pair with `sparklineLabelsColumn` for dated tooltips)
   - A JSON array of `{ x, y }` objects: `'[{"x":"26 Dec","y":89.0},{"x":"27 Dec","y":95.2}]'`
   - Comma-separated values: `"2.61,2.60,,2.62"`
3. **`type: badge`** — Renders a semantic status pill (with optional `subtextColumn` underneath, e.g. run date) colored automatically from value keywords (`Accepted`/`Steady`/`Pass`/`OK` → green, `Moved`/`Fail`/`Failed`/`Error` → red, `Not accepted`/`Warning`/`Flaky`/`2 accepted runs` → amber, `Done`/`Merged` → blue) or explicitly via `toneColumn`.

---

### Value Formatters

Use these formatter names in `kpi` (`format`, `deltaFormat`), `chart` (`yFormat`), and `table` columns (`format`):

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
| `duration_s` | Auto-scales `ms` / `s` / `m s` / `h m` from seconds | `0.45` → `450ms`, `125` → `2m 5s` |
| `bytes` | Auto-scales `B` / `KB` / `MB` / `GB` | `2048` → `2.0 KB` |

> **Percent scale tip:** Use `percent` / `signed_percent` when your SQL returns ratios (`0.942`, `0.076`). Use `percent_points` / `signed_percent_points` when your SQL already returns 0–100 numbers (`94.2`, `7.6`).

---

### Markdown Prose, Issue Links & Details

Everything outside declarative blocks renders as standard GitHub-flavored Markdown:
- **Issue references:** Mentioning `#42` in prose or table cells renders as an interactive chip that opens issue `#42` directly inside Cubic (inline code `` `#42` `` and fenced code blocks remain literal).
- **Collapsible sections:** Standard `<details><summary>…</summary>…</details>` blocks are supported for tucking away verbose run logs or methodology notes while other raw HTML remains safely escaped.
- **Regular code blocks:** Any other fenced block (```` ```ts ````, ```` ```json ````, or unnamed ```` ```sql ````) renders as normal syntax-styled Markdown code.

---

## Recipe: Grouped Eval Scorecard from `history.jsonl` + `cases.json`

Here is a complete, production-ready Cubic Report that joins a `cases.json` catalog with a nightly `history.jsonl` log using SQLite's `json_group_array` to build the grouped scorecard shown at the top of this page:

````markdown
---
title: EPD Evals — Nightly Scorecard
sources:
  cases:
    repo: your-org/eval-results
    path: epd-e2e/cases.json
  history:
    repo: your-org/eval-results
    path: epd-e2e/history.jsonl
---

```sql epd_cases
WITH ordered AS (
  SELECT
    h.case_id,
    h.night,
    h.gwp_total,
    h.unit,
    h.status,
    h.detail_url,
    ROW_NUMBER() OVER (PARTITION BY h.case_id ORDER BY h.night DESC) AS rn
  FROM history h
),
last_8 AS (
  SELECT * FROM ordered WHERE rn <= 8
)
SELECT
  c.category,
  c.title AS case_name,
  c.tag,
  (SELECT json_group_array(night) FROM (SELECT night FROM last_8 l WHERE l.case_id = c.id ORDER BY night ASC)) AS nights,
  (SELECT json_group_array(gwp_total) FROM (SELECT gwp_total FROM last_8 l WHERE l.case_id = c.id ORDER BY night ASC)) AS last_8_nights,
  (SELECT gwp_total FROM ordered o WHERE o.case_id = c.id AND o.rn = 1) AS latest_result,
  (SELECT unit FROM ordered o WHERE o.case_id = c.id AND o.rn = 1) AS unit_note,
  (SELECT detail_url FROM ordered o WHERE o.case_id = c.id AND o.rn = 1) AS detail_url,
  (SELECT status FROM ordered o WHERE o.case_id = c.id AND o.rn = 1) AS status,
  (
    SELECT (o1.gwp_total - AVG(o5.gwp_total)) / NULLIF(ABS(AVG(o5.gwp_total)), 0)
    FROM ordered o1
    JOIN ordered o5 ON o5.case_id = o1.case_id AND o5.rn BETWEEN 2 AND 6
    WHERE o1.case_id = c.id AND o1.rn = 1
  ) AS against_prev_5,
  (
    SELECT (MAX(o5.gwp_total) - MIN(o5.gwp_total)) / NULLIF(ABS(AVG(o5.gwp_total)), 0)
    FROM ordered o5
    WHERE o5.case_id = c.id AND o5.rn BETWEEN 1 AND 5
  ) AS spread_last_5
FROM cases c
ORDER BY c.category, c.title
```

```sql summary
WITH latest_per_case AS (
  SELECT
    c.id,
    (SELECT status FROM history h WHERE h.case_id = c.id ORDER BY h.night DESC LIMIT 1) AS status,
    (SELECT COUNT(*) FROM history h WHERE h.case_id = c.id AND h.gwp_total IS NOT NULL) AS accepted_runs
  FROM cases c
)
SELECT
  COUNT(*) AS cases,
  SUM(CASE WHEN LOWER(status) = 'steady' THEN 1 ELSE 0 END) AS steady,
  SUM(CASE WHEN LOWER(status) = 'moved' THEN 1 ELSE 0 END) AS moved,
  SUM(CASE WHEN accepted_runs < 6 THEN 1 ELSE 0 END) AS no_baseline
FROM latest_per_case
```

```kpi
variant: minimal
items:
  - query: summary
    value: cases
    label: cases
    format: integer
  - query: summary
    value: steady
    label: steady
    format: integer
  - query: summary
    value: moved
    label: moved
    format: integer
  - query: summary
    value: no_baseline
    label: without a baseline
    format: integer
```

```table
query: epd_cases
title: EPD evals
subtitle: Latest nightly run
rightLabel: GWP-total, A1–A3
groupBy: category
search: false
columns:
  - key: case_name
    label: Case
    bold: true
    tagColumn: tag
    linkColumn: detail_url
  - key: last_8_nights
    label: Last 8 nights
    type: sparkline
    sparklineLabelsColumn: nights
    toneColumn: status
  - key: latest_result
    label: Latest result
    format: number
    precision: 1
    bold: true
    subtextColumn: unit_note
  - key: against_prev_5
    label: Against previous 5
    format: signed_percent
  - key: spread_last_5
    label: Spread, last 5
    format: percent
  - key: status
    label: Status
    type: badge
```
````

---

## Recipe: Outlier-Resistant Median vs. Previous N Nights

Comparing the latest eval run against an **average** of the previous 5 nights can trigger false "Moved" alarms after a single outlier night. Here is a pure-SQLite pattern using window functions to compute the **median** of the previous 5 accepted runs per case:

```sql median_baseline
WITH accepted AS (
  SELECT
    case_id,
    run_date,
    gwp_total,
    ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY run_date DESC) AS rn
  FROM results
  WHERE result = 'Accepted' AND gwp_total IS NOT NULL
),
prev_5 AS (
  SELECT
    case_id,
    gwp_total,
    ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY gwp_total ASC) AS val_rn,
    COUNT(*) OVER (PARTITION BY case_id) AS n
  FROM accepted
  WHERE rn BETWEEN 2 AND 6
),
medians AS (
  SELECT
    case_id,
    AVG(gwp_total) AS median_prev_5,
    MAX(n) AS baseline_n
  FROM prev_5
  WHERE val_rn IN ((n + 1) / 2, (n + 2) / 2)
  GROUP BY case_id
)
SELECT
  l.case_id,
  l.run_date AS latest_date,
  l.gwp_total AS latest_result,
  m.median_prev_5,
  CASE
    WHEN m.baseline_n >= 3 AND ABS(m.median_prev_5) > 0
      THEN (l.gwp_total - m.median_prev_5) / ABS(m.median_prev_5)
    ELSE NULL
  END AS delta_vs_median
FROM accepted l
LEFT JOIN medians m ON m.case_id = l.case_id
WHERE l.rn = 1
ORDER BY l.case_id
```

---

## Interactive Reports (v2)

Reports v2 turns static Markdown dashboards into **interactive, shareable data apps** while staying 100% backwards-compatible with v1 reports, zero-backend, and zero-`eval`.

**Mental model:** *Declare state → Query data → Compose views → Change state.*

### 1. Frontmatter `state:` & Shareable URL Params (`?r.*`)

Declare page-level reactive variables under `state:` in frontmatter (`reportVersion: 2` is optional and auto-enabled whenever `state:` or v2 blocks are present). Opt any variable into the URL with `url: true` (or a shorter alias like `url: case`) — Cubic automatically serializes non-default values under the `?r.*` namespace (e.g. `?r.case=007&r.cmp=007&r.cmp=042`), preserves leading zeros on strings, and copies the exact filtered/overlay state when clicking **Copy link**.

```yaml
---
reportVersion: 2
title: Nightly Eval Explorer
layout: dashboard
sources:
  results:
    repo: your-org/eval-results
    path: nightly/results.json
state:
  model:         { type: "string?",  default: null, url: true }
  outcome:       { type: "string?",  default: null, url: true }
  search:        { type: string,     default: "",   url: q }
  selected_case: { type: "string?",  default: null, url: case }
  compare_cases: { type: "string[]", default: [],   url: cmp, maxItems: 6 }
  trend_days:    { type: number,     default: 30,   url: days, enum: [7, 30, 90] }
---
```

- **Supported types:** `string`, `string?`, `number`, `number?`, `boolean`, `boolean?`, `string[]`, `number[]`, `date_range`. Always quote `"string[]"` / `"number[]"` / `"string?"` inside YAML flow mappings (`{ ... }`), and always provide `type` when `default` is `null` or `[]`.
- **Optional constraints:** `enum`, `min`, `max`, `maxLength`, `maxItems`. Invalid URL params or actions are rejected safely without breaking the page.

### 2. Pure Standard SQLite Parameterization

Reference any declared state variable directly as `$name` in standard SQLite queries — zero custom macro preprocessors:

- **Scalars:** `WHERE ($model IS NULL OR model = $model)`
- **Lists (`string[]` / `number[]`):** Bound as JSON text; query with SQLite's built-in `json_each`:
  ```sql
  WHERE case_id IN (SELECT value FROM json_each($compare_cases))
  ```
- **Date windows:** `WHERE run_date >= DATE((SELECT MAX(run_date) FROM results), '-' || $trend_days || ' days')`
- **Small multiples (`match:`):** Instead of running N queries inside a repeater, run one partitioned SQL query and slice rows per item in O(1) via `match: { case_id: row.case_id }` on nested `chart`, `table`, or `repeat` nodes.
- **Lazy overlays:** SQL queries referenced *only* inside an `overlay` automatically defer execution until that overlay's `bind:` variable is non-empty, then run in ~1–5 ms against the resident SQLite worker session.

### 3. Composable Primitives & Expressions

v2 adds four top-level fences alongside `sql`, `kpi`, `chart`, and `table`:

| Fence | Purpose |
|---|---|
| ` ```controls ` | Toolbar of interactive `select` (`dropdown` \| `segmented`), `search`, `toggle`, `date_range`, and `button` controls |
| ` ```repeat ` | Data-driven repeater (`list` or `grid`) rendering any nested node tree per row (`query:` or `fromJson:`, `as:` alias, `rowKey:`, `pageSize:`) |
| ` ```overlay ` | Unified popup (`presentation: modal \| drawer \| popover`, `size: sm \| md \| lg \| xl`, `bind: <stateVar>`) with native Escape & deep-link support |
| ` ```view ` | Conditional or arbitrary nested layout container (`when:`, `row`, `stack`, `grid`, `details`) |

Inside `controls`, `repeat`, `overlay`, and `view`, compose any of the **19 name-as-key primitives**:
- **Layout:** `row`, `stack`, `grid` (`columns: 1..4`), `details`, `repeat`
- **Overlay:** `overlay` (`modal | drawer | popover`; closed when bound state is `null`, `""`, `false`, or `[]`)
- **Controls:** `select`, `search`, `toggle`, `date_range`, `button`
- **Display:** `text`, `markdown`, `badge`, `progress`, `sparkline` (`fromJson:`), `chart`, `table`, `kpi` (query-backed, literal, or mixed)

### 4. Icon Buttons, Tooltips & Hover-Reveal Controls

Extend `button` with curated kebab-case Lucide icons, instant dialog-aware tooltips, and hover-reveal inside repeater rows:

```yaml
- row:
    gap: xs
    align: center
    reveal: hover                 # Revealed on row hover / keyboard focus (stays visible when active!)
    children:
      - button:
          id: compare
          icon: git-compare       # Literal name from curated registry (run `--schema button` for full list)
          iconOnly: true          # Square icon button; `label` becomes aria-label + hover tooltip
          label: "Compare case"
          variant: subtle
          active: "eval_case.case_id in state.compare_cases"
          onClick:
            toggle: { compare_cases: eval_case.case_id }
      - button:
          id: trends
          icon: chart-line
          iconOnly: true
          label: "Inspect 30d trends"
          tooltip: "Open multi-metric trend modal"   # Optional custom tooltip on any button
          variant: primary
          onClick:
            set: { selected_case: eval_case.case_id }
```

- **Curated icons (36):** `chart-line`, `bar-chart`, `trending-up`, `trending-down`, `activity`, `git-compare`, `layers`, `sparkles`, `table`, `eye`, `external-link`, `arrow-up-right`, `chevron-right`, `chevron-down`, `filter`, `sliders`, `search`, `refresh`, `rotate-ccw`, `copy`, `download`, `plus`, `minus`, `check`, `x`, `info`, `alert-triangle`, `alert-circle`, `check-circle`, `x-circle`, `clock`, `calendar`, `code`, `link`, `star`, `pin`.
- **`reveal: hover`:** Supported on `row`, `stack`, and `button` inside a `repeat` item. Automatically stays visible whenever any contained button evaluates `active: true`, on keyboard focus, and on touch devices.

::: v-pre
### 5. Expressions, Action Cookbook & Common Pitfalls

- **Scopes:** `state.<var>`, `row.<col>` (or `<asAlias>.<col>` inside `repeat`; clicked row in chart `onClick` and table `onRowClick`), and `queries.<name>.first.<col> | .count | .loading | .truncated`.
- **Operators:** `?:`, `??`, `||`, `&&`, `!`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `in` (arrays), `.length`, and pipe formatters (`{{row.score | percent}}`, `| number`, `| integer`, `| currency`, `| compact`, `| date`, `| duration_s`, `| bytes`).
- **YAML quoting rule:** Always quote strings starting with `{{` or `!` in YAML (`value: "{{row.name}}"`, `when: "!state.only_failed"`), and quote `"string[]"` / `"number[]"` / `"string?"` inside YAML flow maps (`{ type: "string[]", default: [] }`).
- **Action string literals (common pitfall!):** Values inside `set:` and `toggle:` are **expressions**, not raw strings. Always nest quotes for string literals:
  - `set: { outcome: "'Failed'" }` *(correct — NOT `outcome: Failed`)*
  - `set: { selected_case: null }` *(clear nullable state / close overlay)*
  - `toggle: { only_failed: "!state.only_failed" }` or `set: { only_failed: "!state.only_failed" }`
  - `toggle: { compare_cases: row.case_id }` *(toggles array membership; for scalars, toggles between value and default)*
  - `reset: all` or `reset: [model, outcome, search]`
  - Multi-step actions: pass an array (`- set: ...` then `- reset: ...`); keys inside one object share a snapshot, ordered array steps see preceding updates, and any validation error rolls back atomically.
- **Limits:** 512 KB max report size, 12 max nesting depth, 500 max nodes, 10,000 rows per query, no YAML anchors/aliases.
:::

See the complete runnable flagship example in [`docs/examples/nightly-eval-explorer.md`](https://github.com/mikaeltellhed/cubic-issues/blob/main/docs/examples/nightly-eval-explorer.md) (paired with `docs/examples/nightly-eval-results.json`), or fetch the compact coding-agent guide directly at [`/llms-reports.txt`](/llms-reports.txt).

---

## Testing Reports Locally & Auto-Syncing from Git (`.cubic/reports/`)

To review report changes in pull requests — and give coding agents a tight build-validate-preview loop — keep report Markdown files in `.cubic/reports/*.md`, inspect the live schema, inspect query rows, simulate clicks, preview visually in the browser, and sync merged changes to Discussions with a GitHub Action.

### 1. Discover the Schema, Inspect Rows & Simulate Clicks (`pnpm report:check`)

Cubic ships a zero-server CLI that compiles your report with the exact browser compiler, loads local JSON/JSONL/CSV files (or directories), executes every SQL query in real `sql.js`, cross-checks exact column names / enum values / icon names / state bindings, samples query rows, and simulates interactive clicks via real `applyStateActions`:

```bash
# Print the authoritative v2 schema (or inspect one primitive with --schema <node>)
pnpm report:check --schema
pnpm report:check --schema button

# Validate queries, state bindings, and inspect sample rows + column types/null counts
pnpm report:check docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json \
  --rows case_cards:3

# Simulate interactive user clicks end-to-end and headless test-render the resulting state + open modal
pnpm report:check docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json \
  --click eval_cases@007.compare \
  --click eval_cases@042.compare \
  --click eval_cases@007.trends \
  --render

# Or jump directly to a specific URL/filter state with --state (and --json for CI / agents)
pnpm report:check docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json \
  --state selected_case=007 --state compare_cases=007 \
  --render --json
```

Exits with code `0` when all queries, expressions, simulated clicks, and bindings pass, or `1` with actionable diagnostics and "did you mean" suggestions.

### 2. Live Visual Preview (`pnpm report:preview`)

Preview any local report Markdown file with local JSON/JSONL/CSV fixtures in your real browser — with instant live reload on file save, Light/Dark mode toggle, and shareable `?r.*` URL bar:

```bash
pnpm report:preview docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json
# Opens at http://localhost:5175/__preview
```

### 3. GitHub Action: Auto-Sync `.cubic/reports/*.md` → Discussions

Add `.github/workflows/sync-cubic-reports.yml` to your repository so every merged PR touching `.cubic/reports/*.md` automatically creates or updates the matching GitHub Discussion (no `Contents` permission needed on Cubic's GitHub App):

```yaml
name: Sync Cubic Reports to Discussions
on:
  push:
    branches: [main]
    paths: ['.cubic/reports/*.md']

permissions:
  contents: read
  discussions: write

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Publish reports to GitHub Discussions
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPO: ${{ github.repository }}
          CATEGORY_SLUG: reports
        run: |
          OWNER="${REPO%/*}"
          NAME="${REPO#*/}"
          REPO_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){id}}' -f o="$OWNER" -f r="$NAME" --jq '.data.repository.id')
          CAT_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){discussionCategories(first:20){nodes{id slug}}}}' -f o="$OWNER" -f r="$NAME" --jq ".data.repository.discussionCategories.nodes[] | select(.slug==\"$CATEGORY_SLUG\") | .id")

          for file in .cubic/reports/*.md; do
            TITLE=$(awk '/^title:/{sub(/^title:[[:space:]]*/, ""); gsub(/^["'\'']|["'\'']$/, ""); print; exit}' "$file")
            [ -z "$TITLE" ] && TITLE=$(basename "$file" .md)

            EXISTING_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){discussions(first:100){nodes{id title}}}}' -f o="$OWNER" -f r="$NAME" --jq ".data.repository.discussions.nodes[] | select(.title==\"$TITLE\") | .id" | head -n 1)

            if [ -n "$EXISTING_ID" ]; then
              gh api graphql \
                -f query='mutation($id:ID!,$title:String!,$body:String!){updateDiscussion(input:{discussionId:$id,title:$title,body:$body}){discussion{url}}}' \
                -f id="$EXISTING_ID" -f title="$TITLE" -F body=@"$file"
            else
              gh api graphql \
                -f query='mutation($repoId:ID!,$catId:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repoId,categoryId:$catId,title:$title,body:$body}){discussion{url}}}' \
                -f repoId="$REPO_ID" -f catId="$CAT_ID" -f title="$TITLE" -F body=@"$file"
            fi
          done
```

---

## Publishing a Report Manually from CI or an Agent (`gh` CLI)

Push your nightly data update to your data repo (`history.jsonl` or `runs/2026-12-30.json`), and publish or update the Discussion definition once (or whenever you want to change the dashboard layout):

```bash
# 1. Push nightly JSON/JSONL update to your eval-results repo
git add epd-e2e/history.jsonl
git commit -m "evals: nightly run 2026-12-30"
git push

# 2. (One-time) Create the Discussion report via GitHub GraphQL API using gh CLI
REPO_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){id}}' -f o=your-org -f r=your-app --jq '.data.repository.id')
CAT_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){discussionCategories(first:20){nodes{id slug}}}}' -f o=your-org -f r=your-app --jq '.data.repository.discussionCategories.nodes[] | select(.slug=="reports") | .id')

gh api graphql \
  -f query='mutation($repoId:ID!,$catId:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repoId,categoryId:$catId,title:$title,body:$body}){discussion{url}}}' \
  -f repoId="$REPO_ID" \
  -f catId="$CAT_ID" \
  -f title="EPD Evals — Nightly Scorecard" \
  -F body=@report.md
```

Once published, you rarely need to touch the Discussion again — every night when your script pushes updated JSON/JSONL/CSV files, Cubic fetches the new Git blob SHA, hydrates SQLite in milliseconds, and renders the latest charts and scorecards.
