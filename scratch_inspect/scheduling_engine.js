/* ============================================================
   SCHEDULING_ENGINE.JS — Pure-Function Scheduling Core
   ============================================================
   Stage 3A: The mathematical brain of StudyFlow.
   
   This module contains ZERO side effects:
   - No CalendarApp calls
   - No PropertiesService calls  
   - No UrlFetchApp calls
   - No Logger calls
   
   It takes plain data in and returns plain data out.
   100% testable in Node.js with virtual clocks.
   ============================================================ */

// ── Constants (referenced from rules.js in GAS, inlined for pure-function portability) ──
var SE_DEFAULTS = {
  CHUNK_DURATION_MIN: 50,
  BREAK_DURATION_MIN: 5,
  TRAVEL_BUFFER_MIN: 15,
  BASELINE_CHUNKS_PER_DAY: 2,
  MAX_CHUNKS_PER_DAY: 4,
  SLEEP_START_HOUR: 23, SLEEP_START_MIN: 20,
  SLEEP_END_HOUR: 7, SLEEP_END_MIN: 20,
  /* Study must stop this long BEFORE sleep begins — see `_isInSleepWindow`. */
  WIND_DOWN_BUFFER_MIN: 60,
  EXAM_TAPER_HOURS: 24,
  EXAM_QUIET_BUFFER_MIN: 60,
  EXAM_TAPER_MAX_CHUNKS: 1,
  EXAM_TAPER_MAX_MIN: 50,
  SETTLING_WINDOW_MS: 60000,
  MIN_USABLE_CHUNK_MIN: 40,
  MATERIALIZATION_HORIZON_HOURS: 72,
  PLANNING_HORIZON_DAYS: 35,
  EXAM_FAR_HORIZON_DAYS: 14,
  EXAM_CRUNCH_HORIZON_DAYS: 7,
  ANCHOR_DEDUCTION_MIN_PER_LECTURE: 30,
  /* P4-2: registry rows now; these are the standalone fallbacks (the literals they replaced). */
  ANCHOR_DEDUCTION_START_DAY: 3,
  TASK_DEFAULT_DUE_DAYS: 7,
  URGENCY_MULT_HIGH: 1.5,
  URGENCY_MULT_LOW: 0.75,
  /* X4: a block only gives way to work due at least this many days sooner (a registry row). */
  YIELD_MIN_GAP_DAYS: 7,
  /* W2: exams and deadlines this close are served first, before overdue and as-soon-as-possible work (a registry row). */
  URGENT_WINDOW_DAYS: 10,
  /* "earlier hand-in first" (registry rows): the later one's weight share, and how close their dates must be */
  SEQUENCE_BEHIND_WEIGHT: 0.33,
  SEQUENCE_WINDOW_DAYS: 2,
  /* a long block may be placed down to this percent of its length to fit a gap (a registry row; 100 = never) */
  BLOCK_SQUEEZE_PCT: 60,
  /* a day's study of one piece of work is booked as one sitting up to this length (a registry row: "Longest sitting") */
  MAX_SITTING_MIN: 210,
  EXAM_CLUSTER_DAYS: 2,
  OUTLOOK_MIN_GAIN_MIN: 30,
  DELETED_SLOT_SCOPE: 'work',
  CHUNK_MIN_BOUND: 25,
  /* this many of the planner's blocks gone from the calendar at once is the app's own doing (a cleanup, a merge, a
     re-title), not the student: they are not tombstoned (see Step 1b) */
  MASS_VANISH_MIN: 4,
  /* Q91 (registry rows): red work first while the work due before it can wait ('pace': at the pace kept, 'plan': at
     the plan's hours, 'off': date order), and the waiting work is finished this many days before its date */
  RED_FIRST: 'pace',
  RED_FIRST_SPARE_DAYS: 1
};

/* The part numbers blocks used to carry, "(9/17)" or "(9–10/17)". Titles no longer show one (the student,
   2026-09-28); this only recognises a title written before, so it can be re-titled. */
var SE_PART_RE = /\((\d+)(?:[–-](\d+))?\/(\d+)\)/;

/**
 * Exam-wave thresholds.
 *
 * These were three literals buried in an `if` inside computeSchedule — a rule
 * the scheduler applied on every run but could never report, because nothing
 * outside that expression knew the numbers. Naming them lets the same rule be
 * surfaced to the user ("your horizon was widened because 3 exams fall inside
 * 28 days") instead of being an invisible side effect.
 *
 * They are read through policies first, and every one of them now has a
 * PARAM_REGISTRY row, so all six are editable in the app. The table below is
 * the standalone fallback for when this module is exercised without the
 * registry (the pure-function tests); _examWaveNum prefers the registry row's
 * own default, so there is only ever one authority on what the default is.
 */
var EXAM_WAVE_DEFAULTS = {
  EXAM_DENSITY_WINDOW_DAYS: 28,   // the window "how many exams in a stretch of time" means
  EXAM_DENSITY_THRESHOLD: 3,      // how many exams inside that window counts as a wave
  EXAM_HORIZON_MIN_DAYS: 45,      // a wave widens the horizon to at least this
  EXAM_HORIZON_MAX_DAYS: 60,      // ...but never beyond this
  EXAM_HORIZON_EXPAND_DAYS: 15,   // base widening for a wave at the threshold
  EXAM_HORIZON_PER_EXAM_DAYS: 5   // extra widening for each exam past the threshold
};

function _examWaveNum(policies, key) {
  var v = policies ? policies[key] : undefined;
  if (typeof v === 'number' && isFinite(v)) return v;
  // Ask the registry for the default before falling back to the literal table
  // below. The row is the definition; a second copy of the number here is a
  // copy that drifts the day someone changes the row. Reached only when the
  // caller handed in a partial policy object — in a real run getSystemPolicies
  // has already filled every registered key.
  if (typeof _lookupParam === 'function') {
    var spec = _lookupParam(key);
    if (spec && typeof spec.def === 'number' && isFinite(spec.def)) return spec.def;
  }
  return EXAM_WAVE_DEFAULTS[key];
}

/**
 * A policy boolean, where an absent key is the only thing that takes the
 * default. The mirror of _policyNum above, and for the same reason: a stored
 * `false` must survive the read.
 */
function _policyFlag(policies, key, fallback) {
  if (!policies) return fallback;
  var v = policies[key];
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  var s = String(v).trim().toLowerCase();
  if (s === 'false' || s === '0' || s === 'off' || s === 'no') return false;
  if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return true;
  return fallback;
}

/**
 * Is this task an exam? One predicate, so the density count and the flight plan
 * cannot disagree about what they are counting.
 */
function isExamTask(task) {
  if (!task) return false;
  /* AN EXAM WHOSE RE-EXAM HAS NO DATE YET IS STUDY WORK, NOT AN EXAM (Q18, 2026-09-29): it has no sitting to run up to, no
     taper and no quiet buffer. Its remaining portions are planned as undated course work until the re-exam is dated. */
  if (task.resitUndated === true) return false;
  if (task.kind === 'exam' || task.isExam === true) return true;
  /* ONE PREDICATE. The two lines below are the record's own testimony about
     itself and stay: a task reconstructed from a calendar block carries its
     kind and nothing else. Everything past them is delegated, so this and
     `createTaskRecord` cannot answer differently.

     They used to agree by luck. This function read the live table while
     `createTaskRecord` tested the category's ID against the literal 'exam',
     so a type the user added with the Event Types screen's "Counts as an
     exam" toggle was an exam here and an assignment there -- measured, on
     "Muntlig uppföljning" against a user type with isExam:true.

     The delegation is also what lets a task follow an EDIT to the table. The
     stored kind is a snapshot from creation time and cannot. */
  return (typeof isExamTitle === 'function')
    ? isExamTitle(task.title || '')
    : false;
}

/**
 * Does the run-up to this task's DATE apply -- the taper, the quiet buffer, and
 * the pacing of the days before it?
 *
 * SEPARATE FROM `isExamTask`, deliberately. That predicate answers "is this an
 * exam", and three of its four consequences are about being one: it counts
 * toward an exam wave, its blocks are titled with exam phase labels, and they
 * are drawn in the exam colour. The fourth -- how the last days before the date
 * are treated -- is a policy about a DEADLINE, and a hand-in has one of those.
 * Folding the two together meant a student could not keep the evening before an
 * inlamning clear without the app also calling it an exam.
 *
 * TRI-STATE, and the middle state is the one that matters:
 *
 *   the type sets it   -> that answer, whatever `isExam` says. A hand-in can
 *                         opt in; an exam can opt out of its taper.
 *   the type omits it  -> `isExamTask(task)`. Every type in this build omits
 *                         it, so every one of them behaves exactly as it did.
 *
 * The value is read from the TABLE and not from the record, for the reason
 * `isExamTask` gives above: the stored kind is a snapshot from creation time,
 * so a task created before the flag existed would never follow it, and a user
 * who turns the flag off would watch their existing work ignore them.
 *
 * @param {Object} task a task record
 * @returns {boolean}
 */
function taskGetsDeadlineRunup(task) {
  if (!task) return false;
  var cat = null;
  if (typeof classifyAcademicEvent === 'function' && task.title) {
    cat = classifyAcademicEvent(String(task.title));
  }
  if (cat && typeof cat.getsDeadlineRunup === 'boolean') return cat.getsDeadlineRunup;
  return isExamTask(task);
}

/**
 * The daily chunk cap for ONE task, on a day at a known distance from its
 * deadline -- the far/mid/crunch tiering that justifies a day beyond the
 * task's own `maxDailyChunks`, and the one place that decides it.
 *
 * Before this existed, `_materializeNewBlocks` computed this tiering inline
 * to justify placing MORE than the ordinary cap when a task's burn rate (or
 * being the sole active claimant) earned it -- and the fair-share rebalance
 * in `_checkDeadlineExtensions` answered the same question with a flat
 * `task.maxDailyChunks || BASELINE_CHUNKS_PER_DAY`, with no tier at all. Both
 * ran inside the same `computeSchedule` cycle, so a day the crunch tier had
 * legitimately escalated to `MAX_CHUNKS_PER_DAY` was walked straight back
 * down to baseline by rebalance immediately afterward -- the block was real
 * and the reason for it was real, and rebalance could not see the reason
 * because it had never been taught the tier that produced it. Measured: in a
 * scenario with an exam inside its crunch horizon and three other active
 * tasks, materialization escalated multiple days to the elevated cap and the
 * very same cycle's rebalance deleted the excess back to 2/day, every day,
 * for as long as the exam stayed in crunch.
 *
 * `activeTasksCount` is the SAME count both callers already had a reason to
 * compute -- tasks with work left that are not `completed` -- passed in
 * rather than re-derived, so the two cannot count differently either.
 */
function _taskDailyCapForTier(task, daysUntilDue, nowMs, activeTasksCount, policies) {
  /* ONE OR TWO THINGS A DAY (Q83, 2026-10-06, the student: "i prefer doing 1 or two tasks per day than 5 small ones"):
     a piece of work may take the whole day. Catch-up keeps its own setting; an exam's taper still lowers the cap where
     the placer applies it. The day's ceiling is unchanged. */
  if (_policyFlag(policies, 'DAY_RUNS', false) && task && task.kind !== 'catchup') return policies.MAX_CHUNKS_PER_DAY || 4;
  var farHorizonDays = policies.EXAM_FAR_HORIZON_DAYS || SE_DEFAULTS.EXAM_FAR_HORIZON_DAYS;
  var crunchHorizonDays = policies.EXAM_CRUNCH_HORIZON_DAYS || SE_DEFAULTS.EXAM_CRUNCH_HORIZON_DAYS;
  var cap = task.maxDailyChunks || policies.BASELINE_CHUNKS_PER_DAY;

  if (taskGetsDeadlineRunup(task)) {
    if (daysUntilDue > farHorizonDays) {
      // Far-horizon exam: gentle early pacing, capped at 1/day if other tasks
      // exist, or baseline alone if sole active task.
      cap = (activeTasksCount > 1) ? 1 : Math.min(cap, policies.BASELINE_CHUNKS_PER_DAY);
    } else if (daysUntilDue > crunchHorizonDays) {
      // Mid-horizon exam: standard baseline pacing.
      cap = Math.min(cap, policies.BASELINE_CHUNKS_PER_DAY);
    } else if ((task.burnRate || 0) > policies.BASELINE_CHUNKS_PER_DAY || activeTasksCount === 1) {
      // Crunch-horizon exam, and the burn rate (or being the only active
      // claimant) earns the elevated ceiling.
      cap = policies.MAX_CHUNKS_PER_DAY;
    }
  } else if (task.kind !== 'catchup') {
    // Standard homework: emergency unlock if sole active or due <=24h.
    // Catch-up deliberately takes none of this -- see the comment at its call
    // site in _materializeNewBlocks.
    var dueInMs = task.dueAtMs - nowMs;
    if (dueInMs <= 24 * 3600000 || activeTasksCount === 1) {
      cap = policies.MAX_CHUNKS_PER_DAY;
    }
  }
  return cap;
}

/**
 * detectExamDensity — "how many exams are happening in a certain amount of time?"
 *
 * Pure. Returns the count over the configured window plus a short profile in
 * progressively wider windows, so the UI can show the shape of the load rather
 * than a single boolean. `isDense` is the same comparison applyDynamicHorizon
 * acts on.
 *
 * @param {number} nowMs
 * @param {Array}  tasks
 * @param {Object} policies - optional; threshold/window may be overridden here
 */
function detectExamDensity(nowMs, tasks, policies) {
  var windowDays = _examWaveNum(policies, 'EXAM_DENSITY_WINDOW_DAYS');
  var threshold = _examWaveNum(policies, 'EXAM_DENSITY_THRESHOLD');

  var exams = [];
  var all = tasks || [];
  for (var i = 0; i < all.length; i++) {
    var t = all[i];
    if (!isExamTask(t) || !t.dueAtMs) continue;
    var daysAway = Math.floor((t.dueAtMs - nowMs) / 86400000);
    if (daysAway < 0) continue; // already sat — history, not load
    exams.push({
      id: t.id || null,
      title: t.title || '(untitled exam)',
      course: t.course || null,
      dueAtMs: t.dueAtMs,
      daysAway: daysAway,
      remainingChunks: (t.remainingChunks !== undefined) ? t.remainingChunks : null,
      estHours: (t.estHours !== undefined) ? t.estHours : null
    });
  }
  exams.sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });

  // Profile of progressively wider windows. 7/14/28 come from the exam-horizon
  // knobs so the readout lines up with the pacing tiers the scheduler uses.
  var windows = [];
  var widths = [
    _examWaveNum(policies, 'EXAM_CRUNCH_HORIZON_DAYS'),
    _examWaveNum(policies, 'EXAM_FAR_HORIZON_DAYS'),
    windowDays
  ];
  var seenWidth = {};
  for (var w = 0; w < widths.length; w++) {
    var days = widths[w];
    if (seenWidth[days]) continue;
    seenWidth[days] = true;
    var inWindow = exams.filter(function (e) { return e.daysAway <= days; });
    windows.push({
      windowDays: days,
      examCount: inWindow.length,
      examTitles: inWindow.map(function (e) { return e.title; }),
      isDense: inWindow.length >= threshold
    });
  }

  var inPrimary = exams.filter(function (e) { return e.daysAway <= windowDays; });
  return {
    windowDays: windowDays,
    threshold: threshold,
    examCount: inPrimary.length,
    totalUpcoming: exams.length,
    isDense: inPrimary.length >= threshold,
    exams: exams,
    windows: windows,
    summary: inPrimary.length === 0
      ? 'No exams in the next ' + windowDays + ' days.'
      : (inPrimary.length + ' exam' + (inPrimary.length === 1 ? '' : 's') + ' in the next '
         + windowDays + ' days (wave threshold is ' + threshold + ')'
         + (inPrimary.length >= threshold ? ' — dense wave, horizon widened.' : ' — below the wave threshold.'))
  };
}

/**
 * applyDynamicHorizon — the widening rule, alone, so it can be reported.
 * Returns a NEW policies object; never mutates the caller's.
 *
 * The widening scales with how many exams are in the wave, not just whether a
 * wave exists: a 3-exam fortnight and a 7-exam fortnight are not the same
 * problem, and the old rule gave both the same answer (a flat +15, so the
 * EXAM_HORIZON_MAX_DAYS ceiling could never actually bind: widening only
 * happens below 45 days, and 45 + 15 is exactly 60). Each exam past the
 * threshold now adds EXAM_HORIZON_PER_EXAM_DAYS, clamped to the ceiling.
 */
function applyDynamicHorizon(policies, density) {
  var out = {};
  for (var k in policies) if (Object.prototype.hasOwnProperty.call(policies, k)) out[k] = policies[k];

  var minDays = _examWaveNum(policies, 'EXAM_HORIZON_MIN_DAYS');
  var maxDays = _examWaveNum(policies, 'EXAM_HORIZON_MAX_DAYS');
  var baseExpand = _examWaveNum(policies, 'EXAM_HORIZON_EXPAND_DAYS');
  var perExam = _examWaveNum(policies, 'EXAM_HORIZON_PER_EXAM_DAYS');

  var from = (typeof out.PLANNING_HORIZON_DAYS === 'number') ? out.PLANNING_HORIZON_DAYS : SE_DEFAULTS.PLANNING_HORIZON_DAYS;
  out.PLANNING_HORIZON_DAYS = from;
  out.HORIZON_SCALING = {
    applied: false, fromDays: from, toDays: from,
    densityWindowDays: density ? density.windowDays : null,
    examCount: density ? density.examCount : 0,
    examCountOverThreshold: 0,
    widenedByDays: 0,
    reason: 'Below the exam-wave threshold (' + (density ? density.examCount : 0)
            + (density && density.examCount === 1 ? ' exam' : ' exams') + ' in '
            + (density ? density.windowDays : 0) + ' days) — default horizon kept.'
  };

  // The switch that turns the whole rule off. It was declared in the registry,
  // rendered on the settings screen, saved to PropertiesService and read by
  // nothing — so "on" and "off" produced identical plans. A control that saves
  // and changes nothing is the same lie as one that saves nothing at all.
  if (!_policyFlag(policies, 'DYNAMIC_HORIZON_SCALING', true)) {
    out.HORIZON_SCALING.reason = 'Exam-wave horizon scaling is switched off, so the horizon was left at '
      + from + 'd' + (density
        ? ' (' + density.examCount + ' exam' + (density.examCount === 1 ? '' : 's')
          + ' in ' + density.windowDays + ' days)'
        : '') + '.';
    return out;
  }

  if (!density || !density.isDense) return out;
  if (from >= minDays) {
    out.HORIZON_SCALING.reason = 'Exam wave detected (' + density.examCount + ' exams in '
      + density.windowDays + ' days) but the horizon (' + from
      + 'd) is already at or beyond the ' + minDays + 'd minimum — kept as set.';
    return out;
  }

  var over = Math.max(0, density.examCount - density.threshold);
  var wanted = baseExpand + over * perExam;
  var to = Math.min(maxDays, Math.max(minDays, from + wanted));

  // A wave can only ever widen. Both the floor and the ceiling are editable, so
  // a ceiling set below the floor (or below where the plan already reaches) is
  // reachable from the settings screen — and the arithmetic above then returned
  // a horizon SHORTER than the one it started from, with widenedByDays negative
  // and a reason string calling the shrink a widening. Refusing to move is the
  // honest outcome: the ceiling forbids widening, so nothing widens.
  if (to <= from) {
    out.HORIZON_SCALING.reason = 'Exam wave detected (' + density.examCount + ' exams in '
      + density.windowDays + ' days) but the exam wave ceiling (' + maxDays
      + 'd) is not above the current horizon (' + from + 'd), so nothing was widened. '
      + 'Raise the ceiling above ' + from + 'd for a wave to extend the plan.';
    return out;
  }

  out.PLANNING_HORIZON_DAYS = to;
  out.HORIZON_SCALING.applied = true;
  out.HORIZON_SCALING.toDays = to;
  out.HORIZON_SCALING.examCountOverThreshold = over;
  out.HORIZON_SCALING.widenedByDays = to - from;
  out.HORIZON_SCALING.reason = 'Exam wave: ' + density.examCount + ' exams within '
    + density.windowDays + ' days (threshold ' + density.threshold + ') — horizon widened '
    + from + 'd → ' + to + 'd so steady-state load smoothing starts on Day 1'
    + (over > 0 ? ', with ' + over + ' extra exam' + (over === 1 ? '' : 's') + ' beyond the threshold adding '
        + (over * perExam) + 'd' : '')
    + (to === maxDays ? ' (at the ' + maxDays + 'd ceiling)' : '') + '.';
  return out;
}

/**
 * computeSchedule — The pure scheduling function.
 * 
 * Takes a complete snapshot of system state as plain data,
 * returns scheduling decisions as plain data.
 * The thin orchestrator in module6_triggers.js handles all I/O.
 *
 * @param {Object} input - Complete system state snapshot
 * @param {number} input.nowMs - Current timestamp in ms
 * @param {number} input.materializationHorizonMs - End of 72h materialization window in ms
 * @param {Array} input.capacityVector - Per-day capacity: [{dayMs, freeIntervals:[{startMs,endMs,durationMin}], totalWhitespaceMin}]
 * @param {Array} input.tasks - Open tasks: [{id, course, title, kind, dueAtMs, estHours, completedChunks, totalChunks, maxDailyChunks}]
 * @param {Array} input.existingBlocks - Already-crystallized StudyFlow blocks: [{id, taskId, startMs, endMs, status, locked, lastKnownUpdated}]
 * @param {Array} input.calendarEvents - ALL events in 72h window (for collision detection): [{id, title, startMs, endMs, isStudyBlock}]
 * @param {Object} input.policies - Scheduling policies (optional, falls back to SE_DEFAULTS)
 * @returns {Object} { newBlocks, updates, deletions, deficitTelemetry, flightPlan }
 */
