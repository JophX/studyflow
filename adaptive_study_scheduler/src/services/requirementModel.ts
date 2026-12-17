/* A REQUIREMENT'S CHANCES, IN WORDS (Q17 2026-09-29, redone in Q19 the same day: "make the exam attempt more clear, and
   able to check past work and marks ... the JSON doesn't even include future attempts").

   A requirement (an exam, a hand-in, a lab) is one thing to pass. It has CHANCES to pass it, in time order:
     - the ones behind it, closed: passed, not passed, missed, or skipped by the student, each remembering the work that
       was done when it closed and any mark;
     - the one it is on now, with its steps (signed up, sat, work done, handed in, waiting for the result);
     - the ones ahead: other sittings already on the calendar, which the student can aim at.
   Pure: no React, no transport. Read from get_progress (`attempts`, `upcoming`). */

export interface SnapshotIn { at: number | null; parts: number; doneParts: number; hours: number; doneHours: number; done: { id?: string; name: string }[] }
export interface TrailAttemptIn {
  n: number; state: string; date: number | null; dateEnd?: number | null; checkpoints: Record<string, number | boolean | null>;
  mark?: string | null; closedAt?: number | null; snapshot?: SnapshotIn | null;
  /** where the date came from (user, canvas, timeedit, slide, ai, task), and, beside a date the student set, the official
      one (Q74) */
  dateSource?: string | null; officialDate?: { source: string; ms: number } | null;
}
export interface AttemptsIn { chain: string[]; list: TrailAttemptIn[] }
/** taskId is null for a re-sitting the timetable listed that no task plans work for. */
export interface UpcomingIn { taskId: string | null; title: string; dateMs: number; endMs: number | null; resit: boolean }

export interface TrailStep { key: string; label: string; done: boolean; current: boolean; atMs: number | null }
export type ChanceState = 'passed' | 'failed' | 'missed' | 'skipped' | 'completion' | 'current' | 'upcoming';
export interface ChanceItem {
  key: string;
  /** the attempt number; null for a sitting on the calendar that is not an attempt yet */
  n: number | null;
  title: string;
  dateMs: number | null;
  dateWords: string;
  state: ChanceState;
  stateWords: string;
  steps: TrailStep[];
  mark: string | null;
  closedAt: number | null;
  snapshot: SnapshotIn | null;
  /** a calendar sitting: the exam task to aim at */
  taskId: string | null;
  /** the date is the student's own; the official one differs (Q74): "Canvas says Thu 22 Oct 16:30" */
  yours?: boolean;
  official?: { source: string; ms: number; words: string } | null;
}
export interface Chances { items: ChanceItem[]; current: ChanceItem | null; attemptN: number }

const STEP_WORDS: Record<string, string> = {
  registered: 'Signed up', sat: 'Sat it', worked: 'Work done', submitted: 'Handed in', attended: 'Attended', result: 'Result',
};
/** The button that records a step, in the student's own voice. */
export const STEP_ACTION: Record<string, string> = {
  registered: 'I signed up', sat: 'I sat it', worked: 'I did the work', submitted: 'I handed it in', attended: 'I went',
};

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtDayLong = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
const isExamKind = (kind: string) => kind === 'exam' || kind === 'home_exam';

/** What an attempt is called: the first sitting, then re-exams; the first deadline, then next chances. */
export function attemptTitle(kind: string, n: number, name: string = ''): string {
  // a requirement the timetable already calls a re-exam is one, from its first attempt
  if (isExamKind(kind) && n <= 1 && /re-?exam|omtent/i.test(name)) return 'Re-exam';
  if (isExamKind(kind)) return n <= 1 ? 'Exam' : n === 2 ? 'Re-exam' : `Re-exam ${n - 1}`;
  return n <= 1 ? 'Deadline' : n === 2 ? 'Next chance' : `Chance ${n}`;
}

const CLOSED: Record<string, { state: ChanceState; words: string }> = {
  passed: { state: 'passed', words: 'Passed' },
  failed: { state: 'failed', words: 'Not passed' },
  missed: { state: 'missed', words: 'Missed' },
  deferred: { state: 'skipped', words: 'Skipped' },
  komplettering: { state: 'completion', words: 'Needs a completion' },
};

