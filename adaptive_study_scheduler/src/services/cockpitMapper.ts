import type {
  CalendarItem,
  Course,
  DailyCapacityMode,
  EventCategory,
  EventStatus,
  PriorityLevel,
  StudyBlock,
  StudyBlockType,
  TaskItem,
} from '../types';
import { toFocusDays } from './focusDay';
import { paceFromEnergy } from './pace';
import { INITIAL_EVENT_TYPES } from '../data/eventTypes';

/* ── The backend's shape, as measured from live Google Apps Script ───────────────────── */

export interface CockpitDayStreamEntry {
  id: string;
  type?: string;
  title?: string;
  course?: string;
  startMs?: number;
  endMs?: number;
  timeFormatted?: string;
  durationMin?: number;
  isActive?: boolean;
  isUpcoming?: boolean;
  isPast?: boolean;
  isSatellite?: boolean;
  satelliteType?: string;
  isUngrouped?: boolean;
  reflection?: string;
  consecutiveStuck?: number;
  status?: string;
  whyThisBlockExists?: string;
  decisions?: unknown[];
  room?: string;
}

export interface CockpitTask {
  id: string;
  /** the server assumed the date: the task was created without one (F-56, D-19) */
  dueAtAssumed?: boolean;
  title?: string;
  course?: string;
  kind?: string;
  estHours?: number;
  totalChunks?: number;
  completedChunks?: number;
  completed?: boolean;
  dueAtMs?: number;
  consecutiveStuck?: number;
  driftTier?: string;
  qty?: { unit?: string; total?: number; done?: number; perHour?: number | null; since?: number; log?: { t: number; done: number }[] } | null;
  chunkMin?: number | null;
  completedReason?: string | null;
  examRole?: string | null;
  examResult?: string | null;
}

export interface CockpitFlightPlanEntry {
  taskId?: string;
  id?: string;
  course?: string;
  title?: string;
  kind?: string;
  totalChunks?: number;
  completedChunks?: number;
  remainingChunks?: number;
  remainingHours?: number;
  burnRate?: number;
  pacingStatus?: string;
  pacingMessage?: string;
}

export interface CockpitDeficitTelemetry {
  hasDeficit?: boolean;
  deficitChunks?: number;
  deficitHours?: number;
  totalDemandChunks?: number;
  totalCapacityChunks?: number;
  affectedTask?: string;
  message?: string;
  /** The engine's projection of the next days (scheduling_engine.js _forecastOutlook; outlookModel.ts). */
  outlook?: unknown;
}

export interface CockpitContainer {
  id: string;
  name?: string;
  courseFilter?: string;
  matchTokens?: string[];
  rules?: Record<string, unknown>;
}

export interface CockpitState {
  status?: string;
  action?: string;
  energyScore?: number;
  activeFocusSession?: unknown;
  upcomingSession?: unknown;
  dayStream?: CockpitDayStreamEntry[];
  openTasks?: CockpitTask[];
  completedTasks?: CockpitTask[];
  flightPlan?: CockpitFlightPlanEntry[];
  deficitTelemetry?: CockpitDeficitTelemetry;
  containers?: CockpitContainer[];
  timeEditFeeds?: Record<string, string>;
  /** `COURSE_APP_PALETTE` (rules.js), served so the UI needs no palette of its own. */
  coursePalette?: string[];
  /** when the planner last ran (Q102): open work created after it is work the plan has never seen */
  lastEngineRunMs?: number | null;
  cacheAgeMs?: number;
  isCached?: boolean;
  [key: string]: unknown;
}

/** The plan is older than some of the work (Q102): an open task was created after the planner last ran. Never guessed:
 *  without the stamp, or a task's createdAt, nothing is said. */
export function hasUnplannedWork(c: CockpitState | null | undefined): boolean {
  const ran = Number(c && c.lastEngineRunMs) || 0;
  if (!ran) return false;
  return ((c && c.openTasks) || []).some((t) => {
    const at = Date.parse(String((t as { createdAt?: unknown }).createdAt || ''));
    return isFinite(at) && at > ran;
  });
}

/* ── Utility Functions ─────────────────────────────────────────────────────────────── */

