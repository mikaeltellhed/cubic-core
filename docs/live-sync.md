# Live Sync & Rate Limits

Cubic includes a **Smart Adaptive Live Sync** engine designed to surface updates from teammates and AI coding agents in near-realtime—without exhausting GitHub's 5,000 requests/hour REST and GraphQL rate limits.

## How It Protects Your GitHub Quota

1. **0-cost conditional `ETag` probes (`304 Not Modified`)**
   - Every repository head poll sends `If-None-Match` with `cache: 'no-store'` against a stable URL.
   - When nothing has changed, GitHub responds with `304 Not Modified`, which costs **0 primary REST quota**.
2. **1-point GraphQL heartbeat across up to 50 repos**
   - Background repositories are checked together in a single batched GraphQL query costing **1 GraphQL point**, triggering REST catch-up only for repositories whose `updatedAt` moved forward.
3. **Automatic multi-page catch-up**
   - When a repository *does* change, Cubic fetches changed issues incrementally since the last watermark (paginating ascending if more than 50 issues changed) and refreshes labels, milestones, and conditional collaborators in parallel.
4. **Adaptive cadence & deep-idle sleep**
   - Sync frequency automatically adapts across five states: **Burst** (right after edits or remote changes), **Active**, **Idle**, **Sleep** (after 15 minutes untouched, dropping to 0 requests/hour), and **Hidden / Offline**.
5. **Single-leader multi-tab coordination**
   - Open 5 Cubic tabs and only **one** leader tab polls GitHub (coordinated via `navigator.locks` and `BroadcastChannel`); all other tabs receive updates instantly from IndexedDB.
6. **Transactional field-level rebase**
   - Incoming remote updates never clobber unsent local edits or drafts sitting in your background outbox.

## Controlling Live Sync

- Click the **Live sync pill** in the top toolbar (Issue List, Issue Detail, Project Detail, or Inbox) to inspect live status, remaining REST & GraphQL quota, and trigger an immediate **Sync now** or pause/resume polling.
- Toggle **Live Polling** or **Offline Mode** permanently under **Settings → Sync & Cache**.
- Cubic automatically reserves 25% of your hourly quota as safety headroom and backs off automatically if GitHub returns a secondary rate limit (`Retry-After`).
