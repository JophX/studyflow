/* THE RED ZONE (Q81, 2026-10-06). The student works in runs: one thing until it feels done, then the next, and does not
   want the plan to say "time to switch". What they do want ("it is there as a safety net, because I am unreliable when it
   comes to judging how much work I need to do and when"): to be told when staying on this any longer means something
   else can no longer be ready by its date.

   So, for the work NOT being done now: in order of due date, everything due by each date must fit in the free time
   before that date (classes, exams, their own events and the night are not free). The latest moment to switch is the
   latest start that still holds it all; past it, something is short. Earliest-deadline-first, the same test the
   planner's deficit telemetry makes (F-60). Pure: a probe reads the numbers and the words. */

import { fmtDuration } from './duration';

/** notBeforeMs (Q97): a step that cannot start before then (it opens later, or comes after a session) */
export interface RZTask { id: string; title: string; dueMs: number; needMin: number; notBeforeMs?: number }
export interface RZBusy { startMs: number; endMs: number }
/** The night, as clock times ("23:20" to "07:20"). */
export interface RZSleep { start: string; end: string }

export type RZLevel = 'clear' | 'soon' | 'now' | 'short';
export interface RedZone {
  level: RZLevel;
  /** the latest moment to switch to the work below and still have it ready (null when it is already short) */
  latestMs: number | null;
  /** the date that binds, and the work due by it (the soonest first) */
  dueMs: number;
  tasks: RZTask[];
  needMin: number;
  /** free minutes from now to that date */
  freeMin: number;
}

const MIN = 60000;
const DAY = 86400000;
const clock = (s: string, fallback: number) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
};

/** The night's intervals that touch [fromMs, toMs], in local time. */
function nights(fromMs: number, toMs: number, sleep: RZSleep): RZBusy[] {
  const s = clock(sleep.start, 23 * 60 + 20), e = clock(sleep.end, 7 * 60 + 20);
  const out: RZBusy[] = [];
  const d = new Date(fromMs); d.setHours(0, 0, 0, 0);
  for (let day = d.getTime() - DAY; day <= toMs; day += DAY) {
    const at = (m: number, plus = 0) => { const x = new Date(day + plus); x.setHours(0, 0, 0, 0); return x.getTime() + m * MIN; };
    if (s > e) out.push({ startMs: at(s), endMs: at(e, DAY + 3600000) });   // across midnight (the +1 h survives a DST day)
    else out.push({ startMs: at(s), endMs: at(e) });
  }
  return out;
}

/** Free intervals of [fromMs, toMs]: the night and every busy entry taken out, oldest first. */
export function freeIntervals(fromMs: number, toMs: number, busy: RZBusy[], sleep: RZSleep): RZBusy[] {
  if (!(toMs > fromMs)) return [];
  const cuts = busy.concat(nights(fromMs, toMs, sleep))
    .filter((b) => b.endMs > fromMs && b.startMs < toMs)
    .sort((a, b) => a.startMs - b.startMs);
  const out: RZBusy[] = [];
  let at = fromMs;
  for (const c of cuts) {
    if (c.startMs > at) out.push({ startMs: at, endMs: Math.min(c.startMs, toMs) });
    at = Math.max(at, c.endMs);
    if (at >= toMs) break;
  }
  if (at < toMs) out.push({ startMs: at, endMs: toMs });
  return out.filter((x) => x.endMs - x.startMs >= MIN);
}

export const freeMinutes = (fromMs: number, toMs: number, busy: RZBusy[], sleep: RZSleep): number =>
  Math.floor(freeIntervals(fromMs, toMs, busy, sleep).reduce((n, x) => n + (x.endMs - x.startMs), 0) / MIN);

/** The latest start at or after nowMs from which the free time before dueMs still holds needMin; null when even now
    it does not. Walks back from the date over free time. */
export function latestStart(needMin: number, dueMs: number, nowMs: number, busy: RZBusy[], sleep: RZSleep): number | null {
  const free = freeIntervals(nowMs, dueMs, busy, sleep);
  let left = needMin * MIN;
  for (let i = free.length - 1; i >= 0; i--) {
    const len = free[i].endMs - free[i].startMs;
    if (len >= left) return free[i].endMs - left;
    left -= len;
  }
  return left <= 0 ? nowMs : null;
}

