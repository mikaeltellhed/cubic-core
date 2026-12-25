import React, { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  FolderGit2,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { updateSettings } from '../db/database';
import { githubApi } from '../services/githubApi';
import { DEFAULT_GITHUB_APP_SLUG } from '../services/githubDeviceAuth';
import { syncEngine } from '../services/syncEngine';
import type { AppSettings } from '../types/github';
import { GitHubDeviceLoginCard } from './GitHubDeviceLoginCard';
import { CubicLogo } from './Icons';

interface WelcomeScreenProps {
  settings: AppSettings;
  onSetTheme: (theme: 'dark' | 'light' | 'system') => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ settings, onSetTheme }) => {
  const [repoInput, setRepoInput] = useState('');
  const [patInput, setPatInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userRepos, setUserRepos] = useState<
    { full_name: string; description: string; private: boolean; open_issues_count: number }[]
  >([]);

  const fetchRepos = async (token = settings.githubToken) => {
    if (!token) {
      setUserRepos([]);
      return;
    }
    setLoadingRepos(true);
    setError(null);
    try {
      const list = await githubApi.listUserRepos(token);
      setUserRepos(list.slice(0, 30));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load repositories');
    } finally {
      setLoadingRepos(false);
    }
  };

  useEffect(() => {
    if (settings.githubToken) {
      void fetchRepos(settings.githubToken);
    }
  }, [settings.githubToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleConnectRepo = async (fullName: string) => {
    setError(null);
    setBusy(true);
    try {
      await syncEngine.connectRepository(fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load repository');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePat = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = patInput.trim();
    if (!cleaned) return;
    setError(null);
    setBusy(true);
    try {
      const viewer = await githubApi.getViewer(cleaned);
      await updateSettings({ githubToken: cleaned, viewer });
      const list = await githubApi.listUserRepos(cleaned);
      setUserRepos(list.slice(0, 30));
      setPatInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid GitHub token');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-screen bg-[var(--bg-shell)] text-[var(--text-primary)] flex flex-col">
      {/* Top-right Theme Switcher */}
      <div className="flex items-center justify-end p-4">
        <div
          role="group"
          aria-label="Theme"
          className="flex items-center p-0.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
        >
          {(
            [
              ['light', Sun, 'Light mode'],
              ['dark', Moon, 'Dark mode'],
              ['system', Monitor, 'System theme'],
            ] as const
          ).map(([mode, Icon, label]) => {
            const active = settings.theme === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onSetTheme(mode)}
                title={label}
                aria-label={label}
                aria-pressed={active}
                className={`w-7 h-6 flex items-center justify-center rounded-[5px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>
      </div>

      {/* Centered Onboarding Card */}
      <main className="flex-1 flex items-center justify-center px-4 pb-16">
        <div className="w-full max-w-[460px] space-y-6">
          {/* Brand Header */}
          <div className="flex flex-col items-center text-center space-y-3">
            <CubicLogo size={46} />
            <div className="space-y-1">
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                Welcome to Cubic
              </h1>
              <p className="text-[13.5px] text-[var(--text-muted)]">
                A fast, local-first frontend for GitHub Issues.
              </p>
            </div>
          </div>

          {/* Primary Card */}
          <div className="rounded-[12px] bg-[var(--bg-canvas)] border border-[var(--border-default)] shadow-[var(--shadow-popover)] p-5 space-y-4">
            {/* GitHub Device Flow Sign-in */}
            <GitHubDeviceLoginCard
              settings={settings}
              onSignedIn={(_viewer, fetchedRepos) => {
                setUserRepos(fetchedRepos);
              }}
            />

            {/* Signed-in Repo Picker */}
            {settings.githubToken && (
              <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
                <div className="px-3.5 h-[36px] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                    Choose a repository to open
                  </span>
                  <button
                    type="button"
                    disabled={loadingRepos}
                    onClick={() => void fetchRepos()}
                    className="h-[22px] px-2 rounded-[5px] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingRepos ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {loadingRepos && userRepos.length === 0 ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading your repositories…</span>
                  </div>
                ) : userRepos.length === 0 ? (
                  <div className="p-3.5 space-y-2.5 text-[12px] text-[var(--text-muted)]">
                    <p>
                      No repositories granted yet. Select which repositories Cubic can access on GitHub, then click{' '}
                      <strong>Refresh</strong>.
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
                  <div className="max-h-[210px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
                    {userRepos.map((r) => (
                      <button
                        key={r.full_name}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleConnectRepo(r.full_name)}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                            <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
                            <span className="truncate">{r.full_name}</span>
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] truncate pl-5">
                            {r.open_issues_count} open issues{r.description ? ` · ${r.description}` : ''}
                          </div>
                        </div>
                        <span className="text-[11.5px] font-medium text-[var(--accent-fg)] shrink-0 inline-flex items-center gap-1">
                          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                          Open
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Divider */}
            <div className="flex items-center gap-3 text-[11.5px] text-[var(--text-faint)]">
              <span className="flex-1 h-[1px] bg-[var(--border-subtle)]" />
              <span>or open any public repository</span>
              <span className="flex-1 h-[1px] bg-[var(--border-subtle)]" />
            </div>

            {/* Public Repo Quick Connect */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (repoInput.trim()) void handleConnectRepo(repoInput);
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="owner/repo (e.g. mikaeltellhed/cubic-core)"
                className="flex-1 h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none"
              />
              <button
                type="submit"
                disabled={busy || !repoInput.trim()}
                className="h-[32px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-elevated)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Open</span>
              </button>
            </form>

            {/* Optional PAT Collapse */}
            {!settings.githubToken && (
              <details className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45">
                <summary className="px-3 py-2 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer select-none flex items-center gap-1.5">
                  <KeyRound className="w-3 h-3" />
                  <span>Use a Personal Access Token instead</span>
                </summary>
                <form onSubmit={(e) => void handleSavePat(e)} className="px-3 pb-3 pt-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={patInput}
                      onChange={(e) => setPatInput(e.target.value)}
                      placeholder="ghp_... or github_pat_..."
                      className="flex-1 h-[30px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] font-mono-tabular text-[12px] text-[var(--text-primary)] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || !patInput.trim()}
                      className="h-[30px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-45"
                    >
                      Continue
                    </button>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] flex items-start gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)] shrink-0 mt-0.5" />
                    <span>Stored only in your browser and sent directly to GitHub.</span>
                  </p>
                </form>
              </details>
            )}

            {error && (
              <div className="p-2.5 rounded-[6px] bg-[var(--danger-soft)] text-[var(--danger)] text-[12px]">
                {error}
              </div>
            )}
          </div>

          <p className="text-center text-[11.5px] text-[var(--text-faint)]">
            Open-source MIT · Your data stays in your browser and syncs directly with GitHub.
          </p>
        </div>
      </main>
    </div>
  );
};
