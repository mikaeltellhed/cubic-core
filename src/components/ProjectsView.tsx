import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Calendar,
  CheckCircle2,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import { useAuthSession } from '../services/authSession';
import { DEFAULT_GITHUB_APP_SLUG } from '../services/githubDeviceAuth';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  AppSettings,
  GitHubAccountOwner,
  GitHubIssue,
  GitHubProject,
  GitHubProjectItem,
  RepoRecord,
} from '../types/github';
import { formatDueDate } from '../utils/time';
import { ConfirmModal } from './ConfirmModal';
import { getProjectAccentColor, ProgressRing, ProjectCubeIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

interface ProjectsViewProps {
  projects: GitHubProject[];
  projectItems: GitHubProjectItem[];
  issues: GitHubIssue[];
  repos: RepoRecord[];
  orgs?: GitHubAccountOwner[];
  settings: AppSettings;
  syncRuntime: SyncRuntimeState;
  ownerFilter?: string | null;
  onOpenProject: (projectId: string) => void;
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  projectItems,
  issues,
  repos,
  orgs = [],
  settings,
  syncRuntime,
  ownerFilter = null,
  onOpenProject,
}) => {
  const auth = useAuthSession();
  const [stateFilter, setStateFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [localOwnerFilter, setLocalOwnerFilter] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [readme, setReadme] = useState('');
  const [pendingCloseProject, setPendingCloseProject] = useState<GitHubProject | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (showCreate) {
      setTimeout(() => titleInputRef.current?.focus(), 20);
    }
  }, [showCreate]);

  // Refresh GitHub Projects v2 cleanly on mount (covers direct `/projects` reloads too)
  useEffect(() => {
    void syncEngine.syncProjects({ syncItems: true });
  }, []);

  const availableOwners = useMemo(() => {
    const map = new Map<
      string,
      {
        login: string;
        type: 'Organization' | 'User';
        id: string;
        installationId?: number;
        projectsPermission?: 'read' | 'write' | 'none';
      }
    >();
    for (const o of orgs) {
      map.set(o.login.toLowerCase(), {
        login: o.login,
        type: o.type,
        id: o.nodeId ?? '',
        installationId: o.installationId,
        projectsPermission: o.projectsPermission,
      });
    }
    if (settings.viewer?.login && !map.has(settings.viewer.login.toLowerCase())) {
      map.set(settings.viewer.login.toLowerCase(), {
        login: settings.viewer.login,
        type: 'User',
        id: '',
      });
    }
    for (const p of projects) {
      if (p.ownerLogin) {
        const key = p.ownerLogin.toLowerCase();
        const prev = map.get(key);
        map.set(key, {
          ...prev,
          login: p.ownerLogin,
          type: p.ownerType,
          id: p.ownerId || prev?.id || '',
        });
      }
    }
    for (const r of repos) {
      if (r.owner && !map.has(r.owner.toLowerCase())) {
        map.set(r.owner.toLowerCase(), {
          login: r.owner,
          type: r.owner.toLowerCase() === settings.viewer?.login.toLowerCase() ? 'User' : 'Organization',
          id: '',
        });
      }
    }
    return Array.from(map.values());
  }, [orgs, projects, repos, settings.viewer?.login]);

  const [selectedOwner, setSelectedOwner] = useState<string>(
    () => ownerFilter ?? availableOwners[0]?.login ?? settings.viewer?.login ?? ''
  );

  useEffect(() => {
    if (ownerFilter) {
      setSelectedOwner(ownerFilter);
      setLocalOwnerFilter('all');
    }
  }, [ownerFilter]);

  const effectiveOwnerFilter = ownerFilter ?? (localOwnerFilter !== 'all' ? localOwnerFilter : null);

  const issueById = useMemo(() => new Map(issues.map((i) => [i.id, i])), [issues]);

  const itemsByProject = useMemo(() => {
    const map = new Map<string, GitHubProjectItem[]>();
    for (const item of projectItems) {
      const list = map.get(item.projectId) ?? [];
      list.push(item);
      map.set(item.projectId, list);
    }
    return map;
  }, [projectItems]);

  const filteredProjects = useMemo(() => {
    return projects
      .filter((p) => {
        if (
          effectiveOwnerFilter &&
          p.ownerLogin.toLowerCase() !== effectiveOwnerFilter.toLowerCase()
        ) {
          return false;
        }
        if (stateFilter === 'open') return !p.closed;
        if (stateFilter === 'closed') return p.closed;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [projects, stateFilter, effectiveOwnerFilter]);

  const uniqueOwnersCount = useMemo(
    () => new Set(projects.map((p) => p.ownerLogin.toLowerCase())).size,
    [projects]
  );

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!title.trim()) return;
    const ownerMeta = availableOwners.find(
      (o) => o.login.toLowerCase() === (selectedOwner || availableOwners[0]?.login || '').toLowerCase()
    );
    const created = await syncEngine.createProjectLocal({
      title: title.trim(),
      shortDescription: shortDescription.trim(),
      readme: readme.trim(),
      ownerLogin: ownerMeta?.login ?? settings.viewer?.login ?? 'workspace',
      ownerType: ownerMeta?.type ?? 'User',
      ownerId: ownerMeta?.id ?? '',
    });
    setTitle('');
    setShortDescription('');
    setReadme('');
    setShowCreate(false);
    onOpenProject(created.id);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--bg-canvas)] min-w-0">
      {/* Row 1: Page Title + Refresh + "+ New project" (matches Screenshot 4) */}
      <header className="h-[44px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)] tracking-[-0.015em] truncate">
            {ownerFilter ? `${ownerFilter} · Projects` : 'Projects'}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
            {filteredProjects.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void syncEngine.syncProjects({ syncItems: true })}
            title="Refresh GitHub Projects v2"
            aria-label="Refresh GitHub Projects"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${syncRuntime.projectsSyncing ? 'animate-spin text-[var(--accent-fg)]' : ''}`}
            />
          </button>

          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="h-[28px] px-2.5 rounded-[7px] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New project</span>
          </button>
        </div>
      </header>

      {/* Row 2: Capsule Filter Tabs + Owner Filter Pill */}
      <div className="h-[44px] px-5 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          {(
            [
              ['all', 'All projects'],
              ['open', 'Open'],
              ['closed', 'Closed'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStateFilter(key)}
              className={`h-[29px] px-3 rounded-full text-[12.5px] font-medium transition-colors cursor-pointer ${
                stateFilter === key
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {!ownerFilter && availableOwners.length > 1 && (
          <SelectMenu
            ariaLabel="Filter by organization or owner"
            variant="pill"
            align="right"
            menuWidth={210}
            searchable={false}
            value={localOwnerFilter}
            onChange={setLocalOwnerFilter}
            options={[
              { value: 'all', label: 'All owners' },
              ...availableOwners.map((o) => ({
                value: o.login,
                label: `@${o.login}`,
              })),
            ]}
          />
        )}
      </div>

      {/* Main Scrollable Area */}
      <div className="flex-1 overflow-y-auto">
        {/* Graceful Permission Banner (non-blocking — never breaks Issues or Milestones) */}
        {(syncRuntime.projectsAccessError === 'insufficient_scopes' ||
          syncRuntime.projectsAccessError === 'unauthenticated') && (
          <div className="mx-5 mb-4 p-4 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-surface)] flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <ShieldAlert className="w-4 h-4 text-[var(--warning-fg)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  Grant Projects access on GitHub to sync GitHub Projects v2
                </div>
                <p className="text-[12px] text-[var(--text-muted)]">
                  {syncRuntime.projectsAccessError === 'unauthenticated'
                    ? 'Sign in with GitHub (or use a token with read:project / project scope) to load and edit your GitHub Projects.'
                    : 'Your GitHub App installation or token needs Organization/User Projects read & write permission to sync Projects v2.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={`https://github.com/apps/${DEFAULT_GITHUB_APP_SLUG}/installations/new`}
                target="_blank"
                rel="noopener noreferrer"
                className="h-[29px] px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
              >
                <span>Update GitHub permissions</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={() => void syncEngine.syncProjects({ syncItems: true })}
                className="h-[29px] px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {/* New Project Modal Dialog (aligned with CreateIssueModal) */}
        <ModalDialog
          open={showCreate}
          onClose={() => setShowCreate(false)}
          ariaLabel="Create new project"
          maxWidthClass="w-[min(92vw,660px)]"
        >
          <form
            onSubmit={(e) => void handleCreate(e)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && title.trim()) {
                e.preventDefault();
                void handleCreate();
              }
            }}
            className="flex flex-col"
          >
            {/* Top Row: Owner / Org pill + Close X */}
            <div className="flex items-center justify-between px-5 pt-4 pb-1">
              <div className="flex items-center gap-1.5 text-[12px]">
                {availableOwners.length > 1 ? (
                  <SelectMenu
                    ariaLabel="Project owner"
                    searchPlaceholder="Select organization or user…"
                    variant="pill"
                    menuWidth={230}
                    value={selectedOwner || availableOwners[0].login}
                    onChange={setSelectedOwner}
                    triggerClassName="h-[25px] text-[12px]"
                    options={availableOwners.map((o) => ({
                      value: o.login,
                      label: o.login,
                      icon:
                        o.type === 'Organization' ? (
                          <Building2 className="w-3 h-3 text-[var(--accent-fg)]" />
                        ) : (
                          <User className="w-3 h-3 text-[var(--accent-fg)]" />
                        ),
                    }))}
                  />
                ) : (
                  <span className="text-[12px] text-[var(--text-muted)] font-mono-tabular">
                    {selectedOwner || availableOwners[0]?.login || 'Project'}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="Close"
                className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Proactive Permission Notice for GitHub App owners */}
            {(() => {
              const targetOwner = availableOwners.find(
                (o) =>
                  o.login.toLowerCase() ===
                  (selectedOwner || availableOwners[0]?.login || '').toLowerCase()
              );
              const usingOAuthApp = !settings.githubToken;
              if (!targetOwner || !usingOAuthApp) return null;

              if (targetOwner.type === 'User') {
                return (
                  <div className="mx-5 mb-2 px-3 py-2 rounded-[8px] bg-[var(--warning-soft)] text-[var(--warning-fg)] text-[12px] flex items-start gap-2">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      GitHub Apps can only create <strong>Organization</strong> Projects v2. Switch the owner above to an organization
                      {auth.patDisabled ? '.' : (
                        <>
                          , or connect with a Personal Access Token (<code>project</code> scope).
                        </>
                      )}
                    </span>
                  </div>
                );
              }

              if (
                targetOwner.type === 'Organization' &&
                targetOwner.installationId &&
                targetOwner.projectsPermission &&
                targetOwner.projectsPermission !== 'write'
              ) {
                return (
                  <div className="mx-5 mb-2 px-3 py-2 rounded-[8px] bg-[var(--warning-soft)] text-[var(--warning-fg)] text-[12px] flex items-start justify-between gap-2.5 flex-wrap">
                    <span className="flex items-start gap-2 min-w-0 flex-1">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        <strong>{targetOwner.login}</strong> hasn&apos;t approved{' '}
                        <strong>Organization Projects (Read &amp; write)</strong> yet — creating a project will fail until accepted.
                      </span>
                    </span>
                    <a
                      href={`https://github.com/organizations/${encodeURIComponent(targetOwner.login)}/settings/installations`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline hover:opacity-80 shrink-0"
                    >
                      <span>Approve on GitHub</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                );
              }
              return null;
            })()}

            {/* Title, Short Summary & Description */}
            <div className="px-5 pt-1 pb-4 space-y-2">
              <input
                ref={titleInputRef}
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Project title"
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />

              <input
                type="text"
                value={shortDescription}
                onChange={(e) => setShortDescription(e.target.value)}
                placeholder="Add a short summary…"
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[13.5px] text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
              />

              <textarea
                value={readme}
                onChange={(e) => setReadme(e.target.value)}
                placeholder="Add description…"
                rows={4}
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none resize-none text-[14px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
              />
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between">
              <span className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
                <kbd className="kbd-key">⌘↵</kbd>
                <span>to create</span>
              </span>
              <button
                type="submit"
                disabled={!title.trim()}
                className="h-[34px] px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[13px] font-medium transition-colors cursor-pointer"
              >
                Create project
              </button>
            </div>
          </form>
        </ModalDialog>

        {/* Projects Table (Semantic <table> with sticky thead per Modern Web Guidance) */}
        {filteredProjects.length === 0 ? (
          <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
            <ProjectCubeIcon size={28} className="text-[var(--text-faint)]" />
            <div className="space-y-1">
              <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                No {stateFilter === 'all' ? '' : stateFilter} projects yet
              </p>
              <p className="text-[12.5px] text-[var(--text-muted)] max-w-[380px]">
                Create a GitHub Project v2 to group issues across repositories, track target dates, and monitor progress.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="mt-1 h-[30px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
            >
              New project
            </button>
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="GitHub Projects list"
            className="w-full overflow-x-auto outline-none"
          >
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-[var(--bg-canvas)] border-b border-[var(--border-subtle)]">
                <tr className="h-[32px] text-[12px] font-normal text-[var(--text-muted)]">
                  <th scope="col" className="pl-5 pr-4 font-normal whitespace-nowrap">
                    Name
                  </th>
                  <th scope="col" className="px-3 font-normal w-[110px] whitespace-nowrap">
                    Status
                  </th>
                  <th scope="col" className="px-3 font-normal w-[140px] whitespace-nowrap">
                    Target date
                  </th>
                  <th scope="col" className="px-3 font-normal w-[90px] text-right whitespace-nowrap">
                    Issues
                  </th>
                  <th scope="col" className="px-3 font-normal w-[115px] pl-6 whitespace-nowrap">
                    Progress
                  </th>
                  <th scope="col" className="pr-5 w-[56px]">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredProjects.map((project) => {
                  const items = itemsByProject.get(project.id) ?? [];
                  const total = Math.max(items.length, project.totalItemsCount ?? 0);
                  let completed = 0;
                  let latestTargetDate: string | null = null;

                  for (const item of items) {
                    const issue = issueById.get(item.issueKey);
                    const statusLower = (item.statusValue ?? '').toLowerCase();
                    if (
                      issue?.state === 'closed' ||
                      statusLower === 'done' ||
                      statusLower === 'completed'
                    ) {
                      completed += 1;
                    }
                    if (item.targetDate && (!latestTargetDate || item.targetDate > latestTargetDate)) {
                      latestTargetDate = item.targetDate;
                    }
                  }

                  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
                  const due = formatDueDate(latestTargetDate);
                  const cubeColor = getProjectAccentColor(project.id || project.title);

                  return (
                    <tr
                      key={project.id}
                      onClick={() => onOpenProject(project.id)}
                      className="group h-[50px] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                    >
                      {/* Name */}
                      <th scope="row" className="pl-5 pr-4 font-normal">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ProjectCubeIcon size={16} color={cubeColor} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                                {project.title}
                              </span>
                              {uniqueOwnersCount > 1 && project.ownerLogin && (
                                <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] shrink-0">
                                  {project.ownerLogin}
                                </span>
                              )}
                            </div>
                            {project.shortDescription && (
                              <div className="text-[11.5px] text-[var(--text-muted)] truncate max-w-[460px]">
                                {project.shortDescription}
                              </div>
                            )}
                          </div>
                        </div>
                      </th>

                      {/* Status */}
                      <td className="px-3 text-[12.5px]">
                        <span
                          className={`inline-flex items-center gap-1.5 h-[22px] px-2 rounded-full text-[11.5px] border ${
                            project.closed
                              ? 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                              : 'bg-[var(--bg-canvas)] border-[var(--border-default)] text-[var(--text-secondary)]'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              project.closed ? 'bg-[var(--text-muted)]' : 'bg-[var(--success)]'
                            }`}
                          />
                          <span>{project.closed ? 'Closed' : 'Open'}</span>
                        </span>
                      </td>

                      {/* Target Date */}
                      <td className="px-3 text-[12.5px] tabular-nums whitespace-nowrap">
                        {due ? (
                          <span
                            className={`inline-flex items-center gap-1.5 ${
                              due.overdue && !project.closed
                                ? 'text-[var(--danger)]'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            <Calendar className="w-3.5 h-3.5 shrink-0" />
                            <span>{due.text}</span>
                          </span>
                        ) : (
                          <span className="text-[var(--text-faint)]">—</span>
                        )}
                      </td>

                      {/* Issues Count */}
                      <td className="px-3 text-right text-[13px] text-[var(--text-primary)] tabular-nums">
                        {total}
                      </td>

                      {/* Progress Ring + % */}
                      <td className="px-3 pl-6">
                        <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] tabular-nums">
                          <ProgressRing
                            percent={pct}
                            size={15}
                            color={pct === 100 ? 'var(--success)' : 'var(--status-triage)'}
                          />
                          <span>{pct}%</span>
                        </div>
                      </td>

                      {/* Hover Close/Reopen */}
                      <td
                        onClick={(e) => e.stopPropagation()}
                        className="pr-5 text-right"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (!project.closed) {
                              setPendingCloseProject(project);
                            } else {
                              void syncEngine.updateProjectLocal(project.id, { closed: false });
                            }
                          }}
                          title={project.closed ? 'Reopen project' : 'Close project'}
                          aria-label={project.closed ? 'Reopen project' : 'Close project'}
                          className="opacity-0 group-hover:opacity-100 w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] transition-opacity cursor-pointer"
                        >
                          {project.closed ? (
                            <RotateCcw className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={pendingCloseProject !== null}
        onClose={() => setPendingCloseProject(null)}
        tone="primary"
        title={`Close project "${pendingCloseProject?.title ?? ''}"?`}
        description="Closing this project marks it as closed on GitHub. Its issues remain untouched and you can reopen the project anytime."
        confirmLabel="Close project"
        onConfirm={async () => {
          if (!pendingCloseProject) return;
          await syncEngine.updateProjectLocal(pendingCloseProject.id, { closed: true });
        }}
      />
    </div>
  );
};
