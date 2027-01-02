# Live Sync & Rate Limits

Cubic includes a **Smart Adaptive Live Sync** engine designed to surface updates from teammates and AI coding agents in near-realtime — without exhausting GitHub's 5,000 requests/hour REST and GraphQL rate limits.

## How It Protects Your GitHub Quota

1. **0-cost conditional `ETag` probes (`304 Not Modified`)**
   - Every repository head poll sends `If-None-Match` with `cache: 'no-store'` against a stable URL.
   - When nothing has changed, GitHub responds with `304 Not Modified`, costing **0 primary REST quota**.
2. **1-point GraphQL heartbeat across background repos**
   - Up to the first **50** background repositories are checked together in a single batched GraphQL query costing **1 GraphQL point**, triggering REST catch-up when a repository's `updatedAt` or issue count changes.
3. **Automatic multi-page catch-up**
   - When a repository *does* change, Cubic fetches changed issues incrementally since the last watermark (paginating ascending if more than 50 issues changed) and refreshes labels, milestones, and conditional collaborators in parallel.
4. **Adaptive cadence & deep-idle sleep**
   - Sync frequency adapts automatically based on user interaction, remote changes, visibility, and connectivity (see table below).
5. **Single-leader multi-tab coordination**
   - Open 5 Cubic tabs and only **one** leader tab polls GitHub (coordinated via `navigator.locks` and `BroadcastChannel`); every other tab receives updates instantly from IndexedDB.
6. **Transactional field-level rebase**
   - Incoming remote updates never clobber unsent local edits or drafts sitting in your background outbox.

## Adaptive Sync Modes

| Mode | When Active | Example Open Issue Interval | Example Heartbeat Interval |
|---|---|---|---|
| **Burst** | Up to 75s after a local write, remote change, or opening an issue *(capped at 2 min per 5-min window)* | 5s | 20s |
| **Active** | Within 3 min of user input | 12s | 30s |
| **Idle** | 3–15 min without input | 30s | 90s |
| **Slow** | 15–60 min without input (low-cost polling while watching an agent run) | 60s | 180s |
| **Sleeping** | After 60 min untouched *(0 requests/hour overnight)* | Paused | Paused |
| **Hidden / Offline** | Tab hidden or offline mode enabled | Paused | Paused |

## Controlling Live Sync

- Click the **Live sync pill** in the top toolbar (Issue List, Issue Detail, Pull Requests, Project Detail, Milestone Detail, or Reports list — and inside an opened Inbox issue) to inspect live status, remaining REST & GraphQL quota, and trigger an immediate **Sync now** or pause/resume polling.
- Toggle **Live Polling** or **Simulate offline** permanently under **Settings → Sync & Performance**.
- Cubic reserves **25%** of your hourly quota as safety headroom for non-essential background work (conditional probes can still run below the reserve) and backs off immediately if GitHub returns a secondary rate limit (`Retry-After`).
