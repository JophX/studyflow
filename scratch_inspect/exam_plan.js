/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   THE EXAM PLAN (X6, D-20): which exam is yours, which one you sit when two clash, whether you passed, and the resit.

   The user, 2026-09-26: "exams are a bit different as I can only attend one even with a little overlap ... we need to
   take the om examination instead"; "a few weeks [after], it asks if I passed so it can schedule or not schedule study
   blocks for re-examination, and I can input it myself". Production at the time: the AI timetable carried two
   exam-worded sittings ("Examination" 19 Oct, "Digital tentamen Inspera" 26 Oct), both minted as full exam prep, and
   the AI and Matris exams sat at the same time (26 Oct 13-17). Nothing asked.

   Everything is on the planner's EXAM TASKS (one per first sitting, id = its calendar event), so it works for every
   course, with or without a passport. An answer never deletes a task: a declined exam is CLOSED with a reason
   (completed + completedReason), which the planner, the pace and the deficit all skip, the sync never reopens (F-02),
   and "reopen" undoes. Three questions go to the Triage inbox (TRIAGE: records, types exam_pick / exam_clash /
   exam_result); the same answers are available on the task itself (exam_answer), so the student can say it first.

   Resit prep: a first sitting the student will not sit (deferred) or did not pass (failed, absent) gets a prep task on
   the course's RESIT sitting (an event the resit vocabulary recognises, from the same course, later on the calendar).
   If no resit is on the calendar yet, the task waits (resitPending) and the next refresh creates it when one appears.
   Refreshed by the TimeEdit sync and the morning pipeline, never by a read (F-07).
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var EXAM_TRIAGE_TYPES = { exam_pick: true, exam_clash: true, exam_result: true };
var EXAM_TRIAGE_ACTIONS = { choose: 'chosen', all: 'chosen', passed: 'answered', failed: 'answered', absent: 'answered', later: 'snoozed' };
var EXAM_CLOSE_REASONS = {
  not_mine: 'not your exam',
  deferred: 'you sit another exam at that time; its resit is planned instead',
  passed: 'passed',
  failed: 'not passed; the resit is planned',
  absent: 'not sat; the resit is planned',
  passed_already: 'passed at an earlier sitting',
  not_needed: 'no longer needed: the first sitting is open again'
};
var EXAM_LATER_DAYS = 7;

/* a course in a sentence: its name, not its code (rules.js courseSpokenName) */
function _xpSpoken(c) { return typeof courseSpokenName === 'function' ? courseSpokenName(c) : c; }

