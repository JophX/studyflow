/**
 * module4_capacity.gs
 * -----------------------------------------------------------------------
 * Manages daily study capacity caps based on fatigue scores and calculates
 * assignment urgency ratios (remainingHours / remainingDays).
 */

// FATIGUE_DAILY_CAP_HOURS — now unified in FATIGUE_PROFILES (rules.gs)
// Use getFatigueDailyCapHours(score) accessor instead
var DEFAULT_DAILY_CAP_HOURS = 5.0;
// FAIRNESS_FLOOR_CHUNKS_PER_ASSIGNMENT_PER_DAY — centralized in rules.gs
// FAIRNESS_COMFORTABLE_URGENCY_THRESHOLD — centralized in rules.gs

function getAssignmentUrgency(rec, now) {
  now = now || ((typeof Clock !== 'undefined') ? Clock.now() : new Date());
  var due = new Date(rec.dueAt);
  var remainingMs = due.getTime() - now.getTime();
  var remainingDays = Math.max(0.08, remainingMs / (24 * 3600000));

  var remainingHours = rec.estHours || DEFAULT_EST_HOURS;
  var urgencyRatio = remainingHours / remainingDays;
  var infeasible = urgencyRatio > getFatigueDailyCapHours(5);

  return {
    urgencyRatio: Math.round(urgencyRatio * 100) / 100,
    remainingDays: Math.round(remainingDays * 10) / 10,
    remainingHours: remainingHours,
    infeasible: infeasible
  };
}

/**
 * Calculates aggregate workload demand vs. available capacity across the near-term runway.
 * Detects schedule infeasibility when cumulative work across multiple assignments exceeds total capacity.
 */
function calculateAggregateRunwayDeficit(now, horizonDays) {
  now = now || ((typeof Clock !== 'undefined') ? Clock.now() : new Date());
  horizonDays = horizonDays || 4;

  if (typeof listOpenAssignmentRecords !== 'function') {
    return { deficitHours: 0, totalWorkHours: 0, totalCapHours: 0 };
  }

  var openRecs = listOpenAssignmentRecords();
  if (!openRecs || openRecs.length === 0) {
    return { deficitHours: 0, totalWorkHours: 0, totalCapHours: 0 };
  }

  var calendar = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var cutoff = new Date(now.getTime() + horizonDays * 24 * 3600000);

  var totalWorkHours = 0;
  var topTaskTitle = "";
  var maxTaskHours = 0;

  var maxHorizonMs = 35 * 24 * 3600000;

  openRecs.forEach(function(rec) {
    var due = new Date(rec.dueAt);
    var diffMs = due.getTime() - now.getTime();
    if (diffMs > 0 && diffMs <= maxHorizonMs) {
      var diffDays = diffMs / (24 * 3600000);
      var alreadyScheduledMin = (rec.deepWorkEventIds || []).reduce(function(sum, id) {
        try {
          var ev = calendar.getEventById(id);
          if (ev) return sum + Math.round((ev.getEndTime().getTime() - ev.getStartTime().getTime()) / 60000);
          return sum;
        } catch(e) { return sum; }
      }, 0);
      var totalNeededMin = (rec.estHours || DEFAULT_EST_HOURS) * 60;
      var remainingHours = Math.max(0, (totalNeededMin - alreadyScheduledMin) / 60);

      // Smooth graduated horizon weighting:
      // <= 4 days (immediate runway): 1.0x weight
      // 4 to 7 days (near runway): 0.7x weight
      // 7 to 14 days (approaching bottleneck): 0.4x weight
      var weight = 1.0;
      if (diffDays > 7) {
        weight = 0.4;
      } else if (diffDays > 4) {
        weight = 0.7;
      }
      totalWorkHours += (remainingHours * weight);

      if (remainingHours > maxTaskHours) {
        maxTaskHours = remainingHours;
        topTaskTitle = rec.title || "Exam";
      }
    }
  });

  var totalCapHours = 0;
  for (var d = 0; d < horizonDays; d++) {
    var targetDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
    var capMin = (typeof getAvailableDailyCapacityMin === 'function')
      ? getAvailableDailyCapacityMin(calendar, targetDay)
      : 300;
    totalCapHours += (capMin / 60);
  }

  var deficit = Math.max(0, Math.round((totalWorkHours - totalCapHours) * 10) / 10);

  return {
    deficitHours: deficit,
    totalWorkHours: Math.round(totalWorkHours * 10) / 10,
    totalCapHours: Math.round(totalCapHours * 10) / 10,
    infeasibleAssignmentTitle: topTaskTitle
  };
}

