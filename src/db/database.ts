import Dexie, { type EntityTable } from 'dexie';
import type {
  AppSettings,
  CollaboratorRecord,
  DraftRecord,
  GitHubComment,
  GitHubDiscussion,
  GitHubDiscussionComment,
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubPullRequest,
  GitHubPullReview,
  GitHubPullReviewComment,
  GitHubTimelineEvent,
  HttpCacheRecord,
  MutationRecord,
  RateBudgetRecord,
  ReadStateRecord,
  RepoRecord,
  ReportBlobRecord,
  ReportDataTokenRecord,
  ReportSourceGrantRecord,
  SavedView,
  SyncLeaseRecord,
} from '../types/github';

export class CubicDatabase extends Dexie {
  repos!: EntityTable<RepoRecord, 'fullName'>;
  issues!: EntityTable<GitHubIssue, 'id'>;
  comments!: EntityTable<GitHubComment, 'id'>;
  timeline!: EntityTable<GitHubTimelineEvent, 'id'>;
  labels!: EntityTable<GitHubLabel, 'id'>;
  milestones!: EntityTable<GitHubMilestone, 'id'>;
  issueTypes!: EntityTable<GitHubIssueType, 'id'>;
  issueFields!: EntityTable<GitHubIssueFieldDef, 'id'>;
  projects!: EntityTable<GitHubProject, 'id'>;
  projectItems!: EntityTable<GitHubProjectItem, 'id'>;
  pullRequests!: EntityTable<GitHubPullRequest, 'id'>;
  pullReviews!: EntityTable<GitHubPullReview, 'id'>;
  pullReviewComments!: EntityTable<GitHubPullReviewComment, 'id'>;
  discussions!: EntityTable<GitHubDiscussion, 'id'>;
  discussionComments!: EntityTable<GitHubDiscussionComment, 'id'>;
  reportBlobs!: EntityTable<ReportBlobRecord, 'id'>;
  reportDataTokens!: EntityTable<ReportDataTokenRecord, 'repoFullName'>;
  reportSourceGrants!: EntityTable<ReportSourceGrantRecord, 'key'>;
  collaborators!: EntityTable<CollaboratorRecord, 'id'>;
  mutations!: EntityTable<MutationRecord, 'id'>;
  savedViews!: EntityTable<SavedView, 'id'>;
  readState!: EntityTable<ReadStateRecord, 'issueKey'>;
  drafts!: EntityTable<DraftRecord, 'key'>;
  settings!: EntityTable<AppSettings, 'id'>;
  httpCache!: EntityTable<HttpCacheRecord, 'key'>;
  rateBudgets!: EntityTable<RateBudgetRecord, 'resource'>;
  syncLeases!: EntityTable<SyncLeaseRecord, 'name'>;

