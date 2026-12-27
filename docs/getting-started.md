# Getting Started

Cubic is a fast, local-first web client built directly on top of **GitHub Issues**. Because it caches your repositories in IndexedDB and syncs edits through a background outbox, opening issues, filtering, dragging board cards, and editing Markdown feel instantaneous—while GitHub remains your single source of truth.

## Connecting to GitHub

Open [cubicissues.dev](https://cubicissues.dev) and choose one of three ways to connect:

1. **Continue with GitHub (Recommended)**
   - Uses the least-privilege `cubic-issues` GitHub App (`Issues: Read & write`, `Organization Projects: Read & write`, `Metadata: Read-only`).
   - You choose the exact repositories or organizations Cubic can access, and you can adjust or revoke access anytime in your GitHub App settings.
2. **Personal Access Token (PAT)**
   - Paste a Fine-Grained or classic GitHub PAT in the welcome screen or **Settings → GitHub & Repos**.
   - Sent directly from your browser to `https://api.github.com` (never sent to Cubic's server).
3. **Public Repositories (Read-Only)**
   - Enter any public `owner/repo` to browse, search, and filter issues immediately without signing in.

## Adding & Switching Repositories

- Click the **`+`** button next to **Repositories** in the sidebar to search and connect any repository you have access to.
- Use the **Workspace** views (**Inbox**, **My Issues**, **All Issues**, **Projects**) to work across all connected repositories at once, or click a specific repository in the sidebar to scope to its issues, milestones, and labels.
- If you belong to multiple GitHub organizations, use the **Organization switcher** at the top of the sidebar to switch between personal and org-scoped Projects v2.

## Shareable Deep Links

Every view in Cubic has a clean, shareable URL:

- Issue: `https://cubicissues.dev/<owner>/<repo>/issues/<number>`
- Milestone: `https://cubicissues.dev/<owner>/<repo>/milestones/<number>`
- Project: `https://cubicissues.dev/projects/<project-id>`

Links pasted into Slack, Discord, or other chat tools render a compact preview card showing the issue/milestone reference and repository—without ever fetching private issue titles or content on a server.

## Next Steps

- Learn how workflow statuses, priorities, and AI coding agents work in [Workflow Statuses & Agents](/workflow-conventions).
- Explore [Projects, Milestones & Sub-issues](/organization).
- Master [Keyboard Shortcuts](/keyboard-shortcuts).