function computeSchedule(input) {
  var nowMs = input.nowMs;
  /* Opt-in, and read from `input` rather than from `policies`. `_mergePolicies`
     copies EVERY key it is handed, so `policies.compact` would work mechanically
     -- which is exactly why it must not be used: `policies` is the persisted
     user-settings bag, and a flag that lives there is a flag some later run
     inherits without asking for it. Compaction is a decision about ONE run. */
  var isCompact = !!input.compact;
  var horizonMs = input.materializationHorizonMs || (nowMs + SE_DEFAULTS.MATERIALIZATION_HORIZON_HOURS * 3600000);
  var policies = _mergePolicies(input.policies);
  /* Every task leaves this line with a finite `dueAtMs`, and this is the only
     place that has to know why.
     A task record with no due date -- an inbox item, or a record written before
     the field existed -- used to reach three separate readouts and break each
     one differently. `_computeDeficitTelemetry` took the far-horizon branch,
     because `undefined <= horizonEndMs` is false, and `Math.max(1, (undefined
     - horizonStartMs) / 86400000)` is `Math.max(1, NaN)`: NaN propagated
     through `horizonWeight` and out via `Math.max(0, NaN)`, so deficitChunks,
     deficitHours and totalDemandChunks all reached the cockpit as NaN.
     `_buildFlightPlan` computed `Math.max(0, Math.round((undefined - nowMs) /
     86400000 * 10) / 10)` and reported a NaN `daysLeft` per task.
     `_computeBurnRates` was wrong in the other direction and quietly: the
     `dayMs >= task.dueAtMs` break never fired, so the task was credited the
     whole horizon as legal days and paced as though it had unlimited runway.
     Three symptoms, one cause, and normalizing here fixes all three rather
     than three patches that can drift apart.
     `dueAtAssumed` marks the substituted value, so a surface that wants to say
     "no deadline set -- planning against a 7-day default" can, instead of
     presenting an invented date as the user's own. */
  var DEFAULT_DUE_HORIZON_MS = _policyNum(policies, 'TASK_DEFAULT_DUE_DAYS', SE_DEFAULTS.TASK_DEFAULT_DUE_DAYS) * 24 * 3600000;
  /* WORK WITHOUT A DEADLINE IS PACED "AS SOON AS IT FITS", FROM NOW, ON EVERY RUN (X4, D-20). Its stored date was
     computed once at creation; left fixed, it passes in a day or two, and from then on the clamp to the due date
     stops the planner from placing any of it -- undated work would simply stop being scheduled. Recomputed each run
     from the work LEFT (the days it needs at the daily maximum, capped by TASK_DEFAULT_DUE_DAYS), it keeps the top
     pace until it is done, which is what "I want to study this now" asks for. (D-19 kept an assumed date fixed; that
     was a date meant as a deadline. Since D-20 it means "as soon as possible", which only makes sense from now.) */
  var _asapMaxPerDay = _policyNum(policies, 'MAX_CHUNKS_PER_DAY', SE_DEFAULTS.MAX_CHUNKS_PER_DAY);
  var _asapCapDays = _policyNum(policies, 'TASK_DEFAULT_DUE_DAYS', SE_DEFAULTS.TASK_DEFAULT_DUE_DAYS);
  /* OVERDUE WORK IS PLANNED, AS SOON AS POSSIBLE (W2, the student's decision 2026-09-27). A past-due task used to get
     no legal days (the placer only offers time before the due date), so it was silently given nothing: the missed
     Matris assignment, the Chapter 1 items due yesterday. Not an exam (a sitting that has passed is a question for the
     exam plan, not work to do) and not catch-up (it has its own lecture-bound date): it gets the same "as soon as
     it fits" window as undated work, marked `overdue` with its real date kept in `overdueSinceMs` for the screens. */
  var _isOverdueWork = function (task) {
    return task && typeof task.dueAtMs === 'number' && isFinite(task.dueAtMs) && task.dueAtMs <= nowMs && !task.completed
      && task.dueAtAssumed !== true && task.kind !== 'exam' && String(task.id || '').indexOf('catchup:') !== 0
      && !(typeof isExamTask === 'function' && isExamTask(task));
  };
  /* A COURSE'S UNDATED WORK IS DUE BY ITS EXAM (2026-10-01, the student's week: Prestanda's 15 h assignment had no date,
     so its target rolled "the window from now" on every run and never came closer; with every day over-full it got
     nothing, run after run, and was left out of what "won't be ready" counts: 15 h of real work nobody saw). The
     course's next sitting bounds it: the work exists, and it is done before the course is examined at the latest. It
     stays undated (dueAtAssumed: the screens still say "no date", and the passport still asks for one), but it is
     planned and counted against that bound. A course with no dated sitting keeps the rolling window. */
  var _courseExamBound = {};
  (input.tasks || []).forEach(function (t) {
    if (!t || t.completed || t.kind !== 'exam' || t.dueAtAssumed === true || t.resitUndated === true) return;
    if (t.examRole === 'deferred' || t.examRole === 'not_mine' || t.examRole === 'not_an_exam') return;
    var due = Number(t.dueAtMs);
    var ck = String(t.course || '').trim().toUpperCase();
    if (ck && due > nowMs && (!_courseExamBound[ck] || due < _courseExamBound[ck])) _courseExamBound[ck] = due;
  });
  var _boundByCourseExam = function (task) {
    if (!_undatedCourseWork(task) || task.resitUndated === true || task.kind === 'exam') return null;
    return _courseExamBound[String(task.course || '').trim().toUpperCase()] || null;
  };
  var _withResolvedDue = function (task) {
    if (!task) return task;
    var examBound = _boundByCourseExam(task);
    if (examBound) {
      var bounded = {};
      for (var bk in task) { if (Object.prototype.hasOwnProperty.call(task, bk)) bounded[bk] = task[bk]; }
      bounded.dueAtMs = examBound;
      bounded.dueByCourseExam = true;
      return bounded;
    }
    if (task.dueAtAssumed === true || _isOverdueWork(task)) {
      var total = Number(task.totalChunks) || Math.ceil((Number(task.estHours) || 1) * 60 / (SE_DEFAULTS.CHUNK_DURATION_MIN));
      var left = Math.max(1, total - (Number(task.completedChunks) || 0));
      // in usual-size chunks: a task with longer chunks uses more of each day's limit per chunk (FX6)
      var asapDays = Math.min(_asapCapDays, Math.max(1, Math.ceil(left * _chunkLoadFor(policies, task) / Math.max(1, _asapMaxPerDay))));
      /* Overdue work keeps the whole window (W2, measured on the student's week): its order comes from its priority
         class, not from its date, and the "days it needs at the daily maximum" date closed its window after one day,
         so when that day went to an exam the overdue lab could not be placed on any later day at all. */
      if (task.dueAtAssumed !== true) asapDays = _asapCapDays;
      // a course item with no date yet is paced over the whole window, not rushed (_undatedCourseWork, 2026-09-28)
      if (_undatedCourseWork(task)) asapDays = _asapCapDays;
      var rolled = {};
      for (var rk in task) { if (Object.prototype.hasOwnProperty.call(task, rk)) rolled[rk] = task[rk]; }
      if (task.dueAtAssumed !== true) { rolled.overdue = true; rolled.overdueSinceMs = task.dueAtMs; }
      rolled.dueAtMs = nowMs + asapDays * 86400000;
      return rolled;
    }
    if (typeof task.dueAtMs === 'number' && isFinite(task.dueAtMs)) return task;
    var copy = {};
    for (var key in task) {
      if (Object.prototype.hasOwnProperty.call(task, key)) copy[key] = task[key];
    }
    copy.dueAtMs = nowMs + DEFAULT_DUE_HORIZON_MS;
    copy.dueAtAssumed = true;
    return copy;
  };
  /* `.map` rather than `.slice()`: the old "defensive copy" was shallow, so the
     task objects were still the caller's, and writing the resolved due date
     into one would have edited the caller's input in place. */
  var tasks = (input.tasks || []).map(_withResolvedDue);
  /* The same defect on the other input, and this was the worse half of it. A
     task is only written to in the branch that has already copied it; a BLOCK is
     written to whenever the drag branch fires -- `_reconcileExistingBlocks` sets
     `locked`, `startMs` and `endMs`, and then hands that object on as the
     authoritative position for the rest of the run. Under `.slice()` those three
     writes landed in the CALLER's objects, so `runNewSchedulingEngine` and
     `scratch/plan.js` each had their input edited under them and could read the
     engine's own decision back as though it were state they had measured. The
     copy has to happen HERE rather than inside the reconciler: this is the
     boundary, and a function that copies its own arguments protects only its own
     callers' callers.
     A per-block SHALLOW copy is enough, and is deliberately not a deep copy.
     Those scalars are the only fields this file writes to a block
     anywhere -- grep `block.locked =`, `block.startMs =`, `block.endMs =` and `block.lastKnownUpdated =`:
     `_reconcileExistingBlocks` holds every hit -- so cloning nested
     state that nothing mutates would cost a clone per block and protect
     nothing. Named by grep rather than by line number because this sentence
     first cited three line numbers, and adding the comment above it moved every
     one of them; a reader sent to the wrong lines learns the opposite of what
     the sentence claims.
     Always copying rather than copying on write, because the decision to write is
     taken inside `_reconcileExistingBlocks`, and re-testing for it here would be
     a second copy of that condition, free to drift away from the first. */
  var existingBlocks = (input.existingBlocks || []).map(function (b) {
    if (!b) return b;
    var copy = {};
    for (var key in b) {
      if (Object.prototype.hasOwnProperty.call(b, key)) copy[key] = b[key];
    }
    return copy;
  });
  var calendarEvents = (input.calendarEvents || []).slice();
  var capacityVector = (input.capacityVector || []).slice();

  // Dynamic Horizon Expansion: if the exam wave is dense, scale the planning
  // horizon outward so steady-state load smoothing starts on Day 1.
  // The decision itself lives in applyDynamicHorizon() so that the explanation
  // the user is shown and the number the scheduler actually uses are produced
  // by the same code — a UI that re-derives this would eventually disagree.
  //
  // `policies` is the third argument, and it is the whole point. Without it
  // `_examWaveNum` finds nothing, falls through to the registry row's default,
  // and the wave is counted over 28 days against a threshold of 3 no matter
  // what the user saved — while `handleExplainPlan` passes the policies and
  // reports the window they chose. "Exam wave window" set to 90 was a setting
  // the panel honoured and the scheduler ignored, which made the sentence
  // above false in precisely the case a user would go looking for it.
  policies = applyDynamicHorizon(policies, detectExamDensity(nowMs, tasks, policies));

  // ── Step 1: Reconcile existing blocks (3-way branch) ──
  var reconciliation = _reconcileExistingBlocks(existingBlocks, calendarEvents, nowMs, isCompact);

  /* ── Step 1b: a slot the student deleted stays empty (F-27) ──
     A block the student deletes from the calendar is a statement about that time. It used to be refilled on
     the very next run, usually in the same slot, because the task still needed the chunk and the slot was the
     best one. The chunk is still owed and is placed elsewhere; the slot is tombstoned until it has passed:
     the ones this run just found deleted (their last written position) and the earlier ones the caller read
     from the session records (`input.tombstones`). */
  /* A deleted slot stays empty only while the work it was for is still owed (2026-09-27, production: the student
     removed leftover tasks and their blocks, and catch-up debt was cleared, and those deletions kept the whole
     afternoon empty). The slot says "not at this time" about a piece of work; with the work gone, done or not in this
     run (a catch-up whose debt is paid), it says nothing. */
  var openTaskIds = {};
  tasks.forEach(function (t) { if (t && t.id && !t.completed) openTaskIds[t.id] = true; });
  var tombstones = (input.tombstones || []).filter(function (tb) { return tb && (!tb.taskId || openTaskIds[tb.taskId]); });
  /* A MASS DISAPPEARANCE IS NOT THE STUDENT (2026-09-29, production: 118 blocks "deleted by the student" in four
     batches, all during the 07:00 runs, kept the exam work out of most of Wednesday and Thursday and the day came out
     in 30-50 minute slivers of whatever was allowed). The student deletes a block or a few; dozens at once are the
     app's own passes (the duplicate cleanup, the one-sitting merge, the re-title) that removed events without a word
     to their records. At MASS_VANISH_MIN or more in one run they are filed as vanished (engine_deleted, no
     tombstone); the caller drops earlier batches from input.tombstones the same way. */
  var vanishedNow = reconciliation.deletions.filter(function (d) { return d.reason === 'user_deleted_reconcile'; });
  if (vanishedNow.length >= _policyNum(policies, 'MASS_VANISH_MIN', SE_DEFAULTS.MASS_VANISH_MIN)) {
    vanishedNow.forEach(function (d) { d.reason = 'vanished'; });
  }
  reconciliation.deletions.forEach(function (d) {
    if (d.reason !== 'user_deleted_reconcile') return;
    for (var tb = 0; tb < existingBlocks.length; tb++) {
      var eb = existingBlocks[tb];
      if (eb && eb.id === d.blockId && typeof eb.startMs === 'number' && typeof eb.endMs === 'number') {
        tombstones.push({ id: eb.id, taskId: eb.taskId, startMs: eb.startMs, endMs: eb.endMs });
        break;
      }
    }
  });
  /* WHAT A DELETION MEANS IS A SETTING (2026-09-27, the student: "if I don't want to do something it means I don't
     want to do THAT; it can schedule something else. When I want the time free I put my own event there").
     DELETED_SLOT_SCOPE 'work' (default): the slot is kept free of that work only, other work may use it.
     'all': the slot stays empty of any study until it has passed (the old F-27 behaviour). */
  var slotScopeAll = String(policies.DELETED_SLOT_SCOPE || SE_DEFAULTS.DELETED_SLOT_SCOPE) === 'all';
  var carveList = slotScopeAll ? tombstones : [];
  _SE_AVOID_BY_TASK = {};
  if (!slotScopeAll) tombstones.forEach(function (tb) {
    if (tb && tb.taskId) (_SE_AVOID_BY_TASK[tb.taskId] = _SE_AVOID_BY_TASK[tb.taskId] || []).push(tb);
  });
  capacityVector = _carveTombstones(capacityVector, carveList, nowMs, policies);

  // ── Step 2: Check for deadline extensions → release excess blocks ──
  var extensionDeletions = _checkDeadlineExtensions(tasks, reconciliation.activeBlocks, policies, nowMs);

  /* ── Step 2b: Free the slots this run is about to empty ──
   *
   * `calendarEvents` is a live snapshot of the calendar, so it still holds the
   * StudyFlow blocks Steps 1 and 2 just decided to delete. `_findBestSlot`
   * overlap-tests every entry in that list and has no notion of "this one is
   * doomed" -- the `isStudyBlock` test there only affects the anchoring SCORE,
   * it is not a collision exemption -- so a deleted block went on occupying its
   * own slot for the rest of the run. The time the deletion was supposed to
   * free could not be reclaimed, and `_materializeNewBlocks` silently placed
   * fewer blocks than the demand it had just been handed.
   *
   * Filtering the events is only HALF the job, which is the part that is easy
   * to miss. `capacityVector` is built by the caller from that same live
   * snapshot, BEFORE this function runs, so the doomed blocks were subtracted
   * from the day's free intervals on the way in. Measured: a task holding
   * 13:00-16:35 of a 13:00-17:00 window leaves a 25-minute remainder, under
   * MIN_USABLE_CHUNK_MIN, so those three days arrive with `freeIntervals: []`
   * and no amount of event filtering creates room inside an empty list.
   * `_reopenFreedIntervals` puts the freed minutes back, subtracting only the
   * events that are NOT being deleted, so the whitespace handed to the placer
   * reflects the world after this plan rather than the one before it.
   *
   * ── ONE CAPACITY NOTION, AND WHY IT IS THIS ONE ──
   *
   * Everything downstream of this point is handed `planningCapacity` -- the
   * placer, the burn rates, the deficit telemetry and the flight plan. That is a
   * correction rather than a tidy-up. Burn rates used to be computed from the
   * RAW vector, the pre-deletion calendar, while the placer was handed the
   * reopened one: a single run measured the same week two ways, and used the
   * smaller number to decide urgency. The blocks this run is about to delete
   * are, by definition, not consuming capacity in the world the plan creates, so
   * charging them against the burn rate made every task read tighter than the
   * plan it was about to receive -- `legalDays` undercounted, `burnRate`
   * inflated, and `deficitTelemetry` reporting a shortfall that the same run was
   * about to resolve. `_reopenFreedIntervals`' own note on `effectiveCapacityMin`
   * already claimed `_computeBurnRates` read that field to count legal days. It
   * read `totalWhitespaceMin` and `anchorDeductionMin` instead, from a different
   * vector; both halves of that are now what the note always said they were.
   *
   * `reconciliation` has already run against the unfiltered snapshot and is not
   * re-run. The vector RETURNED to the caller is still the measured one, and
   * that distinction is deliberate rather than a leftover -- see the note on the
   * returned field.
   */
  var doomedBlockIds = {};
  var _markDoomed = function (list) {
    for (var dd = 0; dd < list.length; dd++) {
      var doomedId = list[dd] && list[dd].blockId;
      if (doomedId) doomedBlockIds[doomedId] = true;
    }
  };
  _markDoomed(reconciliation.deletions);
  _markDoomed(extensionDeletions);

  /* ── Step 2c: Compaction (opt-in) ──
   *
   * Placed HERE, after the doom set exists and before the reopen below, because
   * the two depend on each other in one direction only: compaction has to run
   * against the RECONCILED state, and the reopen has to run against the moves
   * compaction decided. Doing it the other way -- reopening first, as "release
   * its minutes into the pool" reads on its own -- would free every candidate's
   * minutes before anything had decided whether that candidate is moving, and
   * `_materializeNewBlocks` would then be free to place a NEW block for another
   * task into minutes the candidate is still occupying. A candidate that then
   * found no earlier slot would stay where it is, on top of the new block, and
   * nothing downstream would notice: both events are legal, the plan reports
   * both, and the collision only exists on the calendar.
   *
   * So the order is: decide the moves, mark the movers' OLD spans as freed, and
   * re-occupy their NEW spans as phantoms before the reopen measures anything.
   * A move that overlaps its own old position then leaves only its true
   * remainder free, which is the correct reading of the world the move creates.
   *
   * A block `_checkDeadlineExtensions` has just released is filtered out: it is
   * already doomed, and moving it would emit both a move and a deletion for one
   * event. */
  var compactMoves = [];
  if (isCompact) {
    var compactCandidates = [];
    for (var cc = 0; cc < reconciliation.compactCandidates.length; cc++) {
      var candBlock = reconciliation.compactCandidates[cc];
      if (candBlock && !doomedBlockIds[candBlock.id]) compactCandidates.push(candBlock);
    }
    compactMoves = _compactExistingBlocks(
      compactCandidates, capacityVector, calendarEvents, tasks, policies, nowMs).moves;
    for (var mvi = 0; mvi < compactMoves.length; mvi++) {
      doomedBlockIds[compactMoves[mvi].blockId] = true;
    }
  }

  /* The hypothetical: the calendar as it will be once this plan is applied.
     Rebuilt only when something is actually being deleted -- with nothing doomed
     the two names hold the same arrays, which is the honest reading and leaves
     the no-deletion path doing exactly what it did before. */
  var planningEvents = calendarEvents;
  var planningCapacity = capacityVector;
  if (Object.keys(doomedBlockIds).length > 0) {
    planningEvents = calendarEvents.filter(function (ev) {
      if (!ev) return false;
      // `calendarItemId` is the other id an event may carry; the reconciler
      // keys on `id` alone, and matching both keeps the two in step.
      return !doomedBlockIds[ev.id] && !doomedBlockIds[ev.calendarItemId];
    });
    /* A compacted block's event is filtered out above and its NEW position is
       put back as a phantom before anything measures the day. The phantom
       carries `isStudyBlock` so the anchoring score treats it as one of ours
       rather than as a lecture to snuggle up to, and it carries the block id so
       two movers cannot be packed onto the same slot. */
    for (var cpi = 0; cpi < compactMoves.length; cpi++) {
      var cmv = compactMoves[cpi];
      planningEvents.push({
        id: cmv.blockId,
        title: cmv.title,
        startMs: cmv.newStartMs,
        endMs: cmv.newEndMs,
        isStudyBlock: true,
        lastUpdatedMs: cmv.lastKnownUpdated
      });
    }
    planningCapacity = _reopenFreedIntervals(
      capacityVector, existingBlocks, calendarEvents, planningEvents, doomedBlockIds, policies);
    // the reopen gives a deleted block's minutes back; a slot the student deleted is not given back (F-27)
    planningCapacity = _carveTombstones(planningCapacity, carveList, nowMs, policies);
  }

  /* ── Step 2d: RE-PLAN THE UNTOUCHED FUTURE (W3, the student's decision 2026-09-27) ──
     "Rebalance is not prioritizing the next exam": blocks already on the calendar were counted first and never moved
     unless a deadline was predicted to be missed, so work placed weeks ahead held the next days while the next exam
     got nothing. Now every run releases the blocks the planner placed and nobody touched (in the write window, not
     started, not locked or dragged, not moved or acted on, study blocks of work in this run; catch-up, pre-reads and
     reviews are never in this set) and places the window again by priority. Afterwards the new plan is DIFFED with
     the old one (Step 4c): a block whose task and time are unchanged is KEPT (same event, nothing written), so a run
     with nothing new changes nothing. Opt out per run with input.keepPlaced. */
  var replanReleased = [];
  if (!input.keepPlaced) {
    var rpTask = {};
    tasks.forEach(function (t) { if (t && t.id) rpTask[t.id] = t; });
    var rpLead = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('BLOCK_LEAD_TIME_MIN', 10) : 10;
    var rpFloor = nowMs + rpLead * 60000;
    reconciliation.activeBlocks.forEach(function (b) {
      // by DAY, like the placer (its last day is planned whole): a block later that day would otherwise hold it
      if (!b || doomedBlockIds[b.id] || b.locked || !(b.startMs > rpFloor) || !(_dayStartMs(b.startMs) < horizonMs)) return;
      if (!b.taskId || !rpTask[b.taskId] || String(b.taskId).indexOf('catchup:') === 0) return;
      if (!(b.status === undefined || b.status === null || YIELDABLE_BLOCK_STATUS[b.status] === true)) return;
      if (typeof isStudyBlockTitle === 'function' && !isStudyBlockTitle(b.title || '')) return;
      replanReleased.push(b);
    });
    if (replanReleased.length) {
      var rpDeletions = replanReleased.map(function (b) { return { blockId: b.id, taskId: b.taskId, reason: 'replan', lastKnownUpdated: b.lastKnownUpdated }; });
      _markDoomed(rpDeletions);
      extensionDeletions = extensionDeletions.concat(rpDeletions);
      reconciliation.activeBlocks = reconciliation.activeBlocks.filter(function (b) { return !doomedBlockIds[b.id]; });
      planningEvents = calendarEvents.filter(function (ev) { return ev && !doomedBlockIds[ev.id] && !doomedBlockIds[ev.calendarItemId]; });
      for (var rpm = 0; rpm < compactMoves.length; rpm++) {
        var rpmv = compactMoves[rpm];
        planningEvents.push({ id: rpmv.blockId, title: rpmv.title, startMs: rpmv.newStartMs, endMs: rpmv.newEndMs, isStudyBlock: true, lastUpdatedMs: rpmv.lastKnownUpdated });
      }
      /* Rebuilt, not reopened: handing the released blocks' spans back to the measured vector kept each block's break
         padding busy, so run 1 could not see a slot that run 2 (reopening its own flush blocks) then found, and the
         plan moved on the second run. The calendar without the released blocks gives the same free time every run. */
      planningCapacity = (capacityVector.length && typeof buildCapacityVector === 'function')
        // the CALLER's policy bag: the one the measured vector was built with (the merged bag lost the day window:
        // production 2026-09-27, today's 12:44-16:50 became "no free time" and the day stayed empty)
        ? buildCapacityVector(planningEvents, nowMs, capacityVector.length, input.policies || policies)
        : _reopenFreedIntervals(capacityVector, existingBlocks, calendarEvents, planningEvents, doomedBlockIds, policies);
      // a released squeezed block's own time goes back to it (a short gap the rebuilt vector drops)
      planningCapacity = _offerReleasedSpans(planningCapacity, existingBlocks, doomedBlockIds, planningEvents, policies);
      planningCapacity = _carveTombstones(planningCapacity, carveList, nowMs, policies);
    }
  }

  // ── Step 3: Compute BurnRates for all open tasks ──
  // Against `planningCapacity`, so urgency is measured on the same calendar the
  // placement is about to use. See the note above -- the two used to differ.
  var burnRates = _computeBurnRates(tasks, planningCapacity, nowMs, policies, reconciliation.activeBlocks);

  // ── Step 3b: urgent work gets its fair share; later work's movable blocks yield (X4, D-20) ──
  // Decided on the ranked tasks just computed, then applied exactly like any other engine deletion: doomed, their
  // minutes reopened, and the tasks re-ranked on the calendar the plan will create. A yield is an engine deletion
  // (status engine_deleted, reason yield_to_urgent): never debt, never a tombstone.
  // retired by the re-plan (W3): with every untouched block released there is nothing left to yield, and a yield's
  // "do not claim that day back" rule only made the first re-plan differ from the next. Kept for input.keepPlaced.
  var yieldDeletions = input.keepPlaced ? _yieldForUrgent(burnRates, planningCapacity, reconciliation.activeBlocks, policies, nowMs, horizonMs) : [];
  if (yieldDeletions.length) {
    _markDoomed(yieldDeletions);
    reconciliation.activeBlocks = reconciliation.activeBlocks.filter(function (b) { return !doomedBlockIds[b.id]; });
    planningEvents = calendarEvents.filter(function (ev) {
      return ev && !doomedBlockIds[ev.id] && !doomedBlockIds[ev.calendarItemId];
    });
    for (var ypi = 0; ypi < compactMoves.length; ypi++) {
      var ymv = compactMoves[ypi];
      planningEvents.push({ id: ymv.blockId, title: ymv.title, startMs: ymv.newStartMs, endMs: ymv.newEndMs, isStudyBlock: true, lastUpdatedMs: ymv.lastKnownUpdated });
    }
    planningCapacity = _reopenFreedIntervals(capacityVector, existingBlocks, calendarEvents, planningEvents, doomedBlockIds, policies);
    planningCapacity = _carveTombstones(planningCapacity, carveList, nowMs, policies);
    burnRates = _computeBurnRates(tasks, planningCapacity, nowMs, policies, reconciliation.activeBlocks);
  }
  // ── Step 3c: a task whose chunk length was changed gets its untouched future blocks in the new length (FX6) ──
  // Only tasks whose length the student (or an AI plan) CHANGED (update_task stamps chunkMinSetAt); a block that is
  // locked, dragged, started or otherwise acted on keeps its length. An engine deletion like a yield: no debt.
  var resizeDeletions = _resizeStaleBlocks(burnRates, reconciliation.activeBlocks, policies, nowMs);
  if (resizeDeletions.length) {
    _markDoomed(resizeDeletions);
    reconciliation.activeBlocks = reconciliation.activeBlocks.filter(function (b) { return !doomedBlockIds[b.id]; });
    planningEvents = calendarEvents.filter(function (ev) {
      return ev && !doomedBlockIds[ev.id] && !doomedBlockIds[ev.calendarItemId];
    });
    for (var rpi = 0; rpi < compactMoves.length; rpi++) {
      var rmv = compactMoves[rpi];
      planningEvents.push({ id: rmv.blockId, title: rmv.title, startMs: rmv.newStartMs, endMs: rmv.newEndMs, isStudyBlock: true, lastUpdatedMs: rmv.lastKnownUpdated });
    }
    planningCapacity = _reopenFreedIntervals(capacityVector, existingBlocks, calendarEvents, planningEvents, doomedBlockIds, policies);
    planningCapacity = _carveTombstones(planningCapacity, carveList, nowMs, policies);
    burnRates = _computeBurnRates(tasks, planningCapacity, nowMs, policies, reconciliation.activeBlocks);
  }
  var engineDeletions = reconciliation.deletions.concat(extensionDeletions).concat(yieldDeletions).concat(resizeDeletions);
  // the day a task gave blocks up is not handed straight back to it by the placer below (X4)
  var yieldedDayTask = {};
  (function () {
    var yb = {};
    existingBlocks.forEach(function (b) { yb[b.id] = b; });
    yieldDeletions.forEach(function (y) { if (yb[y.blockId]) yieldedDayTask[_dayStartMs(yb[y.blockId].startMs) + '|' + y.taskId] = true; });
  })();

  // ── Step 4: Materialize new blocks within the 72h window ──
  var incumbentsByDay = {};
  var incTask = {};
  (burnRates || []).forEach(function (t) { if (t && t.id) incTask[t.id] = t; });
  replanReleased.forEach(function (b) {
    var dk = _dayStartMs(b.startMs);
    incumbentsByDay[dk] = incumbentsByDay[dk] || {};
    // what a task already held on a day, in CHUNKS: a sitting holds several (counting it as one made the share flip
    // between two tasks on every run)
    incumbentsByDay[dk][b.taskId] = (incumbentsByDay[dk][b.taskId] || 0) + Math.max(1, Math.round(_blockSpanFor(b, incTask[b.taskId], policies)));
  });
  var todayCapLoad = (typeof input.todayCapMin === 'number' && isFinite(input.todayCapMin) && input.todayCapMin >= 0)
    ? input.todayCapMin / _policyNum(policies, 'CHUNK_DURATION_MIN', SE_DEFAULTS.CHUNK_DURATION_MIN) : null;
  var placerTrace = input.trace ? [] : null;
  // trace another day than today: input.trace = 'YYYY-MM-DD'
  if (placerTrace && typeof input.trace === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trace)) {
    var tp = input.trace.split('-'); placerTrace.dayMs = new Date(+tp[0], +tp[1] - 1, +tp[2]).getTime();
  }
  if (placerTrace) {
    var d0 = placerTrace.dayMs || _dayStartMs(nowMs), d1 = d0 + 86400000;
    var ivs = function (day) { return day ? (day.freeIntervals || []).map(function (iv) { return new Date(iv.startMs).toTimeString().slice(0, 5) + '-' + new Date(iv.endMs).toTimeString().slice(0, 5); }).join(' ') || 'none' : 'no day'; };
    placerTrace.push('now ' + new Date(nowMs).toString().slice(0, 33) + '; caller free today ' + ivs((input.capacityVector || [])[0])
      + '; planning free today ' + ivs(planningCapacity[0]) + '; released for re-plan ' + replanReleased.length);
    tombstones.forEach(function (tb) {
      if (tb.endMs > Math.max(nowMs, d0) && tb.startMs < d1) placerTrace.push('deleted-slot kept empty: ' + new Date(tb.startMs).toString().slice(0, 21) + ' -> ' + new Date(tb.endMs).toTimeString().slice(0, 5) + ' (' + String(tb.taskId || '').slice(0, 20) + ')');
    });
    (input.calendarEvents || []).forEach(function (ev) {
      if (!ev || ev.endMs <= Math.max(nowMs, d0) || ev.startMs >= d1) return;
      var a = new Date(ev.startMs), b = new Date(ev.endMs);
      placerTrace.push('busy today: ' + String(ev.title || '(untitled)').slice(0, 40) + ' ' + a.toDateString().slice(4, 10) + ' '
        + ('0' + a.getHours()).slice(-2) + ':' + ('0' + a.getMinutes()).slice(-2) + ' -> ' + b.toDateString().slice(4, 10) + ' '
        + ('0' + b.getHours()).slice(-2) + ':' + ('0' + b.getMinutes()).slice(-2) + (ev.isStudyBlock ? ' (study)' : ''));
    });
  }
  /* Red work first (Q91): which work is red and which may wait for it, decided once, on the calendar this plan is
     about to use, and read by the placer and the outlook alike. */
  var redFirst = null;
  try { redFirst = _redFirstContext(burnRates, planningCapacity, reconciliation.activeBlocks, policies, nowMs); } catch (eRf) { redFirst = null; }
  if (placerTrace && redFirst) {
    var rfTitle = function (id) { var t = burnRates.filter(function (x) { return x.id === id; })[0]; return t ? String(t.title).slice(0, 26) : id; };
    placerTrace.push('red first (' + redFirst.mode + ', protected at ' + Math.round(redFirst.safeMin) + ' min a day): red ' + redFirst.redIds.map(rfTitle).join(', ')
      + '; may wait ' + redFirst.waitIds.map(function (id) { return rfTitle(id) + ' (by ' + new Date(redFirst.finishBy[id] - 86400000).toDateString().slice(4, 10) + ')'; }).join(', '));
  }
  var materialization = _materializeNewBlocks(burnRates, planningCapacity, reconciliation.activeBlocks, planningEvents, policies, nowMs, horizonMs, yieldedDayTask, incumbentsByDay, todayCapLoad, placerTrace, redFirst);
  if (_policyFlag(policies, 'DAY_RUNS', false)) materialization.newBlocks = _joinBackToBack(materialization.newBlocks, planningEvents, policies);

  /* ── Step 4a: a yield stands only if more urgent work took its time (X4) ──
     The fair split can say a task deserves more than it holds while the placer still cannot put it anywhere (no
     slot before its due time). A yield whose time nothing more urgent now occupies is cancelled, so the block
     simply stays: removing it would be churn, and the next run would find the same "excess" and remove another.
     A new block of work that is NOT more urgent sitting in a yielded block's time is the same churn (delete one,
     create another for the same or later work), so it is dropped and the old block kept. */
  if (yieldDeletions.length) {
    var dueOf = {};
    burnRates.forEach(function (t) { dueOf[t.id] = t.dueAtMs; });
    var blockById = {};
    existingBlocks.forEach(function (b) { blockById[b.id] = b; });
    var cancelled = {}, dropNew = {};
    yieldDeletions.forEach(function (y) {
      var yb = blockById[y.blockId];
      if (!yb) return;
      var over = materialization.newBlocks.filter(function (nb) { return nb.startMs < yb.endMs && nb.endMs > yb.startMs; });
      // "more urgent" by the same rule the yield used: due at least YIELD_MIN_GAP_DAYS sooner than the giver
      var gapMs = _policyNum(policies, 'YIELD_MIN_GAP_DAYS', SE_DEFAULTS.YIELD_MIN_GAP_DAYS) * 86400000;
      var urgentTook = over.some(function (nb) { return nb.taskId !== y.taskId && dueOf[nb.taskId] + gapMs <= dueOf[y.taskId]; });
      if (!urgentTook) {
        cancelled[y.blockId] = true;
        over.forEach(function (nb) { dropNew[nb.startMs + '|' + nb.taskId] = true; });
      }
    });
    if (Object.keys(cancelled).length) {
      yieldDeletions = yieldDeletions.filter(function (y) { return !cancelled[y.blockId]; });
      engineDeletions = engineDeletions.filter(function (d) { return !(d.reason === 'yield_to_urgent' && cancelled[d.blockId]); });
      materialization.newBlocks = materialization.newBlocks.filter(function (nb) { return !dropNew[nb.startMs + '|' + nb.taskId]; });
      existingBlocks.forEach(function (b) { if (cancelled[b.id]) reconciliation.activeBlocks.push(b); });
    }
  }

  /* ── Step 4c: the re-plan's diff (W3) ──
     A released block the new plan puts back at the same time for the same task is kept as it is: its deletion and
     the new block cancel out. What remains is exactly what moved: old blocks deleted (engine deletions, never debt)
     and new ones created. */
  if (replanReleased.length) {
    var keepNew = {}, keptOld = {};
    var bySlot = {};
    replanReleased.forEach(function (b) { bySlot[b.taskId + '|' + b.startMs + '|' + b.endMs] = b; });
    materialization.newBlocks.forEach(function (nb, i) {
      var old = bySlot[nb.taskId + '|' + nb.startMs + '|' + nb.endMs];
      if (old && !keptOld[old.id]) { keptOld[old.id] = true; keepNew[i] = true; }
    });
    /* STABILITY: the same work on the same day stays where the student already saw it. A new block for a task on a
       day where one of that task's released blocks (same length) sits in time nothing else now takes is dropped, and
       the old block kept: the priority decision (which work, which day) is the re-plan's; the exact minute is not
       worth moving a block the student may have planned around (measured: ~6 of the next days' blocks rewritten every
       morning for a shift of an hour). */
    var overlaps = function (a, b) { return a.startMs < b.endMs && b.startMs < a.endMs; };
    /* ...but only where the plan may still put study (Q103): an old block outside the day's window (placed under
       All-in, 07:35 on a Sunday whose window now opens at 12:00) is not "where the student saw it", it is a block the
       window no longer allows, and keeping it kept All-in's hours after All-in was turned off. */
    var capDay = {};
    (planningCapacity || []).forEach(function (cd) { if (cd && cd.dayMs != null) capDay[cd.dayMs] = cd; });
    var insideWindow = function (ob) {
      var cd = capDay[_dayStartMs(ob.startMs)];
      if (!cd || typeof cd.dayWindowStartMs !== 'number') return true;
      var lastMs = typeof cd.eveningEndMs === 'number' ? cd.eveningEndMs : cd.dayWindowEndMs;
      return ob.startMs >= cd.dayWindowStartMs && ob.endMs <= lastMs;
    };
    materialization.newBlocks.forEach(function (nb, i) {
      if (keepNew[i]) return;
      var cands = replanReleased.filter(function (ob) {
        return !keptOld[ob.id] && ob.taskId === nb.taskId && _dayStartMs(ob.startMs) === _dayStartMs(nb.startMs)
          && Math.abs((ob.endMs - ob.startMs) - (nb.endMs - nb.startMs)) < 60000 && insideWindow(ob);
      });
      for (var ci = 0; ci < cands.length; ci++) {
        var ob = cands[ci];
        var clash = materialization.newBlocks.some(function (x, j) { return j !== i && !keepNew[j] && overlaps(x, ob); })
          || replanReleased.some(function (k) { return k.id !== ob.id && keptOld[k.id] && overlaps(k, ob); })
          || reconciliation.activeBlocks.some(function (k) { return overlaps(k, ob); });
        if (!clash) { keptOld[ob.id] = true; keepNew[i] = true; break; }
      }
    });
    materialization.newBlocks = materialization.newBlocks.filter(function (nb, i) { return !keepNew[i]; });
    engineDeletions = engineDeletions.filter(function (d) { return !(d.reason === 'replan' && keptOld[d.blockId]); });
    replanReleased.forEach(function (b) { if (keptOld[b.id]) reconciliation.activeBlocks.push(b); });
  }

  // ── Step 4b: titles follow the plan across runs (F-29): the exam phase by the block's place in its task's plan ──
  var renumbers = _restampAcrossRuns(reconciliation.activeBlocks, materialization.newBlocks, burnRates,
    engineDeletions, compactMoves, nowMs, policies);

  // ── Step 5: Compute deficit telemetry ──
  /* THE TIME THE DAYS HOLD, COUNTED ONCE (Q91, measured 2026-10-07). planningCapacity is measured before this run
     places anything, with the blocks it released for re-planning back in the free time, so every new block -- and every
     old one the diff above kept in its place -- already sits inside its free intervals. Adding them again as "placed"
     counted them twice: the outlook gave Thursday 13.3 h of study on a day with 10 h free (the three days the planner
     writes, ~10 h too many), so work looked readier than it was and the shortfall smaller. Only the blocks that are busy
     in planningCapacity are added: those never released, and a compaction's new span. */
  var busyInPlanning = reconciliation.activeBlocks.filter(function (b) { return b && !doomedBlockIds[b.id]; })
    .concat(compactMoves.map(function (m) { return { id: m.blockId, startMs: m.newStartMs, endMs: m.newEndMs }; }));
  var deficitTelemetry = _computeDeficitTelemetry(burnRates, planningCapacity, policies, busyInPlanning, nowMs);
  try {
    deficitTelemetry.outlook = _forecastOutlook(burnRates, planningCapacity, busyInPlanning, policies, nowMs, redFirst);
  } catch (eOut) { deficitTelemetry.outlook = null; }
  _reportPlacementShortfall(deficitTelemetry, burnRates, reconciliation.activeBlocks, materialization.newBlocks,
    engineDeletions, nowMs, horizonMs, policies);

  // ── Step 6: Build per-task flight plan ──
  // No capacity argument: it never read one. The per-task figures it reports
  // (`legalDays`, `burnRate`, `pacingStatus`) are carried on the ranked tasks,
  // which is what makes them the same numbers Steps 3 and 5 used.
  /* What the student is shown about overdue work is its deadline, not the calm pace of its as-soon-as-possible
     window: it is reported as due now, all of it ("infeasible", the pace ladder's word for a missed date), exactly as
     before W2. Only the placement above used the window's pace (so an overdue item no longer raised every day's
     ceiling). */
  var flightPlan = _buildFlightPlan(burnRates.map(function (t) {
    if (!t || !t.overdue || !(t.remainingChunks > 0)) return t;
    return Object.assign({}, t, { burnRate: t.remainingChunks, pacingStatus: 'infeasible', dueAtMs: t.overdueSinceMs || t.dueAtMs });
  }), nowMs);
  /* Overdue work, said out loud (W2): which overdue tasks this plan gives time in the write window, and which it could
     not (the days are taken by exams and deadlines inside the urgent window). Never silent: Today and Work read it. */
  var overdueReport = [];
  burnRates.forEach(function (t) {
    if (!t.overdue || !(t.remainingChunks > 0)) return;
    var has = materialization.newBlocks.some(function (b) { return b.taskId === t.id; })
      || reconciliation.activeBlocks.some(function (b) { return b.taskId === t.id && b.startMs >= nowMs; });
    overdueReport.push({ id: t.id, title: t.title, course: t.course || null, overdueSinceMs: t.overdueSinceMs, planned: has,
      remainingChunks: t.remainingChunks });
  });

  // ── Assemble output ──
  return {
    newBlocks: materialization.newBlocks,
    /* Compaction moves ride in `updates`, not `deletions`: the event is never
       removed, only re-timed. `reconciliation.updates` still carries only
       `locked` entries, so the apply loop's two statuses stay disjoint -- a move
       is a thing to perform, a lock is a thing to record. */
    updates: reconciliation.updates.concat(compactMoves).concat(renumbers),
    deletions: engineDeletions,
    deficitTelemetry: deficitTelemetry,
    flightPlan: flightPlan,
    overdue: overdueReport,
    trace: placerTrace,
    /* The MEASURED vector, not `planningCapacity`, and the difference is the
       point rather than an oversight. Two true statements about one week:

       - the measured vector describes the calendar as it IS. A caller, the
         explanation panel or the cockpit that wants to say "you have this much
         free time" wants this one, and it is what the caller handed in.
       - `planningCapacity` describes the calendar as it will be once the
         deletions in this very plan are applied. It is a hypothetical, and it is
         the right input to a decision, which is why all four computations above
         take it. It is the wrong thing to report as the state of the calendar,
         because the time it shows as free is still occupied by blocks the user
         can see until the caller acts on `deletions`.

       Returning the hypothetical here would make `deficitTelemetry` and this
       field disagree for any caller reading both, and the field's name promises
       the measured one. Known and NOT fixed: `plan_explainer.js` computes its
       own supply from the measured vector too, so the supply it shows is the
       pre-deletion number while `deficitTelemetry` is now the post-deletion one.
       Those two agree today only because nothing deletes on the paths the
       explainer is driven from. Closing it means handing the planner vector to
       the explainer as well, which changes what that screen reports and belongs
       in its own change with its own before/after. */
    capacityVector: capacityVector,
    // The horizon decision this run actually made. It was computed above and
    // then dropped on the floor, so the explanation panel — which reads
    // `policies.HORIZON_SCALING` — never found it and re-derived the widening
    // for display instead. Two derivations of one decision is how a panel ends
    // up announcing a horizon the scheduler did not use. Handing back the real
    // one is what lets the two agree by construction rather than by luck.
    horizonScaling: policies.HORIZON_SCALING || null,
    // The effective policies after scaling, so a caller measuring capacity can
    // measure it over the same horizon the plan was made in.
    effectivePolicies: policies
  };
}


// ════════════════════════════════════════════════════════════════
// INTERNAL PURE FUNCTIONS
// ════════════════════════════════════════════════════════════════

/**
 * Merge caller-provided policies with defaults.
 *
 * This looped over SE_DEFAULTS and copied `policies[k]` for each key the table
 * happened to name — which made a table of *defaults* into a whitelist. Every
 * registry knob not duplicated here was dropped on the way in: the exam-wave
 * window and threshold, the whole horizon-scaling family, DYNAMIC_HORIZON_
 * SCALING, the daytime and evening boundaries. The settings screen saved them,
 * the explanation panel read them from the unmerged bag and reported them, and
 * the engine never saw them — so the two screens disagreed by construction and
 * the disagreement looked like a planner bug.
 *
 * `coursePolicies` had already been special-cased below rather than fixing
 * this, which is the tell: a whitelist that needs an exception has stopped
 * describing anything. Defaults now sit *under* whatever the caller passed
 * instead of filtering it, so the engine sees every setting the app can store.
 * A key that no consumer reads costs nothing; a key that reaches no consumer is
 * a control that does not work.
 */
function _mergePolicies(policies) {
  var merged = {};
  for (var dk in SE_DEFAULTS) {
    if (SE_DEFAULTS.hasOwnProperty(dk)) merged[dk] = SE_DEFAULTS[dk];
  }
  if (!policies) return merged;
  for (var k in policies) {
    if (!Object.prototype.hasOwnProperty.call(policies, k)) continue;
    // undefined/null means "not supplied", so the default stands. A stored
    // false or 0 is a decision and is carried through.
    if (policies[k] === undefined || policies[k] === null) continue;
    merged[k] = policies[k];
  }
  return merged;
}


/**
 * 3-way reconciliation of existing blocks against live calendar state.
 *
 * For each existing StudyFlow block:
 *   1. Exists & unchanged → keep in activeBlocks
 *   2. Exists & modified (user dragged it) → mark locked, keep in activeBlocks
 *   3. Does not exist (user deleted in Calendar) → mark user_deleted, add to deletions
 *
 * Also detects foreign event collisions: a non-StudyFlow event
 * overlapping a StudyFlow block → the StudyFlow block yields.
 *
 * `isCompact` adds a fourth output and changes nothing about the three above.
 * Every block that reaches Branch 1 is, by construction, one the reconciler has
 * already decided to keep exactly where it is; under compaction that inertia is
 * the thing being relaxed, so the same blocks are ALSO reported as candidates
 * for a forward re-placement. They stay in `activeBlocks` -- a candidate has not
 * moved yet, and dropping it would tell the per-day chunk accounting that the
 * day just lost a block it is still holding. Whether any of them actually moves
 * is decided later, against real whitespace, by `_compactExistingBlocks`.
 *
 * @returns {{ activeBlocks: Array, updates: Array, deletions: Array, compactCandidates: Array }}
 */