/**
 * Where the work not being done now stands. null when nothing is due inside the horizon.
 * @param soonMin  how long before the latest switch it is said (quietly)
 */
export function redZone(o: {
  nowMs: number; tasks: RZTask[]; busy: RZBusy[]; sleep: RZSleep;
  /** the work being done now: left out (its own time is what is being spent) */
  currentTaskId?: string | null;
  horizonDays?: number; soonMin?: number;
}): RedZone | null {
  const horizon = o.nowMs + (o.horizonDays ?? 7) * DAY;
  /* A STEP WHOSE OWN WINDOW CANNOT HOLD IT (Q124, 2026-10-15). The post-workshop survey can start only when the workshop
     ends, and its date is the workshop's end: 0 min, whatever is done now. The red zone said "won't fit ... Every hour
     here makes it shorter" in every run, which was false (no hour here changes it). Switching cannot help such a step,
     so the red zone, which is about switching, leaves it out; its date is asked once (passport_attention window_empty). */
  const helpless = (t: RZTask) => !!t.notBeforeMs && t.notBeforeMs > o.nowMs && freeMinutes(t.notBeforeMs, t.dueMs, o.busy, o.sleep) < t.needMin;
  const due = o.tasks
    .filter((t) => t.id !== o.currentTaskId && t.needMin >= 1 && t.dueMs > o.nowMs && t.dueMs <= horizon && !helpless(t))
    .sort((a, b) => a.dueMs - b.dueMs);
  if (!due.length) return null;
  let worst: RedZone | null = null;
  let need = 0;
  for (let k = 0; k < due.length; k++) {
    need += due[k].needMin;
    // the work due at the same moment binds together
    if (k + 1 < due.length && due[k + 1].dueMs === due[k].dueMs) continue;
    const by = due[k].dueMs;
    const freeMin = freeMinutes(o.nowMs, by, o.busy, o.sleep);
    const latest = latestStart(need, by, o.nowMs, o.busy, o.sleep);
    const tasks = due.slice(0, k + 1);
    if (latest === null) {
      // already short: the earliest date that is short is what is said
      return { level: 'short', latestMs: null, dueMs: by, tasks, needMin: need, freeMin };
    }
    if (!worst || (worst.latestMs as number) > latest) worst = { level: 'clear', latestMs: latest, dueMs: by, tasks, needMin: need, freeMin };
  }
  if (!worst) return null;
  const lead = (worst.latestMs as number) - o.nowMs;
  worst.level = lead <= 5 * MIN ? 'now' : lead <= (o.soonMin ?? 60) * MIN ? 'soon' : 'clear';
  return worst;
}

const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
function dayWords(ms: number, nowMs: number): string {
  const d = new Date(ms), n = new Date(nowMs);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const tmr = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1);
  if (same(d, n)) return `today ${hhmm(ms)}`;
  if (same(d, tmr)) return `tomorrow ${hhmm(ms)}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${hhmm(ms)}`;
}
const names = (ts: RZTask[]) => (ts.length <= 2 ? ts.map((t) => t.title).join(' and ') : `${ts[0].title} and ${ts.length - 1} more`);

/** The line Focus shows: the facts, plainly (the student wants the real numbers, not comfort). */
export function redZoneWords(z: RedZone, nowMs: number): { headline: string; detail: string } {
  const what = names(z.tasks);
  const by = dayWords(z.dueMs, nowMs);
  if (z.level === 'short') {
    return {
      headline: `${what} won't fit before ${by}`,
      detail: `${fmtDuration(z.needMin)} of work left, ${fmtDuration(z.freeMin)} free until then. Every hour here makes it shorter.`,
    };
  }
  const at = hhmm(z.latestMs as number);
  if (z.level === 'now') {
    return { headline: `Switch now to keep ${what} on time`, detail: `${fmtDuration(z.needMin)} of work left, due ${by}. Past ${at} it no longer fits.` };
  }
  return { headline: `Switch by ${at} to keep ${what} on time`, detail: `${fmtDuration(z.needMin)} of work left, due ${by}.` };
}
