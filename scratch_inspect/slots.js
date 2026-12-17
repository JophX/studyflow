/* ============================================================
   SLOTS.GS — COLLISION DETECTION & PLACEMENT
   ============================================================ */

var FREE_SLOT_SEARCH_WINDOW_HOURS = 6;

var PREFERRED_CLOCK_MINUTES = [0, 15, 30, 45, 5, 10, 20, 25, 35, 40, 50, 55];

function getBusyWindows(calendar, windowStart, windowEnd, opts) {
  opts = opts || {};
  var excludeEventIds = opts.excludeEventIds || [];
  var clusterHoursByEventId = opts.precedingClusterHoursByEventId || {};

  // a lecture the student chose to skip is free time (skippedLectureIdSet, assignment_state.js)
  var skippedLec = (typeof skippedLectureIdSet === 'function') ? skippedLectureIdSet() : {};
  var rawEvents = calendar.getEvents(windowStart, windowEnd).filter(function (e) {
    if (excludeEventIds.indexOf(e.getId()) !== -1) return false;
    if (skippedLec[e.getId()]) return false;
    var title = e.getTitle() || "";
    // Provisional runway reservations (📌 Reserve) are non-binding visual markers; they never block real scheduling
    if (/^📌\s*Reserve:/i.test(title) || /Provisional Runway Reservation/i.test(e.getDescription() || "")) {
      return false;
    }
    if (!e.isAllDayEvent()) return true;
    var cleanTitle = title.replace(/^\[TEST-[^\]]+\]\s*/i, "");
    return (typeof BLOCKING_ALLDAY_TITLE_PATTERN !== 'undefined') && BLOCKING_ALLDAY_TITLE_PATTERN.test(cleanTitle);
  });

  var windows = rawEvents.map(function (e) {
    if (e.isAllDayEvent()) {
      return {
        start: e.getStartTime().getTime(),
        end: e.getEndTime().getTime(),
        _type: "BLOCKING_ALLDAY",
        _eventId: e.getId(),
        _title: e.getTitle() || "",
        _rawStart: e.getStartTime().getTime(),
        _rawEnd: e.getEndTime().getTime()
      };
    }

    var start = e.getStartTime().getTime();
    var end = e.getEndTime().getTime();
    var context = { precedingClusterHours: clusterHoursByEventId[e.getId()] || 0 };
    var profile = getEventProfile(e, context);

    return {
      start: start - profile.preBufferMin * 60000,
      end: end + profile.postBufferMin * 60000,
      _type: profile.type,
      _eventId: e.getId(),
      _title: e.getTitle() || "",
      _rawStart: start,
      _rawEnd: end
    };
  });

  /* A paused day (pause_today) is busy from the moment of the pause to midnight (reversible.js). */
  if (typeof pausedWindowsBetween === 'function') {
    windows = windows.concat(pausedWindowsBetween(windowStart.getTime(), windowEnd.getTime()));
  }

  return windows.sort(function (a, b) { return a.start - b.start; });
}

/**
 * Determines whether a busy window represents a meaningful anchor
 * (e.g. lecture, exam, deep work, appointment) that exerts anchor gravity,
 * ignoring trivial background HUD cards, fatigue notes, and debt adjustment banners.
 */
function isMeaningfulAnchor(busy) {
  if (!busy) return false;
  if (busy._type === "BLOCKING_ALLDAY") return true;
  var title = busy._title || (typeof busy.getTitle === 'function' ? busy.getTitle() : "");
  var t = (title || "").replace(/^\[SIM\]\s*/i, "").replace(/^\[TEST-[^\]]+\]\s*/i, "").trim();
  // Exclude system HUD, fatigue banners, debt adjustment banners
  if (/^(?:📋|🔋|🍌\s*Debt:|🚨|🏖️|🟡|📝\s*\d+\s*session)/i.test(t)) return false;
  // Exclude soft study blocks (these are movable soft runs, not rigid anchors)
  if ((typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(t)) || /📌\s*Reserve/i.test(t)) return false;
  return true;
}

/**
 * The chunk and break to pack with, when the caller did not say.
 *
 * "Focus chunk" and "Break between chunks" are settings. `packBatchIntoInterval`
 * and `getBatchFootprint` used to answer 50/10 from a literal, so the footprint
 * the placer measured and the blocks it placed were sized by a compiled pair
 * while the settings screen, the Inspector and the plan explainer all reported
 * the user's. `pomodoroRhythmFor` (module4_chunker.js) is the one resolver for
 * that pair — per course, then the global, then the shipped defaults — and this
 * defers to it for the same reason the chunker does: two implementations are two
 * answers.
 *
 * An explicit `opts.workMin`/`opts.breakMin` still wins, field by field, so a
 * caller that has already resolved the rhythm pays for no lookup and a caller
 * that passes only one of the two keeps the other resolved rather than mixed.
 *
 * @param {{workMin:(number|undefined), breakMin:(number|undefined), course:(string|undefined)}=} opts
 * @returns {{workMin:number, breakMin:number}}
 */
