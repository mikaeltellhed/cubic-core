# Native GitHub Model & Coding Agents

Cubic stores **zero issue data on its own servers** and invents **zero proprietary label conventions**. Every issue state, issue type, issue field, sub-issue, milestone, and project status lives directly in native GitHub data structures.

Because everything uses standard GitHub Issues & Projects v2 APIs, teammates on GitHub.com, GitHub Actions, and AI coding agents using the `gh` CLI stay 100% in sync with Cubic automatically.

---

## Native GitHub Issues Model

### 1. Issue State (`state` + `state_reason`)

Repository issue views and milestones use GitHub's three native issue states directly — no synthetic `status:*` labels are added or hidden:

| Cubic State | GitHub `state` | GitHub `state_reason` |
|---|---|---|
| **Open** | `open` | — / `reopened` |
| **Completed** | `closed` | `completed` |
| **Not planned** | `closed` | `not_planned` |

### 2. Workflow Stages → GitHub Projects v2 (`Status` Field)

For multi-stage workflows (`Todo`, `In Progress`, `In Review`, `Done`, or any custom columns your team defines), use **GitHub Projects v2**:

- Inside any Project view in Cubic, issue rows and board columns group directly by that Project's native **Status** single-select field via GitHub's GraphQL API (`updateProjectV2ItemFieldValue`).
- An issue can belong to multiple Projects and carry an independent Status in each one.
- Empty status columns remain visible as drop targets so you can drag issues into any stage immediately.

### 3. Issue Types (Native)

GitHub Organization **Issue Types** (`Bug`, `Feature`, `Task`, or custom org types) sync natively via `GET /orgs/{org}/issue-types` and the issue `type` field.

- Shown as clean pills on issue rows, groupable via **Display → Grouping → Type**, filterable in the Filter menu, and editable in Issue Detail (`T` shortcut) and the New Issue modal.

### 4. Issue Fields (Native — Priority, Effort, Dates & Custom Fields)

GitHub's native **Issue Fields** (`Priority`, `Effort`, `Start date`, `Target date`, plus custom single-select, text, number, and date fields) sync via the `2026-03-10` GitHub REST API:

- Schema: `GET /orgs/{org}/issue-fields` (and `GET /user/issue-fields`)
- Values: `GET` / `POST /repos/{owner}/{repo}/issues/{number}/issue-field-values`
- When your organization defines a **Priority** field, Cubic automatically lights up priority icons, quick-pickers, filtering, and sorting across lists and boards.
- All other custom fields appear in the **Fields** section of the Issue Detail sidebar.
- *Permission note:* On GitHub App installations, enable **Issue Fields: Read and write** (and approve the updated permission in your organization's installation settings) to sync native Issue Fields. Cubic degrades gracefully when this permission is not enabled.

### 5. Labels & Sub-issues

- **Labels:** Every repository label is displayed as-is — Cubic never reserves, creates, or hides special labels.
- **Sub-issues:** Sync natively via GitHub's Sub-issues REST API (`parent_issue_url`, `sub_issues_summary`, `/sub_issues`).

---

## `gh` CLI Quick Reference

```bash
# Create an issue with a native Issue Type
gh issue create --title "Fix OAuth refresh race" --body "..." --type "Bug"

# Close an issue as Completed
gh issue close 42 --reason completed

# Close an issue as Not planned
gh issue close 42 --reason "not planned"

# Reopen an issue
gh issue reopen 42

# Move an issue's Status inside a GitHub Project v2
gh project item-edit --project-id <PROJECT_ID> --id <ITEM_ID> \
  --field-id <STATUS_FIELD_ID> --single-select-option-id <OPTION_ID>

# Set a native Issue Field value (e.g. Priority = High)
gh api -X POST -H "X-GitHub-Api-Version: 2026-03-10" \
  /repos/{owner}/{repo}/issues/42/issue-field-values \
  --input - <<< '{"issue_field_values":[{"field_id":123,"value":"High"}]}'
```

---

## Snippet for AI Coding Agents (`AGENTS.md` / `CLAUDE.md`)

Paste the block below into your repository's agent instructions so coding agents work cleanly with native GitHub Issues, Projects v2, and Cubic:

````markdown
## GitHub Issue Workflow

We track work natively in GitHub Issues and GitHub Projects v2 (viewed in Cubic — zero custom label hacks).

### Issue State
- Keep active work `open`.
- Close finished work with `gh issue close <n> --reason completed`.
- Close canceled / won't-do work with `gh issue close <n> --reason "not planned"`.

### Project Status (GitHub Projects v2)
- Multi-stage workflow status (`Todo`, `In Progress`, `Done`, etc.) lives on the issue's GitHub Project v2 **Status** field — do not invent `status:*` labels.
- Link PRs using `Closes #<issue>` in the PR body and reference related PRs in issue comments as `#<pr-number>`.

### Issue Types, Fields & Labels
- Set the native GitHub Issue Type (`Bug`, `Feature`, `Task`) when creating issues if the org defines Issue Types.
- Use native GitHub Issue Fields (such as `Priority`, `Effort`, `Start date`, `Target date`) when configured on the org.
- Use normal repository labels freely for categorization (e.g. `ui`, `backend`, `docs`).
````
