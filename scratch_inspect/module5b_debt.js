/**
 * module5b_debt.gs — Academic Debt Engine & Catch-Up Allocation
 */



function _getDebtCalendar() {
  return (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
}
function _getDebtNow() {
  return (typeof Clock !== "undefined") ? Clock.now() : new Date();
}

/**
 * Ingests ⏰ Debt Adjustment all-day events into SESSION_MAP
 * and immediately deletes the calendar event to prevent dual-banner clutter.
 */
function ingestManualDebtAdjustments(opts) {
  opts = opts || {};
  var adjustments = listActiveDebtAdjustments(opts);
  if (adjustments.length === 0) return 0;
  
  var calendar = _getDebtCalendar();
  var sessionMap = getSessionMap();
  var manualRecord = sessionMap["MANUAL_DEBT_RECORD"] || {
    sessionType: "manual_debt",
    course: "General",
    debtMinutes: 0,
    reflection: "stuck",
    reflectionProcessed: true
  };

  var totalNewHours = 0;
  adjustments.forEach(function(adj) {
    totalNewHours += adj.hours;
    // Only delete standalone events; do not delete the 🔋 Fatigue card itself
    if (!adj.isFatigueNote) {
      try {
        var ev = calendar.getEventById(adj.eventId);
        if (ev) ev.deleteEvent();
      } catch(e) {}
    }
  });

  manualRecord.debtMinutes = Math.max(0, (manualRecord.debtMinutes || 0) + Math.round(totalNewHours * 60));
  if (manualRecord.debtMinutes > 0) {
    sessionMap["MANUAL_DEBT_RECORD"] = manualRecord;
  } else {
    delete sessionMap["MANUAL_DEBT_RECORD"];
  }
  saveSessionMap(sessionMap);
  Logger.log("[DEBUG-DEBT] Ingested " + totalNewHours + "h manual debt. Total manual debt: " + (manualRecord.debtMinutes / 60) + "h.");
  return totalNewHours;
}


/**
 * Automatically evicts unlocked future catch-up blocks that collide with higher-priority
 * events (such as newly synced TimeEdit lectures or manually added events).
 * Deletes the calendar event and removes the record from SESSION_MAP so that
 * the debt minutes return to the backlog pool and get rescheduled into genuine free space.
 */
function evictCollidedCatchupBlocks() {
  var sessionMap = getSessionMap();
  var calendar = _getDebtCalendar();
  var now = _getDebtNow();
  var evicted = 0;
  var changed = false;

  for (var k in sessionMap) {
    var s = sessionMap[k];
    if (s.sessionType === "debt_catchup" && !s.locked && new Date(s.plannedStart) > now) {
      var evId = s.eventId;
      try {
        var ev = calendar.getEventById(evId);
        if (!ev) continue;

        var start = ev.getStartTime();
        var end = ev.getEndTime();

        // Check for any overlapping event or all-day blocking event (excluding this event itself)
        var overlaps = calendar.getEvents(start, end).filter(function(e) {
          if (e.getId() === evId) return false;
          if (e.isAllDayEvent()) {
            var cleanTitle = (e.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
            return (typeof BLOCKING_ALLDAY_TITLE_PATTERN !== 'undefined') && BLOCKING_ALLDAY_TITLE_PATTERN.test(cleanTitle);
          }
          var t = e.getTitle() || "";
          return !/^📋|⏰\s*Debt/i.test(t);
        });

        if (overlaps.length > 0) {
          var blockerTitle = overlaps[0].getTitle() || "External Event";
          Logger.log("[DEBUG-CATCHUP] ⚠️ Collision detected! Evicting catch-up block (" + (s.course || "General") +
                     ") conflicting with '" + blockerTitle + "' at " + start.toISOString());
          ev.deleteEvent();
          delete sessionMap[k];
          evicted++;
          changed = true;
        }
      } catch(e) {
        Logger.log("[DEBUG-CATCHUP] Note during collision check: " + e);
      }
    }
  }

  if (changed) saveSessionMap(sessionMap);
  return evicted;
}


function suggestRevisedEstimates() {
  var records = listOpenAssignmentRecords();
  var suggestions = [];
  var sessionMap = getSessionMap();

  records.forEach(function(rec) {
    var deepWorkIds = rec.deepWorkEventIds || [];
    if (deepWorkIds.length === 0) return;

    var completedCount = 0;
    var stuckCount = 0;

    deepWorkIds.forEach(function(id) {
      var key = "DEEPWORK:" + id;
      var entry = sessionMap[key];
      if (!entry || !entry.reflectionProcessed) return;
      completedCount++;
      if (entry.reflection === 'stuck' || entry.reflection === 'resolved') stuckCount++;
    });

    if (completedCount < 2) return;

    var stuckRatio = stuckCount / completedCount;
    if (stuckRatio < 0.5) return;

    var suggestedHours = Math.round((rec.estHours || DEFAULT_EST_HOURS) * 1.25 * 10) / 10;

    suggestions.push({
      eventId: rec.eventId,
      course: rec.course || "General",
      title: rec.title,
      currentEstHours: rec.estHours || DEFAULT_EST_HOURS,
      suggestedHours: suggestedHours,
      completedCount: completedCount,
      stuckCount: stuckCount
    });
  });

  return suggestions;
}


function calculateAvailableCapacity(daysOut, allowEvening, startDate) {
  var calendar = _getDebtCalendar();
  var baseDate = startDate || _getDebtNow();
  var totalFreeMinutes = 0;
  
  for (var i = 0; i < daysOut; i++) {
    var targetDay = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + i);
    totalFreeMinutes += getAvailableDailyCapacityMin(calendar, targetDay, { allowEvening: allowEvening });
  }
  
  return Math.round((totalFreeMinutes / 60) * 10) / 10;
}


/**
 * Guiding Principle 5 & Section 3.3:
 * A fatigue-driven reduction in scheduled hours must always show up as increased
 * Schedule Debt (Module 5), never simply vanish.
 * Ingests daily capacity deficit for low fatigue days (score 1 or 2) into SESSION_MAP.
 */
function ingestFatigueDeficitDebt(opts) {
  opts = opts || {};
  var props = PropertiesService.getScriptProperties();
  var enableFatigueDebt = (props.getProperty("ENABLE_FATIGUE_DEFICIT_DEBT") === "true") || !!opts.force;
  
  // Anti-Death-Spiral Invariant: Low energy throttles planned study capacity via getFatigueDailyCapHours(),
  // but manufacturing artificial schedule debt for tiredness traps the student in an impossible debt death spiral.
  if (!enableFatigueDebt) {
    var sm = getSessionMap();
    var purged = false;
    for (var k in sm) {
      if (k.indexOf("FATIGUE_DEFICIT:") === 0) {
        delete sm[k];
        purged = true;
      }
    }
    if (purged) saveSessionMap(sm);
    return;
  }

  var calendar = _getDebtCalendar();
  var sessionMap = getSessionMap();
  var now = _getDebtNow();
  var changed = false;

  for (var d = 0; d < 3; d++) {
    var checkDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d);
    var dateKey = Utilities.formatDate(checkDay, Session.getScriptTimeZone(), "yyyy-MM-dd");
    var recKey = "FATIGUE_DEFICIT:" + dateKey;

    var fatigueScore = getFatigueScoreForDay(calendar, checkDay);
    if (fatigueScore && fatigueScore < 3) {
      var baseCap = (typeof DEFAULT_DAILY_CAP_HOURS !== 'undefined') ? DEFAULT_DAILY_CAP_HOURS : 5.0;
      /* The 2.5 and 3.5 that used to sit here were a second copy of
         FATIGUE_CAP_HOURS_1 and FATIGUE_CAP_HOURS_2, which the registry already
         carries with exactly those defaults -- so a user who moved their Very Low
         cap to 3h had it honoured on the accessor path and silently ignored here.
         This branch only runs when the accessor is missing, so it asks the rows the
         accessor asks. */
      var capKey = (fatigueScore === 1) ? 'FATIGUE_CAP_HOURS_1' : 'FATIGUE_CAP_HOURS_2';
      var capLiteral = (fatigueScore === 1) ? 2.5 : 3.5;
      var reducedCap = (typeof getFatigueDailyCapHours === 'function') 
        ? getFatigueDailyCapHours(fatigueScore) 
        : ((typeof resolveBoundaryParam === 'function') 
            ? resolveBoundaryParam(capKey, capLiteral) : capLiteral);
      var deficitHours = Math.max(0, baseCap - reducedCap);
      var deficitMin = Math.round(deficitHours * 60);

      var existing = sessionMap[recKey];
      if (!existing || existing.debtMinutes !== deficitMin) {
        sessionMap[recKey] = {
          sessionType: "manual_debt",
          course: "General",
          dateKey: dateKey,
          debtMinutes: deficitMin,
          reflection: "stuck",
          reflectionProcessed: true,
          reason: "Fatigue score " + fatigueScore + " daily deficit (" + deficitHours + "h)"
        };
        changed = true;
        Logger.log("[DEBUG-DEBT] Recorded fatigue deficit debt for " + dateKey + ": " + deficitHours + "h");
      }
    } else if (sessionMap[recKey]) {
      delete sessionMap[recKey];
      changed = true;
      Logger.log("[DEBUG-DEBT] Cleared fatigue deficit debt for " + dateKey);
    }
  }

  if (changed) {
    saveSessionMap(sessionMap);
  }
}


/* compressFutureStudyBlocks was here: it shortened upcoming planned blocks to 40 min to "reclaim" deficit minutes
   (Q75, 2026-10-03). Removed with the steps that called it; see executeCapacityRecovery. */


/**
 * Calculates the Tolerance Score (0.0 to 1.0) for an assignment or commitment per spec Section 6.1.
 * Governs cannibalization ordering ONLY.
 * Binding Constraint (Guiding Principle 11): Never use to declare a deadline "safe to miss".
 * 
 * @param {Object} rec - Assignment record or parsed deadline event
 * @param {Object} [opts] - Optional overrides (termWeeks, termEnd, etc.)
 * @return {number} Tolerance score between 0.0 (zero-tolerance, untouchable) and 1.0 (highly tolerant/deprioritizable)
 */