function _slotRhythm(opts) {
  opts = opts || {};
  var r = null;
  if (typeof opts.workMin === 'number' && typeof opts.breakMin === 'number') {
    return { workMin: opts.workMin, breakMin: opts.breakMin };
  }
  if (typeof pomodoroRhythmFor === 'function') {
    try { r = pomodoroRhythmFor(opts.course); } catch (e) { r = null; }
  }
  var fbWork = (typeof POMODORO_WORK_MIN !== 'undefined') ? POMODORO_WORK_MIN : 50;
  var fbBreak = (typeof POMODORO_BREAK_MIN !== 'undefined') ? POMODORO_BREAK_MIN : 5;
  return {
    workMin: (typeof opts.workMin === 'number') ? opts.workMin
      : ((r && typeof r.workMin === 'number') ? r.workMin : fbWork),
    breakMin: (typeof opts.breakMin === 'number') ? opts.breakMin
      : ((r && typeof r.breakMin === 'number') ? r.breakMin : fbBreak)
  };
}

/**
 * Calculates continuous footprint in minutes for blockCount Pomodoros.
 * Example at the shipped 50m chunk / 5m break: 1 block -> 50m, 2 -> 105m.
 */
function getBatchFootprint(blockCount, workMin, breakMin) {
  var fb = _slotRhythm({ workMin: workMin, breakMin: breakMin });
  workMin = fb.workMin;
  breakMin = fb.breakMin;
  if (blockCount <= 0) return 0;
  return blockCount * workMin + (blockCount - 1) * breakMin;
}

var MIN_VIABLE_CHUNK_MIN = (typeof MIN_VIABLE_CHUNK_MIN !== 'undefined') ? MIN_VIABLE_CHUNK_MIN : 40; // Defers to rules.js (40 min)

/**
 * Simulates atomic placement of a batch of Pomodoro blocks into a free interval.
 * Returns null if the batch does not fit.
 */
function packBatchIntoInterval(interval, batchSize, direction, opts) {
  opts = opts || {};
  var _rhythm = _slotRhythm(opts);
  var workMin = _rhythm.workMin;
  var breakMin = _rhythm.breakMin;
  var footprintMin = getBatchFootprint(batchSize, workMin, breakMin);

  var intervalStartMs = interval.start.getTime();
  var intervalEndMs = interval.end.getTime();
  var availableMin = Math.round((intervalEndMs - intervalStartMs) / 60000);

  if (availableMin < footprintMin) {
    return null;
  }

  var batchStartMs;
  var batchEndMs;

  if (direction === "BACKWARD") {
    batchEndMs = intervalEndMs;
    batchStartMs = batchEndMs - footprintMin * 60000;
    if (batchStartMs < intervalStartMs) return null;
  } else if (direction === "FORWARD") {
    batchStartMs = intervalStartMs;
    batchEndMs = batchStartMs + footprintMin * 60000;
    if (batchEndMs > intervalEndMs) return null;
  } else if (direction === "MIDDAY_FOCUS") {
    // For floating intervals on open days: anchor to preferred start hour (default 10:00 AM weekdays, 12:00 PM weekends)
    var isWeekend = (interval.start.getDay() === 0 || interval.start.getDay() === 6);
    var focusHour = (typeof opts.focusHour === 'number') ? opts.focusHour : (isWeekend ? 12 : 10);
    var targetFocusMs = new Date(interval.start.getFullYear(), interval.start.getMonth(), interval.start.getDate(), focusHour, 0, 0).getTime();
    
    batchStartMs = Math.max(intervalStartMs, targetFocusMs);
    batchEndMs = batchStartMs + footprintMin * 60000;
    if (batchEndMs > intervalEndMs) {
      // If doesn't fit from focus hour forward, try fitting backward from intervalEnd
      batchEndMs = intervalEndMs;
      batchStartMs = batchEndMs - footprintMin * 60000;
      if (batchStartMs < intervalStartMs) return null;
    }
  } else {
    // Default to FORWARD
    batchStartMs = intervalStartMs;
    batchEndMs = batchStartMs + footprintMin * 60000;
    if (batchEndMs > intervalEndMs) return null;
  }

  var blocks = [];
  for (var b = 0; b < batchSize; b++) {
    var bStart = new Date(batchStartMs + b * (workMin + breakMin) * 60000);
    var bEnd = new Date(bStart.getTime() + workMin * 60000);
    blocks.push({
      start: bStart,
      end: bEnd,
      durationMin: workMin
    });
  }

  // Calculate leftover orphan minutes based on direction
  var orphanMinutes = (direction === "BACKWARD")
    ? Math.round((batchStartMs - intervalStartMs) / 60000)
    : Math.round((intervalEndMs - batchEndMs) / 60000);

  var hasUnusableSliver = (orphanMinutes > 5 && orphanMinutes < MIN_VIABLE_CHUNK_MIN);

  return {
    interval: interval,
    batchSize: batchSize,
    direction: direction,
    blocks: blocks,
    batchStart: new Date(batchStartMs),
    batchEnd: new Date(batchEndMs),
    orphanMinutes: orphanMinutes,
    hasUnusableSliver: hasUnusableSliver
  };
}

/**
 * The best place on `targetDay` for `batchSize` blocks of this course's rhythm, back to back where they fit.
 *
 * ONE PLACER (P5-3b). This packed a batch against an interval's edge in one of four directions and scored the result
 * with its own table (+35 hugging an anchor, +30 after one, +25 same course, -40 for a sliver, -25 early morning,
 * -15 lunch, -15 evening, +20 stability), a third opinion beside the engine's and the satellite search's. It now asks
 * `placeChunk` for each block in turn, over the day's free intervals, with the day's busy windows as they are (their
 * event-profile buffers already applied) and each block it has placed counted as a study block, so the break and the
 * contiguity pull hold between them. The weights are the user's placement settings, the same ones the engine uses.
 *
 * @return {{batchSize:number, direction:string, blocks:Array, batchStart:Date, batchEnd:Date, score:number,
 *           components:Object}|null}  null when fewer than `batchSize` blocks fit (a batch is all or nothing)
 */
