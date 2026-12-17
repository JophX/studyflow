/* ============================================================
   CALENDAR_MIRROR.JS — COLOUR MEANS KIND, ON THE CALENDAR TOO (Era 3, E5)
   ============================================================
   The student's primary calendar is where StudyFlow writes (their decision, 2026-09-26: calendar assistants and
   other integrations read the primary calendar), so what StudyFlow writes there has to read the same as the cockpit:

     one kind, one colour   KIND_CALENDAR_COLOR (rules.js) holds the Google slot of each kind, the same slot the
                            cockpit's kind table (src/services/kinds.ts googleColorId) draws in its hex;
     one answer to "what kind is this block"
                            sfKindForBlock below, which the cockpit stream also carries (sfKind), so the app and
                            the calendar cannot disagree;
     identity by tag        every event the projection owns carries setTag('sf_kind', kind).

   projectCalendarKinds() is the projection: after each planner run it brings every StudyFlow event in the window to
   its kind's colour and tag, and changes nothing that is already right, so a second run makes no writes. It only
   ever sets a colour or a tag. It never deletes, moves or retitles, and it never touches an event StudyFlow did not
   write (a study block or catch-up block it keeps a session record for, or the calendar entry of one of the
   student's tasks). Class events are
   written in the class colour by the TimeEdit sync itself. */

var SF_KIND_TAG = 'sf_kind';

function _mirrorClean(title) {
  var t = String(title || '').replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, '').trim();
  var markerRe = (typeof REFLECTION_TITLE_MARKER_RE !== 'undefined') ? REFLECTION_TITLE_MARKER_RE : /^(?:✓\s*Done|🟡\s*Stuck|🟢\s*Flow)\s*:\s*/i;
  return t.replace(markerRe, '').trim();
}

function _mirrorTaskIsExam(taskId) {
  if (!taskId || typeof getTaskRecord !== 'function') return false;
  var task = null;
  try { task = getTaskRecord(taskId); } catch (e) { task = null; }
  if (!task) return false;
  return (typeof isExamTask === 'function') ? isExamTask(task) : (task.kind === 'exam');
}

/**
 * The kind of one of StudyFlow's study blocks, from its title and its session record. The cockpit reads the same
 * answer (the stream's sfKind), so a block is one colour on both surfaces.
 *   done      finished (status completed, or a done/attended reflection), whatever it was
 *   catchup   a catch-up block
 *   prep      a pre-read or review tied to a class
 *   examprep  a block for an exam task (the run-up)
 *   study     everything else
 * Returns null for a title that is not a StudyFlow block.
 */
function sfKindForBlock(title, sessRec) {
  var clean = _mirrorClean(title);
  var isCatch = (typeof isCatchUpBlockTitle === 'function') && isCatchUpBlockTitle(clean);
  if (!isCatch && !((typeof isStudyBlockTitle === 'function') && isStudyBlockTitle(clean))) return null;
  var rec = sessRec || {};
  if (rec.status === 'completed' || rec.reflection === 'done' || rec.reflection === 'attended') return 'done';
  if (isCatch || rec.kind === 'catchup') return 'catchup';
  var sat = (typeof getSatelliteKindForTitle === 'function') ? getSatelliteKindForTitle(clean) : null;
  if (sat === 'preread' || sat === 'review') return 'prep';
  if (sat) return 'study';
  if (_mirrorTaskIsExam(rec.taskId)) return 'examprep';
  return 'study';
}

/** The kind of the calendar entry of one of the student's tasks: exam (a sitting or a hard deadline) or done. */
function sfKindForTask(task) {
  if (!task) return null;
  if (task.status === 'completed' || task.completed === true || task.isCompleted === true) return 'done';
  return 'exam';
}

/** The kind of any event StudyFlow owns, or null (then it is not StudyFlow's to colour). `sessIndex` is
    getSessionIndexByEventId(), built once per projection: a chain's pre-read is filed under "PREREAD:<uid>", not
    under its event id, and the index finds both. */
