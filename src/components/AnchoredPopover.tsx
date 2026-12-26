import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface AnchoredPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  width?: number;
  placement?: 'bottom-start' | 'bottom-end' | 'left-start' | 'right-start' | 'top-start';
  children: React.ReactNode;
  className?: string;
}

/**
 * Viewport-aware portaled popover that never gets clipped by overflow-y-auto sidebars
 * or overflow-hidden modals. Automatically portals into the enclosing <dialog> if inside one.
 */
export const AnchoredPopover: React.FC<AnchoredPopoverProps> = ({
  open,
  onClose,
  anchorRef,
  width = 252,
  placement = 'bottom-end',
  children,
  className = '',
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties | null>(null);

  const computePosition = () => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const pad = 10;
    const estH = menuRef.current?.offsetHeight || 280;

    if (placement === 'right-start') {
      // Float cleanly to the right of the left sidebar (never clipped!)
      let left = rect.right + 10;
      if (left + width > window.innerWidth - pad) {
        left = Math.max(pad, window.innerWidth - width - pad);
      }
      let top = rect.top - 8;
      if (top + estH > window.innerHeight - pad) {
        top = Math.max(pad, window.innerHeight - estH - pad);
      }
      setStyle({ position: 'fixed', top, left, width });
      return;
    }

    if (placement === 'left-start') {
      // Float cleanly to the left of the right-hand Properties sidebar (never clipped!)
      let left = rect.left - width - 10;
      if (left < pad) {
        left = Math.max(pad, Math.min(rect.right - width, window.innerWidth - width - pad));
      }
      let top = rect.top - 4;
      if (top + estH > window.innerHeight - pad) {
        top = Math.max(pad, window.innerHeight - estH - pad);
      }
      setStyle({ position: 'fixed', top, left, width });
      return;
    }

    let left = placement === 'bottom-end' ? rect.right - width : rect.left;
    left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));

    const openUp =
      placement === 'top-start' ||
      (window.innerHeight - rect.bottom < estH + 12 && rect.top > estH);

    if (openUp) {
      setStyle({ position: 'fixed', bottom: window.innerHeight - rect.top + 6, left, width });
    } else {
      setStyle({ position: 'fixed', top: rect.bottom + 6, left, width });
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
    // Re-measure once rendered with real height
    const raf = requestAnimationFrame(computePosition);
    return () => cancelAnimationFrame(raf);
  }, [open, placement, width]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onReposition = () => computePosition();

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, onClose]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !style) return null;

  const portalTarget = anchorRef.current?.closest('dialog') ?? document.body;

  return createPortal(
    <div
      ref={menuRef}
      onClick={(e) => e.stopPropagation()}
      style={style}
      className={`cubic-popover z-[70] rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-popover)] shadow-[var(--shadow-popover)] overflow-hidden ${className}`}
    >
      {children}
    </div>,
    portalTarget
  );
};
