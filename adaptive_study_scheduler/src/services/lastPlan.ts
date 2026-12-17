/* THE PLAN THIS DEVICE LAST SAW (Q56, 2026-10-02). Google sends the page only when the server has answered, and building
   the plan there cost seconds on every open after a change; now the page carries the plan only when the server already
   has it cached. When it does not, the app draws this copy at once, says it is updating, and replaces it with the live
   plan a few seconds later (and then saves that one here). Nothing reads it as the truth: a change is always sent to
   the server, which answers with the real world.

   Kept under a key that does not change with each deploy (the read cache's does), so the first open after a deploy is
   instant too. Storage failures (private window, full quota) only mean there is no copy to draw from. */

const KEY = 'sf_last_plan_v1';
/* a copy bigger than this is not kept: the read cache shares the same storage */
const MAX_CHARS = 2_500_000;

export interface LastPlan { at: number; cockpit: any }

export function readLastPlan(): LastPlan | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && typeof v.at === 'number' && v.cockpit && typeof v.cockpit === 'object' ? v : null;
  } catch { return null; }
}

export function saveLastPlan(cockpit: any, at: number = Date.now()): void {
  try {
    if (!cockpit || typeof cockpit !== 'object' || cockpit.status === 'error') return;
    if (!Array.isArray(cockpit.dayStream) && !Array.isArray(cockpit.openTasks)) return;
    const raw = JSON.stringify({ at, cockpit });
    if (raw.length > MAX_CHARS) return;
    localStorage.setItem(KEY, raw);
  } catch { /* no copy this time */ }
}

/** "14:02", or "yesterday 21:40", or "Mon 18:05": when the drawn copy is from, said only while it is being replaced. */
export function planAgeWords(at: number, nowMs: number = Date.now()): string {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day0 = new Date(nowMs); day0.setHours(0, 0, 0, 0);
  if (at >= day0.getTime()) return hm;
  if (at >= day0.getTime() - 86400000) return `yesterday ${hm}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${hm}`;
}
