import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildOpenGraphMeta,
  computePkceChallenge,
  decryptSession,
  encryptSession,
  handleRequest,
  rewriteOpenGraphHtml,
  timingSafeEqualStrings,
  type WorkerEnv,
} from './index';

const TEST_ENV: WorkerEnv = {
  GITHUB_CLIENT_ID: 'Iv23livgohMysE7sLDTS',
  GITHUB_CLIENT_SECRET: 'test-client-secret-value',
  SESSION_SECRET: 'super-secret-32-byte-session-key-for-tests!',
};

const DEVICE_ONLY_ENV: WorkerEnv = {
  GITHUB_CLIENT_ID: 'Iv23livgohMysE7sLDTS',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Auth Broker Worker crypto & security primitives', () => {
  it('encrypts and decrypts sessions with AES-256-GCM and rejects tampered ciphertext', async () => {
    const payload = {
      accessToken: 'ghu_short_lived_token',
      expiresAt: Date.now() + 28_800_000,
      refreshToken: 'ghr_long_lived_refresh',
      refreshExpiresAt: Date.now() + 15_000_000_000,
      createdAt: Date.now(),
      maxSessionExpiresAt: Date.now() + 2_592_000_000,
    };

    const encrypted = await encryptSession(payload, TEST_ENV.SESSION_SECRET!);
    expect(encrypted).not.toContain('ghu_short_lived_token');
    expect(encrypted).not.toContain('ghr_long_lived_refresh');

    const decrypted = await decryptSession(encrypted, TEST_ENV.SESSION_SECRET!);
    expect(decrypted).toEqual(payload);

    // Wrong key fails cleanly
    expect(await decryptSession(encrypted, 'different-secret-key-value-1234567890')).toBeNull();

    // Tampering a single character fails GCM authentication tag verification
    const flipped = encrypted.slice(0, -1) + (encrypted.endsWith('A') ? 'B' : 'A');
    expect(await decryptSession(flipped, TEST_ENV.SESSION_SECRET!)).toBeNull();
  });

  it('compares state tokens in constant time', async () => {
    expect(await timingSafeEqualStrings('abc123', 'abc123')).toBe(true);
    expect(await timingSafeEqualStrings('abc123', 'abc124')).toBe(false);
    expect(await timingSafeEqualStrings('abc123', 'abc1234')).toBe(false);
  });
});

