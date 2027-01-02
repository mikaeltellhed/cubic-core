# Security & Privacy

Cubic is architected so you never have to trust a third-party database with your private GitHub repositories or issues.

## Direct Browser-to-GitHub Data Flow

<div class="cubic-flow" role="img" aria-label="Browser communicates directly with api.github.com for all repository data, while Cloudflare Worker only handles OAuth handshake and silent token refresh.">
  <div class="cubic-flow-node accent">
    <span class="cubic-flow-kicker">Client</span>
    <span class="cubic-flow-title">Browser + IndexedDB</span>
    <span class="cubic-flow-meta">React UI, local cache, outbox, and SQLite-WASM report worker.</span>
  </div>
  <div class="cubic-flow-arrow" aria-hidden="true"><span>⇄</span><span>100% data</span></div>
  <div class="cubic-flow-node">
    <span class="cubic-flow-kicker">Source of Truth</span>
    <span class="cubic-flow-title">api.github.com</span>
    <span class="cubic-flow-meta">Issues, PRs, comments, Projects v2, Discussions &amp; report data files.</span>
  </div>
  <div class="cubic-flow-arrow" aria-hidden="true"><span>⇄</span><span>Auth only</span></div>
  <div class="cubic-flow-node">
    <span class="cubic-flow-kicker">Minimal Broker</span>
    <span class="cubic-flow-title">Cloudflare Worker</span>
    <span class="cubic-flow-meta"><code>/api/auth/*</code> OAuth PKCE exchange &amp; encrypted refresh cookie.</span>
  </div>
</div>

- **Zero repository data on our servers:** Issue titles, bodies, comments, labels, milestones, PRs, Discussions, and Projects v2 data are fetched directly from `https://api.github.com` in your browser and cached only in your local IndexedDB.
- **Minimal auth broker (GitHub App OAuth):** The Cloudflare Worker (`worker/index.ts`) handles only the GitHub OAuth code exchange (using S256 PKCE + CSRF `state`) and expiry-based silent token refresh via an AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` cookie (`Path=/api/auth`, 30-day hard session cap). The encrypted cookie stores both the access and refresh tokens server-side in your browser's cookie jar; client JavaScript holds only the short-lived access token in memory and never persists it to `localStorage` or `IndexedDB`.
- **PAT & Device Flow storage:** When you connect using a Personal Access Token (or optional local Device Flow), that token is stored locally in your browser's IndexedDB `settings` table and sent only to `https://api.github.com`.
- **Private link previews:** Shareable URL previews (Open Graph tags for Slack/Discord) are generated purely from URL segments (e.g. `Issue #26 · owner/repo`) — the server never fetches private issue titles or descriptions.

## Least-Privilege Permissions

The hosted `cubic-issues` GitHub App requests these permissions on the repositories and organizations you select:

| Permission | Access | Why |
|---|---|---|
| **Issues** | Read &amp; write | Sync issues, comments, labels, milestones, reactions, and sub-issues |
| **Discussions** | Read &amp; write | List, render, create, edit, and comment on GitHub Discussions &amp; Cubic Reports |
| **Pull requests** | Read-only | Show linked PR badges and browse pull requests |
| **Organization &amp; Repository Projects** | Read &amp; write | Sync and update GitHub Projects v2 fields and items |
| **Issue Fields (Org &amp; User)** | Read &amp; write | Sync and update native Priority, Effort, Start/Target dates, and custom fields |
| **Metadata** | Read-only | Required by GitHub to list selected repositories |

Cubic does **not** request repository `Contents` (source code) or `Pull requests` write access. If a [Cubic Report](/reports/) reads private JSON/CSV data from a dedicated repository (such as `eval-results`), you can optionally attach a single-repo Fine-Grained PAT (`Contents: Read-only` on that data repo only) stored strictly in your browser's local IndexedDB and wiped automatically on sign-out.

## Logout & Account Isolation

Signing out (or switching GitHub accounts) immediately clears all cached workspace data and credentials in IndexedDB — including repositories, issues, PRs, comments, timeline, labels, milestones, issue types/fields, projects, Discussions, report blobs, report data tokens, cross-repo source grants, collaborators, pending outbox mutations, **saved views**, read state, **unsent drafts**, HTTP caches, rate budgets, and sync leases. Local UI preferences in `settings` are preserved with token and account fields reset, and logout is broadcast across all open tabs.

## Defense in Depth

- **Strict Content Security Policy** (`public/_headers`): Locks `script-src` to `'self' 'wasm-unsafe-eval'` (for self-hosted `sql.js` SQLite-WASM — never `'unsafe-eval'`), `worker-src 'self'`, `connect-src` to `'self'` and `https://api.github.com`, `frame-ancestors 'none'`, restricts external images to GitHub CDN hosts, and allows `fonts.googleapis.com` / `fonts.gstatic.com` for typography (`Inter` and `JetBrains Mono` loaded from `index.html`).
- **Sanitized Markdown & Report expressions:** All GitHub Markdown is sanitized with DOMPurify before rendering. [Interactive Reports](/reports/interactive) run zero `eval` or `new Function`, use post-sanitization DOM text-node interpolation on `markdown` display nodes, enforce explicit cross-repo consent for public/unknown host repos, and disallow YAML anchors/aliases.
- **Read-only SQLite sandbox:** Report queries run inside an isolated Web Worker with `PRAGMA query_only = ON`, single-statement enforcement, a 10-second watchdog, and a 10,000-row result cap.
- **Security reporting:** Found a vulnerability? See [SECURITY.md](https://github.com/mikaeltellhed/cubic-issues/blob/main/SECURITY.md) for private disclosure instructions.
