import { db, getSettings } from '../../db/database';
import { MAPPER_VERSION } from './reconcile';

export interface CachePruneReport {
  prunedIssueDetails: number;
  prunedPullDetails: number;
  prunedComments: number;
  prunedTimeline: number;
  prunedReviews: number;
  prunedReviewComments: number;
  prunedHttpCache: number;
  prunedClosedIssues: number;
  prunedClosedPulls: number;
  prunedReportBlobs: number;
}

const DEFAULT_MAX_ISSUE_DETAILS = 150;
const DEFAULT_MAX_PR_DETAILS = 75;
const HTTP_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const REPORT_BLOB_MAX_BYTES = 50 * 1024 * 1024; // 50 MB cap for immutable report JSON/CSV blobs
const CLOSED_ISSUES_SOFT_CAP_PER_REPO = 350;
const CLOSED_PRS_SOFT_CAP_PER_REPO = 250;

/**
 * Bounded LRU cache pruner for Cubic's IndexedDB workspace.
 *
 * Guarantees:
 * - Never prunes any open issue/PR, active open detail view, item with pending/error mutations,
 *   unsaved draft, unread inbox item, active Project v2 item, or child of an open parent.
 * - Bounds heavy detail tables (`comments`, `timeline`, `pullReviews`, `pullReviewComments`)
 *   to the most recently accessed `maxIssueDetails` (default 150) issues and 75 PRs.
 * - Cleans up stale `httpCache` validators (>30d or from previous `MAPPER_VERSION` releases).
 * - Optionally compacts closed issues/PRs older than `cacheWindowDays` beyond per-repo soft caps.
 */
