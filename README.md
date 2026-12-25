# Cubic

[![License: MIT](https://img.shields.io/badge/License-MIT-5e6ad2.svg)](LICENSE)

An open-source, local-first, high-speed issue tracker built as a native frontend on top of **GitHub Issues**.

Cubic preloads and caches your repositories, issues, comments, labels, milestones, and timeline events inside **IndexedDB**—so opening issues, searching across repos, filtering, toggling Markdown checkboxes, and dragging cards on a Kanban board happen instantaneously, while a persistent background outbox syncs every change to GitHub behind the scenes.

## Features

- **Instant Local-First Architecture (IndexedDB)**: Zero-spinner navigation, hover/focus pre-warming of issue comments & timeline events, and instant full-text search across all connected repositories.
- **Transparent Background Sync**: Every edit commits locally first and syncs to `api.github.com` asynchronously with rapid-edit coalescing, temporary-to-canonical `#number` remapping, exponential backoff, and offline queueing.
- **0-Cost Conditional Polling**: Tracks per-repository `ETag` (`If-None-Match`) headers and `since` timestamps so `304 Not Modified` checks consume zero GitHub API rate limit.
- **Complete GitHub Issues Parity**:
  - Open, Closed (`completed`), and Closed (`not_planned`) states + workflow status mapping (`Triage`, `Backlog`, `Todo`, `In Progress`, `In Review`, `Done`, `Canceled`)
  - Multi-repository workspaces & unified views
  - List view with collapsible groups & Drag-and-Drop Kanban Board view
  - Segmented filter bar & pinned Custom Views
  - Multi-select bulk actions (`X` key or checkboxes)
  - GitHub-Flavored Markdown with interactive `- [ ]` task list checkboxes, tables, `#123` cross-reference navigation, and XSS-safe rendering
  - Full Comments CRUD (create, edit, delete, quote reply) & Emoji Reactions (`+1`, `-1`, `laugh`, `hooray`, `confused`, `heart`, `rocket`, `eyes`)
  - Chronological timeline events (`labeled`, `assigned`, `milestoned`, `closed`, `reopened`, `locked`, `cross-referenced`)
  - Conversation Lock / Unlock with GitHub lock reasons (`resolved`, `off-topic`, `too heated`, `spam`)
  - Labels & Milestones management (create, edit, close/reopen, delete, progress bars, due dates)
  - Split-pane Inbox with unread tracking
  - Light, Dark, and System themes
- **Keyboard-First Workflow**:
  - `⌘K` / `Ctrl+K` — Command palette & fuzzy search
  - `C` — Create new issue (with IndexedDB draft persistence)
  - `J` / `K` or `↑` / `↓` — Move selection · `Enter` — Open issue · `X` — Select for bulk actions
  - `V` — Switch List / Board layout · `/` — Focus filter · `?` — Keyboard shortcuts
  - `G` then `I` / `M` / `A` / `P` / `L` / `S` — Quick navigation chords

## Quick Start

```bash
pnpm install
pnpm dev
```

Cubic boots immediately with an interactive demo workspace. Open **Settings → GitHub & Repos** (`G S`) to connect your real GitHub repositories via:

1. **Sign in with GitHub (Device Flow — no `client_secret` needed)**:
   - Create a free GitHub App at `https://github.com/settings/apps/new` with **Enable Device Flow** checked and repository permissions **Issues (Read & write)** + **Metadata (Read-only)**.
   - Paste its public `Client ID` in **Settings → GitHub & Repos** (or set `VITE_GITHUB_CLIENT_ID` in `.env` — see `.env.example`).
   - During `pnpm dev`, Vite proxies `/api/github-device/*` automatically. For hosted static deployments (Cloudflare Pages / Vercel), deploy the included zero-secret CORS worker in `proxy/cloudflare-worker.ts` and set `VITE_GITHUB_DEVICE_PROXY_URL`.
2. **Fine-Grained Personal Access Token (PAT)**:
   - Stored exclusively in your browser's IndexedDB and sent directly to `api.github.com`.
3. **Public Repositories (Read-Only)**:
   - Load any public `owner/repo` immediately without signing in.

## Scripts

- `pnpm dev` — Start local development server
- `pnpm build` — Type-check and build production bundle
- `pnpm test` — Run unit & sync engine tests

## License

MIT © Cubic Contributors
