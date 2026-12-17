/* THE PASS MAP, AS EVERY SCREEN SAYS IT (Q115, docs/overhaul/DESIGN_STEPS.md). The server builds each course's pass map
   (passport_model.js passMap: every requirement as one checklist of steps, where it stands, the next required step);
   this file only says it: when a step happens, how a requirement stands, what a tick writes. Pure, so a probe reads the
   exact words. The Courses screen, the passport sheet and Work use it. */
import type { StepAct, StepNeed } from './passportView';
import { fmtDayTime } from './passportView';

export interface StepTiming {
  kind: 'at' | 'by' | 'after' | 'none';
  at?: number; end?: number | null; where?: string | null;
  by?: number; station?: string; inherited?: boolean; before?: string | null; opens?: number | null;
}
export interface PassStep {
  id: string; nodeId: string; source: 'node' | 'chain' | 'self'; chain?: string; place?: string;
  name: string; act: StepAct; need: StepNeed; check: string; done: boolean;
  outcome?: 'passed' | 'failed' | 'completion' | null; state?: string | null; timing: StepTiming;
  hours?: number; doneHours?: number; attendance?: string; substitute?: string; taskId?: string; after?: string[];
  parts?: { done: number; total: number; atLeast?: number }; children?: PassStep[]; attempt?: number | null; perChance?: boolean;
}
export interface PassState {
  stage: string | null; requiredDone: number; requiredTotal: number;
  next: { id: string; name: string; act: StepAct; timing: StepTiming } | null; rule?: { atLeast: number; of: number };
}
export interface PassRequirement { id: string; name: string; label: string; detail?: string | null; noun: string | null; kind: string; need: StepNeed; pass: PassState; steps: PassStep[] }
export interface PassMap { courseId: string; requirements: PassRequirement[]; toPass: { total: number; done: number } }

const hm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** When a step happens or is due, in words: "Tue 13 Oct 08:00–10:00", "by Fri 16 Oct 13:00", "before the exam". */
export function whenWords(t: StepTiming | null | undefined): string {
  if (!t) return '';
  if (t.kind === 'at' && t.at) return `${fmtDayTime(t.at)}${t.end ? `–${sameDay(t.at, t.end) ? hm(t.end) : fmtDayTime(t.end)}` : ''}`;
  if (t.kind === 'by' && t.by) return t.inherited && t.before ? `before ${t.before} (${fmtDayTime(t.by)})` : `by ${fmtDayTime(t.by)}`;
  if (t.kind === 'after') return 'after it';
  return '';
}
/** Why it has that date: the station of its route it is for (Q110). */
export const forWords = (t: StepTiming | null | undefined) => (t && t.kind === 'by' && t.station ? `for ${t.station}` : '');

export const NEED_WORDS: Record<StepNeed, string> = { required: 'Required', expected: 'Expected', optional: 'Optional' };
export const ACT_WORDS: Record<StepAct, string> = { do: 'Do', attend: 'Attend', confirm: 'Confirm', result: 'Result' };

/* WHAT THE CARD DRAWS. A run of three or more expected work steps (an exam's chapters) is one line that opens; optional
   steps fold under "+N optional"; everything else is a line of its own, in the requirement's order. */
export type MapLine = { step: PassStep } | { group: PassStep[]; name: string };
export function mapLines(steps: PassStep[]): { lines: MapLine[]; optional: PassStep[] } {
  const optional = steps.filter((s) => s.need === 'optional');
  const shown = steps.filter((s) => s.need !== 'optional');
  const lines: MapLine[] = [];
  for (let i = 0; i < shown.length; i++) {
    const s = shown[i];
    if (s.act === 'do' && s.need === 'expected') {
      let j = i;
      while (j < shown.length && shown[j].act === 'do' && shown[j].need === 'expected') j++;
      if (j - i >= 3) { lines.push({ group: shown.slice(i, j), name: `${j - i} study steps` }); i = j - 1; continue; }
    }
    lines.push({ step: s });
  }
  return { lines, optional };
}

