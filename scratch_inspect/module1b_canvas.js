/**
 * module1b_canvas.gs — Canvas LMS Assignment & Deadline Ingestion Engine
 * Synchronizes assignments and exams directly from Canvas LMS personal calendar feed.
 * Automatically converts them into [DEADLINE] and [EXAM] calendar events,
 * books provisional runway reserves, and records them as app task records.
 * (It used to also create Google Tasks; that mirror has been removed.)
 */

/** Canvas import is opt-in: only the script property CANVAS_IMPORT = 'on' lets the scheduled run fetch a feed. */
function canvasImportOn() {
  try {
    return typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties().getProperty("CANVAS_IMPORT") === "on";
  } catch (e) { return false; }
}

/* The mark every event syncCanvasFeed creates carries in its description (an event it only reconciled has its own
   description, with a "Canvas Link" line added, and is the student's). */
var CANVAS_EVENT_MARK = "📚 Canvas Assignment Details";

/* CANVAS OUT (Q124, 2026-10-15, the student: "did you get rid of canvas events ... I will add my things myself, no
   canvas"). Q123 stopped the fetch; what it had already written stayed: [DEADLINE] events on the calendar and the
   tasks made from them. This takes it out, previewed first (confirm: true to apply):
     - every event Canvas created from today on (past ones are history and stay);
     - an open task made from one is deleted with it (delete_task: its blocks, its event, an Undo) unless it is the
       student's by now: a passport item counts its work in it, or time was logged on it. Those keep their task (it
       lives in the store by its own title and date) and lose only the event;
     - the saved feed URL and the CANVAS_IMPORT switch. */
function canvasTeardown(params) {
  params = params || {};
  var apply = params.confirm === true;
  var cal = CalendarApp.getDefaultCalendar();
  var props = PropertiesService.getScriptProperties();
  var now = (typeof Clock !== "undefined" && Clock.now) ? Clock.now() : new Date();
  var from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var to = new Date(from.getTime() + 400 * 86400000);
  var evs = cal.getEvents(from, to) || [];
  var items = [], found = [];
  for (var i = 0; i < evs.length; i++) {
    var ev = evs[i];
    if (String(ev.getDescription() || "").indexOf(CANVAS_EVENT_MARK) < 0) continue;
    var id = ev.getId();
    var task = (typeof getTaskRecord === "function") ? getTaskRecord(id) : null;
    var open = !!task && task.completed !== true;
    var studentsOwn = open && (!!(task.passport && task.passport.nodeId) || Number(task.completedChunks) > 0);
    items.push({ eventId: id, title: ev.getTitle() || "", startMs: ev.getStartTime().getTime(),
      task: open ? { id: task.id, title: task.title || "", kept: studentsOwn } : null });
    found.push(ev);
  }
  var feedSet = !!props.getProperty("CANVAS_FEED_URL") || !!props.getProperty("CANVAS_IMPORT");
  var out = { status: apply ? "success" : "preview", action: "canvas_teardown", events: items, feedForgotten: feedSet,
    tasksKept: items.filter(function (x) { return x.task && x.task.kept; }).length,
    tasksDeleted: items.filter(function (x) { return x.task && !x.task.kept; }).length };
  if (!apply) return out;
  var failed = [];
  items.forEach(function (x, k) {
    try {
      // delete_task takes the event with the task (and keeps both for its Undo)
      if (x.task && !x.task.kept) {
        var r = delete_task({ taskId: x.task.id, confirm: true });
        if (!r || r.deleted !== true) failed.push({ eventId: x.eventId, message: r && r.message });
        return;
      }
      found[k].deleteEvent();
    } catch (e) {
      // a ghost (already deleted in Google Calendar) throws; it is gone, which is what was asked
      if (_deleteTaskEventStillThere(cal, x.eventId, x.startMs, x.startMs + 30 * 60000)) failed.push({ eventId: x.eventId, message: String(e) });
    }
  });
  props.deleteProperty("CANVAS_FEED_URL");
  props.deleteProperty("CANVAS_IMPORT");
  out.failed = failed;
  if (failed.length) out.status = "partial";
  return out;
}

/**
 * Synchronizes Canvas assignments from the configured feed URL, custom URL, or raw ICS string.
 * @param {string} [customFeedUrl] Optional override URL or raw VCALENDAR string
 * @param {string} [optionalIcsContent] Optional raw ICS text
 */
