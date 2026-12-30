import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Calendar,
  Check,
  CircleDot,
  Diamond,
  Eye,
  GitBranch,
  GitPullRequest,
  Link2,
  ListFilter,
  MessageSquare,
  Search,
  Tag,
  User,
  UserCircle2,
  X,
} from 'lucide-react';
import type {
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubPullRequest,
  GitHubUser,
} from '../types/github';
import { PullRequestIcon, UserAvatar } from './Icons';
import type { PullRequestTab } from './PullRequestListView';

export type PrStateFilter = 'open' | 'draft' | 'merged' | 'closed';
export type PrOpenedRange = '24h' | '7d' | '30d' | '90d';
export type PrSortBy = 'updated' | 'created' | 'oldest' | 'comments' | 'number';

export interface PullRequestFilterState {
  search: string;
  states: PrStateFilter[];
  authors: string[];
  assignees: string[];
  reviewers: string[];
  labels: string[];
  milestones: (number | '__none__')[];
  baseBranches: string[];
  opened: PrOpenedRange | null;
  hasLinkedIssue: boolean | null;
  hasComments: boolean | null;
}

export const DEFAULT_PR_FILTERS: PullRequestFilterState = {
  search: '',
  states: [],
  authors: [],
  assignees: [],
  reviewers: [],
  labels: [],
  milestones: [],
  baseBranches: [],
  opened: null,
  hasLinkedIssue: null,
  hasComments: null,
};

export const PR_OPENED_OPTIONS: { value: PrOpenedRange; label: string; ms: number }[] = [
  { value: '24h', label: 'Last 24 hours', ms: 24 * 60 * 60 * 1000 },
  { value: '7d', label: 'Last 7 days', ms: 7 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: 'Last 30 days', ms: 30 * 24 * 60 * 60 * 1000 },
  { value: '90d', label: 'Last 90 days', ms: 90 * 24 * 60 * 60 * 1000 },
];

export const PR_STATE_OPTIONS: {
  value: PrStateFilter;
  label: string;
  state: GitHubPullRequest['state'];
  isDraft?: boolean;
}[] = [
  { value: 'open', label: 'Open', state: 'open', isDraft: false },
  { value: 'draft', label: 'Draft', state: 'open', isDraft: true },
  { value: 'merged', label: 'Merged', state: 'merged' },
  { value: 'closed', label: 'Closed', state: 'closed' },
];

export const PR_SORT_OPTIONS: { value: PrSortBy; label: string }[] = [
  { value: 'updated', label: 'Recently updated' },
  { value: 'created', label: 'Newly opened' },
  { value: 'oldest', label: 'Oldest opened' },
  { value: 'comments', label: 'Most commented' },
  { value: 'number', label: 'PR number' },
];

export function getPullRequestStateKey(pr: GitHubPullRequest): PrStateFilter {
  if (pr.state === 'merged') return 'merged';
  if (pr.state === 'closed') return 'closed';
  return pr.isDraft ? 'draft' : 'open';
}

export function countActivePullRequestFilters(filters: PullRequestFilterState): number {
  return (
    filters.states.length +
    filters.authors.length +
    filters.assignees.length +
    filters.reviewers.length +
    filters.labels.length +
    filters.milestones.length +
    filters.baseBranches.length +
    (filters.opened ? 1 : 0) +
    (filters.hasLinkedIssue ? 1 : 0) +
    (filters.hasComments ? 1 : 0)
  );
}

