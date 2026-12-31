import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  FolderGit2,
  Kanban,
  List,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  DisplayOptions,
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubUser,
  IssueFilterState,
  IssueNativeState,
  PriorityLevel,
  RateBudgetRecord,
  RepoRecord,
} from '../types/github';
import {
  getIssueNativeState,
  getIssuePriority,
  githubColorToHex,
  NATIVE_STATE_META,
  NATIVE_STATE_ORDER,
  PRIORITY_META,
  PRIORITY_ORDER,
} from '../utils/priority';
import { buildNestedGroupRows, getEffectiveSubIssueCounts } from '../utils/subIssues';
import { BulkActionBar } from './BulkActionBar';
import { DisplayOptionsPopover } from './DisplayOptionsPopover';
import { FilterBar, FilterMenuButton } from './FilterBar';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';
import { IssueRow } from './IssueRow';
import { LiveSyncIndicator } from './LiveSyncIndicator';

const BoardView = lazy(() =>
  import('./BoardView').then((m) => ({ default: m.BoardView }))
);

export type IssueTab = 'all' | 'active' | 'backlog' | 'closed';

interface IssueListViewProps {
  title: string;
  subtitle?: string;
  showTabs?: boolean;
  activeTab: IssueTab;
  onSelectTab: (tab: IssueTab) => void;
  issues: GitHubIssue[];
  allIssues?: GitHubIssue[];
  repos: RepoRecord[];
  showRepoPrefix: boolean;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueTypes?: GitHubIssueType[];
  issueFields?: GitHubIssueFieldDef[];
  projects?: GitHubProject[];
  projectItems?: GitHubProjectItem[];
  onOpenProject?: (projectId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  collaborators: GitHubUser[];
  filters: IssueFilterState;
  onChangeFilters: (next: IssueFilterState) => void;
  display: DisplayOptions;
  onChangeDisplay: (next: DisplayOptions) => void;
  selectedIds: string[];
  onToggleSelect: (issueId: string) => void;
  onClearSelection: () => void;
  focusedId: string | null;
  onHoverId?: (issueId: string) => void;
  onOpenIssue: (issueId: string) => void;
  onCreateIssue: (defaultState?: IssueNativeState) => void;
  onSyncNow: () => void;
  isSyncing: boolean;
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onSaveView?: (name: string) => void;
  filterMenuOpen?: boolean;
  onFilterMenuOpenChange?: (open: boolean) => void;
}

interface IssueGroup {
  key: string;
  label: string;
  icon?: React.ReactNode;
  createState?: IssueNativeState;
  items: GitHubIssue[];
}

export const IssueListView: React.FC<IssueListViewProps> = React.memo(({
  title,
  showTabs = true,
  activeTab,
  onSelectTab,
  issues,
  allIssues,
  repos,
  showRepoPrefix,
  labels,
  milestones,
  issueTypes = [],
  issueFields = [],
  projects = [],
  projectItems = [],
  onOpenProject,
  onOpenPullRequest,
  collaborators,
  filters,
  onChangeFilters,
  display,
  onChangeDisplay,
  selectedIds,
  onToggleSelect,
  onClearSelection,
  focusedId,
  onHoverId,
  onOpenIssue,
  onCreateIssue,
  onSyncNow,
  isSyncing,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
  searchInputRef,
  onSaveView,
  filterMenuOpen: controlledFilterOpen,
  onFilterMenuOpenChange,
}) => {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
  const [internalFilterOpen, setInternalFilterOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderStatus, setOlderStatus] = useState<string | null>(null);
  const [searchingGitHub, setSearchingGitHub] = useState(false);
  const [searchResultNote, setSearchResultNote] = useState<string | null>(null);
  const scrollParentRef = useRef<HTMLDivElement>(null);

  const filterOpen = controlledFilterOpen ?? internalFilterOpen;
  const setFilterOpen = useCallback(
    (next: boolean) => {
      setInternalFilterOpen(next);
      onFilterMenuOpenChange?.(next);
    },
    [onFilterMenuOpenChange]
  );

  const nonDemoRepos = useMemo(() => repos.filter((r) => !r.isDemo), [repos]);
  const incompleteRepo = useMemo(
    () => nonDemoRepos.find((r) => !r.issuesClosedComplete),
    [nonDemoRepos]
  );

  const handleLoadOlder = useCallback(async () => {
    const target = incompleteRepo ?? nonDemoRepos[0];
    if (!target || loadingOlder) return;
    setLoadingOlder(true);
    setOlderStatus(null);
    try {
      const res = await syncEngine.loadOlderIssues(target.fullName);
      setOlderStatus(
        res.loadedCount > 0
          ? `Loaded ${res.loadedCount} older closed issue${res.loadedCount === 1 ? '' : 's'}`
          : res.hasMore
            ? 'No new issues on this page'
            : 'Reached the beginning of issue history'
      );
    } finally {
      setLoadingOlder(false);
    }
  }, [incompleteRepo, nonDemoRepos, loadingOlder]);

  const handleSearchGitHub = useCallback(async () => {
    const q = filters.search.trim();
    if (q.length < 2 || searchingGitHub) return;
    setSearchingGitHub(true);
    setSearchResultNote(null);
    try {
      const repoScope = repos.length === 1 ? repos[0].fullName : 'all';
      const res = await syncEngine.searchGitHubAndHydrate({
        query: q,
        repoFullName: repoScope,
        kind: 'issue',
      });
      setSearchResultNote(
        res.hydratedCount > 0
          ? `Found ${res.totalCount} on GitHub (${res.hydratedCount} loaded locally)`
          : 'No additional matches on GitHub'
      );
    } finally {
      setSearchingGitHub(false);
    }
  }, [filters.search, repos, searchingGitHub]);

  const activeFilterCount =
    filters.statuses.length +
    filters.states.length +
    filters.types.length +
    filters.priorities.length +
    filters.labels.length +
    filters.assignees.length +
    filters.milestones.length +
    (filters.locked ? 1 : 0) +
    (filters.hasComments ? 1 : 0);

  const labelColorMap = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const milestoneMap = useMemo(() => new Map(milestones.map((m) => [m.id, m])), [milestones]);
  const priorityFieldByOwner = useMemo(() => {
    const map = new Map<string, GitHubIssueFieldDef>();
    for (const f of issueFields) {
      if (f.dataType === 'single_select' && f.name.toLowerCase() === 'priority') {
        map.set(f.ownerLogin.toLowerCase(), f);
      }
    }
    return map;
  }, [issueFields]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const issuePool = allIssues ?? issues;
  const allIssuesMap = useMemo(() => new Map(issuePool.map((i) => [i.id, i])), [issuePool]);
  const childrenByParent = useMemo(() => {
    const map = new Map<string, GitHubIssue[]>();
    for (const i of issuePool) {
      if (i.parentIssueKey) {
        const list = map.get(i.parentIssueKey) ?? [];
        list.push(i);
        map.set(i.parentIssueKey, list);
      }
    }
    return map;
  }, [issuePool]);

  const primaryProjectByIssueKey = useMemo(() => {
    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const map = new Map<string, GitHubProject>();
    for (const item of projectItems) {
      if (!map.has(item.issueKey)) {
        const proj = projectMap.get(item.projectId);
        if (proj) map.set(item.issueKey, proj);
      }
    }
    return map;
  }, [projects, projectItems]);

  const handleToggleSubIssues = useCallback((parentId: string) => {
    setExpandedParents((prev) => {
      const currentlyExpanded = prev[parentId] === true;
      const next = !currentlyExpanded;
      if (next) {
        void syncEngine.prefetchSubIssues(parentId);
      }
      return { ...prev, [parentId]: next };
    });
  }, []);

  const groups = useMemo<IssueGroup[]>(() => {
    if (display.groupBy === 'none') {
      return [{ key: 'all', label: 'Issues', items: issues }];
    }

    if (display.groupBy === 'state') {
      const buckets = new Map<IssueNativeState, GitHubIssue[]>();
      for (const issue of issues) {
        const s = getIssueNativeState(issue);
        const list = buckets.get(s);
        if (list) list.push(issue);
        else buckets.set(s, [issue]);
      }
      return NATIVE_STATE_ORDER.filter((s) => buckets.has(s)).map((s) => ({
        key: s,
        label: NATIVE_STATE_META[s].label,
        icon: <StatusIcon status={NATIVE_STATE_META[s].iconKind} size={14} />,
        createState: s,
        items: buckets.get(s)!,
      }));
    }

    if (display.groupBy === 'type') {
      const map = new Map<string, { label: string; color?: string; items: GitHubIssue[] }>();
      for (const issue of issues) {
        const key = issue.issueType?.name ?? '__none__';
        if (!map.has(key)) {
          map.set(key, {
            label: issue.issueType?.name ?? 'No type',
            color: issue.issueType?.color,
            items: [],
          });
        }
        map.get(key)!.items.push(issue);
      }
      return Array.from(map.entries()).map(([key, val]) => ({
        key,
        label: val.label,
        icon:
          key !== '__none__' ? (
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: githubColorToHex(val.color) }}
            />
          ) : undefined,
        items: val.items,
      }));
    }

    if (display.groupBy === 'priority') {
      const buckets = new Map<PriorityLevel, GitHubIssue[]>();
      for (const issue of issues) {
        const p = getIssuePriority(issue);
        const list = buckets.get(p);
        if (list) list.push(issue);
        else buckets.set(p, [issue]);
      }
      return PRIORITY_ORDER.filter((p) => buckets.has(p)).map((p: PriorityLevel) => ({
        key: `p-${p}`,
        label: PRIORITY_META[p].label,
        icon: <PriorityIcon priority={p} size={14} />,
        items: buckets.get(p)!,
      }));
    }

    if (display.groupBy === 'assignee') {
      const map = new Map<string, { label: string; icon?: React.ReactNode; items: GitHubIssue[] }>();
      for (const issue of issues) {
        const primary = issue.assignees[0];
        const key = primary ? primary.login : '__unassigned__';
        if (!map.has(key)) {
          map.set(key, {
            label: primary ? primary.name ?? primary.login : 'Unassigned',
            icon: primary ? <UserAvatar user={primary} size={16} /> : undefined,
            items: [],
          });
        }
        map.get(key)!.items.push(issue);
      }
      return Array.from(map.entries()).map(([key, val]) => ({ key, ...val }));
    }

    if (display.groupBy === 'milestone') {
      const map = new Map<string, { label: string; items: GitHubIssue[] }>();
      for (const issue of issues) {
        const ms = issue.milestoneNumber
          ? milestoneMap.get(`${issue.repoFullName}::m::${issue.milestoneNumber}`)
          : undefined;
        const key = ms ? ms.id : '__none__';
        if (!map.has(key)) {
          map.set(key, { label: ms ? ms.title : 'No milestone', items: [] });
        }
        map.get(key)!.items.push(issue);
      }
      return Array.from(map.entries()).map(([key, val]) => ({ key, ...val }));
    }

    if (display.groupBy === 'repo') {
      const buckets = new Map<string, GitHubIssue[]>();
      for (const issue of issues) {
        const list = buckets.get(issue.repoFullName);
        if (list) list.push(issue);
        else buckets.set(issue.repoFullName, [issue]);
      }
      return repos
        .filter((r) => buckets.has(r.fullName))
        .map((r) => ({
          key: r.fullName,
          label: r.fullName,
          icon: <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
          items: buckets.get(r.fullName)!,
        }));
    }

    // Group by primary label
    const byLabel = new Map<string, GitHubIssue[]>();
    for (const issue of issues) {
      const firstLabel = issue.labels[0] ?? 'No label';
      if (!byLabel.has(firstLabel)) byLabel.set(firstLabel, []);
      byLabel.get(firstLabel)!.push(issue);
    }
    return Array.from(byLabel.entries()).map(([key, items]) => ({ key, label: key, items }));
  }, [display.groupBy, issues, milestoneMap, repos]);

  const nestedGroups = useMemo(() => {
    let idx = 0;
    return groups.map((group) => {
      const rows = buildNestedGroupRows({
        groupItems: group.items,
        allIssuesMap,
        childrenByParent,
        expandedParentIds: expandedParents,
        showSubIssues: display.showSubIssues,
        groupKey: group.key,
      }).map((row) => {
        const counts = getEffectiveSubIssueCounts(row.issue, childrenByParent);
        return {
          row,
          index: idx++,
          subTotal: counts.total,
          subCompleted: counts.completed,
        };
      });
      return { group, rows };
    });
  }, [groups, allIssuesMap, childrenByParent, expandedParents, display.showSubIssues]);

  type FlatIssueListItem =
    | { kind: 'header'; key: string; group: IssueGroup }
    | {
        kind: 'row';
        key: string;
        row: ReturnType<typeof buildNestedGroupRows>[number];
        index: number;
        subTotal: number;
        subCompleted: number;
      };

  const flatIssueItems = useMemo<FlatIssueListItem[]>(() => {
    const out: FlatIssueListItem[] = [];
    for (const { group, rows } of nestedGroups) {
      if (display.groupBy !== 'none') {
        out.push({ kind: 'header', key: `hdr::${group.key}`, group });
      }
      if (!collapsedGroups[group.key]) {
        for (const r of rows) {
          out.push({
            kind: 'row',
            key: r.row.key,
            row: r.row,
            index: r.index,
            subTotal: r.subTotal,
            subCompleted: r.subCompleted,
          });
        }
      }
    }
    return out;
  }, [nestedGroups, display.groupBy, collapsedGroups]);

  const shouldVirtualize = flatIssueItems.length > 60;
  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? flatIssueItems.length : 0,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: (i) => (flatIssueItems[i]?.kind === 'header' ? 36 : 42),
    overscan: 12,
  });

  // Keep keyboard J/K focused row scrolled into view when virtualized
  useEffect(() => {
    if (!shouldVirtualize || !focusedId) return;
    const idx = flatIssueItems.findIndex(
      (item) => item.kind === 'row' && item.row.issue.id === focusedId
    );
    if (idx >= 0) {
      rowVirtualizer.scrollToIndex(idx, { align: 'auto' });
    }
  }, [focusedId, shouldVirtualize, flatIssueItems, rowVirtualizer]);

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Row 1: Minimal Page Title + "+ New issue" */}
      <header className="h-[44px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)] tracking-[-0.015em] truncate">
            {title}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{issues.length}</span>
        </div>

        <button
          type="button"
          onClick={() => onCreateIssue()}
          className="h-[28px] px-2.5 rounded-[7px] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New issue</span>
        </button>
      </header>

      {/* Row 2: Capsule Tabs + Circular Icon Controls */}
      <div className="h-[46px] px-5 flex items-center justify-between gap-3 shrink-0 bg-[var(--bg-canvas)]">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {showTabs &&
            (
              [
                ['active', 'Active'],
                ['backlog', 'Backlog'],
                ['closed', 'Closed'],
                ['all', 'All'],
              ] as [IssueTab, string][]
            ).map(([tabKey, tabLabel]) => {
              const active = activeTab === tabKey;
              return (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => onSelectTab(tabKey)}
                  className={`h-[29px] px-3 rounded-full text-[12.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                    active
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {tabLabel}
                </button>
              );
            })}
        </div>

        {/* Right Circular Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {searchOpen || filters.search ? (
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="search"
                autoFocus={searchOpen}
                value={filters.search}
                onChange={(e) => onChangeFilters({ ...filters, search: e.target.value })}
                onBlur={() => {
                  if (!filters.search.trim()) setSearchOpen(false);
                }}
                placeholder="Search issues…"
                aria-label="Filter issues"
                className="h-[29px] w-[190px] pl-8 pr-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--border-strong)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              title="Search issues (/)"
              aria-label="Search issues"
              className="w-[29px] h-[29px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          <FilterMenuButton
            open={filterOpen}
            onOpenChange={setFilterOpen}
            filters={filters}
            onChange={onChangeFilters}
            labels={labels}
            milestones={milestones}
            issueTypes={issueTypes}
            collaborators={collaborators}
            activeCount={activeFilterCount}
          />

          <DisplayOptionsPopover display={display} onChange={onChangeDisplay} />

          <button
            type="button"
            onClick={() =>
              onChangeDisplay({ ...display, layout: display.layout === 'list' ? 'board' : 'list' })
            }
            title={display.layout === 'list' ? 'Switch to Board (V)' : 'Switch to List (V)'}
            aria-label="Toggle list or board view"
            className={`w-[29px] h-[29px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
              display.layout === 'board'
                ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                : 'bg-transparent border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {display.layout === 'list' ? <Kanban className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
          </button>

          {syncRuntime && (
            <LiveSyncIndicator
              syncRuntime={syncRuntime}
              livePollingEnabled={livePollingEnabled}
              rateBudgets={rateBudgets}
              onSyncNow={onSyncNow}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}

          <button
            type="button"
            onClick={onSyncNow}
            title="Refresh from GitHub"
            aria-label="Refresh from GitHub"
            className="w-[29px] h-[29px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Active Filter Chips Strip (hidden when clean) */}
      <FilterBar
        filters={filters}
        onChange={onChangeFilters}
        labels={labels}
        milestones={milestones}
        issueTypes={issueTypes}
        collaborators={collaborators}
        searchInputRef={searchInputRef}
        onSaveView={onSaveView}
      />

      {/* Main Content: List or Kanban Board */}
      {display.layout === 'board' ? (
        <Suspense fallback={null}>
          <BoardView
            issues={issues}
            display={display}
            labelColorMap={labelColorMap}
            milestoneMap={milestoneMap}
            onOpenIssue={onOpenIssue}
            onOpenPullRequest={onOpenPullRequest}
            onCreateInStatus={onCreateIssue}
          />
        </Suspense>
      ) : (
        <div
          ref={scrollParentRef}
          role="table"
          aria-label="Issues list"
          className="flex-1 overflow-y-auto pb-16"
        >
          {issues.length === 0 ? (
            <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
              <CircleDot className="w-7 h-7 text-[var(--text-faint)]" />
              <div className="space-y-1">
                <p className="text-[13.5px] font-medium text-[var(--text-primary)]">No matching issues</p>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Try adjusting your filters or press <kbd className="kbd-key">C</kbd> to create a new issue.
                </p>
              </div>
              <div className="flex items-center gap-2 mt-1">
                {filters.search.trim().length >= 2 && nonDemoRepos.length > 0 && (
                  <button
                    type="button"
                    disabled={searchingGitHub}
                    onClick={() => void handleSearchGitHub()}
                    className="h-[30px] px-3.5 rounded-[6px] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
                  >
                    {searchingGitHub ? 'Searching GitHub…' : `Search GitHub for "${filters.search.trim()}"`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onCreateIssue()}
                  className="h-[30px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
                >
                  Create issue
                </button>
              </div>
              {searchResultNote && (
                <p className="text-[12px] text-[var(--text-muted)]">{searchResultNote}</p>
              )}
            </div>
          ) : shouldVirtualize ? (
            <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((vItem) => {
                const entry = flatIssueItems[vItem.index];
                if (!entry) return null;
                if (entry.kind === 'header') {
                  const group = entry.group;
                  const isCollapsed = Boolean(collapsedGroups[group.key]);
                  return (
                    <div
                      key={entry.key}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: vItem.size,
                        transform: `translateY(${vItem.start}px)`,
                      }}
                    >
                      <div className="sticky-group-header h-[36px] px-5 bg-[var(--bg-group)] flex items-center justify-between select-none">
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((prev) => ({
                              ...prev,
                              [group.key]: !prev[group.key],
                            }))
                          }
                          className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)] cursor-pointer"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          )}
                          {group.icon}
                          <span>{group.label}</span>
                          <span className="text-[12.5px] font-normal text-[var(--text-muted)] tabular-nums">
                            {group.items.length}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onCreateIssue(group.createState)}
                          title={`Add issue to ${group.label}`}
                          aria-label={`Add issue to ${group.label}`}
                          className="w-6 h-6 flex items-center justify-center rounded-[5px] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                }

                const { row, index, subTotal, subCompleted } = entry;
                const ownerKey = row.issue.repoFullName.split('/')[0]?.toLowerCase() ?? '';
                return (
                  <div
                    key={entry.key}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: vItem.size,
                      transform: `translateY(${vItem.start}px)`,
                    }}
                  >
                    <IssueRow
                      issue={row.issue}
                      index={index}
                      display={display}
                      showRepoPrefix={showRepoPrefix}
                      labelColorMap={labelColorMap}
                      milestoneMap={milestoneMap}
                      project={primaryProjectByIssueKey.get(row.issue.id)}
                      onOpenProject={onOpenProject}
                      onOpenPullRequest={onOpenPullRequest}
                      priorityField={priorityFieldByOwner.get(ownerKey)}
                      isSubIssue={row.isSubIssue}
                      isLastSubIssue={row.isLastSubIssue}
                      isContextParent={row.isContextParent}
                      subIssuesTotal={subTotal > 0 ? subTotal : undefined}
                      subIssuesCompleted={subTotal > 0 ? subCompleted : undefined}
                      subIssuesExpanded={expandedParents[row.issue.id] === true}
                      onToggleSubIssues={subTotal > 0 ? handleToggleSubIssues : undefined}
                      selected={selectedSet.has(row.issue.id)}
                      focused={focusedId === row.issue.id}
                      onToggleSelect={onToggleSelect}
                      onOpen={onOpenIssue}
                      onHover={onHoverId}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            nestedGroups.map(({ group, rows }) => {
              const isCollapsed = Boolean(collapsedGroups[group.key]);
              return (
                <section key={group.key}>
                  {display.groupBy !== 'none' && (
                    <div className="sticky-group-header sticky top-0 z-10 h-[36px] px-5 bg-[var(--bg-group)] flex items-center justify-between select-none">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                        }
                        className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)] cursor-pointer"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        )}
                        {group.icon}
                        <span>{group.label}</span>
                        <span className="text-[12.5px] font-normal text-[var(--text-muted)] tabular-nums">
                          {group.items.length}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onCreateIssue(group.createState)}
                        title={`Add issue to ${group.label}`}
                        aria-label={`Add issue to ${group.label}`}
                        className="w-6 h-6 flex items-center justify-center rounded-[5px] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {!isCollapsed &&
                    rows.map(({ row, index, subTotal, subCompleted }) => {
                      const ownerKey = row.issue.repoFullName.split('/')[0]?.toLowerCase() ?? '';
                      return (
                        <IssueRow
                          key={row.key}
                          issue={row.issue}
                          index={index}
                          display={display}
                          showRepoPrefix={showRepoPrefix}
                          labelColorMap={labelColorMap}
                          milestoneMap={milestoneMap}
                          project={primaryProjectByIssueKey.get(row.issue.id)}
                          onOpenProject={onOpenProject}
                          onOpenPullRequest={onOpenPullRequest}
                          priorityField={priorityFieldByOwner.get(ownerKey)}
                          isSubIssue={row.isSubIssue}
                          isLastSubIssue={row.isLastSubIssue}
                          isContextParent={row.isContextParent}
                          subIssuesTotal={subTotal > 0 ? subTotal : undefined}
                          subIssuesCompleted={subTotal > 0 ? subCompleted : undefined}
                          subIssuesExpanded={expandedParents[row.issue.id] === true}
                          onToggleSubIssues={subTotal > 0 ? handleToggleSubIssues : undefined}
                          selected={selectedSet.has(row.issue.id)}
                          focused={focusedId === row.issue.id}
                          onToggleSelect={onToggleSelect}
                          onOpen={onOpenIssue}
                          onHover={onHoverId}
                        />
                      );
                    })}
                </section>
              );
            })
          )}

          {/* Smart Windowed History Footer (Load older closed issues / Search GitHub) */}
          {nonDemoRepos.length > 0 &&
            (activeTab === 'closed' || activeTab === 'all' || filters.search.trim().length >= 2) && (
              <div className="px-5 py-4 flex items-center justify-center gap-3 flex-wrap text-[12px] text-[var(--text-muted)]">
                {(activeTab === 'closed' || activeTab === 'all') && incompleteRepo && (
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void handleLoadOlder()}
                    className="h-[28px] px-3.5 rounded-full border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer disabled:opacity-50"
                  >
                    {loadingOlder
                      ? 'Loading older issues…'
                      : `Load 100 older closed issues${repos.length > 1 ? ` (${incompleteRepo.name})` : ''}`}
                  </button>
                )}
                {filters.search.trim().length >= 2 && (
                  <button
                    type="button"
                    disabled={searchingGitHub}
                    onClick={() => void handleSearchGitHub()}
                    className="h-[28px] px-3.5 rounded-full border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer disabled:opacity-50"
                  >
                    {searchingGitHub
                      ? 'Searching GitHub…'
                      : `Search GitHub for "${filters.search.trim()}"`}
                  </button>
                )}
                {(olderStatus || searchResultNote) && (
                  <span>{searchResultNote ?? olderStatus}</span>
                )}
              </div>
            )}
        </div>
      )}

      {/* Bulk Action Dock */}
      <BulkActionBar
        selectedIds={selectedIds}
        onClear={onClearSelection}
        labels={labels}
        milestones={milestones}
        collaborators={collaborators}
      />
    </div>
  );
});

IssueListView.displayName = 'IssueListView';
