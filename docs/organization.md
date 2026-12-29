# Projects, Milestones & Sub-issues

Cubic supports GitHub's native hierarchy and planning primitives out of the box—with zero proprietary lock-in.

## Native GitHub Sub-issues

Cubic reads and writes GitHub's native **Sub-issues** API directly:

- **Inline issue trees:** Parent issues expand to show nested child sub-issues with curved tree connectors and live circular progress pills (`done/total`).
- **Context rows across groups:** When a child sub-issue is in a different state or project column than its parent (for example, the parent is `In Progress` while a child is `Todo`), Cubic shows a dimmed parent row so you never lose hierarchy context.
- **0ms creation & linking:** Inside any issue, expand **Sub-issues** to create a new child issue inline or link an existing issue from the repository.
- **Parent breadcrumbs:** Child issues show a clickable parent breadcrumb at the top of the detail view for instant navigation.

*(Markdown `- [ ]` task lists inside an issue body also render interactively and show a checklist progress pill, independent of native Sub-issues.)*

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

## Saved Custom Views

When you combine filters (Status, GitHub state, Priority, Assignee, Labels, Milestone, Has comments, Locked) and click **Save view**, Cubic pins that filtered view to your sidebar. Custom views are stored locally in IndexedDB as instant filter presets on top of your GitHub issues.