function _xpNow() { return (typeof Clock !== 'undefined' && Clock && Clock.now) ? Clock.now().getTime() : Date.now(); }
function _xpKey(course) { return String(course == null ? '' : course).trim().toUpperCase(); }
function _xpCal() {
  try { return (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar(); } catch (e) { return null; }
}

/** The sitting's start and end, from its calendar event when there is one (the task stores the start only). */
function _xpSitting(task) {
  var s = Number(task.dueAtMs), e = Number(task.sittingEndMs) || 0;
  if (!e) {
    try {
      var ev = _xpCal() && _xpCal().getEventById(task.id);
      if (ev) { s = ev.getStartTime().getTime(); e = ev.getEndTime().getTime(); }
    } catch (x) { /* no event: start only */ }
  }
  return { startMs: s, endMs: e || s };
}
function _xpOverlap(a, b) {
  if (a.endMs > a.startMs && b.endMs > b.startMs) return a.startMs < b.endMs && b.startMs < a.endMs;
  return Math.abs(a.startMs - b.startMs) < 60000;   // an end unknown: only the same start counts
}

/** Open first-sitting exam tasks (not resit prep, not hand-made undated work). */
function _xpExamTasks() {
  var all = (typeof listOpenTaskRecords === 'function') ? listOpenTaskRecords() : [];
  return all.filter(function (t) {
    return t && t.kind === 'exam' && !t.dueAtAssumed && isFinite(Number(t.dueAtMs)) && !/^TASK_|^catchup:/.test(String(t.id));
  });
}

function _xpAskDays() {
  var d = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('EXAM_RESULT_ASK_DAYS', 14) : 14;
  return (d > 0) ? d : 21;
}

/* ── the same sitting, whatever its event id is ─────────────────────────────────────────────────────────────────────
   The sync recreates a calendar event now and then, and the task follows it under a new id (module1_timeedit.js,
   priorEventId). A decision stored against a task id then pointed at nothing. A sitting is its course and its start. */
function _xpSameSitting(o, t) {
  if (!o || !t) return false;
  if (o.taskId === t.id) return true;
  if (_xpKey(o.course) !== _xpKey(t.course)) return false;
  /* the SITTING's time (its calendar event), not the task's due date: a deferred exam's task becomes the re-exam's work and
     its due date moves to the re-exam, while the sitting it was stays where it was */
  if (Math.abs(Number(o.startMs) - Number(t.dueAtMs)) < 60000) return true;
  var s = _xpSitting(t);
  return Math.abs(Number(o.startMs) - Number(s.startMs)) < 60000;
}

/* The words of a title that say WHICH exam it is: its own words less the exam vocabulary (the student's Event Types
   keywords) and the resit vocabulary. "Digital tentamen Inspera" and "Digital omtentamen Inspera, Omtentamen" both
   come to {digital, inspera}; "Examination" comes to {}. */
function _xpContentTokens(title) {
  var text = String(title == null ? '' : title).replace(/^[^·]{1,24}·\s*/, '');
  text = (typeof classifierNormalize === 'function' ? classifierNormalize(text) : text).toLowerCase();
  var drop = {};
  try {
    var exam = getEventTypes().byId.exam;
    ((exam && exam.keywords) || []).concat((typeof _clMarkers === 'function') ? _clMarkers().resit : []).forEach(function (k) {
      String(k).toLowerCase().split(/[^\p{L}\p{N}]+/u).forEach(function (w) { if (w) drop[w] = 1; });
    });
  } catch (e) { /* the plain words stand */ }
  return text.split(/[^\p{L}\p{N}]+/u).filter(function (w) { return w.length > 2 && !drop[w] && w !== 'exam' && w !== 'examination'; });
}

/* The course's re-sit sittings on the calendar after `afterMs`, as token lists (empty when none). */
function _xpResitTokenLists(course, afterMs) {
  var cal = _xpCal();
  if (!cal || typeof isResitTitle !== 'function') return [];
  var out = [];
  try {
    (cal.getEvents(new Date(afterMs), new Date(afterMs + 400 * 86400000)) || []).forEach(function (ev) {
      var title = String(ev.getTitle() || '');
      if (!isResitTitle(title)) return;
      var prefix = title.split(' · ')[0];
      var evCourse = (typeof resolveDomainCourse === 'function') ? resolveDomainCourse(null, title) : null;
      if (_xpKey(evCourse) === _xpKey(course) || _xpKey(prefix) === _xpKey(course)) out.push(_xpContentTokens(title));
    });
  } catch (e) { return []; }
  return out;
}

/* How well evidenced this sitting is as THE exam: +3 when a re-sit of the same course names the same exam (the real exam
   has a re-exam on the calendar, a workshop labelled "Examination" does not), +2 when the course's passport dates an
   exam at this sitting. Structure, not wording. */
function _xpRank(t, resitLists) {
  var score = 0;
  var mine = _xpContentTokens(t.title);
  if (mine.length && resitLists.some(function (r) { return r.some(function (w) { return mine.indexOf(w) >= 0; }); })) score += 3;
  try {
    var loaded = (typeof loadPassport === 'function') ? loadPassport(_xpKey(t.course)) : null;
    if (loaded && loaded.root && typeof _psFeedExamNodes === 'function') {
      _psFeedExamNodes(loaded.root).forEach(function (n) {
        var a = n.attempts[n.attempts.length - 1];
        /* only a date that did NOT come from the feed is independent evidence: the passport is dated by the sync from the
           same sittings, so counting its timetable date would make each sitting vouch for itself */
        if (a && a.date && a.dateSource !== 'timeedit' && Math.abs(Number(a.date) - Number(t.dueAtMs)) < 24 * 3600000) score += 2;
      });
    }
  } catch (e) { /* no passport: no passport evidence */ }
  return score;
}

function _xpPassportExamCount(course) {
  try {
    var loaded = (typeof loadPassport === 'function') ? loadPassport(_xpKey(course)) : null;
    return (loaded && loaded.root && typeof _psFeedExamNodes === 'function') ? _psFeedExamNodes(loaded.root).length : 0;
  } catch (e) { return 0; }
}

/* A course with two upcoming first sittings and no decision: the exam is the one the calendar backs (a re-sit of the same
   name, the passport's date). Decided silently and recorded like an answer, so it is enforced and can be undone;
   with no clear winner nothing is decided and NOTHING IS ASKED: both stay. */
function _xpAutoPick(list, now) {
  var undecided = list.filter(function (t) { return t.examRole !== 'mine' && t.examRole !== 'not_mine' && t.examRole !== 'deferred'; });
  if (undecided.length < 2 || _xpPassportExamCount(undecided[0].course) >= 2) return false;
  var lists = _xpResitTokenLists(undecided[0].course, now);
  var ranked = undecided.map(function (t) { return { t: t, score: _xpRank(t, lists) }; }).sort(function (a, b) { return b.score - a.score; });
  if (!(ranked[0].score >= 3 && ranked[1].score === 0)) return false;
  var fp = 'xp' + triageFingerprint(_xpKey(undecided[0].course) + ':' + undecided.map(function (t) { return t.id; }).join(','));
  var rec = _trGet(fp);
  if (rec && rec.status !== 'pending') return false;
  var at = new Date(now).toISOString();
  _trSave({ fingerprint: fp, type: 'exam_pick', status: 'chosen', source: 'exam_plan', course: undecided[0].course,
    title: undecided[0].course + ': the exam the calendar backs', options: undecided.map(_xpOption), firstSeen: at, lastSeen: at, seenCount: 1,
    decision: { action: 'choose', choice: ranked[0].t.id, auto: true, at: at },
    verdict: { kindId: 'exam', kindConf: 'high', flags: ['exam_pick'], runnerUp: null, isResit: false } });
  return true;
}

/* An explicit "sit this one after all" (or "mine") is the student's last word: a recorded decision that said otherwise
   stops being enforced. */
function _xpOverrideDecisions(t) {
  _trIndex().forEach(function (fp) {
    if (!/^x[pc]/.test(fp)) return;
    var rec = _trGet(fp);
    if (!rec || rec.status !== 'chosen' || rec.overridden === true) return;
    if ((rec.options || []).some(function (o) { return _xpSameSitting(o, t); })) { rec.overridden = true; _trSave(rec); }
  });
}

/* A clash record (chosen, or overridden by an explicit undo) that covers both sittings: the student has spoken. */
function _xpClashDecided(a, b) {
  return _trIndex().some(function (fp) {
    if (fp.indexOf('xc') !== 0) return false;
    var rec = _trGet(fp);
    if (!rec || rec.status === 'pending' || rec.status === 'snoozed') return false;
    var opts = rec.options || [];
    return opts.some(function (o) { return _xpSameSitting(o, a); }) && opts.some(function (o) { return _xpSameSitting(o, b); });
  });
}

/* A COURSE'S EXAM TASK ON ANOTHER COURSE'S EVENT GOES TO ITS OWN (2026-10-02, production). An old sync bug let two
   courses' lectures share one calendar event; the AI re-exam's study task was minted on that event's id, then the sync
   gave the event back to its owner, Prestanda, and wrote AI's re-exam a new event. The task stayed on Prestanda's id:
   each sync rewrote it into Prestanda, every reader that looks its event up got Prestanda's title and times, and the
   student's AI re-exam work read "Prestanda" in Work. Task ids are event ids, so the task MOVES: the timetable map says
   which course owns each event; an open exam task whose event another course owns goes to its own course's event at
   the same sitting (same start, within an hour), taking that event's id. It only takes the place of nothing, or of a
   bare task the sync made there itself (no role, no passport link); otherwise it is left where it is. Its passport link
   follows (passportLinkExamTask with the old id). @return {number} tasks moved */
function _xpRekeyStrayTasks(now) {
  if (typeof getUidMap !== 'function' || typeof getTaskRecord !== 'function' || typeof upsertTaskRecord !== 'function' || typeof deleteTaskRecord !== 'function') return 0;
  var map; try { map = getUidMap() || {}; } catch (e) { return 0; }
  var owner = {}, byCourse = {};
  Object.keys(map).forEach(function (k) {
    var r = map[k]; if (!r || !r.eventId || r.status === 'CANCELLED') return;
    var c = _xpKey(String(k).split(':')[0]);
    owner[r.eventId] = c;
    (byCourse[c] = byCourse[c] || []).push({ eventId: r.eventId, startMs: Date.parse(r.start || ''), endMs: Date.parse(r.end || '') });
  });
  var moved = 0;
  ((typeof listOpenTaskRecords === 'function') ? listOpenTaskRecords() : []).forEach(function (t) {
    if (!t || t.kind !== 'exam' || !t.course) return;
    var own = _xpKey(t.course), held = owner[t.id];
    if (!held || held === own) return;
    // the sitting this task is for: its sitting end's start, else its due date (a re-exam's study is due at its sitting)
    var at = Number(t.dueAtMs);
    var target = (byCourse[own] || []).filter(function (e) { return e.eventId !== t.id && Math.abs(e.startMs - at) < 3600000; })[0];
    if (!target) return;
    // only over nothing, or over the bare task the sync made on that event itself (no role, open, no progress)
    var there = getTaskRecord(target.eventId);
    var bare = !there || (there.source === 'timeedit_sync' && !there.examRole && !there.completed && !(Number(there.completedChunks) > 0));
    if (!bare) return;
    var oldId = t.id;
    var patch = { id: target.eventId, updatedAt: new Date(now).toISOString() };
    if (t.sittingEndMs && target.endMs > target.startMs) patch.sittingEndMs = target.endMs;   // its own sitting's end, not the other course's
    upsertTaskRecord(target.eventId, Object.assign({}, t, patch));
    deleteTaskRecord(oldId);
    if (typeof passportLinkExamTask === 'function') { try { passportLinkExamTask(own, target.eventId, oldId, target.startMs); } catch (eL) {} }
    if (typeof Logger !== 'undefined') Logger.log('[EXAM PLAN] ' + own + ' task moved from ' + held + "'s event " + oldId + ' to its own ' + target.eventId);
    moved++;
  });
  return moved;
}

/* THE PASSPORT FOLLOWS THE EXAM DECISION (2026-10-01, the student: "ai still has 3 exams ... miscommunication between what
   counts as progress"). A clash answered on the exam TASK (the exam was not linked to its passport item, so wgExamAnswer
   could not record it there) left the passport on attempt 1, dated by whatever sitting it last saw. Progress reads the
   passport, Work reads the tasks, and the two disagreed. For every deferred first sitting, the course's passport exam
   (the one linked to it, or the course's only one) becomes: attempt 1 = that sitting, skipped (passportSkipAttempt, the
   passport's own "take the re-exam"); attempt 2 = the re-exam, dated by its study task, carrying the timetable entry of
   that sitting, and linked to that task. Idempotent: an exam already on a later attempt only keeps its link.
   @return {number} passports changed */
function _xpPassportFollows(now) {
  if (typeof loadPassport !== 'function' || typeof _psFeedExamNodes !== 'function' || typeof _psSave !== 'function' || typeof withLock !== 'function') return 0;
  var changed = 0;
  var tasks = (typeof listAllTaskRecords === 'function' ? listAllTaskRecords() : []).filter(function (t) { return t && t.kind === 'exam'; });
  /* both shapes of a skipped sitting: closed "deferred" with a separate re-exam study task, or (Q30) the sitting's own task
     kept open as the re-exam's work (examRole 'deferred'), which the passport must link so its date moves to the re-exam */
  tasks.filter(function (t) {
    return t.examRole !== 'resit_prep' && ((t.completed && t.completedReason === 'deferred') || (!t.completed && t.examRole === 'deferred'));
  }).forEach(function (t) {
    var cid = _psCourse(t.course);
    var findPrep = function () {
      return (typeof listAllTaskRecords === 'function' ? listAllTaskRecords() : []).filter(function (x) { return x && x.kind === 'exam' && x.examRole === 'resit_prep' && !x.completed && _psCourse(x.course) === cid; })
        .sort(function (a, b) { return (a.resitUndated ? 1 : 0) - (b.resitUndated ? 1 : 0) || Number(a.dueAtMs) - Number(b.dueAtMs); })[0] || null;
    };
    var prep = findPrep() || (!t.completed ? t : null);   // the sitting's own open task is the re-exam's work
    /* A SKIPPED SITTING ALWAYS HAS ITS NEXT ONE PLANNED (2026-10-01, production: the AI exam's re-exam study was gone, so
       the exam had no work at all and Progress said "0% ready"). Whatever removed it, the decision still stands: while the
       passport exam is open, the re-exam's study exists (dated on its sitting, or undated until there is one). */
    if (!prep && typeof _xpPlanResit === 'function') {
      var lp = loadPassport(cid);
      var pn = lp.root ? _psFeedExamNodes(lp.root).filter(function (x) { return x.linkedTaskId === t.id; })[0] || (_psFeedExamNodes(lp.root).length === 1 ? _psFeedExamNodes(lp.root)[0] : null) : null;
      var pa = pn && pn.attempts && pn.attempts.length ? pn.attempts[pn.attempts.length - 1] : null;
      var stillOpen = pa && pa.state !== 'passed' && !_PS_CLOSED[pa.state] && !(pa.date && Number(pa.date) < now);
      if (stillOpen) { _xpPlanResit(getTaskRecord(t.id) || t, now); prep = findPrep(); }
    }
    var did = withLock(15000, function () {
      var loaded = loadPassport(cid);
      if (!loaded.root) return false;
      var root = JSON.parse(JSON.stringify(loaded.root));
      var nodes = _psFeedExamNodes(root);
      var n = nodes.filter(function (x) { return x.linkedTaskId === t.id || (prep && x.linkedTaskId === prep.id); })[0] || (nodes.length === 1 ? nodes[0] : null);
      if (!n) return false;
      var a = n.attempts[n.attempts.length - 1];
      if (a.n >= 2 || _PS_CLOSED[a.state]) {
        // already moved on: its work is the re-exam's study task
        if (!prep || a.n < 2 || n.linkedTaskId === prep.id) return false;
        n.linkedTaskId = prep.id;
      } else {
        // attempt 1 is the sitting the student is not taking (not the date of some other entry it once matched)
        if (a.dateSource !== 'user') { a.date = Number(t.dueAtMs); a.dateSource = 'timeedit'; delete a.sourceUid; if (t.sittingEndMs) a.dateEnd = Number(t.sittingEndMs); else delete a.dateEnd; }
        var toDate = prep && !prep.resitUndated ? Number(prep.dueAtMs) : null;
        var r = _psM('passportSkipAttempt')(root, n.id, a.n, toDate, now);
        if (!r || !r.ok) return false;
        root = r.root;
        n = _psFindNode(root, n.id);
        var la = n.attempts[n.attempts.length - 1];
        var ls = toDate === null ? null : (n.laterSittings || []).filter(function (x) { return x && Math.abs(Number(x.dateMs) - toDate) < 60000; })[0];
        if (ls) { la.sourceUid = ls.uid; la.dateSource = 'timeedit'; if (ls.endMs) la.dateEnd = ls.endMs; n.laterSittings = n.laterSittings.filter(function (x) { return x !== ls; }); }
        if (prep) n.linkedTaskId = prep.id;
      }
      var saved = _psSave(cid, root, loaded.all, loaded.head, now, { action: 'exam_plan', label: n.name + ': the re-exam (you sit another exam then)', quiet: true });
      if (!saved.ok) return false;
      if (typeof _psSyncLinkedTasks === 'function') _psSyncLinkedTasks(cid, root);
      return true;
    }, function () { return false; });
    if (did) changed++;
  });
  return changed;
}

var _xpReconciling = false;
/**
 * THE EXAM STATE IS DERIVED FROM WHAT THE STUDENT SAID (2026-09-30: "I set it to do the re-exam, I don't see that it
 * got that"). An answer used to be applied once, as a side effect, and nothing checked that it stayed applied: a task
 * found reopened, its role and reason gone, with the answer still on record. This runs after every sync and replan
 * and puts the state back from the records, idempotently:
 *   - a first sitting the student said is not an exam (their word on its title) is closed "not an exam";
 *   - every recorded choice (clash, pick, or the calendar-backed pick above) is enforced again: the exams not chosen are
 *     deferred (clash) or not theirs (pick), each with its re-exam planned;
 *   - a re-exam's undated stand-in is merged once a dated re-exam prep exists for the course (one study plan, not two);
 *   - an explicit undo (overridden) is respected.
 * @return {{notExam:number, reapplied:number, dedup:number}}
 */
function reconcileExams() {
  var out = { notExam: 0, reapplied: 0, dedup: 0 };
  if (_xpReconciling) return out;
  _xpReconciling = true;
  try {
    var now = _xpNow();
    var nowIso = new Date(now).toISOString();
    var all = function () { return (typeof listAllTaskRecords === 'function' ? listAllTaskRecords() : []).filter(function (t) { return t && t.kind === 'exam'; }); };
    // the student's word on a title outranks everything: an exam task for what they called something else is closed
    if (typeof userKindForTitle === 'function') {
      all().forEach(function (t) {
        if (t.completed || t.examRole === 'resit_prep' || t.examRole === 'mine') return;
        var k = userKindForTitle(t.title);
        var cat = k ? getEventTypes().byId[k] : null;
        if (cat && cat.isExam !== true) {
          upsertTaskRecord(t.id, { completed: true, completedAt: nowIso, completedReason: 'not_an_exam', examNote: 'You said this is not an exam.' });
          out.notExam++;
        }
      });
    }
    // every recorded choice is in force
    _trIndex().forEach(function (fp) {
      if (!/^x[pc]/.test(fp)) return;
      var rec = _trGet(fp);
      if (!rec || rec.status !== 'chosen' || rec.overridden === true || !rec.decision || !rec.decision.choice) return;
      var chosen = (rec.options || []).filter(function (o) { return o.taskId === rec.decision.choice; })[0];
      if (!chosen) return;
      // the exam that stays is theirs (set directly: an "answer" would count as an undo of this very decision), and says
      // what was given up for it, so the choice is visible on the exam they sit too
      var others = (rec.options || []).filter(function (o) { return o.taskId !== rec.decision.choice; }).map(function (o) { return _xpSpoken(o.course); });
      var keptNote = rec.type === 'exam_clash' && others.length ? 'You chose this over ' + others.join(', ') + ' (same time); that one moves to its re-exam.' : null;
      all().forEach(function (x) {
        if (x.examRole === 'resit_prep' || x.completed || !_xpSameSitting(chosen, x)) return;
        var patch = {};
        if (!x.examRole) patch.examRole = 'mine';
        if (keptNote && x.examNote !== keptNote) patch.examNote = keptNote;
        if (Object.keys(patch).length) { upsertTaskRecord(x.id, patch); out.reapplied++; }
      });
      (rec.options || []).forEach(function (o) {
        if (o.taskId === rec.decision.choice) return;
        var t = all().filter(function (x) { return x.examRole !== 'resit_prep' && _xpSameSitting(o, x); })[0];
        if (!t || t.completed || t.examRole === 'deferred' || t.examRole === 'not_mine') return;
        var why = rec.type === 'exam_clash'
          ? 'You sit ' + _xpSpoken(chosen.course) + ' at that time.'
          : (rec.decision.auto ? 'The calendar has a re-exam for the other ' + _xpSpoken(chosen.course) + ' exam, so that one is yours.' : 'You chose the other ' + _xpSpoken(chosen.course) + ' exam.');
        if (rec.type === 'exam_clash' && typeof _wgLinkedExamNode === 'function') {
          var pn = _wgLinkedExamNode(t, { readOnly: true });
          var already = pn && pn.node.attempts.some(function (a) { return a.state === 'deferred' && Math.abs(Number(a.date) - Number(o.startMs)) < 60000; });
          if (already) { upsertTaskRecord(t.id, { examRole: 'deferred', examNote: why }); out.reapplied++; return; }
        }
        var r = applyExamAnswer(t.id, rec.type === 'exam_clash' ? 'defer' : 'not_mine', why);
        if (r && r.status === 'success') out.reapplied++;
      });
    });
    // a course's exam task stranded on another course's event goes to its own (before the passport reads the links)
    out.rekeyed = _xpRekeyStrayTasks(now);
    // the course passport tells the same story as the tasks (Progress reads the passport)
    out.passport = _xpPassportFollows(now);
    // one study plan for a re-exam: the undated stand-in yields to a dated one in the same course
    var open = all().filter(function (t) { return t.examRole === 'resit_prep' && !t.completed; });
    open.forEach(function (stand) {
      if (!stand.resitUndated) return;
      var dated = open.filter(function (x) { return x !== stand && !x.resitUndated && _xpKey(x.course) === _xpKey(stand.course); })[0];
      if (dated) { upsertTaskRecord(stand.id, { completed: true, completedAt: nowIso, completedReason: 'merged', mergedInto: dated.id }); out.dedup++; }
    });
  } finally { _xpReconciling = false; }
  return out;
}

/* ── asking ─────────────────────────────────────────────────────────────────────────────────────────────── */

function _xpQuestion(fp, fields) {
  var now = new Date(_xpNow()).toISOString();
  var rec = _trGet(fp);
  if (rec) {
    if (rec.status === 'snoozed' && rec.snoozeUntilMs && rec.snoozeUntilMs <= _xpNow()) { rec.status = 'pending'; }
    if (rec.status !== 'pending') return false;
    for (var k in fields) if (Object.prototype.hasOwnProperty.call(fields, k)) rec[k] = fields[k];
    rec.lastSeen = now; rec.seenCount = (rec.seenCount || 1) + 1;
    _trSave(rec);
    return true;
  }
  var base = { fingerprint: fp, status: 'pending', decision: null, firstSeen: now, lastSeen: now, seenCount: 1, source: 'exam_plan',
    verdict: { kindId: 'exam', kindConf: 'high', flags: [fields.type], runnerUp: null, isResit: false } };
  for (var f in fields) if (Object.prototype.hasOwnProperty.call(fields, f)) base[f] = fields[f];
  _trSave(base);
  return true;
}
function _xpOption(t) {
  var s = _xpSitting(t);
  return { taskId: t.id, title: t.title, course: t.course || null, startMs: s.startMs, endMs: s.endMs };
}
/** A pending exam question whose tasks were decided some other way (Work, another question) is closed as moot. */
function _xpCloseMoot(fp) {
  var rec = _trGet(fp);
  if (rec && rec.status === 'pending') { rec.status = 'moot'; rec.decision = { action: 'moot', at: new Date(_xpNow()).toISOString() }; _trSave(rec); }
}

/**
 * Ask what is not known yet, and plan resits that became possible. Idempotent; never deletes a task.
 * @return {{pick:number, clash:number, result:number, resitPlanned:number, moot:number}}
 */
function refreshExamQuestions() {
  var out = { pick: 0, clash: 0, result: 0, resitPlanned: 0, moot: 0 };
  var done = _runLocked(20000, function () {
    var now = _xpNow();
    var exams = _xpExamTasks();
    // first sittings still to be decided about: not re-exam work, and not one already moved to its re-exam or not theirs
    var future = exams.filter(function (t) { return Number(t.dueAtMs) > now && t.examRole !== 'resit_prep' && t.examRole !== 'deferred' && t.examRole !== 'not_mine'; });
    var live = {};   // task ids a question may still be about
    future.forEach(function (t) { live[t.id] = true; });

    // 1. a course with two or more upcoming exams, not all decided: the calendar's evidence decides, nothing is asked
    var byCourse = {};
    future.forEach(function (t) { (byCourse[_xpKey(t.course)] = byCourse[_xpKey(t.course)] || []).push(t); });
    Object.keys(byCourse).forEach(function (ck) {
      var list = byCourse[ck].sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });
      if (list.length < 2 || list.every(function (t) { return t.examRole === 'mine'; })) return;
      // not a question any more: the calendar's own evidence decides (_xpAutoPick); with none, both stay
      if (_xpAutoPick(list, now)) out.pick++;
    });

    // 2. two exams of different courses at the same time: "which will you sit?"
    for (var i = 0; i < future.length; i++) {
      for (var j = i + 1; j < future.length; j++) {
        var a = future[i], b = future[j];
        if (_xpKey(a.course) === _xpKey(b.course)) continue;
        var sa = _xpSitting(a), sb = _xpSitting(b);
        if (!_xpOverlap(sa, sb)) continue;
        if (_xpClashDecided(a, b)) continue;   // answered (or undone) for these sittings, whatever their event ids are now
        var pair = [a, b].sort(function (x, y) { return String(x.id).localeCompare(String(y.id)); });
        var cfp = 'xc' + triageFingerprint(pair[0].id + '|' + pair[1].id);
        if (_xpQuestion(cfp, { type: 'exam_clash', title: a.course + ' and ' + b.course + ' exams at the same time', course: null,
          options: [_xpOption(a), _xpOption(b)] })) out.clash++;
      }
    }

    // 3. an exam that ended some weeks ago with no result: "did you pass?" (first sittings and resit prep alike)
    var askMs = _xpAskDays() * 86400000;
    exams.forEach(function (t) {
      if (t.examResult) return;
      var s = _xpSitting(t);
      if (!(s.endMs > 0 && s.endMs + askMs <= now)) return;
      if (_xpQuestion('xr' + triageFingerprint(String(t.id)), { type: 'exam_result', title: 'Did you pass ' + t.title + '?', course: t.course || null,
        taskId: t.id, options: [_xpOption(t)] })) out.result++;
    });

    // questions about exams decided elsewhere are closed
    _trIndex().forEach(function (fp) {
      if (!/^x[pc]/.test(fp)) return;
      var rec = _trGet(fp);
      if (!rec || rec.status !== 'pending') return;
      var open = (rec.options || []).filter(function (o) { return live[o.taskId]; });
      var undecided = open.filter(function (o) { var t = getTaskRecord(o.taskId); return t && t.examRole !== 'mine'; });
      if (open.length < 2 || undecided.length === 0) { _xpCloseMoot(fp); out.moot++; }
    });

    // 4. resits that were waiting for a date
    (typeof listAllTaskRecords === 'function' ? listAllTaskRecords() : []).forEach(function (t) {
      if (t && t.resitPending && _xpPlanResit(t, now)) out.resitPlanned++;
    });
    return out;
  }, function () { return out; });
  // whatever was decided is in force, whichever path touched the tasks since (after the lock: it writes through applyExamAnswer)
  try { out.reconciled = reconcileExams(); } catch (eRc) { /* the questions above still stand */ }
  return done;
}

