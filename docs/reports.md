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
- **Cross-repository consent:** When a report in `org/app` references a different data repository (such as `org/eval-results`), Cubic asks you once to approve `(org/app → org/eval-results)` before fetching any files, preventing untrusted Discussions from silently probing other repositories you have access to.
- **Never embed tokens in Discussion Markdown.** Data tokens and cross-repo approvals are stored strictly in your browser's local IndexedDB, sent only to `https://api.github.com`, and wiped automatically when you sign out.

---

## Complete Specification (Human & Coding Agent Reference)

Coding agents can publish or update a Cubic Report by creating or editing a GitHub Discussion containing YAML frontmatter and declarative fenced blocks (`sql <name>`, `kpi`, `chart`, `table`).

### 1. Frontmatter `sources:`

Declare one or more GitHub data sources in YAML frontmatter at the top of the Discussion body. Each key becomes a SQLite table name (`^[a-zA-Z_][a-zA-Z0-9_]*$`).

```yaml
---
title: Nightly Eval Dashboard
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
---
```

**Supported source shapes:**
- **Single `.json` file:** Array of objects (`[{...}, {...}]`), single object (`{...}`), or nested object using `pathKey: "data.rows"`.
- **Single `.jsonl` / `.ndjson` file:** One JSON object per line.
- **Single `.csv` file:** Standard RFC-4180 CSV with headers; numeric and boolean cells are automatically typed.
- **Directory of files (`path: runs/`):** Cubic lists the directory, sorts descending by filename (so ISO dates like `2026-12-30.json` come first), loads up to `limit` files, adds a `_source_file` column to each row, and caches immutable Git blobs by SHA in IndexedDB (bounded to 50 MB LRU).
- **Nested JSON columns:** Nested objects/arrays inside a row are stored as JSON text so you can query them with SQLite's built-in JSON1 functions (`json_extract(metrics, '$.p95_ms')`, `json_each(...)`).

---

### 2. Built-in Tables (Zero Setup)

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

---

### 3. Named SQL Blocks (` ```sql <name> `)

Define named, single-statement, read-only SQLite queries (`SELECT`, `WITH`, `EXPLAIN`). The worker enforces `PRAGMA query_only = ON`, blocks multi-statements, `PRAGMA`, `ATTACH`, and writes (`INSERT`, `UPDATE`, `DELETE`, `DROP`), caps results at 10,000 rows per query, and enforces a 10-second execution watchdog.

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

### 4. KPI Cards & Minimal Summary Strips (` ```kpi `)

Display one or more metrics reading row 0 of a named query. Choose between:
- **`variant: cards`** *(default)* — bordered 1–4 column KPI cards with deltas and interactive hover sparklines.
- **`variant: minimal`** — borderless editorial summary strip (`8 cases · 6 steady · 1 moved · 1 without a baseline`).

![KPI cards with sparkline alongside Observable Plot bar and area charts](/images/reports/kpi-and-charts.png)

#### Card Grid with Deltas & Sparklines
````markdown
```kpi
- query: latest
  value: pass_rate
  label: Pass Rate
  format: percent          # number | integer | percent | percent_points | signed_percent | signed_percent_points | signed_number | currency | duration_s | bytes
  delta: pass_delta        # optional delta column name
  deltaFormat: percent     # optional (defaults to format)
  deltaLabel: vs prev      # optional suffix
  invertDelta: false       # true = negative delta is green (e.g. latency or errors)
  sparklineQuery: trend    # optional series query for interactive hover sparkline
  sparklineX: run_date     # optional X label shown in sparkline hover tooltip
  sparklineY: pass_rate
- query: latest
  value: avg_latency_s
  label: Avg Latency
  format: duration_s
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

> **Percent formatting note:** `percent` and `signed_percent` always treat values as **ratios** (`0.942` → `94.2%`, `2.0` → `200%`, `0.076` → `+7.6%`, `-0.005` → `−0.5%`). If your SQL already returns values on a **0–100 scale** (e.g. `94.2` or `0.8`), use `percent_points` or `signed_percent_points` (`94.2` → `94.2%`, `0.8` → `+0.8%`).

---

### 5. Charts (` ```chart `)

Renders responsive, light/dark-themed **Observable Plot** SVG charts with interactive pointer tooltips. Six chart types are built in: `line`, `area`, `bar`, `bar_horizontal`, `scatter`, and `stacked_bar`.

