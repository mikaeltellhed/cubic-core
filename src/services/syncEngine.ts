import { db, getSettings, updateSettings } from '../db/database';
import type {
  GitHubAccountOwner,
  GitHubComment,
  GitHubIssue,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubProjectItem,
  GitHubUser,
  IssueState,
  IssueStateReason,
  LockReason,
  MutationOp,
  MutationRecord,
  PriorityLevel,
  ProjectFieldDef,
  ReactionContent,
  RepoRecord,
  WorkflowStatus,
} from '../types/github';
import { emptyReactions } from '../types/github';
import {
  applyPriorityToLabels,
  applyWorkflowStatusToIssue,
  PRIORITY_META,
  WORKFLOW_STATUS_META,
} from '../utils/priority';
import { ensureFreshToken } from './authSession';
import {
  githubApi,
  GitHubApiError,
  mapRawComment,
  mapRawIssue,
  mapRawLabel,
  mapRawMilestone,
  mapRawTimelineEvent,
} from './githubApi';
import { githubGraphql, GitHubGraphqlError } from './githubGraphql';

type SyncListener = (state: SyncRuntimeState) => void;
type RemapListener = (oldId: string, newId: string) => void;

export interface SyncRuntimeState {
  isSyncing: boolean;
  isFlushing: boolean;
  projectsSyncing: boolean;
  projectsAccessError: 'insufficient_scopes' | 'unauthenticated' | 'error' | null;
  projectsErrorMessage: string | null;
  lastError: string | null;
  lastActivityAt: number;
}

class SyncEngine {
  private listeners = new Set<SyncListener>();
  private remapListeners = new Set<RemapListener>();
  private projectRemapListeners = new Set<RemapListener>();
  private state: SyncRuntimeState = {
    isSyncing: false,
    isFlushing: false,
    projectsSyncing: false,
    projectsAccessError: null,
    projectsErrorMessage: null,
    lastError: null,
    lastActivityAt: Date.now(),
  };
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private prefetchedInFlight = new Set<string>();
  private subIssuesInFlight = new Set<string>();
  private projectItemsInFlight = new Set<string>();
  private tempCounter = -1;
  private lastMutationTs = 0;

  private nextMutationCreatedAt(): string {
    this.lastMutationTs = Math.max(Date.now(), this.lastMutationTs + 1);
    return new Date(this.lastMutationTs).toISOString();
  }

  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  onIssueRemapped(listener: RemapListener): () => void {
    this.remapListeners.add(listener);
    return () => this.remapListeners.delete(listener);
  }

  onProjectRemapped(listener: RemapListener): () => void {
    this.projectRemapListeners.add(listener);
    return () => this.projectRemapListeners.delete(listener);
  }

  private emitRemap(oldId: string, newId: string) {
    for (const l of this.remapListeners) l(oldId, newId);
  }

  private emitProjectRemap(oldId: string, newId: string) {
    for (const l of this.projectRemapListeners) l(oldId, newId);
  }

  private emit(patch: Partial<SyncRuntimeState>) {
    this.state = { ...this.state, ...patch, lastActivityAt: Date.now() };
    for (const l of this.listeners) l(this.state);
  }

  getState(): SyncRuntimeState {
    return this.state;
  }

  private nextTempNumber(): number {
    this.tempCounter -= 1;
    return this.tempCounter;
  }

