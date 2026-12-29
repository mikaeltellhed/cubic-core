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
  Open-source, local-first, high-speed issue tracker built directly on top of <strong>GitHub Issues</strong>.
</p>

<p align="center">
  <a href="https://cubicissues.dev"><strong>Try it live at cubicissues.dev →</strong></a>
  &nbsp;·&nbsp;
  <a href="https://docs.cubicissues.dev"><strong>Read the Docs →</strong></a>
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

Cubic preloads and caches your repositories, issues, comments, labels, milestones, and timeline events inside **IndexedDB**—so opening issues, searching across repos, filtering, toggling Markdown checkboxes, and dragging cards on a Kanban board happen instantaneously, while a persistent background outbox syncs every change directly to GitHub behind the scenes.

## Architecture — Why It's Instant & Private

```mermaid
flowchart LR
  subgraph Browser["Your Browser (0ms Local-First)"]
    UI["React UI<br/>(List · Board · Inbox · Detail)"]
    IDB[("IndexedDB Cache<br/>(Issues · Comments · Labels · Outbox)")]
    MEM["In-Memory OAuth Token<br/>(Never persisted to disk)"]
    SYNC["Background Sync Engine<br/>(Coalescing · ETag 304 · Offline Queue)"]
    UI <-->|"0ms reads & optimistic writes"| IDB
    IDB <--> SYNC
    MEM --> SYNC
  end

  subgraph CF["Cloudflare Worker (Auth Broker Only)"]
    AUTH["/api/auth/*<br/>(OAuth + PKCE + AES-256-GCM HttpOnly Cookie)"]
  end

  subgraph GH["GitHub"]
    API["api.github.com<br/>(REST Issues & Sub-issues · GraphQL Projects v2)"]
    OAUTH["github.com/login/oauth"]
  end

  MEM <-->|"Login & 8h silent refresh only"| AUTH
  AUTH <-->|"Code exchange & refresh"| OAUTH
  SYNC <-->|"100% of issue data goes direct"| API
```

- **Zero repository data on our servers:** 100% of GitHub Issues API traffic flows directly between your browser and `https://api.github.com`.
- **Tiny Auth Broker only:** The Cloudflare Worker ([worker/index.ts](worker/index.ts)) handles only the GitHub OAuth handshake (with S256 PKCE + CSRF `state`) and silent token refresh via an AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` cookie (`Path=/api/auth`).
- **In-memory OAuth tokens & logout isolation:** The short-lived access token lives strictly in JavaScript memory (never written to `localStorage` or `IndexedDB`). Signing out wipes all locally cached private repo data and syncs logout across tabs.
- **Least-privilege GitHub App permissions:** `cubic-issues` requests only **Issues (Read & write)**, **Organization Projects (Read & write)**, and **Metadata (Read-only)** on the repositories you explicitly choose, revocable anytime in GitHub settings.
- **Defense in depth:** Served with a strict Content Security Policy ([public/_headers](public/_headers)) locking scripts to `'self'`, images to GitHub hosts, and connections to `'self'` + `https://api.github.com`, plus HTML escaping and sanitization on all rendered GitHub Markdown.

## Features

