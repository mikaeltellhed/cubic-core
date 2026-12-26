import React, { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Diamond, FolderGit2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { GitHubIssue, GitHubMilestone, RepoRecord } from '../types/github';
import { formatDueDate } from '../utils/time';
import { ProgressRing } from './Icons';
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

  useEffect(() => {
    setNewRepo(activeRepo !== 'all' ? activeRepo : repos[0]?.fullName ?? '');
  }, [activeRepo, repos]);

  const scoped = milestones
    .filter((m) => (activeRepo === 'all' ? true : m.repoFullName === activeRepo))
    .filter((m) => (stateFilter === 'all' ? true : m.state === stateFilter));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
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
          onClick={() => setShowCreate((v) => !v)}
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
        {showCreate && (
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="mx-5 mb-4 p-4 rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-default)] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                autoFocus
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Milestone title (e.g. v1.2 Release)"
                className="h-[32px] px-2.5 rounded-[7px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="h-[32px] px-2.5 rounded-[7px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              {repos.length > 1 && (
                <SelectMenu
                  ariaLabel="Repository"
                  variant="field"
                  menuWidth={240}
                  value={newRepo}
                  onChange={setNewRepo}
                  options={repos.map((r) => ({
                    value: r.fullName,
                    label: r.fullName,
                    icon: <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
                  }))}
                />
              )}
            </div>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Milestone goals and scope…"
              rows={2}
              className="w-full p-2.5 rounded-[7px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none resize-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="h-[28px] px-3 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-[28px] px-3.5 rounded-[6px] bg-[var(--accent)] text-white text-[12px] font-medium cursor-pointer"
              >
                Create milestone
              </button>
            </div>
          </form>
        )}

        {scoped.length === 0 ? (
          <div className="py-16 text-center text-[13px] text-[var(--text-muted)]">
            No {stateFilter === 'all' ? '' : stateFilter} milestones found.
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
