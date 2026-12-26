# Changelog

All notable changes to **Cubic** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Smart Adaptive Polling & Live Sync**: Near-realtime updates from GitHub without exhausting API limits — stable-URL `ETag` (`If-None-Match`) probes with `cache: 'no-store'` (`304 Not Modified` = 0 primary quota), multi-page ascending catch-up when >50 issues change, 1-point GraphQL heartbeat across up to 50 background repos, 5-state adaptive cadence (`Burst`, `Active`, `Idle`, `Hidden`, `Offline`) with a 2-minute/5-minute burst cap, single-leader cross-tab coordination (`navigator.locks` + `BroadcastChannel`), unified Request Governor with separate REST (`core`) and GraphQL budgets + 25% reserve headroom + CORS-safe secondary rate-limit backoff, transactional actor-fenced field-level rebase, quiet `Live` / `Paused` status cues, scroll-preserving `↓ N new updates` comment highlights, non-blocking remote draft notifications, and separate REST & GraphQL quota monitoring under **Settings → Sync & Performance**.
- **URL Routing & Shareable Deep Links**: Clean History API URLs (`/issues/:owner/:repo/:number`, `/projects/:owner/:number`, `/inbox`, `/my-issues`, `/milestones`, `/labels`, `/settings`) with cold-link hydration and copyable Cubic links.
- **Searchable Add Repository Popout & Streamlined Settings**: Instant searchable repository switcher from the sidebar `+` button and consolidated footer navigation.
- **Native GitHub Sub-issues**: Full local-first support for GitHub's REST Sub-issues API (`sub_issues_summary`, `parent_issue_url`, listing, creating, attaching, and detaching sub-issues) with temp-to-canonical ID remapping and instant 0ms parent progress recalculation.
- **Nested Issue Tree & Detail Sub-issues**: Curved `└` sub-issue branch connectors in Issue List and Project Detail, softly dimmed context parent rows across status groups, interactive `◐ done/total` progress pills, `Show sub-issues` display toggle, clickable parent breadcrumbs, and a collapsible Sub-issues section in Issue Detail with inline creation and existing-issue linking.
- **GitHub Projects v2 (Direct GraphQL)**: Direct browser-to-`api.github.com/graphql` client with strict origin validation and graceful scope/permission guidance, Dexie v2 `projects` and `projectItems` caching (fully wiped on sign-out and account switch), and `actorId`-bound optimistic project mutations.
- **Organization / Workspace Switcher**: Top-left workspace switcher with automatic GitHub Organization discovery via `/user/installations` (zero extra permissions required), scoping repositories, issues, inbox, milestones, labels, and GitHub Projects v2 to the active organization or across all workspaces, plus an inline owner filter pill in Projects.
- **Projects UI**: Sidebar `Projects` navigation (`G` then `P`), Projects table view (`Name`, `Status`, `Target date`, `Issues`, `Progress` ring + `%`, `+ New project`), Project Detail view (`Overview` & `Issues` tabs, grouping & drag-and-drop by Project Status, nested sub-issues, collapsible `Properties` & `Progress` panel with `Scope`/`Completed` breakdown by `Assignees` and `Labels`), clickable project pills on issue rows, and Project assignment in Issue Detail and Create Issue modal.

## [0.1.0] - 2026-12-26

### Added
- **Local-First GitHub Issues Engine**: IndexedDB persistence (`Dexie`) with instant local reads, optimistic mutations, rapid-edit coalescing, temp-to-canonical `#number` remapping, hover/focus prefetching, offline queueing, and 0-cost `ETag` (`304 Not Modified`) polling.
- **Full GitHub Issues UI**: Multi-repository workspaces, grouped List view, drag-and-drop Kanban Board view, split-pane Inbox, Issue Detail with GFM Markdown & interactive task checkboxes, Comments CRUD, Emoji Reactions, Timeline events, Lock/Unlock with reasons, Labels & Milestones management, Command Palette (`⌘K`), Custom Views, Bulk Actions, and keyboard navigation chords.
- **Light, Dark, and System Themes**: Defaults to Light mode with an adaptive 3-tone isometric cube-C-checkmark logo and installable PWA manifest (`manifest.webmanifest`).
- **Cloudflare Workers Auth Broker**: 1-click GitHub OAuth with S256 PKCE, CSRF `state` verification, AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` refresh cookies, in-memory short-lived access tokens, silent refresh, and zero GitHub Issues data passing through the server.
- **Security Hardening**: Strict Content Security Policy (`public/_headers`), HTML escaping & DOM sanitization on untrusted Markdown, account-bound outbox mutations, full local cache wipe + cross-tab sync on logout, and automated regression tests (`worker/index.test.ts`, `src/services/security.test.ts`, `src/services/syncEngine.test.ts`).
- **Open-Source Community Setup**: MIT License, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, Issue & PR templates, Dependabot, and GitHub Actions CI.

[0.1.0]: https://github.com/mikaeltellhed/cubic-issues/releases/tag/v0.1.0
