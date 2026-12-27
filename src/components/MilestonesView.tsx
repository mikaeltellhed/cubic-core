import React, { useEffect, useRef, useState } from 'react';
import { Calendar, CheckCircle2, Diamond, FolderGit2, Plus, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { GitHubIssue, GitHubMilestone, RepoRecord } from '../types/github';
import { formatDueDate } from '../utils/time';
import { ConfirmModal } from './ConfirmModal';
import { ProgressRing } from './Icons';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

interface MilestonesViewProps {
  milestones: GitHubMilestone[];
  issues: GitHubIssue[];
  repos: RepoRecord[];
  activeRepo: string | 'all';
  onOpenMilestone: (milestoneId: string) => void;
}

export const MilestonesView: React.FC<MilestonesViewProps> = ({
  milestones,
  issues,
  repos,
  activeRepo,
  onOpenMilestone,
}) => {
  const [showCreate, setShowCreate] = useState(false);
  const [stateFilter, setStateFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [newRepo, setNewRepo] = useState(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    kind: 'delete' | 'close';
    milestone: GitHubMilestone;
    openCount: number;
    totalCount: number;
  } | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNewRepo(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
    // Immediately check GitHub (0-cost ETag 304 when unchanged) when opening Milestones
    void syncEngine.syncAllMetadata(activeRepo);
  }, [activeRepo, repos.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (showCreate) {
      setTimeout(() => titleInputRef.current?.focus(), 20);
    }
  }, [showCreate]);

  const scoped = milestones
    .filter((m) =>
      activeRepo === 'all' ? true : m.repoFullName.toLowerCase() === activeRepo.toLowerCase()
    )
    .filter((m) => (stateFilter === 'all' ? true : m.state === stateFilter));

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const targetRepo = newRepo || repos[0]?.fullName;
    if (!title.trim() || !targetRepo) return;
    await syncEngine.createMilestoneLocal({
      repoFullName: targetRepo,
      title: title.trim(),
      description: description.trim(),
      due_on: dueDate ? new Date(`${dueDate}T23:59:59Z`).toISOString() : null,
    });
    setTitle('');
    setDescription('');
    setDueDate('');
    setShowCreate(false);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--bg-canvas)] min-w-0">
      {/* Row 1: Minimal Title + "+ New milestone" */}
      <header className="h-[44px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)] tracking-[-0.015em] truncate">
            {activeRepo !== 'all' ? `${activeRepo.split('/')[1] ?? activeRepo} · Milestones` : 'Milestones'}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{scoped.length}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={async () => {
              setRefreshing(true);
              try {
                await Promise.all([
                  syncEngine.syncAllMetadata(activeRepo),
                  activeRepo !== 'all'
                    ? syncEngine.pollRepoHead(activeRepo, { background: false })
                    : Promise.all(
                        repos
                          .filter((r) => !r.isDemo)
                          .slice(0, 8)
                          .map((r) => syncEngine.pollRepoHead(r.fullName, { background: false }))
                      ),
                ]);
              } finally {
                setRefreshing(false);
              }
            }}
            title="Refresh milestones from GitHub"
            aria-label="Refresh milestones"
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="h-[28px] px-2.5 rounded-[7px] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New milestone</span>
          </button>
        </div>
      </header>

      {/* Row 2: Capsule Pill Tabs */}
      <div className="h-[44px] px-5 flex items-center gap-1 shrink-0">
        {(['open', 'closed', 'all'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setStateFilter(tab)}
            className={`h-[29px] px-3 rounded-full text-[12.5px] font-medium capitalize transition-colors cursor-pointer ${
              stateFilter === tab
                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {tab === 'all' ? 'All milestones' : tab}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto">
        <ModalDialog
          open={showCreate}
          onClose={() => setShowCreate(false)}
          ariaLabel="Create new milestone"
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
            {/* Top Row: Repo pill + Close X (aligned with CreateIssueModal) */}
            <div className="flex items-center justify-between px-5 pt-4 pb-1">
              <div className="flex items-center gap-1.5 text-[12px]">
                {repos.length > 1 ? (
                  <SelectMenu
                    ariaLabel="Select repository"
                    variant="pill"
                    menuWidth={240}
                    value={newRepo}
                    onChange={setNewRepo}
                    triggerClassName="h-[25px] text-[12px]"
                    options={repos.map((r) => ({
                      value: r.fullName,
                      label: r.fullName,
                      icon: <FolderGit2 className="w-3 h-3 text-[var(--accent-fg)]" />,
                    }))}
                  />
                ) : (
                  <span className="text-[12px] text-[var(--text-muted)] font-mono-tabular">
                    {newRepo}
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

            {/* Title & Description */}
            <div className="px-5 pt-1 pb-4 space-y-2">
              <input
                ref={titleInputRef}
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Milestone title"
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />

              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add description…"
                rows={4}
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none resize-none text-[14px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
              />
            </div>

            {/* Capsule Property Pills Row */}
            <div className="px-5 pb-4 flex items-center flex-wrap gap-1.5">
              <label className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] text-[12.5px] text-[var(--text-secondary)] cursor-pointer transition-colors">
                <Calendar className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                <input
                  type="date"
                  aria-label="Target date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="bg-transparent border-none outline-none text-[12px] text-[var(--text-primary)] cursor-pointer"
                />
                {dueDate && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      setDueDate('');
                    }}
                    aria-label="Clear target date"
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </label>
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
                Create milestone
              </button>
            </div>
          </form>
        </ModalDialog>

        {scoped.length === 0 ? (
          <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-3">
            <Diamond className="w-7 h-7 text-[var(--text-faint)]" />
            <div className="space-y-1">
              <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                No {stateFilter === 'all' ? '' : stateFilter} milestones found
              </p>
              <p className="text-[12.5px] text-[var(--text-muted)] max-w-[360px]">
                Group repository issues into a milestone with a target date to track release progress.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="mt-1 h-[30px] px-3.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium cursor-pointer"
            >
              New milestone
            </button>
          </div>
        ) : (
          <div className="w-full">
            {/* Table Column Headers (Screenshot 6 style) */}
            <div className="grid grid-cols-[minmax(220px,1fr)_130px_90px_110px_76px] items-center h-[32px] px-5 border-b border-[var(--border-subtle)] text-[12px] text-[var(--text-muted)]">
              <span>Name</span>
              <span>Target date</span>
              <span className="text-right">Issues</span>
              <span className="pl-5">Progress</span>
              <span />
            </div>

            {/* Table Rows */}
            <div>
              {scoped.map((m) => {
                const msIssues = issues.filter(
                  (i) => i.repoFullName === m.repoFullName && i.milestoneNumber === m.number
                );
                const openCount =
                  msIssues.length > 0 ? msIssues.filter((i) => i.state === 'open').length : m.open_issues;
                const closedCount =
                  msIssues.length > 0 ? msIssues.filter((i) => i.state === 'closed').length : m.closed_issues;
                const total = openCount + closedCount;
                const pct = total > 0 ? Math.round((closedCount / total) * 100) : 0;
                const due = formatDueDate(m.due_on);

                return (
                  <div
                    key={m.id}
                    onClick={() => onOpenMilestone(m.id)}
                    className="group grid grid-cols-[minmax(220px,1fr)_130px_90px_110px_76px] items-center h-[48px] px-5 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    {/* Name */}
                    <div className="flex items-center gap-2.5 min-w-0 pr-4">
                      <Diamond className="w-4 h-4 text-[var(--accent-fg)] shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                            {m.title}
                          </span>
                          {repos.length > 1 && (
                            <span className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                              {m.repoFullName.split('/')[1]}
                            </span>
                          )}
                        </div>
                        {m.description && (
                          <div className="text-[11.5px] text-[var(--text-muted)] truncate">{m.description}</div>
                        )}
                      </div>
                    </div>

                    {/* Target Date */}
                    <div className="text-[12.5px] tabular-nums">
                      {due ? (
                        <span
                          className={`inline-flex items-center gap-1.5 ${
                            due.overdue && m.state === 'open'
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
                    </div>

                    {/* Issues Count */}
                    <div className="text-right text-[13px] text-[var(--text-primary)] tabular-nums">
                      {total}
                    </div>

                    {/* Radial Progress Ring + % */}
                    <div className="pl-5 flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] tabular-nums">
                      <ProgressRing
                        percent={pct}
                        size={15}
                        color={pct === 100 ? 'var(--success)' : 'var(--status-triage)'}
                      />
                      <span>{pct}%</span>
                    </div>

                    {/* Hover Actions */}
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (m.state === 'open') {
                            setPendingAction({
                              kind: 'close',
                              milestone: m,
                              openCount,
                              totalCount: total,
                            });
                          } else {
                            void syncEngine.updateMilestoneLocal(m.id, { state: 'open' });
                          }
                        }}
                        title={m.state === 'open' ? 'Close milestone' : 'Reopen milestone'}
                        className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] cursor-pointer"
                      >
                        {m.state === 'open' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAction({
                            kind: 'delete',
                            milestone: m,
                            openCount,
                            totalCount: total,
                          })
                        }
                        title="Delete milestone"
                        className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-active)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <ConfirmModal
        open={pendingAction !== null}
        onClose={() => setPendingAction(null)}
        tone={pendingAction?.kind === 'delete' ? 'danger' : 'primary'}
        title={
          pendingAction?.kind === 'delete'
            ? `Delete milestone "${pendingAction.milestone.title}"?`
            : `Close milestone "${pendingAction?.milestone.title ?? ''}"?`
        }
        description={
          pendingAction?.kind === 'delete' ? (
            <>
              This permanently deletes the milestone on GitHub and <strong>cannot be undone</strong>.
              {pendingAction.totalCount > 0 && (
                <>
                  {' '}
                  {pendingAction.totalCount} linked issue{pendingAction.totalCount === 1 ? '' : 's'} will remain
                  intact without a milestone.
                </>
              )}
            </>
          ) : (
            <>
              {pendingAction && pendingAction.openCount > 0
                ? `There ${pendingAction.openCount === 1 ? 'is still 1 open issue' : `are still ${pendingAction.openCount} open issues`} in this milestone. `
                : ''}
              Closing it marks the milestone as closed on GitHub (you can reopen it anytime).
            </>
          )
        }
        confirmLabel={pendingAction?.kind === 'delete' ? 'Delete milestone' : 'Close milestone'}
        onConfirm={async () => {
          if (!pendingAction) return;
          if (pendingAction.kind === 'delete') {
            await syncEngine.deleteMilestoneLocal(pendingAction.milestone.id);
          } else {
            await syncEngine.updateMilestoneLocal(pendingAction.milestone.id, { state: 'closed' });
          }
        }}
      />
    </div>
  );
};
