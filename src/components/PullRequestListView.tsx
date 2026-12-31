import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Lock,
  MessageSquare,
  RefreshCw,
  Search,
} from 'lucide-react';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubPullRequest,
  GitHubUser,
  RateBudgetRecord,
} from '../types/github';
import {
  applyPullRequestFilters,
  countActivePullRequestFilters,
  DEFAULT_PR_FILTERS,
  getPullRequestStateKey,
  type PrSortBy,
  type PullRequestFilterState,
} from '../utils/prFilters';
import { getIssueNativeState, NATIVE_STATE_META } from '../utils/priority';
import { formatRelativeDate } from '../utils/time';
import {
  PullRequestIcon,
  StatusIcon,
  UserAvatar,
} from './Icons';
import { LiveSyncIndicator } from './LiveSyncIndicator';
import {
  PullRequestFilterBar,
  PullRequestFilterMenuButton,
  PullRequestSortButton,
} from './PullRequestFilterBar';

export type PullRequestTab = 'open' | 'draft' | 'merged' | 'closed' | 'all';

interface PullRequestListViewProps {
  title: string;
  repoFilter: string | 'all';
  activeTab: PullRequestTab;
  onSelectTab: (tab: PullRequestTab) => void;
  pullRequests: GitHubPullRequest[];
  allIssues: GitHubIssue[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
  viewer?: GitHubUser | null;
  filters: PullRequestFilterState;
  onChangeFilters: (next: PullRequestFilterState) => void;
  sortBy: PrSortBy;
  onChangeSortBy: (next: PrSortBy) => void;
  showRepoPrefix: boolean;
  onOpenPullRequest: (prId: string) => void;
  onOpenIssue: (issueId: string) => void;
  onSyncNow: () => void;
  isSyncing: boolean;
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  filterMenuOpen?: boolean;
  onFilterMenuOpenChange?: (open: boolean) => void;
}

type PrGroupKey = 'open' | 'draft' | 'merged' | 'closed';

const PR_GROUP_META: Record<
  PrGroupKey,
  { label: string; state: GitHubPullRequest['state']; isDraft?: boolean }
> = {
  open: { label: 'Open', state: 'open', isDraft: false },
  draft: { label: 'Draft', state: 'open', isDraft: true },
  merged: { label: 'Merged', state: 'merged' },
  closed: { label: 'Closed', state: 'closed' },
};

const PR_GROUP_ORDER: PrGroupKey[] = ['open', 'draft', 'merged', 'closed'];
const VIRTUALIZE_THRESHOLD = 60;

type FlatPrItem =
  | { kind: 'header'; key: PrGroupKey; count: number }
  | { kind: 'row'; key: string; pr: GitHubPullRequest; index: number };

export const PullRequestListView: React.FC<PullRequestListViewProps> = React.memo(({
  title,
  repoFilter,
  activeTab,
  onSelectTab,
  pullRequests,
  allIssues,
  labels,
  milestones,
  collaborators,
  viewer,
  filters,
  onChangeFilters,
  sortBy,
  onChangeSortBy,
  showRepoPrefix,
  onOpenPullRequest,
  onOpenIssue,
  onSyncNow,
  isSyncing,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
  searchInputRef,
  filterMenuOpen: controlledFilterOpen,
  onFilterMenuOpenChange,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [internalFilterOpen, setInternalFilterOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);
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

  // Sync PRs quietly on entering the Pull Requests view
  useEffect(() => {
    void syncEngine.syncAllPullRequests(repoFilter, false);
  }, [repoFilter]);

  const labelColorMap = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);

  // Reverse index: `${repoFullName}!${prNumber}` -> linked GitHubIssue[]
  const linkedIssuesByPrKey = useMemo(() => {
    const map = new Map<string, GitHubIssue[]>();
    for (const issue of allIssues) {
      for (const pr of issue.linkedPullRequests ?? []) {
        const prRepo = pr.repoFullName ?? issue.repoFullName;
        const key = `${prRepo}!${pr.number}`;
        const list = map.get(key) ?? [];
        list.push(issue);
        map.set(key, list);
      }
    }
    return map;
  }, [allIssues]);

  const activeFilterCount = countActivePullRequestFilters(filters);

  const filteredPrs = useMemo(
    () =>
      applyPullRequestFilters({
        pullRequests,
        activeTab,
        filters,
        sortBy,
        linkedIssuesByPrKey,
      }),
    [pullRequests, activeTab, filters, sortBy, linkedIssuesByPrKey]
  );

  const groups = useMemo(() => {
    const buckets = new Map<PrGroupKey, GitHubPullRequest[]>();
    for (const pr of filteredPrs) {
      const k = getPullRequestStateKey(pr);
      const list = buckets.get(k);
      if (list) list.push(pr);
      else buckets.set(k, [pr]);
    }
    return PR_GROUP_ORDER.filter((k) => buckets.has(k)).map((key) => ({
      key,
      meta: PR_GROUP_META[key],
      items: buckets.get(key)!,
    }));
  }, [filteredPrs]);

  const flatItems = useMemo<FlatPrItem[]>(() => {
    const out: FlatPrItem[] = [];
    let rowIdx = 0;
    for (const g of groups) {
      out.push({ kind: 'header', key: g.key, count: g.items.length });
      if (!collapsedGroups[g.key]) {
        for (const pr of g.items) {
          out.push({ kind: 'row', key: pr.id, pr, index: rowIdx++ });
        }
      }
    }
    return out;
  }, [groups, collapsedGroups]);

  const shouldVirtualize = flatItems.length > VIRTUALIZE_THRESHOLD;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? flatItems.length : 0,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: (i) => (flatItems[i]?.kind === 'header' ? 36 : 42),
    overscan: 12,
  });

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await syncEngine.syncAllPullRequests(repoFilter, true);
      onSyncNow();
    } finally {
      setRefreshing(false);
    }
  };

  const handleLoadOlderPrs = async () => {
    const targetRepo =
      repoFilter !== 'all'
        ? repoFilter
        : pullRequests[0]?.repoFullName ?? allIssues[0]?.repoFullName;
    if (!targetRepo || loadingOlder) return;
    setLoadingOlder(true);
    setOlderStatus(null);
    try {
      const res = await syncEngine.loadOlderPullRequests(targetRepo);
      setOlderStatus(
        res.loadedCount > 0
          ? `Loaded ${res.loadedCount} older pull request${res.loadedCount === 1 ? '' : 's'}`
          : res.hasMore
            ? 'No new pull requests on this page'
            : 'Reached the beginning of pull request history'
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSearchGitHubPrs = async () => {
    const q = filters.search.trim();
    if (q.length < 2 || searchingGitHub) return;
    setSearchingGitHub(true);
    setSearchResultNote(null);
    try {
      const res = await syncEngine.searchGitHubAndHydrate({
        query: q,
        repoFullName: repoFilter,
        kind: 'pr',
      });
      setSearchResultNote(
        res.hydratedCount > 0
          ? `Found ${res.totalCount} on GitHub (${res.hydratedCount} loaded locally)`
          : 'No additional PRs found on GitHub'
      );
    } finally {
      setSearchingGitHub(false);
    }
  };

  const renderGroupHeader = (groupKey: PrGroupKey, count: number) => {
    const meta = PR_GROUP_META[groupKey];
    const isCollapsed = Boolean(collapsedGroups[groupKey]);
    return (
      <div className="sticky-group-header sticky top-0 z-10 h-[36px] px-5 bg-[var(--bg-group)] flex items-center justify-between select-none">
        <button
          type="button"
          onClick={() =>
            setCollapsedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
          }
          className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)] cursor-pointer"
        >
          {isCollapsed ? (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          )}
          <PullRequestIcon state={meta.state} isDraft={meta.isDraft} size={14} />
          <span>{meta.label}</span>
          <span className="text-[12.5px] font-normal text-[var(--text-muted)] tabular-nums">
            {count}
          </span>
        </button>
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Row 1: Page Title */}
      <header className="h-[44px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)] tracking-[-0.015em] truncate">
            {title}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
            {filteredPrs.length}
          </span>
        </div>

        {repoFilter !== 'all' && (
          <a
            href={`https://github.com/${repoFilter}/pulls`}
            target="_blank"
            rel="noopener noreferrer"
            className="h-[28px] px-2.5 rounded-[7px] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 shrink-0"
          >
            <span>Open on GitHub</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </header>

      {/* Row 2: Capsule Tabs + Search + Filter + Sort + Sync Controls */}
      <div className="h-[46px] px-5 flex items-center justify-between gap-3 shrink-0 bg-[var(--bg-canvas)]">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {(
            [
              ['open', 'Open'],
              ['draft', 'Draft'],
              ['merged', 'Merged'],
              ['closed', 'Closed'],
              ['all', 'All'],
            ] as [PullRequestTab, string][]
          ).map(([tabKey, tabLabel]) => {
            const active = filters.states.length === 0 && activeTab === tabKey;
            return (
              <button
                key={tabKey}
                type="button"
                onClick={() => {
                  if (filters.states.length > 0) {
                    onChangeFilters({ ...filters, states: [] });
                  }
                  onSelectTab(tabKey);
                }}
                className={`h-[29px] px-3 rounded-full text-[12.5px] font-medium cursor-pointer shrink-0 ${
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
                placeholder="Filter pull requests…"
                aria-label="Filter pull requests"
                className="h-[29px] w-[200px] pl-8 pr-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--border-strong)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              title="Search pull requests (/)"
              aria-label="Search pull requests"
              className="w-[29px] h-[29px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          <PullRequestFilterMenuButton
            open={filterOpen}
            onOpenChange={setFilterOpen}
            filters={filters}
            onChange={onChangeFilters}
            pullRequests={pullRequests}
            labels={labels}
            milestones={milestones}
            collaborators={collaborators}
            viewer={viewer}
            activeCount={activeFilterCount}
          />

          <PullRequestSortButton sortBy={sortBy} onChange={onChangeSortBy} />

          {syncRuntime && (
            <LiveSyncIndicator
              syncRuntime={syncRuntime}
              livePollingEnabled={livePollingEnabled}
              rateBudgets={rateBudgets}
              onSyncNow={() => void handleManualRefresh()}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}

          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            title="Refresh pull requests from GitHub"
            aria-label="Refresh pull requests"
            className="w-[29px] h-[29px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                isSyncing || refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {/* Active Filter Chips Strip */}
      <PullRequestFilterBar
        filters={filters}
        onChange={onChangeFilters}
        milestones={milestones}
        searchInputRef={searchInputRef}
      />

      {/* Main List (automatically virtualized when > 60 rows) */}
      <div
        ref={scrollParentRef}
        role="table"
        aria-label="Pull requests list"
        className="flex-1 overflow-y-auto pb-16"
      >
        {filteredPrs.length === 0 ? (
          <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
            <GitPullRequest className="w-7 h-7 text-[var(--text-faint)]" />
            {syncRuntime?.pullsAccessError === 'forbidden' && pullRequests.length === 0 ? (
              <div className="space-y-2 max-w-[380px]">
                <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                  Pull requests permission required
                </p>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Grant <strong>Pull requests (Read-only)</strong> on your GitHub App installation to view pull requests here, then refresh.
                </p>
                <button
                  type="button"
                  onClick={() => void handleManualRefresh()}
                  className="mt-1 h-[30px] px-3.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
                >
                  Retry sync
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                  No matching pull requests
                </p>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  {activeFilterCount > 0 || filters.search.trim()
                    ? 'Try adjusting or clearing your active filters.'
                    : 'Try switching tabs or refreshing from GitHub.'}
                </p>
                {(activeFilterCount > 0 || filters.search.trim()) && (
                  <button
                    type="button"
                    onClick={() => onChangeFilters(DEFAULT_PR_FILTERS)}
                    className="mt-1 h-[28px] px-3 rounded-full border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            )}
          </div>
        ) : shouldVirtualize ? (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vItem) => {
              const entry = flatItems[vItem.index];
              if (!entry) return null;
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
                  {entry.kind === 'header' ? (
                    renderGroupHeader(entry.key, entry.count)
                  ) : (
                    <PullRequestRow
                      pr={entry.pr}
                      index={entry.index}
                      showRepoPrefix={showRepoPrefix}
                      linkedIssues={linkedIssuesByPrKey.get(entry.pr.id)}
                      labelColorMap={labelColorMap}
                      onOpenPullRequest={onOpenPullRequest}
                      onOpenIssue={onOpenIssue}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          groups.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.key]);
            return (
              <section key={group.key}>
                {renderGroupHeader(group.key, group.items.length)}
                {!isCollapsed &&
                  group.items.map((pr, rowIdx) => (
                    <PullRequestRow
                      key={pr.id}
                      pr={pr}
                      index={rowIdx}
                      showRepoPrefix={showRepoPrefix}
                      linkedIssues={linkedIssuesByPrKey.get(pr.id)}
                      labelColorMap={labelColorMap}
                      onOpenPullRequest={onOpenPullRequest}
                      onOpenIssue={onOpenIssue}
                    />
                  ))}
              </section>
            );
          })
        )}

        {/* On-demand older PRs / GitHub Search footer */}
        {(activeTab === 'merged' ||
          activeTab === 'closed' ||
          activeTab === 'all' ||
          filters.search.trim().length >= 2) && (
          <div className="px-5 py-4 flex items-center justify-center gap-3 flex-wrap text-[12px] text-[var(--text-muted)]">
            {(activeTab === 'merged' || activeTab === 'closed' || activeTab === 'all') && (
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => void handleLoadOlderPrs()}
                className="h-[28px] px-3.5 rounded-full border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer disabled:opacity-50"
              >
                {loadingOlder ? 'Loading older PRs…' : 'Load 100 older pull requests'}
              </button>
            )}
            {filters.search.trim().length >= 2 && (
              <button
                type="button"
                disabled={searchingGitHub}
                onClick={() => void handleSearchGitHubPrs()}
                className="h-[28px] px-3.5 rounded-full border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer disabled:opacity-50"
              >
                {searchingGitHub
                  ? 'Searching GitHub…'
                  : `Search GitHub PRs for "${filters.search.trim()}"`}
              </button>
            )}
            {(olderStatus || searchResultNote) && (
              <span>{searchResultNote ?? olderStatus}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

PullRequestListView.displayName = 'PullRequestListView';

interface PullRequestRowProps {
  pr: GitHubPullRequest;
  index: number;
  showRepoPrefix: boolean;
  linkedIssues?: GitHubIssue[];
  labelColorMap: Map<string, GitHubLabel>;
  onOpenPullRequest: (prId: string) => void;
  onOpenIssue: (issueId: string) => void;
}

const PullRequestRow: React.FC<PullRequestRowProps> = React.memo(
  ({
    pr,
    index,
    showRepoPrefix,
    linkedIssues,
    labelColorMap,
    onOpenPullRequest,
    onOpenIssue,
  }) => {
    const repoShort = pr.repoFullName.split('/')[1] ?? pr.repoFullName;
    const totalComments = (pr.commentsCount ?? 0) + (pr.reviewCommentsCount ?? 0);

    return (
      <div
        role="row"
        tabIndex={0}
        onMouseEnter={() => syncEngine.schedulePullRequestPrefetch(pr.id)}
        onMouseLeave={() => syncEngine.cancelPrefetch(pr.id)}
        onClick={() => {
          syncEngine.cancelPrefetch();
          onOpenPullRequest(pr.id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            syncEngine.cancelPrefetch();
            onOpenPullRequest(pr.id);
          }
        }}
        className={`group relative flex items-center gap-2.5 h-[42px] px-5 cursor-pointer select-none hover:bg-[var(--bg-hover)] ${
          index >= 25 ? 'issue-row-deferred' : ''
        }`}
      >
        {/* PR #ID */}
        <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0 min-w-[44px] flex items-center gap-1">
          {showRepoPrefix && <span className="text-[var(--text-faint)]">{repoShort}</span>}
          <span>#{pr.number}</span>
        </span>

        {/* PR State Icon */}
        <span className="w-5 h-5 flex items-center justify-center shrink-0">
          <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={14} />
        </span>

        {/* Title */}
        <span className="flex-1 min-w-0 flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium tracking-[-0.005em] text-[var(--text-primary)]">
            {pr.title}
          </span>
          {pr.locked && <Lock className="w-3 h-3 text-[var(--text-muted)] shrink-0" />}
        </span>

        {/* Right Metadata Cluster */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Linked Issues */}
          {linkedIssues && linkedIssues.length > 0 && (
            <div className="hidden sm:flex items-center gap-1">
              {linkedIssues.slice(0, 2).map((iss) => (
                <button
                  key={iss.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenIssue(iss.id);
                  }}
                  title={`Linked issue #${iss.number}: ${iss.title}`}
                  className="inline-flex items-center gap-1 h-[23px] px-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] hover:border-[var(--border-strong)] text-[11.5px] font-mono-tabular text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <StatusIcon
                    status={NATIVE_STATE_META[getIssueNativeState(iss)].iconKind}
                    size={11.5}
                  />
                  <span>#{iss.number}</span>
                </button>
              ))}
            </div>
          )}

          {/* Branch pill */}
          {pr.headRef && (
            <span
              title={`${pr.headRef} → ${pr.baseRef}`}
              className="hidden xl:inline-flex items-center gap-1 h-[23px] px-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11px] font-mono-tabular text-[var(--text-muted)] max-w-[165px]"
            >
              <GitBranch className="w-3 h-3 shrink-0" />
              <span className="truncate">{pr.headRef}</span>
            </span>
          )}

          {/* Labels */}
          {pr.labels.length > 0 && (
            <div className="hidden md:flex items-center gap-1.5">
              {pr.labels.slice(0, 2).map((labelName) => {
                const meta = labelColorMap.get(
                  `${pr.repoFullName}::${labelName.toLowerCase()}`
                );
                return (
                  <span
                    key={labelName}
                    className="inline-flex items-center gap-1.5 h-[23px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] max-w-[115px]"
                  >
                    <span
                      className="w-[6.5px] h-[6.5px] rounded-full shrink-0"
                      style={{ backgroundColor: `#${meta?.color ?? '6e7bf2'}` }}
                    />
                    <span className="truncate">{labelName}</span>
                  </span>
                );
              })}
            </div>
          )}

          {/* Comment count */}
          {totalComments > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] tabular-nums">
              <MessageSquare className="w-3 h-3" />
              <span>{totalComments}</span>
            </span>
          )}

          {/* Author + Assignees (overlapping when distinct, deduplicated when author is self-assigned) */}
          {(() => {
            const authorLogin = pr.user.login.toLowerCase();
            const isSelfAssigned = pr.assignees.some(
              (a) => a.login.toLowerCase() === authorLogin
            );
            const otherAssignees = pr.assignees.filter(
              (a) => a.login.toLowerCase() !== authorLogin
            );
            const shownAssignees = otherAssignees.slice(0, 2);
            const extraCount = otherAssignees.length - shownAssignees.length;
            const authorTitle = isSelfAssigned
              ? `Author & Assignee: @${pr.user.login}`
              : `Author: @${pr.user.login}`;

            return (
              <div className="min-w-[26px] flex items-center justify-end shrink-0 ml-0.5">
                <div className="flex items-center -space-x-1.5">
                  <UserAvatar
                    user={pr.user}
                    size={20}
                    title={authorTitle}
                    className="ring-[var(--bg-canvas)]"
                  />
                  {shownAssignees.map((assignee) => (
                    <UserAvatar
                      key={assignee.login}
                      user={assignee}
                      size={20}
                      title={`Assigned to: @${assignee.login}`}
                      className="ring-[var(--bg-canvas)]"
                    />
                  ))}
                  {extraCount > 0 && (
                    <span
                      title={otherAssignees
                        .slice(2)
                        .map((a) => `Assigned to: @${a.login}`)
                        .join(', ')}
                      style={{ width: 20, height: 20, fontSize: 9 }}
                      className="inline-flex items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] ring-1 ring-[var(--bg-canvas)] font-medium"
                    >
                      +{extraCount}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Updated Date */}
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums min-w-[46px] text-right shrink-0">
            {formatRelativeDate(pr.updated_at)}
          </span>
        </div>
      </div>
    );
  }
);

PullRequestRow.displayName = 'PullRequestRow';
