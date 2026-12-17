/* PROGRESS, IN WORDS (student-first SF6, 2026-09-27): the Progress screen's view-model over get_progress
   (scratch_inspect/progress.js). Pure: no React, no transport, so a probe reads the exact words.

   The question a student has is "am I going to pass this course?", and the app answered it nowhere: progress was a
   count of planner chunks in a Work sub-tab. Here each course is what it needs to be passed (the exam, the mandatory
   hand-ins, labs, seminars), each with where it stands and what the plan will have done by its date, in words: "Ready
   by its date at this pace", "40% ready by its date at this pace", "Handed in, waiting for the result", "Moved to its
   next chance". The week is minutes actually studied (the study ledger), by course. The tone is information, never
   guilt: a slower week is shown, not compared downward. */

import { fmtHours } from './outlookModel';
import { fmtDuration } from './duration';
import { addDays } from './todayModel';
import { buildChances, type AttemptsIn, type UpcomingIn, type Chances } from './requirementModel';

export interface PgProgress {
  fraction: number; doneMin: number; needMin: number; studiedMin: number;
  parts: { done: number; total: number; doneHours: number; hours: number } | null;
  units: { done: number; total: number; unit: string } | null;
}
export interface PgAtPace { verdict: string; readyFraction: number | null; readyOnMs: number | null; dailyMin: number; days: number }

/** The pace kept, said beside the plan's (2026-10-01: "ready at this pace" meant All-in's 13 h a day, and the student kept
    9.5). Design round 4 (2026-10-14, the student: "I have two hours of this exam in three weeks ... are you seriously
    telling me I will be 85% done? How is that calculated?"): "ready" promised more than a calculation can. The pace kept
    says what it is: the hours that pace would get done by the date, of what is left. */
export function atPaceWords(a: PgAtPace | null | undefined, needMin?: number, doneMin?: number): string | null {
  if (!a) return null;
  const head = `At the pace you keep (${fmtHours(a.dailyMin)} a day, last ${a.days} days)`;
  if (a.verdict === 'ready') return `${head}: all of it in time`;
  if (typeof needMin === 'number' && needMin > 0 && typeof doneMin === 'number' && a.readyFraction != null) {
    const left = Math.max(0, needMin - doneMin);
    const gets = Math.max(0, Math.min(left, Math.round(a.readyFraction * needMin - doneMin)));
    return `${head}: about ${fmtHours(gets)} of the ${fmtHours(left)} left`;
  }
  return `${head}: ${pct(a.readyFraction)} of it done`;
}

export interface PgRow {
  id: string; name: string; kind: string; required: boolean; stage: string;
  dueMs: number | null; dueAssumed?: boolean; taskId: string | null; nodeId: string | null;
  progress: PgProgress; verdict: string; readyFraction: number | null; readyOnMs: number | null; plannedMin: number;
  /** the same forecast at the pace the student has kept lately (null when it says the same as the plan's) */
  atPace?: PgAtPace | null;
  /** a missed date moved to its next chance: when it was missed */
  missedMs?: number | null;
  /** a re-exam / retake (the server's isResitWork), or work on a later attempt */
  resit?: boolean;
  /** the chance before was skipped on purpose (another exam at that time), and why */
  skipped?: boolean;
  skipNote?: string | null;
  /** what the student decided about this exam, in words (a clash choice) */
  examNote?: string | null;
  /** its identity (passport_model.js requirementIdentity): "Assignment 2", its place in the order, the course's own name */
  label?: string | null;
  detail?: string | null;
  order?: number | null;
  /** the attempts behind it (Q17) and the parts marked to revise after a failed sitting */
  attempts?: AttemptsIn | null;
  /** other sittings already on the calendar, after the attempt it is on (Q19) */
  upcoming?: UpcomingIn[];
  revise?: { count: number; parts: { id: string; name: string; hours: number }[] } | null;
  /** Q97: the steps inside it planned on their own (a survey due before the workshop), each with where it stands */
  steps?: PgStep[];
}
export interface PgStep {
  nodeId: string; name: string; taskId: string; dueMs: number | null; notBeforeMs: number | null;
  verdict: string; readyFraction: number | null; fraction: number; done: boolean;
}
export interface PgCourse {
  id: string; name: string; hp: number | null; passport: boolean; requirements: PgRow[]; work: PgRow[];
  minutes7: number; minutes28: number; passedAll: boolean;
  /** S05: what the study app last sent for this course (HXMETRIC), absent for a course it does not manage */
  hx?: { metrics: Record<string, number | string>; updatedAt: number | null };
  nextExam: { id: string; name: string; dueMs: number; readyFraction: number | null; verdict: string; fraction: number; atPace?: PgAtPace | null } | null;
  nextDueMs: number | null;
}
export interface PgDay { dayMs: number; total: number; byCourse: Record<string, number>; bySource: Record<string, number> }
export interface PgEstimate { taskId: string; title: string; label?: string | null; course: string; estHours: number; suggestedHours: number; leftMin: number; planLeftMin: number;
  /** the pace it was measured at (Q34): sent back when the student takes it, so it is not offered again */
  paceF?: number;
  basis: { kind: 'ticked'; estMin: number; actMin: number; parts: number; own: boolean } | { kind?: undefined; units: number; unit: string; minutes: number; perHour: number } }
