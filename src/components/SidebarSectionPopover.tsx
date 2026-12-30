import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { AnchoredPopover } from './AnchoredPopover';

export interface SidebarCustomizeItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  visible: boolean;
  onToggle: () => void;
  onOpen: () => void;
}

export interface SidebarCustomizeFooterAction {
  label: string;
  onClick: () => void;
  tone?: 'default' | 'accent';
}

interface SidebarSectionPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  title: string;
  subtitle?: string;
  items: SidebarCustomizeItem[];
  footerActions?: SidebarCustomizeFooterAction[];
}

export const SidebarSectionPopover: React.FC<SidebarSectionPopoverProps> = ({
  open,
  onClose,
  anchorRef,
  title,
  subtitle = 'Show in sidebar',
  items,
  footerActions = [],
}) => {
  return (
    <AnchoredPopover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      width={236}
      placement="right-start"
      className="p-1.5"
    >
      <div className="px-2 pt-1 pb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
          {title}
        </span>
        <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">{subtitle}</span>
      </div>

      <div className="space-y-0.5" role="group" aria-label={`Customize ${title} sidebar items`}>
        {items.map((item) => (
          <div
            key={item.key}
            className="group/item flex items-center rounded-[7px] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={item.visible}
              onClick={item.onToggle}
              className="flex-1 min-w-0 flex items-center gap-2 h-[30px] pl-2 pr-1 text-left cursor-pointer"
            >
              <span
                className={`w-[15px] h-[15px] rounded-[4px] flex items-center justify-center shrink-0 transition-colors ${
                  item.visible
                    ? 'bg-[var(--accent)] border border-[var(--accent)] text-white'
                    : 'bg-transparent border border-[var(--border-strong)] text-transparent'
                }`}
              >
                <Check className="w-[10.5px] h-[10.5px]" strokeWidth={2.75} />
              </span>
              <span
                className={`shrink-0 flex items-center ${
                  item.visible ? 'text-[var(--text-muted)]' : 'text-[var(--text-faint)]'
                }`}
              >
                {item.icon}
              </span>
              <span
                className={`text-[12.5px] truncate ${
                  item.visible ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                }`}
              >
                {item.label}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                item.onOpen();
                onClose();
              }}
              title={`Open ${item.label}`}
              aria-label={`Open ${item.label}`}
              className="w-[24px] h-[24px] mr-1 flex items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer shrink-0"
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>

      {footerActions.length > 0 && (
        <>
          <div className="my-1.5 border-t border-[var(--border-subtle)]" />
          <div className="space-y-0.5">
            {footerActions.map((action) => (
              <button
                key={action.label}
                type="button"
                onClick={action.onClick}
                className={`w-full flex items-center px-2 h-[28px] rounded-[7px] text-[12px] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  action.tone === 'accent'
                    ? 'text-[var(--accent-fg)] font-medium'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {action.label}
              </button>
            ))}
          </div>
        </>
      )}
    </AnchoredPopover>
  );
};
