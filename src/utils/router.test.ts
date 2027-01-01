import { describe, expect, it } from 'vitest';
import type { GitHubProject } from '../types/github';
import { buildAppUrl, parseAppUrl } from './router';

describe('URL router — parseAppUrl & buildAppUrl', () => {
  const sampleProjects: GitHubProject[] = [
    {
      id: 'PVT_123',
      number: 4,
      ownerLogin: 'aftermatter',
      ownerType: 'Organization',
      ownerId: 'O_1',
      title: 'Tool Verification Readiness',
      shortDescription: '',
      readme: '',
      closed: false,
      url: 'https://github.com/orgs/aftermatter/projects/4',
      fields: [],
      totalItemsCount: 10,
      updatedAt: '2026-01-01T00:00:00Z',
      syncStatus: 'synced',
    },
  ];

  it('parses and builds direct GitHub-style issue deep links', () => {
    const parsed = parseAppUrl('/mikaeltellhed/cubic-issues/issues/42');
    expect(parsed.openIssueId).toBe('mikaeltellhed/cubic-issues#42');
    expect(parsed.repoParam).toBe('mikaeltellhed/cubic-issues');
    expect(parsed.nav).toEqual({
      type: 'all_issues',
      repo: 'mikaeltellhed/cubic-issues',
      tab: 'all',
    });

    const url = buildAppUrl({
      nav: parsed.nav,
      activeTab: parsed.activeTab,
      openIssueId: parsed.openIssueId,
      activeOrg: 'all',
      activeRepo: 'mikaeltellhed/cubic-issues',
    });
    expect(url).toBe('/mikaeltellhed/cubic-issues/issues/42');
  });

  it('parses and builds repo-scoped issues, milestones, labels, and projects', () => {
    expect(parseAppUrl('/acme/app/issues/backlog')).toMatchObject({
      nav: { type: 'all_issues', repo: 'acme/app', tab: 'backlog' },
      activeTab: 'backlog',
      openIssueId: null,
    });
    expect(parseAppUrl('/acme/app/issues/closed')).toMatchObject({
      nav: { type: 'all_issues', repo: 'acme/app', tab: 'closed' },
      activeTab: 'closed',
      openIssueId: null,
    });
    // Legacy tab URLs degrade gracefully to native active tab
    expect(parseAppUrl('/acme/app/issues/triage')).toMatchObject({
      nav: { type: 'all_issues', repo: 'acme/app', tab: 'active' },
      activeTab: 'active',
      openIssueId: null,
    });

    expect(parseAppUrl('/acme/app/milestones')).toMatchObject({
      nav: { type: 'milestones', repo: 'acme/app' },
      repoParam: 'acme/app',
    });

    expect(parseAppUrl('/acme/app/milestones/3')).toMatchObject({
      nav: { type: 'milestones', repo: 'acme/app', milestoneId: 'acme/app::m::3' },
      repoParam: 'acme/app',
    });

    expect(
      buildAppUrl({
        nav: { type: 'milestones', repo: 'acme/app', milestoneId: 'acme/app::m::3' },
        activeTab: 'all',
        openIssueId: null,
        activeOrg: 'all',
        activeRepo: 'acme/app',
      })
    ).toBe('/acme/app/milestones/3');

    expect(parseAppUrl('/acme/app/projects')).toMatchObject({
      nav: { type: 'projects', owner: 'acme', repo: 'acme/app' },
    });

    expect(
      buildAppUrl({
        nav: { type: 'milestones', repo: 'acme/app' },
        activeTab: 'all',
        openIssueId: null,
        activeOrg: 'all',
        activeRepo: 'acme/app',
      })
    ).toBe('/acme/app/milestones');
  });

  it('parses and builds human-readable Project v2 deep links (/projects/:owner/:number)', () => {
    const parsed = parseAppUrl('/projects/aftermatter/4');
    expect(parsed.projectSlug).toEqual({ owner: 'aftermatter', number: 4 });
    expect(parsed.nav).toEqual({ type: 'projects', owner: 'aftermatter' });

    const built = buildAppUrl({
      nav: { type: 'projects', projectId: 'PVT_123' },
      activeTab: 'all',
      openIssueId: null,
      activeOrg: 'all',
      activeRepo: 'all',
      projects: sampleProjects,
    });
    expect(built).toBe('/projects/aftermatter/4');
  });

  it('handles workspace-level routes and ?org= query parameter cleanly', () => {
    expect(parseAppUrl('/inbox', '?org=aftermatter')).toMatchObject({
      nav: { type: 'inbox' },
      orgParam: 'aftermatter',
    });
    expect(parseAppUrl('/settings/sync')).toMatchObject({
      nav: { type: 'settings', tab: 'sync' },
    });
    // Rejects unsafe org query characters
    expect(parseAppUrl('/projects', '?org=../evil')).toMatchObject({
      orgParam: null,
    });

    expect(
      buildAppUrl({
        nav: { type: 'projects' },
        activeTab: 'all',
        openIssueId: null,
        activeOrg: 'aftermatter',
        activeRepo: 'all',
      })
    ).toBe('/projects?org=aftermatter');

    expect(
      buildAppUrl({
        nav: { type: 'all_issues', repo: 'all', tab: 'active' },
        activeTab: 'active',
        openIssueId: null,
        activeOrg: 'all',
        activeRepo: 'all',
      })
    ).toBe('/');
  });

  it('parses and builds workspace, repo-scoped, and detail Pull Request routes', () => {
    expect(parseAppUrl('/pulls')).toMatchObject({
      nav: { type: 'pull_requests', repo: 'all', tab: 'open' },
      prTab: 'open',
      openPrId: null,
    });

    expect(parseAppUrl('/pulls/merged')).toMatchObject({
      nav: { type: 'pull_requests', repo: 'all', tab: 'merged' },
      prTab: 'merged',
      openPrId: null,
    });

    expect(parseAppUrl('/acme/app/pulls')).toMatchObject({
      nav: { type: 'pull_requests', repo: 'acme/app', tab: 'open' },
      prTab: 'open',
      repoParam: 'acme/app',
    });

    expect(parseAppUrl('/acme/app/pulls/draft')).toMatchObject({
      nav: { type: 'pull_requests', repo: 'acme/app', tab: 'draft' },
      prTab: 'draft',
      repoParam: 'acme/app',
    });

    const prDetail = parseAppUrl('/acme/app/pull/53');
    expect(prDetail).toMatchObject({
      nav: { type: 'pull_requests', repo: 'acme/app', tab: 'open' },
      openPrId: 'acme/app!53',
      repoParam: 'acme/app',
    });

    expect(
      buildAppUrl({
        nav: prDetail.nav,
        activeTab: 'all',
        openIssueId: null,
        openPrId: 'acme/app!53',
        activeOrg: 'all',
        activeRepo: 'acme/app',
      })
    ).toBe('/acme/app/pull/53');

    expect(
      buildAppUrl({
        nav: { type: 'pull_requests', repo: 'acme/app', tab: 'merged' },
        activeTab: 'all',
        openIssueId: null,
        openPrId: null,
        prTab: 'merged',
        activeOrg: 'all',
        activeRepo: 'acme/app',
      })
    ).toBe('/acme/app/pulls/merged');

    expect(
      buildAppUrl({
        nav: { type: 'pull_requests', repo: 'all', tab: 'open' },
        activeTab: 'all',
        openIssueId: null,
        openPrId: null,
        prTab: 'open',
        activeOrg: 'aftermatter',
        activeRepo: 'all',
      })
    ).toBe('/pulls?org=aftermatter');
  });

  it('parses and builds workspace and repo-scoped Reports routes and deep links', () => {
    expect(parseAppUrl('/reports')).toMatchObject({
      nav: { type: 'reports', repo: 'all' },
      openReportId: null,
    });

    expect(parseAppUrl('/madetrail/madetrail-core/reports')).toMatchObject({
      nav: { type: 'reports', repo: 'madetrail/madetrail-core' },
      openReportId: null,
      repoParam: 'madetrail/madetrail-core',
    });

    const detail = parseAppUrl('/madetrail/madetrail-core/reports/12');
    expect(detail).toMatchObject({
      nav: { type: 'reports', repo: 'madetrail/madetrail-core' },
      openReportId: 'madetrail/madetrail-core~12',
      repoParam: 'madetrail/madetrail-core',
    });

    expect(
      buildAppUrl({
        nav: detail.nav,
        activeTab: 'active',
        openIssueId: null,
        openReportId: detail.openReportId,
        reportStateSearch: '?r.model=A&r.case=007&org=ignored',
        activeOrg: 'all',
        activeRepo: 'madetrail/madetrail-core',
      })
    ).toBe('/madetrail/madetrail-core/reports/12?r.model=A&r.case=007');

    expect(
      buildAppUrl({
        nav: { type: 'reports', repo: 'all' },
        activeTab: 'active',
        openIssueId: null,
        openReportId: null,
        activeOrg: 'madetrail',
        activeRepo: 'all',
      })
    ).toBe('/reports?org=madetrail');
  });
});