function findBestBatchPlacement(calendar, targetDay, batchSize, taskOpts) {
  taskOpts = taskOpts || {};
  /* `maxEndMs` is forwarded for the same reason `minStartMs` is: it is a
     property of the window the caller wants, and this function's job is to fill
     that window, not to be told about a deadline and then hand back slots that
     miss it. */
  var freeIntervals = getFreeIntervalsForDay(calendar, targetDay, {
    allowEvening: taskOpts.allowEvening,
    minStartMs: taskOpts.minStartMs,
    maxEndMs: taskOpts.maxEndMs,
    startHour: taskOpts.startHour
  });
  if (!freeIntervals || !freeIntervals.length || !(batchSize > 0)) return null;

  var rhythm = _slotRhythm(taskOpts);
  var dayStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate());
  var dayEnd = new Date(dayStart.getTime() + 24 * 3600000);
  var busy = getBusyWindows(calendar, dayStart, dayEnd, {}).map(function (w) {
    var study = (typeof isStudyBlockTitle === 'function') && isStudyBlockTitle(w._title || '');
    return { startMs: w.start, endMs: w.end, isStudyBlock: study, kind: w._type };
  });
  var policies = {};
  try { policies = (typeof getSystemPolicies === 'function') ? (getSystemPolicies() || {}) : {}; } catch (ePol) { policies = {}; }
  var placePolicies = {};
  for (var k in policies) { if (Object.prototype.hasOwnProperty.call(policies, k)) placePolicies[k] = policies[k]; }
  placePolicies.BREAK_DURATION_MIN = rhythm.breakMin;
  placePolicies.BLOCK_LEAD_TIME_MIN = 0;
  var ivs = freeIntervals.map(function (iv) { return { startMs: iv.start.getTime(), endMs: iv.end.getTime() }; });
  var sleep = _slotSleepCheck();

  var blocks = [], score = 0, components = null;
  for (var b = 0; b < batchSize; b++) {
    var r = _slotPlacer()({
      freeIntervals: ivs, busy: busy, durationMin: rhythm.workMin, nowMs: 0, policies: placePolicies,
      task: { id: taskOpts.taskId || null, course: taskOpts.course || null },
      isInSleepWindow: function (ms) { return sleep(ms, policies); }
    });
    if (r.startMs === null) return null;
    blocks.push({ start: new Date(r.startMs), end: new Date(r.endMs), durationMin: rhythm.workMin });
    busy = busy.concat([{ startMs: r.startMs, endMs: r.endMs, isStudyBlock: true, taskId: taskOpts.taskId || null, course: taskOpts.course || null }]);
    score += r.score;
    if (!components) components = r.components;
  }
  blocks.sort(function (x, y) { return x.start - y.start; });
  return {
    batchSize: batchSize,
    direction: 'PLACED',
    blocks: blocks,
    batchStart: blocks[0].start,
    batchEnd: blocks[blocks.length - 1].end,
    score: score,
    components: components
  };
}

/**
 * The nearest free slot, and an account of what the search had to reject.
 *
 * `findBestFreeSlot` below returns a Date or null, and every constraint it
 * tested is local: the search window, a deadline it must end before, an
 * earliest start, the day boundary, working hours, the sleep window, and the
 * events already in the way. Once it returned, none of that was recoverable, so
 * no block could say whether it had been given the time the engine wanted or
 * the time the engine settled for — which is most of the answer to "how do I
 * know it's going to allocate space?"
 *
 * This is the same search with the rejects counted. It is the only
 * implementation: the plain `findBestFreeSlot` delegates here and returns
 * `.start`, so the two cannot drift into two different searches.
 *
 * @returns {{start:Date|null, considered:number, rejected:Object, blockedBy:string|null,
 *            firstChoice:boolean, durationMin:number}}
 */
/* placeChunk and the sleep window are globals under Apps Script. A Node harness that requires this file on its own
   gets them from the sibling modules, so the search never runs on a private copy of either rule. */
function _slotPlacer() {
  if (typeof placeChunk === 'function') return placeChunk;
  if (typeof require === 'function') return require('./placement.js').placeChunk;
  throw new Error('slots: placement.js is not loaded');
}
function _slotSleepCheck() {
  if (typeof _isInSleepWindow === 'function') return _isInSleepWindow;
  if (typeof require === 'function') return require('./scheduling_engine.js')._isInSleepWindow;
  throw new Error('slots: scheduling_engine.js is not loaded (the sleep window lives there)');
}
/* The day-placement weights zeroed: the free-slot search scores by distance to its ideal time instead. */
var _SLOT_SEARCH_POLICIES = {
  PLACEMENT_STYLE: 'balanced',
  SLOT_W_ANCHOR_AFTER_TEACHING: 0,
  SLOT_W_ANCHOR_BEFORE_EVENT: 0,
  SLOT_W_CONTIGUITY: 0,
  SLOT_W_EARLINESS: 0,
  SLOT_W_FOCUS_PEAK: 0,
  SLOT_W_PRESERVE_REMAINDER: 0,
  SLOT_W_ORPHAN_PENALTY: 0,
  MIN_LEFTOVER_MIN: 0,
  BREAK_DURATION_MIN: 0,
  BLOCK_LEAD_TIME_MIN: 0
};

