# Data Sources & SQL

Cubic Reports declare optional external GitHub files under `sources:` in YAML frontmatter, automatically load two built-in repository tables, and run named read-only SQLite queries inside a sandboxed Web Worker.

## Frontmatter `layout:` & `sources:`

Each key under `sources:` becomes a SQLite table name (`^[a-zA-Z_][a-zA-Z0-9_]*$`). Omit `sources:` when querying only the built-in `cubic_issues` and `cubic_pull_requests` tables.

```yaml
---
title: Nightly Eval Dashboard
layout: report                    # report (default, with "On this page" outline) | dashboard (wide canvas)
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
    limit: 60                     # max files for directory paths (default 60, max 200)
    columns:                      # prevents SQL errors on empty [] files or all-null columns
      - { name: run_date, type: TEXT }
      - { name: case_id, type: TEXT }
      - { name: result, type: TEXT }
      - { name: hours, type: REAL }
---
```

### Page Layouts

- **`layout: report` *(default)*** — Editorial reading width with an automatic sticky **"On this page"** outline whenever the document has 2+ `##` / `###` headings (hides automatically when the **Comments** sidebar opens).
- **`layout: dashboard`** — Full wide canvas without an outline, ideal for compact KPI strips paired with side-by-side (`width: half`) charts, grids, and interactive controls.

### Supported Source Shapes

- **Single `.json` file:** Array of objects (`[{...}, {...}]`), single object (`{...}`), or nested object using `pathKey: "data.rows"`.
- **Single `.jsonl` / `.ndjson` file:** One JSON object per line. Malformed lines are skipped with a notice instead of failing the report.
- **Single `.csv` file:** Standard RFC-4180 CSV with headers. Numeric and boolean cells are typed automatically while quoted strings and leading-zero IDs stay text.
- **Empty sources & optional `columns:`:** If a JSON/CSV file can be empty (`[]`) or a column is `null` across every row, declare `columns: [col_a, col_b]`, a list of `{ name, type }` objects, or a `{ col_a: text, hours: real }` map so SQLite always creates the full schema.
- **Directory of files (`path: runs/`):** Cubic lists the directory via GitHub's Contents API (subject to GitHub's **1,000-file directory listing cap**, where newer files in oversized folders may be omitted), sorts descending by filename (so ISO dates like `2026-12-30.json` come first), loads up to `limit` files (max 200), adds a `_source_file` column to each row, and caches immutable Git blobs by SHA in IndexedDB (50 MB LRU cap).
- **Nested JSON columns:** Nested objects/arrays inside a row are stored as JSON text so you can query them with SQLite's built-in JSON1 functions (`json_extract(metrics, '$.p95_ms')`, `json_each(...)`).
- **Execution & size limits:** Up to **12 sources per report**, **15 MB per file**, **40 MB aggregate** per report load, and ~**8 MB / 10,000 rows** per SQL query result (separate from the 50 MB local IndexedDB blob cache).
- **Freshness:** Pushing new files to GitHub does not automatically live-reload an already-open report tab. Reopen the report or click **Refresh report and re-fetch data sources** in the report toolbar to pull updated blob SHAs.

## Built-in Tables *(Zero Setup)*

Every Cubic Report automatically includes two live SQLite tables populated from your repository's local cache (initialized with full schemas even when empty):

### `cubic_issues`

| Column | Type | Description |
|---|---|---|
| `repo`, `number`, `title` | TEXT / INT | Repository, issue number, and title |
| `state`, `state_reason` | TEXT | `open` / `closed` and close reason (`completed`, `not_planned`, etc.) |
| `status` | TEXT | Native GitHub Issue Status (`Backlog`, `Todo`, `In progress`, `In review`, `Done`, `Not planned`); when a repo has no native status set, SQL rows fall back to `Open` or `Done` |
| `status_category` | TEXT | Normalized category derived from issue status/state (`backlog`, `unstarted`, `started`, `completed`, `canceled`) |
| `type`, `author`, `assignees`, `labels` | TEXT | Issue metadata (comma-separated for multi-value fields) |
| `milestone`, `comments` | INT | Milestone number and comment count |
| `created_at`, `updated_at`, `closed_at`, `url` | TEXT | ISO-8601 timestamps and GitHub URL |

### `cubic_pull_requests`

