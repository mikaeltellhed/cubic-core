import React, { useMemo, useState } from 'react';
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
import { BoardView } from './BoardView';
import { BulkActionBar } from './BulkActionBar';
import { DisplayOptionsPopover } from './DisplayOptionsPopover';
import { FilterBar, FilterMenuButton } from './FilterBar';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';
import { IssueRow } from './IssueRow';
import { LiveSyncIndicator } from './LiveSyncIndicator';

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
  onFocusId: (issueId: string) => void;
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

export const IssueListView: React.FC<IssueListViewProps> = ({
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
  onFocusId,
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

  const filterOpen = controlledFilterOpen ?? internalFilterOpen;
  const setFilterOpen = (next: boolean) => {
    setInternalFilterOpen(next);
    onFilterMenuOpenChange?.(next);
  };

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

  const handleToggleSubIssues = (parentId: string) => {
    setExpandedParents((prev) => {
      const currentlyExpanded = prev[parentId] === true;
      const next = !currentlyExpanded;
      if (next) {
        void syncEngine.prefetchSubIssues(parentId);
      }
      return { ...prev, [parentId]: next };
    });
  };

  const groups = useMemo<IssueGroup[]>(() => {
    if (display.groupBy === 'none') {
      return [{ key: 'all', label: 'Issues', items: issues }];
    }

    if (display.groupBy === 'state') {
      return NATIVE_STATE_ORDER.map((s) => ({
        key: s,
        label: NATIVE_STATE_META[s].label,
        icon: <StatusIcon status={NATIVE_STATE_META[s].iconKind} size={14} />,
        createState: s,
        items: issues.filter((i) => getIssueNativeState(i) === s),
      })).filter((g) => g.items.length > 0);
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
      return PRIORITY_ORDER.map((p: PriorityLevel) => ({
        key: `p-${p}`,
        label: PRIORITY_META[p].label,
        icon: <PriorityIcon priority={p} size={14} />,
        items: issues.filter((i) => getIssuePriority(i) === p),
      })).filter((g) => g.items.length > 0);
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
      return repos
        .map((r) => ({
          key: r.fullName,
          label: r.fullName,
          icon: <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
          items: issues.filter((i) => i.repoFullName === r.fullName),
        }))
        .filter((g) => g.items.length > 0);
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

  let runningRowIdx = 0;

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
        <BoardView
          issues={issues}
          display={display}
          labelColorMap={labelColorMap}
          milestoneMap={milestoneMap}
          onOpenIssue={onOpenIssue}
          onOpenPullRequest={onOpenPullRequest}
          onCreateInStatus={(state) => onCreateIssue(state)}
        />
      ) : (
        <div role="table" aria-label="Issues list" className="flex-1 overflow-y-auto pb-16">
          {issues.length === 0 ? (
            <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
              <CircleDot className="w-7 h-7 text-[var(--text-faint)]" />
              <div className="space-y-1">
                <p className="text-[13.5px] font-medium text-[var(--text-primary)]">No matching issues</p>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Try adjusting your filters or press <kbd className="kbd-key">C</kbd> to create a new issue.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onCreateIssue()}
                className="mt-1 h-[30px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
              >
                Create issue
              </button>
            </div>
          ) : (
            groups.map((group) => {
              const isCollapsed = Boolean(collapsedGroups[group.key]);
              return (
                <section key={group.key}>
                  {display.groupBy !== 'none' && (
                    <div className="sticky top-0 z-10 h-[36px] px-5 bg-[var(--bg-group)] flex items-center justify-between select-none">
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
                    buildNestedGroupRows({
                      groupItems: group.items,
                      allIssuesMap,
                      childrenByParent,
                      expandedParentIds: expandedParents,
                      showSubIssues: display.showSubIssues,
                      groupKey: group.key,
                    }).map((row) => {
                      const idx = runningRowIdx++;
                      const counts = getEffectiveSubIssueCounts(row.issue, childrenByParent);
                      const ownerKey = row.issue.repoFullName.split('/')[0]?.toLowerCase() ?? '';
                      return (
                        <IssueRow
                          key={row.key}
                          issue={row.issue}
                          index={idx}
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
                          subIssueCounts={counts.total > 0 ? counts : undefined}
                          subIssuesExpanded={expandedParents[row.issue.id] === true}
                          onToggleSubIssues={counts.total > 0 ? handleToggleSubIssues : undefined}
                          selected={selectedSet.has(row.issue.id)}
                          focused={focusedId === row.issue.id}
                          onToggleSelect={onToggleSelect}
                          onOpen={onOpenIssue}
                          onFocus={onFocusId}
                        />
                      );
                    })}
                </section>
              );
            })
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
};