function sfKindForEvent(ev, sessIndex) {
  var id = ev.getId();
  var title = ev.getTitle() || '';
  var rec = null;
  try {
    rec = (sessIndex && sessIndex[id]) || ((typeof getSessionRecord === 'function') ? getSessionRecord(id) : null);
  } catch (e) { rec = null; }
  /* A title that looks like a block is not proof: the student's own "🎯 Gym" has one. A block is StudyFlow's when
     StudyFlow keeps a session record for it (every writer checkpoints one) or already tagged it. */
  var tagged = null;
  try { tagged = (typeof ev.getTag === 'function') ? ev.getTag(SF_KIND_TAG) : null; } catch (e) { tagged = null; }
  var k = (rec || tagged) ? sfKindForBlock(title, rec) : null;
  if (k) return k;
  var task = null;
  try { task = (typeof getTaskRecord === 'function') ? getTaskRecord(id) : null; } catch (e) { task = null; }
  return sfKindForTask(task);
}

/** The Google colour slot of a kind (KIND_CALENDAR_COLOR, rules.js). */
function sfKindColor(kind) {
  var table = (typeof KIND_CALENDAR_COLOR !== 'undefined') ? KIND_CALENDAR_COLOR : null;
  return (table && kind && table[kind]) || null;
}

/** Bring one event to its kind's colour and tag. Returns what it changed ({color, tag}) or null if not ours. */
function projectEventKind(ev, opts) {
  opts = opts || {};
  if (!ev || (typeof ev.isAllDayEvent === 'function' && ev.isAllDayEvent())) return null;
  var kind = opts.kind || sfKindForEvent(ev, opts.sessIndex);
  var color = sfKindColor(kind);
  if (!kind || !color) return null;
  var out = { kind: kind, color: false, tag: false };
  var cur = '';
  try { cur = String(ev.getColor() || ''); } catch (e) { cur = ''; }
  if (cur !== color) {
    out.color = true;
    if (!opts.dryRun) { try { ev.setColor(color); } catch (e) { out.color = false; } }
  }
  var tag = null;
  try { tag = (typeof ev.getTag === 'function') ? ev.getTag(SF_KIND_TAG) : null; } catch (e) { tag = null; }
  if (tag !== kind && typeof ev.setTag === 'function') {
    out.tag = true;
    if (!opts.dryRun) { try { ev.setTag(SF_KIND_TAG, kind); } catch (e) { out.tag = false; } }
  }
  return out;
}

/**
 * The projection over [fromMs, toMs): every StudyFlow event there gets its kind's colour and tag. Idempotent: a
 * second run over the same calendar reports zero changes. `dryRun` counts without writing.
 */
function projectCalendarKinds(cal, fromMs, toMs, opts) {
  var events = [];
  try { events = cal.getEvents(new Date(fromMs), new Date(toMs)) || []; } catch (e) { events = []; }
  return projectEventKinds(events, opts);
}

/** The projection over events already read (the planner passes its own scan, so the mirror costs no calendar
    read). An event deleted since it was read is skipped. */
