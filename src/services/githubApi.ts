import type {
  GitHubAccountOwner,
  GitHubComment,
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubIssueStatusCategory,
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubPullRequest,
  GitHubPullReview,
  GitHubPullReviewComment,
  GitHubTimelineEvent,
  GitHubUser,
  IssueFieldDataType,
  IssueFieldValueEntry,
  IssueState,
  IssueStateReason,
  LockReason,
  ReactionContent,
  ReactionSummary,
  RepoRecord,
} from '../types/github';
import { emptyReactions } from '../types/github';
import {
  isPrimaryRateLimitMessage,
  isSecondaryRateLimitMessage,
  requestGovernor,
} from './sync/governor';

const API_BASE = 'https://api.github.com';
const DEFAULT_READ_TIMEOUT_MS = 15_000;

export class GitHubApiError extends Error {
  status: number;
  documentationUrl?: string;
  isRateLimit: boolean;
  retryAfterMs?: number;

  constructor(
    message: string,
    status: number,
    documentationUrl?: string,
    opts: { isRateLimit?: boolean; retryAfterMs?: number } = {}
  ) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.documentationUrl = documentationUrl;
    this.isRateLimit = Boolean(opts.isRateLimit);
    this.retryAfterMs = opts.retryAfterMs;
  }
}

export interface RequestResult<T> {
  data: T | null;
  notModified: boolean;
  status: number;
  etag?: string;
  lastModified?: string;
  linkNext?: string | null;
  linkLast?: string | null;
  startedAt: number;
}

function isTrustedGitHubApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === API_BASE;
  } catch {
    return false;
  }
}

function parseLinkRel(linkHeader: string | null, rel: 'next' | 'last'): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(',');
  const pattern = new RegExp(`<([^>]+)>;\\s*rel="${rel}"`);
  for (const part of parts) {
    const match = part.match(pattern);
    if (match && isTrustedGitHubApiUrl(match[1])) return match[1];
  }
  return null;
}

