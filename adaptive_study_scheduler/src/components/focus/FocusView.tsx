import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Bell, Check, ChevronDown, ChevronRight, Coffee, ExternalLink, Flag, Maximize2, Minimize2, PartyPopper, PictureInPicture2, Pause, Play, Plus, RotateCcw, Search, StickyNote, Timer, ArrowLeftRight, X } from 'lucide-react';
import { FocusParts } from './FocusParts';
import { Menu } from '../kit/Menu';
import type { CalendarItem, Course, FocusDayShape, StudyBlock, TaskItem } from '../../types';
import { bandAt, bandNow, shapeOf, resetSteps } from '../../services/focusDay';
import { addDays, courseOf, cleanTitle, blockLabel, fmtClock, blockTitle as todayBlockTitle } from '../../services/todayModel';
import { blockKind } from '../../services/kinds';
import { readDeviceNote, writeDeviceNote } from '../../services/deviceNotes';
import * as FS from '../../services/focusSession';
import * as FF from '../../services/focusFlow';
import { askNotify, chime, notify, notifyState, startTicker, unlockAudio, vibrate, type NotifyState } from '../../services/focusAlerts';
import { VideoPopout, openDocumentPip, popoutMode, type PopoutView, popoutHold } from '../../services/focusPopout';
import { workOptions, matchWork, type WorkOption, type PassportEntry } from '../../services/focusWork';
import { WorkTree, AiUpdatePanel, QuickTicks } from '../passport/WorkTree';
import { namesOf, type PNode, type PView } from '../../services/passportView';
import { callServer, readCached } from '../../services/backendBridge';
import { Button, IconButton, Segmented } from '../kit/Button';
import { Field, Input, Select, Textarea } from '../kit/Field';
import { CourseChip, KindTag, courseName, entryName } from '../kit/Tags';
import { HarnessLink } from '../HarnessLink';
import { CatchUp, useCatchUp } from './CatchUp';
import { Meter } from '../kit/Meter';
import { Sheet } from '../kit/Sheet';
import { pushLayer } from '../kit/layers';
import { fmtDuration } from '../../services/duration';
import { redZone, redZoneWords, type RZBusy, type RZTask } from '../../services/redZone';

/* WHAT YOU WORK ON (redesigned after use): one chooser, "What are you working on?", instead of two unrelated
   dropdowns; it lists today's blocks, open planner work by deadline and the open items of the course passports
   (services/focusWork.ts), searchable. The picked work is a card above the clock. A passport item brings its parts
   as a checklist, logs the focused minutes to itself (passport_log_focus), and can ask the study chat which parts the
   session finished, previewed before it is applied.

   Focus, the deep work room (FX1-FX5, D-21). The timer is a wall-clock state machine (services/focusSession.ts) kept by
   a background-safe ticker, because the student works in another app with the pop-out on top and the Focus tab is then
   hidden and throttled. A round's end is announced (chime, the pop-out lights up, a vibration, a system notification
   where allowed) and then runs on as overtime; a break can start at any moment, counts up and never ends by itself.
   Progress can be logged from a chat assistant (a prompt to copy, the answer pasted back), with a projected finish.
   Finished focus is logged on the server (log_focus_session) through App. */

interface FocusViewProps {
  blockId?: string | null;
  /** Open on this piece of work (a chooser key, "task:<id>" or "pp:<course>:<item>"), e.g. from Work. */
  pickKey?: string;
  /** Open on the picker ("Work on something else" on Today), not on the current block */
  startChoosing?: boolean;
  studyBlocks: StudyBlock[];
  courses: Course[];
  tasks: TaskItem[];
  onBlockDone: (id: string, done: boolean) => void;
  onReflect: (id: string, how: 'flow' | 'stuck' | 'clear') => void;
  onExit: () => void;
  /** Focused minutes, credited on the server once (log_focus_session, the study ledger): on the block when there is one. */
  onLogFocus: (log: FS.FocusLog) => void;
  onTaskDone: (id: string, done: boolean) => void;
  onAdjustHours: (id: string, delta: number) => void;
  onStartNow: (spec: { title: string; courseCode: string | null; minutes: number }) => void;
  onUpdateQuantity: (taskId: string, params: Record<string, unknown>, okMsg: string) => Promise<boolean>;
  /** Opened from Today's "Focus is still running" row: pick the saved session up where it was (SF4). */
  resume?: boolean;
  /** ...and go straight to the end-of-session check-in. */
  checkin?: boolean;
  /** "Tired" in the check-in: take the rest of today off (Today's pause, with its Undo). */
  onRestOfDay?: () => Promise<boolean>;
  /** The work this session is for, opened in Work (the session keeps running). */
  onOpenWork?: (taskId: string) => void;
  /** Pull a later block to now (do_now), so "Start now" on what comes next can begin it at once. */
  onDoNow?: (id: string) => Promise<void> | void;
  /** Book a study block for this work from now, for this long, over what the plan had there (work_now): the booked block's id, or null when refused. */
  onWorkNow?: (spec: { taskId: string | null; title: string; courseCode: string | null; minutes: number }) => Promise<string | null>;
  /** Today's energy, 1-5 (the pace: Light is 2): a low one makes breaks longer. */
  energy?: number;
  /** The calendar, so the end of a block can say what comes next (a lecture as well as the next block). */
  calendarItems?: CalendarItem[];
  /** The night (the student's sleep window): no free time for the red zone. */
  sleep?: { start: string; end: string };
  /** A session finished (Q80): the plan is asked again from now, around what was really done. */
  onFinished?: () => void;
  /** What was focused today when Focus opened (the study log), and the pace's limit for the day: the finish card's "Today" bar. */
  studiedTodayMin?: number | null;
  dayLimitMin?: number | null;
  /** Q128: the days' shapes for focus (the cockpit's focusDays): what kind of time it is now, and the reset coming up. */
  focusDays?: FocusDayShape[];
  /** Q128: "Your focus" (the report), from the finish card. */
  onOpenReport?: () => void;
}

const PRESETS = [15, 25, 50, 90];
/** How long the pop-out lights up when a round ends (then overtime counts on quietly). */
const POP_ALERT_MS = 4000;
const BREAKS: { value: string; label: string }[] = FS.BREAK_CHOICES.map((c) => ({ value: String(c), label: c === 'auto' ? 'Auto' : `${c} min` }));
const todayKey = () => new Date().toDateString();
const STYLES: { value: FS.FocusStyle; label: string }[] = (Object.keys(FS.FOCUS_STYLES) as FS.FocusStyle[]).map((k) => ({ value: k, label: FS.FOCUS_STYLES[k].label }));

/** A planner block's name without the engine's wording: "Deep Work · AI: Mandatory assignments 3: Before the workshop"
    reads "AI · Mandatory assignments 3: Before the workshop" (design round 2). */
