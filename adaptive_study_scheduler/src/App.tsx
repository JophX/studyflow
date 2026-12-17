import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CalendarItem, Course, DailyCapacityMode, NavigationTab, StudyBlock, TaskItem } from './types';
import { AppHeader, PACES } from './components/shell/AppHeader';
import { fmtDuration } from './services/duration';
import { BottomNav } from './components/shell/BottomNav';
import { TodayView } from './components/today/TodayView';
import { BlockSheet } from './components/today/BlockSheet';
import { harnessPurpose } from './services/harnessLink';
import { WeekView } from './components/week/WeekView';
import { WorkView } from './components/work/WorkView';
import { CoursesView } from './components/courses/CoursesView';
import { SettingsView } from './components/settings/SettingsView';
import { FocusReport } from './components/focus/FocusReport';
import type { FocusDayShape } from './types';
import { FocusView } from './components/focus/FocusView';
import { AddSheet, AddTab } from './components/add/AddSheet';
import { CatchUpSheet } from './components/focus/CatchUp';
import { TriageInboxModal } from './components/TriageInboxModal';
import { ToastProvider, useToast, useUndoLast } from './components/kit/Toast';
import { Button } from './components/kit/Button';
import { WideContext } from './components/kit/Surface';
import { pendingCount } from './services/triageInbox';
import { callServer, callServerDurable, serverError, rebalanceBackendSchedule, fetchCockpitState, listTriageBackend, readCached, saveSystemSettingsBackend, writesPending, planHeld } from './services/backendBridge';
import { cacheStats } from './services/readCache';
import { outboxItems, outboxSize, subscribeOutbox, type OutItem } from './services/outbox';
/* Imported for its side effect as much as its API: the module attaches the singleton to
   `window.__STUDYFLOW_RECORDER__` on evaluation, so the trace exists before any other module wants it. */
import { flightRecorder } from './services/flightRecorder';
import { hydrateFromCockpit, CoursePolicyRhythm, toQuantity, hasUnplannedWork } from './services/cockpitMapper';
import { timetableStale, type TimetableSync } from './services/timetableHealth';
import { useRebalanceQueue, type RebalanceArgs } from './hooks/useRebalanceQueue';
import { DEFAULT_ENERGY_CAP_HOURS, PACE_ENERGY, energyCapsFromSettings, paceDayChunks, paceDayMinutes } from './services/pace';
import type { ServerPace } from './services/pace';
import { DEFAULT_LIMITS, LoadLimits, limitsFromSettings } from './services/weekModel';
import { DEFAULT_PRIORS, EventSpec, Priors, SessionPrefill, WorkSpec, priorsFromSettings, busySpans, clashAt, nearestFreeOnDay } from './services/addModel';
import type { PlanUpdate } from './services/planImport';
import { Outcome, send } from './services/commands';
import type { TimelineEntry } from './services/todayModel';
import { restoreLive, type FocusLog, type LiveFocus } from './services/focusSession';
import { toFitView, type FitOutlook } from './services/fitModel';
import { crunchNamer } from './services/crunchModel';
import { courseName } from './components/kit/Tags';
import { FitPlanSheet } from './components/today/FitPlanSheet';
import { reqKeyOf } from './services/workModel';
import { LiveFocusBar } from './components/focus/LiveFocusBar';
import { StudyNowChip } from './components/StudyNowChip';
import { useStudyNow } from './services/studyNow';
import { LivePopoutKeeper } from './components/focus/LivePopoutKeeper';
import { AiSheet } from './components/ai/AiSheet';
import { ProgressView } from './components/progress/ProgressView';
import { readDeviceNote, writeDeviceNote } from './services/deviceNotes';
import { GroupsSheet } from './components/week/GroupsSheet';
import { ToolsSheet } from './components/settings/ToolsSheet';
import { readLastPlan, saveLastPlan, planAgeWords } from './services/lastPlan';
import { useActivity } from './hooks/useActivity';
import { ActivityBar } from './components/shell/ActivityBar';
import { BootSkeleton } from './components/shell/BootSkeleton';
import { diffPlan, changeMarks, whenWords } from './services/planDiff';
import type { PlanChanges } from './components/today/PlanChangesNote';
import { tickNews } from './services/momentum';
import { buildPalette, type PaletteItem, type PaletteAction } from './services/palette';
import { addDays, buildTimeline, isSleepEntry, blockTitle, prepClassOf, dayBounds, courseOf } from './services/todayModel';
import { hold, confirmHeld, letGo, settleHeld, layOver, moment, confirmIfSame, releaseHeld, type HoldToken } from './services/heldEdits';
import { CommandPalette } from './components/shell/CommandPalette';
import { KeysSheet } from './components/shell/KeysSheet';
import { useShortcuts } from './hooks/useShortcuts';
import { replyError } from './services/commands';
import { useAiAdvanced } from './services/aiAdvanced';

/* The app shell (Era 3). Four places (Today, Week, Work, Courses) and Settings; one overlay at a time; every change
   through one command path (services/commands.ts) whose reply decides the toast, with an Undo that sends the
   opposite command.

   What the browser keeps is only how the app looks: the theme and the layout width. The plan, the pace, the settings
   and the course rules live on the server and are read back on every load, so a second browser shows the same app.
   The keys earlier versions kept in this browser (a local copy of the settings, event types, course rules, overrides,
   a local pace) are removed on load: they described a second, local planner that no longer exists. */

const THEME_KEY = 'studyflow_dark_v3';
const WIDTH_KEY = 'studyflow_full_width_v3';
const RETIRED_KEYS = [
  'studyflow_courses_v4', 'studyflow_items_v4', 'studyflow_tasks_v4', 'studyflow_blocks_v4', 'studyflow_settings_v4',
  'studyflow_containers_v4', 'studyflow_noted_events_v2', 'studyflow_protocol_logs_v2', 'studyflow_capacity_v4',
  'studyflow_catchup_v4', 'studyflow_instance_overrides_v1', 'studyflow_deep_work_v1', 'studyflow_advanced_mode',
  /* not removed, though nothing reads them now: studyflow_event_types_v1, studyflow_course_rules_v1,
     studyflow_learned_mappings_v1 (the old studio's browser-only drafts; groups now live on the server) */
];

const readFlag = (key: string, fallback: boolean): boolean => {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === 'true'; } catch { return fallback; }
};
const writeFlag = (key: string, v: boolean) => { try { localStorage.setItem(key, String(v)); } catch { /* cosmetic */ } };

export default function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}

type Overlay =
  | { kind: 'add'; tab?: AddTab; prefill?: SessionPrefill; reply?: string }
  | { kind: 'ai'; courseId?: string | null }
  | { kind: 'entry'; entry: TimelineEntry }
  | { kind: 'triage' }
  | { kind: 'catchup' }
  | { kind: 'groups' }
  | { kind: 'tools' }
  | { kind: 'fit' }
  | { kind: 'palette' }
  | { kind: 'keys' }
  | { kind: 'focus_report' }
  | null;

