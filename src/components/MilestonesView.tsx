import React, { useEffect, useRef, useState } from 'react';
import { Calendar, CheckCircle2, Diamond, FolderGit2, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { GitHubIssue, GitHubMilestone, RepoRecord } from '../types/github';
import { formatDueDate } from '../utils/time';
import { ProgressRing } from './Icons';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

interface MilestonesViewProps {
  milestones: GitHubMilestone[];
  issues: GitHubIssue[];
  repos: RepoRecord[];
  activeRepo: string | 'all';
  onFilterByMilestone: (milestoneNumber: number) => void;
}

export const MilestonesView: React.FC<MilestonesViewProps> = ({
  milestones,
  issues,
  repos,
  activeRepo,
  onFilterByMilestone,
}) => {
  const [showCreate, setShowCreate] = useState(false);
  const [stateFilter, setStateFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [newRepo, setNewRepo] = useState(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNewRepo(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
  }, [activeRepo, repos]);

  useEffect(() => {
    if (showCreate) {
      setTimeout(() => titleInputRef.current?.focus(), 20);
    }
  }, [showCreate]);

  const scoped = milestones
    .filter((m) => (activeRepo === 'all' ? true : m.repoFullName === activeRepo))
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

        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="h-[28px] px-2.5 rounded-[7px] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New milestone</span>
        </button>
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
          maxWidthClass="w-[min(92vw,640px)]"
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
            {/* Header */}
            <div className="flex items-center justify-between px-6 pt-4 pb-2">
              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                New milestone
              </span>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="Close"
                className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Icon + Title + Property Pills */}
            <div className="px-6 pt-1 pb-4 space-y-2.5">
              <div className="w-8 h-8 rounded-[8px] bg-[var(--accent-soft)] flex items-center justify-center">
                <Diamond className="w-4 h-4 text-[var(--accent-fg)]" />
              </div>

              <input
                ref={titleInputRef}
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Milestone name"
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[21px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] placeholder:text-[var(--text-faint)]"
              />

              {/* Capsule Property Pills Row */}
              <div className="pt-1.5 flex items-center flex-wrap gap-1.5">
                {repos.length > 1 ? (
                  <SelectMenu
                    ariaLabel="Repository"
                    searchPlaceholder="Select repository…"
                    showChevron={false}
                    variant="pill"
                    menuWidth={240}
                    value={newRepo}
                    onChange={setNewRepo}
                    options={repos.map((r) => ({
                      value: r.fullName,
                      label: r.fullName,
                      icon: <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
                    }))}
                  />
                ) : (
                  newRepo && (
                    <span className="inline-flex items-center gap-1.5 h-[27px] px-2.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-secondary)]">
                      <FolderGit2 className="w-3 h-3 text-[var(--accent-fg)]" />
                      <span>{newRepo}</span>
                    </span>
                  )
                )}

                <label className="inline-flex items-center gap-1.5 h-[27px] px-2.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[12px] text-[var(--text-secondary)] cursor-pointer transition-colors">
                  <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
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
            </div>

            {/* Description */}
            <div className="px-6 py-4 border-t border-[var(--border-subtle)]">
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Write milestone goals, scope, or release notes…"
                rows={5}
                className="w-full bg-transparent border-none outline-none focus-visible:outline-none resize-none text-[13.5px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
              />
            </div>

            {/* Footer */}
            <div className="px-6 py-3.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
              <span className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
                <kbd className="kbd-key">⌘↵</kbd>
                <span>to create</span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="h-[32px] px-3.5 rounded-full text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!title.trim()}
                  className="h-[32px] px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[12.5px] font-medium cursor-pointer transition-colors"
                >
                  Create milestone
                </button>
              </div>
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
                    onClick={() => onFilterByMilestone(m.number)}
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
                        onClick={() =>
                          void syncEngine.updateMilestoneLocal(m.id, {
                            state: m.state === 'open' ? 'closed' : 'open',
                          })
                        }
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
                        onClick={() => void syncEngine.deleteMilestoneLocal(m.id)}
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
    </div>
  );
};