const plainName = (o: { title: string; courseCode: string | null }): string => {
  const code = o.courseCode ? String(o.courseCode) : '';
  let t = String(o.title || '').replace(/^[^·:]{2,24}·\s*/, '');
  if (code) t = t.replace(new RegExp('^' + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*', 'i'), '');
  return code && t !== o.title ? `${code} · ${t}` : t;
};

/** A finished session (Q80): the minutes it logged on each piece of work, and what the plan suggests next. */
interface SessionDone { minutes: number; segs: { title: string; min: number }[]; workTitle: string | null; next: WorkOption | null; nextWhy: string | null }

// whole minutes first: "7 h 60 min" was a countdown of 7 h 59.6 min (2026-10-02)
/* the app's one way to say a duration (duration.ts, Q63) */
const fmtDur = (min0: number) => fmtDuration(min0);

/** The compact timer: drawn in the Document PiP window (and nowhere else). */
const MiniTimer: React.FC<{ view: PopoutView; onToggle: () => void; onBreak: () => void; onPlus: () => void }> = ({ view, onToggle, onBreak, onPlus }) => (
  <div className={`flex h-screen flex-col justify-between gap-2 p-3 ${view.alert ? 'bg-attention text-ground' : view.phase === 'break' ? 'bg-ok text-ground' : 'bg-ink text-ground'}`}>
    <div className="flex items-center justify-between text-caption font-medium opacity-80"><span>{view.line}{view.running ? '' : ' · paused'}</span></div>
    <div className="text-center font-semibold tabular" style={{ fontSize: 'min(22vw, 64px)', lineHeight: 1 }}>{view.clock}</div>
    <div className="truncate text-center text-caption opacity-80">{view.title}</div>
    <div className="h-1 w-full rounded-full bg-ground/20"><div className="h-1 rounded-full bg-ground" style={{ width: `${Math.round(view.progress * 100)}%` }} /></div>
    <div className="flex justify-center gap-2">
      <button type="button" onClick={onToggle} className="h-7 cursor-pointer rounded-control bg-ground/15 px-3 text-caption font-medium hover:bg-ground/25">{view.running ? 'Pause' : 'Resume'}</button>
      <button type="button" onClick={onBreak} className="h-7 cursor-pointer rounded-control bg-ground/15 px-3 text-caption font-medium hover:bg-ground/25">{view.phase === 'break' ? 'Back to focus' : 'Break now'}</button>
      {view.phase === 'focus' && <button type="button" onClick={onPlus} className="h-7 cursor-pointer rounded-control bg-ground/15 px-3 text-caption font-medium hover:bg-ground/25">+5</button>}
    </div>
  </div>
);

export const FocusView: React.FC<FocusViewProps> = (p) => {
  const todays = useMemo(() => {
    const d0 = new Date(new Date().toDateString()).getTime();
    return p.studyBlocks.filter((b) => { const s = new Date(b.startTime).getTime(); return s >= d0 && s < addDays(d0, 1); })
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  }, [p.studyBlocks]);
  /* A session saved on this device (SF4): picked up when Today's "Resume" opened Focus, or when Focus opens on the same
     block or work it was running on. */
  const [saved] = useState<FS.LiveFocus | null>(() => {
    const l = FS.restoreLive(readDeviceNote('focus_live'), Date.now());
    if (!l) return null;
    if (p.resume) return l;
    if (p.blockId && l.blockId === p.blockId) return l;
    if (p.pickKey && l.key === p.pickKey) return l;
    return null;
  });
  // opened on a picked piece of work, the block happening now is not the work
  const [id, setId] = useState<string | null>(() => p.blockId || (saved && saved.blockId) || (p.pickKey || p.startChoosing || (saved && saved.key) ? null : todays.find((b) => !b.isCompleted && new Date(b.endTime).getTime() > Date.now())?.id) || null);
  const block = p.studyBlocks.find((b) => b.id === id) || null;


  // ── what you work on: the one chooser ──
  const [passports, setPassports] = useState<PassportEntry[]>([]);
  // opening Focus: the last copy at once, then fresh; after a change made here: the server (a stale copy never overrules it)
  const applyPassports = useCallback((r: any) => {
    if (r && r.status === 'success') setPassports((r.passports || []).map((x: any) => ({ courseId: x.courseId, passport: x.passport, view: x.view })));
  }, []);
  const loadPassports = useCallback(() => callServer('get_passports', {}).then(applyPassports).catch(() => { /* without passports the chooser still has the plan */ }), [applyPassports]);
  useEffect(() => { readCached('get_passports', {}, applyPassports).then(applyPassports).catch(() => {}); }, [applyPassports]);
  const options = useMemo(() => workOptions({ blocks: p.studyBlocks, tasks: p.tasks, passports, courses: p.courses, nowMs: Date.now() }),
    [p.studyBlocks, p.tasks, passports, p.courses]);
  const [target, setTarget] = useState<WorkOption | null>(null);
  const targetRef = useRef<WorkOption | null>(null);
  targetRef.current = target;
  const [choosing, setChoosing] = useState(() => !!p.startChoosing || (!id && !p.pickKey && !(saved && saved.key)));
  // opened on a piece of work (from Work): it is the work as soon as the list has it
  const picked = useRef(false);
  useEffect(() => {
    const want = p.pickKey || (saved && !saved.blockId ? saved.key : null);
    if (picked.current || !want) return;
    const o = options.find((x) => x.key === want);
    if (o) { picked.current = true; if (p.pickKey) pickToBook(o); else choose(o); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, p.pickKey]);
  // a block opened from Today/Week is the work, as soon as the list knows it
  useEffect(() => {
    if (!target && id) { const o = options.find((x) => x.blockId === id); if (o) setTarget(o); }
  }, [options, id, target]);
  // the picked work, as the latest list sees it (a ticked part moves its "1 of 2 parts" line)
  const live = target ? options.find((x) => x.key === target.key) || target : null;
  const ppRef = useRef<{ courseId: string; nodeId: string } | null>(null);
  ppRef.current = live && live.passport ? live.passport : null;
  const blockMin = block ? Math.max(1, Math.round((new Date(block.endTime).getTime() - new Date(block.startTime).getTime()) / 60000)) : 50;
  const course = block ? courseOf(p.courses, block.courseId) : undefined;
  const kind = block ? blockKind(block) : 'study';

  // ── linked work: the block's own task, else this course's first open item ──
  const idKey = (s: string) => s.replace(/[-_]/g, '').toLowerCase();
  const [taskId, setTaskId] = useState<string | null>(null);
  useEffect(() => {
    if (targetRef.current && targetRef.current.kind !== 'block') return;   // a task or passport item was picked
    const own = block?.taskId ? p.tasks.find((t) => idKey(t.id) === idKey(block.taskId!)) : undefined;
    setTaskId(own?.id || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block?.id]);
  /* PICK IT AND GO (Q80, 2026-10-06, the student: "if I want to switch an assignment, I will switch myself and go and work
     on that. And then the planner tracks that still"). Picking work asked "For how long?" and booked a block for it
     (work_now, 2026-10-01); the bookings were the part that "keeps rescheduling" (F-63), and a length is a guess the
     student does not make: they stop when it feels done. Now a pick is just the work the clock counts on, and the clock
     keeps running (or starts); the time is logged on the work it was spent on, and Finish asks the plan again from now. */
  // a block change resets the round (the effect on block?.id), which starts it again only when asked (autoStart)
  const blockChanges = (o: WorkOption | null) => ((o && o.kind === 'block' ? o.blockId || null : null) !== blockRef.current);
  const pickToBook = (o: WorkOption | null) => {
    const s = fsRef.current;
    const idle = !!o && s.phase === 'focus' && !s.running;
    if (idle && blockChanges(o)) autoStart.current = 'focus';
    choose(o);
    if (idle && !blockChanges(o)) actRef.current.toggle();
  };
  const choose = (o: WorkOption | null) => {
    // the minutes so far belong to the work they were spent on, said before the work changes
    const r = FS.markLogged(fsRef.current, Date.now());
    if (r.logMin > 0) { log(r.logMin); fsRef.current = r.state; setFs(r.state); }
    // a run going on stays going on the new work
    if (fsRef.current.running && fsRef.current.phase === 'focus' && blockChanges(o)) autoStart.current = 'focus';
    setTarget(o);
    targetRef.current = o;
    setChoosing(false);
    if (!o) { setId(null); setTaskId(null); return; }
    if (o.kind === 'block') { setId(o.blockId || null); return; }
    setId(null);
    setTaskId(o.taskId || null);
  };
  const task = p.tasks.find((t) => t.id === taskId) || null;

  // ── the timer: rounds inside the planned block (SF4) ──
  /* Breaks keep time (2026-09-28): a planned length ("Auto" by the round and energy, or the student's pick), counted
     down, then overtime with a chime. Energy is today's pace (Light is low) and a "Tired" check-in today. */
  const [breakPick, setBreakPick] = useState(() => readDeviceNote('focus_break_len') || 'auto');
  const tiredToday = readDeviceNote('focus_tired_day') === todayKey();
  const brkPrefs: FS.BreakPrefs = { choice: breakPick === 'auto' ? 'auto' : (Number(breakPick) || 10), energy: typeof p.energy === 'number' ? p.energy : 3, tired: tiredToday };
  /* THE RHYTHM (2026-10-18). 'focus_round' is written only when the student picks one. Q128's 'focus_rhythm' was
     written on every open, so only a rhythm other than its default ('flex') was somebody's pick; under it, the note from
     before Q128 ('focus_style', 25 min unless changed) is what the device had, and Q128 should not have dropped it. */
  const [style, setStyle] = useState<FS.FocusStyle>(() => {
    if (saved) return saved.style;
    const picked = readDeviceNote('focus_round');
    if (picked) return FS.styleOf(picked);
    const q128 = readDeviceNote('focus_rhythm');
    if (q128 && q128 !== 'flex') return FS.styleOf(q128);
    const old = readDeviceNote('focus_style');
    return old ? FS.styleOf(old) : 'flex';
  });
  const pickStyle = (v: FS.FocusStyle) => { setStyle(v); writeDeviceNote('focus_round', v); };
  /* A RUN HAS NO END BUT THE STUDENT'S (Q79, 2026-10-06): the rounds are the rhythm's (focus, a break, again) for as long
     as they keep going; a block's length used to cut the rounds to fit it and then say "That was the last round of this
     block. Next: ...", which is "time to switch" by another name. */
  const plan = useMemo(() => FS.planRounds(null, style, brkPrefs), [style, breakPick, p.energy, tiredToday]); // eslint-disable-line react-hooks/exhaustive-deps
  const rounds = FS.focusRounds(plan);
  const [round, setRound] = useState(() => (saved ? saved.round : 0));
  const roundRef = useRef(round);
  roundRef.current = round;
  const planRef = useRef({ plan, rounds, style, brkPrefs });
  planRef.current = { plan, rounds, style, brkPrefs };
  /** A round's planned length; past the plan (the block's time is used up), the rhythm's own length. */
  const roundLen = (i: number) => planRef.current.rounds[i] || FS.FOCUS_STYLES[planRef.current.style].focus || 50;
  /** The planned length of the break after round i (the clock counts down to it, then shows the overtime). */
  const nudgeFor = (i: number, focusedMin?: number): number => {
    const pr = planRef.current;
    // a 50-minute round's "Auto" break follows how long the round really ran (15 min, 20 if kept going to 75 or more)
    if (typeof focusedMin === 'number' && FS.FOCUS_STYLES[pr.style].longAfter && pr.brkPrefs.choice === 'auto') return FS.breakMinutes(pr.style, i + 1, pr.brkPrefs, focusedMin);
    return FS.breakAfterRound(pr.plan, i, pr.style, pr.brkPrefs);
  };
  const [fs, setFs] = useState<FS.FocusState>(() => (saved ? saved.state : FS.initialFocus(roundLen(0), nudgeFor(0))));
  const [now, setNow] = useState(() => Date.now());
  const [alert, setAlert] = useState(false);
  const alertAt = useRef(0);
  const [custom, setCustom] = useState('');
  const [asked, setAsked] = useState(false);
  const [sittingMs, setSittingMs] = useState(() => (saved ? saved.sittingMs : 0));
  const fsRef = useRef(fs);
  fsRef.current = fs;
  const taskRef = useRef(taskId);
  taskRef.current = taskId;
  const logRef = useRef(p.onLogFocus);
  logRef.current = p.onLogFocus;
  const focusDaysRef = useRef(p.focusDays);
  focusDaysRef.current = p.focusDays;
  /* Every focused minute is credited once (SF1): to the picked work, on the block when there is one (so ticking the
     block afterwards only tops up), and to the course even with nothing picked. */
  const blockRef = useRef<string | null>(null);
  blockRef.current = block ? block.id : null;
  const courseCodeRef = useRef<string | null>(null);
  // only a course the student has; an id the app made up for a name it could not place is never sent (the server
  // takes the work's own course then)
  courseCodeRef.current = (block ? courseOf(p.courses, block.courseId)?.code : target?.courseCode) || null;
  /* the minutes of this sitting on each piece of work, as they are logged (Finish says them; a switch mid-run keeps both) */
  const segsRef = useRef<{ title: string; min: number }[]>(saved && saved.segs ? saved.segs : []);
  const log = (min: number) => {
    if (!(min > 0)) return;
    const segs = segsRef.current, last = segs[segs.length - 1], title = titleRef.current;
    if (last && last.title === title) last.min += min; else segs.push({ title, min });
    // the kind of time these minutes ran in (Q128): the middle of them, on the day's shape
    const mid = Date.now() - (min * 60000) / 2;
    logRef.current({ taskId: taskRef.current, blockId: blockRef.current, course: courseCodeRef.current, minutes: min, band: bandAt(shapeOf(focusDaysRef.current, mid), mid) });
    if (ppRef.current) callServer('passport_log_focus', { ...ppRef.current, minutes: min }).catch(() => {});
  };

  useEffect(() => { setFs((s) => (s.phase === 'break' ? s : { ...s, breakNudgeMin: nudgeFor(roundRef.current) })); writeDeviceNote('focus_break_len', breakPick); }, [breakPick, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  // a new rhythm before anything was focused starts the round at its new length
  useEffect(() => {
    const s = fsRef.current;
    if (s.phase === 'focus' && !s.running && FS.elapsedMs(s, Date.now()) === 0 && s.rounds === 0) {
      const n = { ...FS.initialFocus(roundLen(roundRef.current), s.breakNudgeMin), rounds: s.rounds };
      fsRef.current = n; setFs(n);
    }
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps

  // a different block: log what this round held, then round one of the new block (not on the first render: a
  // restored session keeps its clock). "Start now" / "Break first" after a check-in ask for it running.
  const firstBlock = useRef(true);
  const autoStart = useRef<'focus' | 'break' | null>(null);
  useEffect(() => {
    if (firstBlock.current) { firstBlock.current = false; return; }
    const t = Date.now();
    log(FS.unloggedFocusMin(fsRef.current, t));
    setRound(0); roundRef.current = 0;
    let n = FS.initialFocus(roundLen(0), nudgeFor(0));
    if (autoStart.current === 'focus') n = FS.start(n, t);
    else if (autoStart.current === 'break') n = { ...FS.breakNow(n, t).state, breakNudgeMin: nudgeFor(0) };
    autoStart.current = null;
    setSuggested(null); setDoneAtStart(null);   // a different block gets its own suggestion
    lastTick.current = t;
    fsRef.current = n; setFs(n);
    setAsked(false); setAlert(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block?.id]);

  const blockTitle = block ? entryName(todayBlockTitle(block), course, blockLabel(block.type, block.title)) : target ? target.title : 'Free focus';
  const titleRef = useRef(blockTitle);
  titleRef.current = blockTitle;

  /* The live session, kept on this device (SF4) so a reload or a closed tab loses nothing: saved on every change of
     state and every 15 seconds while it runs; cleared when the session ends. */
  const ended = useRef(false);
  const sittingRef = useRef(sittingMs);
  sittingRef.current = sittingMs;
  const suggestedRef = useRef<string[] | null>(null);
  const doneAtStartRef = useRef<string[] | null>(null);
  const liveRef = useRef<() => void>(() => {});
  liveRef.current = () => {
    if (ended.current) return;
    const s = fsRef.current;
    // nothing on the clock (never started, or the round was reset): no session is running, so none is left saved
    if (!(s.running || s.rounds > 0 || FS.elapsedMs(s, Date.now()) > 0)) { if (readDeviceNote('focus_live')) writeDeviceNote('focus_live', ''); return; }
    const rec: FS.LiveFocus = { v: 1, key: targetRef.current ? targetRef.current.key : null, blockId: blockRef.current, title: titleRef.current,
      course: courseCodeRef.current, taskId: (targetRef.current && targetRef.current.taskId) || taskId || null,
      state: s, round: roundRef.current, style: planRef.current.style, sittingMs: sittingRef.current, savedAt: Date.now(),
      suggested: suggestedRef.current || undefined, doneAtStart: doneAtStartRef.current || undefined, segs: segsRef.current.length ? segsRef.current : undefined };
    writeDeviceNote('focus_live', JSON.stringify(rec));
  };
  useEffect(() => { liveRef.current(); }, [fs, round, style, target, block?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const clearLive = () => { ended.current = true; writeDeviceNote('focus_live', ''); };

  /* ── A HARD STOP (Q77, 2026-10-04, the student: "time to switch is kinda annoying, sometimes i am even doing a block that i
     am supposed to be doing and still tells me time to switch") ── It used to fire at the calendar block's end while the
     timer runs the block's length from when the student pressed Start: a block begun late, or with a break in it, was
     told "Time to switch" (and "That was the last round") with most of its timer left. The timer is the block's clock
     now; its last round says when this block's time is done, and what comes next. Focus only speaks up for what cannot
     wait: a class they sit, an exam, their own event (not a skipped lecture, not the night). Ten minutes before, the soft
     chime and a quiet line; when it starts, one chime, a notification and the line in colour. Once each per event; nothing is forced. */
  const [stopCue, setStopCue] = useState<{ id: string; title: string; atMs: number; now: boolean } | null>(null);
  const stopRef = useRef<{ id: string | null; soon: boolean; now: boolean }>({ id: null, soon: false, now: false });
  const hardStops = useMemo(() => (p.calendarItems || [])
    .filter((i) => i.status !== 'skipped' && i.category !== 'assignment' && !/^\s*sleep\s*$/i.test(i.title || ''))
    .map((i) => ({ id: i.id, title: cleanTitle(i.title), atMs: new Date(i.startTime).getTime() }))
    .filter((i) => isFinite(i.atMs))
    .sort((a, b) => a.atMs - b.atMs), [p.calendarItems]); // eslint-disable-line react-hooks/exhaustive-deps
  const stopsRef = useRef(hardStops);
  stopsRef.current = hardStops;
  /* ── UP NEXT (2026-09-28) ── The next of today's blocks that is not this one and not done, said quietly before a run
     starts, with "Start it". Once a run is going it is not shown at all (Q79): the plan does not call the student away. */
  const upNext = useMemo(() => {
    const t = now;
    return todays.filter((b) => !b.isCompleted && b.id !== (block ? block.id : null) && new Date(b.endTime).getTime() > t)
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())[0] || null;
  }, [todays, block?.id, Math.floor(now / 30000)]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── THE RED ZONE (Q81, 2026-10-06, the student: "it could also make me aware, like, okay, now you're getting into the
     red zone. You should absolutely switch. Otherwise, you're not going to make it") ── For the work NOT being done now:
     the latest moment to switch and still have it ready by its date (services/redZone.ts). Said quietly an hour before,
     with one chime when it is time and once when it is already short; nothing else in a run speaks up. */
  const rz = useMemo(() => {
    const items = (p.calendarItems || []).filter((i) => i.status !== 'skipped' && i.category !== 'assignment' && !i.deadlineFor && !/^\s*sleep\s*$/i.test(i.title || ''));
    const busy: RZBusy[] = items.map((i) => ({ startMs: new Date(i.startTime).getTime(), endMs: new Date(i.endTime).getTime() }))
      .filter((x) => isFinite(x.startMs) && isFinite(x.endMs) && x.endMs > x.startMs && x.endMs - x.startMs < 16 * 3600000);
    // optional work is not planned and never makes the red zone speak (Q97)
    const tasks: RZTask[] = p.tasks.filter((t) => !t.isDone && !t.dueAssumed && t.dueDate && !t.optional).map((t) => {
      const need = typeof t.remainingHours === 'number' ? t.remainingHours * 60 : (t.estimatedMinutes || 0) * (1 - Math.min(100, t.progressPercent || 0) / 100);
      const c = courseOf(p.courses, t.courseId);
      const name = t.reqLabel || t.title;
      return { id: t.id, title: c && !name.toLowerCase().includes(courseName(c).toLowerCase()) ? `${name} (${courseName(c)})` : name, dueMs: new Date(t.dueDate).getTime(), needMin: Math.round(need),
        notBeforeMs: t.notBeforeMs };
    }).filter((t) => isFinite(t.dueMs));
    return redZone({ nowMs: now, tasks, busy, sleep: p.sleep || { start: '23:20', end: '07:20' }, currentTaskId: taskId });
  }, [p.tasks, p.calendarItems, p.courses, p.sleep, taskId, Math.floor(now / 60000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const rzSaid = useRef<string | null>(null);

  // the ticker: wall-clock, background-safe; events are acted on once
  const lastTick = useRef(Date.now());
  const lastSave = useRef(Date.now());
  useEffect(() => startTicker(() => {
    const t = Date.now();
    const prev = fsRef.current;
    /* the step is read NOW (Q77, 2026-10-04): read inside the updater, React ran it after lastTick had moved to t, so
       every step was 0 and the sitting stayed "0 min focused" (the check-in said 1 min and ticked no block) */
    const stepMs = Math.max(0, t - lastTick.current);
    if (prev.phase === 'focus' && prev.running) setSittingMs((ms) => ms + stepMs);
    lastTick.current = t;
    const k = FS.tick(prev, t);
    if (k.state !== prev) { fsRef.current = k.state; setFs(k.state); }
    log(k.logMin);
    for (const ev of k.events) {
      if (ev === 'round_done') {
        chime('round');
        setAlert(true);
        alertAt.current = Date.now();
        setAsked(true);
        vibrate();
        const brk = nudgeFor(roundRef.current, prev.lengthMin);
        // a round of the rhythm, never "the last round of this block" (Q79): the run goes on until the student stops it;
        // from 50 minutes on, what the extra time costs is said with it (2026-10-18)
        const past = prev.lengthMin >= FS.LONG_ROUND_MIN ? ` Past ${FS.LONG_ROUND_MIN} it gives less.` : '';
        notify('Round done', `${prev.lengthMin} min of focus on ${titleRef.current}.${past} ${brk ? `A ${brk}-minute break, or keep going.` : 'Take a break, or keep going.'}`);
      } else if (ev === 'break_nudge') {
        // the break's planned length is up: said clearly once (chime, the pop-out lights up, a notification)
        chime('round');
        vibrate();
        setAlert(true);
        alertAt.current = Date.now();
        notify('Break is over', `${prev.breakNudgeMin} min of break. Back to focus on ${titleRef.current}.`);
      }
    }
    // a hard stop (a class, an exam, their own event): a quiet line ten minutes before, one chime when it starts
    if (!ended.current) {
      const st = stopsRef.current.find((x) => x.atMs > t - 60000 && x.atMs <= t + 10 * 60000) || null;
      if (st) {
        if (stopRef.current.id !== st.id) stopRef.current = { id: st.id, soon: false, now: false };
        if (!stopRef.current.now && t >= st.atMs) {
          stopRef.current.now = true; stopRef.current.soon = true;
          chime('round'); vibrate();
          notify(st.title + ' is starting', 'Time to go. Your focus time so far is kept.');
          setStopCue({ ...st, now: true });
        } else if (!stopRef.current.soon) {
          stopRef.current.soon = true;
          chime('nudge');   // the soft one: something to leave for, ten minutes out
          setStopCue({ ...st, now: false });
        }
      } else if (stopRef.current.id) {
        stopRef.current = { id: null, soon: false, now: false };
        setStopCue(null);
      }
    }
    /* THE NEXT PLANNED BLOCK NEVER CALLS (Q79, 2026-10-06, the student: "every time ... it will keep prompting me, time to
       switch, time to switch. Like, leave me alone. Let me work with what I want to work with"). It chimed and sent "Time
       for X" when the next block's time came, unless this block's own rounds were still running; on work picked in Focus
       there are no such rounds, so every block of the plan called. The plan is a suggestion: it is said only before a
       run starts (the quiet "Up next" line), and the only thing that speaks up during a run is the red zone. */
    if (t - lastSave.current > 15000) { lastSave.current = t; liveRef.current(); }
    setNow(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // actions (each reads the latest state, so the pop-out's buttons can call them too)
  const act = {
    toggle: () => {
      unlockAudio();
      const t = Date.now();
      const s = fsRef.current;
      const n = s.running ? FS.pause(s, t) : FS.start(s, t);
      lastTick.current = t;
      fsRef.current = n; setFs(n); setAlert(false);
    },
    breakNow: () => {
      unlockAudio();
      const t = Date.now();
      const focusedMin = Math.floor(FS.elapsedMs(fsRef.current, t) / 60000);
      const r = FS.breakNow(fsRef.current, t);
      log(r.logMin);
      const n = { ...r.state, breakNudgeMin: nudgeFor(roundRef.current, fsRef.current.phase === 'focus' ? focusedMin : undefined) };
      fsRef.current = n; setFs(n); setAlert(false);
      if (r.logMin > 0) setAsked(true);
    },
    back: () => {
      unlockAudio();
      const t = Date.now();
      const next = roundRef.current + 1;
      setRound(next); roundRef.current = next;
      const n = FS.backToFocus(fsRef.current, t, roundLen(next));
      lastTick.current = t;
      fsRef.current = n; setFs(n); setAlert(false);
      chime('back');
    },
    plus: (m: number) => {
      const t = Date.now();
      const s = fsRef.current;
      const n = FS.setLength(s, s.lengthMin + m, t);
      fsRef.current = n; setFs(n); setAlert(false);
    },
    setLen: (m: number) => {
      // a length the student picks is a round of that length
      const n = { ...FS.initialFocus(m, nudgeFor(roundRef.current)), rounds: fsRef.current.rounds };
      fsRef.current = n; setFs(n); setAlert(false);
    },
    reset: () => { const n = FS.reset(fsRef.current); fsRef.current = n; setFs(n); setAlert(false); },
  };
  const actRef = useRef(act);
  actRef.current = act;
  const breakOrBack = useCallback(() => (fsRef.current.phase === 'break' ? actRef.current.back() : actRef.current.breakNow()), []);

  /* Leaving Focus does not end the session: what the round holds so far is logged, and the clock keeps its time, so
     Today can offer "Focus is still running · Resume". "End session" is what ends it, with the check-in. */
  const exit = () => {
    const r = FS.markLogged(fsRef.current, Date.now());
    log(r.logMin);
    fsRef.current = r.state;
    const s = r.state;
    if (s.running || s.rounds > 0 || FS.elapsedMs(s, Date.now()) > 0) liveRef.current(); else clearLive();
    p.onExit();
  };

  /* ── FINISH (Q80, 2026-10-06, the student: "when i'm done with the block and take it down and i'm switching tasks ...
     the questionnaire that asked me how it went ... needs to be reworked somehow to be user friendly and less annoying")
     ── Finish saves at once: the time was logged on the work it was spent on as it went, the session ends, and the plan
     is asked again from now (onFinished), so what was not done here is planned again around what was. Nothing is asked:
     not which blocks were done (a block is the plan's suggestion, Q78), not how it went. What is left is optional, one
     tap each: the parts finished (that is progress), "all of it is finished", and what next. */
  const [sessionDone, setSessionDone] = useState<SessionDone | null>(null);
  const [markedFinished, setMarkedFinished] = useState(false);
  /* today's focus on the finish card: what the log held when Focus opened, plus what this visit has saved since (the
     log itself is read again only after the replan, so it is not counted twice) */
  const todayBase = useRef<number | null>(p.studiedTodayMin ?? null);
  if (todayBase.current === null && p.studiedTodayMin != null && !sessionDone) todayBase.current = p.studiedTodayMin;
  const savedThisVisit = useRef(0);
  /** What next: the work the red zone names first (it needs the switch), else the plan's next block of other work. */
  const nextSuggestion = (): { o: WorkOption | null; why: string | null } => {
    if (rz && rz.level !== 'clear' && rz.tasks.length) {
      const o = options.find((x) => x.kind === 'task' && !!x.taskId && idKey(x.taskId) === idKey(rz.tasks[0].id)) || null;
      if (o) return { o, why: rz.level === 'short' ? 'Short of its date: every hour counts' : `Needed by ${fmtClock(rz.dueMs)}` };
    }
    const cur = taskRef.current, t = Date.now();
    const nb = todays.filter((b) => !b.isCompleted && b.id !== blockRef.current && new Date(b.endTime).getTime() > t
      && !(cur && b.taskId && idKey(b.taskId) === idKey(cur)))
      .sort((x, y) => new Date(x.startTime).getTime() - new Date(y.startTime).getTime())[0];
    const o = nb ? options.find((x) => x.blockId === nb.id) || null : null;
    return { o, why: o && nb ? `The plan has it at ${fmtClock(new Date(nb.startTime).getTime())}` : null };
  };
  const endSession = () => {
    const r = FS.settle(fsRef.current, Date.now());
    log(r.logMin);
    fsRef.current = r.state; setFs(r.state); setAlert(false);
    const segs = segsRef.current.filter((x) => x.min > 0).map((x) => ({ ...x }));
    const nx = nextSuggestion();
    const sessionMin = segs.reduce((n, x) => n + x.min, 0);
    savedThisVisit.current += sessionMin;
    setSessionDone({ minutes: sessionMin, segs, workTitle: task ? task.title : target ? target.title : block ? titleRef.current : null, next: nx.o, nextWhy: nx.why });
    setMarkedFinished(false);
    clearLive();
    loadPassports();   // the parts to tick, as the server has them
    p.onFinished?.();
  };
  // opened from Today's "End" on a session left running: finish it
  const settledOnOpen = useRef(false);
  useEffect(() => {
    if (settledOnOpen.current || !(p.checkin && saved)) return;
    settledOnOpen.current = true;
    endSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* A new sitting from the done card: on this work ("Keep going"), on the suggestion, or on something picked. */
  const startFresh = (o: WorkOption | null | 'same') => {
    ended.current = false;
    segsRef.current = [];
    setSittingMs(0); sittingRef.current = 0;
    setSessionDone(null); setSuggested(null); setDoneAtStart(null);
    setRound(0); roundRef.current = 0;
    const n = FS.initialFocus(roundLen(0), nudgeFor(0));
    lastTick.current = Date.now();
    fsRef.current = n; setFs(n);
    unlockAudio();
    if (o === 'same') actRef.current.toggle();
    else if (o) pickToBook(o);
    else setChoosing(true);
  };
  const doneBack = () => { setSessionDone(null); p.onExit(); };

  // ── full screen and keys ──
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggleFull = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  };
  const exitRef = useRef(exit);
  exitRef.current = exit;
  // Focus is a layer from when it opens: Escape leaves it only when nothing is open over it (layers.ts). Its own effect,
  // run once: re-pushing it when the key handler changes would put it above a sheet already open
  const layerRef = useRef<ReturnType<typeof pushLayer> | null>(null);
  useEffect(() => {
    const layer = pushLayer(() => exitRef.current());
    layerRef.current = layer;
    return () => { layer.remove(); layerRef.current = null; };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // a sheet or menu open over Focus has the keys (layers.ts): Space there presses its button, not pause
      if (layerRef.current && !layerRef.current.isTop()) return;
      if (e.code === 'Space') { e.preventDefault(); actRef.current.toggle(); }
      else if (e.key === 'b' || e.key === 'B') breakOrBack();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [breakOrBack]);

  // ── what the timer shows (here and in the pop-out) ──
  const total = fs.lengthMin * 60000;
  const el = FS.elapsedMs(fs, now);
  /** the round is past its time */
  const overNow = fs.phase === 'focus' && fs.roundDone;
  /** 50 minutes or more of unbroken focus in this round: the extra time gives less (2026-10-18) */
  const longNow = FS.pastLong(fs, now);
  const nudgeMs = (fs.breakNudgeMin || 5) * 60000;
  /* The pop-out lights up when a round ends, for a few seconds only, then shows the overtime calmly: it flashed for as
     long as the overtime lasted, which is the whole time someone in flow keeps going (2026-09-28). */
  const popAlert = alert && now - alertAt.current < POP_ALERT_MS;
  /* THE MIDDAY RESET when it is ten minutes away (Q128). The line naming the kind of time it is ("Hard time: new
     material") and the goal line were taken out on 2026-10-18: read by nobody, and a goal box nothing ever used. */
  const todayShape = shapeOf(p.focusDays, now);
  const timeNow = bandNow(todayShape, now);
  const view: PopoutView = {
    phase: fs.phase,
    clock: FS.clockText(fs, now),
    title: blockTitle,
    line: stopCue && stopCue.now ? stopCue.title + ' is starting' : FS.phaseText(fs, now),
    progress: fs.phase === 'focus' ? Math.min(1, el / Math.max(1, total)) : Math.min(1, el / nudgeMs),
    running: fs.running,
    alert: popAlert,
  };

  // ── the pop-out ──
  const mode = useMemo(() => popoutMode(), []);
  const [pipMount, setPipMount] = useState<HTMLElement | null>(null);
  const pipWin = useRef<Window | null>(null);
  const video = useRef<VideoPopout | null>(popoutHold.video && popoutHold.video.isOpen ? popoutHold.video : null);
  const [popErr, setPopErr] = useState('');
  const popOpen = !!pipMount || !!video.current?.isOpen;
  const popControls = { toggle: () => actRef.current.toggle(), breakOrBack, plus5: () => actRef.current.plus(5) };
  const popClosed = () => { video.current = null; popoutHold.video = null; setNow(Date.now()); };
  const openPopout = async () => {
    setPopErr('');
    unlockAudio();
    try {
      if (mode === 'document') {
        const { win, mount } = await openDocumentPip(() => { pipWin.current = null; setPipMount(null); });
        pipWin.current = win; setPipMount(mount);
      } else if (mode === 'video') {
        video.current = new VideoPopout(popControls, popClosed);
        popoutHold.video = video.current;
        await video.current.show(view);
        setNow(Date.now());
      }
    } catch (e) {
      video.current = null; popoutHold.video = null;
      setPopErr(`The browser refused the pop-out (${(e as Error)?.message || 'unknown reason'}).`);
    }
  };
  const closePopout = () => { pipWin.current?.close(); video.current?.close(); popoutHold.video = null; };
  useEffect(() => { if (video.current?.isOpen) video.current.draw(view); });
  /* Leaving Focus with the session going keeps the video pop-out open: the app's LivePopoutKeeper takes it over. It
     closes only when the session has ended (check-in saved, or nothing was started). */
  useEffect(() => {
    if (video.current?.isOpen) { video.current.setHandlers(popControls, popClosed); setNow(Date.now()); }
    return () => {
      pipWin.current?.close();
      if (ended.current) { video.current?.close(); popoutHold.video = null; }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── system notifications, where the browser allows them ──
  const [nState, setNState] = useState<NotifyState>(() => notifyState());

  // ── scratchpad, per block, on this device ──
  const noteKey = `scratchpad_${block?.id || 'general'}`;
  const [note, setNote] = useState('');
  // which part of the panel is open (Q16), remembered on this device; closed on a phone by default
  const [panel, setPanel] = useState<'work' | 'timer' | 'notes' | null>(() => (typeof window !== 'undefined' && window.innerWidth >= 1024 ? ((readDeviceNote('focus_panel') as 'work' | 'timer' | 'notes' | '') || null) : null));
  const openPanel = (k: 'work' | 'timer' | 'notes' | null) => { setPanel(k); writeDeviceNote('focus_panel', k || ''); };
  // how a round's end is announced (in the folded Timer card: set once, not read every session)
  const alertsNote = (
    <div id="focus-alerts" className="grid gap-1 text-caption text-faint">
      <p>
        <Bell className="mr-1 inline h-3.5 w-3.5" />
        When a round ends: a chime{mode ? ', the pop-out lights up' : ''}{nState === 'granted' ? ', and a system notification' : ''}.
        {!mode && ' This browser has no pop-out window; keep this tab visible.'}
        {mode === 'video' && ' In the pop-out, ⏯ pauses and ⏭ takes a break or goes back to focus.'}
      </p>
      {nState === 'default' && <Button size="sm" variant="quiet" className="justify-self-start" onClick={async () => setNState(await askNotify())}>Also show system notifications</Button>}
      {nState === 'denied' && <p>System notifications are blocked here (Google's page does not allow them), so the chime and the pop-out carry it.</p>}
    </div>
  );
  useEffect(() => setNote(readDeviceNote(noteKey) || ''), [noteKey]);

  /* ── what this block is for (Q4) ── Progress is what is ticked: the checklist when the work has one, else the ticked
     blocks. When a block with a checklist starts, it suggests the next unticked parts that fit its time (their
     estimates); the check-in says which of them got ticked. Frozen at the start, kept with the live session. */
  const [suggested, setSuggested] = useState<string[] | null>(() => (saved && saved.suggested ? saved.suggested : null));
  const [doneAtStart, setDoneAtStart] = useState<string[] | null>(() => (saved && saved.doneAtStart ? saved.doneAtStart : null));
  suggestedRef.current = suggested;
  doneAtStartRef.current = doneAtStart;
  useEffect(() => { liveRef.current(); }, [suggested]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── a block started on the spot ──
  const [adHoc, setAdHoc] = useState(false);
  const [ahTitle, setAhTitle] = useState('');
  const [ahCourse, setAhCourse] = useState(p.courses[0]?.code || '');

  const started = el > 0 || fs.running || fs.rounds > 0;
  // the red zone is said once per step (soon, now, short) and date, in a run: a chime, and a notification when it is time
  useEffect(() => {
    if (!rz || rz.level === 'clear' || !started || sessionDone) return;
    const key = rz.level + ':' + rz.dueMs;
    if (rzSaid.current === key) return;
    rzSaid.current = key;
    const w = redZoneWords(rz, Date.now());
    if (rz.level === 'soon') chime('nudge');
    else { chime('round'); vibrate(); notify(w.headline, w.detail); }
  }, [rz?.level, rz?.dueMs, started, !!sessionDone]); // eslint-disable-line react-hooks/exhaustive-deps

  /* The model (2026-09-28): a piece of work is its estimate; where it is broken into parts, the ticked parts are the
     progress; the hours not broken down yet are measured by the time studied, and only those. The study chat's update
     is the checklist's ("Update with AI"), which is also how work with no parts gets some. */
  const ppPair = live && live.passport ? findPair(passports.find((x) => x.courseId === live.passport!.courseId), live.passport.nodeId) : null;
  const leafState = useMemo(() => {
    const m: Record<string, { name: string; hours: number; done: boolean }> = {};
    if (!ppPair) return m;
    const walk = (n: PNode, v: PView) => { if (!n.children.length) m[n.id] = { name: n.name, hours: v.hours, done: v.state === 'done' }; n.children.forEach((c, i) => walk(c, v.children[i])); };
    walk(ppPair.n, ppPair.v);
    return m;
  }, [ppPair]);
  // the suggestion is made once, when the block and its checklist are both known
  useEffect(() => {
    if (suggested || !block || !ppPair) return;
    const ids = Object.keys(leafState);
    setSuggested(FF.suggestParts(ids.map((id) => ({ id, hours: leafState[id].hours, done: leafState[id].done })), blockMin));
    setDoneAtStart(ids.filter((id) => leafState[id].done));
  }, [block, ppPair, leafState, suggested, blockMin]);
  const suggestedList = block && suggested && suggested.length > 0 ? (
    <div id="focus-suggested" className="grid gap-1.5 border-t border-rule pt-4">
      <p className="text-small font-semibold text-ink">Suggested for this block <span className="font-normal text-muted">· {blockMin} min</span></p>
      <ul className="grid gap-0.5 text-small">
        {suggested.map((id) => leafState[id] ? (
          <li key={id} data-suggested={id} data-ticked={leafState[id].done ? '1' : '0'} className={leafState[id].done ? 'text-muted line-through' : 'text-ink'}>
            {leafState[id].done ? '✓ ' : '○ '}{leafState[id].name}{leafState[id].hours > 0 ? <span className="text-caption text-muted no-underline"> · {fmtDur(Math.round(leafState[id].hours * 60))}</span> : null}
          </li>
        ) : null)}
      </ul>
      <p className="text-caption text-faint">Tick them as they are done (here, or in the check-in). Over or under is fine: the ticks are what count.</p>
    </div>
  ) : null;
  /* Work with no parts, or hours not broken down yet: until it is split, only time says how far it is, so the student is
     asked to split it (the study chat can do it: "Update with AI"). A task with no passport item cannot be split here;
     that is said plainly. */
  const unbrokenH = ppPair ? (ppPair.n.children.length ? Number(ppPair.v.unbrokenHours) || 0 : Number(ppPair.v.hours) || 0) : 0;
  const breakdownNote = task && !task.isDone ? (
    ppPair && unbrokenH > 0.05 ? (
      <div data-breakdown className="grid gap-1.5 border-t border-rule pt-4">
        <p className="text-small text-ink">{ppPair.n.children.length ? `${fmtDur(Math.round(unbrokenH * 60))} of it ${unbrokenH === 1 ? 'is' : 'are'} not broken into parts yet` : 'It has no parts yet'}: until it has, only the time you study says how far you are.</p>
        <p className="text-caption text-muted">Split it into parts you can tick (a chapter, a problem set, a section of the report): "Update with AI" lets your AI do it from the course material.</p>
      </div>
    ) : !ppPair ? (
      <p data-breakdown className="text-caption text-muted">It is not in a course passport, so it has no parts to tick: the time you study on it is its progress.</p>
    ) : null
  ) : null;

  /* ── Q16 (2026-09-29, the student: "I especially hate how the Focus looks") ── JUST THE CLOCK: one centred column
     (what you are on, the clock, three controls); the timer's settings, the checklist and the notes are a panel opened
     from the top bar. The panel is always mounted (hidden when closed), so its ids keep working for the smokes. */
  const panelBtn = (k: 'work' | 'timer' | 'notes', label: string, icon: React.ReactNode, extra: Record<string, unknown> = {}) => (
    <IconButton label={label} onClick={() => openPanel(panel === k ? null : k)} aria-pressed={panel === k}
      className={panel === k ? 'bg-sunk text-ink' : ''} {...extra}>{icon}</IconButton>
  );
  const [stopSeen, setStopSeen] = useState<string | null>(null);   // "OK": that hard stop is not shown again
  const stopKey = stopCue ? stopCue.id + (stopCue.now ? ':now' : ':soon') : null;
  const rzWords = rz && rz.level !== 'clear' ? redZoneWords(rz, now) : null;
  const cue = stopCue && stopSeen !== stopKey && !sessionDone ? (
    <div id="focus-stop" data-stop={stopCue.now ? 'now' : 'soon'} role="status"
      className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-2 text-small ${stopCue.now ? 'bg-attention text-ground' : 'bg-sunk text-ink'}`}>
      <span><span className="font-semibold">{stopCue.title}</span> {stopCue.now ? 'is starting now' : `at ${fmtClock(stopCue.atMs)}`}</span>
      {!stopCue.now && <span className="tabular opacity-90">in {Math.max(1, Math.ceil((stopCue.atMs - now) / 60000))} min</span>}
      {started && <button type="button" id="focus-stop-finish" onClick={endSession} className="font-semibold underline underline-offset-2 cursor-pointer">Finish</button>}
      <button type="button" onClick={() => setStopSeen(stopKey)} className="opacity-80 hover:opacity-100 cursor-pointer">OK</button>
    </div>
  ) : rz && rzWords && !sessionDone ? (
    /* the red zone (Q81): the one line that may speak up during a run; it stays while it is true (the facts, not a nag) */
    <div id="focus-red-zone" data-level={rz.level} role="status"
      className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 px-4 py-2 text-small ${rz.level === 'soon' ? 'bg-sunk text-ink' : 'bg-attention text-ground'}`}>
      <span className="font-semibold">{rzWords.headline}</span>
      <span className="opacity-90">{rzWords.detail}</span>
    </div>
  ) : timeNow.resetSoon && started && !sessionDone ? (
    <div id="focus-reset-soon" role="status" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-sunk px-4 py-2 text-small text-ink">
      <span><span className="font-semibold">Reset at {fmtClock(timeNow.resetSoon.startMs)}</span>: {resetSteps(timeNow.resetSoon).map((x) => x.label.toLowerCase()).join(', ')}</span>
      <button type="button" id="focus-reset-finish" onClick={endSession} className="font-semibold underline underline-offset-2 cursor-pointer">Finish</button>
    </div>
  ) : upNext && !started && !sessionDone ? (() => {
    // before a run only, quietly (Q79): what the plan has next, to start if wanted
    const s0 = new Date(upNext.startTime).getTime();
    const upStarted = now >= s0;
    const inMs = Math.max(0, s0 - now);
    const inWords = inMs >= 3600000 ? `in ${fmtDur(Math.round(inMs / 60000))}` : `in ${Math.max(1, Math.ceil(inMs / 60000))} min`;
    const c = courseOf(p.courses, upNext.courseId);
    const o = options.find((x) => x.blockId === upNext.id) || null;
    return (
      <div id="focus-up-next" data-started={upStarted ? '1' : '0'}
        className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-2 text-small text-muted">
        <span>The plan has next: <span className="font-medium text-ink">{entryName(todayBlockTitle(upNext), c, blockLabel(upNext.type, upNext.title))}</span>{c && entryName(todayBlockTitle(upNext), c) === todayBlockTitle(upNext) ? `, ${courseName(c)}` : ''}, {fmtClock(s0)}</span>
        <span className="tabular font-medium text-ink" id="focus-up-next-in">{upStarted ? 'now' : inWords}</span>
        {o && <button type="button" id="focus-up-next-start" onClick={() => pickToBook(o)}
          className="font-semibold text-ink underline-offset-2 hover:underline cursor-pointer">Start it</button>}
      </div>
    );
  })() : null;

  return (
    <div id="focus-view" className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-ground">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-5">
        <Button variant="quiet" icon={<ArrowLeft className="h-4 w-4" />} onClick={exit}>Back</Button>
        <div className="flex items-center gap-1">
          {/* the rhythm, readable: how long a round is and how its break goes (the Timer panel) */}
          <button type="button" data-timer-toggle aria-expanded={panel === 'timer'} onClick={() => openPanel(panel === 'timer' ? null : 'timer')} id="focus-rhythm-pill"
            className={`inline-flex h-8 items-center gap-1 rounded-full border px-3 text-small font-medium cursor-pointer ${panel === 'timer' ? 'border-ink bg-sunk text-ink' : 'border-rule text-muted hover:bg-sunk hover:text-ink'}`}>
            <Timer className="h-3.5 w-3.5" />{fs.lengthMin} min · {breakPick === 'auto' ? 'auto break' : `${breakPick} min break`}<ChevronDown className="h-3 w-3 opacity-60" />
          </button>
          <span className="relative">
            {panelBtn('notes', 'Notes', <StickyNote className="h-4 w-4" />, { 'data-pad-open': true })}
            {note.trim() && <span className="pointer-events-none absolute right-1 top-1 h-2 w-2 rounded-full bg-attention" aria-hidden="true" data-note-dot />}
          </span>
          {mode && (
            <span className="hidden sm:inline-flex">
              <IconButton id="focus-popout" label={popOpen ? 'Close the pop-out timer' : 'Pop out: a small timer on top of your other apps'} onClick={popOpen ? closePopout : openPopout}
                aria-pressed={popOpen} className={popOpen ? 'bg-ink text-on-ink hover:bg-ink hover:text-on-ink' : ''}><PictureInPicture2 className="h-4 w-4" /></IconButton>
            </span>
          )}
          <span className="hidden sm:inline-flex"><IconButton label={full ? 'Leave full screen' : 'Full screen'} onClick={toggleFull}>{full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}</IconButton></span>
        </div>
      </div>
      <div className={panel ? 'lg:pr-[400px]' : ''}>{cue}</div>

      <div className={`flex flex-1 ${panel ? 'lg:pr-[400px]' : ''}`}>
        <section className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-7 px-4 pb-12 pt-6 text-center">
          {!sessionDone && (block || target) && (
            <div className="grid w-full justify-items-center" id="focus-work-card" data-task-id={taskId || ''}>
              {/* the work is the control (design round 2): tap it to change what you are on */}
              <button type="button" id="focus-choose" onClick={() => setChoosing(true)}
                aria-label={`Working on ${block ? blockTitle : target!.title}. Change work`}
                className="grid w-full max-w-md gap-0.5 rounded-surface border border-rule bg-surface px-4 py-3 text-left cursor-pointer hover:bg-sunk">
                <span className="flex items-center gap-2">
                  {block ? <CourseChip course={course} /> : (target!.courseCode ? <CourseChip course={courseOf(p.courses, (p.courses.find((c) => c.code === target!.courseCode) || { id: target!.courseCode }).id)} /> : null)}
                  <span className="min-w-0 flex-1 truncate text-body font-semibold text-ink" data-focus-title>{block ? blockTitle : target!.title}</span>
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                </span>
                <span className="truncate text-caption text-muted tabular">
                  {block
                    ? [blockLabel(block.type, block.title), `${fmtClock(new Date(block.startTime).getTime())}–${fmtClock(new Date(block.endTime).getTime())}`, `${blockMin} min`].join(' · ')
                    : [live!.path, live!.dueLabel, live!.progressLabel].filter(Boolean).join(' · ') || (target!.kind === 'passport' ? 'From the passport' : 'Planned work')}
                </span>
              </button>
            </div>
          )}
          {!sessionDone && !block && !target && (
            <div className="grid justify-items-center gap-3" id="focus-work-card" data-task-id="">
              <h1 className="text-balance text-title font-semibold tracking-tight text-ink sm:text-heading">Free focus</h1>
              <Button variant="primary" id="focus-choose" icon={<Search className="h-4 w-4" />} onClick={() => setChoosing(true)}>Choose what you are working on</Button>
            </div>
          )}


          {!sessionDone && <div className="grid w-full justify-items-center gap-3">
            <p className={`text-small font-medium ${alert ? 'text-attention' : longNow ? 'text-ink' : 'text-muted'}`} id="focus-phase" data-past-long={longNow || undefined}>{view.line}</p>
            <p id="focus-clock" className={`text-clock font-semibold tracking-tight tabular sm:text-clock-lg ${overNow ? 'text-attention' : 'text-ink'}`} aria-live="off">{view.clock}</p>
            <div className="w-full max-w-sm"><Meter value={Math.round(view.progress * 1000)} max={1000} tone={fs.phase === 'break' ? 'ok' : overNow ? 'attention' : 'ink'} thin label={fs.phase === 'break' ? 'Break' : 'Time through'} /></div>
            {(fs.rounds > 0 || round > 0) && <p className="text-caption text-muted tabular" id="focus-rounds">Round {round + 1}</p>}
          </div>}

          {alert && !sessionDone && (
            <div id="focus-round-done" role="status" className="grid justify-items-center gap-2">
              {/* no "N min logged" here (2026-09-28: "still says it logs x amount of overtime"): the time is counted quietly */}
              {/* every round ends the same way: a break or more time, the student's tap each time (2026-10-18). From 50
                  minutes on, the card says what the extra time costs: the study behind the 50 (Biwer et al. 2023) found
                  students who ran long sessions ended more tired; nothing here stops them. */}
              {(() => { const brk = nudgeFor(round, fs.lengthMin); return (
                <p className="max-w-sm text-small text-ink" data-round-words>
                  {fs.lengthMin >= FS.LONG_ROUND_MIN
                    ? `${fs.lengthMin} minutes of focus. Past ${FS.LONG_ROUND_MIN}, each extra minute tends to give less: in a study of students' breaks, those who ran long sessions ended more tired. ${brk ? `A ${brk}-minute break, or keep going if you are mid-thought.` : 'Take a break, or keep going if you are mid-thought.'}`
                    : `Round done. ${brk ? `A ${brk}-minute break, or keep going.` : 'Take a break, or keep going.'}`}
                </p>); })()}
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="primary" icon={<Coffee className="h-4 w-4" />} onClick={act.breakNow}>Break now</Button>
                <Button size="sm" variant="quiet" onClick={() => act.plus(10)}>Keep going +10</Button>
                <Button size="sm" variant="quiet" onClick={() => act.plus(25)}>+25</Button>
              </div>
            </div>
          )}

          {/* once a session is saved, the done card is the next step: the old clock's buttons are not offered */}
          {!sessionDone && <div className="flex flex-wrap items-center justify-center gap-2">
            {fs.running
              ? <Button id="focus-pause" size="lg" className="px-3.5 sm:px-5" onClick={act.toggle} icon={<Pause className="h-4 w-4" />}>Pause</Button>
              : <Button id="focus-start" size="lg" variant="primary" className="px-3.5 sm:px-5" onClick={act.toggle} icon={<Play className="h-4 w-4" />}>{started ? 'Resume' : 'Start'}</Button>}
            {fs.phase === 'focus'
              ? <Button id="focus-break" size="lg" variant="secondary" className="px-3.5 sm:px-5" icon={<Coffee className="h-4 w-4" />} onClick={act.breakNow} title="Take a break now (B)">Break</Button>
              : <Button id="focus-back" size="lg" variant="primary" className="px-3.5 sm:px-5" icon={<Play className="h-4 w-4" />} onClick={act.back} title="Back to focus (B)">Back to focus</Button>}
            {started && <Button id="focus-end" size="lg" className="px-3.5 sm:px-5" variant={asked ? 'primary' : 'secondary'} onClick={endSession} icon={<Flag className="h-4 w-4" />} title="Finish: the time is saved on what you worked on">Finish</Button>}
            <Menu label="More timer actions" items={[
              fs.phase === 'focus' && { label: '+5 min', icon: <Plus className="h-4 w-4" />, onClick: () => act.plus(5) },
              fs.phase === 'focus' && { label: 'Reset this round', icon: <RotateCcw className="h-4 w-4" />, onClick: act.reset },
              !!task && !!p.onOpenWork && { label: `Open ${task!.title} in Work`, icon: <ExternalLink className="h-4 w-4" />, id: 'focus-open-work', onClick: () => { const tid = task!.id; exit(); p.onOpenWork!(tid); } },
            ]} />
          </div>}

          {/* or study this in the study app, which times it itself: going there pauses this clock, so the same minutes are never counted twice */}
          {!sessionDone && <HarnessLink id="focus-harness-link" courseCode={courseCodeRef.current} taskId={target?.taskId || task?.id} blockId={block?.id} onOpen={() => { if (fs.running) act.toggle(); }} />}

          {fs.phase === 'break' && (
            <div className="grid max-w-sm gap-1 text-small" id="focus-break-line">
              <p className="text-muted">
                {fs.nudged
                  ? 'Your break is over: back to focus when you can (B). The clock is counting the extra time.'
                  : `A ${fs.breakNudgeMin || 10}-minute break${brkPrefs.tired || brkPrefs.energy <= 2 ? ' (longer today: low energy)' : ''}. A chime says when it is over.`}
              </p>
              {/* what makes a break work (Q128): away from screens; a phone break left people slower and solving fewer problems */}
              {!fs.nudged && <p className="text-ink" data-break-how>Away from screens: stand up, drink water, look out of a window or go outside. Leave the phone.</p>}
            </div>
          )}

          {/* THE PARTS OF THIS WORK, on the clock's own screen: tick them as they are done (design round 2) */}
          {!sessionDone && ppPair && live && live.passport && (() => {
            const ids = Object.keys(leafState);
            if (!ids.length) return null;
            return <FocusParts courseId={live.passport.courseId} title={target ? target.title : ppPair.n.name} total={ids.length} doneCount={ids.filter((id) => leafState[id].done).length}
              parts={ids.map((id) => ({ id, name: leafState[id].name, hours: leafState[id].hours, done: leafState[id].done }))}
              freshness={ppPair.v} onChanged={loadPassports} onAll={() => openPanel('work')} />;
          })()}

          {/* SAVED (Q80, redrawn in design round 2): the sitting cashed in, in the clock's place, not over it: what it
              added, the parts to tick (the bar moves as they are ticked), one way out, the rest as quiet links. */}
          {sessionDone && (() => {
            const todayMin = todayBase.current !== null ? todayBase.current + savedThisVisit.current : null;
            const ids = ppPair ? Object.keys(leafState) : [];
            const doneN = ids.filter((id) => leafState[id].done).length;
            const open = ids.filter((id) => !leafState[id].done);
            const workTitle = sessionDone.workTitle;
            return (
              <div id="focus-done" role="status" aria-label="Session saved" data-done-inline className="grid w-full max-w-md gap-5 text-left">
                <div className="grid justify-items-center gap-1.5 text-center">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-ok text-on-ink"><Check className="h-5 w-5" /></span>
                  <p className="text-heading font-semibold tracking-tight text-ink" id="focus-done-title">
                    {sessionDone.minutes > 0 ? <><span className="tabular">+{fmtDur(sessionDone.minutes)}</span> focused</> : 'Saved'}
                  </p>
                  {sessionDone.segs.length > 1 ? (
                    <ul className="grid w-full gap-0.5 text-small text-muted" id="focus-done-segs">
                      {sessionDone.segs.map((x, i) => <li key={i} className="flex justify-between gap-3"><span className="min-w-0 truncate">{x.title}</span><span className="shrink-0 tabular text-ink">{fmtDur(x.min)}</span></li>)}
                    </ul>
                  ) : sessionDone.segs.length === 1 ? <p className="text-small text-muted" id="focus-done-segs">{sessionDone.segs[0].title}</p>
                    : <p className="text-small text-muted">Less than a minute, so nothing was counted.</p>}
                </div>

                {(todayMin !== null || ids.length > 0) && (
                  <div className="grid gap-3 rounded-surface border border-rule p-4" id="focus-done-bars">
                    {todayMin !== null && (
                      <div className="grid gap-1.5" data-done-today>
                        <div className="flex items-baseline justify-between gap-3 text-small"><span className="font-medium text-ink">Today</span><span className="tabular text-muted">{fmtDur(todayMin)} focused</span></div>
                        <Meter value={todayMin} max={Math.max(p.dayLimitMin && p.dayLimitMin > 0 ? p.dayLimitMin : 0, todayMin, 1)} tone="ok" label="Focused today" />
                      </div>
                    )}
                    {ids.length > 0 && (
                      <div className="grid gap-1.5" data-done-work>
                        <div className="flex items-baseline justify-between gap-3 text-small"><span className="min-w-0 truncate font-medium text-ink">{workTitle || ppPair!.n.name}</span><span className="shrink-0 tabular text-muted">{doneN}/{ids.length} parts ticked</span></div>
                        <Meter value={doneN} max={ids.length} tone="ink" label={`${workTitle || ppPair!.n.name}: parts ticked`} />
                      </div>
                    )}
                  </div>
                )}

                {ppPair && open.length > 0 && (
                  <div id="focus-done-ticks">
                    <FocusParts courseId={live!.passport!.courseId} title={workTitle || ppPair.n.name} total={ids.length} doneCount={doneN} max={8}
                      heading={<>Finished any parts? <span className="font-normal">Tick them, or skip this</span></>}
                      parts={(suggested && suggested.some((id) => leafState[id] && !leafState[id].done) ? [...suggested.filter((id) => leafState[id]), ...ids.filter((id) => !suggested.includes(id))] : ids)
                        .map((id) => ({ id, name: leafState[id].name, hours: leafState[id].hours, done: leafState[id].done }))}
                      freshness={ppPair.v} onChanged={loadPassports} />
                  </div>
                )}
                {task && !task.isDone && (
                  markedFinished
                    ? <p className="text-small text-ok" id="focus-done-finished">{task.title} is finished.</p>
                    // a long title wraps inside the card (the kit's buttons never wrap)
                    : <Button id="focus-done-finish-work" size="sm" variant="secondary" className="h-auto min-h-8 justify-self-start justify-start !whitespace-normal py-1.5 text-left" icon={<PartyPopper className="h-4 w-4 shrink-0" />}
                        onClick={() => { p.onTaskDone(task.id, true); setMarkedFinished(true); }}>All of {task.title || workTitle} is finished</Button>
                )}

                <div className="grid justify-items-center gap-3" id="focus-next">
                  <Button id="focus-done-back" variant="primary" size="lg" className="w-full" onClick={doneBack}>Back to Today</Button>
                  <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-small">
                    <button type="button" id="focus-keep-going" onClick={() => startFresh('same')} className="font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">Keep going</button>
                    <button type="button" id="focus-next-pick" onClick={() => startFresh(null)} className="font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">Switch work</button>
                    {p.onOpenReport && <button type="button" id="focus-open-report" onClick={() => { doneBack(); p.onOpenReport!(); }} className="font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">Your focus</button>}
                  </div>
                  {sessionDone.next ? (
                    <p className="text-center text-caption text-muted">{sessionDone.nextWhy || 'Next'}:{' '}
                      <button type="button" id="focus-next-start" data-next-work={sessionDone.next.key} onClick={() => startFresh(sessionDone.next)} className="font-medium text-ink underline underline-offset-2 cursor-pointer">{plainName(sessionDone.next)}</button></p>
                  ) : <p className="text-caption text-muted" id="focus-next-none">Nothing else is planned today.</p>}
                </div>
              </div>
            );
          })()}

          {popErr && <p className="text-caption text-over" id="focus-pop-error">{popErr}</p>}
          {started && !sessionDone && <p className="text-caption text-faint tabular">{Math.floor(sittingMs / 60000)} min focused this sitting · {fs.rounds} round{fs.rounds === 1 ? '' : 's'}</p>}
        </section>

        {/* THE PANEL: Working on, Timer, Notes. On a wide screen it stands at the right beside the clock; on a phone it is
            a sheet from the bottom. Hidden, not unmounted, when closed. */}
        <aside hidden={!panel} id="focus-panel" aria-label="Focus panel"
          className="fixed inset-x-0 bottom-0 z-[55] flex max-h-[78vh] flex-col rounded-t-sheet border border-rule bg-surface shadow-overlay lg:inset-x-auto lg:bottom-3 lg:right-3 lg:top-16 lg:max-h-none lg:w-[384px] lg:rounded-sheet">
          <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
            <Segmented label="Panel" value={panel || 'work'} onChange={(v) => openPanel(v as 'work' | 'timer' | 'notes')}
              options={[{ value: 'work', label: 'Working on' }, { value: 'timer', label: 'Timer' }, { value: 'notes', label: 'Notes' }]} />
            <IconButton label="Close the panel" onClick={() => openPanel(null)}><X className="h-4 w-4" /></IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 pt-2 text-left">
            <div id="focus-work" hidden={panel !== 'work'} className="grid gap-4">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 text-small font-semibold text-ink">{task ? task.title : target ? target.title : block ? blockTitle : 'Nothing picked'}</p>
                <Button size="sm" variant="quiet" onClick={() => setChoosing(true)}>Change</Button>
              </div>
              {live && live.passport && (
                <PassportFocus refId={live.passport} passports={passports} onChanged={loadPassports} courseLabel={live.courseCode || live.passport.courseId}
                  onFocusPart={(nodeId) => {
                    const o = options.find((x) => x.passport && x.passport.courseId === live.passport!.courseId && x.passport.nodeId === nodeId);
                    if (o) choose(o);
                  }} />
              )}
              {suggestedList}
              {breakdownNote}
              {!(live && live.passport) && (
                task ? (
                  <div id="focus-progress" className="grid gap-1.5">
                    {task.totalChunks ? <Meter value={task.completedChunks || 0} max={task.totalChunks} label="Blocks done" /> : null}
                    <p className="text-caption text-muted">{task.completedChunks || 0} of {task.totalChunks || 0} blocks done. With no checklist, the blocks you tick done are its progress; give it parts in its passport to tick them instead.</p>
                  </div>
                ) : <p className="text-small text-muted">{target ? 'Nothing to tick on this yet.' : 'Nothing picked: the timer runs as free focus.'}</p>
              )}
            </div>

            <div id="focus-timer-settings" hidden={panel !== 'timer'} className="grid gap-5">
              <div className="grid gap-2 text-caption text-muted" id="focus-rhythm">
                <p className="text-small font-semibold text-ink">Break every</p>
                <Segmented label="Break every" value={style} onChange={pickStyle} options={STYLES} />
                <p className="text-faint" id="focus-rhythm-plan">
                  {style === 'flex'
                    ? `A chime at 50 min: a break, or keep going 10 or 25 more, your call each time. Past ${FS.LONG_ROUND_MIN}, each extra minute tends to give less: in a study of students' breaks, those who ran long sessions ended more tired.`
                    : block
                    ? `Rounds of this length until you finish. The block's ${blockMin} min is the plan's guess; your run ends when you say so.`
                    : 'Rounds of this length until you finish.'}
                </p>
              </div>
              <div className="grid gap-2 text-caption text-muted">
                <p className="text-small font-semibold text-ink">Break length</p>
                <Segmented label="Break length" value={breakPick} onChange={setBreakPick} options={BREAKS} />
                <p className="text-faint" id="focus-break-plan">
                  {(() => { const r = FS.FOCUS_STYLES[style]; const short = FS.breakMinutes(style, 1, brkPrefs); const long = FS.breakMinutes(style, r.longEvery, brkPrefs);
                    const low = brkPrefs.tired || brkPrefs.energy <= 2 ? ' (half as long again today: low energy)' : '';
                    if (style === 'flex') return `${short} min after a round, ${FS.breakMinutes(style, 1, brkPrefs, r.longAfter)} min after one of ${r.longAfter} min or more${low}. Breaks of 10 minutes or less helped energy but not performance.`;
                    return style === 'whole' ? `A ${short}-minute break when you stop.` : `${short} min after a round, ${long} min after every ${r.longEvery === 3 ? 'third' : r.longEvery === 4 ? 'fourth' : r.longEvery + 'th'}${low}.`; })()}
                </p>
              </div>
              {fs.phase === 'focus' && (
                <div className="grid gap-2">
                  <p className="text-small font-semibold text-ink">This round</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Segmented label="Length" value={PRESETS.includes(fs.lengthMin) ? fs.lengthMin : (undefined as unknown as number)} onChange={act.setLen} options={PRESETS.map((m) => ({ value: m, label: `${m} min` }))} />
                    <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (Number(custom) > 0) act.setLen(Number(custom)); setCustom(''); }}>
                      <Input aria-label="Custom minutes" inputMode="numeric" placeholder="min" value={custom} onChange={(e) => setCustom(e.target.value.replace(/\D/g, ''))} className="!h-8 !w-16 !px-2 text-small" />
                      <Button size="sm" type="submit" variant="quiet">Set</Button>
                    </form>
                  </div>
                </div>
              )}
              {alertsNote}
            </div>

            <div hidden={panel !== 'notes'} className="grid gap-2">
              <Textarea id="focus-scratchpad" aria-label="Scratchpad" rows={10} value={note} placeholder="Thoughts, questions for the TA, things to look up…"
                onChange={(e) => { setNote(e.target.value); writeDeviceNote(noteKey, e.target.value); }} />
              <p className="text-caption text-faint">Kept on this device, one pad per block.</p>
            </div>
          </div>
        </aside>
      </div>

      {pipMount && createPortal(<MiniTimer view={view} onToggle={() => actRef.current.toggle()} onBreak={breakOrBack} onPlus={() => actRef.current.plus(5)} />, pipMount)}

      <WorkChooser open={choosing} options={options} current={target} courses={p.courses} onClose={() => setChoosing(false)} onChoose={pickToBook}
        onNew={() => { setChoosing(false); setAdHoc(true); }} />

      <Sheet open={adHoc} onClose={() => setAdHoc(false)} title="Something new" id="focus-adhoc"
        footer={<><Button variant="quiet" onClick={() => setAdHoc(false)}>Cancel</Button>
          <Button variant="primary" id="focus-adhoc-start" onClick={() => {
            const title = ahTitle.trim() || 'Study';
            setAdHoc(false);
            pickToBook({ key: 'new:' + title + ':' + (ahCourse || ''), kind: 'task', section: 'due', title, path: null, courseCode: ahCourse || null, dueMs: null, dueLabel: null, progressLabel: null, taskId: null });
          }}>Start</Button></>}>
        <div className="grid gap-3">
          <Field label="What"><Input value={ahTitle} onChange={(e) => setAhTitle(e.target.value)} /></Field>
          <Field label="Course">
            <Select value={ahCourse} onChange={(e) => setAhCourse(e.target.value)}>
              <option value="">No course</option>
              {p.courses.map((c) => <option key={c.id} value={c.code}>{c.code} {c.name}</option>)}
            </Select>
          </Field>
          <p className="text-small text-muted">Timed and counted on its course. To plan it for later, add it as work.</p>
        </div>
      </Sheet>
    </div>
  );
};

/* ── "What are you working on?" ─────────────────────────────────────────── */

const SECTION_TITLES: Record<string, string> = { now: 'Today', due: 'Due soon', passport: 'From your course passports' };

/* ── "What are you working on?", in categories (2026-09-28: "what I'm working on should be a nicer menu, with
   categories", "better show of progress in the task and sub task") ── Three views: Today (the plan's blocks), Due soon
   (planner work by date) and By course (everything of each course, its work and its passport items, in the course's
   colour). Each row has a bar for how far it is. A search looks through all of it. */
type ChooserTab = 'missed' | 'today' | 'due' | 'course';

function WorkRow({ o, on, onChoose, course }: { o: WorkOption; on: boolean; onChoose: (o: WorkOption) => void; course?: Course }) {
  const overdue = !!(o.dueLabel && o.dueLabel.startsWith('overdue'));
  return (
    <li>
      <button type="button" onClick={() => onChoose(o)} data-work={o.key}
        className={`grid w-full gap-1 rounded-control border px-3 py-2 text-left cursor-pointer hover:bg-sunk ${on ? 'border-ink' : 'border-rule'} ${overdue ? 'border-l-4 border-l-attention' : ''}`}>
        <span className="flex items-baseline justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2">
            {course && <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: course.color }} aria-hidden="true" />}
            <span className="truncate text-small font-medium text-ink">{o.title}</span>
          </span>
          <span className={`shrink-0 text-caption tabular ${overdue ? 'text-attention' : 'text-muted'}`}>{o.dueLabel || ''}</span>
        </span>
        {typeof o.fraction === 'number' && (
          <span className="flex items-center gap-2" data-work-progress={Math.round(o.fraction * 100)}>
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-sunk"><span className="block h-1 rounded-full bg-ink" style={{ width: `${Math.round(o.fraction * 100)}%` }} /></span>
            <span className="shrink-0 text-caption text-muted tabular">{Math.round(o.fraction * 100)}%</span>
          </span>
        )}
        <span className="truncate text-caption text-muted">
          {[course ? courseName(course) : o.courseCode, o.path, o.progressLabel, o.kind === 'task' && o.passport ? 'in its passport too' : null].filter(Boolean).join(' · ')}
        </span>
      </button>
    </li>
  );
}

function WorkChooser({ open, options, current, onClose, onChoose, onNew, courses }: {
  open: boolean; options: WorkOption[]; current: WorkOption | null;
  onClose: () => void; onChoose: (o: WorkOption | null) => void; onNew: () => void; courses: Course[];
}) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<ChooserTab>('today');
  const hasToday = options.some((o) => o.section === 'now');
  const missed = useCatchUp(open);
  const hasMissed = !!missed.rows && missed.rows.length > 0;
  useEffect(() => { if (open) { setQ(''); setTab(hasToday ? 'today' : 'due'); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a day with no blocks: what you missed or skipped comes first, once they are known */
  const [seenMissed, setSeenMissed] = useState(false);
  useEffect(() => { if (!open) setSeenMissed(false); else if (hasMissed && !seenMissed) { setSeenMissed(true); if (!hasToday) setTab('missed'); } }, [open, hasMissed]); // eslint-disable-line react-hooks/exhaustive-deps
  const courseOfCode = (code: string | null) => (code ? courses.find((c) => c.code === code || c.code.toUpperCase() === String(code).toUpperCase()) : undefined);
  const row = (o: WorkOption) => <WorkRow key={o.key} o={o} on={!!current && current.key === o.key} onChoose={onChoose} course={courseOfCode(o.courseCode)} />;
  const searching = !!q.trim();
  const shown = options.filter((o) => !searching || matchWork(o, q));
  // by course: every course's planner work and passport items, the course's own name as the heading
  const byCourse = useMemo(() => {
    const groups: Record<string, WorkOption[]> = {};
    options.filter((o) => o.section !== 'now').forEach((o) => { const k = o.courseCode || 'Other'; (groups[k] = groups[k] || []).push(o); });
    return Object.keys(groups).sort().map((k) => ({ code: k, course: courseOfCode(k), items: groups[k] }));
  }, [options, courses]); // eslint-disable-line react-hooks/exhaustive-deps
  const [openCourse, setOpenCourse] = useState<string | null>(null);
  return (
    <Sheet open={open} onClose={onClose} id="focus-chooser" title="What are you working on?" subtitle="Pick it, and the time you focus is counted on it."
      footer={<div className="flex flex-wrap justify-between gap-2">
        <Button variant="quiet" onClick={() => onChoose(null)}>Free focus, nothing picked</Button>
        <Button icon={<Plus className="h-4 w-4" />} onClick={onNew}>Start something new</Button>
      </div>}>
      <div className="grid gap-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-faint" />
          <Input autoFocus aria-label="Search your work" placeholder="Search: lab 1, chapter 4, matris…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" id="focus-chooser-search" />
        </div>
        {!searching && (
          <Segmented label="Show" value={tab} onChange={setTab}
            options={[...(hasMissed || missed.failed ? [{ value: 'missed' as ChooserTab, label: hasMissed ? `Catch up (${missed.rows!.length})` : 'Catch up' }] : []), ...(hasToday ? [{ value: 'today' as ChooserTab, label: 'Today' }] : []), { value: 'due' as ChooserTab, label: 'Due soon' }, { value: 'course' as ChooserTab, label: 'By course' }]} />
        )}
        {searching ? (
          (['now', 'due', 'passport'] as const).map((sec) => ({ sec, items: shown.filter((o) => o.section === sec) })).filter((x) => x.items.length).map(({ sec, items }) => (
            <section key={sec} className="grid gap-1.5" data-section={sec}>
              <h3 className="text-caption font-medium text-muted">{SECTION_TITLES[sec]}</h3>
              <ul className="grid gap-1">{items.slice(0, 50).map(row)}</ul>
            </section>
          ))
        ) : tab === 'missed' ? (
          <section className="grid gap-1.5" data-section="missed">
            <h3 className="text-caption font-medium text-muted">Catch up</h3>
            <CatchUp rows={missed.rows} failed={missed.failed} courses={courses} onSeen={missed.remove} onChanged={missed.reload} />
          </section>
        ) : tab === 'today' ? (
          <section className="grid gap-1.5" data-section="now"><ul className="grid gap-1">{options.filter((o) => o.section === 'now').map(row)}</ul></section>
        ) : tab === 'due' ? (
          <section className="grid gap-1.5" data-section="due">
            <ul className="grid gap-1">{options.filter((o) => o.section === 'due').slice(0, 30).map(row)}</ul>
          </section>
        ) : (
          <div className="grid gap-2" data-section="course">
            {byCourse.map((g) => {
              const isOpen = openCourse === g.code;
              const fr = g.items.map((o) => o.fraction).filter((x): x is number => typeof x === 'number');
              const avg = fr.length ? fr.reduce((a, b) => a + b, 0) / fr.length : null;
              return (
                <section key={g.code} className="grid gap-1.5 border-t border-rule pt-2" data-course-group={g.code}>
                  <button type="button" onClick={() => setOpenCourse(isOpen ? null : g.code)} aria-expanded={isOpen}
                    className="flex items-center justify-between gap-3 rounded-control px-1 py-1 text-left cursor-pointer hover:bg-sunk">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: g.course?.color || 'var(--sf-faint)' }} aria-hidden="true" />
                      <span className="truncate text-small font-semibold text-ink">{g.course ? courseName(g.course) : g.code}</span>
                      <span className="shrink-0 text-caption text-muted">{g.items.length} item{g.items.length === 1 ? '' : 's'}{avg !== null ? ` · ${Math.round(avg * 100)}% on average` : ''}</span>
                    </span>
                    {isOpen ? <ChevronDown className="h-4 w-4 text-muted" /> : <ChevronRight className="h-4 w-4 text-muted" />}
                  </button>
                  {isOpen && <ul className="grid gap-1">{g.items.map(row)}</ul>}
                </section>
              );
            })}
          </div>
        )}
        {searching && shown.length === 0 && <p className="text-small text-muted">Nothing matches. “Start something new” puts a block on your plan.</p>}
      </div>
    </Sheet>
  );
}

/* ── a passport item in Focus: its parts to tick, the time on it, the study chat's report ─────────── */


function findPair(entry: PassportEntry | undefined, id: string): { n: PNode; v: PView } | null {
  if (!entry) return null;
  let hit: { n: PNode; v: PView } | null = null;
  const walk = (n: PNode, v: PView) => { if (n.id === id) hit = { n, v }; n.children.forEach((c, i) => walk(c, v.children[i])); };
  walk(entry.passport, entry.view);
  return hit;
}

/* A passport item in Focus: what it takes (its parts, nested, to tick and to focus on one by one), and the study chat
   told what was done: the same "Update with AI" as everywhere, asked from a session (passportUpdate.ts). */
function PassportFocus({ refId, passports, onChanged, onFocusPart, courseLabel }: {
  refId: { courseId: string; nodeId: string }; passports: PassportEntry[]; onChanged: () => void;
  onFocusPart: (nodeId: string) => void; courseLabel: string;
}) {
  const entry = passports.find((x) => x.courseId === refId.courseId);
  const pair = findPair(entry, refId.nodeId);
  if (!pair) return <p className="text-small text-muted">Loading the passport item…</p>;
  return (
    <div className="grid gap-3" id="focus-passport">
      <WorkTree courseId={refId.courseId} node={pair.n} view={pair.v} onChanged={onChanged} onFocus={onFocusPart} idPrefix="f" ownOnly courseNames={entry ? namesOf(entry.passport) : undefined} />
      <AiUpdatePanel courseId={refId.courseId} node={pair.n} courseLabel={courseLabel} onChanged={onChanged} working id="focus-pp-update" />
    </div>
  );
}