function _reconcileExistingBlocks(existingBlocks, calendarEvents, nowMs, isCompact) {
  var activeBlocks = [];
  var updates = [];
  var deletions = [];
  var compactCandidates = [];

  // Build a lookup of all calendar events by ID for fast access
  var calEventMap = {};
  for (var i = 0; i < calendarEvents.length; i++) {
    calEventMap[calendarEvents[i].id] = calendarEvents[i];
  }

  for (var b = 0; b < existingBlocks.length; b++) {
    var block = existingBlocks[b];
    var liveEvent = calEventMap[block.id];

    // ── Branch 3: Does not exist (user deleted) ──
    if (!liveEvent) {
      deletions.push({
        blockId: block.id,
        taskId: block.taskId,
        reason: 'user_deleted_reconcile',
        lastKnownUpdated: block.lastKnownUpdated
      });
      continue;
    }

    // ── Branch 2: Exists but modified (user dragged) ──
    if (!block.locked && block.lastKnownUpdated && liveEvent.lastUpdatedMs) {
      var timestampChanged = liveEvent.lastUpdatedMs !== block.lastKnownUpdated;
      var positionChanged = (liveEvent.startMs !== block.startMs || liveEvent.endMs !== block.endMs);
      if (timestampChanged && positionChanged) {
        block.locked = true;
        block.startMs = liveEvent.startMs;
        block.endMs = liveEvent.endMs;
        updates.push({
          blockId: block.id,
          taskId: block.taskId,
          newStatus: 'locked',
          reason: 'user_drag_detected',
          lastKnownUpdated: liveEvent.lastUpdatedMs
        });
      }
    }

    /* From here on the block is where the calendar says it is, as of this read (F-20). `existingBlocks` carries
       what the engine last WROTE, because that is what the drag check above compares against; everything after
       it plans with the live position, and every write this run makes is guarded against the live stamp, so
       an edit that is not a drag (a colour, a title) never reads as a mid-run change. */
    block.startMs = liveEvent.startMs;
    block.endMs = liveEvent.endMs;
    if (liveEvent.lastUpdatedMs) block.lastKnownUpdated = liveEvent.lastUpdatedMs;

    // ── Foreign collision detection ──
    // If a non-StudyFlow event now overlaps this block, yield
    /* A block the student placed (locked) yields too, to an event that came AFTER it (2026-10-04: a push landed on
       Sunday's Climbing and, locked, was kept under it for good). An event already there when the student put the
       block on it was their choice; a deadline marker is a moment, not an occupation. Released, not missed: the
       deletion below is the engine's (engine_deleted), and the work is planned again. */
    if (block.startMs > nowMs) {
      var hasCollision = false;
      for (var c = 0; c < calendarEvents.length; c++) {
        var foreign = calendarEvents[c];
        if (foreign.id === block.id) continue;
        if (foreign.isStudyBlock) continue;
        if (block.locked) {
          if (!(foreign.lastUpdatedMs > (block.lastKnownUpdated || 0))) continue;
          if (typeof _wnIsDeadlineMarker === 'function' && _wnIsDeadlineMarker(foreign.title)) continue;
          if (typeof isCatchUpBlockTitle === 'function' && isCatchUpBlockTitle(foreign.title || '')) continue;
        }
        // Check temporal overlap
        if (foreign.startMs < block.endMs && foreign.endMs > block.startMs) {
          hasCollision = true;
          break;
        }
      }
      if (hasCollision) {
        deletions.push({
          blockId: block.id,
          taskId: block.taskId,
          reason: 'foreign_collision',
          lastKnownUpdated: block.lastKnownUpdated
        });
        continue;
      }
    }

    // ── Branch 1: Exists & unchanged → keep ──
    activeBlocks.push(block);

    /* ── Compaction candidacy ──
       Movable means three things, and each excludes a block the user has a
       claim on:

       - `!block.locked` keeps a dragged block where the student put it. That is
         the same promise Branch 2 makes, and compaction is not entitled to
         override it just because the block is otherwise unchanged.
       - `block.startMs > nowMs` keeps a block that has already begun. Moving a
         block the student may be sitting in the middle of is not a scheduling
         decision, and `_findBestSlot` would refuse the past anyway.
       - a taskId: a block the self-healing fallback filed as `__inferred__`
         (module6_triggers.js:445) has no task to consult for its course rhythm
         or its break buffer, so it has no defensible new position. */
    if (isCompact && !block.locked && block.startMs > nowMs && block.taskId) {
      compactCandidates.push(block);
    }
  }

  return {
    activeBlocks: activeBlocks,
    updates: updates,
    deletions: deletions,
    compactCandidates: compactCandidates
  };
}


/* Remove tombstoned slots (F-27) from a capacity vector's free intervals. Returns a new vector; days without an
   overlap are the same objects. A piece left shorter than a chunk is not capacity (the F-30 rule), so it goes too. */
/* The slots the student deleted this work from (DELETED_SLOT_SCOPE 'work'): taken out of the intervals offered to
   THAT task only. Set per run in computeSchedule. */
var _SE_AVOID_BY_TASK = {};
function _avoidDeletedFor(task, ivs) {
  var tbs = task && _SE_AVOID_BY_TASK[task.id];
  if (!tbs || !tbs.length) return ivs;
  var out = [];
  (ivs || []).forEach(function (iv) {
    var parts = [iv];
    tbs.forEach(function (tb) {
      var next = [];
      parts.forEach(function (p) {
        if (tb.endMs <= p.startMs || tb.startMs >= p.endMs) { next.push(p); return; }
        if (tb.startMs > p.startMs) next.push(Object.assign({}, p, { startMs: p.startMs, endMs: tb.startMs }));
        if (tb.endMs < p.endMs) next.push(Object.assign({}, p, { startMs: tb.endMs, endMs: p.endMs }));
      });
      parts = next;
    });
    out = out.concat(parts);
  });
  return out;
}
function _carveTombstones(capacityVector, tombstones, nowMs, policies) {
  var live = (tombstones || []).filter(function (t) { return t && t.endMs > nowMs && t.endMs > t.startMs; });
  if (!live.length) return capacityVector;
  var minPiece = Math.max(_policyNum(policies, 'MIN_USABLE_CHUNK_MIN', SE_DEFAULTS.MIN_USABLE_CHUNK_MIN),
    _policyNum(policies, 'CHUNK_DURATION_MIN', SE_DEFAULTS.CHUNK_DURATION_MIN)) * 60000;
  var carveList = function (list) {
    var ps = list.slice();
    live.forEach(function (t) {
      var nx = [];
      ps.forEach(function (iv) {
        if (t.endMs <= iv.startMs || t.startMs >= iv.endMs) { nx.push(iv); return; }
        if (t.startMs - iv.startMs >= minPiece) nx.push(Object.assign({}, iv, { endMs: t.startMs }));
        if (iv.endMs - t.endMs >= minPiece) nx.push(Object.assign({}, iv, { startMs: t.endMs }));
      });
      ps = nx;
    });
    return ps;
  };
  return capacityVector.map(function (day) {
    // a slot the student deleted in the evening stays empty too
    if (day && day.eveningIntervals && day.eveningIntervals.length) day = Object.assign({}, day, { eveningIntervals: carveList(day.eveningIntervals) });
    if (!day || !day.freeIntervals || !day.freeIntervals.length) return day;
    var pieces = day.freeIntervals.slice();
    var touched = false;
    live.forEach(function (t) {
      var next = [];
      pieces.forEach(function (iv) {
        if (t.endMs <= iv.startMs || t.startMs >= iv.endMs) { next.push(iv); return; }
        touched = true;
        if (t.startMs - iv.startMs >= minPiece) next.push(Object.assign({}, iv, { endMs: t.startMs }));
        if (iv.endMs - t.endMs >= minPiece) next.push(Object.assign({}, iv, { startMs: t.endMs }));
      });
      pieces = next;
    });
    if (!touched) return day;
    var before = 0, after = 0;
    day.freeIntervals.forEach(function (iv) { before += (iv.endMs - iv.startMs) / 60000; });
    pieces.forEach(function (iv) { after += (iv.endMs - iv.startMs) / 60000; });
    var out = Object.assign({}, day);
    out.freeIntervals = pieces;
    out.totalWhitespaceMin = Math.max(0, Math.round((day.totalWhitespaceMin || 0) - (before - after)));
    out.effectiveCapacityMin = Math.max(0, Math.round((day.effectiveCapacityMin || 0) - (before - after)));
    out.tombstonedMin = Math.round(before - after);
    return out;
  });
}


/**
 * Forward-pack existing blocks into earlier whitespace on their OWN day.
 *
 * This is the placement half of compaction and it is deliberately not a second
 * packer. `_findBestSlot` already encodes the four rules a block must satisfy --
 * anchor scoring, the course break buffer, the deadline clamp and the sleep
 * guard -- and a parallel implementation would get a different subset of them
 * subtly wrong. It is handed the same function with one extra bound.
 *
 * Two things about the interval list it searches are load-bearing.
 *
 * 1. The block's OWN span is offered back to it. `capacityVector` is measured
 *    from the live calendar, so the block's current minutes are subtracted as
 *    busy time and the search would see only whitespace OUTSIDE its own
 *    territory -- the one place a forward pack most wants to reach. This is the
 *    same defect `_reopenFreedIntervals` exists to fix one level up, and it is
 *    why the reopen the caller performs afterwards covers these blocks too.
 *
 * 2. The block is removed from its own collision list. `_findBestSlot`
 *    overlap-tests every event it is handed, so leaving the block in would make
 *    every candidate inside its own span collide with itself and slide past.
 *
 * Same-day only, which is a scope decision rather than an oversight: the caller
 * counts each block against its day's chunk ceiling before and after placement,
 * and a block that changed days would silently move a chunk from one day's
 * budget to another's. Packing within the day keeps that accounting exact.
 *
 * Candidates are walked in ascending start order, so the earliest block claims
 * the earliest gap and the pass is deterministic. A candidate with no earlier
 * fit is left alone -- not deleted, not re-written -- because the event is still
 * on the calendar exactly where it was.
 *
 * Pure: reads its arguments, writes nothing, returns the moves to make.
 *
 * @returns {{ moves: Array }} one entry per block that found an earlier slot
 */
function _compactExistingBlocks(candidates, capacityVector, calendarEvents, tasks, policies, nowMs) {
  var moves = [];
  if (!candidates || !candidates.length) return { moves: moves };

  var byDay = {};
  for (var d = 0; d < capacityVector.length; d++) {
    byDay[_dayStartMs(capacityVector[d].dayMs)] = capacityVector[d];
  }

  /* Task lookup, keyed the NORMALIZED way block task ids are compared everywhere. A block's `taskId` and the task's `id`
     are compared normalized everywhere else in this file, so a plain `===` here
     would miss the same task and quietly hand the placer `null` -- which costs
     the block its course's break buffer and chunk rhythm. */
  var taskIndex = {};
  for (var t = 0; t < (tasks || []).length; t++) {
    var tk = tasks[t];
    if (!tk) continue;
    taskIndex[String(tk.id || '').replace(/[-_]/g, '').toLowerCase()] = tk;
  }

  var ordered = candidates.slice().sort(function (a, b) { return a.startMs - b.startMs; });
  var placedSpans = [];

  for (var c = 0; c < ordered.length; c++) {
    var block = ordered[c];
    /* The block's own length, not its course's `chunkMin`. Every other caller
       of `_findBestSlot` is placing a NEW chunk and asks the rhythm how long one
       should be; this one is moving a block that already exists and already has
       a length the student has been looking at. Changing it here would turn a
       compaction into a resize. */
    var durationMin = Math.round((block.endMs - block.startMs) / 60000);
    if (!(durationMin > 0)) continue;

    var dayMs = _dayStartMs(block.startMs);
    var day = byDay[dayMs];
    if (!day) continue;

    var intervals = [];
    var ivs = day.freeIntervals || [];
    for (var i = 0; i < ivs.length; i++) intervals.push({ startMs: ivs[i].startMs, endMs: ivs[i].endMs });
    intervals.push({ startMs: block.startMs, endMs: block.endMs });
    /* `minUsableMin` of 0: `_subtractBusyAndCoalesce` would otherwise discard a
       span shorter than `MIN_USABLE_CHUNK_MIN` (40 min), and the block's own
       span is exactly the one this pass must not lose -- a 30-minute block would
       be compacted only if it happened to sit beside a large enough neighbour. */
    intervals = _subtractBusyAndCoalesce(intervals, [], 0);

    var collisions = [];
    for (var e = 0; e < calendarEvents.length; e++) {
      var ev = calendarEvents[e];
      if (!ev || ev.id === block.id) continue;
      collisions.push(ev);
    }
    /* Spans this pass has already claimed, so two candidates cannot be packed
       onto the same slot and then both report a move into it. */
    for (var p = 0; p < placedSpans.length; p++) collisions.push(placedSpans[p]);

    var task = taskIndex[String(block.taskId || '').replace(/[-_]/g, '').toLowerCase()] || null;

    var slot = _findBestSlot(
      intervals, collisions, [], durationMin, nowMs, policies, dayMs, task, block.startMs - 1);
    if (!slot) continue;

    placedSpans.push({ id: block.id, startMs: slot.startMs, endMs: slot.endMs, isStudyBlock: true });
    moves.push({
      blockId: block.id,
      taskId: block.taskId,
      title: block.title,
      /* `moved` is a status the plan's apply loop has to know how to perform.
         `locked` -- the only other status `updates` has ever carried -- means
         "write a session field and touch nothing", which is why a move cannot
         ride in on it. */
      newStatus: 'moved',
      oldStartMs: block.startMs,
      oldEndMs: block.endMs,
      newStartMs: slot.startMs,
      newEndMs: slot.endMs,
      /* The snapshot value, carried for the same reason `deletions` carries it:
         the apply loop compares it against the event's live `getLastUpdated()`
         and skips the move if the student edited the block in the meantime. */
      lastKnownUpdated: block.lastKnownUpdated
    });
  }

  return { moves: moves };
}


/* WHO OWNS A BLOCK: THE ID DECIDES, THE TITLE IS ONLY A FALLBACK FOR BLOCKS WITH NO OWNER. (F-21)
   Five places decided "does this block belong to this task" with `taskId matches OR the block's title
   CONTAINS the task's title`. For coursework that was a self-healing convenience. For catch-up debt it was
   destructive: every catch-up task is titled `Catch-Up`, so every catch-up block "belonged" to EVERY catch-up
   task. For a course with 2 blocks and 4 chunks owed the engine counted all 7 catch-up blocks in the plan,
   read the surplus as a deadline extension and deleted the latest ones -- including another course's -- and
   then placed replacements at the same times. It is the same for "Rapport" and "Rapport 2".
   A block written by the engine carries its owner's id. Only a block with NO owner (a self-healed calendar
   event, taskId `__inferred__` or empty) has nothing but its title to be matched by. Pinned by
   scratch/overhaul/probe_f21_catchup_churn.js. */
function _blockHasOwner(block) {
  return !!(block && block.taskId && block.taskId !== '__inferred__');
}

/**
 * Detect deadline extensions and release excess crystallized blocks.
 *
 * If a Canvas deadline moved later, BurnRate drops. Blocks that were
 * scheduled under the old, higher BurnRate may no longer be justified.
 * We release future unlocked blocks for that task if the new BurnRate
 * indicates excess allocation.
 *
 * Takes no capacity vector. It was passed one for as long as it has existed and
 * never read it -- not a stale argument from a refactor, just one that was never
 * needed: every decision here is about BLOCKS (which to release) and DEADLINES
 * (how much is now owed), and neither question is answered by how much
 * whitespace a day holds. Removed 2026-09-21 with the other one on
 * `_buildFlightPlan`, so the arity states the dependencies instead of leaving a
 * reader to check whether the argument matters.
 */
function _checkDeadlineExtensions(tasks, activeBlocks, policies, nowMs) {
  var deletions = [];

  // -- Orphan Sweep: release future blocks for tasks that were deleted from tasks --
  /* Keyed on the NORMALIZED id, the same `replace(/[-_]/g,'').toLowerCase()` the
   * two loops below have always used. This one compared `task.id` to
   * `block.taskId` by exact string, so the three tests in this function
   * disagreed about what "the same task" means: a block whose stored taskId
   * differed from the task's id only by case or a dash separator was read as
   * belonging to a deleted task and released as an orphan, while the
   * excess-release and fair-share passes went on treating it as live. The
   * orphan branch is the destructive one, so the disagreement could only ever
   * lose work. */
  var _normTaskId = function (v) {
    return String(v == null ? '' : v).replace(/[-_]/g, '').toLowerCase();
  };
  var taskMap = {};
  for (var ti = 0; ti < tasks.length; ti++) {
    var mappedId = _normTaskId(tasks[ti].id);
    if (mappedId) taskMap[mappedId] = tasks[ti];
  }

  for (var bi = activeBlocks.length - 1; bi >= 0; bi--) {
    var blk = activeBlocks[bi];
    if (blk.taskId && blk.endMs > nowMs && !blk.locked) {
      if (!taskMap[_normTaskId(blk.taskId)]) {
        deletions.push({
          blockId: blk.id,
          taskId: blk.taskId,
          reason: 'task_deleted_orphan',
          lastKnownUpdated: blk.lastKnownUpdated
        });
        activeBlocks.splice(bi, 1);
      }
    }
  }

  for (var t = 0; t < tasks.length; t++) {
    var task = tasks[t];
    var totalChunks = task.totalChunks || Math.ceil((task.estHours || 5) * 60 / policies.CHUNK_DURATION_MIN);
    /* The same definition of "remaining" `_computeBurnRates` uses, deliberately.
     *
     * This line recomputed it as `totalChunks - completedChunks` and ignored an
     * explicit `remainingChunks` completely, while the burn-rate pass -- whose
     * `remainingChunks` is what `_materializeNewBlocks` then tries to place --
     * honoured it. One run therefore carried two answers to "how many chunks
     * does this task still need": deletion decided on one, placement on the
     * other. Catch-up debt is the case that sets the field, and it is exactly
     * the work whose schedule is most sensitive to the count.
     *
     * `Math.max(0, ...)` also subsumes the `remaining >= 0` test in the guard
     * below, which is now always true: a task reporting more completed chunks
     * than it has would previously skip the release entirely instead of
     * releasing everything still scheduled for it. */
    var remaining = (task.remainingChunks != null)
      ? task.remainingChunks
      : Math.max(0, totalChunks - (task.completedChunks || 0));

    // Count how many future blocks are already scheduled for this task
    var futureBlocks = [];
    for (var b = 0; b < activeBlocks.length; b++) {
      var normTask = String(task.id || '').replace(/[-_]/g, '').toLowerCase();
      var normBlockTask = String(activeBlocks[b].taskId || '').replace(/[-_]/g, '').toLowerCase();
      var titleMatch = !_blockHasOwner(activeBlocks[b]) && task.title && activeBlocks[b].title && (activeBlocks[b].title.indexOf(task.title) !== -1);
      if ((normTask === normBlockTask || titleMatch) && activeBlocks[b].endMs > nowMs && !activeBlocks[b].locked) {
        futureBlocks.push(activeBlocks[b]);
      }
    }

    // If we have more future blocks than remaining chunks needed, release the excess
    if (futureBlocks.length > remaining && remaining >= 0) {
      // Sort future blocks by start time descending (remove latest first)
      futureBlocks.sort(function(a, b) { return b.startMs - a.startMs; });
      var excess = futureBlocks.length - Math.max(0, remaining);
      for (var e = 0; e < excess; e++) {
        deletions.push({
          blockId: futureBlocks[e].id,
          taskId: task.id,
          reason: 'deadline_extended',
          lastKnownUpdated: futureBlocks[e].lastKnownUpdated
        });
        // Remove from activeBlocks
        for (var r = activeBlocks.length - 1; r >= 0; r--) {
          if (activeBlocks[r].id === futureBlocks[e].id) {
            activeBlocks.splice(r, 1);
            break;
          }
        }
      }
    }

    // -- Fair-share daily cap rebalance: when competing tasks exist, trim unlocked blocks exceeding daily cap --
    /* Not with "One or two things a day" (Q91, measured 2026-10-07): there the placer lifts the per-task day caps on
       purpose (Q83: a piece of work may take the whole day), and every untouched block is placed again by it each run
       (W3), so this date-only cap (an exam 15+ days out: one block a day) only deleted the second sitting of a day the
       placer then put straight back: the same block deleted and created on every run. */
    if (tasks.length > 1 && taskGetsDeadlineRunup(task) && !_policyFlag(policies, 'DAY_RUNS', false)) {
      var farHorizonDays = policies.EXAM_FAR_HORIZON_DAYS || SE_DEFAULTS.EXAM_FAR_HORIZON_DAYS;
      var blocksByDay = {};
      var normTaskIdFairShare = String(task.id || '').replace(/[-_]/g, '').toLowerCase();
      for (var fb = 0; fb < activeBlocks.length; fb++) {
        var ab = activeBlocks[fb];
        var normAbTaskId = String(ab.taskId || '').replace(/[-_]/g, '').toLowerCase();
        var abTitleMatch = !_blockHasOwner(ab) && task.title && ab.title && (ab.title.indexOf(task.title) !== -1);
        if ((normAbTaskId === normTaskIdFairShare || abTitleMatch) && ab.endMs > nowMs && !ab.locked) {
          var dStart = _dayStartMs(ab.startMs);
          if (!blocksByDay[dStart]) blocksByDay[dStart] = [];
          blocksByDay[dStart].push(ab);
        }
      }
      for (var dKey in blocksByDay) {
        var dayMs = parseInt(dKey, 10);
        var daysUntilDue = (task.dueAtMs - dayMs) / (24 * 3600000);
        var dayCap = (daysUntilDue > farHorizonDays) ? 1 : (task.maxDailyChunks || policies.BASELINE_CHUNKS_PER_DAY);
        /* INSIDE THE CRUNCH HORIZON THE TRIM DOES NOT UNDO WHAT THE PLACER EARNED. (F-25)
           `_taskDailyCapForTier` documents this very bug as fixed by sharing it between the placer and this
           trim; only the placer ever called it. This runs BEFORE burn rates exist (the tier's "earned" test
           reads `task.burnRate`), so it cannot re-derive whether a crunch day earned the ceiling, and cutting
           it to the baseline just frees the capacity for the placer to re-earn the same blocks: every run
           deleted 2 and recreated 2 for as long as the exam stayed in crunch. Whether a crunch day earns the
           ceiling is the placer's decision, made when it places; the trim keeps enforcing the caps that
           depend only on the DATE (far: 1/day, mid: the baseline). Pinned by probe_f25_rebalance_crunch.js. */
        var crunchHorizonDays = policies.EXAM_CRUNCH_HORIZON_DAYS || SE_DEFAULTS.EXAM_CRUNCH_HORIZON_DAYS;
        if (daysUntilDue <= crunchHorizonDays) dayCap = Math.max(dayCap, policies.MAX_CHUNKS_PER_DAY);
        var dayBlocks = blocksByDay[dKey];
        if (dayBlocks.length > dayCap) {
          dayBlocks.sort(function(a, b) { return b.startMs - a.startMs; });
          var dayExcess = dayBlocks.length - dayCap;
          for (var dx = 0; dx < dayExcess; dx++) {
            deletions.push({
              blockId: dayBlocks[dx].id,
              taskId: task.id,
              reason: 'rebalance_fair_share',
              lastKnownUpdated: dayBlocks[dx].lastKnownUpdated
            });
            for (var ar = activeBlocks.length - 1; ar >= 0; ar--) {
              if (activeBlocks[ar].id === dayBlocks[dx].id) {
                activeBlocks.splice(ar, 1);
                break;
              }
            }
          }
        }
      }
    }
  }

  return deletions;
}


/**
 * Compute BurnRate for each task using legal-whitespace days.
 *
 * BurnRate_i = remainingChunks / Σ 𝟙[K(d) > 0] for d in [today, due_i]
 *
 * Zero-whitespace lab days drop from the denominator, naturally
 * elevating today's burn rate to absorb bottlenecks early.
 *
 * @returns {Array} tasks sorted by priority (highest BurnRate first)
 */
function _computeBurnRates(tasks, capacityVector, nowMs, policies, ownBlocks) {
  var todayMs = _dayStartMs(nowMs);
  var results = [];
  /* THE PLANNER'S OWN BLOCKS DO NOT MAKE A DAY "UNUSABLE" (2026-10-02, F-21 red at Friday 08:45). A day counts towards a
     task's legal days when it has enough free time; measured on a calendar that holds this planner's own blocks, a day
     the last run filled stopped counting, the burn rose (two catch-ups: 4 legal days, then 3, then 4), the day's ceiling
     went 3 -> 4 -> 3, and every run added or removed a block. A day's own blocks count as usable time for that test,
     before and after the deadline cut alike, so the burn is a function of the work and the calendar, not of the plan. */
  var ownMinByDay = {}, ownIvByDay = {};
  (ownBlocks || []).forEach(function (b) {
    if (!b || !(b.endMs > b.startMs) || !(b.startMs >= nowMs)) return;
    var dk = _dayStartMs(b.startMs);
    ownMinByDay[dk] = (ownMinByDay[dk] || 0) + (b.endMs - b.startMs) / 60000;
    (ownIvByDay[dk] = ownIvByDay[dk] || []).push({ startMs: b.startMs, endMs: b.endMs });
  });

  // These three comparisons used to read SE_DEFAULTS directly while the rest of
  // this file read `policies.MAX_CHUNKS_PER_DAY` — so the flags on the pacing
  // readout ("crunch", "infeasible") were decided by the compiled-in literal no
  // matter what the user set, in a function that did not even accept a policy
  // bag. `policies` is now an argument; the SE_DEFAULTS fallback stays for the
  // callers that pass none, which keeps the signature backward-compatible.
  var _knob = function (key) {
    if (policies && typeof policies[key] === 'number' && isFinite(policies[key])) return policies[key];
    if (typeof resolveBoundaryParam === 'function') return resolveBoundaryParam(key, SE_DEFAULTS[key]);
    return SE_DEFAULTS[key];
  };
  var minUsableWhitespaceMin = _knob('MIN_USABLE_CHUNK_MIN');

  for (var t = 0; t < tasks.length; t++) {
    var task = tasks[t];
    var totalChunks = task.totalChunks || Math.ceil((task.estHours || 5) * 60 / SE_DEFAULTS.CHUNK_DURATION_MIN);
    var remaining = (task.remainingChunks !== undefined && task.remainingChunks !== null)
      ? task.remainingChunks
      : Math.max(0, totalChunks - (task.completedChunks || 0));

    if (remaining === 0) {
      results.push(Object.assign({}, task, {
        burnRate: 0,
        /* A task with nothing left is not being ordered, so it scores zero
           whatever its rank says -- `workRankScore(0, task)` is zero too, and
           writing the zero states the rule without the call. `workRank` is
           still reported, because the plan's explanation of where its
           neighbours sit is easier to read when every row says its rank. */
        rankScore: 0,
        workRank: (typeof workRankFor === 'function') ? workRankFor(task) : null,
        remainingChunks: 0,
        totalChunks: totalChunks,
        legalDays: 0,
        /* `completed`, not `complete`: this file used to emit `complete` here and
           then translate it to `completed` in buildFlightPlan, and the client's
           completion test still looks for the old spelling. One name for one
           state — `PACE_VOCABULARY` in rules.js carries `completed` and nothing
           else carries a second spelling. */
        pacingStatus: 'completed'
      }));
      continue;
    }

    // Count legal whitespace days between today and due date
    var legalDays = 0;
    for (var d = 0; d < capacityVector.length; d++) {
      var dayEntry = capacityVector[d];
      if (dayEntry.dayMs < todayMs) continue;
      if (dayEntry.dayMs >= task.dueAtMs) break;
      var effectiveWhitespace = dayEntry.totalWhitespaceMin - (dayEntry.anchorDeductionMin || 0) + (ownMinByDay[dayEntry.dayMs] || 0);
      /* The deadline's own day counts only for the free time BEFORE the deadline (F-57). A hand-in due at
         07:30 on a day whose free time opens at 10:00 was counted as a whole working day, so the burn rate
         spread its chunks over one day more than exists and the last day's share was never placed. */
      if (task.dueAtMs < dayEntry.dayMs + 24 * 3600000 && dayEntry.freeIntervals) {
        var beforeDueMin = 0;
        for (var fi = 0; fi < dayEntry.freeIntervals.length; fi++) {
          var fiv = dayEntry.freeIntervals[fi];
          var fEnd = Math.min(fiv.endMs, task.dueAtMs);
          if (fEnd > fiv.startMs) beforeDueMin += (fEnd - fiv.startMs) / 60000;
        }
        (ownIvByDay[dayEntry.dayMs] || []).forEach(function (ob) {
          var oEnd = Math.min(ob.endMs, task.dueAtMs);
          if (oEnd > ob.startMs) beforeDueMin += (oEnd - ob.startMs) / 60000;
        });
        effectiveWhitespace = Math.min(effectiveWhitespace, beforeDueMin);
      }
      if (effectiveWhitespace > minUsableWhitespaceMin) {
        legalDays++;
      }
    }

    // Extrapolate if task due date extends beyond the scanned capacity vector
    if (capacityVector.length > 0) {
      var lastVectorDayMs = capacityVector[capacityVector.length - 1].dayMs + 24 * 3600000;
      if (task.dueAtMs > lastVectorDayMs) {
        var extraDays = Math.floor((task.dueAtMs - lastVectorDayMs) / (24 * 3600000));
        // Approximately 5/7 of extra calendar days are usable weekdays
        legalDays += Math.max(0, Math.floor(extraDays * 5 / 7));
      }
    }

    // Guard against division by zero (task due today or past due)
    var baseBurnRate = (legalDays > 0) ? (remaining / legalDays) : Infinity;

    // Apply urgency multiplier to effective burn rate (inspects task priority OR course policy priority)
    var cp = (policies && policies.coursePolicies && (policies.coursePolicies[task.course] || policies.coursePolicies[String(task.course).toUpperCase()])) || null;
    /* Normalised here as well as in the readers, so a value arriving by any other
       route (a hand-built bag, a test fixture) is still compared in one casing. */
    var coursePrio = (cp && cp.priority != null) ? String(cp.priority).trim().toLowerCase() : null;
    /* A course set to 'urgent' used to store, answer status:"success", and change
       nothing -- while the same word on a TASK is urgent two clauses to the right.
       `cockpitMapper` maps every task with burnRate >= 1.0 to 'urgent', so the word
       is not hypothetical. For a course it now means what it means for a task. */
    var isUrgentHigh = task.urgent || task.priority === 'high' || task.priority === 'urgent' ||
                       coursePrio === 'high' || coursePrio === 'urgent';
    var isLow = task.priority === 'low' || coursePrio === 'low';

    var urgencyMultiplier = 1.0;
    if (isUrgentHigh) {
      urgencyMultiplier = _policyReal(policies, 'URGENCY_MULT_HIGH', SE_DEFAULTS.URGENCY_MULT_HIGH);
    } else if (isLow) {
      urgencyMultiplier = _policyReal(policies, 'URGENCY_MULT_LOW', SE_DEFAULTS.URGENCY_MULT_LOW);
    }
    var effectiveBurnRate = (baseBurnRate === Infinity) ? Infinity : (baseBurnRate * urgencyMultiplier);

    /* The ladder itself now lives in rules.js, because this was one of FOUR
       answers to "how is this task going" and the other three disagreed with it:
       `assignment_state.js` coloured the card from literals 1.0/2.0 while this
       function — correctly — read the knobs at 2.0/4.0, so at a burn rate of 3.0
       the card said "High Urgency" over the words "Crunch Pace". This file's
       version was the right one, so it became the only one. */
    var pacingStatus = (typeof paceStatusFor === 'function')
      ? paceStatusFor(effectiveBurnRate, policies)
      : ((effectiveBurnRate > _knob('MAX_CHUNKS_PER_DAY')) ? 'infeasible'
        : ((effectiveBurnRate > _knob('BASELINE_CHUNKS_PER_DAY')) ? 'crunch' : 'on_track'));
    /* Work with no deadline cannot miss one (X3c): its date is a pace target, so at most it is going as fast as the
       day allows. "infeasible" made Today say "won't fit before it is due" about the Chapter 1 items. */
    if (pacingStatus === 'infeasible' && task.dueAtAssumed === true) pacingStatus = 'crunch';

    /* The score the ORDER uses, which is not the score the card REPORTS.
       `burnRate` above stays the honest answer to "how is this going" and is
       what the pace ladder, the telemetry and the client already read; the rank
       only decides who goes first. Conflating the two would mean a ranked-2
       task displayed as "Crunch" while its deadline said it was fine.

       Unrounded on purpose: this is the number the sort below actually compares,
       so the plan can be read back against the rule that produced it. */
    var rankScore = (typeof workRankScore === 'function') ? workRankScore(effectiveBurnRate, task) : effectiveBurnRate;

    /* `Infinity` is the honest answer to "chunks per legal day" when there are
       no legal days left, and it stays the RANK below so an overdue task still
       sorts first. It cannot be the REPORTED number: JSON.stringify renders
       Infinity as null, so the client received `null` and cockpitMapper's
       `?? 0.8` fallback -- which only substitutes for null and undefined --
       turned the most overdue task on the board into priority 'high' instead
       of 'urgent'. Reported as "all of it, today", which is the same claim in
       a number that survives the wire. `remaining` is > 0 here, because a task
       with nothing left returned early above. */
    var reportedBurnRate = (effectiveBurnRate === Infinity) ? remaining : effectiveBurnRate;

    results.push(Object.assign({}, task, {
      burnRate: Math.round(reportedBurnRate * 100) / 100,
      baseBurnRate: (baseBurnRate === Infinity) ? remaining : Math.round(baseBurnRate * 100) / 100,
      urgencyMultiplier: urgencyMultiplier,
      rankScore: rankScore,
      workRank: (typeof workRankFor === 'function') ? workRankFor(task) : null,
      remainingChunks: remaining,
      totalChunks: totalChunks,
      legalDays: legalDays,
      pacingStatus: pacingStatus
    }));
  }

  for (var pc = 0; pc < results.length; pc++) results[pc].priorityClass = _priorityClass(results[pc], nowMs, policies);
  /* EXAMS CLOSE TOGETHER SHARE EQUALLY (2026-09-27, the student: two re-exams two days apart are "virtually the same
     priority"). Exams whose sittings are within EXAM_CLUSTER_DAYS of the next form one cluster: each one's pace for
     sharing the day (shareBurn) is its work left over the days to the cluster's LAST sitting, so the earlier one no
     longer takes most of the days only because it comes first. The reported burn rate is untouched. */
  var clusterDays = _policyNum(policies, 'EXAM_CLUSTER_DAYS', SE_DEFAULTS.EXAM_CLUSTER_DAYS);
  var exams = results.filter(function (t) { return t.remainingChunks > 0 && taskGetsDeadlineRunup(t) && isFinite(t.dueAtMs) && t.dueAtMs > nowMs; })
    .sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });
  for (var ci = 0; ci < exams.length; ) {
    var cj = ci;
    while (cj + 1 < exams.length && exams[cj + 1].dueAtMs - exams[cj].dueAtMs <= clusterDays * 86400000) cj++;
    if (cj > ci) {
      var lastDue = exams[cj].dueAtMs;
      var daysToLast = Math.max(1, (lastDue - nowMs) / 86400000);
      for (var ck = ci; ck <= cj; ck++) exams[ck].shareBurn = exams[ck].remainingChunks / daysToLast;
    }
    ci = cj + 1;
  }

  // Sort: priority class first (W2), then highest rank score, then earliest dueAt, then lexicographic id.
  //
  // The burn rate stays the SECOND key even though it is what the score is
  // derived from: two tasks can score the same from different places -- a
  // relaxed urgent one and an urgent relaxed one -- and the real urgency is the
  // right way to break that tie. The id last keeps the order TOTAL, so two runs
  // over the same tasks produce the same plan.
  results.sort(function(a, b) {
    if (a.priorityClass !== b.priorityClass) return a.priorityClass - b.priorityClass;
    if (a.rankScore !== b.rankScore) return b.rankScore - a.rankScore;
    if (a.burnRate !== b.burnRate) return b.burnRate - a.burnRate;
    if (a.dueAtMs !== b.dueAtMs) return a.dueAtMs - b.dueAtMs;
    return (a.id || '').localeCompare(b.id || '');
  });

  return results;
}


