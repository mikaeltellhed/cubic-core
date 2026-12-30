import { db } from '../../db/database';
import type { RateBudgetRecord } from '../../types/github';

export type RateResource = 'core' | 'graphql';

export interface GovernorSnapshot {
  core: RateBudgetRecord | null;
  graphql: RateBudgetRecord | null;
  globalPausedUntil: number | null;
  secondaryPointsLastMinute: number;
}

const DEFAULT_LIMIT = 5000;
const RESERVE_RATIO = 0.25; // Keep 25% (~1,250 reqs) reserved for user writes & coding agents
const MIN_RESERVE_FLOOR = 1000;
const SECONDARY_POINTS_PER_MIN_CAP = 240; // Conservative cap well below GitHub's 900 pts/min
const MAX_CONCURRENT_READS = 2;
const MIN_WRITE_SPACING_MS = 1000;
const MAX_SECONDARY_PAUSE_MS = 15 * 60 * 1000; // 15 minutes

type PauseListener = (scope: RateResource | 'all', until: number) => void;

export function parseRetryAfterMs(headerValue: string | null, now = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(1000, Number(trimmed) * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(1000, dateMs - now);
  }
  return null;
}

export function isSecondaryRateLimitMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('secondary rate limit') ||
    lower.includes('abuse detection') ||
    lower.includes('exceeded a secondary') ||
    lower.includes('temporarily blocked') ||
    lower.includes('too many requests')
  );
}

export function isPrimaryRateLimitMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('api rate limit exceeded') ||
    lower.includes('rate limit exceeded') ||
    lower.includes('rate_limited')
  );
}

class RequestGovernor {
  private budgets: Record<RateResource, RateBudgetRecord | null> = {
    core: null,
    graphql: null,
  };
  private lastPersistedAt: Partial<Record<RateResource, number>> = {};
  private lastPersistedSig: Partial<Record<RateResource, string>> = {};

  private persistBudgetIfNeeded(resource: RateResource, next: RateBudgetRecord, now: number): void {
    const sig = `${next.limit}:${next.remaining}:${next.resetAt}:${next.pausedUntil ?? 0}:${next.penaltyCount}`;
    const lastSig = this.lastPersistedSig[resource];
    const lastAt = this.lastPersistedAt[resource] ?? 0;
    const urgent =
      !lastSig ||
      Boolean(next.pausedUntil) ||
      next.penaltyCount > 0 ||
      next.remaining <= 200;
    if (!urgent && (sig === lastSig || now - lastAt < 10_000)) {
      return;
    }
    this.lastPersistedSig[resource] = sig;
    this.lastPersistedAt[resource] = now;
    void db.rateBudgets.put(next).catch(() => {});
  }
  private globalPausedUntil: number | null = null;
  private globalPenaltyCount = 0;
  private secondaryEvents: { at: number; points: number }[] = [];
  private activeReads = 0;
  private readWaiters: (() => void)[] = [];
  private lastWriteAt = 0;
  private pauseListeners = new Set<PauseListener>();
  private hydrated = false;

  onPause(listener: PauseListener): () => void {
    this.pauseListeners.add(listener);
    return () => this.pauseListeners.delete(listener);
  }

