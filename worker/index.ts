/**
 * Unified Cloudflare Worker for Cubic.
 *
 * Static assets (`dist/`) are served directly at the edge via Workers Static Assets.
 * Requests to `/api/github-device/*` run this Worker as a zero-secret pass-through
 * for GitHub OAuth 2.0 Device Flow (RFC 8628).
 */

const ALLOWED_ROUTES: Record<string, string> = {
  '/api/github-device/code': 'https://github.com/login/device/code',
  '/api/github-device/token': 'https://github.com/login/oauth/access_token',
};

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const target = ALLOWED_ROUTES[url.pathname];

    if (request.method === 'OPTIONS' && target) {
      return new Response(null, {
        status: 204,
        headers: {
          ...SECURITY_HEADERS,
          Allow: 'POST, OPTIONS',
        },
      });
    }

    if (request.method !== 'POST' || !target) {
      return jsonResponse({ error: 'Not found' }, 404);
    }

    try {
      const upstream = await fetch(target, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': request.headers.get('Content-Type') ?? 'application/json',
          'User-Agent': 'cubic-issues-worker',
        },
        body: request.body,
      });

      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          ...SECURITY_HEADERS,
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
  },
};