| Option | Type | Description |
|---|---|---|
| `query` | string *(required)* | Name of a `sql` query block |
| `type` | string | `line` \| `area` \| `bar` \| `bar_horizontal` \| `scatter` \| `stacked_bar` |
| `x`, `y` | string *(required)* | Column names (ISO dates like `2026-12-30` auto-render on a time axis) |
| `series` | string | Optional categorical column for multi-series lines / stacked bars + legend |
| `color` | string | Optional single-series hex accent color |
| `title`, `subtitle` | string | Card heading and caption |
| `xLabel`, `yLabel` | string | Axis labels |
| `yFormat` | string | `number` \| `integer` \| `percent` \| `percent_points` \| `currency` \| `duration_s` \| `bytes` |
| `yDomain` | `[min, max]` | Explicit Y-axis bounds (e.g. `[0, 1]` for pass rates) |
| `height` | number | Pixel height (`140`–`720`, default `260`) |
| `grid` | boolean | Show horizontal/vertical grid lines (default `true`) |

#### Examples of Chart Types

````markdown
```chart
query: trend_by_suite
type: line
x: run_date
y: pass_rate
series: suite
yFormat: percent
yDomain: [0, 1]
title: Pass Rate by Suite
```

```chart
query: created_daily
type: area
x: day
y: issues_created
title: Issues Created Over Time
yLabel: Created per day
height: 230
```

```chart
query: by_status
type: bar_horizontal
x: issues
y: status
title: Issues by Status
xLabel: Issue count
height: 220
```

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

```chart
query: outcomes_by_day
type: stacked_bar
x: run_date
y: cases
series: outcome
title: Daily Case Outcomes
```
````

---

### 6. Interactive Tables & Grouped Eval Data Grids (` ```table `)

Renders either a standard sortable, searchable, paginated table (with automatic `#123` clickable issue links) or a grouped analytical scorecard with **inline interactive hover sparklines**, **subtext units**, **tag pills**, **clickable drill-down links**, **signed deltas**, and **semantic status badges**.

| Table Option | Type | Description |
|---|---|---|
| `query` | string *(required)* | Name of a `sql` query block |
| `title`, `subtitle`, `rightLabel` | string | Card header (`title` + muted inline `subtitle` on left, `rightLabel` on right) |
| `groupBy` | string | Column name to group rows under full-width section headers |
| `search` | boolean | Show filter input (default `true`; set `false` for clean scorecards) |
| `pageSize` | number | Rows per page for ungrouped tables (default `25`) |
| `sortBy`, `sortDir` | string | Default sort column and direction (`asc` \| `desc`) |

| Column Option | Type | Description |
|---|---|---|
| `key`, `label` | string | Column key and header label |
| `type` | string | `text` \| `sparkline` \| `badge` |
| `format`, `precision` | string / number | `number`, `integer`, `percent`, `percent_points`, `signed_percent`, `signed_percent_points`, `signed_number`, `currency`, `duration_s`, `bytes` |
| `align` | string | `left` \| `right` \| `center` (numeric columns auto-right-align) |
| `bold` | boolean | Emphasize primary cell text |
| `tagColumn` | string | Column whose value renders as a subtle pill next to the primary text (e.g. `Sample`) |
| `subtextColumn` | string | Column rendered as a muted second line under the primary value (e.g. `kg CO₂ eq per kg`) |
| `linkColumn` | string | Column containing an `https://` URL — `github.com` links open directly in a new tab; non-GitHub hosts show an external-link icon and ask for confirmation before opening |
| `toneColumn` | string | Colors a `badge` (`green`, `red`, `amber`, `blue`, `neutral`) or a `sparkline` terminal dot (`Moved`/`fail` → red) |
| `sparklineLabelsColumn` | string | Optional JSON array of X labels (e.g. `["20 Dec", "21 Dec", ...]`) displayed in the sparkline hover tooltip |

#### Sparkline Input Formats
A `type: sparkline` column accepts:
1. A JSON array of numbers/nulls (e.g. from SQLite `json_group_array(value)`): `"[2.61, 2.60, null, 2.62]"` (pair with `sparklineLabelsColumn` for dated hover tooltips)
2. A JSON array of `{ x, y }` objects: `'[{"x":"26 Dec","y":89.0},{"x":"27 Dec","y":95.2}]'`
3. Comma-separated values: `"2.61,2.60,,2.62"`

Missing (`null`) runs automatically render as isolated dots and display **`No run`** on hover.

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

## Publishing a Report from CI or an Agent (`gh` CLI)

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
