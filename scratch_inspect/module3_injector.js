/**
 * module3_injector.gs
 * -----------------------------------------------------------------------
 * Reads [DEADLINE] events, formats them on the calendar, and writes the
 * assignment record the scheduler plans against. The Google Tasks mirror and
 * the long-horizon provisional reserve placeholders that this header used to
 * promise are both retired -- see the notes at `injectAssignment`.
 */

var DEADLINE_TAG_REGEX = /\[DEADLINE\]|\[EXAM\]/i;
var DEFAULT_EST_HOURS = 5;
var PLACEHOLDER_MIN_DAYS_OUT = 3; 
var PLACEHOLDER_MIN_HOURS = 4;

var REMINDER_24H_MIN = 1440;
var REMINDER_2H_MIN = 120;

/* `processDeadlineEvents()` STOOD HERE. It scanned 90 days for
   `[DEADLINE]`/`[EXAM]` titles and injected any with no record yet -- the
   original calendar-to-task ingestion step. It was already dead by
   configuration, not by accident: both call sites sat inside
   `!USE_NEW_SCHEDULING_ENGINE` arms, and that flag is now retired.
   `syncCalendarExamsAndTasks()` (module6_triggers.js) is the replacement, and
   it decides from the Event Types `createsWork` table rather than a word list --
   the old regex admitted "FINAL DEADLINE: Antagning.se" as a five-hour
   assignment while never ingesting "Rapport" or "Projektarbete". The body is
   preserved at scratch/retired_backend/legacy_deadline_injector_fragment.js,
   which also records the one thing it did that the replacement does not
   (`applyCalendarFormatting`). */

/* WHEN A CANVAS DEADLINE IS (Q105, 2026-10-10). The sync files a deadline as a 30-minute event that ENDS at it (so it
   shows on the calendar before the moment, not after), and both paths that make its task read the event's START: every
   Canvas task was due 30 minutes early (Prestanda's final submission at 16:30, Canvas says 17:00). An event this sync
   made (its description carries the "Canvas Assignment Details" block) is due at its end; any other event is due when it
   starts, as before. */
function canvasDeadlineMsOf(ev) {
  var start = ev.getStartTime().getTime();
  var desc = '';
  try { desc = String(ev.getDescription() || ''); } catch (e) { desc = ''; }
  if (desc.indexOf('Canvas Assignment Details') < 0) return start;
  var end = ev.getEndTime ? ev.getEndTime().getTime() : start;
  return end > start && end - start <= 60 * 60000 ? end : start;
}

/* WHERE A DEADLINE'S PAGE IS (Q106, the student 2026-10-10: "the head task could be a canvas page to the home page for
   the assignment"). The Canvas sync puts the assignment's page in the event's location (and a "Canvas Link:" line in its
   description); the task kept neither, so the page never reached Work or the passport. The event's location when it is a
   web address, else the first Canvas / Labresults link in its description, else null. */
