import React, { useEffect, useRef, useState } from 'react';
import { Diamond, FolderGit2, UserCircle2, X } from 'lucide-react';
import { db } from '../db/database';
import { syncEngine } from '../services/syncEngine';
import type {
  GitHubLabel,
  GitHubMilestone,
  GitHubUser,
  PriorityLevel,
  RepoRecord,
  WorkflowStatus,
} from '../types/github';
import {
  getDisplayLabels,
  PRIORITY_META,
  PRIORITY_ORDER,
  WORKFLOW_STATUS_META,
  WORKFLOW_STATUS_ORDER,
} from '../utils/priority';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

interface CreateIssueModalProps {
  open: boolean;
  onClose: () => void;
  repos: RepoRecord[];
  defaultRepo: string;
  defaultStatus?: WorkflowStatus;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
  onCreated?: (issueId: string) => void;
}

export const CreateIssueModal: React.FC<CreateIssueModalProps> = ({
  open,
  onClose,
  repos,
  defaultRepo,
  defaultStatus = 'todo',
  labels,
  milestones,
  collaborators,
  onCreated,
}) => {
  const [repoFullName, setRepoFullName] = useState(defaultRepo);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<WorkflowStatus>(defaultStatus);
  const [priority, setPriority] = useState<PriorityLevel>(0);
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [selectedAssignees, setSelectedAssignees] = useState<string[]>([]);
  const [milestoneNumber, setMilestoneNumber] = useState<number | null>(null);
  const [createMore, setCreateMore] = useState(false);
  const [showLabelPicker, setShowLabelPicker] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setRepoFullName(defaultRepo || repos[0]?.fullName || '');
    setStatus(defaultStatus);
    void db.drafts.get('new-issue').then((draft) => {
      if (draft) {
        setTitle(draft.title ?? '');
        setBody(draft.body ?? '');
        if (draft.labels) setSelectedLabels(draft.labels);
        if (draft.assignees) setSelectedAssignees(draft.assignees);
        if (draft.priority !== undefined) setPriority(draft.priority);
      }
    });
    setTimeout(() => titleRef.current?.focus(), 20);
  }, [open, defaultRepo, defaultStatus, repos]);

  // Persist draft in IndexedDB as user types
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      if (title || body) {
        void db.drafts.put({
          key: 'new-issue',
          title,
          body,
          labels: selectedLabels,
          assignees: selectedAssignees,
          priority,
          status,
          updatedAt: new Date().toISOString(),
        });
      }
    }, 300);
    return () => clearTimeout(t);
  }, [open, title, body, selectedLabels, selectedAssignees, priority, status]);

  const repoLabels = labels.filter(
    (l) => l.repoFullName === repoFullName && getDisplayLabels([l.name]).length > 0
  );
  const repoMilestones = milestones.filter((m) => m.repoFullName === repoFullName && m.state === 'open');

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!title.trim() || !repoFullName) return;

    const assigneeObjs = collaborators.filter((c) => selectedAssignees.includes(c.login));
    const created = await syncEngine.createIssueLocal({
      repoFullName,
      title: title.trim(),
      body,
      labels: selectedLabels,
      assignees: assigneeObjs,
      milestoneNumber,
      priority,
      status,
    });

    await db.drafts.delete('new-issue');
    setTitle('');
    setBody('');
    setSelectedLabels([]);
    setSelectedAssignees([]);
    setMilestoneNumber(null);
    setPriority(0);

    if (!createMore) {
      onClose();
      onCreated?.(created.id);
    } else {
      titleRef.current?.focus();
    }
  };

  return (
    <ModalDialog open={open} onClose={onClose} ariaLabel="Create new issue" maxWidthClass="w-[min(92vw,660px)]">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSubmit();
          }
        }}
        className="flex flex-col"
      >
        {/* Top Breadcrumb */}
        <div className="flex items-center justify-between px-4 pt-3.5 pb-2">
          <div className="flex items-center gap-1.5 text-[12px]">
            <SelectMenu
              ariaLabel="Select repository"
              variant="pill"
              menuWidth={240}
              value={repoFullName}
              onChange={setRepoFullName}
              triggerClassName="h-[24px] text-[12px]"
              options={repos.map((r) => ({
                value: r.fullName,
                label: r.fullName,
                icon: <FolderGit2 className="w-3 h-3 text-[var(--accent-fg)]" />,
              }))}
            />
            <span className="text-[var(--text-muted)]">›</span>
            <span className="text-[var(--text-secondary)]">New issue</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-6 h-6 flex items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Title & Markdown Body */}
        <div className="px-4 py-2 space-y-2">
          <input
            ref={titleRef}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Issue title"
            required
            className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[17px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Add description… (supports GitHub-Flavored Markdown, - [ ] task lists, and #123 issue refs)"
            rows={5}
            className="w-full bg-transparent border-none outline-none focus-visible:outline-none resize-none text-[13.5px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
          />
        </div>

        {/* Property Pills Row */}
        <div className="px-4 pb-3 flex items-center flex-wrap gap-1.5">
          {/* Status */}
          <SelectMenu
            ariaLabel="Status"
            variant="pill"
            menuWidth={185}
            value={status}
            onChange={(next) => setStatus(next)}
            options={WORKFLOW_STATUS_ORDER.map((s) => ({
              value: s,
              label: WORKFLOW_STATUS_META[s].label,
              icon: <StatusIcon status={s} size={13} />,
            }))}
          />

          {/* Priority */}
          <SelectMenu
            ariaLabel="Priority"
            variant="pill"
            menuWidth={175}
            value={String(priority)}
            onChange={(next) => setPriority(Number(next) as PriorityLevel)}
            options={PRIORITY_ORDER.map((p) => ({
              value: String(p),
              label: PRIORITY_META[p].label,
              icon: <PriorityIcon priority={p} size={13} />,
              muted: p === 0,
            }))}
          />

          {/* Assignee */}
          <SelectMenu
            ariaLabel="Assignee"
            variant="pill"
            menuWidth={210}
            searchable={collaborators.length > 5}
            value={selectedAssignees[0] ?? ''}
            onChange={(next) => setSelectedAssignees(next ? [next] : [])}
            options={[
              {
                value: '',
                label: 'Assignee',
                icon: <UserCircle2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />,
                muted: true,
              },
              ...collaborators.map((c) => ({
                value: c.login,
                label: c.name ?? `@${c.login}`,
                icon: <UserAvatar user={c} size={15} />,
              })),
            ]}
          />

          {/* Milestone */}
          <SelectMenu
            ariaLabel="Milestone"
            variant="pill"
            menuWidth={215}
            value={milestoneNumber ? String(milestoneNumber) : ''}
            onChange={(next) => setMilestoneNumber(next ? Number(next) : null)}
            options={[
              {
                value: '',
                label: 'Milestone',
                icon: <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)]" />,
                muted: true,
              },
              ...repoMilestones.map((m) => ({
                value: String(m.number),
                label: m.title,
                icon: <Diamond className="w-3.5 h-3.5 text-[var(--accent-fg)]" />,
              })),
            ]}
          />

          {/* Labels toggle */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowLabelPicker((v) => !v)}
              className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span>Labels{selectedLabels.length > 0 ? ` (${selectedLabels.length})` : ''}</span>
            </button>
            {showLabelPicker && (
              <div className="absolute left-0 bottom-[calc(100%+4px)] z-50 w-[200px] max-h-[200px] overflow-y-auto py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
                {repoLabels.map((l) => {
                  const checked = selectedLabels.includes(l.name);
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() =>
                        setSelectedLabels((prev) =>
                          checked ? prev.filter((x) => x !== l.name) : [...prev, l.name]
                        )
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[28px] text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: `#${l.color}` }} />
                        <span className="truncate">{l.name}</span>
                      </span>
                      {checked && <span className="text-[var(--accent)]">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Selected Labels Preview */}
        {selectedLabels.length > 0 && (
          <div className="px-4 pb-2.5 flex flex-wrap gap-1">
            {selectedLabels.map((name) => {
              const meta = repoLabels.find((l) => l.name === name);
              return (
                <span
                  key={name}
                  className="inline-flex items-center gap-1.5 h-[20px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]"
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: `#${meta?.color ?? '6e7bf2'}` }}
                  />
                  <span>{name}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedLabels((prev) => prev.filter((x) => x !== name))}
                    className="hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between">
          <span className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
            <kbd className="kbd-key">⌘↵</kbd>
            <span>to create</span>
          </span>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={createMore}
                onChange={(e) => setCreateMore(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              <span>Create more</span>
            </label>
            <button
              type="submit"
              disabled={!title.trim()}
              className="h-[30px] px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[12.5px] font-medium transition-colors cursor-pointer"
            >
              Create issue
            </button>
          </div>
        </div>
      </form>
    </ModalDialog>
  );
};
