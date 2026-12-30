import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Database,
  FolderGit2,
  GitPullRequest,
  Inbox,
  Keyboard,
  Layers,
  Milestone,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Tag,
} from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type {
  AppSettings,
  GitHubDiscussion,
  GitHubIssue,
  GitHubProject,
  GitHubPullRequest,
} from '../types/github';
import { getIssueNativeState, getIssuePriority, NATIVE_STATE_META } from '../utils/priority';
import { getProjectAccentColor, PriorityIcon, ProjectCubeIcon, PullRequestIcon, StatusIcon } from './Icons';
import { ModalDialog } from './ModalDialog';

interface CommandItem {
  id: string;
  group: 'Actions' | 'Navigation' | 'Reports' | 'Projects' | 'Pull requests' | 'Issues';
  title: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  issues: GitHubIssue[];
  pullRequests?: GitHubPullRequest[];
  projects?: GitHubProject[];
  discussions?: GitHubDiscussion[];
  settings: AppSettings;
  onOpenIssue: (issueId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  onOpenProject?: (projectId: string) => void;
  onOpenReport?: (reportId: string) => void;
  onNewIssue: () => void;
  onNavigate: (
    target:
      | 'inbox'
      | 'my_issues'
      | 'all_issues'
      | 'pull_requests'
      | 'reports'
      | 'projects'
      | 'milestones'
      | 'labels'
      | 'settings'
      | 'settings_sync'
  ) => void;
  onOpenConnectRepo: () => void;
  onSyncNow: () => void;
  onToggleTheme: () => void;
  onOpenShortcuts: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  issues,
  pullRequests = [],
  projects = [],
  discussions = [],
  settings,
  onOpenIssue,
  onOpenPullRequest,
  onOpenProject,
  onOpenReport,
  onNewIssue,
  onNavigate,
  onOpenConnectRepo,
  onSyncNow,
  onToggleTheme,
  onOpenShortcuts,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();

    const actions: CommandItem[] = [
      {
        id: 'act-new',
        group: 'Actions',
        title: 'Create new issue',
        shortcut: 'C',
        icon: <Plus className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNewIssue();
        },
      },
      {
        id: 'act-sync',
        group: 'Actions',
        title: 'Refresh repositories from GitHub',
        icon: <RefreshCw className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onSyncNow();
        },
      },
      {
        id: 'act-connect',
        group: 'Actions',
        title: 'Connect GitHub repository / configure token',
        icon: <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onOpenConnectRepo();
        },
      },
      {
        id: 'act-theme',
        group: 'Actions',
        title: `Switch to ${settings.theme === 'dark' ? 'light' : 'dark'} theme`,
        icon:
          settings.theme === 'dark' ? (
            <Sun className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
          ),
        onSelect: () => {
          onClose();
          onToggleTheme();
        },
      },
      {
        id: 'act-shortcuts',
        group: 'Actions',
        title: 'Show keyboard shortcuts',
        shortcut: '?',
        icon: <Keyboard className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onOpenShortcuts();
        },
      },
      {
        id: 'act-docs',
        group: 'Actions',
        title: 'Open documentation',
        subtitle: 'docs.cubicissues.dev',
        icon: <BookOpen className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          window.open('https://docs.cubicissues.dev', '_blank', 'noopener,noreferrer');
        },
      },
    ];

    const navItems: CommandItem[] = [
      {
        id: 'nav-inbox',
        group: 'Navigation',
        title: 'Go to Inbox',
        shortcut: 'G I',
        icon: <Inbox className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('inbox');
        },
      },
      {
        id: 'nav-my',
        group: 'Navigation',
        title: 'Go to My Issues',
        shortcut: 'G M',
        icon: <Layers className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('my_issues');
        },
      },
      {
        id: 'nav-all',
        group: 'Navigation',
        title: 'Go to All Issues',
        shortcut: 'G A',
        icon: <Layers className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('all_issues');
        },
      },
      {
        id: 'nav-pulls',
        group: 'Navigation',
        title: 'Go to Pull requests',
        shortcut: 'G R',
        icon: <GitPullRequest className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('pull_requests');
        },
      },
      {
        id: 'nav-reports',
        group: 'Navigation',
        title: 'Go to Reports',
        shortcut: 'G D',
        icon: <BarChart3 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('reports');
        },
      },
      {
        id: 'nav-projects',
        group: 'Navigation',
        title: 'Go to Projects',
        shortcut: 'G P',
        icon: <ProjectCubeIcon size={14} className="text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('projects');
        },
      },
      {
        id: 'nav-milestones',
        group: 'Navigation',
        title: 'Go to Milestones',
        shortcut: 'G O',
        icon: <Milestone className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('milestones');
        },
      },
      {
        id: 'nav-labels',
        group: 'Navigation',
        title: 'Go to Labels',
        shortcut: 'G L',
        icon: <Tag className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('labels');
        },
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        title: 'Open Settings',
        shortcut: 'G S',
        icon: <Settings className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('settings');
        },
      },
      {
        id: 'nav-sync',
        group: 'Navigation',
        title: 'Settings → Sync & Performance',
        icon: <Database className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onClose();
          onNavigate('settings_sync');
        },
      },
    ];

    const matchedIssues: CommandItem[] = issues
      .filter((issue) => {
        if (!q) return true;
        return (
          issue.title.toLowerCase().includes(q) ||
          `#${issue.number}`.includes(q) ||
          issue.repoFullName.toLowerCase().includes(q) ||
          issue.labels.some((l) => l.toLowerCase().includes(q)) ||
          issue.body.toLowerCase().includes(q)
        );
      })
      .slice(0, q ? 12 : 6)
      .map((issue) => {
        const prio = getIssuePriority(issue);
        const stateKind = NATIVE_STATE_META[getIssueNativeState(issue)].iconKind;
        return {
          id: `issue-${issue.id}`,
          group: 'Issues' as const,
          title: issue.title,
          subtitle: `${issue.repoFullName.split('/')[1]} #${issue.number > 0 ? issue.number : 'NEW'}`,
          icon: (
            <span className="flex items-center gap-1.5">
              {prio > 0 && <PriorityIcon priority={prio} size={13} />}
              <StatusIcon status={stateKind} size={13} />
            </span>
          ),
          onSelect: () => {
            onClose();
            onOpenIssue(issue.id);
          },
        };
      });

    const matchedProjects: CommandItem[] = projects
      .filter((p) => {
        if (!q) return false;
        return (
          p.title.toLowerCase().includes(q) ||
          p.ownerLogin.toLowerCase().includes(q) ||
          p.shortDescription.toLowerCase().includes(q)
        );
      })
      .slice(0, 6)
      .map((p) => ({
        id: `proj-${p.id}`,
        group: 'Projects',
        title: p.title,
        subtitle: p.ownerLogin ? `@${p.ownerLogin}` : undefined,
        icon: <ProjectCubeIcon size={14} color={getProjectAccentColor(p.id || p.title)} />,
        onSelect: () => {
          onClose();
          onOpenProject?.(p.id);
        },
      }));

    const matchedReports: CommandItem[] = discussions
      .filter((d) => {
        if (!q) return false;
        return (
          d.title.toLowerCase().includes(q) ||
          d.categoryName.toLowerCase().includes(q) ||
          d.repoFullName.toLowerCase().includes(q) ||
          `#${d.number}`.includes(q)
        );
      })
      .slice(0, 6)
      .map((d) => ({
        id: `report-${d.id}`,
        group: 'Reports',
        title: d.title,
        subtitle: `${d.repoFullName.split('/')[1]} #${d.number}`,
        icon: <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
        onSelect: () => {
          onClose();
          onOpenReport?.(d.id);
        },
      }));

    const matchedPrs: CommandItem[] = pullRequests
      .filter((pr) => {
        if (!q) return false;
        return (
          pr.title.toLowerCase().includes(q) ||
          `#${pr.number}`.includes(q) ||
          pr.headRef.toLowerCase().includes(q) ||
          pr.repoFullName.toLowerCase().includes(q)
        );
      })
      .slice(0, 6)
      .map((pr) => ({
        id: `pr-${pr.id}`,
        group: 'Pull requests',
        title: pr.title,
        subtitle: `${pr.repoFullName.split('/')[1]} #${pr.number}`,
        icon: <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={13.5} />,
        onSelect: () => {
          onClose();
          onOpenPullRequest?.(pr.id);
        },
      }));

    const filterList = (list: CommandItem[]) =>
      !q
        ? list
        : list.filter(
            (i) => i.title.toLowerCase().includes(q) || (i.subtitle?.toLowerCase().includes(q) ?? false)
          );

    // On-demand historical lookup: if user types `#123` or `123` and no local exact match exists,
    // offer instant GitHub fetch (checking issue first, falling back to PR)
    const remoteItems: CommandItem[] = [];
    const numMatch = q.match(/^#?(\d+)$/);
    if (numMatch) {
      const num = Number(numMatch[1]);
      const targetRepo =
        settings.activeRepo !== 'all'
          ? settings.activeRepo
          : issues[0]?.repoFullName ?? pullRequests[0]?.repoFullName;
      const alreadyLocal =
        issues.some((i) => i.number === num && (!targetRepo || i.repoFullName === targetRepo)) ||
        pullRequests.some((p) => p.number === num && (!targetRepo || p.repoFullName === targetRepo));
      if (num > 0 && targetRepo && !alreadyLocal) {
        remoteItems.push({
          id: `remote-num-${targetRepo}-${num}`,
          group: 'Actions',
          title: `Fetch #${num} from ${targetRepo} on GitHub`,
          subtitle: 'Load older issue or pull request on demand',
          icon: <Search className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
          onSelect: () => {
            onClose();
            void (async () => {
              const issueRes = await syncEngine.resolveDeepLinkIssue(`${targetRepo}#${num}`);
              if (issueRes.status === 'found' && issueRes.canonicalIssueId) {
                onOpenIssue(issueRes.canonicalIssueId);
                return;
              }
              const prRes = await syncEngine.resolveDeepLinkPullRequest(`${targetRepo}!${num}`);
              if (prRes.status === 'found' && prRes.canonicalPrId) {
                onOpenPullRequest?.(prRes.canonicalPrId);
              }
            })();
          },
        });
      }
    } else if (q.length >= 3) {
      remoteItems.push({
        id: `remote-search-${q}`,
        group: 'Actions',
        title: `Search older GitHub issues for "${query.trim()}"`,
        subtitle: 'Hydrates matching issues outside your local cache window',
        icon: <Search className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
        onSelect: () => {
          void syncEngine.searchGitHubAndHydrate({
            query: query.trim(),
            repoFullName: settings.activeRepo,
            kind: 'issue',
          });
        },
      });
    }

    return q
      ? [
          ...matchedReports,
          ...matchedProjects,
          ...matchedPrs,
          ...matchedIssues,
          ...remoteItems,
          ...filterList(actions),
          ...filterList(navItems),
        ]
      : [...actions, ...navItems, ...matchedIssues];
  }, [query, issues, pullRequests, projects, discussions, settings.theme, settings.activeRepo, onClose, onNewIssue, onSyncNow, onOpenConnectRepo, onToggleTheme, onOpenShortcuts, onNavigate, onOpenIssue, onOpenPullRequest, onOpenProject, onOpenReport]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      items[activeIndex]?.onSelect();
    }
  };

  let lastGroup = '';

  return (
    <ModalDialog open={open} onClose={onClose} ariaLabel="Command menu" maxWidthClass="w-[min(92vw,600px)]">
      <div className="flex flex-col max-h-[70vh]" onKeyDown={handleKeyDown}>
        <div className="flex items-center gap-2.5 px-3.5 h-[46px] border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search cached issues, jump to views, or run a command..."
            className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <kbd className="kbd-key">ESC</kbd>
        </div>

        <div className="overflow-y-auto py-1.5 max-h-[420px]">
          {items.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-[var(--text-muted)]">
              No matching issues or commands in local cache.
            </div>
          ) : (
            items.map((item, idx) => {
              const showHeader = item.group !== lastGroup;
              lastGroup = item.group;
              const isActive = idx === activeIndex;
              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <div className="px-3.5 pt-2 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={item.onSelect}
                    className={`w-full flex items-center justify-between gap-3 px-3.5 h-[34px] text-left cursor-pointer transition-colors ${
                      isActive ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0">{item.icon}</span>
                      <span className="truncate text-[13px]">{item.title}</span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      {item.subtitle && (
                        <span className="text-[11.5px] font-mono-tabular text-[var(--text-muted)]">
                          {item.subtitle}
                        </span>
                      )}
                      {item.shortcut && <kbd className="kbd-key">{item.shortcut}</kbd>}
                    </span>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between px-3.5 h-[32px] border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)]">
          <span>{issues.length} issues</span>
          <span className="flex items-center gap-2">
            <span>↑↓ navigate</span>
            <span>↵ select</span>
          </span>
        </div>
      </div>
    </ModalDialog>
  );
};
