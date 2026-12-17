/**
 * module3_sync.gs
 * -----------------------------------------------------------------------
 * Background synchronization engine for Module 3.
 * Reads each assignment's own completion flag and triggers the early-completion reward loop,
 * and ingests overdue debt for assignments left past their deadline.
 *
 * THIS USED TO READ GOOGLE TASKS. `getTaskStatus(rec.taskListId, rec.taskId)` was the source
 * of truth for "is this done", and the Tasks API supplied the once-only flip that made the
 * reward fire a single time. Google Tasks is gone; the source of truth is now `rec.completed`,
 * which the app itself writes (action `complete_assignment`). Two consequences are load
 * bearing and are handled below: `rec.completed` stays true forever, so the reward needs an
 * explicit latch (`rewardGrantedAt`), and `isEarly` must read `completedAt` rather than `now`.
 */

/* Runs inside one read snapshot (withReadSnapshot, assignment_state.js; P2-2b): its per-item readers cost memory
   lookups instead of a property round trip each. The body is _syncAssignmentStateUnscoped. */
function syncAssignmentState() {
  if (typeof withReadSnapshot !== 'function') return _syncAssignmentStateUnscoped();
  return withReadSnapshot(function () { return _syncAssignmentStateUnscoped(); });
}

function _syncAssignmentStateUnscoped() {
  var calendar = CalendarApp.getDefaultCalendar();
  var now = new Date();
  var openRecords = listOpenAssignmentRecords();
  var stats = { checked: 0, completedEarly: 0, completedOnTime: 0, deletedDeadlines: 0, errors: 0 };

  openRecords.forEach(function (rec) {
    try {
      stats.checked++;
      _syncSingleAssignment(calendar, rec, now, stats);
    } catch (e) {
      stats.errors++;
      Logger.log("ERROR syncing assignment " + rec.eventId + ": " + e);
    }
  });

  Logger.log("Assignment sync complete: " + JSON.stringify(stats));
}

function _syncSingleAssignment(calendar, rec, now, stats) {
  var patch = {};

  var liveDeadlineEvent = null;
  try {
    liveDeadlineEvent = calendar.getEventById(rec.eventId);
  } catch (e) {}

  if (!liveDeadlineEvent) {
    stats.deletedDeadlines++;

    (rec.placeholderEventIds || []).forEach(function(pid) {
      try { var p = calendar.getEventById(pid); if (p) p.deleteEvent(); } catch(e) {}
    });
    if (typeof removeSessionRecord === "function") {
      removeSessionRecord("OVERDUE:" + rec.eventId);
    }
    /* THE DEADLINE WENT AWAY: ASK, DO NOT GUESS (F-23, user decision 2026-09-25). The task used to stay and keep being
       scheduled with nobody told; deleting it here instead could remove a hand-made task. The Triage inbox asks
       "drop the task?" once, and the answer is remembered (triage.js enqueueMissingDeadline). */
    if (typeof enqueueMissingDeadline === "function" && typeof getTaskRecord === "function") {
      try { enqueueMissingDeadline(getTaskRecord(rec.eventId)); } catch (eMissing) { Logger.log("[SYNC] could not queue the missing-deadline question: " + eMissing); }
    }
    deleteAssignmentRecord(rec.eventId);
    return;
  }

  var dueAt = new Date(rec.dueAt);

  if (rec.completed === true) {
    /* `completedAt` is when the USER said it was done; `now` is merely when this sync ran.
     * Reading `now` here mis-classified a task finished early but synced after its deadline
     * as on-time, so it silently never got the reward. */
    var completedAt = rec.completedAt ? new Date(rec.completedAt) : now;
    var isEarly = completedAt < dueAt;

    patch.completed = true;

    // Clear any overdue debt record since the task is now complete
    if (typeof removeSessionRecord === "function") {
      removeSessionRecord("OVERDUE:" + rec.eventId);
    }

    if (isEarly) {
      stats.completedEarly++;
      /* THE LATCH — without it the reward re-fires on every pipeline run.
       * Google Tasks gave this for free: its status flipped once, so the branch was
       * entered once. `rec.completed` stays true forever, and `onAssignmentCompletedEarly`
       * is destructive (it deletes the remaining deep-work blocks and retitles the deadline),
       * so entering it repeatedly would re-delete and re-write on every sync.
       * `rewardGrantedAt` is the marker that the flourish has already been spent. */
      if (!rec.rewardGrantedAt) {
        onAssignmentCompletedEarly(calendar, rec);
        patch.rewardGrantedAt = now.toISOString();
      }
    } else {
      stats.completedOnTime++;
    }
  } else if (now > dueAt) {
    /* ONE OVERDUE MECHANISM (W2, 2026-09-27). Work that is a live task is planned AS ITSELF once overdue: the engine
       gives it an "as soon as possible" window, below exams due soon (scheduling_engine.js _withResolvedDue), and it
       shows as overdue until it is done or dropped. Turning it into OVERDUE: debt as well counted it twice (the whole
       estimate as catch-up, however much was already done, beside the task's own remaining chunks). The debt stays
       only for a record with no task behind it; a stale one from before is cleared here, on every sync. */
    var liveTask = (typeof getTaskRecord === "function") ? getTaskRecord(rec.eventId) : null;
    if (liveTask && !liveTask.completed) {
      if (typeof removeSessionRecord === "function") removeSessionRecord("OVERDUE:" + rec.eventId);
    } else {
    // Section 6.3 & Section 3.2 rule 6: Unchecked task past deadline generates Schedule Debt
    var overdueHours = rec.estHours || DEFAULT_EST_HOURS;
    if (typeof upsertSessionRecord === "function") {
      upsertSessionRecord("OVERDUE:" + rec.eventId, {
        sessionType: "manual_debt",
        course: rec.course || "General",
        debtMinutes: Math.round(overdueHours * 60),
        reflection: "stuck",
        reflectionProcessed: true,
        reason: "Overdue deadline: " + rec.title + " (" + overdueHours + "h)"
      });
      Logger.log("[DEBUG-SYNC] Ingested overdue debt for [" + (rec.course || 'Assignment') + "] " + rec.title + " (" + overdueHours + "h)");
    }
    }
  }

  if (Object.keys(patch).length > 0) {
    upsertAssignmentRecord(rec.eventId, patch);
  }
}

