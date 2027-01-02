import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Copy,
  Check,
  ExternalLink,
  FileText,
  Lock,
  MessageSquare,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { useAuthSession } from '../services/authSession';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  GitHubDiscussion,
  GitHubDiscussionCategory,
  RepoRecord,
} from '../types/github';
import { formatRelativeDate } from '../utils/time';
import { UserAvatar } from './Icons';
import { LiveSyncIndicator } from './LiveSyncIndicator';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

interface ReportsListViewProps {
  title: string;
  repoFilter: string | 'all';
  discussions: GitHubDiscussion[];
  repos: RepoRecord[];
  onOpenReport: (discussionId: string) => void;
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  onOpenSyncSettings?: () => void;
  offlineMode?: boolean;
  isDemo?: boolean;
}

const REPORT_CATEGORY_SLUGS = new Set([
  'reports',
  'report',
  'dashboards',
  'dashboard',
  'evals',
  'metrics',
  'analytics',
]);

const STARTER_TEMPLATES: {
  id: string;
  name: string;
  description: string;
  title: string;
  body: (repoFullName: string) => string;
}[] = [
  {
    id: 'workspace-health',
    name: 'Repository Issue & PR Health (Zero setup)',
    description: 'Uses built-in cubic_issues and cubic_pull_requests tables immediately.',
    title: 'Weekly Issue & PR Health',
    body: (repo) => `---
title: Weekly Issue & PR Health
---

Live summary powered by Cubic's built-in \`cubic_issues\` and \`cubic_pull_requests\` tables for **${repo}**.

\`\`\`sql summary
SELECT
  SUM(CASE WHEN state = 'open' THEN 1 ELSE 0 END) AS open_issues,
  SUM(CASE WHEN state = 'closed' THEN 1 ELSE 0 END) AS closed_issues,
  (SELECT COUNT(*) FROM cubic_pull_requests WHERE state = 'open') AS open_prs,
  (SELECT COUNT(*) FROM cubic_pull_requests WHERE merged = 1) AS merged_prs
FROM cubic_issues
\`\`\`

\`\`\`kpi
- query: summary
  value: open_issues
  label: Open Issues
  format: integer
- query: summary
  value: closed_issues
  label: Closed Issues
  format: integer
- query: summary
  value: open_prs
  label: Open PRs
  format: integer
- query: summary
  value: merged_prs
  label: Merged PRs
  format: integer
\`\`\`

\`\`\`sql by_status
SELECT
  COALESCE(status, state) AS status,
  COUNT(*) AS count
FROM cubic_issues
GROUP BY COALESCE(status, state)
ORDER BY count DESC
\`\`\`

\`\`\`chart
query: by_status
type: bar_horizontal
x: count
y: status
title: Issues by Status
xLabel: Issues
\`\`\`

\`\`\`sql recent_open
SELECT
  '#' || number AS issue,
  title,
  COALESCE(status, state) AS status,
  COALESCE(author, '—') AS author,
  substr(updated_at, 1, 10) AS updated
FROM cubic_issues
WHERE state = 'open'
ORDER BY updated_at DESC
LIMIT 50
\`\`\`

\`\`\`table
query: recent_open
title: Recently Updated Open Issues
search: true
pageSize: 15
\`\`\`
`,
  },
  {
    id: 'nightly-evals',
    name: 'Nightly Evals & Agent Runs',
    description: 'Reads nightly JSON files pushed to an eval-results repository.',
    title: 'Nightly Eval Dashboard',
    body: (repo) => {
      const owner = repo.split('/')[0] || 'your-org';
      return `---
title: Nightly Eval Dashboard
sources:
  runs:
    repo: ${owner}/eval-results
    path: runs/
    format: json
    limit: 60
---

Automated nightly evaluation trends loaded directly from \`${owner}/eval-results\`.

\`\`\`sql latest
SELECT
  pass_rate,
  pass_rate - LAG(pass_rate) OVER (ORDER BY run_date) AS pass_delta,
  total_cases,
  avg_latency_s,
  cost_usd
FROM runs
ORDER BY run_date DESC
LIMIT 1
\`\`\`

\`\`\`sql trend
SELECT run_date, pass_rate, avg_latency_s, cost_usd
FROM runs
ORDER BY run_date ASC
\`\`\`

\`\`\`kpi
- query: latest
  value: pass_rate
  label: Pass Rate
  format: percent
  delta: pass_delta
  deltaFormat: percent
  sparklineQuery: trend
  sparklineX: run_date
  sparklineY: pass_rate
- query: latest
  value: total_cases
  label: Total Cases
  format: integer
- query: latest
  value: avg_latency_s
  label: Avg Latency
  format: duration_s
- query: latest
  value: cost_usd
  label: Run Cost
  format: currency
\`\`\`

\`\`\`chart
query: trend
type: line
x: run_date
y: pass_rate
yFormat: percent
yDomain: [0, 1]
title: Nightly Pass Rate Trend
\`\`\`

\`\`\`table
query: trend
title: Recent Nightly Runs
sortBy: run_date
sortDir: desc
\`\`\`
`;
    },
  },
];