/**
 * Materialize new study blocks within the 72h window.
 *
 * Pass 1: Pre-reads/reviews hugging lecture edges (anchor pass)
 * Pass 2: BurnRate-sorted steady-state deep work allocation
 *
 * Respects:
 * - 2 chunks/day baseline, 4 chunks/day emergency max
 * - Exam 24h taper (0-1 light chunk, 60m quiet buffer)
 * - Per-task maxDailyChunks (default 2)
 * - Round-robin fairness across competing tasks
 * - 50m chunk quantum with 40m minimum fallback
 */
/**
 * The rhythm one task is placed with: its chunk length, the gap left after it,
 * and the buffer kept around a campus event.
 *
 * `policies` here is the GLOBAL bag — `_mergePolicies` merges SE_DEFAULTS with a
 * stored system policy — so a bare `policies.CHUNK_DURATION_MIN` read is one
 * answer for every task in the run. A course that asked for 25-minute chunks
 * could never get them: the setting was stored, the resolver produced the right
 * number, and this loop read a different object. It reads the course's own
 * record now, and falls back to the global, so the planner and the screen agree.
 *
 * Plain data in, plain data out — `coursePolicies` arrives already resolved,
 * which is what keeps this file free of storage access and testable in Node.
 */
function _rhythmFor(policies, course) {
  // Course ids are stored uppercased, and a task's `course` field is whatever
  // the calendar label produced. Trying both spellings here costs nothing and
  // stops a lower-case course from silently taking the global rhythm.
  var cp = null;
  if (policies && policies.coursePolicies && course) {
    cp = policies.coursePolicies[course] || policies.coursePolicies[String(course).toUpperCase()] || null;
  }
  function pick(courseSpelling, globalKey, allowZero) {
    var candidate;
    if (cp) {
      candidate = cp[courseSpelling];
      if (candidate === undefined || candidate === null) candidate = cp[globalKey];
    }
    var n = parseInt(candidate, 10);
    if (!isNaN(n) && (allowZero ? n >= 0 : n > 0)) return n;
    var g = parseInt(policies ? policies[globalKey] : NaN, 10);
    if (!isNaN(g) && (allowZero ? g >= 0 : g > 0)) return g;
    return SE_DEFAULTS[globalKey];
  }
  return {
    // A zero-minute chunk is not a length — it would place a block that ends
    // where it starts — so chunk refuses zero while the two gaps accept it.
    chunkMin: pick('chunkDurationMin', 'CHUNK_DURATION_MIN', false),
    breakMin: pick('breakDurationMin', 'BREAK_DURATION_MIN', true),
    travelMin: pick('travelBufferMin', 'TRAVEL_BUFFER_MIN', true)
  };
}

/* ── A TASK'S OWN CHUNK LENGTH (FX6, D-21) ───────────────────────────────────────────────────────────────────
   A task may carry `chunkMin` (the planner's size for heavy work, a pasted AI plan, or the student's own choice);
   its chunk counts are in that length. Everything else about its rhythm (the break after, the travel buffer) is
   still its course's. */
function _chunkMinFor(policies, task) {
  var own = task ? parseInt(task.chunkMin, 10) : NaN;
  return (own > 0) ? own : _rhythmFor(policies, task && task.course).chunkMin;
}

/* How much of the day's anti-cramming ceiling one block of this task uses: 1 for a chunk of its course's usual
   length, more for a longer one (a 90 min chunk where the course's is 50 counts 1.8). The ceiling is a count of
   usual-size chunks, so letting a task use long chunks never means more study hours in a day. */
function _chunkLoadFor(policies, task) {
  var own = task ? parseInt(task.chunkMin, 10) : NaN;
  if (!(own > 0)) return 1;
  var usual = _rhythmFor(policies, task.course).chunkMin;
  return usual > 0 ? own / usual : 1;
}

/**
 * Return deleted blocks' minutes to the days they came from.
 *
 * `capacityVector` is measured from the live calendar by the caller, so every
 * block this run is about to delete is still subtracted from the day's free
 * intervals. On a day the plan had filled, that leaves a remainder smaller than
 * one chunk, `buildCapacityVector` drops it, and the day arrives with no free
 * intervals at all -- so the whitespace the deletion was meant to create simply
 * is not in the list the placer reads, and no amount of filtering the event
 * list conjures room inside an empty one.
 *
 * This rebuilds each affected day's intervals as "what was free" plus "what is
 * being freed", minus the busy events that SURVIVE. Subtracting the survivors
 * is what keeps it honest: a freed block that happens to sit under a lecture
 * the student added afterwards must not become schedulable time. Adjacent
 * pieces are coalesced so a day split in two by one doomed block is offered
 * again as the single stretch it now is.
 *
 * @param {Array} capacityVector - the caller's per-day capacity
 * @param {Array} existingBlocks - blocks as they arrived, for freed times
 * @param {Array} calendarEvents - the unfiltered snapshot, for freed times
 * @param {Array} remainingEvents - events NOT being deleted; the busy set
 * @param {Object} doomedBlockIds - blockId → true
 * @param {Object} policies
 * @return {Array} a capacity vector with the freed minutes offered again
 */
function _reopenFreedIntervals(capacityVector, existingBlocks, calendarEvents, remainingEvents, doomedBlockIds, policies) {
  var minUsable = (policies && typeof policies.MIN_USABLE_CHUNK_MIN === 'number')
    ? policies.MIN_USABLE_CHUNK_MIN
    : SE_DEFAULTS.MIN_USABLE_CHUNK_MIN;

  /* Freed spans, by id. The block objects carry the times; a block deleted as
     `user_deleted_reconcile` has no live event at all, and its minutes are
     already free in the vector, so re-adding them would be a harmless no-op
     rather than a lie. */
  var freed = [];
  var seen = {};
  var take = function (id, startMs, endMs) {
    if (!id || seen[id] || !(endMs > startMs)) return;
    seen[id] = true;
    freed.push({ startMs: startMs, endMs: endMs });
  };
  for (var b = 0; b < existingBlocks.length; b++) {
    var blk = existingBlocks[b];
    if (blk && doomedBlockIds[blk.id]) take(blk.id, blk.startMs, blk.endMs);
  }
  for (var c = 0; c < calendarEvents.length; c++) {
    var ev = calendarEvents[c];
    if (ev && doomedBlockIds[ev.id]) take(ev.id, ev.startMs, ev.endMs);
  }
  if (!freed.length) return capacityVector;
  /* Two freed blocks a short break apart free the break too (W3). The measured vector never held those minutes (a
     5-minute gap between two of our own blocks is below MIN_USABLE and was dropped), so reopening only the blocks
     themselves gave back a day of 50-minute islands that no chunk with its break could use: releasing a morning of
     blocks for the re-plan gave the placer nothing. Only gaps between two FREED spans are joined, and the busy events
     that remain are still subtracted below, so no minute that is really taken is handed out. */
  freed.sort(function (a, b) { return a.startMs - b.startMs; });
  var joined = [];
  for (var fj = 0; fj < freed.length; fj++) {
    var last = joined[joined.length - 1];
    if (last && freed[fj].startMs - last.endMs <= 30 * 60000) last.endMs = Math.max(last.endMs, freed[fj].endMs);
    else joined.push({ startMs: freed[fj].startMs, endMs: freed[fj].endMs });
  }
  freed = joined;

  var DAY_MS = 24 * 3600000;
  var out = [];

  for (var d = 0; d < capacityVector.length; d++) {
    var day = capacityVector[d];
    var dayStart = day.dayMs;
    var dayEnd = dayStart + DAY_MS;

    // Only touch days this deletion actually speaks about.
    var freedToday = [], freedEve = [];
    for (var f = 0; f < freed.length; f++) {
      var fs = Math.max(freed[f].startMs, dayStart);
      var fe = Math.min(freed[f].endMs, dayEnd);
      if (!(fe > fs)) continue;
      // only inside the day's window, and its evening part as evening time (Q103, _windowParts)
      var fwp = _windowParts(day, fs, fe);
      if (fwp.day) freedToday.push(fwp.day);
      if (fwp.eve) freedEve.push(fwp.eve);
    }
    if (!freedToday.length && !freedEve.length) { out.push(day); continue; }

    var busyToday = [];
    for (var r = 0; r < remainingEvents.length; r++) {
      var re = remainingEvents[r];
      if (!re || re.endMs <= dayStart || re.startMs >= dayEnd) continue;
      busyToday.push({ startMs: Math.max(re.startMs, dayStart), endMs: Math.min(re.endMs, dayEnd) });
    }

    var candidates = [];
    var ivs = day.freeIntervals || [];
    for (var i = 0; i < ivs.length; i++) candidates.push({ startMs: ivs[i].startMs, endMs: ivs[i].endMs });
    for (var g = 0; g < freedToday.length; g++) candidates.push(freedToday[g]);

    var freeIntervals = _subtractBusyAndCoalesce(candidates, busyToday, minUsable);
    // a freed block's evening minutes go back to the pressure evening, never to the day's own time (Q103)
    var eveningIntervals = day.eveningIntervals;
    if (freedEve.length) {
      eveningIntervals = _subtractBusyAndCoalesce((day.eveningIntervals || []).map(function (iv) { return { startMs: iv.startMs, endMs: iv.endMs }; }).concat(freedEve),
        busyToday, minUsable).map(function (iv) { iv.evening = true; return iv; });
    }

    var totalWhitespaceMin = 0;
    for (var w = 0; w < freeIntervals.length; w++) totalWhitespaceMin += freeIntervals[w].durationMin;

    out.push(Object.assign({}, day, {
      freeIntervals: freeIntervals,
      eveningIntervals: eveningIntervals,
      totalWhitespaceMin: totalWhitespaceMin,
      /* Kept consistent with the intervals it is derived from, and this note
         used to name the wrong reader: it said `_computeBurnRates` reads THIS
         FIELD to count legal days, and that function reads `totalWhitespaceMin`
         and `anchorDeductionMin` -- the two values this line is computed from,
         so the number is the same and the claim was still false. Both halves
         are true now: the fields burn reads are set just above, from the same
         rebuilt intervals, and burn is handed this vector. The invariant the
         note is protecting is unchanged and is the reason to keep it: a day
         whose capacity was restored must not still read as empty, because an
         empty day is a day the scheduler cannot see. */
      effectiveCapacityMin: Math.max(0, totalWhitespaceMin - (day.anchorDeductionMin || 0))
    }));
  }

  return out;
}

/**
 * Subtract busy spans from candidate spans, coalesce what is left, and drop
 * anything too short to hold a chunk.
 *
 * Pure. Spans are half-open [startMs, endMs); a busy span that merely touches a
 * candidate is not an overlap, which is what lets two abutting pieces coalesce
 * into one usable stretch.
 */
function _subtractBusyAndCoalesce(candidates, busy, minUsableMin) {
  var pieces = candidates.slice();
  for (var b = 0; b < busy.length; b++) {
    var next = [];
    for (var p = 0; p < pieces.length; p++) {
      var sp = pieces[p];
      if (busy[b].endMs <= sp.startMs || busy[b].startMs >= sp.endMs) { next.push(sp); continue; }
      if (busy[b].startMs > sp.startMs) next.push({ startMs: sp.startMs, endMs: busy[b].startMs });
      if (busy[b].endMs < sp.endMs) next.push({ startMs: busy[b].endMs, endMs: sp.endMs });
    }
    pieces = next;
  }

  pieces.sort(function (a, c) { return a.startMs - c.startMs; });

  var merged = [];
  for (var m = 0; m < pieces.length; m++) {
    var last = merged[merged.length - 1];
    if (last && pieces[m].startMs <= last.endMs) {
      if (pieces[m].endMs > last.endMs) last.endMs = pieces[m].endMs;
    } else {
      merged.push({ startMs: pieces[m].startMs, endMs: pieces[m].endMs });
    }
  }

  var out = [];
  for (var o = 0; o < merged.length; o++) {
    var durationMin = Math.round((merged[o].endMs - merged[o].startMs) / 60000);
    if (durationMin >= minUsableMin) {
      out.push({ startMs: merged[o].startMs, endMs: merged[o].endMs, durationMin: durationMin });
    }
  }
  return out;
}


/* Weighted fair-share split of one day's chunk budget.
 *
 * Pure: it is handed claimants and a number of chunks and returns how many
 * each task may place today. It reads no calendar and calls nothing, which is
 * the point -- the allocation is decided before any clock time is looked at,
 * so placement order cannot influence who gets what.
 *
 * `claimants` arrives in rank order, each { task, weight, maxToday }. The name
 * is a noun on purpose: the task was already ranked by the caller, and this
 * only asks how the day divides among whoever is still asking.
 *
 * The budget is handed out one chunk at a time, each going to whoever is
 * furthest behind RELATIVE TO THEIR OWN WEIGHT -- the lowest `served/weight`,
 * where `served` is everything that task has been granted so far, THIS DAY AND
 * ALL PREVIOUS ONES. `priorGranted` carries the previous days in.
 *
 * That cumulative term is the whole design, and it was missing in the first
 * draft. Measuring only today's grants makes the day budget decide on its own,
 * and the ordinary day budget is TWO chunks: with three claimants, the top two
 * by rank took one each and the third was never reached -- not on that day, and
 * not on any later one, because nothing about the next day differed. Measured
 * on a Matris/Fysik/Statistik scenario: Statistik received ZERO blocks across
 * six days while the other two alternated. Carrying the running total forward
 * is what makes a task that has been passed over outrank one that has not, so
 * the split is proportional over the WINDOW and no claimant can be starved by
 * the order it happens to sort in.
 *
 * Comparing raw weights instead of a ratio looks equivalent and is not: with
 * two tasks of equal weight a strict `>` on weight never fires, so rank order
 * silently decides and an even split comes out 3-to-1. As a ratio that same
 * pair ties at every step and alternates evenly.
 *
 * The epsilon keeps a zero-weight claimant in the running instead of pinning
 * it at Infinity. When every weight is zero -- no burn recorded yet -- the
 * ratio degenerates to `served`, which is exactly round-robin, the right answer
 * when nothing distinguishes the tasks.
 *
 * `priorGranted` counts what was GRANTED, not what was successfully placed. A
 * task whose chunks could not find a slot is not charged for them, so it keeps
 * its priority and is served first once room appears -- which is correct, since
 * its work is still outstanding.
 *
 * Ties break on claimant order, which is rank order, so identical inputs
 * allocate identically on every run. */
function _fairShareQuotas(claimants, budget, priorGranted) {
  var quotas = {};
  if (!claimants || !claimants.length || budget <= 0) return quotas;

  var prior = priorGranted || {};
  var remaining = budget;

  while (remaining > 0) {
    var best = null;
    var bestRatio = Infinity;
    for (var j = 0; j < claimants.length; j++) {
      var cand = claimants[j];
      var takenToday = quotas[cand.task.id] || 0;
      if (takenToday >= cand.maxToday) continue;
      // in LOAD, the ceiling's unit: a 90-minute chunk takes 1.8 of the day, and a grant it cannot fit is no grant
      if ((cand.load || 1) > remaining + 1e-9) continue;
      var served = (prior[cand.task.id] || 0) + takenToday;
      var ratio = served / Math.max(cand.weight || 0, 0.0001);
      if (!best || ratio < bestRatio) { best = cand; bestRatio = ratio; }
    }
    if (!best) break; // every claimant is at its ceiling; budget goes unused
    quotas[best.task.id] = (quotas[best.task.id] || 0) + 1;
    remaining -= (best.load || 1);
  }

  return quotas;
}


/* THE ORDER OF WORK (W2, the student's decision 2026-09-27: "rebalance is not prioritizing the next exam").
     0  an exam or a real deadline within URGENT_WINDOW_DAYS (the next exam, an assignment due this week)
     1  overdue work and work with no deadline ("as soon as possible")
     2  everything else, by deadline
   Burn rate alone ranked undated work first (its window is "now + the days it needs", so its burn is always the
   day's maximum) and an exam 8 days out came after it. A class is a claim on the day, not a monopoly: class 0 is
   served only up to its own pace, then class 1, then everyone shares what is left (_tieredQuotas). */
/* MISSED WORK FIRST, UNDATED COURSE WORK LAST (2026-09-28, the student: "how is Matris 2 getting work before the one I
   missed?"). Overdue work was class 1, below everything due within the urgent window, so a missed assignment waited
   behind the next one; and a passport item with no date yet (Matris 3, "not able to do it at the start of the course")
   was class 1 too, rushed "as soon as it fits" over a window of a few days. Now overdue work is class 0 (paced to be
   caught up in OVERDUE_TARGET_DAYS, _tieredQuotas) and an undated passport item is class 2, paced over the whole
   default window: little by little, from what is left. A quick task added with no date ("study this now") keeps
   class 1 and its as-soon-as-it-fits pace. */
var OVERDUE_TARGET_DAYS = 5;

/* Whether a task has a date to be ready by: its own, or (undated course work) its course's exam. */
function _hasDeadline(task) {
  return !!task && (task.dueAtAssumed !== true || task.dueByCourseExam === true);
}

function _undatedCourseWork(task) {
  return !!task && task.dueAtAssumed === true && (task.source === 'passport' || task.resitUndated === true);
}

function _priorityClass(task, nowMs, policies) {
  if (!task) return 2;
  if (task.overdue === true) return 0;
  if (_undatedCourseWork(task)) return 2;
  if (task.dueAtAssumed === true) return 1;
  var windowDays = _policyNum(policies, 'URGENT_WINDOW_DAYS', SE_DEFAULTS.URGENT_WINDOW_DAYS);
  // in whole days from the start of today: a deadline is not more urgent at 23:00 than it was at 07:30 (measured: the
  // plan swapped between two exams every evening and back every morning when the window was counted to the minute)
  if (typeof task.dueAtMs === 'number' && task.dueAtMs < _dayStartMs(nowMs) + (windowDays + 1) * 86400000) return 0;
  return 2;
}

/* A "Do today" request holds on the day it was made and, if that day had no free time left, the next one. */
function _doTodayOn(task, dayMs) {
  if (!task || !(task.doTodayMs > 0)) return false;
  var d0 = _dayStartMs(task.doTodayMs);
  return dayMs >= d0 && dayMs < d0 + 2 * 86400000;
}

/* "LEAN IN" (2026-09-30, the student: "a way to tell the program that I feel like working on this thing for these
   days"): work the student chose to focus on until focusUntilMs. For those days it has the first claim on the day's
   chunks (after "Do today"), may take up to the day's ceiling, and an exam's run-up starts at once instead of waiting
   for its runway. Everything else shares what is left; nothing is deleted or rescheduled by hand. */
function _leanOn(task, dayMs) {
  if (!task) return false;
  if (task.focusOpen === true) return true;   // until the student stops it (or the work is done)
  return typeof task.focusUntilMs === 'number' && task.focusUntilMs > 0 && dayMs < task.focusUntilMs;
}

/* ONE AFTER THE OTHER (2026-09-30, the student: "it keeps showing Matris assignment 2 when I am not done with
   assignment 1"). The order is the PASSPORT'S: the hand-ins of a course are listed in order, and each task carries the
   still-open earlier ones it follows (task.passport.after, written by _psSyncLinkedTasks; no name is parsed here). While
   an earlier one is open and due no more than SEQUENCE_WINDOW_DAYS after this one, this one bids with
   SEQUENCE_BEHIND_WEIGHT of its weight (1 turns the rule off). It only matters when time is short: weights split only
   what does not fit. The student's own "lean in" on the later one lifts it. */
function _markSequence(tasks, policies) {
  var share = _policyReal(policies, 'SEQUENCE_BEHIND_WEIGHT', SE_DEFAULTS.SEQUENCE_BEHIND_WEIGHT);
  var windowMs = _policyReal(policies, 'SEQUENCE_WINDOW_DAYS', SE_DEFAULTS.SEQUENCE_WINDOW_DAYS) * 86400000;
  var byId = {};
  (tasks || []).forEach(function (t) { if (t && t.id) byId[t.id] = t; });
  (tasks || []).forEach(function (t) {
    if (!t) return;
    t.seqWeight = 1;
    if (!(share < 1) || t.completed || !t.passport || !t.passport.after || !t.passport.after.length) return;
    for (var i = 0; i < t.passport.after.length; i++) {
      var e = byId[t.passport.after[i]];
      if (e && !e.completed && (e.dueAtMs || 0) <= (t.dueAtMs || 0) + windowMs) { t.seqWeight = Math.max(0.01, share); return; }
    }
  });
}

/* ONE OR TWO THINGS A DAY (Q83, the DAY_RUNS setting): the day goes to as few pieces of work as it can. Earliest
   deadline first (work with no date last), and each takes all it can today before the next is served; a tie on the date
   goes to whoever is furthest behind its weight (so Assignment 1 before Assignment 2, _markSequence). Earliest-deadline
   order is the one that meets every date whenever any order can, so this concentrates the days without costing a
   deadline; across days the next piece of work starts when the first has what it needs. Same inputs, same plan. */
/* A task's rank (Q118, passport_model.js needOf, carried by the passport sync): required 0, expected 1, optional 2; work
   outside the passport counts as required. On the same date, required work is placed first. */
function _needRank(task) { var n = task && task.passport && task.passport.need; return n === 'expected' ? 1 : n === 'optional' ? 2 : 0; }
function _runsQuotas(claimants, budget, priorGranted) {
  var quotas = {};
  if (!claimants || !claimants.length || budget <= 0) return quotas;
  var prior = priorGranted || {};
  var due = function (c) { return typeof c.task.dueAtMs === 'number' && c.task.dueAtAssumed !== true ? c.task.dueAtMs : Infinity; };
  var order = claimants.map(function (c, i) { return { c: c, i: i, r: (prior[c.task.id] || 0) / Math.max(c.weight || 0, 0.0001) }; })
    // red first (Q91): work that waits for the red work today is served after everything else, by date among itself
    .sort(function (a, b) { return ((a.c.held ? 1 : 0) - (b.c.held ? 1 : 0)) || (due(a.c) - due(b.c)) || (_needRank(a.c.task) - _needRank(b.c.task)) || (a.r - b.r) || (a.i - b.i); });
  var left = budget;
  for (var k = 0; k < order.length && left > 1e-9; k++) {
    var c = order[k].c, ld = c.load || 1;
    var give = Math.min(c.maxToday, Math.floor((left + 1e-9) / ld));
    if (give > 0) { quotas[c.task.id] = give; left -= give * ld; }
  }
  return quotas;
}

/* The day's chunks by class (W2): class 0 up to what keeps it on pace (its burn rate, rounded up), then class 1 up to
   its day's room, then every claimant shares the rest by weight exactly as before. Within a round the split is
   _fairShareQuotas' (whoever is furthest behind its weight goes next), so the same inputs give the same plan. */
function _tieredQuotas(claimants, budget, priorGranted, incumbents, dayMs, runs) {
  var total = {};
  var split = runs ? _runsQuotas : _fairShareQuotas;
  var left = budget;
  var loadOf = {};
  claimants.forEach(function (c) { loadOf[c.task.id] = c.load || 1; });
  var served = function () {
    var s = {};
    for (var k in (priorGranted || {})) s[k] = priorGranted[k];
    for (var t in total) s[t] = (s[t] || 0) + total[t];
    return s;
  };
  var round = function (filter, capOf, heldIncumbents) {
    if (left <= 0) return;
    /* INCUMBENTS FIRST (stability): the blocks this task already held on this day, before the re-plan released them,
       are honoured inside the task's own round -- still owed, within its cap, and only after every better class was
       served -- and only what is left is divided again. Measured without it: each morning the window gained a day,
       yesterday's done blocks stopped counting as served, and ~8 of the next days' blocks swapped days for nothing. */
    claimants.forEach(function (c) {
      // work that waits for the red work today keeps no claim on the day from its old blocks (Q91), except what cannot wait
      if (!filter(c) || !incumbents || !incumbents[c.task.id] || (c.held && !heldIncumbents)) return;
      var room = Math.min(capOf(c), c.maxToday) - (total[c.task.id] || 0);
      var ld = c.load || 1;
      var give = Math.min(incumbents[c.task.id], room, Math.floor((left + 1e-9) / ld));
      if (give > 0) { total[c.task.id] = (total[c.task.id] || 0) + give; left -= give * ld; }
    });
    var cs = [];
    claimants.forEach(function (c) {
      if (!filter(c)) return;
      var cap = Math.min(capOf(c), c.maxToday) - (total[c.task.id] || 0);
      if (cap > 0) cs.push({ task: c.task, weight: c.weight, maxToday: cap, load: c.load, held: c.held === true });
    });
    // served-so-far counts this day's earlier rounds, so the split stays fair across rounds
    var prior = served();
    var q = split(cs.map(function (c) { return { task: c.task, weight: c.weight, maxToday: c.maxToday, load: c.load, held: c.held }; }), left, prior);
    for (var qk in q) { total[qk] = (total[qk] || 0) + q[qk]; left -= q[qk] * (loadOf[qk] || 1); }
  };
  /* "Do today": a task the student asked for today has the first claim on today, one block, before any class. */
  claimants.forEach(function (c) {
    if (!_doTodayOn(c.task, dayMs) || left <= 0) return;
    var ld = c.load || 1;
    if ((total[c.task.id] || 0) < 1 && c.maxToday >= 1 && ld <= left + 1e-9) { total[c.task.id] = (total[c.task.id] || 0) + 1; left -= ld; }
  });
  /* "Lean in": the work the student chose to focus on has the next claim, up to all it can take today. */
  round(function (c) { return _leanOn(c.task, dayMs); }, function (c) { return c.maxToday; });
  /* Red work first (Q91, one or two things a day): of the on-track work that waits for the red work, what cannot wait
     past today comes next, and only that much; the rest of it is served after everything else (_runsQuotas). */
  round(function (c) { return runs && c.mustLeft > 0; }, function (c) { return c.mustLeft; }, true);
  var paceCap = function (c) {
    var b = Number(typeof c.task.shareBurn === 'number' ? c.task.shareBurn : c.task.burnRate);
    // missed work is caught up within OVERDUE_TARGET_DAYS, though its window stays open longer (W2)
    if (c.task.overdue === true) b = Math.max(isFinite(b) ? b : 0, (Number(c.task.remainingChunks) || 0) / OVERDUE_TARGET_DAYS);
    // one or two things a day: the urgent DATED work is not held to its pace, it takes the day in deadline order (Q83);
    // overdue work still catches up at its own pace over OVERDUE_TARGET_DAYS (Q90: unpaced, it took whole days)
    if (runs && c.task.overdue !== true) return c.maxToday;
    // its "as soon as it fits" window makes its burn the whole day; the per-task cap used to hide that
    if (runs && c.task.overdue === true) return Math.max(1, Math.ceil((Number(c.task.remainingChunks) || 0) / OVERDUE_TARGET_DAYS));
    return isFinite(b) && b > 0 ? Math.ceil(b - 1e-9) : c.maxToday;
  };
  /* MISSED WORK TAKES THE NEXT ASSIGNMENT'S SHARE, NOT THE EXAMS' (2026-09-28). The urgent round is the dated work
     in the window, exams and hand-ins shared by weight as always. Then missed work takes, up to its catch-up pace,
     what that round gave the dated hand-ins (the one due latest gives first); what it does not use goes back in the
     rounds below. Measured on the student's week lived forward: missed work in the round itself cut the Oct 7
     re-exam from 9 h to 4.5 h; a round of its own for exams left Matris 2 (due Oct 7) without a block. Here the exams
     keep exactly their share, missed work comes before the next assignment ("how is Matris 2 getting work before the
     one I missed?"), and a hand-in that would then miss its date is given room by the deadline pass (yield). */
  var isExamClaim = function (c) { return c.runsUp === true || c.task.kind === 'exam'; };
  round(function (c) { return c.task.priorityClass === 0 && c.task.overdue !== true && !c.held; }, paceCap);
  var givers = claimants.filter(function (c) { return c.task.priorityClass === 0 && c.task.overdue !== true && !c.held && !isExamClaim(c) && (total[c.task.id] || 0) > 0; })
    .sort(function (a, b) { return (b.task.dueAtMs || 0) - (a.task.dueAtMs || 0); });
  var takers = claimants.filter(function (c) { return c.task.priorityClass === 0 && c.task.overdue === true; });
  takers.forEach(function (tc) {
    var ld = tc.load || 1;
    var want = Math.min(paceCap(tc), tc.maxToday) - (total[tc.task.id] || 0);
    while (want > 0) {
      if (left + 1e-9 < ld) {
        var g = givers.filter(function (x) { return (total[x.task.id] || 0) > 0; })[0];
        if (!g) break;
        total[g.task.id] -= 1; left += (g.load || 1);
        continue;
      }
      total[tc.task.id] = (total[tc.task.id] || 0) + 1; left -= ld; want--;
    }
  });
  /* Work with no date ("as soon as it fits", class 1) is held to the day's usual share in one-or-two-things mode (Q90):
     with every per-task cap lifted it took whole days ahead of everything dated (production 2026-10-06: a reopened
     duplicate exam, 76 h with no date, took Wed-Sat from Assignment 3, due Oct 19). Whatever it does not get here it
     can still get in the shared round, in deadline order, after the dated work. */
  var RUNS_UNDATED_FIRST_CLAIM = 2;   // chunks: a sitting's worth, then the dated work in deadline order
  round(function (c) { return c.task.priorityClass === 1; }, function (c) { return runs ? Math.min(c.maxToday, RUNS_UNDATED_FIRST_CLAIM) : c.maxToday; });
  round(function () { return true; }, function (c) { return c.maxToday; });
  return total;
}

/* A day's chunk ceiling from the aggregate burn of the tasks that still need work (the one rule; X4 moved it here so
   the placer and the yield pass cannot disagree).
   Elastic scaling when the day's demand is above the baseline: one task burning faster than the baseline,
   OR several whose burn rates add up past it (F-57, the crunch with several tasks). Each of three tasks
   due within two days burned under the baseline, so the day stayed at the baseline while together they
   needed more than twice it, and most of the crunch was left unplaced with free time on the calendar.
   Several tasks raise the ceiling only as far as their summed pace needs (rounded up), never to the
   crunch maximum by default, so an ordinary week does not become a license to front-load; one task over
   the baseline keeps its old meaning (the crunch maximum). Capped at MAX_CHUNKS_PER_DAY either way. */
function _dailyCeilingFor(activeTasks, dayMs, policies) {
  var ceiling = policies.BASELINE_CHUNKS_PER_DAY;
  var aggregateBurn = 0;
  for (var i = 0; i < activeTasks.length; i++) {
    var burn = activeTasks[i].burnRate;
    if (burn > policies.BASELINE_CHUNKS_PER_DAY) { aggregateBurn = Infinity; break; }
    if (typeof burn === 'number' && isFinite(burn) && activeTasks[i].dueAtMs > dayMs) aggregateBurn += burn;
  }
  if (aggregateBurn === Infinity) ceiling = policies.MAX_CHUNKS_PER_DAY;
  else if (aggregateBurn > policies.BASELINE_CHUNKS_PER_DAY) ceiling = Math.min(policies.MAX_CHUNKS_PER_DAY, Math.ceil(aggregateBurn - 1e-9));
  return ceiling;
}

/* The weight a task bids with for a day's chunks: its burn rate, plus its own priority labels. One definition, read by
   the placer's fair share and the yield pass (X4). */
function _claimWeight(task) {
  var w = (typeof task.shareBurn === 'number' ? task.shareBurn : (task.burnRate || 0)) + (task.urgent ? 2 : ((task.priority === 'high' || task.priority === 'urgent') ? 1 : 0));
  return typeof task.seqWeight === 'number' ? w * task.seqWeight : w;
}

/**
 * URGENT WORK GETS ITS FAIR SHARE: which existing blocks YIELD to it (X4, D-20).
 *
 * The placer counts existing blocks against a day's ceiling first and never moves them. That is right for a block
 * the student relies on, and wrong for a block placed weeks ahead of its deadline that now stands between more
 * urgent work and the only free time before that work is due. Production: an old engine had put the AI assignments
 * (due in 23 and 26 days) at 3-4 blocks a day for three days, and three items the student wanted to do now got none.
 *
 * Each day in the write window is divided the way the placer divides it -- the same ceiling (_dailyCeilingFor), tier
 * caps (_taskDailyCapForTier, the exam runway gate), weights (_claimWeight) and fair split (_fairShareQuotas) -- with
 * the MOVABLE blocks already on it counted as grants. A task that holds more movable blocks than its share while
 * another task's share is not met gives up the difference: latest deadline first, latest in the day first.
 *
 * MOVABLE: not locked (a block the student dragged never yields), starting after now plus the lead time (not
 * started), a study block of a task in this run (catch-up, pre-reads and reviews are never in this set), and not
 * done. The result is idempotent: once a day is fair there is no excess, so the next run yields nothing.
 *
 * @return {Array<{blockId, taskId, reason, lastKnownUpdated}>} deletions, reason 'yield_to_urgent'
 */
var YIELDABLE_BLOCK_STATUS = { created: true, active: true, scheduled: true, renumbered: true };

/* Blocks of the wrong length after a task's chunk length was changed (FX6). The same "untouched by the student"
   test as a yield; a block within a minute of the task's length is left alone. */
