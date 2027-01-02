import React, { useEffect, useState } from 'react';
import { Check, FolderGit2, KeyRound, Loader2, Plus, ShieldCheck, X } from 'lucide-react';
import { updateSettings } from '../db/database';
import {
  clearOAuthSessionOnly,
  getEffectiveToken,
  prepareForAccountSwitch,
  signOutAll,
  useAuthSession,
} from '../services/authSession';
import { githubApi } from '../services/githubApi';
import { syncEngine } from '../services/syncEngine';
import type { AppSettings, RepoRecord } from '../types/github';
import { GitHubDeviceLoginCard } from './GitHubDeviceLoginCard';
import { UserAvatar } from './Icons';
import { ModalDialog } from './ModalDialog';

interface ConnectGitHubModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  repos: RepoRecord[];
}

export const ConnectGitHubModal: React.FC<ConnectGitHubModalProps> = ({
  open,
  onClose,
  settings,
  repos,
}) => {
  const auth = useAuthSession();
  const patAllowed = auth.patPolicyStatus === 'allowed';
  const effectiveToken = getEffectiveToken(settings.githubToken);
  // Never pre-populate credential inputs from persisted state
  const [tokenInput, setTokenInput] = useState('');
  const [repoInput, setRepoInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [userRepos, setUserRepos] = useState<
    { full_name: string; description: string; private: boolean; open_issues_count: number }[]
  >([]);

  useEffect(() => {
    if (!open || !effectiveToken) {
      setTokenInput('');
    }
  }, [open, effectiveToken]);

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
      const fetchedRepos = await githubApi.listUserRepos(cleaned);
      setUserRepos(fetchedRepos.slice(0, 20));
      setStatusMsg(`Connected as @${viewer.login} — select repositories below to cache locally.`);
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
      setStatusMsg(`Added ${added.fullName} — syncing all issues, labels, and milestones into IndexedDB.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load repository');
    } finally {
      setBusy(false);
    }
  };

  const connectedSet = new Set(repos.map((r) => r.fullName.toLowerCase()));

  return (
    <ModalDialog open={open} onClose={onClose} ariaLabel="Connect GitHub" maxWidthClass="w-[min(92vw,600px)]">
      <div className="flex flex-col max-h-[82vh]">
        <div className="px-4 h-[46px] border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <FolderGit2 className="w-4 h-4 text-[var(--accent-fg)]" />
            <h1 className="text-[14px] font-semibold text-[var(--text-primary)]">
              GitHub Connection & Repositories
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          <GitHubDeviceLoginCard
            settings={settings}
            onSignedIn={(viewer, fetchedRepos) => {
              setUserRepos(fetchedRepos);
              setStatusMsg(`Signed in as @${viewer.login} — select repositories below to connect.`);
            }}
          />

          {/* Optional PAT Section */}
          {patAllowed && (
            <details className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45">
              <summary className="px-3.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer select-none flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>Or use a Personal Access Token (PAT)</span>
              </summary>
              <form onSubmit={(e) => void handleSaveToken(e)} className="px-3.5 pb-3.5 pt-1 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="gh-pat" className="text-[11.5px] text-[var(--text-muted)]">
                    Fine-grained or classic PAT
                  </label>
                  {effectiveToken && settings.viewer && (
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--success)]">
                      <UserAvatar user={settings.viewer} size={15} />
                      @{settings.viewer.login}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    id="gh-pat"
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
                    Stored exclusively in your browser and sent directly to <code>api.github.com</code>.
                    Fine-grained scopes: <strong>Issues (Read &amp; write)</strong> + <strong>Metadata (Read)</strong>.
                  </span>
                </p>
              </form>
            </details>
          )}

          {/* Add Any Public/Private Repo */}
          <div className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
            <label htmlFor="gh-repo-add" className="text-[12.5px] font-medium text-[var(--text-primary)] block">
              Connect any GitHub repository
            </label>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (repoInput.trim()) void handleAddRepo(repoInput);
              }}
              className="flex items-center gap-2"
            >
              <input
                id="gh-repo-add"
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="owner/repo (e.g. vitejs/vite or facebook/react)"
                className="flex-1 h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              <button
                type="submit"
                disabled={busy || !repoInput.trim()}
                className="h-[32px] px-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-active)] text-[12px] text-[var(--text-primary)] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add repo</span>
              </button>
            </form>

            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <span className="text-[11px] text-[var(--text-muted)]">Quick load public repo:</span>
              {['vitejs/vite', 'pmndrs/zustand', 'dexie/Dexie.js'].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  disabled={busy || connectedSet.has(sample.toLowerCase())}
                  onClick={() => void handleAddRepo(sample)}
                  className="h-[22px] px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[11px] font-mono-tabular text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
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

          {/* User's GitHub Repos Picker (when PAT verified) */}
          {userRepos.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
              <div className="text-[12px] font-medium text-[var(--text-muted)]">Your GitHub repositories</div>
              <div className="max-h-[180px] overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[7px] border border-[var(--border-subtle)]">
                {userRepos.map((r) => {
                  const isAdded = connectedSet.has(r.full_name.toLowerCase());
                  return (
                    <div key={r.full_name} className="px-3 py-2 flex items-center justify-between gap-2">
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
                        className="h-[24px] px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-primary)] disabled:opacity-50 flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        {isAdded ? (
                          <>
                            <Check className="w-3 h-3 text-[var(--success)]" />
                            <span>Cached</span>
                          </>
                        ) : (
                          <span>Connect</span>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
          <button
            type="button"
            onClick={onClose}
            className="hover:text-[var(--text-primary)] cursor-pointer"
          >
            Done
          </button>
          <span>{repos.length} repositories connected</span>
        </div>
      </div>
    </ModalDialog>
  );
};
