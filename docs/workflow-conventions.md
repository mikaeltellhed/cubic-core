# Native GitHub Model & Coding Agents

Cubic stores **zero issue data on its own servers** and invents **zero proprietary label conventions**. Every issue status, issue type, issue field, sub-issue, milestone, and project board column lives directly in native GitHub data structures.

Because everything uses standard GitHub Issues & Projects v2 APIs, teammates on GitHub.com, GitHub's built-in PR automations, and AI coding agents using the `gh` CLI stay 100% in sync with Cubic automatically.

::: tip Machine-readable agent reference
Point coding agents directly to [`/llms.txt`](https://docs.cubicissues.dev/llms.txt) for the core GitHub workflow spec and [`/llms-reports.txt`](https://docs.cubicissues.dev/llms-reports.txt) for building Interactive Reports.
:::

## Native GitHub Issues Model

### 1. Native GitHub Issue Statuses

GitHub natively tracks workflow status directly on each issue via its `.status` field (`GET /repos/{owner}/{repo}/issues`, `POST`/`PATCH` with `{"status": "..."}`) — no synthetic `status:*` labels are added or hidden:

| Cubic Status | GitHub `status` | GitHub `state` | `state_reason` |
|---|---|---|---|
| **Backlog** | `Backlog` | `open` | — |
| **Todo** | `Todo` | `open` | — |
| **In progress** | `In progress` | `open` | — |
| **In review** | `In review` | `open` | — |
| **Done** | `Done` | `closed` | `completed` |
| **Not planned** | `Not planned` | `closed` | `not_planned` |

**Built-in GitHub automations:**
- Linking a **draft pull request** moves the issue to **In progress**.
- Marking the pull request **Ready for review** (or linking an open PR) moves the issue to **In review**.
- Closing the issue sets **Done** (or **Not planned**).
- If a repository does not have GitHub Issue Statuses enabled yet, Cubic gracefully falls back to `Todo` (open), `Done` (`completed`), and `Not planned` (`not_planned`).

### 2. GitHub Projects v2 (`Status` Sync)

- Inside any Project view in Cubic, issue rows and board columns group directly by that Project's native **Status** single-select field via GitHub's GraphQL API (`updateProjectV2ItemFieldValue`).
- Enable **"Sync with issue status"** in your GitHub Project settings so moving an issue on a Project board updates the issue's own native GitHub Status (and vice versa), keeping repository, milestone, and project views aligned.

### 3. Issue Types *(Native)*

GitHub Organization **Issue Types** (`Bug`, `Feature`, `Task`, or custom org types) sync natively via `GET /orgs/{org}/issue-types` and the issue `type` field.

- Shown as clean pills on issue rows, groupable via **Display → Grouping → Type**, filterable in the Filter menu, and editable in Issue Detail (<kbd>T</kbd>) and the New Issue modal.

### 4. Issue Fields *(Native — Priority, Effort, Dates & Custom Fields)*

GitHub's native **Issue Fields** (`Priority`, `Effort`, `Start date`, `Target date`, plus custom single-select, text, number, and date fields) sync via the `2026-03-10` GitHub REST API:

- **Schema:** `GET /orgs/{org}/issue-fields` (and `GET /user/issue-fields`)
- **Values:** Returned inline on `GET /repos/{owner}/{repo}/issues` and updated via `POST /repos/{owner}/{repo}/issues/{number}/issue-field-values`
- When your organization defines a **Priority** field, Cubic automatically activates priority icons (<kbd>P</kbd>), quick-pickers, filtering, and sorting across lists and boards.
- All other custom fields appear in the **Fields** section of the Issue Detail sidebar.

::: info Permission note
On GitHub App installations, enable **Issue Fields: Read and write** (and approve the updated permission in your organization's installation settings) to sync native Issue Fields. Cubic degrades gracefully when this permission is not enabled.
:::

### 5. Labels & Sub-issues

- **Labels:** Every repository label is displayed as-is — Cubic never reserves, creates, or hides special labels.
- **Sub-issues:** Sync natively via GitHub's Sub-issues REST API (`parent_issue_url`, `sub_issues_summary`, `/sub_issues`).

## `gh` CLI Quick Reference

```bash
# Move issue #42 to a native GitHub Issue Status
gh api --method PATCH repos/{owner}/{repo}/issues/42 -f status="In progress"
gh api --method PATCH repos/{owner}/{repo}/issues/42 -f status="In review"
gh api --method PATCH repos/{owner}/{repo}/issues/42 -f status="Todo"
gh api --method PATCH repos/{owner}/{repo}/issues/42 -f status="Backlog"

# Close an issue as Done or Not planned
gh issue close 42 --reason completed
gh issue close 42 --reason "not planned"

# Create an issue with a native Issue Type (requires gh >= 2.94)
gh issue create --title "Fix OAuth refresh race" --body "..." --type "Bug"

# Update a native Issue Field (e.g. Priority = High)
# IMPORTANT: POST /issue-field-values replaces ALL field values on the issue.
# Fetch existing values first, merge your update, then POST the complete list:
EXISTING=$(gh api -H "X-GitHub-Api-Version: 2026-03-10" \
  /repos/{owner}/{repo}/issues/42 \
  --jq '[(.issue_field_values // [])[] | select(.issue_field_id != 123) | {field_id: .issue_field_id, value: .value}]')

jq -n --argjson existing "$EXISTING" \
  '{issue_field_values: ($existing + [{field_id: 123, value: "High"}])}' | \
  gh api -X POST -H "X-GitHub-Api-Version: 2026-03-10" \
    /repos/{owner}/{repo}/issues/42/issue-field-values --input -
```

## Snippet for AI Coding Agents (`AGENTS.md` / `CLAUDE.md`)

Paste the block below into your repository's agent instructions so coding agents stay seamlessly in sync with native GitHub Issue Statuses, Projects v2, and Cubic:

````markdown
## GitHub Issue Workflow

We track work natively in GitHub Issues (with native Issue Statuses, Issue Types, Issue Fields, and GitHub Projects v2 synced with issue status) — viewed in Cubic with zero custom label hacks.

### Issue Status (Native)
- GitHub automatically moves an issue to **In progress** when a linked draft PR opens, **In review** when a PR is ready for review, and **Done** when closed.
- To set status manually (without inventing `status:*` labels), use the native `status` field:
  - `gh api --method PATCH repos/{owner}/{repo}/issues/<n> -f status="In progress"`
  - Valid values: `Backlog`, `Todo`, `In progress`, `In review`, `Done`, `Not planned`.
- Close finished work with `gh issue close <n> --reason completed` and canceled work with `gh issue close <n> --reason "not planned"`.
- Link PRs using `Closes #<issue>` in the PR body and reference related PRs in comments as `#<pr-number>`.

### Issue Types, Fields & Labels
- Use native GitHub Issue Types (`Bug`, `Feature`, `Task`) and Issue Fields (`Priority`, `Effort`, `Start date`, `Target date`) when configured on the organization.
- Use regular repository labels freely for categorization (e.g. `ui`, `backend`, `docs`).
````
