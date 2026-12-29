import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Edit3,
  ExternalLink,
  Kanban,
  Link2,
  List,
  MessageSquare,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCw,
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
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubUser,
  ProjectFieldDef,
  RateBudgetRecord,
  WorkflowStatus,
} from '../types/github';
import { getDisplayLabels, getIssueWorkflowStatus, WORKFLOW_STATUS_META, WORKFLOW_STATUS_ORDER } from '../utils/priority';
import { buildNestedGroupRows, getEffectiveSubIssueCounts } from '../utils/subIssues';
import { formatDueDate, formatRelativeDate } from '../utils/time';
import { buildProjectShareUrl } from '../utils/router';
import { AnchoredPopover } from './AnchoredPopover';
import { ConfirmModal } from './ConfirmModal';
import {
  AvatarStack,
  getProjectAccentColor,
  ProgressRing,
  ProjectCubeIcon,
  StatusIcon,
  SubIssueProgressPill,
  UserAvatar,
} from './Icons';
import { IssueRow } from './IssueRow';
import { LiveSyncIndicator } from './LiveSyncIndicator';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SelectMenu } from './SelectMenu';

interface ProjectDetailViewProps {
  project: GitHubProject;
  projectItems: GitHubProjectItem[];
  allIssues: GitHubIssue[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  display: DisplayOptions;
  onChangeDisplay: (next: DisplayOptions) => void;
  onBack: () => void;
  onOpenIssue: (issueId: string) => void;
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
  onCreateIssueInProject: (opts: {
    projectId: string;
    statusOptionId?: string | null;
    statusValue?: string | null;
    workflowStatus?: WorkflowStatus;
  }) => void;
}

const GITHUB_OPTION_COLOR: Record<string, string> = {
  GRAY: '#6e7681',
  BLUE: '#3b82f6',
  GREEN: '#22c55e',
  YELLOW: '#eab308',
  ORANGE: '#f97316',
  RED: '#ef4444',
  PINK: '#ec4899',
  PURPLE: '#8b5cf6',
};

function statusIconForOptionName(name: string, color?: string): React.ReactNode {
  const lower = name.toLowerCase();
  if (lower.includes('progress') || lower.includes('doing') || lower.includes('active')) {
    return <StatusIcon status="in_progress" size={14} />;
  }
  if (lower.includes('review') || lower.includes('qa') || lower.includes('testing')) {
    return <StatusIcon status="in_review" size={14} />;
  }
  if (lower.includes('done') || lower.includes('complete') || lower.includes('shipped')) {
    return <StatusIcon status="done" size={14} />;
  }
  if (lower.includes('cancel') || lower.includes('won') || lower.includes('drop')) {
    return <StatusIcon status="canceled" size={14} />;
  }
  if (lower.includes('backlog') || lower.includes('icebox')) {
    return <StatusIcon status="backlog" size={14} />;
  }
  if (lower.includes('todo') || lower.includes('plan') || lower.includes('ready')) {
    return <StatusIcon status="todo" size={14} />;
  }
  if (lower.includes('triage')) {
    return <StatusIcon status="triage" size={14} />;
  }
  const dotColor = (color && GITHUB_OPTION_COLOR[color.toUpperCase()]) || 'var(--status-todo)';
  return <span className="w-3 h-3 rounded-full border-[1.6px]" style={{ borderColor: dotColor }} />;
}

function workflowStatusForOptionName(name: string): WorkflowStatus {
  const lower = name.toLowerCase();
  if (lower.includes('progress') || lower.includes('doing')) return 'in_progress';
  if (lower.includes('review')) return 'in_review';
  if (lower.includes('done') || lower.includes('complete')) return 'done';
  if (lower.includes('cancel')) return 'canceled';
  if (lower.includes('backlog')) return 'backlog';
  return 'todo';
}

interface ProjectStatusGroup {
  key: string;
  label: string;
  icon: React.ReactNode;
  statusOptionId: string | null;
  workflowStatus: WorkflowStatus;
  items: { item: GitHubProjectItem; issue: GitHubIssue }[];
}

export const ProjectDetailView: React.FC<ProjectDetailViewProps> = ({
  project,
  projectItems,
  allIssues,
  labels,
  milestones,
  display,
  onChangeDisplay,
  onBack,
  onOpenIssue,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
  onCreateIssueInProject,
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
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);
  const [dragOverGroupKey, setDragOverGroupKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Overview editing state
  const [editingOverview, setEditingOverview] = useState(false);
  const [overviewEditTab, setOverviewEditTab] = useState<'write' | 'preview'>('write');
  const [titleDraft, setTitleDraft] = useState(project.title);
  const [shortDescDraft, setShortDescDraft] = useState(project.shortDescription);
  const [readmeDraft, setReadmeDraft] = useState(project.readme);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  // Add existing issue popover
  const [addExistingOpen, setAddExistingOpen] = useState(false);
  const [addExistingQuery, setAddExistingQuery] = useState('');
  const addExistingBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const unwatch = syncEngine.watchProject(project.id, activeTab === 'activity');
    return unwatch;
  }, [project.id, activeTab]);

