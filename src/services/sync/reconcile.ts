import { db } from '../../db/database';
import type {
  GitHubComment,
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubTimelineEvent,
  HttpCacheRecord,
  IssueFieldValueEntry,
  IssueState,
  IssueStateReason,
  LockReason,
  MutationRecord,
  ReactionSummary,
} from '../../types/github';
import {
  mapRawComment,
  mapRawIssue,
  mapRawLabel,
  mapRawMilestone,
  mapRawTimelineEvent,
} from '../githubApi';

export const MAPPER_VERSION = 5;

export function makeHttpCacheKey(actorId: number | null | undefined, canonicalUrl: string): string {
  return `${actorId ?? 'anon'}:v${MAPPER_VERSION}:${canonicalUrl}`;
}

function isActiveMutation(m: MutationRecord): boolean {
  return m.status === 'pending' || m.status === 'syncing';
}

function reactionsEqual(a: ReactionSummary, b: ReactionSummary): boolean {
  return (
    a.total_count === b.total_count &&
    a['+1'] === b['+1'] &&
    a['-1'] === b['-1'] &&
    a.laugh === b.laugh &&
    a.hooray === b.hooray &&
    a.confused === b.confused &&
    a.heart === b.heart &&
    a.rocket === b.rocket &&
    a.eyes === b.eyes
  );
}

/**
 * Pure field-level rebase: starts from authoritative remote issue data
 * and replays all dirty local fields from active (pending/syncing) mutations in order.
 * Terminally failed ('error'/'conflict') mutations do NOT permanently block remote updates.
 */
export function overlayPendingMutations(
  serverIssue: GitHubIssue,
  pendingMuts: MutationRecord[]
): GitHubIssue {
  const activeMuts = pendingMuts.filter(isActiveMutation);
  if (activeMuts.length === 0) return serverIssue;

  let merged: GitHubIssue = { ...serverIssue };
  let hasDirtyEdit = false;

  const sorted = [...activeMuts].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  for (const mut of sorted) {
    if (mut.op === 'update_issue' && mut.entityKey === serverIssue.id) {
      hasDirtyEdit = true;
      const p = mut.payload;
      if (typeof p.title === 'string') merged.title = p.title;
      if (typeof p.body === 'string') merged.body = p.body;
      if (p.state === 'open' || p.state === 'closed') {
        merged.state = p.state as IssueState;
        merged.closed_at =
          merged.state === 'closed' ? (merged.closed_at ?? mut.createdAt) : null;
      }
      if ('state_reason' in p) {
        merged.state_reason = (p.state_reason as IssueStateReason) ?? null;
      }
      if (typeof p.status === 'string' && p.status.trim()) {
        merged.issueStatus = {
          name: p.status,
          category: merged.issueStatus?.category,
        };
      }
      if ('milestone' in p) {
        merged.milestoneNumber = (p.milestone as number | null) ?? null;
      }
      if ('type' in p) {
        const nextType = p.type as string | null;
        merged.issueType = nextType
          ? { name: nextType, color: (p.typeColor as string | undefined) ?? merged.issueType?.color }
          : null;
      }
      if (mut.labelDelta) {
        const removeSet = new Set(mut.labelDelta.remove.map((l) => l.toLowerCase()));
        const nextLabels = merged.labels.filter((l) => !removeSet.has(l.toLowerCase()));
        for (const addLbl of mut.labelDelta.add) {
          if (!nextLabels.some((l) => l.toLowerCase() === addLbl.toLowerCase())) {
            nextLabels.push(addLbl);
          }
        }
        merged.labels = nextLabels;
      } else if (Array.isArray(p.labels)) {
        merged.labels = [...(p.labels as string[])];
      }
      if (mut.assigneeDelta) {
        const removeSet = new Set(mut.assigneeDelta.remove.map((l) => l.toLowerCase()));
        const nextAssignees = merged.assignees.filter((a) => !removeSet.has(a.login.toLowerCase()));
        for (const addUser of mut.assigneeDelta.add) {
          if (!nextAssignees.some((a) => a.login.toLowerCase() === addUser.login.toLowerCase())) {
            nextAssignees.push(addUser);
          }
        }
        merged.assignees = nextAssignees;
      }
    } else if (mut.op === 'update_issue_fields' && mut.entityKey === serverIssue.id) {
      hasDirtyEdit = true;
      if (Array.isArray(mut.payload.issueFieldValues)) {
        merged.issueFieldValues = mut.payload.issueFieldValues as IssueFieldValueEntry[];
      }
    } else if (mut.op === 'lock_issue' && mut.entityKey === serverIssue.id) {
      hasDirtyEdit = true;
      merged.locked = true;
      merged.active_lock_reason = (mut.payload.lock_reason as LockReason | null) ?? 'resolved';
    } else if (mut.op === 'unlock_issue' && mut.entityKey === serverIssue.id) {
      hasDirtyEdit = true;
      merged.locked = false;
      merged.active_lock_reason = null;
    } else if (mut.op === 'add_sub_issue' && mut.payload.childIssueKey === serverIssue.id) {
      hasDirtyEdit = true;
      merged.parentIssueKey = String(mut.payload.parentIssueKey);
      merged.parentIssueNumber = Number(mut.payload.parentIssueNumber ?? 0) || null;
    } else if (mut.op === 'remove_sub_issue' && mut.payload.childIssueKey === serverIssue.id) {
      hasDirtyEdit = true;
      merged.parentIssueKey = null;
      merged.parentIssueNumber = null;
    }
  }

  if (hasDirtyEdit) {
    merged = {
      ...merged,
      syncStatus: 'pending',
    };
  }
  return merged;
}

