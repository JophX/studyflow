/* A CHANGE STAYS CHANGED (Q64, 2026-10-02). The app draws a change before the server has it (a tick, a block pushed to
   tomorrow, a skip, a lecture marked) and sends it; the server answers seconds later. Other answers keep arriving in that
   time that were asked for BEFORE the change: the timetable read the app starts when it opens, a replan, the refresh
   after a Passport edit. Each redrew the whole plan from what the server knew when it was asked, so a block ticked while
   the opening timetable read was out came back unticked when the read landed, a block pushed to tomorrow came back to
   today, and an Undo pressed while a replan was out was undone again by that replan (driven on the 2026-10-02 snapshot).

   Every change drawn before the server has it is held here and laid over every plan the server sends, until a plan
   ASKED FOR after the server confirmed the change arrives: that plan has the change itself. A change the server refuses
   is let go (its caller puts the screen back). Held changes are absolute ("done", "12:15 tomorrow", "removed"), never
   steps, so laying one over a plan that already has it changes nothing.

   Moments order the two: `moment()` is taken when a change is confirmed and when a plan is asked for. Pure; no React. */

export type HeldKind = 'block' | 'task' | 'item';
export interface HoldToken { key: string; at: number }
interface Held {
  key: string;
  kind: HeldKind;
  id: string;
  /** the fields as the change left them; null: the thing is gone */
  patch: Record<string, unknown> | null;
  at: number;
  madeWall: number;
  confirmedAt: number | null;
  confirmedWall: number;
}

let clock = 0;
/** A moment in this page's life. Changes and the requests that redraw the plan take one, so they can be ordered. */
export function moment(): number { return ++clock; }

const held = new Map<string, Held>();
/* a confirmed change a reply could not have seen is held this long at most (a replan on production takes ~10 s);
   one never confirmed nor refused (a lost reply) is let go after ten minutes */
const CONFIRMED_MS = 2 * 60000;
const UNANSWERED_MS = 10 * 60000;

/** Hold a change to one aspect of one thing ("done", "time", "state", "exists"); a newer change to it replaces it. */
export function hold(kind: HeldKind, id: string, aspect: string, patch: Record<string, unknown> | null): HoldToken {
  const key = `${kind}:${id}:${aspect}`;
  const at = moment();
  held.set(key, { key, kind, id: String(id), patch, at, madeWall: Date.now(), confirmedAt: null, confirmedWall: 0 });
  return { key, at };
}

/** The server has it: hold it only over replies asked for before now. A token a newer change has replaced does nothing. */
export function confirmHeld(tok: HoldToken | null | undefined): void {
  const h = tok ? held.get(tok.key) : undefined;
  if (!h || h.at !== tok!.at) return;
  h.confirmedAt = moment();
  h.confirmedWall = Date.now();
}

/** The server refused it, or it was taken back: stop holding it now. */
export function letGo(tok: HoldToken | null | undefined): void {
  const h = tok ? held.get(tok.key) : undefined;
  if (h && h.at === tok!.at) held.delete(tok!.key);
}

/** Confirm the held change to this aspect if it still says what the server was sent (the outbox, after a reload). */
export function confirmIfSame(kind: HeldKind, id: string, aspect: string, same: (patch: Record<string, unknown> | null) => boolean): void {
  const h = held.get(`${kind}:${id}:${aspect}`);
  if (h && h.confirmedAt === null && same(h.patch)) { h.confirmedAt = moment(); h.confirmedWall = Date.now(); }
}

/** Stop holding whatever this aspect holds (a change kept on this device that the server refused when it was sent). */
export function releaseHeld(kind: HeldKind, id: string, aspect: string): void {
  held.delete(`${kind}:${id}:${aspect}`);
}

/** A plan asked for at `askedAt` has arrived: what it already has is let go. Unknown (null): it is assumed to have none. */
export function settleHeld(askedAt: number | null): void {
  const now = Date.now();
  held.forEach((h, k) => {
    if (h.confirmedAt !== null && ((askedAt !== null && askedAt > h.confirmedAt) || now - h.confirmedWall > CONFIRMED_MS)) held.delete(k);
    else if (h.confirmedAt === null && now - h.madeWall > UNANSWERED_MS) held.delete(k);
  });
}

/** The list as the server sent it, with every held change laid over it, oldest first. */
export function layOver<T extends { id: string }>(kind: HeldKind, list: T[]): T[] {
  if (!held.size) return list;
  const mine = Array.from(held.values()).filter((h) => h.kind === kind).sort((a, b) => a.at - b.at);
  if (!mine.length) return list;
  const gone = new Set<string>();
  const patches = new Map<string, Record<string, unknown>>();
  mine.forEach((h) => {
    if (h.patch === null) { gone.add(h.id); patches.delete(h.id); return; }
    gone.delete(h.id);
    patches.set(h.id, { ...(patches.get(h.id) || {}), ...h.patch });
  });
  return list.filter((x) => !gone.has(String(x.id))).map((x) => {
    const p = patches.get(String(x.id));
    return p ? { ...x, ...p } : x;
  });
}

/** How many changes are held (a probe's view, and the outbox's). */
export function heldCount(): number { return held.size; }
export function heldKeys(): string[] { return Array.from(held.keys()); }
