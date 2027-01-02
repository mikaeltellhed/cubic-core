# CLI, Sync & Recipes

Keep report Markdown files in `.cubic/reports/*.md` so changes are reviewed in pull requests, validated in CI and by coding agents, previewed live in the browser, and synced automatically to GitHub Discussions on merge.

## Recommended Authoring Loop

1. Inspect the live grammar: `pnpm report:check --schema` (or `--schema button`)
2. Write or edit your report Markdown (start from [`docs/examples/nightly-eval-explorer.md`](https://github.com/mikaeltellhed/cubic-issues/blob/main/docs/examples/nightly-eval-explorer.md))
3. Validate SQL, bindings, and inspect sample rows with `pnpm report:check --rows`
4. Simulate clicks & overlays headlessly with `pnpm report:check --click ... --render`
5. Visually verify Light & Dark mode with `pnpm report:preview`

## 1. Validate, Inspect Rows & Simulate Clicks (`pnpm report:check`)

`pnpm report:check` compiles your report with the exact browser compiler, loads local JSON/JSONL/CSV fixtures (or directories), executes every SQL query in real `sql.js`, cross-checks column names / enum values / icon names / state bindings, samples query rows, and simulates interactive clicks using real `applyStateActions`:

```bash
# Print the authoritative v2 schema (or inspect a single primitive)
pnpm report:check --schema
pnpm report:check --schema button

# Validate queries, state bindings, and inspect sample rows + column types/null counts
pnpm report:check docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json \
  --rows case_cards:3

# Simulate interactive clicks (including sparkline points via `id[index]`) and headless test-render
pnpm report:check docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json \
  --click eval_cases@007.compare \
  --click eval_cases@042.compare \
  --click eval_cases@007.trends \
  --render
# Sparkline points can also be targeted by 0-based index, e.g. --click eval_cases@007.duration_bars[1]

# Jump straight to a specific URL/filter state (add --json for CI / coding agents)
pnpm report:check docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json \
  --state selected_case=007 --state compare_cases=007 \
  --render --json
```

Exits with `0` when all queries, expressions, simulated clicks, and bindings pass, or `1` with actionable diagnostics and "did you mean" suggestions.

## 2. Live Visual Preview (`pnpm report:preview`)

Preview any local report Markdown file with local JSON/JSONL/CSV fixtures in your real browser — with live reload on file save, Light/Dark mode toggle, and a shareable `?r.*` URL bar:

```bash
pnpm report:preview docs/examples/nightly-eval-explorer.md \
  --data results=docs/examples/nightly-eval-results.json
# Opens at http://localhost:5175/__preview (use --port to override)
```

::: info Security
The preview data endpoint is strictly loopback-locked (`Host`, `Origin`, and `Sec-Fetch-Site` verified) and completely tree-shaken out of production builds.
:::

## 3. GitHub Action: Auto-Sync `.cubic/reports/*.md` → Discussions

Add `.github/workflows/sync-cubic-reports.yml` so every merged PR touching `.cubic/reports/*.md` automatically creates or updates its matching GitHub Discussion (no `Contents` permission needed on Cubic's GitHub App):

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
          CAT_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){discussionCategories(first:50){nodes{id slug}}}}' -f o="$OWNER" -f r="$NAME" | jq -r --arg slug "$CATEGORY_SLUG" '.data.repository.discussionCategories.nodes[] | select(.slug == $slug) | .id')
          if [ -z "$CAT_ID" ]; then
            echo "Error: Discussion category '$CATEGORY_SLUG' not found" >&2
            exit 1
          fi

          # Paginate Discussions strictly within the target category
          DISCUSSIONS=$(gh api graphql --paginate \
            -f query='query($o:String!,$r:String!,$cat:ID!,$endCursor:String){repository(owner:$o,name:$r){discussions(first:100,categoryId:$cat,after:$endCursor){nodes{id title} pageInfo{hasNextPage endCursor}}}}' \
            -f o="$OWNER" -f r="$NAME" -f cat="$CAT_ID" \
            | jq -s '[.[].data.repository.discussions.nodes[]]')

          for file in .cubic/reports/*.md; do
            TITLE=$(awk '/^title:/{sub(/^title:[[:space:]]*/, ""); gsub(/^["'\'']|["'\'']$/, ""); print; exit}' "$file")
            [ -z "$TITLE" ] && TITLE=$(basename "$file" .md)

            MATCH_COUNT=$(printf '%s' "$DISCUSSIONS" | jq --arg title "$TITLE" '[.[] | select(.title == $title)] | length')
            if [ "$MATCH_COUNT" -gt 1 ]; then
              echo "Error: Multiple Discussions match title '$TITLE' in category '$CATEGORY_SLUG'" >&2
              exit 1
            fi
            EXISTING_ID=$(printf '%s' "$DISCUSSIONS" | jq -r --arg title "$TITLE" '.[] | select(.title == $title) | .id')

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

