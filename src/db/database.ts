import Dexie, { type EntityTable } from 'dexie';
import type {
  AppSettings,
  CollaboratorRecord,
  DraftRecord,
  GitHubComment,
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubTimelineEvent,
  MutationRecord,
  ReadStateRecord,
  RepoRecord,
  SavedView,
} from '../types/github';

export class CubicDatabase extends Dexie {
  repos!: EntityTable<RepoRecord, 'fullName'>;
  issues!: EntityTable<GitHubIssue, 'id'>;
  comments!: EntityTable<GitHubComment, 'id'>;
  timeline!: EntityTable<GitHubTimelineEvent, 'id'>;
  labels!: EntityTable<GitHubLabel, 'id'>;
  milestones!: EntityTable<GitHubMilestone, 'id'>;
  projects!: EntityTable<GitHubProject, 'id'>;
  projectItems!: EntityTable<GitHubProjectItem, 'id'>;
  collaborators!: EntityTable<CollaboratorRecord, 'id'>;
  mutations!: EntityTable<MutationRecord, 'id'>;
  savedViews!: EntityTable<SavedView, 'id'>;
  readState!: EntityTable<ReadStateRecord, 'issueKey'>;
  drafts!: EntityTable<DraftRecord, 'key'>;
  settings!: EntityTable<AppSettings, 'id'>;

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
  syncIntervalMs: 30_000,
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
  const current = await getSettings();
  const next = { ...current, ...patch, id: 'singleton' as const };
  await db.settings.put(next);
  return next;
}

/** Wipes all cached repository, issue, project, comment, draft, and outbox data (used on logout & account switch). */
export async function clearAllWorkspaceData(): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.repos,
      db.issues,
      db.comments,
      db.timeline,
      db.labels,
      db.milestones,
      db.projects,
      db.projectItems,
      db.collaborators,
      db.mutations,
      db.savedViews,
      db.readState,
      db.drafts,
    ],
    async () => {
      await Promise.all([
        db.repos.clear(),
        db.issues.clear(),
        db.comments.clear(),
        db.timeline.clear(),
        db.labels.clear(),
        db.milestones.clear(),
        db.projects.clear(),
        db.projectItems.clear(),
        db.collaborators.clear(),
        db.mutations.clear(),
        db.savedViews.clear(),
        db.readState.clear(),
        db.drafts.clear(),
      ]);
    }
  );
}
