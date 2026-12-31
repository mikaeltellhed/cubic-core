import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Diamond, FolderGit2, Shapes, Tag, UserCircle2, X } from 'lucide-react';
import { db } from '../db/database';
import { syncEngine } from '../services/syncEngine';
import type {
  GitHubIssueFieldDef,
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubProject,
  GitHubUser,
  IssueFieldValueEntry,
  IssueNativeState,
  RepoRecord,
} from '../types/github';
import {
  githubColorToHex,
  NATIVE_STATE_META,
  NATIVE_STATE_ORDER,
  parsePriorityName,
} from '../utils/priority';
import { AnchoredPopover } from './AnchoredPopover';
import { PriorityIcon, ProjectCubeIcon, StatusIcon, UserAvatar } from './Icons';
import { ModalDialog } from './ModalDialog';
import { SelectMenu } from './SelectMenu';

interface CreateIssueModalProps {
  open: boolean;
  onClose: () => void;
  repos: RepoRecord[];
  defaultRepo: string;
  defaultState?: IssueNativeState;
  defaultMilestoneNumber?: number | null;
  defaultProjectId?: string | null;
  defaultProjectStatusOptionId?: string | null;
  defaultProjectStatusValue?: string | null;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueTypes?: GitHubIssueType[];
  issueFields?: GitHubIssueFieldDef[];
  projects?: GitHubProject[];
  collaborators: GitHubUser[];
  onCreated?: (issueId: string) => void;
}

