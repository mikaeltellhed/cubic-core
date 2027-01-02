# Reports & Dashboards

Cubic Reports turn **GitHub Discussions** into live, browser-executed analytical dashboards — ideal for **nightly evals, harvester runs, scheduled agent summaries, and engineering metrics** — with zero backend servers, zero databases to operate, and zero source-code permissions on Cubic's GitHub App.

<figure class="cubic-shot">
  <img src="/images/reports/eval-scorecard.png" alt="Cubic grouped eval scorecard with minimal KPI strip and interactive sparkline hover tooltip" width="1645" height="1571" loading="eager" decoding="async" />
  <figcaption>A grouped eval scorecard with minimal summary strip, inline hover sparklines, subtext units, and semantic status badges — executed 100% in the browser.</figcaption>
</figure>

## Architecture

<div class="cubic-flow cols-2" role="img" aria-label="Nightly scripts push JSON or CSV files to a GitHub data repo. The browser fetches immutable blobs into a 50 MB LRU IndexedDB cache, runs SQL in a sql.js Web Worker against Markdown definitions from GitHub Discussions, and renders KPIs, Observable Plot SVGs, and interactive data grids.">
  <div class="cubic-flow-node">
    <span class="cubic-flow-kicker">1 · Data Source</span>
    <span class="cubic-flow-title">GitHub Data Repo</span>
    <span class="cubic-flow-meta">Nightly script or agent pushes <code>.json</code>, <code>.jsonl</code>, or <code>.csv</code> files (or a <code>runs/</code> folder).</span>
  </div>
  <div class="cubic-flow-node">
    <span class="cubic-flow-kicker">2 · Definition</span>
    <span class="cubic-flow-title">GitHub Discussion</span>
    <span class="cubic-flow-meta">YAML frontmatter, SQL queries &amp; declarative v1/v2 blocks (or synced from <code>.cubic/reports/</code>).</span>
  </div>
  <div class="cubic-flow-node accent">
    <span class="cubic-flow-kicker">3 · Local Engine</span>
    <span class="cubic-flow-title">sql.js Web Worker</span>
    <span class="cubic-flow-meta">SHA-addressed LRU cache (50 MB) executes read-only SQLite locally in your browser.</span>
  </div>
  <div class="cubic-flow-node accent">
    <span class="cubic-flow-kicker">4 · Rendered Output</span>
    <span class="cubic-flow-title">Interactive Report</span>
    <span class="cubic-flow-meta">KPI strips, Observable Plot SVGs, grouped grids, reactive controls &amp; overlays.</span>
  </div>
</div>

## How It Works

1. **Report definitions ("the code")** live in **GitHub Discussions** (for example, in a `Reports` or `Dashboards` category). Discussions read cleanly like documents — team comments tuck into a collapsible right-hand **Comments** sidebar (collapsed by default), and valid `sql` blocks sit behind a subtle **`</>`** icon on each visualization.
2. **Report data ("pushed every night")** lives as `.json`, `.jsonl`/`.ndjson`, or `.csv` files (or a directory of per-run files like `runs/2026-12-30.json`) in any GitHub repository (e.g. `your-org/eval-results`).
3. **Execution happens 100% in your browser:** Cubic loads immutable file blobs directly from `https://api.github.com` (SHA-addressed in IndexedDB with a 50 MB LRU cap), hydrates an in-memory **SQLite (`sql.js`)** database inside a Web Worker, runs your read-only SQL queries, and renders interactive KPI strips, **Observable Plot** SVG charts, grouped analytical data grids, and optional **v2 reactive controls & overlays**.

## Explore the Reports Guides

<div class="cubic-card-grid cols-2">
  <a class="cubic-card" href="/reports/data-and-sql">
    <span class="cubic-card-eyebrow">Foundations</span>
    <span class="cubic-card-title">Data Sources &amp; SQL</span>
    <span class="cubic-card-desc">Frontmatter <code>layout:</code> and <code>sources:</code>, built-in tables, standard SQLite <code>$param</code> &amp; <code>json_each</code> bindings, reserved keywords, and lazy queries.</span>
  </a>
  <a class="cubic-card" href="/reports/interactive">
    <span class="cubic-card-eyebrow">Reports v2</span>
    <span class="cubic-card-title">Interactive Reports (v2)</span>
    <span class="cubic-card-desc">Reactive <code>state:</code>, shareable <code>?r.*</code> URL params, <code>controls</code> / <code>repeat</code> / <code>overlay</code> / <code>view</code> fences, expressions, actions, and pitfalls.</span>
  </a>
  <a class="cubic-card" href="/reports/components">
    <span class="cubic-card-eyebrow">Visual Catalog</span>
    <span class="cubic-card-title">Components &amp; Catalog</span>
    <span class="cubic-card-desc">All 19 composable primitives, 6 Observable Plot chart types, KPI variants, grouped scorecards, 36 curated icons, and value formatters.</span>
  </a>
  <a class="cubic-card" href="/reports/cli-and-recipes">
    <span class="cubic-card-eyebrow">Tooling &amp; Recipes</span>
    <span class="cubic-card-title">CLI, Sync &amp; Recipes</span>
    <span class="cubic-card-desc">Validate with <code>report:check</code>, preview live with <code>report:preview</code>, auto-sync <code>.cubic/reports/</code> via GitHub Actions, and copy production SQL recipes.</span>
  </a>
</div>

::: tip Building reports with a coding agent?
Point your agent straight to [`/llms-reports.txt`](https://docs.cubicissues.dev/llms-reports.txt) for the compact v2 grammar, and use `pnpm report:check --schema` to inspect live prop definitions.
:::

## Permissions & Security Model

- **GitHub Discussions:** Cubic only needs **`Discussions: Read-only`** to list, render, and read comments on reports. Granting **`Discussions: Read & write`** optionally enables creating, editing (with live preview), and commenting on reports directly inside Cubic.
- **Private data repositories (least-privilege):** The hosted `cubic-issues` GitHub App intentionally does **not** request repository `Contents` access. When a report references a private data repository (e.g. `your-org/eval-results`), Cubic prompts you inline — or lets you auto-discover repos in **Settings → GitHub & Repos → Report Data Source Tokens** — using a **Fine-Grained Personal Access Token** scoped strictly to:
  - Repository access: **Only select repositories → `your-org/eval-results`** *(one token can cover multiple data repos)*
  - Repository permissions: **`Contents: Read-only`**
- **Cross-repository consent:** Same-organization reads (`your-org/app` → `your-org/eval-results`) are **automatically approved only when the report itself lives in a private repository of the same organization** (zero-click on self-hosted GitHub Apps with `Contents: Read-only`). Public or unknown host repositories and cross-organization reads always require explicit one-time pair consent before fetching files, regardless of saved data tokens — preventing untrusted Discussions from probing other repos.
- **Self-hosted teams:** If you [self-host Cubic](/self-hosting) with your own private organization GitHub App, you can optionally grant **`Contents: Read-only`** on selected data repositories — Cubic automatically picks up each signed-in user's OAuth session without requiring per-user PATs. You can also deploy with `DISABLE_PAT=true` (and `VITE_DISABLE_PAT=true`) to enforce [OAuth-only mode](/self-hosting#oauth-only-mode-disable-personal-access-tokens) and disable PATs across both login and report data sources.
- **Never embed tokens in Discussion Markdown.** Data tokens and cross-repo approvals are stored strictly in your browser's local IndexedDB, sent only to `https://api.github.com`, and wiped automatically when you sign out.
