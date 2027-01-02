import type { IssueTab } from '../components/IssueListView';
import type { PullRequestTab } from '../components/PullRequestListView';
import type { NavSection } from '../components/Sidebar';
import type { SettingsTab } from '../components/SettingsView';
import type { GitHubProject } from '../types/github';

export interface ProjectSlug {
  owner: string;
  number: number;
}

export interface ParsedRoute {
  nav: NavSection;
  activeTab: IssueTab;
  prTab?: PullRequestTab;
  openIssueId: string | null;
  openPrId?: string | null;
  openReportId?: string | null;
  projectSlug: ProjectSlug | null;
  orgParam: string | null;
  repoParam: string | 'all' | null;
}

const VALID_ISSUE_TABS = new Set<IssueTab>(['all', 'active', 'backlog', 'closed']);
const VALID_PR_TABS = new Set<PullRequestTab>(['open', 'draft', 'merged', 'closed', 'all']);
const VALID_SETTINGS_TABS = new Set<SettingsTab>(['general', 'github', 'sync']);
const SAFE_SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

function normalizeIssueTab(raw?: string): IssueTab {
  if (!raw) return 'active';
  if (VALID_ISSUE_TABS.has(raw as IssueTab)) return raw as IssueTab;
  if (raw === 'open' || raw === 'triage') return 'active';
  return 'active';
}

function normalizePrTab(raw?: string): PullRequestTab {
  if (!raw) return 'open';
  if (VALID_PR_TABS.has(raw as PullRequestTab)) return raw as PullRequestTab;
  return 'open';
}

const RESERVED_TOP_SEGMENTS = new Set([
  'inbox',
  'my-issues',
  'issues',
  'pulls',
  'reports',
  'projects',
  'milestones',
  'labels',
  'views',
  'settings',
  'api',
]);

function decodeSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseAppUrl(pathname: string, search = ''): ParsedRoute {
  const params = new URLSearchParams(search);
  const rawOrg = params.get('org')?.trim() ?? '';
  const orgParam = rawOrg && SAFE_SEGMENT_RE.test(rawOrg) ? rawOrg : null;

  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map(decodeSafe);

  const fallback: ParsedRoute = {
    nav: { type: 'all_issues', repo: 'all', tab: 'active' },
    activeTab: 'active',
    openIssueId: null,
    projectSlug: null,
    orgParam,
    repoParam: 'all',
  };

  if (segments.length === 0) {
    return fallback;
  }

  const [first, second, third, fourth] = segments;

  if (first === 'inbox') {
    return {
      nav: { type: 'inbox' },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: null,
    };
  }

  if (first === 'my-issues') {
    return {
      nav: { type: 'my_issues' },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: null,
    };
  }

  if (first === 'issues') {
    const tab = normalizeIssueTab(second);
    return {
      nav: { type: 'all_issues', repo: 'all', tab },
      activeTab: tab,
      openIssueId: null,
      openPrId: null,
      projectSlug: null,
      orgParam,
      repoParam: 'all',
    };
  }

  if (first === 'pulls') {
    const prTab = normalizePrTab(second);
    return {
      nav: { type: 'pull_requests', repo: 'all', tab: prTab },
      activeTab: 'active',
      prTab,
      openIssueId: null,
      openPrId: null,
      openReportId: null,
      projectSlug: null,
      orgParam,
      repoParam: 'all',
    };
  }

  if (first === 'reports') {
    return {
      nav: { type: 'reports', repo: 'all' },
      activeTab: 'active',
      openIssueId: null,
      openPrId: null,
      openReportId: null,
      projectSlug: null,
      orgParam,
      repoParam: 'all',
    };
  }

  if (first === 'projects') {
    if (second === 'id' && third) {
      return {
        nav: { type: 'projects', projectId: third },
        activeTab: 'all',
        openIssueId: null,
        projectSlug: null,
        orgParam,
        repoParam: null,
      };
    }
    if (second && third && /^\d+$/.test(third) && Number(third) > 0) {
      return {
        nav: { type: 'projects', owner: second },
        activeTab: 'all',
        openIssueId: null,
        projectSlug: { owner: second, number: Number(third) },
        orgParam,
        repoParam: null,
      };
    }
    return {
      nav: { type: 'projects' },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: null,
    };
  }

  if (first === 'milestones') {
    return {
      nav: { type: 'milestones', repo: 'all' },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: 'all',
    };
  }

  if (first === 'labels') {
    return {
      nav: { type: 'labels', repo: 'all' },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: 'all',
    };
  }

  if (first === 'views' && second) {
    return {
      nav: { type: 'saved_view', viewId: second },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: null,
    };
  }

  if (first === 'settings') {
    const tab: SettingsTab =
      second && VALID_SETTINGS_TABS.has(second as SettingsTab)
        ? (second as SettingsTab)
        : 'general';
    return {
      nav: { type: 'settings', tab },
      activeTab: 'all',
      openIssueId: null,
      projectSlug: null,
      orgParam,
      repoParam: null,
    };
  }

  // Repository-scoped routes: /:owner/:repo/...
  if (
    !RESERVED_TOP_SEGMENTS.has(first) &&
    second &&
    SAFE_SEGMENT_RE.test(first) &&
    SAFE_SEGMENT_RE.test(second)
  ) {
    const repoFullName = `${first}/${second}`;

    if (third === 'issues') {
      // Direct issue deep link: /:owner/:repo/issues/:number
      if (fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
        return {
          nav: { type: 'all_issues', repo: repoFullName, tab: 'all' },
          activeTab: 'all',
          openIssueId: `${repoFullName}#${Number(fourth)}`,
          projectSlug: null,
          orgParam: null,
          repoParam: repoFullName,
        };
      }
      const tab = normalizeIssueTab(fourth);
      return {
        nav: { type: 'all_issues', repo: repoFullName, tab },
        activeTab: tab,
        openIssueId: null,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    if (third === 'pull' && fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
      return {
        nav: { type: 'pull_requests', repo: repoFullName, tab: 'open' },
        activeTab: 'active',
        prTab: 'open',
        openIssueId: null,
        openPrId: `${repoFullName}!${Number(fourth)}`,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    if (third === 'pulls') {
      const prTab = normalizePrTab(fourth);
      return {
        nav: { type: 'pull_requests', repo: repoFullName, tab: prTab },
        activeTab: 'active',
        prTab,
        openIssueId: null,
        openPrId: null,
        openReportId: null,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    if (third === 'reports') {
      if (fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
        return {
          nav: { type: 'reports', repo: repoFullName },
          activeTab: 'active',
          openIssueId: null,
          openPrId: null,
          openReportId: `${repoFullName}~${Number(fourth)}`,
          projectSlug: null,
          orgParam: null,
          repoParam: repoFullName,
        };
      }
      return {
        nav: { type: 'reports', repo: repoFullName },
        activeTab: 'active',
        openIssueId: null,
        openPrId: null,
        openReportId: null,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    if (third === 'milestones') {
      if (fourth && /^\d+$/.test(fourth) && Number(fourth) > 0) {
        return {
          nav: {
            type: 'milestones',
            repo: repoFullName,
            milestoneId: `${repoFullName}::m::${Number(fourth)}`,
          },
          activeTab: 'all',
          openIssueId: null,
          projectSlug: null,
          orgParam: null,
          repoParam: repoFullName,
        };
      }
      return {
        nav: { type: 'milestones', repo: repoFullName },
        activeTab: 'all',
        openIssueId: null,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    if (third === 'labels') {
      return {
        nav: { type: 'labels', repo: repoFullName },
        activeTab: 'all',
        openIssueId: null,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    if (third === 'projects') {
      return {
        nav: { type: 'projects', owner: first, repo: repoFullName },
        activeTab: 'all',
        openIssueId: null,
        projectSlug: null,
        orgParam: null,
        repoParam: repoFullName,
      };
    }

    return {
      nav: { type: 'all_issues', repo: repoFullName, tab: 'active' },
      activeTab: 'active',
      openIssueId: null,
      projectSlug: null,
      orgParam: null,
      repoParam: repoFullName,
    };
  }

  return fallback;
}

/** Extract only namespaced `?r.*` interactive report state query parameters */
export function extractReportStateSearch(search: string): string {
  if (!search) return '';
  const raw = new URLSearchParams(search);
  const filtered = new URLSearchParams();
  let count = 0;
  for (const [k, v] of raw.entries()) {
    if (k.startsWith('r.') && k.length > 2) {
      filtered.append(k, v);
      count += 1;
    }
  }
  return count > 0 ? `?${filtered.toString()}` : '';
}

function appendOrgQuery(path: string, activeOrg: string | 'all'): string {
  if (!activeOrg || activeOrg === 'all') return path;
  return `${path}?org=${encodeURIComponent(activeOrg)}`;
}

export function buildAppUrl(params: {
  nav: NavSection;
  activeTab: IssueTab;
  prTab?: PullRequestTab;
  openIssueId: string | null;
  openPrId?: string | null;
  openReportId?: string | null;
  reportStateSearch?: string;
  activeOrg: string | 'all';
  activeRepo: string | 'all';
  projects?: GitHubProject[];
}): string {
  const {
    nav,
    activeTab,
    prTab = 'open',
    openIssueId,
    openPrId = null,
    openReportId = null,
    reportStateSearch = '',
    activeOrg,
    activeRepo,
    projects = [],
  } = params;

  // Report detail deep link takes precedence when a report is open
  if (openReportId) {
    const tildeIdx = openReportId.lastIndexOf('~');
    if (tildeIdx > 0) {
      const repoFullName = openReportId.slice(0, tildeIdx);
      const num = Number(openReportId.slice(tildeIdx + 1));
      if (repoFullName.includes('/') && Number.isFinite(num) && num > 0) {
        const cleanSearch = extractReportStateSearch(reportStateSearch);
        return `/${repoFullName}/reports/${num}${cleanSearch}`;
      }
    }
  }

  // Pull Request detail deep link takes precedence when a PR is open
  if (openPrId) {
    const bangIdx = openPrId.lastIndexOf('!');
    if (bangIdx > 0) {
      const repoFullName = openPrId.slice(0, bangIdx);
      const num = Number(openPrId.slice(bangIdx + 1));
      if (repoFullName.includes('/') && Number.isFinite(num) && num > 0) {
        return `/${repoFullName}/pull/${num}`;
      }
    }
  }

  // Issue Detail deep link takes precedence when an issue with a canonical #number is open
  if (openIssueId) {
    const hashIdx = openIssueId.lastIndexOf('#');
    if (hashIdx > 0) {
      const repoFullName = openIssueId.slice(0, hashIdx);
      const num = Number(openIssueId.slice(hashIdx + 1));
      if (repoFullName.includes('/') && Number.isFinite(num) && num > 0) {
        return `/${repoFullName}/issues/${num}`;
      }
    }
  }

  switch (nav.type) {
    case 'inbox':
      return appendOrgQuery('/inbox', activeOrg);

    case 'my_issues':
      return appendOrgQuery('/my-issues', activeOrg);

    case 'projects': {
      if (nav.projectId) {
        const proj = projects.find((p) => p.id === nav.projectId);
        if (proj && proj.ownerLogin && proj.number > 0) {
          return `/projects/${encodeURIComponent(proj.ownerLogin)}/${proj.number}`;
        }
        return `/projects/id/${encodeURIComponent(nav.projectId)}`;
      }
      if (nav.repo && nav.repo.includes('/')) {
        return `/${nav.repo}/projects`;
      }
      return appendOrgQuery('/projects', activeOrg);
    }

    case 'milestones': {
      if (nav.milestoneId) {
        const parts = nav.milestoneId.split('::m::');
        if (parts.length === 2 && parts[0].includes('/') && /^\d+$/.test(parts[1]) && Number(parts[1]) > 0) {
          return `/${parts[0]}/milestones/${Number(parts[1])}`;
        }
      }
      if (nav.repo && nav.repo !== 'all' && nav.repo.includes('/')) {
        return `/${nav.repo}/milestones`;
      }
      return appendOrgQuery('/milestones', activeOrg);
    }

    case 'labels':
      if (nav.repo && nav.repo !== 'all' && nav.repo.includes('/')) {
        return `/${nav.repo}/labels`;
      }
      return appendOrgQuery('/labels', activeOrg);

    case 'saved_view':
      return `/views/${encodeURIComponent(nav.viewId)}`;

    case 'settings':
      return nav.tab && nav.tab !== 'general' ? `/settings/${nav.tab}` : '/settings';

    case 'pull_requests': {
      const repo = nav.repo && nav.repo !== 'all' ? nav.repo : activeRepo;
      const tab = nav.tab ?? prTab;
      if (repo && repo !== 'all' && repo.includes('/')) {
        return tab === 'open' ? `/${repo}/pulls` : `/${repo}/pulls/${tab}`;
      }
      const base = tab === 'open' ? '/pulls' : `/pulls/${tab}`;
      return appendOrgQuery(base, activeOrg);
    }

    case 'reports': {
      const repo = nav.repo && nav.repo !== 'all' ? nav.repo : activeRepo;
      if (repo && repo !== 'all' && repo.includes('/')) {
        return `/${repo}/reports`;
      }
      return appendOrgQuery('/reports', activeOrg);
    }

    case 'all_issues': {
      const repo = nav.repo && nav.repo !== 'all' ? nav.repo : activeRepo;
      if (repo && repo !== 'all' && repo.includes('/')) {
        return activeTab === 'active' ? `/${repo}/issues` : `/${repo}/issues/${activeTab}`;
      }
      if (activeTab === 'active' && (!activeOrg || activeOrg === 'all')) {
        return '/';
      }
      const base = activeTab === 'active' ? '/issues' : `/issues/${activeTab}`;
      return appendOrgQuery(base, activeOrg);
    }
  }
}

export function buildIssueShareUrl(issue: { repoFullName: string; number: number }): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://cubicissues.dev';
  if (issue.number > 0) {
    return `${origin}/${issue.repoFullName}/issues/${issue.number}`;
  }
  return `${origin}/${issue.repoFullName}/issues`;
}

export function buildPullRequestShareUrl(pr: { repoFullName: string; number: number }): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://cubicissues.dev';
  if (pr.number > 0) {
    return `${origin}/${pr.repoFullName}/pull/${pr.number}`;
  }
  return `${origin}/${pr.repoFullName}/pulls`;
}

export function buildProjectShareUrl(project: {
  id: string;
  ownerLogin: string;
  number: number;
}): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://cubicissues.dev';
  if (project.ownerLogin && project.number > 0) {
    return `${origin}/projects/${encodeURIComponent(project.ownerLogin)}/${project.number}`;
  }
  return `${origin}/projects/id/${encodeURIComponent(project.id)}`;
}

export function buildMilestoneShareUrl(milestone: {
  repoFullName: string;
  number: number;
}): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://cubicissues.dev';
  if (milestone.repoFullName && milestone.number > 0) {
    return `${origin}/${milestone.repoFullName}/milestones/${milestone.number}`;
  }
  return `${origin}/${milestone.repoFullName}/milestones`;
}

export function buildReportShareUrl(
  repoFullName: string,
  number: number,
  reportStateSearch?: string
): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://cubicissues.dev';
  if (repoFullName && number > 0) {
    const cleanSearch = reportStateSearch ? extractReportStateSearch(reportStateSearch) : '';
    return `${origin}/${repoFullName}/reports/${number}${cleanSearch}`;
  }
  return `${origin}/${repoFullName}/reports`;
}