export function applyPullRequestFilters(params: {
  pullRequests: GitHubPullRequest[];
  activeTab: PullRequestTab;
  filters: PullRequestFilterState;
  sortBy: PrSortBy;
  linkedIssuesByPrKey: Map<string, GitHubIssue[]>;
  nowMs?: number;
}): GitHubPullRequest[] {
  const { pullRequests, activeTab, filters, sortBy, linkedIssuesByPrKey, nowMs = Date.now() } =
    params;

  const q = filters.search.trim().toLowerCase();
  const openedCutoffMs = filters.opened
    ? nowMs - (PR_OPENED_OPTIONS.find((o) => o.value === filters.opened)?.ms ?? 0)
    : null;
  const authorSet = new Set(filters.authors.map((a) => a.toLowerCase()));
  const assigneeLower = filters.assignees.map((a) => a.toLowerCase());
  const reviewerLower = filters.reviewers.map((r) => r.toLowerCase());
  const labelSet = new Set(filters.labels.map((l) => l.toLowerCase()));
  const baseBranchSet = new Set(filters.baseBranches.map((b) => b.toLowerCase()));

  const filtered = pullRequests.filter((pr) => {
    const stateKey = getPullRequestStateKey(pr);

    // Explicit State filter chips take precedence over the top tab preset
    if (filters.states.length > 0) {
      if (!filters.states.includes(stateKey)) return false;
    } else if (activeTab !== 'all') {
      if (stateKey !== activeTab) return false;
    }

    if (authorSet.size > 0 && !authorSet.has(pr.user.login.toLowerCase())) {
      return false;
    }

    if (assigneeLower.length > 0) {
      const matched = assigneeLower.some((a) =>
        a === '__unassigned__'
          ? pr.assignees.length === 0
          : pr.assignees.some((u) => u.login.toLowerCase() === a)
      );
      if (!matched) return false;
    }

    if (reviewerLower.length > 0) {
      const matched = reviewerLower.some((r) =>
        r === '__none__'
          ? pr.requestedReviewers.length === 0
          : pr.requestedReviewers.some((u) => u.login.toLowerCase() === r)
      );
      if (!matched) return false;
    }

    if (labelSet.size > 0 && !pr.labels.some((l) => labelSet.has(l.toLowerCase()))) {
      return false;
    }

    if (filters.milestones.length > 0) {
      const matched = filters.milestones.some((m) =>
        m === '__none__' ? pr.milestoneNumber === null : pr.milestoneNumber === m
      );
      if (!matched) return false;
    }

    if (baseBranchSet.size > 0 && !baseBranchSet.has((pr.baseRef || '').toLowerCase())) {
      return false;
    }

    if (openedCutoffMs !== null) {
      const createdMs = Date.parse(pr.created_at);
      if (Number.isNaN(createdMs) || createdMs < openedCutoffMs) return false;
    }

    if (filters.hasLinkedIssue) {
      if ((linkedIssuesByPrKey.get(pr.id)?.length ?? 0) === 0) return false;
    }

    if (filters.hasComments) {
      const total = (pr.commentsCount ?? 0) + (pr.reviewCommentsCount ?? 0);
      if (total <= 0) return false;
    }

    if (q) {
      const matchesText =
        pr.title.toLowerCase().includes(q) ||
        `#${pr.number}`.includes(q) ||
        pr.headRef.toLowerCase().includes(q) ||
        pr.baseRef.toLowerCase().includes(q) ||
        pr.user.login.toLowerCase().includes(q) ||
        (pr.user.name?.toLowerCase().includes(q) ?? false) ||
        pr.assignees.some((a) => a.login.toLowerCase().includes(q)) ||
        pr.requestedReviewers.some((r) => r.login.toLowerCase().includes(q)) ||
        pr.labels.some((l) => l.toLowerCase().includes(q));
      if (!matchesText) return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'created':
        return b.created_at.localeCompare(a.created_at);
      case 'oldest':
        return a.created_at.localeCompare(b.created_at);
      case 'comments': {
        const ca = (a.commentsCount ?? 0) + (a.reviewCommentsCount ?? 0);
        const cb = (b.commentsCount ?? 0) + (b.reviewCommentsCount ?? 0);
        return cb - ca || b.updated_at.localeCompare(a.updated_at);
      }
      case 'number':
        return b.number - a.number;
      case 'updated':
      default:
        return b.updated_at.localeCompare(a.updated_at);
    }
  });
}

