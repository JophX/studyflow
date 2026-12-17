/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   THE WORK GRAPH (W1, 2026-09-27): every passport item that is work IS a planner task, exactly one, and the passport
   is the source of truth for its hours and its date.

   The student (production @321): items entered in the passport were not planned ("not recognized, not synchronized").
   Linking an item to a planner task was opt-in: a name match inside the SAME course code (so "AI" never met the
   5DV243 tasks), or a "Plan it" press per item, which made a NEW undated task even for an exam that already had its
   timetable task (Prestanda: a 76 h undated duplicate that outranked everything). A missed assignment was "held"
   (nothing planned) until its next chance had a date.

   reconcileWorkGraph() makes the two lists one, idempotently, for every course with a passport:
     1. links whose task is gone are cleared;
     2. an exam item joins its course's timetable exam task (same day as its sitting, or the only open one, or the one
        the student called theirs), never a second task; a "Plan it" task it superseded is MERGED (closed as
        'merged', its logged progress carried over);
     3. every other item that is work (assignment, lab, home exam, a part straight under the course) and still needs
        doing is linked to the task that names it (taskMatch: whole words, or same kind and number) or gets one;
     4. a task whose item was removed from the passport is closed ('removed_from_passport');
     5. the passport's word then reaches every linked task (_psSyncLinkedTasks: done, date, hours).
   Called after passport writes, after the TimeEdit / Canvas syncs and at the start of every engine run, so a
   rebalance always plans the current truth. dryRun reports what it would do and writes nothing.
   Names carry the _wg prefix (scratch/test_declaration_scope.js is name-based).
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var WG_OWN_TASK_KINDS = { assignment: true, lab: true, home_exam: true };

/* The course a task belongs to, as the passport names courses: a linked code (Courses > Also known as) is its course. */
function wgCourseOfTask(task) {
  var c = String((task && task.course) || '').trim();
  if (!c) return '';
  var linked = (typeof courseForLinkedCode === 'function') ? courseForLinkedCode(c) : null;
  return _psCourse(linked || c);
}

function _wgIsTimetableExamTask(t) {
  return !!t && t.kind === 'exam' && !/^TASK_|^catchup:/.test(String(t.id)) && t.examRole !== 'resit_prep';
}
function _wgOpen(t) { return !!t && !t.completed; }

/* Still work to do: not done in the passport, and not already handed in / worked through on its latest chance. */
function _wgNeedsWork(node, v) {
  if (v && v.state === 'done') return false;
  // the student deleted this item's task: no planned work until they ask again (passportUnplanTask)
  if (node && node.unplanned) return false;
  var a = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  if (a) {
    if (a.state === 'passed') return false;
    var cp = a.checkpoints || {};
    if (cp.submitted || cp.result) return false;
    if (node.kind === 'lab' && cp.worked) return false;
    // the kind's last step before its result (presented, submitted, sat: rules.js checkpoints) is the work handed over (Q95)
    var chainW = (((typeof PASSPORT_KIND_TEMPLATES !== 'undefined' && PASSPORT_KIND_TEMPLATES[node.kind]) || {}).checkpoints || []).filter(function (c) { return c !== 'result'; });
    if (chainW.length && cp[chainW[chainW.length - 1]]) return false;
  }
  return true;
}

/* The deadline an item has or inherits (the same walk _psSyncLinkedTasks makes). */
function _wgDeadlines(root) {
  var out = {};
  var stations = _psM('routeStations')(root);   // Q110: the same route as the passport sync
  var walk = function (n, dl) {
    var here = _psM('routeDeadline')(n, dl, stations);
    out[n.id] = here;
    (n.children || []).forEach(function (c) { walk(c, here); });
  };
  walk(root, null);
  return out;
}

/* Hours for a NEW task from its item: the real estimate, else the item's own (never the credit-point placeholder),
   else the kind's usual size. */
function _wgHoursFor(node, v) {
  var real = (typeof _psRealHours === 'function') ? _psRealHours(node, v) : null;
  if (real !== null && real > 0) return Math.round(real * 10) / 10;
  if (v && v.hours > 0 && node.children && node.children.length && !(v.unbrokenHours > 0.05)) return Math.round(v.hours * 10) / 10;
  var est = node.estimate;
  if (est && est.hours > 0 && est.source !== 'hpNominal') return Math.round(est.hours * 10) / 10;
  var tpl = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[node.kind] : null;
  return tpl && tpl.coarseHours ? tpl.coarseHours : 3;
}

function _wgTitleFor(root, node) {
  var parent = node.parentId ? _psFindNode(root, node.parentId) : null;
  return parent && parent.kind !== 'course' ? parent.name + ': ' + node.name : node.name;
}

function _wgSittingHours(taskId) {
  try {
    var cal = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    var ev = cal && cal.getEventById(taskId);
    if (ev) return Math.round((ev.getEndTime().getTime() - ev.getStartTime().getTime()) / 36e5 * 100) / 100;
  } catch (e) { /* no event */ }
  return null;
}

/* ── "Which course is 5DV243?" ──────────────────────────────────────────────────────────────────────────────
   Work filed under a code that is not a course yet (AI's assignments under "5DV243") is not doubled by a new task: ONE
   Triage question per code (type course_link) offers the courses whose items it matches, best fit first (the words the
   tasks share with each course's items and their parts: "Responsible Use of AI in Society" fits AI's ethics assignment,
   not Matris's). Choosing a course links the code (link_course_code: its tasks move there and it is recognised from then
   on) and the next reconcile joins them; "none" is remembered and every course then plans its own work. */
function _wgForeignCode(task, known) {
  var c = _psCourse(task && task.course);
  if (!c || c === 'GENERAL') return false;
  if (known[c]) return false;
  var linked = (typeof courseForLinkedCode === 'function') ? courseForLinkedCode(c) : null;
  return !linked;
}
function _wgLinkFp(code) { return 'cl' + triageFingerprint('course_link:' + _psCourse(code)); }
function _wgCodeRefused(code) {
  var rec = (typeof _trGet === 'function') ? _trGet(_wgLinkFp(code)) : null;
  return !!(rec && rec.status === 'ignored');
}
var _WG_STOP = { the: 1, and: 1, for: 1, with: 1, from: 1, into: 1, your: 1, this: 1, that: 1, using: 1, och: 1, med: 1, till: 1, assignment: 1, assignments: 1, mandatory: 1, uppgift: 1 };
function _wgContentWords(s) {
  var out = {};
  String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).forEach(function (w) {
    if (w.length >= 4 && !_WG_STOP[w]) out[w.replace(/(ies|es|s)$/, '')] = true;
  });
  return out;
}
/* How well a task title fits an item: shared content words with the item's name and all its parts (stems). */
function _wgFit(title, node) {
  var a = _wgContentWords(title);
  var text = [];
  _psEachNode(node, function (n) { text.push(n.name); });
  var b = _wgContentWords(text.join(' '));
  var n = 0;
  for (var k in a) if (b[k]) n++;
  return n;
}
function _wgAskCourseLink(code, candidates) {
  if (typeof _trGet !== 'function') return;
  var fp = _wgLinkFp(code);
  var rec = _trGet(fp);
  var now = new Date(_psNowMs()).toISOString();
  if (rec) {
    if (rec.status !== 'pending') return;
    rec.options = candidates; rec.lastSeen = now; rec.seenCount = (rec.seenCount || 1) + 1; _trSave(rec); return;
  }
  _trSave({ fingerprint: fp, type: 'course_link', title: 'Which course is ' + code + '?', course: null, code: String(code),
    options: candidates, source: 'work_graph', status: 'pending', decision: null,
    firstSeen: now, lastSeen: now, seenCount: 1, verdict: { kindId: null, kindConf: 'high', flags: ['course_link'], runnerUp: null, isResit: false } });
}
/** resolveTriage's answer to a course_link question: 'choose' + choice (a course) links the code; 'ignore' (none of
    them) is remembered. */
