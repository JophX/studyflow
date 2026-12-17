/* A PLAN THAT FITS (student-first SF3, 2026-09-27): the one decision instead of a daily wall.

   The student's term needs ~250 h of study against ~3 h a day. The app said so every morning as "172 chunks (143.3h)
   unserviceable", in red, with "Plan 14 a day" as the way out. What a student under that load needs is the choice,
   stated once, calmly, with what each option buys:
     - the shortfall in hours, and by when;
     - two exams at the same time: you can sit only one, so pick which (the other moves to its resit);
     - each exam that could be taken at its next chance, least ready first, with what it frees and what is left then;
     - reading or exercises that could be done in spare time instead of by a date;
     - a higher daily limit, only up to a healthy day (the engine clamps it), with what it buys;
     - "keep the plan as it is", which is also an answer.
   Every number is the engine's own projection (scheduling_engine.js _forecastOutlook: shortMin, fit, options); nothing
   here plans. Pure, so a probe reads the exact words. */

import { fmtHours } from './outlookModel';
import { toCrunchView, type Crunch, type CrunchNameOf, type CrunchView } from './crunchModel';

export interface FitCandidate {
  id: string;
  title: string;
  course?: string | null;
  kind?: string | null;
  action: 'defer' | 'spare';
  /** Q118: its rank (expected and optional work is offered first: passing does not need it) */
  need?: 'required' | 'expected' | 'optional' | null;
  dueAtMs: number;
  overdue?: boolean;
  needMin: number;
  getsMin: number;
  frees: number;
  shortAfter: number;
  readyFraction: number;
}

export interface FitOutlook {
  dailyLimitChunks: number;
  dailyLimitMin: number;
  horizonEndMs?: number;
  shortMin?: number;
  fit?: FitCandidate[];
  options?: { limit: number; limitMin: number; shortMin?: number; calendarBound?: boolean }[];
  /** All-in, measured at the setting's top limit (C4). */
  allIn?: { limit: number; limitMin: number; shortMin: number } | null;
  /** the short work grouped by its dates (Q92): which days are over */
  crunch?: Crunch[];
  /** the same projection at the pace actually kept (Q43): its shortfall, said beside the plan's */
  atPace?: { dailyMin: number; days: number; shortMin?: number } | null;
}

export interface FitChoice {
  id: string;
  title: string;
  course: string | null;
  action: 'defer' | 'spare';
  /** the button: "Take it at the next chance", "Spare time only" */
  label: string;
  /** "Mon 23 Oct · 22% ready at this pace" */
  when: string;
  /** "Frees 77 h: then 89 h short" / "...: then everything fits" */
  buys: string;
}

export interface FitClash {
  when: string;
  a: FitChoice;
  b: FitChoice;
}

export interface FitLever { limit: number; action: string; words: string; allIn?: boolean }

export interface FitView {
  headline: string;
  detail: string;
  shortMin: number;
  /** which days are over, and what gets less time there (Q92); null when the engine did not group it */
  crunch: CrunchView | null;
  /** "At the pace you keep (8 h 23 min a day, the last 7 days), about 102 h won't be ready by its dates." */
  atPaceWords: string | null;
  clashes: FitClash[];
  choices: FitChoice[];
  levers: FitLever[];
}

/** Below this the plan is treated as fitting: an hour short over weeks is noise, not a decision. */
export const FIT_MIN_SHORT = 60;

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function choiceOf(c: FitCandidate): FitChoice {
  const pct = Math.round((c.readyFraction || 0) * 100);
  const after = c.shortAfter < FIT_MIN_SHORT ? 'then everything fits' : `then ${fmtHours(c.shortAfter)} short`;
  return {
    id: c.id, title: c.title, course: c.course || null, action: c.action,
    label: c.action === 'defer' ? 'Take it at the next chance' : 'Spare time only',
    when: c.action === 'defer'
      ? `${fmtDay(c.dueAtMs)} · ${pct}% of it booked`
      : `${c.overdue ? 'was due ' : 'due '}${fmtDay(c.dueAtMs)} · ${fmtHours(c.needMin)} left${c.need === 'expected' || c.need === 'optional' ? ` · ${c.need}: passing does not need it` : ''}`,
    buys: `Frees ${fmtHours(c.frees)}: ${after}`,
  };
}