function onAssignmentCompletedEarly(calendar, rec) {
  Logger.log("🎉 REWARD TRIGGERED: [" + (rec.course || 'Assignment') + "] " + rec.title + " completed early!");

  try {
    var deadlineEv = calendar.getEventById(rec.eventId);
    if (deadlineEv) {
      deadlineEv.setColor(SYSTEM_COLORS.DEEP_WORK_FLOW); // Basil (Green)
      deadlineEv.removeAllReminders();
      
      var currentTitle = deadlineEv.getTitle();
      if (currentTitle.indexOf("✓") === -1) {
        deadlineEv.setTitle(currentTitle.replace(/\[DEADLINE\]/i, "[COMPLETED] ✓"));
      }
    }
  } catch (e) {
    Logger.log("Could not update deadline event visual state: " + e);
  }

  (rec.placeholderEventIds || []).forEach(function(pid) {
    try {
      var p = calendar.getEventById(pid);
      if (p) p.deleteEvent();
    } catch(e) {}
    if (typeof removeSessionRecord === "function") {
      removeSessionRecord("PLACEHOLDER:" + pid);
      removeSessionRecord("CALENDAR:" + pid);
    }
  });

  (rec.deepWorkEventIds || []).forEach(function(dwId) {
    try {
      var dwEv = calendar.getEventById(dwId);
      if (dwEv && dwEv.getStartTime() > new Date()) {
        dwEv.deleteEvent();
      }
    } catch(e) {}
    if (typeof removeSessionRecord === "function") {
      removeSessionRecord("DEEPWORK:" + dwId);
      removeSessionRecord("CALENDAR:" + dwId);
    }
  });

  if (typeof removeSessionRecord === "function") {
    removeSessionRecord("ASSIGN_REVIEW:" + rec.eventId);
  }

  upsertAssignmentRecord(rec.eventId, { placeholderEventIds: [], deepWorkEventIds: [] });
}

function onScheduleDebtDetected(rec, remainingHours) {
  Logger.log("SCHEDULE DEBT DETECTED for " + rec.title + ": " + remainingHours + "h behind.");
}

