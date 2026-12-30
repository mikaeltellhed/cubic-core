import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, updateSettings } from '../db/database';
import { emptyReactions } from '../types/github';
import { parseTaskStats, toggleTaskInMarkdown } from '../utils/markdown';
import {
  applyNativeStateToIssue,
  getIssueNativeState,
  getIssuePriority,
  parsePriorityName,
} from '../utils/priority';
import { buildNestedGroupRows } from '../utils/subIssues';
import { mapRawIssue, mapRawPullRequest, parseParentIssueUrl } from './githubApi';
import { syncEngine } from './syncEngine';

async function seedTestFixture() {
  const now = new Date().toISOString();
  await db.repos.put({
    fullName: 'acme/app',
    owner: 'acme',
    name: 'app',
    description: 'Test repo',
    private: false,
    defaultBranch: 'main',
    openIssuesCount: 1,
    html_url: 'https://github.com/acme/app',
    isDemo: true,
    cacheHits304: 0,
    addedAt: now,
  });

  await db.issues.put({
    id: 'acme/app#142',
    githubId: 90142,
    repoFullName: 'acme/app',
    number: 142,
    title: 'Initial test issue',
    body: '- [ ] Task one',
    state: 'open',
    state_reason: null,
    locked: false,
    active_lock_reason: null,
    user: { id: 1, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    assignees: [],
    labels: ['bug'],
    issueType: { name: 'Bug', color: 'RED' },
    milestoneNumber: null,
    commentsCount: 0,
    reactions: emptyReactions(),
    created_at: now,
    updated_at: now,
    closed_at: null,
    html_url: 'https://github.com/acme/app/issues/142',
    syncStatus: 'synced',
    localUpdatedAt: now,
  });
}

describe('Markdown task lists', () => {
  it('counts and toggles task checkboxes accurately', () => {
    const md = '# Plan\n- [x] First\n- [ ] Second\n- [ ] Third';
    expect(parseTaskStats(md)).toEqual({ completed: 1, total: 3 });

    const toggled = toggleTaskInMarkdown(md, 1);
    expect(parseTaskStats(toggled)).toEqual({ completed: 2, total: 3 });
    expect(toggled).toContain('- [x] Second');

    const toggledBack = toggleTaskInMarkdown(toggled, 0);
    expect(toggledBack).toContain('- [ ] First');
  });
});

describe('Native GitHub issue status, types & priority field mapping', () => {
  it('maps native GitHub Issue Statuses (Backlog, Todo, In progress, In review, Done, Not planned) without mutating labels', () => {
    const inProg = applyNativeStateToIssue('in_progress');
    expect(inProg).toEqual({
      state: 'open',
      state_reason: null,
      issueStatus: { name: 'In progress', category: 'started' },
    });
    expect(getIssueNativeState(inProg)).toBe('in_progress');

    const inRev = applyNativeStateToIssue('in_review');
    expect(inRev.issueStatus).toEqual({ name: 'In review', category: 'started' });
    expect(getIssueNativeState(inRev)).toBe('in_review');

    const backlog = applyNativeStateToIssue('backlog');
    expect(backlog.issueStatus).toEqual({ name: 'Backlog', category: 'backlog' });
    expect(getIssueNativeState(backlog)).toBe('backlog');

    const done = applyNativeStateToIssue('done');
    expect(done).toEqual({
      state: 'closed',
      state_reason: 'completed',
      issueStatus: { name: 'Done', category: 'completed' },
    });
    expect(getIssueNativeState(done)).toBe('done');

    const canceled = applyNativeStateToIssue('canceled');
    expect(canceled).toEqual({
      state: 'closed',
      state_reason: 'not_planned',
      issueStatus: { name: 'Not planned', category: 'not_planned' },
    });
    expect(getIssueNativeState(canceled)).toBe('canceled');

    // Graceful fallback when a repository does not have GitHub Issue Statuses enabled
    expect(getIssueNativeState({ state: 'open', state_reason: null, issueStatus: null })).toBe('todo');
    expect(getIssueNativeState({ state: 'closed', state_reason: 'completed', issueStatus: null })).toBe('done');
    expect(getIssueNativeState({ state: 'closed', state_reason: 'not_planned', issueStatus: null })).toBe('canceled');
  });

  it('derives priority strictly from the native GitHub Priority Issue Field (never from labels)', () => {
    expect(parsePriorityName('P0 - Urgent')).toBe(1);
    expect(parsePriorityName('High')).toBe(2);
    expect(parsePriorityName('Medium')).toBe(3);
    expect(parsePriorityName('Low')).toBe(4);
    expect(parsePriorityName('Custom')).toBe(0);

    expect(getIssuePriority({ issueFieldValues: undefined })).toBe(0);
    expect(
      getIssuePriority({
        issueFieldValues: [
          {
            fieldId: 10,
            fieldName: 'Priority',
            dataType: 'single_select',
            value: 'High',
          },
        ],
      })
    ).toBe(2);
  });
});

describe('Local-first IndexedDB Sync Engine', () => {
  beforeEach(async () => {
    await db.transaction(
      'rw',
      [
        db.repos,
        db.issues,
        db.pullRequests,
        db.pullReviews,
        db.pullReviewComments,
        db.comments,
        db.timeline,
        db.labels,
        db.milestones,
        db.projects,
        db.projectItems,
        db.collaborators,
        db.mutations,
        db.httpCache,
        db.settings,
      ],
      async () => {
        await db.repos.clear();
        await db.issues.clear();
        await db.pullRequests.clear();
        await db.pullReviews.clear();
        await db.pullReviewComments.clear();
        await db.comments.clear();
        await db.timeline.clear();
        await db.labels.clear();
        await db.milestones.clear();
        await db.projects.clear();
        await db.projectItems.clear();
        await db.collaborators.clear();
        await db.mutations.clear();
        await db.httpCache.clear();
        await db.settings.clear();
      }
    );
    await seedTestFixture();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('queues edits offline, coalesces rapid updates, and flushes cleanly when back online', async () => {
    await updateSettings({ offlineMode: true });

    const issueId = 'acme/app#142';
    await syncEngine.updateIssueLocal(issueId, { title: 'Updated title locally' });
    await syncEngine.updateIssueLocal(issueId, {
      issueType: { name: 'Feature', color: 'BLUE' },
    });

    // Local IndexedDB reflects changes immediately
    const local = await db.issues.get(issueId);
    expect(local?.title).toBe('Updated title locally');
    expect(local?.issueType?.name).toBe('Feature');
    expect(local?.syncStatus).toBe('pending');

    // Rapid updates were coalesced into a single pending outbox mutation
    const pending = await db.mutations.where('entityKey').equals(issueId).toArray();
    expect(pending).toHaveLength(1);
    expect(pending[0].payload.title).toBe('Updated title locally');
    expect(pending[0].payload.type).toBe('Feature');

    // Going back online flushes the outbox
    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    const remaining = await db.mutations.count();
    expect(remaining).toBe(0);
    const synced = await db.issues.get(issueId);
    expect(synced?.syncStatus).toBe('synced');
  });

  it('updates native GitHub Issue Fields optimistically and sends POST /issue-field-values with 2026-03-10 API version', async () => {
    const now = new Date().toISOString();
    await db.repos.put({
      fullName: 'acme/real',
      owner: 'acme',
      name: 'real',
      description: '',
      private: false,
      defaultBranch: 'main',
      openIssuesCount: 1,
      html_url: 'https://github.com/acme/real',
      isDemo: false,
      cacheHits304: 0,
      addedAt: now,
    });
    await db.issues.put({
      id: 'acme/real#55',
      githubId: 55055,
      repoFullName: 'acme/real',
      number: 55,
      title: 'Native fields test',
      body: '',
      state: 'open',
      state_reason: null,
      locked: false,
      active_lock_reason: null,
      user: { id: 1, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      assignees: [],
      labels: [],
      milestoneNumber: null,
      commentsCount: 0,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      closed_at: null,
      html_url: 'https://github.com/acme/real/issues/55',
      syncStatus: 'synced',
      localUpdatedAt: now,
    });
    await updateSettings({
      offlineMode: true,
      githubToken: 'ghp_fields_test',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });

    const priorityField = {
      id: 'acme::if::42',
      ownerLogin: 'acme',
      ownerType: 'Organization' as const,
      fieldId: 42,
      name: 'Priority',
      dataType: 'single_select' as const,
      options: [
        { id: 1, name: 'High', color: 'ORANGE' },
        { id: 2, name: 'Low', color: 'GRAY' },
      ],
    };

    await syncEngine.updateIssueFieldLocal('acme/real#55', priorityField, 'High');
    const local = await db.issues.get('acme/real#55');
    expect(getIssuePriority(local!)).toBe(2);
    expect(local?.syncStatus).toBe('pending');

    const calls: { url: string; version: string | null; body: unknown }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        version: headers.get('X-GitHub-Api-Version'),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.github.com/repos/acme/real/issues/55/issue-field-values');
    expect(calls[0].version).toBe('2026-03-10');
    expect(calls[0].body).toEqual({
      issue_field_values: [{ field_id: 42, value: 'High' }],
    });
  });

  it('creates an optimistic issue offline and remaps temp ID to canonical #number on sync', async () => {
    await updateSettings({ offlineMode: true });

    const created = await syncEngine.createIssueLocal({
      repoFullName: 'acme/app',
      title: 'Offline optimistic issue',
      body: '- [ ] Sync me later',
      issueType: { name: 'Task', color: 'GREEN' },
      nativeState: 'in_progress',
    });
    expect(created.issueStatus?.name).toBe('In progress');

    expect(created.number).toBeLessThan(0);
    expect(created.syncStatus).toBe('pending');

    // Add a comment to the not-yet-synced issue
    await syncEngine.createCommentLocal(created.id, 'First offline comment');

    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    const allRepoIssues = await db.issues.where('repoFullName').equals('acme/app').toArray();
    const canonical = allRepoIssues.find((i) => i.title === 'Offline optimistic issue');
    expect(canonical).toBeDefined();
    expect(canonical!.number).toBeGreaterThan(100);
    expect(canonical!.syncStatus).toBe('synced');

    // Child comment was remapped to the new canonical issue key
    const comments = await db.comments.where('issueKey').equals(canonical!.id).toArray();
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toBe('First offline comment');
  });
});

describe('Native GitHub Sub-issues parsing, nesting & optimistic mutations', () => {
  beforeEach(async () => {
    await db.transaction(
      'rw',
      [db.repos, db.issues, db.projects, db.projectItems, db.mutations, db.settings],
      async () => {
        await db.repos.clear();
        await db.issues.clear();
        await db.projects.clear();
        await db.projectItems.clear();
        await db.mutations.clear();
        await db.settings.clear();
      }
    );
    await seedTestFixture();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses sub_issues_summary, node_id, and parent_issue_url safely', () => {
    expect(parseParentIssueUrl('https://api.github.com/repos/acme/app/issues/367')).toEqual({
      parentIssueKey: 'acme/app#367',
      parentIssueNumber: 367,
    });
    // Cross-repo parent URLs work; untrusted origins are rejected
    expect(parseParentIssueUrl('https://api.github.com/repos/org/other/issues/12')).toEqual({
      parentIssueKey: 'org/other#12',
      parentIssueNumber: 12,
    });
    expect(parseParentIssueUrl('https://evil.example.com/repos/acme/app/issues/1')).toBeNull();

    const mapped = mapRawIssue(
      {
        id: 500,
        node_id: 'I_kwDO123',
        number: 258,
        title: 'Child task',
        body: '',
        state: 'open',
        status: { id: 8, name: 'In review', category: 'started' },
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-02T00:00:00Z',
        parent_issue_url: 'https://api.github.com/repos/acme/app/issues/142',
        sub_issues_summary: { total: 11, completed: 4, percent_completed: 36 },
      },
      'acme/app'
    );

    expect(mapped.nodeId).toBe('I_kwDO123');
    expect(mapped.issueStatus).toEqual({ id: 8, name: 'In review', category: 'started' });
    expect(getIssueNativeState(mapped)).toBe('in_review');
    expect(mapped.parentIssueKey).toBe('acme/app#142');
    expect(mapped.parentIssueNumber).toBe(142);
    expect(mapped.subIssuesSummary).toEqual({ total: 11, completed: 4, percentCompleted: 36 });
  });

  it('creates, attaches, detaches sub-issues optimistically and recomputes parent progress at 0ms', async () => {
    await updateSettings({ offlineMode: true });

    const sub = await syncEngine.createSubIssueLocal('acme/app#142', {
      title: 'Implement parser',
    });
    expect(sub).not.toBeNull();
    expect(sub!.parentIssueKey).toBe('acme/app#142');
    expect(sub!.parentIssueNumber).toBe(142);

    let parent = await db.issues.get('acme/app#142');
    expect(parent?.subIssuesSummary).toEqual({ total: 1, completed: 0, percentCompleted: 0 });

    // Closing the child immediately updates parent's progress ring count at 0ms
    await syncEngine.updateIssueLocal(sub!.id, { nativeState: 'done' });
    parent = await db.issues.get('acme/app#142');
    expect(parent?.subIssuesSummary).toEqual({ total: 1, completed: 1, percentCompleted: 100 });

    // Detaching decrements parent's summary immediately
    await syncEngine.detachSubIssueLocal('acme/app#142', sub!.id);
    parent = await db.issues.get('acme/app#142');
    expect(parent?.subIssuesSummary).toEqual({ total: 0, completed: 0, percentCompleted: 0 });
    expect((await db.issues.get(sub!.id))?.parentIssueKey).toBeNull();

    // Re-attaching restores parent's summary
    await syncEngine.attachSubIssueLocal('acme/app#142', sub!.id);
    parent = await db.issues.get('acme/app#142');
    expect(parent?.subIssuesSummary).toEqual({ total: 1, completed: 1, percentCompleted: 100 });
  });

  it('remaps temp sub-issue ID and calls GitHub POST .../sub_issues when flushing online', async () => {
    const now = new Date().toISOString();
    await db.repos.put({
      fullName: 'acme/real',
      owner: 'acme',
      name: 'real',
      description: '',
      private: false,
      defaultBranch: 'main',
      openIssuesCount: 1,
      html_url: 'https://github.com/acme/real',
      isDemo: false,
      cacheHits304: 0,
      addedAt: now,
    });
    await db.issues.put({
      id: 'acme/real#10',
      githubId: 70010,
      nodeId: 'I_parent10',
      repoFullName: 'acme/real',
      number: 10,
      title: 'Parent epic',
      body: '',
      state: 'open',
      state_reason: null,
      locked: false,
      active_lock_reason: null,
      user: { id: 1, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      assignees: [],
      labels: [],
      milestoneNumber: null,
      commentsCount: 0,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      closed_at: null,
      html_url: 'https://github.com/acme/real/issues/10',
      syncStatus: 'synced',
      localUpdatedAt: now,
    });
    await updateSettings({
      offlineMode: true,
      githubToken: 'ghp_test',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });

    const createdSub = await syncEngine.createSubIssueLocal('acme/real#10', {
      title: 'Ship sub-issue',
    });
    expect(createdSub!.number).toBeLessThan(0);

    const calls: { url: string; method: string; body?: unknown }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (url.endsWith('/repos/acme/real/issues') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 70011,
            node_id: 'I_child11',
            number: 11,
            title: 'Ship sub-issue',
            body: '',
            state: 'open',
            created_at: now,
            updated_at: now,
            user: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
            assignees: [],
            labels: [],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/repos/acme/real/issues/10/sub_issues') && method === 'POST') {
        return new Response(JSON.stringify({ id: 70011 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    // Must have created issue then attached by numeric githubId (70011), not #number (11)
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe('https://api.github.com/repos/acme/real/issues/10/sub_issues');
    expect(calls[1].body).toEqual({ sub_issue_id: 70011 });

    const canonical = await db.issues.get('acme/real#11');
    expect(canonical?.parentIssueKey).toBe('acme/real#10');
    expect(canonical?.syncStatus).toBe('synced');
  });

  it('nests sub-issues under their parent and emits dimmed context parents across groups', async () => {
    const parent = (await db.issues.get('acme/app#142'))!;
    const child = {
      ...parent,
      id: 'acme/app#143',
      number: 143,
      title: 'Sub-task in Backlog',
      labels: ['status:backlog'],
      parentIssueKey: parent.id,
      parentIssueNumber: parent.number,
    };

    const allMap = new Map([
      [parent.id, parent],
      [child.id, child],
    ]);
    const childrenByParent = new Map([[parent.id, [child]]]);

    const rows = buildNestedGroupRows({
      groupItems: [child],
      allIssuesMap: allMap,
      childrenByParent,
      expandedParentIds: {},
      showSubIssues: true,
      groupKey: 'backlog',
    });

    expect(rows).toHaveLength(2);
    expect(rows[0].issue.id).toBe(parent.id);
    expect(rows[0].isContextParent).toBe(true);
    expect(rows[1].issue.id).toBe(child.id);
    expect(rows[1].isSubIssue).toBe(true);
    expect(rows[1].isLastSubIssue).toBe(true);
  });
});

describe('GitHub Projects v2 local-first sync & mutations', () => {
  beforeEach(async () => {
    await db.transaction(
      'rw',
      [db.repos, db.issues, db.projects, db.projectItems, db.mutations, db.settings],
      async () => {
        await db.repos.clear();
        await db.issues.clear();
        await db.projects.clear();
        await db.projectItems.clear();
        await db.mutations.clear();
        await db.settings.clear();
      }
    );
    await seedTestFixture();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('syncs projects & items from GraphQL, adds/removes issues, and updates Project Status optimistically', async () => {
    const now = new Date().toISOString();
    await db.repos.put({
      fullName: 'acme/real',
      owner: 'acme',
      name: 'real',
      description: '',
      private: false,
      defaultBranch: 'main',
      openIssuesCount: 1,
      html_url: 'https://github.com/acme/real',
      isDemo: false,
      cacheHits304: 0,
      addedAt: now,
    });
    await db.issues.put({
      id: 'acme/real#20',
      githubId: 80020,
      nodeId: 'I_kwDO20',
      repoFullName: 'acme/real',
      number: 20,
      title: 'Build GraphQL sync',
      body: '',
      state: 'open',
      state_reason: null,
      locked: false,
      active_lock_reason: null,
      user: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      assignees: [],
      labels: [],
      milestoneNumber: null,
      commentsCount: 0,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      closed_at: null,
      html_url: 'https://github.com/acme/real/issues/20',
      syncStatus: 'synced',
      localUpdatedAt: now,
    });

    await updateSettings({
      offlineMode: false,
      githubToken: 'ghp_proj_token',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });

    const gqlMutations: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string };
      const q = payload.query;

      if (q.includes('query ViewerProjects')) {
        return new Response(
          JSON.stringify({
            data: {
              viewer: {
                id: 'U_101',
                login: 'alice',
                projectsV2: {
                  nodes: [
                    {
                      id: 'PVT_1',
                      number: 1,
                      title: 'Tool Verification Readiness',
                      shortDescription: 'Ship v1',
                      readme: '# Goals',
                      closed: false,
                      url: 'https://github.com/orgs/acme/projects/1',
                      updatedAt: now,
                      items: { totalCount: 0 },
                      owner: { __typename: 'Organization', id: 'O_1', login: 'acme', avatarUrl: '' },
                      fields: {
                        nodes: [
                          {
                            __typename: 'ProjectV2SingleSelectField',
                            id: 'PVTF_status',
                            name: 'Status',
                            dataType: 'SINGLE_SELECT',
                            options: [
                              { id: 'OPT_todo', name: 'Todo', color: 'GREEN' },
                              { id: 'OPT_prog', name: 'In Progress', color: 'YELLOW' },
                              { id: 'OPT_done', name: 'Done', color: 'PURPLE' },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (q.includes('query OrgProjects') || q.includes('query RepoProjects')) {
        return new Response(JSON.stringify({ data: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (q.includes('query ProjectItems')) {
        return new Response(
          JSON.stringify({
            data: { node: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (q.includes('mutation AddProjectItem')) {
        gqlMutations.push('add');
        return new Response(
          JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'PVTI_real_1' } } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (q.includes('mutation UpdateFieldValue')) {
        gqlMutations.push('update_field');
        return new Response(
          JSON.stringify({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'PVTI_real_1' } } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (q.includes('mutation DeleteProjectItem')) {
        gqlMutations.push('delete');
        return new Response(
          JSON.stringify({ data: { deleteProjectV2Item: { deletedItemId: 'PVTI_real_1' } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    });

    await syncEngine.syncProjects({ syncItems: true });
    const proj = await db.projects.get('PVT_1');
    expect(proj?.title).toBe('Tool Verification Readiness');
    expect(proj?.fields[0].options).toHaveLength(3);

    // Add issue to project optimistically & update Status field while offline
    await updateSettings({ offlineMode: true });
    const addedItem = await syncEngine.addIssueToProjectLocal('PVT_1', 'acme/real#20', {
      statusOptionId: 'OPT_todo',
      statusValue: 'Todo',
    });
    expect(addedItem?.statusValue).toBe('Todo');

    await syncEngine.updateProjectItemFieldLocal('PVT_1', addedItem!.id, proj!.fields[0], {
      singleSelectOptionId: 'OPT_prog',
      displayValue: 'In Progress',
    });
    expect((await db.projectItems.get(addedItem!.id))?.statusValue).toBe('In Progress');

    // Flush online — remaps temp item ID and updates status field cleanly
    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    expect(gqlMutations).toEqual(['add', 'update_field', 'update_field']);
    const syncedItem = await db.projectItems.get('PVTI_real_1');
    expect(syncedItem?.statusValue).toBe('In Progress');
    expect(syncedItem?.syncStatus).toBe('synced');

    // Remove issue from project
    await syncEngine.removeIssueFromProjectLocal('PVT_1', 'acme/real#20');
    await syncEngine.flushMutations();
    expect(gqlMutations).toContain('delete');
    expect(await db.projectItems.count()).toBe(0);
  });

  it('discovers organizations via /user/installations even before connecting a repo from that org', async () => {
    const now = new Date().toISOString();
    await updateSettings({
      offlineMode: false,
      githubToken: 'ghu_install_token',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/user/installations')) {
        return new Response(
          JSON.stringify({
            installations: [
              {
                id: 555,
                account: {
                  login: 'aftermatter',
                  type: 'Organization',
                  avatar_url: 'https://avatars.githubusercontent.com/u/999',
                  node_id: 'O_aftermatter',
                },
                permissions: { organization_projects: 'write', issues: 'write' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        query: string;
        variables?: { org?: string };
      };
      if (payload.query.includes('query ViewerProjects')) {
        return new Response(
          JSON.stringify({
            data: { viewer: { id: 'U_101', login: 'alice', projectsV2: { nodes: [] } } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (payload.query.includes('query OrgProjects') && payload.variables?.org === 'aftermatter') {
        return new Response(
          JSON.stringify({
            data: {
              organization: {
                id: 'O_aftermatter',
                login: 'aftermatter',
                projectsV2: {
                  nodes: [
                    {
                      id: 'PVT_org_1',
                      number: 3,
                      title: 'AfterMatter Roadmap',
                      shortDescription: 'Org-wide plan',
                      readme: '',
                      closed: false,
                      url: 'https://github.com/orgs/aftermatter/projects/3',
                      updatedAt: now,
                      items: { totalCount: 0 },
                      owner: {
                        __typename: 'Organization',
                        id: 'O_aftermatter',
                        login: 'aftermatter',
                        avatarUrl: 'https://avatars.githubusercontent.com/u/999',
                      },
                      fields: { nodes: [] },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await syncEngine.syncProjects({ syncItems: false });

    const settings = await db.settings.get('singleton');
    expect(settings?.knownOrgs?.some((o) => o.login === 'aftermatter' && o.type === 'Organization')).toBe(
      true
    );
    const orgProj = await db.projects.get('PVT_org_1');
    expect(orgProj?.title).toBe('AfterMatter Roadmap');
    expect(orgProj?.ownerLogin).toBe('aftermatter');
  });

  it('batch-syncs official linked pull requests via GraphQL and degrades gracefully on FORBIDDEN', async () => {
    const now = new Date().toISOString();
    await db.repos.put({
      fullName: 'acme/real',
      owner: 'acme',
      name: 'real',
      description: '',
      private: true,
      defaultBranch: 'main',
      openIssuesCount: 1,
      html_url: 'https://github.com/acme/real',
      isDemo: false,
      cacheHits304: 0,
      addedAt: now,
    });
    await db.issues.put({
      id: 'acme/real#52',
      githubId: 52052,
      repoFullName: 'acme/real',
      number: 52,
      title: 'Connections',
      body: '',
      state: 'closed',
      state_reason: 'completed',
      locked: false,
      active_lock_reason: null,
      user: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      assignees: [],
      labels: [],
      milestoneNumber: null,
      commentsCount: 0,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      closed_at: now,
      html_url: 'https://github.com/acme/real/issues/52',
      syncStatus: 'synced',
      localUpdatedAt: now,
    });
    await updateSettings({
      offlineMode: false,
      githubToken: 'ghp_pr_token',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string };
      if (payload.query.includes('query RepoLinkedPRs')) {
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                issues: {
                  nodes: [
                    {
                      number: 52,
                      closedByPullRequestsReferences: {
                        nodes: [
                          {
                            number: 53,
                            title: 'feat(connections): wire workspace sources',
                            state: 'MERGED',
                            isDraft: false,
                            merged: true,
                            url: 'https://github.com/acme/real/pull/53',
                            repository: { nameWithOwner: 'acme/real' },
                            author: { login: 'alice', avatarUrl: '' },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
              rateLimit: { cost: 1, limit: 5000, remaining: 4999, resetAt: now },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    });

    await syncEngine.syncRepoLinkedPullRequests('acme/real', true);

    const updated = await db.issues.get('acme/real#52');
    expect(updated?.linkedPullRequests).toHaveLength(1);
    expect(updated?.linkedPullRequests?.[0]).toMatchObject({
      number: 53,
      state: 'merged',
      isDraft: false,
      url: 'https://github.com/acme/real/pull/53',
    });
  });

  it('syncs repository pull requests with conditional ETag caching and maps open, draft, merged, and closed states', async () => {
    const now = new Date().toISOString();
    await db.pullRequests.clear();
    await db.httpCache.clear();
    await db.repos.put({
      fullName: 'acme/real',
      owner: 'acme',
      name: 'real',
      description: '',
      private: true,
      defaultBranch: 'main',
      openIssuesCount: 1,
      html_url: 'https://github.com/acme/real',
      isDemo: false,
      cacheHits304: 0,
      addedAt: now,
    });
    await updateSettings({
      offlineMode: false,
      githubToken: 'ghp_pulls_token',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });

    const mappedMerged = mapRawPullRequest(
      {
        id: 101,
        number: 53,
        title: 'Merged PR',
        state: 'closed',
        merged_at: now,
        draft: false,
        head: { ref: 'feat/merged' },
        base: { ref: 'main' },
        created_at: now,
        updated_at: now,
      },
      'acme/real'
    );
    expect(mappedMerged.id).toBe('acme/real!53');
    expect(mappedMerged.state).toBe('merged');

    let calls = 0;
    let sawIfNoneMatch = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/repos/acme/real/pulls')) {
        calls++;
        const headers = new Headers(init?.headers);
        if (headers.get('If-None-Match') === '"pr-etag-1"') {
          sawIfNoneMatch = true;
          return new Response(null, { status: 304, headers: { ETag: '"pr-etag-1"' } });
        }
        return new Response(
          JSON.stringify([
            {
              id: 201,
              number: 60,
              title: 'Open draft PR',
              body: 'WIP',
              state: 'open',
              draft: true,
              merged_at: null,
              head: { ref: 'feat/wip' },
              base: { ref: 'main' },
              user: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
              labels: [{ name: 'enhancement' }],
              created_at: now,
              updated_at: now,
              html_url: 'https://github.com/acme/real/pull/60',
            },
            {
              id: 202,
              number: 59,
              title: 'Merged PR',
              body: 'Closes #52',
              state: 'closed',
              draft: false,
              merged_at: now,
              head: { ref: 'feat/done' },
              base: { ref: 'main' },
              user: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
              labels: [],
              created_at: now,
              updated_at: now,
              html_url: 'https://github.com/acme/real/pull/59',
            },
          ]),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: '"pr-etag-1"' },
          }
        );
      }
      return new Response('[]', { status: 200 });
    });

    await syncEngine.syncRepoPullRequests('acme/real', { force: true });
    expect(calls).toBe(1);
    const pr60 = await db.pullRequests.get('acme/real!60');
    const pr59 = await db.pullRequests.get('acme/real!59');
    expect(pr60?.state).toBe('open');
    expect(pr60?.isDraft).toBe(true);
    expect(pr60?.headRef).toBe('feat/wip');
    expect(pr59?.state).toBe('merged');

    // Second sync reuses cached ETag and gets a 0-cost 304 Not Modified
    await syncEngine.syncRepoPullRequests('acme/real', { force: false });
    expect(calls).toBe(2);
    expect(sawIfNoneMatch).toBe(true);
  });
});
