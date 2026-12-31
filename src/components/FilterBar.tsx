import React, { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  CircleDot,
  Diamond,
  ListFilter,
  Lock,
  MessageSquare,
  Search,
  Shapes,
  Signal,
  Tag,
  UserCircle2,
  X,
} from 'lucide-react';
import type {
  GitHubIssueType,
  GitHubLabel,
  GitHubMilestone,
  GitHubUser,
  IssueFilterState,
  IssueNativeState,
  PriorityLevel,
} from '../types/github';
import { DEFAULT_FILTERS } from '../types/github';
import {
  githubColorToHex,
  NATIVE_STATE_META,
  NATIVE_STATE_ORDER,
  PRIORITY_META,
  PRIORITY_ORDER,
} from '../utils/priority';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';

interface FilterBarProps {
  filters: IssueFilterState;
  onChange: (next: IssueFilterState) => void;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueTypes?: GitHubIssueType[];
  collaborators: GitHubUser[];
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onSaveView?: (name: string) => void;
  filterMenuOpen?: boolean;
  onFilterMenuOpenChange?: (open: boolean) => void;
}

type PickerCategory = 'menu' | 'status' | 'state' | 'type' | 'priority' | 'label' | 'assignee' | 'milestone';

export const FilterMenuButton: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filters: IssueFilterState;
  onChange: (next: IssueFilterState) => void;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  issueTypes?: GitHubIssueType[];
  collaborators: GitHubUser[];
  activeCount: number;
}> = ({
  open,
  onOpenChange,
  filters,
  onChange,
  labels,
  milestones,
  issueTypes = [],
  collaborators,
  activeCount,
}) => {
  const [category, setCategory] = useState<PickerCategory>('menu');
  const [menuSearch, setMenuSearch] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open) return;
    setCategory('menu');
    setMenuSearch('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(t);
  }, [open, category]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onOpenChangeRef.current(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (category !== 'menu') {
          setCategory('menu');
          setMenuSearch('');
        } else {
          onOpenChangeRef.current(false);
        }
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, category]);

  const toggleInArray = <T,>(arr: T[], val: T): T[] =>
    arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];

  const uniqueLabels = Array.from(new Map(labels.map((l) => [l.name.toLowerCase(), l])).values());
  const uniqueTypes = Array.from(
    new Map(
      issueTypes
        .filter((t) => t.isEnabled !== false)
        .map((t) => [t.name.toLowerCase(), t])
    ).values()
  );
  const q = menuSearch.trim().toLowerCase();

  const rootItems: { id: PickerCategory | 'locked' | 'comments'; label: string; icon: React.ReactNode; hasSub?: boolean }[] = [
    { id: 'status', label: 'Status', icon: <StatusIcon status="in_progress" size={14} />, hasSub: true },
    { id: 'state', label: 'GitHub state', icon: <CircleDot className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    ...(uniqueTypes.length > 0
      ? [{ id: 'type' as const, label: 'Type', icon: <Shapes className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true }]
      : []),
    { id: 'assignee', label: 'Assignee', icon: <UserCircle2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'priority', label: 'Priority', icon: <Signal className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'label', label: 'Labels', icon: <Tag className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'milestone', label: 'Milestone', icon: <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)]" />, hasSub: true },
    { id: 'locked', label: 'Locked conversation', icon: <Lock className="w-3.5 h-3.5 text-[var(--text-muted)]" /> },
    { id: 'comments', label: 'Has comments', icon: <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)]" /> },
  ];

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        title="Add Filter (F)"
        aria-label="Filter issues"
        className={`relative w-[29px] h-[29px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
          open || activeCount > 0
            ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
            : 'bg-transparent border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <ListFilter className="w-3.5 h-3.5" />
        {activeCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-canvas)]" />
        )}
      </button>

      {open && (
        <div className="cubic-popover absolute right-0 top-[calc(100%+6px)] z-50 w-[264px] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] overflow-hidden">
          <div className="flex items-center gap-2 px-3 h-[38px] border-b border-[var(--border-subtle)]">
            <input
              ref={inputRef}
              type="text"
              value={menuSearch}
              onChange={(e) => setMenuSearch(e.target.value)}
              placeholder={category === 'menu' ? 'Add Filter…' : `Filter ${category}…`}
              className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <kbd className="kbd-key">F</kbd>
          </div>

          <div className="p-1.5 max-h-[300px] overflow-y-auto space-y-0.5">
            {category === 'menu' &&
              rootItems
                .filter((item) => !q || item.label.toLowerCase().includes(q))
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'locked') {
                        onChange({ ...filters, locked: filters.locked ? null : true });
                        onOpenChange(false);
                      } else if (item.id === 'comments') {
                        onChange({ ...filters, hasComments: filters.hasComments ? null : true });
                        onOpenChange(false);
                      } else {
                        setCategory(item.id);
                        setMenuSearch('');
                      }
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 h-[32px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    {item.hasSub ? (
                      <span className="text-[10px] text-[var(--text-muted)]">▸</span>
                    ) : (
                      ((item.id === 'locked' && filters.locked) ||
                        (item.id === 'comments' && filters.hasComments)) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )
                    )}
                  </button>
                ))}

            {category === 'status' && (
              <>
                <SubHeader title="Status" onBack={() => setCategory('menu')} />
                {NATIVE_STATE_ORDER.filter(
                  (s) => !q || NATIVE_STATE_META[s].label.toLowerCase().includes(q)
                ).map((s: IssueNativeState) => {
                  const active = filters.statuses.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onChange({ ...filters, statuses: toggleInArray(filters.statuses, s) })}
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <StatusIcon status={NATIVE_STATE_META[s].iconKind} size={14} />
                        <span>{NATIVE_STATE_META[s].label}</span>
                      </span>
                      {active && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                    </button>
                  );
                })}
              </>
            )}

            {category === 'state' && (
              <>
                <SubHeader title="State" onBack={() => setCategory('menu')} />
                {(
                  [
                    ['open', 'Open', 'open'],
                    ['completed', 'Completed', 'done'],
                    ['not_planned', 'Not planned', 'canceled'],
                    ['closed', 'All closed', 'done'],
                  ] as const
                )
                  .filter(([, label]) => !q || label.toLowerCase().includes(q))
                  .map(([val, label, iconKind]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => onChange({ ...filters, states: toggleInArray(filters.states, val) })}
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <StatusIcon status={iconKind} size={14} />
                        <span>{label}</span>
                      </span>
                      {filters.states.includes(val) && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                    </button>
                  ))}
              </>
            )}

            {category === 'type' && (
              <>
                <SubHeader title="Type" onBack={() => setCategory('menu')} />
                <button
                  type="button"
                  onClick={() => onChange({ ...filters, types: toggleInArray(filters.types, '__none__') })}
                  className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <span>No type</span>
                  {filters.types.includes('__none__') && (
                    <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                  )}
                </button>
                {uniqueTypes
                  .filter((t) => !q || t.name.toLowerCase().includes(q))
                  .map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onChange({ ...filters, types: toggleInArray(filters.types, t.name) })}
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: githubColorToHex(t.color) }}
                        />
                        <span className="truncate">{t.name}</span>
                      </span>
                      {filters.types.includes(t.name) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'priority' && (
              <>
                <SubHeader title="Priority" onBack={() => setCategory('menu')} />
                {PRIORITY_ORDER.filter(
                  (p) => !q || PRIORITY_META[p].label.toLowerCase().includes(q)
                ).map((p: PriorityLevel) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => onChange({ ...filters, priorities: toggleInArray(filters.priorities, p) })}
                    className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <PriorityIcon priority={p} size={14} />
                      <span>{PRIORITY_META[p].label}</span>
                    </span>
                    {filters.priorities.includes(p) && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                  </button>
                ))}
              </>
            )}

            {category === 'label' && (
              <>
                <SubHeader title="Labels" onBack={() => setCategory('menu')} />
                {uniqueLabels
                  .filter((l) => !q || l.name.toLowerCase().includes(q))
                  .map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => onChange({ ...filters, labels: toggleInArray(filters.labels, l.name) })}
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: `#${l.color}` }} />
                        <span className="truncate">{l.name}</span>
                      </span>
                      {filters.labels.includes(l.name) && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                    </button>
                  ))}
              </>
            )}

            {category === 'assignee' && (
              <>
                <SubHeader title="Assignee" onBack={() => setCategory('menu')} />
                <button
                  type="button"
                  onClick={() =>
                    onChange({ ...filters, assignees: toggleInArray(filters.assignees, '__unassigned__') })
                  }
                  className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <span>No assignee</span>
                  {filters.assignees.includes('__unassigned__') && (
                    <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                  )}
                </button>
                {collaborators
                  .filter((u) => !q || (u.name ?? u.login).toLowerCase().includes(q))
                  .map((u) => (
                    <button
                      key={u.login}
                      type="button"
                      onClick={() => onChange({ ...filters, assignees: toggleInArray(filters.assignees, u.login) })}
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <UserAvatar user={u} size={18} />
                        <span className="truncate">{u.name ?? u.login}</span>
                      </span>
                      {filters.assignees.includes(u.login) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}

            {category === 'milestone' && (
              <>
                <SubHeader title="Milestone" onBack={() => setCategory('menu')} />
                <button
                  type="button"
                  onClick={() =>
                    onChange({ ...filters, milestones: toggleInArray(filters.milestones, '__none__') })
                  }
                  className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <span>No milestone</span>
                  {filters.milestones.includes('__none__') && (
                    <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                  )}
                </button>
                {milestones
                  .filter((m) => !q || m.title.toLowerCase().includes(q))
                  .map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        onChange({ ...filters, milestones: toggleInArray(filters.milestones, m.number) })
                      }
                      className="w-full flex items-center justify-between px-2.5 h-[31px] rounded-[7px] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Diamond className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span className="truncate">{m.title}</span>
                      </span>
                      {filters.milestones.includes(m.number) && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const SubHeader: React.FC<{ title: string; onBack: () => void }> = ({ title, onBack }) => (
  <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-muted)] flex items-center justify-between">
    <span>{title}</span>
    <button type="button" onClick={onBack} className="hover:text-[var(--text-primary)] cursor-pointer">
      Back
    </button>
  </div>
);

/** Active filter chips strip — only shown when filters or search are active */
export const FilterBar: React.FC<FilterBarProps> = ({
  filters,
  onChange,
  milestones,
  searchInputRef,
  onSaveView,
}) => {
  const [savingView, setSavingView] = useState(false);
  const [viewName, setViewName] = useState('');

  const hasActiveFilters =
    filters.search.trim() !== '' ||
    filters.statuses.length > 0 ||
    filters.states.length > 0 ||
    filters.types.length > 0 ||
    filters.priorities.length > 0 ||
    filters.labels.length > 0 ||
    filters.assignees.length > 0 ||
    filters.milestones.length > 0 ||
    Boolean(filters.locked) ||
    Boolean(filters.hasComments);

  if (!hasActiveFilters) return null;

  const handleSaveViewSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!viewName.trim() || !onSaveView) return;
    onSaveView(viewName.trim());
    setViewName('');
    setSavingView(false);
  };

  return (
    <div className="min-h-[38px] px-5 py-1.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 flex-wrap bg-[var(--bg-canvas)]">
      <div className="flex items-center gap-1.5 flex-wrap">
        {filters.statuses.length > 0 && (
          <SegmentedChip
            field="Status"
            op="is"
            value={filters.statuses.map((s) => NATIVE_STATE_META[s].label).join(', ')}
            onRemove={() => onChange({ ...filters, statuses: [] })}
          />
        )}
        {filters.states.length > 0 && (
          <SegmentedChip
            field="State"
            op="is"
            value={filters.states
              .map((s) =>
                s === 'open'
                  ? 'Open'
                  : s === 'completed'
                    ? 'Completed'
                    : s === 'not_planned'
                      ? 'Not planned'
                      : 'Closed'
              )
              .join(', ')}
            onRemove={() => onChange({ ...filters, states: [] })}
          />
        )}
        {filters.types.length > 0 && (
          <SegmentedChip
            field="Type"
            op="is"
            value={filters.types.map((t) => (t === '__none__' ? 'No type' : t)).join(', ')}
            onRemove={() => onChange({ ...filters, types: [] })}
          />
        )}
        {filters.priorities.length > 0 && (
          <SegmentedChip
            field="Priority"
            op="is"
            value={filters.priorities.map((p) => PRIORITY_META[p].shortLabel).join(', ')}
            onRemove={() => onChange({ ...filters, priorities: [] })}
          />
        )}
        {filters.labels.length > 0 && (
          <SegmentedChip
            field="Label"
            op="includes"
            value={filters.labels.join(', ')}
            onRemove={() => onChange({ ...filters, labels: [] })}
          />
        )}
        {filters.assignees.length > 0 && (
          <SegmentedChip
            field="Assignee"
            op="is"
            value={filters.assignees.map((a) => (a === '__unassigned__' ? 'Unassigned' : `@${a}`)).join(', ')}
            onRemove={() => onChange({ ...filters, assignees: [] })}
          />
        )}
        {filters.milestones.length > 0 && (
          <SegmentedChip
            field="Milestone"
            op="is"
            value={filters.milestones
              .map((m) => (m === '__none__' ? 'None' : milestones.find((ms) => ms.number === m)?.title ?? `#${m}`))
              .join(', ')}
            onRemove={() => onChange({ ...filters, milestones: [] })}
          />
        )}
        {filters.locked && (
          <SegmentedChip field="Locked" op="is" value="true" onRemove={() => onChange({ ...filters, locked: null })} />
        )}
        {filters.hasComments && (
          <SegmentedChip
            field="Comments"
            op=">"
            value="0"
            onRemove={() => onChange({ ...filters, hasComments: null })}
          />
        )}

        <button
          type="button"
          onClick={() => onChange(DEFAULT_FILTERS)}
          className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 cursor-pointer"
        >
          Clear
        </button>
      </div>

      <div className="flex items-center gap-2">
        {onSaveView && !savingView && (
          <button
            type="button"
            onClick={() => setSavingView(true)}
            className="flex items-center gap-1 h-[24px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <BookmarkPlus className="w-3 h-3" />
            <span>Save view</span>
          </button>
        )}

        {savingView && (
          <form onSubmit={handleSaveViewSubmit} className="flex items-center gap-1">
            <input
              type="text"
              autoFocus
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
              placeholder="View name..."
              className="h-[24px] w-[140px] px-2 rounded-[6px] bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="submit"
              className="h-[24px] px-2.5 rounded-[6px] bg-[var(--accent)] text-white text-[11.5px] font-medium cursor-pointer"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setSavingView(false)}
              className="h-[24px] px-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        {filters.search.trim() !== '' && (
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="search"
              value={filters.search}
              onChange={(e) => onChange({ ...filters, search: e.target.value })}
              placeholder="Filter issues…"
              aria-label="Filter issues"
              className="h-[25px] w-[180px] pl-7 pr-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12px] text-[var(--text-primary)] outline-none"
            />
          </div>
        )}
      </div>
    </div>
  );
};

const SegmentedChip: React.FC<{
  field: string;
  op: string;
  value: string;
  onRemove: () => void;
}> = ({ field, op, value, onRemove }) => (
  <span className="inline-flex items-center h-[24px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] overflow-hidden divide-x divide-[var(--border-subtle)]">
    <span className="px-2 text-[var(--text-secondary)]">{field}</span>
    <span className="px-1.5 text-[var(--text-muted)]">{op}</span>
    <span className="px-2 text-[var(--text-primary)] font-medium max-w-[160px] truncate">{value}</span>
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove ${field} filter`}
      className="px-2 h-full flex items-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
    >
      <X className="w-3 h-3" />
    </button>
  </span>
);
