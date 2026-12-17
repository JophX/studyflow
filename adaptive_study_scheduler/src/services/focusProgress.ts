/* Progress logged from an LLM while studying, and a projected finish from what is done so far (FX5; D-21).

   The student studies with a chat assistant open. Focus gives them a prompt to paste into that chat; the assistant
   answers with one line ("PROGRESS: 12 of 28 exercises"), which is pasted back here and becomes the work's count on the
   server (update_task qtyDone, the U5 `qty` facet). Parsing is forgiving -- assistants add words, bold, code fences --
   but never guesses: a line with no number, or a percentage for work that has no count, is refused with the reason.

   The projection uses the rate the student actually shows: units done this sitting per focused minute, once there is
   enough of it to mean something; before that, the work's own stored rate (qty.perHour); else no projection. */

import type { TaskItem, TaskQuantity } from '../types';

export const PROGRESS_UNITS: TaskQuantity['unit'][] = ['pages', 'problems', 'exercises', 'slides', 'questions'];

const UNIT_ALIASES: Record<string, TaskQuantity['unit']> = {
  page: 'pages', pages: 'pages', p: 'pages', pp: 'pages', sidor: 'pages', sida: 'pages',
  problem: 'problems', problems: 'problems', uppgift: 'problems', uppgifter: 'problems', task: 'problems', tasks: 'problems',
  exercise: 'exercises', exercises: 'exercises', övning: 'exercises', övningar: 'exercises', ex: 'exercises',
  slide: 'slides', slides: 'slides', bild: 'slides', bilder: 'slides',
  question: 'questions', questions: 'questions', q: 'questions', fråga: 'questions', frågor: 'questions',
};

export type ParsedProgress =
  | { ok: true; done: number; total: number | null; unit: TaskQuantity['unit'] | null; percent: boolean; note: string }
  | { ok: false; reason: string };

/** Read an assistant's answer. Accepts "PROGRESS: 12 of 28 exercises", "12/28", "done 12 of 28", "40%", JSON
    {"done":12,"total":28,"unit":"exercises"}; the PROGRESS line wins when there are several numbers. */
