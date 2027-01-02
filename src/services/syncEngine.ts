import { db, getSettings, getWorkspaceEpoch, updateSettings } from '../db/database';
import type {
  GitHubAccountOwner,
  GitHubComment,
  GitHubDiscussion,
  GitHubDiscussionCategory,
  GitHubDiscussionComment,
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubPullRequest,
  GitHubPullReview,
  GitHubPullReviewComment,
  GitHubTimelineEvent,
  GitHubUser,
  IssueFieldValueEntry,
  IssueNativeState,
  IssueState,
  IssueStateReason,
  LockReason,
  MutationOp,
  MutationRecord,
  ProjectFieldDef,
  ReactionContent,
  RepoRecord,
} from '../types/github';
import { emptyReactions } from '../types/github';
import { applyNativeStateToIssue, NATIVE_STATE_META } from '../utils/priority';
import {
  ensureFreshToken,
  getAuthSessionSnapshot,
  isPatAllowed,
  isPatDisabled,
  waitForAuthConfig,
} from './authSession';
import {
  githubApi,
  GitHubApiError,
  mapRawComment,
  mapRawIssue,
  mapRawLabel,
  mapRawMilestone,
  mapRawPullRequest,
  mapRawPullReview,
  mapRawPullReviewComment,
  mapRawTimelineEvent,
} from './githubApi';
import { githubGraphql, GitHubGraphqlError } from './githubGraphql';
import { requestGovernor } from './sync/governor';
import {
  type ActiveViewKind,
  runWithNamedLock,
  SyncCoordinator,
  type TabInterest,
} from './sync/leader';
import {
  applyRemoteIssuesTransactional,
  issuesSemanticallyEqual,
  makeHttpCacheKey,
  overlayPendingMutations,
  reconcileIssueActivityTransactional,
  reconcileSubIssuesTransactional,
} from './sync/reconcile';
import {
  BurstCapTracker,
  computeNextIntervalMs,
  computeSyncMode,
  type PollJobKind,
} from './sync/scheduler';
import { PrefetchController } from './sync/prefetch';
import { pruneWorkspaceCache, type CachePruneReport } from './sync/cachePruner';
import type { SyncMode } from '../types/github';

type SyncListener = (state: SyncRuntimeState) => void;
type RemapListener = (oldId: string, newId: string) => void;
type RemoteUpdateListener = (update: { issueIds: string[]; commentIds: string[] }) => void;

export interface SyncRuntimeState {
  isSyncing: boolean;
  isBackgroundSyncing: boolean;
  isFlushing: boolean;
  projectsSyncing: boolean;
  projectsAccessError: 'insufficient_scopes' | 'unauthenticated' | 'error' | null;
  projectsErrorMessage: string | null;
  pullsAccessError: 'forbidden' | null;
  discussionsSyncing: boolean;
  discussionsAccessError: 'forbidden' | 'unauthorized' | null;
  discussionsForbiddenRepos: string[];
  mode: SyncMode;
  livePollingEnabled: boolean;
  isLeader: boolean;
  pausedUntil: number | null;
  lastRemoteChangeAt: number;
  lastCheckedAt: number;
  lastError: string | null;
  lastActivityAt: number;
}

/** Grace window protecting freshly-acked Project v2 items from GitHub GraphQL eventual-consistency lag */
const PROJECT_ITEM_ACK_GRACE_MS = 15_000;

class SyncEngine {
  private listeners = new Set<SyncListener>();
  private remapListeners = new Set<RemapListener>();
  private projectRemapListeners = new Set<RemapListener>();
  private remoteUpdateListeners = new Set<RemoteUpdateListener>();
  private authDeferUntil = 0;
  private state: SyncRuntimeState = {
    isSyncing: false,
    isBackgroundSyncing: false,
    isFlushing: false,
    projectsSyncing: false,
    projectsAccessError: null,
    projectsErrorMessage: null,
    pullsAccessError: null,
    discussionsSyncing: false,
    discussionsAccessError: null,
    discussionsForbiddenRepos: [],
    mode: 'active',
    livePollingEnabled: true,
    isLeader: false,
    pausedUntil: null,
    lastRemoteChangeAt: 0,
    lastCheckedAt: 0,
    lastError: null,
    lastActivityAt: Date.now(),
  };
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private schedulerTimer: ReturnType<typeof setTimeout> | null = null;
  private focusDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private prefetchedInFlight = new Set<string>();
  private subIssuesInFlight = new Set<string>();
  private projectItemsInFlight = new Set<string>();
  private repoPollInFlight = new Set<string>();
  private metadataPollInFlight = new Set<string>();
  private discussionCategoriesCache = new Map<
    string,
    { repositoryId: string | null; hasDiscussionsEnabled: boolean; categories: GitHubDiscussionCategory[] }
  >();
  private discussionsForbiddenSet = new Set<string>();
  private ownerSchemaSyncedAt = new Map<string, number>();
  private repoLinkedPrsSyncedAt = new Map<string, number>();
  private repoLinkedPrsForbiddenUntil = new Map<string, number>();
  private repoPullsInFlight = new Set<string>();
  private prDetailInFlight = new Set<string>();
  private repoPullsForbiddenUntil = new Map<string, number>();
  private issuePollInFlight = new Set<string>();
  private lastIssueProjectCheckAt = new Map<string, number>();
  private lastIssueLinkedPrCheckAt = new Map<string, number>();
  private lastAccessTouchAt = new Map<string, number>();
  private lastTimelinePageFull = new Map<string, boolean>();
  private jobNextDue = new Map<string, number>();
  private repoHeartbeatCache = new Map<string, { totalCount: number; latestUpdatedAt: string | null }>();
  /** Short-lived temp <-> canonical issue ID map so separate useLiveQuery hooks never drop a row mid-remap */
  private remappedTempToCanonical = new Map<string, string>();
  private remappedCanonicalToTemp = new Map<string, string>();
  private burstCap = new BurstCapTracker();
  private coordinator: SyncCoordinator | null = null;
  private localInterest: Omit<TabInterest, 'tabId' | 'updatedAt'> = {
    visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
    activeRepo: 'all',
    activeOrg: 'all',
    activeView: 'issues',
    openIssueId: null,
    openProjectId: null,
    openMilestoneId: null,
    activityTabOpen: false,
    lastInputAt: Date.now(),
    lastLocalWriteAt: 0,
  };
  private lastLocalWriteAt = 0;
  private lastUserInputAt = Date.now();
  private lastCachePruneAt = 0;
  private bgRunning = false;
  private bgAbortController: AbortController | null = null;
  private tempCounter = -1;
  private lastMutationTs = 0;
  private session304Hits = 0;
  private prefetchController = new PrefetchController({
    prefetchIssue: (id) => this.prefetchIssueDetails(id, false, { fromHover: true }),
    prefetchPull: (id) => this.syncPullRequestDetails(id, { fromHover: true }),
  });

  getSession304Hits(): number {
    return this.session304Hits;
  }

  /** Run LRU detail pruning and optional closed-window compaction */
  async compactCache(compactClosed = true): Promise<CachePruneReport> {
    this.lastCachePruneAt = Date.now();
    return pruneWorkspaceCache({
      openIssueId: this.localInterest.openIssueId,
      compactClosed,
    });
  }

  /** Intent-debounced hover/keyboard prefetch (cancels automatically on leave/click) */
  scheduleIssuePrefetch(issueId: string, delayMs = 180): void {
    this.prefetchController.scheduleIssue(issueId, delayMs);
  }

  schedulePullRequestPrefetch(prId: string, delayMs = 180): void {
    this.prefetchController.schedulePullRequest(prId, delayMs);
  }

  cancelPrefetch(id?: string): void {
    this.prefetchController.cancel(id);
  }

  /** Record LRU access timestamp on an issue (throttled to avoid Dexie write churn) */
  touchIssueAccess(issueId: string): void {
    const now = Date.now();
    const last = this.lastAccessTouchAt.get(issueId) ?? 0;
    if (now - last < 60_000) return;
    this.lastAccessTouchAt.set(issueId, now);
    void db.issues.update(issueId, { lastAccessedAt: now }).catch(() => {});
  }

  /** Record LRU access timestamp on a pull request (throttled to avoid Dexie write churn) */
  touchPullRequestAccess(prId: string): void {
    const now = Date.now();
    const last = this.lastAccessTouchAt.get(prId) ?? 0;
    if (now - last < 60_000) return;
    this.lastAccessTouchAt.set(prId, now);
    void db.pullRequests.update(prId, { lastAccessedAt: now }).catch(() => {});
  }

  private nextMutationCreatedAt(): string {
    this.lastMutationTs = Math.max(Date.now(), this.lastMutationTs + 1);
    return new Date(this.lastMutationTs).toISOString();
  }

  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  onIssueRemapped(listener: RemapListener): () => void {
    this.remapListeners.add(listener);
    return () => this.remapListeners.delete(listener);
  }

  onProjectRemapped(listener: RemapListener): () => void {
    this.projectRemapListeners.add(listener);
    return () => this.projectRemapListeners.delete(listener);
  }

  onRemoteUpdate(listener: RemoteUpdateListener): () => void {
    this.remoteUpdateListeners.add(listener);
    return () => this.remoteUpdateListeners.delete(listener);
  }

  private emitRemoteUpdate(issueIds: string[], commentIds: string[] = []) {
    if (issueIds.length === 0 && commentIds.length === 0) return;
    const now = Date.now();
    this.emit({ lastRemoteChangeAt: now });
    for (const l of this.remoteUpdateListeners) l({ issueIds, commentIds });
    if (this.coordinator?.isLeader()) {
      this.coordinator.post({ t: 'remote_update', issueIds, commentIds, at: now });
    }
  }

  private emitRemap(oldId: string, newId: string) {
    for (const l of this.remapListeners) l(oldId, newId);
    this.coordinator?.post({ t: 'remap', kind: 'issue', oldId, newId });
  }

  private emitProjectRemap(oldId: string, newId: string) {
    for (const l of this.projectRemapListeners) l(oldId, newId);
    this.coordinator?.post({ t: 'remap', kind: 'project', oldId, newId });
  }

  private patchLocalInterest(patch: Partial<Omit<TabInterest, 'tabId' | 'updatedAt'>>) {
    this.localInterest = { ...this.localInterest, ...patch };
    this.coordinator?.updateLocalInterest(patch);
  }

  /** View interest APIs (mirrored locally so calls before startBackgroundSync() are NEVER lost) */
  setActiveRepo(repo: string | 'all') {
    this.patchLocalInterest({ activeRepo: repo });
    if (repo !== 'all') {
      this.makeJobDueNow(`hot_repo:${repo}`);
    } else {
      this.makeJobDueNow('bg_repos_heartbeat');
    }
    if (this.coordinator && !this.coordinator.isLeader()) {
      this.coordinator.post({ t: 'poke', target: 'hot', key: repo });
    }
  }

  setActiveOrg(org: string | 'all') {
    this.patchLocalInterest({ activeOrg: org });
    this.makeJobDueNow('bg_repos_heartbeat');
  }

  setActiveView(view: ActiveViewKind) {
    const prevView = this.localInterest.activeView;
    const resetActivity = view !== 'milestone_detail' && view !== 'project_detail';
    this.patchLocalInterest({
      activeView: view,
      ...(resetActivity ? { activityTabOpen: false } : {}),
    });
    if (view !== prevView) {
      if (view === 'milestones' || view === 'labels') {
        this.makeJobDueNow('active_metadata');
        if (this.coordinator && !this.coordinator.isLeader()) {
          this.coordinator.post({ t: 'poke', target: 'metadata' });
        }
      } else if (view === 'projects') {
        this.makeJobDueNow('projects_list');
        if (this.coordinator && !this.coordinator.isLeader()) {
          this.coordinator.post({ t: 'poke', target: 'projects_list' });
        }
      } else if (view === 'inbox') {
        this.makeJobDueNow('bg_repos_heartbeat');
        if (this.coordinator && !this.coordinator.isLeader()) {
          this.coordinator.post({ t: 'poke', target: 'hot' });
        }
      }
    }
  }

  watchIssue(issueId: string): () => void {
    const now = Date.now();
    this.lastLocalWriteAt = now; // Enter Burst briefly on opening an issue
    this.patchLocalInterest({ openIssueId: issueId, lastLocalWriteAt: now });
    this.makeJobDueNow(`open_issue:${issueId}`);
    this.makeJobDueNow(`open_issue_subissues:${issueId}`);
    if (this.coordinator && !this.coordinator.isLeader()) {
      this.coordinator.post({ t: 'poke', target: 'issue', key: issueId });
    }
    return () => {
      if (this.localInterest.openIssueId === issueId) {
        this.patchLocalInterest({ openIssueId: null });
      }
    };
  }

  watchProject(projectId: string, activityTabOpen = false): () => void {
    const now = Date.now();
    this.lastLocalWriteAt = now;
    this.patchLocalInterest({
      openProjectId: projectId,
      activeView: 'project_detail',
      activityTabOpen,
      lastLocalWriteAt: now,
    });
    this.makeJobDueNow(`open_project:${projectId}`);
    if (activityTabOpen) this.makeJobDueNow(`open_project_activity:${projectId}`);
    if (this.coordinator && !this.coordinator.isLeader()) {
      this.coordinator.post({ t: 'poke', target: 'project', key: projectId });
    }
    return () => {
      if (this.localInterest.openProjectId === projectId) {
        this.patchLocalInterest({ openProjectId: null, activityTabOpen: false });
      }
    };
  }

  watchMilestone(milestoneId: string, activityTabOpen = false): () => void {
    const now = Date.now();
    this.lastLocalWriteAt = now;
    const hashIdx = milestoneId.lastIndexOf('#');
    const repoFullName = hashIdx > 0 ? milestoneId.slice(0, hashIdx) : null;
    this.patchLocalInterest({
      openMilestoneId: milestoneId,
      activeView: 'milestone_detail',
      activityTabOpen,
      lastLocalWriteAt: now,
    });
    if (repoFullName) this.makeJobDueNow(`hot_repo:${repoFullName}`);
    this.makeJobDueNow('active_metadata');
    if (activityTabOpen) this.makeJobDueNow(`open_milestone_activity:${milestoneId}`);
    if (this.coordinator && !this.coordinator.isLeader()) {
      this.coordinator.post({ t: 'poke', target: 'hot', key: repoFullName ?? undefined });
    }
    return () => {
      if (this.localInterest.openMilestoneId === milestoneId) {
        this.patchLocalInterest({ openMilestoneId: null, activityTabOpen: false });
      }
    };
  }

  /** Call after async OAuth hydration or PAT/Device sign-in so polling resumes immediately */
  notifyAuthChanged() {
    this.authDeferUntil = 0;
    requestGovernor.clearUnauthenticatedBudgets();
    requestGovernor.clearCooldown();
    this.repoLinkedPrsForbiddenUntil.clear();
    this.repoLinkedPrsSyncedAt.clear();
    this.repoPullsForbiddenUntil.clear();
    this.ownerSchemaSyncedAt.clear();
    this.discussionCategoriesCache.clear();
    this.discussionsForbiddenSet.clear();
    this.emit({
      pausedUntil: null,
      pullsAccessError: null,
      discussionsAccessError: null,
      discussionsForbiddenRepos: [],
    });
    for (const key of this.jobNextDue.keys()) {
      if (
        key.startsWith('open_issue:') ||
        key.startsWith('hot_repo:') ||
        key.startsWith('open_project:') ||
        key === 'bg_repos_heartbeat' ||
        key === 'active_metadata' ||
        key === 'projects_list'
      ) {
        this.jobNextDue.set(key, 0);
      }
    }
    this.rescheduleSoon(200);
    this.coordinator?.post({ t: 'poke', target: 'wake' });
  }

  /** Call when user toggles offlineMode in Settings so scheduler resumes immediately */
  notifyOfflineModeChanged(offline: boolean) {
    if (offline) {
      this.emit({ mode: 'offline' });
      return;
    }
    this.lastUserInputAt = Date.now();
    this.patchLocalInterest({ lastInputAt: this.lastUserInputAt });
    this.rescheduleSoon(200);
    void this.flushMutations();
    this.coordinator?.post({ t: 'poke', target: 'wake' });
  }

  notifyUserActivity() {
    const now = Date.now();
    if (now - this.lastUserInputAt < 3_000) return;
    this.lastUserInputAt = now;
    this.patchLocalInterest({ lastInputAt: now });
    if (
      (this.state.mode === 'idle' ||
        this.state.mode === 'slow' ||
        this.state.mode === 'sleeping' ||
        this.state.mode === 'hidden') &&
      this.state.livePollingEnabled
    ) {
      this.rescheduleSoon(300);
    }
    if (this.coordinator && !this.coordinator.isLeader()) {
      this.coordinator.post({ t: 'poke', target: 'wake' });
    }
  }

  /** Toggle background live adaptive polling on or off (persisted in IndexedDB settings) */
  async setLivePollingEnabled(enabled: boolean): Promise<void> {
    await updateSettings({ livePollingEnabled: enabled });
    this.emit({ livePollingEnabled: enabled });
    if (!enabled) {
      this.burstCap.onModeObserved('hidden');
      if (this.schedulerTimer) {
        clearTimeout(this.schedulerTimer);
        this.schedulerTimer = null;
      }
      this.bgAbortController?.abort();
      if (this.bgRunning) {
        this.bgAbortController = new AbortController();
      }
    } else {
      for (const key of this.jobNextDue.keys()) {
        if (
          key.startsWith('open_issue:') ||
          key.startsWith('hot_repo:') ||
          key.startsWith('open_project:') ||
          key === 'bg_repos_heartbeat' ||
          key === 'active_metadata' ||
          key === 'projects_list'
        ) {
          this.jobNextDue.set(key, 0);
        }
      }
      this.rescheduleSoon(200);
    }
    this.coordinator?.post({ t: 'poke', target: 'hot' });
  }

  private emit(patch: Partial<SyncRuntimeState>) {
    this.state = { ...this.state, ...patch, lastActivityAt: Date.now() };
    for (const l of this.listeners) l(this.state);
  }

  getState(): SyncRuntimeState {
    return this.state;
  }

