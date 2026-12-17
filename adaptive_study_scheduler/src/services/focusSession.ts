/* The Focus timer as a pure state machine (FX2, FX3; D-21).

   Time is measured from the wall clock, never by counting ticks. The Focus tab is in the background whenever the
   student is working in another app with the pop-out on top, and a background tab's timers are throttled (Chrome runs
   them at most once a minute after five hidden minutes), so a timer that decremented a counter every second lost
   minutes exactly when it was relied on. Here a tick only asks "what time is it now", so a late tick is merely late.

   The flow the student asked for:
   - a focus round has a planned length; when it is reached the round is DONE (announced once, logged once) and the
     clock keeps counting as overtime, because someone in flow should not be thrown out of it;
   - a break can start at any moment ("Break now"); the focus so far is logged, and the break counts UP with no forced
     length -- an optional nudge (breakNudgeMin) is a reminder, never an end;
   - "Back to focus" starts a fresh round.
   Nothing here touches the DOM, so the probe drives it with made-up times. */

export type FocusPhase = 'focus' | 'break';

/** Focused minutes for the server's study ledger (log_focus_session): on a block when the session is one, else on the
    picked work, else just the course. `band`: the kind of time they ran in (Q128, the report's days by kind). */
export interface FocusLog { taskId?: string | null; blockId?: string | null; course?: string | null; minutes: number; band?: 'hard' | 'steady' | 'light' | null }

export interface FocusState {
  phase: FocusPhase;
  running: boolean;
  /** Planned length of the focus round, in minutes. */
  lengthMin: number;
  /** Time accrued in this phase before the current running stretch. */
  accMs: number;
  /** When the current running stretch began (null while paused). */
  sinceMs: number | null;
  /** Focus rounds finished (reached their length, or ended early by a break after at least a minute). */
  rounds: number;
  /** The round reached its length and was announced; the clock now shows overtime. */
  roundDone: boolean;
  /** Focus time of this round already logged to the work (at the round's end), so a later log adds only the rest. */
  loggedMs: number;
  /** A gentle reminder after this many minutes of break; null = none. */
  breakNudgeMin: number | null;
  nudged: boolean;
}

export type FocusEvent = 'round_done' | 'break_nudge';

const MIN = 60000;

/* PAST 50 MINUTES (2026-10-18). Q128 made the round a 50-90 "window": at 50 nothing chimed and the clock quietly
   started counting to 90, so going on was the default and the student was never asked. In the study it cited, students
   who timed their own breaks drifted into long sessions and ended more tired; the 90 had no source. Now a round ends
   at its length like any other (a chime, Break now / Keep going +10 / +25), going on is the student's tap each time,
   and from 50 minutes of unbroken focus the screen says plainly that the extra time gives less. Nothing is capped. */
export const LONG_ROUND_MIN = 50;

export function initialFocus(lengthMin: number, breakNudgeMin: number | null = 5): FocusState {
  return { phase: 'focus', running: false, lengthMin: clampLen(lengthMin), accMs: 0, sinceMs: null, rounds: 0, roundDone: false, loggedMs: 0, breakNudgeMin, nudged: false };
}

export function clampLen(m: number): number {
  return Math.max(1, Math.min(240, Math.round(Number(m) || 25)));
}

/** Time spent in the current phase (focus or break), pauses excluded. */
export function elapsedMs(s: FocusState, nowMs: number): number {
  return s.accMs + (s.running && s.sinceMs != null ? Math.max(0, nowMs - s.sinceMs) : 0);
}

/** Focus: time left in the round (negative = overtime). Break: 0. */
export function leftMs(s: FocusState, nowMs: number): number {
  return s.phase === 'focus' ? s.lengthMin * MIN - elapsedMs(s, nowMs) : 0;
}

export function start(s: FocusState, nowMs: number): FocusState {
  return s.running ? s : { ...s, running: true, sinceMs: nowMs };
}

export function pause(s: FocusState, nowMs: number): FocusState {
  return s.running ? { ...s, running: false, accMs: elapsedMs(s, nowMs), sinceMs: null } : s;
}

/** Advance to `nowMs`; returns what happened since the last tick and the focus minutes to log now (at a round's end:
    the round's minutes not logged before). Each event fires once per round or break. */
export function tick(s: FocusState, nowMs: number): { state: FocusState; events: FocusEvent[]; logMin: number } {
  const events: FocusEvent[] = [];
  let next = s, logMin = 0;
  const el = elapsedMs(s, nowMs);
  if (s.phase === 'focus' && !s.roundDone && el >= s.lengthMin * MIN) {
    logMin = Math.max(0, Math.floor((s.lengthMin * MIN - s.loggedMs) / MIN));
    next = { ...next, roundDone: true, rounds: next.rounds + 1, loggedMs: s.loggedMs + logMin * MIN };
    events.push('round_done');
  }
  if (s.phase === 'break' && !s.nudged && s.breakNudgeMin != null && el >= s.breakNudgeMin * MIN) {
    next = { ...next, nudged: true };
    events.push('break_nudge');
  }
  return { state: next, events, logMin };
}

