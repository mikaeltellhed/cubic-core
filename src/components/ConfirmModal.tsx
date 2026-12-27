import React, { useEffect, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { ModalDialog } from './ModalDialog';

interface ConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
}) => {
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  // Focus Cancel by default on destructive dialogs so an accidental Enter doesn't confirm
  useEffect(() => {
    if (open) {
      setTimeout(() => cancelBtnRef.current?.focus(), 20);
    }
  }, [open]);

  const handleConfirm = async () => {
    await onConfirm();
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      ariaLabel={title}
      maxWidthClass="w-[min(92vw,440px)]"
    >
      <div className="flex flex-col">
        <div className="px-5 pt-4 pb-3 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            {tone === 'danger' && (
              <span className="w-8 h-8 rounded-full bg-[var(--danger-soft)] text-[var(--danger)] flex items-center justify-center shrink-0 mt-0.5">
                <AlertTriangle className="w-4 h-4" />
              </span>
            )}
            <div className="space-y-1.5 min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] leading-snug">
                {title}
              </h2>
              <div className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                {description}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 -mr-1 -mt-0.5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onClose}
            className="h-[32px] px-3.5 rounded-full text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            className={`h-[32px] px-4 rounded-full text-white text-[12.5px] font-medium cursor-pointer transition-colors ${
              tone === 'danger'
                ? 'bg-[var(--danger)] hover:opacity-90'
                : 'bg-[var(--accent)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
};
