import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownNarrowWide, ArrowUpNarrowWide, Kanban, List, SlidersHorizontal } from 'lucide-react';
import type { DisplayOptions, GroupByOption, OrderByOption } from '../types/github';
import { SelectMenu } from './SelectMenu';

interface DisplayOptionsPopoverProps {
  display: DisplayOptions;
  onChange: (next: DisplayOptions) => void;
}

const PROPERTY_CHIPS: { key: keyof DisplayOptions; label: string }[] = [
  { key: 'showPriority', label: 'Priority' },
  { key: 'showType', label: 'Type' },
  { key: 'showId', label: 'ID' },
  { key: 'showLabels', label: 'Labels' },
  { key: 'showPullRequests', label: 'PRs' },
  { key: 'showProject', label: 'Project' },
  { key: 'showMilestone', label: 'Milestone' },
  { key: 'showTasks', label: 'Tasks' },
  { key: 'showComments', label: 'Comments' },
  { key: 'showReactions', label: 'Reactions' },
  { key: 'showUpdated', label: 'Updated' },
  { key: 'showAssignee', label: 'Assignee' },
];

export const DisplayOptionsPopover: React.FC<DisplayOptionsPopoverProps> = ({ display, onChange }) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.cubic-popover')) return;
      if (containerRef.current && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Display options"
        aria-label="Display options"
        className={`w-[29px] h-[29px] flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
          open
            ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
            : 'bg-transparent border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div className="cubic-popover absolute right-0 top-[calc(100%+6px)] z-50 w-[304px] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] p-3.5 space-y-3">
          {/* Layout 2-up Segmented Toggle */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onChange({ ...display, layout: 'list' })}
              className={`flex flex-col items-center justify-center gap-1 py-2 rounded-[6px] border text-[12px] font-medium transition-colors cursor-pointer ${
                display.layout === 'list'
                  ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <List className="w-4 h-4" />
              <span>List</span>
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...display, layout: 'board' })}
              className={`flex flex-col items-center justify-center gap-1 py-2 rounded-[6px] border text-[12px] font-medium transition-colors cursor-pointer ${
                display.layout === 'board'
                  ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Kanban className="w-4 h-4" />
              <span>Board</span>
            </button>
          </div>

          {/* Grouping & Ordering */}
          <div className="space-y-2 pt-1 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] text-[var(--text-secondary)]">Grouping</span>
              <SelectMenu<GroupByOption>
                ariaLabel="Grouping"
                variant="pill"
                align="right"
                menuWidth={176}
                searchable={false}
                value={display.groupBy}
                onChange={(groupBy) => onChange({ ...display, groupBy })}
                options={[
                  { value: 'state', label: 'Status' },
                  { value: 'type', label: 'Type' },
                  { value: 'priority', label: 'Priority' },
                  { value: 'assignee', label: 'Assignee' },
                  { value: 'milestone', label: 'Milestone' },
                  { value: 'label', label: 'Label' },
                  { value: 'repo', label: 'Repository' },
                  { value: 'none', label: 'No grouping' },
                ]}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] text-[var(--text-secondary)]">Ordering</span>
              <div className="flex items-center gap-1">
                <SelectMenu<OrderByOption>
                  ariaLabel="Ordering"
                  variant="pill"
                  align="right"
                  menuWidth={154}
                  searchable={false}
                  value={display.orderBy}
                  onChange={(orderBy) => onChange({ ...display, orderBy })}
                  options={[
                    { value: 'updated', label: 'Updated' },
                    { value: 'created', label: 'Created' },
                    { value: 'priority', label: 'Priority' },
                    { value: 'comments', label: 'Comments' },
                    { value: 'number', label: 'Issue #' },
                  ]}
                />
                <button
                  type="button"
                  onClick={() =>
                    onChange({ ...display, orderDir: display.orderDir === 'desc' ? 'asc' : 'desc' })
                  }
                  title={`Sort ${display.orderDir === 'desc' ? 'descending' : 'ascending'}`}
                  className="w-[26px] h-[26px] flex items-center justify-center rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {display.orderDir === 'desc' ? (
                    <ArrowDownNarrowWide className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowUpNarrowWide className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Toggle Switches */}
          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-[12.5px] text-[var(--text-secondary)]">Show sub-issues</span>
              <button
                type="button"
                role="switch"
                aria-checked={display.showSubIssues}
                onClick={() => onChange({ ...display, showSubIssues: !display.showSubIssues })}
                className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${
                  display.showSubIssues ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`block w-3 h-3 rounded-full bg-white transition-transform ${
                    display.showSubIssues ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </button>
            </label>

            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-[12.5px] text-[var(--text-secondary)]">Show closed issues</span>
              <button
                type="button"
                role="switch"
                aria-checked={display.showClosed}
                onClick={() => onChange({ ...display, showClosed: !display.showClosed })}
                className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${
                  display.showClosed ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`block w-3 h-3 rounded-full bg-white transition-transform ${
                    display.showClosed ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </button>
            </label>
          </div>

          {/* Display Properties Chips */}
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="text-[11.5px] font-medium text-[var(--text-muted)]">Display properties</div>
            <div className="flex flex-wrap gap-1.5">
              {PROPERTY_CHIPS.map((chip) => {
                const active = Boolean(display[chip.key]);
                return (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => onChange({ ...display, [chip.key]: !active })}
                    className={`h-[24px] px-2 rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer border ${
                      active
                        ? 'bg-[var(--bg-surface)] border-[var(--border-default)] text-[var(--text-primary)]'
                        : 'bg-transparent border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
