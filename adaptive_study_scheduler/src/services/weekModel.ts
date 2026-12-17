/* The Week screen's view-model: the load ahead against the anti-cramming limits, the week laid out in lanes so
   clashes sit side by side, and every upcoming exam's run-up on one timeline. Pure. */
import type { FocusDayShape, CalendarItem, StudyBlock, TaskItem } from '../types';
import { addDays, buildTimeline, dayBounds, isClassEntry, isSleepEntry, minutesWithin, TimelineEntry, upcomingExams } from './todayModel';
import { shapeOf } from './focusDay';
import { examPhases } from './workModel';

const DAY = 86400000;

export interface LoadLimits {
  chunkMin: number;
  /** the break between the blocks of one run (a 3 h 50 min run of four 50-minute blocks is four blocks, not 4.6) */
  breakMin?: number;
  baselineChunks: number;
  maxChunks: number;
  sleepStart: string;
  sleepEnd: string;
}

export const DEFAULT_LIMITS: LoadLimits = { chunkMin: 50, breakMin: 10, baselineChunks: 2, maxChunks: 4, sleepStart: '23:20', sleepEnd: '07:20' };

/** Reads the planner's own limits out of a get_system_settings reply (effective values), falling back to defaults. */
export function limitsFromSettings(res: any): LoadLimits {
  const out = { ...DEFAULT_LIMITS };
  const groups: any[] = res?.registry?.groups || [];
  const val = (key: string) => {
    for (const g of groups) for (const p of g.params || []) if (p.key === key) return p.effectiveValue ?? p.current ?? p.def;
    return undefined;
  };
  const n = (v: any, d: number) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : d);
  out.chunkMin = n(val('CHUNK_DURATION_MIN'), out.chunkMin);
  const brk = val('BREAK_DURATION_MIN');
  if (typeof brk === 'number' && isFinite(brk) && brk >= 0) out.breakMin = brk;
  out.baselineChunks = n(val('BASELINE_CHUNKS_PER_DAY'), out.baselineChunks);
  out.maxChunks = n(val('MAX_CHUNKS_PER_DAY'), out.maxChunks);
  const ss = val('SLEEP_START'), se = val('SLEEP_END');
  if (typeof ss === 'string' && /^\d\d:\d\d$/.test(ss)) out.sleepStart = ss;
  if (typeof se === 'string' && /^\d\d:\d\d$/.test(se)) out.sleepEnd = se;
  return out;
}

export type LoadLevel = 'light' | 'normal' | 'crunch' | 'over';

export interface DayLoad {
  dayMs: number;
  classMin: number;
  studyMin: number;
  /** study the plan will hold beyond what is booked (the engine books 3 days ahead; outlook.days) */
  projectedMin?: number;
  /** Study minutes divided by the chunk length, to one decimal. */
  chunks: number;
  level: LoadLevel;
  exams: number;
  deadlines: number;
}

export function levelFor(chunks: number, lim: LoadLimits): LoadLevel {
  if (chunks > lim.maxChunks + 0.05) return 'over';
  if (chunks > lim.baselineChunks + 0.05) return 'crunch';
  if (chunks < 0.05) return 'light';
  return 'normal';
}