function calculateToleranceScore(rec, opts) {
  opts = opts || {};
  if (!rec) return 0.0; // Caution by default (GP4)

  var title = rec.title || "";
  var desc = rec.description || rec.notes || "";
  var fullText = title + "\n" + desc;

  // Signal 3: Hard time-slot check (Exams)
  // Spec Section 6.1 Point 3: Fixed real-world time slots cannot be "late" ->
  // "force tolerance to 0.0 as a hard override, regardless of any other factor...
  // no combination of other signals may push an exam's tolerance above 0.0."
  /* The title question goes to the one predicate, so an exam the user
     declared on the Event Types screen gets the same tolerance override as
     a tentamen. Was a private copy of the regex, plus a lookup of
     `EVENT_RULES.EXAM.titleMatch`.
     A loader that has this file WITHOUT rules.js (measured: several harnesses
     require this file alone) gets no title signal at all rather than a private
     copy of the exam vocabulary -- the same rule the tolerance keywords follow
     (test_example_names_removed.js section 6). The copy that stood here was
     retired in P3-2. The
     EVENT_RULES lookup that used to be the middle rung is GONE rather than
     kept, because it was unreachable: `EVENT_RULES` is declared in rules.js,
     so in the one case this fallback exists for it is undefined too, and the
     guard around it was `typeof EVENT_RULES !== 'undefined'` -- always false
     exactly when it was needed. A fallback cannot read the file it is
     falling back from. */
  var isExam = rec.kind === "exam" || rec.isExam === true ||
               ((typeof isExamTitle === "function") && isExamTitle(title));
  if (isExam) {
    return 0.0;
  }

  // Signal 1: Explicit override (#hard / #soft)
  // If present, wins outright and skips inference entirely
  var overrideMatch = fullText.match(/#(hard|soft)\b/i);
  if (overrideMatch) {
    return overrideMatch[1].toLowerCase() === "hard" ? 0.0 : 1.0;
  }
  if (rec.hardness === "soft") return 1.0;
  if (rec.hardness === "hard" && !rec.hardnessWasDefaulted) return 0.0;

  // Signal 2: Grade-weight metadata
  // Missing weightFactor MUST contribute 0 to score (biasing toward zero-tolerance), never 0.5 (GP4)
  var weightFactor = 0.0;
  if (typeof rec.weight === "number" && !isNaN(rec.weight) && rec.weight > 0) {
    // Higher grade weight = lower tolerance (e.g. 30% weight -> 0.70 factor)
    weightFactor = Math.max(0.0, Math.min(1.0, 1.0 - rec.weight));
  }

  // Signal 4: Keyword lookup on title (conservative, biased low)
  /* The map is TOLERANCE_KEYWORDS, in rules.js, and it is the only copy. A
     second one used to be spelled out here as the fallback, all eight entries,
     so an edit to the table left this file holding a different opinion -- and
     the fallback is the arm that runs whenever rules.js has not loaded, which is
     exactly when nobody would notice. With no table there is no keyword signal,
     and the conservative default below (0.2, biased low) is the honest answer
     rather than a stale copy of one. */
  var keywordMap = (typeof TOLERANCE_KEYWORDS !== 'undefined') ? TOLERANCE_KEYWORDS : {};
  var lowerTitle = title.toLowerCase();
  var matchedKeywordTolerance = null;
  for (var kw in keywordMap) {
    if (lowerTitle.indexOf(kw) !== -1) {
      if (matchedKeywordTolerance === null || keywordMap[kw] < matchedKeywordTolerance) {
        matchedKeywordTolerance = keywordMap[kw];
      }
    }
  }
  var keywordFactor = (matchedKeywordTolerance !== null) ? matchedKeywordTolerance : 0.2; // Default conservative 0.2

  // Signal 5: Assignment frequency in the course
  // min(assignmentCountInCourse / ASSIGNMENT_FREQUENCY_SCALE, 1.0)
  var frequencyScale = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('ASSIGNMENT_FREQUENCY_SCALE', 12) : 12;
  if (!(frequencyScale > 0)) frequencyScale = 12;
  var frequencyFactor = 1 / frequencyScale;
  if (rec.course && typeof listAllAssignmentRecords === 'function') {
    try {
      var allAssignments = listAllAssignmentRecords();
      var courseCount = allAssignments.filter(function(a) {
        return a && a.course && a.course.toLowerCase() === rec.course.toLowerCase();
      }).length;
      if (courseCount > 0) {
        frequencyFactor = Math.min(courseCount / frequencyScale, 1.0);
      }
    } catch(e) {}
  }

  // Signal 6: Recoverability: weeksRemainingInTerm / totalTermWeeks
  /* The denominator of the recoverability signal is how long THIS user's term
     is. It was the literal 16.0, which made a ten-week quarter and a
     sixteen-week semester equally tolerant of unfinished work. */
  var termLengthWeeks = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('TERM_LENGTH_WEEKS', 16) : 16;
  var totalTermWeeks = (opts.totalTermWeeks || termLengthWeeks);
  var recoverabilityFactor = 0.5; // Neutral midpoint fallback
  if (rec.dueAt) {
    var dueMs = new Date(rec.dueAt).getTime();
    var nowMs = Date.now();
    var msRemaining = Math.max(0, dueMs - nowMs);
    var weeksRemaining = msRemaining / (7 * 24 * 3600000);
    recoverabilityFactor = Math.max(0.0, Math.min(1.0, weeksRemaining / totalTermWeeks));
  }

  // Formula per Section 6.1:
  // ToleranceScore = w1*frequencyFactor + w2*keywordFactor + w3*weightFactor + w4*recoverabilityFactor
  var w1 = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('TOLERANCE_W_FREQUENCY', 0.20) : 0.20; // Frequency
  var w2 = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('TOLERANCE_W_KEYWORD', 0.40) : 0.40; // Keyword
  var w3 = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('TOLERANCE_W_WEIGHT', 0.25) : 0.25; // Grade-weight (0 if missing -> pulls down tolerance!)
  var w4 = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('TOLERANCE_W_RECOVERABILITY', 0.15) : 0.15; // Recoverability

  var score = (w1 * frequencyFactor) + (w2 * keywordFactor) + (w3 * weightFactor) + (w4 * recoverabilityFactor);
  return Math.max(0.0, Math.min(1.0, Math.round(score * 100) / 100));
}


/**
 * Capacity Recovery & Schedule Stabilization Engine (Triage Phase 2).
 *
 * What is left of the cannibalization hierarchy (spec Section 6.2), in the
 * order the code takes the steps:
 *
 *   -1. Honour direct calendar gestures (Temporary Trust Contract)
 *    0. Prune expired/lapsed work -- past pre-reads, and reviews lapsed past
 *       STALE_REVIEW_HOURS
 *    3. Evening capacity within NEAR_TERM_DAYS, counted (not booked) between
 *       EVENING_TRIAGE_START_HOUR and EVENING_END_HOUR
 *    5. Status: FEASIBLE, AT_RISK, or INFEASIBLE, and the HUD warning
 *
 * Steps 1 (compaction), 2 (whole-block deferral) and 4 (compression to 40 min)
 * were removed in Q75 (2026-10-03): each re-timed or shortened the planner's
 * future blocks after the planner had placed them, so every background run cut
 * the student's blocks and every Replan restored them. This function never
 * moves, resizes or places a future study block; computeSchedule does that.
 *
 * EVERY NUMBER THAT USED TO BE WRITTEN HERE IS NOW A KNOB, so it is named and
 * not quoted: a literal in this block is a value the code stopped reading the
 * moment somebody changed the setting. That is not hypothetical -- the block
 * this replaces promised a "15m" compression floor while the invariant one line
 * below it said 40, and promised a fixed 21:00-22:00 evening window while the
 * window had become two settings the user can move. Read the resolver calls in
 * the body; they are the only statement of these values that cannot drift.
 *
 * THIS FUNCTION HAD TWO DOCBLOCKS. The other one -- "Cannibalization Hierarchy
 * (spec Section 6.2)" -- sat immediately above this one, so it documented
 * nothing: a function binds to the comment block nearest it. It has been merged
 * in here rather than deleted, because its step list was the more complete of
 * the two and its warning step is real.
 *
 * @param {number} deficitHours - Hours of deficit to resolve
 * @param {Object} [opts]
 * @return {Object} Summary of counted evening minutes and remaining infeasibility status
 *   (compactionDiffCount, wholeBlocksDeferred and futureStudyCompressedMin stay in the
 *   shape for old readers and are always 0)
 */
function executeCapacityRecovery(deficitHours, opts) {
  opts = opts || {};
  var calendar = _getDebtCalendar();
  
  // Step -1: Detect direct calendar gestures & enforce Temporary Trust Contract
  if (typeof detectCalendarUserOverrides === "function") {
    try { detectCalendarUserOverrides(calendar); } catch(e) {}
  }

  var sessionMap = getSessionMap();
  var now = _getDebtNow();
  var minutesNeeded = Math.round((deficitHours || 0) * 60);

  var stats = {
    status: (typeof SCHEDULE_STATUS !== 'undefined') ? SCHEDULE_STATUS.FEASIBLE : "FEASIBLE",
    expiredDeleted: 0,
    compactionDiffCount: 0,
    wholeBlocksDeferred: 0,
    futureStudyCompressedMin: 0,
    totalMinutesReclaimed: 0,
    remainingDeficitHours: deficitHours || 0,
    infeasible: false,
    operations: []
  };

  if (minutesNeeded <= 0) return stats;

  Logger.log("=== EXECUTING CAPACITY RECOVERY (Deficit: " + deficitHours + "h / " + minutesNeeded + "m) ===");

  // STEP 0: Prune expired/lapsed work
  var sessionMapModified = false;
  for (var key in sessionMap) {
    if (key === "MANUAL_DEBT_RECORD") continue;
    var block = sessionMap[key];
    var endMs = new Date(block.plannedEnd).getTime();
    var isPast = endMs < now.getTime();

    if (isPast && !block.reflectionProcessed) {
      if (block.sessionType === "preread") {
        try {
          var pEv = calendar.getEventById(block.eventId);
          if (pEv) pEv.deleteEvent();
        } catch(e) {}
        delete sessionMap[key];
        sessionMapModified = true;
        stats.expiredDeleted++;
        stats.operations.push("Pruned expired pre-read: " + key);
      } else if (block.sessionType === "review") {
        var hoursSinceEnd = (now.getTime() - endMs) / 3600000;
        var staleReviewHours = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('STALE_REVIEW_HOURS', 48) : 48;
        if (hoursSinceEnd > staleReviewHours) {
          try {
            var rEv = calendar.getEventById(block.eventId);
            if (rEv) rEv.deleteEvent();
          } catch(e) {}
          delete sessionMap[key];
          sessionMapModified = true;
          stats.expiredDeleted++;
          stats.operations.push("Pruned lapsed review (>48h): " + key);
        }
      }
    }
  }
  if (sessionMapModified) {
    saveSessionMap(sessionMap);
  }

  /* The near-term window, as the settings define it: the days the evening window below is measured on. */
  var nearTermDays = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('NEAR_TERM_DAYS', (typeof NEAR_TERM_DAYS !== 'undefined' ? NEAR_TERM_DAYS : 3)) : 3;

  /* STEP 1 (timeline compaction) and STEP 2 (whole-block deferral) are GONE (Q75, 2026-10-03). Both re-timed the
     planner's blocks on the calendar after the planner had placed them: compaction slid them together, deferral moved
     deep-work blocks days ahead (by deepWorkEventIds, which nothing fills any more). The planner (computeSchedule) is
     the one thing that places, sizes and moves study blocks; a second mover outside it is undone by the next replan
     and, when it lands while a replan runs, is read as the student's drag and locked. What is left here measures and
     reports. */

  // STEP 3: Evening Capacity Expansion (from "Evening window starts") for urgent tasks (<24h runway)
  /* The evening window as the settings define it, and an interval as long as
     the settings say a chunk is.

     This site read the literal 21 and never consulted the ceiling, so "evening
     capacity" meant 21:00 onwards with no upper bound -- an interval beginning
     at 23:00 counted. It likewise credited a flat 50 minutes per interval
     whatever the user's focus chunk was, which is the chunk-length literal this
     codebase has already paid for eleven times (see `resolveChunkDurationMin`).
     Both halves of the window are registry rows now; the end is the existing
     `EVENING_END_HOUR` row, because that is the same ceiling this window was
     always reaching to. */
  var eveningStartHour = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('EVENING_TRIAGE_START_HOUR', (typeof EVENING_TRIAGE_START_HOUR !== 'undefined' ? EVENING_TRIAGE_START_HOUR : 21)) : 21;
  var eveningEndHour = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('EVENING_END_HOUR', (typeof EVENING_END_HOUR !== 'undefined' ? EVENING_END_HOUR : 22)) : 22;
  var eveningChunkMin = (typeof resolveChunkDurationMin === 'function') ? resolveChunkDurationMin() : 50;

  var eveningReclaimed = 0;
  for (var ed = 0; ed < nearTermDays; ed++) {
    if ((stats.totalMinutesReclaimed + eveningReclaimed) >= minutesNeeded) break;
    var evDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ed);
    var evInvs = (typeof getFreeIntervalsForDay === 'function') ? getFreeIntervalsForDay(calendar, evDay, { allowEvening: true }) : [];
    evInvs.forEach(function(inv) {
      /* In minutes: with the evening window opening at 21:30, `getHours()`
         returned 21 and the test `21 >= 21.5` was false, so the very interval
         the window was opened for was skipped. */
      var _evStartMin = inv.start.getHours() * 60 + inv.start.getMinutes();
      if (_evStartMin >= Math.round(eveningStartHour * 60) && _evStartMin < Math.round(eveningEndHour * 60) && inv.durationMin >= eveningChunkMin) {
        eveningReclaimed += eveningChunkMin;
        stats.operations.push("Opened evening window on Day +" + ed);
      }
    });
  }

  stats.totalMinutesReclaimed += eveningReclaimed;
  if (stats.totalMinutesReclaimed >= minutesNeeded) {
    stats.remainingDeficitHours = 0;
    stats.status = (typeof SCHEDULE_STATUS !== 'undefined') ? SCHEDULE_STATUS.AT_RISK : "AT_RISK";
    Logger.log("⚠️ Deficit resolved via Evening Buffer Expansion. Status: AT_RISK");
    return stats;
  }

  /* STEP 4 (bounded compression) is GONE (Q75, 2026-10-03). It cut every upcoming planned block down to 40 min after
     the planner had finished, "releasing" minutes that nothing read: the student lost study time each night and had
     to press Replan to get whole blocks back, which the next background run cut again. The planner sizes blocks. */

  var remainingDeficit = Math.max(0, minutesNeeded - stats.totalMinutesReclaimed);
  stats.remainingDeficitHours = Math.round((remainingDeficit / 60) * 10) / 10;

  if (stats.remainingDeficitHours <= 0) {
    stats.status = (typeof SCHEDULE_STATUS !== 'undefined') ? SCHEDULE_STATUS.AT_RISK : "AT_RISK";
  } else {
    stats.status = (typeof SCHEDULE_STATUS !== 'undefined') ? SCHEDULE_STATUS.INFEASIBLE : "INFEASIBLE";
    stats.infeasible = true;
    _postImpossibleScheduleWarning(calendar, stats.remainingDeficitHours, deficitHours, (stats.totalMinutesReclaimed / 60));
  }

  Logger.log("=== CAPACITY RECOVERY FINISHED: Status=" + stats.status + " | Reclaimed=" + stats.totalMinutesReclaimed + "m | Remaining Deficit=" + stats.remainingDeficitHours + "h ===");
  return stats;
}

