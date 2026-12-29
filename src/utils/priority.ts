import type { GitHubIssue, IssueNativeState, PriorityLevel, StatusIconKind } from '../types/github';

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

/** Reads Priority purely from GitHub's native Issue Field ("Priority") — zero label hacks */
export function getIssuePriority(issue: Pick<GitHubIssue, 'issueFieldValues'>): PriorityLevel {
  const vals = issue.issueFieldValues;
  if (!vals || vals.length === 0) return 0;
  const field = vals.find((v) => v.fieldName.toLowerCase() === 'priority');
  if (!field || field.value === null || field.value === undefined) return 0;
  return parsePriorityName(String(field.value));
}

export const NATIVE_STATE_META: Record<
  IssueNativeState,
  {
    label: string;
    githubState: 'open' | 'closed';
    stateReason: 'completed' | 'not_planned' | 'reopened' | null;
    iconKind: StatusIconKind;
    color: string;
  }
> = {
  open: {
    label: 'Open',
    githubState: 'open',
    stateReason: 'reopened',
    iconKind: 'open',
    color: '#22c55e',
  },
  done: {
    label: 'Completed',
    githubState: 'closed',
    stateReason: 'completed',
    iconKind: 'done',
    color: '#6e7bf2',
  },
  canceled: {
    label: 'Not planned',
    githubState: 'closed',
    stateReason: 'not_planned',
    iconKind: 'canceled',
    color: '#71717a',
  },
};

export const NATIVE_STATE_ORDER: IssueNativeState[] = ['open', 'done', 'canceled'];

/** Pure native GitHub issue state derived exclusively from `state` and `state_reason` */
export function getIssueNativeState(
  issue: Pick<GitHubIssue, 'state' | 'state_reason'>
): IssueNativeState {
  if (issue.state === 'closed') {
    return issue.state_reason === 'not_planned' ? 'canceled' : 'done';
  }
  return 'open';
}

export function applyNativeStateToIssue(nextState: IssueNativeState): {
  state: 'open' | 'closed';
  state_reason: 'completed' | 'not_planned' | 'reopened' | null;
} {
  const meta = NATIVE_STATE_META[nextState];
  return {
    state: meta.githubState,
    state_reason: meta.stateReason,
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
  if (lower.includes('cancel') || lower.includes("won't") || lower.includes('wont')) return 'canceled';
  if (lower.includes('review') || lower.includes('qa') || lower.includes('verify')) return 'in_review';
  if (lower.includes('progress') || lower.includes('doing') || lower.includes('active')) return 'in_progress';
  if (lower.includes('triage')) return 'triage';
  if (lower.includes('backlog') || lower.includes('icebox')) return 'backlog';
  return 'todo';
}
