import type { GitHubIssue, PriorityLevel, WorkflowStatus } from '../types/github';

export const PRIORITY_META: Record<
  PriorityLevel,
  { label: string; shortLabel: string; labelName: string | null; color: string }
> = {
  1: { label: 'Urgent', shortLabel: 'Urgent', labelName: 'priority:urgent', color: '#e5484d' },
  2: { label: 'High', shortLabel: 'High', labelName: 'priority:high', color: '#f76b15' },
  3: { label: 'Medium', shortLabel: 'Medium', labelName: 'priority:medium', color: '#e5b800' },
  4: { label: 'Low', shortLabel: 'Low', labelName: 'priority:low', color: '#6b7280' },
  0: { label: 'No priority', shortLabel: 'None', labelName: null, color: '#52525b' },
};

export const PRIORITY_ORDER: PriorityLevel[] = [1, 2, 3, 4, 0];

const PRIORITY_LABEL_PATTERNS: [RegExp, PriorityLevel][] = [
  [/^(priority:\s*urgent|p0|urgent|critical)$/i, 1],
  [/^(priority:\s*high|p1|high)$/i, 2],
  [/^(priority:\s*medium|p2|medium)$/i, 3],
  [/^(priority:\s*low|p3|low)$/i, 4],
];

export function isPriorityLabel(label: string): boolean {
  return PRIORITY_LABEL_PATTERNS.some(([re]) => re.test(label.trim()));
}

export function getIssuePriority(labels: string[]): PriorityLevel {
  for (const label of labels) {
    for (const [re, level] of PRIORITY_LABEL_PATTERNS) {
      if (re.test(label.trim())) return level;
    }
  }
  return 0;
}

export function applyPriorityToLabels(labels: string[], priority: PriorityLevel): string[] {
  const withoutPriority = labels.filter((l) => !isPriorityLabel(l));
  const targetLabel = PRIORITY_META[priority].labelName;
  return targetLabel ? [...withoutPriority, targetLabel] : withoutPriority;
}

export const WORKFLOW_STATUS_META: Record<
  WorkflowStatus,
  {
    label: string;
    githubState: 'open' | 'closed';
    stateReason: 'completed' | 'not_planned' | 'reopened' | null;
    statusLabel: string | null;
    color: string;
  }
> = {
  triage: {
    label: 'Triage',
    githubState: 'open',
    stateReason: 'reopened',
    statusLabel: 'status:triage',
    color: '#d97706',
  },
  backlog: {
    label: 'Backlog',
    githubState: 'open',
    stateReason: 'reopened',
    statusLabel: 'status:backlog',
    color: '#71717a',
  },
  todo: {
    label: 'Todo',
    githubState: 'open',
    stateReason: 'reopened',
    statusLabel: null,
    color: '#a1a1aa',
  },
  in_progress: {
    label: 'In Progress',
    githubState: 'open',
    stateReason: 'reopened',
    statusLabel: 'status:in-progress',
    color: '#eab308',
  },
  in_review: {
    label: 'In Review',
    githubState: 'open',
    stateReason: 'reopened',
    statusLabel: 'status:in-review',
    color: '#3b82f6',
  },
  done: {
    label: 'Done',
    githubState: 'closed',
    stateReason: 'completed',
    statusLabel: null,
    color: '#6e7bf2',
  },
  canceled: {
    label: 'Canceled',
    githubState: 'closed',
    stateReason: 'not_planned',
    statusLabel: null,
    color: '#71717a',
  },
};

export const WORKFLOW_STATUS_ORDER: WorkflowStatus[] = [
  'triage',
  'in_progress',
  'in_review',
  'todo',
  'backlog',
  'done',
  'canceled',
];

export const BOARD_STATUS_ORDER: WorkflowStatus[] = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'canceled',
];

const STATUS_LABEL_MAP: Record<string, WorkflowStatus> = {
  'status:triage': 'triage',
  'status:backlog': 'backlog',
  'status:todo': 'todo',
  'status:in-progress': 'in_progress',
  'in progress': 'in_progress',
  'status:in-review': 'in_review',
  'in review': 'in_review',
};

export function isStatusLabel(label: string): boolean {
  return label.trim().toLowerCase() in STATUS_LABEL_MAP;
}

export function getIssueWorkflowStatus(issue: Pick<GitHubIssue, 'state' | 'state_reason' | 'labels'>): WorkflowStatus {
  if (issue.state === 'closed') {
    return issue.state_reason === 'not_planned' ? 'canceled' : 'done';
  }
  for (const label of issue.labels) {
    const mapped = STATUS_LABEL_MAP[label.trim().toLowerCase()];
    if (mapped) return mapped;
  }
  return 'todo';
}

export function applyWorkflowStatusToIssue(
  labels: string[],
  status: WorkflowStatus
): {
  state: 'open' | 'closed';
  state_reason: 'completed' | 'not_planned' | 'reopened' | null;
  labels: string[];
} {
  const meta = WORKFLOW_STATUS_META[status];
  const withoutStatus = labels.filter((l) => !isStatusLabel(l));
  const nextLabels = meta.statusLabel ? [...withoutStatus, meta.statusLabel] : withoutStatus;
  return {
    state: meta.githubState,
    state_reason: meta.stateReason,
    labels: nextLabels,
  };
}

/** Filters out internal status:* and priority:* metadata labels for clean badge display */
export function getDisplayLabels(labels: string[]): string[] {
  return labels.filter((l) => !isStatusLabel(l) && !isPriorityLabel(l));
}
