import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, DEFAULT_SETTINGS, updateSettings } from '../../db/database';
import { emptyReactions, type GitHubIssue, type MutationRecord } from '../../types/github';
import { getEffectiveSubIssueCounts } from '../../utils/subIssues';
import { __resetAuthSessionForTests } from '../authSession';
import { syncEngine } from '../syncEngine';
import { requestGovernor } from './governor';
import {
  applyRemoteIssuesTransactional,
  makeHttpCacheKey,
  overlayPendingMutations,
  reconcileIssueActivityTransactional,
  reconcileSubIssuesTransactional,
} from './reconcile';
import { BurstCapTracker, computeNextIntervalMs, computeSyncMode } from './scheduler';

function makeIssue(overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  const now = '2026-06-01T10:00:00Z';
  return {
    id: 'acme/app#1',
    githubId: 1001,
    nodeId: 'I_1001',
    repoFullName: 'acme/app',
    number: 1,
    title: 'Base issue',
    body: 'Initial body',
    state: 'open',
    state_reason: null,
    locked: false,
    active_lock_reason: null,
    user: { id: 1, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    assignees: [],
    labels: ['bug'],
    milestoneNumber: null,
    commentsCount: 0,
    reactions: emptyReactions(),
    created_at: now,
    updated_at: now,
    serverUpdatedAt: now,
    closed_at: null,
    html_url: 'https://github.com/acme/app/issues/1',
    syncStatus: 'synced',
    localUpdatedAt: now,
    ...overrides,
  };
}

function makeRawIssue(number: number, updatedAt: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 10_000 + number,
    node_id: `I_${10_000 + number}`,
    number,
    title: `Issue #${number}`,
    body: `Body #${number}`,
    state: 'open',
    state_reason: null,
    locked: false,
    user: { id: 1, login: 'agent-bot', avatar_url: '', html_url: 'https://github.com/agent-bot' },
    assignees: [],
    labels: [],
    comments: 0,
    created_at: '2026-06-01T00:00:00Z',
    updated_at: updatedAt,
    html_url: `https://github.com/acme/app/issues/${number}`,
    ...overrides,
  };
}

async function seedRealRepo() {
  const now = '2026-06-01T00:00:00Z';
  await db.repos.put({
    fullName: 'acme/app',
    owner: 'acme',
    name: 'app',
    description: 'Real test repo',
    private: false,
    defaultBranch: 'main',
    openIssuesCount: 1,
    html_url: 'https://github.com/acme/app',
    isDemo: false,
    cacheHits304: 0,
    addedAt: now,
    lastFullSyncAt: now,
  });
  await updateSettings({
    githubToken: 'ghp_test_token',
    viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    offlineMode: false,
  });
}

beforeEach(async () => {
  __resetAuthSessionForTests();
  requestGovernor.resetForTests();
  syncEngine.resetForTests();
  await db.delete();
  await db.open();
  await db.settings.put({ ...DEFAULT_SETTINGS });
});

afterEach(() => {
  syncEngine.resetForTests();
  vi.restoreAllMocks();
});

describe('Smart Polling — Stable-URL ETag 304 & Multi-page Catch-up', () => {
  it('uses stable URL + cache: no-store, caches ETag, and takes 0-write 304 fast path', async () => {
    await seedRealRepo();

    const seenInits: { url: string; cache?: RequestCache; ifNoneMatch?: string | null }[] = [];
    let callCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      callCount += 1;
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenInits.push({
        url,
        cache: init?.cache,
        ifNoneMatch: headers.get('If-None-Match'),
      });

      if (callCount === 1) {
        return new Response(JSON.stringify([makeRawIssue(42, '2026-06-01T12:00:00Z')]), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: 'W/"abc123"',
            'X-RateLimit-Resource': 'core',
            'X-RateLimit-Limit': '5000',
            'X-RateLimit-Remaining': '4999',
            'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 3600),
          },
        });
      }

      // Second call must receive If-None-Match and respond 304 Not Modified
      return new Response(null, {
        status: 304,
        headers: {
          ETag: 'W/"abc123"',
          'X-RateLimit-Resource': 'core',
          'X-RateLimit-Limit': '5000',
          'X-RateLimit-Remaining': '4999',
          'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 3600),
        },
      });
    });

    const first = await syncEngine.pollRepoHead('acme/app', { background: true });
    expect(first.changed).toBe(true);
    expect(first.notModified).toBe(false);
    expect(seenInits[0].cache).toBe('no-store');
    expect(seenInits[0].url).toBe(
      'https://api.github.com/repos/acme/app/issues?state=all&sort=updated&direction=desc&per_page=50'
    );
    expect(seenInits[0].ifNoneMatch).toBeNull();
    expect((await db.issues.get('acme/app#42'))?.title).toBe('Issue #42');

    // Second poll sends the stored ETag to the exact same stable URL
    const second = await syncEngine.pollRepoHead('acme/app', { background: true });
    expect(second.notModified).toBe(true);
    expect(second.changed).toBe(false);
    expect(seenInits[1].url).toBe(seenInits[0].url);
    expect(seenInits[1].cache).toBe('no-store');
    expect(seenInits[1].ifNoneMatch).toBe('W/"abc123"');

    const repo = await db.repos.get('acme/app');
    expect(repo?.cacheHits304).toBe(1);
  });

  it('triggers ascending multi-page catch-up when >50 issues updated since watermark', async () => {
    await seedRealRepo();

    // Seed an existing watermark in httpCache from 10:00:00Z
    const canonicalUrl =
      'https://api.github.com/repos/acme/app/issues?state=all&sort=updated&direction=desc&per_page=50';
    await db.httpCache.put({
      key: makeHttpCacheKey(101, canonicalUrl),
      scope: 'repo_issues',
      repoFullName: 'acme/app',
      url: canonicalUrl,
      etag: '"old-etag"',
      watermark: '2026-06-01T10:00:00Z',
      checkedAt: Date.now() - 60_000,
    });

    // Head response has 50 items all newer than 10:00:00Z (11:01..11:50) -> triggers catch-up!
    const head50 = Array.from({ length: 50 }, (_, idx) => {
      const n = 100 - idx;
      const min = String(50 - idx).padStart(2, '0');
      return makeRawIssue(n, `2026-06-01T11:${min}:00Z`);
    });
    // Catch-up ascending page returns older missed item #20 from 10:05:00Z
    const catchUpPage = [makeRawIssue(20, '2026-06-01T10:05:00Z')];

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('direction=desc')) {
        return new Response(JSON.stringify(head50), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"new-etag"' },
        });
      }
      if (url.includes('direction=asc')) {
        return new Response(JSON.stringify(catchUpPage), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('[]', { status: 200 });
    });

    await syncEngine.pollRepoHead('acme/app', { background: true });

    expect(requestedUrls.some((u) => u.includes('direction=asc') && u.includes('since='))).toBe(true);
    expect(await db.issues.get('acme/app#100')).toBeDefined();
    expect(await db.issues.get('acme/app#20')).toBeDefined();
  });
});