  useEffect(() => {
    void syncEngine.syncProjectItems(project.id);
    setAssigneeFilter(null);
    setLabelFilter(null);
    setEditingOverview(false);
    setTitleDraft(project.title);
    setShortDescDraft(project.shortDescription);
    setReadmeDraft(project.readme);
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const allIssuesMap = useMemo(() => new Map(allIssues.map((i) => [i.id, i])), [allIssues]);
  const labelColorMap = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const milestoneMap = useMemo(() => new Map(milestones.map((m) => [m.id, m])), [milestones]);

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

  const statusField: ProjectFieldDef | undefined = useMemo(
    () =>
      project.fields.find(
        (f) => f.dataType === 'SINGLE_SELECT' && f.name.toLowerCase() === 'status'
      ),
    [project.fields]
  );

  // Resolve project items joined with db.issues
  const resolvedEntries = useMemo(() => {
    const entries: { item: GitHubProjectItem; issue: GitHubIssue }[] = [];
    for (const item of projectItems) {
      const issue = allIssuesMap.get(item.issueKey);
      if (issue) entries.push({ item, issue });
    }
    return entries;
  }, [projectItems, allIssuesMap]);

  const itemByIssueKey = useMemo(
    () => new Map(resolvedEntries.map((e) => [e.issue.id, e.item])),
    [resolvedEntries]
  );

  const projectIssueKeys = useMemo(
    () => new Set(resolvedEntries.map((e) => e.issue.id)),
    [resolvedEntries]
  );

  const projectIssueKeySignature = useMemo(
    () => Array.from(projectIssueKeys).sort().join(','),
    [projectIssueKeys]
  );

  // When switching to the Activity tab, poll comments/timeline for the most recently updated issues
  useEffect(() => {
    if (activeTab !== 'activity' || resolvedEntries.length === 0) return;
    const recentIds = [...resolvedEntries]
      .sort((a, b) => b.issue.updated_at.localeCompare(a.issue.updated_at))
      .map((e) => e.issue.id);
    void syncEngine.pollActivityForIssues(recentIds);
  }, [activeTab, project.id, projectIssueKeySignature]); // eslint-disable-line react-hooks/exhaustive-deps

  // Surface any failed sync mutations for this project (e.g. GitHub FORBIDDEN) directly on the page
  const projectSyncErrors = useLiveQuery(
    () =>
      db.mutations
        .filter(
          (m) =>
            m.status === 'error' &&
            (m.entityKey === project.id || m.payload.projectId === project.id)
        )
        .toArray(),
    [project.id]
  );

  // Activity feed across all issues linked to this project
  const allProjectComments = useLiveQuery(
    async () => {
      if (projectIssueKeys.size === 0) return [];
      const keys = Array.from(projectIssueKeys);
      return db.comments.where('issueKey').anyOf(keys).toArray();
    },
    [project.id, projectIssueKeySignature]
  );

  const allProjectTimeline = useLiveQuery(
    async () => {
      if (projectIssueKeys.size === 0) return [];
      const keys = Array.from(projectIssueKeys);
      return db.timeline.where('issueKey').anyOf(keys).toArray();
    },
    [project.id, projectIssueKeySignature]
  );

  const activityItems = useMemo(() => {
    type ActivityEntry = {
      id: string;
      at: string;
      actor: GitHubUser;
      issue: GitHubIssue;
      summary: string;
      body?: string;
    };

    const entries: ActivityEntry[] = [];
    for (const { issue } of resolvedEntries) {
      entries.push({
        id: `open:${issue.id}`,
        at: issue.created_at,
        actor: issue.user,
        issue,
        summary: `opened #${issue.number}`,
      });
      if (issue.state === 'closed' && issue.closed_at) {
        entries.push({
          id: `close:${issue.id}`,
          at: issue.closed_at,
          actor: issue.user,
          issue,
          summary: `closed #${issue.number}`,
        });
      }
    }

    for (const c of allProjectComments ?? []) {
      const issue = allIssuesMap.get(c.issueKey);
      if (!issue) continue;
      entries.push({
        id: `c:${c.id}`,
        at: c.created_at,
        actor: c.user,
        issue,
        summary: `commented on #${issue.number}`,
        body: c.body,
      });
    }

    for (const ev of allProjectTimeline ?? []) {
      if (ev.event === 'commented') continue;
      const issue = allIssuesMap.get(ev.issueKey);
      if (!issue) continue;
      let summary = `${ev.event.replace(/_/g, ' ')} on #${issue.number}`;
      if (ev.event === 'labeled' && ev.label) summary = `added label "${ev.label.name}" on #${issue.number}`;
      else if (ev.event === 'unlabeled' && ev.label) summary = `removed label "${ev.label.name}" on #${issue.number}`;
      else if (ev.event === 'assigned' && ev.assignee)
        summary = `assigned @${ev.assignee.login} on #${issue.number}`;
      else if (ev.event === 'reopened') summary = `reopened #${issue.number}`;
      else if (ev.event === 'closed') summary = `closed #${issue.number}`;

      entries.push({
        id: `ev:${ev.id}`,
        at: ev.created_at,
        actor: ev.actor,
        issue,
        summary,
      });
    }

    entries.sort((a, b) => b.at.localeCompare(a.at));
    return entries.slice(0, 80);
  }, [resolvedEntries, allProjectComments, allProjectTimeline, allIssuesMap]);

  // Live Scope / Completed / Assignees / Labels progress breakdown (matches Screenshot 5)
  const progressStats = useMemo(() => {
    const scope = resolvedEntries.length;
    let completed = 0;
    const assigneeMap = new Map<string, { user: GitHubUser | null; count: number; completed: number }>();
    const labelMap = new Map<string, { name: string; color: string; count: number; completed: number }>();
    let earliestStart: string | null = null;
    let latestTarget: string | null = null;

    for (const { item, issue } of resolvedEntries) {
      const stLower = (item.statusValue ?? '').toLowerCase();
      const isDone =
        issue.state === 'closed' || stLower === 'done' || stLower === 'completed';
      if (isDone) completed += 1;

      if (item.startDate && (!earliestStart || item.startDate < earliestStart)) {
        earliestStart = item.startDate;
      }
      if (item.targetDate && (!latestTarget || item.targetDate > latestTarget)) {
        latestTarget = item.targetDate;
      }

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

      for (const lbl of getDisplayLabels(issue.labels)) {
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
      completed,
      percent: scope > 0 ? Math.round((completed / scope) * 100) : 0,
      assignees,
      labels: labelBreakdown,
      earliestStart,
      latestTarget,
    };
  }, [resolvedEntries, labelColorMap]);

  // Apply local search + breakdown filter
  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return resolvedEntries.filter(({ issue }) => {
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
          issue.repoFullName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [resolvedEntries, assigneeFilter, labelFilter, searchQuery]);

  // Group issues by Project Status field (falling back to workflow status when project has no Status field)
  const groups = useMemo<ProjectStatusGroup[]>(() => {
    if (statusField && statusField.options && statusField.options.length > 0) {
      const mappedGroups: ProjectStatusGroup[] = statusField.options.map((opt) => ({
        key: opt.id,
        label: opt.name,
        icon: statusIconForOptionName(opt.name, opt.color),
        statusOptionId: opt.id,
        workflowStatus: workflowStatusForOptionName(opt.name),
        items: filteredEntries.filter(
          (e) =>
            e.item.statusOptionId === opt.id ||
            (!e.item.statusOptionId &&
              e.item.statusValue?.toLowerCase() === opt.name.toLowerCase())
        ),
      }));

      const matchedKeys = new Set(mappedGroups.flatMap((g) => g.items.map((e) => e.item.id)));
      const uncategorized = filteredEntries.filter((e) => !matchedKeys.has(e.item.id));
      if (uncategorized.length > 0) {
        mappedGroups.push({
          key: '__no_status__',
          label: 'No status',
          icon: <StatusIcon status="backlog" size={14} />,
          statusOptionId: null,
          workflowStatus: 'backlog',
          items: uncategorized,
        });
      }
      return mappedGroups;
    }

    return WORKFLOW_STATUS_ORDER.map((ws) => ({
      key: ws,
      label: WORKFLOW_STATUS_META[ws].label,
      icon: <StatusIcon status={ws} size={14} />,
      statusOptionId: null,
      workflowStatus: ws,
      items: filteredEntries.filter((e) => getIssueWorkflowStatus(e.issue) === ws),
    })).filter((g) => g.items.length > 0);
  }, [statusField, filteredEntries]);

  const handleDropOnGroup = (group: ProjectStatusGroup) => {
    if (!draggedItemId) return;
    const entry = resolvedEntries.find((e) => e.item.id === draggedItemId);
    setDraggedItemId(null);
    setDragOverGroupKey(null);
    if (!entry) return;

    if (statusField) {
      void syncEngine.updateProjectItemFieldLocal(
        project.id,
        entry.item.id,
        statusField,
        group.statusOptionId
          ? { singleSelectOptionId: group.statusOptionId, displayValue: group.label }
          : null
      );
    } else {
      void syncEngine.updateIssueLocal(entry.issue.id, { workflowStatus: group.workflowStatus });
    }
  };

  const handleToggleSubIssues = (parentId: string) => {
    setExpandedParents((prev) => {
      const next = !(prev[parentId] === true);
      if (next) void syncEngine.prefetchSubIssues(parentId);
      return { ...prev, [parentId]: next };
    });
  };

  const handleSaveOverview = async () => {
    await syncEngine.updateProjectLocal(project.id, {
      title: titleDraft.trim() || project.title,
      shortDescription: shortDescDraft.trim(),
      readme: readmeDraft,
    });
    setEditingOverview(false);
  };

  const assignedIssueKeys = useMemo(
    () => new Set(projectItems.map((pi) => pi.issueKey)),
    [projectItems]
  );

  const candidateIssuesToAdd = useMemo(() => {
    const q = addExistingQuery.trim().toLowerCase();
    return allIssues
      .filter(
        (i) =>
          !assignedIssueKeys.has(i.id) &&
          (!q ||
            i.title.toLowerCase().includes(q) ||
            `#${i.number}`.includes(q) ||
            i.repoFullName.toLowerCase().includes(q))
      )
      .slice(0, 15);
  }, [allIssues, assignedIssueKeys, addExistingQuery]);

  const cubeColor = getProjectAccentColor(project.id || project.title);
  const startFormatted = formatDueDate(progressStats.earliestStart);
  const targetFormatted = formatDueDate(progressStats.latestTarget);
  const multiRepo = new Set(resolvedEntries.map((e) => e.issue.repoFullName)).size > 1;
  let runningIdx = 0;

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Row 1: Breadcrumb Header (Projects › [cube] Title) matching Screenshot 5 */}
      <header className="h-[46px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title="Back to Projects"
            className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <nav aria-label="Project breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              Projects
            </button>
            <ChevronRight className="w-3 h-3 text-[var(--text-faint)] shrink-0" />
            <ProjectCubeIcon size={14.5} color={cubeColor} />
            <span className="font-semibold text-[var(--text-primary)] truncate">
              {project.title}
            </span>
          </nav>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {syncRuntime && (
            <LiveSyncIndicator
              syncRuntime={syncRuntime}
              livePollingEnabled={livePollingEnabled}
              rateBudgets={rateBudgets}
              onSyncNow={() => void syncEngine.syncProjectItems(project.id)}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(buildProjectShareUrl(project));
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1600);
            }}
            title={copiedLink ? 'Copied Cubic link!' : 'Copy Cubic project link'}
            aria-label="Copy Cubic project link"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-[var(--success)]" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
          </button>
          <a
            href={project.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open project on GitHub"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={async () => {
              setRefreshing(true);
              try {
                await syncEngine.syncProjectItems(project.id);
              } finally {
                setRefreshing(false);
              }
            }}
            title="Refresh project items"
            aria-label="Refresh project items"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            title={panelOpen ? 'Hide properties panel' : 'Show properties panel'}
            aria-label="Toggle project properties panel"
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

      {/* Inline Sync Error Banner (surfaces FORBIDDEN / permission errors immediately without DevTools) */}
      {projectSyncErrors && projectSyncErrors.length > 0 && (
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)]/70 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-start gap-2 min-w-0 flex-1 text-[12px] text-[var(--danger)]">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium">{projectSyncErrors[0].description} failed to sync</div>
              {projectSyncErrors[0].lastError && (
                <div className="text-[11.5px] opacity-90">{projectSyncErrors[0].lastError}</div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {projectSyncErrors[0].helpUrl && (
              <a
                href={projectSyncErrors[0].helpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-[26px] px-2.5 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1"
              >
                <span>Approve on GitHub</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <button
              type="button"
              onClick={() => void syncEngine.retryMutation(projectSyncErrors[0].id)}
              className="h-[26px] px-2.5 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              title="Discard failed edit"
              onClick={async () => {
                const failed = projectSyncErrors[0];
                const isTempCreate =
                  failed.op === 'create_project' && project.id.startsWith('temp-proj');
                await syncEngine.discardMutation(failed.id);
                if (isTempCreate) onBack();
              }}
              className="w-[26px] h-[26px] flex items-center justify-center rounded-[6px] text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Row 2: Sub-tabs (Overview | Activity | Issues) + Toolbar Controls */}
      <div className="h-[44px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div role="tablist" aria-label="Project sections" className="flex items-center gap-1">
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
                id={`proj-tab-${tabKey}`}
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
                aria-label="Filter project issues"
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
                    placeholder="Add existing issue to project…"
                    className="flex-1 bg-transparent border-none outline-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                <div className="p-1.5 max-h-[260px] overflow-y-auto space-y-0.5">
                  {candidateIssuesToAdd.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">
                      No matching unassigned issues
                    </div>
                  ) : (
                    candidateIssuesToAdd.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => {
                          void syncEngine.addIssueToProjectLocal(project.id, cand.id);
                          setAddExistingOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 h-[32px] rounded-[7px] text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <StatusIcon status={getIssueWorkflowStatus(cand)} size={13} />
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
                      onCreateIssueInProject({ projectId: project.id });
                    }}
                    className="w-full flex items-center gap-2 px-2.5 h-[30px] rounded-[7px] text-[12.5px] font-medium text-[var(--accent-fg)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create new issue in this project…</span>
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
        {/* Left Tab Panel */}
        <div
          role="tabpanel"
          aria-labelledby={`proj-tab-${activeTab}`}
          className="flex-1 min-w-0 flex flex-col overflow-hidden"
        >
          {activeTab === 'overview' ? (
            <div className="flex-1 overflow-y-auto px-6 md:px-12 py-8">
              <div className="max-w-[740px] mx-auto space-y-6">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-2.5 min-w-0">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-[9px] bg-[var(--bg-surface)] border border-[var(--border-default)] flex items-center justify-center shrink-0">
                        <ProjectCubeIcon size={20} color={cubeColor} />
                      </span>
                      <div className="min-w-0">
                        <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-tight truncate">
                          {project.title}
                        </h1>
                        {project.shortDescription && (
                          <p className="text-[13.5px] text-[var(--text-muted)] mt-0.5">
                            {project.shortDescription}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center flex-wrap gap-1.5">
                      <span className="inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)]">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            project.closed ? 'bg-[var(--text-muted)]' : 'bg-[var(--success)]'
                          }`}
                        />
                        <span>{project.closed ? 'Closed' : 'Open'}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] font-mono-tabular text-[var(--text-muted)]">
                        @{project.ownerLogin}
                      </span>
                      {(startFormatted || targetFormatted) && (
                        <span
                          className={`inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] tabular-nums ${
                            targetFormatted?.overdue && !project.closed
                              ? 'text-[var(--danger)]'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          <Calendar className="w-3 h-3" />
                          <span>
                            {startFormatted?.text ? `${startFormatted.text} → ` : ''}
                            {targetFormatted?.text ?? 'Target'}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>
                  {!editingOverview && (
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(project.title);
                        setShortDescDraft(project.shortDescription);
                        setReadmeDraft(project.readme);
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
                      <div className="space-y-1">
                        <label className="text-[11.5px] font-medium text-[var(--text-muted)]">
                          Project title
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
                          Short summary
                        </label>
                        <input
                          type="text"
                          value={shortDescDraft}
                          onChange={(e) => setShortDescDraft(e.target.value)}
                          placeholder="One-line summary…"
                          className="w-full h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[13px] text-[var(--text-primary)] outline-none"
                        />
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
                        value={readmeDraft}
                        onChange={(e) => setReadmeDraft(e.target.value)}
                        rows={10}
                        placeholder="Describe project goals, milestones, and scope in Markdown…"
                        className="w-full p-4 bg-[var(--bg-input)] border-none outline-none text-[13.5px] leading-relaxed font-mono-tabular text-[var(--text-primary)] resize-y"
                      />
                    ) : (
                      <div className="p-4 min-h-[200px] bg-[var(--bg-canvas)]">
                        <MarkdownRenderer markdown={readmeDraft || '_Nothing to preview._'} />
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
                    {project.readme.trim() ? (
                      <MarkdownRenderer markdown={project.readme} />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setTitleDraft(project.title);
                          setShortDescDraft(project.shortDescription);
                          setReadmeDraft('');
                          setOverviewEditTab('write');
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
                    No activity recorded for issues in this project yet.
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
            /* Project Kanban Board (drag across GitHub Project v2 Status columns!) */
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
                      handleDropOnGroup(group);
                    }}
                    className={`w-[286px] shrink-0 flex flex-col rounded-[8px] transition-colors ${
                      isOver
                        ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]'
                        : 'bg-[var(--bg-group)]/65'
                    }`}
                  >
                    <div className="h-[38px] px-2.5 flex items-center justify-between shrink-0">
                      <div className="flex items-center gap-2 min-w-0">
                        {group.icon}
                        <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                          {group.label}
                        </span>
                        <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                          {group.items.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onCreateIssueInProject({
                            projectId: project.id,
                            statusOptionId: group.statusOptionId,
                            statusValue: group.label,
                            workflowStatus: group.workflowStatus,
                          })
                        }
                        title={`Add issue to ${group.label}`}
                        className="w-6 h-6 flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-2">
                      {group.items.map(({ item, issue }) => {
                        const subCounts = getEffectiveSubIssueCounts(issue, childrenByParent);
                        return (
                          <div
                            key={item.id}
                            draggable
                            onDragStart={() => setDraggedItemId(item.id)}
                            onDragEnd={() => {
                              setDraggedItemId(null);
                              setDragOverGroupKey(null);
                            }}
                            onClick={() => onOpenIssue(issue.id)}
                            className={`p-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] cursor-pointer transition-all space-y-2 ${
                              draggedItemId === item.id ? 'opacity-50' : ''
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                                {multiRepo ? `${issue.repoFullName.split('/')[1]} ` : ''}#{issue.number}
                              </span>
                              <AvatarStack users={issue.assignees} size={18} max={2} />
                            </div>
                            <div className="text-[13px] font-medium text-[var(--text-primary)] leading-snug line-clamp-2">
                              {issue.title}
                            </div>
                            {subCounts.total > 0 && (
                              <div className="pt-0.5">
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
            /* Project Grouped Issues List with Nested Sub-issues & Drag-to-Status (matches Screenshot 5) */
            <div role="table" aria-label={`${project.title} issues`} className="flex-1 overflow-y-auto pb-16">
              {filteredEntries.length === 0 ? (
                <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
                  <CircleDot className="w-7 h-7 text-[var(--text-faint)]" />
                  <div className="space-y-1">
                    <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      No issues in this project yet
                    </p>
                    <p className="text-[12.5px] text-[var(--text-muted)]">
                      Add existing issues or create a new issue directly inside {project.title}.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCreateIssueInProject({ projectId: project.id })}
                    className="mt-1 h-[30px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
                  >
                    Create issue
                  </button>
                </div>
              ) : (
                groups
                  .filter(
                    (g) =>
                      Boolean(statusField?.options?.length) ||
                      g.items.length > 0 ||
                      dragOverGroupKey === g.key
                  )
                  .map((group) => {
                    const isCollapsed = Boolean(collapsedGroups[group.key]);
                    const isOver = dragOverGroupKey === group.key;
                    const groupIssues = group.items.map((e) => e.issue);
                    const nestedRows = buildNestedGroupRows({
                      groupItems: groupIssues,
                      allIssuesMap,
                      childrenByParent,
                      expandedParentIds: expandedParents,
                      showSubIssues: display.showSubIssues,
                      groupKey: group.key,
                    });

                    return (
                      <section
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
                          handleDropOnGroup(group);
                        }}
                        className={isOver ? 'ring-1 ring-inset ring-[var(--accent)] bg-[var(--accent-soft)]/30' : ''}
                      >
                        <div className="sticky top-0 z-10 h-[36px] px-5 bg-[var(--bg-group)] flex items-center justify-between select-none">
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
                            onClick={() =>
                              onCreateIssueInProject({
                                projectId: project.id,
                                statusOptionId: group.statusOptionId,
                                statusValue: group.label,
                                workflowStatus: group.workflowStatus,
                              })
                            }
                            title={`Add issue to ${group.label}`}
                            aria-label={`Add issue to ${group.label}`}
                            className="w-6 h-6 flex items-center justify-center rounded-[5px] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {!isCollapsed && nestedRows.length === 0 && draggedItemId && (
                          <div className="mx-5 my-1.5 h-[32px] rounded-[6px] border border-dashed border-[var(--border-default)] flex items-center justify-center text-[11.5px] text-[var(--text-muted)]">
                            Drop here to move to {group.label}
                          </div>
                        )}

                        {!isCollapsed &&
                          nestedRows.map((row) => {
                            const idx = runningIdx++;
                            const counts = getEffectiveSubIssueCounts(row.issue, childrenByParent);
                            const pi = itemByIssueKey.get(row.issue.id);
                            const projectStatusControl =
                              statusField?.options?.length && pi && !row.isContextParent
                                ? {
                                    label: pi.statusValue ?? group.label,
                                    icon: statusIconForOptionName(
                                      pi.statusValue ?? group.label,
                                      statusField.options.find((o) => o.id === pi.statusOptionId)?.color
                                    ),
                                    options: [
                                      ...statusField.options.map((opt) => ({
                                        id: opt.id,
                                        label: opt.name,
                                        icon: statusIconForOptionName(opt.name, opt.color),
                                        selected:
                                          pi.statusOptionId === opt.id ||
                                          (!pi.statusOptionId &&
                                            pi.statusValue?.toLowerCase() === opt.name.toLowerCase()),
                                      })),
                                      {
                                        id: null,
                                        label: 'No status',
                                        icon: <StatusIcon status="backlog" size={13} />,
                                        selected: !pi.statusOptionId && !pi.statusValue,
                                      },
                                    ],
                                    onSelect: (optionId: string | null, label: string) => {
                                      void syncEngine.updateProjectItemFieldLocal(
                                        project.id,
                                        pi.id,
                                        statusField,
                                        optionId
                                          ? { singleSelectOptionId: optionId, displayValue: label }
                                          : null
                                      );
                                    },
                                  }
                                : undefined;
                            return (
                              <div
                                key={row.key}
                                draggable={Boolean(pi) && !row.isContextParent}
                                onDragStart={() => pi && setDraggedItemId(pi.id)}
                                onDragEnd={() => {
                                  setDraggedItemId(null);
                                  setDragOverGroupKey(null);
                                }}
                              >
                                <IssueRow
                                  issue={row.issue}
                                  index={idx}
                                  display={{ ...display, showProject: false }}
                                  showRepoPrefix={multiRepo}
                                  labelColorMap={labelColorMap}
                                  milestoneMap={milestoneMap}
                                  projectStatusControl={projectStatusControl}
                                  isSubIssue={row.isSubIssue}
                                  isLastSubIssue={row.isLastSubIssue}
                                  isContextParent={row.isContextParent}
                                  subIssueCounts={counts.total > 0 ? counts : undefined}
                                  subIssuesExpanded={expandedParents[row.issue.id] === true}
                                  onToggleSubIssues={
                                    counts.total > 0 ? handleToggleSubIssues : undefined
                                  }
                                  selected={false}
                                  focused={false}
                                  onToggleSelect={() => {}}
                                  onOpen={onOpenIssue}
                                  onFocus={() => {}}
                                />
                              </div>
                            );
                          })}
                      </section>
                    );
                  })
              )}
            </div>
          )}
        </div>

        {/* Collapsible Right-Hand Summary Panel (Properties + Progress, matching Screenshot 5) */}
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
                        ariaLabel="Project status"
                        variant="ghost"
                        align="right"
                        menuWidth={180}
                        searchable={false}
                        value={project.closed ? 'closed' : 'open'}
                        onChange={(val) => {
                          if (val === 'closed' && !project.closed) {
                            setConfirmCloseOpen(true);
                          } else if (val === 'open' && project.closed) {
                            void syncEngine.updateProjectLocal(project.id, { closed: false });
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
                    <span className="text-[var(--text-muted)] w-[72px] shrink-0">Owner</span>
                    <div className="flex-1 flex items-center gap-2 min-w-0 text-[var(--text-primary)]">
                      {project.ownerAvatarUrl ? (
                        <img
                          src={project.ownerAvatarUrl}
                          alt={project.ownerLogin}
                          className="w-4 h-4 rounded-full shrink-0"
                        />
                      ) : (
                        <UserCircle2 className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                      )}
                      <span className="truncate font-medium">@{project.ownerLogin}</span>
                    </div>
                  </div>

                  {(startFormatted || targetFormatted) && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)] w-[72px] shrink-0">Dates</span>
                      <div className="flex-1 flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] tabular-nums">
                        <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span>{startFormatted?.text ?? 'Start'}</span>
                        <span className="text-[var(--text-faint)]">→</span>
                        <span className={targetFormatted?.overdue ? 'text-[var(--danger)]' : ''}>
                          {targetFormatted?.text ?? 'Target'}
                        </span>
                      </div>
                    </div>
                  )}

                  {project.fields.length > 0 && (
                    <div className="flex items-start justify-between gap-2 pt-0.5">
                      <span className="text-[var(--text-muted)] w-[72px] shrink-0 pt-0.5">Fields</span>
                      <div className="flex-1 flex flex-wrap gap-1">
                        {project.fields.slice(0, 6).map((f) => (
                          <span
                            key={f.id}
                            className="inline-flex items-center h-[21px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]"
                          >
                            {f.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="pt-1">
                    <a
                      href={project.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[12px] text-[var(--accent-fg)] hover:underline"
                    >
                      <span>Open on GitHub</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              )}
            </div>

            {/* Progress Section (Scope vs Completed + Assignees | Labels breakdown, matching Screenshot 5) */}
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
                  {/* Scope & Completed two-column metric strip */}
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

                  {/* Progress Bar */}
                  <div className="h-[5px] rounded-full bg-[var(--bg-surface)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                      style={{ width: `${progressStats.percent}%` }}
                    />
                  </div>

                  {/* Segmented Assignees | Labels Control */}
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

                  {/* Breakdown List */}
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
        open={confirmCloseOpen}
        onClose={() => setConfirmCloseOpen(false)}
        tone="primary"
        title={`Close project "${project.title}"?`}
        description="Closing this project marks it as closed on GitHub. Its issues remain untouched and you can reopen the project anytime."
        confirmLabel="Close project"
        onConfirm={async () => {
          await syncEngine.updateProjectLocal(project.id, { closed: true });
        }}
      />
    </div>
  );
};
