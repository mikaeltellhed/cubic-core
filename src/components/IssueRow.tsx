import React, { useRef, useState } from 'react';
import { Check, Diamond, Lock, MessageSquare } from 'lucide-react';
import { syncEngine } from '../services/syncEngine';
import type {
  DisplayOptions,
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  IssueNativeState,
  ProjectFieldDef,
} from '../types/github';
import {
  getIssueNativeState,
  getIssuePriority,
  githubColorToHex,
  NATIVE_STATE_META,
  NATIVE_STATE_ORDER,
  parsePriorityName,
  PRIORITY_META,
  projectStatusNameToIconKind,
} from '../utils/priority';
import { getIssueTaskStats } from '../utils/tasks';
import { formatRelativeDate } from '../utils/time';
import { AnchoredPopover } from './AnchoredPopover';
import {
  AvatarStack,
  PriorityIcon,
  ProgressRing,
  ProjectCubeIcon,
  PullRequestIcon,
  StatusIcon,
  SubIssueBranchLine,
  SubIssueProgressPill,
} from './Icons';

interface IssueRowProps {
  issue: GitHubIssue;
  index: number;
  display: DisplayOptions;
  showRepoPrefix: boolean;
  labelColorMap: Map<string, GitHubLabel>;
  milestoneMap: Map<string, GitHubMilestone>;
  project?: GitHubProject;
  onOpenProject?: (projectId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  projectStatusField?: ProjectFieldDef;
  projectItemId?: string;
  projectStatusOptionId?: string | null;
  projectStatusLabel?: string | null;
  onChangeProjectStatus?: (itemId: string, optionId: string | null, label: string) => void;
  priorityField?: GitHubIssueFieldDef;
  isSubIssue?: boolean;
  isLastSubIssue?: boolean;
  isContextParent?: boolean;
  subIssuesTotal?: number;
  subIssuesCompleted?: number;
  subIssuesExpanded?: boolean;
  onToggleSubIssues?: (issueId: string) => void;
  selected: boolean;
  focused: boolean;
  onToggleSelect?: (issueId: string) => void;
  onOpen: (issueId: string) => void;
  onHover?: (issueId: string) => void;
}

export const IssueRow: React.FC<IssueRowProps> = React.memo(
  ({
    issue,
    index,
    display,
    showRepoPrefix,
    labelColorMap,
    milestoneMap,
    project,
    onOpenProject,
    onOpenPullRequest,
    projectStatusField,
    projectItemId,
    projectStatusOptionId,
    projectStatusLabel,
    onChangeProjectStatus,
    priorityField,
    isSubIssue = false,
    isLastSubIssue = true,
    isContextParent = false,
    subIssuesTotal,
    subIssuesCompleted,
    subIssuesExpanded = false,
    onToggleSubIssues,
    selected,
    focused,
    onToggleSelect,
    onOpen,
    onHover,
  }) => {
    const [statusMenuOpen, setStatusMenuOpen] = useState(false);
    const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
    const priorityBtnRef = useRef<HTMLButtonElement>(null);
    const statusBtnRef = useRef<HTMLButtonElement>(null);

    const priority = getIssuePriority(issue);
    const nativeState = getIssueNativeState(issue);
    const visibleLabels = issue.labels;
    const milestone = issue.milestoneNumber
      ? milestoneMap.get(`${issue.repoFullName}::m::${issue.milestoneNumber}`)
      : undefined;
    const tasks = display.showTasks ? getIssueTaskStats(issue) : { completed: 0, total: 0 };
    const repoShort = issue.repoFullName.split('/')[1] ?? issue.repoFullName;
    const effectiveSubTotal = subIssuesTotal ?? issue.subIssuesSummary?.total ?? 0;
    const effectiveSubCompleted = subIssuesCompleted ?? issue.subIssuesSummary?.completed ?? 0;

    const hasProjectStatusPicker = Boolean(
      projectStatusField?.options?.length && projectItemId && onChangeProjectStatus && !isContextParent
    );

    const handleMouseEnter = () => {
      onHover?.(issue.id);
      syncEngine.scheduleIssuePrefetch(issue.id);
    };

    const handleMouseLeave = () => {
      syncEngine.cancelPrefetch(issue.id);
    };

    const handleStateChange = (nextState: IssueNativeState, e: React.MouseEvent) => {
      e.stopPropagation();
      setStatusMenuOpen(false);
      void syncEngine.updateIssueLocal(issue.id, { nativeState: nextState });
    };

    const handlePriorityOptionChange = (optionName: string | null, e: React.MouseEvent) => {
      e.stopPropagation();
      setPriorityMenuOpen(false);
      if (!priorityField) return;
      void syncEngine.updateIssueFieldLocal(issue.id, priorityField, optionName);
    };

    return (
      <div
        role="row"
        tabIndex={0}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={() => {
          syncEngine.cancelPrefetch();
          onOpen(issue.id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            syncEngine.cancelPrefetch();
            onOpen(issue.id);
          }
        }}
        className={`group relative flex items-center gap-2.5 h-[42px] px-5 cursor-pointer select-none ${
          index >= 25 ? 'issue-row-deferred' : ''
        } ${
          selected
            ? 'bg-[var(--bg-selected-row)]'
            : focused
              ? 'bg-[var(--bg-hover)]'
              : 'hover:bg-[var(--bg-hover)]'
        }`}
      >
        {/* Selection Checkbox */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect?.(issue.id);
          }}
          className={`w-4 h-4 flex items-center justify-center shrink-0 ${
            selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <span
            className={`w-[14px] h-[14px] rounded-[3.5px] flex items-center justify-center border ${
              selected
                ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                : 'border-[var(--border-strong)] bg-transparent hover:border-[var(--text-secondary)]'
            }`}
          >
            {selected && (
              <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                <path
                  d="M2.5 6.2L5 8.7L9.5 3.6"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </span>
        </div>

        {/* Sub-issue curved tree branch connector */}
        {isSubIssue && <SubIssueBranchLine isLast={isLastSubIssue} />}

        {/* Native Priority Issue Field Icon + Quick Picker */}
        {display.showPriority && (priority > 0 || priorityField) && (
          <div className="relative shrink-0">
            <button
              ref={priorityBtnRef}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!priorityField) return;
                setStatusMenuOpen(false);
                setPriorityMenuOpen((v) => !v);
              }}
              title={`Priority: ${PRIORITY_META[priority].label}`}
              className={`w-5 h-5 flex items-center justify-center rounded ${
                priorityField ? 'hover:bg-[var(--bg-active)] cursor-pointer' : 'cursor-default'
              }`}
            >
              <PriorityIcon priority={priority} size={14} />
            </button>
            {priorityMenuOpen && priorityField && (
              <AnchoredPopover
                open={priorityMenuOpen}
                onClose={() => setPriorityMenuOpen(false)}
                anchorRef={priorityBtnRef}
                width={176}
                placement="bottom-start"
                className="py-1 !rounded-[9px]"
              >
                <button
                  type="button"
                  onClick={(e) => handlePriorityOptionChange(null, e)}
                  className="w-full flex items-center gap-2 px-2.5 h-[28px] text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <PriorityIcon priority={0} size={13} />
                  <span>No priority</span>
                </button>
                {(priorityField.options ?? []).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={(e) => handlePriorityOptionChange(opt.name, e)}
                    className="w-full flex items-center gap-2 px-2.5 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <PriorityIcon priority={parsePriorityName(opt.name)} size={13} />
                    <span className="truncate">{opt.name}</span>
                  </button>
                ))}
              </AnchoredPopover>
            )}
          </div>
        )}

        {/* Issue ID */}
        {display.showId && (
          <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] shrink-0 min-w-[44px] flex items-center gap-1">
            {showRepoPrefix && <span className="text-[var(--text-faint)]">{repoShort}</span>}
            <span>{issue.number > 0 ? `#${issue.number}` : 'NEW'}</span>
            {issue.syncStatus === 'error' && (
              <span title={issue.lastSyncError ?? 'Sync error'} className="w-1.5 h-1.5 rounded-full bg-[var(--danger)]" />
            )}
          </span>
        )}

        {/* State Icon + Quick Picker */}
        <div className="relative shrink-0">
          <button
            ref={statusBtnRef}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPriorityMenuOpen(false);
              setStatusMenuOpen((v) => !v);
            }}
            title={
              hasProjectStatusPicker
                ? `Project status: ${projectStatusLabel ?? 'No status'}`
                : `Status: ${NATIVE_STATE_META[nativeState].label}`
            }
            className="w-5 h-5 flex items-center justify-center rounded hover:bg-[var(--bg-active)] cursor-pointer"
          >
            {hasProjectStatusPicker ? (
              <StatusIcon status={projectStatusNameToIconKind(projectStatusLabel)} size={14} />
            ) : (
              <StatusIcon status={NATIVE_STATE_META[nativeState].iconKind} size={14} />
            )}
          </button>
          {statusMenuOpen && (
            <AnchoredPopover
              open={statusMenuOpen}
              onClose={() => setStatusMenuOpen(false)}
              anchorRef={statusBtnRef}
              width={184}
              placement="bottom-start"
              className="py-1 !rounded-[9px]"
            >
              {hasProjectStatusPicker && projectStatusField?.options && projectItemId && onChangeProjectStatus
                ? [
                    ...projectStatusField.options.map((opt) => {
                      const isSel =
                        projectStatusOptionId === opt.id ||
                        (!projectStatusOptionId &&
                          projectStatusLabel?.toLowerCase() === opt.name.toLowerCase());
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setStatusMenuOpen(false);
                            onChangeProjectStatus(projectItemId, opt.id, opt.name);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <StatusIcon status={projectStatusNameToIconKind(opt.name)} size={13} />
                            <span className="truncate">{opt.name}</span>
                          </span>
                          {isSel && <Check className="w-3 h-3 text-[var(--accent-fg)] shrink-0" />}
                        </button>
                      );
                    }),
                    <button
                      key="__none__"
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setStatusMenuOpen(false);
                        onChangeProjectStatus(projectItemId, null, 'No status');
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 h-[28px] text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <StatusIcon status="backlog" size={13} />
                        <span className="truncate">No status</span>
                      </span>
                      {!projectStatusOptionId && !projectStatusLabel && (
                        <Check className="w-3 h-3 text-[var(--accent-fg)] shrink-0" />
                      )}
                    </button>,
                  ]
                : NATIVE_STATE_ORDER.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={(e) => handleStateChange(s, e)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 h-[28px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <StatusIcon status={NATIVE_STATE_META[s].iconKind} size={13} />
                        <span>{NATIVE_STATE_META[s].label}</span>
                      </span>
                      {nativeState === s && (
                        <Check className="w-3 h-3 text-[var(--accent-fg)] shrink-0" />
                      )}
                    </button>
                  ))}
            </AnchoredPopover>
          )}
        </div>

        {/* Title */}
        <span className="flex-1 min-w-0 flex items-center gap-1.5">
          <span
            className={`truncate text-[13px] font-medium tracking-[-0.005em] ${
              isContextParent ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
            }`}
          >
            {issue.title}
          </span>
          {issue.locked && (
            <span title={`Locked (${issue.active_lock_reason ?? 'restricted'})`} className="shrink-0">
              <Lock className="w-3 h-3 text-[var(--text-muted)]" />
            </span>
          )}
        </span>

        {/* Right Metadata Cluster */}
        <div className={`flex items-center gap-2 shrink-0 ${isContextParent ? 'opacity-75' : ''}`}>
          {/* Linked Pull Requests Pill(s) */}
          {display.showPullRequests !== false &&
            issue.linkedPullRequests &&
            issue.linkedPullRequests.length > 0 && (
              <div className="hidden sm:flex items-center gap-1">
                {issue.linkedPullRequests.slice(0, 2).map((pr) => {
                  const statusLabel =
                    pr.state === 'merged'
                      ? 'Merged'
                      : pr.state === 'closed'
                        ? 'Closed'
                        : pr.isDraft
                          ? 'Draft'
                          : 'Open';
                  const prId = `${pr.repoFullName ?? issue.repoFullName}!${pr.number}`;
                  if (onOpenPullRequest) {
                    return (
                      <button
                        key={prId}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenPullRequest(prId);
                        }}
                        title={`${statusLabel} PR #${pr.number}: ${pr.title}`}
                        className="inline-flex items-center gap-1 h-[23px] px-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] hover:border-[var(--border-strong)] text-[11.5px] font-mono-tabular text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={12} />
                        <span>#{pr.number}</span>
                      </button>
                    );
                  }
                  return (
                    <a
                      key={prId}
                      href={pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title={`${statusLabel} PR #${pr.number}: ${pr.title}`}
                      className="inline-flex items-center gap-1 h-[23px] px-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] hover:border-[var(--border-strong)] text-[11.5px] font-mono-tabular text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <PullRequestIcon state={pr.state} isDraft={pr.isDraft} size={12} />
                      <span>#{pr.number}</span>
                    </a>
                  );
                })}
                {issue.linkedPullRequests.length > 2 && (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    +{issue.linkedPullRequests.length - 2}
                  </span>
                )}
              </div>
            )}

          {/* Native Sub-issues Progress Pill (clickable to expand/collapse nested children) */}
          {effectiveSubTotal > 0 && (
            <SubIssueProgressPill
              completed={effectiveSubCompleted}
              total={effectiveSubTotal}
              expanded={subIssuesExpanded}
              onClick={
                onToggleSubIssues
                  ? (e) => {
                      e.stopPropagation();
                      onToggleSubIssues(issue.id);
                    }
                  : undefined
              }
            />
          )}

          {/* Task list progress ring pill (shown when no sub-issues summary or alongside) */}
          {display.showTasks && tasks.total > 0 && (
            <span
              title={`${tasks.completed} of ${tasks.total} tasks completed`}
              className="hidden sm:inline-flex items-center gap-1.5 h-[23px] px-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] tabular-nums"
            >
              <ProgressRing percent={(tasks.completed / tasks.total) * 100} size={13} />
              <span>
                {tasks.completed}/{tasks.total}
              </span>
            </span>
          )}

          {/* Native GitHub Issue Type pill */}
          {display.showType && issue.issueType && (
            <span
              title={`Type: ${issue.issueType.name}`}
              className="hidden sm:inline-flex items-center gap-1.5 h-[23px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11.5px] font-medium text-[var(--text-secondary)] max-w-[120px]"
            >
              <span
                className="w-[6.5px] h-[6.5px] rounded-full shrink-0"
                style={{ backgroundColor: githubColorToHex(issue.issueType.color) }}
              />
              <span className="truncate">{issue.issueType.name}</span>
            </span>
          )}

          {/* Labels */}
          {display.showLabels && visibleLabels.length > 0 && (
            <div className="hidden md:flex items-center gap-1.5">
              {visibleLabels.slice(0, 3).map((labelName) => {
                const meta = labelColorMap.get(`${issue.repoFullName}::${labelName.toLowerCase()}`);
                const hex = meta?.color ?? '6e7bf2';
                return (
                  <span
                    key={labelName}
                    className="inline-flex items-center gap-1.5 h-[23px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] max-w-[120px]"
                  >
                    <span className="w-[6.5px] h-[6.5px] rounded-full shrink-0" style={{ backgroundColor: `#${hex}` }} />
                    <span className="truncate">{labelName}</span>
                  </span>
                );
              })}
              {visibleLabels.length > 3 && (
                <span className="text-[11px] text-[var(--text-muted)]">+{visibleLabels.length - 3}</span>
              )}
            </div>
          )}

          {/* Project Pill (matches Screenshot 1) */}
          {display.showProject && project && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenProject?.(project.id);
              }}
              title={`Open project: ${project.title}`}
              className="hidden lg:inline-flex items-center gap-1.5 h-[23px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] hover:border-[var(--border-strong)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] max-w-[180px] cursor-pointer"
            >
              <ProjectCubeIcon size={12.5} className="text-[var(--text-muted)]" />
              <span className="truncate">{project.title}</span>
            </button>
          )}

          {/* Milestone Pill */}
          {display.showMilestone && milestone && (
            <span className="hidden lg:inline-flex items-center gap-1.5 h-[23px] px-2.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] max-w-[155px]">
              <Diamond className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              <span className="truncate">{milestone.title}</span>
            </span>
          )}

          {/* Comment count */}
          {display.showComments && issue.commentsCount > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] tabular-nums">
              <MessageSquare className="w-3 h-3" />
              <span>{issue.commentsCount}</span>
            </span>
          )}

          {/* Reactions count */}
          {display.showReactions && issue.reactions.total_count > 0 && (
            <span className="hidden sm:inline-flex items-center gap-0.5 text-[11.5px] text-[var(--text-muted)] tabular-nums">
              <span>👍</span>
              <span>{issue.reactions.total_count}</span>
            </span>
          )}

          {/* Assignee */}
          {display.showAssignee && (
            <div className="min-w-[26px] flex items-center justify-end shrink-0 ml-0.5">
              {issue.assignees.length > 0 ? (
                <AvatarStack users={issue.assignees} size={20} max={2} />
              ) : (
                <span className="w-[18px] h-[18px] rounded-full border border-dashed border-[var(--border-default)] opacity-35" />
              )}
            </div>
          )}

          {/* Updated Date (right of avatar, matching reference) */}
          {display.showUpdated && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums min-w-[46px] text-right shrink-0">
              {formatRelativeDate(issue.updated_at)}
            </span>
          )}
        </div>
      </div>
    );
  }
);

IssueRow.displayName = 'IssueRow';