  constructor(name = 'CubicIssueTrackerDB') {
    super(name);

    this.version(1).stores({
      repos: 'fullName, isDemo, lastSyncedAt',
      issues:
        'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, syncStatus, [repoFullName+state], [repoFullName+number]',
      comments: 'id, repoFullName, issueKey, issueNumber, created_at, syncStatus',
      timeline: 'id, repoFullName, issueKey, created_at',
      labels: 'id, repoFullName, name, syncStatus',
      milestones: 'id, repoFullName, number, state, syncStatus',
      collaborators: 'id, repoFullName',
      mutations: 'id, repoFullName, entityKey, status, createdAt',
      savedViews: 'id, repoFullName, createdAt',
      readState: 'issueKey, lastReadAt',
      drafts: 'key, updatedAt',
      settings: 'id',
    });

    this.version(2).stores({
      repos: 'fullName, isDemo, lastSyncedAt',
      issues:
        'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, parentIssueKey, syncStatus, [repoFullName+state], [repoFullName+number]',
      comments: 'id, repoFullName, issueKey, issueNumber, created_at, syncStatus',
      timeline: 'id, repoFullName, issueKey, created_at',
      labels: 'id, repoFullName, name, syncStatus',
      milestones: 'id, repoFullName, number, state, syncStatus',
      projects: 'id, ownerLogin, number, closed, updatedAt',
      projectItems: 'id, projectId, issueKey, [projectId+issueKey]',
      collaborators: 'id, repoFullName',
      mutations: 'id, repoFullName, entityKey, status, createdAt',
      savedViews: 'id, repoFullName, createdAt',
      readState: 'issueKey, lastReadAt',
      drafts: 'key, updatedAt',
      settings: 'id',
    });

    this.version(3)
      .stores({
        repos: 'fullName, isDemo, lastSyncedAt',
        issues:
          'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, parentIssueKey, syncStatus, [repoFullName+state], [repoFullName+number]',
        comments: 'id, repoFullName, issueKey, issueNumber, created_at, syncStatus',
        timeline: 'id, repoFullName, issueKey, created_at',
        labels: 'id, repoFullName, name, syncStatus',
        milestones: 'id, repoFullName, number, state, syncStatus',
        projects: 'id, ownerLogin, number, closed, updatedAt',
        projectItems: 'id, projectId, issueKey, [projectId+issueKey]',
        collaborators: 'id, repoFullName',
        mutations: 'id, repoFullName, entityKey, status, createdAt, *affectedKeys',
        savedViews: 'id, repoFullName, createdAt',
        readState: 'issueKey, lastReadAt',
        drafts: 'key, updatedAt',
        settings: 'id',
        httpCache: 'key, scope, repoFullName, checkedAt',
        rateBudgets: 'resource',
        syncLeases: 'name, expiresAt',
      })
      .upgrade(async (tx) => {
        await tx.table('timeline').clear();
        await tx
          .table('issues')
          .toCollection()
          .modify((issue: GitHubIssue) => {
            issue.timelineLoadedAt = undefined;
            if (!issue.serverUpdatedAt) issue.serverUpdatedAt = issue.updated_at;
          });
      });

    this.version(4).stores({
      repos: 'fullName, isDemo, lastSyncedAt',
      issues:
        'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, parentIssueKey, syncStatus, [repoFullName+state], [repoFullName+number]',
      comments: 'id, repoFullName, issueKey, issueNumber, created_at, syncStatus',
      timeline: 'id, repoFullName, issueKey, created_at',
      labels: 'id, repoFullName, name, syncStatus',
      milestones: 'id, repoFullName, number, state, syncStatus',
      issueTypes: 'id, ownerLogin, name',
      issueFields: 'id, ownerLogin, fieldId, name',
      projects: 'id, ownerLogin, number, closed, updatedAt',
      projectItems: 'id, projectId, issueKey, [projectId+issueKey]',
      collaborators: 'id, repoFullName',
      mutations: 'id, repoFullName, entityKey, status, createdAt, *affectedKeys',
      savedViews: 'id, repoFullName, createdAt',
      readState: 'issueKey, lastReadAt',
      drafts: 'key, updatedAt',
      settings: 'id',
      httpCache: 'key, scope, repoFullName, checkedAt',
      rateBudgets: 'resource',
      syncLeases: 'name, expiresAt',
    });

    this.version(5).stores({
      repos: 'fullName, isDemo, lastSyncedAt',
      issues:
        'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, parentIssueKey, syncStatus, [repoFullName+state], [repoFullName+number]',
      comments: 'id, repoFullName, issueKey, issueNumber, created_at, syncStatus',
      timeline: 'id, repoFullName, issueKey, created_at',
      labels: 'id, repoFullName, name, syncStatus',
      milestones: 'id, repoFullName, number, state, syncStatus',
      issueTypes: 'id, ownerLogin, name',
      issueFields: 'id, ownerLogin, fieldId, name',
      projects: 'id, ownerLogin, number, closed, updatedAt',
      projectItems: 'id, projectId, issueKey, [projectId+issueKey]',
      pullRequests:
        'id, repoFullName, number, state, updated_at, [repoFullName+state], [repoFullName+number]',
      pullReviews: 'id, prKey, repoFullName, submitted_at',
      pullReviewComments: 'id, prKey, repoFullName, created_at',
      collaborators: 'id, repoFullName',
      mutations: 'id, repoFullName, entityKey, status, createdAt, *affectedKeys',
      savedViews: 'id, repoFullName, createdAt',
      readState: 'issueKey, lastReadAt',
      drafts: 'key, updatedAt',
      settings: 'id',
      httpCache: 'key, scope, repoFullName, checkedAt',
      rateBudgets: 'resource',
      syncLeases: 'name, expiresAt',
    });

    this.version(6).stores({
      repos: 'fullName, isDemo, lastSyncedAt',
      issues:
        'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, parentIssueKey, syncStatus, lastAccessedAt, [repoFullName+state], [repoFullName+number], [repoFullName+milestoneNumber]',
      comments:
        'id, repoFullName, issueKey, issueNumber, created_at, syncStatus, [issueKey+created_at], [issueKey+syncStatus]',
      timeline: 'id, repoFullName, issueKey, created_at, [issueKey+created_at]',
      labels: 'id, repoFullName, name, syncStatus',
      milestones: 'id, repoFullName, number, state, syncStatus',
      issueTypes: 'id, ownerLogin, name',
      issueFields: 'id, ownerLogin, fieldId, name',
      projects: 'id, ownerLogin, number, closed, updatedAt',
      projectItems: 'id, projectId, issueKey, repoFullName, [projectId+issueKey]',
      pullRequests:
        'id, repoFullName, number, state, updated_at, lastAccessedAt, [repoFullName+state], [repoFullName+number]',
      pullReviews: 'id, prKey, repoFullName, submitted_at, [prKey+submitted_at]',
      pullReviewComments: 'id, prKey, repoFullName, created_at, [prKey+created_at]',
      collaborators: 'id, repoFullName',
      mutations:
        'id, repoFullName, entityKey, status, createdAt, *affectedKeys, [status+createdAt], [repoFullName+status]',
      savedViews: 'id, repoFullName, createdAt',
      readState: 'issueKey, lastReadAt',
      drafts: 'key, updatedAt',
      settings: 'id',
      httpCache: 'key, scope, repoFullName, checkedAt',
      rateBudgets: 'resource',
      syncLeases: 'name, expiresAt',
    });

    this.version(7).stores({
      repos: 'fullName, isDemo, lastSyncedAt',
      issues:
        'id, repoFullName, number, state, updated_at, localUpdatedAt, milestoneNumber, parentIssueKey, syncStatus, lastAccessedAt, [repoFullName+state], [repoFullName+number], [repoFullName+milestoneNumber]',
      comments:
        'id, repoFullName, issueKey, issueNumber, created_at, syncStatus, [issueKey+created_at], [issueKey+syncStatus]',
      timeline: 'id, repoFullName, issueKey, created_at, [issueKey+created_at]',
      labels: 'id, repoFullName, name, syncStatus',
      milestones: 'id, repoFullName, number, state, syncStatus',
      issueTypes: 'id, ownerLogin, name',
      issueFields: 'id, ownerLogin, fieldId, name',
      projects: 'id, ownerLogin, number, closed, updatedAt',
      projectItems: 'id, projectId, issueKey, repoFullName, [projectId+issueKey]',
      pullRequests:
        'id, repoFullName, number, state, updated_at, lastAccessedAt, [repoFullName+state], [repoFullName+number]',
      pullReviews: 'id, prKey, repoFullName, submitted_at, [prKey+submitted_at]',
      pullReviewComments: 'id, prKey, repoFullName, created_at, [prKey+created_at]',
      discussions:
        'id, repoFullName, number, categorySlug, updatedAt, [repoFullName+number], [repoFullName+updatedAt]',
      discussionComments: 'id, discussionKey, repoFullName, createdAt, [discussionKey+createdAt]',
      reportBlobs: 'id, repoFullName, sha, lastAccessedAt',
      reportDataTokens: 'repoFullName',
      reportSourceGrants: 'key, reportRepo, dataRepo',
      collaborators: 'id, repoFullName',
      mutations:
        'id, repoFullName, entityKey, status, createdAt, *affectedKeys, [status+createdAt], [repoFullName+status]',
      savedViews: 'id, repoFullName, createdAt',
      readState: 'issueKey, lastReadAt',
      drafts: 'key, updatedAt',
      settings: 'id',
      httpCache: 'key, scope, repoFullName, checkedAt',
      rateBudgets: 'resource',
      syncLeases: 'name, expiresAt',
    });
  }
}