function findBestFreeSlotDetailed(calendar, idealStart, durationMin, opts) {
  opts = opts || {};
  var allowBacktrack = !!opts.allowBacktrack || !!opts.mustEndBefore;
  var searchHoursBack = opts.searchHoursBack || (allowBacktrack ? 24 : FREE_SLOT_SEARCH_WINDOW_HOURS);
  var searchHoursForward = opts.searchHoursForward || (opts.mustStartAfter ? 24 : FREE_SLOT_SEARCH_WINDOW_HOURS);

  // the placement setting "Start-time step", the same grid the engine's placer uses
  var stepMs = ((typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('SLOT_STEP_MIN', 15) : 15) * 60000;
  var durationMs = durationMin * 60000;

  var windowStart = new Date(idealStart.getTime() - searchHoursBack * 3600000);
  var windowEnd = new Date(idealStart.getTime() + searchHoursForward * 3600000);

  var mustEndBeforeMs = opts.mustEndBefore ? new Date(opts.mustEndBefore).getTime() : null;
  var mustStartAfterMs = opts.mustStartAfter ? new Date(opts.mustStartAfter).getTime() : null;

  var busyWindows = getBusyWindows(calendar, windowStart, windowEnd, opts);

  function clockScore(startMs) {
    var minuteOfHour = new Date(startMs).getMinutes();
    var idx = PREFERRED_CLOCK_MINUTES.indexOf(minuteOfHour);
    if (idx === -1) return 0;
    return PREFERRED_CLOCK_MINUTES.length - idx;
  }

  var candidates = [idealStart.getTime()];

  var idealDate = new Date(idealStart.getTime());
  var rounded15Ms = new Date(idealDate.getFullYear(), idealDate.getMonth(), idealDate.getDate(),
                             idealDate.getHours(), Math.round(idealDate.getMinutes() / 15) * 15, 0).getTime();
  var rounded5Ms  = new Date(idealDate.getFullYear(), idealDate.getMonth(), idealDate.getDate(),
                             idealDate.getHours(), Math.round(idealDate.getMinutes() / 5) * 5, 0).getTime();
  var floored5Ms  = new Date(idealDate.getFullYear(), idealDate.getMonth(), idealDate.getDate(),
                             idealDate.getHours(), Math.floor(idealDate.getMinutes() / 5) * 5, 0).getTime();
  var ceiled5Ms   = new Date(idealDate.getFullYear(), idealDate.getMonth(), idealDate.getDate(),
                             idealDate.getHours(), Math.ceil(idealDate.getMinutes() / 5) * 5, 0).getTime();

  [rounded15Ms, rounded5Ms, floored5Ms, ceiled5Ms].forEach(function (t) {
    if (candidates.indexOf(t) === -1) candidates.push(t);
  });

  var maxSearchMs = Math.max(searchHoursBack, searchHoursForward) * 3600000;
  for (var offset = stepMs; offset <= maxSearchMs; offset += stepMs) {
    if (offset <= searchHoursForward * 3600000) candidates.push(rounded15Ms + offset);
    if (offset <= searchHoursBack * 3600000) candidates.push(rounded15Ms - offset);
  }

  // Universal Backtracking: if allowed, inject anchor candidates on the previous
  // day so study blocks can jump backwards over sleep hours to the day before.
  //
  // The window is the USER'S day boundary, not the compiled-in [22..17]. Those
  // six hours were a second, silent opinion about when the day ends: they
  // offered 18:00-22:45 as a backtrack target whatever "Preferred day ends"
  // said, and nothing downstream catches it -- `isWithinWorkingHours` below
  // enforces the SLEEP window only, so a 22:00 candidate passed every filter
  // and a day configured to end at 17:00 could still receive a block at 22:00.
  // Read through `resolveBoundaryParam`, the resolver this file already uses
  // for the same two boundaries at `splitDayIntoAnchorPartitions`, so there is
  // one answer to when the day starts and ends.
  if (allowBacktrack) {
    var prevDay = new Date(idealDate.getFullYear(), idealDate.getMonth(), idealDate.getDate() - 1);
    var endHour = (typeof DAYTIME_END_HOUR !== 'undefined')
      ? resolveBoundaryParam('DAYTIME_END_HOUR', DAYTIME_END_HOUR) : 17;
    var startHour = (typeof DAYTIME_START_HOUR !== 'undefined')
      ? resolveBoundaryParam('DAYTIME_START_HOUR', DAYTIME_START_HOUR) : 8;
    // Search backward up to 4 hours from the day's configured end, never
    // starting before the day's configured beginning.
    var searchFloor = Math.max(startHour, endHour - 4);

    for (var h = Math.floor(endHour); h >= Math.floor(searchFloor); h--) {
      [0, 15, 30, 45].forEach(function (m) {
        var t = new Date(prevDay.getFullYear(), prevDay.getMonth(), prevDay.getDate(), h, m, 0).getTime();
        if (candidates.indexOf(t) === -1) candidates.push(t);
      });
    }
  }

  for (var i = 0; i < busyWindows.length; i++) {
    candidates.push(busyWindows[i].end);
    candidates.push(busyWindows[i].start - durationMs);
  }

  /* ── ONE PLACER (P5-3b) ──────────────────────────────────────────────────
     The search keeps its own candidate set (the ideal time, its roundings, a
     SLOT_STEP_MIN walk either way, the previous evening when it may backtrack,
     and the edges of every busy window) and its own preference: the nearest
     free time to the ideal, then a stable start, a round clock minute, and a
     mild dislike of early mornings and the post-lunch dip. What it no longer
     keeps is its own copy of the rules. The sleep window (with the wind-down)
     is the engine's `_isInSleepWindow`, and the collision test and the choice
     are `placeChunk`'s, fed this search's candidates in order. It carried a
     second sleep implementation, with its own defaults, until this change.
     The window, the deadline, the earliest start and the one-day rule are this
     caller's bounds, so they are applied here and counted in its own terms. */
  var rejected = { out_of_search_window: 0, past_deadline: 0, before_earliest: 0,
                   outside_day: 0, occupied: 0, too_late: 0 };
  /* A pre-read or review ends by "Latest end for pre-reads and reviews" (PREP_LATEST_END_HOUR, 2026-09-27: the
     student's choice after seeing them land at 21:10 the night before an 08:00 lecture). Only when the caller asks
     (opts.latestEndHour): study blocks are the engine's and follow the day window. */
  var latestEndMin = (typeof opts.latestEndHour === 'number' && isFinite(opts.latestEndHour)) ? Math.round(opts.latestEndHour * 60) : null;
  var considered = 0;
  var offered = [];
  for (var c = 0; c < candidates.length; c++) {
    var s = candidates[c];
    var e = s + durationMs;
    considered++;
    if (s < windowStart.getTime() || s > windowEnd.getTime() - durationMs) { rejected.out_of_search_window++; continue; }
    if (mustEndBeforeMs && e > mustEndBeforeMs) { rejected.past_deadline++; continue; }
    if (mustStartAfterMs && s < mustStartAfterMs) { rejected.before_earliest++; continue; }
    var sd = new Date(s), ed = new Date(e);
    if (latestEndMin !== null && ed.getHours() * 60 + ed.getMinutes() > latestEndMin) { rejected.too_late++; continue; }
    // No study block may cross midnight into sleep hours
    if (sd.getDate() !== ed.getDate() || sd.getMonth() !== ed.getMonth() || sd.getFullYear() !== ed.getFullYear()) {
      rejected.outside_day++; continue;
    }
    offered.push(s);
  }

  var best = null;
  if (offered.length) {
    var sleepPolicies = null;
    try { sleepPolicies = (typeof getSystemPolicies === 'function') ? getSystemPolicies() : null; } catch (eSp) { sleepPolicies = null; }
    var ideal = idealStart.getTime();
    var placed = _slotPlacer()({
      freeIntervals: [{ startMs: windowStart.getTime(), endMs: windowEnd.getTime() }],
      busy: busyWindows.map(function (w) { return { startMs: w.start, endMs: w.end, kind: w._type }; }),
      durationMin: durationMin,
      nowMs: 0,
      candidateStarts: offered,
      keepOrder: true,
      isInSleepWindow: function (ms) { return _slotSleepCheck()(ms, sleepPolicies || {}); },
      // this search's own preference replaces the day-placement weights, which are the engine's
      policies: _SLOT_SEARCH_POLICIES,
      extraScore: function (cand) {
        var hour = new Date(cand.startMs).getHours();
        return {
          nearIdeal: -Math.abs(cand.startMs - ideal) / 3600000 * 2,
          stability: (opts.currentStartMs === cand.startMs) ? 5 : 0,
          clockMinute: clockScore(cand.startMs) * 0.02,
          circadian: hour < 9 ? -0.5 : ((hour >= 12 && hour < 14) ? -0.15 : 0)
        };
      }
    });
    rejected.outside_day += placed.rejected.sleep || 0;
    rejected.occupied += (placed.rejected.buffer || 0) + (placed.rejected.break_gap || 0);
    if (placed.startMs !== null) best = new Date(placed.startMs);
  }

  /* The dominant reject, in words the user can act on. Ordered by how much the
     reason constrains what they can do about it — a day window they set is more
     actionable than a search radius, and "occupied" is not actionable at all
     except by moving something. */
  var blockedBy = null;
  var order = ['occupied', 'outside_day', 'past_deadline', 'before_earliest', 'out_of_search_window'];
  var words = {
    occupied: 'the times it tried were already taken by other events',
    outside_day: 'the times it tried fell outside your day, or inside your sleep window',
    past_deadline: 'it had to finish before something, and no free time met that',
    before_earliest: 'it could not start before the earliest time it was allowed',
    out_of_search_window: 'they fell outside how far ahead the search looks'
  };
  for (var o = 0; o < order.length; o++) {
    if (rejected[order[o]] > 0) { blockedBy = words[order[o]]; break; }
  }

  return {
    start: best,
    considered: considered,
    rejected: rejected,
    blockedBy: blockedBy,
    /* The first candidate IS the time the engine asked for, so a winner equal to
       it means nothing had to be moved. Compared on the millisecond, because a
       "close enough" first choice is exactly the case worth reporting. */
    firstChoice: !!best && best.getTime() === idealStart.getTime(),
    durationMin: durationMin
  };
}

/**
 * The nearest free slot, or null. Delegates to `findBestFreeSlotDetailed` so
 * that the search exists once; callers that want the account use that directly.
 */
function findBestFreeSlot(calendar, idealStart, durationMin, opts) {
  return findBestFreeSlotDetailed(calendar, idealStart, durationMin, opts).start;
}


/**
 * Calculates geometric packing capacity over an array of free intervals.
 * Only counts capacity that can physically fit usable focus units (50m blocks / 110m batches).
 * Eliminates phantom accounting of scattered, unusable slivers.
 */
function calculateGeometricCapacity(intervals, opts) {
  opts = opts || {};
  var _rhythm = _slotRhythm(opts);
  var workMin = _rhythm.workMin;
  var breakMin = _rhythm.breakMin;
  var minViableChunk = opts.minViableChunk || (typeof MIN_VIABLE_CHUNK_MIN !== 'undefined' ? MIN_VIABLE_CHUNK_MIN : 40);

  var usable50mBlocks = 0;
  var rawFreeMinutes = 0;
  var orphanMinutes = 0;

  for (var i = 0; i < (intervals || []).length; i++) {
    var inv = intervals[i];
    var dur = inv.durationMin || (inv.end && inv.start ? Math.round((inv.end.getTime() - inv.start.getTime()) / 60000) : 0);
    rawFreeMinutes += dur;

    // How many complete work blocks fit with breaks between consecutive blocks?
    var blocks = Math.floor((dur + breakMin) / (workMin + breakMin));
    if (blocks > 0) {
      usable50mBlocks += blocks;
      var consumed = (blocks * workMin) + Math.max(0, blocks - 1) * breakMin;
      orphanMinutes += (dur - consumed);
    } else {
      orphanMinutes += dur;
    }
  }

  return {
    usable50mBlocks: usable50mBlocks,
    usable110mBatches: Math.floor(usable50mBlocks / 2),
    usableMinutes: usable50mBlocks * workMin,
    rawFreeMinutes: rawFreeMinutes,
    orphanMinutes: orphanMinutes
  };
}


/**
 * Partitions a target day around immutable anchors (classes, labs, exams, appointments).
 * Soft blocks (study, deep work, catchup) sit inside partitions as movable runs.
 */
function splitDayIntoAnchorPartitions(calendar, targetDay, opts) {
  opts = opts || {};
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var isWeekend = (targetDay.getDay() === 0 || targetDay.getDay() === 6);
  var startHour = opts.startHour || (isWeekend ? (typeof WEEKEND_START_HOUR !== 'undefined' ? resolveBoundaryParam('WEEKEND_START_HOUR', WEEKEND_START_HOUR) : 12) : (typeof DAYTIME_START_HOUR !== 'undefined' ? resolveBoundaryParam('DAYTIME_START_HOUR', DAYTIME_START_HOUR) : 8));
  var endHour = opts.allowEvening ? (typeof EVENING_END_HOUR !== 'undefined' ? resolveBoundaryParam('EVENING_END_HOUR', EVENING_END_HOUR) : 22) : (typeof DAYTIME_END_HOUR !== 'undefined' ? resolveBoundaryParam('DAYTIME_END_HOUR', DAYTIME_END_HOUR) : 17);

  /* The day window narrows the waking window; it may never widen it. The same
     clamp `getFreeIntervalsForDay` and `buildCapacityVector` apply, and it was
     missing HERE: measured with `test_day_window_reaches_engine.js` section 6,
     a `daytime_start` of 07:00 against the shipped 07:20 wake opened this
     reader's day at 07:00 -- study capacity inside the sleep window, handed to
     the function every anchor partition is cut from. It went unnoticed because
     section 6's fixture day is today, and on today the `now` clamp below moves
     the day start past the wake time on its own, so the assertion passed for a
     reason that had nothing to do with this line. Applied before the window is
     built, so the three readers cannot disagree about which minute the day
     opens. Only when the waking window is a single stretch, for the reason
     spelled out on the engine's copy of this clamp. */
  var wake = (typeof resolveWakeBounds === 'function') ? resolveWakeBounds(null) : null;
  if (wake && wake.enforced && wake.contiguous) {
    var wakeHourMin = wake.wakeMin / 60;
    var bedHourMin = wake.bedMin / 60;
    if (startHour < wakeHourMin) startHour = wakeHourMin;
    if (endHour > bedHourMin) endHour = bedHourMin;
  }

  /* From minutes, for the reason spelled out in module4_whitespace.js: the
     hour argument is truncated by the Date constructor, so a fractional or
     clamped hour silently became the whole hour below it. */
  var dayStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, Math.round(startHour * 60), 0);
  var dayEnd = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, Math.round(endHour * 60), 0);

  // If today and now > dayStart, clamp dayStart to now, plus the lead time.
  // The lead time is a setting: `scheduleDebtCatchupBlocks` asks the same row.
  if (targetDay.toDateString() === now.toDateString()) {
    var blockLeadTimeMin = (typeof resolveBoundaryParam === 'function')
      ? resolveBoundaryParam('BLOCK_LEAD_TIME_MIN', 10) : 10;
    var minNowMs = now.getTime() + blockLeadTimeMin * 60000;
    if (minNowMs > dayStart.getTime()) {
      dayStart = new Date(minNowMs);
    }
  }

  if (dayStart.getTime() >= dayEnd.getTime()) {
    return [];
  }

  var events = calendar.getEvents(
    new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, 0, 0),
    new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 23, 59, 59)
  ).filter(function(e) { return !e.isAllDayEvent(); });

  var anchors = [];
  var softBlocks = [];

  events.forEach(function(e) {
    if (isMeaningfulAnchor(e)) {
      anchors.push({
        eventId: e.getId(),
        title: e.getTitle(),
        startMs: e.getStartTime().getTime(),
        endMs: e.getEndTime().getTime()
      });
    } else {
      var t = (e.getTitle() || "").replace(/^\[SIM\]\s*/i, "").replace(/^\[TEST-[^\]]+\]\s*/i, "").trim();
      /* the app's block forms (rules.js), not the bare words: "Paper Review" is the user's (P3-2b) */
      if (/📖|🔁|🎯|🫐|\[DEEP|\[CATCH-?UP/i.test(t) || ((typeof isStudyBlockTitle === 'function') && isStudyBlockTitle(t))) {
        softBlocks.push({
          eventId: e.getId(),
          title: t,
          startMs: e.getStartTime().getTime(),
          endMs: e.getEndTime().getTime(),
          durationMin: Math.round((e.getEndTime().getTime() - e.getStartTime().getTime()) / 60000)
        });
      }
    }
  });

  // Sort and merge overlapping anchors
  anchors.sort(function(a, b) { return a.startMs - b.startMs; });
  var mergedAnchors = [];
  for (var ai = 0; ai < anchors.length; ai++) {
    var curA = anchors[ai];
    if (mergedAnchors.length === 0) {
      mergedAnchors.push(curA);
    } else {
      var prevA = mergedAnchors[mergedAnchors.length - 1];
      if (curA.startMs <= prevA.endMs) {
        prevA.endMs = Math.max(prevA.endMs, curA.endMs);
        prevA.title = prevA.title + " + " + curA.title;
      } else {
        mergedAnchors.push(curA);
      }
    }
  }

  // Build partitions between anchors bounded by [dayStart, dayEnd]
  var partitions = [];
  var cursorMs = dayStart.getTime();

  for (var mi = 0; mi < mergedAnchors.length; mi++) {
    var anc = mergedAnchors[mi];
    if (anc.endMs <= dayStart.getTime()) continue;
    if (anc.startMs >= dayEnd.getTime()) break;

    if (anc.startMs > cursorMs) {
      var segStartMs = cursorMs;
      var segEndMs = Math.min(anc.startMs, dayEnd.getTime());
      var prevAnchor = (mi > 0) ? mergedAnchors[mi - 1] : null;
      var topology = (segStartMs === dayStart.getTime() && !prevAnchor) ? "BEFORE_ANCHOR" : (prevAnchor ? "SANDWICHED" : "BEFORE_ANCHOR");

      partitions.push({
        startMs: segStartMs,
        endMs: segEndMs,
        start: new Date(segStartMs),
        end: new Date(segEndMs),
        durationMin: Math.round((segEndMs - segStartMs) / 60000),
        topology: topology,
        prevAnchor: prevAnchor,
        nextAnchor: anc,
        softBlocks: []
      });
    }
    cursorMs = Math.max(cursorMs, anc.endMs);
  }

  if (cursorMs < dayEnd.getTime()) {
    var lastPrevAnchor = mergedAnchors.length > 0 ? mergedAnchors[mergedAnchors.length - 1] : null;
    var lastTopo = lastPrevAnchor ? "AFTER_ANCHOR" : "FLOATING";
    partitions.push({
      startMs: cursorMs,
      endMs: dayEnd.getTime(),
      start: new Date(cursorMs),
      end: new Date(dayEnd.getTime()),
      durationMin: Math.round((dayEnd.getTime() - cursorMs) / 60000),
      topology: lastTopo,
      prevAnchor: lastPrevAnchor,
      nextAnchor: null,
      softBlocks: []
    });
  }

  // Assign softBlocks into their matching partition
  for (var bi = 0; bi < softBlocks.length; bi++) {
    var sb = softBlocks[bi];
    for (var pi = 0; pi < partitions.length; pi++) {
      var p = partitions[pi];
      if (sb.startMs >= p.startMs && sb.endMs <= p.endMs) {
        p.softBlocks.push(sb);
        break;
      }
    }
  }

  partitions.forEach(function(p) {
    p.softBlocks.sort(function(a, b) { return a.startMs - b.startMs; });
  });

  return partitions;
}