function _resizeStaleBlocks(rankedTasks, activeBlocks, policies, nowMs) {
  var byId = {};
  rankedTasks.forEach(function (t) { if (t && t.id && t.chunkMinSetAt && t.remainingChunks > 0) byId[t.id] = t; });
  var leadMin = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('BLOCK_LEAD_TIME_MIN', 10) : 10;
  var floorMs = nowMs + leadMin * 60000;
  var out = [];
  (activeBlocks || []).forEach(function (b) {
    var task = b && b.taskId ? byId[b.taskId] : null;
    if (!task || b.locked || !(b.startMs > floorMs)) return;
    if (!(b.status === undefined || b.status === null || YIELDABLE_BLOCK_STATUS[b.status] === true)) return;
    if (typeof isStudyBlockTitle === 'function' && !isStudyBlockTitle(b.title || '')) return;
    var lenMin = Math.round((b.endMs - b.startMs) / 60000);
    if (Math.abs(lenMin - _chunkMinFor(policies, task)) < 1) return;
    // a block placed AFTER the length was changed is already in the new length, or squeezed to fit a gap on purpose
    if (typeof b.createdAt === 'number' && b.createdAt >= task.chunkMinSetAt) return;
    out.push({ blockId: b.id, taskId: b.taskId, reason: 'chunk_length_changed', lastKnownUpdated: b.lastKnownUpdated });
  });
  return out;
}
function _yieldForUrgent(rankedTasks, capacityVector, activeBlocks, policies, nowMs, horizonMs) {
  var byId = {};
  var active = rankedTasks.filter(function (t) { return t.remainingChunks > 0 && t.pacingStatus !== 'completed'; });
  active.forEach(function (t) { byId[t.id] = t; });
  if (active.length < 2) return [];
  var leadMin = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('BLOCK_LEAD_TIME_MIN', 10) : 10;
  var floorMs = nowMs + leadMin * 60000;
  var isMovable = function (b) {
    return !b.locked && b.startMs > floorMs && b.taskId && byId[b.taskId] && String(b.taskId).indexOf('catchup:') !== 0
      // only the planner's own untouched states: 'moved', 'pushed', 'locked', 'completed', 'missed' mean the student
      // (or the app for them, e.g. Do it now) acted on the block, and such a block never yields
      && (b.status === undefined || b.status === null || YIELDABLE_BLOCK_STATUS[b.status] === true)
      // the one study-block predicate (rules.js; P3-2b), never a bare title regex
      && (typeof isStudyBlockTitle !== 'function' || isStudyBlockTitle(b.title || ''));
  };
  var days = capacityVector.filter(function (d) { return d.dayMs >= _dayStartMs(nowMs) && d.dayMs < horizonMs; });
  var out = [];
  var yielded = {};
  // what each day holds now (every block, movable or not) and what this pass has already promised to new work
  var onDay = {}, reserved = {};
  /* In LOAD, the unit of the day's ceiling (FX6): a block of a task with longer chunks uses more of it. With every
     task at its course's chunk length every load is 1 and this is the old count. `reserved` stays in chunks per
     task (the per-task caps are counts); freeOn converts it. */
  var loadOf = function (taskId) { return byId[taskId] ? _chunkLoadFor(policies, byId[taskId]) : 1; };
  activeBlocks.forEach(function (b) { var k = _dayStartMs(b.startMs); onDay[k] = (onDay[k] || 0) + loadOf(b.taskId); });

  /* EARLIEST DEADLINE FIRST, BY NEED (converges in one run: the previous per-day fair split was recomputed on a
     calendar the last run had changed and found a little more "excess" every run). A task's need is its remaining
     chunks minus the blocks it already has ahead; it is met from free room under each day's ceiling first, and only
     on a FULL day from movable blocks of work due LATER than it. Once the need is placed, the next run finds none. */
  /* ONLY TO KEEP A DEADLINE. A block yields only if more urgent work would otherwise MISS its deadline: the task's
     remaining need is first met from free room on every planned day before its due date (not just the write window,
     and within its own tier cap and each day's ceiling and chunk capacity); only the shortfall beyond that is taken
     from later work, in the window, earliest day first. In an ordinary week (two tasks that both fit) nothing
     yields, so the placer's fair pacing is untouched; an earlier version that yielded whenever an earlier-due task
     wanted more quietly turned every week into strict deadline order (measured on a 20-task world). */
  var allDays = capacityVector.filter(function (d) { return d.dayMs >= _dayStartMs(nowMs); });
  var windowDay = {};
  days.forEach(function (d) { windowDay[d.dayMs] = true; });
  var roomFor = function (task, day) {
    var dayMs = day.dayMs;
    var daysUntilDue = (task.dueAtMs - dayMs) / 86400000;
    if (daysUntilDue <= 0) return -1;   // past its due date: stop
    if (taskGetsDeadlineRunup(task) && typeof resolveExamRunwayDays === 'function'
        && daysUntilDue > resolveExamRunwayDays(policies, task.estHours).days) return 0;
    var heldToday = activeBlocks.filter(function (b) { return b.taskId === task.id && _dayStartMs(b.startMs) === dayMs; }).length;
    return Math.max(0, _taskDailyCapForTier(task, daysUntilDue, nowMs, active.length, policies) - heldToday - (reserved[dayMs + '|' + task.id] || 0));
  };
  var freeOn = function (day) {
    var promised = 0;
    for (var rk in reserved) if (rk.indexOf(day.dayMs + '|') === 0) promised += reserved[rk] * loadOf(rk.slice(rk.indexOf('|') + 1));
    var ceiling = Math.min(_dailyCeilingFor(active, day.dayMs, policies), (onDay[day.dayMs] || 0) + _dayChunkCapacity(day, policies));
    return Math.max(0, ceiling - (onDay[day.dayMs] || 0) - promised);
  };
  var needy = active.slice().sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });
  for (var ni = 0; ni < needy.length; ni++) {
    var task = needy[ni];
    var need = task.remainingChunks - _futureScheduledFor(task, activeBlocks, nowMs);
    if (need <= 0) continue;
    var taskLoad = loadOf(task.id);
    // 1. free room before the due date, earliest day first (reserved, so later tasks see it taken)
    for (var fi = 0; fi < allDays.length && need > 0; fi++) {
      var room = roomFor(task, allDays[fi]);
      if (room < 0) break;
      var use = Math.min(room, Math.floor(freeOn(allDays[fi]) / taskLoad + 1e-9), need);
      if (use > 0) { reserved[allDays[fi].dayMs + '|' + task.id] = (reserved[allDays[fi].dayMs + '|' + task.id] || 0) + use; need -= use; }
    }
    // 2. what still cannot fit before the deadline: movable blocks of later work in the window give way
    for (var di = 0; di < days.length && need > 0; di++) {
      var capRoom = roomFor(task, days[di]);
      if (capRoom < 0) break;
      if (capRoom === 0) continue;
      var dayMs = days[di].dayMs;
      // only work due at least YIELD_MIN_GAP_DAYS later gives way: between tasks due a day or two apart there is no
      // real urgency difference, and yielding there only reshuffled an overloaded week run after run
      var minGapMs = _policyNum(policies, 'YIELD_MIN_GAP_DAYS', SE_DEFAULTS.YIELD_MIN_GAP_DAYS) * 86400000;
      var givers = activeBlocks.filter(function (b) {
        return !yielded[b.id] && _dayStartMs(b.startMs) === dayMs && isMovable(b) && b.taskId !== task.id
          && byId[b.taskId].dueAtMs >= task.dueAtMs + minGapMs;
      }).sort(function (x, y) { return (byId[y.taskId].dueAtMs - byId[x.taskId].dueAtMs) || (y.startMs - x.startMs); });
      /* How many of this task's chunks the day can take: what is still free under the ceiling plus what the givers
         free, in load. A 75-minute chunk needs 1.5 usual chunks of room, so one 50-minute block giving way is not
         enough on its own (measured: urgent heavy work got nothing, every yield was cancelled as unused). */
      var want = Math.min(need, capRoom);
      var leftover = freeOn(days[di]), freed = 0;
      var canTake = function () { return Math.min(want, Math.floor((leftover + freed) / taskLoad + 1e-9)); };
      for (var g = 0; g < givers.length && canTake() < want; g++) {
        // SLACK: the giver must still fit before ITS deadline, on a day after this one, with room nobody else has
        // been promised. The replacement room is reserved now, so it cannot be promised twice. In an overloaded
        // week nobody has slack, nothing yields, and the deficit report says so instead: yielding there only moved
        // the miss from one task to another, run after run (measured: ping-pong on a 20-task world).
        var giver = byId[givers[g].taskId];
        var replaced = false;
        for (var ri = 0; ri < allDays.length && !replaced; ri++) {
          if (allDays[ri].dayMs <= dayMs) continue;
          var gRoom = roomFor(giver, allDays[ri]);
          if (gRoom < 0) break;
          if (gRoom > 0 && freeOn(allDays[ri]) >= loadOf(giver.id) - 1e-9) {
            reserved[allDays[ri].dayMs + '|' + giver.id] = (reserved[allDays[ri].dayMs + '|' + giver.id] || 0) + 1;
            replaced = true;
          }
        }
        if (!replaced) continue;
        yielded[givers[g].id] = true;
        out.push({ blockId: givers[g].id, taskId: givers[g].taskId, reason: 'yield_to_urgent', lastKnownUpdated: givers[g].lastKnownUpdated });
        freed += loadOf(givers[g].taskId);
      }
      var take = canTake();
      if (take) reserved[dayMs + '|' + task.id] = (reserved[dayMs + '|' + task.id] || 0) + take;
      need -= take;
    }
  }
  return out;
}

function _materializeNewBlocks(rankedTasks, capacityVector, activeBlocks, calendarEvents, policies, nowMs, horizonMs, noNewOnDay, incumbentsByDay, todayCapLoad, trace, redFirst) {
  // `trace` (read-only diagnostics, today only): what the placer saw and decided -- "why is today light?"
  var tr = function (msg) { if (trace && trace.length < 80) trace.push(msg); };
  var newBlocks = [];
  _markSequence(rankedTasks, policies);

  // Build a per-day allocation tracker
  var dayAllocations = {}; // dayMs → { globalChunks: N, perTask: { taskId: N } }

  // Pre-populate from existing active blocks (a long-chunk task's block weighs more: FX6)
  var _taskById = {};
  for (var tbi = 0; tbi < rankedTasks.length; tbi++) if (rankedTasks[tbi] && rankedTasks[tbi].id) _taskById[rankedTasks[tbi].id] = rankedTasks[tbi];
  for (var eb = 0; eb < activeBlocks.length; eb++) {
    var block = activeBlocks[eb];
    var blockDayMs = _dayStartMs(block.startMs);
    if (!dayAllocations[blockDayMs]) {
      dayAllocations[blockDayMs] = { globalChunks: 0, perTask: {} };
    }
    // a merged sitting carries several chunks (Q5): it weighs as many
    var ebSpan = _blockSpanFor(block, _taskById[block.taskId], policies);
    dayAllocations[blockDayMs].globalChunks += _chunkLoadFor(policies, _taskById[block.taskId]) * ebSpan;
    var tid = block.taskId || '__unknown__';
    dayAllocations[blockDayMs].perTask[tid] = (dayAllocations[blockDayMs].perTask[tid] || 0) + ebSpan;
  }

  // Filter to tasks that actually need blocks
  var activeTasks = rankedTasks.filter(function(t) {
    return t.remainingChunks > 0 && t.pacingStatus !== 'completed';
  });

  if (activeTasks.length === 0) return { newBlocks: newBlocks };

  // Build available slots within materialization window from capacity vector
  var materializationDays = capacityVector.filter(function(day) {
    return day.dayMs >= _dayStartMs(nowMs) && day.dayMs < horizonMs;
  });

  /* The floor every slot must clear: `now` plus the lead time, resolved once
     for the run rather than once per day or per slot. It is a bound on a
     MOMENT, not on a day, which is why it is computed here and scoped where
     it is applied -- `_clampIntervalWindow` ignores it on any interval that
     does not fall on the day it lands in. Until this row had a reader here,
     the debt loop held its own and the engine held none, so moving debt into
     the engine silently retired the setting: the screen still offered it, the
     registry still stored it, and no block the engine placed obeyed it. */
  var leadMin = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('BLOCK_LEAD_TIME_MIN', 10) : 10;
  var leadFloorMs = nowMs + leadMin * 60000;

  /* ── Two-phase allocation: fair-share quota, then contiguous placement ────
   *
   * This was a round-robin that placed ONE chunk per task per round and then
   * `break`-ed to the next task. Two things were wrong with it, and they pull
   * in opposite directions:
   *
   *   Ping-pong. Consecutive rounds put A's chunk and B's chunk on the same
   *   day, so a day read A, B, A, B -- a subject switch every 50 minutes. Deep
   *   work is the opposite shape: one subject, back to back, then move on.
   *
   *   Starvation. The obvious fix -- let A place every chunk it has before B is
   *   considered -- hands the whole day to whichever task sorts first, and a
   *   high-burn task sorts first by construction.
   *
   * So the two questions are answered separately. Phase 1 decides HOW MUCH each
   * task gets today and touches no calendar time, so no task can be crowded out
   * by another's placement order. Phase 2 decides WHERE it goes, placing each
   * task's quota contiguously before the next task is considered, so the day
   * carries no intra-day interleaving. Fairness is a property of the quota;
   * flow is a property of the placement.
   */

  // Track remaining needed per task
  var taskRemaining = {};
  /* THE SAME COUNT WHILE PLACING AS WHEN READING BACK (2026-09-28, measured: from 20:00 to 22:00 a second run added a
     block the first had not, F-21/F-25 red every evening). The read-back counts a squeezed block as its share of one
     chunk (_blockSpan) and rounds what is left UP; placement counted it as a whole chunk and let its missing minutes come
     back only once they made a whole one. So a 45-minute evening squeeze left 0.1 of a chunk that the next run rounded
     into another block. Now placement keeps the exact remainder the read-back will see (remFrac) and rounds it the same
     way, so the first run places what every later run would, and the plan is a fixed point from run one. */
  var remFrac = {};
  for (var at = 0; at < activeTasks.length; at++) {
    // Subtract already-scheduled active/future blocks for this task
    // a fraction left (after squeezed blocks) still needs a block: rounded up to whole blocks
    remFrac[activeTasks[at].id] = Math.max(0, activeTasks[at].remainingChunks - _futureScheduledFor(activeTasks[at], activeBlocks, nowMs, policies));
    taskRemaining[activeTasks[at].id] = Math.max(0, Math.ceil(remFrac[activeTasks[at].id] - 1e-9));
  }

  /* What each task has been granted so far across the whole window. Passed
     into Phase 1 every day so the day's budget favours whoever is behind on the
     window rather than whoever sorts first -- see `_fairShareQuotas`. */
  var runGranted = {};
  /* "served" is everything a task has been granted so far (see _fairShareQuotas) -- and a block an earlier run placed
     in this window IS an earlier grant. Counting only this run's grants divided the same calendar differently on the
     next run, so a plan crept forward run by run instead of settling (X4). */
  var windowStartMs = _dayStartMs(nowMs);
  for (var sg = 0; sg < activeBlocks.length; sg++) {
    var sgb = activeBlocks[sg];
    if (sgb.taskId && sgb.startMs >= windowStartMs && sgb.startMs < horizonMs) runGranted[sgb.taskId] = (runGranted[sgb.taskId] || 0) + _blockSpanFor(sgb, _taskById[sgb.taskId], policies);
  }

  /* Days are the OUTER loop now. Each day is planned once, completely, before
     the next day is looked at -- which is what lets Phase 2 fill a day without
     a later day's placement changing its mind. */
  for (var di = 0; di < materializationDays.length; di++) {
    var day = materializationDays[di];
    var dayMs = day.dayMs;

    // Initialize day allocation tracking
    if (!dayAllocations[dayMs]) {
      dayAllocations[dayMs] = { globalChunks: 0, perTask: {} };
    }
    var dayAlloc = dayAllocations[dayMs];

    // ── Global daily capacity check ──
    // Determine today's ceiling based on aggregate burn pressure (one rule, shared with the yield pass: X4)
    var dailyCeiling = _dailyCeilingFor(activeTasks, dayMs, policies);
    // today's pace (the header), for today only: never above the daily limit, never negative
    if (todayCapLoad !== null && todayCapLoad !== undefined && dayMs === _dayStartMs(nowMs)) dailyCeiling = Math.min(dailyCeiling, todayCapLoad);
    var isTraceDay = dayMs === (trace && trace.dayMs ? trace.dayMs : _dayStartMs(nowMs));
    if (isTraceDay) {
      var fmtIv = function (ivs) { return (ivs || []).map(function (iv) { var a = new Date(iv.startMs), b = new Date(iv.endMs);
        return ('0' + a.getHours()).slice(-2) + ':' + ('0' + a.getMinutes()).slice(-2) + '-' + ('0' + b.getHours()).slice(-2) + ':' + ('0' + b.getMinutes()).slice(-2); }).join(' '); };
      tr('today: ceiling ' + dailyCeiling + ' (load), already on the day ' + (Math.round(dayAlloc.globalChunks * 10) / 10)
        + '; free ' + (fmtIv(day.freeIntervals) || 'none') + '; pressure evening ' + (fmtIv(day.eveningIntervals) || 'none'));
    }
    /* A PUSH DAY IS PRESSURE BY CHOICE (Q103): its evening, to "Absolute latest end", is offered like a crunch day's. */
    var pushDay = policies.PACE === 'push';
    var availableToday = Math.max(0, dailyCeiling - dayAlloc.globalChunks);
    if (availableToday <= 1e-9) continue;

    /* ── PHASE 1: how much each task earns today ─────────────────────────────
       Every gate that could refuse a task is asked HERE, so the quota a task is
       handed is one it can actually take. A task refused in Phase 2 after being
       granted a quota would leave that quota unspent while still having been
       counted against the day. */
    var claimants = [];
    for (var qi = 0; qi < activeTasks.length; qi++) {
      var cTask = activeTasks[qi];
      if (taskRemaining[cTask.id] <= 0) continue;
      // a task that just yielded blocks on this day to more urgent work does not claim that day back (X4)
      if (noNewOnDay && noNewOnDay[dayMs + '|' + cTask.id]) continue;
      /* NOT BEFORE IT OPENS (Q97): a step that comes after a session, or opens on a date, claims no day before it */
      if (Number(cTask.notBeforeMs) > 0 && dayMs + 86400000 <= Number(cTask.notBeforeMs)) continue;

      /* Hoisted. The predicate consults the user's event-type table, so the
         answer is asked once per (task, day) rather than once per placement.

         The RUN-UP, not `isExamTask`: every use of this local below is one of
         the three doors that are about the task's date -- the taper, the
         horizon pacing and the quiet buffer. The exam's own consequences (the
         wave, the block title, the block colour) are asked separately and
         still ask `isExamTask`. */
      var cTaskRunsUp = taskGetsDeadlineRunup(cTask);

      // ── Per-task daily cap (with progressive exam ramp-up) ──
      // Resolved through the one tiering helper the fair-share rebalance in
      // _checkDeadlineExtensions now shares, so a day escalated here cannot
      // be walked back down to baseline the moment the next cycle runs.
      var cDaysUntilDue = (cTask.dueAtMs - dayMs) / (24 * 3600000);

      /* AN EXAM DOES NOT CLAIM DAYS BEFORE ITS RUNWAY STARTS. (F-12)
         The registry has EXAM_RUNWAY_DAYS ("the most lead time an exam is given; a larger estimate still only
         starts this many days out"), EXAM_RUNWAY_FLOOR_DAYS and EXAM_RUNWAY_HOURS_PER_DAY, and
         resolveExamRunwayDays does the arithmetic -- but only the Add Item preview and the explainer read them.
         The placer never asked, so an exam 100 days out got 2 blocks a day starting tomorrow, the same as one 12
         days out, and the runway the screen promised was not the plan the calendar got. The gate is a function
         of the DATE and the user's settings only, so it agrees with the F-25 trim rule (which also leaves the
         date-determined tiers alone). Catch-up and hand-ins are not run-up tasks and are not gated. */
      /* ...except inside the urgent window (W2): the next exam is planned now, whatever its estimate says the runway
         is (an 8-day-out exam got nothing while its runway had not "started"). */
      if (cTaskRunsUp && cTask.priorityClass !== 0 && !_leanOn(cTask, dayMs) && typeof resolveExamRunwayDays === 'function') {
        var cRunwayDays = resolveExamRunwayDays(policies, cTask.estHours).days;
        if (cDaysUntilDue > cRunwayDays) continue;
      }
      var cTaskDailyCap = _taskDailyCapForTier(cTask, cDaysUntilDue, nowMs, activeTasks.length, policies);
      if (_leanOn(cTask, dayMs)) cTaskDailyCap = Math.max(cTaskDailyCap, policies.MAX_CHUNKS_PER_DAY);

      // ── Deadline taper check ──
      if (cTaskRunsUp) {
        var cTaperStartMs = cTask.dueAtMs - policies.EXAM_TAPER_HOURS * 3600000;
        if (dayMs >= _dayStartMs(cTaperStartMs)) {
          /* In the taper zone: at most EXAM_TAPER_MAX_CHUNKS light chunks.
             The cap is LOWERED, not merely tested here. Phase 2 breaks on the
             claimant's ceiling, so a check that only filtered the claimant
             would leave the taper as a gate on entry and nothing more -- the
             task would still carry its ordinary dailyCap into placement and
             fill the taper day with full-size work, which is the exact
             hockey-stick the taper exists to prevent. */
          cTaskDailyCap = Math.min(cTaskDailyCap, policies.EXAM_TAPER_MAX_CHUNKS);
          /* ...and at most EXAM_TAPER_MAX_MIN minutes of them, in THIS task's chunk length: whichever limit binds
             first wins. The row promised exactly that while nothing read it (P4-3, F-31). 0 means no taper work. */
          var cTaperMaxMin = Number(policies.EXAM_TAPER_MAX_MIN);
          if (isFinite(cTaperMaxMin) && cTaperMaxMin >= 0) {
            cTaskDailyCap = Math.min(cTaskDailyCap, Math.floor(cTaperMaxMin / _chunkMinFor(policies, cTask)));
          }
        }
      }
      /* Catch-up deliberately takes none of the unlocks above. Its cap is
         `maxDailyChunks`, which the debt adapter sets from the "Catch-up
         blocks per day" setting -- a setting the user moves precisely to make
         a heavy day lighter. Both unlocks would fire for catch-up almost
         always: it is due at the next lecture, so `dueInMs <= 24h` is the
         normal case rather than the emergency, and it is frequently the only
         claimant on the calendar. Under the homework branch the setting would
         therefore be inoperative exactly when the debt is largest, which is
         the one time it was written to matter. */
      var cRoomLeft = cTaskDailyCap - (dayAlloc.perTask[cTask.id] || 0);
      if (cRoomLeft <= 0) continue;

      claimants.push({
        task: cTask,
        runsUp: cTaskRunsUp,
        dailyCap: cTaskDailyCap,
        /* The most this task could take today: its remaining work, bounded by
           the room under its tier cap. Phase 1 never grants past it. */
        maxToday: Math.min(cRoomLeft, taskRemaining[cTask.id]),
        /* Weight, not order. Burn rate is already the key the caller ranked by,
           so a task under pressure outbids one that is not; the bumps read the
           task's own labels. Ties break on claimant order, which is rank
           order, so the same inputs allocate the same way every run. */
        weight: _claimWeight(cTask)
      });
    }

    /* RED WORK FIRST (Q91): on-track work due before the red work waits, except what of it cannot wait past today
       (_rfMust, on what is still to be placed and the free time of the days after this one, at the protected pace). */
    var rfDay = null;
    if (redFirst && _policyFlag(policies, 'DAY_RUNS', false)) {
      var rfIdx = -1;
      for (var rfi = 0; rfi < redFirst.days.length; rfi++) if (redFirst.days[rfi].dayMs === dayMs) { rfIdx = rfi; break; }
      if (rfIdx >= 0) {
        var rfDayMs = redFirst.days.map(function (x) { return x.dayMs; });
        var rfCap = redFirst.days.map(function (x) { return Math.min(redFirst.capMin, x.openMin, redFirst.safeMin); });
        var rfItems = activeTasks.filter(function (t) { return redFirst.finishBy[t.id] != null && taskRemaining[t.id] > 0 && t.dueAtMs > dayMs
          && !_leanOn(t, dayMs) && !_doTodayOn(t, dayMs); });
        var rfLeft = {};
        rfItems.forEach(function (t) { rfLeft[t.id] = (remFrac[t.id] != null ? remFrac[t.id] : taskRemaining[t.id]) * _chunkMinFor(policies, t); });
        var rfMustMin = _rfMust(rfItems.map(function (t) { return { id: t.id, dueAtMs: t.dueAtMs }; }), rfLeft, rfIdx, rfDayMs, rfCap, redFirst.finishBy);
        rfDay = { held: {}, must: {}, placedAtStart: {} };
        rfItems.forEach(function (t) {
          rfDay.held[t.id] = true;
          rfDay.placedAtStart[t.id] = dayAlloc.perTask[t.id] || 0;
          if (rfMustMin[t.id] > 0) rfDay.must[t.id] = Math.ceil(rfMustMin[t.id] / _chunkMinFor(policies, t) - 1e-9);
        });
        if (isTraceDay) tr('red first today: waits ' + rfItems.map(function (t) { return String(t.title).slice(0, 24) + (rfDay.must[t.id] ? ' (cannot wait: ' + rfDay.must[t.id] + ')' : ''); }).join(', '));
      }
    }

    /* Quotas by class (W2, _tieredQuotas), then placement. A task that cannot place what it was granted (no slot
       before its due time, the quiet buffer) hands the rest back and the day is divided again among the others: the
       unplaced share used to be lost, and the day stayed half empty while other work needed it. At most three passes;
       a pass that places nothing ends it. Only PLACED chunks count as served (runGranted). */
    var stuck = {};
    for (var pass = 0; pass < 3; pass++) {
      // in load, like availableToday: a fraction left can still take a short chunk (the placement checks the fit)
      var passBudget = dailyCeiling - dayAlloc.globalChunks;
      if (passBudget <= 1e-9) break;
      var passClaimants = [];
      for (var pcI = 0; pcI < claimants.length; pcI++) {
        var pcC = claimants[pcI];
        if (stuck[pcC.task.id]) continue;
        var pcRoom = Math.min(pcC.dailyCap - (dayAlloc.perTask[pcC.task.id] || 0), taskRemaining[pcC.task.id]);
        if (pcRoom > 0) passClaimants.push({ task: pcC.task, runsUp: pcC.runsUp, dailyCap: pcC.dailyCap, maxToday: pcRoom, weight: pcC.weight,
          load: _chunkLoadFor(policies, pcC.task),
          // red first (Q91): this work waits for the red work today, except what of it cannot wait (still to place)
          held: !!(rfDay && rfDay.held[pcC.task.id]),
          mustLeft: rfDay && rfDay.must[pcC.task.id] ? Math.max(0, rfDay.must[pcC.task.id] - ((dayAlloc.perTask[pcC.task.id] || 0) - (rfDay.placedAtStart[pcC.task.id] || 0))) : 0 });
      }
      if (!passClaimants.length) break;
      // the task asked for today is placed first, so its block takes the day's best free time
      var runsDay = _policyFlag(policies, 'DAY_RUNS', false);
      var dueKey = function (t) { return typeof t.dueAtMs === 'number' && t.dueAtAssumed !== true ? t.dueAtMs : Infinity; };
      passClaimants.sort(function (a, b) {
        var aa = (_doTodayOn(a.task, dayMs) || _leanOn(a.task, dayMs)) ? 0 : 1, bb = (_doTodayOn(b.task, dayMs) || _leanOn(b.task, dayMs)) ? 0 : 1;
        // one or two things a day (Q88): placed in deadline order too, so the day reads "this, then that" in time
        return (aa - bb) || (runsDay ? (dueKey(a.task) - dueKey(b.task)) || (_needRank(a.task) - _needRank(b.task)) || 0 : 0);
      });
      var todayQuotas = _tieredQuotas(passClaimants, passBudget, runGranted, pass === 0 && incumbentsByDay ? incumbentsByDay[dayMs] : null, dayMs,
        _policyFlag(policies, 'DAY_RUNS', false));
      if (isTraceDay) tr('pass ' + pass + ': budget ' + (Math.round(passBudget * 10) / 10) + '; granted ' + passClaimants.filter(function (c) { return todayQuotas[c.task.id]; })
        .map(function (c) { return String(c.task.title).slice(0, 30) + ' x' + todayQuotas[c.task.id] + ' (' + _chunkMinFor(policies, c.task) + ' min)'; }).join(', '));
      var placedThisPass = 0, newlyStuck = 0;
      claimants = passClaimants;

    /* ── PHASE 2: where it goes -- one subject at a time ─────────────────────
       Claimants are walked in rank order, so the highest-burn task picks its
       slot first and then takes EVERY chunk it was granted today back to back.
       `_findBestSlot` is handed `newBlocks`, so each chunk after the first
       collides with the one just placed and slides past it with the course's
       own break buffer already applied -- which is what makes the run
       contiguous without a second placement algorithm. */
    for (var pi = 0; pi < claimants.length; pi++) {
      var entry = claimants[pi];
      var task = entry.task;
      var quota = todayQuotas[task.id] || 0;
      if (quota <= 0) continue;

      // Per task, not once per run. This was a single `chunkDuration` read
      // outside both loops, which is why every course got the same block length
      // no matter what its own rhythm said.
      var chunkDuration = _chunkMinFor(policies, task);   // its own length, else its course's (FX6)
      // the earliest moment this work may be placed: now plus the lead time, or when it opens (Q97), whichever is later
      var taskFloorMs = Math.max(leadFloorMs, Number(task.notBeforeMs) || 0);
      var chunkLoad = _chunkLoadFor(policies, task);

      while (quota > 0 && taskRemaining[task.id] > 0) {
        if ((dayAlloc.perTask[task.id] || 0) >= entry.dailyCap) break;
        /* A block goes in only if its load fits under the ceiling. For a usual-size chunk (load 1) this is the old
           "fewer than the ceiling"; a long chunk needs room for all of its load. */
        if (dayAlloc.globalChunks + chunkLoad > dailyCeiling + 1e-9) break;

        /* ── ONE SITTING (2026-09-28, the student: "having blocks together is important") ──
           How much of this task goes on this day was decided in Phase 1, fairly across the work; this decides only
           WHERE. The day's share is first offered as one sitting: its chunks back to back with the course's break
           between them, up to "Longest sitting" (MAX_SITTING_MIN), in one free gap. Only when no gap holds it does the
           share go in smaller: a shorter sitting, then single chunks (which may shrink to fit, below). Focus splits a
           sitting into pomodoro rounds. */
        var brkMin = _rhythmFor(policies, task.course).breakMin || 0;
        /* ONE BLOCK, HOWEVER LONG (Q88, 2026-10-06, the student: "If you have multiple adjacent blocks, dump it into one. I
           don't care if it's too much ... Assignment three, assignment three, assignment three ... broken up"): with "One
           or two things a day" a day's work of one piece is one sitting for as long as the free time runs; Focus keeps the
           breaks. Otherwise "Longest sitting" still splits it. */
        var maxSit = _policyFlag(policies, 'DAY_RUNS', false) ? 24 * 60 : _policyNum(policies, 'MAX_SITTING_MIN', SE_DEFAULTS.MAX_SITTING_MIN);
        var capLeft = entry.dailyCap - (dayAlloc.perTask[task.id] || 0);
        var roomLeft = Math.floor((dailyCeiling - dayAlloc.globalChunks) / chunkLoad + 1e-9);
        var sitMax = Math.min(quota, taskRemaining[task.id], capLeft, roomLeft, Math.max(1, Math.floor((maxSit + brkMin) / (chunkDuration + brkMin))));
        var parts = 1, useMin = chunkDuration, slot = null;
        var eveFirst = day.eveningIntervals && day.eveningIntervals.length
          && (task.priorityClass === 0 || task.overdue === true || dailyCeiling > policies.BASELINE_CHUNKS_PER_DAY || pushDay);
        /* ONE STRETCH (Q103): with "One or two things a day", when the evening is offered the day's time and the evening
           that follows it are one free stretch, so a run goes on past "Preferred day ends" instead of breaking at 17:00
           into two blocks a quarter of an hour apart. */
        var runsStretch = (eveFirst && _policyFlag(policies, 'DAY_RUNS', false))
          ? _mergeTouching((day.freeIntervals || []).concat(day.eveningIntervals || [])) : null;

        /* ── GROW TODAY'S SITTING, OR WAIT FOR TOMORROW (2026-09-29, the student: "things should be grouped, they
           should prefer being together if there is space during the day, or even next day") ──
           A task's share of a day is granted in up to three passes, and by a later pass other work usually holds the
           time beside the first sitting: the extra chunk went wherever scored best, and the task sat twice a day
           (DVG 09:15 and 16:15). Now a task that already sits today first grows that sitting, after it or before it,
           up to "Longest sitting"; if it cannot, the chunk does not open a second sitting of the same work: it waits
           for another day, unless the work is due before tomorrow or today's sitting is already as long as allowed. */
        var todaySits = newBlocks.filter(function (nb) { return nb.taskId === task.id && nb.startMs >= dayMs && nb.startMs < dayMs + 86400000; });
        if (todaySits.length) {
          var grown = _growSitting(todaySits, newBlocks, calendarEvents, chunkDuration, brkMin, maxSit, sitMax,
            _avoidDeletedFor(task, _clampIntervalWindow(runsStretch || (day.freeIntervals || []).concat(eveFirst ? day.eveningIntervals : []), taskFloorMs, task.dueAtMs)),
            entry.runsUp && task.dueAtMs ? task.dueAtMs - policies.EXAM_QUIET_BUFFER_MIN * 60000 : null);
          if (grown) {
            dayAlloc.globalChunks += chunkLoad * grown;
            dayAlloc.perTask[task.id] = (dayAlloc.perTask[task.id] || 0) + grown;
            remFrac[task.id] = Math.max(0, (remFrac[task.id] != null ? remFrac[task.id] : taskRemaining[task.id]) - grown);
            taskRemaining[task.id] = Math.max(0, Math.ceil(remFrac[task.id] - 1e-9));
            runGranted[task.id] = (runGranted[task.id] || 0) + grown;
            placedThisPass++;
            quota -= grown;
            continue;
          }
          var sitSoFar = todaySits.reduce(function (n, b) { return n + (b.endMs - b.startMs) / 60000; }, 0);
          var dueToday = task.dueAtMs && task.dueAtMs < dayMs + 86400000;
          // one or two things a day (Q88): a piece of work that cannot grow its sitting takes another free stretch the
          // same day rather than leaving a stray block for tomorrow; the student is on it until it is done
          if (!dueToday && !_policyFlag(policies, 'DAY_RUNS', false) && sitSoFar + brkMin + chunkDuration <= maxSit) break;
        }
        /* The longest sitting that fits. (Q128 also made a long sitting wait for time that "suits its work", hard work
           in the morning and after the reset; taken out 2026-10-18: on the student's days nearly all work is hard and
           due, so half of it still landed in the wrong kind of time, and the labels only said the plan broke its rule.) */
        for (var sz = sitMax; sz >= 2 && !slot; sz--) {
          var sitMin = sz * chunkDuration + (sz - 1) * brkMin;
          slot = _findBestSlot(_avoidDeletedFor(task, _clampIntervalWindow(runsStretch || day.freeIntervals, taskFloorMs, task.dueAtMs)),
            calendarEvents, newBlocks, sitMin, nowMs, policies, dayMs, task);
          if (!slot && eveFirst) slot = _findBestSlot(_avoidDeletedFor(task, _clampIntervalWindow(day.eveningIntervals, taskFloorMs, task.dueAtMs)),
            calendarEvents, newBlocks, sitMin, nowMs, policies, dayMs, task);
          if (slot) { parts = sz; useMin = sitMin; }
        }

        /* ── Find a free interval on this day ── */
        if (!slot) slot = _findBestSlot(
          _avoidDeletedFor(task, _clampIntervalWindow(day.freeIntervals, taskFloorMs, task.dueAtMs)),
          calendarEvents, newBlocks, chunkDuration, nowMs, policies, dayMs, task);
        /* Under pressure the evening is offered once the day's own time is used (W2; "Preferred day ends"): work in
           the urgent window, overdue work, or a day whose ceiling the week's load already raised. */
        if (!slot && day.eveningIntervals && day.eveningIntervals.length
            && (task.priorityClass === 0 || task.overdue === true || dailyCeiling > policies.BASELINE_CHUNKS_PER_DAY || pushDay)) {
          slot = _findBestSlot(_avoidDeletedFor(task, _clampIntervalWindow(day.eveningIntervals, taskFloorMs, task.dueAtMs)),
            calendarEvents, newBlocks, chunkDuration, nowMs, policies, dayMs, task);
        }
        /* A LONG BLOCK MAY SHRINK TO FIT A GAP (2026-09-27, the student's yes). A 90-minute exam block could not use a
           day made of 50-minute gaps, so the day stayed empty for it. It may now be placed shorter, down to "A long
           block may shrink to" (percent of its length) and never below "Shortest chunk", daytime first then the
           pressure evening. The minutes it is short are not lost: they are added back to the work left (shortMin),
           and a tick credits the block's real minutes (reflect_session). BLOCK_SQUEEZE_PCT 100 turns it off. */
        if (!slot) {
          var sqPct = _policyNum(policies, 'BLOCK_SQUEEZE_PCT', SE_DEFAULTS.BLOCK_SQUEEZE_PCT);
          var sqFloor = Math.max(_policyNum(policies, 'CHUNK_MIN_BOUND', SE_DEFAULTS.CHUNK_MIN_BOUND), Math.ceil(chunkDuration * sqPct / 100 / 5) * 5);
          var eveOk = day.eveningIntervals && day.eveningIntervals.length
            && (task.priorityClass === 0 || task.overdue === true || dailyCeiling > policies.BASELINE_CHUNKS_PER_DAY || pushDay);
          for (var sqMin = Math.floor((chunkDuration - 5) / 5) * 5; sqMin >= sqFloor && !slot; sqMin -= 5) {
            if (dayAlloc.globalChunks + chunkLoad * sqMin / chunkDuration > dailyCeiling + 1e-9) continue;
            slot = _findBestSlot(_avoidDeletedFor(task, _clampIntervalWindow(day.freeIntervals, taskFloorMs, task.dueAtMs)),
              calendarEvents, newBlocks, sqMin, nowMs, policies, dayMs, task);
            if (!slot && eveOk) slot = _findBestSlot(_avoidDeletedFor(task, _clampIntervalWindow(day.eveningIntervals, taskFloorMs, task.dueAtMs)),
              calendarEvents, newBlocks, sqMin, nowMs, policies, dayMs, task);
            if (slot) useMin = sqMin;
          }
        }
        if (!slot) { if (isTraceDay) tr('  no slot today for ' + String(task.title).slice(0, 30) + ' (' + chunkDuration + ' min, due ' + new Date(task.dueAtMs).toDateString() + ')'); break; }

        /* ── Deadline bound ──
         * The clamp above already enforced this, so this line should never
         * fire. It is kept because the two are not the same kind of statement:
         * the clamp says which minutes are OFFERED, this says the offer was
         * taken up correctly. `_findBestSlot` slides a start past a collision
         * and returns whatever fits that interval, so a slot that outran its
         * own interval would be a bug in the packer rather than a deadline
         * miss -- and it would otherwise be invisible until someone read the
         * calendar. Cheap enough to state the invariant outright. */
        if (task.dueAtMs && (slot.startMs + useMin * 60000) > task.dueAtMs) break;

        // ── Deadline quiet buffer enforcement ──
        if (entry.runsUp) {
          var quietBlockEndMs = slot.startMs + useMin * 60000;
          var quietStartMs = task.dueAtMs - policies.EXAM_QUIET_BUFFER_MIN * 60000;
          if (quietBlockEndMs > quietStartMs) break;
        }

        // ── Allocate the block ──
        var blockStartMs = slot.startMs;
        var blockEndMs = blockStartMs + useMin * 60000;

        /* The title is settled once the day's plan is known (_restampAcrossRuns: the exam phase follows the block's place in
           the task's plan); this one only stands until then. */
        var titlePrefix = _getBlockTitlePrefix(task, Math.floor(task.completedChunks || 0) + 1);

        newBlocks.push({
          taskId: task.id,
          startMs: blockStartMs,
          endMs: blockEndMs,
          title: titlePrefix,
          color: _getBlockColor(task),
          course: task.course || '',
          kind: task.kind || 'assignment',
          /* The task's own estimate, in minutes, carried onto the block so
             the write phase can say what a block is repaying without
             re-deriving it from a task it no longer holds. For a catch-up
             task this is the outstanding minutes by construction --
             `debtTasksForEngine` builds `estHours` from exactly that --
             and for coursework it is the assignment's estimate. */
          taskEstMinutes: Math.round((task.estHours || 0) * 60),
          parts: parts,
          totalChunks: task.totalChunks,
          // why this slot: the placer's score and its named parts (module6 writes `score`; the explainer reads both)
          score: slot.score,
          scoreComponents: slot.components
        });

        dayAlloc.globalChunks += parts > 1 ? chunkLoad * parts : chunkLoad * useMin / chunkDuration;
        dayAlloc.perTask[task.id] = (dayAlloc.perTask[task.id] || 0) + parts;
        /* what this block holds, counted exactly as the next run will read it (_blockSpan): a sitting its parts, a
           squeezed block its share of one; what is left is rounded up the same way (see remFrac) */
        var heldNow = (parts === 1 && useMin < chunkDuration) ? useMin / chunkDuration : parts;
        remFrac[task.id] = Math.max(0, (remFrac[task.id] != null ? remFrac[task.id] : taskRemaining[task.id]) - heldNow);
        taskRemaining[task.id] = Math.max(0, Math.ceil(remFrac[task.id] - 1e-9));
        runGranted[task.id] = (runGranted[task.id] || 0) + parts;
        placedThisPass++;
        quota -= parts;
      }
      // granted but not placed (no slot before its due time, the quiet buffer): the day's room goes back to the others
      if (quota > 0 && !stuck[task.id]) { stuck[task.id] = true; newlyStuck++; }
    }
      // a pass that placed nothing but found work that cannot be placed today goes on: the room is the others'
      if (!placedThisPass && !newlyStuck) break;
    }
  }

  // Final chronological sort across all new blocks
  newBlocks.sort(function (a, b) { return a.startMs - b.startMs; });

  return { newBlocks: newBlocks };
}

