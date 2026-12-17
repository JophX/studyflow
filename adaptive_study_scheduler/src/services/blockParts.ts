import type { StudyBlock } from '../types';
import type { PNode, PView } from './passportView';
import type { PassportEntry } from './focusWork';

/* WHAT A BLOCK IS ALLOCATED FOR (design round 3, 2026-10-14, the student: "I couldn't tell what the passport is allocating
   for ... I can't see what it allocated for on my calendar"). A study block stands for a piece of work (its task); when
   that work is a passport item with parts, the block is time for the next parts that are still to do. Blocks of one work
   take them in order: the first block the next parts that fit its minutes, the second what comes after, so two blocks
   never both say "Part 1". Pure; the same walk Focus uses for its suggestion (focusFlow.suggestParts), only spread over
   the week's blocks. */

export interface BlockAllocation {
  /** the parts this block pays down, in order (a part longer than the block continues in the next one) */
  parts: { id: string; name: string; hours: number }[];
  /** this block is the nth of `of` blocks planned for this work in the next 7 days */
  nth: number;
  of: number;
  /** parts of this work still to do */
  partsLeft: number;
}

const idKey = (s: string) => String(s || '').replace(/[-_]/g, '').toLowerCase();
const WEEK = 7 * 86400000;

function itemOf(passports: PassportEntry[], taskId: string): { n: PNode; v: PView } | null {
  const key = idKey(taskId);
  for (const entry of passports) {
    let found: { n: PNode; v: PView } | null = null;
    const walk = (n: PNode, v: PView) => {
      if (found) return;
      if (n.linkedTaskId && idKey(n.linkedTaskId) === key) { found = { n, v }; return; }
      n.children.forEach((c, i) => v.children[i] && walk(c, v.children[i]));
    };
    walk(entry.passport, entry.view);
    if (found) return found;
  }
  return null;
}

/** Every study block of the next week that stands for a passport item with parts: what it is allocated for. */
export function allocations(blocks: StudyBlock[], passports: PassportEntry[], nowMs: number): Record<string, BlockAllocation> {
  const out: Record<string, BlockAllocation> = {};
  if (!passports.length) return out;
  const byTask: Record<string, StudyBlock[]> = {};
  blocks.forEach((b) => {
    if (!b.taskId || b.isCompleted) return;
    const e = new Date(b.endTime).getTime(), s = new Date(b.startTime).getTime();
    if (!(e > nowMs) || s > nowMs + WEEK) return;
    (byTask[idKey(b.taskId)] = byTask[idKey(b.taskId)] || []).push(b);
  });
  Object.keys(byTask).forEach((k) => {
    const list = byTask[k].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    const pair = itemOf(passports, list[0].taskId!);
    if (!pair || !pair.n.children.length) return;
    const leaves: { id: string; name: string; hours: number; done: boolean }[] = [];
    const walk = (n: PNode, v: PView) => {
      if (n !== pair.n && n.linkedTaskId) return;   // a step with a task of its own is its own work (Q104), not this one's part
      if (!n.children.length) { leaves.push({ id: n.id, name: n.name, hours: v.hours, done: v.state === 'done' }); return; }
      n.children.forEach((c, i) => v.children[i] && walk(c, v.children[i]));
    };
    walk(pair.n, pair.v);
    const rem = leaves.filter((l) => !l.done).map((l) => ({ ...l, left: l.hours > 0 ? l.hours * 60 : 30 }));
    const partsLeft = rem.length;
    list.forEach((b, i) => {
      let room = Math.max(10, Math.round((new Date(b.endTime).getTime() - new Date(b.startTime).getTime()) / 60000));
      const taken: { id: string; name: string; hours: number }[] = [];
      while (room > 0 && rem.length) {
        const p = rem[0];
        taken.push({ id: p.id, name: p.name, hours: p.hours });
        const use = Math.min(room, p.left);
        p.left -= use; room -= use;
        if (p.left <= 0.5) rem.shift(); else break;   // a part longer than what is left of the block carries into the next block
      }
      if (taken.length) out[b.id] = { parts: taken, nth: i + 1, of: list.length, partsLeft };
    });
  });
  return out;
}
