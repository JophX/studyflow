/* The Work screen's view-model: every open deliverable grouped by the planner's pace verdict, and each exam's run-up
   split into the phases the engine actually titles its blocks with. Pure, so a probe can check it against the real
   cockpit. */
import type { StudyBlock, TaskItem } from '../types';
import { paceOf as basePaceOf, phaseName } from './todayModel';
import type { Pace } from './progressModel';

export type WorkGroupKey = 'overdue' | 'infeasible' | 'crunch' | 'on_track' | 'undated' | 'moved' | 'done';

export interface WorkGroup {
  key: WorkGroupKey;
  title: string;
  hint: string;
  items: TaskItem[];
}

export type WorkFilter = 'all' | 'exam' | 'assignment' | 'reading' | 'exercise';

export function matchesFilter(t: TaskItem, f: WorkFilter): boolean {
  if (f === 'all') return true;
  if (f === 'exam') return t.category === 'exam' || t.category === 'revision';
  if (f === 'exercise') return t.category === 'exercise' || /lab/i.test(t.kind || '');
  return t.category === f;
}

const DAY = 86400000;

export function groupWork(tasks: TaskItem[], filter: WorkFilter, courseId: string | null, nowMs: number, paces?: Record<string, Pace>): WorkGroup[] {
  // the plan's projection (get_progress) where there is one, the task's own pace where there is not
  const paceOf = (t: TaskItem): Pace => (paces && paces[t.id]) || basePaceOf(t);
  const pool = tasks.filter((t) => matchesFilter(t, filter) && (!courseId || t.courseId === courseId));
  const byDue = (a: TaskItem, b: TaskItem) => (new Date(a.dueDate).getTime() || Infinity) - (new Date(b.dueDate).getTime() || Infinity);
  const open = pool.filter((t) => !t.isDone);
  // a date the planner assumed (no real deadline anywhere) is not a due date: that work is listed as "no date yet"
  const datedAll = open.filter((t) => !t.dueAssumed && t.dueDate && isFinite(new Date(t.dueDate).getTime()));
  /* Overdue work (W2): past its date and not done, not an exam (a sitting that has passed is asked about, not planned).
     The planner plans it as soon as there is room, after exams and deadlines within the next days, until it is done
     or dropped: it is shown first, not buried under "Won't fit". */
  const isOverdue = (t: TaskItem) => new Date(t.dueDate).getTime() < nowMs && t.category !== 'exam' && t.category !== 'revision';
  const overdue = datedAll.filter(isOverdue);
  const dated = datedAll.filter((t) => !isOverdue(t));
  /* An exam the student is not sitting this time (they sit another at that hour, or it is not an exam) stays in view with
     the reason, not in "Done": they should see that their answer registered. Only while its date is still ahead. */
  const SET_ASIDE = ['deferred', 'not_mine', 'not_an_exam'];
  const movedOnes = pool.filter((t) => t.isDone && t.kind === 'exam' && SET_ASIDE.indexOf(t.completedReason || '') >= 0 && new Date(t.dueDate).getTime() > nowMs);
  const groups: WorkGroup[] = [
    { key: 'overdue', title: 'Overdue', hint: 'Past its date and not done: planned as soon as there is room, right after exams and deadlines in the next days. Tick it done, set a new date, or drop it.', items: overdue.sort(byDue) },
    { key: 'infeasible', title: 'Won’t fit', hint: 'Well short by its date at this pace.', items: dated.filter((t) => paceOf(t) === 'infeasible').sort(byDue) },
    { key: 'crunch', title: 'Tight', hint: 'Nearly there by its date; a little more time closes it.', items: dated.filter((t) => paceOf(t) === 'crunch').sort(byDue) },
    { key: 'on_track', title: 'On track', hint: 'The plan gets it ready by its date.', items: dated.filter((t) => paceOf(t) === 'on_track' || paceOf(t) === 'unknown').sort(byDue) },
    { key: 'undated', title: 'No date yet', hint: 'No deadline anywhere (passport, Canvas, calendar): planned as soon as there is room. Set its date when you know it.', items: open.filter((t) => !datedAll.includes(t)) },   // overdue work has a date: it is never "no due date"
    { key: 'moved', title: 'Not sitting this time', hint: 'You sit another exam then, or it is not an exam: nothing is planned for it.', items: movedOnes.sort(byDue) },
    { key: 'done', title: 'Done', hint: '', items: pool.filter((t) => t.isDone && movedOnes.indexOf(t) < 0 && (!t.dueDate || new Date(t.dueDate).getTime() > nowMs - 14 * DAY)) },
  ];
  return groups;
}

