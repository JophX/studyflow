/* WAITING FOR RESULTS (Q87, 2026-10-06, the student: "Done recently should be for things that are completely done. But I'm
   taking things off, so that I haven't guaranteed the results back for those things ... There is an assignment that I'm
   missing from AI ... I handed in. I was waiting for results. I can't see it anymore").
   A requirement handed in or sat, with no result yet, is not done: it waits. The rule is Progress's (progress.js _pgStage):
   the latest attempt submitted, sat or awaiting its result (a lab once worked) and no result recorded. Read from the course
   passports, so work with no task behind it (AI Mandatory assignments 1, handed in Sep 27) is listed too. Pure. */

import type { PNode } from './passportView';

export interface WaitingItem {
  courseId: string;
  nodeId: string;
  name: string;
  kind: string;
  attempt: number | undefined;
  /** when it was handed in or sat */
  sinceMs: number | null;
  taskId: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);

/** The node's latest attempt waits for its result. */
export function isWaiting(node: PNode): boolean {
  const a = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  if (!a) return false;
  if (a.state === 'passed' || a.state === 'failed' || a.state === 'komplettering' || a.state === 'deferred' || a.state === 'missed') return false;
  const cp = a.checkpoints || {};
  if (cp.result) return false;
  if (cp.submitted || cp.sat || a.state === 'submitted' || a.state === 'awaiting_result') return true;
  return !!cp.worked && node.kind === 'lab';
}

export function waitingItems(passports: { courseId: string; passport: PNode }[]): WaitingItem[] {
  const out: WaitingItem[] = [];
  const walk = (courseId: string, n: PNode) => {
    if (isWaiting(n)) {
      const a = n.attempts![n.attempts!.length - 1];
      const cp = a.checkpoints || {};
      out.push({ courseId, nodeId: n.id, name: n.name, kind: n.kind, attempt: a.n, taskId: (n as PNode & { linkedTaskId?: string }).linkedTaskId || null,
        sinceMs: num(cp.submitted) || num(cp.sat) || num(cp.worked) || num(a.date) });
    }
    (n.children || []).forEach((c) => walk(courseId, c));
  };
  (passports || []).forEach((p) => { if (p && p.passport) walk(p.courseId, p.passport); });
  return out.sort((x, y) => (x.sinceMs || 0) - (y.sinceMs || 0));
}
