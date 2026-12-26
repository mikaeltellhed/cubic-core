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
import { renderMarkdownToHtml } from '../utils/markdown';

beforeEach(async () => {
  __resetAuthSessionForTests();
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
    await updateSettings({
      githubToken: 'ghp_secret_pat',
      viewer: { id: 101, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
      activeRepo: 'acme/private-app',
    });

    await signOutAll();

    expect(await db.repos.count()).toBe(0);
    expect(await db.issues.count()).toBe(0);
    expect(await db.drafts.count()).toBe(0);
    expect(await db.mutations.count()).toBe(0);
    const settings = await db.settings.get('singleton');
    expect(settings?.githubToken).toBe('');
    expect(settings?.viewer).toBeNull();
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

    await prepareForAccountSwitch(202);
    expect(await db.repos.count()).toBe(0);
    expect((await db.settings.get('singleton'))?.activeRepo).toBe('all');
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
    expect(fetchMock).toHaveBeenCalledTimes(1);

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
  });
});