/* ── the resit ──────────────────────────────────────────────────────────────────────────────────────────── */

/** The course's next resit sitting on the calendar, after `afterMs`: {id, title, startMs, endMs} or null. */
function _xpFindResit(task, afterMs) {
  var cal = _xpCal();
  if (!cal || typeof isResitTitle !== 'function') return null;
  var from = new Date(Math.max(afterMs, Number(task.dueAtMs) || 0) + 60000), to = new Date(from.getTime() + 400 * 86400000);
  var evs = [];
  try { evs = cal.getEvents(from, to) || []; } catch (e) { return null; }
  var ck = _xpKey(task.course);
  var best = null;
  evs.forEach(function (ev) {
    var title = String(ev.getTitle() || '');
    if (!isResitTitle(title)) return;
    var evCourse = (typeof resolveDomainCourse === 'function') ? resolveDomainCourse(null, title) : null;
    var prefix = title.split(' · ')[0];
    if (_xpKey(evCourse) !== ck && _xpKey(prefix) !== ck) return;
    var s = ev.getStartTime().getTime();
    if (!best || s < best.startMs) best = { id: ev.getId(), title: title.replace(/^[^·]*·\s*/, ''), startMs: s, endMs: ev.getEndTime().getTime() };
  });
  return best;
}

/* The hours of an exam still to study: its estimate less what is done (ticked parts, or time). What a resit carries over. */
function _xpLeftHours(task) {
  var est = Number(task.estHours) || 0;
  var frac = (typeof taskProgressFraction === 'function') ? Math.max(0, Math.min(1, taskProgressFraction(task) || 0)) : 0;
  return Math.max(0.5, Math.round(est * (1 - frac) * 2) / 2);
}