/**
 * Compatibility alias for legacy callers and tests.
 */
function executeCannibalizationPass(deficitHours, opts) {
  return executeCapacityRecovery(deficitHours, opts);
}

function _postImpossibleScheduleWarning(calendar, deficitHours, totalDebtHours, totalCapacityHours) {
  var props = PropertiesService.getScriptProperties();
  var existingWarningId = props.getProperty('CURRENT_WARNING_BANNER_ID');
  if (existingWarningId) {
    try {
      var oldEvent = calendar.getEventById(existingWarningId);
      if (oldEvent && /^🚨\s*IMPOSSIBLE/i.test(oldEvent.getTitle() || "")) oldEvent.deleteEvent();
    } catch(e) {}
    props.deleteProperty('CURRENT_WARNING_BANNER_ID');
  }

  // Purge legacy impossible warning banners
  var today = new Date();
  var dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0);
  var dayEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59);
  try {
    calendar.getEvents(dayStart, dayEnd).forEach(function(ev) {
      if (ev.isAllDayEvent() && /^🚨\s*IMPOSSIBLE/i.test(ev.getTitle() || "")) {
        try { ev.deleteEvent(); } catch(e) {}
      }
    });
  } catch(e) {}

  // Refresh HUD into Tier 2 (Tomato Red Deficit card)
  if (typeof ensureDailyFatiguePlaceholders === 'function') {
    ensureDailyFatiguePlaceholders(calendar, 1);
  }

  /* Which all-day event is the day's HUD card. `_isDailyHudCard` answers this,
     and answers it by the card's own `SYSTEM:DAILY_HUD` marker first -- a title
     test "silently recognises only the states its author thought of" (rules.js),
     which is how the copy this replaces came to be missing 🚨 while its
     siblings had it. One question, one answer. */
  var hud = calendar.getEvents(dayStart, dayEnd).filter(function(e) {
    if (!e.isAllDayEvent()) return false;
    if (typeof _isDailyHudCard === 'function') return _isDailyHudCard(e);
    return (typeof HUD_CARD_TITLE_PATTERN !== 'undefined')
      && HUD_CARD_TITLE_PATTERN.test(e.getTitle() || '');
  })[0];
  if (hud) {
    props.setProperty('CURRENT_WARNING_BANNER_ID', hud.getId());
  }

  Logger.log("🚨 Refreshed Universal Single Daily HUD for Infeasible Schedule (" + deficitHours + "h deficit)");
}

function _draftExtensionEmailIfInfeasible(deficitHours) {
  // Decoupled from automatic runs per Council Consensus.
  // Can be manually triggered on demand.
  Logger.log("ℹ️ Infeasibility detected (" + deficitHours + "h). Extension request draft available on demand.");
}

/**
 * Executes the 3-Day Blackout Rebase Protocol.
 * When the student returns after days of absence (>24-36h):
 * 1. Throws away stale, expired study blocks (does not pile up false debt).
 * 2. Purges stale debt backlogs from the blackout window.
 * 3. Audits live Canvas submissions & TimeEdit schedule.
 * 4. Regenerates a forward-looking plan starting from TODAY.
 */
function runBlackoutRebase(opts) {
  opts = opts || {};
  var calendar = _getDebtCalendar();
  var sessionMap = getSessionMap();
  var now = _getDebtNow();
  var nowMs = now.getTime();
  var stats = { purgedPastBlocks: 0, clearedDebtMin: 0, rebased: true };

  // 1. Purge all unobserved past study blocks older than 12h
  var cutoffMs = nowMs - (12 * 3600000);
  for (var key in sessionMap) {
    if (key === "MANUAL_DEBT_RECORD") continue;
    var b = sessionMap[key];
    var endMs = b.endMs || (b.plannedEnd ? new Date(b.plannedEnd).getTime() : 0);
    if (endMs > 0 && endMs < cutoffMs && !b.reflectionProcessed) {
      if (b.userModified && b.overrideUntil && nowMs < b.overrideUntil) {
        continue; // 24h Temporary Trust Contract active: Never purge human-locked sessions
      }
      if (b.debtMinutes) stats.clearedDebtMin += b.debtMinutes;
      delete sessionMap[key];
      stats.purgedPastBlocks++;
    }
  }

  // 2. Clear artificial manual debt explosion
  if (sessionMap["MANUAL_DEBT_RECORD"] && opts.clearManualDebt) {
    stats.clearedDebtMin += (sessionMap["MANUAL_DEBT_RECORD"].debtMinutes || 0);
    delete sessionMap["MANUAL_DEBT_RECORD"];
  }
  saveSessionMap(sessionMap);

  // 3. Sync external ground truth
  if (typeof syncAssignmentState === "function") {
    try { syncAssignmentState(); } catch(e) {}
  }
  if (typeof syncTimeEdit === "function") {
    try { syncTimeEdit(); } catch(e) {}
  }

  // 4. Refresh Daily HUD with calm Welcome Back rebase state
  if (typeof ensureDailyFatiguePlaceholders === "function") {
    try { ensureDailyFatiguePlaceholders(calendar, 3); } catch(e) {}
  }

  Logger.log("=== BLACKOUT REBASE COMPLETE: Purged " + stats.purgedPastBlocks + " stale blocks, cleared " + (stats.clearedDebtMin / 60) + "h debt ===");
  return stats;
}

