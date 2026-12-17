import type { StudyBlock } from '../types';
import { addDays, blockTitle, fmtMin } from './todayModel';

/* WHAT A TICK BOUGHT (Q58, 2026-10-02). Marking a block done said "Marked done." and nothing else: the most frequent act
   in the app, and the one that should feel like progress, read like a form being submitted. Now it says where the day
   stands ("2 of 4 today"), and when a block is finished early with another one coming, it offers to start that one now
   (the existing "do it now" move); the tick that finishes the day says so, and the day gets its moment. Pure: a probe
   reads the words. Pre-reads and reviews are a lecture's satellites and are not counted as the day's blocks (the same
   rule as Today's header and badge). */

const DAY = 86400000;
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const hm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const isDayBlock = (b: StudyBlock) => b.type !== 'pre_read' && b.type !== 'post_review';

export interface TickNews {
  message: string;
  /** this tick finished every one of today's blocks */
  dayDone: boolean;
  /** today's blocks: done (counting this one) of all, and the minutes done */
  done: number;
  total: number;
  doneMin: number;
  /** minutes done per course today, most first: the day's summary */
  perCourse: { courseId: string; min: number }[];
  /** the next block today, offered when this one finished early (10 min or more); sameWork: it continues this work */
  next: { id: string; title: string; startMs: number; sameWork: boolean } | null;
  earlyMin: number;
}

export function tickNews(blocks: StudyBlock[], id: string, nowMs: number): TickNews | null {
  const b = blocks.find((x) => x.id === id);
  if (!b) return null;
  const s = new Date(b.startTime).getTime();
  const day0 = startOfDay(s), day1 = addDays(day0, 1);
  const isToday = day0 === startOfDay(nowMs);
  const sameDay = blocks.filter((x) => isDayBlock(x) && new Date(x.startTime).getTime() >= day0 && new Date(x.startTime).getTime() < day1);
  const doneSet = sameDay.filter((x) => x.isCompleted || x.id === id);
  const minutes = (x: StudyBlock) => Math.max(0, Math.round((new Date(x.endTime).getTime() - new Date(x.startTime).getTime()) / 60000));
  const doneMin = doneSet.reduce((n, x) => n + minutes(x), 0);
  const byCourse = new Map<string, number>();
  doneSet.forEach((x) => byCourse.set(x.courseId, (byCourse.get(x.courseId) || 0) + minutes(x)));
  const perCourse = Array.from(byCourse.entries()).map(([courseId, min]) => ({ courseId, min })).sort((a, c) => c.min - a.min);
  const label = blockTitle(b);
  const total = sameDay.length;
  const done = doneSet.length;
  const counted = isDayBlock(b);
  const dayDone = isToday && counted && total > 0 && done === total;
  const endMs = new Date(b.endTime).getTime();
  const earlyMin = isToday ? Math.max(0, Math.round((endMs - nowMs) / 60000)) : 0;
  const upcoming = isToday ? blocks.filter((x) => isDayBlock(x) && x.id !== id && !x.isCompleted && new Date(x.startTime).getTime() > nowMs + 5 * 60000
    && new Date(x.startTime).getTime() < day1).sort((a, c) => new Date(a.startTime).getTime() - new Date(c.startTime).getTime())[0] : undefined;
  const next = earlyMin >= 10 && upcoming ? { id: upcoming.id, title: blockTitle(upcoming), startMs: new Date(upcoming.startTime).getTime(),
    sameWork: !!b.taskId && upcoming.taskId === b.taskId } : null;

  let message: string;
  if (dayDone) message = `That’s the day: ${total} of ${total} block${total === 1 ? '' : 's'} done, ${fmtMin(doneMin)}.`;
  else if (next) message = next.sameWork
    ? `Done: ${label}, ${fmtMin(earlyMin)} early. Its next block is at ${hm(next.startMs)}.`
    : `Done: ${label}, ${fmtMin(earlyMin)} early. Next: ${next.title} at ${hm(next.startMs)}.`;
  else if (isToday && counted) message = `Done: ${label}. ${done} of ${total} today.`;
  else message = `Done: ${label}.`;
  return { message, dayDone, done, total, doneMin, perCourse, next, earlyMin };
}
