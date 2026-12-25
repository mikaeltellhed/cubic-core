import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decryptSession,
  encryptSession,
  handleRequest,
  timingSafeEqualStrings,
  type WorkerEnv,
} from './index';

const TEST_ENV: WorkerEnv = {
  GITHUB_CLIENT_ID: 'Iv23livgohMysE7sLDTS',
  GITHUB_CLIENT_SECRET: 'test-client-secret-value',
  SESSION_SECRET: 'super-secret-32-byte-session-key-for-tests!',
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
    };

    const encrypted = await encryptSession(payload, TEST_ENV.SESSION_SECRET!);
    expect(encrypted).not.toContain('ghu_short_lived_token');
    expect(encrypted).not.toContain('ghr_long_lived_refresh');

    const decrypted = await decryptSession(encrypted, TEST_ENV.SESSION_SECRET!);
    expect(decrypted).toEqual(payload);

    // Wrong key fails cleanly
    expect(await decryptSession(encrypted, 'different-secret-key-value-12345')).toBeNull();

    // Tampering a single character fails GCM authentication tag verification
    const flipped =
      encrypted.slice(0, -1) + (encrypted.endsWith('A') ? 'B' : 'A');
    expect(await decryptSession(flipped, TEST_ENV.SESSION_SECRET!)).toBeNull();
  });

  it('compares state tokens in constant time', async () => {
    expect(await timingSafeEqualStrings('abc123', 'abc123')).toBe(true);
    expect(await timingSafeEqualStrings('abc123', 'abc124')).toBe(false);
    expect(await timingSafeEqualStrings('abc123', 'abc1234')).toBe(false);
  });
});

describe('Auth Broker Worker OAuth flow & CSRF protections', () => {
  it('reports oauthEnabled accurately based on runtime secrets', async () => {
    const enabledRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/config'),
      TEST_ENV
    );
    expect(enabledRes.status).toBe(200);
    expect(await enabledRes.json()).toEqual({
      oauthEnabled: true,
      clientId: TEST_ENV.GITHUB_CLIENT_ID,
    });

    const disabledRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/config'),
      { GITHUB_CLIENT_ID: TEST_ENV.GITHUB_CLIENT_ID }
    );
    expect(await disabledRes.json()).toEqual({
      oauthEnabled: false,
      clientId: TEST_ENV.GITHUB_CLIENT_ID,
    });
  });

  it('sets HttpOnly Secure state cookie on /api/auth/login and rejects mismatched state on callback', async () => {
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
    const state = location.searchParams.get('state')!;
    expect(state.length).toBeGreaterThan(20);

    const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain(`cubic_oauth_state=${state}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');

    // Mismatched state is rejected without hitting GitHub
    const badCb = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/callback?code=abc&state=wrong', {
        headers: { Cookie: `cubic_oauth_state=${state}` },
      }),
      TEST_ENV
    );
    expect(badCb.status).toBe(302);
    expect(badCb.headers.get('Location')).toBe('/?auth_error=invalid_state');
  });

  it('exchanges OAuth code, stores encrypted HttpOnly cookie, hydrates token, and silently refreshes', async () => {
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

    // 1. Callback with valid state
    const cbRes = await handleRequest(
      new Request('https://cubicissues.dev/api/auth/callback?code=gh_code_1&state=valid-state-xyz', {
        headers: { Cookie: 'cubic_oauth_state=valid-state-xyz' },
      }),
      TEST_ENV
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('Location')).toBe('/?auth=ok');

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

  it('locks down Device Flow proxy to same-origin and allowlisted client_id', async () => {
    // Rejects cross-origin
    const crossOrigin = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://attacker.test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: TEST_ENV.GITHUB_CLIENT_ID }),
      }),
      TEST_ENV
    );
    expect(crossOrigin.status).toBe(403);

    // Rejects unauthorized client_id
    const badClient = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://cubicissues.dev', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: 'Iv_someone_elses_app' }),
      }),
      TEST_ENV
    );
    expect(badClient.status).toBe(403);

    // Rejects oversized payloads
    const huge = await handleRequest(
      new Request('https://cubicissues.dev/api/github-device/code', {
        method: 'POST',
        headers: { Origin: 'https://cubicissues.dev', 'Content-Type': 'application/json' },
        body: 'x'.repeat(3000),
      }),
      TEST_ENV
    );
    expect(huge.status).toBe(413);
  });
});
