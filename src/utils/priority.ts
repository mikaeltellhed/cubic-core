import type {
  GitHubIssue,
  GitHubIssueStatus,
  GitHubIssueStatusCategory,
  IssueNativeState,
  PriorityLevel,
  StatusIconKind,
} from '../types/github';

export const PRIORITY_META: Record<
  PriorityLevel,
  { label: string; shortLabel: string; color: string }
> = {
  1: { label: 'Urgent', shortLabel: 'Urgent', color: '#e5484d' },
  2: { label: 'High', shortLabel: 'High', color: '#f76b15' },
  3: { label: 'Medium', shortLabel: 'Medium', color: '#e5b800' },
  4: { label: 'Low', shortLabel: 'Low', color: '#6b7280' },
  0: { label: 'No priority', shortLabel: 'None', color: '#52525b' },
};

export const PRIORITY_ORDER: PriorityLevel[] = [1, 2, 3, 4, 0];

/** Maps a native GitHub Issue Field Priority option name (e.g. "Urgent", "High", "P0") to a PriorityLevel */
export function parsePriorityName(name?: string | null): PriorityLevel {
  const lower = (name ?? '').trim().toLowerCase();
  if (!lower) return 0;
  if (lower === 'urgent' || lower === 'critical' || lower === 'p0' || lower.includes('urgent')) return 1;
  if (lower === 'high' || lower === 'p1' || lower.includes('high')) return 2;
  if (lower === 'medium' || lower === 'normal' || lower === 'p2' || lower.includes('medium')) return 3;
  if (lower === 'low' || lower === 'p3' || lower.includes('low')) return 4;
  return 0;
}

const priorityCache = new WeakMap<object, { vals: unknown; level: PriorityLevel }>();

/** Reads Priority purely from GitHub's native Issue Field ("Priority") — zero label hacks */
export function getIssuePriority(issue: Pick<GitHubIssue, 'issueFieldValues'>): PriorityLevel {
  const vals = issue.issueFieldValues;
  if (!vals || vals.length === 0) return 0;
  const cached = priorityCache.get(issue);
  if (cached && cached.vals === vals) return cached.level;
  let level: PriorityLevel = 0;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (v.fieldName.toLowerCase() === 'priority') {
      if (v.value !== null && v.value !== undefined) {
        level = parsePriorityName(String(v.value));
      }
      break;
    }
  }
  priorityCache.set(issue, { vals, level });
  return level;
}

export const NATIVE_STATE_META: Record<
  IssueNativeState,
  {
    label: string;
    githubName: string;
    category: GitHubIssueStatusCategory;
    githubState: 'open' | 'closed';
    stateReason: 'completed' | 'not_planned' | 'reopened' | null;
    iconKind: StatusIconKind;
    color: string;
  }
> = {
  in_progress: {
    label: 'In progress',
    githubName: 'In progress',
    category: 'started',
    githubState: 'open',
    stateReason: null,
    iconKind: 'in_progress',
    color: '#e5b800',
  },
  in_review: {
    label: 'In review',
    githubName: 'In review',
    category: 'started',
    githubState: 'open',
    stateReason: null,
    iconKind: 'in_review',
    color: '#26b5ce',
  },
  todo: {
    label: 'Todo',
    githubName: 'Todo',
    category: 'planned',
    githubState: 'open',
    stateReason: null,
    iconKind: 'todo',
    color: '#71717a',
  },
  backlog: {
    label: 'Backlog',
    githubName: 'Backlog',
    category: 'backlog',
    githubState: 'open',
    stateReason: null,
    iconKind: 'backlog',
    color: '#52525b',
  },
  done: {
    label: 'Done',
    githubName: 'Done',
    category: 'completed',
    githubState: 'closed',
    stateReason: 'completed',
    iconKind: 'done',
    color: '#6e7bf2',
  },
  canceled: {
    label: 'Not planned',
    githubName: 'Not planned',
    category: 'not_planned',
    githubState: 'closed',
    stateReason: 'not_planned',
    iconKind: 'canceled',
    color: '#71717a',
  },
};

/** List grouping order: active work at top, then planned, backlog, and closed */
export const NATIVE_STATE_ORDER: IssueNativeState[] = [
  'in_progress',
  'in_review',
  'todo',
  'backlog',
  'done',
  'canceled',
];

/** Board column order matching GitHub Repository Boards (left to right) */
export const BOARD_NATIVE_STATE_ORDER: IssueNativeState[] = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'canceled',
];

