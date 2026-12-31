import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDown,
  ArrowLeft,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Diamond,
  Edit3,
  ExternalLink,
  GitCommit,
  Github,
  GitPullRequest,
  Hash,
  Link2,
  Loader2,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Quote,
  Search,
  Shapes,
  Tag,
  Trash2,
  Type,
  Unlink,
  Unlock,
  UserCircle2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  GitHubComment,
  GitHubIssueFieldDef,
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubTimelineEvent,
  GitHubUser,
  IssueFieldValueEntry,
  LinkedPullRequest,
  LockReason,
  ProjectFieldDef,
  RateBudgetRecord,
} from '../types/github';
import { parseTaskStats, toggleTaskInMarkdown } from '../utils/markdown';
import {
  getIssueNativeState,
  githubColorToHex,
  NATIVE_STATE_META,
  NATIVE_STATE_ORDER,
  parsePriorityName,
  projectStatusNameToIconKind,
} from '../utils/priority';
import { formatDueDate, formatFullDate, formatRelativeDate } from '../utils/time';
import { buildIssueShareUrl } from '../utils/router';
import {
  AvatarStack,
  PriorityIcon,
  ProgressRing,
  ProjectCubeIcon,
  PullRequestIcon,
  StatusIcon,
  SubIssueProgressPill,
  UserAvatar,
} from './Icons';
import { AnchoredPopover } from './AnchoredPopover';
import { LiveSyncIndicator } from './LiveSyncIndicator';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ReactionBar } from './ReactionBar';
import { SelectMenu } from './SelectMenu';

interface IssueDetailViewProps {
  issueId: string;
  orderedIssueIds: string[];
  onBack: () => void;
  onOpenIssue: (issueId: string) => void;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueTypes?: GitHubIssueType[];
  issueFields?: GitHubIssueFieldDef[];
  projects?: GitHubProject[];
  projectItems?: GitHubProjectItem[];
  onOpenProject?: (projectId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  collaborators: GitHubUser[];
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
}

const LOCK_REASONS: { value: LockReason; label: string }[] = [
  { value: 'resolved', label: 'Resolved' },
  { value: 'off-topic', label: 'Off-topic' },
  { value: 'too heated', label: 'Too heated' },
  { value: 'spam', label: 'Spam' },
];

export const IssueDetailView: React.FC<IssueDetailViewProps> = ({
  issueId,
  orderedIssueIds,
  onBack,
  onOpenIssue,
  labels,
  milestones,
  issueTypes = [],
  issueFields = [],
  projects = [],
  projectItems = [],
  onOpenProject,
  onOpenPullRequest,
  collaborators,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
}) => {
  const [subIssuesOpen, setSubIssuesOpen] = useState(true);
  const [subComposerOpen, setSubComposerOpen] = useState(false);
  const [subComposerMode, setSubComposerMode] = useState<'create' | 'link'>('create');
  const [newSubTitle, setNewSubTitle] = useState('');
  const [linkSubQuery, setLinkSubQuery] = useState('');

  const issue = useLiveQuery(() => db.issues.get(issueId), [issueId]);
  const parentIssue = useLiveQuery(
    () => (issue?.parentIssueKey ? db.issues.get(issue.parentIssueKey) : undefined),
    [issue?.parentIssueKey]
  );
  const subIssues = useLiveQuery(
    () => db.issues.where('parentIssueKey').equals(issueId).sortBy('number'),
    [issueId]
  );
  const repoIssuesForPicker = useLiveQuery(
    () =>
      issue && subComposerOpen && subComposerMode === 'link'
        ? db.issues.where('repoFullName').equals(issue.repoFullName).toArray()
        : [],
    [issue?.repoFullName, subComposerOpen, subComposerMode]
  );
  const comments = useLiveQuery(
    () => db.comments.where('issueKey').equals(issueId).sortBy('created_at'),
    [issueId]
  );
  const timelineEvents = useLiveQuery(
    () => db.timeline.where('issueKey').equals(issueId).sortBy('created_at'),
    [issueId]
  );
  const milestoneIssues = useLiveQuery(
    async () => {
      if (!issue?.milestoneNumber) return [];
      return db.issues
        .where('repoFullName')
        .equals(issue.repoFullName)
        .filter((i) => i.milestoneNumber === issue.milestoneNumber)
        .toArray();
    },
    [issue?.repoFullName, issue?.milestoneNumber]
  );

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingBody, setEditingBody] = useState(false);
  const [bodyDraft, setBodyDraft] = useState('');
  const [bodyTab, setBodyTab] = useState<'write' | 'preview'>('write');
  const [livePulse, setLivePulse] = useState(false);
  const [highlightedCommentIds, setHighlightedCommentIds] = useState<Set<string>>(() => new Set());
  const [newUpdatesCount, setNewUpdatesCount] = useState(0);

  const bodyEditBaseRef = useRef<string>('');
  const mainScrollRef = useRef<HTMLElement>(null);

  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');

