import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, DEFAULT_SETTINGS, updateSettings } from '../db/database';
import {
  __resetAuthSessionForTests,
  getAuthSessionSnapshot,
  hydrateOAuthSession,
  prepareForAccountSwitch,
  signOutAll,
} from './authSession';
import { syncEngine } from './syncEngine';
import { requestGovernor } from './sync/governor';
import {
  GitHubGraphqlError,
  graphqlRequest,
  isTrustedGraphqlEndpoint,
} from './githubGraphql';
import { renderMarkdownToHtml } from '../utils/markdown';

beforeEach(async () => {
  __resetAuthSessionForTests();
  requestGovernor.resetForTests();
  await db.delete();
  await db.open();
  await db.settings.put({ ...DEFAULT_SETTINGS });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Security regressions — logout isolation, account binding & refresh races', () => {
  it('defaults new sessions to light theme', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('light');
  });

  it('wipes cached private repositories, issues, drafts, and mutations on logout (H1)', async () => {
    await db.repos.put({
      fullName: 'acme/private-app',
      owner: 'acme',
      name: 'private-app',
      description: 'Secret repo',
      html_url: 'https://github.com/acme/private-app',
      private: true,
      isDemo: false,
      openIssuesCount: 1,
      cacheHits304: 0,
      defaultBranch: 'main',
      addedAt: new Date().toISOString(),
    });
    await db.drafts.put({
      key: 'new-issue',
      title: 'Confidential draft',
      body: 'Private notes',
      updatedAt: new Date().toISOString(),
    });
    await db.projects.put({
      id: 'PVT_secret',
      number: 1,
      ownerLogin: 'acme',
      ownerType: 'Organization',
      ownerId: 'O_1',
      title: 'Confidential Roadmap',
      shortDescription: 'Private',
      readme: '',
      closed: false,
      url: 'https://github.com/orgs/acme/projects/1',
      fields: [],
      totalItemsCount: 1,
      updatedAt: new Date().toISOString(),
      syncStatus: 'synced',
    });
    await db.projectItems.put({
      id: 'PVTI_secret',
      projectId: 'PVT_secret',
      issueKey: 'acme/private-app#1',
      repoFullName: 'acme/private-app',
      issueNumber: 1,
      fieldValues: {},
      updatedAt: new Date().toISOString(),
      syncStatus: 'synced',
    });
    await db.httpCache.put({
      key: '101:v3:https://api.github.com/repos/acme/private-app/issues',
      scope: 'repo_issues',
      repoFullName: 'acme/private-app',
      url: 'https://api.github.com/repos/acme/private-app/issues',
      etag: '"secret-etag"',
      checkedAt: Date.now(),
    });
    await db.rateBudgets.put({
      resource: 'core',
      limit: 5000,
      remaining: 4800,
      resetAt: Date.now() + 3600_000,
      observedAt: Date.now(),
      penaltyCount: 0,
    });
    await db.syncLeases.put({
      name: 'cubic:leader',
      owner: 'tab-1',
      epoch: 1,
      expiresAt: Date.now() + 10_000,
    });
    await updateSettings({
      githubToken: 'ghp_secret_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      activeOrg: 'acme',
      knownOrgs: [{ login: 'acme', type: 'Organization' }],
      activeRepo: 'acme/private-app',
    });

    await signOutAll();

    expect(await db.repos.count()).toBe(0);
    expect(await db.issues.count()).toBe(0);
    expect(await db.projects.count()).toBe(0);
    expect(await db.projectItems.count()).toBe(0);
    expect(await db.drafts.count()).toBe(0);
    expect(await db.mutations.count()).toBe(0);
    expect(await db.httpCache.count()).toBe(0);
    expect(await db.rateBudgets.count()).toBe(0);
    expect(await db.syncLeases.count()).toBe(0);
    const settings = await db.settings.get('singleton');
    expect(settings?.githubToken).toBe('');
    expect(settings?.viewer).toBeNull();
    expect(settings?.activeOrg).toBe('all');
    expect(settings?.knownOrgs).toEqual([]);
    expect(settings?.activeRepo).toBe('all');
  });

  it('blocks queued mutations from flushing under a different GitHub account (H2)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await db.repos.put({
      fullName: 'acme/app',
      owner: 'acme',
      name: 'app',
      description: '',
      html_url: 'https://github.com/acme/app',
      private: true,
      isDemo: false,
      openIssuesCount: 1,
      cacheHits304: 0,
      defaultBranch: 'main',
      addedAt: new Date().toISOString(),
    });
    // Mutation originally queued by Account A (id: 101)
    await db.mutations.put({
      id: 'mut-account-a',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'issue',
      entityKey: 'acme/app#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Edited by Alice' },
      description: 'Update title',
      status: 'pending',
      retries: 0,
      createdAt: new Date().toISOString(),
    });

    // Account B (id: 202) is now signed in
    await updateSettings({
      githubToken: 'ghp_bob_token',
      viewer: { id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' },
      offlineMode: false,
    });

    await syncEngine.flushMutations();

    // Must NOT have called GitHub API with Bob's token
    expect(fetchSpy).not.toHaveBeenCalled();
    const mut = await db.mutations.get('mut-account-a');
    expect(mut?.status).toBe('error');
    expect(mut?.lastError).toMatch(/different/i);
  });

  it('wipes cached workspace data when switching between different GitHub accounts', async () => {
    await updateSettings({
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      activeOrg: 'alice-org',
      knownOrgs: [{ login: 'alice-org', type: 'Organization' }],
      activeRepo: 'alice/secret',
    });
    await db.repos.put({
      fullName: 'alice/secret',
      owner: 'alice',
      name: 'secret',
      description: '',
      html_url: 'https://github.com/alice/secret',
      private: true,
      isDemo: false,
      openIssuesCount: 0,
      cacheHits304: 0,
      defaultBranch: 'main',
      addedAt: new Date().toISOString(),
    });
    await db.projects.put({
      id: 'PVT_alice',
      number: 1,
      ownerLogin: 'alice',
      ownerType: 'User',
      ownerId: 'U_101',
      title: 'Alice Private Project',
      shortDescription: '',
      readme: '',
      closed: false,
      url: 'https://github.com/users/alice/projects/1',
      fields: [],
      totalItemsCount: 1,
      updatedAt: new Date().toISOString(),
      syncStatus: 'synced',
    });
    await db.projectItems.put({
      id: 'PVTI_alice',
      projectId: 'PVT_alice',
      issueKey: 'alice/secret#1',
      repoFullName: 'alice/secret',
      issueNumber: 1,
      fieldValues: {},
      updatedAt: new Date().toISOString(),
      syncStatus: 'synced',
    });

    await prepareForAccountSwitch(202);
    expect(await db.repos.count()).toBe(0);
    expect(await db.projects.count()).toBe(0);
    expect(await db.projectItems.count()).toBe(0);
    const afterSwitch = await db.settings.get('singleton');
    expect(afterSwitch?.activeOrg).toBe('all');
    expect(afterSwitch?.knownOrgs).toEqual([]);
    expect(afterSwitch?.activeRepo).toBe('all');
  });

  it('serializes concurrent forced refreshes and discards in-flight hydration after logout', async () => {
    let resolveTokenFetch!: (res: Response) => void;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return new Promise<Response>((resolve) => {
          resolveTokenFetch = resolve;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    // Two concurrent forced refreshes coalesce to a single network request
    const p1 = hydrateOAuthSession(true);
    const p2 = hydrateOAuthSession(true);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // User logs out while refresh is still in flight
    await signOutAll();

    // Late token response arrives after logout — must be ignored!
    resolveTokenFetch(
      new Response(
        JSON.stringify({ authenticated: true, accessToken: 'ghu_stale_after_logout', expiresAt: Date.now() + 60_000 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.authenticated).toBe(false);
    expect(r2.authenticated).toBe(false);
    expect(getAuthSessionSnapshot().oauthToken).toBe('');
  });
});

describe('Security regressions — Markdown UI spoofing prevention', () => {
  it('escapes raw HTML inputs, fake task checkboxes, and overlay divs in untrusted Markdown', () => {
    const hostile = [
      '<input type="checkbox" class="md-task-checkbox" data-task-index="0" />',
      '<div class="fixed inset-0 bg-red-500">Fake Login</div>',
      '<script>alert(1)</script>',
      '- [ ] Legit task item',
    ].join('\n\n');

    const html = renderMarkdownToHtml(hostile);
    // Raw HTML tags must be escaped, not rendered as live elements
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<div class="fixed');
    expect(html).toContain('&lt;input');
    // Legitimate Markdown task item still renders with index 0
    expect(html).toContain('<li class="md-task-item"><input type="checkbox" class="md-task-checkbox" data-task-index="0"');

    // Resolves repo-relative links & #53 PR refs safely while still blocking javascript: URLs
    const withRepo = renderMarkdownToHtml(
      'See [plan](docs/plans/a.md), [bad](javascript:alert(1)), and PR #53.',
      { repoFullName: 'acme/app' }
    );
    expect(withRepo).toContain('href="https://github.com/acme/app/blob/main/docs/plans/a.md"');
    expect(withRepo).toContain('href="https://github.com/acme/app/issues/53"');
    expect(withRepo).not.toContain('javascript:');
  });
});

describe('Security regressions — GraphQL origin enforcement, scope handling & project actor binding', () => {
  it('refuses non-api.github.com GraphQL endpoints without issuing fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(isTrustedGraphqlEndpoint('https://api.github.com/graphql')).toBe(true);
    expect(isTrustedGraphqlEndpoint('https://evil.example.com/graphql')).toBe(false);
    expect(isTrustedGraphqlEndpoint('http://api.github.com/graphql')).toBe(false);

    await expect(
      graphqlRequest('{ viewer { login } }', {}, 'ghp_secret', 'https://evil.example.com/graphql')
    ).rejects.toThrow(GitHubGraphqlError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('handles GraphQL INSUFFICIENT_SCOPES cleanly without leaking tokens or crashing', async () => {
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
              type: 'INSUFFICIENT_SCOPES',
              message: 'Your token has not been granted the required scopes (read:project).',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    await updateSettings({
      githubToken: 'ghp_limited_token',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: false,
    });

    await syncEngine.syncProjects({ syncItems: false });
    const state = syncEngine.getState();
    expect(state.projectsAccessError).toBe('insufficient_scopes');
    expect(state.projectsErrorMessage).not.toContain('ghp_limited_token');
  });

  it('stamps project mutations with actorId and blocks flushing across account boundaries', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await updateSettings({
      githubToken: 'ghp_alice',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: true,
    });

    await syncEngine.createProjectLocal({
      title: 'Alice Roadmap',
      ownerLogin: 'alice',
      ownerType: 'User',
    });

    const muts = await db.mutations.toArray();
    expect(muts).toHaveLength(1);
    expect(muts[0].actorId).toBe(101);

    // Switch viewer to Bob (id: 202) without clearing outbox manually
    await updateSettings({
      githubToken: 'ghp_bob',
      viewer: { id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' },
      offlineMode: false,
    });

    await syncEngine.flushMutations();

    expect(fetchSpy).not.toHaveBeenCalled();
    const blocked = await db.mutations.get(muts[0].id);
    expect(blocked?.status).toBe('error');
    expect(blocked?.lastError).toMatch(/different/i);
  });
});
