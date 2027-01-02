/**
 * Cubic Auth Broker Cloudflare Worker
 *
 * Security model:
 * - Static SPA assets (`dist/`) are served directly at the edge via Workers Static Assets.
 * - Zero GitHub Issues API traffic flows through this Worker (the browser talks directly
 *   to https://api.github.com).
 * - This Worker handles ONLY authentication:
 *     GET  /api/auth/config      -> Reports whether 1-click OAuth is configured on this host
 *     GET  /api/auth/login       -> Starts GitHub OAuth Web Flow with CSRF state + S256 PKCE
 *     GET  /api/auth/callback    -> Validates state & PKCE verifier, exchanges code with
 *                                   GITHUB_CLIENT_SECRET, sets AES-256-GCM HttpOnly cookie
 *     POST /api/auth/token       -> Same-origin only; enforces absolute & refresh expiry,
 *                                   returns short-lived access token for in-memory use
 *     POST /api/auth/logout      -> Same-origin only; clears HttpOnly session cookie
 *     POST /api/github-device/*  -> Locked-down Device Flow fallback (disabled automatically
 *                                   whenever production OAuth is configured)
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
  DISABLE_PAT?: string | boolean;
  ASSETS?: { fetch(request: Request | string): Promise<Response> };
}

export interface OpenGraphMeta {
  title: string;
  ogTitle: string;
  ogDescription: string;
  ogUrl: string;
  ogImage: string;
  ogImageWidth: string;
  ogImageHeight: string;
  twitterCard: 'summary' | 'summary_large_image';
}

export interface StoredSession {
  accessToken: string;
  expiresAt?: number; // epoch ms
  refreshToken?: string;
  refreshExpiresAt?: number; // epoch ms
  createdAt?: number; // epoch ms
  maxSessionExpiresAt?: number; // hard upper bound epoch ms (prevents indefinite cookie replay)
}

const DEFAULT_CLIENT_ID = 'Iv23livgohMysE7sLDTS';
const SESSION_COOKIE_NAME = 'cubic_session';
const STATE_COOKIE_NAME = 'cubic_oauth_state';
const REFRESH_BUFFER_MS = 5 * 60 * 1000; // Refresh 5 minutes before expiry
const MAX_ABSOLUTE_SESSION_MS = 30 * 24 * 60 * 60 * 1000; // 30-day hard cap
const MAX_DEVICE_BODY_BYTES = 2048;
const MIN_SESSION_SECRET_LENGTH = 32;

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

/** Computes S256 PKCE code_challenge from code_verifier */
export async function computePkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return toBase64Url(new Uint8Array(digest));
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
    if (!parsed || typeof parsed !== 'object' || typeof parsed.accessToken !== 'string' || !parsed.accessToken) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : undefined,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      refreshExpiresAt:
        typeof parsed.refreshExpiresAt === 'number' ? parsed.refreshExpiresAt : undefined,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : undefined,
      maxSessionExpiresAt:
        typeof parsed.maxSessionExpiresAt === 'number' ? parsed.maxSessionExpiresAt : undefined,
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

function isStrongSessionSecret(secret: string | undefined): boolean {
  const trimmed = secret?.trim() ?? '';
  if (trimmed.length < MIN_SESSION_SECRET_LENGTH) return false;
  // Reject trivial repeated-character placeholders
  if (new Set(trimmed).size < 8) return false;
  return true;
}

function isOAuthConfigured(env: WorkerEnv): boolean {
  return Boolean(
    getClientId(env) &&
      env.GITHUB_CLIENT_SECRET?.trim() &&
      isStrongSessionSecret(env.SESSION_SECRET)
  );
}

