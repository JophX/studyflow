import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import { useDismiss } from './useDismiss';

/* THE ⋯ MENU (Q16, 2026-09-29): the rare actions of a row or a card, one tap away, so the row itself shows only what it
   is. Items are always mounted (hidden while closed), so an id or data-attribute a smoke drives keeps working.

   OPEN, IT IS DRAWN AT THE PAGE'S TOP LEVEL (2026-10-01, found by explore_ui.js): a menu drawn inside its row could not
   rise above the rows after it when the row made its own stacking layer (a passport row at 80% opacity): the next row's
   "Passed" button sat on top of "Add a part" and a tap there marked the wrong assignment passed. A sheet that scrolls also
   clipped a menu near its bottom. Open, the menu is fixed beside its button in a portal on <body>, above every layer;
   closed, it stays in place, hidden. It opens upward when there is no room below, follows its button when the page
   scrolls, and closes once the button is out of sight, and on resize. */

export interface MenuItem {
  label: React.ReactNode;
  onClick: () => void;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  id?: string;
  /** data-* attributes kept on the item (the ones the smokes and probes find). */
  data?: Record<string, string>;
  /** A thin rule above this item. */
  divider?: boolean;
  /** A tooltip (and a handle a smoke may use). */
  title?: string;
}

export const Menu: React.FC<{ items: (MenuItem | null | false | undefined)[]; label?: string; className?: string; align?: 'left' | 'right'; trigger?: React.ReactNode; id?: string; triggerClass?: string }> = ({ items, label = 'More', className = '', align = 'right', trigger, id, triggerClass }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, ref, pop);

  // where the open menu goes: under its button (over it when there is no room below), aligned to its edge
  useLayoutEffect(() => {
    if (!open || !btn.current) { setPos(null); return; }
    const place = () => {
      const r = btn.current!.getBoundingClientRect();
      const h = pop.current ? pop.current.offsetHeight : 0;
      const below = r.bottom + 4 + h <= window.innerHeight - 8 || r.top - 4 - h < 8;
      const s: React.CSSProperties = { position: 'fixed', top: below ? r.bottom + 4 : Math.max(8, r.top - 4 - h) };
      if (align === 'right') s.right = Math.max(8, window.innerWidth - r.right); else s.left = Math.max(8, r.left);
      setPos(s);
    };
    place();
    const raf = requestAnimationFrame(place);   // again once the menu has its height
    const shut = () => setOpen(false);
    window.addEventListener('resize', shut);
    // a scroll moves the button: the menu follows it, and closes only once the button is out of sight. Closing on any
    // scroll shut the menu as it opened when a scroll landed just after the tap (the browser fires it a frame late;
    // content arriving under latency does the same), 2026-10-02.
    const visible = () => {
      const b = btn.current; if (!b) return false;
      const r = b.getBoundingClientRect(); if (!r.height) return false;
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      for (let p = b.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if (o === 'auto' || o === 'scroll' || o === 'hidden') {
          const q = p.getBoundingClientRect();
          if (cy < q.top || cy > q.bottom || cx < q.left || cx > q.right) return false;
        }
      }
      return cy >= 0 && cy <= window.innerHeight;
    };
    const onScroll = (e: Event) => {
      if (pop.current && e.target instanceof Node && pop.current.contains(e.target)) return;
      if (visible()) place(); else shut();
    };
    window.addEventListener('scroll', onScroll, true);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', shut); window.removeEventListener('scroll', onScroll, true); };
  }, [open, align]);

  const list = items.filter(Boolean) as MenuItem[];
  if (!list.length) return null;
  const body = (
    <div role="menu" hidden={!open} ref={pop}
      style={open ? (pos || { position: 'fixed', visibility: 'hidden' }) : undefined}
      className={open
        ? 'z-[70] w-60 rounded-surface border border-rule bg-surface p-1 shadow-overlay'
        : `absolute top-full z-50 mt-1 w-60 rounded-surface border border-rule bg-surface p-1 shadow-overlay ${align === 'right' ? 'right-0' : 'left-0'}`}>
      {list.map((it, i) => (
        <React.Fragment key={i}>
          {it.divider && <div className="my-1 h-px bg-rule" />}
          <button type="button" role="menuitem" id={it.id} title={it.title} disabled={it.disabled} {...Object.fromEntries(Object.entries(it.data || {}).map(([k, v]) => ['data-' + k, v]))}
            onClick={(e) => { e.stopPropagation(); setOpen(false); it.onClick(); }}
            className={`flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-small font-medium hover:bg-sunk cursor-pointer disabled:opacity-40 ${it.danger ? 'text-over' : 'text-ink'}`}>
            {it.icon && <span className="text-muted">{it.icon}</span>}
            {it.label}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
  return (
    <div className={`relative ${className}`} ref={ref}>
      <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} id={id} ref={btn}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className={triggerClass || "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-control px-1.5 text-muted transition-colors hover:bg-sunk hover:text-ink cursor-pointer"}>
        {trigger || <MoreHorizontal className="h-4 w-4" />}
      </button>
      {open && typeof document !== 'undefined' ? createPortal(body, document.body) : body}
    </div>
  );
};
