# Cubic

[![License: MIT](https://img.shields.io/badge/License-MIT-5e6ad2.svg)](LICENSE)

**Live app:** [**cubicissues.dev**](https://cubicissues.dev)

An open-source, local-first, high-speed issue tracker built as a native frontend on top of **GitHub Issues**.

Cubic preloads and caches your repositories, issues, comments, labels, milestones, and timeline events inside **IndexedDB**—so opening issues, searching across repos, filtering, toggling Markdown checkboxes, and dragging cards on a Kanban board happen instantaneously, while a persistent background outbox syncs every change directly to GitHub behind the scenes.

## Hosted Instance (`cubicissues.dev`) — Login, Privacy & Security

You can use Cubic immediately at **[https://cubicissues.dev](https://cubicissues.dev)** without installing anything. Because Cubic is open source and connects to your GitHub account, here is exactly how login and data flow work:

- **Your issues never touch our servers:** 100% of GitHub Issues API requests (issues, comments, labels, milestones, edits) go **directly from your browser to `https://api.github.com`**. All local caching lives solely in your browser's IndexedDB.
- **Minimal Auth Broker only:** The tiny Cloudflare Worker at `cubicissues.dev` ([worker/index.ts](worker/index.ts)) handles **only** the GitHub OAuth sign-in handshake and token refresh—never repository data.
- **Encrypted `HttpOnly` refresh cookie + in-memory token:** After you click **Continue with GitHub**, the Worker stores your OAuth session inside an AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` cookie (`Path=/api/auth`) and provides a short-lived access token to the browser **in JavaScript memory only** (never written to `localStorage` or `IndexedDB`).
- **Least-privilege GitHub App permissions:** The `cubic-issues` GitHub App only requests **Issues (Read & write)** and **Metadata (Read-only)** on the specific repositories you choose, and you can revoke access at any time from your GitHub account settings.
- **Defense in depth:** Served with a strict Content Security Policy ([public/_headers](public/_headers)) locking scripts to `'self'` and network connections to `'self'` + `https://api.github.com`, plus HTML sanitization on all rendered GitHub Markdown.
- **Alternative sign-in modes:** Prefer not to use OAuth? You can also open any public `owner/repo` read-only without signing in, or use your own fine-grained Personal Access Token (stored locally in your browser).

## Features

- **Instant Local-First Architecture (IndexedDB)**: Zero-spinner navigation, hover/focus pre-warming of issue comments & timeline events, and instant full-text search across all connected repositories.
- **Transparent Background Sync**: Every edit commits locally first and syncs directly to `api.github.com` asynchronously with rapid-edit coalescing, temporary-to-canonical `#number` remapping, exponential backoff, and offline queueing.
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

## Run Locally

```bash
pnpm install
pnpm dev
```

During local development (`pnpm dev`), Cubic requires **zero secrets** and automatically falls back to:

1. **GitHub OAuth Device Flow** (8-character code on `github.com/login/device`, proxied locally by Vite)
2. **Fine-Grained Personal Access Token (PAT)** (stored locally in your browser)
3. **Public Repositories (Read-Only)** (load any public `owner/repo` without signing in)

## Self-Hosting on Cloudflare Workers (Zero Secrets in Git)

Cubic ships with a unified [wrangler.jsonc](wrangler.jsonc), [worker/index.ts](worker/index.ts), and strict CSP headers in [public/_headers](public/_headers). No account IDs or secrets are committed to Git:

1. Create a GitHub App with **Issues (Read & write)** and **Metadata (Read-only)** permissions and add `https://<your-domain>/api/auth/callback` as its Redirect URI.
2. Connect your fork in **Cloudflare Dashboard → Workers & Pages → Create → Import a repository** (build command: `pnpm build`, deploy command: `npx wrangler deploy`).
3. Add two encrypted runtime secrets in **Worker → Settings → Variables and Secrets** (never commit these to Git):
   - `GITHUB_CLIENT_SECRET` — from your GitHub App **Credentials → Client secrets**
   - `SESSION_SECRET` — random 32-byte key (`openssl rand -base64 32`)
4. Attach your custom domain under **Worker → Settings → Domains & Routes**.

## Scripts

- `pnpm dev` — Start local development server
- `pnpm build` — Type-check and build production bundle
- `pnpm test` — Run unit, sync engine, and Worker security tests

## License

MIT © Cubic Contributors
