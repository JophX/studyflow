/* THE FOCUS DAY ON SCREEN (Q128). The server shapes each day (scratch_inspect/focus_day.js: the midday reset, the hard,
   steady and light time, the last caffeine) from the same events and settings the planner uses, and sends the shapes
   with the cockpit (focusDays). This module only reads them: which kind of time a moment or a block is in, what each
   kind is for, what the reset holds and when, all in words. Pure, so the probes check the answers the screens draw.
   The research behind it, and what it does not support: docs/overhaul/FOCUS_DAY.md. */
import type { FocusDayShape, FocusLoad, TaskItem } from '../types';
import { fmtDuration } from './duration';

export const LOADS: FocusLoad[] = ['hard', 'steady', 'light'];

/** What each kind of work (and of time) is, in the student's words. */
export const LOAD_WORDS: Record<FocusLoad, { label: string; time: string; examples: string }> = {
  hard: { label: 'Hard', time: 'Hard time', examples: 'new material, proofs, derivations, hard problems, debugging' },
  steady: { label: 'Steady', time: 'Steady time', examples: 'practice, implementation, old exams, problems you know how to start' },
  light: { label: 'Light', time: 'Light time', examples: 'catch-up, readings, flashcards, admin, tomorrow’s first hard problems' },
};

/** About as much hard focus a day as the studies of deliberate practice support (4.5 h); past it, more of it showed
    little extra. Today says when the plan holds more. */
export const HARD_FOCUS_DAY_MIN = 270;

const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const dayStart = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const isLoad = (v: unknown): v is FocusLoad => v === 'hard' || v === 'steady' || v === 'light';
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : NaN);

/** The cockpit's focusDays, checked: anything malformed is left out (a screen never draws a guess). */
export function toFocusDays(raw: unknown): FocusDayShape[] {
  if (!Array.isArray(raw)) return [];
  const out: FocusDayShape[] = [];
  raw.forEach((x: any) => {
    if (!x || !isFinite(num(x.dayMs)) || !isFinite(num(x.windowStartMs)) || !isFinite(num(x.windowEndMs))) return;
    const bands = Array.isArray(x.bands) ? x.bands.filter((b: any) => b && isLoad(b.band) && num(b.endMs) > num(b.startMs))
      .map((b: any) => ({ startMs: b.startMs, endMs: b.endMs, band: b.band as FocusLoad })) : [];
    const reset = x.reset && num(x.reset.endMs) > num(x.reset.startMs) ? { startMs: x.reset.startMs, endMs: x.reset.endMs } : null;
    const m = x.minutes || {};
    out.push({ dayMs: x.dayMs, windowStartMs: x.windowStartMs, windowEndMs: x.windowEndMs, eveningEndMs: isFinite(num(x.eveningEndMs)) ? x.eveningEndMs : x.windowEndMs,
      reset, bands, caffeineByMs: num(x.caffeineByMs), minutes: { hard: Number(m.hard) || 0, steady: Number(m.steady) || 0, light: Number(m.light) || 0 } });
  });
  return out;
}

/** The shape of the day `ms` is on, or null (the day is not shaped, or not in the cockpit's window). */
export function shapeOf(days: FocusDayShape[] | null | undefined, ms: number): FocusDayShape | null {
  if (!days || !days.length) return null;
  const d0 = dayStart(ms);
  return days.find((s) => s.dayMs === d0) || null;
}

/** The kind of time at `ms`, or null (busy, the reset, or outside the day). */
export function bandAt(shape: FocusDayShape | null, ms: number): FocusLoad | null {
  if (!shape) return null;
  const b = shape.bands.find((x) => x.startMs <= ms && ms < x.endMs);
  return b ? b.band : null;
}

/** The kind of time most of [startMs, endMs) is, or null. */
export function bandOf(shape: FocusDayShape | null, startMs: number, endMs: number): FocusLoad | null {
  if (!shape || !(endMs > startMs)) return null;
  const by: Partial<Record<FocusLoad, number>> = {};
  shape.bands.forEach((b) => {
    const o = Math.min(endMs, b.endMs) - Math.max(startMs, b.startMs);
    if (o > 0) by[b.band] = (by[b.band] || 0) + o;
  });
  let best: FocusLoad | null = null;
  LOADS.forEach((k) => { if ((by[k] || 0) > 0 && (!best || (by[k] || 0) > (by[best] || 0))) best = k; });
  return best;
}

export interface BandNow {
  /** the kind of time now, or null (in the reset, between classes, outside the day) */
  band: FocusLoad | null;
  /** when this stretch of that kind of time ends */
  untilMs: number | null;
  inReset: boolean;
  /** the reset when it starts within `soonMin` (Focus's quiet line), else null */
  resetSoon: { startMs: number; endMs: number } | null;
}

