/* The Add sheet's view-model. Pure. What a new piece of work or an event is, before App sends it. */

import type { DeliverableCategory, TaskQuantity } from '../types';
import { addDays } from './todayModel';

export interface WorkSpec {
  title: string;
  courseCode: string;
  category: DeliverableCategory;
  /** Local ISO of the deadline, or undefined: the planner then assumes one and says so (D-19). */
  dueIso?: string;
  /** Exam sittings only: when it ends. */
  endIso?: string;
  hours: number;
  quantity?: { unit: TaskQuantity['unit']; total: number; perHour?: number };
  /** How much it matters when two pieces of work compete for the same day. */
  priority?: 'medium' | 'high' | 'urgent';
  /** Minutes per study chunk (FX6), e.g. from a pasted AI plan; absent = the planner chooses. */
  chunkMin?: number;
}

export interface EventSpec {
  title: string;
  courseCode: string | null;
  category: 'lecture' | 'seminar' | 'exercise' | 'exam' | 'other';
  startIso: string;
  endIso: string;
  location?: string;
}

/** The hours the planner assumes for new work, from the student's own settings (group "priors"). */
export interface Priors { assignment: number; lab: number; exam: number; seminar: number; general: number }

export const DEFAULT_PRIORS: Priors = { assignment: 5, lab: 8, exam: 20, seminar: 3, general: 4 };

export function priorsFromSettings(res: any): Priors {
  const out = { ...DEFAULT_PRIORS };
  const keys: Record<string, keyof Priors> = {
    PRIOR_INLAMNING_HOURS: 'assignment',
    PRIOR_LAB_HOURS: 'lab',
    PRIOR_TENTAMEN_HOURS: 'exam',
    PRIOR_SEMINARIUM_HOURS: 'seminar',
    PRIOR_DEFAULT_HOURS: 'general',
  };
  for (const g of res?.registry?.groups || []) {
    for (const p of g.params || []) {
      const k = keys[String(p.key || '')];
      const v = p.effectiveValue ?? p.current ?? p.def;
      if (k && typeof v === 'number' && isFinite(v) && v > 0) out[k] = v;
    }
  }
  return out;
}

/** The prior for a category of work. */
export function priorFor(category: DeliverableCategory, priors: Priors): number {
  if (category === 'exam' || category === 'revision') return priors.exam;
  if (category === 'assignment') return priors.assignment;
  if (category === 'exercise') return priors.lab;
  return priors.general;
}

/** "2026-10-04" + "" -> end of that day (23:59 local); with a time, that time. Local ISO without zone. */
export function localDue(date: string, time: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const t = /^\d{2}:\d{2}$/.test(time) ? time : '23:59';
  return `${date}T${t}`;
}

/** A local ISO ("2026-10-04T09:00") as an instant the server reads the same way (with the browser's offset). */
export function toInstant(local: string): string {
  const d = new Date(local);
  return isFinite(d.getTime()) ? d.toISOString() : local;
}