export function parseProgressReply(raw: string): ParsedProgress {
  const text = String(raw || '').replace(/```[a-z]*|```/gi, ' ').replace(/[*_`]/g, '').trim();
  if (!text) return { ok: false, reason: 'Paste the assistant’s answer first.' };

  const json = text.match(/\{[\s\S]*?\}/);
  if (json) {
    try {
      const o = JSON.parse(json[0]);
      const done = Number(o.done);
      if (isFinite(done) && done >= 0) {
        const total = o.total != null && isFinite(Number(o.total)) ? Number(o.total) : null;
        return finish(done, total, unitOf(String(o.unit || '')), false, String(o.note || ''));
      }
    } catch { /* not JSON after all; read it as text */ }
  }

  const line = (text.split(/\r?\n/).find((l) => /progress\s*:/i.test(l)) || text).replace(/^.*?progress\s*:\s*/i, '');
  const note = (text.split(/\r?\n/).find((l) => /note\s*:/i.test(l)) || '').replace(/^.*?note\s*:\s*/i, '').trim();

  const pct = line.match(/(\d{1,3}(?:[.,]\d+)?)\s*%/);
  const frac = line.match(/(\d+)\s*(?:\/|of|av|out of)\s*(\d+)\s*([\p{L}]+)?/iu);
  if (frac) return finish(Number(frac[1]), Number(frac[2]), unitOf(frac[3] || line), false, note);
  if (pct) return finish(Number(pct[1].replace(',', '.')), 100, null, true, note);
  const single = line.match(/(\d+)\s*([\p{L}]+)?/u);
  if (single) return finish(Number(single[1]), null, unitOf(single[2] || ''), false, note);
  return { ok: false, reason: 'No count in that answer. It should say something like "PROGRESS: 12 of 28 exercises".' };
}

function unitOf(s: string): TaskQuantity['unit'] | null {
  const words = String(s || '').toLowerCase().match(/[\p{L}]+/gu) || [];
  for (const w of words) if (UNIT_ALIASES[w]) return UNIT_ALIASES[w];
  return null;
}

function finish(done: number, total: number | null, unit: TaskQuantity['unit'] | null, percent: boolean, note: string): ParsedProgress {
  if (!isFinite(done) || done < 0) return { ok: false, reason: 'The count must be zero or more.' };
  if (total != null && (!isFinite(total) || total < 1)) return { ok: false, reason: 'The total must be at least 1.' };
  if (total != null && done > total) return { ok: false, reason: `That says ${done} done of ${total}; the done count cannot be above the total.` };
  return { ok: true, done: Math.round(done), total: total != null ? Math.round(total) : null, unit, percent, note };
}

/** The update_task params a parsed answer means for this task, or why it cannot be applied. */
export function progressPatch(task: TaskItem, p: ParsedProgress): { ok: true; params: Record<string, unknown>; said: string } | { ok: false; reason: string } {
  if (!p.ok) return p;
  const q = task.quantity;
  if (p.percent) {
    if (!q) return { ok: false, reason: 'A percentage needs a count to apply to. Ask for "X of Y exercises" (or pages, problems...), or give this work a count first.' };
    const done = Math.round((p.done / 100) * q.total);
    return { ok: true, params: { qtyDone: done }, said: `${done} of ${q.total} ${q.unit} (${p.done}%)` };
  }
  if (q) {
    const params: Record<string, unknown> = { qtyDone: p.done };
    if (p.total != null && p.total !== q.total) params.qtyTotal = p.total;
    if (p.unit && p.unit !== q.unit) params.qtyUnit = p.unit;
    const total = p.total ?? q.total;
    if (p.done > total) return { ok: false, reason: `${p.done} is more than the ${total} ${q.unit} this work has.` };
    return { ok: true, params, said: `${p.done} of ${total} ${p.unit || q.unit}` };
  }
  if (p.total == null) return { ok: false, reason: 'This work has no count yet, so the answer needs a total too ("12 of 28 exercises").' };
  const unit = p.unit || 'exercises';
  return { ok: true, params: { qtyUnit: unit, qtyTotal: p.total, qtyDone: p.done }, said: `${p.done} of ${p.total} ${unit}` };
}

/** The prompt the student pastes into their assistant. */
export function progressPrompt(task: TaskItem, courseName?: string): string {
  const q = task.quantity;
  const where = q ? `It has ${q.total} ${q.unit} in total; before this session I had done ${q.done}.` : 'Count it in pages, problems, exercises, slides or questions, whichever fits.';
  return [
    `I am tracking my progress on "${task.title}"${courseName ? ` (${courseName})` : ''}. ${where}`,
    'From what we have worked through in this conversation, how far am I now in total?',
    'Answer with exactly one line and nothing else, in this form:',
    `PROGRESS: <done> of <total> ${q ? q.unit : '<unit>'}`,
  ].join('\n');
}

export interface Projection {
  done: number;
  total: number;
  unit: string;
  percent: number;
  /** Units per focused hour behind the projection, and where it came from. */
  ratePerHour: number | null;
  rateFrom: 'this_sitting' | 'stored' | null;
  /** Focused minutes still needed at that rate, and the clock time it lands on if the student keeps going. */
  minutesLeft: number | null;
  finishAtMs: number | null;
}

/** At least this much focused time and one unit this sitting before its own rate is trusted over the stored one. */
export const MIN_SITTING_MIN = 10;

export function project(task: TaskItem, sitting: { startDone: number; focusedMin: number } | null, nowMs: number): Projection | null {
  const q = task.quantity;
  if (!q || !(q.total > 0)) return null;
  const done = Math.min(q.total, Math.max(0, q.done));
  let rate: number | null = null, from: Projection['rateFrom'] = null;
  if (sitting && sitting.focusedMin >= MIN_SITTING_MIN && done - sitting.startDone >= 1) {
    rate = ((done - sitting.startDone) / sitting.focusedMin) * 60; from = 'this_sitting';
  } else if (q.perHour && q.perHour > 0) {
    rate = q.perHour; from = 'stored';
  }
  const left = q.total - done;
  const minutesLeft = rate ? Math.round((left / rate) * 60) : null;
  return {
    done, total: q.total, unit: q.unit, percent: Math.round((done / q.total) * 100),
    ratePerHour: rate != null ? Math.round(rate * 10) / 10 : null, rateFrom: from,
    minutesLeft, finishAtMs: minutesLeft != null ? nowMs + minutesLeft * 60000 : null,
  };
}