/**
 * Pure function: Simulates in-memory 1D timeline compaction of soft runs within partitions.
 * Slides soft blocks together against anchor edges to consolidate scattered idle gaps into usable >=50m focus runways.
 * Generates an execution diff; does NOT mutate calendar events directly.
 */
function compactDaySoftRuns(calendar, targetDay, opts) {
  opts = opts || {};
  var partitions = splitDayIntoAnchorPartitions(calendar, targetDay, opts);
  var diff = [];
  var breakMin = _slotRhythm(opts).breakMin;
  var bufferMin = opts.bufferMin || 15;
  var sessionMap = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var lockCutoffMs = now.getTime() + (typeof opts.lockWindowMs !== 'undefined' ? opts.lockWindowMs : (typeof LOCK_WINDOW_MS !== 'undefined' ? LOCK_WINDOW_MS : 2 * 3600000));

  var freeBefore = (typeof getFreeIntervalsForDay === 'function') ? getFreeIntervalsForDay(calendar, targetDay, opts) : [];
  var capBefore = calculateGeometricCapacity(freeBefore, opts);

  for (var pi = 0; pi < partitions.length; pi++) {
    var part = partitions[pi];
    var blocks = part.softBlocks;
    if (!blocks || blocks.length === 0) continue;

    // Skip frozen, locked, or user-modified blocks (Temporary Trust Contract)
    var isPartitionFrozen = false;
    for (var bi = 0; bi < blocks.length; bi++) {
      var bId = blocks[bi].eventId;
      var sRec = sessionMap["DEEPWORK:" + bId] || sessionMap["CATCHUP:" + bId] || sessionMap["PREREAD:" + bId] || sessionMap["REVIEW:" + bId];
      if (sRec && sRec.locked) { isPartitionFrozen = true; break; }
      if (sRec && sRec.userModified && sRec.overrideUntil && now.getTime() < sRec.overrideUntil) {
        isPartitionFrozen = true;
        break;
      }
      if (blocks[bi].startMs < lockCutoffMs) { isPartitionFrozen = true; break; }
    }
    if (isPartitionFrozen) continue;

    var totalWorkMin = blocks.reduce(function(sum, b) { return sum + b.durationMin; }, 0);
    var totalBreaksMin = (blocks.length - 1) * breakMin;
    var totalFootprintMin = totalWorkMin + totalBreaksMin;

    var startBufferMs = part.prevAnchor ? (bufferMin * 60000) : 0;
    var endBufferMs = part.nextAnchor ? (bufferMin * 60000) : 0;
    var minPartStartMs = part.startMs + startBufferMs;
    var maxPartEndMs = part.endMs - endBufferMs;

    var availableMin = (maxPartEndMs - minPartStartMs) / 60000;
    if (totalFootprintMin > availableMin) continue;

    var direction = (part.topology === "BEFORE_ANCHOR") ? "BACKWARD"
      : (part.topology === "AFTER_ANCHOR") ? "FORWARD"
      : (part.topology === "SANDWICHED") ? (part.durationMin >= 180 ? "BACKWARD" : "FORWARD")
      : "FORWARD";

    var newTimes = [];

    if (direction === "BACKWARD") {
      var cursorMs = maxPartEndMs;

      for (var i = blocks.length - 1; i >= 0; i--) {
        var b = blocks[i];
        var bEndMs = cursorMs;
        var bStartMs = bEndMs - (b.durationMin * 60000);
        newTimes[i] = { startMs: bStartMs, endMs: bEndMs };
        cursorMs = bStartMs - (breakMin * 60000);
      }

      if (newTimes[0].startMs < minPartStartMs) {
        // Fallback to forward slide from minPartStartMs
        cursorMs = minPartStartMs;
        for (var i = 0; i < blocks.length; i++) {
          var b = blocks[i];
          var bStartMs = cursorMs;
          var bEndMs = bStartMs + (b.durationMin * 60000);
          newTimes[i] = { startMs: bStartMs, endMs: bEndMs };
          cursorMs = bEndMs + (breakMin * 60000);
        }
      }
    } else {
      // FORWARD packing
      var cursorMs = minPartStartMs;

      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        var bStartMs = cursorMs;
        var bEndMs = bStartMs + (b.durationMin * 60000);
        newTimes[i] = { startMs: bStartMs, endMs: bEndMs };
        cursorMs = bEndMs + (breakMin * 60000);
      }
    }

    // Strict boundary invariant: abort if packed blocks violate start/end buffers or overlap anchors
    if (!newTimes || newTimes.length === 0 || newTimes[0].startMs < minPartStartMs || newTimes[newTimes.length - 1].endMs > maxPartEndMs) {
      continue;
    }

    // Generate diff for any block that moves by >= 1 minute
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var nt = newTimes[i];
      if (Math.abs(b.startMs - nt.startMs) >= 60000 || Math.abs(b.endMs - nt.endMs) >= 60000) {
        diff.push({
          eventId: b.eventId,
          title: b.title,
          oldStartMs: b.startMs,
          oldEndMs: b.endMs,
          newStartMs: nt.startMs,
          newEndMs: nt.endMs,
          oldStart: new Date(b.startMs),
          oldEnd: new Date(b.endMs),
          newStart: new Date(nt.startMs),
          newEnd: new Date(nt.endMs)
        });
      }
    }
  }

  return {
    diff: diff,
    partitions: partitions,
    beforeCapacity: capBefore
  };
}


