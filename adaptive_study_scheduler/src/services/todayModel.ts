/* The Today screen's view-model: pure functions over what App already holds (calendar items, study blocks, tasks,
   courses), so the screen draws and a probe can check the same answer. No React, no network. */
import type { CalendarItem, Course, StudyBlock, TaskItem } from '../types';
import { fmtDuration } from './duration';

export type TimelineKind = 'lecture' | 'lab' | 'seminar' | 'exam' | 'deadline' | 'event' | 'study';

import type { MomentClash, MomentStep } from '../types';

export interface TimelineEntry {
  id: string;
  /** Q116: its rank on the ladder and what was decided where it overlaps another fixed thing */
  rank?: number;
  rankWord?: string;
  clash?: MomentClash;
  /** Q117: the course-plan step it is, and what the student said about it */
  step?: MomentStep;
  kind: TimelineKind;
  /** What the student reads: the title without the planner's emoji prefix and course tag. */
  title: string;
  /** Short type label, e.g. "Lecture", "Pre-read", "Catch-up". */
  label: string;
  courseId: string;
  startMs: number;
  endMs: number;
  location?: string;
  /** Lecture attendance, or a study block's completion. */
  state: 'upcoming' | 'now' | 'past' | 'done' | 'missed';
  /** Ids of other timeline entries this one overlaps (lectures and fixed events only). */
  clashesWith: string[];
  /** A lecture the student chose to skip: its time is free for study (mark_lecture 'skipped'). */
  skipped?: boolean;
  /** S06: self-taught course lecture not yet marked attended: optional, one tap to "I'm going". */
  selfTaught?: boolean;
  source: 'calendar' | 'block';
  /** A study block's type (StudyBlockType), which decides its kind colour (kinds.ts) when the server sent none. */
  blockType?: string;
  /** A catch-up block: what it is needed before ("needed before X on Thu 15 Oct"). */
  neededBy?: string;
  /** A study block's kind as the server decided it (the calendar colour's source too). */
  sfKind?: string | null;
  /** Design round 3: the parts the passport put into this block (services/blockParts.ts), attached by Today when it opens it */
  alloc?: import('./blockParts').BlockAllocation;
  /** Q128: drawn, never opened: the midday reset the planner keeps free (focusDay.ts), not an event on the calendar */
  virtual?: boolean;
}

const DAY = 86400000;

export function dayBounds(dateMs: number): { start: number; end: number } {
  const d = new Date(dateMs);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { start, end: addDays(start, 1) };
}

/** `n` calendar days from `ms`, at the same clock time. Not n × 24 h: the night the clocks change a day is 23 or 25 h,
    and Monday 00:00 + 7 × 24 h was Sunday 23:00, so the next week's grid said Sun under Monday (2026-10-24). */
