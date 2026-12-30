import React from 'react';
import { Keyboard, X } from 'lucide-react';
import { ModalDialog } from './ModalDialog';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS = [
  {
    title: 'General',
    items: [
      { keys: ['⌘', 'K'], label: 'Open command palette & fuzzy search' },
      { keys: ['C'], label: 'Create new issue' },
      { keys: ['F'], label: 'Add filter' },
      { keys: ['/'], label: 'Focus issue filter search' },
      { keys: ['V'], label: 'Toggle List / Board layout' },
      { keys: ['?'], label: 'Show keyboard shortcuts' },
      { keys: ['Esc'], label: 'Go back / close modal / clear selection' },
    ],
  },
  {
    title: 'List Navigation & Editing',
    items: [
      { keys: ['J', '↓'], label: 'Move focus down' },
      { keys: ['K', '↑'], label: 'Move focus up' },
      { keys: ['Enter'], label: 'Open focused issue' },
      { keys: ['X'], label: 'Select / deselect focused issue for bulk actions' },
    ],
  },
  {
    title: 'Navigation Chords',
    items: [
      { keys: ['G', 'I'], label: 'Go to Inbox' },
      { keys: ['G', 'M'], label: 'Go to My Issues' },
      { keys: ['G', 'A'], label: 'Go to All Issues' },
      { keys: ['G', 'R'], label: 'Go to Pull Requests' },
      { keys: ['G', 'D'], label: 'Go to Reports' },
      { keys: ['G', 'P'], label: 'Go to Projects' },
      { keys: ['G', 'O'], label: 'Go to Milestones' },
      { keys: ['G', 'L'], label: 'Go to Labels' },
      { keys: ['G', 'S'], label: 'Go to Settings' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => (
  <ModalDialog open={open} onClose={onClose} ariaLabel="Keyboard shortcuts" maxWidthClass="w-[min(92vw,520px)]">
    <div className="flex flex-col">
      <div className="px-4 h-[44px] border-b border-[var(--border-subtle)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Keyboard className="w-4 h-4 text-[var(--accent-fg)]" />
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)]">Keyboard shortcuts</h1>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="w-6 h-6 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-4 space-y-5 max-h-[70vh] overflow-y-auto">
        {GROUPS.map((group) => (
          <div key={group.title} className="space-y-2">
            <h2 className="text-[11.5px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
              {group.title}
            </h2>
            <div className="space-y-1.5">
              {group.items.map((item) => (
                <div key={item.label} className="flex items-center justify-between text-[13px]">
                  <span className="text-[var(--text-secondary)]">{item.label}</span>
                  <span className="flex items-center gap-1">
                    {item.keys.map((k) => (
                      <kbd key={k} className="kbd-key">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  </ModalDialog>
);