function checkScheduleFeasibility(debtHours) {
  var calendar = _getDebtCalendar();
  var scriptProperties = PropertiesService.getScriptProperties();
  var existingWarningId = scriptProperties.getProperty('CURRENT_WARNING_BANNER_ID');
  
  if (existingWarningId) {
    try {
      var oldWarning = calendar.getEventById(existingWarningId);
      if (oldWarning) oldWarning.deleteEvent();
    } catch (e) {}
    scriptProperties.deleteProperty('CURRENT_WARNING_BANNER_ID');
  }
  
  var infeasibleDeficit = 0;
  if (typeof listOpenAssignmentRecords === 'function') {
    var openRecs = listOpenAssignmentRecords();
    var now = new Date();
    for (var oi = 0; oi < openRecs.length; oi++) {
      var oRec = openRecs[oi];
      if (typeof getAssignmentUrgency === 'function') {
        var urg = getAssignmentUrgency(oRec, now);
        if (urg && urg.infeasible) {
          infeasibleDeficit += Math.round((urg.remainingHours - urg.remainingDays * 5.0) * 10) / 10;
        }
      }
    }
  }

  if (infeasibleDeficit <= 0) return;
  
  return executeCapacityRecovery(infeasibleDeficit);
}


/**
 * Detects manual debt adjustments from:
 * 1. Any all-day event titled "+5h", "-2h", "debt +3h", "missed 4h", etc.
 * 2. Any "+5h" or "-2h" typed directly into a 🔋 Fatigue card's notes.
 */
function listActiveDebtAdjustments(opts) {
  opts = opts || {};
  var calendar = _getDebtCalendar();
  var now = _getDebtNow();
  var windowStart = opts.startDate || new Date(now.getFullYear() - 1, 0, 1);
  var windowEnd = opts.endDate || new Date(now.getFullYear() + 1, 0, 1);
  
  var events = calendar.getEvents(windowStart, windowEnd).filter(function(e) {
    if (!e.isAllDayEvent()) return false;
    var rawTitle = e.getTitle() || "";
    var isTest = /^\[TEST-[^\]]+\]/i.test(rawTitle);
    
    if (opts.onlyTests && !isTest) return false;
    if (!opts.includeTests && !opts.onlyTests && isTest) return false;

    var cleanTitle = rawTitle.replace(/^\[TEST-[^\]]+\]\s*/i, "");
    
    // Check 1: Standalone all-day event title matches +5h, -2h, debt +3h, etc.
    var isStandaloneAdj = (typeof DEBT_ADJUSTMENT_TITLE_PATTERN !== 'undefined') && 
                          DEBT_ADJUSTMENT_TITLE_PATTERN.test(cleanTitle) &&
                          cleanTitle.indexOf("🔋") === -1 &&
                          cleanTitle.indexOf("🍌") === -1;

    // Check 2: Typed inside a Fatigue card description
    var isFatigueCard = /🔋/i.test(cleanTitle);
    var hasDescAdj = false;
    if (isFatigueCard) {
      var desc = e.getDescription() || "";
      var uZone = _extractUserZoneText(desc);
      hasDescAdj = (typeof DEBT_ADJUSTMENT_TITLE_PATTERN !== 'undefined') && DEBT_ADJUSTMENT_TITLE_PATTERN.test(uZone);
    }

    return isStandaloneAdj || hasDescAdj;
  });

  var adjustments = [];

  events.forEach(function(e) {
    var rawTitle = e.getTitle() || "";
    var cleanTitle = rawTitle.replace(/^\[TEST-[^\]]+\]\s*/i, "");

    // Case 1: Standalone all-day event
    if (cleanTitle.indexOf("🔋") === -1) {
      var match = cleanTitle.match(DEBT_ADJUSTMENT_TITLE_PATTERN);
      if (match) {
        adjustments.push({
          eventId: e.getId(),
          isFatigueNote: false,
          title: cleanTitle,
          date: e.getStartTime().toISOString().slice(0, 10),
          hours: parseFloat(match[1])
        });
      }
    } 
    // Case 2: In-card note inside Fatigue card
    else {
      var desc = e.getDescription() || "";
      var uZone = _extractUserZoneText(desc);
      var match2 = uZone.match(DEBT_ADJUSTMENT_TITLE_PATTERN);
      if (match2) {
        var hours = parseFloat(match2[1]);
        // Clean out the +Xh command line from the fatigue card's user zone so it doesn't repeat
        var cleanedDesc = desc.replace(match2[0], "").trim();
        e.setDescription(cleanedDesc);

        adjustments.push({
          eventId: e.getId(),
          isFatigueNote: true,
          title: "Fatigue Note (" + match2[0] + ")",
          date: e.getStartTime().toISOString().slice(0, 10),
          hours: hours
        });
      }
    }
  });

  return adjustments;
}


function calculateScheduleDebt(opts) {
  opts = opts || {};
  var sessionMap = getSessionMap();
  var totalDebtMinutes = 0;
  
  if (sessionMap) {
    for (var key in sessionMap) {
      var block = sessionMap[key];
      if (block.reflection === 'stuck' || block.sessionType === 'manual_debt') {
        // Item 3.2: Suppress secondary review debt if parent lecture debt is already recorded
        if (key.indexOf("REVIEW:") === 0 || key.indexOf("REVIEW_DEBT:") === 0) {
          var parentUid = key.replace(/^(?:REVIEW:|REVIEW_DEBT:)/, "");
          if (sessionMap["LECTURE_DEBT:" + parentUid]) {
            continue;
          }
        }
        if (typeof block.debtMinutes === 'number' && !isNaN(block.debtMinutes)) {
          totalDebtMinutes += block.debtMinutes;
        } else {
          var startMs = new Date(block.plannedStart).getTime();
          var endMs = new Date(block.plannedEnd).getTime();
          var durationMins = Math.round((endMs - startMs) / (1000 * 60));
          if (!isNaN(durationMins)) {
            totalDebtMinutes += durationMins;
          }
        }
      }
    }
  }
  
  return Math.round((totalDebtMinutes / 60) * 10) / 10;
}


/* ── What kind of debt a session is ────────────────────────────────────────
   One definition, asked by both the totals and the catch-up order. The three
   kinds are the ones the planner can tell apart from what a session record
   actually carries, and each is named from the user's side of the screen.

   The lecture family is the family this file already used: the suppression in
   `_debtScan` below groups `REVIEW:` and `REVIEW_DEBT:` under a parent
   `LECTURE_DEBT:`, so all three are one thing — material a lecture left owed.
   `manual_debt` is what a ⏰ Debt Adjustment writes. Everything else is a block
   that was missed, skipped, or moved out of the way.

   The classification reads the session KEY and TYPE only. It deliberately does
   not match words in the free-text `reason`: a reason string is written for a
   human and improves as the prose improves, and keying behaviour to it is the
   defect the event-type work removed elsewhere in this project.
   ────────────────────────────────────────────────────────────────────────── */
var DEBT_KIND_MISSED_LECTURE = 'missed_lecture';
var DEBT_KIND_MISSED_BLOCK = 'missed_block';
var DEBT_KIND_DECLARED = 'declared';

function _debtKindOf(key, block) {
  if (block && block.sessionType === 'manual_debt') return DEBT_KIND_DECLARED;
  var k = String(key || '');
  if (k.indexOf('LECTURE_DEBT:') === 0 || k.indexOf('REVIEW_DEBT:') === 0 || k.indexOf('REVIEW:') === 0) {
    return DEBT_KIND_MISSED_LECTURE;
  }
  return DEBT_KIND_MISSED_BLOCK;
}

/**
 * Every owed minute, summed by course AND by kind of debt.
 *
 * This is the single scan. `calculateScheduleDebtByCourse` projects it to hours
 * and `debtPriorityEntries` orders it, so the totals and the ordering cannot
 * disagree about what is owed — which they would if each walked the session map
 * with its own copy of the suppression rule below.
 *
 * @param {Object=} opts
 * @param {boolean=} opts.ignoreManualAdjustments Exclude ⏰ Debt Adjustment
 *        records. The parameter was accepted and read by nothing: every caller
 *        got manual debt included whatever it asked for, so a caller that wanted
 *        it excluded could not have it and had no way to find out. It is
 *        honoured here, which is the only place a scan happens.
 * @returns {Object} course → {totalMin, kinds: {kind: minutes}}
 */
