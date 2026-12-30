/**
 * Hover & keyboard intent-debounced prefetch controller.
 *
 * Prevents rapid mouse sweeps or held J/K key navigation from launching
 * bursts of IndexedDB reads and GitHub API requests:
 * - Waits `delayMs` (180ms default for pointer hover, 220ms for keyboard)
 *   before starting a prefetch.
 * - Cancels pending timers immediately when the pointer leaves or moves to
 *   another row, or when the user clicks to open an item.
 * - Enforces max 1 concurrent hover prefetch so user-initiated clicks
 *   never queue behind speculative row hovers.
 */

export type PrefetchKind = 'issue' | 'pull';

export class PrefetchController {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pendingTarget: { kind: PrefetchKind; id: string } | null = null;
  private activeCount = 0;
  private readonly issueFn: (id: string) => Promise<unknown>;
  private readonly pullFn: (id: string) => Promise<unknown>;

  constructor(fns: {
    prefetchIssue: (id: string) => Promise<unknown>;
    prefetchPull: (id: string) => Promise<unknown>;
  }) {
    this.issueFn = fns.prefetchIssue;
    this.pullFn = fns.prefetchPull;
  }

  scheduleIssue(id: string, delayMs = 180): void {
    this.schedule('issue', id, delayMs);
  }

  schedulePullRequest(id: string, delayMs = 180): void {
    this.schedule('pull', id, delayMs);
  }

  cancel(id?: string): void {
    if (id && this.pendingTarget && this.pendingTarget.id !== id) {
      return;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pendingTarget = null;
  }

  private schedule(kind: PrefetchKind, id: string, delayMs: number): void {
    if (this.pendingTarget?.kind === kind && this.pendingTarget.id === id) {
      return;
    }
    this.cancel();
    this.pendingTarget = { kind, id };
    this.timer = setTimeout(() => {
      this.timer = null;
      const target = this.pendingTarget;
      this.pendingTarget = null;
      if (!target) return;
      if (this.activeCount >= 1) return;
      this.activeCount += 1;
      const run = target.kind === 'issue' ? this.issueFn(target.id) : this.pullFn(target.id);
      void run.catch(() => {}).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
      });
    }, delayMs);
  }
}
