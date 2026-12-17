import type { StudyBlock } from '../types';
import { addDays, blockTitle } from './todayModel';

/* WHAT THE PLANNER CHANGED (Q57, 2026-10-02). The planner rearranges the plan after every change, overnight, and after
   a timetable read, and nothing said what it had done: a block the student had in mind at 10:15 was simply somewhere
   else. This compares two plans and says it in the student's terms.

   By WORK, not by event id: the engine often deletes and recreates a calendar event, so the same block comes back
   under a new id. Comparing ids would report every such block as removed and added. Within one piece of work, a block
   at the same time (any id) is unchanged; what is left is paired earliest-to-earliest as moves, and the rest is added
   or removed. Only what is still ahead counts (a past block is history, a done one is done), within the next week, and
   not the lecture satellites (a pre-read or review moves with its lecture, which the timetable owns). */

export interface PlanMove { key: string; title: string; courseId: string; fromMs: number; toMs: number; fromEndMs: number; toEndMs: number; toId: string }
export interface PlanSlot { key: string; title: string; courseId: string; startMs: number; endMs: number; id: string }
export interface PlanDiff { moved: PlanMove[]; added: PlanSlot[]; removed: PlanSlot[]; count: number }

const DAY = 86400000;
const norm = (s: string) => String(s || '').replace(/[-_]/g, '').toLowerCase();

/** The work a block is for: its task, else (a block placed for no task) its kind, name and course. */
export function workKey(b: StudyBlock): string {
  return b.taskId ? 't:' + norm(b.taskId) : `n:${b.type}:${blockTitle(b).toLowerCase()}:${b.courseId}`;
}

interface Slot { s: number; e: number; id: string; title: string; courseId: string }

function slotsByWork(blocks: StudyBlock[], nowMs: number, horizonMs: number): Map<string, Slot[]> {
  const out = new Map<string, Slot[]>();
  for (const b of blocks) {
    if (b.isCompleted || b.type === 'pre_read' || b.type === 'post_review') continue;
    const s = new Date(b.startTime).getTime();
    const e = new Date(b.endTime).getTime();
    if (!isFinite(s) || !isFinite(e) || s < nowMs || s >= nowMs + horizonMs) continue;
    const k = workKey(b);
    const list = out.get(k) || [];
    list.push({ s, e, id: b.id, title: blockTitle(b), courseId: b.courseId });
    out.set(k, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.s - b.s);
  return out;
}

export function diffPlan(before: StudyBlock[], after: StudyBlock[], nowMs: number, horizonDays = 7): PlanDiff {
  const H = horizonDays * DAY;
  const B = slotsByWork(before, nowMs, H);
  const A = slotsByWork(after, nowMs, H);
  const moved: PlanMove[] = [];
  const added: PlanSlot[] = [];
  const removed: PlanSlot[] = [];
  const keys = new Set<string>([...B.keys(), ...A.keys()]);
  for (const k of keys) {
    const b = (B.get(k) || []).slice();
    const a = (A.get(k) || []).slice();
    // unchanged: the same time in both plans, whatever its id
    for (let i = b.length - 1; i >= 0; i--) {
      const j = a.findIndex((x) => x.s === b[i].s && x.e === b[i].e);
      if (j >= 0) { b.splice(i, 1); a.splice(j, 1); }
    }
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      moved.push({ key: k, title: a[i].title, courseId: a[i].courseId, fromMs: b[i].s, toMs: a[i].s, fromEndMs: b[i].e, toEndMs: a[i].e, toId: a[i].id });
    }
    for (const x of a.slice(n)) added.push({ key: k, title: x.title, courseId: x.courseId, startMs: x.s, endMs: x.e, id: x.id });
    for (const x of b.slice(n)) removed.push({ key: k, title: x.title, courseId: x.courseId, startMs: x.s, endMs: x.e, id: x.id });
  }
  const byTime = (x: { toMs?: number; startMs?: number }, y: { toMs?: number; startMs?: number }) => ((x.toMs ?? x.startMs ?? 0) - (y.toMs ?? y.startMs ?? 0));
  moved.sort(byTime); added.sort(byTime); removed.sort(byTime);
  return { moved, added, removed, count: moved.length + added.length + removed.length };
}

/** "2 blocks moved, 1 added": the change in one line. */
export function diffWords(d: PlanDiff): string {
  const parts: string[] = [];
  const n = (k: number, w: string) => `${k} block${k === 1 ? '' : 's'} ${w}`;
  if (d.moved.length) parts.push(n(d.moved.length, 'moved'));
  if (d.added.length) parts.push(d.moved.length ? `${d.added.length} added` : n(d.added.length, 'added'));
  if (d.removed.length) parts.push(d.moved.length || d.added.length ? `${d.removed.length} taken out` : n(d.removed.length, 'taken out'));
  return parts.join(', ');
}

const hm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
/** "Thu 10:15", or "10:15" for today. */
export function whenWords(ms: number, nowMs: number): string {
  if (sameDay(ms, nowMs)) return hm(ms);
  if (sameDay(ms, addDays(nowMs, 1))) return `tomorrow ${hm(ms)}`;
  return `${new Date(ms).toLocaleDateString(undefined, { weekday: 'short' })} ${hm(ms)}`;
}
/** A move in words: "Thu 10:15 → 16:00" (same day), "Thu 10:15 → Fri 09:00", or "now 25 min" when only its length changed. */
export function moveWords(m: PlanMove, nowMs: number): string {
  if (m.fromMs === m.toMs) return `now ${Math.round((m.toEndMs - m.toMs) / 60000)} min`;
  return `${whenWords(m.fromMs, nowMs)} → ${sameDay(m.fromMs, m.toMs) ? hm(m.toMs) : whenWords(m.toMs, nowMs)}`;
}

/** For each block on screen that the change touched: where it was ("from 10:15"), or that it is new. */
export function changeMarks(d: PlanDiff, nowMs: number): Map<string, string> {
  const m = new Map<string, string>();
  for (const x of d.moved) m.set(x.toId, x.fromMs === x.toMs ? 'shortened or lengthened' : `moved from ${whenWords(x.fromMs, nowMs)}`);
  for (const x of d.added) m.set(x.id, 'new in the plan');
  return m;
}
