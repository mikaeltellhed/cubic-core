import React, { useMemo, useState } from 'react';
import { CheckSquare, Diamond, MessageSquare, Plus } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type { DisplayOptions, GitHubIssue, GitHubLabel, GitHubMilestone, IssueNativeState } from '../types/github';
import { getIssueTaskStats } from '../utils/tasks';
import {
  BOARD_NATIVE_STATE_ORDER,
  getIssueNativeState,
  getIssuePriority,
  githubColorToHex,
  NATIVE_STATE_META,
} from '../utils/priority';
import { getEffectiveSubIssueCounts } from '../utils/subIssues';
import { AvatarStack, PriorityIcon, PullRequestIcon, StatusIcon, SubIssueProgressPill } from './Icons';

interface BoardViewProps {
  issues: GitHubIssue[];
  display: DisplayOptions;
  labelColorMap: Map<string, GitHubLabel>;
  milestoneMap: Map<string, GitHubMilestone>;
  onOpenIssue: (issueId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  onCreateInStatus: (state: IssueNativeState) => void;
}

export const BoardView: React.FC<BoardViewProps> = React.memo(({
  issues,
  display,
  labelColorMap,
  milestoneMap,
  onOpenIssue,
  onOpenPullRequest,
  onCreateInStatus,
}) => {
  const [draggedIssueId, setDraggedIssueId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<IssueNativeState | null>(null);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, GitHubIssue[]>();
    for (const issue of issues) {
      if (issue.parentIssueKey) {
        const list = map.get(issue.parentIssueKey) ?? [];
        list.push(issue);
        map.set(issue.parentIssueKey, list);
      }
    }
    return map;
  }, [issues]);

  const columns = useMemo<IssueNativeState[]>(
    () =>
      display.showClosed
        ? BOARD_NATIVE_STATE_ORDER
        : BOARD_NATIVE_STATE_ORDER.filter((s) => s !== 'done' && s !== 'canceled'),
    [display.showClosed]
  );

  const grouped = useMemo(() => {
    const map = new Map<IssueNativeState, GitHubIssue[]>();
    for (const col of columns) map.set(col, []);
    for (const issue of issues) {
      const state = getIssueNativeState(issue);
      const list = map.get(state);
      if (list) list.push(issue);
    }
    return map;
  }, [columns, issues]);

  const handleDrop = (targetState: IssueNativeState) => {
    if (draggedIssueId) {
      void syncEngine.updateIssueLocal(draggedIssueId, { nativeState: targetState });
    }
    setDraggedIssueId(null);
    setDragOverCol(null);
  };

  return (
    <div className="flex-1 overflow-x-auto overflow-y-hidden p-4 flex gap-3 h-full">
      {columns.map((col) => {
        const colIssues = grouped.get(col) ?? [];
        const isOver = dragOverCol === col;
        return (
          <div
            key={col}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverCol(col);
            }}
            onDragLeave={() => setDragOverCol((prev) => (prev === col ? null : prev))}
            onDrop={(e) => {
              e.preventDefault();
              handleDrop(col);
            }}
            className={`w-[286px] shrink-0 flex flex-col rounded-[8px] transition-colors ${
              isOver ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : 'bg-[var(--bg-group)]/65'
            }`}
          >
            {/* Column Header */}
            <div className="h-[38px] px-2.5 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <StatusIcon status={NATIVE_STATE_META[col].iconKind} size={14} />
                <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  {NATIVE_STATE_META[col].label}
                </span>
                <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{colIssues.length}</span>
              </div>
              <button
                type="button"
                onClick={() => onCreateInStatus(col)}
                title={`New ${NATIVE_STATE_META[col].label} issue`}
                className="w-6 h-6 flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Cards */}
            <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-2">
              {colIssues.map((issue) => {
                const priority = getIssuePriority(issue);
                const visibleLabels = issue.labels;
                const milestone = issue.milestoneNumber
                  ? milestoneMap.get(`${issue.repoFullName}::m::${issue.milestoneNumber}`)
                  : undefined;
                const tasks = getIssueTaskStats(issue);

                return (
                  <div
                    key={issue.id}
                    draggable
                    onDragStart={() => setDraggedIssueId(issue.id)}
                    onDragEnd={() => {
                      setDraggedIssueId(null);
                      setDragOverCol(null);
                    }}
                    onMouseEnter={() => syncEngine.scheduleIssuePrefetch(issue.id)}
                    onMouseLeave={() => syncEngine.cancelPrefetch(issue.id)}
                    onClick={() => {
                      syncEngine.cancelPrefetch();
                      onOpenIssue(issue.id);
                    }}
                    className={`p-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] cursor-pointer space-y-2 ${
                      draggedIssueId === issue.id ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
                        <span>{issue.number > 0 ? `#${issue.number}` : 'NEW'}</span>
                      </span>
                      <AvatarStack users={issue.assignees} size={18} max={2} />
                    </div>

                    <div className="text-[13px] font-medium text-[var(--text-primary)] leading-snug line-clamp-2">
                      {issue.title}
                    </div>

                    <div className="flex items-center flex-wrap gap-1.5 pt-0.5">
                      {display.showPriority && priority > 0 && (
                        <span className="w-[21px] h-[21px] rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
                          <PriorityIcon priority={priority} size={12} />
                        </span>
                      )}

                      {display.showType && issue.issueType && (
                        <span className="inline-flex items-center gap-1 h-[21px] px-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
                          <span
                            className="w-[5.5px] h-[5.5px] rounded-full"
                            style={{ backgroundColor: githubColorToHex(issue.issueType.color) }}
                          />
                          <span>{issue.issueType.name}</span>
                        </span>
                      )}

                      {display.showLabels &&
                        visibleLabels.slice(0, 2).map((labelName) => {
                          const meta = labelColorMap.get(`${issue.repoFullName}::${labelName.toLowerCase()}`);
                          return (
                            <span
                              key={labelName}
                              className="inline-flex items-center gap-1 h-[21px] px-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]"
                            >
                              <span
                                className="w-[5.5px] h-[5.5px] rounded-full"
                                style={{ backgroundColor: `#${meta?.color ?? '6e7bf2'}` }}
                              />
                              <span>{labelName}</span>
                            </span>
                          );
                        })}

                      {display.showPullRequests !== false &&
                        issue.linkedPullRequests &&
                        issue.linkedPullRequests.slice(0, 2).map((pr) => {
                          const prId = `${pr.repoFullName ?? issue.repoFullName}!${pr.number}`;
                          return onOpenPullRequest ? (
                            <button
                              key={prId}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenPullRequest(prId);
                              }}
                              title={`PR #${pr.number}: ${pr.title}`}
                              className="inline-flex items-center gap-1 h-[21px] px-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[11px] font-mono-tabular text-[var(--text-secondary)] cursor-pointer"
                            >
                              <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={11} />
                              <span>#{pr.number}</span>
                            </button>
                          ) : (
                            <a
                              key={prId}
                              href={pr.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              title={`PR #${pr.number}: ${pr.title}`}
                              className="inline-flex items-center gap-1 h-[21px] px-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[11px] font-mono-tabular text-[var(--text-secondary)]"
                            >
                              <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={11} />
                              <span>#{pr.number}</span>
                            </a>
                          );
                        })}

                      {display.showMilestone && milestone && (
                        <span className="inline-flex items-center gap-1 h-[21px] px-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] max-w-[115px]">
                          <Diamond className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate">{milestone.title}</span>
                        </span>
                      )}

                      {(() => {
                        const subCounts = getEffectiveSubIssueCounts(issue, childrenByParent);
                        return subCounts.total > 0 ? (
                          <SubIssueProgressPill
                            completed={subCounts.completed}
                            total={subCounts.total}
                            className="!h-[21px] !text-[11px]"
                          />
                        ) : null;
                      })()}

                      {tasks.total > 0 && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] tabular-nums ml-auto">
                          <CheckSquare className="w-3 h-3" />
                          {tasks.completed}/{tasks.total}
                        </span>
                      )}

                      {issue.commentsCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                          <MessageSquare className="w-3 h-3" />
                          {issue.commentsCount}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
});

BoardView.displayName = 'BoardView';
