# Changelog

All notable changes to **Cubic** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-29

### Added
- **100% Native GitHub Issues Model (Zero Label Hacks)**:
  - **Native GitHub Issue Statuses**: Reads and writes GitHub's native `.status` field (`Backlog`, `Todo`, `In progress`, `In review`, `Done`, `Not planned`) with graceful fallback to `state` / `state_reason` on repos where Issue Statuses aren't enabled yet.
  - **Native GitHub Issue Types**: Syncs organization Issue Types (`Bug`, `Feature`, `Task`, custom types) with pill badges, grouping, filtering, and instant editing.
  - **Native GitHub Issue Fields**: Syncs organization & account Issue Fields (`Priority`, `Effort`, `Start date`, `Target date`, and custom text/number/date/single-select fields) via the `2026-03-10` GitHub REST API.
  - **Linked Pull Requests**: 1-point batch GraphQL sync (`closedByPullRequestsReferences`) with zero-permission REST timeline fallback, showing Draft, Open, Merged, and Closed PR pills on issue rows, board cards, and the Issue Detail sidebar.
  - **Native GitHub Sub-issues**: Full local-first support for GitHub's REST Sub-issues API (`sub_issues_summary`, `parent_issue_url`, listing, creating, attaching, and detaching sub-issues) with nested tree connectors, dimmed context parent rows, progress pills, clickable parent breadcrumbs, and 0ms parent progress recalculation.
- **GitHub Projects v2 & Milestones Detail Views**:
  - Direct browser-to-`api.github.com/graphql` sync for user, organization, and repository-linked Projects v2.
  - Organization / Workspace Switcher with automatic GitHub Organization discovery via `/user/installations`.
  - Dedicated `Overview`, `Activity`, and `Issues` tabs for both Projects and Milestones, grouped by Project Status (with all status columns visible for drag-and-drop) or native Issue Status, collapsible `Properties` & `Progress` breakdown (`Scope` vs `Completed` by Assignees and Labels), compact single-line Project sidebar rows with hover action menus, and safe confirmation dialogs for closing/deleting milestones and projects.
- **Smart Adaptive Polling & Live Sync**: Near-realtime updates from GitHub without exhausting API limits — stable-URL `ETag` (`If-None-Match`) probes with `cache: 'no-store'` (`304 Not Modified` = 0 primary quota), multi-page ascending catch-up when >50 issues change, 1-point GraphQL heartbeat across up to 50 background repos, adaptive cadence (`Burst`, `Active`, `Idle`, `Slow`, `Sleeping`, `Hidden`, `Offline`), single-leader cross-tab coordination (`navigator.locks` + `BroadcastChannel`), unified Request Governor with separate REST (`core`) and GraphQL budgets + 25% reserve headroom + secondary rate-limit backoff, transactional actor-fenced field-level rebase, quiet `Live` / `Paused` status cues, scroll-preserving `↓ N new updates` comment highlights, and separate REST & GraphQL quota monitoring under **Settings → Sync & Performance**.
- **URL Routing, Shareable Deep Links & Link Previews**: Clean History API URLs (`/:owner/:repo/issues/:number`, `/projects/:owner/:number`, `/:owner/:repo/milestones/:number`, `/inbox`, `/my-issues`, `/milestones`, `/labels`, `/settings`) with cold-link hydration, privacy-preserving URL-only Open Graph previews, and one-click Copy Cubic / Copy GitHub issue link actions.
- **Searchable Add Repository Popout & Streamlined Settings**: Instant searchable repository switcher from the sidebar `+` button and consolidated footer navigation.
- **Documentation Site (`docs.cubicissues.dev`)**: VitePress documentation covering Getting Started, Native GitHub Model & Coding Agents (`/llms.txt`), Smart Live Sync, Organization, Keyboard Shortcuts, Security & Privacy, and Cloudflare Workers Self-Hosting (`cubic.yourdomain.com` + release tag pinning).

## [0.1.0] - 2026-12-26

### Added
- **Local-First GitHub Issues Engine**: IndexedDB persistence (`Dexie`) with instant local reads, optimistic mutations, rapid-edit coalescing, temp-to-canonical `#number` remapping, hover/focus prefetching, offline queueing, and 0-cost `ETag` (`304 Not Modified`) polling.
- **Full GitHub Issues UI**: Multi-repository workspaces, grouped List view, drag-and-drop Kanban Board view, split-pane Inbox, Issue Detail with GFM Markdown & interactive task checkboxes, Comments CRUD, Emoji Reactions, Timeline events, Lock/Unlock with reasons, Labels & Milestones management, Command Palette (`⌘K`), Custom Views, Bulk Actions, and keyboard navigation chords.
- **Light, Dark, and System Themes**: Defaults to Light mode with an adaptive 3-tone isometric cube-C-checkmark logo and installable PWA manifest (`manifest.webmanifest`).
- **Cloudflare Workers Auth Broker**: 1-click GitHub OAuth with S256 PKCE, CSRF `state` verification, AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` refresh cookies, in-memory short-lived access tokens, silent refresh, and zero GitHub Issues data passing through the server.
- **Security Hardening**: Strict Content Security Policy (`public/_headers`), HTML escaping & DOM sanitization on untrusted Markdown, account-bound outbox mutations, full local cache wipe + cross-tab sync on logout, and automated regression tests (`worker/index.test.ts`, `src/services/security.test.ts`, `src/services/syncEngine.test.ts`).
- **Open-Source Community Setup**: MIT License, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, Issue & PR templates, Dependabot, and GitHub Actions CI.

[Unreleased]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/mikaeltellhed/cubic-issues/releases/tag/v0.1.0