export interface PgOverrun { taskId: string; title: string; course: string; estHours: number; studiedMin: number }
export interface PgPace { estMin: number; actMin: number; parts: number; factor: number | null }
export interface ProgressReply { nowMs: number; days: PgDay[]; courses: PgCourse[]; estimates: PgEstimate[]; overruns: PgOverrun[]; pace?: PgPace }

export type RowTone = 'done' | 'ok' | 'short' | 'waiting' | 'todo' | 'next';
export interface RowView {
  /** name: the requirement's label ("Assignment 2") where it has one; detail: the course's own name when it says more */
  detail?: string | null;
  id: string; name: string; kind: string; kindWord: string; tone: RowTone; stateWords: string; dueWords: string;
  fraction: number; progressWords: string; taskId: string | null; nodeId: string | null; required: boolean;
  /** Q17: the same requirement told the same way on every screen: the fact (fraction + words), where it stands
      (status: missed, waiting, passed), what the plan will have done by its date (forecast), which attempt, its trail */
  status: { word: string; tone: RowTone } | null;
    forecast: { text: string; tone: RowTone } | null;
  /** How far it will be by its date, as fractions the bar draws (2026-10-02): `plan` with the finished plan, `pace` at the
      pace kept lately. Null when nothing is forecast (done, waiting, no date). */
  reach: { plan: number | null; pace: number | null } | null;
  /** "Attempt 2" when it is not the first; null on the first */
  attemptWords: string | null;
  /** every chance to pass it, past to future (Q19); null for work with no attempts */
  chances: Chances | null;
  /** the course the requirement is in ("MATRIS" of "MATRIS:node"), for the actions on it */
  courseId: string | null;
  revise: { count: number; parts: { id: string; name: string; hours: number }[] } | null;
  /** Q97: its steps planned on their own, in words: "Before the workshop · Tue 13 Oct 23:59 · ready by then" */
  steps: { nodeId: string; name: string; dueWords: string; words: string; tone: RowTone; done: boolean }[];
}
export interface CardView {
  id: string; name: string; hp: number | null; headline: string; tone: RowTone; weekWords: string;
  rows: RowView[]; work: RowView[]; passedAll: boolean;
  /** S05: the study app's numbers in words, only for a course it manages */
  hx?: HarnessWords;
}
export interface WeekBar { dayMs: number; label: string; total: number; segments: { course: string; min: number }[] }
export interface WeekView { bars: WeekBar[]; line: string; weekMin: number; maxMin: number }

