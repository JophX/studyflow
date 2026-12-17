/**
 * module4_chunker.gs
 * -----------------------------------------------------------------------
 * Pure Pomodoro chunking & packing planner for Module 4.
 */

/* The fallback rhythm, used only when the resolver is not reachable — this file
   is loaded on its own by the Node tests, and the placer has to pack something
   rather than divide by undefined. These are NOT the shipped lengths: the chunk
   and break come from the `default_chunk_duration` / `default_break_duration`
   settings, per course, and `pomodoroRhythmFor` below is how they get here.

   They are asserted equal to the registry defaults, so the fallback is not a
   second opinion about what the app uses. */
var POMODORO_WORK_MIN = 50;
var POMODORO_BREAK_MIN = 5;
var SESSION_GAP_RESET_HOURS = 2;
// FAIRNESS_FLOOR_CHUNKS_PER_ASSIGNMENT_PER_DAY — centralized in rules.gs

/**
 * The chunk and break this file packs with, resolved from the user's settings.
 *
 * "Focus chunk" and "Break between chunks" are editable from the settings screen
 * and per course, and the Inspector prints them back (`50m chunk · 5m break`).
 * This file read neither: it packed every block with the two literals above, so
 * setting a 90-minute chunk placed four 50-minute blocks with 10-minute gaps and
 * every screen went on describing the plan it thought it had.
 *
 * The resolution is deliberately NOT reimplemented here. `_rhythmFor`
 * (scheduling_engine.js) already resolves this exact pair per course — the
 * course's own record first, then the global, then SE_DEFAULTS — and
 * `buildPlannerPolicyBag` (rules.js) is the one place the bag that feeds it is
 * assembled, including the `coursePolicies` map whose absence is what made the
 * engine's own per-course break lookup dead for its entire life. Delegating
 * keeps one implementation and therefore one answer.
 *
 * @param {string=} course
 * @returns {{workMin:number, breakMin:number}}
 */
function pomodoroRhythmFor(course) {
  var fallback = { workMin: POMODORO_WORK_MIN, breakMin: POMODORO_BREAK_MIN };
  if (typeof _rhythmFor !== 'function' || typeof buildPlannerPolicyBag !== 'function') return fallback;
  var r = null;
  try { r = _rhythmFor(buildPlannerPolicyBag(), course); } catch (e) { return fallback; }
  if (!r) return fallback;
  return {
    /* A zero-minute chunk is not a length — it would place a block that ends
       where it starts — so chunk refuses zero while the break accepts it:
       back-to-back chunks are a legitimate choice. */
    workMin: (typeof r.chunkMin === 'number' && r.chunkMin > 0) ? r.chunkMin : fallback.workMin,
    breakMin: (typeof r.breakMin === 'number' && r.breakMin >= 0) ? r.breakMin : fallback.breakMin
  };
}

/**
 * @param {Object} rec
 * @param {Array} freeIntervals
 * @param {number} dailyCapacityMin
 * @param {number} neededMinutes
 * @param {Date|null} lastChunkEnd
 * @param {{workMin:number, breakMin:number}=} rhythm  resolved once by the
 *        caller, so a day's worth of days does not re-read storage per day.
 *        The caller also needs the same pair for its own part/chunk arithmetic,
 *        and resolving it twice is how the two came to disagree.
 */
function planPomodoroChunksForDay(rec, freeIntervals, dailyCapacityMin, neededMinutes, lastChunkEnd, rhythm) {
  if (!rhythm) {
    rhythm = (typeof pomodoroRhythmFor === 'function')
      ? pomodoroRhythmFor(rec && rec.course)
      : { workMin: POMODORO_WORK_MIN, breakMin: POMODORO_BREAK_MIN };
  }
  var workMin = rhythm.workMin;
  var breakMin = rhythm.breakMin;
  var proposedBlocks = [];
  var allocatedMinutes = 0;
  var remainingCapacity = dailyCapacityMin;
  var remainingNeeded = neededMinutes;
  var previousEnd = lastChunkEnd;

  for (var i = 0; i < freeIntervals.length; i++) {
    if (remainingNeeded < workMin || remainingCapacity < workMin) {
      break;
    }

    var interval = freeIntervals[i];
    var maxBlocksCanFit = Math.floor((interval.durationMin + breakMin) / (workMin + breakMin));
    var maxBlocksAllowed = Math.min(
      maxBlocksCanFit,
      Math.floor(remainingNeeded / workMin),
      Math.floor(remainingCapacity / workMin)
    );

    if (maxBlocksAllowed <= 0) continue;

    var direction = "FORWARD";
    if (interval.classification === "BEFORE_ANCHOR" || interval.isAnchoredAfter) {
      direction = "BACKWARD";
    } else if (interval.classification === "AFTER_ANCHOR" || interval.isAnchoredBefore) {
      direction = "FORWARD";
    } else if (interval.classification === "SANDWICHED") {
      direction = (interval.durationMin >= 180) ? "BACKWARD" : (interval.nextAnchor ? "BACKWARD" : "FORWARD");
    } else if (interval.classification === "FLOATING") {
      direction = "MIDDAY_FOCUS";
    }

    var batch = null;
    if (typeof packBatchIntoInterval === 'function') {
      for (var bTry = maxBlocksAllowed; bTry >= 1; bTry--) {
        batch = packBatchIntoInterval(interval, bTry, direction, {
          workMin: workMin,
          breakMin: breakMin
        });
        if (batch && batch.blocks && batch.blocks.length > 0) break;
      }
    }

    if (batch && batch.blocks && batch.blocks.length > 0) {
      batch.blocks.forEach(function(b) {
        var blockStart = b.start;
        var blockEnd = b.end;
        var isNewSession = !previousEnd || ((blockStart.getTime() - previousEnd.getTime()) > SESSION_GAP_RESET_HOURS * 3600000);
        var alertMin = isNewSession ? 10 : 0;

        proposedBlocks.push({
          assignmentEventId: rec.eventId,
          course: rec.course,
          title: rec.title,
          start: blockStart,
          end: blockEnd,
          durationMin: workMin,
          alertMin: alertMin,
          isNewSession: isNewSession
        });

        allocatedMinutes += workMin;
        remainingCapacity -= workMin;
        remainingNeeded -= workMin;
        previousEnd = blockEnd;
      });
    } else {
      // Fallback forward-pack
      var intervalCursorMs = interval.start.getTime();
      var intervalEndMs = interval.end.getTime();

      while (true) {
        var spaceLeftInInterval = (intervalEndMs - intervalCursorMs) / 60000;
        if (spaceLeftInInterval < workMin) break;
        if (remainingCapacity < workMin || remainingNeeded < workMin) break;

        var blockStart = new Date(intervalCursorMs);
        var blockEnd = new Date(intervalCursorMs + workMin * 60000);

        var isNewSession = !previousEnd || ((blockStart.getTime() - previousEnd.getTime()) > SESSION_GAP_RESET_HOURS * 3600000);
        var alertMin = isNewSession ? 10 : 0;

        proposedBlocks.push({
          assignmentEventId: rec.eventId,
          course: rec.course,
          title: rec.title,
          start: blockStart,
          end: blockEnd,
          durationMin: workMin,
          alertMin: alertMin,
          isNewSession: isNewSession
        });

        allocatedMinutes += workMin;
        remainingCapacity -= workMin;
        remainingNeeded -= workMin;
        previousEnd = blockEnd;

        intervalCursorMs += (workMin + breakMin) * 60000;
      }
    }
  }

  return {
    proposedBlocks: proposedBlocks,
    allocatedMinutes: allocatedMinutes,
    lastChunkEnd: previousEnd
  };
}