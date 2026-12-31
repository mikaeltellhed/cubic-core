import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Copy,
  Diamond,
  ExternalLink,
  FileCode2,
  FileDiff,
  GitBranch,
  GitCommit,
  Github,
  GitPullRequest,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Quote,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { db } from '../db/database';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  GitHubComment,
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubPullReview,
  GitHubPullReviewComment,
  GitHubTimelineEvent,
  RateBudgetRecord,
} from '../types/github';
import { getIssueNativeState, NATIVE_STATE_META } from '../utils/priority';
import { buildPullRequestShareUrl } from '../utils/router';
import { formatFullDate, formatRelativeDate } from '../utils/time';
import { PullRequestIcon, StatusIcon, UserAvatar } from './Icons';
import { LiveSyncIndicator } from './LiveSyncIndicator';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ReactionBar } from './ReactionBar';

interface PullRequestDetailViewProps {
  prId: string;
  orderedPrIds: string[];
  allIssues: GitHubIssue[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  onBack: () => void;
  onOpenPullRequest: (prId: string) => void;
  onOpenIssue: (issueId: string) => void;
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
}

export const PullRequestDetailView: React.FC<PullRequestDetailViewProps> = ({
  prId,
  orderedPrIds,
  allIssues,
  labels,
  milestones,
  onBack,
  onOpenPullRequest,
  onOpenIssue,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
}) => {
  const pr = useLiveQuery(() => db.pullRequests.get(prId), [prId]);
  const comments = useLiveQuery(
    () => db.comments.where('issueKey').equals(prId).sortBy('created_at'),
    [prId]
  );
  const timelineEvents = useLiveQuery(
    () => db.timeline.where('issueKey').equals(prId).sortBy('created_at'),
    [prId]
  );
  const reviews = useLiveQuery(
    () => db.pullReviews.where('prKey').equals(prId).sortBy('submitted_at'),
    [prId]
  );
  const reviewComments = useLiveQuery(
    () => db.pullReviewComments.where('prKey').equals(prId).sortBy('created_at'),
    [prId]
  );

  const [commentBody, setCommentBody] = useState('');
  const commentTouchedRef = useRef(false);
  const [commentTab, setCommentTab] = useState<'write' | 'preview'>('write');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);

  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedGithubLink, setCopiedGithubLink] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedBranch, setCopiedBranch] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [deepLinkState, setDeepLinkState] = useState<{
    status: 'idle' | 'loading' | 'auth_required' | 'not_found' | 'error';
    message?: string;
  }>({ status: 'idle' });

  // Hydrate full PR details (stats, comments, timeline, reviews, review comments) on open
  useEffect(() => {
    void syncEngine.syncPullRequestDetails(prId, { force: true });
    setEditingCommentId(null);
    setConfirmDeleteCommentId(null);
    commentTouchedRef.current = false;
    let cancelled = false;
    void db.drafts.get(`comment::${prId}`).then((d) => {
      if (cancelled || commentTouchedRef.current) return;
      setCommentBody(d?.body ?? '');
    });
    return () => {
      cancelled = true;
    };
  }, [prId]);

  // Persist PR comment draft locally
  useEffect(() => {
    const t = setTimeout(() => {
      if (commentBody.trim()) {
        void db.drafts.put({
          key: `comment::${prId}`,
          body: commentBody,
          updatedAt: new Date().toISOString(),
        });
      } else {
        void db.drafts.delete(`comment::${prId}`);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [prId, commentBody]);

  // Cold deep-link hydration
  useEffect(() => {
    if (pr) {
      setDeepLinkState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setDeepLinkState({ status: 'loading' });
    void syncEngine.resolveDeepLinkPullRequest(prId).then((res) => {
      if (cancelled) return;
      if (res.status === 'found') {
        if (res.canonicalPrId && res.canonicalPrId !== prId) {
          onOpenPullRequest(res.canonicalPrId);
        }
        setDeepLinkState({ status: 'idle' });
      } else {
        setDeepLinkState({ status: res.status, message: res.message });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [prId, Boolean(pr)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Interleave general comments, reviews, inline review comments, and timeline events chronologically
  const activityFeed = useMemo(() => {
    type FeedItem =
      | { kind: 'comment'; created_at: string; data: GitHubComment }
      | { kind: 'review'; created_at: string; data: GitHubPullReview }
      | { kind: 'review_comment'; created_at: string; data: GitHubPullReviewComment }
      | { kind: 'event'; created_at: string; data: GitHubTimelineEvent };

    const items: FeedItem[] = [];
    for (const c of comments ?? []) {
      items.push({ kind: 'comment', created_at: c.created_at, data: c });
    }
    for (const rev of reviews ?? []) {
      // Skip empty COMMENTED wrapper reviews when inline review comments carry the content
      if (rev.state === 'COMMENTED' && !rev.body.trim()) continue;
      items.push({ kind: 'review', created_at: rev.submitted_at, data: rev });
    }
    for (const rc of reviewComments ?? []) {
      items.push({ kind: 'review_comment', created_at: rc.created_at, data: rc });
    }
    for (const ev of timelineEvents ?? []) {
      if (ev.event === 'reviewed') continue;
      items.push({ kind: 'event', created_at: ev.created_at, data: ev });
    }
    items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return items;
  }, [comments, reviews, reviewComments, timelineEvents]);

  // Linked issues from cached issues whose linkedPullRequests include this PR
  const linkedIssues = useMemo(() => {
    if (!pr) return [];
    const lowerRepo = pr.repoFullName.toLowerCase();
    return allIssues.filter((iss) =>
      (iss.linkedPullRequests ?? []).some(
        (lpr) =>
          lpr.number === pr.number &&
          (lpr.repoFullName ?? iss.repoFullName).toLowerCase() === lowerRepo
      )
    );
  }, [pr, allIssues]);

  // Latest review verdict per reviewer
  const reviewerStates = useMemo(() => {
    const map = new Map<
      string,
      { user: GitHubPullReview['user']; state: string }
    >();
    for (const rev of reviews ?? []) {
      if (rev.state === 'APPROVED' || rev.state === 'CHANGES_REQUESTED' || rev.state === 'COMMENTED') {
        map.set(rev.user.login, { user: rev.user, state: rev.state });
      }
    }
    for (const req of pr?.requestedReviewers ?? []) {
      if (!map.has(req.login)) {
        map.set(req.login, { user: req, state: 'PENDING' });
      }
    }
    return Array.from(map.values());
  }, [reviews, pr?.requestedReviewers]);

  if (!pr) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-[var(--text-muted)] gap-3 px-6 text-center">
        {deepLinkState.status === 'loading' ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-fg)]" />
            <p className="text-[13px]">Loading pull request from GitHub…</p>
          </>
        ) : (
          <>
            <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
              {deepLinkState.message ?? 'Pull request not found in local cache.'}
            </p>
            <button
              type="button"
              onClick={onBack}
              className="px-3 h-[28px] rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] text-[12.5px] cursor-pointer"
            >
              Back to pull requests
            </button>
          </>
        )}
      </div>
    );
  }

  const currentIdx = orderedPrIds.indexOf(pr.id);
  const prevId = currentIdx > 0 ? orderedPrIds[currentIdx - 1] : null;
  const nextId =
    currentIdx >= 0 && currentIdx < orderedPrIds.length - 1 ? orderedPrIds[currentIdx + 1] : null;

  const repoShort = pr.repoFullName.split('/')[1] ?? pr.repoFullName;
  const repoLabels = labels.filter((l) => l.repoFullName === pr.repoFullName);
  const activeMilestone = milestones.find(
    (m) => m.repoFullName === pr.repoFullName && m.number === pr.milestoneNumber
  );

  const statusLabel =
    pr.state === 'merged'
      ? 'Merged'
      : pr.state === 'closed'
        ? 'Closed'
        : pr.isDraft
          ? 'Draft'
          : 'Open';

  const filesUrl = `${pr.html_url}/files`;
  const commitsUrl = `${pr.html_url}/commits`;
  const checksUrl = `${pr.html_url}/checks`;

  const handleClickIssueRef = async (refNumber: number) => {
    const issueTarget = `${pr.repoFullName}#${refNumber}`;
    if (await db.issues.get(issueTarget)) {
      onOpenIssue(issueTarget);
      return;
    }
    const prTarget = `${pr.repoFullName}!${refNumber}`;
    if (await db.pullRequests.get(prTarget)) {
      onOpenPullRequest(prTarget);
      return;
    }
    window.open(
      `https://github.com/${pr.repoFullName}/issues/${refNumber}`,
      '_blank',
      'noopener,noreferrer'
    );
  };

  const handlePostComment = async () => {
    const trimmed = commentBody.trim();
    if (!trimmed) return;
    await syncEngine.createPullRequestCommentLocal(pr.id, trimmed);
    setCommentBody('');
    await db.drafts.delete(`comment::${prId}`);
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await syncEngine.syncPullRequestDetails(pr.id, { force: true });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Top Breadcrumb Bar */}
      <header className="h-[46px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title="Back to pull requests (Esc)"
            className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <nav aria-label="Pull request breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0 hidden sm:inline"
            >
              Pull requests
            </button>
            <ChevronRight className="w-3 h-3 text-[var(--text-faint)] shrink-0 hidden sm:inline" />
            <span className="font-mono-tabular text-[var(--text-muted)] shrink-0">
              {repoShort} #{pr.number}
            </span>
            <span className="text-[var(--text-primary)] font-medium truncate">{pr.title}</span>
          </nav>

          {pr.locked && (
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
              onSyncNow={() => void handleManualRefresh()}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}
          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            title="Refresh pull request"
            aria-label="Refresh pull request"
            className="w-7 h-7 flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>
          {currentIdx >= 0 && (
            <div className="flex items-center gap-1">
              <span className="text-[12px] text-[var(--text-muted)] tabular-nums mr-1">
                {currentIdx + 1} / {orderedPrIds.length}
              </span>
              <button
                type="button"
                disabled={!prevId}
                onClick={() => prevId && onOpenPullRequest(prevId)}
                title="Previous pull request"
                className="w-7 h-7 flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!nextId}
                onClick={() => nextId && onOpenPullRequest(nextId)}
                title="Next pull request"
                className="w-7 h-7 flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Two-Column Split (identical craft to IssueDetailView) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Main Content Column */}
        <main className="flex-1 min-w-0 overflow-y-auto px-6 md:px-12 py-8">
          <div className="max-w-[780px] mx-auto space-y-6">
            {/* Title, Status, Branch & Author Header */}
            <div className="space-y-3">
              <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-[1.26]">
                {pr.title}
              </h1>

              <div className="flex items-center flex-wrap gap-2 text-[12px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5 h-[24px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] font-medium text-[var(--text-primary)]">
                  <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={13} />
                  <span>{statusLabel}</span>
                </span>

                <UserAvatar user={pr.user} size={16} />
                <span className="text-[var(--text-secondary)] font-medium">
                  {pr.user.name ?? pr.user.login}
                </span>
                <span>
                  {pr.state === 'merged' && pr.mergedAt
                    ? `merged ${formatRelativeDate(pr.mergedAt)}`
                    : `opened ${formatRelativeDate(pr.created_at)}`}
                </span>

                {pr.headRef && pr.baseRef && (
                  <span className="inline-flex items-center gap-1 px-2 h-[22px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                    <GitBranch className="w-3 h-3 text-[var(--text-muted)]" />
                    <span className="max-w-[160px] truncate">{pr.headRef}</span>
                    <span className="text-[var(--text-faint)]">→</span>
                    <span className="max-w-[100px] truncate">{pr.baseRef}</span>
                  </span>
                )}
              </div>

              {/* Quick GitHub Diff / Commits / Checks Bar */}
              <div className="flex items-center flex-wrap gap-2 pt-1">
                <a
                  href={filesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 h-[30px] px-3 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)] transition-colors"
                >
                  <FileDiff className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
                  <span>View diff on GitHub</span>
                  {typeof pr.changedFiles === 'number' && (
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-mono-tabular text-[var(--text-muted)] pl-1 border-l border-[var(--border-subtle)]">
                      <span>{pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'}</span>
                      {typeof pr.additions === 'number' && (
                        <span className="text-[var(--success)]">+{pr.additions}</span>
                      )}
                      {typeof pr.deletions === 'number' && (
                        <span className="text-[var(--danger)]">-{pr.deletions}</span>
                      )}
                    </span>
                  )}
                  <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" />
                </a>

                <a
                  href={commitsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-[7px] bg-[var(--bg-canvas)] border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <GitCommit className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>
                    {typeof pr.commitsCount === 'number'
                      ? `${pr.commitsCount} ${pr.commitsCount === 1 ? 'commit' : 'commits'}`
                      : 'Commits'}
                  </span>
                </a>

                <a
                  href={checksUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-[7px] bg-[var(--bg-canvas)] border border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>Checks</span>
                </a>
              </div>
            </div>

            {/* Description Block */}
            <section className="pb-4 border-b border-[var(--border-subtle)]">
              {pr.body.trim() ? (
                <MarkdownRenderer
                  markdown={pr.body}
                  repoFullName={pr.repoFullName}
                  onClickIssueRef={(n) => void handleClickIssueRef(n)}
                />
              ) : (
                <p className="text-[13.5px] text-[var(--text-muted)] italic">
                  No description provided.
                </p>
              )}
            </section>

            {/* Activity, Reviews & Comments Feed */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Activity
                </h2>
                <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                  {(comments?.length ?? 0) + (reviewComments?.length ?? 0)} comment
                  {(comments?.length ?? 0) + (reviewComments?.length ?? 0) === 1 ? '' : 's'}
                </span>
              </div>

              <div className="space-y-3">
                {/* Opened event */}
                <div className="flex items-center gap-2.5 text-[12px] text-[var(--text-muted)] py-0.5">
                  <UserAvatar user={pr.user} size={18} />
                  <span>
                    <strong className="font-medium text-[var(--text-secondary)]">
                      {pr.user.name ?? pr.user.login}
                    </strong>{' '}
                    opened this pull request ·{' '}
                    <time title={formatFullDate(pr.created_at)}>
                      {formatRelativeDate(pr.created_at)}
                    </time>
                  </span>
                </div>

                {activityFeed.map((item) => {
                  if (item.kind === 'event') {
                    return (
                      <PrTimelineEventRow
                        key={item.data.id}
                        event={item.data}
                        onClickIssueRef={(n) => void handleClickIssueRef(n)}
                      />
                    );
                  }

                  if (item.kind === 'review') {
                    const rev = item.data;
                    const badge =
                      rev.state === 'APPROVED'
                        ? {
                            label: 'approved these changes',
                            icon: <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" />,
                          }
                        : rev.state === 'CHANGES_REQUESTED'
                          ? {
                              label: 'requested changes',
                              icon: <XCircle className="w-3.5 h-3.5 text-[var(--danger)]" />,
                            }
                          : {
                              label: 'reviewed',
                              icon: <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)]" />,
                            };

                    return (
                      <div
                        key={rev.id}
                        className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[12.5px]">
                          <div className="flex items-center gap-2 flex-wrap">
                            <UserAvatar user={rev.user} size={20} />
                            <span className="font-medium text-[var(--text-primary)]">
                              {rev.user.name ?? rev.user.login}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                              {badge.icon}
                              <span>{badge.label}</span>
                            </span>
                            <span
                              className="text-[var(--text-muted)]"
                              title={formatFullDate(rev.submitted_at)}
                            >
                              · {formatRelativeDate(rev.submitted_at)}
                            </span>
                          </div>
                          <a
                            href={rev.html_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="View review on GitHub"
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                        {rev.body.trim() && (
                          <MarkdownRenderer
                            markdown={rev.body}
                            repoFullName={pr.repoFullName}
                            onClickIssueRef={(n) => void handleClickIssueRef(n)}
                          />
                        )}
                      </div>
                    );
                  }

                  if (item.kind === 'review_comment') {
                    const rc = item.data;
                    const lineNum = rc.line ?? rc.originalLine;
                    const hunkTail = rc.diffHunk
                      ? rc.diffHunk.split('\n').slice(-4).join('\n')
                      : null;

                    return (
                      <div
                        key={rc.id}
                        className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 overflow-hidden"
                      >
                        <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-[var(--bg-group)] border-b border-[var(--border-subtle)] text-[11.5px]">
                          <span className="flex items-center gap-1.5 font-mono-tabular text-[var(--text-secondary)] min-w-0">
                            <FileCode2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                            <span className="truncate">
                              {rc.path}
                              {lineNum ? `:${lineNum}` : ''}
                            </span>
                          </span>
                          <a
                            href={rc.html_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[var(--accent-fg)] hover:underline shrink-0"
                          >
                            <span>View diff</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                        {hunkTail && (
                          <pre className="px-3.5 py-2 bg-[var(--bg-canvas)] border-b border-[var(--border-subtle)] text-[11px] font-mono-tabular text-[var(--text-muted)] overflow-x-auto leading-relaxed">
                            {hunkTail}
                          </pre>
                        )}
                        <div className="p-3.5 space-y-2">
                          <div className="flex items-center gap-2 text-[12px]">
                            <UserAvatar user={rc.user} size={18} />
                            <span className="font-medium text-[var(--text-primary)]">
                              {rc.user.name ?? rc.user.login}
                            </span>
                            <span className="text-[var(--text-muted)]" title={formatFullDate(rc.created_at)}>
                              {formatRelativeDate(rc.created_at)}
                            </span>
                          </div>
                          <MarkdownRenderer
                            markdown={rc.body}
                            repoFullName={pr.repoFullName}
                            onClickIssueRef={(n) => void handleClickIssueRef(n)}
                          />
                        </div>
                      </div>
                    );
                  }

                  // General PR conversation comment
                  const c = item.data;
                  const isEditing = editingCommentId === c.id;
                  const isConfirmDelete = confirmDeleteCommentId === c.id;

                  return (
                    <div
                      key={c.id}
                      className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-4 space-y-3"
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
                              setCommentBody((prev) =>
                                prev ? `${prev}\n\n${quoted}\n\n` : `${quoted}\n\n`
                              );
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
                          repoFullName={pr.repoFullName}
                          onClickIssueRef={(n) => void handleClickIssueRef(n)}
                        />
                      )}

                      <ReactionBar
                        reactions={c.reactions}
                        compact
                        onToggle={(content) =>
                          void syncEngine.toggleCommentReactionLocal(c.id, content)
                        }
                      />
                    </div>
                  );
                })}
              </div>

              {/* Comment Composer */}
              {!pr.locked && (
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
                    <span className="text-[11px] text-[var(--text-muted)]">
                      Markdown supported · ⌘↵ to post
                    </span>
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
                      placeholder="Leave a comment on this pull request…"
                      className="w-full p-3.5 bg-transparent border-none outline-none text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] resize-y"
                    />
                  ) : (
                    <div className="p-3.5 min-h-[84px]">
                      <MarkdownRenderer markdown={commentBody || '_Nothing to preview._'} />
                    </div>
                  )}

                  <div className="px-3 py-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    <a
                      href={filesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <FileDiff className="w-3.5 h-3.5" />
                      <span>Review diff on GitHub</span>
                    </a>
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
        </main>

        {/* Right Properties Sidebar */}
        <aside className="w-[268px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-y-auto px-5 py-4 space-y-6 hidden md:block">
          {/* Top Quick Action Pills */}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(buildPullRequestShareUrl(pr));
                setCopiedLink(true);
                setTimeout(() => setCopiedLink(false), 1600);
              }}
              title={copiedLink ? 'Copied Cubic link!' : 'Copy Cubic pull request link'}
              aria-label="Copy Cubic pull request link"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedLink ? (
                <Check className="w-3.5 h-3.5 text-[var(--success)]" />
              ) : (
                <Link2 className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(pr.html_url);
                setCopiedGithubLink(true);
                setTimeout(() => setCopiedGithubLink(false), 1600);
              }}
              title={copiedGithubLink ? 'Copied GitHub PR link!' : 'Copy GitHub pull request link'}
              aria-label="Copy GitHub pull request link"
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
              onClick={() => {
                void navigator.clipboard?.writeText(`#${pr.number}`);
                setCopiedId(true);
                setTimeout(() => setCopiedId(false), 1600);
              }}
              title={copiedId ? 'Copied PR number!' : 'Copy PR number'}
              aria-label="Copy PR number"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedId ? (
                <Check className="w-3.5 h-3.5 text-[var(--success)]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
            <a
              href={pr.html_url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open PR on GitHub"
              aria-label="Open PR on GitHub"
              className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {/* Properties */}
          <div className="space-y-2.5">
            <div className="text-[12px] font-medium text-[var(--text-muted)]">Properties</div>
            <div className="space-y-2 text-[13px]">
              <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={15} />
                <span>{statusLabel}</span>
              </div>

              {pr.headRef && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(pr.headRef);
                    setCopiedBranch(true);
                    setTimeout(() => setCopiedBranch(false), 1500);
                  }}
                  title={copiedBranch ? 'Copied branch name!' : `Copy branch: ${pr.headRef}`}
                  className="w-full flex items-center justify-between gap-2 -mx-2 px-2 h-[28px] rounded-[6px] hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0 font-mono-tabular text-[12px] text-[var(--text-secondary)]">
                    <GitBranch className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <span className="truncate">{pr.headRef}</span>
                  </span>
                  {copiedBranch ? (
                    <Check className="w-3 h-3 text-[var(--success)] shrink-0" />
                  ) : (
                    <Copy className="w-3 h-3 text-[var(--text-faint)] shrink-0" />
                  )}
                </button>
              )}

              <div
                className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--text-secondary)]"
                title={`Author: @${pr.user.login}`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <UserAvatar user={pr.user} size={18} title={`Author: @${pr.user.login}`} />
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {pr.user.name ?? pr.user.login}
                  </span>
                </span>
                <span className="text-[11px] text-[var(--text-muted)] shrink-0">Author</span>
              </div>
            </div>
          </div>

          {/* Diff Summary */}
          {typeof pr.changedFiles === 'number' && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">Changes</span>
              <a
                href={filesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 -mx-2.5 px-2.5 h-[30px] rounded-[7px] hover:bg-[var(--bg-hover)] text-[12.5px] transition-colors"
              >
                <span className="flex items-center gap-2 text-[var(--text-primary)] font-medium">
                  <FileDiff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>
                    {pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'}
                  </span>
                </span>
                <span className="flex items-center gap-1.5 font-mono-tabular text-[12px]">
                  <span className="text-[var(--success)]">+{pr.additions ?? 0}</span>
                  <span className="text-[var(--danger)]">-{pr.deletions ?? 0}</span>
                </span>
              </a>
            </div>
          )}

          {/* Assignees */}
          {pr.assignees.length > 0 && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">
                Assignees
              </span>
              <div className="space-y-1.5">
                {pr.assignees.map((assignee) => (
                  <div
                    key={assignee.login}
                    className="flex items-center gap-2 text-[12.5px] text-[var(--text-primary)]"
                  >
                    <UserAvatar
                      user={assignee}
                      size={18}
                      title={`Assigned to: @${assignee.login}`}
                    />
                    <span className="truncate">{assignee.name ?? assignee.login}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Reviewers */}
          {reviewerStates.length > 0 && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">
                Reviewers
              </span>
              <div className="space-y-1.5">
                {reviewerStates.map(({ user, state }) => (
                  <div
                    key={user.login}
                    className="flex items-center justify-between gap-2 text-[12.5px]"
                  >
                    <span className="flex items-center gap-2 min-w-0 text-[var(--text-primary)]">
                      <UserAvatar user={user} size={18} />
                      <span className="truncate">{user.name ?? user.login}</span>
                    </span>
                    {state === 'APPROVED' ? (
                      <span title="Approved" className="inline-flex shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" />
                      </span>
                    ) : state === 'CHANGES_REQUESTED' ? (
                      <span title="Changes requested" className="inline-flex shrink-0">
                        <XCircle className="w-3.5 h-3.5 text-[var(--danger)]" />
                      </span>
                    ) : (
                      <span
                        title={state === 'PENDING' ? 'Review requested' : 'Commented'}
                        className="inline-flex shrink-0"
                      >
                        <CircleDot className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Linked Issues */}
          {linkedIssues.length > 0 && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">
                Linked issues
              </span>
              <div className="space-y-0.5">
                {linkedIssues.map((iss) => (
                  <button
                    key={iss.id}
                    type="button"
                    onClick={() => onOpenIssue(iss.id)}
                    title={`#${iss.number} ${iss.title}`}
                    className="w-full flex items-center gap-2 -mx-2.5 px-2.5 h-[30px] rounded-[7px] hover:bg-[var(--bg-hover)] text-left cursor-pointer transition-colors"
                  >
                    <StatusIcon
                      status={NATIVE_STATE_META[getIssueNativeState(iss)].iconKind}
                      size={13.5}
                    />
                    <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0">
                      #{iss.number}
                    </span>
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                      {iss.title}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Labels */}
          {pr.labels.length > 0 && (
            <div className="space-y-2">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">Labels</span>
              <div className="flex flex-wrap gap-1.5">
                {pr.labels.map((name) => {
                  const meta = repoLabels.find(
                    (l) => l.name.toLowerCase() === name.toLowerCase()
                  );
                  return (
                    <span
                      key={name}
                      className="inline-flex items-center gap-1.5 h-[24px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)]"
                    >
                      <span
                        className="w-[6.5px] h-[6.5px] rounded-full"
                        style={{ backgroundColor: `#${meta?.color ?? '6e7bf2'}` }}
                      />
                      <span>{name}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Milestone */}
          {activeMilestone && (
            <div className="space-y-1.5">
              <span className="text-[12px] font-medium text-[var(--text-muted)] block">
                Milestone
              </span>
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--text-primary)]">
                <Diamond className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
                <span className="truncate">{activeMilestone.title}</span>
              </div>
            </div>
          )}

          {/* Details Footer */}
          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-1.5 text-[11.5px] text-[var(--text-muted)]">
            {pr.baseRef && (
              <div className="flex justify-between gap-2">
                <span>Base branch</span>
                <span className="font-mono-tabular text-[var(--text-secondary)] truncate max-w-[140px]">
                  {pr.baseRef}
                </span>
              </div>
            )}
            {pr.mergeableState && pr.state === 'open' && (
              <div className="flex justify-between gap-2">
                <span>Merge status</span>
                <span className="text-[var(--text-secondary)] capitalize">{pr.mergeableState}</span>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span>Updated</span>
              <span className="text-[var(--text-secondary)]">
                {formatRelativeDate(pr.updated_at)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Repository</span>
              <span className="text-[var(--text-secondary)] truncate max-w-[140px]">
                {pr.repoFullName}
              </span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};

const PrTimelineEventRow: React.FC<{
  event: GitHubTimelineEvent;
  onClickIssueRef: (num: number) => void;
}> = ({ event, onClickIssueRef }) => {
  const actorName = event.actor.name ?? event.actor.login;

  let detail: React.ReactNode = <span>{event.event.replace(/_/g, ' ')}</span>;
  if (event.event === 'committed' && event.commit_id) {
    detail = (
      <span className="inline-flex items-center gap-1">
        <GitCommit className="w-3 h-3" />
        pushed commit <code className="font-mono-tabular text-[11px]">{event.commit_id.slice(0, 7)}</code>
      </span>
    );
  } else if (event.event === 'merged') {
    detail = <span>merged this pull request</span>;
  } else if (event.event === 'ready_for_review') {
    detail = <span>marked this pull request as ready for review</span>;
  } else if (event.event === 'convert_to_draft') {
    detail = <span>marked this pull request as draft</span>;
  } else if (event.event === 'closed') {
    detail = <span>closed this pull request</span>;
  } else if (event.event === 'reopened') {
    detail = <span>reopened this pull request</span>;
  } else if (event.event === 'labeled' && event.label) {
    detail = (
      <span className="inline-flex items-center gap-1.5 flex-wrap">
        added label
        <span className="inline-flex items-center gap-1 h-[19px] px-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)]">
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: `#${event.label.color}` }}
          />
          {event.label.name}
        </span>
      </span>
    );
  } else if (event.event === 'unlabeled' && event.label) {
    detail = <span>removed label {event.label.name}</span>;
  } else if (event.event === 'assigned' && event.assignee) {
    detail = (
      <span>
        assigned{' '}
        <strong className="font-medium text-[var(--text-secondary)]">
          {event.assignee.name ?? event.assignee.login}
        </strong>
      </span>
    );
  } else if (event.event === 'cross-referenced' && event.source?.issue) {
    const src = event.source.issue;
    detail = (
      <span className="inline-flex items-center gap-1 flex-wrap">
        referenced this in
        <button
          type="button"
          onClick={() => onClickIssueRef(src.number)}
          className="inline-flex items-center gap-1 font-mono-tabular text-[var(--accent-fg)] hover:underline cursor-pointer"
        >
          {src.isPullRequest && <GitPullRequest className="w-3 h-3 shrink-0" />}
          <span>#{src.number}</span>
        </button>
        <span className="text-[var(--text-secondary)] truncate max-w-[280px]">{src.title}</span>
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
