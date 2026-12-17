import { fmtDuration } from './duration';
/* THE RECAP: what the student did with yesterday's plan, and the streak (2026-09-27, living the week forward).

   Moving time showed the app never acknowledged anything: a day of every block done and a day of none looked the same
   the next morning, and a missed block silently reappeared somewhere else. The server counts (assignment_state.js
   studyRecap); this says it. The tone is deliberate: a kept-up day is recognised (and the streak grows), a missed one
   is told plainly with where its work went and that nothing is lost, never with guilt. Pure, so a probe reads the
   words. */

export interface RecapDay {
  dayMs: number;
  planned: number;
  done: number;
  missed: number;
  doneMin: number;
  plannedMin: number;
  missedTitles?: string[];
  /** the task each missed block was for (parallel to missedTitles), so it can be named by its label */
  missedTaskIds?: (string | null)[];
}

export interface Recap {
  today?: RecapDay | null;
  yesterday?: RecapDay | null;
  days?: RecapDay[];
  streakDays?: number;
  /** exams whose sitting was yesterday */
  examsYesterday?: string[];
}

export type RecapTone = 'ok' | 'attention' | 'neutral';
export type DotState = 'all' | 'some' | 'none' | 'empty' | 'today';

export interface RecapView {
  tone: RecapTone;
  headline: string;
  detail: string | null;
  dots: { dayMs: number; state: DotState; label: string }[];
}

/* the app's one way to say a duration (duration.ts, Q63) */
const hours = (min: number): string => fmtDuration(min);
function blocks(n: number): string { return `${n} block${n === 1 ? '' : 's'}`; }
/** "Exam (2/20) [Concept Synthesis] · DVG: 5DV037 Fundamentals ..." -> "5DV037 Fundamentals ..." */
function workName(title: string): string {
  const t = String(title || '').replace(/^.*?·\s*/, '').replace(/^[A-Z0-9ÅÄÖ]{2,12}:\s*/, '');
  return t.length > 48 ? t.slice(0, 46) + '…' : t;
}

export function toRecapView(r: Recap | null | undefined, nowMs: number, labelOf?: (taskId: string) => string | null | undefined): RecapView | null {
  if (!r) return null;
  const y = r.yesterday && r.yesterday.planned > 0 ? r.yesterday : null;
  const streak = r.streakDays || 0;
  const todayStart = new Date(new Date(nowMs).toDateString()).getTime();
  const dots = (r.days || []).map((d) => {
    const isToday = d.dayMs >= todayStart;
    const state: DotState = isToday ? 'today' : !d.planned ? 'empty' : d.done === d.planned ? 'all' : d.done > 0 ? 'some' : 'none';
    const label = new Date(d.dayMs).toLocaleDateString(undefined, { weekday: 'short' }) + ': '
      + (d.planned ? `${d.done} of ${blocks(d.planned)} done` : 'nothing planned');
    return { dayMs: d.dayMs, state, label };
  });
  const sat = (r.examsYesterday || []).filter(Boolean);
  if (sat.length) {
    const names = sat.map((t) => (t.length > 60 ? t.slice(0, 58) + '…' : t)).join(' and ');
    return { tone: 'ok', dots, headline: `You sat ${names} yesterday. That one is done.`,
      detail: 'Results usually take a few weeks; the app asks how it went then. Today the plan moves on to what is next.' };
  }
  /* No streak (C3, 2026-09-27): "N days in a row" makes one missed day a broken thing, and three outside reviews agreed it
     invites "I already ruined it" and token work to keep it alive. What is said instead is how many of the last seven
     days had study in them, which a missed day only dents. */
  const studied = dots.filter((d) => d.state === 'all' || d.state === 'some').length;
  const week = studied >= 2 ? ` You studied on ${studied} of the last 7 days.` : '';
  void streak;
  if (!y) {
    if (studied < 2) return null;
    return { tone: 'ok', headline: `You studied on ${studied} of the last 7 days.`, detail: null, dots };
  }
  if (y.done === y.planned) {
    return { tone: 'ok', dots,
      headline: `Yesterday: all ${blocks(y.planned)} done (${hours(y.doneMin)}).${week}`,
      detail: 'That is exactly the pace the plan needs.' };
  }
  const names = Array.from(new Set((y.missedTitles || []).map((t, i) => { const id = (y.missedTaskIds || [])[i]; return (id && labelOf && labelOf(id)) || workName(t); }))).slice(0, 2);
  const missedWords = names.length ? ` (${names.join(', ')})` : '';
  if (y.done === 0) {
    // several days in a row: say how many, and where the consequence is shown (the outlook), still without guilt
    let run = 0;
    for (let i = dots.length - 2; i >= 0 && (dots[i].state === 'none' || dots[i].state === 'empty'); i--) if (dots[i].state === 'none') run++;
    if (run >= 2) {
      return { tone: 'attention', dots, headline: `No study on the last ${run} days.`,
        // "Coming up" (below on Today) is where the consequence is shown: it named a section that no longer exists (2026-10-01)
        detail: 'Their work is back in the plan, so nothing is lost yet, but there are fewer days left to do it. Coming up, below, shows how ready each deadline will be now. One block today is the best next step.' };
    }
    return { tone: 'attention', dots, headline: `Yesterday’s ${blocks(y.planned)} weren’t done.`,
      detail: `Their work${missedWords} is back in the plan, so nothing is lost; the next days are a little fuller. One block today keeps things moving.` };
  }
  return { tone: 'attention', dots, headline: `Yesterday: ${y.done} of ${blocks(y.planned)} done (${hours(y.doneMin)}).`,
    detail: `The other ${y.missed || (y.planned - y.done)}${missedWords} ${(y.missed || y.planned - y.done) === 1 ? 'is' : 'are'} back in the plan, so nothing is lost.` };
}