/* Free intervals that touch or overlap, as one (the day's own time and the evening after it: Q103). */
function _mergeTouching(intervals) {
  var sorted = (intervals || []).filter(function (iv) { return iv && iv.endMs > iv.startMs; })
    .map(function (iv) { return { startMs: iv.startMs, endMs: iv.endMs }; }).sort(function (a, b) { return a.startMs - b.startMs; });
  var out = [];
  sorted.forEach(function (iv) {
    var last = out[out.length - 1];
    if (last && iv.startMs <= last.endMs) last.endMs = Math.max(last.endMs, iv.endMs);
    else out.push(iv);
  });
  out.forEach(function (iv) { iv.durationMin = Math.round((iv.endMs - iv.startMs) / 60000); });
  return out;
}

/* Grow one of today's sittings of a task by up to `want` chunks, after it or before it (each added chunk with the
   course's break before it), never past "Longest sitting" or `maxEndMs` (an exam's quiet buffer), only inside the
   offered intervals (which already exclude sleep, events and deleted slots and end at the task's due time) and with a
   break clear of every other new block.
   The sitting is mutated in place (its span and parts); returns the chunks added, 0 when it cannot grow. */
function _growSitting(sits, newBlocks, calendarEvents, chunkMin, brkMin, maxSitMin, want, intervals, maxEndMs) {
  var inside = function (s, e) { return (intervals || []).some(function (iv) { return iv.startMs <= s && iv.endMs >= e; }); };
  var clear = function (self, s, e) {
    var pad = brkMin * 60000;
    return !newBlocks.some(function (nb) { return nb !== self && nb.startMs < e + pad && nb.endMs > s - pad; })
      && !(calendarEvents || []).some(function (ev) { return ev && !ev.isAllDay && ev.startMs < e && ev.endMs > s; });
  };
  var sorted = sits.slice().sort(function (a, b) { return (b.endMs - b.startMs) - (a.endMs - a.startMs); });
  for (var k = want; k >= 1; k--) {
    var addMs = k * (chunkMin + brkMin) * 60000;
    for (var i = 0; i < sorted.length; i++) {
      var b = sorted[i];
      if ((b.endMs - b.startMs) + addMs > maxSitMin * 60000) continue;
      if (!(maxEndMs && b.endMs + addMs > maxEndMs) && inside(b.endMs, b.endMs + addMs) && clear(b, b.endMs, b.endMs + addMs)) {
        b.endMs += addMs; b.parts = (b.parts || 1) + k; return k;
      }
      if (inside(b.startMs - addMs, b.startMs) && clear(b, b.startMs - addMs, b.startMs)) {
        b.startMs -= addMs; b.parts = (b.parts || 1) + k; return k;
      }
    }
  }
  return 0;
}

/* How many of its task's chunks a block carries: a sitting placed this run says so (parts); any other block is read
   from its length in the task's chunk length and break ("a 105-minute block of 50-minute chunks with 5-minute breaks
   is 2"). A block squeezed shorter than one chunk is that share of one. One definition, read by every place that
   counts what a block holds. */
/* ONE BLOCK, NOT THREE (Q88, 2026-10-06, the student: "If you have multiple adjacent blocks, dump it into one"): with "One
   or two things a day", new blocks of the same work that follow each other with no more than the course's break between
   them (and nothing else in that gap) become one block, from the first's start to the last's end; its parts add up.
   A long block that could not grow by a whole chunk left the rest as a short block ten minutes later. */
function _joinBackToBack(newBlocks, calendarEvents, policies) {
  var sorted = (newBlocks || []).slice().sort(function (a, b) { return a.startMs - b.startMs; });
  var out = [];
  sorted.forEach(function (b) {
    var prev = out.length ? out[out.length - 1] : null;
    var gapMax = ((_rhythmFor(policies, b.course).breakMin || 0) + 1) * 60000;
    var busyInGap = prev && (calendarEvents || []).some(function (ev) { return ev && ev.startMs < b.startMs && ev.endMs > prev.endMs; });
    if (prev && prev.taskId === b.taskId && b.startMs >= prev.endMs && b.startMs - prev.endMs <= gapMax && !busyInGap
        && _dayStartMs(prev.startMs) === _dayStartMs(b.startMs)) {
      prev.endMs = b.endMs;
      prev.parts = (Number(prev.parts) || 1) + (Number(b.parts) || 1);
      return;
    }
    out.push(b);
  });
  return out;
}

function _blockSpan(b, unitMin, brkMin) {
  if (b && b.parts > 0) return b.parts;
  var len = b ? Math.round((b.endMs - b.startMs) / 60000) : 0;
  if (!(unitMin > 0) || !(len > 0)) return 1;
  if (len < unitMin) return len / unitMin;
  var brk = brkMin > 0 ? brkMin : 0;
  return Math.max(1, Math.round((len + brk) / (unitMin + brk)));
}
function _blockSpanFor(b, task, policies) {
  if (!task || !policies) return _blockSpan(b, 0, 0);
  return _blockSpan(b, _chunkMinFor(policies, task), (_rhythmFor(policies, task.course) || {}).breakMin || 0);
}


/**
 * Clip a day's free intervals to the window a block is allowed to occupy.
 *
 * Both bounds are applied here rather than checked on the slot that comes
 * back, and the difference is not cosmetic. `_findBestSlot` returns one slot,
 * its best, and the best slot on a day is usually the one hugging the next
 * lecture -- which is precisely the slot a deadline rejects. Checking the
 * returned slot and skipping the day threw away every other interval on that
 * day with it, so an 08:00-10:00 gap before a 10:00 lecture went unused while
 * the whole day was written off. Clamping hands the packer the same
 * information the debt loop used to express as `minStartMs` and `maxEndMs` on
 * `getFreeIntervalsForDay`: a bound is part of what a slot IS, not a verdict
 * passed on it afterwards.
 *
 * `floorMs` is `now + BLOCK_LEAD_TIME_MIN`, and it therefore binds on today
 * alone -- not because it is checked against the day, but because it is an
 * instant and every later day begins after it. A lead time measured from now
 * says nothing about a day that has not started, and this is the one shape of
 * bound where the two cannot be confused. The debt loop held its own reader for
 * that row; with debt placed by this engine it is read here, once, for every
 * task rather than for debt alone.
 *
 * `deadlineMs <=`, not `<`: a catch-up block's deadline is the start of the
 * lecture it is catching up for, and ending as that lecture begins is the
 * intended answer rather than a miss.
 *
 * @param {Array} intervals - [{startMs, endMs, durationMin, ...}]
 * @param {number} floorMs - earliest minute a block may start; falsy = none
 * @param {number} deadlineMs - task due moment; falsy = unbounded
 * @return {Array} the intervals that still contain usable time
 */
function _clampIntervalWindow(intervals, floorMs, deadlineMs) {
  if (!intervals || !intervals.length) return intervals || [];
  if (!floorMs && !deadlineMs) return intervals;
  var out = [];
  for (var i = 0; i < intervals.length; i++) {
    var iv = intervals[i];
    if (!iv) continue;
    var start = iv.startMs;
    var end = iv.endMs;
    /* The floor is `now + the lead time`, so it speaks only about today, and
       that is arithmetic rather than a test: `_dayStartMs` is local midnight of
       the instant handed to it, so an interval's start is never earlier than the
       start of its own day, and on any day after today
       `startMs >= ownDayStart > floorMs` leaves `start < floor` false. The floor
       cannot reach a day that has not begun.

       There used to be a `floorMs >= ownDayStart ? floorMs : 0` here, on the
       argument that a day test was what kept the floor from being applied to the
       wrong day. It was measured, not argued: over six calendars at four lead
       times, `scratch/_probe_clamp_scope.js` ran the clamp 172 times, the
       ternary took its else arm on 72 of them, and the returned intervals
       differed from the plain assignment on none. An arm that fires and changes
       nothing is a line a reader has to check and can misread as protection, so
       it is gone. If a future change makes the floor anything other than
       `now + k` -- a per-day floor, say -- the arithmetic above stops holding
       and the scoping has to come back as a real bound, not as a guard. */
    var floor = floorMs;
    if (floor && start < floor) start = floor;
    if (deadlineMs && end > deadlineMs) end = deadlineMs;
    if (start >= end) continue;
    if (start === iv.startMs && end === iv.endMs) { out.push(iv); continue; }
    var clipped = {};
    for (var k in iv) { if (iv.hasOwnProperty(k)) clipped[k] = iv[k]; }
    clipped.startMs = start;
    clipped.endMs = end;
    clipped.durationMin = Math.round((end - start) / 60000);
    out.push(clipped);
  }
  return out;
}



/* placeChunk is a global under Apps Script (every file shares one scope). A Node harness that requires this file on
   its own gets it from the sibling module instead, so the engine never runs without the one placer. */
function _sePlacer() {
  if (typeof placeChunk === 'function') return placeChunk;
  if (typeof require === 'function') return require('./placement.js').placeChunk;
  throw new Error('scheduling_engine: placement.js is not loaded');
}

function _findBestSlot(freeIntervals, calendarEvents, newBlocks, chunkDuration, nowMs, policies, dayMs, task, maxStartMs) {
  /* ── ONE PLACER (P5-3) ──────────────────────────────────────────────────
     This was a scorer of its own: one candidate per interval (its start, slid
     past a collision), +100 beside any event, +40 beside this task's block, a
     -10/day earliness tiebreak. It is now the engine's adapter onto
     `placeChunk` (placement.js), the one placer, whose balanced defaults are
     those three numbers as registry knobs (SLOT_W_*). What moved with it:
       - candidates on a grid, end-aligned and just clear of each busy item,
         not only the interval start;
       - the break is kept from EVERY study block, pre-existing ones included
         (the collision slide only fired on an overlap, so a block could start
         at the exact minute an earlier run's block ended; P5-2 min-gap);
       - the travel buffer is kept on both sides of every non-study event and
         POST_BUFFER_MIN after it (TRAVEL_BUFFER_MIN resolved per course and
         then placed nothing, F-31);
       - the anchor stays off for exams: an exam's preparation belongs to its
         runway, and a +100 beside the exam pulled every chunk onto its date.
     `maxStartMs` is set only by `_compactExistingBlocks` ("is there a slot
     EARLIER than where this block sits"); every other caller leaves it unset.
     Returns null or {startMs, endMs, score, components}. */
  if (!freeIntervals || freeIntervals.length === 0) return null;
  var rhythm = _rhythmFor(policies, task && task.course);
  var postMin = Math.max(rhythm.travelMin, _policyNum(policies, 'POST_BUFFER_MIN', 0));
  var busy = [];
  (calendarEvents || []).forEach(function (ev) {
    if (!ev) return;
    var study = !!(ev.isStudyBlock || ev.taskId);
    // the midday reset (focus_day.js) is rest, not a class: no travel buffer, and nothing to sit beside
    var routine = !!ev.focusDay;
    busy.push({
      startMs: ev.startMs, endMs: ev.endMs, isStudyBlock: study, taskId: ev.taskId || null, course: ev.course || null,
      preBufferMin: (study || routine) ? 0 : rhythm.travelMin, postBufferMin: (study || routine) ? 0 : postMin,
      kind: routine ? 'personal' : undefined
    });
  });
  (newBlocks || []).forEach(function (b) {
    busy.push({ startMs: b.startMs, endMs: b.endMs, isStudyBlock: true, taskId: b.taskId || null, course: b.course || null });
  });
  var isExam = (task && typeof isExamTask === 'function') ? isExamTask(task) : !!(task && task.kind === 'exam');
  // The engine's own floors are already applied by the caller (lead time via _clampIntervalWindow); the break is
  // the course's, through the same resolver the chunk length uses.
  var placePolicies = {};
  for (var k in policies) { if (Object.prototype.hasOwnProperty.call(policies, k)) placePolicies[k] = policies[k]; }
  placePolicies.BREAK_DURATION_MIN = rhythm.breakMin;
  placePolicies.BLOCK_LEAD_TIME_MIN = 0;
  /* ONE OR TWO THINGS A DAY FILLS THE DAY IN ORDER (Q88): the work due soonest takes the earliest free time and the next
     piece of work follows it, so a day reads "this, then that". Scored on the best-looking slot, the first piece went to
     the evening and left the morning's gaps to two other pieces (three things on the day). */
  var runsDay = _policyFlag(policies, 'DAY_RUNS', false);
  if (runsDay) {
    placePolicies.SLOT_W_EARLINESS = 1000;
    placePolicies.SLOT_W_ANCHOR_AFTER_TEACHING = 0;
    placePolicies.SLOT_W_ANCHOR_BEFORE_EVENT = 0;
  }
  var r = _sePlacer()({
    isInSleepWindow: _isInSleepWindow,
    freeIntervals: freeIntervals, busy: busy, durationMin: chunkDuration, nowMs: nowMs, policies: placePolicies,
    task: { id: task && task.id, course: task && task.course, isExam: isExam },
    maxStartMs: (maxStartMs !== undefined && maxStartMs !== null) ? maxStartMs : null
  });
  if (r.startMs === null) return null;
  return { startMs: r.startMs, endMs: r.endMs, score: r.score, components: r.components };
}


/**
 * Compute honest deficit telemetry.
 * If total demand > total emergency capacity across the planning horizon, report it.
 */
/* How many chunks one capacity day holds: the chunks that FIT, interval by interval (F-30), bounded by the pooled
   minutes (the anchor deduction lives there) and by the day ceiling. One definition, read by the deficit telemetry
   and by the plan explainer, so the panel and the engine cannot disagree about what a day can hold. */
function _dayChunkCapacity(day, policies) {
  if (!day) return 0;
  var capChunk = _policyNum(policies, 'CHUNK_DURATION_MIN', SE_DEFAULTS.CHUNK_DURATION_MIN);
  var capBreak = _policyNum(policies, 'BREAK_DURATION_MIN', SE_DEFAULTS.BREAK_DURATION_MIN);
  var dayMin = (day.totalWhitespaceMin || 0) - (day.anchorDeductionMin || 0);
  var pooled = Math.floor(Math.max(0, dayMin) / capChunk);
  var fitted = pooled;
  // a day that lists no intervals is a hand-built summary (its minutes are all it says); a real day with no free
  // interval also has no minutes, so the pooled figure is already 0 there
  if (day.freeIntervals && day.freeIntervals.length) {
    fitted = 0;
    for (var cfi = 0; cfi < day.freeIntervals.length; cfi++) {
      var civ = day.freeIntervals[cfi];
      var civMin = (civ.endMs - civ.startMs) / 60000;
      fitted += Math.max(0, Math.floor((civMin + capBreak) / (capChunk + capBreak)));
    }
  }
  return Math.max(0, Math.min(_policyNum(policies, 'MAX_CHUNKS_PER_DAY', SE_DEFAULTS.MAX_CHUNKS_PER_DAY), pooled, fitted));
}

/* How many of a task's chunks already sit on the calendar ahead of now. One definition, read by the placer (so a
   run does not place a chunk twice) and by the deficit telemetry (so a placed chunk is not counted both as work
   still owed and as capacity already used). */
function _futureScheduledFor(task, activeBlocks, nowMs, policies) {
  var n = 0;
  /* With policies, a block counts by its LENGTH in the task's own block length: a 60-minute block of 90-minute work
     (a squeezed one) is two thirds of a block, so the minutes it was short are still planned on the next run. */
  var unitMin = policies ? _chunkMinFor(policies, task) : 0;
  var normTaskId = String(task.id || '').replace(/[-_]/g, '').toLowerCase();
  for (var i = 0; i < (activeBlocks || []).length; i++) {
    var b = activeBlocks[i];
    var normEbTaskId = String(b.taskId || '').replace(/[-_]/g, '').toLowerCase();
    var titleMatch = !_blockHasOwner(b) && task.title && b.title && (b.title.indexOf(task.title) !== -1);
    if ((normEbTaskId === normTaskId || titleMatch) && b.endMs > nowMs) {
      // a sitting counts the chunks it holds, a squeezed block its share of one (_blockSpan)
      n += policies ? _blockSpanFor(b, task, policies) : 1;
    }
  }
  return n;
}

function _computeDeficitTelemetry(rankedTasks, capacityVector, policies, activeBlocks, nowMs) {
  var totalDemandChunks = 0;
  var totalCapacityChunks = 0;
  var worstTask = null;
  var worstDeficit = 0;

  var horizonEndMs = capacityVector.length > 0
    ? (capacityVector[capacityVector.length - 1].dayMs + 24 * 3600000)
    : Infinity;
  var horizonStartMs = capacityVector.length > 0 ? capacityVector[0].dayMs : 0;
  var horizonDaysCount = capacityVector.length || 1;

  for (var t = 0; t < rankedTasks.length; t++) {
    var task = rankedTasks[t];
    if (task.dueAtMs <= horizonEndMs) {
      totalDemandChunks += (task.remainingChunks || 0);
    } else {
      var totalTaskSpanDays = Math.max(1, (task.dueAtMs - horizonStartMs) / (24 * 3600000));
      var horizonWeight = Math.min(1.0, horizonDaysCount / totalTaskSpanDays);
      totalDemandChunks += Math.round((task.remainingChunks || 0) * horizonWeight);
    }
  }

  /* Chunks that FIT, interval by interval (F-30): pooling a day's minutes counted two 75 min gaps as three
     50 min chunks when two fit. Still bounded by the pooled figure (the anchor deduction lives there) and by
     the day ceiling. */
  for (var d = 0; d < capacityVector.length; d++) {
    totalCapacityChunks += _dayChunkCapacity(capacityVector[d], policies);
  }

  var deficitChunks = Math.max(0, totalDemandChunks - totalCapacityChunks);

  // Check individual task deficit (infeasibility)
  for (var wt = 0; wt < rankedTasks.length; wt++) {
    var rTask = rankedTasks[wt];
    if (rTask.pacingStatus === 'infeasible' && _hasDeadline(rTask)) {
      var taskSupply = (rTask.legalDays || 0) * policies.MAX_CHUNKS_PER_DAY;
      var taskDef = Math.max(0, (rTask.remainingChunks || 0) - taskSupply);
      if (taskDef > worstDeficit) {
        worstDeficit = taskDef;
        worstTask = rTask;
      }
    }
  }
  deficitChunks = Math.max(deficitChunks, worstDeficit);

  /* DEADLINE-AWARE CHECK (2026-09-26 audit). The pooled comparison above measures demand against capacity over the
     WHOLE horizon, so 32 chunks due this Friday "fit" in 140 chunks of capacity running to next month, and the
     per-task check above looks at one task at a time although every task shares the same daily ceiling. Measured:
     an exam and a report due inside 5 days, 32 chunks at 4 a day, reported no deficit while at least 12 chunks could
     never be placed -- a silent shortfall. The earliest-deadline-first test: taking tasks in due order, the chunks due
     by each deadline must fit in the day capacity before it. A deadline's own day is counted as fully available, so
     this errs toward NOT warning and never raises a false alarm.
     RUN-INVARIANT: demand is all the work still owed, placed or not, and a day holds min(ceiling, chunks that fit in
     its free time + blocks already placed on it). A block this engine already placed is capacity used FOR that work,
     not capacity lost; measuring only the free time left reported a bigger deficit on every re-run over the same
     calendar (measured: 8, then 15), and subtracting the placed work from demand instead made the re-run optimistic,
     because a day already holding its 4 blocks still showed free time. */
  var placedOnDay = {};
  (activeBlocks || []).forEach(function (b) {
    if (typeof nowMs === 'number' && b.endMs > nowMs) {
      var dk = _dayStartMs(b.startMs);
      placedOnDay[dk] = (placedOnDay[dk] || 0) + 1;
    }
  });
  var dayCeiling = _policyNum(policies, 'MAX_CHUNKS_PER_DAY', SE_DEFAULTS.MAX_CHUNKS_PER_DAY);
  var dayHolds = capacityVector.map(function (day) {
    return Math.min(dayCeiling, _dayChunkCapacity(day, policies) + (placedOnDay[_dayStartMs(day.dayMs)] || 0));
  });
  /* No-deadline work (dueAtAssumed, X3c) has no deadline to miss; its rolled pace target is left out of the test. A
     course's undated work is bounded by its exam and is in it (_hasDeadline). */
  var byDue = rankedTasks.filter(function (x) { return (x.remainingChunks || 0) > 0 && isFinite(x.dueAtMs) && _hasDeadline(x); })
    .sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });
  var cumDemand = 0, edfWorst = 0, edfTask = null;
  for (var ed = 0; ed < byDue.length; ed++) {
    cumDemand += byDue[ed].remainingChunks;
    var capBefore = 0;
    for (var cd = 0; cd < capacityVector.length; cd++) {
      if (capacityVector[cd].dayMs < byDue[ed].dueAtMs) capBefore += dayHolds[cd];
    }
    var shortBy = cumDemand - capBefore;
    if (shortBy > edfWorst) { edfWorst = shortBy; edfTask = byDue[ed]; }
  }
  if (edfWorst > deficitChunks) {
    deficitChunks = edfWorst;
    worstTask = edfTask;
  }

  /* Belt and braces behind the normalization at the top of computeSchedule.
     That is what keeps NaN out of here on the normal path, but this function
     takes `rankedTasks` as an argument and is reachable by any caller that
     assembles them itself, and a figure the cockpit cannot render is worse
     than a zero it can. Nothing non-finite leaves this function. */
  var _finite = function (v) { return (typeof v === 'number' && isFinite(v)) ? v : 0; };
  deficitChunks = _finite(deficitChunks);
  totalDemandChunks = _finite(totalDemandChunks);
  totalCapacityChunks = _finite(totalCapacityChunks);

  var message = '';
  if (deficitChunks > 0) {
    var deficitHours = Math.round(deficitChunks * policies.CHUNK_DURATION_MIN / 60 * 10) / 10;
    var taskName = worstTask ? (worstTask.course + ': ' + worstTask.title) : 'multiple tasks';
    /* In hours and plain words (SF3): "172 chunks (143.3h) unserviceable" named a planner unit and no way out. The way
       out is the outlook's fit list, which the app shows as one decision. */
    message = 'Not everything fits: about ' + Math.round(deficitHours) + ' h of work will not be ready by its date (most for ' + taskName
      + '). The app shows what you can move.';
  }

  return {
    hasDeficit: deficitChunks > 0,
    deficitChunks: deficitChunks,
    deficitHours: Math.round(deficitChunks * policies.CHUNK_DURATION_MIN / 60 * 10) / 10,
    totalDemandChunks: totalDemandChunks,
    totalCapacityChunks: totalCapacityChunks,
    affectedTask: worstTask ? worstTask.title : null,
    message: message
  };
}


/* ── RED WORK FIRST (Q91, 2026-10-07) ─────────────────────────────────────────────────────────────────────────────
   The student: "why am I getting study blocks for non urgent things now than the ones that are red and saying won't
   fit?" Two causes, measured on the 2026-10-07 snapshot:
   (1) With "One or two things a day" (DAY_RUNS) the placer takes dated work strictly by date (_runsQuotas), but the
       outlook that colours Work, Progress and Today projected the OTHER planner (the next days shared by pace). It said
       Assignment 2 and the MOV exam would not be ready (the placer gives both all their hours, Oct 10-21) and that the
       Matris exam was on track (the placer leaves it 8 h of 20). With DAY_RUNS the outlook now projects the placer's
       own rules (_projectRuns): "Focus on this" first, then by date, an exam only from its run-up and light on its
       taper day, overdue work at its catch-up pace, work with no date of its own last.
   (2) Red work waited behind on-track work only because that work was due sooner. Now (RED_FIRST) the red work goes
       first whenever the work due before it can wait: each day the on-track work that cannot wait any longer -- what
       has to be done today so that the rest still fits, finished RED_FIRST_SPARE_DAYS before its date -- is done
       first, and the red work takes the rest of the day (_rfMust). Red is what the date-order plan leaves short
       (_redFirstContext); the waiting work is everything on track that is due before the last red piece.
   'pace' (the default) protects the waiting work at the pace the student keeps (studyPaceMeasured, the last 7 days):
   the plan's own hours (All-in: 13 h a day) are not what they study (8.4 h), and work held back to the plan's hours
   would be late at theirs. 'plan' protects it at the plan's hours; 'off' is date order. Only with DAY_RUNS. */
var RF_DAY = 86400000;
/* Short work whose dates are at most this far apart is one overload ("Oct 23-26 is over by 54 h"): the same days
   before them are what it all competes for. */
var RF_CRUNCH_GAP_DAYS = 3;

function _rfMode(policies) {
  if (!_policyFlag(policies, 'DAY_RUNS', false)) return 'off';
  var m = String(policies && policies.RED_FIRST != null ? policies.RED_FIRST : SE_DEFAULTS.RED_FIRST);
  return (m === 'plan' || m === 'off') ? m : 'pace';
}

/* The outlook's days: each day's free time (its own and the evening's) and the time this plan's blocks already hold. */
function _outlookDays(capacityVector, activeBlocks, nowMs) {
  var sumMin = function (ivs) { var m = 0; (ivs || []).forEach(function (iv) { m += (iv.endMs - iv.startMs) / 60000; }); return m; };
  var placedMin = {};
  (activeBlocks || []).forEach(function (b) {
    if (b && b.endMs > nowMs) { var k = _dayStartMs(b.startMs); placedMin[k] = (placedMin[k] || 0) + (b.endMs - b.startMs) / 60000; }
  });
  return (capacityVector || []).filter(function (d) { return d.dayMs >= _dayStartMs(nowMs); }).map(function (d) {
    var free = sumMin(d.freeIntervals) + sumMin(d.eveningIntervals);
    return { dayMs: d.dayMs, freeMin: free + (placedMin[d.dayMs] || 0), openMin: free };
  });
}

/* The outlook's work: everything with a date to be ready by (its own, or its course's exam), in minutes. */
function _outlookWork(rankedTasks, policies, nowMs) {
  var taperH = _policyNum(policies, 'EXAM_TAPER_HOURS', SE_DEFAULTS.EXAM_TAPER_HOURS);
  var taperChunks = _policyNum(policies, 'EXAM_TAPER_MAX_CHUNKS', SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS);
  var taperMaxMin = Number(policies && policies.EXAM_TAPER_MAX_MIN);
  // an exam whose sitting has passed is not work ahead (its result is asked for later): never an outlook row
  return (rankedTasks || []).filter(function (t) { return t && (t.remainingChunks || 0) > 0 && _hasDeadline(t) && t.pacingStatus !== 'completed'
      && !(!t.overdue && t.dueAtMs <= nowMs); })
    .map(function (t) {
      var real = t.overdue ? t.overdueSinceMs : t.dueAtMs;
      var unit = _chunkMinFor(policies, t);
      var runsUp = taskGetsDeadlineRunup(t);
      return { id: t.id, title: t.title, course: t.course || null, kind: t.kind || null, workKind: t.workKind || null, dueAtMs: real, overdue: t.overdue === true,
        need: (t.passport && t.passport.need) || null,
        byCourseExam: t.dueByCourseExam === true,
        cls: t.priorityClass, needMin: Math.round((t.remainingChunks || 0) * unit),
        doneMin: Math.round((Number(t.completedChunks) || 0) * unit),
        /* what the placer's own rules read (_projectRuns): a date of its own, the exam run-up and taper, "Focus on this" */
        dated: t.dueAtAssumed !== true, unitMin: unit, runsUp: runsUp,
        runwayDays: runsUp && typeof resolveExamRunwayDays === 'function' ? resolveExamRunwayDays(policies, t.estHours).days : null,
        taperFromMs: runsUp && isFinite(t.dueAtMs) ? _dayStartMs(t.dueAtMs - taperH * 3600000) : null,
        taperMaxMin: Math.min(taperChunks * unit, isFinite(taperMaxMin) && taperMaxMin >= 0 ? taperMaxMin : Infinity),
        focusOpen: t.focusOpen === true, focusUntilMs: typeof t.focusUntilMs === 'number' ? t.focusUntilMs : 0,
        // the earliest it can be worked on (Q97): no day before it is counted for it
        notBeforeMs: Number(t.notBeforeMs) > 0 ? Number(t.notBeforeMs) : 0 };
    });
}

/* The day the waiting work must be finished by, exclusive: the day before its due day (an exam: before its light taper
   day), RED_FIRST_SPARE_DAYS before that counted from 1; 0 lets it use its due day. */
function _rfFinishBy(w, spareDays) {
  var base = (w.runsUp && w.taperFromMs != null) ? w.taperFromMs : _dayStartMs(w.dueAtMs);
  return spareDays > 0 ? base - (spareDays - 1) * RF_DAY : base + RF_DAY;
}

/* How much of the waiting work cannot wait past today: for each finish-by day (earliest first), the work due by it
   minus the protected time of the days after today before it. The largest is today's; it goes to the waiting work in
   that order. items: [{id, dueAtMs}], leftMin: {id: minutes}, capAfter: per-day protected minutes (index = day). */
