import { updateSettings } from '../db/database';
import type {
  GitHubIssue,
  GitHubProject,
  GitHubProjectItem,
  ProjectFieldDef,
  ProjectFieldOption,
  ProjectIterationOption,
} from '../types/github';
import { emptyReactions } from '../types/github';

const API_ORIGIN = 'https://api.github.com';
export const GITHUB_GRAPHQL_ENDPOINT = `${API_ORIGIN}/graphql`;

export type GraphqlErrorCode =
  | 'INSUFFICIENT_SCOPES'
  | 'FORBIDDEN'
  | 'UNAUTHORIZED'
  | 'UNTRUSTED_URL'
  | 'GRAPHQL_ERROR'
  | 'NETWORK_ERROR';

export class GitHubGraphqlError extends Error {
  code: GraphqlErrorCode;
  status?: number;

  constructor(message: string, code: GraphqlErrorCode, status?: number) {
    super(message);
    this.name = 'GitHubGraphqlError';
    this.code = code;
    this.status = status;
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
  endpoint = GITHUB_GRAPHQL_ENDPOINT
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

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (err) {
    throw new GitHubGraphqlError(
      err instanceof Error ? err.message : 'Network error calling GitHub GraphQL API',
      'NETWORK_ERROR'
    );
  }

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

  if (res.status === 401) {
    throw new GitHubGraphqlError('GitHub session expired. Please sign in again.', 'UNAUTHORIZED', 401);
  }
  if (res.status === 403) {
    throw new GitHubGraphqlError(
      'Grant Projects access on GitHub to sync GitHub Projects v2.',
      'FORBIDDEN',
      403
    );
  }

  const body = (await res.json().catch(() => null)) as {
    data?: T;
    errors?: RawGraphqlError[];
    message?: string;
  } | null;

  if (!res.ok) {
    throw new GitHubGraphqlError(
      body?.message ?? `GitHub GraphQL error (${res.status})`,
      'GRAPHQL_ERROR',
      res.status
    );
  }

  if (body?.errors?.length && !body.data) {
    const code = classifyGraphqlErrors(body.errors);
    const message =
      code === 'INSUFFICIENT_SCOPES' || code === 'FORBIDDEN'
        ? 'Grant Projects access on GitHub to sync GitHub Projects v2.'
        : body.errors[0]?.message ?? 'GitHub GraphQL query failed.';
    throw new GitHubGraphqlError(message, code, res.status);
  }

  if (body?.errors?.length && body.data) {
    const code = classifyGraphqlErrors(body.errors);
    if (code === 'INSUFFICIENT_SCOPES') {
      throw new GitHubGraphqlError(
        'Grant Projects access on GitHub to sync GitHub Projects v2.',
        'INSUFFICIENT_SCOPES',
        403
      );
    }
  }

  if (!body?.data) {
    throw new GitHubGraphqlError('Empty response from GitHub GraphQL API.', 'GRAPHQL_ERROR', res.status);
  }
  return body.data;
}

const PROJECT_FIELDS_FRAGMENT = `
  id
  number
  title
  shortDescription
  readme
  closed
  url
  updatedAt
  items { totalCount }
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
        if (err instanceof GitHubGraphqlError && err.code === 'INSUFFICIENT_SCOPES') {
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
    maxPages = 3
  ): Promise<{ items: GitHubProjectItem[]; issueStubs: GitHubIssue[] }> {
    const query = `
      query ProjectItems($projectId: ID!, $after: String) {
        node(id: $projectId) {
          ... on ProjectV2 {
            items(first: 100, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes {
                id
                updatedAt
                fieldValues(first: 20) {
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
      }
    `;

    const items: GitHubProjectItem[] = [];
    const issueStubs: GitHubIssue[] = [];
    let after: string | null = null;
    let page = 0;

    while (page < maxPages) {
      const data: {
        node?: {
          items?: {
            pageInfo?: { hasNextPage: boolean; endCursor: string | null };
            nodes?: unknown[];
          };
        };
      } = await graphqlRequest(query, { projectId, after }, token);

      const connection = data.node?.items;
      for (const node of connection?.nodes ?? []) {
        const mapped = mapProjectItemNode(projectId, node);
        if (mapped) {
          items.push(mapped.item);
          if (mapped.issueStub) issueStubs.push(mapped.issueStub);
        }
      }

      if (!connection?.pageInfo?.hasNextPage || !connection.pageInfo.endCursor) {
        break;
      }
      after = connection.pageInfo.endCursor;
      page += 1;
    }

    return { items, issueStubs };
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
};