- **Instant Local-First Architecture (IndexedDB)**: Zero-spinner navigation, hover/focus pre-warming of issue comments & timeline events, and instant full-text search across all connected repositories.
- **Transparent Background Sync**: Every edit commits locally first and syncs directly to `api.github.com` asynchronously with rapid-edit coalescing, temporary-to-canonical `#number` remapping, exponential backoff, and offline queueing.
- **Smart Adaptive Live Sync (0-Cost ETag Polling)**: Keeps issues, comments, sub-issues, and GitHub Projects v2 updating in near-realtime as teammates or coding agents interact with GitHub — without burning your 5,000 req/hr quota. Uses stable-URL `ETag` (`If-None-Match`) probes with `cache: 'no-store'` (`304 Not Modified` = 0 primary quota), automatic multi-page ascending catch-up when >50 issues change, a 1-point GraphQL heartbeat across up to 50 background repos, 5-state adaptive cadence (`Burst` / `Active` / `Idle` / `Hidden` / `Offline`), single-leader cross-tab coordination (`navigator.locks` + `BroadcastChannel`), separate REST & GraphQL quota budgets with 25% reserve headroom + secondary rate-limit backoff, and transactional field-level rebase so live updates never clobber local drafts or pending edits.
- **Complete Native GitHub Issues Parity (Zero Label Hacks)**:
  - **Native GitHub Issue Statuses**: Full `Backlog`, `Todo`, `In progress`, `In review`, `Done`, and `Not planned` directly on GitHub's native issue `status` field (in sync with GitHub PR automations and Projects v2 "Sync with issue status") — zero invented `status:*` / `priority:*` label conventions, every repository label displayed as-is
  - **Native GitHub Issue Types**: Syncs organization Issue Types (`Bug`, `Feature`, `Task`, custom types) with pill badges, grouping, filtering, and instant editing
  - **Native GitHub Issue Fields**: Syncs organization & account Issue Fields (`Priority`, `Effort`, `Start date`, `Target date`, custom text/number/date/single-select fields) directly via the `2026-03-10` GitHub REST API
  - Multi-repository workspaces & unified views
  - **Native GitHub Sub-issues**: Nested parent/child issue trees with curved connectors, dimmed context parents across status groups, interactive circular progress pills (`◐ done/total`), collapsible Sub-issues section with 0ms inline creation and existing-issue linking, clickable parent breadcrumbs, and instant live progress recomputation
  - **GitHub Projects v2**: Direct browser-to-GitHub GraphQL sync for user, org, and repo-linked Projects v2 — dedicated Projects table, Project Detail (`Overview` & `Issues` tabs) grouped by Project Status with drag-and-drop status updates, nested sub-issues, collapsible `Properties` & `Progress` breakdown (`Scope` vs `Completed` by Assignees & Labels), project pills on issue rows, and project assignment in Issue Detail & Create Issue modal
  - List view with collapsible groups & Drag-and-Drop Kanban Board view
  - Segmented filter bar & pinned Custom Views
  - Multi-select bulk actions (`X` key or checkboxes)
  - GitHub-Flavored Markdown with interactive `- [ ]` task list checkboxes, tables, `#123` cross-reference navigation, and XSS-safe rendering
  - Full Comments CRUD (create, edit, delete, quote reply) & Emoji Reactions (`+1`, `-1`, `laugh`, `hooray`, `confused`, `heart`, `rocket`, `eyes`)
  - Chronological timeline events (`labeled`, `assigned`, `milestoned`, `closed`, `reopened`, `locked`, `cross-referenced`)
  - Conversation Lock / Unlock with GitHub lock reasons (`resolved`, `off-topic`, `too heated`, `spam`)
  - Labels & Milestones management (create, edit, close/reopen, delete, progress bars, due dates)
  - Split-pane Inbox with unread tracking
  - Light, Dark, and System themes + installable PWA (`manifest.webmanifest`)
- **Keyboard-First Workflow**:
  - `⌘K` / `Ctrl+K` — Command palette & fuzzy search
  - `C` — Create new issue (with IndexedDB draft persistence)
  - `J` / `K` or `↑` / `↓` — Move selection · `Enter` — Open issue · `X` — Select for bulk actions
  - `V` — Switch List / Board layout · `/` — Focus filter · `?` — Keyboard shortcuts
  - `G` then `I` / `M` / `A` / `P` / `O` / `L` / `S` — Quick navigation chords (Inbox, My Issues, All Issues, Projects, Milestones, Labels, Settings)

## 100% Native GitHub Model & Coding Agents