function projectEventKinds(events, opts) {
  opts = opts || {};
  events = events || [];
  var res = { checked: 0, owned: 0, recoloured: 0, tagged: 0, byKind: {}, dryRun: !!opts.dryRun };
  var seen = {};
  var each = { dryRun: !!opts.dryRun, sessIndex: null };
  try { each.sessIndex = (typeof getSessionIndexByEventId === 'function') ? getSessionIndexByEventId() : null; } catch (e) { each.sessIndex = null; }
  for (var i = 0; i < events.length; i++) {
    var id = null;
    try { id = events[i].getId(); } catch (e) { id = null; }
    if (!id || seen[id]) continue;
    seen[id] = true;
    res.checked++;
    var r = null;
    try { r = projectEventKind(events[i], each); } catch (e) { r = null; }
    if (!r) continue;
    res.owned++;
    res.byKind[r.kind] = (res.byKind[r.kind] || 0) + 1;
    if (r.color) res.recoloured++;
    if (r.tag) res.tagged++;
  }
  return res;
}
/* ============================================================
   EVERY DEADLINE ON THE CALENDAR (2026-10-02, the student: "i dont see deadlines on my calender")
   ============================================================
   Only Canvas and quick-add wrote a deadline into the calendar. Work whose date came from the course's plan (a course
   page, the student's AI, a date typed in Work) had its deadline in the app alone: Matris's three mandatory
   assignments (Oct 7, Oct 7, Oct 21) were nowhere in the student's calendar. Each such piece of work now has ONE
   all-day marker on its due day, the time in its words ("⏰ Due 11:00 · Matris: Mandatory assignments 1").

   All-day, on purpose: the planner never counts an all-day event as busy time unless it says the day is off
   (BLOCKING_ALLDAY_TITLE_PATTERN), and the calendar scan never turns one into work (it reads timed events only), so a
   marker can neither take study time nor come back as a second copy of its work. Identity is the tag
   sf_deadline_for=<task id>: this pass only ever creates, moves, renames or deletes an event that carries it.

   Which work: open, a stated date (not an assumed one), and no calendar event of its own. Work the calendar scan,
   Canvas or quick-add made IS its calendar event (its id is the event's id); work the course plan made has a TASK_ id.
   An exam is a sitting, on the calendar from the timetable or Canvas: not marked here. Only the window the planner run
   read is touched (it passes its own scan): a marker outside it is left as it is until its day comes into view. */
var SF_DEADLINE_TAG = 'sf_deadline_for';

function _dlHasOwnEvent(t) { return !/^TASK_/.test(String(t && t.id || '')); }

/** The marker's words: "⏰ Due 11:00 · Matris: Mandatory assignments 1" (no time for a date with none). */
function deadlineMarkerTitle(t) {
  var d = new Date(Number(t.dueAtMs));
  var hm = (d.getHours() || d.getMinutes()) ? ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) : '';
  var code = String(t.course || '').toUpperCase();
  var course = code && code !== 'GENERAL' ? ((typeof courseSpokenName === 'function') ? courseSpokenName(code) : code) : '';
  var title = String(t.title || 'Work').replace(/^\[[^\]]*\]\s*/g, '').trim();
  return '⏰ Due' + hm + ' · ' + (course ? course + ': ' : '') + title;
}

/** The work that should have a marker: open, a stated date inside [fromMs, toMs), no event of its own, not an exam. */
function deadlineMarkerWork(tasks, fromMs, toMs) {
  return (tasks || []).filter(function (t) {
    if (!t || !t.id || t.completed || t.isDone) return false;
    if (_dlHasOwnEvent(t)) return false;
    if (t.kind === 'exam' || t.workKind === 'exam' && t.kind !== 'assignment') return false;
    var due = Number(t.dueAtMs);
    if (!isFinite(due) || t.dueAtAssumed === true || t.resitUndated) return false;
    return due >= fromMs && due < toMs;
  });
}

