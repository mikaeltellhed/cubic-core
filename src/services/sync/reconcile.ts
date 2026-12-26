import { db } from '../../db/database';
import type {
  GitHubComment,
  GitHubIssue,
  GitHubTimelineEvent,
  HttpCacheRecord,
  IssueState,
  IssueStateReason,
  LockReason,
  MutationRecord,
} from '../../types/github';
import { mapRawComment, mapRawIssue, mapRawTimelineEvent } from '../githubApi';

export const MAPPER_VERSION = 3;

export function makeHttpCacheKey(actorId: number | null | undefined, canonicalUrl: string): string {
  return `${actorId ?? 'anon'}:v${MAPPER_VERSION}:${canonicalUrl}`;
}

/**
 * Pure field-level rebase: starts from authoritative remote issue data
 * and replays all dirty local fields from pending/syncing/error mutations in order.
 */
export function overlayPendingMutations(
  serverIssue: GitHubIssue,
  pendingMuts: MutationRecord[]
): GitHubIssue {
  if (pendingMuts.length === 0) return serverIssue;

  let merged: GitHubIssue = { ...serverIssue };
  let hasDirtyEdit = false;

  const sorted = [...pendingMuts].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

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
      if ('milestone' in p) {
        merged.milestoneNumber = (p.milestone as number | null) ?? null;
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
      syncStatus: sorted.some((m) => m.status === 'error') ? 'error' : 'pending',
    };
  }
  return merged;
}

function issuesSemanticallyEqual(a: GitHubIssue | undefined, b: GitHubIssue): boolean {
  if (!a) return false;
  return (
    a.title === b.title &&
    a.body === b.body &&
    a.state === b.state &&
    a.state_reason === b.state_reason &&
    a.locked === b.locked &&
    a.milestoneNumber === b.milestoneNumber &&
    a.commentsCount === b.commentsCount &&
    a.updated_at === b.updated_at &&
    a.parentIssueKey === b.parentIssueKey &&
    a.syncStatus === b.syncStatus &&
    a.subIssuesSummary?.total === b.subIssuesSummary?.total &&
    a.subIssuesSummary?.completed === b.subIssuesSummary?.completed &&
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
    [db.issues, db.mutations, db.repos, db.settings, db.httpCache],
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

      const allMuts = await db.mutations.toArray();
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
        }
      }

      if (toPut.length > 0) {
        await db.issues.bulkPut(toPut);
      }
      if (cacheEntry && !skippedAny) {
        await db.httpCache.put(cacheEntry);
      }
    }
  );

  return { changedCount, changedIssueIds, aborted };
}

/**
 * Reconciles comments & timeline events atomically while protecting pending local comments,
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
}): Promise<{ newCommentIds: string[]; aborted: boolean }> {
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

      const muts = await db.mutations
        .filter((m) => m.repoFullName === repoFullName && (m.entityType === 'comment' || m.entityType === 'reaction'))
        .toArray();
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

      // Extract comments from either explicit rawComments OR timeline `commented` events!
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
        // Preserve pending local edit body
        const pendingBody = pendingEditByCommentId.get(mapped.id);
        if (pendingBody !== undefined) {
          mapped.body = pendingBody;
          mapped.syncStatus = 'pending';
        }

        if (!prev) {
          newCommentIds.push(mapped.id);
          commentsToPut.push(mapped);
        } else if (prev.body !== mapped.body || prev.updated_at !== mapped.updated_at || prev.reactions.total_count !== mapped.reactions.total_count) {
          commentsToPut.push(mapped);
        }
      }

      if (commentsToPut.length > 0) {
        await db.comments.bulkPut(commentsToPut);
      }

      // Prune remotely deleted comments ONLY on a complete comments scan
      if (commentsComplete && rawComments) {
        for (const existing of existingComments) {
          if (
            existing.githubId &&
            existing.syncStatus === 'synced' &&
            !seenRemoteIds.has(existing.id)
          ) {
            await db.comments.delete(existing.id);
          }
        }
      }

      // Reconcile timeline events (deterministic IDs)
      if (rawTimeline) {
        const mappedEvents: GitHubTimelineEvent[] = [];
        for (let i = 0; i < rawTimeline.length; i++) {
          const ev = mapRawTimelineEvent(rawTimeline[i], repoFullName, issueKey, i);
          if (ev) mappedEvents.push(ev);
        }
        if (mappedEvents.length > 0) {
          await db.timeline.bulkPut(mappedEvents);
        }
      }

      const now = new Date().toISOString();
      const issuePatch: Partial<GitHubIssue> = {};
      if (rawComments || rawTimeline) issuePatch.commentsLoadedAt = now;
      if (rawTimeline) issuePatch.timelineLoadedAt = now;
      if (Object.keys(issuePatch).length > 0) {
        await db.issues.update(issueKey, issuePatch);
      }

      if (cacheEntries.length > 0) {
        await db.httpCache.bulkPut(cacheEntries);
      }
    }
  );

  return { newCommentIds, aborted };
}

/**
 * Reconciles native GitHub sub-issues for a parent issue:
 * - Upserts remote children (including cross-repo children)
 * - On a complete scan, clears parentIssueKey on remotely unlinked children
 *   while preserving any pending local sub-issue mutations or temp children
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

      const muts = await db.mutations.toArray();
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
        subIssuesSummary: { total, completed, percentCompleted },
      });

      if (cacheEntry) {
        await db.httpCache.put(cacheEntry);
      }
    }
  );

  return { changed, aborted };
}
