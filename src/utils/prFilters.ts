import type { GitHubIssue, GitHubPullRequest } from '../types/github';
import type { PullRequestTab } from '../components/PullRequestListView';

export type PrStateFilter = 'open' | 'draft' | 'merged' | 'closed';
export type PrOpenedRange = '24h' | '7d' | '30d' | '90d';
export type PrSortBy = 'updated' | 'created' | 'oldest' | 'comments' | 'number';

export interface PullRequestFilterState {
  search: string;
  states: PrStateFilter[];
  authors: string[];
  assignees: string[];
  reviewers: string[];
  labels: string[];
  milestones: (number | '__none__')[];
  baseBranches: string[];
  opened: PrOpenedRange | null;
  hasLinkedIssue: boolean | null;
  hasComments: boolean | null;
}

export const DEFAULT_PR_FILTERS: PullRequestFilterState = {
  search: '',
  states: [],
  authors: [],
  assignees: [],
  reviewers: [],
  labels: [],
  milestones: [],
  baseBranches: [],
  opened: null,
  hasLinkedIssue: null,
  hasComments: null,
};

export const PR_OPENED_OPTIONS: { value: PrOpenedRange; label: string; ms: number }[] = [
  { value: '24h', label: 'Last 24 hours', ms: 24 * 60 * 60 * 1000 },
  { value: '7d', label: 'Last 7 days', ms: 7 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: 'Last 30 days', ms: 30 * 24 * 60 * 60 * 1000 },
  { value: '90d', label: 'Last 90 days', ms: 90 * 24 * 60 * 60 * 1000 },
];

export const PR_STATE_OPTIONS: {
  value: PrStateFilter;
  label: string;
  state: GitHubPullRequest['state'];
  isDraft?: boolean;
}[] = [
  { value: 'open', label: 'Open', state: 'open', isDraft: false },
  { value: 'draft', label: 'Draft', state: 'open', isDraft: true },
  { value: 'merged', label: 'Merged', state: 'merged' },
  { value: 'closed', label: 'Closed', state: 'closed' },
];

export const PR_SORT_OPTIONS: { value: PrSortBy; label: string }[] = [
  { value: 'updated', label: 'Recently updated' },
  { value: 'created', label: 'Newly opened' },
  { value: 'oldest', label: 'Oldest opened' },
  { value: 'comments', label: 'Most commented' },
  { value: 'number', label: 'PR number' },
];

export function getPullRequestStateKey(pr: GitHubPullRequest): PrStateFilter {
  if (pr.state === 'merged') return 'merged';
  if (pr.state === 'closed') return 'closed';
  return pr.isDraft ? 'draft' : 'open';
}

export function countActivePullRequestFilters(filters: PullRequestFilterState): number {
  return (
    filters.states.length +
    filters.authors.length +
    filters.assignees.length +
    filters.reviewers.length +
    filters.labels.length +
    filters.milestones.length +
    filters.baseBranches.length +
    (filters.opened ? 1 : 0) +
    (filters.hasLinkedIssue ? 1 : 0) +
    (filters.hasComments ? 1 : 0)
  );
}

export function applyPullRequestFilters(params: {
  pullRequests: GitHubPullRequest[];
  activeTab: PullRequestTab;
  filters: PullRequestFilterState;
  sortBy: PrSortBy;
  linkedIssuesByPrKey: Map<string, GitHubIssue[]>;
  nowMs?: number;
}): GitHubPullRequest[] {
  const { pullRequests, activeTab, filters, sortBy, linkedIssuesByPrKey, nowMs = Date.now() } =
    params;

  const q = filters.search.trim().toLowerCase();
  const openedCutoffMs = filters.opened
    ? nowMs - (PR_OPENED_OPTIONS.find((o) => o.value === filters.opened)?.ms ?? 0)
    : null;
  const authorSet = new Set(filters.authors.map((a) => a.toLowerCase()));
  const assigneeLower = filters.assignees.map((a) => a.toLowerCase());
  const reviewerLower = filters.reviewers.map((r) => r.toLowerCase());
  const labelSet = new Set(filters.labels.map((l) => l.toLowerCase()));
  const baseBranchSet = new Set(filters.baseBranches.map((b) => b.toLowerCase()));

  const filtered = pullRequests.filter((pr) => {
    const stateKey = getPullRequestStateKey(pr);

    // Explicit State filter chips take precedence over the top tab preset
    if (filters.states.length > 0) {
      if (!filters.states.includes(stateKey)) return false;
    } else if (activeTab !== 'all') {
      if (stateKey !== activeTab) return false;
    }

    if (authorSet.size > 0 && !authorSet.has(pr.user.login.toLowerCase())) {
      return false;
    }

    if (assigneeLower.length > 0) {
      const matched = assigneeLower.some((a) =>
        a === '__unassigned__'
          ? pr.assignees.length === 0
          : pr.assignees.some((u) => u.login.toLowerCase() === a)
      );
      if (!matched) return false;
    }

    if (reviewerLower.length > 0) {
      const matched = reviewerLower.some((r) =>
        r === '__none__'
          ? pr.requestedReviewers.length === 0
          : pr.requestedReviewers.some((u) => u.login.toLowerCase() === r)
      );
      if (!matched) return false;
    }

    if (labelSet.size > 0 && !pr.labels.some((l) => labelSet.has(l.toLowerCase()))) {
      return false;
    }

    if (filters.milestones.length > 0) {
      const matched = filters.milestones.some((m) =>
        m === '__none__' ? pr.milestoneNumber === null : pr.milestoneNumber === m
      );
      if (!matched) return false;
    }

    if (baseBranchSet.size > 0 && !baseBranchSet.has((pr.baseRef || '').toLowerCase())) {
      return false;
    }

    if (openedCutoffMs !== null) {
      const createdMs = Date.parse(pr.created_at);
      if (Number.isNaN(createdMs) || createdMs < openedCutoffMs) return false;
    }

    if (filters.hasLinkedIssue) {
      if ((linkedIssuesByPrKey.get(pr.id)?.length ?? 0) === 0) return false;
    }

    if (filters.hasComments) {
      const total = (pr.commentsCount ?? 0) + (pr.reviewCommentsCount ?? 0);
      if (total <= 0) return false;
    }

    if (q) {
      const matchesText =
        pr.title.toLowerCase().includes(q) ||
        `#${pr.number}`.includes(q) ||
        pr.headRef.toLowerCase().includes(q) ||
        pr.baseRef.toLowerCase().includes(q) ||
        pr.user.login.toLowerCase().includes(q) ||
        (pr.user.name?.toLowerCase().includes(q) ?? false) ||
        pr.assignees.some((a) => a.login.toLowerCase().includes(q)) ||
        pr.requestedReviewers.some((r) => r.login.toLowerCase().includes(q)) ||
        pr.labels.some((l) => l.toLowerCase().includes(q));
      if (!matchesText) return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'created':
        return b.created_at.localeCompare(a.created_at);
      case 'oldest':
        return a.created_at.localeCompare(b.created_at);
      case 'comments': {
        const ca = (a.commentsCount ?? 0) + (a.reviewCommentsCount ?? 0);
        const cb = (b.commentsCount ?? 0) + (b.reviewCommentsCount ?? 0);
        return cb - ca || b.updated_at.localeCompare(a.updated_at);
      }
      case 'number':
        return b.number - a.number;
      case 'updated':
      default:
        return b.updated_at.localeCompare(a.updated_at);
    }
  });
}