const KIND_WORDS: Record<string, string> = {
  exam: 'Exam', home_exam: 'Home exam', assignment: 'Assignment', lab: 'Lab', seminar: 'Seminar', attendance: 'Attendance',
  part: 'Part', reading: 'Reading', exercise: 'Exercises', revision: 'Revision', work: 'Work',
  // Q95: the passport's other kinds (rules.js PASSPORT_KIND_TEMPLATES noun)
  project: 'Project', quiz: 'Quiz', presentation: 'Presentation', peer_review: 'Peer review', workshop: 'Workshop', meeting: 'Meeting', video: 'Video',
};
const STEP_VERDICT: Record<string, { words: string; tone: RowTone }> = {
  ready: { words: 'ready by then', tone: 'ok' }, on_the_way: { words: 'on the way', tone: 'ok' }, short: { words: 'short of time', tone: 'short' },
  overdue: { words: 'overdue', tone: 'short' }, late_ready: { words: 'late', tone: 'short' }, done: { words: 'done', tone: 'done' },
};
function stepView(s: PgStep, nowMs: number): RowView['steps'][number] {
  const v = s.done ? STEP_VERDICT.done : STEP_VERDICT[s.verdict] || { words: '', tone: 'todo' as RowTone };
  const opens = !s.done && s.notBeforeMs && s.notBeforeMs > nowMs ? `opens ${fmtDay(s.notBeforeMs)}` : '';
  const due = s.dueMs ? fmtDay(s.dueMs) + (new Date(s.dueMs).getHours() || new Date(s.dueMs).getMinutes() ? ' ' + new Date(s.dueMs).toTimeString().slice(0, 5) : '') : 'no date';
  return { nodeId: s.nodeId, name: s.name, dueWords: due, words: [opens, v.words].filter(Boolean).join(' · '), tone: v.tone, done: s.done };
}

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const pct = (x: number | null | undefined) => `${Math.round(Math.max(0, Math.min(1, x || 0)) * 100)}%`;

function progressWords(p: PgProgress): string {
  if (p.parts && p.parts.total) return `${p.parts.done} of ${p.parts.total} part${p.parts.total === 1 ? '' : 's'}`;
  if (p.units) return `${p.units.done} of ${p.units.total} ${p.units.unit}`;
  if (p.needMin > 0) return `${fmtHours(p.doneMin)} of ${fmtHours(p.needMin)}`;
  if (p.studiedMin > 0) return `${fmtHours(p.studiedMin)} studied`;
  return '';
}

/** What the plan will have done by the date, in a line. Null when there is nothing to forecast. */
function forecastOf(r: PgRow): { text: string; tone: RowTone } | null {
  const leftMin = Math.max(0, (r.progress.needMin || 0) - (r.progress.doneMin || 0));
  switch (r.verdict) {
    /* what the plan has BOOKED of what is left, in hours (design round 4): a number anyone can check against the calendar,
       not a promise of how ready anyone will be */
    case 'ready': return { tone: 'ok', text: leftMin <= 0 ? 'Nothing left to plan' : r.readyOnMs ? `Booked: all ${fmtHours(leftMin)}, done by ${fmtDay(r.readyOnMs)}` : `Booked: all ${fmtHours(leftMin)} before its date` };
    case 'on_the_way': return { tone: 'ok', text: `Booked so far: ${fmtHours(r.plannedMin || 0)} of ${fmtHours(leftMin)}; its date is further ahead than the plan looks` };
    case 'short': return { tone: 'short', text: `Booked: ${fmtHours(r.plannedMin || 0)} of ${fmtHours(leftMin)} before ${r.dueMs ? fmtDay(r.dueMs) : 'its date'}` };
    case 'overdue': return { tone: 'short', text: 'Past its date: planned as soon as there is room' };
    case 'late_ready': return { tone: 'short', text: r.readyOnMs ? `Past its date: done by ${fmtDay(r.readyOnMs)} at this pace` : 'Past its date' };
    case 'no_date': return { tone: 'todo', text: 'No date yet: it gets the time dated work does not need' };
    default: return null;
  }
}

export type Pace = 'infeasible' | 'crunch' | 'on_track' | 'unknown';

/** Work's three groups from the plan's projection (Q17): a task the finished plan gets ready is on track; behind by a
    little (90% or more of the way) is tight; further behind will not fit. No projection: unknown, so the task's own pace decides. */
export function paceFromProgress(r: PgRow): Pace {
  if (r.stage === 'done' || r.stage === 'waiting_result') return 'on_track';
  switch (r.verdict) {
    case 'ready': case 'on_the_way': case 'done': return 'on_track';
    case 'short': return (r.readyFraction == null ? 0 : r.readyFraction) >= 0.9 ? 'crunch' : 'infeasible';
    default: return 'unknown';
  }
}

