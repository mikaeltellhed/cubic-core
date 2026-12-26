# Changelog

All notable changes to **Cubic** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-26

### Added
- **Local-First GitHub Issues Engine**: IndexedDB persistence (`Dexie`) with instant local reads, optimistic mutations, rapid-edit coalescing, temp-to-canonical `#number` remapping, hover/focus prefetching, offline queueing, and 0-cost `ETag` (`304 Not Modified`) polling.
- **Full GitHub Issues UI**: Multi-repository workspaces, grouped List view, drag-and-drop Kanban Board view, split-pane Inbox, Issue Detail with GFM Markdown & interactive task checkboxes, Comments CRUD, Emoji Reactions, Timeline events, Lock/Unlock with reasons, Labels & Milestones management, Command Palette (`⌘K`), Custom Views, Bulk Actions, and keyboard navigation chords.
- **Light, Dark, and System Themes**: Defaults to Light mode with an adaptive 3-tone isometric cube-C-checkmark logo and installable PWA manifest (`manifest.webmanifest`).
- **Cloudflare Workers Auth Broker**: 1-click GitHub OAuth with S256 PKCE, CSRF `state` verification, AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` refresh cookies, in-memory short-lived access tokens, silent refresh, and zero GitHub Issues data passing through the server.
- **Security Hardening**: Strict Content Security Policy (`public/_headers`), HTML escaping & DOM sanitization on untrusted Markdown, account-bound outbox mutations, full local cache wipe + cross-tab sync on logout, and automated regression tests (`worker/index.test.ts`, `src/services/security.test.ts`, `src/services/syncEngine.test.ts`).
- **Open-Source Community Setup**: MIT License, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, Issue & PR templates, Dependabot, and GitHub Actions CI.

[0.1.0]: https://github.com/mikaeltellhed/cubic-issues/releases/tag/v0.1.0
