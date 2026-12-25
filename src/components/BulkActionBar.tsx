import React, { useState } from 'react';
import { CheckCircle2, Milestone, Signal, Tag, Users, X } from 'lucide-react';
import { db } from '../db/database';
import { syncEngine } from '../services/syncEngine';
import type { GitHubLabel, GitHubMilestone, GitHubUser, PriorityLevel, WorkflowStatus } from '../types/github';
import {
  getDisplayLabels,
  PRIORITY_META,
  PRIORITY_ORDER,
  WORKFLOW_STATUS_META,
  WORKFLOW_STATUS_ORDER,
} from '../utils/priority';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';

interface BulkActionBarProps {
  selectedIds: string[];
  onClear: () => void;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
}

type BulkMenu = 'status' | 'priority' | 'label' | 'assignee' | 'milestone' | null;

export const BulkActionBar: React.FC<BulkActionBarProps> = ({
  selectedIds,
  onClear,
  labels,
  milestones,
  collaborators,
}) => {
  const [openMenu, setOpenMenu] = useState<BulkMenu>(null);

  if (selectedIds.length === 0) return null;

  const uniqueLabels = Array.from(
    new Map(
      labels
        .filter((l) => getDisplayLabels([l.name]).length > 0)
        .map((l) => [l.name.toLowerCase(), l])
    ).values()
  );

  const applyStatus = async (status: WorkflowStatus) => {
    setOpenMenu(null);
    await syncEngine.bulkUpdateIssuesLocal(selectedIds, { workflowStatus: status });
    onClear();
  };

  const applyPriority = async (priority: PriorityLevel) => {
    setOpenMenu(null);
    await syncEngine.bulkUpdateIssuesLocal(selectedIds, { priority });
    onClear();
  };

  const applyAssignee = async (user: GitHubUser | null) => {
    setOpenMenu(null);
    await syncEngine.bulkUpdateIssuesLocal(selectedIds, { assignees: user ? [user] : [] });
    onClear();
  };

  const applyMilestone = async (milestoneNumber: number | null) => {
    setOpenMenu(null);
    await syncEngine.bulkUpdateIssuesLocal(selectedIds, { milestoneNumber });
    onClear();
  };

  const applyLabel = async (labelName: string) => {
    setOpenMenu(null);
    for (const id of selectedIds) {
      const issue = await db.issues.get(id);
      if (issue && !issue.labels.includes(labelName)) {
        await syncEngine.updateIssueLocal(id, { labels: [...issue.labels, labelName] });
      }
    }
    onClear();
  };

  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 px-2.5 h-[40px] rounded-[9px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-[var(--shadow-modal)]">
      <span className="px-2 text-[12.5px] font-medium text-[var(--text-primary)] tabular-nums">
        {selectedIds.length} selected
      </span>
      <span className="w-[1px] h-4 bg-[var(--border-default)] mx-1" />

      {/* Status */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu(openMenu === 'status' ? null : 'status')}
          className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Status</span>
        </button>
        {openMenu === 'status' && (
          <div className="absolute bottom-[calc(100%+8px)] left-0 w-[168px] py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
            {WORKFLOW_STATUS_ORDER.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void applyStatus(s)}
                className="w-full flex items-center gap-2 px-3 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <StatusIcon status={s} size={13} />
                <span>{WORKFLOW_STATUS_META[s].label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Priority */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu(openMenu === 'priority' ? null : 'priority')}
          className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Signal className="w-3.5 h-3.5" />
          <span>Priority</span>
        </button>
        {openMenu === 'priority' && (
          <div className="absolute bottom-[calc(100%+8px)] left-0 w-[156px] py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
            {PRIORITY_ORDER.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => void applyPriority(p)}
                className="w-full flex items-center gap-2 px-3 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <PriorityIcon priority={p} size={13} />
                <span>{PRIORITY_META[p].label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Labels */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu(openMenu === 'label' ? null : 'label')}
          className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Tag className="w-3.5 h-3.5" />
          <span>Add label</span>
        </button>
        {openMenu === 'label' && (
          <div className="absolute bottom-[calc(100%+8px)] left-0 w-[180px] max-h-[240px] overflow-y-auto py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
            {uniqueLabels.map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => void applyLabel(l.name)}
                className="w-full flex items-center gap-2 px-3 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: `#${l.color}` }} />
                <span className="truncate">{l.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Assignees */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu(openMenu === 'assignee' ? null : 'assignee')}
          className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Users className="w-3.5 h-3.5" />
          <span>Assign</span>
        </button>
        {openMenu === 'assignee' && (
          <div className="absolute bottom-[calc(100%+8px)] left-0 w-[190px] max-h-[240px] overflow-y-auto py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
            <button
              type="button"
              onClick={() => void applyAssignee(null)}
              className="w-full text-left px-3 h-[28px] text-[12.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Unassign all
            </button>
            {collaborators.map((u) => (
              <button
                key={u.login}
                type="button"
                onClick={() => void applyAssignee(u)}
                className="w-full flex items-center gap-2 px-3 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <UserAvatar user={u} size={16} />
                <span className="truncate">{u.name ?? u.login}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Milestone */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu(openMenu === 'milestone' ? null : 'milestone')}
          className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[6px] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Milestone className="w-3.5 h-3.5" />
          <span>Milestone</span>
        </button>
        {openMenu === 'milestone' && (
          <div className="absolute bottom-[calc(100%+8px)] right-0 w-[200px] max-h-[240px] overflow-y-auto py-1 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)]">
            <button
              type="button"
              onClick={() => void applyMilestone(null)}
              className="w-full text-left px-3 h-[28px] text-[12.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              No milestone
            </button>
            {milestones.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => void applyMilestone(m.number)}
                className="w-full text-left px-3 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] truncate cursor-pointer"
              >
                {m.title}
              </button>
            ))}
          </div>
        )}
      </div>

      <span className="w-[1px] h-4 bg-[var(--border-default)] mx-0.5" />
      <button
        type="button"
        onClick={onClear}
        title="Clear selection (Esc)"
        aria-label="Clear selection"
        className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
