/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   PROGRESS (student-first SF1, 2026-09-27): how close the student is to passing each course, from what they did.

   The app had progress in three places that did not know about each other (a task's chunks, a count of pages or
   problems, the passport's ticked parts), a Progress panel hidden in Work that counted only the blocks it had loaded,
   and nothing that answered the question a student actually has: "am I going to pass this course?". get_progress
   answers it from one read of the store:

     requirements  what the course needs to be passed (the passport's items under the course: the exam, the mandatory
                   hand-ins, labs, seminars), each with where it stands on its chain (not started, in progress, handed
                   in and waiting for a result, passed, moved to its next chance) and how far the work behind it is;
     work          the course's other open work the planner holds (a chapter's reading, exercises) that no requirement
                   stands for;
     ready         for each, what the plan will have done by its date, from the engine's own projection
                   (LAST_DEFICIT_TELEMETRY.outlook.ready): nothing here plans anything;
     days          minutes studied per day per course (the study ledger, STUDYLOG);
     estimates     where the student's real pace says an estimate is off, a suggested new one (never applied here:
                   the student taps it, and update_task does it);
     overruns      work whose planned time has all been studied but that is not done: the planner books nothing more
                   for it, so the student is asked how much is left.

   A PURE read (COCKPIT_PURE_READS): one getProperties() for the passports and the log, the task list, nothing written.
   Pinned by scratch/overhaul/probe_sf1_ledger.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var PROGRESS_DAY_MS = 86400000;

function _pgStartOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }

/* A task's minutes done and needed, in its own chunk length (the planner's view: chunks * length + carry). */
function _pgTaskMinutes(t) {
  // its estimate, not its chunks rounded up (Q107: rules.js taskNeedMinutes, the one definition)
  var m = taskNeedMinutes(t);
  return { doneMin: m.doneMin, needMin: m.needMin, studiedMin: Math.round(Number(t.studiedMin) || 0), unitMin: m.unitMin };
}

/* ── THE STUDENT'S PACE (Q34) ───────────────────────────────────────────────────────────────────
   From the parts measured on every task (passport_state.js _psPaceStep: a tick against the time studied for it since
   the last one), how long work takes this student against its estimate. Cautious on purpose: PACE_PRIOR_MIN of "as
   estimated" is mixed in, so a few parts move it little; nothing is said before PACE_MIN_EVIDENCE_MIN have been
   measured; and it never goes below PACE_FLOOR (a plan cut short before an exam costs more than one with time to
   spare) nor above PACE_CEIL. A task's own parts count first, the rest of the student's work backs them up. */
var PACE_PRIOR_MIN = 600, PACE_TASK_PRIOR_MIN = 120, PACE_MIN_EVIDENCE_MIN = 180, PACE_FLOOR = 0.7, PACE_CEIL = 2;
function _pgClampPace(f) { return Math.round(Math.max(PACE_FLOOR, Math.min(PACE_CEIL, f)) * 100) / 100; }
function studyPace(tasks) {
  var est = 0, act = 0, n = 0;
  (tasks || []).forEach(function (t) {
    var p = t && t.pace;
    if (!p || !(Number(p.est) > 0)) return;
    est += Number(p.est); act += Math.max(0, Number(p.act) || 0); n += Number(p.n) || 0;
  });
  var out = { estMin: Math.round(est), actMin: Math.round(act), parts: n, factor: null };
  if (est >= PACE_MIN_EVIDENCE_MIN) out.factor = _pgClampPace((act + PACE_PRIOR_MIN) / (est + PACE_PRIOR_MIN));
  return out;
}
/* One task's pace: its own parts, backed by the student's overall pace. */
function _pgTaskPace(t, overall) {
  var p = (t && t.pace) || {};
  var e = Math.max(0, Number(p.est) || 0), a = Math.max(0, Number(p.act) || 0);
  return _pgClampPace((a + PACE_TASK_PRIOR_MIN * overall) / (e + PACE_TASK_PRIOR_MIN));
}

/* Leaves under a derived node: done / total, and by hours. */
function _pgParts(v) {
  var leaves = [];
  var walk = function (x) { if (!x.children || !x.children.length) leaves.push(x); else x.children.forEach(walk); };
  (v.children || []).forEach(walk);
  if (!leaves.length) return null;
  var done = leaves.filter(function (l) { return l.state === 'done'; }).length;
  return { done: done, total: leaves.length, doneHours: Math.round((v.doneHours || 0) * 10) / 10, hours: Math.round((v.hours || 0) * 10) / 10 };
}