/** Planned study and classes per day for `days` days from `startMs`. */
export function dayLoads(items: CalendarItem[], blocks: StudyBlock[], tasks: TaskItem[], startMs: number, days: number, lim: LoadLimits): DayLoad[] {
  const out: DayLoad[] = [];
  const first = dayBounds(startMs).start;
  for (let i = 0; i < days; i++) {
    const dayMs = first + i * DAY + 12 * 3600000;
    const tl = buildTimeline(items, blocks, dayMs, 0);
    const { start, end } = dayBounds(dayMs);
    let classMin = 0, studyMin = 0, exams = 0, deadlines = 0, blockEq = 0;
    // a run's blocks, not its minutes: the breaks inside a run are not study (Q103: every full day read "over the limit")
    const brk = Math.max(0, lim.breakMin ?? 0);
    for (const e of tl) {
      // the same definition of a class as the Today header (isClassEntry), clipped to this day
      const m = minutesWithin(e, { start, end });
      if (e.source === 'block') { studyMin += m; if (m > 0) blockEq += (m + brk) / (lim.chunkMin + brk); }
      else if (e.kind === 'deadline') deadlines++;
      else if (isClassEntry(e)) { classMin += m; if (e.kind === 'exam') exams++; }
    }
    // an assumed date is not a deadline (D-19): it stays out of the day's deadline count
    deadlines += tasks.filter((t) => !t.isDone && !t.dueAssumed && t.category !== 'exam' && t.dueDate && new Date(t.dueDate).getTime() >= start && new Date(t.dueDate).getTime() < end).length;
    const chunks = Math.round(blockEq * 10) / 10;
    out.push({ dayMs: start, classMin, studyMin, chunks, level: levelFor(chunks, lim), exams, deadlines });
  }
  return out;
}

/** The engine's projection laid over the booked days: what each day will hold beyond what is on the calendar yet
    (never less than what is booked). A day past the projection keeps its booked figure. */
export function withProjection(loads: DayLoad[], days: { dayMs: number; min: number }[] | null | undefined, lim: LoadLimits): DayLoad[] {
  if (!days || !days.length) return loads;
  const byDay = new Map<number, number>();
  days.forEach((d) => byDay.set(dayBounds(d.dayMs).start, d.min));
  return loads.map((l) => {
    const p = byDay.get(l.dayMs);
    if (p === undefined) return l;
    const projectedMin = Math.max(0, Math.round(p - l.studyMin));
    const chunks = Math.round((l.chunks + projectedMin / lim.chunkMin) * 10) / 10;
    return { ...l, projectedMin, level: levelFor(chunks, lim) };
  });
}

/** Monday 00:00 of the week containing `ms`. */
export function weekStart(ms: number): number {
  const d = new Date(dayBounds(ms).start);
  const dow = (d.getDay() + 6) % 7;
  return addDays(d.getTime(), -dow);
}

export interface LaidOut extends TimelineEntry {
  lane: number;
  lanes: number;
  /** The entry's own times, when startMs/endMs were clipped to the visible window. */
  realStartMs?: number;
  realEndMs?: number;
  /** true when the entry continues before (after) the visible window. */
  clippedStart?: boolean;
  clippedEnd?: boolean;
}

/** Hours from midnight of "HH:MM". */
export function clockHours(hhmm: string): number {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return (h || 0) + (m || 0) / 60;
}

/** The waking window the Week grid draws: from the end of sleep to its start, in hours from midnight. A bedtime at
    or after midnight draws to the end of the day. */
export function wakingWindow(lim: Pick<LoadLimits, 'sleepStart' | 'sleepEnd'>): { startH: number; endH: number } {
  const startH = clockHours(lim.sleepEnd);
  let endH = clockHours(lim.sleepStart);
  if (endH <= startH) endH = 24;
  return { startH, endH };
}

/**
 * Clips one day's entries to its waking window, and drops what falls wholly outside it.
 *
 * The grid used to clamp an entry's TOP to the window and keep its full height, so last night's 23:20-07:20 sleep
 * was drawn from 07:00 for eight hours and covered the day to 15:00. Sleep is the boundary itself (the grid shades
 * it), so an event inside it is not drawn at all, and anything crossing an edge is cut there and says so.
 */
export function clipToWindow(entries: TimelineEntry[], dayMs: number, win: { startH: number; endH: number }): TimelineEntry[] {
  const lo = dayMs + win.startH * 3600000;
  const hi = dayMs + win.endH * 3600000;
  const out: TimelineEntry[] = [];
  for (const e of entries) {
    const s = Math.max(e.startMs, lo);
    const t = Math.min(e.endMs, hi);
    if (t <= s) continue;
    if (s === e.startMs && t === e.endMs) { out.push(e); continue; }
    out.push({ ...e, startMs: s, endMs: t, realStartMs: e.startMs, realEndMs: e.endMs, clippedStart: s > e.startMs, clippedEnd: t < e.endMs } as TimelineEntry);
  }
  return out;
}

