import { db } from '../../db/database';
import type { SyncMode } from '../../types/github';
import type { RateResource } from './governor';

export interface TabInterest {
  tabId: string;
  visible: boolean;
  activeRepo: string | 'all';
  openIssueId: string | null;
  openProjectId: string | null;
  lastInputAt: number;
  updatedAt: number;
}

export interface MergedInterests {
  anyVisible: boolean;
  hotRepos: string[];
  openIssueIds: string[];
  openProjectIds: string[];
  latestInputAt: number;
}

export type SyncChannelMessage =
  | { t: 'interest'; interest: TabInterest }
  | { t: 'bye'; tabId: string }
  | { t: 'yield'; requesterTabId: string }
  | { t: 'beat'; leaderId: string; mode: SyncMode; pausedUntil: number | null; at: number }
  | { t: 'poke'; target?: 'outbox' | 'hot' | 'issue' | 'project'; key?: string }
  | { t: 'pause'; scope: RateResource | 'all'; until: number }
  | { t: 'remap'; kind: 'issue' | 'project'; oldId: string; newId: string };

const CHANNEL_NAME = 'cubic-sync-v1';
const LEASE_RENEW_MS = 4_000;
const LEASE_TTL_MS = 15_000;
const INTEREST_TTL_MS = 35_000;

