import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  BarChart3,
  Bot,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  Github,
  Link2,
  MessageSquare,
  Pencil,
  RefreshCw,
  Send,
} from 'lucide-react';
import { db } from '../db/database';
import { syncEngine } from '../services/syncEngine';
import { buildReportShareUrl } from '../utils/router';
import { formatFullDate, formatRelativeDate } from '../utils/time';
import { UserAvatar } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ReportRenderer } from './reports/ReportRenderer';

interface ReportDetailViewProps {
  reportId: string;
  onBack: () => void;
  onOpenIssue: (issueId: string) => void;
  onOpenGitHubSettings?: () => void;
}

const AGENT_SPEC_SNIPPET = `# Cubic Report Format (for coding agents)
Store the report as a GitHub Discussion (e.g. in the "Reports" category).
Full reference: https://docs.cubicissues.dev/reports

\`\`\`markdown
---
title: Nightly Eval Dashboard
sources:
  runs:
    repo: OWNER/eval-results
    path: runs/        # single .json/.jsonl/.csv file OR directory of files
    format: json       # json | jsonl | ndjson | csv (auto-inferred)
    limit: 60          # max files when path is a directory
---

\\\`\\\`\\\`sql summary
SELECT pass_rate, total_cases, avg_latency_s FROM runs ORDER BY run_date DESC LIMIT 1
\\\`\\\`\\\`

\\\`\\\`\\\`kpi
- query: summary
  value: pass_rate
  label: Pass Rate
  format: percent
\\\`\\\`\\\`

\\\`\\\`\\\`chart
query: runs_trend
type: line        # line | area | bar | bar_horizontal | scatter | stacked_bar
x: run_date
y: pass_rate
yFormat: percent
\\\`\\\`\\\`

\\\`\\\`\\\`table
query: runs_trend
title: Recent Runs
sortBy: run_date
sortDir: desc
\\\`\\\`\\\`
\`\`\`
Built-in tables always available (no sources required): cubic_issues, cubic_pull_requests.
`;