/* Where a requirement stands on its chain, in one word the screen translates. */
function _pgStage(node, v) {
  // one rule for anything (Q113, passport_model.js passStateOf); the copy below only answers without the model
  if (typeof passStateOf === 'function') return passStateOf(node, v, []).stage;
  var a = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  var prev = node.attempts && node.attempts.length > 1 ? node.attempts[node.attempts.length - 2] : null;
  if (v && v.state === 'done') return 'done';
  if (v && v.state === 'failed') return 'failed';
  if (a) {
    if (a.state === 'passed') return 'done';
    if (a.state === 'failed' || a.state === 'komplettering') return a.state === 'komplettering' ? 'completion' : 'failed';
    var cp = a.checkpoints || {};
    if (cp.submitted || cp.sat || a.state === 'submitted' || a.state === 'awaiting_result') return 'waiting_result';
    if (prev && (prev.state === 'deferred' || prev.state === 'missed')) return 'next_chance';
    if (prev && prev.state === 'failed') return 'resit';   // failed once, the next sitting is open (Q17)
    if (a.state === 'deferred' || a.state === 'missed') return 'next_chance';
    if (cp.worked && node.kind === 'lab') return 'waiting_result';
    // the kind's last step before its result (a presentation presented, Q95): handed over, waiting for the result
    var chainP = ((typeof _ppTemplate === 'function' ? _ppTemplate(node.kind) : null) || {}).checkpoints || [];
    var lastP = chainP.filter(function (c) { return c !== 'result'; }).slice(-1)[0];
    if (lastP && lastP !== 'registered' && cp[lastP]) return 'waiting_result';
    if (cp.worked) return 'worked';
  }
  return null;   // decided by the work behind it
}

/* The engine's projection for a task: what it will have done by its date. */
function _pgVerdict(task, mins, ready, nowMs) {
  if (!task) return { verdict: 'unknown' };
  if (task.completed) return { verdict: 'done', readyFraction: 1 };
  var r = ready && ready[task.id];
  var remaining = Math.max(0, mins.needMin - mins.doneMin);
  if (remaining <= 0) return { verdict: 'ready', readyFraction: 1 };
  if (task.dueAtAssumed) return { verdict: 'no_date', readyFraction: null };
  if (!r) return { verdict: 'unknown', readyFraction: null };
  var gets = Number(r[0]) || 0, readyOn = Number(r[2]) || 0, beyond = r[3] === 1;
  var frac = mins.needMin > 0 ? Math.min(1, (mins.doneMin + gets) / mins.needMin) : 1;
  var out = { readyFraction: Math.round(frac * 100) / 100, readyOnMs: readyOn || null, plannedMin: gets };
  if (task.dueAtMs && task.dueAtMs < nowMs) out.verdict = readyOn ? 'late_ready' : 'overdue';
  else if (readyOn) out.verdict = 'ready';
  else if (beyond) out.verdict = 'on_the_way';
  else out.verdict = 'short';
  return out;
}

/* The attempts of a requirement as the screen draws its trail: each attempt's state and date and which steps of the
   chain it holds (Q17: "which attempt am I on, what state is it in, and what was the previous stage"). */
function _pgAttempts(node) {
  if (!node || !node.attempts || !node.attempts.length) return null;
  var tpl = (typeof _ppTemplate === 'function') ? _ppTemplate(node.kind) : null;
  var chain = ((tpl && tpl.checkpoints) || []).slice();
  return {
    chain: chain,
    list: node.attempts.map(function (a) {
      var cp = {};
      chain.forEach(function (c) { var v = (a.checkpoints || {})[c]; cp[c] = v == null || v === false ? 0 : (typeof v === 'number' ? v : 1); });
      // where the date came from, and the official one beside a date the student set (Q74: "Canvas says ...")
      return { n: a.n, state: a.state, date: a.date || null, dateEnd: a.dateEnd || null, checkpoints: cp,
        mark: a.mark || null, closedAt: typeof a.closedAt === 'number' ? a.closedAt : null, snapshot: a.snapshot || null,
        dateSource: a.dateSource || null, officialDate: a.officialDate && typeof a.officialDate.ms === 'number' ? { source: a.officialDate.source, ms: a.officialDate.ms } : null };
    })
  };
}

/* THE OTHER CHANCES ON THE CALENDAR (Q19: "the JSON doesn't even include future attempts"): for an exam, the course's
   other dated exams after the attempt it is on (a re-exam, another sitting), nearest first. From the task store, so this
   stays a pure read. The student can aim at one of them, which skips the open chance. */