describe('Smart Polling — Request Governor & Rate-Limit Resilience', () => {
  it('tracks REST (core) and GraphQL budgets separately and enforces reserve headroom', async () => {
    requestGovernor.observeHeaders(
      'core',
      new Headers({
        'X-RateLimit-Resource': 'core',
        'X-RateLimit-Limit': '5000',
        'X-RateLimit-Remaining': '900', // below 25% reserve (1250)
        'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 1800),
      })
    );
    requestGovernor.observeGraphqlRateLimit({
      limit: 5000,
      remaining: 4500,
      resetAt: new Date(Date.now() + 3600_000).toISOString(),
      cost: 1,
    });

    expect(requestGovernor.canRunBackgroundPoll('core', true)).toBe(false);
    expect(requestGovernor.canRunBackgroundPoll('graphql', true)).toBe(true);
    expect(requestGovernor.getStretchFactor('core')).toBeGreaterThanOrEqual(4);
    expect(requestGovernor.getStretchFactor('graphql')).toBe(1);
  });

  it('honors Retry-After and applies exponential fallback when CORS hides Retry-After', () => {
    const now = Date.now();
    // 1. Explicit Retry-After: 45s (+ 1–4s positive jitter)
    const hit1 = requestGovernor.recordRateLimitHit({
      resource: 'core',
      status: 429,
      headers: new Headers({ 'Retry-After': '45' }),
      message: 'secondary rate limit',
      now,
    });
    expect(hit1.kind).toBe('secondary');
    expect(hit1.pausedUntil).toBeGreaterThanOrEqual(now + 46_000);
    expect(hit1.pausedUntil).toBeLessThanOrEqual(now + 49_000);
    expect(requestGovernor.getPausedUntil('core', now)).toBe(hit1.pausedUntil);

    // 2. Missing Retry-After (CORS stripped) -> exponential fallback 60s -> 120s -> 240s (+jitter)
    requestGovernor.resetForTests();
    const f1 = requestGovernor.recordRateLimitHit({
      resource: 'core',
      status: 403,
      headers: new Headers(),
      message: 'secondary limit',
      now,
    });
    const f2 = requestGovernor.recordRateLimitHit({
      resource: 'core',
      status: 403,
      headers: new Headers(),
      message: 'secondary limit',
      now,
    });
    const f3 = requestGovernor.recordRateLimitHit({
      resource: 'core',
      status: 403,
      headers: new Headers(),
      message: 'secondary limit',
      now,
    });
    expect(f1.pausedUntil - now).toBeGreaterThanOrEqual(60_000);
    expect(f1.pausedUntil - now).toBeLessThan(70_000);
    expect(f2.pausedUntil - now).toBeGreaterThanOrEqual(120_000);
    expect(f2.pausedUntil - now).toBeLessThan(130_000);
    expect(f3.pausedUntil - now).toBeGreaterThanOrEqual(240_000);
    expect(f3.pausedUntil - now).toBeLessThan(250_000);

    // 3. Stale 60/hr primary pause clears immediately when healthy authenticated 5000/hr response arrives
    requestGovernor.resetForTests();
    requestGovernor.recordRateLimitHit({
      resource: 'core',
      status: 403,
      headers: new Headers({
        'X-RateLimit-Limit': '60',
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(Math.floor((now + 18 * 60_000) / 1000)),
      }),
      message: 'API rate limit exceeded',
      now,
    });
    expect(requestGovernor.getPausedUntil('core', now)).not.toBeNull();
    requestGovernor.observeHeaders(
      'core',
      new Headers({
        'X-RateLimit-Limit': '5000',
        'X-RateLimit-Remaining': '4967',
        'X-RateLimit-Reset': String(Math.floor((now + 18 * 60_000) / 1000)),
      }),
      { now: now + 1000 }
    );
    requestGovernor.recordSuccess('core');
    expect(requestGovernor.getPausedUntil('core', now + 1000)).toBeNull();
  });

  it('classifies GraphQL HTTP 200 RATE_LIMITED as rate-limit cooldown without triggering scope error', async () => {
    await seedRealRepo();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/user/installations')) {
        return new Response(JSON.stringify({ installations: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          errors: [
            {
              type: 'RATE_LIMITED',
              message: 'API rate limit already exceeded for user ID 101.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    await syncEngine.syncProjects({ syncItems: false });
    expect(syncEngine.getState().projectsAccessError).toBeNull();
    expect(requestGovernor.getPausedUntil('graphql')).not.toBeNull();
  });
});

describe('Smart Polling — Adaptive Scheduler & Burst Cap', () => {
  it('transitions across offline, hidden, burst, active, and idle modes accurately', () => {
    const t0 = 1_000_000;
    expect(
      computeSyncMode({
        online: false,
        offlineMode: false,
        anyVisible: true,
        lastInputAt: t0,
        lastRemoteChangeAt: t0,
        lastLocalWriteAt: t0,
        burstBudgetExhausted: false,
        now: t0,
      })
    ).toBe('offline');

    expect(
      computeSyncMode({
        online: true,
        offlineMode: false,
        anyVisible: false,
        lastInputAt: t0,
        lastRemoteChangeAt: t0,
        lastLocalWriteAt: t0,
        burstBudgetExhausted: false,
        now: t0,
      })
    ).toBe('hidden');

    expect(
      computeSyncMode({
        online: true,
        offlineMode: false,
        anyVisible: true,
        lastInputAt: t0,
        lastRemoteChangeAt: t0 - 10_000,
        lastLocalWriteAt: 0,
        burstBudgetExhausted: false,
        now: t0,
      })
    ).toBe('burst');

    expect(
      computeSyncMode({
        online: true,
        offlineMode: false,
        anyVisible: true,
        lastInputAt: t0 - 60_000,
        lastRemoteChangeAt: t0 - 120_000,
        lastLocalWriteAt: 0,
        burstBudgetExhausted: false,
        now: t0,
      })
    ).toBe('active');

    expect(
      computeSyncMode({
        online: true,
        offlineMode: false,
        anyVisible: true,
        lastInputAt: t0 - 6 * 60_000,
        lastRemoteChangeAt: t0 - 10 * 60_000,
        lastLocalWriteAt: 0,
        burstBudgetExhausted: false,
        now: t0,
      })
    ).toBe('idle');

    // Slow low-cost 0-cost polling between 15m and 60m so watching an agent work stays live
    expect(
      computeSyncMode({
        online: true,
        offlineMode: false,
        anyVisible: true,
        lastInputAt: t0 - 20 * 60_000,
        lastRemoteChangeAt: t0 - 20 * 60_000,
        lastLocalWriteAt: 0,
        burstBudgetExhausted: false,
        now: t0,
      })
    ).toBe('slow');
    expect(computeNextIntervalMs('open_issue', 'slow', { jitterRandom: () => 0.5 })).toBe(60_000);

    // Full deep-idle sleep (>60m untouched) drops to 0 reqs/hr overnight
    const tLate = 10_000_000;
    expect(
      computeSyncMode({
        online: true,
        offlineMode: false,
        anyVisible: true,
        lastInputAt: tLate - 65 * 60_000,
        lastRemoteChangeAt: tLate - 65 * 60_000,
        lastLocalWriteAt: tLate - 65 * 60_000,
        burstBudgetExhausted: false,
        now: tLate,
      })
    ).toBe('sleeping');
    expect(computeNextIntervalMs('open_issue', 'sleeping')).toBeNull();
  });

  it('caps Burst mode to 2 minutes per 5-minute rolling window and honors X-Poll-Interval', () => {
    const tracker = new BurstCapTracker();
    let t = 100_000;
    tracker.onModeObserved('burst', t);
    t += 70_000;
    tracker.onModeObserved('burst', t);
    expect(tracker.isExhausted(t)).toBe(false);
    t += 55_000; // total 125s >= 120s
    tracker.onModeObserved('burst', t);
    expect(tracker.isExhausted(t)).toBe(true);

    const interval = computeNextIntervalMs('open_issue', 'burst', {
      pollIntervalFloorMs: 60_000,
      jitterRandom: () => 0.5,
    });
    expect(interval).toBe(60_000);
  });
});

describe('Smart Polling — Reconcile, Field-Level Rebase & Actor Fencing', () => {
  it('rebases concurrent remote edits with local pending mutations without losing either side', () => {
    const remote = makeIssue({
      title: 'Old remote title',
      state: 'closed',
      state_reason: 'completed',
      labels: ['bug', 'agent-verified'],
      updated_at: '2026-06-01T10:05:00Z',
    });
    const pending: MutationRecord[] = [
      {
        id: 'm1',
        repoFullName: 'acme/app',
        entityType: 'issue',
        entityKey: 'acme/app#1',
        op: 'update_issue',
        payload: { issueNumber: 1, title: 'My local title edit', labels: ['bug', 'priority:high'] },
        dirtyFields: ['title', 'labels'],
        labelDelta: { add: ['priority:high'], remove: [] },
        description: 'Update title & priority',
        status: 'pending',
        retries: 0,
        createdAt: '2026-06-01T10:02:00Z',
      },
    ];

    const merged = overlayPendingMutations(remote, pending);
    // Remote agent's state & label are preserved!
    expect(merged.state).toBe('closed');
    expect(merged.labels).toContain('agent-verified');
    // User's local title & added priority label are ALSO preserved!
    expect(merged.title).toBe('My local title edit');
    expect(merged.labels).toContain('priority:high');
    expect(merged.syncStatus).toBe('pending');
  });

  it('aborts transactional writes when actor changed mid-flight (actor fencing)', async () => {
    await seedRealRepo(); // viewer id = 101

    // Switch viewer to 202 before late response from actor 101 arrives
    await updateSettings({
      viewer: { id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' },
    });

    const res = await applyRemoteIssuesTransactional({
      repoFullName: 'acme/app',
      rawIssues: [makeRawIssue(77, '2026-06-01T12:00:00Z')],
      actorId: 101,
      startedAt: Date.now(),
    });

    expect(res.aborted).toBe(true);
    expect(await db.issues.get('acme/app#77')).toBeUndefined();
  });

  it('extracts comments from /timeline events and protects pending comment edits', async () => {
    await seedRealRepo();
    await db.issues.put(makeIssue());

    // Pre-existing comment with a local pending edit
    await db.comments.put({
      id: 'acme/app#c-500',
      githubId: 500,
      repoFullName: 'acme/app',
      issueKey: 'acme/app#1',
      issueNumber: 1,
      user: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      body: 'Edited locally while offline',
      reactions: { ...emptyReactions(), '+1': 1, viewerReactions: ['+1'] },
      created_at: '2026-06-01T10:01:00Z',
      updated_at: '2026-06-01T10:02:00Z',
      html_url: 'https://github.com/acme/app/issues/1#issuecomment-500',
      syncStatus: 'pending',
    });
    await db.mutations.put({
      id: 'mut-c500',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'comment',
      entityKey: 'acme/app#c-500',
      op: 'update_comment',
      payload: { commentId: 'acme/app#c-500', githubCommentId: 500, body: 'Edited locally while offline' },
      description: 'Edit comment',
      status: 'pending',
      retries: 0,
      createdAt: '2026-06-01T10:02:00Z',
    });

    const rec = await reconcileIssueActivityTransactional({
      repoFullName: 'acme/app',
      issueKey: 'acme/app#1',
      issueNumber: 1,
      actorId: 101,
      rawTimeline: [
        {
          id: 500,
          event: 'commented',
          body: 'Stale server body',
          actor: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
          created_at: '2026-06-01T10:01:00Z',
          updated_at: '2026-06-01T10:01:00Z',
        },
        {
          id: 501,
          event: 'commented',
          body: 'Agent finished PR #99!',
          actor: { id: 9, login: 'coding-agent', avatar_url: '', html_url: 'https://github.com/coding-agent' },
          created_at: '2026-06-01T10:03:00Z',
          updated_at: '2026-06-01T10:03:00Z',
        },
      ],
    });

    expect(rec.newCommentIds).toEqual(['acme/app#c-501']);
    expect((await db.comments.get('acme/app#c-500'))?.body).toBe('Edited locally while offline');
    expect((await db.comments.get('acme/app#c-501'))?.body).toBe('Agent finished PR #99!');
  });

  it('prunes detached sub-issues only on complete scan while protecting pending attaches', async () => {
    await seedRealRepo();
    await db.issues.bulkPut([
      makeIssue({ id: 'acme/app#1', number: 1 }),
      makeIssue({ id: 'acme/app#2', number: 2, parentIssueKey: 'acme/app#1', parentIssueNumber: 1 }),
      makeIssue({ id: 'acme/app#3', number: 3, parentIssueKey: 'acme/app#1', parentIssueNumber: 1 }),
    ]);

    // Pending attach for #3 so it must NOT be detached even if absent from server yet
    await db.mutations.put({
      id: 'mut-attach-3',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'sub_issue',
      entityKey: 'acme/app#3',
      affectedKeys: ['acme/app#1', 'acme/app#3'],
      op: 'add_sub_issue',
      payload: { parentIssueKey: 'acme/app#1', childIssueKey: 'acme/app#3' },
      description: 'Attach #3',
      status: 'pending',
      retries: 0,
      createdAt: '2026-06-01T10:04:00Z',
    });

    // Incomplete scan: neither #2 nor #3 should be detached
    await reconcileSubIssuesTransactional({
      parentIssueKey: 'acme/app#1',
      parentIssueNumber: 1,
      parentRepoFullName: 'acme/app',
      rawChildren: [],
      complete: false,
      actorId: 101,
    });
    expect((await db.issues.get('acme/app#2'))?.parentIssueKey).toBe('acme/app#1');

    // Complete scan: #2 detached, #3 protected by pending mutation!
    await reconcileSubIssuesTransactional({
      parentIssueKey: 'acme/app#1',
      parentIssueNumber: 1,
      parentRepoFullName: 'acme/app',
      rawChildren: [],
      complete: true,
      actorId: 101,
    });
    expect((await db.issues.get('acme/app#2'))?.parentIssueKey).toBeNull();
    expect((await db.issues.get('acme/app#3'))?.parentIssueKey).toBe('acme/app#1');
  });
});

describe('Smart Polling — Outbox Rate-Limit Preservation, Split Creation & Partial GraphQL Safety', () => {
  it('keeps mutation pending without consuming retries on HTTP 429 rate-limit error', async () => {
    await seedRealRepo();
    await db.issues.put(makeIssue());
    await updateSettings({ offlineMode: true });
    await syncEngine.updateIssueLocal('acme/app#1', { title: 'Waiting for quota' });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'You have exceeded a secondary rate limit.' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
      })
    );

    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    const muts = await db.mutations.toArray();
    expect(muts).toHaveLength(1);
    expect(muts[0].status).toBe('pending');
    expect(muts[0].retries).toBe(0);
    expect(requestGovernor.getPausedUntil('core')).not.toBeNull();
  });

  it('does not duplicate issue creation if POST /issues succeeds and POST /sub_issues fails', async () => {
    await seedRealRepo();
    await db.issues.put(makeIssue({ id: 'acme/app#10', githubId: 10010, number: 10 }));
    await updateSettings({ offlineMode: true });

    await syncEngine.createSubIssueLocal('acme/app#10', { title: 'Atomic sub-issue' });

    let postIssueCalls = 0;
    let subIssueCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/repos/acme/app/issues') && method === 'POST') {
        postIssueCalls += 1;
        return new Response(JSON.stringify(makeRawIssue(11, '2026-06-01T12:00:00Z', { id: 10011, title: 'Atomic sub-issue' })), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/repos/acme/app/issues/10/sub_issues') && method === 'POST') {
        subIssueCalls += 1;
        if (subIssueCalls === 1) {
          return new Response(JSON.stringify({ message: 'Temporary server error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 10011 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    // Issue #11 is created once, and attach_sub_issue failed -> queued as separate step
    expect(postIssueCalls).toBe(1);
    expect(subIssueCalls).toBe(1);
    expect(await db.issues.get('acme/app#11')).toBeDefined();

    // Retry the failed add_sub_issue mutation -> must NOT POST /issues a second time!
    const remaining = await db.mutations.toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].op).toBe('add_sub_issue');
    await syncEngine.retryMutation(remaining[0].id);

    expect(postIssueCalls).toBe(1);
    expect(subIssueCalls).toBe(2);
    expect(await db.mutations.count()).toBe(0);
  });

  it('never prunes cached project items when GraphQL fetchProjectItems returns partial errors', async () => {
    await seedRealRepo();
    await db.projects.put({
      id: 'PVT_1',
      number: 1,
      ownerLogin: 'acme',
      ownerType: 'Organization',
      ownerId: 'O_1',
      title: 'Roadmap',
      shortDescription: '',
      readme: '',
      closed: false,
      url: 'https://github.com/orgs/acme/projects/1',
      fields: [],
      totalItemsCount: 1,
      updatedAt: '2026-06-01T00:00:00Z',
      syncStatus: 'synced',
    });
    await db.projectItems.put({
      id: 'PVTI_existing',
      projectId: 'PVT_1',
      issueKey: 'acme/app#1',
      repoFullName: 'acme/app',
      issueNumber: 1,
      fieldValues: {},
      updatedAt: '2026-06-01T00:00:00Z',
      syncStatus: 'synced',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            node: {
              items: {
                totalCount: 1,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
          errors: [{ type: 'FORBIDDEN', message: 'SAML SSO required for one repo' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await syncEngine.syncProjectItems('PVT_1');

    // Partial error response must NOT wipe PVTI_existing!
    expect(await db.projectItems.get('PVTI_existing')).toBeDefined();
  });

  it('persists livePollingEnabled toggle and keeps default enabled for signed-in users', async () => {
    expect(DEFAULT_SETTINGS.livePollingEnabled).toBe(true);

    await syncEngine.setLivePollingEnabled(false);
    expect(syncEngine.getState().livePollingEnabled).toBe(false);
    expect((await db.settings.get('singleton'))?.livePollingEnabled).toBe(false);

    await syncEngine.setLivePollingEnabled(true);
    expect(syncEngine.getState().livePollingEnabled).toBe(true);
    expect((await db.settings.get('singleton'))?.livePollingEnabled).toBe(true);
  });

  it('syncs new milestones & labels during delta refresh and prunes deleted milestones safely', async () => {
    await seedRealRepo();

    let milestoneCall = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/issues?')) {
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/labels?')) {
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/milestones?')) {
        milestoneCall += 1;
        if (milestoneCall === 1) {
          return new Response(
            JSON.stringify([
              {
                id: 5001,
                number: 1,
                title: 'v1.0 Launch',
                description: 'First milestone',
                state: 'open',
                open_issues: 3,
                closed_issues: 1,
                due_on: '2027-01-15T00:00:00Z',
                html_url: 'https://github.com/acme/app/milestone/1',
              },
            ]),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json', ETag: '"ms-etag-1"' },
            }
          );
        }
        return new Response(null, { status: 304, headers: { ETag: '"ms-etag-1"' } });
      }
      return new Response('[]', { status: 200 });
    });

    // Delta refresh (full: false) must pick up the new milestone!
    await syncEngine.syncRepo('acme/app', { full: false });
    const ms = await db.milestones.get('acme/app::m::1');
    expect(ms?.title).toBe('v1.0 Launch');
    expect((await db.repos.get('acme/app'))?.etagMilestones).toBe('"ms-etag-1"');

    // Second check hits 304 and increments cacheHits304 without losing cached milestone
    await syncEngine.syncAllMetadata('acme/app');
    expect(await db.milestones.get('acme/app::m::1')).toBeDefined();
    expect((await db.repos.get('acme/app'))?.cacheHits304).toBeGreaterThanOrEqual(1);
  });

  it('syncs collaborators conditionally with ETag during delta refresh and catches up background repos on first heartbeat', async () => {
    await seedRealRepo();
    await db.repos.update('acme/app', { lastSyncedAt: '2026-06-01T08:00:00Z' });

    let assigneesCall = 0;
    let polledIssuesFromHeartbeat = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/assignees?')) {
        assigneesCall += 1;
        if (assigneesCall === 1) {
          return new Response(
            JSON.stringify([
              { id: 901, login: 'new-teammate', avatar_url: '', html_url: 'https://github.com/new-teammate' },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"collab-etag-1"' } }
          );
        }
        return new Response(null, { status: 304, headers: { ETag: '"collab-etag-1"' } });
      }
      if (url.includes('/labels?') || url.includes('/milestones?')) {
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/graphql')) {
        return new Response(
          JSON.stringify({
            data: {
              r0: {
                issues: {
                  totalCount: 2,
                  nodes: [{ updatedAt: '2026-06-01T12:30:00Z' }],
                },
              },
              rateLimit: { limit: 5000, remaining: 4999, resetAt: new Date(Date.now() + 3600_000).toISOString(), cost: 1 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/issues?')) {
        polledIssuesFromHeartbeat = true;
        return new Response(JSON.stringify([makeRawIssue(88, '2026-06-01T12:30:00Z')]), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"hb-etag"' },
        });
      }
      return new Response('[]', { status: 200 });
    });

    // 1. Metadata sync pulls new collaborator and persists ETag
    await syncEngine.syncAllMetadata('acme/app');
    expect(await db.collaborators.get('acme/app::new-teammate')).toBeDefined();
    expect((await db.repos.get('acme/app'))?.etagCollaborators).toBe('"collab-etag-1"');

    // Second metadata sync gets 304 for assignees without dropping cached collaborator
    await syncEngine.syncAllMetadata('acme/app');
    expect(await db.collaborators.get('acme/app::new-teammate')).toBeDefined();

    // 2. First GraphQL heartbeat sees latestUpdatedAt (12:30) > lastSyncedAt (08:00) and catches up immediately!
    await syncEngine.pollBackgroundReposHeartbeat(new Set());
    expect(polledIssuesFromHeartbeat).toBe(true);
    expect(await db.issues.get('acme/app#88')).toBeDefined();
  });
});

describe('Polling Audit Regression Suite (Waves 1–3)', () => {
  it('catches remote comment edits & new timeline comments even when /issues/{n} returns 304', async () => {
    await seedRealRepo();
    await db.issues.put(
      makeIssue({
        id: 'acme/app#57',
        number: 57,
        commentsCount: 1,
        updated_at: '2026-06-01T10:00:00Z',
        serverUpdatedAt: '2026-06-01T10:00:00Z',
      })
    );
    await db.comments.put({
      id: 'acme/app#c-501',
      githubId: 501,
      repoFullName: 'acme/app',
      issueKey: 'acme/app#57',
      issueNumber: 57,
      user: { id: 2, login: 'agent-bot', avatar_url: '', html_url: 'https://github.com/agent-bot' },
      body: 'Working on it...',
      reactions: emptyReactions(),
      created_at: '2026-06-01T10:00:00Z',
      updated_at: '2026-06-01T10:00:00Z',
      html_url: 'https://github.com/acme/app/issues/57#issuecomment-501',
      syncStatus: 'synced',
    });

    const remoteUpdates: { issueIds: string[]; commentIds: string[] }[] = [];
    const unsub = syncEngine.onRemoteUpdate((ev) => remoteUpdates.push(ev));

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/issues/57')) {
        // GitHub returns 304 when a comment is edited in place!
        return new Response(null, { status: 304, headers: { ETag: '"issue-57-v1"' } });
      }
      if (url.includes('/issues/57/timeline')) {
        return new Response(null, { status: 304, headers: { ETag: '"tl-57-v1"' } });
      }
      if (url.includes('/issues/57/comments')) {
        return new Response(
          JSON.stringify([
            {
              id: 501,
              user: { id: 2, login: 'agent-bot', avatar_url: '', html_url: 'https://github.com/agent-bot' },
              body: 'Finished implementation and tests pass!',
              reactions: { total_count: 1, '+1': 1 },
              created_at: '2026-06-01T10:00:00Z',
              updated_at: '2026-06-01T10:05:00Z',
              html_url: 'https://github.com/acme/app/issues/57#issuecomment-501',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"comments-57-v2"' } }
        );
      }
      return new Response('[]', { status: 200 });
    });

    const res = await syncEngine.pollOpenIssue('acme/app#57');
    unsub();

    expect(res.changed).toBe(true);
    const updatedComment = await db.comments.get('acme/app#c-501');
    expect(updatedComment?.body).toBe('Finished implementation and tests pass!');
    expect(updatedComment?.reactions['+1']).toBe(1);
    expect(remoteUpdates.length).toBe(1);
    expect(remoteUpdates[0].commentIds).toContain('acme/app#c-501');
  });

  it('prunes deleted comments even when pollRepoHead already updated commentsCount', async () => {
    await seedRealRepo();
    // Simulate pollRepoHead already updating commentsCount to 0 while db.comments still has 1 synced row
    await db.issues.put(makeIssue({ id: 'acme/app#57', number: 57, commentsCount: 0 }));
    await db.comments.put({
      id: 'acme/app#c-777',
      githubId: 777,
      repoFullName: 'acme/app',
      issueKey: 'acme/app#57',
      issueNumber: 57,
      user: { id: 2, login: 'agent-bot', avatar_url: '', html_url: 'https://github.com/agent-bot' },
      body: 'Deleted remotely',
      reactions: emptyReactions(),
      created_at: '2026-06-01T10:00:00Z',
      updated_at: '2026-06-01T10:00:00Z',
      html_url: 'https://github.com/acme/app/issues/57#issuecomment-777',
      syncStatus: 'synced',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/issues/57')) {
        return new Response(JSON.stringify(makeRawIssue(57, '2026-06-01T10:05:00Z', { comments: 0 })), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"issue-57-v2"' },
        });
      }
      if (url.includes('/issues/57/timeline')) {
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/issues/57/comments')) {
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('[]', { status: 200 });
    });

    await syncEngine.pollOpenIssue('acme/app#57');
    expect(await db.comments.get('acme/app#c-777')).toBeUndefined();
  });

  it('syncs remote issue reaction updates instead of dropping them in issuesSemanticallyEqual', async () => {
    await seedRealRepo();
    await db.issues.put(makeIssue({ id: 'acme/app#1', number: 1 }));

    const res = await applyRemoteIssuesTransactional({
      repoFullName: 'acme/app',
      rawIssues: [
        makeRawIssue(1, '2026-06-01T10:00:00Z', {
          title: 'Base issue',
          body: 'Initial body',
          labels: [{ name: 'bug', color: 'e5484d' }],
          reactions: { total_count: 2, '+1': 1, rocket: 1 },
        }),
      ],
      actorId: 101,
      startedAt: Date.now(),
    });

    expect(res.changedCount).toBe(1);
    const updated = await db.issues.get('acme/app#1');
    expect(updated?.reactions.total_count).toBe(2);
    expect(updated?.reactions.rocket).toBe(1);
  });

  it('recomputes parent subIssuesSummary on remote child state change and avoids Math.max pinning on reopen', async () => {
    await seedRealRepo();
    await db.issues.put(
      makeIssue({
        id: 'acme/app#10',
        number: 10,
        subIssuesSummary: { total: 2, completed: 2, percentCompleted: 100 },
      })
    );
    await db.issues.put(
      makeIssue({
        id: 'acme/app#11',
        number: 11,
        state: 'closed',
        parentIssueKey: 'acme/app#10',
        parentIssueNumber: 10,
      })
    );
    await db.issues.put(
      makeIssue({
        id: 'acme/app#12',
        number: 12,
        state: 'closed',
        parentIssueKey: 'acme/app#10',
        parentIssueNumber: 10,
      })
    );

    // Remote agent reopens child #12 without returning parent #10
    await applyRemoteIssuesTransactional({
      repoFullName: 'acme/app',
      rawIssues: [
        makeRawIssue(12, '2026-06-01T12:00:00Z', {
          state: 'open',
          parent_issue_url: 'https://api.github.com/repos/acme/app/issues/10',
        }),
      ],
      actorId: 101,
      startedAt: Date.now(),
    });

    const parent = (await db.issues.get('acme/app#10'))!;
    expect(parent.subIssuesSummary).toEqual({ total: 2, completed: 1, percentCompleted: 50 });

    const children = await db.issues.where('parentIssueKey').equals('acme/app#10').toArray();
    const counts = getEffectiveSubIssueCounts(parent, new Map([['acme/app#10', children]]));
    expect(counts).toEqual({ total: 2, completed: 1 });
  });

  it('does not let terminally failed (error) mutations permanently block remote issue updates', async () => {
    const server = makeIssue({ title: 'Remote updated title' });
    const failedMut: MutationRecord = {
      id: 'mut-err-1',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'issue',
      entityKey: 'acme/app#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Failed local edit' },
      description: 'Failed edit',
      status: 'error',
      retries: 4,
      createdAt: '2026-06-01T09:00:00Z',
    };

    const rebased = overlayPendingMutations(server, [failedMut]);
    expect(rebased.title).toBe('Remote updated title');
    expect(rebased.syncStatus).toBe('synced');
  });

  it('reconciles projectMeta and updates already-cached issues during syncProjectItems', async () => {
    await seedRealRepo();
    await db.projects.put({
      id: 'PVT_1',
      number: 1,
      title: 'Old Project Title',
      shortDescription: 'Old desc',
      readme: 'Old readme',
      closed: false,
      url: 'https://github.com/orgs/acme/projects/1',
      ownerLogin: 'acme',
      ownerType: 'Organization',
      ownerId: 'O_1',
      fields: [],
      totalItemsCount: 1,
      updatedAt: '2026-06-01T08:00:00Z',
      syncStatus: 'synced',
    });
    await db.issues.put(
      makeIssue({
        id: 'other/repo#9',
        repoFullName: 'other/repo',
        number: 9,
        title: 'Stale cross-repo title',
        updated_at: '2026-06-01T08:00:00Z',
        serverUpdatedAt: '2026-06-01T08:00:00Z',
      })
    );

    let capturedQuery = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      try {
        capturedQuery = JSON.parse(String(init?.body ?? '{}')).query ?? '';
      } catch {
        capturedQuery = '';
      }
      return new Response(
        JSON.stringify({
          data: {
            node: {
              id: 'PVT_1',
              number: 1,
              title: 'Renamed Project Title',
              shortDescription: 'New desc',
              readme: 'Updated README',
              closed: false,
              url: 'https://github.com/orgs/acme/projects/1',
              updatedAt: '2026-06-01T12:00:00Z',
              owner: { __typename: 'Organization', id: 'O_1', login: 'acme', avatarUrl: '' },
              fields: { nodes: [] },
              items: {
                totalCount: 1,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'PVTI_9',
                    updatedAt: '2026-06-01T12:00:00Z',
                    fieldValues: { nodes: [] },
                    content: {
                      __typename: 'Issue',
                      id: 'I_9',
                      databaseId: 9009,
                      number: 9,
                      title: 'Fresh cross-repo title',
                      body: 'Updated body',
                      state: 'CLOSED',
                      stateReason: 'COMPLETED',
                      locked: false,
                      url: 'https://github.com/other/repo/issues/9',
                      createdAt: '2026-06-01T00:00:00Z',
                      updatedAt: '2026-06-01T12:00:00Z',
                      closedAt: '2026-06-01T12:00:00Z',
                      repository: { nameWithOwner: 'other/repo' },
                      author: { login: 'agent', avatarUrl: '', url: '' },
                      assignees: { nodes: [] },
                      labels: { nodes: [] },
                      milestone: null,
                      comments: { totalCount: 3 },
                    },
                  },
                ],
              },
            },
            rateLimit: { limit: 5000, remaining: 4999, resetAt: new Date(Date.now() + 3600_000).toISOString(), cost: 1 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    });

    await syncEngine.syncProjectItems('PVT_1');

    // Ensure GraphQL query never has conflicting `items { totalCount }` and `items(first: 100, ...)`
    expect(capturedQuery).not.toMatch(/\bitems\s*\{/);
    expect(capturedQuery).toMatch(/\bitems\s*\(\s*first:\s*100/);

    const proj = await db.projects.get('PVT_1');
    expect(proj?.title).toBe('Renamed Project Title');
    expect(proj?.readme).toBe('Updated README');

    const issue = await db.issues.get('other/repo#9');
    expect(issue?.title).toBe('Fresh cross-repo title');
    expect(issue?.state).toBe('closed');
    expect(issue?.commentsCount).toBe(3);
  });

  it('preserves watchIssue called BEFORE startBackgroundSync (deep-link child-before-parent effect order)', async () => {
    await seedRealRepo();
    await db.issues.put(makeIssue({ id: 'acme/app#57', number: 57 }));

    // Simulate child IssueDetailView calling watchIssue BEFORE parent App calls startBackgroundSync()
    const unwatch = syncEngine.watchIssue('acme/app#57');
    const stopBg = syncEngine.startBackgroundSync();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const merged = (syncEngine as any).coordinator.getMergedInterests();
    expect(merged.openIssueIds).toContain('acme/app#57');
    expect(merged.hotRepos).toContain('acme/app');

    unwatch();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const afterUnwatch = (syncEngine as any).coordinator.getMergedInterests();
    expect(afterUnwatch.openIssueIds).not.toContain('acme/app#57');

    stopBg();
  });

  it('surfaces real GraphQL FORBIDDEN message + org installations helpUrl on createProjectV2 failure', async () => {
    await seedRealRepo();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          data: { createProjectV2: null },
          errors: [
            {
              type: 'FORBIDDEN',
              path: ['createProjectV2'],
              message: 'Resource not accessible by integration',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const created = await syncEngine.createProjectLocal({
      title: 'Blocked Project',
      ownerLogin: 'madetrail',
      ownerType: 'Organization',
      ownerId: 'O_madetrail',
    });

    await syncEngine.flushMutations();

    const mut = (await db.mutations.toArray()).find((m) => m.entityKey === created.id);
    expect(mut?.status).toBe('error');
    expect(mut?.errorCode).toBe('FORBIDDEN');
    expect(mut?.lastError).toContain('Resource not accessible by integration');
    expect(mut?.lastError).toContain('madetrail');
    expect(mut?.helpUrl).toBe('https://github.com/organizations/madetrail/settings/installations');

    const proj = await db.projects.get(created.id);
    expect(proj?.syncStatus).toBe('error');

    // Discarding a failed create_project cleans up the temp project
    await syncEngine.discardMutation(mut!.id);
    expect(await db.projects.get(created.id)).toBeUndefined();
  });

  it('does not prune freshly-acked project items when an eventually-consistent GraphQL scan omits them', async () => {
    await seedRealRepo();
    const nowIso = new Date().toISOString();

    await db.projects.put({
      id: 'PVT_1',
      number: 1,
      ownerLogin: 'acme',
      ownerType: 'Organization',
      ownerId: 'O_acme',
      title: 'Release Board',
      shortDescription: '',
      readme: '',
      closed: false,
      url: 'https://github.com/orgs/acme/projects/1',
      fields: [],
      totalItemsCount: 2,
      updatedAt: nowIso,
      syncStatus: 'synced',
    });

    // Item just added via addProjectV2ItemById (acked 200ms ago) + an older item genuinely removed remotely
    await db.projectItems.bulkPut([
      {
        id: 'PVTI_just_added',
        projectId: 'PVT_1',
        issueKey: 'acme/app#153',
        repoFullName: 'acme/app',
        issueNumber: 153,
        statusValue: 'Todo',
        statusOptionId: 'opt-todo',
        fieldValues: { Status: 'Todo' },
        updatedAt: nowIso,
        ackedAt: Date.now() - 200,
        syncStatus: 'synced',
      },
      {
        id: 'PVTI_old_removed',
        projectId: 'PVT_1',
        issueKey: 'acme/app#99',
        repoFullName: 'acme/app',
        issueNumber: 99,
        statusValue: 'Todo',
        statusOptionId: 'opt-todo',
        fieldValues: { Status: 'Todo' },
        updatedAt: '2026-01-01T00:00:00Z',
        ackedAt: Date.now() - 60_000,
        syncStatus: 'synced',
      },
    ]);

    // Simulate a GraphQL scan that does not yet return PVTI_just_added (replica lag) and omits PVTI_old_removed
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          data: {
            node: {
              id: 'PVT_1',
              title: 'Release Board',
              shortDescription: '',
              readme: '',
              closed: false,
              updatedAt: nowIso,
              fields: { nodes: [] },
              items: {
                totalCount: 0,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
            rateLimit: { limit: 5000, remaining: 4999, resetAt: new Date(Date.now() + 3600_000).toISOString(), cost: 1 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await syncEngine.syncProjectItems('PVT_1');

    // Freshly-acked item must remain in the list (no vanish-and-reappear flicker)
    expect(await db.projectItems.get('PVTI_just_added')).toBeDefined();
    // Genuinely removed older item is still pruned cleanly
    expect(await db.projectItems.get('PVTI_old_removed')).toBeUndefined();
  });
});