/* WHERE A REQUIREMENT STANDS, in a few words, and its tone. */
export type MapTone = 'done' | 'waiting' | 'short' | 'todo';
export function standWords(r: PassRequirement): { words: string; tone: MapTone } {
  const p = r.pass;
  switch (p.stage) {
    case 'done': return { words: 'Passed', tone: 'done' };
    case 'waiting_result': return { words: 'Waiting for the result', tone: 'waiting' };
    case 'failed': return { words: 'Not passed: the next chance is the next step', tone: 'short' };
    case 'completion': return { words: 'Needs completion', tone: 'short' };
    case 'next_chance': return { words: 'Moved to its next chance', tone: 'todo' };
    case 'resit': return { words: 'Re-sit', tone: 'todo' };
    default: break;
  }
  return { words: p.next ? `Next: ${p.next.name}${whenWords(p.next.timing) ? ' · ' + whenWords(p.next.timing) : ''}` : '', tone: 'todo' };
}
/** "4 of 9 required", or the rule's words ("2 of 3 needed"). */
export function countWords(p: PassState): string {
  if (p.rule) return `${p.requiredDone} of ${p.rule.atLeast} needed (of ${p.rule.of})`;
  return p.requiredTotal ? `${p.requiredDone} of ${p.requiredTotal} required` : '';
}
/** The course's line: how many requirements are passed, and the next required step anywhere. */
export function courseWords(m: PassMap, withNext = true): string {
  const open = m.requirements.filter((r) => r.need === 'required' && r.pass.stage !== 'done');
  const nexts = open.map((r) => r.pass.next ? { r, n: r.pass.next } : null).filter((x): x is { r: PassRequirement; n: NonNullable<PassState['next']> } => !!x);
  const dated = nexts.map((x) => ({ ...x, ms: x.n.timing.at || x.n.timing.by || Infinity })).sort((a, b) => a.ms - b.ms)[0];
  const head = m.toPass.total ? `To pass: ${m.toPass.done} of ${m.toPass.total} done` : '';
  return [head, dated && withNext ? `next: ${dated.n.name} (${dated.r.label})${whenWords(dated.n.timing) ? ' · ' + whenWords(dated.n.timing) : ''}` : ''].filter(Boolean).join(' · ');
}

/* WHAT A TICK WRITES. One write per kind of step, the same everywhere: a step of the chain records (or clears) its
   checkpoint on the chance; a moment is attended (or not answered); anything else is done (or not). A result asks which
   (resultWrites); a group is ticked by its parts. */
export interface StepWrite { action: string; params: Record<string, unknown>; said: string }
export function checkWrite(courseId: string, s: PassStep, done: boolean): StepWrite | null {
  if (s.children && s.children.length) return null;
  if (s.act === 'result') return null;
  if (s.source === 'chain') {
    return { action: 'passport_record_step', params: { courseId, nodeId: s.nodeId, step: s.chain, attempt: s.attempt ?? undefined, ...(done ? {} : { clear: true }) },
      said: done ? `${s.name}: ${s.check.toLowerCase()}.` : `${s.name}: not ${s.check.toLowerCase()}.` };
  }
  if (s.act === 'attend') return { action: 'passport_attendance', params: { courseId, nodeId: s.nodeId, answer: done ? 'attended' : 'unknown' }, said: done ? `${s.name}: you were there.` : `${s.name}: not answered.` };
  return { action: 'passport_record_step', params: { courseId, nodeId: s.nodeId, step: done ? 'done' : 'not_started' }, said: done ? `${s.name}: ${s.check.toLowerCase()}.` : `${s.name}: not done.` };
}
/** A result's choices: the chain's (on the chance) or a result step's own. */
export function resultWrites(courseId: string, s: PassStep): { label: string; write: StepWrite }[] {
  if (s.source === 'chain') {
    return ([['passed', 'Passed'], ['komplettering', 'Needs completion'], ['failed', 'Not passed']] as const).map(([step, label]) => ({ label,
      write: { action: 'passport_record_step', params: { courseId, nodeId: s.nodeId, step, attempt: s.attempt ?? undefined }, said: `${s.name}: ${label.toLowerCase()}.` } }));
  }
  return ([['done', 'Passed'], ['failed', 'Not passed']] as const).map(([step, label]) => ({ label,
    write: { action: 'passport_record_step', params: { courseId, nodeId: s.nodeId, step }, said: `${s.name}: ${label.toLowerCase()}.` } }));
}