function _pgUpcoming(cid, node, tasks, nowMs, afterMs, includeResits) {
  if (!node) return [];
  /* A HAND-IN'S LATER DEADLINES (Q73): a re-submission or late deadline the course page named (laterSittings from the page,
     uid "page:") is a later chance of an assignment or a lab too; shown once the first chance is no longer open, as a
     re-exam is. */
  if (node.kind !== 'exam' && node.kind !== 'home_exam') {
    if (!node.attempts || !node.attempts.length) return [];
    var curH = node.attempts[node.attempts.length - 1];
    var onFirstH = !includeResits && !!curH && curH.n === 1 && !(typeof _PS_CLOSED !== 'undefined' && _PS_CLOSED[curH.state]);
    if (onFirstH) return [];
    var afterH = Math.max(nowMs, Number(afterMs) || 0);
    return (node.laterSittings || []).filter(function (x) { return x && Number(x.dateMs) > afterH; }).map(function (x) {
      return { taskId: null, title: String(x.title || 'Later deadline'), dateMs: Number(x.dateMs), endMs: Number(x.endMs) || null, resit: true };
    }).sort(function (a, b) { return a.dateMs - b.dateMs; }).slice(0, 4);
  }
  /* A RE-EXAM IS NOT SHOWN BEFORE THE FIRST SITTING HAS HAPPENED (2026-10-01, the student: "why do I care about re-examination
     when I have not done the first one"). While the exam is on its first chance and that chance is still open, the re-sittings
     are left out; they appear once it is skipped, missed or failed. "Skip this chance" still finds the date (includeResits). */
  var cur = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  var onFirst = !includeResits && !!cur && cur.n === 1 && !(typeof _PS_CLOSED !== 'undefined' && _PS_CLOSED[cur.state]);
  var isResitItem = function (u) { return u.resit === true || ((typeof isResitTitle === 'function') && isResitTitle(u.title)); };
  var after = Math.max(nowMs, Number(afterMs) || 0);
  var ck = String(cid).toUpperCase();
  /* re-sittings the timetable listed that no attempt has taken yet (passportLinkExamSitting): a later chance to aim at, with
     no task and so no study planned for it */
  var fromTimetable = ((node.laterSittings || [])).filter(function (x) { return x && Number(x.dateMs) > after; }).map(function (x) {
    return { taskId: null, title: String(x.title || 'Re-exam'), dateMs: Number(x.dateMs), endMs: Number(x.endMs) || null, resit: true };
  });
  var fromTasks = (tasks || []).filter(function (t) {
    if (!t || t.kind !== 'exam' || t.completed || t.dueAtAssumed || t.resitUndated || t.examRole === 'not_mine') return false;
    if (t.id === node.linkedTaskId || /^TASK_|^catchup:/.test(String(t.id))) return false;
    var c = (typeof wgCourseOfTask === 'function') ? wgCourseOfTask(t) : String(t.course || '').toUpperCase();
    return String(c).toUpperCase() === ck && isFinite(Number(t.dueAtMs)) && Number(t.dueAtMs) > after;
  }).sort(function (a, b) { return a.dueAtMs - b.dueAtMs; }).slice(0, 4).map(function (t) {
    return { taskId: t.id, title: String(t.title || '').replace(/^\[[^\]]*\]\s*/g, ''), dateMs: Number(t.dueAtMs), endMs: Number(t.sittingEndMs) || null, resit: t.examRole === 'resit_prep' };
  });
  return fromTimetable.concat(fromTasks).filter(function (u) { return !(onFirst && isResitItem(u)); }).sort(function (a, b) { return a.dateMs - b.dateMs; }).slice(0, 4);
}

/* What was studied before a failed sitting and is marked to revise: the parts, so they can be listed and ticked off. */
function _pgRevise(node) {
  var out = [];
  var walk = function (x) {
    (x.children || []).forEach(function (c) {
      if (c.children && c.children.length) walk(c);
      else if (c.revise === true && c.state === 'done') out.push({ id: c.id, name: c.name, hours: Math.round((((c.estimate && c.estimate.hours) || 0) * 10)) / 10 });
    });
  };
  if (node) walk(node);
  return out;
}

/* A REQUIREMENT'S STEPS (Q97): the tasks of the steps inside it that are planned on their own (a survey due before the
   workshop), with where each stands, and the requirement's progress and forecast over all of them: the fraction weighted
   by the work in each, the verdict the worst of them (a step that will not be ready makes the requirement short). */