/* THE HIERARCHY (2026-09-27): work that belongs to one unit of a course -- "Chapter 1 Reading", "Chapter 1 Theory
   Exercises", "Chapter 1 Benchmarking Lab" -- is one thing with parts, not three unrelated rows. The unit is the
   title's leading "word number" pair (Chapter 1, Kapitel 3, Week 2, Part 1: any language, no word list); two or more
   open items of one course sharing it are nested under it, with the unit's progress rolled up over ALL its work
   (done parts count). Everything else stays a plain row. */
export interface WorkParent {
  key: string;
  label: string;
  items: TaskItem[];
  /** 0..1 over every task of the unit, done ones included */
  progress: number;
  partsDone: number;
  partsTotal: number;
  hoursLeft: number;
}
export type WorkEntry = { task: TaskItem } | { parent: WorkParent } | { card: WorkCard };

export function unitOf(title: string): string | null {
  const m = String(title || '').replace(/^.*?·\s*/, '').trim().match(/^([\p{L}]+)\s+(\d+[\p{L}]?)(?=[\s:.,–-]|$)/u);
  return m ? `${m[1]} ${m[2]}` : null;
}
const hoursLeftOf = (t: TaskItem) => typeof t.remainingHours === 'number' ? t.remainingHours
  : Math.max(0, (t.estimatedMinutes / 60) * (1 - (t.completedChunks || 0) / Math.max(1, t.totalChunks || 1)));

export function nestWork(items: TaskItem[], allTasks: TaskItem[]): WorkEntry[] {
  const keyOf = (t: TaskItem) => { const u = unitOf(t.title); return u ? `${t.courseId || ''}|${u.toLowerCase()}` : null; };
  const count: Record<string, number> = {};
  items.forEach((t) => { const k = keyOf(t); if (k) count[k] = (count[k] || 0) + 1; });
  const out: WorkEntry[] = [];
  const seen: Record<string, WorkParent> = {};
  for (const t of items) {
    const k = keyOf(t);
    if (!k || count[k] < 2) { out.push({ task: t }); continue; }
    if (!seen[k]) {
      const unit = allTasks.filter((x) => keyOf(x) === k);
      const tot = unit.reduce((s, x) => s + Math.max(1, x.totalChunks || 1), 0);
      const dn = unit.reduce((s, x) => s + (x.isDone ? Math.max(1, x.totalChunks || 1) : Math.min(x.completedChunks || 0, Math.max(1, x.totalChunks || 1))), 0);
      seen[k] = { key: k, label: unitOf(t.title) as string, items: [], progress: tot ? dn / tot : 0,
        partsDone: unit.filter((x) => x.isDone).length, partsTotal: unit.length,
        hoursLeft: Math.round(unit.filter((x) => !x.isDone).reduce((s, x) => s + hoursLeftOf(x), 0) * 10) / 10 };
      out.push({ parent: seen[k] });
    }
    seen[k].items.push(t);
  }
  return out;
}

export interface WorkSummary {
  open: number;
  hoursLeft: number;
  infeasible: number;
  crunch: number;
}