export const db = new CubicDatabase();

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'singleton',
  githubClientId: '',
  githubToken: '',
  viewer: null,
  activeOrg: 'all',
  knownOrgs: [],
  activeRepo: 'all',
  theme: 'light',
  offlineMode: false,
  livePollingEnabled: true,
  syncIntervalMs: 30_000,
  cacheWindowDays: 90,
  detailCacheMaxEntities: 150,
  rateLimitRemaining: null,
  rateLimitLimit: null,
  rateLimitReset: null,
};

export async function getSettings(): Promise<AppSettings> {
  const existing = await db.settings.get('singleton');
  if (existing) return existing;
  await db.settings.put(DEFAULT_SETTINGS);
  return DEFAULT_SETTINGS;
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  return db.transaction('rw', db.settings, async () => {
    const existing = (await db.settings.get('singleton')) ?? DEFAULT_SETTINGS;
    const next: AppSettings = { ...existing, ...patch, id: 'singleton' };
    await db.settings.put(next);
    return next;
  });
}

/** Monotonic cross-tab epoch incremented on logout / account switch to prevent stale in-flight writes from repopulating wiped tables */
const WORKSPACE_EPOCH_STORAGE_KEY = 'cubic_workspace_epoch';
let workspaceEpoch = 0;

export function getWorkspaceEpoch(): number {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = Number(localStorage.getItem(WORKSPACE_EPOCH_STORAGE_KEY) || '0');
      if (Number.isFinite(stored) && stored > workspaceEpoch) {
        workspaceEpoch = stored;
      }
    }
  } catch {
    // ignore storage restrictions
  }
  return workspaceEpoch;
}

