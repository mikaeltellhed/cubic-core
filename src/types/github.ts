export type IssueState = 'open' | 'closed';
export type IssueStateReason = 'completed' | 'not_planned' | 'reopened' | null;
export type LockReason = 'off-topic' | 'too heated' | 'resolved' | 'spam';
export type SyncStatus = 'synced' | 'pending' | 'error';

export type PriorityLevel = 0 | 1 | 2 | 3 | 4;
// 0 = No priority, 1 = Urgent, 2 = High, 3 = Medium, 4 = Low (backed by native GitHub Priority Issue Field)

/** Native GitHub Issue Statuses (Nov 2026 planning statuses + graceful open/closed fallback) */
export type IssueNativeState =
  | 'backlog'
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'canceled';

export type GitHubIssueStatusCategory =
  | 'backlog'
  | 'planned'
  | 'started'
  | 'completed'
  | 'not_planned'
  | 'duplicate';

export interface GitHubIssueStatus {
  id?: number;
  name: string;
  category?: GitHubIssueStatusCategory;
}

/** Visual icon variants used for native GitHub Issue Statuses & Projects v2 Status columns */
export type StatusIconKind =
  | 'open'
  | 'triage'
  | 'backlog'
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'canceled';

export type IssueFieldDataType = 'text' | 'date' | 'number' | 'single_select' | 'multi_select';

export interface GitHubIssueType {
  id: string; // `${ownerLogin.toLowerCase()}::${name.toLowerCase()}`
  githubId?: number;
  nodeId?: string;
  ownerLogin: string;
  name: string;
  description?: string;
  color?: string;
  isEnabled?: boolean;
}

export interface IssueFieldOption {
  id: number;
  name: string;
  description?: string;
  color?: string;
  priority?: number;
}

export interface GitHubIssueFieldDef {
  id: string; // `${ownerLogin.toLowerCase()}::${fieldId}`
  fieldId: number;
  nodeId?: string;
  ownerLogin: string;
  ownerType: 'Organization' | 'User';
  name: string;
  description?: string;
  dataType: IssueFieldDataType;
  options?: IssueFieldOption[];
}

export interface IssueFieldValueEntry {
  fieldId: number;
  fieldName: string;
  dataType: IssueFieldDataType;
  value: string | number | string[] | null;
  optionId?: number;
  optionColor?: string;
}

export interface LinkedPullRequest {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  isDraft?: boolean;
  url: string;
  repoFullName?: string;
  authorLogin?: string;
  authorAvatarUrl?: string;
}

export type PullRequestState = 'open' | 'closed' | 'merged';

export interface GitHubPullRequest {
  id: string; // `${repoFullName}!${number}`
  githubId?: number;
  nodeId?: string;
  repoFullName: string;
  number: number;
  title: string;
  body: string;
  state: PullRequestState;
  isDraft: boolean;
  locked: boolean;
  user: GitHubUser;
  assignees: GitHubUser[];
  requestedReviewers: GitHubUser[];
  labels: string[];
  milestoneNumber: number | null;
  headRef: string;
  headSha?: string;
  baseRef: string;
  baseSha?: string;
  mergedAt: string | null;
  mergedBy?: GitHubUser | null;
  mergeableState?: string | null;
  commentsCount: number;
  reviewCommentsCount?: number;
  commitsCount?: number;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  html_url: string;
  detailsLoadedAt?: string;
  commentsLoadedAt?: string;
  timelineLoadedAt?: string;
  lastAccessedAt?: number;
  syncStatus: SyncStatus;
}

export interface GitHubPullReview {
  id: string; // `${prKey}#rev-${githubId}`
  githubId: number;
  prKey: string;
  repoFullName: string;
  prNumber: number;
  user: GitHubUser;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING' | string;
  body: string;
  submitted_at: string;
  html_url: string;
}

export interface GitHubPullReviewComment {
  id: string; // `${prKey}#rc-${githubId}`
  githubId: number;
  prKey: string;
  repoFullName: string;
  prNumber: number;
  user: GitHubUser;
  body: string;
  path: string;
  line?: number | null;
  originalLine?: number | null;
  diffHunk?: string;
  inReplyToId?: number | null;
  created_at: string;
  updated_at: string;
  html_url: string;
}