export function summarize(tasks: TaskItem[], nowMs: number = Date.now(), paces?: Record<string, Pace>): WorkSummary {
  const paceOf = (t: TaskItem): Pace => (paces && paces[t.id]) || basePaceOf(t);
  const open = tasks.filter((t) => !t.isDone);
  // a pace is against a date: overdue and no-date work are counted in their own groups, not as "won't fit" / "tight"
  const paced = open.filter((t) => !t.dueAssumed && !(new Date(t.dueDate).getTime() < nowMs));
  const hoursLeft = open.reduce((s, t) => s + (typeof t.remainingHours === 'number' ? t.remainingHours : Math.max(0, (t.estimatedMinutes / 60) * (1 - (t.completedChunks || 0) / Math.max(1, t.totalChunks || 1)))), 0);
  return {
    open: open.length,
    hoursLeft: Math.round(hoursLeft * 10) / 10,
    infeasible: paced.filter((t) => paceOf(t) === 'infeasible').length,
    crunch: paced.filter((t) => paceOf(t) === 'crunch').length,
  };
}

export interface ExamPhase {
  name: string;
  /** Share of the run-up's chunks, as the engine splits them (20% / 45% / 35%). */
  share: number;
  startMs: number | null;
  endMs: number | null;
  blocks: number;
  done: number;
}

/* The engine names an exam block's phase by where the chunk falls in the task: up to 20% concept synthesis, up to 65%
   problem sets, the rest past exams (scheduling_engine.js _getBlockTitlePrefix). The dates come from the blocks it
   actually placed for this exam, matched by the task title in the block title. */
export function examPhases(task: TaskItem, blocks: StudyBlock[]): ExamPhase[] {
  const base: ExamPhase[] = [
    { name: 'Concept review', share: 0.2, startMs: null, endMs: null, blocks: 0, done: 0 },
    { name: 'Problem sets', share: 0.45, startMs: null, endMs: null, blocks: 0, done: 0 },
    { name: 'Past exams', share: 0.35, startMs: null, endMs: null, blocks: 0, done: 0 },
  ];
  const needle = task.title.toLowerCase();
  for (const b of blocks) {
    // "Exam [Problem Sets] · ..." (older titles also carry "(3/24)"): the phase is in the brackets
    const m = b.title.match(/exam\s*(?:\((\d+)(?:[–-](\d+))?\/(\d+)\)\s*)?\[([^\]]+)\]/i);
    if (!m || !b.title.toLowerCase().includes(needle)) continue;
    const name = phaseName(m[4]);
    const ph = base.find((p) => p.name === name);
    if (!ph) continue;
    const s = new Date(b.startTime).getTime();
    const e = new Date(b.endTime).getTime();
    ph.blocks++;
    if (b.isCompleted) ph.done++;
    ph.startMs = ph.startMs === null ? s : Math.min(ph.startMs, s);
    ph.endMs = ph.endMs === null ? e : Math.max(ph.endMs, e);
  }
  return base;
}

/** Which phase the student is in, from chunks completed. */
export function currentPhase(task: TaskItem): string {
  const total = Math.max(1, task.totalChunks || 1);
  const p = (task.completedChunks || 0) / total;
  if (p < 0.2) return 'Concept review';
  if (p < 0.65) return 'Problem sets';
  return 'Past exams';
}

/* ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
   ONE CARD PER REQUIREMENT, AND WORK BY DATE (Q101, 2026-10-08, the student: "why do the timed ones not show up if i
   sort by time, in work, it needs to show up in a way that is clear still, also we need to still have sorting or
   grouping, i have 3 things right now related to assignment 3").
   Since Q97 a step with a time of its own is a task of its own, so one assignment can be four rows in Work, spread over
   the list and mixed with other courses; and the time filter ("due within 7 days") showed nothing while work was planned
   and opening that very week, because it read deadlines only.
     - A MOMENT: what comes first for a task: its next planned block, else when it opens, else its date (a date that has
       passed is the first thing about it). A session (a workshop) is its start.
     - A CARD: a requirement with two or more things ahead (its own task, its steps, its sessions) is one card, its lines
       in the order of their moments, so it reads top to bottom as the student will meet it. In the status order it
       stands in the most urgent group of its tasks (one late step makes the assignment late).
     - BY DATE: an agenda. Every line under the day of its own moment (Overdue, Today, Tomorrow, This week, Next week,
       then by month, No date yet); a requirement's lines in one section stand together under its card's header, so the
       order by time is true and the grouping is kept. "This week" is what is planned, opening or due this week.
   Pure: a probe reads the cards and the sections. */