function isPatDisabled(env: WorkerEnv): boolean {
  if (typeof env.DISABLE_PAT === 'boolean') return env.DISABLE_PAT;
  const raw = String(env.DISABLE_PAT ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

/** Reads a request body as UTF-8 while enforcing a strict streaming byte cap */
async function readTextWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const contentLength = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return null;
  }
  if (!request.body) {
    return '';
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

interface GitHubTokenExchangeResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
  transient?: boolean;
}

function toStoredSession(
  data: GitHubTokenExchangeResponse,
  existingMaxExpiry?: number
): StoredSession | null {
  if (!data.access_token) return null;
  const now = Date.now();
  const maxSessionExpiresAt = existingMaxExpiry ?? now + MAX_ABSOLUTE_SESSION_MS;
  return {
    accessToken: data.access_token,
    expiresAt: typeof data.expires_in === 'number' ? now + data.expires_in * 1000 : undefined,
    refreshToken: data.refresh_token || undefined,
    refreshExpiresAt:
      typeof data.refresh_token_expires_in === 'number'
        ? now + data.refresh_token_expires_in * 1000
        : undefined,
    createdAt: now,
    maxSessionExpiresAt,
  };
}

function sessionMaxAgeSeconds(session: StoredSession): number {
  const now = Date.now();
  const candidates: number[] = [];
  if (session.maxSessionExpiresAt && session.maxSessionExpiresAt > now) {
    candidates.push(session.maxSessionExpiresAt - now);
  }
  if (session.refreshExpiresAt && session.refreshExpiresAt > now) {
    candidates.push(session.refreshExpiresAt - now);
  }
  if (!session.refreshToken && session.expiresAt && session.expiresAt > now) {
    candidates.push(session.expiresAt - now);
  }
  const effectiveMs =
    candidates.length > 0 ? Math.min(...candidates) : MAX_ABSOLUTE_SESSION_MS;
  return Math.max(60, Math.floor(effectiveMs / 1000));
}

async function exchangeOAuthCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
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
      code_verifier: params.codeVerifier,
    }),
  });
  if (!res.ok) {
    return {
      error: `http_${res.status}`,
      transient: res.status >= 500 || res.status === 429,
    };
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
    return {
      error: `http_${res.status}`,
      transient: res.status >= 500 || res.status === 429,
    };
  }
  return (await res.json()) as GitHubTokenExchangeResponse;
}