export const CreateIssueModal: React.FC<CreateIssueModalProps> = ({
  open,
  onClose,
  repos,
  defaultRepo,
  defaultState = 'todo',
  defaultMilestoneNumber = null,
  defaultProjectId = null,
  defaultProjectStatusOptionId = null,
  defaultProjectStatusValue = null,
  labels,
  milestones,
  issueTypes = [],
  issueFields = [],
  projects = [],
  collaborators,
  onCreated,
}) => {
  const [repoFullName, setRepoFullName] = useState(defaultRepo);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [nativeState, setNativeState] = useState<IssueNativeState>(defaultState);
  const [issueTypeName, setIssueTypeName] = useState<string>('');
  const [priorityOptionName, setPriorityOptionName] = useState<string>('');
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [selectedAssignees, setSelectedAssignees] = useState<string[]>([]);
  const [milestoneNumber, setMilestoneNumber] = useState<number | null>(defaultMilestoneNumber);
  const [projectId, setProjectId] = useState<string | null>(defaultProjectId);
  const [createMore, setCreateMore] = useState(false);
  const [showLabelPicker, setShowLabelPicker] = useState(false);
  const labelBtnRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const userEditedRef = useRef(false);
  const draftHydratedRef = useRef(false);

  // Initialize form state, hydrate saved draft, and focus title ONCE per modal open.
  // Never re-run when background sync updates `repos` or other live-query props while open.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      userEditedRef.current = false;
      draftHydratedRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    userEditedRef.current = false;
    draftHydratedRef.current = false;

    let cancelled = false;
    setRepoFullName(defaultRepo || repos[0]?.fullName || '');
    setNativeState(defaultState);
    setMilestoneNumber(defaultMilestoneNumber);
    setProjectId(defaultProjectId);

    void db.drafts.get('new-issue').then((draft) => {
      if (cancelled) return;
      draftHydratedRef.current = true;
      if (draft && !userEditedRef.current) {
        setTitle(draft.title ?? '');
        setBody(draft.body ?? '');
        if (draft.labels) setSelectedLabels(draft.labels);
        if (draft.assignees) setSelectedAssignees(draft.assignees);
        if (draft.issueType) setIssueTypeName(draft.issueType);
        if (!defaultProjectId && draft.projectId) setProjectId(draft.projectId);
      }
    });

    const focusTimer = setTimeout(() => {
      if (!cancelled) titleRef.current?.focus();
    }, 20);

    return () => {
      cancelled = true;
      clearTimeout(focusTimer);
    };
    // Intentionally keyed only to `open` so background sync ticks never reset fields or steal focus
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Fallback: if modal opened before repos finished loading, pick the first repo without touching other fields
  useEffect(() => {
    if (!open || repoFullName) return;
    const fallback = defaultRepo || repos[0]?.fullName || '';
    if (fallback) setRepoFullName(fallback);
  }, [open, repoFullName, defaultRepo, repos]);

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
          projectId,
          issueType: issueTypeName || null,
          nativeState,
          updatedAt: new Date().toISOString(),
        });
      } else if (draftHydratedRef.current && userEditedRef.current) {
        void db.drafts.delete('new-issue');
      }
    }, 300);
    return () => clearTimeout(t);
  }, [open, title, body, selectedLabels, selectedAssignees, projectId, issueTypeName, nativeState]);

  const ownerLogin = repoFullName.split('/')[0]?.toLowerCase() ?? '';
  const ownerIssueTypes = useMemo(
    () => issueTypes.filter((t) => t.ownerLogin.toLowerCase() === ownerLogin && t.isEnabled !== false),
    [issueTypes, ownerLogin]
  );
  const ownerPriorityField = useMemo(
    () =>
      issueFields.find(
        (f) =>
          f.ownerLogin.toLowerCase() === ownerLogin &&
          f.dataType === 'single_select' &&
          f.name.toLowerCase() === 'priority' &&
          (f.options?.length ?? 0) > 0
      ),
    [issueFields, ownerLogin]
  );

  const repoLabels = labels.filter((l) => l.repoFullName === repoFullName);
  const repoMilestones = milestones.filter((m) => m.repoFullName === repoFullName && m.state === 'open');

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!title.trim() || !repoFullName) return;

    const assigneeObjs = collaborators.filter((c) => selectedAssignees.includes(c.login));
    const matchedType = issueTypeName
      ? ownerIssueTypes.find((t) => t.name === issueTypeName)
      : undefined;

    const issueFieldValues: IssueFieldValueEntry[] = [];
    if (ownerPriorityField && priorityOptionName) {
      const opt = ownerPriorityField.options?.find((o) => o.name === priorityOptionName);
      issueFieldValues.push({
        fieldId: ownerPriorityField.fieldId,
        fieldName: ownerPriorityField.name,
        dataType: ownerPriorityField.dataType,
        value: opt?.name ?? priorityOptionName,
        optionId: opt?.id,
        optionColor: opt?.color,
      });
    }

    const created = await syncEngine.createIssueLocal({
      repoFullName,
      title: title.trim(),
      body,
      labels: selectedLabels,
      assignees: assigneeObjs,
      milestoneNumber,
      nativeState,
      issueType: issueTypeName
        ? { id: matchedType?.githubId, name: matchedType?.name ?? issueTypeName, color: matchedType?.color }
        : null,
      issueFieldValues: issueFieldValues.length > 0 ? issueFieldValues : undefined,
      projectId,
      projectStatusOptionId:
        projectId && projectId === defaultProjectId ? defaultProjectStatusOptionId : null,
      projectStatusValue:
        projectId && projectId === defaultProjectId ? defaultProjectStatusValue : null,
    });

    await db.drafts.delete('new-issue');
    setTitle('');
    setBody('');
    setSelectedLabels([]);
    setSelectedAssignees([]);
    setMilestoneNumber(null);
    setProjectId(defaultProjectId);
    setIssueTypeName('');
    setPriorityOptionName('');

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
        {/* Top Row: Clean repo pill (if multiple repos) + close X */}
        <div className="flex items-center justify-between px-5 pt-4 pb-1">
          <div className="flex items-center gap-1.5 text-[12px]">
            {repos.length > 1 ? (
              <SelectMenu
                ariaLabel="Select repository"
                variant="pill"
                menuWidth={240}
                value={repoFullName}
                onChange={setRepoFullName}
                triggerClassName="h-[25px] text-[12px]"
                options={repos.map((r) => ({
                  value: r.fullName,
                  label: r.fullName,
                  icon: <FolderGit2 className="w-3 h-3 text-[var(--accent-fg)]" />,
                }))}
              />
            ) : (
              <span className="text-[12px] text-[var(--text-muted)] font-mono-tabular">{repoFullName}</span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Title & Markdown Body */}
        <div className="px-5 pt-1 pb-4 space-y-2">
          <input
            ref={titleRef}
            type="text"
            value={title}
            onChange={(e) => {
              userEditedRef.current = true;
              setTitle(e.target.value);
            }}
            placeholder="Issue title"
            required
            className="w-full bg-transparent border-none outline-none focus-visible:outline-none text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <textarea
            value={body}
            onChange={(e) => {
              userEditedRef.current = true;
              setBody(e.target.value);
            }}
            placeholder="Add description…"
            rows={4}
            className="w-full bg-transparent border-none outline-none focus-visible:outline-none resize-none text-[14px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-faint)]"
          />
        </div>

        {/* Capsule Property Pills Row */}
        <div className="px-5 pb-4 flex items-center flex-wrap gap-1.5">
          <SelectMenu
            ariaLabel="Status"
            searchPlaceholder="Change status…"
            showChevron={false}
            variant="pill"
            menuWidth={185}
            value={nativeState}
            onChange={(next) => setNativeState(next)}
            options={NATIVE_STATE_ORDER.map((s) => ({
              value: s,
              label: NATIVE_STATE_META[s].label,
              icon: <StatusIcon status={NATIVE_STATE_META[s].iconKind} size={13} />,
            }))}
          />

          {ownerIssueTypes.length > 0 && (
            <SelectMenu
              ariaLabel="Type"
              searchPlaceholder="Set issue type…"
              showChevron={false}
              variant="pill"
              menuWidth={195}
              value={issueTypeName}
              onChange={(next) => setIssueTypeName(next)}
              options={[
                {
                  value: '',
                  label: 'Type',
                  icon: <Shapes className="w-3.5 h-3.5 text-[var(--text-muted)]" />,
                  muted: true,
                },
                ...ownerIssueTypes.map((t) => ({
                  value: t.name,
                  label: t.name,
                  icon: (
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: githubColorToHex(t.color) }}
                    />
                  ),
                })),
              ]}
            />
          )}

          {ownerPriorityField && (
            <SelectMenu
              ariaLabel="Priority"
              searchPlaceholder="Set priority…"
              showChevron={false}
              variant="pill"
              menuWidth={185}
              value={priorityOptionName}
              onChange={(next) => setPriorityOptionName(next)}
              options={[
                {
                  value: '',
                  label: 'Priority',
                  icon: <PriorityIcon priority={0} size={13} />,
                  muted: true,
                },
                ...(ownerPriorityField.options ?? []).map((opt) => ({
                  value: opt.name,
                  label: opt.name,
                  icon: <PriorityIcon priority={parsePriorityName(opt.name)} size={13} />,
                })),
              ]}
            />
          )}

          <SelectMenu
            ariaLabel="Assignee"
            searchPlaceholder="Assign to…"
            showChevron={false}
            variant="pill"
            menuWidth={216}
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
                icon: <UserAvatar user={c} size={16} />,
              })),
            ]}
          />

          {projects.length > 0 && (
            <SelectMenu
              ariaLabel="Project"
              searchPlaceholder="Set project…"
              showChevron={false}
              variant="pill"
              menuWidth={230}
              value={projectId ?? ''}
              onChange={(next) => setProjectId(next || null)}
              options={[
                {
                  value: '',
                  label: 'Project',
                  icon: <ProjectCubeIcon size={13.5} className="text-[var(--text-muted)]" />,
                  muted: true,
                },
                ...projects
                  .filter((p) => !p.closed)
                  .map((p) => ({
                    value: p.id,
                    label: p.title,
                    icon: <ProjectCubeIcon size={13.5} className="text-[var(--accent-fg)]" />,
                  })),
              ]}
            />
          )}

          <SelectMenu
            ariaLabel="Milestone"
            searchPlaceholder="Set milestone…"
            showChevron={false}
            variant="pill"
            menuWidth={220}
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

          {/* Labels toggle (Portaled — never clipped inside modal!) */}
          <div>
            <button
              ref={labelBtnRef}
              type="button"
              onClick={() => setShowLabelPicker((v) => !v)}
              className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <Tag className="w-3 h-3 text-[var(--text-muted)]" />
              <span>Labels{selectedLabels.length > 0 ? ` (${selectedLabels.length})` : ''}</span>
            </button>
            <AnchoredPopover
              open={showLabelPicker}
              onClose={() => setShowLabelPicker(false)}
              anchorRef={labelBtnRef}
              width={220}
              placement="bottom-start"
            >
              <div className="p-1.5 max-h-[220px] overflow-y-auto space-y-0.5">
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
                      className="w-full flex items-center justify-between px-2.5 h-[30px] rounded-[7px] text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: `#${l.color}` }} />
                        <span className="truncate">{l.name}</span>
                      </span>
                      {checked && <span className="text-[var(--text-primary)]">✓</span>}
                    </button>
                  );
                })}
              </div>
            </AnchoredPopover>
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

        {/* Footer (Screenshot 3 style: pill toggle switch + rounded-full Create issue) */}
        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between">
          <span className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
            <kbd className="kbd-key">⌘↵</kbd>
            <span>to create</span>
          </span>
          <div className="flex items-center gap-3.5">
            <label className="flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] cursor-pointer select-none">
              <button
                type="button"
                role="switch"
                aria-checked={createMore}
                onClick={() => setCreateMore((v) => !v)}
                className={`w-8 h-[18px] rounded-full p-0.5 transition-colors cursor-pointer ${
                  createMore ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`block w-[14px] h-[14px] rounded-full bg-white transition-transform ${
                    createMore ? 'translate-x-[14px]' : 'translate-x-0'
                  }`}
                />
              </button>
              <span>Create more</span>
            </label>
            <button
              type="submit"
              disabled={!title.trim()}
              className="h-[34px] px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[13px] font-medium transition-colors cursor-pointer"
            >
              Create issue
            </button>
          </div>
        </div>
      </form>
    </ModalDialog>
  );
};