export function issuesSemanticallyEqual(a: GitHubIssue | undefined, b: GitHubIssue): boolean {
  if (!a) return false;
  return (
    a.title === b.title &&
    a.body === b.body &&
    a.state === b.state &&
    a.state_reason === b.state_reason &&
    a.locked === b.locked &&
    a.active_lock_reason === b.active_lock_reason &&
    a.milestoneNumber === b.milestoneNumber &&
    (a.issueStatus?.name ?? null) === (b.issueStatus?.name ?? null) &&
    (a.issueType?.name ?? null) === (b.issueType?.name ?? null) &&
    JSON.stringify(a.issueFieldValues ?? []) === JSON.stringify(b.issueFieldValues ?? []) &&
    JSON.stringify(a.linkedPullRequests ?? []) === JSON.stringify(b.linkedPullRequests ?? []) &&
    a.commentsCount === b.commentsCount &&
    a.updated_at === b.updated_at &&
    a.parentIssueKey === b.parentIssueKey &&
    a.syncStatus === b.syncStatus &&
    a.subIssuesSummary?.total === b.subIssuesSummary?.total &&
    a.subIssuesSummary?.completed === b.subIssuesSummary?.completed &&
    reactionsEqual(a.reactions, b.reactions) &&
    a.labels.length === b.labels.length &&
    a.labels.every((l, idx) => l === b.labels[idx]) &&
    a.assignees.length === b.assignees.length &&
    a.assignees.every((u, idx) => u.login === b.assignees[idx]?.login)
  );
}

/**
 * Atomically reconciles a batch of raw GitHub issues into Dexie:
 * - Verifies actor identity and repo presence (prevents post-logout / post-disconnect writes)
 * - Rebases any pending local mutations field-by-field instead of dropping remote updates
 * - Upserts embedded milestone/label metadata so newly created remote labels/milestones appear immediately
 * - Recomputes parent subIssuesSummary when child state or parentIssueKey changes remotely
 * - Stores the HTTP validator in the exact same transaction ONLY when no row was skipped
 */
