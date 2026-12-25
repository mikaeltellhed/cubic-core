import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Copy,
  Diamond,
  Edit3,
  ExternalLink,
  FolderGit2,
  GitCommit,
  Link2,
  Lock,
  Pencil,
  Plus,
  Quote,
  Trash2,
  Unlock,
} from 'lucide-react';
import { db } from '../db/database';
import { syncEngine } from '../services/syncEngine';
import type {
  GitHubComment,
  GitHubLabel,
  GitHubMilestone,
  GitHubTimelineEvent,
  GitHubUser,
  LockReason,
  PriorityLevel,
  WorkflowStatus,
} from '../types/github';
import { parseTaskStats, toggleTaskInMarkdown } from '../utils/markdown';
import {
  getDisplayLabels,
  getIssuePriority,
  getIssueWorkflowStatus,
  PRIORITY_META,
  PRIORITY_ORDER,
  WORKFLOW_STATUS_META,
  WORKFLOW_STATUS_ORDER,
} from '../utils/priority';
import { formatDueDate, formatFullDate, formatRelativeDate } from '../utils/time';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ReactionBar } from './ReactionBar';

interface IssueDetailViewProps {
  issueId: string;
  orderedIssueIds: string[];
  onBack: () => void;
  onOpenIssue: (issueId: string) => void;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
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
  collaborators,
}) => {
  const issue = useLiveQuery(() => db.issues.get(issueId), [issueId]);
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

  const [commentBody, setCommentBody] = useState('');
  const [commentTab, setCommentTab] = useState<'write' | 'preview'>('write');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);

  const [copiedLink, setCopiedLink] = useState(false);
  const [lockMenuOpen, setLockMenuOpen] = useState(false);
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  const [assigneePickerOpen, setAssigneePickerOpen] = useState(false);
  const [labelSearch, setLabelSearch] = useState('');

  // Prefetch details silently when opening an issue + mark as read in inbox
  useEffect(() => {
    void syncEngine.prefetchIssueDetails(issueId);
    void db.readState.put({ issueKey: issueId, lastReadAt: new Date().toISOString() });
    setEditingTitle(false);
    setEditingBody(false);
    setEditingCommentId(null);
    setConfirmDeleteCommentId(null);
    setLockMenuOpen(false);
    setLabelPickerOpen(false);
    setAssigneePickerOpen(false);

    // Load saved comment draft from IndexedDB
    void db.drafts.get(`comment::${issueId}`).then((d) => {
      setCommentBody(d?.body ?? '');
    });
  }, [issueId]);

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

  if (!issue) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-[var(--text-muted)] gap-2">
        <p>Issue not found in local cache.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-3 h-[28px] rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] text-[12.5px] cursor-pointer"
        >
          Back to issues
        </button>
      </div>
    );
  }

  const currentIdx = orderedIssueIds.indexOf(issue.id);
  const prevId = currentIdx > 0 ? orderedIssueIds[currentIdx - 1] : null;
  const nextId = currentIdx >= 0 && currentIdx < orderedIssueIds.length - 1 ? orderedIssueIds[currentIdx + 1] : null;

  const status = getIssueWorkflowStatus(issue);
  const priority = getIssuePriority(issue.labels);
  const displayLabels = getDisplayLabels(issue.labels);
  const tasks = parseTaskStats(issue.body);
  const repoShort = issue.repoFullName.split('/')[1] ?? issue.repoFullName;

  const repoLabels = labels.filter(
    (l) => l.repoFullName === issue.repoFullName && getDisplayLabels([l.name]).length > 0
  );
  const filteredRepoLabels = repoLabels.filter((l) =>
    l.name.toLowerCase().includes(labelSearch.trim().toLowerCase())
  );
  const repoMilestones = milestones.filter((m) => m.repoFullName === issue.repoFullName);
  const activeMilestone = repoMilestones.find((m) => m.number === issue.milestoneNumber);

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
    }
  };

  const handlePostComment = async (alsoChangeState?: 'close' | 'reopen') => {
    const trimmed = commentBody.trim();
    if (trimmed) {
      await syncEngine.createCommentLocal(issue.id, trimmed);
      setCommentBody('');
      await db.drafts.delete(`comment::${issueId}`);
    }
    if (alsoChangeState === 'close') {
      await syncEngine.updateIssueLocal(issue.id, { workflowStatus: 'done' });
    } else if (alsoChangeState === 'reopen') {
      await syncEngine.updateIssueLocal(issue.id, { workflowStatus: 'todo' });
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
    void navigator.clipboard?.writeText(issue.html_url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1600);
  };

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Top Breadcrumb Bar */}
      <header className="h-[44px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title="Back to issues (Esc)"
            className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-1.5 text-[12.5px] min-w-0">
            <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
            <span className="text-[var(--text-secondary)] truncate">{repoShort}</span>
            <span className="text-[var(--text-muted)]">›</span>
            <span className="font-mono-tabular text-[var(--text-primary)] font-medium">
              {issue.number > 0 ? `#${issue.number}` : 'NEW'}
            </span>
          </div>

          {issue.syncStatus === 'error' && (
            <span
              title={issue.lastSyncError}
              className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--danger-soft)] text-[var(--danger)]"
            >
              Sync error
            </span>
          )}
          {issue.locked && (
            <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
              <Lock className="w-2.5 h-2.5" />
              Locked ({issue.active_lock_reason ?? 'restricted'})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopyUrl}
            title="Copy GitHub issue URL"
            className="h-[26px] px-2 flex items-center gap-1 rounded-[5px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Link2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{copiedLink ? 'Copied' : 'Copy link'}</span>
          </button>

          <a
            href={issue.html_url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open on GitHub"
            className="h-[26px] px-2 flex items-center gap-1 rounded-[5px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">GitHub</span>
          </a>

          {currentIdx >= 0 && (
            <div className="flex items-center gap-1 pl-2 ml-1 border-l border-[var(--border-subtle)]">
              <span className="text-[12px] text-[var(--text-muted)] tabular-nums mr-1">
                {currentIdx + 1} / {orderedIssueIds.length}
              </span>
              <button
                type="button"
                disabled={!prevId}
                onClick={() => prevId && onOpenIssue(prevId)}
                title="Previous issue"
                className="w-6 h-6 flex items-center justify-center rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!nextId}
                onClick={() => nextId && onOpenIssue(nextId)}
                title="Next issue"
                className="w-6 h-6 flex items-center justify-center rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Two-Column Split */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Main Content Column */}
        <main className="flex-1 min-w-0 overflow-y-auto px-6 md:px-12 py-8">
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
                  className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] leading-snug cursor-text hover:bg-[var(--bg-hover)] rounded-[6px] -mx-2 px-2 py-0.5 transition-colors"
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
                      onToggleTask={handleToggleTask}
                      onClickIssueRef={(n) => void handleClickIssueRef(n)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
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
                        onClickIssueRef={(n) => void handleClickIssueRef(n)}
                      />
                    );
                  }

                  const c = item.data;
                  const isEditing = editingCommentId === c.id;
                  const isConfirmDelete = confirmDeleteCommentId === c.id;

                  return (
                    <div
                      key={c.id}
                      className="rounded-[8px] bg-[var(--bg-surface)]/75 border border-[var(--border-subtle)] p-4 space-y-3"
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
                      onChange={(e) => setCommentBody(e.target.value)}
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
        </main>

        {/* Right Properties Sidebar */}
        <aside className="w-[264px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-y-auto p-4 space-y-5 hidden md:block">
          {/* Header */}
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[var(--text-muted)]">Properties</span>
            <button
              type="button"
              onClick={handleCopyUrl}
              title="Copy issue URL"
              className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Primary Properties */}
          <div className="space-y-1">
            {/* Workflow Status */}
            <label className="flex items-center gap-2.5 h-[30px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
              <StatusIcon status={status} size={14} />
              <select
                value={status}
                onChange={(e) =>
                  void syncEngine.updateIssueLocal(issue.id, {
                    workflowStatus: e.target.value as WorkflowStatus,
                  })
                }
                aria-label="Issue status"
                className="flex-1 bg-transparent border-none outline-none text-[13px] font-medium text-[var(--text-primary)] cursor-pointer"
              >
                {WORKFLOW_STATUS_ORDER.map((s) => (
                  <option key={s} value={s} className="bg-[var(--bg-elevated)]">
                    {WORKFLOW_STATUS_META[s].label}
                  </option>
                ))}
              </select>
            </label>

            {/* Priority */}
            <label className="flex items-center gap-2.5 h-[30px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
              <PriorityIcon priority={priority} size={14} />
              <select
                value={priority}
                onChange={(e) =>
                  void syncEngine.updateIssueLocal(issue.id, {
                    priority: Number(e.target.value) as PriorityLevel,
                  })
                }
                aria-label="Issue priority"
                className={`flex-1 bg-transparent border-none outline-none text-[13px] cursor-pointer ${
                  priority === 0 ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)] font-medium'
                }`}
              >
                {PRIORITY_ORDER.map((p) => (
                  <option key={p} value={p} className="bg-[var(--bg-elevated)]">
                    {p === 0 ? 'Set priority' : PRIORITY_META[p].label}
                  </option>
                ))}
              </select>
            </label>

            {/* Assignees (Multi-select) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setAssigneePickerOpen((v) => !v)}
                className="w-full flex items-center gap-2.5 min-h-[30px] py-1 px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] text-left cursor-pointer"
              >
                {issue.assignees.length > 0 ? (
                  <div className="flex flex-col gap-1.5 flex-1">
                    {issue.assignees.map((a) => (
                      <span key={a.login} className="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
                        <UserAvatar user={a} size={18} />
                        <span className="truncate">{a.name ?? a.login}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-[13px] text-[var(--text-muted)]">Assign…</span>
                )}
              </button>

              {assigneePickerOpen && (
                <div className="absolute left-0 top-[calc(100%+4px)] z-40 w-[224px] max-h-[220px] overflow-y-auto py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
                  <div className="px-2.5 py-1 text-[11px] text-[var(--text-muted)] flex justify-between">
                    <span>Assignees</span>
                    <button
                      type="button"
                      onClick={() => setAssigneePickerOpen(false)}
                      className="hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                  {collaborators.map((u) => {
                    const assigned = issue.assignees.some((a) => a.login === u.login);
                    return (
                      <button
                        key={u.login}
                        type="button"
                        onClick={() => handleToggleAssignee(u)}
                        className="w-full flex items-center justify-between px-2.5 h-[30px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <UserAvatar user={u} size={16} />
                          <span className="truncate">{u.name ?? u.login}</span>
                        </span>
                        {assigned && <Check className="w-3.5 h-3.5 text-[var(--accent)]" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* Labels Section */}
          <div className="space-y-2 relative">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--text-muted)]">Labels</span>
              <button
                type="button"
                onClick={() => {
                  setLabelSearch('');
                  setLabelPickerOpen((v) => !v);
                }}
                aria-label="Add label"
                className="w-5 h-5 flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {displayLabels.length === 0 && (
                <button
                  type="button"
                  onClick={() => setLabelPickerOpen(true)}
                  className="text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
                >
                  Add label…
                </button>
              )}
              {displayLabels.map((name) => {
                const meta = repoLabels.find((l) => l.name.toLowerCase() === name.toLowerCase());
                return (
                  <span
                    key={name}
                    className="inline-flex items-center gap-1.5 h-[22px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-primary)]"
                  >
                    <span
                      className="w-[6px] h-[6px] rounded-full"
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
            </div>

            {labelPickerOpen && (
              <div className="absolute left-0 top-[calc(100%+6px)] z-40 w-[232px] rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)] overflow-hidden">
                <input
                  type="text"
                  autoFocus
                  value={labelSearch}
                  onChange={(e) => setLabelSearch(e.target.value)}
                  placeholder="Filter labels..."
                  className="w-full h-[32px] px-2.5 bg-transparent border-b border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none"
                />
                <div className="max-h-[200px] overflow-y-auto py-1">
                  {filteredRepoLabels.map((l) => {
                    const active = issue.labels.includes(l.name);
                    return (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => handleToggleLabel(l.name)}
                        className="w-full flex items-center justify-between px-2.5 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: `#${l.color}` }} />
                          <span className="truncate">{l.name}</span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5 text-[var(--accent)]" />}
                      </button>
                    );
                  })}
                </div>
                <div className="px-2.5 py-1.5 border-t border-[var(--border-subtle)] text-right">
                  <button
                    type="button"
                    onClick={() => setLabelPickerOpen(false)}
                    className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* Milestone Section */}
          <div className="space-y-2">
            <span className="text-[12px] font-medium text-[var(--text-muted)] block">Milestone</span>
            <label className="flex items-center gap-2 h-[30px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer">
              <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <select
                value={issue.milestoneNumber ?? ''}
                onChange={(e) =>
                  void syncEngine.updateIssueLocal(issue.id, {
                    milestoneNumber: e.target.value ? Number(e.target.value) : null,
                  })
                }
                aria-label="Milestone"
                className={`flex-1 bg-transparent border-none outline-none text-[13px] cursor-pointer ${
                  activeMilestone ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-muted)]'
                }`}
              >
                <option value="" className="bg-[var(--bg-elevated)]">
                  No milestone
                </option>
                {repoMilestones.map((m) => (
                  <option key={m.id} value={m.number} className="bg-[var(--bg-elevated)]">
                    {m.title}
                  </option>
                ))}
              </select>
            </label>
            {activeMilestone && (
              <div className="space-y-1 pl-0.5">
                {(() => {
                  const list = milestoneIssues ?? [];
                  const openCount = list.length > 0 ? list.filter((i) => i.state === 'open').length : activeMilestone.open_issues;
                  const closedCount = list.length > 0 ? list.filter((i) => i.state === 'closed').length : activeMilestone.closed_issues;
                  const total = openCount + closedCount;
                  const pct = total > 0 ? Math.round((closedCount / total) * 100) : 0;
                  const due = formatDueDate(activeMilestone.due_on);
                  return (
                    <>
                      <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                        <div className="h-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span>{pct}% complete</span>
                        {due && (
                          <span className={due.overdue ? 'text-[var(--danger)]' : ''}>Due {due.text}</span>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* GitHub Conversation Controls */}
          <div className="space-y-2 relative">
            <span className="text-[12px] font-medium text-[var(--text-muted)] block">Conversation</span>
            {issue.locked ? (
              <button
                type="button"
                onClick={() => void syncEngine.toggleIssueLockLocal(issue.id, false)}
                className="w-full flex items-center gap-2 h-[28px] px-2 -mx-2 rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Unlock conversation</span>
              </button>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => setLockMenuOpen((v) => !v)}
                  className="w-full flex items-center gap-2 h-[28px] px-2 -mx-2 rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Lock conversation…</span>
                </button>
                {lockMenuOpen && (
                  <div className="mt-1 py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
                    <div className="px-2.5 py-1 text-[11px] text-[var(--text-muted)]">Lock reason</div>
                    {LOCK_REASONS.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        onClick={() => {
                          setLockMenuOpen(false);
                          void syncEngine.toggleIssueLockLocal(issue.id, true, r.value);
                        }}
                        className="w-full text-left px-2.5 h-[27px] text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="pt-2 space-y-1 text-[11.5px] text-[var(--text-muted)]">
              <div className="flex justify-between">
                <span>GitHub state</span>
                <span className="text-[var(--text-secondary)]">
                  {issue.state === 'open'
                    ? 'Open'
                    : issue.state_reason === 'not_planned'
                      ? 'Closed (not planned)'
                      : 'Closed (completed)'}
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
  onClickIssueRef: (num: number) => void;
}> = ({ event, onClickIssueRef }) => {
  const actorName = event.actor.name ?? event.actor.login;

  let detail: React.ReactNode = <span>{event.event}</span>;
  if (event.event === 'labeled' && event.label) {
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
    detail = (
      <span className="inline-flex items-center gap-1 flex-wrap">
        referenced this in
        <button
          type="button"
          onClick={() => onClickIssueRef(src.number)}
          className="font-mono-tabular text-[var(--accent-fg)] hover:underline cursor-pointer"
        >
          #{src.number}
        </button>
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