export function todayStr(ms = Date.now()): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* A session placed by hand (the old quick add's study block and break, and the free-time menu). It is an event on the
   calendar, so the planner books around it; it never goes inside the protected night. */
export interface SessionPrefill { date: string; start: string; end: string; title?: string; kind?: 'study' | 'break' }

const SLEEP_START_MIN = 23 * 60 + 20;
const WAKE_MIN = 7 * 60 + 20;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** The first free stretch of at least `minutes` today (from ten minutes from now), or tomorrow morning. */
export function nextFreeSlot(busy: { startMs: number; endMs: number }[], minutes: number, nowMs = Date.now()): SessionPrefill {
  for (let day = 0; day < 7; day++) {
    const d0 = addDays(new Date(new Date(nowMs).toDateString()).getTime(), day);
    let from = day === 0 ? Math.max(WAKE_MIN, Math.ceil(((nowMs - d0) / 60000 + 10) / 5) * 5) : WAKE_MIN;
    const spans = busy.map((b) => ({ s: (b.startMs - d0) / 60000, e: (b.endMs - d0) / 60000 }))
      .filter((b) => b.e > from && b.s < SLEEP_START_MIN).sort((a, b) => a.s - b.s);
    for (const b of spans) {
      if (b.s - from >= minutes) break;
      from = Math.max(from, Math.ceil(b.e / 5) * 5);
    }
    if (from + minutes <= SLEEP_START_MIN) return { date: todayStr(d0), start: hhmm(from), end: hhmm(from + minutes) };
  }
  return { date: todayStr(addDays(nowMs, 1)), start: hhmm(WAKE_MIN + 40), end: hhmm(WAKE_MIN + 40 + minutes) };
}

/** What takes time on the calendar, for finding free time: classes and events (not a lecture the student skips, whose
    time is free, nor a deadline marker, which is a moment, not a sitting) and study blocks not done yet. `exceptId`
    leaves one block out (the one being moved). */
export function busySpans(
  items: { id: string; startTime: string; endTime: string; category?: string; status?: string }[],
  blocks: { id: string; startTime: string; endTime: string; isCompleted?: boolean }[],
  exceptId?: string,
): { startMs: number; endMs: number }[] {
  return [
    ...items.filter((i) => i.status !== 'skipped' && i.category !== 'assignment').map((i) => ({ startMs: new Date(i.startTime).getTime(), endMs: new Date(i.endTime).getTime() })),
    ...blocks.filter((b) => b.id !== exceptId && !b.isCompleted).map((b) => ({ startMs: new Date(b.startTime).getTime(), endMs: new Date(b.endTime).getTime() })),
  ].filter((s) => isFinite(s.startMs) && isFinite(s.endMs) && s.endMs > s.startMs);
}

/** MOVE A BLOCK (Q69): the free stretches where `minutes` fit, from ten minutes from now, over the next `days` days,
    outside the night (23:20–07:20): the start of each gap, at most two a day, `max` in all. Local times, so a day with
    a clock change is right. */
export function freeStretches(busy: { startMs: number; endMs: number }[], minutes: number, nowMs = Date.now(), max = 4, days = 3): { startMs: number; endMs: number }[] {
  const out: { startMs: number; endMs: number }[] = [];
  const n = new Date(nowMs);
  for (let day = 0; day < days && out.length < max; day++) {
    const at = (min: number) => new Date(n.getFullYear(), n.getMonth(), n.getDate() + day, 0, min).getTime();
    const d0 = at(0);
    let from = day === 0 ? Math.max(WAKE_MIN, Math.ceil(((nowMs - d0) / 60000 + 10) / 5) * 5) : WAKE_MIN;
    let today = 0;
    const take = (s: number, e: number) => {
      if (e - s >= minutes && today < 2 && out.length < max) { out.push({ startMs: at(s), endMs: at(s + minutes) }); today++; }
      // a long gap (a day with no class) offers its afternoon too, not only its first minute
      const later = Math.ceil(Math.max(s + minutes + 60, 13 * 60) / 5) * 5;
      if (later + minutes <= e && today < 2 && out.length < max) { out.push({ startMs: at(later), endMs: at(later + minutes) }); today++; }
    };
    const spans = busy.map((b) => ({ s: (b.startMs - d0) / 60000, e: (b.endMs - d0) / 60000 }))
      .filter((b) => b.e > from && b.s < SLEEP_START_MIN).sort((a, b) => a.s - b.s);
    for (const b of spans) {
      if (b.s > from) take(from, Math.min(b.s, SLEEP_START_MIN));
      from = Math.max(from, Math.ceil(b.e / 5) * 5);
    }
    take(from, SLEEP_START_MIN);
  }
  return out;
}

/** WHERE THE STUDENT SENDS A BLOCK, NOTHING ELSE MAY BE (Q76, 2026-10-04: "same time tomorrow" put two Matris blocks
    on Sunday's Climbing). What a block placed at [startMs, endMs) would sit on: a class they sit, an exam, their own
    event (busySpans' rules: not a skipped lecture, not a deadline), or null. The server says the same (move_block,
    defer_session) and also knows the other blocks the student placed. */
export function clashAt(
  items: { title: string; startTime: string; endTime: string; category?: string; status?: string }[],
  startMs: number, endMs: number,
): { title: string; startMs: number; endMs: number } | null {
  for (const i of items) {
    if (i.status === 'skipped' || i.category === 'assignment') continue;
    const s = new Date(i.startTime).getTime(), e = new Date(i.endTime).getTime();
    if (isFinite(s) && isFinite(e) && s < endMs && e > startMs) return { title: i.title, startMs: s, endMs: e };
  }
  return null;
}

/** "Push to tomorrow" (Q76): the same time tomorrow when it is free, else the free start nearest it that day
    (5-minute steps, outside the night, after now), else null. The server's executeDeferCurrent decides the same way. */
export function nearestFreeOnDay(busy: { startMs: number; endMs: number }[], wantStartMs: number, lenMs: number, nowMs = Date.now()): number | null {
  const d = new Date(wantStartMs);
  const at = (min: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, min).getTime();
  const free = (s: number) => {
    const m0 = (s - at(0)) / 60000, m1 = m0 + lenMs / 60000;
    return s > nowMs && m0 >= WAKE_MIN && m1 <= SLEEP_START_MIN && !busy.some((b) => b.startMs < s + lenMs && b.endMs > s);
  };
  if (free(wantStartMs)) return wantStartMs;
  const starts: number[] = [];
  for (let m = WAKE_MIN; m + lenMs / 60000 <= SLEEP_START_MIN; m += 5) starts.push(at(m));
  starts.sort((a, b) => Math.abs(a - wantStartMs) - Math.abs(b - wantStartMs) || a - b);
  return starts.find(free) ?? null;
}

/** True when a session from `start` to `end` (HH:MM) stays out of 23:20–07:20. */
export function outsideSleep(start: string, end: string): boolean {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return m(start) >= WAKE_MIN && m(end) <= SLEEP_START_MIN && m(end) > m(start);
}

/** The old quick add's one line ("linalg 45m", "15m break", "lab report due friday"): what it is, how long, which course. */
export function parseQuickLine(text: string, courses: { code: string; name?: string; alias?: string }[]) {
  const t = text.toLowerCase();
  const min = t.match(/(\d+)\s*(?:min|mins|m)\b/);
  const hr = t.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/);
  const minutes = min ? parseInt(min[1], 10) : hr ? Math.round(parseFloat(hr[1]) * 60) : 45;
  const course = courses.find((c) => [c.code, c.alias, c.name].some((n) => n && n.length > 1 && t.includes(n.toLowerCase()))) || null;
  const kind: 'break' | 'work' | 'event' | 'study' = /\b(break|coffee|walk|rest|lunch|nap)\b/.test(t) ? 'break'
    : /\b(due|deadline|assignment|project|homework|report|inlämning)\b/.test(t) ? 'work'
    : /\b(lecture|seminar|lab|exam|tenta|föreläsning)\b/.test(t) ? 'event' : 'study';
  const title = text.replace(/(\d+(?:\.\d+)?)\s*(?:min|mins|m|h|hr|hrs|hour|hours)\b/i, '').replace(/\s+/g, ' ').trim();
  return { minutes: Math.max(5, Math.min(600, minutes)), courseCode: course ? course.code : null, kind, title };
}