/** Whole minutes of this round's focus not yet logged to the work. */
export function unloggedFocusMin(s: FocusState, nowMs: number): number {
  if (s.phase !== 'focus') return 0;
  return Math.floor(Math.max(0, elapsedMs(s, nowMs) - s.loggedMs) / MIN);
}

/** "Break now": allowed at any moment. Returns the focus minutes to log (the part of the round not logged yet). */
export function breakNow(s: FocusState, nowMs: number): { state: FocusState; logMin: number } {
  if (s.phase === 'break') return { state: s, logMin: 0 };
  const logMin = unloggedFocusMin(s, nowMs);
  const countsAsRound = !s.roundDone && elapsedMs(s, nowMs) >= MIN;
  return {
    state: { ...s, phase: 'break', running: true, accMs: 0, sinceMs: nowMs, roundDone: false, loggedMs: 0, nudged: false, rounds: s.rounds + (countsAsRound ? 1 : 0) },
    logMin,
  };
}

/** "Back to focus": a fresh round of `lengthMin` (default: the same length as before), running. */
export function backToFocus(s: FocusState, nowMs: number, lengthMin?: number): FocusState {
  return { ...s, phase: 'focus', running: true, accMs: 0, sinceMs: nowMs, roundDone: false, loggedMs: 0, nudged: false, lengthMin: clampLen(lengthMin ?? s.lengthMin) };
}

/** Change the round's length. Lengthening past the time already spent re-opens a finished round ("keep going"); the
    minutes already logged stay logged, so its end logs only the extra. */
export function setLength(s: FocusState, lengthMin: number, nowMs: number): FocusState {
  const len = clampLen(lengthMin);
  const reopened = s.phase === 'focus' && s.roundDone && len * MIN > elapsedMs(s, nowMs);
  return { ...s, lengthMin: len, roundDone: reopened ? false : s.roundDone, rounds: reopened ? Math.max(0, s.rounds - 1) : s.rounds };
}

/** Start the round over, paused, at its length. Nothing is logged. */
export function reset(s: FocusState): FocusState {
  return { ...s, running: false, accMs: 0, sinceMs: null, roundDone: false, loggedMs: 0, nudged: false };
}

/** "12:05", "+03:10" for overtime, "04:32" counting up in a break. */
export function clockText(s: FocusState, nowMs: number): string {
  /* A break with a planned length counts DOWN to it and then shows its overtime, like a focus round (2026-09-28: "we
     need to keep on time, otherwise you take a 1 hour break"). A break with none counts up. */
  const counted = s.phase === 'focus' || (s.phase === 'break' && s.breakNudgeMin != null);
  const ms = s.phase === 'focus' ? leftMs(s, nowMs) : counted ? (s.breakNudgeMin as number) * MIN - elapsedMs(s, nowMs) : elapsedMs(s, nowMs);
  const over = counted && ms < 0;
  const secs = Math.floor(Math.abs(ms) / 1000) + (counted && !over && ms % 1000 !== 0 ? 1 : 0);
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), sec = secs % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return (over ? '+' : '') + (h ? h + ':' + pad(m) : pad(m)) + ':' + pad(sec);
}

/** This round has run LONG_ROUND_MIN or more of unbroken focus (a break starts the count again). */
export function pastLong(s: FocusState, nowMs: number): boolean {
  return s.phase === 'focus' && elapsedMs(s, nowMs) >= LONG_ROUND_MIN * MIN;
}

/** Short phase line: "Focus", "Round done · 2 done", "Past 50 min: it gives less from here", "Break", "Break is over".
    Without `nowMs` (a caller with no clock) the past-50 line is not known. */
export function phaseText(s: FocusState, nowMs?: number): string {
  if (s.phase === 'break') return s.nudged ? 'Break is over' : 'Break';
  const long = nowMs != null && pastLong(s, nowMs);
  if (s.roundDone) return 'Round done' + (long ? ` · past ${LONG_ROUND_MIN} min, it gives less` : s.rounds ? ` · ${s.rounds} done` : '');
  if (long) return `Past ${LONG_ROUND_MIN} min: it gives less from here`;
  return 'Focus' + (s.rounds ? ` · ${s.rounds} done` : '');
}

/* ── ROUNDS INSIDE THE PLANNED BLOCK (student-first SF4, 2026-09-27) ─────────────────────────────────────────────
   Focus used to run one round the length of the block: a 90-minute exam block was a single 90-minute sit with no
   break in it, which is not how anyone keeps focus. Now the block is the envelope and the student's rhythm fills it:
   25/5 by default (a longer break after four rounds), 50/10, or the whole block as one round. The rounds end exactly at
   the block's end, and a tail too short for a real round is folded into the round before it. Breaks are still never
   forced: a planned break length is the gentle reminder, and "Keep going" still turns a round into overtime. */