export function toRowView(r: PgRow, nowMs: number = Date.now()): RowView {
  const exam = r.kind === 'exam' || r.kind === 'home_exam';
  const chances = buildChances(r.kind, r.name, r.attempts, r.upcoming, nowMs);
  let tone: RowTone = 'todo', stateWords = '';
  let status: RowView['status'] = null;
  let forecast: RowView['forecast'] = null;
  switch (r.stage) {
    case 'done': tone = 'done'; stateWords = exam ? 'Passed' : 'Done'; status = { word: stateWords, tone: 'done' }; break;
    case 'waiting_result': tone = 'waiting'; stateWords = exam ? 'Sat: waiting for the result' : 'Handed in: waiting for the result'; status = { word: stateWords, tone: 'waiting' }; break;
    case 'next_chance': case 'resit': {
      /* Missed or failed, and on to the next chance: the work is all still there to do, and the student wants to know if
         it will be ready (2026-09-29: "it is annoying that I can't even see if it will be ready"). So the status says
         what happened, and the forecast is shown like any other unfinished work. The date of the next chance, and the
         left-over work, are the fact and the chip below. */
      forecast = (r.verdict === 'no_date' ? null : forecastOf(r)) || { tone: 'todo', text: 'Next chance: date not known yet (planned as soon as there is room)' };
      /* a chance skipped on purpose (the student sits another exam then) is not a miss: "Skipped", neutral, with why */
      const was = r.skipped ? 'Skipped' : r.stage === 'resit' ? 'Not passed' : 'Missed';
      const when = r.missedMs ? ' ' + fmtDay(r.missedMs) : '';
      // the row already has the date: the note's own date in brackets (older notes carried one) is dropped
      const note = r.skipped && r.skipNote ? r.skipNote.replace(/\s*\([^)]*\)\s*\.?\s*$/, '').replace(/\.$/, '') : '';
      const why = note ? ` (${note.charAt(0).toLowerCase()}${note.slice(1)})` : '';
      status = { word: `${was}${when}${why}`, tone: r.skipped ? 'next' : 'short' };
      tone = forecast.tone === 'todo' ? 'short' : forecast.tone;
      stateWords = `${status.word} · ${forecast.text}`;
      break;
    }
    case 'failed': tone = 'next'; stateWords = 'Not passed this time: the next chance is what counts'; status = { word: 'Not passed', tone: 'next' }; break;
    case 'completion': tone = 'next'; stateWords = 'Needs a completion (komplettering)'; status = { word: 'Needs a completion', tone: 'next' }; break;
    default:
      forecast = forecastOf(r);
      /* both paces, always side by side: the plan's, and the one kept (a pace kept below the plan's never reads as "ready") */
      if (forecast && r.atPace) {
        const kept = atPaceWords(r.atPace, r.progress.needMin, r.progress.doneMin)!;
        // the plan books, the pace kept does: two different things, each said for what it is
        forecast = { text: `${forecast.text} · ${kept}`, tone: r.atPace.verdict === 'ready' ? forecast.tone : 'short' };
      }
      if (forecast) { tone = forecast.tone; stateWords = forecast.text; }
      else {
        tone = 'todo';
        stateWords = r.taskId ? 'Not planned yet' : (r.kind === 'seminar' || r.kind === 'attendance') ? 'Attend it' : 'Not in your plan yet';
      }
  }
  // the student's decision about this exam, said on it ("You chose this over AI (same time)"), where nothing else is said
  if (!status && r.examNote) status = { word: r.examNote.replace(/\.$/, ''), tone: 'next' };
  // on a later attempt the date is that attempt's, or not known yet: never the date it was missed on
  const later = chances && chances.attemptN > 1 && chances.current;
  const dueWords = later ? (chances!.current!.dateMs ? fmtDay(chances!.current!.dateMs) : 'next chance: date not known yet') : r.dueMs ? fmtDay(r.dueMs) : r.dueAssumed ? 'no date yet' : 'no date';
  /* A re-exam says so, on every screen: "Re-exam", with the attempt when it is a later one. A hand-in or lab on a later chance
     says "Attempt 2" (its own words for a second chance), not "Re-exam". */
  const attemptN = chances && chances.attemptN > 1 ? chances.attemptN : 0;
  // a label that already says "Re-exam 2" needs no "Re-exam" chip beside it; a later attempt still says which
  const labelSaysResit = /^Re-exam\b/.test(r.label || '');
  const attemptWords = exam && r.resit ? (attemptN ? `Re-exam · attempt ${attemptN}` : labelSaysResit ? null : 'Re-exam') : attemptN ? `Attempt ${attemptN}` : null;
  const courseId = /^[^:]+:/.test(r.id) && !/^task:/.test(r.id) ? r.id.split(':')[0] : null;
    const reachOf = (verdict: string, f: number | null | undefined): number | null =>
    verdict === 'ready' ? 1 : (verdict === 'short' || verdict === 'on_the_way') && f != null ? Math.max(0, Math.min(1, f)) : null;
  const planReach = forecast ? reachOf(r.verdict, r.readyFraction) : null;
  const paceReach = forecast && r.atPace ? reachOf(r.atPace.verdict, r.atPace.readyFraction) : null;
  const reach = planReach != null || paceReach != null ? { plan: planReach, pace: paceReach } : null;
  return { id: r.id, name: r.label || r.name, detail: r.label ? (r.detail || null) : null, kind: r.kind, kindWord: KIND_WORDS[r.kind] || r.kind, tone, stateWords, dueWords,
    fraction: r.stage === 'done' || r.stage === 'waiting_result' ? 1 : r.progress.fraction, progressWords: progressWords(r.progress),
    taskId: r.taskId, nodeId: r.nodeId, required: r.required, status, forecast, reach, attemptWords, chances, courseId, revise: r.revise || null,
    steps: (r.steps || []).map((s) => stepView(s, nowMs)) };
}

