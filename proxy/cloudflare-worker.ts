/**
 * Zero-secret CORS pass-through worker for GitHub OAuth Device Flow.
 * Deploy for free on Cloudflare Workers (`wrangler deploy`), then set
 * `VITE_GITHUB_DEVICE_PROXY_URL=https://<your-worker>.workers.dev`
 *
 * Notice: No client_secret is stored or handled here—only public Device Flow requests.
 */

const ALLOWED_ROUTES: Record<string, string> = {
  '/code': 'https://github.com/login/device/code',
  '/token': 'https://github.com/login/oauth/access_token',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
};

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const target = ALLOWED_ROUTES[url.pathname];
    if (request.method !== 'POST' || !target) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const body = await request.text();
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body,
    });

    const responseText = await upstream.text();
    return new Response(responseText, {
      status: upstream.status,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json',
      },
    });
  },
};