export async function applyRemoteIssuesTransactional(params: {
  repoFullName: string;
  rawIssues: Record<string, unknown>[];
  actorId: number | null;
  startedAt: number;
  cacheEntry?: HttpCacheRecord | null;
}): Promise<{ changedCount: number; changedIssueIds: string[]; aborted: boolean }> {
  const { repoFullName, rawIssues, actorId, startedAt, cacheEntry } = params;
  let changedCount = 0;
  const changedIssueIds: string[] = [];
  let aborted = false;

  await db.transaction(
    'rw',
    [db.issues, db.labels, db.milestones, db.mutations, db.repos, db.settings, db.httpCache],
    async () => {
      const settings = await db.settings.get('singleton');
      const currentActorId = settings?.viewer?.id ?? null;
      if (actorId !== null && currentActorId !== actorId) {
        aborted = true;
        return;
      }
      const repo = await db.repos.get(repoFullName);
      if (!repo) {
        aborted = true;
        return;
      }

      const allMuts = (await db.mutations.toArray()).filter(isActiveMutation);
      const mutsByKey = new Map<string, MutationRecord[]>();
      for (const m of allMuts) {
        const keys = new Set<string>([m.entityKey, ...(m.affectedKeys ?? [])]);
        if (typeof m.payload.childIssueKey === 'string') keys.add(m.payload.childIssueKey);
        for (const k of keys) {
          const list = mutsByKey.get(k) ?? [];
          list.push(m);
          mutsByKey.set(k, list);
        }
      }

      let skippedAny = false;
      const toPut: GitHubIssue[] = [];
      const affectedParentKeys = new Set<string>();
      const embeddedLabels = new Map<string, GitHubLabel>();
      const embeddedMilestones = new Map<string, GitHubMilestone>();

      for (const raw of rawIssues) {
        if ('pull_request' in raw) continue;
        // Detect transferred issues via repository_url if present
        let targetRepo = repoFullName;
        if (typeof raw.repository_url === 'string') {
          const match = raw.repository_url.match(/\/repos\/([^/]+\/[^/]+)$/);
          if (match) targetRepo = match[1];
        }
        const issueKey = `${targetRepo}#${raw.number}`;
        const existing = await db.issues.get(issueKey);

        // Harvest embedded label & milestone metadata so remote creations show up immediately
        if (Array.isArray(raw.labels)) {
          for (const rawLbl of raw.labels) {
            if (rawLbl && typeof rawLbl === 'object' && 'name' in rawLbl && 'color' in rawLbl) {
              const mappedLbl = mapRawLabel(rawLbl, targetRepo);
              embeddedLabels.set(mappedLbl.id, mappedLbl);
            }
          }
        }
        if (raw.milestone && typeof raw.milestone === 'object' && 'number' in raw.milestone) {
          const mappedMs = mapRawMilestone(raw.milestone, targetRepo);
          embeddedMilestones.set(mappedMs.id, mappedMs);
        }

        // Reject stale GET responses that started before a newer mutation ack or newer server version
        if (existing?.ackedAt && startedAt < existing.ackedAt) {
          skippedAny = true;
          continue;
        }
        const rawUpdatedAt = typeof raw.updated_at === 'string' ? raw.updated_at : '';
        if (existing?.serverUpdatedAt && rawUpdatedAt && rawUpdatedAt < existing.serverUpdatedAt) {
          skippedAny = true;
          continue;
        }

        const mapped = mapRawIssue(raw, targetRepo, existing);
        const rebased = overlayPendingMutations(mapped, mutsByKey.get(issueKey) ?? []);

        if (!issuesSemanticallyEqual(existing, rebased)) {
          toPut.push(rebased);
          changedCount += 1;
          changedIssueIds.push(rebased.id);

          // Track parents whose cached subIssuesSummary may need recomputing when a child changes state or link
          const prevParent = existing?.parentIssueKey ?? null;
          const nextParent = rebased.parentIssueKey ?? null;
          if (prevParent !== nextParent) {
            if (prevParent) affectedParentKeys.add(prevParent);
            if (nextParent) affectedParentKeys.add(nextParent);
          } else if (nextParent && existing && existing.state !== rebased.state) {
            affectedParentKeys.add(nextParent);
          }
        }
      }

      if (toPut.length > 0) {
        await db.issues.bulkPut(toPut);
      }

      // Upsert missing embedded labels/milestones without clobbering pending local edits
      if (embeddedLabels.size > 0) {
        const pendingLabelKeys = new Set(
          allMuts.filter((m) => m.entityType === 'label').map((m) => m.entityKey)
        );
        const missingLabels: GitHubLabel[] = [];
        for (const [id, lbl] of embeddedLabels) {
          if (pendingLabelKeys.has(id)) continue;
          const existingLbl = await db.labels.get(id);
          if (!existingLbl) missingLabels.push(lbl);
        }
        if (missingLabels.length > 0) await db.labels.bulkPut(missingLabels);
      }
      if (embeddedMilestones.size > 0) {
        const pendingMsKeys = new Set(
          allMuts.filter((m) => m.entityType === 'milestone').map((m) => m.entityKey)
        );
        const missingMilestones: GitHubMilestone[] = [];
        for (const [id, ms] of embeddedMilestones) {
          if (pendingMsKeys.has(id)) continue;
          const existingMs = await db.milestones.get(id);
          if (!existingMs) missingMilestones.push(ms);
        }
        if (missingMilestones.length > 0) await db.milestones.bulkPut(missingMilestones);
      }

      // Recompute parent subIssuesSummary for any parent whose children changed in this batch
      // (skip parents that were already updated directly in this same batch with fresh server summaries)
      const batchUpdatedIds = new Set(toPut.map((i) => i.id));
      for (const parentKey of affectedParentKeys) {
        if (batchUpdatedIds.has(parentKey)) continue;
        const parent = await db.issues.get(parentKey);
        if (!parent) continue;
        const children = await db.issues.where('parentIssueKey').equals(parentKey).toArray();
        const total = children.length;
        const completed = children.filter((c) => c.state === 'closed').length;
        const percentCompleted = total > 0 ? Math.round((completed / total) * 100) : 0;
        if (
          parent.subIssuesSummary?.total !== total ||
          parent.subIssuesSummary?.completed !== completed
        ) {
          await db.issues.update(parentKey, {
            subIssuesSummary: total > 0 ? { total, completed, percentCompleted } : undefined,
          });
          changedIssueIds.push(parentKey);
        }
      }

      if (cacheEntry && !skippedAny) {
        await db.httpCache.put(cacheEntry);
      }
    }
  );

  return { changedCount, changedIssueIds, aborted };
}