export async function runWithNamedLock<T>(
  lockName: string,
  fn: () => Promise<T>,
  options: { ifAvailable?: boolean } = {}
): Promise<{ acquired: boolean; value?: T }> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    let acquired = false;
    let value: T | undefined;
    await navigator.locks.request(
      lockName,
      { mode: 'exclusive', ifAvailable: Boolean(options.ifAvailable) },
      async (lock) => {
        if (!lock) return;
        acquired = true;
        value = await fn();
      }
    );
    return { acquired, value };
  }

  // Fallback: atomic Dexie lease transaction
  const owner = `fallback-${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const claimed = await db.transaction('rw', db.syncLeases, async () => {
    const existing = await db.syncLeases.get(lockName);
    if (existing && existing.expiresAt > now && existing.owner !== owner) {
      return false;
    }
    await db.syncLeases.put({
      name: lockName,
      owner,
      epoch: (existing?.epoch ?? 0) + 1,
      expiresAt: now + LEASE_TTL_MS,
    });
    return true;
  });

  if (!claimed) return { acquired: false };
  try {
    const value = await fn();
    return { acquired: true, value };
  } finally {
    await db.transaction('rw', db.syncLeases, async () => {
      const existing = await db.syncLeases.get(lockName);
      if (existing?.owner === owner) {
        await db.syncLeases.delete(lockName);
      }
    }).catch(() => {});
  }
}

export class SyncCoordinator {
  readonly tabId: string;
  private channel: BroadcastChannel | null = null;
  private isLeaderFlag = false;
  private leaderRelease: (() => void) | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private leaseRenewTimer: ReturnType<typeof setInterval> | null = null;
  private peerInterests = new Map<string, TabInterest>();
  private localInterest: TabInterest;
  private started = false;
  private currentLeaderId: string | null = null;
  private lastBeatAt = 0;

  private onLeaderChange: (isLeader: boolean) => void;
  private onMessageCallback: (msg: SyncChannelMessage) => void;
  private getStatusForBeat: () => { mode: SyncMode; pausedUntil: number | null };

  constructor(callbacks: {
    onLeaderChange: (isLeader: boolean) => void;
    onMessage: (msg: SyncChannelMessage) => void;
    getStatusForBeat: () => { mode: SyncMode; pausedUntil: number | null };
  }) {
    this.tabId = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.onLeaderChange = callbacks.onLeaderChange;
    this.onMessageCallback = callbacks.onMessage;
    this.getStatusForBeat = callbacks.getStatusForBeat;
    const now = Date.now();
    this.localInterest = {
      tabId: this.tabId,
      visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      activeRepo: 'all',
      openIssueId: null,
      openProjectId: null,
      lastInputAt: now,
      updatedAt: now,
    };
  }

  isLeader(): boolean {
    return this.isLeaderFlag;
  }

  start(): () => void {
    if (this.started) return () => {};
    this.started = true;

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL_NAME);
      this.channel.onmessage = (ev: MessageEvent<SyncChannelMessage>) => {
        this.handleChannelMessage(ev.data);
      };
    }

    this.broadcastInterest();
    void this.tryAcquireLeadership();

    this.heartbeatTimer = setInterval(() => {
      this.broadcastInterest();
      if (this.isLeaderFlag) {
        const status = this.getStatusForBeat();
        this.post({
          t: 'beat',
          leaderId: this.tabId,
          mode: status.mode,
          pausedUntil: status.pausedUntil,
          at: Date.now(),
        });
      } else {
        // If we are visible and haven't heard from any leader recently, claim leadership
        if (this.localInterest.visible && Date.now() - this.lastBeatAt > LEASE_TTL_MS) {
          void this.tryAcquireLeadership();
        } else if (this.localInterest.visible && this.currentLeaderId) {
          // Ask a hidden leader to yield if it is hidden while we are visible
          const leaderPeer = this.peerInterests.get(this.currentLeaderId);
          if (leaderPeer && !leaderPeer.visible) {
            this.post({ t: 'yield', requesterTabId: this.tabId });
          }
        }
      }
    }, 5_000);

    const onPageHide = () => {
      this.post({ t: 'bye', tabId: this.tabId });
      this.releaseLeadership();
    };
    const onPageShow = () => {
      this.updateLocalInterest({ visible: document.visibilityState === 'visible' });
      void this.tryAcquireLeadership();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onPageShow);
    }

    return () => {
      this.started = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onPageShow);
      }
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      this.post({ t: 'bye', tabId: this.tabId });
      this.releaseLeadership();
      this.channel?.close();
      this.channel = null;
    };
  }

  updateLocalInterest(patch: Partial<Omit<TabInterest, 'tabId' | 'updatedAt'>>): void {
    this.localInterest = {
      ...this.localInterest,
      ...patch,
      updatedAt: Date.now(),
    };
    this.broadcastInterest();
    // If we just became visible and are not leader, nudge a hidden leader to yield
    if (patch.visible && !this.isLeaderFlag) {
      this.post({ t: 'yield', requesterTabId: this.tabId });
      void this.tryAcquireLeadership();
    }
  }

  getMergedInterests(now = Date.now()): MergedInterests {
    // Prune stale peer interests
    for (const [id, peer] of this.peerInterests) {
      if (now - peer.updatedAt > INTEREST_TTL_MS) {
        this.peerInterests.delete(id);
      }
    }

    const all: TabInterest[] = [this.localInterest, ...this.peerInterests.values()];
    const visibleTabs = all.filter((t) => t.visible);
    const activeSet = visibleTabs.length > 0 ? visibleTabs : all;

    const hotRepoSet = new Set<string>();
    const issueSet = new Set<string>();
    const projectSet = new Set<string>();
    let latestInputAt = this.localInterest.lastInputAt;

    for (const tab of activeSet) {
      if (tab.lastInputAt > latestInputAt) latestInputAt = tab.lastInputAt;
      if (tab.activeRepo && tab.activeRepo !== 'all') hotRepoSet.add(tab.activeRepo);
      if (tab.openIssueId) {
        issueSet.add(tab.openIssueId);
        const hashIdx = tab.openIssueId.lastIndexOf('#');
        if (hashIdx > 0) hotRepoSet.add(tab.openIssueId.slice(0, hashIdx));
      }
      if (tab.openProjectId) projectSet.add(tab.openProjectId);
    }

    return {
      anyVisible: visibleTabs.length > 0,
      hotRepos: Array.from(hotRepoSet),
      openIssueIds: Array.from(issueSet),
      openProjectIds: Array.from(projectSet),
      latestInputAt,
    };
  }

  post(msg: SyncChannelMessage): void {
    try {
      this.channel?.postMessage(msg);
    } catch {
      // Ignore closed channel
    }
  }

  private broadcastInterest() {
    this.post({ t: 'interest', interest: this.localInterest });
  }

  private handleChannelMessage(msg: SyncChannelMessage) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'interest') {
      if (msg.interest.tabId !== this.tabId) {
        this.peerInterests.set(msg.interest.tabId, msg.interest);
      }
      return;
    }
    if (msg.t === 'bye') {
      this.peerInterests.delete(msg.tabId);
      if (msg.tabId === this.currentLeaderId) {
        this.currentLeaderId = null;
        this.lastBeatAt = 0;
        void this.tryAcquireLeadership();
      }
      return;
    }
    if (msg.t === 'beat') {
      this.currentLeaderId = msg.leaderId;
      this.lastBeatAt = msg.at;
      this.onMessageCallback(msg);
      return;
    }
    if (msg.t === 'yield') {
      // Only step down if we are currently hidden and another visible tab asked
      if (this.isLeaderFlag && !this.localInterest.visible && msg.requesterTabId !== this.tabId) {
        this.releaseLeadership();
      }
      return;
    }
    this.onMessageCallback(msg);
  }

  private async tryAcquireLeadership(): Promise<void> {
    if (!this.started || this.isLeaderFlag) return;

    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      void navigator.locks
        .request('cubic:poll-leader', { mode: 'exclusive', ifAvailable: true }, async (lock) => {
          if (!lock || !this.started) return;
          this.setLeader(true);
          await new Promise<void>((resolve) => {
            this.leaderRelease = resolve;
          });
          this.setLeader(false);
        })
        .catch(() => {});
      return;
    }

    // Fallback: atomic Dexie lease
    const now = Date.now();
    const claimed = await db.transaction('rw', db.syncLeases, async () => {
      const existing = await db.syncLeases.get('poll-leader');
      if (existing && existing.expiresAt > now && existing.owner !== this.tabId) {
        return false;
      }
      await db.syncLeases.put({
        name: 'poll-leader',
        owner: this.tabId,
        epoch: (existing?.epoch ?? 0) + 1,
        expiresAt: now + LEASE_TTL_MS,
      });
      return true;
    }).catch(() => true);

    if (!claimed || !this.started) return;
    this.setLeader(true);
    this.leaseRenewTimer = setInterval(() => {
      if (!this.isLeaderFlag) return;
      void db.syncLeases
        .put({
          name: 'poll-leader',
          owner: this.tabId,
          epoch: 1,
          expiresAt: Date.now() + LEASE_TTL_MS,
        })
        .catch(() => {});
    }, LEASE_RENEW_MS);
  }

  private releaseLeadership() {
    if (this.leaseRenewTimer) {
      clearInterval(this.leaseRenewTimer);
      this.leaseRenewTimer = null;
    }
    if (this.leaderRelease) {
      const rel = this.leaderRelease;
      this.leaderRelease = null;
      rel();
    } else if (this.isLeaderFlag) {
      this.setLeader(false);
      void db.transaction('rw', db.syncLeases, async () => {
        const cur = await db.syncLeases.get('poll-leader');
        if (cur?.owner === this.tabId) await db.syncLeases.delete('poll-leader');
      }).catch(() => {});
    }
  }

  private setLeader(next: boolean) {
    if (this.isLeaderFlag === next) return;
    this.isLeaderFlag = next;
    if (next) {
      this.currentLeaderId = this.tabId;
      this.lastBeatAt = Date.now();
    }
    this.onLeaderChange(next);
  }
}