export function addDays(ms: number, n: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

const BLOCK_LABEL: Record<string, string> = {
  pre_read: 'Pre-read',
  post_review: 'Review',
  exam_prep: 'Exam prep',
  assignment_milestone: 'Lab prep',
  catch_up: 'Catch-up',
  quick_drill: 'Exercises',
  deep_work: 'Study',
};

/** The label a study block shows. Exam blocks are titled "🎯 Exam (3/24) [Problem Sets] · ..." by the engine. */
export function blockLabel(type: string, rawTitle: string): string {
  if (/^\W*exam\s*(?:\(\d+(?:[–-]\d+)?\/\d+\)\s*)?\[/i.test(String(rawTitle || '').replace(/^(?:✓\s*Done|🟡\s*Stuck|🟢\s*Flow)\s*:\s*/iu, '').replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, ''))) return 'Exam prep';
  if (/catch-?up/i.test(rawTitle)) return 'Catch-up';
  return BLOCK_LABEL[type] || 'Study';
}

/** The engine's exam phase words, in the words a student uses. "Gamla Tentor" is Swedish for past exams. */
export function phaseName(raw: string): string {
  const r = String(raw || '').toLowerCase();
  if (/concept/.test(r)) return 'Concept review';
  if (/problem/.test(r)) return 'Problem sets';
  if (/gamla|past|mock|old/.test(r)) return 'Past exams';
  return raw;
}

/** Drops the planner's leading emoji and "Label ·" prefix so "🫐 Catch-Up · DD1310 Recovery" reads "DD1310 Recovery". */
export function blockTitle(b: { title: string; reqLabel?: string }): string {
  const own = cleanTitle(b.title);
  if (!b.reqLabel) return own;
  // an exam's phase ("(concept review)") is added; a bracket that is only part of the name is not (Q107: "Complete Survey
  // one (Ethical Principles) (Ethical Principles)"), nor one the label already says
  const phase = own.match(/\(([^()]+)\)\s*$/);
  const isPhase = !!phase && /^(concept review|problem sets|past exams)$/i.test(phase[1]);
  return isPhase && b.reqLabel.toLowerCase().indexOf(phase![1].toLowerCase()) < 0 ? `${b.reqLabel} (${phase![1]})` : b.reqLabel;
}

export function cleanTitle(raw: string): string {
  let t = String(raw || '').trim();
  // a reflection marker the server puts in front of the engine's title ("✓ Done: 🎯 Deep Work (1/4) · ...")
  t = t.replace(/^(?:✓\s*Done|🟡\s*Stuck|🟢\s*Flow)\s*:\s*/iu, '');
  t = t.replace(/^[\p{Extended_Pictographic}️‍\s]+/u, '');
  t = t.replace(/^\[(?:pre-?read|review|deep work|catch-?up|deadline|exam|assignment)\]\s*/i, '');
  // a course tag the app wrote in front ("[DVG] ...") and an hours tag after ("... #30h"): the planner's bookkeeping,
  // not the name (the same exam was listed twice on Today, once from its task and once from its calendar entry)
  t = t.replace(/^\[[A-Z0-9ÅÄÖ_ -]{2,16}\]\s*/, '').replace(/\s+#\d+(?:[.,]\d+)?h\b/gi, '').trim();
  // the quick-add difficulty and review tags ("#hard", "#review:45m"): bookkeeping too, not the name
  t = t.replace(/\s+#(?:hard|easy|medium|urgent|review(?::\d+m)?)\b/gi, '').trim();
  let part = '';
  // "Exam [Problem Sets] · " (the part number "(3/24)" of older titles is read and not shown)
  const exam = t.match(/^exam\s*(?:\((\d+(?:[–-]\d+)?)\/(\d+)\)\s*)?(?:\[([^\]]+)\])?\s*[·:\-–]\s*/i);
  if (exam) {
    part = exam[3] ? ` (${phaseName(exam[3]).toLowerCase()})` : '';
    t = t.slice(exam[0].length);
  }
  const chunk = t.match(/^(?:deep work|study|exam prep|revision|catch-?up)\s*\((\d+(?:[–-]\d+)?)\/(\d+)\)\s*[·:\-–]\s*/i);
  if (chunk) {
    part = '';   // older titles' part number is not shown (progress is the checklist and the time studied)
    t = t.slice(chunk[0].length);
  }
  t = t.replace(/^(?:pre-?read|review|deep work|catch-?up|study)\s*[·:\-–]\s*/i, '');
  // "DD1310: Rapport" -> "Rapport"; the course chip already names the course.
  t = t.replace(/^[A-Za-z0-9]{3,10}:\s+/, '');
  return (t || String(raw || '').trim()) + part;
}

function calendarKind(item: CalendarItem): TimelineKind {
  const t = item.title.toLowerCase();
  if (item.category === 'exam') return 'exam';
  if (item.category === 'assignment') return 'deadline';
  if (item.category === 'seminar') return 'seminar';
  if (item.category === 'exercise' || /\blab(b|oration)?\b|laboration/.test(t)) return 'lab';
  if (item.category === 'lecture') return 'lecture';
  return 'event';
}

const KIND_LABEL: Record<TimelineKind, string> = {
  lecture: 'Lecture',
  lab: 'Lab',
  seminar: 'Seminar',
  exam: 'Exam',
  deadline: 'Deadline',
  event: 'Event',
  study: 'Study',
};

export function buildTimeline(
  items: CalendarItem[],
  blocks: StudyBlock[],
  dateMs: number,
  nowMs: number,
): TimelineEntry[] {
  const { start, end } = dayBounds(dateMs);
  const within = (s: number, e: number) => s < end && e > start;
  const out: TimelineEntry[] = [];

  for (const it of items) {
    const s = new Date(it.startTime).getTime();
    const e = new Date(it.endTime).getTime() || s;
    if (!isFinite(s) || !within(s, e)) continue;
    const kind = calendarKind(it);
    let state: TimelineEntry['state'] = nowMs < s ? 'upcoming' : nowMs < e ? 'now' : 'past';
    if (it.status === 'missed') state = 'missed';
    out.push({
      id: it.id,
      kind,
      title: cleanTitle(it.title),
      label: KIND_LABEL[kind],
      courseId: it.courseId,
      startMs: s,
      endMs: e,
      location: it.location || undefined,
      state,
      clashesWith: [],
      skipped: it.status === 'skipped' || undefined,
      selfTaught: it.selfTaught || undefined,
      source: 'calendar',
      rank: it.rank,
      rankWord: it.rankWord,
      clash: it.clash,
      step: it.step,
    });
  }

  for (const b of blocks) {
    const s = new Date(b.startTime).getTime();
    const e = new Date(b.endTime).getTime() || s + (b.durationMinutes || 0) * 60000;
    if (!isFinite(s) || !within(s, e)) continue;
    let state: TimelineEntry['state'] = nowMs < s ? 'upcoming' : nowMs < e ? 'now' : 'past';
    if (b.isCompleted) state = 'done';
    /* A block whose time passed without a tick has PASSED, nothing more (Q78, 2026-10-06). It was "missed" (2026-09-27),
       drawn as not done and asked about on Today ("Did you do it?"), and the student answered by ticking blocks they had
       not done, in flow on other work. A block is the plan's suggestion: what was studied is what Focus recorded, and the
       planner puts the work back by itself (a past block holds no planned time). */
    out.push({
      id: b.id,
      kind: 'study',
      /* named by its work's requirement ("Assignment 2"), as on every screen, keeping what this block is for when its own
         title says ("(concept review)"); a block of work that is no course requirement keeps its title */
      title: blockTitle(b),
      label: blockLabel(b.type, b.title),
      courseId: b.courseId,
      startMs: s,
      endMs: e,
      state,
      clashesWith: [],
      source: 'block',
      blockType: b.type,
      neededBy: b.neededBy,
      sfKind: b.sfKind ?? null,
    });
  }

  out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  // Clashes between fixed commitments (not study blocks: the planner moves those).
  const fixed = out.filter((x) => x.source === 'calendar' && x.kind !== 'deadline' && !x.skipped);
  for (let i = 0; i < fixed.length; i++) {
    for (let j = i + 1; j < fixed.length; j++) {
      const a = fixed[i], b = fixed[j];
      if (b.startMs >= a.endMs) continue;
      if (a.startMs < b.endMs && b.startMs < a.endMs) {
        a.clashesWith.push(b.id);
        b.clashesWith.push(a.id);
      }
    }
  }
  return out;
}

/** A personal event that is the student's own sleep ("Sleep", "Sömn"): the day boundary, already drawn as shading,
    so the grid does not draw it a second time. */
export function isSleepEntry(e: Pick<TimelineEntry, 'source' | 'kind' | 'title'> & Partial<Pick<TimelineEntry, 'startMs' | 'endMs'>>, sleep?: { start: string; end: string }): boolean {
  if (e.source !== 'calendar' || e.kind !== 'event') return false;
  if (/^\s*(sleep|sömn|sova|night)\b/i.test(e.title || '')) return true;
  // an event titled anything that fills exactly the student's own sleep window (23:20 to 07:20) IS the night, drawn as shading
  if (!sleep || !e.startMs || !e.endMs) return false;
  const min = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  const at = (ms: number) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
  const near = (a: number, b: number) => Math.min(Math.abs(a - b), 1440 - Math.abs(a - b)) <= 5;
  return e.endMs - e.startMs >= 4 * 3600000 && near(at(e.startMs), min(sleep.start)) && near(at(e.endMs), min(sleep.end));
}

/** The block the Now card shows: the one running now, else the next one today that is not done. */
export function pickNowBlock(timeline: TimelineEntry[], nowMs: number): TimelineEntry | null {
  const study = timeline.filter((t) => t.source === 'block' && t.state !== 'done');
  return study.find((t) => t.startMs <= nowMs && nowMs < t.endMs) || study.find((t) => t.startMs > nowMs) || null;
}

/** The next fixed commitment (lecture, lab, seminar, exam) that has not started. */
export function pickNextClass(timeline: TimelineEntry[], nowMs: number): TimelineEntry | null {
  return timeline.find((t) => isClassEntry(t) && t.startMs > nowMs) || null;
}

export interface DayTotals {
  classMin: number;
  studyMin: number;
  studyDoneMin: number;
  blocksLeft: number;
}

/* WHAT COUNTS AS A CLASS: a calendar entry of kind lecture, lab, seminar or exam. One definition, read by the Today
   header's total, its "Next:" line and the Week load bars. Everything else on the calendar (sleep, a dentist
   appointment, dinner) is an 'event': it stays on the timeline, but it is not class time. Seen live on @300: the
   header said "16h of classes" and "Next: event at 23:20 Sleep" on a Saturday with no classes. */
const CLASS_KINDS: ReadonlySet<TimelineKind> = new Set<TimelineKind>(['lecture', 'lab', 'seminar', 'exam']);

export function isClassEntry(e: TimelineEntry): boolean {
  // a lecture the student skips is not a class they sit (its time is study time)
  return e.source === 'calendar' && CLASS_KINDS.has(e.kind) && !e.skipped;
}

/** An entry's minutes inside [start, end): a lecture from 22:00 to 01:00 is 120 min on its first day and 60 on the next. */
export function minutesWithin(e: TimelineEntry, bounds?: { start: number; end: number }): number {
  const s = bounds ? Math.max(e.startMs, bounds.start) : e.startMs;
  const en = bounds ? Math.min(e.endMs, bounds.end) : e.endMs;
  return Math.max(0, Math.round((en - s) / 60000));
}

/** The class a pre-read or review is for (2026-10-02): the course's next class within 12 hours after a pre-read, its
    last one within 12 hours before a review. The block does not name it; the timetable does. Null for other blocks. */
export function prepClassOf(b: Pick<StudyBlock, 'type' | 'courseId' | 'startTime' | 'endTime'>, items: CalendarItem[]): CalendarItem | null {
  if (b.type !== 'pre_read' && b.type !== 'post_review') return null;
  const s = new Date(b.startTime).getTime(), e = new Date(b.endTime).getTime();
  const H12 = 12 * 3600000;
  const classes = items.filter((i) => i.courseId === b.courseId && (i.category === 'lecture' || i.category === 'seminar' || i.category === 'exercise'));
  if (b.type === 'pre_read') {
    return classes.filter((i) => { const t = new Date(i.startTime).getTime(); return t >= e - 60000 && t - e <= H12; })
      .sort((x, y) => new Date(x.startTime).getTime() - new Date(y.startTime).getTime())[0] || null;
  }
  return classes.filter((i) => { const t = new Date(i.endTime).getTime(); return t <= s + 60000 && s - t <= H12; })
    .sort((x, y) => new Date(y.endTime).getTime() - new Date(x.endTime).getTime())[0] || null;
}

/** A study block still ahead today: not done, not over (a past block is "Not done", not "left"), and not a lecture's
    pre-read/review satellite. THE one rule for "N blocks left" on Today's header, its verdict and the tab badge
    (2026-10-01: the header said 4 left, the verdict 3, for a day whose first block was over). */
export function isBlockLeft(t: Pick<TimelineEntry, 'source' | 'state' | 'blockType'>): boolean {
  return t.source === 'block' && t.state !== 'done' && t.state !== 'missed' && t.state !== 'past'
    && t.blockType !== 'pre_read' && t.blockType !== 'post_review';
}

/** The day's totals. Pass the day's bounds (dayBounds) so an entry that crosses midnight counts only its part in the
    day; without them nothing is clipped. */
export function dayTotals(timeline: TimelineEntry[], bounds?: { start: number; end: number }): DayTotals {
  let classMin = 0, studyMin = 0, studyDoneMin = 0, blocksLeft = 0;
  for (const t of timeline) {
    const m = minutesWithin(t, bounds);
    if (t.source === 'block') {
      studyMin += m;
      if (t.state === 'done') studyDoneMin += m;
      else if (isBlockLeft(t)) blocksLeft++;
    } else if (isClassEntry(t)) {
      classMin += m;
    }
  }
  return { classMin, studyMin, studyDoneMin, blocksLeft };
}

export interface DueItem {
  task: TaskItem;
  dueMs: number;
  daysLeft: number;
  pace: 'infeasible' | 'crunch' | 'on_track' | 'unknown';
}

export function paceOf(t: TaskItem): DueItem['pace'] {
  const p = (t.pacingStatus || '').toLowerCase();
  if (p === 'infeasible' || p === 'crunch' || p === 'on_track') return p;
  return 'unknown';
}

/** Open work with a due date, soonest first. Exams are excluded; they have their own strip. */
export function dueSoon(tasks: TaskItem[], nowMs: number, limit = 6): DueItem[] {
  return tasks
    .filter((t) => !t.isDone && t.dueDate && t.category !== 'exam')
    .map((t) => {
      const dueMs = new Date(t.dueDate).getTime();
      return { task: t, dueMs, daysLeft: (dueMs - nowMs) / DAY, pace: paceOf(t) };
    })
    .filter((d) => isFinite(d.dueMs))
    .sort((a, b) => a.dueMs - b.dueMs)
    .slice(0, limit);
}

export interface ExamChip {
  id: string;
  title: string;
  courseId: string;
  dueMs: number;
  daysLeft: number;
  pace: DueItem['pace'];
}

/** Upcoming exams from both the task list and the calendar, one per title and day, soonest first. */
export function upcomingExams(tasks: TaskItem[], items: CalendarItem[], nowMs: number, limit = 3): ExamChip[] {
  const seen = new Set<string>();
  const out: ExamChip[] = [];
  const add = (id: string, title: string, courseId: string, dueMs: number, pace: DueItem['pace']) => {
    if (!isFinite(dueMs) || dueMs < nowMs) return;
    const key = cleanTitle(title).toLowerCase() + '|' + new Date(dueMs).toDateString();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id, title: cleanTitle(title), courseId, dueMs, daysLeft: (dueMs - nowMs) / DAY, pace });
  };
  tasks.filter((t) => !t.isDone && t.category === 'exam' && t.dueDate).forEach((t) => add(t.id, t.title, t.courseId, new Date(t.dueDate).getTime(), paceOf(t)));
  /* An exam whose task is closed (passed, "not my exam", moved to its next chance) is not coming up, even though its
     sitting is still on the calendar: the student's snapshot listed "AI · Examination" after they had said it was not
     theirs. The timetable exam's task has the calendar event's id. */
  const closed = new Set(tasks.filter((t) => t.isDone).map((t) => t.id));
  items.filter((i) => i.category === 'exam' && !closed.has(i.id)).forEach((i) => add(i.id, i.title, i.courseId, new Date(i.startTime).getTime(), 'unknown'));
  return out.sort((a, b) => a.dueMs - b.dueMs).slice(0, limit);
}

