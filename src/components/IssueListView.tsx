import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  FolderGit2,
  Kanban,
  Layers,
  List,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type {
  DisplayOptions,
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubUser,
  IssueFilterState,
  PriorityLevel,
  RepoRecord,
  WorkflowStatus,
} from '../types/github';
import {
  getIssuePriority,
  getIssueWorkflowStatus,
  PRIORITY_META,
  PRIORITY_ORDER,
  WORKFLOW_STATUS_META,
  WORKFLOW_STATUS_ORDER,
} from '../utils/priority';
import { BoardView } from './BoardView';
import { BulkActionBar } from './BulkActionBar';
import { DisplayOptionsPopover } from './DisplayOptionsPopover';
import { FilterBar } from './FilterBar';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';
import { IssueRow } from './IssueRow';

export type IssueTab = 'all' | 'active' | 'backlog' | 'triage' | 'closed';

interface IssueListViewProps {
  title: string;
  subtitle?: string;
  showTabs?: boolean;
  activeTab: IssueTab;
  onSelectTab: (tab: IssueTab) => void;
  issues: GitHubIssue[];
  repos: RepoRecord[];
  showRepoPrefix: boolean;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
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
  onCreateIssue: (defaultStatus?: WorkflowStatus) => void;
  onSyncNow: () => void;
  isSyncing: boolean;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onSaveView?: (name: string) => void;
}

interface IssueGroup {
  key: string;
  label: string;
  icon?: React.ReactNode;
  createStatus?: WorkflowStatus;
  items: GitHubIssue[];
}

export const IssueListView: React.FC<IssueListViewProps> = ({
  title,
  showTabs = true,
  activeTab,
  onSelectTab,
  issues,
  repos,
  showRepoPrefix,
  labels,
  milestones,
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
  searchInputRef,
  onSaveView,
}) => {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const labelColorMap = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const milestoneMap = useMemo(() => new Map(milestones.map((m) => [m.id, m])), [milestones]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const groups = useMemo<IssueGroup[]>(() => {
    if (display.groupBy === 'none') {
      return [{ key: 'all', label: 'Issues', items: issues }];
    }

    if (display.groupBy === 'status') {
      return WORKFLOW_STATUS_ORDER.map((status) => ({
        key: status,
        label: WORKFLOW_STATUS_META[status].label,
        icon: <StatusIcon status={status} size={14} />,
        createStatus: status,
        items: issues.filter((i) => getIssueWorkflowStatus(i) === status),
      })).filter((g) => g.items.length > 0);
    }

    if (display.groupBy === 'state') {
      const open = issues.filter((i) => i.state === 'open');
      const completed = issues.filter((i) => i.state === 'closed' && i.state_reason !== 'not_planned');
      const notPlanned = issues.filter((i) => i.state === 'closed' && i.state_reason === 'not_planned');
      return [
        { key: 'open', label: 'Open', icon: <StatusIcon status="todo" size={14} />, createStatus: 'todo' as WorkflowStatus, items: open },
        { key: 'completed', label: 'Closed (Completed)', icon: <StatusIcon status="done" size={14} />, createStatus: 'done' as WorkflowStatus, items: completed },
        { key: 'not_planned', label: 'Closed (Not Planned)', icon: <StatusIcon status="canceled" size={14} />, createStatus: 'canceled' as WorkflowStatus, items: notPlanned },
      ].filter((g) => g.items.length > 0);
    }

    if (display.groupBy === 'priority') {
      return PRIORITY_ORDER.map((p: PriorityLevel) => ({
        key: `p-${p}`,
        label: PRIORITY_META[p].label,
        icon: <PriorityIcon priority={p} size={14} />,
        items: issues.filter((i) => getIssuePriority(i.labels) === p),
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
      const firstLabel = issue.labels.find((l) => !l.startsWith('status:') && !l.startsWith('priority:')) ?? 'No label';
      if (!byLabel.has(firstLabel)) byLabel.set(firstLabel, []);
      byLabel.get(firstLabel)!.push(issue);
    }
    return Array.from(byLabel.entries()).map(([key, items]) => ({ key, label: key, items }));
  }, [display.groupBy, issues, milestoneMap, repos]);

  let runningRowIdx = 0;

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Top Header & View Tabs */}
      <header className="h-[44px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto">
          <div className="flex items-center gap-2 shrink-0 mr-1">
            <Layers className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
            <h1 className="text-[13.5px] font-semibold text-[var(--text-primary)] tracking-[-0.01em] truncate">
              {title}
            </h1>
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{issues.length}</span>
          </div>

          {showTabs && (
            <div className="flex items-center gap-1 shrink-0">
              {(
                [
                  ['all', 'All issues'],
                  ['active', 'Active'],
                  ['backlog', 'Backlog'],
                  ['triage', 'Triage'],
                  ['closed', 'Closed'],
                ] as [IssueTab, string][]
              ).map(([tabKey, tabLabel]) => {
                const active = activeTab === tabKey;
                return (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => onSelectTab(tabKey)}
                    className={`h-[25px] px-2.5 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer border ${
                      active
                        ? 'bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-primary)]'
                        : 'bg-transparent border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {tabLabel}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Controls: Sync, Layout Quick Switch, Display Popover */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onSyncNow}
            title="Sync with GitHub (ETag delta poll)"
            aria-label="Sync with GitHub"
            className="w-[26px] h-[26px] flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>

          <div className="hidden sm:flex items-center p-0.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => onChangeDisplay({ ...display, layout: 'list' })}
              title="List view (V)"
              aria-label="List layout"
              className={`w-[24px] h-[21px] flex items-center justify-center rounded-[4px] cursor-pointer ${
                display.layout === 'list'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onChangeDisplay({ ...display, layout: 'board' })}
              title="Board view (V)"
              aria-label="Board layout"
              className={`w-[24px] h-[21px] flex items-center justify-center rounded-[4px] cursor-pointer ${
                display.layout === 'board'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Kanban className="w-3.5 h-3.5" />
            </button>
          </div>

          <DisplayOptionsPopover display={display} onChange={onChangeDisplay} />
        </div>
      </header>

      {/* Filter Bar */}
      <FilterBar
        filters={filters}
        onChange={onChangeFilters}
        labels={labels}
        milestones={milestones}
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
          onCreateInStatus={(status) => onCreateIssue(status)}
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
                    <div className="sticky top-0 z-10 h-[34px] px-4 bg-[var(--bg-group)] border-b border-[var(--border-subtle)] flex items-center justify-between select-none">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                        }
                        className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        )}
                        {group.icon}
                        <span>{group.label}</span>
                        <span className="text-[12px] font-normal text-[var(--text-muted)] tabular-nums">
                          {group.items.length}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onCreateIssue(group.createStatus)}
                        title={`Add issue to ${group.label}`}
                        aria-label={`Add issue to ${group.label}`}
                        className="w-6 h-6 flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {!isCollapsed &&
                    group.items.map((issue) => {
                      const idx = runningRowIdx++;
                      return (
                        <IssueRow
                          key={issue.id}
                          issue={issue}
                          index={idx}
                          display={display}
                          showRepoPrefix={showRepoPrefix}
                          labelColorMap={labelColorMap}
                          milestoneMap={milestoneMap}
                          selected={selectedSet.has(issue.id)}
                          focused={focusedId === issue.id}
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
