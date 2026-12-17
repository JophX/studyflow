import { fmtDuration } from './duration';
/* THE VERDICT (C1/C2, 2026-09-27): the one sentence Today opens with.

   Three outside reviews of the app (docs/overhaul/CRITIQUE_STRESS_UX.md) agreed on the order a student needs:
   verdict, then action, then evidence. Today made the student read a page of cards to work out "am I OK?", and never
   said "you're done" when the day's work was finished. This answers first, honestly: it never says the plan fits while
   the plan is short (the student prefers the real numbers, and silence would mean failing quietly), and when the day's
   blocks are done it says so and names tomorrow's start, so stopping is allowed. Pure: a probe reads the words. */

export type VerdictState = 'decide' | 'kept' | 'on_track' | 'done' | 'rest' | 'free';

export interface VerdictInput {
  /** minutes of dated work that will not be ready by their dates (0 when it fits) */
  shortMin: number;
  /** the student chose "Keep the plan as it is" for now */
  fitKept: boolean;
  /** "Sat 21 Nov": the end of the planning horizon, for the short headline */
  horizonWords?: string | null;
  blocksToday: number;
  blocksLeft: number;
  doneMin: number;
  restDay: boolean;
  /** tomorrow's (or the next day's) first study block */
  next?: { startMs: number; title: string } | null;
  nowMs: number;
  /** All-in (no daily limit): what does not fit, does not fit in every free hour either (2026-10-02) */
  allIn?: boolean;
  /** which days are over (Q92, crunchModel.ts): said as the days, with what gets less time there */
  crunch?: { days: string; overMin: number; headline: string; need: string; cut: string; more: number } | null;
}

export interface Verdict {
  state: VerdictState;
  headline: string;
  detail: string;
  tone: 'ok' | 'attention' | 'neutral';
  /** "Choose" opens the fit decision */
  action?: 'fit';
}

const SHORT = 60;
/* the app's one way to say a duration (duration.ts, Q63) */
const hm = (min: number): string => fmtDuration(min);
function when(ms: number, nowMs: number): string {
  const d = new Date(ms), n = new Date(nowMs);
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).toDateString() === d.toDateString();
  return tomorrow ? `tomorrow at ${t}` : `${d.toLocaleDateString(undefined, { weekday: 'long' })} at ${t}`;
}

export function toVerdict(i: VerdictInput): Verdict {
  const short = i.shortMin >= SHORT;
  const blocks = (n: number) => `${n} block${n === 1 ? '' : 's'}`;
  const nextWords = i.next ? ` Next: ${i.next.title}, ${when(i.next.startMs, i.nowMs)}.` : '';

  // the day's work is done: stopping is allowed, and said
  if (i.blocksToday > 0 && i.blocksLeft === 0) {
    if (i.doneMin <= 0) {
      return { state: 'done', tone: 'neutral', headline: 'Today’s blocks have passed.',
        detail: 'Their work is back in the plan, so nothing is lost; the next days carry it.' + nextWords };
    }
    return {
      state: 'done', tone: 'ok',
      headline: `Done for today${i.doneMin > 0 ? `: ${hm(i.doneMin)} studied` : ''}.`,
      detail: (short && !i.fitKept
        ? 'The plan still has a choice waiting about what moves; it can wait until tomorrow.'
        : 'The plan holds the rest; nothing else is needed today.') + nextWords,
    };
  }
  if (i.restDay) {
    return { state: 'rest', tone: 'ok', headline: 'Rest day.', detail: 'Nothing is planned today; the plan picks up after it.' + nextWords };
  }
  /* WHICH DAYS ARE OVER (Q92, the student: "Red should say which days are overloaded, not just colour a task"): the
     verdict names the days and by how much, what everything due by then needs against what the days hold, and what
     gets less time as planned; the student chooses what changes. */
  if (short && !i.fitKept && i.crunch) {
    return {
      state: 'decide', tone: 'attention', action: 'fit',
      headline: `${i.crunch.headline}.`,
      // the button says "Choose what changes" and the page says how many blocks are left: the verdict keeps the facts
      detail: [i.crunch.need, i.crunch.more ? `${i.crunch.more === 1 ? 'One more stretch is' : `${i.crunch.more} more stretches are`} over later.` : ''].filter(Boolean).join(' '),
    };
  }
  if (short && !i.fitKept) {
    return {
      state: 'decide', tone: 'attention', action: 'fit',
      headline: `Your plan can’t hold everything${i.horizonWords ? ` before ${i.horizonWords}` : ''}.`,
      detail: (i.allIn
        ? `About ${hm(i.shortMin)} won’t be ready by its dates, even All-in (every free hour planned). Choose what changes; each option says what it buys.`
        : `About ${hm(i.shortMin)} won’t be ready by its dates at your daily limit. Choose what changes, or push harder; each option says what it buys.`)
        + (i.blocksLeft > 0 ? ` Today: ${blocks(i.blocksLeft)} left.` : ''),
    };
  }
  if (short && i.fitKept) {
    return {
      state: 'kept', tone: 'neutral', action: 'fit',
      headline: i.blocksLeft > 0 ? `Today: ${blocks(i.blocksLeft)} left.` : 'Nothing planned today.',
      detail: i.crunch ? `You kept the plan as it is; ${i.crunch.days} is still over by about ${hm(i.crunch.overMin)}.`
        : `You kept the plan as it is; it is still about ${hm(i.shortMin)} short of your dates.`,
    };
  }
  if (i.blocksLeft > 0) {
    return {
      state: 'on_track', tone: 'ok',
      headline: `On track: today’s plan fits your deadlines. ${blocks(i.blocksLeft)} left today.`,
      detail: 'Do the next block when it comes; the planner keeps the rest in place.',
    };
  }
  return { state: 'free', tone: 'ok', headline: 'No study planned today.', detail: 'Your deadlines are covered by the plan.' + nextWords };
}
