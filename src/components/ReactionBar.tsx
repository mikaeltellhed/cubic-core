import React, { useState } from 'react';
import { SmilePlus } from 'lucide-react';
import type { ReactionContent, ReactionSummary } from '../types/github';
import { REACTION_LIST } from '../types/github';

interface ReactionBarProps {
  reactions: ReactionSummary;
  onToggle: (content: ReactionContent) => void;
  compact?: boolean;
}

export const ReactionBar: React.FC<ReactionBarProps> = ({ reactions, onToggle, compact = false }) => {
  const [pickerOpen, setPickerOpen] = useState(false);

  const activeReactions = REACTION_LIST.filter((r) => (reactions[r.content] ?? 0) > 0);

  return (
    <div className="flex items-center flex-wrap gap-1.5">
      <div className="relative">
        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          title="Add reaction"
          aria-label="Add reaction"
          className={`inline-flex items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)] transition-colors cursor-pointer ${
            compact ? 'w-[24px] h-[24px]' : 'w-[26px] h-[26px]'
          }`}
        >
          <SmilePlus className="w-3.5 h-3.5" />
        </button>

        {pickerOpen && (
          <div
            onMouseLeave={() => setPickerOpen(false)}
            className="cubic-popover absolute left-0 bottom-[calc(100%+6px)] z-40 flex items-center gap-0.5 p-1 rounded-[11px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)]"
          >
            {REACTION_LIST.map((item) => {
              const reacted = reactions.viewerReactions.includes(item.content);
              return (
                <button
                  key={item.content}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    setPickerOpen(false);
                    onToggle(item.content);
                  }}
                  className={`w-7 h-7 flex items-center justify-center rounded-[5px] text-[14px] hover:bg-[var(--bg-hover)] cursor-pointer ${
                    reacted ? 'bg-[var(--accent-soft)]' : ''
                  }`}
                >
                  {item.emoji}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {activeReactions.map((item) => {
        const count = reactions[item.content] ?? 0;
        const reacted = reactions.viewerReactions.includes(item.content);
        return (
          <button
            key={item.content}
            type="button"
            title={item.label}
            onClick={() => onToggle(item.content)}
            className={`inline-flex items-center gap-1 rounded-full border text-[11.5px] tabular-nums transition-colors cursor-pointer ${
              compact ? 'h-[23px] px-2' : 'h-[25px] px-2.5'
            } ${
              reacted
                ? 'bg-[var(--accent-soft)] border-[var(--accent)]/60 text-[var(--text-primary)]'
                : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-default)]'
            }`}
          >
            <span className="text-[12.5px] leading-none">{item.emoji}</span>
            <span>{count}</span>
          </button>
        );
      })}
    </div>
  );
};
