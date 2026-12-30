# Security & Privacy

Cubic is architected so you never have to trust a third-party database with your private GitHub repositories or issues.

## Direct Browser-to-GitHub Data Flow

```text
Browser (React + IndexedDB)  ◄── 100% of Issues, Comments, Projects ──►  api.github.com
        │
        └── Auth handshake & silent token refresh only ──► Cloudflare Worker (/api/auth/*)
```

- **Zero repository data on our servers:** Issue titles, bodies, comments, labels, milestones, and Projects v2 data are fetched directly from `https://api.github.com` in your browser and cached only in your local IndexedDB.
- **Minimal Auth Broker:** The Cloudflare Worker (`worker/index.ts`) handles only the GitHub OAuth code exchange (using S256 PKCE + CSRF `state`) and silent 8-hour token refresh via an AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` cookie scoped to `Path=/api/auth`.
- **In-memory OAuth access tokens:** Short-lived GitHub access tokens live strictly in JavaScript memory and are never persisted to `localStorage` or `IndexedDB`.
- **Private link previews:** Shareable URL previews (Open Graph tags for Slack/Discord) are generated purely from URL segments (e.g. `Issue #26 · owner/repo`)—the server never fetches private issue titles or descriptions.

## Least-Privilege Permissions

The hosted `cubic-issues` GitHub App requests only:

| Permission | Access | Why |
|---|---|---|
| **Issues** | Read & write | Sync issues, comments, labels, milestones, reactions, and sub-issues |
| **Pull requests** | Read-only | Show linked PR badges and browse pull requests |
| **Discussions** | Read-only *(optional)* | Read GitHub Discussions & Cubic Reports (Read & write optional for editing/commenting from Cubic) |
| **Organization Projects** | Read & write | Sync and update GitHub Projects v2 fields and items |
| **Metadata** | Read-only | Required by GitHub to list selected repositories |

Cubic does **not** request repository `Contents` (source code) or `Pull requests` write access. If a [Cubic Report](/reports) reads private JSON/CSV data from a dedicated repository (such as `eval-results`), you can optionally attach a single-repo Fine-Grained PAT (`Contents: Read-only` on that data repo only) stored strictly in your browser's local IndexedDB and wiped automatically on sign-out.

## Logout & Account Isolation

Signing out (or switching GitHub accounts) immediately wipes every IndexedDB table (`repos`, `issues`, `comments`, `labels`, `milestones`, `projects`, `projectItems`, `pullRequests`, `discussions`, `discussionComments`, `reportBlobs`, `reportDataTokens`, `mutations`, `httpCache`, `rateBudgets`, `syncLeases`) and broadcasts logout across all open tabs.

## Defense in Depth

- **Strict Content Security Policy** (`public/_headers`): Locks `script-src` to `'self' 'wasm-unsafe-eval'` (for self-hosted `sql.js` SQLite-WASM — never `'unsafe-eval'`), `worker-src 'self'`, `connect-src` to `'self'` and `https://api.github.com`, `frame-ancestors 'none'`, and restricts external images to GitHub CDN hosts.
- **Sanitized Markdown:** All GitHub Markdown is sanitized with DOMPurify before rendering.
- **Security reporting:** Found a vulnerability? See [SECURITY.md](https://github.com/mikaeltellhed/cubic-issues/blob/main/SECURITY.md) for private disclosure instructions.