/** No re-exam is on the calendar yet: the remaining portions are planned anyway, as undated study work (Q18), and are
    replaced by the real re-exam's prep the day it appears. */
function _xpUndatedPrep(task) {
  var pid = 'resitprep:' + task.id;
  var ex = getTaskRecord(pid);
  if (!ex) {
    upsertTaskRecord(pid, { id: pid, title: 'Re-exam: ' + String(task.title || '').replace(/^\[[^\]]*\]\s*/g, ''), course: task.course, kind: 'exam',
      dueAtMs: Number(task.dueAtMs) || undefined, dueAtAssumed: true, resitUndated: true, estHours: _xpLeftHours(task), examRole: 'resit_prep', resitOf: task.id, source: 'exam_plan' });
  } else if (ex.completed && ex.completedReason === 'not_needed') {
    upsertTaskRecord(pid, { completed: false, completedAt: null, completedReason: null });
  }
  upsertTaskRecord(task.id, { resitTaskId: pid });
  return getTaskRecord(pid);
}

/** Plan study for the resit of `task`: a prep task on the resit sitting, or undated study work until there is one. */
function _xpPlanResit(task, now) {
  var resit = _xpFindResit(task, now);
  if (!resit) {
    if (!task.resitPending) upsertTaskRecord(task.id, { resitPending: true });
    _xpUndatedPrep(task);
    return false;
  }
  // the undated stand-in is done: the real re-exam takes over
  var stand = getTaskRecord('resitprep:' + task.id);
  if (stand && !stand.completed) upsertTaskRecord(stand.id, { completed: true, completedAt: new Date(now).toISOString(), completedReason: 'merged' });
  var existing = getTaskRecord(resit.id);
  if (!existing) {
    upsertTaskRecord(resit.id, { id: resit.id, title: resit.title, course: task.course, kind: 'exam', dueAtMs: resit.startMs,
      sittingEndMs: resit.endMs, estHours: Number(task.estHours) || undefined, examRole: 'resit_prep', resitOf: task.id, source: 'exam_plan' });
  } else if (existing.examRole !== 'resit_prep') {
    /* A TASK ALREADY ON THE RE-EXAM'S EVENT IS ADOPTED AS ITS STUDY (2026-10-01, production: AI's re-exam event carried a
       task an old sync had minted, so the plan pointed at it as it was: an "auto-minted resit", hidden from every list and
       never planned; the AI exam had no work at all and Progress said "0% ready"). It becomes this exam's re-exam study. */
    upsertTaskRecord(resit.id, { course: task.course, kind: 'exam', dueAtMs: resit.startMs, sittingEndMs: resit.endMs,
      estHours: Number(task.estHours) || existing.estHours, examRole: 'resit_prep', resitOf: task.id,
      completed: false, completedAt: null, completedReason: null });
  } else if (existing.completed && (existing.completedReason === 'passed_already' || existing.completedReason === 'not_needed')) {
    upsertTaskRecord(resit.id, { completed: false, completedAt: null, completedReason: null });
  }
  upsertTaskRecord(task.id, { resitPending: false, resitTaskId: resit.id });
  return true;
}

