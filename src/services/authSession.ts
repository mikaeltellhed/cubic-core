import { useSyncExternalStore } from 'react';
import { clearAllWorkspaceData, getSettings, updateSettings } from '../db/database';
import { runWithNamedLock } from './sync/leader';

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
let inFlightForcedRefresh: Promise<{ authenticated: boolean; accessToken: string }> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let sessionGeneration = 0;

// Cross-tab logout synchronization so signing out in one tab immediately clears memory in all tabs
const authChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('cubic-auth-sync') : null;

if (authChannel) {
  authChannel.onmessage = (event: MessageEvent<{ type?: string }>) => {
    if (event.data?.type === 'logout') {
      sessionGeneration += 1;
      clearRefreshTimer();
      inFlightHydration = null;
      inFlightForcedRefresh = null;
      emit({ oauthToken: '', oauthExpiresAt: null, hydrating: false, authError: null });
    }
  };
}

function clearRefreshTimer() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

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
  clearRefreshTimer();
  if (!expiresAt) return;
  const delay = Math.max(30_000, expiresAt - Date.now() - REFRESH_LEAD_MS);
  // Avoid 32-bit setTimeout overflow (>24.8 days)
  if (delay > 2_000_000_000) return;
  const genAtSchedule = sessionGeneration;
  refreshTimer = setTimeout(() => {
    if (genAtSchedule !== sessionGeneration) return;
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
 * Returns the active GitHub token without persisting OAuth tokens to disk.
 * OAuth and PAT are mutually exclusive (switching clears the other).
 */
export function getEffectiveToken(persistedToken?: string): string {
  return snapshot.oauthToken || persistedToken || '';
}

/**
 * Ensures we have a fresh token before making a GitHub API request.
 * Serializes concurrent forced refreshes so rotating GitHub refresh tokens never race.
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
 * Serializes concurrent refreshes and discards responses invalidated by a subsequent logout.
 */
export async function hydrateOAuthSession(
  forceRefresh = false
): Promise<{ authenticated: boolean; accessToken: string }> {
  if (forceRefresh) {
    if (inFlightForcedRefresh) return inFlightForcedRefresh;
  } else {
    if (inFlightForcedRefresh) return inFlightForcedRefresh;
    if (inFlightHydration) return inFlightHydration;
  }

  const startGeneration = sessionGeneration;
  emit({ hydrating: true });

  let run!: Promise<{ authenticated: boolean; accessToken: string }>;
  const executeHydration = async (): Promise<{ authenticated: boolean; accessToken: string }> => {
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

      // Ignore stale responses if the user signed out while the request was in flight
      if (startGeneration !== sessionGeneration) {
        return { authenticated: false, accessToken: '' };
      }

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

      if (startGeneration !== sessionGeneration) {
        return { authenticated: false, accessToken: '' };
      }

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
      if (startGeneration !== sessionGeneration) {
        return { authenticated: false, accessToken: '' };
      }
      emit({ hydrating: false });
      return { authenticated: Boolean(snapshot.oauthToken), accessToken: snapshot.oauthToken };
    } finally {
      if (inFlightForcedRefresh === run) inFlightForcedRefresh = null;
      if (inFlightHydration === run) inFlightHydration = null;
    }
  };

  run = forceRefresh
    ? runWithNamedLock('cubic:auth-refresh', executeHydration).then(
        (r) => r.value ?? { authenticated: false, accessToken: '' }
      )
    : executeHydration();

  if (forceRefresh) {
    inFlightForcedRefresh = run;
  } else {
    inFlightHydration = run;
  }
  return run;
}

export const POST_AUTH_PATH_KEY = 'cubic_post_auth_path';

/** Starts 1-click GitHub OAuth Web Flow via the Auth Broker Worker, preserving deep-link URLs */
export function startOAuthLogin(): void {
  try {
    const current = window.location.pathname + window.location.search;
    if (current && current !== '/' && !current.startsWith('/?auth')) {
      sessionStorage.setItem(POST_AUTH_PATH_KEY, current);
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
  window.location.assign('/api/auth/login');
}

export function consumePostAuthPath(): string | null {
  try {
    const saved = sessionStorage.getItem(POST_AUTH_PATH_KEY);
    if (saved) sessionStorage.removeItem(POST_AUTH_PATH_KEY);
    // Only allow same-origin relative paths starting with a single slash
    if (saved && saved.startsWith('/') && !saved.startsWith('//')) {
      return saved;
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
  return null;
}

/**
 * Ensures cached workspace data and queued mutations never bleed across GitHub accounts.
 * Call before persisting a newly authenticated viewer.
 */
export async function prepareForAccountSwitch(nextViewerId: number | null): Promise<void> {
  const current = await getSettings();
  const prevViewerId = current.viewer?.id ?? null;
  if (prevViewerId !== null && nextViewerId !== null && prevViewerId !== nextViewerId) {
    await clearAllWorkspaceData();
    await updateSettings({ activeOrg: 'all', knownOrgs: [], activeRepo: 'all' });
  }
}

/**
 * Clears only the Worker OAuth cookie/in-memory session (used when explicitly switching to a PAT
 * so OAuth and PAT credentials never coexist ambiguously).
 */
export async function clearOAuthSessionOnly(): Promise<void> {
  const hadOAuth = Boolean(snapshot.oauthToken || snapshot.oauthEnabled);
  sessionGeneration += 1;
  clearRefreshTimer();
  inFlightHydration = null;
  inFlightForcedRefresh = null;
  emit({ oauthToken: '', oauthExpiresAt: null, hydrating: false });
  if (hadOAuth) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
    } catch {
      // Best-effort cookie clear when switching auth modes
    }
  }
}

/**
 * Full sign-out: clears in-memory token, invalidates in-flight refreshes across all tabs,
 * clears the Worker HttpOnly cookie, and wipes all locally cached private repo/issue/draft/mutation data.
 */
export async function signOutAll(): Promise<{ serverCleared: boolean }> {
  sessionGeneration += 1;
  clearRefreshTimer();
  inFlightHydration = null;
  inFlightForcedRefresh = null;

  const hadOAuth = Boolean(snapshot.oauthToken || snapshot.oauthEnabled);
  emit({ oauthToken: '', oauthExpiresAt: null, hydrating: false, authError: null });
  authChannel?.postMessage({ type: 'logout' });

  let serverCleared = true;
  if (hadOAuth) {
    try {
      const res = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        serverCleared = false;
      }
    } catch {
      serverCleared = false;
    }
  }

  // Wipe all cached repositories, private issues, comments, drafts, and queued mutations
  await clearAllWorkspaceData();
  await updateSettings({
    githubToken: '',
    viewer: null,
    activeOrg: 'all',
    knownOrgs: [],
    activeRepo: 'all',
    rateLimitRemaining: null,
    rateLimitLimit: null,
    rateLimitReset: null,
  });

  if (!serverCleared) {
    emit({
      authError:
        'Local data cleared, but server sign-out could not be confirmed (offline or network error). Sign out again when online.',
    });
  }

  return { serverCleared };
}

/** Test helper to reset in-memory auth state */
export function __resetAuthSessionForTests(): void {
  sessionGeneration += 1;
  clearRefreshTimer();
  inFlightHydration = null;
  inFlightForcedRefresh = null;
  snapshot = {
    oauthToken: '',
    oauthExpiresAt: null,
    oauthEnabled: false,
    oauthChecked: false,
    hydrating: false,
    authError: null,
  };
}