function resolveCourseLinkQuestion(rec, opts) {
  var action = opts.action;
  if (action === 'choose') {
    var choice = _psCourse(opts.choice);
    if (!(rec.options || []).some(function (o) { return _psCourse(o.course) === choice; })) return { status: 'error', message: 'Pick one of the courses in the question.' };
    var res = apiCall('link_course_code', { course: choice, code: rec.code });
    if (!res || res.status !== 'success') return { status: 'error', message: (res && res.message) || 'The code could not be linked.' };
    rec.status = 'accepted';
    rec.decision = { action: 'choose', choice: choice, at: new Date(_psNowMs()).toISOString() };
    _trSave(rec);
    return { status: 'success', item: rec, message: rec.code + ' is now ' + choice + '. Its work joins that course\u2019s passport items.' };
  }
  if (action === 'ignore') {
    rec.status = 'ignored';
    rec.decision = { action: 'ignore', at: new Date(_psNowMs()).toISOString() };
    _trSave(rec);
    return { status: 'success', item: rec, message: rec.code + ' stays its own course.' };
  }
  return { status: 'error', message: 'Choose a course (choose + choice) or none (ignore).' };
}

/* ── the reconcile ─────────────────────────────────────────────────────────────────────────────────────────── */

/* Every task record, not the list view: the view collapses same-title tasks into one, which would hide Work's "Lab 1"
   behind the passport's own "Lab 1" and it could never be adopted. */
function _wgAllTasks() {
  if (typeof _getTaskIndex !== 'function' || typeof getTaskRecord !== 'function') return (typeof listAllTaskRecords === 'function') ? listAllTaskRecords() : [];
  return _getTaskIndex().map(function (id) { return getTaskRecord(id); }).filter(function (t) { return t && t.id && t.title; });
}

/* Everything one reconcile reads once: all tasks, which task each passport item already stands for, the known courses. */
function _wgContext(all, dry) {
  var ctx = { nowMs: _psNowMs(), all: all, dry: dry === true, byId: {}, allTasks: [], takenGlobal: _psLinkedTaskIds(all), known: {}, foreignHits: {},
    report: { status: 'success', dryRun: dry === true, linked: [], created: [], merged: [], closed: [], reopened: [], cleared: [], dated: [], asked: [], courses: [] } };
  ctx.allTasks = _wgAllTasks();
  ctx.allTasks.forEach(function (t) { if (t && t.id) ctx.byId[t.id] = t; });
  ((typeof getKnownCourseNames === 'function') ? getKnownCourseNames() : []).forEach(function (c) { ctx.known[_psCourse(c)] = true; });
  _psAllPassports(all).forEach(function (p) { ctx.known[p.courseId] = true; });
  return ctx;
}

/**
 * One course: links, merges, dates and plans in `root` (mutated). Task writes are RETURNED, not made, so the caller
 * saves the passport first (one revision, so the student's Undo still works) and then applies them.
 * @return {{changed:boolean, writes:Array<function()>}}
 */
