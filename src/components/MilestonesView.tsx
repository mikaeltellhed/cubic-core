import React, { useState } from 'react';
import { Calendar, CheckCircle2, Diamond, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { GitHubIssue, GitHubMilestone, RepoRecord } from '../types/github';
import { formatDueDate } from '../utils/time';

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
      <header className="h-[46px] px-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)]">Milestones</h1>
          <div className="flex items-center gap-1">
            {(['open', 'closed', 'all'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStateFilter(tab)}
                className={`h-[24px] px-2.5 rounded-[5px] text-[12px] capitalize cursor-pointer ${
                  stateFilter === tab
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="flex items-center gap-1.5 h-[26px] px-2.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New milestone</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-5 space-y-3">
        {showCreate && (
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="p-4 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-default)] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                autoFocus
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Milestone title (e.g. v1.2 Release)"
                className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
              />
              {repos.length > 1 && (
                <select
                  value={newRepo}
                  onChange={(e) => setNewRepo(e.target.value)}
                  className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none"
                >
                  {repos.map((r) => (
                    <option key={r.fullName} value={r.fullName} className="bg-[var(--bg-elevated)]">
                      {r.fullName}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Milestone goals and scope..."
              rows={2}
              className="w-full p-2.5 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-primary)] outline-none resize-none"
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
          scoped.map((m) => {
            const msIssues = issues.filter(
              (i) => i.repoFullName === m.repoFullName && i.milestoneNumber === m.number
            );
            const openCount = msIssues.length > 0 ? msIssues.filter((i) => i.state === 'open').length : m.open_issues;
            const closedCount =
              msIssues.length > 0 ? msIssues.filter((i) => i.state === 'closed').length : m.closed_issues;
            const total = openCount + closedCount;
            const pct = total > 0 ? Math.round((closedCount / total) * 100) : 0;
            const due = formatDueDate(m.due_on);

            return (
              <div
                key={m.id}
                className="p-4 rounded-[8px] bg-[var(--bg-surface)]/75 border border-[var(--border-subtle)] hover:border-[var(--border-default)] transition-colors space-y-3"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Diamond className="w-3.5 h-3.5 text-[var(--accent-fg)] shrink-0" />
                      <button
                        type="button"
                        onClick={() => onFilterByMilestone(m.number)}
                        className="text-[14px] font-semibold text-[var(--text-primary)] hover:underline text-left cursor-pointer"
                      >
                        {m.title}
                      </button>
                      <span className="text-[11px] font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                        {m.repoFullName.split('/')[1]}
                      </span>
                      {m.state === 'closed' && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-fg)]">
                          Closed
                        </span>
                      )}
                    </div>
                    {m.description && (
                      <p className="text-[12.5px] text-[var(--text-secondary)]">{m.description}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void syncEngine.updateMilestoneLocal(m.id, {
                          state: m.state === 'open' ? 'closed' : 'open',
                        })
                      }
                      title={m.state === 'open' ? 'Close milestone' : 'Reopen milestone'}
                      className="h-[26px] px-2.5 flex items-center gap-1 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {m.state === 'open' ? (
                        <>
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Close</span>
                        </>
                      ) : (
                        <>
                          <RotateCcw className="w-3 h-3" />
                          <span>Reopen</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void syncEngine.deleteMilestoneLocal(m.id)}
                      title="Delete milestone"
                      className="w-[26px] h-[26px] flex items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="h-[6px] w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden border border-[var(--border-subtle)]">
                    <div
                      className="h-full bg-[var(--accent)] transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)] tabular-nums">
                    <div className="flex items-center gap-3">
                      <span className="text-[var(--text-primary)] font-medium">{pct}% complete</span>
                      <span>{openCount} open</span>
                      <span>{closedCount} closed</span>
                    </div>
                    {due && (
                      <span
                        className={`inline-flex items-center gap-1 ${
                          due.overdue && m.state === 'open' ? 'text-[var(--danger)]' : ''
                        }`}
                      >
                        <Calendar className="w-3 h-3" />
                        Due {due.text}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
