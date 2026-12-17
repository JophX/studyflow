import { fmtDuration } from './duration';
/* WHICH DAYS ARE OVER (Q92, 2026-10-07, the student's "build both" to: "Red should say which days are overloaded, not
   just colour a task"). A red row said "Assignment 2 won't fit" as if Assignment 2 were the problem; the fact was that
   everything due by Oct 22-23 needed more time than the days before held. The engine groups the short work by its dates
   (scheduling_engine.js _forecastOutlook crunch: the work due close together competes for the same days) and this says
   it once, the way the student reads a timetable: the days, by how much they are over, what everything due by then needs
   against what the days hold, and, as planned, what gets less time. Each piece that gets less carries what "Focus on
   this" would do (measured by the engine: it gets its hours, and this work gets less). Pure: a probe reads the words. */

export interface CrunchItem {
  id: string;
  title: string;
  course?: string | null;
  kind?: string | null;
  dueAtMs: number;
  needMin: number;
  getsMin: number;
  /** false: no date of its own (bounded by its course's exam) */
  dated?: boolean;
  /** "Focus on this", measured: what it then gets, the shortfall after, and [id, minutes less] of the work that pays */
  first?: { getsMin: number; shortMin: number; lose: [string, number][] };
}

export interface Crunch {
  fromMs: number;
  toMs: number;
  overMin: number;
  items: CrunchItem[];
  dueCount?: number;
  dueNeedMin?: number;
  dueGetsMin?: number;
  /** how many pieces are short in all (the engine sends the five shortest) */
  shortCount?: number;
}

/** How a piece of work is named in a sentence ("the Prestanda exam", "AI Assignment 2"): the screens know the courses. */
export type CrunchNameOf = (id: string, item?: CrunchItem | null) => string;

export interface CrunchRow {
  id: string;
  name: string;
  /** "28 h of 77 h planned" */
  words: string;
  /** what "Focus on this" does, measured */
  first: string | null;
  needMin: number;
  dated: boolean;
}

export interface CrunchView {
  /** "Fri 23 Oct", "Fri 23 – Mon 26 Oct" */
  days: string;
  overMin: number;
  /** "Fri 23 Oct is over by about 63 h" (no full stop: the screens add their own) */
  headline: string;
  /** "Everything due by then needs 230 h; the days before then hold 167 h of it." */
  need: string;
  /** "As planned, the Prestanda exam gets 28 h of 77 h, and ..." */
  cut: string;
  rows: CrunchRow[];
  /** further stretches that are over, later */
  more: number;
}

// the app's one way to name a day (fitModel, outlookModel): the viewer's locale
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

export function crunchDays(fromMs: number, toMs: number): string {
  return new Date(fromMs).toDateString() === new Date(toMs).toDateString() ? fmtDay(fromMs) : `${fmtDay(fromMs)} – ${fmtDay(toMs)}`;
}

const hm = (min: number) => fmtDuration(Math.max(0, Math.round(min)));
const gets = (i: CrunchItem) => (i.getsMin >= 30 ? `${hm(i.getsMin)} of ${hm(i.needMin)}` : `none of its ${hm(i.needMin)}`);
function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return parts.slice(0, -1).join(', ') + ', and ' + parts[parts.length - 1];
}

export function toCrunchView(crunch: Crunch[] | null | undefined, nameOf: CrunchNameOf, opts?: { allIn?: boolean }): CrunchView | null {
  const groups = (Array.isArray(crunch) ? crunch : []).filter((g) => g && g.overMin >= 60 && Array.isArray(g.items) && g.items.length > 0);
  if (!groups.length) return null;
  const g = groups[0];
  const days = crunchDays(g.fromMs, g.toMs);
  const holds = typeof g.dueNeedMin === 'number' && typeof g.dueGetsMin === 'number' && g.dueNeedMin > g.dueGetsMin
    ? `Everything due by then needs ${hm(g.dueNeedMin)}; ${opts?.allIn ? 'even All-in, ' : ''}the days before then hold ${hm(g.dueGetsMin)} of it.`
    : '';
  const shown = g.items.slice(0, 3);
  const cutParts = shown.map((i) => `${nameOf(i.id, i)} gets ${gets(i)}`);
  const total = Math.max(g.items.length, typeof g.shortCount === 'number' ? g.shortCount : 0);
  if (total > shown.length) cutParts.push(`${total - shown.length} more get less too`);
  const rows: CrunchRow[] = g.items.map((i) => {
    let first: string | null = null;
    if (i.first) {
      const full = i.first.getsMin + 1 >= i.needMin;
      const lose = (i.first.lose || []).filter(([, m]) => m >= 30);
      first = `Focus on this: it gets ${full ? `all ${hm(i.needMin)}` : hm(i.first.getsMin)}`
        + (lose.length ? `; then ${list(lose.map(([id, m]) => `${nameOf(id)} gets ${hm(m)} less`))}.` : ', and nothing else gets less.');
    }
    return {
      id: i.id, name: nameOf(i.id, i), needMin: i.needMin, dated: i.dated !== false,
      words: (i.getsMin >= 30 ? `${hm(i.getsMin)} of ${hm(i.needMin)} planned` : `none of ${hm(i.needMin)} planned`)
        + (i.dated === false ? ': with no date of its own, it gets what dated work leaves' : ''),
      first,
    };
  });
  return {
    days, overMin: g.overMin,
    headline: `${days} is over by about ${hm(g.overMin)}`,
    need: holds,
    cut: `As planned, ${list(cutParts)}.`,
    rows,
    more: groups.length - 1,
  };
}

/** "the Prestanda exam", "AI Assignment 2": a piece of work in a sentence, from the screen's tasks and course names
    (an exam by its course; anything else by its course and its requirement label or title). */
export function crunchNamer(
  tasks: { id: string; title: string; reqLabel?: string; kind?: string; courseId?: string }[],
  courseLabel: (courseIdOrCode: string) => string,
): CrunchNameOf {
  return (id, it) => {
    const t = tasks.find((x) => x.id === id);
    const course = courseLabel((t && t.courseId) || (it && it.course) || '');
    const kind = (t && t.kind) || (it && it.kind) || '';
    if (kind === 'exam') {
      const label = t && t.reqLabel && /exam/i.test(t.reqLabel) ? t.reqLabel.toLowerCase() : 'exam';
      return `the ${course ? course + ' ' : ''}${label}`;
    }
    const label = (t && (t.reqLabel || t.title)) || (it && it.title) || 'that work';
    return course ? `${course} ${label}` : label;
  };
}

/** The name as a row title: "Prestanda exam". */
export const crunchRowTitle = (name: string): string => { const s = name.replace(/^the /, ''); return s.charAt(0).toUpperCase() + s.slice(1); };
