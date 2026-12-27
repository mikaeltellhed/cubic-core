# Workflow Statuses, Priorities & Coding Agents

Cubic stores **zero issue data on its own servers**. Every status, priority, sub-issue, milestone, and project state lives directly in GitHub using native GitHub fields and a lightweight, zero-lock-in label convention.

Because everything is plain GitHub Issues data, teammates using GitHub.com, CI workflows, and AI coding agents using the `gh` CLI all stay seamlessly in sync with Cubic.

---

## Workflow Status Mapping (Issues & Milestones)

Native GitHub Issues have `state` (`open` | `closed`) and `state_reason` (`completed` | `not_planned` | `reopened`). Cubic maps intermediate workflow states onto `status:*` labels and hides `status:*` / `priority:*` from regular label chips so your issue rows stay uncluttered.

An issue should have **at most one** `status:*` label at a time.

| Cubic Status | GitHub `state` | GitHub `state_reason` | Canonical Label | Also Recognized |
|---|---|---|---|---|
| **Triage** | `open` | — | `status:triage` | — |
| **Backlog** | `open` | — | `status:backlog` | — |
| **Todo** | `open` | — | *(none — default for open issues)* | `status:todo` |
| **In Progress** | `open` | — | `status:in-progress` | `in progress` |
| **In Review** | `open` | — | `status:in-review` | `in review` |
| **Done** | `closed` | `completed` | *(clears `status:*` labels)* | — |
| **Canceled** | `closed` | `not_planned` | *(clears `status:*` labels)* | — |

### Zero Setup
- Any existing open GitHub issue without a `status:*` label automatically appears as **Todo**.
- Moving an issue into `Triage`, `Backlog`, `In Progress`, or `In Review` in Cubic automatically creates the corresponding `status:*` label in that repository via GitHub's API if it doesn't exist yet.
- Closing an issue as **Done** or **Canceled** removes any `status:*` label so the issue stays clean if reopened later.

---

## Priority Mapping

Priorities follow the same zero-lock-in convention with **at most one** `priority:*` label per issue (no label = **No priority**):

| Cubic Priority | Canonical Label | Also Recognized |
|---|---|---|
| **Urgent** | `priority:urgent` | `p0`, `urgent`, `critical` |
| **High** | `priority:high` | `p1`, `high` |
| **Medium** | `priority:medium` | `p2`, `medium` |
| **Low** | `priority:low` | `p3`, `low` |
| **No priority** | *(none)* | — |

Label matching is case-insensitive (`src/utils/priority.ts`).

---

## GitHub Projects v2 vs. Issue Labels

- **Repository Issues, Milestones & Workspace Views** use the GitHub `state` + `state_reason` + `status:*` label mapping above.
- **GitHub Projects v2 Views** map columns directly to that Project's own native **Status** single-select field via GitHub's GraphQL API (`updateProjectV2ItemFieldValue`). Moving cards inside a Project updates the Project's `Status` field rather than `status:*` labels (falling back to the issue workflow status only if the Project has no `Status` field).

---

## `gh` CLI Quick Reference

```bash
# Move issue #42 to In Progress
gh issue edit 42 --add-label "status:in-progress"
# (Remove any previous status:* label currently on the issue)

# Move issue #42 to In Review once a PR is open
gh issue edit 42 --add-label "status:in-review" --remove-label "status:in-progress"

# Move issue #42 back to Todo
gh issue edit 42 --remove-label "status:in-progress"

# Set priority to High
gh issue edit 42 --add-label "priority:high"

# Mark Done
gh issue edit 42 --remove-label "status:in-review"
gh issue close 42 --reason completed

# Mark Canceled
gh issue edit 42 --remove-label "status:in-progress"
gh issue close 42 --reason "not planned"
```

---

## Snippet for AI Coding Agents (`AGENTS.md` / `CLAUDE.md`)

Paste the block below into your repository's agent instructions so coding agents update statuses, priorities, and PR links in sync with Cubic:

````markdown
## GitHub Issue Workflow (Cubic Conventions)

We track work in GitHub Issues and manage it in Cubic. Follow these conventions when reading, creating, or updating issues (e.g. via `gh`).

### Workflow Status
GitHub Issues only have `open` / `closed`, so intermediate workflow states are stored as `status:*` labels. Keep **at most one** `status:*` label on an issue at a time.

| Status | GitHub State | `state_reason` | Label |
|---|---|---|---|
| **Triage** | `open` | — | `status:triage` |
| **Backlog** | `open` | — | `status:backlog` |
| **Todo** | `open` | — | *(none — default for open issues)* |
| **In Progress** | `open` | — | `status:in-progress` |
| **In Review** | `open` | — | `status:in-review` |
| **Done** | `closed` | `completed` | *(remove any `status:*` label)* |
| **Canceled** | `closed` | `not_planned` | *(remove any `status:*` label)* |

**Transition rules:**
- **Starting work:** Add `status:in-progress` and remove any other `status:*` label currently on the issue.
- **Opening a PR / awaiting review:** Swap `status:in-progress` → `status:in-review` and link the PR in a comment (`#<pr>`) or via `Closes #<issue>`.
- **Moving back to Todo:** Remove any `status:*` label while keeping the issue `open`.
- **Completing work:** Remove any `status:*` label and close with `--reason completed`.
- **Canceling / won't do:** Remove any `status:*` label and close with `--reason "not planned"`.

### Priority
Use **at most one** `priority:*` label (omit for no priority):
- `priority:urgent` · `priority:high` · `priority:medium` · `priority:low`

### Other Notes
- Inspect the issue's current labels before removing so you only pass labels present on the issue to `gh issue edit --remove-label`.
- Use regular repo labels (e.g. `bug`, `ui`) and GitHub Milestones normally; reserve `status:*` and `priority:*` for workflow state and priority.
- Reference issues in PRs with `Closes #<n>` / `Fixes #<n>` and link PRs in issue comments as `#<pr-number>`.
````