  private makeId(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private async getCurrentActor(): Promise<GitHubUser> {
    const settings = await getSettings();
    return (
      settings.viewer ?? {
        id: 0,
        login: 'you',
        avatar_url: '',
        html_url: 'https://github.com',
      }
    );
  }

  /** Enqueue a persistent mutation in IndexedDB and schedule immediate background flush */
  private async enqueueMutation(params: {
    repoFullName: string;
    entityType: MutationRecord['entityType'];
    entityKey: string;
    op: MutationOp;
    payload: Record<string, unknown>;
    description: string;
    coalesce?: boolean;
  }): Promise<void> {
    const settings = await getSettings();
    const actorId = settings.viewer?.id;

    if (params.coalesce && params.op === 'update_issue') {
      const existing = await db.mutations
        .where('entityKey')
        .equals(params.entityKey)
        .filter((m) => m.op === 'update_issue' && m.status === 'pending' && m.actorId === actorId)
        .first();
      if (existing) {
        await db.mutations.update(existing.id, {
          payload: { ...existing.payload, ...params.payload },
          description: params.description,
          createdAt: new Date().toISOString(),
        });
        this.scheduleFlush(180);
        return;
      }
    }

    const record: MutationRecord = {
      id: this.makeId('mut'),
      actorId,
      repoFullName: params.repoFullName,
      entityType: params.entityType,
      entityKey: params.entityKey,
      op: params.op,
      payload: params.payload,
      description: params.description,
      status: 'pending',
      retries: 0,
      createdAt: this.nextMutationCreatedAt(),
    };
    await db.mutations.put(record);
    this.scheduleFlush(120);
  }

  scheduleFlush(delayMs = 150) {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushMutations();
    }, delayMs);
  }

  // ==================== LOCAL-FIRST OPTIMISTIC MUTATIONS ====================

  private async adjustParentSummaryLocal(
    parentIssueKey: string,
    opts: { deltaTotal?: number; deltaCompleted?: number; exactFromCache?: boolean }
  ): Promise<void> {
    const parent = await db.issues.get(parentIssueKey);
    if (!parent) return;

    const cachedChildren = await db.issues
      .where('parentIssueKey')
      .equals(parentIssueKey)
      .toArray();

    let total: number;
    let completed: number;

    const prevTotal = parent.subIssuesSummary?.total ?? 0;
    const prevCompleted = parent.subIssuesSummary?.completed ?? 0;

    if (opts.exactFromCache || parent.subIssuesLoadedAt || cachedChildren.length >= Math.max(prevTotal, 1)) {
      total = cachedChildren.length;
      completed = cachedChildren.filter((c) => c.state === 'closed').length;
    } else {
      total = Math.max(0, prevTotal + (opts.deltaTotal ?? 0));
      completed = Math.max(0, Math.min(total, prevCompleted + (opts.deltaCompleted ?? 0)));
    }

    const percentCompleted = total > 0 ? Math.round((completed / total) * 100) : 0;
    await db.issues.update(parentIssueKey, {
      subIssuesSummary: { total, completed, percentCompleted },
    });
  }

  async createIssueLocal(input: {
    repoFullName: string;
    title: string;
    body: string;
    labels?: string[];
    assignees?: GitHubUser[];
    milestoneNumber?: number | null;
    priority?: PriorityLevel;
    status?: WorkflowStatus;
    parentIssueKey?: string | null;
    projectId?: string | null;
    projectStatusOptionId?: string | null;
    projectStatusValue?: string | null;
  }): Promise<GitHubIssue> {
    const actor = await this.getCurrentActor();
    const now = new Date().toISOString();
    const tempNumber = this.nextTempNumber();

    let finalLabels = [...(input.labels ?? [])];
    if (input.priority && input.priority > 0) {
      finalLabels = applyPriorityToLabels(finalLabels, input.priority);
    }
    let state: IssueState = 'open';
    let state_reason: IssueStateReason = null;
    if (input.status) {
      const mapped = applyWorkflowStatusToIssue(finalLabels, input.status);
      finalLabels = mapped.labels;
      state = mapped.state;
      state_reason = mapped.state_reason;
    }

    let parentIssueNumber: number | null = null;
    if (input.parentIssueKey) {
      const parent = await db.issues.get(input.parentIssueKey);
      parentIssueNumber = parent?.number ?? null;
    }

    const issue: GitHubIssue = {
      id: `${input.repoFullName}#${tempNumber}`,
      repoFullName: input.repoFullName,
      number: tempNumber,
      title: input.title.trim(),
      body: input.body,
      state,
      state_reason,
      locked: false,
      active_lock_reason: null,
      user: actor,
      assignees: input.assignees ?? [],
      labels: finalLabels,
      milestoneNumber: input.milestoneNumber ?? null,
      parentIssueKey: input.parentIssueKey ?? null,
      parentIssueNumber,
      commentsCount: 0,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      closed_at: state === 'closed' ? now : null,
      html_url: `https://github.com/${input.repoFullName}/issues`,
      commentsLoadedAt: now,
      timelineLoadedAt: now,
      syncStatus: 'pending',
      localUpdatedAt: now,
    };

    await db.issues.put(issue);

    if (input.parentIssueKey) {
      await this.adjustParentSummaryLocal(input.parentIssueKey, {
        deltaTotal: 1,
        deltaCompleted: state === 'closed' ? 1 : 0,
      });
    }

    await this.enqueueMutation({
      repoFullName: input.repoFullName,
      entityType: 'issue',
      entityKey: issue.id,
      op: 'create_issue',
      payload: {
        tempId: issue.id,
        title: issue.title,
        body: issue.body,
        labels: issue.labels,
        assignees: issue.assignees.map((a) => a.login),
        milestone: issue.milestoneNumber,
        state: issue.state,
        state_reason: issue.state_reason,
        parentIssueKey: input.parentIssueKey ?? null,
      },
      description: input.parentIssueKey
        ? `Create sub-issue "${issue.title.slice(0, 38)}"`
        : `Create issue "${issue.title.slice(0, 42)}"`,
    });

    if (input.projectId) {
      await this.addIssueToProjectLocal(input.projectId, issue.id, {
        statusOptionId: input.projectStatusOptionId ?? null,
        statusValue: input.projectStatusValue ?? null,
      });
    }

    return issue;
  }

  async createSubIssueLocal(
    parentIssueId: string,
    draft: {
      title: string;
      body?: string;
      repoFullName?: string;
      labels?: string[];
      assignees?: GitHubUser[];
      priority?: PriorityLevel;
      status?: WorkflowStatus;
    }
  ): Promise<GitHubIssue | null> {
    const parent = await db.issues.get(parentIssueId);
    if (!parent) return null;
    return this.createIssueLocal({
      repoFullName: draft.repoFullName ?? parent.repoFullName,
      title: draft.title,
      body: draft.body ?? '',
      labels: draft.labels,
      assignees: draft.assignees,
      priority: draft.priority,
      status: draft.status ?? 'todo',
      parentIssueKey: parent.id,
    });
  }

  async attachSubIssueLocal(parentIssueId: string, childIssueId: string): Promise<void> {
    if (parentIssueId === childIssueId) return;
    const [parent, child] = await Promise.all([db.issues.get(parentIssueId), db.issues.get(childIssueId)]);
    if (!parent || !child) return;
    if (child.parentIssueKey === parentIssueId) return;
    // Prevent direct cycle (child is already parent of parent)
    if (parent.parentIssueKey === childIssueId) return;

    const prevParentKey = child.parentIssueKey;
    const now = new Date().toISOString();

    await db.issues.update(childIssueId, {
      parentIssueKey: parent.id,
      parentIssueNumber: parent.number,
      localUpdatedAt: now,
      syncStatus: 'pending',
    });

    if (prevParentKey) {
      await this.adjustParentSummaryLocal(prevParentKey, {
        deltaTotal: -1,
        deltaCompleted: child.state === 'closed' ? -1 : 0,
      });
    }
    await this.adjustParentSummaryLocal(parent.id, {
      deltaTotal: 1,
      deltaCompleted: child.state === 'closed' ? 1 : 0,
    });

    await this.enqueueMutation({
      repoFullName: parent.repoFullName,
      entityType: 'sub_issue',
      entityKey: `${parent.id}->${child.id}`,
      op: 'add_sub_issue',
      payload: {
        parentIssueKey: parent.id,
        parentIssueNumber: parent.number,
        childIssueKey: child.id,
        childGithubId: child.githubId,
      },
      description: `Add #${child.number > 0 ? child.number : 'NEW'} as sub-issue of #${parent.number > 0 ? parent.number : 'NEW'}`,
    });
  }

  async detachSubIssueLocal(parentIssueId: string, childIssueId: string): Promise<void> {
    const [parent, child] = await Promise.all([db.issues.get(parentIssueId), db.issues.get(childIssueId)]);
    if (!parent || !child) return;

    const now = new Date().toISOString();
    await db.issues.update(childIssueId, {
      parentIssueKey: null,
      parentIssueNumber: null,
      localUpdatedAt: now,
      syncStatus: 'pending',
    });

    await this.adjustParentSummaryLocal(parent.id, {
      deltaTotal: -1,
      deltaCompleted: child.state === 'closed' ? -1 : 0,
    });

    await this.enqueueMutation({
      repoFullName: parent.repoFullName,
      entityType: 'sub_issue',
      entityKey: `${parent.id}-x-${child.id}`,
      op: 'remove_sub_issue',
      payload: {
        parentIssueKey: parent.id,
        parentIssueNumber: parent.number,
        childIssueKey: child.id,
        childGithubId: child.githubId,
      },
      description: `Remove #${child.number > 0 ? child.number : 'NEW'} from #${parent.number > 0 ? parent.number : 'NEW'}`,
    });
  }

  async updateIssueLocal(
    issueId: string,
    patch: {
      title?: string;
      body?: string;
      state?: IssueState;
      state_reason?: IssueStateReason;
      workflowStatus?: WorkflowStatus;
      priority?: PriorityLevel;
      labels?: string[];
      assignees?: GitHubUser[];
      milestoneNumber?: number | null;
    }
  ): Promise<GitHubIssue | null> {
    const current = await db.issues.get(issueId);
    if (!current) return null;

    const now = new Date().toISOString();
    const actor = await this.getCurrentActor();
    let nextLabels = patch.labels !== undefined ? [...patch.labels] : [...current.labels];
    let nextState = patch.state ?? current.state;
    let nextReason = patch.state_reason !== undefined ? patch.state_reason : current.state_reason;

    if (patch.priority !== undefined) {
      nextLabels = applyPriorityToLabels(nextLabels, patch.priority);
    }
    if (patch.workflowStatus !== undefined) {
      const mapped = applyWorkflowStatusToIssue(nextLabels, patch.workflowStatus);
      nextLabels = mapped.labels;
      nextState = mapped.state;
      nextReason = mapped.state_reason;
    }

    const updated: GitHubIssue = {
      ...current,
      title: patch.title !== undefined ? patch.title : current.title,
      body: patch.body !== undefined ? patch.body : current.body,
      state: nextState,
      state_reason: nextReason,
      labels: nextLabels,
      assignees: patch.assignees !== undefined ? patch.assignees : current.assignees,
      milestoneNumber: patch.milestoneNumber !== undefined ? patch.milestoneNumber : current.milestoneNumber,
      closed_at: nextState === 'closed' ? current.closed_at ?? now : null,
      updated_at: now,
      localUpdatedAt: now,
      syncStatus: 'pending',
    };

    await db.issues.put(updated);

    // Immediately recompute parent sub-issue progress if this child toggled between open & closed
    if (nextState !== current.state && updated.parentIssueKey) {
      await this.adjustParentSummaryLocal(updated.parentIssueKey, {
        deltaCompleted: nextState === 'closed' ? 1 : -1,
      });
    }

    // Record local optimistic timeline event for key state changes
    if (nextState !== current.state) {
      await db.timeline.put({
        id: this.makeId(`${issueId}#ev`),
        repoFullName: current.repoFullName,
        issueKey: issueId,
        event: nextState === 'closed' ? 'closed' : 'reopened',
        actor,
        created_at: now,
        state_reason: nextReason,
      });
    }

    const apiPayload: Record<string, unknown> = {};
    const changes: string[] = [];
    if (patch.title !== undefined && patch.title !== current.title) {
      apiPayload.title = updated.title;
      changes.push('title');
    }
    if (patch.body !== undefined && patch.body !== current.body) {
      apiPayload.body = updated.body;
      changes.push('description');
    }
    if (nextState !== current.state || nextReason !== current.state_reason) {
      apiPayload.state = updated.state;
      if (updated.state_reason) apiPayload.state_reason = updated.state_reason;
      changes.push(patch.workflowStatus ? `status → ${WORKFLOW_STATUS_META[patch.workflowStatus].label}` : `state → ${updated.state}`);
    }
    if (
      patch.labels !== undefined ||
      patch.priority !== undefined ||
      patch.workflowStatus !== undefined
    ) {
      apiPayload.labels = updated.labels;
      if (patch.priority !== undefined) {
        changes.push(`priority → ${PRIORITY_META[patch.priority].label}`);
      } else if (patch.labels !== undefined) {
        changes.push('labels');
      }
    }
    if (patch.assignees !== undefined) {
      apiPayload.assignees = updated.assignees.map((a) => a.login);
      changes.push('assignees');
    }
    if (patch.milestoneNumber !== undefined) {
      apiPayload.milestone = updated.milestoneNumber;
      changes.push('milestone');
    }

    if (Object.keys(apiPayload).length > 0) {
      await this.enqueueMutation({
        repoFullName: current.repoFullName,
        entityType: 'issue',
        entityKey: issueId,
        op: 'update_issue',
        payload: { issueNumber: current.number, ...apiPayload },
        description: `Update #${current.number > 0 ? current.number : 'NEW'} (${changes.join(', ')})`,
        coalesce: true,
      });
    }

    return updated;
  }

  async bulkUpdateIssuesLocal(
    issueIds: string[],
    patch: Parameters<SyncEngine['updateIssueLocal']>[1]
  ): Promise<void> {
    for (const id of issueIds) {
      await this.updateIssueLocal(id, patch);
    }
  }

  async toggleIssueLockLocal(issueId: string, lock: boolean, reason?: LockReason): Promise<void> {
    const current = await db.issues.get(issueId);
    if (!current) return;
    const now = new Date().toISOString();
    const actor = await this.getCurrentActor();

    await db.issues.put({
      ...current,
      locked: lock,
      active_lock_reason: lock ? reason ?? 'resolved' : null,
      updated_at: now,
      localUpdatedAt: now,
      syncStatus: 'pending',
    });

    await db.timeline.put({
      id: this.makeId(`${issueId}#ev`),
      repoFullName: current.repoFullName,
      issueKey: issueId,
      event: lock ? 'locked' : 'unlocked',
      actor,
      created_at: now,
      lock_reason: lock ? reason ?? 'resolved' : null,
    });

    await this.enqueueMutation({
      repoFullName: current.repoFullName,
      entityType: 'issue',
      entityKey: issueId,
      op: lock ? 'lock_issue' : 'unlock_issue',
      payload: { issueNumber: current.number, lock_reason: reason },
      description: `${lock ? 'Lock' : 'Unlock'} #${current.number}`,
    });
  }

  async createCommentLocal(issueId: string, body: string): Promise<GitHubComment | null> {
    const issue = await db.issues.get(issueId);
    if (!issue) return null;
    const actor = await this.getCurrentActor();
    const now = new Date().toISOString();
    const commentId = this.makeId(`${issueId}#c-temp`);

    const comment: GitHubComment = {
      id: commentId,
      repoFullName: issue.repoFullName,
      issueKey: issueId,
      issueNumber: issue.number,
      user: actor,
      body,
      reactions: emptyReactions(),
      created_at: now,
      updated_at: now,
      html_url: issue.html_url,
      syncStatus: 'pending',
    };

    await db.transaction('rw', [db.comments, db.issues], async () => {
      await db.comments.put(comment);
      await db.issues.update(issueId, {
        commentsCount: issue.commentsCount + 1,
        updated_at: now,
        localUpdatedAt: now,
      });
    });

    await this.enqueueMutation({
      repoFullName: issue.repoFullName,
      entityType: 'comment',
      entityKey: commentId,
      op: 'create_comment',
      payload: { tempCommentId: commentId, issueKey: issueId, issueNumber: issue.number, body },
      description: `Comment on #${issue.number > 0 ? issue.number : 'NEW'}`,
    });
    return comment;
  }

  async updateCommentLocal(commentId: string, body: string): Promise<void> {
    const comment = await db.comments.get(commentId);
    if (!comment) return;
    const now = new Date().toISOString();
    await db.comments.update(commentId, { body, updated_at: now, syncStatus: 'pending' });
    await this.enqueueMutation({
      repoFullName: comment.repoFullName,
      entityType: 'comment',
      entityKey: commentId,
      op: 'update_comment',
      payload: { commentId, githubCommentId: comment.githubId, body },
      description: `Edit comment on #${comment.issueNumber}`,
    });
  }

  async deleteCommentLocal(commentId: string): Promise<void> {
    const comment = await db.comments.get(commentId);
    if (!comment) return;
    const issue = await db.issues.get(comment.issueKey);
    await db.transaction('rw', [db.comments, db.issues], async () => {
      await db.comments.delete(commentId);
      if (issue) {
        await db.issues.update(issue.id, {
          commentsCount: Math.max(0, issue.commentsCount - 1),
        });
      }
    });
    if (comment.githubId) {
      await this.enqueueMutation({
        repoFullName: comment.repoFullName,
        entityType: 'comment',
        entityKey: commentId,
        op: 'delete_comment',
        payload: { githubCommentId: comment.githubId },
        description: `Delete comment on #${comment.issueNumber}`,
      });
    }
  }

  async toggleIssueReactionLocal(issueId: string, content: ReactionContent): Promise<void> {
    const issue = await db.issues.get(issueId);
    if (!issue) return;

    const alreadyReacted = issue.reactions.viewerReactions.includes(content);
    const nextCount = Math.max(0, (issue.reactions[content] ?? 0) + (alreadyReacted ? -1 : 1));
    const nextViewer = alreadyReacted
      ? issue.reactions.viewerReactions.filter((r) => r !== content)
      : [...issue.reactions.viewerReactions, content];

    const nextReactions = {
      ...issue.reactions,
      [content]: nextCount,
      total_count: Math.max(0, issue.reactions.total_count + (alreadyReacted ? -1 : 1)),
      viewerReactions: nextViewer,
    };

    await db.issues.update(issueId, { reactions: nextReactions });
    await this.enqueueMutation({
      repoFullName: issue.repoFullName,
      entityType: 'reaction',
      entityKey: issueId,
      op: 'toggle_issue_reaction',
      payload: {
        issueKey: issueId,
        issueNumber: issue.number,
        content,
        remove: alreadyReacted,
        reactionId: issue.reactions.viewerReactionIds?.[content],
      },
      description: `${alreadyReacted ? 'Remove' : 'Add'} ${content} reaction on #${issue.number}`,
    });
  }

  async toggleCommentReactionLocal(commentId: string, content: ReactionContent): Promise<void> {
    const comment = await db.comments.get(commentId);
    if (!comment) return;

    const alreadyReacted = comment.reactions.viewerReactions.includes(content);
    const nextCount = Math.max(0, (comment.reactions[content] ?? 0) + (alreadyReacted ? -1 : 1));
    const nextViewer = alreadyReacted
      ? comment.reactions.viewerReactions.filter((r) => r !== content)
      : [...comment.reactions.viewerReactions, content];

    await db.comments.update(commentId, {
      reactions: {
        ...comment.reactions,
        [content]: nextCount,
        total_count: Math.max(0, comment.reactions.total_count + (alreadyReacted ? -1 : 1)),
        viewerReactions: nextViewer,
      },
    });

    await this.enqueueMutation({
      repoFullName: comment.repoFullName,
      entityType: 'reaction',
      entityKey: commentId,
      op: 'toggle_comment_reaction',
      payload: {
        commentId,
        githubCommentId: comment.githubId,
        content,
        remove: alreadyReacted,
        reactionId: comment.reactions.viewerReactionIds?.[content],
      },
      description: `${alreadyReacted ? 'Remove' : 'Add'} reaction on comment`,
    });
  }

  async createLabelLocal(input: {
    repoFullName: string;
    name: string;
    color: string;
    description: string;
  }): Promise<GitHubLabel> {
    const cleanColor = input.color.replace(/^#/, '') || '6e7bf2';
    const label: GitHubLabel = {
      id: `${input.repoFullName}::${input.name.trim().toLowerCase()}`,
      repoFullName: input.repoFullName,
      name: input.name.trim(),
      color: cleanColor,
      description: input.description.trim(),
      syncStatus: 'pending',
    };
    await db.labels.put(label);
    await this.enqueueMutation({
      repoFullName: input.repoFullName,
      entityType: 'label',
      entityKey: label.id,
      op: 'create_label',
      payload: { name: label.name, color: label.color, description: label.description },
      description: `Create label "${label.name}"`,
    });
    return label;
  }

  async updateLabelLocal(
    labelId: string,
    patch: { name: string; color: string; description: string }
  ): Promise<void> {
    const existing = await db.labels.get(labelId);
    if (!existing) return;
    const cleanColor = patch.color.replace(/^#/, '');
    const newId = `${existing.repoFullName}::${patch.name.trim().toLowerCase()}`;
    const updated: GitHubLabel = {
      ...existing,
      id: newId,
      name: patch.name.trim(),
      color: cleanColor,
      description: patch.description.trim(),
      syncStatus: 'pending',
    };
    await db.transaction('rw', [db.labels, db.issues], async () => {
      if (newId !== labelId) {
        await db.labels.delete(labelId);
        // Rename label across cached issues in this repo
        const repoIssues = await db.issues.where('repoFullName').equals(existing.repoFullName).toArray();
        for (const issue of repoIssues) {
          if (issue.labels.includes(existing.name)) {
            await db.issues.update(issue.id, {
              labels: issue.labels.map((l) => (l === existing.name ? updated.name : l)),
            });
          }
        }
      }
      await db.labels.put(updated);
    });
    await this.enqueueMutation({
      repoFullName: existing.repoFullName,
      entityType: 'label',
      entityKey: newId,
      op: 'update_label',
      payload: {
        currentName: existing.name,
        new_name: updated.name,
        color: updated.color,
        description: updated.description,
      },
      description: `Update label "${updated.name}"`,
    });
  }

  async deleteLabelLocal(labelId: string): Promise<void> {
    const existing = await db.labels.get(labelId);
    if (!existing) return;
    await db.transaction('rw', [db.labels, db.issues], async () => {
      await db.labels.delete(labelId);
      const repoIssues = await db.issues.where('repoFullName').equals(existing.repoFullName).toArray();
      for (const issue of repoIssues) {
        if (issue.labels.includes(existing.name)) {
          await db.issues.update(issue.id, {
            labels: issue.labels.filter((l) => l !== existing.name),
          });
        }
      }
    });
    await this.enqueueMutation({
      repoFullName: existing.repoFullName,
      entityType: 'label',
      entityKey: labelId,
      op: 'delete_label',
      payload: { name: existing.name },
      description: `Delete label "${existing.name}"`,
    });
  }

  async createMilestoneLocal(input: {
    repoFullName: string;
    title: string;
    description: string;
    due_on: string | null;
  }): Promise<GitHubMilestone> {
    const existing = await db.milestones.where('repoFullName').equals(input.repoFullName).toArray();
    const maxNum = existing.reduce((m, item) => Math.max(m, item.number), 0);
    const num = maxNum + 1;
    const now = new Date().toISOString();
    const ms: GitHubMilestone = {
      id: `${input.repoFullName}::m::${num}`,
      repoFullName: input.repoFullName,
      number: num,
      title: input.title.trim(),
      description: input.description.trim(),
      state: 'open',
      open_issues: 0,
      closed_issues: 0,
      due_on: input.due_on,
      created_at: now,
      updated_at: now,
      html_url: `https://github.com/${input.repoFullName}/milestone/${num}`,
      syncStatus: 'pending',
    };
    await db.milestones.put(ms);
    await this.enqueueMutation({
      repoFullName: input.repoFullName,
      entityType: 'milestone',
      entityKey: ms.id,
      op: 'create_milestone',
      payload: {
        tempId: ms.id,
        title: ms.title,
        description: ms.description,
        due_on: ms.due_on,
      },
      description: `Create milestone "${ms.title}"`,
    });
    return ms;
  }

  async updateMilestoneLocal(
    milestoneId: string,
    patch: { title?: string; description?: string; due_on?: string | null; state?: 'open' | 'closed' }
  ): Promise<void> {
    const ms = await db.milestones.get(milestoneId);
    if (!ms) return;
    const updated: GitHubMilestone = {
      ...ms,
      ...patch,
      updated_at: new Date().toISOString(),
      syncStatus: 'pending',
    };
    await db.milestones.put(updated);
    await this.enqueueMutation({
      repoFullName: ms.repoFullName,
      entityType: 'milestone',
      entityKey: milestoneId,
      op: 'update_milestone',
      payload: { number: ms.number, ...patch },
      description: `Update milestone "${updated.title}"`,
    });
  }

  async deleteMilestoneLocal(milestoneId: string): Promise<void> {
    const ms = await db.milestones.get(milestoneId);
    if (!ms) return;
    await db.transaction('rw', [db.milestones, db.issues], async () => {
      await db.milestones.delete(milestoneId);
      const repoIssues = await db.issues
        .where('repoFullName')
        .equals(ms.repoFullName)
        .filter((i) => i.milestoneNumber === ms.number)
        .toArray();
      for (const issue of repoIssues) {
        await db.issues.update(issue.id, { milestoneNumber: null });
      }
    });
    await this.enqueueMutation({
      repoFullName: ms.repoFullName,
      entityType: 'milestone',
      entityKey: milestoneId,
      op: 'delete_milestone',
      payload: { number: ms.number },
      description: `Delete milestone "${ms.title}"`,
    });
  }

  // ==================== PROJECTS V2 LOCAL-FIRST MUTATIONS ====================

  async createProjectLocal(input: {
    title: string;
    shortDescription?: string;
    ownerLogin?: string;
    ownerType?: 'Organization' | 'User';
    ownerId?: string;
  }): Promise<GitHubProject> {
    const settings = await getSettings();
    const now = new Date().toISOString();
    const tempId = this.makeId('temp-proj');
    const ownerLogin = input.ownerLogin?.trim() || settings.viewer?.login || 'workspace';
    const ownerType = input.ownerType ?? 'User';

    const defaultFields: ProjectFieldDef[] = [
      {
        id: `${tempId}-status`,
        name: 'Status',
        dataType: 'SINGLE_SELECT',
        options: [
          { id: `${tempId}-opt-todo`, name: 'Todo', color: 'GREEN' },
          { id: `${tempId}-opt-progress`, name: 'In Progress', color: 'YELLOW' },
          { id: `${tempId}-opt-done`, name: 'Done', color: 'PURPLE' },
        ],
      },
    ];

    const project: GitHubProject = {
      id: tempId,
      number: 0,
      ownerLogin,
      ownerType,
      ownerId: input.ownerId ?? '',
      ownerAvatarUrl: settings.viewer?.avatar_url,
      title: input.title.trim(),
      shortDescription: input.shortDescription?.trim() ?? '',
      readme: '',
      closed: false,
      url: `https://github.com/${ownerType === 'Organization' ? 'orgs' : 'users'}/${ownerLogin}/projects`,
      fields: defaultFields,
      totalItemsCount: 0,
      updatedAt: now,
      lastSyncedAt: now,
      syncStatus: 'pending',
    };

    await db.projects.put(project);
    await this.enqueueMutation({
      repoFullName: '__projects__',
      entityType: 'project',
      entityKey: project.id,
      op: 'create_project',
      payload: {
        tempProjectId: project.id,
        title: project.title,
        shortDescription: project.shortDescription,
        ownerLogin: project.ownerLogin,
        ownerId: project.ownerId,
      },
      description: `Create project "${project.title.slice(0, 40)}"`,
    });
    return project;
  }

  async updateProjectLocal(
    projectId: string,
    patch: { title?: string; shortDescription?: string; readme?: string; closed?: boolean }
  ): Promise<GitHubProject | null> {
    const existing = await db.projects.get(projectId);
    if (!existing) return null;

    const updated: GitHubProject = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
      syncStatus: 'pending',
    };
    await db.projects.put(updated);

    await this.enqueueMutation({
      repoFullName: '__projects__',
      entityType: 'project',
      entityKey: projectId,
      op: 'update_project',
      payload: { projectId, ...patch },
      description: `Update project "${updated.title.slice(0, 40)}"`,
    });
    return updated;
  }

  async addIssueToProjectLocal(
    projectId: string,
    issueId: string,
    options: { statusOptionId?: string | null; statusValue?: string | null } = {}
  ): Promise<GitHubProjectItem | null> {
    const [project, issue] = await Promise.all([db.projects.get(projectId), db.issues.get(issueId)]);
    if (!project || !issue) return null;

    const existing = await db.projectItems
      .where('[projectId+issueKey]')
      .equals([projectId, issue.id])
      .first();

    const statusField = project.fields.find(
      (f) => f.dataType === 'SINGLE_SELECT' && f.name.toLowerCase() === 'status'
    );

    if (existing) {
      if (options.statusOptionId && statusField) {
        await this.updateProjectItemFieldLocal(projectId, existing.id, statusField, {
          singleSelectOptionId: options.statusOptionId,
          displayValue: options.statusValue ?? undefined,
        });
      }
      return existing;
    }

    const now = new Date().toISOString();
    const itemId = this.makeId('temp-pvti');
    const resolvedStatusOption = options.statusOptionId
      ? statusField?.options?.find((o) => o.id === options.statusOptionId)
      : undefined;
    const statusValue = options.statusValue ?? resolvedStatusOption?.name ?? null;
    const fieldValues: Record<string, string> = {};
    if (statusValue && statusField) {
      fieldValues[statusField.name] = statusValue;
    }

    const item: GitHubProjectItem = {
      id: itemId,
      projectId,
      issueKey: issue.id,
      issueNodeId: issue.nodeId,
      repoFullName: issue.repoFullName,
      issueNumber: issue.number,
      statusValue,
      statusOptionId: options.statusOptionId ?? null,
      fieldValues,
      updatedAt: now,
      syncStatus: 'pending',
    };

    await db.transaction('rw', [db.projectItems, db.projects], async () => {
      await db.projectItems.put(item);
      await db.projects.update(projectId, {
        totalItemsCount: (project.totalItemsCount ?? 0) + 1,
        updatedAt: now,
      });
    });

    await this.enqueueMutation({
      repoFullName: issue.repoFullName,
      entityType: 'project_item',
      entityKey: item.id,
      op: 'add_issue_to_project',
      payload: {
        tempItemId: item.id,
        projectId,
        issueKey: issue.id,
        issueNodeId: issue.nodeId,
        statusFieldId: statusField?.id ?? null,
        statusOptionId: options.statusOptionId ?? null,
      },
      description: `Add #${issue.number > 0 ? issue.number : 'NEW'} to "${project.title.slice(0, 32)}"`,
    });
    return item;
  }

  async removeIssueFromProjectLocal(projectId: string, issueId: string): Promise<void> {
    const [project, existing] = await Promise.all([
      db.projects.get(projectId),
      db.projectItems.where('[projectId+issueKey]').equals([projectId, issueId]).first(),
    ]);
    if (!existing) return;

    await db.transaction('rw', [db.projectItems, db.projects], async () => {
      await db.projectItems.delete(existing.id);
      if (project) {
        await db.projects.update(projectId, {
          totalItemsCount: Math.max(0, (project.totalItemsCount ?? 1) - 1),
          updatedAt: new Date().toISOString(),
        });
      }
    });

    if (!existing.id.startsWith('temp-pvti')) {
      await this.enqueueMutation({
        repoFullName: existing.repoFullName || '__projects__',
        entityType: 'project_item',
        entityKey: existing.id,
        op: 'remove_issue_from_project',
        payload: {
          projectId,
          itemId: existing.id,
          issueKey: existing.issueKey,
        },
        description: `Remove #${existing.issueNumber} from "${project?.title.slice(0, 32) ?? 'project'}"`,
      });
    }
  }

  async updateProjectItemFieldLocal(
    projectId: string,
    itemId: string,
    field: ProjectFieldDef,
    value:
      | { singleSelectOptionId: string; displayValue?: string }
      | { date: string }
      | { text: string }
      | { number: number }
      | { iterationId: string; displayValue?: string }
      | null
  ): Promise<void> {
    const existing = await db.projectItems.get(itemId);
    if (!existing) return;

    const now = new Date().toISOString();
    const nextFieldValues = { ...existing.fieldValues };
    const patch: Partial<GitHubProjectItem> = {
      updatedAt: now,
      syncStatus: 'pending',
    };

    const lower = field.name.toLowerCase();
    let apiValue:
      | { singleSelectOptionId: string }
      | { date: string }
      | { text: string }
      | { number: number }
      | { iterationId: string }
      | null = null;

    if (value === null) {
      delete nextFieldValues[field.name];
      if (lower === 'status') {
        patch.statusValue = null;
        patch.statusOptionId = null;
      } else if (lower === 'priority') {
        patch.priorityValue = null;
        patch.priorityOptionId = null;
      } else if (field.dataType === 'DATE') {
        if (lower.includes('start')) patch.startDate = null;
        else patch.targetDate = null;
      } else if (field.dataType === 'ITERATION') {
        patch.iterationTitle = null;
        patch.iterationId = null;
      }
    } else if ('singleSelectOptionId' in value) {
      const opt = field.options?.find((o) => o.id === value.singleSelectOptionId);
      const label = value.displayValue ?? opt?.name ?? '';
      if (label) nextFieldValues[field.name] = label;
      if (lower === 'status') {
        patch.statusValue = label || null;
        patch.statusOptionId = value.singleSelectOptionId;
      } else if (lower === 'priority') {
        patch.priorityValue = label || null;
        patch.priorityOptionId = value.singleSelectOptionId;
      }
      apiValue = { singleSelectOptionId: value.singleSelectOptionId };
    } else if ('date' in value) {
      nextFieldValues[field.name] = value.date;
      if (lower.includes('start')) patch.startDate = value.date;
      else patch.targetDate = value.date;
      apiValue = { date: value.date };
    } else if ('iterationId' in value) {
      const it = field.iterations?.find((x) => x.id === value.iterationId);
      const label = value.displayValue ?? it?.title ?? '';
      if (label) nextFieldValues[field.name] = label;
      patch.iterationTitle = label || null;
      patch.iterationId = value.iterationId;
      apiValue = { iterationId: value.iterationId };
    } else if ('text' in value) {
      nextFieldValues[field.name] = value.text;
      apiValue = { text: value.text };
    } else if ('number' in value) {
      nextFieldValues[field.name] = String(value.number);
      apiValue = { number: value.number };
    }

    patch.fieldValues = nextFieldValues;
    await db.projectItems.update(itemId, patch);

    await this.enqueueMutation({
      repoFullName: existing.repoFullName || '__projects__',
      entityType: 'project_item',
      entityKey: itemId,
      op: 'update_project_item_field',
      payload: {
        projectId,
        itemId,
        fieldId: field.id,
        fieldName: field.name,
        value: apiValue,
      },
      description: `Update ${field.name} on #${existing.issueNumber > 0 ? existing.issueNumber : 'NEW'}`,
    });
  }

  // ==================== OUTBOX FLUSH ENGINE ====================

  async flushMutations(): Promise<void> {
    if (this.state.isFlushing) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return;
    }

    const pending = await db.mutations
      .orderBy('createdAt')
      .filter((m) => m.status === 'pending' && (!m.nextRetryAt || m.nextRetryAt <= Date.now()))
      .toArray();

    if (pending.length === 0) return;

    this.emit({ isFlushing: true, lastError: null });

    try {
      for (const queued of pending) {
        const latestSettings = await getSettings();
        if (latestSettings.offlineMode) break;

        // Re-read from IndexedDB in case a prior mutation (e.g. create_issue) remapped entityKey/payload
        const mut = await db.mutations.get(queued.id);
        if (!mut) continue;

        const isProjectMutation = mut.entityType === 'project' || mut.entityType === 'project_item';
        const repo = mut.repoFullName && mut.repoFullName !== '__projects__'
          ? await db.repos.get(mut.repoFullName)
          : undefined;
        if (!isProjectMutation && !repo) {
          await db.mutations.delete(mut.id);
          continue;
        }

        const isDemoExecution = repo
          ? repo.isDemo
          : (await db.repos.toArray()).every((r) => r.isDemo) && !latestSettings.githubToken && !latestSettings.viewer;

        await db.mutations.update(mut.id, { status: 'syncing' });

        try {
          if (isDemoExecution) {
            await this.executeDemoMutation(mut);
          } else {
            let token = await ensureFreshToken(latestSettings.githubToken);
            if (!token) {
              throw new GitHubApiError('Sign in with GitHub to push changes.', 401);
            }
            const currentActorId = latestSettings.viewer?.id;
            if (!mut.actorId || !currentActorId || mut.actorId !== currentActorId) {
              throw new GitHubApiError(
                'Queued edit belongs to a different or unauthenticated account and was blocked.',
                403
              );
            }
            try {
              await this.executeGitHubMutation(mut, repo, token);
            } catch (firstErr) {
              const isUnauthorized =
                (firstErr instanceof GitHubApiError && firstErr.status === 401) ||
                (firstErr instanceof GitHubGraphqlError && firstErr.code === 'UNAUTHORIZED');
              if (isUnauthorized && !latestSettings.githubToken) {
                token = await ensureFreshToken('', { forceRefresh: true });
                if (token) {
                  await this.executeGitHubMutation(mut, repo, token);
                } else {
                  throw firstErr;
                }
              } else {
                throw firstErr;
              }
            }
          }
          await db.mutations.delete(mut.id);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const nextRetries = mut.retries + 1;
          const isAuthErr =
            (err instanceof GitHubApiError && (err.status === 401 || err.status === 403 || err.status === 404)) ||
            (err instanceof GitHubGraphqlError &&
              (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN' || err.code === 'INSUFFICIENT_SCOPES'));
          await db.mutations.update(mut.id, {
            status: isAuthErr || nextRetries >= 4 ? 'error' : 'pending',
            retries: nextRetries,
            lastError: message,
            nextRetryAt: Date.now() + Math.min(60_000, 1500 * Math.pow(2, nextRetries)),
          });
          if (mut.entityType === 'issue') {
            await db.issues.update(mut.entityKey, { syncStatus: 'error', lastSyncError: message });
          }
          this.emit({ lastError: message });
        }
      }
    } finally {
      this.emit({ isFlushing: false });
    }
  }

  private async remapTempIssueRecords(
    tempId: string,
    canonical: GitHubIssue,
    currentMutationId: string
  ): Promise<void> {
    await db.transaction(
      'rw',
      [db.issues, db.comments, db.mutations, db.drafts, db.timeline, db.projectItems],
      async () => {
        await db.issues.delete(tempId);
        await db.issues.put(canonical);

        const childComments = await db.comments.where('issueKey').equals(tempId).toArray();
        for (const c of childComments) {
          await db.comments.update(c.id, { issueKey: canonical.id, issueNumber: canonical.number });
        }

        const childEvents = await db.timeline.where('issueKey').equals(tempId).toArray();
        for (const ev of childEvents) {
          await db.timeline.update(ev.id, { issueKey: canonical.id });
        }

        const childSubIssues = await db.issues.where('parentIssueKey').equals(tempId).toArray();
        for (const sub of childSubIssues) {
          await db.issues.update(sub.id, {
            parentIssueKey: canonical.id,
            parentIssueNumber: canonical.number,
          });
        }

        const linkedProjectItems = await db.projectItems.where('issueKey').equals(tempId).toArray();
        for (const pi of linkedProjectItems) {
          await db.projectItems.update(pi.id, {
            issueKey: canonical.id,
            issueNumber: canonical.number,
            issueNodeId: canonical.nodeId ?? pi.issueNodeId,
          });
        }

        const draft = await db.drafts.get(`comment::${tempId}`);
        if (draft) {
          await db.drafts.delete(`comment::${tempId}`);
          await db.drafts.put({ ...draft, key: `comment::${canonical.id}` });
        }

        const relatedMuts = await db.mutations
          .filter(
            (m) =>
              m.id !== currentMutationId &&
              (m.entityKey === tempId ||
                m.payload.issueKey === tempId ||
                m.payload.parentIssueKey === tempId ||
                m.payload.childIssueKey === tempId)
          )
          .toArray();

        for (const m of relatedMuts) {
          const nextPayload = { ...m.payload };
          if (nextPayload.issueKey === tempId) {
            nextPayload.issueKey = canonical.id;
            nextPayload.issueNumber = canonical.number;
            if (canonical.nodeId) nextPayload.issueNodeId = canonical.nodeId;
          }
          if (nextPayload.parentIssueKey === tempId) {
            nextPayload.parentIssueKey = canonical.id;
            nextPayload.parentIssueNumber = canonical.number;
          }
          if (nextPayload.childIssueKey === tempId) {
            nextPayload.childIssueKey = canonical.id;
            if (canonical.githubId) nextPayload.childGithubId = canonical.githubId;
          }
          await db.mutations.update(m.id, {
            entityKey: m.entityKey === tempId ? canonical.id : m.entityKey,
            payload: nextPayload,
          });
        }
      }
    );
    this.emitRemap(tempId, canonical.id);
  }

  private async executeDemoMutation(mut: MutationRecord): Promise<void> {
    // Brief realistic background latency so user sees subtle optimistic -> synced transition
    await new Promise((r) => setTimeout(r, 120));

    if (mut.op === 'create_issue') {
      const tempId = String(mut.payload.tempId);
      const issue = await db.issues.get(tempId);
      if (issue) {
        const repoIssues = await db.issues.where('repoFullName').equals(mut.repoFullName).toArray();
        const maxNum = repoIssues.reduce((m, i) => Math.max(m, i.number), 100);
        const realNumber = maxNum + 1;
        const realId = `${mut.repoFullName}#${realNumber}`;
        const updated: GitHubIssue = {
          ...issue,
          id: realId,
          githubId: 95000 + realNumber,
          nodeId: `I_demo_${realNumber}`,
          number: realNumber,
          html_url: `https://github.com/${mut.repoFullName}/issues/${realNumber}`,
          syncStatus: 'synced',
          lastSyncError: undefined,
        };
        await this.remapTempIssueRecords(tempId, updated, mut.id);
      }
      return;
    }

    if (mut.op === 'create_project') {
      const tempProjectId = String(mut.payload.tempProjectId);
      const proj = await db.projects.get(tempProjectId);
      if (proj) {
        const realId = `PVT_demo_${Date.now()}`;
        const updated: GitHubProject = { ...proj, id: realId, number: 1, syncStatus: 'synced' };
        await db.transaction('rw', [db.projects, db.projectItems, db.mutations], async () => {
          await db.projects.delete(tempProjectId);
          await db.projects.put(updated);
          const items = await db.projectItems.where('projectId').equals(tempProjectId).toArray();
          for (const it of items) await db.projectItems.update(it.id, { projectId: realId });
          const muts = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.projectId === tempProjectId)
            .toArray();
          for (const m of muts) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempProjectId ? realId : m.entityKey,
              payload: { ...m.payload, projectId: realId },
            });
          }
        });
        this.emitProjectRemap(tempProjectId, realId);
      }
      return;
    }

    if (mut.op === 'add_issue_to_project') {
      const tempItemId = String(mut.payload.tempItemId);
      const item = await db.projectItems.get(tempItemId);
      if (item) {
        const realId = `PVTI_demo_${Date.now()}`;
        await db.transaction('rw', [db.projectItems, db.mutations], async () => {
          await db.projectItems.delete(tempItemId);
          await db.projectItems.put({ ...item, id: realId, syncStatus: 'synced' });
          const muts = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.itemId === tempItemId)
            .toArray();
          for (const m of muts) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempItemId ? realId : m.entityKey,
              payload: { ...m.payload, itemId: realId },
            });
          }
        });
      }
      return;
    }

    if (mut.entityType === 'issue') {
      await db.issues.update(mut.entityKey, { syncStatus: 'synced', lastSyncError: undefined });
    } else if (mut.entityType === 'sub_issue') {
      const childKey = String(mut.payload.childIssueKey ?? '');
      if (childKey) await db.issues.update(childKey, { syncStatus: 'synced', lastSyncError: undefined });
    } else if (mut.entityType === 'comment' && mut.op !== 'delete_comment') {
      await db.comments.update(mut.entityKey, {
        githubId: Math.floor(Math.random() * 900_000) + 10_000,
        syncStatus: 'synced',
      });
    } else if (mut.entityType === 'label' && mut.op !== 'delete_label') {
      await db.labels.update(mut.entityKey, { syncStatus: 'synced' });
    } else if (mut.entityType === 'milestone' && mut.op !== 'delete_milestone') {
      await db.milestones.update(mut.entityKey, { syncStatus: 'synced' });
    } else if (mut.entityType === 'project') {
      await db.projects.update(mut.entityKey, { syncStatus: 'synced' });
    } else if (mut.entityType === 'project_item' && mut.op !== 'remove_issue_from_project') {
      await db.projectItems.update(mut.entityKey, { syncStatus: 'synced' });
    }
  }

  private async executeGitHubMutation(
    mut: MutationRecord,
    repo: RepoRecord | undefined,
    token: string
  ): Promise<void> {
    // Handle GraphQL Projects v2 mutations first (do not require RepoRecord)
    switch (mut.op) {
      case 'create_project': {
        const tempProjectId = String(mut.payload.tempProjectId);
        let ownerId = String(mut.payload.ownerId ?? '');
        if (!ownerId) {
          const ownerLogin = String(mut.payload.ownerLogin ?? '');
          const resolved = ownerLogin ? await githubGraphql.resolveOwnerNodeId(ownerLogin, token) : null;
          if (!resolved?.id) {
            throw new GitHubGraphqlError(
              `Could not resolve GitHub owner "${ownerLogin}" to create project.`,
              'GRAPHQL_ERROR'
            );
          }
          ownerId = resolved.id;
        }
        let created = await githubGraphql.createProjectV2(
          { ownerId, title: String(mut.payload.title) },
          token
        );
        const shortDesc = String(mut.payload.shortDescription ?? '').trim();
        if (shortDesc) {
          created = await githubGraphql.updateProjectV2(
            { projectId: created.id, shortDescription: shortDesc },
            token
          );
        }
        await db.transaction('rw', [db.projects, db.projectItems, db.mutations], async () => {
          await db.projects.delete(tempProjectId);
          await db.projects.put(created);
          const items = await db.projectItems.where('projectId').equals(tempProjectId).toArray();
          for (const it of items) await db.projectItems.update(it.id, { projectId: created.id });
          const related = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.projectId === tempProjectId)
            .toArray();
          for (const m of related) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempProjectId ? created.id : m.entityKey,
              payload: { ...m.payload, projectId: created.id },
            });
          }
        });
        this.emitProjectRemap(tempProjectId, created.id);
        return;
      }

      case 'update_project': {
        const projectId = String(mut.payload.projectId);
        if (projectId.startsWith('temp-proj')) throw new Error('Waiting for project creation to complete');
        const updated = await githubGraphql.updateProjectV2(
          {
            projectId,
            title: mut.payload.title as string | undefined,
            shortDescription: mut.payload.shortDescription as string | undefined,
            readme: mut.payload.readme as string | undefined,
            closed: mut.payload.closed as boolean | undefined,
          },
          token
        );
        await db.projects.put(updated);
        return;
      }

      case 'add_issue_to_project': {
        const tempItemId = String(mut.payload.tempItemId);
        const projectId = String(mut.payload.projectId);
        const issueKey = String(mut.payload.issueKey);
        if (projectId.startsWith('temp-proj')) throw new Error('Waiting for project creation to complete');
        const issue = await db.issues.get(issueKey);
        const contentId = String(mut.payload.issueNodeId ?? issue?.nodeId ?? '');
        if (!contentId) {
          if (issue && issue.number <= 0) throw new Error('Waiting for issue creation to complete');
          throw new Error('Missing GitHub node ID for issue — refresh the repository to sync it.');
        }
        const { itemId } = await githubGraphql.addProjectV2ItemById({ projectId, contentId }, token);
        const statusFieldId = mut.payload.statusFieldId as string | null | undefined;
        const statusOptionId = mut.payload.statusOptionId as string | null | undefined;
        if (statusFieldId && statusOptionId && !statusFieldId.startsWith('temp-proj')) {
          await githubGraphql.updateProjectV2ItemFieldValue(
            {
              projectId,
              itemId,
              fieldId: statusFieldId,
              value: { singleSelectOptionId: statusOptionId },
            },
            token
          );
        }
        const existingItem = await db.projectItems.get(tempItemId);
        await db.transaction('rw', [db.projectItems, db.mutations], async () => {
          if (existingItem) {
            await db.projectItems.delete(tempItemId);
            await db.projectItems.put({ ...existingItem, id: itemId, syncStatus: 'synced' });
          }
          const related = await db.mutations
            .filter((m) => m.id !== mut.id && m.payload.itemId === tempItemId)
            .toArray();
          for (const m of related) {
            await db.mutations.update(m.id, {
              entityKey: m.entityKey === tempItemId ? itemId : m.entityKey,
              payload: { ...m.payload, itemId },
            });
          }
        });
        return;
      }

      case 'remove_issue_from_project': {
        const projectId = String(mut.payload.projectId);
        const itemId = String(mut.payload.itemId);
        if (!itemId.startsWith('temp-pvti') && !projectId.startsWith('temp-proj')) {
          await githubGraphql.deleteProjectV2Item({ projectId, itemId }, token);
        }
        return;
      }

      case 'update_project_item_field': {
        const projectId = String(mut.payload.projectId);
        const itemId = String(mut.payload.itemId);
        const fieldId = String(mut.payload.fieldId);
        if (projectId.startsWith('temp-proj') || itemId.startsWith('temp-pvti')) {
          throw new Error('Waiting for project item creation to complete');
        }
        await githubGraphql.updateProjectV2ItemFieldValue(
          {
            projectId,
            itemId,
            fieldId,
            value: mut.payload.value as Parameters<typeof githubGraphql.updateProjectV2ItemFieldValue>[0]['value'],
          },
          token
        );
        await db.projectItems.update(itemId, { syncStatus: 'synced' });
        return;
      }
    }

    if (!repo) {
      throw new GitHubApiError(`Repository ${mut.repoFullName} is no longer connected.`, 404);
    }
    const { owner, name } = repo;

    switch (mut.op) {
      case 'create_issue': {
        const tempId = String(mut.payload.tempId);
        const existingLocal = await db.issues.get(tempId);
        const raw = await githubApi.createIssue(owner, name, token, {
          title: String(mut.payload.title),
          body: String(mut.payload.body ?? ''),
          labels: (mut.payload.labels as string[]) ?? [],
          assignees: (mut.payload.assignees as string[]) ?? [],
          milestone: (mut.payload.milestone as number | null) ?? null,
        });
        const mapped = mapRawIssue(raw, repo.fullName, existingLocal);
        if (mut.payload.state === 'closed') {
          await githubApi.updateIssue(owner, name, mapped.number, token, {
            state: 'closed',
            state_reason: (mut.payload.state_reason as IssueStateReason) ?? 'completed',
          });
          mapped.state = 'closed';
          mapped.state_reason = (mut.payload.state_reason as IssueStateReason) ?? 'completed';
        }
        // Attach to parent if this was created as a sub-issue
        const parentKey = mut.payload.parentIssueKey as string | null | undefined;
        if (parentKey && mapped.githubId) {
          const parent = await db.issues.get(parentKey);
          if (parent && parent.number > 0) {
            const [pOwner, pRepo] = parent.repoFullName.split('/');
            await githubApi.addSubIssue(pOwner, pRepo, parent.number, mapped.githubId, token);
            mapped.parentIssueKey = parent.id;
            mapped.parentIssueNumber = parent.number;
          }
        }
        await this.remapTempIssueRecords(tempId, mapped, mut.id);
        break;
      }

      case 'add_sub_issue': {
        const parentKey = String(mut.payload.parentIssueKey);
        const childKey = String(mut.payload.childIssueKey);
        const [parent, child] = await Promise.all([db.issues.get(parentKey), db.issues.get(childKey)]);
        const parentNumber = parent?.number ?? Number(mut.payload.parentIssueNumber);
        const childGithubId = child?.githubId ?? Number(mut.payload.childGithubId);
        if (parentNumber <= 0 || !childGithubId) {
          throw new Error('Waiting for issue creation to complete');
        }
        const [pOwner, pRepo] = (parent?.repoFullName ?? repo.fullName).split('/');
        await githubApi.addSubIssue(pOwner, pRepo, parentNumber, childGithubId, token);
        if (child) await db.issues.update(child.id, { syncStatus: 'synced' });
        break;
      }

      case 'remove_sub_issue': {
        const parentKey = String(mut.payload.parentIssueKey);
        const childKey = String(mut.payload.childIssueKey);
        const [parent, child] = await Promise.all([db.issues.get(parentKey), db.issues.get(childKey)]);
        const parentNumber = parent?.number ?? Number(mut.payload.parentIssueNumber);
        const childGithubId = child?.githubId ?? Number(mut.payload.childGithubId);
        if (parentNumber > 0 && childGithubId) {
          const [pOwner, pRepo] = (parent?.repoFullName ?? repo.fullName).split('/');
          await githubApi.removeSubIssue(pOwner, pRepo, parentNumber, childGithubId, token);
        }
        if (child) await db.issues.update(child.id, { syncStatus: 'synced' });
        break;
      }

      case 'update_issue': {
        const issueNumber = Number(mut.payload.issueNumber);
        if (issueNumber <= 0) throw new Error('Waiting for issue creation to complete');
        const { issueNumber: _ignored, ...patch } = mut.payload;
        void _ignored;
        const raw = await githubApi.updateIssue(owner, name, issueNumber, token, patch);
        const existing = await db.issues.get(mut.entityKey);
        await db.issues.put(mapRawIssue(raw, repo.fullName, existing));
        break;
      }

      case 'lock_issue': {
        await githubApi.lockIssue(
          owner,
          name,
          Number(mut.payload.issueNumber),
          token,
          mut.payload.lock_reason as LockReason | undefined
        );
        await db.issues.update(mut.entityKey, { syncStatus: 'synced' });
        break;
      }

      case 'unlock_issue': {
        await githubApi.unlockIssue(owner, name, Number(mut.payload.issueNumber), token);
        await db.issues.update(mut.entityKey, { syncStatus: 'synced' });
        break;
      }

      case 'create_comment': {
        const issueNumber = Number(mut.payload.issueNumber);
        if (issueNumber <= 0) throw new Error('Waiting for issue creation');
        const raw = await githubApi.createComment(owner, name, issueNumber, token, String(mut.payload.body));
        const mapped = mapRawComment(raw, repo.fullName, issueNumber);
        await db.transaction('rw', db.comments, async () => {
          await db.comments.delete(String(mut.payload.tempCommentId));
          await db.comments.put(mapped);
        });
        break;
      }

      case 'update_comment': {
        const ghId = Number(mut.payload.githubCommentId);
        if (!ghId) return;
        await githubApi.updateComment(owner, name, ghId, token, String(mut.payload.body));
        await db.comments.update(mut.entityKey, { syncStatus: 'synced' });
        break;
      }

      case 'delete_comment': {
        const ghId = Number(mut.payload.githubCommentId);
        if (ghId) await githubApi.deleteComment(owner, name, ghId, token);
        break;
      }

      case 'toggle_issue_reaction': {
        const issueNumber = Number(mut.payload.issueNumber);
        const content = mut.payload.content as ReactionContent;
        const remove = Boolean(mut.payload.remove);
        if (remove) {
          let reactionId = mut.payload.reactionId as number | undefined;
          if (!reactionId) {
            const settings = await getSettings();
            const list = await githubApi.listIssueReactions(owner, name, issueNumber, token);
            const found = list.find((r) => r.content === content && r.user.login === settings.viewer?.login);
            reactionId = found?.id;
          }
          if (reactionId) {
            await githubApi.deleteIssueReaction(owner, name, issueNumber, reactionId, token);
          }
        } else {
          const created = await githubApi.createIssueReaction(owner, name, issueNumber, token, content);
          const issue = await db.issues.get(String(mut.payload.issueKey));
          if (issue && created.id) {
            await db.issues.update(issue.id, {
              reactions: {
                ...issue.reactions,
                viewerReactionIds: { ...issue.reactions.viewerReactionIds, [content]: created.id },
              },
            });
          }
        }
        break;
      }

      case 'toggle_comment_reaction': {
        const ghCommentId = Number(mut.payload.githubCommentId);
        if (!ghCommentId) return;
        const content = mut.payload.content as ReactionContent;
        const remove = Boolean(mut.payload.remove);
        if (remove && mut.payload.reactionId) {
          await githubApi.deleteCommentReaction(owner, name, ghCommentId, Number(mut.payload.reactionId), token);
        } else if (!remove) {
          const created = await githubApi.createCommentReaction(owner, name, ghCommentId, token, content);
          const comment = await db.comments.get(String(mut.payload.commentId));
          if (comment && created.id) {
            await db.comments.update(comment.id, {
              reactions: {
                ...comment.reactions,
                viewerReactionIds: { ...comment.reactions.viewerReactionIds, [content]: created.id },
              },
            });
          }
        }
        break;
      }

      case 'create_label': {
        const raw = await githubApi.createLabel(owner, name, token, {
          name: String(mut.payload.name),
          color: String(mut.payload.color),
          description: String(mut.payload.description ?? ''),
        });
        await db.labels.put(mapRawLabel(raw, repo.fullName));
        break;
      }

      case 'update_label': {
        const raw = await githubApi.updateLabel(owner, name, String(mut.payload.currentName), token, {
          new_name: String(mut.payload.new_name),
          color: String(mut.payload.color),
          description: String(mut.payload.description ?? ''),
        });
        await db.labels.put(mapRawLabel(raw, repo.fullName));
        break;
      }

      case 'delete_label': {
        await githubApi.deleteLabel(owner, name, String(mut.payload.name), token);
        break;
      }

      case 'create_milestone': {
        const raw = await githubApi.createMilestone(owner, name, token, {
          title: String(mut.payload.title),
          description: String(mut.payload.description ?? ''),
          due_on: (mut.payload.due_on as string | null) ?? null,
        });
        const mapped = mapRawMilestone(raw, repo.fullName);
        await db.transaction('rw', db.milestones, async () => {
          await db.milestones.delete(String(mut.payload.tempId));
          await db.milestones.put(mapped);
        });
        break;
      }

      case 'update_milestone': {
        const raw = await githubApi.updateMilestone(owner, name, Number(mut.payload.number), token, {
          title: mut.payload.title as string | undefined,
          description: mut.payload.description as string | undefined,
          due_on: mut.payload.due_on as string | null | undefined,
          state: mut.payload.state as 'open' | 'closed' | undefined,
        });
        await db.milestones.put(mapRawMilestone(raw, repo.fullName));
        break;
      }

      case 'delete_milestone': {
        await githubApi.deleteMilestone(owner, name, Number(mut.payload.number), token);
        break;
      }
    }
  }

  async retryMutation(mutationId: string): Promise<void> {
    await db.mutations.update(mutationId, { status: 'pending', nextRetryAt: 0, lastError: undefined });
    void this.flushMutations();
  }

  async discardMutation(mutationId: string): Promise<void> {
    const mut = await db.mutations.get(mutationId);
    if (!mut) return;
    await db.mutations.delete(mutationId);
    if (mut.entityType === 'issue') {
      await db.issues.update(mut.entityKey, { syncStatus: 'synced', lastSyncError: undefined });
    }
  }

  // ==================== REPOSITORY CONNECT, DELTA SYNC & PRELOADING ====================

  async connectRepository(repoInput: string): Promise<RepoRecord> {
    const cleaned = repoInput
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/\/$/, '');
    const [owner, repo] = cleaned.split('/');
    if (!owner || !repo) {
      throw new Error('Enter a repository in owner/repo format (e.g. facebook/react)');
    }
    const settings = await getSettings();
    const token = await ensureFreshToken(settings.githubToken);
    const record = await githubApi.getRepo(owner, repo, token);
    await db.repos.put(record);
    await updateSettings({ activeRepo: record.fullName });
    void this.syncRepo(record.fullName, { full: true });
    return record;
  }

  /**
   * Resolves a direct deep link (`owner/repo#number`) into IndexedDB.
   * Connects the repository automatically if accessible, or reports `auth_required` / `not_found`.
   */
  async resolveDeepLinkIssue(
    issueId: string
  ): Promise<{ status: 'found' | 'auth_required' | 'not_found' | 'error'; message?: string }> {
    const existing = await db.issues.get(issueId);
    if (existing) {
      void this.prefetchIssueDetails(issueId);
      return { status: 'found' };
    }

    const hashIdx = issueId.lastIndexOf('#');
    if (hashIdx <= 0) return { status: 'not_found', message: 'Invalid issue link.' };
    const repoFullName = issueId.slice(0, hashIdx);
    const issueNumber = Number(issueId.slice(hashIdx + 1));
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo || !Number.isFinite(issueNumber) || issueNumber <= 0) {
      return { status: 'not_found', message: 'Invalid issue link.' };
    }

    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { status: 'error', message: 'You are offline and this issue is not cached locally yet.' };
    }

    const token = await ensureFreshToken(settings.githubToken);

    try {
      const existingRepo = await db.repos.get(repoFullName);
      if (!existingRepo) {
        const repoRecord = await githubApi.getRepo(owner, repo, token);
        await db.repos.put(repoRecord);
        void this.syncRepo(repoRecord.fullName, { full: true });
      }

      const raw = await githubApi.getIssue(owner, repo, issueNumber, token);
      if ('pull_request' in raw) {
        return {
          status: 'not_found',
          message: `#${issueNumber} is a pull request, not a GitHub issue.`,
        };
      }
      const mapped = mapRawIssue(raw, repoFullName);
      await db.issues.put(mapped);
      void this.prefetchIssueDetails(mapped.id);
      return { status: 'found' };
    } catch (err) {
      if (err instanceof GitHubApiError) {
        if (!token && (err.status === 401 || err.status === 403 || err.status === 404)) {
          return {
            status: 'auth_required',
            message: `Sign in with GitHub to view ${repoFullName}#${issueNumber}.`,
          };
        }
        if (err.status === 404) {
          return {
            status: 'not_found',
            message: `Could not find ${repoFullName}#${issueNumber} (or your account does not have access).`,
          };
        }
        return { status: 'error', message: err.message };
      }
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to load issue from GitHub.',
      };
    }
  }

  async removeRepository(fullName: string): Promise<void> {
    await db.transaction(
      'rw',
      [db.repos, db.issues, db.comments, db.timeline, db.labels, db.milestones, db.collaborators, db.mutations],
      async () => {
        await db.repos.delete(fullName);
        await db.issues.where('repoFullName').equals(fullName).delete();
        await db.comments.where('repoFullName').equals(fullName).delete();
        await db.timeline.where('repoFullName').equals(fullName).delete();
        await db.labels.where('repoFullName').equals(fullName).delete();
        await db.milestones.where('repoFullName').equals(fullName).delete();
        await db.collaborators.where('repoFullName').equals(fullName).delete();
        await db.mutations.where('repoFullName').equals(fullName).delete();
      }
    );
    const settings = await getSettings();
    if (settings.activeRepo === fullName) {
      await updateSettings({ activeRepo: 'all' });
    }
  }

  async syncRepo(fullName: string, options: { full?: boolean } = {}): Promise<void> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const repo = await db.repos.get(fullName);
    if (!repo) return;

    this.emit({ isSyncing: true, lastError: null });
    const now = new Date().toISOString();

    try {
      if (repo.isDemo) {
        await new Promise((r) => setTimeout(r, 220));
        await db.repos.update(fullName, {
          lastSyncedAt: now,
          cacheHits304: (repo.cacheHits304 ?? 0) + 1,
        });
        return;
      }

      const token = await ensureFreshToken(settings.githubToken);
      const isFull = Boolean(options.full || !repo.lastFullSyncAt);

      // 1. Parallel fetch issues (delta via since + ETag), labels (ETag), milestones (ETag)
      const [issuesRes, labelsRes, milestonesRes] = await Promise.all([
        githubApi.fetchIssuesPaginated(repo.owner, repo.name, token, {
          since: isFull ? undefined : repo.lastSyncedAt,
          etag: isFull ? undefined : repo.etagIssues,
          maxPages: isFull ? 5 : 2,
        }),
        githubApi.listLabels(repo.owner, repo.name, token, isFull ? undefined : repo.etagLabels),
        githubApi.listMilestones(repo.owner, repo.name, token, isFull ? undefined : repo.etagMilestones),
      ]);

      let hits = repo.cacheHits304 ?? 0;
      if (issuesRes.notModified) hits += 1;
      if (labelsRes.notModified) hits += 1;
      if (milestonesRes.notModified) hits += 1;

      if (!issuesRes.notModified && issuesRes.issues.length > 0) {
        const pendingKeys = new Set(
          (await db.mutations.where('repoFullName').equals(fullName).toArray()).map((m) => m.entityKey)
        );
        const existingMap = new Map(
          (await db.issues.where('repoFullName').equals(fullName).toArray()).map((i) => [i.id, i])
        );
        const toPut: GitHubIssue[] = [];
        for (const raw of issuesRes.issues) {
          const key = `${fullName}#${raw.number}`;
          // Do not overwrite issues that have pending local edits waiting to flush
          if (pendingKeys.has(key)) continue;
          toPut.push(mapRawIssue(raw, fullName, existingMap.get(key)));
        }
        if (toPut.length > 0) {
          await db.issues.bulkPut(toPut);
        }
      }

      if (!labelsRes.notModified) {
        const mapped = labelsRes.labels.map((l) => mapRawLabel(l, fullName));
        if (mapped.length > 0) await db.labels.bulkPut(mapped);
      }

      if (!milestonesRes.notModified) {
        const mapped = milestonesRes.milestones.map((m) => mapRawMilestone(m, fullName));
        if (mapped.length > 0) await db.milestones.bulkPut(mapped);
      }

      if (isFull) {
        try {
          const assignees = await githubApi.listAssignees(repo.owner, repo.name, token);
          if (assignees.length > 0) {
            await db.collaborators.bulkPut(
              assignees.map((user) => ({
                id: `${fullName}::${user.login.toLowerCase()}`,
                repoFullName: fullName,
                user,
              }))
            );
          }
        } catch {
          // Non-fatal on repos where assignees list requires permissions
        }
      }

      await db.repos.update(fullName, {
        etagIssues: issuesRes.etag ?? repo.etagIssues,
        etagLabels: labelsRes.etag ?? repo.etagLabels,
        etagMilestones: milestonesRes.etag ?? repo.etagMilestones,
        lastSyncedAt: now,
        lastFullSyncAt: isFull ? now : repo.lastFullSyncAt,
        cacheHits304: hits,
      });

      // Pre-warm top 8 recent open issues' comments in background so opening them is 0ms!
      void this.prewarmRepoIssues(fullName, 8);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ lastError: msg });
    } finally {
      this.emit({ isSyncing: false });
    }
  }

  async syncAllRepos(options: { full?: boolean } = {}): Promise<void> {
    await this.flushMutations();
    const repos = await db.repos.toArray();
    for (const repo of repos) {
      await this.syncRepo(repo.fullName, options);
    }
    void this.syncProjects({ syncItems: true });
  }

  /** Sync GitHub Projects v2 for the authenticated user and connected repo orgs */
  async syncProjects(options: { syncItems?: boolean } = {}): Promise<void> {
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) {
      this.emit({
        projectsAccessError: 'unauthenticated',
        projectsErrorMessage: 'Sign in with GitHub to sync GitHub Projects v2.',
      });
      return;
    }

    this.emit({ projectsSyncing: true });
    try {
      const repos = await db.repos.filter((r) => !r.isDemo).toArray();
      const installations = await githubApi.listUserInstallations(token);

      // Merge all discovered owners (installations + connected repos + viewer)
      const ownerMap = new Map<string, GitHubAccountOwner>();
      for (const inst of installations) {
        ownerMap.set(inst.login.toLowerCase(), inst);
      }
      if (settings.viewer?.login) {
        const key = settings.viewer.login.toLowerCase();
        const existing = ownerMap.get(key);
        ownerMap.set(key, {
          ...existing,
          login: settings.viewer.login,
          type: 'User',
          avatarUrl: settings.viewer.avatar_url || existing?.avatarUrl,
        });
      }
      for (const r of repos) {
        const key = r.owner.toLowerCase();
        if (!ownerMap.has(key)) {
          ownerMap.set(key, {
            login: r.owner,
            type:
              settings.viewer?.login && key === settings.viewer.login.toLowerCase()
                ? 'User'
                : 'Organization',
          });
        }
      }

      const orgLogins = Array.from(ownerMap.values())
        .filter((o) => o.type === 'Organization')
        .map((o) => o.login);
      const repoFullNames = repos.map((r) => r.fullName);

      const { projects, ownerNodeIds } = await githubGraphql.fetchProjects({
        token,
        orgLogins,
        repoFullNames,
      });

      // Enrich knownOrgs with any additional owners discovered via repo-linked projects
      for (const p of projects) {
        if (!p.ownerLogin) continue;
        const key = p.ownerLogin.toLowerCase();
        const existing = ownerMap.get(key);
        ownerMap.set(key, {
          ...existing,
          login: p.ownerLogin,
          type: p.ownerType,
          avatarUrl: p.ownerAvatarUrl || existing?.avatarUrl,
          nodeId: p.ownerId || ownerNodeIds[key]?.id || existing?.nodeId,
        });
      }
      for (const [key, meta] of Object.entries(ownerNodeIds)) {
        const existing = ownerMap.get(key);
        if (existing && !existing.nodeId) {
          ownerMap.set(key, { ...existing, nodeId: meta.id, type: meta.type });
        }
      }

      const knownOrgs = Array.from(ownerMap.values()).sort((a, b) => {
        if (a.type !== b.type) return a.type === 'Organization' ? -1 : 1;
        return a.login.localeCompare(b.login);
      });
      await updateSettings({ knownOrgs });

      const pendingProjectIds = new Set(
        (await db.mutations.filter((m) => m.entityType === 'project').toArray()).map((m) => m.entityKey)
      );

      const toPut = projects.filter((p) => !pendingProjectIds.has(p.id));
      if (toPut.length > 0) {
        await db.projects.bulkPut(toPut);
      }

      this.emit({ projectsAccessError: null, projectsErrorMessage: null });

      if (options.syncItems !== false) {
        const targets = projects.filter((p) => !p.closed).slice(0, 10);
        for (const p of targets) {
          await this.syncProjectItems(p.id);
        }
      }
    } catch (err) {
      if (err instanceof GitHubGraphqlError) {
        if (err.code === 'INSUFFICIENT_SCOPES' || err.code === 'FORBIDDEN') {
          this.emit({
            projectsAccessError: 'insufficient_scopes',
            projectsErrorMessage: err.message,
          });
        } else if (err.code === 'UNAUTHORIZED') {
          this.emit({
            projectsAccessError: 'unauthenticated',
            projectsErrorMessage: err.message,
          });
        } else {
          this.emit({
            projectsAccessError: 'error',
            projectsErrorMessage: err.message,
          });
        }
      }
    } finally {
      this.emit({ projectsSyncing: false });
    }
  }

  /** Fetch all items (and issue stubs for cross-repo items) for a single Project v2 */
  async syncProjectItems(projectId: string): Promise<void> {
    if (projectId.startsWith('temp-proj') || this.projectItemsInFlight.has(projectId)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const token = await ensureFreshToken(settings.githubToken);
    if (!token) return;

    this.projectItemsInFlight.add(projectId);
    try {
      const { items, issueStubs } = await githubGraphql.fetchProjectItems(projectId, token);
      const pendingItemIds = new Set(
        (await db.mutations.filter((m) => m.entityType === 'project_item').toArray()).map((m) => m.entityKey)
      );

      await db.transaction('rw', [db.projectItems, db.issues, db.projects], async () => {
        const existingItems = await db.projectItems.where('projectId').equals(projectId).toArray();
        const freshIds = new Set(items.map((i) => i.id));
        for (const old of existingItems) {
          if (!freshIds.has(old.id) && !old.id.startsWith('temp-pvti') && !pendingItemIds.has(old.id)) {
            await db.projectItems.delete(old.id);
          }
        }
        const toPutItems = items.filter((i) => !pendingItemIds.has(i.id));
        if (toPutItems.length > 0) {
          await db.projectItems.bulkPut(toPutItems);
        }

        for (const stub of issueStubs) {
          const existingIssue = await db.issues.get(stub.id);
          if (!existingIssue) {
            await db.issues.put(stub);
          } else if (!existingIssue.nodeId && stub.nodeId) {
            await db.issues.update(existingIssue.id, { nodeId: stub.nodeId });
          }
        }

        await db.projects.update(projectId, {
          totalItemsCount: items.length,
          lastSyncedAt: new Date().toISOString(),
        });
      });
    } catch {
      // Non-fatal; cached project items remain visible
    } finally {
      this.projectItemsInFlight.delete(projectId);
    }
  }

  /** Lazily fetch native GitHub sub-issues for a parent issue and upsert into IndexedDB */
  async prefetchSubIssues(issueId: string, force = false): Promise<void> {
    if (this.subIssuesInFlight.has(issueId)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return;

    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return;

    if (!force && issue.subIssuesLoadedAt && issue.subIssuesLoadedAt >= issue.updated_at) {
      return;
    }

    this.subIssuesInFlight.add(issueId);
    try {
      const token = await ensureFreshToken(settings.githubToken);
      const rawChildren = await githubApi.listSubIssues(repo.owner, repo.name, issue.number, token);
      const pendingKeys = new Set(
        (await db.mutations.toArray()).map((m) => m.entityKey)
      );

      const now = new Date().toISOString();
      const mappedChildren: GitHubIssue[] = [];
      for (const raw of rawChildren) {
        // Resolve child's repoFullName (supports cross-repo sub-issues too!)
        let childRepo = issue.repoFullName;
        if (typeof raw.repository_url === 'string') {
          const m = raw.repository_url.match(/\/repos\/([^/]+\/[^/]+)$/);
          if (m) childRepo = m[1];
        }
        const childKey = `${childRepo}#${raw.number}`;
        const existing = await db.issues.get(childKey);
        if (pendingKeys.has(childKey)) continue;
        const mapped = mapRawIssue(raw, childRepo, existing);
        mapped.parentIssueKey = issue.id;
        mapped.parentIssueNumber = issue.number;
        mappedChildren.push(mapped);
      }

      await db.transaction('rw', db.issues, async () => {
        if (mappedChildren.length > 0) {
          await db.issues.bulkPut(mappedChildren);
        }
        await db.issues.update(issueId, { subIssuesLoadedAt: now });
      });

      await this.adjustParentSummaryLocal(issueId, { exactFromCache: true });
    } catch {
      // Silent prefetch failure — user still sees cached sub-issues
    } finally {
      this.subIssuesInFlight.delete(issueId);
    }
  }

  /** Background pre-warming of comments & timeline so issue navigation is instant */
  async prewarmRepoIssues(fullName: string, limit = 6): Promise<void> {
    const repo = await db.repos.get(fullName);
    if (!repo || repo.isDemo) return;
    const recent = await db.issues
      .where('repoFullName')
      .equals(fullName)
      .filter((i) => i.number > 0 && (!i.commentsLoadedAt || i.commentsLoadedAt < i.updated_at))
      .limit(limit)
      .toArray();

    for (const issue of recent) {
      await this.prefetchIssueDetails(issue.id);
    }
  }

  /** Hover / focus / open prefetch: loads comments & timeline into IndexedDB silently */
  async prefetchIssueDetails(issueId: string, force = false): Promise<void> {
    if (this.prefetchedInFlight.has(issueId)) return;
    const settings = await getSettings();
    if (settings.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;

    const issue = await db.issues.get(issueId);
    if (!issue || issue.number <= 0) return;

    const repo = await db.repos.get(issue.repoFullName);
    if (!repo || repo.isDemo) return;

    if (!force && issue.commentsLoadedAt && issue.commentsLoadedAt >= issue.updated_at) {
      return;
    }

    this.prefetchedInFlight.add(issueId);
    try {
      const token = await ensureFreshToken(settings.githubToken);
      const [rawComments, rawTimeline] = await Promise.all([
        githubApi.listComments(repo.owner, repo.name, issue.number, token),
        githubApi.listTimeline(repo.owner, repo.name, issue.number, token).catch(() => []),
      ]);

      const mappedComments = rawComments.map((c) => mapRawComment(c, repo.fullName, issue.number));
      const mappedTimeline = rawTimeline
        .map((ev, idx) => mapRawTimelineEvent(ev, repo.fullName, issueId, idx))
        .filter((e): e is NonNullable<typeof e> => e !== null);

      const now = new Date().toISOString();
      await db.transaction('rw', [db.comments, db.timeline, db.issues], async () => {
        if (mappedComments.length > 0) await db.comments.bulkPut(mappedComments);
        if (mappedTimeline.length > 0) await db.timeline.bulkPut(mappedTimeline);
        await db.issues.update(issueId, {
          commentsLoadedAt: now,
          timelineLoadedAt: now,
        });
      });

      if ((issue.subIssuesSummary?.total ?? 0) > 0) {
        void this.prefetchSubIssues(issueId, force);
      }
    } catch {
      // Silent prefetch failure — user still sees cached content
    } finally {
      this.prefetchedInFlight.delete(issueId);
    }
  }

  startBackgroundSync(): () => void {
    const onOnline = () => {
      void this.flushMutations();
      void this.syncAllRepos();
    };
    const onFocus = () => {
      void this.syncAllRepos();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);

    this.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void this.syncAllRepos();
      }
    }, 30_000);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    };
  }
}

export const syncEngine = new SyncEngine();