function _rfMust(items, leftMin, dayIdx, dayMsList, capAfter, finishBy) {
  var hs = items.slice().sort(function (a, b) { return (finishBy[a.id] - finishBy[b.id]) || (a.dueAtMs - b.dueAtMs) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
  var m = 0, cum = 0;
  hs.forEach(function (w) {
    cum += Math.max(0, leftMin[w.id] || 0);
    var later = 0;
    for (var k = dayIdx + 1; k < dayMsList.length && dayMsList[k] < finishBy[w.id]; k++) later += capAfter[k] || 0;
    m = Math.max(m, cum - later);
  });
  var out = {};
  hs.forEach(function (w) { var g = Math.min(m, Math.max(0, leftMin[w.id] || 0)); if (g > 1e-9) { out[w.id] = g; m -= g; } });
  return out;
}

function _rfLeanOn(w, dayMs) { return w.focusOpen === true || (w.focusUntilMs > 0 && dayMs < w.focusUntilMs); }

/* May this work take time on this day? An exam not before its run-up (the placer's F-12 gate), unless it is inside
   the urgent window seen from that day or the student leans in. */
function _rfClaims(w, dayMs, windowDays, leaning) {
  if (!w.runsUp || leaning || w.runwayDays == null) return true;
  if (w.dueAtMs < dayMs + (windowDays + 1) * RF_DAY) return true;
  return (w.dueAtMs - dayMs) / RF_DAY <= w.runwayDays;
}

/* THE PLAN THE STUDENT HAS, PROJECTED (DAY_RUNS): the placer's day, in minutes, over the whole horizon. Per day:
   "Focus on this" first; then (with rf) the waiting work that cannot wait; then dated work inside the urgent window by
   date, overdue work at its catch-up pace taken from the hand-ins (never the exams: _tieredQuotas' takers), then
   everything else by date (work with no date of its own last), then the rest of the overdue work, then the waiting
   work. Same inputs, same plan. */
function _projectRuns(days, list, capMin, policies, nowMs, rf) {
  var windowDays = _policyNum(policies, 'URGENT_WINDOW_DAYS', SE_DEFAULTS.URGENT_WINDOW_DAYS);
  var left = {}, gets = {}, doneOn = {}, firstOn = {}, perDay = [], byDay = [];
  list.forEach(function (w) { left[w.id] = w.needMin; gets[w.id] = 0; });
  var dayMsList = days.map(function (d) { return d.dayMs; });
  var capSafe = rf ? days.map(function (d) { return Math.min(capMin, d.freeMin, rf.safeMin > 0 ? rf.safeMin : capMin); }) : null;
  var key = function (w) { return w.dated && !w.overdue ? w.dueAtMs : Infinity; };
  var byKey = function (a, b) { return (key(a) - key(b)) || (a.dueAtMs - b.dueAtMs) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); };
  days.forEach(function (d, di) {
    var avail = Math.min(capMin, d.freeMin);
    var onDay = {};
    var dayTotal = { dayMs: d.dayMs, min: 0 };
    perDay.push(dayTotal);
    byDay.push(onDay);
    var give = function (w, m) {
      var cap = (w.runsUp && w.taperFromMs != null && d.dayMs >= w.taperFromMs) ? Math.max(0, w.taperMaxMin - (onDay[w.id] || 0)) : Infinity;
      var t = Math.min(m, left[w.id], avail, cap);
      if (!(t > 1e-9)) return 0;
      left[w.id] -= t; gets[w.id] += t; avail -= t; dayTotal.min += t; onDay[w.id] = (onDay[w.id] || 0) + t;
      if (firstOn[w.id] == null) firstOn[w.id] = d.dayMs;
      if (left[w.id] <= 1e-6 && !doneOn[w.id]) doneOn[w.id] = d.dayMs;
      return t;
    };
    var open = list.filter(function (w) { return left[w.id] > 1e-6 && (w.overdue || d.dayMs < w.dueAtMs) && !(w.notBeforeMs && d.dayMs + RF_DAY <= w.notBeforeMs) && _rfClaims(w, d.dayMs, windowDays, _rfLeanOn(w, d.dayMs)); });
    var lean = open.filter(function (w) { return _rfLeanOn(w, d.dayMs); }).sort(byKey);
    lean.forEach(function (w) { give(w, avail); });
    var held = {};
    if (rf) {
      var waiting = open.filter(function (w) { return rf.finishBy[w.id] != null && !_rfLeanOn(w, d.dayMs); })
        .sort(function (a, b) { return (rf.finishBy[a.id] - rf.finishBy[b.id]) || byKey(a, b); });
      waiting.forEach(function (w) { held[w.id] = true; });
      var must = _rfMust(waiting, left, di, dayMsList, capSafe, rf.finishBy);
      waiting.forEach(function (w) { if (must[w.id] > 0) give(w, must[w.id]); });
    }
    var rest = open.filter(function (w) { return !held[w.id] && !_rfLeanOn(w, d.dayMs); });
    var urgentEnd = d.dayMs + (windowDays + 1) * RF_DAY;
    var urgent = rest.filter(function (w) { return !w.overdue && w.dated && w.dueAtMs < urgentEnd; }).sort(byKey);
    urgent.forEach(function (w) { give(w, avail); });
    rest.filter(function (w) { return w.overdue; }).sort(byKey).forEach(function (w) {
      var want = Math.min(left[w.id], Math.ceil(left[w.id] / w.unitMin / OVERDUE_TARGET_DAYS) * w.unitMin);
      // missed work takes its pace from the hand-ins of the urgent round (the one due latest gives first), never from an exam
      var givers = urgent.filter(function (u) { return !u.runsUp && (onDay[u.id] || 0) > 0; }).sort(function (a, b) { return b.dueAtMs - a.dueAtMs; });
      for (var gi = 0; gi < givers.length && avail < want; gi++) {
        var back = Math.min(onDay[givers[gi].id], want - avail);
        onDay[givers[gi].id] -= back; left[givers[gi].id] += back; gets[givers[gi].id] -= back; avail += back; dayTotal.min -= back;
        if (doneOn[givers[gi].id] === d.dayMs && left[givers[gi].id] > 1e-6) delete doneOn[givers[gi].id];
      }
      give(w, want);
    });
    rest.filter(function (w) { return !w.overdue && urgent.indexOf(w) < 0; }).sort(byKey).forEach(function (w) { give(w, avail); });
    rest.filter(function (w) { return w.overdue; }).sort(byKey).forEach(function (w) { give(w, avail); });
    open.filter(function (w) { return held[w.id]; }).sort(byKey).forEach(function (w) { give(w, avail); });
  });
  // byDay: each day's minutes per piece of work (read by probes: the placer's days are this projection's first days)
  return { gets: gets, doneOn: doneOn, firstOn: firstOn, perDay: perDay, byDay: byDay };
}

/* Which work is red, and which on-track work may wait for it (Q91). null when the rule is off, nothing is red, or
   nothing waits. Read once per run, before the placer, and handed to the outlook so both use the same answer. */
function _redFirstContext(rankedTasks, capacityVector, activeBlocks, policies, nowMs) {
  var mode = _rfMode(policies);
  if (mode === 'off') return null;
  var unitMin = _policyNum(policies, 'CHUNK_DURATION_MIN', SE_DEFAULTS.CHUNK_DURATION_MIN);
  var capMin = _policyNum(policies, 'MAX_CHUNKS_PER_DAY', SE_DEFAULTS.MAX_CHUNKS_PER_DAY) * unitMin;
  var days = _outlookDays(capacityVector, activeBlocks, nowMs);
  if (!days.length) return null;
  var work = _outlookWork(rankedTasks, policies, nowMs);
  var horizonEndMs = days[days.length - 1].dayMs + RF_DAY;
  var p0 = _projectRuns(days, work, capMin, policies, nowMs, null);
  var red = {}, lastRedMs = -Infinity, redIds = [];
  work.forEach(function (w) {
    if (!w.dated || w.overdue || w.dueAtMs > horizonEndMs || !(p0.gets[w.id] + 1 < w.needMin)) return;
    red[w.id] = true; redIds.push(w.id); lastRedMs = Math.max(lastRedMs, w.dueAtMs);
  });
  if (!redIds.length) return null;
  var spare = Math.max(0, Math.round(_policyNum(policies, 'RED_FIRST_SPARE_DAYS', SE_DEFAULTS.RED_FIRST_SPARE_DAYS)));
  var finishBy = {}, waitIds = [];
  work.forEach(function (w) {
    if (red[w.id] || !w.dated || w.overdue || !(w.dueAtMs < lastRedMs)) return;
    finishBy[w.id] = _rfFinishBy(w, spare);
    waitIds.push(w.id);
  });
  if (!waitIds.length) return null;
  var pace = (mode === 'pace' && typeof studyPaceMeasured === 'function') ? studyPaceMeasured(nowMs) : null;
  var safeMin = pace && pace.dailyMin > 0 ? Math.min(capMin, pace.dailyMin) : capMin;
  // what date order leaves short on this same calendar (the outlook's shortMin, measured the same way): red first
  // must never be worse than it (probe_q91)
  var shortByDateMin = Math.round(work.reduce(function (s, w) { return s + ((w.overdue || w.dueAtMs > horizonEndMs) ? 0 : Math.max(0, w.needMin - p0.gets[w.id])); }, 0));
  return { mode: mode, red: red, redIds: redIds, finishBy: finishBy, waitIds: waitIds, lastRedMs: lastRedMs, spareDays: spare,
    safeMin: safeMin, paceMin: pace ? pace.dailyMin : null, capMin: capMin, days: days, firstOnByDate: p0.firstOn, shortByDateMin: shortByDateMin };
}

/* ── THE OUTLOOK: WHAT WILL BE READY BY EACH DEADLINE (2026-09-27, living the student's week forward) ──────────────
   The deficit said "176 chunks (146.7h) unserviceable -- AI: Digital tentamen Inspera": a number in the planner's own
   unit, about an exam four weeks away, while the re-exam in eight days was going to be half prepared. A student needs
   to know, for the next deadlines, how much of each will be ready at the pace they allowed, and the one thing that
   changes it. This projects the plan forward day by day with the same rules the placer uses (the daily limit in
   minutes, the day's free time including the pressure evening, the blocks already placed; exams and deadlines inside
   the urgent window first by date, then overdue work, then the rest by date) and reports, per piece of work: the
   minutes it needs, the minutes it gets before its date (overdue work: the day it would be finished), and the
   smallest daily limit, within the setting's own range, at which everything inside the urgent window is ready. */
function _forecastOutlook(rankedTasks, capacityVector, activeBlocks, policies, nowMs, redFirst) {
  var unitMin = _policyNum(policies, 'CHUNK_DURATION_MIN', SE_DEFAULTS.CHUNK_DURATION_MIN);
  var limitChunks = _policyNum(policies, 'MAX_CHUNKS_PER_DAY', SE_DEFAULTS.MAX_CHUNKS_PER_DAY);
  var windowMs = _policyNum(policies, 'URGENT_WINDOW_DAYS', SE_DEFAULTS.URGENT_WINDOW_DAYS) * 86400000;
  var minGain = _policyNum(policies, 'OUTLOOK_MIN_GAIN_MIN', SE_DEFAULTS.OUTLOOK_MIN_GAIN_MIN);
  var maxRow = (typeof PARAM_REGISTRY !== 'undefined') ? PARAM_REGISTRY.filter(function (r) { return r.key === 'MAX_CHUNKS_PER_DAY'; })[0] : null;
  var limitMax = maxRow && maxRow.max ? maxRow.max : limitChunks;
  /* A SANE CEILING (SF3): never offer more study a day than the most a day the app considers healthy (the passport's
     maxStudyHoursPerDay, 5 h). The student was offered "Plan 14 a day" (over 11 hours) as a way out. */
  var rawLimitMax = limitMax;   // the setting's own top: what All-in uses (C4)
  var healthyMaxH = (typeof PASSPORT_ATTENTION_DEFAULTS !== 'undefined' && PASSPORT_ATTENTION_DEFAULTS.maxStudyHoursPerDay) || 5;
  limitMax = Math.max(limitChunks, Math.min(limitMax, Math.floor(healthyMaxH * 60 / Math.max(1, unitMin))));
  var days = _outlookDays(capacityVector, activeBlocks, nowMs);
  var work = _outlookWork(rankedTasks, policies, nowMs);
  /* With "One or two things a day" the projection is the placer's own rules (Q91: it projected the other planner, so
     Work said work would not fit that the placer gives all its hours, and the reverse); red work first when it is on. */
  var runsPlan = _policyFlag(policies, 'DAY_RUNS', false);
  var rf = runsPlan ? (redFirst !== undefined ? redFirst : _redFirstContext(rankedTasks, capacityVector, activeBlocks, policies, nowMs)) : null;
  var project = function (dailyLimitChunks, list) {
    list = list || work;
    if (runsPlan) return _projectRuns(days, list, dailyLimitChunks * unitMin, policies, nowMs, rf);
    var capMin = dailyLimitChunks * unitMin;
    var left = {}, gets = {}, doneOn = {}, perDay = [];
    list.forEach(function (w) { left[w.id] = w.needMin; gets[w.id] = 0; });
    days.forEach(function (d) {
      var avail = Math.min(capMin, d.freeMin);
      var open = list.filter(function (w) { return left[w.id] > 0 && (w.overdue || d.dayMs < w.dueAtMs) && !(w.notBeforeMs && d.dayMs + 86400000 <= w.notBeforeMs); });
      var dayTotal = { dayMs: d.dayMs, min: 0 };
      perDay.push(dayTotal);
      var give = function (w, m) { var t = Math.min(m, left[w.id], avail); left[w.id] -= t; gets[w.id] += t; avail -= t; dayTotal.min += t;
        if (left[w.id] <= 0 && !doneOn[w.id]) doneOn[w.id] = d.dayMs; };
      /* like the placer: work inside the urgent window (seen from THIS day) shares the day by pace -- what it has
         left over the days it has left -- then overdue work, then everything else by date */
      var urgentNow = open.filter(function (w) { return !w.overdue && w.dueAtMs - d.dayMs <= windowMs; });
      var pace = urgentNow.map(function (w) { return left[w.id] / Math.max(1, Math.ceil((w.dueAtMs - d.dayMs) / 86400000)); });
      var paceSum = pace.reduce(function (a, b) { return a + b; }, 0);
      var share = Math.min(avail, paceSum);
      urgentNow.forEach(function (w, i) { give(w, paceSum > 0 ? share * pace[i] / paceSum : 0); });
      urgentNow.sort(function (a, b) { return a.dueAtMs - b.dueAtMs; }).forEach(function (w) { give(w, avail); });
      open.filter(function (w) { return w.overdue; }).sort(function (a, b) { return a.dueAtMs - b.dueAtMs; }).forEach(function (w) { give(w, avail); });
      open.filter(function (w) { return !w.overdue && urgentNow.indexOf(w) < 0; }).sort(function (a, b) { return a.dueAtMs - b.dueAtMs; })
        .forEach(function (w) { give(w, avail); });
    });
    return { gets: gets, doneOn: doneOn, perDay: perDay };
  };
  var now = project(limitChunks);
  /* AT THE PACE YOU ACTUALLY KEEP (2026-10-01): the same projection with the day holding what the student has studied
     a day lately (assignment_state.js studyPaceMeasured), so every "ready at this pace" can say what it becomes at the
     pace kept, not only at the plan's (All-in: up to 13 h). Only when that pace is below the plan's limit. */
  var paceKept = (typeof studyPaceMeasured === 'function') ? studyPaceMeasured(nowMs) : null;
  var atPace = null;
  if (paceKept && paceKept.dailyMin > 0 && paceKept.dailyMin < limitChunks * unitMin - 15) {
    var kept = project(paceKept.dailyMin / unitMin);
    atPace = { dailyMin: paceKept.dailyMin, days: paceKept.days, ready: {} };
    work.forEach(function (w) { atPace.ready[w.id] = [Math.round(kept.gets[w.id]), w.needMin, kept.doneOn[w.id] || 0]; });
  }
  // the horizon the projection covers, and the dated work short of its date inside it (SF3; see "A PLAN THAT FITS")
  var horizonEndMs = days.length ? days[days.length - 1].dayMs + 86400000 : _dayStartMs(nowMs);
  var shortOf2 = function (pr, list) {
    return Math.round(list.reduce(function (sm, w) { return sm + ((w.overdue || w.dueAtMs > horizonEndMs) ? 0 : Math.max(0, w.needMin - pr.gets[w.id])); }, 0));
  };
  var urgent = work.filter(function (w) { return !w.overdue && w.dueAtMs < _dayStartMs(nowMs) + windowMs + 86400000; });
  var shortOf = function (pr) { return urgent.filter(function (w) { return pr.gets[w.id] + 1 < w.needMin; }); };
  var readyOf = function (pr) { return Math.round(urgent.reduce(function (sm, w) { return sm + Math.min(w.needMin, pr.gets[w.id]); }, 0)); };
  var suggest = null;
  var options = [];   // what each higher limit would make ready in time (the student picks; nothing is raised for them)
  if (shortOf(now).length) {
    /* Up to where a higher limit still buys something: once one more block a day adds under half an hour of work ready
       in time, the student's free time (not the limit) is what binds, and higher numbers are only noise ("Plan 16 a
       day"). That last useful step is marked calendarBound. */
    var prevReady = readyOf(now);
    for (var L = limitChunks + 1; L <= limitMax; L++) {
      var prL = project(L);
      var shortL = shortOf(prL).length, readyL = readyOf(prL);
      if (readyL - prevReady < minGain && shortL > 0) { if (options.length) options[options.length - 1].calendarBound = true; break; }
      options.push({ limit: L, limitMin: L * unitMin, short: shortL, readyMin: readyL, shortMin: shortOf2(prL, work) });
      prevReady = readyL;
      if (!shortL) { suggest = L; break; }
    }
  }
  var items = work.slice().sort(function (a, b) {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    return a.dueAtMs - b.dueAtMs;
  }).filter(function (w) { return w.overdue || w.dueAtMs < _dayStartMs(nowMs) + windowMs + 86400000; }).slice(0, 8).map(function (w) {
    return { id: w.id, title: w.title, course: w.course, kind: w.kind, dueAtMs: w.dueAtMs, overdue: w.overdue,
      needMin: w.needMin, doneMin: w.doneMin, getsMin: Math.round(now.gets[w.id]), readyOnMs: now.doneOn[w.id] || null };
  });
  var freeAvg = days.length ? Math.round(days.slice(0, 7).reduce(function (s2, d) { return s2 + d.freeMin; }, 0) / Math.min(7, days.length)) : 0;
  /* EVERY piece of work's projection (SF1, the Progress screen's "ready by its date"): [minutes it gets in the
     projection, minutes it still needs, the day it would be done (0 = not in the horizon), 1 if its date is beyond the
     horizon (so "not done" there means "not yet", not "short")]. Compact on purpose: this rides in
     LAST_DEFICIT_TELEMETRY, one property under 9 KB. */
  var ready = {};
  work.forEach(function (w) {
    ready[w.id] = [Math.round(now.gets[w.id]), w.needMin, now.doneOn[w.id] || 0, (!w.overdue && w.dueAtMs > horizonEndMs) ? 1 : 0];
  });

  /* A PLAN THAT FITS (SF3, 2026-09-27). The student's term needs ~250 h against ~3 h a day, and every run said so as
     "172 chunks (143.3h) unserviceable", a number that only grew, with no way out but "Plan 14 a day". Instead: how
     many minutes of DATED work will not be ready by their dates in this projection (shortMin, inside the horizon), and
     what each real choice would change, measured with this same projection (never estimated):
       defer   an exam sat at its next chance (its resit): all its remaining prep leaves this term's plan
       spare   reading or exercises with a date, done in spare time instead (its date removed: undated work only takes
               the time dated work does not need)
     Each carries shortAfter, the shortfall with that one choice made, so the screen can say what it buys. Mandatory
     hand-ins are never offered: missing one is a consequence the app does not suggest. The student decides. */
  var shortMin = shortOf2(now, work);
  var fit = [];
  if (shortMin >= 30) {
    work.forEach(function (c) {
      var action = (c.kind === 'exam' && !c.overdue && c.dueAtMs > nowMs) ? 'defer'
        : (c.kind !== 'exam' && (c.workKind === 'reading' || c.workKind === 'exercise' || c.workKind === 'revision')) ? 'spare'
        // expected or optional work (Q118): the course does not need it to pass, so it can go to spare time too
        : (c.kind !== 'exam' && (c.need === 'expected' || c.need === 'optional')) ? 'spare' : null;
      if (!action) return;
      /* ONLY WHAT IS SHORT (2026-10-01): the list offered "Take it at the next chance" for exams 100% ready at this pace
         (Programming Languages, already a second re-exam; DVG four days out), because moving any work frees its hours. Work
         that will be ready by its date is never offered as something to give up; the student can still move any exam from
         its own card in Work. */
      var cGets = now.gets[c.id] || 0;
      if (c.needMin > 0 && cGets + 1 >= c.needMin) return;
      /* deferring an exam also lets go of the course's undated work it bounded (Q33): measured as it will be */
      var rest = work.filter(function (w) { return w.id !== c.id && !(action === 'defer' && w.byCourseExam && String(w.course || '').trim().toUpperCase() === String(c.course || '').trim().toUpperCase()); });
      var after = shortOf2(project(limitChunks, rest), rest);
      if (shortMin - after < 30) return;
      fit.push({ id: c.id, title: c.title, course: c.course, kind: c.kind, action: action, dueAtMs: c.dueAtMs, overdue: c.overdue, need: c.need || null,
        needMin: c.needMin, getsMin: Math.round(now.gets[c.id] || 0), frees: shortMin - after, shortAfter: after,
        readyFraction: c.needMin > 0 ? Math.round(Math.min(1, ((c.doneMin || 0) + (now.gets[c.id] || 0)) / ((c.doneMin || 0) + c.needMin)) * 100) / 100 : 1 });
    });
    // least ready first (only short work is here: the least ready loses the least by moving), then what it frees
    // what passing does not need first (Q118: expected and optional work before required), then least ready, then what it frees
    var fitRank = function (f) { return f.need === 'optional' ? 0 : f.need === 'expected' ? 1 : 2; };
    fit.sort(function (a, b) { return (fitRank(a) - fitRank(b)) || (a.readyFraction - b.readyFraction) || (b.frees - a.frees); });
    fit = fit.slice(0, 6);
  }
  /* ALL-IN, MEASURED (C4, 2026-09-27): the student likes the pressure ("I get lazy with little work"), so All-in stays,
     and the fit decision shows what it buys, measured like every other choice: this projection at the setting's top
     limit. All-in also opens evenings and weekends, which this day's free time only partly holds, so the screen says
     "about". Absent when All-in is already on or buys nothing. */
  var allIn = null;
  if (shortMin >= 30 && !(policies && policies.ALL_IN_MODE) && rawLimitMax > limitChunks) {
    var aiShort = shortOf2(project(rawLimitMax), work);
    if (shortMin - aiShort >= 30) allIn = { limit: rawLimitMax, limitMin: rawLimitMax * unitMin, shortMin: aiShort };
  }
  if (atPace) atPace.shortMin = shortOf2({ gets: (function () { var g = {}; work.forEach(function (w) { g[w.id] = atPace.ready[w.id][0]; }); return g; })() }, work);
  /* WHICH DAYS ARE OVER (Q92, the student's "build both", 2026-10-07): the short work grouped by its dates, so the app
     can say "Oct 23-26 is over by about 54 h" once instead of colouring each piece. A group is short work whose dates
     are at most RF_CRUNCH_GAP_DAYS apart (they compete for the same days before them); overMin is what it is short in
     this projection, dueNeedMin/dueGetsMin what everything due by its last date needs and gets (the difference is
     overMin: the rest of that work is ready). The work in it, short and not, is what a choice can change. */
  var crunch = [];
  var shortWork = work.filter(function (w) { return !w.overdue && w.dueAtMs <= horizonEndMs && now.gets[w.id] + 1 < w.needMin; })
    .sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });
  shortWork.forEach(function (w) {
    var g = crunch[crunch.length - 1];
    if (!g || _dayStartMs(w.dueAtMs) - _dayStartMs(g.toMs) > RF_CRUNCH_GAP_DAYS * 86400000) { g = { fromMs: w.dueAtMs, toMs: w.dueAtMs, overMin: 0, items: [] }; crunch.push(g); }
    g.toMs = w.dueAtMs;
    g.overMin += w.needMin - now.gets[w.id];
    g.items.push({ id: w.id, title: String(w.title || '').slice(0, 40), course: w.course, kind: w.kind, dueAtMs: w.dueAtMs,
      needMin: Math.round(w.needMin), getsMin: Math.round(now.gets[w.id]), dated: w.dated !== false });
  });
  crunch = crunch.filter(function (g) { return g.overMin >= 30; }).slice(0, 3);
  crunch.forEach(function (g) {
    // the pieces that are shortest of what they need first, at most five (the screens name three and count the rest):
    // the outlook rides in one 9 KB property (_trimDeficitTelemetry)
    g.shortCount = g.items.length;
    g.items = g.items.sort(function (a, b) { return ((b.needMin - b.getsMin) - (a.needMin - a.getsMin)) || (a.dueAtMs - b.dueAtMs); }).slice(0, 5);
    var by = work.filter(function (w) { return !w.overdue && w.dueAtMs <= g.toMs; });
    g.overMin = Math.round(g.overMin);
    g.dueCount = by.length;
    g.dueNeedMin = Math.round(by.reduce(function (s, w) { return s + w.needMin; }, 0));
    g.dueGetsMin = Math.round(by.reduce(function (s, w) { return s + Math.min(w.needMin, now.gets[w.id]); }, 0));
    /* "Focus on this" on a short piece, measured like every other choice (one or two things a day: the projection
       models it): what it then gets, the shortfall after, and the work that gets less for it (the cut moves, it does
       not vanish; the student sees where it goes before choosing). */
    if (runsPlan) g.items.slice(0, 3).forEach(function (it) {
      var alt = work.map(function (w) { return w.id === it.id ? Object.assign({}, w, { focusUntilMs: w.dueAtMs, focusOpen: false }) : w; });
      var pr = project(limitChunks, alt);
      var lose = [];
      work.forEach(function (w) { if (w.id === it.id) return; var less = Math.round((now.gets[w.id] || 0) - (pr.gets[w.id] || 0)); if (less >= 30) lose.push([w.id, less]); });
      lose.sort(function (a, b) { return b[1] - a[1]; });
      it.first = { getsMin: Math.round(pr.gets[it.id] || 0), shortMin: shortOf2(pr, alt), lose: lose.slice(0, 4) };
    });
  });
  /* the on-track work that waits for the red work (Q91): the day it now starts, when that is later than by date */
  var waits = {};
  if (rf && now.firstOn) {
    rf.waitIds.forEach(function (id) {
      var was = rf.firstOnByDate[id], is = now.firstOn[id];
      if (is != null && was != null && is - was >= 86400000 - 1) waits[id] = is;
    });
  }
  return { ready: ready, horizonEndMs: horizonEndMs, shortMin: shortMin, fit: fit, allIn: allIn, atPace: atPace,
    crunch: crunch, waits: waits,
    redFirst: rf ? { mode: rf.mode, safeMin: rf.safeMin, paceMin: rf.paceMin, spareDays: rf.spareDays, red: rf.redIds, shortByDateMin: rf.shortByDateMin } : null,
    dailyLimitChunks: limitChunks, dailyLimitMin: limitChunks * unitMin, freeMinPerDay: freeAvg, windowDays: windowMs / 86400000,
    items: items, shortCount: shortOf(now).length, urgentCount: urgent.length, readyMin: readyOf(now),
    needMin: urgent.reduce(function (sm, w) { return sm + w.needMin; }, 0), suggestLimit: suggest, suggestLimitMin: suggest ? suggest * unitMin : null,
    options: options, limitMax: limitMax,
    /* the study each of the next 14 days holds in this projection: the Week strip shows the plan beyond the three days
       the planner books, instead of empty days before two exams */
    days: now.perDay.slice(0, 14).map(function (x) { return { dayMs: x.dayMs, min: Math.round(x.min) }; }) };
}

/* THE OUTLOOK FITS ITS PROPERTY (Q92). LAST_DEFICIT_TELEMETRY is one script property (9 KB), and one that does not fit
   is not saved at all: the screens keep showing the last forecast, silently (module6 Step 10). What the screens can do
   without goes first -- what "Focus on this" would buy, the later stretches, the levers' steps, the Week strip's
   projected days, the extra choices -- and the forecast itself (ready, shortMin, the first stretch) last.
   Returns a trimmed copy; the run's own value is untouched. */
function _trimDeficitTelemetry(tel, maxLen) {
  var max = maxLen || 8800;
  var out = JSON.parse(JSON.stringify(tel || {}));
  var o = out.outlook;
  var size = function () { return JSON.stringify(out).length; };
  if (size() <= max || !o) return out;
  var steps = [
    function () { (o.crunch || []).forEach(function (g) { (g.items || []).forEach(function (it) { delete it.first; }); }); },
    function () { if (o.crunch) o.crunch = o.crunch.slice(0, 1); },
    function () { (o.crunch || []).forEach(function (g) { g.items = (g.items || []).slice(0, 3); }); },
    function () { delete o.options; },
    function () { delete o.days; },
    function () { if (o.fit) o.fit = o.fit.slice(0, 3); },
    function () { if (o.items) o.items = o.items.slice(0, 4); },
    function () { if (o.atPace) delete o.atPace.ready; },
    function () { delete out.unplacedByTask; }
  ];
  for (var i = 0; i < steps.length && size() > max; i++) steps[i]();
  return out;
}

/* ── WHAT WAS NOT PLACED IS SAID (F-57, P5-4) ────────────────────────────────────────────────────────────
   `_computeDeficitTelemetry` compares demand with slot capacity across the horizon. It cannot see what the
   placer then did: the fair-share quota, the per-task day cap and the day ceiling can leave a task short with
   free slots still on the calendar, and the telemetry said `hasDeficit:false` (measured: the plan story's
   5 h hand-in due in 2 days got 4 of 6 chunks; a three-task crunch got 6 of 14). This counts, for every task
   due inside the materialization horizon, the live blocks it will hold once this plan is applied (earlier
   runs' future blocks that survive, plus this run's), and a task that holds fewer than it still needs is
   reported: `hasDeficit`, the chunks short, the worst task, and a per-task list. Mutates `telemetry`. */
function _reportPlacementShortfall(telemetry, tasks, activeBlocks, newBlocks, deletions, nowMs, horizonMs, policies) {
  var gone = {};
  (deletions || []).forEach(function (d) { if (d && d.blockId) gone[d.blockId] = true; });
  var norm = function (id) { return String(id || '').replace(/[-_]/g, '').toLowerCase(); };
  var held = {};
  (activeBlocks || []).forEach(function (b) {
    if (!b || gone[b.id] || !(b.endMs > nowMs)) return;
    held[norm(b.taskId)] = (held[norm(b.taskId)] || 0) + 1;
  });
  (newBlocks || []).forEach(function (b) { held[norm(b.taskId)] = (held[norm(b.taskId)] || 0) + 1; });
  var short = [], total = 0, worst = null;
  (tasks || []).forEach(function (t) {
    if (!t || !t.id || !t.dueAtMs || t.dueAtMs > horizonMs || t.dueAtMs <= nowMs) return;
    /* Work with no deadline (X3c, D-20): its date is a pace target rolled from now on every run, and what does not
       fit today is placed later. Reporting it "before its deadline" was a false alarm. */
    if (!_hasDeadline(t)) return;
    var need = t.remainingChunks || 0;
    var got = held[norm(t.id)] || 0;
    if (need > got) {
      var row = { taskId: t.id, title: t.title, course: t.course, neededChunks: need, placedChunks: got, shortChunks: need - got };
      short.push(row);
      total += row.shortChunks;
      if (!worst || row.shortChunks > worst.shortChunks) worst = row;
    }
  });
  telemetry.unplacedByTask = short;
  if (!short.length) return telemetry;
  var chunkMin = (policies && policies.CHUNK_DURATION_MIN) || SE_DEFAULTS.CHUNK_DURATION_MIN;
  if (total > (telemetry.deficitChunks || 0)) {
    telemetry.deficitChunks = total;
    telemetry.deficitHours = Math.round(total * chunkMin / 60 * 10) / 10;
    telemetry.affectedTask = worst.title;
  }
  telemetry.hasDeficit = true;
  telemetry.message = 'The next days are full: about ' + Math.max(1, Math.round(total * chunkMin / 60)) + ' h of work due soon did not fit before its date, most for '
    + (worst.course ? worst.course + ': ' : '') + worst.title + '. The app shows what you can move.';
  return telemetry;
}

/**
 * Build per-task flight plan for the WebApp HUD.
 * Each entry includes BurnRate, pacing status, and the "why this block exists" context line.
 *
 * Takes no capacity vector, for the same reason `_checkDeadlineExtensions` does
 * not: nothing in here reads one. Every number it reports is already ON the
 * ranked task -- `legalDays`, `burnRate` and `pacingStatus` were all decided by
 * `_computeBurnRates` -- so a capacity argument here could only ever be a second
 * opinion about figures that have already been settled. Removing it is what
 * makes that visible: the argument list is now the list of things this function
 * actually depends on.
 */
function _buildFlightPlan(rankedTasks, nowMs) {
  var plan = [];

  for (var t = 0; t < rankedTasks.length; t++) {
    var task = rankedTasks[t];
    var isCompleted = (task.pacingStatus === 'completed' || task.completed === true || (task.remainingChunks !== undefined && task.remainingChunks <= 0));

    var daysLeft = Math.max(0, Math.round((task.dueAtMs - nowMs) / (24 * 3600000) * 10) / 10);

    var pacingMessage = '';
    var status = isCompleted ? 'completed' : task.pacingStatus;
    if (isCompleted) {
      pacingMessage = '✓ All ' + (task.totalChunks || task.completedChunks || 0) + ' chunks completed';
    } else if (status === 'on_track') {
      pacingMessage = 'Ahead of schedule · Calm Flow';
    } else if (status === 'crunch') {
      pacingMessage = 'Pacing: ' + task.remainingChunks + ' chunks left · ' + daysLeft + ' days';
    } else if (status === 'infeasible') {
      pacingMessage = '⚠️ ' + task.remainingChunks + ' chunks needed · Only ' + task.legalDays + ' days available';
    }

    var baseFp = (typeof createFlightPlanItem === 'function')
      ? createFlightPlanItem({
          taskId: task.id,
          course: task.course,
          title: task.title,
          burnRate: isCompleted ? 0 : task.burnRate,
          status: status,
          remainingChunks: isCompleted ? 0 : task.remainingChunks,
          /* to the minute, not the tenth of an hour (2026-10-01: Work said "4h 12m" left where Progress said "4 h 10 min":
             0.1 h is 6 minutes, so every screen that prints minutes from this disagreed with the one that counts them) */
          remainingHours: isCompleted ? 0 : ((typeof chunksToHours === 'function')
            ? Math.round(chunksToHours(task.remainingChunks, task) * 60) / 60
            : Math.round(task.remainingChunks * 50) / 60),
          daysLeft: daysLeft
        })
      : {
          taskId: task.id,
          course: task.course,
          title: task.title,
          burnRate: isCompleted ? 0 : task.burnRate,
          status: status
        };

    var extendedItem = Object.assign(baseFp, {
      id: task.id,
      kind: task.kind,
      totalChunks: task.totalChunks,
      completedChunks: (task.completedChunks || 0),
      legalDays: task.legalDays,
      dueAtMs: task.dueAtMs,
      pacingStatus: status,
      pacingMessage: pacingMessage,
      // which tier the day's split served it in (_priorityClass), and whether it is missed work: why it got the time it got
      priorityClass: (typeof task.priorityClass === 'number') ? task.priorityClass : null,
      overdue: task.overdue === true
    });

    plan.push(extendedItem);
  }

  return plan;
}