function stepsOf(chain: string[], a: TrailAttemptIn, open: boolean): TrailStep[] {
  const pre = chain.filter((c) => c !== 'result');
  const val = (k: string) => a.checkpoints[k];
  const at = (k: string) => { const v = val(k); return typeof v === 'number' && v > 1e11 ? v : null; };
  const steps: TrailStep[] = pre.map((k) => ({ key: k, label: STEP_WORDS[k] || k, done: !!val(k), current: false, atMs: at(k) }));
  if (chain.includes('result')) {
    const allPre = pre.length === 0 || pre.every((k) => !!val(k)) || (pre.length > 0 && (!!val('submitted') || !!val('sat')));
    steps.push({
      key: 'result', done: a.state === 'passed', atMs: null,
      label: a.state === 'passed' ? 'Passed' : a.state === 'failed' ? 'Not passed' : a.state === 'komplettering' ? 'Completion needed' : open && allPre ? 'Waiting for the result' : 'Result',
      current: false,
    });
  }
  if (open) { const first = steps.find((s) => !s.done); if (first) first.current = true; }
  return steps;
}

/** The chances of a requirement in time order, or null when it has no attempts (a plain part has none). */
export function buildChances(kind: string, name: string, attempts: AttemptsIn | null | undefined, upcoming: UpcomingIn[] | null | undefined, nowMs: number): Chances | null {
  if (!attempts || !attempts.list || !attempts.list.length) return null;
  const chain = attempts.chain && attempts.chain.length ? attempts.chain : Object.keys(attempts.list[0].checkpoints || {});
  const list = attempts.list.slice().sort((a, b) => a.n - b.n);
  const last = list[list.length - 1];
  const lastOpen = !CLOSED[last.state] || last.state === 'komplettering';
  const items: ChanceItem[] = list.map((a) => {
    const closed = CLOSED[a.state];
    const isCurrent = a === last && lastOpen;
    const dateWords = a.date
      ? fmtDayLong(a.date) + (isCurrent && a.date > nowMs ? ` · in ${Math.max(0, Math.ceil((a.date - nowMs) / 86400000))} d` : '')
      : (a.n > 1 ? 'date not known yet' : 'no date yet');
    const steps = stepsOf(chain, a, isCurrent);
    return {
      key: 'a' + a.n, n: a.n, title: attemptTitle(kind, a.n, name), dateMs: a.date || null, dateWords,
      state: isCurrent ? 'current' : closed ? closed.state : 'current',
      stateWords: isCurrent ? (closed ? closed.words : (steps.find((s) => s.current) || { label: 'Not started' }).label) : closed ? closed.words : 'Open',
      steps, mark: a.mark || null, closedAt: a.closedAt || null, snapshot: a.snapshot || null, taskId: null,
      yours: a.dateSource === 'user',
      official: a.officialDate && a.officialDate.ms !== a.date
        ? { source: a.officialDate.source, ms: a.officialDate.ms, words: `${a.officialDate.source === 'canvas' ? 'Canvas' : 'The timetable'} says ${fmtDayLong(a.officialDate.ms)}` }
        : null,
    };
  });
  (upcoming || []).forEach((u) => {
    items.push({
      key: 'u' + (u.taskId ?? u.dateMs), n: null, title: u.resit ? 'Re-exam' : 'Another sitting', dateMs: u.dateMs, dateWords: fmtDayLong(u.dateMs) + ` · in ${Math.max(0, Math.ceil((u.dateMs - nowMs) / 86400000))} d`,
      state: 'upcoming', stateWords: 'On your calendar', steps: [], mark: null, closedAt: null, snapshot: null, taskId: u.taskId,
    });
  });
  return { items, current: items.find((i) => i.state === 'current') || null, attemptN: last.n };
}

/** A passport node's attempts in the shape the server sends progress. */
export function attemptsOfNode(node: { attempts: TrailAttemptIn[] | null }): AttemptsIn | null {
  if (!node.attempts || !node.attempts.length) return null;
  return { chain: Object.keys(node.attempts[0].checkpoints || {}), list: node.attempts };
}

/** The part of a mark/closing worth saying on one line: "16 of 23 parts done then". */
export function thenWords(s: SnapshotIn | null): string {
  if (!s) return '';
  return `${s.doneParts} of ${s.parts} part${s.parts === 1 ? '' : 's'} done then`;
}
export { fmtDay };
