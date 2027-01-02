# Changelog

All notable changes to **Cubic** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.1] - 2027-01-02

### Added
- **Interactive Reports Compact Bars, Per-Point Sparklines, Dynamic Text Tone & Row Expansion**:
  - Extended `sparkline` with `type: line | bar` (default `30px` height and `12px` `maxBarWidth`, optional `slots`, right-aligned so latest runs line up across rows, zero axes/legends/titles), `fromJson` object arrays or `query` + `match:` (`valueField`, `labelField`, `toneField`), per-point/bar semantic tones (preserved on `null` runs), dialog-aware hover/focus tooltips, roving-tabindex keyboard navigation, and `onClick` (testable headlessly via `pnpm report:check --click <id>[<idx>]`).
  - Allowed dynamic template expressions on `text.tone` (e.g. `tone: "{{row.tone}}"`) while keeping strict validation on static literals.
  - Added inline `expand:` support on `repeat` rows with a built-in leading chevron toggle, click-row-to-expand, lazy panel mounting, and keyboard/ARIA support.
- **OAuth-Only Self-Hosting Mode (`DISABLE_PAT`)**:
  - Added `DISABLE_PAT=true` (Worker) and `VITE_DISABLE_PAT=true` (frontend) configuration to enforce OAuth-only sign-in and disable Personal Access Token login & data-token entry for private organization deployments.
  - Expanded self-hosting documentation with private organization GitHub App setup, permission-intersection notes, and OAuth-only deployment steps.
- **Restructured Multi-Page Reports Documentation**:
  - Split the monolithic Reports guide into a clean multi-page section (`/reports/`, `/reports/data-and-sql`, `/reports/interactive`, `/reports/components`, `/reports/cli-and-recipes`) with polished VitePress theming, updated `README.md`, and synchronized `/llms.txt` & `/llms-reports.txt`.

### Changed
- **Bar Chart Axis Ordering**: Categorical `bar`, `stacked_bar`, and `bar_horizontal` charts now preserve SQL query row order by default (so chronological labels like `12-31` stay before `01-02`) instead of sorting labels alphabetically. Existing reports relying on implicit alphabetical sorting or `ORDER BY ... DESC` should add an explicit `ORDER BY` in the desired display order.

### Fixed
- Added a Light-mode `--warning: #d97706` token for WCAG non-text contrast on warning bars, dots, and progress bars, and replaced mutable render-time repeater expansion budgets with an immutable per-level cap.

## [0.4.0] - 2027-01-02

### Added
- **Cubic Interactive Reports (v2) — Expressive, Shareable Data Apps on GitHub Discussions**:
  - **Reactive Page State & Shareable URL Params (`?r.*`)**: Declare typed page variables (`string`, `string?`, `number`, `number?`, `boolean`, `boolean?`, `string[]`, `number[]`, `date_range`) with `url: true | <alias>` so filters, comparisons, and open overlays serialize cleanly into shareable URLs (preserving leading zeros and explicit cleared defaults) and work with browser Back/Forward and **Copy link**.
  - **Pure Standard SQLite Parameterization & Resident Worker Session**: Native `$param` bindings, `json_each($list)` array filtering, O(1) memoized `match:` row partitioning for small multiples, lazy overlay query execution, and an isolated resident SQLite worker session (1–5ms interactive re-queries with LRU caching, single-flight coalescing, and workspace-epoch isolation).
  - **19 Composable Name-as-Key Primitives**: `controls` (`select` dropdown/segmented/multi-select, `search`, `toggle`, `date_range`, `button`), `repeat` (`list` / `grid` repeaters with `rowKey`, `as:` aliases, `fromJson`, pagination, and nested expansion budgets), `view`, and display nodes (`text`, `markdown` with post-sanitization text-node interpolation, `badge`, `progress`, inline `sparkline`, interactive `chart` & `table` clicks, query/literal/mixed `kpi`).
  - **Unified Overlays (`modal` | `drawer` | `popover`)**: Single `overlay` primitive bound to page state using native `<dialog>` top-layer stacking, lighter flicker-free dimming, Escape/shortcut coordination, `when:` guards, and graceful modal fallback on deep-linked popovers.
  - **Icon Buttons, Dialog-Aware Tooltips & Hover-Reveal Row Controls**: 36 curated kebab-case Lucide icons on `button` (`icon`, `iconOnly`, `tooltip`) with compile-time validation & synonym suggestions, instant tooltips rendered in the active `<dialog>` top layer, and `reveal: hover` row controls that stay visible on focus, touch, or when active.
  - **Coding-Agent-First CLI, Local Visual Preview & Compact Reference**:
    - `pnpm report:check --schema [nodeKind]` — machine-readable grammar with prop types, allowed enums, defaults, curated icons, and examples.
    - `pnpm report:check <file.md> --data ... [--rows q[:N]] [--click target] [--state k=v] [--render] [--json]` — strict shared compiler, sample row inspection, and real `applyStateActions` click simulation.
    - `pnpm report:preview <file.md> --data ...` — live-reloading local visual preview at `http://localhost:5175/__preview` with Light/Dark toggle and `?r.*` URL bar (loopback-locked, tree-shaken out of production).
    - Compact coding-agent spec at `/llms-reports.txt` alongside runnable flagship example `docs/examples/nightly-eval-explorer.md`.
  - **100% Backwards-Compatible**: Existing v0.3.0 reports continue rendering through the exact legacy block path with zero changes required.