/** A course by its id, or by its code in any case: the server names courses by code ("PRESTANDA") in many replies, and a
    code that found nothing drew a grey, nameless chip (Make the plan fit, 2026-10-02). */
export function courseOf(courses: Course[], id: string): Course | undefined {
  if (!id) return undefined;
  const up = String(id).toUpperCase();
  return courses.find((c) => c.id === id) || courses.find((c) => String(c.code || '').toUpperCase() === up || String(c.id || '').toUpperCase() === 'C-' + up);
}

/** A duration in the app's one way (duration.ts, Q63): "35 min", "2 h 40 min", "12 h". */
export function fmtMin(min: number): string {
  return fmtDuration(min);
}

export function fmtClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** How a task's due date reads on Today and Work. An ASSUMED date (the task was created without one, D-19) says so
    and says what the plan paces it against; it is never worded like a deadline the student set. */
export function fmtDue(t: TaskItem, nowMs: number): string {
  const days = (new Date(t.dueDate).getTime() - nowMs) / DAY;
  if (!t.dueAssumed) return fmtDaysLeft(days);
  return 'no date yet · planned as soon as there is room';
}

export function fmtDaysLeft(days: number): string {
  if (days < 0) return 'overdue';
  if (days < 1) {
    const h = Math.max(1, Math.round(days * 24));
    return `in ${h}h`;
  }
  const d = Math.round(days);
  return d === 1 ? 'in 1 day' : `in ${d} days`;
}

