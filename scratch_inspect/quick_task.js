/**
 * quick_task.gs
 * -----------------------------------------------------------------------
 * The Add-Item path: a course assignment typed in from the phone becomes a
 * [DEADLINE]/[EXAM] calendar event, an app task record, and a scheduled plan.
 *
 * WHERE THIS CAME FROM, AND WHY IT MOVED. This function used to live in
 * `tasks_client.js`, a file whose other 225 lines were the Google Tasks API
 * client — list lookup, upsert-with-dedup, status read, delete, backoff. All of
 * that has been removed: the app keeps its own completion state and no longer
 * mirrors into Google Tasks.
 *
 * `createQuickUniversityTask` was the one thing in that file that was never
 * really about Google Tasks. It is the live Add-Item handler (dispatched from
 * `module6_triggers.js` and `module1_timeedit.js`) and it touches exactly three
 * things: the Google CALENDAR, the app's own TASK: record store, and the
 * scheduling engine. It called into the Tasks client only indirectly, through
 * `injectAssignment`, which is now Tasks-free.
 *
 * It was therefore moved here VERBATIM rather than rewritten. The title formula
 * below is asserted character-for-character by `test_exam_allocation_answer.js`
 * and its staging harness, so it is the one line in this file that must not be
 * reformatted.
 */
/**
 * Creates a university task from quick phone input and immediately syncs 1-to-1 onto Google Calendar GUI:
 * 1. Creates [DEADLINE] event on Google Calendar on the due date at 17:00
 * 2. Injects assignment into Google Tasks & books provisional runway reserves
 * 3. Converts near-term placeholders to Deep Work if due in near term
 */
