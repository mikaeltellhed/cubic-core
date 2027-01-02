# Getting Started

Cubic is a fast, local-first command center for AI-driven development built directly on top of **GitHub** (Issues, Pull Requests, Projects v2, and Discussions). Because it caches your repositories in IndexedDB and syncs edits through a background outbox, triaging work, watching coding agents move PRs, dragging board cards, and exploring eval reports feel instantaneous — while GitHub remains your single source of truth.

## Connecting to GitHub

Open [cubicissues.dev](https://cubicissues.dev) and choose one of three ways to connect:

1. **Continue with GitHub *(Recommended)***
   - Uses the least-privilege `cubic-issues` GitHub App (`Issues`, `Discussions`, `Projects`, and `Issue Fields`: Read & write; `Pull requests` and `Metadata`: Read-only — never repository source `Contents`). See [Security & Privacy](/security-and-privacy#least-privilege-permissions) for the full table.
   - You pick the exact repositories or organizations Cubic can access, and you can adjust or revoke access anytime in your GitHub App settings.
2. **Personal Access Token (PAT)**
   - Paste a Fine-Grained or classic GitHub PAT on the welcome screen or under **Settings → GitHub & Repos**.
   - Sent directly from your browser to `https://api.github.com` — never sent to Cubic's server.
3. **Public Repositories *(Read-Only)***
   - Enter any public `owner/repo` to browse, search, and filter issues immediately without signing in.

## Adding & Switching Repositories

- Click **`+`** next to **Repositories** in the sidebar to search and connect any repository you have access to.
- Use **Workspace** views (**Inbox**, **My Issues**, **All Issues**, **Pull Requests**, **Reports**, **Projects**, **Milestones**, **Labels**) to work across all connected repositories, or select a repository to scope to it.
- Belong to multiple GitHub organizations? Use the **Organization switcher** at the top of the sidebar to switch between personal and org-scoped Projects v2.
- Hover any sidebar section header and click **`···`** (or open **Settings → General**) to show or hide individual navigation items.

## Shareable Deep Links

Every view in Cubic has a clean, shareable URL:

| Resource | URL Format |
|---|---|
| Issue | `https://cubicissues.dev/<owner>/<repo>/issues/<number>` |
| Pull Request | `https://cubicissues.dev/<owner>/<repo>/pull/<number>` |
| Milestone | `https://cubicissues.dev/<owner>/<repo>/milestones/<number>` |
| Project (v2) | `https://cubicissues.dev/projects/<owner>/<number>` |
| Report | `https://cubicissues.dev/<owner>/<repo>/reports/<number>` |

::: tip Privacy-preserving link previews
When you paste a Cubic link into Slack, Discord, or chat tools, the preview card is generated purely from the URL segments (e.g. `Issue #42 · owner/repo`). Cubic never fetches private issue titles or content on a server.
:::

## Next Steps

<div class="cubic-card-grid cols-2">
  <a class="cubic-card" href="/workflow-conventions">
    <span class="cubic-card-eyebrow">Workflows</span>
    <span class="cubic-card-title">Native GitHub Model &amp; Agents</span>
    <span class="cubic-card-desc">Issue Statuses, Types, Fields, <code>gh</code> commands, and copyable <code>AGENTS.md</code> instructions.</span>
  </a>
  <a class="cubic-card" href="/organization">
    <span class="cubic-card-eyebrow">Planning</span>
    <span class="cubic-card-title">Projects, Milestones &amp; PRs</span>
    <span class="cubic-card-desc">Sub-issue trees, Milestones, Projects v2 boards, Pull Requests, and saved views.</span>
  </a>
  <a class="cubic-card" href="/reports/">
    <span class="cubic-card-eyebrow">Analytics</span>
    <span class="cubic-card-title">Reports &amp; Dashboards</span>
    <span class="cubic-card-desc">Build interactive SQLite + Observable Plot dashboards inside GitHub Discussions.</span>
  </a>
  <a class="cubic-card" href="/keyboard-shortcuts">
    <span class="cubic-card-eyebrow">Speed</span>
    <span class="cubic-card-title">Keyboard Shortcuts</span>
    <span class="cubic-card-desc">Operate lists, filters, bulk selection, and workspace navigation from the keyboard.</span>
  </a>
</div>