/**
 * Reconciles comments & timeline events atomically while protecting active local comments,
 * edits, deletes, and viewerReactions.
 */
export async function reconcileIssueActivityTransactional(params: {
  repoFullName: string;
  issueKey: string;
  issueNumber: number;
  actorId: number | null;
  rawComments?: Record<string, unknown>[];
  rawTimeline?: Record<string, unknown>[];
  commentsComplete?: boolean;
  cacheEntries?: HttpCacheRecord[];
}): Promise<{
  newCommentIds: string[];
  updatedCommentIds: string[];
  newTimelineCount: number;
  aborted: boolean;
}> {
  const {
    repoFullName,
    issueKey,
    issueNumber,
    actorId,
    rawComments,
    rawTimeline,
    commentsComplete = false,
    cacheEntries = [],
  } = params;

  const newCommentIds: string[] = [];
  const updatedCommentIds: string[] = [];
  let newTimelineCount = 0;
  let aborted = false;

  await db.transaction(
    'rw',
    [db.comments, db.timeline, db.issues, db.mutations, db.settings, db.httpCache],
    async () => {
      const settings = await db.settings.get('singleton');
      if (actorId !== null && (settings?.viewer?.id ?? null) !== actorId) {
        aborted = true;
        return;
      }

      const muts = (
        await db.mutations
          .filter(
            (m) =>
              m.repoFullName === repoFullName &&
              (m.entityType === 'comment' || m.entityType === 'reaction')
          )
          .toArray()
      ).filter(isActiveMutation);

      const pendingDeleteGhIds = new Set(
        muts
          .filter((m) => m.op === 'delete_comment' && typeof m.payload.githubCommentId === 'number')
          .map((m) => Number(m.payload.githubCommentId))
      );
      const pendingEditByCommentId = new Map<string, string>();
      for (const m of muts) {
        if (m.op === 'update_comment' && typeof m.payload.body === 'string') {
          pendingEditByCommentId.set(m.entityKey, m.payload.body);
        }
      }

      const existingComments = await db.comments.where('issueKey').equals(issueKey).toArray();
      const existingById = new Map(existingComments.map((c) => [c.id, c]));

      // Extract comments from either explicit rawComments OR timeline `commented` events
      const combinedRawComments: Record<string, unknown>[] = [];
      if (rawComments) {
        combinedRawComments.push(...rawComments);
      }
      if (rawTimeline) {
        for (const ev of rawTimeline) {
          if (ev && ev.event === 'commented' && typeof ev.id === 'number') {
            combinedRawComments.push(ev);
          }
        }
      }

      const seenRemoteIds = new Set<string>();
      const commentsToPut: GitHubComment[] = [];

      for (const raw of combinedRawComments) {
        const ghId = Number(raw.id);
        if (!ghId || pendingDeleteGhIds.has(ghId)) continue;
        const mapped = mapRawComment(raw, repoFullName, issueNumber);
        seenRemoteIds.add(mapped.id);

        const prev = existingById.get(mapped.id);
        // Preserve viewerReactions from local cache
        if (prev?.reactions.viewerReactions.length) {
          mapped.reactions = {
            ...mapped.reactions,
            viewerReactions: prev.reactions.viewerReactions,
            viewerReactionIds: prev.reactions.viewerReactionIds,
          };
        }
        // Preserve active pending local edit body
        const pendingBody = pendingEditByCommentId.get(mapped.id);
        if (pendingBody !== undefined) {
          mapped.body = pendingBody;
          mapped.syncStatus = 'pending';
        }

        if (!prev) {
          newCommentIds.push(mapped.id);
          commentsToPut.push(mapped);
        } else if (
          prev.body !== mapped.body ||
          prev.updated_at !== mapped.updated_at ||
          !reactionsEqual(prev.reactions, mapped.reactions)
        ) {
          updatedCommentIds.push(mapped.id);
          commentsToPut.push(mapped);
        }
      }

      if (commentsToPut.length > 0) {
        await db.comments.bulkPut(commentsToPut);
      }

      // Prune remotely deleted comments on any complete scan (from /comments OR complete /timeline)
      if (commentsComplete && (rawComments || rawTimeline)) {
        for (const existing of existingComments) {
          if (
            existing.githubId &&
            existing.syncStatus === 'synced' &&
            !seenRemoteIds.has(existing.id)
          ) {
            await db.comments.delete(existing.id);
            updatedCommentIds.push(existing.id);
          }
        }
      }

      // Reconcile timeline events (deterministic IDs) and clean up superseded optimistic local events
      if (rawTimeline) {
        const existingTimeline = await db.timeline.where('issueKey').equals(issueKey).toArray();
        const existingEventIds = new Set(existingTimeline.map((e) => e.id));
        const mappedEvents: GitHubTimelineEvent[] = [];
        for (let i = 0; i < rawTimeline.length; i++) {
          const ev = mapRawTimelineEvent(rawTimeline[i], repoFullName, issueKey, i);
          if (ev) {
            mappedEvents.push(ev);
            if (!existingEventIds.has(ev.id)) newTimelineCount += 1;
          }
        }
        if (mappedEvents.length > 0) {
          await db.timeline.bulkPut(mappedEvents);
          // Prune local optimistic timeline stubs (e.g. closed/reopened/locked) superseded by remote events
          const remoteEventTypes = new Set(mappedEvents.map((e) => e.event));
          for (const localEv of existingTimeline) {
            if (localEv.local && remoteEventTypes.has(localEv.event)) {
              await db.timeline.delete(localEv.id);
            }
          }
        }
      }

      const issue = await db.issues.get(issueKey);
      const serverStamp = issue?.serverUpdatedAt || issue?.updated_at || new Date().toISOString();
      const issuePatch: Partial<GitHubIssue> = {};
      if (rawComments || rawTimeline) issuePatch.commentsLoadedAt = serverStamp;
      if (rawTimeline) issuePatch.timelineLoadedAt = serverStamp;
      if (Object.keys(issuePatch).length > 0) {
        await db.issues.update(issueKey, issuePatch);
      }

      if (cacheEntries.length > 0) {
        await db.httpCache.bulkPut(cacheEntries);
      }
    }
  );

  return { newCommentIds, updatedCommentIds, newTimelineCount, aborted };
}