var _PG_WORST = ['overdue', 'short', 'late_ready', 'on_the_way', 'unknown', 'no_date', 'ready', 'waiting', 'done'];
function _pgWithSteps(row, stepTasks, o) {
  if (!stepTasks.length || row.stage === 'done' || row.stage === 'waiting_result') return row;
  var all = (o.task ? [o.task] : []).concat(stepTasks.map(function (st) { return st.task; }));
  var need = 0, done = 0, will = 0;
  var steps = stepTasks.map(function (st) {
    var m = _pgTaskMinutes(st.task);
    var v = st.task.completed ? { verdict: 'done', readyFraction: 1 } : _pgVerdict(st.task, m, o.ready, o.nowMs);
    var fr = (typeof taskProgressFraction === 'function') ? taskProgressFraction(st.task) : (m.needMin ? m.doneMin / m.needMin : 0);
    return { nodeId: st.nodeId, name: st.name, taskId: st.task.id, dueMs: st.task.dueAtAssumed ? null : (st.task.dueAtMs || null),
      notBeforeMs: Number(st.task.notBeforeMs) || null, verdict: v.verdict, readyFraction: v.readyFraction === undefined ? null : v.readyFraction,
      fraction: Math.round(Math.min(1, Math.max(0, fr)) * 100) / 100, done: !!st.task.completed };
  });
  all.forEach(function (t) {
    var m = _pgTaskMinutes(t);
    var fr = t.completed ? 1 : ((typeof taskProgressFraction === 'function') ? taskProgressFraction(t) : (m.needMin ? m.doneMin / m.needMin : 0));
    var r = o.ready && o.ready[t.id];
    need += m.needMin; done += m.needMin * Math.min(1, Math.max(0, fr));
    will += t.completed ? m.needMin : Math.min(m.needMin, m.doneMin + (r ? Number(r[0]) || 0 : 0));
  });
  row.steps = steps;
  if (need > 0) {
    row.progress.fraction = Math.round((done / need) * 100) / 100;
    row.progress.needMin = Math.round(need); row.progress.doneMin = Math.round(done);
  }
  var worst = [row.verdict].concat(steps.filter(function (s) { return !s.done; }).map(function (s) { return s.verdict; }))
    .sort(function (a, b) { return _PG_WORST.indexOf(a) - _PG_WORST.indexOf(b); })[0];
  if (worst && _PG_WORST.indexOf(worst) < _PG_WORST.indexOf(row.verdict)) row.verdict = worst;
  if (need > 0 && row.readyFraction !== null) row.readyFraction = Math.round(Math.min(1, will / need) * 100) / 100;
  return row;
}

