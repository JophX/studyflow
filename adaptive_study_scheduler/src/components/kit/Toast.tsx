import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

/* The toast that reports a change, with an Undo when the change has an opposite (Era 3: universal undo through
   opposite commands). One toast at a time: a newer report replaces the older, and an older undo is not offered for a
   state the newer change may already have moved on from.

   `undo` runs the inverse command and returns what to say afterwards (or throws with the reason); the toast shows
   that outcome instead of vanishing, so a failed undo is never silent. */

export interface ToastOptions {
  undo?: () => Promise<string | void>;
  /** One more thing the moment invites (2026-10-02: "Start Re-exam 2 now" after a block finished early). Runs and closes. */
  action?: { label: string; run: () => void };
  /** ms; defaults to 3.2 s, or 6 s when there is an Undo to reach for. */
  duration?: number;
  tone?: 'plain' | 'warn';
}

interface ToastState { id: number; msg: string; opts: ToastOptions }

const Ctx = createContext<(msg: string, opts?: ToastOptions) => void>(() => {});
/* THE LAST UNDO (Q63, 2026-10-02): Ctrl/Cmd+Z runs the Undo the latest toast offered, for a minute after it, even once
   the toast itself has gone (it shows for 6 s). The same opposite command, so it can never undo the wrong thing. */
const UndoCtx = createContext<() => void>(() => {});

export const useToast = () => useContext(Ctx);
export const useUndoLast = () => useContext(UndoCtx);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [t, setT] = useState<ToastState | null>(null);
  const [undoing, setUndoing] = useState(false);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUndo = useRef<{ run: () => Promise<string | void>; at: number } | null>(null);

  const show = useCallback((msg: string, opts: ToastOptions = {}) => {
    const id = ++seq.current;
    setUndoing(false);
    setT({ id, msg, opts });
    if (opts.undo) lastUndo.current = { run: opts.undo, at: Date.now() };
    if (timer.current) clearTimeout(timer.current);
    const ms = opts.duration ?? (opts.action ? 9000 : opts.undo ? 6000 : 3200);
    timer.current = setTimeout(() => setT((cur) => (cur && cur.id === id ? null : cur)), ms);
  }, []);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const runUndo = async () => {
    if (!t?.opts.undo || undoing) return;
    if (lastUndo.current && lastUndo.current.run === t.opts.undo) lastUndo.current = null;
    setUndoing(true);
    try {
      const said = await t.opts.undo();
      show(typeof said === 'string' && said ? said : 'Undone.');
    } catch (e: any) {
      show('Could not undo: ' + (e?.message || 'check the connection.'), { tone: 'warn', duration: 6000 });
    }
  };

  const undoLast = useCallback(() => {
    const u = lastUndo.current;
    if (!u || Date.now() - u.at > 60000) { show('Nothing to undo.'); return; }
    lastUndo.current = null;
    setT(null);
    u.run().then((said) => show(typeof said === 'string' && said ? said : 'Undone.'))
      .catch((e: any) => show('Could not undo: ' + (e?.message || 'check the connection.'), { tone: 'warn', duration: 6000 }));
  }, [show]);

  return (
    <Ctx.Provider value={show}>
    <UndoCtx.Provider value={undoLast}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-20 z-[60] flex justify-center lg:bottom-6">
        {t && (
          <div role="status" data-toast className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-surface bg-ink px-4 py-3 text-small text-on-ink shadow-overlay ${t.opts.tone === 'warn' ? 'ring-2 ring-attention' : ''}`}>
            <span className="min-w-0 font-medium">{t.msg}</span>
            {t.opts.action && (
              <button type="button" data-toast-action onClick={() => { const a = t.opts.action!; setT(null); a.run(); }}
                className="shrink-0 rounded-control bg-on-ink px-2.5 py-1 font-semibold text-ink hover:opacity-90 cursor-pointer">
                {t.opts.action.label}
              </button>
            )}
            {t.opts.undo && (
              <button type="button" data-toast-undo onClick={runUndo} disabled={undoing} className="shrink-0 rounded-control px-2 py-0.5 font-semibold underline-offset-2 hover:underline cursor-pointer disabled:opacity-60">
                {undoing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Undo'}
              </button>
            )}
          </div>
        )}
      </div>
    </UndoCtx.Provider>
    </Ctx.Provider>
  );
};