function _wgReconcileCourse(ctx, cid, root) {
  var report = ctx.report, byId = ctx.byId, nowMs = ctx.nowMs;
  var writes = [];
  var changed = false;
  report.courses.push(cid);
  var view = _psView(root);
  var vById = {};
  _psEachNode(view, function (v) { vById[v.id] = v; });
  var dls = _wgDeadlines(root);
  var courseTasks = ctx.allTasks.filter(function (t) { return t && t.id && wgCourseOfTask(t) === cid; });
  var takenHere = {};
  _psEachNode(root, function (n) { if (n.linkedTaskId) takenHere[n.linkedTaskId] = n.id; });
  var freeTask = function (t) { return !takenHere[t.id] && !(ctx.takenGlobal[t.id] && ctx.takenGlobal[t.id].indexOf(cid + ':') !== 0); };

  // 1. links whose task no longer exists, or belongs to ANOTHER course (2026-10-01: AI's exam was linked to Prestanda's
  //    re-exam after a timetable mix-up, so Progress found no AI task behind it and said "0% ready")
  _psEachNode(root, function (n) {
    var lt1 = n.linkedTaskId ? byId[n.linkedTaskId] : null;
    if (n.linkedTaskId && (!lt1 || (lt1.course && wgCourseOfTask(lt1) !== cid))) {
      report.cleared.push({ course: cid, item: n.name, taskId: n.linkedTaskId, reason: lt1 ? 'other_course' : 'gone' });
      delete takenHere[n.linkedTaskId];
      n.linkedTaskId = null; changed = true;
    }
  });

  // 1c. one thing once: a course-page item the AI's breakdown lists again is one item (Q108)
  if (_wgMergeNodeTwins(ctx, cid, root)) changed = true;
  /* 1d. a moment the course says is mandatory says so (Q109): the timetable's "[mandatory]", the page's words. Written
     once (mandatory: true), so every screen reads one field; the student's own "not mandatory" (false) stays. */
  _psEachNode(root, function (n) {
    if (n.mandatory !== undefined || !_psM('isMoment')(n)) return;
    if (_psM('isMandatoryMoment')(n) || _psM('mandatoryByItem')(root, n)) { n.mandatory = true; changed = true; }
  });

  // 1b. an exam whose estimate is its sitting's length (not the student's own number) gets the kind's default instead
  //     (2026-10-01: MATRIS's exam was planned 4 h, the length of its paper exam)
  _psEachNode(root, function (n) {
    if ((n.children || []).length || !n.estimate || n.estimate.source === 'user') return;
    if (!_psM('_ppIsSittingLength')(n, Number(n.estimate.hours))) return;
    report.estimates = report.estimates || [];
    report.estimates.push({ course: cid, item: n.name, from: n.estimate.hours });
    n.estimate = _psM('_ppSittingFallbackEstimate')(n, null);
    changed = true;
  });

  // 2. exams join the timetable: the item follows the sitting of its open attempt (a resit's own sitting included)
  var unjoined = 0;   // exam items with no sitting yet: "the only exam task" is theirs only when there is one of them
  _psEachNode(root, function (n) {
    var tpl0 = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[n.kind] : null;
    var lt = n.linkedTaskId ? byId[n.linkedTaskId] : null;
    if (tpl0 && tpl0.sitting && n.attempts && n.attempts.length && !(lt && _wgIsTimetableExamTask(lt))) unjoined++;
  });
  var matchMs = ((typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('EXAM_SITTING_MATCH_HOURS', 20) : 20) * 3600000;
  _psEachNode(root, function (n) {
    var tpl = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[n.kind] : null;
    if (!tpl || !tpl.sitting || !n.attempts || !n.attempts.length) return;
    var aL = n.attempts[n.attempts.length - 1];
    var linkedTask = n.linkedTaskId ? byId[n.linkedTaskId] : null;
    /* A DATE FROM A SITTING IT NO LONGER HAS IS NO DATE (2026-09-28, production: AI showed two exams). The item was
       joined to a timetable event taken for the exam ("AI · Examination", Oct 19 15:00), took its date as
       'timeedit', and kept that date when the student said the event is not an exam and its task went. Still "dated",
       it could never join the real sitting (Digital tentamen Inspera, Oct 26), so Progress listed both. A first
       attempt whose date came from the timetable, with no sitting joined, is undated: it joins the course's one
       exam sitting and takes that sitting's date. A date the student or a course page gave is never touched. */
    var orphanDate = !linkedTask && aL && aL.dateSource === 'timeedit' && n.attempts.length === 1;
    var dated = aL && aL.date && !orphanDate ? Number(aL.date) : null;
    /* ROOT B (2026-10-01, the AI exam): a sitting that is not theirs, or NOT AN EXAM AT ALL (a workshop the timetable called
       "Examination", closed as not_an_exam), was kept as the passport exam's task, and its date as the exam's date. The item
       lets go of it, and of the date and timetable entry that came with it, and may join the real sitting below. */
    var notTheExam = linkedTask && (linkedTask.examRole === 'not_mine'
      || (linkedTask.completed && (linkedTask.completedReason === 'not_an_exam' || linkedTask.completedReason === 'not_mine')));
    if (notTheExam) {
      report.cleared.push({ course: cid, item: n.name, taskId: linkedTask.id, reason: linkedTask.completedReason || 'not_mine' });
      delete takenHere[linkedTask.id];
      n.linkedTaskId = null; linkedTask = null; changed = true;
      if (aL && n.attempts.length === 1 && aL.dateSource === 'timeedit') { delete aL.sourceUid; orphanDate = true; dated = null; }
    }
    var cands = courseTasks.filter(function (t) {
      return _wgIsTimetableExamTask(t) && _wgOpen(t) && t.examRole !== 'not_mine' && (!linkedTask || t.id !== linkedTask.id)
        && (freeTask(t) || takenHere[t.id] === n.id);
    });
    var sameDay = dated ? cands.filter(function (t) { return Math.abs(Number(t.dueAtMs) - dated) < matchMs; }) : [];
    var pick = null;
    if (linkedTask && _wgIsTimetableExamTask(linkedTask)) {
      /* Joined already. Only a resit moves it: the first sitting's task was carried to the resit's date
         (movedDue) and the resit now has its own timetable task, which the item then follows instead. */
      var carried = aL.n >= 2 && linkedTask.passport && linkedTask.passport.movedDue;
      /* THE SITTING'S TIME WINS over a guessed one (2026-09-27, production: Matris's exam said 09:00 from the AI import,
         its timetable sitting is 13:00-17:00, so the passport's clash card compared the wrong hours). Only the first
         attempt, only while joined to its own sitting, and never over a date the student set. */
      /* ...and only while the task's date IS the sitting's: a task the passport moved (movedDue: the student's own date,
         a deferral) carries that date, which is not the timetable's (Q74: going back to the timetable's date read the
         student's date off the task and filed it as the timetable's). */
      var taskIsSitting = !(linkedTask.passport && linkedTask.passport.movedDue);
      if (!carried && taskIsSitting && aL.n === 1 && aL.dateSource !== 'user' && isFinite(Number(linkedTask.dueAtMs))
          && Number(aL.date) !== Number(linkedTask.dueAtMs)) {
        aL.date = Number(linkedTask.dueAtMs); aL.dateSource = 'timeedit';
        var shJ = _wgSittingHours(linkedTask.id);
        if (shJ) aL.dateEnd = aL.date + shJ * 36e5;
        report.dated.push({ course: cid, item: n.name, at: aL.date });
        changed = true;
      }
      if (!carried || sameDay.length !== 1) return;
      pick = sameDay[0];
    } else {
      if (sameDay.length === 1) pick = sameDay[0];
      if (!pick && aL.n === 1) {
        var mine = cands.filter(function (t) { return t.examRole === 'mine'; });
        if (mine.length === 1) pick = mine[0];
        else if (!dated && cands.length === 1 && unjoined === 1) pick = cands[0];
      }
    }
    if (!pick) return;   // ambiguous: the X6 "which exam is yours" answer decides; nothing is guessed
    if (linkedTask && linkedTask.id !== pick.id) {
      // a "Plan it" duplicate, or the first sitting's task after a resit: merged, its logged progress carried
      report.merged.push({ course: cid, item: n.name, from: linkedTask.id, fromTitle: linkedTask.title, into: pick.id, intoTitle: pick.title });
      (function (from, into) {
        writes.push(function () {
          var carry = Math.max(Number(into.completedChunks) || 0, Number(from.completedChunks) || 0);
          if (carry !== (Number(into.completedChunks) || 0)) upsertTaskRecord(into.id, { completedChunks: carry });
          if (_wgOpen(from)) upsertTaskRecord(from.id, { completed: true, completedAt: new Date(nowMs).toISOString(), completedReason: 'merged', mergedInto: into.id });
        });
      })(linkedTask, pick);
      delete takenHere[linkedTask.id];
    } else {
      report.linked.push({ course: cid, item: n.name, taskId: pick.id, title: pick.title });
    }
    n.linkedTaskId = pick.id; takenHere[pick.id] = n.id; changed = true;
    // the sitting dates an item that has no date, or only the date of a sitting it lost (source: the timetable)
    if ((!aL.date || orphanDate) && n.attempts.length === 1) {
      aL.date = Number(pick.dueAtMs); aL.dateSource = 'timeedit';
      var sh = _wgSittingHours(pick.id);
      if (sh) aL.dateEnd = Number(pick.dueAtMs) + sh * 36e5;
      report.dated.push({ course: cid, item: n.name, at: aL.date });
    }
  });

  // 2c. a deadline from outside that is a part the passport already has (Q105)
  var twins = _wgJoinTwins(ctx, cid, root, view, vById, courseTasks, takenHere, freeTask);
  writes.push.apply(writes, twins.writes);
  if (twins.changed) changed = true;

  // 3. every other piece of work has exactly one task
  /* WHO PLANS WHAT (Q97, passport_model.js planUnits): work of its own (an assignment, a lab, a quiz, a project, a
     top-level part or reading, a seminar with preparation of its own) and a STEP inside a piece of work with a time of its
     own (a survey due before the workshop, a peer review after the hand-in, a part that opens later) gets a task when none
     exists; optional work gets none; anything else (a chapter of the exam) is LINKED to a task that names it, never given
     one unasked ("Plan it" does). A step's task is due on the step's date and waits until it opens (_psSyncLinkedTasks). */
  var units = _psM('planUnits')(root, view);
  _psEachNode(root, function (n) {
    if (n.kind === 'course') return;
    var parent = n.parentId ? _psFindNode(root, n.parentId) : null;
    var tplN = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[n.kind] : null;
    if (tplN && tplN.sitting) return;   // an exam is its sitting's task (step 2)
    var unit = units[n.id] || {};
    var ownTask = !!unit.owns;
    var current = n.linkedTaskId ? byId[n.linkedTaskId] : null;
    /* A STEP THAT IS NO LONGER ONE (its date removed, or the same as its item's): its own task goes back into its item's
       (closed as merged, its time studied carried); its hours are counted in the item's task again from the next sync. */
    if (current && _wgOpen(current) && current.passportStage === true && !ownTask) {
      var ownerT = unit.owner && unit.owner !== n.id ? _psFindNode(root, unit.owner) : null;
      var into = ownerT && ownerT.linkedTaskId ? byId[ownerT.linkedTaskId] : null;
      report.merged.push({ course: cid, item: n.name, from: current.id, fromTitle: current.title, into: into ? into.id : null, intoTitle: into ? into.title : null });
      (function (from, intoT) {
        writes.push(function () {
          if (intoT && (Number(from.studiedMin) || 0) > 0) upsertTaskRecord(intoT.id, { studiedMin: (Number(intoT.studiedMin) || 0) + Number(from.studiedMin) });
          upsertTaskRecord(from.id, { completed: true, completedAt: new Date(nowMs).toISOString(), completedReason: 'merged', mergedInto: intoT ? intoT.id : null });
        });
      })(current, into);
      delete takenHere[current.id];
      n.linkedTaskId = null; changed = true;
      return;
    }
    if (!_wgNeedsWork(n, vById[n.id])) return;
    /* Linked already -- unless to the placeholder this graph made (source 'passport') while a real task that names
       the item has appeared since (Canvas, the student in Work): the real one is the item's task, the placeholder is
       merged into it (its progress carried), so one piece of work never has two tasks. */
    var placeholder = current && current.source === 'passport' && _wgOpen(current) ? current : null;
    if (current && !placeholder) return;
    // a task of this course that already names it
    var match = null;
    var free = courseTasks.filter(function (t) { return _wgOpen(t) && freeTask(t) && t.kind !== 'exam' && t.source !== 'passport'; });
    var relink = {};
    if (placeholder) relink[n.id] = true;
    for (var i = 0; i < free.length && !match; i++) {
      if (_psM('taskMatch')(root, free[i].title || '', free[i].kind, relink) === n.id) match = free[i];
    }
    if (match) {
      if (placeholder) {
        report.merged.push({ course: cid, item: n.name, from: placeholder.id, fromTitle: placeholder.title, into: match.id, intoTitle: match.title });
        (function (from, into) {
          writes.push(function () {
            var carry = Math.max(Number(into.completedChunks) || 0, Number(from.completedChunks) || 0);
            if (carry !== (Number(into.completedChunks) || 0)) upsertTaskRecord(into.id, { completedChunks: carry });
            upsertTaskRecord(from.id, { completed: true, completedAt: new Date(nowMs).toISOString(), completedReason: 'merged', mergedInto: into.id });
          });
        })(placeholder, match);
        delete takenHere[placeholder.id];
      } else {
        report.linked.push({ course: cid, item: n.name, taskId: match.id, title: match.title });
      }
      n.linkedTaskId = match.id; takenHere[match.id] = n.id; changed = true;
      return;
    }
    if (placeholder) return;
    // the same work filed under a code that is not a course yet: asked once per code, never doubled
    var foreign = ctx.allTasks.filter(function (t) {
      return _wgOpen(t) && t.kind !== 'exam' && !ctx.takenGlobal[t.id] && !takenHere[t.id] && _wgForeignCode(t, ctx.known) && !_wgCodeRefused(t.course);
    });
    var waiting = false;
    for (var fi = 0; fi < foreign.length; fi++) {
      if (_psM('taskMatch')(root, foreign[fi].title || '', foreign[fi].kind) !== n.id) continue;
      var code = _psCourse(foreign[fi].course);
      /* Once the question is out, only the best-fitting course waits for the answer; a course the code fits worse
         plans its own work now (Matris's assignment 2 is due Oct 7 and must not wait on 5DV243). */
      var pendingQ = (typeof _trGet === 'function') ? _trGet(_wgLinkFp(code)) : null;
      if (pendingQ && pendingQ.status === 'pending' && pendingQ.options && pendingQ.options.length) {
        var bestQ = pendingQ.options[0], mineQ = pendingQ.options.filter(function (o) { return o.course === cid; })[0];
        if (bestQ.course !== cid && mineQ && bestQ.fit > mineQ.fit) continue;
      }
      var byCourse = (ctx.foreignHits[code] = ctx.foreignHits[code] || {});
      var hitRow = (byCourse[cid] = byCourse[cid] || { course: cid, items: 0, fit: 0, examples: [] });
      hitRow.items++; hitRow.fit += _wgFit(foreign[fi].title, n);
      if (hitRow.examples.length < 3) hitRow.examples.push(foreign[fi].title + ' ↔ ' + n.name);
      waiting = true;
    }
    if (waiting || !ownTask) return;
    // no task anywhere: one is made, with the passport's hours and date
    var dl = dls[n.id];
    var hours = _wgHoursFor(n, vById[n.id]);
    var title = _wgTitleFor(root, n);
    var rec = { title: title, course: cid, kind: 'assignment', estHours: hours, source: 'passport', priority: 'medium',
      workKind: n.kind === 'home_exam' ? 'exam' : (typeof workKindFromTitle === 'function' ? workKindFromTitle(n.name) : 'assignment') };
    // a step of a piece of work (Q97): planned on its own, by its date, not before it opens
    if (unit.step) rec.passportStage = true;
    if (unit.opens && unit.opens > nowMs) rec.notBeforeMs = unit.opens;
    if (dl && dl.at != null && !dl.implied) rec.dueAtMs = Number(dl.at);   // a past date is planned as overdue (W2)
    else if (dl && dl.awaitingDate) {
      // the next chance after a miss has no date: the work is overdue since the missed one
      var prev = n.attempts && n.attempts.length > 1 ? n.attempts[n.attempts.length - 2] : null;
      if (prev && prev.date) rec.dueAtMs = Number(prev.date);
    }
    var id = 'TASK_' + nowMs.toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    report.created.push({ course: cid, item: n.name, taskId: id, title: title, hours: hours, dueAtMs: rec.dueAtMs || null });
    writes.push(function () { upsertTaskRecord(id, Object.assign({ id: id }, rec)); });
    n.linkedTaskId = id; takenHere[id] = n.id; changed = true;
  });

  /* 3b. A DATE THE TASK HAS AND ITS ITEM LACKS IS THE ITEM'S DATE TOO (2026-09-30, the student: "I get told to put a
     date on things that already have a date"). The passport's word reaches its task (_psSyncLinkedTasks), but the task's
     own date (Canvas's deadline event, or one put on it in Work before it was linked) never reached the item, so the
     item asked "When is it due?" while Work and Today showed the date. An item with no date of its own (or only the
     course's implied end) takes the real, not-assumed date of the task it is linked to. Never over a date the item has
     (the student's, the AI's, a feed's), never for an exam (its sitting is joined in step 2), and not for a chance
     that is waiting for its date after a miss (that task's date is the missed one). */
  _psEachNode(root, function (n) {
    if (n.kind === 'course' || !n.linkedTaskId) return;
    var tplD = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[n.kind] : null;
    if (tplD && tplD.sitting) return;
    var tk = byId[n.linkedTaskId];
    if (!tk || tk.kind === 'exam' || tk.dueAtAssumed || tk.resitUndated) return;
    /* a task the passport made has the passport's date (its own, or the one its item gives it): written back it would turn
       an inherited date into the part's own (Q97: a step after a session took its item's date and kept it when the item
       moved). Dates come back from Canvas and Work, not from the passport's own tasks. */
    if (tk.source === 'passport') return;
    var ms = Number(tk.dueAtMs);
    if (!isFinite(ms) || ms <= 0) return;
    var own = _psM('ownDeadline')(n);
    if (own && !own.implied) return;
    var atts = n.attempts || [];
    if (atts.length > 1) return;
    if (atts.length === 1) {
      if (_PS_CLOSED[atts[0].state]) return;
      atts[0].date = ms; atts[0].dateSource = 'task';
    } else {
      n.dueBy = ms; n.dueBySource = 'task';
    }
    report.dated.push({ course: cid, item: n.name, at: ms, from: 'task' });
    changed = true;
  });

  /* 3c. ITS PAGE (Q106, the student 2026-10-10: "the description should be used as quick way to find the things i need to
     do ... the head task could be a canvas page to the home page for the assignment"). A task from Canvas knows the
     assignment's page (deadlineUrlOf); the part it stands for, or that it joined as a twin (Q105), lists it among its
     links, so Work, the passport and the calendar show it. Added once, never over the student's own, at most 8. */
  _psEachNode(root, function (n) {
    if (n.kind === 'course') return;
    var ids = [];
    if (n.linkedTaskId) ids.push(n.linkedTaskId);
    (n.twins || []).forEach(function (x) { ids.push(x.taskId); });
    ids.forEach(function (id) {
      var tk = byId[id];
      var url = tk && typeof tk.url === 'string' ? tk.url : null;
      if (!url) return;
      var links = n.links || [];
      if (links.length >= 8 || links.some(function (l) { return l && l.url === url; })) return;
      n.links = links.concat([{ label: _wgPageLabel(url), url: url }]);
      report.pages = report.pages || [];
      report.pages.push({ course: cid, item: n.name, url: url });
      changed = true;
    });
  });

  // 4. a task whose item was removed from the passport is closed; one whose item came back (an Undo) is reopened
  writes.push.apply(writes, _wgRemovedItemWrites(cid, root, courseTasks, nowMs, report));
  return { changed: changed, writes: writes };
}

/* ═══ TWINS: ONE PIECE OF WORK, TWO TASKS (Q105) ═══════════════════════════════════════════════════════════════════
   The student, 2026-10-10: "fix it and everywhere it occurs in other tasks because i am pretty sure i have seen this
   kind of duplication somewhere else". Canvas makes a task per deadline under its own name; the AI's answer made the
   same work a part with its own date. Names differ ("Report review (online via Canvas)" / "Online report review",
   "Final submission (code and report)" / the assignment itself), so step 3's name match never met them: Prestanda had
   three Canvas tasks of a default 6 h beside the AI's steps, the work listed twice and its hours counted twice.
   The TIME is what they share: Canvas's deadline is the moment the part is due, starts (a session) or opens. A task
   from outside (Canvas, a deadline on the calendar), open and with a real date, that is free or only stands for a loose
   top-level item of its own (a course-page seminar with no parts and no date but the task's), is the same work as the
   ONE part with that moment (the student's choice, 2026-10-10: "join automatically" when course and time match):
     - the part's own task stays (its blocks, its time studied, its date and hours from the passport) and the twin is
       closed into it ('merged', its studied time carried); a part with no task of its own (a session, a part of a
       bigger task) gives it to the task that plans it; a part that plans work and has no task yet takes the twin;
     - two parts at that moment: the one the title names best; a tie stays apart (nothing is guessed);
     - the part remembers it (twins: what Canvas called it, and when), so the screens say it and "Not the same"
       (passport_split_twin) puts it back for good (the part's notTwins, the task's notTwin: it joins nothing again). */
var WG_TWIN_SOURCES = { injector: true, calendar_scan: true, canvas_sync: true };
var WG_TWIN_EARLY_MS = 15 * 60000, WG_TWIN_LATE_MS = 45 * 60000;   // the task's date to the part's: Canvas files a deadline as the start of a 30-min event

function _wgMomentsOf(n, byId) {
  var out = [];
  if (n.session && n.session.startMs) out.push(Number(n.session.startMs));
  var a = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
  if (a && a.date && a.dateSource !== 'implied' && a.dateSource !== 'task') out.push(Number(a.date));
  if (!a && n.dueBy && n.dueBySource && n.dueBySource !== 'implied' && n.dueBySource !== 'task') out.push(Number(n.dueBy));
  // when it opens: its own, or the moment what it comes after lets it start (planUnits' gate)
  if (n.opensAt) out.push(Number(n.opensAt));
  (n.afterIds || []).forEach(function (aid) {
    var r = byId[aid];
    if (!r) return;
    if (r.session && r.session.endMs) { out.push(Number(r.session.endMs)); return; }
    var dl = _psM('ownDeadline')(r);
    if (dl && dl.at && !dl.implied) out.push(Number(dl.at));
  });
  return out.filter(function (x) { return isFinite(x) && x > 0; });
}
function _wgNameFit(title, name) {
  var a = _wgContentWords(title), b = _wgContentWords(name), n = 0;
  for (var k in a) if (b[k]) n++;
  return n;
}
function _wgJoinTwins(ctx, cid, root, view, vById, courseTasks, takenHere, freeTask) {
  var report = ctx.report, byId = ctx.byId, nowMs = ctx.nowMs, writes = [], changed = false;
  var nodes = {};
  _psEachNode(root, function (n) { nodes[n.id] = n; });
  var units = _psM('planUnits')(root, view);
  var loose = function (L) {
    return !!L && L.parentId === root.id && !(L.children && L.children.length) && !(L.attempts && L.attempts.length)
      && (!L.dueBy || L.dueBySource === 'task');
  };
  var cands = [];
  _psEachNode(root, function (n) {
    if (n.kind === 'course') return;
    var tpl = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[n.kind] : null;
    if (tpl && tpl.sitting) return;   // an exam is its sitting (step 2)
    var ms = _wgMomentsOf(n, nodes);
    if (ms.length) cands.push({ n: n, ms: ms });
  });
  if (!cands.length) return { writes: writes, changed: false };
  courseTasks.forEach(function (t) {
    if (!_wgOpen(t) || t.kind === 'exam' || !WG_TWIN_SOURCES[t.source] || t.dueAtAssumed || t.mergedInto || t.notTwin) return;
    var due = Number(t.dueAtMs);
    if (!isFinite(due) || due <= 0) return;
    var cur = takenHere[t.id] ? nodes[takenHere[t.id]] : null;
    if (cur ? !loose(cur) : !freeTask(t)) return;
    var hits = cands.filter(function (c) {
      if (c.n === cur || c.n.linkedTaskId === t.id) return false;
      if ((c.n.notTwins || []).indexOf(t.id) >= 0) return false;
      return c.ms.some(function (m) { return m >= due - WG_TWIN_EARLY_MS && m <= due + WG_TWIN_LATE_MS; });
    });
    if (!hits.length) return;
    var pick = hits[0];
    if (hits.length > 1) {
      var fits = hits.map(function (h) { return _wgNameFit(t.title, h.n.name); });
      var best = Math.max.apply(null, fits);
      if (best <= 0 || fits.filter(function (f) { return f === best; }).length > 1) return;   // a tie: left apart
      pick = hits[fits.indexOf(best)];
    }
    var N = pick.n;
    var unit = units[N.id] || {};
    var ownT = N.linkedTaskId ? byId[N.linkedTaskId] : null;
    var ownerN = !ownT && !unit.owns && unit.owner ? nodes[unit.owner] : null;
    var into = ownT && _wgOpen(ownT) ? ownT : (ownerN && ownerN.linkedTaskId && _wgOpen(byId[ownerN.linkedTaskId]) ? byId[ownerN.linkedTaskId] : null);
    if (!into && !(unit.owns && !N.linkedTaskId)) return;   // nowhere for it to go (the part is done, or plans nothing)
    if (cur) { cur.linkedTaskId = null; }
    changed = true;
    N.twins = (N.twins || []).filter(function (x) { return x.taskId !== t.id; });
    N.twins.push({ taskId: t.id, title: t.title, dueMs: due, source: t.source });
    if (!into) {
      // the part plans work and has no task yet: this is its task
      N.linkedTaskId = t.id; takenHere[t.id] = N.id;
      report.linked.push({ course: cid, item: N.name, taskId: t.id, title: t.title, twin: true });
      return;
    }
    takenHere[t.id] = N.id;   // not free for step 3 in this pass; the record closes below
    report.merged.push({ course: cid, item: N.name, from: t.id, fromTitle: t.title, into: into.id, intoTitle: into.title, twin: true });
    writes.push(function () {
      var carry = Number(t.studiedMin) || 0;
      if (carry > 0) upsertTaskRecord(into.id, { studiedMin: (Number((getTaskRecord(into.id) || into).studiedMin) || 0) + carry });
      upsertTaskRecord(t.id, { completed: true, completedAt: new Date(nowMs).toISOString(), completedReason: 'merged', mergedInto: into.id, twinOf: { courseId: cid, nodeId: N.id } });
    });
  });
  return { writes: writes, changed: changed };
}

/* passport_split_twin { courseId, nodeId, taskId }: "Not the same" (Q105). The twin goes back to being its own task, and
   never joins that part again. */
function handlePassportSplitTwin(params) {
  var p = params || {};
  var t0 = (typeof getTaskRecord === 'function') ? getTaskRecord(p.taskId) : null;
  var r = _psMutate('passport_split_twin', p, function (root) {
    var n = _psFindNode(root, p.nodeId);
    if (!n) return { ok: false, errors: ['"' + p.nodeId + '" is not in this passport'] };
    var had = (n.twins || []).some(function (x) { return x.taskId === p.taskId; });
    if (!had) return { ok: true, root: root, changed: false };
    n.twins = n.twins.filter(function (x) { return x.taskId !== p.taskId; });
    if (!n.twins.length) delete n.twins;
    n.notTwins = (n.notTwins || []).filter(function (x) { return x !== p.taskId; }).concat([p.taskId]);
    if (n.linkedTaskId === p.taskId) n.linkedTaskId = null;
    return { ok: true, root: root, changed: true };
  }, function (before) { return _psName(before, p.nodeId) + ': ' + (t0 ? '“' + t0.title + '”' : 'that task') + ' is not the same work'; });
  if (r.status === 'success' && r.changed && t0 && t0.mergedInto && t0.completedReason === 'merged') {
    // its own work for good: it joins no part again (with only the part refusing it, the next part at that moment took it)
    upsertTaskRecord(t0.id, { completed: false, completedAt: null, completedReason: null, mergedInto: null, twinOf: null, notTwin: true });
  }
  return r;
}

/* ═══ ONE THING ONCE (Q108) ═══════════════════════════════════════════════════════════════════════════════════════
   The student, 2026-10-10: "the assignment in prestanda programming is just a mess". Prestanda's course page made
   "Code review seminar" and "Report review seminar" requirements of their own ("1 mandatory code review seminar (with a
   written substitute for non-attendance or failure)"); the AI's breakdown of the assignment listed the same two as its
   steps ("Assignment Code Review Seminar", a session on Oct 20; "Online report review", Oct 26-29). Progress showed
   "Seminar 1" and "Seminar 2" beside the assignment that holds them; Q105 joined their tasks, the items stayed twice.
   A course-page item alone (top level, no parts, no chances of its own) is the same as the one part elsewhere in the
   course that its words name, a moment or a hand-in (never study work, never an exam's chapter): taken best first,
   one to one (so "Report review" is the online review once "Code review" has the seminar), a tie left apart. The AI's
   part keeps its place in the route and takes what only the page knew: that it is mandatory, the substitute the course
   offers, how it is graded, the page's words. The page's item goes (one revision: the passport's Undo puts it back). */
var WG_WORK_KINDS = { part: true, reading: true, exercise: true, video: true, revision: true, course: true };
function _wgPageFacts(text) {
  var s = String(text || '');
  var sub = s.match(/\(([^()]*substitute[^()]*)\)/i) || s.match(/(written substitute[^.;]*)/i);
  return { mandatory: /\bmandatory\b|\bobligatorisk|\bcompulsory\b|\brequired attendance\b/i.test(s), substitute: sub ? sub[1].replace(/^with\s+/i, '').trim() : null };
}
function _wgMergeNodeTwins(ctx, cid, root) {
  var nodes = {}, underSitting = {};
  _psEachNode(root, function (n) { nodes[n.id] = n; });
  var tplOf = function (k) { return (typeof PASSPORT_KIND_TEMPLATES !== 'undefined' && PASSPORT_KIND_TEMPLATES[k]) || {}; };
  (root.children || []).forEach(function (r) { if (tplOf(r.kind).sitting) _psEachNode(r, function (x) { underSitting[x.id] = true; }); });
  var loners = (root.children || []).filter(function (n) {
    if (n.origin !== 'ingest' || (n.children && n.children.length) || (n.attempts && n.attempts.length) || WG_WORK_KINDS[n.kind] || tplOf(n.kind).sitting) return false;
    var lt = n.linkedTaskId ? ctx.byId[n.linkedTaskId] : null;
    return !(lt && _wgOpen(lt));   // its task is joined first (Q105); then it can go
  });
  if (!loners.length) return false;
  var cands = [];
  _psEachNode(root, function (n) {
    if (n === root || n.parentId === root.id || underSitting[n.id] || WG_WORK_KINDS[n.kind] || tplOf(n.kind).sitting) return;
    cands.push(n);
  });
  var pairs = [];
  loners.forEach(function (I) {
    cands.forEach(function (A) {
      if ((I.notSameAs || []).indexOf(A.id) >= 0) return;
      var sc = _wgNameFit(I.name, A.name);
      if (sc >= 2) pairs.push({ I: I, A: A, sc: sc });
    });
  });
  var takenI = {}, takenA = {}, merged = false;
  for (;;) {
    var open = pairs.filter(function (p) { return !takenI[p.I.id] && !takenA[p.A.id]; });
    if (!open.length) break;
    var pick = null;
    // the strongest pair whose page item has one best part left (a tie is left apart)
    open.sort(function (a, b) { return b.sc - a.sc; });
    for (var i = 0; i < open.length && !pick; i++) {
      var p = open[i];
      var rivals = open.filter(function (q) { return q.I === p.I && q.sc === p.sc; });
      if (rivals.length === 1) pick = p;
    }
    if (!pick) break;
    takenI[pick.I.id] = true; takenA[pick.A.id] = true;
    var I = pick.I, A = pick.A;
    var facts = _wgPageFacts((I.source || '') + ' ' + I.name);
    if (facts.mandatory && A.mandatory !== false) A.mandatory = true;
    if (facts.substitute && !A.substitute) A.substitute = facts.substitute;
    if (I.gradeInfo && !A.gradeInfo) A.gradeInfo = I.gradeInfo;
    if (I.source && !A.pageSource) A.pageSource = I.source;
    if (I.description && !A.description) A.description = I.description;
    (I.links || []).forEach(function (l) { A.links = A.links || []; if (A.links.length < 8 && !A.links.some(function (x) { return x.url === l.url; })) A.links.push(l); });
    (I.twins || []).forEach(function (tw) { A.twins = A.twins || []; if (!A.twins.some(function (x) { return x.taskId === tw.taskId; })) A.twins.push(tw); });
    A.sameAs = (A.sameAs || []).concat([{ id: I.id, name: I.name, kind: I.kind }]);
    root.children = root.children.filter(function (x) { return x !== I; });
    ctx.report.nodesMerged = ctx.report.nodesMerged || [];
    ctx.report.nodesMerged.push({ course: cid, from: I.name, into: A.name, mandatory: !!A.mandatory });
    merged = true;
  }
  return merged;
}

/* What a page is called in a list of links: the place it is on. */
function _wgPageLabel(url) {
  var u = String(url).toLowerCase();
  if (/labresults/.test(u)) return 'Lab submission';
  if (/canvas|instructure/.test(u)) return /\/quizzes\//.test(u) ? 'Canvas quiz' : /\/discussion_topics\//.test(u) ? 'Canvas discussion' : 'Canvas page';
  return 'Page';
}

/* The questions a reconcile found: one per unknown code, the best-fitting course first. */
function _wgAskFound(ctx) {
  Object.keys(ctx.foreignHits).forEach(function (code) {
    var cands = Object.keys(ctx.foreignHits[code]).map(function (c) { return ctx.foreignHits[code][c]; })
      .sort(function (a, b) { return (b.fit - a.fit) || (b.items - a.items) || (a.course < b.course ? -1 : 1); });
    ctx.report.asked.push({ code: code, courses: cands.map(function (c) { return c.course; }), best: cands[0].course });
    if (!ctx.dry) _wgAskCourseLink(code, cands);
  });
}

/* Step 4 on its own, for a passport restore (Undo, going back in history): the tree is put back as it was and only
   the tasks follow it, so the Undo's own undo still applies (no new revision). */
function _wgRemovedItemWrites(cid, root, courseTasks, nowMs, report) {
  var writes = [];
  var nodeIds = {};
  var linkedTo = {};
  _psEachNode(root, function (n) { nodeIds[n.id] = true; if (n.linkedTaskId) linkedTo[n.linkedTaskId] = n.id; });
  courseTasks.forEach(function (t) {
    if (!t.passport || _psCourse(t.passport.courseId) !== cid || !t.passport.nodeId) return;
    if (_wgOpen(t)) {
      if (nodeIds[t.passport.nodeId]) return;   // its item still exists (linked, or unlinked on purpose): left alone
      if (report) report.closed.push({ course: cid, taskId: t.id, title: t.title, reason: 'removed_from_passport' });
      writes.push(function () { upsertTaskRecord(t.id, { completed: true, completedAt: new Date(nowMs).toISOString(), completedReason: 'removed_from_passport' }); });
    } else if (t.completedReason === 'removed_from_passport' && linkedTo[t.id] === t.passport.nodeId) {
      if (report) report.reopened.push({ course: cid, taskId: t.id, title: t.title });
      writes.push(function () { upsertTaskRecord(t.id, { completed: false, completedAt: null, completedReason: null }); });
    }
  });
  return writes;
}

/** After a passport restore: the tasks follow the restored tree (closed / reopened), the tree itself is not touched. */
function wgFollowRestore(cid, root) {
  if (typeof listAllTaskRecords !== 'function') return;
  var tasks = _wgAllTasks().filter(function (t) { return wgCourseOfTask(t) === cid; });
  _wgRemovedItemWrites(cid, root, tasks, _psNowMs(), null).forEach(function (w) { w(); });
}

/* ── Work -> passport: one item, edited from either side ────────────────────────────────────────────────────────
   The passport is the source of truth for an item's date and hours (the student's decision, 2026-09-27), so a date or
   hours set on its task in Work is written to the ITEM (the next passport sync then agrees instead of overwriting it).
   The date goes where the passport keeps it: the latest attempt of an item with attempts (a missed lab's next chance),
   else its own due date. An exam's date is its sitting (the timetable's) and is not written from Work. Hours go to a
   leaf item's estimate (a broken-down item's hours are the sum of its parts, and Work's number stays Work's). */
function wgWriteBackTaskEdit(taskId, params) {
  var t = (typeof getTaskRecord === 'function') ? getTaskRecord(taskId) : null;
  if (!t || !t.passport || !t.passport.courseId || !t.passport.nodeId || typeof loadPassport !== 'function') return null;
  var cid = _psCourse(t.passport.courseId);
  var loaded = loadPassport(cid);
  var n = loaded.root ? _psFindNode(loaded.root, t.passport.nodeId) : null;
  if (!n || n.linkedTaskId !== taskId) return null;
  var tpl = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[n.kind] : null;
  var fields = {};
  var clear = params.clearDue === true || params.clearDue === 'true';
  if ((params.dueAtMs !== undefined || clear) && !(tpl && tpl.feedExam)) {
    var at = clear ? null : Number(params.dueAtMs);
    if (n.attempts && n.attempts.length) fields.attemptDate = at; else fields.dueBy = at;
  }
  var hoursNow = Number(t.estHours);
  var leaf = !(n.children && n.children.length);
  var hoursEdit = params.estHours !== undefined || params.deltaHours !== undefined;
  if (hoursEdit && leaf && hoursNow > 0) fields.estimateHours = Math.round(hoursNow * 10) / 10;
  if (hoursEdit && !leaf) {
    // a broken-down item: Work's number is the student's own and the passport's sum no longer overrides it
    upsertTaskRecord(taskId, { passport: Object.assign({}, t.passport, { hoursByStudent: true }) });
  }
  if (!Object.keys(fields).length) return hoursEdit && !leaf ? { status: 'success', courseId: cid, nodeId: n.id, fields: [], kept: 'hoursByStudent' } : null;
  if (fields.estimateHours !== undefined) {
    // the passport now carries the student's number: it is synced again, not "the student's own, left alone"
    var facet = Object.assign({}, t.passport, { syncedHours: fields.estimateHours, hoursByStudent: false });
    upsertTaskRecord(taskId, { passport: facet });
  }
  var r = handlePassportEditNode({ courseId: cid, nodeId: n.id, fields: fields });
  return { status: r.status, courseId: cid, nodeId: n.id, fields: Object.keys(fields), message: r.message || null, undo: r.undo || null };
}

/* ── One resit mechanism ────────────────────────────────────────────────────────────────────────────────────────
   An exam that is a passport item has its attempts in the passport: "failed", "absent", "I sit the other one" and
   "passed" said on the exam in Work are recorded THERE (the passport opens the next attempt, and the task follows it:
   carried to the resit's date, waiting while it has none, closed when passed). The exam plan's own resit-prep task is
   only for a course without a passport. Returns null when the exam is not a passport item (the exam plan answers). */
var _WG_EXAM_STEP = { defer: 'deferred', failed: 'failed', absent: 'missed', passed: 'passed' };
function _wgLinkedExamNode(t, opts) {
  if (!t || typeof loadPassport !== 'function') return null;
  if (t.passport && t.passport.courseId && t.passport.nodeId) {
    var cid0 = _psCourse(t.passport.courseId);
    var loaded0 = loadPassport(cid0);
    var n0 = loaded0.root ? _psFindNode(loaded0.root, t.passport.nodeId) : null;
    if (n0 && n0.linkedTaskId === t.id && n0.attempts && n0.attempts.length) return { cid: cid0, node: n0 };
  }
  /* ROOT C (2026-10-01, the AI exam): the student answered the AI / Matris clash on the AI exam, but the passport exam was
     not linked to that task (ROOT A/B had tied it to a workshop), so the answer was recorded on the task alone: the task
     said "re-exam", the passport (and so Progress) said nothing. The course's ONE exam is that task's exam when it is not
     linked to another real, open sitting: it is linked to it here, and the answer goes through the passport like any
     other. opts.readOnly finds without linking. */
  if (t.kind !== 'exam' || !_wgIsTimetableExamTask(t) || typeof _psFeedExamNodes !== 'function') return null;
  var cid = wgCourseOfTask(t);
  var loaded = cid ? loadPassport(cid) : null;
  if (!loaded || !loaded.root) return null;
  var nodes = _psFeedExamNodes(loaded.root);
  /* the course's only exam, or, with several, the one dated at this sitting (within a day) -- never a guess between two */
  if (nodes.length > 1) {
    nodes = nodes.filter(function (x) {
      var la = x.attempts[x.attempts.length - 1];
      return la && la.date && Math.abs(Number(la.date) - Number(t.dueAtMs)) < 24 * 3600000;
    });
  }
  if (nodes.length !== 1) return null;
  var n = nodes[0];
  var other = n.linkedTaskId && n.linkedTaskId !== t.id ? getTaskRecord(n.linkedTaskId) : null;
  if (other && _wgOpen(other) && _wgIsTimetableExamTask(other) && other.examRole !== 'not_mine') return null;
  if (opts && opts.readOnly) return { cid: cid, node: n };
  var first = n.attempts[n.attempts.length - 1];
  if (!first || first.n !== 1 || _PS_CLOSED[first.state]) return { cid: cid, node: n };
  var r = _psMutate('passport_edit_node', { courseId: cid }, function (root) {
    var out = JSON.parse(JSON.stringify(root));
    var m = _psFindNode(out, n.id);
    m.linkedTaskId = t.id;
    var a = m.attempts[m.attempts.length - 1];
    if (a.dateSource !== 'user') { a.date = Number(t.dueAtMs); a.dateSource = 'timeedit'; delete a.sourceUid; }
    return { ok: true, root: out, errors: [], changed: true };
  }, function () { return n.name + ': linked to its exam sitting'; });
  if (!r || r.status !== 'success') return null;
  var re = loadPassport(cid);
  var n2 = re.root ? _psFindNode(re.root, n.id) : null;
  return n2 ? { cid: cid, node: n2 } : null;
}
function wgExamAnswer(t, answer, note) {
  if (!_WG_EXAM_STEP[answer] && answer !== 'reopen') return null;
  var hit = _wgLinkedExamNode(t);
  if (!hit) return null;
  var n = hit.node, cid = hit.cid;
  if (answer === 'reopen') {
    // back to before the answer: the attempt the answer opened goes, the answered one is open again
    var r0 = _psMutate('passport_edit_node', { courseId: cid }, function (root) {
      var out = JSON.parse(JSON.stringify(root));
      var m = _psFindNode(out, n.id);
      var last = m.attempts[m.attempts.length - 1];
      /* the attempt the answer opened: untouched (no step recorded). It may carry a date the TIMETABLE gave it meanwhile (the
         re-exam's sitting, 2026-10-01): that is not the student's work, so it still goes, and the sitting is kept on the exam
         as a later chance (laterSittings) rather than lost. A date the student typed keeps the attempt. */
      var fresh = m.attempts.length > 1 && last.state === 'not_started' && (!last.date || last.dateSource === 'timeedit')
        && !Object.keys(last.checkpoints || {}).some(function (k) { return last.checkpoints[k] != null; });
      if (fresh && last.date && last.sourceUid) {
        m.laterSittings = (m.laterSittings || []).filter(function (x) { return x && x.uid !== last.sourceUid; })
          .concat([{ uid: last.sourceUid, dateMs: Number(last.date), endMs: last.dateEnd || null, title: 'Re-exam' }]);
      }
      if (fresh) m.attempts.pop();
      var a = m.attempts[m.attempts.length - 1];
      if (!_PS_CLOSED[a.state] && a.state !== 'passed' && !fresh) return { ok: true, root: root, errors: [], changed: false };
      a.state = 'in_progress';
      if (a.checkpoints && 'result' in a.checkpoints) a.checkpoints.result = null;
      return { ok: true, root: out, errors: [], changed: true };
    }, function () { return n.name + ': open again'; });
    if (r0.status !== 'success') return { status: 'error', message: r0.message };
    upsertTaskRecord(t.id, { completed: false, completedAt: null, completedReason: null, examResult: null,
      examRole: t.examRole === 'deferred' ? null : (t.examRole || null) });
    return { status: 'success', message: t.title + ' is open again (and in the course passport).', task: getTaskRecord(t.id) };
  }
  var a = n.attempts[n.attempts.length - 1];
  var r = handlePassportRecordStep({ courseId: cid, nodeId: n.id, step: _WG_EXAM_STEP[answer], attempt: a.n });
  if (r.status !== 'success') return { status: 'error', message: r.message };
  var patch = answer === 'defer' ? { examRole: 'deferred' } : { examResult: answer };
  if (note) patch.examNote = note;
  var rec = upsertTaskRecord(t.id, patch);
  if (answer === 'passed') {
    return { status: 'success', message: 'Passed: well done. It is ticked in the course passport; no resit study is planned.', task: getTaskRecord(t.id) };
  }
  var after = _wgLinkedExamNode(getTaskRecord(t.id));
  var next = after ? after.node.attempts[after.node.attempts.length - 1] : null;
  var msg = (answer === 'defer' ? 'You sit the other exam.' : 'Noted.') + (next && next.date
    ? ' What is left of it moves to the re-exam (' + new Date(next.date).toDateString() + '): its study is planned.'
    : ' The re-exam has no date yet: what is left of it is planned in the time nothing dated needs, and moves to the re-exam when it is dated.');
  return { status: 'success', message: msg, task: getTaskRecord(t.id) || rec, resit: null, passport: { courseId: cid, nodeId: n.id, undo: r.undo || null } };
}

/**
 * Make the passports and the planner one list, for every course with a passport. @param {{dryRun?:boolean}} opts
 * @return the report {status, linked, created, merged, closed, cleared, dated, asked, courses}
 */
function reconcileWorkGraph(opts) {
  opts = opts || {};
  var dry = opts.dryRun === true;
  if (typeof loadPassport !== 'function' || typeof listAllTaskRecords !== 'function') return { status: 'unavailable' };
  var run = function () {
    var ctx = _wgContext(_psProps().getProperties(), dry);
    _psAllPassports(ctx.all).map(function (p) { return p.courseId; }).forEach(function (cid) {
      // inside a replan that gives way (S11b): each course is its own revision, so a waiting save may go between two
      if (typeof sfShouldYield === 'function' && sfShouldYield()) return;
      var loaded = loadPassport(cid);
      if (!loaded.root) return;
      var root = JSON.parse(JSON.stringify(loaded.root));
      var res = _wgReconcileCourse(ctx, cid, root);
      if (dry) return;
      if (res.changed) {
        var saved = _psSave(cid, root, loaded.all, loaded.head, ctx.nowMs, { action: 'work_graph', label: 'Passport and Work brought together', quiet: true });
        if (!saved.ok) { ctx.report.status = 'partial'; return; }
      }
      res.writes.forEach(function (w) { w(); });
      _psSyncLinkedTasks(cid, root);
    });
    _wgAskFound(ctx);
    return ctx.report;
  };
  // one snapshot for all its reads (write-through: its own writes are seen); nested in the engine's when called there
  /* One call settles it: a question asked in this pass lets the courses that fit it worse plan their own work, which
     would otherwise wait for the next call (and the engine run after it would plan a different world). */
  var settle = function () {
    var rep = run();
    if (dry || !rep.asked.length) return rep;
    var again = run();
    ['linked', 'created', 'merged', 'closed', 'reopened', 'cleared', 'dated'].forEach(function (k) { rep[k] = rep[k].concat(again[k]); });
    return rep;
  };
  var scoped = function () { return (typeof withReadSnapshot === 'function') ? withReadSnapshot(settle) : settle(); };
  return (dry || opts.lockHeld === true) ? scoped() : withLock(20000, scoped, function () { return { status: 'busy' }; });
}

/* OLD OVERDUE DEBT IS CLEARED (W2 follow-up, 2026-09-27). Before W2 an overdue task was also filed as OVERDUE:<task>
   catch-up debt ("declared", the whole estimate); since W2 overdue work is planned as itself. Records left from before
   stayed in the ledger (production: 6 h of "AI catch-up" for "Assignment 1 - Othello", already handed in, its task
   gone). Every OVERDUE: record is removed: an open task is planned as itself, a done or deleted one owes nothing, and
   since the assignment record became a facet of its task (P2-4b) there is no work that only this debt stood for.
   @return the keys removed */
function wgClearDoubleCountedDebt() {
  if (typeof getSessionMap !== 'function' || typeof getTaskRecord !== 'function') return [];
  var map = getSessionMap() || {};
  var gone = [];
  Object.keys(map).forEach(function (k) {
    var rec = map[k] || {};
    /* also: a class "missed for the exam" where the "exam" was one of the app's own study blocks (the bug fixed in
       module2_generator _isExamOccasion); only records carrying that exact signature */
    var fakeExamDebt = k.indexOf('LECTURE_DEBT:') === 0 && /for the exam: (?:✓\s*Done:\s*)?[🎯🫐📖🔁]/u.test(String(rec.reason || ''));
    if (k.indexOf('OVERDUE:') !== 0 && !fakeExamDebt) return;
    removeSessionRecord(k); gone.push(k);
  });
  return gone;
}

/* Inside a passport write (_psMutate): the same reconcile on the tree about to be saved, so the student's edit and its
   consequences are ONE revision (their Undo keeps working). Returns a function the writer calls after it saved. */
function wgReconcileInWrite(cid, root, all) {
  var ctx = _wgContext(all, false);
  var res = _wgReconcileCourse(ctx, cid, root);
  return function after() {
    res.writes.forEach(function (w) { w(); });
    _wgAskFound(ctx);
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { reconcileWorkGraph: reconcileWorkGraph, wgReconcileInWrite: wgReconcileInWrite, wgCourseOfTask: wgCourseOfTask };
}
