# Projects, Milestones & Pull Requests

Cubic supports GitHub's native hierarchy, planning, and review primitives out of the box — with zero proprietary lock-in.

## Native GitHub Sub-issues

Cubic reads and writes GitHub's native **Sub-issues** API directly:

- **Inline issue trees:** Parent issues expand to show nested child sub-issues with curved tree connectors and live circular progress pills (`done/total`).
- **Context rows across groups:** When a child sub-issue is in a different status or project column than its parent (for example, the parent is `In progress` while a child is `Todo`), Cubic shows a dimmed parent row so you never lose hierarchy context.
- **0ms creation & linking:** Inside any issue, expand **Sub-issues** to create a new child issue inline or link an existing issue from the repository.
- **Parent breadcrumbs:** Child issues show a clickable parent breadcrumb at the top of the detail view for instant navigation.

::: info Task lists vs. Sub-issues
Markdown `- [ ]` task lists inside an issue body also render interactively and show a checklist progress pill, independent of native GitHub Sub-issues.
:::

## Pull Requests

Browse and track pull requests alongside issues — either across all connected repositories or scoped to a single repo (`/<owner>/<repo>/pull/<number>`):

- **State tabs & filters:** Switch across **Open**, **Merged**, and **Closed** tabs, filter by author, assignee, reviewer, labels, or draft/review status, and sort without hitting the network again.
- **Linked PR badges:** Issue rows, board cards, and the Issue Detail sidebar show live Draft, Open, Merged, and Closed PR pills (synced via a 1-point batch GraphQL lookup with REST timeline fallback).
- **Detail view:** Inspect activity history, reviews, comments, linked issues, author details, and assignee avatars with shareable deep links.

## Milestones

Each connected repository has a dedicated **Milestones** view and individual **Milestone Detail** pages (`/<owner>/<repo>/milestones/<number>`):

- **Overview tab:** Edit the milestone title, due date, and Markdown description (with Write / Preview toggle), and monitor Scope vs. Completed progress broken down by Assignees and Labels.
- **Activity tab:** Chronological stream of updates across all issues in the milestone.
- **Issues tab:** Filterable List and Kanban Board views scoped to that milestone, with instant inline issue creation pre-assigned to the milestone.

## GitHub Projects v2

Cubic syncs user, organization, and repository-linked **GitHub Projects v2** directly via GitHub's GraphQL API:

- **Project Detail (`Overview`, `Activity`, `Issues`):** Edit the project's short description and Markdown README, inspect Scope vs. Completed progress, and group issues by the Project's native **Status** single-select field.
- **Drag-and-drop & status updates:** Dragging a card or changing its status inside a Project updates the Project v2 `Status` field on GitHub (`updateProjectV2ItemFieldValue`).
- **Cross-repo planning:** Projects can span multiple repositories in your account or organization, and issues show clickable project pills on rows and inside the Issue Detail sidebar.

## Saved Custom Views & Sidebar Customization

- **Saved views:** Combine filters (Status, GitHub state, Priority, Assignee, Labels, Milestone, Has comments, Locked) and click **Save view** to pin that preset to your sidebar. Custom views live locally in IndexedDB on top of your GitHub issues.
- **Sidebar customization:** Hover any **Workspace** or **Repository** section header and click **`···`** (or open **Settings → General**) to toggle individual items like Milestones, Pull Requests, or Reports.
