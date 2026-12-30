import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllWorkspaceData, db, updateSettings } from '../../db/database';
import { emptyReactions, type GitHubIssue, type GitHubPullRequest } from '../../types/github';
import { pruneWorkspaceCache } from './cachePruner';
import { PrefetchController } from './prefetch';
import { makeHttpCacheKey } from './reconcile';

const alice = {
  id: 1,
  login: 'alice',
  avatar_url: '',
  html_url: 'https://github.com/alice',
};

function makeIssue(num: number, overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  const now = new Date().toISOString();
  return {
    id: `acme/app#${num}`,
    githubId: 1000 + num,
    repoFullName: 'acme/app',
    number: num,
    title: `Issue #${num}`,
    body: '',
    state: 'open',
    state_reason: null,
    locked: false,
    active_lock_reason: null,
    user: alice,
    assignees: [],
    labels: [],
    milestoneNumber: null,
    commentsCount: 1,
    reactions: emptyReactions(),
    created_at: now,
    updated_at: now,
    closed_at: null,
    html_url: `https://github.com/acme/app/issues/${num}`,
    syncStatus: 'synced',
    localUpdatedAt: now,
    ...overrides,
  };
}

function makePr(num: number, overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest {
  const now = new Date().toISOString();
  return {
    id: `acme/app!${num}`,
    githubId: 5000 + num,
    repoFullName: 'acme/app',
    number: num,
    title: `PR #${num}`,
    body: '',
    state: 'merged',
    isDraft: false,
    locked: false,
    user: alice,
    assignees: [],
    requestedReviewers: [],
    labels: [],
    milestoneNumber: null,
    headRef: `feat/${num}`,
    baseRef: 'main',
    mergedAt: now,
    commentsCount: 1,
    created_at: now,
    updated_at: now,
    closed_at: now,
    html_url: `https://github.com/acme/app/pull/${num}`,
    syncStatus: 'synced',
    ...overrides,
  };
}

describe('PrefetchController — hover intent debounce & concurrency cap', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cancels rapid mouse sweeps and only prefetches when pointer dwells >= 180ms', async () => {
    vi.useFakeTimers();
    const fetchedIssues: string[] = [];
    const fetchedPulls: string[] = [];
    const ctrl = new PrefetchController({
      prefetchIssue: async (id) => {
        fetchedIssues.push(id);
      },
      prefetchPull: async (id) => {
        fetchedPulls.push(id);
      },
    });

    // Rapid sweep across 20 rows (20ms each) -> 0 fetches!
    for (let i = 1; i <= 20; i++) {
      ctrl.scheduleIssue(`acme/app#${i}`, 180);
      vi.advanceTimersByTime(20);
      ctrl.cancel(`acme/app#${i}`);
    }
    vi.advanceTimersByTime(500);
    expect(fetchedIssues).toEqual([]);

    // Dwell on row #21 for 180ms -> fires exactly once
    ctrl.scheduleIssue('acme/app#21', 180);
    await vi.advanceTimersByTimeAsync(179);
    expect(fetchedIssues).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(fetchedIssues).toEqual(['acme/app#21']);

    // Dwell on a PR after previous prefetch settled -> fires once
    ctrl.schedulePullRequest('acme/app!53', 180);
    await vi.advanceTimersByTimeAsync(185);
    expect(fetchedPulls).toEqual(['acme/app!53']);
  });
});

