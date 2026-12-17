import { useEffect, type RefObject } from 'react';
import { pushLayer } from './layers';

/* Close a menu or popover the way every app does (2026-09-27, the student: "the ... menu does not disappear by clicking
   anywhere else"). The header used a transparent full-screen backdrop, but it lived inside the header, whose
   `backdrop-filter` (backdrop-blur) makes it the containing block of fixed children: the "full-screen" backdrop covered
   only the 56 px bar, so a click on the page never reached it. This listens on the document instead, which no CSS can
   confine: a pointer press outside `ref`'s element closes, and so does Escape.

   useDismiss(open, close, ref) -- `ref` is the element holding BOTH the trigger and the menu, so pressing the trigger
   toggles (its own onClick) instead of closing and immediately re-opening. */
/* `also`: more elements that count as inside (a menu drawn at the page's top level, Menu.tsx) */
export function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>, also?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent | MouseEvent | TouchEvent) => {
      const el = ref.current;
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      const more = also && also.current;
      if (more && e.target instanceof Node && more.contains(e.target)) return;
      close();
    };
    // capture: a click that another handler stops still closes the menu
    document.addEventListener('pointerdown', onPointer, true);
    // Escape closes this, not the sheet it is in (layers.ts)
    const layer = pushLayer(close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      layer.remove();
    };
  }, [open, close, ref, also]);
}
