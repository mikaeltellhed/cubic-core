import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  CircleDot,
  Database,
  ExternalLink,
  FolderGit2,
  Github,
  GitPullRequest,
  KeyRound,
  Keyboard,
  Layers,
  Loader2,
  Milestone,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sliders,
  Sun,
  Tag,
  Trash2,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { db, updateSettings } from '../db/database';
import {
  clearOAuthSessionOnly,
  getEffectiveToken,
  prepareForAccountSwitch,
  signOutAll,
  useAuthSession,
} from '../services/authSession';
import { githubApi } from '../services/githubApi';
import { DEFAULT_GITHUB_APP_SLUG } from '../services/githubDeviceAuth';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  AppSettings,
  MutationRecord,
  RateBudgetRecord,
  RepoNavItemKey,
  RepoRecord,
  WorkspaceNavItemKey,
} from '../types/github';
import {
  clearRepoOverrides,
  countCustomRepoOverrides,
  getHiddenRepoDefaults,
  hasAnySidebarCustomization,
  isWorkspaceItemVisible,
  REPO_NAV_ITEMS,
  resetSidebarConfig,
  toggleRepoDefaultItem,
  toggleWorkspaceItem,
  WORKSPACE_NAV_ITEMS,
} from '../utils/sidebarConfig';
import { formatRelativeDate } from '../utils/time';
import { GitHubDeviceLoginCard } from './GitHubDeviceLoginCard';
import { ProjectCubeIcon, UserAvatar } from './Icons';

export type SettingsTab = 'general' | 'github' | 'sync';