  private emitPause(scope: RateResource | 'all', until: number) {
    for (const l of this.pauseListeners) l(scope, until);
  }

  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    try {
      const rows = await db.rateBudgets.toArray();
      for (const row of rows) {
        if (row.resource === 'core' || row.resource === 'graphql') {
          this.budgets[row.resource] = row;
        }
      }
      this.hydrated = true;
    } catch {
      // Ignore if DB not ready
    }
  }

  getSnapshot(now = Date.now()): GovernorSnapshot {
    this.pruneSecondaryEvents(now);
    const secondaryPointsLastMinute = this.secondaryEvents.reduce((sum, e) => sum + e.points, 0);
    return {
      core: this.budgets.core,
      graphql: this.budgets.graphql,
      globalPausedUntil:
        this.globalPausedUntil && this.globalPausedUntil > now ? this.globalPausedUntil : null,
      secondaryPointsLastMinute,
    };
  }

  private pruneSecondaryEvents(now: number) {
    const cutoff = now - 60_000;
    while (this.secondaryEvents.length > 0 && this.secondaryEvents[0].at < cutoff) {
      this.secondaryEvents.shift();
    }
  }

  recordSecondaryPoints(points: number, now = Date.now()) {
    this.pruneSecondaryEvents(now);
    this.secondaryEvents.push({ at: now, points });
  }

  /** Returns epoch ms until which this resource is paused, or null if clear */
  getPausedUntil(resource: RateResource, now = Date.now()): number | null {
    const b = this.budgets[resource];
    const resourcePause = b?.pausedUntil && b.pausedUntil > now ? b.pausedUntil : 0;
    const globalPause =
      this.globalPausedUntil && this.globalPausedUntil > now ? this.globalPausedUntil : 0;
    const until = Math.max(resourcePause, globalPause);
    return until > now ? until : null;
  }

  /** Apply pause synced from another browser tab */
  applyExternalPause(scope: RateResource | 'all', until: number, now = Date.now()) {
    if (until <= now) return;
    if (scope === 'all') {
      this.globalPausedUntil = Math.max(this.globalPausedUntil ?? 0, until);
    } else {
      const cur = this.budgets[scope] ?? {
        resource: scope,
        limit: DEFAULT_LIMIT,
        remaining: DEFAULT_LIMIT,
        resetAt: until,
        observedAt: now,
        penaltyCount: 0,
      };
      this.budgets[scope] = {
        ...cur,
        pausedUntil: Math.max(cur.pausedUntil ?? 0, until),
      };
      void db.rateBudgets.put(this.budgets[scope]!).catch(() => {});
    }
  }

  /**
   * Returns true if automatic background polling is permitted for this resource.
   * Stops background polling when paused, secondary budget saturated, or remaining below reserve.
   * For 0-cost conditional ETag probes (`conditional: true`), allow polling down to a tiny
   * emergency floor (`remaining > 50`) so teammate/agent updates keep flowing even when an
   * external agent is actively consuming REST quota.
   */
  canRunBackgroundPoll(
    resource: RateResource,
    authenticated: boolean,
    now = Date.now(),
    conditional = false
  ): boolean {
    if (!authenticated) return false;
    if (this.getPausedUntil(resource, now)) return false;

    this.pruneSecondaryEvents(now);
    const pts = this.secondaryEvents.reduce((sum, e) => sum + e.points, 0);
    if (pts >= SECONDARY_POINTS_PER_MIN_CAP) return false;

    const b = this.budgets[resource];
    if (!b) return true;

    // If reset time already passed, budget has refreshed
    if (b.resetAt > 0 && now >= b.resetAt) return true;

    // Stale unauthenticated 60/hr budget should never starve an authenticated session
    if (b.limit <= 60) return true;

    if (conditional) {
      const emergencyFloor = Math.min(50, Math.floor(b.limit * 0.05));
      return b.remaining > emergencyFloor;
    }

    const reserve = Math.max(
      Math.min(MIN_RESERVE_FLOOR, Math.floor(b.limit * 0.5)),
      Math.ceil(b.limit * RESERVE_RATIO)
    );
    return b.remaining > reserve;
  }

  /** Returns true if non-conditional background polling is throttled by the 25% reserve */
  isReserveThrottled(resource: RateResource, now = Date.now()): boolean {
    const b = this.budgets[resource];
    if (!b || b.limit <= 60) return false;
    if (b.resetAt > 0 && now >= b.resetAt) return false;
    const reserve = Math.max(
      Math.min(MIN_RESERVE_FLOOR, Math.floor(b.limit * 0.5)),
      Math.ceil(b.limit * RESERVE_RATIO)
    );
    return b.remaining <= reserve;
  }

  /** Clear stale unauthenticated (<=60/hr) budgets after user signs in */
  clearUnauthenticatedBudgets(): void {
    for (const res of ['core', 'graphql'] as const) {
      const cur = this.budgets[res];
      if (cur && cur.limit <= 60) {
        this.budgets[res] = null;
        void db.rateBudgets.delete(res).catch(() => {});
      }
    }
  }

  /**
   * Dynamic interval multiplier (>= 1) that smoothly stretches polling as quota tightens.
   */
  getStretchFactor(resource: RateResource, now = Date.now()): number {
    const b = this.budgets[resource];
    if (!b || b.limit <= 0) return 1;
    if (b.resetAt > 0 && now >= b.resetAt) return 1;

    const ratio = b.remaining / b.limit;
    if (ratio >= 0.6) return 1;
    if (ratio >= 0.4) return 1.5;
    if (ratio >= 0.3) return 2.5;
    return 4;
  }

  getPollIntervalFloorMs(resource: RateResource): number {
    const sec = this.budgets[resource]?.pollIntervalSec;
    return sec && sec > 0 ? sec * 1000 : 0;
  }

  /** Records response headers from REST or GraphQL and persists to `db.rateBudgets` */
  observeHeaders(
    resource: RateResource,
    headers: Headers,
    opts: { isMutation?: boolean; now?: number } = {}
  ): void {
    const now = opts.now ?? Date.now();
    this.recordSecondaryPoints(opts.isMutation ? 5 : 1, now);

    const remainingRaw = headers.get('x-ratelimit-remaining');
    const limitRaw = headers.get('x-ratelimit-limit');
    const resetRaw = headers.get('x-ratelimit-reset');
    const pollIntervalRaw = headers.get('x-poll-interval');

    if (remainingRaw === null && limitRaw === null && pollIntervalRaw === null) return;

    const prev = this.budgets[resource];
    const limit = limitRaw !== null ? Number(limitRaw) : (prev?.limit ?? DEFAULT_LIMIT);
    const resetAt =
      resetRaw !== null ? Number(resetRaw) * 1000 : (prev?.resetAt ?? now + 3600_000);
    let remaining = remainingRaw !== null ? Number(remainingRaw) : (prev?.remaining ?? limit);

    // Keep lowest remaining within the same reset window to avoid out-of-order response jitter
    if (
      prev &&
      Math.abs(prev.resetAt - resetAt) < 5000 &&
      remainingRaw !== null &&
      prev.remaining < remaining &&
      now - prev.observedAt < 5000
    ) {
      remaining = prev.remaining;
    }

    const pollIntervalSec =
      pollIntervalRaw !== null && Number.isFinite(Number(pollIntervalRaw))
        ? Number(pollIntervalRaw)
        : undefined;

    const clearedStalePrimaryPause =
      remaining > 100 &&
      limit >= 1000 &&
      prev?.pausedUntil &&
      (prev.remaining === 0 || prev.limit <= 60);

    const next: RateBudgetRecord = {
      resource,
      limit,
      remaining,
      resetAt,
      observedAt: now,
      pausedUntil:
        remaining === 0 && resetAt > now
          ? Math.max(prev?.pausedUntil ?? 0, resetAt + 5000)
          : clearedStalePrimaryPause
            ? undefined
            : prev?.pausedUntil && prev.pausedUntil > now
              ? prev.pausedUntil
              : undefined,
      penaltyCount: clearedStalePrimaryPause ? 0 : (prev?.penaltyCount ?? 0),
      pollIntervalSec,
    };

    this.budgets[resource] = next;
    this.persistBudgetIfNeeded(resource, next, now);
  }

  /** Records GraphQL `rateLimit { limit remaining resetAt }` body metadata */
  observeGraphqlRateLimit(
    rateLimit: { limit?: number; remaining?: number; resetAt?: string; cost?: number } | undefined,
    now = Date.now()
  ): void {
    if (!rateLimit) return;
    const prev = this.budgets.graphql;
    const limit = typeof rateLimit.limit === 'number' ? rateLimit.limit : (prev?.limit ?? DEFAULT_LIMIT);
    const remaining =
      typeof rateLimit.remaining === 'number' ? rateLimit.remaining : (prev?.remaining ?? limit);
    const resetAt = rateLimit.resetAt ? Date.parse(rateLimit.resetAt) : (prev?.resetAt ?? now + 3600_000);

    const next: RateBudgetRecord = {
      resource: 'graphql',
      limit,
      remaining,
      resetAt: Number.isNaN(resetAt) ? now + 3600_000 : resetAt,
      observedAt: now,
      pausedUntil:
        remaining === 0 && resetAt > now
          ? Math.max(prev?.pausedUntil ?? 0, resetAt + 5000)
          : prev?.pausedUntil && prev.pausedUntil > now
            ? prev.pausedUntil
            : undefined,
      penaltyCount: prev?.penaltyCount ?? 0,
      pollIntervalSec: prev?.pollIntervalSec,
    };
    this.budgets.graphql = next;
    this.persistBudgetIfNeeded('graphql', next, now);
  }

  /**
   * Classifies a rate-limit failure (429, rate-limit 403, or GraphQL 200 RATE_LIMITED)
   * and applies appropriate primary or CORS-safe exponential secondary cooldown.
   */
  recordRateLimitHit(params: {
    resource: RateResource;
    status?: number;
    headers?: Headers | null;
    message?: string;
    isGraphqlRateLimited?: boolean;
    now?: number;
  }): { pausedUntil: number; kind: 'primary' | 'secondary' } {
    const now = params.now ?? Date.now();
    const headers = params.headers ?? null;
    const msg = params.message ?? '';

    const retryAfterMs = parseRetryAfterMs(headers?.get('retry-after') ?? null, now);
    const remainingRaw = headers?.get('x-ratelimit-remaining');
    const resetRaw = headers?.get('x-ratelimit-reset');
    const remaining = remainingRaw !== null ? Number(remainingRaw) : null;
    const resetAt = resetRaw !== null ? Number(resetRaw) * 1000 : null;

    // 1. Explicit Retry-After header (positive jitter +1–4s)
    if (retryAfterMs !== null) {
      const jitter = 1000 + Math.floor(Math.random() * 3000);
      const until = now + retryAfterMs + jitter;
      this.globalPausedUntil = Math.max(this.globalPausedUntil ?? 0, until);
      this.emitPause('all', this.globalPausedUntil);
      return { pausedUntil: this.globalPausedUntil, kind: 'secondary' };
    }

    // 2. Primary quota exhausted (remaining === 0 or GraphQL RATE_LIMITED)
    if (remaining === 0 || params.isGraphqlRateLimited || isPrimaryRateLimitMessage(msg)) {
      const targetReset =
        resetAt && resetAt > now
          ? resetAt + 5000
          : this.budgets[params.resource]?.resetAt && this.budgets[params.resource]!.resetAt > now
            ? this.budgets[params.resource]!.resetAt + 5000
            : now + 60_000;
      const cur = this.budgets[params.resource] ?? {
        resource: params.resource,
        limit: DEFAULT_LIMIT,
        remaining: 0,
        resetAt: targetReset,
        observedAt: now,
        penaltyCount: 0,
      };
      this.budgets[params.resource] = {
        ...cur,
        remaining: 0,
        resetAt: targetReset,
        observedAt: now,
        pausedUntil: Math.max(cur.pausedUntil ?? 0, targetReset),
      };
      void db.rateBudgets.put(this.budgets[params.resource]!).catch(() => {});
      this.emitPause(params.resource, this.budgets[params.resource]!.pausedUntil!);
      return { pausedUntil: this.budgets[params.resource]!.pausedUntil!, kind: 'primary' };
    }

    // 3. Secondary rate limit without CORS-visible Retry-After -> exponential fallback (60s, 120s, 240s, 480s...)
    this.globalPenaltyCount = Math.min(this.globalPenaltyCount + 1, 6);
    const baseMs = Math.min(
      MAX_SECONDARY_PAUSE_MS,
      60_000 * Math.pow(2, this.globalPenaltyCount - 1)
    );
    const jitter = Math.floor(Math.random() * 5000);
    const until = now + baseMs + jitter;
    this.globalPausedUntil = Math.max(this.globalPausedUntil ?? 0, until);
    const cur = this.budgets[params.resource];
    if (cur) {
      this.budgets[params.resource] = {
        ...cur,
        pausedUntil: Math.max(cur.pausedUntil ?? 0, until),
        penaltyCount: this.globalPenaltyCount,
      };
      void db.rateBudgets.put(this.budgets[params.resource]!).catch(() => {});
    }
    this.emitPause('all', this.globalPausedUntil);
    return { pausedUntil: this.globalPausedUntil, kind: 'secondary' };
  }

  /** Clear any active cooldown when a clean authenticated response succeeds (e.g. after manual sync) */
  recordSuccess(resource: RateResource): void {
    const now = Date.now();
    if (this.globalPenaltyCount > 0) {
      this.globalPenaltyCount = Math.max(0, this.globalPenaltyCount - 1);
    }
    if (this.globalPausedUntil && this.globalPausedUntil > now) {
      this.globalPausedUntil = null;
    }
    const cur = this.budgets[resource];
    if (cur && (cur.penaltyCount > 0 || (cur.pausedUntil && cur.remaining > 0))) {
      this.budgets[resource] = {
        ...cur,
        penaltyCount: Math.max(0, cur.penaltyCount - 1),
        pausedUntil: cur.remaining > 0 ? undefined : cur.pausedUntil,
      };
      void db.rateBudgets.put(this.budgets[resource]!).catch(() => {});
    }
  }

  /** Explicitly clear cooldowns (e.g. when user clicks manual Sync Now) */
  clearCooldown(): void {
    this.globalPausedUntil = null;
    this.globalPenaltyCount = 0;
    for (const res of ['core', 'graphql'] as const) {
      const cur = this.budgets[res];
      if (cur?.pausedUntil) {
        this.budgets[res] = { ...cur, pausedUntil: undefined, penaltyCount: 0 };
        void db.rateBudgets.put(this.budgets[res]!).catch(() => {});
      }
    }
  }

  /** Concurrency guard for read requests (max 2 concurrent) */
  async runRead<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeReads >= MAX_CONCURRENT_READS) {
      await new Promise<void>((resolve) => this.readWaiters.push(resolve));
    }
    this.activeReads += 1;
    try {
      return await fn();
    } finally {
      this.activeReads -= 1;
      const next = this.readWaiters.shift();
      if (next) next();
    }
  }

  /** Spacing guard for write mutations (>= 1s between writes to protect secondary limits) */
  async paceWrite(skipDelay = false): Promise<void> {
    if (skipDelay) {
      this.lastWriteAt = Date.now();
      return;
    }
    const elapsed = Date.now() - this.lastWriteAt;
    if (elapsed < MIN_WRITE_SPACING_MS && this.lastWriteAt > 0) {
      await new Promise((r) => setTimeout(r, MIN_WRITE_SPACING_MS - elapsed));
    }
    this.lastWriteAt = Date.now();
  }

  resetForTests(): void {
    this.budgets = { core: null, graphql: null };
    this.globalPausedUntil = null;
    this.globalPenaltyCount = 0;
    this.secondaryEvents = [];
    this.activeReads = 0;
    this.readWaiters = [];
    this.lastWriteAt = 0;
    this.hydrated = false;
  }
}

export const requestGovernor = new RequestGovernor();
