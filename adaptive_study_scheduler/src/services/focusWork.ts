/* "What are you working on?" (Focus, redesigned after use). Pure, so a probe can bundle it against the real backend.

   Focus used to offer two unrelated dropdowns: today's blocks in the header, and task titles in a side panel, with no
   due date, course or progress, and nothing from the course passports, so the work the student had planned there
   could not be focused on at all. This builds ONE list of everything that can be worked on, in the order a student
   reaches for it:

     now       today's study blocks not done yet, the current or next one first
     due       open planner work by deadline (course, due, what is left)
     passport  open passport items, per course, with the path that locates them ("Lab 1 › Write the report")

   A passport item already standing for a planner task (an exam linked to its task) appears once, as the task, with
   its passport item attached, so time and progress reach both. Search matches title, path and course. */

import type { Course, StudyBlock, TaskItem } from '../types';
import type { PNode, PView } from './passportView';
import { fmtDayTime } from './passportView';
import { fmtHours } from './pace';
import { addDays } from './todayModel';

export type WorkKind = 'block' | 'task' | 'passport';
export type WorkSection = 'now' | 'due' | 'passport';

export interface PassportRef { courseId: string; nodeId: string }

export interface WorkOption {
  key: string;
  kind: WorkKind;
  section: WorkSection;
  title: string;
  /** Where a passport item sits: its ancestors, course first. */
  path: string | null;
  courseCode: string | null;
  dueMs: number | null;
  dueLabel: string | null;
  /** A short "how far" line: "12 of 28 exercises", "2 of 5 parts", "3.5 h left". */
  progressLabel: string | null;
  /** How far, 0..1, for a bar (2026-09-28: progress shown wherever work is chosen): ticked hours or parts of a passport
      item, done chunks of a task; null when nothing says. */
  fraction?: number | null;
  blockId?: string;
  taskId?: string | null;
  passport?: PassportRef | null;
  /** Minutes, for a block. */
  minutes?: number;
  current?: boolean;
}

export interface PassportEntry { courseId: string; passport: PNode; view: PView }

const DAY = 86400000;
const TIME = (ms: number) => { const d = new Date(ms); return `${d.getHours() < 10 ? '0' : ''}${d.getHours()}:${d.getMinutes() < 10 ? '0' : ''}${d.getMinutes()}`; };

function dueLabelOf(ms: number | null, nowMs: number): string | null {
  if (ms == null) return null;
  const days = (ms - nowMs) / DAY;
  if (days < 0) return `overdue since ${fmtDayTime(ms)}`;
  if (days < 1 && new Date(ms).toDateString() === new Date(nowMs).toDateString()) return `due today ${TIME(ms)}`;
  if (days < 2 && new Date(ms).toDateString() === new Date(addDays(nowMs, 1)).toDateString()) return `due tomorrow ${TIME(ms)}`;
  return `due ${fmtDayTime(ms)}`;
}

/* Open passport items with what locates them. The course root, done items, and parts inside a finished branch are left
   out; an item with a planner task behind it is returned with that task id so the caller can merge it. */
/* ownerTaskId: the planner task of the nearest item above it that has one (a part of "Assignment 1" is Assignment 1's
   work: time spent on the part counts there, 2026-10-01) */
function passportItems(entry: PassportEntry): { node: PNode; view: PView; path: string[]; dueMs: number | null; ownerTaskId: string | null }[] {
  const out: { node: PNode; view: PView; path: string[]; dueMs: number | null; ownerTaskId: string | null }[] = [];
  const walk = (n: PNode, v: PView, trail: string[], inheritedDue: number | null, owner: string | null = null) => {
    if (v.state === 'done') return;
    const latest = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
    const own = latest && latest.date ? latest.date : (n.dueBy && n.dueBySource !== 'implied' ? n.dueBy : null);
    const due = own != null ? own : inheritedDue;
    if (n.kind !== 'course') out.push({ node: n, view: v, path: trail, dueMs: due, ownerTaskId: owner });
    const here = n.kind === 'course' ? trail : [...trail, n.name];
    const ownerBelow = n.linkedTaskId || owner;
    n.children.forEach((c, i) => walk(c, v.children[i], here, due, ownerBelow));
  };
  walk(entry.passport, entry.view, [], null);
  return out;
}

function passportFraction(n: PNode, v: PView): number | null {
  if (v.hours > 0 && typeof v.doneHours === 'number') return Math.max(0, Math.min(1, v.doneHours / v.hours));
  if (n.children.length) {
    const leaves: PView[] = [];
    const collect = (x: PView) => { if (!x.children.length) leaves.push(x); else x.children.forEach(collect); };
    collect(v);
    return leaves.length ? leaves.filter((l) => l.state === 'done').length / leaves.length : null;
  }
  return null;
}

const taskFraction = (t: TaskItem | undefined): number | null => {
  if (!t) return null;
  if (t.totalChunks && t.totalChunks > 0) return Math.max(0, Math.min(1, (t.completedChunks || 0) / t.totalChunks));
  return typeof t.progressPercent === 'number' ? Math.max(0, Math.min(1, t.progressPercent / 100)) : null;
};

function passportProgress(n: PNode, v: PView): string | null {
  if (n.children.length) {
    const leaves: PView[] = [];
    const collect = (x: PView) => { if (!x.children.length) leaves.push(x); else x.children.forEach(collect); };
    collect(v);
    const done = leaves.filter((l) => l.state === 'done').length;
    return `${done} of ${leaves.length} part${leaves.length === 1 ? '' : 's'}`;
  }
  const h = v.hours;
  return h > 0 ? `${Math.round(h * 10) / 10} h estimated` : null;
}