const TONE_RANK: Record<RowTone, number> = { short: 0, todo: 1, next: 2, ok: 3, waiting: 4, done: 5 };

/* THE STUDY APP'S NUMBERS IN WORDS (S05, DESIGN 3.2). "earned 5 h 10 min of 7 h studied (74%)", never a number alone: a likely
   cause and a next step come with it, a gap in the numbers says so, and below 20 studied minutes there is no number at
   all (it is noise). Honest, plain, no moralising. */
export interface HarnessWords {
  line: string | null; efficiency: string | null; readiness: string | null; small: string | null;
  cause: string | null; next: string | null; more: string | null; note: string | null;
}
const hxNum = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);
const hxText = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/[.\s]+$/, '') : (typeof v === 'number' ? String(v) : null));
export function harnessWords(m: Record<string, number | string> | null | undefined): HarnessWords | null {
  if (!m) return null;
  const studied = hxNum(m.studiedMin), earned = hxNum(m.earnedMin);
  const rNow = hxNum(m.readinessNow);
  if (studied === null && rNow === null) return null;
  const grade = hxText(m.predictedGrade) ?? hxText(m.readinessGrade), target = hxText(m.targetGrade);
  const readiness = rNow === null ? null
    : `readiness ${Math.round(rNow * 100)}%${grade ? `, predicted ${grade}` : ''}${target ? `, target ${target}` : ''}`;
  const out: HarnessWords = { line: null, efficiency: null, readiness, small: null, cause: null, next: null, more: null, note: null };
  if (studied === null || earned === null) return readiness ? out : null;
  if (studied < 20) { out.note = 'Too early to say: under 20 min studied.'; return out; }
  const cpi = hxNum(m.cpi);
  const eff = Math.round((cpi !== null ? cpi : earned / studied) * 100);
  const days = hxNum(m.windowDays);
  out.line = `earned ${fmtDuration(earned)} of ${fmtDuration(studied)} studied (${Math.round((earned / studied) * 100)}%)`;
  out.efficiency = `efficiency ${eff}%`;
  out.small = `${Math.round(studied)} min studied, ${Math.round(earned)} min earned${days ? (days === 1 ? ', today' : `, last ${days} days`) : ''}`;
  const cause = hxText(m.cause), next = hxText(m.next);
  out.cause = `Likely cause: ${cause || (eff >= 120 ? 'the plan gave this more time than you needed' : 'not enough answers yet to say')}.`;
  out.next = `Next: ${next || (eff >= 120 ? 'the plan underestimated you; the next lessons are shorter' : 'the study app picks the next lesson from what you missed')}.`;
  const etc = hxNum(m.etcHours);
  if (etc !== null && etc > 0) out.more = `At this pace it needs ${fmtDuration(etc * 60)} more.`;
  return out;
}