function syncCanvasFeed(customFeedUrl, optionalIcsContent) {
  if (typeof Clock !== "undefined" && Clock.isSimulation()) {
    Logger.log("ℹ️ [CANVAS] Bypassing external Canvas sync in simulation mode to preserve sandbox isolation.");
    return { status: "bypassed_simulation", message: "Canvas sync bypassed in simulation mode." };
  }
  Logger.log("=== STARTING CANVAS LMS CALENDAR SYNC ===");
  var calendar = CalendarApp.getDefaultCalendar();
  var props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
  
  var icsContent = optionalIcsContent || null;
  var feedUrl = null;

  if (typeof customFeedUrl === "string" && customFeedUrl.indexOf("BEGIN:VCALENDAR") !== -1) {
    icsContent = customFeedUrl;
  } else {
    feedUrl = customFeedUrl || (props ? props.getProperty("CANVAS_FEED_URL") : null);
  }

  /* The student: "no Canvas, I will add my things myself" (2026-10-14: the morning run had written three open
     assignments back after they were gone). A feed that is fetched (the scheduled run, a URL) is off unless
     CANVAS_IMPORT is 'on'; a feed URL left in the properties is inert. A calendar text passed in by hand still imports. */
  if (!icsContent && !canvasImportOn()) {
    Logger.log("ℹ️ [CANVAS] Import is off (CANVAS_IMPORT is not 'on'); nothing fetched.");
    return { status: "disabled", message: "Canvas import is off. Nothing was fetched." };
  }

  if (!icsContent && !feedUrl) {
    Logger.log("ℹ️ [CANVAS] No CANVAS_FEED_URL configured in ScriptProperties.");
    return {
      status: "unconfigured",
      message: "Canvas feed URL not set. In Canvas: Calendar -> Calendar Feed -> copy URL, then set via ?action=set_canvas_url&url=..."
    };
  }

  var stats = { fetched: 0, created: 0, skippedExisting: 0, errors: 0 };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log("⚠️ [CANVAS] Could not acquire script lock within 15s. Another sync is active.");
    return { status: "busy", message: "Canvas sync in progress. Skipping concurrent run." };
  }

  try {
    if (!icsContent) {
      var response = UrlFetchApp.fetch(feedUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyFlow/1.0",
          "Accept": "text/calendar,text/plain,*/*"
        },
        muteHttpExceptions: true
      });
      if (response.getResponseCode() !== 200) {
        Logger.log("❌ [CANVAS] Failed to fetch feed (HTTP " + response.getResponseCode() + ")");
        return { status: "error", code: response.getResponseCode() };
      }
      icsContent = response.getContentText("UTF-8");
    }

    var events = (typeof _parseIcs === "function") ? _parseIcs(icsContent) : [];
    stats.fetched = events.length;
    Logger.log("ℹ️ [CANVAS] Fetched " + events.length + " events from Canvas feed.");

    // the app's one clock (Clock.now), never the machine's: a replay or a probe on another day keeps its own "7 days ago" (Q105 gate)
    var now = (typeof Clock !== "undefined" && Clock.now) ? Clock.now() : new Date();
    var cutoffPast7d = new Date(now.getTime() - 7 * 24 * 3600000);

    events.forEach(function (icsEv) {
      try {
        var dueTime = icsEv.end || icsEv.start;
        if (!dueTime) return;

        // Skip assignments due more than 7 days ago
        if (dueTime < cutoffPast7d) return;

        var rawTitle = icsEv.summary || "Assignment";
        var rawDesc = icsEv.description || "";
        var canvasUrl = icsEv.url || "";
        if (canvasUrl && canvasUrl.indexOf("//") === 0) {
          canvasUrl = "https:" + canvasUrl;
        }
        var labresultsUrl = _extractLabresultsUrl(rawDesc);
        var primaryActionUrl = labresultsUrl || canvasUrl || _extractUrlFromText(rawDesc);

        var cleanTitle = rawTitle.replace(/\[.*?\]/g, "").replace(/#\w+/g, "").trim();

        // Classify kind (exam vs assignment)
        var isAssignmentTitle = /^(?:assignment|inlämning|lab|laboration|uppgift|övn)\b/i.test(cleanTitle);
        /* The classifier answers (rules.js isExamTitle), the same predicate the TimeEdit sync and the calendar
           scan ask, so a type the user gave "Counts as an exam" is honoured on import too. Two Canvas-only rules
           that stood here are retired (P3-2): "Skriftlig" in the title made "Skriftlig inlämning" an exam, and
           "salstentamen" anywhere in the DESCRIPTION made an assignment that merely mentions the exam one. A user
           whose Canvas writes bare "Skriftlig" on exams adds that word to the exam type on the Event Types screen.

           WORK IS WITHHELD, NOT GUESSED (F-11, F-13 on the Canvas side). A resit is a date, not 20 hours of work,
           and a title that only mentions an exam ("Genomgång inför tentamen") goes through the same Triage gate as
           the other two creation paths. Both still reach the calendar; neither is handed to the injector. */
        var isExam = !isAssignmentTitle && isExamTitle(rawTitle);
        var isResit = !isAssignmentTitle && ((typeof isResitTitle === "function") && isResitTitle(rawTitle));
        var canvasGate = (isAssignmentTitle || isResit || isExam) ? null
          : examTaskGate(rawTitle, { source: 'canvas_sync', startMs: dueTime.getTime() });
        if (canvasGate && canvasGate.mint) isExam = true;
        var withholdWork = isResit || !!(canvasGate && !canvasGate.mint && canvasGate.reason !== 'not_exam');
        /* a withheld item is not stamped [DEADLINE]: that stamp is the user's "this is work", and every creation
           path honours it */
        var tagPrefix = isExam ? "[EXAM]" : (withholdWork ? "" : "[DEADLINE]");

        // Course tag inference (e.g. 5DV243 -> AI, 5MA -> Matris, Prestanda)
        var courseTag = _extractCourseFromCanvas(rawTitle, rawDesc);
        /* A course the student removed writes nothing: no [DEADLINE] event, no task, no passport date (Q55: Canvas
           kept writing "[DEADLINE] [5DV227] Skrivuppgift" into the calendar after 5DV227 was removed). */
        if (typeof isRemovedCourse === "function" && isRemovedCourse(courseTag)) {
          stats.skippedRemovedCourse = (stats.skippedRemovedCourse || 0) + 1;
          return;
        }

        // Estimated hours & difficulty inference
        var hoursMatch = (rawTitle + " " + rawDesc).match(/#(\d+(?:\.\d+)?)h\b/i);
        var estHours = hoursMatch ? parseFloat(hoursMatch[1]) : (isExam ? 15 : 6);

        var hardnessMatch = (rawTitle + " " + rawDesc).match(/#(hard|soft)\b/i);
        var hardness = hardnessMatch ? hardnessMatch[1].toLowerCase() : "hard";

        var formattedTitle = (tagPrefix ? tagPrefix + " " : "") + "[" + courseTag + "] " + cleanTitle
          + (withholdWork ? "" : " #" + estHours + "h #" + hardness);

        /* The course passport: a deadline that names one of its assignments or labs dates it (passport_state.js).
           Before the calendar work, so an event already on the calendar still dates its item. */
        stats.courses = stats.courses || {};
        stats.courses[courseTag] = true;
        if (typeof passportLinkCanvasDeadline === "function") {
          try { passportLinkCanvasDeadline(courseTag, { uid: icsEv.uid || null, title: cleanTitle, dueMs: dueTime.getTime() }); }
          catch (ppErr) { Logger.log("⚠️ [CANVAS] Passport link skipped: " + ppErr); }
        }

        // --- ROBUST DUPLICATE PREVENTION ---
        var existingEv = null;
        if (typeof findMatchingAcademicCalendarEvent === "function") {
          existingEv = findMatchingAcademicCalendarEvent(calendar, formattedTitle, dueTime, {
            course: courseTag
          });
        } else {
          var dayStart = new Date(dueTime.getFullYear(), dueTime.getMonth(), dueTime.getDate(), 0, 0, 0);
          var dayEnd = new Date(dueTime.getFullYear(), dueTime.getMonth(), dueTime.getDate(), 23, 59, 59);
          var existing = calendar.getEvents(dayStart, dayEnd).filter(function (e) {
            var t = (e.getTitle() || "").toLowerCase();
            var cLower = cleanTitle.toLowerCase();
            var keywords = cLower.split(/[-–—:]/).map(function(s) { return s.trim(); }).filter(function(s) { return s.length > 3; });
            var keywordMatch = keywords.some(function(kw) { return t.indexOf(kw) !== -1; });
            return t.indexOf(cLower) !== -1 || keywordMatch || (!!tagPrefix && t.indexOf(tagPrefix.toLowerCase()) !== -1 && t.indexOf(courseTag.toLowerCase()) !== -1);
          });
          if (existing.length > 0) existingEv = existing[0];
        }

        if (existingEv) {
          stats.skippedExisting++;
          Logger.log("ℹ️ [CANVAS] Reconciling existing event on " + Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "yyyy-MM-dd") + ": " + cleanTitle);
          var exTitle = existingEv.getTitle() || "";
          // If the event does not yet have academic tags or course marker, update it
          if (!/\[(?:EXAM|DEADLINE|ASSIGNMENT)\]/i.test(exTitle) && !/·/i.test(exTitle)) {
            existingEv.setTitle(formattedTitle);
          }
          if (primaryActionUrl && (!existingEv.getLocation() || existingEv.getLocation().indexOf("http") !== 0)) {
            if (!existingEv.getLocation()) existingEv.setLocation(primaryActionUrl);
          }
          // Q106: the task made from it keeps the assignment's page (tasks made before kept none)
          if (primaryActionUrl && typeof getTaskRecord === "function" && typeof upsertTaskRecord === "function") {
            var exTask = getTaskRecord(existingEv.getId());
            if (exTask && !exTask.url) { try { upsertTaskRecord(exTask.id, { url: primaryActionUrl }); } catch (ue) {} }
          }
          var curDesc = existingEv.getDescription() || "";
          if (primaryActionUrl && curDesc.indexOf(primaryActionUrl) === -1) {
            existingEv.setDescription(curDesc + "\n\n🔗 Canvas Link: " + primaryActionUrl);
          }
          return;
        }

        // Build rich description with direct links
        var desc = "──────────────\n" +
                   "📚 Canvas Assignment Details:\n" +
                   "• Course: " + courseTag + " (" + (rawTitle.match(/\[(.*?)\]/) ? rawTitle.match(/\[(.*?)\]/)[1] : "") + ")\n" +
                   "• Due: " + Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm") + "\n" +
                   (labresultsUrl ? ("• Labresults Submission: " + labresultsUrl + "\n") : "") +
                   (canvasUrl ? ("• Canvas Link: " + canvasUrl + "\n") : "") +
                   "──────────────\n" +
                   rawDesc;

        // Create 30-minute event on Google Calendar at due time
        var eventStart = new Date(dueTime.getTime() - 30 * 60000);
        var calEvent = calendar.createEvent(formattedTitle, eventStart, dueTime, {
          description: desc,
          location: primaryActionUrl || ""
        });

        // Ingest into Module 3 injector (Google Tasks + provisional runway reserves)
        if (typeof injectAssignment === "function" && !withholdWork) {
          injectAssignment(calendar, calEvent);
        }

        stats.created++;

      } catch (evErr) {
        stats.errors++;
        Logger.log("⚠️ [CANVAS] Error processing event: " + evErr);
      }
    });

  } catch (err) {
    Logger.log("❌ [CANVAS] Sync failed: " + err);
    return { status: "error", error: String(err) };
  } finally {
    lock.releaseLock();
  }

  /* The tasks this sync made are the passport items they name (work_graph.js, W1; the name-only link is the fallback). */
  if (typeof reconcileWorkGraph === "function") {
    try { reconcileWorkGraph({}); } catch (wgErr) { Logger.log("⚠️ [CANVAS] Work graph skipped: " + wgErr); }
  } else if (typeof passportAutoLinkTasks === "function") {
    Object.keys(stats.courses || {}).forEach(function (c) {
      try { passportAutoLinkTasks(c); } catch (ppErr) { Logger.log("⚠️ [CANVAS] Passport link skipped: " + ppErr); }
    });
  }
  Logger.log("✅ [CANVAS] Sync complete: " + JSON.stringify(stats));
  return { status: "success", stats: stats };
}