export type FocusStyle = 'flex' | 'pomodoro' | 'whole';

/** `longAfter`: a round of at least this many minutes (kept going past its length) earns the long break, whatever
    its number. */
export interface FocusRhythm { label: string; focus: number; brk: number; longBrk: number; longEvery: number; longAfter?: number }

/* The labels say what the student gets ("Break every 25 min"), not the jargon ("rhythm", "25 / 5"): asked on
   2026-09-28, "I don't get what rhythm is". */
/* 50 min (the default since Q128; the key stays 'flex' because devices hold it): a round ends at 50 with a chime, and
   going on is the student's tap (+10, +25). Its break is 15 minutes, 20 after a round kept going to 75 or more: breaks
   of 10 minutes or less helped energy but not performance (docs/overhaul/FOCUS_DAY.md). The old "50 min, 10-min
   breaks" rhythm ('long') was the same round twice in the picker once the 90 went; a note holding it reads as this. */
export const FOCUS_STYLES: Record<FocusStyle, FocusRhythm> = {
  flex: { label: '50 min', focus: 50, brk: 15, longBrk: 20, longEvery: 99, longAfter: 75 },
  pomodoro: { label: '25 min', focus: 25, brk: 5, longBrk: 15, longEvery: 4 },
  whole: { label: 'No breaks', focus: 0, brk: 10, longBrk: 10, longEvery: 99 },
};

export interface RoundStep { kind: 'focus' | 'break'; min: number }

/** The shortest round worth having: a tail below this joins the round before it. */
export const MIN_ROUND_MIN = 10;

export function styleOf(v: string | null | undefined): FocusStyle {
  return v === 'whole' || v === 'pomodoro' ? v : 'flex';
}

/** The rounds and breaks that fill a block of `blockMin` (null: free focus, four rounds of the rhythm). */
export function planRounds(blockMin: number | null, style: FocusStyle, brk?: BreakPrefs): RoundStep[] {
  const r = FOCUS_STYLES[style];
  const brkAfter = (n: number) => breakMinutes(style, n, brk);
  if (!blockMin || !(blockMin > 0)) {
    const f = style === 'whole' ? 50 : r.focus;
    const out: RoundStep[] = [];
    for (let n = 1; n <= 4; n++) { out.push({ kind: 'focus', min: f }); if (n < 4) out.push({ kind: 'break', min: brkAfter(n) }); }
    return out;
  }
  const total = Math.max(1, Math.round(blockMin));
  // a 50-minute round is not cut to a block: the run is the student's (Q79); it first ends at 50 (or the block, if shorter)
  if (style === 'flex') return [{ kind: 'focus', min: Math.min(total, r.focus) }];
  if (style === 'whole' || total <= r.focus) return [{ kind: 'focus', min: total }];
  const out: RoundStep[] = [];
  let rem = total;
  for (let n = 1; rem > 0 && n < 50; n++) {
    let f = r.focus;
    if (rem - f < brkAfter(n) + MIN_ROUND_MIN) f = rem;   // no room for a break and a real round after it: take it all
    out.push({ kind: 'focus', min: f });
    rem -= f;
    if (rem <= 0) break;
    const b = brkAfter(n);
    out.push({ kind: 'break', min: b });
    rem -= b;
  }
  return out;
}

/** The focus rounds of a plan, in order (their lengths). */
export function focusRounds(plan: RoundStep[]): number[] {
  return plan.filter((s) => s.kind === 'focus').map((s) => s.min);
}

/** The break planned after focus round `i` (0-based), or the rhythm's break past the plan. */
export function breakAfterRound(plan: RoundStep[], i: number, style: FocusStyle, prefs?: BreakPrefs): number {
  let seen = -1;
  for (let k = 0; k < plan.length; k++) {
    if (plan[k].kind === 'focus') seen++;
    if (seen === i && plan[k + 1] && plan[k + 1].kind === 'break') return plan[k + 1].min;
    if (seen === i) break;
  }
  return breakMinutes(style, i + 1, prefs);
}

/* ── BREAKS THAT KEEP TIME (2026-09-28) ─────────────────────────────────────────────────────────────────────────
   The student: "5 min on a 50 min block is too short, also we need long breaks, make it default 10 min, and 5 for 25,
   all configurable, and it auto adjusts based on your energy". A break has a planned length: after a round of the
   rhythm's length its short break, after every longEvery-th round its long break ("Auto"), or the length the student
   picked. On a low-energy day (Light pace, or "Tired" at a check-in today) breaks are half as long again. The break
   counts down to its length and then shows its overtime; a chime says it is over. It is never forced. */
