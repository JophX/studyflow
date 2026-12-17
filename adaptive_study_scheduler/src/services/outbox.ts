/* NO TAP IS LOST (Q65, 2026-10-02). On a phone between lectures the connection drops, and a tick sent then failed with
   "Not saved": the tick was put back, and unless the student noticed and ticked again, the time they studied was never
   counted. A change that is safe to send twice (a tick, a lecture marked) is now kept on this device when it cannot be
   sent, the screen keeps showing it, and it is sent in order as soon as it can be: on a timer that waits longer each try,
   when the browser says it is online again, when the app comes back to the front, and on the next open.

   Only TRANSPORT failures are kept (no answer at all), and a BUSY answer (S11, 2026-11-11: the planner held the server's
   one lock and the save was answered "busy, nothing was changed"; the tap was dropped): busy changed nothing, so it is
   sent again, later. An answer that refuses the change is final: it is dropped and said. While anything waits, every
   later change of these kinds waits behind it, so the server sees them in the order
   they were made (a tick and its undo can never arrive the wrong way round). */

export interface OutItem { id: string; action: string; params: Record<string, unknown>; at: number; tries: number }

/** The changes that may wait: sending one twice ends in the same state as sending it once. The passport writes are
    (S11): each carries a requestId (backendBridge.callServerDurable) and the server answers a resend of one it already
    wrote without applying it again (passport_state.js _psMutate). */
export const PASSPORT_DURABLE = ['passport_record_step', 'passport_edit_node', 'passport_add_node', 'passport_remove_node',
  'passport_attendance', 'passport_skip_attempt', 'passport_apply_patch', 'passport_link_task'];
export const DURABLE_ACTIONS = new Set<string>(['reflect_session', 'mark_lecture', ...PASSPORT_DURABLE]);
/** The actions whose resend the server recognises by `requestId`. */
export const REQUEST_ID_ACTIONS = new Set<string>(PASSPORT_DURABLE);

const KEY = 'sf_outbox_v1';
let items: OutItem[] = load();
const listeners = new Set<() => void>();

function load(): OutItem[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x) => x && typeof x.action === 'string' && x.params) : [];
  } catch { return []; }
}
function save() {
  try { if (typeof localStorage !== 'undefined') { if (items.length) localStorage.setItem(KEY, JSON.stringify(items)); else localStorage.removeItem(KEY); } } catch { /* memory only */ }
  listeners.forEach((f) => { try { f(); } catch { /* a listener never breaks the outbox */ } });
}

export function outboxItems(): OutItem[] { return items; }
export function outboxSize(): number { return items.length; }
export function subscribeOutbox(f: () => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }

export function enqueue(action: string, params: Record<string, unknown>): OutItem {
  const it: OutItem = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), action, params, at: Date.now(), tries: 0 };
  items = items.concat([it]);
  save();
  return it;
}

/* The sender is given from outside (backendBridge.callServer) so this file has no import cycle and a probe can drive it. */
type Send = (action: string, params: Record<string, unknown>) => Promise<any>;
type Refused = (res: any) => string | null;
type Busy = (res: any) => boolean;
let sender: Send | null = null;
let refusedOf: Refused = () => null;
let busyOf: Busy = () => false;
let draining = false;
let timer: ReturnType<typeof setTimeout> | null = null;

export function configureOutbox(send: Send, refused: Refused, busy?: Busy): void {
  sender = send;
  refusedOf = refused;
  if (busy) busyOf = busy;
  if (items.length) drainSoon(2000);
}

function announce(name: string, detail: Record<string, unknown>) {
  try { if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent(name, { detail })); } catch { /* no DOM */ }
}

export function drainSoon(ms = 0): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void drain(); }, ms);
}

/** Send what waits, oldest first; stop at the first failed or busy send and try again later (5 s, 10 s, 20 s ... up to a minute). */
export async function drain(): Promise<void> {
  if (draining || !sender || !items.length) return;
  draining = true;
  try {
    while (items.length) {
      const it = items[0];
      let res: any;
      let again = false;
      try {
        res = await sender(it.action, it.params);
        again = busyOf(res);   // busy: nothing was changed; it waits and is sent again
      } catch {
        again = true;
      }
      if (again) {
        items = [{ ...it, tries: it.tries + 1 }].concat(items.filter((x) => x.id !== it.id));
        save();
        drainSoon(Math.min(60000, 5000 * Math.pow(2, Math.min(4, it.tries))));
        return;
      }
      items = items.filter((x) => x.id !== it.id);
      save();
      const why = refusedOf(res);
      announce(why ? 'studyflow:outbox-refused' : 'studyflow:outbox-sent', { action: it.action, params: it.params, message: why, res });
    }
  } finally {
    draining = false;
  }
}

// where there is a page to listen to (a probe's bare window has no listeners: the outbox then drains on its timer only)
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('online', () => drainSoon(500));
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && items.length) drainSoon(500); });
}