/* COMING UP (student-first SF6): Today's rail used to hold an Exams list with pace pills and a "Due later" list with
   "won't fit" pills and a crunch note, next to the outlook card saying the same again. Today keeps one short list: the
   next exams and deadlines, soonest first, each with how ready it will be by then at this pace (the engine's own
   projection, outlook.ready: [minutes it gets, minutes it still needs, day done, beyond the horizon]). The rest of the
   picture is on Progress. */
export interface ComingRow {
  id: string;
  title: string;
  courseId: string;
  dueMs: number;
  daysLeft: number;
  kind: 'exam' | 'deadline';
  /** the work's own title under its label, when it is a course requirement and the title says more */
  detail?: string | null;
  /** "ready in time", "60% ready by then", or null when the plan has no projection for it */
  readyWords: string | null;
  tone: 'ok' | 'short' | 'none';
}

/** What the plan has booked of what is left, from the readiness fraction ((done + booked) / total) and the task's own
    figures: the hours behind "N% ready" (design round 4). Null when the task does not say how long it is. */
export function bookedShare(t: TaskItem | undefined, fraction: number | null | undefined): { bookedMin: number; leftMin: number } | null {
  if (!t || typeof fraction !== 'number') return null;
  const total = Math.max(0, t.estimatedMinutes || 0);
  const leftMin = typeof t.remainingHours === 'number' ? Math.round(t.remainingHours * 60) : total;
  if (total <= 0 || leftMin <= 0) return null;
  return { bookedMin: Math.max(0, Math.min(leftMin, Math.round(leftMin - (1 - fraction) * total))), leftMin };
}

