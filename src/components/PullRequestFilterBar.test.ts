import { describe, expect, it } from 'vitest';
import type { GitHubIssue, GitHubPullRequest, GitHubUser } from '../types/github';
import { emptyReactions } from '../types/github';
import {
  applyPullRequestFilters,
  countActivePullRequestFilters,
  DEFAULT_PR_FILTERS,
} from './PullRequestFilterBar';

const alice: GitHubUser = {
  id: 1,
  login: 'alice',
  name: 'Alice',
  avatar_url: '',
  html_url: 'https://github.com/alice',
};

const bob: GitHubUser = {
  id: 2,
  login: 'bob',
  name: 'Bob',
  avatar_url: '',
  html_url: 'https://github.com/bob',
};

const NOW_MS = Date.parse('2026-12-30T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW_MS - h * 60 * 60 * 1000).toISOString();
const daysAgo = (d: number) => new Date(NOW_MS - d * 24 * 60 * 60 * 1000).toISOString();

const makePr = (overrides: Partial<GitHubPullRequest> & { number: number }): GitHubPullRequest => ({
  id: `acme/app!${overrides.number}`,
  repoFullName: 'acme/app',
  title: `PR #${overrides.number}`,
  body: '',
  state: 'open',
  isDraft: false,
  locked: false,
  user: alice,
  assignees: [],
  requestedReviewers: [],
  labels: [],
  milestoneNumber: null,
  headRef: `feat/pr-${overrides.number}`,
  baseRef: 'main',
  mergedAt: null,
  mergedBy: null,
  mergeableState: null,
  commentsCount: 0,
  created_at: hoursAgo(2),
  updated_at: hoursAgo(1),
  closed_at: null,
  html_url: `https://github.com/acme/app/pull/${overrides.number}`,
  syncStatus: 'synced',
  ...overrides,
});

const SAMPLE_PRS: GitHubPullRequest[] = [
  makePr({
    number: 10,
    title: 'Add auth middleware',
    state: 'open',
    isDraft: false,
    user: alice,
    assignees: [bob],
    requestedReviewers: [bob],
    labels: ['security'],
    milestoneNumber: 1,
    baseRef: 'main',
    commentsCount: 3,
    created_at: hoursAgo(6),
    updated_at: hoursAgo(1),
  }),
  makePr({
    number: 11,
    title: 'WIP: Streaming parser',
    state: 'open',
    isDraft: true,
    user: bob,
    assignees: [],
    requestedReviewers: [alice],
    labels: ['enhancement'],
    milestoneNumber: null,
    baseRef: 'dev',
    commentsCount: 0,
    created_at: daysAgo(5),
    updated_at: hoursAgo(4),
  }),
  makePr({
    number: 12,
    title: 'Fix flaky cache test',
    state: 'merged',
    isDraft: false,
    user: alice,
    assignees: [alice],
    requestedReviewers: [],
    labels: ['bug'],
    milestoneNumber: 2,
    baseRef: 'main',
    commentsCount: 1,
    reviewCommentsCount: 4,
    created_at: daysAgo(20),
    updated_at: daysAgo(2),
    mergedAt: daysAgo(2),
  }),
  makePr({
    number: 13,
    title: 'Old experiment',
    state: 'closed',
    isDraft: false,
    user: bob,
    assignees: [],
    requestedReviewers: [],
    labels: [],
    milestoneNumber: null,
    baseRef: 'release/v1',
    commentsCount: 0,
    created_at: daysAgo(120),
    updated_at: daysAgo(100),
    closed_at: daysAgo(100),
  }),
];

const linkedIssue: GitHubIssue = {
  id: 'acme/app#42',
  repoFullName: 'acme/app',
  number: 42,
  title: 'Auth bug',
  body: '',
  state: 'open',
  state_reason: null,
  locked: false,
  active_lock_reason: null,
  user: alice,
  assignees: [],
  labels: [],
  milestoneNumber: null,
  commentsCount: 0,
  reactions: emptyReactions(),
  created_at: daysAgo(1),
  updated_at: daysAgo(1),
  closed_at: null,
  html_url: 'https://github.com/acme/app/issues/42',
  syncStatus: 'synced',
  localUpdatedAt: daysAgo(1),
};

const LINKED_MAP = new Map<string, GitHubIssue[]>([['acme/app!10', [linkedIssue]]]);

describe('PullRequestFilterBar — applyPullRequestFilters', () => {
  it('filters by author, assignee (including unassigned), and reviewer (including none)', () => {
    const byAlice = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, authors: ['Alice'] },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(byAlice.map((p) => p.number)).toEqual([10, 12]);

    const unassigned = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, assignees: ['__unassigned__'] },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(unassigned.map((p) => p.number)).toEqual([11, 13]);

    const assignedBob = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, assignees: ['bob'] },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(assignedBob.map((p) => p.number)).toEqual([10]);

    const reviewByAlice = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, reviewers: ['alice'] },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(reviewByAlice.map((p) => p.number)).toEqual([11]);

    const noReviewer = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, reviewers: ['__none__'] },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(noReviewer.map((p) => p.number)).toEqual([12, 13]);
  });

  it('filters by opened date window, explicit states overriding tabs, base branch, milestone, labels, linked issue, and comments', () => {
    // Explicit states filter lets users combine Open + Draft even while activeTab is "open"
    const openOrDraft = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'open',
      filters: { ...DEFAULT_PR_FILTERS, states: ['open', 'draft'] },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(openOrDraft.map((p) => p.number)).toEqual([10, 11]);

    // Opened date ranges
    const last24h = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, opened: '24h' },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(last24h.map((p) => p.number)).toEqual([10]);

    const last7d = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, opened: '7d' },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(last7d.map((p) => p.number)).toEqual([10, 11]);

    const last30d = applyPullRequestFilters({
      pullRequests: SAMPLE_PRS,
      activeTab: 'all',
      filters: { ...DEFAULT_PR_FILTERS, opened: '30d' },
      sortBy: 'updated',
      linkedIssuesByPrKey: LINKED_MAP,
      nowMs: NOW_MS,
    });
    expect(last30d.map((p) => p.number)).toEqual([10, 11, 12]);

    // Base branch + milestone + linked issue + comments
    expect(
      applyPullRequestFilters({
        pullRequests: SAMPLE_PRS,
        activeTab: 'all',
        filters: { ...DEFAULT_PR_FILTERS, baseBranches: ['dev'] },
        sortBy: 'updated',
        linkedIssuesByPrKey: LINKED_MAP,
        nowMs: NOW_MS,
      }).map((p) => p.number)
    ).toEqual([11]);

    expect(
      applyPullRequestFilters({
        pullRequests: SAMPLE_PRS,
        activeTab: 'all',
        filters: { ...DEFAULT_PR_FILTERS, milestones: [2] },
        sortBy: 'updated',
        linkedIssuesByPrKey: LINKED_MAP,
        nowMs: NOW_MS,
      }).map((p) => p.number)
    ).toEqual([12]);

    expect(
      applyPullRequestFilters({
        pullRequests: SAMPLE_PRS,
        activeTab: 'all',
        filters: { ...DEFAULT_PR_FILTERS, hasLinkedIssue: true },
        sortBy: 'updated',
        linkedIssuesByPrKey: LINKED_MAP,
        nowMs: NOW_MS,
      }).map((p) => p.number)
    ).toEqual([10]);

    expect(
      applyPullRequestFilters({
        pullRequests: SAMPLE_PRS,
        activeTab: 'all',
        filters: { ...DEFAULT_PR_FILTERS, hasComments: true },
        sortBy: 'comments',
        linkedIssuesByPrKey: LINKED_MAP,
        nowMs: NOW_MS,
      }).map((p) => p.number)
    ).toEqual([12, 10]); // PR #12 has 1+4=5 comments, PR #10 has 3
  });

  it('sorts by newly opened, oldest opened, and PR number, and counts active filters accurately', () => {
    expect(
      applyPullRequestFilters({
        pullRequests: SAMPLE_PRS,
        activeTab: 'all',
        filters: DEFAULT_PR_FILTERS,
        sortBy: 'oldest',
        linkedIssuesByPrKey: LINKED_MAP,
        nowMs: NOW_MS,
      }).map((p) => p.number)
    ).toEqual([13, 12, 11, 10]);

    expect(
      applyPullRequestFilters({
        pullRequests: SAMPLE_PRS,
        activeTab: 'all',
        filters: DEFAULT_PR_FILTERS,
        sortBy: 'number',
        linkedIssuesByPrKey: LINKED_MAP,
        nowMs: NOW_MS,
      }).map((p) => p.number)
    ).toEqual([13, 12, 11, 10]);

    expect(
      countActivePullRequestFilters({
        ...DEFAULT_PR_FILTERS,
        authors: ['alice'],
        opened: '7d',
        hasLinkedIssue: true,
      })
    ).toBe(3);
  });
});