export function extractPageNumberFromUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const p = parsed.searchParams.get('page');
    const n = p ? Number(p) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function ghRequest<T>(
  pathOrUrl: string,
  token: string,
  options: {
    method?: string;
    body?: unknown;
    etag?: string;
    lastModified?: string;
    accept?: string;
    apiVersion?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    skipGlobalBudget?: boolean;
  } = {}
): Promise<RequestResult<T>> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API_BASE}${pathOrUrl}`;
  if (!isTrustedGitHubApiUrl(url)) {
    throw new GitHubApiError('Refusing to send GitHub credentials to an untrusted URL.', 400);
  }
  const method = options.method ?? 'GET';
  const isMutation = method !== 'GET' && method !== 'HEAD';
  const headers: Record<string, string> = {
    Accept: options.accept ?? 'application/vnd.github+json',
    'X-GitHub-Api-Version': options.apiVersion ?? '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.etag) {
    headers['If-None-Match'] = options.etag;
  } else if (options.lastModified) {
    headers['If-Modified-Since'] = options.lastModified;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const executeFetch = async (): Promise<RequestResult<T>> => {
    const startedAt = Date.now();
    const controller = new AbortController();
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const onExternalAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    if (!isMutation) {
      timeoutHandle = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS);
    }

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        cache: 'no-store',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
    }

    if (!options.skipGlobalBudget) {
      requestGovernor.observeHeaders('core', res.headers, { isMutation });
    }

    if (res.status === 304) {
      if (!options.skipGlobalBudget) requestGovernor.recordSuccess('core');
      return {
        data: null,
        notModified: true,
        status: 304,
        etag: res.headers.get('etag') ?? options.etag,
        lastModified: res.headers.get('last-modified') ?? options.lastModified,
        linkNext: parseLinkRel(res.headers.get('link'), 'next'),
        linkLast: parseLinkRel(res.headers.get('link'), 'last'),
        startedAt,
      };
    }

    if (res.status === 204) {
      if (!options.skipGlobalBudget) requestGovernor.recordSuccess('core');
      return { data: null, notModified: false, status: 204, startedAt };
    }

    const etag = res.headers.get('etag') ?? undefined;
    const lastModified = res.headers.get('last-modified') ?? undefined;
    const linkNext = parseLinkRel(res.headers.get('link'), 'next');
    const linkLast = parseLinkRel(res.headers.get('link'), 'last');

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

      const remainingHeader = res.headers.get('x-ratelimit-remaining');
      const isRateLimit =
        res.status === 429 ||
        (res.status === 403 &&
          (remainingHeader === '0' ||
            res.headers.has('retry-after') ||
            isPrimaryRateLimitMessage(message) ||
            isSecondaryRateLimitMessage(message)));

      if (isRateLimit) {
        if (options.skipGlobalBudget) {
          throw new GitHubApiError(message, res.status, docUrl, {
            isRateLimit: true,
          });
        }
        const hit = requestGovernor.recordRateLimitHit({
          resource: 'core',
          status: res.status,
          headers: res.headers,
          message,
        });
        throw new GitHubApiError(message, res.status, docUrl, {
          isRateLimit: true,
          retryAfterMs: Math.max(1000, hit.pausedUntil - Date.now()),
        });
      }

      throw new GitHubApiError(message, res.status, docUrl);
    }

    if (!options.skipGlobalBudget) requestGovernor.recordSuccess('core');
    const data = (await res.json()) as T;
    return { data, notModified: false, status: res.status, etag, lastModified, linkNext, linkLast, startedAt };
  };

  return isMutation || options.skipGlobalBudget ? executeFetch() : requestGovernor.runRead(executeFetch);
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

function mapRawIssueFieldValues(rawList: unknown[]): IssueFieldValueEntry[] {
  return rawList
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && typeof (v as Record<string, unknown>).issue_field_id === 'number'))
    .map((v) => {
      const dt = String(v.data_type ?? 'text') as IssueFieldDataType;
      const singleOpt = v.single_select_option as
        | { id?: number; name?: string; color?: string }
        | undefined;
      const multiOpts = Array.isArray(v.multi_select_options)
        ? (v.multi_select_options as { id?: number; name?: string; color?: string }[])
        : undefined;
      let normalizedVal: string | number | string[] | null = null;
      if (dt === 'single_select') {
        normalizedVal = singleOpt?.name ?? (v.value != null ? String(v.value) : null);
      } else if (dt === 'multi_select') {
        normalizedVal = multiOpts
          ? multiOpts.map((o) => String(o.name ?? '')).filter(Boolean)
          : Array.isArray(v.value)
            ? (v.value as unknown[]).map(String)
            : [];
      } else if (dt === 'number') {
        normalizedVal = typeof v.value === 'number' ? v.value : v.value != null ? Number(v.value) : null;
      } else {
        normalizedVal = v.value != null ? String(v.value) : null;
      }
      return {
        fieldId: Number(v.issue_field_id),
        fieldName: String(v.issue_field_name ?? ''),
        dataType: dt,
        value: normalizedVal,
        optionId: singleOpt?.id,
        optionColor: singleOpt?.color,
      };
    });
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
      : 'sub_issues_summary' in raw
        ? undefined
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
    issueStatus:
      raw.status && typeof raw.status === 'object' && raw.status.name
        ? {
            id: typeof raw.status.id === 'number' ? raw.status.id : undefined,
            name: String(raw.status.name),
            category: raw.status.category
              ? (String(raw.status.category) as GitHubIssueStatusCategory)
              : undefined,
          }
        : 'status' in raw
          ? null
          : existing?.issueStatus ?? null,
    issueType:
      raw.type && typeof raw.type === 'object' && raw.type.name
        ? {
            id: typeof raw.type.id === 'number' ? raw.type.id : undefined,
            name: String(raw.type.name),
            color: raw.type.color ? String(raw.type.color) : undefined,
          }
        : 'type' in raw
          ? null
          : existing?.issueType ?? null,
    issueFieldValues: Array.isArray(raw.issue_field_values)
      ? raw.issue_field_values.length > 0
        ? mapRawIssueFieldValues(raw.issue_field_values)
        : existing?.issueFieldsLoadedAt
          ? existing.issueFieldValues
          : []
      : existing?.issueFieldValues,
    issueFieldsLoadedAt: existing?.issueFieldsLoadedAt,
    linkedPullRequests: existing?.linkedPullRequests,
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
    serverUpdatedAt: raw.updated_at,
    ackedAt: existing?.ackedAt,
    syncStatus: 'synced',
    localUpdatedAt: raw.updated_at,
  };
}

export function mapRawComment(
  raw: any,
  repoFullName: string,
  issueNumber: number,
  entityKey?: string
): GitHubComment {
  const key = entityKey ?? `${repoFullName}#${issueNumber}`;
  return {
    id: `${repoFullName}#c-${raw.id}`,
    githubId: raw.id,
    repoFullName,
    issueKey: key,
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

export function mapRawPullRequest(
  raw: any,
  repoFullName: string,
  existing?: GitHubPullRequest
): GitHubPullRequest {
  const isMerged = Boolean(raw.merged || raw.merged_at);
  const state: GitHubPullRequest['state'] = isMerged
    ? 'merged'
    : raw.state === 'closed'
      ? 'closed'
      : 'open';

  return {
    id: `${repoFullName}!${raw.number}`,
    githubId: typeof raw.id === 'number' ? raw.id : existing?.githubId,
    nodeId: typeof raw.node_id === 'string' ? raw.node_id : existing?.nodeId,
    repoFullName,
    number: Number(raw.number),
    title: String(raw.title ?? ''),
    body: typeof raw.body === 'string' ? raw.body : '',
    state,
    isDraft: state === 'open' ? Boolean(raw.draft) : false,
    locked: Boolean(raw.locked),
    user: mapUser(raw.user),
    assignees: Array.isArray(raw.assignees) ? raw.assignees.map(mapUser) : [],
    requestedReviewers: Array.isArray(raw.requested_reviewers)
      ? raw.requested_reviewers.map(mapUser)
      : existing?.requestedReviewers ?? [],
    labels: Array.isArray(raw.labels)
      ? raw.labels.map((l: any) => (typeof l === 'string' ? l : l.name))
      : [],
    milestoneNumber: raw.milestone ? Number(raw.milestone.number) : null,
    headRef: String(raw.head?.ref ?? existing?.headRef ?? ''),
    headSha: raw.head?.sha ? String(raw.head.sha) : existing?.headSha,
    baseRef: String(raw.base?.ref ?? existing?.baseRef ?? ''),
    baseSha: raw.base?.sha ? String(raw.base.sha) : existing?.baseSha,
    mergedAt: raw.merged_at ?? existing?.mergedAt ?? null,
    mergedBy: raw.merged_by ? mapUser(raw.merged_by) : existing?.mergedBy ?? null,
    mergeableState:
      typeof raw.mergeable_state === 'string'
        ? raw.mergeable_state
        : existing?.mergeableState ?? null,
    commentsCount: typeof raw.comments === 'number' ? raw.comments : existing?.commentsCount ?? 0,
    reviewCommentsCount:
      typeof raw.review_comments === 'number'
        ? raw.review_comments
        : existing?.reviewCommentsCount,
    commitsCount: typeof raw.commits === 'number' ? raw.commits : existing?.commitsCount,
    additions: typeof raw.additions === 'number' ? raw.additions : existing?.additions,
    deletions: typeof raw.deletions === 'number' ? raw.deletions : existing?.deletions,
    changedFiles: typeof raw.changed_files === 'number' ? raw.changed_files : existing?.changedFiles,
    created_at: String(raw.created_at ?? existing?.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? existing?.updated_at ?? new Date().toISOString()),
    closed_at: raw.closed_at ?? null,
    html_url: String(raw.html_url ?? `https://github.com/${repoFullName}/pull/${raw.number}`),
    detailsLoadedAt:
      typeof raw.changed_files === 'number' ? new Date().toISOString() : existing?.detailsLoadedAt,
    commentsLoadedAt: existing?.commentsLoadedAt,
    timelineLoadedAt: existing?.timelineLoadedAt,
    syncStatus: 'synced',
  };
}

export function mapRawPullReview(
  raw: any,
  repoFullName: string,
  prNumber: number
): GitHubPullReview | null {
  if (!raw || !raw.id) return null;
  const prKey = `${repoFullName}!${prNumber}`;
  return {
    id: `${prKey}#rev-${raw.id}`,
    githubId: Number(raw.id),
    prKey,
    repoFullName,
    prNumber,
    user: mapUser(raw.user),
    state: String(raw.state ?? 'COMMENTED'),
    body: typeof raw.body === 'string' ? raw.body : '',
    submitted_at: String(raw.submitted_at ?? raw.created_at ?? new Date().toISOString()),
    html_url: String(raw.html_url ?? `https://github.com/${repoFullName}/pull/${prNumber}`),
  };
}

export function mapRawPullReviewComment(
  raw: any,
  repoFullName: string,
  prNumber: number
): GitHubPullReviewComment | null {
  if (!raw || !raw.id) return null;
  const prKey = `${repoFullName}!${prNumber}`;
  return {
    id: `${prKey}#rc-${raw.id}`,
    githubId: Number(raw.id),
    prKey,
    repoFullName,
    prNumber,
    user: mapUser(raw.user),
    body: typeof raw.body === 'string' ? raw.body : '',
    path: String(raw.path ?? ''),
    line: typeof raw.line === 'number' ? raw.line : null,
    originalLine: typeof raw.original_line === 'number' ? raw.original_line : null,
    diffHunk: typeof raw.diff_hunk === 'string' ? raw.diff_hunk : undefined,
    inReplyToId: typeof raw.in_reply_to_id === 'number' ? raw.in_reply_to_id : null,
    created_at: String(raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? raw.created_at ?? new Date().toISOString()),
    html_url: String(raw.html_url ?? `https://github.com/${repoFullName}/pull/${prNumber}`),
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
  _index = 0
): GitHubTimelineEvent | null {
  void _index;
  if (!raw || !raw.event || raw.event === 'commented' || raw.event === 'subscribed') {
    return null;
  }
  // Deterministic event key (never array index, so pagination & refreshes stay duplicate-free)
  const fallbackKey = raw.source?.issue?.number
    ? `xref-${raw.source.issue.number}-${raw.created_at ?? ''}`
    : `${raw.event}-${raw.actor?.login ?? 'ghost'}-${raw.created_at ?? ''}-${raw.label?.name ?? raw.assignee?.login ?? raw.commit_id ?? raw.milestone?.title ?? ''}`;
  return {
    id: `${issueKey}#ev-${raw.id ?? fallbackKey}`,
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
            isDraft: Boolean(raw.source.issue.draft),
            merged: Boolean(raw.source.issue.pull_request?.merged_at),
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
          projectsPermission:
            inst.permissions?.organization_projects === 'write'
              ? 'write'
              : inst.permissions?.organization_projects === 'read'
                ? 'read'
                : 'none',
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

  /**
   * Stable-URL conditional probe for a repository's newest updated issues (304 = 0 quota).
   * Includes raw PR timestamps for watermark boundary calculations, while returning filtered issues separately.
   */
  async fetchIssuesHead(
    owner: string,
    repo: string,
    token: string,
    options: { etag?: string; lastModified?: string; perPage?: number; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    issues: Record<string, unknown>[];
    rawCount: number;
    oldestRawUpdatedAt: string | null;
    newestRawUpdatedAt: string | null;
    notModified: boolean;
    etag?: string;
    lastModified?: string;
    linkNext?: string | null;
    startedAt: number;
  }> {
    const perPage = options.perPage ?? 50;
    const url = `${API_BASE}/repos/${owner}/${repo}/issues?state=all&sort=updated&direction=desc&per_page=${perPage}`;
    const res = await ghRequest<Record<string, unknown>[]>(url, token, {
      etag: options.etag,
      lastModified: options.lastModified,
      signal: options.signal,
    });
    if (res.notModified) {
      return {
        url,
        issues: [],
        rawCount: 0,
        oldestRawUpdatedAt: null,
        newestRawUpdatedAt: null,
        notModified: true,
        etag: res.etag,
        lastModified: res.lastModified,
        linkNext: res.linkNext,
        startedAt: res.startedAt,
      };
    }
    const rawItems = res.data ?? [];
    const issues = rawItems.filter((item) => !('pull_request' in item));
    const timestamps = rawItems
      .map((item) => (typeof item.updated_at === 'string' ? item.updated_at : null))
      .filter((t): t is string => t !== null);
    const newestRawUpdatedAt = timestamps.length > 0 ? timestamps[0] : null;
    const oldestRawUpdatedAt = timestamps.length > 0 ? timestamps[timestamps.length - 1] : null;

    return {
      url,
      issues,
      rawCount: rawItems.length,
      oldestRawUpdatedAt,
      newestRawUpdatedAt,
      notModified: false,
      etag: res.etag,
      lastModified: res.lastModified,
      linkNext: res.linkNext,
      startedAt: res.startedAt,
    };
  },

  /** Ascending catch-up fetch when >1 page of updates occurred between polls */
  async fetchIssuesCatchUp(
    owner: string,
    repo: string,
    token: string,
    options: { since: string; maxPages?: number; signal?: AbortSignal }
  ): Promise<{
    issues: Record<string, unknown>[];
    highestUpdatedAt: string | null;
    complete: boolean;
    startedAt: number;
  }> {
    const params = new URLSearchParams({
      state: 'all',
      sort: 'updated',
      direction: 'asc',
      per_page: '100',
      since: options.since,
    });
    let nextUrl: string | null = `${API_BASE}/repos/${owner}/${repo}/issues?${params.toString()}`;
    const maxPages = options.maxPages ?? 5;
    const all: Record<string, unknown>[] = [];
    let highestUpdatedAt: string | null = null;
    let startedAt = Date.now();
    let page = 0;
    let complete = false;

    while (nextUrl && page < maxPages) {
      const res: RequestResult<Record<string, unknown>[]> = await ghRequest<Record<string, unknown>[]>(
        nextUrl,
        token,
        { signal: options.signal }
      );
      if (page === 0) startedAt = res.startedAt;
      const rawItems = res.data ?? [];
      for (const item of rawItems) {
        if (typeof item.updated_at === 'string') {
          if (!highestUpdatedAt || item.updated_at > highestUpdatedAt) {
            highestUpdatedAt = item.updated_at;
          }
        }
        if (!('pull_request' in item)) {
          all.push(item);
        }
      }
      if (!res.linkNext || rawItems.length < 100) {
        complete = true;
        break;
      }
      nextUrl = res.linkNext;
      page += 1;
    }

    return { issues: all, highestUpdatedAt, complete, startedAt };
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

  /**
   * Smart windowed issue fetch split by state ('open' or 'closed').
   * Guarantees open issues are never crowded out by closed/merged history,
   * while bounding closed history to a configurable date window + item cap.
   */
  async fetchIssuesByStateWindowed(
    owner: string,
    repo: string,
    token: string,
    options: {
      state: 'open' | 'closed';
      since?: string;
      startPage?: number;
      maxPages?: number;
      maxIssues?: number;
      signal?: AbortSignal;
    }
  ): Promise<{
    issues: Record<string, unknown>[];
    lastPage: number;
    hasMore: boolean;
    oldestUpdatedAt: string | null;
    highestUpdatedAt: string | null;
  }> {
    const startPage = Math.max(1, options.startPage ?? 1);
    const maxPages = options.maxPages ?? (options.state === 'open' ? 10 : 4);
    const maxIssues = options.maxIssues ?? (options.state === 'open' ? 1000 : 300);

    const issues: Record<string, unknown>[] = [];
    let page = startPage;
    let lastPage = startPage;
    let hasMore = false;
    let oldestUpdatedAt: string | null = null;
    let highestUpdatedAt: string | null = null;

    for (let fetched = 0; fetched < maxPages; fetched++) {
      const params = new URLSearchParams({
        state: options.state,
        sort: 'updated',
        direction: 'desc',
        per_page: '100',
        page: String(page),
      });
      if (options.since) {
        params.set('since', options.since);
      }
      const res = await ghRequest<Record<string, unknown>[]>(
        `/repos/${owner}/${repo}/issues?${params.toString()}`,
        token,
        { signal: options.signal }
      );
      const rawItems = res.data ?? [];
      lastPage = page;

      for (const item of rawItems) {
        const ts = typeof item.updated_at === 'string' ? item.updated_at : null;
        if (ts) {
          if (!highestUpdatedAt || ts > highestUpdatedAt) highestUpdatedAt = ts;
          if (!oldestUpdatedAt || ts < oldestUpdatedAt) oldestUpdatedAt = ts;
        }
        if (!('pull_request' in item)) {
          issues.push(item);
          if (issues.length >= maxIssues) break;
        }
      }

      const morePagesAvailable = Boolean(res.linkNext) && rawItems.length >= 100;
      if (issues.length >= maxIssues) {
        hasMore = morePagesAvailable || rawItems.length >= 100;
        break;
      }
      if (!morePagesAvailable) {
        hasMore = false;
        break;
      }
      if (fetched + 1 >= maxPages) {
        hasMore = true;
        break;
      }
      page += 1;
    }

    return { issues, lastPage, hasMore, oldestUpdatedAt, highestUpdatedAt };
  },

  /**
   * Smart windowed Pull Request fetch split by state ('open' or 'closed').
   * Open PRs are fetched completely (up to safety cap); closed/merged PRs stop
   * at `cutoffIso` or `maxPrs` and track pagination for on-demand "Load older".
   */
  async fetchPullRequestsByStateWindowed(
    owner: string,
    repo: string,
    token: string,
    options: {
      state: 'open' | 'closed';
      cutoffIso?: string;
      startPage?: number;
      maxPages?: number;
      maxPrs?: number;
      signal?: AbortSignal;
    }
  ): Promise<{
    pulls: Record<string, unknown>[];
    lastPage: number;
    hasMore: boolean;
    oldestUpdatedAt: string | null;
    forbidden: boolean;
  }> {
    const startPage = Math.max(1, options.startPage ?? 1);
    const maxPages = options.maxPages ?? (options.state === 'open' ? 5 : 3);
    const maxPrs = options.maxPrs ?? (options.state === 'open' ? 500 : 200);

    const pulls: Record<string, unknown>[] = [];
    let page = startPage;
    let lastPage = startPage;
    let hasMore = false;
    let oldestUpdatedAt: string | null = null;

    try {
      for (let fetched = 0; fetched < maxPages; fetched++) {
        const params = new URLSearchParams({
          state: options.state,
          sort: 'updated',
          direction: 'desc',
          per_page: '100',
          page: String(page),
        });
        const res = await ghRequest<Record<string, unknown>[]>(
          `/repos/${owner}/${repo}/pulls?${params.toString()}`,
          token,
          { signal: options.signal }
        );
        const rawItems = res.data ?? [];
        lastPage = page;

        let hitCutoff = false;
        for (const item of rawItems) {
          const ts = typeof item.updated_at === 'string' ? item.updated_at : null;
          if (options.cutoffIso && ts && ts < options.cutoffIso) {
            hitCutoff = true;
            break;
          }
          if (ts && (!oldestUpdatedAt || ts < oldestUpdatedAt)) {
            oldestUpdatedAt = ts;
          }
          pulls.push(item);
          if (pulls.length >= maxPrs) break;
        }

        const morePagesAvailable = Boolean(res.linkNext) && rawItems.length >= 100;
        if (hitCutoff) {
          hasMore = true;
          break;
        }
        if (pulls.length >= maxPrs) {
          hasMore = morePagesAvailable || rawItems.length >= 100;
          break;
        }
        if (!morePagesAvailable) {
          hasMore = false;
          break;
        }
        if (fetched + 1 >= maxPages) {
          hasMore = true;
          break;
        }
        page += 1;
      }
      return { pulls, lastPage, hasMore, oldestUpdatedAt, forbidden: false };
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 403) {
        return { pulls: [], lastPage, hasMore: false, oldestUpdatedAt: null, forbidden: true };
      }
      throw err;
    }
  },

  /**
   * Explicit user-triggered GitHub Search fallback for older issues/PRs outside the local hot window.
   * Never invoked on every keystroke.
   */
  async searchIssuesAndPulls(
    query: string,
    token: string,
    options: { perPage?: number; signal?: AbortSignal } = {}
  ): Promise<{ totalCount: number; items: Record<string, unknown>[] }> {
    const perPage = Math.min(50, Math.max(1, options.perPage ?? 30));
    const url = `/search/issues?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=${perPage}`;
    const res = await ghRequest<{ total_count?: number; items?: Record<string, unknown>[] }>(
      url,
      token,
      { signal: options.signal }
    );
    return {
      totalCount: Number(res.data?.total_count ?? 0),
      items: Array.isArray(res.data?.items) ? res.data!.items : [],
    };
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

  async getIssueConditional(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; lastModified?: string; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    issue: Record<string, unknown> | null;
    notModified: boolean;
    etag?: string;
    lastModified?: string;
    startedAt: number;
  }> {
    const url = `${API_BASE}/repos/${owner}/${repo}/issues/${number}`;
    const res = await ghRequest<Record<string, unknown>>(url, token, {
      etag: options.etag,
      lastModified: options.lastModified,
      signal: options.signal,
    });
    return {
      url,
      issue: res.data,
      notModified: res.notModified,
      etag: res.etag,
      lastModified: res.lastModified,
      startedAt: res.startedAt,
    };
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
      type?: string | null;
      status?: string | null;
    }
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {
      title: payload.title,
      body: payload.body ?? '',
    };
    if (payload.labels?.length) body.labels = payload.labels;
    if (payload.assignees?.length) body.assignees = payload.assignees;
    if (payload.milestone) body.milestone = payload.milestone;
    if (payload.type) body.type = payload.type;
    if (payload.status) body.status = payload.status;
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
      status?: string | null;
      labels?: string[];
      assignees?: string[];
      milestone?: number | null;
      type?: string | null;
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

  async listComments(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; page?: number; since?: string; signal?: AbortSignal } = {}
  ): Promise<Record<string, unknown>[]> {
    const params = new URLSearchParams({ per_page: '100' });
    if (options.page && options.page > 1) params.set('page', String(options.page));
    if (options.since) params.set('since', options.since);
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/issues/${number}/comments?${params.toString()}`,
      token,
      { etag: options.etag, signal: options.signal }
    );
    return data ?? [];
  },

  async listCommentsConditional(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; page?: number; since?: string; maxPages?: number; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    comments: Record<string, unknown>[];
    notModified: boolean;
    etag?: string;
    lastPage: number;
    lastPageCount: number;
    complete: boolean;
    startedAt: number;
  }> {
    const startPage = options.page ?? 1;
    const params = new URLSearchParams({ per_page: '100', page: String(startPage) });
    if (options.since) params.set('since', options.since);
    const url = `${API_BASE}/repos/${owner}/${repo}/issues/${number}/comments?${params.toString()}`;
    const first = await ghRequest<Record<string, unknown>[]>(url, token, {
      etag: options.etag,
      signal: options.signal,
    });
    if (first.notModified) {
      return {
        url,
        comments: [],
        notModified: true,
        etag: first.etag,
        lastPage: extractPageNumberFromUrl(first.linkLast) ?? startPage,
        lastPageCount: 0,
        complete: !first.linkNext && !options.since,
        startedAt: first.startedAt,
      };
    }

    const firstItems = first.data ?? [];
    const all = [...firstItems];
    let nextUrl = first.linkNext;
    let lastPage = startPage;
    let lastPageEtag = first.etag;
    let lastPageCount = firstItems.length;
    let pagesFetched = 1;
    const maxPages = options.maxPages ?? 5;

    while (nextUrl && pagesFetched < maxPages) {
      const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token, {
        signal: options.signal,
      });
      const pageItems = next.data ?? [];
      all.push(...pageItems);
      const nextNum = extractPageNumberFromUrl(nextUrl);
      if (nextNum) lastPage = nextNum;
      else lastPage += 1;
      lastPageEtag = next.etag;
      lastPageCount = pageItems.length;
      nextUrl = next.linkNext;
      pagesFetched += 1;
    }

    return {
      url,
      comments: all,
      notModified: false,
      etag: lastPageEtag,
      lastPage,
      lastPageCount,
      complete: !nextUrl && startPage === 1 && !options.since,
      startedAt: first.startedAt,
    };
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

  async listTimelineConditional(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; page?: number; maxPages?: number; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    events: Record<string, unknown>[];
    notModified: boolean;
    etag?: string;
    lastPage: number;
    lastPageCount: number;
    hasNext: boolean;
    complete: boolean;
    startedAt: number;
  }> {
    const startPage = options.page ?? 1;
    const url = `${API_BASE}/repos/${owner}/${repo}/issues/${number}/timeline?per_page=100&page=${startPage}`;
    const first = await ghRequest<Record<string, unknown>[]>(url, token, {
      etag: options.etag,
      signal: options.signal,
    });
    if (first.notModified) {
      return {
        url,
        events: [],
        notModified: true,
        etag: first.etag,
        lastPage: extractPageNumberFromUrl(first.linkLast) ?? startPage,
        lastPageCount: 0,
        hasNext: Boolean(first.linkNext),
        complete: false,
        startedAt: first.startedAt,
      };
    }

    const firstItems = first.data ?? [];
    const all = [...firstItems];
    let nextUrl = first.linkNext;
    const totalPagesFromLink = extractPageNumberFromUrl(first.linkLast) ?? startPage;
    let lastPage = startPage;
    let lastPageEtag = first.etag;
    let lastPageCount = firstItems.length;
    let pagesFetched = 1;
    const maxPages = options.maxPages ?? 4;
    let skippedMiddlePages = false;

    // If an issue has more timeline pages than maxPages, jump to the tail pages so newest comments are NEVER missed!
    if (startPage === 1 && totalPagesFromLink > maxPages) {
      skippedMiddlePages = true;
      const tailStart = Math.max(2, totalPagesFromLink - (maxPages - 2));
      for (let p = tailStart; p <= totalPagesFromLink; p++) {
        const tailUrl = `${API_BASE}/repos/${owner}/${repo}/issues/${number}/timeline?per_page=100&page=${p}`;
        const tailRes = await ghRequest<Record<string, unknown>[]>(tailUrl, token, {
          signal: options.signal,
        });
        const pageItems = tailRes.data ?? [];
        all.push(...pageItems);
        lastPage = p;
        lastPageEtag = tailRes.etag;
        lastPageCount = pageItems.length;
        nextUrl = tailRes.linkNext;
        pagesFetched += 1;
      }
    } else {
      while (nextUrl && pagesFetched < maxPages) {
        const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token, {
          signal: options.signal,
        });
        const pageItems = next.data ?? [];
        all.push(...pageItems);
        const nextNum = extractPageNumberFromUrl(nextUrl);
        if (nextNum) lastPage = nextNum;
        else lastPage += 1;
        lastPageEtag = next.etag;
        lastPageCount = pageItems.length;
        nextUrl = next.linkNext;
        pagesFetched += 1;
      }
    }

    return {
      url,
      events: all,
      notModified: false,
      etag: lastPageEtag,
      lastPage,
      lastPageCount,
      hasNext: Boolean(nextUrl),
      complete: !nextUrl && startPage === 1 && !skippedMiddlePages,
      startedAt: first.startedAt,
    };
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
  ): Promise<{ labels: Record<string, unknown>[]; notModified: boolean; etag?: string; complete: boolean }> {
    const res = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/labels?per_page=100`,
      token,
      { etag }
    );
    if (res.notModified) {
      return { labels: [], notModified: true, etag: res.etag, complete: true };
    }
    const all = [...(res.data ?? [])];
    let nextUrl = res.linkNext;
    let pages = 1;
    while (nextUrl && pages < 10) {
      const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token);
      if (next.data) all.push(...next.data);
      nextUrl = next.linkNext;
      pages += 1;
    }
    return {
      labels: all,
      notModified: false,
      etag: pages === 1 && !nextUrl ? res.etag : undefined,
      complete: !nextUrl,
    };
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
  ): Promise<{ milestones: Record<string, unknown>[]; notModified: boolean; etag?: string; complete: boolean }> {
    const res = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/milestones?state=all&per_page=100`,
      token,
      { etag }
    );
    if (res.notModified) {
      return { milestones: [], notModified: true, etag: res.etag, complete: true };
    }
    const all = [...(res.data ?? [])];
    let nextUrl = res.linkNext;
    let pages = 1;
    while (nextUrl && pages < 10) {
      const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token);
      if (next.data) all.push(...next.data);
      nextUrl = next.linkNext;
      pages += 1;
    }
    return {
      milestones: all,
      notModified: false,
      etag: pages === 1 && !nextUrl ? res.etag : undefined,
      complete: !nextUrl,
    };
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

  async listAssigneesConditional(
    owner: string,
    repo: string,
    token: string,
    etag?: string
  ): Promise<{ users: GitHubUser[]; notModified: boolean; etag?: string; complete: boolean }> {
    const res = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/assignees?per_page=100`,
      token,
      { etag }
    );
    if (res.notModified) {
      return { users: [], notModified: true, etag: res.etag, complete: true };
    }
    const all = [...(res.data ?? [])];
    let nextUrl = res.linkNext;
    let pages = 1;
    while (nextUrl && pages < 10) {
      const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token);
      if (next.data) all.push(...next.data);
      nextUrl = next.linkNext;
      pages += 1;
    }
    return {
      users: all.map(mapUser),
      notModified: false,
      etag: pages === 1 && !nextUrl ? res.etag : undefined,
      complete: !nextUrl,
    };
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

  async listSubIssuesConditional(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; maxPages?: number; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    items: Record<string, unknown>[];
    notModified: boolean;
    etag?: string;
    complete: boolean;
    startedAt: number;
  }> {
    const url = `${API_BASE}/repos/${owner}/${repo}/issues/${number}/sub_issues?per_page=100`;
    const first = await ghRequest<Record<string, unknown>[]>(url, token, {
      etag: options.etag,
      signal: options.signal,
    });
    if (first.notModified) {
      return {
        url,
        items: [],
        notModified: true,
        etag: first.etag,
        complete: !first.linkNext,
        startedAt: first.startedAt,
      };
    }

    const all = [...(first.data ?? [])];
    let nextUrl = first.linkNext;
    let pagesFetched = 1;
    const maxPages = options.maxPages ?? 5;
    while (nextUrl && pagesFetched < maxPages) {
      const next = await ghRequest<Record<string, unknown>[]>(nextUrl, token, {
        signal: options.signal,
      });
      if (next.data) all.push(...next.data);
      nextUrl = next.linkNext;
      pagesFetched += 1;
    }

    return {
      url,
      items: all,
      notModified: false,
      etag: pagesFetched === 1 && !nextUrl ? first.etag : undefined,
      complete: !nextUrl,
      startedAt: first.startedAt,
    };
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

  /** Native GitHub Issue Types for an organization (works with existing Issues read permission) */
  async listOrgIssueTypes(org: string, token: string): Promise<GitHubIssueType[]> {
    try {
      const { data } = await ghRequest<Record<string, unknown>[]>(
        `/orgs/${encodeURIComponent(org)}/issue-types`,
        token
      );
      return (data ?? [])
        .filter((t) => Boolean(t && t.name) && t.is_enabled !== false)
        .map((t) => ({
          id: `${org.toLowerCase()}::${String(t.name).toLowerCase()}`,
          githubId: typeof t.id === 'number' ? t.id : undefined,
          nodeId: typeof t.node_id === 'string' ? t.node_id : undefined,
          ownerLogin: org,
          name: String(t.name),
          description: t.description ? String(t.description) : undefined,
          color: t.color ? String(t.color) : undefined,
          isEnabled: t.is_enabled !== false,
        }));
    } catch {
      return [];
    }
  },

  /** Native GitHub Issue Fields definitions for an organization (2026-03-10 API) */
  async listOrgIssueFields(
    org: string,
    token: string
  ): Promise<{ fields: GitHubIssueFieldDef[]; forbidden: boolean }> {
    try {
      const { data } = await ghRequest<Record<string, unknown>[]>(
        `/orgs/${encodeURIComponent(org)}/issue-fields`,
        token,
        { apiVersion: '2026-03-10' }
      );
      const fields: GitHubIssueFieldDef[] = (data ?? [])
        .filter((f) => Boolean(f && typeof f.id === 'number' && f.name))
        .map((f) => ({
          id: `${org.toLowerCase()}::${Number(f.id)}`,
          fieldId: Number(f.id),
          nodeId: typeof f.node_id === 'string' ? f.node_id : undefined,
          ownerLogin: org,
          ownerType: 'Organization' as const,
          name: String(f.name),
          description: f.description ? String(f.description) : undefined,
          dataType: String(f.data_type ?? 'text') as IssueFieldDataType,
          options: Array.isArray(f.options)
            ? (f.options as Record<string, unknown>[])
                .filter((o) => Boolean(o && o.name))
                .map((o) => ({
                  id: Number(o.id ?? 0),
                  name: String(o.name),
                  description: o.description ? String(o.description) : undefined,
                  color: o.color ? String(o.color) : undefined,
                  priority: typeof o.priority === 'number' ? o.priority : undefined,
                }))
                .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
            : undefined,
        }));
      return { fields, forbidden: false };
    } catch (err) {
      if (err instanceof GitHubApiError && (err.status === 403 || err.status === 401)) {
        return { fields: [], forbidden: true };
      }
      return { fields: [], forbidden: false };
    }
  },

  /** Native GitHub Issue Fields definitions for the authenticated user account */
  async listUserIssueFields(
    ownerLogin: string,
    token: string
  ): Promise<{ fields: GitHubIssueFieldDef[]; forbidden: boolean }> {
    try {
      const { data } = await ghRequest<Record<string, unknown>[]>(`/user/issue-fields`, token, {
        apiVersion: '2026-03-10',
      });
      const fields: GitHubIssueFieldDef[] = (data ?? [])
        .filter((f) => Boolean(f && typeof f.id === 'number' && f.name))
        .map((f) => ({
          id: `${ownerLogin.toLowerCase()}::${Number(f.id)}`,
          fieldId: Number(f.id),
          nodeId: typeof f.node_id === 'string' ? f.node_id : undefined,
          ownerLogin,
          ownerType: 'User' as const,
          name: String(f.name),
          description: f.description ? String(f.description) : undefined,
          dataType: String(f.data_type ?? 'text') as IssueFieldDataType,
          options: Array.isArray(f.options)
            ? (f.options as Record<string, unknown>[])
                .filter((o) => Boolean(o && o.name))
                .map((o) => ({
                  id: Number(o.id ?? 0),
                  name: String(o.name),
                  description: o.description ? String(o.description) : undefined,
                  color: o.color ? String(o.color) : undefined,
                  priority: typeof o.priority === 'number' ? o.priority : undefined,
                }))
                .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
            : undefined,
        }));
      return { fields, forbidden: false };
    } catch (err) {
      if (err instanceof GitHubApiError && (err.status === 403 || err.status === 401)) {
        return { fields: [], forbidden: true };
      }
      return { fields: [], forbidden: false };
    }
  },

  /** Fetch native Issue Field values for a single issue (conditional ETag, 0-cost 304) */
  async getIssueFieldValuesConditional(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    values: IssueFieldValueEntry[];
    notModified: boolean;
    etag?: string;
    startedAt: number;
  }> {
    const url = `${API_BASE}/repos/${owner}/${repo}/issues/${number}/issue-field-values`;
    const res = await ghRequest<Record<string, unknown>[]>(url, token, {
      etag: options.etag,
      signal: options.signal,
      apiVersion: '2026-03-10',
    });
    if (res.notModified) {
      return { url, values: [], notModified: true, etag: res.etag, startedAt: res.startedAt };
    }
    const values = mapRawIssueFieldValues(res.data ?? []);
    return { url, values, notModified: false, etag: res.etag, startedAt: res.startedAt };
  },

  /** Replace all native Issue Field values on a single issue (2026-03-10 API) */
  async setIssueFieldValues(
    owner: string,
    repo: string,
    number: number,
    token: string,
    entries: { field_id: number; value: string | number | string[] }[]
  ): Promise<Record<string, unknown>[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/issues/${number}/issue-field-values`,
      token,
      {
        method: 'POST',
        apiVersion: '2026-03-10',
        body: { issue_field_values: entries },
      }
    );
    return data ?? [];
  },

  /** Conditional ETag list of Pull Requests for a repository (state=all, sorted by updated desc) */
  async listPullRequestsConditional(
    owner: string,
    repo: string,
    token: string,
    options: { etag?: string; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    pulls: Record<string, unknown>[];
    notModified: boolean;
    forbidden: boolean;
    etag?: string;
    startedAt: number;
  }> {
    const url = `${API_BASE}/repos/${owner}/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=50`;
    try {
      const res = await ghRequest<Record<string, unknown>[]>(url, token, {
        etag: options.etag,
        signal: options.signal,
      });
      if (res.notModified) {
        return {
          url,
          pulls: [],
          notModified: true,
          forbidden: false,
          etag: res.etag,
          startedAt: res.startedAt,
        };
      }
      return {
        url,
        pulls: res.data ?? [],
        notModified: false,
        forbidden: false,
        etag: res.etag,
        startedAt: res.startedAt,
      };
    } catch (err) {
      if (err instanceof GitHubApiError && (err.status === 403 || err.status === 401)) {
        return {
          url,
          pulls: [],
          notModified: false,
          forbidden: true,
          startedAt: Date.now(),
        };
      }
      throw err;
    }
  },

  /** Conditional ETag fetch of a single Pull Request (includes additions/deletions/changed_files/commits) */
  async getPullRequestConditional(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { etag?: string; signal?: AbortSignal } = {}
  ): Promise<{
    url: string;
    pull: Record<string, unknown> | null;
    notModified: boolean;
    etag?: string;
    startedAt: number;
  }> {
    const url = `${API_BASE}/repos/${owner}/${repo}/pulls/${number}`;
    const res = await ghRequest<Record<string, unknown>>(url, token, {
      etag: options.etag,
      signal: options.signal,
    });
    return {
      url,
      pull: res.data,
      notModified: res.notModified,
      etag: res.etag,
      startedAt: res.startedAt,
    };
  },

  /** Fetch reviews (APPROVED, CHANGES_REQUESTED, COMMENTED) for a Pull Request */
  async listPullReviews(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<Record<string, unknown>[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/pulls/${number}/reviews?per_page=100`,
      token,
      { signal: options.signal }
    );
    return data ?? [];
  },

  /** Fetch inline diff review comments for a Pull Request */
  async listPullReviewComments(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<Record<string, unknown>[]> {
    const { data } = await ghRequest<Record<string, unknown>[]>(
      `/repos/${owner}/${repo}/pulls/${number}/comments?per_page=100`,
      token,
      { signal: options.signal }
    );
    return data ?? [];
  },

  /**
   * Fetch GitHub repository Contents metadata (single file or directory listing) with ETag support.
   * Strictly rejects path traversal (`.` / `..`) and asserts the resolved pathname stays inside
   * `/repos/{owner}/{repo}/contents` before attaching credentials.
   */
  async getRepoContentMeta(
    owner: string,
    repo: string,
    filePath: string,
    token: string,
    options: { ref?: string; etag?: string; signal?: AbortSignal; skipGlobalBudget?: boolean } = {}
  ): Promise<
    | { kind: 'not_modified'; etag?: string }
    | { kind: 'forbidden'; status: number; message: string; isRateLimit?: boolean }
    | {
        kind: 'file';
        name: string;
        path: string;
        sha: string;
        size: number;
        contentText?: string;
        etag?: string;
      }
    | {
        kind: 'dir';
        path: string;
        entries: { name: string; path: string; sha: string; size: number; type: string }[];
        etag?: string;
      }
  > {
    const validated = validateRepoContentsTarget(owner, repo, filePath);
    if (!validated) {
      throw new GitHubApiError('Invalid repository owner, name, or file path.', 400);
    }
    const { encodedOwner, encodedRepo, encodedPath, cleanPath } = validated;
    const refQuery = options.ref ? `?ref=${encodeURIComponent(options.ref)}` : '';
    const url = `${API_BASE}/repos/${encodedOwner}/${encodedRepo}/contents${encodedPath ? `/${encodedPath}` : ''}${refQuery}`;
    assertRepoApiPathname(url, `/repos/${encodedOwner}/${encodedRepo}/contents`);

    try {
      const res = await ghRequest<Record<string, unknown> | Record<string, unknown>[]>(url, token, {
        etag: options.etag,
        signal: options.signal,
        skipGlobalBudget: options.skipGlobalBudget,
      });
      if (res.notModified) {
        return { kind: 'not_modified', etag: res.etag };
      }
      if (Array.isArray(res.data)) {
        return {
          kind: 'dir',
          path: cleanPath,
          entries: res.data.map((item) => ({
            name: String(item.name ?? ''),
            path: String(item.path ?? ''),
            sha: String(item.sha ?? ''),
            size: Number(item.size ?? 0),
            type: String(item.type ?? 'file'),
          })),
          etag: res.etag,
        };
      }
      const obj = res.data ?? {};
      let contentText: string | undefined;
      if (obj.encoding === 'base64' && typeof obj.content === 'string') {
        contentText = decodeBase64Utf8(obj.content);
      }
      return {
        kind: 'file',
        name: String(obj.name ?? cleanPath.split('/').pop() ?? ''),
        path: String(obj.path ?? cleanPath),
        sha: String(obj.sha ?? ''),
        size: Number(obj.size ?? 0),
        contentText,
        etag: res.etag,
      };
    } catch (err) {
      if (err instanceof GitHubApiError) {
        if (err.isRateLimit) {
          throw err;
        }
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          return { kind: 'forbidden', status: err.status, message: err.message };
        }
      }
      throw err;
    }
  },

  /**
   * Fetch an immutable Git blob directly by its 40-char SHA (`GET /repos/{owner}/{repo}/git/blobs/{sha}`)
   * using `Accept: application/vnd.github.raw+json`.
   * Guarantees content-addressed cache integrity (a concurrent push to the branch can never poison a SHA),
   * enforces a strict streaming byte cap (default 15 MB), and avoids polluting the main OAuth rate budget
   * when `skipGlobalBudget` is set for a dedicated data-repo PAT.
   */
  async getRepoGitBlob(
    owner: string,
    repo: string,
    sha: string,
    token: string,
    options: {
      signal?: AbortSignal;
      timeoutMs?: number;
      maxBytes?: number;
      skipGlobalBudget?: boolean;
    } = {}
  ): Promise<
    | { ok: true; text: string; byteLength: number }
    | { ok: false; status: number; message: string; isRateLimit?: boolean }
  > {
    if (!isSafeRepoSegment(owner) || !isSafeRepoSegment(repo) || !/^[0-9a-f]{40}$/i.test(sha)) {
      return { ok: false, status: 400, message: 'Invalid repository or Git blob SHA.' };
    }
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    const url = `${API_BASE}/repos/${encodedOwner}/${encodedRepo}/git/blobs/${sha.toLowerCase()}`;
    if (!isTrustedGitHubApiUrl(url)) {
      return { ok: false, status: 400, message: 'Untrusted GitHub URL.' };
    }
    assertRepoApiPathname(url, `/repos/${encodedOwner}/${encodedRepo}/git/blobs/`);

    return fetchGitHubRawText(url, token, options);
  },

  /**
   * Fetch raw UTF-8 text of a file from GitHub Contents API (`Accept: application/vnd.github.raw+json`).
   * Strictly rejects path traversal and enforces a streaming byte cap.
   */
  async getRepoRawBlob(
    owner: string,
    repo: string,
    filePath: string,
    token: string,
    options: {
      ref?: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      maxBytes?: number;
      skipGlobalBudget?: boolean;
    } = {}
  ): Promise<
    | { ok: true; text: string; byteLength: number }
    | { ok: false; status: number; message: string; isRateLimit?: boolean }
  > {
    const validated = validateRepoContentsTarget(owner, repo, filePath);
    if (!validated || !validated.encodedPath) {
      return { ok: false, status: 400, message: 'Invalid repository owner, name, or file path.' };
    }
    const { encodedOwner, encodedRepo, encodedPath } = validated;
    const refQuery = options.ref ? `?ref=${encodeURIComponent(options.ref)}` : '';
    const url = `${API_BASE}/repos/${encodedOwner}/${encodedRepo}/contents/${encodedPath}${refQuery}`;
    if (!isTrustedGitHubApiUrl(url)) {
      return { ok: false, status: 400, message: 'Untrusted GitHub URL.' };
    }
    assertRepoApiPathname(url, `/repos/${encodedOwner}/${encodedRepo}/contents/`);

    return fetchGitHubRawText(url, token, options);
  },
};

const SAFE_REPO_SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
const DEFAULT_MAX_RAW_BLOB_BYTES = 15 * 1024 * 1024; // 15 MB per report data file

export function isSafeRepoSegment(segment: string): boolean {
  return SAFE_REPO_SEGMENT_RE.test(segment);
}

export function validateRepoContentsTarget(
  owner: string,
  repo: string,
  filePath: string
): { encodedOwner: string; encodedRepo: string; encodedPath: string; cleanPath: string } | null {
  if (!isSafeRepoSegment(owner) || !isSafeRepoSegment(repo)) return null;
  if (filePath.includes('\\') || filePath.includes('\0')) return null;
  const cleanPath = filePath.replace(/^\/+|\/+$/g, '');
  if (cleanPath) {
    const segments = cleanPath.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..') return null;
      // Also guard against pre-encoded dot segments like `%2e%2e`
      try {
        const decoded = decodeURIComponent(seg);
        if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
          return null;
        }
      } catch {
        return null;
      }
    }
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    const encodedPath = segments.map((s) => encodeURIComponent(s)).join('/');
    return { encodedOwner, encodedRepo, encodedPath, cleanPath };
  }
  return {
    encodedOwner: encodeURIComponent(owner),
    encodedRepo: encodeURIComponent(repo),
    encodedPath: '',
    cleanPath: '',
  };
}

