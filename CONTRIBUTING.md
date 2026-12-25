# Contributing to Cubic

Thank you for your interest in contributing to **Cubic**! Cubic is MIT-licensed open-source software built as a fast, local-first frontend on top of GitHub Issues.

## Local Development

```bash
pnpm install
pnpm dev
```

Open `http://localhost:5173`. Cubic ships with a local demo workspace so you can develop and test UI or sync changes without touching live GitHub repositories.

## Running Checks

```bash
pnpm build
pnpm test
```

## Guidelines

- Keep all GitHub mutations **local-first**: write optimistically to IndexedDB (`src/db/database.ts`) and enqueue background API calls in `src/services/syncEngine.ts`.
- Keep the UI fast, uncluttered, and keyboard-accessible.
- Keep technical cache/sync controls tucked inside **Settings → Sync & Performance** so the day-to-day workflow stays transparent.
- Add unit tests in `src/services/syncEngine.test.ts` for sync engine, mapping, or Markdown logic changes.