export interface ReqSession { name: string; startMs: number; endMs: number; where?: string | null;
  /** Q109: its passport part, whether it is mandatory and what the student said once it started */
  courseId?: string; nodeId?: string; mandatory?: boolean; need?: 'required' | 'expected' | 'optional'; attendance?: 'attended' | 'missed' | 'excused' | null; settled?: boolean; substitute?: string | null }
/** Q109: a moment still on its card: ahead, or started and not answered (or a mandatory one missed and not made up), for
 *  three weeks after it ended. Answered, it leaves the card (its passport keeps it). */
export const MOMENT_ASK_MS = 21 * 86400000;
export function momentOnCard(s: ReqSession, nowMs: number): boolean {
  if (s.endMs > nowMs && s.startMs > nowMs) return true;
  if (s.settled) return false;
  return nowMs - s.endMs < MOMENT_ASK_MS || s.endMs > nowMs;
}
export type MomentKind = 'block' | 'opens' | 'due' | 'session';
export interface Moment { ms: number; kind: MomentKind; words: string }
/** One line of a card: one of its tasks or one of its sessions, with its moment. */
export type CardLine = { task: TaskItem; moment: Moment | null } | { session: ReqSession; moment: Moment };
export interface WorkCard {
  key: string;
  label: string;
  /** the requirement's own title when it says more than its label ("Assignment 3 - Responsible Use of AI in Society") */
  detail: string | null;
  courseId: string;
  /** the requirement's own task (its remaining parts and its date), when it has one open */
  itemTaskId: string | null;
  /** the lines this card shows, in the order of their moments (by date: the ones in its section) */
  lines: CardLine[];
  /** the whole requirement: its open tasks and its sessions still ahead */
  tasksOpen: number;
  sessionsAhead: number;
  /** by date: this piece of the card comes after the one that is in view; said as one line until it is opened */
  folded?: { count: number; fromMs: number; toMs: number };
}
export type DateSectionKey = string;   // overdue | today | tomorrow | week | next_week | month:YYYY-MM | undated
export interface DateSection {
  key: DateSectionKey;
  title: string;
  /** how a card's header says "in this section" ("today", "next week", "later in October") */
  here: string;
  /** its lines: tasks and sessions */
  count: number;
  entries: WorkEntry[];
}

