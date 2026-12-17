import { fmtDuration } from './duration';
/* THE OUTLOOK: what will be ready by each deadline, in words (2026-09-27).

   Living the student's week forward (scratch/overhaul/sim_days.js) showed the app knew, a week ahead, that the re-exam
   would be half prepared and the missed assignment would wait a month -- and said "Capacity Deficit: 176 chunks
   (146.7h) unserviceable" about an exam four weeks away. This turns the engine's outlook (scheduling_engine.js
   _forecastOutlook) into rows a student reads in a second: each deadline in the urgent window with how much of it is
   ready by then at their own daily limit, the overdue work with when it would be done, and the one lever that changes
   it (their daily limit), with what each step buys. Pure: no React, no transport, so a probe reads the exact words. */

export interface OutlookItem {
  id: string;
  title: string;
  course?: string | null;
  kind?: string | null;
  dueAtMs: number;
  overdue?: boolean;
  needMin: number;
  /** already done (ticked blocks, Focus): shown so progress moves the row, not only the forecast */
  doneMin?: number;
  getsMin: number;
  readyOnMs?: number | null;
}

export interface Outlook {
  dailyLimitChunks: number;
  dailyLimitMin: number;
  freeMinPerDay?: number;
  windowDays: number;
  items: OutlookItem[];
  shortCount: number;
  urgentCount?: number;
  suggestLimit?: number | null;
  suggestLimitMin?: number | null;
  options?: { limit: number; limitMin: number; short: number; readyMin?: number; calendarBound?: boolean }[];
  readyMin?: number;
  needMin?: number;
}

export type OutlookTone = 'ok' | 'short' | 'overdue';

export interface OutlookRow {
  id: string;
  title: string;
  course: string | null;
  when: string;
  tone: OutlookTone;
  /** 0..1, how much of the work is ready by its date (overdue: always 0 until done) */
  ready: number;
  words: string;
}

export interface OutlookLever {
  limit: number;
  words: string;
  /** "Plan 6 a day" */
  action: string;
}

export interface OutlookView {
  headline: string;
  detail: string;
  tone: OutlookTone;
  rows: OutlookRow[];
  levers: OutlookLever[];
}

const DAY = 86400000;
/** "3 h 20 min", "45 min", "16 h": exact to the 5 minutes below 10 hours, whole hours above (the header and this
    card said 3.3h and 3.5 h for the same limit). */
/** A duration in the app's one way (duration.ts, Q63). */
export function fmtHours(min: number): string {
  return fmtDuration(min);
}
function fmtDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

export function toOutlookView(o: Outlook | null | undefined, nowMs: number): OutlookView | null {
  if (!o || !Array.isArray(o.items) || o.items.length === 0) return null;
  const rows: OutlookRow[] = o.items.map((i) => {
    if (i.overdue) {
      const done = i.readyOnMs ? `done by ${fmtDay(i.readyOnMs)} at this pace` : 'no room for it yet at this pace';
      return { id: i.id, title: i.title, course: i.course || null, when: `overdue since ${fmtDay(i.dueAtMs)}`, tone: 'overdue', ready: 0,
        words: `${fmtHours(i.needMin)} left, ${done}` };
    }
    const done = i.doneMin || 0;
    const total = done + i.needMin;
    const ready = total > 0 ? Math.min(1, (done + i.getsMin) / total) : 1;
    const ok = i.getsMin + 1 >= i.needMin;
    const doneWords = done >= 30 ? `${fmtHours(done)} done · ` : '';
    const days = Math.max(0, Math.ceil((i.dueAtMs - nowMs) / DAY));
    return { id: i.id, title: i.title, course: i.course || null, when: `${fmtDay(i.dueAtMs)} · ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}`,
      tone: ok ? 'ok' : 'short', ready,
      words: ok ? `${doneWords}ready in time (${fmtHours(total)})` : `${doneWords}${fmtHours(done + i.getsMin)} of ${fmtHours(total)} ready by then` };
  });
  const short = rows.filter((r) => r.tone === 'short').length;
  const overdue = rows.filter((r) => r.tone === 'overdue').length;
  const limitWords = `${o.dailyLimitChunks} blocks a day (${fmtHours(o.dailyLimitMin)})`;
  const levers: OutlookLever[] = [];
  const opts = o.options || [];
  if (short > 0 && opts.length) {
    /* Two steps a student can weigh: a moderate one (two more a day), and the one where everything here is ready (or
       the most the settings allow). Each says what it buys in HOURS ready before these deadlines, because "3 of 3 still
       short" hid that two more a day would have made 10 more hours ready. */
    const base = o.readyMin ?? 0;
    const gain = (x: { readyMin?: number }) => Math.max(0, (x.readyMin ?? base) - base);
    const step = opts.find((x) => x.limit === o.dailyLimitChunks + 2) || opts[0];
    const last = opts[opts.length - 1];
    const say = (x: { limit: number; limitMin: number; short: number; readyMin?: number; calendarBound?: boolean }) => x.short === 0
      ? `${x.limit} a day (up to ${fmtHours(x.limitMin)} on the days that need it): everything here is ready in time`
      : `${x.limit} a day (up to ${fmtHours(x.limitMin)}): ${fmtHours(gain(x))} more ready in time${x === last && last.short > 0
        ? (x.calendarBound ? '. That is the most your free time allows; for the rest, drop something or free up time' : ' (the most your settings allow)') : ''}`;
    if (step && step !== last && gain(step) > 0) levers.push({ limit: step.limit, action: `Plan ${step.limit} a day`, words: say(step) });
    if (gain(last) > 0 || last.short === 0) levers.push({ limit: last.limit, action: `Plan ${last.limit} a day`, words: say(last) });
  }
  const headline = short > 0
    ? `${short} of ${rows.length - overdue} deadline${rows.length - overdue === 1 ? '' : 's'} in the next ${o.windowDays} days won’t be ready at ${limitWords}`
    : overdue > 0
      ? `${overdue} overdue, the rest of the next ${o.windowDays} days is ready in time`
      : `Everything due in the next ${o.windowDays} days is ready in time`;
  const detail = short > 0
    ? 'Exams and deadlines closest to now come first, then overdue work. Raise your daily limit, or drop something, and the plan follows.'
    : overdue > 0 ? 'Overdue work is planned as soon as there is room after the deadlines of the next days.' : `At ${limitWords}.`;
  return { headline, detail, tone: short > 0 ? 'short' : overdue > 0 ? 'overdue' : 'ok', rows, levers };
}
