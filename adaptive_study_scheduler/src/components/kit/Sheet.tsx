import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { pushLayer } from './layers';

/* The only overlay (Era 3): a side sheet on a wide screen, a bottom sheet on a phone. One at a time (App holds a single
   open sheet), Escape and the backdrop close it, and focus moves into it on open and back on close. It is also the
   one thing in the app that casts a shadow.

   `Modal` below is the old name kept as a thin alias so the Phase 7 screens (Triage, Catch-up, course delete) keep
   their ids and their "Close" button, which the browser smoke drives. */

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Plain-text title for the dialog's accessible name when `title` is not a string. */
  label?: string;
  icon?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  id?: string;
  /** Wider sheet for tables (settings, diagnostics). */
  wide?: boolean;
  /** 'top': a box near the top of the screen, centred (the command palette, Q60); the side/bottom sheet otherwise. */
  placement?: 'side' | 'top';
  /** No header, body or footer of its own: the children are the whole panel (the palette draws its own field and list). */
  bare?: boolean;
}

export const Sheet: React.FC<SheetProps> = ({ open, onClose, title, subtitle, label, icon, footer, children, id, wide, placement = 'side', bare }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    // Escape closes this sheet only while it is the top layer (layers.ts)
    const layer = pushLayer(() => closeRef.current());
    const t = setTimeout(() => panelRef.current?.focus(), 0);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      clearTimeout(t);
      layer.remove();
      document.body.style.overflow = overflow;
      try { prev?.focus(); } catch { /* the opener may be gone */ }
    };
  }, [open]);

  if (!open) return null;
  const name = label || (typeof title === 'string' ? title : undefined);
  const top = placement === 'top';
  return (
    <div id={id} role="dialog" aria-modal="true" aria-label={name}
      className={`fixed inset-0 z-50 flex ${top ? 'items-start justify-center px-3 pt-3 sm:pt-[12vh]' : 'items-end justify-center md:items-stretch md:justify-end md:p-3'}`}>
      <div className="absolute inset-0 bg-ink/30" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        tabIndex={-1}
        /* Q16: on a wide screen a floating panel (a margin and rounded corners), on a phone a bottom sheet; 'top' is a
           centred box near the top on every screen (Q60) */
        className={top
          ? 'relative flex max-h-[min(70vh,560px)] w-full max-w-xl flex-col overflow-hidden rounded-sheet border border-rule bg-surface shadow-overlay outline-none'
          : `relative flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-sheet border border-rule bg-surface shadow-overlay outline-none md:max-h-none md:h-full md:rounded-sheet ${wide ? 'md:w-[760px]' : 'md:w-[480px]'}`}
      >
        {bare ? children : <>
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-rule md:hidden" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-4 sm:px-6 sm:pt-5">
          <div className="flex min-w-0 items-start gap-3">
            {icon && <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunk text-ink">{icon}</span>}
            <div className="min-w-0">
              <h2 className="text-title font-semibold tracking-tight text-ink">{title}</h2>
              {subtitle && <p className="mt-0.5 text-small text-muted">{subtitle}</p>}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-1 rounded-full p-2 text-muted hover:bg-sunk hover:text-ink cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-rule px-5 py-5 sm:px-6">{children}</div>
        {footer && <div className="border-t border-rule px-5 py-3 sm:px-6" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>{footer}</div>}
        </>}
      </div>
    </div>
  );
};

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  maxWidth?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
  id?: string;
}

/** The Phase 7 screens' overlay, now drawn as a Sheet. `maxWidth` wider than 2xl asks for the wide sheet. */
export const Modal: React.FC<ModalProps> = ({ isOpen, onClose, title, subtitle, icon, maxWidth, footer, children, id }) => (
  <Sheet open={isOpen} onClose={onClose} title={title} subtitle={subtitle} icon={icon} footer={footer} id={id} wide={!!maxWidth && /[3-7]xl/.test(maxWidth)}>
    {children}
  </Sheet>
);