function assertRepoApiPathname(rawUrl: string, expectedPrefix: string): void {
  const parsed = new URL(rawUrl);
  if (parsed.origin !== API_BASE || !parsed.pathname.startsWith(expectedPrefix)) {
    throw new GitHubApiError('Refusing to send GitHub credentials outside the target repository path.', 400);
  }
}

async function fetchGitHubRawText(
  url: string,
  token: string,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    maxBytes?: number;
    skipGlobalBudget?: boolean;
  } = {}
): Promise<
  | { ok: true; text: string; byteLength: number }
  | { ok: false; status: number; message: string; isRateLimit?: boolean }
> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_RAW_BLOB_BYTES;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.raw+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return requestGovernor.runRead(async () => {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    }
    const timeoutHandle = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        headers,
        signal: controller.signal,
      });
      if (!options.skipGlobalBudget) {
        requestGovernor.observeHeaders('core', res.headers, { isMutation: false });
      }
      if (!res.ok) {
        let message = `GitHub API error (${res.status})`;
        try {
          const errJson = (await res.json()) as { message?: string };
          if (errJson.message) message = errJson.message;
        } catch {
          // ignore
        }
        const remainingHeader = res.headers.get('x-ratelimit-remaining');
        const isRateLimit =
          res.status === 429 ||
          (res.status === 403 &&
            (remainingHeader === '0' ||
              res.headers.has('retry-after') ||
              isPrimaryRateLimitMessage(message) ||
              isSecondaryRateLimitMessage(message)));
        if (isRateLimit && !options.skipGlobalBudget) {
          requestGovernor.recordRateLimitHit({
            resource: 'core',
            status: res.status,
            headers: res.headers,
            message,
          });
        }
        return { ok: false as const, status: res.status, message, isRateLimit };
      }

      if (!options.skipGlobalBudget) {
        requestGovernor.recordSuccess('core');
      }

      const contentLength = Number(res.headers.get('content-length') ?? '0');
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        return {
          ok: false as const,
          status: 413,
          message: `Report data file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
        };
      }

      if (!res.body) {
        const text = await res.text();
        const byteLength = new TextEncoder().encode(text).byteLength;
        if (byteLength > maxBytes) {
          return {
            ok: false as const,
            status: 413,
            message: `Report data file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
          };
        }
        return { ok: true as const, text, byteLength };
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return {
              ok: false as const,
              status: 413,
              message: `Report data file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
            };
          }
          chunks.push(value);
        }
      }
      const combined = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        combined.set(c, offset);
        offset += c.byteLength;
      }
      const text = new TextDecoder('utf-8').decode(combined);
      return { ok: true as const, text, byteLength: total };
    } finally {
      clearTimeout(timeoutHandle);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
    }
  });
}

function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}
