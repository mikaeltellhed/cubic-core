import { updateSettings } from '../db/database';
import type {
  GitHubAccountOwner,
  GitHubComment,
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubTimelineEvent,
  GitHubUser,
  IssueState,
  IssueStateReason,
  LockReason,
  ReactionContent,
  ReactionSummary,
  RepoRecord,
} from '../types/github';
import { emptyReactions } from '../types/github';

const API_BASE = 'https://api.github.com';

export class GitHubApiError extends Error {
  status: number;
  documentationUrl?: string;

  constructor(message: string, status: number, documentationUrl?: string) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.documentationUrl = documentationUrl;
  }
}

interface RequestResult<T> {
  data: T | null;
  notModified: boolean;
  etag?: string;
  linkNext?: string | null;
}

function isTrustedGitHubApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === API_BASE;
  } catch {
    return false;
  }
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(',');
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match && isTrustedGitHubApiUrl(match[1])) return match[1];
  }
  return null;
}

async function ghRequest<T>(
  pathOrUrl: string,
  token: string,
  options: {
    method?: string;
    body?: unknown;
    etag?: string;
    accept?: string;
  } = {}
): Promise<RequestResult<T>> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API_BASE}${pathOrUrl}`;
  if (!isTrustedGitHubApiUrl(url)) {
    throw new GitHubApiError('Refusing to send GitHub credentials to an untrusted URL.', 400);
  }
  const headers: Record<string, string> = {
    Accept: options.accept ?? 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.etag) {
    headers['If-None-Match'] = options.etag;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  // Update rate limit metrics opportunistically
  const remaining = res.headers.get('x-ratelimit-remaining');
  const limit = res.headers.get('x-ratelimit-limit');
  const reset = res.headers.get('x-ratelimit-reset');
  if (remaining !== null && limit !== null) {
    void updateSettings({
      rateLimitRemaining: Number(remaining),
      rateLimitLimit: Number(limit),
      rateLimitReset: reset ? Number(reset) * 1000 : null,
    });
  }

  if (res.status === 304) {
    return { data: null, notModified: true, etag: options.etag };
  }

  if (res.status === 204) {
    return { data: null, notModified: false };
  }

  const etag = res.headers.get('etag') ?? undefined;
  const linkNext = parseNextLink(res.headers.get('link'));

  if (!res.ok) {
    let message = `GitHub API error (${res.status})`;
    let docUrl: string | undefined;
    try {
      const errBody = (await res.json()) as { message?: string; documentation_url?: string };
      if (errBody.message) message = errBody.message;
      docUrl = errBody.documentation_url;
    } catch {
      // ignore json parse failure
    }
    throw new GitHubApiError(message, res.status, docUrl);
  }

  const data = (await res.json()) as T;
  return { data, notModified: false, etag, linkNext };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapUser(raw: any): GitHubUser {
  if (!raw) {
    return {
      id: 0,
      login: 'ghost',
      avatar_url: '',
      html_url: 'https://github.com/ghost',
    };
  }
  return {
    id: raw.id ?? 0,
    login: raw.login ?? 'ghost',
    name: raw.name ?? undefined,
    avatar_url: raw.avatar_url ?? '',
    html_url: raw.html_url ?? `https://github.com/${raw.login ?? 'ghost'}`,
  };
}

function mapReactions(raw: any, existing?: ReactionSummary): ReactionSummary {
  const base = emptyReactions();
  if (!raw) return existing ?? base;
  return {
    '+1': raw['+1'] ?? 0,
    '-1': raw['-1'] ?? 0,
    laugh: raw.laugh ?? 0,
    confused: raw.confused ?? 0,
    heart: raw.heart ?? 0,
    hooray: raw.hooray ?? 0,
    rocket: raw.rocket ?? 0,
    eyes: raw.eyes ?? 0,
    total_count: raw.total_count ?? 0,
    viewerReactions: existing?.viewerReactions ?? [],
    viewerReactionIds: existing?.viewerReactionIds ?? {},
  };
}

