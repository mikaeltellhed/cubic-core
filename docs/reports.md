# Reports & Dashboards

Cubic Reports turn **GitHub Discussions** into live, browser-executed analytical dashboards — ideal for **nightly evals, harvester runs, scheduled agent summaries, and engineering metrics** — with zero backend servers, zero databases to operate, and zero source-code permissions on Cubic's GitHub App.

```text
Nightly script / agent  ──pushes JSON/CSV──▶  eval-results repo (GitHub)
                                                      │
                                      Browser fetches via GitHub API
                                      (cached forever by Git blob SHA)
                                                      ▼
GitHub Discussion       ──Markdown + SQL──▶  sql.js (SQLite-WASM Worker)
  (Reports category)                                  │
                                                      ▼
                                      KPI cards · Observable Plot SVGs · Tables
```

---

## How It Works

1. **Report definitions ("the code")** live in **GitHub Discussions** (for example, in a `Reports` or `Dashboards` category). Because they are standard GitHub Discussions, they support team comments, replies, pinning, and direct URLs (`/:owner/:repo/reports/:number`).
2. **Report data ("pushed every night")** lives as `.json`, `.jsonl`/`.ndjson`, or `.csv` files (or a directory of per-run files like `runs/2026-12-30.json`) in any GitHub repository (e.g., `your-org/eval-results`).
3. **Execution happens 100% in your browser:** Cubic loads immutable file blobs directly from `https://api.github.com` (cached permanently in IndexedDB by Git blob SHA), hydrates an in-memory **SQLite (`sql.js`)** database inside a Web Worker, runs your read-only SQL queries, and renders interactive KPI cards, **Observable Plot** SVG charts, and searchable tables.

---

## Permissions & Security Model

- **GitHub Discussions:** Cubic only needs **`Discussions: Read-only`** to list, render, and read comments on reports. Granting **`Discussions: Read & write`** optionally enables creating, editing, and commenting on reports directly inside Cubic (otherwise Cubic shows clean "Edit on GitHub" / "Comment on GitHub" links).
- **Private data repositories (least-privilege):** The hosted `cubic-issues` GitHub App intentionally does **not** request repository `Contents` access. When a report references a private data repository (e.g. `your-org/eval-results`), Cubic prompts you inline to connect a **single-repo Fine-Grained Personal Access Token** scoped strictly to:
  - Repository access: **Only select repositories → `your-org/eval-results`**
  - Repository permissions: **`Contents: Read-only`**
- **Never embed tokens in Discussion Markdown.** Your data token is saved strictly in your browser's local IndexedDB (manageable under **Settings → GitHub → Report Data Source Tokens**), sent only to `https://api.github.com`, and wiped automatically when you sign out.

---

## Complete Specification (Human & Coding Agent Reference)

Coding agents can publish or update a Cubic Report by creating/editing a GitHub Discussion containing YAML frontmatter and declarative fenced blocks.

### 1. Frontmatter `sources:`

Declare one or more GitHub data sources in YAML frontmatter at the top of the Discussion body. Each key becomes a SQLite table name (`^[a-zA-Z_][a-zA-Z0-9_]*$`).

```yaml
---
title: Nightly Eval Dashboard
sources:
  runs:
    repo: your-org/eval-results   # owner/repo (defaults to the Discussion's repo if omitted)
    path: runs/                   # single file OR directory path (trailing slash optional)
    ref: main                     # optional branch, tag, or commit SHA
    format: json                  # optional: json | jsonl | ndjson | csv (auto-inferred)
    pathKey: results              # optional dot-path into a JSON object (e.g. "data.cases")
    limit: 60                     # max files when path is a directory (default 60, max 200)
  latest_cases:
    repo: your-org/eval-results
    path: latest/cases.jsonl
---
```

**Supported source shapes:**
- **Single `.json` file:** Array of objects (`[{...}, {...}]`), single object (`{...}`), or nested object using `pathKey: "data.rows"`.
- **Single `.jsonl` / `.ndjson` file:** One JSON object per line.
- **Single `.csv` file:** Standard RFC-4180 CSV with headers; numeric and boolean cells are automatically typed.
- **Directory of files (`path: runs/`):** Cubic lists the directory, sorts files descending by filename (so ISO dates like `2026-12-30.json` come first), loads up to `limit` files, appends a `_source_file` column to each row, and caches every immutable Git blob SHA locally in IndexedDB.
- **Nested JSON columns:** Nested objects/arrays inside a row are stored as JSON text so you can query them with SQLite's built-in JSON1 functions (`json_extract(metrics, '$.p95_ms')`, `json_each(...)`).

