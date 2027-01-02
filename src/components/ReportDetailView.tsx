import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlignLeft,
  ArrowLeft,
  BarChart3,
  Check,
  Code2,
  Copy,
  Database,
  ExternalLink,
  Eye,
  Github,
  Link2,
  Loader2,
  MessageSquare,
  Pencil,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { compileReport } from '../services/reports/compiler';
import { syncEngine } from '../services/syncEngine';
import { buildReportShareUrl } from '../utils/router';
import { formatFullDate, formatRelativeDate } from '../utils/time';
import { UserAvatar } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ReportRenderer, type ReportEngineStatus } from './reports/ReportRenderer';

interface ReportDetailViewProps {
  reportId: string;
  reportStateSearch?: string;
  onReportStateSearchChange?: (nextSearch: string, mode?: 'replace' | 'push') => void;
  onBack: () => void;
  onOpenIssue: (issueId: string) => void;
  onCanonicalizeReportId?: (canonicalId: string) => void;
  onOpenGitHubSettings?: () => void;
}

export const ReportDetailView: React.FC<ReportDetailViewProps> = ({
  reportId,
  reportStateSearch = '',
  onReportStateSearchChange,
  onBack,
  onOpenIssue,
  onCanonicalizeReportId,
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
    async () => (discussion ? ((await db.repos.get(discussion.repoFullName)) ?? null) : null),
    [discussion?.repoFullName]
  );

  // Auto-refresh built-in table queries (cubic_issues / cubic_pull_requests) ONLY when a cold
  // deep-linked repository finishes its initial background sync (null -> timestamp), never on
  // routine 30s background polls while reading or editing a report.
  const repoSyncedBaselineRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (repo === undefined) return;
    const syncedAt = repo?.lastSyncedAt ?? null;
    if (repoSyncedBaselineRef.current === undefined) {
      repoSyncedBaselineRef.current = syncedAt;
      return;
    }
    if (repoSyncedBaselineRef.current === null && syncedAt !== null) {
      repoSyncedBaselineRef.current = syncedAt;
      setRefreshNonce((n) => n + 1);
    } else if (syncedAt) {
      repoSyncedBaselineRef.current = syncedAt;
    }
  }, [repo]);

  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [copiedType, setCopiedType] = useState<'cubic' | 'github' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [engineStatus, setEngineStatus] = useState<ReportEngineStatus | null>(null);
  const [enginePopoverOpen, setEnginePopoverOpen] = useState(false);
  const enginePopoverRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLDivElement>(null);
  const [activeHeadingIdx, setActiveHeadingIdx] = useState<number>(0);

  // Optional inline edit mode (enabled when viewerCanUpdate; falls back gracefully on 403)
  const [editing, setEditing] = useState(false);
  const [editTab, setEditTab] = useState<'write' | 'preview'>('write');
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editBaseUpdatedAt, setEditBaseUpdatedAt] = useState<string | null>(null);
  const [editConflict, setEditConflict] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const reportStructure = useMemo(
    () => compileReport(discussion?.body ?? '', discussion?.repoFullName),
    [discussion?.body, discussion?.repoFullName]
  );
  const isDashboardLayout = reportStructure.layout === 'dashboard';
  const showOutline =
    !editing &&
    !commentsOpen &&
    !isDashboardLayout &&
    reportStructure.headings.length >= 2;

  // Scroll-spy for the "On this page" outline in report layout
  useEffect(() => {
    if (!showOutline) return;
    const scroller = scrollContainerRef.current;
    const article = articleRef.current;
    if (!scroller || !article) return;

    const updateActive = () => {
      // Query rendered prose headings directly (DOMPurify intentionally strips raw id attrs)
      const headingEls = Array.from(article.querySelectorAll('.cubic-prose h2, .cubic-prose h3'));
      if (headingEls.length === 0) return;
      const scrollerTop = scroller.getBoundingClientRect().top;
      let active = 0;
      for (let i = 0; i < headingEls.length; i++) {
        const offset = headingEls[i].getBoundingClientRect().top - scrollerTop;
        if (offset <= 88) {
          active = i;
        } else {
          break;
        }
      }
      setActiveHeadingIdx(active);
    };

    updateActive();
    scroller.addEventListener('scroll', updateActive, { passive: true });
    return () => scroller.removeEventListener('scroll', updateActive);
  }, [showOutline, discussion?.body, refreshNonce]);

  const handleJumpToHeading = (idx: number) => {
    setActiveHeadingIdx(idx);
    const article = articleRef.current;
    if (!article) return;
    const headingEls = Array.from(article.querySelectorAll('.cubic-prose h2, .cubic-prose h3'));
    const target = headingEls[idx];
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Optional reply composer
  const [commentText, setCommentText] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'forbidden' | 'not_found' | 'error'>('loading');
  const [loadErrorMsg, setLoadErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Close engine status popover on outside click
  useEffect(() => {
    if (!enginePopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (enginePopoverRef.current && !enginePopoverRef.current.contains(e.target as Node)) {
        setEnginePopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [enginePopoverOpen]);

  // Intercept Escape before global App handler so unsaved edits are never discarded
  // and popovers / comments sidebar close cleanly before navigating back to the reports list.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Yield to any open interactive report overlay (modal/drawer/popover) — one Escape per layer!
      if (document.querySelector('dialog[open], [data-cubic-overlay="true"]')) return;
      if (enginePopoverOpen) {
        e.preventDefault();
        e.stopPropagation();
        setEnginePopoverOpen(false);
        return;
      }
      if (editing) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (commentsOpen) {
        e.preventDefault();
        e.stopPropagation();
        setCommentsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [editing, commentsOpen, enginePopoverOpen]);

  useEffect(() => {
    let cancelled = false;
    setLoadState('loading');
    setLoadErrorMsg(null);
    void syncEngine
      .resolveDeepLinkDiscussion(reportId)
      .then((res) => {
        if (cancelled) return;
        if (res.canonicalId && res.canonicalId !== reportId) {
          onCanonicalizeReportId?.(res.canonicalId);
        }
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
  }, [reportId, onCanonicalizeReportId]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await syncEngine.syncDiscussionDetail(reportId);
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      setRefreshError(
        err instanceof Error ? err.message : 'Failed to refresh report from GitHub.'
      );
    } finally {
      setRefreshing(false);
    }
  }, [reportId]);

  const handleCopy = async (kind: 'cubic' | 'github') => {
    if (!discussion) return;
    const text =
      kind === 'cubic'
        ? buildReportShareUrl(discussion.repoFullName, discussion.number, reportStateSearch)
        : discussion.url;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(kind);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedType(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleStartEdit = () => {
    if (!discussion) return;
    setEditTitle(discussion.title);
    setEditBody(discussion.body);
    setEditBaseUpdatedAt(discussion.updatedAt);
    setEditConflict(false);
    setEditTab('write');
    setEditError(null);
    setEditing(true);
  };

  const handleSaveEdit = async (forceOverwrite = false) => {
    if (!discussion) return;
    setSavingEdit(true);
    setEditError(null);
    setEditConflict(false);
    try {
      await syncEngine.updateDiscussionLocal(discussion.id, {
        title: editTitle.trim() || discussion.title,
        body: editBody,
        expectedUpdatedAt: forceOverwrite ? undefined : (editBaseUpdatedAt ?? undefined),
      });
      setEditing(false);
      setEditBaseUpdatedAt(null);
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      if ((err as Error & { code?: string })?.code === 'EDIT_CONFLICT') {
        setEditConflict(true);
      }
      setEditError(
        err instanceof Error
          ? err.message
          : 'Could not save changes (requires Discussions: Read & write). You can edit directly on GitHub.'
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleReloadLatestIntoEditor = () => {
    if (!discussion) return;
    setEditTitle(discussion.title);
    setEditBody(discussion.body);
    setEditBaseUpdatedAt(discussion.updatedAt);
    setEditConflict(false);
    setEditError(null);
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

  const totalComments = discussion.commentsLoadedAt
    ? (comments?.length ?? discussion.commentsCount)
    : discussion.commentsCount;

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
          {engineStatus?.isCubicReport && (
            <div ref={enginePopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setEnginePopoverOpen((v) => !v)}
                aria-expanded={enginePopoverOpen}
                aria-label="Report engine status and data sources"
                title={
                  engineStatus.loading
                    ? 'Running SQLite queries…'
                    : engineStatus.totalDurationMs > 0
                      ? `Live Report · SQLite ${engineStatus.totalDurationMs}ms`
                      : 'Live Report · SQLite engine'
                }
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  enginePopoverOpen
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-fg)]'
                    : engineStatus.loading
                      ? 'text-[var(--accent-fg)] hover:bg-[var(--bg-hover)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {engineStatus.loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Database className="w-3.5 h-3.5" />
                )}
              </button>

              {enginePopoverOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-72 rounded-lg border border-[var(--border-popover)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-3 z-50 space-y-2.5 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                      <Database className="w-3.5 h-3.5 text-[var(--accent-fg)]" />
                      Live Report
                    </span>
                    <span className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                      {engineStatus.loading
                        ? 'Running…'
                        : engineStatus.totalDurationMs > 0
                          ? `SQLite ${engineStatus.totalDurationMs}ms`
                          : 'Ready'}
                    </span>
                  </div>

                  {engineStatus.loadedMeta.length > 0 ? (
                    <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                      <div className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                        Data sources
                      </div>
                      {engineStatus.loadedMeta.map((m) => (
                        <div
                          key={m.name}
                          className="rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-1.5 space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-tabular font-medium text-[var(--text-primary)] truncate">
                              {m.name}
                            </span>
                            <span className="text-[11px] tabular-nums text-[var(--text-secondary)] shrink-0">
                              {m.rowCount.toLocaleString()} rows
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                            <span className="truncate font-mono-tabular">
                              {m.repoFullName}/{m.path}
                            </span>
                            <span className="shrink-0">
                              {m.offlineFallback
                                ? 'offline'
                                : m.cachedBlobs > 0 && m.fetchedBlobs === 0
                                  ? 'cached'
                                  : `${m.fileCount} ${m.fileCount === 1 ? 'file' : 'files'}`}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-[var(--text-muted)] border-t border-[var(--border-subtle)] pt-2">
                      Executed in-browser via SQLite using built-in workspace tables / inline SQL.
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-muted)]">
                    <span className="tabular-nums">
                      {engineStatus.queriesCount}{' '}
                      {engineStatus.queriesCount === 1 ? 'query' : 'queries'}
                    </span>
                    <button
                      type="button"
                      disabled={engineStatus.loading}
                      onClick={() => {
                        setRefreshNonce((n) => n + 1);
                        setEnginePopoverOpen(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium cursor-pointer disabled:opacity-40"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Re-run
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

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

          <div className="w-px h-4 bg-[var(--border-subtle)] mx-1" />

          <button
            type="button"
            onClick={() => setCommentsOpen((v) => !v)}
            aria-expanded={commentsOpen}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] transition-colors cursor-pointer ${
              commentsOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent-fg)] font-medium'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
            title={commentsOpen ? 'Hide comments sidebar' : 'Show comments sidebar'}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Comments</span>
            {totalComments > 0 && (
              <span className="text-[11px] tabular-nums px-1.5 py-0.2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                {totalComments}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Main split: Scrollable Report Canvas (+ optional "On this page" outline) + Collapsible Right Comments Sidebar */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div ref={scrollContainerRef} className="flex-1 min-w-0 overflow-y-auto">
          <div
            className={
              showOutline
                ? 'max-w-6xl mx-auto px-7 py-6 flex items-start gap-8 xl:gap-12'
                : isDashboardLayout
                  ? 'max-w-6xl mx-auto px-7 py-6'
                  : 'max-w-5xl mx-auto px-7 py-6'
            }
          >
            <div
              ref={articleRef}
              className={showOutline ? 'flex-1 min-w-0 max-w-4xl space-y-6' : 'space-y-6'}
            >
            {/* Header block */}
            {refreshError && (
              <div className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)] flex items-center justify-between gap-2">
                <span>{refreshError}</span>
                <button
                  type="button"
                  onClick={() => setRefreshError(null)}
                  className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                  aria-label="Dismiss error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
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
                      <div className="flex items-center gap-2 shrink-0">
                        {editConflict && (
                          <>
                            <button
                              type="button"
                              onClick={handleReloadLatestIntoEditor}
                              className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[var(--text-primary)] font-medium cursor-pointer"
                            >
                              Reload latest
                            </button>
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={() => void handleSaveEdit(true)}
                              className="px-2 py-0.5 rounded bg-[var(--danger)] text-white font-medium cursor-pointer disabled:opacity-40"
                            >
                              Overwrite anyway
                            </button>
                          </>
                        )}
                        <a
                          href={discussion.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline font-medium"
                        >
                          Edit on GitHub
                        </a>
                      </div>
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
                reportStateSearch={reportStateSearch}
                onReportStateSearchChange={onReportStateSearchChange}
                onEngineStatus={setEngineStatus}
                onClickIssueRef={(num) => onOpenIssue(`${discussion.repoFullName}#${num}`)}
              />
            )}
            </div>

            {showOutline && (
              <aside
                aria-label="On this page"
                className="hidden lg:block w-44 xl:w-48 shrink-0 sticky top-6 pt-1 space-y-2.5"
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <AlignLeft className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>On this page</span>
                </div>
                <nav className="space-y-1">
                  {reportStructure.headings.map((h, idx) => {
                    const isActive = idx === activeHeadingIdx;
                    return (
                      <button
                        key={`${h.id}-${idx}`}
                        type="button"
                        onClick={() => handleJumpToHeading(idx)}
                        className={`block w-full text-left text-[12.5px] leading-snug py-0.5 truncate transition-colors cursor-pointer ${
                          h.level === 3 ? 'pl-3.5' : 'pl-0'
                        } ${
                          isActive
                            ? 'text-[var(--text-primary)] font-medium'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                        title={h.text}
                      >
                        {h.text}
                      </button>
                    );
                  })}
                </nav>
              </aside>
            )}
          </div>
        </div>

        {/* Collapsible Right-Hand Comments Sidebar (collapsed by default) */}
        {commentsOpen && (
          <aside
            aria-label="Report comments"
            className="w-[340px] max-w-[85vw] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-col overflow-hidden"
          >
            <div className="shrink-0 h-11 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>Comments</span>
                <span className="text-[11.5px] font-normal text-[var(--text-muted)] tabular-nums">
                  ({totalComments})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCommentsOpen(false)}
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                aria-label="Close comments sidebar"
                title="Close comments"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {threadedComments.topLevel.length === 0 ? (
                <div className="py-10 text-center space-y-1.5">
                  <MessageSquare className="w-5 h-5 text-[var(--text-faint)] mx-auto" />
                  <p className="text-[12.5px] text-[var(--text-muted)]">No comments yet.</p>
                </div>
              ) : (
                threadedComments.topLevel.map((c) => {
                  const replies = threadedComments.repliesByParent.get(c.id) ?? [];
                  return (
                    <div
                      key={c.id}
                      className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden"
                    >
                      <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[11.5px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {c.author && <UserAvatar user={c.author} size={16} />}
                          <span className="font-medium text-[var(--text-primary)] truncate">
                            {c.author?.login ?? 'ghost'}
                          </span>
                          <span
                            className="text-[var(--text-muted)] shrink-0"
                            title={formatFullDate(c.createdAt)}
                          >
                            {formatRelativeDate(c.createdAt)}
                          </span>
                        </div>
                        {c.isAnswer && (
                          <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_13%,transparent)] shrink-0">
                            Answer
                          </span>
                        )}
                      </div>
                      <div className="px-3 py-2.5 text-[13px]">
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
                            <div key={r.id} className="px-3.5 py-2 space-y-1">
                              <div className="flex items-center gap-1.5 text-[11px]">
                                {r.author && <UserAvatar user={r.author} size={15} />}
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
                })
              )}
            </div>

            {!discussion.locked && (
              <form
                onSubmit={(e) => void handlePostComment(e)}
                className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-3 space-y-2"
              >
                <textarea
                  rows={3}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && commentText.trim()) {
                      e.preventDefault();
                      void handlePostComment(e);
                    }
                  }}
                  placeholder="Add a comment…"
                  className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)] resize-none"
                />
                {commentError && (
                  <div className="text-[11.5px] text-[var(--danger)]">{commentError}</div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] text-[var(--text-muted)]">⌘↵ to send</span>
                  <button
                    type="submit"
                    disabled={postingComment || !commentText.trim()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
                  >
                    <Send className="w-3 h-3" />
                    {postingComment ? 'Posting…' : 'Comment'}
                  </button>
                </div>
              </form>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