export function toCardView(c: PgCourse, nowMs: number): CardView {
  const rows = c.requirements.map((r) => toRowView(r, nowMs));
  const work = c.work.filter((w) => w.stage !== 'done').map((w) => toRowView(w, nowMs));
  let headline: string, tone: RowTone;
  const open = rows.filter((r) => r.required && r.tone !== 'done');
  if (c.passedAll) { headline = 'Everything required is done.'; tone = 'done'; }
  else if (c.nextExam) {
    const days = Math.max(0, Math.ceil((c.nextExam.dueMs - nowMs) / 86400000));
    /* no forecast is not 0% (2026-10-01: AI said "0% ready at this pace" when the exam had no task behind it at all) */
    const v = c.nextExam.verdict, known = typeof c.nextExam.readyFraction === 'number';
    const ready = v === 'ready' ? 'all booked in time'
      : known ? `${pct(c.nextExam.readyFraction)} of it booked`
      : 'no study is planned for it yet';
    const kept = atPaceWords(c.nextExam.atPace);
    // named as its row is ("Re-exam 2"), not by the feed's long title (2026-10-02)
    const nextReq = c.requirements.find((r) => r.id === c.nextExam!.id || (!!r.taskId && r.taskId === c.nextExam!.id));
    headline = `${(nextReq && nextReq.label) || c.nextExam.name}: ${fmtDay(c.nextExam.dueMs)}, in ${days} day${days === 1 ? '' : 's'} · ${kept ? ready + '; ' + kept.charAt(0).toLowerCase() + kept.slice(1) : ready}`;
    tone = v === 'ready' && !(c.nextExam.atPace && c.nextExam.atPace.verdict !== 'ready') ? 'ok' : known ? 'short' : 'todo';
  } else if (open.length) {
    const next = c.requirements.filter((r) => r.required && r.stage !== 'done' && r.stage !== 'waiting_result' && r.dueMs && r.dueMs >= nowMs)
      .sort((a, b) => (a.dueMs || 0) - (b.dueMs || 0))[0];
    headline = next ? `Next: ${next.label || next.name}, ${fmtDay(next.dueMs!)}` : `${open.length} requirement${open.length === 1 ? '' : 's'} left`;
    tone = open.reduce((t, r) => (TONE_RANK[r.tone] < TONE_RANK[t] ? r.tone : t), 'done' as RowTone);
  } else { headline = work.length ? `${work.length} piece${work.length === 1 ? '' : 's'} of work open` : 'Nothing open.'; tone = work.length ? 'todo' : 'done'; }
  const weekWords = c.minutes7 > 0 ? `${fmtHours(c.minutes7)} studied this week` : 'Nothing studied this week yet';
  const hx = harnessWords(c.hx && c.hx.metrics);
  return { id: c.id, name: c.name, hp: c.hp, headline, tone, weekWords, rows, work, passedAll: c.passedAll, ...(hx ? { hx } : {}) };
}

/** The last seven days, oldest first, each a bar split by course; and one line that never compares downward. */
export function toWeekView(days: PgDay[], nowMs: number): WeekView {
  const d0 = new Date(nowMs); d0.setHours(0, 0, 0, 0);
  const from = addDays(d0.getTime(), -6);
  const last7 = days.filter((d) => d.dayMs >= from);
  const prev7 = days.filter((d) => d.dayMs >= addDays(from, -7) && d.dayMs < from);
  const bars: WeekBar[] = last7.map((d) => ({
    dayMs: d.dayMs, label: new Date(d.dayMs).toLocaleDateString(undefined, { weekday: 'short' }), total: d.total,
    segments: Object.keys(d.byCourse).sort().map((k) => ({ course: k, min: d.byCourse[k] })),
  }));
  const weekMin = Math.round(last7.reduce((s, d) => s + d.total, 0));
  const prevMin = Math.round(prev7.reduce((s, d) => s + d.total, 0));
  const studied = bars.filter((b) => b.total > 0).length;
  let line = weekMin > 0 ? `${fmtHours(weekMin)} studied in the last 7 days, on ${studied} day${studied === 1 ? '' : 's'}.` : 'Nothing logged in the last 7 days yet. One block today starts it.';
  if (weekMin > 0 && prevMin > 0 && weekMin > prevMin + 30) line += ` ${fmtHours(weekMin - prevMin)} more than the week before.`;
  return { bars, line, weekMin, maxMin: Math.max(60, ...bars.map((b) => b.total)) };
}