function createQuickUniversityTask(course, title, hours, dueDays, options) {
  options = options || {};
  /* A title is text. This called title.replace further down, so null, a number or an object threw an opaque
     TypeError, and an empty string created an event called "[DEADLINE] [AI]  #3h". (F-49) */
  if (typeof title !== 'string' || !title.trim()) {
    return { status: 'error', message: 'A title is required to add an item (got ' + (title === null ? 'null' : typeof title) + ').' };
  }
  var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var estHours = parseFloat(hours || 3.0);
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();

  /* ── WORK WITHOUT A DATE (X3, D-20) ──
     No date was given, so none is invented. This path used to take `dueDays || 7` at 17:00, write a real-looking
     "[DEADLINE] ..." event into the user's calendar at that made-up time, and store the task as due then, so work
     the student wanted to do now was paced over a week (production: three pasted items, all due 7 days out at
     17:00). Now: no calendar event, a task of its own marked as having no deadline, and createTaskRecord's
     assumed date, which is "as soon as it fits" (assumedDueAtMs). */
  if (options.undated && !options.dueTime) {
    var ucClean = title.replace(/^\[(?:DEADLINE|EXAM)\]\s*/i, '').replace(/^\[[^\]]+\]\s*/, '').trim();
    var ucId = 'TASK_' + now.getTime().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    var ucRec = (typeof upsertTaskRecord === "function") ? upsertTaskRecord(ucId, {
      id: ucId,
      course: course,
      title: ucClean,
      kind: (options.kind === 'exam') ? 'exam' : 'assignment',
      estHours: estHours,
      priority: options.priority || 'medium',
      urgent: !!options.urgent,
      chunkMin: options.chunkMin || undefined,
      source: 'manual'
    }) : null;
    if (!ucRec) return { status: 'error', message: 'The task could not be stored.' };
    return { status: 'success', id: ucId, eventId: null, title: ucClean, course: course, estHours: estHours, dueAtMs: ucRec.dueAtMs, undated: true };
  }

  var dueStart;
  if (options.dueTime) {
    dueStart = (options.dueTime instanceof Date) ? options.dueTime : new Date(options.dueTime);
  } else {
    var days = parseInt(dueDays || 7, 10);
    dueStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 17, 0, 0);
  }
  /* ONE PREDICATE (rules.js). The fourth drifted copy of the exam regex that
     stood here as a fallback is retired (P3-2).
     `options.kind === 'exam'` is kept: that is the CALLER stating the kind,
     not a reading of the title, and it is the one door that should stay. */
  var isExam = ((typeof isExamTitle === 'function') && isExamTitle(title))
    || (options && options.kind === 'exam');
  var dueEnd;
  if (options.endTime || options.dueEnd) {
    var rawEnd = options.endTime || options.dueEnd;
    dueEnd = (rawEnd instanceof Date) ? rawEnd : new Date(rawEnd);
  } else if (options.durationHours) {
    dueEnd = new Date(dueStart.getTime() + parseFloat(options.durationHours) * 3600000);
  } else if (isExam) {
    dueEnd = new Date(dueStart.getTime() + 4 * 3600000); // 4-hour standard university examination duration
  } else {
    dueEnd = new Date(dueStart.getTime() + 60 * 60000); // 1-hour submission deadline window
  }

  var cleanTitle = title.replace(/^\[(?:DEADLINE|EXAM)\]\s*/i, '').replace(/^\[[^\]]+\]\s*/, '').trim();
  var tagPrefix = isExam ? "[EXAM]" : "[DEADLINE]";
  var eventTitle = tagPrefix + " [" + course + "] " + cleanTitle + " #" + estHours + "h";
  if (options.hardness && options.hardness !== 'normal') {
    eventTitle += " #" + options.hardness;
  }

  var targetColor = "11";
  if (typeof SYSTEM_COLORS !== "undefined") {
    targetColor = isExam ? (SYSTEM_COLORS.EXAM || "11") : (SYSTEM_COLORS.DEADLINE_URGENT || "11");
  } else if (isExam) {
    targetColor = "3";
  }

  // Deduplication guard: Use safeCreateOrUpdateCalendarEvent
  var calEvent;
  if (typeof safeCreateOrUpdateCalendarEvent === "function") {
    calEvent = safeCreateOrUpdateCalendarEvent(calendar, eventTitle, dueStart, dueEnd, {
      course: course,
      description: "Course: " + course + "\nEstimated Hours: " + estHours + "h\nCreated via Quick University Task",
      color: targetColor
    });
  } else if (typeof findMatchingAcademicCalendarEvent === "function") {
    var existingEv = findMatchingAcademicCalendarEvent(calendar, eventTitle, dueStart, { course: course });
    if (existingEv) {
      calEvent = existingEv;
      if (calEvent.getTitle() !== eventTitle) calEvent.setTitle(eventTitle);
    } else {
      calEvent = calendar.createEvent(eventTitle, dueStart, dueEnd, {
        description: "Course: " + course + "\nEstimated Hours: " + estHours + "h\nCreated via Quick University Task"
      });
      try { calEvent.setColor(targetColor); } catch(e) {}
    }
  } else {
    var searchStart = new Date(dueStart.getTime() - 12 * 3600000);
    var searchEnd = new Date(dueStart.getTime() + 12 * 3600000);
    var existingEvents = calendar.getEvents(searchStart, searchEnd).filter(function(e) {
      var t = (e.getTitle() || "").toLowerCase();
      return t.indexOf(cleanTitle.toLowerCase()) !== -1 && t.indexOf(course.toLowerCase()) !== -1;
    });
    if (existingEvents.length > 0) {
      calEvent = existingEvents[0];
      if (calEvent.getTitle() !== eventTitle) calEvent.setTitle(eventTitle);
      for (var i = 1; i < existingEvents.length; i++) {
        try { existingEvents[i].deleteEvent(); } catch(e) {}
      }
    } else {
      calEvent = calendar.createEvent(eventTitle, dueStart, dueEnd, {
        description: "Course: " + course + "\nEstimated Hours: " + estHours + "h\nCreated via Quick University Task"
      });
      try { calEvent.setColor(targetColor); } catch(e) {}
    }
  }

  // Ensure sharded TASK:<id> is directly updated using safeCreateOrUpdateTaskRecord
  var taskRecord = null;
  var priorityVal = (options && options.priority) || 'medium';
  var urgentVal = (options && options.urgent !== undefined)
    ? !!options.urgent
    : (priorityVal === 'high' || priorityVal === 'urgent');

  if (typeof safeCreateOrUpdateTaskRecord === "function") {
    try {
      taskRecord = safeCreateOrUpdateTaskRecord({
        id: calEvent.getId(),
        course: course,
        title: cleanTitle,
        kind: isExam ? "exam" : "assignment",
        estHours: estHours,
        dueAtMs: dueStart.getTime(),
        priority: priorityVal,
        urgent: urgentVal,
        chunkMin: (options && options.chunkMin) || undefined   // FX6: sized before the engine below places blocks
      });
    } catch(ue) {
      Logger.log("Notice: safeCreateOrUpdateTaskRecord error: " + ue);
    }
  } else if (typeof upsertTaskRecord === "function") {
    try {
      taskRecord = upsertTaskRecord(calEvent.getId(), {
        course: course,
        title: cleanTitle,
        kind: isExam ? "exam" : "assignment",
        estHours: estHours,
        dueAtMs: dueStart.getTime(),
        priority: priorityVal,
        urgent: urgentVal,
        chunkMin: (options && options.chunkMin) || undefined   // FX6: sized before the engine below places blocks
      });
    } catch(ue) {
      Logger.log("Notice: upsertTaskRecord error: " + ue);
    }
  }

  // Inject assignment into Google Tasks (authoritative deduplication)
  if (typeof injectAssignment === "function") {
    try {
      injectAssignment(calendar, calEvent);
    } catch(e) {
      Logger.log("Error running injectAssignment: " + e);
    }
  }

  /* The legacy near-term converter used to run from here when the engine flag
     was off. It is gone rather than gated, because the reason it was gated is
     the reason it cannot come back: the engine never produces placeholders and
     materialises blocks directly with its own policy-resolved daily cap, so
     running the converter as well would let it act on whatever placeholders
     happen to be on the calendar using ITS uncoordinated, hardcoded cap, in
     between two runs of the engine that is actually deciding this task's
     schedule. `daysUntilDue` went with it -- the `<= 3` test only ever fed
     that call. */

  // Refresh daily HUD to display updated assignment load
  if (typeof updateDebtBanner === "function") {
    try { updateDebtBanner(calculateScheduleDebt()); } catch(e) {}
  }

  /* Trigger autonomous scheduling engine so blocks materialize immediately. Not when the caller plans afterwards
     itself (add_task, add_event: options.skipEngine), which used to make every added task plan twice, and made
     add_task's own skipEngine (a pasted plan, "Plan it" linking first) a no-op. */
  if (!(options && options.skipEngine === true) && typeof runNewSchedulingEngine === "function") {
    try {
      runNewSchedulingEngine();
    } catch(e) {
      Logger.log("Notice: runNewSchedulingEngine trigger error: " + e);
    }
  }

  return {
    id: calEvent.getId(),
    eventId: calEvent.getId(),
    title: eventTitle,
    dueAt: dueStart.toISOString()
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createQuickUniversityTask: createQuickUniversityTask
  };
}
