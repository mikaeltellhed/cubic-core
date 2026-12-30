import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Diamond,
  Edit3,
  ExternalLink,
  FolderGit2,
  Kanban,
  Link2,
  List,
  MessageSquare,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCircle2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  DisplayOptions,
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubUser,
  IssueNativeState,
  RateBudgetRecord,
} from '../types/github';
import {
  getIssueNativeState,
  NATIVE_STATE_META,
  NATIVE_STATE_ORDER,
} from '../utils/priority';
import { buildMilestoneShareUrl } from '../utils/router';
import { buildNestedGroupRows, getEffectiveSubIssueCounts } from '../utils/subIssues';
import { formatDueDate, formatRelativeDate } from '../utils/time';
import { AnchoredPopover } from './AnchoredPopover';
import { ConfirmModal } from './ConfirmModal';
import {
  AvatarStack,
  ProgressRing,
  StatusIcon,
  SubIssueProgressPill,
  UserAvatar,
} from './Icons';
import { IssueRow } from './IssueRow';
import { LiveSyncIndicator } from './LiveSyncIndicator';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SelectMenu } from './SelectMenu';

interface MilestoneDetailViewProps {
  milestone: GitHubMilestone;
  allIssues: GitHubIssue[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueFields?: GitHubIssueFieldDef[];
  projects?: GitHubProject[];
  projectItems?: GitHubProjectItem[];
  display: DisplayOptions;
  onChangeDisplay: (next: DisplayOptions) => void;
  onBack: () => void;
  onOpenIssue: (issueId: string) => void;
  onOpenProject?: (projectId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  onCreateIssueInMilestone: (opts: {
    repoFullName: string;
    milestoneNumber: number;
    nativeState?: IssueNativeState;
  }) => void;
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
}

function toDateInputValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export const MilestoneDetailView: React.FC<MilestoneDetailViewProps> = ({
  milestone,
  allIssues,
  labels,
  milestones,
  issueFields = [],
  projects = [],
  projectItems = [],
  display,
  onChangeDisplay,
  onBack,
  onOpenIssue,
  onOpenProject,
  onOpenPullRequest,
  onCreateIssueInMilestone,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
}) => {
  const [activeTab, setActiveTab] = useState<'overview' | 'activity' | 'issues'>('issues');
  const [panelOpen, setPanelOpen] = useState(true);
  const [propsOpen, setPropsOpen] = useState(true);
  const [progressOpen, setProgressOpen] = useState(true);
  const [breakdownTab, setBreakdownTab] = useState<'assignees' | 'labels'>('assignees');
  const [assigneeFilter, setAssigneeFilter] = useState<string | null>(null);
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
  const [draggedIssueId, setDraggedIssueId] = useState<string | null>(null);
  const [dragOverGroupKey, setDragOverGroupKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Overview editing state
  const [editingOverview, setEditingOverview] = useState(false);
  const [overviewEditTab, setOverviewEditTab] = useState<'write' | 'preview'>('write');
  const [titleDraft, setTitleDraft] = useState(milestone.title);
  const [descDraft, setDescDraft] = useState(milestone.description);
  const [dueDraft, setDueDraft] = useState(toDateInputValue(milestone.due_on));

  // Confirm dialogs
  const [confirmAction, setConfirmAction] = useState<'close' | 'delete' | null>(null);

  // Add existing issue popover
  const [addExistingOpen, setAddExistingOpen] = useState(false);
  const [addExistingQuery, setAddExistingQuery] = useState('');
  const addExistingBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const unwatch = syncEngine.watchMilestone(milestone.id, activeTab === 'activity');
    return unwatch;
  }, [milestone.id, activeTab]);

  useEffect(() => {
    setAssigneeFilter(null);
    setLabelFilter(null);
    setEditingOverview(false);
    setTitleDraft(milestone.title);
    setDescDraft(milestone.description);
    setDueDraft(toDateInputValue(milestone.due_on));
    void syncEngine.syncAllMetadata(milestone.repoFullName);
  }, [milestone.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const allIssuesMap = useMemo(() => new Map(allIssues.map((i) => [i.id, i])), [allIssues]);
  const labelColorMap = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const milestoneMap = useMemo(() => new Map(milestones.map((m) => [m.id, m])), [milestones]);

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

  const childrenByParent = useMemo(() => {
    const map = new Map<string, GitHubIssue[]>();
    for (const issue of allIssues) {
      if (issue.parentIssueKey) {
        const list = map.get(issue.parentIssueKey) ?? [];
        list.push(issue);
        map.set(issue.parentIssueKey, list);
      }
    }
    return map;
  }, [allIssues]);

  // All issues belonging to this milestone
  const milestoneIssues = useMemo(
    () =>
      allIssues.filter(
        (i) =>
          i.repoFullName.toLowerCase() === milestone.repoFullName.toLowerCase() &&
          i.milestoneNumber === milestone.number
      ),
    [allIssues, milestone.repoFullName, milestone.number]
  );

  const milestoneIssueKeys = useMemo(
    () => new Set(milestoneIssues.map((i) => i.id)),
    [milestoneIssues]
  );

  const milestoneIssueKeySignature = useMemo(
    () => Array.from(milestoneIssueKeys).sort().join(','),
    [milestoneIssueKeys]
  );

  // Poll comments & timeline for recent issues when viewing the Milestone Activity tab
  useEffect(() => {
    if (activeTab !== 'activity' || milestoneIssues.length === 0) return;
    const recentIds = [...milestoneIssues]
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((i) => i.id);
    void syncEngine.pollActivityForIssues(recentIds);
  }, [activeTab, milestone.id, milestoneIssueKeySignature]); // eslint-disable-line react-hooks/exhaustive-deps

  // Activity feed: comments + timeline events scoped strictly to milestone issues and active tab
  const repoComments = useLiveQuery(
    async () => {
      if (activeTab !== 'activity' || milestoneIssueKeys.size === 0) return [];
      return db.comments.where('issueKey').anyOf(Array.from(milestoneIssueKeys)).toArray();
    },
    [activeTab, milestone.id, milestoneIssueKeySignature]
  );
  const repoTimeline = useLiveQuery(
    async () => {
      if (activeTab !== 'activity' || milestoneIssueKeys.size === 0) return [];
      return db.timeline.where('issueKey').anyOf(Array.from(milestoneIssueKeys)).toArray();
    },
    [activeTab, milestone.id, milestoneIssueKeySignature]
  );

  const activityItems = useMemo(() => {
    type ActivityEntry = {
      id: string;
      at: string;
      actor: GitHubUser;
      issue: GitHubIssue;
      kind: 'opened' | 'closed' | 'comment' | 'event';
      summary: string;
      body?: string;
    };

    const entries: ActivityEntry[] = [];
    for (const issue of milestoneIssues) {
      entries.push({
        id: `open:${issue.id}`,
        at: issue.created_at,
        actor: issue.user,
        issue,
        kind: 'opened',
        summary: `opened #${issue.number}`,
      });
      if (issue.state === 'closed' && issue.closed_at) {
        entries.push({
          id: `close:${issue.id}`,
          at: issue.closed_at,
          actor: issue.user,
          issue,
          kind: 'closed',
          summary: `closed #${issue.number}`,
        });
      }
    }

    for (const c of repoComments ?? []) {
      if (!milestoneIssueKeys.has(c.issueKey)) continue;
      const issue = allIssuesMap.get(c.issueKey);
      if (!issue) continue;
      entries.push({
        id: `c:${c.id}`,
        at: c.created_at,
        actor: c.user,
        issue,
        kind: 'comment',
        summary: `commented on #${issue.number}`,
        body: c.body,
      });
    }

    for (const ev of repoTimeline ?? []) {
      if (!milestoneIssueKeys.has(ev.issueKey)) continue;
      if (ev.event === 'commented') continue;
      const issue = allIssuesMap.get(ev.issueKey);
      if (!issue) continue;
      let summary = `${ev.event.replace(/_/g, ' ')} on #${issue.number}`;
      if (ev.event === 'labeled' && ev.label) summary = `added label "${ev.label.name}" on #${issue.number}`;
      else if (ev.event === 'unlabeled' && ev.label) summary = `removed label "${ev.label.name}" on #${issue.number}`;
      else if (ev.event === 'assigned' && ev.assignee)
        summary = `assigned @${ev.assignee.login} on #${issue.number}`;
      else if (ev.event === 'milestoned' && ev.milestone)
        summary = `added #${issue.number} to milestone`;
      else if (ev.event === 'reopened') summary = `reopened #${issue.number}`;
      else if (ev.event === 'closed') summary = `closed #${issue.number}`;

      entries.push({
        id: `ev:${ev.id}`,
        at: ev.created_at,
        actor: ev.actor,
        issue,
        kind: 'event',
        summary,
      });
    }

    entries.sort((a, b) => b.at.localeCompare(a.at));
    return entries.slice(0, 80);
  }, [milestoneIssues, repoComments, repoTimeline, milestoneIssueKeys, allIssuesMap]);

  // Live Scope / Completed / Assignees / Labels breakdown
  const progressStats = useMemo(() => {
    const openCount =
      milestoneIssues.length > 0
        ? milestoneIssues.filter((i) => i.state === 'open').length
        : milestone.open_issues;
    const completed =
      milestoneIssues.length > 0
        ? milestoneIssues.filter((i) => i.state === 'closed').length
        : milestone.closed_issues;
    const scope = openCount + completed;

    const assigneeMap = new Map<string, { user: GitHubUser | null; count: number; completed: number }>();
    const labelMap = new Map<string, { name: string; color: string; count: number; completed: number }>();

    for (const issue of milestoneIssues) {
      const isDone = issue.state === 'closed';

      if (issue.assignees.length === 0) {
        const cur = assigneeMap.get('__unassigned__') ?? { user: null, count: 0, completed: 0 };
        cur.count += 1;
        if (isDone) cur.completed += 1;
        assigneeMap.set('__unassigned__', cur);
      } else {
        for (const a of issue.assignees) {
          const cur = assigneeMap.get(a.login) ?? { user: a, count: 0, completed: 0 };
          cur.count += 1;
          if (isDone) cur.completed += 1;
          assigneeMap.set(a.login, cur);
        }
      }

      for (const lbl of issue.labels) {
        const key = lbl.toLowerCase();
        const meta = labelColorMap.get(`${issue.repoFullName}::${key}`);
        const cur = labelMap.get(key) ?? {
          name: lbl,
          color: meta?.color ?? '6e7bf2',
          count: 0,
          completed: 0,
        };
        cur.count += 1;
        if (isDone) cur.completed += 1;
        labelMap.set(key, cur);
      }
    }

    const assignees = Array.from(assigneeMap.entries())
      .map(([key, val]) => ({ key, ...val }))
      .sort((a, b) => b.count - a.count);

    const labelBreakdown = Array.from(labelMap.values()).sort((a, b) => b.count - a.count);

    return {
      scope,
      openCount,
      completed,
      percent: scope > 0 ? Math.round((completed / scope) * 100) : 0,
      assignees,
      labels: labelBreakdown,
    };
  }, [milestoneIssues, milestone.open_issues, milestone.closed_issues, labelColorMap]);

  // Apply local search + breakdown filter
  const filteredIssues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return milestoneIssues.filter((issue) => {
      if (assigneeFilter) {
        if (assigneeFilter === '__unassigned__') {
          if (issue.assignees.length > 0) return false;
        } else if (!issue.assignees.some((a) => a.login === assigneeFilter)) {
          return false;
        }
      }
      if (labelFilter && !issue.labels.some((l) => l.toLowerCase() === labelFilter.toLowerCase())) {
        return false;
      }
      if (q) {
        return (
          issue.title.toLowerCase().includes(q) ||
          `#${issue.number}`.includes(q) ||
          issue.labels.some((l) => l.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [milestoneIssues, assigneeFilter, labelFilter, searchQuery]);

  // Group issues by native GitHub state (Open / Completed / Not planned)
  const groups = useMemo(() => {
    return NATIVE_STATE_ORDER.map((ns) => ({
      key: ns,
      label: NATIVE_STATE_META[ns].label,
      icon: <StatusIcon status={NATIVE_STATE_META[ns].iconKind} size={14} />,
      nativeState: ns,
      items: filteredIssues.filter((i) => getIssueNativeState(i) === ns),
    })).filter((g) => g.items.length > 0 || display.layout === 'board');
  }, [filteredIssues, display.layout]);

  const ownerPriorityField = useMemo(() => {
    const owner = milestone.repoFullName.split('/')[0]?.toLowerCase() ?? '';
    return issueFields.find(
      (f) =>
        f.ownerLogin.toLowerCase() === owner &&
        f.dataType === 'single_select' &&
        f.name.toLowerCase() === 'priority'
    );
  }, [issueFields, milestone.repoFullName]);

  const candidateIssuesToAdd = useMemo(() => {
    const q = addExistingQuery.trim().toLowerCase();
    return allIssues
      .filter(
        (i) =>
          i.repoFullName.toLowerCase() === milestone.repoFullName.toLowerCase() &&
          i.milestoneNumber !== milestone.number &&
          (!q || i.title.toLowerCase().includes(q) || `#${i.number}`.includes(q))
      )
      .slice(0, 15);
  }, [allIssues, milestone.repoFullName, milestone.number, addExistingQuery]);

  const handleDropOnGroup = (nativeState: IssueNativeState) => {
    if (!draggedIssueId) return;
    const id = draggedIssueId;
    setDraggedIssueId(null);
    setDragOverGroupKey(null);
    void syncEngine.updateIssueLocal(id, { nativeState });
  };

  const milestoneDisplay = useMemo(() => ({ ...display, showMilestone: false }), [display]);

  const handleToggleSubIssues = useCallback((parentId: string) => {
    setExpandedParents((prev) => {
      const next = !(prev[parentId] === true);
      if (next) void syncEngine.prefetchSubIssues(parentId);
      return { ...prev, [parentId]: next };
    });
  }, []);

  const nestedGroups = useMemo(() => {
    let idx = 0;
    return groups
      .filter((g) => g.items.length > 0)
      .map((group) => ({
        group,
        rows: buildNestedGroupRows({
          groupItems: group.items,
          allIssuesMap,
          childrenByParent,
          expandedParentIds: expandedParents,
          showSubIssues: display.showSubIssues,
          groupKey: group.key,
        }).map((row) => {
          const counts = getEffectiveSubIssueCounts(row.issue, childrenByParent);
          return { row, index: idx++, subTotal: counts.total, subCompleted: counts.completed };
        }),
      }));
  }, [groups, allIssuesMap, childrenByParent, expandedParents, display.showSubIssues]);

  const handleSaveOverview = async () => {
    await syncEngine.updateMilestoneLocal(milestone.id, {
      title: titleDraft.trim() || milestone.title,
      description: descDraft,
      due_on: dueDraft ? new Date(`${dueDraft}T23:59:59Z`).toISOString() : null,
    });
    setEditingOverview(false);
  };

  const due = formatDueDate(milestone.due_on);

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Row 1: Breadcrumb Header (Milestones › [diamond] Title) */}
      <header className="h-[46px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title="Back to Milestones"
            className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <nav aria-label="Milestone breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              Milestones
            </button>
            <ChevronRight className="w-3 h-3 text-[var(--text-faint)] shrink-0" />
            <Diamond className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
            <span className="font-semibold text-[var(--text-primary)] truncate">
              {milestone.title}
            </span>
          </nav>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {syncRuntime && (
            <LiveSyncIndicator
              syncRuntime={syncRuntime}
              livePollingEnabled={livePollingEnabled}
              rateBudgets={rateBudgets}
              onSyncNow={async () => {
                await Promise.all([
                  syncEngine.pollRepoHead(milestone.repoFullName, { background: false }),
                  syncEngine.syncAllMetadata(milestone.repoFullName),
                ]);
              }}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(buildMilestoneShareUrl(milestone));
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1600);
            }}
            title={copiedLink ? 'Copied Cubic link!' : 'Copy Cubic milestone link'}
            aria-label="Copy Cubic milestone link"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-[var(--success)]" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
          </button>
          <a
            href={milestone.html_url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open milestone on GitHub"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={async () => {
              setRefreshing(true);
              try {
                await Promise.all([
                  syncEngine.pollRepoHead(milestone.repoFullName, { background: false }),
                  syncEngine.syncAllMetadata(milestone.repoFullName),
                ]);
              } finally {
                setRefreshing(false);
              }
            }}
            title="Refresh milestone"
            aria-label="Refresh milestone"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            title={panelOpen ? 'Hide properties panel' : 'Show properties panel'}
            aria-label="Toggle milestone properties panel"
            aria-pressed={panelOpen}
            className={`w-[28px] h-[28px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
              panelOpen
                ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Row 2: Sub-tabs (Overview | Activity | Issues) + Toolbar Controls */}
      <div className="h-[44px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div role="tablist" aria-label="Milestone sections" className="flex items-center gap-1">
          {(
            [
              ['overview', 'Overview'],
              ['activity', 'Activity'],
              ['issues', 'Issues'],
            ] as const
          ).map(([tabKey, label]) => {
            const selected = activeTab === tabKey;
            return (
              <button
                key={tabKey}
                type="button"
                role="tab"
                id={`ms-tab-${tabKey}`}
                aria-selected={selected}
                onClick={() => setActiveTab(tabKey)}
                className={`relative h-[29px] px-3 rounded-full text-[12.5px] font-medium transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {activeTab === 'issues' && (
          <div className="flex items-center gap-1.5">
            {(assigneeFilter || labelFilter) && (
              <button
                type="button"
                onClick={() => {
                  setAssigneeFilter(null);
                  setLabelFilter(null);
                }}
                className="h-[26px] px-2.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-fg)] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <span>
                  {assigneeFilter
                    ? assigneeFilter === '__unassigned__'
                      ? 'Unassigned'
                      : `@${assigneeFilter}`
                    : labelFilter}
                </span>
                <X className="w-3 h-3" />
              </button>
            )}

            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter issues…"
                aria-label="Filter milestone issues"
                className="h-[28px] w-[160px] pl-8 pr-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>

            <div>
              <button
                ref={addExistingBtnRef}
                type="button"
                onClick={() => {
                  setAddExistingQuery('');
                  setAddExistingOpen((v) => !v);
                }}
                className="h-[28px] px-2.5 rounded-full border border-[var(--border-default)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add issue</span>
              </button>
              <AnchoredPopover
                open={addExistingOpen}
                onClose={() => setAddExistingOpen(false)}
                anchorRef={addExistingBtnRef}
                width={300}
                placement="bottom-end"
              >
                <div className="flex items-center gap-2 px-3 h-[38px] border-b border-[var(--border-subtle)]">
                  <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    autoFocus
                    value={addExistingQuery}
                    onChange={(e) => setAddExistingQuery(e.target.value)}
                    placeholder="Add existing issue to milestone…"
                    className="flex-1 bg-transparent border-none outline-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                <div className="p-1.5 max-h-[260px] overflow-y-auto space-y-0.5">
                  {candidateIssuesToAdd.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">
                      No matching repo issues
                    </div>
                  ) : (
                    candidateIssuesToAdd.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => {
                          void syncEngine.updateIssueLocal(cand.id, {
                            milestoneNumber: milestone.number,
                          });
                          setAddExistingOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 h-[32px] rounded-[7px] text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <StatusIcon status={NATIVE_STATE_META[getIssueNativeState(cand)].iconKind} size={13} />
                        <span className="font-mono-tabular text-[11.5px] text-[var(--text-muted)] shrink-0">
                          #{cand.number}
                        </span>
                        <span className="text-[12.5px] text-[var(--text-primary)] truncate">
                          {cand.title}
                        </span>
                      </button>
                    ))
                  )}
                </div>
                <div className="p-1.5 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => {
                      setAddExistingOpen(false);
                      onCreateIssueInMilestone({
                        repoFullName: milestone.repoFullName,
                        milestoneNumber: milestone.number,
                      });
                    }}
                    className="w-full flex items-center gap-2 px-2.5 h-[30px] rounded-[7px] text-[12.5px] font-medium text-[var(--accent-fg)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create new issue in this milestone…</span>
                  </button>
                </div>
              </AnchoredPopover>
            </div>

            <button
              type="button"
              onClick={() =>
                onChangeDisplay({ ...display, layout: display.layout === 'list' ? 'board' : 'list' })
              }
              title={display.layout === 'list' ? 'Switch to Board' : 'Switch to List'}
              aria-label="Toggle list or board view"
              className={`w-[28px] h-[28px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
                display.layout === 'board'
                  ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {display.layout === 'list' ? (
                <Kanban className="w-3.5 h-3.5" />
              ) : (
                <List className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        )}
      </div>

      {/* Main Split: Content Pane + Right-hand Properties & Progress Sidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div
          role="tabpanel"
          aria-labelledby={`ms-tab-${activeTab}`}
          className="flex-1 min-w-0 flex flex-col overflow-hidden"
        >
          {activeTab === 'overview' ? (
            <div className="flex-1 overflow-y-auto px-6 md:px-12 py-8">
              <div className="max-w-[740px] mx-auto space-y-6">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-2.5 min-w-0">
                    <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-tight">
                      {milestone.title}
                    </h1>
                    <div className="flex items-center flex-wrap gap-1.5">
                      <span className="inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)]">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            milestone.state === 'open' ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'
                          }`}
                        />
                        <span className="capitalize">{milestone.state}</span>
                      </span>
                      {due && (
                        <span
                          className={`inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] tabular-nums ${
                            due.overdue && milestone.state === 'open'
                              ? 'text-[var(--danger)]'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          <Calendar className="w-3 h-3" />
                          <span>{due.text}</span>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] font-mono-tabular text-[var(--text-muted)]">
                        <FolderGit2 className="w-3 h-3 text-[var(--accent-fg)]" />
                        <span>{milestone.repoFullName}</span>
                      </span>
                    </div>
                  </div>
                  {!editingOverview && (
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(milestone.title);
                        setDescDraft(milestone.description);
                        setDueDraft(toDateInputValue(milestone.due_on));
                        setOverviewEditTab('write');
                        setEditingOverview(true);
                      }}
                      className="h-[28px] px-2.5 rounded-[6px] border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                  )}
                </div>

                {editingOverview ? (
                  <div
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handleSaveOverview();
                      }
                      if (e.key === 'Escape') setEditingOverview(false);
                    }}
                    className="rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden"
                  >
                    <div className="p-4 space-y-3 border-b border-[var(--border-subtle)]">
                      <div className="grid grid-cols-1 sm:grid-cols-[1fr_180px] gap-3">
                        <div className="space-y-1">
                          <label className="text-[11.5px] font-medium text-[var(--text-muted)]">
                            Milestone title
                          </label>
                          <input
                            type="text"
                            autoFocus
                            value={titleDraft}
                            onChange={(e) => setTitleDraft(e.target.value)}
                            className="w-full h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[13px] text-[var(--text-primary)] outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11.5px] font-medium text-[var(--text-muted)]">
                            Target date
                          </label>
                          <input
                            type="date"
                            value={dueDraft}
                            onChange={(e) => setDueDraft(e.target.value)}
                            className="w-full h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[13px] text-[var(--text-primary)] outline-none"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between px-3 h-[34px] border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setOverviewEditTab('write')}
                          className={`px-2.5 h-[22px] rounded-[5px] text-[12px] font-medium cursor-pointer ${
                            overviewEditTab === 'write'
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                          }`}
                        >
                          Write
                        </button>
                        <button
                          type="button"
                          onClick={() => setOverviewEditTab('preview')}
                          className={`px-2.5 h-[22px] rounded-[5px] text-[12px] font-medium cursor-pointer ${
                            overviewEditTab === 'preview'
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                          }`}
                        >
                          Preview
                        </button>
                      </div>
                      <span className="text-[11px] text-[var(--text-muted)]">⌘↵ to save</span>
                    </div>

                    {overviewEditTab === 'write' ? (
                      <textarea
                        value={descDraft}
                        onChange={(e) => setDescDraft(e.target.value)}
                        rows={10}
                        placeholder="Write milestone goals, scope, and deliverables in Markdown…"
                        className="w-full p-4 bg-[var(--bg-input)] border-none outline-none text-[13.5px] leading-relaxed font-mono-tabular text-[var(--text-primary)] resize-y"
                      />
                    ) : (
                      <div className="p-4 min-h-[200px] bg-[var(--bg-canvas)]">
                        <MarkdownRenderer markdown={descDraft || '_Nothing to preview._'} />
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 px-4 py-2.5 border-t border-[var(--border-subtle)]">
                      <button
                        type="button"
                        onClick={() => setEditingOverview(false)}
                        className="h-[29px] px-3 rounded-full text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveOverview()}
                        className="h-[29px] px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
                      >
                        Save changes
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2">
                    <div className="text-[12px] font-medium text-[var(--text-muted)]">Description</div>
                    {milestone.description.trim() ? (
                      <MarkdownRenderer
                        markdown={milestone.description}
                        repoFullName={milestone.repoFullName}
                        onClickIssueRef={(n) => {
                          const targetId = `${milestone.repoFullName}#${n}`;
                          if (allIssuesMap.has(targetId)) {
                            onOpenIssue(targetId);
                          } else {
                            window.open(
                              `https://github.com/${milestone.repoFullName}/issues/${n}`,
                              '_blank',
                              'noopener,noreferrer'
                            );
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setTitleDraft(milestone.title);
                          setDescDraft('');
                          setDueDraft(toDateInputValue(milestone.due_on));
                          setEditingOverview(true);
                        }}
                        className="text-[13.5px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
                      >
                        Add description…
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === 'activity' ? (
            <div className="flex-1 overflow-y-auto px-6 md:px-12 py-6">
              <div className="max-w-[740px] mx-auto space-y-3">
                {activityItems.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-[var(--text-muted)]">
                    No activity recorded for issues in this milestone yet.
                  </div>
                ) : (
                  activityItems.map((entry) => (
                    <div
                      key={entry.id}
                      onClick={() => onOpenIssue(entry.issue.id)}
                      className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 hover:bg-[var(--bg-hover)] p-3.5 transition-colors cursor-pointer space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-[12.5px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <UserAvatar user={entry.actor} size={18} />
                          <span className="font-medium text-[var(--text-primary)] shrink-0">
                            {entry.actor.name ?? entry.actor.login}
                          </span>
                          <span className="text-[var(--text-secondary)] truncate">{entry.summary}</span>
                          <span className="text-[var(--text-muted)] truncate hidden sm:inline">
                            · {entry.issue.title}
                          </span>
                        </div>
                        <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums shrink-0">
                          {formatRelativeDate(entry.at)}
                        </span>
                      </div>
                      {entry.body && (
                        <div className="pl-6 text-[12.5px] text-[var(--text-secondary)] line-clamp-2 flex items-start gap-1.5">
                          <MessageSquare className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0 mt-0.5" />
                          <span className="truncate">{entry.body}</span>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : display.layout === 'board' ? (
            <div className="flex-1 overflow-x-auto overflow-y-hidden p-4 flex gap-3 h-full">
              {groups.map((group) => {
                const isOver = dragOverGroupKey === group.key;
                return (
                  <div
                    key={group.key}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverGroupKey(group.key);
                    }}
                    onDragLeave={() =>
                      setDragOverGroupKey((prev) => (prev === group.key ? null : prev))
                    }
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnGroup(group.nativeState);
                    }}
                    className={`w-[280px] shrink-0 flex flex-col rounded-[10px] border transition-colors h-full ${
                      isOver
                        ? 'bg-[var(--accent-soft)]/50 border-[var(--accent)]/60'
                        : 'bg-[var(--bg-surface)]/45 border-[var(--border-subtle)]'
                    }`}
                  >
                    <div className="h-[38px] px-3 flex items-center justify-between shrink-0">
                      <div className="flex items-center gap-2 min-w-0">
                        {group.icon}
                        <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                          {group.label}
                        </span>
                        <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                          {group.items.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onCreateIssueInMilestone({
                            repoFullName: milestone.repoFullName,
                            milestoneNumber: milestone.number,
                            nativeState: group.nativeState,
                          })
                        }
                        title={`New issue in ${group.label}`}
                        className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-2">
                      {group.items.map((issue) => {
                        const subCounts = getEffectiveSubIssueCounts(issue, childrenByParent);
                        return (
                          <div
                            key={issue.id}
                            draggable
                            onDragStart={() => setDraggedIssueId(issue.id)}
                            onDragEnd={() => {
                              setDraggedIssueId(null);
                              setDragOverGroupKey(null);
                            }}
                            onClick={() => onOpenIssue(issue.id)}
                            className="p-3 rounded-[8px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] shadow-2xs space-y-2 cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                              <span className="font-mono-tabular">#{issue.number}</span>
                              {issue.assignees.length > 0 && (
                                <AvatarStack users={issue.assignees} size={18} max={2} />
                              )}
                            </div>
                            <div className="text-[13px] font-medium text-[var(--text-primary)] leading-snug line-clamp-2">
                              {issue.title}
                            </div>
                            {subCounts.total > 0 && (
                              <div>
                                <SubIssueProgressPill
                                  completed={subCounts.completed}
                                  total={subCounts.total}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Grouped List View with Nested Sub-issues */
            <div className="flex-1 overflow-y-auto">
              {filteredIssues.length === 0 ? (
                <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-2.5">
                  <Diamond className="w-7 h-7 text-[var(--text-faint)]" />
                  <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    No issues in this milestone yet
                  </p>
                  <p className="text-[12.5px] text-[var(--text-muted)] max-w-[340px]">
                    Add existing issues from {milestone.repoFullName} or create a new issue assigned to this milestone.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      onCreateIssueInMilestone({
                        repoFullName: milestone.repoFullName,
                        milestoneNumber: milestone.number,
                      })
                    }
                    className="mt-1 h-[30px] px-3.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
                  >
                    New issue
                  </button>
                </div>
              ) : (
                nestedGroups.map(({ group, rows }) => {
                  const collapsed = Boolean(collapsedGroups[group.key]);

                  return (
                    <section key={group.key}>
                      <div className="sticky-group-header group/gh sticky top-0 z-10 h-[36px] px-5 bg-[var(--bg-group)] border-y border-[var(--border-subtle)]/70 flex items-center justify-between">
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
                          {collapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          )}
                          {group.icon}
                          <span>{group.label}</span>
                          <span className="text-[12px] font-normal text-[var(--text-muted)] tabular-nums ml-0.5">
                            {group.items.length}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            onCreateIssueInMilestone({
                              repoFullName: milestone.repoFullName,
                              milestoneNumber: milestone.number,
                              nativeState: group.nativeState,
                            })
                          }
                          title={`Create issue in ${group.label}`}
                          className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {!collapsed &&
                        rows.map(({ row, index: rowIdx, subTotal, subCompleted }) => (
                          <IssueRow
                            key={row.key}
                            issue={row.issue}
                            index={rowIdx}
                            display={milestoneDisplay}
                            labelColorMap={labelColorMap}
                            milestoneMap={milestoneMap}
                            project={primaryProjectByIssueKey.get(row.issue.id)}
                            onOpenProject={onOpenProject}
                            onOpenPullRequest={onOpenPullRequest}
                            priorityField={ownerPriorityField}
                            selected={false}
                            focused={false}
                            showRepoPrefix={false}
                            isSubIssue={row.isSubIssue}
                            isLastSubIssue={row.isLastSubIssue}
                            isContextParent={row.isContextParent}
                            subIssuesTotal={subTotal > 0 ? subTotal : undefined}
                            subIssuesCompleted={subTotal > 0 ? subCompleted : undefined}
                            subIssuesExpanded={expandedParents[row.issue.id] === true}
                            onToggleSubIssues={subTotal > 0 ? handleToggleSubIssues : undefined}
                            onOpen={onOpenIssue}
                          />
                        ))}
                    </section>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Collapsible Right-Hand Summary Panel (Properties + Progress) */}
        {panelOpen && (
          <aside className="w-[276px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-y-auto px-5 py-4 space-y-6">
            {/* Properties Section */}
            <div className="space-y-2.5">
              <button
                type="button"
                aria-expanded={propsOpen}
                onClick={() => setPropsOpen((v) => !v)}
                className="flex items-center gap-1 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer"
              >
                <span>Properties</span>
                {propsOpen ? (
                  <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-[var(--text-muted)]" />
                )}
              </button>

              {propsOpen && (
                <div className="space-y-2.5 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)] w-[72px] shrink-0">Status</span>
                    <div className="flex-1 min-w-0">
                      <SelectMenu
                        ariaLabel="Milestone status"
                        variant="ghost"
                        align="right"
                        menuWidth={180}
                        searchable={false}
                        value={milestone.state}
                        onChange={(val) => {
                          if (val === 'closed' && milestone.state === 'open') {
                            setConfirmAction('close');
                          } else if (val === 'open' && milestone.state === 'closed') {
                            void syncEngine.updateMilestoneLocal(milestone.id, { state: 'open' });
                          }
                        }}
                        options={[
                          {
                            value: 'open',
                            label: 'Open',
                            icon: <span className="w-2 h-2 rounded-full bg-[var(--success)]" />,
                          },
                          {
                            value: 'closed',
                            label: 'Closed',
                            icon: <span className="w-2 h-2 rounded-full bg-[var(--text-muted)]" />,
                          },
                        ]}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)] w-[72px] shrink-0">Target</span>
                    <div className="flex-1 flex items-center gap-1.5 min-w-0">
                      <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <input
                        type="date"
                        aria-label="Milestone target date"
                        value={toDateInputValue(milestone.due_on)}
                        onChange={(e) => {
                          const val = e.target.value;
                          void syncEngine.updateMilestoneLocal(milestone.id, {
                            due_on: val ? new Date(`${val}T23:59:59Z`).toISOString() : null,
                          });
                        }}
                        className="flex-1 min-w-0 bg-transparent border-none outline-none text-[12px] text-[var(--text-primary)] cursor-pointer"
                      />
                      {milestone.due_on && (
                        <button
                          type="button"
                          onClick={() =>
                            void syncEngine.updateMilestoneLocal(milestone.id, { due_on: null })
                          }
                          title="Clear target date"
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)] w-[72px] shrink-0">Repo</span>
                    <div className="flex-1 flex items-center gap-1.5 min-w-0 text-[12px] font-mono-tabular text-[var(--text-secondary)]">
                      <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
                      <span className="truncate">{milestone.repoFullName}</span>
                    </div>
                  </div>

                  <div className="pt-1 flex items-center justify-between gap-2">
                    <a
                      href={milestone.html_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[12px] text-[var(--accent-fg)] hover:underline"
                    >
                      <span>Open on GitHub</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      onClick={() => setConfirmAction('delete')}
                      className="inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Progress Section */}
            <div className="pt-4 border-t border-[var(--border-subtle)] space-y-3.5">
              <button
                type="button"
                aria-expanded={progressOpen}
                onClick={() => setProgressOpen((v) => !v)}
                className="flex items-center gap-1 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer"
              >
                <span>Progress</span>
                {progressOpen ? (
                  <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-[var(--text-muted)]" />
                )}
              </button>

              {progressOpen && (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        <span className="w-2 h-2 rounded-[2px] bg-[var(--text-muted)]/60" />
                        <span>Scope</span>
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--text-primary)] tabular-nums pl-3.5">
                        {progressStats.scope}
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        <span className="w-2 h-2 rounded-[2px] bg-[var(--accent)]" />
                        <span>Completed</span>
                      </div>
                      <div className="text-[15px] font-semibold text-[var(--text-primary)] tabular-nums pl-3.5 flex items-baseline gap-1.5">
                        <span>{progressStats.completed}</span>
                        <span className="text-[11.5px] font-normal text-[var(--text-muted)]">
                          {progressStats.percent}%
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="h-[5px] rounded-full bg-[var(--bg-surface)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                      style={{ width: `${progressStats.percent}%` }}
                    />
                  </div>

                  <div
                    role="tablist"
                    aria-label="Progress breakdown"
                    className="grid grid-cols-2 p-0.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
                  >
                    {(
                      [
                        ['assignees', 'Assignees'],
                        ['labels', 'Labels'],
                      ] as const
                    ).map(([key, label]) => {
                      const active = breakdownTab === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setBreakdownTab(key)}
                          className={`h-[26px] rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {breakdownTab === 'assignees' ? (
                    <div className="space-y-1">
                      {progressStats.assignees.length === 0 ? (
                        <div className="text-[12px] text-[var(--text-muted)] py-2">No issues yet</div>
                      ) : (
                        progressStats.assignees.map((entry) => {
                          const active = assigneeFilter === entry.key;
                          return (
                            <button
                              key={entry.key}
                              type="button"
                              onClick={() => {
                                setLabelFilter(null);
                                setAssigneeFilter(active ? null : entry.key);
                                setActiveTab('issues');
                              }}
                              className={`w-full flex items-center justify-between gap-2 h-[30px] px-2 -mx-2 rounded-[6px] text-[12.5px] transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                {entry.user ? (
                                  <UserAvatar user={entry.user} size={18} />
                                ) : (
                                  <UserCircle2 className="w-[18px] h-[18px] text-[var(--text-muted)] shrink-0" />
                                )}
                                <span className="truncate">
                                  {entry.user ? (entry.user.name ?? entry.user.login) : 'No assignee'}
                                </span>
                              </span>
                              <span className="flex items-center gap-2 shrink-0 tabular-nums text-[12px] text-[var(--text-muted)]">
                                <ProgressRing
                                  percent={
                                    entry.count > 0 ? Math.round((entry.completed / entry.count) * 100) : 0
                                  }
                                  size={12}
                                />
                                <span className="min-w-[18px] text-right">{entry.count}</span>
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {progressStats.labels.length === 0 ? (
                        <div className="text-[12px] text-[var(--text-muted)] py-2">No labels applied</div>
                      ) : (
                        progressStats.labels.map((entry) => {
                          const active = labelFilter?.toLowerCase() === entry.name.toLowerCase();
                          return (
                            <button
                              key={entry.name}
                              type="button"
                              onClick={() => {
                                setAssigneeFilter(null);
                                setLabelFilter(active ? null : entry.name);
                                setActiveTab('issues');
                              }}
                              className={`w-full flex items-center justify-between gap-2 h-[30px] px-2 -mx-2 rounded-[6px] text-[12.5px] transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: `#${entry.color}` }}
                                />
                                <span className="truncate">{entry.name}</span>
                              </span>
                              <span className="flex items-center gap-2 shrink-0 tabular-nums text-[12px] text-[var(--text-muted)]">
                                <ProgressRing
                                  percent={
                                    entry.count > 0 ? Math.round((entry.completed / entry.count) * 100) : 0
                                  }
                                  size={12}
                                />
                                <span className="min-w-[18px] text-right">{entry.count}</span>
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      <ConfirmModal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        tone={confirmAction === 'delete' ? 'danger' : 'primary'}
        title={
          confirmAction === 'delete'
            ? `Delete milestone "${milestone.title}"?`
            : `Close milestone "${milestone.title}"?`
        }
        description={
          confirmAction === 'delete' ? (
            <>
              This permanently deletes the milestone on GitHub and <strong>cannot be undone</strong>.
              {progressStats.scope > 0 && (
                <>
                  {' '}
                  {progressStats.scope} linked issue{progressStats.scope === 1 ? '' : 's'} will remain
                  intact without a milestone.
                </>
              )}
            </>
          ) : (
            <>
              {progressStats.openCount > 0
                ? `There ${progressStats.openCount === 1 ? 'is still 1 open issue' : `are still ${progressStats.openCount} open issues`} in this milestone. `
                : ''}
              Closing it marks the milestone as closed on GitHub (you can reopen it anytime).
            </>
          )
        }
        confirmLabel={confirmAction === 'delete' ? 'Delete milestone' : 'Close milestone'}
        onConfirm={async () => {
          if (confirmAction === 'delete') {
            await syncEngine.deleteMilestoneLocal(milestone.id);
            onBack();
          } else if (confirmAction === 'close') {
            await syncEngine.updateMilestoneLocal(milestone.id, { state: 'closed' });
          }
        }}
      />
    </div>
  );
};