/* ── answering (from the inbox or from the task itself) ─────────────────────────────────────────────────── */

/**
 * Record what the student said about one exam.
 * answer: 'mine' | 'not_mine' | 'defer' | 'passed' | 'failed' | 'absent' | 'reopen'
 * @return {{status:string, message:string, task?:Object, resit?:Object}}
 */
function applyExamAnswer(taskId, answer, note) {
  var t = getTaskRecord(taskId);
  if (!t) return { status: 'error', message: 'There is no task "' + taskId + '".' };
  if (t.kind !== 'exam') return { status: 'error', message: '"' + t.title + '" is not an exam.' };
  var now = _xpNow();
  var nowIso = new Date(now).toISOString();
  /* A DUPLICATE STAYS MERGED (Q90, 2026-10-06, production: "Written exam", merged into the timetable's exam on Sep 26,
     was reopened from Work's "Done recently" on Oct 6 22:12 and planned as 76 h of work with no date, ahead of everything).
     Reopening it would put the same exam on the plan twice. */
  if (t.mergedInto && (answer === 'reopen' || answer === 'mine')) {
    return { status: 'error', message: '"' + t.title + '" was a duplicate of "' + ((getTaskRecord(t.mergedInto) || {}).title || 'another piece of work') + '": that one is the one to plan, so this stays closed.' };
  }
  if (answer === 'reopen' || answer === 'mine') _xpOverrideDecisions(t);
  var close = function (reason, extra) {
    var patch = { completed: true, completedAt: nowIso, completedReason: reason };
    if (note) patch.examNote = note;
    for (var k in (extra || {})) if (Object.prototype.hasOwnProperty.call(extra, k)) patch[k] = extra[k];
    return upsertTaskRecord(taskId, patch);
  };
  var rec, resitMsg = '';
  /* A passport exam: its answer is an attempt in the passport, which the task follows (work_graph.js, W1). */
  if (typeof wgExamAnswer === 'function') {
    var viaPassport = wgExamAnswer(t, answer, note);
    if (viaPassport) return viaPassport;
  }
  switch (answer) {
    case 'mine':
      rec = upsertTaskRecord(taskId, { examRole: 'mine' });
      return { status: 'success', message: t.title + ' is your exam.', task: rec };
    case 'not_mine':
      rec = close('not_mine', { examRole: 'not_mine' });
      return { status: 'success', message: t.title + ' is not your exam: no study is planned for it.', task: rec };
    case 'defer':
    case 'failed':
    case 'absent':
      rec = close(answer === 'defer' ? 'deferred' : answer, answer === 'defer' ? { examRole: 'deferred' } : { examResult: answer });
      var planned = _xpPlanResit(rec, now);
      rec = getTaskRecord(taskId);
      resitMsg = planned ? ' What is left of it moves to the re-exam (' + new Date(getTaskRecord(rec.resitTaskId).dueAtMs).toDateString() + '): its study is planned.'
        : ' The re-exam has no date yet: what is left of it (' + _xpLeftHours(t) + ' h) is planned in the time nothing dated needs, and moves to the re-exam when it is dated.';
      return { status: 'success', message: (answer === 'defer' ? 'You sit the other exam.' : 'Noted.') + resitMsg, task: rec,
        resit: rec.resitTaskId ? getTaskRecord(rec.resitTaskId) : null };
    case 'passed':
      rec = close('passed', { examResult: 'passed' });
      // any resit prep planned for this course's exam is no longer needed
      (listOpenTaskRecords() || []).forEach(function (r) {
        if (r.examRole === 'resit_prep' && (r.resitOf === taskId || (t.resitOf && r.id !== taskId && r.resitOf === t.resitOf))) {
          upsertTaskRecord(r.id, { completed: true, completedAt: nowIso, completedReason: 'passed_already' });
        }
      });
      if (t.resitOf) upsertTaskRecord(t.resitOf, { resitPending: false });
      return { status: 'success', message: 'Passed: well done. No resit study is planned.', task: rec };
    case 'reopen':
      // the resit prep this exam's answer created is not needed once the exam is open again (an Undo of "defer")
      if (t.resitTaskId) {
        var prep = getTaskRecord(t.resitTaskId);
        if (prep && prep.examRole === 'resit_prep' && prep.resitOf === taskId && !prep.completed) {
          upsertTaskRecord(prep.id, { completed: true, completedAt: nowIso, completedReason: 'not_needed' });
        }
      }
      rec = upsertTaskRecord(taskId, { completed: false, completedAt: null, completedReason: null, examRole: null, examResult: null, resitPending: false, resitTaskId: null });
      return { status: 'success', message: t.title + ' is open again.', task: rec };
    default:
      return { status: 'error', message: 'answer must be one of: mine, not_mine, defer, passed, failed, absent, reopen.' };
  }
}