function _dlDay(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

/**
 * Bring the deadline markers in [fromMs, toMs) to the work: one per piece of work, on its due day, in its words.
 * `events` is what the caller already read for that window (no read of its own). Returns
 * { created, moved, renamed, removed, kept, dryRun }; `opts.dryRun` reports without writing, `opts.maxCreate` caps
 * the new markers of one run (default 25).
 */
function mirrorTaskDeadlines(cal, tasks, events, fromMs, toMs, opts) {
  opts = opts || {};
  var res = { created: 0, moved: 0, renamed: 0, removed: 0, kept: 0, dryRun: !!opts.dryRun };
  if (!cal) return res;
  var want = {};
  deadlineMarkerWork(tasks, fromMs, toMs).forEach(function (t) { want[String(t.id)] = t; });
  var served = {};
  (events || []).forEach(function (ev) {
    var forId = null;
    try { forId = (typeof ev.getTag === 'function') ? ev.getTag(SF_DEADLINE_TAG) : null; } catch (e) { forId = null; }
    if (!forId) return;
    var t = want[forId];
    // its work is done, removed, undated or no longer due in this window (or a second marker for one piece of work)
    if (!t || served[forId]) {
      res.removed++;
      if (!opts.dryRun) { try { ev.deleteEvent(); } catch (eDel) {} }
      return;
    }
    served[forId] = true;
    var day = _dlDay(Number(t.dueAtMs));
    var at = null;
    try { at = ev.getStartTime(); } catch (e) { at = null; }
    var title = deadlineMarkerTitle(t);
    var changed = false;
    if (!at || _dlDay(at.getTime()).getTime() !== day.getTime()) {
      res.moved++; changed = true;
      if (!opts.dryRun) { try { ev.setAllDayDate(day); } catch (eMove) {} }
    }
    if ((ev.getTitle && ev.getTitle()) !== title) {
      res.renamed++; changed = true;
      if (!opts.dryRun) { try { ev.setTitle(title); } catch (eTitle) {} }
    }
    if (!changed) res.kept++;
  });
  var cap = typeof opts.maxCreate === 'number' ? opts.maxCreate : 25;
  Object.keys(want).forEach(function (id) {
    if (served[id] || res.created >= cap) return;
    res.created++;
    if (opts.dryRun) return;
    try {
      var t = want[id];
      // born with what to do and its links (Q96); mirrorWorkNotes keeps them current
      var notes0 = opts.notesByTask && opts.notesByTask[id] ? opts.notesByTask[id] : null;
      var ev = notes0 ? cal.createAllDayEvent(deadlineMarkerTitle(t), _dlDay(Number(t.dueAtMs)), { description: notes0 })
        : cal.createAllDayEvent(deadlineMarkerTitle(t), _dlDay(Number(t.dueAtMs)));
      ev.setTag(SF_DEADLINE_TAG, id);
      try { ev.setColor(sfKindColor('exam')); } catch (eColor) {}
      try { if (typeof ev.setTransparency === 'function' && typeof CalendarApp !== 'undefined' && CalendarApp.EventTransparency) ev.setTransparency(CalendarApp.EventTransparency.TRANSPARENT); } catch (eFree) {}
    } catch (eCreate) { res.created--; if (typeof Logger !== 'undefined') Logger.log('mirrorTaskDeadlines: ' + eCreate); }
  });
  return res;
}

/* ============================================================
   SESSIONS AND WHAT TO DO, ON THE CALENDAR (Q96, 2026-10-08)
   ============================================================
   The student: "allow to add some things to the calender, for example this assignment has a seminar connected to it ...
   allow links so that if an assignment requires me to do something like watch a video i can just do things from the
   calender app".

   SESSIONS. An item's session in the passport (a workshop tied to an assignment, a seminar, a presentation slot, a
   supervision meeting: passport_state.js passportSessionsBetween) is ONE timed event on the student's calendar, titled as
   the timetable titles a class ("AI · Ethics workshop (Assignment 3)"), at its time, in its room, with what to bring and its
   links in the description, in the class colour. Identity is the tag sf_session_for=<COURSE>|<node id>: this pass only
   ever creates, moves, renames or deletes an event that carries it. A session the timetable already has (an event of the
   same course over the same time, not StudyFlow's) is not written a second time; a copy made before the timetable had it
   goes. Like the deadline markers, it works over the window the planner run read (no read of its own); the planner keeps a
   session's time free even before its event exists (module6_triggers.js scanCalendarEvents). The calendar scan never
   turns a session into work, and the cockpit draws it as a class (assignment_state.js).

   WHAT TO DO. A study block and a deadline marker of a piece of work whose passport item says something (a description,
   links: passport_state.js passportWorkNotes) carry it at the top of their description, above the rule the reflection
   zone sits under (whatever the student wrote below it is kept). Only blocks still ahead are written, at most a few per
   run, and only when the words changed. */
var SF_SESSION_TAG = 'sf_session_for';
var SF_DESC_RULE = '──────────────';
var SF_DESC_MARK = '· StudyFlow ·';

/** A description whose part above the first rule is StudyFlow's `header`; what was below the rule is kept. A text with no
    rule that is not StudyFlow's own (the student typed on the event) is kept below a rule. */
function sfDescriptionWithHeader(cur, header) {
  var c = String(cur || '');
  var i = c.indexOf(SF_DESC_RULE);
  var below = '';
  if (i >= 0) below = c.slice(i);
  else if (c.trim() && c.indexOf(SF_DESC_MARK) < 0) below = SF_DESC_RULE + '\n' + c.trim() + '\n\n' + SF_DESC_RULE;
  var head = String(header || '').trim();
  if (!head) return below;
  return below ? head + '\n\n' + below : head;
}
function _sfHeaderOf(desc) {
  var c = String(desc || '');
  var i = c.indexOf(SF_DESC_RULE);
  return (i >= 0 ? c.slice(0, i) : (c.indexOf(SF_DESC_MARK) >= 0 ? c : '')).trim();
}

function _sessTag(ev) { try { return (typeof ev.getTag === 'function') ? ev.getTag(SF_SESSION_TAG) : null; } catch (e) { return null; } }
function _sessWords(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, ''); }

