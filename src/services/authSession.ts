import { useSyncExternalStore } from 'react';
import {
  clearAllWorkspaceData,
  db,
  getSettings,
  getWorkspaceEpoch,
  updateSettings,
} from '../db/database';
import { githubApi, GitHubApiError } from './githubApi';
import { runWithNamedLock } from './sync/leader';

export type AuthConfigStatus = 'pending' | 'ready' | 'unavailable';
export type PatPolicyStatus = 'pending' | 'allowed' | 'disabled' | 'unavailable';
export type HydrationStatus = 'authenticated' | 'unauthenticated' | 'transient_error';

export interface AuthSessionSnapshot {
  oauthToken: string;
  oauthExpiresAt: number | null;
  oauthEnabled: boolean;
  oauthChecked: boolean;
  configStatus: AuthConfigStatus;
  patDisabled: boolean;
  patPolicyStatus: PatPolicyStatus;
  authTemporarilyUnavailable: boolean;
  hydrating: boolean;
  authError: string | null;
}

const REFRESH_LEAD_MS = 4 * 60 * 1000;
const POLICY_RETRY_COOLDOWN_MS = 5_000;
const SPA_SHELL_MARKER = '<meta name="cubic-app" content="spa-shell"';

function parseEnvBoolean(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

function isJsonMediaType(contentType: string): boolean {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

const IS_VITEST_RUNTIME = Boolean(
  import.meta.env.VITEST ||
    (typeof process !== 'undefined' && Boolean(process.env?.VITEST))
);
const BUILD_PAT_DISABLED = IS_VITEST_RUNTIME ? false : parseEnvBoolean(import.meta.env.VITE_DISABLE_PAT);

function computePatPolicyStatus(
  configStatus: AuthConfigStatus,
  patDisabled: boolean
): PatPolicyStatus {
  if (patDisabled) return 'disabled';
  if (configStatus === 'ready') return 'allowed';
  return configStatus;
}

const INITIAL_CONFIG_STATUS: AuthConfigStatus = IS_VITEST_RUNTIME ? 'ready' : 'pending';

let snapshot: AuthSessionSnapshot = {
  oauthToken: '',
  oauthExpiresAt: null,
  oauthEnabled: false,
  oauthChecked: false,
  configStatus: INITIAL_CONFIG_STATUS,
  patDisabled: BUILD_PAT_DISABLED,
  patPolicyStatus: computePatPolicyStatus(INITIAL_CONFIG_STATUS, BUILD_PAT_DISABLED),
  authTemporarilyUnavailable: false,
  hydrating: false,
  authError: null,
};

const listeners = new Set<() => void>();
const oauthAuthenticatedListeners = new Set<() => void>();
let inFlightHydration: Promise<{
  authenticated: boolean;
  status: HydrationStatus;
  accessToken: string;
}> | null = null;
let inFlightForcedRefresh: Promise<{
  authenticated: boolean;
  status: HydrationStatus;
  accessToken: string;
}> | null = null;
let inFlightAuthConfig: Promise<{
  oauthEnabled: boolean;
  clientId?: string;
  configStatus: AuthConfigStatus;
  patDisabled: boolean;
  patPolicyStatus: PatPolicyStatus;
}> | null = null;
let lastPolicyUnavailableAt = 0;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let sessionGeneration = 0;
let verifiedOAuthToken = '';
let signOutInProgressCount = 0;

// Cross-tab logout synchronization so signing out in one tab immediately clears memory in all tabs
const authChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('cubic-auth-sync') : null;

if (authChannel) {
  authChannel.onmessage = (event: MessageEvent<{ type?: string }>) => {
    if (event.data?.type === 'logout') {
      sessionGeneration += 1;
      verifiedOAuthToken = '';
      clearRefreshTimer();
      inFlightHydration = null;
      inFlightForcedRefresh = null;
      emit({
        oauthToken: '',
        oauthExpiresAt: null,
        authTemporarilyUnavailable: false,
        hydrating: false,
        authError: null,
      });
    }
  };
}

if (typeof window !== 'undefined' && !IS_VITEST_RUNTIME) {
  window.addEventListener('online', () => {
    if (snapshot.configStatus === 'unavailable') {
      lastPolicyUnavailableAt = 0;
      void initAuthConfig();
    }
  });
}

function clearRefreshTimer() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function emit(patch: Partial<AuthSessionSnapshot>) {
  const prevToken = snapshot.oauthToken;
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
  if (!prevToken && snapshot.oauthToken) {
    for (const listener of oauthAuthenticatedListeners) listener();
  }
}

/**
 * Subscribe to transitions where an OAuth session becomes freshly authenticated
 * (including after delayed recovery from a transient startup outage).
 */
export function subscribeOAuthAuthenticated(listener: () => void): () => void {
  oauthAuthenticatedListeners.add(listener);
  return () => oauthAuthenticatedListeners.delete(listener);
}

function hasUsableOAuthToken(): boolean {
  if (!snapshot.oauthToken) return false;
  if (typeof snapshot.oauthExpiresAt === 'number' && snapshot.oauthExpiresAt <= Date.now()) {
    return false;
  }
  return true;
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

/** Monotonic generation incremented on every sign-out / session invalidation. */
export function getAuthSessionGeneration(): number {
  return sessionGeneration;
}

/** Returns true when Personal Access Tokens are explicitly disabled on this host. */
export function isPatDisabled(): boolean {
  return snapshot.patDisabled;
}

/**
 * Returns true ONLY when the host's PAT policy has been confirmed to allow PATs.
 * Returns false while policy discovery is pending, when PATs are disabled, or when
 * policy discovery failed transiently (fail closed).
 */
export function isPatAllowed(): boolean {
  return snapshot.patPolicyStatus === 'allowed';
}

/**
 * Returns true when local session data or stored credentials exist, even if PAT usage
 * is temporarily blocked by an unavailable auth policy (keeps local sign-out accessible).
 */
export function hasLocalSession(settings: { githubToken?: string; viewer?: unknown }): boolean {
  return Boolean(snapshot.oauthToken || settings.githubToken || settings.viewer);
}

/** Wipes local workspace cache & persisted PAT/viewer without clearing the Worker OAuth cookie. */
async function wipeLocalWorkspaceForDisabledPat(): Promise<void> {
  await clearAllWorkspaceData();
  await updateSettings({
    githubToken: '',
    disabledPatOwnerId: null,
    viewer: null,
    activeOrg: 'all',
    knownOrgs: [],
    activeRepo: 'all',
    rateLimitRemaining: null,
    rateLimitLimit: null,
    rateLimitReset: null,
  });
}

/**
 * Purges forbidden PAT credentials (`reportDataTokens` and `githubToken`) when PATs are
 * disabled at build time even if `/api/auth/config` is temporarily unreachable, while
 * persisting an account-bound marker (`disabledPatOwnerId`) so account-bound work is
 * preserved until OAuth identity is established or definitively absent.
 */
async function purgeBuildDisabledCredentialsOnly(): Promise<void> {
  await db.reportDataTokens.clear();
  const current = await getSettings();
  if (current.githubToken) {
    const ownerMarker = current.disabledPatOwnerId ?? current.viewer?.id ?? 0;
    await updateSettings({ githubToken: '', disabledPatOwnerId: ownerMarker });
  }
}

/** Completes any outstanding disabled-PAT workspace wipe once an unauthenticated state is confirmed. */
async function completePendingDisabledPatWipe(expectedMarkerOwnerId?: number): Promise<void> {
  if (!snapshot.patDisabled) return;
  const after = await getSettings();
  const marker = after.disabledPatOwnerId;
  const afterViewerKey = after.viewer?.id ?? 0;
  const markerMatches =
    marker !== undefined &&
    marker !== null &&
    (expectedMarkerOwnerId === undefined || marker === expectedMarkerOwnerId) &&
    (marker === 0 || marker === afterViewerKey);
  if (Boolean(after.githubToken) || markerMatches) {
    await wipeLocalWorkspaceForDisabledPat();
  }
}

/**
 * Ensures any persisted PATs (login or report data tokens) are purged and account
 * isolation is preserved whenever `patDisabled` becomes true (both on startup and
 * after a transient `/api/auth/config` outage recovers).
 */
async function reconcileDisabledPatState(
  oauthEnabled: boolean,
  options: { skipOAuthHydration?: boolean } = {}
): Promise<void> {
  await db.reportDataTokens.clear();
  const current = await getSettings();
  const hasPersistedPat = Boolean(current.githubToken);
  const existingMarker = current.disabledPatOwnerId;
  const currentViewerKey = current.viewer?.id ?? 0;
  const hasPendingPatMigration =
    hasPersistedPat ||
    (existingMarker !== undefined &&
      existingMarker !== null &&
      (existingMarker === 0 || existingMarker === currentViewerKey));
  if (!hasPendingPatMigration) return;

  // Purge the forbidden PAT immediately while preserving viewer + unsynced work
  // until OAuth identity is definitively confirmed or definitively absent.
  const markerOwnerId = existingMarker ?? currentViewerKey;
  if (hasPersistedPat || existingMarker === undefined || existingMarker === null) {
    await updateSettings({ githubToken: '', disabledPatOwnerId: markerOwnerId });
  }

  if (oauthEnabled && !options.skipOAuthHydration) {
    const res = await hydrateOAuthSession();
    if (res.status === 'authenticated') {
      return;
    }
    if (res.status === 'transient_error') {
      // Transient Worker/GitHub failure: preserve account-bound drafts & queued mutations
      // until OAuth identity can be checked on recovery.
      return;
    }
  }

  // Definitive unauthenticated state (or OAuth disabled / explicit logout):
  // re-read settings and wipe ONLY if this exact disabled-PAT migration marker is still active.
  await completePendingDisabledPatWipe(markerOwnerId);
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
 * Persisted PATs are only returned once the host's PAT policy is confirmed as allowed.
 */
export function getEffectiveToken(persistedToken?: string): string {
  if (snapshot.oauthToken) return snapshot.oauthToken;
  if (snapshot.patPolicyStatus !== 'allowed') return '';
  return persistedToken || '';
}

/**
 * Ensures we have a fresh token before making a GitHub API request.
 * Serializes concurrent forced refreshes so rotating GitHub refresh tokens never race,
 * and waits for Worker PAT policy discovery before ever returning a persisted PAT.
 */
export async function ensureFreshToken(
  persistedToken?: string,
  options: { forceRefresh?: boolean } = {}
): Promise<string> {
  const startGen = sessionGeneration;
  const startEpoch = getWorkspaceEpoch();

  if (snapshot.oauthToken) {
    const expired =
      typeof snapshot.oauthExpiresAt === 'number' && snapshot.oauthExpiresAt <= Date.now();
    const nearExpiry =
      typeof snapshot.oauthExpiresAt === 'number' &&
      snapshot.oauthExpiresAt - Date.now() < REFRESH_LEAD_MS;
    if (options.forceRefresh || nearExpiry) {
      const res = await hydrateOAuthSession(true);
      if (startGen !== sessionGeneration || startEpoch !== getWorkspaceEpoch()) {
        return '';
      }
      if (res.accessToken) return res.accessToken;
      // Never return an already-expired token after a failed refresh — return '' so outbox defers
      if (expired || !hasUsableOAuthToken()) return '';
    }
    return hasUsableOAuthToken() ? snapshot.oauthToken : '';
  }

  if (snapshot.configStatus !== 'ready') {
    await waitForAuthConfig();
    if (startGen !== sessionGeneration || startEpoch !== getWorkspaceEpoch()) {
      return '';
    }
    if (snapshot.oauthToken) return snapshot.oauthToken;
  }

  if (persistedToken && snapshot.patPolicyStatus === 'allowed') {
    const latest = await getSettings();
    if (startGen !== sessionGeneration || startEpoch !== getWorkspaceEpoch()) {
      return '';
    }
    if (latest.githubToken && latest.githubToken === persistedToken) {
      return persistedToken;
    }
  }

  if (snapshot.oauthEnabled && signOutInProgressCount === 0) {
    const res = await hydrateOAuthSession(Boolean(options.forceRefresh));
    if (startGen !== sessionGeneration || startEpoch !== getWorkspaceEpoch()) {
      return '';
    }
    if (res.accessToken) return res.accessToken;
  }

  return '';
}

/**
 * Waits for an in-flight `/api/auth/config` discovery request, or initiates one if
 * config discovery is still pending or previously failed transiently (with a short cooldown).
 * Tracks OAuth discovery readiness independently of `VITE_DISABLE_PAT`.
 */
export async function waitForAuthConfig(options: { force?: boolean } = {}): Promise<{
  oauthEnabled: boolean;
  clientId?: string;
  configStatus: AuthConfigStatus;
  patDisabled: boolean;
  patPolicyStatus: PatPolicyStatus;
}> {
  if (inFlightAuthConfig) return inFlightAuthConfig;
  if (snapshot.configStatus === 'pending') {
    return initAuthConfig();
  }
  if (
    snapshot.configStatus === 'unavailable' &&
    (options.force || Date.now() - lastPolicyUnavailableAt >= POLICY_RETRY_COOLDOWN_MS)
  ) {
    return initAuthConfig();
  }
  return {
    oauthEnabled: snapshot.oauthEnabled,
    configStatus: snapshot.configStatus,
    patDisabled: snapshot.patDisabled,
    patPolicyStatus: snapshot.patPolicyStatus,
  };
}

/**
 * Checks whether the current host has the Auth Broker Worker configured with OAuth secrets
 * and whether Personal Access Tokens are disabled (`DISABLE_PAT=true`).
 *
 * Distinguishes:
 * - No Auth Broker Worker (404 or 200 text/html SPA fallback on Vite dev / static forks)
 *   -> allows PAT unless `VITE_DISABLE_PAT=true`
 * - Transient Worker / network failure or unrecognized payload (5xx, 204, text/plain,
 *   malformed/unexpected JSON) -> fails CLOSED (`configStatus: 'unavailable'`) so
 *   `DISABLE_PAT=true` cannot be bypassed
 */
export async function initAuthConfig(): Promise<{
  oauthEnabled: boolean;
  clientId?: string;
  configStatus: AuthConfigStatus;
  patDisabled: boolean;
  patPolicyStatus: PatPolicyStatus;
}> {
  if (inFlightAuthConfig) return inFlightAuthConfig;

  let run!: Promise<{
    oauthEnabled: boolean;
    clientId?: string;
    configStatus: AuthConfigStatus;
    patDisabled: boolean;
    patPolicyStatus: PatPolicyStatus;
  }>;
  run = (async () => {
    const startGen = sessionGeneration;
    try {
      const res = await fetch('/api/auth/config', {
        method: 'GET',
        credentials: 'same-origin',
        redirect: 'manual',
        headers: { Accept: 'application/json' },
      });

      // Reject redirects (e.g. an access gateway redirecting to an HTML sign-in page)
      if (
        res.type === 'opaqueredirect' ||
        res.redirected ||
        (res.status >= 300 && res.status < 400)
      ) {
        throw new Error('Redirected /api/auth/config response');
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();

      // Local Vite dev server or static SPA hosting without the Auth Broker Worker:
      // accept non-JSON 404 or a 200 HTML response ONLY if it positively identifies
      // Cubic's own SPA shell (rejecting arbitrary reverse-proxy login/maintenance HTML).
      let isCubicSpaShellHtml = false;
      if (res.status === 200 && contentType.includes('text/html')) {
        const html = await res.text();
        isCubicSpaShellHtml = html.includes(SPA_SHELL_MARKER);
      }
      const noWorkerPresent =
        (res.status === 404 && !isJsonMediaType(contentType)) ||
        isCubicSpaShellHtml;
      if (noWorkerPresent) {
        const patPolicyStatus = computePatPolicyStatus('ready', BUILD_PAT_DISABLED);
        lastPolicyUnavailableAt = 0;
        emit({
          oauthEnabled: false,
          oauthChecked: true,
          configStatus: 'ready',
          patDisabled: BUILD_PAT_DISABLED,
          patPolicyStatus,
        });
        if (BUILD_PAT_DISABLED) {
          await reconcileDisabledPatState(false, {
            skipOAuthHydration: startGen !== sessionGeneration,
          });
        }
        return {
          oauthEnabled: false,
          configStatus: 'ready' as const,
          patDisabled: BUILD_PAT_DISABLED,
          patPolicyStatus,
        };
      }

      if (res.status !== 200 || !contentType.includes('application/json')) {
        // Transient Worker/proxy error (e.g. 5xx, 429, 204, text/plain maintenance) — fail closed
        lastPolicyUnavailableAt = Date.now();
        const patPolicyStatus = computePatPolicyStatus('unavailable', BUILD_PAT_DISABLED);
        emit({
          oauthChecked: false,
          configStatus: 'unavailable',
          patDisabled: BUILD_PAT_DISABLED,
          patPolicyStatus,
        });
        if (BUILD_PAT_DISABLED) {
          await purgeBuildDisabledCredentialsOnly();
        }
        return {
          oauthEnabled: snapshot.oauthEnabled,
          configStatus: 'unavailable' as const,
          patDisabled: BUILD_PAT_DISABLED,
          patPolicyStatus,
        };
      }

      const raw: unknown = await res.json();
      if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        typeof (raw as Record<string, unknown>).oauthEnabled !== 'boolean' ||
        typeof (raw as Record<string, unknown>).clientId !== 'string' ||
        ((raw as Record<string, unknown>).patDisabled !== undefined &&
          typeof (raw as Record<string, unknown>).patDisabled !== 'boolean')
      ) {
        throw new Error('Invalid /api/auth/config payload');
      }
      const data = raw as {
        oauthEnabled: boolean;
        clientId: string;
        patDisabled?: boolean;
      };
      const enabled = data.oauthEnabled;
      const patDisabled = BUILD_PAT_DISABLED || Boolean(data.patDisabled);
      const patPolicyStatus = computePatPolicyStatus('ready', patDisabled);
      lastPolicyUnavailableAt = 0;
      emit({
        oauthEnabled: enabled,
        oauthChecked: true,
        configStatus: 'ready',
        patDisabled,
        patPolicyStatus,
      });
      if (patDisabled) {
        await reconcileDisabledPatState(enabled, {
          skipOAuthHydration: startGen !== sessionGeneration,
        });
      }
      return {
        oauthEnabled: enabled,
        clientId: data.clientId,
        configStatus: 'ready' as const,
        patDisabled,
        patPolicyStatus,
      };
    } catch {
      // Network failure, redirect, or malformed/unrecognized JSON — fail closed so transient errors cannot unlock PATs
      lastPolicyUnavailableAt = Date.now();
      const patPolicyStatus = computePatPolicyStatus('unavailable', BUILD_PAT_DISABLED);
      emit({
        oauthChecked: false,
        configStatus: 'unavailable',
        patDisabled: BUILD_PAT_DISABLED,
        patPolicyStatus,
      });
      if (BUILD_PAT_DISABLED) {
        await purgeBuildDisabledCredentialsOnly();
      }
      return {
        oauthEnabled: snapshot.oauthEnabled,
        configStatus: 'unavailable' as const,
        patDisabled: BUILD_PAT_DISABLED,
        patPolicyStatus,
      };
    } finally {
      if (inFlightAuthConfig === run) inFlightAuthConfig = null;
    }
  })();

  inFlightAuthConfig = run;
  return run;
}

/**
 * Pulls a short-lived access token into JS memory from the Worker's encrypted HttpOnly cookie.
 * Serializes concurrent refreshes and discards responses invalidated by a subsequent logout.
 */
export async function hydrateOAuthSession(
  forceRefresh = false
): Promise<{ authenticated: boolean; status: HydrationStatus; accessToken: string }> {
  // Never start or return automatic OAuth hydration while sign-out is in progress
  if (signOutInProgressCount > 0) {
    return { authenticated: false, status: 'unauthenticated', accessToken: '' };
  }

  if (forceRefresh) {
    if (inFlightForcedRefresh) return inFlightForcedRefresh;
  } else {
    if (inFlightForcedRefresh) return inFlightForcedRefresh;
    if (inFlightHydration) return inFlightHydration;
  }

  const startGeneration = sessionGeneration;
  const startEpoch = getWorkspaceEpoch();
  emit({ hydrating: true });

  const requestWorkerToken = async (
    refresh: boolean
  ): Promise<
    | { kind: 'authenticated'; accessToken: string; expiresAt: number | null }
    | { kind: 'unauthenticated' }
    | { kind: 'transient_error' }
  > => {
    const res = await fetch('/api/auth/token', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(refresh ? { forceRefresh: true } : {}),
    });

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    // Only a validated 200 JSON payload from the Worker counts as definitive;
    // 403 (same-origin/gateway rejection), 5xx, non-JSON, or error objects are transient.
    if (res.status !== 200 || !contentType.includes('application/json')) {
      return { kind: 'transient_error' };
    }
    const raw: unknown = await res.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { kind: 'transient_error' };
    }
    const data = raw as {
      authenticated?: unknown;
      accessToken?: unknown;
      expiresAt?: unknown;
    };
    if (data.authenticated === false) {
      return { kind: 'unauthenticated' };
    }
    if (data.authenticated === true && typeof data.accessToken === 'string' && data.accessToken) {
      return {
        kind: 'authenticated',
        accessToken: data.accessToken,
        expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : null,
      };
    }
    return { kind: 'transient_error' };
  };

  let run!: Promise<{ authenticated: boolean; status: HydrationStatus; accessToken: string }>;
  const executeHydration = async (): Promise<{
    authenticated: boolean;
    status: HydrationStatus;
    accessToken: string;
  }> => {
    let delegateToForcedRefresh = false;
    try {
      const tokenRes = await requestWorkerToken(forceRefresh);

      // Ignore stale responses if the user signed out or workspace switched while in flight
      if (
        signOutInProgressCount > 0 ||
        startGeneration !== sessionGeneration ||
        startEpoch !== getWorkspaceEpoch()
      ) {
        return { authenticated: false, status: 'unauthenticated', accessToken: '' };
      }

      if (tokenRes.kind === 'transient_error') {
        const usable = hasUsableOAuthToken();
        emit({
          oauthToken: usable ? snapshot.oauthToken : '',
          oauthExpiresAt: usable ? snapshot.oauthExpiresAt : null,
          authTemporarilyUnavailable: true,
          hydrating: false,
        });
        return {
          authenticated: false,
          status: 'transient_error',
          accessToken: '',
        };
      }

      if (tokenRes.kind === 'unauthenticated') {
        verifiedOAuthToken = '';
        emit({
          oauthToken: '',
          oauthExpiresAt: null,
          authTemporarilyUnavailable: false,
          hydrating: false,
        });
        // Complete any pending disabled-PAT cleanup preserved from an earlier transient outage
        await completePendingDisabledPatWipe();
        return { authenticated: false, status: 'unauthenticated', accessToken: '' };
      }

      const currentSettings = await getSettings();
      if (
        signOutInProgressCount > 0 ||
        startGeneration !== sessionGeneration ||
        startEpoch !== getWorkspaceEpoch()
      ) {
        return { authenticated: false, status: 'unauthenticated', accessToken: '' };
      }

      // Bind viewer verification to the exact accessToken returned (catches cross-tab cookie changes)
      const needsViewerCheck = Boolean(
        tokenRes.accessToken !== verifiedOAuthToken ||
          currentSettings.githubToken ||
          !currentSettings.viewer ||
          (currentSettings.disabledPatOwnerId !== undefined &&
            currentSettings.disabledPatOwnerId !== null)
      );

      if (needsViewerCheck) {
        try {
          const viewer = await githubApi.getViewer(tokenRes.accessToken);
          // Validate positive GitHub user ID before any destructive account reconciliation
          if (
            !viewer ||
            typeof viewer.id !== 'number' ||
            !Number.isFinite(viewer.id) ||
            viewer.id <= 0 ||
            !viewer.login ||
            viewer.login === 'ghost'
          ) {
            throw new Error('Invalid GitHub viewer identity');
          }
          // Discard stale verification if another tab switched accounts or signed out while pending
          if (
            signOutInProgressCount > 0 ||
            startGeneration !== sessionGeneration ||
            startEpoch !== getWorkspaceEpoch()
          ) {
            return { authenticated: false, status: 'unauthenticated', accessToken: '' };
          }
          await prepareForAccountSwitch(viewer.id);
          await updateSettings({ githubToken: '', disabledPatOwnerId: null, viewer });
          verifiedOAuthToken = tokenRes.accessToken;
        } catch (err) {
          if (
            signOutInProgressCount > 0 ||
            startGeneration !== sessionGeneration ||
            startEpoch !== getWorkspaceEpoch()
          ) {
            return { authenticated: false, status: 'unauthenticated', accessToken: '' };
          }
          const isRejectedToken = err instanceof GitHubApiError && err.status === 401;
          if (isRejectedToken) {
            // Route forced refresh through the serialized hydrateOAuthSession(true) path
            // (acquires cubic:auth-refresh lock & shares inFlightForcedRefresh).
            if (!forceRefresh) {
              delegateToForcedRefresh = true;
              return { authenticated: false, status: 'unauthenticated', accessToken: '' };
            }
            verifiedOAuthToken = '';
            emit({
              oauthToken: '',
              oauthExpiresAt: null,
              authTemporarilyUnavailable: false,
              hydrating: false,
            });
            await completePendingDisabledPatWipe();
            return { authenticated: false, status: 'unauthenticated', accessToken: '' };
          }
          // Transient GitHub viewer verification failure: purge any forbidden PAT credential
          // while preserving account-bound work until identity can be verified on recovery.
          if (snapshot.patDisabled) {
            await purgeBuildDisabledCredentialsOnly();
          }
          emit({
            oauthToken: '',
            oauthExpiresAt: null,
            authTemporarilyUnavailable: true,
            hydrating: false,
          });
          return { authenticated: false, status: 'transient_error', accessToken: '' };
        }
      }

      if (signOutInProgressCount > 0 || startGeneration !== sessionGeneration) {
        return { authenticated: false, status: 'unauthenticated', accessToken: '' };
      }
      emit({
        oauthToken: tokenRes.accessToken,
        oauthExpiresAt: tokenRes.expiresAt,
        oauthEnabled: true,
        oauthChecked: true,
        authTemporarilyUnavailable: false,
        hydrating: false,
      });
      scheduleProactiveRefresh(tokenRes.expiresAt);
      return {
        authenticated: true,
        status: 'authenticated',
        accessToken: tokenRes.accessToken,
      };
    } catch {
      if (
        signOutInProgressCount > 0 ||
        startGeneration !== sessionGeneration ||
        startEpoch !== getWorkspaceEpoch()
      ) {
        return { authenticated: false, status: 'unauthenticated', accessToken: '' };
      }
      const usable = hasUsableOAuthToken();
      emit({
        oauthToken: usable ? snapshot.oauthToken : '',
        oauthExpiresAt: usable ? snapshot.oauthExpiresAt : null,
        authTemporarilyUnavailable: true,
        hydrating: false,
      });
      return {
        authenticated: usable,
        status: usable ? 'authenticated' : 'transient_error',
        accessToken: usable ? snapshot.oauthToken : '',
      };
    } finally {
      const stillOwnsHydration = inFlightForcedRefresh === run || inFlightHydration === run;
      if (inFlightForcedRefresh === run) inFlightForcedRefresh = null;
      if (inFlightHydration === run) inFlightHydration = null;
      if (
        stillOwnsHydration &&
        !delegateToForcedRefresh &&
        !inFlightForcedRefresh &&
        !inFlightHydration &&
        snapshot.hydrating
      ) {
        emit({ hydrating: false });
      }
    }
  };

  run = forceRefresh
    ? runWithNamedLock('cubic:auth-refresh', executeHydration).then(
        (r) =>
          r.value ?? {
            authenticated: false,
            status: 'transient_error' as const,
            accessToken: '',
          }
      )
    : executeHydration().then((res) => {
        if (
          !res.authenticated &&
          res.status === 'unauthenticated' &&
          signOutInProgressCount === 0 &&
          startGeneration === sessionGeneration &&
          startEpoch === getWorkspaceEpoch() &&
          snapshot.hydrating
        ) {
          // Delegated from a 401 viewer rejection on non-forced hydration
          return hydrateOAuthSession(true);
        }
        return res;
      });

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
    // clearAllWorkspaceData() increments workspaceEpoch, invalidating in-flight operations
    // started under the previous account while allowing the new OAuth session to activate.
    await clearAllWorkspaceData();
    await updateSettings({
      disabledPatOwnerId: null,
      activeOrg: 'all',
      knownOrgs: [],
      activeRepo: 'all',
    });
  }
}

/**
 * Clears only the Worker OAuth cookie/in-memory session (used when explicitly switching to a PAT
 * so OAuth and PAT credentials never coexist ambiguously).
 */
export async function clearOAuthSessionOnly(): Promise<void> {
  const shouldClearServer = Boolean(
    snapshot.oauthToken || snapshot.oauthEnabled || snapshot.configStatus !== 'ready'
  );
  signOutInProgressCount += 1;
  sessionGeneration += 1;
  verifiedOAuthToken = '';
  clearRefreshTimer();
  inFlightHydration = null;
  inFlightForcedRefresh = null;
  emit({
    oauthToken: '',
    oauthExpiresAt: null,
    authTemporarilyUnavailable: false,
    hydrating: false,
  });
  try {
    if (shouldClearServer) {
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
  } finally {
    signOutInProgressCount = Math.max(0, signOutInProgressCount - 1);
  }
}

/**
 * Full sign-out: clears in-memory token, invalidates in-flight refreshes across all tabs,
 * blocks automatic hydration throughout sign-out, clears the Worker HttpOnly cookie
 * (including when OAuth discovery has not yet resolved), and wipes all locally cached
 * private repo/issue/draft/mutation data.
 */
export async function signOutAll(): Promise<{ serverCleared: boolean }> {
  const shouldClearServer = Boolean(
    snapshot.oauthToken || snapshot.oauthEnabled || snapshot.configStatus !== 'ready'
  );
  const configWasKnownOAuth = Boolean(snapshot.oauthToken || snapshot.oauthEnabled);
  signOutInProgressCount += 1;
  sessionGeneration += 1;
  verifiedOAuthToken = '';
  clearRefreshTimer();
  inFlightHydration = null;
  inFlightForcedRefresh = null;

  emit({
    oauthToken: '',
    oauthExpiresAt: null,
    authTemporarilyUnavailable: false,
    hydrating: false,
    authError: null,
  });
  authChannel?.postMessage({ type: 'logout' });

  let serverCleared = true;
  try {
    if (shouldClearServer) {
      try {
        const res = await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        // On local Vite dev / static hosts without a Worker, 404/405 means no server cookie exists
        const noWorkerLogout = !configWasKnownOAuth && (res.status === 404 || res.status === 405);
        if (!res.ok && !noWorkerLogout) {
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
      disabledPatOwnerId: null,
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

    sessionGeneration += 1;
    return { serverCleared };
  } finally {
    signOutInProgressCount = Math.max(0, signOutInProgressCount - 1);
  }
}

/** Test helper to reset in-memory auth state */
export function __resetAuthSessionForTests(): void {
  sessionGeneration += 1;
  verifiedOAuthToken = '';
  signOutInProgressCount = 0;
  clearRefreshTimer();
  inFlightHydration = null;
  inFlightForcedRefresh = null;
  inFlightAuthConfig = null;
  lastPolicyUnavailableAt = 0;
  snapshot = {
    oauthToken: '',
    oauthExpiresAt: null,
    oauthEnabled: false,
    oauthChecked: false,
    configStatus: 'ready',
    patDisabled: false,
    patPolicyStatus: 'allowed',
    authTemporarilyUnavailable: false,
    hydrating: false,
    authError: null,
  };
}

/** Test helper to toggle PAT-disabled mode in unit tests */
export function __setPatDisabledForTests(patDisabled: boolean): void {
  emit({
    configStatus: 'ready',
    patDisabled,
    patPolicyStatus: patDisabled ? 'disabled' : 'allowed',
    oauthChecked: true,
  });
}

/** Test helper to set any PAT policy state (e.g. 'pending' or 'unavailable') */
export function __setPatPolicyStatusForTests(
  patPolicyStatus: PatPolicyStatus,
  options?: { configStatus?: AuthConfigStatus; patDisabled?: boolean }
): void {
  lastPolicyUnavailableAt = 0;
  const configStatus: AuthConfigStatus =
    options?.configStatus ??
    (patPolicyStatus === 'allowed' || patPolicyStatus === 'disabled' ? 'ready' : patPolicyStatus);
  const patDisabled = options?.patDisabled ?? patPolicyStatus === 'disabled';
  emit({
    configStatus,
    patDisabled,
    patPolicyStatus: computePatPolicyStatus(configStatus, patDisabled),
    oauthChecked: configStatus === 'ready',
  });
}