| Column | Type | Description |
|---|---|---|
| `repo`, `number`, `title`, `state` | TEXT / INT | `open`, `closed`, or `merged` |
| `draft`, `merged` | INT | `1` or `0` |
| `author`, `assignees`, `labels`, `head_ref`, `base_ref` | TEXT | Branch and author metadata |
| `additions`, `deletions`, `changed_files`, `comments` | INT | Diff stats (when PR details have been loaded) |
| `created_at`, `updated_at`, `merged_at`, `closed_at`, `url` | TEXT | ISO-8601 timestamps and GitHub URL |

## Named SQL Blocks

Define named, single-statement, read-only SQLite queries (`SELECT`, `WITH`, or `EXPLAIN`) using ```` ```sql <name> ````. The Web Worker enforces `PRAGMA query_only = ON`, blocks chained `;` statements, `PRAGMA`, `ATTACH`, and writes (`INSERT`, `UPDATE`, `DELETE`, `DROP`), caps results at **10,000 rows per query**, and runs a **10-second execution watchdog**.

Valid `sql` blocks stay hidden from the document flow so reports read like clean dashboards. Every KPI strip, chart, and table includes a subtle **`</>`** icon in its top-right corner so readers can expand and inspect the exact SQL query, row count, and runtime on demand:

<figure class="cubic-shot">
  <img src="/images/reports/sql-inspector.png" alt="Expanded inline SQL inspector drawer triggered from the </> icon" width="1645" height="1611" loading="lazy" decoding="async" />
  <figcaption>Clicking <code>&lt;/&gt;</code> on any visualization reveals its SQL query, row count, and execution time inline.</figcaption>
</figure>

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

## Standard SQLite Parameterization (`$param` & `json_each`)

In [Interactive Reports (v2)](/reports/interactive), reference any declared `state:` variable directly as `$name` in standard SQLite — zero custom macro preprocessors:

- **Nullable scalar:**
  ```sql
  WHERE ($model IS NULL OR model = $model)
  ```
- **Arrays (`string[]` / `number[]`) via `json_each`:**
  List variables bind as JSON text. Filter with SQLite's built-in `json_each`:
  ```sql
  WHERE json_array_length($compare_cases) = 0
     OR case_id IN (SELECT value FROM json_each($compare_cases))
  ```
- **Inclusive N-day window:**
  ```sql
  WHERE run_date >= DATE((SELECT MAX(run_date) FROM results), '-' || ($trend_days - 1) || ' days')
  ```
- **Date range scalar pair (`[from_date, to_date]`):**
  ```sql
  WHERE ($from_date IS NULL OR run_date >= $from_date)
    AND ($to_date IS NULL OR run_date <= $to_date)
  ```
- **Date range object (`date_range`):**
  ```sql
  WHERE json_extract($dates, '$.start') IS NULL
     OR run_date >= json_extract($dates, '$.start')
  ```
- **Small multiples (`match:`):** Instead of running N queries inside a `repeat` block, run one partitioned SQL query and slice rows per item in O(1) via `match: { case_id: row.case_id }` on nested `chart`, `table`, or `repeat` nodes.
- **Lazy overlay queries:** Queries referenced *only* inside an `overlay` automatically defer execution until that overlay's `bind:` variable becomes non-empty, then run in ~1–5 ms against the resident SQLite worker session.

## Reserved Keywords & Forbidden SQL Traps

::: warning Common SQLite mistakes to avoid
- **Reserved keywords:** CI and eval fields like `case`, `group`, `order`, `index`, `values`, and `commit` are SQLite keywords. Double-quote them (`SELECT "commit", "group", "case" FROM results`) or alias them in your data export.
- **Unsupported parameter styles:** Use `$var` only — `:param`, `@param`, and `?` placeholders are rejected.
- **Dotted params:** `$row.col` is forbidden; use `match:` on child blocks inside a `repeat` instead.
- **`ORDER BY $param`:** SQLite binds `$param` as a literal value, not a column name. Use a `CASE WHEN` expression instead.
- **Nullable `LIMIT $param`:** Wrap nullable limits with `COALESCE($lim, 100)`.
:::

## Next

- Wire reactive state and shareable URLs in [Interactive Reports (v2)](/reports/interactive).
- Bind queries to visualizations in [Components & Catalog](/reports/components).
- Validate queries locally against fixture JSON/CSV files in [CLI, Sync & Recipes](/reports/cli-and-recipes).