---

### 2. Built-in Tables (Zero Setup)

Even without a `sources:` block, every Cubic Report automatically has two live SQLite tables populated from your repository's local cache:

#### `cubic_issues`
| Column | Type | Description |
|---|---|---|
| `repo`, `number`, `title` | TEXT / INT | Repository, issue number, title |
| `state`, `state_reason` | TEXT | `open` / `closed`, reason |
| `status`, `status_category` | TEXT | Native GitHub Issue Status (`Backlog`, `Todo`, `In progress`, `In review`, `Done`) |
| `type`, `author`, `assignees`, `labels`, `milestone` | TEXT | Issue metadata (comma-separated for multi-value fields) |
| `comments` | INT | Comment count |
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

Define named, read-only SQLite queries (`SELECT`, `WITH`, `EXPLAIN`, `PRAGMA`). Write statements (`INSERT`, `UPDATE`, `DELETE`, `DROP`) are blocked.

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

In the rendered report, valid `sql` blocks are hidden from the document flow so the page reads cleanly. Every KPI strip, chart, and table shows a subtle **`</>`** icon in its top-right corner so readers can expand and inspect the exact SQL query, row count, and runtime on demand. (If a query has a syntax error, it surfaces inline immediately.)

---

### 4. KPI Cards & Minimal Summary Strips (` ```kpi `)

Display one or more metrics reading row 0 of a named query. Supports both `cards` (default bordered grid) and `minimal` (borderless editorial summary row like `8 cases · 6 steady · 1 moved`).

````markdown
```kpi
variant: minimal           # optional: cards (default) | minimal
items:
  - query: latest
    value: pass_rate
    label: Pass Rate
    format: percent        # number | integer | percent | signed_percent | signed_number | currency | duration_s | bytes
    delta: pass_delta      # optional delta column name
    deltaFormat: percent   # optional (defaults to format)
    deltaLabel: vs prev    # optional suffix
    invertDelta: false     # true = negative delta is green (e.g. latency or errors)
    sparklineQuery: trend  # optional series query for inline sparkline
    sparklineY: pass_rate
  - query: latest
    value: avg_latency_s
    label: Avg Latency
    format: duration_s
    invertDelta: true
```
````

> **Percent formatting note:** Ratios in `[-1.5, 1.5]` (e.g. `0.942`) are automatically formatted as `94.2%`; numbers already scaled to 0–100 (e.g. `94.2`) are also formatted as `94.2%`.

---

### 5. Charts (` ```chart `)

Renders responsive, light/dark-themed **Observable Plot** SVG charts with interactive hover tooltips.

````markdown
```chart
query: trend
type: line              # line | area | bar | bar_horizontal | scatter | stacked_bar
x: run_date             # ISO dates (YYYY-MM-DD...) automatically render on a time axis
y: pass_rate
series: model           # optional categorical column for multi-series lines / legend
title: Nightly Pass Rate Trend
subtitle: Last 60 nightly runs
xLabel: Date
yLabel: Pass Rate
yFormat: percent        # number | integer | percent | currency | duration_s | bytes
yDomain: [0, 1]         # optional explicit [min, max] Y bounds
height: 260             # optional pixel height (140–720)
grid: true
```
````

---

### 6. Interactive Tables & Grouped Eval Data Grids (` ```table `)

Renders a sortable, searchable, paginated table — or a grouped analytical scorecard with **inline sparklines**, **subtext units**, **tag pills**, **signed deltas**, and **semantic status badges**:

