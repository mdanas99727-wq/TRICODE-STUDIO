import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

export interface PortalPopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  placement?: PopoverPlacement;
  gap?: number;
  margin?: number;
  className?: string;
  zIndex?: number;
  children: React.ReactNode;
}

export interface ComputedPopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
  flipped: boolean;
}

/**
 * Pure positioning helper clamped strictly inside the viewport with margins.
 * Auto-flips vertically when the preferred side lacks room.
 */
export function computeClampedPopoverPosition(input: {
  anchorRect: { top: number; bottom: number; left: number; right: number; width: number; height: number };
  popWidth: number;
  popHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  placement: PopoverPlacement;
  gap?: number;
  margin?: number;
}): ComputedPopoverPosition {
  const gap = input.gap ?? 6;
  const margin = input.margin ?? 12;
  const { anchorRect, popWidth, popHeight, viewportWidth, viewportHeight, placement } = input;

  const preferTop = placement.startsWith('top');
  const alignEnd = placement.endsWith('end');

  const spaceAbove = Math.max(0, anchorRect.top - gap - margin);
  const spaceBelow = Math.max(0, viewportHeight - anchorRect.bottom - gap - margin);

  let openTop = preferTop;
  let flipped = false;
  if (preferTop && popHeight > spaceAbove && spaceBelow > spaceAbove) {
    openTop = false;
    flipped = true;
  } else if (!preferTop && popHeight > spaceBelow && spaceAbove > spaceBelow) {
    openTop = true;
    flipped = true;
  }

  const availableHeight = openTop ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(160, Math.min(viewportHeight - margin * 2, availableHeight || viewportHeight - margin * 2));
  const effectiveHeight = Math.min(popHeight, maxHeight);

  let top = openTop ? anchorRect.top - gap - effectiveHeight : anchorRect.bottom + gap;
  top = Math.max(margin, Math.min(viewportHeight - margin - effectiveHeight, top));

  const effectiveWidth = Math.min(popWidth, Math.max(160, viewportWidth - margin * 2));
  let left = alignEnd ? anchorRect.right - effectiveWidth : anchorRect.left;
  left = Math.max(margin, Math.min(viewportWidth - margin - effectiveWidth, left));

  return {
    top: Math.round(top),
    left: Math.round(left),
    maxHeight: Math.round(maxHeight),
    flipped,
  };
}

export const PortalPopover: React.FC<PortalPopoverProps> = ({
  open,
  anchorRef,
  onClose,
  placement = 'bottom-end',
  gap = 6,
  margin = 12,
  className = '',
  zIndex = 50,
  children,
}) => {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<ComputedPopoverPosition | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor || typeof window === 'undefined') return;
    const anchorRect = anchor.getBoundingClientRect();
    const popEl = popoverRef.current;
    const popWidth = popEl?.offsetWidth || 340;
    const popHeight = popEl?.scrollHeight || popEl?.offsetHeight || 360;

    setPos(
      computeClampedPopoverPosition({
        anchorRect,
        popWidth,
        popHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        placement,
        gap,
        margin,
      })
    );
  }, [anchorRef, placement, gap, margin]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const handleDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-portal-popover-child="true"]')) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    const handleViewportChange = () => updatePosition();

    document.addEventListener('mousedown', handleDocMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      document.removeEventListener('mousedown', handleDocMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open, anchorRef, onClose, updatePosition]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={popoverRef}
      style={{
        position: 'fixed',
        top: pos ? `${pos.top}px` : '-9999px',
        left: pos ? `${pos.left}px` : '-9999px',
        maxHeight: pos ? `${pos.maxHeight}px` : 'calc(100vh - 24px)',
        maxWidth: `calc(100vw - ${margin * 2}px)`,
        zIndex,
        visibility: pos ? 'visible' : 'hidden',
      }}
      className={className}
    >
      {children}
    </div>,
    document.body
  );
};