describe('Auth Broker Worker OAuth flow, PKCE, expiry & CSRF protections', () => {
  it('rejects weak or short SESSION_SECRET in /api/auth/config', async () => {
    const enabledRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/config'),
      TEST_ENV
    );
    expect(await enabledRes.json()).toEqual({
      oauthEnabled: true,
      clientId: TEST_ENV.GITHUB_CLIENT_ID,
      patDisabled: false,
    });

    const shortSecret = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/config'),
      { ...TEST_ENV, SESSION_SECRET: 'too-short-16-chr' }
    );
    expect(await shortSecret.json()).toEqual({
      oauthEnabled: false,
      clientId: TEST_ENV.GITHUB_CLIENT_ID,
      patDisabled: false,
    });

    const lowEntropy = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/config'),
      { ...TEST_ENV, SESSION_SECRET: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
    );
    expect(await lowEntropy.json()).toEqual({
      oauthEnabled: false,
      clientId: TEST_ENV.GITHUB_CLIENT_ID,
      patDisabled: false,
    });
  });

  it('reports patDisabled in /api/auth/config and disables Device Flow when DISABLE_PAT is truthy', async () => {
    for (const val of ['true', '1', 'YES', true] as const) {
      const cfgRes = await handleRequest(
        new Request('https://cubic.acme.dev/api/auth/config'),
        { ...TEST_ENV, DISABLE_PAT: val }
      );
      expect(await cfgRes.json()).toEqual({
        oauthEnabled: true,
        clientId: TEST_ENV.GITHUB_CLIENT_ID,
        patDisabled: true,
      });
    }

    for (const val of ['false', false] as const) {
      const falseCfg = await handleRequest(
        new Request('https://cubic.acme.dev/api/auth/config'),
        { ...TEST_ENV, DISABLE_PAT: val }
      );
      expect(await falseCfg.json()).toEqual({
        oauthEnabled: true,
        clientId: TEST_ENV.GITHUB_CLIENT_ID,
        patDisabled: false,
      });
    }

    const deviceBlocked = await handleRequest(
      new Request('https://cubic.acme.dev/api/github-device/code', {
        method: 'POST',
        headers: {
          Origin: 'https://cubic.acme.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ client_id: DEVICE_ONLY_ENV.GITHUB_CLIENT_ID }),
      }),
      { ...DEVICE_ONLY_ENV, DISABLE_PAT: 'true' }
    );
    expect(deviceBlocked.status).toBe(403);
  });

  it('returns 502 without clearing the session cookie when GitHub refresh fails with 5xx', async () => {
    const expiredSession = await encryptSession(
      {
        accessToken: 'ghu_expired',
        expiresAt: Date.now() - 60_000,
        refreshToken: 'ghr_valid_refresh',
        refreshExpiresAt: Date.now() + 86_400_000,
        createdAt: Date.now() - 3600_000,
        maxSessionExpiresAt: Date.now() + 86_400_000,
      },
      TEST_ENV.SESSION_SECRET!
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 })
    );

    const res = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/token', {
        method: 'POST',
        headers: {
          Origin: 'https://cubicissues.dev',
          Cookie: `cubic_session=${expiredSession}`,
        },
      }),
      TEST_ENV
    );
    expect(res.status).toBe(502);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('sets HttpOnly Secure state+PKCE cookie on /api/auth/login and rejects mismatched state', async () => {
    const loginRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/login'),
      TEST_ENV
    );
    expect(loginRes.status).toBe(302);
    const location = new URL(loginRes.headers.get('Location')!);
    expect(location.origin).toBe('https://github.com');
    expect(location.pathname).toBe('/login/oauth/authorize');
    expect(location.searchParams.get('client_id')).toBe(TEST_ENV.GITHUB_CLIENT_ID);
    expect(location.searchParams.get('redirect_uri')).toBe('https://cubicissues.dev/api/auth/callback');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const state = location.searchParams.get('state')!;
    const challenge = location.searchParams.get('code_challenge')!;
    expect(state.length).toBeGreaterThan(20);
    expect(challenge.length).toBeGreaterThan(20);

    const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');

    // Verify PKCE verifier inside cookie hashes to the sent S256 challenge
    const cookieVal = setCookie.split(';')[0].replace('cubic_oauth_state=', '');
    const [cookieState, verifier] = cookieVal.split('.');
    expect(cookieState).toBe(state);
    expect(await computePkceChallenge(verifier)).toBe(challenge);

    // Mismatched state is rejected without hitting GitHub
    const badCb = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/callback?code=abc&state=wrong', {
        headers: { Cookie: `cubic_oauth_state=${cookieVal}` },
      }),
      TEST_ENV
    );
    expect(badCb.status).toBe(302);
    expect(badCb.headers.get('Location')).toBe('/?auth_error=invalid_state');
  });

  it('exchanges OAuth code with PKCE verifier, stores encrypted HttpOnly cookie, and silently refreshes', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'ghu_initial_token',
            expires_in: 60, // Near expiry (< 5 min buffer) so next /token call triggers refresh
            refresh_token: 'ghr_initial_refresh',
            refresh_token_expires_in: 15_552_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'ghu_refreshed_token',
            expires_in: 28_800,
            refresh_token: 'ghr_rotated_refresh',
            refresh_token_expires_in: 15_552_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    // 1. Callback with valid state.verifier
    const cbRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/callback?code=gh_code_1&state=valid-state-xyz', {
        headers: { Cookie: 'cubic_oauth_state=valid-state-xyz.my-pkce-verifier-123' },
      }),
      TEST_ENV
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('Location')).toBe('/?auth=ok');

    // Confirm PKCE code_verifier was sent to GitHub
    const firstCallInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(firstCallInit.body))).toMatchObject({
      code: 'gh_code_1',
      code_verifier: 'my-pkce-verifier-123',
    });

    const cookies = cbRes.headers.getSetCookie();
    const sessionCookie = cookies.find((c) => c.startsWith('cubic_session='))!;
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('Secure');
    expect(sessionCookie).toContain('Path=/api/auth');
    expect(sessionCookie).not.toContain('ghu_initial_token');

    const cookiePair = sessionCookie.split(';')[0];

    // 2. Cross-origin POST /api/auth/token is blocked with 403
    const evilRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/token', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Cookie: cookiePair,
        },
      }),
      TEST_ENV
    );
    expect(evilRes.status).toBe(403);

    // 3. Same-origin POST /api/auth/token transparently refreshes near-expiry token & rotates cookie
    const tokenRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/token', {
        method: 'POST',
        headers: {
          Origin: 'https://cubicissues.dev',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: cookiePair,
        },
      }),
      TEST_ENV
    );
    expect(tokenRes.status).toBe(200);
    const body = (await tokenRes.json()) as { authenticated: boolean; accessToken: string };
    expect(body.authenticated).toBe(true);
    expect(body.accessToken).toBe('ghu_refreshed_token');
    expect(tokenRes.headers.get('Set-Cookie')).toContain('cubic_session=');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects sessions past absolute maxSessionExpiresAt or refreshExpiresAt', async () => {
    const expiredMax = await encryptSession(
      {
        accessToken: 'ghu_still_fresh_access',
        expiresAt: Date.now() + 3_600_000,
        refreshToken: 'ghr_valid',
        maxSessionExpiresAt: Date.now() - 1000,
      },
      TEST_ENV.SESSION_SECRET!
    );

    const res = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/token', {
        method: 'POST',
        headers: {
          Origin: 'https://cubicissues.dev',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: `cubic_session=${expiredMax}`,
        },
      }),
      TEST_ENV
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: false });
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });

  it('disables Device Flow proxy when OAuth is configured, and strictly validates it otherwise', async () => {
    // Disabled when OAuth is active
    const disabledWhenOAuth = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://cubicissues.dev', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: TEST_ENV.GITHUB_CLIENT_ID }),
      }),
      TEST_ENV
    );
    expect(disabledWhenOAuth.status).toBe(403);

    // Rejects cross-origin when enabled
    const crossOrigin = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://attacker.test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: DEVICE_ONLY_ENV.GITHUB_CLIENT_ID }),
      }),
      DEVICE_ONLY_ENV
    );
    expect(crossOrigin.status).toBe(403);

    // Rejects JSON null without throwing
    const nullBody = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://cubicissues.dev', 'Content-Type': 'application/json' },
        body: 'null',
      }),
      DEVICE_ONLY_ENV
    );
    expect(nullBody.status).toBe(400);

    // Rejects unauthorized client_id
    const badClient = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://cubicissues.dev', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: 'Iv_someone_elses_app' }),
      }),
      DEVICE_ONLY_ENV
    );
    expect(badClient.status).toBe(403);

    // Rejects oversized payloads via streaming limit
    const huge = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://cubicissues.dev', 'Content-Type': 'application/json' },
        body: 'x'.repeat(3000),
      }),
      DEVICE_ONLY_ENV
    );
    expect(huge.status).toBe(413);
  });
});

