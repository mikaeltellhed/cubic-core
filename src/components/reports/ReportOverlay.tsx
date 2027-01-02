import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { OverlayPresentation, OverlaySize } from '../../services/reports/schema';

interface ReportOverlayProps {
  open: boolean;
  presentation: OverlayPresentation;
  size: OverlaySize;
  title?: string;
  subtitle?: string;
  anchorRect?: DOMRect | null;
  onDismiss: () => void;
  children: React.ReactNode;
}

const MODAL_WIDTH: Record<OverlaySize, string> = {
  sm: 'w-[min(92vw,480px)]',
  md: 'w-[min(92vw,660px)]',
  lg: 'w-[min(94vw,880px)]',
  xl: 'w-[min(95vw,1080px)]',
};

const DRAWER_WIDTH: Record<OverlaySize, string> = {
  sm: 'w-[min(94vw,420px)]',
  md: 'w-[min(94vw,560px)]',
  lg: 'w-[min(95vw,740px)]',
  xl: 'w-[min(96vw,900px)]',
};

const POPOVER_WIDTH: Record<OverlaySize, number> = {
  sm: 320,
  md: 420,
  lg: 540,
  xl: 640,
};

/**
 * Unified Report Overlay supporting `modal`, `drawer`, and `popover` presentations
 * with one consistent data & dismissal contract (`bind:` state variable).
 *
 * - `modal` and `drawer` both use native `<dialog>` `showModal()` for top-layer stacking,
 *   inert background, Escape handling, and focus restoration.
 * - `popover` floats anchored to the triggering element's rect, gracefully falling back
 *   to a centered `modal` when opened via URL deep-link with no anchor.
 */
export const ReportOverlay: React.FC<ReportOverlayProps> = ({
  open,
  presentation,
  size,
  title,
  subtitle,
  anchorRect,
  onDismiss,
  children,
}) => {
  // Popover opened from URL deep-link with no anchor gracefully falls back to modal
  const effectivePresentation: OverlayPresentation =
    presentation === 'popover' && !anchorRect ? 'modal' : presentation;

  const dialogRef = useRef<HTMLDialogElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const dismissedProgrammaticallyRef = useRef(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | null>(null);

  // Sync native `<dialog>` open/close state for `modal` and `drawer`
  useEffect(() => {
    if (effectivePresentation === 'popover') return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dismissedProgrammaticallyRef.current = false;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dismissedProgrammaticallyRef.current = true;
      dialog.close();
    }
  }, [open, effectivePresentation]);

  // Native `<dialog>` close + light-dismiss handler (idempotent; never double-fires onDismiss)
  useEffect(() => {
    if (effectivePresentation === 'popover') return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      if (dismissedProgrammaticallyRef.current) {
        dismissedProgrammaticallyRef.current = false;
        return;
      }
      onDismissRef.current();
    };

    const handleCancel = (e: Event) => {
      // Stop Escape from bubbling to ReportDetailView / App when dialog handles it
      e.stopPropagation();
    };

    // Light-dismiss backdrop click when clicking directly on the `<dialog>` element
    let downOnBackdrop = false;
    const onPointerDown = (e: PointerEvent) => {
      downOnBackdrop = e.target === dialog;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (downOnBackdrop && e.target === dialog) {
        dialog.close();
      }
      downOnBackdrop = false;
    };

    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [effectivePresentation]);

  // Popover positioning & viewport-safe repositioning on mount / resize / scroll
  useLayoutEffect(() => {
    if (!open || effectivePresentation !== 'popover' || !anchorRect) {
      setPopoverStyle(null);
      return;
    }
    const recompute = () => {
      const width = Math.min(POPOVER_WIDTH[size], window.innerWidth - 24);
      const measuredH = popoverRef.current?.getBoundingClientRect().height ?? 0;
      const estH = measuredH > 0 ? measuredH : 360;
      const pad = 12;

      let left = anchorRect.left;
      if (left + width > window.innerWidth - pad) {
        left = Math.max(pad, anchorRect.right - width);
      }
      left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));

      const openUp =
        window.innerHeight - anchorRect.bottom < estH + 12 && anchorRect.top > estH;
      const top = openUp
        ? Math.max(pad, anchorRect.top - estH - 8)
        : Math.max(pad, Math.min(window.innerHeight - estH - pad, anchorRect.bottom + 8));

      setPopoverStyle({ position: 'fixed', left, top, width, maxHeight: 'min(76vh, 620px)' });
    };

    recompute();
    const raf = window.requestAnimationFrame(recompute);
    window.addEventListener('resize', recompute);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', recompute);
    };
  }, [open, effectivePresentation, anchorRect, size]);

  useEffect(() => {
    if (!open || effectivePresentation !== 'popover') return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      // Don't dismiss when interacting with a portaled dropdown/popover child inside the popover
      if ((target as HTMLElement).closest?.('.cubic-popover')) return;
      onDismissRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onDismissRef.current();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, effectivePresentation]);

  const header = (
    <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b border-[var(--border-subtle)] shrink-0">
      <div className="min-w-0">
        {title && (
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] truncate">
            {title}
          </h2>
        )}
        {subtitle && (
          <p className="text-[12px] text-[var(--text-muted)] mt-0.5 truncate">{subtitle}</p>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Close"
        className="w-7 h-7 flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );

  // Presentation 3: Anchored Popover
  if (effectivePresentation === 'popover') {
    if (!open || !popoverStyle || typeof document === 'undefined') return null;
    return createPortal(
      <div
        ref={popoverRef}
        role="dialog"
        aria-label={title ?? 'Details'}
        data-cubic-overlay="true"
        style={popoverStyle}
        className="cubic-popover z-[110] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] flex flex-col overflow-hidden"
      >
        {header}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">{children}</div>
      </div>,
      document.body
    );
  }

  // Presentation 2: Slide-over Right Drawer (native `<dialog>`)
  if (effectivePresentation === 'drawer') {
    return (
      <dialog
        ref={dialogRef}
        aria-label={title ?? 'Details'}
        data-cubic-overlay={open ? 'true' : undefined}
        className={`fixed inset-0 m-0 ml-auto h-screen max-h-screen !max-w-none ${DRAWER_WIDTH[size]} bg-transparent p-0 overflow-visible backdrop:bg-[var(--dialog-backdrop)]`}
      >
        {open && (
          <div className="w-full h-full bg-[var(--bg-canvas)] text-[var(--text-primary)] border-l border-[var(--border-default)] shadow-[var(--shadow-modal)] flex flex-col overflow-hidden">
            {header}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">{children}</div>
          </div>
        )}
      </dialog>
    );
  }

  // Presentation 1: Centered Modal (native `<dialog>`)
  return (
    <dialog
      ref={dialogRef}
      aria-label={title ?? 'Details'}
      data-cubic-overlay={open ? 'true' : undefined}
      className={`cubic-dialog !max-w-none ${MODAL_WIDTH[size]}`}
    >
      {open && (
        <div className="w-full max-h-[88vh] rounded-[14px] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-[var(--shadow-modal)] border border-[var(--border-default)] flex flex-col overflow-hidden">
          {header}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">{children}</div>
        </div>
      )}
    </dialog>
  );
};
