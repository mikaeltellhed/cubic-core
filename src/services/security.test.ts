import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, DEFAULT_SETTINGS, updateSettings } from '../db/database';
import {
  __resetAuthSessionForTests,
  __setPatDisabledForTests,
  __setPatPolicyStatusForTests,
  ensureFreshToken,
  getAuthSessionSnapshot,
  getEffectiveToken,
  hasLocalSession,
  hydrateOAuthSession,
  initAuthConfig,
  isPatAllowed,
  isPatDisabled,
  prepareForAccountSwitch,
  signOutAll,
  waitForAuthConfig,
} from './authSession';
import { loadReportSources } from './reports/dataLoader';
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

  it('enforces OAuth-only (DISABLE_PAT) mode across login tokens and report data sources', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response(JSON.stringify({ authenticated: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const cfg = await initAuthConfig();
    expect(cfg.patDisabled).toBe(true);
    expect(isPatDisabled()).toBe(true);

    // Persisted PATs are ignored when PATs are disabled
    expect(getEffectiveToken('ghp_persisted_pat')).toBe('');
    expect(await ensureFreshToken('ghp_persisted_pat')).toBe('');

    // Saving report data source PATs is rejected
    await expect(
      syncEngine.saveReportDataToken('acme/eval-results', 'github_pat_secret')
    ).rejects.toThrow(/Personal Access Tokens are disabled/i);

    // Even if a stale reportDataTokens entry exists in IndexedDB, loadReportSources never sends it
    await db.reportDataTokens.put({
      repoFullName: 'acme/eval-results',
      token: 'github_pat_stale_token',
      addedAt: Date.now(),
    });
    const sentAuthHeaders: (string | null)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return new Response(JSON.stringify({ authenticated: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://api.github.com/')) {
        const headers = new Headers(init?.headers);
        sentAuthHeaders.push(headers.get('Authorization'));
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    __setPatDisabledForTests(true);
    const loaded = await loadReportSources(
      [{ name: 'runs', repo: 'acme/eval-results', path: 'runs.json' }],
      'acme/eval-results'
    );
    expect(loaded.missingAccess).toHaveLength(1);
    expect(loaded.missingAccess[0].hadDedicatedToken).toBe(false);
    expect(sentAuthHeaders).toEqual([null]);
  });

  it('waits for Worker PAT policy while pending and fails closed on transient /api/auth/config errors', async () => {
    // 1. While policy is pending, getEffectiveToken must not expose persisted PATs,
    //    and ensureFreshToken must wait for /api/auth/config before deciding.
    __setPatPolicyStatusForTests('pending');
    expect(isPatAllowed()).toBe(false);
    expect(getEffectiveToken('ghp_persisted')).toBe('');

    let resolveConfig!: (res: Response) => void;
    const configFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Promise<Response>((resolve) => {
          resolveConfig = resolve;
        });
      }
      if (url === '/api/auth/token') {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const tokenPromise = ensureFreshToken('ghp_persisted');
    resolveConfig(
      new Response(
        JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    expect(await tokenPromise).toBe('');
    expect(isPatDisabled()).toBe(true);
    expect(isPatAllowed()).toBe(false);
    expect(configFetchSpy).toHaveBeenCalledWith('/api/auth/config', expect.any(Object));

    // 2. Transient 503 or network error fails closed (never unlocks PATs)
    __setPatPolicyStatusForTests('pending');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503, headers: { 'Content-Type': 'text/plain' } })
    );
    const errCfg = await initAuthConfig();
    expect(errCfg.patPolicyStatus).toBe('unavailable');
    expect(isPatAllowed()).toBe(false);
    expect(getEffectiveToken('ghp_persisted')).toBe('');
    await expect(
      syncEngine.saveReportDataToken('acme/eval-results', 'github_pat_secret')
    ).rejects.toThrow(/Personal Access Tokens/i);

    __setPatPolicyStatusForTests('pending');
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('network down'));
    const netCfg = await initAuthConfig();
    expect(netCfg.patPolicyStatus).toBe('unavailable');
    expect(isPatAllowed()).toBe(false);

    // 3. Unrecognized, redirected, or arbitrary HTML/problem+json responses fail closed
    for (const badResponse of [
      () => new Response(null, { status: 302, headers: { Location: '/login' } }),
      () => new Response(null, { status: 204 }),
      () =>
        new Response(JSON.stringify({ title: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
      () =>
        new Response('<!doctype html><html><body>Sign in to VPN</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
      () =>
        new Response('Maintenance in progress', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        }),
      () =>
        new Response(JSON.stringify({ error: 'unavailable' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ]) {
      __setPatPolicyStatusForTests('pending');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(badResponse());
      const res = await initAuthConfig();
      expect(res.configStatus).toBe('unavailable');
      expect(isPatAllowed()).toBe(false);
    }

    // 4. OAuth discovery retries independently even when patDisabled is true (VITE_DISABLE_PAT)
    __setPatPolicyStatusForTests('disabled', { configStatus: 'unavailable', patDisabled: true });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const recoveredOAuth = await waitForAuthConfig({ force: true });
    expect(recoveredOAuth.configStatus).toBe('ready');
    expect(recoveredOAuth.oauthEnabled).toBe(true);
    expect(recoveredOAuth.patDisabled).toBe(true);

    // 5. Explicit 404 or Cubic's own SPA HTML shell (local Vite dev / static fork) allows PATs
    __setPatPolicyStatusForTests('pending');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        '<!doctype html><html><head><meta name="cubic-app" content="spa-shell" /></head></html>',
        {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }
      )
    );
    const localCfg = await initAuthConfig();
    expect(localCfg.oauthEnabled).toBe(false);
    expect(localCfg.patPolicyStatus).toBe('allowed');
    expect(isPatAllowed()).toBe(true);
    expect(getEffectiveToken('ghp_local_dev')).toBe('ghp_local_dev');
  });

  it('defers mutations during policy outage, preserves local logout, and isolates accounts on recovery', async () => {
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
    await db.mutations.put({
      id: 'mut-alice-1',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'issue',
      entityKey: 'acme/app#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Alice offline edit' },
      description: 'Update title',
      status: 'pending',
      retries: 0,
      createdAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: 'ghp_alice_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: false,
    });

    // Startup 503 leaves policy unavailable: local logout stays available, and flush defers mutation
    __setPatPolicyStatusForTests('pending');
    const githubPatchCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.startsWith('https://api.github.com/')) {
        githubPatchCalls.push(url);
      }
      return new Response('{}', { status: 500 });
    });

    await initAuthConfig();
    expect(getAuthSessionSnapshot().patPolicyStatus).toBe('unavailable');
    expect(hasLocalSession((await db.settings.get('singleton'))!)).toBe(true);

    await syncEngine.flushMutations();
    const deferredMut = await db.mutations.get('mut-alice-1');
    expect(deferredMut?.status).toBe('pending');
    expect(deferredMut?.retries).toBe(0);
    expect(githubPatchCalls).toEqual([]);

    // Now /api/auth/config recovers with DISABLE_PAT=true and OAuth session belongs to Bob (id: 202)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_bob_oauth', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://api.github.com/')) {
        githubPatchCalls.push(url);
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    await waitForAuthConfig({ force: true });
    await syncEngine.flushMutations();

    // Alice's workspace & queued mutation must be wiped, Bob's viewer active, and zero cross-account PATCHes
    expect(githubPatchCalls).toEqual([]);
    expect(await db.mutations.count()).toBe(0);
    expect(await db.repos.count()).toBe(0);
    const updated = await db.settings.get('singleton');
    expect(updated?.githubToken).toBe('');
    expect(updated?.viewer?.id).toBe(202);
  });

  it('invalidates pending PAT reads across sign-out during auth config wait', async () => {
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
    await db.mutations.put({
      id: 'mut-logout-race',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'issue',
      entityKey: 'acme/app#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Should not flush after logout' },
      description: 'Update title',
      status: 'pending',
      retries: 0,
      createdAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: 'ghp_alice_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: false,
    });

    __setPatPolicyStatusForTests('pending');
    let resolveConfig!: (res: Response) => void;
    const githubCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Promise<Response>((resolve) => {
          resolveConfig = resolve;
        });
      }
      if (url.startsWith('https://api.github.com/')) {
        githubCalls.push(url);
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const flushPromise = syncEngine.flushMutations();
    await vi.waitFor(() => expect(resolveConfig).toBeTypeOf('function'));

    // User signs out while /api/auth/config is still in flight
    await signOutAll();

    // Config resolves allowing PATs — signed-out PAT must NOT be used
    resolveConfig(
      new Response(
        JSON.stringify({ oauthEnabled: false, clientId: 'Iv23test', patDisabled: false }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await flushPromise;

    expect(githubCalls).toEqual([]);
    expect(await db.mutations.count()).toBe(0);
  });

  it('refuses to activate OAuth token if viewer verification fails during PAT transition', async () => {
    await updateSettings({
      githubToken: 'ghp_alice_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });
    __setPatDisabledForTests(true);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_unverified', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(JSON.stringify({ message: 'Service Unavailable' }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    });

    const res = await hydrateOAuthSession();
    expect(res.authenticated).toBe(false);
    expect(res.status).toBe('transient_error');
    expect(getAuthSessionSnapshot().oauthToken).toBe('');
    expect(getAuthSessionSnapshot().authTemporarilyUnavailable).toBe(true);
    const after = await db.settings.get('singleton');
    // Forbidden PAT is purged immediately, while viewer & disabledPatOwnerId marker remain intact for recovery
    expect(after?.githubToken).toBe('');
    expect(after?.viewer?.id).toBe(101);
    expect(after?.disabledPatOwnerId).toBe(101);
  });

  it('verifies OAuth cookie identity even when cached OAuth viewer exists without a PAT', async () => {
    await db.repos.put({
      fullName: 'acme/alice-repo',
      owner: 'acme',
      name: 'alice-repo',
      description: '',
      html_url: 'https://github.com/acme/alice-repo',
      private: true,
      isDemo: false,
      openIssuesCount: 1,
      cacheHits304: 0,
      defaultBranch: 'main',
      addedAt: new Date().toISOString(),
    });
    await db.mutations.put({
      id: 'mut-alice-oauth',
      actorId: 101,
      repoFullName: 'acme/alice-repo',
      entityType: 'issue',
      entityKey: 'acme/alice-repo#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Alice cached OAuth edit' },
      description: 'Update title',
      status: 'pending',
      retries: 0,
      createdAt: new Date().toISOString(),
    });
    // Cached OAuth viewer is Alice (no githubToken)
    await updateSettings({
      githubToken: '',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: false,
    });

    // Startup config was unavailable while VITE_DISABLE_PAT / patDisabled is active
    __setPatPolicyStatusForTests('disabled', { configStatus: 'unavailable', patDisabled: true });
    const issuePatchCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.includes('/issues/')) {
        issuePatchCalls.push(url);
      }
      return new Response('{}', { status: 500 });
    });

    // During outage, mutation must stay pending (queue-level backoff, no per-mutation nextRetryAt)
    await syncEngine.flushMutations();
    const deferred = await db.mutations.get('mut-alice-oauth');
    expect(deferred?.status).toBe('pending');
    expect(deferred?.retries).toBe(0);
    expect(deferred?.nextRetryAt).toBeUndefined();
    expect(issuePatchCalls).toEqual([]);

    // Now config recovers and Worker cookie belongs to Bob (id: 202)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_bob_cookie', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/issues/')) {
        issuePatchCalls.push(url);
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    await waitForAuthConfig({ force: true });
    await syncEngine.flushMutations();

    // Must verify Bob before publishing oauthToken, wipe Alice's workspace, and send ZERO cross-account PATCHes
    expect(issuePatchCalls).toEqual([]);
    expect(await db.mutations.count()).toBe(0);
    expect(await db.repos.count()).toBe(0);
    expect((await db.settings.get('singleton'))?.viewer?.id).toBe(202);
  });

  it('calls /api/auth/logout when signing out before config discovery completes and avoids wiping newer tab state', async () => {
    // 1. Logout during pending config discovery still clears the Worker HttpOnly cookie
    __setPatPolicyStatusForTests('pending');
    const logoutCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/logout') {
        logoutCalls.push(url);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });
    const out = await signOutAll();
    expect(out.serverCleared).toBe(true);
    expect(logoutCalls).toEqual(['/api/auth/logout']);

    // 2. Stale getViewer failure must not wipe a workspace already migrated by another tab
    await db.repos.put({
      fullName: 'acme/migrated',
      owner: 'acme',
      name: 'migrated',
      description: '',
      html_url: 'https://github.com/acme/migrated',
      private: true,
      isDemo: false,
      openIssuesCount: 0,
      cacheHits304: 0,
      defaultBranch: 'main',
      addedAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: 'ghp_old_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });
    __setPatDisabledForTests(true);

    let rejectViewer!: (err: Error) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ authenticated: true, accessToken: 'ghu_alice', expiresAt: Date.now() + 3600_000 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Promise<Response>((_resolve, reject) => {
          rejectViewer = reject;
        });
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const hydrationPromise = hydrateOAuthSession();
    await vi.waitFor(() => expect(rejectViewer).toBeTypeOf('function'));

    // Simulate another tab succeeding and clearing the old PAT before our request fails
    await updateSettings({ githubToken: '' });
    rejectViewer(new TypeError('network blip'));

    const res = await hydrationPromise;
    expect(res.authenticated).toBe(false);
    // Workspace must remain intact because githubToken was already cleared by the other tab
    expect(await db.repos.count()).toBe(1);
    expect((await db.settings.get('singleton'))?.viewer?.id).toBe(101);
  });

  it('rejects in-flight writes across account switch, preserves drafts on 502 migration, and preserves FIFO mutation order', async () => {
    // 1. Account switch during waitForAuthConfig must NOT return Bob's token to an in-flight Alice write
    await updateSettings({
      githubToken: 'ghp_alice_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });
    __setPatPolicyStatusForTests('pending');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_bob', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    // Caller started under Alice's workspace must get '' (rejected), while Bob's session is now active
    expect(await ensureFreshToken('ghp_alice_pat')).toBe('');
    expect(getAuthSessionSnapshot().oauthToken).toBe('ghu_bob');
    expect((await db.settings.get('singleton'))?.viewer?.id).toBe(202);

    // 2. Transient 502 on /api/auth/token during PAT migration preserves Alice's drafts & mutations
    __resetAuthSessionForTests();
    await db.drafts.put({
      key: 'new-issue',
      title: 'Unsaved draft',
      body: 'Keep me on 502',
      updatedAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: 'ghp_alice_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });
    __setPatPolicyStatusForTests('pending');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response('Bad Gateway', { status: 502 });
      }
      return new Response('{}', { status: 404 });
    });
    await initAuthConfig();
    expect((await db.settings.get('singleton'))?.githubToken).toBe('');
    expect((await db.settings.get('singleton'))?.disabledPatOwnerId).toBe(101);
    expect(await db.drafts.count()).toBe(1);

    // When /api/auth/token recovers as Alice (same account), drafts remain intact and marker clears
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_alice', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    const migrated = await hydrateOAuthSession();
    expect(migrated.authenticated).toBe(true);
    expect(await db.drafts.count()).toBe(1);
    expect((await db.settings.get('singleton'))?.disabledPatOwnerId).toBeNull();

    // 3. Queue-level auth deferral preserves strict FIFO ordering AND leaves rate-limit nextRetryAt untouched
    __resetAuthSessionForTests();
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
    await updateSettings({
      githubToken: '',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: false,
    });
    const rateLimitDeadline = Date.now() + 120_000;
    await db.mutations.bulkPut([
      {
        id: 'mut-order-1',
        actorId: 101,
        repoFullName: 'acme/app',
        entityType: 'issue',
        entityKey: 'acme/app#1',
        op: 'update_issue',
        payload: { issueNumber: 1, title: 'First edit' },
        description: 'Edit 1',
        status: 'pending',
        retries: 0,
        createdAt: '2027-01-02T10:00:00.000Z',
      },
      {
        id: 'mut-rate-limited',
        actorId: 101,
        repoFullName: 'acme/app',
        entityType: 'issue',
        entityKey: 'acme/app#2',
        op: 'update_issue',
        payload: { issueNumber: 2, title: 'Rate limited edit' },
        description: 'Edit RL',
        status: 'pending',
        retries: 0,
        nextRetryAt: rateLimitDeadline,
        createdAt: '2027-01-02T10:00:00.500Z',
      },
    ]);

    // First flush hits transient GitHub /user 503 during OAuth verification -> defers cleanly
    __setPatDisabledForTests(true);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_alice', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response('{}', { status: 404 });
    });
    await initAuthConfig();
    await syncEngine.flushMutations();
    expect((await db.mutations.get('mut-order-1'))?.status).toBe('pending');
    expect((await db.mutations.get('mut-rate-limited'))?.nextRetryAt).toBe(rateLimitDeadline);

    // Enqueue a second edit during the outage, then recover OAuth verification
    await db.mutations.put({
      id: 'mut-order-2',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'issue',
      entityKey: 'acme/app#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Second edit' },
      description: 'Edit 2',
      status: 'pending',
      retries: 0,
      createdAt: '2027-01-02T10:00:01.000Z',
    });

    const sentTitles: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_alice', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/issues/1') && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body)) as { title?: string };
        if (parsed.title) sentTitles.push(parsed.title);
        return new Response(JSON.stringify({ id: 1, number: 1, title: parsed.title }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    await hydrateOAuthSession();
    await syncEngine.flushMutations();

    // Edit 1 MUST execute before Edit 2, and rate-limited Edit RL must keep its future nextRetryAt
    expect(sentTitles).toEqual(['First edit', 'Second edit']);
    expect((await db.mutations.get('mut-rate-limited'))?.nextRetryAt).toBe(rateLimitDeadline);
  });

  it('re-verifies changed OAuth tokens, handles 403/401/expired refreshes, and completes deferred PAT cleanup', async () => {
    // 1. 403 from /api/auth/token during PAT migration is treated as transient (does NOT wipe drafts),
    //    and a subsequent definitive { authenticated: false } completes the pending PAT wipe.
    await db.drafts.put({
      key: 'new-issue',
      title: 'Private draft',
      body: 'Keep on 403, wipe on definitive logout',
      updatedAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: 'ghp_alice',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });
    __setPatPolicyStatusForTests('pending');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Response(
          JSON.stringify({ oauthEnabled: true, clientId: 'Iv23test', patDisabled: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/auth/token') {
        return new Response(JSON.stringify({ error: 'Cross-origin requests are not allowed' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    await initAuthConfig();
    expect(await db.drafts.count()).toBe(1);
    expect((await db.settings.get('singleton'))?.disabledPatOwnerId).toBe(101);

    // Subsequent definitive { authenticated: false } wipes the pending PAT workspace
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ authenticated: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const unauthRes = await hydrateOAuthSession();
    expect(unauthRes.status).toBe('unauthenticated');
    expect(await db.drafts.count()).toBe(0);
    expect((await db.settings.get('singleton'))?.viewer).toBeNull();

    // 2. Changed OAuth token between hydrations is re-verified, and expired tokens are NOT reused on 502 refresh
    __resetAuthSessionForTests();
    let tokenCall = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        tokenCall += 1;
        if (tokenCall === 1) {
          return new Response(
            JSON.stringify({ authenticated: true, accessToken: 'ghu_alice_1', expiresAt: Date.now() - 1000 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (tokenCall === 2) {
          return new Response('Bad Gateway', { status: 502 });
        }
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_bob_2', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify(
            tokenCall === 1
              ? { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' }
              : { id: 202, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' }
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    await hydrateOAuthSession();
    // Expired token refresh fails with 502 -> ensureFreshToken must return '' (never reuse expired ghu_alice_1)
    expect(await ensureFreshToken('')).toBe('');
    expect(getAuthSessionSnapshot().oauthToken).toBe('');

    // Next hydration returns Bob's token -> MUST verify /user and update viewer to Bob (id: 202)
    await hydrateOAuthSession();
    expect(getAuthSessionSnapshot().oauthToken).toBe('ghu_bob_2');
    expect((await db.settings.get('singleton'))?.viewer?.id).toBe(202);

    // 3. GitHub 401 on /user during hydration triggers one bounded forceRefresh retry
    __resetAuthSessionForTests();
    const tokenBodies: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        tokenBodies.push(body);
        return new Response(
          JSON.stringify({
            authenticated: true,
            accessToken: body.forceRefresh ? 'ghu_fresh' : 'ghu_revoked',
            expiresAt: Date.now() + 3600_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        const auth = new Headers(init?.headers).get('Authorization');
        if (auth === 'Bearer ghu_revoked') {
          return new Response(JSON.stringify({ message: 'Bad credentials' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const recovered = await hydrateOAuthSession();
    expect(recovered.authenticated).toBe(true);
    expect(recovered.accessToken).toBe('ghu_fresh');
    expect(tokenBodies).toEqual([{}, { forceRefresh: true }]);
  });

  it('blocks hydration during sign-out, rejects ghost viewer IDs, and rechecks offlineMode after auth wait', async () => {
    // 1. Hydration started while /api/auth/logout is still pending is blocked
    __setPatPolicyStatusForTests('pending');
    let resolveLogout!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/logout') {
        return new Promise<Response>((resolve) => {
          resolveLogout = resolve;
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_should_not_hydrate', expiresAt: Date.now() + 60_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    });

    const signOutPromise = signOutAll();
    await vi.waitFor(() => expect(resolveLogout).toBeTypeOf('function'));
    const blockedHydration = await hydrateOAuthSession();
    expect(blockedHydration.authenticated).toBe(false);
    resolveLogout(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await signOutPromise;
    expect(getAuthSessionSnapshot().oauthToken).toBe('');

    // 2. Malformed/ghost viewer response (id: 0) must NOT wipe workspace
    __resetAuthSessionForTests();
    await db.drafts.put({
      key: 'new-issue',
      title: 'Important draft',
      body: 'Keep on malformed viewer',
      updatedAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: '',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/token') {
        return new Response(
          JSON.stringify({ authenticated: true, accessToken: 'ghu_alice', expiresAt: Date.now() + 60_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    const ghostRes = await hydrateOAuthSession();
    expect(ghostRes.status).toBe('transient_error');
    expect(await db.drafts.count()).toBe(1);
    expect(getAuthSessionSnapshot().hydrating).toBe(false);

    // 3. Toggling offlineMode during config wait prevents sending a PAT mutation
    __resetAuthSessionForTests();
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
    await db.mutations.put({
      id: 'mut-offline-toggle',
      actorId: 101,
      repoFullName: 'acme/app',
      entityType: 'issue',
      entityKey: 'acme/app#1',
      op: 'update_issue',
      payload: { issueNumber: 1, title: 'Offline edit' },
      description: 'Edit',
      status: 'pending',
      retries: 0,
      createdAt: new Date().toISOString(),
    });
    await updateSettings({
      githubToken: 'ghp_alice',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      offlineMode: false,
    });
    __setPatPolicyStatusForTests('pending');
    let resolveCfg!: (res: Response) => void;
    const ghCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/config') {
        return new Promise<Response>((resolve) => {
          resolveCfg = resolve;
        });
      }
      if (url.startsWith('https://api.github.com/')) ghCalls.push(url);
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    const flushP = syncEngine.flushMutations();
    await vi.waitFor(() => expect(resolveCfg).toBeTypeOf('function'));
    await updateSettings({ offlineMode: true });
    resolveCfg(
      new Response(
        JSON.stringify({ oauthEnabled: false, clientId: 'Iv23test', patDisabled: false }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await flushP;
    expect(ghCalls).toEqual([]);
    expect((await db.mutations.get('mut-offline-toggle'))?.status).toBe('pending');
  });
});
