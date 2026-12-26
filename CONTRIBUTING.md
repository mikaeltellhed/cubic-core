# Contributing to Cubic

Thank you for your interest in contributing to **Cubic**! Cubic is MIT-licensed open-source software built as a fast, local-first frontend on top of GitHub Issues (hosted live at [cubicissues.dev](https://cubicissues.dev)).

## Local Development

Requires **Node.js 22+** and **pnpm** (pinned via `packageManager` in `package.json`).

```bash
pnpm install
pnpm dev
```

Open `http://localhost:5173`. You can connect any public `owner/repo` read-only immediately, or use a fine-grained GitHub Personal Access Token (`Issues: Read & write`, `Metadata: Read-only`) to test write/sync flows against a test repository.

## Running Checks

Before opening a pull request, make sure all checks pass:

```bash
pnpm build
pnpm test
```

## Architecture & Guidelines

- **Local-first by default:** Write optimistic updates to IndexedDB (`src/db/database.ts`) and enqueue background API calls in `src/services/syncEngine.ts`.
- **Direct browser → GitHub API:** Issue/comment/repo traffic must go directly to `https://api.github.com`—never proxy repository data through `worker/index.ts`.
- **Security first:**
  - Never commit secrets, tokens, or Cloudflare account IDs.
  - Keep OAuth access tokens in JS memory only (`src/services/authSession.ts`), never persisted to disk.
  - Keep raw HTML escaped in untrusted GitHub Markdown (`src/utils/markdown.ts`, `src/utils/sanitize.ts`).
- **Clean UX:** Keep the UI fast, uncluttered, and keyboard-accessible; keep technical cache/sync controls tucked inside **Settings → Sync & Performance**.
- **Tests:** Add unit/regression tests in `src/services/syncEngine.test.ts`, `src/services/security.test.ts`, or `worker/index.test.ts` for behavior or security changes.

## Code of Conduct

Please review and follow our [Code of Conduct](CODE_OF_CONDUCT.md) in all interactions.