interface SettingsViewProps {
  initialTab?: SettingsTab;
  settings: AppSettings;
  repos: RepoRecord[];
  mutations: MutationRecord[];
  rateBudgets?: RateBudgetRecord[];
  syncRuntime?: SyncRuntimeState;
  cachedCounts: {
    issues: number;
    comments?: number;
    labels: number;
    milestones: number;
    projects?: number;
  };
  isSyncing: boolean;
  onSetTheme: (theme: 'dark' | 'light' | 'system') => void;
  onToggleOffline: () => void;
  onSyncAll: (full?: boolean) => void;
  onOpenShortcuts: () => void;
  onBack?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  initialTab = 'general',
  settings,
  repos,
  mutations,
  rateBudgets = [],
  syncRuntime,
  cachedCounts,
  isSyncing,
  onSetTheme,
  onToggleOffline,
  onSyncAll,
  onOpenShortcuts,
  onBack,
}) => {
  const auth = useAuthSession();
  const patAllowed = auth.patPolicyStatus === 'allowed';
  const effectiveToken = getEffectiveToken(settings.githubToken);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  // Never pre-populate credential inputs from persisted state
  const [tokenInput, setTokenInput] = useState('');
  const [repoInput, setRepoInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [userRepos, setUserRepos] = useState<
    { full_name: string; description: string; private: boolean; open_issues_count: number }[]
  >([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [compactReport, setCompactReport] = useState<string | null>(null);
  const [storageUsageMb, setStorageUsageMb] = useState<string | null>(null);

  // Per-repo Fine-Grained PATs for private Report data repositories
  const reportDataTokens = useLiveQuery(() => db.reportDataTokens.toArray(), []) ?? [];
  const [dataRepoInput, setDataRepoInput] = useState('');
  const [dataTokenInput, setDataTokenInput] = useState('');
  const [dataTokenError, setDataTokenError] = useState<string | null>(null);
  const [savingDataToken, setSavingDataToken] = useState(false);
  const [inspectingDataToken, setInspectingDataToken] = useState(false);
  const [discoveredDataRepos, setDiscoveredDataRepos] = useState<
    { full_name: string; private: boolean; description: string }[] | null
  >(null);
  const [selectedDataRepos, setSelectedDataRepos] = useState<Record<string, boolean>>({});
  const [dataRepoSearch, setDataRepoSearch] = useState('');
  const [manualDataRepoMode, setManualDataRepoMode] = useState(false);

  const isLocalhost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

  useEffect(() => {
    if (tab !== 'sync' || typeof navigator === 'undefined' || !navigator.storage?.estimate) return;
    void navigator.storage
      .estimate()
      .then((est) => {
        if (typeof est.usage === 'number') {
          setStorageUsageMb((est.usage / (1024 * 1024)).toFixed(1));
        }
      })
      .catch(() => {});
  }, [tab, compactReport]);

  const refreshGitHubRepos = async (token = effectiveToken) => {
    if (!token) {
      setUserRepos([]);
      return;
    }
    setLoadingRepos(true);
    setError(null);
    try {
      const fetched = await githubApi.listUserRepos(token);
      setUserRepos(fetched.slice(0, 30));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load GitHub repositories');
    } finally {
      setLoadingRepos(false);
    }
  };

  useEffect(() => {
    if (!effectiveToken) {
      setTokenInput('');
      setUserRepos([]);
    } else if (tab === 'github') {
      void refreshGitHubRepos(effectiveToken);
    }
  }, [tab, effectiveToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const liveRateBudgets = useLiveQuery(() => db.rateBudgets.toArray(), []) ?? rateBudgets;
  const liveCommentsCount = useLiveQuery(() => db.comments.count(), []) ?? cachedCounts.comments ?? 0;

  const total304Hits =
    repos.reduce((sum, r) => sum + (r.cacheHits304 ?? 0), 0) + syncEngine.getSession304Hits();
  const coreBudget = liveRateBudgets.find((b) => b.resource === 'core');
  const graphqlBudget = liveRateBudgets.find((b) => b.resource === 'graphql');
  const formatResetMin = (resetAt?: number | null) =>
    resetAt && resetAt > Date.now()
      ? Math.max(1, Math.round((resetAt - Date.now()) / 60_000))
      : null;
  const coreResetMinutes = formatResetMin(coreBudget?.resetAt ?? settings.rateLimitReset);
  const graphqlResetMinutes = formatResetMin(graphqlBudget?.resetAt);
  const coreRemaining = coreBudget?.remaining ?? settings.rateLimitRemaining;
  const coreLimit = coreBudget?.limit ?? settings.rateLimitLimit ?? 5000;
  const isRatePaused = Boolean(syncRuntime?.pausedUntil && syncRuntime.pausedUntil > Date.now());
  const pausedMin = isRatePaused && syncRuntime?.pausedUntil
    ? Math.max(1, Math.ceil((syncRuntime.pausedUntil - Date.now()) / 60_000))
    : null;
  const livePollingEnabled = settings.livePollingEnabled !== false;
  const connectedSet = new Set(repos.map((r) => r.fullName.toLowerCase()));

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    if (!patAllowed) {
      setError(
        auth.patDisabled
          ? 'Personal Access Tokens are disabled on this instance. Please sign in with GitHub.'
          : 'Could not verify whether Personal Access Tokens are enabled on this host. Please try again.'
      );
      return;
    }
    setBusy(true);
    try {
      const cleaned = tokenInput.trim();
      setTokenInput('');
      if (!cleaned) {
        await signOutAll();
        setUserRepos([]);
        setStatusMsg('Signed out and cleared local credentials.');
        return;
      }
      const viewer = await githubApi.getViewer(cleaned);
      await prepareForAccountSwitch(viewer.id);
      await clearOAuthSessionOnly();
      await updateSettings({ githubToken: cleaned, viewer });
      syncEngine.notifyAuthChanged();
      const fetchedRepos = await githubApi.listUserRepos(cleaned);
      setUserRepos(fetchedRepos.slice(0, 20));
      setStatusMsg(`Connected as @${viewer.login}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to authenticate with GitHub');
    } finally {
      setBusy(false);
    }
  };

  const handleAddRepo = async (fullName: string) => {
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const added = await syncEngine.connectRepository(fullName);
      setRepoInput('');
      setStatusMsg(`Connected ${added.fullName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load repository');
    } finally {
      setBusy(false);
    }
  };

  const tabs: { id: SettingsTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'general', label: 'General', icon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'github', label: 'GitHub & Repos', icon: <FolderGit2 className="w-3.5 h-3.5" /> },
    {
      id: 'sync',
      label: 'Sync & Performance',
      icon: <Database className="w-3.5 h-3.5" />,
      badge: mutations.length > 0 ? mutations.length : undefined,
    },
  ];

  return (
    <div className="flex-1 flex h-full bg-[var(--bg-canvas)] min-w-0 overflow-hidden">
      {/* Settings Left Sub-Nav (Screenshot 4 craft: "< Back to app") */}
      <nav
        aria-label="Settings sections"
        className="w-[224px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/55 p-3 space-y-4 hidden sm:flex sm:flex-col"
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 h-[30px] px-2 rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer w-fit"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Back to app</span>
          </button>
        )}

        <div className="space-y-0.5">
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`w-full flex items-center justify-between h-[31px] px-2.5 rounded-[7px] text-[13px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="text-[var(--text-muted)]">{t.icon}</span>
                  <span>{t.label}</span>
                </span>
                {t.badge !== undefined && (
                  <span className="px-1.5 py-0.5 text-[10.5px] leading-none rounded bg-[var(--warning-soft)] text-[var(--warning-fg)] tabular-nums">
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Settings Content Area */}
      <div className="flex-1 overflow-y-auto px-8 py-10">
        {/* Mobile Tab Strip */}
        <div className="flex sm:hidden items-center gap-1 mb-5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`h-[28px] px-2.5 rounded-full text-[12px] cursor-pointer ${
                tab === t.id
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="max-w-[720px] mx-auto space-y-6">
            {/* GENERAL TAB */}
            {tab === 'general' && (
              <>
                <div className="space-y-1">
                  <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">Appearance</h2>
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    Choose how Cubic looks across your workspace.
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  {(
                    [
                      ['light', 'Light', Sun],
                      ['dark', 'Dark', Moon],
                      ['system', 'System', Monitor],
                    ] as const
                  ).map(([mode, label, Icon]) => {
                    const active = settings.theme === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onSetTheme(mode)}
                        className={`p-3.5 rounded-[8px] border text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]'
                            : 'bg-[var(--bg-surface)]/75 border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-default)]'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="text-[13px] font-medium">{label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="border-t border-[var(--border-subtle)] pt-5 space-y-3">
                  {(() => {
                    const sidebarCfg = settings.sidebarConfig;
                    const hiddenRepoDefaults = getHiddenRepoDefaults(sidebarCfg);
                    const customOverrides = countCustomRepoOverrides(sidebarCfg);
                    const hasCustom = hasAnySidebarCustomization(sidebarCfg);

                    const renderWorkspaceChipIcon = (key: WorkspaceNavItemKey) => {
                      switch (key) {
                        case 'all_issues':
                          return <Layers className="w-3.5 h-3.5 shrink-0" />;
                        case 'pull_requests':
                          return <GitPullRequest className="w-3.5 h-3.5 shrink-0" />;
                        case 'reports':
                          return <BarChart3 className="w-3.5 h-3.5 shrink-0" />;
                        case 'projects':
                          return <ProjectCubeIcon size={13.5} className="shrink-0" />;
                        case 'milestones':
                          return <Milestone className="w-3.5 h-3.5 shrink-0" />;
                        case 'labels':
                          return <Tag className="w-3.5 h-3.5 shrink-0" />;
                      }
                    };

                    const renderRepoChipIcon = (key: RepoNavItemKey) => {
                      switch (key) {
                        case 'issues':
                          return <CircleDot className="w-3.5 h-3.5 shrink-0" />;
                        case 'pull_requests':
                          return <GitPullRequest className="w-3.5 h-3.5 shrink-0" />;
                        case 'reports':
                          return <BarChart3 className="w-3.5 h-3.5 shrink-0" />;
                        case 'milestones':
                          return <Milestone className="w-3.5 h-3.5 shrink-0" />;
                        case 'projects':
                          return <ProjectCubeIcon size={13.5} className="shrink-0" />;
                      }
                    };

                    return (
                      <>
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                              Sidebar navigation
                            </div>
                            <div className="text-[12px] text-[var(--text-muted)]">
                              Choose which sections appear in the sidebar. Hover any section or repository header and click{' '}
                              <span className="font-mono-tabular">···</span> to customize per repo.
                            </div>
                          </div>
                          {hasCustom && (
                            <button
                              type="button"
                              onClick={() => void updateSettings({ sidebarConfig: resetSidebarConfig() })}
                              className="h-[26px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer transition-colors"
                            >
                              Reset all
                            </button>
                          )}
                        </div>

                        <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 divide-y divide-[var(--border-subtle)]">
                          <div className="p-3.5 space-y-2">
                            <div className="text-[11.5px] font-medium text-[var(--text-muted)]">
                              Workspace
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {WORKSPACE_NAV_ITEMS.map((item) => {
                                const visible = isWorkspaceItemVisible(sidebarCfg, item.key);
                                return (
                                  <button
                                    key={item.key}
                                    type="button"
                                    role="checkbox"
                                    aria-checked={visible}
                                    onClick={() =>
                                      void updateSettings({
                                        sidebarConfig: toggleWorkspaceItem(sidebarCfg, item.key),
                                      })
                                    }
                                    className={`h-[28px] px-2.5 rounded-[6px] border text-[12px] inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                                      visible
                                        ? 'bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-primary)] font-medium'
                                        : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:border-[var(--border-default)]'
                                    }`}
                                  >
                                    <span
                                      className={`w-[13px] h-[13px] rounded-[3.5px] flex items-center justify-center shrink-0 transition-colors ${
                                        visible
                                          ? 'bg-[var(--accent)] border border-[var(--accent)] text-white'
                                          : 'border border-[var(--border-strong)] text-transparent'
                                      }`}
                                    >
                                      <Check className="w-[9.5px] h-[9.5px]" strokeWidth={2.75} />
                                    </span>
                                    <span className={visible ? 'text-[var(--text-muted)]' : 'text-[var(--text-faint)]'}>
                                      {renderWorkspaceChipIcon(item.key)}
                                    </span>
                                    <span>{item.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="p-3.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                                Repositories (default)
                              </span>
                              {customOverrides > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void updateSettings({
                                      sidebarConfig: clearRepoOverrides(sidebarCfg),
                                    })
                                  }
                                  className="text-[11.5px] text-[var(--accent-fg)] hover:underline cursor-pointer"
                                >
                                  Apply defaults to {customOverrides} customized{' '}
                                  {customOverrides === 1 ? 'repo' : 'repos'}
                                </button>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {REPO_NAV_ITEMS.map((item) => {
                                const visible = !hiddenRepoDefaults.includes(item.key);
                                return (
                                  <button
                                    key={item.key}
                                    type="button"
                                    role="checkbox"
                                    aria-checked={visible}
                                    onClick={() =>
                                      void updateSettings({
                                        sidebarConfig: toggleRepoDefaultItem(sidebarCfg, item.key),
                                      })
                                    }
                                    className={`h-[28px] px-2.5 rounded-[6px] border text-[12px] inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                                      visible
                                        ? 'bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-primary)] font-medium'
                                        : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:border-[var(--border-default)]'
                                    }`}
                                  >
                                    <span
                                      className={`w-[13px] h-[13px] rounded-[3.5px] flex items-center justify-center shrink-0 transition-colors ${
                                        visible
                                          ? 'bg-[var(--accent)] border border-[var(--accent)] text-white'
                                          : 'border border-[var(--border-strong)] text-transparent'
                                      }`}
                                    >
                                      <Check className="w-[9.5px] h-[9.5px]" strokeWidth={2.75} />
                                    </span>
                                    <span className={visible ? 'text-[var(--text-muted)]' : 'text-[var(--text-faint)]'}>
                                      {renderRepoChipIcon(item.key)}
                                    </span>
                                    <span>{item.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      </>
                    );
                  })()}
                </div>

                <div className="border-t border-[var(--border-subtle)] pt-5 flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      Keyboard shortcuts
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Navigate, filter, and edit issues without touching your mouse.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenShortcuts}
                    className="h-[30px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Keyboard className="w-3.5 h-3.5" />
                    <span>View shortcuts</span>
                    <kbd className="kbd-key ml-1">?</kbd>
                  </button>
                </div>

                <div className="border-t border-[var(--border-subtle)] pt-5 flex items-center justify-between gap-4 flex-wrap">
                  <div className="space-y-0.5">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      Documentation
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Guides for workflow statuses, coding agents, live sync, security, and self-hosting.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href="https://docs.cubicissues.dev/workflow-conventions"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-[30px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                    >
                      <span>Workflow &amp; Agents</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href="https://docs.cubicissues.dev"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-[30px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] text-[var(--text-primary)] inline-flex items-center gap-1.5"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Docs</span>
                    </a>
                  </div>
                </div>

                <div className="border-t border-[var(--border-subtle)] pt-5 flex items-center justify-between gap-4 flex-wrap">
                  <div className="space-y-0.5">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      Open source
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      Cubic is MIT-licensed open-source software built on top of GitHub Issues.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href="https://github.com/mikaeltellhed/cubic-issues/issues/new/choose"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-[30px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                    >
                      <span>Report an issue</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href="https://github.com/mikaeltellhed/cubic-issues"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-[30px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] text-[var(--text-primary)] inline-flex items-center gap-1.5"
                    >
                      <Github className="w-3.5 h-3.5" />
                      <span>GitHub</span>
                    </a>
                  </div>
                </div>
              </>
            )}

            {/* GITHUB & REPOS TAB */}
            {tab === 'github' && (
              <>
                <div className="space-y-1">
                  <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                    GitHub Account & Repositories
                  </h2>
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    {patAllowed
                      ? auth.oauthEnabled
                        ? 'Sign in with GitHub, paste a personal access token, or load any public repository.'
                        : 'Sign in with GitHub Device Flow, paste a personal access token, or load any public repository.'
                      : 'Sign in with GitHub OAuth or load any public repository.'}
                  </p>
                </div>

                <GitHubDeviceLoginCard
                  settings={settings}
                  onSignedIn={(viewer, fetchedRepos) => {
                    setUserRepos(fetchedRepos);
                    setStatusMsg(`Signed in as @${viewer.login} — pick any repository below to connect.`);
                  }}
                />

                {patAllowed && (
                  <details
                    open={isLocalhost && !effectiveToken}
                    className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45"
                  >
                    <summary className="px-4 py-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer select-none flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      <span>Or connect with a Personal Access Token (PAT)</span>
                    </summary>
                    <form onSubmit={(e) => void handleSaveToken(e)} className="px-4 pb-4 pt-1 space-y-3">
                      <div className="flex items-center justify-between">
                        <label htmlFor="settings-gh-pat" className="text-[12px] text-[var(--text-muted)]">
                          Fine-grained or classic token
                        </label>
                        {settings.githubToken && settings.viewer && (
                          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--success)]">
                            <UserAvatar user={settings.viewer} size={15} />@{settings.viewer.login}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          id="settings-gh-pat"
                          type="password"
                          value={tokenInput}
                          onChange={(e) => setTokenInput(e.target.value)}
                          placeholder="ghp_... or github_pat_..."
                          className="flex-1 h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] font-mono-tabular text-[12px] text-[var(--text-primary)] outline-none"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="h-[32px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Verify & Save</span>
                        </button>
                      </div>

                      <p className="text-[11.5px] text-[var(--text-muted)] flex items-start gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)] shrink-0 mt-0.5" />
                        <span>
                          Stored only in your browser and sent directly to <code>api.github.com</code>. Fine-grained
                          scopes: <strong>Issues (Read &amp; write)</strong> + <strong>Metadata (Read)</strong>.
                        </span>
                      </p>
                    </form>
                  </details>
                )}

                {/* Add Repo */}
                <div className="p-4 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 space-y-3">
                  <label htmlFor="settings-repo-add" className="text-[12.5px] font-medium text-[var(--text-primary)] block">
                    Add a repository
                  </label>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (repoInput.trim()) void handleAddRepo(repoInput);
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      id="settings-repo-add"
                      type="text"
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="owner/repo (e.g. vitejs/vite)"
                      className="flex-1 h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || !repoInput.trim()}
                      className="h-[32px] px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] hover:bg-[var(--bg-active)] text-[12px] text-[var(--text-primary)] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Connect</span>
                    </button>
                  </form>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11px] text-[var(--text-muted)]">Try a public repo:</span>
                    {['vitejs/vite', 'pmndrs/zustand', 'dexie/Dexie.js'].map((sample) => (
                      <button
                        key={sample}
                        type="button"
                        disabled={busy || connectedSet.has(sample.toLowerCase())}
                        onClick={() => void handleAddRepo(sample)}
                        className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[11px] font-mono-tabular text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                      >
                        {sample}
                      </button>
                    ))}
                  </div>
                </div>

                {error && (
                  <div className="p-2.5 rounded-[6px] bg-[var(--danger-soft)] text-[var(--danger)] text-[12px]">
                    {error}
                  </div>
                )}
                {statusMsg && (
                  <div className="p-2.5 rounded-[6px] bg-[var(--accent-soft)] text-[var(--text-primary)] text-[12px]">
                    {statusMsg}
                  </div>
                )}

                {effectiveToken && (
                  <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
                    <div className="px-4 h-[38px] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                      <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Your GitHub Repositories ({userRepos.length})
                      </h3>
                      <div className="flex items-center gap-2">
                        <a
                          href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11.5px] text-[var(--accent-fg)] hover:underline inline-flex items-center gap-1"
                        >
                          <span>Choose repos on GitHub</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          disabled={loadingRepos}
                          onClick={() => void refreshGitHubRepos()}
                          className="h-[24px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${loadingRepos ? 'animate-spin' : ''}`} />
                          <span>Refresh</span>
                        </button>
                      </div>
                    </div>

                    {userRepos.length === 0 ? (
                      <div className="p-4 text-[12.5px] text-[var(--text-muted)] space-y-2.5">
                        <p>
                          No repositories are granted to Cubic yet. Click below to select which repositories Cubic can
                          access on GitHub, then click <strong>Refresh</strong>.
                        </p>
                        <a
                          href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="h-[30px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
                        >
                          <span>Grant repository access on GitHub</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    ) : (
                      <div className="max-h-[240px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
                        {userRepos.map((r) => {
                          const isAdded = connectedSet.has(r.full_name.toLowerCase());
                          return (
                            <div key={r.full_name} className="px-4 py-2.5 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                                  {r.full_name}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)] truncate">
                                  {r.open_issues_count} open · {r.description || 'No description'}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={isAdded || busy}
                                onClick={() => void handleAddRepo(r.full_name)}
                                className="h-[25px] px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-primary)] disabled:opacity-50 flex items-center gap-1 cursor-pointer shrink-0"
                              >
                                {isAdded ? (
                                  <>
                                    <Check className="w-3 h-3 text-[var(--success)]" />
                                    <span>Connected</span>
                                  </>
                                ) : (
                                  <span>Connect</span>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Connected Repos List */}
                <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
                  <div className="px-4 h-[38px] border-b border-[var(--border-subtle)] flex items-center justify-between">
                    <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      Connected Repositories ({repos.length})
                    </h3>
                  </div>
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {repos.map((r) => (
                      <div key={r.fullName} className="px-4 py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] font-medium text-[var(--text-primary)]">{r.fullName}</span>
                            {r.isDemo && (
                              <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                                demo
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                            {r.description || 'GitHub repository'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void syncEngine.removeRepository(r.fullName)}
                          title="Disconnect repository"
                          className="w-[26px] h-[26px] flex items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Report Data Source Tokens (per-repo Fine-Grained PATs, local IndexedDB only) */}
                {patAllowed && (
                <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3 flex-wrap">
                    <div className="space-y-0.5">
                      <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
                        <span>Report Data Source Tokens ({reportDataTokens.length})</span>
                      </h3>
                      <p className="text-[11.5px] text-[var(--text-muted)]">
                        Optional Fine-Grained PATs (<strong>Contents: Read-only</strong>) for one or more private data repositories so Cubic Reports can read JSON/CSV files without granting source-code access to Cubic&apos;s main GitHub App.
                      </p>
                    </div>
                    <a
                      href="https://github.com/settings/personal-access-tokens/new"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11.5px] text-[var(--accent-fg)] hover:underline inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Create Fine-Grained PAT</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {reportDataTokens.length > 0 && (
                    <div className="divide-y divide-[var(--border-subtle)] border-b border-[var(--border-subtle)]">
                      {reportDataTokens.map((t) => (
                        <div key={t.repoFullName} className="px-4 py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[12.5px] font-mono-tabular font-medium text-[var(--text-primary)] truncate">
                                {t.repoFullName}
                              </span>
                              <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] font-mono-tabular">
                                ••••••••
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              Added {formatRelativeDate(new Date(t.addedAt).toISOString())} · stored in browser only
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void syncEngine.deleteReportDataToken(t.repoFullName)}
                            title="Remove data source token"
                            className="w-[26px] h-[26px] flex items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="p-4 space-y-3">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const tok = dataTokenInput.trim();
                        if (!tok) return;
                        setInspectingDataToken(true);
                        setDataTokenError(null);
                        setDiscoveredDataRepos(null);
                        setDataRepoSearch('');
                        void githubApi
                          .listUserRepos(tok, 2)
                          .then((found) => {
                            const mapped = found.map((r) => ({
                              full_name: r.full_name,
                              private: r.private,
                              description: r.description,
                            }));
                            setDiscoveredDataRepos(mapped);
                            const initialSel: Record<string, boolean> = {};
                            if (mapped.length <= 10) {
                              for (const r of mapped) initialSel[r.full_name] = true;
                            }
                            setSelectedDataRepos(initialSel);
                            if (mapped.length === 0) {
                              setManualDataRepoMode(true);
                            }
                          })
                          .catch((err) => {
                            setDataTokenError(
                              err instanceof Error
                                ? err.message
                                : 'Could not inspect repositories for this token.'
                            );
                          })
                          .finally(() => setInspectingDataToken(false));
                      }}
                      className="flex items-center gap-2 flex-wrap"
                    >
                      <input
                        type="password"
                        autoComplete="off"
                        value={dataTokenInput}
                        onChange={(e) => {
                          setDataTokenInput(e.target.value);
                          setDiscoveredDataRepos(null);
                          setDataTokenError(null);
                        }}
                        placeholder="Paste Fine-Grained PAT (github_pat_...)"
                        className="flex-1 min-w-[220px] h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12px] font-mono-tabular text-[var(--text-primary)] outline-none"
                      />
                      <button
                        type="submit"
                        disabled={inspectingDataToken || !dataTokenInput.trim()}
                        className="h-[32px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                      >
                        {inspectingDataToken && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{inspectingDataToken ? 'Checking…' : 'Find repos'}</span>
                      </button>
                    </form>

                    {/* Discovered repositories picker for this token */}
                    {discoveredDataRepos !== null && discoveredDataRepos.length > 0 && (() => {
                      const q = dataRepoSearch.trim().toLowerCase();
                      const visible = q
                        ? discoveredDataRepos.filter(
                            (r) =>
                              r.full_name.toLowerCase().includes(q) ||
                              r.description.toLowerCase().includes(q)
                          )
                        : discoveredDataRepos;
                      const chosenList = discoveredDataRepos
                        .filter((r) => selectedDataRepos[r.full_name])
                        .map((r) => r.full_name);
                      const allVisibleSelected =
                        visible.length > 0 && visible.every((r) => Boolean(selectedDataRepos[r.full_name]));

                      return (
                        <div className="rounded-[7px] border border-[var(--border-default)] bg-[var(--bg-canvas)] overflow-hidden">
                          <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              Token has access to {discoveredDataRepos.length}{' '}
                              {discoveredDataRepos.length === 1 ? 'repository' : 'repositories'} — select which to bind
                              {chosenList.length > 0 ? ` (${chosenList.length} selected)` : ''}:
                            </span>
                            <div className="flex items-center gap-1.5 text-[11px] shrink-0">
                              {!allVisibleSelected && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const all: Record<string, boolean> = {};
                                    for (const r of visible) all[r.full_name] = true;
                                    setSelectedDataRepos((prev) => ({ ...prev, ...all }));
                                  }}
                                  className="px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--accent-fg)] font-medium cursor-pointer"
                                >
                                  Select all
                                </button>
                              )}
                              {chosenList.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedDataRepos({})}
                                  className="px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer"
                                >
                                  Deselect all
                                </button>
                              )}
                            </div>
                          </div>

                          {discoveredDataRepos.length > 6 && (
                            <div className="px-3 py-1.5 border-b border-[var(--border-subtle)]">
                              <input
                                type="text"
                                value={dataRepoSearch}
                                onChange={(e) => setDataRepoSearch(e.target.value)}
                                placeholder="Filter repositories…"
                                className="w-full h-[26px] px-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[11.5px] text-[var(--text-primary)] outline-none"
                              />
                            </div>
                          )}

                          <div className="max-h-[180px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
                            {visible.map((r) => {
                              const checked = Boolean(selectedDataRepos[r.full_name]);
                              return (
                                <label
                                  key={r.full_name}
                                  className="px-3 py-2 flex items-center gap-2.5 hover:bg-[var(--bg-hover)] cursor-pointer select-none"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedDataRepos((prev) => ({
                                        ...prev,
                                        [r.full_name]: !prev[r.full_name],
                                      }))
                                    }
                                    className="w-3.5 h-3.5 accent-[var(--accent)] shrink-0 cursor-pointer"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-[12px] font-mono-tabular font-medium text-[var(--text-primary)] truncate">
                                        {r.full_name}
                                      </span>
                                      {r.private && (
                                        <span className="text-[10px] px-1 py-0.2 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                                          private
                                        </span>
                                      )}
                                    </div>
                                    {r.description && (
                                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                                        {r.description}
                                      </div>
                                    )}
                                  </div>
                                </label>
                              );
                            })}
                          </div>

                          <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {chosenList.length} selected
                            </span>
                            <button
                              type="button"
                              disabled={savingDataToken || chosenList.length === 0}
                              onClick={() => {
                                setSavingDataToken(true);
                                setDataTokenError(null);
                                void syncEngine
                                  .saveReportDataTokensBulk(chosenList, dataTokenInput)
                                  .then(() => {
                                    setDataTokenInput('');
                                    setDiscoveredDataRepos(null);
                                    setSelectedDataRepos({});
                                  })
                                  .catch((err) => {
                                    setDataTokenError(
                                      err instanceof Error
                                        ? err.message
                                        : 'Could not save data source token.'
                                    );
                                  })
                                  .finally(() => setSavingDataToken(false));
                              }}
                              className="h-[26px] px-3 rounded-[5px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11.5px] font-medium disabled:opacity-45 cursor-pointer"
                            >
                              {savingDataToken
                                ? 'Saving…'
                                : `Save for ${chosenList.length} ${chosenList.length === 1 ? 'repo' : 'repos'}`}
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Optional manual owner/repo fallback */}
                    {manualDataRepoMode && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!dataRepoInput.trim() || !dataTokenInput.trim()) return;
                          setSavingDataToken(true);
                          setDataTokenError(null);
                          void syncEngine
                            .saveReportDataToken(dataRepoInput, dataTokenInput)
                            .then(() => {
                              setDataRepoInput('');
                              setDataTokenInput('');
                              setDiscoveredDataRepos(null);
                              setManualDataRepoMode(false);
                            })
                            .catch((err) => {
                              setDataTokenError(
                                err instanceof Error ? err.message : 'Could not save data source token.'
                              );
                            })
                            .finally(() => setSavingDataToken(false));
                        }}
                        className="flex items-center gap-2 flex-wrap"
                      >
                        <input
                          type="text"
                          value={dataRepoInput}
                          onChange={(e) => setDataRepoInput(e.target.value)}
                          placeholder="owner/eval-results"
                          className="flex-1 min-w-[200px] h-[30px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12px] font-mono-tabular text-[var(--text-primary)] outline-none"
                        />
                        <button
                          type="submit"
                          disabled={savingDataToken || !dataRepoInput.trim() || !dataTokenInput.trim()}
                          className="h-[30px] px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] hover:bg-[var(--bg-active)] text-[12px] text-[var(--text-primary)] font-medium disabled:opacity-45 cursor-pointer"
                        >
                          Save manual repo
                        </button>
                      </form>
                    )}

                    <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
                      <span>
                        Sent only to <code>api.github.com</code> for selected repos. Wiped automatically on sign-out.
                      </span>
                      <button
                        type="button"
                        onClick={() => setManualDataRepoMode((v) => !v)}
                        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline cursor-pointer"
                      >
                        {manualDataRepoMode ? 'Hide manual entry' : 'Enter repo manually'}
                      </button>
                    </div>

                    {dataTokenError && (
                      <div className="text-[11.5px] text-[var(--danger)] break-words">{dataTokenError}</div>
                    )}
                  </div>
                </div>
                )}
              </>
            )}

            {/* SYNC & PERFORMANCE TAB */}
            {tab === 'sync' && (
              <>
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="space-y-1">
                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                      Sync & Performance
                    </h2>
                    <p className="text-[12.5px] text-[var(--text-muted)]">
                      Local IndexedDB cache, background outbox queue, and GitHub API rate limits.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onToggleOffline}
                      className={`flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] border text-[12px] font-medium cursor-pointer ${
                        settings.offlineMode
                          ? 'bg-[var(--warning-soft)] border-amber-500/40 text-[var(--warning-fg)]'
                          : 'bg-[var(--bg-surface)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {settings.offlineMode ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5" />}
                      <span>{settings.offlineMode ? 'Offline mode ON' : 'Simulate offline'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSyncing || settings.offlineMode}
                      onClick={() => onSyncAll(false)}
                      className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-45 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                      <span>Delta sync</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSyncing || settings.offlineMode}
                      onClick={() => onSyncAll(true)}
                      className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[12px] font-medium cursor-pointer"
                    >
                      <span>Full re-sync</span>
                    </button>
                  </div>
                </div>

                {/* Live Background Polling Toggle + Status */}
                <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 divide-y divide-[var(--border-subtle)]">
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-[13px] font-medium text-[var(--text-primary)]">
                        Live background polling
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)]">
                        Automatically check GitHub with 0-cost ETag probes so teammate and agent edits appear live without exhausting your quota.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={livePollingEnabled}
                      aria-label="Toggle live background polling"
                      onClick={() => void syncEngine.setLivePollingEnabled(!livePollingEnabled)}
                      className={`relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        livePollingEnabled ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-transform ${
                          livePollingEnabled ? 'translate-x-[18px]' : 'translate-x-[2px]'
                        }`}
                      />
                    </button>
                  </div>

                  {syncRuntime && (
                    <div className="px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[12px]">
                      <div className="flex items-center gap-2">
                        {syncRuntime.mode === 'offline' ? (
                          <span className="w-2 h-2 rounded-full bg-[var(--text-faint)]" />
                        ) : !livePollingEnabled ? (
                          <span className="w-2 h-2 rounded-full border border-[var(--text-muted)]" />
                        ) : isRatePaused ? (
                          <span className="w-2 h-2 rounded-full bg-amber-500" />
                        ) : (
                          <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        )}
                        <span className="font-medium text-[var(--text-primary)]">
                          {syncRuntime.mode === 'offline'
                            ? 'Offline — queuing edits locally'
                            : !livePollingEnabled
                              ? 'Live polling is off (manual refresh only)'
                              : isRatePaused
                                ? `Rate-limit cooldown (~${pausedMin}m)`
                                : `Adaptive polling: ${syncRuntime.mode}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-[var(--text-muted)]">
                        <span>{syncRuntime.isLeader ? 'Leader tab' : 'Follower tab (shared sync)'}</span>
                        {syncRuntime.lastCheckedAt > 0 && (
                          <span>
                            Last check: {formatRelativeDate(new Date(syncRuntime.lastCheckedAt).toISOString())}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Metrics */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <MetricCard
                    label="Cached Issues"
                    value={`${cachedCounts.issues}`}
                    detail={`${liveCommentsCount} comments · ${cachedCounts.labels} labels${cachedCounts.projects ? ` · ${cachedCounts.projects} projects` : ''}`}
                  />
                  <MetricCard
                    label="Pending Edits"
                    value={`${mutations.length}`}
                    detail={mutations.length === 0 ? 'Everything synced' : 'Queued for GitHub'}
                    accent={mutations.length > 0 ? 'amber' : 'green'}
                  />
                  <MetricCard label="304 ETag Hits" value={`${total304Hits}`} detail="0 API quota used" />
                  <MetricCard
                    label="REST Quota"
                    value={
                      coreRemaining !== null
                        ? `${coreRemaining.toLocaleString()} left`
                        : '—'
                    }
                    detail={
                      coreBudget?.pausedUntil && coreBudget.pausedUntil > Date.now()
                        ? `of ${coreLimit.toLocaleString()} · Cooldown active`
                        : coreResetMinutes
                          ? `of ${coreLimit.toLocaleString()} · Resets in ~${coreResetMinutes}m`
                          : 'Sign in for 5,000/hr'
                    }
                    accent={
                      coreBudget?.pausedUntil && coreBudget.pausedUntil > Date.now()
                        ? 'amber'
                        : undefined
                    }
                  />
                  <MetricCard
                    label="GraphQL Quota"
                    value={
                      graphqlBudget
                        ? `${graphqlBudget.remaining.toLocaleString()} left`
                        : '—'
                    }
                    detail={
                      graphqlBudget?.pausedUntil && graphqlBudget.pausedUntil > Date.now()
                        ? `of ${graphqlBudget.limit.toLocaleString()} · Cooldown active`
                        : graphqlBudget && graphqlResetMinutes
                          ? `of ${graphqlBudget.limit.toLocaleString()} · Resets in ~${graphqlResetMinutes}m`
                          : 'Projects & heartbeats'
                    }
                    accent={
                      graphqlBudget?.pausedUntil && graphqlBudget.pausedUntil > Date.now()
                        ? 'amber'
                        : undefined
                    }
                  />
                </div>

                {/* Smart Windowed Cache & Storage */}
                <section className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Database className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
                        <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          Smart Windowed Cache
                        </h3>
                      </div>
                      <p className="text-[12px] text-[var(--text-muted)]">
                        Always keeps 100% of open issues &amp; PRs synced while bounding closed history to a fast local window. Older items can always be loaded on demand.
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {([30, 90, 180] as const).map((days) => {
                        const active = (settings.cacheWindowDays ?? 90) === days;
                        return (
                          <button
                            key={days}
                            type="button"
                            onClick={() => void updateSettings({ cacheWindowDays: days })}
                            className={`h-[26px] px-2.5 rounded-full text-[12px] font-medium cursor-pointer border ${
                              active
                                ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                                : 'bg-transparent border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {days}d
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3 flex-wrap text-[12px]">
                    <span className="text-[var(--text-muted)]">
                      {storageUsageMb ? `Local IndexedDB usage: ~${storageUsageMb} MB` : 'LRU detail cache active (150 issues · 75 PRs)'}
                      {compactReport ? ` · ${compactReport}` : ''}
                    </span>
                    <button
                      type="button"
                      disabled={compacting}
                      onClick={async () => {
                        setCompacting(true);
                        setCompactReport(null);
                        try {
                          const r = await syncEngine.compactCache(true);
                          const totalPruned =
                            r.prunedIssueDetails +
                            r.prunedPullDetails +
                            r.prunedClosedIssues +
                            r.prunedClosedPulls +
                            r.prunedHttpCache;
                          setCompactReport(
                            totalPruned > 0
                              ? `Compacted ${totalPruned} stale cache entries`
                              : 'Cache is already compact'
                          );
                        } finally {
                          setCompacting(false);
                        }
                      }}
                      className="h-[26px] px-3 rounded-[6px] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                    >
                      {compacting ? 'Compacting…' : 'Compact cache'}
                    </button>
                  </div>
                </section>

                {/* Outbox Queue */}
                <section className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
                  <div className="px-4 h-[38px] border-b border-[var(--border-subtle)] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Zap className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
                      <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Background Outbox Queue ({mutations.length})
                      </h3>
                    </div>
                    {mutations.length > 0 && !settings.offlineMode && (
                      <button
                        type="button"
                        onClick={() => void syncEngine.flushMutations()}
                        className="text-[12px] text-[var(--accent-fg)] hover:underline cursor-pointer"
                      >
                        Flush now
                      </button>
                    )}
                  </div>

                  {mutations.length === 0 ? (
                    <div className="px-4 py-7 text-center text-[12.5px] text-[var(--text-muted)] flex flex-col items-center gap-1.5">
                      <CheckCircle2 className="w-5 h-5 text-[var(--success)]" />
                      <span>All local edits are synchronized with GitHub.</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {mutations.map((m) => (
                        <div key={m.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 text-[12.5px]">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium uppercase ${
                                  m.status === 'error'
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : m.status === 'syncing'
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-fg)]'
                                      : 'bg-[var(--warning-soft)] text-[var(--warning-fg)]'
                                }`}
                              >
                                {m.status}
                              </span>
                              <span className="text-[var(--text-primary)] font-medium truncate">
                                {m.description}
                              </span>
                            </div>
                            {m.lastError && (
                              <div className="flex items-start gap-1 text-[11.5px] text-[var(--danger)]">
                                <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
                                <span className="break-words">{m.lastError}</span>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {m.helpUrl && (
                              <a
                                href={m.helpUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="h-[25px] px-2 flex items-center gap-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                <span>Permissions</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => void syncEngine.retryMutation(m.id)}
                              className="h-[25px] px-2 flex items-center gap-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <RotateCw className="w-3 h-3" />
                              <span>Retry</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void syncEngine.discardMutation(m.id)}
                              title="Discard mutation"
                              className="w-[25px] h-[25px] flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Per-Repo Cache Details */}
                <section className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
                  <div className="px-4 h-[38px] border-b border-[var(--border-subtle)] flex items-center">
                    <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      Repository Sync State
                    </h3>
                  </div>
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {repos.map((r) => (
                      <div key={r.fullName} className="px-4 py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">{r.fullName}</div>
                          <div className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-3 flex-wrap">
                            <span>Last sync: {r.lastSyncedAt ? formatRelativeDate(r.lastSyncedAt) : 'never'}</span>
                            <span>304 hits: {r.cacheHits304 ?? 0}</span>
                            {r.etagIssues && (
                              <span className="font-mono-tabular text-[11px] text-[var(--text-faint)] truncate max-w-[180px]">
                                ETag: {r.etagIssues}
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void syncEngine.syncRepo(r.fullName, { full: false })}
                          className="h-[26px] px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          Sync now
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}
        </div>
      </div>
    </div>
  );
};

const MetricCard: React.FC<{
  label: string;
  value: string;
  detail: string;
  accent?: 'green' | 'amber';
}> = ({ label, value, detail, accent }) => (
  <div className="p-3.5 rounded-[8px] bg-[var(--bg-surface)]/75 border border-[var(--border-subtle)] space-y-1">
    <div className="text-[11.5px] text-[var(--text-muted)]">{label}</div>
    <div
      className={`text-[19px] font-semibold tracking-[-0.02em] tabular-nums ${
        accent === 'amber'
          ? 'text-[var(--warning-fg)]'
          : accent === 'green'
            ? 'text-[var(--success)]'
            : 'text-[var(--text-primary)]'
      }`}
    >
      {value}
    </div>
    <div className="text-[11.5px] text-[var(--text-muted)] truncate">{detail}</div>
  </div>
);