Because Cubic stores zero issue data on its own servers, it maps directly onto **native GitHub primitives** — **native Issue Statuses** (`Backlog`, `Todo`, `In progress`, `In review`, `Done`, `Not planned`), **native Issue Types**, **native Issue Fields** (Priority, Effort, Dates), **native Sub-issues**, and **GitHub Projects v2** `Status` columns — without inventing or hiding any custom labels.

Teammates on GitHub.com and AI coding agents using `gh` stay 100% in sync with zero lock-in — see [docs.cubicissues.dev/workflow-conventions](https://docs.cubicissues.dev/workflow-conventions) (or [docs/workflow-conventions.md](docs/workflow-conventions.md)) for the full API reference, `gh` CLI commands, and a ready-to-paste `AGENTS.md` / `CLAUDE.md` snippet (also published at `https://cubicissues.dev/llms.txt`).

## Run Locally

```bash
pnpm install
pnpm dev
```

During local development (`pnpm dev`), Cubic requires **zero secrets** and supports:

1. **Fine-Grained Personal Access Token (PAT)** — stored locally in your browser and sent directly to `api.github.com`
2. **Public Repositories (Read-Only)** — load any public `owner/repo` immediately without signing in
3. **Optional GitHub OAuth Device Flow** — set `VITE_GITHUB_CLIENT_ID` to your own development GitHub App with Device Flow enabled

## Self-Hosting at `cubic.yourdomain.com` (Cloudflare Workers)

Cubic ships with a unified [wrangler.jsonc](wrangler.jsonc), [worker/index.ts](worker/index.ts), and strict CSP headers in [public/_headers](public/_headers). No account IDs or secrets are committed to Git:

1. **Create a GitHub App** with Homepage `https://cubic.yourdomain.com` and Callback URL `https://cubic.yourdomain.com/api/auth/callback`, keep **User-to-server token expiration** enabled, and grant **Issues (Read & write)**, **Metadata (Read-only)**, **Organization Projects (Read & write)**, and optionally **Pull requests (Read-only)** & **Issue fields (Read & write)**.
2. **Deploy pinned to a release tag** (no need to track `main`!):
   - **Cloudflare Dashboard (fork + `release` branch):** point a `release` branch in your fork at any release tag (e.g. `v0.2.0`), set **Build command** `pnpm build`, **Deploy command** `npx wrangler deploy --var GITHUB_CLIENT_ID:$GITHUB_CLIENT_ID`, and add `GITHUB_CLIENT_ID` + `VITE_GITHUB_APP_SLUG` as build variables. Upgrade later via `git merge --ff-only v0.3.0 && git push`.
   - **Or direct CLI deploy (no fork):** `git clone --depth 1 --branch v0.2.0 https://github.com/mikaeltellhed/cubic-issues.git`, `pnpm install && pnpm build`, `npx wrangler deploy --var GITHUB_CLIENT_ID:<your-client-id>`.
3. **Add runtime secrets** in **Worker → Settings → Variables and Secrets** (`GITHUB_CLIENT_SECRET` and `SESSION_SECRET` from `openssl rand -base64 32`).
4. **Attach `cubic.yourdomain.com`** under **Worker → Settings → Domains & Routes → + Add → Custom Domain** (Cloudflare handles DNS + TLS automatically).

See the full step-by-step guide (including a GitHub Actions tag-deploy workflow) at **[docs.cubicissues.dev/self-hosting](https://docs.cubicissues.dev/self-hosting)**.

## Scripts

- `pnpm dev` — Start local development server
- `pnpm build` — Type-check and build production bundle
- `pnpm docs:dev` — Start VitePress documentation dev server
- `pnpm docs:build` — Build static documentation site (`docs/.vitepress/dist`)
- `pnpm test` — Run unit, sync engine, and Worker security tests

## Contributing, Changelog & Security

- Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
- Release history lives in [CHANGELOG.md](CHANGELOG.md).
- Found a security issue? Please report it privately per [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Cubic Contributors