// ════════════════════════════════════════════════════════════════
// UTILITY FUNCTIONS (all pure, all stateless)
// ════════════════════════════════════════════════════════════════

/** Get the start of the day (midnight) for a given timestamp. */
function _dayStartMs(ms) {
  var d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0).getTime();
}

/**
 * A policy number, where a value of 0 is a value.
 *
 * This used to be `policies.SLEEP_END_MIN || 20`, which reads as "the minute,
 * or 20 if unset" and is not that. 0 is falsy, so every o'clock wake time —
 * 07:00, 06:00, 08:00 — had its minute replaced by 20: a user who set the
 * window to 23:00–07:00 got 23:20–07:20 and was never told. The substituted 20
 * sat in the same slot a real 20 would occupy, so afterwards the chosen value
 * and the invented one were indistinguishable. `||` answers "is this truthy";
 * the question here is "did the user say anything", and only an absent key
 * should get the default.
 */
function _policyNum(policies, key, fallback) {
  if (!policies) return fallback;
  var v = policies[key];
  if (v === undefined || v === null || v === '') return fallback;
  var n = parseInt(v, 10);
  return isNaN(n) ? fallback : n;
}

/** `_policyNum` for a fractional setting (a multiplier): parseInt would read 1.5 as 1. */
function _policyReal(policies, key, fallback) {
  if (!policies) return fallback;
  var v = policies[key];
  if (v === undefined || v === null || v === '') return fallback;
  var n = Number(v);
  return isFinite(n) ? n : fallback;
}

/**
 * The sleep boundary the registry declares, in minutes past midnight.
 *
 * The window is a setting, so the engine must not carry its own copy of where
 * it sits — a second copy is a copy that drifts, and the settings screen would
 * then show a boundary the planner ignores. This is reached only when no value
 * is stored, and degrades to the shipped default when the registry is out of
 * scope (the pure-function tests exercise this module on its own).
 */
function _sleepBoundaryDefault(registryKey, hour, min) {
  try {
    if (typeof _lookupParam !== 'function') return hour * 60 + min;
    var spec = _lookupParam(registryKey);
    var m = (spec && typeof spec.def === 'string') ? spec.def.match(/^(\d{1,2}):(\d{2})$/) : null;
    if (!m) return hour * 60 + min;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  } catch (e) {
    return hour * 60 + min;
  }
}

/** Check if a timestamp falls within the user's sleep window. */
function _isInSleepWindow(ms, policies) {
  var d = new Date(ms);
  var timeVal = d.getHours() * 60 + d.getMinutes();

  var startDefault = _sleepBoundaryDefault('SLEEP_START', 23, 20);
  var endDefault = _sleepBoundaryDefault('SLEEP_END', 7, 20);
  var sleepStart = _policyNum(policies, 'SLEEP_START_HOUR', Math.floor(startDefault / 60)) * 60
                 + _policyNum(policies, 'SLEEP_START_MIN', startDefault % 60);
  var sleepEnd = _policyNum(policies, 'SLEEP_END_HOUR', Math.floor(endDefault / 60)) * 60
               + _policyNum(policies, 'SLEEP_END_MIN', endDefault % 60);

  /* ── COGNITIVE WIND-DOWN BUFFER ─────────────────────────────────────────────
     Study may not run up to the moment of sleep. With sleep at 23:20 and no
     buffer, an 08:00 lecture whose morning whitespace was already full
     reverse-searched into 22:35–23:15 — a pre-read ending five minutes before
     bed, which is the opposite of what this window exists to protect.

     The buffer is folded into the window's START rather than added as a third
     boundary: "in the sleep window" now means "inside the wind-down or the sleep
     that follows it". Every existing caller — the slot search's candidate filter,
     its end-of-block check, and the satellite placer in slots.js — inherits the
     rule with no change, and there stays ONE definition of the boundary instead
     of several that can drift apart.

     `_policyNum` means a stored policy can override it; the default is the
     engine's own. */
  var windDownMin = _policyNum(policies, 'WIND_DOWN_BUFFER_MIN', SE_DEFAULTS.WIND_DOWN_BUFFER_MIN);
  sleepStart -= windDownMin;
  /* A start near midnight must not go negative or the wrap test below reads the
     buffer as spanning the whole day. */
  if (sleepStart < 0) sleepStart += 1440;

  // A window that opens exactly when it closes protects nothing. Read as "no
  // sleep window" rather than as a window covering the whole day — the latter
  // would silently stop the planner from placing anything at all.
  if (sleepStart === sleepEnd) return false;

  // Sleep normally wraps around midnight. A window that does not (01:00–06:00)
  // is a legitimate choice, and is read on its own terms rather than assumed.
  if (sleepStart > sleepEnd) {
    return timeVal >= sleepStart || timeVal < sleepEnd;
  }
  return timeVal >= sleepStart && timeVal < sleepEnd;
}

/* ── TITLES FOLLOW THE PLAN, ACROSS RUNS (F-29, P5-4; numbers dropped 2026-09-28) ──────────────────────────────
   A block's title says what the time is for and, for an exam, which phase of the run-up it is in. The phase follows
   the block's place in the task's plan: every live block of a task -- this run's and the earlier runs' that survive
   it, at the positions compaction is moving them to -- is taken in time order from the work already done, each
   counting the chunks it holds (_blockSpan). A new block takes its title; an existing one whose title should read
   differently comes back as a `renumbered` update (a re-title, skipped when the student edited the event after we
   last wrote it). The "(n/N)" part numbers are gone from the titles: progress is the checklist and the time studied
   (Q4, the student), and a slice number repeated whenever progress was not counted in slices. A title still carrying
   one is ours from before and is re-titled; an ownerless block, a finished one (a reflection prefix) and one that is
   not ours are left alone. Pure: returns the updates. */
function _restampAcrossRuns(activeBlocks, newBlocks, tasks, deletions, moves, nowMs, policies) {
  var gone = {}, movedTo = {};
  (deletions || []).forEach(function (d) { if (d && d.blockId) gone[d.blockId] = true; });
  (moves || []).forEach(function (m) { if (m && m.blockId) movedTo[m.blockId] = m.newStartMs; });
  var norm = function (id) { return String(id || '').replace(/[-_]/g, '').toLowerCase(); };
  // the app's own study and catch-up blocks (a catch-up title now says what it is for, 2026-09-28)
  var ours = /^(?:🎯\s*(?:Exam|Deep Work)|🫐\s*Catch-Up)\b/u;
  var updates = [];
  (tasks || []).forEach(function (task) {
    if (!task || !task.id) return;
    var tid = norm(task.id);
    var live = [];
    (activeBlocks || []).forEach(function (b) {
      if (!b || gone[b.id] || !_blockHasOwner(b) || norm(b.taskId) !== tid) return;
      if (b.endMs <= nowMs) return;
      live.push({ existing: b, startMs: movedTo[b.id] != null ? movedTo[b.id] : b.startMs });
    });
    (newBlocks || []).forEach(function (b) { if (norm(b.taskId) === tid) live.push({ fresh: b, startMs: b.startMs }); });
    if (!live.length) return;
    live.sort(function (a, b) { return a.startMs - b.startMs; });
    var at = (task.completedChunks || 0) + 1;
    live.forEach(function (item) {
      var b = item.fresh || item.existing;
      var title = _getBlockTitlePrefix(task, Math.floor(at));
      at += Math.max(1, _blockSpanFor(b, task, policies));
      if (item.fresh) { item.fresh.title = title; return; }
      var old = item.existing.title || '';
      if (old === title || !ours.test(old)) return;
      updates.push({
        blockId: item.existing.id,
        taskId: item.existing.taskId,
        newStatus: 'renumbered',
        title: title,
        oldTitle: old,
        lastKnownUpdated: item.existing.lastKnownUpdated
      });
    });
  });
  return updates;
}

/** Generate the block title prefix with exam scaffolding labels. */
/* `place` is where the block starts in its task's plan (1 = the first chunk of the work): it decides the exam phase.
   No number is shown (2026-09-28). */
function _getBlockTitlePrefix(task, place) {
  var totalChunks = task.totalChunks || 1;
  var progress = place / totalChunks;
  var coursePrefix = task.course ? (task.course + ': ') : '';

  if (isExamTask(task)) {
    var phase;
    if (progress <= 0.20) {
      phase = 'Concept Synthesis';
    } else if (progress <= 0.65) {
      phase = 'Problem Sets';
    } else {
      phase = 'Gamla Tentor';
    }
    return '🎯 Exam [' + phase + '] · ' + coursePrefix + task.title;
  }

  /* Catch-up debt, placed by this engine rather than by a second loop.
   *
   * The title is NOT free-form. "Catch-Up" is the string three existing readers
   * already key on -- the in-place refresh pass and `evictCollidedCatchupBlocks`
   * in module5b_debt.js (both `/Catch-Up|DEBT CATCH-UP/i`) and the cockpit's
   * debt surfaces. A debt block placed by the engine is still a debt block to
   * everything downstream, so the shape it is recognised by has to survive the
   * move. The course label is the one the debt record names; only a legacy
   * "General Recovery" block has no course, and "General" is the honest label
   * for one -- see the refresh pass for why nothing here guesses a course.
   *
   * No part number: a catch-up block is not chunk N of a tracked sequence, and
   * `(3/7)` on one would claim a progress the debt model does not keep. */
  if (task.kind === 'catchup') {
    /* Never ambiguous on the calendar (2026-09-28): the course, and what it is for when the debt says so
       ("🫐 Catch-Up · AI: missed lecture"). The "🫐 Catch-Up" head is what every reader keys on (isCatchUpBlockTitle). */
    return '🫐 Catch-Up · ' + (task.course || 'General') + (task.what ? ': ' + task.what : ' Recovery');
  }

  return '🎯 Deep Work · ' + coursePrefix + task.title;
}

/** Get the appropriate calendar color for a block. */
function _getBlockColor(task) {
  /* The kind's colour (KIND_CALENDAR_COLOR, rules.js; Era 3 E5): an exam run-up block, a catch-up block, or an
     ordinary study block. The fallbacks are the table's own values for the day a test `require`s this file alone
     and rules.js was never loaded. */
  var k = (typeof KIND_CALENDAR_COLOR !== 'undefined') ? KIND_CALENDAR_COLOR : { examprep: '3', catchup: '5', study: '7' };
  if (isExamTask(task)) return k.examprep;
  if (task.kind === 'catchup') return k.catchup;
  return k.study;
}


/**
 * One hour of the day window, resolved the way every other reader resolves it.
 *
 * The caller's bag first, then the registry, then the constant `rules.js`
 * declares. That order is the one `slots.js`, `module4_whitespace.js` and
 * `module5b_debt.js` already use, and the bag comes first because a resolved
 * bag is the only thing that can carry a value a caller overrode.
 *
 * The third position is not a second declaration of the number: under Apps
 * Script the identifier IS the declared constant, and under Node -- where a
 * test `require`s this file alone and `rules.js` was never loaded -- `typeof`
 * on an undeclared name is the only safe way to ask, and the literal behind
 * the `:` is what three sibling files already pass in the same place.
 */
function _dayWindowHour(policies, key, compiledDefault) {
  if (policies && typeof policies[key] === 'number' && isFinite(policies[key])) {
    return policies[key];
  }
  if (typeof resolveBoundaryParam === 'function') {
    return resolveBoundaryParam(key, compiledDefault);
  }
  return compiledDefault;
}

/* THE DAY'S OWN WINDOW, ONE DEFINITION (Q128): when study may start on a day, when the day's own time ends, and where
   the pressure evening ends, from the day-window settings narrowed to the waking hours. buildCapacityVector plans in
   it and the focus day (focus_day.js) shapes it; it was a block inside buildCapacityVector.
   @return {{dayMs, isWeekend, startHour, endHour, startMs, endMs, eveningEndMs, noWindow, wake}} */
function dayWindowFor(dayMs, policies) {
  var dayDate = new Date(dayMs);
  var isWeekend = (dayDate.getDay() === 0 || dayDate.getDay() === 6);

  /* Define schedulable window.
   *
   * These were `isWeekend ? 12 : 8` and `17`, with comments naming the
   * settings they were standing in for -- so the engine that decides where
   * every study block goes read none of the four day-window knobs. Measured
   * with `_probe_day_window_reaches_engine.js`: with `daytime_end` at 21:00
   * this still ended the day at 17:00; with `weekend_start` at 09:00 it still
   * began at 12:00; and with the wake time at 09:00 it still offered an hour
   * of capacity inside the sleep window. At the shipped defaults the three
   * literals equal the registry defaults (0/3 drift), which is why nothing
   * looked wrong and why reading the registry changes no existing plan. */
  var startHour = isWeekend
    ? _dayWindowHour(policies, 'WEEKEND_START_HOUR',
        (typeof WEEKEND_START_HOUR !== 'undefined' ? WEEKEND_START_HOUR : 12))
    : _dayWindowHour(policies, 'DAYTIME_START_HOUR',
        (typeof DAYTIME_START_HOUR !== 'undefined' ? DAYTIME_START_HOUR : 8));
  /* `DAYTIME_END_HOUR`, not `EVENING_END_HOUR`: the evening cap is the
   * triage extension `getFreeIntervalsForDay` only honours when a caller
   * asks for it, and a capacity vector is computed before anything has
   * been triaged. Reporting the evening cap as ordinary capacity would
   * promise hours the placer will not use. */
  var endHour = _dayWindowHour(policies, 'DAYTIME_END_HOUR',
    (typeof DAYTIME_END_HOUR !== 'undefined' ? DAYTIME_END_HOUR : 17));

  /* The day window narrows the waking window; it may never widen it. The
   * same clamp `getFreeIntervalsForDay` applies, for the same reason:
   * `validateWakeWindowConsistency` refuses to STORE a boundary inside the
   * sleep window, but a value stored before that guard existed -- or left
   * behind when the sleep window later moved -- is still on disk, and this
   * is the function every block placement draws from. Only applied when the
   * waking window is a single stretch, because when sleep is mid-day the
   * waking hours wrap and a one-day clamp would be wrong. */
  var wake = (typeof resolveWakeBounds === 'function') ? resolveWakeBounds(policies) : null;
  if (wake && wake.enforced && wake.contiguous) {
    var wakeHour = wake.wakeMin / 60;
    var bedHour = wake.bedMin / 60;
    if (startHour < wakeHour) startHour = wakeHour;
    if (endHour > bedHour) endHour = bedHour;
  }

  /* THE EVENING, FOR PRESSURE ONLY (W2): its end, never into the sleep window (buildCapacityVector keeps its time
     apart from the day's). */
  var eveEndHour = _dayWindowHour(policies, 'EVENING_END_HOUR', (typeof EVENING_END_HOUR !== 'undefined' ? EVENING_END_HOUR : 22));
  if (wake && wake.enforced && wake.contiguous && eveEndHour > wake.bedMin / 60) eveEndHour = wake.bedMin / 60;
  var startMs = dayMs + startHour * 3600000, endMs = dayMs + endHour * 3600000;
  return { dayMs: dayMs, isWeekend: isWeekend, startHour: startHour, endHour: endHour, startMs: startMs, endMs: endMs,
    eveningEndMs: dayMs + eveEndHour * 3600000, noWindow: !(endMs > startMs), wake: wake };
}

// ════════════════════════════════════════════════════════════════
// CAPACITY VECTOR BUILDER (pure function)
// ════════════════════════════════════════════════════════════════

/**
 * buildCapacityVector — Pure function that computes the 14-day K(d) capacity vector.
 *
 * @param {Array} allEvents - All calendar events in the planning horizon: [{startMs, endMs, title, isStudyBlock}]
 * @param {number} nowMs - Current time
 * @param {number} horizonDays - How many days to look ahead (default 14)
 * @param {Object} policies - Scheduling policies
 * @returns {Array} Per-day capacity: [{dayMs, totalWhitespaceMin, anchorDeductionMin, lectureCount, freeIntervals}]
 */
function buildCapacityVector(allEvents, nowMs, horizonDays, policies) {
  /* Defaults sit UNDER whatever the caller passed, which `policies || SE_DEFAULTS`
     did not do. An empty bag `{}` is truthy, so the `||` never fired and every
     field read below came back `undefined` -- `gapMin >= policies.MIN_USABLE_
     CHUNK_MIN` then compared against `undefined`, went NaN, tested false, and
     dropped EVERY free interval. A caller passing `{}` got a zero-capacity
     horizon rather than a defaulted one, and a caller passing a PARTIAL bag hit
     the same thing for every field it omitted. Production passes a
     fully-populated bag, so this stayed invisible; any caller that did not was
     silently scheduled against an empty calendar.

     `_mergePolicies` rather than `Object.assign({}, SE_DEFAULTS, policies)`:
     Object.assign copies an explicit `undefined` straight over the default, so
     `{MIN_USABLE_CHUNK_MIN: undefined}` would still land on undefined. It skips
     undefined/null and keeps a stored `false` or `0`, which is a decision. */
  policies = _mergePolicies(policies);
  horizonDays = horizonDays || policies.PLANNING_HORIZON_DAYS || SE_DEFAULTS.PLANNING_HORIZON_DAYS;
  var todayMs = _dayStartMs(nowMs);
  var result = [];
  var capTravelMs = _policyNum(policies, 'TRAVEL_BUFFER_MIN', SE_DEFAULTS.TRAVEL_BUFFER_MIN) * 60000;
  var capPostMs = Math.max(capTravelMs, _policyNum(policies, 'POST_BUFFER_MIN', 0) * 60000);
  var capBreakMs = _policyNum(policies, 'BREAK_DURATION_MIN', SE_DEFAULTS.BREAK_DURATION_MIN) * 60000;
  /* A gap counts only if a block fits in it (F-30): the shortest chunk any course is set to, never under
     MIN_USABLE_CHUNK_MIN. At the shipped 50 min chunk a 45 min gap was capacity the placer could not use. */
  var capShortestChunk = _policyNum(policies, 'CHUNK_DURATION_MIN', SE_DEFAULTS.CHUNK_DURATION_MIN);
  if (policies.coursePolicies) {
    for (var cpk in policies.coursePolicies) {
      if (!Object.prototype.hasOwnProperty.call(policies.coursePolicies, cpk)) continue;
      var cpChunk = parseInt(policies.coursePolicies[cpk] && policies.coursePolicies[cpk].chunkDurationMin, 10);
      if (cpChunk > 0 && cpChunk < capShortestChunk) capShortestChunk = cpChunk;
    }
  }
  var capMinUsable = Math.max(policies.MIN_USABLE_CHUNK_MIN, capShortestChunk);

  /* a title's answer is worked out once per call, not once per day it is looked at: every day walks every event, and
     the classifier behind isExamTitle was 577 ms of a 1.4 s replan (2026-10-12) */
  var examByTitle = Object.create(null);
  for (var d = 0; d < horizonDays; d++) {
    /* Calendar-aware day stepping. This was `todayMs + d * 24 * 3600000`, which
       assumes every day is exactly 24 hours long -- and twice a year it is not.
       Anchoring once and adding flat milliseconds walks the whole horizon off
       local midnight from the first transition onward. Measured across the
       2026-10-25 fall-back: 9 of the 16 capacity days began at 23:00 the
       previous evening rather than at midnight, one calendar day was visited
       twice, and every placement after the transition landed an hour outside
       its configured day window -- a Sunday block at 11:00 where the weekend
       window opens at 12:00, and a Monday that took 11:00 where every Monday
       before the transition took 10:00. The drift is cumulative and persists
       for the rest of the term, and Europe/Stockholm is the declared timezone,
       so this is live roughly seven months of the year.
       `setDate` walks real calendar days and lets the Date object absorb the
       offset change, which is the idiom already used in rules.js. Deliberately re-derived per iteration from
       `todayMs` rather than carried in a cursor: the `noWindow` branch below
       `continue`s, and a cursor advanced at the foot of the loop would skip a
       day every time it fired. */
    var dayDate = new Date(todayMs);
    dayDate.setDate(dayDate.getDate() + d);
    dayDate.setHours(0, 0, 0, 0);
    var dayMs = dayDate.getTime();
    /* The day's window and the waking-hours clamp: dayWindowFor, the one definition (Q128; the focus day shapes the same
       window the planner fills). */
    var win = dayWindowFor(dayMs, policies);
    var isWeekend = win.isWeekend;
    var startHour = win.startHour;
    var endHour = win.endHour;
    var wake = win.wake;
    var windowStartMs = win.startMs;
    var windowEndMs = win.endMs;

    /* Two knobs that are each legal alone can contradict each other:
     * `weekend_start` 12:00 with `daytime_end` 10:00 is storable, because
     * `validateWakeWindowConsistency` compares the day window against the
     * SLEEP window and never the day keys against each other. While the
     * literals above were 12 and 17 that could not matter. Swapping the
     * endpoints or clamping one to the other would invent capacity nobody
     * asked for, so the day is reported with no window -- and says so, so a
     * reader is not left to guess why the day is empty. */
    if (windowEndMs <= windowStartMs) {
      result.push({
        dayMs: dayMs,
        dayIndex: d,
        isWeekend: isWeekend,
        totalWhitespaceMin: 0,
        anchorDeductionMin: 0,
        effectiveCapacityMin: 0,
        lectureCount: 0,
        freeIntervals: [],
        noWindow: true,
        windowStartHour: startHour,
        windowEndHour: endHour
      });
      continue;
    }

    /* Collect busy windows for this day, each with the gap placement keeps around it (F-30, P5-4): the
       travel buffer before an event and the larger of it and the post-lecture buffer after, the break around a
       study block. Counted capacity is then what the placer can actually use -- it used to count the minutes
       flush against a lecture that placeChunk will never fill, and the burn rate planned on them. */
    var busySlots = [];
    var lectureCount = 0;
    // the grace before an exam sitting holds for ALL study, not only that exam's (the student, 2026-09-27)
    var graceMs = _policyNum(policies, 'EXAM_QUIET_BUFFER_MIN', SE_DEFAULTS.EXAM_QUIET_BUFFER_MIN) * 60000;
    var isSitting = function (ev) {
      if (!ev || ev.isStudyBlock) return false;
      var t = String(ev.title || '');
      if (/^[🎯🫐📖🔁]/u.test(t)) return false;
      if (/^\[EXAM\]/i.test(t)) return true;
      if (!(t in examByTitle)) examByTitle[t] = typeof isExamTitle === 'function' && isExamTitle(t);
      return examByTitle[t];
    };
    for (var e = 0; e < allEvents.length; e++) {
      var ev = allEvents[e];
      /* the midday reset (focus_day.js) is the day's own rest: no travel buffer around it, and it is not a class */
      var routine = !!ev.focusDay;
      var padPre = routine ? 0 : ev.isStudyBlock ? capBreakMs : (isSitting(ev) ? Math.max(capTravelMs, graceMs) : capTravelMs);
      var padPost = routine ? 0 : ev.isStudyBlock ? capBreakMs : capPostMs;
      if (ev.endMs + padPost <= windowStartMs || ev.startMs - padPre >= windowEndMs) continue;
      busySlots.push({
        startMs: Math.max(ev.startMs - padPre, windowStartMs),
        endMs: Math.min(ev.endMs + padPost, windowEndMs)
      });
      if (!routine && !ev.isStudyBlock && ev.endMs > windowStartMs && ev.startMs < windowEndMs) lectureCount++;
    }

    // Sort busy slots and compute free intervals
    busySlots.sort(function(a, b) { return a.startMs - b.startMs; });

    var freeIntervals = [];
    var cursor = windowStartMs;

    // If it's today, don't schedule before now
    if (d === 0 && nowMs > cursor) cursor = nowMs;

    for (var bs = 0; bs < busySlots.length; bs++) {
      if (busySlots[bs].startMs > cursor) {
        var gapMin = Math.round((busySlots[bs].startMs - cursor) / 60000);
        if (gapMin >= capMinUsable) {
          freeIntervals.push({
            startMs: cursor,
            endMs: busySlots[bs].startMs,
            durationMin: gapMin
          });
        }
      }
      if (busySlots[bs].endMs > cursor) cursor = busySlots[bs].endMs;
    }

    // Trailing gap after last event
    if (cursor < windowEndMs) {
      var trailingMin = Math.round((windowEndMs - cursor) / 60000);
      if (trailingMin >= capMinUsable) {
        freeIntervals.push({
          startMs: cursor,
          endMs: windowEndMs,
          durationMin: trailingMin
        });
      }
    }

    var totalWhitespaceMin = 0;
    for (var fi = 0; fi < freeIntervals.length; fi++) {
      totalWhitespaceMin += freeIntervals[fi].durationMin;
    }

    // Far-horizon anchor deduction: ANCHOR_DEDUCTION_MIN_PER_LECTURE per lecture, from ANCHOR_DEDUCTION_START_DAY on
    var anchorDeductionMin = 0;
    if (d >= _policyNum(policies, 'ANCHOR_DEDUCTION_START_DAY', SE_DEFAULTS.ANCHOR_DEDUCTION_START_DAY)) {
      anchorDeductionMin = lectureCount * policies.ANCHOR_DEDUCTION_MIN_PER_LECTURE;
    }

    /* THE EVENING, FOR PRESSURE ONLY (W2). "Preferred day ends" says whitespace after it "is only used under pressure",
       and "Absolute latest end" is the hard ceiling -- but nothing offered those hours, so a week 143 h short left
       every free evening empty. The evening's free gaps (the same buffers, never past the absolute end, never into the
       sleep window: the slot finder also refuses the wind-down) are kept apart from the day's: they are not counted
       as capacity for pacing, and the placer offers them only when the day's normal time is used up and the work is
       under pressure (_materializeNewBlocks). */
    var eveningIntervals = [];
    var eveStartMs = Math.max(windowEndMs, windowStartMs), eveEndMs = win.eveningEndMs;
    if (d === 0 && nowMs > eveStartMs) eveStartMs = nowMs;
    if (eveEndMs > eveStartMs) {
      var eveBusy = [];
      for (var ee = 0; ee < allEvents.length; ee++) {
        var eev = allEvents[ee];
        var ePre = eev.focusDay ? 0 : eev.isStudyBlock ? capBreakMs : capTravelMs, ePost = eev.focusDay ? 0 : eev.isStudyBlock ? capBreakMs : capPostMs;
        if (eev.endMs + ePost <= eveStartMs || eev.startMs - ePre >= eveEndMs) continue;
        eveBusy.push({ startMs: Math.max(eev.startMs - ePre, eveStartMs), endMs: Math.min(eev.endMs + ePost, eveEndMs) });
      }
      eveBusy.sort(function (a, b) { return a.startMs - b.startMs; });
      var eCur = eveStartMs;
      for (var eb2 = 0; eb2 <= eveBusy.length; eb2++) {
        var eNext = eb2 < eveBusy.length ? eveBusy[eb2].startMs : eveEndMs;
        var eGap = Math.round((eNext - eCur) / 60000);
        if (eGap >= capMinUsable) eveningIntervals.push({ startMs: eCur, endMs: eNext, durationMin: eGap, evening: true });
        if (eb2 < eveBusy.length && eveBusy[eb2].endMs > eCur) eCur = eveBusy[eb2].endMs;
      }
    }

    result.push({
      dayMs: dayMs,
      dayIndex: d,
      isWeekend: isWeekend,
      totalWhitespaceMin: totalWhitespaceMin,
      anchorDeductionMin: anchorDeductionMin,
      effectiveCapacityMin: Math.max(0, totalWhitespaceMin - anchorDeductionMin),
      lectureCount: lectureCount,
      freeIntervals: freeIntervals,
      eveningIntervals: eveningIntervals,
      // where the day's own time ends and the pressure evening begins (_offerReleasedSpans puts a span on its side)
      dayWindowEndMs: windowEndMs,
      // the day's window and the evening's end: time given back to the placer is clipped to them (_windowParts, Q103)
      dayWindowStartMs: windowStartMs,
      eveningEndMs: Math.max(windowEndMs, eveEndMs)
    });
  }

  return result;
}

/* A RELEASED BLOCK'S OWN TIME IS OFFERED BACK, EXACTLY (2026-09-28, measured: from 20:00 a second run deleted the
   evening's squeezed block, F-25 red every evening). A re-plan releases the untouched future and rebuilds the capacity
   vector without those blocks; a gap only counts there when a whole chunk fits (F-30). Run 1 squeezed a 45-minute block
   into an evening gap that was 55 minutes before its own earlier block was placed; run 2 measured that gap as 48
   minutes, dropped it, and the released block had nowhere to go. Each released block's span, where nothing else now
   stands, is put back on its side of the day (the day's time or the pressure evening) as a SHORT interval: the placer's
   squeeze can use it again, and it is not counted as capacity for pacing (totalWhitespaceMin is untouched). */
/* WHERE A DAY'S TIME MAY BE GIVEN BACK (Q103, 2026-10-09, the student: "it is setting above 12 o'clock on saturday ...
   check sunday, it is even more ridiculous"). A released block's own time (_offerReleasedSpans) and a freed block's
   (_reopenFreedIntervals) went back to the placer whole, wherever it lay. Blocks placed under All-in (a day from waking to
   the latest end) were released when the student chose Push, and their times came back as free time: the earliest-first
   placer then kept Sunday and Monday starting at 07:35 and Saturday at 11:45, on a weekend whose window opens at 12:00
   ("Weekend starts") and weekdays that open at 08:00. Each run gave the same time back again, so the plan never left
   All-in's hours. A span is now cut to the day's own window (day time) and the pressure evening (evening time); the rest
   of it is not offered. A day built by hand, with no window on it, is passed through as before. */
function _windowParts(day, s, e) {
  if (!day || typeof day.dayWindowStartMs !== 'number' || typeof day.dayWindowEndMs !== 'number') {
    return { day: { startMs: s, endMs: e }, eve: null, unclipped: true };
  }
  var eveEnd = typeof day.eveningEndMs === 'number' ? day.eveningEndMs : day.dayWindowEndMs;
  var ds = Math.max(s, day.dayWindowStartMs), de = Math.min(e, day.dayWindowEndMs);
  var es = Math.max(s, day.dayWindowEndMs), ee = Math.min(e, eveEnd);
  return { day: de > ds ? { startMs: ds, endMs: de } : null, eve: ee > es ? { startMs: es, endMs: ee } : null };
}

function _offerReleasedSpans(capacity, existingBlocks, doomedBlockIds, remainingEvents, policies) {
  if (!capacity || !capacity.length) return capacity;
  var floorMin = _policyNum(policies, 'CHUNK_MIN_BOUND', SE_DEFAULTS.CHUNK_MIN_BOUND);
  var spans = (existingBlocks || []).filter(function (b) {
    return b && doomedBlockIds[b.id] && b.endMs > b.startMs && (b.endMs - b.startMs) / 60000 >= floorMin;
  });
  if (!spans.length) return capacity;
  var covered = function (list, s, e) { return (list || []).some(function (iv) { return iv.startMs <= s && iv.endMs >= e; }); };
  var clash = function (s, e) { return (remainingEvents || []).some(function (ev) { return ev && ev.startMs < e && ev.endMs > s; }); };
  return capacity.map(function (day) {
    var dayEnd = day.dayMs + 86400000;
    var mine = spans.filter(function (b) { return b.startMs >= day.dayMs && b.startMs < dayEnd; });
    if (!mine.length) return day;
    var free = (day.freeIntervals || []).slice(), eve = (day.eveningIntervals || []).slice();
    mine.forEach(function (b) {
      // only the part of it inside the day's window or the pressure evening (Q103)
      var wp = _windowParts(day, b.startMs, b.endMs);
      var offer = function (sp, evening) {
        if (!sp || (sp.endMs - sp.startMs) / 60000 < floorMin) return;
        if (covered(free, sp.startMs, sp.endMs) || covered(eve, sp.startMs, sp.endMs) || clash(sp.startMs, sp.endMs)) return;
        var iv = { startMs: sp.startMs, endMs: sp.endMs, durationMin: Math.round((sp.endMs - sp.startMs) / 60000), short: true };
        if (evening) { iv.evening = true; eve.push(iv); } else free.push(iv);
      };
      if (wp.unclipped) { offer(wp.day, !!(day.dayWindowEndMs && b.startMs >= day.dayWindowEndMs)); return; }
      offer(wp.day, false);
      offer(wp.eve, true);
    });
    free.sort(function (a, b) { return a.startMs - b.startMs; });
    eve.sort(function (a, b) { return a.startMs - b.startMs; });
    return Object.assign({}, day, { freeIntervals: free, eveningIntervals: eve });
  });
}


// ── Module exports for Node.js testing ──
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    computeSchedule: computeSchedule,
    buildCapacityVector: buildCapacityVector,
    SE_DEFAULTS: SE_DEFAULTS,
    EXAM_WAVE_DEFAULTS: EXAM_WAVE_DEFAULTS,
    isExamTask: isExamTask,
    taskGetsDeadlineRunup: taskGetsDeadlineRunup,
    detectExamDensity: detectExamDensity,
    applyDynamicHorizon: applyDynamicHorizon,
    _computeBurnRates: _computeBurnRates,
    _reconcileExistingBlocks: _reconcileExistingBlocks,
    _compactExistingBlocks: _compactExistingBlocks,
    _checkDeadlineExtensions: _checkDeadlineExtensions,
    _materializeNewBlocks: _materializeNewBlocks,
    /* Exported for the compaction probe, which has to ask the placer a question
       the integration path cannot pose: whether the sleep guard refuses a slot
       it is HANDED. `buildCapacityVector` never offers minutes inside the
       wind-down, so no end-to-end fixture can tell a working guard from a
       deleted one -- the same class of non-discriminating test this file's
       `_reopenFreedIntervals` note warns about. */
    _findBestSlot: _findBestSlot,
    _fairShareQuotas: _fairShareQuotas,
    _computeDeficitTelemetry: _computeDeficitTelemetry,
    _trimDeficitTelemetry: _trimDeficitTelemetry,
    _carveTombstones: _carveTombstones,
    _dayChunkCapacity: _dayChunkCapacity,
    _buildFlightPlan: _buildFlightPlan,
    _isInSleepWindow: _isInSleepWindow,
    _policyNum: _policyNum,
    _policyFlag: _policyFlag,
    _examWaveNum: _examWaveNum,
    _mergePolicies: _mergePolicies,
    _rhythmFor: _rhythmFor,
    _dayStartMs: _dayStartMs,
    _getBlockTitlePrefix: _getBlockTitlePrefix
  };
}