function _pgRow(o) {
  var t = o.task, mins = t ? _pgTaskMinutes(t) : null;
  var parts = o.view ? _pgParts(o.view) : null;
  /* One definition with the planner (taskProgressFraction, assignment_state.js): ticked parts where the work is broken
     down, time studied only for the hours that are not. An item with no work behind it yet reads its parts. */
  var units = null;
  var fraction = 0;
  if (t && typeof taskProgressFraction === 'function') fraction = taskProgressFraction(t);
  else if (parts && parts.hours > 0) fraction = parts.doneHours / parts.hours;
  else if (parts && parts.total) fraction = parts.done / parts.total;
  fraction = Math.min(1, Math.max(0, fraction));
  var stage = o.stage || null;
  if (!stage) stage = (t && t.completed) ? 'done' : (fraction > 0 || (mins && mins.studiedMin > 0)) ? 'in_progress' : 'not_started';
  var v = (stage === 'done' || stage === 'waiting_result') ? { verdict: stage === 'done' ? 'done' : 'waiting' }
    : o.awaitingDate ? { verdict: 'no_date', readyFraction: null }
    : _pgVerdict(t, mins || { needMin: 0, doneMin: 0 }, o.ready, o.nowMs);
  /* what the same forecast becomes at the pace the student keeps (2026-10-01: "ready at this pace" meant All-in's 13 h a
     day; the student kept 9.5): only for a dated forecast, and only when it says something different */
  var pv = null;
  if (o.atPace && o.atPace.ready && (v.verdict === 'ready' || v.verdict === 'short' || v.verdict === 'on_the_way')) {
    var kv = _pgVerdict(t, mins || { needMin: 0, doneMin: 0 }, o.atPace.ready, o.nowMs);
    if (kv && (kv.verdict === 'ready' || kv.verdict === 'short' || kv.verdict === 'on_the_way') && (kv.verdict !== v.verdict || Math.abs((kv.readyFraction || 0) - (v.readyFraction || 0)) >= 0.02)) {
      pv = { verdict: kv.verdict, readyFraction: kv.readyFraction === undefined ? null : kv.readyFraction, readyOnMs: kv.readyOnMs || null, dailyMin: o.atPace.dailyMin, days: o.atPace.days };
    }
  }
  return {
    id: o.id, name: o.name, kind: o.kind || (t && (t.workKind || t.kind)) || 'work', required: o.required !== false,
    /* a later attempt with no date yet has NO date (Q17): not the one it was missed or failed on, which the task still holds */
    stage: stage, dueMs: o.awaitingDate ? null : (o.dueMs || (t && !t.dueAtAssumed ? t.dueAtMs : null) || null), dueAssumed: !!(t && t.dueAtAssumed && !o.dueMs),
    taskId: t ? t.id : null, nodeId: o.nodeId || null,
    progress: { fraction: Math.round(fraction * 100) / 100, doneMin: mins ? mins.doneMin : 0, needMin: mins ? mins.needMin : 0,
      studiedMin: mins ? mins.studiedMin : 0, parts: parts, units: units },
    verdict: v.verdict, readyFraction: v.readyFraction === undefined ? null : v.readyFraction, readyOnMs: v.readyOnMs || null,
    atPace: pv,
    plannedMin: v.plannedMin || 0, hp: o.hp || null,
    attempts: o.attempts || null, revise: o.revise || null, upcoming: o.upcoming || [],
    /* a re-exam / retake, said the same way on every screen (classifier.js isResitWork), or a later attempt */
    resit: ((typeof isResitWork === 'function') && isResitWork({ title: o.name, examRole: t && t.examRole })) || !!(o.attempts && ((o.attempts.list || o.attempts).length > 1)),
    // a missed date moved to its next chance: when it was missed (the work is still to do)
    missedMs: o.missedMs || null,
    // ...or skipped on purpose (the student sits another exam then), with why
    skipped: o.skipped === true, skipNote: o.skipNote || null,
    // what the student decided about this exam, in words ("You chose this over AI (same time)")
    examNote: (t && !t.completed && t.examNote) || null,
    // the requirement's identity (passport_model.js requirementIdentity): its label, the course's own name, its place
    label: o.label || null, detail: o.detail || null, order: typeof o.order === 'number' ? o.order : null,
    // Q113: how many of its required steps are done, and the next one (passport_model.js passStateOf)
    pass: o.pass ? { requiredDone: o.pass.requiredDone, requiredTotal: o.pass.requiredTotal, next: o.pass.next } : null
  };
}

/**
 * get_progress { days? (7-90, default 28) }.
 * @return {{status:string, nowMs:number, days:Array, courses:Array, estimates:Array, overruns:Array}}
 */
/* ONE READ OF THE STORE PER CALL (2026-10-01, the student: "why is loading Progress always ultra slow"). Measured on production:
   30-48 s of server time, where every other read takes 0.1 s. The reads below (passports, their course info, tasks, the
   study log, attempts) each fetched the whole script-property store again: 66 full reads of a ~450 KB store per call.
   Inside a read snapshot (assignment_state.js withReadSnapshot) the first one is kept and the rest are memory reads. */
function getProgress(params) {
  return (typeof withReadSnapshot === "function") ? withReadSnapshot(function () { return _getProgressUnscoped(params); }) : _getProgressUnscoped(params);
}