function _debtScan(opts) {
  opts = opts || {};
  var sessionMap = getSessionMap();
  var byCourse = {};

  if (sessionMap) {
    for (var key in sessionMap) {
      var block = sessionMap[key];
      if (block.reflection === 'stuck' || block.sessionType === 'manual_debt') {
        // Item 3.2: Suppress secondary review debt if parent lecture debt is already recorded
        if (key.indexOf("REVIEW:") === 0 || key.indexOf("REVIEW_DEBT:") === 0) {
          var parentUid = key.replace(/^(?:REVIEW:|REVIEW_DEBT:)/, "");
          if (sessionMap["LECTURE_DEBT:" + parentUid]) {
            continue;
          }
        }
        var kind = _debtKindOf(key, block);
        if (opts.ignoreManualAdjustments && kind === DEBT_KIND_DECLARED) continue;

        var durationMins;
        if (typeof block.debtMinutes === 'number' && !isNaN(block.debtMinutes)) {
          durationMins = block.debtMinutes;
        } else {
          var startMs = new Date(block.plannedStart).getTime();
          var endMs = new Date(block.plannedEnd).getTime();
          durationMins = Math.round((endMs - startMs) / (1000 * 60));
        }

        if (!isNaN(durationMins) && durationMins > 0) {
          var courseKey = _debtCourseKey(block.course);
          if (!byCourse[courseKey]) byCourse[courseKey] = { totalMin: 0, quietMin: 0, kinds: {}, items: [] };
          byCourse[courseKey].totalMin += durationMins;
          /* CATCH-UP IS BOOKED ONLY WHEN ASKED (2026-09-29: "get rid of the catch-up blocks, they ate up the whole day
             tomorrow when I should be studying for the exam and hand-ins next week"). Every debt is owed and listed,
             but quiet -- never placed by itself (debtTasksForEngine) -- until the student presses "Book time" on it
             (book_debt sets `booked`). The unbooked future catch-up blocks are then orphans, and the engine's
             orphan sweep takes them off the calendar on its next run; a block the student dragged (locked) stays. */
          var quiet = block.booked !== true;
          if (quiet) byCourse[courseKey].quietMin += durationMins;
          byCourse[courseKey].kinds[kind] = (byCourse[courseKey].kinds[kind] || 0) + durationMins;
          if (!byCourse[courseKey].counts) byCourse[courseKey].counts = {};
          // for the title's words, what the record is for by its key (the ranking keeps _debtKindOf)
          var what = /^LECTURE_DEBT:/.test(key) ? 'missed_lecture' : /^(?:REVIEW_DEBT|REVIEW):/.test(key) ? 'review' : kind;
          if (!quiet) byCourse[courseKey].counts[what] = (byCourse[courseKey].counts[what] || 0) + 1;
          /* each record, so the student can see where a catch-up came from and remove one (2026-09-27: "what is the
             AI catch-up thing, why can't I delete it") */
          byCourse[courseKey].items.push({ key: key, minutes: durationMins, kind: kind, quiet: quiet,
            reason: block.reason || block.title || null, at: block.plannedStart || block.createdAt || null });
        }
      }
    }
  }

  return byCourse;
}

/* THE COURSE A DEBT RECORD IS OWED TO, NEVER A LECTURE TITLE (2026-09-28, "catch-up should never be ambiguous, I
   should see what course it is from on the calendar"). Some writers filed a record under the lecture's title
   ("Prestanda · Föreläsning"), so its catch-up was titled "Catch-Up · Prestanda · Föreläsning Recovery" and the app
   could not say which course it was. Read-time only: the record keeps what it holds. A label that names an enrolled
   course (its tag, first) is that course; anything else stays as it was. */
function _debtCourseKey(label) {
  var s = String(label || '').trim();
  if (!s) return 'General';
  if (typeof isEnrolledCourseTag === 'function' && isEnrolledCourseTag(s.toUpperCase())) return s.toUpperCase();
  var tag = (typeof extractCourseTag === 'function') ? extractCourseTag(s) : null;
  if (tag && tag !== 'General' && typeof isEnrolledCourseTag === 'function' && isEnrolledCourseTag(String(tag).toUpperCase())) return String(tag).toUpperCase();
  var head = s.split(/\s*[·:|-]\s*/)[0];
  if (head && typeof isEnrolledCourseTag === 'function' && isEnrolledCourseTag(head.toUpperCase())) return head.toUpperCase();
  return s;
}

/* What a course's catch-up is for, in a few words, for its calendar title: "missed lecture", "2 missed lectures",
   "missed lecture and a missed block". From the debt kinds only (never free text). */
function catchupWhat(counts) {
  counts = counts || {};
  var parts = [];
  var nL = counts.missed_lecture || 0, nR = counts.review || 0, nB = counts.missed_block || 0, nD = counts.declared || 0;
  if (nL) parts.push(nL === 1 ? 'missed lecture' : nL + ' missed lectures');
  if (nR) parts.push(nR === 1 ? 'a lecture review' : nR + ' lecture reviews');
  if (nB) parts.push(nB === 1 ? 'a missed block' : nB + ' missed blocks');
  if (nD) parts.push(nD === 1 ? 'time you added' : nD + ' additions');
  return parts.length ? parts.join(' and ') : '';
}

function calculateScheduleDebtByCourse(opts) {
  var byCourse = _debtScan(opts);
  var result = {};
  for (var course in byCourse) {
    result[course] = Math.round((byCourse[course].totalMin / 60) * 10) / 10;
  }
  return result;
}

/**
 * The settings row that holds each kind's rank, and the value used when the
 * registry cannot be reached (a Node test loading this file alone).
 *
 * The fallbacks are asserted equal to the registry defaults by a test, so they
 * are not a second opinion about the shipped order — the same discipline the
 * chunker's `POMODORO_WORK_MIN` fallback follows.
 */
var _DEBT_RANK_KEY = {
  missed_lecture: 'DEBT_RANK_MISSED_LECTURE',
  missed_block: 'DEBT_RANK_MISSED_BLOCK',
  declared: 'DEBT_RANK_DECLARED'
};
var _DEBT_RANK_DEFAULT = { missed_lecture: 1, missed_block: 2, declared: 3 };

/** The rank a kind of debt has been given. Lower goes first. */
function _debtRankFor(kind) {
  var fb = _DEBT_RANK_DEFAULT[kind];
  if (fb === undefined) return 9;
  var bag = null;
  try { if (typeof getSystemPolicies === 'function') bag = getSystemPolicies(); } catch (e) { bag = null; }
  if (!bag) return fb;
  var n = Number(bag[_DEBT_RANK_KEY[kind]]);
  return (isFinite(n) && n >= 1) ? n : fb;
}

/**
 * The courses owed work, in the order they should be caught up.
 *
 * The user's requirement, stated 2026-09-16: "the review I owe from the lecture
 * I missed" comes before "an assignment with a hand-in deadline generally", and
 * "it depends on the pace that you're doing it and how much the work is". So the
 * order is the kind's rank first, then the LARGER debt, then the course name.
 *
 * Each course takes the rank of its most urgent kind, because that is the
 * question the order answers: "what is the first thing I owe here?" A course
 * with two hours of missed lecture and forty hours of missed blocks is a course
 * with a missed lecture in it.
 *
 * The name is the last key so the result is total. Without it, two courses
 * equal on rank and minutes would be ordered by whatever the session map
 * happened to enumerate first, which is exactly the accidental ordering this
 * function replaces — and an ordering that changes when an unrelated record is
 * added is not one anybody can reason about or test.
 *
 * @param {Object=} opts Passed through to `_debtScan`.
 * @returns {Array<{course:string, totalMin:number, kinds:Object, rank:number}>}
 */
function debtPriorityEntries(opts) {
  var byCourse = _debtScan(opts);
  var entries = [];
  for (var course in byCourse) {
    var rec = byCourse[course];
    if (rec.totalMin <= 0) continue;
    var rank = 9;
    for (var kind in rec.kinds) {
      if (rec.kinds[kind] > 0) rank = Math.min(rank, _debtRankFor(kind));
    }
    entries.push({ course: course, totalMin: rec.totalMin, quietMin: rec.quietMin || 0, kinds: rec.kinds, counts: rec.counts || {}, rank: rank, items: rec.items || [] });
  }
  entries.sort(function (a, b) {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.totalMin !== b.totalMin) return b.totalMin - a.totalMin;
    if (a.course === b.course) return 0;
    return a.course < b.course ? -1 : 1;
  });
  return entries;
}


var _catchupMetaCache = {};
/**
 * Builds rich, unambiguous Catch-Up block description and discovers lecture context.
 */