export function comingUp(tasks: TaskItem[], items: CalendarItem[], ready: Record<string, number[]> | null | undefined, nowMs: number, limit = 4): ComingRow[] {
  const rows: ComingRow[] = [];
  const words = (t: TaskItem | undefined): { readyWords: string | null; tone: ComingRow['tone'] } => {
    /* The server's number, the same one Progress shows (2026-10-01: "Coming up says 94, Progress says 97"). The local
       estimate below is only for a reply that does not carry it yet. */
    if (t && t.readiness) {
      const v = t.readiness;
      /* the pace kept beside the plan's, as Progress says it (a kept pace that falls short never reads "ready") */
      const k = v.atPace;
      /* the plan BOOKS, the pace kept DOES (design round 4): hours of what is left, not "% ready" */
      const sh = bookedShare(t, v.readyFraction);
      const planWords = v.verdict === 'ready' || v.verdict === 'done' ? 'all booked in time' : sh ? `${fmtMin(sh.bookedMin)} of ${fmtMin(sh.leftMin)} booked` : null;
      if (k && (v.verdict === 'ready' || v.verdict === 'short' || v.verdict === 'on_the_way') && planWords) {
        const kh = bookedShare(t, k.readyFraction);
        const kept = k.verdict === 'ready' ? 'all done in time' : kh ? `about ${fmtMin(kh.bookedMin)} done` : null;
        return { readyWords: kept ? `${planWords}; at the pace you keep, ${kept}` : planWords, tone: k.verdict === 'ready' ? 'ok' : 'short' };
      }
      if (v.verdict === 'ready' || v.verdict === 'done') return { readyWords: 'all booked in time', tone: 'ok' };
      if (v.verdict === 'short' && sh) return { readyWords: `${fmtMin(sh.bookedMin)} of ${fmtMin(sh.leftMin)} booked before then`, tone: 'short' };
      if (v.verdict === 'on_the_way' && sh) return { readyWords: `${fmtMin(sh.bookedMin)} of ${fmtMin(sh.leftMin)} booked so far`, tone: 'ok' };
      return { readyWords: null, tone: 'none' };
    }
    const r = t && ready ? ready[t.id] : null;
    if (!t || !r) return { readyWords: null, tone: 'none' };
    const need = Number(r[1]) || 0, gets = Number(r[0]) || 0;
    const total = Math.max(1, t.estimatedMinutes || 0);
    const done = Math.max(0, total - need);
    const frac = Math.min(1, (done + gets) / Math.max(1, done + need));
    if (Number(r[2]) > 0 || need <= 0) return { readyWords: 'all booked in time', tone: 'ok' };
    if (Number(r[3]) === 1) return { readyWords: null, tone: 'none' };
    return { readyWords: `${fmtMin(Math.round(gets))} of ${fmtMin(Math.round(need))} booked before then`, tone: 'short' };
  };
  upcomingExams(tasks, items, nowMs, limit).forEach((x) => {
    const t = tasks.find((tk) => tk.id === x.id);
    rows.push({ id: x.id, title: (t && t.reqLabel) || x.title, detail: t && t.reqLabel ? (t.reqDetail || null) : null, courseId: x.courseId, dueMs: x.dueMs, daysLeft: x.daysLeft, kind: 'exam', ...words(t) });
  });
  dueSoon(tasks, nowMs, limit).filter((d) => !d.task.dueAssumed && d.dueMs >= nowMs).forEach((d) => {
    rows.push({ id: d.task.id, title: d.task.reqLabel || d.task.title, detail: d.task.reqLabel ? (d.task.reqDetail || null) : null, courseId: d.task.courseId, dueMs: d.dueMs, daysLeft: d.daysLeft, kind: 'deadline', ...words(d.task) });
  });
  return rows.sort((a, b) => a.dueMs - b.dueMs).slice(0, limit);
}
