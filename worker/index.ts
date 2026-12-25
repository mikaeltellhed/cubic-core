/**
 * Cubic Auth Broker Cloudflare Worker
 *
 * Security model:
 * - Static SPA assets (`dist/`) are served directly at the edge via Workers Static Assets.
 * - Zero GitHub Issues API traffic flows through this Worker (the browser talks directly
 *   to https://api.github.com).
 * - This Worker handles ONLY authentication:
 *     GET  /api/auth/config      -> Reports whether 1-click OAuth is configured on this host
 *     GET  /api/auth/login       -> Starts GitHub OAuth Web Flow with CSRF state cookie
 *     GET  /api/auth/callback    -> Exchanges code with GITHUB_CLIENT_SECRET and sets
 *                                   AES-256-GCM encrypted HttpOnly session cookie
 *     POST /api/auth/token       -> Same-origin only; returns short-lived access token
 *                                   for in-memory browser use & refreshes transparently
 *     POST /api/auth/logout      -> Same-origin only; clears HttpOnly session cookie
 *     POST /api/github-device/*  -> Locked-down same-origin Device Flow fallback (for forks
 *                                   or setups without GITHUB_CLIENT_SECRET)
 *
 * Secrets (set in Cloudflare Dashboard -> Settings -> Variables and Secrets, NEVER in git):
 *   - GITHUB_CLIENT_SECRET
 *   - SESSION_SECRET (32+ random bytes, e.g. `openssl rand -base64 32`)
 */

export interface WorkerEnv {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
  ALLOWED_CLIENT_IDS?: string;
}

export interface StoredSession {
  accessToken: string;
  expiresAt?: number; // epoch ms
  refreshToken?: string;
  refreshExpiresAt?: number; // epoch ms
}

const DEFAULT_CLIENT_ID = 'Iv23livgohMysE7sLDTS';
const SESSION_COOKIE_NAME = 'cubic_session';
const STATE_COOKIE_NAME = 'cubic_oauth_state';
const REFRESH_BUFFER_MS = 5 * 60 * 1000; // Refresh 5 minutes before expiry
const MAX_DEVICE_BODY_BYTES = 2048;

const DEVICE_ROUTES: Record<string, string> = {
  '/api/github-device/code': 'https://github.com/login/device/code',
  '/api/github-device/token': 'https://github.com/login/oauth/access_token',
};

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders?: HeadersInit
): Response {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') {
        headers.append(key, value);
      } else {
        headers.set(key, value);
      }
    });
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function redirectResponse(location: string, cookies: string[] = []): Response {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set('Location', location);
  for (const c of cookies) {
    headers.append('Set-Cookie', c);
  }
  return new Response(null, { status: 302, headers });
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/** Constant-time string comparison via fixed-length SHA-256 digests */
export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i++) {
    diff |= va[i] ^ vb[i];
  }
  return diff === 0 && a.length === b.length;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSession(session: StoredSession, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(session));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  );
  const combined = new Uint8Array(iv.length + ciphertext.length);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.length);
  return toBase64Url(combined);
}

export async function decryptSession(token: string, secret: string): Promise<StoredSession | null> {
  const combined = fromBase64Url(token);
  if (!combined || combined.length < 28) return null;
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  try {
    const key = await deriveAesKey(secret);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    const parsed = JSON.parse(new TextDecoder().decode(decrypted)) as Partial<StoredSession>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : undefined,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      refreshExpiresAt:
        typeof parsed.refreshExpiresAt === 'number' ? parsed.refreshExpiresAt : undefined,
    };
  } catch {
    return null;
  }
}

function parseCookies(header: string | null): Record<string, string> {
  const map: Record<string, string> = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) map[name] = val;
  }
  return map;
}

function buildCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean; path?: string }
): string {
  const parts = [
    `${name}=${value}`,
    `Path=${options.path ?? '/api/auth'}`,
    `Max-Age=${options.maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function isSecureRequest(url: URL): boolean {
  return url.protocol === 'https:';
}

function isSameOriginPost(request: Request, url: URL): boolean {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== url.origin) {
    return false;
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite && fetchSite !== 'same-origin') {
    return false;
  }
  return true;
}

function getClientId(env: WorkerEnv): string {
  return (env.GITHUB_CLIENT_ID ?? DEFAULT_CLIENT_ID).trim();
}

function isOAuthConfigured(env: WorkerEnv): boolean {
  return Boolean(
    getClientId(env) &&
      env.GITHUB_CLIENT_SECRET?.trim() &&
      env.SESSION_SECRET?.trim() &&
      env.SESSION_SECRET.trim().length >= 16
  );
}

interface GitHubTokenExchangeResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

function toStoredSession(data: GitHubTokenExchangeResponse): StoredSession | null {
  if (!data.access_token) return null;
  const now = Date.now();
  return {
    accessToken: data.access_token,
    expiresAt: typeof data.expires_in === 'number' ? now + data.expires_in * 1000 : undefined,
    refreshToken: data.refresh_token || undefined,
    refreshExpiresAt:
      typeof data.refresh_token_expires_in === 'number'
        ? now + data.refresh_token_expires_in * 1000
        : undefined,
  };
}

function sessionMaxAgeSeconds(session: StoredSession): number {
  const now = Date.now();
  if (session.refreshExpiresAt && session.refreshExpiresAt > now) {
    return Math.max(60, Math.floor((session.refreshExpiresAt - now) / 1000));
  }
  if (session.refreshToken) {
    return 180 * 24 * 60 * 60; // 180 days
  }
  if (session.expiresAt && session.expiresAt > now) {
    return Math.max(60, Math.floor((session.expiresAt - now) / 1000));
  }
  return 30 * 24 * 60 * 60; // 30 days
}

async function exchangeOAuthCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<GitHubTokenExchangeResponse> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'cubic-issues-worker',
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
    }),
  });
  if (!res.ok) {
    return { error: `http_${res.status}` };
  }
  return (await res.json()) as GitHubTokenExchangeResponse;
}

async function refreshOAuthToken(params: {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<GitHubTokenExchangeResponse> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'cubic-issues-worker',
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
    }),
  });
  if (!res.ok) {
    return { error: `http_${res.status}` };
  }
  return (await res.json()) as GitHubTokenExchangeResponse;
}

async function handleDeviceProxy(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const target = DEVICE_ROUTES[url.pathname];
  if (!target) return jsonResponse({ error: 'Not found' }, 404);

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (!isSameOriginPost(request, url)) {
    return jsonResponse({ error: 'Cross-origin requests are not allowed' }, 403);
  }

  const contentLength = Number(request.headers.get('Content-Length') ?? '0');
  if (contentLength > MAX_DEVICE_BODY_BYTES) {
    return jsonResponse({ error: 'Request payload too large' }, 413);
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_DEVICE_BODY_BYTES) {
    return jsonResponse({ error: 'Request payload too large' }, 413);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  const clientId = typeof parsed.client_id === 'string' ? parsed.client_id.trim() : '';
  const allowedIds = new Set(
    (env.ALLOWED_CLIENT_IDS ?? getClientId(env))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (!clientId || !allowedIds.has(clientId)) {
    return jsonResponse({ error: 'Unauthorized client_id' }, 403);
  }

  // Whitelist strictly the RFC 8628 parameters so this endpoint cannot be abused
  const sanitizedPayload: Record<string, string> = { client_id: clientId };
  if (url.pathname === '/api/github-device/token') {
    if (typeof parsed.device_code !== 'string' || !parsed.device_code.trim()) {
      return jsonResponse({ error: 'Missing device_code' }, 400);
    }
    sanitizedPayload.device_code = parsed.device_code.trim();
    sanitizedPayload.grant_type = 'urn:ietf:params:oauth:grant-type:device_code';
  }

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'cubic-issues-worker',
      },
      body: JSON.stringify(sanitizedPayload),
    });

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json; charset=utf-8',
      },
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'github_device_proxy_failed',
        path: url.pathname,
        message: err instanceof Error ? err.message : String(err),
      })
    );
    return jsonResponse({ error: 'Upstream GitHub Device Flow request failed' }, 502);
  }
}

export async function handleRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const secure = isSecureRequest(url);
  const clientId = getClientId(env);

  // 1. Auth configuration discovery (public, non-sensitive)
  if (url.pathname === '/api/auth/config' && request.method === 'GET') {
    return jsonResponse({
      oauthEnabled: isOAuthConfigured(env),
      clientId,
    });
  }

  // 2. 1-click GitHub OAuth login start
  if (url.pathname === '/api/auth/login' && request.method === 'GET') {
    if (!isOAuthConfigured(env)) {
      return redirectResponse('/?auth_error=oauth_not_configured');
    }
    const state = randomToken(32);
    const redirectUri = `${url.origin}/api/auth/callback`;
    const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
    authorizeUrl.searchParams.set('client_id', clientId);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('state', state);

    const stateCookie = buildCookie(STATE_COOKIE_NAME, state, {
      maxAge: 600,
      secure,
    });
    return redirectResponse(authorizeUrl.toString(), [stateCookie]);
  }

  // 3. GitHub OAuth callback
  if (url.pathname === '/api/auth/callback' && request.method === 'GET') {
    const clearStateCookie = buildCookie(STATE_COOKIE_NAME, '', { maxAge: 0, secure });

    if (!isOAuthConfigured(env)) {
      return redirectResponse('/?auth_error=oauth_not_configured', [clearStateCookie]);
    }

    const ghError = url.searchParams.get('error');
    if (ghError) {
      return redirectResponse(`/?auth_error=${encodeURIComponent(ghError)}`, [clearStateCookie]);
    }

    const code = url.searchParams.get('code')?.trim() ?? '';
    const state = url.searchParams.get('state')?.trim() ?? '';
    const cookies = parseCookies(request.headers.get('Cookie'));
    const expectedState = cookies[STATE_COOKIE_NAME] ?? '';

    if (!code || !state || !expectedState || !(await timingSafeEqualStrings(state, expectedState))) {
      return redirectResponse('/?auth_error=invalid_state', [clearStateCookie]);
    }

    try {
      const tokenData = await exchangeOAuthCode({
        clientId,
        clientSecret: env.GITHUB_CLIENT_SECRET!.trim(),
        code,
        redirectUri: `${url.origin}/api/auth/callback`,
      });
      const session = toStoredSession(tokenData);
      if (!session) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'oauth_code_exchange_rejected',
            error: tokenData.error ?? 'missing_access_token',
          })
        );
        return redirectResponse(
          `/?auth_error=${encodeURIComponent(tokenData.error ?? 'exchange_failed')}`,
          [clearStateCookie]
        );
      }

      const encrypted = await encryptSession(session, env.SESSION_SECRET!.trim());
      const sessionCookie = buildCookie(SESSION_COOKIE_NAME, encrypted, {
        maxAge: sessionMaxAgeSeconds(session),
        secure,
      });
      return redirectResponse('/?auth=ok', [clearStateCookie, sessionCookie]);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'oauth_callback_exception',
          message: err instanceof Error ? err.message : String(err),
        })
      );
      return redirectResponse('/?auth_error=exchange_failed', [clearStateCookie]);
    }
  }

  // 4. Same-origin short-lived token hydration + silent refresh
  if (url.pathname === '/api/auth/token' && request.method === 'POST') {
    if (!isSameOriginPost(request, url)) {
      return jsonResponse({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    if (!isOAuthConfigured(env)) {
      return jsonResponse({ authenticated: false });
    }

    const cookies = parseCookies(request.headers.get('Cookie'));
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      return jsonResponse({ authenticated: false });
    }

    const sessionSecret = env.SESSION_SECRET!.trim();
    const clearSession = buildCookie(SESSION_COOKIE_NAME, '', { maxAge: 0, secure });
    const session = await decryptSession(rawCookie, sessionSecret);
    if (!session) {
      return jsonResponse({ authenticated: false }, 200, { 'Set-Cookie': clearSession });
    }

    let forceRefresh = false;
    try {
      const text = await request.text();
      if (text) {
        const body = JSON.parse(text) as { forceRefresh?: boolean };
        forceRefresh = Boolean(body.forceRefresh);
      }
    } catch {
      // Ignore empty/non-JSON body
    }

    const now = Date.now();
    const needsRefresh =
      forceRefresh || (typeof session.expiresAt === 'number' && session.expiresAt - now < REFRESH_BUFFER_MS);

    if (needsRefresh && session.refreshToken) {
      try {
        const refreshed = await refreshOAuthToken({
          clientId,
          clientSecret: env.GITHUB_CLIENT_SECRET!.trim(),
          refreshToken: session.refreshToken,
        });
        const nextSession = toStoredSession(refreshed);
        if (!nextSession) {
          console.error(
            JSON.stringify({
              level: 'warn',
              event: 'oauth_refresh_rejected',
              error: refreshed.error ?? 'refresh_failed',
            })
          );
          return jsonResponse({ authenticated: false }, 200, { 'Set-Cookie': clearSession });
        }
        const encrypted = await encryptSession(nextSession, sessionSecret);
        const rotatedCookie = buildCookie(SESSION_COOKIE_NAME, encrypted, {
          maxAge: sessionMaxAgeSeconds(nextSession),
          secure,
        });
        return jsonResponse(
          {
            authenticated: true,
            accessToken: nextSession.accessToken,
            expiresAt: nextSession.expiresAt ?? null,
          },
          200,
          { 'Set-Cookie': rotatedCookie }
        );
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'oauth_refresh_exception',
            message: err instanceof Error ? err.message : String(err),
          })
        );
        return jsonResponse({ error: 'Token refresh failed' }, 502);
      }
    }

    // If token is already expired and we have no refresh token, sign out cleanly
    if (typeof session.expiresAt === 'number' && session.expiresAt <= now) {
      return jsonResponse({ authenticated: false }, 200, { 'Set-Cookie': clearSession });
    }

    return jsonResponse({
      authenticated: true,
      accessToken: session.accessToken,
      expiresAt: session.expiresAt ?? null,
    });
  }

  // 5. Same-origin logout
  if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
    if (!isSameOriginPost(request, url)) {
      return jsonResponse({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    const clearSession = buildCookie(SESSION_COOKIE_NAME, '', { maxAge: 0, secure });
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearSession });
  }

  // 6. Locked-down Device Flow fallback
  if (url.pathname in DEVICE_ROUTES) {
    return handleDeviceProxy(request, url, env);
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleRequest(request, env);
  },
};