function getAvailableDailyCapacityMin(calendar, targetDay, opts) {
  opts = opts || {};
  var allowEvening = !!opts.allowEvening;
  var fatigueScore = getFatigueScoreForDay(calendar, targetDay) || DEFAULT_FATIGUE;
  var maxDailyHours = getFatigueDailyCapHours(fatigueScore);
  
  // If evening triage window is allowed, expand daily ceiling by up to 2 hours
  if (allowEvening) {
    maxDailyHours += 2.0;
  }
  var maxDailyMinutes = maxDailyHours * 60;

  var dayStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, 0, 0);
  var dayEnd = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 23, 59, 59);
  var events = calendar.getEvents(dayStart, dayEnd).filter(function(e) { return !e.isAllDayEvent(); });

  var committedMinutes = 0;
  events.forEach(function(e) {
    var title = e.getTitle() || '';
    if ((typeof classify === 'function' && classify(e) === EVENT_TYPE.STUDY_BLOCK) || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(title))) {
      var duration = Math.round((e.getEndTime().getTime() - e.getStartTime().getTime()) / 60000);
      committedMinutes += duration;
    }
  });

  // Calculate actual physical free gaps available on the calendar
  var physicalFreeMin = 0;
  if (typeof getFreeIntervalsForDay === 'function') {
    var intervals = getFreeIntervalsForDay(calendar, targetDay, { allowEvening: allowEvening });
    intervals.forEach(function(inv) { physicalFreeMin += inv.durationMin; });
  } else {
    physicalFreeMin = maxDailyMinutes;
  }

  var remainingCapFromFatigue = Math.max(0, maxDailyMinutes - committedMinutes);
  return Math.min(remainingCapFromFatigue, physicalFreeMin);
}

/**
 * buildCapacityVectorForCalendar — On-demand calendar capacity scanner (zero cache).
 *
 * Scans live calendar events in a single call for [now, now + horizonDays],
 * maps them to plain data, and invokes pure buildCapacityVector().
 *
 * Latency is ~300ms, run once per trigger fire.
 * Eliminates cache invalidation and reality-divergence bugs.
 *
 * @param {CalendarApp.Calendar} calendar - Target Google Calendar instance
 * @param {number} [nowMs] - Current timestamp in ms
 * @param {number} [horizonDays] - Number of days to scan (default 14)
 * @param {Object} [policies] - Scheduling policies (optional)
 * @returns {{ capacityVector: Array, calendarEvents: Array }}
 */
function buildCapacityVectorForCalendar(calendar, nowMs, horizonDays, policies) {
  var now = nowMs ? new Date(nowMs) : ((typeof Clock !== 'undefined') ? Clock.now() : new Date());
  nowMs = now.getTime();
  horizonDays = horizonDays || (policies && policies.PLANNING_HORIZON_DAYS) || (typeof GLOBAL_DEFAULTS !== 'undefined' && GLOBAL_DEFAULTS.PLANNING_HORIZON_DAYS) || 35;

  var windowEnd = new Date(nowMs + horizonDays * 24 * 3600000);
  var rawEvents = [];
  try {
    rawEvents = calendar.getEvents(now, windowEnd) || [];
  } catch(e) {
    if (typeof Logger !== 'undefined') Logger.log("⚠️ Failed to getEvents for capacity vector: " + e);
    rawEvents = [];
  }

  // Filter out all-day events and map to lightweight pure data structures
  var mappedEvents = [];
  for (var i = 0; i < rawEvents.length; i++) {
    var ev = rawEvents[i];
    if (ev.isAllDayEvent && ev.isAllDayEvent()) continue;
    var title = ev.getTitle ? (ev.getTitle() || '') : (ev.title || '');
    var isStudy = false;
    if (typeof isStudyBlockTitle === 'function') {
      isStudy = isStudyBlockTitle(title);
    } else if (typeof classify === 'function') {
      isStudy = (classify(ev) === (typeof EVENT_TYPE !== 'undefined' ? EVENT_TYPE.STUDY_BLOCK : 'STUDY_BLOCK'));
    } else {
      isStudy = /^(🎯|⚡|📌|\[PRE-READ\]|\[REVIEW\]|\[DEEP WORK\])/.test(title);
    }

    var startMs = ev.getStartTime ? ev.getStartTime().getTime() : (ev.startMs || 0);
    var endMs = ev.getEndTime ? ev.getEndTime().getTime() : (ev.endMs || 0);
    var lastUpdatedMs = ev.getLastUpdated ? ev.getLastUpdated().getTime() : (ev.lastUpdatedMs || startMs);
    var id = ev.getId ? ev.getId() : (ev.id || ('ev_' + i));

    mappedEvents.push({
      id: id,
      title: title,
      startMs: startMs,
      endMs: endMs,
      isStudyBlock: isStudy,
      lastUpdatedMs: lastUpdatedMs
    });
  }

  var capacityBuilder = (typeof buildCapacityVector === 'function')
    ? buildCapacityVector
    : (typeof require !== 'undefined' ? require('./scheduling_engine.js').buildCapacityVector : null);

  var vector = capacityBuilder ? capacityBuilder(mappedEvents, nowMs, horizonDays, policies) : [];

  return {
    capacityVector: vector,
    calendarEvents: mappedEvents
  };
}

// ── Module exports for Node.js testing ──
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getAssignmentUrgency: getAssignmentUrgency,
    calculateAggregateRunwayDeficit: calculateAggregateRunwayDeficit,
    getAvailableDailyCapacityMin: getAvailableDailyCapacityMin,
    buildCapacityVectorForCalendar: buildCapacityVectorForCalendar
  };
}