export function workOptions(input: { blocks: StudyBlock[]; tasks: TaskItem[]; passports: PassportEntry[]; courses: Course[]; nowMs: number }): WorkOption[] {
  const { blocks, tasks, passports, courses, nowMs } = input;
  const codeOf = (courseId: string | null | undefined) => {
    if (!courseId) return null;
    const c = courses.find((x) => x.id === courseId || x.code === courseId);
    return c ? c.code : String(courseId);
  };
  const out: WorkOption[] = [];

  // passport items, indexed by the task they stand for (first: a block carries its task's item too)
  const byTask: Record<string, PassportRef> = {};
  const passportRows: WorkOption[] = [];
  passports.forEach((entry) => {
    passportItems(entry).forEach(({ node, view, path, dueMs, ownerTaskId }) => {
      const ref = { courseId: entry.courseId, nodeId: node.id };
      if (node.linkedTaskId) { byTask[node.linkedTaskId] = ref; return; }
      passportRows.push({ key: 'pp:' + entry.courseId + ':' + node.id, kind: 'passport', section: 'passport', title: (view && view.label) || node.name,
        path: path.length ? path.join(' › ') : null, courseCode: entry.courseId, dueMs, dueLabel: dueLabelOf(dueMs, nowMs),
        progressLabel: passportProgress(node, view), fraction: passportFraction(node, view), taskId: ownerTaskId, passport: ref });
    });
  });

  /* now: today's blocks not done, the current or next first. A block carries its work's passport item, so Focus on a
     planned block shows the parts suggested for it and ticks them (2026-09-28: "I asked that focus shows the work
     that is recommended, I don't see it": the block rows had no item, only the Due rows did). */
  const d0 = new Date(new Date(nowMs).toDateString()).getTime();
  blocks.filter((b) => { const s = new Date(b.startTime).getTime(); return s >= d0 && s < addDays(d0, 1) && !b.isCompleted && new Date(b.endTime).getTime() > nowMs; })
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
    .forEach((b, i) => {
      const s = new Date(b.startTime).getTime(), e = new Date(b.endTime).getTime();
      out.push({ key: 'block:' + b.id, kind: 'block', section: 'now', title: b.title.replace(/^[^\p{L}\p{N}]+/u, '').trim() || b.title,
        path: null, courseCode: codeOf(b.courseId), dueMs: null, dueLabel: `${s <= nowMs ? 'now' : TIME(s)}–${TIME(e)}`,
        progressLabel: null, blockId: b.id, taskId: b.taskId || null, minutes: Math.max(1, Math.round((e - s) / 60000)), current: i === 0,
        passport: (b.taskId && byTask[b.taskId]) || null, fraction: taskFraction(tasks.find((t) => t.id === b.taskId)) });
    });

  // due: open planner work by deadline (an undated one last)
  tasks.filter((t) => !t.isDone).map((t) => {
    const dueMs = t.dueDate && !t.dueAssumed ? new Date(t.dueDate).getTime() : null;
    const q = t.quantity;
    const progressLabel = q ? `${q.done} of ${q.total} ${q.unit}` : (t.remainingHours != null ? `${fmtHours(t.remainingHours * 60)} left` : null);
    return { key: 'task:' + t.id, kind: 'task' as const, section: 'due' as const, title: t.reqLabel || t.title, path: null, courseCode: codeOf(t.courseId),
      dueMs, dueLabel: dueLabelOf(dueMs, nowMs), progressLabel, fraction: taskFraction(t), taskId: t.id, passport: byTask[t.id] || null };
  }).sort((a, b) => (a.dueMs == null ? 1 : 0) - (b.dueMs == null ? 1 : 0) || (a.dueMs || 0) - (b.dueMs || 0) || a.title.localeCompare(b.title))
    .forEach((o) => out.push(o));

  passportRows.sort((a, b) => (a.courseCode || '').localeCompare(b.courseCode || '')).forEach((o) => out.push(o));
  return out;
}

/** Every word of the query somewhere in the title, path or course; case and accents ignored. */
export function matchWork(o: WorkOption, query: string): boolean {
  const norm = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const hay = norm([o.title, o.path || '', o.courseCode || ''].join(' '));
  return norm(query).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** The prompt for an AI study session on ONE passport item: which of its parts this session finished. */
export function focusReportPrompt(o: WorkOption, parts: { id: string; name: string }[], nowMs: number): string {
  const d = new Date(nowMs);
  return [
    `I am working on "${o.title}"${o.path ? ` (${o.path})` : ''} in my course ${o.courseCode || ''}, today ${d.toDateString()} ${TIME(nowMs)}.`,
    parts.length ? 'Its parts, as "id: part":' : 'It has no parts listed yet.',
    ...parts.map((p) => `- ${p.id}: ${p.name}`),
    'From what we worked through in this conversation, which parts did I finish or start?',
    'Answer with ONE JSON object and nothing else:',
    `{"type":"passport_report","leafUpdates":[{"nodeId":"${parts[0] ? parts[0].id : '<id>'}","observedState":"done","note":"<one short line>"}],"confidence":"low"}`,
    'Rules: only ids from the list. observedState is done, in_progress or blocked. Leave out parts not touched. No percentages.',
  ].join('\n');
}