function _buildRichCatchupDescription(calendar, now, courseLabel) {
  if (_catchupMetaCache[courseLabel]) {
    return _catchupMetaCache[courseLabel];
  }

  var courseReasons = [];
  var sm = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  for (var sk in sm) {
    var sRec = sm[sk];
    if (sRec && (sRec.course === courseLabel || (courseLabel === "General" && sRec.course)) && sRec.reason) {
      courseReasons.push(sRec.reason);
    }
  }
  var primaryReason = courseReasons.length > 0 
    ? courseReasons[courseReasons.length - 1] 
    : "Accumulated study debt / missed material";

  var courseLinks = [];
  var courseLocation = "";

  // 1. Fast path: check TIMEEDIT_UID_MAP in memory/properties first (0 calendar round-trips)
  try {
    var props = (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) ? PropertiesService.getScriptProperties() : null;
    var teMap = props ? getUidMap() : {};
    for (var uidKey in teMap) {
      var item = teMap[uidKey];
      if (item && item.location && (uidKey.indexOf(courseLabel) === 0 || (item.title && item.title.indexOf(courseLabel) !== -1))) {
        courseLocation = item.location;
        break;
      }
    }
  } catch(e) {}

  // 2. Fallback: tight 2-day search if location not found
  if (!courseLocation) {
    try {
      var scanPast = new Date(now.getTime() - 2 * 24 * 3600000);
      var scanFuture = new Date(now.getTime() + 2 * 24 * 3600000);
      var recentEvs = calendar.getEvents(scanPast, scanFuture).filter(function(e) {
        var t = e.getTitle() || "";
        /* The course name, or any academic occasion at all -- the registry's
           answer, not a two-word regex. This harvests a course's location and
           links, so a lab or a seminar of the right course is as valid a source
           as a lecture, and a type the user invented works with no code change. */
        return (t.indexOf(courseLabel) !== -1 || (((typeof isNamedAcademicTitle === 'function') ? isNamedAcademicTitle(t) : false))) && !e.isAllDayEvent();
      });
      for (var rei = 0; rei < recentEvs.length; rei++) {
        var rEvItem = recentEvs[rei];
        if (!courseLocation && rEvItem.getLocation()) courseLocation = rEvItem.getLocation();
        var rDesc = rEvItem.getDescription() || "";
        var foundUrls = rDesc.match(/https?:\/\/[^\s\)\"\>]+/g) || [];
        foundUrls.forEach(function(u) {
          if (courseLinks.indexOf(u) === -1 && courseLinks.length < 3) courseLinks.push(u);
        });
        if (courseLinks.length >= 2 && courseLocation) break;
      }
    } catch(e) {}
  }

  /* The pacing line and the routine under it were fixed text -- "Max 2/day",
     "(50m Focus + 10m Break)", "Weekend start after noon", and three bands at
     00-30 / 30-45 / 45-50. Every one of those is a setting: the per-day block
     cap, the focus chunk, the break between chunks, and the weekend start hour.
     The text said the shipped numbers whatever the user had chosen, so the block
     described a plan nobody was following. The break was wrong out of the box:
     it said 10m and the shipped default is 5m.
     The three bands are 60% / 90% / 100% of the focus chunk, which at the shipped
     50 minutes gives 0-30, 30-45, 45-50 -- the same text, now derived. */
  var pacingMax = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('MAX_CATCHUP_BLOCKS_PER_DAY', 2) : 2;
  var pacingRhythm = (typeof pomodoroRhythmFor === 'function')
    ? pomodoroRhythmFor(courseLabel) : { workMin: 50, breakMin: 5 };
  var pacingWorkMin = pacingRhythm.workMin;
  var pacingBand1 = Math.round(pacingWorkMin * 0.6);
  var pacingBand2 = Math.round(pacingWorkMin * 0.9);
  /* Printed as a clock time by the same helper the settings screen binds its
     <input type="time"> to, not by String() here. An 'hour' row coerces to a
     NUMBER -- WEEKEND_START_HOUR resolves to 12, not "12:00" -- so the raw value
     read "Weekend start after 12" while every screen the user sees said 12:00.
     One formatter, one reading. */
  var pacingWeekendHour = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('WEEKEND_START_HOUR', 12) : 12;
  var pacingWeekend = (typeof _hourToClock === 'function')
    ? _hourToClock(pacingWeekendHour, '12:00') : '12:00';

  var catchupDesc = 
    "🫐 DEBT CATCH-UP SESSION · [" + courseLabel + "]\n" +
    "🎯 Objective: Recover missed material & resolve study friction\n" +
    "⚠️ Triggered by: " + primaryReason + "\n" +
    (courseLocation ? ("📍 Campus/Room Context: " + courseLocation + "\n") : "") +
    (courseLinks.length > 0 ? ("🔗 Course Resources & Links:\n" + courseLinks.map(function(l) { return "  ↳ " + l; }).join('\n') + "\n") : "") +
    "🧭 Pacing: Max " + pacingMax + "/day (" + pacingWorkMin + "m Focus + " + pacingRhythm.breakMin + "m Break) · Weekend start after " + pacingWeekend + "\n\n" +
    "📋 Recommended " + pacingWorkMin + "m Catch-Up Routine:\n" +
    "• [ ] 00–" + pacingBand1 + "m: Review lecture recording / lecture slides (1.25x speed)\n" +
    "• [ ] " + pacingBand1 + "–" + pacingBand2 + "m: Work through 1 practical example or key theorem\n" +
    "• [ ] " + pacingBand2 + "–" + pacingWorkMin + "m: Summarize 3 core takeaways in notes below\n\n" +
    "──────────────\n" +
    "✍️ Notes & Reflection (Type below if any):\n\n\n" +
    "──────────────\n" +
    "💡 Feedback Commands:\n" +
    "• Type #flow or #resolved when finished (automatically clears debt!)\n" +
    "• Type #stuck if still struggling (re-evaluates backlog)";

  var res = { desc: catchupDesc, location: courseLocation };
  _catchupMetaCache[courseLabel] = res;
  return res;
}


/**
 * findNextLectureStartMs — when does this course next meet?
 *
 * This is the deadline a catch-up block exists to beat. Catch-up for a missed
 * lecture is worth something only before the NEXT lecture in that course:
 * placed after it, the student studies material the course has already moved
 * past, which is work with no purpose rather than work that is merely late.
 *
 * Measured before this existed, by `_probe_catchup_anchor.js`: with Wednesday
 * committed end to end end and the next Matris lecture on Thursday at 10:00 --
 * and Thursday 08:00-10:00 genuinely free -- all four catch-up blocks landed at
 * Thursday 12:10, Thursday 13:05, Friday 10:00 and Friday 10:55. Every one of
 * them was after the lecture it was supposed to prepare for, and the free hour
 * before the lecture went unused. The packer hugs anchors, so the slot right
 * after a lecture is the most attractive one on the day; without a deadline
 * there is nothing to tell it not to take that slot.
 *
 * Course identity is `resolveCourseFromRawText`, the same resolver the rest of
 * the engine reads a course out of a title with -- container tokens when the
 * user declared them, the SSOT seed bank otherwise. Nothing here knows the shape
 * of a lecture title, so a course the user names tomorrow matches by the tokens
 * they gave it, not by anything this function expects.
 *
 * Returns null when nothing matches, and the caller then behaves exactly as it
 * did before. That is the safe direction: a missing anchor costs nothing, while
 * a *wrong* anchor would forbid the only slot a day had and silently drop the
 * block.
 *
 * THE SCAN WINDOW IS THE PLANNING HORIZON, NOT `NEAR_TERM_DAYS`. Those are
 * two different questions and using one key for both was a defect. `near_term_days`
 * is the near-term recovery window -- a PACING setting, about how far ahead the
 * student wants to work on debt. How far ahead the timetable reaches is a
 * property of the timetable. A course that meets weekly has its next meeting
 * seven days out; a three-day scan returns null for it, the caller falls back to
 * the window end, and a week of runway is compressed into three days -- the
 * engine then reports a capacity deficit the timetable never asked for. So the
 * scan reaches the planning horizon and the deadline is the lecture it finds.
 *
 * A course with no lecture ahead still returns null, and the caller keeps its own
 * fallback. That is the case this was originally written for and it is unchanged.
 *
 * @param {CalendarApp.Calendar} calendar
 * @param {string} courseLabel
 * @param {number} fromMs
 * @returns {number|null} the next lecture's start, or null
 */
/* The window findNextLectureStartMs searches: from `fromMs` to the planning horizon. Null when the read fails. */
function _lectureScanFrom(calendar, fromMs) {
  var days = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('PLANNING_HORIZON_DAYS', 35) : 35;
  try { return calendar.getEvents(new Date(fromMs), new Date(fromMs + days * 86400000)) || []; }
  catch (e) { return null; }
}

function findNextLectureStartMs(calendar, courseLabel, fromMs, scanned) {
  if (!calendar || !courseLabel) return null;
  if (typeof resolveCourseFromRawText !== 'function') return null;

  /* `scanned` (optional, F-45): the caller's read of this same window, from `_lectureScanFrom`. debtTasksForEngine
     asks once per indebted course, and each ask used to read the whole planning horizon again. */
  var events = scanned || _lectureScanFrom(calendar, fromMs);
  if (!events) return null;

  var want = String(courseLabel).toLowerCase();
  var best = null;
  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (!ev || (typeof ev.isAllDayEvent === 'function' && ev.isAllDayEvent())) continue;
    if (typeof ev.getStartTime !== 'function') continue;
    var startMs = ev.getStartTime().getTime();
    if (startMs <= fromMs) continue;
    if (best !== null && startMs >= best) continue;

    var title = (typeof ev.getTitle === 'function') ? (ev.getTitle() || '') : '';

    /* Our own placed work is not a lecture. `isStudyBlockTitle` is the predicate
       every other reader tells the two apart with, so a catch-up block already
       on the calendar cannot anchor the next catch-up block to itself. */
    if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(title)) continue;

    /* The body is read, not just the title, because the door that INGESTS a
       lecture reads it (module1b_canvas.js:203 calls the same function with
       `desc`) and `resolveCourseFromSeedTokens` beneath it concatenates both.
       Passing '' here made one door call an event "Matris" and the other call
       it "General", so the scan skipped its own timetable and the deadline fell
       back to the recovery window. */
    var resolved = resolveCourseFromRawText(title,
      (typeof ev.getDescription === 'function') ? (ev.getDescription() || '') : '');
    if (!resolved || resolved.score <= 0) continue;
    if (String(resolved.code || '').toLowerCase() !== want) continue;

    best = startMs;
  }
  return best;
}


/**
 * Outstanding catch-up debt, expressed as tasks for the one scheduling engine.
 *
 * WHY THIS EXISTS. Catch-up used to be placed by this file's own loop: walk the
 * days, ask `findBestBatchPlacement` for a slot, call `calendar.createEvent`.
 * `scheduling_engine.js` did the same three things for study work with its own
 * ranker, pacer and placer. Both read the calendar, so neither double-booked the
 * other -- but they were two allocations over one week, and
 * `scratch/_probe_dual_scheduler_overlap.js` measures what that costs. With
 * five afternoons of whitespace and 40h of demand between them, running the
 * engine first yields 1300 minutes of placement and running the debt loop first
 * yields 1250. Same days, same demand, same capacity, different plan -- which is
 * the definition of not having one solver.
 *
 * So debt is a task now. It is ordered by `debtPriorityEntries` -- still the one
 * reader of the rank settings -- paced by "Catch-up blocks per day", and placed
 * by the engine's allocator against the same capacity vector, in the same pass
 * as everything else.
 *
 * THE DEADLINE. `dueAtMs` is the bound the old loop already used: the course's
 * next lecture, because catch-up for a missed lecture is worth something only
 * before that course meets again. The old loop also capped its scan at
 * NEAR_TERM_DAYS, so the deadline is the earlier of the two -- the same window,
 * stated once instead of as a loop bound and a `maxEndMs` that had to agree.
 * A course with no upcoming lecture is bounded by the window alone, which is
 * what `maxEndMs = null` meant there.
 *
 * THE TASK CARRIES THE GROSS DEBT, AND THE ENGINE SUBTRACTS WHAT IT ALREADY OWNS. (F-21)
 * This used to subtract the already-scheduled minutes HERE and emit the NET as the
 * task's `totalChunks`. The engine also counts the blocks a task owns, so the
 * debt was subtracted twice and the second count was wrong in a destructive way:
 * with 5 live blocks and a net task of 1 chunk, `_checkDeadlineExtensions` read
 * the surplus as a deadline extension and DELETED it. Measured: 500 minutes of
 * debt, run 1 placed 7 blocks, run 2 deleted 6 of them, run 3 deleted another,
 * and it settled on ONE block. Worse, once a course was fully scheduled its net
 * fell under the gate, the task vanished from the list, and the orphan sweep
 * deleted every block it had just been given.
 *
 * So: a course stays in the list for as long as ANY debt is outstanding, with its
 * gross size, exactly like coursework; the engine subtracts the blocks it owns
 * (scheduling_engine.js, `futureScheduled`) and places only the remainder.
 *
 * `owedMin` is the NET figure (gross less what is already scheduled) and
 * `needsPlacing` is whether it clears MIN_CATCHUP_NEED_MIN. Two callers want the
 * net and not the task: scheduleDebtCatchupBlocks (skip when nothing needs
 * placing) and _reportUnplacedCatchup (how much is still owed). Pinned by
 * scratch/overhaul/probe_f21_catchup_churn.js.
 */
