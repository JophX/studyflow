/* The end of a Focus session and what comes after it (Q1, 2026-09-28). Pure, so the probe drives it with made-up days.

   A SESSION is one class's sitting: the blocks of one course that follow each other on the day, a gap of at most
   RUN_GAP_MIN between them (the planner puts a task's chunks side by side, so two 50-minute chunks of an assignment
   and the pre-read beside them are one sitting). The check-in asks how many of the session's open blocks were done,
   then says what comes next, with its own length. */

import type { StudyBlock } from '../types';

export const RUN_GAP_MIN = 30;

const ms = (s: string) => new Date(s).getTime();
const dayOf = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export const blockMinutes = (b: StudyBlock) => Math.max(1, Math.round((ms(b.endTime) - ms(b.startTime)) / 60000));

/** The day's blocks, in time order. */
function dayBlocks(blocks: StudyBlock[], dayMs: number): StudyBlock[] {
  return blocks.filter((b) => dayOf(ms(b.startTime)) === dayMs).sort((a, b) => ms(a.startTime) - ms(b.startTime));
}

/** The session a block belongs to: the neighbouring blocks of its course, each within RUN_GAP_MIN of the next. */
export function sessionRun(blocks: StudyBlock[], blockId: string | null | undefined): StudyBlock[] {
  const b = blockId ? blocks.find((x) => x.id === blockId) : undefined;
  if (!b) return [];
  const day = dayBlocks(blocks, dayOf(ms(b.startTime)));
  const i = day.findIndex((x) => x.id === b.id);
  const gap = RUN_GAP_MIN * 60000;
  let lo = i, hi = i;
  while (lo > 0 && day[lo - 1].courseId === b.courseId && ms(day[lo].startTime) - ms(day[lo - 1].endTime) <= gap) lo--;
  while (hi < day.length - 1 && day[hi + 1].courseId === b.courseId && ms(day[hi + 1].startTime) - ms(day[hi].endTime) <= gap) hi++;
  return day.slice(lo, hi + 1);
}

/** The session's blocks still open, the one Focus ran on first, then the ones after it, then any before it that were
    left: the order a count of "done" is ticked in. */
export function openInSession(run: StudyBlock[], currentId: string | null | undefined): StudyBlock[] {
  const open = run.filter((b) => !b.isCompleted);
  const i = open.findIndex((b) => b.id === currentId);
  return i < 0 ? open : [...open.slice(i), ...open.slice(0, i)];
}

/** How many of the open blocks the focused minutes cover (a block counts at 80% of its length). */
export function suggestedDone(open: StudyBlock[], focusedMin: number): number {
  let acc = 0, n = 0;
  for (const b of open) {
    const len = blockMinutes(b);
    if (focusedMin >= acc + 0.8 * len) { n++; acc += len; } else break;
  }
  return n;
}

/** What comes after the session: the day's next open block that has not ended, not part of the session; else the
    earliest open one left today. Null when the day is done. */
export function nextBlock(blocks: StudyBlock[], run: StudyBlock[], nowMs: number, doneIds: string[] = []): StudyBlock | null {
  const skip = new Set([...run.map((b) => b.id), ...doneIds]);
  const ref = run.length ? run[run.length - 1] : null;
  const day = dayBlocks(blocks, dayOf(ref ? ms(ref.startTime) : nowMs));
  const open = day.filter((b) => !b.isCompleted && !skip.has(b.id) && ms(b.endTime) > nowMs);
  const after = ref ? open.filter((b) => ms(b.startTime) >= ms(ref.startTime)) : open;
  return after[0] || open[0] || null;
}

/** "Starts now" when it is running or starts within ten minutes: Focus switches to it in place; later, it is pulled
    to now first (do_now). */
export function startsNow(b: StudyBlock, nowMs: number): boolean {
  return ms(b.startTime) <= nowMs + 10 * 60000;
}

/* ── WHAT A BLOCK SUGGESTS, AND WHAT GOT TICKED (Q4, 2026-09-28) ─────────────────────────────────────────────────
   Progress is the ticked checklist. A block with a checklist suggests the next unticked parts, in the checklist's
   order, whose estimates fit its minutes (always at least one: a part bigger than the block is "start on it"). The
   check-in reports which suggested parts got ticked and how many others; it never scores the student. */

export interface PartLite { id: string; hours: number; done: boolean }

export function suggestParts(parts: PartLite[], blockMin: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (const p of parts) {
    if (p.done) continue;
    const min = Math.max(0, p.hours * 60);
    if (out.length && used + min > blockMin) break;
    out.push(p.id);
    used += min;
    if (used >= blockMin) break;
  }
  return out;
}

export function tickReport(suggested: string[], doneAtStart: string[], doneNow: string[]): { suggested: string[]; suggestedDone: string[]; extra: string[] } {
  const was = new Set(doneAtStart), now = new Set(doneNow), sug = new Set(suggested);
  return {
    suggested,
    suggestedDone: suggested.filter((id) => now.has(id)),
    extra: doneNow.filter((id) => !was.has(id) && !sug.has(id)),
  };
}
