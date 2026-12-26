import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  FolderGit2,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { ensureFreshToken, getEffectiveToken, useAuthSession } from '../services/authSession';
import { githubApi } from '../services/githubApi';
import { DEFAULT_GITHUB_APP_SLUG } from '../services/githubDeviceAuth';
import { syncEngine } from '../services/syncEngine';
import type { AppSettings, RepoRecord } from '../types/github';
import { AnchoredPopover } from './AnchoredPopover';

interface RemoteRepo {
  full_name: string;
  description: string;
  private: boolean;
  open_issues_count: number;
  updated_at: string;
}

interface AddRepoPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  settings: AppSettings;
  connectedRepos: RepoRecord[];
  activeOrg: string | 'all';
  onSelectConnectedRepo: (fullName: string) => void;
  onOpenFullConnectModal: () => void;
}

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Lightweight in-memory cache per viewer so reopening the popout is 0ms
let cachedViewerId: number | null = null;
let cachedRepos: RemoteRepo[] = [];

export const AddRepoPopover: React.FC<AddRepoPopoverProps> = ({
  open,
  onClose,
  anchorRef,
  settings,
  connectedRepos,
  activeOrg,
  onSelectConnectedRepo,
  onOpenFullConnectModal,
}) => {
  useAuthSession();
  const effectiveToken = getEffectiveToken(settings.githubToken);
  const [query, setQuery] = useState('');
  const [remoteRepos, setRemoteRepos] = useState<RemoteRepo[]>(() =>
    cachedViewerId && cachedViewerId === (settings.viewer?.id ?? null) ? cachedRepos : []
  );
  const [loading, setLoading] = useState(false);
  const [connectingName, setConnectingName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadRepos = async (force = false) => {
    const viewerId = settings.viewer?.id ?? null;
    if (!effectiveToken) {
      setRemoteRepos([]);
      return;
    }
    if (!force && cachedViewerId === viewerId && cachedRepos.length > 0) {
      setRemoteRepos(cachedRepos);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const token = await ensureFreshToken(settings.githubToken);
      if (!token) {
        setRemoteRepos([]);
        return;
      }
      const fetched = await githubApi.listUserRepos(token, 3);
      cachedViewerId = viewerId;
      cachedRepos = fetched;
      setRemoteRepos(fetched);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load repositories');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setError(null);
    setHighlightIdx(0);
    setTimeout(() => searchRef.current?.focus(), 15);
    void loadRepos(false);
  }, [open, effectiveToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear in-memory repo cache if user signs out
  useEffect(() => {
    if (!effectiveToken) {
      cachedViewerId = null;
      cachedRepos = [];
      setRemoteRepos([]);
    }
  }, [effectiveToken]);

  const connectedSet = useMemo(
    () => new Set(connectedRepos.map((r) => r.fullName.toLowerCase())),
    [connectedRepos]
  );

  const cleanedQuery = query
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/$/, '');

  const filteredRepos = useMemo(() => {
    const q = cleanedQuery.toLowerCase();
    const list = q
      ? remoteRepos.filter(
          (r) =>
            r.full_name.toLowerCase().includes(q) ||
            r.description.toLowerCase().includes(q)
        )
      : remoteRepos;

    // Bubble activeOrg repositories to the top when an org is selected
    if (activeOrg !== 'all') {
      const orgPrefix = `${activeOrg.toLowerCase()}/`;
      return [...list].sort((a, b) => {
        const aInOrg = a.full_name.toLowerCase().startsWith(orgPrefix) ? 0 : 1;
        const bInOrg = b.full_name.toLowerCase().startsWith(orgPrefix) ? 0 : 1;
        if (aInOrg !== bInOrg) return aInOrg - bInOrg;
        return 0;
      });
    }
    return list;
  }, [remoteRepos, cleanedQuery, activeOrg]);

  const showDirectConnect =
    OWNER_REPO_RE.test(cleanedQuery) &&
    !filteredRepos.some((r) => r.full_name.toLowerCase() === cleanedQuery.toLowerCase());

  const totalActionRows = (showDirectConnect ? 1 : 0) + filteredRepos.length;

  useEffect(() => {
    setHighlightIdx(0);
  }, [cleanedQuery]);

  const handleConnect = async (fullName: string) => {
    if (connectedSet.has(fullName.toLowerCase())) {
      onSelectConnectedRepo(fullName);
      onClose();
      return;
    }
    setConnectingName(fullName);
    setError(null);
    try {
      const added = await syncEngine.connectRepository(fullName);
      onSelectConnectedRepo(added.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not connect ${fullName}`);
    } finally {
      setConnectingName(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(Math.max(0, totalActionRows - 1), i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (showDirectConnect && highlightIdx === 0) {
        void handleConnect(cleanedQuery);
        return;
      }
      const repoIdx = showDirectConnect ? highlightIdx - 1 : highlightIdx;
      const target = filteredRepos[repoIdx];
      if (target) {
        void handleConnect(target.full_name);
      }
    }
  };

  const activeOrgLower = activeOrg !== 'all' ? `${activeOrg.toLowerCase()}/` : null;
  let renderedOtherHeader = false;

  return (
    <AnchoredPopover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      width={324}
      placement="right-start"
    >
      <div className="flex flex-col" onKeyDown={handleKeyDown}>
        {/* Search Header */}
        <div className="flex items-center gap-2 px-3 h-[40px] border-b border-[var(--border-subtle)]">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search repos or enter owner/repo…"
            aria-label="Search GitHub repositories"
            className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--text-muted)] shrink-0" />}
        </div>

        {/* Error banner */}
        {error && (
          <div className="px-3 py-2 text-[11.5px] bg-[var(--danger-soft)] text-[var(--danger)] border-b border-[var(--border-subtle)]">
            {error}
          </div>
        )}

        {/* Scrollable Repo List */}
        <div className="p-1.5 max-h-[320px] overflow-y-auto space-y-0.5">
          {showDirectConnect && (
            <button
              type="button"
              disabled={connectingName !== null}
              onMouseEnter={() => setHighlightIdx(0)}
              onClick={() => void handleConnect(cleanedQuery)}
              className={`w-full flex items-center justify-between gap-2 px-2.5 h-[36px] rounded-[7px] text-left transition-colors cursor-pointer ${
                highlightIdx === 0 ? 'bg-[var(--bg-hover)]' : ''
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Plus className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
                <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                  Connect <span className="font-mono-tabular">{cleanedQuery}</span>
                </span>
              </span>
              {connectingName === cleanedQuery && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-fg)] shrink-0" />
              )}
            </button>
          )}

          {!effectiveToken && !showDirectConnect && (
            <div className="px-3 py-5 text-center space-y-2.5">
              <p className="text-[12px] text-[var(--text-muted)]">
                Type any public <code className="font-mono-tabular">owner/repo</code> above, or sign in with GitHub to browse all your repositories.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenFullConnectModal();
                }}
                className="h-[28px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
              >
                Sign in with GitHub…
              </button>
            </div>
          )}

          {effectiveToken && !loading && filteredRepos.length === 0 && !showDirectConnect && (
            <div className="px-3 py-6 text-center space-y-2">
              <p className="text-[12.5px] text-[var(--text-muted)]">
                {cleanedQuery
                  ? `No repositories match "${cleanedQuery}"`
                  : 'No GitHub repositories granted yet.'}
              </p>
              {!cleanedQuery && (
                <a
                  href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[12px] text-[var(--accent-fg)] hover:underline"
                >
                  <span>Grant repository access on GitHub</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {filteredRepos.map((repo, idx) => {
            const rowIndex = showDirectConnect ? idx + 1 : idx;
            const isHighlighted = rowIndex === highlightIdx;
            const isConnected = connectedSet.has(repo.full_name.toLowerCase());
            const isConnecting = connectingName === repo.full_name;
            const isInActiveOrg = activeOrgLower
              ? repo.full_name.toLowerCase().startsWith(activeOrgLower)
              : true;

            const showOrgHeader =
              Boolean(activeOrgLower) && idx === 0 && isInActiveOrg;
            let showOtherHeader = false;
            if (activeOrgLower && !isInActiveOrg && !renderedOtherHeader) {
              renderedOtherHeader = true;
              showOtherHeader = true;
            }

            return (
              <React.Fragment key={repo.full_name}>
                {showOrgHeader && (
                  <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    {activeOrg}
                  </div>
                )}
                {showOtherHeader && (
                  <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    Other repositories
                  </div>
                )}
                <button
                  type="button"
                  disabled={connectingName !== null}
                  onMouseEnter={() => setHighlightIdx(rowIndex)}
                  onClick={() => void handleConnect(repo.full_name)}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-[7px] text-left transition-colors cursor-pointer ${
                    isHighlighted ? 'bg-[var(--bg-hover)]' : ''
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <span className="mt-0.5 text-[var(--text-muted)] shrink-0">
                      {repo.private ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <FolderGit2 className="w-3.5 h-3.5" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                        {repo.full_name}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        {repo.open_issues_count} open
                        {repo.description ? ` · ${repo.description}` : ''}
                      </div>
                    </div>
                  </div>

                  <span className="shrink-0 flex items-center">
                    {isConnecting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-fg)]" />
                    ) : isConnected ? (
                      <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                    ) : (
                      <Plus className="w-3.5 h-3.5 text-[var(--text-faint)]" />
                    )}
                  </span>
                </button>
              </React.Fragment>
            );
          })}
        </div>

        {/* Footer Actions */}
        <div className="px-2.5 h-[36px] border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 flex items-center justify-between gap-2 text-[11.5px]">
          <div className="flex items-center gap-2">
            {effectiveToken && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadRepos(true)}
                title="Refresh repository list from GitHub"
                className="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-45"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            )}
            <a
              href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <span>Manage access</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenFullConnectModal();
            }}
            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            More…
          </button>
        </div>
      </div>
    </AnchoredPopover>
  );
};