  resetForTests() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.schedulerTimer) {
      clearTimeout(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.focusDebounceTimer) {
      clearTimeout(this.focusDebounceTimer);
      this.focusDebounceTimer = null;
    }
    this.prefetchedInFlight.clear();
    this.subIssuesInFlight.clear();
    this.projectItemsInFlight.clear();
    this.repoPollInFlight.clear();
    this.metadataPollInFlight.clear();
    this.ownerSchemaSyncedAt.clear();
    this.repoLinkedPrsSyncedAt.clear();
    this.repoLinkedPrsForbiddenUntil.clear();
    this.repoPullsInFlight.clear();
    this.prDetailInFlight.clear();
    this.repoPullsForbiddenUntil.clear();
    this.issuePollInFlight.clear();
    this.lastIssueProjectCheckAt.clear();
    this.lastTimelinePageFull.clear();
    this.jobNextDue.clear();
    this.repoHeartbeatCache.clear();
    this.remappedTempToCanonical.clear();
    this.remappedCanonicalToTemp.clear();
    this.localInterest = {
      visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      activeRepo: 'all',
      activeOrg: 'all',
      activeView: 'issues',
      openIssueId: null,
      openProjectId: null,
      openMilestoneId: null,
      activityTabOpen: false,
      lastInputAt: Date.now(),
      lastLocalWriteAt: 0,
    };
    this.emit({
      isSyncing: false,
      isBackgroundSyncing: false,
      isFlushing: false,
      projectsSyncing: false,
      projectsAccessError: null,
      projectsErrorMessage: null,
      pausedUntil: null,
      lastError: null,
    });
  }

  private nextTempNumber(): number {
    this.tempCounter -= 1;
    return this.tempCounter;
  }

  private makeId(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private async getCurrentActor(): Promise<GitHubUser> {
    const settings = await getSettings();
    return (
      settings.viewer ?? {
        id: 0,
        login: 'you',
        avatar_url: '',
        html_url: 'https://github.com',
      }
    );
  }

  /** Resolve the counterpart ID during/after an optimistic temp-issue -> canonical-issue remap */
  resolveAlternateIssueId(issueId: string): string | undefined {
    return this.remappedTempToCanonical.get(issueId) ?? this.remappedCanonicalToTemp.get(issueId);
  }

  /** Enqueue a persistent mutation in IndexedDB and schedule immediate background flush */
  private async enqueueMutation(params: {
    repoFullName: string;
    entityType: MutationRecord['entityType'];
    entityKey: string;
    op: MutationOp;
    payload: Record<string, unknown>;
    affectedKeys?: string[];
    dirtyFields?: string[];
    labelDelta?: { add: string[]; remove: string[] };
    assigneeDelta?: { add: GitHubUser[]; remove: string[] };
    description: string;
    coalesce?: boolean;
    deferFlush?: boolean;
  }): Promise<void> {
    const settings = await getSettings();
    const actorId = settings.viewer?.id;
    const writeNow = Date.now();
    this.lastLocalWriteAt = writeNow;
    this.patchLocalInterest({ lastLocalWriteAt: writeNow });

    if (params.coalesce && params.op === 'update_issue') {
      const coalesced = await db.transaction('rw', db.mutations, async () => {
        const existing = await db.mutations
          .where('entityKey')
          .equals(params.entityKey)
          .filter((m) => m.op === 'update_issue' && m.status === 'pending' && m.actorId === actorId)
          .first();
        if (!existing) return false;

        // Merge labelDelta if both exist
        let mergedLabelDelta = existing.labelDelta;
        if (params.labelDelta) {
          const addSet = new Set(existing.labelDelta?.add ?? []);
          const remSet = new Set(existing.labelDelta?.remove ?? []);
          for (const a of params.labelDelta.add) {
            remSet.delete(a);
            addSet.add(a);
          }
          for (const r of params.labelDelta.remove) {
            addSet.delete(r);
            remSet.add(r);
          }
          mergedLabelDelta = { add: Array.from(addSet), remove: Array.from(remSet) };
        }

        let mergedAssigneeDelta = existing.assigneeDelta;
        if (params.assigneeDelta) {
          const addMap = new Map((existing.assigneeDelta?.add ?? []).map((u) => [u.login, u]));
          const remSet = new Set(existing.assigneeDelta?.remove ?? []);
          for (const a of params.assigneeDelta.add) {
            remSet.delete(a.login);
            addMap.set(a.login, a);
          }
          for (const r of params.assigneeDelta.remove) {
            addMap.delete(r);
            remSet.add(r);
          }
          mergedAssigneeDelta = { add: Array.from(addMap.values()), remove: Array.from(remSet) };
        }

        const mergedDirty = Array.from(
          new Set([...(existing.dirtyFields ?? []), ...(params.dirtyFields ?? [])])
        );

        await db.mutations.update(existing.id, {
          payload: { ...existing.payload, ...params.payload },
          dirtyFields: mergedDirty,
          labelDelta: mergedLabelDelta,
          assigneeDelta: mergedAssigneeDelta,
          description: params.description,
          createdAt: this.nextMutationCreatedAt(),
        });
        return true;
      });
      if (coalesced) {
        this.scheduleFlush(180);
        this.coordinator?.post({ t: 'poke', target: 'outbox' });
        return;
      }
    }

    const record: MutationRecord = {
      id: this.makeId('mut'),
      actorId,
      repoFullName: params.repoFullName,
      entityType: params.entityType,
      entityKey: params.entityKey,
      op: params.op,
      payload: params.payload,
      affectedKeys: params.affectedKeys ?? [params.entityKey],
      dirtyFields: params.dirtyFields,
      labelDelta: params.labelDelta,
      assigneeDelta: params.assigneeDelta,
      description: params.description,
      status: 'pending',
      retries: 0,
      createdAt: this.nextMutationCreatedAt(),
    };
    await db.mutations.put(record);
    if (!params.deferFlush) {
      this.scheduleFlush(120);
      this.coordinator?.post({ t: 'poke', target: 'outbox' });
    }
  }

  scheduleFlush(delayMs = 150) {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushMutations();
    }, delayMs);
  }

  // ==================== LOCAL-FIRST OPTIMISTIC MUTATIONS ====================

  private async adjustParentSummaryLocal(
    parentIssueKey: string,
    opts: { deltaTotal?: number; deltaCompleted?: number; exactFromCache?: boolean }
  ): Promise<void> {
    const parent = await db.issues.get(parentIssueKey);
    if (!parent) return;

    const cachedChildren = await db.issues
      .where('parentIssueKey')
      .equals(parentIssueKey)
      .toArray();

    let total: number;
    let completed: number;

    const prevTotal = parent.subIssuesSummary?.total ?? 0;
    const prevCompleted = parent.subIssuesSummary?.completed ?? 0;

    if (opts.exactFromCache || parent.subIssuesLoadedAt || cachedChildren.length >= Math.max(prevTotal, 1)) {
      total = cachedChildren.length;
      completed = cachedChildren.filter((c) => c.state === 'closed').length;
    } else {
      total = Math.max(0, prevTotal + (opts.deltaTotal ?? 0));
      completed = Math.max(0, Math.min(total, prevCompleted + (opts.deltaCompleted ?? 0)));
    }

    const percentCompleted = total > 0 ? Math.round((completed / total) * 100) : 0;
    await db.issues.update(parentIssueKey, {
      subIssuesSummary: { total, completed, percentCompleted },
    });
  }

  async createIssueLocal(input: {
    repoFullName: string;
    title: string;
    body: string;
    labels?: string[];
    assignees?: GitHubUser[];
    milestoneNumber?: number | null;
    issueType?: { id?: number; name: string; color?: string } | null;
    issueFieldValues?: IssueFieldValueEntry[];
    nativeState?: IssueNativeState;
    parentIssueKey?: string | null;
    projectId?: string | null;
    projectStatusOptionId?: string | null;
    projectStatusValue?: string | null;
  }): Promise<GitHubIssue> {
    const actor = await this.getCurrentActor();
    const now = new Date().toISOString();
    const tempNumber = this.nextTempNumber();

    const finalLabels = [...(input.labels ?? [])];
    const targetNativeState: IssueNativeState = input.nativeState ?? 'todo';
    const mappedState = applyNativeStateToIssue(targetNativeState);
    const state: IssueState = mappedState.state;
    const state_reason: IssueStateReason = mappedState.state_reason;
    const issueStatus = mappedState.issueStatus;

    let parentIssueNumber: number | null = null;
    if (input.parentIssueKey) {
      const parent = await db.issues.get(input.parentIssueKey);
      parentIssueNumber = parent?.number ?? null;
    }

    const issue: GitHubIssue = {
      id: `${input.repoFullName}#${tempNumber}`,
      repoFullName: input.repoFullName,
      number: tempNumber,
      title: input.title.trim(),
      body: input.body,
      state,
      state_reason,
      locked: false,
      active_lock_reason: null,
      user: actor,
      assignees: input.assignees ?? [],
      labels: finalLabels,
      milestoneNumber: input.milestoneNumber ?? null,
      issueStatus,
      issueType: input.issueType ?? null,
      issueFieldValues: input.issueFieldValues?.length ? input.issueFieldValues : undefined,
      parentIssueKey: input.parentIssueKey ?? null,
      parentIssueNumber,
      commentsCount: 0,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      closed_at: state === 'closed' ? now : null,
      html_url: `https://github.com/${input.repoFullName}/issues`,
      commentsLoadedAt: now,
      timelineLoadedAt: now,
      syncStatus: 'pending',
      localUpdatedAt: now,
    };

    await db.issues.put(issue);

    if (input.parentIssueKey) {
      await this.adjustParentSummaryLocal(input.parentIssueKey, {
        deltaTotal: 1,
        deltaCompleted: state === 'closed' ? 1 : 0,
      });
    }

    const hasFollowUpProjectAdd = Boolean(input.projectId);
    const hasFollowUpFields = Boolean(input.issueFieldValues && input.issueFieldValues.length > 0);

    await this.enqueueMutation({
      repoFullName: input.repoFullName,
      entityType: 'issue',
      entityKey: issue.id,
      op: 'create_issue',
      payload: {
        tempId: issue.id,
        title: issue.title,
        body: issue.body,
        labels: issue.labels,
        assignees: issue.assignees.map((a) => a.login),
        milestone: issue.milestoneNumber,
        type: issue.issueType?.name ?? null,
        status: issue.issueStatus?.name ?? null,
        state: issue.state,
        state_reason: issue.state_reason,
        parentIssueKey: input.parentIssueKey ?? null,
      },
      description: input.parentIssueKey
        ? `Create sub-issue "${issue.title.slice(0, 38)}"`
        : `Create issue "${issue.title.slice(0, 42)}"`,
      deferFlush: hasFollowUpProjectAdd || hasFollowUpFields,
    });

    if (hasFollowUpFields && input.issueFieldValues) {
      await this.enqueueMutation({
        repoFullName: input.repoFullName,
        entityType: 'issue',
        entityKey: issue.id,
        op: 'update_issue_fields',
        payload: {
          issueKey: issue.id,
          issueNumber: issue.number,
          issueFieldValues: input.issueFieldValues,
        },
        affectedKeys: [issue.id],
        description: `Set issue fields on "${issue.title.slice(0, 36)}"`,
        deferFlush: hasFollowUpProjectAdd,
      });
    }

    if (input.projectId) {
      await this.addIssueToProjectLocal(input.projectId, issue.id, {
        statusOptionId: input.projectStatusOptionId ?? null,
        statusValue: input.projectStatusValue ?? null,
      });
    }

    return issue;
  }

  async createSubIssueLocal(
    parentIssueId: string,
    draft: {
      title: string;
      body?: string;
      repoFullName?: string;
      labels?: string[];
      assignees?: GitHubUser[];
      issueType?: { id?: number; name: string; color?: string } | null;
      nativeState?: IssueNativeState;
    }
  ): Promise<GitHubIssue | null> {
    const parent = await db.issues.get(parentIssueId);
    if (!parent) return null;
    return this.createIssueLocal({
      repoFullName: draft.repoFullName ?? parent.repoFullName,
      title: draft.title,
      body: draft.body ?? '',
      labels: draft.labels,
      assignees: draft.assignees,
      issueType: draft.issueType,
      nativeState: draft.nativeState ?? 'todo',
      parentIssueKey: parent.id,
    });
  }

  async attachSubIssueLocal(parentIssueId: string, childIssueId: string): Promise<void> {
    if (parentIssueId === childIssueId) return;
    const [parent, child] = await Promise.all([db.issues.get(parentIssueId), db.issues.get(childIssueId)]);
    if (!parent || !child) return;
    if (child.parentIssueKey === parentIssueId) return;
    // Prevent direct cycle (child is already parent of parent)
    if (parent.parentIssueKey === childIssueId) return;

    const prevParentKey = child.parentIssueKey;
    const now = new Date().toISOString();

    await db.issues.update(childIssueId, {
      parentIssueKey: parent.id,
      parentIssueNumber: parent.number,
      localUpdatedAt: now,
      syncStatus: 'pending',
    });

    if (prevParentKey) {
      await this.adjustParentSummaryLocal(prevParentKey, {
        deltaTotal: -1,
        deltaCompleted: child.state === 'closed' ? -1 : 0,
      });
    }
    await this.adjustParentSummaryLocal(parent.id, {
      deltaTotal: 1,
      deltaCompleted: child.state === 'closed' ? 1 : 0,
    });

    await this.enqueueMutation({
      repoFullName: parent.repoFullName,
      entityType: 'sub_issue',
      entityKey: `${parent.id}->${child.id}`,
      op: 'add_sub_issue',
      payload: {
        parentIssueKey: parent.id,
        parentIssueNumber: parent.number,
        childIssueKey: child.id,
        childGithubId: child.githubId,
      },
      description: `Add #${child.number > 0 ? child.number : 'NEW'} as sub-issue of #${parent.number > 0 ? parent.number : 'NEW'}`,
    });
  }

  async detachSubIssueLocal(parentIssueId: string, childIssueId: string): Promise<void> {
    const [parent, child] = await Promise.all([db.issues.get(parentIssueId), db.issues.get(childIssueId)]);
    if (!parent || !child) return;

    const now = new Date().toISOString();
    await db.issues.update(childIssueId, {
      parentIssueKey: null,
      parentIssueNumber: null,
      localUpdatedAt: now,
      syncStatus: 'pending',
    });

    await this.adjustParentSummaryLocal(parent.id, {
      deltaTotal: -1,
      deltaCompleted: child.state === 'closed' ? -1 : 0,
    });

    await this.enqueueMutation({
      repoFullName: parent.repoFullName,
      entityType: 'sub_issue',
      entityKey: `${parent.id}-x-${child.id}`,
      op: 'remove_sub_issue',
      payload: {
        parentIssueKey: parent.id,
        parentIssueNumber: parent.number,
        childIssueKey: child.id,
        childGithubId: child.githubId,
      },
      description: `Remove #${child.number > 0 ? child.number : 'NEW'} from #${parent.number > 0 ? parent.number : 'NEW'}`,
    });
  }

  async updateIssueLocal(
    issueId: string,
    patch: {
      title?: string;
      body?: string;
      state?: IssueState;
      state_reason?: IssueStateReason;
      nativeState?: IssueNativeState;
      issueType?: { id?: number; name: string; color?: string } | null;
      labels?: string[];
      assignees?: GitHubUser[];
      milestoneNumber?: number | null;
    }
  ): Promise<GitHubIssue | null> {
    const current = await db.issues.get(issueId);
    if (!current) return null;

    const now = new Date().toISOString();
    const actor = await this.getCurrentActor();
    const nextLabels = patch.labels !== undefined ? [...patch.labels] : [...current.labels];
    let nextState = patch.state ?? current.state;
    let nextReason = patch.state_reason !== undefined ? patch.state_reason : current.state_reason;
    let nextIssueStatus = current.issueStatus ?? null;

    if (patch.nativeState !== undefined) {
      const mapped = applyNativeStateToIssue(patch.nativeState);
      nextState = mapped.state;
      nextReason = mapped.state_reason;
      nextIssueStatus = mapped.issueStatus;
    }

    const nextIssueType =
      patch.issueType !== undefined ? patch.issueType : current.issueType ?? null;

    const updated: GitHubIssue = {
      ...current,
      title: patch.title !== undefined ? patch.title : current.title,
      body: patch.body !== undefined ? patch.body : current.body,
      state: nextState,
      state_reason: nextReason,
      labels: nextLabels,
      assignees: patch.assignees !== undefined ? patch.assignees : current.assignees,
      milestoneNumber: patch.milestoneNumber !== undefined ? patch.milestoneNumber : current.milestoneNumber,
      issueStatus: nextIssueStatus,
      issueType: nextIssueType,
      closed_at: nextState === 'closed' ? current.closed_at ?? now : null,
      updated_at: now,
      localUpdatedAt: now,
      syncStatus: 'pending',
    };

    await db.issues.put(updated);

    // Immediately recompute parent sub-issue progress if this child toggled between open & closed
    if (nextState !== current.state && updated.parentIssueKey) {
      await this.adjustParentSummaryLocal(updated.parentIssueKey, {
        deltaCompleted: nextState === 'closed' ? 1 : -1,
      });
    }

    // Record local optimistic timeline event for key state changes
    if (nextState !== current.state) {
      await db.timeline.put({
        id: this.makeId(`${issueId}#ev`),
        repoFullName: current.repoFullName,
        issueKey: issueId,
        event: nextState === 'closed' ? 'closed' : 'reopened',
        actor,
        created_at: now,
        local: true,
        state_reason: nextReason,
      });
    }

    const apiPayload: Record<string, unknown> = {};
    const changes: string[] = [];
    if (patch.title !== undefined && patch.title !== current.title) {
      apiPayload.title = updated.title;
      changes.push('title');
    }
    if (patch.body !== undefined && patch.body !== current.body) {
      apiPayload.body = updated.body;
      changes.push('description');
    }
    if (patch.nativeState !== undefined) {
      const targetStatusName = NATIVE_STATE_META[patch.nativeState].githubName;
      if (targetStatusName !== current.issueStatus?.name) {
        apiPayload.status = targetStatusName;
      }
      if (nextState !== current.state || nextReason !== current.state_reason) {
        apiPayload.state = updated.state;
        if (updated.state_reason) apiPayload.state_reason = updated.state_reason;
      }
      if (apiPayload.status || apiPayload.state) {
        changes.push(`status → ${NATIVE_STATE_META[patch.nativeState].label}`);
      }
    } else if (nextState !== current.state || nextReason !== current.state_reason) {
      apiPayload.state = updated.state;
      if (updated.state_reason) apiPayload.state_reason = updated.state_reason;
      changes.push(`state → ${updated.state}`);
    }
    if (patch.labels !== undefined) {
      apiPayload.labels = updated.labels;
      changes.push('labels');
    }
    if (patch.assignees !== undefined) {
      apiPayload.assignees = updated.assignees.map((a) => a.login);
      changes.push('assignees');
    }
    if (patch.milestoneNumber !== undefined) {
      apiPayload.milestone = updated.milestoneNumber;
      changes.push('milestone');
    }
    if (patch.issueType !== undefined) {
      apiPayload.type = nextIssueType ? nextIssueType.name : null;
      if (nextIssueType?.color) apiPayload.typeColor = nextIssueType.color;
      changes.push(nextIssueType ? `type → ${nextIssueType.name}` : 'clear type');
    }

    if (Object.keys(apiPayload).length > 0) {
      const dirtyFields = Object.keys(apiPayload);
      let labelDelta: { add: string[]; remove: string[] } | undefined;
      if (apiPayload.labels) {
        const prevSet = new Set(current.labels);
        const nextSet = new Set(updated.labels);
        labelDelta = {
          add: updated.labels.filter((l) => !prevSet.has(l)),
          remove: current.labels.filter((l) => !nextSet.has(l)),
        };
      }
      let assigneeDelta: { add: GitHubUser[]; remove: string[] } | undefined;
      if (apiPayload.assignees) {
        const prevLogins = new Set(current.assignees.map((a) => a.login));
        const nextLogins = new Set(updated.assignees.map((a) => a.login));
        assigneeDelta = {
          add: updated.assignees.filter((a) => !prevLogins.has(a.login)),
          remove: current.assignees.filter((a) => !nextLogins.has(a.login)).map((a) => a.login),
        };
      }

      await this.enqueueMutation({
        repoFullName: current.repoFullName,
        entityType: 'issue',
        entityKey: issueId,
        op: 'update_issue',
        payload: { issueNumber: current.number, ...apiPayload },
        affectedKeys: [issueId],
        dirtyFields,
        labelDelta,
        assigneeDelta,
        description: `Update #${current.number > 0 ? current.number : 'NEW'} (${changes.join(', ')})`,
        coalesce: true,
      });
    }

    return updated;
  }

  async bulkUpdateIssuesLocal(
    issueIds: string[],
    patch: Parameters<SyncEngine['updateIssueLocal']>[1]
  ): Promise<void> {
    for (const id of issueIds) {
      await this.updateIssueLocal(id, patch);
    }
  }

  /** Optimistically update a single native GitHub Issue Field value (e.g. Priority, Effort, Dates) */
  async updateIssueFieldLocal(
    issueId: string,
    fieldDef: GitHubIssueFieldDef,
    nextValue: string | number | string[] | null
  ): Promise<GitHubIssue | null> {
    const current = await db.issues.get(issueId);
    if (!current) return null;

    const now = new Date().toISOString();
    const existing = [...(current.issueFieldValues ?? [])].filter(
      (v) => v.fieldId !== fieldDef.fieldId
    );
    const isEmpty =
      nextValue === null ||
      nextValue === '' ||
      (Array.isArray(nextValue) && nextValue.length === 0);

    if (!isEmpty) {
      const matchedOpt =
        fieldDef.dataType === 'single_select' && typeof nextValue === 'string'
          ? fieldDef.options?.find((o) => o.name.toLowerCase() === nextValue.toLowerCase())
          : undefined;
      existing.push({
        fieldId: fieldDef.fieldId,
        fieldName: fieldDef.name,
        dataType: fieldDef.dataType,
        value: matchedOpt ? matchedOpt.name : nextValue,
        optionId: matchedOpt?.id,
        optionColor: matchedOpt?.color,
      });
    }

    const updated: GitHubIssue = {
      ...current,
      issueFieldValues: existing,
      updated_at: now,
      localUpdatedAt: now,
      syncStatus: 'pending',
    };
    await db.issues.put(updated);

    const pendingExisting = await db.mutations
      .where('entityKey')
      .equals(issueId)
      .filter((m) => m.op === 'update_issue_fields' && m.status === 'pending')
      .first();

    if (pendingExisting) {
      await db.mutations.update(pendingExisting.id, {
        payload: {
          ...pendingExisting.payload,
          issueFieldValues: existing,
        },
        description: `Update ${fieldDef.name} on #${current.number > 0 ? current.number : 'NEW'}`,
      });
      this.scheduleFlush(120);
    } else {
      await this.enqueueMutation({
        repoFullName: current.repoFullName,
        entityType: 'issue',
        entityKey: issueId,
        op: 'update_issue_fields',
        payload: {
          issueKey: issueId,
          issueNumber: current.number,
          issueFieldValues: existing,
        },
        affectedKeys: [issueId],
        description: `Update ${fieldDef.name} on #${current.number > 0 ? current.number : 'NEW'}`,
      });
    }
    return updated;
  }

  async toggleIssueLockLocal(issueId: string, lock: boolean, reason?: LockReason): Promise<void> {
    const current = await db.issues.get(issueId);
    if (!current) return;
    const now = new Date().toISOString();
    const actor = await this.getCurrentActor();

    await db.issues.put({
      ...current,
      locked: lock,
      active_lock_reason: lock ? reason ?? 'resolved' : null,
      updated_at: now,
      localUpdatedAt: now,
      syncStatus: 'pending',
    });

    await db.timeline.put({
      id: this.makeId(`${issueId}#ev`),
      repoFullName: current.repoFullName,
      issueKey: issueId,
      event: lock ? 'locked' : 'unlocked',
      actor,
      created_at: now,
      lock_reason: lock ? reason ?? 'resolved' : null,
    });

    await this.enqueueMutation({
      repoFullName: current.repoFullName,
      entityType: 'issue',
      entityKey: issueId,
      op: lock ? 'lock_issue' : 'unlock_issue',
      payload: { issueNumber: current.number, lock_reason: reason },
      description: `${lock ? 'Lock' : 'Unlock'} #${current.number}`,
    });
  }

  async createCommentLocal(issueId: string, body: string): Promise<GitHubComment | null> {
    const issue = await db.issues.get(issueId);
    if (!issue) return null;
    const actor = await this.getCurrentActor();
    const now = new Date().toISOString();
    const commentId = this.makeId(`${issueId}#c-temp`);

    const comment: GitHubComment = {
      id: commentId,
      repoFullName: issue.repoFullName,
      issueKey: issueId,
      issueNumber: issue.number,
      user: actor,
      body,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      html_url: issue.html_url,
      syncStatus: 'pending',
    };

    await db.transaction('rw', [db.comments, db.issues], async () => {
      await db.comments.put(comment);
      await db.issues.update(issueId, {
        commentsCount: issue.commentsCount + 1,
        updated_at: now,
        localUpdatedAt: now,
      });
    });

    await this.enqueueMutation({
      repoFullName: issue.repoFullName,
      entityType: 'comment',
      entityKey: commentId,
      op: 'create_comment',
      payload: { tempCommentId: commentId, issueKey: issueId, issueNumber: issue.number, body },
      description: `Comment on #${issue.number > 0 ? issue.number : 'NEW'}`,
    });
    return comment;
  }

  async updateCommentLocal(commentId: string, body: string): Promise<void> {
    const comment = await db.comments.get(commentId);
    if (!comment) return;
    const now = new Date().toISOString();
    await db.comments.update(commentId, { body, updated_at: now, syncStatus: 'pending' });
    await this.enqueueMutation({
      repoFullName: comment.repoFullName,
      entityType: 'comment',
      entityKey: commentId,
      op: 'update_comment',
      payload: { commentId, githubCommentId: comment.githubId, body },
      description: `Edit comment on #${comment.issueNumber}`,
    });
  }

  async deleteCommentLocal(commentId: string): Promise<void> {
    const comment = await db.comments.get(commentId);
    if (!comment) return;
    const issue = await db.issues.get(comment.issueKey);
    await db.transaction('rw', [db.comments, db.issues], async () => {
      await db.comments.delete(commentId);
      if (issue) {
        await db.issues.update(issue.id, {
          commentsCount: Math.max(0, issue.commentsCount - 1),
        });
      }
    });
    if (comment.githubId) {
      await this.enqueueMutation({
        repoFullName: comment.repoFullName,
        entityType: 'comment',
        entityKey: commentId,
        op: 'delete_comment',
        payload: { githubCommentId: comment.githubId },
        description: `Delete comment on #${comment.issueNumber}`,
      });
    }
  }

  async toggleIssueReactionLocal(issueId: string, content: ReactionContent): Promise<void> {
    const issue = await db.issues.get(issueId);
    if (!issue) return;

    const alreadyReacted = issue.reactions.viewerReactions.includes(content);
    const nextCount = Math.max(0, (issue.reactions[content] ?? 0) + (alreadyReacted ? -1 : 1));
    const nextViewer = alreadyReacted
      ? issue.reactions.viewerReactions.filter((r) => r !== content)
      : [...issue.reactions.viewerReactions, content];

    const nextReactions = {
      ...issue.reactions,
      [content]: nextCount,
      total_count: Math.max(0, issue.reactions.total_count + (alreadyReacted ? -1 : 1)),
      viewerReactions: nextViewer,
    };

    await db.issues.update(issueId, { reactions: nextReactions });
    await this.enqueueMutation({
      repoFullName: issue.repoFullName,
      entityType: 'reaction',
      entityKey: issueId,
      op: 'toggle_issue_reaction',
      payload: {
        issueKey: issueId,
        issueNumber: issue.number,
        content,
        remove: alreadyReacted,
        reactionId: issue.reactions.viewerReactionIds?.[content],
      },
      description: `${alreadyReacted ? 'Remove' : 'Add'} ${content} reaction on #${issue.number}`,
    });
  }

  async toggleCommentReactionLocal(commentId: string, content: ReactionContent): Promise<void> {
    const comment = await db.comments.get(commentId);
    if (!comment) return;

    const alreadyReacted = comment.reactions.viewerReactions.includes(content);
    const nextCount = Math.max(0, (comment.reactions[content] ?? 0) + (alreadyReacted ? -1 : 1));
    const nextViewer = alreadyReacted
      ? comment.reactions.viewerReactions.filter((r) => r !== content)
      : [...comment.reactions.viewerReactions, content];

    await db.comments.update(commentId, {
      reactions: {
        ...comment.reactions,
        [content]: nextCount,
        total_count: Math.max(0, comment.reactions.total_count + (alreadyReacted ? -1 : 1)),
        viewerReactions: nextViewer,
      },
    });

    await this.enqueueMutation({
      repoFullName: comment.repoFullName,
      entityType: 'reaction',
      entityKey: commentId,
      op: 'toggle_comment_reaction',
      payload: {
        commentId,
        githubCommentId: comment.githubId,
        content,
        remove: alreadyReacted,
        reactionId: comment.reactions.viewerReactionIds?.[content],
      },
      description: `${alreadyReacted ? 'Remove' : 'Add'} reaction on comment`,
    });
  }

  async createLabelLocal(input: {
    repoFullName: string;
    name: string;
    color: string;
    description: string;
  }): Promise<GitHubLabel> {
    const cleanColor = input.color.replace(/^#/, '') || '6e7bf2';
    const label: GitHubLabel = {
      id: `${input.repoFullName}::${input.name.trim().toLowerCase()}`,
      repoFullName: input.repoFullName,
      name: input.name.trim(),
      color: cleanColor,
      description: input.description.trim(),
      syncStatus: 'pending',
    };
    await db.labels.put(label);
    await this.enqueueMutation({
      repoFullName: input.repoFullName,
      entityType: 'label',
      entityKey: label.id,
      op: 'create_label',
      payload: { name: label.name, color: label.color, description: label.description },
      description: `Create label "${label.name}"`,
    });
    return label;
  }

  async updateLabelLocal(
    labelId: string,
    patch: { name: string; color: string; description: string }
  ): Promise<void> {
    const existing = await db.labels.get(labelId);
    if (!existing) return;
    const cleanColor = patch.color.replace(/^#/, '');
    const newId = `${existing.repoFullName}::${patch.name.trim().toLowerCase()}`;
    const updated: GitHubLabel = {
      ...existing,
      id: newId,
      name: patch.name.trim(),
      color: cleanColor,
      description: patch.description.trim(),
      syncStatus: 'pending',
    };
    await db.transaction('rw', [db.labels, db.issues], async () => {
      if (newId !== labelId) {
        await db.labels.delete(labelId);
        // Rename label across cached issues in this repo
        const repoIssues = await db.issues.where('repoFullName').equals(existing.repoFullName).toArray();
        for (const issue of repoIssues) {
          if (issue.labels.includes(existing.name)) {
            await db.issues.update(issue.id, {
              labels: issue.labels.map((l) => (l === existing.name ? updated.name : l)),
            });
          }
        }
      }
      await db.labels.put(updated);
    });
    await this.enqueueMutation({
      repoFullName: existing.repoFullName,
      entityType: 'label',
      entityKey: newId,
      op: 'update_label',
      payload: {
        currentName: existing.name,
        new_name: updated.name,
        color: updated.color,
        description: updated.description,
      },
      description: `Update label "${updated.name}"`,
    });
  }

  async deleteLabelLocal(labelId: string): Promise<void> {
    const existing = await db.labels.get(labelId);
    if (!existing) return;
    await db.transaction('rw', [db.labels, db.issues], async () => {
      await db.labels.delete(labelId);
      const repoIssues = await db.issues.where('repoFullName').equals(existing.repoFullName).toArray();
      for (const issue of repoIssues) {
        if (issue.labels.includes(existing.name)) {
          await db.issues.update(issue.id, {
            labels: issue.labels.filter((l) => l !== existing.name),
          });
        }
      }
    });
    await this.enqueueMutation({
      repoFullName: existing.repoFullName,
      entityType: 'label',
      entityKey: labelId,
      op: 'delete_label',
      payload: { name: existing.name },
      description: `Delete label "${existing.name}"`,
    });
  }

  async createMilestoneLocal(input: {
    repoFullName: string;
    title: string;
    description: string;
    due_on: string | null;
  }): Promise<GitHubMilestone> {
    const existing = await db.milestones.where('repoFullName').equals(input.repoFullName).toArray();
    const maxNum = existing.reduce((m, item) => Math.max(m, item.number), 0);
    const num = maxNum + 1;
    const now = new Date().toISOString();
    const ms: GitHubMilestone = {
      id: `${input.repoFullName}::m::${num}`,
      repoFullName: input.repoFullName,
      number: num,
      title: input.title.trim(),
      description: input.description.trim(),
      state: 'open',
      open_issues: 0,
      closed_issues: 0,
      due_on: input.due_on,
      created_at: now,
      updated_at: now,
      html_url: `https://github.com/${input.repoFullName}/milestone/${num}`,
      syncStatus: 'pending',
    };
    await db.milestones.put(ms);
    await this.enqueueMutation({
      repoFullName: input.repoFullName,
      entityType: 'milestone',
      entityKey: ms.id,
      op: 'create_milestone',
      payload: {
        tempId: ms.id,
        title: ms.title,
        description: ms.description,
        due_on: ms.due_on,
      },
      description: `Create milestone "${ms.title}"`,
    });
    return ms;
  }

  async updateMilestoneLocal(
    milestoneId: string,
    patch: { title?: string; description?: string; due_on?: string | null; state?: 'open' | 'closed' }
  ): Promise<void> {
    const ms = await db.milestones.get(milestoneId);
    if (!ms) return;
    const updated: GitHubMilestone = {
      ...ms,
      ...patch,
      updated_at: new Date().toISOString(),
      syncStatus: 'pending',
    };
    await db.milestones.put(updated);
    await this.enqueueMutation({
      repoFullName: ms.repoFullName,
      entityType: 'milestone',
      entityKey: milestoneId,
      op: 'update_milestone',
      payload: { number: ms.number, ...patch },
      description: `Update milestone "${updated.title}"`,
    });
  }

  async deleteMilestoneLocal(milestoneId: string): Promise<void> {
    const ms = await db.milestones.get(milestoneId);
    if (!ms) return;
    await db.transaction('rw', [db.milestones, db.issues], async () => {
      await db.milestones.delete(milestoneId);
      const repoIssues = await db.issues
        .where('repoFullName')
        .equals(ms.repoFullName)
        .filter((i) => i.milestoneNumber === ms.number)
        .toArray();
      for (const issue of repoIssues) {
        await db.issues.update(issue.id, { milestoneNumber: null });
      }
    });
    await this.enqueueMutation({
      repoFullName: ms.repoFullName,
      entityType: 'milestone',
      entityKey: milestoneId,
      op: 'delete_milestone',
      payload: { number: ms.number },
      description: `Delete milestone "${ms.title}"`,
    });
  }

  // ==================== PROJECTS V2 LOCAL-FIRST MUTATIONS ====================

  async createProjectLocal(input: {
    title: string;
    shortDescription?: string;
    readme?: string;
    ownerLogin?: string;
    ownerType?: 'Organization' | 'User';
    ownerId?: string;
  }): Promise<GitHubProject> {
    const settings = await getSettings();
    const now = new Date().toISOString();
    const tempId = this.makeId('temp-proj');
    const ownerLogin = input.ownerLogin?.trim() || settings.viewer?.login || 'workspace';
    const ownerType = input.ownerType ?? 'User';

    const defaultFields: ProjectFieldDef[] = [
      {
        id: `${tempId}-status`,
        name: 'Status',
        dataType: 'SINGLE_SELECT',
        options: [
          { id: `${tempId}-opt-todo`, name: 'Todo', color: 'GREEN' },
          { id: `${tempId}-opt-progress`, name: 'In Progress', color: 'YELLOW' },
          { id: `${tempId}-opt-done`, name: 'Done', color: 'PURPLE' },
        ],
      },
    ];

    const project: GitHubProject = {
      id: tempId,
      number: 0,
      ownerLogin,
      ownerType,
      ownerId: input.ownerId ?? '',
      ownerAvatarUrl: settings.viewer?.avatar_url,
      title: input.title.trim(),
      shortDescription: input.shortDescription?.trim() ?? '',
      readme: input.readme?.trim() ?? '',
      closed: false,
      url: `https://github.com/${ownerType === 'Organization' ? 'orgs' : 'users'}/${ownerLogin}/projects`,
      fields: defaultFields,
      totalItemsCount: 0,
      updatedAt: now,
      lastSyncedAt: now,
      syncStatus: 'pending',
    };

    await db.projects.put(project);
    await this.enqueueMutation({
      repoFullName: '__projects__',
      entityType: 'project',
      entityKey: project.id,
      op: 'create_project',
      payload: {
        tempProjectId: project.id,
        title: project.title,
        shortDescription: project.shortDescription,
        readme: project.readme,
        ownerLogin: project.ownerLogin,
        ownerType: project.ownerType,
        ownerId: project.ownerId,
      },
      description: `Create project "${project.title.slice(0, 40)}"`,
    });
    return project;
  }

  async updateProjectLocal(
    projectId: string,
    patch: { title?: string; shortDescription?: string; readme?: string; closed?: boolean }
  ): Promise<GitHubProject | null> {
    const existing = await db.projects.get(projectId);
    if (!existing) return null;

    const updated: GitHubProject = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
      syncStatus: 'pending',
    };
    await db.projects.put(updated);

    await this.enqueueMutation({
      repoFullName: '__projects__',
      entityType: 'project',
      entityKey: projectId,
      op: 'update_project',
      payload: { projectId, ...patch },
      description: `Update project "${updated.title.slice(0, 40)}"`,
    });
    return updated;
  }

  async addIssueToProjectLocal(
    projectId: string,
    issueId: string,
    options: { statusOptionId?: string | null; statusValue?: string | null } = {}
  ): Promise<GitHubProjectItem | null> {
    const [project, issue] = await Promise.all([db.projects.get(projectId), db.issues.get(issueId)]);
    if (!project || !issue) return null;

    const existing = await db.projectItems
      .where('[projectId+issueKey]')
      .equals([projectId, issue.id])
      .first();

    const statusField = project.fields.find(
      (f) => f.dataType === 'SINGLE_SELECT' && f.name.toLowerCase() === 'status'
    );

    if (existing) {
      if (options.statusOptionId && statusField) {
        await this.updateProjectItemFieldLocal(projectId, existing.id, statusField, {
          singleSelectOptionId: options.statusOptionId,
          displayValue: options.statusValue ?? undefined,
        });
      }
      return existing;
    }

    const now = new Date().toISOString();
    const itemId = this.makeId('temp-pvti');
    const resolvedStatusOption = options.statusOptionId
      ? statusField?.options?.find((o) => o.id === options.statusOptionId)
      : undefined;
    const statusValue = options.statusValue ?? resolvedStatusOption?.name ?? null;
    const fieldValues: Record<string, string> = {};
    if (statusValue && statusField) {
      fieldValues[statusField.name] = statusValue;
    }

    const item: GitHubProjectItem = {
      id: itemId,
      projectId,
      issueKey: issue.id,
      issueNodeId: issue.nodeId,
      repoFullName: issue.repoFullName,
      issueNumber: issue.number,
      statusValue,
      statusOptionId: options.statusOptionId ?? null,
      fieldValues,
      updatedAt: now,
      syncStatus: 'pending',
    };

    await db.transaction('rw', [db.projectItems, db.projects], async () => {
      await db.projectItems.put(item);
      await db.projects.update(projectId, {
        totalItemsCount: (project.totalItemsCount ?? 0) + 1,
        updatedAt: now,
      });
    });

    await this.enqueueMutation({
      repoFullName: issue.repoFullName,
      entityType: 'project_item',
      entityKey: item.id,
      op: 'add_issue_to_project',
      payload: {
        tempItemId: item.id,
        projectId,
        issueKey: issue.id,
        issueNodeId: issue.nodeId,
        statusFieldId: statusField?.id ?? null,
        statusOptionId: options.statusOptionId ?? null,
      },
      description: `Add #${issue.number > 0 ? issue.number : 'NEW'} to "${project.title.slice(0, 32)}"`,
    });
    return item;
  }

  async removeIssueFromProjectLocal(projectId: string, issueId: string): Promise<void> {
    const [project, existing] = await Promise.all([
      db.projects.get(projectId),
      db.projectItems.where('[projectId+issueKey]').equals([projectId, issueId]).first(),
    ]);
    if (!existing) return;

    await db.transaction('rw', [db.projectItems, db.projects], async () => {
      await db.projectItems.delete(existing.id);
      if (project) {
        await db.projects.update(projectId, {
          totalItemsCount: Math.max(0, (project.totalItemsCount ?? 1) - 1),
          updatedAt: new Date().toISOString(),
        });
      }
    });

    if (!existing.id.startsWith('temp-pvti')) {
      await this.enqueueMutation({
        repoFullName: existing.repoFullName || '__projects__',
        entityType: 'project_item',
        entityKey: existing.id,
        op: 'remove_issue_from_project',
        payload: {
          projectId,
          itemId: existing.id,
          issueKey: existing.issueKey,
        },
        description: `Remove #${existing.issueNumber} from "${project?.title.slice(0, 32) ?? 'project'}"`,
      });
    }
  }

  async updateProjectItemFieldLocal(
    projectId: string,
    itemId: string,
    field: ProjectFieldDef,
    value:
      | { singleSelectOptionId: string; displayValue?: string }
      | { date: string }
      | { text: string }
      | { number: number }
      | { iterationId: string; displayValue?: string }
      | null
  ): Promise<void> {
    const existing = await db.projectItems.get(itemId);
    if (!existing) return;

    const now = new Date().toISOString();
    const nextFieldValues = { ...existing.fieldValues };
    const patch: Partial<GitHubProjectItem> = {
      updatedAt: now,
      syncStatus: 'pending',
    };

    const lower = field.name.toLowerCase();
    let apiValue:
      | { singleSelectOptionId: string }
      | { date: string }
      | { text: string }
      | { number: number }
      | { iterationId: string }
      | null = null;

    if (value === null) {
      delete nextFieldValues[field.name];
      if (lower === 'status') {
        patch.statusValue = null;
        patch.statusOptionId = null;
      } else if (lower === 'priority') {
        patch.priorityValue = null;
        patch.priorityOptionId = null;
      } else if (field.dataType === 'DATE') {
        if (lower.includes('start')) patch.startDate = null;
        else patch.targetDate = null;
      } else if (field.dataType === 'ITERATION') {
        patch.iterationTitle = null;
        patch.iterationId = null;
      }
    } else if ('singleSelectOptionId' in value) {
      const opt = field.options?.find((o) => o.id === value.singleSelectOptionId);
      const label = value.displayValue ?? opt?.name ?? '';
      if (label) nextFieldValues[field.name] = label;
      if (lower === 'status') {
        patch.statusValue = label || null;
        patch.statusOptionId = value.singleSelectOptionId;
      } else if (lower === 'priority') {
        patch.priorityValue = label || null;
        patch.priorityOptionId = value.singleSelectOptionId;
      }
      apiValue = { singleSelectOptionId: value.singleSelectOptionId };
    } else if ('date' in value) {
      nextFieldValues[field.name] = value.date;
      if (lower.includes('start')) patch.startDate = value.date;
      else patch.targetDate = value.date;
      apiValue = { date: value.date };
    } else if ('iterationId' in value) {
      const it = field.iterations?.find((x) => x.id === value.iterationId);
      const label = value.displayValue ?? it?.title ?? '';
      if (label) nextFieldValues[field.name] = label;
      patch.iterationTitle = label || null;
      patch.iterationId = value.iterationId;
      apiValue = { iterationId: value.iterationId };
    } else if ('text' in value) {
      nextFieldValues[field.name] = value.text;
      apiValue = { text: value.text };
    } else if ('number' in value) {
      nextFieldValues[field.name] = String(value.number);
      apiValue = { number: value.number };
    }

    patch.fieldValues = nextFieldValues;
    await db.projectItems.update(itemId, patch);

    await this.enqueueMutation({
      repoFullName: existing.repoFullName || '__projects__',
      entityType: 'project_item',
      entityKey: itemId,
      op: 'update_project_item_field',
      payload: {
        projectId,
        itemId,
        fieldId: field.id,
        fieldName: field.name,
        value: apiValue,
      },
      description: `Update ${field.name} on #${existing.issueNumber > 0 ? existing.issueNumber : 'NEW'}`,
    });
  }

  // ==================== OUTBOX FLUSH ENGINE ====================

  private scheduleRetryTimer(nextRetryAt: number) {
    const delay = Math.max(500, nextRetryAt - Date.now());
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flushMutations();
    }, Math.min(delay, 600_000));
  }

  async flushMutations(): Promise<void> {
    if (this.state.isFlushing) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return;
    }

    const lockName = `cubic:outbox:${settings.viewer?.id ?? 'anon'}`;
    await runWithNamedLock(
      lockName,
      async () => {
        // Recover any orphaned `syncing` rows left by a previously closed/crashed tab
        const orphaned = await db.mutations
          .filter((m) => m.status === 'syncing')
          .toArray();
        for (const o of orphaned) {
          await db.mutations.update(o.id, { status: 'pending', attemptStartedAt: undefined });
        }

        // Queue-level backoff during transient auth config or OAuth verification outages:
        // preserves strict FIFO ordering and never disturbs per-mutation rate-limit cooldowns.
        const authSnap = getAuthSessionSnapshot();
        if (authSnap.configStatus === 'ready' && !authSnap.authTemporarilyUnavailable) {
          this.authDeferUntil = 0;
        } else if (this.authDeferUntil > Date.now()) {
          this.scheduleRetryTimer(this.authDeferUntil);
          return;
        }

        const now = Date.now();
        const pending = await db.mutations
          .orderBy('createdAt')
          .filter((m) => m.status === 'pending' && (!m.nextRetryAt || m.nextRetryAt <= now))
          .toArray();

        if (pending.length === 0) {
          const future = await db.mutations
            .filter((m) => m.status === 'pending' && Boolean(m.nextRetryAt && m.nextRetryAt > now))
            .toArray();
          if (future.length > 0) {
            const earliest = Math.min(...future.map((m) => m.nextRetryAt!));
            this.scheduleRetryTimer(earliest);
          }
          return;
        }

        this.emit({ isFlushing: true, lastError: null });
        let earliestFutureRetry: number | null = null;
        let deferredForAuthOutage = false;

        try {
          for (const queued of pending) {
            const latestSettings = await getSettings();
            if (latestSettings.offlineMode) break;

            // Re-read from IndexedDB in case a prior mutation (e.g. create_issue) remapped entityKey/payload
            const mut = await db.mutations.get(queued.id);
            if (!mut || mut.status !== 'pending') continue;

            const isProjectMutation =
              mut.entityType === 'project' || mut.entityType === 'project_item';
            const repo =
              mut.repoFullName && mut.repoFullName !== '__projects__'
                ? await db.repos.get(mut.repoFullName)
                : undefined;
            if (!isProjectMutation && !repo) {
              await db.mutations.delete(mut.id);
              continue;
            }

            const isDemoExecution = repo
              ? repo.isDemo
              : (await db.repos.toArray()).every((r) => r.isDemo) &&
                !latestSettings.githubToken &&
                !latestSettings.viewer;

            await db.mutations.update(mut.id, {
              status: 'syncing',
              attemptStartedAt: Date.now(),
            });

            try {
              if (isDemoExecution) {
                await this.executeDemoMutation(mut);
              } else {
                const resource = isProjectMutation ? 'graphql' : 'core';
                const pausedUntil = requestGovernor.getPausedUntil(resource);
                if (pausedUntil) {
                  await db.mutations.update(mut.id, {
                    status: 'pending',
                    nextRetryAt: pausedUntil,
                    attemptStartedAt: undefined,
                  });
                  earliestFutureRetry =
                    earliestFutureRetry === null
                      ? pausedUntil
                      : Math.min(earliestFutureRetry, pausedUntil);
                  continue;
                }

                const epochBeforeToken = getWorkspaceEpoch();
                let token = await ensureFreshToken(latestSettings.githubToken);
                if (getWorkspaceEpoch() !== epochBeforeToken) {
                  break;
                }
                const postWaitMut = await db.mutations.get(mut.id);
                if (!postWaitMut) continue;
                const freshSettings = await getSettings();
                if (freshSettings.offlineMode) {
                  await db.mutations.update(mut.id, {
                    status: 'pending',
                    attemptStartedAt: undefined,
                  });
                  deferredForAuthOutage = true;
                  break;
                }
                if (!token) {
                  const snapAfter = getAuthSessionSnapshot();
                  const authOutage =
                    snapAfter.configStatus !== 'ready' || snapAfter.authTemporarilyUnavailable;
                  if (authOutage && Boolean(freshSettings.githubToken || freshSettings.viewer)) {
                    // Transient auth config or OAuth verification outage: defer the entire queue
                    // via authDeferUntil so strict mutation order is preserved without spinning.
                    const retryAt = Date.now() + 15_000;
                    this.authDeferUntil = retryAt;
                    await db.mutations.update(mut.id, {
                      status: 'pending',
                      attemptStartedAt: undefined,
                    });
                    earliestFutureRetry =
                      earliestFutureRetry === null
                        ? retryAt
                        : Math.min(earliestFutureRetry, retryAt);
                    deferredForAuthOutage = true;
                    break;
                  }
                  throw new GitHubApiError('Sign in with GitHub to push changes.', 401);
                }
                const currentActorId = freshSettings.viewer?.id;
                if (!mut.actorId || !currentActorId || mut.actorId !== currentActorId) {
                  throw new GitHubApiError(
                    'Queued edit belongs to a different or unauthenticated account and was blocked.',
                    403
                  );
                }

                await requestGovernor.paceWrite(pending.length === 1);

                let deferredDuringRetry = false;
                try {
                  await this.executeGitHubMutation(mut, repo, token);
                } catch (firstErr) {
                  const isUnauthorized =
                    (firstErr instanceof GitHubApiError && firstErr.status === 401) ||
                    (firstErr instanceof GitHubGraphqlError && firstErr.code === 'UNAUTHORIZED');
                  if (isUnauthorized && !freshSettings.githubToken) {
                    token = await ensureFreshToken('', { forceRefresh: true });
                    if (token) {
                      await this.executeGitHubMutation(mut, repo, token);
                    } else {
                      const snapRetry = getAuthSessionSnapshot();
                      if (
                        snapRetry.configStatus !== 'ready' ||
                        snapRetry.authTemporarilyUnavailable
                      ) {
                        const retryAt = Date.now() + 15_000;
                        this.authDeferUntil = retryAt;
                        await db.mutations.update(mut.id, {
                          status: 'pending',
                          attemptStartedAt: undefined,
                        });
                        earliestFutureRetry =
                          earliestFutureRetry === null
                            ? retryAt
                            : Math.min(earliestFutureRetry, retryAt);
                        deferredForAuthOutage = true;
                        deferredDuringRetry = true;
                      } else {
                        throw firstErr;
                      }
                    }
                  } else {
                    throw firstErr;
                  }
                }
                if (deferredDuringRetry) break;
              }
              await db.mutations.delete(mut.id);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              const isRateLimit =
                (err instanceof GitHubApiError && err.isRateLimit) ||
                (err instanceof GitHubGraphqlError && err.code === 'RATE_LIMITED');

              // Rate-limit errors NEVER consume retries or permanently fail queued mutations
              if (isRateLimit) {
                const retryAfterMs =
                  err instanceof GitHubApiError || err instanceof GitHubGraphqlError
                    ? (err.retryAfterMs ?? 60_000)
                    : 60_000;
                const retryAt = Date.now() + retryAfterMs;
                await db.mutations.update(mut.id, {
                  status: 'pending',
                  lastError: message,
                  nextRetryAt: retryAt,
                  attemptStartedAt: undefined,
                });
                earliestFutureRetry =
                  earliestFutureRetry === null ? retryAt : Math.min(earliestFutureRetry, retryAt);
                this.emit({ pausedUntil: retryAt, lastError: message });
                break;
              }

              const isWaitingOnParent = message.includes('Waiting for');
              const nextRetries = isWaitingOnParent ? mut.retries : mut.retries + 1;
              const isAuthErr =
                (err instanceof GitHubApiError &&
                  !err.isRateLimit &&
                  (err.status === 401 || err.status === 403 || err.status === 404)) ||
                (err instanceof GitHubGraphqlError &&
                  (err.code === 'UNAUTHORIZED' ||
                    err.code === 'FORBIDDEN' ||
                    err.code === 'INSUFFICIENT_SCOPES'));
              const retryAt = Date.now() + Math.min(60_000, 1500 * Math.pow(2, Math.max(1, nextRetries)));
              const terminal = isAuthErr || nextRetries >= 4;

              // Build helpful, actionable message + direct GitHub permissions URL for FORBIDDEN errors
              let friendlyMessage = message;
              let errorCode: MutationRecord['errorCode'] = terminal ? 'ERROR' : undefined;
              let helpUrl: string | undefined;

              const isPermissionForbidden =
                (err instanceof GitHubGraphqlError &&
                  (err.code === 'FORBIDDEN' || err.code === 'INSUFFICIENT_SCOPES')) ||
                (err instanceof GitHubApiError && !err.isRateLimit && err.status === 403);

              if (isPermissionForbidden) {
                errorCode =
                  err instanceof GitHubGraphqlError && err.code === 'INSUFFICIENT_SCOPES'
                    ? 'INSUFFICIENT_SCOPES'
                    : 'FORBIDDEN';

                if (mut.entityType === 'project' || mut.entityType === 'project_item') {
                  let ownerLogin =
                    typeof mut.payload.ownerLogin === 'string' ? mut.payload.ownerLogin : '';
                  let ownerType =
                    typeof mut.payload.ownerType === 'string' ? mut.payload.ownerType : '';
                  if (!ownerLogin) {
                    const projKey =
                      typeof mut.payload.projectId === 'string'
                        ? mut.payload.projectId
                        : mut.entityKey;
                    const cachedProj = await db.projects.get(projKey);
                    if (cachedProj) {
                      ownerLogin = cachedProj.ownerLogin;
                      ownerType = cachedProj.ownerType;
                    }
                  }
                  const usingOAuthApp = !latestSettings.githubToken;
                  if (ownerType === 'User' && usingOAuthApp) {
                    friendlyMessage = isPatAllowed()
                      ? 'GitHub Apps can only create or edit Organization Projects v2. Pick an organization as owner, or connect with a Personal Access Token (project scope).'
                      : 'GitHub Apps can only create or edit Organization Projects v2. Pick an organization as owner.';
                    helpUrl = 'https://github.com/settings/installations';
                  } else if (ownerLogin) {
                    friendlyMessage = `GitHub blocked this (${message}). Approve Organization Projects (Read & write) for "${ownerLogin}" on GitHub, then click Retry.`;
                    helpUrl = `https://github.com/organizations/${encodeURIComponent(ownerLogin)}/settings/installations`;
                  } else {
                    friendlyMessage = `GitHub blocked this (${message}). Approve Organization Projects (Read & write) in GitHub App settings, then click Retry.`;
                    helpUrl = 'https://github.com/settings/installations';
                  }
                } else {
                  helpUrl = 'https://github.com/settings/installations';
                }
              } else if (
                (err instanceof GitHubApiError && err.status === 401) ||
                (err instanceof GitHubGraphqlError && err.code === 'UNAUTHORIZED')
              ) {
                errorCode = 'UNAUTHORIZED';
              }

              await db.mutations.update(mut.id, {
                status: terminal ? 'error' : 'pending',
                retries: nextRetries,
                lastError: friendlyMessage,
                errorCode,
                helpUrl,
                nextRetryAt: terminal ? undefined : retryAt,
                attemptStartedAt: undefined,
              });
              if (!terminal) {
                earliestFutureRetry =
                  earliestFutureRetry === null ? retryAt : Math.min(earliestFutureRetry, retryAt);
              }
              if (mut.entityType === 'issue' && terminal) {
                await db.issues.update(mut.entityKey, {
                  syncStatus: 'error',
                  lastSyncError: friendlyMessage,
                });
              } else if (mut.entityType === 'project' && terminal) {
                await db.projects.update(mut.entityKey, { syncStatus: 'error' });
              } else if (mut.entityType === 'project_item' && terminal) {
                await db.projectItems.update(mut.entityKey, { syncStatus: 'error' });
              }
              this.emit({ lastError: friendlyMessage });
            }
          }
        } finally {
          this.emit({ isFlushing: false });
          const nowAfter = Date.now();
          // Preserve any remaining future-dated retries (e.g. rate-limit cooldowns) across auth outages
          const futurePending = await db.mutations
            .filter((m) => m.status === 'pending' && Boolean(m.nextRetryAt && m.nextRetryAt > nowAfter))
            .toArray()
            .catch(() => []);
          for (const f of futurePending) {
            if (f.nextRetryAt) {
              earliestFutureRetry =
                earliestFutureRetry === null
                  ? f.nextRetryAt
                  : Math.min(earliestFutureRetry, f.nextRetryAt);
            }
          }
          if (earliestFutureRetry) {
            this.scheduleRetryTimer(earliestFutureRetry);
          }
          // Check if any new mutations were enqueued while we were flushing so none get stranded
          // (skip immediate 120ms reschedule when deferred for an auth config outage or offline mode)
          if (!deferredForAuthOutage) {
            const moreReady = await db.mutations
              .filter((m) => m.status === 'pending' && (!m.nextRetryAt || m.nextRetryAt <= nowAfter))
              .count()
              .catch(() => 0);
            if (moreReady > 0) {
              this.scheduleFlush(120);
            }
          }
        }
      },
      { ifAvailable: true }
    );
  }

  private async remapTempIssueRecords(
    tempId: string,
    canonical: GitHubIssue,
    currentMutationId: string
  ): Promise<void> {
    // Record mapping BEFORE committing so independent useLiveQuery hooks never drop rows mid-remap
    this.remappedTempToCanonical.set(tempId, canonical.id);
    this.remappedCanonicalToTemp.set(canonical.id, tempId);
    if (this.remappedTempToCanonical.size > 200) {
      const oldest = this.remappedTempToCanonical.keys().next().value;
      if (oldest) {
        const mapped = this.remappedTempToCanonical.get(oldest);
        this.remappedTempToCanonical.delete(oldest);
        if (mapped) this.remappedCanonicalToTemp.delete(mapped);
      }
    }

    await db.transaction(
      'rw',
      [db.issues, db.comments, db.mutations, db.drafts, db.timeline, db.projectItems],
      async () => {
        await db.issues.delete(tempId);
        await db.issues.put(canonical);

        const childComments = await db.comments.where('issueKey').equals(tempId).toArray();
        for (const c of childComments) {
          await db.comments.update(c.id, { issueKey: canonical.id, issueNumber: canonical.number });
        }

        const childEvents = await db.timeline.where('issueKey').equals(tempId).toArray();
        for (const ev of childEvents) {
          await db.timeline.update(ev.id, { issueKey: canonical.id });
        }

        const childSubIssues = await db.issues.where('parentIssueKey').equals(tempId).toArray();
        for (const sub of childSubIssues) {
          await db.issues.update(sub.id, {
            parentIssueKey: canonical.id,
            parentIssueNumber: canonical.number,
          });
        }

        const linkedProjectItems = await db.projectItems.where('issueKey').equals(tempId).toArray();
        for (const pi of linkedProjectItems) {
          await db.projectItems.update(pi.id, {
            issueKey: canonical.id,
            issueNumber: canonical.number,
            issueNodeId: canonical.nodeId ?? pi.issueNodeId,
          });
        }

        const draft = await db.drafts.get(`comment::${tempId}`);
        if (draft) {
          await db.drafts.delete(`comment::${tempId}`);
          await db.drafts.put({ ...draft, key: `comment::${canonical.id}` });
        }

        const relatedMuts = await db.mutations
          .filter(
            (m) =>
              m.id !== currentMutationId &&
              (m.entityKey === tempId ||
                m.payload.issueKey === tempId ||
                m.payload.parentIssueKey === tempId ||
                m.payload.childIssueKey === tempId)
          )
          .toArray();

        for (const m of relatedMuts) {
          const nextPayload = { ...m.payload };
          if (m.entityKey === tempId || nextPayload.issueKey === tempId) {
            if (nextPayload.issueKey === tempId) nextPayload.issueKey = canonical.id;
            nextPayload.issueNumber = canonical.number;
            if (canonical.nodeId) nextPayload.issueNodeId = canonical.nodeId;
          }
          if (nextPayload.parentIssueKey === tempId) {
            nextPayload.parentIssueKey = canonical.id;
            nextPayload.parentIssueNumber = canonical.number;
          }
          if (nextPayload.childIssueKey === tempId) {
            nextPayload.childIssueKey = canonical.id;
            if (canonical.githubId) nextPayload.childGithubId = canonical.githubId;
          }
          const nextAffected = m.affectedKeys?.map((k) => (k === tempId ? canonical.id : k));
          await db.mutations.update(m.id, {
            entityKey: m.entityKey === tempId ? canonical.id : m.entityKey,
            payload: nextPayload,
            ...(nextAffected ? { affectedKeys: nextAffected } : {}),
          });
        }
      }
    );
    this.emitRemap(tempId, canonical.id);
  }

  private async executeDemoMutation(mut: MutationRecord): Promise<void> {
    // Brief realistic background latency so user sees subtle optimistic -> synced transition
    await new Promise((r) => setTimeout(r, 120));

    if (mut.op === 'create_issue') {
      const tempId = String(mut.payload.tempId);
      const issue = await db.issues.get(tempId);
      if (issue) {
        const repoIssues = await db.issues.where('repoFullName').equals(mut.repoFullName).toArray();
        const maxNum = repoIssues.reduce((m, i) => Math.max(m, i.number), 100);
        const realNumber = maxNum + 1;
        const realId = `${mut.repoFullName}#${realNumber}`;
        const updated: GitHubIssue = {
          ...issue,
          id: realId,
          githubId: 95000 + realNumber,
          nodeId: `I_demo_${realNumber}`,
          number: realNumber,
          html_url: `https://github.com/${mut.repoFullName}/issues/${realNumber}`,
          syncStatus: 'synced',
          lastSyncError: undefined,
        };
        await this.remapTempIssueRecords(tempId, updated, mut.id);
      }
      return;
    }

    if (mut.op === 'create_project') {
      const tempProjectId = String(mut.payload.tempProjectId);
      const proj = await db.projects.get(tempProjectId);
      if (proj) {
        const realId = `PVT_demo_${Date.now()}`;
        const updated: GitHubProject = { ...proj, id: realId, number: 1, syncStatus: 'synced' };
        await db.transaction('rw', [db.projects, db.projectItems, db.mutations], async () => {
          await db.projects.delete(tempProjectId);
          await db.projects.put(updated);
          const items = await db.projectItems.where('projectId').equals(tempProjectId).toArray();
          for (const it of items) await db.projectItems.update(it.id, { projectId: realId });
          const muts = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.projectId === tempProjectId)
            .toArray();
          for (const m of muts) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempProjectId ? realId : m.entityKey,
              payload: { ...m.payload, projectId: realId },
            });
          }
        });
        this.emitProjectRemap(tempProjectId, realId);
      }
      return;
    }

    if (mut.op === 'add_issue_to_project') {
      const tempItemId = String(mut.payload.tempItemId);
      const item = await db.projectItems.get(tempItemId);
      if (item) {
        const realId = `PVTI_demo_${Date.now()}`;
        await db.transaction('rw', [db.projectItems, db.mutations], async () => {
          await db.projectItems.delete(tempItemId);
          await db.projectItems.put({ ...item, id: realId, syncStatus: 'synced' });
          const muts = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.itemId === tempItemId)
            .toArray();
          for (const m of muts) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempItemId ? realId : m.entityKey,
              payload: { ...m.payload, itemId: realId },
            });
          }
        });
      }
      return;
    }

    if (mut.entityType === 'issue') {
      await db.issues.update(mut.entityKey, { syncStatus: 'synced', lastSyncError: undefined });
    } else if (mut.entityType === 'sub_issue') {
      const childKey = String(mut.payload.childIssueKey ?? '');
      if (childKey) await db.issues.update(childKey, { syncStatus: 'synced', lastSyncError: undefined });
    } else if (mut.entityType === 'comment' && mut.op !== 'delete_comment') {
      await db.comments.update(mut.entityKey, {
        githubId: Math.floor(Math.random() * 900_000) + 10_000,
        syncStatus: 'synced',
      });
    } else if (mut.entityType === 'label' && mut.op !== 'delete_label') {
      await db.labels.update(mut.entityKey, { syncStatus: 'synced' });
    } else if (mut.entityType === 'milestone' && mut.op !== 'delete_milestone') {
      await db.milestones.update(mut.entityKey, { syncStatus: 'synced' });
    } else if (mut.entityType === 'project') {
      await db.projects.update(mut.entityKey, { syncStatus: 'synced' });
    } else if (mut.entityType === 'project_item' && mut.op !== 'remove_issue_from_project') {
      await db.projectItems.update(mut.entityKey, { syncStatus: 'synced' });
    }
  }

  private async executeGitHubMutation(
    mut: MutationRecord,
    repo: RepoRecord | undefined,
    token: string
  ): Promise<void> {
    // Handle GraphQL Projects v2 mutations first (do not require RepoRecord)
    switch (mut.op) {
      case 'create_project': {
        const tempProjectId = String(mut.payload.tempProjectId);
        let ownerId = String(mut.payload.ownerId ?? '');
        if (!ownerId) {
          const ownerLogin = String(mut.payload.ownerLogin ?? '');
          const resolved = ownerLogin ? await githubGraphql.resolveOwnerNodeId(ownerLogin, token) : null;
          if (!resolved?.id) {
            throw new GitHubGraphqlError(
              `Could not resolve GitHub owner "${ownerLogin}" to create project.`,
              'GRAPHQL_ERROR'
            );
          }
          ownerId = resolved.id;
        }
        let created = await githubGraphql.createProjectV2(
          { ownerId, title: String(mut.payload.title) },
          token
        );
        const shortDesc = String(mut.payload.shortDescription ?? '').trim();
        const readme = String(mut.payload.readme ?? '').trim();
        if (shortDesc || readme) {
          created = await githubGraphql.updateProjectV2(
            {
              projectId: created.id,
              ...(shortDesc ? { shortDescription: shortDesc } : {}),
              ...(readme ? { readme } : {}),
            },
            token
          );
        }
        await db.transaction('rw', [db.projects, db.projectItems, db.mutations], async () => {
          await db.projects.delete(tempProjectId);
          await db.projects.put(created);
          const items = await db.projectItems.where('projectId').equals(tempProjectId).toArray();
          for (const it of items) await db.projectItems.update(it.id, { projectId: created.id });
          const related = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.projectId === tempProjectId)
            .toArray();
          for (const m of related) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempProjectId ? created.id : m.entityKey,
              payload: { ...m.payload, projectId: created.id },
            });
          }
        });
        this.emitProjectRemap(tempProjectId, created.id);
        return;
      }

      case 'update_project': {
        const projectId = String(mut.payload.projectId);
        if (projectId.startsWith('temp-proj')) throw new Error('Waiting for project creation to complete');
        const updated = await githubGraphql.updateProjectV2(
          {
            projectId,
            title: mut.payload.title as string | undefined,
            shortDescription: mut.payload.shortDescription as string | undefined,
            readme: mut.payload.readme as string | undefined,
            closed: mut.payload.closed as boolean | undefined,
          },
          token
        );
        await db.projects.put(updated);
        return;
      }

      case 'add_issue_to_project': {
        const tempItemId = String(mut.payload.tempItemId);
        const projectId = String(mut.payload.projectId);
        const issueKey = String(mut.payload.issueKey);
        if (projectId.startsWith('temp-proj')) throw new Error('Waiting for project creation to complete');
        const issue = await db.issues.get(issueKey);
        const contentId = String(mut.payload.issueNodeId ?? issue?.nodeId ?? '');
        if (!contentId) {
          if (issue && issue.number <= 0) throw new Error('Waiting for issue creation to complete');
          throw new Error('Missing GitHub node ID for issue — refresh the repository to sync it.');
        }
        const { itemId } = await githubGraphql.addProjectV2ItemById({ projectId, contentId }, token);
        const statusFieldId = mut.payload.statusFieldId as string | null | undefined;
        const statusOptionId = mut.payload.statusOptionId as string | null | undefined;
        if (statusFieldId && statusOptionId && !statusFieldId.startsWith('temp-proj')) {
          await githubGraphql.updateProjectV2ItemFieldValue(
            {
              projectId,
              itemId,
              fieldId: statusFieldId,
              value: { singleSelectOptionId: statusOptionId },
            },
            token
          );
        }
        const existingItem = await db.projectItems.get(tempItemId);
        const ackedAt = Date.now();
        await db.transaction('rw', [db.projectItems, db.mutations], async () => {
          if (existingItem) {
            await db.projectItems.delete(tempItemId);
            await db.projectItems.put({
              ...existingItem,
              id: itemId,
              ackedAt,
              syncStatus: 'synced',
            });
          }
          const related = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.itemId === tempItemId)
            .toArray();
          for (const m of related) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempItemId ? itemId : m.entityKey,
              payload: { ...m.payload, itemId },
            });
          }
        });
        return;
      }

      case 'remove_issue_from_project': {
        const projectId = String(mut.payload.projectId);
        const itemId = String(mut.payload.itemId);
        if (!itemId.startsWith('temp-pvti') && !projectId.startsWith('temp-proj')) {
          await githubGraphql.deleteProjectV2Item({ projectId, itemId }, token);
        }
        return;
      }

      case 'update_project_item_field': {
        const projectId = String(mut.payload.projectId);
        const itemId = String(mut.payload.itemId);
        const fieldId = String(mut.payload.fieldId);
        if (projectId.startsWith('temp-proj') || itemId.startsWith('temp-pvti')) {
          throw new Error('Waiting for project item creation to complete');
        }
        await githubGraphql.updateProjectV2ItemFieldValue(
          {
            projectId,
            itemId,
            fieldId,
            value: mut.payload.value as Parameters<typeof githubGraphql.updateProjectV2ItemFieldValue>[0]['value'],
          },
          token
        );
        await db.projectItems.update(itemId, { ackedAt: Date.now(), syncStatus: 'synced' });
        return;
      }
    }

    if (!repo) {
      throw new GitHubApiError(`Repository ${mut.repoFullName} is no longer connected.`, 404);
    }
    const { owner, name } = repo;

    switch (mut.op) {
      case 'create_issue': {
        const tempId = String(mut.payload.tempId);
        const existingLocal = await db.issues.get(tempId);
        const raw = await githubApi.createIssue(owner, name, token, {
          title: String(mut.payload.title),
          body: String(mut.payload.body ?? ''),
          labels: (mut.payload.labels as string[]) ?? [],
          assignees: (mut.payload.assignees as string[]) ?? [],
          milestone: (mut.payload.milestone as number | null) ?? null,
          type: (mut.payload.type as string | null | undefined) ?? undefined,
          status: (mut.payload.status as string | null | undefined) ?? undefined,
        });
        const mapped = mapRawIssue(raw, repo.fullName, existingLocal);
        mapped.ackedAt = Date.now();
        // Commit canonical issue immediately so downstream step failures NEVER duplicate the issue!
        await this.remapTempIssueRecords(tempId, mapped, mut.id);

        if (mut.payload.state === 'closed') {
          try {
            await githubApi.updateIssue(owner, name, mapped.number, token, {
              state: 'closed',
              state_reason: (mut.payload.state_reason as IssueStateReason) ?? 'completed',
            });
            await db.issues.update(mapped.id, {
              state: 'closed',
              state_reason: (mut.payload.state_reason as IssueStateReason) ?? 'completed',
              ackedAt: Date.now(),
            });
          } catch {
            // Queue follow-up close without duplicating creation
            await this.enqueueMutation({
              repoFullName: repo.fullName,
              entityType: 'issue',
              entityKey: mapped.id,
              op: 'update_issue',
              payload: {
                issueNumber: mapped.number,
                state: 'closed',
                state_reason: (mut.payload.state_reason as IssueStateReason) ?? 'completed',
              },
              description: `Close #${mapped.number}`,
            });
          }
        }

        // Attach to parent if this was created as a sub-issue (separate failure-isolated step)
        const parentKey = mut.payload.parentIssueKey as string | null | undefined;
        if (parentKey && mapped.githubId) {
          const parent = await db.issues.get(parentKey);
          if (parent && parent.number > 0) {
            try {
              const [pOwner, pRepo] = parent.repoFullName.split('/');
              await githubApi.addSubIssue(pOwner, pRepo, parent.number, mapped.githubId, token);
              await db.issues.update(mapped.id, {
                parentIssueKey: parent.id,
                parentIssueNumber: parent.number,
              });
            } catch {
              await this.enqueueMutation({
                repoFullName: parent.repoFullName,
                entityType: 'sub_issue',
                entityKey: `${parent.id}->${mapped.id}`,
                op: 'add_sub_issue',
                payload: {
                  parentIssueKey: parent.id,
                  parentIssueNumber: parent.number,
                  childIssueKey: mapped.id,
                  childGithubId: mapped.githubId,
                },
                affectedKeys: [parent.id, mapped.id],
                description: `Link #${mapped.number} as sub-issue of #${parent.number}`,
              });
            }
          }
        }
        break;
      }

      case 'add_sub_issue': {
        const parentKey = String(mut.payload.parentIssueKey);
        const childKey = String(mut.payload.childIssueKey);
        const [parent, child] = await Promise.all([db.issues.get(parentKey), db.issues.get(childKey)]);
        const parentNumber = parent?.number ?? Number(mut.payload.parentIssueNumber);
        const childGithubId = child?.githubId ?? Number(mut.payload.childGithubId);
        if (parentNumber <= 0 || !childGithubId) {
          throw new Error('Waiting for issue creation to complete');
        }
        const [pOwner, pRepo] = (parent?.repoFullName ?? repo.fullName).split('/');
        await githubApi.addSubIssue(pOwner, pRepo, parentNumber, childGithubId, token);
        if (child) await db.issues.update(child.id, { syncStatus: 'synced' });
        break;
      }

      case 'remove_sub_issue': {
        const parentKey = String(mut.payload.parentIssueKey);
        const childKey = String(mut.payload.childIssueKey);
        const [parent, child] = await Promise.all([db.issues.get(parentKey), db.issues.get(childKey)]);
        const parentNumber = parent?.number ?? Number(mut.payload.parentIssueNumber);
        const childGithubId = child?.githubId ?? Number(mut.payload.childGithubId);
        if (parentNumber > 0 && childGithubId) {
          const [pOwner, pRepo] = (parent?.repoFullName ?? repo.fullName).split('/');
          await githubApi.removeSubIssue(pOwner, pRepo, parentNumber, childGithubId, token);
        }
        if (child) await db.issues.update(child.id, { syncStatus: 'synced' });
        break;
      }

      case 'update_issue': {
        const issueNumber = Number(mut.payload.issueNumber);
        if (issueNumber <= 0) throw new Error('Waiting for issue creation to complete');
        const { issueNumber: _ignored, typeColor: _ignoredColor, ...patch } = mut.payload;
        void _ignored;
        void _ignoredColor;
        const raw = await githubApi.updateIssue(owner, name, issueNumber, token, patch);
        const existing = await db.issues.get(mut.entityKey);
        const mapped = mapRawIssue(raw, repo.fullName, existing);
        mapped.ackedAt = Date.now();
        // Preserve any newer pending edits that arrived while this PATCH was in flight
        const newerMuts = await db.mutations
          .where('entityKey')
          .equals(mut.entityKey)
          .filter((m) => m.id !== mut.id)
          .toArray();
        await db.issues.put(overlayPendingMutations(mapped, newerMuts));
        break;
      }

      case 'update_issue_fields': {
        const issueNumber = Number(mut.payload.issueNumber);
        if (issueNumber <= 0) throw new Error('Waiting for issue creation to complete');
        const fieldVals = (mut.payload.issueFieldValues as IssueFieldValueEntry[] | undefined) ?? [];
        const entries = fieldVals
          .filter(
            (v) =>
              v.value !== null &&
              v.value !== '' &&
              !(Array.isArray(v.value) && v.value.length === 0)
          )
          .map((v) => ({
            field_id: v.fieldId,
            value: v.value as string | number | string[],
          }));
        await githubApi.setIssueFieldValues(owner, name, issueNumber, token, entries);
        await db.issues.update(mut.entityKey, {
          issueFieldsLoadedAt: new Date().toISOString(),
          ackedAt: Date.now(),
          syncStatus: 'synced',
        });
        break;
      }

      case 'lock_issue': {
        await githubApi.lockIssue(
          owner,
          name,
          Number(mut.payload.issueNumber),
          token,
          mut.payload.lock_reason as LockReason | undefined
        );
        await db.issues.update(mut.entityKey, { syncStatus: 'synced' });
        break;
      }

      case 'unlock_issue': {
        await githubApi.unlockIssue(owner, name, Number(mut.payload.issueNumber), token);
        await db.issues.update(mut.entityKey, { syncStatus: 'synced' });
        break;
      }

      case 'create_comment': {
        const issueNumber = Number(mut.payload.issueNumber);
        if (issueNumber <= 0) throw new Error('Waiting for issue creation');
        const raw = await githubApi.createComment(owner, name, issueNumber, token, String(mut.payload.body));
        const entityKeyOverride =
          typeof mut.payload.issueKey === 'string' ? mut.payload.issueKey : undefined;
        const mapped = mapRawComment(raw, repo.fullName, issueNumber, entityKeyOverride);
        await db.transaction('rw', db.comments, async () => {
          await db.comments.delete(String(mut.payload.tempCommentId));
          await db.comments.put(mapped);
        });
        break;
      }

      case 'update_comment': {
        const ghId = Number(mut.payload.githubCommentId);
        if (!ghId) return;
        await githubApi.updateComment(owner, name, ghId, token, String(mut.payload.body));
        await db.comments.update(mut.entityKey, { syncStatus: 'synced' });
        break;
      }

      case 'delete_comment': {
        const ghId = Number(mut.payload.githubCommentId);
        if (ghId) await githubApi.deleteComment(owner, name, ghId, token);
        break;
      }

      case 'toggle_issue_reaction': {
        const issueNumber = Number(mut.payload.issueNumber);
        const content = mut.payload.content as ReactionContent;
        const remove = Boolean(mut.payload.remove);
        if (remove) {
          let reactionId = mut.payload.reactionId as number | undefined;
          if (!reactionId) {
            const settings = await getSettings();
            const list = await githubApi.listIssueReactions(owner, name, issueNumber, token);
            const found = list.find((r) => r.content === content && r.user.login === settings.viewer?.login);
            reactionId = found?.id;
          }
          if (reactionId) {
            await githubApi.deleteIssueReaction(owner, name, issueNumber, reactionId, token);
          }
        } else {
          const created = await githubApi.createIssueReaction(owner, name, issueNumber, token, content);
          const issue = await db.issues.get(String(mut.payload.issueKey));
          if (issue && created.id) {
            await db.issues.update(issue.id, {
              reactions: {
                ...issue.reactions,
                viewerReactionIds: { ...issue.reactions.viewerReactionIds, [content]: created.id },
              },
            });
          }
        }
        break;
      }

      case 'toggle_comment_reaction': {
        const ghCommentId = Number(mut.payload.githubCommentId);
        if (!ghCommentId) return;
        const content = mut.payload.content as ReactionContent;
        const remove = Boolean(mut.payload.remove);
        if (remove && mut.payload.reactionId) {
          await githubApi.deleteCommentReaction(owner, name, ghCommentId, Number(mut.payload.reactionId), token);
        } else if (!remove) {
          const created = await githubApi.createCommentReaction(owner, name, ghCommentId, token, content);
          const comment = await db.comments.get(String(mut.payload.commentId));
          if (comment && created.id) {
            await db.comments.update(comment.id, {
              reactions: {
                ...comment.reactions,
                viewerReactionIds: { ...comment.reactions.viewerReactionIds, [content]: created.id },
              },
            });
          }
        }
        break;
      }

      case 'create_label': {
        const raw = await githubApi.createLabel(owner, name, token, {
          name: String(mut.payload.name),
          color: String(mut.payload.color),
          description: String(mut.payload.description ?? ''),
        });
        await db.labels.put(mapRawLabel(raw, repo.fullName));
        break;
      }

      case 'update_label': {
        const raw = await githubApi.updateLabel(owner, name, String(mut.payload.currentName), token, {
          new_name: String(mut.payload.new_name),
          color: String(mut.payload.color),
          description: String(mut.payload.description ?? ''),
        });
        await db.labels.put(mapRawLabel(raw, repo.fullName));
        break;
      }

      case 'delete_label': {
        await githubApi.deleteLabel(owner, name, String(mut.payload.name), token);
        break;
      }

      case 'create_milestone': {
        const raw = await githubApi.createMilestone(owner, name, token, {
          title: String(mut.payload.title),
          description: String(mut.payload.description ?? ''),
          due_on: (mut.payload.due_on as string | null) ?? null,
        });
        const mapped = mapRawMilestone(raw, repo.fullName);
        await db.transaction('rw', db.milestones, async () => {
          await db.milestones.delete(String(mut.payload.tempId));
          await db.milestones.put(mapped);
        });
        break;
      }

      case 'update_milestone': {
        const raw = await githubApi.updateMilestone(owner, name, Number(mut.payload.number), token, {
          title: mut.payload.title as string | undefined,
          description: mut.payload.description as string | undefined,
          due_on: mut.payload.due_on as string | null | undefined,
          state: mut.payload.state as 'open' | 'closed' | undefined,
        });
        await db.milestones.put(mapRawMilestone(raw, repo.fullName));
        break;
      }

      case 'delete_milestone': {
        await githubApi.deleteMilestone(owner, name, Number(mut.payload.number), token);
        break;
      }
    }
  }

  async retryMutation(mutationId: string): Promise<void> {
    await db.mutations.update(mutationId, {
      status: 'pending',
      nextRetryAt: 0,
      lastError: undefined,
      errorCode: undefined,
      helpUrl: undefined,
    });
    await this.flushMutations();
  }

  async discardMutation(mutationId: string): Promise<void> {
    const mut = await db.mutations.get(mutationId);
    if (!mut) return;
    await db.mutations.delete(mutationId);

    // Clear syncStatus and invalidate cached ETag so remote truth is re-fetched instead of stuck behind 304
    if (mut.entityType === 'issue') {
      await db.issues.update(mut.entityKey, { syncStatus: 'synced', lastSyncError: undefined });
      if (mut.repoFullName) {
        await db.httpCache.where('repoFullName').equals(mut.repoFullName).delete();
        void this.pollOpenIssue(mut.entityKey, { force: true });
      }
    } else if (mut.entityType === 'comment') {
      await db.comments.update(mut.entityKey, { syncStatus: 'synced' });
      const issueKey = typeof mut.payload.issueKey === 'string' ? mut.payload.issueKey : null;
      if (issueKey) void this.pollOpenIssue(issueKey, { force: true });
    } else if (mut.entityType === 'project') {
      if (mut.op === 'create_project' && mut.entityKey.startsWith('temp-proj')) {
        await db.projects.delete(mut.entityKey);
        await db.projectItems.where('projectId').equals(mut.entityKey).delete();
      } else {
        await db.projects.update(mut.entityKey, { syncStatus: 'synced' });
        void this.syncProjectItems(mut.entityKey);
      }
    } else if (mut.entityType === 'project_item') {
      await db.projectItems.update(mut.entityKey, { syncStatus: 'synced' });
      const projectId = typeof mut.payload.projectId === 'string' ? mut.payload.projectId : null;
      if (projectId) void this.syncProjectItems(projectId);
    } else if ((mut.entityType === 'label' || mut.entityType === 'milestone') && mut.repoFullName) {
      await db.repos.update(mut.repoFullName, { etagLabels: undefined, etagMilestones: undefined });
      void this.syncRepoMetadata(mut.repoFullName, { background: false });
    }
  }

  // ==================== REPOSITORY CONNECT, DELTA SYNC & PRELOADING ====================

  async connectRepository(repoInput: string): Promise<RepoRecord> {
    const cleaned = repoInput
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/\/$/, '');
    const [owner, repo] = cleaned.split('/');
    if (!owner || !repo) {
      throw new Error('Enter a repository in owner/repo format (e.g. facebook/react)');
    }
    const settings = await getSettings();
    const token = await ensureFreshToken(settings.githubToken);
    const record = await githubApi.getRepo(owner, repo, token);
    await db.repos.put(record);
    await updateSettings({ activeRepo: record.fullName });
    void this.syncRepo(record.fullName, { full: true });
    return record;
  }

  /**
   * Resolves a direct deep link (`owner/repo#number`) into IndexedDB.
   * Connects the repository automatically if accessible, or reports `auth_required` / `not_found`.
   */
  async resolveDeepLinkIssue(
    issueId: string
  ): Promise<{
    status: 'found' | 'auth_required' | 'not_found' | 'error';
    canonicalIssueId?: string;
    message?: string;
  }> {
    const existing = await db.issues.get(issueId);
    if (existing) {
      void this.prefetchIssueDetails(existing.id);
      return { status: 'found', canonicalIssueId: existing.id };
    }

    const hashIdx = issueId.lastIndexOf('#');
    if (hashIdx <= 0) return { status: 'not_found', message: 'Invalid issue link.' };
    const repoFullName = issueId.slice(0, hashIdx);
    const issueNumber = Number(issueId.slice(hashIdx + 1));
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo || !Number.isFinite(issueNumber) || issueNumber <= 0) {
      return { status: 'not_found', message: 'Invalid issue link.' };
    }

    // Check for case-insensitive match in IndexedDB first (e.g. URL `madetrail/...` vs canonical `MadeTrail/...`)
    const lowerRepo = repoFullName.toLowerCase();
    const matchedRepo = (await db.repos.toArray()).find((r) => r.fullName.toLowerCase() === lowerRepo);
    if (matchedRepo) {
      const canonicalExisting = await db.issues.get(`${matchedRepo.fullName}#${issueNumber}`);
      if (canonicalExisting) {
        void this.prefetchIssueDetails(canonicalExisting.id);
        return { status: 'found', canonicalIssueId: canonicalExisting.id };
      }
    }

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { status: 'error', message: 'You are offline and this issue is not cached locally yet.' };
    }

    const token = await ensureFreshToken(settings.githubToken);

    try {
      let canonicalRepoFullName = matchedRepo?.fullName ?? repoFullName;
      if (!matchedRepo) {
        const repoRecord = await githubApi.getRepo(owner, repo, token);
        canonicalRepoFullName = repoRecord.fullName;
        await db.repos.put(repoRecord);
        void this.syncRepo(repoRecord.fullName, { full: true });
      }

      const [canonOwner, canonRepo] = canonicalRepoFullName.split('/');
      const raw = await githubApi.getIssue(canonOwner, canonRepo, issueNumber, token);
      if ('pull_request' in raw) {
        return {
          status: 'not_found',
          message: `#${issueNumber} is a pull request, not a GitHub issue.`,
        };
      }
      const mapped = mapRawIssue(raw, canonicalRepoFullName);
      await db.issues.put(mapped);
      void this.prefetchIssueDetails(mapped.id);
      return { status: 'found', canonicalIssueId: mapped.id };
    } catch (err) {
      if (err instanceof GitHubApiError) {
        if (!token && (err.status === 401 || err.status === 403 || err.status === 404)) {
          return {
            status: 'auth_required',
            message: `Sign in with GitHub to view ${repoFullName}#${issueNumber}.`,
          };
        }
        if (err.status === 404) {
          return {
            status: 'not_found',
            message: `Could not find ${repoFullName}#${issueNumber} (or your account does not have access).`,
          };
        }
        return { status: 'error', message: err.message };
      }
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to load issue from GitHub.',
      };
    }
  }

  async removeRepository(fullName: string): Promise<void> {
    await db.transaction(
      'rw',
      [
        db.repos,
        db.issues,
        db.comments,
        db.timeline,
        db.labels,
        db.milestones,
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
        db.readState,
        db.drafts,
        db.httpCache,
      ],
      async () => {
        await db.repos.delete(fullName);
        await db.issues.where('repoFullName').equals(fullName).delete();
        await db.comments.where('repoFullName').equals(fullName).delete();
        await db.timeline.where('repoFullName').equals(fullName).delete();
        await db.labels.where('repoFullName').equals(fullName).delete();
        await db.milestones.where('repoFullName').equals(fullName).delete();
        await db.projectItems.where('repoFullName').equals(fullName).delete();
        await db.pullRequests.where('repoFullName').equals(fullName).delete();
        await db.pullReviews.where('repoFullName').equals(fullName).delete();
        await db.pullReviewComments.where('repoFullName').equals(fullName).delete();
        await db.discussions.where('repoFullName').equals(fullName).delete();
        await db.discussionComments.where('repoFullName').equals(fullName).delete();
        const lowerFull = fullName.toLowerCase();
        await db.reportBlobs.where('repoFullName').equals(lowerFull).delete();
        await db.reportDataTokens.delete(lowerFull);
        await db.reportSourceGrants.where('reportRepo').equals(lowerFull).delete();
        await db.reportSourceGrants.where('dataRepo').equals(lowerFull).delete();
        await db.collaborators.where('repoFullName').equals(fullName).delete();
        await db.mutations.where('repoFullName').equals(fullName).delete();
        await db.readState.where('issueKey').startsWith(`${fullName}#`).delete();
        await db.drafts.where('key').startsWith(`comment::${fullName}#`).delete();
        await db.drafts.where('key').startsWith(`comment::${fullName}!`).delete();
        await db.httpCache.where('repoFullName').equals(fullName).delete();
      }
    );
    this.repoHeartbeatCache.delete(fullName);
    this.discussionCategoriesCache.delete(fullName);
    this.discussionsForbiddenSet.delete(fullName);
    this.emit({
      discussionsForbiddenRepos: Array.from(this.discussionsForbiddenSet),
      discussionsAccessError: this.discussionsForbiddenSet.size > 0 ? 'forbidden' : null,
    });
    const settings = await getSettings();
    if (settings.activeRepo === fullName) {
      await updateSettings({ activeRepo: 'all' });
    }
  }

  /**
   * 0-cost stable-URL ETag head probe for a repository (304 Not Modified = 0 primary quota).
   * Automatically triggers ascending catch-up if >1 page of issues changed between polls.
   */
  async pollRepoHead(
    fullName: string,
    options: { background?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ changed: boolean; notModified: boolean }> {
    if (this.repoPollInFlight.has(fullName)) return { changed: false, notModified: false };
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { changed: false, notModified: false };
    }
    const repo = await db.repos.get(fullName);
    if (!repo || repo.isDemo) return { changed: false, notModified: false };

    let token = await ensureFreshToken(settings.githubToken);
    if (options.background && !requestGovernor.canRunBackgroundPoll('core', Boolean(token), Date.now(), true)) {
      return { changed: false, notModified: false };
    }

    this.repoPollInFlight.add(fullName);
    if (options.background) this.emit({ isBackgroundSyncing: true });

    try {
      const actorId = settings.viewer?.id ?? null;
      const canonicalUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues?state=all&sort=updated&direction=desc&per_page=50`;
      const cacheKey = makeHttpCacheKey(actorId, canonicalUrl);
      const cached = await db.httpCache.get(cacheKey);

      let head: Awaited<ReturnType<typeof githubApi.fetchIssuesHead>>;
      try {
        head = await githubApi.fetchIssuesHead(repo.owner, repo.name, token, {
          etag: cached?.etag,
          lastModified: cached?.lastModified,
          perPage: 50,
          signal: options.signal,
        });
      } catch (firstErr) {
        if (firstErr instanceof GitHubApiError && firstErr.status === 401 && !settings.githubToken) {
          token = await ensureFreshToken('', { forceRefresh: true });
          if (!token) throw firstErr;
          head = await githubApi.fetchIssuesHead(repo.owner, repo.name, token, {
            etag: cached?.etag,
            lastModified: cached?.lastModified,
            perPage: 50,
            signal: options.signal,
          });
        } else {
          throw firstErr;
        }
      }

      const checkedAt = Date.now();
      this.emit({ lastCheckedAt: checkedAt });

      if (head.notModified) {
        await db.transaction('rw', [db.repos, db.httpCache], async () => {
          const curRepo = await db.repos.get(fullName);
          if (curRepo) {
            await db.repos.update(fullName, {
              cacheHits304: (curRepo.cacheHits304 ?? 0) + 1,
            });
          }
          if (cached) {
            await db.httpCache.update(cacheKey, { checkedAt });
          }
        });
        return { changed: false, notModified: true };
      }

      const prevWatermark = cached?.watermark;
      let highestWatermark = head.newestRawUpdatedAt ?? prevWatermark;

      // Determine up-front whether multi-page catch-up is required; defer saving ETag until catch-up completes
      const needsCatchUp = Boolean(
        prevWatermark &&
          head.rawCount >= 50 &&
          head.oldestRawUpdatedAt &&
          head.oldestRawUpdatedAt >= prevWatermark
      );

      // Apply first page atomically with field-level outbox rebase
      const applied = await applyRemoteIssuesTransactional({
        repoFullName: fullName,
        rawIssues: head.issues,
        actorId,
        startedAt: head.startedAt,
        cacheEntry: needsCatchUp
          ? null
          : {
              key: cacheKey,
              scope: 'repo_issues',
              repoFullName: fullName,
              url: canonicalUrl,
              etag: head.etag,
              lastModified: head.lastModified,
              watermark: highestWatermark,
              checkedAt,
              changedAt: checkedAt,
            },
      });

      const allChangedIds = [...applied.changedIssueIds];

      // Multi-page catch-up if >=50 items changed and oldest row on page 1 is still >= prevWatermark
      if (!applied.aborted && needsCatchUp && prevWatermark) {
        const overlapMs = Math.max(0, Date.parse(prevWatermark) - 120_000);
        const overlapSince = new Date(overlapMs).toISOString();
        const catchUp = await githubApi.fetchIssuesCatchUp(repo.owner, repo.name, token, {
          since: overlapSince,
          maxPages: 5,
          signal: options.signal,
        });
        if (catchUp.highestUpdatedAt && (!highestWatermark || catchUp.highestUpdatedAt > highestWatermark)) {
          highestWatermark = catchUp.highestUpdatedAt;
        }
        const catchApplied = await applyRemoteIssuesTransactional({
          repoFullName: fullName,
          rawIssues: catchUp.issues,
          actorId,
          startedAt: catchUp.startedAt,
          // Always advance watermark (leaving ETag unset if incomplete) so >500-item bursts
          // never infinite-loop re-fetching the exact same 5 pages every tick
          cacheEntry: {
            key: cacheKey,
            scope: 'repo_issues',
            repoFullName: fullName,
            url: canonicalUrl,
            etag: catchUp.complete ? head.etag : undefined,
            lastModified: catchUp.complete ? head.lastModified : undefined,
            watermark: highestWatermark,
            checkedAt: Date.now(),
            changedAt: Date.now(),
          },
        });
        allChangedIds.push(...catchApplied.changedIssueIds);
      }

      if (!applied.aborted) {
        await db.repos.update(fullName, {
          lastSyncedAt: highestWatermark ?? new Date().toISOString(),
        });
      }

      if (allChangedIds.length > 0) {
        this.emitRemoteUpdate(Array.from(new Set(allChangedIds)));
        return { changed: true, notModified: false };
      }
      return { changed: false, notModified: false };
    } catch (err) {
      if (err instanceof GitHubApiError && err.isRateLimit) {
        this.emit({ pausedUntil: requestGovernor.getPausedUntil('core') });
      }
      return { changed: false, notModified: false };
    } finally {
      this.repoPollInFlight.delete(fullName);
      if (options.background) this.emit({ isBackgroundSyncing: false });
    }
  }

  /**
   * Live 0-cost ETag watch for the currently open issue:
   * - Conditionally polls `/issues/{n}` (304 = 0 quota)
   * - Always runs a 0-cost conditional ETag check on tail `/timeline` (and `/comments` when needed)
   *   so new comments, in-place comment edits, reactions, PR cross-refs, and deletions all appear live!
   * - Handles timeline 100-item page boundary overflow cleanly.
   */
  async pollOpenIssue(
    issueId: string,
    options: { force?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ changed: boolean }> {
    if (this.issuePollInFlight.has(issueId)) return { changed: false };
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { changed: false };
    }
    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return { changed: false };
    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return { changed: false };

    if (options.force) {
      requestGovernor.clearCooldown();
      this.emit({ pausedUntil: null });
    }

    let token = await ensureFreshToken(settings.githubToken);
    if (
      !options.force &&
      !requestGovernor.canRunBackgroundPoll('core', Boolean(token), Date.now(), true)
    ) {
      return { changed: false };
    }

    this.issuePollInFlight.add(issueId);
    try {
      const actorId = settings.viewer?.id ?? null;
      const issueUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}`;
      const issueCacheKey = makeHttpCacheKey(actorId, issueUrl);
      const cachedIssue = options.force ? undefined : await db.httpCache.get(issueCacheKey);

      let res: Awaited<ReturnType<typeof githubApi.getIssueConditional>>;
      try {
        res = await githubApi.getIssueConditional(repo.owner, repo.name, issue.number, token, {
          etag: cachedIssue?.etag,
          lastModified: cachedIssue?.lastModified,
          signal: options.signal,
        });
      } catch (firstErr) {
        if (firstErr instanceof GitHubApiError && firstErr.status === 401 && !settings.githubToken) {
          token = await ensureFreshToken('', { forceRefresh: true });
          if (!token) throw firstErr;
          res = await githubApi.getIssueConditional(repo.owner, repo.name, issue.number, token, {
            etag: cachedIssue?.etag,
            lastModified: cachedIssue?.lastModified,
            signal: options.signal,
          });
        } else {
          throw firstErr;
        }
      }

      const now = Date.now();
      const pausedCoreAfter = requestGovernor.getPausedUntil('core', now);
      const pausedGqlAfter = requestGovernor.getPausedUntil('graphql', now);
      const pausedAfter =
        pausedCoreAfter || pausedGqlAfter
          ? Math.max(pausedCoreAfter ?? 0, pausedGqlAfter ?? 0)
          : null;
      this.emit({ lastCheckedAt: now, pausedUntil: pausedAfter });

      const prevSubTotal = issue.subIssuesSummary?.total ?? 0;
      const prevSubDone = issue.subIssuesSummary?.completed ?? 0;
      let issueChangedCount = 0;

      if (res.notModified && !options.force) {
        this.session304Hits += 1;
        if (cachedIssue) await db.httpCache.update(issueCacheKey, { checkedAt: now });
      } else if (res.issue) {
        const applied = await applyRemoteIssuesTransactional({
          repoFullName: repo.fullName,
          rawIssues: [res.issue],
          actorId,
          startedAt: res.startedAt,
          cacheEntry: {
            key: issueCacheKey,
            scope: 'issue',
            repoFullName: repo.fullName,
            url: issueUrl,
            etag: res.etag,
            lastModified: res.lastModified,
            checkedAt: now,
            changedAt: now,
          },
        });
        if (applied.aborted) return { changed: false };
        issueChangedCount = applied.changedCount;
      }

      // Always check tail timeline conditionally (304 = 0 quota!) so PR cross-refs, comments,
      // and edits are caught even when `/issues/{n}` returns 304 or `pollRepoHead` ran first.
      const updatedIssue = await db.issues.get(issueId);
      const syncedCommentsInDb = await db.comments
        .where('issueKey')
        .equals(issueId)
        .filter((c) => Boolean(c.githubId) && c.syncStatus === 'synced')
        .count();
      const expectedCommentsCount = updatedIssue?.commentsCount ?? issue.commentsCount;
      const commentCountMismatch = expectedCommentsCount !== syncedCommentsInDb;

      const tlBaseUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}/timeline`;
      const tlCacheKey = makeHttpCacheKey(actorId, tlBaseUrl);
      const cachedTl = options.force ? undefined : await db.httpCache.get(tlCacheKey);
      const prevTlFull = this.lastTimelinePageFull.get(issueId) ?? false;
      const baseTlPage = cachedTl?.lastPage ?? 1;
      // If the cached tail page was full (100 items) and comments/issue may have overflowed onto page+1,
      // probe without the stale page's ETag (or directly probe baseTlPage + 1) so GitHub's missing Link-on-304 never hides page K+1!
      const tlPage = prevTlFull && !options.force ? baseTlPage + 1 : baseTlPage;
      const tlEtag =
        options.force || (prevTlFull && tlPage !== baseTlPage) || commentCountMismatch
          ? undefined
          : cachedTl?.etag;

      let tlRes = await githubApi
        .listTimelineConditional(repo.owner, repo.name, issue.number, token, {
          etag: tlEtag,
          page: tlPage,
          maxPages: 4,
          signal: options.signal,
        })
        .catch(() => null);

      // If probing page K+1 returned an empty page (no overflow yet), keep tail pointer at page K
      if (tlRes && !tlRes.notModified && tlPage > baseTlPage && tlRes.events.length === 0) {
        this.lastTimelinePageFull.set(issueId, true);
        tlRes = null;
      }

      const newCommentIds: string[] = [];
      const updatedCommentIds: string[] = [];
      let newTimelineCount = 0;

      if (tlRes) {
        if (tlRes.notModified) {
          this.session304Hits += 1;
          if (cachedTl) await db.httpCache.update(tlCacheKey, { checkedAt: Date.now() });
        } else {
          this.lastTimelinePageFull.set(issueId, tlRes.lastPageCount >= 100);
          const actRes = await reconcileIssueActivityTransactional({
            repoFullName: repo.fullName,
            issueKey: issueId,
            issueNumber: issue.number,
            actorId,
            rawTimeline: tlRes.events,
            commentsComplete: tlRes.complete,
            cacheEntries: [
              {
                key: tlCacheKey,
                scope: 'timeline',
                repoFullName: repo.fullName,
                url: tlBaseUrl,
                etag: tlRes.etag,
                lastPage: tlRes.lastPage,
                checkedAt: Date.now(),
                changedAt: Date.now(),
              },
            ],
          });
          newCommentIds.push(...actRes.newCommentIds);
          updatedCommentIds.push(...actRes.updatedCommentIds);
          newTimelineCount += actRes.newTimelineCount;
        }
      }

      // Check `/comments` directly (0-cost conditional ETag when unchanged) when:
      // - manual force refresh (catches edits on earlier pages + prunes deleted comments)
      // - DB synced comment count differs from server commentsCount (handles deletions & pollRepoHead race)
      // - timeline failed or returned 304 (catches in-place comment edits & comment reactions!)
      const postTlSyncedCount = await db.comments
        .where('issueKey')
        .equals(issueId)
        .filter((c) => Boolean(c.githubId) && c.syncStatus === 'synced')
        .count();
      const needsFullCommentsScan =
        Boolean(options.force) ||
        postTlSyncedCount !== expectedCommentsCount ||
        !tlRes;
      const shouldProbeCommentsForEdits =
        !needsFullCommentsScan && expectedCommentsCount > 0 && (!tlRes || tlRes.notModified);

      if (needsFullCommentsScan || shouldProbeCommentsForEdits) {
        const commentsBaseUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}/comments`;
        const commentsCacheKey = makeHttpCacheKey(actorId, commentsBaseUrl);
        const cachedComments = needsFullCommentsScan ? undefined : await db.httpCache.get(commentsCacheKey);

        const cRes = await githubApi
          .listCommentsConditional(repo.owner, repo.name, issue.number, token, {
            etag: cachedComments?.etag,
            page: needsFullCommentsScan ? 1 : cachedComments?.lastPage ?? 1,
            maxPages: 5,
            signal: options.signal,
          })
          .catch(() => null);

        if (cRes) {
          if (cRes.notModified) {
            this.session304Hits += 1;
            if (cachedComments) await db.httpCache.update(commentsCacheKey, { checkedAt: Date.now() });
          } else {
            const cRec = await reconcileIssueActivityTransactional({
              repoFullName: repo.fullName,
              issueKey: issueId,
              issueNumber: issue.number,
              actorId,
              rawComments: cRes.comments,
              commentsComplete: cRes.complete,
              cacheEntries:
                cRes.complete && cRes.etag
                  ? [
                      {
                        key: commentsCacheKey,
                        scope: 'comments',
                        repoFullName: repo.fullName,
                        url: commentsBaseUrl,
                        etag: cRes.etag,
                        lastPage: cRes.lastPage,
                        checkedAt: Date.now(),
                        changedAt: Date.now(),
                      },
                    ]
                  : [],
            });
            newCommentIds.push(...cRec.newCommentIds);
            updatedCommentIds.push(...cRec.updatedCommentIds);
          }
        }
      }

      // Refresh sub-issues immediately if summary changed OR cached child count mismatches server summary
      const newSubTotal = updatedIssue?.subIssuesSummary?.total ?? 0;
      const newSubDone = updatedIssue?.subIssuesSummary?.completed ?? 0;
      const cachedSubCount = await db.issues.where('parentIssueKey').equals(issueId).count();
      if (
        options.force ||
        newSubTotal !== prevSubTotal ||
        newSubDone !== prevSubDone ||
        (newSubTotal > 0 && cachedSubCount !== newSubTotal)
      ) {
        await this.prefetchSubIssues(issueId, Boolean(options.force));
      }

      // 1-point GraphQL project status refresh on issue change, force refresh, or every ~60s while viewing
      const lastProjCheck = this.lastIssueProjectCheckAt.get(issueId) ?? 0;
      const periodicProjectCheckDue = Date.now() - lastProjCheck >= 60_000;
      if (
        updatedIssue?.nodeId &&
        token &&
        (issueChangedCount > 0 || options.force || periodicProjectCheckDue) &&
        requestGovernor.canRunBackgroundPoll('graphql', true)
      ) {
        const projStartedAt = Date.now();
        this.lastIssueProjectCheckAt.set(issueId, projStartedAt);
        const projRes = await githubGraphql
          .fetchIssueProjectItems(
            updatedIssue.nodeId,
            issueId,
            repo.fullName,
            updatedIssue.number,
            token,
            options.signal
          )
          .catch(() => null);
        if (projRes) {
          const activeProjItemIds = new Set(
            (
              await db.mutations
                .filter(
                  (m) =>
                    m.entityType === 'project_item' &&
                    (m.status === 'pending' || m.status === 'syncing')
                )
                .toArray()
            ).map((m) => m.entityKey)
          );
          const nowMs = Date.now();
          await db.transaction('rw', [db.projectItems, db.settings], async () => {
            const cur = await db.settings.get('singleton');
            if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;
            const freshIds = new Set(projRes.items.map((pi) => pi.id));
            const existingForIssue = await db.projectItems
              .where('issueKey')
              .equals(issueId)
              .toArray();
            for (const old of existingForIssue) {
              const recentlyAcked =
                typeof old.ackedAt === 'number' &&
                (projStartedAt < old.ackedAt || nowMs - old.ackedAt < PROJECT_ITEM_ACK_GRACE_MS);
              if (
                !freshIds.has(old.id) &&
                !old.id.startsWith('temp-pvti') &&
                !activeProjItemIds.has(old.id) &&
                !recentlyAcked
              ) {
                await db.projectItems.delete(old.id);
              }
            }
            const existingById = new Map(existingForIssue.map((pi) => [pi.id, pi]));
            const toPut = projRes.items.filter((pi) => {
              if (activeProjItemIds.has(pi.id)) return false;
              const prev = existingById.get(pi.id);
              if (!prev) return true;
              if (typeof prev.ackedAt === 'number' && projStartedAt < prev.ackedAt) return false;
              return (
                prev.statusOptionId !== pi.statusOptionId ||
                prev.statusValue !== pi.statusValue ||
                JSON.stringify(prev.fieldValues) !== JSON.stringify(pi.fieldValues)
              );
            });
            if (toPut.length > 0) await db.projectItems.bulkPut(toPut);
          });
        }
      }

      // Conditionally poll native GitHub Issue Field values (0-cost ETag 304; skips if owner has no fields)
      const fieldsChanged = await this.syncIssueFieldValues(issueId, {
        force: options.force,
        signal: options.signal,
      });

      // Quietly refresh official GraphQL linked pull requests with a 5-minute TTL (unless issue changed or forced)
      const lastPrCheck = this.lastIssueLinkedPrCheckAt.get(issueId) ?? 0;
      const shouldCheckLinkedPrs =
        Boolean(options.force) || issueChangedCount > 0 || Date.now() - lastPrCheck >= 300_000;
      const prsChanged = shouldCheckLinkedPrs
        ? await this.syncIssueLinkedPullRequests(issueId, { signal: options.signal }).then((r) => {
            this.lastIssueLinkedPrCheckAt.set(issueId, Date.now());
            return r;
          })
        : false;

      const changed =
        issueChangedCount > 0 ||
        newCommentIds.length > 0 ||
        updatedCommentIds.length > 0 ||
        newTimelineCount > 0 ||
        fieldsChanged ||
        prsChanged;
      if (changed) {
        const allCommentIds = Array.from(new Set([...newCommentIds, ...updatedCommentIds]));
        this.emitRemoteUpdate([issueId], allCommentIds);
      }
      return { changed };
    } catch (err) {
      if (err instanceof GitHubApiError && err.isRateLimit) {
        this.emit({ pausedUntil: requestGovernor.getPausedUntil('core') });
      }
      return { changed: false };
    } finally {
      this.issuePollInFlight.delete(issueId);
    }
  }

  /**
   * 1-point GraphQL heartbeat across all background repos (up to 50).
   * Only repos whose latestUpdatedAt or totalCount changed get a REST head probe!
   * Updates heartbeat cache ONLY after pollRepoHead succeeds so busy/errored polls are never dropped.
   */
  async pollBackgroundReposHeartbeat(
    excludeRepos: Set<string>,
    signal?: AbortSignal
  ): Promise<void> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const token = await ensureFreshToken(settings.githubToken);
    if (!token || !requestGovernor.canRunBackgroundPoll('graphql', true)) return;

    const bgRepos = (await db.repos.filter((r) => !r.isDemo).toArray()).filter(
      (r) => !excludeRepos.has(r.fullName)
    );
    if (bgRepos.length === 0) return;

    const repoByName = new Map(bgRepos.map((r) => [r.fullName, r]));

    try {
      const results = await githubGraphql.fetchReposHeartbeat(bgRepos, token, signal);
      this.emit({ lastCheckedAt: Date.now() });

      for (const r of results) {
        const prev = this.repoHeartbeatCache.get(r.fullName);
        const nextEntry = {
          totalCount: r.totalCount,
          latestUpdatedAt: r.latestUpdatedAt,
        };

        let shouldPoll = false;
        if (!prev) {
          const localLastSync = repoByName.get(r.fullName)?.lastSyncedAt;
          if (r.latestUpdatedAt && (!localLastSync || r.latestUpdatedAt > localLastSync)) {
            shouldPoll = true;
          }
        } else if (prev.latestUpdatedAt !== r.latestUpdatedAt || prev.totalCount !== r.totalCount) {
          shouldPoll = true;
        }

        if (!shouldPoll) {
          this.repoHeartbeatCache.set(r.fullName, nextEntry);
          continue;
        }

        // Only advance heartbeat cache if pollRepoHead actually runs (not skipped due to in-flight or pause)
        if (this.repoPollInFlight.has(r.fullName)) continue;
        if (!requestGovernor.canRunBackgroundPoll('core', true, Date.now(), true)) continue;
        const pollRes = await this.pollRepoHead(r.fullName, { background: true, signal });
        if (pollRes.changed || pollRes.notModified) {
          this.repoHeartbeatCache.set(r.fullName, nextEntry);
        }
      }
    } catch {
      // Non-fatal background heartbeat failure
    }
  }

  async syncRepo(fullName: string, options: { full?: boolean } = {}): Promise<void> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const repo = await db.repos.get(fullName);
    if (!repo) return;

    this.emit({ isSyncing: true, lastError: null });
    const now = new Date().toISOString();

    try {
      if (repo.isDemo) {
        await new Promise((r) => setTimeout(r, 220));
        await db.repos.update(fullName, {
          lastSyncedAt: now,
          cacheHits304: (repo.cacheHits304 ?? 0) + 1,
        });
        return;
      }

      const token = await ensureFreshToken(settings.githubToken);
      const isFull = Boolean(options.full || !repo.lastFullSyncAt);
      const actorId = settings.viewer?.id ?? null;

      if (!isFull) {
        // Fast delta sync: run 0-cost ETag head probe + conditional labels/milestones check!
        await Promise.all([
          this.pollRepoHead(fullName, { background: false }),
          this.syncRepoMetadata(fullName, { background: false }),
        ]);
        return;
      }

      // Smart windowed full sync:
      // 1) All OPEN issues (never crowded out by closed/merged history)
      // 2) CLOSED issues updated within `cacheWindowDays` (default 90d, capped at 300)
      // 3) Labels + milestones in parallel
      const windowDays = settings.cacheWindowDays ?? 90;
      const closedCutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

      const [openIssuesRes, closedIssuesRes, labelsRes, milestonesRes] = await Promise.all([
        githubApi.fetchIssuesByStateWindowed(repo.owner, repo.name, token, {
          state: 'open',
          maxPages: 10,
          maxIssues: 1000,
        }),
        githubApi.fetchIssuesByStateWindowed(repo.owner, repo.name, token, {
          state: 'closed',
          since: closedCutoffIso,
          maxPages: 4,
          maxIssues: 300,
        }),
        githubApi.listLabels(repo.owner, repo.name, token),
        githubApi.listMilestones(repo.owner, repo.name, token),
      ]);

      const combinedIssues = [...openIssuesRes.issues, ...closedIssuesRes.issues];
      let highestWatermark: string | undefined;
      for (const ts of [openIssuesRes.highestUpdatedAt, closedIssuesRes.highestUpdatedAt]) {
        if (ts && (!highestWatermark || ts > highestWatermark)) {
          highestWatermark = ts;
        }
      }

      const canonicalUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues?state=all&sort=updated&direction=desc&per_page=50`;
      await applyRemoteIssuesTransactional({
        repoFullName: fullName,
        rawIssues: combinedIssues,
        actorId,
        startedAt: Date.now(),
        cacheEntry: {
          key: makeHttpCacheKey(actorId, canonicalUrl),
          scope: 'repo_issues',
          repoFullName: fullName,
          url: canonicalUrl,
          watermark: highestWatermark,
          checkedAt: Date.now(),
          changedAt: Date.now(),
        },
      });

      await db.repos.update(fullName, {
        issuesClosedPage: 0,
        issuesClosedOldestAt: closedIssuesRes.oldestUpdatedAt ?? closedCutoffIso,
        issuesClosedComplete: false,
      });

      if (!labelsRes.notModified) {
        const mapped = labelsRes.labels.map((l) => mapRawLabel(l, fullName));
        if (mapped.length > 0) await db.labels.bulkPut(mapped);
      }

      if (!milestonesRes.notModified) {
        const mapped = milestonesRes.milestones.map((m) => mapRawMilestone(m, fullName));
        if (mapped.length > 0) await db.milestones.bulkPut(mapped);
      }

      // Windowed PR sync: all open PRs + closed/merged PRs within `cacheWindowDays` (capped at 200)
      void this.syncRepoPullRequestsWindowed(fullName);

      let etagCollaborators = repo.etagCollaborators;
      try {
        const assigneesRes = await githubApi.listAssigneesConditional(repo.owner, repo.name, token);
        etagCollaborators = assigneesRes.etag ?? etagCollaborators;
        if (!assigneesRes.notModified && assigneesRes.users.length > 0) {
          await db.collaborators.bulkPut(
            assigneesRes.users.map((user) => ({
              id: `${fullName}::${user.login.toLowerCase()}`,
              repoFullName: fullName,
              user,
            }))
          );
        }
      } catch {
        // Non-fatal on repos where assignees list requires permissions
      }

      await db.repos.update(fullName, {
        etagLabels: labelsRes.etag ?? repo.etagLabels,
        etagMilestones: milestonesRes.etag ?? repo.etagMilestones,
        etagCollaborators,
        lastSyncedAt: highestWatermark ?? now,
        lastFullSyncAt: now,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ lastError: msg });
    } finally {
      this.emit({ isSyncing: false });
    }
  }

  /** Refresh labels & milestones conditionally (0-cost ETag 304 when unchanged) */
  async syncRepoMetadata(
    fullName: string,
    options: { background?: boolean } = { background: true }
  ): Promise<void> {
    if (this.metadataPollInFlight.has(fullName)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const repo = await db.repos.get(fullName);
    if (!repo || repo.isDemo) return;
    const token = await ensureFreshToken(settings.githubToken);
    if (
      options.background &&
      !requestGovernor.canRunBackgroundPoll('core', Boolean(token), Date.now(), true)
    ) {
      return;
    }

    this.metadataPollInFlight.add(fullName);
    try {
      const actorId = settings.viewer?.id ?? null;
      const [labelsRes, milestonesRes, assigneesRes] = await Promise.all([
        githubApi.listLabels(repo.owner, repo.name, token, repo.etagLabels).catch(() => null),
        githubApi.listMilestones(repo.owner, repo.name, token, repo.etagMilestones).catch(() => null),
        githubApi
          .listAssigneesConditional(repo.owner, repo.name, token, repo.etagCollaborators)
          .catch(() => null),
      ]);

      this.emit({ lastCheckedAt: Date.now() });

      await db.transaction(
        'rw',
        [db.labels, db.milestones, db.collaborators, db.mutations, db.repos, db.settings],
        async () => {
          const curSettings = await db.settings.get('singleton');
          if (actorId !== null && (curSettings?.viewer?.id ?? null) !== actorId) return;

          const latestRepo = await db.repos.get(fullName);
          if (!latestRepo) return;

          const activeMuts = (
            await db.mutations.where('repoFullName').equals(fullName).toArray()
          ).filter((m) => m.status === 'pending' || m.status === 'syncing');

          let hits = latestRepo.cacheHits304 ?? 0;

          if (labelsRes) {
            if (labelsRes.notModified) {
              hits += 1;
            } else {
              const pendingLabelKeys = new Set<string>();
              for (const m of activeMuts) {
                if (m.entityType !== 'label') continue;
                pendingLabelKeys.add(m.entityKey);
                if (typeof m.payload.currentName === 'string') {
                  pendingLabelKeys.add(`${fullName}::${m.payload.currentName.toLowerCase()}`);
                }
              }
              const mappedLabels = labelsRes.labels.map((l) => mapRawLabel(l, fullName));
              const freshIds = new Set(mappedLabels.map((l) => l.id));
              if (labelsRes.complete) {
                const existing = await db.labels.where('repoFullName').equals(fullName).toArray();
                for (const old of existing) {
                  if (!freshIds.has(old.id) && !pendingLabelKeys.has(old.id)) {
                    await db.labels.delete(old.id);
                  }
                }
              }
              const toPut = mappedLabels.filter((l) => !pendingLabelKeys.has(l.id));
              if (toPut.length > 0) await db.labels.bulkPut(toPut);
            }
          }

          if (milestonesRes) {
            if (milestonesRes.notModified) {
              hits += 1;
            } else {
              const pendingMsKeys = new Set(
                activeMuts.filter((m) => m.entityType === 'milestone').map((m) => m.entityKey)
              );
              const mappedMs = milestonesRes.milestones.map((m) => mapRawMilestone(m, fullName));
              const freshIds = new Set(mappedMs.map((m) => m.id));
              if (milestonesRes.complete) {
                const existing = await db.milestones.where('repoFullName').equals(fullName).toArray();
                for (const old of existing) {
                  if (!freshIds.has(old.id) && old.number > 0 && !pendingMsKeys.has(old.id)) {
                    await db.milestones.delete(old.id);
                  }
                }
              }
              const toPut = mappedMs.filter((m) => !pendingMsKeys.has(m.id));
              if (toPut.length > 0) await db.milestones.bulkPut(toPut);
            }
          }

          if (assigneesRes) {
            if (assigneesRes.notModified) {
              hits += 1;
            } else {
              const mappedCollabs = assigneesRes.users.map((user) => ({
                id: `${fullName}::${user.login.toLowerCase()}`,
                repoFullName: fullName,
                user,
              }));
              const freshIds = new Set(mappedCollabs.map((c) => c.id));
              if (assigneesRes.complete) {
                const existing = await db.collaborators.where('repoFullName').equals(fullName).toArray();
                for (const old of existing) {
                  if (!freshIds.has(old.id)) await db.collaborators.delete(old.id);
                }
              }
              if (mappedCollabs.length > 0) await db.collaborators.bulkPut(mappedCollabs);
            }
          }

          await db.repos.update(fullName, {
            etagLabels: labelsRes ? labelsRes.etag : latestRepo.etagLabels,
            etagMilestones: milestonesRes ? milestonesRes.etag : latestRepo.etagMilestones,
            etagCollaborators: assigneesRes ? assigneesRes.etag : latestRepo.etagCollaborators,
            cacheHits304: hits,
          });
        }
      );

      // Quietly refresh native GitHub Issue Types & Issue Fields for the repo's owner (5m TTL; forced on manual refresh)
      const isViewerPersonal =
        settings.viewer?.login && repo.owner.toLowerCase() === settings.viewer.login.toLowerCase();
      const manualRefresh = !options.background;
      void this.syncOwnerIssueTypesAndFields(
        repo.owner,
        isViewerPersonal ? 'User' : 'Organization',
        manualRefresh
      );
      // Quietly batch-sync official linked PRs for recent repo issues (1 GraphQL point, 2m TTL; forced on manual refresh)
      void this.syncRepoLinkedPullRequests(fullName, manualRefresh);
      // Quietly sync repository Pull Requests list (0-cost ETag 304)
      void this.syncRepoPullRequests(fullName, { force: manualRefresh, background: options.background });
    } catch {
      // Non-fatal
    } finally {
      this.metadataPollInFlight.delete(fullName);
    }
  }

  /** Sync native GitHub Issue Types & Issue Fields definitions for an Org or personal User (5m TTL) */
  async syncOwnerIssueTypesAndFields(
    ownerLogin: string,
    ownerType: 'Organization' | 'User',
    force = false
  ): Promise<void> {
    const key = ownerLogin.toLowerCase();
    const lastSync = this.ownerSchemaSyncedAt.get(key) ?? 0;
    if (!force && Date.now() - lastSync < 5 * 60_000) return;

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) return;

    this.ownerSchemaSyncedAt.set(key, Date.now());
    try {
      const actorId = settings.viewer?.id ?? null;
      const [types, fieldsRes] = await Promise.all([
        ownerType === 'Organization'
          ? githubApi.listOrgIssueTypes(ownerLogin, token)
          : Promise.resolve([]),
        ownerType === 'Organization'
          ? githubApi.listOrgIssueFields(ownerLogin, token)
          : githubApi.listUserIssueFields(ownerLogin, token),
      ]);

      await db.transaction('rw', [db.issueTypes, db.issueFields, db.settings], async () => {
        const cur = await db.settings.get('singleton');
        if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;

        if (ownerType === 'Organization' && types.length > 0) {
          const freshIds = new Set(types.map((t) => t.id));
          const existing = await db.issueTypes
            .filter((t) => t.ownerLogin.toLowerCase() === key)
            .toArray();
          for (const old of existing) {
            if (!freshIds.has(old.id)) await db.issueTypes.delete(old.id);
          }
          await db.issueTypes.bulkPut(types);
        }

        if (!fieldsRes.forbidden && fieldsRes.fields.length > 0) {
          const freshIds = new Set(fieldsRes.fields.map((f) => f.id));
          const existing = await db.issueFields
            .filter((f) => f.ownerLogin.toLowerCase() === key)
            .toArray();
          for (const old of existing) {
            if (!freshIds.has(old.id)) await db.issueFields.delete(old.id);
          }
          await db.issueFields.bulkPut(fieldsRes.fields);
        }
      });
    } catch {
      // Graceful degradation if Issue Types / Issue Fields aren't enabled yet
    }
  }

  /** Conditionally fetch native GitHub Issue Field values for a single issue (0-cost ETag 304) */
  async syncIssueFieldValues(
    issueId: string,
    options: { force?: boolean; signal?: AbortSignal } = {}
  ): Promise<boolean> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return false;
    }
    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return false;
    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return false;

    const ownerFieldsCount = await db.issueFields
      .filter((f) => f.ownerLogin.toLowerCase() === repo.owner.toLowerCase())
      .count();
    if (ownerFieldsCount === 0) return false;

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) return false;

    try {
      const actorId = settings.viewer?.id ?? null;
      const fieldsUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}/issue-field-values`;
      const cacheKey = makeHttpCacheKey(actorId, fieldsUrl);
      const cached = options.force ? undefined : await db.httpCache.get(cacheKey);

      const res = await githubApi.getIssueFieldValuesConditional(
        repo.owner,
        repo.name,
        issue.number,
        token,
        { etag: cached?.etag, signal: options.signal }
      );
      const now = Date.now();
      if (res.notModified) {
        if (cached) await db.httpCache.update(cacheKey, { checkedAt: now });
        return false;
      }

      let changed = false;
      await db.transaction('rw', [db.issues, db.mutations, db.httpCache, db.settings], async () => {
        const cur = await db.settings.get('singleton');
        if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;
        const pendingFieldMut = await db.mutations
          .where('entityKey')
          .equals(issueId)
          .filter(
            (m) =>
              m.op === 'update_issue_fields' && (m.status === 'pending' || m.status === 'syncing')
          )
          .first();
        if (pendingFieldMut) return;

        const latest = await db.issues.get(issueId);
        if (!latest) return;
        if (JSON.stringify(latest.issueFieldValues ?? []) !== JSON.stringify(res.values)) {
          changed = true;
        }
        if (changed || !latest.issueFieldsLoadedAt) {
          await db.issues.update(issueId, {
            issueFieldValues: res.values,
            issueFieldsLoadedAt: new Date().toISOString(),
          });
        }
        await db.httpCache.put({
          key: cacheKey,
          scope: 'issue_fields',
          repoFullName: repo.fullName,
          url: fieldsUrl,
          etag: res.etag,
          checkedAt: now,
          changedAt: now,
        });
      });
      return changed;
    } catch {
      return false;
    }
  }

  /** Batch-sync official linked pull requests for recent issues in a repo (1 GraphQL point, 2m TTL) */
  async syncRepoLinkedPullRequests(repoFullName: string, force = false): Promise<void> {
    const key = repoFullName.toLowerCase();
    const now = Date.now();
    if (!force && (this.repoLinkedPrsForbiddenUntil.get(key) ?? 0) > now) return;
    if (!force && now - (this.repoLinkedPrsSyncedAt.get(key) ?? 0) < 120_000) return;

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const repo = await db.repos.get(repoFullName);
    if (!repo || repo.isDemo) return;
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) return;

    this.repoLinkedPrsSyncedAt.set(key, now);
    const res = await githubGraphql.fetchRepoLinkedPullRequests(repo.owner, repo.name, token);
    if (res.forbidden) {
      this.repoLinkedPrsForbiddenUntil.set(key, Date.now() + 600_000);
      return;
    }
    if (res.byIssueNumber.size === 0) return;

    const actorId = settings.viewer?.id ?? null;
    await db.transaction('rw', [db.issues, db.settings], async () => {
      const cur = await db.settings.get('singleton');
      if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;
      for (const [issueNumber, prs] of res.byIssueNumber.entries()) {
        const issueKey = `${repo.fullName}#${issueNumber}`;
        const existing = await db.issues.get(issueKey);
        if (!existing) continue;
        if (JSON.stringify(existing.linkedPullRequests ?? []) !== JSON.stringify(prs)) {
          await db.issues.update(issueKey, { linkedPullRequests: prs });
        }
      }
    });
  }

  /** Sync official GraphQL linked pull requests for a single issue */
  async syncIssueLinkedPullRequests(
    issueId: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<boolean> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return false;
    }
    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return false;
    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return false;

    const key = repo.fullName.toLowerCase();
    if ((this.repoLinkedPrsForbiddenUntil.get(key) ?? 0) > Date.now()) return false;

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) return false;

    const res = await githubGraphql.fetchIssueLinkedPullRequests(
      repo.owner,
      repo.name,
      issue.number,
      token,
      { signal: options.signal }
    );
    if (res.forbidden) {
      this.repoLinkedPrsForbiddenUntil.set(key, Date.now() + 600_000);
      return false;
    }
    if (res.prs === null) return false;

    let changed = false;
    const actorId = settings.viewer?.id ?? null;
    await db.transaction('rw', [db.issues, db.settings], async () => {
      const cur = await db.settings.get('singleton');
      if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;
      const latest = await db.issues.get(issueId);
      if (!latest) return;
      if (JSON.stringify(latest.linkedPullRequests ?? []) !== JSON.stringify(res.prs)) {
        changed = true;
        await db.issues.update(issueId, { linkedPullRequests: res.prs ?? [] });
      }
    });
    return changed;
  }

  // ==================== PULL REQUESTS LOCAL-FIRST SYNC & COMMENTS ====================

  async createPullRequestCommentLocal(prId: string, body: string): Promise<GitHubComment | null> {
    const pr = await db.pullRequests.get(prId);
    if (!pr) return null;
    const actor = await this.getCurrentActor();
    const now = new Date().toISOString();
    const commentId = this.makeId(`${prId}#c-temp`);

    const comment: GitHubComment = {
      id: commentId,
      repoFullName: pr.repoFullName,
      issueKey: prId,
      issueNumber: pr.number,
      user: actor,
      body,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      html_url: pr.html_url,
      syncStatus: 'pending',
    };

    await db.transaction('rw', [db.comments, db.pullRequests], async () => {
      await db.comments.put(comment);
      await db.pullRequests.update(prId, {
        commentsCount: (pr.commentsCount ?? 0) + 1,
        updated_at: now,
      });
    });

    await this.enqueueMutation({
      repoFullName: pr.repoFullName,
      entityType: 'comment',
      entityKey: commentId,
      op: 'create_comment',
      payload: { tempCommentId: commentId, issueKey: prId, issueNumber: pr.number, body },
      description: `Comment on PR #${pr.number}`,
    });
    return comment;
  }

  /** Conditional 0-cost ETag sync of Pull Requests for a repository */
  async syncRepoPullRequests(
    repoFullName: string,
    options: { force?: boolean; background?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ changed: boolean; forbidden: boolean }> {
    const key = repoFullName.toLowerCase();
    const now = Date.now();
    if (!options.force && (this.repoPullsForbiddenUntil.get(key) ?? 0) > now) {
      return { changed: false, forbidden: true };
    }
    if (this.repoPullsInFlight.has(repoFullName)) {
      return { changed: false, forbidden: false };
    }

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { changed: false, forbidden: false };
    }
    const repo = await db.repos.get(repoFullName);
    if (!repo || repo.isDemo) return { changed: false, forbidden: false };
    const token = await ensureFreshToken(settings.githubToken);

    if (
      options.background &&
      !requestGovernor.canRunBackgroundPoll('core', Boolean(token), now, true)
    ) {
      return { changed: false, forbidden: false };
    }

    this.repoPullsInFlight.add(repoFullName);
    try {
      const actorId = settings.viewer?.id ?? null;
      const pullsUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/pulls?state=all&sort=updated&direction=desc&per_page=50`;
      const cacheKey = makeHttpCacheKey(actorId, pullsUrl);
      const cached = options.force ? undefined : await db.httpCache.get(cacheKey);

      const res = await githubApi.listPullRequestsConditional(repo.owner, repo.name, token, {
        etag: cached?.etag,
        signal: options.signal,
      });

      if (res.forbidden) {
        this.repoPullsForbiddenUntil.set(key, Date.now() + 600_000);
        this.emit({ pullsAccessError: 'forbidden' });
        return { changed: false, forbidden: true };
      }

      if (this.state.pullsAccessError) {
        this.emit({ pullsAccessError: null });
      }

      if (res.notModified) {
        if (cached) await db.httpCache.update(cacheKey, { checkedAt: Date.now() });
        return { changed: false, forbidden: false };
      }

      let changed = false;
      await db.transaction('rw', [db.pullRequests, db.httpCache, db.settings], async () => {
        const cur = await db.settings.get('singleton');
        if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;

        const existingList = await db.pullRequests
          .where('repoFullName')
          .equals(repo.fullName)
          .toArray();
        const existingMap = new Map(existingList.map((p) => [p.id, p]));

        const changedList: GitHubPullRequest[] = [];
        for (const raw of res.pulls) {
          const id = `${repo.fullName}!${raw.number}`;
          const prev = existingMap.get(id);
          const mapped = mapRawPullRequest(raw, repo.fullName, prev);
          if (
            !prev ||
            prev.title !== mapped.title ||
            prev.state !== mapped.state ||
            prev.isDraft !== mapped.isDraft ||
            prev.updated_at !== mapped.updated_at ||
            prev.body !== mapped.body
          ) {
            changed = true;
            changedList.push(mapped);
          }
        }

        if (changedList.length > 0) {
          await db.pullRequests.bulkPut(changedList);
        }

        await db.httpCache.put({
          key: cacheKey,
          scope: 'repo_pulls',
          repoFullName: repo.fullName,
          url: pullsUrl,
          etag: res.etag,
          checkedAt: Date.now(),
          changedAt: changed ? Date.now() : cached?.changedAt,
        });
      });

      return { changed, forbidden: false };
    } catch {
      return { changed: false, forbidden: false };
    } finally {
      this.repoPullsInFlight.delete(repoFullName);
    }
  }

  /** Windowed Pull Request sync: fetches all open PRs + closed/merged PRs within `cacheWindowDays` */
  async syncRepoPullRequestsWindowed(
    repoFullName: string
  ): Promise<{ loaded: number; forbidden: boolean }> {
    const key = repoFullName.toLowerCase();
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { loaded: 0, forbidden: false };
    }
    const repo = await db.repos.get(repoFullName);
    if (!repo || repo.isDemo) return { loaded: 0, forbidden: false };
    const token = await ensureFreshToken(settings.githubToken);

    const windowDays = settings.cacheWindowDays ?? 90;
    const cutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    const [openRes, closedRes] = await Promise.all([
      githubApi.fetchPullRequestsByStateWindowed(repo.owner, repo.name, token, {
        state: 'open',
        maxPages: 5,
        maxPrs: 500,
      }),
      githubApi.fetchPullRequestsByStateWindowed(repo.owner, repo.name, token, {
        state: 'closed',
        cutoffIso,
        maxPages: 3,
        maxPrs: 200,
      }),
    ]);

    if (openRes.forbidden || closedRes.forbidden) {
      this.repoPullsForbiddenUntil.set(key, Date.now() + 600_000);
      this.emit({ pullsAccessError: 'forbidden' });
      return { loaded: 0, forbidden: true };
    }
    if (this.state.pullsAccessError) {
      this.emit({ pullsAccessError: null });
    }

    const combined = [...openRes.pulls, ...closedRes.pulls];
    const existingList = await db.pullRequests
      .where('repoFullName')
      .equals(repo.fullName)
      .toArray();
    const existingMap = new Map(existingList.map((p) => [p.id, p]));
    const toPut: GitHubPullRequest[] = [];
    for (const raw of combined) {
      const id = `${repo.fullName}!${raw.number}`;
      const mapped = mapRawPullRequest(raw, repo.fullName, existingMap.get(id));
      toPut.push(mapped);
    }

    await db.transaction('rw', [db.pullRequests, db.repos], async () => {
      if (toPut.length > 0) await db.pullRequests.bulkPut(toPut);
      await db.repos.update(repo.fullName, {
        prsClosedPage: closedRes.lastPage,
        prsClosedOldestAt: closedRes.oldestUpdatedAt ?? cutoffIso,
        prsClosedComplete: !closedRes.hasMore,
      });
    });

    return { loaded: toPut.length, forbidden: false };
  }

  /** On-demand historical hydration: load the next page (~100) of older closed issues for a repo */
  async loadOlderIssues(
    repoFullName: string
  ): Promise<{ loadedCount: number; hasMore: boolean }> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { loadedCount: 0, hasMore: true };
    }
    const repo = await db.repos.get(repoFullName);
    if (!repo || repo.isDemo) return { loadedCount: 0, hasMore: false };

    const token = await ensureFreshToken(settings.githubToken);
    const actorId = settings.viewer?.id ?? null;
    const existingIds = new Set(
      (await db.issues.where('repoFullName').equals(repoFullName).primaryKeys()) as string[]
    );

    let nextPage = Math.max(1, (repo.issuesClosedPage ?? 0) + 1);
    let totalNewLoaded = 0;
    let hasMore = true;
    let oldestUpdatedAt = repo.issuesClosedOldestAt ?? null;

    // Advance up to 3 pages per click if page 1 overlaps already-cached window items
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await githubApi.fetchIssuesByStateWindowed(repo.owner, repo.name, token, {
        state: 'closed',
        startPage: nextPage,
        maxPages: 1,
        maxIssues: 100,
      });

      if (res.issues.length > 0) {
        await applyRemoteIssuesTransactional({
          repoFullName,
          rawIssues: res.issues,
          actorId,
          startedAt: Date.now(),
          cacheEntry: null,
        });
        for (const raw of res.issues) {
          const id = `${repoFullName}#${raw.number}`;
          if (!existingIds.has(id)) {
            existingIds.add(id);
            totalNewLoaded += 1;
          }
        }
      }

      oldestUpdatedAt = res.oldestUpdatedAt ?? oldestUpdatedAt;
      hasMore = res.hasMore;
      nextPage = res.lastPage + 1;
      if (totalNewLoaded > 0 || !hasMore) break;
    }

    await db.repos.update(repoFullName, {
      issuesClosedPage: nextPage - 1,
      issuesClosedOldestAt: oldestUpdatedAt,
      issuesClosedComplete: !hasMore,
    });

    return { loadedCount: totalNewLoaded, hasMore };
  }

  /** On-demand historical hydration: load the next page (~100) of older merged/closed PRs for a repo */
  async loadOlderPullRequests(
    repoFullName: string
  ): Promise<{ loadedCount: number; hasMore: boolean }> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { loadedCount: 0, hasMore: true };
    }
    const repo = await db.repos.get(repoFullName);
    if (!repo || repo.isDemo) return { loadedCount: 0, hasMore: false };

    const token = await ensureFreshToken(settings.githubToken);
    const startPage = Math.max(1, (repo.prsClosedPage ?? 0) + 1);
    const res = await githubApi.fetchPullRequestsByStateWindowed(repo.owner, repo.name, token, {
      state: 'closed',
      startPage,
      maxPages: 1,
      maxPrs: 100,
    });

    if (res.forbidden) {
      return { loadedCount: 0, hasMore: false };
    }

    const existingList = await db.pullRequests
      .where('repoFullName')
      .equals(repoFullName)
      .toArray();
    const existingMap = new Map(existingList.map((p) => [p.id, p]));
    const toPut = res.pulls.map((raw) =>
      mapRawPullRequest(raw, repoFullName, existingMap.get(`${repoFullName}!${raw.number}`))
    );

    await db.transaction('rw', [db.pullRequests, db.repos], async () => {
      if (toPut.length > 0) await db.pullRequests.bulkPut(toPut);
      await db.repos.update(repoFullName, {
        prsClosedPage: res.lastPage,
        prsClosedOldestAt: res.oldestUpdatedAt ?? repo.prsClosedOldestAt,
        prsClosedComplete: !res.hasMore,
      });
    });

    return { loadedCount: toPut.length, hasMore: res.hasMore };
  }

  /**
   * Explicit user-triggered GitHub Search fallback: queries GitHub Search API for older
   * issues/PRs outside the local cache window and hydrates matching records into IndexedDB.
   */
  async searchGitHubAndHydrate(params: {
    query: string;
    repoFullName?: string | 'all';
    kind: 'issue' | 'pr';
  }): Promise<{ totalCount: number; hydratedCount: number }> {
    const trimmed = params.query.trim();
    if (!trimmed) return { totalCount: 0, hydratedCount: 0 };

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { totalCount: 0, hydratedCount: 0 };
    }
    const token = await ensureFreshToken(settings.githubToken);
    const repos = await db.repos.filter((r) => !r.isDemo).toArray();
    const targetRepos =
      params.repoFullName && params.repoFullName !== 'all'
        ? repos.filter((r) => r.fullName === params.repoFullName)
        : repos.slice(0, 8);
    if (targetRepos.length === 0) return { totalCount: 0, hydratedCount: 0 };

    const repoQualifiers = targetRepos.map((r) => `repo:${r.fullName}`).join(' ');
    const kindQualifier = params.kind === 'pr' ? 'is:pr' : 'is:issue';
    const fullQuery = `${trimmed} ${kindQualifier} ${repoQualifiers}`;

    const res = await githubApi.searchIssuesAndPulls(fullQuery, token, { perPage: 30 });
    let hydratedCount = 0;

    if (params.kind === 'issue') {
      const byRepo = new Map<string, Record<string, unknown>[]>();
      for (const item of res.items) {
        const repoUrl = typeof item.repository_url === 'string' ? item.repository_url : '';
        const match = repoUrl.match(/\/repos\/([^/]+\/[^/]+)$/);
        const repoName = match?.[1] ?? targetRepos[0]?.fullName;
        if (!repoName) continue;
        const list = byRepo.get(repoName) ?? [];
        list.push(item);
        byRepo.set(repoName, list);
      }
      const actorId = settings.viewer?.id ?? null;
      for (const [repoName, rawList] of byRepo.entries()) {
        await applyRemoteIssuesTransactional({
          repoFullName: repoName,
          rawIssues: rawList,
          actorId,
          startedAt: Date.now(),
          cacheEntry: null,
        });
        hydratedCount += rawList.length;
      }
    } else {
      const toPut: GitHubPullRequest[] = [];
      for (const item of res.items) {
        const repoUrl = typeof item.repository_url === 'string' ? item.repository_url : '';
        const match = repoUrl.match(/\/repos\/([^/]+\/[^/]+)$/);
        const repoName = match?.[1] ?? targetRepos[0]?.fullName;
        if (!repoName || typeof item.number !== 'number') continue;
        const existing = await db.pullRequests.get(`${repoName}!${item.number}`);
        const rawPr = {
          ...item,
          merged_at: (item.pull_request as { merged_at?: string | null } | undefined)?.merged_at ?? null,
        };
        toPut.push(mapRawPullRequest(rawPr, repoName, existing));
      }
      if (toPut.length > 0) {
        await db.pullRequests.bulkPut(toPut);
        hydratedCount = toPut.length;
      }
    }

    return { totalCount: res.totalCount, hydratedCount };
  }

  async syncAllPullRequests(repoFullName: string | 'all' = 'all', force = false): Promise<void> {
    if (repoFullName !== 'all') {
      await this.syncRepoPullRequests(repoFullName, { force, background: false });
      return;
    }
    const repos = await db.repos.filter((r) => !r.isDemo).toArray();
    for (const r of repos) {
      await this.syncRepoPullRequests(r.fullName, { force, background: false });
    }
  }

  /** Fetch full PR details (diff stats, conversation comments, timeline, reviews & inline review comments) */
  async syncPullRequestDetails(
    prId: string,
    options: { force?: boolean; signal?: AbortSignal; fromHover?: boolean } = {}
  ): Promise<boolean> {
    if (this.prDetailInFlight.has(prId)) return false;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return false;
    }

    if (options.fromHover && requestGovernor.getStretchFactor('core') > 1) {
      return false;
    }

    const bangIdx = prId.lastIndexOf('!');
    if (bangIdx <= 0) return false;
    const repoFullName = prId.slice(0, bangIdx);
    const prNumber = Number(prId.slice(bangIdx + 1));
    if (!repoFullName.includes('/') || !Number.isFinite(prNumber) || prNumber <= 0) return false;

      const existing = await db.pullRequests.get(prId);
      if (existing) this.touchPullRequestAccess(prId);
      // Freshness gate: avoid redundant 5-call PR detail fetches on hover or reopen when already fresh
    if (
      !options.force &&
      existing?.detailsLoadedAt &&
      existing.detailsLoadedAt >= existing.updated_at
    ) {
      return false;
    }

    const [owner, name] = repoFullName.split('/');
    const token = await ensureFreshToken(settings.githubToken);

    this.prDetailInFlight.add(prId);
    try {
      const actorId = settings.viewer?.id ?? null;
      const prUrl = `https://api.github.com/repos/${owner}/${name}/pulls/${prNumber}`;
      const cacheKey = makeHttpCacheKey(actorId, prUrl);
      const cached = options.force ? undefined : await db.httpCache.get(cacheKey);

      const [prRes, rawComments, rawTimeline, rawReviews, rawReviewComments] = await Promise.all([
        githubApi
          .getPullRequestConditional(owner, name, prNumber, token, {
            etag: cached?.etag,
            signal: options.signal,
          })
          .catch(() => null),
        githubApi.listComments(owner, name, prNumber, token).catch(() => null),
        githubApi.listTimeline(owner, name, prNumber, token).catch(() => null),
        githubApi.listPullReviews(owner, name, prNumber, token, { signal: options.signal }).catch(() => null),
        githubApi
          .listPullReviewComments(owner, name, prNumber, token, { signal: options.signal })
          .catch(() => null),
      ]);

      const nowIso = new Date().toISOString();
      await db.transaction(
        'rw',
        [
          db.pullRequests,
          db.comments,
          db.timeline,
          db.pullReviews,
          db.pullReviewComments,
          db.httpCache,
          db.settings,
        ],
        async () => {
          const cur = await db.settings.get('singleton');
          if (actorId !== null && (cur?.viewer?.id ?? null) !== actorId) return;

          if (prRes && !prRes.notModified && prRes.pull) {
            const mapped = mapRawPullRequest(prRes.pull, repoFullName, existing);
            mapped.detailsLoadedAt = nowIso;
            mapped.commentsLoadedAt = rawComments ? nowIso : mapped.commentsLoadedAt;
            mapped.timelineLoadedAt = rawTimeline ? nowIso : mapped.timelineLoadedAt;
            await db.pullRequests.put(mapped);
            await db.httpCache.put({
              key: cacheKey,
              scope: 'pull_detail',
              repoFullName,
              url: prUrl,
              etag: prRes.etag,
              checkedAt: Date.now(),
              changedAt: Date.now(),
            });
          } else if (existing && (rawComments || rawTimeline)) {
            await db.pullRequests.update(prId, {
              commentsLoadedAt: rawComments ? nowIso : existing.commentsLoadedAt,
              timelineLoadedAt: rawTimeline ? nowIso : existing.timelineLoadedAt,
            });
          }

          if (rawComments) {
            const mappedComments = rawComments.map((c) =>
              mapRawComment(c, repoFullName, prNumber, prId)
            );
            const existingComments = await db.comments.where('issueKey').equals(prId).toArray();
            const pendingIds = new Set(
              existingComments.filter((c) => c.syncStatus === 'pending').map((c) => c.id)
            );
            const freshIds = new Set(mappedComments.map((c) => c.id));
            for (const old of existingComments) {
              if (!freshIds.has(old.id) && !pendingIds.has(old.id)) {
                await db.comments.delete(old.id);
              }
            }
            const toPut = mappedComments.filter((c) => !pendingIds.has(c.id));
            if (toPut.length > 0) await db.comments.bulkPut(toPut);
          }

          if (rawTimeline) {
            const mappedEvents = rawTimeline
              .map((ev, idx) => mapRawTimelineEvent(ev, repoFullName, prId, idx))
              .filter((e): e is GitHubTimelineEvent => e !== null);
            const existingEvents = await db.timeline.where('issueKey').equals(prId).toArray();
            const freshEvIds = new Set(mappedEvents.map((e) => e.id));
            for (const old of existingEvents) {
              if (!freshEvIds.has(old.id) && !old.local) {
                await db.timeline.delete(old.id);
              }
            }
            if (mappedEvents.length > 0) await db.timeline.bulkPut(mappedEvents);
          }

          if (rawReviews) {
            const mappedReviews = rawReviews
              .map((r) => mapRawPullReview(r, repoFullName, prNumber))
              .filter((r): r is GitHubPullReview => r !== null);
            await db.pullReviews.where('prKey').equals(prId).delete();
            if (mappedReviews.length > 0) await db.pullReviews.bulkPut(mappedReviews);
          }

          if (rawReviewComments) {
            const mappedRc = rawReviewComments
              .map((rc) => mapRawPullReviewComment(rc, repoFullName, prNumber))
              .filter((rc): rc is GitHubPullReviewComment => rc !== null);
            await db.pullReviewComments.where('prKey').equals(prId).delete();
            if (mappedRc.length > 0) await db.pullReviewComments.bulkPut(mappedRc);
          }
        }
      );

      return true;
    } catch {
      return false;
    } finally {
      this.prDetailInFlight.delete(prId);
    }
  }

  /** Hydrate a Pull Request deep link (/:owner/:repo/pull/:number) if not yet in IndexedDB */
  async resolveDeepLinkPullRequest(prId: string): Promise<{
    status: 'found' | 'auth_required' | 'not_found' | 'error';
    canonicalPrId?: string;
    message?: string;
  }> {
    const bangIdx = prId.lastIndexOf('!');
    if (bangIdx <= 0) return { status: 'not_found', message: 'Invalid pull request link.' };
    const repoFullName = prId.slice(0, bangIdx);
    const prNumber = Number(prId.slice(bangIdx + 1));
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo || !Number.isFinite(prNumber) || prNumber <= 0) {
      return { status: 'not_found', message: 'Invalid pull request link.' };
    }

    const lowerRepo = repoFullName.toLowerCase();
    const matchedRepo = (await db.repos.toArray()).find((r) => r.fullName.toLowerCase() === lowerRepo);
    if (matchedRepo) {
      const existing = await db.pullRequests.get(`${matchedRepo.fullName}!${prNumber}`);
      if (existing) {
        void this.syncPullRequestDetails(existing.id);
        return { status: 'found', canonicalPrId: existing.id };
      }
    }

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { status: 'error', message: 'You are offline and this pull request is not cached locally yet.' };
    }

    const token = await ensureFreshToken(settings.githubToken);
    try {
      let canonicalRepo = matchedRepo?.fullName ?? repoFullName;
      if (!matchedRepo) {
        const repoRecord = await githubApi.getRepo(owner, repo, token);
        canonicalRepo = repoRecord.fullName;
        await db.repos.put(repoRecord);
        void this.syncRepo(repoRecord.fullName, { full: true });
      }
      const [canonOwner, canonRepo] = canonicalRepo.split('/');
      const res = await githubApi.getPullRequestConditional(canonOwner, canonRepo, prNumber, token);
      if (!res.pull) {
        return { status: 'not_found', message: `Pull request ${repoFullName}#${prNumber} was not found.` };
      }
      const mapped = mapRawPullRequest(res.pull, canonicalRepo);
      await db.pullRequests.put(mapped);
      void this.syncPullRequestDetails(mapped.id, { force: true });
      return { status: 'found', canonicalPrId: mapped.id };
    } catch (err) {
      if (err instanceof GitHubApiError) {
        if (!token && (err.status === 401 || err.status === 403 || err.status === 404)) {
          return { status: 'auth_required', message: `Sign in with GitHub to view PR ${repoFullName}#${prNumber}.` };
        }
        if (err.status === 403) {
          return {
            status: 'error',
            message: 'Grant Pull requests (Read-only) access on GitHub to view pull requests in Cubic.',
          };
        }
        if (err.status === 404) {
          return { status: 'not_found', message: `Could not find PR ${repoFullName}#${prNumber}.` };
        }
      }
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to load pull request from GitHub.',
      };
    }
  }

  /** Return cached Discussion categories + repo node ID for a repository (populated by syncRepoDiscussions) */
  getRepoDiscussionMeta(repoFullName: string): {
    repositoryId: string | null;
    hasDiscussionsEnabled: boolean;
    categories: GitHubDiscussionCategory[];
  } | null {
    return this.discussionCategoriesCache.get(repoFullName) ?? null;
  }

  /** Sync GitHub Discussions for a single repository (works with `Discussions: Read-only`) */
  async syncRepoDiscussions(
    repoFullName: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{
    hasDiscussionsEnabled: boolean;
    categories: GitHubDiscussionCategory[];
    forbidden: boolean;
  }> {
    const repo = await db.repos.get(repoFullName);
    if (repo?.isDemo) {
      return { hasDiscussionsEnabled: true, categories: [], forbidden: false };
    }
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      const cached = this.discussionCategoriesCache.get(repoFullName);
      return {
        hasDiscussionsEnabled: cached?.hasDiscussionsEnabled ?? true,
        categories: cached?.categories ?? [],
        forbidden: false,
      };
    }

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) {
      return { hasDiscussionsEnabled: true, categories: [], forbidden: false };
    }
    const [owner, name] = repoFullName.split('/');
    if (!owner || !name) {
      return { hasDiscussionsEnabled: false, categories: [], forbidden: false };
    }

    const epoch = getWorkspaceEpoch();
    const res = await githubGraphql.fetchRepoDiscussions(owner, name, token, {
      first: 50,
      signal: options.signal,
    });
    if (getWorkspaceEpoch() !== epoch) {
      return { hasDiscussionsEnabled: true, categories: [], forbidden: false };
    }
    if (res.unauthorized) {
      this.emit({ discussionsAccessError: 'unauthorized' });
      return { hasDiscussionsEnabled: true, categories: [], forbidden: false };
    }
    if (res.forbidden) {
      this.discussionsForbiddenSet.add(repoFullName);
      this.emit({
        discussionsAccessError: 'forbidden',
        discussionsForbiddenRepos: Array.from(this.discussionsForbiddenSet),
      });
      return { hasDiscussionsEnabled: true, categories: [], forbidden: true };
    }

    this.discussionsForbiddenSet.delete(repoFullName);
    this.emit({
      discussionsForbiddenRepos: Array.from(this.discussionsForbiddenSet),
      discussionsAccessError: this.discussionsForbiddenSet.size > 0 ? 'forbidden' : null,
    });

    // If repository returned null (inaccessible/transient), never wipe local cached discussions
    if (res.repoMissing) {
      return { hasDiscussionsEnabled: true, categories: [], forbidden: false };
    }

    this.discussionCategoriesCache.set(repoFullName, {
      repositoryId: res.repositoryId,
      hasDiscussionsEnabled: res.hasDiscussionsEnabled,
      categories: res.categories,
    });

    await db.transaction('rw', [db.repos, db.discussions, db.discussionComments], async () => {
      if (getWorkspaceEpoch() !== epoch) return;
      if (!(await db.repos.get(repoFullName))) return;
      const existing = await db.discussions.where('repoFullName').equals(repoFullName).toArray();
      const existingMap = new Map(existing.map((d) => [d.id, d]));
      const nextIds = new Set(res.discussions.map((d) => d.id));
      const merged = res.discussions.map((d) => {
        const prev = existingMap.get(d.id);
        return prev
          ? {
              ...d,
              commentsLoadedAt: prev.commentsLoadedAt,
              lastAccessedAt: prev.lastAccessedAt,
            }
          : d;
      });
      if (merged.length > 0) {
        await db.discussions.bulkPut(merged);
      }
      // Remove deleted discussions + orphaned comments only after a complete, error-free scan
      if (!res.partialError && res.discussions.length < 50) {
        const removedIds = existing.filter((d) => !nextIds.has(d.id)).map((d) => d.id);
        if (removedIds.length > 0) {
          await db.discussions.bulkDelete(removedIds);
          await db.discussionComments.where('discussionKey').anyOf(removedIds).delete();
        }
      }
    });

    return {
      hasDiscussionsEnabled: res.hasDiscussionsEnabled,
      categories: res.categories,
      forbidden: false,
    };
  }

  /** Sync GitHub Discussions across one repo or all connected non-demo repos */
  async syncAllDiscussions(repoFullName: string | 'all' = 'all'): Promise<void> {
    this.emit({ discussionsSyncing: true });
    try {
      if (repoFullName !== 'all') {
        await this.syncRepoDiscussions(repoFullName);
        return;
      }
      const repos = (await db.repos.toArray()).filter((r) => !r.isDemo);
      for (const r of repos) {
        await this.syncRepoDiscussions(r.fullName).catch(() => {});
      }
    } finally {
      this.emit({ discussionsSyncing: false });
    }
  }

  /** Fetch full body and comments for a single Discussion */
  async syncDiscussionDetail(
    discussionKey: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ discussion: GitHubDiscussion | null; forbidden: boolean; unauthorized?: boolean }> {
    const tildeIdx = discussionKey.lastIndexOf('~');
    if (tildeIdx <= 0) return { discussion: null, forbidden: false };
    const repoFullName = discussionKey.slice(0, tildeIdx);
    const num = Number(discussionKey.slice(tildeIdx + 1));
    const [owner, name] = repoFullName.split('/');
    if (!owner || !name || !Number.isFinite(num) || num <= 0) {
      return { discussion: null, forbidden: false };
    }
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { discussion: (await db.discussions.get(discussionKey)) ?? null, forbidden: false };
    }
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) {
      return { discussion: (await db.discussions.get(discussionKey)) ?? null, forbidden: false };
    }
    const epoch = getWorkspaceEpoch();
    const res = await githubGraphql.fetchDiscussionDetail(owner, name, num, token, {
      signal: options.signal,
    });
    if (getWorkspaceEpoch() !== epoch) {
      return { discussion: null, forbidden: false };
    }
    if (res.unauthorized) {
      this.emit({ discussionsAccessError: 'unauthorized' });
      return { discussion: null, forbidden: false, unauthorized: true };
    }
    if (res.forbidden) {
      this.discussionsForbiddenSet.add(repoFullName);
      this.emit({
        discussionsAccessError: 'forbidden',
        discussionsForbiddenRepos: Array.from(this.discussionsForbiddenSet),
      });
      return { discussion: null, forbidden: true };
    }
    if (res.discussion) {
      const existing = await db.discussions.get(res.discussion.id);
      const merged: GitHubDiscussion = {
        ...res.discussion,
        pinned: existing?.pinned ?? res.discussion.pinned,
        lastAccessedAt: Date.now(),
      };
      await db.transaction('rw', [db.repos, db.discussions, db.discussionComments], async () => {
        if (getWorkspaceEpoch() !== epoch) return;
        if (!(await db.repos.get(repoFullName))) return;
        await db.discussions.put(merged);
        await db.discussionComments.where('discussionKey').equals(merged.id).delete();
        if (res.comments.length > 0) {
          await db.discussionComments.bulkPut(res.comments);
        }
      });
      return { discussion: merged, forbidden: false };
    }
    return { discussion: null, forbidden: false };
  }

  /** Hydrate a Report / Discussion deep link (`/:owner/:repo/reports/:number`) if not yet in IndexedDB */
  async resolveDeepLinkDiscussion(discussionKey: string): Promise<{
    status: 'found' | 'auth_required' | 'not_found' | 'error';
    canonicalId?: string;
    message?: string;
  }> {
    const tildeIdx = discussionKey.lastIndexOf('~');
    if (tildeIdx <= 0) return { status: 'not_found', message: 'Invalid report link.' };
    const repoFullName = discussionKey.slice(0, tildeIdx);
    const num = Number(discussionKey.slice(tildeIdx + 1));
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo || !Number.isFinite(num) || num <= 0) {
      return { status: 'not_found', message: 'Invalid report link.' };
    }

    const lowerRepo = repoFullName.toLowerCase();
    const matchedRepo = (await db.repos.toArray()).find((r) => r.fullName.toLowerCase() === lowerRepo);
    if (matchedRepo) {
      const existing = await db.discussions.get(`${matchedRepo.fullName}~${num}`);
      if (existing) {
        void this.syncDiscussionDetail(existing.id).catch(() => {});
        return { status: 'found', canonicalId: existing.id };
      }
    }

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { status: 'error', message: 'You are offline and this report is not cached locally yet.' };
    }
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) {
      return { status: 'auth_required', message: `Sign in with GitHub to view report ${repoFullName}#${num}.` };
    }

    const epoch = getWorkspaceEpoch();
    try {
      let canonicalRepo = matchedRepo?.fullName ?? repoFullName;
      if (!matchedRepo) {
        const repoRecord = await githubApi.getRepo(owner, repo, token);
        if (getWorkspaceEpoch() !== epoch) {
          return { status: 'auth_required', message: 'Session changed while loading report.' };
        }
        canonicalRepo = repoRecord.fullName;
        await db.repos.put(repoRecord);
        void this.syncRepo(repoRecord.fullName, { full: true }).catch(() => {});
      }
      const res = await this.syncDiscussionDetail(`${canonicalRepo}~${num}`);
      if (res.unauthorized) {
        return {
          status: 'auth_required',
          message: 'Your GitHub session expired. Sign in again to view this report.',
        };
      }
      if (res.forbidden) {
        return {
          status: 'error',
          message: 'Grant Discussions (Read-only) access on GitHub to view reports in Cubic.',
        };
      }
      if (!res.discussion) {
        return { status: 'not_found', message: `Report ${repoFullName}#${num} was not found.` };
      }
      return { status: 'found', canonicalId: res.discussion.id };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to load report from GitHub.',
      };
    }
  }

  /** Optional write helper (works if `Discussions: Read & write` is granted) */
  async createDiscussionLocal(input: {
    repoFullName: string;
    categoryId: string;
    title: string;
    body: string;
  }): Promise<GitHubDiscussion> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      throw new Error('Cannot publish a report while offline.');
    }
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) throw new Error('Sign in with GitHub to create a report.');
    let meta = this.discussionCategoriesCache.get(input.repoFullName);
    if (!meta?.repositoryId) {
      await this.syncRepoDiscussions(input.repoFullName);
      meta = this.discussionCategoriesCache.get(input.repoFullName);
    }
    if (!meta?.repositoryId) {
      throw new Error('Could not resolve repository ID. Ensure Discussions are enabled on this repo.');
    }
    const epoch = getWorkspaceEpoch();
    const created = await githubGraphql.createDiscussion(
      {
        repositoryId: meta.repositoryId,
        categoryId: input.categoryId,
        title: input.title,
        body: input.body,
      },
      input.repoFullName,
      token
    );
    if (getWorkspaceEpoch() === epoch) {
      await db.discussions.put(created);
    }
    return created;
  }

  /** Optional write helper (works if `Discussions: Read & write` is granted) */
  async updateDiscussionLocal(
    discussionKey: string,
    patch: { title?: string; body?: string; expectedUpdatedAt?: string }
  ): Promise<GitHubDiscussion> {
    const existing = await db.discussions.get(discussionKey);
    if (!existing) throw new Error('Report not found in local cache.');
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      throw new Error('Cannot edit a report while offline.');
    }
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) throw new Error('Sign in with GitHub to edit this report.');
    const epoch = getWorkspaceEpoch();

    // Optimistic concurrency check: verify remote report was not modified since editing began
    if (patch.expectedUpdatedAt) {
      const [owner, repo] = existing.repoFullName.split('/');
      if (owner && repo) {
        const latest = await githubGraphql.fetchDiscussionDetail(
          owner,
          repo,
          existing.number,
          token
        );
        if (latest.discussion && latest.discussion.updatedAt !== patch.expectedUpdatedAt) {
          if (getWorkspaceEpoch() === epoch) {
            await db.discussions.put({
              ...latest.discussion,
              pinned: existing.pinned,
              commentsLoadedAt: existing.commentsLoadedAt,
            });
          }
          const conflictErr = new Error(
            'This report was updated on GitHub since you started editing. Reload the latest version or overwrite anyway.'
          ) as Error & { code?: string };
          conflictErr.code = 'EDIT_CONFLICT';
          throw conflictErr;
        }
      }
    }

    const updated = await githubGraphql.updateDiscussion(
      {
        discussionId: existing.nodeId,
        title: patch.title ?? existing.title,
        body: patch.body ?? existing.body,
      },
      existing.repoFullName,
      token
    );
    const merged: GitHubDiscussion = {
      ...updated,
      pinned: existing.pinned,
      commentsLoadedAt: existing.commentsLoadedAt,
    };
    if (getWorkspaceEpoch() === epoch) {
      await db.discussions.put(merged);
    }
    return merged;
  }

  /** Optional write helper (works if `Discussions: Read & write` is granted) */
  async addDiscussionCommentLocal(
    discussionKey: string,
    body: string,
    replyToId?: string
  ): Promise<GitHubDiscussionComment> {
    const existing = await db.discussions.get(discussionKey);
    if (!existing) throw new Error('Report not found in local cache.');
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      throw new Error('Cannot post a comment while offline.');
    }
    const token = await ensureFreshToken(settings.githubToken);
    if (!token) throw new Error('Sign in with GitHub to post a comment.');
    const epoch = getWorkspaceEpoch();
    const comment = await githubGraphql.addDiscussionComment(
      {
        discussionId: existing.nodeId,
        body,
        replyToId,
      },
      existing.id,
      existing.repoFullName,
      token
    );
    if (getWorkspaceEpoch() === epoch) {
      await db.transaction('rw', [db.discussions, db.discussionComments], async () => {
        await db.discussionComments.put(comment);
        await db.discussions.update(existing.id, {
          commentsCount: existing.commentsCount + 1,
          updatedAt: comment.createdAt,
        });
      });
    }
    return comment;
  }

  /** Approve reports inside `reportRepo` to fetch data from a different `dataRepo` */
  async grantReportSourceAccess(reportRepo: string, dataRepo: string): Promise<void> {
    const r = reportRepo.trim().toLowerCase();
    const d = dataRepo.trim().toLowerCase();
    if (!r || !d) return;
    await db.reportSourceGrants.put({
      key: `${r}->${d}`,
      reportRepo: r,
      dataRepo: d,
      grantedAt: Date.now(),
    });
  }

  /** Revoke cross-repository report data access approval */
  async revokeReportSourceAccess(reportRepo: string, dataRepo: string): Promise<void> {
    const key = `${reportRepo.trim().toLowerCase()}->${dataRepo.trim().toLowerCase()}`;
    await db.reportSourceGrants.delete(key);
  }

  /** Save a local-only Fine-Grained PAT for reading report data from a specific repo (wiped on logout) */
  async saveReportDataToken(repoFullName: string, token: string, label?: string): Promise<void> {
    await this.saveReportDataTokensBulk([repoFullName], token, label);
  }

  /** Save a local-only Fine-Grained PAT for one or more report data repositories at once */
  async saveReportDataTokensBulk(
    repoFullNames: string[],
    token: string,
    label?: string
  ): Promise<number> {
    if (!isPatAllowed()) {
      await waitForAuthConfig();
    }
    if (!isPatAllowed()) {
      throw new Error(
        isPatDisabled()
          ? 'Personal Access Tokens are disabled on this instance. Grant Contents: Read-only on your GitHub App installation instead.'
          : 'Could not verify whether Personal Access Tokens are enabled on this host. Please try again.'
      );
    }
    const cleanToken = token.trim();
    const validKeys = Array.from(
      new Set(
        repoFullNames
          .map((r) => r.trim().toLowerCase())
          .filter((r) => Boolean(r) && r.includes('/'))
      )
    );
    if (validKeys.length === 0 || !cleanToken) {
      throw new Error('Select at least one repository and provide a valid GitHub token.');
    }
    const now = Date.now();
    await db.reportDataTokens.bulkPut(
      validKeys.map((repoFullName) => ({
        repoFullName,
        token: cleanToken,
        label: label?.trim() || undefined,
        addedAt: now,
      }))
    );
    return validKeys.length;
  }

  /** Remove a saved local-only Fine-Grained PAT for a report data repo */
  async deleteReportDataToken(repoFullName: string): Promise<void> {
    await db.reportDataTokens.delete(repoFullName.trim().toLowerCase());
  }

  /** Trigger a conditional 0-cost ETag metadata refresh (milestones + labels) for one or all repos */
  async syncAllMetadata(repoFullName: string | 'all' = 'all'): Promise<void> {
    if (repoFullName !== 'all') {
      await this.syncRepoMetadata(repoFullName, { background: false });
      return;
    }
    const repos = await db.repos.filter((r) => !r.isDemo).toArray();
    for (const r of repos) {
      await this.syncRepoMetadata(r.fullName, { background: false });
    }
  }

  async syncAllRepos(options: { full?: boolean; includeProjects?: boolean } = {}): Promise<void> {
    // Explicit user sync clears any stale cooldown so a clean probe can immediately resume live status
    requestGovernor.clearCooldown();
    this.emit({ pausedUntil: null });
    await this.flushMutations();
    const repos = await db.repos.toArray();
    for (const repo of repos) {
      await this.syncRepo(repo.fullName, { full: options.full });
    }
    if (options.includeProjects) {
      void this.syncProjects({ syncItems: true });
    }
  }

  /** Sync GitHub Projects v2 for the authenticated user and connected repo orgs */
  async syncProjects(options: { syncItems?: boolean } = {}): Promise<void> {
    if (this.state.projectsSyncing) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) {
      this.emit({
        projectsAccessError: 'unauthenticated',
        projectsErrorMessage: 'Sign in with GitHub to sync GitHub Projects v2.',
      });
      return;
    }

    this.emit({ projectsSyncing: true });
    try {
      const repos = await db.repos.filter((r) => !r.isDemo).toArray();
      const installations = await githubApi.listUserInstallations(token);

      // Merge all discovered owners (installations + connected repos + viewer)
      const ownerMap = new Map<string, GitHubAccountOwner>();
      for (const inst of installations) {
        ownerMap.set(inst.login.toLowerCase(), inst);
      }
      if (settings.viewer?.login) {
        const key = settings.viewer.login.toLowerCase();
        const existing = ownerMap.get(key);
        ownerMap.set(key, {
          ...existing,
          login: settings.viewer.login,
          type: 'User',
          avatarUrl: settings.viewer.avatar_url || existing?.avatarUrl,
        });
      }
      for (const r of repos) {
        const key = r.owner.toLowerCase();
        if (!ownerMap.has(key)) {
          ownerMap.set(key, {
            login: r.owner,
            type:
              settings.viewer?.login && key === settings.viewer.login.toLowerCase()
                ? 'User'
                : 'Organization',
          });
        }
      }

      const orgLogins = Array.from(ownerMap.values())
        .filter((o) => o.type === 'Organization')
        .map((o) => o.login);
      const repoFullNames = repos.map((r) => r.fullName);

      const { projects, ownerNodeIds } = await githubGraphql.fetchProjects({
        token,
        orgLogins,
        repoFullNames,
      });

      // Enrich knownOrgs with any additional owners discovered via repo-linked projects
      for (const p of projects) {
        if (!p.ownerLogin) continue;
        const key = p.ownerLogin.toLowerCase();
        const existing = ownerMap.get(key);
        ownerMap.set(key, {
          ...existing,
          login: p.ownerLogin,
          type: p.ownerType,
          avatarUrl: p.ownerAvatarUrl || existing?.avatarUrl,
          nodeId: p.ownerId || ownerNodeIds[key]?.id || existing?.nodeId,
        });
      }
      for (const [key, meta] of Object.entries(ownerNodeIds)) {
        const existing = ownerMap.get(key);
        if (existing && !existing.nodeId) {
          ownerMap.set(key, { ...existing, nodeId: meta.id, type: meta.type });
        }
      }

      const knownOrgs = Array.from(ownerMap.values()).sort((a, b) => {
        if (a.type !== b.type) return a.type === 'Organization' ? -1 : 1;
        return a.login.localeCompare(b.login);
      });
      await updateSettings({ knownOrgs });

      const actorId = settings.viewer?.id ?? null;
      const pendingProjectIds = new Set(
        (
          await db.mutations
            .filter(
              (m) =>
                m.entityType === 'project' && (m.status === 'pending' || m.status === 'syncing')
            )
            .toArray()
        ).map((m) => m.entityKey)
      );

      await db.transaction('rw', [db.projects, db.projectItems, db.settings], async () => {
        const curSettings = await db.settings.get('singleton');
        if (actorId !== null && (curSettings?.viewer?.id ?? null) !== actorId) return;

        // Prune projects deleted remotely on GitHub
        const freshIds = new Set(projects.map((p) => p.id));
        const existingProjects = await db.projects.toArray();
        for (const old of existingProjects) {
          if (!freshIds.has(old.id) && !old.id.startsWith('temp-proj') && !pendingProjectIds.has(old.id)) {
            await db.projects.delete(old.id);
            await db.projectItems.where('projectId').equals(old.id).delete();
          }
        }

        const toPut = projects.filter((p) => !pendingProjectIds.has(p.id));
        if (toPut.length > 0) {
          await db.projects.bulkPut(toPut);
        }
      });

      this.emit({
        projectsAccessError: null,
        projectsErrorMessage: null,
        lastCheckedAt: Date.now(),
      });

      if (options.syncItems !== false) {
        const targets = projects.filter((p) => !p.closed).slice(0, 10);
        for (const p of targets) {
          await this.syncProjectItems(p.id);
        }
      }
    } catch (err) {
      if (err instanceof GitHubGraphqlError) {
        if (err.code === 'RATE_LIMITED') {
          this.emit({
            pausedUntil: requestGovernor.getPausedUntil('graphql'),
          });
        } else if (err.code === 'INSUFFICIENT_SCOPES' || err.code === 'FORBIDDEN') {
          this.emit({
            projectsAccessError: 'insufficient_scopes',
            projectsErrorMessage: err.message,
          });
        } else if (err.code === 'UNAUTHORIZED') {
          this.emit({
            projectsAccessError: 'unauthenticated',
            projectsErrorMessage: err.message,
          });
        } else {
          this.emit({
            projectsAccessError: 'error',
            projectsErrorMessage: err.message,
          });
        }
      }
    } finally {
      this.emit({ projectsSyncing: false });
    }
  }

  /** Fetch all items (and issue stubs for cross-repo items) for a single Project v2 */
  async syncProjectItems(projectId: string): Promise<void> {
    if (projectId.startsWith('temp-proj') || this.projectItemsInFlight.has(projectId)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) return;

    this.projectItemsInFlight.add(projectId);
    try {
      const actorId = settings.viewer?.id ?? null;
      const syncStartedAt = Date.now();
      const { items, issueStubs, projectMeta, totalCount, complete, partialErrors } =
        await githubGraphql.fetchProjectItems(projectId, token);
      const activeMuts = (await db.mutations.toArray()).filter(
        (m) => m.status === 'pending' || m.status === 'syncing'
      );
      const pendingItemIds = new Set(
        activeMuts.filter((m) => m.entityType === 'project_item').map((m) => m.entityKey)
      );
      const pendingProjectEdit = activeMuts.some(
        (m) => m.entityType === 'project' && m.entityKey === projectId
      );
      const activeIssueMutKeys = new Set(
        activeMuts.filter((m) => m.entityType === 'issue').map((m) => m.entityKey)
      );

      let anyChanged = false;
      const changedIssueIds: string[] = [];
      const nowMs = Date.now();

      await db.transaction('rw', [db.projectItems, db.issues, db.projects, db.settings], async () => {
        const curSettings = await db.settings.get('singleton');
        if (actorId !== null && (curSettings?.viewer?.id ?? null) !== actorId) return;

        // Only prune absent project memberships on a COMPLETE, error-free scan, and never prune
        // items just added/updated locally (guards against stale in-flight polls & GraphQL replica lag).
        if (complete && !partialErrors) {
          const existingItems = await db.projectItems.where('projectId').equals(projectId).toArray();
          const freshIds = new Set(items.map((i) => i.id));
          for (const old of existingItems) {
            const recentlyAcked =
              typeof old.ackedAt === 'number' &&
              (syncStartedAt < old.ackedAt || nowMs - old.ackedAt < PROJECT_ITEM_ACK_GRACE_MS);
            if (
              !freshIds.has(old.id) &&
              !old.id.startsWith('temp-pvti') &&
              !pendingItemIds.has(old.id) &&
              !recentlyAcked
            ) {
              await db.projectItems.delete(old.id);
              anyChanged = true;
            }
          }
        }
        const toPutItems: GitHubProjectItem[] = [];
        for (const item of items) {
          if (pendingItemIds.has(item.id)) continue;
          const prev = await db.projectItems.get(item.id);
          if (typeof prev?.ackedAt === 'number' && syncStartedAt < prev.ackedAt) continue;
          if (
            !prev ||
            prev.updatedAt !== item.updatedAt ||
            prev.statusOptionId !== item.statusOptionId ||
            prev.priorityOptionId !== item.priorityOptionId ||
            prev.targetDate !== item.targetDate ||
            prev.startDate !== item.startDate
          ) {
            toPutItems.push(item);
            anyChanged = true;
          }
        }
        if (toPutItems.length > 0) {
          await db.projectItems.bulkPut(toPutItems);
        }

        // Reconcile fetched issueStubs into db.issues (updating cross-repo & non-hot issues too!)
        for (const stub of issueStubs) {
          const existingIssue = await db.issues.get(stub.id);
          if (!existingIssue) {
            await db.issues.put(stub);
            anyChanged = true;
            changedIssueIds.push(stub.id);
          } else if (activeIssueMutKeys.has(stub.id)) {
            if (!existingIssue.nodeId && stub.nodeId) {
              await db.issues.update(existingIssue.id, { nodeId: stub.nodeId });
            }
          } else if (!existingIssue.serverUpdatedAt || stub.updated_at >= existingIssue.serverUpdatedAt) {
            const merged: GitHubIssue = {
              ...existingIssue,
              nodeId: stub.nodeId ?? existingIssue.nodeId,
              title: stub.title,
              body: stub.body,
              state: stub.state,
              state_reason: stub.state_reason,
              locked: stub.locked,
              assignees: stub.assignees,
              labels: stub.labels,
              milestoneNumber: stub.milestoneNumber,
              commentsCount: stub.commentsCount,
              updated_at: stub.updated_at,
              closed_at: stub.closed_at,
              serverUpdatedAt: stub.updated_at,
              syncStatus: 'synced',
            };
            if (!issuesSemanticallyEqual(existingIssue, merged)) {
              await db.issues.put(merged);
              anyChanged = true;
              changedIssueIds.push(stub.id);
            }
          }
        }

        const projectPatch: Partial<GitHubProject> = {
          totalItemsCount: totalCount,
          lastSyncedAt: new Date().toISOString(),
        };
        if (projectMeta && !pendingProjectEdit) {
          const prevProj = await db.projects.get(projectId);
          if (
            prevProj &&
            (prevProj.title !== projectMeta.title ||
              prevProj.shortDescription !== projectMeta.shortDescription ||
              prevProj.readme !== projectMeta.readme ||
              prevProj.closed !== projectMeta.closed ||
              prevProj.updatedAt !== projectMeta.updatedAt)
          ) {
            anyChanged = true;
          }
          Object.assign(projectPatch, projectMeta);
        }
        await db.projects.update(projectId, projectPatch);
      });

      this.emit({ lastCheckedAt: Date.now() });
      if (anyChanged) {
        this.emitRemoteUpdate(
          changedIssueIds.length > 0 ? changedIssueIds : [`project:${projectId}`]
        );
      }
    } catch (err) {
      if (err instanceof GitHubGraphqlError && err.code === 'RATE_LIMITED') {
        this.emit({ pausedUntil: requestGovernor.getPausedUntil('graphql') });
      }
    } finally {
      this.projectItemsInFlight.delete(projectId);
    }
  }

  /**
   * Poll comments/timeline (via 0-cost ETag checks) for the most recently updated issues
   * in an open Milestone or Project when the user is viewing its Activity tab.
   */
  async pollActivityForIssues(issueIds: string[], options: { force?: boolean } = {}): Promise<void> {
    const targets = issueIds.slice(0, 6);
    for (const id of targets) {
      await this.prefetchIssueDetails(id, Boolean(options.force));
    }
  }

  /** Lazily fetch native GitHub sub-issues with conditional ETag & complete-scan pruning */
  async prefetchSubIssues(issueId: string, force = false): Promise<void> {
    if (this.subIssuesInFlight.has(issueId)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return;

    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return;

    this.subIssuesInFlight.add(issueId);
    try {
      const token = await ensureFreshToken(settings.githubToken);
      const actorId = settings.viewer?.id ?? null;
      const subUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}/sub_issues?per_page=100`;
      const cacheKey = makeHttpCacheKey(actorId, subUrl);
      const cached = force ? undefined : await db.httpCache.get(cacheKey);

      const res = await githubApi.listSubIssuesConditional(repo.owner, repo.name, issue.number, token, {
        etag: cached?.etag,
        maxPages: 5,
      });

      const now = Date.now();
      if (res.notModified) {
        if (cached) await db.httpCache.update(cacheKey, { checkedAt: now });
        this.session304Hits += 1;
        return;
      }

      const rec = await reconcileSubIssuesTransactional({
        parentIssueKey: issue.id,
        parentIssueNumber: issue.number,
        parentRepoFullName: issue.repoFullName,
        rawChildren: res.items,
        complete: res.complete,
        actorId,
        cacheEntry: res.complete
          ? {
              key: cacheKey,
              scope: 'sub_issues',
              repoFullName: repo.fullName,
              url: subUrl,
              etag: res.etag,
              checkedAt: now,
              changedAt: now,
            }
          : null,
      });
      if (rec.changed) {
        this.emitRemoteUpdate([issue.id]);
      }
    } catch {
      // Silent prefetch failure — user still sees cached sub-issues
    } finally {
      this.subIssuesInFlight.delete(issueId);
    }
  }

  /** Hover / focus / open prefetch: conditionally loads timeline (with comments) & sub-issues */
  async prefetchIssueDetails(
    issueId: string,
    force = false,
    options: { fromHover?: boolean } = {}
  ): Promise<void> {
    if (this.prefetchedInFlight.has(issueId)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    if (options.fromHover && requestGovernor.getStretchFactor('core') > 1) {
      return;
    }

    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return;

    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return;

    if (!force && issue.commentsLoadedAt && issue.commentsLoadedAt >= issue.updated_at) {
      return;
    }

    this.prefetchedInFlight.add(issueId);
    try {
      const token = await ensureFreshToken(settings.githubToken);
      const actorId = settings.viewer?.id ?? null;

      const tlBaseUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}/timeline`;
      const tlCacheKey = makeHttpCacheKey(actorId, tlBaseUrl);
      const cachedTl = force ? undefined : await db.httpCache.get(tlCacheKey);

      const tlRes = await githubApi
        .listTimelineConditional(repo.owner, repo.name, issue.number, token, {
          etag: cachedTl?.etag,
          page: cachedTl?.lastPage ?? 1,
          maxPages: 4,
        })
        .catch(() => null);

      if (tlRes && !tlRes.notModified) {
        this.lastTimelinePageFull.set(issueId, tlRes.lastPageCount >= 100);
        await reconcileIssueActivityTransactional({
          repoFullName: repo.fullName,
          issueKey: issueId,
          issueNumber: issue.number,
          actorId,
          rawTimeline: tlRes.events,
          commentsComplete: tlRes.complete,
          cacheEntries: [
            {
              key: tlCacheKey,
              scope: 'timeline',
              repoFullName: repo.fullName,
              url: tlBaseUrl,
              etag: tlRes.etag,
              lastPage: tlRes.lastPage,
              checkedAt: Date.now(),
              changedAt: Date.now(),
            },
          ],
        });
      } else if (!tlRes) {
        // Fallback if timeline fails: still load comments cleanly without marking timeline fresh
        const cRes = await githubApi
          .listCommentsConditional(repo.owner, repo.name, issue.number, token, {
            page: 1,
            maxPages: 5,
          })
          .catch(() => null);
        if (cRes && !cRes.notModified) {
          await reconcileIssueActivityTransactional({
            repoFullName: repo.fullName,
            issueKey: issueId,
            issueNumber: issue.number,
            actorId,
            rawComments: cRes.comments,
            commentsComplete: cRes.complete,
          });
        }
      }

      if ((issue.subIssuesSummary?.total ?? 0) > 0 && !options.fromHover) {
        void this.prefetchSubIssues(issueId, force);
      }
      if (!options.fromHover) {
        void this.syncIssueFieldValues(issueId, { force });
        void this.syncIssueLinkedPullRequests(issueId);
      }
    } catch {
      // Silent prefetch failure — user still sees cached content
    } finally {
      this.prefetchedInFlight.delete(issueId);
    }
  }

  // ==================== SMART ADAPTIVE SCHEDULER & CROSS-TAB LEADER ====================

  private makeJobDueNow(jobKey: string) {
    this.jobNextDue.set(jobKey, 0);
    if (this.bgRunning && this.coordinator?.isLeader()) {
      this.rescheduleSoon(250);
    }
  }

  private rescheduleSoon(delayMs: number) {
    if (!this.bgRunning) return;
    if (this.schedulerTimer) clearTimeout(this.schedulerTimer);
    this.schedulerTimer = setTimeout(() => {
      this.schedulerTimer = null;
      void this.runSchedulerTick();
    }, delayMs);
  }

  private async runSchedulerTick(): Promise<void> {
    if (!this.bgRunning) return;
    let nextScheduled = false;
    try {
      const settings = await getSettings();
      const liveEnabled = settings.livePollingEnabled !== false;
      const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      const merged = this.coordinator?.getMergedInterests() ?? {
        anyVisible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
        hotRepos: this.localInterest.activeRepo !== 'all' ? [this.localInterest.activeRepo] : [],
        activeOrgs: this.localInterest.activeOrg !== 'all' ? [this.localInterest.activeOrg] : [],
        openIssueIds: this.localInterest.openIssueId ? [this.localInterest.openIssueId] : [],
        openProjectIds: this.localInterest.openProjectId ? [this.localInterest.openProjectId] : [],
        openMilestoneIds: this.localInterest.openMilestoneId
          ? [this.localInterest.openMilestoneId]
          : [],
        viewingMilestones:
          this.localInterest.activeView === 'milestones' ||
          this.localInterest.activeView === 'milestone_detail',
        viewingLabels: this.localInterest.activeView === 'labels',
        viewingProjects: this.localInterest.activeView === 'projects',
        viewingInbox: this.localInterest.activeView === 'inbox',
        viewingMilestoneActivityIds:
          this.localInterest.openMilestoneId &&
          this.localInterest.activityTabOpen &&
          this.localInterest.activeView === 'milestone_detail'
            ? [this.localInterest.openMilestoneId]
            : [],
        viewingProjectActivityIds:
          this.localInterest.openProjectId &&
          this.localInterest.activityTabOpen &&
          this.localInterest.activeView === 'project_detail'
            ? [this.localInterest.openProjectId]
            : [],
        latestInputAt: this.lastUserInputAt,
        latestLocalWriteAt: this.lastLocalWriteAt,
      };

      const now = Date.now();
      const mode = computeSyncMode({
        online,
        offlineMode: settings.offlineMode,
        anyVisible: merged.anyVisible,
        lastInputAt: Math.max(this.lastUserInputAt, merged.latestInputAt),
        lastRemoteChangeAt: this.state.lastRemoteChangeAt,
        lastLocalWriteAt: Math.max(this.lastLocalWriteAt, merged.latestLocalWriteAt),
        burstBudgetExhausted: this.burstCap.isExhausted(now),
        now,
      });
      this.burstCap.onModeObserved(mode, now);

      const pausedCore = requestGovernor.getPausedUntil('core', now);
      const pausedGql = requestGovernor.getPausedUntil('graphql', now);
      const pausedUntil = pausedCore || pausedGql ? Math.max(pausedCore ?? 0, pausedGql ?? 0) : null;

      if (
        mode !== this.state.mode ||
        pausedUntil !== this.state.pausedUntil ||
        liveEnabled !== this.state.livePollingEnabled
      ) {
        this.emit({ mode, pausedUntil, livePollingEnabled: liveEnabled });
      }

      // Respect user opt-out: do not run background polling jobs when disabled
      if (!liveEnabled) {
        nextScheduled = true;
        return;
      }

      // Followers do not run polling jobs; they wait passively for leader handoff or Dexie updates
      if (!this.coordinator?.isLeader()) {
        this.rescheduleSoon(5_000);
        nextScheduled = true;
        return;
      }

      if (this.coordinator?.isLeader() && now - this.lastCachePruneAt > 30 * 60_000) {
        this.lastCachePruneAt = now;
        void pruneWorkspaceCache({
          openIssueId: this.localInterest.openIssueId,
          compactClosed: false,
        }).catch(() => {});
      }

      if (mode === 'offline' || mode === 'hidden' || mode === 'sleeping') {
        nextScheduled = true;
        return; // Re-awakened by visibilitychange / online / user activity / peer interest events
      }

      const token = await ensureFreshToken(settings.githubToken);
      if (!token) {
        // Signed-out sessions (60/hr): do not run aggressive background polling
        this.rescheduleSoon(60_000);
        nextScheduled = true;
        return;
      }

      const repos = await db.repos.filter((r) => !r.isDemo).toArray();
      if (repos.length === 0) {
        this.rescheduleSoon(15_000);
        nextScheduled = true;
        return;
      }

      // Scope default hot repo to activeOrg if set (rather than blindly picking repos[0] from another org)
      const hotRepoSet = new Set(merged.hotRepos);
      if (hotRepoSet.size === 0 && repos.length > 0) {
        const orgSet = new Set(merged.activeOrgs.map((o) => o.toLowerCase()));
        const scopedRepos =
          orgSet.size > 0 ? repos.filter((r) => orgSet.has(r.owner.toLowerCase())) : repos;
        const primary = scopedRepos[0] ?? repos[0];
        if (primary) hotRepoSet.add(primary.fullName);
      }

      const stretchCore = requestGovernor.getStretchFactor('core', now);
      const stretchGql = requestGovernor.getStretchFactor('graphql', now);
      const floorCore = requestGovernor.getPollIntervalFloorMs('core');

      const scheduleJob = (key: string, kind: PollJobKind, resource: 'core' | 'graphql') => {
        const nextMs = computeNextIntervalMs(kind, mode, {
          stretchFactor: resource === 'core' ? stretchCore : stretchGql,
          pollIntervalFloorMs: resource === 'core' ? floorCore : 0,
        });
        if (nextMs !== null) {
          this.jobNextDue.set(key, Date.now() + nextMs);
        }
      };

      // Build due jobs in priority order
      const jobs: {
        key: string;
        kind: PollJobKind;
        resource: 'core' | 'graphql';
        conditional: boolean;
        run: () => Promise<void>;
      }[] = [];

      for (const issueId of merged.openIssueIds) {
        jobs.push({
          key: `open_issue:${issueId}`,
          kind: 'open_issue',
          resource: 'core',
          conditional: true,
          run: async () => {
            await this.pollOpenIssue(issueId, { signal: this.bgAbortController?.signal });
          },
        });
        jobs.push({
          key: `open_issue_subissues:${issueId}`,
          kind: 'open_issue_subissues',
          resource: 'core',
          conditional: true,
          run: async () => {
            await this.prefetchSubIssues(issueId, false);
          },
        });
      }

      for (const fullName of hotRepoSet) {
        jobs.push({
          key: `hot_repo:${fullName}`,
          kind: 'hot_repo',
          resource: 'core',
          conditional: true,
          run: async () => {
            await this.pollRepoHead(fullName, {
              background: true,
              signal: this.bgAbortController?.signal,
            });
          },
        });
      }

      for (const projectId of merged.openProjectIds) {
        jobs.push({
          key: `open_project:${projectId}`,
          kind: 'open_project',
          resource: 'graphql',
          conditional: false,
          run: async () => {
            if (requestGovernor.canRunBackgroundPoll('graphql', true)) {
              await this.syncProjectItems(projectId);
            }
          },
        });
      }

      // View-aware fast metadata polling (0-cost ETag 304) while sitting on Milestones / Labels
      if (merged.viewingMilestones || merged.viewingLabels) {
        const targetRepos = hotRepoSet.size > 0 ? Array.from(hotRepoSet) : repos.map((r) => r.fullName);
        jobs.push({
          key: 'active_metadata',
          kind: 'active_metadata',
          resource: 'core',
          conditional: true,
          run: async () => {
            for (const fullName of targetRepos.slice(0, 8)) {
              await this.syncRepoMetadata(fullName, { background: true });
            }
          },
        });
      }

      // View-aware Projects list polling while sitting on ProjectsView (metadata only; avoid 10x500 item storm)
      if (merged.viewingProjects) {
        jobs.push({
          key: 'projects_list',
          kind: 'projects_list',
          resource: 'graphql',
          conditional: false,
          run: async () => {
            if (requestGovernor.canRunBackgroundPoll('graphql', true)) {
              await this.syncProjects({ syncItems: false });
            }
          },
        });
      }

      // View-aware Activity tab polling on MilestoneDetailView & ProjectDetailView
      for (const msId of merged.viewingMilestoneActivityIds) {
        jobs.push({
          key: `open_milestone_activity:${msId}`,
          kind: 'open_milestone_activity',
          resource: 'core',
          conditional: true,
          run: async () => {
            const hashIdx = msId.lastIndexOf('#');
            if (hashIdx <= 0) return;
            const repoFullName = msId.slice(0, hashIdx);
            const msNum = Number(msId.slice(hashIdx + 1));
            const msIssues = (
              await db.issues
                .where('repoFullName')
                .equals(repoFullName)
                .filter((i) => i.milestoneNumber === msNum && i.number > 0)
                .toArray()
            ).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
            await this.pollActivityForIssues(msIssues.map((i) => i.id));
          },
        });
      }

      for (const projectId of merged.viewingProjectActivityIds) {
        jobs.push({
          key: `open_project_activity:${projectId}`,
          kind: 'open_milestone_activity',
          resource: 'core',
          conditional: true,
          run: async () => {
            const pItems = await db.projectItems.where('projectId').equals(projectId).toArray();
            const keys = pItems.map((pi) => pi.issueKey);
            const issues = (await db.issues.bulkGet(keys))
              .filter((i): i is GitHubIssue => Boolean(i && i.number > 0))
              .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
            await this.pollActivityForIssues(issues.map((i) => i.id));
          },
        });
      }

      if (repos.length > hotRepoSet.size || merged.viewingInbox) {
        jobs.push({
          key: 'bg_repos_heartbeat',
          kind: 'bg_repos_heartbeat',
          resource: 'graphql',
          conditional: false,
          run: async () => {
            await this.pollBackgroundReposHeartbeat(
              merged.viewingInbox ? new Set() : hotRepoSet,
              this.bgAbortController?.signal
            );
          },
        });
      }

      for (const r of repos) {
        jobs.push({
          key: `labels_milestones:${r.fullName}`,
          kind: 'labels_milestones',
          resource: 'core',
          conditional: true,
          run: async () => {
            await this.syncRepoMetadata(r.fullName);
          },
        });
      }

      jobs.push({
        key: 'projects_discovery',
        kind: 'projects_discovery',
        resource: 'graphql',
        conditional: false,
        run: async () => {
          if (requestGovernor.canRunBackgroundPoll('graphql', true)) {
            await this.syncProjects({ syncItems: false });
          }
        },
      });

      // Seed initial due times for newly observed jobs (with stagger)
      for (const job of jobs) {
        if (!this.jobNextDue.has(job.key)) {
          const initialDelay =
            job.kind === 'projects_discovery'
              ? 120_000
              : job.kind === 'labels_milestones'
                ? 15_000
                : job.kind === 'open_issue_subissues'
                  ? 30_000
                  : 1_500;
          this.jobNextDue.set(job.key, now + initialDelay);
        }
      }

      // Execute up to 2 due jobs per turn so UI & governor stay smooth
      let executed = 0;
      for (const job of jobs) {
        if (executed >= 2 || !this.bgRunning) break;
        const due = this.jobNextDue.get(job.key) ?? 0;
        if (due <= Date.now()) {
          if (!requestGovernor.canRunBackgroundPoll(job.resource, true, Date.now(), job.conditional)) {
            scheduleJob(job.key, job.kind, job.resource);
            continue;
          }
          scheduleJob(job.key, job.kind, job.resource);
          executed += 1;
          await job.run().catch(() => {});
        }
      }

      // Compute exact delay until the next earliest job
      const afterNow = Date.now();
      let earliest = afterNow + 15_000;
      for (const job of jobs) {
        const due = this.jobNextDue.get(job.key);
        if (due !== undefined && due < earliest) earliest = due;
      }
      const nextDelay = Math.max(1_000, Math.min(60_000, earliest - afterNow));
      this.rescheduleSoon(nextDelay);
      nextScheduled = true;
    } catch {
      // Never let an unexpected error permanently kill the polling scheduler
    } finally {
      if (this.bgRunning && !nextScheduled) {
        this.rescheduleSoon(10_000);
      }
    }
  }

  startBackgroundSync(): () => void {
    this.bgRunning = true;
    this.bgAbortController = new AbortController();
    void requestGovernor.hydrate();

    const unsubPause = requestGovernor.onPause((scope, until) => {
      this.coordinator?.post({ t: 'pause', scope, until });
      this.emit({ pausedUntil: until });
    });

    this.coordinator = new SyncCoordinator({
      initialInterest: {
        ...this.localInterest,
        visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
        lastInputAt: this.lastUserInputAt,
        lastLocalWriteAt: this.lastLocalWriteAt,
      },
      onLeaderChange: (isLeader) => {
        this.emit({ isLeader });
        if (isLeader) {
          this.rescheduleSoon(400);
        }
      },
      onMessage: (msg) => {
        if (msg.t === 'pause') {
          requestGovernor.applyExternalPause(msg.scope, msg.until);
          this.emit({ pausedUntil: msg.until });
        } else if (msg.t === 'beat') {
          if (!this.coordinator?.isLeader()) {
            this.emit({
              mode: msg.mode,
              pausedUntil: msg.pausedUntil,
              lastCheckedAt: msg.lastCheckedAt || this.state.lastCheckedAt,
            });
          }
        } else if (msg.t === 'remote_update') {
          if (!this.coordinator?.isLeader()) {
            this.emit({ lastRemoteChangeAt: msg.at });
            for (const l of this.remoteUpdateListeners) {
              l({ issueIds: msg.issueIds, commentIds: msg.commentIds });
            }
          }
        } else if (msg.t === 'interest' && this.coordinator?.isLeader()) {
          // Wake leader immediately if it was sleeping/hidden and a peer tab became active
          if (
            msg.interest.visible &&
            (this.state.mode === 'sleeping' || this.state.mode === 'hidden' || this.state.mode === 'slow') &&
            this.state.livePollingEnabled
          ) {
            this.rescheduleSoon(250);
          }
        } else if (msg.t === 'poke' && this.coordinator?.isLeader()) {
          if (msg.target === 'outbox') {
            void this.flushMutations();
          } else if (msg.target === 'issue' && msg.key) {
            this.makeJobDueNow(`open_issue:${msg.key}`);
            this.makeJobDueNow(`open_issue_subissues:${msg.key}`);
          } else if (msg.target === 'project' && msg.key) {
            this.makeJobDueNow(`open_project:${msg.key}`);
          } else if (msg.target === 'metadata') {
            this.makeJobDueNow('active_metadata');
          } else if (msg.target === 'projects_list') {
            this.makeJobDueNow('projects_list');
          } else if (msg.target === 'hot' && msg.key && msg.key !== 'all') {
            this.makeJobDueNow(`hot_repo:${msg.key}`);
          } else {
            this.rescheduleSoon(250);
          }
        } else if (msg.t === 'remap') {
          if (msg.kind === 'issue') {
            for (const l of this.remapListeners) l(msg.oldId, msg.newId);
          } else {
            for (const l of this.projectRemapListeners) l(msg.oldId, msg.newId);
          }
        }
      },
      getStatusForBeat: () => ({
        mode: this.state.mode,
        pausedUntil: this.state.pausedUntil,
        lastCheckedAt: this.state.lastCheckedAt,
      }),
    });

    const stopCoord = this.coordinator.start();

    const triggerDebouncedWake = () => {
      if (this.focusDebounceTimer) clearTimeout(this.focusDebounceTimer);
      this.focusDebounceTimer = setTimeout(() => {
        this.focusDebounceTimer = null;
        this.lastUserInputAt = Date.now();
        this.patchLocalInterest({
          visible: document.visibilityState === 'visible',
          lastInputAt: this.lastUserInputAt,
        });
        if (document.visibilityState === 'visible') {
          void this.flushMutations();
          void getSettings().then((s) => {
            if (s.livePollingEnabled === false) return;
            // Make foreground jobs due immediately instead of slamming syncAllRepos()
            for (const key of this.jobNextDue.keys()) {
              if (
                key.startsWith('open_issue:') ||
                key.startsWith('hot_repo:') ||
                key.startsWith('open_project:') ||
                key === 'bg_repos_heartbeat' ||
                key === 'active_metadata' ||
                key === 'projects_list'
              ) {
                this.jobNextDue.set(key, 0);
              }
            }
            this.rescheduleSoon(200);
          });
          if (this.coordinator && !this.coordinator.isLeader()) {
            this.coordinator.post({ t: 'poke', target: 'wake' });
          }
        }
      }, 1_500);
    };

    const onVisibility = () => {
      const visible = document.visibilityState === 'visible';
      this.patchLocalInterest({ visible });
      if (visible) {
        triggerDebouncedWake();
      } else {
        this.rescheduleSoon(200);
      }
    };
    const onOnline = () => triggerDebouncedWake();
    const onFocus = () => triggerDebouncedWake();
    const onUserInput = () => this.notifyUserActivity();

    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('focus', onFocus);
      window.addEventListener('pointerdown', onUserInput, { passive: true });
      window.addEventListener('keydown', onUserInput, { passive: true });
      window.addEventListener('wheel', onUserInput, { passive: true });
      window.addEventListener('scroll', onUserInput, { passive: true, capture: true });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    this.rescheduleSoon(1_000);

    return () => {
      this.bgRunning = false;
      this.bgAbortController?.abort();
      this.bgAbortController = null;
      if (this.schedulerTimer) {
        clearTimeout(this.schedulerTimer);
        this.schedulerTimer = null;
      }
      if (this.focusDebounceTimer) {
        clearTimeout(this.focusDebounceTimer);
        this.focusDebounceTimer = null;
      }
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      unsubPause();
      stopCoord();
      this.coordinator = null;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('pointerdown', onUserInput);
        window.removeEventListener('keydown', onUserInput);
        window.removeEventListener('wheel', onUserInput);
        window.removeEventListener('scroll', onUserInput, { capture: true });
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }
}

export const syncEngine = new SyncEngine();