/** Maps a native GitHub Issue Status object (`.status`) to our canonical IssueNativeState */
export function parseGitHubIssueStatus(status?: GitHubIssueStatus | null): IssueNativeState | null {
  if (!status?.name) return null;
  const lower = status.name.trim().toLowerCase();
  if (lower === 'in progress' || lower === 'in_progress') return 'in_progress';
  if (lower === 'in review' || lower === 'in_review') return 'in_review';
  if (lower === 'todo') return 'todo';
  if (lower === 'backlog' || lower === 'draft') return 'backlog';
  if (lower === 'done' || lower === 'completed') return 'done';
  if (lower === 'not planned' || lower === 'not_planned' || lower === 'duplicate') return 'canceled';

  switch (status.category) {
    case 'started':
      return 'in_progress';
    case 'planned':
      return 'todo';
    case 'backlog':
      return 'backlog';
    case 'completed':
      return 'done';
    case 'not_planned':
    case 'duplicate':
      return 'canceled';
    default:
      return null;
  }
}

const nativeStateCache = new WeakMap<
  object,
  { state: string; reason: unknown; status: unknown; result: IssueNativeState }
>();

/**
 * Resolves native GitHub Issue Status directly from GitHub's `.status` field,
 * falling back cleanly to `state` + `state_reason` for repos where Issue Statuses are not enabled.
 * Zero label hacks!
 */
export function getIssueNativeState(
  issue: Pick<GitHubIssue, 'state' | 'state_reason' | 'issueStatus'>
): IssueNativeState {
  const cached = nativeStateCache.get(issue);
  if (
    cached &&
    cached.state === issue.state &&
    cached.reason === issue.state_reason &&
    cached.status === issue.issueStatus
  ) {
    return cached.result;
  }

  const fromStatus = parseGitHubIssueStatus(issue.issueStatus);
  const result: IssueNativeState = fromStatus
    ? fromStatus
    : issue.state === 'closed'
      ? issue.state_reason === 'not_planned'
        ? 'canceled'
        : 'done'
      : 'todo';

  nativeStateCache.set(issue, {
    state: issue.state,
    reason: issue.state_reason,
    status: issue.issueStatus,
    result,
  });
  return result;
}

export function applyNativeStateToIssue(nextState: IssueNativeState): {
  state: 'open' | 'closed';
  state_reason: 'completed' | 'not_planned' | 'reopened' | null;
  issueStatus: GitHubIssueStatus;
} {
  const meta = NATIVE_STATE_META[nextState];
  return {
    state: meta.githubState,
    state_reason: meta.stateReason,
    issueStatus: {
      name: meta.githubName,
      category: meta.category,
    },
  };
}

/** Maps GitHub's named palette colors (Issue Types & Issue Field options) to crisp hex values */
export function githubColorToHex(color?: string | null): string {
  const lower = (color ?? '').trim().toLowerCase();
  switch (lower) {
    case 'red':
      return '#e5484d';
    case 'orange':
      return '#f76b15';
    case 'yellow':
      return '#e5b800';
    case 'green':
      return '#22c55e';
    case 'blue':
      return '#3b82f6';
    case 'purple':
      return '#8b5cf6';
    case 'pink':
      return '#ec4899';
    case 'gray':
    case 'grey':
      return '#71717a';
    default:
      if (/^#?[0-9a-f]{6}$/i.test(lower)) return lower.startsWith('#') ? lower : `#${lower}`;
      return '#6e7bf2';
  }
}

/** Maps a GitHub Project v2 Status option name to a clean visual StatusIcon variant */
export function projectStatusNameToIconKind(name?: string | null): StatusIconKind {
  const lower = (name ?? '').trim().toLowerCase();
  if (!lower) return 'backlog';
  if (lower.includes('done') || lower.includes('complete') || lower.includes('shipped')) return 'done';
  if (lower.includes('cancel') || lower.includes("won't") || lower.includes('wont') || lower.includes('not planned') || lower.includes('duplicate')) return 'canceled';
  if (lower.includes('review') || lower.includes('qa') || lower.includes('verify')) return 'in_review';
  if (lower.includes('progress') || lower.includes('doing') || lower.includes('active')) return 'in_progress';
  if (lower.includes('triage')) return 'triage';
  if (lower.includes('backlog') || lower.includes('draft') || lower.includes('icebox')) return 'backlog';
  return 'todo';
}