export const ReportDetailView: React.FC<ReportDetailViewProps> = ({
  reportId,
  onBack,
  onOpenIssue,
  onOpenGitHubSettings,
}) => {
  const discussion = useLiveQuery(() => db.discussions.get(reportId), [reportId]);
  const comments = useLiveQuery(
    () =>
      db.discussionComments
        .where('[discussionKey+createdAt]')
        .between([reportId, ''], [reportId, '\uffff'])
        .toArray(),
    [reportId]
  );
  const repo = useLiveQuery(
    async () => (discussion ? await db.repos.get(discussion.repoFullName) : undefined),
    [discussion?.repoFullName]
  );

  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [copiedType, setCopiedType] = useState<'cubic' | 'github' | 'agent' | null>(null);

  // Optional inline edit mode (enabled when viewerCanUpdate; falls back gracefully on 403)
  const [editing, setEditing] = useState(false);
  const [editTab, setEditTab] = useState<'write' | 'preview'>('write');
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Optional reply composer
  const [commentText, setCommentText] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'forbidden' | 'not_found' | 'error'>('loading');
  const [loadErrorMsg, setLoadErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadState('loading');
    setLoadErrorMsg(null);
    void syncEngine
      .resolveDeepLinkDiscussion(reportId)
      .then((res) => {
        if (cancelled) return;
        if (res.status === 'found') {
          setLoadState('loaded');
        } else if (res.status === 'auth_required') {
          setLoadState('forbidden');
          setLoadErrorMsg(res.message ?? 'Sign in with GitHub to view this report.');
        } else if (res.status === 'not_found') {
          setLoadState('not_found');
          setLoadErrorMsg(res.message ?? 'Report not found.');
        } else {
          setLoadState('error');
          setLoadErrorMsg(res.message ?? 'Could not load report from GitHub.');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadState('error');
        setLoadErrorMsg(err instanceof Error ? err.message : 'Could not load report from GitHub.');
      });
    return () => {
      cancelled = true;
    };
  }, [reportId]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await syncEngine.syncDiscussionDetail(reportId);
      setRefreshNonce((n) => n + 1);
    } finally {
      setRefreshing(false);
    }
  }, [reportId]);

  const handleCopy = async (kind: 'cubic' | 'github' | 'agent') => {
    if (!discussion) return;
    const text =
      kind === 'cubic'
        ? buildReportShareUrl(discussion.repoFullName, discussion.number)
        : kind === 'github'
          ? discussion.url
          : AGENT_SPEC_SNIPPET;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(kind);
      setTimeout(() => setCopiedType(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleStartEdit = () => {
    if (!discussion) return;
    setEditTitle(discussion.title);
    setEditBody(discussion.body);
    setEditTab('write');
    setEditError(null);
    setEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!discussion) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      await syncEngine.updateDiscussionLocal(discussion.id, {
        title: editTitle.trim() || discussion.title,
        body: editBody,
      });
      setEditing(false);
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      setEditError(
        err instanceof Error
          ? err.message
          : 'Could not save changes (requires Discussions: Read & write). You can edit directly on GitHub.'
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!discussion || !commentText.trim()) return;
    setPostingComment(true);
    setCommentError(null);
    try {
      await syncEngine.addDiscussionCommentLocal(discussion.id, commentText.trim());
      setCommentText('');
    } catch (err) {
      setCommentError(
        err instanceof Error
          ? err.message
          : 'Posting comments requires Discussions: Read & write permission. You can reply directly on GitHub.'
      );
    } finally {
      setPostingComment(false);
    }
  };

  const threadedComments = useMemo(() => {
    const list = comments ?? [];
    const topLevel = list.filter((c) => !c.parentCommentId);
    const repliesByParent = new Map<string, typeof list>();
    for (const c of list) {
      if (!c.parentCommentId) continue;
      const arr = repliesByParent.get(c.parentCommentId) ?? [];
      arr.push(c);
      repliesByParent.set(c.parentCommentId, arr);
    }
    return { topLevel, repliesByParent };
  }, [comments]);

  if (!discussion) {
    return (
      <div className="h-full flex flex-col bg-[var(--bg-canvas)]">
        <header className="h-11 px-4 border-b border-[var(--border-subtle)] flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label="Back to reports"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="text-[13px] text-[var(--text-muted)]">
            {loadState === 'loading' ? 'Loading report…' : 'Report unavailable'}
          </span>
        </header>
        {loadState !== 'loading' && (
          <div className="p-8 max-w-md mx-auto text-center space-y-3">
            <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
              {loadState === 'forbidden' ? 'GitHub sign-in or permissions required' : 'Could not load report'}
            </h2>
            <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              {loadErrorMsg || 'Sign in with GitHub and ensure Discussions (Read-only) access is granted.'}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              {onOpenGitHubSettings && (
                <button
                  type="button"
                  onClick={onOpenGitHubSettings}
                  className="px-3 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12.5px] font-medium cursor-pointer"
                >
                  Open GitHub Settings
                </button>
              )}
              <button
                type="button"
                onClick={onBack}
                className="px-3 py-1.5 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] text-[var(--text-secondary)] cursor-pointer"
              >
                Back to Reports
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-[var(--bg-canvas)] overflow-hidden">
      {/* Top Bar */}
      <header className="shrink-0 h-11 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            title="Back to Reports"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
          <span className="text-[12.5px] text-[var(--text-muted)] truncate">
            {discussion.repoFullName}
          </span>
          <span className="text-[var(--text-faint)]">/</span>
          <span className="font-mono-tabular text-[12.5px] text-[var(--text-secondary)] shrink-0">
            #{discussion.number}
          </span>
          <span className="hidden sm:inline-flex items-center text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
            {discussion.categoryName}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopy('agent')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Copy Cubic Report format snippet for coding agents"
          >
            {copiedType === 'agent' ? (
              <Check className="w-3.5 h-3.5 text-[var(--success)]" />
            ) : (
              <Bot className="w-3.5 h-3.5" />
            )}
            <span className="hidden md:inline">
              {copiedType === 'agent' ? 'Copied spec' : 'Agent spec'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Refresh report and re-fetch data sources"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          {discussion.viewerCanUpdate && !editing && (
            <button
              type="button"
              onClick={handleStartEdit}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="Edit report Markdown"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopy('cubic')}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Copy Cubic report link"
          >
            {copiedType === 'cubic' ? (
              <Check className="w-3.5 h-3.5 text-[var(--success)]" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleCopy('github')}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Copy GitHub Discussion URL"
          >
            {copiedType === 'github' ? (
              <Check className="w-3.5 h-3.5 text-[var(--success)]" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
          </button>

          <a
            href={discussion.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title="Open Discussion on GitHub"
          >
            <Github className="w-3.5 h-3.5" />
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </header>

      {/* Scrollable Report Canvas */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-5xl mx-auto px-6 py-6 space-y-6">
          {/* Header block */}
          <div className="space-y-2 border-b border-[var(--border-subtle)] pb-4">
            <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)] leading-snug">
              {discussion.title}
            </h1>
            <div className="flex items-center gap-2.5 flex-wrap text-[12px] text-[var(--text-muted)]">
              {discussion.author && (
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <UserAvatar user={discussion.author} size={18} />
                  {discussion.author.login}
                </span>
              )}
              <span>·</span>
              <span title={formatFullDate(discussion.updatedAt)}>
                Updated {formatRelativeDate(discussion.updatedAt)}
              </span>
              {discussion.labels.map((l) => (
                <span
                  key={l.name}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] border border-[var(--border-default)]"
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: `#${l.color}` }}
                  />
                  {l.name}
                </span>
              ))}
            </div>
          </div>

          {/* Body or Editor */}
          {editing ? (
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setEditTab('write')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[12px] cursor-pointer ${
                      editTab === 'write'
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditTab('preview')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[12px] cursor-pointer ${
                      editTab === 'preview'
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Live Preview
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="px-2.5 py-1 rounded text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => void handleSaveEdit()}
                    className="px-3 py-1 rounded bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12px] font-medium disabled:opacity-40 cursor-pointer"
                  >
                    {savingEdit ? 'Saving…' : 'Save to GitHub'}
                  </button>
                </div>
              </div>

              <div className="p-4 space-y-3">
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[14px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
                {editTab === 'write' ? (
                  <textarea
                    rows={18}
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[12.5px] font-mono-tabular text-[var(--text-primary)] outline-none focus:border-[var(--accent)] resize-y"
                  />
                ) : (
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
                    <ReportRenderer
                      markdown={editBody}
                      repoFullName={discussion.repoFullName}
                      defaultBranch={repo?.defaultBranch}
                      onClickIssueRef={(num) => onOpenIssue(`${discussion.repoFullName}#${num}`)}
                    />
                  </div>
                )}

                {editError && (
                  <div className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)] flex items-center justify-between gap-2 flex-wrap">
                    <span>{editError}</span>
                    <a
                      href={discussion.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline font-medium"
                    >
                      Edit on GitHub
                    </a>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <ReportRenderer
              markdown={discussion.body}
              repoFullName={discussion.repoFullName}
              defaultBranch={repo?.defaultBranch}
              refreshNonce={refreshNonce}
              onClickIssueRef={(num) => onOpenIssue(`${discussion.repoFullName}#${num}`)}
            />
          )}

          {/* Discussion comments section */}
          <section className="pt-6 border-t border-[var(--border-subtle)] space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-[var(--text-muted)]" />
                Discussion ({comments?.length ?? discussion.commentsCount})
              </h2>
              <a
                href={discussion.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[12px] text-[var(--text-muted)] hover:text-[var(--accent-fg)] inline-flex items-center gap-1"
              >
                Open thread on GitHub
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {threadedComments.topLevel.length === 0 ? (
              <p className="text-[12.5px] text-[var(--text-muted)]">No comments yet.</p>
            ) : (
              <div className="space-y-3">
                {threadedComments.topLevel.map((c) => {
                  const replies = threadedComments.repliesByParent.get(c.id) ?? [];
                  return (
                    <div
                      key={c.id}
                      className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden"
                    >
                      <div className="px-3.5 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between text-[12px]">
                        <div className="flex items-center gap-2">
                          {c.author && <UserAvatar user={c.author} size={18} />}
                          <span className="font-medium text-[var(--text-primary)]">
                            {c.author?.login ?? 'ghost'}
                          </span>
                          <span
                            className="text-[var(--text-muted)]"
                            title={formatFullDate(c.createdAt)}
                          >
                            {formatRelativeDate(c.createdAt)}
                          </span>
                        </div>
                        {c.isAnswer && (
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_13%,transparent)]">
                            Answer
                          </span>
                        )}
                      </div>
                      <div className="px-4 py-3">
                        <MarkdownRenderer
                          markdown={c.body}
                          repoFullName={discussion.repoFullName}
                          defaultBranch={repo?.defaultBranch}
                          onClickIssueRef={(num) =>
                            onOpenIssue(`${discussion.repoFullName}#${num}`)
                          }
                        />
                      </div>

                      {replies.length > 0 && (
                        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-group)] divide-y divide-[var(--border-subtle)]">
                          {replies.map((r) => (
                            <div key={r.id} className="px-5 py-2.5 space-y-1.5">
                              <div className="flex items-center gap-2 text-[11.5px]">
                                {r.author && <UserAvatar user={r.author} size={16} />}
                                <span className="font-medium text-[var(--text-primary)]">
                                  {r.author?.login ?? 'ghost'}
                                </span>
                                <span
                                  className="text-[var(--text-muted)]"
                                  title={formatFullDate(r.createdAt)}
                                >
                                  {formatRelativeDate(r.createdAt)}
                                </span>
                              </div>
                              <MarkdownRenderer
                                markdown={r.body}
                                repoFullName={discussion.repoFullName}
                                defaultBranch={repo?.defaultBranch}
                                onClickIssueRef={(num) =>
                                  onOpenIssue(`${discussion.repoFullName}#${num}`)
                                }
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Optional reply composer (gracefully degrades to GitHub link if token is read-only) */}
            {!discussion.locked && (
              <form
                onSubmit={(e) => void handlePostComment(e)}
                className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 space-y-2.5"
              >
                <textarea
                  rows={3}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Add a comment to this report discussion…"
                  className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)] resize-y"
                />
                {commentError && (
                  <div className="text-[12px] text-[var(--danger)] flex items-center justify-between gap-2 flex-wrap">
                    <span>{commentError}</span>
                    <a
                      href={discussion.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline font-medium"
                    >
                      Comment on GitHub
                    </a>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    Requires Discussions (Read &amp; write) to post from Cubic.
                  </span>
                  <button
                    type="submit"
                    disabled={postingComment || !commentText.trim()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {postingComment ? 'Posting…' : 'Comment'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