export const ReportsListView: React.FC<ReportsListViewProps> = ({
  title,
  repoFilter,
  discussions,
  repos,
  onOpenReport,
  syncRuntime,
  livePollingEnabled = true,
  onOpenSyncSettings,
  offlineMode,
  isDemo,
}) => {
  const auth = useAuthSession();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('smart');
  const [syncing, setSyncing] = useState(false);
  const [disabledRepos, setDisabledRepos] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);

  // Create modal state
  const nonDemoRepos = useMemo(() => repos.filter((r) => !r.isDemo), [repos]);
  const repoListKey = useMemo(
    () => nonDemoRepos.map((r) => r.fullName).sort().join(','),
    [nonDemoRepos]
  );
  const [newRepo, setNewRepo] = useState<string>(
    repoFilter !== 'all' ? repoFilter : nonDemoRepos[0]?.fullName ?? ''
  );
  const [newCategories, setNewCategories] = useState<GitHubDiscussionCategory[]>([]);
  const [newCategoryId, setNewCategoryId] = useState<string>('');
  const [newTemplateId, setNewTemplateId] = useState<string>('workspace-health');
  const [newTitle, setNewTitle] = useState<string>(STARTER_TEMPLATES[0].title);
  const [newBody, setNewBody] = useState<string>(
    STARTER_TEMPLATES[0].body(repoFilter !== 'all' ? repoFilter : nonDemoRepos[0]?.fullName ?? 'owner/repo')
  );
  const [bodyTouched, setBodyTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [copiedFallback, setCopiedFallback] = useState(false);

  useEffect(() => {
    setDisabledRepos([]);
    setCategoryFilter('smart');
  }, [repoFilter]);

  useEffect(() => {
    if (repoFilter !== 'all') {
      setNewRepo(repoFilter);
    } else if (!newRepo && nonDemoRepos[0]) {
      setNewRepo(nonDemoRepos[0].fullName);
    }
  }, [repoFilter, nonDemoRepos, newRepo]);

  // Keep template body repo references in sync when switching newRepo unless user already edited the body
  useEffect(() => {
    if (bodyTouched || !newRepo) return;
    const tpl = STARTER_TEMPLATES.find((t) => t.id === newTemplateId);
    if (tpl) setNewBody(tpl.body(newRepo));
  }, [newRepo, newTemplateId, bodyTouched]);

  const handleRefresh = async () => {
    if (isDemo || offlineMode) return;
    setSyncing(true);
    try {
      const targets =
        repoFilter !== 'all' ? [repoFilter] : nonDemoRepos.map((r) => r.fullName);
      const disabled: string[] = [];
      for (const r of targets) {
        const res = await syncEngine.syncRepoDiscussions(r).catch(() => null);
        if (res && !res.hasDiscussionsEnabled) {
          disabled.push(r);
        }
      }
      setDisabledRepos(disabled);
    } finally {
      setSyncing(false);
    }
  };

  // Auto-sync discussions on mount or when repoFilter / connected repos change
  useEffect(() => {
    if (isDemo || offlineMode || !repoListKey) return;
    let cancelled = false;
    setSyncing(true);
    const targets =
      repoFilter !== 'all' ? [repoFilter] : repoListKey.split(',').filter(Boolean);
    void (async () => {
      const disabled: string[] = [];
      for (const r of targets) {
        if (cancelled) break;
        const res = await syncEngine.syncRepoDiscussions(r).catch(() => null);
        if (res && !res.hasDiscussionsEnabled) {
          disabled.push(r);
        }
      }
      if (!cancelled) {
        setDisabledRepos(disabled);
        setSyncing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoFilter, isDemo, offlineMode, repoListKey]);

  // Load categories for the selected repo in the create modal
  useEffect(() => {
    if (!createOpen || !newRepo) return;
    let cancelled = false;
    const meta = syncEngine.getRepoDiscussionMeta(newRepo);
    if (meta && meta.categories.length > 0) {
      setNewCategories(meta.categories);
      const preferred =
        meta.categories.find((c) => REPORT_CATEGORY_SLUGS.has(c.slug.toLowerCase())) ??
        meta.categories[0];
      setNewCategoryId((prev) =>
        meta.categories.some((c) => c.id === prev) ? prev : preferred?.id ?? ''
      );
      return;
    }
    setNewCategories([]);
    setNewCategoryId('');
    void syncEngine
      .syncRepoDiscussions(newRepo)
      .then((res) => {
        if (cancelled) return;
        setNewCategories(res.categories);
        const preferred =
          res.categories.find((c) => REPORT_CATEGORY_SLUGS.has(c.slug.toLowerCase())) ??
          res.categories[0];
        setNewCategoryId(preferred?.id ?? '');
      })
      .catch(() => {
        if (!cancelled) {
          setNewCategories([]);
          setNewCategoryId('');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [createOpen, newRepo]);

  const scopedDiscussions = useMemo(() => {
    return repoFilter === 'all'
      ? discussions
      : discussions.filter((d) => d.repoFullName === repoFilter);
  }, [discussions, repoFilter]);

  const hasReportItems = useMemo(
    () =>
      scopedDiscussions.some(
        (d) => d.isCubicReport || REPORT_CATEGORY_SLUGS.has(d.categorySlug.toLowerCase())
      ),
    [scopedDiscussions]
  );

  const uniqueCategories = useMemo(() => {
    const map = new Map<string, { slug: string; name: string; count: number }>();
    for (const d of scopedDiscussions) {
      const key = d.categorySlug.toLowerCase();
      const prev = map.get(key);
      if (prev) prev.count += 1;
      else map.set(key, { slug: key, name: d.categoryName, count: 1 });
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [scopedDiscussions]);

  const filteredDiscussions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedDiscussions
      .filter((d) => {
        if (categoryFilter === 'smart') {
          if (hasReportItems) {
            return (
              d.isCubicReport || REPORT_CATEGORY_SLUGS.has(d.categorySlug.toLowerCase())
            );
          }
          return true;
        }
        if (categoryFilter === 'all') return true;
        return d.categorySlug.toLowerCase() === categoryFilter;
      })
      .filter((d) => {
        if (!q) return true;
        return (
          d.title.toLowerCase().includes(q) ||
          d.categoryName.toLowerCase().includes(q) ||
          d.repoFullName.toLowerCase().includes(q) ||
          `#${d.number}`.includes(q) ||
          (d.author?.login.toLowerCase().includes(q) ?? false)
        );
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [scopedDiscussions, categoryFilter, hasReportItems, search]);

  const applyTemplate = (templateId: string) => {
    setNewTemplateId(templateId);
    const tpl = STARTER_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    setNewTitle(tpl.title);
    setNewBody(tpl.body(newRepo || 'owner/repo'));
    setBodyTouched(false);
  };

  const handleCreateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRepo || !newCategoryId || !newTitle.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await syncEngine.createDiscussionLocal({
        repoFullName: newRepo,
        categoryId: newCategoryId,
        title: newTitle.trim(),
        body: newBody,
      });
      setCreateOpen(false);
      onOpenReport(created.id);
    } catch (err) {
      setCreateError(
        err instanceof Error
          ? err.message
          : 'Could not create report directly. Ensure Discussions (Read & write) permission is granted, or copy the Markdown and paste it on GitHub.'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleCopyFallback = async () => {
    try {
      await navigator.clipboard.writeText(newBody);
      setCopiedFallback(true);
      setTimeout(() => setCopiedFallback(false), 1800);
    } catch {
      // ignore
    }
  };

  const showUnauthorizedBanner = syncRuntime?.discussionsAccessError === 'unauthorized';
  const showForbiddenBanner = syncRuntime?.discussionsAccessError === 'forbidden';
  const allTargetReposDisabled =
    !showForbiddenBanner &&
    !showUnauthorizedBanner &&
    disabledRepos.length > 0 &&
    scopedDiscussions.length === 0 &&
    (repoFilter !== 'all' || disabledRepos.length === nonDemoRepos.length);

  return (
    <div className="h-full flex flex-col bg-[var(--bg-canvas)] overflow-hidden">
      {/* Top bar */}
      <header className="shrink-0 h-11 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart3 className="w-4 h-4 text-[var(--accent-fg)] shrink-0" />
          <h1 className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
            {title}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
            {filteredDiscussions.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-52 hidden sm:block">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter reports…"
              className="w-full pl-7 pr-2.5 py-1 text-[12px] rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          <a
            href="https://docs.cubicissues.dev/reports"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title="Cubic Reports documentation & agent specification"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Docs</span>
          </a>

          {syncRuntime && (
            <LiveSyncIndicator
              syncRuntime={syncRuntime}
              livePollingEnabled={livePollingEnabled}
              onSyncNow={() => void handleRefresh()}
              onOpenSyncSettings={onOpenSyncSettings}
            />
          )}

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={syncing || offlineMode}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            title="Refresh reports from GitHub Discussions"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          </button>

          {!isDemo && nonDemoRepos.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12px] font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New report
            </button>
          )}
        </div>
      </header>

      {/* Category filter strip */}
      <div className="shrink-0 px-4 py-2 border-b border-[var(--border-subtle)] flex items-center gap-1.5 overflow-x-auto">
        {hasReportItems && (
          <button
            type="button"
            onClick={() => setCategoryFilter('smart')}
            className={`px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors shrink-0 cursor-pointer ${
              categoryFilter === 'smart'
                ? 'bg-[var(--accent-soft)] text-[var(--accent-fg)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            Reports
          </button>
        )}
        <button
          type="button"
          onClick={() => setCategoryFilter('all')}
          className={`px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors shrink-0 cursor-pointer ${
            categoryFilter === 'all' || (!hasReportItems && categoryFilter === 'smart')
              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          All discussions
          <span className="ml-1.5 text-[11px] text-[var(--text-muted)] tabular-nums">
            {scopedDiscussions.length}
          </span>
        </button>
        {uniqueCategories.map((cat) => (
          <button
            key={cat.slug}
            type="button"
            onClick={() => setCategoryFilter(cat.slug)}
            className={`px-2.5 py-1 rounded-md text-[12px] transition-colors shrink-0 cursor-pointer ${
              categoryFilter === cat.slug
                ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {cat.name}
            <span className="ml-1.5 text-[11px] text-[var(--text-muted)] tabular-nums">
              {cat.count}
            </span>
          </button>
        ))}
      </div>

      {/* Main list / empty / permission states */}
      <div className="flex-1 overflow-y-auto">
        {showUnauthorizedBanner && (
          <div className="m-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 flex items-start gap-3">
            <Lock className="w-4 h-4 text-[var(--warning-fg)] mt-0.5 shrink-0" />
            <div className="space-y-1.5 text-[12.5px]">
              <div className="font-semibold text-[var(--text-primary)]">
                GitHub session expired
              </div>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                Your GitHub authentication token is expired or invalid. Sign in again in Settings to
                load Reports from GitHub Discussions.
              </p>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  className="px-2.5 py-1 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] cursor-pointer"
                >
                  Retry
                </button>
              </div>
            </div>
          </div>
        )}

        {showForbiddenBanner && (
          <div className="m-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 flex items-start gap-3">
            <Lock className="w-4 h-4 text-[var(--warning-fg)] mt-0.5 shrink-0" />
            <div className="space-y-1.5 text-[12.5px]">
              <div className="font-semibold text-[var(--text-primary)]">
                Discussions permission required
              </div>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                Cubic stores report definitions in <strong>GitHub Discussions</strong>. Grant{' '}
                <strong>Discussions: Read-only</strong> (or <strong>Read &amp; write</strong> to
                create/comment from Cubic) on your GitHub App installation
                {auth.patDisabled ? '' : ' or Personal Access Token'}, then click Refresh.
              </p>
              <div className="flex items-center gap-2 pt-1">
                <a
                  href="https://github.com/settings/installations"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12px] font-medium"
                >
                  Open GitHub App installations
                  <ExternalLink className="w-3 h-3" />
                </a>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  className="px-2.5 py-1 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] cursor-pointer"
                >
                  Retry
                </button>
              </div>
            </div>
          </div>
        )}

        {allTargetReposDisabled && (
          <div className="m-6 max-w-lg mx-auto text-center space-y-3 py-8">
            <div className="w-10 h-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] flex items-center justify-center mx-auto">
              <BarChart3 className="w-5 h-5 text-[var(--text-muted)]" />
            </div>
            <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
              Enable GitHub Discussions to host Reports
            </h2>
            <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              Discussions are currently turned off on{' '}
              <code className="font-mono-tabular">{disabledRepos.join(', ')}</code>. Turn on
              Discussions in your GitHub repository settings (and optionally create a{' '}
              <strong>Reports</strong> category) so agents and teammates can publish live Cubic
              Reports.
            </p>
            {repoFilter !== 'all' && (
              <a
                href={`https://github.com/${repoFilter}/settings`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12.5px] font-medium"
              >
                Open {repoFilter} Settings
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {!showForbiddenBanner && !showUnauthorizedBanner && !allTargetReposDisabled && filteredDiscussions.length === 0 && (
          <div className="m-6 max-w-md mx-auto text-center space-y-3 py-10">
            <div className="w-10 h-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] flex items-center justify-center mx-auto">
              <BarChart3 className="w-5 h-5 text-[var(--accent-fg)]" />
            </div>
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {syncing ? 'Loading reports from GitHub…' : 'No reports yet'}
            </h2>
            <p className="text-[12.5px] text-[var(--text-muted)] leading-relaxed">
              Publish a GitHub Discussion with Cubic Report blocks (<code className="font-mono-tabular">sql</code>,{' '}
              <code className="font-mono-tabular">kpi</code>,{' '}
              <code className="font-mono-tabular">chart</code>,{' '}
              <code className="font-mono-tabular">table</code>) to visualize nightly evals,
              harvester metrics, or live issue trends right in your browser.
            </p>
            {!syncing && !isDemo && nonDemoRepos.length > 0 && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12.5px] font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Create your first report
              </button>
            )}
          </div>
        )}

        {filteredDiscussions.length > 0 && (
          <div className="divide-y divide-[var(--border-subtle)]">
            {filteredDiscussions.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => onOpenReport(d.id)}
                className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span className="shrink-0">
                    {d.isCubicReport ? (
                      <BarChart3 className="w-4 h-4 text-[var(--accent-fg)]" />
                    ) : (
                      <FileText className="w-4 h-4 text-[var(--text-muted)]" />
                    )}
                  </span>

                  <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0">
                    #{d.number}
                  </span>

                  <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                    {d.title}
                  </span>

                  {d.pinned && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0"
                      title="Pinned discussion"
                    >
                      <Pin className="w-2.5 h-2.5" />
                      Pinned
                    </span>
                  )}

                  {d.isCubicReport && (
                    <span className="inline-flex items-center gap-1 text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-fg)] font-medium shrink-0">
                      <Sparkles className="w-2.5 h-2.5" />
                      Live Report
                    </span>
                  )}

                  <span className="hidden sm:inline-flex items-center text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
                    {d.categoryName}
                  </span>

                  {repoFilter === 'all' && (
                    <span className="hidden md:inline-block text-[11.5px] text-[var(--text-faint)] truncate shrink-0">
                      {d.repoFullName}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0 text-[12px] text-[var(--text-muted)]">
                  {d.commentsCount > 0 && (
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <MessageSquare className="w-3 h-3" />
                      {d.commentsCount}
                    </span>
                  )}
                  {d.author && <UserAvatar user={d.author} size={18} />}
                  <span className="tabular-nums text-[11.5px] w-14 text-right">
                    {formatRelativeDate(d.updatedAt)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Create Report Modal */}
      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        ariaLabel="Create new Cubic Report"
        maxWidthClass="w-[min(94vw,680px)]"
      >
        <form
          onSubmit={(e) => void handleCreateReport(e)}
          className="rounded-xl border border-[var(--border-popover)] bg-[var(--bg-elevated)] shadow-[var(--shadow-modal)] overflow-hidden flex flex-col max-h-[85vh]"
        >
          <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[var(--accent-fg)]" />
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                New Cubic Report
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Esc
            </button>
          </div>

          <div className="p-5 space-y-3.5 overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11.5px] font-medium text-[var(--text-muted)] mb-1">
                  Repository
                </label>
                <SelectMenu
                  value={newRepo}
                  onChange={setNewRepo}
                  ariaLabel="Repository"
                  variant="field"
                  options={nonDemoRepos.map((r) => ({ value: r.fullName, label: r.fullName }))}
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-[var(--text-muted)] mb-1">
                  Discussion Category
                </label>
                <SelectMenu
                  value={newCategoryId}
                  onChange={setNewCategoryId}
                  ariaLabel="Discussion category"
                  variant="field"
                  placeholder={newCategories.length ? 'Select category' : 'No categories'}
                  options={newCategories.map((c) => ({ value: c.id, label: c.name }))}
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-[var(--text-muted)] mb-1">
                  Starter Template
                </label>
                <SelectMenu
                  value={newTemplateId}
                  onChange={applyTemplate}
                  ariaLabel="Starter template"
                  variant="field"
                  searchable={false}
                  options={STARTER_TEMPLATES.map((t) => ({
                    value: t.id,
                    label: t.name,
                    description: t.description,
                  }))}
                />
              </div>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[var(--text-muted)] mb-1">
                Report Title
              </label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Nightly Eval Dashboard"
                className="w-full px-3 py-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[var(--text-muted)] mb-1">
                Report Markdown (YAML frontmatter + SQL, KPI, Chart, Table blocks)
              </label>
              <textarea
                rows={12}
                value={newBody}
                onChange={(e) => {
                  setNewBody(e.target.value);
                  setBodyTouched(true);
                }}
                className="w-full px-3 py-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[12px] font-mono-tabular text-[var(--text-primary)] outline-none focus:border-[var(--accent)] resize-y"
              />
            </div>

            {createError && (
              <div className="rounded-md bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)] space-y-2">
                <div>{createError}</div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => void handleCopyFallback()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-default)] text-[11.5px] cursor-pointer"
                  >
                    {copiedFallback ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedFallback ? 'Copied Markdown' : 'Copy Markdown'}
                  </button>
                  {newRepo && (
                    <a
                      href={`https://github.com/${newRepo}/discussions/new`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-default)] text-[11.5px]"
                    >
                      Create on GitHub instead
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
            <span className="text-[11.5px] text-[var(--text-muted)]">
              Saved directly to GitHub Discussions in {newRepo || 'selected repo'}.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3 py-1.5 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || !newRepo || !newCategoryId || !newTitle.trim()}
                className="px-3.5 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-text)] text-[12.5px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                {creating ? 'Publishing…' : 'Publish Report'}
              </button>
            </div>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
};
