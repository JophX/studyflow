/* ============================================================
   REVERSIBLE.JS — THE OPPOSITE ACTIONS (Era 3, E4)
   ============================================================
   Every command the app sends that changes the plan names its opposite, and the toast's Undo sends it
   (adaptive_study_scheduler/src/services/commands.ts INVERSES). The opposites that had no action of their own live
   here:

     defer_session  <->  move_block      a block pushed a day, put back where it was (and any block moved back)
     pause_today    <->  resume_today    the rest of today off, and today's plan back
     delete_task    <->  restore_task    a removed item, restored from the tombstone its delete wrote
     create_event   <->  delete_event    an event StudyFlow created, removed (never one it did not create)

   Two stores are introduced, each with its ENTITY_SCHEMA row (entity_registry.js):
     PAUSE:<yyyy-MM-dd>  { day, fromMs, pausedAt }          the day's pause, read by getBusyWindows
     TOMB:<taskId>       { id, course, title, task, event } a deleted task, kept TOMB_KEEP_DAYS for Undo

   The pause lives in the store rather than in the "Day Off" banner it also writes: the banner is a HUD card, and
   the HUD refresh replaces it, after which the next replan put today's blocks straight back (measured, E4). */

var PAUSE_PREFIX = 'PAUSE:';
var TOMB_PREFIX = 'TOMB:';
var TOMB_KEEP_DAYS = 7;
/* The tag on every calendar event StudyFlow creates for the student (create_event). delete_event removes only an
   event that carries it, so an Undo can never reach an event the student made. */
var SF_CREATED_TAG = 'sf_created';