export interface GitHubDiscussionCategory {
  id: string; // GraphQL node ID
  name: string;
  slug: string;
  emoji?: string;
  description?: string;
  isAnswerable?: boolean;
}

export interface GitHubDiscussion {
  id: string; // `${repoFullName}~${number}`
  nodeId: string; // GraphQL Discussion node ID
  repoFullName: string;
  repositoryId?: string;
  number: number;
  title: string;
  body: string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
  categoryEmoji?: string;
  author: GitHubUser | null;
  labels: { name: string; color: string }[];
  pinned: boolean;
  closed: boolean;
  locked: boolean;
  commentsCount: number;
  upvoteCount?: number;
  reactionsCount?: number;
  viewerCanUpdate?: boolean;
  viewerCanDelete?: boolean;
  isCubicReport: boolean;
  createdAt: string;
  updatedAt: string;
  url: string;
  commentsLoadedAt?: number;
  lastAccessedAt?: number;
}

export interface GitHubDiscussionComment {
  id: string; // GraphQL comment node ID
  discussionKey: string;
  repoFullName: string;
  parentCommentId?: string | null;
  author: GitHubUser | null;
  body: string;
  isAnswer?: boolean;
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface ReportBlobRecord {
  id: string; // `${repoFullName.toLowerCase()}@${sha}`
  repoFullName: string;
  path: string;
  sha: string;
  content: string;
  sizeBytes: number;
  fetchedAt: number;
  lastAccessedAt: number;
}

export interface ReportDataTokenRecord {
  repoFullName: string; // lowercase `owner/repo`
  token: string;
  label?: string;
  addedAt: number;
}

/** Explicit user approval allowing reports in `reportRepo` to fetch data from a different `dataRepo` */
export interface ReportSourceGrantRecord {
  key: string; // `${reportRepo.toLowerCase()}->${dataRepo.toLowerCase()}`
  reportRepo: string; // lowercase `owner/repo`
  dataRepo: string; // lowercase `owner/repo`
  grantedAt: number;
}

export type ReactionContent =
  | '+1'
  | '-1'
  | 'laugh'
  | 'confused'
  | 'heart'
  | 'hooray'
  | 'rocket'
  | 'eyes';

export const REACTION_LIST: { content: ReactionContent; emoji: string; label: string }[] = [
  { content: '+1', emoji: '👍', label: 'Thumbs up' },
  { content: '-1', emoji: '👎', label: 'Thumbs down' },
  { content: 'laugh', emoji: '😄', label: 'Laugh' },
  { content: 'hooray', emoji: '🎉', label: 'Hooray' },
  { content: 'confused', emoji: '😕', label: 'Confused' },
  { content: 'heart', emoji: '❤️', label: 'Heart' },
  { content: 'rocket', emoji: '🚀', label: 'Rocket' },
  { content: 'eyes', emoji: '👀', label: 'Eyes' },
];

export interface ReactionSummary {
  '+1': number;
  '-1': number;
  laugh: number;
  confused: number;
  heart: number;
  hooray: number;
  rocket: number;
  eyes: number;
  total_count: number;
  viewerReactions: ReactionContent[];
  viewerReactionIds?: Partial<Record<ReactionContent, number>>;
}

export function emptyReactions(): ReactionSummary {
  return {
    '+1': 0,
    '-1': 0,
    laugh: 0,
    confused: 0,
    heart: 0,
    hooray: 0,
    rocket: 0,
    eyes: 0,
    total_count: 0,
    viewerReactions: [],
    viewerReactionIds: {},
  };
}

export interface GitHubUser {
  id: number;
  login: string;
  name?: string;
  avatar_url: string;
  html_url: string;
}

export interface RepoRecord {
  fullName: string; // owner/repo
  owner: string;
  name: string;
  description: string;
  private: boolean;
  defaultBranch: string;
  openIssuesCount: number;
  html_url: string;
  isDemo: boolean;
  readOnly?: boolean;
  etagIssues?: string;
  etagLabels?: string;
  etagMilestones?: string;
  etagCollaborators?: string;
  lastSyncedAt?: string;
  lastFullSyncAt?: string;
  cacheHits304: number;
  addedAt: string;
  /** Smart windowed caching cursors & completeness metadata */
  issuesClosedEndCursor?: string | null;
  issuesClosedPage?: number;
  issuesClosedOldestAt?: string | null;
  issuesClosedComplete?: boolean;
  totalClosedIssuesCount?: number;
  prsClosedEndCursor?: string | null;
  prsClosedPage?: number;
  prsClosedOldestAt?: string | null;
  prsClosedComplete?: boolean;
  totalClosedPrsCount?: number;
}

export interface GitHubLabel {
  id: string; // `${repoFullName}::${name.toLowerCase()}`
  repoFullName: string;
  githubId?: number;
  name: string;
  color: string; // 6-char hex without '#'
  description: string;
  syncStatus: SyncStatus;
}

export interface GitHubMilestone {
  id: string; // `${repoFullName}::m::${number}`
  repoFullName: string;
  number: number;
  title: string;
  description: string;
  state: 'open' | 'closed';
  open_issues: number;
  closed_issues: number;
  due_on: string | null;
  created_at: string;
  updated_at: string;
  html_url: string;
  syncStatus: SyncStatus;
}

export interface SubIssuesSummary {
  total: number;
  completed: number;
  percentCompleted: number;
}

export type ProjectFieldDataType = 'SINGLE_SELECT' | 'DATE' | 'TEXT' | 'NUMBER' | 'ITERATION' | 'OTHER';

export interface ProjectFieldOption {
  id: string;
  name: string;
  color?: string;
  description?: string;
}

export interface ProjectIterationOption {
  id: string;
  title: string;
  startDate: string;
  duration: number;
}

export interface ProjectFieldDef {
  id: string;
  name: string;
  dataType: ProjectFieldDataType;
  options?: ProjectFieldOption[];
  iterations?: ProjectIterationOption[];
}

export interface GitHubProject {
  id: string; // GraphQL node ID (PVT_...) or local temp ID
  number: number;
  ownerLogin: string;
  ownerType: 'Organization' | 'User';
  ownerId: string;
  ownerAvatarUrl?: string;
  title: string;
  shortDescription: string;
  readme: string;
  closed: boolean;
  url: string;
  fields: ProjectFieldDef[];
  totalItemsCount: number;
  updatedAt: string;
  lastSyncedAt?: string;
  syncStatus: SyncStatus;
}

export interface GitHubProjectItem {
  id: string; // GraphQL node ID (PVTI_...) or local temp ID
  projectId: string;
  issueKey: string; // `${repoFullName}#${issueNumber}`
  issueNodeId?: string;
  repoFullName: string;
  issueNumber: number;
  statusValue?: string | null;
  statusOptionId?: string | null;
  priorityValue?: string | null;
  priorityOptionId?: string | null;
  startDate?: string | null;
  targetDate?: string | null;
  iterationTitle?: string | null;
  iterationId?: string | null;
  fieldValues: Record<string, string>;
  updatedAt: string;
  ackedAt?: number;
  syncStatus: SyncStatus;
}

export interface GitHubIssue {
  id: string; // `${repoFullName}#${number}` (negative number for local temp issues)
  githubId?: number;
  nodeId?: string;
  repoFullName: string;
  number: number;
  title: string;
  body: string;
  state: IssueState;
  state_reason: IssueStateReason;
  locked: boolean;
  active_lock_reason: LockReason | null;
  user: GitHubUser;
  assignees: GitHubUser[];
  labels: string[]; // label names
  milestoneNumber: number | null;
  issueStatus?: GitHubIssueStatus | null;
  issueType?: { id?: number; name: string; color?: string } | null;
  issueFieldValues?: IssueFieldValueEntry[];
  issueFieldsLoadedAt?: string;
  linkedPullRequests?: LinkedPullRequest[];
  parentIssueKey?: string | null; // `${repoFullName}#${parentNumber}`
  parentIssueNumber?: number | null;
  subIssuesSummary?: SubIssuesSummary;
  subIssuesLoadedAt?: string;
  commentsCount: number;
  reactions: ReactionSummary;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  html_url: string;
  commentsLoadedAt?: string;
  timelineLoadedAt?: string;
  lastAccessedAt?: number;
  serverUpdatedAt?: string;
  ackedAt?: number;
  syncStatus: SyncStatus;
  lastSyncError?: string;
  localUpdatedAt: string;
}

export interface GitHubComment {
  id: string; // `${repoFullName}#c-${githubId}` or temp id
  githubId?: number;
  repoFullName: string;
  issueKey: string;
  issueNumber: number;
  user: GitHubUser;
  body: string;
  reactions: ReactionSummary;
  created_at: string;
  updated_at: string;
  html_url: string;
  syncStatus: SyncStatus;
}

export interface GitHubTimelineEvent {
  id: string;
  repoFullName: string;
  issueKey: string;
  event: string;
  actor: GitHubUser;
  created_at: string;
  local?: boolean;
  label?: { name: string; color: string };
  assignee?: GitHubUser;
  milestone?: { title: string };
  rename?: { from: string; to: string };
  lock_reason?: string | null;
  state_reason?: IssueStateReason;
  commit_id?: string;
  source?: {
    issue?: {
      number: number;
      title: string;
      state: string;
      isPullRequest?: boolean;
      isDraft?: boolean;
      merged?: boolean;
      html_url: string;
    };
  };
}

export interface CollaboratorRecord {
  id: string; // `${repoFullName}::${login.toLowerCase()}`
  repoFullName: string;
  user: GitHubUser;
}

export type MutationOp =
  | 'create_issue'
  | 'update_issue'
  | 'update_issue_fields'
  | 'lock_issue'
  | 'unlock_issue'
  | 'add_sub_issue'
  | 'remove_sub_issue'
  | 'create_comment'
  | 'update_comment'
  | 'delete_comment'
  | 'toggle_issue_reaction'
  | 'toggle_comment_reaction'
  | 'create_label'
  | 'update_label'
  | 'delete_label'
  | 'create_milestone'
  | 'update_milestone'
  | 'delete_milestone'
  | 'create_project'
  | 'update_project'
  | 'add_issue_to_project'
  | 'remove_issue_from_project'
  | 'update_project_item_field';

export interface MutationRecord {
  id: string;
  actorId?: number; // Verified GitHub user ID that created this mutation
  repoFullName: string;
  entityType: 'issue' | 'comment' | 'label' | 'milestone' | 'reaction' | 'sub_issue' | 'project' | 'project_item';
  entityKey: string;
  op: MutationOp;
  payload: Record<string, unknown>;
  affectedKeys?: string[];
  dirtyFields?: string[];
  labelDelta?: { add: string[]; remove: string[] };
  assigneeDelta?: { add: GitHubUser[]; remove: string[] };
  base?: Record<string, unknown>;
  attemptStartedAt?: number;
  description: string;
  status: 'pending' | 'syncing' | 'error' | 'conflict';
  retries: number;
  lastError?: string;
  errorCode?: 'FORBIDDEN' | 'INSUFFICIENT_SCOPES' | 'UNAUTHORIZED' | 'ERROR';
  helpUrl?: string;
  createdAt: string;
  nextRetryAt?: number;
}

export type SyncMode = 'burst' | 'active' | 'idle' | 'slow' | 'sleeping' | 'hidden' | 'offline';

export interface HttpCacheRecord {
  key: string; // `${actorId}:${mapperVersion}:${canonicalUrl}`
  scope:
    | 'repo_issues'
    | 'repo_pulls'
    | 'repo_contents'
    | 'issue'
    | 'pull_detail'
    | 'pull_reviews'
    | 'issue_fields'
    | 'timeline'
    | 'comments'
    | 'sub_issues'
    | 'labels'
    | 'milestones';
  repoFullName?: string;
  url: string;
  etag?: string;
  lastModified?: string;
  watermark?: string; // server max updated_at
  lastPage?: number;
  nextUrl?: string | null;
  checkedAt: number;
  changedAt?: number;
}

export interface RateBudgetRecord {
  resource: 'core' | 'graphql';
  limit: number;
  remaining: number;
  resetAt: number; // epoch ms
  observedAt: number;
  pausedUntil?: number;
  penaltyCount: number;
  pollIntervalSec?: number;
}

export interface SyncLeaseRecord {
  name: string;
  owner: string;
  epoch: number;
  expiresAt: number;
}

export interface SavedView {
  id: string;
  name: string;
  icon: string;
  repoFullName: string | 'all';
  filters: IssueFilterState;
  display: DisplayOptions;
  createdAt: string;
}

export interface IssueFilterState {
  search: string;
  statuses: IssueNativeState[];
  states: ('open' | 'closed' | 'completed' | 'not_planned')[];
  types: string[];
  priorities: PriorityLevel[];
  labels: string[];
  assignees: string[]; // '__unassigned__' or login
  authors: string[];
  milestones: (number | '__none__')[];
  locked?: boolean | null;
  hasComments?: boolean | null;
}

export type GroupByOption =
  | 'state'
  | 'type'
  | 'priority'
  | 'assignee'
  | 'milestone'
  | 'label'
  | 'repo'
  | 'none';

export type OrderByOption = 'updated' | 'created' | 'priority' | 'comments' | 'number';

export interface DisplayOptions {
  layout: 'list' | 'board';
  groupBy: GroupByOption;
  orderBy: OrderByOption;
  orderDir: 'asc' | 'desc';
  showClosed: boolean;
  showSubIssues: boolean;
  showProject: boolean;
  showPullRequests?: boolean;
  showType: boolean;
  showId: boolean;
  showPriority: boolean;
  showLabels: boolean;
  showMilestone: boolean;
  showAssignee: boolean;
  showComments: boolean;
  showReactions: boolean;
  showUpdated: boolean;
  showTasks: boolean;
}

export interface ReadStateRecord {
  issueKey: string;
  lastReadAt: string;
  dismissed?: boolean;
  snoozedUntil?: string;
}

export interface DraftRecord {
  key: string; // 'new-issue' or `comment::${issueKey}`
  title?: string;
  body: string;
  labels?: string[];
  assignees?: string[];
  milestoneNumber?: number | null;
  projectId?: string | null;
  issueType?: string | null;
  nativeState?: IssueNativeState;
  updatedAt: string;
}

export interface GitHubAccountOwner {
  login: string;
  type: 'Organization' | 'User';
  avatarUrl?: string;
  nodeId?: string;
  installationId?: number;
  hasProjectsPermission?: boolean;
  projectsPermission?: 'read' | 'write' | 'none';
}

export type WorkspaceNavItemKey =
  | 'all_issues'
  | 'pull_requests'
  | 'reports'
  | 'projects'
  | 'milestones'
  | 'labels';

export type RepoNavItemKey =
  | 'issues'
  | 'pull_requests'
  | 'reports'
  | 'milestones'
  | 'projects';

export interface SidebarConfig {
  /** Workspace-level nav items hidden from the sidebar */
  hiddenWorkspaceItems?: WorkspaceNavItemKey[];
  /** Default repo-level nav items hidden across all repositories */
  hiddenRepoDefaults?: RepoNavItemKey[];
  /** Per-repo overrides keyed by lowercase `owner/repo` */
  repoHiddenOverrides?: Record<string, RepoNavItemKey[]>;
}

export interface AppSettings {
  id: 'singleton';
  githubClientId?: string;
  githubToken: string;
  /** Account-bound marker persisted when a forbidden PAT is cleared before OAuth migration completes */
  disabledPatOwnerId?: number | null;
  viewer: GitHubUser | null;
  activeOrg: string | 'all';
  knownOrgs?: GitHubAccountOwner[];
  activeRepo: string | 'all';
  theme: 'dark' | 'light' | 'system';
  offlineMode: boolean;
  livePollingEnabled?: boolean;
  syncIntervalMs: number;
  /** Smart caching window for closed issues & merged/closed PRs (days) */
  cacheWindowDays?: 30 | 90 | 180;
  /** Max recently-accessed issues whose comments/timeline are retained in IndexedDB */
  detailCacheMaxEntities?: number;
  /** Custom visibility preferences for Workspace and per-repository sidebar items */
  sidebarConfig?: SidebarConfig;
  rateLimitRemaining: number | null;
  rateLimitLimit: number | null;
  rateLimitReset: number | null;
}

export const DEFAULT_FILTERS: IssueFilterState = {
  search: '',
  statuses: [],
  states: [],
  types: [],
  priorities: [],
  labels: [],
  assignees: [],
  authors: [],
  milestones: [],
  locked: null,
  hasComments: null,
};

export const DEFAULT_DISPLAY: DisplayOptions = {
  layout: 'list',
  groupBy: 'state',
  orderBy: 'updated',
  orderDir: 'desc',
  showClosed: true,
  showSubIssues: true,
  showProject: true,
  showPullRequests: true,
  showType: true,
  showId: true,
  showPriority: true,
  showLabels: true,
  showMilestone: true,
  showAssignee: true,
  showComments: true,
  showReactions: false,
  showUpdated: true,
  showTasks: true,
};