/**
 * Extracts course tag from Canvas title or description.
 *
 * Detection is container-driven: a course container declaring
 * `rules.courseDetectionTokens` wins, which means adding a course is a data
 * edit rather than an edit to this function.
 *
 * The second branch is a deliberate fail-safe, not dead code. It reads the
 * SSOT seed bank out of rules.js, so a partial deploy — course_matcher.js
 * missing, container store empty, or seeding not yet run — degrades to the
 * legacy detection behaviour instead of silently labelling everything
 * 'General'. Both files would have to be absent to lose detection entirely.
 */
function _extractCourseFromCanvas(title, desc) {
  // Only a *resolved* course is accepted here. 'General' is a truthy string, so
  // accepting any truthy .code would let a matcher that found nothing short-
  // circuit the fallback below and silently relabel every event 'General'.
  if (typeof resolveCourseFromRawText === 'function') {
    var resolved = resolveCourseFromRawText(title, desc);
    if (resolved && resolved.code && resolved.code !== 'General') return resolved.code;
  }
  if (typeof resolveCourseFromSeedTokens === 'function') {
    var fallback = resolveCourseFromSeedTokens(title, desc);
    if (fallback && fallback.code && fallback.code !== 'General') return fallback.code;
  }
  return 'General';
}

function _extractLabresultsUrl(text) {
  if (!text) return "";
  var m = text.match(/https?:\/\/webapps\.cs\.umu\.se\/labresults[^\s<>")]*/i);
  return m ? m[0].replace(/[).,;]+$/, "") : "";
}

function _extractUrlFromText(text) {
  if (!text) return "";
  var m = text.match(/https?:\/\/[^\s<>")]*/i);
  return m ? m[0].replace(/[).,;]+$/, "") : "";
}