export function msToIso(ms: number | undefined): string {
  return typeof ms === 'number' && isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

const CATEGORY_BY_TYPE: Record<string, EventCategory> = {
  lecture: 'lecture',
  föreläsning: 'lecture',
  forelasning: 'lecture',
  exam: 'exam',
  tentamen: 'exam',
  tenta: 'exam',
  assignment: 'assignment',
  inlämning: 'assignment',
  inlamning: 'assignment',
  handin: 'assignment',
  homework: 'assignment',
  seminar: 'seminar',
  handledning: 'seminar',
  exercise: 'exercise',
  lab: 'exercise',
  laboration: 'exercise',
};

export function categoryOf(type: string | undefined): EventCategory {
  if (!type) return 'other';
  return CATEGORY_BY_TYPE[type.toLowerCase()] ?? 'other';
}

const BLOCK_TYPE_BY_SATELLITE: Record<string, StudyBlockType> = {
  preread: 'pre_read',
  pre_read: 'pre_read',
  review: 'post_review',
  post_review: 'post_review',
  labprep: 'assignment_milestone',
  exercise: 'quick_drill',
  exercises: 'quick_drill',
  catchup: 'catch_up',
  catchup_block: 'catch_up',
};

export function blockTypeOf(satelliteType: string | undefined): StudyBlockType {
  if (!satelliteType) return 'deep_work';
  return BLOCK_TYPE_BY_SATELLITE[satelliteType.toLowerCase()] ?? 'deep_work';
}

/**
 * The vocabulary of session words, derived from the event-type table rather
 * than written out here.
 *
 * This alternation used to be a literal regex —
 * `/(?:Föreläsning|Handledning|Laboration|Exam|Examination)/i` — which is a code
 * branch on example values: it understood exactly one university's Swedish, and
 * nothing else, no matter what the user's own event types said. `INITIAL_EVENT_TYPES`
 * already carries `matchTokens` per type (the user-editable seed table, the same
 * home MASTER_INSTRUCTION §1 grants `DEFAULT_EVENT_TYPES`), so the words are read
 * from there and a user who renames or adds an event type gets a deriver that
 * follows it.
 *
 * Longest-first so a longer token wins over one of its own prefixes, and the
 * three-character floor drops noise like `fm` that would match inside words.
 *
 * Personal and unclassified types are left out, by their own flags rather than
 * by id. Their tokens are `lunch`, `gym`, `tandläkare`, `möte` — words that
 * describe an item with no course at all, so admitting them here would let
 * "Städning Tandläkare" resolve to a course called Städning. A personal item is
 * not a session, and this deriver only ever answers "which course is this
 * session in".
 */
const EVENT_TYPE_WORDS: string[] = Array.from(
  new Set(
    INITIAL_EVENT_TYPES.filter((t) => !t.isPersonal && !t.isOther)
      .flatMap((t) => t.matchTokens || [])
      .map((w) => String(w).trim().toLowerCase())
      .filter((w) => w.length >= 3)
  )
).sort((a, b) => b.length - a.length);

const escapeForRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* The leading run is `[^\s·:]+` rather than a language-specific letter class:
   any single word that is not a separator, which is the same shape the old
   `[A-Za-z0-9åäöÅÄÖ]+` had but without the assumption that the course is
   written in Swedish. Still one word, deliberately — the multi-word case is
   what the `·` tag above is for, and widening this would make the fallback
   swallow prefixes like "Study block: ". */
const COURSE_BEFORE_SESSION_WORD = EVENT_TYPE_WORDS.length
  ? new RegExp(`^([^\\s·:]+)\\s+(?:${EVENT_TYPE_WORDS.map(escapeForRegex).join('|')})\\b`, 'i')
  : null;

/**
 * Intelligent course code extractor:
 * Resolves the true course code whether from explicit tag or block title.
 */
export function extractRealCourse(title: string | undefined, rawCourse: string | undefined): string {
  const t = title || '';
  const c = rawCourse || '';

  if (c && !c.includes('🎯') && !c.includes('🔁') && !c.includes('·') && c !== 'General') {
    return c.trim();
  }
  // Match '· CourseName:' or '· CourseName'
  const m1 = t.match(/·\s*([^:·\n]+?)(?::|\s*·|$)/);
  if (m1) return m1[1].trim();

  // Match 'CourseName <session word>', e.g. 'Reglerteknik Lecture 3'
  const m2 = COURSE_BEFORE_SESSION_WORD ? t.match(COURSE_BEFORE_SESSION_WORD) : null;
  if (m2) return m2[1].trim();

  return c || 'General';
}

/**
 * Per-course colours come from `rules.js`, through the cockpit state.
 *
 * This module used to own an eight-value `PALETTE` of its own, which made the
 * app a second source of truth for a value that only the app displays — so the
 * palette could drift from the backend with nothing able to notice, and the
 * eight colours were simply whatever looked reasonable when they were written.
 * `COURSE_APP_PALETTE` (rules.js) is the SSOT now and arrives as
 * `cockpit.coursePalette`, twelve distinguishable hues.
 *
 * The fallback exists so a backend that predates the field — or the dev
 * sandbox, which mocks responses — still renders courses in distinct colours
 * rather than all in one. It is a bootstrap default, not a second SSOT: it is
 * only reached when the real palette is absent or unusable, and the colours are
 * a subset of the rules.js set so a course keeps its colour either way.
 */
const PALETTE_FALLBACK = ['#2563EB', '#7C3AED', '#DB2777', '#EA580C', '#92400E', '#475569', '#C026D3', '#1E3A8A'];

/* ONE COLOUR PER COURSE, AND THE STUDENT'S PICK WINS (2026-09-28: "why are my colours that I even chose not respected").
   Two causes, both here. (1) The first paint (the cockpit inlined in the page) runs before the saved course settings
   are read, so every course got a palette colour; the next hydrate applied the saved colour and then let that earlier
   in-memory copy overwrite it. A colour is now marked `colorPicked` when it is the student's (saved, or just picked),
   and only a picked colour carries over. (2) The palette had four greens, a red and a yellow, the colours that mean
   done, exam and catch-up. A colour outside the palette, and any unpicked duplicate, is given the first colour no
   other course has, in code order, so six courses get six colours and the same six on every load. Read-time only. */
export function settleCourseColours(courses: Course[], palette: string[]): void {
  const allowed = new Set(palette.map((c) => c.toLowerCase()));
  const used = new Set<string>();
  const sorted = [...courses].sort((a, b) => String(a.code).localeCompare(String(b.code)));
  // a picked colour in the palette is kept (two courses may share one if the student chose so)
  sorted.forEach((c) => { const k = String(c.color || '').toLowerCase(); if (c.colorPicked && allowed.has(k)) used.add(k); });
  sorted.forEach((c) => {
    const k = String(c.color || '').toLowerCase();
    if (c.colorPicked && allowed.has(k)) return;
    if (allowed.has(k) && !used.has(k)) { used.add(k); return; }
    const free = palette.find((p) => !used.has(p.toLowerCase())) || fallbackCourseColor(c.code, palette);
    c.color = free;
    used.add(free.toLowerCase());
  });
}

function paletteFrom(cockpit: CockpitState | undefined): string[] {
  const sent = cockpit && (cockpit.coursePalette as unknown);
  if (Array.isArray(sent)) {
    const usable = sent.filter((c): c is string => typeof c === 'string' && c.trim().length > 0);
    if (usable.length) return usable;
  }
  return PALETTE_FALLBACK;
}

/**
 * One course's stored settings, as the backend's `getAllCourseRhythms` emits
 * them. These are the values the scheduling engine actually uses, so the course
 * list has to carry them or the UI shows defaults the engine is not using.
 */
export interface CoursePolicyRhythm {
  chunkDurationMin?: number;
  breakDurationMin?: number;
  travelBufferMin?: number;
  priority?: string;
  alias?: string;
  /**
   * The swatch picked in `CourseColorPicker`, as a hex. Stored by
   * `update_course_policy` and returned by `getAllCourseRhythms`; read here so
   * the app's colour and the calendar's colour stay the same course.
   */
  color?: string;
  hasPreread?: boolean;
  hasReview?: boolean;
  defaultPrereadMins?: number;
  defaultReviewMins?: number;
}

/** A course's colour when the student has not picked one: from its code, so it does not change when the list does
    (it used to be the course's position in the list, so adding a course could recolour another). */
export function fallbackCourseColor(code: string, palette: string[] = PALETTE_FALLBACK): string {
  let h = 0;
  const s = String(code || '').toUpperCase();
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

/**
 * Extracts and synthesizes all real university courses from backend state.
 *
 * `coursePolicies` is that backend state for per-course settings. It is optional
 * so every existing caller keeps working, but a caller that omits it gets a
 * course list with no priority and no custom chunk duration -- see the note in
 * the merge below.
 */
export function extractCourses(
  cockpit: CockpitState,
  fallbackCourses: Course[] = [],
  coursePolicies: Record<string, CoursePolicyRhythm> = {},
  excludeIds: ReadonlySet<string> = new Set<string>(),
): Course[] {
  const map = new Map<string, Course>();
  const feeds: Record<string, string> = (cockpit.timeEditFeeds as Record<string, string>) || {};
  const PALETTE = paletteFrom(cockpit);

  // Extract from backend containers first
  (cockpit.containers || []).forEach((c) => {
    if (c.id && (c.id.startsWith('course_') || c.courseFilter)) {
      const code = (c.courseFilter || c.id.replace(/^course_/, '')).toUpperCase();
      const lower = code.toLowerCase();
      /* The `!lower.includes('sleep')` blacklist that used to sit here is gone.
         A word list cannot tell a phantom from a course, and this one only ever
         covered the containers loop — a feed keyed "Sleep" was never checked by
         it. Membership is now decided where it can be decided correctly, on the
         backend: `listAllContainers` step 2 drops any `course_<tag>` whose tag
         fails `isEnrolledCourseTag` (assignment_state.js), and since
         `cockpit.containers` IS that function's output (:2863 -> :3404), anything
         arriving here has already been checked. A second filter in the client
         would be a second authority for the same question. */
      if (!map.has(lower) && code !== 'ROOT' && !code.startsWith('CAT_')) {
        const feedUrl = feeds[code] || feeds[lower] || (c.rules as any)?.timeEditUrl || undefined;
        map.set(lower, {
          id: 'c-' + lower.replace(/[^a-z0-9]/g, ''),
          code: code,
          // the course's own name, as Progress says it (server: passport, else alias), before the container's stored one
          name: (c as any).displayName || c.name || `${code} Course`,
          color: fallbackCourseColor(code, PALETTE),
          credits: 0,
          difficultyMultiplier: 1.0,
          targetHoursWeekly: 10,
          timeEditUrl: feedUrl,
          timeEditFeedConnected: Boolean(feedUrl),
        });
      }
    }
  });

  // Extract from timeEditFeeds (if student configured feeds directly in Apps Script)
  Object.entries(feeds).forEach(([rawTag, url]) => {
    if (!rawTag || !url) return;
    const code = rawTag.toUpperCase().trim();
    const lower = code.toLowerCase();
    if (!map.has(lower)) {
      map.set(lower, {
        id: 'c-' + lower.replace(/[^a-z0-9]/g, ''),
        code: code,
        name: `${code} Course`,
        color: fallbackCourseColor(code, PALETTE),
        credits: 0,
        difficultyMultiplier: 1.0,
        targetHoursWeekly: 10,
        timeEditUrl: url,
        timeEditFeedConnected: true,
      });
    } else {
      const existing = map.get(lower)!;
      if (!existing.timeEditUrl) {
        existing.timeEditUrl = url;
        existing.timeEditFeedConnected = true;
      }
    }
  });

  // Merge all user-enrolled courses from UI state so freshly added courses
  // do not vanish before tasks or feeds are attached to them
  if (fallbackCourses.length > 0) {
    fallbackCourses.forEach((fc) => {
      const key = (fc.code || fc.id || '').toLowerCase().trim();
      if (key && !map.has(key)) {
        map.set(key, fc);
      }
    });
  }

  // Preserve user-set properties (such as priority, timeEditUrl) from existing course state
  const existingMap = new Map<string, Course>();
  fallbackCourses.forEach((fc) => {
    if (fc.code) existingMap.set(fc.code.toLowerCase(), fc);
    if (fc.id) existingMap.set(fc.id.toLowerCase(), fc);
  });

  map.forEach((course, key) => {
    /* Hydrate from the backend's stored policy FIRST, so the read-back survives a
       reload. Without this the course list was built from the cockpit alone and
       `prev` below was the only source of these two fields -- so after every
       refresh the settings screen showed no priority and its 50m default while
       the engine went on honouring the stored values, and tapping the displayed
       default wrote it straight back over the real setting. The `prev` block
       still wins, because a local edit is newer than the round trip that
       persisted it. */
    const policy = coursePolicies[course.code] || coursePolicies[course.code.toUpperCase()] ||
                   coursePolicies[key] || coursePolicies[key.toUpperCase()];
    if (policy) {
      if (policy.priority) course.priority = policy.priority as Course['priority'];
      /* The backend calls this `chunkDurationMin`; the UI calls it
         `customChunkMinutes`. Nothing mapped between the two names before, so
         a stored chunk duration could never reach the screen that sets it. */
      if (typeof policy.chunkDurationMin === 'number') course.customChunkMinutes = policy.chunkDurationMin;
      /* The nickname's durable home. This is what makes it survive a cold reload:
         the `prev` merge just below only carries an alias across re-hydrates
         within a session, and on a fresh load `courses` starts empty, so the
         stored policy is the only source. */
      if (policy.alias) course.alias = policy.alias;
      /* The swatch's durable home, and it needs one for the same reason the
         nickname does: on a fresh load `courses` starts empty, so the `prev`
         merge below has nothing to carry and the palette index decides. That
         made a picked colour survive a rebalance and die on a page reload --
         the calendar would keep the stored colour while the app showed the
         palette one, which is worse than either alone because the two would
         disagree about the same course. */
      if (policy.color) { course.color = policy.color as string; course.colorPicked = true; }
      course.rules = {
        chunkMin: typeof policy.chunkDurationMin === 'number' ? policy.chunkDurationMin : undefined,
        breakMin: typeof policy.breakDurationMin === 'number' ? policy.breakDurationMin : undefined,
        preread: typeof policy.hasPreread === 'boolean' ? policy.hasPreread : undefined,
        review: typeof policy.hasReview === 'boolean' ? policy.hasReview : undefined,
        prereadMin: typeof policy.defaultPrereadMins === 'number' ? policy.defaultPrereadMins : undefined,
        reviewMin: typeof policy.defaultReviewMins === 'number' ? policy.defaultReviewMins : undefined,
      };
    }
    const prev = existingMap.get(key) || existingMap.get(course.code.toLowerCase());
    if (prev) {
      if (prev.priority) course.priority = prev.priority;
      // only the student's own colour carries over: an earlier automatic one must not cover a saved pick (settleCourseColours)
      if (prev.color && prev.colorPicked) { course.color = prev.color; course.colorPicked = true; }
      if (prev.targetHoursWeekly) course.targetHoursWeekly = prev.targetHoursWeekly;
      if (prev.name && prev.name !== prev.code) course.name = prev.name;
      /* The nickname is a frontend label with no backend field behind it, so the
         previous in-memory copy is the ONLY thing that can carry it across a
         re-hydrate. Note what this does and does not buy: it survives a
         rebalance, a feed sync and any other hydrate within the session, but NOT
         a page reload -- on a cold load `courses` starts empty (INITIAL_COURSES
         is []), so there is no `prev` and the alias is gone. Persisting it needs
         a branch in `update_course_policy` to store it and a read-back here. */
      if (prev.alias) course.alias = prev.alias;
      if (prev.customChunkMinutes) course.customChunkMinutes = prev.customChunkMinutes; // Added
      if (prev.rules && !course.rules) course.rules = prev.rules;
      if (prev.timeEditFeedConnected === false && !prev.timeEditUrl) {
        course.timeEditUrl = undefined;
        course.timeEditFeedConnected = false;
      } else if (prev.timeEditUrl && !course.timeEditUrl) {
        course.timeEditUrl = prev.timeEditUrl;
        course.timeEditFeedConnected = Boolean(prev.timeEditUrl);
      }
      if (prev.canvasFeedConnected !== undefined) {
        course.canvasFeedConnected = prev.canvasFeedConnected;
      }
      if (prev.canvasUrl !== undefined) {
        course.canvasUrl = prev.canvasUrl;
      }
    }

    if (!course.timeEditUrl) {
      course.timeEditUrl = undefined;
      course.timeEditFeedConnected = false;
    } else {
      course.timeEditFeedConnected = true;
    }
  });

  /* COURSES WITH A DELETE IN FLIGHT ARE REMOVED FROM THE ASSEMBLED MAP — not from
   * `fallbackCourses` above, and the difference is the whole point.
   *
   * `delete_course` measures 5.4-6.4 s (module1_timeedit.js:250), up to ~26 s. While
   * one is outstanding the backend still holds the course in its container, so any
   * hydration that runs in that window rebuilds it — from `cockpit.containers` or
   * `cockpit.timeEditFeeds`, the two AUTHORITATIVE inputs, not from the UI list. A
   * filter on the fallback merge would not stop it: the container re-adds the course
   * on its own. Filtering here, after all three sources have been merged, is what
   * makes the property hold regardless of which source supplied it.
   *
   * WHY THIS IS NOT BELT-AND-BRACES FOR THE WRITE-TIME FIX. `removeCourseFlow`
   * computes its writes from the current list, which fixed the case where a stale
   * array was written back. It cannot fix this one: the resurrection does not travel
   * through that array at all. Confirmed on the wire — two overlapping deletes, the
   * first confirming fires a rebalance, and that rebalance's reply carries the
   * second course in `containers` while its own delete is still pending, so the card
   * returns for the length of the remaining delete.
   *
   * KEYED ON BOTH NAMESPACES. The map is keyed by lowercased code; the caller holds
   * course IDs (`c-matris`). Both are tested, because a caller that knows one and
   * not the other must not silently fail to exclude. */
  if (excludeIds.size) {
    map.forEach((course, key) => {
      if (excludeIds.has(course.id) || excludeIds.has(key)
        || excludeIds.has(String(course.code || '').toLowerCase())) {
        map.delete(key);
      }
    });
  }

  const list = Array.from(map.values());
  settleCourseColours(list, PALETTE);
  return list;
}

/** A block's course: its stated course when it is one of the student's, else the course its title names ("· DVG: ...").
    A block whose record is gone (history pruned, 2026-10-02: 13 past blocks of the week) is stated as the code inside
    its work's title ("5DV037") and drew with no course and no colour. */
export function resolveBlockCourseId(title: string | undefined, raw: string | undefined, courses: Course[]): string {
  const stated = extractRealCourse(title, raw);
  const known = (x: string) => courses.some((c) => c.code?.toLowerCase() === x.toLowerCase() || c.name?.toLowerCase() === x.toLowerCase());
  if (stated && known(stated)) return resolveCourseId(stated, courses);
  const named = extractRealCourse(title, undefined);
  return resolveCourseId(named && known(named) ? named : stated, courses);
}

export function resolveCourseId(raw: string | undefined, courses: Course[]): string {
  if (!raw) return courses[0]?.id || 'c-general';
  const needle = raw.trim().toLowerCase();
  const hit =
    courses.find((c) => c.code?.toLowerCase() === needle) ||
    courses.find((c) => c.name?.toLowerCase() === needle) ||
    courses.find((c) => c.name?.toLowerCase().includes(needle));
  return hit ? hit.id : `c-${needle.replace(/[^a-z0-9]/g, '')}`;
}

/**
 * Maps real university calendar events across the entire planning horizon.
 */
export function toCalendarItems(cockpit: CockpitState, courses: Course[]): CalendarItem[] {
  const source = (cockpit as any).calendarEvents || (cockpit as any).state?.calendarEvents || (cockpit as any).events || (cockpit as any).weekStream || cockpit.dayStream || [];
  return source
    .filter((entry: any) => !entry.isSatellite && entry.type !== 'study_block' && entry.type !== 'catchup_block')
    .map((entry: any) => {
      const realCourse = extractRealCourse(entry.title, entry.course);
      /* `missedDebtMin` is catch-up owed for this lecture (mark_lecture, or the generator deciding it was missed),
         so "missed" survives a reload. A past lecture with nothing owed is still assumed attended. */
      let status: EventStatus = 'scheduled';
      // a lecture chosen to be skipped (mark_lecture 'skipped'): free study time, owed quietly
      if (entry.lectureSkipped) status = 'skipped';
      else if (entry.missedDebtMin > 0 || entry.reflection === 'missed') status = 'missed';
      else if (entry.reflection === 'attended') status = 'attended';
      else if (entry.isPast) status = 'attended';

      const startMs = typeof entry.startMs === 'number' ? entry.startMs : (entry.start ? new Date(entry.start).getTime() : 0);
      const endMs = typeof entry.endMs === 'number' ? entry.endMs : (entry.end ? new Date(entry.end).getTime() : startMs);

      return {
        id: entry.id,
        title: entry.title || '(untitled)',
        courseId: resolveCourseId(realCourse, courses),
        category: categoryOf(entry.type),
        startTime: msToIso(startMs),
        endTime: msToIso(endMs),
        location: entry.room || entry.location || '',
        status: status,
        selfTaught: entry.lectureSelfTaught === true ? true : undefined,
        notes: (entry as any).whyThisBlockExists || '',
        rank: typeof entry.rank === 'number' ? entry.rank : undefined,
        rankWord: typeof entry.rankWord === 'string' ? entry.rankWord : undefined,
        clash: entry.clash && entry.clash.decision ? entry.clash : undefined,
        step: entry.step && entry.step.nodeId ? entry.step : undefined,
      };
    });
}

/**
 * Maps engine-placed autonomous study blocks across the multi-day horizon.
 */
export function toStudyBlocks(cockpit: CockpitState, courses: Course[]): StudyBlock[] {
  const source = (cockpit as any).calendarEvents || (cockpit as any).state?.calendarEvents || (cockpit as any).events || (cockpit as any).weekStream || cockpit.dayStream || [];
  return source
    .filter((entry: any) => entry.isSatellite || entry.type === 'study_block' || entry.type === 'catchup_block' || /🎯|📖|🔁|🫐/.test(entry.title || ''))
    .map((entry: any) => {
      const startMs = typeof entry.startMs === 'number' ? entry.startMs : (entry.start ? new Date(entry.start).getTime() : 0);
      const endMs = typeof entry.endMs === 'number' ? entry.endMs : (entry.end ? new Date(entry.end).getTime() : startMs);
      const durationMinutes =
        entry.durationMin ?? Math.max(0, Math.round((endMs - startMs) / 60000));

      /* Done is done (status or a done tick). "flow" used to count as done too, so saying how a block went ticked
         it off; how it went is now its own thing (reflection), separate from whether it is finished. */
      const isCompleted =
        entry.status === 'completed' ||
        entry.reflection === 'done' ||
        entry.reflection === 'attended';

      return {
        id: entry.id,
        courseId: resolveBlockCourseId(entry.title, entry.course, courses),
        title: entry.title || '(study block)',
        type: blockTypeOf(entry.satelliteType || (entry.type === 'catchup_block' ? 'catchup' : 'deep_work')),
        startTime: msToIso(startMs),
        endTime: msToIso(endMs),
        durationMinutes,
        priority: 'medium' as PriorityLevel,
        isCompleted: isCompleted,
        isOverdue: false,
        sourceRuleSummary: entry.satelliteType ? `engine: ${entry.satelliteType}` : 'engine',
        notes: (entry as any).whyThisBlockExists || '',
        rationale: (entry as any).whyThisBlockExists || '',
        reflection: typeof entry.reflection === 'string' ? entry.reflection : null,
        taskId: typeof entry.taskId === 'string' ? entry.taskId : undefined,
        reqLabel: typeof (entry as any).reqLabel === 'string' && (entry as any).reqLabel ? (entry as any).reqLabel : undefined,
        sfKind: typeof entry.sfKind === 'string' ? entry.sfKind : null,
        neededBy: typeof entry.neededBy === 'string' && entry.neededBy ? entry.neededBy : undefined,
      };
    });
}

/* An exam is 'exam'. It used to map to 'revision', and the exam countdown counts only 'exam', so a real
   Tentamen sat in the task list while the card above it said there were no exams. */
const TASK_CATEGORY: Record<string, TaskItem['category']> = {
  exam: 'exam',
  tenta: 'exam',
  tentamen: 'exam',
  assignment: 'assignment',
  inlämning: 'assignment',
  inlamning: 'assignment',
  lab: 'assignment',
  reading: 'reading',
  exercise: 'exercise',
  revision: 'revision',
};

const QTY_UNITS = ['pages', 'problems', 'exercises', 'slides', 'questions'];

/** The record's `qty` facet as the screens use it, or undefined for a task counted in hours only. */
export function toQuantity(q: CockpitTask['qty']): TaskItem['quantity'] {
  if (!q || !q.unit || QTY_UNITS.indexOf(q.unit) === -1 || !(typeof q.total === 'number' && q.total > 0)) return undefined;
  return {
    unit: q.unit as NonNullable<TaskItem['quantity']>['unit'],
    total: q.total,
    done: Math.max(0, Math.min(q.total, q.done || 0)),
    perHour: typeof q.perHour === 'number' && q.perHour > 0 ? q.perHour : null,
    since: typeof q.since === 'number' ? q.since : undefined,
    log: Array.isArray(q.log) ? q.log.filter((e) => e && typeof e.t === 'number' && typeof e.done === 'number') : [],
  };
}

/**
 * Merges openTasks and flightPlan telemetry into unified TaskItem list.
 */
export function toTasks(cockpit: CockpitState, courses: Course[]): TaskItem[] {
  const open = cockpit.openTasks ?? [];
  const completed = cockpit.completedTasks ?? [];
  const fpMap = new Map<string, CockpitFlightPlanEntry>();

  (cockpit.flightPlan ?? []).forEach((fp) => {
    if (fp.taskId) fpMap.set(fp.taskId, fp);
    else if (fp.id) fpMap.set(fp.id, fp);
    else if (fp.title) fpMap.set(fp.title.toLowerCase(), fp);
  });

  const all = [...open, ...completed];
  return all.map((task) => {
    const fp = fpMap.get(task.id) || (task.title ? fpMap.get(task.title.toLowerCase()) : undefined);
    const totalChunks = task.totalChunks || fp?.totalChunks || 6;
    const completedChunks = task.completedChunks || fp?.completedChunks || 0;
    const burnRate = fp?.burnRate ?? 0.8;
    const priority: PriorityLevel = burnRate >= 1.0 ? 'urgent' : burnRate >= 0.6 ? 'high' : 'medium';

    return {
      id: task.id,
      title: task.title || '(untitled deliverable)',
      courseId: resolveCourseId(task.course, courses),
      dueDate: msToIso(task.dueAtMs),
      // kept, so an invented date is never shown as the student's own (U8, D-19)
      ...(task.dueAtAssumed === true ? { dueAssumed: true } : {}),
      priority: priority,
      estimatedMinutes: Math.round((task.estHours || (totalChunks * 50 / 60) || 3) * 60),
      isDone: !!task.completed || completedChunks >= totalChunks,
      // what the student or their AI said this work is (workKind), else the planner's kind
      category: TASK_CATEGORY[String((task as any).workKind || '').toLowerCase()] ?? TASK_CATEGORY[(task.kind ?? '').toLowerCase()] ?? 'assignment',
      totalChunks: totalChunks,
      completedChunks: completedChunks,
      progressPercent: Math.min(100, Math.round((completedChunks / Math.max(1, totalChunks)) * 100)),
      notes: fp?.pacingMessage || '',
      pacingStatus: fp?.pacingStatus || (task.completed ? 'completed' : undefined),
      remainingHours: typeof fp?.remainingHours === 'number' ? fp.remainingHours : undefined,
      daysLeft: typeof (fp as any)?.daysLeft === 'number' ? (fp as any).daysLeft : undefined,
      burnRate: typeof fp?.burnRate === 'number' ? fp.burnRate : undefined,
      kind: task.kind,
      quantity: toQuantity(task.qty),
      // it has a checklist: ticked parts are its progress; time studied counts only for hours not broken down yet
      byChecklist: !!((task as any).passport && (task as any).passport.byChecklist) || undefined,
      chunkMin: typeof task.chunkMin === 'number' && task.chunkMin > 0 ? task.chunkMin : undefined,
      completedReason: task.completedReason || undefined,
      examRole: task.examRole || undefined,
      examResult: task.examResult || undefined,
      focusOpen: (task as any).focusOpen === true ? true : undefined,
      isResit: (task as any).isResit === true ? true : undefined,
      reqLabel: typeof (task as any).reqLabel === 'string' && (task as any).reqLabel ? (task as any).reqLabel : undefined,
      reqDetail: (task as any).reqLabel ? ((task as any).reqDetail || null) : undefined,
      readiness: (task as any).readiness && typeof (task as any).readiness.verdict === 'string' ? (task as any).readiness : undefined,
      examNote: typeof (task as any).examNote === 'string' && (task as any).examNote ? (task as any).examNote : undefined,
      focusUntilMs: typeof (task as any).focusUntilMs === 'number' && (task as any).focusUntilMs > 0 ? (task as any).focusUntilMs : undefined,
      // Q97: when it opens, optional work, a step planned on its own, and the passport item it is
      notBeforeMs: Number((task as any).notBeforeMs) > 0 ? Number((task as any).notBeforeMs) : undefined,
      handIn: !!((task as any).passport && (task as any).passport.handIn) || undefined,
      dueFor: (task as any).passport && typeof (task as any).passport.station === 'string' ? (task as any).passport.station : undefined,
      waitsFor: (task as any).passport && Array.isArray((task as any).passport.waitsFor) && (task as any).passport.waitsFor.length ? (task as any).passport.waitsFor.map(String) : undefined,
      url: typeof (task as any).url === 'string' && /^https?:\/\//i.test((task as any).url) ? (task as any).url : undefined,
      optional: (task as any).optional === true ? true : undefined,
      isStep: !!((task as any).passport && (task as any).passport.step) || undefined,
      reqNodeId: (task as any).passport && (task as any).passport.item && (task as any).passport.item.nodeId ? String((task as any).passport.item.nodeId) : undefined,
      passportRef: (task as any).passport && (task as any).passport.courseId && (task as any).passport.nodeId
        ? { courseId: String((task as any).passport.courseId), nodeId: String((task as any).passport.nodeId) } : undefined,
      // Q128: what kind of work it is to focus on (the server's taskLoadOf) and whether the student said it
      load: (['hard', 'steady', 'light'] as const).find((k) => k === (task as any).load),
      loadByUser: (task as any).loadByUser === true ? true : undefined,
    };
  });
}

/**
 * The pace a stored FATIGUE_SCORE reads back as. The engine's scale runs 1 (Very Low energy) to 5 (Very High); the
 * table and its inverse live in pace.ts, so the write in App and this read cannot disagree again.
 */
export function capacityFromFatigue(score: number | undefined): DailyCapacityMode {
  return paceFromEnergy(score);
}

/**
 * Hydrates complete workstation state from live Google Apps Script cockpit payload.
 */
/* EVERY DEADLINE ON THE DAY IT IS DUE (2026-10-02, the student: "i dont see deadlines on my calender"). Work dated by
   the course plan has no calendar event of its own: Today and Week drew Canvas's deadlines and not Matris's three. (In
   Google Calendar the server now marks each with an all-day "⏰ Due 13:00 · ..." event, calendar_mirror.js
   mirrorTaskDeadlines, which the cockpit does not send.) Open work with a stated date and a TASK_ id, the same rule the
   server uses, is drawn as its deadline: the half hour up to it, like a Canvas deadline. An exam is a sitting, drawn
   from the timetable. */
export function deadlineItemsFromTasks(tasks: TaskItem[], items: CalendarItem[]): CalendarItem[] {
  const ids = new Set(items.map((i) => i.id));
  const out: CalendarItem[] = [];
  tasks.forEach((t) => {
    if (t.isDone || !t.dueDate || t.dueAssumed || t.category === 'exam' || !/^TASK_/.test(String(t.id))) return;
    if (ids.has(t.id) || ids.has('due:' + t.id)) return;
    const due = new Date(t.dueDate).getTime();
    if (!isFinite(due)) return;
    out.push({ id: 'due:' + t.id, deadlineFor: t.id, title: t.reqLabel || t.title, courseId: t.courseId, category: 'assignment',
      startTime: new Date(due - 30 * 60000).toISOString(), endTime: new Date(due).toISOString(), status: 'scheduled', source: 'manual' });
  });
  return out;
}

export function hydrateFromCockpit(
  cockpit: CockpitState,
  fallbackCourses: Course[] = [],
  coursePolicies: Record<string, CoursePolicyRhythm> = {},
  /* Course IDs with a delete currently in flight. Threaded rather than read from a
     module singleton so the value is explicit at each call site and testable — see
     the note on `extractCourses`'s `excludeIds` for why it is needed at all. */
  excludeIds: ReadonlySet<string> = new Set<string>(),
) {
  const dynamicCourses = extractCourses(cockpit, fallbackCourses, coursePolicies, excludeIds);
  const studyBlocks = toStudyBlocks(cockpit, dynamicCourses);
  const tasks = toTasks(cockpit, dynamicCourses);
  const fromCalendar = toCalendarItems(cockpit, dynamicCourses);
  const calendarItems = fromCalendar.concat(deadlineItemsFromTasks(tasks, fromCalendar));

  const dailyCapacity = capacityFromFatigue(cockpit.energyScore);

  return {
    courses: dynamicCourses,
    calendarItems,
    studyBlocks,
    tasks,
    dailyCapacity,
    energyScore: cockpit.energyScore ?? 3,
    deficitTelemetry: cockpit.deficitTelemetry,
    // Q128: each day's shape for focus (the reset, hard, steady and light time, the last caffeine); absent in an old reply
    focusDays: 'focusDays' in (cockpit as any) ? toFocusDays((cockpit as any).focusDays) : undefined,
  };
}