/** The inbox's answer to an exam question (called by resolveTriage under its lock). */
function resolveExamQuestion(rec, opts) {
  var action = opts.action;
  if (!EXAM_TRIAGE_ACTIONS[action]) return { status: 'error', message: 'Answer with: choose (and a choice), all, passed, failed, absent or later.' };
  var ids = (rec.options || []).map(function (o) { return o.taskId; });
  var results = [];
  if (rec.type === 'exam_result') {
    if (action === 'later') {
      rec.status = 'snoozed'; rec.snoozeUntilMs = _xpNow() + EXAM_LATER_DAYS * 86400000;
      rec.decision = { action: 'later', at: new Date(_xpNow()).toISOString() };
      _trSave(rec);
      return { status: 'success', item: rec, message: 'Asked again in ' + EXAM_LATER_DAYS + ' days.' };
    }
    if (['passed', 'failed', 'absent'].indexOf(action) === -1) return { status: 'error', message: 'This asks whether you passed: passed, failed, absent or later.' };
    results.push(applyExamAnswer(rec.taskId, action));
  } else {
    if (action === 'all' && rec.type === 'exam_pick') {
      ids.forEach(function (id) { results.push(applyExamAnswer(id, 'mine')); });
    } else if (action === 'choose') {
      var choice = String(opts.choice || '');
      if (ids.indexOf(choice) === -1) return { status: 'error', message: 'Pick one of the exams in the question.' };
      var chosenOpt = (rec.options || []).filter(function (o) { return o.taskId === choice; })[0];
      var said = chosenOpt ? (rec.type === 'exam_clash' ? 'You sit ' + _xpSpoken(chosenOpt.course) + ' at that time.' : 'You chose the other ' + _xpSpoken(chosenOpt.course) + ' exam.') : null;
      ids.forEach(function (id) {
        results.push(applyExamAnswer(id, id === choice ? 'mine' : (rec.type === 'exam_clash' ? 'defer' : 'not_mine'), id === choice ? null : said));
      });
    } else {
      return { status: 'error', message: rec.type === 'exam_clash' ? 'Say which exam you will sit (choose).' : 'Say which exam is yours (choose), or all.' };
    }
  }
  var failed = results.filter(function (r) { return r.status !== 'success'; });
  if (failed.length) return { status: 'error', message: failed[0].message };
  rec.status = EXAM_TRIAGE_ACTIONS[action];
  rec.decision = { action: action, choice: opts.choice || null, at: new Date(_xpNow()).toISOString() };
  _trSave(rec);
  return { status: 'success', item: rec, message: results.map(function (r) { return r.message; }).join(' ') };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { reconcileExams: reconcileExams, refreshExamQuestions: refreshExamQuestions, applyExamAnswer: applyExamAnswer, resolveExamQuestion: resolveExamQuestion };
}