export function toFitView(o: FitOutlook | null | undefined, nameOf?: CrunchNameOf, cfg?: { allIn?: boolean }): FitView | null {
  if (!o || !(Number(o.shortMin) >= FIT_MIN_SHORT)) return null;
  const shortMin = Number(o.shortMin);
  const fit = Array.isArray(o.fit) ? o.fit : [];

  // two exams at the same time: one decision, not two separate offers
  const clashes: FitClash[] = [];
  const paired = new Set<string>();
  const exams = fit.filter((c) => c.action === 'defer');
  exams.forEach((x) => exams.forEach((y) => {
    if (x.id >= y.id || paired.has(x.id) || paired.has(y.id)) return;
    if (Math.abs(x.dueAtMs - y.dueAtMs) < 60 * 60000) {
      paired.add(x.id); paired.add(y.id);
      clashes.push({ when: `${fmtDay(x.dueAtMs)} ${fmtTime(x.dueAtMs)}`, a: choiceOf(x), b: choiceOf(y) });
    }
  }));
  const choices = fit.filter((c) => !paired.has(c.id)).map(choiceOf);

  const levers: FitLever[] = [];
  const opts = (o.options || []).filter((x) => typeof x.shortMin === 'number');
  const best = opts[opts.length - 1];
  if (best && shortMin - (best.shortMin as number) >= 5 * 60) {
    levers.push({ limit: best.limit, action: `Study up to ${fmtHours(best.limitMin)} a day`,
      words: (best.shortMin as number) < FIT_MIN_SHORT ? 'Then everything fits.' : `Then ${fmtHours(best.shortMin as number)} short instead of ${fmtHours(shortMin)}.` });
  }

  /* All-in (C4): the push option, measured. The student likes the pressure; the screen says what it buys and what it
     costs, and they choose. */
  if (o.allIn && shortMin - o.allIn.shortMin >= 5 * 60) {
    levers.push({ limit: o.allIn.limit, allIn: true, action: 'All-in: as much as your days allow',
      words: (o.allIn.shortMin < FIT_MIN_SHORT ? 'Then about everything fits.' : `Then about ${fmtHours(o.allIn.shortMin)} short instead of ${fmtHours(shortMin)}.`)
        + ' Evenings and weekends count too; sleep and breaks still hold. Turn it off any time.' });
  }

  /* WHICH DAYS ARE OVER (Q92): said as the days and by how much, with what gets less time there, instead of a total
     "before" the end of the horizon; the old words stay for an outlook that does not group its short work. */
  const crunch = toCrunchView(o.crunch, nameOf || ((id, it) => (it && it.title) || 'that work'), cfg);
  const until = o.horizonEndMs ? ` before ${fmtDay(o.horizonEndMs)}` : '';
  const ap = o.atPace && typeof o.atPace.shortMin === 'number' && o.atPace.shortMin >= shortMin + FIT_MIN_SHORT ? o.atPace : null;
  const atPaceWords = ap ? `At the pace you keep (${fmtHours(ap.dailyMin)} a day, the last ${ap.days} days), about ${fmtHours(ap.shortMin as number)} won’t be ready by its dates.` : null;
  return {
    shortMin, crunch, atPaceWords,
    headline: crunch ? crunch.headline : `Your plan can’t hold everything${until}`,
    detail: crunch
      ? [crunch.need, crunch.cut, crunch.more ? `${crunch.more === 1 ? 'One more stretch is' : `${crunch.more} more stretches are`} over later.` : '',
        'You choose what changes; each choice says what it buys, and every one can be undone.'].filter(Boolean).join(' ')
      : `At your daily limit (${fmtHours(o.dailyLimitMin)}), about ${fmtHours(shortMin)} of exam prep and deadlines won’t be ready by their dates. `
        + 'You choose what moves; each choice says what it buys, and every one can be undone.',
    clashes, choices, levers,
  };
}