/**
 * Applies a compaction diff atomically to Google Calendar and SESSION_MAP.
 * Guaranteed idempotent: if diff is empty, makes 0 calendar API calls.
 */
function applyCompactionDiff(calendar, diff) {
  if (!diff || diff.length === 0) return 0;
  var sessionMap = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  var changed = false;
  var applied = 0;

  for (var i = 0; i < diff.length; i++) {
    var item = diff[i];
    try {
      var ev = calendar.getEventById(item.eventId);
      if (ev) {
        ev.setTime(item.newStart, item.newEnd);
        if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(ev, sessionMap);
        applied++;
      }
    } catch(e) {}

    for (var k in sessionMap) {
      if (sessionMap[k].eventId === item.eventId) {
        sessionMap[k].plannedStart = item.newStart.toISOString();
        sessionMap[k].plannedEnd = item.newEnd.toISOString();
        changed = true;
      }
    }
  }

  if (changed && typeof saveSessionMap === 'function') {
    saveSessionMap(sessionMap);
  }

  return applied;
}
// ── Module exports for Node.js testing ──
// Same gap as module2_generator.js: no exports meant a slot search could not be
// exercised outside Apps Script, so the placement paths that depend on it were
// only ever checked by reading their source.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    findBestFreeSlot: findBestFreeSlot,
    findBestFreeSlotDetailed: findBestFreeSlotDetailed,
    getBusyWindows: getBusyWindows,
    packBatchIntoInterval: packBatchIntoInterval,
    findBestBatchPlacement: findBestBatchPlacement,
    FREE_SLOT_SEARCH_WINDOW_HOURS: FREE_SLOT_SEARCH_WINDOW_HOURS
  };
}