export async function pruneWorkspaceCache(options: {
  openIssueId?: string | null;
  openPrId?: string | null;
  compactClosed?: boolean;
  nowMs?: number;
} = {}): Promise<CachePruneReport> {
  const now = options.nowMs ?? Date.now();
  const settings = await getSettings();
  const maxIssueDetails = Math.max(25, settings.detailCacheMaxEntities ?? DEFAULT_MAX_ISSUE_DETAILS);
  const maxPrDetails = Math.max(15, Math.round(maxIssueDetails / 2) || DEFAULT_MAX_PR_DETAILS);
  const windowDays = settings.cacheWindowDays ?? 90;
  const closedCutoffIso = new Date(now - windowDays * 24 * 60 * 60 * 1000).toISOString();

  const report: CachePruneReport = {
    prunedIssueDetails: 0,
    prunedPullDetails: 0,
    prunedComments: 0,
    prunedTimeline: 0,
    prunedReviews: 0,
    prunedReviewComments: 0,
    prunedHttpCache: 0,
    prunedClosedIssues: 0,
    prunedClosedPulls: 0,
    prunedReportBlobs: 0,
  };

  // Build protected entity set (pending/error mutations, drafts, open item, active project items)
  const [activeMutations, allDrafts, allProjectItems] = await Promise.all([
    db.mutations.toArray(),
    db.drafts.toArray(),
    db.projectItems.toArray(),
  ]);

  const protectedKeys = new Set<string>();
  if (options.openIssueId) protectedKeys.add(options.openIssueId);
  if (options.openPrId) protectedKeys.add(options.openPrId);
  for (const m of activeMutations) {
    protectedKeys.add(m.entityKey);
    for (const k of m.affectedKeys ?? []) protectedKeys.add(k);
  }
  for (const d of allDrafts) {
    if (d.key.startsWith('comment::')) {
      protectedKeys.add(d.key.slice('comment::'.length));
    }
  }
  const projectIssueKeys = new Set(allProjectItems.map((pi) => pi.issueKey));

  // 1. Prune heavy detail tables for issues beyond LRU cap
  const allIssues = await db.issues.toArray();
  const issuesWithDetails = allIssues.filter(
    (i) => Boolean(i.commentsLoadedAt || i.timelineLoadedAt) && !protectedKeys.has(i.id)
  );
  if (issuesWithDetails.length > maxIssueDetails) {
    // Sort most recently accessed/updated first; evict the tail
    issuesWithDetails.sort((a, b) => {
      const ta = a.lastAccessedAt ?? Date.parse(a.updated_at);
      const tb = b.lastAccessedAt ?? Date.parse(b.updated_at);
      return tb - ta;
    });
    const toEvict = issuesWithDetails.slice(maxIssueDetails);
    const evictKeys = toEvict.map((i) => i.id);

    await db.transaction('rw', [db.issues, db.comments, db.timeline], async () => {
      const cDel = await db.comments.where('issueKey').anyOf(evictKeys).delete();
      const tDel = await db.timeline.where('issueKey').anyOf(evictKeys).delete();
      report.prunedComments += cDel;
      report.prunedTimeline += tDel;
      report.prunedIssueDetails += evictKeys.length;
      for (const k of evictKeys) {
        await db.issues.update(k, {
          commentsLoadedAt: undefined,
          timelineLoadedAt: undefined,
        });
      }
    });
  }

  // 2. Prune heavy detail tables for PRs beyond LRU cap
  const allPulls = await db.pullRequests.toArray();
  const pullsWithDetails = allPulls.filter(
    (p) =>
      Boolean(p.detailsLoadedAt || p.commentsLoadedAt || p.timelineLoadedAt) &&
      !protectedKeys.has(p.id)
  );
  if (pullsWithDetails.length > maxPrDetails) {
    pullsWithDetails.sort((a, b) => {
      const ta = a.lastAccessedAt ?? Date.parse(a.updated_at);
      const tb = b.lastAccessedAt ?? Date.parse(b.updated_at);
      return tb - ta;
    });
    const toEvict = pullsWithDetails.slice(maxPrDetails);
    const evictKeys = toEvict.map((p) => p.id);

    await db.transaction(
      'rw',
      [db.pullRequests, db.comments, db.timeline, db.pullReviews, db.pullReviewComments],
      async () => {
        report.prunedComments += await db.comments.where('issueKey').anyOf(evictKeys).delete();
        report.prunedTimeline += await db.timeline.where('issueKey').anyOf(evictKeys).delete();
        report.prunedReviews += await db.pullReviews.where('prKey').anyOf(evictKeys).delete();
        report.prunedReviewComments += await db.pullReviewComments
          .where('prKey')
          .anyOf(evictKeys)
          .delete();
        report.prunedPullDetails += evictKeys.length;
        for (const k of evictKeys) {
          await db.pullRequests.update(k, {
            detailsLoadedAt: undefined,
            commentsLoadedAt: undefined,
            timelineLoadedAt: undefined,
          });
        }
      }
    );
  }

  // 3. Prune stale httpCache entries (>30d old or orphaned from older MAPPER_VERSION)
  const staleCutoff = now - HTTP_CACHE_TTL_MS;
  const currentVersionMarker = `:v${MAPPER_VERSION}:`;
  const allCache = await db.httpCache.toArray();
  const staleCacheKeys: string[] = [];
  for (const row of allCache) {
    if (
      row.checkedAt < staleCutoff ||
      !row.key.includes(currentVersionMarker)
    ) {
      staleCacheKeys.push(row.key);
    }
  }
  if (staleCacheKeys.length > 0) {
    await db.httpCache.bulkDelete(staleCacheKeys);
    report.prunedHttpCache = staleCacheKeys.length;
  }

  // 4. Optional closed-entity window compaction (evicts old closed issues/PRs outside window beyond soft cap)
  if (options.compactClosed) {
    const openIssueIds = new Set(allIssues.filter((i) => i.state === 'open').map((i) => i.id));

    const closedIssuesByRepo = new Map<string, typeof allIssues>();
    for (const issue of allIssues) {
      if (issue.state !== 'closed') continue;
      if (protectedKeys.has(issue.id) || projectIssueKeys.has(issue.id)) continue;
      if (issue.parentIssueKey && openIssueIds.has(issue.parentIssueKey)) continue;
      const list = closedIssuesByRepo.get(issue.repoFullName) ?? [];
      list.push(issue);
      closedIssuesByRepo.set(issue.repoFullName, list);
    }

    const issueIdsToDelete: string[] = [];
    for (const list of closedIssuesByRepo.values()) {
      if (list.length <= CLOSED_ISSUES_SOFT_CAP_PER_REPO) continue;
      list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      for (let idx = CLOSED_ISSUES_SOFT_CAP_PER_REPO; idx < list.length; idx++) {
        if (list[idx].updated_at < closedCutoffIso) {
          issueIdsToDelete.push(list[idx].id);
        }
      }
    }

    if (issueIdsToDelete.length > 0) {
      await db.transaction('rw', [db.issues, db.comments, db.timeline], async () => {
        await db.issues.bulkDelete(issueIdsToDelete);
        report.prunedComments += await db.comments.where('issueKey').anyOf(issueIdsToDelete).delete();
        report.prunedTimeline += await db.timeline.where('issueKey').anyOf(issueIdsToDelete).delete();
      });
      report.prunedClosedIssues = issueIdsToDelete.length;
    }

    const closedPullsByRepo = new Map<string, typeof allPulls>();
    for (const pr of allPulls) {
      if (pr.state === 'open') continue;
      if (protectedKeys.has(pr.id)) continue;
      const list = closedPullsByRepo.get(pr.repoFullName) ?? [];
      list.push(pr);
      closedPullsByRepo.set(pr.repoFullName, list);
    }

    const prIdsToDelete: string[] = [];
    for (const list of closedPullsByRepo.values()) {
      if (list.length <= CLOSED_PRS_SOFT_CAP_PER_REPO) continue;
      list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      for (let idx = CLOSED_PRS_SOFT_CAP_PER_REPO; idx < list.length; idx++) {
        if (list[idx].updated_at < closedCutoffIso) {
          prIdsToDelete.push(list[idx].id);
        }
      }
    }

    if (prIdsToDelete.length > 0) {
      await db.transaction(
        'rw',
        [db.pullRequests, db.comments, db.timeline, db.pullReviews, db.pullReviewComments],
        async () => {
          await db.pullRequests.bulkDelete(prIdsToDelete);
          report.prunedComments += await db.comments.where('issueKey').anyOf(prIdsToDelete).delete();
          report.prunedTimeline += await db.timeline.where('issueKey').anyOf(prIdsToDelete).delete();
          report.prunedReviews += await db.pullReviews.where('prKey').anyOf(prIdsToDelete).delete();
          report.prunedReviewComments += await db.pullReviewComments
            .where('prKey')
            .anyOf(prIdsToDelete)
            .delete();
        }
      );
      report.prunedClosedPulls = prIdsToDelete.length;
    }
  }

  // 5. Bound immutable report data blobs to REPORT_BLOB_MAX_BYTES (LRU by lastAccessedAt without holding all content in RAM)
  const blobMetas: { id: string; sizeBytes: number; lastAccessedAt: number }[] = [];
  let totalBlobBytes = 0;
  await db.reportBlobs.each((b) => {
    const size = b.sizeBytes || b.content.length;
    totalBlobBytes += size;
    blobMetas.push({ id: b.id, sizeBytes: size, lastAccessedAt: b.lastAccessedAt });
  });
  if (totalBlobBytes > REPORT_BLOB_MAX_BYTES) {
    blobMetas.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    const blobsToDelete: string[] = [];
    for (const b of blobMetas) {
      if (totalBlobBytes <= REPORT_BLOB_MAX_BYTES * 0.8) break;
      blobsToDelete.push(b.id);
      totalBlobBytes -= b.sizeBytes;
    }
    if (blobsToDelete.length > 0) {
      await db.reportBlobs.bulkDelete(blobsToDelete);
      report.prunedReportBlobs = blobsToDelete.length;
    }
  }

  return report;
}