function debtTasksForEngine(opts) {
  opts = opts || {};
  if (typeof debtPriorityEntries !== 'function') return [];

  var now = _getDebtNow();
  var calendar = _getDebtCalendar();
  var nowMs = now.getTime();
  var lectureScan;   // read on first need, then shared by every course below

  var maxBlocksPerDay = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('MAX_CATCHUP_BLOCKS_PER_DAY', 2) : 2;
  /* The gate below which another catch-up block is not worth trying. It is NOT
     the block floor: MIN_VIABLE_CHUNK_MIN says how small a block may be, this
     says when a course is close enough to done to skip. Declared once and asked
     once -- the old loop had a `continue` and a `break` that each had to
     remember to ask the same resolved variable, which is why the guard counts
     both uses. With one allocator there is one place to ask. */
  var minCatchupNeedMin = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('MIN_CATCHUP_NEED_MIN', 30) : 30;
  var nearTermDays = (typeof resolveBoundaryParam === 'function')
    ? resolveBoundaryParam('NEAR_TERM_DAYS', (typeof NEAR_TERM_DAYS !== 'undefined' ? NEAR_TERM_DAYS : 3))
    : 3;

  /* What is already on the calendar for each course, so the same debt is not
     placed twice. One pass over the session map rather than one per course. */
  var scheduledMinByCourse = {};
  var sessionMap = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  for (var k in sessionMap) {
    if (!sessionMap.hasOwnProperty(k)) continue;
    var s = sessionMap[k];
    if (s.sessionType !== 'debt_catchup') continue;
    var sStart = s.startMs || s.plannedStart;
    var sEnd = s.endMs || s.plannedEnd;
    if (!sStart || !sEnd) continue;
    if (new Date(sStart).getTime() <= nowMs) continue;
    var c = s.course || 'General';
    scheduledMinByCourse[c] = (scheduledMinByCourse[c] || 0)
      + Math.round((new Date(sEnd).getTime() - new Date(sStart).getTime()) / 60000);
  }

  var entries = debtPriorityEntries(opts);
  var windowEndMs = nowMs + nearTermDays * 86400000;
  var out = [];

  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (!e || !e.course) continue;
    if (opts.targetCourse && e.course !== opts.targetCourse) continue;

    var grossMin = e.totalMin - (e.quietMin || 0);   // a skipped lecture's quiet debt is never placed by itself
    var owedMin = grossMin - (scheduledMinByCourse[e.course] || 0);
    if (grossMin < minCatchupNeedMin) continue;

    var rhythm = (typeof pomodoroRhythmFor === 'function')
      ? pomodoroRhythmFor(e.course)
      : { workMin: (typeof resolveBoundaryParam === 'function')
            ? resolveBoundaryParam('CHUNK_DURATION_MIN', 50) : 50 };
    var workMin = rhythm.workMin;

    if (lectureScan === undefined) lectureScan = _lectureScanFrom(calendar, nowMs);   // once for every course
    var nextLectureMs = (typeof findNextLectureStartMs === 'function')
      ? findNextLectureStartMs(calendar, e.course, nowMs, lectureScan) : null;
    /* THE DEADLINE IS THE LECTURE. This was `Math.min(nextLectureMs,
       windowEndMs)`, which clamped a lecture five days out back to three even
       when the scan above had found it -- the same conflation of "how far ahead
       the timetable reaches" with "how far ahead the student is working", one
       step later in the same function. `windowEndMs` is still the answer when
       the course has no lecture ahead, which is what it was written for. */
    var dueAtMs = (typeof nextLectureMs === 'number' && isFinite(nextLectureMs))
      ? nextLectureMs
      : windowEndMs;

    var chunks = Math.ceil(grossMin / workMin);
    out.push({
      /* Prefixed so a catch-up task id can never collide with a stored task id,
         and stable across runs so the engine recognises the blocks this task
         already owns on the next pass. */
      id: 'catchup:' + e.course,
      course: e.course,
      title: 'Catch-Up',
      // what it is for, for its calendar title ("🫐 Catch-Up · AI: missed lecture"); the scheduling engine reads it
      what: catchupWhat(e.counts),
      kind: 'catchup',
      dueAtMs: dueAtMs,
      estHours: Math.round((grossMin / 60) * 10) / 10,
      totalChunks: chunks,
      remainingChunks: chunks,
      completedChunks: 0,
      /* The NET, for the two callers that want "what is still unplaced" rather than "what is the debt". */
      owedMin: Math.max(0, Math.round(owedMin)),
      needsPlacing: owedMin >= minCatchupNeedMin,
      /* The user's pacing, carried as the task's own cap. The engine does NOT
         apply its homework emergency unlock to this kind -- see the note in
         _materializeNewBlocks -- so this number is the ceiling it gets. */
      maxDailyChunks: maxBlocksPerDay,
      /* The rank this course's debt earned, carried onto the task so the one
         allocator orders debt by the setting that was written to order it.
         Before the move, this order was the debt loop's iteration order: the
         first course in the list consumed the earliest days. `workRankFor`
         reads a task's own rank ahead of the kind table, so the same number now
         decides the same thing inside the same ranker that places coursework.
         Requirement 9 stops being a property of one loop's `for` statement. */
      workRank: e.rank
    });
  }

  return out;
}

/**
 * Places a course's outstanding catch-up debt.
 *
 * This function is the debt subsystem's ENTRY POINT and no longer its
 * allocator. It does the work the engine does not do -- prune ghost records,
 * evict collided blocks, repair the titles and context of catch-up blocks
 * written by an earlier version -- states the outstanding debt as tasks, and
 * then hands the whole week to `runNewSchedulingEngine`: the one function that
 * decides what goes where, and the one function that writes it.
 *
 * WHY IT DELEGATES. It used to call `computeSchedule` itself and commit the
 * result through its own loop, passing `existingBlocks: []`. The solver was
 * therefore told the week was empty every time and could not see the blocks
 * the previous call had placed. Measured on one calendar and one course owing
 * 600 min with `maxDailyChunks: 2`, entering the function twice in one scope
 * without clearing anything between:
 *
 *     run 1 -> Mon 12:00-12:50, Mon 13:50-14:40    2 chunks, at the cap
 *     run 2 -> Mon 12:50-13:40, Mon 15:35-16:25    2 more, on the same day
 *
 * Four catch-up chunks on a day the task allows two. The engine door, entered
 * the same way, is idempotent -- ten events on the first run and none on the
 * second -- because it reconciles `existingBlocks` from the session records
 * before it solves. That reconciliation is the whole difference, and it is now
 * the only path. `scratch/test_debt_placement_single_allocator.js` asserts it.
 *
 * WHAT IT RETURNS, AND WHY IT IS NOT `res.created`. Every caller logs this
 * number as debt placed. The engine also writes coursework, so returning its
 * total would report the week's study blocks as debt repaid. Only catch-up
 * blocks are counted.
 *
 * LOCKS. This function does not acquire the ScriptLock and never did -- the
 * caller owns it, and two of the callers (`refreshDebtState`,
 * `applyInstantReflection`) are locking entry points. The engine would try to
 * take the same lock, so the call below declares `lockHeld: true`. A caller
 * reaching here without holding it has exactly the exposure it had before the
 * delegation, because this function's own writes never took a lock either; the
 * declaration cannot make anything worse than it was, and it is what stops a
 * lock the caller already holds from becoming a silent "placed nothing".
 *
 * @param {Object=} opts Passed through to the engine and to `debtTasksForEngine`.
 * @returns {number} Catch-up blocks created -- the minutes the ledger moved.
 */
function scheduleDebtCatchupBlocks(opts) {
  opts = opts || {};
  _catchupMetaCache = {};
  pruneGhostCatchupRecords();
  evictCollidedCatchupBlocks();

  var calendar = _getDebtCalendar();
  var now = _getDebtNow();
  _refreshExistingCatchupBlocks(calendar, now);

  var debtTasks = debtTasksForEngine(opts);
  /* A course stays in the list while ANY debt is outstanding (see debtTasksForEngine), so "nothing to do" is
     decided on the NET: is there anything still unplaced worth a block? */
  if (!debtTasks.some(function (t) { return t.needsPlacing; })) {
    Logger.log("--- [DEBUG-CATCHUP] No catch-up debt needs placing. Exiting. ---");
    return 0;
  }

  /* The order these are stated in is Requirement 9 as it lands in this
     subsystem, and the log is how a user sees why a course went first. It is
     the same order it always was -- `debtPriorityEntries` sorted by the rank
     settings -- and it is now also the score the engine sorts by, because each
     task carries its rank (see `workRank` above). Stating the order and using
     the order are one thing, not two. */
  Logger.log("[DEBUG-CATCHUP] Catch-up order: " + debtTasks.map(function (t) {
    return t.course + " (rank " + t.workRank + ", " + t.owedMin + "m unplaced of " + Math.round(t.estHours * 60) + "m)";
  }).join(" -> "));

  if (typeof runNewSchedulingEngine !== 'function') {
    Logger.log("[CATCHUP] runNewSchedulingEngine not found; cannot place debt.");
    return 0;
  }

  Logger.log("--- [DEBUG-CATCHUP] Placing debt for " + debtTasks.length
    + " course(s) through the scheduling engine ---");

  var engineOpts = {};
  for (var ok in opts) {
    if (Object.prototype.hasOwnProperty.call(opts, ok)) engineOpts[ok] = opts[ok];
  }
  engineOpts.lockHeld = true;

  var res = runNewSchedulingEngine(engineOpts);

  /* Only a completed run has a plan, and only a completed run's plan is a
     statement about what is on the calendar. A run that was refused the lock,
     or a dry run, gets no report rather than a wrong one. */
  var plan = (res && res.status === 'complete') ? res.plan : null;
  var newBlocks = (plan && plan.newBlocks) || [];

  var created = 0;
  for (var i = 0; i < newBlocks.length; i++) {
    if (newBlocks[i].kind === 'catchup') created++;
  }

  if (plan) _reportUnplacedCatchup(debtTasks, opts);

  Logger.log("--- [DEBUG-CATCHUP] Finished. Total blocks created: " + created + " ---");
  return created;
}

