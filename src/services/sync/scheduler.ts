import type { SyncMode } from '../../types/github';

export type PollJobKind =
  | 'open_issue'
  | 'open_issue_subissues'
  | 'hot_repo'
  | 'bg_repos_heartbeat'
  | 'open_project'
  | 'projects_list'
  | 'active_metadata'
  | 'open_milestone_activity'
  | 'labels_milestones'
  | 'projects_discovery';

export interface ModeInputs {
  online: boolean;
  offlineMode: boolean;
  anyVisible: boolean;
  lastInputAt: number;
  lastRemoteChangeAt: number;
  lastLocalWriteAt: number;
  burstBudgetExhausted: boolean;
  now: number;
}

const BURST_WINDOW_MS = 75_000; // Stay in Burst for 75s after remote change / write / issue open
const ACTIVE_WINDOW_MS = 3 * 60_000; // Stay in Active for 3m after user input
const IDLE_WINDOW_MS = 15 * 60_000; // Stay in Idle from 3m to 15m
const SLEEP_WINDOW_MS = 60 * 60_000; // Stay in low-cost Slow from 15m to 60m, then Sleep (0 reqs/hr overnight)

export function computeSyncMode(inputs: ModeInputs): SyncMode {
  if (inputs.offlineMode || !inputs.online) return 'offline';
  if (!inputs.anyVisible) return 'hidden';

  const recentSignal = Math.max(inputs.lastRemoteChangeAt, inputs.lastLocalWriteAt);
  if (!inputs.burstBudgetExhausted && inputs.now - recentSignal <= BURST_WINDOW_MS) {
    return 'burst';
  }
  if (inputs.now - inputs.lastInputAt <= ACTIVE_WINDOW_MS) {
    return 'active';
  }
  const latestActivity = Math.max(inputs.lastInputAt, recentSignal);
  const elapsed = inputs.now - latestActivity;
  if (elapsed <= IDLE_WINDOW_MS) {
    return 'idle';
  }
  if (elapsed <= SLEEP_WINDOW_MS) {
    return 'slow';
  }
  return 'sleeping';
}

/** Base intervals in ms (before jitter and quota stretch) */
const BASE_INTERVALS_MS: Record<PollJobKind, Record<Exclude<SyncMode, 'offline'>, number | null>> = {
  open_issue: {
    burst: 5_000,
    active: 12_000,
    idle: 30_000,
    slow: 60_000,
    sleeping: null,
    hidden: null,
  },
  open_issue_subissues: {
    burst: 25_000,
    active: 60_000,
    idle: 120_000,
    slow: 240_000,
    sleeping: null,
    hidden: null,
  },
  hot_repo: {
    burst: 6_000,
    active: 15_000,
    idle: 45_000,
    slow: 90_000,
    sleeping: null,
    hidden: null,
  },
  bg_repos_heartbeat: {
    burst: 20_000,
    active: 30_000,
    idle: 90_000,
    slow: 180_000,
    sleeping: null,
    hidden: null,
  },
  open_project: {
    burst: 15_000,
    active: 30_000,
    idle: 90_000,
    slow: 180_000,
    sleeping: null,
    hidden: null,
  },
  projects_list: {
    burst: 20_000,
    active: 45_000,
    idle: 120_000,
    slow: 240_000,
    sleeping: null,
    hidden: null,
  },
  active_metadata: {
    burst: 15_000,
    active: 30_000,
    idle: 90_000,
    slow: 180_000,
    sleeping: null,
    hidden: null,
  },
  open_milestone_activity: {
    burst: 20_000,
    active: 45_000,
    idle: 120_000,
    slow: 240_000,
    sleeping: null,
    hidden: null,
  },
  labels_milestones: {
    burst: 300_000, // 5m
    active: 600_000, // 10m
    idle: 1_200_000, // 20m
    slow: 1_800_000, // 30m
    sleeping: null,
    hidden: null,
  },
  projects_discovery: {
    burst: 900_000, // 15m
    active: 1_800_000, // 30m
    idle: 1_800_000,
    slow: 1_800_000,
    sleeping: null,
    hidden: null,
  },
};

export function computeNextIntervalMs(
  kind: PollJobKind,
  mode: SyncMode,
  options: {
    stretchFactor?: number;
    pollIntervalFloorMs?: number;
    jitterRandom?: () => number;
  } = {}
): number | null {
  if (mode === 'offline') return null;
  const base = BASE_INTERVALS_MS[kind][mode];
  if (base === null) return null;

  const stretch = Math.max(1, options.stretchFactor ?? 1);
  const floor = options.pollIntervalFloorMs ?? 0;
  const scaled = Math.max(base * stretch, floor);

  // ±15% jitter so synchronized clients never stampede GitHub
  const rnd = options.jitterRandom ? options.jitterRandom() : Math.random();
  const jitterMultiplier = 0.85 + rnd * 0.3;
  return Math.max(3_000, Math.round(scaled * jitterMultiplier));
}

/**
 * Tracks Burst duration to cap continuous burst at 2 minutes per rolling 5-minute window
 * (protects GitHub secondary rate limits if a runaway agent edits continuously).
 */
export class BurstCapTracker {
  private slices: { start: number; end: number }[] = [];
  private activeBurstStart: number | null = null;
  private readonly maxBurstMs = 2 * 60_000;
  private readonly rollingWindowMs = 5 * 60_000;

  isExhausted(now = Date.now()): boolean {
    this.prune(now);
    let total = 0;
    for (const s of this.slices) {
      total += Math.max(0, s.end - Math.max(s.start, now - this.rollingWindowMs));
    }
    if (this.activeBurstStart !== null) {
      total += Math.max(0, now - Math.max(this.activeBurstStart, now - this.rollingWindowMs));
    }
    return total >= this.maxBurstMs;
  }

  onModeObserved(mode: SyncMode, now = Date.now()): void {
    this.prune(now);
    if (mode === 'burst') {
      if (this.activeBurstStart === null) this.activeBurstStart = now;
    } else if (this.activeBurstStart !== null) {
      this.slices.push({ start: this.activeBurstStart, end: now });
      this.activeBurstStart = null;
    }
  }

  private prune(now: number) {
    const cutoff = now - this.rollingWindowMs;
    this.slices = this.slices.filter((s) => s.end > cutoff);
  }

  reset() {
    this.slices = [];
    this.activeBurstStart = null;
  }
}