/** What kind of time it is now, until when, and whether the reset is about to start. */
export function bandNow(shape: FocusDayShape | null, nowMs: number, soonMin = 10): BandNow {
  if (!shape) return { band: null, untilMs: null, inReset: false, resetSoon: null };
  const r = shape.reset;
  const inReset = !!r && r.startMs <= nowMs && nowMs < r.endMs;
  const b = shape.bands.find((x) => x.startMs <= nowMs && nowMs < x.endMs) || null;
  // a stretch runs on while the next band is the same kind and starts where this one ends
  let until = b ? b.endMs : null;
  if (b) for (const x of shape.bands) if (x.band === b.band && x.startMs === until) until = x.endMs;
  const resetSoon = r && !inReset && r.startMs > nowMs && r.startMs - nowMs <= soonMin * 60000 ? r : null;
  return { band: b ? b.band : null, untilMs: until, inReset, resetSoon };
}

export interface ResetStep { label: string; detail: string; startMs: number; endMs: number }

/** The reset's three parts at their times: lunch, coffee then a nap of at most 20 minutes, a brisk walk outside. A short
    reset (a gap between classes) keeps the nap whole and shortens lunch and the walk. */
export function resetSteps(reset: { startMs: number; endMs: number } | null): ResetStep[] {
  if (!reset) return [];
  const len = Math.round((reset.endMs - reset.startMs) / 60000);
  const nap = len >= 60 ? 25 : 20;
  const walk = Math.max(10, Math.min(20, Math.round(len * 0.22 / 5) * 5));
  const lunch = Math.max(10, len - nap - walk);
  const a = reset.startMs, b = a + lunch * 60000, c = b + nap * 60000;
  return [
    { label: 'Lunch', detail: 'a moderate one: a heavy lunch adds sleepiness', startMs: a, endMs: b },
    { label: 'Coffee, then a nap', detail: `lie down at most 20 minutes; set an alarm for ${clock(c)}`, startMs: b, endMs: c },
    { label: 'A brisk walk outside', detail: 'daylight and movement before the afternoon', startMs: c, endMs: reset.endMs },
  ];
}

/** "Hard 08:00–11:45 · Reset 11:45–13:15 · Hard 13:15–14:45 · Steady to 16:00 · Light from 16:00": the day in one line. */
export function dayShapeLine(shape: FocusDayShape | null): string {
  if (!shape) return '';
  const parts: { at: number; text: string }[] = [];
  const merged: { startMs: number; endMs: number; band: FocusLoad }[] = [];
  shape.bands.forEach((b) => {
    const last = merged[merged.length - 1];
    if (last && last.band === b.band && b.startMs - last.endMs <= 60 * 60000 && !(shape.reset && shape.reset.startMs >= last.endMs && shape.reset.startMs < b.startMs)) last.endMs = b.endMs;
    else merged.push({ ...b });
  });
  merged.forEach((b) => {
    const open = b.band === 'light' && b.endMs >= shape.windowEndMs;
    // a stretch under half an hour is no stretch to plan by: it is left out of the line (the planner still sees it)
    if (!open && b.endMs - b.startMs < 30 * 60000) return;
    parts.push({ at: b.startMs, text: open ? `Light from ${clock(b.startMs)}` : `${LOAD_WORDS[b.band].label} ${clock(b.startMs)}–${clock(b.endMs)}` });
  });
  if (shape.reset) parts.push({ at: shape.reset.startMs, text: `Reset ${clock(shape.reset.startMs)}–${clock(shape.reset.endMs)}` });
  return parts.sort((x, y) => x.at - y.at).map((x) => x.text).join(' · ');
}

/** The work's load (the server's: the student's word, else what the work is). */
export function loadOfTask(t: Pick<TaskItem, 'load'> | null | undefined): FocusLoad | null {
  return t && isLoad(t.load) ? t.load : null;
}

/** Minutes of hard work in a day's blocks (by their work's load), and how far past HARD_FOCUS_DAY_MIN that is. */
export function hardPlanned(blocks: { startMs: number; endMs: number; load: FocusLoad | null }[]): { hardMin: number; overMin: number } {
  const hardMin = Math.round(blocks.filter((b) => b.load === 'hard').reduce((n, b) => n + (b.endMs - b.startMs) / 60000, 0));
  return { hardMin, overMin: Math.max(0, hardMin - HARD_FOCUS_DAY_MIN) };
}

/** "Hard time until 11:45: new material, proofs, ..." for Focus; null when the moment has no kind. */
export function bandWords(now: BandNow): { headline: string; detail: string } | null {
  if (now.inReset) return { headline: 'Reset time', detail: 'lunch, coffee and a short nap, a walk outside' };
  if (!now.band) return null;
  const w = LOAD_WORDS[now.band];
  return { headline: now.untilMs ? `${w.time} until ${clock(now.untilMs)}` : w.time, detail: w.examples };
}

/** "Last coffee by 15:20", or that it has passed (said once, plainly). */
export function caffeineWords(shape: FocusDayShape | null, nowMs: number): string | null {
  if (!shape || !isFinite(shape.caffeineByMs)) return null;
  return nowMs < shape.caffeineByMs ? `Last coffee by ${clock(shape.caffeineByMs)}` : `No more caffeine today (after ${clock(shape.caffeineByMs)})`;
}

/** "4 h 30 min" etc. for a band's minutes. */
export const bandMinutes = (min: number) => fmtDuration(Math.max(0, Math.round(min)));