describe('Smart Windowed Cache — LRU Detail & Stale HttpCache Pruner', () => {
  beforeEach(async () => {
    await clearAllWorkspaceData();
    await db.settings.clear();
  });

  it('enforces LRU detail cap while protecting open items, pending mutations, and drafts, and cleans old httpCache', async () => {
    const now = Date.parse('2026-12-30T12:00:00.000Z');
    await updateSettings({
      detailCacheMaxEntities: 25,
      cacheWindowDays: 90,
    });

    // Seed 30 issues with loaded comments/timeline; #1 is oldest (1..30 by lastAccessedAt)
    const issues: GitHubIssue[] = [];
    const comments = [];
    for (let i = 1; i <= 30; i++) {
      issues.push(
        makeIssue(i, {
          commentsLoadedAt: '2026-12-20T00:00:00Z',
          timelineLoadedAt: '2026-12-20T00:00:00Z',
          lastAccessedAt: now - (31 - i) * 60_000,
        })
      );
      comments.push({
        id: `acme/app#c-${i}`,
        githubId: i,
        repoFullName: 'acme/app',
        issueKey: `acme/app#${i}`,
        issueNumber: i,
        user: alice,
        body: `Comment ${i}`,
        reactions: emptyReactions(),
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
        html_url: '',
        syncStatus: 'synced' as const,
      });
    }
    await db.issues.bulkPut(issues);
    await db.comments.bulkPut(comments);

    // Protect oldest issue #1 via an unsaved draft and #2 as currently open
    await db.drafts.put({
      key: 'comment::acme/app#1',
      body: 'Unsent draft',
      updatedAt: '2026-12-30T00:00:00Z',
    });

    // Seed 2 stale httpCache rows (old mapper v1 + >30d old) and 1 fresh row
    const freshKey = makeHttpCacheKey(1, 'https://api.github.com/repos/acme/app/issues');
    await db.httpCache.bulkPut([
      {
        key: freshKey,
        scope: 'repo_issues',
        repoFullName: 'acme/app',
        url: 'https://api.github.com/repos/acme/app/issues',
        checkedAt: now - 1000,
      },
      {
        key: '1:v1:https://api.github.com/repos/acme/app/old-mapper',
        scope: 'repo_issues',
        repoFullName: 'acme/app',
        url: 'https://api.github.com/repos/acme/app/old-mapper',
        checkedAt: now - 1000,
      },
      {
        key: makeHttpCacheKey(1, 'https://api.github.com/repos/acme/app/stale-35d'),
        scope: 'issue',
        repoFullName: 'acme/app',
        url: 'https://api.github.com/repos/acme/app/stale-35d',
        checkedAt: now - 35 * 24 * 60 * 60 * 1000,
      },
    ]);

    // Also seed 20 PRs with details (PR cap = Math.max(15, round(25/2)) = 15)
    const prs: GitHubPullRequest[] = [];
    const reviews = [];
    for (let i = 1; i <= 20; i++) {
      prs.push(
        makePr(i, {
          detailsLoadedAt: '2026-12-20T00:00:00Z',
          lastAccessedAt: now - (21 - i) * 60_000,
        })
      );
      reviews.push({
        id: `acme/app!${i}#rev-${i}`,
        githubId: i,
        prKey: `acme/app!${i}`,
        repoFullName: 'acme/app',
        prNumber: i,
        user: alice,
        state: 'APPROVED',
        body: 'LGTM',
        submitted_at: '2026-12-20T00:00:00Z',
        html_url: '',
      });
    }
    await db.pullRequests.bulkPut(prs);
    await db.pullReviews.bulkPut(reviews);

    const report = await pruneWorkspaceCache({
      openIssueId: 'acme/app#2',
      compactClosed: false,
      nowMs: now,
    });

    // 28 unprotected issues -> cap 25 -> evicts 3 oldest unprotected (#3, #4, #5)
    expect(report.prunedIssueDetails).toBe(3);
    expect(await db.comments.get('acme/app#c-1')).toBeDefined(); // protected by draft
    expect(await db.comments.get('acme/app#c-2')).toBeDefined(); // protected as open
    expect(await db.comments.get('acme/app#c-3')).toBeUndefined(); // evicted
    expect(await db.comments.get('acme/app#c-30')).toBeDefined(); // newest kept

    // 20 PRs -> cap 15 -> evicts 5 oldest PR details & reviews
    expect(report.prunedPullDetails).toBe(5);
    expect(report.prunedReviews).toBe(5);

    // 2 stale httpCache rows removed, 1 fresh row kept
    expect(report.prunedHttpCache).toBe(2);
    expect(await db.httpCache.get(freshKey)).toBeDefined();
    expect(await db.httpCache.count()).toBe(1);
  });
});
