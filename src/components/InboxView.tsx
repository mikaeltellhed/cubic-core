import React, { useEffect, useMemo, useState } from 'react';
import { CheckCheck, Inbox as InboxIcon, RefreshCw, Trash2 } from 'lucide-react';
import { db } from '../db/database';
import { syncEngine, type SyncRuntimeState } from '../services/syncEngine';
import type {
  GitHubIssue,
  GitHubIssueFieldDef,
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubUser,
  RateBudgetRecord,
  ReadStateRecord,
} from '../types/github';
import { getIssueNativeState, NATIVE_STATE_META } from '../utils/priority';
import { formatRelativeDate } from '../utils/time';
import { StatusIcon, UserAvatar } from './Icons';
import { IssueDetailView } from './IssueDetailView';

interface InboxViewProps {
  issues: GitHubIssue[];
  readStates: ReadStateRecord[];
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueTypes?: GitHubIssueType[];
  issueFields?: GitHubIssueFieldDef[];
  projects?: GitHubProject[];
  projectItems?: GitHubProjectItem[];
  onOpenProject?: (projectId: string) => void;
  onOpenPullRequest?: (prId: string) => void;
  collaborators: GitHubUser[];
  syncRuntime?: SyncRuntimeState;
  livePollingEnabled?: boolean;
  rateBudgets?: RateBudgetRecord[];
  onOpenSyncSettings?: () => void;
}

export const InboxView: React.FC<InboxViewProps> = ({
  issues,
  readStates,
  labels,
  milestones,
  issueTypes = [],
  issueFields = [],
  projects = [],
  projectItems = [],
  onOpenProject,
  onOpenPullRequest,
  collaborators,
  syncRuntime,
  livePollingEnabled = true,
  rateBudgets = [],
  onOpenSyncSettings,
}) => {
  const [refreshing, setRefreshing] = useState(false);

  // Quietly check all repos via 1-point GraphQL heartbeat when opening Inbox
  useEffect(() => {
    if (livePollingEnabled) {
      void syncEngine.pollBackgroundReposHeartbeat(new Set());
    }
  }, [livePollingEnabled]);
  const readMap = useMemo(() => new Map(readStates.map((r) => [r.issueKey, r])), [readStates]);

  const inboxItems = useMemo(() => {
    return issues
      .filter((i) => {
        const rec = readMap.get(i.id);
        // Re-surface dismissed items when new remote activity arrives after dismissal
        if (rec?.dismissed && i.updated_at <= rec.lastReadAt) return false;
        return true;
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 40);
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
    // Mark all currently unread issues in scope so Sidebar badge drops cleanly to 0
    const unreadTargets = issues.filter((i) => {
      const rec = readMap.get(i.id);
      if (rec?.dismissed && i.updated_at <= rec.lastReadAt) return false;
      return !rec || i.updated_at > rec.lastReadAt;
    });
    if (unreadTargets.length === 0) return;
    await db.readState.bulkPut(
      unreadTargets.map((i) => ({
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
      {/* Left Inbox Stream (Screenshot 1 craft) */}
      <div className="w-[348px] shrink-0 border-r border-[var(--border-subtle)] flex flex-col h-full">
        <header className="h-[46px] px-4 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <h1 className="text-[14px] font-semibold text-[var(--text-primary)] tracking-[-0.015em]">Inbox</h1>
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{inboxItems.length}</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={async () => {
                setRefreshing(true);
                try {
                  await syncEngine.pollBackgroundReposHeartbeat(new Set());
                } finally {
                  setRefreshing(false);
                }
              }}
              title="Refresh inbox"
              aria-label="Refresh inbox"
              className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-fg)]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => void handleMarkAllRead()}
              title="Mark all as read"
              className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <CheckCheck className="w-4 h-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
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
                  className={`group px-2.5 py-2.5 rounded-[8px] cursor-pointer transition-colors flex items-center gap-3 ${
                    selected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <UserAvatar user={issue.user} size={30} />

                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {unread && <span className="w-[6px] h-[6px] rounded-full bg-[var(--accent)] shrink-0" />}
                      <span
                        className={`text-[13px] truncate ${
                          unread ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <span className="font-mono-tabular text-[var(--text-muted)] mr-1.5">
                          #{issue.number}
                        </span>
                        {issue.title}
                      </span>
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] truncate">
                      {issue.commentsCount > 0
                        ? `${issue.user.name ?? issue.user.login} · ${issue.commentsCount} comment${issue.commentsCount === 1 ? '' : 's'}`
                        : `Opened by ${issue.user.name ?? issue.user.login}`}
                    </div>
                  </div>

                  {/* Right Stacked Status + Timestamp (or hover Dismiss) */}
                  <div className="flex flex-col items-end justify-center gap-1 shrink-0 min-w-[30px]">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => void handleDismiss(issue.id, e)}
                        title="Archive from inbox"
                        className="hidden group-hover:flex w-5 h-5 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                      <span className="group-hover:hidden">
                        <StatusIcon status={NATIVE_STATE_META[getIssueNativeState(issue)].iconKind} size={14} />
                      </span>
                    </div>
                    <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                      {formatRelativeDate(issue.updated_at)}
                    </span>
                  </div>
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
            issueTypes={issueTypes}
            issueFields={issueFields}
            projects={projects}
            projectItems={projectItems}
            onOpenProject={onOpenProject}
            onOpenPullRequest={onOpenPullRequest}
            collaborators={collaborators}
            syncRuntime={syncRuntime}
            livePollingEnabled={livePollingEnabled}
            rateBudgets={rateBudgets}
            onOpenSyncSettings={onOpenSyncSettings}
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
