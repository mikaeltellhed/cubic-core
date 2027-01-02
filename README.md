<p align="center">
  <a href="https://cubicissues.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="public/logo-light.svg" />
      <img src="public/logo-light.svg" alt="Cubic logo" width="84" height="84" />
    </picture>
  </a>
</p>

<h1 align="center">Cubic</h1>

<p align="center">
  Open-source, local-first <strong>command center for AI-driven development</strong> on GitHub —<br />
  uniting Issues, Pull Requests, Projects v2, and interactive SQLite Reports in one 0ms workspace.
</p>

<p align="center">
  <a href="https://cubicissues.dev"><strong>Try it live at cubicissues.dev →</strong></a>
  &nbsp;·&nbsp;
  <a href="https://docs.cubicissues.dev"><strong>Read the Docs →</strong></a>
  &nbsp;·&nbsp;
  <a href="https://docs.cubicissues.dev/reports"><strong>Interactive Reports →</strong></a>
</p>

<p align="center">
  <a href="https://cubicissues.dev"><img src="https://img.shields.io/badge/Live-cubicissues.dev-5e6ad2?style=flat-square" alt="Live at cubicissues.dev" /></a>
  <a href="https://docs.cubicissues.dev"><img src="https://img.shields.io/badge/Docs-docs.cubicissues.dev-5e6ad2?style=flat-square" alt="Docs at docs.cubicissues.dev" /></a>
  <a href="https://github.com/mikaeltellhed/cubic-issues/actions/workflows/ci.yml"><img src="https://github.com/mikaeltellhed/cubic-issues/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-5e6ad2?style=flat-square" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://cubicissues.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/cubic-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/cubic-light.png" />
      <img src="docs/screenshots/cubic-light.png" alt="Cubic interface showing cached GitHub Issues in Light and Dark themes" width="100%" />
    </picture>
  </a>
</p>

---

**Mission control for teams shipping with humans and AI coding agents.** Cubic caches your repositories, issues, pull requests, comments, sub-issues, milestones, labels, Discussions, and Projects v2 directly inside **IndexedDB** — so triaging work, watching coding agents move PRs through review, and inspecting nightly eval dashboards happen at 0ms speed, while every change syncs directly to `api.github.com` with zero server storage and zero proprietary label hacks.

## Architecture — Why It's Instant & Private

```mermaid
flowchart LR
  subgraph Browser["Your Browser (0ms Local-First)"]
    UI["React UI<br/>(Issues · PRs · Projects · Reports)"]
    IDB[("IndexedDB Cache<br/>(Issues · PRs · Discussions · Outbox · Blobs)")]
    SQL["sql.js Web Worker<br/>(Read-only SQLite-WASM for Reports)"]
    MEM["In-Memory OAuth Token<br/>(Never persisted to disk)"]
    SYNC["Smart Live Sync Engine<br/>(ETag 304 · 1-pt GraphQL · Offline Queue)"]
    UI <-->|"0ms reads & optimistic writes"| IDB
    UI <-->|"1–5ms reactive queries"| SQL
    IDB <--> SYNC
    IDB --> SQL
    MEM --> SYNC
  end

  subgraph CF["Cloudflare Worker (Auth Broker Only)"]
    AUTH["/api/auth/*<br/>(OAuth + PKCE + AES-256-GCM HttpOnly Cookie)"]
  end

  subgraph GH["GitHub"]
    API["api.github.com<br/>(REST Issues, PRs & Sub-issues · GraphQL Projects v2 & Discussions)"]
    OAUTH["github.com/login/oauth"]
  end

  MEM <-->|"Login & 8h silent refresh only"| AUTH
  AUTH <-->|"Code exchange & refresh"| OAUTH
  SYNC <-->|"100% of repository data goes direct"| API
```