/** Is this session already on the calendar as someone else's event: a timed event of the same course (its code or its
    spoken name as a word of the title) over at least half the session's time, that StudyFlow did not write? */
function sessionOnTimetable(s, events) {
  var code = _sessWords(s.courseId), spoken = _sessWords((typeof courseSpokenName === 'function') ? courseSpokenName(s.courseId) : s.courseId);
  var wordIn = function (title, w) { return !!w && new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)').test(title); };
  var len = Math.max(1, s.endMs - s.startMs);
  return (events || []).some(function (ev) {
    try {
      if (_sessTag(ev) || (typeof ev.isAllDayEvent === 'function' && ev.isAllDayEvent())) return false;
      var title = _sessWords(ev.getTitle());
      if ((typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(ev.getTitle())) || /^⏰/.test(title)) return false;
      if (!wordIn(title, code) && !wordIn(title, spoken)) return false;
      var a = ev.getStartTime().getTime(), b = ev.getEndTime().getTime();
      return Math.min(b, s.endMs) - Math.max(a, s.startMs) >= len / 2;
    } catch (e) { return false; }
  });
}

function _sessDescription(s) {
  var head = s.text || ('From your course plan in StudyFlow.\n\n' + SF_DESC_MARK);
  if (s.endAssumed) head = 'The end time is not known yet: shown as one hour.\n\n' + head;
  return head;
}

/**
 * Bring the session events in [fromMs, toMs) to the passports' sessions: one event per session not already on the
 * timetable, at its time, in its room, in its words. `sessions` is passportSessionsBetween's list; `events` is what the
 * caller already read for that window (no read of its own). Returns { created, moved, updated, removed, onTimetable, kept,
 * dryRun }; `opts.dryRun` reports without writing, `opts.maxCreate` caps new events per run (default 20).
 */