/**
 * Reconciles native GitHub sub-issues for a parent issue:
 * - Upserts remote children (including cross-repo children)
 * - On a complete scan, clears parentIssueKey on remotely unlinked children
 *   while preserving any active local sub-issue mutations or temp children
 * - Recomputes parent subIssuesSummary transactionally
 */
export async function reconcileSubIssuesTransactional(params: {
  parentIssueKey: string;
  parentIssueNumber: number;
  parentRepoFullName: string;
  rawChildren: Record<string, unknown>[];
  complete: boolean;
  actorId: number | null;
  cacheEntry?: HttpCacheRecord | null;
}): Promise<{ changed: boolean; aborted: boolean }> {
  const {
    parentIssueKey,
    parentIssueNumber,
    parentRepoFullName,
    rawChildren,
    complete,
    actorId,
    cacheEntry,
  } = params;

  let changed = false;
  let aborted = false;

  await db.transaction(
    'rw',
    [db.issues, db.mutations, db.settings, db.httpCache],
    async () => {
      const settings = await db.settings.get('singleton');
      if (actorId !== null && (settings?.viewer?.id ?? null) !== actorId) {
        aborted = true;
        return;
      }

      const muts = (await db.mutations.toArray()).filter(isActiveMutation);
      const pendingSubChildKeys = new Set<string>();
      const pendingDetachChildKeys = new Set<string>();
      const mutsByKey = new Map<string, MutationRecord[]>();

      for (const m of muts) {
        const list = mutsByKey.get(m.entityKey) ?? [];
        list.push(m);
        mutsByKey.set(m.entityKey, list);
        if (m.op === 'add_sub_issue' && typeof m.payload.childIssueKey === 'string') {
          pendingSubChildKeys.add(m.payload.childIssueKey);
        }
        if (m.op === 'remove_sub_issue' && typeof m.payload.childIssueKey === 'string') {
          pendingDetachChildKeys.add(m.payload.childIssueKey);
        }
      }

      const remoteChildKeys = new Set<string>();
      const toPut: GitHubIssue[] = [];

      for (const raw of rawChildren) {
        let childRepo = parentRepoFullName;
        if (typeof raw.repository_url === 'string') {
          const match = raw.repository_url.match(/\/repos\/([^/]+\/[^/]+)$/);
          if (match) childRepo = match[1];
        }
        const childKey = `${childRepo}#${raw.number}`;
        remoteChildKeys.add(childKey);
        if (pendingDetachChildKeys.has(childKey)) continue;

        const existing = await db.issues.get(childKey);
        const mapped = mapRawIssue(raw, childRepo, existing);
        mapped.parentIssueKey = parentIssueKey;
        mapped.parentIssueNumber = parentIssueNumber;
        const rebased = overlayPendingMutations(mapped, mutsByKey.get(childKey) ?? []);

        if (!issuesSemanticallyEqual(existing, rebased)) {
          toPut.push(rebased);
          changed = true;
        }
      }

      if (toPut.length > 0) {
        await db.issues.bulkPut(toPut);
      }

      // Prune remotely detached children ONLY when scan is complete
      if (complete) {
        const currentChildren = await db.issues
          .where('parentIssueKey')
          .equals(parentIssueKey)
          .toArray();
        for (const child of currentChildren) {
          if (
            child.number > 0 &&
            !remoteChildKeys.has(child.id) &&
            !pendingSubChildKeys.has(child.id)
          ) {
            await db.issues.update(child.id, {
              parentIssueKey: null,
              parentIssueNumber: null,
            });
            changed = true;
          }
        }
      }

      const finalChildren = await db.issues
        .where('parentIssueKey')
        .equals(parentIssueKey)
        .toArray();
      const total = finalChildren.length;
      const completed = finalChildren.filter((c) => c.state === 'closed').length;
      const percentCompleted = total > 0 ? Math.round((completed / total) * 100) : 0;

      await db.issues.update(parentIssueKey, {
        subIssuesLoadedAt: new Date().toISOString(),
        subIssuesSummary: total > 0 ? { total, completed, percentCompleted } : undefined,
      });

      if (cacheEntry) {
        await db.httpCache.put(cacheEntry);
      }
    }
  );

  return { changed, aborted };
}
