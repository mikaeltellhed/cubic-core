import type {
  GitHubDiscussion,
  GitHubDiscussionCategory,
  GitHubDiscussionComment,
  GitHubIssue,
  GitHubProject,
  GitHubProjectItem,
  LinkedPullRequest,
  ProjectFieldDef,
  ProjectFieldOption,
  ProjectIterationOption,
} from '../types/github';
import { emptyReactions } from '../types/github';
import { parseReportMarkdown } from './reports/parser';
import {
  isPrimaryRateLimitMessage,
  isSecondaryRateLimitMessage,
  requestGovernor,
} from './sync/governor';

const API_ORIGIN = 'https://api.github.com';
export const GITHUB_GRAPHQL_ENDPOINT = `${API_ORIGIN}/graphql`;

export type GraphqlErrorCode =
  | 'INSUFFICIENT_SCOPES'
  | 'FORBIDDEN'
  | 'UNAUTHORIZED'
  | 'RATE_LIMITED'
  | 'UNTRUSTED_URL'
  | 'GRAPHQL_ERROR'
  | 'NETWORK_ERROR';

export class GitHubGraphqlError extends Error {
  code: GraphqlErrorCode;
  status?: number;
  retryAfterMs?: number;

  constructor(
    message: string,
    code: GraphqlErrorCode,
    status?: number,
    retryAfterMs?: number
  ) {
    super(message);
    this.name = 'GitHubGraphqlError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isTrustedGraphqlEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === API_ORIGIN && parsed.pathname === '/graphql';
  } catch {
    return false;
  }
}

interface RawGraphqlError {
  type?: string;
  message?: string;
}

function classifyGraphqlErrors(errors: RawGraphqlError[]): GraphqlErrorCode {
  for (const err of errors) {
    const type = (err.type ?? '').toUpperCase();
    const msg = (err.message ?? '').toLowerCase();
    if (
      type === 'RATE_LIMITED' ||
      isPrimaryRateLimitMessage(msg) ||
      isSecondaryRateLimitMessage(msg)
    ) {
      return 'RATE_LIMITED';
    }
    if (
      type === 'INSUFFICIENT_SCOPES' ||
      msg.includes('insufficient_scopes') ||
      msg.includes('read:project') ||
      msg.includes('project scope')
    ) {
      return 'INSUFFICIENT_SCOPES';
    }
    if (
      type === 'FORBIDDEN' ||
      msg.includes('resource not accessible') ||
      msg.includes('forbidden') ||
      msg.includes('organization has not granted')
    ) {
      return 'FORBIDDEN';
    }
  }
  return 'GRAPHQL_ERROR';
}

export async function graphqlRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  token: string,
  endpoint = GITHUB_GRAPHQL_ENDPOINT,
  options: {
    signal?: AbortSignal;
    isMutation?: boolean;
    onPartialErrors?: (errors: { type?: string; message?: string }[]) => void;
  } = {}
): Promise<T> {
  if (!isTrustedGraphqlEndpoint(endpoint)) {
    throw new GitHubGraphqlError(
      'Refusing to send GitHub credentials to an untrusted GraphQL endpoint.',
      'UNTRUSTED_URL',
      400
    );
  }
  if (!token) {
    throw new GitHubGraphqlError('Sign in with GitHub to access GitHub Projects v2.', 'UNAUTHORIZED', 401);
  }

  const isMutation = options.isMutation ?? query.trimStart().startsWith('mutation');

  const exec = async (): Promise<T> => {
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
        signal: options.signal,
      });
    } catch (err) {
      throw new GitHubGraphqlError(
        err instanceof Error ? err.message : 'Network error calling GitHub GraphQL API',
        'NETWORK_ERROR'
      );
    }

    requestGovernor.observeHeaders('graphql', res.headers, { isMutation });

    const body = (await res.json().catch(() => null)) as {
      data?: T & { rateLimit?: { limit?: number; remaining?: number; resetAt?: string; cost?: number } };
      errors?: RawGraphqlError[];
      message?: string;
    } | null;

    if (body?.data && typeof body.data === 'object' && 'rateLimit' in body.data) {
      requestGovernor.observeGraphqlRateLimit(body.data.rateLimit);
    }

    if (res.status === 401) {
      throw new GitHubGraphqlError('GitHub session expired. Please sign in again.', 'UNAUTHORIZED', 401);
    }

    const remainingHeader = res.headers.get('x-ratelimit-remaining');
    const isHttpRateLimit =
      res.status === 429 ||
      (res.status === 403 &&
        (remainingHeader === '0' ||
          res.headers.has('retry-after') ||
          isPrimaryRateLimitMessage(body?.message ?? '') ||
          isSecondaryRateLimitMessage(body?.message ?? '')));

    if (isHttpRateLimit) {
      const hit = requestGovernor.recordRateLimitHit({
        resource: 'graphql',
        status: res.status,
        headers: res.headers,
        message: body?.message ?? 'GitHub GraphQL rate limit exceeded.',
        isGraphqlRateLimited: remainingHeader === '0',
      });
      throw new GitHubGraphqlError(
        body?.message ?? 'GitHub GraphQL rate limit reached. Pausing automatic sync.',
        'RATE_LIMITED',
        res.status,
        Math.max(1000, hit.pausedUntil - Date.now())
      );
    }

    if (res.status === 403) {
      throw new GitHubGraphqlError(
        body?.message ?? 'Insufficient GitHub permissions for this GraphQL request.',
        'FORBIDDEN',
        403
      );
    }

    if (!res.ok) {
      throw new GitHubGraphqlError(
        body?.message ?? `GitHub GraphQL error (${res.status})`,
        'GRAPHQL_ERROR',
        res.status
      );
    }

    if (body?.errors?.length) {
      const code = classifyGraphqlErrors(body.errors);
      if (code === 'RATE_LIMITED') {
        const hit = requestGovernor.recordRateLimitHit({
          resource: 'graphql',
          status: res.status,
          headers: res.headers,
          message: body.errors[0]?.message ?? 'GraphQL rate limit exceeded.',
          isGraphqlRateLimited: true,
        });
        throw new GitHubGraphqlError(
          body.errors[0]?.message ?? 'GitHub GraphQL rate limit reached.',
          'RATE_LIMITED',
          res.status,
          Math.max(1000, hit.pausedUntil - Date.now())
        );
      }
      if (!body.data || isMutation) {
        const rawMsg = body.errors[0]?.message ?? 'GitHub GraphQL request failed.';
        const message =
          code === 'INSUFFICIENT_SCOPES'
            ? `${rawMsg} — Grant the required repository/organization permissions on GitHub.`
            : rawMsg;
        throw new GitHubGraphqlError(message, code, code === 'FORBIDDEN' || code === 'INSUFFICIENT_SCOPES' ? 403 : res.status);
      }
      if (code === 'INSUFFICIENT_SCOPES') {
        throw new GitHubGraphqlError(
          body.errors[0]?.message ?? 'Insufficient GitHub permissions for this GraphQL request.',
          'INSUFFICIENT_SCOPES',
          403
        );
      }
      options.onPartialErrors?.(body.errors);
    }

    if (!body?.data) {
      throw new GitHubGraphqlError('Empty response from GitHub GraphQL API.', 'GRAPHQL_ERROR', res.status);
    }
    requestGovernor.recordSuccess('graphql');
    return body.data;
  };

  return isMutation ? exec() : requestGovernor.runRead(exec);
}