function mirrorPassportSessions(cal, sessions, events, fromMs, toMs, opts) {
  opts = opts || {};
  var res = { created: 0, moved: 0, updated: 0, removed: 0, onTimetable: 0, kept: 0, dryRun: !!opts.dryRun };
  if (!cal) return res;
  var want = {};
  (sessions || []).forEach(function (s) { if (s && s.key && s.startMs < toMs && s.endMs > fromMs) want[s.key] = s; });
  var served = {};
  (events || []).forEach(function (ev) {
    var key = _sessTag(ev);
    if (!key) return;
    var s = want[key];
    // its session is gone (removed, moved out of the window, the item deleted), a second copy, or the timetable has it now
    var covered = s ? sessionOnTimetable(s, events) : false;
    if (!s || served[key] || covered) {
      if (covered) res.onTimetable++;
      res.removed++;
      if (!opts.dryRun) { try { ev.deleteEvent(); } catch (eDel) {} }
      if (s) served[key] = true;
      return;
    }
    served[key] = true;
    var changed = false;
    try {
      if (ev.getStartTime().getTime() !== s.startMs || ev.getEndTime().getTime() !== s.endMs) {
        res.moved++; changed = true;
        if (!opts.dryRun) ev.setTime(new Date(s.startMs), new Date(s.endMs));
      }
      if (ev.getTitle() !== s.title) { changed = true; if (!opts.dryRun) ev.setTitle(s.title); }
      var loc = s.where || '';
      if ((typeof ev.getLocation === 'function' ? ev.getLocation() || '' : '') !== loc) { changed = true; if (!opts.dryRun && typeof ev.setLocation === 'function') ev.setLocation(loc); }
      var want0 = _sessDescription(s);
      if (_sfHeaderOf(ev.getDescription()) !== want0.trim()) { changed = true; if (!opts.dryRun) ev.setDescription(sfDescriptionWithHeader(ev.getDescription(), want0)); }
    } catch (eUpd) { if (typeof Logger !== 'undefined') Logger.log('mirrorPassportSessions: ' + eUpd); }
    if (changed) res.updated++; else res.kept++;
  });
  var cap = typeof opts.maxCreate === 'number' ? opts.maxCreate : 20;
  Object.keys(want).forEach(function (key) {
    if (served[key]) return;
    var s = want[key];
    if (sessionOnTimetable(s, events)) { res.onTimetable++; return; }
    if (res.created >= cap) return;
    res.created++;
    if (opts.dryRun) return;
    try {
      var ev = cal.createEvent(s.title, new Date(s.startMs), new Date(s.endMs), { description: _sessDescription(s), location: s.where || '' });
      ev.setTag(SF_SESSION_TAG, key);
      try { ev.setColor(sfKindColor('class')); } catch (eColor) {}
    } catch (eCreate) { res.created--; if (typeof Logger !== 'undefined') Logger.log('mirrorPassportSessions: ' + eCreate); }
  });
  return res;
}

/**
 * The work's words at the top of StudyFlow's own events in the window: study blocks still ahead (their session record
 * names the task) and deadline markers (their tag names it). `notesByTask` is passportWorkNotes; `sessIndex` the session
 * records by event id. Writes only where the words changed, at most opts.maxWrites (default 25). Returns
 * { written, kept, dryRun }.
 */
function mirrorWorkNotes(events, notesByTask, sessIndex, nowMs, opts) {
  opts = opts || {};
  var res = { written: 0, kept: 0, dryRun: !!opts.dryRun };
  var cap = typeof opts.maxWrites === 'number' ? opts.maxWrites : 25;
  var notes = notesByTask || {};
  (events || []).forEach(function (ev) {
    if (res.written >= cap) return;
    try {
      var id = ev.getId();
      var taskId = null;
      var marker = null;
      try { marker = (typeof ev.getTag === 'function') ? ev.getTag(SF_DEADLINE_TAG) : null; } catch (eTag) { marker = null; }
      if (marker) taskId = marker;
      else {
        if (ev.getStartTime().getTime() <= nowMs) return;   // a block that started is history: its words stay
        var rec = sessIndex && sessIndex[id];
        if (!rec || !rec.taskId) return;
        if (!(typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(_mirrorClean(ev.getTitle())))) return;
        taskId = rec.taskId;
      }
      var text = notes[taskId];
      var cur = ev.getDescription() || '';
      var head = _sfHeaderOf(cur);
      if (!text) {
        // the work no longer says anything: StudyFlow's old words go, the student's stay
        if (head && head.indexOf(SF_DESC_MARK) >= 0) { res.written++; if (!opts.dryRun) ev.setDescription(sfDescriptionWithHeader(cur, '')); }
        return;
      }
      if (head === text.trim()) { res.kept++; return; }
      res.written++;
      if (!opts.dryRun) ev.setDescription(sfDescriptionWithHeader(cur, text));
    } catch (e) { /* an event deleted since it was read */ }
  });
  return res;
}
