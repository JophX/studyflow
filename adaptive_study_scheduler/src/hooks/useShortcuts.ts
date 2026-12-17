import { useEffect, useRef } from 'react';
import { anyLayerOpen } from '../components/kit/layers';

/* THE KEYBOARD (Q60). Ctrl/Cmd+K opens the palette from anywhere it can open; single keys act only when nothing is open
   on top (a sheet, a menu, the palette) and the student is not typing in a field, so a letter in a form is never a
   command. Focus keeps its own keys (Space, B): this is off while Focus is the screen. */

export interface ShortcutHandlers {
  palette: () => void;
  keys: () => void;
  tab: (i: number) => void;
  today: () => void;
  add: () => void;
  focus: () => void;
  /** Ctrl/Cmd+Z: the last change's Undo (Q63) */
  undo?: () => void;
}

export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

export function useShortcuts(enabled: boolean, handlers: ShortcutHandlers): void {
  const h = useRef(handlers);
  h.current = handlers;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        if (!anyLayerOpen()) { e.preventDefault(); h.current.palette(); }
        return;
      }
      if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        // in a field, Ctrl+Z is the field's own undo
        if (!anyLayerOpen() && !isTyping(e.target) && h.current.undo) { e.preventDefault(); h.current.undo(); }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (anyLayerOpen() || isTyping(e.target)) return;
      switch (e.key) {
        case '/': e.preventDefault(); h.current.palette(); break;
        case '?': e.preventDefault(); h.current.keys(); break;
        case '1': case '2': case '3': case '4': h.current.tab(Number(e.key) - 1); break;
        case 't': case 'T': h.current.today(); break;
        case 'n': case 'N': e.preventDefault(); h.current.add(); break;
        case 'f': case 'F': h.current.focus(); break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