- **Zero repository data on our servers:** 100% of GitHub API traffic flows directly between your browser and `https://api.github.com`.
- **Minimal Auth Broker only:** The Cloudflare Worker ([worker/index.ts](worker/index.ts)) handles only the GitHub OAuth handshake (S256 PKCE + CSRF `state`) and silent 8-hour token refresh via an AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` cookie (`Path=/api/auth`).
- **In-memory OAuth tokens & logout isolation:** Short-lived access tokens live strictly in JavaScript memory (never `localStorage` or `IndexedDB`). Signing out wipes all local IndexedDB tables and broadcasts logout across open tabs.
- **Least-privilege permissions:** The hosted `cubic-issues` GitHub App requests **Issues (Read & write)**, **Organization Projects (Read & write)**, **Metadata (Read-only)**, and optional **Pull requests (Read-only)** & **Discussions (Read-only)** — never repository `Contents` (source code).
- **Defense in depth:** Strict Content Security Policy ([public/_headers](public/_headers)) locking `script-src` to `'self' 'wasm-unsafe-eval'` (for self-hosted `sql.js` — never `'unsafe-eval'`), `worker-src 'self'`, `connect-src` to `'self'` + `https://api.github.com`, DOMPurify Markdown sanitization, and URL-only private link previews.

## Interactive Reports & Dashboards (v2)

Turn **GitHub Discussions** into live, browser-executed **SQLite (`sql.js`) + Observable Plot** dashboards — ideal for nightly evals, harvester runs, scheduled agent summaries, and engineering metrics — with zero backend servers and zero `eval`.

<p align="center">
  <a href="https://docs.cubicissues.dev/reports">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/public/images/reports/interactive-explorer-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="docs/public/images/reports/interactive-explorer-light.png" />
      <img src="docs/public/images/reports/interactive-explorer-light.png" alt="Cubic Interactive Reports v2 dashboard showing reactive filter controls, KPI strip, multi-case comparison chart, and repeater rows with progress bars and sparklines" width="100%" />
    </picture>
  </a>
</p>

- **Data sources & built-in tables:** Query `.json`, `.jsonl`/`.ndjson`, or `.csv` files (or directories like `runs/`) from any GitHub repo — cached by immutable Git blob SHA in IndexedDB (50 MB LRU) — alongside built-in `cubic_issues` and `cubic_pull_requests` tables.
- **Reactive state & shareable URLs (`?r.*`):** Declare typed frontmatter `state:` with `url: true | alias`, parameterize pure standard SQLite queries with `$var` & `json_each($list)`, and share filtered views or opened overlays via **Copy link**.
- **19 composable primitives:** Combine `controls` (`select`, `search`, `toggle`, `date_range`, `button` with 36 curated icons & hover-reveal), `repeat`, unified `<dialog>` `overlay` (`modal | drawer | popover`), `view`, frameless KPIs, 6 Observable Plot chart types, and grouped scorecards with inline hover sparklines.
- **Built-in CLI & visual preview for humans and agents:**
  - `pnpm report:check --schema` — machine-readable v2 grammar
  - `pnpm report:check <file.md> --data ... --rows ... --click ... --render` — validate SQL, inspect rows, and simulate clicks headlessly
  - `pnpm report:preview <file.md> --data ...` — live-reloading local browser preview with Light/Dark toggle

