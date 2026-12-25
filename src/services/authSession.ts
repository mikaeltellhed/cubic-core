import { useSyncExternalStore } from 'react';
import { updateSettings } from '../db/database';

export interface AuthSessionSnapshot {
  oauthToken: string;
  oauthExpiresAt: number | null;
  oauthEnabled: boolean;
  oauthChecked: boolean;
  hydrating: boolean;
  authError: string | null;
}

const REFRESH_LEAD_MS = 4 * 60 * 1000;

let snapshot: AuthSessionSnapshot = {
  oauthToken: '',
  oauthExpiresAt: null,
  oauthEnabled: false,
  oauthChecked: false,
  hydrating: false,
  authError: null,
};

const listeners = new Set<() => void>();
let inFlightHydration: Promise<{ authenticated: boolean; accessToken: string }> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function emit(patch: Partial<AuthSessionSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): AuthSessionSnapshot {
  return snapshot;
}

function scheduleProactiveRefresh(expiresAt: number | null) {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (!expiresAt) return;
  const delay = Math.max(30_000, expiresAt - Date.now() - REFRESH_LEAD_MS);
  // Avoid 32-bit setTimeout overflow (>24.8 days)
  if (delay > 2_000_000_000) return;
  refreshTimer = setTimeout(() => {
    void hydrateOAuthSession(true);
  }, delay);
}

export function useAuthSession(): AuthSessionSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function getAuthSessionSnapshot(): AuthSessionSnapshot {
  return snapshot;
}

export function clearAuthError(): void {
  if (snapshot.authError) emit({ authError: null });
}

export function setAuthError(message: string | null): void {
  emit({ authError: message });
}

/**
 * Returns the active GitHub token without persisting OAuth tokens to disk:
 * prefers the short-lived in-memory OAuth token, falling back to an explicit PAT/Device token.
 */
export function getEffectiveToken(persistedToken?: string): string {
  return snapshot.oauthToken || persistedToken || '';
}

/**
 * Ensures we have a fresh token before making a GitHub API request.
 * If using the HttpOnly OAuth cookie and the in-memory token is expired/near-expiry,
 * transparently refreshes it via POST /api/auth/token.
 */
export async function ensureFreshToken(
  persistedToken?: string,
  options: { forceRefresh?: boolean } = {}
): Promise<string> {
  if (snapshot.oauthToken) {
    const nearExpiry =
      typeof snapshot.oauthExpiresAt === 'number' &&
      snapshot.oauthExpiresAt - Date.now() < REFRESH_LEAD_MS;
    if (options.forceRefresh || nearExpiry) {
      const res = await hydrateOAuthSession(true);
      if (res.accessToken) return res.accessToken;
    }
    return snapshot.oauthToken;
  }

  if (persistedToken) {
    return persistedToken;
  }

  if (snapshot.oauthEnabled) {
    const res = await hydrateOAuthSession(Boolean(options.forceRefresh));
    if (res.accessToken) return res.accessToken;
  }

  return '';
}

/**
 * Checks whether the current host has the Auth Broker Worker configured with OAuth secrets.
 * Gracefully returns { oauthEnabled: false } on local Vite dev servers or zero-secret forks.
 */
export async function initAuthConfig(): Promise<{ oauthEnabled: boolean; clientId?: string }> {
  try {
    const res = await fetch('/api/auth/config', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      emit({ oauthEnabled: false, oauthChecked: true });
      return { oauthEnabled: false };
    }
    const data = (await res.json()) as { oauthEnabled?: boolean; clientId?: string };
    const enabled = Boolean(data.oauthEnabled);
    emit({ oauthEnabled: enabled, oauthChecked: true });
    return { oauthEnabled: enabled, clientId: data.clientId };
  } catch {
    emit({ oauthEnabled: false, oauthChecked: true });
    return { oauthEnabled: false };
  }
}

/**
 * Pulls a short-lived access token into JS memory from the Worker's encrypted HttpOnly cookie.
 */
export async function hydrateOAuthSession(
  forceRefresh = false
): Promise<{ authenticated: boolean; accessToken: string }> {
  if (inFlightHydration && !forceRefresh) {
    return inFlightHydration;
  }

  emit({ hydrating: true });

  const run = (async () => {
    try {
      const res = await fetch('/api/auth/token', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(forceRefresh ? { forceRefresh: true } : {}),
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        emit({ oauthToken: '', oauthExpiresAt: null, hydrating: false });
        return { authenticated: false, accessToken: '' };
      }
      const data = (await res.json()) as {
        authenticated?: boolean;
        accessToken?: string;
        expiresAt?: number | null;
      };
      if (data.authenticated && data.accessToken) {
        const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : null;
        emit({
          oauthToken: data.accessToken,
          oauthExpiresAt: expiresAt,
          oauthEnabled: true,
          oauthChecked: true,
          hydrating: false,
        });
        scheduleProactiveRefresh(expiresAt);
        return { authenticated: true, accessToken: data.accessToken };
      }
      emit({ oauthToken: '', oauthExpiresAt: null, hydrating: false });
      return { authenticated: false, accessToken: '' };
    } catch {
      emit({ hydrating: false });
      return { authenticated: Boolean(snapshot.oauthToken), accessToken: snapshot.oauthToken };
    } finally {
      inFlightHydration = null;
    }
  })();

  inFlightHydration = run;
  return run;
}

/** Starts 1-click GitHub OAuth Web Flow via the Auth Broker Worker */
export function startOAuthLogin(): void {
  window.location.assign('/api/auth/login');
}

/** Signs out from both the Worker HttpOnly cookie and any local PAT/Device token */
export async function signOutAll(): Promise<void> {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  const hadOAuth = Boolean(snapshot.oauthToken || snapshot.oauthEnabled);
  emit({ oauthToken: '', oauthExpiresAt: null, authError: null });
  if (hadOAuth) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
    } catch {
      // Offline logout still clears local state cleanly
    }
  }
  await updateSettings({ githubToken: '', viewer: null });
}

/** Test helper to reset in-memory auth state */
export function __resetAuthSessionForTests(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  inFlightHydration = null;
  snapshot = {
    oauthToken: '',
    oauthExpiresAt: null,
    oauthEnabled: false,
    oauthChecked: false,
    hydrating: false,
    authError: null,
  };
}