const PROJECT_METADATA_FRAGMENT = `
  id
  number
  title
  shortDescription
  readme
  closed
  url
  updatedAt
  owner {
    __typename
    ... on Organization { id login avatarUrl }
    ... on User { id login avatarUrl }
  }
  fields(first: 30) {
    nodes {
      __typename
      ... on ProjectV2SingleSelectField {
        id
        name
        dataType
        options { id name color description }
      }
      ... on ProjectV2Field {
        id
        name
        dataType
      }
      ... on ProjectV2IterationField {
        id
        name
        dataType
        configuration {
          iterations { id title startDate duration }
        }
      }
    }
  }
`;

const PROJECT_FIELDS_FRAGMENT = `
  ${PROJECT_METADATA_FRAGMENT}
  items { totalCount }
`;

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapRawField(raw: any): ProjectFieldDef | null {
  if (!raw || !raw.id || !raw.name) return null;
  if (raw.__typename === 'ProjectV2SingleSelectField') {
    const options: ProjectFieldOption[] = Array.isArray(raw.options)
      ? raw.options.map((o: any) => ({
          id: String(o.id),
          name: String(o.name),
          color: o.color ? String(o.color) : undefined,
          description: o.description ? String(o.description) : undefined,
        }))
      : [];
    return { id: String(raw.id), name: String(raw.name), dataType: 'SINGLE_SELECT', options };
  }
  if (raw.__typename === 'ProjectV2IterationField') {
    const iterations: ProjectIterationOption[] = Array.isArray(raw.configuration?.iterations)
      ? raw.configuration.iterations.map((it: any) => ({
          id: String(it.id),
          title: String(it.title),
          startDate: String(it.startDate ?? ''),
          duration: Number(it.duration ?? 14),
        }))
      : [];
    return { id: String(raw.id), name: String(raw.name), dataType: 'ITERATION', iterations };
  }
  const dt = String(raw.dataType ?? 'OTHER').toUpperCase();
  const dataType: ProjectFieldDef['dataType'] =
    dt === 'DATE' || dt === 'TEXT' || dt === 'NUMBER' ? dt : 'OTHER';
  return { id: String(raw.id), name: String(raw.name), dataType };
}

export function mapRawProject(raw: any, now = new Date().toISOString()): GitHubProject | null {
  if (!raw || !raw.id) return null;
  const owner = raw.owner ?? {};
  const ownerType = owner.__typename === 'Organization' ? 'Organization' : 'User';
  const fields: ProjectFieldDef[] = Array.isArray(raw.fields?.nodes)
    ? raw.fields.nodes.map(mapRawField).filter((f: ProjectFieldDef | null): f is ProjectFieldDef => f !== null)
    : [];

  return {
    id: String(raw.id),
    number: Number(raw.number ?? 0),
    ownerLogin: String(owner.login ?? ''),
    ownerType,
    ownerId: String(owner.id ?? ''),
    ownerAvatarUrl: owner.avatarUrl ? String(owner.avatarUrl) : undefined,
    title: String(raw.title ?? 'Untitled project'),
    shortDescription: String(raw.shortDescription ?? ''),
    readme: String(raw.readme ?? ''),
    closed: Boolean(raw.closed),
    url: String(raw.url ?? 'https://github.com'),
    fields,
    totalItemsCount: Number(raw.items?.totalCount ?? 0),
    updatedAt: String(raw.updatedAt ?? now),
    lastSyncedAt: now,
    syncStatus: 'synced',
  };
}

