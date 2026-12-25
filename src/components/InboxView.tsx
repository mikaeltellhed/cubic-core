import React, { useMemo, useState } from 'react';
import { CheckCheck, Inbox as InboxIcon, Trash2 } from 'lucide-react';
import { db } from '../db/database';
import type {
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubUser,
  ReadStateRecord,
} from '../types/github';
import { getIssueWorkflowStatus } from '../utils/priority';
import { formatRelativeDate } from '../utils/time';
import { StatusIcon, UserAvatar } from './Icons';
import { IssueDetailView } from './IssueDetailView';

interface InboxViewProps {
  issues: GitHubIssue[];
  readStates: ReadStateRecord[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
}

export const InboxView: React.FC<InboxViewProps> = ({
  issues,
  readStates,
  labels,
  milestones,
  collaborators,
}) => {
  const readMap = useMemo(() => new Map(readStates.map((r) => [r.issueKey, r])), [readStates]);

  const inboxItems = useMemo(() => {
    return issues
      .filter((i) => !readMap.get(i.id)?.dismissed)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 30);
  }, [issues, readMap]);

  const [selectedId, setSelectedId] = useState<string | null>(() => inboxItems[0]?.id ?? null);
  const activeId = selectedId && inboxItems.some((i) => i.id === selectedId) ? selectedId : inboxItems[0]?.id ?? null;

  const isUnread = (issue: GitHubIssue) => {
    const rec = readMap.get(issue.id);
    if (!rec) return true;
    return issue.updated_at > rec.lastReadAt;
  };

  const handleMarkAllRead = async () => {
    const now = new Date().toISOString();
    await db.readState.bulkPut(
      inboxItems.map((i) => ({
        issueKey: i.id,
        lastReadAt: now,
        dismissed: readMap.get(i.id)?.dismissed ?? false,
      }))
    );
  };

  const handleDismiss = async (issueId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await db.readState.put({
      issueKey: issueId,
      lastReadAt: new Date().toISOString(),
      dismissed: true,
    });
  };

  return (
    <div className="flex-1 flex h-full min-w-0 bg-[var(--bg-canvas)]">
      {/* Left Inbox Stream */}
      <div className="w-[340px] shrink-0 border-r border-[var(--border-subtle)] flex flex-col h-full">
        <header className="h-[44px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <h1 className="text-[13.5px] font-semibold text-[var(--text-primary)]">Inbox</h1>
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{inboxItems.length}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleMarkAllRead()}
            title="Mark all as read"
            className="flex items-center gap-1 h-[24px] px-2 rounded-[5px] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>Mark all read</span>
          </button>
        </header>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
          {inboxItems.length === 0 ? (
            <div className="py-16 px-6 text-center text-[13px] text-[var(--text-muted)] flex flex-col items-center gap-2">
              <InboxIcon className="w-6 h-6 opacity-50" />
              <span>Inbox zero — all issues caught up.</span>
            </div>
          ) : (
            inboxItems.map((issue) => {
              const unread = isUnread(issue);
              const selected = activeId === issue.id;
              return (
                <div
                  key={issue.id}
                  onClick={() => setSelectedId(issue.id)}
                  className={`group px-3.5 py-2.5 cursor-pointer transition-colors flex items-start gap-2.5 ${
                    selected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="relative mt-0.5 shrink-0">
                    <UserAvatar user={issue.user} size={22} />
                    {unread && (
                      <span className="absolute -left-1 -top-0.5 w-2 h-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-canvas)]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[11px] text-[var(--text-muted)] truncate">
                        {issue.repoFullName.split('/')[1]} #{issue.number}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                        {formatRelativeDate(issue.updated_at)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <StatusIcon status={getIssueWorkflowStatus(issue)} size={12} className="shrink-0" />
                      <span
                        className={`text-[12.5px] truncate ${
                          unread ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {issue.title}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                      {issue.commentsCount > 0
                        ? `${issue.commentsCount} comment${issue.commentsCount === 1 ? '' : 's'} · updated by ${issue.user.login}`
                        : `Opened by ${issue.user.login}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => void handleDismiss(issue.id, e)}
                    title="Dismiss from inbox"
                    className="opacity-0 group-hover:opacity-100 w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Embedded Issue Detail */}
      <div className="flex-1 min-w-0 flex">
        {activeId ? (
          <IssueDetailView
            issueId={activeId}
            orderedIssueIds={inboxItems.map((i) => i.id)}
            onBack={() => setSelectedId(null)}
            onOpenIssue={(id) => setSelectedId(id)}
            labels={labels}
            milestones={milestones}
            collaborators={collaborators}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-[var(--text-muted)] text-[13px]">
            Select an item to triage
          </div>
        )}
      </div>
    </div>
  );
};