function _rvProps() { return PropertiesService.getScriptProperties(); }
function _rvNow() { return (typeof Clock !== 'undefined' && Clock.now) ? Clock.now() : new Date(); }
function _rvCal() { return (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar(); }
function _rvDayKey(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}
function _rvParse(raw) { try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }

// ── PAUSE ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Record that the rest of today is off, from now. Older pauses are dropped (a pause is one day). */
function recordPauseToday() {
  var now = _rvNow();
  var props = _rvProps();
  var keep = PAUSE_PREFIX + _rvDayKey(now);
  props.getKeys().forEach(function (k) { if (k.indexOf(PAUSE_PREFIX) === 0 && k !== keep) props.deleteProperty(k); });
  var existing = _rvParse(props.getProperty(keep));
  var rec = { day: _rvDayKey(now), fromMs: existing && existing.fromMs ? Math.min(existing.fromMs, now.getTime()) : now.getTime(), pausedAt: now.toISOString() };
  props.setProperty(keep, JSON.stringify(rec));
  return rec;
}

/** Whether today is off (Rest, or "take the rest of today off"): the pace reads Rest today, and only today (Q103). */
function isPausedToday() {
  try { return !!_rvParse(_rvProps().getProperty(PAUSE_PREFIX + _rvDayKey(_rvNow()))); } catch (e) { return false; }
}

/** The paused spans that overlap [startMs, endMs), as busy windows in getBusyWindows' shape. */
function pausedWindowsBetween(startMs, endMs) {
  var out = [];
  try {
    var props = _rvProps();
    props.getKeys().forEach(function (k) {
      if (k.indexOf(PAUSE_PREFIX) !== 0) return;
      var rec = _rvParse(props.getProperty(k));
      if (!rec || !rec.day || typeof rec.fromMs !== 'number') return;
      var p = rec.day.split('-');
      var dayEnd = new Date(+p[0], +p[1] - 1, +p[2] + 1, 0, 0, 0).getTime();
      if (rec.fromMs < endMs && dayEnd > startMs) {
        out.push({ start: rec.fromMs, end: dayEnd, _type: 'BLOCKING_ALLDAY', _eventId: k, _title: 'Paused', _rawStart: rec.fromMs, _rawEnd: dayEnd });
      }
    });
  } catch (e) { /* a store that cannot be read pauses nothing */ }
  return out;
}

/** The opposite of pause_today: the pause record and the Day Off banner it wrote go, and the next plan fills today. */
function handleResumeToday(params) {
  var now = _rvNow();
  var props = _rvProps();
  var key = PAUSE_PREFIX + _rvDayKey(now);
  var had = props.getProperty(key) != null;
  props.deleteProperty(key);
  var removedBanner = 0;
  try {
    var cal = _rvCal();
    var d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    cal.getEvents(d0, new Date(d0.getTime() + 86400000)).forEach(function (e) {
      if (e.isAllDayEvent() && typeof PAUSE_DAY_OFF_TITLE !== 'undefined' && e.getTitle() === PAUSE_DAY_OFF_TITLE) {
        e.deleteEvent();
        removedBanner++;
      }
    });
  } catch (e) { /* the banner is cosmetic; the pause record is what the planner reads */ }
  if (!had && !removedBanner) return { status: 'warning', action: 'resume_today', message: 'Today was not paused.' };
  return { status: 'success', action: 'resume_today', message: 'Today’s plan is back. The planner fills the rest of the day again.' };
}

// ── MOVE A BLOCK ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Move one of StudyFlow's own study blocks to [startMs, endMs). It is defer_session's opposite and its own: the reply
 * carries where the block was (fromStartMs, fromEndMs), which is the move back. Refuses an event that is not a
 * StudyFlow block, and a time inside the sleep window.
 */
function handleMoveBlock(params) {
  params = params || {};
  var eventId = params.eventId || params.id;
  var startMs = Number(params.startMs), endMs = Number(params.endMs);
  if (!eventId) return { status: 'error', message: 'eventId is required.' };
  if (!isFinite(startMs) || !isFinite(endMs) || endMs <= startMs) return { status: 'error', message: 'A start before an end is required.' };
  var ev = null;
  try { ev = _rvCal().getEventById(eventId); } catch (e) { ev = null; }
  if (!ev) return { status: 'error', message: 'That block is no longer on the calendar.' };
  var title = ev.getTitle() || '';
  if (typeof isStudyBlockTitle === 'function' && !isStudyBlockTitle(title)) {
    return { status: 'error', message: '“' + title + '” is not a StudyFlow block, so it is not moved.' };
  }
  var pol = (typeof getSystemPolicies === 'function') ? getSystemPolicies() : {};
  if (typeof _isInSleepWindow === 'function') {
    if (_isInSleepWindow(startMs, pol) || _isInSleepWindow(endMs - 60000, pol)) {
      return { status: 'error', message: 'That time is inside your sleep window.' };
    }
  }
  /* Not onto something that keeps the student busy (2026-10-04: "Another day" defaults to the same time tomorrow, and a
     Matris block went onto Sunday's Climbing): a class they sit, an exam, their own event, another block they placed. */
  if (typeof _placementBusy === 'function') {
    var clash = _placementClash(_placementBusy(_rvCal(), startMs, endMs, eventId), startMs, endMs, pol);
    if (clash) return { status: 'error', message: 'Not moved: ' + _placementClashWords(clash) + '.' };
  }
  var fromStartMs = ev.getStartTime().getTime(), fromEndMs = ev.getEndTime().getTime();
  ev.setTime(new Date(startMs), new Date(endMs));
  if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(ev);
  /* THE STUDENT PUT IT HERE, AND IT STAYS (2026-10-02). The app moves a block this way only when the student says so
     (an Undo: "Back where it was"), so the block is theirs, locked like do_now's: as a planner block again, the replan
     that follows the Undo removed it as surplus seconds later (the push's own replan had planned the work elsewhere),
     and "Back where it was" was not true. Moved back to where a push or a do_now took it from (placedFrom), the slot
     that push left is no longer kept from its work. */
  try {
    var rec = (typeof getSessionRecord === 'function') ? getSessionRecord(eventId) : null;
    if (rec && rec.id) {
      var pf = rec.placedFrom;
      var back = !!(pf && pf.startMs === startMs && pf.endMs === endMs);
      upsertSessionRecord(eventId, { locked: true, userChosen: true, status: (rec.status === 'completed' ? 'completed' : 'created'),
        placedFrom: back ? null : (pf || { startMs: fromStartMs, endMs: fromEndMs, locked: !!rec.locked, userChosen: !!rec.userChosen, status: rec.status || null }) });
      if (back && typeof removeSessionRecord === 'function' && typeof VACATED_PREFIX !== 'undefined') removeSessionRecord(VACATED_PREFIX + eventId);
    }
  } catch (eRec) { /* the move happened; its record is the next run's to settle */ }
  return { status: 'success', action: 'move_block', eventId: eventId, title: title,
    startMs: startMs, endMs: endMs, fromStartMs: fromStartMs, fromEndMs: fromEndMs, message: 'Moved “' + title + '”.' };
}

// ── EDIT A BLOCK'S TITLE / DESCRIPTION ───────────────────────────────────────────────────────────────────────────

/**
 * edit_block {eventId, title?, description?}: set the words of one StudyFlow block (the calendar and the app say the
 * same thing). A block's description is a system header + footer around a "✍️ Notes & Reflection" user zone between
 * two separator lines (buildStudyBlockDescription); a plain `description` replaces only that user zone (the #flow /
 * #stuck / #resolved tags in it are kept), so the planner's header, tasks and footer are untouched. A `description`
 * that itself carries the envelope (what `before` returns) replaces the whole text, so edit_block(before) undoes.
 * Refuses, without writing, a missing eventId, neither field, an unknown event, a non-StudyFlow event, or a title
 * that would no longer be a StudyFlow block title.
 */
function handleEditBlock(params) {
  params = params || {};
  var eventId = params.eventId || params.id;
  var hasTitle = params.title !== undefined && params.title !== null;
  var hasDesc = params.description !== undefined && params.description !== null;
  if (!eventId) return { ok: false, status: 'error', message: 'eventId is required.' };
  if (!hasTitle && !hasDesc) return { ok: false, status: 'error', message: 'A title or a description is required.' };
  var ev = null;
  try { ev = _rvCal().getEventById(eventId); } catch (e) { ev = null; }
  if (!ev) return { ok: false, status: 'error', message: 'That block is no longer on the calendar.' };
  var oldTitle = ev.getTitle() || '';
  if (typeof isStudyBlockTitle === 'function' && !isStudyBlockTitle(oldTitle)) {
    return { ok: false, status: 'error', message: '“' + oldTitle + '” is not a StudyFlow block, so it is not edited.' };
  }
  var oldDesc = (typeof ev.getDescription === 'function') ? (ev.getDescription() || '') : '';
  var newTitle = hasTitle ? String(params.title) : oldTitle;
  if (hasTitle && (!newTitle.trim() || (typeof isStudyBlockTitle === 'function' && !isStudyBlockTitle(newTitle)))) {
    return { ok: false, status: 'error', message: 'That title would no longer be a StudyFlow block, so it is not changed.' };
  }
  var newDesc = oldDesc;
  if (hasDesc) {
    var given = String(params.description);
    var sep = '──────────────';
    if (given.split(sep).length >= 3) {
      newDesc = given;
    } else {
      var parts = oldDesc.split(sep);
      if (parts.length >= 3) {
        var oldZone = parts[1];
        var tags = (oldZone.match(/#(?:flow|stuck(?:\s*#\d+[mh])?|resolved)\b/gi) || []).join(' ');
        var zone = '\n✍️ Notes & Reflection (Type below if any):\n' + given.trim() + (tags ? '\n' + tags : '') + '\n\n';
        newDesc = parts[0] + sep + zone + sep + parts.slice(2).join(sep);
      } else {
        newDesc = given;
      }
    }
  }
  if (newTitle !== oldTitle) ev.setTitle(newTitle);
  if (newDesc !== oldDesc) ev.setDescription(newDesc);
  return { ok: true, status: 'success', eventId: eventId, before: { title: oldTitle, description: oldDesc }, after: { title: newTitle, description: newDesc } };
}

// ── TOMBSTONES ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Keep what a delete removed, so restore_task can bring it back. `ownEvent` is the item's own calendar entry. */
function writeTaskTombstone(taskId, rawTask, ownEvent) {
  if (!taskId || !rawTask) return null;
  var props = _rvProps();
  var cutoff = _rvNow().getTime() - TOMB_KEEP_DAYS * 86400000;
  props.getKeys().forEach(function (k) {
    if (k.indexOf(TOMB_PREFIX) !== 0) return;
    var old = _rvParse(props.getProperty(k));
    if (!old || !old.deletedAt || new Date(old.deletedAt).getTime() < cutoff) props.deleteProperty(k);
  });
  var ev = null;
  if (ownEvent) {
    ev = { title: ownEvent.getTitle() || '', startMs: ownEvent.getStartTime().getTime(), endMs: ownEvent.getEndTime().getTime(),
      description: (typeof ownEvent.getDescription === 'function') ? (ownEvent.getDescription() || '') : '',
      color: (typeof ownEvent.getColor === 'function') ? (ownEvent.getColor() || '') : '' };
  }
  var rec = { id: String(taskId), course: rawTask.course || '', title: rawTask.title || '', task: rawTask, event: ev, deletedAt: _rvNow().toISOString() };
  /* OF ANY SIZE (2026-10-16: production held one at 9.4 KB, the task and its entry's description): one that does not
     fit is stored in parts (erSplitValue), each with the course and deletedAt the sweep above and the course
     teardown read, so they go with it. */
  props.setProperties(erSplitValue(TOMB_PREFIX + taskId, JSON.stringify(rec), { course: rec.course, deletedAt: rec.deletedAt }), false);
  return rec;
}

/* The tombstone of `taskId` (joined from its parts), or null. */
function _rvReadTomb(props, taskId) {
  return _rvParse(erJoinValue(function (k) { return props.getProperty(k); }, TOMB_PREFIX + taskId));
}

/**
 * delete_task's opposite. The item's own calendar entry is written again (it gets a new event id, and the task is
 * stored under that id, because a task's id IS its entry's id); its study blocks are not, the next plan places them.
 */
function handleRestoreTask(params) {
  params = params || {};
  var taskId = String(params.taskId || params.id || '');
  if (!taskId) return { status: 'error', message: 'taskId is required.' };
  var props = _rvProps();
  var tomb = _rvReadTomb(props, taskId);
  if (!tomb || !tomb.task) return { status: 'error', message: 'There is nothing to restore for that item (it was removed more than ' + TOMB_KEEP_DAYS + ' days ago, or never).' };
  var newId = taskId;
  if (tomb.event) {
    var cal = _rvCal();
    var ev = cal.createEvent(tomb.event.title, new Date(tomb.event.startMs), new Date(tomb.event.endMs), { description: tomb.event.description || '' });
    try { if (tomb.event.color) ev.setColor(tomb.event.color); } catch (e) {}
    newId = ev.getId();
  }
  var raw = JSON.parse(JSON.stringify(tomb.task));
  raw.id = newId;
  var prefix = (typeof _getTaskPrefix === 'function') ? _getTaskPrefix() : 'TASK:';
  props.setProperty(prefix + newId, JSON.stringify(raw));
  erPartKeys(TOMB_PREFIX + taskId, props.getProperty(TOMB_PREFIX + taskId)).forEach(function (k) { props.deleteProperty(k); });
  props.deleteProperty(TOMB_PREFIX + taskId);
  // a passport item's task: the item is planned again, linked to the restored task (passportUnplanTask)
  if (raw.passport && raw.passport.courseId && typeof passportUnplanTask === 'function') {
    try { passportUnplanTask(raw.passport.courseId, taskId, true, newId); } catch (e) {}
  }
  return { status: 'success', action: 'restore_task', taskId: newId, restoredFrom: taskId, title: tomb.title,
    message: '“' + (tomb.title || 'The item') + '” is back. The planner books its time again.' };
}

// ── EVENTS STUDYFLOW CREATED ─────────────────────────────────────────────────────────────────────────────────────

function markStudyFlowCreated(ev) {
  try { if (ev && typeof ev.setTag === 'function') ev.setTag(SF_CREATED_TAG, '1'); } catch (e) {}
}

/** create_event's opposite. Only an event StudyFlow created (tagged at creation) is deleted. */
function handleDeleteEvent(params) {
  params = params || {};
  var eventId = params.eventId || params.id;
  if (!eventId) return { status: 'error', message: 'eventId is required.' };
  var ev = null;
  try { ev = _rvCal().getEventById(eventId); } catch (e) { ev = null; }
  if (!ev) return { status: 'success', action: 'delete_event', eventId: eventId, deleted: false, message: 'It is already gone from the calendar.' };
  var tag = null;
  try { tag = (typeof ev.getTag === 'function') ? ev.getTag(SF_CREATED_TAG) : null; } catch (e) { tag = null; }
  if (tag !== '1') {
    return { status: 'error', action: 'delete_event', eventId: eventId, deleted: false,
      message: '“' + (ev.getTitle() || eventId) + '” was not created by StudyFlow, so it is not deleted.' };
  }
  var title = ev.getTitle() || '';
  ev.deleteEvent();
  return { status: 'success', action: 'delete_event', eventId: eventId, deleted: true, message: 'Removed “' + title + '”.' };
}