export function toProgressView(r: ProgressReply | null | undefined): { week: WeekView; cards: CardView[] } | null {
  if (!r || !Array.isArray(r.courses)) return null;
  return { week: toWeekView(r.days || [], r.nowMs), cards: r.courses.map((c) => toCardView(c, r.nowMs)) };
}

/** An estimate the student's own pace disagrees with, in words: what was measured, and the suggestion. */
/* YOUR PACE, SAID ONCE (Q107, 2026-10-10: "Your pace says" printed "The parts you ticked across your courses took 22 h
   against 11 h planned ..." fourteen times, eight of them for the steps of one assignment). The measurement every
   suggestion shares is said once on top; a requirement's steps are one line, its left and planned summed, one tap for
   all of them; work measured on its own keeps its own sentence. */
export interface PaceGroup { key: string; course: string; label: string; items: PgEstimate[]; leftMin: number; planLeftMin: number; words: string; moreHours: number }
export function paceGroups(estimates: PgEstimate[]): { shared: string | null; groups: PaceGroup[] } {
  const sharedE = estimates.find((e) => e.basis.kind === 'ticked' && !e.basis.own);
  const shared = sharedE && sharedE.basis.kind === 'ticked' ? `The parts you ticked across your courses took ${fmtHours(sharedE.basis.actMin)} against ${fmtHours(sharedE.basis.estMin)} planned.` : null;
  const byKey: Record<string, PaceGroup> = {};
  const order: string[] = [];
  estimates.forEach((e) => {
    const own = !(e.basis.kind === 'ticked' && !e.basis.own);
    const req = String(e.label || e.title).split(' · ')[0];
    const key = own ? 'own|' + e.taskId : `${e.course}|${req}`;
    if (!byKey[key]) { byKey[key] = { key, course: e.course, label: own ? (e.label || e.title) : req, items: [], leftMin: 0, planLeftMin: 0, words: '', moreHours: 0 }; order.push(key); }
    const g = byKey[key];
    g.items.push(e); g.leftMin += e.leftMin; g.planLeftMin += e.planLeftMin; g.moreHours += e.suggestedHours - e.estHours;
  });
  const groups = order.map((k) => byKey[k]).map((g) => {
    const one = g.items.length === 1 ? g.items[0] : null;
    const ownSentence = one && !(one.basis.kind === 'ticked' && !one.basis.own);
    const words = ownSentence ? estimateWords(one!)
      : `${g.items.length > 1 ? `${g.items.length} parts: ` : ''}at that pace about ${fmtHours(g.leftMin)} is left, the plan has ${fmtHours(g.planLeftMin)}.`;
    return { ...g, words, moreHours: Math.round(g.moreHours * 10) / 10 };
  });
  return { shared, groups };
}

export function estimateWords(e: PgEstimate): string {
  const b = e.basis;
  if (b.kind === 'ticked') {
    const whose = b.own ? `The parts of this you ticked` : `The parts you ticked across your courses`;
    return `${whose} took ${fmtHours(b.actMin)} against ${fmtHours(b.estMin)} planned: at that pace about ${fmtHours(e.leftMin)} is left, the plan has ${fmtHours(e.planLeftMin)}.`;
  }
  return `${b.units} ${b.unit} in ${fmtHours(b.minutes)} (${b.perHour} an hour): at that pace about ${fmtHours(e.leftMin)} is left, the plan has ${fmtHours(e.planLeftMin)}.`;
}