type PrPickerCategory =
  | 'menu'
  | 'author'
  | 'assignee'
  | 'reviewer'
  | 'state'
  | 'opened'
  | 'label'
  | 'milestone'
  | 'baseBranch';

interface PullRequestFilterMenuButtonProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filters: PullRequestFilterState;
  onChange: (next: PullRequestFilterState) => void;
  pullRequests: GitHubPullRequest[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
  viewer?: GitHubUser | null;
  activeCount: number;
}

export const PullRequestFilterMenuButton: React.FC<PullRequestFilterMenuButtonProps> = ({
  open,
  onOpenChange,
  filters,
  onChange,
  pullRequests,
  labels,
  milestones,
  collaborators,
  viewer,
  activeCount,
}) => {
  const [category, setCategory] = useState<PrPickerCategory>('menu');
  const [menuSearch, setMenuSearch] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setCategory('menu');
    setMenuSearch('');
    setTimeout(() => inputRef.current?.focus(), 10);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 10);
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (category !== 'menu') {
          setCategory('menu');
          setMenuSearch('');
        } else {
          onOpenChange(false);
        }
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, category, onOpenChange]);

  const toggleInArray = <T,>(arr: T[], val: T): T[] =>
    arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];

  const toggleCaseInsensitive = (arr: string[], val: string): string[] => {
    const low = val.toLowerCase();
    return arr.some((x) => x.toLowerCase() === low)
      ? arr.filter((x) => x.toLowerCase() !== low)
      : [...arr, val];
  };

  // Deduplicated users for Author / Assignee / Reviewer menus (PR participants + collaborators)
  const allAuthors = useMemo(() => {
    const map = new Map<string, GitHubUser>();
    for (const pr of pullRequests) {
      if (pr.user?.login) map.set(pr.user.login.toLowerCase(), pr.user);
    }
    for (const u of collaborators) {
      const k = u.login.toLowerCase();
      if (!map.has(k)) map.set(k, u);
    }
    return Array.from(map.values()).sort((a, b) => a.login.localeCompare(b.login));
  }, [pullRequests, collaborators]);

  const allPeople = useMemo(() => {
    const map = new Map<string, GitHubUser>();
    for (const u of collaborators) map.set(u.login.toLowerCase(), u);
    for (const pr of pullRequests) {
      if (pr.user?.login && !map.has(pr.user.login.toLowerCase())) {
        map.set(pr.user.login.toLowerCase(), pr.user);
      }
      for (const a of pr.assignees) {
        if (!map.has(a.login.toLowerCase())) map.set(a.login.toLowerCase(), a);
      }
      for (const r of pr.requestedReviewers) {
        if (!map.has(r.login.toLowerCase())) map.set(r.login.toLowerCase(), r);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.login.localeCompare(b.login));
  }, [pullRequests, collaborators]);

  const uniqueLabels = useMemo(() => {
    const map = new Map<string, { name: string; color: string }>();
    for (const l of labels) {
      map.set(l.name.toLowerCase(), { name: l.name, color: l.color });
    }
    for (const pr of pullRequests) {
      for (const name of pr.labels) {
        if (!map.has(name.toLowerCase())) {
          map.set(name.toLowerCase(), { name, color: '6e7bf2' });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [labels, pullRequests]);

  const baseBranches = useMemo(() => {
    const set = new Set<string>();
    for (const pr of pullRequests) {
      if (pr.baseRef) set.add(pr.baseRef);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [pullRequests]);

  const q = menuSearch.trim().toLowerCase();

  const rootItems: {
    id: PrPickerCategory | 'linkedIssue' | 'comments';
    label: string;
    icon: React.ReactNode;
    hasSub?: boolean;
  }[] = [
    { id: 'author', label: 'Author', icon: <User className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'assignee', label: 'Assignee', icon: <UserCircle2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'reviewer', label: 'Reviewer', icon: <Eye className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'state', label: 'State', icon: <GitPullRequest className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'opened', label: 'Opened', icon: <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'label', label: 'Labels', icon: <Tag className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    ...(milestones.length > 0
      ? [{ id: 'milestone' as const, label: 'Milestone', icon: <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true }]
      : []),
    ...(baseBranches.length > 0
      ? [{ id: 'baseBranch' as const, label: 'Base branch', icon: <GitBranch className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true }]
      : []),
    { id: 'linkedIssue', label: 'Has linked issue', icon: <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)]" /> },
    { id: 'comments', label: 'Has comments', icon: <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)]" /> },
  ];

  const categoryPlaceholder: Record<PrPickerCategory, string> = {
    menu: 'Add Filter…',
    author: 'Filter author…',
    assignee: 'Filter assignee…',
    reviewer: 'Filter reviewer…',
    state: 'Filter state…',
    opened: 'Filter opened date…',
    label: 'Filter labels…',
    milestone: 'Filter milestone…',
    baseBranch: 'Filter base branch…',
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        title="Add Filter (F)"
        aria-label="Filter pull requests"
        className={`relative w-[29px] h-[29px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
          open || activeCount > 0
            ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
            : 'bg-transparent border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <ListFilter className="w-3.5 h-3.5" />
        {activeCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-canvas)]" />
        )}
      </button>

      {open && (
        <div className="cubic-popover absolute right-0 top-[calc(100%+6px)] z-50 w-[264px] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] overflow-hidden">
          <div className="flex items-center gap-2 px-3 h-[38px] border-b border-[var(--border-subtle)]">
            <input
              ref={inputRef}
              type="text"
              value={menuSearch}
              onChange={(e) => setMenuSearch(e.target.value)}
              placeholder={categoryPlaceholder[category]}
              className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <kbd className="kbd-key">F</kbd>
          </div>

          <div className="p-1.5 max-h-[300px] overflow-y-auto space-y-0.5">
            {category === 'menu' &&
              rootItems
                .filter((item) => !q || item.label.toLowerCase().includes(q))
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'linkedIssue') {
                        onChange({
                          ...filters,
                          hasLinkedIssue: filters.hasLinkedIssue ? null : true,
                        });
                        onOpenChange(false);
                      } else if (item.id === 'comments') {
                        onChange({
                          ...filters,
                          hasComments: filters.hasComments ? null : true,
                        });
                        onOpenChange(false);
                      } else {
                        setCategory(item.id);
                        setMenuSearch('');
                      }
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 h-[32px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    {item.hasSub ? (
                      <span className="text-[10px] text-[var(--text-muted)]">▸</span>
                    ) : (
                      ((item.id === 'linkedIssue' && filters.hasLinkedIssue) ||
                        (item.id === 'comments' && filters.hasComments)) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )
                    )}
                  </button>
                ))}

            {category === 'author' && (
              <>
                <SubHeader title="Author" onBack={() => setCategory('menu')} />
                {viewer && (!q || 'me'.includes(q) || viewer.login.toLowerCase().includes(q)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        authors: toggleCaseInsensitive(filters.authors, viewer.login),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <UserAvatar user={viewer} size={18} />
                      <span className="truncate">
                        Me <span className="text-[var(--text-muted)]">(@{viewer.login})</span>
                      </span>
                    </span>
                    {filters.authors.some((a) => a.toLowerCase() === viewer.login.toLowerCase()) && (
                      <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                    )}
                  </button>
                )}
                {allAuthors
                  .filter(
                    (u) =>
                      (!viewer || u.login.toLowerCase() !== viewer.login.toLowerCase()) &&
                      (!q ||
                        u.login.toLowerCase().includes(q) ||
                        (u.name?.toLowerCase().includes(q) ?? false))
                  )
                  .map((u) => (
                    <button
                      key={u.login}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...filters,
                          authors: toggleCaseInsensitive(filters.authors, u.login),
                        })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <UserAvatar user={u} size={18} />
                        <span className="truncate">{u.name ?? u.login}</span>
                      </span>
                      {filters.authors.some((a) => a.toLowerCase() === u.login.toLowerCase()) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'assignee' && (
              <>
                <SubHeader title="Assignee" onBack={() => setCategory('menu')} />
                {(!q || 'no assignee'.includes(q) || 'unassigned'.includes(q)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        assignees: toggleInArray(filters.assignees, '__unassigned__'),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span>No assignee</span>
                    {filters.assignees.includes('__unassigned__') && (
                      <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                    )}
                  </button>
                )}
                {viewer && (!q || 'me'.includes(q) || viewer.login.toLowerCase().includes(q)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        assignees: toggleCaseInsensitive(filters.assignees, viewer.login),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <UserAvatar user={viewer} size={18} />
                      <span className="truncate">
                        Me <span className="text-[var(--text-muted)]">(@{viewer.login})</span>
                      </span>
                    </span>
                    {filters.assignees.some(
                      (a) => a.toLowerCase() === viewer.login.toLowerCase()
                    ) && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                  </button>
                )}
                {allPeople
                  .filter(
                    (u) =>
                      (!viewer || u.login.toLowerCase() !== viewer.login.toLowerCase()) &&
                      (!q ||
                        u.login.toLowerCase().includes(q) ||
                        (u.name?.toLowerCase().includes(q) ?? false))
                  )
                  .map((u) => (
                    <button
                      key={u.login}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...filters,
                          assignees: toggleCaseInsensitive(filters.assignees, u.login),
                        })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <UserAvatar user={u} size={18} />
                        <span className="truncate">{u.name ?? u.login}</span>
                      </span>
                      {filters.assignees.some((a) => a.toLowerCase() === u.login.toLowerCase()) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'reviewer' && (
              <>
                <SubHeader title="Reviewer" onBack={() => setCategory('menu')} />
                {(!q || 'no reviewer'.includes(q) || 'none'.includes(q)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        reviewers: toggleInArray(filters.reviewers, '__none__'),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span>No reviewer requested</span>
                    {filters.reviewers.includes('__none__') && (
                      <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                    )}
                  </button>
                )}
                {viewer && (!q || 'me'.includes(q) || viewer.login.toLowerCase().includes(q)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        reviewers: toggleCaseInsensitive(filters.reviewers, viewer.login),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <UserAvatar user={viewer} size={18} />
                      <span className="truncate">
                        Me <span className="text-[var(--text-muted)]">(@{viewer.login})</span>
                      </span>
                    </span>
                    {filters.reviewers.some(
                      (r) => r.toLowerCase() === viewer.login.toLowerCase()
                    ) && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                  </button>
                )}
                {allPeople
                  .filter(
                    (u) =>
                      (!viewer || u.login.toLowerCase() !== viewer.login.toLowerCase()) &&
                      (!q ||
                        u.login.toLowerCase().includes(q) ||
                        (u.name?.toLowerCase().includes(q) ?? false))
                  )
                  .map((u) => (
                    <button
                      key={u.login}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...filters,
                          reviewers: toggleCaseInsensitive(filters.reviewers, u.login),
                        })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <UserAvatar user={u} size={18} />
                        <span className="truncate">{u.name ?? u.login}</span>
                      </span>
                      {filters.reviewers.some((r) => r.toLowerCase() === u.login.toLowerCase()) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'state' && (
              <>
                <SubHeader title="State" onBack={() => setCategory('menu')} />
                {PR_STATE_OPTIONS.filter(
                  (o) => !q || o.label.toLowerCase().includes(q)
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        states: toggleInArray(filters.states, opt.value),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <PullRequestIcon state={opt.state} isDraft={opt.isDraft} size={14} />
                      <span>{opt.label}</span>
                    </span>
                    {filters.states.includes(opt.value) && (
                      <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                    )}
                  </button>
                ))}
              </>
            )}

            {category === 'opened' && (
              <>
                <SubHeader title="Opened" onBack={() => setCategory('menu')} />
                {PR_OPENED_OPTIONS.filter(
                  (o) => !q || o.label.toLowerCase().includes(q)
                ).map((opt) => {
                  const active = filters.opened === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onChange({
                          ...filters,
                          opened: active ? null : opt.value,
                        });
                        onOpenChange(false);
                      }}
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        <span>{opt.label}</span>
                      </span>
                      {active && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                    </button>
                  );
                })}
              </>
            )}

            {category === 'label' && (
              <>
                <SubHeader title="Labels" onBack={() => setCategory('menu')} />
                {uniqueLabels
                  .filter((l) => !q || l.name.toLowerCase().includes(q))
                  .map((l) => (
                    <button
                      key={l.name}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...filters,
                          labels: toggleCaseInsensitive(filters.labels, l.name),
                        })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: `#${l.color}` }}
                        />
                        <span className="truncate">{l.name}</span>
                      </span>
                      {filters.labels.some((x) => x.toLowerCase() === l.name.toLowerCase()) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'milestone' && (
              <>
                <SubHeader title="Milestone" onBack={() => setCategory('menu')} />
                {(!q || 'no milestone'.includes(q)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...filters,
                        milestones: toggleInArray(filters.milestones, '__none__'),
                      })
                    }
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span>No milestone</span>
                    {filters.milestones.includes('__none__') && (
                      <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                    )}
                  </button>
                )}
                {milestones
                  .filter((m) => !q || m.title.toLowerCase().includes(q))
                  .map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...filters,
                          milestones: toggleInArray(filters.milestones, m.number),
                        })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span className="truncate">{m.title}</span>
                      </span>
                      {filters.milestones.includes(m.number) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'baseBranch' && (
              <>
                <SubHeader title="Base branch" onBack={() => setCategory('menu')} />
                {baseBranches
                  .filter((b) => !q || b.toLowerCase().includes(q))
                  .map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...filters,
                          baseBranches: toggleCaseInsensitive(filters.baseBranches, b),
                        })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate font-mono-tabular text-[12px]">
                        <GitBranch className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span className="truncate">{b}</span>
                      </span>
                      {filters.baseBranches.some((x) => x.toLowerCase() === b.toLowerCase()) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const PullRequestSortButton: React.FC<{
  sortBy: PrSortBy;
  onChange: (next: PrSortBy) => void;
}> = ({ sortBy, onChange }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeLabel = PR_SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? 'Sort';

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`Sort: ${activeLabel}`}
        aria-label="Sort pull requests"
        className={`relative w-[29px] h-[29px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
          open || sortBy !== 'updated'
            ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
            : 'bg-transparent border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <ArrowUpDown className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div className="cubic-popover absolute right-0 top-[calc(100%+6px)] z-50 w-[210px] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] p-1.5 space-y-0.5">
          <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-muted)]">
            Sort pull requests
          </div>
          {PR_SORT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
              className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <CircleDot className="w-3 h-3 text-[var(--text-faint)]" />
                <span>{opt.label}</span>
              </span>
              {sortBy === opt.value && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const SubHeader: React.FC<{ title: string; onBack: () => void }> = ({ title, onBack }) => (
  <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-muted)] flex items-center justify-between">
    <span>{title}</span>
    <button type="button" onClick={onBack} className="hover:text-[var(--text-primary)] cursor-pointer">
      Back
    </button>
  </div>
);

/** Active filter chips strip for Pull Requests — mirrors Issue FilterBar */
export const PullRequestFilterBar: React.FC<{
  filters: PullRequestFilterState;
  onChange: (next: PullRequestFilterState) => void;
  milestones: GitHubMilestone[];
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}> = ({ filters, onChange, milestones, searchInputRef }) => {
  const hasActiveFilters =
    filters.search.trim() !== '' || countActivePullRequestFilters(filters) > 0;

  if (!hasActiveFilters) return null;

  return (
    <div className="min-h-[38px] px-5 py-1.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 flex-wrap bg-[var(--bg-canvas)]">
      <div className="flex items-center gap-1.5 flex-wrap">
        {filters.authors.length > 0 && (
          <SegmentedChip
            field="Author"
            op="is"
            value={filters.authors.map((a) => `@${a}`).join(', ')}
            onRemove={() => onChange({ ...filters, authors: [] })}
          />
        )}
        {filters.assignees.length > 0 && (
          <SegmentedChip
            field="Assignee"
            op="is"
            value={filters.assignees
              .map((a) => (a === '__unassigned__' ? 'Unassigned' : `@${a}`))
              .join(', ')}
            onRemove={() => onChange({ ...filters, assignees: [] })}
          />
        )}
        {filters.reviewers.length > 0 && (
          <SegmentedChip
            field="Reviewer"
            op="is"
            value={filters.reviewers
              .map((r) => (r === '__none__' ? 'None' : `@${r}`))
              .join(', ')}
            onRemove={() => onChange({ ...filters, reviewers: [] })}
          />
        )}
        {filters.states.length > 0 && (
          <SegmentedChip
            field="State"
            op="is"
            value={filters.states
              .map((s) => PR_STATE_OPTIONS.find((o) => o.value === s)?.label ?? s)
              .join(', ')}
            onRemove={() => onChange({ ...filters, states: [] })}
          />
        )}
        {filters.opened && (
          <SegmentedChip
            field="Opened"
            op="in"
            value={
              PR_OPENED_OPTIONS.find((o) => o.value === filters.opened)?.label ?? filters.opened
            }
            onRemove={() => onChange({ ...filters, opened: null })}
          />
        )}
        {filters.labels.length > 0 && (
          <SegmentedChip
            field="Label"
            op="includes"
            value={filters.labels.join(', ')}
            onRemove={() => onChange({ ...filters, labels: [] })}
          />
        )}
        {filters.milestones.length > 0 && (
          <SegmentedChip
            field="Milestone"
            op="is"
            value={filters.milestones
              .map((m) =>
                m === '__none__'
                  ? 'None'
                  : milestones.find((ms) => ms.number === m)?.title ?? `#${m}`
              )
              .join(', ')}
            onRemove={() => onChange({ ...filters, milestones: [] })}
          />
        )}
        {filters.baseBranches.length > 0 && (
          <SegmentedChip
            field="Base"
            op="is"
            value={filters.baseBranches.join(', ')}
            onRemove={() => onChange({ ...filters, baseBranches: [] })}
          />
        )}
        {filters.hasLinkedIssue && (
          <SegmentedChip
            field="Linked issue"
            op="is"
            value="yes"
            onRemove={() => onChange({ ...filters, hasLinkedIssue: null })}
          />
        )}
        {filters.hasComments && (
          <SegmentedChip
            field="Comments"
            op=">"
            value="0"
            onRemove={() => onChange({ ...filters, hasComments: null })}
          />
        )}

        <button
          type="button"
          onClick={() => onChange(DEFAULT_PR_FILTERS)}
          className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 cursor-pointer"
        >
          Clear
        </button>
      </div>

      {filters.search.trim() !== '' && (
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="search"
            value={filters.search}
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            placeholder="Filter pull requests…"
            aria-label="Filter pull requests"
            className="h-[25px] w-[180px] pl-7 pr-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)] outline-none"
          />
        </div>
      )}
    </div>
  );
};

const SegmentedChip: React.FC<{
  field: string;
  op: string;
  value: string;
  onRemove: () => void;
}> = ({ field, op, value, onRemove }) => (
  <span className="inline-flex items-center h-[24px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] overflow-hidden divide-x divide-[var(--border-subtle)]">
    <span className="px-2 text-[var(--text-secondary)]">{field}</span>
    <span className="px-1.5 text-[var(--text-muted)]">{op}</span>
    <span className="px-2 text-[var(--text-primary)] font-medium max-w-[160px] truncate">{value}</span>
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove ${field} filter`}
      className="px-2 h-full flex items-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
    >
      <X className="w-3 h-3" />
    </button>
  </span>
);
