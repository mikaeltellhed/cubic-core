import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { IssueListView, type IssueTab } from './components/IssueListView';
import {
  DEFAULT_PR_FILTERS,
  type PrSortBy,
  type PullRequestFilterState,
} from './utils/prFilters';
import type { PullRequestTab } from './components/PullRequestListView';
import { Sidebar, type NavSection } from './components/Sidebar';

const WelcomeScreen = lazy(() =>
  import('./components/WelcomeScreen').then((m) => ({ default: m.WelcomeScreen }))
);

const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const ConnectGitHubModal = lazy(() =>
  import('./components/ConnectGitHubModal').then((m) => ({ default: m.ConnectGitHubModal }))
);
const CreateIssueModal = lazy(() =>
  import('./components/CreateIssueModal').then((m) => ({ default: m.CreateIssueModal }))
);
const InboxView = lazy(() =>
  import('./components/InboxView').then((m) => ({ default: m.InboxView }))
);
const IssueDetailView = lazy(() =>
  import('./components/IssueDetailView').then((m) => ({ default: m.IssueDetailView }))
);
const LabelsView = lazy(() =>
  import('./components/LabelsView').then((m) => ({ default: m.LabelsView }))
);
const MilestonesView = lazy(() =>
  import('./components/MilestonesView').then((m) => ({ default: m.MilestonesView }))
);
const MilestoneDetailView = lazy(() =>
  import('./components/MilestoneDetailView').then((m) => ({ default: m.MilestoneDetailView }))
);
const ProjectsView = lazy(() =>
  import('./components/ProjectsView').then((m) => ({ default: m.ProjectsView }))
);
const ProjectDetailView = lazy(() =>
  import('./components/ProjectDetailView').then((m) => ({ default: m.ProjectDetailView }))
);
const PullRequestDetailView = lazy(() =>
  import('./components/PullRequestDetailView').then((m) => ({ default: m.PullRequestDetailView }))
);
const PullRequestListView = lazy(() =>
  import('./components/PullRequestListView').then((m) => ({ default: m.PullRequestListView }))
);
const ReportsListView = lazy(() =>
  import('./components/ReportsListView').then((m) => ({ default: m.ReportsListView }))
);
const ReportDetailView = lazy(() =>
  import('./components/ReportDetailView').then((m) => ({ default: m.ReportDetailView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const ShortcutsModal = lazy(() =>
  import('./components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
import { db, DEFAULT_SETTINGS, updateSettings } from './db/database';
import {
  consumePostAuthPath,
  getAuthSessionGeneration,
  hydrateOAuthSession,
  initAuthConfig,
  setAuthError,
  signOutAll,
  subscribeOAuthAuthenticated,
} from './services/authSession';
import { syncEngine } from './services/syncEngine';
import type {
  DisplayOptions,
  GitHubAccountOwner,
  GitHubIssue,
  IssueFilterState,
  IssueNativeState,
  SidebarConfig,
} from './types/github';
import { DEFAULT_DISPLAY, DEFAULT_FILTERS } from './types/github';
import { getIssueNativeState, getIssuePriority } from './utils/priority';
import {
  buildAppUrl,
  extractReportStateSearch,
  parseAppUrl,
  type ProjectSlug,
} from './utils/router';

export function App() {
  const initialRoute = useMemo(
    () => parseAppUrl(window.location.pathname, window.location.search),
    []
  );
  const [nav, setNav] = useState<NavSection>(initialRoute.nav);
  const [openIssueId, setOpenIssueId] = useState<string | null>(initialRoute.openIssueId);
  const [openPrId, setOpenPrId] = useState<string | null>(initialRoute.openPrId ?? null);
  const [openReportId, setOpenReportId] = useState<string | null>(initialRoute.openReportId ?? null);
  const [reportStateSearch, setReportStateSearch] = useState<string>(() =>
    initialRoute.openReportId ? extractReportStateSearch(window.location.search) : ''
  );
  const reportStateHistoryModeRef = useRef<'replace' | 'push'>('replace');
  const prevOpenReportIdRef = useRef<string | null>(initialRoute.openReportId ?? null);
  const [activeTab, setActiveTab] = useState<IssueTab>(initialRoute.activeTab);
  const [prTab, setPrTab] = useState<PullRequestTab>(initialRoute.prTab ?? 'open');
  const [pendingProjectSlug, setPendingProjectSlug] = useState<ProjectSlug | null>(
    initialRoute.projectSlug
  );
  const [deepLinkLoading, setDeepLinkLoading] = useState<boolean>(
    Boolean(initialRoute.openIssueId || initialRoute.openPrId || initialRoute.openReportId)
  );
  const [filters, setFilters] = useState<IssueFilterState>(DEFAULT_FILTERS);
  const [prFilters, setPrFilters] = useState<PullRequestFilterState>(DEFAULT_PR_FILTERS);
  const [prSortBy, setPrSortBy] = useState<PrSortBy>('updated');
  const [display, setDisplay] = useState<DisplayOptions>(DEFAULT_DISPLAY);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedIdRef = useRef<string | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  focusedIdRef.current = focusedId;

  const isHandlingPopStateRef = useRef(false);
  const urlInitializedRef = useRef(false);

  const [commandOpen, setCommandOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createDefaultState, setCreateDefaultState] = useState<IssueNativeState>('todo');
  const [createProjectCtx, setCreateProjectCtx] = useState<{
    projectId: string | null;
    statusOptionId?: string | null;
    statusValue?: string | null;
  }>({ projectId: null });
  const [createMilestoneCtx, setCreateMilestoneCtx] = useState<{
    repoFullName?: string;
    milestoneNumber: number | null;
  }>({ milestoneNumber: null });
  const [connectOpen, setConnectOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [syncRuntime, setSyncRuntime] = useState(() => syncEngine.getState());

  const searchInputRef = useRef<HTMLInputElement>(null);
  const chordRef = useRef<{ key: string; at: number } | null>(null);

  // Boot: handle OAuth/Manifest callbacks, hydrate in-memory session token, and start background delta sync
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const manifestCode = params.get('cubic_manifest_cb') ? params.get('code') : null;
    const authStatus = params.get('auth');
    const authErr = params.get('auth_error');

    if (authStatus || authErr) {
      const postAuthPath = authStatus === 'ok' ? consumePostAuthPath() : null;
      const targetUrl = postAuthPath ?? window.location.pathname;
      window.history.replaceState({}, document.title, targetUrl);
      if (postAuthPath) {
        const postUrl = new URL(postAuthPath, window.location.origin);
        const parsed = parseAppUrl(postUrl.pathname, postUrl.search);
        setNav(parsed.nav);
        setActiveTab(parsed.activeTab);
        setPrTab(parsed.prTab ?? 'open');
        setOpenIssueId(parsed.openIssueId);
        setOpenPrId(parsed.openPrId ?? null);
        setOpenReportId(parsed.openReportId ?? null);
        setReportStateSearch(
          parsed.openReportId ? extractReportStateSearch(postUrl.search) : ''
        );
        setPendingProjectSlug(parsed.projectSlug);
        if (parsed.openIssueId || parsed.openPrId || parsed.openReportId) setDeepLinkLoading(true);
        if (parsed.orgParam) {
          void updateSettings({ activeOrg: parsed.orgParam, activeRepo: 'all' });
        } else if (parsed.repoParam && parsed.repoParam !== 'all') {
          void updateSettings({ activeRepo: parsed.repoParam });
        }
      }
      if (authErr) {
        setAuthError(
          authErr === 'access_denied'
            ? 'GitHub sign-in was canceled.'
            : authErr === 'invalid_state'
              ? 'Sign-in session expired. Please try again.'
              : `GitHub sign-in failed (${authErr}).`
        );
      }
    }

    if (manifestCode) {
      window.history.replaceState({}, document.title, window.location.pathname);
      void fetch(`https://api.github.com/app-manifests/${encodeURIComponent(manifestCode)}/conversions`, {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(async (data: { client_id?: string; slug?: string } | null) => {
          if (data?.client_id) {
            await updateSettings({ githubClientId: data.client_id });
            if (data.slug) sessionStorage.setItem('cubic_created_app_slug', data.slug);
            setNav({ type: 'settings', tab: 'github' });
          }
        })
        .catch(() => {});
    }

    // Resume outbox flush and sync whenever OAuth becomes authenticated (including
    // delayed recovery after a transient startup /user or Worker outage).
    const unsubOAuth = subscribeOAuthAuthenticated(() => {
      syncEngine.notifyAuthChanged();
      void syncEngine.flushMutations();
      void syncEngine.syncAllRepos();
    });

    // Hydrate in-memory OAuth access token from Worker HttpOnly cookie (never persisted to IndexedDB)
    void (async () => {
      // Apply initial URL org/repo context into persisted settings
      if (initialRoute.orgParam) {
        await updateSettings({ activeOrg: initialRoute.orgParam, activeRepo: 'all' });
      } else if (initialRoute.repoParam && initialRoute.repoParam !== 'all') {
        await updateSettings({ activeRepo: initialRoute.repoParam });
      }

      const startAuthGen = getAuthSessionGeneration();
      const cfg = await initAuthConfig();
      // If the user explicitly signed out while config discovery was in flight,
      // do not automatically re-hydrate their session on startup.
      if (getAuthSessionGeneration() === startAuthGen && (cfg.oauthEnabled || authStatus === 'ok')) {
        await hydrateOAuthSession();
      }

      // Resolve any initial issue, pull request, or project deep link after auth hydration completes
      const currentRoute = parseAppUrl(window.location.pathname, window.location.search);
      if (currentRoute.openIssueId) {
        try {
          const dlRes = await syncEngine.resolveDeepLinkIssue(currentRoute.openIssueId);
          if (dlRes.canonicalIssueId && dlRes.canonicalIssueId !== currentRoute.openIssueId) {
            setOpenIssueId(dlRes.canonicalIssueId);
          }
        } finally {
          setDeepLinkLoading(false);
        }
      } else if (currentRoute.openPrId) {
        try {
          const dlRes = await syncEngine.resolveDeepLinkPullRequest(currentRoute.openPrId);
          if (dlRes.canonicalPrId && dlRes.canonicalPrId !== currentRoute.openPrId) {
            setOpenPrId(dlRes.canonicalPrId);
          }
        } finally {
          setDeepLinkLoading(false);
        }
      } else if (currentRoute.openReportId) {
        try {
          const dlRes = await syncEngine.resolveDeepLinkDiscussion(currentRoute.openReportId);
          if (dlRes.canonicalId && dlRes.canonicalId !== currentRoute.openReportId) {
            setOpenReportId(dlRes.canonicalId);
          }
        } finally {
          setDeepLinkLoading(false);
        }
      } else {
        setDeepLinkLoading(false);
      }
      if (currentRoute.projectSlug) {
        void syncEngine.syncProjects({ syncItems: true });
      }
    })();

    // Clean up any legacy demo/test repositories left from earlier sessions
    void (async () => {
      const legacyDemoRepos = await db.repos.filter((r) => r.isDemo).toArray();
      for (const r of legacyDemoRepos) {
        await syncEngine.removeRepository(r.fullName);
      }
      await db.savedViews.bulkDelete(['view-urgent-bugs', 'view-perf']).catch(() => {});
    })();
    const unsubSync = syncEngine.subscribe(setSyncRuntime);
    const unsubRemap = syncEngine.onIssueRemapped((oldId, newId) => {
      setOpenIssueId((curr) => (curr === oldId ? newId : curr));
      setFocusedId((curr) => (curr === oldId ? newId : curr));
      setSelectedIds((prev) => prev.map((id) => (id === oldId ? newId : id)));
    });
    const unsubProjectRemap = syncEngine.onProjectRemapped((oldId, newId) => {
      setNav((curr) =>
        curr.type === 'projects' && curr.projectId === oldId
          ? { ...curr, projectId: newId }
          : curr
      );
    });
    const stopBg = syncEngine.startBackgroundSync();
    return () => {
      unsubOAuth();
      unsubSync();
      unsubRemap();
      unsubProjectRemap();
      stopBg();
    };
  }, []);

  // Reactive IndexedDB Live Queries (0ms local reads)
  const settings = useLiveQuery(() => db.settings.get('singleton'), []) ?? DEFAULT_SETTINGS;
  const reposQuery = useLiveQuery(() => db.repos.toArray(), []);
  const repos = reposQuery ?? [];
  const allIssues = useLiveQuery(() => db.issues.toArray(), []) ?? [];
  const allPullRequests = useLiveQuery(() => db.pullRequests.toArray(), []) ?? [];
  const allDiscussions = useLiveQuery(() => db.discussions.toArray(), []) ?? [];
  const allLabels = useLiveQuery(() => db.labels.toArray(), []) ?? [];
  const allMilestones = useLiveQuery(() => db.milestones.toArray(), []) ?? [];
  const allIssueTypes = useLiveQuery(() => db.issueTypes.toArray(), []) ?? [];
  const allIssueFields = useLiveQuery(() => db.issueFields.toArray(), []) ?? [];
  const allProjects = useLiveQuery(() => db.projects.toArray(), []) ?? [];
  const allProjectItems = useLiveQuery(() => db.projectItems.toArray(), []) ?? [];
  const allCollaborators = useLiveQuery(() => db.collaborators.toArray(), []) ?? [];
  const mutations = useLiveQuery(() => db.mutations.orderBy('createdAt').toArray(), []) ?? [];
  const savedViews = useLiveQuery(() => db.savedViews.toArray(), []) ?? [];
  const readStates = useLiveQuery(() => db.readState.toArray(), []) ?? [];

  // Apply light/dark/system theme to root element and react to OS changes
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved =
        settings.theme === 'system' ? (mq.matches ? 'dark' : 'light') : settings.theme;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme]);

  const activeOrg = settings.activeOrg ?? 'all';
  const activeRepo = settings.activeRepo ?? 'all';

  // Publish active repository, organization, and view interest to the smart polling scheduler
  useEffect(() => {
    const effectiveRepo =
      nav.type === 'my_issues' || nav.type === 'saved_view' || nav.type === 'inbox'
        ? 'all'
        : nav.type === 'pull_requests' && nav.repo
          ? nav.repo
          : nav.type === 'reports' && nav.repo
            ? nav.repo
            : nav.type === 'milestones' && nav.repo
            ? nav.repo
            : nav.type === 'labels' && nav.repo
              ? nav.repo
              : activeRepo;
    syncEngine.setActiveRepo(effectiveRepo);
  }, [activeRepo, nav]);

  useEffect(() => {
    syncEngine.setActiveOrg(activeOrg);
  }, [activeOrg]);

  useEffect(() => {
    if (openReportId) {
      syncEngine.setActiveView('report_detail');
      return;
    }
    if (openIssueId || openPrId) {
      syncEngine.setActiveView('issue_detail');
      return;
    }
    if (nav.type === 'inbox') syncEngine.setActiveView('inbox');
    else if (nav.type === 'reports') syncEngine.setActiveView('reports');
    else if (nav.type === 'milestones') {
      syncEngine.setActiveView(nav.milestoneId ? 'milestone_detail' : 'milestones');
    } else if (nav.type === 'labels') syncEngine.setActiveView('labels');
    else if (nav.type === 'projects') {
      syncEngine.setActiveView(nav.projectId ? 'project_detail' : 'projects');
    } else if (nav.type === 'settings') syncEngine.setActiveView('settings');
    else syncEngine.setActiveView('issues');
  }, [nav, openIssueId, openPrId, openReportId]);

  // Resolve `/projects/:owner/:number` deep link once projects are hydrated in IndexedDB
  useEffect(() => {
    if (!pendingProjectSlug) return;
    const match = allProjects.find(
      (p) =>
        p.ownerLogin.toLowerCase() === pendingProjectSlug.owner.toLowerCase() &&
        p.number === pendingProjectSlug.number
    );
    if (match) {
      setNav({ type: 'projects', projectId: match.id, owner: match.ownerLogin });
      setPendingProjectSlug(null);
    }
  }, [pendingProjectSlug, allProjects]);

  // Listen to browser Back / Forward navigation (`popstate`)
  useEffect(() => {
    const onPopState = () => {
      isHandlingPopStateRef.current = true;
      const parsed = parseAppUrl(window.location.pathname, window.location.search);
      setNav(parsed.nav);
      setActiveTab(parsed.activeTab);
      setPrTab(parsed.prTab ?? 'open');
      setOpenIssueId(parsed.openIssueId);
      setOpenPrId(parsed.openPrId ?? null);
      setOpenReportId(parsed.openReportId ?? null);
      setReportStateSearch(
        parsed.openReportId ? extractReportStateSearch(window.location.search) : ''
      );
      setPendingProjectSlug(parsed.projectSlug);
      setSelectedIds([]);
      if (parsed.orgParam) {
        void updateSettings({ activeOrg: parsed.orgParam, activeRepo: 'all' });
      } else if (parsed.repoParam) {
        void updateSettings({ activeRepo: parsed.repoParam });
      }
      if (parsed.openIssueId) {
        void syncEngine.resolveDeepLinkIssue(parsed.openIssueId);
      }
      if (parsed.openPrId) {
        void syncEngine.resolveDeepLinkPullRequest(parsed.openPrId);
      }
      if (parsed.openReportId && parsed.openReportId !== prevOpenReportIdRef.current) {
        void syncEngine.resolveDeepLinkDiscussion(parsed.openReportId);
      }
      if (parsed.projectSlug) {
        void syncEngine.syncProjects({ syncItems: true });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Reset report state search when navigating away from or switching between reports
  // (preserve `?r.*` when canonicalizing a temporary `repo#num` deep-link ID to the same discussion's canonical ID)
  useEffect(() => {
    const prev = prevOpenReportIdRef.current;
    if (prev !== openReportId) {
      const isCanonicalizingSameReport =
        Boolean(prev && openReportId) &&
        allDiscussions.some((d) => d.id === openReportId && `${d.repoFullName}#${d.number}` === prev);
      if (!isHandlingPopStateRef.current && !isCanonicalizingSameReport) {
        setReportStateSearch('');
      }
      prevOpenReportIdRef.current = openReportId;
    }
  }, [openReportId, allDiscussions]);

  const handleReportStateSearchChange = useCallback(
    (nextSearch: string, mode: 'replace' | 'push' = 'replace') => {
      const cleaned = extractReportStateSearch(nextSearch);
      reportStateHistoryModeRef.current = mode;
      setReportStateSearch((prev) => (prev === cleaned ? prev : cleaned));
    },
    []
  );

  // Sync application navigation state -> browser History URL & document title
  useEffect(() => {
    if (reposQuery === undefined || repos.length === 0) return;
    if (pendingProjectSlug) return;

    const nextUrl = buildAppUrl({
      nav,
      activeTab,
      openIssueId,
      openPrId,
      openReportId,
      reportStateSearch,
      prTab,
      activeOrg,
      activeRepo,
      projects: allProjects,
    });
    const currentUrl = window.location.pathname + window.location.search;
    const samePathname = nextUrl.split('?')[0] === window.location.pathname;

    if (isHandlingPopStateRef.current) {
      isHandlingPopStateRef.current = false;
    } else if (nextUrl !== currentUrl) {
      if (
        !urlInitializedRef.current ||
        (samePathname && openReportId && reportStateHistoryModeRef.current === 'replace')
      ) {
        window.history.replaceState(null, '', nextUrl);
      } else {
        window.history.pushState(null, '', nextUrl);
      }
      reportStateHistoryModeRef.current = 'replace';
    }
    urlInitializedRef.current = true;

    // Update browser tab title cleanly for History & bookmarks
    if (openReportId) {
      const openReport = allDiscussions.find((d) => d.id === openReportId);
      if (openReport) {
        const repoShort = openReport.repoFullName.split('/')[1] ?? openReport.repoFullName;
        document.title = `${openReport.title} · ${repoShort} — Cubic`;
        return;
      }
    }
    if (openPrId) {
      const openPr = allPullRequests.find((p) => p.id === openPrId);
      if (openPr) {
        const repoShort = openPr.repoFullName.split('/')[1] ?? openPr.repoFullName;
        document.title = `#${openPr.number} ${openPr.title} · ${repoShort} — Cubic`;
        return;
      }
    }
    if (openIssueId) {
      const openIssue = allIssues.find((i) => i.id === openIssueId);
      if (openIssue) {
        const repoShort = openIssue.repoFullName.split('/')[1] ?? openIssue.repoFullName;
        document.title = `#${openIssue.number} ${openIssue.title} · ${repoShort} — Cubic`;
        return;
      }
    }
    if (nav.type === 'pull_requests') {
      document.title = 'Pull requests — Cubic';
    } else if (nav.type === 'reports') {
      document.title = 'Reports — Cubic';
    } else if (nav.type === 'projects' && nav.projectId) {
      const proj = allProjects.find((p) => p.id === nav.projectId);
      document.title = proj ? `${proj.title} — Cubic` : 'Projects — Cubic';
    } else if (nav.type === 'projects') {
      document.title = 'Projects — Cubic';
    } else if (nav.type === 'inbox') {
      document.title = 'Inbox — Cubic';
    } else if (nav.type === 'my_issues') {
      document.title = 'My issues — Cubic';
    } else if (nav.type === 'milestones' && nav.milestoneId) {
      const ms = allMilestones.find((m) => m.id === nav.milestoneId);
      document.title = ms ? `${ms.title} — Cubic` : 'Milestones — Cubic';
    } else if (nav.type === 'milestones') {
      document.title = 'Milestones — Cubic';
    } else if (nav.type === 'labels') {
      document.title = 'Labels — Cubic';
    } else if (nav.type === 'settings') {
      document.title = 'Settings — Cubic';
    } else {
      document.title = 'Cubic — Local-First GitHub Issue Tracker';
    }
  }, [
    reposQuery,
    repos.length,
    pendingProjectSlug,
    nav,
    activeTab,
    prTab,
    openIssueId,
    openPrId,
    openReportId,
    reportStateSearch,
    activeOrg,
    activeRepo,
    allProjects,
    allIssues,
    allPullRequests,
    allDiscussions,
    allMilestones,
  ]);

  // Build deduplicated list of available Organizations & Personal account for the workspace switcher
  const availableOrgs = useMemo<GitHubAccountOwner[]>(() => {
    const map = new Map<string, GitHubAccountOwner>();
    for (const o of settings.knownOrgs ?? []) {
      map.set(o.login.toLowerCase(), o);
    }
    for (const p of allProjects) {
      if (!p.ownerLogin) continue;
      const key = p.ownerLogin.toLowerCase();
      const prev = map.get(key);
      map.set(key, {
        ...prev,
        login: p.ownerLogin,
        type: p.ownerType,
        avatarUrl: p.ownerAvatarUrl || prev?.avatarUrl,
        nodeId: p.ownerId || prev?.nodeId,
      });
    }
    for (const r of repos) {
      const key = r.owner.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          login: r.owner,
          type:
            settings.viewer?.login && key === settings.viewer.login.toLowerCase()
              ? 'User'
              : 'Organization',
        });
      }
    }
    if (settings.viewer?.login) {
      const key = settings.viewer.login.toLowerCase();
      const prev = map.get(key);
      map.set(key, {
        ...prev,
        login: settings.viewer.login,
        type: 'User',
        avatarUrl: settings.viewer.avatar_url || prev?.avatarUrl,
      });
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.type !== b.type) return a.type === 'Organization' ? -1 : 1;
      return a.login.localeCompare(b.login);
    });
  }, [settings.knownOrgs, settings.viewer, repos, allProjects]);

  // Scope workspace collections to the selected Organization (or all workspaces)
  const scopedRepos = useMemo(
    () =>
      activeOrg === 'all'
        ? repos
        : repos.filter((r) => r.owner.toLowerCase() === activeOrg.toLowerCase()),
    [repos, activeOrg]
  );

  const scopedIssues = useMemo(
    () =>
      activeOrg === 'all'
        ? allIssues
        : allIssues.filter(
            (i) => (i.repoFullName.split('/')[0] ?? '').toLowerCase() === activeOrg.toLowerCase()
          ),
    [allIssues, activeOrg]
  );

  const scopedPullRequests = useMemo(
    () =>
      activeOrg === 'all'
        ? allPullRequests
        : allPullRequests.filter(
            (p) => (p.repoFullName.split('/')[0] ?? '').toLowerCase() === activeOrg.toLowerCase()
          ),
    [allPullRequests, activeOrg]
  );

  const repoScopedPullRequests = useMemo(() => {
    const repoFilter = nav.type === 'pull_requests' ? nav.repo ?? 'all' : 'all';
    const base =
      repoFilter === 'all'
        ? scopedPullRequests
        : scopedPullRequests.filter((p) => p.repoFullName === repoFilter);
    return [...base].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [scopedPullRequests, nav]);

  const orderedPrIds = useMemo(
    () => repoScopedPullRequests.map((p) => p.id),
    [repoScopedPullRequests]
  );

  const scopedLabels = useMemo(
    () =>
      activeOrg === 'all'
        ? allLabels
        : allLabels.filter(
            (l) => (l.repoFullName.split('/')[0] ?? '').toLowerCase() === activeOrg.toLowerCase()
          ),
    [allLabels, activeOrg]
  );

  const scopedMilestones = useMemo(
    () =>
      activeOrg === 'all'
        ? allMilestones
        : allMilestones.filter(
            (m) => (m.repoFullName.split('/')[0] ?? '').toLowerCase() === activeOrg.toLowerCase()
          ),
    [allMilestones, activeOrg]
  );

  const scopedProjects = useMemo(
    () =>
      activeOrg === 'all'
        ? allProjects
        : allProjects.filter((p) => p.ownerLogin.toLowerCase() === activeOrg.toLowerCase()),
    [allProjects, activeOrg]
  );

  const scopedIssueTypes = useMemo(
    () =>
      activeOrg === 'all'
        ? allIssueTypes
        : allIssueTypes.filter((t) => t.ownerLogin.toLowerCase() === activeOrg.toLowerCase()),
    [allIssueTypes, activeOrg]
  );

  const scopedIssueFields = useMemo(
    () =>
      activeOrg === 'all'
        ? allIssueFields
        : allIssueFields.filter((f) => f.ownerLogin.toLowerCase() === activeOrg.toLowerCase()),
    [allIssueFields, activeOrg]
  );

  const uniqueCollaborators = useMemo(() => {
    const map = new Map<string, (typeof allCollaborators)[number]['user']>();
    for (const c of allCollaborators) {
      if (
        activeOrg !== 'all' &&
        (c.repoFullName.split('/')[0] ?? '').toLowerCase() !== activeOrg.toLowerCase()
      ) {
        continue;
      }
      if (activeRepo === 'all' || c.repoFullName === activeRepo) {
        map.set(c.user.login, c.user);
      }
    }
    return Array.from(map.values());
  }, [allCollaborators, activeOrg, activeRepo]);

  // Compute unread Inbox count
  const readMap = useMemo(() => new Map(readStates.map((r) => [r.issueKey, r])), [readStates]);
  const inboxUnreadCount = useMemo(() => {
    return scopedIssues.filter((i) => {
      const rec = readMap.get(i.id);
      if (rec?.dismissed && i.updated_at <= rec.lastReadAt) return false;
      if (!rec) return true;
      return i.updated_at > rec.lastReadAt;
    }).length;
  }, [scopedIssues, readMap]);

  // Filter & Sort Issues locally in < 2ms
  const filteredIssues = useMemo<GitHubIssue[]>(() => {
    let list = scopedIssues;

    if (nav.type === 'all_issues' && activeRepo !== 'all') {
      list = list.filter((i) => i.repoFullName === activeRepo);
    }

    if (nav.type === 'my_issues' && settings.viewer) {
      const login = settings.viewer.login;
      list = list.filter(
        (i) => i.assignees.some((a) => a.login === login) || i.user.login === login
      );
    }

    // Apply tab presets on all_issues (100% native GitHub Issue Statuses)
    if (nav.type === 'all_issues') {
      if (activeTab === 'active') {
        list = list.filter((i) => {
          const s = getIssueNativeState(i);
          return s === 'todo' || s === 'in_progress' || s === 'in_review';
        });
      } else if (activeTab === 'backlog') {
        list = list.filter((i) => getIssueNativeState(i) === 'backlog');
      } else if (activeTab === 'closed') {
        list = list.filter((i) => i.state === 'closed');
      }
    }

    if (!display.showClosed && activeTab !== 'closed' && activeTab !== 'all') {
      list = list.filter((i) => i.state === 'open');
    }

    // Apply FilterBar filters
    const q = filters.search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.body.toLowerCase().includes(q) ||
          `#${i.number}`.includes(q) ||
          (i.issueStatus?.name.toLowerCase().includes(q) ?? false) ||
          (i.issueType?.name.toLowerCase().includes(q) ?? false) ||
          i.labels.some((l) => l.toLowerCase().includes(q)) ||
          i.assignees.some((a) => a.login.toLowerCase().includes(q))
      );
    }

    if (filters.statuses.length > 0) {
      list = list.filter((i) => filters.statuses.includes(getIssueNativeState(i)));
    }

    if (filters.types.length > 0) {
      list = list.filter((i) =>
        filters.types.some((t) =>
          t === '__none__'
            ? !i.issueType
            : i.issueType?.name.toLowerCase() === t.toLowerCase()
        )
      );
    }

    if (filters.states.length > 0) {
      list = list.filter((i) =>
        filters.states.some((st) => {
          if (st === 'open') return i.state === 'open';
          if (st === 'closed') return i.state === 'closed';
          if (st === 'completed') return i.state === 'closed' && i.state_reason !== 'not_planned';
          if (st === 'not_planned') return i.state === 'closed' && i.state_reason === 'not_planned';
          return false;
        })
      );
    }

    if (filters.priorities.length > 0) {
      list = list.filter((i) => filters.priorities.includes(getIssuePriority(i)));
    }

    if (filters.labels.length > 0) {
      list = list.filter((i) => filters.labels.some((l) => i.labels.includes(l)));
    }

    if (filters.assignees.length > 0) {
      list = list.filter((i) =>
        filters.assignees.some((a) =>
          a === '__unassigned__' ? i.assignees.length === 0 : i.assignees.some((u) => u.login === a)
        )
      );
    }

    if (filters.milestones.length > 0) {
      list = list.filter((i) =>
        filters.milestones.some((m) => (m === '__none__' ? i.milestoneNumber === null : i.milestoneNumber === m))
      );
    }

    if (filters.locked) {
      list = list.filter((i) => i.locked);
    }

    if (filters.hasComments) {
      list = list.filter((i) => i.commentsCount > 0);
    }

    // Sort
    const dir = display.orderDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (display.orderBy) {
        case 'created':
          return a.created_at.localeCompare(b.created_at) * dir;
        case 'priority': {
          const pa = getIssuePriority(a) || 99;
          const pb = getIssuePriority(b) || 99;
          return (pa - pb) * (display.orderDir === 'desc' ? 1 : -1);
        }
        case 'comments':
          return (a.commentsCount - b.commentsCount) * dir;
        case 'number':
          return (a.number - b.number) * dir;
        case 'updated':
        default:
          return a.updated_at.localeCompare(b.updated_at) * dir;
      }
    });
  }, [scopedIssues, nav, activeRepo, activeTab, settings.viewer, display.showClosed, display.orderBy, display.orderDir, filters]);

  const orderedIssueIds = useMemo(() => filteredIssues.map((i) => i.id), [filteredIssues]);

  // Handlers
  const handleOpenIssue = useCallback((issueId: string) => {
    setOpenPrId(null);
    setOpenReportId(null);
    setOpenIssueId(issueId);
  }, []);

  const handleOpenPullRequest = useCallback((prId: string) => {
    setOpenIssueId(null);
    setOpenReportId(null);
    setOpenPrId(prId);
    setSelectedIds([]);
  }, []);

  const handleOpenReport = useCallback((reportId: string) => {
    setOpenIssueId(null);
    setOpenPrId(null);
    setOpenReportId(reportId);
    setSelectedIds([]);
  }, []);

  const handleNavigate = useCallback((next: NavSection) => {
    setOpenIssueId(null);
    setOpenPrId(null);
    setOpenReportId(null);
    setSelectedIds([]);
    setNav(next);
    if (next.type === 'all_issues') {
      if (next.tab) setActiveTab(next.tab);
      setFilters(DEFAULT_FILTERS);
    } else if (next.type === 'pull_requests') {
      if (next.tab) setPrTab(next.tab);
      if (!next.repo || next.repo === 'all') {
        void updateSettings({ activeRepo: 'all' });
      }
    } else if (next.type === 'reports') {
      if (!next.repo || next.repo === 'all') {
        void updateSettings({ activeRepo: 'all' });
      }
    } else if (next.type === 'saved_view') {
      const sv = savedViews.find((v) => v.id === next.viewId);
      if (sv) {
        setFilters(sv.filters);
        setDisplay(sv.display);
      }
    } else if (next.type === 'my_issues') {
      setFilters(DEFAULT_FILTERS);
    } else if (next.type === 'projects' && !next.projectId) {
      void syncEngine.syncProjects({ syncItems: true });
    } else if (next.type === 'milestones' && (!next.repo || next.repo === 'all')) {
      void updateSettings({ activeRepo: 'all' });
    } else if (next.type === 'labels' && (!next.repo || next.repo === 'all')) {
      void updateSettings({ activeRepo: 'all' });
    }
  }, [savedViews]);

  const handleOpenProject = useCallback((projectId: string) => {
    setOpenIssueId(null);
    setOpenPrId(null);
    setOpenReportId(null);
    setSelectedIds([]);
    setNav({ type: 'projects', projectId });
  }, []);

  const handleSelectOrg = useCallback((org: string | 'all') => {
    setOpenIssueId(null);
    setOpenPrId(null);
    setOpenReportId(null);
    setSelectedIds([]);
    setPrFilters(DEFAULT_PR_FILTERS);
    void updateSettings({ activeOrg: org, activeRepo: 'all' });
    setNav((curr) => {
      if (curr.type === 'pull_requests') {
        return { type: 'pull_requests', repo: 'all', tab: curr.tab ?? 'open' };
      }
      if (curr.type === 'reports') {
        return { type: 'reports', repo: 'all' };
      }
      if (curr.type === 'milestones') {
        return { type: 'milestones', repo: 'all' };
      }
      if (curr.type === 'labels') {
        return { type: 'labels', repo: 'all' };
      }
      if (curr.type === 'projects') {
        return { type: 'projects' };
      }
      if (curr.type === 'all_issues') {
        return { type: 'all_issues', repo: 'all', tab: curr.tab ?? 'active' };
      }
      return curr;
    });
  }, []);

  const handleToggleTheme = useCallback(() => {
    const next = settings.theme === 'dark' ? 'light' : 'dark';
    void updateSettings({ theme: next });
  }, [settings.theme]);

  const handleSetTheme = useCallback((theme: 'dark' | 'light' | 'system') => {
    void updateSettings({ theme });
  }, []);

  const handleUpdateSidebarConfig = useCallback((sidebarConfig: SidebarConfig) => {
    void updateSettings({ sidebarConfig });
  }, []);

  const handleToggleOffline = useCallback(() => {
    const next = !settings.offlineMode;
    void updateSettings({ offlineMode: next }).then(() => {
      syncEngine.notifyOfflineModeChanged(next);
    });
  }, [settings.offlineMode]);

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds([]);
  }, []);

  const handleHoverId = useCallback((id: string) => {
    hoveredIdRef.current = id;
    if (focusedIdRef.current !== null) {
      setFocusedId(null);
    }
  }, []);

  const handleSelectRepo = useCallback((repo: string) => {
    void updateSettings({ activeRepo: repo });
  }, []);

  const handleOpenCommandPalette = useCallback(() => setCommandOpen(true), []);
  const handleOpenConnectRepo = useCallback(() => setConnectOpen(true), []);
  const handleOpenSyncSettings = useCallback(
    () => handleNavigate({ type: 'settings', tab: 'sync' }),
    [handleNavigate]
  );
  const handleOpenNewIssue = useCallback((state?: IssueNativeState) => {
    setCreateDefaultState(state ?? 'todo');
    setCreateProjectCtx({ projectId: null });
    setCreateOpen(true);
  }, []);
  const handleSyncAllNow = useCallback(() => {
    void syncEngine.syncAllRepos({ includeProjects: true });
  }, []);
  const handleLogOut = useCallback(() => {
    void signOutAll();
  }, []);

  const activeProjectId = nav.type === 'projects' ? nav.projectId : undefined;
  const activeProjectItems = useMemo(
    () =>
      activeProjectId ? allProjectItems.filter((pi) => pi.projectId === activeProjectId) : [],
    [allProjectItems, activeProjectId]
  );

  const handleSaveView = useCallback(
    async (name: string) => {
      const id = `view-${Date.now()}`;
      await db.savedViews.put({
        id,
        name,
        icon: 'zap',
        repoFullName: activeRepo,
        filters,
        display,
        createdAt: new Date().toISOString(),
      });
    },
    [activeRepo, filters, display]
  );

  // Global Keyboard Shortcuts Engine
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      // ⌘K / Ctrl+K always opens command palette
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
        return;
      }

      if (isEditable) return;
      if (commandOpen || createOpen || connectOpen || shortcutsOpen) return;
      // Suppress global shortcuts & Escape navigation whenever an interactive report overlay/dialog is open
      if (document.querySelector('dialog[open], [data-cubic-overlay="true"]')) return;

      const key = e.key.toLowerCase();

      // Two-key navigation chords (G then I/M/A/P/L)
      if (chordRef.current && Date.now() - chordRef.current.at < 900 && chordRef.current.key === 'g') {
        chordRef.current = null;
        if (key === 'i') {
          e.preventDefault();
          handleNavigate({ type: 'inbox' });
          return;
        }
        if (key === 'm') {
          e.preventDefault();
          handleNavigate({ type: 'my_issues' });
          return;
        }
        if (key === 'a') {
          e.preventDefault();
          handleNavigate({ type: 'all_issues', repo: 'all', tab: 'all' });
          return;
        }
        if (key === 'r') {
          e.preventDefault();
          handleNavigate({ type: 'pull_requests', repo: 'all', tab: 'open' });
          return;
        }
        if (key === 'd') {
          e.preventDefault();
          handleNavigate({ type: 'reports', repo: 'all' });
          return;
        }
        if (key === 'p') {
          e.preventDefault();
          handleNavigate({ type: 'projects' });
          return;
        }
        if (key === 'o') {
          e.preventDefault();
          handleNavigate({ type: 'milestones' });
          return;
        }
        if (key === 'l') {
          e.preventDefault();
          handleNavigate({ type: 'labels' });
          return;
        }
        if (key === 's') {
          e.preventDefault();
          handleNavigate({ type: 'settings', tab: 'general' });
          return;
        }
      }

      if (key === 'g' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        chordRef.current = { key: 'g', at: Date.now() };
        return;
      }

      if (key === 'c' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setCreateDefaultState('todo');
        setCreateProjectCtx({
          projectId: nav.type === 'projects' && nav.projectId ? nav.projectId : null,
        });
        setCreateOpen(true);
        return;
      }

      if (key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (key === 'v' && !openIssueId && !openPrId && !openReportId) {
        e.preventDefault();
        setDisplay((prev) => ({ ...prev, layout: prev.layout === 'list' ? 'board' : 'list' }));
        return;
      }

      if (key === 'f' && !openIssueId && !openPrId && !openReportId && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setFilterMenuOpen(true);
        return;
      }

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (openReportId) {
          setOpenReportId(null);
        } else if (openPrId) {
          setOpenPrId(null);
        } else if (openIssueId) {
          setOpenIssueId(null);
        } else if (selectedIds.length > 0) {
          setSelectedIds([]);
        }
        return;
      }

      // List J/K navigation & X selection & Enter open
      if (!openIssueId && !openPrId && !openReportId && nav.type !== 'pull_requests' && nav.type !== 'reports' && orderedIssueIds.length > 0) {
        const curFocus = focusedIdRef.current ?? hoveredIdRef.current;
        if (key === 'j' || e.key === 'ArrowDown') {
          e.preventDefault();
          const idx = curFocus ? orderedIssueIds.indexOf(curFocus) : -1;
          const nextIdx = Math.min(orderedIssueIds.length - 1, idx + 1);
          const nextId = orderedIssueIds[nextIdx];
          setFocusedId(nextId);
          syncEngine.scheduleIssuePrefetch(nextId, 220);
        } else if (key === 'k' || e.key === 'ArrowUp') {
          e.preventDefault();
          const idx = curFocus ? orderedIssueIds.indexOf(curFocus) : orderedIssueIds.length;
          const prevIdx = Math.max(0, idx - 1);
          const prevId = orderedIssueIds[prevIdx];
          setFocusedId(prevId);
          syncEngine.scheduleIssuePrefetch(prevId, 220);
        } else if (key === 'x' && curFocus) {
          e.preventDefault();
          setSelectedIds((prev) =>
            prev.includes(curFocus) ? prev.filter((id) => id !== curFocus) : [...prev, curFocus]
          );
        } else if (e.key === 'Enter' && curFocus) {
          e.preventDefault();
          syncEngine.cancelPrefetch();
          setOpenIssueId(curFocus);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandOpen, createOpen, connectOpen, shortcutsOpen, openIssueId, openPrId, openReportId, orderedIssueIds, selectedIds.length, handleNavigate, nav]);

  const pendingMutationsCount = mutations.filter((m) => m.status !== 'error').length;
  const failedMutationsCount = mutations.filter((m) => m.status === 'error').length;

  const listTitle =
    nav.type === 'my_issues'
      ? 'My issues'
      : nav.type === 'saved_view'
        ? savedViews.find((v) => v.id === nav.viewId)?.name ?? 'Custom view'
        : activeRepo === 'all'
          ? 'All issues'
          : activeRepo.split('/')[1] ?? activeRepo;

  // Wait for initial IndexedDB hydration (or cold deep-link fetch) to avoid onboarding flash
  if (reposQuery === undefined || (repos.length === 0 && deepLinkLoading)) {
    return (
      <div className="h-screen w-screen bg-[var(--bg-shell)] flex items-center justify-center text-[13px] text-[var(--text-muted)]">
        {deepLinkLoading ? (openReportId ? 'Loading report…' : openPrId ? 'Loading pull request…' : 'Loading issue…') : null}
      </div>
    );
  }

  // Upfront Sign-In & Repository Onboarding when no repos are connected yet
  if (repos.length === 0) {
    return (
      <Suspense fallback={null}>
        <WelcomeScreen settings={settings} onSetTheme={handleSetTheme} />
      </Suspense>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[var(--bg-shell)] text-[var(--text-primary)]">
      {/* Left Navigation Sidebar */}
      <Sidebar
        nav={nav}
        onNavigate={handleNavigate}
        orgs={availableOrgs}
        activeOrg={activeOrg}
        onSelectOrg={handleSelectOrg}
        repos={scopedRepos}
        allRepos={repos}
        activeRepo={activeRepo}
        onSelectRepo={handleSelectRepo}
        savedViews={savedViews}
        settings={settings}
        inboxUnreadCount={inboxUnreadCount}
        pendingMutationsCount={pendingMutationsCount}
        failedMutationsCount={failedMutationsCount}
        onOpenCommandPalette={handleOpenCommandPalette}
        onOpenNewIssue={handleOpenNewIssue}
        onOpenConnectRepo={handleOpenConnectRepo}
        onSetTheme={handleSetTheme}
        onUpdateSidebarConfig={handleUpdateSidebarConfig}
        onLogOut={handleLogOut}
      />

      {/* Framed Main Workspace Canvas */}
      <div className="flex-1 min-w-0 h-full p-2 pl-0 flex">
        <div className="flex-1 min-w-0 h-full rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden flex flex-col">
          <Suspense fallback={null}>
            {openReportId ? (
              <ReportDetailView
                key={openReportId}
                reportId={openReportId}
                reportStateSearch={reportStateSearch}
                onReportStateSearchChange={handleReportStateSearchChange}
                onBack={() => setOpenReportId(null)}
                onOpenIssue={handleOpenIssue}
                onCanonicalizeReportId={setOpenReportId}
                onOpenGitHubSettings={() => handleNavigate({ type: 'settings', tab: 'github' })}
              />
            ) : openPrId ? (
              <PullRequestDetailView
                prId={openPrId}
                orderedPrIds={orderedPrIds}
                allIssues={allIssues}
                labels={allLabels}
                milestones={allMilestones}
                onBack={() => setOpenPrId(null)}
                onOpenPullRequest={handleOpenPullRequest}
                onOpenIssue={handleOpenIssue}
                syncRuntime={syncRuntime}
                livePollingEnabled={settings.livePollingEnabled !== false}
                onOpenSyncSettings={handleOpenSyncSettings}
              />
            ) : openIssueId ? (
              <IssueDetailView
                issueId={openIssueId}
                orderedIssueIds={orderedIssueIds}
                onBack={() => setOpenIssueId(null)}
                onOpenIssue={handleOpenIssue}
                onOpenPullRequest={handleOpenPullRequest}
                labels={allLabels}
                milestones={allMilestones}
                issueTypes={allIssueTypes}
                issueFields={allIssueFields}
                projects={allProjects}
                projectItems={allProjectItems}
                onOpenProject={handleOpenProject}
                collaborators={uniqueCollaborators}
                syncRuntime={syncRuntime}
                livePollingEnabled={settings.livePollingEnabled !== false}
                onOpenSyncSettings={handleOpenSyncSettings}
              />
            ) : nav.type === 'pull_requests' ? (
              (() => {
                const prRepo = nav.repo ?? 'all';
                const prTitle =
                  prRepo === 'all'
                    ? 'Pull requests'
                    : `${prRepo.split('/')[1] ?? prRepo} · Pull requests`;
                return (
                  <PullRequestListView
                    title={prTitle}
                    repoFilter={prRepo}
                    activeTab={prTab}
                    onSelectTab={(tab) => {
                      setPrTab(tab);
                      setNav({ type: 'pull_requests', repo: prRepo, tab });
                    }}
                    pullRequests={repoScopedPullRequests}
                    allIssues={allIssues}
                    labels={scopedLabels}
                    milestones={scopedMilestones}
                    collaborators={uniqueCollaborators}
                    viewer={settings.viewer}
                    filters={prFilters}
                    onChangeFilters={setPrFilters}
                    sortBy={prSortBy}
                    onChangeSortBy={setPrSortBy}
                    showRepoPrefix={prRepo === 'all' && scopedRepos.length > 1}
                    onOpenPullRequest={handleOpenPullRequest}
                    onOpenIssue={handleOpenIssue}
                    onSyncNow={() => void syncEngine.syncAllPullRequests(prRepo, true)}
                    isSyncing={syncRuntime.isSyncing || syncRuntime.isFlushing}
                    syncRuntime={syncRuntime}
                    livePollingEnabled={settings.livePollingEnabled !== false}
                    onOpenSyncSettings={handleOpenSyncSettings}
                    searchInputRef={searchInputRef}
                    filterMenuOpen={filterMenuOpen}
                    onFilterMenuOpenChange={setFilterMenuOpen}
                  />
                );
              })()
            ) : nav.type === 'reports' ? (
              (() => {
                const reportRepo = nav.repo ?? 'all';
                const reportTitle =
                  reportRepo === 'all'
                    ? 'Reports'
                    : `${reportRepo.split('/')[1] ?? reportRepo} · Reports`;
                const scopedDiscussions =
                  activeOrg === 'all'
                    ? allDiscussions
                    : allDiscussions.filter(
                        (d) => d.repoFullName.split('/')[0]?.toLowerCase() === activeOrg.toLowerCase()
                      );
                return (
                  <ReportsListView
                    title={reportTitle}
                    repoFilter={reportRepo}
                    discussions={scopedDiscussions}
                    repos={scopedRepos}
                    onOpenReport={handleOpenReport}
                    syncRuntime={syncRuntime}
                    livePollingEnabled={settings.livePollingEnabled !== false}
                    onOpenSyncSettings={handleOpenSyncSettings}
                    offlineMode={settings.offlineMode}
                  />
                );
              })()
            ) : nav.type === 'inbox' ? (
              <InboxView
                issues={scopedIssues}
                readStates={readStates}
                labels={scopedLabels}
                milestones={scopedMilestones}
                issueTypes={scopedIssueTypes}
                issueFields={scopedIssueFields}
                projects={scopedProjects}
                projectItems={allProjectItems}
                onOpenProject={handleOpenProject}
                onOpenPullRequest={handleOpenPullRequest}
                collaborators={uniqueCollaborators}
                syncRuntime={syncRuntime}
                livePollingEnabled={settings.livePollingEnabled !== false}
                onOpenSyncSettings={handleOpenSyncSettings}
              />
            ) : nav.type === 'projects' ? (
              (() => {
                const activeProject = nav.projectId
                  ? allProjects.find((p) => p.id === nav.projectId)
                  : undefined;
                if (activeProject) {
                  return (
                    <ProjectDetailView
                      project={activeProject}
                      projectItems={activeProjectItems}
                      allIssues={allIssues}
                      labels={allLabels}
                      milestones={allMilestones}
                      issueFields={allIssueFields}
                      display={display}
                      onChangeDisplay={setDisplay}
                      onBack={() => handleNavigate({ type: 'projects', owner: nav.owner })}
                      onOpenIssue={handleOpenIssue}
                      onOpenPullRequest={handleOpenPullRequest}
                      syncRuntime={syncRuntime}
                      livePollingEnabled={settings.livePollingEnabled !== false}
                      onOpenSyncSettings={handleOpenSyncSettings}
                      onCreateIssueInProject={({
                        projectId,
                        statusOptionId,
                        statusValue,
                        nativeState,
                      }) => {
                        setCreateDefaultState(nativeState ?? 'todo');
                        setCreateProjectCtx({ projectId, statusOptionId, statusValue });
                        setCreateOpen(true);
                      }}
                    />
                  );
                }
                const effectiveOwnerFilter =
                  nav.owner ?? (activeOrg !== 'all' ? activeOrg : null);
                return (
                  <ProjectsView
                    projects={allProjects}
                    projectItems={allProjectItems}
                    issues={allIssues}
                    repos={repos}
                    orgs={availableOrgs}
                    settings={settings}
                    syncRuntime={syncRuntime}
                    ownerFilter={effectiveOwnerFilter}
                    onOpenProject={(projectId) =>
                      setNav({ type: 'projects', projectId, owner: nav.owner })
                    }
                  />
                );
              })()
            ) : nav.type === 'labels' ? (
              (() => {
                const labelRepo = nav.repo ?? 'all';
                return (
                  <LabelsView
                    labels={scopedLabels}
                    issues={scopedIssues}
                    repos={scopedRepos}
                    activeRepo={labelRepo}
                    onFilterByLabel={(labelName) => {
                      void updateSettings({ activeRepo: labelRepo });
                      setNav({ type: 'all_issues', repo: labelRepo, tab: 'all' });
                      setActiveTab('all');
                      setFilters({ ...DEFAULT_FILTERS, labels: [labelName] });
                    }}
                  />
                );
              })()
            ) : nav.type === 'milestones' ? (
              (() => {
                const milestoneRepo = nav.repo ?? 'all';
                const activeMilestone = nav.milestoneId
                  ? allMilestones.find((m) => m.id === nav.milestoneId)
                  : undefined;
                if (activeMilestone) {
                  return (
                    <MilestoneDetailView
                      milestone={activeMilestone}
                      allIssues={allIssues}
                      labels={allLabels}
                      milestones={allMilestones}
                      issueFields={allIssueFields}
                      projects={allProjects}
                      projectItems={allProjectItems}
                      display={display}
                      onChangeDisplay={setDisplay}
                      onBack={() => handleNavigate({ type: 'milestones', repo: milestoneRepo })}
                      onOpenIssue={handleOpenIssue}
                      onOpenProject={handleOpenProject}
                      onOpenPullRequest={handleOpenPullRequest}
                      syncRuntime={syncRuntime}
                      livePollingEnabled={settings.livePollingEnabled !== false}
                      onOpenSyncSettings={handleOpenSyncSettings}
                      onCreateIssueInMilestone={({ repoFullName, milestoneNumber, nativeState }) => {
                        setCreateDefaultState(nativeState ?? 'todo');
                        setCreateProjectCtx({ projectId: null });
                        setCreateMilestoneCtx({ repoFullName, milestoneNumber });
                        setCreateOpen(true);
                      }}
                    />
                  );
                }
                return (
                  <MilestonesView
                    milestones={scopedMilestones}
                    issues={scopedIssues}
                    repos={scopedRepos}
                    activeRepo={milestoneRepo}
                    onOpenMilestone={(milestoneId) =>
                      setNav({ type: 'milestones', repo: milestoneRepo, milestoneId })
                    }
                  />
                );
              })()
            ) : nav.type === 'settings' ? (
              <SettingsView
                key={nav.tab ?? 'general'}
                initialTab={nav.tab ?? 'general'}
                settings={settings}
                repos={repos}
                mutations={mutations}
                syncRuntime={syncRuntime}
                cachedCounts={{
                  issues: allIssues.length,
                  labels: allLabels.length,
                  milestones: allMilestones.length,
                  projects: allProjects.length,
                }}
                isSyncing={syncRuntime.isSyncing || syncRuntime.isFlushing}
                onSetTheme={handleSetTheme}
                onToggleOffline={handleToggleOffline}
                onSyncAll={(full) => void syncEngine.syncAllRepos({ full, includeProjects: true })}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                onBack={() => handleNavigate({ type: 'all_issues', repo: activeRepo, tab: 'all' })}
              />
            ) : (
              <IssueListView
                title={listTitle}
                showTabs={nav.type === 'all_issues'}
                activeTab={activeTab}
                onSelectTab={setActiveTab}
                issues={filteredIssues}
                allIssues={allIssues}
                repos={scopedRepos}
                showRepoPrefix={activeRepo === 'all' && scopedRepos.length > 1}
                labels={scopedLabels}
                milestones={scopedMilestones}
                issueTypes={scopedIssueTypes}
                issueFields={scopedIssueFields}
                projects={scopedProjects}
                projectItems={allProjectItems}
                onOpenProject={handleOpenProject}
                onOpenPullRequest={handleOpenPullRequest}
                collaborators={uniqueCollaborators}
                filters={filters}
                onChangeFilters={setFilters}
                display={display}
                onChangeDisplay={setDisplay}
                selectedIds={selectedIds}
                onToggleSelect={handleToggleSelect}
                onClearSelection={handleClearSelection}
                focusedId={focusedId}
                onHoverId={handleHoverId}
                onOpenIssue={handleOpenIssue}
                onCreateIssue={handleOpenNewIssue}
                onSyncNow={handleSyncAllNow}
                isSyncing={syncRuntime.isSyncing || syncRuntime.isFlushing}
                syncRuntime={syncRuntime}
                livePollingEnabled={settings.livePollingEnabled !== false}
                onOpenSyncSettings={handleOpenSyncSettings}
                searchInputRef={searchInputRef}
                onSaveView={handleSaveView}
                filterMenuOpen={filterMenuOpen}
                onFilterMenuOpenChange={setFilterMenuOpen}
              />
            )}
          </Suspense>
        </div>
      </div>

      {/* Modals (lazy-loaded on demand) */}
      <Suspense fallback={null}>
        {commandOpen && (
          <CommandPalette
            open={commandOpen}
            onClose={() => setCommandOpen(false)}
            issues={allIssues}
            pullRequests={allPullRequests}
            projects={allProjects}
            discussions={allDiscussions}
            settings={settings}
            onOpenIssue={handleOpenIssue}
            onOpenPullRequest={handleOpenPullRequest}
            onOpenProject={handleOpenProject}
            onOpenReport={handleOpenReport}
            onNewIssue={() => {
              setCreateDefaultState('todo');
              setCreateProjectCtx({ projectId: null });
              setCreateOpen(true);
            }}
            onNavigate={(target) => {
              if (target === 'all_issues') {
                handleNavigate({ type: 'all_issues', repo: 'all', tab: 'all' });
              } else if (target === 'pull_requests') {
                handleNavigate({ type: 'pull_requests', repo: 'all', tab: 'open' });
              } else if (target === 'reports') {
                handleNavigate({ type: 'reports', repo: 'all' });
              } else if (target === 'settings_sync') {
                handleNavigate({ type: 'settings', tab: 'sync' });
              } else if (target === 'settings') {
                handleNavigate({ type: 'settings', tab: 'general' });
              } else {
                handleNavigate({ type: target });
              }
            }}
            onOpenConnectRepo={() => setConnectOpen(true)}
            onSyncNow={() => void syncEngine.syncAllRepos({ includeProjects: true })}
            onToggleTheme={handleToggleTheme}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
        )}

        {createOpen && (
          <CreateIssueModal
            open={createOpen}
            onClose={() => {
              setCreateOpen(false);
              setCreateProjectCtx({ projectId: null });
              setCreateMilestoneCtx({ milestoneNumber: null });
            }}
            repos={scopedRepos.length > 0 ? scopedRepos : repos}
            defaultRepo={
              createMilestoneCtx.repoFullName ??
              (activeRepo !== 'all'
                ? activeRepo
                : scopedRepos[0]?.fullName ?? repos[0]?.fullName ?? '')
            }
            defaultState={createDefaultState}
            defaultMilestoneNumber={createMilestoneCtx.milestoneNumber}
            defaultProjectId={createProjectCtx.projectId}
            defaultProjectStatusOptionId={createProjectCtx.statusOptionId}
            defaultProjectStatusValue={createProjectCtx.statusValue}
            labels={allLabels}
            milestones={allMilestones}
            issueTypes={allIssueTypes}
            issueFields={allIssueFields}
            projects={scopedProjects}
            collaborators={uniqueCollaborators}
            onCreated={(id) => setOpenIssueId(id)}
          />
        )}

        {connectOpen && (
          <ConnectGitHubModal
            open={connectOpen}
            onClose={() => setConnectOpen(false)}
            settings={settings}
            repos={repos}
          />
        )}

        {shortcutsOpen && (
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        )}
      </Suspense>
    </div>
  );
}

export default App;