function bumpWorkspaceEpoch(): number {
  const next = getWorkspaceEpoch() + 1;
  workspaceEpoch = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WORKSPACE_EPOCH_STORAGE_KEY, String(next));
    }
  } catch {
    // ignore
  }
  return next;
}

/** Wipes all cached repository, issue, project, validator, budget, lease, comment, draft, and outbox data (used on logout & account switch). */
export async function clearAllWorkspaceData(): Promise<void> {
  bumpWorkspaceEpoch();
  await db.transaction(
    'rw',
    [
      db.repos,
      db.issues,
      db.comments,
      db.timeline,
      db.labels,
      db.milestones,
      db.issueTypes,
      db.issueFields,
      db.projects,
      db.projectItems,
      db.pullRequests,
      db.pullReviews,
      db.pullReviewComments,
      db.discussions,
      db.discussionComments,
      db.reportBlobs,
      db.reportDataTokens,
      db.reportSourceGrants,
      db.collaborators,
      db.mutations,
      db.savedViews,
      db.readState,
      db.drafts,
      db.httpCache,
      db.rateBudgets,
      db.syncLeases,
    ],
    async () => {
      await Promise.all([
        db.repos.clear(),
        db.issues.clear(),
        db.comments.clear(),
        db.timeline.clear(),
        db.labels.clear(),
        db.milestones.clear(),
        db.issueTypes.clear(),
        db.issueFields.clear(),
        db.projects.clear(),
        db.projectItems.clear(),
        db.pullRequests.clear(),
        db.pullReviews.clear(),
        db.pullReviewComments.clear(),
        db.discussions.clear(),
        db.discussionComments.clear(),
        db.reportBlobs.clear(),
        db.reportDataTokens.clear(),
        db.reportSourceGrants.clear(),
        db.collaborators.clear(),
        db.mutations.clear(),
        db.savedViews.clear(),
        db.readState.clear(),
        db.drafts.clear(),
        db.httpCache.clear(),
        db.rateBudgets.clear(),
        db.syncLeases.clear(),
      ]);
    }
  );
  bumpWorkspaceEpoch();
}
