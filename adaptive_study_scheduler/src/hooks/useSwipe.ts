import { useEffect, useRef, type RefObject } from 'react';

/* A SIDEWAYS FLICK (Q61, 2026-10-02). On a phone, Today's days were reached only through the small arrows at the top.
   A clear horizontal flick on the day now moves a day: left for the next, right for the one before, like turning a page.
   Clear means: more than 70 px, nearly flat (sideways at least 1.8 times as far as down), and quick (under 0.7 s), so a
   scroll that drifts never turns a day. Never from a field, from something that scrolls sideways itself (a row of
   options), or from an element that opts out (data-no-swipe). */

export function useSwipe(ref: RefObject<HTMLElement | null>, handlers: { onLeft: () => void; onRight: () => void }): void {
  const h = useRef(handlers);
  h.current = handlers;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let x0 = 0, y0 = 0, t0 = 0, active = false;
    const blocked = (t: EventTarget | null) => {
      for (let n = t as HTMLElement | null; n && n !== el; n = n.parentElement) {
        if (n.matches && n.matches('input, textarea, select, [role="dialog"], [data-no-swipe]')) return true;
        const ox = getComputedStyle(n).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && n.scrollWidth > n.clientWidth + 2) return true;
      }
      return false;
    };
    const start = (e: TouchEvent) => {
      active = e.touches.length === 1 && !blocked(e.target);
      if (!active) return;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
    };
    const end = (e: TouchEvent) => {
      if (!active) return;
      active = false;
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - x0, dy = t.clientY - y0;
      if (Math.abs(dx) > 70 && Math.abs(dx) > 1.8 * Math.abs(dy) && Date.now() - t0 < 700) {
        if (dx < 0) h.current.onLeft(); else h.current.onRight();
      }
    };
    const cancel = () => { active = false; };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchend', end, { passive: true });
    el.addEventListener('touchcancel', cancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', cancel);
    };
  }, [ref]);
}

/** The new day slides in from the side it came from (no animation with reduced motion). */
export function slideIn(el: HTMLElement | null, dir: number): void {
  if (!el || !dir || typeof el.animate !== 'function') return;
  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.animate([{ transform: `translateX(${dir > 0 ? 28 : -28}px)`, opacity: 0.4 }, { transform: 'translateX(0)', opacity: 1 }],
    { duration: 240, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
}