## 4. Publish Manually from CI or an Agent (`gh` CLI)

Push nightly data updates to your data repo, and create the Discussion definition once:

```bash
# 1. Push nightly JSON/JSONL update to your eval-results repo
git add epd-e2e/history.jsonl
git commit -m "evals: nightly run 2026-12-30"
git push

# 2. (One-time) Create the Discussion report via GitHub GraphQL API
REPO_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){id}}' -f o=your-org -f r=your-app --jq '.data.repository.id')
CAT_ID=$(gh api graphql -f query='query($o:String!,$r:String!){repository(owner:$o,name:$r){discussionCategories(first:20){nodes{id slug}}}}' -f o=your-org -f r=your-app --jq '.data.repository.discussionCategories.nodes[] | select(.slug=="reports") | .id')

gh api graphql \
  -f query='mutation($repoId:ID!,$catId:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repoId,categoryId:$catId,title:$title,body:$body}){discussion{url}}}' \
  -f repoId="$REPO_ID" \
  -f catId="$CAT_ID" \
  -f title="EPD Evals — Nightly Scorecard" \
  -F body=@report.md
```

Once published, you rarely need to touch the Discussion again — whenever your script pushes new JSON/JSONL/CSV files, reopening the report (or clicking **Refresh report and re-fetch data sources** on an open tab) fetches the new Git blob SHA, hydrates SQLite in milliseconds, and renders the latest view.

---

## Recipe: Grouped Eval Scorecard (`history.jsonl` + `cases.json`)

Joins a `cases.json` catalog with a nightly `history.jsonl` log using SQLite's `json_group_array` to build the grouped scorecard shown on the [Reports Overview](/reports/):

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
  - { query: summary, value: cases, label: cases, format: integer }
  - { query: summary, value: steady, label: steady, format: integer }
  - { query: summary, value: moved, label: moved, format: integer }
  - { query: summary, value: no_baseline, label: without a baseline, format: integer }
```

```table
query: epd_cases
title: EPD evals
subtitle: Latest nightly run
rightLabel: GWP-total, A1–A3
groupBy: category
search: false
columns:
  - { key: case_name, label: Case, bold: true, tagColumn: tag, linkColumn: detail_url }
  - { key: last_8_nights, label: "Last 8 nights", type: sparkline, sparklineLabelsColumn: nights, toneColumn: status }
  - { key: latest_result, label: "Latest result", format: number, precision: 1, bold: true, subtextColumn: unit_note }
  - { key: against_prev_5, label: "Against previous 5", format: signed_percent }
  - { key: spread_last_5, label: "Spread, last 5", format: percent }
  - { key: status, label: Status, type: badge }
```
````

## Recipe: Outlier-Resistant Median vs. Previous N Nights

Comparing the latest run against an **average** of the previous 5 nights can trigger false "Moved" alarms after a single outlier night. This pure-SQLite window query computes the **median** of the previous 5 accepted runs per case:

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

## More Resources

- Runnable v2 flagship example: [`docs/examples/nightly-eval-explorer.md`](https://github.com/mikaeltellhed/cubic-issues/blob/main/docs/examples/nightly-eval-explorer.md) *(fixture: `docs/examples/nightly-eval-results.json`)*
- Compact coding-agent spec: [`/llms-reports.txt`](https://docs.cubicissues.dev/llms-reports.txt)