/** One day's entries with overlap lanes, so two lectures at the same time draw side by side instead of on top. */
export function layoutDay(entries: TimelineEntry[]): LaidOut[] {
  const sorted = [...entries].sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs);
  const out: LaidOut[] = [];
  let cluster: LaidOut[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((c) => c.lane + 1));
    cluster.forEach((c) => { c.lanes = lanes; });
    out.push(...cluster);
    cluster = [];
  };
  for (const e of sorted) {
    if (e.startMs >= clusterEnd && cluster.length) { flush(); clusterEnd = -Infinity; }
    const taken = new Set(cluster.filter((c) => c.endMs > e.startMs).map((c) => c.lane));
    let lane = 0;
    while (taken.has(lane)) lane++;
    cluster.push({ ...e, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, e.endMs);
  }
  if (cluster.length) flush();
  return out;
}

/** The seven days from `startMs`, each laid out in lanes. With `win`, entries are clipped to that waking window first. */
export function weekDays(items: CalendarItem[], blocks: StudyBlock[], startMs: number, nowMs: number, win?: { startH: number; endH: number }, count = 7, focusDays?: FocusDayShape[]): { dayMs: number; entries: LaidOut[] }[] {
  const out = [];
  for (let i = 0; i < count; i++) {
    const dayMs = addDays(startMs, i);
    const tl = buildTimeline(items, blocks, dayMs + 12 * 3600000, nowMs).filter((e) => e.kind !== 'deadline' && !(win && isSleepEntry(e)));
    /* the day's midday reset (Q128): drawn in its gap so the gap says what it is for; never opened */
    const shape = shapeOf(focusDays, dayMs + 12 * 3600000);
    if (shape && shape.reset) {
      const r = shape.reset;
      tl.push({ id: 'reset:' + dayMs, kind: 'event', title: 'Reset', label: 'Lunch, a nap, a walk', courseId: '', startMs: r.startMs, endMs: r.endMs,
        state: nowMs >= r.endMs ? 'past' : nowMs >= r.startMs ? 'now' : 'upcoming', clashesWith: [], source: 'calendar', virtual: true });
      tl.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    }
    out.push({ dayMs, entries: layoutDay(win ? clipToWindow(tl, dayMs, win) : tl) });
  }
  return out;
}

export interface SeasonRow {
  id: string;
  title: string;
  /** its requirement's label ("Re-exam 2"), when the passport has one */
  label?: string | null;
  courseId: string;
  examMs: number;
  /** Where the run-up starts on the timeline: the first booked exam block, else null (not booked yet). */
  startMs: number | null;
  phases: { name: string; startMs: number | null; endMs: number | null }[];
}

/** Every upcoming exam with its booked phases, soonest first, and which exams' run-ups overlap. */
export function examSeason(tasks: TaskItem[], items: CalendarItem[], blocks: StudyBlock[], nowMs: number): { rows: SeasonRow[]; overlaps: [string, string][] } {
  const chips = upcomingExams(tasks, items, nowMs, 8);
  const rows: SeasonRow[] = chips.map((c) => {
    const task = tasks.find((t) => t.id === c.id) || ({ id: c.id, title: c.title, totalChunks: 1, completedChunks: 0 } as TaskItem);
    const ph = examPhases(task, blocks);
    const starts = ph.map((p) => p.startMs).filter((x): x is number => x !== null);
    return {
      id: c.id,
      title: c.title,
      label: task.reqLabel || null,
      courseId: c.courseId,
      examMs: c.dueMs,
      startMs: starts.length ? Math.min(...starts) : null,
      phases: ph.map((p) => ({ name: p.name, startMs: p.startMs, endMs: p.endMs })),
    };
  });
  const overlaps: [string, string][] = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], b = rows[j];
      if (a.startMs === null || b.startMs === null) continue;
      if (a.startMs < b.examMs && b.startMs < a.examMs) overlaps.push([a.id, b.id]);
    }
  }
  return { rows, overlaps };
}