async function handleDeviceProxy(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const target = DEVICE_ROUTES[url.pathname];
  if (!target) return jsonResponse({ error: 'Not found' }, 404);

  // When production 1-click OAuth is configured or PAT/token auth is disabled, disable Device Flow
  if (isOAuthConfigured(env) || isPatDisabled(env)) {
    return jsonResponse({ error: 'Device Flow is disabled on this host' }, 403);
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (!isSameOriginPost(request, url)) {
    return jsonResponse({ error: 'Cross-origin requests are not allowed' }, 403);
  }

  const rawBody = await readTextWithLimit(request, MAX_DEVICE_BODY_BYTES);
  if (rawBody === null) {
    return jsonResponse({ error: 'Request payload too large' }, 413);
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  if (!parsedUnknown || typeof parsedUnknown !== 'object' || Array.isArray(parsedUnknown)) {
    return jsonResponse({ error: 'Invalid JSON object payload' }, 400);
  }

  const parsed = parsedUnknown as Record<string, unknown>;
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

const SAFE_ROUTE_SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
const RESERVED_ROUTE_SEGMENTS = new Set([
  'inbox',
  'my-issues',
  'issues',
  'pulls',
  'reports',
  'projects',
  'milestones',
  'labels',
  'views',
  'settings',
  'api',
]);

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Derives privacy-preserving, URL-based Open Graph metadata for deep links
 * (Discord, Slack, iMessage, etc.) without making any GitHub API calls or leaking private data.
 * Returns null for the homepage or unrecognized paths so the default hero OG tags remain intact.
 */
export function buildOpenGraphMeta(url: URL): OpenGraphMeta | null {
  const segments = url.pathname.split('/').filter(Boolean).map(decodePathSegment);
  if (segments.length === 0) return null;

  const origin = url.origin;
  const compactImage = `${origin}/icon-512.png`;
  const canonicalUrl = `${origin}${url.pathname}`;

  const compact = (ogTitle: string, ogDescription: string): OpenGraphMeta => ({
    title: `${ogTitle} — Cubic`,
    ogTitle,
    ogDescription,
    ogUrl: canonicalUrl,
    ogImage: compactImage,
    ogImageWidth: '512',
    ogImageHeight: '512',
    twitterCard: 'summary',
  });

  const [first, second, third, fourth] = segments;

  if (first === 'projects') {
    if (second && third && SAFE_ROUTE_SEGMENT.test(second) && /^\d+$/.test(third) && Number(third) > 0) {
      return compact(
        `Project #${Number(third)} · ${second}`,
        `Open Project #${Number(third)} for ${second} on Cubic.`
      );
    }
    return compact('Projects', 'View GitHub Projects v2 on Cubic.');
  }

  if (first === 'inbox') {
    return compact('Inbox', 'Triage unread GitHub issues on Cubic.');
  }
  if (first === 'my-issues') {
    return compact('My issues', 'View assigned and authored GitHub issues on Cubic.');
  }
  if (first === 'pulls') {
    return compact('Pull requests', 'Browse and discuss GitHub pull requests on Cubic.');
  }
  if (first === 'reports') {
    return compact('Reports', 'Explore live SQL & chart reports backed by GitHub Discussions on Cubic.');
  }
  if (first === 'milestones') {
    return compact('Milestones', 'Track GitHub repository milestones and release progress on Cubic.');
  }
  if (first === 'labels') {
    return compact('Labels', 'Browse and manage GitHub issue labels on Cubic.');
  }

  if (
    !RESERVED_ROUTE_SEGMENTS.has(first) &&
    second &&
    SAFE_ROUTE_SEGMENT.test(first) &&
    SAFE_ROUTE_SEGMENT.test(second)
  ) {
    const repoFullName = `${first}/${second}`;
    if (third === 'issues') {
      if (fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
        const num = Number(fourth);
        return compact(`Issue #${num} · ${repoFullName}`, `Open issue #${num} in ${repoFullName} on Cubic.`);
      }
      return compact(`Issues · ${repoFullName}`, `Browse issues in ${repoFullName} on Cubic.`);
    }
    if (third === 'pull' && fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
      const num = Number(fourth);
      return compact(`Pull request #${num} · ${repoFullName}`, `Open pull request #${num} in ${repoFullName} on Cubic.`);
    }
    if (third === 'pulls') {
      return compact(`Pull requests · ${repoFullName}`, `Browse pull requests in ${repoFullName} on Cubic.`);
    }
    if (third === 'reports') {
      if (fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
        const num = Number(fourth);
        return compact(
          `Report #${num} · ${repoFullName}`,
          `Open live report #${num} in ${repoFullName} on Cubic.`
        );
      }
      return compact(`Reports · ${repoFullName}`, `Browse live reports in ${repoFullName} on Cubic.`);
    }
    if (third === 'milestones') {
      if (fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
        const num = Number(fourth);
        return compact(
          `Milestone #${num} · ${repoFullName}`,
          `Open Milestone #${num} in ${repoFullName} on Cubic.`
        );
      }
      return compact(`Milestones · ${repoFullName}`, `View milestones in ${repoFullName} on Cubic.`);
    }
    if (third === 'labels') {
      return compact(`Labels · ${repoFullName}`, `View labels in ${repoFullName} on Cubic.`);
    }
    if (third === 'projects') {
      return compact(`Projects · ${repoFullName}`, `View GitHub Projects linked to ${repoFullName} on Cubic.`);
    }
    return compact(repoFullName, `Open ${repoFullName} issues on Cubic.`);
  }

  return null;
}

/** Rewrites Open Graph, Twitter Card, description, and <title> tags in the SPA HTML shell */
export function rewriteOpenGraphHtml(html: string, meta: OpenGraphMeta): string {
  const title = escapeHtmlAttr(meta.title);
  const ogTitle = escapeHtmlAttr(meta.ogTitle);
  const ogDesc = escapeHtmlAttr(meta.ogDescription);
  const ogUrl = escapeHtmlAttr(meta.ogUrl);
  const ogImg = escapeHtmlAttr(meta.ogImage);

  const replaceMeta = (input: string, attr: 'property' | 'name', key: string, content: string): string => {
    const re = new RegExp(
      `<meta\\s+[^>]*${attr}="${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`,
      'i'
    );
    return input.replace(re, () => `<meta ${attr}="${key}" content="${content}" />`);
  };

  let out = html;
  out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`);
  out = replaceMeta(out, 'name', 'description', ogDesc);
  out = replaceMeta(out, 'property', 'og:url', ogUrl);
  out = replaceMeta(out, 'property', 'og:title', ogTitle);
  out = replaceMeta(out, 'property', 'og:description', ogDesc);
  out = replaceMeta(out, 'property', 'og:image', ogImg);
  out = replaceMeta(out, 'property', 'og:image:width', meta.ogImageWidth);
  out = replaceMeta(out, 'property', 'og:image:height', meta.ogImageHeight);
  out = replaceMeta(out, 'property', 'og:image:alt', ogTitle);
  out = replaceMeta(out, 'name', 'twitter:card', meta.twitterCard);
  out = replaceMeta(out, 'name', 'twitter:title', ogTitle);
  out = replaceMeta(out, 'name', 'twitter:description', ogDesc);
  out = replaceMeta(out, 'name', 'twitter:image', ogImg);
  return out;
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
      patDisabled: isPatDisabled(env),
    });
  }

  // 2. 1-click GitHub OAuth login start (with CSRF state + S256 PKCE)
  if (url.pathname === '/api/auth/login' && request.method === 'GET') {
    if (!isOAuthConfigured(env)) {
      return redirectResponse('/?auth_error=oauth_not_configured');
    }
    const state = randomToken(32);
    const codeVerifier = randomToken(32);
    const codeChallenge = await computePkceChallenge(codeVerifier);
    const redirectUri = `${url.origin}/api/auth/callback`;

    const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
    authorizeUrl.searchParams.set('client_id', clientId);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('code_challenge', codeChallenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');

    const stateCookie = buildCookie(STATE_COOKIE_NAME, `${state}.${codeVerifier}`, {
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
    const rawStateCookie = cookies[STATE_COOKIE_NAME] ?? '';
    const dotIdx = rawStateCookie.indexOf('.');
    const expectedState = dotIdx > 0 ? rawStateCookie.slice(0, dotIdx) : '';
    const codeVerifier = dotIdx > 0 ? rawStateCookie.slice(dotIdx + 1) : '';

    if (
      !code ||
      !state ||
      !expectedState ||
      !codeVerifier ||
      !(await timingSafeEqualStrings(state, expectedState))
    ) {
      return redirectResponse('/?auth_error=invalid_state', [clearStateCookie]);
    }

    try {
      const tokenData = await exchangeOAuthCode({
        clientId,
        clientSecret: env.GITHUB_CLIENT_SECRET!.trim(),
        code,
        redirectUri: `${url.origin}/api/auth/callback`,
        codeVerifier,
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

    const now = Date.now();

    // Enforce absolute maximum session lifetime (prevents indefinite replay of copied cookies)
    if (
      typeof session.maxSessionExpiresAt === 'number' &&
      session.maxSessionExpiresAt <= now
    ) {
      return jsonResponse({ authenticated: false }, 200, { 'Set-Cookie': clearSession });
    }

    let forceRefresh = false;
    try {
      const text = await readTextWithLimit(request, 512);
      if (text) {
        const body = JSON.parse(text) as { forceRefresh?: boolean };
        forceRefresh = Boolean(body && typeof body === 'object' && body.forceRefresh);
      }
    } catch {
      // Ignore empty/non-JSON body
    }

    const needsRefresh =
      forceRefresh ||
      (typeof session.expiresAt === 'number' && session.expiresAt - now < REFRESH_BUFFER_MS);

    if (needsRefresh && session.refreshToken) {
      // Enforce refresh token expiry before calling GitHub
      if (typeof session.refreshExpiresAt === 'number' && session.refreshExpiresAt <= now) {
        return jsonResponse({ authenticated: false }, 200, { 'Set-Cookie': clearSession });
      }
      try {
        const refreshed = await refreshOAuthToken({
          clientId,
          clientSecret: env.GITHUB_CLIENT_SECRET!.trim(),
          refreshToken: session.refreshToken,
        });
        const nextSession = toStoredSession(refreshed, session.maxSessionExpiresAt);
        if (!nextSession) {
          if (refreshed.transient) {
            console.error(
              JSON.stringify({
                level: 'warn',
                event: 'oauth_refresh_transient_failure',
                error: refreshed.error ?? 'upstream_unavailable',
              })
            );
            // Preserve the encrypted session cookie so the client can retry once GitHub recovers
            return jsonResponse({ error: 'Token refresh temporarily unavailable' }, 502);
          }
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

  // Unknown /api/* endpoints return JSON 404
  if (url.pathname.startsWith('/api/')) {
    return jsonResponse({ error: 'Not found' }, 404);
  }

  // Never serve SPA HTML fallback for hashed/static bundle requests under /assets/*
  // (returning text/html with immutable caching causes MIME errors across deployments)
  if (url.pathname.startsWith('/assets/')) {
    return new Response('Not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // 7. Serve SPA static assets with URL-aware Open Graph metadata for deep links
  if (env.ASSETS) {
    let assetRes = await env.ASSETS.fetch(request);

    // With not_found_handling: "none", resolve SPA navigation routes to the root HTML shell
    const isRootStaticFile =
      /^\/[^/]+\.(?:ico|png|svg|jpg|jpeg|webp|gif|txt|xml|json|webmanifest|js|css|map|woff2?)$/i.test(
        url.pathname
      );

    if (
      assetRes.status === 404 &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !isRootStaticFile
    ) {
      const shellHeaders = new Headers(request.headers);
      shellHeaders.delete('If-None-Match');
      shellHeaders.delete('If-Modified-Since');
      assetRes = await env.ASSETS.fetch(
        new Request(new URL('/', url.origin), {
          method: request.method,
          headers: shellHeaders,
        })
      );
    }

    const contentType = assetRes.headers.get('Content-Type') ?? '';
    if (
      assetRes.ok &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      contentType.includes('text/html')
    ) {
      const ogMeta = buildOpenGraphMeta(url);
      if (ogMeta) {
        const headers = new Headers(assetRes.headers);
        headers.delete('Content-Length');
        headers.delete('ETag');
        headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
        if (request.method === 'HEAD') {
          return new Response(null, { status: assetRes.status, headers });
        }
        const rawHtml = await assetRes.text();
        const rewritten = rewriteOpenGraphHtml(rawHtml, ogMeta);
        return new Response(rewritten, { status: assetRes.status, headers });
      }
    }
    return assetRes;
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleRequest(request, env);
  },
};
