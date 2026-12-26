/**
 * GitHub OAuth 2.0 Device Authorization Grant (RFC 8628)
 * Requires only a public Client ID (with "Enable Device Flow" checked on your GitHub App).
 * No client_secret is needed.
 */

export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export interface DeviceTokenResponse {
  access_token: string;
  token_type: string;
  scope?: string;
  expires_in?: number;
  refresh_token?: string;
}

export const DEFAULT_GITHUB_CLIENT_ID: string =
  (import.meta.env.VITE_GITHUB_CLIENT_ID as string | undefined)?.trim() || 'Iv23livgohMysE7sLDTS';

export const DEFAULT_GITHUB_APP_SLUG: string =
  (import.meta.env.VITE_GITHUB_APP_SLUG as string | undefined)?.trim() || 'cubic-issues';

function getDeviceEndpoint(kind: 'code' | 'token'): string {
  const customBase = (import.meta.env.VITE_GITHUB_DEVICE_PROXY_URL as string | undefined)?.trim();
  if (customBase) {
    return `${customBase.replace(/\/$/, '')}/${kind}`;
  }
  return `/api/github-device/${kind}`;
}

export async function requestDeviceCode(clientId: string): Promise<DeviceCodeResponse> {
  const res = await fetch(getDeviceEndpoint('code'), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: clientId.trim(),
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(
      `Could not start GitHub Device Login (${res.status}). ${
        text.includes('Not Found')
          ? 'Make sure the Vite dev server or Device CORS proxy is running.'
          : text.slice(0, 140)
      }`
    );
  }

  const data = (await res.json()) as Partial<DeviceCodeResponse> & {
    error?: string;
    error_description?: string;
  };

  if (data.error || !data.device_code || !data.user_code || !data.verification_uri) {
    throw new Error(
      data.error_description ??
        data.error ??
        'GitHub did not return a device code. Verify that "Enable Device Flow" is checked in your GitHub App settings.'
    );
  }

  const CANONICAL_DEVICE_URI = 'https://github.com/login/device';
  let safeVerificationUri = CANONICAL_DEVICE_URI;
  try {
    const parsed = new URL(data.verification_uri);
    if (parsed.origin === 'https://github.com' && parsed.pathname.startsWith('/login/device')) {
      safeVerificationUri = parsed.toString();
    }
  } catch {
    safeVerificationUri = CANONICAL_DEVICE_URI;
  }

  return {
    device_code: data.device_code,
    user_code: data.user_code,
    verification_uri: safeVerificationUri,
    expires_in: data.expires_in ?? 900,
    interval: data.interval ?? 5,
  };
}

export async function pollForDeviceToken(
  clientId: string,
  deviceCode: string,
  initialIntervalSec: number,
  expiresInSec: number,
  signal?: AbortSignal
): Promise<DeviceTokenResponse> {
  const deadline = Date.now() + expiresInSec * 1000;
  let intervalMs = Math.max(5, initialIntervalSec) * 1000;

  while (Date.now() < deadline) {
    await sleep(intervalMs, signal);

    const res = await fetch(getDeviceEndpoint('token'), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId.trim(),
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
      signal,
    });

    if (!res.ok) {
      throw new Error(`Token polling failed (${res.status})`);
    }

    const data = (await res.json()) as Partial<DeviceTokenResponse> & {
      error?: string;
      error_description?: string;
      interval?: number;
    };

    if (data.access_token) {
      return {
        access_token: data.access_token,
        token_type: data.token_type ?? 'bearer',
        scope: data.scope,
        expires_in: data.expires_in,
        refresh_token: data.refresh_token,
      };
    }

    if (data.error === 'authorization_pending') {
      continue;
    }
    if (data.error === 'slow_down') {
      intervalMs = data.interval ? data.interval * 1000 : intervalMs + 5000;
      continue;
    }
    if (data.error === 'expired_token') {
      throw new Error('Device code expired. Please start sign-in again.');
    }
    if (data.error === 'access_denied') {
      throw new Error('Authorization was canceled on GitHub.');
    }
    throw new Error(data.error_description ?? data.error ?? 'GitHub authorization failed.');
  }

  throw new Error('Device code expired. Please try again.');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