export function parseParentIssueUrl(
  rawUrl: unknown
): { parentIssueKey: string; parentIssueNumber: number } | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== API_BASE) return null;
    const match = parsed.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)$/);
    if (!match) return null;
    const parentIssueNumber = Number(match[3]);
    if (!Number.isFinite(parentIssueNumber) || parentIssueNumber <= 0) return null;
    return {
      parentIssueKey: `${match[1]}/${match[2]}#${parentIssueNumber}`,
      parentIssueNumber,
    };
  } catch {
    return null;
  }
}

export function mapRawIssue(raw: any, repoFullName: string, existing?: GitHubIssue): GitHubIssue {
  const hasParentField = raw && typeof raw === 'object' && 'parent_issue_url' in raw;
  const parsedParent = hasParentField ? parseParentIssueUrl(raw.parent_issue_url) : null;
  const parentIssueKey = hasParentField
    ? (parsedParent?.parentIssueKey ?? null)
    : (existing?.parentIssueKey ?? null);
  const parentIssueNumber = hasParentField
    ? (parsedParent?.parentIssueNumber ?? null)
    : (existing?.parentIssueNumber ?? null);

  const rawSummary = raw?.sub_issues_summary;
  const subIssuesSummary =
    rawSummary && typeof rawSummary === 'object' && typeof rawSummary.total === 'number'
      ? {
          total: Number(rawSummary.total) || 0,
          completed: Number(rawSummary.completed) || 0,
          percentCompleted:
            typeof rawSummary.percent_completed === 'number'
              ? rawSummary.percent_completed
              : rawSummary.total > 0
                ? Math.round((Number(rawSummary.completed || 0) / Number(rawSummary.total)) * 100)
                : 0,
        }
      : existing?.subIssuesSummary;

  return {
    id: `${repoFullName}#${raw.number}`,
    githubId: raw.id,
    nodeId: typeof raw.node_id === 'string' ? raw.node_id : existing?.nodeId,
    repoFullName,
    number: raw.number,
    title: raw.title ?? '',
    body: raw.body ?? '',
    state: raw.state === 'closed' ? 'closed' : 'open',
    state_reason: (raw.state_reason as IssueStateReason) ?? null,
    locked: Boolean(raw.locked),
    active_lock_reason: (raw.active_lock_reason as LockReason | null) ?? null,
    user: mapUser(raw.user),
    assignees: Array.isArray(raw.assignees) ? raw.assignees.map(mapUser) : [],
    labels: Array.isArray(raw.labels)
      ? raw.labels.map((l: any) => (typeof l === 'string' ? l : l.name))
      : [],
    milestoneNumber: raw.milestone ? raw.milestone.number : null,
    parentIssueKey,
    parentIssueNumber,
    subIssuesSummary,
    subIssuesLoadedAt: existing?.subIssuesLoadedAt,
    commentsCount: raw.comments ?? 0,
    reactions: mapReactions(raw.reactions, existing?.reactions),
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    closed_at: raw.closed_at ?? null,
    html_url: raw.html_url ?? `https://github.com/${repoFullName}/issues/${raw.number}`,
    commentsLoadedAt: existing?.commentsLoadedAt,
    timelineLoadedAt: existing?.timelineLoadedAt,
    syncStatus: 'synced',
    localUpdatedAt: raw.updated_at,
  };
}

export function mapRawComment(raw: any, repoFullName: string, issueNumber: number): GitHubComment {
  return {
    id: `${repoFullName}#c-${raw.id}`,
    githubId: raw.id,
    repoFullName,
    issueKey: `${repoFullName}#${issueNumber}`,
    issueNumber,
    user: mapUser(raw.user),
    body: raw.body ?? '',
    reactions: mapReactions(raw.reactions),
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    html_url: raw.html_url ?? '',
    syncStatus: 'synced',
  };
}