/**
 * Report catch-up debt that is still outstanding after a placement run.
 *
 * Debt that is not being repaid leaves no block and therefore no session
 * record, so without this the one case the user most needs told about is the
 * one with no trace at all. The placement loop used to write this per day it
 * could not fit; the debt reader reports it per course, which is the same fact
 * at the resolution the debt is actually held at.
 *
 * The figure is read back from the debt reader rather than from the placement,
 * because the placement's numbers describe one run and the reader's describe
 * what is still owed. A course whose debt is now zero is not reported at all --
 * including on a second run, where nothing needed placing and reporting it
 * would be a false alarm about work already done.
 */
function _reportUnplacedCatchup(debtTasks, opts) {
  if (typeof recordEngineDecision !== 'function') return;

  var wantedBefore = {};
  for (var b = 0; b < debtTasks.length; b++) {
    wantedBefore[String(debtTasks[b].course)] = debtTasks[b].owedMin;
  }

  var stillOwedTasks = [];
  try { stillOwedTasks = debtTasksForEngine(opts) || []; } catch (eAfter) { return; }

  for (var a = 0; a < stillOwedTasks.length; a++) {
    var task = stillOwedTasks[a];
    var course = String(task.course || 'Catch-Up');
    var stillOwed = task.owedMin;
    if (!task.needsPlacing || stillOwed <= 0) continue;
    var wanted = (course in wantedBefore) ? wantedBefore[course] : stillOwed;
    var fitted = Math.max(0, wanted - stillOwed);
    try {
      recordEngineDecision('UNPLACEABLE', course,
        'Only ' + fitted + 'm of ' + wanted + 'm of catch-up for ' + course
        + ' could be fitted before ' + Utilities.formatDate(new Date(task.dueAtMs),
          Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'),
        'FAILED');
    } catch (eLogCu) {}
  }
}

/** The rich description for a course's catch-up block, or empty if unavailable. */
function _catchupDescriptionFor(calendar, nowMs, courseLabel) {
  if (typeof _buildRichCatchupDescription !== 'function') return '';
  try { return _buildRichCatchupDescription(calendar, new Date(nowMs), courseLabel).desc; }
  catch (e) { return ''; }
}

/** The course's room/links for a catch-up block, or empty if unavailable. */
function _catchupLocationFor(calendar, nowMs, courseLabel) {
  if (typeof _buildRichCatchupDescription !== 'function') return '';
  try { return _buildRichCatchupDescription(calendar, new Date(nowMs), courseLabel).location || ''; }
  catch (e) { return ''; }
}

/**
 * Repair catch-up blocks that are already on the calendar.
 *
 * This is not a scheduling decision and it did not move to the engine: it
 * rewrites the title and description of blocks written by an earlier version,
 * which the engine will never do because it names a block correctly when it
 * creates it. It survives the move because the blocks it repairs are on real
 * calendars and nothing else would ever go back for them.
 */
function _refreshExistingCatchupBlocks(calendar, now) {
  // In-place refresh and context repair for any existing future catch-up blocks on the calendar
  var scanEnd = new Date(now.getTime() + 7 * 24 * 3600000);
  var nearCatchupEvs = calendar.getEvents(now, scanEnd).filter(function(e) {
    var t = e.getTitle() || "";
    return isCatchUpBlockTitle(t) && !e.isAllDayEvent();
  });

  nearCatchupEvs.forEach(function(existingEv) {
    try {
      var curTitle = existingEv.getTitle() || "";
      var curDesc = existingEv.getDescription() || "";
      var cLabel = "General";
      var m = curTitle.match(/(?:Catch-Up|DEBT CATCH-UP)\s*[·:]\s*([^\s:·]+)/i);
      if (m && m[1]) cLabel = m[1];

      if (cLabel === "General" || curTitle.indexOf("General Recovery") !== -1 || curDesc.indexOf("[General]") !== -1) {
        /* `cLabel` deliberately stays "General" here. This branch used to
           invent a course from the clock -- one name before 13:00, another
           after -- and the invented name is not only a title: it is passed to
           _buildRichCatchupDescription below, which resolves that course's
           location and links and writes them onto the block. A block created for
           no course was therefore handed a real course's room and URLs according
           to the hour it happened to sit at.
           There is nothing to guess: a new block is already labelled from the
           debt record it serves (the course label the placement path names),
           so only a legacy "General Recovery" block reaches
           this branch, and "General" is the honest label for one. The branch
           condition matches "General Recovery", so this is stable across runs. */
        existingEv.setTitle("🫐 Catch-Up · " + cLabel + " Recovery");
      }

      if (curDesc.indexOf("🎯 Objective:") === -1 || curDesc.indexOf("[General]") !== -1) {
        var refreshedMeta = _buildRichCatchupDescription(calendar, now, cLabel);
        existingEv.setDescription(refreshedMeta.desc);
        if (refreshedMeta.location && !existingEv.getLocation()) {
          existingEv.setLocation(refreshedMeta.location);
        }
      }
    } catch(e) {}
  });
}

/**
 * ✨ Offline Study Repayment Operator:
 * Deducts completed study hours from schedule debt and prunes the matching number
 * of future catch-up blocks from Google Calendar.
 */
function executeRepayOfflineDebt(courseName, hoursToRepay) {
  var targetCourse = courseName || "General";
  var hrs = parseFloat(hoursToRepay || 1.0);
  if (isNaN(hrs) || hrs <= 0) hrs = 1.0;

  var minutesToRepay = Math.round(hrs * 60);
  var sessionMap = getSessionMap() || {};
  var rem = minutesToRepay;
  var changed = false;

  // 1. Deduct from specific course stuck blocks / manual debt records
  for (var k in sessionMap) {
    if (rem <= 0) break;
    var b = sessionMap[k];
    if (!b) continue;
    var bCourse = b.course || "General";
    var courseMatches = (targetCourse === "General") ? true : (bCourse === targetCourse || bCourse === "General");

    if (b.sessionType !== "debt_catchup" && (b.reflection === "stuck" || b.sessionType === "manual_debt") && courseMatches) {
      var currentDebt = (typeof b.debtMinutes === "number") ? b.debtMinutes : 50;
      if (currentDebt <= rem) {
        rem -= currentDebt;
        b.reflection = 'resolved';
        b.debtMinutes = 0;
        b.reflectionProcessed = true;
        changed = true;
      } else {
        b.debtMinutes = currentDebt - rem;
        rem = 0;
        changed = true;
      }
    }
  }

  // 2. If any remainder still left, sweep any remaining stuck debt across all courses
  if (rem > 0) {
    for (var k2 in sessionMap) {
      if (rem <= 0) break;
      var b2 = sessionMap[k2];
      if (!b2) continue;
      if (b2.sessionType !== "debt_catchup" && (b2.reflection === "stuck" || b2.sessionType === "manual_debt") && b2.debtMinutes > 0) {
        if (b2.debtMinutes <= rem) {
          rem -= b2.debtMinutes;
          b2.reflection = 'resolved';
          b2.debtMinutes = 0;
          b2.reflectionProcessed = true;
          changed = true;
        } else {
          b2.debtMinutes -= rem;
          rem = 0;
          changed = true;
        }
      }
    }
  }

  if (changed) {
    saveSessionMap(sessionMap);
  }

  // 3. Prune matching number of future scheduled catch-up blocks from Google Calendar
  var calendar = _getDebtCalendar();
  var now = _getDebtNow();
  var scanEnd = new Date(now.getTime() + 14 * 24 * 3600000);
  var futureCatchupEvs = calendar.getEvents(now, scanEnd).filter(function(e) {
    var t = e.getTitle() || "";
    return isCatchUpBlockTitle(t) && !e.isAllDayEvent();
  });

  // Sort latest to earliest so we prune from the end of the week first
  futureCatchupEvs.sort(function(a, b) {
    return b.getStartTime().getTime() - a.getStartTime().getTime();
  });

  var blocksToPrune = Math.min(futureCatchupEvs.length, Math.ceil(minutesToRepay / ((typeof resolveChunkDurationMin === 'function')
    ? resolveChunkDurationMin() : 50)));
  var totalDebtRemaining = calculateScheduleDebt();
  if (totalDebtRemaining <= 0) {
    blocksToPrune = futureCatchupEvs.length; // Clear all if 0 debt left
  }

  var prunedCount = 0;
  for (var pi = 0; pi < blocksToPrune; pi++) {
    var evToPrune = futureCatchupEvs[pi];
    var eId = evToPrune.getId();
    try {
      evToPrune.deleteEvent();
      prunedCount++;
    } catch(e) {}

    // Clean up session map record
    for (var sk in sessionMap) {
      if (sessionMap[sk] && (sessionMap[sk].eventId === eId || sessionMap[sk].calendarEventId === eId)) {
        delete sessionMap[sk];
      }
    }
  }
  if (prunedCount > 0) {
    saveSessionMap(sessionMap);
  }

  // 4. Update HUD Banner
  var finalDebtHours = calculateScheduleDebt();
  if (typeof updateDebtBanner === "function") {
    try { updateDebtBanner(finalDebtHours); } catch(err) {}
  }

  return {
    status: "success",
    repaidHours: hrs,
    course: targetCourse,
    prunedBlocksCount: prunedCount,
    remainingDebtHours: finalDebtHours,
    message: "Repaid " + hrs + "h debt for " + targetCourse + ". Pruned " + prunedCount + " future catch-up block(s) from your calendar. Backlog is now " + finalDebtHours + "h."
  };
}