export interface BreakPrefs { choice: 'auto' | number; energy: number; tired: boolean }

export const BREAK_CHOICES: ('auto' | number)[] = ['auto', 5, 10, 15, 20];

/** The energy scale's low end (Light pace is 2) and a "Tired" check-in make breaks longer by this factor. */
export const LOW_ENERGY_FACTOR = 1.5;

/* "Auto" after a 50-minute round is 15 minutes, 20 after a round kept going to `longAfter` (75) or more: its length is
   known when the break starts (focusedMin). */
export function breakMinutes(style: FocusStyle, nth: number, prefs?: BreakPrefs, focusedMin?: number): number {
  const r = FOCUS_STYLES[style];
  const long = (nth > 0 && nth % r.longEvery === 0) || (!!r.longAfter && typeof focusedMin === 'number' && focusedMin >= r.longAfter);
  const base = !prefs || prefs.choice === 'auto' ? (long ? r.longBrk : r.brk) : long ? Math.max(prefs.choice, Math.round(prefs.choice * 2)) : prefs.choice;
  const low = !!prefs && (prefs.tired || (prefs.energy > 0 && prefs.energy <= 2));
  return Math.max(1, Math.round(base * (low ? LOW_ENERGY_FACTOR : 1)));
}

/** "25 + 5 + 25 + 5 + 30 min" */
export function planText(plan: RoundStep[]): string {
  return plan.map((s) => (s.kind === 'break' ? `${s.min} break` : `${s.min}`)).join(' + ') + ' min';
}

/* ── A SESSION THAT SURVIVES A RELOAD ────────────────────────────────────────────────────────────────────────────
   The timer lived only in React state: a reload, a crash of the Google frame or closing the tab mid-round lost the
   round and its unlogged minutes. The live session is kept on this device. The clock is wall-clock time, so a session
   restored minutes later is simply further along; one left running for hours (the tab closed and forgotten) is
   restored paused at the moment it was last seen, so it never credits an afternoon nobody studied. */

export interface LiveFocus {
  v: 1;
  /** the work picked (a chooser key) or null */
  key: string | null;
  blockId: string | null;
  title: string;
  /** What the study app needs to open this same work (services/studyNow.ts). */
  course?: string | null;
  taskId?: string | null;
  state: FocusState;
  /** which focus round of the plan is running (0-based) */
  round: number;
  style: FocusStyle;
  sittingMs: number;
  savedAt: number;
  /** Q4: the checklist parts this block suggested, and the parts already ticked when it began (focusFlow.tickReport). */
  suggested?: string[];
  doneAtStart?: string[];
  /** Q80: the minutes logged in this sitting on each piece of work, in order (a switch mid-run keeps both). */
  segs?: { title: string; min: number }[];
}

/** After this long without a save, a running session is taken to have stopped when it was last seen. */
export const LIVE_STALE_MS = 2 * 3600000;
/** Older than this, a saved session is not offered back at all. */
export const LIVE_MAX_AGE_MS = 16 * 3600000;

export function restoreLive(raw: string | null | undefined, nowMs: number): LiveFocus | null {
  if (!raw) return null;
  let v: LiveFocus;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || v.v !== 1 || !v.state || typeof v.savedAt !== 'number') return null;
  if (nowMs - v.savedAt > LIVE_MAX_AGE_MS) return null;
  let state = v.state;
  if (state.running && nowMs - v.savedAt > LIVE_STALE_MS) state = pause(state, v.savedAt);
  return { ...v, state, style: styleOf(v.style) };
}

/** Minutes this saved session has focused (for "Focus is still running: 12 min in"). */
export function liveFocusedMin(l: LiveFocus, nowMs: number): number {
  return Math.floor((l.sittingMs + (l.state.phase === 'focus' && l.state.running && l.state.sinceMs != null ? Math.max(0, Math.min(nowMs, l.savedAt + LIVE_STALE_MS) - Math.max(l.state.sinceMs, l.savedAt)) : 0)) / 60000);
}

/** Log what this round holds and stop the clock there ("End session"): the minutes returned are the part of the
    round not logged before, and the state remembers they are logged. */
export function settle(s: FocusState, nowMs: number): { state: FocusState; logMin: number } {
  const logMin = unloggedFocusMin(s, nowMs);
  const p = pause(s, nowMs);
  return { state: s.phase === 'focus' ? { ...p, loggedMs: p.loggedMs + logMin * MIN } : p, logMin };
}

/** Log what this round holds so far and keep the clock running (leaving Focus with the session still going). */
export function markLogged(s: FocusState, nowMs: number): { state: FocusState; logMin: number } {
  const logMin = unloggedFocusMin(s, nowMs);
  return { state: s.phase === 'focus' ? { ...s, loggedMs: s.loggedMs + logMin * MIN } : s, logMin };
}
