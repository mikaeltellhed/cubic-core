import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, updateSettings } from '../db/database';
import { emptyReactions } from '../types/github';
import { parseTaskStats, toggleTaskInMarkdown } from '../utils/markdown';
import {
  applyPriorityToLabels,
  applyWorkflowStatusToIssue,
  getIssuePriority,
  getIssueWorkflowStatus,
} from '../utils/priority';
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
    labels: ['priority:urgent', 'status:in-progress'],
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

describe('Workflow status & priority mapping to GitHub fields', () => {
  it('maps workflow statuses to GitHub state, state_reason, and status labels', () => {
    const inProg = applyWorkflowStatusToIssue(['bug'], 'in_progress');
    expect(inProg.state).toBe('open');
    expect(inProg.labels).toContain('status:in-progress');
    expect(getIssueWorkflowStatus(inProg)).toBe('in_progress');

    const done = applyWorkflowStatusToIssue(inProg.labels, 'done');
    expect(done.state).toBe('closed');
    expect(done.state_reason).toBe('completed');
    expect(done.labels).not.toContain('status:in-progress');
    expect(getIssueWorkflowStatus(done)).toBe('done');

    const canceled = applyWorkflowStatusToIssue(done.labels, 'canceled');
    expect(canceled.state).toBe('closed');
    expect(canceled.state_reason).toBe('not_planned');
    expect(getIssueWorkflowStatus(canceled)).toBe('canceled');
  });

  it('derives and swaps priority labels cleanly', () => {
    const labels = applyPriorityToLabels(['bug', 'priority:low'], 1);
    expect(labels).toEqual(['bug', 'priority:urgent']);
    expect(getIssuePriority(labels)).toBe(1);

    const cleared = applyPriorityToLabels(labels, 0);
    expect(cleared).toEqual(['bug']);
    expect(getIssuePriority(cleared)).toBe(0);
  });
});

describe('Local-first IndexedDB Sync Engine', () => {
  beforeEach(async () => {
    await db.transaction(
      'rw',
      [db.repos, db.issues, db.comments, db.timeline, db.labels, db.milestones, db.collaborators, db.mutations, db.settings],
      async () => {
        await db.repos.clear();
        await db.issues.clear();
        await db.comments.clear();
        await db.timeline.clear();
        await db.labels.clear();
        await db.milestones.clear();
        await db.collaborators.clear();
        await db.mutations.clear();
        await db.settings.clear();
      }
    );
    await seedTestFixture();
  });

  it('queues edits offline, coalesces rapid updates, and flushes cleanly when back online', async () => {
    await updateSettings({ offlineMode: true });

    const issueId = 'acme/app#142';
    await syncEngine.updateIssueLocal(issueId, { title: 'Updated title locally' });
    await syncEngine.updateIssueLocal(issueId, { priority: 2 });

    // Local IndexedDB reflects changes immediately
    const local = await db.issues.get(issueId);
    expect(local?.title).toBe('Updated title locally');
    expect(getIssuePriority(local?.labels ?? [])).toBe(2);
    expect(local?.syncStatus).toBe('pending');

    // Rapid updates were coalesced into a single pending outbox mutation
    const pending = await db.mutations.where('entityKey').equals(issueId).toArray();
    expect(pending).toHaveLength(1);
    expect(pending[0].payload.title).toBe('Updated title locally');
    expect(pending[0].payload.labels).toContain('priority:high');

    // Going back online flushes the outbox
    await updateSettings({ offlineMode: false });
    await syncEngine.flushMutations();

    const remaining = await db.mutations.count();
    expect(remaining).toBe(0);
    const synced = await db.issues.get(issueId);
    expect(synced?.syncStatus).toBe('synced');
  });

  it('creates an optimistic issue offline and remaps temp ID to canonical #number on sync', async () => {
    await updateSettings({ offlineMode: true });

    const created = await syncEngine.createIssueLocal({
      repoFullName: 'acme/app',
      title: 'Offline optimistic issue',
      body: '- [ ] Sync me later',
      priority: 1,
      status: 'in_progress',
    });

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
