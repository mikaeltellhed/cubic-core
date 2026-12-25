import React, { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Filter, Lock, MessageSquare, Search, X } from 'lucide-react';
import type {
  GitHubLabel,
  GitHubMilestone,
  GitHubUser,
  IssueFilterState,
  PriorityLevel,
  WorkflowStatus,
} from '../types/github';
import { DEFAULT_FILTERS } from '../types/github';
import {
  getDisplayLabels,
  PRIORITY_META,
  PRIORITY_ORDER,
  WORKFLOW_STATUS_META,
  WORKFLOW_STATUS_ORDER,
} from '../utils/priority';
import { PriorityIcon, StatusIcon, UserAvatar } from './Icons';

interface FilterBarProps {
  filters: IssueFilterState;
  onChange: (next: IssueFilterState) => void;
  labels: GitHubLabel[];
  milestones: GitHubMilestone[];
  collaborators: GitHubUser[];
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onSaveView?: (name: string) => void;
}

type PickerCategory = 'menu' | 'status' | 'priority' | 'label' | 'assignee' | 'milestone' | 'state';

export const FilterBar: React.FC<FilterBarProps> = ({
  filters,
  onChange,
  labels,
  milestones,
  collaborators,
  searchInputRef,
  onSaveView,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [category, setCategory] = useState<PickerCategory>('menu');
  const [savingView, setSavingView] = useState(false);
  const [viewName, setViewName] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setCategory('menu');
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const hasActiveFilters =
    filters.search.trim() !== '' ||
    filters.states.length > 0 ||
    filters.statuses.length > 0 ||
    filters.priorities.length > 0 ||
    filters.labels.length > 0 ||
    filters.assignees.length > 0 ||
    filters.milestones.length > 0 ||
    filters.locked !== null && filters.locked !== undefined ||
    filters.hasComments !== null && filters.hasComments !== undefined;

  const displayLabels = labels.filter((l) => getDisplayLabels([l.name]).length > 0);
  const uniqueLabels = Array.from(new Map(displayLabels.map((l) => [l.name.toLowerCase(), l])).values());

  const toggleInArray = <T,>(arr: T[], val: T): T[] =>
    arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];

  const handleSaveViewSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!viewName.trim() || !onSaveView) return;
    onSaveView(viewName.trim());
    setViewName('');
    setSavingView(false);
  };

  return (
    <div className="min-h-[36px] px-4 py-1.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 flex-wrap bg-[var(--bg-canvas)]">
      <div className="flex items-center gap-1.5 flex-wrap">
        {/* Filter Picker Trigger */}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => {
              setMenuOpen((v) => !v);
              setCategory('menu');
            }}
            className="flex items-center gap-1.5 h-[24px] px-2 rounded-[5px] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <Filter className="w-3 h-3" />
            <span>Filter</span>
          </button>

          {menuOpen && (
            <div className="cubic-popover absolute left-0 top-[calc(100%+4px)] z-40 w-[236px] rounded-[9px] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)] py-1 text-[12.5px]">
              {category === 'menu' && (
                <>
                  {(
                    [
                      ['status', 'Workflow Status'],
                      ['state', 'GitHub State'],
                      ['priority', 'Priority'],
                      ['label', 'Label'],
                      ['assignee', 'Assignee'],
                      ['milestone', 'Milestone'],
                    ] as [PickerCategory, string][]
                  ).map(([cat, label]) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className="w-full flex items-center justify-between px-3 h-[30px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <span>{label}</span>
                      <span className="text-[var(--text-muted)]">›</span>
                    </button>
                  ))}
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      onChange({ ...filters, locked: filters.locked ? null : true });
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2 px-3 h-[30px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    <span>Locked conversation</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onChange({ ...filters, hasComments: filters.hasComments ? null : true });
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2 px-3 h-[30px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    <span>Has comments</span>
                  </button>
                </>
              )}

              {category === 'status' && (
                <div className="max-h-[260px] overflow-y-auto">
                  <div className="px-3 py-1 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>Status</span>
                    <button type="button" onClick={() => setCategory('menu')} className="hover:text-[var(--text-primary)] cursor-pointer">
                      Back
                    </button>
                  </div>
                  {WORKFLOW_STATUS_ORDER.map((s: WorkflowStatus) => {
                    const active = filters.statuses.includes(s);
                    return (
                      <button
                        key={s}
                        type="button"
                        onClick={() => onChange({ ...filters, statuses: toggleInArray(filters.statuses, s) })}
                        className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 text-[var(--text-primary)]">
                          <StatusIcon status={s} size={13} />
                          <span>{WORKFLOW_STATUS_META[s].label}</span>
                        </span>
                        {active && <span className="text-[var(--accent)]">✓</span>}
                      </button>
                    );
                  })}
                </div>
              )}

              {category === 'state' && (
                <div>
                  <div className="px-3 py-1 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>GitHub State</span>
                    <button type="button" onClick={() => setCategory('menu')} className="hover:text-[var(--text-primary)] cursor-pointer">
                      Back
                    </button>
                  </div>
                  {(
                    [
                      ['open', 'Open'],
                      ['closed', 'All Closed'],
                      ['completed', 'Closed as completed'],
                      ['not_planned', 'Closed as not planned'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => onChange({ ...filters, states: toggleInArray(filters.states, val) })}
                      className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="text-[var(--text-primary)]">{label}</span>
                      {filters.states.includes(val) && <span className="text-[var(--accent)]">✓</span>}
                    </button>
                  ))}
                </div>
              )}

              {category === 'priority' && (
                <div>
                  <div className="px-3 py-1 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>Priority</span>
                    <button type="button" onClick={() => setCategory('menu')} className="hover:text-[var(--text-primary)] cursor-pointer">
                      Back
                    </button>
                  </div>
                  {PRIORITY_ORDER.map((p: PriorityLevel) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => onChange({ ...filters, priorities: toggleInArray(filters.priorities, p) })}
                      className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 text-[var(--text-primary)]">
                        <PriorityIcon priority={p} size={13} />
                        <span>{PRIORITY_META[p].label}</span>
                      </span>
                      {filters.priorities.includes(p) && <span className="text-[var(--accent)]">✓</span>}
                    </button>
                  ))}
                </div>
              )}

              {category === 'label' && (
                <div className="max-h-[260px] overflow-y-auto">
                  <div className="px-3 py-1 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>Labels</span>
                    <button type="button" onClick={() => setCategory('menu')} className="hover:text-[var(--text-primary)] cursor-pointer">
                      Back
                    </button>
                  </div>
                  {uniqueLabels.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => onChange({ ...filters, labels: toggleInArray(filters.labels, l.name) })}
                      className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 text-[var(--text-primary)] truncate">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: `#${l.color}` }} />
                        <span className="truncate">{l.name}</span>
                      </span>
                      {filters.labels.includes(l.name) && <span className="text-[var(--accent)]">✓</span>}
                    </button>
                  ))}
                </div>
              )}

              {category === 'assignee' && (
                <div className="max-h-[260px] overflow-y-auto">
                  <div className="px-3 py-1 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>Assignee</span>
                    <button type="button" onClick={() => setCategory('menu')} className="hover:text-[var(--text-primary)] cursor-pointer">
                      Back
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...filters, assignees: toggleInArray(filters.assignees, '__unassigned__') })
                    }
                    className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="text-[var(--text-secondary)]">Unassigned</span>
                    {filters.assignees.includes('__unassigned__') && <span className="text-[var(--accent)]">✓</span>}
                  </button>
                  {collaborators.map((u) => (
                    <button
                      key={u.login}
                      type="button"
                      onClick={() => onChange({ ...filters, assignees: toggleInArray(filters.assignees, u.login) })}
                      className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 text-[var(--text-primary)]">
                        <UserAvatar user={u} size={16} />
                        <span>{u.name ?? u.login}</span>
                      </span>
                      {filters.assignees.includes(u.login) && <span className="text-[var(--accent)]">✓</span>}
                    </button>
                  ))}
                </div>
              )}

              {category === 'milestone' && (
                <div className="max-h-[260px] overflow-y-auto">
                  <div className="px-3 py-1 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>Milestone</span>
                    <button type="button" onClick={() => setCategory('menu')} className="hover:text-[var(--text-primary)] cursor-pointer">
                      Back
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...filters, milestones: toggleInArray(filters.milestones, '__none__') })
                    }
                    className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="text-[var(--text-secondary)]">No milestone</span>
                    {filters.milestones.includes('__none__') && <span className="text-[var(--accent)]">✓</span>}
                  </button>
                  {milestones.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChange({ ...filters, milestones: toggleInArray(filters.milestones, m.number) })}
                      className="w-full flex items-center justify-between px-3 h-[29px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="text-[var(--text-primary)] truncate">{m.title}</span>
                      {filters.milestones.includes(m.number) && <span className="text-[var(--accent)]">✓</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Active Segmented Filter Chips */}
        {filters.statuses.length > 0 && (
          <SegmentedChip
            field="Status"
            op="is"
            value={filters.statuses.map((s) => WORKFLOW_STATUS_META[s].label).join(', ')}
            onRemove={() => onChange({ ...filters, statuses: [] })}
          />
        )}
        {filters.states.length > 0 && (
          <SegmentedChip
            field="State"
            op="is"
            value={filters.states.join(', ')}
            onRemove={() => onChange({ ...filters, states: [] })}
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

        {hasActiveFilters && (
          <button
            type="button"
            onClick={() => onChange(DEFAULT_FILTERS)}
            className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {/* Right side: Inline Search & Save View */}
      <div className="flex items-center gap-2">
        {hasActiveFilters && onSaveView && !savingView && (
          <button
            type="button"
            onClick={() => setSavingView(true)}
            className="flex items-center gap-1 h-[24px] px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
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
              className="h-[24px] w-[140px] px-2 rounded-[5px] bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="submit"
              className="h-[24px] px-2 rounded-[5px] bg-[var(--accent)] text-white text-[11.5px] font-medium cursor-pointer"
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

        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="search"
            value={filters.search}
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            placeholder="Filter issues..."
            aria-label="Filter issues"
            className="h-[25px] w-[180px] focus:w-[230px] transition-all pl-7 pr-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
        </div>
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
  <span className="inline-flex items-center h-[23px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[11.5px] overflow-hidden divide-x divide-[var(--border-subtle)]">
    <span className="px-1.5 text-[var(--text-secondary)]">{field}</span>
    <span className="px-1.5 text-[var(--text-muted)]">{op}</span>
    <span className="px-1.5 text-[var(--text-primary)] font-medium max-w-[160px] truncate">{value}</span>
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove ${field} filter`}
      className="px-1.5 h-full flex items-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
    >
      <X className="w-3 h-3" />
    </button>
  </span>
);
