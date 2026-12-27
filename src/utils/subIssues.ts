import type { GitHubIssue } from '../types/github';

export interface NestedIssueRow {
  issue: GitHubIssue;
  isSubIssue: boolean;
  isLastSubIssue: boolean;
  isContextParent: boolean;
  key: string;
}

/**
 * Computes effective sub-issue counts for an issue by combining GitHub's
 * sub_issues_summary with any locally cached child issues.
 */
export function getEffectiveSubIssueCounts(
  issue: GitHubIssue,
  childrenByParent: Map<string, GitHubIssue[]>
): { total: number; completed: number } {
  const cachedChildren = childrenByParent.get(issue.id) ?? [];
  const cachedTotal = cachedChildren.length;
  const cachedCompleted = cachedChildren.filter((c) => c.state === 'closed').length;
  const summaryTotal = issue.subIssuesSummary?.total ?? 0;
  const summaryCompleted = issue.subIssuesSummary?.completed ?? 0;

  // When we have all (or more, e.g. optimistic local) children cached locally, trust live child states
  // so reopening or closing a child reflects immediately without being pinned by stale Math.max.
  if (cachedTotal > 0 && cachedTotal >= summaryTotal) {
    return {
      total: cachedTotal,
      completed: cachedCompleted,
    };
  }

  // If GitHub reports more sub-issues than are cached locally (e.g. cross-repo or uncached children),
  // trust GitHub's authoritative summary rather than ignoring it permanently after subIssuesLoadedAt.
  if (summaryTotal > 0) {
    return {
      total: summaryTotal,
      completed: Math.min(summaryTotal, summaryCompleted),
    };
  }

  return {
    total: cachedTotal,
    completed: cachedCompleted,
  };
}

/**
 * Organizes a flat group of issues into a nested parent -> sub-issue row list:
 * - Children whose parent is also in this group render indented underneath their parent.
 * - Children whose parent is in another group (but present in allIssuesMap) render
 *   under a softly dimmed context parent row (matching reference UI).
 * - Parents explicitly expanded by the user also reveal their cached sub-issues inline.
 */
export function buildNestedGroupRows(params: {
  groupItems: GitHubIssue[];
  allIssuesMap: Map<string, GitHubIssue>;
  childrenByParent: Map<string, GitHubIssue[]>;
  expandedParentIds: Record<string, boolean>;
  showSubIssues: boolean;
  groupKey: string;
}): NestedIssueRow[] {
  const { groupItems, allIssuesMap, childrenByParent, expandedParentIds, showSubIssues, groupKey } =
    params;

  if (!showSubIssues) {
    return groupItems.map((issue) => ({
      issue,
      isSubIssue: false,
      isLastSubIssue: false,
      isContextParent: false,
      key: `${groupKey}::${issue.id}`,
    }));
  }

  const groupIdSet = new Set(groupItems.map((i) => i.id));
  const groupChildrenByParent = new Map<string, GitHubIssue[]>();
  const orphanParentsInGroupOrder: string[] = [];
  const seenOrphanParents = new Set<string>();

  for (const item of groupItems) {
    if (item.parentIssueKey && allIssuesMap.has(item.parentIssueKey)) {
      const list = groupChildrenByParent.get(item.parentIssueKey) ?? [];
      list.push(item);
      groupChildrenByParent.set(item.parentIssueKey, list);
      if (!groupIdSet.has(item.parentIssueKey) && !seenOrphanParents.has(item.parentIssueKey)) {
        seenOrphanParents.add(item.parentIssueKey);
        orphanParentsInGroupOrder.push(item.parentIssueKey);
      }
    }
  }

  const rows: NestedIssueRow[] = [];
  const emittedIds = new Set<string>();
  const emittedContextParents = new Set<string>();

  for (const item of groupItems) {
    if (emittedIds.has(item.id)) continue;

    // Case 1: Child whose parent is in THIS group — will be rendered underneath its parent
    if (item.parentIssueKey && groupIdSet.has(item.parentIssueKey)) {
      continue;
    }

    // Case 2: Child whose parent is in ANOTHER group — emit a dimmed context parent + all its children in this group
    if (item.parentIssueKey && allIssuesMap.has(item.parentIssueKey)) {
      const parentId = item.parentIssueKey;
      if (emittedContextParents.has(parentId)) continue;
      emittedContextParents.add(parentId);

      const parentIssue = allIssuesMap.get(parentId)!;
      const childrenHere = groupChildrenByParent.get(parentId) ?? [item];
      const isCollapsed = expandedParentIds[parentId] === false;

      rows.push({
        issue: parentIssue,
        isSubIssue: false,
        isLastSubIssue: false,
        isContextParent: true,
        key: `${groupKey}::ctx::${parentIssue.id}`,
      });

      if (!isCollapsed) {
        childrenHere.forEach((child, idx) => {
          emittedIds.add(child.id);
          rows.push({
            issue: child,
            isSubIssue: true,
            isLastSubIssue: idx === childrenHere.length - 1,
            isContextParent: false,
            key: `${groupKey}::sub::${child.id}`,
          });
        });
      } else {
        for (const child of childrenHere) emittedIds.add(child.id);
      }
      continue;
    }

    // Case 3: Top-level issue (possibly a parent with children in this group or expanded inline)
    emittedIds.add(item.id);
    rows.push({
      issue: item,
      isSubIssue: false,
      isLastSubIssue: false,
      isContextParent: false,
      key: `${groupKey}::${item.id}`,
    });

    const inGroupChildren = groupChildrenByParent.get(item.id) ?? [];
    const explicitlyExpanded = expandedParentIds[item.id] === true;
    const explicitlyCollapsed = expandedParentIds[item.id] === false;

    let childrenToRender: GitHubIssue[] = [];
    if (explicitlyExpanded) {
      // Combine in-group children + any other cached children when explicitly expanded
      const allChildren = childrenByParent.get(item.id) ?? [];
      const merged = new Map<string, GitHubIssue>();
      for (const c of inGroupChildren) merged.set(c.id, c);
      for (const c of allChildren) merged.set(c.id, c);
      childrenToRender = Array.from(merged.values());
    } else if (!explicitlyCollapsed && inGroupChildren.length > 0) {
      childrenToRender = inGroupChildren;
    }

    if (childrenToRender.length > 0) {
      childrenToRender.forEach((child, idx) => {
        if (groupIdSet.has(child.id)) emittedIds.add(child.id);
        rows.push({
          issue: child,
          isSubIssue: true,
          isLastSubIssue: idx === childrenToRender.length - 1,
          isContextParent: false,
          key: `${groupKey}::sub::${item.id}::${child.id}`,
        });
      });
    } else if (explicitlyCollapsed) {
      for (const c of inGroupChildren) emittedIds.add(c.id);
    }
  }

  void orphanParentsInGroupOrder;
  return rows;
}
