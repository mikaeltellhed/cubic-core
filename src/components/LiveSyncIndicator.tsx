import React, { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { RefreshCw, Sliders } from 'lucide-react';
import { db } from '../db/database';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type { RateBudgetRecord } from '../types/github';
import { formatRelativeDate } from '../utils/time';
import { AnchoredPopover } from './AnchoredPopover';

interface LiveSyncIndicatorProps {
  syncRuntime: SyncRuntimeState;
  livePollingEnabled: boolean;
  authenticated?: boolean;
  rateBudgets?: RateBudgetRecord[];
  pulsing?: boolean;
  onSyncNow?: () => void;
  onOpenSyncSettings?: () => void;
}

export const LiveSyncIndicator: React.FC<LiveSyncIndicatorProps> = ({
  syncRuntime,
  livePollingEnabled,
  authenticated = true,
  rateBudgets = [],
  pulsing = false,
  onSyncNow,
  onOpenSyncSettings,
}) => {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  // Only subscribe to rateBudgets when the user actually opens this popover
  const liveBudgets = useLiveQuery(
    () => (open ? db.rateBudgets.toArray() : []),
    [open]
  );
  const effectiveBudgets = open && liveBudgets && liveBudgets.length > 0 ? liveBudgets : rateBudgets;

  const now = Date.now();
  const isOffline = syncRuntime.mode === 'offline';
  const isSleeping = syncRuntime.mode === 'sleeping' || syncRuntime.mode === 'hidden';
  const isPaused = Boolean(syncRuntime.pausedUntil && syncRuntime.pausedUntil > now);
  const pauseMin =
    isPaused && syncRuntime.pausedUntil
      ? Math.max(1, Math.ceil((syncRuntime.pausedUntil - now) / 60_000))
      : null;

  const coreBudget = effectiveBudgets.find((b) => b.resource === 'core');
  const graphqlBudget = effectiveBudgets.find((b) => b.resource === 'graphql');
  const formatReset = (resetAt?: number) =>
    resetAt && resetAt > now ? `~${Math.max(1, Math.round((resetAt - now) / 60_000))}m` : null;

  const toggleLive = () => {
    void syncEngine.setLivePollingEnabled(!livePollingEnabled);
  };

  let pillClass =
    'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]';
  let label = 'Live';
  let title = `Live adaptive sync (${syncRuntime.mode}) — click to configure`;

  if (isOffline) {
    pillClass =
      'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]';
    label = 'Offline';
    title = 'Offline — edits are queued locally';
  } else if (!authenticated) {
    pillClass =
      'border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]';
    label = 'Manual';
    title = 'Sign in with GitHub for live background polling';
  } else if (!livePollingEnabled) {
    pillClass =
      'border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]';
    label = 'Off';
    title = 'Live polling is off — click to turn on';
  } else if (isPaused) {
    pillClass =
      'bg-[var(--warning-soft)] border border-transparent text-[var(--warning-fg)] hover:opacity-90';
    label = pauseMin ? `Paused · ${pauseMin}m` : 'Paused';
    title = `GitHub rate-limit cooldown — resumes in ~${pauseMin ?? 1}m`;
  } else if (isSleeping) {
    pillClass =
      'border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]';
    label = 'Sleeping';
    title = 'Live polling is sleeping after prolonged inactivity — click or interact to wake';
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          syncEngine.notifyUserActivity();
          setOpen((v) => !v);
        }}
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`inline-flex items-center gap-1.5 h-[26px] px-2 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${pillClass}`}
      >
        {isOffline ? (
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-faint)]" />
        ) : !authenticated || !livePollingEnabled ? (
          <span className="w-1.5 h-1.5 rounded-full border border-[var(--text-muted)]" />
        ) : isPaused ? (
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
        ) : isSleeping ? (
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)]" />
        ) : (
          <span className="relative flex h-1.5 w-1.5">
            {pulsing && (
              <span className="motion-reduce:hidden animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            )}
            <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500" />
          </span>
        )}
        <span className="hidden sm:inline">{label}</span>
      </button>

      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={btnRef}
        width={268}
        placement="bottom-end"
      >
        <div className="p-3 space-y-3">
          {/* Toggle Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                Live polling
              </div>
              <p className="text-[11px] leading-[1.35] text-[var(--text-muted)]">
                {livePollingEnabled
                  ? 'Uses 0-cost ETag checks so teammate and agent changes appear live.'
                  : 'Background checks are off. Refresh manually or turn on for live updates.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={livePollingEnabled}
              aria-label="Toggle live background polling"
              onClick={toggleLive}
              className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors cursor-pointer mt-0.5 ${
                livePollingEnabled ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
              }`}
            >
              <span
                className={`inline-block h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-transform ${
                  livePollingEnabled ? 'translate-x-[16px]' : 'translate-x-[2px]'
                }`}
              />
            </button>
          </div>

          {/* Status & Quota Summary */}
          <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-1.5 text-[11.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)]">Status</span>
              <span className="text-[var(--text-primary)] font-medium capitalize">
                {isOffline
                  ? 'Offline'
                  : !authenticated
                    ? 'Sign in for live sync'
                    : !livePollingEnabled
                      ? 'Manual only'
                      : isPaused
                        ? `Paused (~${pauseMin ?? 1}m)`
                        : isSleeping
                          ? 'Sleeping (idle >1h)'
                          : `${syncRuntime.mode} · ${syncRuntime.isLeader ? 'leader' : 'shared'}`}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)]">REST quota</span>
              <span className="text-[var(--text-secondary)] font-mono-tabular">
                {coreBudget
                  ? `${coreBudget.remaining.toLocaleString()} left${
                      formatReset(coreBudget.resetAt) ? ` · ${formatReset(coreBudget.resetAt)}` : ''
                    }`
                  : '—'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-muted)]">GraphQL quota</span>
              <span className="text-[var(--text-secondary)] font-mono-tabular">
                {graphqlBudget
                  ? `${graphqlBudget.remaining.toLocaleString()} left${
                      formatReset(graphqlBudget.resetAt)
                        ? ` · ${formatReset(graphqlBudget.resetAt)}`
                        : ''
                    }`
                  : '—'}
              </span>
            </div>

            {syncRuntime.lastCheckedAt > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">Last check</span>
                <span className="text-[var(--text-secondary)]">
                  {formatRelativeDate(new Date(syncRuntime.lastCheckedAt).toISOString())}
                </span>
              </div>
            )}
          </div>

          {/* Actions */}
          {(onSyncNow || onOpenSyncSettings) && (
            <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
              {onSyncNow ? (
                <button
                  type="button"
                  disabled={isOffline}
                  onClick={() => {
                    setOpen(false);
                    onSyncNow();
                  }}
                  className="h-[26px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[11.5px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Sync now</span>
                </button>
              ) : (
                <span />
              )}

              {onOpenSyncSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSyncSettings();
                  }}
                  className="h-[26px] px-2 rounded-[6px] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Sliders className="w-3 h-3" />
                  <span>Sync settings</span>
                </button>
              )}
            </div>
          )}
        </div>
      </AnchoredPopover>
    </>
  );
};