export function mapRawLabel(raw: any, repoFullName: string): GitHubLabel {
  return {
    id: `${repoFullName}::${String(raw.name).toLowerCase()}`,
    repoFullName,
    githubId: raw.id,
    name: raw.name,
    color: String(raw.color ?? '6e7bf2').replace(/^#/, ''),
    description: raw.description ?? '',
    syncStatus: 'synced',
  };
}

export function mapRawMilestone(raw: any, repoFullName: string): GitHubMilestone {
  return {
    id: `${repoFullName}::m::${raw.number}`,
    repoFullName,
    number: raw.number,
    title: raw.title,
    description: raw.description ?? '',
    state: raw.state === 'closed' ? 'closed' : 'open',
    open_issues: raw.open_issues ?? 0,
    closed_issues: raw.closed_issues ?? 0,
    due_on: raw.due_on ?? null,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    html_url: raw.html_url ?? '',
    syncStatus: 'synced',
  };
}

export function mapRawTimelineEvent(
  raw: any,
  repoFullName: string,
  issueKey: string,
  index: number
): GitHubTimelineEvent | null {
  if (!raw || !raw.event || raw.event === 'commented' || raw.event === 'subscribed') {
    return null;
  }
  return {
    id: `${issueKey}#ev-${raw.id ?? `${raw.event}-${raw.created_at ?? index}-${index}`}`,
    repoFullName,
    issueKey,
    event: raw.event,
    actor: mapUser(raw.actor),
    created_at: raw.created_at ?? new Date().toISOString(),
    label: raw.label ? { name: raw.label.name, color: raw.label.color } : undefined,
    assignee: raw.assignee ? mapUser(raw.assignee) : undefined,
    milestone: raw.milestone ? { title: raw.milestone.title } : undefined,
    rename: raw.rename ? { from: raw.rename.from, to: raw.rename.to } : undefined,
    lock_reason: raw.lock_reason ?? null,
    state_reason: raw.state_reason ?? null,
    commit_id: raw.commit_id ?? undefined,
    source: raw.source?.issue
      ? {
          issue: {
            number: raw.source.issue.number,
            title: raw.source.issue.title,
            state: raw.source.issue.state,
            isPullRequest: Boolean(raw.source.issue.pull_request),
            html_url: raw.source.issue.html_url,
          },
        }
      : undefined,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const githubApi = {
  async getViewer(token: string): Promise<GitHubUser> {
    const { data } = await ghRequest<Record<string, unknown>>('/user', token);
    return mapUser(data);
  },

  async listUserRepos(token: string, maxPages = 3): Promise<
    { full_name: string; description: string; private: boolean; open_issues_count: number; updated_at: string }[]
  > {
    type RawRepo = {
      full_name: string;
      description: string | null;
      private: boolean;
      open_issues_count: number;
      updated_at: string;
    };
    const all: RawRepo[] = [];
    let nextUrl: string | null =
      '/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member';
    let page = 0;

    while (nextUrl && page < maxPages) {
      const res: RequestResult<RawRepo[]> = await ghRequest<RawRepo[]>(nextUrl, token);
      if (res.data) all.push(...res.data);
      nextUrl = res.linkNext ?? null;
      page += 1;
    }

    return all.map((r) => ({
      full_name: r.full_name,
      description: r.description ?? '',
      private: r.private,
      open_issues_count: r.open_issues_count,
      updated_at: r.updated_at,
    }));
  },

  /**
   * Lists GitHub App installations accessible to the user's OAuth token.
   * Requires zero extra GitHub App permissions and returns every Org/User where the app is installed.
   */
  async listUserInstallations(token: string): Promise<GitHubAccountOwner[]> {
    if (!token) return [];
    try {
      const { data } = await ghRequest<{
        installations?: {
          id: number;
          account?: {
            login?: string;
            type?: string;
            avatar_url?: string;
            node_id?: string;
          };
          permissions?: Record<string, string>;
        }[];
      }>('/user/installations?per_page=100', token);
      const list = data?.installations ?? [];
      return list
        .filter((inst) => Boolean(inst.account?.login))
        .map((inst) => ({
          login: String(inst.account!.login),
          type: inst.account!.type === 'Organization' ? 'Organization' : 'User',
          avatarUrl: inst.account!.avatar_url ? String(inst.account!.avatar_url) : undefined,
          nodeId: inst.account!.node_id ? String(inst.account!.node_id) : undefined,
          installationId: inst.id,
          hasProjectsPermission: Boolean(inst.permissions?.organization_projects),
        }));
    } catch {
      // PATs do not support /user/installations; callers fall back gracefully to repos/viewer
      return [];
    }
  },

  async getRepo(owner: string, repo: string, token: string): Promise<RepoRecord> {
    const { data } = await ghRequest<Record<string, unknown>>(`/repos/${owner}/${repo}`, token);
    if (!data) throw new GitHubApiError('Repository not found', 404);
    const permissions = data.permissions as { push?: boolean } | undefined;
    return {
      fullName: String(data.full_name),
      owner: String((data.owner as Record<string, unknown>)?.login ?? owner),
      name: String(data.name ?? repo),
      description: String(data.description ?? ''),
      private: Boolean(data.private),
      defaultBranch: String(data.default_branch ?? 'main'),
      openIssuesCount: Number(data.open_issues_count ?? 0),
      html_url: String(data.html_url ?? `https://github.com/${owner}/${repo}`),
      isDemo: false,
      readOnly: token ? (permissions ? !permissions.push : false) : true,
      cacheHits304: 0,
      addedAt: new Date().toISOString(),
    };
  },

  async fetchIssuesPaginated(
    owner: string,
    repo: string,
    token: string,
    options: { since?: string; etag?: string; maxPages?: number } = {}
  ): Promise<{ issues: Record<string, unknown>[]; notModified: boolean; etag?: string }> {
    const params = new URLSearchParams({
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: '100',
    });
    if (options.since) {
      params.set('since', options.since);
    }

    const firstUrl = `/repos/${owner}/${repo}/issues?${params.toString()}`;
    const first = await ghRequest<Record<string, unknown>[]>(firstUrl, token, {
      etag: options.etag,
    });

    if (first.notModified) {
      return { issues: [], notModified: true, etag: first.etag };
    }

    const all: Record<string, unknown>[] = [];
    const appendOnlyIssues = (items: Record<string, unknown>[] | null) => {
      if (!items) return;
      for (const item of items) {
        if (!('pull_request' in item)) {
          all.push(item);
        }
      }
    };

    appendOnlyIssues(first.data);
    let nextUrl = first.linkNext;
    let page = 1;
    const maxPages = options.maxPages ?? 5;

    while (nextUrl && page < maxPages) {
      const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token);
      appendOnlyIssues(next.data);
      nextUrl = next.linkNext;
      page += 1;
    }

    return { issues: all, notModified: false, etag: first.etag };
  },

  async getIssue(
    owner: string,
    repo: string,
    number: number,
    token: string
  ): Promise<Record<string, unknown>> {
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/issues/${number}`,
      token
    );
    if (!data) throw new GitHubApiError('Issue not found', 404);
    return data;
  },

  async createIssue(
    owner: string,
    repo: string,
    token: string,
    payload: {
      title: string;
      body?: string;
      labels?: string[];
      assignees?: string[];
      milestone?: number | null;
    }
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {
      title: payload.title,
      body: payload.body ?? '',
    };
    if (payload.labels?.length) body.labels = payload.labels;
    if (payload.assignees?.length) body.assignees = payload.assignees;
    if (payload.milestone) body.milestone = payload.milestone;
    const { data } = await ghRequest<Record<string, unknown>>(`/repos/${owner}/${repo}/issues`, token, {
      method: 'POST',
      body,
    });
    if (!data) throw new GitHubApiError('Empty response creating issue', 500);
    return data;
  },

  async updateIssue(
    owner: string,
    repo: string,
    number: number,
    token: string,
    payload: {
      title?: string;
      body?: string;
      state?: IssueState;
      state_reason?: IssueStateReason;
      labels?: string[];
      assignees?: string[];
      milestone?: number | null;
    }
  ): Promise<Record<string, unknown>> {
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/issues/${number}`,
      token,
      {
        method: 'PATCH',
        body: payload,
      }
    );
    if (!data) throw new GitHubApiError('Empty response updating issue', 500);
    return data;
  },

  async lockIssue(owner: string, repo: string, number: number, token: string, lockReason?: LockReason): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/issues/${number}/lock`, token, {
      method: 'PUT',
      body: lockReason ? { lock_reason: lockReason } : undefined,
    });
  },

  async unlockIssue(owner: string, repo: string, number: number, token: string): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/issues/${number}/lock`, token, {
      method: 'DELETE',
    });
  },

  async listComments(owner: string, repo: string, number: number, token: string): Promise<Record<string, unknown>[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/issues/${number}/comments?per_page=100`,
      token
    );
    return data ?? [];
  },

  async createComment(
    owner: string,
    repo: string,
    number: number,
    token: string,
    body: string
  ): Promise<Record<string, unknown>> {
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/issues/${number}/comments`,
      token,
      { method: 'POST', body: { body } }
    );
    if (!data) throw new GitHubApiError('Empty response creating comment', 500);
    return data;
  },

  async updateComment(
    owner: string,
    repo: string,
    commentId: number,
    token: string,
    body: string
  ): Promise<Record<string, unknown>> {
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/issues/comments/${commentId}`,
      token,
      { method: 'PATCH', body: { body } }
    );
    if (!data) throw new GitHubApiError('Empty response updating comment', 500);
    return data;
  },

  async deleteComment(owner: string, repo: string, commentId: number, token: string): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/issues/comments/${commentId}`, token, {
      method: 'DELETE',
    });
  },

  async listTimeline(owner: string, repo: string, number: number, token: string): Promise<Record<string, unknown>[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/issues/${number}/timeline?per_page=100`,
      token
    );
    return data ?? [];
  },

  async listIssueReactions(
    owner: string,
    repo: string,
    number: number,
    token: string
  ): Promise<{ id: number; content: ReactionContent; user: { login: string } }[]> {
    const { data } = await ghRequest<{ id: number; content: ReactionContent; user: { login: string } }[]>(
      `/repos/${owner}/${repo}/issues/${number}/reactions?per_page=100`,
      token
    );
    return data ?? [];
  },

  async createIssueReaction(
    owner: string,
    repo: string,
    number: number,
    token: string,
    content: ReactionContent
  ): Promise<{ id: number }> {
    const { data } = await ghRequest<{ id: number }>(
      `/repos/${owner}/${repo}/issues/${number}/reactions`,
      token,
      { method: 'POST', body: { content } }
    );
    return data ?? { id: 0 };
  },

  async deleteIssueReaction(
    owner: string,
    repo: string,
    number: number,
    reactionId: number,
    token: string
  ): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/issues/${number}/reactions/${reactionId}`, token, {
      method: 'DELETE',
    });
  },

  async createCommentReaction(
    owner: string,
    repo: string,
    commentId: number,
    token: string,
    content: ReactionContent
  ): Promise<{ id: number }> {
    const { data } = await ghRequest<{ id: number }>(
      `/repos/${owner}/${repo}/issues/comments/${commentId}/reactions`,
      token,
      { method: 'POST', body: { content } }
    );
    return data ?? { id: 0 };
  },

  async deleteCommentReaction(
    owner: string,
    repo: string,
    commentId: number,
    reactionId: number,
    token: string
  ): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/issues/comments/${commentId}/reactions/${reactionId}`, token, {
      method: 'DELETE',
    });
  },

  async listLabels(
    owner: string,
    repo: string,
    token: string,
    etag?: string
  ): Promise<{ labels: Record<string, unknown>[]; notModified: boolean; etag?: string }> {
    const res = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/labels?per_page=100`,
      token,
      { etag }
    );
    return { labels: res.data ?? [], notModified: res.notModified, etag: res.etag };
  },

  async createLabel(
    owner: string,
    repo: string,
    token: string,
    payload: { name: string; color: string; description?: string }
  ): Promise<Record<string, unknown>> {
    const { data } = await ghRequest<Record<string, unknown>>(`/repos/${owner}/${repo}/labels`, token, {
      method: 'POST',
      body: { name: payload.name, color: payload.color.replace(/^#/, ''), description: payload.description ?? '' },
    });
    if (!data) throw new GitHubApiError('Empty response creating label', 500);
    return data;
  },

  async updateLabel(
    owner: string,
    repo: string,
    currentName: string,
    token: string,
    payload: { new_name?: string; color?: string; description?: string }
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {};
    if (payload.new_name) body.new_name = payload.new_name;
    if (payload.color) body.color = payload.color.replace(/^#/, '');
    if (payload.description !== undefined) body.description = payload.description;
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/labels/${encodeURIComponent(currentName)}`,
      token,
      { method: 'PATCH', body }
    );
    if (!data) throw new GitHubApiError('Empty response updating label', 500);
    return data;
  },

  async deleteLabel(owner: string, repo: string, name: string, token: string): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/labels/${encodeURIComponent(name)}`, token, {
      method: 'DELETE',
    });
  },

  async listMilestones(
    owner: string,
    repo: string,
    token: string,
    etag?: string
  ): Promise<{ milestones: Record<string, unknown>[]; notModified: boolean; etag?: string }> {
    const res = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/milestones?state=all&per_page=100`,
      token,
      { etag }
    );
    return { milestones: res.data ?? [], notModified: res.notModified, etag: res.etag };
  },

  async createMilestone(
    owner: string,
    repo: string,
    token: string,
    payload: { title: string; description?: string; due_on?: string | null; state?: 'open' | 'closed' }
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {
      title: payload.title,
      description: payload.description ?? '',
      state: payload.state ?? 'open',
    };
    if (payload.due_on) body.due_on = payload.due_on;
    const { data } = await ghRequest<Record<string, unknown>>(`/repos/${owner}/${repo}/milestones`, token, {
      method: 'POST',
      body,
    });
    if (!data) throw new GitHubApiError('Empty response creating milestone', 500);
    return data;
  },

  async updateMilestone(
    owner: string,
    repo: string,
    number: number,
    token: string,
    payload: { title?: string; description?: string; due_on?: string | null; state?: 'open' | 'closed' }
  ): Promise<Record<string, unknown>> {
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/milestones/${number}`,
      token,
      { method: 'PATCH', body: payload }
    );
    if (!data) throw new GitHubApiError('Empty response updating milestone', 500);
    return data;
  },

  async deleteMilestone(owner: string, repo: string, number: number, token: string): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/milestones/${number}`, token, {
      method: 'DELETE',
    });
  },

  async listAssignees(owner: string, repo: string, token: string): Promise<GitHubUser[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/assignees?per_page=100`,
      token
    );
    return (data ?? []).map(mapUser);
  },

  async listSubIssues(
    owner: string,
    repo: string,
    number: number,
    token: string
  ): Promise<Record<string, unknown>[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/issues/${number}/sub_issues?per_page=100`,
      token
    );
    return data ?? [];
  },

  async getParentIssue(
    owner: string,
    repo: string,
    number: number,
    token: string
  ): Promise<Record<string, unknown> | null> {
    try {
      const { data } = await ghRequest<Record<string, unknown>>(
        `/repos/${owner}/${repo}/issues/${number}/parent`,
        token
      );
      return data ?? null;
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) return null;
      throw err;
    }
  },

  async addSubIssue(
    owner: string,
    repo: string,
    number: number,
    subIssueId: number,
    token: string
  ): Promise<Record<string, unknown> | null> {
    const { data } = await ghRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/issues/${number}/sub_issues`,
      token,
      {
        method: 'POST',
        body: { sub_issue_id: subIssueId },
      }
    );
    return data;
  },

  async removeSubIssue(
    owner: string,
    repo: string,
    number: number,
    subIssueId: number,
    token: string
  ): Promise<void> {
    await ghRequest(`/repos/${owner}/${repo}/issues/${number}/sub_issue`, token, {
      method: 'DELETE',
      body: { sub_issue_id: subIssueId },
    });
  },
};