const pad2 = (n: number) => (n < 10 ? '0' : '') + n;
const hm = (ms: number) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
// calendar days, not 24 h: the day the clocks change is 23 or 25 hours long
const addDays = (dayMs: number, n: number) => { const d = new Date(dayMs); d.setDate(d.getDate() + n); return d.getTime(); };
const mondayOf = (ms: number) => { const d = new Date(startOfDay(ms)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
/** "today 15:15", "tomorrow 10:00", "Fri 16 Oct 12:00" (a time only when it has one). */
export function whenWords(ms: number, nowMs: number): string {
  const day = startOfDay(ms), today = startOfDay(nowMs);
  const d = new Date(ms);
  const t = d.getHours() || d.getMinutes() ? ' ' + hm(ms) : '';
  if (day === today) return 'today' + t;
  if (day === addDays(today, 1)) return 'tomorrow' + t;
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + t;
}

/** The requirement a task belongs to (its own item, or the item its step is in), or null for work outside the passport. */
export function reqKeyOf(t: TaskItem): string | null {
  if (!t.passportRef) return null;
  return `${t.passportRef.courseId}|${t.reqNodeId || t.passportRef.nodeId}`;
}
/** The requirement's own task (not one of its steps or parts with a task of their own). */
const isItemTask = (t: TaskItem) => !!t.passportRef && (!t.reqNodeId || t.reqNodeId === t.passportRef.nodeId);

/** What comes first for a task: its next planned block, when it opens, its date. */
export function nextMoment(t: TaskItem, blocks: StudyBlock[], nowMs: number): Moment | null {
  const cand: Moment[] = [];
  const nb = (blocks || []).filter((b) => b.taskId === t.id && !b.isCompleted && new Date(b.endTime).getTime() > nowMs)
    .map((b) => new Date(b.startTime).getTime()).sort((a, b) => a - b)[0];
  if (nb !== undefined) cand.push({ ms: Math.max(nb, nowMs), kind: 'block', words: '' });
  if (t.notBeforeMs && t.notBeforeMs > nowMs) cand.push({ ms: t.notBeforeMs, kind: 'opens', words: '' });
  const due = !t.dueAssumed && t.dueDate ? new Date(t.dueDate).getTime() : NaN;
  if (isFinite(due)) cand.push({ ms: due, kind: 'due', words: '' });
  if (!cand.length) return null;
  // a date that has passed is the first thing about it, whatever is planned
  const m = isFinite(due) && due < nowMs ? (cand.find((c) => c.kind === 'due') as Moment) : cand.sort((a, b) => a.ms - b.ms)[0];
  const w = whenWords(m.ms, nowMs);
  m.words = m.kind === 'block' ? `planned ${w}` : m.kind === 'opens' ? `opens ${w}` : (m.ms < nowMs ? `was due ${w}` : `due ${w}`);
  return m;
}
/** A session's moment: its start, and its hours ("Mon 19 Oct 15:00–17:00"). */
export function sessionMoment(s: ReqSession, nowMs: number): Moment {
  return { ms: s.startMs, kind: 'session', words: `${whenWords(s.startMs, nowMs)}–${hm(s.endMs)}` };
}

/** A task's name inside its requirement's card: its step's name; the requirement's own task is "The rest of Assignment 3"
 *  when other tasks of it are open (its parts that have no task of their own), else its own label. */
export function memberLabel(t: TaskItem, cardLabel: string, restOf: boolean): string {
  if (isItemTask(t)) return t.handIn ? `Hand in ${cardLabel}` : restOf ? `The rest of ${cardLabel}` : (t.reqLabel || t.title);
  const own = t.reqLabel || t.title;
  return own.indexOf(cardLabel + ' · ') === 0 ? own.slice(cardLabel.length + 3) : own;
}

// a card's lines in the order the student meets them; on the same minute a session first (you attend, then do), and the
// requirement's own task last (the rest comes after its steps)
const lineMs = (l: CardLine) => (l.moment ? l.moment.ms : Infinity);
// on the same minute: work DUE then comes first (it is due when the session starts: the route, Q110), then the session
// (you attend, then do), then the rest
const tieRank = (l: CardLine) => ('session' in l ? 1 : l.moment && l.moment.kind === 'due' && !isItemTask(l.task) ? 0 : 2);
const byLine = (a: CardLine, b: CardLine) => (lineMs(a) - lineMs(b))
  || (tieRank(a) - tieRank(b))
  || (('task' in a && isItemTask(a.task) ? 1 : 0) - ('task' in b && isItemTask(b.task) ? 1 : 0));

/** A requirement's tasks and sessions as one card, when it has two or more things ahead. `sessionsByReq` keys are
 *  reqKeyOf's. Tasks outside the passport, or alone in theirs, are `loose`. */
export function buildCards(items: TaskItem[], sessionsByReq: Record<string, ReqSession[]>, blocks: StudyBlock[], nowMs: number): { cards: WorkCard[]; loose: TaskItem[] } {
  const byKey: Record<string, TaskItem[]> = {};
  const loose: TaskItem[] = [];
  items.forEach((t) => { const k = reqKeyOf(t); if (k) (byKey[k] = byKey[k] || []).push(t); else loose.push(t); });
  const cards: WorkCard[] = [];
  Object.keys(byKey).forEach((k) => {
    const ms = byKey[k];
    const sessions = (sessionsByReq[k] || []).filter((s) => momentOnCard(s, nowMs));
    if (ms.length + sessions.length < 2) { loose.push(...ms); return; }
    const item = ms.find(isItemTask) || null;
    const prefix = (ms.map((t) => t.reqLabel || '').find((l) => l.indexOf(' · ') > 0) || '').split(' · ')[0];
    const label = (item && item.reqLabel) || prefix || ms[0].title;
    const detail = item && item.reqDetail && item.reqDetail !== label ? item.reqDetail : null;
    const lines: CardLine[] = (ms.map((t) => ({ task: t, moment: nextMoment(t, blocks, nowMs) })) as CardLine[])
      .concat(sessions.map((s) => ({ session: s, moment: sessionMoment(s, nowMs) })))
      .sort(byLine);
    cards.push({ key: k, label, detail, courseId: ms[0].courseId, itemTaskId: item ? item.id : null, lines, tasksOpen: ms.length, sessionsAhead: sessions.length });
  });
  return { cards, loose };
}
/** The tasks a card shows. */
export const cardTasks = (c: WorkCard): TaskItem[] => c.lines.filter((l): l is { task: TaskItem; moment: Moment | null } => 'task' in l).map((l) => l.task);

/** The entries of one status group: a card where a requirement has several things, the rest as before (units), by date. */
export function entriesOf(items: TaskItem[], allTasks: TaskItem[], sessionsByReq: Record<string, ReqSession[]>, blocks: StudyBlock[], nowMs: number): WorkEntry[] {
  const { cards, loose } = buildCards(items, sessionsByReq, blocks, nowMs);
  const dueMs = (t: TaskItem) => (!t.dueAssumed && t.dueDate ? new Date(t.dueDate).getTime() : Infinity);
  const keyMs = (e: WorkEntry) => {
    if ('card' in e) return cardTasks(e.card).reduce((m, t) => Math.min(m, dueMs(t)), Infinity);
    if ('task' in e) return dueMs(e.task);
    return e.parent.items.reduce((m, t) => Math.min(m, dueMs(t)), Infinity);
  };
  const looseSet = new Set(loose.map((t) => t.id));
  const rest = nestWork(items.filter((t) => looseSet.has(t.id)), allTasks);
  return cards.map((c) => ({ card: c }) as WorkEntry).concat(rest).sort((a, b) => keyMs(a) - keyMs(b));
}

/* In the status order, a requirement's tasks stand together in the most urgent group any of them is in. */
const URGENCY: WorkGroupKey[] = ['overdue', 'infeasible', 'crunch', 'on_track', 'undated'];
export function keepRequirementsTogether(groups: WorkGroup[]): WorkGroup[] {
  const firstGroup: Record<string, WorkGroupKey> = {};
  URGENCY.forEach((gk) => { const g = groups.find((x) => x.key === gk); (g ? g.items : []).forEach((t) => { const k = reqKeyOf(t); if (k && !firstGroup[k]) firstGroup[k] = gk; }); });
  const moving: Partial<Record<WorkGroupKey, TaskItem[]>> = {};
  const out = groups.map((g) => {
    if (URGENCY.indexOf(g.key) < 0) return g;
    const stay = g.items.filter((t) => {
      const k = reqKeyOf(t);
      if (k && firstGroup[k] && firstGroup[k] !== g.key) { (moving[firstGroup[k]] = moving[firstGroup[k]] || []).push(t); return false; }
      return true;
    });
    return { ...g, items: stay };
  });
  return out.map((g) => (moving[g.key] ? { ...g, items: g.items.concat(moving[g.key] as TaskItem[]) } : g));
}

/* BY DATE: every line in the section of its own moment; weeks are calendar weeks (Monday to Sunday). */
export function sectionOf(m: Moment | null, nowMs: number): DateSectionKey {
  if (!m) return 'undated';
  if (m.kind === 'due' && m.ms < nowMs) return 'overdue';
  const today = startOfDay(nowMs), day = startOfDay(m.ms);
  if (day <= today) return 'today';
  if (day === addDays(today, 1)) return 'tomorrow';
  const nextMonday = addDays(mondayOf(nowMs), 7);
  if (day < nextMonday) return 'week';
  if (day < addDays(nextMonday, 7)) return 'next_week';
  const d = new Date(m.ms);
  return `month:${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}
const FIXED: Record<string, { title: string; here: string; rank: number }> = {
  overdue: { title: 'Overdue', here: 'overdue', rank: 0 }, today: { title: 'Today', here: 'today', rank: 1 },
  tomorrow: { title: 'Tomorrow', here: 'tomorrow', rank: 2 }, week: { title: 'This week', here: 'this week', rank: 3 },
  next_week: { title: 'Next week', here: 'next week', rank: 4 }, undated: { title: 'No date yet', here: 'without a date', rank: 9 },
};
function sectionWords(key: DateSectionKey, nowMs: number): { title: string; here: string } {
  if (FIXED[key]) return FIXED[key];
  const [y, mo] = key.slice(6).split('-').map(Number);
  const now = new Date(nowMs);
  const name = new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: 'long' });
  if (y === now.getFullYear() && mo === now.getMonth() + 1) return { title: `Later in ${name}`, here: `later in ${name}` };
  const full = y === now.getFullYear() ? name : `${name} ${y}`;
  return { title: full, here: `in ${full}` };
}
export function workByDate(tasks: TaskItem[], filter: WorkFilter, courseId: string | null, nowMs: number, blocks: StudyBlock[], sessionsByReq: Record<string, ReqSession[]>): DateSection[] {
  const open = tasks.filter((t) => !t.isDone && matchesFilter(t, filter) && (!courseId || t.courseId === courseId));
  const { cards, loose } = buildCards(open, sessionsByReq, blocks, nowMs);
  const placed: { sec: DateSectionKey; ms: number; e: WorkEntry; n: number }[] = [];
  // a card is cut by section: each part keeps its header (and the whole requirement's counts)
  const RANK_OF = (k: DateSectionKey) => (FIXED[k] ? FIXED[k].rank : 5);
  cards.forEach((c) => {
    const bySec: Record<string, CardLine[]> = {};
    c.lines.forEach((l) => { const s = sectionOf(l.moment, nowMs); (bySec[s] = bySec[s] || []).push(l); });
    /* A REQUIREMENT IS IN VIEW WHERE IT NEXT NEEDS YOU (design round 4): its steps that come in a later section are one
       quiet line ("+ 5 later steps, Oct 20-30"), not the same header again with every step as a row. A tap opens them. */
    const secs = Object.keys(bySec).sort((a, b) => RANK_OF(a) - RANK_OF(b) || (a < b ? -1 : 1));
    const nearFirst = secs.length > 0 && RANK_OF(secs[0]) <= 4;
    secs.forEach((s, i) => {
      const lines = bySec[s];
      const folded = i > 0 && nearFirst && RANK_OF(s) > RANK_OF(secs[0]);
      const ms = lines.map((l) => ('task' in l ? (l.moment ? l.moment.ms : 0) : l.moment.ms)).filter((x) => x > 0);
      placed.push({ sec: s, ms: lineMs(lines[0]), e: { card: { ...c, lines, ...(folded ? { folded: { count: lines.length, fromMs: Math.min(...ms), toMs: Math.max(...ms) } } : {}) } }, n: lines.length });
    });
  });
  loose.forEach((t) => { const m = nextMoment(t, blocks, nowMs); placed.push({ sec: sectionOf(m, nowMs), ms: m ? m.ms : Infinity, e: { task: t }, n: 1 }); });
  const rank = (k: DateSectionKey) => (FIXED[k] ? FIXED[k].rank : 5);
  const keys = Array.from(new Set(placed.map((x) => x.sec))).sort((a, b) => (rank(a) - rank(b)) || (a < b ? -1 : a > b ? 1 : 0));
  return keys.map((k) => {
    const here = placed.filter((x) => x.sec === k).sort((a, b) => a.ms - b.ms);
    return { key: k, ...sectionWords(k, nowMs), count: here.reduce((s, x) => s + x.n, 0), entries: here.map((x) => x.e) };
  });
}