````markdown
```table
query: epd_evals
title: EPD evals
subtitle: Night of 27 December 2026
rightLabel: GWP-total, A1–A3
groupBy: category               # renders full-width section headers for each group
search: false
columns:
  - key: case_name
    label: Case
    bold: true
    tagColumn: tag              # optional subtle pill beside title (e.g. "Sample")
  - key: history_series         # JSON array "[2.61, 2.60, null, 2.62]", or [{"x":"26 Dec","y":2.61}]
    label: Last 8 nights
    type: sparkline             # interactive hover tooltip + crosshair (null gaps show isolated dots)
    sparklineLabelsColumn: nights  # optional JSON array of labels for hover tooltip (e.g. ["20 Dec", ...])
    toneColumn: status          # colors terminal dot red on "Moved"/"fail", accent otherwise
  - key: latest_value
    label: Latest result
    format: number
    precision: 1
    bold: true
    subtextColumn: unit_note    # muted second line directly under the number (e.g. "kg CO₂ eq per kg")
  - key: delta_pct
    label: Against previous 5
    format: signed_percent      # renders "+0.0%", "+7.6%", "−0.5%"
  - key: spread_pct
    label: Spread, last 5
    format: percent
  - key: status
    label: Status
    type: badge                 # auto-colors Steady/pass (green), Moved/fail (red), accepted runs/warn (amber)
    toneColumn: status_tone     # optional explicit override: green | red | amber | blue | neutral
```
````

> **Sparkline tip:** In SQLite, you can build a sparkline column directly from a JSONL history table using `json_group_array(value)`! Missing runs (`null`) automatically render as isolated dots so sparse series stay visually honest.

---

## Complete Example: Nightly Evals Dashboard

````markdown
---
title: Nightly Agent Eval Dashboard
sources:
  runs:
    repo: your-org/eval-results
    path: runs/
    format: json
    limit: 60
---

Automated nightly benchmark results pushed from CI to `your-org/eval-results`.

```sql trend
SELECT
  run_date,
  pass_rate,
  total_cases,
  failed_cases,
  avg_latency_s,
  cost_usd
FROM runs
ORDER BY run_date ASC
```

```sql latest
SELECT
  pass_rate,
  pass_rate - LAG(pass_rate) OVER (ORDER BY run_date) AS pass_delta,
  failed_cases,
  avg_latency_s,
  cost_usd
FROM runs
ORDER BY run_date DESC
LIMIT 1
```

```kpi
- query: latest
  value: pass_rate
  label: Pass Rate
  format: percent
  delta: pass_delta
  deltaFormat: percent
  sparklineQuery: trend
  sparklineY: pass_rate
- query: latest
  value: failed_cases
  label: Failed Cases
  format: integer
  invertDelta: true
- query: latest
  value: avg_latency_s
  label: Avg Latency
  format: duration_s
  invertDelta: true
- query: latest
  value: cost_usd
  label: Run Cost
  format: currency
  invertDelta: true
```

```chart
query: trend
type: area
x: run_date
y: pass_rate
yFormat: percent
yDomain: [0, 1]
title: Nightly Pass Rate
```

```table
query: trend
title: All Nightly Runs
sortBy: run_date
sortDir: desc
columns:
  - key: run_date
    label: Date
  - key: pass_rate
    label: Pass Rate
    format: percent
  - key: total_cases
    label: Cases
    format: integer
  - key: failed_cases
    label: Failed
    format: integer
  - key: avg_latency_s
    label: Latency
    format: duration_s
  - key: cost_usd
    label: Cost
    format: currency
```
````

---

## Publishing a Report from CI or an Agent (`gh` CLI)

Push your nightly JSON file to your data repo (`runs/2026-12-30.json`), and publish or update the Discussion definition once (or whenever the dashboard layout changes):

```bash
# 1. Push nightly JSON result to your eval-results repo
git add runs/2026-12-30.json
git commit -m "evals: nightly run 2026-12-30"
git push

# 2. (One-time) Create the Discussion report via GitHub GraphQL API using gh CLI
REPO_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){id}}' -f o=your-org -f r=your-app --jq '.data.repository.id')
CAT_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){discussionCategories(first:20){nodes{id slug}}}}' -f o=your-org -f r=your-app --jq '.data.repository.discussionCategories.nodes[] | select(.slug=="reports") | .id')

gh api graphql \
  -f query='mutation($repoId:ID!,$catId:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repoId,categoryId:$catId,title:$title,body:$body}){discussion{url}}}' \
  -f repoId="$REPO_ID" \
  -f catId="$CAT_ID" \
  -f title="Nightly Agent Eval Dashboard" \
  -F body=@report.md
```

Once published, you rarely need to touch the Discussion again — every night when your script pushes a new JSON file to `runs/`, Cubic fetches the new Git blob SHA, updates the SQLite tables in milliseconds, and renders the latest charts.