function Shell() {
  const aiAdv = useAiAdvanced();
  const toast = useToast();
  const undoLast = useUndoLast();
  /* a small physical answer on a phone (Q63): a tick, and the day finished; nothing where vibration is not allowed */
  const buzz = (pattern: number | number[]) => { try { (navigator as any).vibrate?.(pattern); } catch { /* not allowed here */ } };

  // ── how the app looks (the only browser-kept state) ──
  const [darkMode, setDarkMode] = useState(() => readFlag(THEME_KEY, typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches));
  const [wide, setWide] = useState(() => readFlag(WIDTH_KEY, false));
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    writeFlag(THEME_KEY, darkMode);
  }, [darkMode]);
  useEffect(() => { writeFlag(WIDTH_KEY, wide); }, [wide]);
  useEffect(() => { try { RETIRED_KEYS.forEach((k) => localStorage.removeItem(k)); } catch { /* storage off */ } }, []);

  // ── where you are ──
  const [tab, setTabRaw] = useState<NavigationTab>('today');
  const [todayOffset, setTodayOffset] = useState(0);
  const [todayNonce, setTodayNonce] = useState(0);
  const openDay = (offset: number) => { setTodayOffset(offset); setTodayNonce((n) => n + 1); setTabRaw('today'); window.scrollTo?.(0, 0); };
  /* Progress re-reads get_progress when this changes: after every replan and every write that credits study. */
  const [progressKey, setProgressKey] = useState(0);
  const setTab = (t: NavigationTab) => { if (t !== 'today') setTodayOffset(0); setTabRaw(t); window.scrollTo?.(0, 0); };
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [focus, setFocusRaw] = useState<{ blockId?: string; pick?: string; resume?: boolean; checkin?: boolean; choose?: boolean } | null>(null);
  /* A Focus session left running (SF4): read from this device whenever Focus closes, so Today can offer to resume it. */
  const [liveFocus, setLiveFocus] = useState<LiveFocus | null>(() => restoreLive(readDeviceNote('focus_live'), Date.now()));
  const studyNow = useStudyNow();
  const setFocus = (f: { blockId?: string; pick?: string; resume?: boolean; checkin?: boolean; choose?: boolean } | null) => {
    /* Focus opened with no block or work in mind (the header timer) while a session is running goes back into that
       session: it used to start a fresh clock and overwrite the running one (2026-09-30, "resets the timer"). */
    // ("Work on something else" asks for the picker: it does not fall back into the running session)
    if (f && !f.blockId && !f.pick && !f.resume && !f.choose) {
      const l = restoreLive(readDeviceNote('focus_live'), Date.now());
      if (l) f = { blockId: l.blockId || undefined, pick: l.blockId ? undefined : (l.key || undefined), resume: true };
    }
    setFocusRaw(f);
    if (!f) setLiveFocus(restoreLive(readDeviceNote('focus_live'), Date.now()));
  };
  const resumeFocus = (checkin: boolean) => {
    const l = restoreLive(readDeviceNote('focus_live'), Date.now());
    if (!l) { setLiveFocus(null); return; }
    setFocus({ blockId: l.blockId || undefined, pick: l.blockId ? undefined : (l.key || undefined), resume: true, checkin });
  };

  // ── the plan, from the server ──
  const [courses, setCourses] = useState<Course[]>([]);
  const [calendarItems, setCalendarItems] = useState<CalendarItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [studyBlocks, setStudyBlocks] = useState<StudyBlock[]>([]);
  const [pace, setPace] = useState<DailyCapacityMode>('standard');
  // what a day holds at each pace, on every day it is in force (get_cockpit_state.pace, Q103)
  const [serverPace, setServerPace] = useState<ServerPace | null>(null);
  const [outlook, setOutlook] = useState<any>(null);
  const [recap, setRecap] = useState<any>(null);
  const [clearedToday, setClearedToday] = useState<{ count: number; minutes: number; scope?: 'work' | 'all' } | null>(null);
  // what was really studied today (Q78): the study log by course, from the cockpit, plus this device's Focus since it was read
  const [studiedToday, setStudiedToday] = useState<{ total: number; byCourse: Record<string, number> } | null>(null);
  // each day's shape for focus (Q128, the cockpit's focusDays): the reset, hard, steady and light time, the last caffeine
  const [focusDays, setFocusDays] = useState<FocusDayShape[]>([]);
  const [bootFailed, setBootFailed] = useState<string | null>(null);
  const coursesRef = useRef<Course[]>([]);
  useEffect(() => { coursesRef.current = courses; }, [courses]);
  /* The per-course policies the engine schedules from, read before hydrating so the course list carries them. A ref,
     because the hydrate calls are async callbacks that would otherwise close over the first, empty value. */
  const coursePoliciesRef = useRef<Record<string, CoursePolicyRhythm>>({});
  /* Course ids with a delete in flight: every hydrate leaves them out, or a reply that still carries the course (the
     delete takes seconds) would bring its card back (courseRemovalFlow). */
  const inFlightRemovalsRef = useRef<Set<string>>(new Set<string>());

  /* WHERE THE PLAN ON SCREEN CAME FROM (Q56): nothing yet, this device's last copy, the copy the page carried (the server's
     cache), or a live read. Until it is live the header says it is updating. */
  const [planSource, setPlanSource] = useState<'none' | 'device' | 'server' | 'live'>('none');
  const [planAt, setPlanAt] = useState<number | null>(null);

  /* WHAT THE PLANNER CHANGED (Q57): the blocks on screen before a replan (or the plan this device last saw, on open), to
     say what moved once the new plan lands. */
  const studyBlocksRef = useRef<StudyBlock[]>([]);
  // read once (a lazy initial value: useRef(readLastPlan()) would parse the stored plan on every render)
  const [bootPrev] = useState(() => readLastPlan());
  const bootPrevPlan = useRef(bootPrev);
  const [planChanges, setPlanChanges] = useState<PlanChanges | null>(null);
  const notePlanChanges = (before: StudyBlock[], after: StudyBlock[] | undefined, since: number | null) => {
    if (!after) return;
    const d = diffPlan(before, after, Date.now());
    if (d.count > 0) setPlanChanges({ at: Date.now(), since, diff: d });
  };
  // said for half an hour, then it is simply the plan
  useEffect(() => {
    if (!planChanges) return;
    const t = setTimeout(() => setPlanChanges((c) => (c && c.at === planChanges.at ? null : c)), 30 * 60000);
    return () => clearTimeout(t);
  }, [planChanges]);

  /* `askedAt`: the moment the plan was asked for (heldEdits.moment). A change this device made that the server had not
     confirmed by then is laid over the plan, so a late reply never draws it away (Q64). Unknown: everything held is. */
  /* the newest planner run any reply has shown and the open work it came with (Q102): a replan asked for only because of
     work the plan had not seen stands down when, by the time it is due, something else has planned it (the timetable
     read at open runs the planner itself) */
  const planSeen = useRef<{ ran: number; open: any[] }>({ ran: 0, open: [] });
  const hydrate = (cockpit: any, opts: { pace?: boolean; askedAt?: number } = {}) => {
    const ranAt = Number(cockpit && cockpit.lastEngineRunMs) || 0;
    if (ranAt) planSeen.current = { ran: Math.max(planSeen.current.ran, ranAt), open: (cockpit && cockpit.openTasks) || planSeen.current.open };
    const h = hydrateFromCockpit(cockpit, coursesRef.current, coursePoliciesRef.current, inFlightRemovalsRef.current);
    settleHeld(opts.askedAt ?? null);
    if (h.studyBlocks) h.studyBlocks = layOver('block', h.studyBlocks);
    if (h.tasks) h.tasks = layOver('task', h.tasks);
    if (h.calendarItems) h.calendarItems = layOver('item', h.calendarItems);
    if (h.courses && h.courses.length > 0) setCourses(h.courses);
    if (h.calendarItems) setCalendarItems(h.calendarItems);
    if (h.tasks) setTasks(h.tasks);
    if (h.studyBlocks) { setStudyBlocks(h.studyBlocks); studyBlocksRef.current = h.studyBlocks; }
    if (cockpit && 'recap' in cockpit) setRecap(cockpit.recap || null);
    if (cockpit && 'clearedToday' in cockpit) setClearedToday(cockpit.clearedToday || null);
    if (cockpit && 'studiedToday' in cockpit) {
      // a copy kept from another day (the device's last plan) is not today's
      const st = cockpit.studiedToday, d0 = new Date(); d0.setHours(0, 0, 0, 0);
      setStudiedToday(st && Number(st.dayMs) === d0.getTime() ? { total: Number(st.total) || 0, byCourse: st.byCourse || {} } : { total: 0, byCourse: {} });
    }
    if (h.deficitTelemetry && 'outlook' in h.deficitTelemetry) setOutlook((h.deficitTelemetry as any).outlook || null);
    if (h.focusDays) setFocusDays(h.focusDays);
    if (opts.pace !== false && h.dailyCapacity) setPace(h.dailyCapacity);
    if (cockpit && cockpit.pace && typeof cockpit.pace === 'object') setServerPace(cockpit.pace as ServerPace);
    return h;
  };
  /* WORK THE PLAN HAS NEVER SEEN (Q102, 2026-10-08). On production an AI answer made Assignment 3's steps tasks at 14:09,
     the planner had last run at 14:06, and nothing ran it again: a passport write only re-read the plan, and the planner
     runs on its own once a day (07:00). The steps due that Friday had no time all evening. A live plan older than some
     open work (a task created after the planner last ran) is replanned once, by the same quiet replan as any change;
     once per plan stamp, so a replan that cannot run is never asked for again and again. */
  const replanRef = useRef<(args?: RebalanceArgs, why?: 'change' | 'unseen') => void>(() => {});
  const unseenTried = useRef(0);
  /** A plan straight from the server: drawn, kept on this device for the next open, and marked live. What it changed
      against the blocks on screen is said (Q57). */
  const hydrateLive = (cockpit: any, opts: { pace?: boolean; askedAt?: number } = {}) => {
    const before = studyBlocksRef.current;
    const h = hydrate(cockpit, opts);
    setPlanSource('live');
    setPlanAt(Date.now());
    saveLastPlan(cockpit);
    if (before.length) notePlanChanges(before, h.studyBlocks, null);
    const ran = Number(cockpit && cockpit.lastEngineRunMs) || 0;
    if (ran && unseenTried.current !== ran && hasUnplannedWork(cockpit)) { unseenTried.current = ran; replanRef.current({}, 'unseen'); }
    return h;
  };

  /* A write made outside App's own commands (the Passport, the attention strip, the Triage inbox, a course edit) can
     change the tasks App holds: the server syncs a passport item to its task. App re-reads the cockpit shortly after
     such a write, so Work never shows the old date (2026-09-27: closing a Passport sheet left Work stale). Debounced:
     a burst of edits costs one read. App's own commands replan and hydrate already.
     A write that changes what is planned (Q102): an AI answer, a part ticked or split, a date or hours on the passport,
     an attention answer, a course's policy. Those also replan, by the quiet replan (Q89): once, after the burst. */
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const OWN_REFRESH = /^(passport_|attention_|resolve_triage|exam_answer|link_course_code|update_course_policy|reset_course_policy|log_focus_session|moment_choose)/;
    const CHANGES_THE_PLAN = /^(passport_|attention_|link_course_code|update_course_policy|reset_course_policy)/;
    const onWrote = (e: Event) => {
      const action = String((e as CustomEvent).detail?.action || '');
      if (!OWN_REFRESH.test(action)) return;
      /* a change that replans needs no re-read of its own (S11): the replan's reply carries the fresh plan (X9), and the
         35-day read (~8 s) ran beside it for nothing */
      if (CHANGES_THE_PLAN.test(action)) { replanRef.current(); return; }
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      const reread = () => {
        // a sheet still being edited re-reads once, when it closes (backendBridge.holdPlan)
        if (planHeld()) { refreshTimer.current = setTimeout(reread, 1500); return; }
        const askedAt = moment();
        fetchCockpitState().then((res) => { const c = res && res.state ? res.state : res; if (c && (c.status === 'success' || c.dayStream)) hydrateLive(c, { pace: false, askedAt }); setProgressKey((k) => k + 1); }).catch(() => { /* next refresh */ });
      };
      refreshTimer.current = setTimeout(reread, 900);
    };
    window.addEventListener('studyflow:wrote', onWrote);
    return () => window.removeEventListener('studyflow:wrote', onWrote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── the planner's own settings: daily caps per pace, load limits, hours assumed for new work ──
  const [energyCaps, setEnergyCaps] = useState<Record<number, number>>(DEFAULT_ENERGY_CAP_HOURS);
  const [allIn, setAllIn] = useState(false);
  /* the daily limit without All-in: "Maximum chunks per day" x the chunk (Q93). A pace plans no more than this, and it is
     what the paces say while All-in is on (they apply once it is off); the outlook's limit is All-in's own then. */
  const [usualLimitMin, setUsualLimitMin] = useState<number | null>(null);
  const [lim, setLim] = useState<LoadLimits>(DEFAULT_LIMITS);
  const [priors, setPriors] = useState<Priors>(DEFAULT_PRIORS);
  const applySettings = (res: any) => {
    if (serverError(res)) return;
    setEnergyCaps(energyCapsFromSettings(res));
    // All-in mode (a setting): shown and switched from the pace menu
    try {
      const rowsAll = (res?.registry?.groups || []).flatMap((g: any) => g.params || []);
      const row = rowsAll.find((q: any) => q.key === 'ALL_IN_MODE');
      if (row) setAllIn((row.effectiveValue ?? row.current ?? row.def) === true);
      const num = (k: string) => { const q = rowsAll.find((x: any) => x.key === k); const v = q ? Number(q.current ?? q.effectiveValue ?? q.def) : NaN; return isFinite(v) && v > 0 ? v : null; };
      const maxChunks = num('MAX_CHUNKS_PER_DAY'), chunkMin = num('CHUNK_DURATION_MIN');
      setUsualLimitMin(maxChunks && chunkMin ? maxChunks * chunkMin : null);
    } catch { /* the menu simply shows it off */ }
    setLim(limitsFromSettings(res));
    setPriors(priorsFromSettings(res));
  };
  const loadSettings = () => readCached('get_system_settings', {}, applySettings).then(applySettings)
    .catch(() => { /* shipped defaults stay until a read answers */ });
  useEffect(() => { loadSettings(); }, []);
  /* The pace in force on every day (Q103): the server's, else the pill's (Rest is today only, so it reads Standard). The
     Week's limits are that pace's blocks; a Push day aims for all of them. */
  const standingPace: DailyCapacityMode = serverPace ? (serverPace.mode === 'push' ? 'deep' : serverPace.mode) : (pace === 'off' ? 'standard' : pace);
  const paceLim = useMemo<LoadLimits>(() => {
    const n = paceDayChunks(standingPace, energyCaps, serverPace, lim.chunkMin, lim.maxChunks);
    return { ...lim, maxChunks: n, baselineChunks: standingPace === 'deep' ? n : Math.min(lim.baselineChunks, n) };
  }, [lim, standingPace, energyCaps, serverPace]);

  // ── catch-up owed (the server's debt ledger) and items to sort ──
  const [catchUpMinutes, setCatchUpMinutes] = useState(0);
  const [catchUpCourses, setCatchUpCourses] = useState<{ course: string; minutes: number; kinds: Record<string, number>; items?: { key: string; minutes: number; kind: string; quiet?: boolean; reason?: string | null; at?: string | null }[]; quietMin?: number }[]>([]);
  const refreshCatchUp = async () => {
    try {
      const apply = (res: any) => {
        if (res && res.status === 'success') {
          // the chip and Today's callout leave out skipped lectures (quiet: owed, listed in the panel, never pressed)
          setCatchUpMinutes(Math.max(0, Math.round((res.totalMin || 0) - (res.quietMin || 0))));
          setCatchUpCourses(Array.isArray(res.courses) ? res.courses : []);
        }
      };
      apply(await readCached('get_catch_up', {}, apply));
    } catch { /* the chip stays as it was */ }
  };
  const [triageCount, setTriageCount] = useState(0);
  useEffect(() => {
    refreshCatchUp();
    const applyTriage = (res: any) => { if (res && res.status === 'success') setTriageCount(pendingCount(res)); };
    readCached('list_triage', { status: 'pending' }, applyTriage).then(applyTriage).catch(() => {});
  }, []);

  /* ── BOOT: paint from the cockpit the server inlined into the page, then read the live one ──
     `doGet` inlines the cockpit as window.INITIAL_COCKPIT_STATE; painting from it before the first frame removes the
     empty screen, and the network read below replaces it a moment later. */
  const bootHydrated = useRef(false);
  useLayoutEffect(() => {
    if (bootHydrated.current) return;
    bootHydrated.current = true;
    const injected = typeof window !== 'undefined' ? (window as any).INITIAL_COCKPIT_STATE : null;
    if (injected) {
      try { hydrate(injected); setPlanSource('server'); setPlanAt(Date.now()); return; } catch (e) { console.warn('[StudyFlow] could not paint from the inlined cockpit:', e); }
    }
    /* No copy in the page (the server had none cached, Q56): the plan this device last saw, drawn now and replaced by
       the live one in a few seconds. */
    const last = bootPrevPlan.current;
    if (last) {
      try { hydrate(last.cockpit); setPlanSource('device'); setPlanAt(last.at); } catch (e) { console.warn('[StudyFlow] could not paint from this device\'s last plan:', e); }
    }
  }, []);

  /* THE LIVE READ: ON OPEN, ON COMING BACK, AND AGAIN WHEN THERE WAS NO ANSWER (Q67, 2026-10-02).
     The plan was read once, when the page opened. On a phone the app stays open in its tab for hours: back at it in the
     afternoon, the student saw the morning's plan (the 07:15 run, the timetable read and every replan since were not
     on screen) and nothing said so. Now, back at the app after two minutes away, the plan is read again quietly, and
     what changed is said (PlanChangesNote). A read with no answer (no connection) keeps the plan on screen and says how
     old it is; it is read again by itself when the browser is online again, when the app comes back to the front, and
     on a timer that waits longer each time, and "Try now" reads at once. It said "Couldn't reach your planner, so this
     may be out of date. (NetworkError: Connection failure due to HTTP 0)" and its button reloaded the whole page. An
     answer that refuses (the server's own error) is said as one. */
  const [bootOffline, setBootOffline] = useState(false);
  const readLiveRef = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    let reading = false;
    let liveSeen = false;
    let failed = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let hiddenAt: number | null = null;
    flightRecorder.record('APP_BOOT', { hasInitialState: typeof window !== 'undefined' && !!(window as any).INITIAL_COCKPIT_STATE });
    const readLive = async () => {
      if (reading || !alive) return;
      reading = true;
      if (retry) { clearTimeout(retry); retry = null; }
      try {
        /* the course policies are read ALONGSIDE the plan, not after it (it added a whole round trip, ~2.6 s, before
           the live plan could be drawn); the last copy answers at once when there is one */
        const policies = readCached('get_course_policies', {}, (fresh) => { if (fresh && fresh.policies) coursePoliciesRef.current = fresh.policies; })
          .then((pol) => { if (pol && pol.policies) coursePoliciesRef.current = pol.policies; })
          .catch(() => { /* the cockpit's own course values are used */ });
        const askedAt = moment();
        const [res] = await Promise.all([fetchCockpitState(), policies]);
        if (!alive) return;
        const cockpit = res && res.state ? res.state : res;
        if (cockpit && (cockpit.status === 'success' || cockpit.dayStream || cockpit.openTasks)) {
          /* the first live plan: what changed since this device last saw the plan (an overnight run, a timetable read),
             not since the copy it may have just drawn from; later reads say what changed since the screen (hydrateLive) */
          const prev = liveSeen ? null : bootPrevPlan.current;
          const h = hydrateLive(cockpit, { askedAt });
          if (prev) {
            try {
              const pb = hydrateFromCockpit(prev.cockpit, coursesRef.current, coursePoliciesRef.current, inFlightRemovalsRef.current).studyBlocks || [];
              const d = diffPlan(pb, h.studyBlocks || [], Date.now());
              setPlanChanges(d.count > 0 ? { at: Date.now(), since: prev.at, diff: d } : null);
            } catch { /* nothing to compare */ }
          }
          if (liveSeen) { refreshCatchUp(); setProgressKey((k) => k + 1); }
          liveSeen = true;
          failed = false; tries = 0;
          setBootFailed(null); setBootOffline(false);
          catchUpTimetable();
        } else {
          failed = true;
          setBootFailed(serverError(cockpit) || 'The planner sent back nothing it could read.');
          setBootOffline(false);
        }
      } catch (err: any) {
        if (!alive) return;
        failed = true; tries++;
        setBootFailed(err?.message || 'No answer from the planner.');
        setBootOffline(true);
        retry = setTimeout(() => { void readLive(); }, Math.min(60000, 5000 * Math.pow(2, Math.min(4, tries - 1))));
      } finally {
        reading = false;
      }
    };
    readLiveRef.current = () => { void readLive(); };
    const onOnline = () => { if (failed) void readLive(); };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (failed || away >= 2 * 60000) void readLive();
    };
    /* LIVE REFRESH (studyflow-sync): while the tab is visible, ask the server for its data epoch every 30 s (data_epoch is
       a one-property read). The epoch every reply carries is already noted by the read cache, so a value different from
       the one held means the data moved elsewhere (the calendar, a trigger, another device); then the same readLive runs.
       Hidden tab: no polling (the return-after-2-minutes rule above covers it). Never a page reload. */
    const pollEpoch = async () => {
      if (!alive || reading || failed || document.visibilityState === 'hidden' || writesPending() > 0) return;
      const held = cacheStats().epoch;
      try {
        const res = await callServer('data_epoch');
        if (!alive || !res || typeof res.dataEpoch !== 'string') return;
        if (held !== null && res.dataEpoch !== held) void readLive();
      } catch { /* the next poll */ }
    };
    const epochTimer = setInterval(() => { void pollEpoch(); }, 30000);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    void readLive();
    return () => {
      alive = false;
      clearInterval(epochTimer);
      if (retry) clearTimeout(retry);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  /* ── REPLAN, one at a time (Queue-of-One, trailing edge) ──
     Silent on success unless asked (`announce`): a replan follows most changes, and its toast would replace the
     change's own toast and the Undo on it. A refused or failed replan is always said. */
  const replanSeq = useRef(0);
  const executeRebalance = async (args: RebalanceArgs) => {
    const seq = ++replanSeq.current;
    try {
      const askedAt = moment();
      const res = await rebalanceBackendSchedule({ ...(args.compact ? { compact: true } : {}) });
      if (seq !== replanSeq.current) return;
      /* THE REPLAN GAVE WAY TO A SAVE (S11): the server stopped it at a safe point so a change waiting for its lock could
         land; it runs again, quietly, once the line of writes is empty */
      if (res && res.yielded) replanRef.current({});
      if (res && res.status === 'success' && (res.state || res.calendarEvents)) {
        hydrateLive(res.state || res, { pace: false, askedAt });
        refreshCatchUp();
        setProgressKey((k) => k + 1);
        if (args.announce && !res.yielded) toast(args.compact ? 'Study blocks pulled into earlier free time.' : (res.summary && res.summary.words) || 'Plan updated.');
      } else {
        // a failed replan still returns the current state (X9): keep the screen drawn from it, and say why
        if (res && res.state) hydrate(res.state, { pace: false, askedAt });
        const err = serverError(res);
        if (err || args.announce) toast(err ? 'Replan did not run: ' + err : 'Plan refreshed.', err ? { tone: 'warn' } : {});
      }
    } catch (err: any) {
      if (seq === replanSeq.current) toast('Could not replan: ' + (err?.message || 'keeping the current plan.'), { tone: 'warn' });
    }
  };
  const { trigger: replanNow, isRebalancing } = useRebalanceQueue({ run: executeRebalance });
  /* ONE REPLAN AFTER A BURST OF CHANGES (Q89, 2026-10-06, the student: "Sometimes I'm waiting ten minutes if I've checked
     off too many things at once, and then it replans"). Every change asked for a replan at once. A replan takes 30-60 s
     on the server and stands in the same line as every write (the server's lock is one), so ticking five things done
     queued each next tick behind a whole replan: five replans, minutes of waiting. A replan now waits until the student
     has stopped for REPLAN_QUIET_MS and the line of writes is empty, and then runs once for all of them. One the student
     asked for (Replan, compact) runs at once. */
  const replanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replanArgs = useRef<RebalanceArgs>({});
  // the waiting replan was asked for only because the plan had not seen some work (Q102); any change makes it a change's
  const replanUnseenOnly = useRef(false);
  const REPLAN_QUIET_MS = 5000;
  const replan = (args: RebalanceArgs = {}, why: 'change' | 'unseen' = 'change') => {
    if (args.announce || args.compact) { replanNow(args); return; }
    replanUnseenOnly.current = why === 'unseen' && (replanUnseenOnly.current || !replanTimer.current);
    replanArgs.current = { ...replanArgs.current, ...args };
    if (replanTimer.current) clearTimeout(replanTimer.current);
    const fire = () => {
      if (writesPending() > 0 || planHeld()) { replanTimer.current = setTimeout(fire, 1500); return; }
      replanTimer.current = null;
      const onlyUnseen = replanUnseenOnly.current;
      replanUnseenOnly.current = false;
      if (onlyUnseen && !hasUnplannedWork({ lastEngineRunMs: planSeen.current.ran, openTasks: planSeen.current.open })) { replanArgs.current = {}; return; }
      const a = replanArgs.current; replanArgs.current = {};
      replanNow(a);
    };
    replanTimer.current = setTimeout(fire, REPLAN_QUIET_MS);
  };
  replanRef.current = replan;   // for the handlers set up once (a write elsewhere, work the plan has not seen)

  /** Report a command's outcome; its Undo runs the opposite and then replans (and whatever else `after` does).
      `early` draws the Undo at once, before the server has it (Q64), and returns what to do with that drawing once
      the server has answered: kept (true) or put back (false). */
  const report = (o: Outcome, after?: () => void, early?: () => ((kept: boolean) => void) | void) => {
    if (!o.ok) { toast(o.message, { tone: 'warn', duration: 8000 }); return; }
    toast(o.message, o.undo ? {
      undo: async () => {
        const settleEarly = early ? early() : undefined;
        let said: string;
        try { said = await o.undo!(); } catch (e) { if (settleEarly) settleEarly(false); throw e; }
        if (settleEarly) settleEarly(true);
        after?.();
        replan();
        return said;
      },
    } : {});
  };

  // ── commands ──
  /* A change drawn before the server has it is held over late replies (heldEdits.ts, Q64): show* draws it and holds it,
     the command's answer confirms it or lets it go, and a refused change is drawn back with the plain setters below. */
  const patchBlocks = (id: string, patch: Partial<StudyBlock>) => setStudyBlocks((prev) => {
    const next = prev.map((b) => (b.id === id ? { ...b, ...patch } : b));
    studyBlocksRef.current = next;
    return next;
  });
  const showBlock = (id: string, aspect: string, patch: Partial<StudyBlock>): HoldToken => {
    const tok = hold('block', id, aspect, patch as Record<string, unknown>);
    patchBlocks(id, patch);
    return tok;
  };
  const showTask = (id: string, aspect: string, patch: Partial<TaskItem>): HoldToken => {
    const tok = hold('task', id, aspect, patch as Record<string, unknown>);
    setTaskLocal(id, patch);
    return tok;
  };
  const showItem = (id: string, aspect: string, patch: Partial<CalendarItem>): HoldToken => {
    const tok = hold('item', id, aspect, patch as Record<string, unknown>);
    setCalendarItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
    return tok;
  };
  /** the command's answer for a held change: the server has it, or it was refused (the caller draws it back) */
  const settle = (tok: HoldToken | null, ok: boolean) => { if (tok) { if (ok) confirmHeld(tok); else letGo(tok); } };
  /** an Undo drawn at once: held while the opposite is sent, kept or drawn back by `back` when it is answered */
  const undoDrawn = (tok: HoldToken, back: () => void) => (kept: boolean) => { if (kept) confirmHeld(tok); else { letGo(tok); back(); } };
  const setBlockDoneLocal = (id: string, done: boolean) => patchBlocks(id, { isCompleted: done });
  const setReflectionLocal = (id: string, how: string | null) => patchBlocks(id, { reflection: how });

  /* A TICK SAYS WHAT IT BOUGHT, AT ONCE (Q58). It said "Marked done." after the server's ~3 s. Its opposite needs nothing
     from the reply, so the toast (with its Undo) is shown the moment the box is ticked, saying where the day stands; a
     block finished early offers to start the next one now; the tick that finishes the day says so, and the day gets its
     moment. A refused tick is put back and said. */
  const [dayDoneAt, setDayDoneAt] = useState<number | null>(null);

  /* NO TAP IS LOST (Q65). What waits in the outbox (outbox.ts) is held over every plan the server sends, from the first
     paint (a change kept on this device before a reload too), confirmed when it is sent, and put back, with a word, if
     the server refuses it then. The header says how many wait. Once the outbox is empty the plan is read again. */
  const heldOf = (it: { action: string; params: Record<string, unknown> }): [('block' | 'item'), string, string, Record<string, unknown>] | null => {
    const id = String(it.params.eventId || '');
    if (!id) return null;
    if (it.action === 'reflect_session' && typeof it.params.completed === 'boolean') return ['block', id, 'done', { isCompleted: it.params.completed }];
    if (it.action === 'reflect_session') { const r = String(it.params.reflection || ''); return ['block', id, 'reflection', { reflection: r === 'flow' || r === 'stuck' ? r : null }]; }
    if (it.action === 'mark_lecture' && typeof it.params.status === 'string') return ['item', id, 'status', { status: it.params.status }];
    return null;
  };
  useState(() => { outboxItems().forEach((it: OutItem) => { const h = heldOf(it); if (h) hold(h[0], h[1], h[2], h[3]); }); return null; });
  const [waitingCount, setWaitingCount] = useState(() => outboxSize());
  const keptSaid = useRef(false);
  /** said once while things wait: the header keeps the count */
  const sayKept = (reason?: string) => {
    if (keptSaid.current) return;
    keptSaid.current = true;
    toast(reason === 'busy' ? 'The planner is busy: not saved yet. Kept on this device and sent again shortly.'
      : 'No connection: kept on this device, and sent when the connection is back.', { duration: 6000 });
  };
  // what waited has all been sent (in this page or one before a reload): the plan is read again, with it in
  const waitingBefore = useRef(outboxSize());
  useEffect(() => subscribeOutbox(() => {
    const n = outboxSize();
    setWaitingCount(n);
    if (n === 0 && waitingBefore.current > 0) {
      keptSaid.current = false;
      const askedAt = moment();
      fetchCockpitState().then((res) => { const c = res && res.state ? res.state : res; if (c && (c.status === 'success' || c.dayStream)) { hydrateLive(c, { pace: false, askedAt }); setBootFailed(null); } }).catch(() => { /* the next read */ });
    }
    waitingBefore.current = n;
  }), []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onSent = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const h = heldOf(d);
      if (h) confirmIfSame(h[0], h[1], h[2], (p) => JSON.stringify(p) === JSON.stringify(h[3]));
    };
    const onRefused = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const h = heldOf(d);
      if (h) {
        releaseHeld(h[0], h[1], h[2]);
        if (h[0] === 'block' && h[2] === 'done') setBlockDoneLocal(h[1], !d.params.completed);
      }
      toast('A change that waited to be sent was refused: ' + (d.message || 'the planner said no.'), { tone: 'warn', duration: 8000 });
    };
    window.addEventListener('studyflow:outbox-sent', onSent);
    window.addEventListener('studyflow:outbox-refused', onRefused);
    return () => { window.removeEventListener('studyflow:outbox-sent', onSent); window.removeEventListener('studyflow:outbox-refused', onRefused); };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const onBlockDone = async (id: string, done: boolean) => {
    const news = done ? tickNews(studyBlocks, id, Date.now()) : null;
    const tok = showBlock(id, 'done', { isCompleted: done });
    if (done) buzz(news && news.dayDone ? [14, 70, 22] : 12);
    const undo = async () => {
      const back0 = showBlock(id, 'done', { isCompleted: !done });
      const back = await callServerDurable('reflect_session', { eventId: id, reflection: done ? 'undone' : 'done', completed: !done });
      // kept on this device (Q65): held until the outbox has sent it
      if (back && back.queued) return done ? 'Not done again. No connection: kept on this device.' : 'Done again. No connection: kept on this device.';
      const e = replyError(back);
      if (e) { letGo(back0); setBlockDoneLocal(id, done); throw new Error(e); }
      confirmHeld(back0);
      replan();
      return done ? 'Not done again.' : 'Done again.';
    };
    toast(done ? (news ? news.message : 'Marked done.') : 'Marked not done.', {
      undo,
      ...(news && news.next ? { action: { label: news.next.sameWork ? 'Keep going' : 'Start it now', run: () => { void onDoNow(news.next!.id); } } } : {}),
    });
    if (news && news.dayDone) {
      // once a day on this device: the moment is for finishing, not for ticking the same box twice
      const key = new Date().toDateString();
      if (readDeviceNote('day_done') !== key) { writeDeviceNote('day_done', key); setDayDoneAt(Date.now()); }
    }
    const o = await send('reflect_session', { eventId: id, reflection: done ? 'done' : 'undone', completed: done }, () => '');
    if (o.queued) { sayKept(o.res && o.res.reason); return; }   // held until the outbox has sent it (Q65)
    settle(tok, o.ok);
    if (!o.ok) { setBlockDoneLocal(id, !done); toast(o.message, { tone: 'warn', duration: 8000 }); }
  };

  const onReflect = async (id: string, how: 'flow' | 'stuck' | 'clear') => {
    const prev = studyBlocks.find((b) => b.id === id)?.reflection || null;
    const prevHow = prev === 'flow' || prev === 'stuck' ? prev : null;
    const tok = showBlock(id, 'reflection', { reflection: how === 'clear' ? null : how });
    const o = await send('reflect_session', { eventId: id, reflection: how },
      () => (how === 'flow' ? 'Noted: in flow.' : how === 'stuck' ? 'Noted: stuck. Twice in a row and the planner suggests handledning.' : 'Cleared.'),
      () => ({ action: 'reflect_session', params: { eventId: id, reflection: prevHow || 'clear' }, said: 'Put back.' }));
    if (o.queued) { sayKept(o.res && o.res.reason); return; }
    settle(tok, o.ok);
    if (!o.ok) setReflectionLocal(id, prev);
    report(o, undefined, () => undoDrawn(showBlock(id, 'reflection', { reflection: prev }), () => setReflectionLocal(id, how === 'clear' ? null : how)));
  };

  /* "Do it now" (X1): the server moves the block to now (refusing in sleep or on top of something fixed, with the
     reason) and the plan reflows around it. Undo moves it back where it was.
     AT ONCE (Q68, 2026-10-02): Focus opened only when the server had answered (~3 s), on the one action whose whole
     point is now. The block moves to now on screen and Focus opens the moment it is pressed (held, heldEdits); the
     server's move follows (it may end the block early, before the next fixed thing: the replan after it draws that). A
     refusal puts the block back and says why; Focus stays open, since the student chose to work now. */
  const doNow = async (id: string, openFocus: boolean) => {
    const b = studyBlocks.find((x) => x.id === id);
    const was = b ? { startTime: b.startTime, endTime: b.endTime } : null;
    let tok: HoldToken | null = null;
    let drawn: { startTime: string; endTime: string } | null = null;
    if (b) {
      const len = new Date(b.endTime).getTime() - new Date(b.startTime).getTime();
      const s = Math.ceil((Date.now() + 60000) / 60000) * 60000;   // the server's own "now": the next whole minute
      drawn = { startTime: new Date(s).toISOString(), endTime: new Date(s + len).toISOString() };
      tok = showBlock(id, 'time', drawn);
    }
    if (openFocus) setFocus({ blockId: id });
    const o = await send('do_now', { eventId: id },
      (res) => res?.message || res?.result?.message || 'Moved to now.',
      (res) => {
        const r = res?.result || res;
        return r && typeof r.fromStartMs === 'number' ? { action: 'move_block', params: { eventId: r.eventId || id, startMs: r.fromStartMs, endMs: r.fromEndMs }, said: 'Back where it was.' } : null;
      });
    settle(tok, o.ok);
    if (!o.ok) {
      if (was) patchBlocks(id, was);
      // the server's own reason ("Not now: Matris · Föreläsning is on your calendar until 15:00."), not "Not saved: ..."
      toast(o.message.replace(/^Not saved: /, '') + (openFocus ? ' Focus is open anyway.' : ''), { tone: 'warn', duration: 8000 });
      return;
    }
    report(o, undefined, was && drawn ? () => undoDrawn(showBlock(id, 'time', was), () => patchBlocks(id, drawn!)) : undefined);
    replan();
  };
  const onDoNow = (id: string) => doNow(id, true);

  /* MOVE A BLOCK TO A TIME YOU CHOOSE (Q69, 2026-10-02). The student could push a block to tomorrow, start it now, or
     work on something else, but not say "this, at 16:45": the planner chose every time. A block's sheet now offers the
     next free stretches where it fits (and any day and time); the move is the student's (move_block: the planner keeps
     it there and plans around it, Q66), drawn at once and held, with an Undo that puts it back. */
  /* Where it lands on a day the student picked (Q126: a day, not a time): its own clock time that day when nothing fixed
     is there, else the free time nearest it ("instead": what is at its usual time), else null: the push's rule (Q76) for
     any day. The plan's other blocks do not stop it: the student's placement wins and the planner plans them around it. */
  const moveToDayFor = (id: string, dayMs: number): { startMs: number; endMs: number; instead?: string } | null => {
    const b = studyBlocks.find((x) => x.id === id);
    if (!b) return null;
    const s0 = new Date(b.startTime), len = new Date(b.endTime).getTime() - s0.getTime();
    const d = new Date(dayMs);
    const want = new Date(d.getFullYear(), d.getMonth(), d.getDate(), s0.getHours(), s0.getMinutes()).getTime();
    const same = clashAt(calendarItems, want, want + len);
    const to = nearestFreeOnDay(busySpans(calendarItems, []), want, len);
    return to === null ? null : { startMs: to, endMs: to + len, instead: to !== want && same ? same.title : undefined };
  };
  const onMoveBlock = async (id: string, startMs: number, endMs: number) => {
    const b = studyBlocks.find((x) => x.id === id);
    if (!b) return;
    const was = { startTime: b.startTime, endTime: b.endTime };
    const to = { startTime: new Date(startMs).toISOString(), endTime: new Date(endMs).toISOString() };
    const tok = showBlock(id, 'time', to);
    // said at once, with its Undo (the opposite needs nothing from the reply: where it was is on screen)
    toast(`Moved to ${whenWords(startMs, Date.now())}: ${blockTitle(b)}.`, {
      undo: async () => {
        const back0 = showBlock(id, 'time', was);
        const back = await callServer('move_block', { eventId: id, startMs: new Date(was.startTime).getTime(), endMs: new Date(was.endTime).getTime() });
        const e = replyError(back);
        if (e) { letGo(back0); patchBlocks(id, to); throw new Error(e); }
        confirmHeld(back0);
        replan();
        return 'Back where it was.';
      },
    });
    const o = await send('move_block', { eventId: id, startMs, endMs }, () => '');
    settle(tok, o.ok);
    if (!o.ok) { patchBlocks(id, was); toast(o.message.replace(/^Not saved: /, 'Not moved: '), { tone: 'warn', duration: 8000 }); return; }
    replan();
  };
  /* Focus's "Start now" on what comes next: the same move, with Focus already open (it switches to the block itself). */
  const onDoNowInFocus = (id: string) => doNow(id, false);
  /* A study block's work, opened in Work: the row is found, opened and shown (2026-09-28: "why can't I click and go to
     the assignment I am studying for from a study block"). */
  const [workOpenId, setWorkOpenId] = useState<string | null>(null);
  // a course card on Courses asks for that course's settings sheet (design round 5)
  const [courseSettingsId, setCourseSettingsId] = useState<string | null>(null);
  const [addCourseNonce, setAddCourseNonce] = useState(0);
  const openTaskInWork = (taskId: string) => {
    setOverlay(null);
    setFocus(null);
    setWorkOpenId(taskId);
    setTab('work');
  };

  /* PUSH TO TOMORROW, AT ONCE (Q62). The server moves the block by exactly a day (executeDeferCurrent), so the screen can:
     the block leaves today the moment it is pushed, the toast says where it went in the student's words (it said
     "Deferred '🎯 Deep Work · MATRIS: ...' to tomorrow (...) with 24h Trust Contract" after ~3 s), and its Undo moves it
     back from the times on screen. A refusal puts it back and says so. Times are held as times, never as "a day later",
     so a late reply that already has the move cannot move it twice. */
  /* A PRE-READ OR REVIEW IS SKIPPED, NOT PUSHED (2026-10-02). It belongs to its class: pushed a day, a pre-read lands
     after the class it prepares, the timetable pass deletes it, and the Undo finds no block (driven on the 2026-10-02
     snapshot with the 12:15 Matris pre-read). "Push to tomorrow" on one says "Skip" and skips it for that class
     (customize_lecture, the class's own preparation switch); it leaves the screen at once, and the Undo turns it back on. */
  const onSkipPrep = async (b: StudyBlock, cls: CalendarItem) => {
    const pre = b.type === 'pre_read';
    const what = pre ? 'pre-read' : 'review';
    const was = !!(pre ? cls.instanceOverride?.skipPreread : cls.instanceOverride?.skipReview);
    const sw = (on: boolean) => (pre ? { skipPreread: on } : { skipReview: on });
    const hide = () => setStudyBlocks((prev) => { const next = prev.filter((x) => x.id !== b.id); studyBlocksRef.current = next; return next; });
    const unhide = () => setStudyBlocks((prev) => { if (prev.some((x) => x.id === b.id)) return prev; const next = [...prev, b]; studyBlocksRef.current = next; return next; });
    const tok = hold('block', b.id, 'exists', null);
    hide();
    const at = new Date(cls.startTime);
    const o = await send('customize_lecture', { eventId: cls.id, ...sw(true) },
      () => `Skipped the ${what} for ${cls.title} at ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}.`,
      () => ({ action: 'customize_lecture', params: { eventId: cls.id, ...sw(was) }, said: `The ${what} is on again for that class.` }));
    settle(tok, o.ok);
    if (!o.ok) { unhide(); toast(o.message, { tone: 'warn', duration: 8000 }); return; }
    confirmHeld(showItem(cls.id, 'prep', { instanceOverride: { ...(cls.instanceOverride || {}), ...sw(true) } }));
    report(o, () => confirmHeld(showItem(cls.id, 'prep', { instanceOverride: { ...(cls.instanceOverride || {}), ...sw(was) } })), () => {
      const back0 = hold('block', b.id, 'exists', {});
      unhide();
      return undoDrawn(back0, () => { hold('block', b.id, 'exists', null); hide(); });
    });
    replan();
  };

  /* what "Push to tomorrow" does to this block, said on its button: a pre-read or review is skipped for its class */
  const deferLabel = (id: string): string => {
    const b = studyBlocks.find((x) => x.id === id);
    if (!b || !prepClassOf(b, calendarItems)) return 'Push to tomorrow';
    return b.type === 'pre_read' ? 'Skip this pre-read' : 'Skip this review';
  };

  /* Where "Push to tomorrow" takes a block (Q76): the same time tomorrow when nothing is there, else the free time nearest
     it that day ("instead": what is at the same time), else null (no room tomorrow). The server decides the same way. */
  const deferTarget = (b: StudyBlock): { startMs: number; endMs: number; instead?: string } | null => {
    const s0 = new Date(b.startTime).getTime(), len = new Date(b.endTime).getTime() - s0;
    const s1 = addDays(s0, 1);
    const same = clashAt(calendarItems, s1, s1 + len);
    if (!same) return { startMs: s1, endMs: s1 + len };
    const to = nearestFreeOnDay(busySpans(calendarItems, []), s1, len);
    return to === null ? null : { startMs: to, endMs: to + len, instead: same.title };
  };
  const deferToFor = (id: string) => { const b = studyBlocks.find((x) => x.id === id); return b ? deferTarget(b) : null; };
  const moveClashAt = (startMs: number, endMs: number) => clashAt(calendarItems, startMs, endMs);

  const onDefer = async (id: string) => {
    const b = studyBlocks.find((x) => x.id === id);
    const cls = b ? prepClassOf(b, calendarItems) : null;
    if (b && cls) { await onSkipPrep(b, cls); return; }
    let tok: HoldToken | null = null;
    const was = b ? { startTime: b.startTime, endTime: b.endTime } : null;
    if (b && was) {
      const s0 = new Date(b.startTime).getTime(), e0 = new Date(b.endTime).getTime();
      /* Not onto what tomorrow already holds at that time (Q76, 2026-10-04: two pushed Matris blocks sat on Sunday's
         Climbing): the free time nearest it, as the server decides; no room tomorrow, nothing moves. */
      const target = deferTarget(b);
      if (!target) {
        toast(`Not pushed: tomorrow has no free ${Math.round((e0 - s0) / 60000)} min (${clashAt(calendarItems, addDays(s0, 1), addDays(e0, 1))?.title || 'your calendar'} is at this time). Move it to another day instead.`, { tone: 'warn', duration: 8000 });
        return;
      }
      const pushed = { startTime: new Date(target.startMs).toISOString(), endTime: new Date(target.endMs).toISOString() };
      const at = new Date(target.startMs);
      tok = showBlock(id, 'time', pushed);
      toast(`Pushed to tomorrow at ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}${target.instead ? ` (${target.instead} is at the same time)` : ''}: ${blockTitle(b)}.`, {
        undo: async () => {
          const back0 = showBlock(id, 'time', was);
          const back = await callServer('move_block', { eventId: id, startMs: s0, endMs: e0 });
          const e = replyError(back);
          if (e) { letGo(back0); patchBlocks(id, pushed); throw new Error(e); }
          confirmHeld(back0);
          replan();
          return 'Back where it was.';
        },
      });
    }
    const o = await send('defer_session', { eventId: id }, (res) => res?.message || res?.result?.message || 'Pushed to tomorrow.',
      (res) => {
        const r = res?.result || res;
        return r && typeof r.fromStartMs === 'number' ? { action: 'move_block', params: { eventId: r.eventId || id, startMs: r.fromStartMs, endMs: r.fromEndMs }, said: 'Back where it was.' } : null;
      });
    settle(tok, o.ok);
    if (!o.ok) { if (was) patchBlocks(id, was); toast(o.message, { tone: 'warn', duration: 8000 }); return; }
    // the server knows the blocks the student placed too: where it put the block is where it is drawn
    const sr = o.res?.result || o.res;
    if (b && sr && typeof sr.startMs === 'number' && typeof sr.endMs === 'number' && addDays(new Date(b.startTime).getTime(), 1) !== sr.startMs) {
      confirmHeld(showBlock(id, 'time', { startTime: new Date(sr.startMs).toISOString(), endTime: new Date(sr.endMs).toISOString() }));
    }
    if (!b) report(o);
    replan();
  };

  /* NOT NOW (design round 3, the student: "I don't want it to pin to the exact time tomorrow ... it's just procrastinating").
     The block is let go, not sent anywhere: the server files its slot as a deleted one (that work is kept out of it) and
     removes the event (release_block); the replan that follows finds the work a time of its own, locked to nothing. The block
     leaves the screen at once; the Undo (release_cleared_slots, that one slot) lets the planner use it again. A pre-read or
     review is skipped for its class instead, as before. */
  const onNotNow = async (id: string) => {
    const b = studyBlocks.find((x) => x.id === id);
    if (!b) return;
    if (prepClassOf(b, calendarItems)) { await onDefer(id); return; }
    const hide = () => setStudyBlocks((prev) => { const next = prev.filter((x) => x.id !== id); studyBlocksRef.current = next; return next; });
    const unhide = () => setStudyBlocks((prev) => { if (prev.some((x) => x.id === id)) return prev; const next = [...prev, b]; studyBlocksRef.current = next; return next; });
    const tok = hold('block', id, 'exists', null);
    hide();
    const o = await send('release_block', { eventId: id }, () => `Not now: ${blockTitle(b)}. The planner will find another time for it.`,
      () => ({ action: 'release_cleared_slots', params: { key: id }, said: 'Back in the plan.' }));
    settle(tok, o.ok);
    if (!o.ok) { unhide(); toast(o.message, { tone: 'warn', duration: 8000 }); return; }
    report(o);
    replan();
  };

  const pauseCommand = () => send('pause_today', {},
    (res) => res?.result?.message || res?.message || 'The rest of today is off.',
    () => ({ action: 'resume_today', params: {}, said: 'Today’s plan is back.' }));

  /* REST, AT ONCE (Q70, 2026-10-02). "Rest of today" (and a Rest day) answered after the server (~3 s, a Rest day ~6 s:
     two writes), and today's blocks stayed on screen until the replan after it landed, seconds more. The blocks still
     ahead today now leave the screen the moment it is chosen (held as removed until the server has it), the toast and
     its Undo come at once, and the Undo brings them back at once; a refusal brings them back and says so. */
  const clearRestOfToday = (): StudyBlock[] => {
    const nowMs = Date.now(), end = dayBounds(nowMs).end;
    const ahead = studyBlocks.filter((b) => { const s = new Date(b.startTime).getTime(); return !b.isCompleted && s >= nowMs && s < end; });
    ahead.forEach((b) => hold('block', b.id, 'exists', null));
    setStudyBlocks((prev) => { const next = prev.filter((b) => !ahead.some((a) => a.id === b.id)); studyBlocksRef.current = next; return next; });
    return ahead;
  };
  /** the blocks on screen again: held as there (an Undo on its way to the server), or simply drawn (a refusal) */
  const bringBack = (blocks: StudyBlock[], held: boolean): HoldToken[] => {
    const toks = held ? blocks.map((b) => hold('block', b.id, 'exists', {})) : [];
    if (!held) blocks.forEach((b) => releaseHeld('block', b.id, 'exists'));
    setStudyBlocks((prev) => { const next = [...prev, ...blocks.filter((b) => !prev.some((x) => x.id === b.id))]; studyBlocksRef.current = next; return next; });
    return toks;
  };
  /** today's blocks ahead are off now; `send` does the server's part (pause_today, or set_energy and pause_today) */
  const restNow = async (said: string, sendIt: () => Promise<Outcome>, undoIt: () => Promise<string>, failed: (o: Outcome) => void): Promise<boolean> => {
    const cleared = clearRestOfToday();
    toast(said, {
      undo: async () => {
        const back0 = bringBack(cleared, true);
        try { const s = await undoIt(); back0.forEach(confirmHeld); replan(); return s; }
        catch (e) { back0.forEach(letGo); clearRestOfToday(); throw e; }
      },
    });
    const o = await sendIt();
    if (!o.ok) { bringBack(cleared, false); failed(o); return false; }
    // the server has it: what was held removed stays removed until a plan asked for after now (the replan) has it too
    cleared.forEach((b) => confirmIfSame('block', b.id, 'exists', (p) => p === null));
    replan();
    return true;
  };

  const onPause = async () => restNow('The rest of today is off: its blocks move to other days.', pauseCommand,
    async () => { const back = await callServer('resume_today', {}); const e = replyError(back); if (e) throw new Error(e); return 'Today’s plan is back.'; },
    (o) => toast(o.message, { tone: 'warn', duration: 8000 }));

  /* ALL-IN MODE: the setting, switched from the pace menu; Undo switches it back. */
  const onAllIn = async (on: boolean) => {
    const res = await saveSystemSettingsBackend({ policies: { all_in_mode: on } }).catch((e: any) => ({ status: 'error', message: e?.message }));
    const err = serverError(res);
    const o: Outcome = err ? { ok: false, message: 'Not saved: ' + err } : {
      ok: true, message: on ? 'All-in: as much as your days allow, from waking to your latest end. Replanning.' : 'All-in is off: your usual limits are back. Replanning.',
      undo: async () => { const back = await saveSystemSettingsBackend({ policies: { all_in_mode: !on } }); const e2 = serverError(back); if (e2) throw new Error(e2); setAllIn(!on); return !on ? 'All-in is on again.' : 'All-in is off again.'; },
    };
    if (o.ok) setAllIn(on);
    report(o);
    if (o.ok) replan();
  };

  /* "Use this time": today's deleted slots are given back to the planner. */
  const onReleaseCleared = async () => {
    const askedAt = moment();
    const o = await send('release_cleared_slots', {}, (res) => res?.message || 'The time is yours again.', () => null);
    if (o.ok && o.res && o.res.state) hydrate(o.res.state, { pace: false, askedAt });
    report(o);
  };

  /* "Do today" on a task: the server gives it the first claim on today and replans; its reply says when it landed.
     Undo takes the request back (the plan's own order returns). */
  const onDoToday = async (taskId: string) => {
    const askedAt = moment();
    const o = await send('do_today', { taskId }, (res) => res?.message || 'Planned today.',
      () => ({ action: 'do_today', params: { taskId, clear: true }, said: 'Back to the plan order.' }));
    if (o.ok && o.res && o.res.state) hydrate(o.res.state, { pace: false, askedAt });
    report(o);
  };

  /* "Lean in" (2026-09-30): focus on this work for some days; it has the first claim on them. Undo takes it back. */
  const onLeanIn = async (taskId: string, end: { until: 'due' | 'open' } | { untilMs: number }) => {
    const askedAt = moment();
    const o = await send('lean_in', { taskId, ...end }, (res) => res?.message || 'Focusing on it.',
      () => ({ action: 'lean_in', params: { taskId, clear: true }, said: 'Back to the plan order.' }));
    if (o.ok && o.res && o.res.state) hydrate(o.res.state, { pace: false, askedAt });
    report(o);
  };
  const onStopLean = async (taskId: string) => {
    const askedAt = moment();
    const o = await send('lean_in', { taskId, clear: true }, (res) => res?.message || 'Back to the plan order.');
    if (o.ok && o.res && o.res.state) hydrate(o.res.state, { pace: false, askedAt });
    report(o);
  };

  /* Skip any work, Canvas or not (2026-09-30): closed as skipped, no time planned; Undo (or Bring back) reopens it. */
  /* Skip (and Bring back) shows at once too (Q62): the row moves the moment it is pressed; the server's state follows. */
  const onSkipTask = async (taskId: string, restore?: boolean) => {
    const before = tasks.find((x) => x.id === taskId);
    const was: Partial<TaskItem> | null = before ? { isDone: before.isDone, completedReason: before.completedReason } : null;
    const now: Partial<TaskItem> = restore ? { isDone: false, completedReason: undefined } : { isDone: true, completedReason: 'skipped' };
    const tok = before ? showTask(taskId, 'state', now) : null;
    const askedAt = moment();
    const o = await send('skip_task', restore ? { taskId, restore: true } : { taskId }, (res) => res?.message || (restore ? 'Back in the plan.' : 'Skipped.'),
      () => (restore ? { action: 'skip_task', params: { taskId }, said: 'Skipped again.' } : { action: 'skip_task', params: { taskId, restore: true }, said: 'Back in the plan.' }));
    settle(tok, o.ok);
    if (!o.ok && was) setTaskLocal(taskId, was);
    if (o.ok && o.res && o.res.state) hydrate(o.res.state, { pace: false, askedAt });
    report(o, undefined, was ? () => undoDrawn(showTask(taskId, 'state', was), () => setTaskLocal(taskId, now)) : undefined);
  };

  /* The outlook's lever: the student's own daily limit (max_chunks), then a replan so the days show it. Undo puts the
     old limit back. */
  const onSetDailyLimit = async (limit: number) => {
    /* The pace sets the day's limit, on every day (Q103): a day of `limit` blocks at the pace in force. Standard and
       Light are held within "Maximum chunks per day" (Light a block below it), so the lever raises the pace's hours and,
       where they need it, the maximum; Push goes past the maximum, so only its hours move. Undo puts both back. */
    const level = PACE_ENERGY[standingPace];
    const store = 'daily_cap_hours_' + level;
    const prevHours = energyCaps[level] ?? DEFAULT_ENERGY_CAP_HOURS[level];
    const hours = Math.round((limit * lim.chunkMin / 60) * 100) / 100;
    const needMax = standingPace === 'deep' ? 0 : standingPace === 'light' ? limit + 1 : limit;
    const prevMax = lim.maxChunks;
    const pol: Record<string, number> = { [store]: hours };
    if (needMax > prevMax) pol.max_chunks = needMax;
    const label = PACES.find((x) => x.mode === standingPace)?.label || 'Standard';
    const res = await saveSystemSettingsBackend({ policies: pol }).catch((e: any) => ({ status: 'error', message: e?.message }));
    const err = serverError(res);
    const o: Outcome = err ? { ok: false, message: 'Not saved: ' + err } : {
      ok: true, message: `${label} days now hold ${limit} blocks (${fmtDuration(limit * lim.chunkMin)}). Replanning.`,
      undo: async () => {
        const back = await saveSystemSettingsBackend({ policies: Object.assign({ [store]: prevHours }, pol.max_chunks ? { max_chunks: prevMax } : {}) });
        const e2 = serverError(back); if (e2) throw new Error(e2); loadSettings();
        return `${label} days are back to what they were.`;
      },
    };
    if (o.ok) loadSettings();
    report(o);
    if (o.ok) replan();
  };

  /* A PLAN THAT FITS (SF3): the one decision instead of a daily wall. Each action is an existing door with its Undo:
     an exam taken at its next chance (exam_answer defer; Undo reopens it), work done in spare time (its date removed;
     Undo puts the date back), a higher daily limit (onSetDailyLimit). "Keep the plan as it is" is remembered on this
     device for a week, unless the shortfall grows by a fifth. */
  // which days are over (Q92) is said with the work's own names ("the Prestanda exam", "AI Assignment 2")
  const fitView = useMemo(() => toFitView(outlook as FitOutlook,
    crunchNamer(tasks, (c) => courseName(courseOf(courses, c)) || c), { allIn }), [outlook, tasks, courses, allIn]);
  const [fitKept, setFitKept] = useState<{ until: number; shortMin: number } | null>(() => {
    try { const v = JSON.parse(readDeviceNote('fit_kept') || 'null'); return v && typeof v.until === 'number' ? v : null; } catch { return null; }
  });
  const fitNeedsYou = !!fitView && !(fitKept && fitKept.until > Date.now() && fitView.shortMin <= fitKept.shortMin * 1.2);
  const onFitKeep = () => {
    if (!fitView) return;
    const v = { until: Date.now() + 7 * 86400000, shortMin: fitView.shortMin };
    writeDeviceNote('fit_kept', JSON.stringify(v));
    setFitKept(v);
    toast('Kept as it is. Today asks again in a week, or sooner if the plan gets tighter.', {
      undo: async () => { writeDeviceNote('fit_kept', ''); setFitKept(null); return 'Back on Today.'; },
    });
  };
  const onFitDefer = async (taskId: string) => {
    const title = tasks.find((t) => t.id === taskId)?.title || 'That exam';
    const o = await send('exam_answer', { taskId, answer: 'defer' },
      () => `${title}: taken at its next chance. Its study moves to the resit; the plan is making room for the rest.`,
      () => ({ action: 'exam_answer', params: { taskId, answer: 'reopen' }, said: `${title} is back in this term’s plan.` }));
    report(o);
    if (o.ok) replan();
  };
  const onFitSpare = async (taskId: string) => {
    const t = tasks.find((x) => x.id === taskId);
    const prevDue = t && t.dueDate && !t.dueAssumed ? new Date(t.dueDate).getTime() : null;
    const o = await send('update_task', { taskId, clearDue: true },
      () => `${t ? t.title : 'It'}: spare time only. It keeps its place in Work.`,
      () => (prevDue ? { action: 'update_task', params: { taskId, dueAtMs: prevDue }, said: `${t ? t.title : 'It'} has its date back.` } : null));
    report(o);
    if (o.ok) replan();
  };

  /* A PACE LEAVES ALL-IN (Q93, 2026-10-07, the student: "why cant i change from all in to something else? ... the button
     should still work"). The paces sat in the same menu as All-in, but a pace picked while All-in was on was only kept
     for later (the pill stayed "All-in"), and the pace already saved did nothing at all. Light, Standard or Push now IS
     the choice: All-in goes off and that pace is today's, one toast, one Undo for both. Rest keeps All-in (it is about
     today only, below). */
  const leaveAllInFor = async (mode: DailyCapacityMode) => {
    const prev = pace;
    const label = PACES.find((x) => x.mode === mode)?.label || 'Standard';
    const res = await saveSystemSettingsBackend({ policies: { all_in_mode: false } }).catch((e: any) => ({ status: 'error', message: e?.message }));
    const err = serverError(res);
    if (err) { report({ ok: false, message: 'Not saved: ' + err }); return; }
    setAllIn(false);
    setPace(mode);
    let energyBack: (() => Promise<string>) | undefined;
    if (mode !== prev) {
      const energy = await send('set_energy', { score: PACE_ENERGY[mode], fatigueScore: PACE_ENERGY[mode] }, () => `Pace set: ${label}.`,
        () => ({ action: 'set_energy', params: { score: PACE_ENERGY[prev], fatigueScore: PACE_ENERGY[prev] }, said: 'Pace put back.' }));
      if (energy.ok) energyBack = energy.undo; else setPace(prev);
    }
    // a pace holds on every day (Q103): its hours, in whole blocks, until another is picked
    const capMin = paceDayMinutes(mode, energyCaps, serverPace, lim.chunkMin, lim.maxChunks);
    report({
      ok: true,
      message: `All-in is off. ${label}: ${fmtDuration(capMin)} a day, every day until you change it. Replanning.`,
      undo: async () => {
        const back = await saveSystemSettingsBackend({ policies: { all_in_mode: true } });
        const e2 = serverError(back); if (e2) throw new Error(e2);
        if (energyBack) await energyBack();
        setAllIn(true); setPace(prev);
        replan();
        return 'All-in is on again.';
      },
    });
    replan({ dailyCapacity: mode });
  };

  const onPace = async (mode: DailyCapacityMode) => {
    const prev = pace;
    if (allIn && mode !== 'off') { await leaveAllInFor(mode); return; }
    if (mode === prev) return;
    setPace(mode);
    const sendEnergy = () => send('set_energy', { score: PACE_ENERGY[mode], fatigueScore: PACE_ENERGY[mode] },
      () => mode === 'off' ? 'Pace set: Rest.'
        : `Pace set: ${mode === 'deep' ? 'Push' : mode === 'light' ? 'Light' : 'Standard'}, ${fmtDuration(paceDayMinutes(mode, energyCaps, serverPace, lim.chunkMin, lim.maxChunks))} a day, every day until you change it.`,
      () => ({ action: 'set_energy', params: { score: PACE_ENERGY[prev], fatigueScore: PACE_ENERGY[prev] }, said: 'Pace put back.' }));
    // a rest day also clears what is left of today, at once (Q70): the pace and the clearing follow; its undo brings both back
    if (mode === 'off') {
      const st: { energy?: Outcome; paused?: Outcome } = {};
      await restNow('Rest day. Today’s remaining blocks move to other days.',
        async () => { st.energy = await sendEnergy(); if (!st.energy.ok) return st.energy; st.paused = await pauseCommand(); return st.paused; },
        async () => {
          if (st.paused?.undo) await st.paused.undo();
          const said = st.energy?.undo ? await st.energy.undo() : 'Pace put back.';
          setPace(prev);
          return said;
        },
        (o) => {
          if (st.energy && !st.energy.ok) { setPace(prev); toast(o.message, { tone: 'warn', duration: 8000 }); return; }
          toast('Rest day set, but today’s blocks were not cleared: ' + o.message.replace(/^Not saved: /, ''), { tone: 'warn' });
          replan();
        });
      return;
    }
    // leaving a rest day for a pace: today is planned again (Rest is today's pause, Q103)
    if (prev === 'off') { try { await callServer('resume_today', {}); } catch { /* the pace still applies from tomorrow */ } }
    const energy = await sendEnergy();
    if (!energy.ok) { setPace(prev); report(energy); return; }
    report({
      ...energy,
      undo: async () => {
        const said = await energy.undo!();
        setPace(prev);
        return said;
      },
    });
    replan({ dailyCapacity: mode });
  };

  const onLecture = async (item: CalendarItem, status: 'attended' | 'missed' | 'skipped') => {
    const course = courses.find((c) => c.id === item.courseId);
    const minutes = Math.max(5, Math.min(300, Math.round((new Date(item.endTime).getTime() - new Date(item.startTime).getTime()) / 60000) || 90));
    const setLocal = (s: CalendarItem['status']) => setCalendarItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, status: s } : i)));
    const before = item.status;
    // going after all: back to an ordinary upcoming lecture
    const drawn: CalendarItem['status'] = status === 'attended' && before === 'skipped' ? 'scheduled' : status;
    const tok = showItem(item.id, 'status', { status: drawn });
    // Undo puts back what it was: a skip undoes to going, going-after-all to the skip, missed and attended to each other
    const undoTo = status === 'skipped' ? 'attended' : before === 'skipped' ? 'skipped' : status === 'missed' ? 'attended' : 'missed';
    const params = { eventId: item.id, course: course ? course.code : 'General', title: item.title, minutes };
    const o = await send('mark_lecture', { ...params, status }, (res) => res?.message || 'Saved.',
      (res) => (res && res.changed ? { action: 'mark_lecture', params: { ...params, status: undoTo }, said: 'Put back.' } : null));
    if (o.queued) { sayKept(o.res && o.res.reason); return; }
    settle(tok, o.ok);
    if (!o.ok) setLocal(before);
    report(o, () => refreshCatchUp(), () => undoDrawn(showItem(item.id, 'status', { status: before }), () => setLocal(drawn)));
    if (o.ok && o.res?.changed) { refreshCatchUp(); replan(); }
  };

  const onExercises = async (item: CalendarItem, text: string, minutes: number) => {
    const o = await send('schedule_lecture_exercise', { eventId: item.id, taskText: text, durationMins: minutes, dueMode: 'next_lecture' },
      (res) => res?.message || 'Exercises booked before the next class.',
      (res) => (res && (res.taskId || res.task?.id) ? { action: 'delete_task', params: { taskId: res.taskId || res.task.id, confirm: true }, said: 'Exercises removed.' } : null));
    report(o);
    if (o.ok) replan();
    return o.ok;
  };

  const setTaskLocal = (id: string, patch: Partial<TaskItem>) => setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const onTaskDone = async (id: string, done: boolean) => {
    const t = tasks.find((x) => x.id === id);
    const tok = showTask(id, 'done', { isDone: done });
    const o = await send('update_task', { taskId: id, completed: done }, () => (done ? `Done: ${t?.title || 'work'}.` : `Reopened: ${t?.title || 'work'}.`),
      () => ({ action: 'update_task', params: { taskId: id, completed: !done }, said: done ? 'Reopened.' : 'Done again.' }));
    settle(tok, o.ok);
    if (!o.ok) setTaskLocal(id, { isDone: !done });
    report(o, undefined, () => undoDrawn(showTask(id, 'done', { isDone: !done }), () => setTaskLocal(id, { isDone: done })));
    if (o.ok) replan();
  };

  const onAdjustHours = async (id: string, delta: number, paceF?: number) => {
    const o = await send('update_task', paceF ? { taskId: id, deltaHours: delta, paceF } : { taskId: id, deltaHours: delta }, () => `Estimate ${delta > 0 ? 'raised' : 'lowered'} by ${Math.abs(delta)}h.`,
      () => ({ action: 'update_task', params: { taskId: id, deltaHours: -delta }, said: 'Estimate put back.' }));
    report(o);
    if (o.ok) replan();
  };

  const onDeleteTask = async (id: string) => {
    const t = tasks.find((x) => x.id === id);
    const tok = hold('task', id, 'exists', null);
    setTasks((prev) => prev.filter((x) => x.id !== id));
    const o = await send('delete_task', { taskId: id, confirm: true }, () => `Removed ${t?.title || 'the work'} and its study blocks.`,
      () => ({ action: 'restore_task', params: { taskId: id }, said: `${t?.title || 'The work'} is back.` }));
    settle(tok, o.ok);
    if (!o.ok && t) setTasks((prev) => [t, ...prev]);
    // its Undo brings the row back at once (held as there again, so a late reply cannot take it away)
    report(o, undefined, t ? () => {
      const back0 = hold('task', id, 'exists', {});
      setTasks((prev) => (prev.some((x) => x.id === id) ? prev : [t, ...prev]));
      return undoDrawn(back0, () => { hold('task', id, 'exists', null); setTasks((prev) => prev.filter((x) => x.id !== id)); });
    } : undefined);
    if (o.ok) replan();
  };

  /* Pages and problems, and a deadline set on an assumed one. The server clamps and logs; the reply's task is what
     the row shows. A logged count has an opposite (the same count back off). */
  const onUpdateQuantity = async (taskId: string, params: Record<string, unknown>, okMsg: string): Promise<boolean> => {
    const delta = typeof params.qtyDelta === 'number' ? params.qtyDelta : null;
    // a chunk-length change is undone by putting the old length back (FX6)
    const prevChunk = params.chunkMin !== undefined ? (tasks.find((x) => x.id === taskId)?.chunkMin || 'course') : null;
    const prevKind = params.workKind !== undefined ? (tasks.find((x) => x.id === taskId)?.category || 'assignment') : null;
    // how hard it is (Q128): undone by putting the student's old word back, or "auto" when it was read from the work
    const prevLoad = params.load !== undefined ? (() => { const t0 = tasks.find((x) => x.id === taskId); return t0 && t0.loadByUser && t0.load ? t0.load : 'auto'; })() : null;
    const o = await send('update_task', { taskId, ...params }, () => okMsg,
      () => (delta ? { action: 'update_task', params: { taskId, qtyDelta: -delta }, said: 'Count put back.' }
        : prevChunk !== null ? { action: 'update_task', params: { taskId, chunkMin: prevChunk }, said: 'Chunk length put back.' }
        : prevKind !== null ? { action: 'update_task', params: { taskId, workKind: prevKind }, said: 'Put back.' }
        : prevLoad !== null ? { action: 'update_task', params: { taskId, load: prevLoad }, said: 'Put back.' } : null));
    if (o.ok && o.res && o.res.task) {
      const rt = o.res.task;
      const due = typeof rt.dueAtMs === 'number' ? { dueDate: new Date(rt.dueAtMs).toISOString(), dueAssumed: rt.dueAtAssumed === true || undefined } : {};
      confirmHeld(showTask(taskId, 'fields', { ...due, quantity: toQuantity(rt.qty), completedChunks: rt.completedChunks ?? undefined, isDone: !!rt.completed || undefined,
        chunkMin: typeof rt.chunkMin === 'number' && rt.chunkMin > 0 ? rt.chunkMin : undefined, ...(typeof rt.totalChunks === 'number' ? { totalChunks: rt.totalChunks } : {}),
        ...(typeof rt.workKind === 'string' ? { category: rt.workKind } : {}),
        // the student's word on how hard it is shows at once; "auto" keeps the work's own until the plan is read again
        ...(params.load !== undefined && params.load !== 'auto' ? { load: params.load as TaskItem['load'], loadByUser: true } : params.load === 'auto' ? { loadByUser: false } : {}) }));
    }
    report(o);
    if (o.ok) replan();
    return o.ok;
  };

  /* "Not an exam" (2026-09-30): the student's word on this title (set_item_kind), one tap, no question. Its exam preparation
     goes; Undo puts the answer and the preparation back. */
  const onNotExam = async (task: { title: string }) => {
    const o = await send('set_item_kind', { title: task.title, kindId: 'exercise', confirm: true }, (res) => res?.message || 'Not an exam.',
      (res) => (res && res.undo ? { action: res.undo.action, params: res.undo.params, said: 'Back as an exam.' } : null));
    report(o);
    replan();
  };

  /* The exam plan (X6): the student says it on the exam itself. Every answer but "reopen" is undone by "reopen". */
  const onExamAnswer = async (taskId: string, answer: 'mine' | 'not_mine' | 'defer' | 'passed' | 'failed' | 'absent' | 'reopen') => {
    // shown at once (the server takes seconds): an answer that closes the exam closes it on screen now, and is put
    // back if the server refuses
    const before = tasks.find((x) => x.id === taskId);
    const closes = answer === 'not_mine' || answer === 'passed' || answer === 'failed' || answer === 'absent';
    const tok = before && closes ? showTask(taskId, 'state', { isDone: true, completedReason: answer, examRole: answer === 'not_mine' ? 'not_mine' : before.examRole }) : null;
    const o = await send('exam_answer', { taskId, answer }, (res) => res?.message || 'Saved.',
      () => (answer === 'reopen' || answer === 'mine' ? null : { action: 'exam_answer', params: { taskId, answer: 'reopen' }, said: 'Put back as it was.' }));
    settle(tok, o.ok);
    if (o.ok && o.res && o.res.task) {
      const rt = o.res.task;
      confirmHeld(showTask(taskId, 'state', { isDone: !!rt.completed, completedReason: rt.completedReason || undefined, examRole: rt.examRole || undefined, examResult: rt.examResult || undefined }));
    } else if (!o.ok && before && closes) {
      setTaskLocal(taskId, { isDone: before.isDone, completedReason: before.completedReason, examRole: before.examRole });
    }
    report(o);
    if (o.ok) replan();
  };

  const workParams = (s: WorkSpec, skipEngine: boolean) => ({
    course: s.courseCode,
    title: s.title,
    hours: String(s.hours),
    ...(s.dueIso ? { dueTime: s.dueIso } : {}),
    ...(s.endIso ? { endTime: s.endIso } : {}),
    kind: s.category === 'exam' ? 'exam' : 'assignment',
    category: s.category,
    ...(s.quantity ? { qtyUnit: s.quantity.unit, qtyTotal: s.quantity.total, qtyPerHour: s.quantity.perHour } : {}),
    ...(s.priority ? { priority: s.priority === 'urgent' ? 'high' : s.priority, ...(s.priority === 'urgent' ? { urgent: true } : {}) } : {}),
    ...(s.chunkMin ? { chunkMin: s.chunkMin } : {}),
    ...(skipEngine ? { skipEngine: true } : {}),
  });

  const onAddWork = async (s: WorkSpec): Promise<boolean> => {
    const o = await send('add_task', workParams(s, false), (res) => (res?.qtyWarning ? 'Added, but the count was not saved: ' + res.qtyWarning
      : res?.chunkWarning ? `Added ${s.title}. ${res.chunkWarning}`
      : `Added ${s.title}${res?.chunkMin ? ` in ${res.chunkMin}-min chunks` : ''}. The planner is booking the time.`),
      (res) => (res && res.taskId ? { action: 'delete_task', params: { taskId: res.taskId, confirm: true }, said: `${s.title} removed.` } : null));
    report(o);
    if (o.ok) replan();
    return o.ok;
  };

  const eventParams = (s: EventSpec, skipEngine: boolean) => ({
    title: s.title,
    startTime: s.startIso,
    endTime: s.endIso,
    category: s.category,
    ...(s.courseCode ? { course: s.courseCode } : {}),
    ...(s.location ? { location: s.location } : {}),
    ...(skipEngine ? { skipEngine: true } : {}),
  });

  // an exam added as an event is a task on the server (it gets a run-up), so its opposite is delete_task
  const eventInverse = (res: any, said: string, skipEngine = false) =>
    res && res.taskId ? { action: 'delete_task', params: { taskId: res.taskId, confirm: true, ...(skipEngine ? { skipEngine: true } : {}) }, said }
      : res && res.eventId ? { action: 'delete_event', params: { eventId: res.eventId }, said } : null;

  const onAddEvent = async (s: EventSpec): Promise<boolean> => {
    const o = await send('create_event', eventParams(s, false), () => `Added ${s.title}.`,
      (res) => eventInverse(res, `${s.title} removed.`));
    report(o);
    if (o.ok) replan();
    return o.ok;
  };

  /* The event inspector: this event's preparation (customize_lecture, the instance tier), and removing an event.
     Both carry their opposite: the previous preparation, and the same event created again. */
  const onCustomizePrep = async (item: CalendarItem, patch: { skipPreread?: boolean; skipReview?: boolean; prereadMins?: number; reviewMins?: number }) => {
    const ov = item.instanceOverride || {};
    const back: Record<string, unknown> = { eventId: item.id };
    if (patch.skipPreread !== undefined) back.skipPreread = !!ov.skipPreread;
    if (patch.skipReview !== undefined) back.skipReview = !!ov.skipReview;
    if (patch.prereadMins !== undefined && ov.customPreReadMin != null) back.prereadMins = ov.customPreReadMin;
    if (patch.reviewMins !== undefined && ov.customReviewMin != null) back.reviewMins = ov.customReviewMin;
    const o = await send('customize_lecture', { eventId: item.id, ...patch }, () => `Preparation for ${item.title} saved.`,
      () => (Object.keys(back).length > 1 ? { action: 'customize_lecture', params: back, said: 'Preparation put back.' } : null));
    report(o);
    if (o.ok) {
      const next = { ...ov,
        ...(patch.skipPreread !== undefined ? { skipPreread: patch.skipPreread } : {}), ...(patch.skipReview !== undefined ? { skipReview: patch.skipReview } : {}),
        ...(patch.prereadMins !== undefined ? { customPreReadMin: patch.prereadMins } : {}), ...(patch.reviewMins !== undefined ? { customReviewMin: patch.reviewMins } : {}) };
      confirmHeld(showItem(item.id, 'prep', { instanceOverride: next }));
      replan();
    }
    return o.ok;
  };
  const onDeleteEvent = async (item: CalendarItem) => {
    const course = courses.find((c) => c.id === item.courseId);
    const cat: EventSpec['category'] = item.category === 'lecture' || item.category === 'seminar' || item.category === 'exercise' || item.category === 'exam' ? item.category : 'other';
    const again = eventParams({ title: item.title, courseCode: course ? course.code : null, category: cat, startIso: item.startTime, endIso: item.endTime, ...(item.location ? { location: item.location } : {}) }, false);
    const tok = hold('item', item.id, 'exists', null);
    setCalendarItems((prev) => prev.filter((i) => i.id !== item.id));
    const o = await send('delete_event', { eventId: item.id }, () => `Removed ${item.title}.`, () => ({ action: 'create_event', params: again, said: `${item.title} is back.` }));
    settle(tok, o.ok);
    report(o);
    if (!o.ok) setCalendarItems((prev) => [...prev, item]);
    replan();
  };

  /* Focus: a finished round is logged against the work it was for; a block started on the spot is a real event
     from now, so the planner works around it. */
  /* Credited once on the server (the study ledger, SF1). No replan per round: the next planner run reads the new
     progress, and the cockpit is re-read shortly after (OWN_REFRESH), so the screen shows it. */
  /* QUIET (2026-09-28: "still says that it logs x amount of overtime"): the time is counted without a word. Every round,
     every minute of overtime and every exit credited its minutes with a toast ("Logged 3 min of focus"), which in flow
     is a stream of interruptions. Only a failure is said. */
  // the last Focus log in flight: a replan after Finish waits for it, so the plan counts the minutes just studied
  const lastFocusLog = useRef<Promise<unknown>>(Promise.resolve());
  const onLogFocus = (l: FocusLog) => {
    lastFocusLog.current = callServer('log_focus_session', l)
      .then((res) => {
        const err = serverError(res);
        if (err) { toast('Focus time not saved: ' + err, { tone: 'warn' }); return; }
        // Today says it at once (the next cockpit read carries the same minutes from the log)
        const r = res?.result || res || {};
        const course = String(r.course || l.course || 'General'), min = Number(r.minutesLogged) || 0;
        if (min > 0) setStudiedToday((st) => { const b = { ...(st?.byCourse || {}) }; b[course] = (b[course] || 0) + min; return { total: (st?.total || 0) + min, byCourse: b }; });
      })
      .catch((e) => toast('Focus time not saved: ' + (e?.message || 'check the connection.'), { tone: 'warn' }));
  };
  /* WORK ON WHAT YOU CHOOSE, NOW (2026-10-01, the student: "I want to be able to do what I want to do, and that is accounted
     in the engine ... it replaces what is there"): a real study block for that work from now, for as long as asked, over
     whatever the planner had there (released and planned again, never missed). Its time counts on that work. */
  const onWorkNow = async (spec: { taskId: string | null; title: string; courseCode: string | null; minutes: number }): Promise<string | null> => {
    const o = await send('work_now', { taskId: spec.taskId || undefined, title: spec.title, course: spec.courseCode || undefined, minutes: spec.minutes },
      (res) => res?.result?.message || res?.message || 'Started.');
    report(o);
    if (!o.ok) return null;
    replan();
    return (o.res?.result?.eventId as string) || null;
  };
  const onStartNow = (f: { title: string; courseCode: string | null; minutes: number }) => {
    const start = new Date();
    void onAddEvent({ title: f.title, courseCode: f.courseCode, category: 'other', startIso: start.toISOString(), endIso: new Date(start.getTime() + f.minutes * 60000).toISOString() });
  };

  /* A pasted plan: every item through the same door as adding it by hand, the engine once at the end, and one Undo
     that takes all of it back. */
  const onImport = async (plan: { work: WorkSpec[]; events: EventSpec[]; updates: PlanUpdate[] }): Promise<boolean> => {
    const undos: (() => Promise<string>)[] = [];
    const failed: string[] = [];
    const chunkNotes: string[] = [];
    for (const w of plan.work) {
      const o = await send('add_task', workParams(w, true), () => '', (res) => (res?.taskId ? { action: 'delete_task', params: { taskId: res.taskId, confirm: true, skipEngine: true }, said: '' } : null));
      if (o.ok && o.undo) undos.push(o.undo); else if (!o.ok) failed.push(w.title);
      if (o.ok && o.res?.chunkWarning) chunkNotes.push(`${w.title}: ${o.res.chunkWarning}`);
    }
    for (const e of plan.events) {
      const o = await send('create_event', eventParams(e, true), () => '', (res) => eventInverse(res, '', true));
      if (o.ok && o.undo) undos.push(o.undo); else if (!o.ok) failed.push(e.title);
    }
    for (const u of plan.updates) {
      const cur = tasks.find((t) => t.id === u.taskId);
      const params = u.setHours !== undefined ? { taskId: u.taskId, estHours: u.setHours } : { taskId: u.taskId, deltaHours: u.deltaHours };
      const back = u.setHours !== undefined ? { taskId: u.taskId, estHours: (cur?.estimatedMinutes || 0) / 60 } : { taskId: u.taskId, deltaHours: -(u.deltaHours || 0) };
      const o = await send('update_task', params, () => '', () => ({ action: 'update_task', params: back, said: '' }));
      if (o.ok && o.undo) undos.push(o.undo); else if (!o.ok) failed.push(u.title);
    }
    const added = plan.work.length + plan.events.length + plan.updates.length - failed.length;
    replan();
    if (added === 0) { toast('Nothing was added: ' + failed.join(', '), { tone: 'warn', duration: 8000 }); return false; }
    toast(`Added ${added} item${added === 1 ? '' : 's'}${failed.length ? `; not added: ${failed.join(', ')}` : ''}. The planner is booking the time.${chunkNotes.length ? ' ' + chunkNotes.join(' ') : ''}`, {
      tone: failed.length || chunkNotes.length ? 'warn' : 'plain',
      undo: async () => {
        for (const u of undos.reverse()) await u();
        replan();
        return 'The pasted plan is taken back.';
      },
    });
    return true;
  };

  /* One catch-up debt removed (the student does not owe it); Undo puts that exact record back. */
  const onDismissDebt = async (key: string) => {
    const o = await send('dismiss_debt', { key }, (res) => res?.message || 'Removed.',
      (res) => (res && res.record ? { action: 'restore_debt', params: { key, record: res.record }, said: 'It is back in the plan.' } : null));
    report(o, () => refreshCatchUp());
    if (o.ok) { refreshCatchUp(); replan(); }
  };

  /* Catch-up is booked only when the student asks (Q13, 2026-09-29: catch-up blocks "ate up the whole day tomorrow"):
     book_debt books one item, or unbooks it (booked false); the reply says where it landed, and Undo reverses it. */
  const onBookDebt = async (key: string, booked: boolean) => {
    const o = await send('book_debt', { key, booked }, (res) => res?.message || (booked ? 'Booked.' : 'Not booked.'),
      (res) => (res && res.undo ? { action: res.undo.action, params: res.undo.params, said: booked ? 'Not booked.' : 'Booked again.' } : null));
    report(o, () => refreshCatchUp());
    if (o.ok) { refreshCatchUp(); replan(); }
  };

  const onRepayCatchUp = async (course: string, minutes: number) => {
    const hours = (minutes / 60).toFixed(2);
    const o = await send('repay_debt', { course, hours }, () => `Logged ${minutes} min for ${course}.`,
      () => ({ action: 'add_debt', params: { course, hours, reason: 'Undo of a logged catch-up', skipSchedule: true }, said: 'Back in the plan.' }));
    report(o, refreshCatchUp);
    await refreshCatchUp();
    if (o.ok) replan();
  };

  /* ── THE TIMETABLE MAY NOT GO STALE SILENTLY (2026-09-28) ──
     The Prestanda lectures sat on Matris's events for a day after the repair was pushed: the scheduled syncs did not
     get to it and nothing said so. Opening the app now asks when the timetable was last read (TIMEEDIT_LAST_SYNC); if
     never, if the last read failed, or if it is older than TIMETABLE_STALE_MS, it is read now, in the background, and
     the plan follows. Once per app load. */
  const timetableChecked = useRef(false);
  const [lastSync, setLastSync] = useState<TimetableSync | null>(null);
  const catchUpTimetable = async () => {
    if (timetableChecked.current) return;
    timetableChecked.current = true;
    try {
      const f = await callServer('get_timeedit_feeds', {});
      const last: TimetableSync | null = f && f.lastSync ? f.lastSync : null;
      setLastSync(last);
      if (!f || !f.feeds || !Object.keys(f.feeds).length || !timetableStale(last, Date.now())) return;
      const askedAt = moment();
      const res = await callServer('sync_timeedit', {});
      /* the plan the read just made is drawn at once, before the next round trip (Q102): a replan waiting only for work
         the plan had not seen looks at it when the line of writes empties, and this read planned that work */
      if (res && res.status === 'success' && (res.state || res.calendarEvents)) hydrate(res.state || res, { pace: false, askedAt });
      else replan();
      const again = await callServer('get_timeedit_feeds', {}).catch(() => null);
      if (again && again.lastSync) setLastSync(again.lastSync);
    } catch { /* the next load asks again */ }
  };

  // ── timetable sync (no opposite: it re-reads the source) ──
  const onSyncCourseFeed = async (courseCode: string, url: string) => {
    toast(`Reading ${courseCode}’s timetable…`);
    try {
      const askedAt = moment();
      const res = await callServer('sync_timeedit', { courseCode, url });
      const err = serverError(res);
      const detail = res?.feedOutcome?.ok === false
        ? `Could not read the timetable for ${courseCode} (${res.feedOutcome.reason}). Check the link.`
        : res?.feedOutcome?.events === 0
          ? `${courseCode} was read, but its timetable has no events. Check that the link covers this term.`
          : res?.message || `${courseCode} timetable read.`;
      if (res && res.status === 'success' && (res.state || res.calendarEvents)) hydrate(res.state || res, { pace: false, askedAt });
      else replan();
      toast(detail, err ? { tone: 'warn', duration: 8000 } : {});
      callServer('get_timeedit_feeds', {}).then((f) => { if (f && f.lastSync) setLastSync(f.lastSync); }).catch(() => {});
    } catch (e: any) {
      toast(`Could not read ${courseCode}’s timetable: ` + (e?.message || 'check the link.'), { tone: 'warn' });
    }
  };

  // ── catch-up by hand (the old header's +45m / -45m) ──
  const onNudgeCatchUp = async (minutes: number) => {
    const hours = (Math.abs(minutes) / 60).toFixed(2);
    const course = catchUpCourses[0]?.course || 'General';
    const o = minutes > 0
      ? await send('add_debt', { course, hours, reason: 'Added by hand' }, () => `Added ${minutes} min of catch-up.`,
          () => ({ action: 'repay_debt', params: { course, hours }, said: 'Taken back.' }))
      : await send('repay_debt', { course, hours }, () => `Logged ${-minutes} min of catch-up as done.`,
          () => ({ action: 'add_debt', params: { course, hours, reason: 'Undo of a logged catch-up', skipSchedule: true }, said: 'Back in the plan.' }));
    report(o, refreshCatchUp);
    await refreshCatchUp();
    if (o.ok) replan();
  };

  /* A JSON snapshot of what the app holds, and bringing one back: only open work that is not here yet is added. */
  const snapshot = () => ({ courses, calendarItems, tasks, studyBlocks, pace, catchUpMinutes, version: 6, exportedAt: new Date().toISOString() });
  const onImportSnapshot = (json: string) => {
    try {
      const data = JSON.parse(json);
      const fresh = (data.tasks || []).filter((t: TaskItem) => t && !t.isDone && !tasks.some((x) => x.title === t.title));
      fresh.forEach((t: TaskItem) => {
        const c = courses.find((x) => x.id === t.courseId) || data.courses?.find((x: Course) => x.id === t.courseId);
        void onAddWork({ title: t.title, courseCode: c ? c.code : 'General', category: t.category, dueIso: t.dueDate || undefined, hours: Math.max(0.5, Math.round(((t.estimatedMinutes || 180) / 60) * 2) / 2) });
      });
      toast(fresh.length ? `Adding ${fresh.length} open item${fresh.length === 1 ? '' : 's'} from the snapshot.` : 'Everything open in that snapshot is already here.');
    } catch {
      toast('That file is not a StudyFlow snapshot.', { tone: 'warn' });
    }
  };

  // ── what the screens draw ──
  const todayStr = new Date().toDateString();
  // the badge counts what Today's header counts (todayModel isBlockLeft): not done, not over, no lecture satellites
  const blocksLeftToday = useMemo(() => studyBlocks.filter((b) => new Date(b.startTime).toDateString() === todayStr && !b.isCompleted
    && new Date(b.endTime).getTime() > Date.now() && b.type !== 'pre_read' && b.type !== 'post_review').length, [studyBlocks, todayStr]);
  /* what Work shows is one card per requirement (Q101), so the badge counts requirements and loose work, not every step
     of an assignment (design round 4: "Work 18" over a dozen cards) */
  const openWork = useMemo(() => new Set(tasks.filter((t) => !t.isDone).map((t) => reqKeyOf(t) || t.id)).size, [tasks]);
  const counts = { today: blocksLeftToday, work: openWork };
  const entry = overlay?.kind === 'entry' ? overlay.entry : null;
  const entryBlock = entry && entry.source === 'block' ? studyBlocks.find((b) => b.id === entry.id) : undefined;
  const entryItem = entry && entry.source === 'calendar' ? calendarItems.find((i) => i.id === entry.id) : undefined;
  // the engine compares task ids with '-' and '_' dropped and case folded (scheduling_engine.js taskIndex), so this does
  const idKey = (id: string) => id.replace(/[-_]/g, '').toLowerCase();
  // a deadline drawn from its work (deadlineFor) opens that work
  const entryTask = entryBlock?.taskId ? tasks.find((t) => idKey(t.id) === idKey(entryBlock.taskId!))
    : entryItem ? tasks.find((t) => t.linkedEventId === entryItem.id || (!!entryItem.deadlineFor && t.id === entryItem.deadlineFor)) : undefined;
  const close = () => setOverlay(null);
  const activity = useActivity();
  /* the page's copy is the server's cache, which a change always retires: it IS the current plan, so only a copy from this
     device (or nothing yet) is "updating" */
  const updating = planSource === 'device' || planSource === 'none';
  /* a change not saved yet outranks every other state (S11, the student: "sometimes not even saving"): it stays on
     screen until the server has it, through a replan or another save */
  const status: 'replanning' | 'saving' | 'waiting' | 'syncing' | 'updating' | null = waitingCount > 0 ? 'waiting'
    : isRebalancing || activity.replan > 0 ? 'replanning'
    : activity.save > 0 ? 'saving' : activity.sync > 0 ? 'syncing' : updating && !bootFailed ? 'updating' : null;
  const statusWords = status === 'waiting' ? `${waitingCount} change${waitingCount === 1 ? '' : 's'} not saved yet, retrying`
    : status === 'updating' && planSource === 'device' && planAt ? `Updating, showing ${planAgeWords(planAt)}` : null;
  const hasPlan = planSource !== 'none';
  const marks = useMemo(() => (planChanges ? changeMarks(planChanges.diff, Date.now()) : null), [planChanges]);

  /* THE COMMAND PALETTE AND THE KEYBOARD (Q60) */
  const paletteOpen = overlay?.kind === 'palette';
  const paletteItems = useMemo(() => (paletteOpen ? buildPalette({
    tasks, courses, nowMs: Date.now(), darkMode, wide, hasFit: !!fitView, catchUp: catchUpCourses.length > 0, triage: triageCount,
    today: buildTimeline(calendarItems, studyBlocks, Date.now(), Date.now()).filter((e) => !isSleepEntry(e)),
  }).filter((it) => aiAdv || (it.id !== 'do:paste' && it.id !== 'do:ai')) : []), [paletteOpen, aiAdv, tasks, courses, darkMode, wide, fitView, catchUpCourses, triageCount, calendarItems, studyBlocks]);
  const runAction = (a: PaletteAction) => {
    switch (a) {
      case 'focus': setFocus({}); break;
      case 'add': setOverlay({ kind: 'add' }); break;
      case 'add-work': setOverlay({ kind: 'add', tab: 'work' }); break;
      case 'add-session': setOverlay({ kind: 'add', tab: 'session' }); break;
      case 'add-exam': setOverlay({ kind: 'add', tab: 'exam' }); break;
      case 'add-event': setOverlay({ kind: 'add', tab: 'event' }); break;
      case 'paste': setOverlay({ kind: 'add', tab: 'paste' }); break;
      case 'replan': replan({ announce: true }); break;
      case 'compact': replan({ compact: true, announce: true }); break;
      case 'ai': setOverlay({ kind: 'ai' }); break;
      case 'triage': setOverlay({ kind: 'triage' }); break;
      case 'catchup': setOverlay({ kind: 'catchup' }); break;
      case 'fit': setOverlay({ kind: 'fit' }); break;
      case 'groups': setOverlay({ kind: 'groups' }); break;
      case 'tools': setOverlay({ kind: 'tools' }); break;
      case 'theme': setDarkMode((d) => !d); break;
      case 'wide': setWide((v) => !v); break;
      case 'keys': setOverlay({ kind: 'keys' }); break;
      case 'focus_report': setOverlay({ kind: 'focus_report' }); break;
    }
  };
  const onRunPalette = (it: PaletteItem, focusIt: boolean) => {
    if (focusIt && it.focusKey) { setFocus({ pick: it.focusKey }); return; }
    const r = it.run;
    if (r.kind === 'tab') setTab(r.tab);
    else if (r.kind === 'day') openDay(r.offset);
    else if (r.kind === 'task') openTaskInWork(r.taskId);
    else if (r.kind === 'entry') setOverlay({ kind: 'entry', entry: r.entry });
    else runAction(r.action);
  };
  const TABS: ('today' | 'week' | 'work' | 'courses')[] = ['today', 'week', 'work', 'courses'];
  useShortcuts(!focus, {
    palette: () => setOverlay({ kind: 'palette' }),
    keys: () => setOverlay({ kind: 'keys' }),
    tab: (i) => { if (TABS[i]) setTab(TABS[i]); },
    today: () => openDay(0),
    add: () => setOverlay({ kind: 'add' }),
    focus: () => setFocus({}),
    undo: () => undoLast(),
  });

  if (focus) {
    return <FocusView blockId={focus.blockId} pickKey={focus.pick} studyBlocks={studyBlocks} courses={courses} tasks={tasks} onBlockDone={onBlockDone} onReflect={onReflect} onExit={() => setFocus(null)}
      onLogFocus={onLogFocus} onTaskDone={onTaskDone} onAdjustHours={onAdjustHours} onStartNow={onStartNow} onUpdateQuantity={onUpdateQuantity}
      resume={focus.resume} checkin={focus.checkin} startChoosing={focus.choose} onRestOfDay={onPause} onOpenWork={openTaskInWork} onDoNow={onDoNowInFocus} onWorkNow={onWorkNow}
      focusDays={focusDays} onOpenReport={() => setOverlay({ kind: 'focus_report' })}
      energy={PACE_ENERGY[pace]} calendarItems={calendarItems} sleep={{ start: lim.sleepStart, end: lim.sleepEnd }}
      studiedTodayMin={studiedToday ? Math.round(studiedToday.total) : null} dayLimitMin={outlook && typeof outlook.dailyLimitMin === 'number' ? outlook.dailyLimitMin : null}
      // a session finished (Q80): the plan is asked again from now, around what was really studied
      onFinished={() => { void lastFocusLog.current.catch(() => {}).then(() => replan()); }} />;
  }

  return (
    <div className="min-h-screen bg-ground text-ink">
      {/* the moving bar answers a tap only (2026-10-12, the student: "seeing the bar moving and never ending is quite
          annoying"): it ran for every replan, timetable read and cached-plan refresh, which the header already says in
          words, and even while changes sat offline with nothing on its way */}
      <ActivityBar active={activity.save > 0} />
      <AppHeader
        status={status}
        statusWords={statusWords}
        tab={tab}
        onTab={setTab}
        pace={pace}
        energyCaps={energyCaps}
        allIn={allIn}
        onAllIn={onAllIn}
        dailyLimitMin={outlook && typeof outlook.dailyLimitMin === 'number' ? outlook.dailyLimitMin : null}
        usualLimitMin={usualLimitMin}
        serverPace={serverPace}
        chunkMin={lim.chunkMin}
        maxChunks={lim.maxChunks}
        onPace={onPace}
        catchUpMinutes={catchUpMinutes}
        onOpenCatchUp={() => setOverlay({ kind: 'catchup' })}
        isDarkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onAdd={() => setOverlay({ kind: 'add' })}
        onReplan={() => replan({ announce: true })}
        onCompact={() => replan({ compact: true, announce: true })}
        isRebalancing={isRebalancing}
        wide={wide}
        onOpenTriage={() => setOverlay({ kind: 'triage' })}
        triageCount={triageCount}
        counts={counts}
        onFocus={() => setFocus({})}
        onSession={() => setOverlay({ kind: 'add', tab: 'session' })}
        onProgress={() => setTab('courses')}
        onPastePlan={aiAdv ? () => setOverlay({ kind: 'add', tab: 'paste' }) : undefined}
        onAi={aiAdv ? () => setOverlay({ kind: 'ai' }) : undefined}
        onGroups={() => setOverlay({ kind: 'groups' })}
        onTools={() => setOverlay({ kind: 'tools' })}
        onFocusReport={() => setOverlay({ kind: 'focus_report' })}
        onToggleWide={() => setWide((v) => !v)}
        onNudgeCatchUp={onNudgeCatchUp}
        onSearch={() => setOverlay({ kind: 'palette' })}
        onKeys={() => setOverlay({ kind: 'keys' })}
      />

      <WideContext.Provider value={wide}>
      <main className="w-full pb-24 lg:pb-16">
        {bootFailed && (
          <div id="boot-failed-banner" role="alert" className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control bg-attention-soft px-4 py-2.5 text-small text-attention sm:mx-6 lg:mx-auto lg:max-w-6xl">
            <span>{bootOffline
              ? (hasPlan && planAt
                ? `No connection. This is your plan as of ${planAgeWords(planAt)}; it updates by itself when the connection is back.`
                : 'No connection. Your plan appears by itself when the connection is back.')
              : `Your planner answered with an error, so this may be out of date: ${bootFailed}`}</span>
            <Button size="sm" onClick={() => readLiveRef.current()}>Try now</Button>
          </div>
        )}

        {liveFocus && <LiveFocusBar live={liveFocus} onResume={resumeFocus} />}
        {studyNow?.source === 'harness' && <StudyNowChip now={studyNow} />}
        {/* nothing to draw yet (no copy in the page or on this device): the shape of Today, not an empty day */}
        {!hasPlan && !bootFailed && (tab === 'today' || tab === 'week' || tab === 'work' || tab === 'courses') && <BootSkeleton />}
        <LivePopoutKeeper live={liveFocus} onLive={setLiveFocus} />

        {hasPlan && tab === 'today' && (
          <TodayView
            key={`today-${todayOffset}-${todayNonce}`}
            sleep={{ start: lim.sleepStart, end: lim.sleepEnd }}
            initialDayOffset={todayOffset}
            calendarItems={calendarItems}
            studyBlocks={studyBlocks}
            tasks={tasks}
            courses={courses}
            paceCapMin={paceDayMinutes(pace, energyCaps, serverPace, lim.chunkMin, lim.maxChunks)}
            allIn={allIn}
            catchUpMinutes={catchUpMinutes}
            quietCatchUpMin={catchUpCourses.reduce((n, c) => n + (c.quietMin || 0), 0)}
            triageCount={triageCount}
            onOpenCatchUp={() => setOverlay({ kind: 'catchup' })}
            onOpenTriage={() => setOverlay({ kind: 'triage' })}
            onOpenEntry={(e) => setOverlay({ kind: 'entry', entry: e })}
            onBlockDone={onBlockDone}
            onDefer={onDefer}
            onNotNow={onNotNow}
            onLecture={(entryId, status) => { const item = calendarItems.find((i) => i.id === entryId); if (item) void onLecture(item, status); }}
            deferLabel={deferLabel}
            onPause={onPause}
            onFocus={(id) => setFocus({ blockId: id })}
            onChooseWork={() => setFocus({ choose: true })}
            onOpenWork={() => setTab('work')}
            onOpenWeek={() => setTab('week')}
            onReplan={() => replan()}
            onToast={(m) => toast(m)}
            outlook={outlook}
            recap={recap}
            clearedToday={clearedToday}
            studiedToday={studiedToday}
            focusDays={focusDays} onOpenFocusReport={() => setOverlay({ kind: 'focus_report' })}
            onReleaseCleared={onReleaseCleared}
            onSetDailyLimit={onSetDailyLimit}
            onAddAt={(prefill) => setOverlay({ kind: 'add', tab: 'session', prefill })}
            fit={fitView}
            fitShortMin={fitView ? fitView.shortMin : 0}
            fitKept={!!fitView && !fitNeedsYou}
            onOpenFit={() => setOverlay({ kind: 'fit' })}
            onOpenProgress={() => setTab('courses')}
            onAddWork={() => setOverlay({ kind: 'add', tab: 'work' })}
            planChanges={planChanges}
            changeMarks={marks}
            onDismissPlanChanges={() => setPlanChanges(null)}
            dayDoneAt={dayDoneAt}
          />
        )}

        {hasPlan && tab === 'week' && (
          <WeekView
            projection={outlook && Array.isArray(outlook.days) ? outlook.days : null}
            calendarItems={calendarItems}
            studyBlocks={studyBlocks}
            focusDays={focusDays}
            tasks={tasks}
            courses={courses}
            lim={allIn ? lim : paceLim}
            allIn={allIn}
            onOpenDay={(offset) => openDay(offset)}
            onOpenEntry={(e) => setOverlay({ kind: 'entry', entry: e })}
            onAddAt={(prefill) => setOverlay({ kind: 'add', tab: 'session', prefill })}
            onOpenGroups={() => setOverlay({ kind: 'groups' })}
            planChanges={planChanges}
            changeMarks={marks}
            onDismissPlanChanges={() => setPlanChanges(null)}
          />
        )}

        {hasPlan && tab === 'work' && (
          <WorkView
            tasks={tasks}
            courses={courses}
            studyBlocks={studyBlocks}
            onTaskDone={onTaskDone}
            onAdjustHours={onAdjustHours}
            onDeleteTask={onDeleteTask}
            onDoToday={onDoToday}
            onLeanIn={onLeanIn}
            onStopLean={onStopLean}
            onSkipTask={onSkipTask}
            onAdd={() => setOverlay({ kind: 'add', tab: 'work' })}
            onToast={(m) => toast(m)}
            onUpdateQuantity={onUpdateQuantity}
            onExamAnswer={onExamAnswer}
            onNotExam={onNotExam}
            onFocusPick={(key) => setFocus({ pick: key })}
            openTaskId={workOpenId}
            onOpened={() => setWorkOpenId(null)}
            fit={fitView}
            onOpenFit={() => setOverlay({ kind: 'fit' })}
            waits={outlook && outlook.waits ? outlook.waits : null}
          />
        )}

        {hasPlan && tab === 'courses' && (
          <ProgressView courses={courses} fit={fitView} onOpenFit={() => setOverlay({ kind: 'fit' })}
            onOpenAi={(courseId) => setOverlay({ kind: 'ai', courseId })} onAdjustHours={onAdjustHours} onTaskDone={onTaskDone}
            onFocusPick={(key) => setFocus({ pick: key })} refreshKey={progressKey} allIn={allIn} onOpenSettings={(id) => setCourseSettingsId(id)} onAddCourse={() => setAddCourseNonce((n) => n + 1)} />
        )}
        {hasPlan && tab === 'courses' && (
          <CoursesView
            courses={courses}
            inFlightRemovals={inFlightRemovalsRef}
            onUpdateCourses={(next) => { setCourses(next); coursesRef.current = next; replan(); }}
            onSaveCourseSettings={(next) => { setCourses(next); coursesRef.current = next; }}
            onSyncCourseFeed={onSyncCourseFeed}
            lastSync={lastSync}
            onReplan={() => replan()}
            openCourseId={courseSettingsId}
            onOpenHandled={() => setCourseSettingsId(null)}
            addNonce={addCourseNonce}
          />
        )}

        {tab === 'settings' && (
          <SettingsView
            onSaved={() => { loadSettings(); replan(); }}
            isDarkMode={darkMode}
            onSetDarkMode={setDarkMode}
            isFullWidth={wide}
            onSetFullWidth={setWide}
            onOpenGroups={() => setOverlay({ kind: 'groups' })}
            onOpenTools={() => setOverlay({ kind: 'tools' })}
          />
        )}
      </main>
      </WideContext.Provider>

      <BottomNav tab={tab} onTab={setTab} counts={counts} />

      <AddSheet
        open={overlay?.kind === 'add'}
        onClose={close}
        initialTab={overlay?.kind === 'add' ? overlay.tab : undefined}
        prefill={overlay?.kind === 'add' ? overlay.prefill || null : null}
        initialReply={overlay?.kind === 'add' ? overlay.reply : undefined}
        calendarItems={calendarItems}
        studyBlocks={studyBlocks}
        courses={courses}
        tasks={tasks}
        priors={priors}
        onAddWork={onAddWork}
        onAddEvent={onAddEvent}
        onImport={onImport}
        onOpenCourses={() => setTab('courses')}
      />

      {entry && (
        <BlockSheet
          entry={entry}
          onClose={close}
          courses={courses}
          item={entryItem}
          task={entryTask}
          harnessPurpose={harnessPurpose(entryBlock)}
          harnessLectureId={entryBlock ? prepClassOf(entryBlock, calendarItems)?.id ?? null : null}
          reflection={entryBlock?.reflection ?? null}
          onBlockDone={(id, done) => { onBlockDone(id, done); setOverlay((o) => (o && o.kind === 'entry' ? { kind: 'entry', entry: { ...o.entry, state: done ? 'done' : 'past' } } : o)); }}
          onReflect={onReflect}
          onDefer={onDefer}
          onNotNow={onNotNow}
          deferLabel={deferLabel}
          moveToDay={moveToDayFor}
          moveClash={moveClashAt}
          deferTo={deferToFor}
          onMove={onMoveBlock}
          onFocus={(id) => setFocus({ blockId: id })}
          onDoNow={onDoNow}
          onLecture={(item, status) => { onLecture(item, status); setOverlay((o) => (o && o.kind === 'entry' ? { kind: 'entry', entry: status === 'skipped' ? { ...o.entry, skipped: true } : o.entry.skipped ? { ...o.entry, skipped: undefined } : { ...o.entry, state: status === 'missed' ? 'missed' : 'past' } } : o)); }}
          onExercises={onExercises}
          onOpenWork={() => (entryTask ? openTaskInWork(entryTask.id) : setTab('work'))}
          onOpenTask={openTaskInWork}
          onCustomizePrep={onCustomizePrep}
          onDeleteEvent={entryItem?.deadlineFor ? undefined : onDeleteEvent}
          onKindChanged={() => { close(); replan({ announce: true }); }}
        />
      )}

      {overlay?.kind === 'triage' && (
        <TriageInboxModal isOpen onClose={close} onCountChange={setTriageCount} onResolved={() => replan()} />
      )}

      <GroupsSheet open={overlay?.kind === 'groups'} onClose={close} courses={courses} onChanged={() => replan()} toast={toast} />
      <ToolsSheet open={overlay?.kind === 'tools'} onClose={close} snapshot={snapshot} onImport={onImportSnapshot} onRefresh={() => replan({ announce: true })} />

      <FocusReport open={overlay?.kind === 'focus_report'} onClose={close} focusDays={focusDays}
        onOpenSettings={() => { close(); setTab('settings'); }}
        onShaped={() => { loadSettings(); replan({ announce: true }); }} />

      <AiSheet open={overlay?.kind === 'ai'} onClose={close} courses={courses} tasks={tasks}
        courseId={overlay?.kind === 'ai' ? overlay.courseId || null : null}
        onReviewPlan={(reply) => setOverlay({ kind: 'add', tab: 'paste', reply })}
        onUpdateQuantity={onUpdateQuantity}
        onChanged={() => window.dispatchEvent(new CustomEvent('studyflow:wrote', { detail: { action: 'passport_apply_patch' } }))} />

      <CommandPalette open={paletteOpen} items={paletteItems} onRun={onRunPalette} onClose={close} />
      <KeysSheet open={overlay?.kind === 'keys'} onClose={close} />

      <FitPlanSheet open={overlay?.kind === 'fit'} view={fitView} courses={courses} onClose={close}
        onDefer={onFitDefer} onSpare={onFitSpare} onSetLimit={onSetDailyLimit} onAllIn={() => onAllIn(true)} onKeep={onFitKeep}
        allInOn={allIn} onLeanIn={(id) => onLeanIn(id, { until: 'due' })} onSetNeed={(id, delta) => onAdjustHours(id, delta)} />

      {overlay?.kind === 'catchup' && <CatchUpSheet onClose={close} courses={courses} onBook={onBookDebt} onDismiss={onDismissDebt} onLog={onRepayCatchUp} />}
    </div>
  );
}