function mapProjectItemNode(
  projectId: string,
  node: any
): { item: GitHubProjectItem; issueStub?: GitHubIssue } | null {
  const content = node?.content;
  if (!content || content.__typename !== 'Issue' || !content.repository?.nameWithOwner) {
    return null;
  }

  const repoFullName = String(content.repository.nameWithOwner);
  const issueNumber = Number(content.number);
  const issueKey = `${repoFullName}#${issueNumber}`;

  const fieldValues: Record<string, string> = {};
  let statusValue: string | null = null;
  let statusOptionId: string | null = null;
  let priorityValue: string | null = null;
  let priorityOptionId: string | null = null;
  let startDate: string | null = null;
  let targetDate: string | null = null;
  let iterationTitle: string | null = null;
  let iterationId: string | null = null;

  const fvNodes = Array.isArray(node.fieldValues?.nodes) ? node.fieldValues.nodes : [];
  for (const fv of fvNodes) {
    const fieldName = fv?.field?.name ? String(fv.field.name) : '';
    if (!fieldName) continue;
    const lower = fieldName.toLowerCase();

    if (fv.__typename === 'ProjectV2ItemFieldSingleSelectValue') {
      const val = fv.name ? String(fv.name) : '';
      if (val) fieldValues[fieldName] = val;
      if (lower === 'status') {
        statusValue = val || null;
        statusOptionId = fv.optionId ? String(fv.optionId) : null;
      } else if (lower === 'priority') {
        priorityValue = val || null;
        priorityOptionId = fv.optionId ? String(fv.optionId) : null;
      }
    } else if (fv.__typename === 'ProjectV2ItemFieldDateValue') {
      const val = fv.date ? String(fv.date) : '';
      if (val) fieldValues[fieldName] = val;
      if (lower.includes('target') || lower.includes('due') || lower.includes('end')) {
        targetDate = val || null;
      } else if (lower.includes('start')) {
        startDate = val || null;
      } else if (!targetDate && val) {
        targetDate = val;
      }
    } else if (fv.__typename === 'ProjectV2ItemFieldIterationValue') {
      const title = fv.title ? String(fv.title) : '';
      if (title) fieldValues[fieldName] = title;
      iterationTitle = title || null;
      iterationId = fv.iterationId ? String(fv.iterationId) : null;
    } else if (fv.__typename === 'ProjectV2ItemFieldTextValue' && fv.text) {
      fieldValues[fieldName] = String(fv.text);
    } else if (fv.__typename === 'ProjectV2ItemFieldNumberValue' && typeof fv.number === 'number') {
      fieldValues[fieldName] = String(fv.number);
    }
  }

  const item: GitHubProjectItem = {
    id: String(node.id),
    projectId,
    issueKey,
    issueNodeId: content.id ? String(content.id) : undefined,
    repoFullName,
    issueNumber,
    statusValue,
    statusOptionId,
    priorityValue,
    priorityOptionId,
    startDate,
    targetDate,
    iterationTitle,
    iterationId,
    fieldValues,
    updatedAt: String(node.updatedAt ?? content.updatedAt ?? new Date().toISOString()),
    syncStatus: 'synced',
  };

  const state = String(content.state ?? 'OPEN').toLowerCase() === 'closed' ? 'closed' : 'open';
  const rawReason = content.stateReason ? String(content.stateReason).toLowerCase() : null;
  const state_reason =
    rawReason === 'completed' || rawReason === 'not_planned' || rawReason === 'reopened'
      ? rawReason
      : null;

  const author = content.author ?? {};
  const issueStub: GitHubIssue = {
    id: issueKey,
    githubId: typeof content.databaseId === 'number' ? content.databaseId : undefined,
    nodeId: content.id ? String(content.id) : undefined,
    repoFullName,
    number: issueNumber,
    title: String(content.title ?? ''),
    body: String(content.body ?? ''),
    state,
    state_reason,
    locked: Boolean(content.locked),
    active_lock_reason: null,
    user: {
      id: 0,
      login: String(author.login ?? 'ghost'),
      avatar_url: String(author.avatarUrl ?? ''),
      html_url: String(author.url ?? 'https://github.com/ghost'),
    },
    assignees: Array.isArray(content.assignees?.nodes)
      ? content.assignees.nodes.map((u: any) => ({
          id: Number(u.databaseId ?? 0),
          login: String(u.login ?? 'ghost'),
          name: u.name ? String(u.name) : undefined,
          avatar_url: String(u.avatarUrl ?? ''),
          html_url: String(u.url ?? `https://github.com/${u.login ?? 'ghost'}`),
        }))
      : [],
    labels: Array.isArray(content.labels?.nodes)
      ? content.labels.nodes.map((l: any) => String(l.name))
      : [],
    milestoneNumber: content.milestone ? Number(content.milestone.number) : null,
    commentsCount: Number(content.comments?.totalCount ?? 0),
    reactions: emptyReactions(),
    created_at: String(content.createdAt ?? new Date().toISOString()),
    updated_at: String(content.updatedAt ?? new Date().toISOString()),
    closed_at: content.closedAt ? String(content.closedAt) : null,
    html_url: String(content.url ?? `https://github.com/${repoFullName}/issues/${issueNumber}`),
    syncStatus: 'synced',
    localUpdatedAt: String(content.updatedAt ?? new Date().toISOString()),
  };

  return { item, issueStub };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const githubGraphql = {
  async fetchProjects(params: {
    token: string;
    orgLogins: string[];
    repoFullNames: string[];
  }): Promise<{
    projects: GitHubProject[];
    viewerNodeId?: string;
    ownerNodeIds: Record<string, { id: string; type: 'Organization' | 'User' }>;
  }> {
    const projectMap = new Map<string, GitHubProject>();
    const ownerNodeIds: Record<string, { id: string; type: 'Organization' | 'User' }> = {};
    let viewerNodeId: string | undefined;
    let viewerLogin = '';

    // 1. Viewer projects
    const viewerQuery = `
      query ViewerProjects {
        viewer {
          id
          login
          projectsV2(first: 25, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes { ${PROJECT_FIELDS_FRAGMENT} }
          }
        }
      }
    `;
    const viewerData = await graphqlRequest<{
      viewer?: { id: string; login: string; projectsV2?: { nodes: unknown[] } };
    }>(viewerQuery, {}, params.token);

    if (viewerData.viewer) {
      viewerNodeId = viewerData.viewer.id;
      viewerLogin = viewerData.viewer.login;
      ownerNodeIds[viewerLogin.toLowerCase()] = { id: viewerData.viewer.id, type: 'User' };
      for (const raw of viewerData.viewer.projectsV2?.nodes ?? []) {
        const mapped = mapRawProject(raw);
        if (mapped) projectMap.set(mapped.id, mapped);
      }
    }

    // 2. Organization projects for connected repositories
    const uniqueOrgs = Array.from(
      new Set(
        params.orgLogins
          .map((o) => o.trim())
          .filter((o) => o && o.toLowerCase() !== viewerLogin.toLowerCase())
      )
    );

    const orgQuery = `
      query OrgProjects($org: String!) {
        organization(login: $org) {
          id
          login
          projectsV2(first: 25, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes { ${PROJECT_FIELDS_FRAGMENT} }
          }
        }
      }
    `;

    for (const org of uniqueOrgs) {
      try {
        const orgData = await graphqlRequest<{
          organization?: { id: string; login: string; projectsV2?: { nodes: unknown[] } };
        }>(orgQuery, { org }, params.token);
        if (orgData.organization) {
          ownerNodeIds[orgData.organization.login.toLowerCase()] = {
            id: orgData.organization.id,
            type: 'Organization',
          };
          for (const raw of orgData.organization.projectsV2?.nodes ?? []) {
            const mapped = mapRawProject(raw);
            if (mapped) projectMap.set(mapped.id, mapped);
          }
        }
      } catch (err) {
        if (err instanceof GitHubGraphqlError && err.code === 'INSUFFICIENT_SCOPES') {
          throw err;
        }
        // Individual owner may be a personal user rather than an org — ignore
      }
    }

    // 3. Repository-linked projects (catches projects linked directly to connected repos)
    const repoQuery = `
      query RepoProjects($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) {
          projectsV2(first: 15) {
            nodes { ${PROJECT_FIELDS_FRAGMENT} }
          }
        }
      }
    `;

    for (const fullName of params.repoFullNames.slice(0, 10)) {
      const [owner, name] = fullName.split('/');
      if (!owner || !name) continue;
      try {
        const repoData = await graphqlRequest<{
          repository?: { projectsV2?: { nodes: unknown[] } };
        }>(repoQuery, { owner, name }, params.token);
        for (const raw of repoData.repository?.projectsV2?.nodes ?? []) {
          const mapped = mapRawProject(raw);
          if (mapped) projectMap.set(mapped.id, mapped);
        }
      } catch (err) {
        if (
          err instanceof GitHubGraphqlError &&
          (err.code === 'INSUFFICIENT_SCOPES' || err.code === 'RATE_LIMITED' || err.code === 'UNAUTHORIZED')
        ) {
          throw err;
        }
      }
    }

    return {
      projects: Array.from(projectMap.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      viewerNodeId,
      ownerNodeIds,
    };
  },

  async fetchProjectItems(
    projectId: string,
    token: string,
    maxPages = 5
  ): Promise<{
    items: GitHubProjectItem[];
    issueStubs: GitHubIssue[];
    projectMeta: Partial<GitHubProject> | null;
    totalCount: number;
    complete: boolean;
    partialErrors: boolean;
  }> {
    const query = `
      query ProjectItems($projectId: ID!, $after: String) {
        node(id: $projectId) {
          ... on ProjectV2 {
            ${PROJECT_METADATA_FRAGMENT}
            items(first: 100, after: $after) {
              totalCount
              pageInfo { hasNextPage endCursor }
              nodes {
                id
                updatedAt
                fieldValues(first: 25) {
                  nodes {
                    __typename
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      name
                      optionId
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldDateValue {
                      date
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldTextValue {
                      text
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldNumberValue {
                      number
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldIterationValue {
                      title
                      iterationId
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                  }
                }
                content {
                  __typename
                  ... on Issue {
                    id
                    databaseId
                    number
                    title
                    body
                    state
                    stateReason
                    locked
                    url
                    createdAt
                    updatedAt
                    closedAt
                    repository { nameWithOwner }
                    author { login avatarUrl url }
                    assignees(first: 10) {
                      nodes { databaseId login name avatarUrl url }
                    }
                    labels(first: 20) {
                      nodes { name color }
                    }
                    milestone { number }
                    comments { totalCount }
                  }
                }
              }
            }
          }
        }
        rateLimit { limit remaining resetAt cost }
      }
    `;

    const items: GitHubProjectItem[] = [];
    const issueStubs: GitHubIssue[] = [];
    let projectMeta: Partial<GitHubProject> | null = null;
    let totalCount = 0;
    let complete = false;
    let partialErrors = false;
    let after: string | null = null;
    let page = 0;

    while (page < maxPages) {
      const data: {
        node?: {
          id?: string;
          title?: string;
          shortDescription?: string | null;
          readme?: string | null;
          closed?: boolean;
          public?: boolean;
          updatedAt?: string;
          fields?: { nodes?: Record<string, unknown>[] };
          items?: {
            totalCount?: number;
            pageInfo?: { hasNextPage: boolean; endCursor: string | null };
            nodes?: unknown[];
          };
        };
      } = await graphqlRequest(
        query,
        { projectId, after },
        token,
        GITHUB_GRAPHQL_ENDPOINT,
        {
          onPartialErrors: () => {
            partialErrors = true;
          },
        }
      );

      if (page === 0 && data.node?.id) {
        const mappedProj = mapRawProject(data.node);
        if (mappedProj) {
          projectMeta = {
            title: mappedProj.title,
            shortDescription: mappedProj.shortDescription,
            readme: mappedProj.readme,
            closed: mappedProj.closed,
            updatedAt: mappedProj.updatedAt,
            fields: mappedProj.fields,
          };
        }
      }

      const connection = data.node?.items;
      if (typeof connection?.totalCount === 'number') {
        totalCount = connection.totalCount;
      }
      for (const node of connection?.nodes ?? []) {
        const mapped = mapProjectItemNode(projectId, node);
        if (mapped) {
          items.push(mapped.item);
          if (mapped.issueStub) issueStubs.push(mapped.issueStub);
        }
      }

      if (!connection?.pageInfo?.hasNextPage || !connection.pageInfo.endCursor) {
        complete = Boolean(connection);
        break;
      }
      after = connection.pageInfo.endCursor;
      page += 1;
    }

    return {
      items,
      issueStubs,
      projectMeta,
      totalCount: totalCount || items.length,
      complete,
      partialErrors,
    };
  },

  /**
   * 1-point GraphQL heartbeat for up to 50 background repositories.
   * Returns latest issue updatedAt & totalCount per repo so only changed repos trigger a REST probe.
   */
  async fetchReposHeartbeat(
    repos: { fullName: string; owner: string; name: string }[],
    token: string,
    signal?: AbortSignal
  ): Promise<{ fullName: string; totalCount: number; latestUpdatedAt: string | null }[]> {
    const batch = repos.slice(0, 50);
    if (batch.length === 0) return [];

    const varDecls: string[] = [];
    const selections: string[] = [];
    const variables: Record<string, unknown> = {};

    batch.forEach((r, idx) => {
      varDecls.push(`$o${idx}: String!`, `$n${idx}: String!`);
      variables[`o${idx}`] = r.owner;
      variables[`n${idx}`] = r.name;
      selections.push(
        `r${idx}: repository(owner: $o${idx}, name: $n${idx}) { issues(first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes { updatedAt } } }`
      );
    });

    const query = `query ReposHeartbeat(${varDecls.join(', ')}) { ${selections.join(' ')} rateLimit { limit remaining resetAt cost } }`;
    const data = await graphqlRequest<
      Record<string, { issues?: { totalCount?: number; nodes?: { updatedAt?: string }[] } } | null>
    >(query, variables, token, GITHUB_GRAPHQL_ENDPOINT, { signal });

    return batch.map((r, idx) => {
      const node = data[`r${idx}`];
      return {
        fullName: r.fullName,
        totalCount: Number(node?.issues?.totalCount ?? 0),
        latestUpdatedAt: node?.issues?.nodes?.[0]?.updatedAt ?? null,
      };
    });
  },

  /** 1-point targeted query for the open issue's Project v2 memberships */
  async fetchIssueProjectItems(
    issueNodeId: string,
    issueKey: string,
    repoFullName: string,
    issueNumber: number,
    token: string,
    signal?: AbortSignal
  ): Promise<{ items: GitHubProjectItem[]; discoveredProjectIds: string[] }> {
    const query = `
      query IssueProjects($id: ID!) {
        node(id: $id) {
          ... on Issue {
            projectItems(first: 20, includeArchived: false) {
              nodes {
                id
                updatedAt
                project { id }
                fieldValues(first: 25) {
                  nodes {
                    __typename
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      name
                      optionId
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldDateValue {
                      date
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldTextValue {
                      text
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldNumberValue {
                      number
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                    ... on ProjectV2ItemFieldIterationValue {
                      title
                      iterationId
                      field { ... on ProjectV2FieldCommon { name } }
                    }
                  }
                }
              }
            }
          }
        }
        rateLimit { limit remaining resetAt cost }
      }
    `;
    const data = await graphqlRequest<{
      node?: {
        projectItems?: {
          nodes?: {
            id: string;
            updatedAt: string;
            project?: { id: string };
            fieldValues?: { nodes?: Record<string, unknown>[] };
          }[];
        };
      };
    }>(query, { id: issueNodeId }, token, GITHUB_GRAPHQL_ENDPOINT, { signal });

    const items: GitHubProjectItem[] = [];
    const discoveredProjectIds: string[] = [];

    for (const node of data.node?.projectItems?.nodes ?? []) {
      const projectId = node.project?.id;
      if (!projectId) continue;
      discoveredProjectIds.push(projectId);

      const fieldValues: Record<string, string> = {};
      let statusValue: string | null = null;
      let statusOptionId: string | null = null;
      let priorityValue: string | null = null;
      let priorityOptionId: string | null = null;
      let targetDate: string | null = null;
      let startDate: string | null = null;
      let iterationTitle: string | null = null;
      let iterationId: string | null = null;

      for (const fv of node.fieldValues?.nodes ?? []) {
        const fieldName = String((fv.field as { name?: string } | undefined)?.name ?? '');
        if (!fieldName) continue;
        const lower = fieldName.toLowerCase();
        if (fv.__typename === 'ProjectV2ItemFieldSingleSelectValue') {
          const val = fv.name ? String(fv.name) : '';
          if (val) fieldValues[fieldName] = val;
          if (lower === 'status') {
            statusValue = val || null;
            statusOptionId = fv.optionId ? String(fv.optionId) : null;
          } else if (lower === 'priority') {
            priorityValue = val || null;
            priorityOptionId = fv.optionId ? String(fv.optionId) : null;
          }
        } else if (fv.__typename === 'ProjectV2ItemFieldDateValue' && fv.date) {
          const val = String(fv.date);
          fieldValues[fieldName] = val;
          if (lower.includes('start')) startDate = val;
          else targetDate = val;
        } else if (fv.__typename === 'ProjectV2ItemFieldTextValue' && fv.text != null) {
          fieldValues[fieldName] = String(fv.text);
        } else if (fv.__typename === 'ProjectV2ItemFieldNumberValue' && fv.number != null) {
          fieldValues[fieldName] = String(fv.number);
        } else if (fv.__typename === 'ProjectV2ItemFieldIterationValue' && fv.title) {
          iterationTitle = String(fv.title);
          iterationId = fv.iterationId ? String(fv.iterationId) : null;
          fieldValues[fieldName] = iterationTitle;
        }
      }

      items.push({
        id: node.id,
        projectId,
        issueKey,
        issueNodeId,
        repoFullName,
        issueNumber,
        statusValue,
        statusOptionId,
        priorityValue,
        priorityOptionId,
        startDate,
        targetDate,
        iterationTitle,
        iterationId,
        fieldValues,
        updatedAt: node.updatedAt,
        syncStatus: 'synced',
      });
    }

    return { items, discoveredProjectIds };
  },

  async createProjectV2(
    input: { ownerId: string; title: string },
    token: string
  ): Promise<GitHubProject> {
    const mutation = `
      mutation CreateProject($ownerId: ID!, $title: String!) {
        createProjectV2(input: { ownerId: $ownerId, title: $title }) {
          projectV2 { ${PROJECT_FIELDS_FRAGMENT} }
        }
      }
    `;
    const data = await graphqlRequest<{ createProjectV2?: { projectV2?: unknown } }>(
      mutation,
      { ownerId: input.ownerId, title: input.title },
      token
    );
    const mapped = mapRawProject(data.createProjectV2?.projectV2);
    if (!mapped) throw new GitHubGraphqlError('Failed to create GitHub Project.', 'GRAPHQL_ERROR');
    return mapped;
  },

  async updateProjectV2(
    input: {
      projectId: string;
      title?: string;
      shortDescription?: string;
      readme?: string;
      closed?: boolean;
    },
    token: string
  ): Promise<GitHubProject> {
    const mutation = `
      mutation UpdateProject($input: UpdateProjectV2Input!) {
        updateProjectV2(input: $input) {
          projectV2 { ${PROJECT_FIELDS_FRAGMENT} }
        }
      }
    `;
    const data = await graphqlRequest<{ updateProjectV2?: { projectV2?: unknown } }>(
      mutation,
      { input },
      token
    );
    const mapped = mapRawProject(data.updateProjectV2?.projectV2);
    if (!mapped) throw new GitHubGraphqlError('Failed to update GitHub Project.', 'GRAPHQL_ERROR');
    return mapped;
  },

  async addProjectV2ItemById(
    input: { projectId: string; contentId: string },
    token: string
  ): Promise<{ itemId: string }> {
    const mutation = `
      mutation AddProjectItem($projectId: ID!, $contentId: ID!) {
        addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
          item { id }
        }
      }
    `;
    const data = await graphqlRequest<{ addProjectV2ItemById?: { item?: { id: string } } }>(
      mutation,
      input,
      token
    );
    const itemId = data.addProjectV2ItemById?.item?.id;
    if (!itemId) {
      throw new GitHubGraphqlError('Failed to add issue to GitHub Project.', 'GRAPHQL_ERROR');
    }
    return { itemId };
  },

  async deleteProjectV2Item(
    input: { projectId: string; itemId: string },
    token: string
  ): Promise<void> {
    const mutation = `
      mutation DeleteProjectItem($projectId: ID!, $itemId: ID!) {
        deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
          deletedItemId
        }
      }
    `;
    await graphqlRequest(mutation, input, token);
  },

  async updateProjectV2ItemFieldValue(
    input: {
      projectId: string;
      itemId: string;
      fieldId: string;
      value:
        | { singleSelectOptionId: string }
        | { date: string }
        | { text: string }
        | { number: number }
        | { iterationId: string }
        | null;
    },
    token: string
  ): Promise<void> {
    if (input.value === null) {
      const clearMutation = `
        mutation ClearFieldValue($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
          clearProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId }) {
            projectV2Item { id }
          }
        }
      `;
      await graphqlRequest(
        clearMutation,
        { projectId: input.projectId, itemId: input.itemId, fieldId: input.fieldId },
        token
      );
      return;
    }

    const mutation = `
      mutation UpdateFieldValue($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: ProjectV2FieldValue!) {
        updateProjectV2ItemFieldValue(
          input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: $value }
        ) {
          projectV2Item { id }
        }
      }
    `;
    await graphqlRequest(mutation, input, token);
  },

  async resolveOwnerNodeId(
    login: string,
    token: string
  ): Promise<{ id: string; type: 'Organization' | 'User'; login: string } | null> {
    const query = `
      query ResolveOwner($login: String!) {
        repositoryOwner(login: $login) {
          __typename
          id
          login
        }
      }
    `;
    const data = await graphqlRequest<{
      repositoryOwner?: { __typename: string; id: string; login: string };
    }>(query, { login }, token);
    const owner = data.repositoryOwner;
    if (!owner?.id) return null;
    return {
      id: owner.id,
      type: owner.__typename === 'Organization' ? 'Organization' : 'User',
      login: owner.login,
    };
  },

  /**
   * 1-point batch GraphQL query fetching official GitHub linked pull requests
   * (`closedByPullRequestsReferences`) for the 100 most recently updated issues in a repo.
   * Requires `Pull requests: Read-only` on private repos; gracefully returns `forbidden: true` otherwise.
   */
  async fetchRepoLinkedPullRequests(
    owner: string,
    repo: string,
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ byIssueNumber: Map<number, LinkedPullRequest[]>; forbidden: boolean }> {
    const query = `
      query RepoLinkedPRs($owner: String!, $repo: String!) {
        repository(owner: $owner, name: $repo) {
          issues(first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes {
              number
              closedByPullRequestsReferences(first: 6, includeClosedPrs: true) {
                nodes {
                  number
                  title
                  state
                  isDraft
                  merged
                  url
                  repository { nameWithOwner }
                  author { login avatarUrl }
                }
              }
            }
          }
        }
        rateLimit { limit remaining resetAt cost }
      }
    `;
    let sawForbidden = false;
    try {
      const data = await graphqlRequest<{
        repository?: {
          issues?: {
            nodes?: {
              number?: number;
              closedByPullRequestsReferences?: {
                nodes?: {
                  number?: number;
                  title?: string;
                  state?: string;
                  isDraft?: boolean;
                  merged?: boolean;
                  url?: string;
                  repository?: { nameWithOwner?: string };
                  author?: { login?: string; avatarUrl?: string };
                }[];
              };
            }[];
          };
        };
      }>(query, { owner, repo }, token, GITHUB_GRAPHQL_ENDPOINT, {
        signal: options.signal,
        onPartialErrors: (errs) => {
          if (errs.some((e) => (e.type ?? '').toUpperCase() === 'FORBIDDEN' || (e.message ?? '').toLowerCase().includes('resource not accessible'))) {
            sawForbidden = true;
          }
        },
      });
      const byIssueNumber = new Map<number, LinkedPullRequest[]>();
      for (const issueNode of data.repository?.issues?.nodes ?? []) {
        if (typeof issueNode?.number !== 'number') continue;
        const prs = mapLinkedPrNodes(issueNode.closedByPullRequestsReferences?.nodes);
        byIssueNumber.set(issueNode.number, prs);
      }
      return { byIssueNumber, forbidden: sawForbidden && byIssueNumber.size === 0 };
    } catch (err) {
      if (
        err instanceof GitHubGraphqlError &&
        (err.code === 'FORBIDDEN' || err.code === 'INSUFFICIENT_SCOPES' || err.code === 'UNAUTHORIZED')
      ) {
        return { byIssueNumber: new Map(), forbidden: true };
      }
      return { byIssueNumber: new Map(), forbidden: false };
    }
  },

  /** 1-point GraphQL query fetching official linked PRs for a single issue */
  async fetchIssueLinkedPullRequests(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ prs: LinkedPullRequest[] | null; forbidden: boolean }> {
    const query = `
      query IssueLinkedPRs($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          issue(number: $number) {
            closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
              nodes {
                number
                title
                state
                isDraft
                merged
                url
                repository { nameWithOwner }
                author { login avatarUrl }
              }
            }
          }
        }
        rateLimit { limit remaining resetAt cost }
      }
    `;
    let sawForbidden = false;
    try {
      const data = await graphqlRequest<{
        repository?: {
          issue?: {
            closedByPullRequestsReferences?: {
              nodes?: {
                number?: number;
                title?: string;
                state?: string;
                isDraft?: boolean;
                merged?: boolean;
                url?: string;
                repository?: { nameWithOwner?: string };
                author?: { login?: string; avatarUrl?: string };
              }[];
            };
          };
        };
      }>(query, { owner, repo, number }, token, GITHUB_GRAPHQL_ENDPOINT, {
        signal: options.signal,
        onPartialErrors: (errs) => {
          if (errs.some((e) => (e.type ?? '').toUpperCase() === 'FORBIDDEN' || (e.message ?? '').toLowerCase().includes('resource not accessible'))) {
            sawForbidden = true;
          }
        },
      });
      const nodes = data.repository?.issue?.closedByPullRequestsReferences?.nodes;
      if (!nodes) return { prs: null, forbidden: sawForbidden };
      return { prs: mapLinkedPrNodes(nodes), forbidden: false };
    } catch (err) {
      if (
        err instanceof GitHubGraphqlError &&
        (err.code === 'FORBIDDEN' || err.code === 'INSUFFICIENT_SCOPES' || err.code === 'UNAUTHORIZED')
      ) {
        return { prs: null, forbidden: true };
      }
      return { prs: null, forbidden: false };
    }
  },

  /**
   * Fetch Discussions + categories for a repository.
   * Works with `Discussions: Read-only` permission.
   * Returns `disabled: true` if Discussions are not enabled on the repository,
   * or `forbidden: true` if the token lacks `Discussions: Read-only` permission.
   */
  async fetchRepoDiscussions(
    owner: string,
    repo: string,
    token: string,
    options: { first?: number; signal?: AbortSignal } = {}
  ): Promise<{
    repositoryId: string | null;
    hasDiscussionsEnabled: boolean;
    categories: GitHubDiscussionCategory[];
    discussions: GitHubDiscussion[];
    forbidden: boolean;
    unauthorized?: boolean;
    partialError?: boolean;
    repoMissing?: boolean;
  }> {
    const repoFullName = `${owner}/${repo}`;
    const first = Math.min(100, Math.max(10, options.first ?? 50));
    const query = `
      query RepoDiscussions($owner: String!, $repo: String!, $first: Int!) {
        repository(owner: $owner, name: $repo) {
          id
          hasDiscussionsEnabled
          discussionCategories(first: 25) {
            nodes {
              id
              name
              slug
              emoji
              description
              isAnswerable
            }
          }
          discussions(first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) {
            nodes {
              id
              number
              title
              body
              url
              createdAt
              updatedAt
              closed
              locked
              upvoteCount
              viewerCanUpdate
              viewerCanDelete
              category { id name slug emoji }
              author { login avatarUrl }
              comments { totalCount }
              labels(first: 10) {
                nodes { name color }
              }
            }
          }
          pinnedDiscussions(first: 10) {
            nodes {
              discussion { number }
            }
          }
        }
        rateLimit { limit remaining resetAt cost }
      }
    `;

    let sawForbidden = false;
    let sawPartialError = false;
    try {
      const data = await graphqlRequest<{
        repository?: {
          id?: string;
          hasDiscussionsEnabled?: boolean;
          discussionCategories?: {
            nodes?: {
              id: string;
              name: string;
              slug: string;
              emoji?: string;
              description?: string;
              isAnswerable?: boolean;
            }[];
          };
          discussions?: {
            nodes?: RawDiscussionNode[];
          };
          pinnedDiscussions?: {
            nodes?: { discussion?: { number?: number } }[];
          };
        };
      }>(query, { owner, repo, first }, token, GITHUB_GRAPHQL_ENDPOINT, {
        signal: options.signal,
        onPartialErrors: (errs) => {
          if (errs.length > 0) {
            sawPartialError = true;
          }
          if (
            errs.some(
              (e) =>
                (e.type ?? '').toUpperCase() === 'FORBIDDEN' ||
                (e.message ?? '').toLowerCase().includes('resource not accessible')
            )
          ) {
            sawForbidden = true;
          }
        },
      });

      const repoNode = data.repository;
      if (!repoNode) {
        return {
          repositoryId: null,
          hasDiscussionsEnabled: true,
          categories: [],
          discussions: [],
          forbidden: sawForbidden,
          partialError: true,
          repoMissing: true,
        };
      }
      if (repoNode.hasDiscussionsEnabled === false) {
        return {
          repositoryId: repoNode.id ?? null,
          hasDiscussionsEnabled: false,
          categories: [],
          discussions: [],
          forbidden: false,
        };
      }
      if (sawForbidden && !repoNode.discussions?.nodes) {
        return {
          repositoryId: repoNode.id ?? null,
          hasDiscussionsEnabled: true,
          categories: [],
          discussions: [],
          forbidden: true,
        };
      }

      const pinnedSet = new Set<number>();
      for (const p of repoNode.pinnedDiscussions?.nodes ?? []) {
        if (typeof p?.discussion?.number === 'number') {
          pinnedSet.add(p.discussion.number);
        }
      }

      const categories: GitHubDiscussionCategory[] = (repoNode.discussionCategories?.nodes ?? [])
        .filter((c) => Boolean(c?.id && c?.name))
        .map((c) => ({
          id: c.id,
          name: c.name,
          slug: c.slug,
          emoji: c.emoji ?? '',
          description: c.description ?? '',
          isAnswerable: Boolean(c.isAnswerable),
        }));

      const discussions: GitHubDiscussion[] = [];
      for (const node of repoNode.discussions?.nodes ?? []) {
        const mapped = mapDiscussionNode(node, repoFullName, pinnedSet.has(node?.number ?? -1));
        if (mapped) discussions.push(mapped);
      }

      return {
        repositoryId: repoNode.id ?? null,
        hasDiscussionsEnabled: true,
        categories,
        discussions,
        forbidden: false,
        partialError: sawForbidden || sawPartialError,
      };
    } catch (err) {
      if (err instanceof GitHubGraphqlError && err.code === 'UNAUTHORIZED') {
        return {
          repositoryId: null,
          hasDiscussionsEnabled: true,
          categories: [],
          discussions: [],
          forbidden: false,
          unauthorized: true,
        };
      }
      if (
        err instanceof GitHubGraphqlError &&
        (err.code === 'FORBIDDEN' || err.code === 'INSUFFICIENT_SCOPES')
      ) {
        return {
          repositoryId: null,
          hasDiscussionsEnabled: true,
          categories: [],
          discussions: [],
          forbidden: true,
        };
      }
      throw err;
    }
  },

  /** Fetch full detail and comments (including nested replies) for a single Discussion */
  async fetchDiscussionDetail(
    owner: string,
    repo: string,
    number: number,
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{
    discussion: GitHubDiscussion | null;
    comments: GitHubDiscussionComment[];
    forbidden: boolean;
    unauthorized?: boolean;
  }> {
    const repoFullName = `${owner}/${repo}`;
    const query = `
      query DiscussionDetail($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          discussion(number: $number) {
            id
            number
            title
            body
            url
            createdAt
            updatedAt
            closed
            locked
            upvoteCount
            viewerCanUpdate
            viewerCanDelete
            category { id name slug emoji }
            author { login avatarUrl }
            labels(first: 10) {
              nodes { name color }
            }
            comments(first: 50) {
              totalCount
              nodes {
                id
                body
                url
                createdAt
                updatedAt
                isAnswer
                author { login avatarUrl }
                replies(first: 30) {
                  nodes {
                    id
                    body
                    url
                    createdAt
                    updatedAt
                    author { login avatarUrl }
                  }
                }
              }
            }
          }
        }
        rateLimit { limit remaining resetAt cost }
      }
    `;

    let sawForbidden = false;
    try {
      const data = await graphqlRequest<{
        repository?: {
          discussion?: RawDiscussionNode & {
            comments?: {
              totalCount?: number;
              nodes?: RawDiscussionCommentNode[];
            };
          };
        };
      }>(query, { owner, repo, number }, token, GITHUB_GRAPHQL_ENDPOINT, {
        signal: options.signal,
        onPartialErrors: (errs) => {
          if (
            errs.some(
              (e) =>
                (e.type ?? '').toUpperCase() === 'FORBIDDEN' ||
                (e.message ?? '').toLowerCase().includes('resource not accessible')
            )
          ) {
            sawForbidden = true;
          }
        },
      });

      const node = data.repository?.discussion;
      if (!node) {
        return { discussion: null, comments: [], forbidden: sawForbidden };
      }

      const discussion = mapDiscussionNode(node, repoFullName, false);
      if (!discussion) {
        return { discussion: null, comments: [], forbidden: false };
      }
      discussion.commentsLoadedAt = Date.now();

      const comments: GitHubDiscussionComment[] = [];
      for (const c of node.comments?.nodes ?? []) {
        if (!c?.id) continue;
        comments.push({
          id: c.id,
          discussionKey: discussion.id,
          repoFullName,
          body: c.body ?? '',
          author: c.author?.login
            ? {
                id: 0,
                login: c.author.login,
                avatar_url: c.author.avatarUrl ?? '',
                html_url: `https://github.com/${c.author.login}`,
              }
            : null,
          createdAt: c.createdAt ?? new Date().toISOString(),
          updatedAt: c.updatedAt ?? c.createdAt ?? new Date().toISOString(),
          url: c.url ?? discussion.url,
          isAnswer: Boolean(c.isAnswer),
          parentCommentId: null,
        });
        for (const r of c.replies?.nodes ?? []) {
          if (!r?.id) continue;
          comments.push({
            id: r.id,
            discussionKey: discussion.id,
            repoFullName,
            body: r.body ?? '',
            author: r.author?.login
              ? {
                  id: 0,
                  login: r.author.login,
                  avatar_url: r.author.avatarUrl ?? '',
                  html_url: `https://github.com/${r.author.login}`,
                }
              : null,
            createdAt: r.createdAt ?? new Date().toISOString(),
            updatedAt: r.updatedAt ?? r.createdAt ?? new Date().toISOString(),
            url: r.url ?? discussion.url,
            isAnswer: false,
            parentCommentId: c.id,
          });
        }
      }

      return { discussion, comments, forbidden: false };
    } catch (err) {
      if (err instanceof GitHubGraphqlError && err.code === 'UNAUTHORIZED') {
        return { discussion: null, comments: [], forbidden: false, unauthorized: true };
      }
      if (
        err instanceof GitHubGraphqlError &&
        (err.code === 'FORBIDDEN' || err.code === 'INSUFFICIENT_SCOPES')
      ) {
        return { discussion: null, comments: [], forbidden: true };
      }
      throw err;
    }
  },

  /** Optional write mutation (requires Discussions: Read & write): create a Discussion */
  async createDiscussion(
    input: { repositoryId: string; categoryId: string; title: string; body: string },
    repoFullName: string,
    token: string
  ): Promise<GitHubDiscussion> {
    const mutation = `
      mutation CreateDiscussion($repositoryId: ID!, $categoryId: ID!, $title: String!, $body: String!) {
        createDiscussion(input: { repositoryId: $repositoryId, categoryId: $categoryId, title: $title, body: $body }) {
          discussion {
            id
            number
            title
            body
            url
            createdAt
            updatedAt
            closed
            locked
            upvoteCount
            viewerCanUpdate
            viewerCanDelete
            category { id name slug emoji }
            author { login avatarUrl }
            comments { totalCount }
            labels(first: 10) { nodes { name color } }
          }
        }
      }
    `;
    const data = await graphqlRequest<{
      createDiscussion?: { discussion?: RawDiscussionNode };
    }>(mutation, input, token);
    const mapped = mapDiscussionNode(data.createDiscussion?.discussion, repoFullName, false);
    if (!mapped) throw new GitHubGraphqlError('Failed to create discussion.', 'GRAPHQL_ERROR');
    return mapped;
  },

  /** Optional write mutation (requires Discussions: Read & write): update a Discussion */
  async updateDiscussion(
    input: { discussionId: string; title?: string; body?: string },
    repoFullName: string,
    token: string
  ): Promise<GitHubDiscussion> {
    const mutation = `
      mutation UpdateDiscussion($discussionId: ID!, $title: String, $body: String) {
        updateDiscussion(input: { discussionId: $discussionId, title: $title, body: $body }) {
          discussion {
            id
            number
            title
            body
            url
            createdAt
            updatedAt
            closed
            locked
            upvoteCount
            viewerCanUpdate
            viewerCanDelete
            category { id name slug emoji }
            author { login avatarUrl }
            comments { totalCount }
            labels(first: 10) { nodes { name color } }
          }
        }
      }
    `;
    const data = await graphqlRequest<{
      updateDiscussion?: { discussion?: RawDiscussionNode };
    }>(mutation, input, token);
    const mapped = mapDiscussionNode(data.updateDiscussion?.discussion, repoFullName, false);
    if (!mapped) throw new GitHubGraphqlError('Failed to update discussion.', 'GRAPHQL_ERROR');
    return mapped;
  },

  /** Optional write mutation (requires Discussions: Read & write): add a Discussion comment */
  async addDiscussionComment(
    input: { discussionId: string; body: string; replyToId?: string },
    discussionKey: string,
    repoFullName: string,
    token: string
  ): Promise<GitHubDiscussionComment> {
    const mutation = `
      mutation AddDiscussionComment($discussionId: ID!, $body: String!, $replyToId: ID) {
        addDiscussionComment(input: { discussionId: $discussionId, body: $body, replyToId: $replyToId }) {
          comment {
            id
            body
            url
            createdAt
            updatedAt
            isAnswer
            author { login avatarUrl }
          }
        }
      }
    `;
    const data = await graphqlRequest<{
      addDiscussionComment?: { comment?: RawDiscussionCommentNode };
    }>(mutation, input, token);
    const c = data.addDiscussionComment?.comment;
    if (!c?.id) throw new GitHubGraphqlError('Failed to add discussion comment.', 'GRAPHQL_ERROR');
    return {
      id: c.id,
      discussionKey,
      repoFullName,
      body: c.body ?? input.body,
      author: c.author?.login
        ? {
            id: 0,
            login: c.author.login,
            avatar_url: c.author.avatarUrl ?? '',
            html_url: `https://github.com/${c.author.login}`,
          }
        : null,
      createdAt: c.createdAt ?? new Date().toISOString(),
      updatedAt: c.updatedAt ?? c.createdAt ?? new Date().toISOString(),
      url: c.url ?? '',
      isAnswer: Boolean(c.isAnswer),
      parentCommentId: input.replyToId ?? null,
    };
  },
};

interface RawDiscussionNode {
  id?: string;
  number?: number;
  title?: string;
  body?: string;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  closed?: boolean;
  locked?: boolean;
  upvoteCount?: number;
  viewerCanUpdate?: boolean;
  viewerCanDelete?: boolean;
  category?: { id?: string; name?: string; slug?: string; emoji?: string };
  author?: { login?: string; avatarUrl?: string };
  comments?: { totalCount?: number };
  labels?: { nodes?: { name?: string; color?: string }[] };
}

interface RawDiscussionCommentNode {
  id?: string;
  body?: string;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  isAnswer?: boolean;
  author?: { login?: string; avatarUrl?: string };
  replies?: {
    nodes?: {
      id?: string;
      body?: string;
      url?: string;
      createdAt?: string;
      updatedAt?: string;
      author?: { login?: string; avatarUrl?: string };
    }[];
  };
}

/** Single authoritative detector delegating to the Cubic Report parser */
export function detectCubicReportBody(body: string): boolean {
  if (!body) return false;
  return parseReportMarkdown(body).isCubicReport;
}

function mapDiscussionNode(
  node: RawDiscussionNode | undefined | null,
  repoFullName: string,
  pinned: boolean
): GitHubDiscussion | null {
  if (!node || typeof node.number !== 'number' || !node.id) return null;
  const body = node.body ?? '';
  return {
    id: `${repoFullName}~${node.number}`,
    nodeId: node.id,
    repoFullName,
    number: node.number,
    title: String(node.title ?? `Discussion #${node.number}`),
    body,
    url: node.url ?? `https://github.com/${repoFullName}/discussions/${node.number}`,
    categoryId: node.category?.id ?? '',
    categoryName: node.category?.name ?? 'General',
    categorySlug: node.category?.slug ?? 'general',
    categoryEmoji: node.category?.emoji ?? '',
    author: node.author?.login
      ? {
          id: 0,
          login: node.author.login,
          avatar_url: node.author.avatarUrl ?? '',
          html_url: `https://github.com/${node.author.login}`,
        }
      : null,
    createdAt: node.createdAt ?? new Date().toISOString(),
    updatedAt: node.updatedAt ?? node.createdAt ?? new Date().toISOString(),
    commentsCount: Number(node.comments?.totalCount ?? 0),
    upvoteCount: Number(node.upvoteCount ?? 0),
    closed: Boolean(node.closed),
    locked: Boolean(node.locked),
    pinned,
    viewerCanUpdate: Boolean(node.viewerCanUpdate),
    viewerCanDelete: Boolean(node.viewerCanDelete),
    labels: (node.labels?.nodes ?? [])
      .filter((l) => Boolean(l?.name))
      .map((l) => ({ name: String(l.name), color: String(l.color ?? '6b7280') })),
    isCubicReport: detectCubicReportBody(body),
  };
}

function mapLinkedPrNodes(
  nodes?: {
    number?: number;
    title?: string;
    state?: string;
    isDraft?: boolean;
    merged?: boolean;
    url?: string;
    repository?: { nameWithOwner?: string };
    author?: { login?: string; avatarUrl?: string };
  }[]
): LinkedPullRequest[] {
  if (!Array.isArray(nodes)) return [];
  const list: LinkedPullRequest[] = [];
  for (const pr of nodes) {
    if (!pr || typeof pr.number !== 'number' || !pr.url) continue;
    if (!/^https:\/\/github\.com\//i.test(pr.url)) continue;
    const rawState = String(pr.state ?? 'OPEN').toUpperCase();
    const state: LinkedPullRequest['state'] =
      pr.merged || rawState === 'MERGED'
        ? 'merged'
        : rawState === 'CLOSED'
          ? 'closed'
          : 'open';
    list.push({
      number: pr.number,
      title: String(pr.title ?? `Pull request #${pr.number}`),
      state,
      isDraft: state === 'open' ? Boolean(pr.isDraft) : false,
      url: pr.url,
      repoFullName: pr.repository?.nameWithOwner,
      authorLogin: pr.author?.login,
      authorAvatarUrl: pr.author?.avatarUrl,
    });
  }
  return list;
}
