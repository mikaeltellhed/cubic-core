import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  ExternalLink,
  Flame,
  FolderGit2,
  Github,
  GitPullRequest,
  Inbox,
  Layers,
  LogOut,
  Milestone,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings,
  SquarePen,
  Sun,
  Tag,
  UserCircle2,
  WifiOff,
  Zap,
} from 'lucide-react';
import { getEffectiveToken, useAuthSession } from '../services/authSession';
import { DEFAULT_GITHUB_APP_SLUG } from '../services/githubDeviceAuth';
import type { AppSettings, GitHubAccountOwner, RepoRecord, SavedView } from '../types/github';
import { AddRepoPopover } from './AddRepoPopover';
import { CubicLogo, getProjectAccentColor, ProjectCubeIcon } from './Icons';
import type { SettingsTab } from './SettingsView';

export type NavSection =
  | { type: 'inbox' }
  | { type: 'my_issues' }
  | { type: 'all_issues'; repo?: string | 'all'; tab?: 'all' | 'active' | 'backlog' | 'closed' }
  | { type: 'pull_requests'; repo?: string | 'all'; tab?: 'open' | 'draft' | 'merged' | 'closed' | 'all' }
  | { type: 'reports'; repo?: string | 'all' }
  | { type: 'projects'; projectId?: string; owner?: string; repo?: string }
  | { type: 'milestones'; repo?: string | 'all'; milestoneId?: string }
  | { type: 'labels'; repo?: string | 'all' }
  | { type: 'saved_view'; viewId: string }
  | { type: 'settings'; tab?: SettingsTab };