- **Customizable Sidebar Sections & PR Author/Assignee Clarity**:
  - Hover `···` popouts on Workspace and Repository sections plus **Settings → General** toggles to show or hide sidebar items (e.g. Milestones, Pull Requests, Reports).
  - Clear PR author display with overlapping assignee avatars aligned consistently across lists and details.

### Fixed
- **Sync-Driven Focus Steals & Draft Races**: Eliminated background sync resets and focus steals in `CreateIssueModal`, `FilterBar`, `PullRequestFilterBar`, `AddRepoPopover`, `IssueDetailView`, `PullRequestDetailView`, and routine 30s `ReportDetailView` re-runs.
- **Newly Created Project Issues Flicker**: Added a 15-second replica-lag grace window (`ackedAt`), temp-to-canonical remap join fallback, and deferred flush in `createIssueLocal` so newly created project issues no longer briefly vanish during GraphQL sync.
- **Security & Robustness**: Enforced explicit cross-repository consent for public/unknown host repos even when dedicated PATs exist, added post-sanitization DOM text-node interpolation to `markdown` display nodes, rejected reserved prototype identifiers and unsupported `:param`/`@param`/`?` SQL placeholders, and hardened `sqlEngine` worker disposal/error propagation.

## [0.3.0] - 2026-12-30

### Added
- **Cubic Reports & Dashboards (100% Browser-Executed BI on GitHub Discussions)**:
  - Turns GitHub Discussions into live, browser-executed analytical dashboards backed by a self-hosted **SQLite-WASM (`sql.js`) Web Worker** (with `PRAGMA query_only = ON`, single-statement read-only enforcement, 10s watchdog + `AbortSignal` recovery, and 10,000-row cap) and **Observable Plot** SVGs.
  - Supports external `.json`, `.jsonl`/`.ndjson`, and `.csv` data files or folders via YAML frontmatter `sources:` (including optional `columns:` schemas for empty `[]` files and multi-line bracketed lists), immutable SHA-addressed blob caching (50 MB LRU cap), offline listing fallback, plus built-in `cubic_issues` and `cubic_pull_requests` tables.
  - **Frameless Editorial Design & Layouts**: Frameless KPI strips (`frameless` default, `minimal`, `cards`), 6 Observable Plot chart types (`line`, `area` with vertical gradient fills, `bar`, `bar_horizontal`, `stacked_bar`, `scatter`) with per-series `colors:`, `curve: monotone | straight | step`, `dateGaps: true`, `referenceLines`, `referenceBands`, `yPrecision`, whole-number integer ticks, and constant-value domain padding.
  - **Grouped Analytical Data Grids**: Searchable, sortable, paginated tables and grouped scorecards (`groupBy`) with inline hover sparklines (`sparklineLabelsColumn`, configurable `nullLabel`), `subtextColumn` (including under badges), `tagColumn`, `toneColumn`, `linkColumn` (with external-host confirmation), `width`, `nowrap`, and all-or-nothing status badging.
  - **Document & Dashboard Ergonomics**: `layout: report | dashboard` frontmatter with automatic scroll-spied **"On this page"** outline, consecutive `width: half` 2-column rows, per-visual `</>` SQL inspector drawers, top-bar SQLite engine popover, collapsible right-hand Comments sidebar, and optimistic concurrency checks on inline edits.
  - **Least-Privilege Data Repo Access**: Multi-repo Fine-Grained PAT auto-discovery in **Settings → GitHub** (with **Select all** / **Deselect all**), cross-org approval prompts, and zero-click same-org auto-approval for private repos (including self-hosted GitHub Apps granted `Contents: Read-only`) and bound tokens.
  - **Report Validation CLI (`pnpm report:check`)**: Zero-server Node CLI that parses report Markdown, loads local JSON/JSONL/CSV files or folders, executes all SQLite queries in `sql.js`, and verifies every KPI/chart/table column binding (`--json` supported for CI).
  - **Docs & Recipes (`docs.cubicissues.dev/reports`)**: Complete Component Catalog with 2x Retina screenshots, SQLite reserved keyword guide, outlier-resistant **Median vs. Previous N Nights** recipe, `.cubic/reports/*.md` → Discussions GitHub Action workflow, and self-hosted optional `Contents: Read-only` setup.
- **Native Pull Requests Workspace**:
  - Dedicated **Pull Requests** view per repository and workspace-wide with Open/Merged/Closed tabs, filter menu & segmented chips (author, assignee, reviewer, labels, draft/review status), and sorting.
  - Full Pull Request detail view with activity history, reviews, comments, linked issues, shareable deep links (`/:owner/:repo/pull/:number`), and URL-aware Open Graph previews.

### Changed & Fixed
- **UI Performance & Smart Windowed Caching**: Eliminated list hover lag, virtualized long issue/PR lists (`@tanstack/react-virtual`), code-split heavy views and chart/SQLite vendors, and added smart windowed sync with bounded LRU cache pruning.
- **Cloudflare Worker Asset Fallback**: Missing hashed `/assets/*` files now return non-cached `404 text/plain` instead of SPA HTML fallback to prevent stale-tab MIME errors across deployments.
- **Reports Fixes**: Fixed bar chart ISO date band scaling (#7), multi-line Prettier-formatted YAML lists (#8), and degenerate single-value chart axis labels (#9).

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

[Unreleased]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/mikaeltellhed/cubic-issues/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/mikaeltellhed/cubic-issues/releases/tag/v0.1.0