function deadlineUrlOf(ev) {
  var loc = '';
  try { loc = String(ev.getLocation ? ev.getLocation() || '' : '').trim(); } catch (e) { loc = ''; }
  if (/^https?:\/\/\S+$/i.test(loc)) return loc;
  var desc = '';
  try { desc = String(ev.getDescription() || ''); } catch (e2) { desc = ''; }
  var m = desc.match(/(?:Canvas Link|Labresults Submission):\s*(https?:\/\/[^\s<>")]+)/i);
  return m ? m[1].replace(/[).,;]+$/, '') : null;
}

function injectAssignment(calendar, event) {
  var parsed = parseDeadlineEvent(event);

  applyCalendarFormatting(event, parsed);

  /* THE GOOGLE TASKS MIRROR STOOD HERE and is deliberately not replaced. It looked up (or
     created) the `🎓 University` list and upserted a matching task, then wrote the resulting
     `listId`/`taskId` onto the assignment record. Nothing read those two fields except
     `module3_sync.js`, whose single `getTaskStatus` call was the ONLY read-back in the whole
     integration — and that now reads the record's own `completed` flag instead. So the mirror
     was write-only: it copied the app's state into a list the app never consulted.
     Records created before this change still carry `taskListId`/`taskId`. They are left in
     place — harmless dead data, and removing them would need a migration to buy nothing. */

  /* THE PLACEHOLDER RESERVE IS GONE, not merely switched off. `injectAssignment`
     used to create a `📌 Reserve:` placeholder on every day of a long runway
     when `_qualifiesForPlaceholder` said so. The engine plans real chunks
     instead, and it DELETES any legacy `📌 Reserve:` event it finds, which is
     asserted in `test_scheduling_engine.js` (a legacy reserve is removed while
     the real lecture beside it survives).

     This branch used to be gated on `USE_NEW_SCHEDULING_ENGINE`, so the verdict
     was computed and discarded on every single run. That flag is now retired,
     and the branch with it. `createLongHorizonPlaceholders` and
     `_qualifiesForPlaceholder` keep their definitions below -- they are the only
     remaining record of what the reserve was -- but nothing calls them, and
     `PLACEHOLDER_MIN_DAYS_OUT` / `PLACEHOLDER_MIN_HOURS` have no reader. Do not
     "restore" the call, and do not go looking for the knob that sets those two
     numbers: they are residue of the superseded design, so a dead literal here
     cannot mis-answer anything. Any record this injector writes carries
     `placeholderEventIds: []`. */
  var placeholderIds = [];

  upsertAssignmentRecord(parsed.eventId, {
    kind: parsed.kind,
    course: parsed.course,
    title: parsed.title,
    dueAt: parsed.dueAt,
    url: parsed.url || undefined,
    estHours: parsed.estHours,
    estHoursWasDefaulted: parsed.estHoursWasDefaulted,
    hardness: parsed.hardness,
    cognitiveLoad: parsed.cognitiveLoad,
    placeholderEventIds: placeholderIds,
    deepWorkEventIds: []
  });
}

function parseDeadlineEvent(event) {
  var rawTitle = event.getTitle() || "";
  var desc = event.getDescription() || "";
  var text = rawTitle + "\n" + desc;

  /* ONE PREDICATE (rules.js). This copy was a third shape of the same
     question -- narrower than the table's, so an ingested
     "[DEADLINE] [AI] Omtentamen" was not an exam here while four other
     sites called it one. The private fallback regex is retired (P3-2): with no
     rules.js loaded there is no exam signal rather than a drifted copy. */
  var isExam = (typeof isExamTitle === 'function') && isExamTitle(rawTitle);

  /* The estimate, read the one way `estimateHoursFromText` reads it — the same
     call the Add Item preview makes, so the number the user is shown before
     saving is the number the plan is built on.
     The default for an exam used to be the compiled `hoursPerRunwayDay *
     runwayDaysMin` (1.0 * 7 = 7h) — two numbers the user can now set, read here
     through the same resolver. */
  var estimate = (typeof estimateHoursFromText === 'function')
    ? estimateHoursFromText(text, null)
    : (function () {
        var m = text.match(/(?:#|\()?\s*(\d+(?:\.\d+)?)\s*h\)?/i);
        return { hours: m ? parseFloat(m[1]) : null, fromText: !!m };
      })();
  var examDefaultHours = (function () {
    var k = (typeof examRunwayKnobs === 'function')
      ? examRunwayKnobs((typeof getSystemPolicies === 'function') ? getSystemPolicies() : null)
      : null;
    var perDay = k ? k.hoursPerDay : EVENT_RULES.EXAM.hoursPerRunwayDay;
    var floorDays = k ? k.floor : EVENT_RULES.EXAM.runwayDaysMin;
    return perDay * floorDays;
  })();
  /* The assignment branch read the compiled `DEFAULT_EST_HOURS`, so the
     "Assignment prior" knob moved nothing on this path: measured, saving
     `prior_inlamning_hours = 12` through the settings door left an event whose
     title states no `#Nh` stamped at 5, while `resolvePriorHours('assignment')`
     answered 12. The value agreed with the registry default, which is why it
     was invisible. `createTaskRecord` and `module6_triggers` already ask
     `resolvePriorHours` for this same question; this is the third reader and it
     gets the same answer. The literal stays as the no-resolver fallback, the
     way every other guarded call in this file degrades. */
  /* The exam estimate is the labelled "Exam prior" row (`PRIOR_TENTAMEN_HOURS`,
     stored `prior_tenta_hours`), which `createTaskRecord` and
     `module6_triggers` already read for this same question. It used to be
     `examDefaultHours` = EXAM_RUNWAY_HOURS_PER_DAY * EXAM_RUNWAY_FLOOR_DAYS
     (1 * 7 = 7h), and that is not an estimate: fed through
     `resolveExamRunwayDays`'s `max(floor, estimate / hoursPerDay)` it lands on
     exactly the floor, so every exam was declared worth the minimum runway —
     and the SAME exam was 7h from the calendar and 20h from the Add Item form.
     The runway already reads `min(ceiling, max(floor, estimate / prepPerDay))`,
     so the floor is guaranteed without being smuggled into the estimate:
     measured, the prior's 20 gives a 20-day runway and a 30h prior is capped by
     the 21-day window, which is what that window is for. `examDefaultHours`
     stays as the no-resolver fallback only — every number in it is a registry
     knob, which a fresh literal here would not be. */
  var defaultHours = isExam
    ? ((typeof resolvePriorHours === 'function') ? resolvePriorHours('exam') : examDefaultHours)
    : ((typeof resolvePriorHours === 'function') ? resolvePriorHours('assignment', text) : DEFAULT_EST_HOURS);
  var estHours = estimate.fromText ? estimate.hours : defaultHours;
  var estHoursWasDefaulted = !estimate.fromText;

  var hardnessMatch = text.match(/#(hard|soft)\b/i);
  var hardness = hardnessMatch ? hardnessMatch[1].toLowerCase() : "hard"; // GP4: default toward caution

  // Section 3.3 & Section 6.4: #low / #high / #medium cognitive load tag
  var energyMatch = text.match(/#(low|high|medium)\b/i);
  var cognitiveLoad = energyMatch ? energyMatch[1].toLowerCase() : (isExam ? "high" : "medium");

  var clean = rawTitle.replace(/^\[TEST-[^\]]+\]\s*/i, "").trim();
  clean = clean.replace(/\[DEADLINE\]/i, "").trim();
  clean = clean.replace(/\[EXAM\]/i, "").trim();

  var courseMatch = clean.match(/^\[([^\]]+)\]/);
  var course = null;
  if (courseMatch) {
    course = courseMatch[1].trim();
    clean = clean.replace(courseMatch[0], "").trim();
  }

  /* Removes exactly what estimateHoursFromText reads (one pattern, rules.js). The inline regex it replaces had no
     word boundary and ate the number and the "h" out of the title: "Lab 3 hemuppgift" became "Labemuppgift". */
  clean = ((typeof stripHoursMarker === 'function') ? stripHoursMarker(clean) : clean.replace(/(?:#|\()?\s*\d+(?:\.\d+)?\s*h\b\)?/gi, ""))
    .replace(/#(hard|soft)\b/gi, "")
    .replace(/#(low|high|medium)\b/gi, "")
    .trim();

  var title = clean || (isExam ? "Exam" : "Assignment");

  return {
    eventId: event.getId(),
    kind: isExam ? "exam" : "deadline",
    title: title,
    course: course,
    dueAt: new Date((typeof canvasDeadlineMsOf === "function") ? canvasDeadlineMsOf(event) : event.getStartTime().getTime()).toISOString(),
    url: deadlineUrlOf(event),
    estHours: estHours,
    estHoursWasDefaulted: estHoursWasDefaulted,
    hardness: hardness,
    cognitiveLoad: cognitiveLoad,
    createdAt: new Date().toISOString()
  };
}

function applyCalendarFormatting(event, parsed) {
  event.removeAllReminders();
  event.addPopupReminder(REMINDER_24H_MIN);
  event.addPopupReminder(REMINDER_2H_MIN);
  
  /* The fallback is written as the same string form `rules.js` uses, not as the
     `CalendarApp.EventColor` enum. Both spell "3" and "11" today, which is the
     problem: two ways to write one value means a reader cannot tell they agree,
     and a change to SYSTEM_COLORS.EXAM would leave the fallback silently
     disagreeing with it. One value, one spelling — the enum's names are in the
     comment so nothing is lost. */
  var colorId;
  if (parsed.kind === "exam") {
    colorId = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.EXAM) ? SYSTEM_COLORS.EXAM : "11"; // "11" = Tomato, the exam kind (Era 3 E5); it was "3" = Grape (CalendarApp.EventColor.MAUVE), now the exam run-up's slot
  } else {
    colorId = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.DEADLINE_URGENT) ? SYSTEM_COLORS.DEADLINE_URGENT : "11"; // "11" = Tomato (CalendarApp.EventColor.RED)
  }
  event.setColor(colorId);

  var labelWord = (parsed.kind === "exam") ? "Exam" : "Deadline";
  var helpManual = 
    (parsed.estHoursWasDefaulted ? "⚠️ [DEFAULT " + parsed.estHours + "h] Add #Xh (e.g. #8h) to title to refine estimate\n\n" : "") +
    "💡 SMART " + labelWord + " Commands:\n" +
    "• #8h or #3.5h in title -> sets estimated hours needed\n" +
    "• #hard or #soft in title -> sets priority\n" +
    "• Check off the linked task in Google Tasks when done to trigger the Early-Completion Reward!";

  var existingDesc = event.getDescription() ? (event.getDescription().trim() + "\n\n") : "";
  event.setDescription(existingDesc + helpManual);
}

function createLongHorizonPlaceholders(calendar, parsed) {
  var due = new Date(parsed.dueAt);
  var placeholderIds = [];

  var runwayDays;
  if (parsed.kind === "exam") {
    // The ceiling is the "Exam runway window" setting, not the shipped 21.
    // `createLongHorizonPlaceholders` reserves a placeholder on every day of
    // the runway, so this number is literally how many days of this exam the
    // user sees in their calendar — the one place the setting is most visible.
    var policiesForRunway = (typeof resolvePolicyForEvent === 'function')
      ? resolvePolicyForEvent(parsed.eventId, parsed.course, "exam", parsed.title)
      : null;
    var runway = (typeof resolveExamRunwayDays === 'function')
      ? resolveExamRunwayDays(policiesForRunway, parsed.estHours)
      : { days: Math.min(EVENT_RULES.EXAM.runwayDaysMax, Math.max(EVENT_RULES.EXAM.runwayDaysMin, Math.ceil(parsed.estHours / EVENT_RULES.EXAM.hoursPerRunwayDay))) };
    runwayDays = runway.days;
  } else {
    runwayDays = Math.min(10, Math.max(3, Math.ceil(parsed.estHours / 1.5)));
  }

  var runwayStart = new Date(due.getFullYear(), due.getMonth(), due.getDate() - runwayDays);
  var curNow = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var todayDate = new Date(curNow.getFullYear(), curNow.getMonth(), curNow.getDate());
  var cursor = (runwayStart < todayDate) ? new Date(todayDate) : new Date(runwayStart);
  var count = 0;
  
  var placeholderColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.PLACEHOLDER)
    ? SYSTEM_COLORS.PLACEHOLDER
    : "4"; // "4" = Flamingo (CalendarApp.EventColor.PALE_BLUE)

  while (cursor < due && count < runwayDays) {
    // Find an open 30m slot between 09:00 and 12:00 on cursor day to avoid stacking placeholders
    var slotHour = 9;
    var slotMin = 0;
    var dayEvents = calendar.getEvents(
      new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 8, 0, 0),
      new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 13, 0, 0)
    );

    // Stagger slot if an existing event overlaps with [slotHour:slotMin -> slotHour:slotMin+30]
    while (slotHour < 12) {
      var candidateStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), slotHour, slotMin, 0);
      var candidateEnd = new Date(candidateStart.getTime() + 30 * 60000);
      var hasOverlap = dayEvents.some(function(e) {
        if (e.isAllDayEvent()) return false;
        return (e.getStartTime().getTime() < candidateEnd.getTime() && e.getEndTime().getTime() > candidateStart.getTime());
      });
      if (!hasOverlap) {
        break;
      }
      slotMin += 30;
      if (slotMin >= 60) {
        slotHour += 1;
        slotMin = 0;
      }
    }
    var dayStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), slotHour, slotMin, 0);
    var dayEnd = new Date(dayStart.getTime() + 30 * 60000);

    var rawPlaceholderTitle = '📌 Reserve: ' + (parsed.course ? '[' + parsed.course + '] ' : '') + parsed.title;
    var finalTitle = (typeof tagTitle === 'function') ? tagTitle(rawPlaceholderTitle) : rawPlaceholderTitle;

    /* What this reservation will become, in the numbers it will actually use.
       The text here used to be "50m Deep Work blocks within 3 days of the
       deadline": the chunk was the compiled packer literal (the user's own
       "Focus chunk" is now 50 by default and settable), and "3 days" described
       nothing — the converter starts work once the date is inside its runway,
       which for this exam is the `runwayDays` computed above, not three. */
    var phChunkMin = (typeof pomodoroRhythmFor === 'function')
      ? pomodoroRhythmFor(parsed.course).workMin : null;
    var phBlocks = phChunkMin ? phChunkMin + 'm focus blocks' : 'focus blocks';
    var phWhen = (parsed.kind === 'exam')
      ? 'once the exam is within ' + runwayDays + ' days'
      : 'once the deadline is near — this reservation marks the ' + runwayDays + ' days it may use';

    var placeholder = calendar.createEvent(
      finalTitle,
      dayStart,
      dayEnd,
      {
        description:
          "🔒 Provisional Runway Reservation for [" + (parsed.course || (parsed.kind === 'exam' ? 'Exam' : 'Assignment')) + "] " + parsed.title + "\n\n" +
          "• Module 4 will convert this into " + phBlocks + " " + phWhen + ".\n" +
          "• You do not need to study during this placeholder slot."
      }
    );
    placeholder.removeAllReminders(); // Suppress reminder (provisional slot)
    placeholder.setColor(placeholderColor);
    placeholderIds.push(placeholder.getId());

    cursor.setDate(cursor.getDate() + 1); // Step daily across runway window so no days (like Friday) are skipped
    count++;
  }

  return placeholderIds;
}

function _qualifiesForPlaceholder(parsed) {
  var curNow = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var daysOut = (new Date(parsed.dueAt) - curNow) / (1000 * 60 * 60 * 24);
  return daysOut > PLACEHOLDER_MIN_DAYS_OUT && parsed.estHours >= PLACEHOLDER_MIN_HOURS;
}
