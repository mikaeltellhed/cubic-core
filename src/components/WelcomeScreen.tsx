import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FolderGit2,
  Github,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { updateSettings } from '../db/database';
import {
  clearAuthError,
  clearOAuthSessionOnly,
  getEffectiveToken,
  hasLocalSession,
  prepareForAccountSwitch,
  signOutAll,
  startOAuthLogin,
  useAuthSession,
  waitForAuthConfig,
} from '../services/authSession';
import { githubApi } from '../services/githubApi';
import {
  DEFAULT_GITHUB_APP_SLUG,
  DEFAULT_GITHUB_CLIENT_ID,
  pollForDeviceToken,
  requestDeviceCode,
  type DeviceCodeResponse,
} from '../services/githubDeviceAuth';
import { syncEngine } from '../services/syncEngine';
import type { AppSettings } from '../types/github';
import { CubicLogo, UserAvatar } from './Icons';

interface WelcomeScreenProps {
  settings: AppSettings;
  onSetTheme: (theme: 'dark' | 'light' | 'system') => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ settings, onSetTheme }) => {
  const auth = useAuthSession();
  const patAllowed = auth.patPolicyStatus === 'allowed';
  const effectiveToken = getEffectiveToken(settings.githubToken);
  const hasStoredSession = hasLocalSession(settings);

  const [device, setDevice] = useState<DeviceCodeResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [startingAuth, setStartingAuth] = useState(false);

  const [altMode, setAltMode] = useState<'none' | 'public' | 'pat'>('none');
  const [repoInput, setRepoInput] = useState('');
  const [patInput, setPatInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userRepos, setUserRepos] = useState<
    { full_name: string; description: string; private: boolean; open_issues_count: number }[]
  >([]);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const fetchRepos = async (token = effectiveToken) => {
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
    if (effectiveToken) {
      void fetchRepos(effectiveToken);
    }
  }, [effectiveToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleContinueWithGitHub = async () => {
    clearAuthError();
    if (auth.oauthEnabled) {
      setStartingAuth(true);
      startOAuthLogin();
      return;
    }
    if (auth.configStatus !== 'ready') {
      setStartingAuth(true);
      const cfg = await waitForAuthConfig({ force: true });
      if (cfg.oauthEnabled) {
        startOAuthLogin();
        return;
      }
      setStartingAuth(false);
      if (cfg.configStatus !== 'ready') {
        setError('Could not reach the authentication server. Please try again.');
        return;
      }
      if (cfg.patPolicyStatus !== 'allowed') {
        setError(
          'GitHub OAuth is not configured on this host, and Personal Access Tokens are disabled.'
        );
        return;
      }
    }
    if (auth.patDisabled) {
      setError(
        'GitHub OAuth is not configured on this host, and Personal Access Tokens are disabled.'
      );
      return;
    }
    await handleStartDeviceLogin();
  };

  const handleStartDeviceLogin = async () => {
    const clientId = (settings.githubClientId || DEFAULT_GITHUB_CLIENT_ID).trim();
    if (!clientId) {
      setError('GitHub App Client ID is not configured.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setStartingAuth(true);
    try {
      const codeRes = await requestDeviceCode(clientId);
      setDevice(codeRes);
      setStartingAuth(false);
      void navigator.clipboard?.writeText(codeRes.user_code).catch(() => {});

      const tokenRes = await pollForDeviceToken(
        clientId,
        codeRes.device_code,
        codeRes.interval,
        codeRes.expires_in,
        controller.signal
      );

      const viewer = await githubApi.getViewer(tokenRes.access_token);
      await prepareForAccountSwitch(viewer.id);
      await clearOAuthSessionOnly();
      await updateSettings({ githubToken: tokenRes.access_token, viewer });
      syncEngine.notifyAuthChanged();
      const list = await githubApi.listUserRepos(tokenRes.access_token);
      setDevice(null);
      setUserRepos(list.slice(0, 30));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setDevice(null);
      setError(err instanceof Error ? err.message : 'GitHub sign-in failed');
    } finally {
      setStartingAuth(false);
    }
  };

  const handleCancelDevice = () => {
    abortRef.current?.abort();
    setDevice(null);
    setStartingAuth(false);
  };

  const handleConnectRepo = async (fullName: string) => {
    setError(null);
    setBusy(true);
    try {
      await syncEngine.connectRepository(fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open repository');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patAllowed) {
      setError(
        auth.patDisabled
          ? 'Personal Access Tokens are disabled on this instance. Please sign in with GitHub.'
          : 'Could not verify whether Personal Access Tokens are enabled on this host. Please try again.'
      );
      return;
    }
    const cleaned = patInput.trim();
    if (!cleaned) return;
    setError(null);
    setBusy(true);
    try {
      const viewer = await githubApi.getViewer(cleaned);
      await prepareForAccountSwitch(viewer.id);
      await clearOAuthSessionOnly();
      await updateSettings({ githubToken: cleaned, viewer });
      syncEngine.notifyAuthChanged();
      const list = await githubApi.listUserRepos(cleaned);
      setUserRepos(list.slice(0, 30));
      setPatInput('');
      setAltMode('none');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid GitHub token');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      {/* Subtle Top-Right Theme Toggle */}
      <div className="flex items-center justify-end p-5">
        <div
          role="group"
          aria-label="Theme"
          className="flex items-center p-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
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
                className={`w-7 h-6 flex items-center justify-center rounded-full transition-colors cursor-pointer ${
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

      {/* Ultra-Clean Centered Auth Canvas */}
      <main className="flex-1 flex items-center justify-center px-6 pb-20">
        <div className="w-full max-w-[360px] flex flex-col items-center text-center">
          <CubicLogo size={48} />

          <h1 className="mt-6 text-[21px] font-medium tracking-[-0.02em] text-[var(--text-primary)]">
            {effectiveToken ? 'Select a repository' : 'Log in to Cubic'}
          </h1>

          {/* NOT SIGNED IN: Ultra-clean single pill CTA */}
          {!effectiveToken && !device && (
            <div className="mt-7 w-full flex flex-col items-center space-y-4">
              <button
                type="button"
                disabled={startingAuth || auth.hydrating}
                onClick={() => void handleContinueWithGitHub()}
                className="w-full max-w-[296px] h-[44px] rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-55 text-white text-[14px] font-medium inline-flex items-center justify-center gap-2.5 shadow-sm transition-colors cursor-pointer"
              >
                {startingAuth || auth.hydrating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Github className="w-4 h-4" />
                )}
                <span>{auth.hydrating ? 'Signing in…' : 'Continue with GitHub'}</span>
              </button>

              {altMode === 'none' && (
                <div className="pt-1 flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setAltMode('public');
                    }}
                    className="hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    Open public repo
                  </button>
                  {patAllowed && (
                    <>
                      <span className="text-[var(--text-faint)]">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setAltMode('pat');
                        }}
                        className="hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        Use token
                      </button>
                    </>
                  )}
                  {hasStoredSession && (
                    <>
                      <span className="text-[var(--text-faint)]">·</span>
                      <button
                        type="button"
                        onClick={() => void signOutAll()}
                        className="hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        Log out
                      </button>
                    </>
                  )}
                </div>
              )}

              {altMode === 'public' && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (repoInput.trim()) void handleConnectRepo(repoInput);
                  }}
                  className="w-full max-w-[296px] pt-2 space-y-2"
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="owner/repo"
                      className="flex-1 h-[36px] px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--border-strong)]"
                    />
                    <button
                      type="submit"
                      disabled={busy || !repoInput.trim()}
                      className="h-[36px] px-4 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer disabled:opacity-45"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Open'}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAltMode('none')}
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              )}

              {altMode === 'pat' && patAllowed && (
                <form onSubmit={(e) => void handleSavePat(e)} className="w-full max-w-[296px] pt-2 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="password"
                      autoFocus
                      value={patInput}
                      onChange={(e) => setPatInput(e.target.value)}
                      placeholder="ghp_... or github_pat_..."
                      className="flex-1 h-[36px] px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--border-strong)]"
                    />
                    <button
                      type="submit"
                      disabled={busy || !patInput.trim()}
                      className="h-[36px] px-4 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer disabled:opacity-45"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Go'}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAltMode('none')}
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </div>
          )}

          {/* DEVICE CODE STEP (Clean inline pill display) */}
          {device && !effectiveToken && (
            <div className="mt-7 w-full max-w-[310px] space-y-4">
              <p className="text-[13px] text-[var(--text-muted)]">
                Enter this code on GitHub to finish signing in
              </p>

              <div className="flex items-center justify-center gap-2">
                <code className="px-4 py-2 rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-default)] font-mono-tabular text-[20px] font-semibold tracking-[0.14em] text-[var(--text-primary)] select-all">
                  {device.user_code}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(device.user_code);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1600);
                  }}
                  title="Copy code"
                  className="w-[40px] h-[40px] flex items-center justify-center rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4 text-[var(--success)]" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              <a
                href={device.verification_uri}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-[42px] rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
              >
                <span>Open GitHub</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>

              <div className="flex items-center justify-center gap-3 text-[12px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Waiting for approval…
                </span>
                <span>·</span>
                <button
                  type="button"
                  onClick={handleCancelDevice}
                  className="hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* SIGNED IN: Clean Repo Selector */}
          {effectiveToken && (
            <div className="mt-5 w-full space-y-4">
              {settings.viewer && (
                <div className="inline-flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                  <UserAvatar user={settings.viewer} size={18} />
                  <span>Signed in as @{settings.viewer.login}</span>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => void signOutAll()}
                    className="hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Log out
                  </button>
                </div>
              )}

              <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-elevated)] overflow-hidden text-left">
                <div className="px-3.5 h-[36px] border-b border-[var(--border-subtle)] flex items-center justify-between">
                  <span className="text-[12px] font-medium text-[var(--text-muted)]">Your repositories</span>
                  <button
                    type="button"
                    disabled={loadingRepos}
                    onClick={() => void fetchRepos()}
                    className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingRepos ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {loadingRepos && userRepos.length === 0 ? (
                  <div className="py-8 flex items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading repositories…</span>
                  </div>
                ) : userRepos.length === 0 ? (
                  <div className="p-4 text-center space-y-3 text-[12.5px] text-[var(--text-muted)]">
                    <p>Choose which repositories Cubic can access on GitHub, then click Refresh.</p>
                    <a
                      href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-[34px] px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5"
                    >
                      <span>Grant repository access</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                ) : (
                  <div className="max-h-[240px] overflow-y-auto p-1.5 space-y-0.5">
                    {userRepos.map((r) => (
                      <button
                        key={r.full_name}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleConnectRepo(r.full_name)}
                        className="w-full px-2.5 py-2 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                            {r.full_name}
                          </span>
                        </span>
                        <span className="text-[11.5px] text-[var(--text-muted)] shrink-0 tabular-nums">
                          {r.open_issues_count} open
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {(error || auth.authError) && (
            <div className="mt-4 w-full max-w-[296px] p-2.5 rounded-[8px] bg-[var(--danger-soft)] text-[var(--danger)] text-[12px]">
              {error ?? auth.authError}
            </div>
          )}
        </div>
      </main>

      {/* Subtle Open Source Footer */}
      <footer className="pb-5 flex items-center justify-center gap-5">
        <a
          href="https://docs.cubicissues.dev"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span>Documentation</span>
        </a>
        <a
          href="https://github.com/mikaeltellhed/cubic-issues"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
        >
          <Github className="w-3.5 h-3.5" />
          <span>Open source on GitHub</span>
        </a>
      </footer>
    </div>
  );
};