function _getProgressUnscoped(params) {
  params = params || {};
  var nowMs = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
  var nDays = Math.max(7, Math.min(90, parseInt(params.days, 10) || 28));
  var today0 = _pgStartOfDay(nowMs);
  var days = (typeof readStudyLog === 'function') ? readStudyLog(today0 - (nDays - 1) * PROGRESS_DAY_MS, nowMs) : [];
  var all = PropertiesService.getScriptProperties().getProperties();

  var ready = {};
  var atPace = null;   // the same projection at the pace the student keeps (scheduling_engine.js _forecastOutlook atPace)
  try { var tel = JSON.parse(all['LAST_DEFICIT_TELEMETRY'] || 'null'); if (tel && tel.outlook && tel.outlook.ready) ready = tel.outlook.ready; if (tel && tel.outlook && tel.outlook.atPace) atPace = tel.outlook.atPace; } catch (e) {}

  var tasks = (typeof listAllTaskRecords === 'function') ? listAllTaskRecords() : [];
  var taskById = {};
  tasks.forEach(function (t) { taskById[t.id] = t; });
  var courseOfTask = function (t) {
    var c = (typeof wgCourseOfTask === 'function') ? wgCourseOfTask(t) : String(t.course || '').toUpperCase();
    return c || 'GENERAL';
  };

  var byCourse = {};
  var courseEntry = function (cid) {
    if (!byCourse[cid]) {
      var info = (typeof _psCourseInfo === 'function') ? _psCourseInfo(all, cid) : { name: cid };
      byCourse[cid] = { id: cid, name: info.name || cid, hp: null, requirements: [], work: [], passport: false };
    }
    return byCourse[cid];
  };

  // 1. the passports: each course's requirements
  var linked = {};
  var PP = (typeof PASSPORT_PREFIX !== 'undefined') ? PASSPORT_PREFIX : 'PASSPORT:';
  Object.keys(all).filter(function (k) { return k.indexOf(PP) === 0; }).forEach(function (k) {
    var cid = k.substring(PP.length);
    var a = (typeof passportAssemble === 'function') ? passportAssemble(all, cid) : null;
    if (!a || !a.root) return;
    if (typeof _psWithEnrollment === 'function' && typeof _psCourseInfo === 'function') _psWithEnrollment(a.root, _psCourseInfo(all, cid));
    var view = (typeof deriveNode === 'function') ? deriveNode(a.root) : null;
    var ce = courseEntry(cid);
    ce.passport = true;
    ce.hp = a.root.hp || null;
    if (a.root.name && a.root.name !== cid) ce.name = a.root.name;
    var courseDl = (typeof ownDeadline === 'function') ? ownDeadline(a.root) : null;
    // Q113: every requirement's steps and where it stands, one rule for anything (passport_model.js passMap)
    var pmap = null;
    try { pmap = (typeof passMap === 'function') ? passMap(a.root, view) : null; } catch (ePm) { pmap = null; }
    (a.root.children || []).forEach(function (n, i) {
      var v = view && view.children ? view.children[i] : null;
      var dl = (typeof ownDeadline === 'function') ? ownDeadline(n) : null;
      var t = n.linkedTaskId ? taskById[n.linkedTaskId] : null;
      if (t) linked[t.id] = true;
      var missedAt = null, skippedBy = null;
      (n.attempts || []).forEach(function (x) { if (x && (x.state === 'missed' || x.state === 'deferred') && x.date) { missedAt = x.date; skippedBy = x.state === 'deferred' ? x : null; } });
      /* a chance the student chose to skip is not a miss: it says "Skipped", with why (the clash note on its exam task) */
      var skipNote = null;
      if (skippedBy && t && t.examRole === 'deferred' && t.examNote) skipNote = t.examNote;   // the exam's own task is the re-exam's work
      if (skippedBy && !skipNote) {
        tasks.forEach(function (x) {
          if (x && x.kind === 'exam' && x.completedReason === 'deferred' && x.examNote && Math.abs(Number(x.dueAtMs) - Number(skippedBy.date)) < 36e5 * 24
              && String(((typeof wgCourseOfTask === 'function') ? wgCourseOfTask(x) : x.course) || '').toUpperCase() === cid) skipNote = x.examNote;
        });
      }
      // the steps inside it planned on their own (Q97): counted with it, never listed as loose work
      var stepTasks = [];
      (function stepWalk(x) {
        (x.children || []).forEach(function (c) {
          var stT = c.linkedTaskId && c.linkedTaskId !== n.linkedTaskId ? taskById[c.linkedTaskId] : null;
          if (stT && !stT.mergedInto) { linked[stT.id] = true; stepTasks.push({ nodeId: c.id, name: c.name, task: stT }); }
          stepWalk(c);
        });
      })(n);
      ce.requirements.push(_pgWithSteps(_pgRow({ id: cid + ':' + n.id, nodeId: n.id, name: n.name, kind: n.kind, required: n.required !== false, missedMs: missedAt,
        label: v && v.label || null, detail: v && v.detail || null, order: v && typeof v.order === 'number' ? v.order : null,
        skipped: !!skippedBy, skipNote: skipNote,
        awaitingDate: !!(dl && dl.awaitingDate), attempts: _pgAttempts(n),
        upcoming: _pgUpcoming(cid, n, tasks, nowMs, n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1].date : null), revise: (function () { var r = _pgRevise(n); return r.length ? { count: r.length, parts: r.slice(0, 40) } : null; })(),
        task: t, view: v, stage: (pmap && pmap.requirements[i]) ? pmap.requirements[i].pass.stage : _pgStage(n, v), pass: pmap && pmap.requirements[i] ? pmap.requirements[i].pass : null, dueMs: (dl && dl.at) || (t && !t.dueAtAssumed ? t.dueAtMs : null) || (courseDl && courseDl.at) || null,
        ready: ready, atPace: atPace, nowMs: nowMs, hp: n.hp || null }), stepTasks, { task: t, ready: ready, nowMs: nowMs }));
    });
  });

  // 2. the rest of each course's open work (and work in a course that has no passport)
  /* Closed without being DONE (2026-10-01, the student: "ai still has 3 exams ... not labelled well"): an exam they sit
     another exam instead of, one that is not theirs or not an exam, or a duplicate. Progress listed each as finished work
     beside the passport's exam. The passport exam carries that story (its skipped attempt, its re-exam); these are not work. */
  var NOT_DONE = { deferred: 1, not_mine: 1, not_an_exam: 1, merged: 1, not_needed: 1, removed_from_passport: 1 };
  tasks.forEach(function (t) {
    if (linked[t.id] || t.mergedInto) return;
    if (t.completed && NOT_DONE[t.completedReason]) return;
    if (t.completed && !(t.completedAt && new Date(t.completedAt).getTime() > nowMs - 14 * PROGRESS_DAY_MS)) return;
    if (/^catchup:/.test(String(t.id))) return;
    var ce = courseEntry(courseOfTask(t));
    ce.work.push(_pgRow({ id: 'task:' + t.id, name: t.title, task: t, ready: ready, atPace: atPace, nowMs: nowMs }));
  });

  /* 3. minutes per course from the log. A name in the log that is not one of the student's courses is folded onto the
     course it stands for (2026-09-28: the app once logged study time under an id it made up from the code in a work's
     title, "c-5dv086", and the Progress tab showed it as a seventh course). Read-time only: the log is not rewritten. */
  var foldCourse = function (c) {
    var cid = String(c).toUpperCase();
    if (cid === 'GENERAL' || byCourse[cid]) return cid;
    var linkedC = (typeof courseForLinkedCode === 'function') ? courseForLinkedCode(cid) : null;
    if (linkedC) return String(linkedC).toUpperCase();
    var code = cid.replace(/^C-/, '').replace(/[^A-Z0-9]/g, '');
    if (byCourse[code]) return code;
    var hit = code.length >= 4 ? tasks.filter(function (t) {
      return String(t.title || '').toUpperCase().split(/[^A-Z0-9]+/).indexOf(code) !== -1;
    })[0] : null;
    return hit ? courseOfTask(hit) : cid;
  };
  var weekFrom = today0 - 6 * PROGRESS_DAY_MS;
  days.forEach(function (d) {
    var folded = {};
    Object.keys(d.byCourse).forEach(function (c) {
      var cid = foldCourse(c);
      folded[cid] = (folded[cid] || 0) + d.byCourse[c];
      var ce = courseEntry(cid);
      ce.minutes28 = (ce.minutes28 || 0) + d.byCourse[c];
      if (d.dayMs >= weekFrom) ce.minutes7 = (ce.minutes7 || 0) + d.byCourse[c];
    });
    d.byCourse = folded;
  });

  /* A course is shown when it has a passport, work still open, or study time. Work closed in the last fortnight is listed
     under a course that has one of those, but does not make a card of its own: a task the student closed for a course
     they never set up (a calendar scan's "Skrivuppgift" for 5DV227) was a card that said "Nothing open". */
  var courses = Object.keys(byCourse).map(function (k) { return byCourse[k]; }).filter(function (c) {
    return c.requirements.length || c.work.some(function (r) { return r.stage !== 'done'; }) || (c.minutes28 || 0) > 0;
  });
  courses.forEach(function (c) {
    c.minutes7 = Math.round(c.minutes7 || 0);
    c.minutes28 = Math.round(c.minutes28 || 0);
    var req = c.requirements.filter(function (r) { return r.required; });
    c.passedAll = req.length > 0 && req.every(function (r) { return r.stage === 'done'; });
    var sortKey = function (r) { return r.stage === 'done' ? 9e15 : (r.dueMs && r.dueMs >= nowMs - PROGRESS_DAY_MS ? r.dueMs : (r.dueMs ? 8e15 : 8.5e15)); };
    // a course's requirements in THE order (exams, hand-ins, labs, seminars; by number), the same on every screen
    c.requirements.sort(function (a, b) { return ((a.order == null ? 9e15 : a.order) - (b.order == null ? 9e15 : b.order)) || (sortKey(a) - sortKey(b)); });
    c.work.sort(function (a, b) { return sortKey(a) - sortKey(b); });
    var exam = c.requirements.filter(function (r) { return r.kind === 'exam' && r.stage !== 'done' && r.dueMs && r.dueMs >= nowMs; })[0] || null;
    c.nextExam = exam ? { id: exam.id, name: exam.name, dueMs: exam.dueMs, readyFraction: exam.readyFraction, verdict: exam.verdict, fraction: exam.progress.fraction, atPace: exam.atPace || null } : null;
    var open = c.requirements.concat(c.work).filter(function (r) { return r.stage !== 'done' && r.stage !== 'waiting_result' && r.dueMs; });
    c.nextDueMs = open.length ? Math.min.apply(null, open.map(function (r) { return r.dueMs; })) : null;
  });
  /* S05: what the study app last sent for a course (HXMETRIC:<COURSE>, harness_sync), for the screens to put in words. A read. */
  courses.forEach(function (c) {
    var raw = null;
    try { raw = PropertiesService.getScriptProperties().getProperty('HXMETRIC:' + String(c.id).toUpperCase()); } catch (e) { raw = null; }
    var rec = null;
    try { rec = raw ? JSON.parse(raw) : null; } catch (e2) { rec = null; }
    if (rec && rec.metrics && Object.keys(rec.metrics).length) c.hx = { metrics: rec.metrics, updatedAt: rec.updatedAt || null };
  });
  courses.sort(function (a, b) {
    if (a.id === 'GENERAL' || b.id === 'GENERAL') return a.id === 'GENERAL' ? 1 : -1;
    return (a.nextDueMs || 9e15) - (b.nextDueMs || 9e15) || a.id.localeCompare(b.id);
  });

  // 4. estimates the student's own pace disagrees with, and work that has used its time
  var estimates = [], overruns = [];
  var pace = studyPace(tasks);
  tasks.forEach(function (t) {
    if (t.completed || t.mergedInto) return;
    var mins = _pgTaskMinutes(t);
    var studied = Number(t.studiedMin) || 0;
    /* the student's measured pace (Q34): an estimate it says is off by an hour or more, as a total to plan. Relative to
       the pace the student already took for this task, so the same pace is offered once; a number the student set
       themselves is theirs until they take a pace. Never applied here: the student taps it (update_task). */
    var est = Number(t.estHours) || 0;
    var leftMin = Math.max(0, mins.needMin - mins.doneMin);
    var acceptedF = t.pace && Number(t.pace.acceptedF) > 0 ? Number(t.pace.acceptedF) : null;
    var byStudent = !!(t.passport && t.passport.hoursByStudent === true);
    if (pace.factor !== null && est > 0 && leftMin > 0 && (!byStudent || acceptedF)) {
      var f = _pgTaskPace(t, pace.factor);
      var rel = f / (acceptedF || 1);
      var suggested = Math.max(0.5, Math.round(est * rel * 2) / 2);
      if (Math.abs(rel - 1) >= 0.1 && Math.abs(suggested - est) >= 1) {
        var own = t.pace && Number(t.pace.est) > 0 ? { estMin: Math.round(t.pace.est), actMin: Math.round(t.pace.act || 0), parts: t.pace.n || 0 } : null;
        estimates.push({ taskId: t.id, title: t.title, label: (t.passport && t.passport.label) || null, course: courseOfTask(t), estHours: est,
          suggestedHours: suggested, paceF: f, leftMin: Math.round(leftMin * rel), planLeftMin: Math.round(leftMin),
          basis: { kind: 'ticked', estMin: (own || pace).estMin, actMin: (own || pace).actMin, parts: (own || pace).parts, own: !!own } });
      }
    }
    /* "planned time used, not done" is a question about TIME, so it asks the time studied (or the ticked blocks, when
       they say more): minutes no longer move the work done (Q4), so work done alone would never ask it */
    if (mins.needMin > 0 && Math.max(studied, mins.doneMin) >= mins.needMin) {
      overruns.push({ taskId: t.id, title: t.title, course: courseOfTask(t), estHours: t.estHours, studiedMin: Math.round(Math.max(studied, mins.doneMin)) });
    }
  });

  return { status: 'success', action: 'get_progress', nowMs: nowMs, days: days, courses: courses, estimates: estimates, overruns: overruns, pace: pace };
}