  const [commentBody, setCommentBody] = useState('');
  const commentTouchedRef = useRef(false);
  const [commentTab, setCommentTab] = useState<'write' | 'preview'>('write');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);

  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedGithubLink, setCopiedGithubLink] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [deepLinkState, setDeepLinkState] = useState<{
    status: 'idle' | 'loading' | 'auth_required' | 'not_found' | 'error';
    message?: string;
  }>({ status: 'idle' });
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
  const [milestoneMenuOpen, setMilestoneMenuOpen] = useState(false);
  const [lockMenuOpen, setLockMenuOpen] = useState(false);
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  const [assigneePickerOpen, setAssigneePickerOpen] = useState(false);
  const [labelSearch, setLabelSearch] = useState('');
  const [assigneeSearch, setAssigneeSearch] = useState('');

  const assigneeBtnRef = useRef<HTMLButtonElement>(null);
  const labelBtnRef = useRef<HTMLButtonElement>(null);
  const projectBtnRef = useRef<HTMLButtonElement>(null);
  const lockBtnRef = useRef<HTMLButtonElement>(null);

  // Quick property shortcuts inside Issue Detail (S, P, A, L, M)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        setStatusMenuOpen(true);
      } else if (k === 't') {
        e.preventDefault();
        setTypeMenuOpen(true);
      } else if (k === 'p') {
        e.preventDefault();
        setPriorityMenuOpen(true);
      } else if (k === 'a') {
        e.preventDefault();
        setAssigneeSearch('');
        setAssigneePickerOpen(true);
      } else if (k === 'l') {
        e.preventDefault();
        setLabelSearch('');
        setLabelPickerOpen(true);
      } else if (k === 'm') {
        e.preventDefault();
        setMilestoneMenuOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Watch open issue for adaptive 0-cost ETag live updates
  useEffect(() => {
    const unwatch = syncEngine.watchIssue(issueId);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const unsubRemote = syncEngine.onRemoteUpdate(({ issueIds, commentIds }) => {
      if (!issueIds.includes(issueId)) return;

      setLivePulse(true);
      timers.push(setTimeout(() => setLivePulse(false), 1_500));

      if (commentIds.length > 0) {
        setHighlightedCommentIds((prev) => {
          const next = new Set(prev);
          for (const cid of commentIds) next.add(cid);
          return next;
        });
        timers.push(
          setTimeout(() => {
            setHighlightedCommentIds((prev) => {
              const next = new Set(prev);
              for (const cid of commentIds) next.delete(cid);
              return next;
            });
          }, 1_800)
        );

        const el = mainScrollRef.current;
        if (el) {
          const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (distanceFromBottom > 160) {
            setNewUpdatesCount((c) => c + commentIds.length);
          }
        }
      }
    });

    return () => {
      unwatch();
      unsubRemote();
      for (const t of timers) clearTimeout(t);
    };
  }, [issueId]);

  // Prefetch details silently when opening an issue + mark as read in inbox
  useEffect(() => {
    void syncEngine.prefetchIssueDetails(issueId);
    void syncEngine.prefetchSubIssues(issueId);
    void db.readState.get(issueId).then((prev) =>
      db.readState.put({
        ...prev,
        issueKey: issueId,
        lastReadAt: new Date().toISOString(),
      })
    );
    setEditingTitle(false);
    setEditingBody(false);
    setEditingCommentId(null);
    setConfirmDeleteCommentId(null);
    setLockMenuOpen(false);
    setLabelPickerOpen(false);
    setAssigneePickerOpen(false);
    setProjectPickerOpen(false);
    setSubComposerOpen(false);
    setNewSubTitle('');
    setLinkSubQuery('');
    setNewUpdatesCount(0);
    setHighlightedCommentIds(new Set());
    commentTouchedRef.current = false;

    // Load saved comment draft from IndexedDB (cancelled if issueId changes or user starts typing first)
    let cancelled = false;
    void db.drafts.get(`comment::${issueId}`).then((d) => {
      if (cancelled || commentTouchedRef.current) return;
      setCommentBody(d?.body ?? '');
    });
    return () => {
      cancelled = true;
    };
  }, [issueId]);

  // Keep readState up to date while viewing an issue so live remote comments don't flip an open Inbox item back to unread
  useEffect(() => {
    if (!issue?.updated_at) return;
    const stamp =
      issue.updated_at > new Date().toISOString() ? issue.updated_at : new Date().toISOString();
    void db.readState.get(issueId).then((prev) => {
      if (!prev || prev.lastReadAt < issue.updated_at) {
        return db.readState.put({
          ...prev,
          issueKey: issueId,
          lastReadAt: stamp,
          dismissed: false,
        });
      }
      return undefined;
    });
  }, [issueId, issue?.updated_at]);

  // Persist comment draft
  useEffect(() => {
    const t = setTimeout(() => {
      if (commentBody.trim()) {
        void db.drafts.put({
          key: `comment::${issueId}`,
          body: commentBody,
          updatedAt: new Date().toISOString(),
        });
      } else {
        void db.drafts.delete(`comment::${issueId}`);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [issueId, commentBody]);

  // Interleave comments and timeline events chronologically
  const activityFeed = useMemo(() => {
    type FeedItem =
      | { kind: 'comment'; created_at: string; data: GitHubComment }
      | { kind: 'event'; created_at: string; data: GitHubTimelineEvent };

    const items: FeedItem[] = [];
    for (const c of comments ?? []) {
      items.push({ kind: 'comment', created_at: c.created_at, data: c });
    }
    for (const ev of timelineEvents ?? []) {
      items.push({ kind: 'event', created_at: ev.created_at, data: ev });
    }
    items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return items;
  }, [comments, timelineEvents]);

  // If opened via direct deep link and not in IndexedDB yet, fetch on demand from GitHub
  useEffect(() => {
    if (issue) {
      setDeepLinkState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setDeepLinkState({ status: 'loading' });
    void syncEngine.resolveDeepLinkIssue(issueId).then((res) => {
      if (cancelled) return;
      if (res.status === 'found') {
        if (res.canonicalIssueId && res.canonicalIssueId !== issueId) {
          onOpenIssue(res.canonicalIssueId);
        }
        setDeepLinkState({ status: 'idle' });
      } else {
        setDeepLinkState({ status: res.status, message: res.message });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [issueId, Boolean(issue)]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!issue) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-[var(--text-muted)] gap-3 px-6 text-center">
        {deepLinkState.status === 'loading' ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-fg)]" />
            <p className="text-[13px]">Loading {issueId} from GitHub…</p>
          </>
        ) : (
          <>
            <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
              {deepLinkState.message ?? 'Issue not found in local cache.'}
            </p>
            <button
              type="button"
              onClick={onBack}
              className="px-3 h-[28px] rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] text-[12.5px] cursor-pointer"
            >
              Back to issues
            </button>
          </>
        )}
      </div>
    );
  }

  const currentIdx = orderedIssueIds.indexOf(issue.id);
  const prevId = currentIdx > 0 ? orderedIssueIds[currentIdx - 1] : null;
  const nextId = currentIdx >= 0 && currentIdx < orderedIssueIds.length - 1 ? orderedIssueIds[currentIdx + 1] : null;

  const nativeState = getIssueNativeState(issue);
  const displayLabels = issue.labels;
  const tasks = parseTaskStats(issue.body);
  const repoShort = issue.repoFullName.split('/')[1] ?? issue.repoFullName;
  const ownerLogin = issue.repoFullName.split('/')[0]?.toLowerCase() ?? '';

  const ownerIssueTypes = issueTypes.filter(
    (t) => t.ownerLogin.toLowerCase() === ownerLogin && t.isEnabled !== false
  );
  const ownerIssueFields = issueFields.filter(
    (f) => f.ownerLogin.toLowerCase() === ownerLogin
  );
  const fieldValueById = new Map<number, IssueFieldValueEntry>(
    (issue.issueFieldValues ?? []).map((v) => [v.fieldId, v])
  );

  const repoLabels = labels.filter((l) => l.repoFullName === issue.repoFullName);
  const filteredRepoLabels = repoLabels.filter((l) =>
    l.name.toLowerCase().includes(labelSearch.trim().toLowerCase())
  );
  const repoMilestones = milestones.filter((m) => m.repoFullName === issue.repoFullName);
  const activeMilestone = repoMilestones.find((m) => m.number === issue.milestoneNumber);

  const cachedSubList = subIssues ?? [];
  const subTotal = Math.max(issue.subIssuesSummary?.total ?? 0, cachedSubList.length);
  const subCompleted =
    issue.subIssuesLoadedAt || cachedSubList.length >= subTotal
      ? cachedSubList.filter((s) => s.state === 'closed').length
      : Math.max(
          issue.subIssuesSummary?.completed ?? 0,
          cachedSubList.filter((s) => s.state === 'closed').length
        );

  const candidateSubIssues = (repoIssuesForPicker ?? [])
    .filter(
      (candidate) =>
        candidate.id !== issue.id &&
        candidate.id !== issue.parentIssueKey &&
        candidate.parentIssueKey !== issue.id &&
        (!linkSubQuery.trim() ||
          candidate.title.toLowerCase().includes(linkSubQuery.trim().toLowerCase()) ||
          `#${candidate.number}`.includes(linkSubQuery.trim()))
    )
    .slice(0, 12);

  const issueProjectItems = projectItems.filter((pi) => pi.issueKey === issue.id);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const assignedProjectIds = new Set(issueProjectItems.map((pi) => pi.projectId));

  // Merge official GraphQL linked PRs with REST timeline cross-referenced PRs (fallback when PR scope not yet granted)
  const linkedPullRequests: LinkedPullRequest[] = (() => {
    const byNum = new Map<number, LinkedPullRequest>();
    for (const pr of issue.linkedPullRequests ?? []) {
      byNum.set(pr.number, pr);
    }
    for (const ev of timelineEvents ?? []) {
      const src = ev.source?.issue;
      if (
        ev.event === 'cross-referenced' &&
        src?.isPullRequest &&
        typeof src.number === 'number' &&
        typeof src.html_url === 'string' &&
        /^https:\/\/github\.com\//i.test(src.html_url) &&
        !byNum.has(src.number)
      ) {
        const state: LinkedPullRequest['state'] = src.merged
          ? 'merged'
          : src.state === 'closed'
            ? 'closed'
            : 'open';
        byNum.set(src.number, {
          number: src.number,
          title: src.title || `Pull request #${src.number}`,
          state,
          isDraft: state === 'open' ? Boolean(src.isDraft) : false,
          url: src.html_url,
        });
      }
    }
    return Array.from(byNum.values());
  })();
  const filteredProjects = projects.filter(
    (p) =>
      !projectSearch.trim() ||
      p.title.toLowerCase().includes(projectSearch.trim().toLowerCase()) ||
      p.ownerLogin.toLowerCase().includes(projectSearch.trim().toLowerCase())
  );

  const handleCreateSubIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubTitle.trim()) return;
    await syncEngine.createSubIssueLocal(issue.id, { title: newSubTitle.trim() });
    setNewSubTitle('');
    setSubIssuesOpen(true);
  };

  const handleSaveTitle = () => {
    setEditingTitle(false);
    if (titleDraft.trim() && titleDraft.trim() !== issue.title) {
      void syncEngine.updateIssueLocal(issue.id, { title: titleDraft.trim() });
    }
  };

  const handleSaveBody = () => {
    setEditingBody(false);
    if (bodyDraft !== issue.body) {
      void syncEngine.updateIssueLocal(issue.id, { body: bodyDraft });
    }
  };

  const handleToggleTask = (taskIndex: number) => {
    const nextBody = toggleTaskInMarkdown(issue.body, taskIndex);
    if (nextBody !== issue.body) {
      void syncEngine.updateIssueLocal(issue.id, { body: nextBody });
    }
  };

  const handleClickIssueRef = async (refNumber: number) => {
    const targetId = `${issue.repoFullName}#${refNumber}`;
    const exists = await db.issues.get(targetId);
    if (exists) {
      onOpenIssue(targetId);
      return;
    }
    const prTargetId = `${issue.repoFullName}!${refNumber}`;
    if (onOpenPullRequest && (await db.pullRequests.get(prTargetId))) {
      onOpenPullRequest(prTargetId);
      return;
    }
    window.open(
      `https://github.com/${issue.repoFullName}/issues/${refNumber}`,
      '_blank',
      'noopener,noreferrer'
    );
  };

  const handlePostComment = async (alsoChangeState?: 'close' | 'reopen') => {
    const trimmed = commentBody.trim();
    if (trimmed) {
      await syncEngine.createCommentLocal(issue.id, trimmed);
      setCommentBody('');
      await db.drafts.delete(`comment::${issueId}`);
    }
    if (alsoChangeState === 'close') {
      await syncEngine.updateIssueLocal(issue.id, { nativeState: 'done' });
    } else if (alsoChangeState === 'reopen') {
      await syncEngine.updateIssueLocal(issue.id, { nativeState: 'todo' });
    }
  };

  const handleToggleLabel = (labelName: string) => {
    const exists = issue.labels.includes(labelName);
    const next = exists ? issue.labels.filter((l) => l !== labelName) : [...issue.labels, labelName];
    void syncEngine.updateIssueLocal(issue.id, { labels: next });
  };

  const handleToggleAssignee = (user: GitHubUser) => {
    const exists = issue.assignees.some((a) => a.login === user.login);
    const next = exists
      ? issue.assignees.filter((a) => a.login !== user.login)
      : [...issue.assignees, user];
    void syncEngine.updateIssueLocal(issue.id, { assignees: next });
  };

  const handleCopyUrl = () => {
    void navigator.clipboard?.writeText(buildIssueShareUrl(issue));
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1600);
  };

  const handleCopyGithubUrl = () => {
    void navigator.clipboard?.writeText(issue.html_url);
    setCopiedGithubLink(true);
    setTimeout(() => setCopiedGithubLink(false), 1600);
  };

  const handleCopyId = () => {
    void navigator.clipboard?.writeText(`#${issue.number}`);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1600);
  };

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Top Breadcrumb Bar (matching reference: ID + truncated title) */}
      <header className="h-[46px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title="Back to issues (Esc)"
            className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <nav aria-label="Issue breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0 hidden sm:inline"
            >
              Issues
            </button>
            <ChevronRight className="w-3 h-3 text-[var(--text-faint)] shrink-0 hidden sm:inline" />
            {parentIssue && (
              <>
                <button
                  type="button"
                  onClick={() => onOpenIssue(parentIssue.id)}
                  className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] truncate max-w-[200px] cursor-pointer"
                  title={`Parent issue: #${parentIssue.number} ${parentIssue.title}`}
                >
                  <span className="font-mono-tabular text-[var(--text-muted)] shrink-0">
                    #{parentIssue.number}
                  </span>
                  <span className="truncate">{parentIssue.title}</span>
                </button>
                <ChevronRight className="w-3 h-3 text-[var(--text-faint)] shrink-0" />
              </>
            )}
            <span className="font-mono-tabular text-[var(--text-muted)] shrink-0">
              {!parentIssue && `${repoShort} `}
              {issue.number > 0 ? `#${issue.number}` : 'NEW'}
            </span>
            <span className="text-[var(--text-primary)] font-medium truncate">{issue.title}</span>
          </nav>

          {issue.syncStatus === 'error' && (
            <span
              title={issue.lastSyncError}
              className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--danger-soft)] text-[var(--danger)] shrink-0"
            >
              Sync error
            </span>
          )}
          {issue.locked && (
            <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
              <Lock className="w-2.5 h-2.5" />
              Locked
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {syncRuntime && (
            <LiveSyncIndicator
              syncRuntime={syncRuntime}
              livePollingEnabled={livePollingEnabled}
              rateBudgets={rateBudgets}
              pulsing={livePulse}
              onSyncNow={() => void syncEngine.pollOpenIssue(issueId, { force: true })}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}
          {currentIdx >= 0 && (
            <div className="flex items-center gap-1">
              <span className="text-[12px] text-[var(--text-muted)] tabular-nums mr-1">
                {currentIdx + 1} / {orderedIssueIds.length}
              </span>
              <button
                type="button"
                disabled={!prevId}
                onClick={() => prevId && onOpenIssue(prevId)}
                title="Previous issue"
                className="w-7 h-7 flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!nextId}
                onClick={() => nextId && onOpenIssue(nextId)}
                title="Next issue"
                className="w-7 h-7 flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Two-Column Split */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Main Content Column */}
        <main
          ref={mainScrollRef}
          onScroll={(e) => {
            if (newUpdatesCount > 0) {
              const el = e.currentTarget;
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
                setNewUpdatesCount(0);
              }
            }
          }}
          className="flex-1 min-w-0 overflow-y-auto px-6 md:px-12 py-8 relative"
        >
          <div className="max-w-[780px] mx-auto space-y-6">
            {/* Inline Editable Title */}
            <div>
              {editingTitle ? (
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={handleSaveTitle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveTitle();
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                  className="w-full text-[22px] font-semibold tracking-[-0.02em] bg-[var(--bg-input)] border border-[var(--accent)] rounded-[6px] px-2.5 py-1 text-[var(--text-primary)] outline-none"
                />
              ) : (
                <h1
                  onClick={() => {
                    setTitleDraft(issue.title);
                    setEditingTitle(true);
                  }}
                  title="Click to edit title"
                  className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-[1.26] cursor-text hover:bg-[var(--bg-hover)] rounded-[7px] -mx-2 px-2 py-0.5 transition-colors"
                >
                  {issue.title}
                </h1>
              )}
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
                <div className="flex items-center gap-2 flex-wrap">
                  <UserAvatar user={issue.user} size={16} />
                  <span className="text-[var(--text-secondary)] font-medium">{issue.user.name ?? issue.user.login}</span>
                  <span>opened {formatRelativeDate(issue.created_at)}</span>
                  {tasks.total > 0 && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 text-[var(--text-secondary)] tabular-nums">
                        <CheckSquare className="w-3 h-3 text-[var(--accent)]" />
                        {tasks.completed}/{tasks.total} tasks
                      </span>
                    </>
                  )}
                </div>
                {!editingBody && (
                  <button
                    type="button"
                    onClick={() => {
                      bodyEditBaseRef.current = issue.body;
                      setBodyDraft(issue.body);
                      setBodyTab('write');
                      setEditingBody(true);
                    }}
                    className="flex items-center gap-1 h-[24px] px-2 rounded-[5px] text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
                  >
                    <Edit3 className="w-3 h-3" />
                    <span>Edit</span>
                  </button>
                )}
              </div>
            </div>

            {/* Description Block */}
            <section className="relative">
              {editingBody ? (
                <div className="rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-input)] overflow-hidden">
                  <div className="flex items-center justify-between px-3 h-[34px] border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setBodyTab('write')}
                        className={`px-2.5 h-[24px] rounded-[5px] text-[12px] font-medium cursor-pointer ${
                          bodyTab === 'write'
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                        }`}
                      >
                        Write
                      </button>
                      <button
                        type="button"
                        onClick={() => setBodyTab('preview')}
                        className={`px-2.5 h-[24px] rounded-[5px] text-[12px] font-medium cursor-pointer ${
                          bodyTab === 'preview'
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                        }`}
                      >
                        Preview
                      </button>
                    </div>
                    <span className="text-[11px] text-[var(--text-muted)]">⌘↵ to save</span>
                  </div>
                  {issue.body !== bodyEditBaseRef.current && (
                    <div className="px-3 py-1.5 bg-[var(--warning-soft)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[12px] text-[var(--warning-fg)]">
                      <span>Description was updated on GitHub while you were editing.</span>
                      <button
                        type="button"
                        onClick={() => {
                          bodyEditBaseRef.current = issue.body;
                          setBodyDraft(issue.body);
                        }}
                        className="font-medium underline hover:opacity-80 cursor-pointer shrink-0"
                      >
                        Load latest
                      </button>
                    </div>
                  )}
                  {bodyTab === 'write' ? (
                    <textarea
                      autoFocus
                      value={bodyDraft}
                      onChange={(e) => setBodyDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveBody();
                        }
                        if (e.key === 'Escape') setEditingBody(false);
                      }}
                      rows={9}
                      placeholder="Write a description using GitHub-Flavored Markdown..."
                      className="w-full p-3.5 bg-transparent border-none outline-none text-[13.5px] leading-relaxed font-mono-tabular text-[var(--text-primary)] resize-y"
                    />
                  ) : (
                    <div className="p-4 min-h-[160px]">
                      <MarkdownRenderer markdown={bodyDraft || '_Nothing to preview._'} />
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <button
                      type="button"
                      onClick={() => setEditingBody(false)}
                      className="h-[28px] px-3 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveBody}
                      className="h-[28px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
                    >
                      Save changes
                    </button>
                  </div>
                </div>
              ) : (
                <div className="relative">
                  {issue.body.trim() ? (
                    <MarkdownRenderer
                      markdown={issue.body}
                      repoFullName={issue.repoFullName}
                      onToggleTask={handleToggleTask}
                      onClickIssueRef={(n) => void handleClickIssueRef(n)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        bodyEditBaseRef.current = '';
                        setBodyDraft('');
                        setEditingBody(true);
                      }}
                      className="text-[13.5px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
                    >
                      Add description…
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Reactions Bar */}
            <div className="pt-1 pb-2 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <ReactionBar
                reactions={issue.reactions}
                onToggle={(content) => void syncEngine.toggleIssueReactionLocal(issue.id, content)}
              />
            </div>

            {/* Native GitHub Sub-issues Section (matches Screenshot 2) */}
            <section className="space-y-2 pb-2 border-b border-[var(--border-subtle)]">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-expanded={subIssuesOpen}
                  onClick={() => setSubIssuesOpen((v) => !v)}
                  className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)] hover:text-[var(--text-primary)] cursor-pointer select-none"
                >
                  {subIssuesOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  )}
                  <span>Sub-issues</span>
                  {subTotal > 0 && (
                    <SubIssueProgressPill
                      completed={subCompleted}
                      total={subTotal}
                      variant="inline"
                    />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSubIssuesOpen(true);
                    setSubComposerOpen((v) => !v);
                    setSubComposerMode('create');
                  }}
                  title="Add sub-issue"
                  aria-label="Add sub-issue"
                  className="h-[26px] px-2 rounded-[6px] inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {subTotal === 0 && <span>Add sub-issues</span>}
                </button>
              </div>

              {subIssuesOpen && (
                <div className="space-y-1">
                  {cachedSubList.map((child) => {
                    const childState = getIssueNativeState(child);
                    return (
                      <div
                        key={child.id}
                        onClick={() => onOpenIssue(child.id)}
                        className="group flex items-center justify-between gap-2.5 h-[36px] px-2 -mx-2 rounded-[7px] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            title={child.state === 'open' ? 'Mark sub-issue completed' : 'Reopen sub-issue'}
                            onClick={(e) => {
                              e.stopPropagation();
                              void syncEngine.updateIssueLocal(child.id, {
                                nativeState: child.state === 'open' ? 'done' : 'todo',
                              });
                            }}
                            className="w-5 h-5 flex items-center justify-center rounded hover:bg-[var(--bg-active)] cursor-pointer shrink-0"
                          >
                            <StatusIcon status={NATIVE_STATE_META[childState].iconKind} size={14} />
                          </button>
                          <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0">
                            {child.number > 0 ? `#${child.number}` : 'NEW'}
                          </span>
                          <span
                            className={`text-[13px] truncate ${
                              child.state === 'closed'
                                ? 'text-[var(--text-muted)]'
                                : 'text-[var(--text-primary)] font-medium'
                            }`}
                          >
                            {child.title}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {child.assignees.length > 0 && (
                            <AvatarStack users={child.assignees} size={18} max={2} />
                          )}
                          <button
                            type="button"
                            title="Remove from sub-issues"
                            aria-label={`Unlink #${child.number}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void syncEngine.detachSubIssueLocal(issue.id, child.id);
                            }}
                            className="opacity-0 group-hover:opacity-100 w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-active)] transition-opacity cursor-pointer"
                          >
                            <Unlink className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {subComposerOpen && (
                    <div className="mt-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)]/80 p-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSubComposerMode('create')}
                            className={`h-[24px] px-2 rounded-[5px] text-[11.5px] font-medium cursor-pointer ${
                              subComposerMode === 'create'
                                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                            }`}
                          >
                            Create new
                          </button>
                          <button
                            type="button"
                            onClick={() => setSubComposerMode('link')}
                            className={`h-[24px] px-2 rounded-[5px] text-[11.5px] font-medium cursor-pointer ${
                              subComposerMode === 'link'
                                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                            }`}
                          >
                            Add existing
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSubComposerOpen(false)}
                          aria-label="Close sub-issue composer"
                          className="w-5 h-5 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {subComposerMode === 'create' ? (
                        <form onSubmit={(e) => void handleCreateSubIssue(e)} className="flex items-center gap-2">
                          <input
                            type="text"
                            autoFocus
                            value={newSubTitle}
                            onChange={(e) => setNewSubTitle(e.target.value)}
                            placeholder="Sub-issue title…"
                            className="flex-1 min-w-0 h-[30px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none"
                          />
                          <button
                            type="submit"
                            disabled={!newSubTitle.trim()}
                            className="h-[30px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-40 text-white text-[12px] font-medium cursor-pointer"
                          >
                            Create
                          </button>
                        </form>
                      ) : (
                        <div className="space-y-1.5">
                          <div className="relative flex items-center">
                            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 pointer-events-none" />
                            <input
                              type="text"
                              autoFocus
                              value={linkSubQuery}
                              onChange={(e) => setLinkSubQuery(e.target.value)}
                              placeholder="Search existing issues by #number or title…"
                              className="w-full h-[30px] pl-8 pr-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none"
                            />
                          </div>
                          <div className="max-h-[180px] overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                            {candidateSubIssues.length === 0 ? (
                              <div className="px-3 py-3 text-center text-[12px] text-[var(--text-muted)]">
                                No matching issues in this repository.
                              </div>
                            ) : (
                              candidateSubIssues.map((cand) => (
                                <button
                                  key={cand.id}
                                  type="button"
                                  onClick={() => {
                                    void syncEngine.attachSubIssueLocal(issue.id, cand.id);
                                    setLinkSubQuery('');
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 h-[32px] text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                                >
                                  <StatusIcon
                                    status={NATIVE_STATE_META[getIssueNativeState(cand)].iconKind}
                                    size={13}
                                  />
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
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Activity & Comments Feed */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Activity
                </h2>
                <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                  {comments?.length ?? 0} comment{(comments?.length ?? 0) === 1 ? '' : 's'}
                </span>
              </div>

              <div className="space-y-3">
                {/* Created event */}
                <div className="flex items-center gap-2.5 text-[12px] text-[var(--text-muted)] py-0.5">
                  <UserAvatar user={issue.user} size={18} />
                  <span>
                    <strong className="font-medium text-[var(--text-secondary)]">
                      {issue.user.name ?? issue.user.login}
                    </strong>{' '}
                    created this issue ·{' '}
                    <time title={formatFullDate(issue.created_at)}>{formatRelativeDate(issue.created_at)}</time>
                  </span>
                </div>

                {activityFeed.map((item) => {
                  if (item.kind === 'event') {
                    return (
                      <TimelineEventRow
                        key={item.data.id}
                        event={item.data}
                        repoFullName={issue.repoFullName}
                        onClickIssueRef={(n) => void handleClickIssueRef(n)}
                        onOpenPullRequest={onOpenPullRequest}
                      />
                    );
                  }

                  const c = item.data;
                  const isEditing = editingCommentId === c.id;
                  const isConfirmDelete = confirmDeleteCommentId === c.id;
                  const isHighlighted = highlightedCommentIds.has(c.id);

                  return (
                    <div
                      key={c.id}
                      className={`rounded-[8px] border p-4 space-y-3 transition-colors duration-700 ${
                        isHighlighted
                          ? 'bg-[var(--accent-soft)]/50 border-[var(--accent)]/40'
                          : 'bg-[var(--bg-surface)]/75 border-[var(--border-subtle)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[12.5px]">
                          <UserAvatar user={c.user} size={20} />
                          <span className="font-medium text-[var(--text-primary)]">
                            {c.user.name ?? c.user.login}
                          </span>
                          <span className="text-[var(--text-muted)]" title={formatFullDate(c.created_at)}>
                            {formatRelativeDate(c.created_at)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            title="Quote reply"
                            onClick={() => {
                              const quoted = c.body
                                .split('\n')
                                .map((line) => `> ${line}`)
                                .join('\n');
                              commentTouchedRef.current = true;
                              setCommentBody((prev) => (prev ? `${prev}\n\n${quoted}\n\n` : `${quoted}\n\n`));
                            }}
                            className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            <Quote className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Edit comment"
                            onClick={() => {
                              setEditingCommentId(c.id);
                              setEditingCommentBody(c.body);
                            }}
                            className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {isConfirmDelete ? (
                            <div className="flex items-center gap-1 ml-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteCommentId(null);
                                  void syncEngine.deleteCommentLocal(c.id);
                                }}
                                className="px-2 h-[22px] rounded bg-[var(--danger)] text-white text-[11px] font-medium cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteCommentId(null)}
                                className="px-1.5 h-[22px] rounded text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              title="Delete comment"
                              onClick={() => setConfirmDeleteCommentId(c.id)}
                              className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {isEditing ? (
                        <div className="space-y-2">
                          <textarea
                            autoFocus
                            value={editingCommentBody}
                            onChange={(e) => setEditingCommentBody(e.target.value)}
                            rows={4}
                            className="w-full p-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[13px] text-[var(--text-primary)] outline-none resize-y"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingCommentId(null)}
                              className="h-[26px] px-2.5 rounded-[5px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void syncEngine.updateCommentLocal(c.id, editingCommentBody);
                                setEditingCommentId(null);
                              }}
                              className="h-[26px] px-3 rounded-[5px] bg-[var(--accent)] text-white text-[12px] font-medium cursor-pointer"
                            >
                              Update comment
                            </button>
                          </div>
                        </div>
                      ) : (
                        <MarkdownRenderer
                          markdown={c.body}
                          repoFullName={issue.repoFullName}
                          onClickIssueRef={(n) => void handleClickIssueRef(n)}
                        />
                      )}

                      <ReactionBar
                        reactions={c.reactions}
                        compact
                        onToggle={(content) => void syncEngine.toggleCommentReactionLocal(c.id, content)}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Comment Composer */}
              {issue.locked ? (
                <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 flex items-center justify-between text-[12.5px] text-[var(--text-muted)]">
                  <span className="flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5" />
                    Conversation locked ({issue.active_lock_reason ?? 'restricted'}).
                  </span>
                  <button
                    type="button"
                    onClick={() => void syncEngine.toggleIssueLockLocal(issue.id, false)}
                    className="text-[12px] text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    Unlock conversation
                  </button>
                </div>
              ) : (
                <div className="rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)]/80 overflow-hidden">
                  <div className="flex items-center justify-between px-3 h-[34px] border-b border-[var(--border-subtle)]">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setCommentTab('write')}
                        className={`px-2.5 h-[22px] rounded-[5px] text-[12px] font-medium cursor-pointer ${
                          commentTab === 'write'
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                        }`}
                      >
                        Write
                      </button>
                      <button
                        type="button"
                        onClick={() => setCommentTab('preview')}
                        className={`px-2.5 h-[22px] rounded-[5px] text-[12px] font-medium cursor-pointer ${
                          commentTab === 'preview'
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                        }`}
                      >
                        Preview
                      </button>
                    </div>
                    <span className="text-[11px] text-[var(--text-muted)]">Markdown supported · ⌘↵ to post</span>
                  </div>

                  {commentTab === 'write' ? (
                    <textarea
                      value={commentBody}
                      onChange={(e) => {
                        commentTouchedRef.current = true;
                        setCommentBody(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && commentBody.trim()) {
                          e.preventDefault();
                          void handlePostComment();
                        }
                      }}
                      rows={3}
                      placeholder="Leave a comment…"
                      className="w-full p-3.5 bg-transparent border-none outline-none text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] resize-y"
                    />
                  ) : (
                    <div className="p-3.5 min-h-[84px]">
                      <MarkdownRenderer markdown={commentBody || '_Nothing to preview._'} />
                    </div>
                  )}

                  <div className="px-3 py-2 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePostComment(issue.state === 'open' ? 'close' : 'reopen')}
                      className="h-[28px] px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {issue.state === 'open'
                        ? commentBody.trim()
                          ? 'Close with comment'
                          : 'Close issue'
                        : commentBody.trim()
                          ? 'Reopen with comment'
                          : 'Reopen issue'}
                    </button>
                    <button
                      type="button"
                      disabled={!commentBody.trim()}
                      onClick={() => void handlePostComment()}
                      className="h-[28px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-40 text-white text-[12px] font-medium cursor-pointer"
                    >
                      Comment
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>
          {newUpdatesCount > 0 && (
            <div className="sticky bottom-3 flex justify-center pointer-events-none">
              <button
                type="button"
                onClick={() => {
                  setNewUpdatesCount(0);
                  mainScrollRef.current?.scrollTo({
                    top: mainScrollRef.current.scrollHeight,
                    behavior: 'smooth',
                  });
                }}
                className="pointer-events-auto h-[30px] px-3.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium shadow-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
                <span>
                  {newUpdatesCount} new update{newUpdatesCount === 1 ? '' : 's'}
                </span>
              </button>
            </div>
          )}
        </main>

        {/* Right Properties Sidebar */}
        <aside className="w-[268px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-y-auto px-5 py-4 space-y-6 hidden md:block">
          {/* Top Quick Action Pills (Copy Cubic URL, Copy GitHub URL, Copy #ID, Open on GitHub) */}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={handleCopyUrl}
              title={copiedLink ? 'Copied Cubic link!' : 'Copy Cubic issue link'}
              aria-label="Copy Cubic issue link"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Link2 className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={handleCopyGithubUrl}
              title={copiedGithubLink ? 'Copied GitHub link!' : 'Copy GitHub issue link'}
              aria-label="Copy GitHub issue link"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedGithubLink ? (
                <Check className="w-3.5 h-3.5 text-[var(--success)]" />
              ) : (
                <Github className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={handleCopyId}
              title={copiedId ? 'Copied issue number!' : 'Copy issue number'}
              aria-label="Copy issue number"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedId ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
            <a
              href={issue.html_url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open on GitHub"
              aria-label="Open on GitHub"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {/* Primary Properties (100% Native GitHub: State, Type, Assignees) */}
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--text-muted)]">Properties</div>
            <div className="space-y-0.5">
              {/* Native GitHub Issue Status */}
              <SelectMenu
                ariaLabel="Issue status"
                searchPlaceholder="Change status…"
                shortcutKey="S"
                showIndexShortcuts
                showChevron={false}
                variant="ghost"
                align="right"
                menuWidth={224}
                open={statusMenuOpen}
                onOpenChange={setStatusMenuOpen}
                value={nativeState}
                onChange={(next) => void syncEngine.updateIssueLocal(issue.id, { nativeState: next })}
                options={NATIVE_STATE_ORDER.map((s) => ({
                  value: s,
                  label: NATIVE_STATE_META[s].label,
                  icon: <StatusIcon status={NATIVE_STATE_META[s].iconKind} size={15} />,
                }))}
              />

              {/* Native GitHub Issue Type */}
              {(ownerIssueTypes.length > 0 || issue.issueType) && (
                <SelectMenu
                  ariaLabel="Issue type"
                  searchPlaceholder="Set type…"
                  shortcutKey="T"
                  showIndexShortcuts
                  showChevron={false}
                  variant="ghost"
                  align="right"
                  menuWidth={224}
                  open={typeMenuOpen}
                  onOpenChange={setTypeMenuOpen}
                  value={issue.issueType?.name ?? ''}
                  onChange={(next) => {
                    if (!next) {
                      void syncEngine.updateIssueLocal(issue.id, { issueType: null });
                    } else {
                      const matched = ownerIssueTypes.find((t) => t.name === next);
                      void syncEngine.updateIssueLocal(issue.id, {
                        issueType: { id: matched?.githubId, name: next, color: matched?.color },
                      });
                    }
                  }}
                  options={[
                    {
                      value: '',
                      label: 'Set type',
                      icon: <Shapes className="w-[15px] h-[15px] text-[var(--text-muted)]" />,
                      muted: true,
                    },
                    ...ownerIssueTypes.map((t) => ({
                      value: t.name,
                      label: t.name,
                      icon: (
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: githubColorToHex(t.color) }}
                        />
                      ),
                    })),
                    ...(issue.issueType &&
                    !ownerIssueTypes.some(
                      (t) => t.name.toLowerCase() === issue.issueType!.name.toLowerCase()
                    )
                      ? [
                          {
                            value: issue.issueType.name,
                            label: issue.issueType.name,
                            icon: (
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: githubColorToHex(issue.issueType.color) }}
                              />
                            ),
                          },
                        ]
                      : []),
                  ]}
                />
              )}

              {/* Assignees (Portaled popover — never clipped!) */}
              <div>
                <button
                  ref={assigneeBtnRef}
                  type="button"
                  onClick={() => {
                    setAssigneeSearch('');
                    setAssigneePickerOpen((v) => !v);
                  }}
                  className={`w-full flex items-center gap-2.5 min-h-[32px] py-1 px-2.5 -mx-2.5 rounded-[7px] hover:bg-[var(--bg-hover)] text-left cursor-pointer transition-colors ${
                    assigneePickerOpen ? 'bg-[var(--bg-hover)]' : ''
                  }`}
                >
                  {issue.assignees.length > 0 ? (
                    <div className="flex flex-col gap-1.5 flex-1">
                      {issue.assignees.map((a) => (
                        <span key={a.login} className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                          <UserAvatar user={a} size={18} />
                          <span className="truncate">{a.name ?? a.login}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="flex items-center gap-2 text-[13px] text-[var(--text-muted)]">
                      <UserCircle2 className="w-[15px] h-[15px]" />
                      <span>Assign…</span>
                    </span>
                  )}
                </button>

                <AnchoredPopover
                  open={assigneePickerOpen}
                  onClose={() => setAssigneePickerOpen(false)}
                  anchorRef={assigneeBtnRef}
                  width={252}
                  placement="bottom-end"
                >
                  <div className="flex items-center gap-2 px-3 h-[38px] border-b border-[var(--border-subtle)]">
                    <input
                      type="text"
                      autoFocus
                      value={assigneeSearch}
                      onChange={(e) => setAssigneeSearch(e.target.value)}
                      placeholder="Assign to…"
                      className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                    />
                    <kbd className="kbd-key">A</kbd>
                  </div>
                  <div className="p-1.5 max-h-[260px] overflow-y-auto space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        void syncEngine.updateIssueLocal(issue.id, { assignees: [] });
                        setAssigneePickerOpen(false);
                      }}
                      className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <UserCircle2 className="w-4 h-4 text-[var(--text-muted)]" />
                        <span>No assignee</span>
                      </span>
                      <span className="flex items-center gap-2">
                        {issue.assignees.length === 0 && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                        <span className="text-[11.5px] font-mono-tabular text-[var(--text-muted)]">0</span>
                      </span>
                    </button>

                    {collaborators.length > 0 && (
                      <div className="px-2.5 pt-2 pb-1 text-[11.5px] font-medium text-[var(--text-muted)]">
                        Collaborators
                      </div>
                    )}

                    {collaborators
                      .filter(
                        (u) =>
                          !assigneeSearch.trim() ||
                          (u.name ?? u.login).toLowerCase().includes(assigneeSearch.trim().toLowerCase())
                      )
                      .map((u, idx) => {
                        const assigned = issue.assignees.some((a) => a.login === u.login);
                        return (
                          <button
                            key={u.login}
                            type="button"
                            onClick={() => handleToggleAssignee(u)}
                            className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            <span className="flex items-center gap-2.5 truncate">
                              <UserAvatar user={u} size={18} />
                              <span className="truncate">{u.name ?? u.login}</span>
                            </span>
                            <span className="flex items-center gap-2 shrink-0">
                              {assigned && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                              {idx < 9 && (
                                <span className="text-[11.5px] font-mono-tabular text-[var(--text-muted)]">
                                  {idx + 1}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                  </div>
                </AnchoredPopover>
              </div>
            </div>
          </div>

          {/* Native GitHub Issue Fields (Priority, Effort, Dates, custom fields) */}
          {ownerIssueFields.length > 0 && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">Fields</span>
              <div className="space-y-1">
                {ownerIssueFields.map((field) => {
                  const valEntry = fieldValueById.get(field.fieldId);
                  const isPriorityField = field.name.toLowerCase() === 'priority';

                  if (field.dataType === 'single_select') {
                    const currentVal = typeof valEntry?.value === 'string' ? valEntry.value : '';
                    return (
                      <div key={field.id} className="flex items-center justify-between gap-2">
                        <span className="text-[12px] text-[var(--text-muted)] truncate max-w-[92px]">
                          {field.name}
                        </span>
                        <div className="flex-1 min-w-0">
                          <SelectMenu
                            ariaLabel={field.name}
                            searchPlaceholder={`Set ${field.name.toLowerCase()}…`}
                            shortcutKey={isPriorityField ? 'P' : undefined}
                            showChevron={false}
                            variant="ghost"
                            align="right"
                            menuWidth={210}
                            open={isPriorityField ? priorityMenuOpen : undefined}
                            onOpenChange={isPriorityField ? setPriorityMenuOpen : undefined}
                            value={currentVal}
                            onChange={(next) =>
                              void syncEngine.updateIssueFieldLocal(
                                issue.id,
                                field,
                                next ? next : null
                              )
                            }
                            options={[
                              {
                                value: '',
                                label: `No ${field.name.toLowerCase()}`,
                                icon: isPriorityField ? (
                                  <PriorityIcon priority={0} size={14} />
                                ) : undefined,
                                muted: true,
                              },
                              ...(field.options ?? []).map((opt) => ({
                                value: opt.name,
                                label: opt.name,
                                icon: isPriorityField ? (
                                  <PriorityIcon priority={parsePriorityName(opt.name)} size={14} />
                                ) : (
                                  <span
                                    className="w-2.5 h-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: githubColorToHex(opt.color) }}
                                  />
                                ),
                              })),
                            ]}
                          />
                        </div>
                      </div>
                    );
                  }

                  if (field.dataType === 'date') {
                    const dateStr =
                      typeof valEntry?.value === 'string' ? valEntry.value.slice(0, 10) : '';
                    return (
                      <div key={field.id} className="flex items-center justify-between gap-2 h-[30px]">
                        <span className="text-[12px] text-[var(--text-muted)] truncate max-w-[92px]">
                          {field.name}
                        </span>
                        <div className="flex-1 flex items-center justify-end gap-1 min-w-0">
                          <Calendar className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                          <input
                            type="date"
                            aria-label={field.name}
                            value={dateStr}
                            onChange={(e) =>
                              void syncEngine.updateIssueFieldLocal(
                                issue.id,
                                field,
                                e.target.value || null
                              )
                            }
                            className="bg-transparent border-none outline-none text-[12px] text-[var(--text-primary)] cursor-pointer max-w-[126px]"
                          />
                          {dateStr && (
                            <button
                              type="button"
                              onClick={() =>
                                void syncEngine.updateIssueFieldLocal(issue.id, field, null)
                              }
                              title={`Clear ${field.name}`}
                              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }

                  if (field.dataType === 'number' || field.dataType === 'text') {
                    const strVal =
                      valEntry?.value !== null && valEntry?.value !== undefined
                        ? String(valEntry.value)
                        : '';
                    return (
                      <InlineIssueFieldInput
                        key={`${issue.id}:${field.id}:${strVal}`}
                        field={field}
                        initialValue={strVal}
                        onCommit={(val) => {
                          if (val === '') {
                            void syncEngine.updateIssueFieldLocal(issue.id, field, null);
                          } else if (field.dataType === 'number') {
                            const num = Number(val);
                            if (!Number.isNaN(num)) {
                              void syncEngine.updateIssueFieldLocal(issue.id, field, num);
                            }
                          } else {
                            void syncEngine.updateIssueFieldLocal(issue.id, field, val);
                          }
                        }}
                      />
                    );
                  }

                  return null;
                })}
              </div>
            </div>
          )}

          {/* Labels Section (Portaled to the left of Add label — zero clipping!) */}
          <div className="space-y-2.5">
            <span className="text-[12px] font-medium text-[var(--text-muted)] block">Labels</span>

            <div className="flex flex-wrap gap-1.5">
              {displayLabels.map((name) => {
                const meta = repoLabels.find((l) => l.name.toLowerCase() === name.toLowerCase());
                return (
                  <span
                    key={name}
                    className="inline-flex items-center gap-1.5 h-[25px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)]"
                  >
                    <span
                      className="w-[6.5px] h-[6.5px] rounded-full"
                      style={{ backgroundColor: `#${meta?.color ?? '6e7bf2'}` }}
                    />
                    <span>{name}</span>
                    <button
                      type="button"
                      onClick={() => handleToggleLabel(name)}
                      aria-label={`Remove ${name}`}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      ×
                    </button>
                  </span>
                );
              })}

              <button
                ref={labelBtnRef}
                type="button"
                onClick={() => {
                  setLabelSearch('');
                  setLabelPickerOpen((v) => !v);
                }}
                className={`inline-flex items-center gap-1.5 h-[28px] px-2.5 -ml-0.5 rounded-full text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  labelPickerOpen ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : ''
                }`}
              >
                <Tag className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>Add label</span>
              </button>
            </div>

            <AnchoredPopover
              open={labelPickerOpen}
              onClose={() => setLabelPickerOpen(false)}
              anchorRef={labelBtnRef}
              width={252}
              placement="left-start"
            >
              <div className="flex items-center gap-2 px-3 h-[38px] border-b border-[var(--border-subtle)]">
                <input
                  type="text"
                  autoFocus
                  value={labelSearch}
                  onChange={(e) => setLabelSearch(e.target.value)}
                  placeholder="Add labels…"
                  className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <kbd className="kbd-key">L</kbd>
              </div>
              <div className="p-1.5 max-h-[260px] overflow-y-auto space-y-0.5">
                {filteredRepoLabels.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">No labels found</div>
                ) : (
                  filteredRepoLabels.map((l) => {
                    const active = issue.labels.includes(l.name);
                    return (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => handleToggleLabel(l.name)}
                        className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: `#${l.color}` }} />
                          <span className="truncate">{l.name}</span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                      </button>
                    );
                  })
                )}
              </div>
            </AnchoredPopover>
          </div>

          {/* Project Section (GitHub Projects v2 — matches Screenshot 2) */}
          <div className="space-y-2">
            <span className="text-[12px] font-medium text-[var(--text-muted)] block">Project</span>

            {issueProjectItems.length > 0 && (
              <div className="space-y-0.5">
                {issueProjectItems.map((pi) => {
                  const proj = projectById.get(pi.projectId);
                  if (!proj) return null;
                  const statusField = proj.fields.find(
                    (f) => f.dataType === 'SINGLE_SELECT' && f.name.toLowerCase() === 'status'
                  );

                  return (
                    <ProjectSidebarRow
                      key={pi.id}
                      project={proj}
                      item={pi}
                      statusField={statusField}
                      issueId={issue.id}
                      onOpenProject={onOpenProject}
                    />
                  );
                })}
              </div>
            )}

            <div>
              <button
                ref={projectBtnRef}
                type="button"
                onClick={() => {
                  setProjectSearch('');
                  setProjectPickerOpen((v) => !v);
                }}
                className={`w-full flex items-center gap-2 h-[30px] px-2.5 -mx-2.5 rounded-[7px] text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  projectPickerOpen ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : ''
                }`}
              >
                <ProjectCubeIcon size={14} />
                <span>{issueProjectItems.length > 0 ? 'Add to another project' : 'Add to project'}</span>
              </button>

              <AnchoredPopover
                open={projectPickerOpen}
                onClose={() => setProjectPickerOpen(false)}
                anchorRef={projectBtnRef}
                width={252}
                placement="left-start"
              >
                <div className="flex items-center gap-2 px-3 h-[38px] border-b border-[var(--border-subtle)]">
                  <input
                    type="text"
                    autoFocus
                    value={projectSearch}
                    onChange={(e) => setProjectSearch(e.target.value)}
                    placeholder="Select project…"
                    className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                <div className="p-1.5 max-h-[260px] overflow-y-auto space-y-0.5">
                  {filteredProjects.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">
                      No GitHub Projects synced yet
                    </div>
                  ) : (
                    filteredProjects.map((p) => {
                      const assigned = assignedProjectIds.has(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            if (assigned) {
                              void syncEngine.removeIssueFromProjectLocal(p.id, issue.id);
                            } else {
                              void syncEngine.addIssueToProjectLocal(p.id, issue.id);
                            }
                            setProjectPickerOpen(false);
                          }}
                          className="w-full flex items-center justify-between px-2.5 h-[32px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <span className="flex items-center gap-2 truncate">
                            <ProjectCubeIcon size={13.5} className="text-[var(--text-muted)]" />
                            <span className="truncate">{p.title}</span>
                          </span>
                          {assigned && <Check className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              </AnchoredPopover>
            </div>
          </div>

          {/* Milestone Section */}
          <div className="space-y-2">
            <span className="text-[12px] font-medium text-[var(--text-muted)] block">Milestone</span>
            <SelectMenu
              ariaLabel="Milestone"
              searchPlaceholder="Set milestone…"
              shortcutKey="M"
              showChevron={false}
              variant="ghost"
              align="right"
              menuWidth={240}
              open={milestoneMenuOpen}
              onOpenChange={setMilestoneMenuOpen}
              value={issue.milestoneNumber ? String(issue.milestoneNumber) : ''}
              onChange={(next) =>
                void syncEngine.updateIssueLocal(issue.id, {
                  milestoneNumber: next ? Number(next) : null,
                })
              }
              options={[
                {
                  value: '',
                  label: 'Add to milestone',
                  icon: <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)]" />,
                  muted: true,
                },
                ...repoMilestones.map((m) => ({
                  value: String(m.number),
                  label: m.title,
                  icon: <Diamond className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
                })),
              ]}
            />
            {activeMilestone && (
              <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)] pt-0.5">
                {(() => {
                  const list = milestoneIssues ?? [];
                  const openCount = list.length > 0 ? list.filter((i) => i.state === 'open').length : activeMilestone.open_issues;
                  const closedCount = list.length > 0 ? list.filter((i) => i.state === 'closed').length : activeMilestone.closed_issues;
                  const total = openCount + closedCount;
                  const pct = total > 0 ? Math.round((closedCount / total) * 100) : 0;
                  const due = formatDueDate(activeMilestone.due_on);
                  return (
                    <>
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <ProgressRing percent={pct} size={14} />
                        <span>{pct}% complete</span>
                      </span>
                      {due && (
                        <span className={due.overdue ? 'text-[var(--danger)]' : ''}>Due {due.text}</span>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>

          {/* Linked Pull Requests Section (GraphQL official + REST timeline fallback) */}
          {linkedPullRequests.length > 0 && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">
                Pull requests
              </span>
              <div className="space-y-0.5">
                {linkedPullRequests.map((pr) => {
                  const statusLabel =
                    pr.state === 'merged'
                      ? 'Merged'
                      : pr.state === 'closed'
                        ? 'Closed'
                        : pr.isDraft
                          ? 'Draft'
                          : 'Open';
                  const prId = `${pr.repoFullName ?? issue.repoFullName}!${pr.number}`;
                  if (onOpenPullRequest) {
                    return (
                      <button
                        key={prId}
                        type="button"
                        onClick={() => onOpenPullRequest(prId)}
                        title={`${statusLabel} · #${pr.number} ${pr.title}`}
                        className="group w-full flex items-center justify-between gap-2 -mx-2.5 px-2.5 h-[30px] rounded-[7px] hover:bg-[var(--bg-hover)] text-left cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={14} />
                          <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0">
                            #{pr.number}
                          </span>
                          <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                            {pr.title}
                          </span>
                        </span>
                      </button>
                    );
                  }
                  return (
                    <a
                      key={prId}
                      href={pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${statusLabel} · #${pr.number} ${pr.title}`}
                      className="group flex items-center justify-between gap-2 -mx-2.5 px-2.5 h-[30px] rounded-[7px] hover:bg-[var(--bg-hover)] transition-colors"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={14} />
                        <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0">
                          #{pr.number}
                        </span>
                        <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                          {pr.title}
                        </span>
                      </span>
                      <ExternalLink className="w-3 h-3 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 shrink-0 transition-opacity" />
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* GitHub Conversation Controls */}
          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-[12px] font-medium text-[var(--text-muted)] block">Conversation</span>
            {issue.locked ? (
              <button
                type="button"
                onClick={() => void syncEngine.toggleIssueLockLocal(issue.id, false)}
                className="w-full flex items-center gap-2 h-[30px] px-2.5 -mx-2.5 rounded-[7px] text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Unlock conversation</span>
              </button>
            ) : (
              <div>
                <button
                  ref={lockBtnRef}
                  type="button"
                  onClick={() => setLockMenuOpen((v) => !v)}
                  className="w-full flex items-center gap-2 h-[30px] px-2.5 -mx-2.5 rounded-[7px] text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Lock conversation…</span>
                </button>
                <AnchoredPopover
                  open={lockMenuOpen}
                  onClose={() => setLockMenuOpen(false)}
                  anchorRef={lockBtnRef}
                  width={200}
                  placement="left-start"
                >
                  <div className="p-1.5 space-y-0.5">
                    <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-muted)]">Lock reason</div>
                    {LOCK_REASONS.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        onClick={() => {
                          setLockMenuOpen(false);
                          void syncEngine.toggleIssueLockLocal(issue.id, true, r.value);
                        }}
                        className="w-full text-left px-2.5 h-[30px] rounded-[7px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </AnchoredPopover>
              </div>
            )}

            <div className="pt-2 space-y-1.5 text-[11.5px] text-[var(--text-muted)]">
              <div className="flex justify-between">
                <span>GitHub status</span>
                <span className="text-[var(--text-secondary)]">
                  {issue.issueStatus?.name ??
                    (issue.state === 'open'
                      ? 'Open'
                      : issue.state_reason === 'not_planned'
                        ? 'Closed (not planned)'
                        : 'Closed (completed)')}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Updated</span>
                <span className="text-[var(--text-secondary)]">{formatRelativeDate(issue.updated_at)}</span>
              </div>
              <div className="flex justify-between">
                <span>Repository</span>
                <span className="text-[var(--text-secondary)] truncate max-w-[140px]">{issue.repoFullName}</span>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};

const TimelineEventRow: React.FC<{
  event: GitHubTimelineEvent;
  repoFullName: string;
  onClickIssueRef: (num: number) => void;
  onOpenPullRequest?: (prId: string) => void;
}> = ({ event, repoFullName, onClickIssueRef, onOpenPullRequest }) => {
  const actorName = event.actor.name ?? event.actor.login;

  let detail: React.ReactNode = <span>{event.event.replace(/_/g, ' ')}</span>;
  if (event.event === 'comment_deleted') {
    detail = <span>deleted a comment</span>;
  } else if (event.event === 'labeled' && event.label) {
    detail = (
      <span className="inline-flex items-center gap-1.5 flex-wrap">
        added label
        <span className="inline-flex items-center gap-1 h-[19px] px-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)]">
          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: `#${event.label.color}` }} />
          {event.label.name}
        </span>
      </span>
    );
  } else if (event.event === 'unlabeled' && event.label) {
    detail = <span>removed label {event.label.name}</span>;
  } else if (event.event === 'assigned' && event.assignee) {
    detail = (
      <span>
        assigned <strong className="font-medium text-[var(--text-secondary)]">{event.assignee.name ?? event.assignee.login}</strong>
      </span>
    );
  } else if (event.event === 'milestoned' && event.milestone) {
    detail = (
      <span>
        added to milestone <strong className="font-medium text-[var(--text-secondary)]">{event.milestone.title}</strong>
      </span>
    );
  } else if (event.event === 'closed') {
    detail = (
      <span>
        closed this issue{' '}
        {event.state_reason === 'not_planned' ? 'as not planned' : 'as completed'}
      </span>
    );
  } else if (event.event === 'reopened') {
    detail = <span>reopened this issue</span>;
  } else if (event.event === 'locked') {
    detail = <span>locked conversation ({event.lock_reason ?? 'restricted'})</span>;
  } else if (event.event === 'unlocked') {
    detail = <span>unlocked conversation</span>;
  } else if (event.event === 'renamed' && event.rename) {
    detail = (
      <span>
        renamed from <del>{event.rename.from}</del> to <strong className="font-medium text-[var(--text-secondary)]">{event.rename.to}</strong>
      </span>
    );
  } else if (event.event === 'cross-referenced' && event.source?.issue) {
    const src = event.source.issue;
    const isSafeGhUrl = typeof src.html_url === 'string' && /^https:\/\/github\.com\//i.test(src.html_url);
    detail = (
      <span className="inline-flex items-center gap-1 flex-wrap">
        referenced this in
        {src.isPullRequest ? (
          onOpenPullRequest ? (
            <button
              type="button"
              onClick={() => onOpenPullRequest(`${repoFullName}!${src.number}`)}
              className="inline-flex items-center gap-1 font-mono-tabular text-[var(--accent-fg)] hover:underline cursor-pointer"
            >
              <GitPullRequest className="w-3 h-3 shrink-0" />
              <span>#{src.number}</span>
            </button>
          ) : isSafeGhUrl ? (
            <a
              href={src.html_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono-tabular text-[var(--accent-fg)] hover:underline"
            >
              <GitPullRequest className="w-3 h-3 shrink-0" />
              <span>#{src.number}</span>
            </a>
          ) : (
            <span className="font-mono-tabular">#{src.number}</span>
          )
        ) : (
          <button
            type="button"
            onClick={() => onClickIssueRef(src.number)}
            className="font-mono-tabular text-[var(--accent-fg)] hover:underline cursor-pointer"
          >
            #{src.number}
          </button>
        )}
        <span className="text-[var(--text-secondary)] truncate max-w-[280px]">{src.title}</span>
      </span>
    );
  } else if (event.commit_id) {
    detail = (
      <span className="inline-flex items-center gap-1">
        <GitCommit className="w-3 h-3" />
        referenced commit <code className="font-mono-tabular text-[11px]">{event.commit_id.slice(0, 7)}</code>
      </span>
    );
  }

  return (
    <div className="flex items-center gap-2.5 text-[12px] text-[var(--text-muted)] py-0.5 pl-0.5">
      <UserAvatar user={event.actor} size={18} />
      <div className="flex items-center flex-wrap gap-1">
        <strong className="font-medium text-[var(--text-secondary)]">{actorName}</strong>
        {detail}
        <span>·</span>
        <time title={formatFullDate(event.created_at)}>{formatRelativeDate(event.created_at)}</time>
      </div>
    </div>
  );
};

const InlineIssueFieldInput: React.FC<{
  field: GitHubIssueFieldDef;
  initialValue: string;
  onCommit: (val: string) => void;
}> = ({ field, initialValue, onCommit }) => {
  const [draft, setDraft] = useState(initialValue);
  const Icon = field.dataType === 'number' ? Hash : Type;
  return (
    <div className="flex items-center justify-between gap-2 h-[30px]">
      <span className="text-[12px] text-[var(--text-muted)] truncate max-w-[92px]">
        {field.name}
      </span>
      <div className="flex-1 flex items-center gap-1 min-w-0">
        <Icon className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
        <input
          type={field.dataType === 'number' ? 'number' : 'text'}
          aria-label={field.name}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft !== initialValue) onCommit(draft.trim());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            }
          }}
          placeholder={`Set ${field.name.toLowerCase()}…`}
          className="w-full bg-transparent border-none outline-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] text-right"
        />
      </div>
    </div>
  );
};

const ProjectSidebarRow: React.FC<{
  project: GitHubProject;
  item: GitHubProjectItem;
  statusField?: ProjectFieldDef;
  issueId: string;
  onOpenProject?: (projectId: string) => void;
}> = ({ project, item, statusField, issueId, onOpenProject }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const actionBtnRef = useRef<HTMLButtonElement>(null);

  const statusLabel = item.statusValue || 'No status';
  const statusIconKind = projectStatusNameToIconKind(item.statusValue);
  const options = statusField?.options ?? [];

  return (
    <div className="group flex items-center justify-between gap-1.5 -mx-2.5 px-2.5 h-[30px] rounded-[7px] hover:bg-[var(--bg-hover)] transition-colors">
      <button
        type="button"
        onClick={() => onOpenProject?.(project.id)}
        title={`Open ${project.title}`}
        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
      >
        <ProjectCubeIcon size={14} className="text-[var(--text-secondary)] shrink-0" />
        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
          {project.title}
        </span>
      </button>

      <div className="flex items-center gap-1 shrink-0">
        {options.length > 0 && (
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            title={`Project status: ${statusLabel}`}
            aria-label={`Project status: ${statusLabel}`}
            className="w-5 h-5 flex items-center justify-center rounded hover:bg-[var(--bg-active)] cursor-pointer"
          >
            <StatusIcon status={statusIconKind} size={13.5} />
          </button>
        )}

        <button
          ref={actionBtnRef}
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          title={`${project.title} actions`}
          aria-label={`${project.title} actions`}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          className={`w-5 h-5 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] transition-opacity cursor-pointer ${
            menuOpen ? 'opacity-100 bg-[var(--bg-active)] text-[var(--text-primary)]' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
          }`}
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>

        <AnchoredPopover
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchorRef={actionBtnRef}
          width={208}
          placement="left-start"
        >
          <div className="p-1.5 space-y-0.5">
            {statusField && options.length > 0 && (
              <>
                <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                  Project status
                </div>
                {options.map((opt) => {
                  const isSelected =
                    item.statusOptionId === opt.id ||
                    (!item.statusOptionId &&
                      item.statusValue?.toLowerCase() === opt.name.toLowerCase());
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        void syncEngine.updateProjectItemFieldLocal(project.id, item.id, statusField, {
                          singleSelectOptionId: opt.id,
                          displayValue: opt.name,
                        });
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 h-[28px] rounded-[6px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <StatusIcon status={projectStatusNameToIconKind(opt.name)} size={13} />
                        <span className="truncate">{opt.name}</span>
                      </span>
                      {isSelected && <Check className="w-3 h-3 text-[var(--accent-fg)] shrink-0" />}
                    </button>
                  );
                })}
                {item.statusOptionId && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      void syncEngine.updateProjectItemFieldLocal(project.id, item.id, statusField, null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 h-[28px] rounded-[6px] text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <StatusIcon status="backlog" size={13} />
                    <span>Clear status</span>
                  </button>
                )}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
              </>
            )}

            {onOpenProject && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenProject(project.id);
                }}
                className="w-full flex items-center gap-2 px-2.5 h-[28px] rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ProjectCubeIcon size={13} />
                <span>Open project</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                void syncEngine.removeIssueFromProjectLocal(project.id, issueId);
              }}
              className="w-full flex items-center gap-2 px-2.5 h-[28px] rounded-[6px] text-[12.5px] text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remove from project</span>
            </button>
          </div>
        </AnchoredPopover>
      </div>
    </div>
  );
};