interface SidebarProps {
  nav: NavSection;
  onNavigate: (next: NavSection) => void;
  orgs: GitHubAccountOwner[];
  activeOrg: string | 'all';
  onSelectOrg: (org: string | 'all') => void;
  repos: RepoRecord[];
  allRepos: RepoRecord[];
  activeRepo: string | 'all';
  onSelectRepo: (repo: string | 'all') => void;
  savedViews: SavedView[];
  settings: AppSettings;
  inboxUnreadCount: number;
  pendingMutationsCount: number;
  failedMutationsCount: number;
  onOpenCommandPalette: () => void;
  onOpenNewIssue: () => void;
  onOpenConnectRepo: () => void;
  onSetTheme: (theme: 'dark' | 'light' | 'system') => void;
  onLogOut: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  nav,
  onNavigate,
  orgs,
  activeOrg,
  onSelectOrg,
  repos,
  allRepos,
  activeRepo,
  onSelectRepo,
  savedViews,
  settings,
  inboxUnreadCount,
  pendingMutationsCount,
  failedMutationsCount,
  onOpenCommandPalette,
  onOpenNewIssue,
  onOpenConnectRepo,
  onSetTheme,
  onLogOut,
}) => {
  useAuthSession();
  const isAuthenticated = Boolean(getEffectiveToken(settings.githubToken));
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const [addRepoOpen, setAddRepoOpen] = useState(false);
  const addRepoBtnRef = useRef<HTMLButtonElement>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState(true);
  const [viewsOpen, setViewsOpen] = useState(true);
  const [reposOpen, setReposOpen] = useState(true);
  const [expandedRepos, setExpandedRepos] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const r of repos) map[r.fullName] = true;
    return map;
  });

  useEffect(() => {
    if (!workspaceMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!workspaceMenuRef.current?.contains(e.target as Node)) setWorkspaceMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkspaceMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [workspaceMenuOpen]);

  const toggleRepoExpand = (fullName: string) => {
    setExpandedRepos((prev) => ({ ...prev, [fullName]: !(prev[fullName] ?? true) }));
  };

  const navItemClass = (active: boolean) =>
    `group flex items-center justify-between w-full h-[29px] px-2 rounded-[6px] text-[13px] transition-colors cursor-pointer select-none ${
      active
        ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
    }`;

  const activeOrgObj =
    activeOrg !== 'all'
      ? orgs.find((o) => o.login.toLowerCase() === activeOrg.toLowerCase()) ?? {
          login: activeOrg,
          type: 'Organization' as const,
        }
      : null;

  const renderOwnerBadge = (owner: GitHubAccountOwner, size = 20) => {
    if (owner.avatarUrl) {
      return (
        <img
          src={owner.avatarUrl}
          alt={owner.login}
          width={size}
          height={size}
          style={{ width: size, height: size }}
          className="rounded-[5px] object-cover shrink-0 ring-1 ring-[var(--border-subtle)]"
        />
      );
    }
    const initials = owner.login.slice(0, 2).toUpperCase();
    const bg = getProjectAccentColor(owner.login);
    return (
      <span
        style={{
          width: size,
          height: size,
          backgroundColor: bg,
          fontSize: Math.max(9, Math.floor(size * 0.46)),
        }}
        className="inline-flex items-center justify-center rounded-[5px] text-white font-semibold tracking-tight shrink-0"
      >
        {initials}
      </span>
    );
  };

  return (
    <aside
      aria-label="Workspace navigation"
      className="w-[232px] shrink-0 h-full flex flex-col bg-[var(--bg-sidebar)] select-none"
    >
      {/* Top Workspace / Organization Switcher Bar */}
      <div className="h-[48px] px-3 flex items-center justify-between shrink-0">
        <div ref={workspaceMenuRef} className="relative min-w-0">
          <button
            type="button"
            onClick={() => setWorkspaceMenuOpen((v) => !v)}
            className={`flex items-center gap-2 h-[30px] px-2 -ml-1.5 rounded-full transition-colors cursor-pointer min-w-0 ${
              workspaceMenuOpen ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
            }`}
            title="Switch organization or open workspace menu"
          >
            {activeOrgObj ? renderOwnerBadge(activeOrgObj, 20) : <CubicLogo size={20} />}
            <span className="text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] truncate">
              {activeOrgObj ? activeOrgObj.login : 'Cubic'}
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          </button>

          {workspaceMenuOpen && (
            <div className="cubic-popover absolute left-0 top-[calc(100%+6px)] z-50 w-[252px] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] p-1.5 text-[13px]">
              {/* Organization / Workspace Switcher */}
              <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                Switch workspace
              </div>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  onSelectOrg('all');
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <CubicLogo size={17} />
                  <span className="truncate font-medium">All workspaces</span>
                </span>
                {activeOrg === 'all' && <Check className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />}
              </button>

              {orgs.map((org) => {
                const isSelected =
                  activeOrg !== 'all' && activeOrg.toLowerCase() === org.login.toLowerCase();
                return (
                  <button
                    key={org.login}
                    type="button"
                    onClick={() => {
                      setWorkspaceMenuOpen(false);
                      onSelectOrg(org.login);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {renderOwnerBadge(org, 17)}
                      <span className="truncate">{org.login}</span>
                      <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                        {org.type === 'Organization' ? 'Org' : 'Personal'}
                      </span>
                    </span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />}
                  </button>
                );
              })}

              <a
                href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setWorkspaceMenuOpen(false)}
                className="w-full flex items-center justify-between px-2.5 h-[30px] rounded-[7px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <Plus className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>Add organization on GitHub…</span>
                </span>
                <ExternalLink className="w-3 h-3 text-[var(--text-faint)]" />
              </a>

              <div className="my-1 border-t border-[var(--border-subtle)]" />

              <button
                type="button"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  onNavigate({ type: 'settings', tab: 'general' });
                }}
                className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Preferences…</span>
                <span className="text-[11.5px] text-[var(--text-muted)]">G then S</span>
              </button>

              <div className="my-1 border-t border-[var(--border-subtle)]" />

              <button
                type="button"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  onNavigate({ type: 'settings', tab: 'github' });
                }}
                className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>GitHub & repositories</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  onNavigate({ type: 'settings', tab: 'sync' });
                }}
                className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Sync & performance</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  onOpenConnectRepo();
                }}
                className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span>Connect repository…</span>
              </button>
              <a
                href="https://github.com/mikaeltellhed/cubic-issues"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setWorkspaceMenuOpen(false)}
                className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <Github className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>GitHub repository</span>
                </span>
                <ExternalLink className="w-3 h-3 text-[var(--text-faint)]" />
              </a>

              {isAuthenticated && (
                <>
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setWorkspaceMenuOpen(false);
                      onLogOut();
                    }}
                    className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <LogOut className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      <span>Log out</span>
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Search & Command Menu (⌘K)"
            aria-label="Search and command menu"
            className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <Search className="w-[14px] h-[14px]" />
          </button>
          <button
            type="button"
            onClick={onOpenNewIssue}
            title="New issue (C)"
            aria-label="Create new issue"
            className="w-[30px] h-[30px] flex items-center justify-center rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] shadow-2xs transition-colors cursor-pointer"
          >
            <SquarePen className="w-[13.5px] h-[13.5px]" />
          </button>
        </div>
      </div>

      {/* Scrollable Nav */}
      <nav className="flex-1 overflow-y-auto px-2 pb-3 space-y-4">
        {/* Primary Links */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => onNavigate({ type: 'inbox' })}
            className={navItemClass(nav.type === 'inbox')}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Inbox className="w-[14px] h-[14px] text-[var(--text-muted)] shrink-0" />
              <span className="truncate">Inbox</span>
            </span>
            {inboxUnreadCount > 0 && (
              <span className="px-1.5 py-0.5 text-[11px] leading-none rounded-[4px] bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)] tabular-nums">
                {inboxUnreadCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ type: 'my_issues' })}
            className={navItemClass(nav.type === 'my_issues')}
          >
            <span className="flex items-center gap-2 min-w-0">
              <UserCircle2 className="w-[14px] h-[14px] text-[var(--text-muted)] shrink-0" />
              <span className="truncate">My issues</span>
            </span>
          </button>
        </div>

        {/* Workspace Section */}
        <div>
          <button
            type="button"
            onClick={() => setWorkspaceOpen((v) => !v)}
            className="flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer w-full"
          >
            <span>Workspace</span>
            {workspaceOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </button>
          {workspaceOpen && (
            <div className="mt-0.5 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  onSelectRepo('all');
                  onNavigate({ type: 'all_issues', repo: 'all', tab: 'active' });
                }}
                className={navItemClass(nav.type === 'all_issues' && activeRepo === 'all')}
              >
                <span className="flex items-center gap-2">
                  <Layers className="w-[14px] h-[14px] text-[var(--text-muted)]" />
                  <span>All issues</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelectRepo('all');
                  onNavigate({ type: 'pull_requests', repo: 'all', tab: 'open' });
                }}
                className={navItemClass(
                  nav.type === 'pull_requests' && (!nav.repo || nav.repo === 'all')
                )}
              >
                <span className="flex items-center gap-2">
                  <GitPullRequest className="w-[14px] h-[14px] text-[var(--text-muted)]" />
                  <span>Pull requests</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelectRepo('all');
                  onNavigate({ type: 'reports', repo: 'all' });
                }}
                className={navItemClass(
                  nav.type === 'reports' && (!nav.repo || nav.repo === 'all')
                )}
              >
                <span className="flex items-center gap-2">
                  <BarChart3 className="w-[14px] h-[14px] text-[var(--text-muted)]" />
                  <span>Reports</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelectRepo('all');
                  onNavigate({ type: 'projects' });
                }}
                className={navItemClass(nav.type === 'projects' && !nav.repo)}
              >
                <span className="flex items-center gap-2">
                  <ProjectCubeIcon size={14} className="text-[var(--text-muted)]" />
                  <span>Projects</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelectRepo('all');
                  onNavigate({ type: 'milestones', repo: 'all' });
                }}
                className={navItemClass(
                  nav.type === 'milestones' && (!nav.repo || nav.repo === 'all')
                )}
              >
                <span className="flex items-center gap-2">
                  <Milestone className="w-[14px] h-[14px] text-[var(--text-muted)]" />
                  <span>Milestones</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelectRepo('all');
                  onNavigate({ type: 'labels', repo: 'all' });
                }}
                className={navItemClass(
                  nav.type === 'labels' && (!nav.repo || nav.repo === 'all')
                )}
              >
                <span className="flex items-center gap-2">
                  <Tag className="w-[14px] h-[14px] text-[var(--text-muted)]" />
                  <span>Labels</span>
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Saved Custom Views */}
        {savedViews.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setViewsOpen((v) => !v)}
              className="flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer w-full"
            >
              <span>Views</span>
              {viewsOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </button>
            {viewsOpen && (
              <div className="mt-0.5 space-y-0.5">
                {savedViews.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onNavigate({ type: 'saved_view', viewId: v.id })}
                    className={navItemClass(nav.type === 'saved_view' && nav.viewId === v.id)}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {v.icon === 'flame' ? (
                        <Flame className="w-[13.5px] h-[13.5px] text-[var(--warning-fg)] shrink-0" />
                      ) : (
                        <Zap className="w-[13.5px] h-[13.5px] text-[var(--accent-fg)] shrink-0" />
                      )}
                      <span className="truncate">{v.name}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Connected Repositories */}
        <div>
          <div className="flex items-center justify-between px-2 py-1">
            <button
              type="button"
              onClick={() => setReposOpen((v) => !v)}
              className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
            >
              <span>Repositories</span>
              {reposOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </button>
            <button
              ref={addRepoBtnRef}
              type="button"
              onClick={() => setAddRepoOpen((v) => !v)}
              title="Add repository"
              aria-label="Add GitHub repository"
              aria-expanded={addRepoOpen}
              className={`w-5 h-5 flex items-center justify-center rounded transition-colors cursor-pointer ${
                addRepoOpen
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <AddRepoPopover
              open={addRepoOpen}
              onClose={() => setAddRepoOpen(false)}
              anchorRef={addRepoBtnRef}
              settings={settings}
              connectedRepos={allRepos}
              activeOrg={activeOrg}
              onSelectConnectedRepo={(fullName) => {
                const owner = fullName.split('/')[0];
                if (activeOrg !== 'all' && owner && owner.toLowerCase() !== activeOrg.toLowerCase()) {
                  onSelectOrg(owner);
                }
                onSelectRepo(fullName);
                onNavigate({ type: 'all_issues', repo: fullName, tab: 'active' });
              }}
              onOpenSettings={() => onNavigate({ type: 'settings', tab: 'github' })}
            />
          </div>

          {reposOpen && (
            <div className="mt-0.5 space-y-1">
              {repos.map((repo) => {
                const isExpanded = expandedRepos[repo.fullName] ?? true;
                const isActiveRepo = nav.type === 'all_issues' && activeRepo === repo.fullName;

                return (
                  <div key={repo.fullName}>
                    <button
                      type="button"
                      onClick={() => toggleRepoExpand(repo.fullName)}
                      className="flex items-center gap-1.5 w-full h-[28px] px-2 rounded-[6px] text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="w-4 h-4 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
                        <FolderGit2 className="w-3 h-3" />
                      </span>
                      <span className="truncate flex-1 text-left">{repo.name}</span>
                      {repo.isDemo && (
                        <span className="text-[10px] px-1 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                          demo
                        </span>
                      )}
                      {isExpanded ? (
                        <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                      ) : (
                        <ChevronRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                      )}
                    </button>

                    {isExpanded && (
                      <div className="pl-3 mt-0.5 space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRepo(repo.fullName);
                            onNavigate({ type: 'all_issues', repo: repo.fullName, tab: 'active' });
                          }}
                          className={navItemClass(isActiveRepo)}
                        >
                          <span className="flex items-center gap-2">
                            <CircleDot className="w-[13.5px] h-[13.5px] text-[var(--text-muted)]" />
                            <span>Issues</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRepo(repo.fullName);
                            onNavigate({ type: 'pull_requests', repo: repo.fullName, tab: 'open' });
                          }}
                          className={navItemClass(
                            nav.type === 'pull_requests' && nav.repo === repo.fullName
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <GitPullRequest className="w-[13.5px] h-[13.5px] text-[var(--text-muted)]" />
                            <span>Pull requests</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRepo(repo.fullName);
                            onNavigate({ type: 'reports', repo: repo.fullName });
                          }}
                          className={navItemClass(
                            nav.type === 'reports' && nav.repo === repo.fullName
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <BarChart3 className="w-[13.5px] h-[13.5px] text-[var(--text-muted)]" />
                            <span>Reports</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRepo(repo.fullName);
                            onNavigate({ type: 'milestones', repo: repo.fullName });
                          }}
                          className={navItemClass(
                            nav.type === 'milestones' && nav.repo === repo.fullName
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <Milestone className="w-[13.5px] h-[13.5px] text-[var(--text-muted)]" />
                            <span>Milestones</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRepo(repo.fullName);
                            onNavigate({ type: 'projects', owner: repo.owner, repo: repo.fullName });
                          }}
                          className={navItemClass(
                            nav.type === 'projects' && nav.repo === repo.fullName
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <ProjectCubeIcon size={13.5} className="text-[var(--text-muted)]" />
                            <span>Projects</span>
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </nav>

      {/* Bottom Settings & Theme Bar (Sync stays invisible unless offline or error) */}
      <div className="p-2 border-t border-[var(--border-subtle)] space-y-1 shrink-0">
        {(settings.offlineMode || failedMutationsCount > 0) && (
          <button
            type="button"
            onClick={() => onNavigate({ type: 'settings', tab: 'sync' })}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-[6px] text-[12px] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2 min-w-0">
              {settings.offlineMode ? (
                <WifiOff className="w-3.5 h-3.5 text-[var(--warning-fg)] shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-[var(--danger)] shrink-0" />
              )}
              <span className="text-[var(--text-secondary)] truncate">
                {settings.offlineMode
                  ? `Offline${pendingMutationsCount > 0 ? ` · ${pendingMutationsCount} pending` : ''}`
                  : `${failedMutationsCount} sync error${failedMutationsCount > 1 ? 's' : ''}`}
              </span>
            </span>
          </button>
        )}

        <div className="flex items-center justify-between gap-1 px-1 py-0.5">
          <button
            type="button"
            onClick={() => onNavigate({ type: 'settings', tab: 'general' })}
            className={`flex items-center gap-2 h-[28px] px-2 rounded-[6px] min-w-0 flex-1 text-[12.5px] transition-colors cursor-pointer ${
              nav.type === 'settings'
                ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
            title="Workspace Settings (G S)"
          >
            <Settings className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">Settings</span>
          </button>

          <a
            href="https://docs.cubicissues.dev"
            target="_blank"
            rel="noopener noreferrer"
            title="Documentation"
            aria-label="Documentation"
            className="w-[26px] h-[26px] flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5" />
          </a>

          <a
            href="https://github.com/mikaeltellhed/cubic-issues"
            target="_blank"
            rel="noopener noreferrer"
            title="Open source on GitHub"
            aria-label="Open source on GitHub"
            className="w-[26px] h-[26px] flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors shrink-0"
          >
            <Github className="w-3.5 h-3.5" />
          </a>

          <div
            role="group"
            aria-label="Theme"
            className="flex items-center p-0.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] shrink-0"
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
                  className={`w-[22px] h-[20px] flex items-center justify-center rounded-[4px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
});

Sidebar.displayName = 'Sidebar';