/**
 * Detects direct manipulation on Google Calendar (user drag-and-drop, resize, deletion).
 * Infers human intent from the delta operation and grants a 24-hour Temporary Trust Contract.
 */
function detectCalendarUserOverrides(calendar) {
  calendar = calendar || CalendarApp.getDefaultCalendar();
  var sessionMap = (typeof getSessionMap === "function") ? getSessionMap() : {};
  var now = new Date();
  var nowMs = now.getTime();
  var changed = false;
  var deltas = [];

  for (var key in sessionMap) {
    if (key === "MANUAL_DEBT_RECORD") continue;
    var block = sessionMap[key];
    if (!block || !block.eventId) continue;

    var oldStartMs = block.startMs || (block.plannedStart ? new Date(block.plannedStart).getTime() : 0);
    if (!oldStartMs || oldStartMs < (nowMs - 24 * 3600000)) continue;

    try {
      var liveEv = calendar.getEventById(block.eventId);
      if (!liveEv) {
        // Event was deleted by user in Google Calendar
        if (block.commitmentState !== "OBSERVED" && block.status !== "USER_REMOVED") {
          block.status = "USER_REMOVED";
          block.intent = "DISMISSED";
          block.userModified = true;
          block.overrideUntil = nowMs + (typeof USER_OVERRIDE_WINDOW_MS !== "undefined" ? USER_OVERRIDE_WINDOW_MS : 24 * 3600000);
          changed = true;
          deltas.push({ eventId: block.eventId, intent: "DISMISSED", title: block.title });
          Logger.log("[DELTA-INTENT] Event " + block.eventId + " was deleted by user -> marked DISMISSED (task remains active)");
        }
        continue;
      }

      var liveStartMs = liveEv.getStartTime().getTime();
      var liveEndMs = liveEv.getEndTime().getTime();
      var oldEndMs = block.endMs || (block.plannedEnd ? new Date(block.plannedEnd).getTime() : 0);

      // Check if user changed time
      if (Math.abs(liveStartMs - oldStartMs) > 60000 || Math.abs(liveEndMs - oldEndMs) > 60000) {
        var oldDateStr = Utilities.formatDate(new Date(oldStartMs), Session.getScriptTimeZone(), "yyyy-MM-dd");
        var newDateStr = Utilities.formatDate(new Date(liveStartMs), Session.getScriptTimeZone(), "yyyy-MM-dd");
        var oldDurMin = Math.round((oldEndMs - oldStartMs) / 60000);
        var newDurMin = Math.round((liveEndMs - liveStartMs) / 60000);

        var classifiedIntent = "RESCHEDULE";
        if (newDateStr > oldDateStr) {
          classifiedIntent = "DEFER";
        } else if (newDateStr < oldDateStr) {
          classifiedIntent = "PULL_FORWARD";
        } else if (newDurMin < oldDurMin - 5) {
          classifiedIntent = "SCOPED_DOWN";
        }

        block.intent = classifiedIntent;
        block.userModified = true;
        block.overrideUntil = nowMs + (typeof USER_OVERRIDE_WINDOW_MS !== "undefined" ? USER_OVERRIDE_WINDOW_MS : 24 * 3600000);
        block.startMs = liveStartMs;
        block.endMs = liveEndMs;
        block.plannedStart = new Date(liveStartMs).toISOString();
        block.plannedEnd = new Date(liveEndMs).toISOString();
        block.durationMinutes = newDurMin;
        block.commitmentState = "COMMITTED";
        changed = true;

        deltas.push({
          eventId: block.eventId,
          intent: classifiedIntent,
          from: new Date(oldStartMs).toISOString(),
          to: new Date(liveStartMs).toISOString(),
          title: liveEv.getTitle()
        });
        Logger.log("[DELTA-INTENT] Direct user gesture detected on " + liveEv.getTitle() + " -> Intent: " + classifiedIntent + " (24h Trust Contract granted)");
      }
    } catch(e) {
      Logger.log("[DELTA-INTENT] Note during override inspection: " + e);
    }
  }

  if (changed && typeof saveSessionMap === "function") {
    saveSessionMap(sessionMap);
  }
  return deltas;
}