import React, { useEffect, useRef } from 'react';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}

/**
 * Native <dialog> wrapper following Modern Web Guidance:
 * - Uses showModal() for native top-layer, inert background, Esc handling, and focus restoration
 * - Supports closedby="any" + pointerdown/pointerup light-dismiss fallback for browsers without closedBy
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open,
  onClose,
  ariaLabel,
  maxWidthClass = 'w-[min(92vw,600px)]',
  children,
}) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Light-dismiss fallback when closedBy is not supported
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    const hasNativeClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    if (!hasNativeClosedBy) {
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      if (!hasNativeClosedBy) {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      }
    };
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-label={ariaLabel}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="cubic-dialog"
    >
      {open && (
        <div
          className={`${maxWidthClass} rounded-[16px] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-modal)] border border-[var(--border-default)] overflow-hidden`}
        >
          {children}
        </div>
      )}
    </dialog>
  );
};