describe('Worker URL-aware Open Graph previews (Discord / Slack / iMessage)', () => {
  const SAMPLE_HTML = `<!doctype html>
<html>
  <head>
    <meta name="description" content="Default desc" />
    <meta property="og:url" content="https://cubicissues.dev/" />
    <meta property="og:title" content="Cubic — Local-First GitHub Issue Tracker" />
    <meta property="og:description" content="Default OG desc" />
    <meta property="og:image" content="https://cubicissues.dev/og-image.png" />
    <meta property="og:image:width" content="1280" />
    <meta property="og:image:height" content="640" />
    <meta property="og:image:alt" content="Cubic" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="Cubic" />
    <meta name="twitter:description" content="Default Twitter desc" />
    <meta name="twitter:image" content="https://cubicissues.dev/og-image.png" />
    <title>Cubic — Local-First GitHub Issue Tracker</title>
  </head>
  <body></body>
</html>`;

  it('derives compact OG metadata for milestones, issues, and projects without GitHub API calls', () => {
    const ms = buildOpenGraphMeta(new URL('https://cubicissues.dev/madetrail/madetrail-core/milestones/2'));
    expect(ms).toMatchObject({
      ogTitle: 'Milestone #2 · madetrail/madetrail-core',
      ogDescription: 'Open Milestone #2 in madetrail/madetrail-core on Cubic.',
      ogImage: 'https://cubicissues.dev/icon-512.png',
      twitterCard: 'summary',
    });

    const issue = buildOpenGraphMeta(new URL('https://cubicissues.dev/acme/app/issues/42'));
    expect(issue).toMatchObject({
      ogTitle: 'Issue #42 · acme/app',
      ogDescription: 'Open issue #42 in acme/app on Cubic.',
      twitterCard: 'summary',
    });

    const pr = buildOpenGraphMeta(new URL('https://cubicissues.dev/acme/app/pull/53'));
    expect(pr).toMatchObject({
      ogTitle: 'Pull request #53 · acme/app',
      ogDescription: 'Open pull request #53 in acme/app on Cubic.',
      twitterCard: 'summary',
    });

    const pulls = buildOpenGraphMeta(new URL('https://cubicissues.dev/acme/app/pulls'));
    expect(pulls).toMatchObject({
      ogTitle: 'Pull requests · acme/app',
      ogDescription: 'Browse pull requests in acme/app on Cubic.',
      twitterCard: 'summary',
    });

    const report = buildOpenGraphMeta(new URL('https://cubicissues.dev/madetrail/madetrail-core/reports/7'));
    expect(report).toMatchObject({
      ogTitle: 'Report #7 · madetrail/madetrail-core',
      ogDescription: 'Open live report #7 in madetrail/madetrail-core on Cubic.',
      twitterCard: 'summary',
    });

    const reports = buildOpenGraphMeta(new URL('https://cubicissues.dev/reports'));
    expect(reports).toMatchObject({
      ogTitle: 'Reports',
      twitterCard: 'summary',
    });

    const proj = buildOpenGraphMeta(new URL('https://cubicissues.dev/projects/madetrail/4'));
    expect(proj).toMatchObject({
      ogTitle: 'Project #4 · madetrail',
      ogDescription: 'Open Project #4 for madetrail on Cubic.',
      twitterCard: 'summary',
    });

    // Homepage keeps default hero OG tags
    expect(buildOpenGraphMeta(new URL('https://cubicissues.dev/'))).toBeNull();
    // Rejects unsafe/script-like path segments
    expect(buildOpenGraphMeta(new URL('https://cubicissues.dev/%3Cscript%3E/repo/issues/1'))).toBeNull();
  });

  it('rewrites SPA HTML meta tags via ASSETS binding while preserving security headers', async () => {
    const mockAssets = {
      fetch: vi.fn(async () =>
        new Response(SAMPLE_HTML, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self'",
          },
        })
      ),
    };

    const res = await handleRequest(
      new Request('https://cubicissues.dev/madetrail/madetrail-core/milestones/2', {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' },
      }),
      { ...TEST_ENV, ASSETS: mockAssets }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'self'");
    const html = await res.text();
    expect(html).toContain('<title>Milestone #2 · madetrail/madetrail-core — Cubic</title>');
    expect(html).toContain('<meta property="og:title" content="Milestone #2 · madetrail/madetrail-core" />');
    expect(html).toContain('<meta name="twitter:card" content="summary" />');
    expect(html).toContain('<meta property="og:image" content="https://cubicissues.dev/icon-512.png" />');
    expect(html).not.toContain('og-image.png');

    // Verify homepage passes through hero banner untouched
    const homeRes = await handleRequest(
      new Request('https://cubicissues.dev/'),
      { ...TEST_ENV, ASSETS: mockAssets }
    );
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('og-image.png');
    expect(homeHtml).toContain('summary_large_image');

    // Verify HTML attribute escaping in rewriteOpenGraphHtml
    const escaped = rewriteOpenGraphHtml(SAMPLE_HTML, {
      title: 'Test "quoted" <tag>',
      ogTitle: 'Test "quoted" <tag>',
      ogDescription: 'Desc & <more>',
      ogUrl: 'https://cubicissues.dev/',
      ogImage: 'https://cubicissues.dev/icon-512.png',
      ogImageWidth: '512',
      ogImageHeight: '512',
      twitterCard: 'summary',
    });
    expect(escaped).toContain('content="Test &quot;quoted&quot; &lt;tag&gt;"');
    expect(escaped).toContain('content="Desc &amp; &lt;more&gt;"');

    // Special replacement tokens ($', $&, $$) must be inserted literally, never expanded
    const dollarHtml = rewriteOpenGraphHtml(SAMPLE_HTML, {
      title: "Report $' $& $$",
      ogTitle: "Report $' $&",
      ogDescription: "Cost $100 & $'",
      ogUrl: "https://cubicissues.dev/acme/app/reports/130?q=$'",
      ogImage: 'https://cubicissues.dev/icon-512.png',
      ogImageWidth: '512',
      ogImageHeight: '512',
      twitterCard: 'summary',
    });
    expect(dollarHtml).toContain("<title>Report $' $&amp; $$</title>");
    expect(dollarHtml).toContain('content="Cost $100 &amp; $\'"');
  });

  it('returns non-cached 404 for missing /assets/* files instead of SPA HTML fallback', async () => {
    const mockAssets = {
      fetch: vi.fn(async (req: Request | string) => {
        const target = new URL(typeof req === 'string' ? req : req.url);
        if (target.pathname === '/') {
          return new Response(SAMPLE_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('Not Found', { status: 404 });
      }),
    };

    // Missing JS/CSS bundle must return 404 text/plain with Cache-Control: no-store
    const missingJs = await handleRequest(
      new Request('https://cubicissues.dev/assets/vendor-icons-OLDHASH.js'),
      { ...TEST_ENV, ASSETS: mockAssets }
    );
    expect(missingJs.status).toBe(404);
    expect(missingJs.headers.get('Content-Type')).toContain('text/plain');
    expect(missingJs.headers.get('Cache-Control')).toBe('no-store');

    const missingCss = await handleRequest(
      new Request('https://cubicissues.dev/assets/index-OLDHASH.css'),
      { ...TEST_ENV, ASSETS: mockAssets }
    );
    expect(missingCss.status).toBe(404);
    expect(missingCss.headers.get('Cache-Control')).toBe('no-store');

    // SPA deep link falls back to root HTML shell via '/' and rewrites OG metadata
    const spaRes = await handleRequest(
      new Request('https://cubicissues.dev/acme/app/pull/53'),
      { ...TEST_ENV, ASSETS: mockAssets }
    );
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate');
    const html = await spaRes.text();
    expect(html).toContain('Pull request #53 · acme/app');
  });
});