See the runnable flagship example at [docs/examples/nightly-eval-explorer.md](docs/examples/nightly-eval-explorer.md) and the full guide at **[docs.cubicissues.dev/reports](https://docs.cubicissues.dev/reports)** (compact agent spec: [docs.cubicissues.dev/llms-reports.txt](https://docs.cubicissues.dev/llms-reports.txt)).

## Core Features

### Native GitHub Issues & Planning (Zero Label Hacks)
- **Native Issue Statuses:** Reads and writes GitHub's native `.status` field (`Backlog`, `Todo`, `In progress`, `In review`, `Done`, `Not planned`) — staying in sync with GitHub PR automations and Projects v2 "Sync with issue status" without inventing synthetic `status:*` labels.
- **Native Issue Types & Issue Fields:** Syncs org Issue Types (`Bug`, `Feature`, `Task`, custom types) and Issue Fields (`Priority`, `Effort`, `Start date`, `Target date`, custom fields) via the `2026-03-10` REST API.
- **Native Sub-issues:** Nested parent/child trees with curved connectors, dimmed context parents across groups, circular progress pills (`done/total`), 0ms inline child creation/linking, and parent breadcrumbs.
- **GitHub Projects v2 & Milestones:** Direct GraphQL sync for user, org, and repo Projects v2 (`Overview`, `Activity`, `Issues` tabs, drag-and-drop Project Status boards, Scope vs. Completed breakdowns) alongside full Milestones CRUD.
- **Native Pull Requests Workspace:** Open / Merged / Closed tabs, author/assignee/reviewer/label/draft filters, linked PR badges on issues & boards, and full PR detail views (`/:owner/:repo/pull/:number`).

### Local-First UX & Smart Adaptive Live Sync
- **0ms Workspace UX:** Virtualized lists, drag-and-drop Kanban boards, split-pane Inbox, saved Custom Views, customizable sidebar sections (`···` hover popout), bulk multi-select (`X`), GFM Markdown with interactive task checklists & `#123` chips, Comments CRUD, Emoji Reactions, Lock/Unlock, Light/Dark/System themes, and installable PWA.
- **Smart 0-Cost Live Sync:** Conditional `ETag` (`304 Not Modified` = 0 REST quota) probes, 1-point GraphQL heartbeats across up to 50 background repos, adaptive cadence (`Burst` / `Active` / `Idle` / `Slow` / `Sleeping` / `Hidden` / `Offline` — dropping to 0 req/hr after 60m untouched), single-leader multi-tab locking (`navigator.locks` + `BroadcastChannel`), 25% quota reserve headroom, and transactional field-level rebase.

### Keyboard-First Workflow
- `⌘K` / `Ctrl+K` — Command palette & fuzzy search · `C` — Create issue (drafts persisted in IndexedDB)
- `J` / `K` or `↑` / `↓` — Move focus · `Enter` — Open · `X` — Select for bulk actions
- `F` — Add filter · `/` — Focus search · `V` — Toggle List / Board · `T` / `P` — Edit Type / Priority · `?` — All shortcuts
- `G` then `I` / `M` / `A` / `R` / `D` / `P` / `O` / `L` / `S` — Jump to Inbox, My Issues, All Issues, Pull Requests, Reports, Projects, Milestones, Labels, or Settings

## Built for Humans & AI Coding Agents

Because Cubic maps 1:1 onto native GitHub data structures, teammates on GitHub.com and AI coding agents using the `gh` CLI stay aligned with zero lock-in:

- **Core workflow & `AGENTS.md` snippet:** [docs.cubicissues.dev/workflow-conventions](https://docs.cubicissues.dev/workflow-conventions)
- **Machine-readable agent specs:** [docs.cubicissues.dev/llms.txt](https://docs.cubicissues.dev/llms.txt) · [docs.cubicissues.dev/llms-reports.txt](https://docs.cubicissues.dev/llms-reports.txt)

## Run Locally

```bash
pnpm install
pnpm dev
```

During local development, Cubic requires **zero secrets** and supports:

1. **Fine-Grained Personal Access Token (PAT)** — stored locally in your browser and sent directly to `api.github.com`
2. **Public Repositories (Read-Only)** — enter any public `owner/repo` without signing in
3. **Optional GitHub OAuth Device Flow** — set `VITE_GITHUB_CLIENT_ID` to a dev GitHub App with Device Flow enabled

## Self-Hosting at `cubic.yourdomain.com` (Cloudflare Workers)

Cubic ships with [wrangler.jsonc](wrangler.jsonc), [worker/index.ts](worker/index.ts), and strict CSP headers in [public/_headers](public/_headers) — zero account IDs or secrets committed to Git:

1. **Create a GitHub App** with Homepage `https://cubic.yourdomain.com`, Callback `https://cubic.yourdomain.com/api/auth/callback`, and **User-to-server token expiration** enabled. Grant **Issues (Read & write)**, **Metadata (Read-only)**, **Organization Projects (Read & write)**, and optionally **Pull requests (Read-only)**, **Discussions (Read-only / Read & write)**, **Issue fields (Read & write)**, and **Contents (Read-only)** on private report data repos for zero-click team report sharing.
2. **Deploy pinned to a release tag** (no need to track `main`):
   - **Cloudflare Dashboard (fork + `release` branch):** point a `release` branch at any tag (e.g. `v0.4.0`), set build command `pnpm build`, deploy command `npx wrangler deploy --var GITHUB_CLIENT_ID:$GITHUB_CLIENT_ID`, and add `GITHUB_CLIENT_ID` + `VITE_GITHUB_APP_SLUG` as build variables. Upgrade later via `git merge --ff-only v0.5.0 && git push`.
   - **Or direct CLI deploy:** `git clone --depth 1 --branch v0.4.0 https://github.com/mikaeltellhed/cubic-issues.git && cd cubic-issues && pnpm install && VITE_GITHUB_APP_SLUG=<slug> pnpm build && npx wrangler deploy --var GITHUB_CLIENT_ID:<client-id>`.
3. **Add runtime secrets** in **Worker → Settings → Variables and Secrets** (`GITHUB_CLIENT_SECRET` and `SESSION_SECRET` from `openssl rand -base64 32`).
4. **Attach `cubic.yourdomain.com`** under **Worker → Settings → Domains & Routes → + Add → Custom Domain**.

Full step-by-step guide (including GitHub Actions tag deploys and docs hosting): **[docs.cubicissues.dev/self-hosting](https://docs.cubicissues.dev/self-hosting)**.

## Scripts

- `pnpm dev` — Start local development server
- `pnpm build` — Type-check and build production bundle
- `pnpm test` — Run unit, sync engine, reports, and Worker security tests
- `pnpm report:check` — Validate Cubic Reports (`--schema`, `--rows`, `--click`, `--state`, `--render`, `--json`)
- `pnpm report:preview` — Live-reloading local visual preview for Cubic Reports (`http://localhost:5175/__preview`)
- `pnpm docs:dev` — Start VitePress documentation dev server
- `pnpm docs:build` — Build static documentation site (`docs/.vitepress/dist`)

## Documentation

| Topic | Link |
|---|---|
| Getting Started | [docs.cubicissues.dev/getting-started](https://docs.cubicissues.dev/getting-started) |
| Native GitHub Model & Agents | [docs.cubicissues.dev/workflow-conventions](https://docs.cubicissues.dev/workflow-conventions) |
| Projects, Milestones & PRs | [docs.cubicissues.dev/organization](https://docs.cubicissues.dev/organization) |
| Reports & Interactive Dashboards (v2) | [docs.cubicissues.dev/reports](https://docs.cubicissues.dev/reports) |
| Live Sync & Rate Limits | [docs.cubicissues.dev/live-sync](https://docs.cubicissues.dev/live-sync) |
| Security & Privacy | [docs.cubicissues.dev/security-and-privacy](https://docs.cubicissues.dev/security-and-privacy) |
| Self-Hosting on Cloudflare Workers | [docs.cubicissues.dev/self-hosting](https://docs.cubicissues.dev/self-hosting) |
| Keyboard Shortcuts | [docs.cubicissues.dev/keyboard-shortcuts](https://docs.cubicissues.dev/keyboard-shortcuts) |

## Contributing, Changelog & Security

- Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
- Release history lives in [CHANGELOG.md](CHANGELOG.md).
- Found a security issue? Please report it privately per [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Cubic Contributors
