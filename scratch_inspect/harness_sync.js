/* HARNESS SYNC (S04): the study app (learnharness) tells StudyFlow how far the student really got.
   harness_sync { course, syncId, apply?, items?: [{ ref | nodeId | taskId, state?, fraction?, hours?, hoursWhy? }] }
   - A dry run by default: the answer is the changes in words and nothing is written. apply: true writes.
   - One passport History entry and one Undo for the whole call (_psMutate).
   - A repeated syncId is a no-op (the last HXSYNC_KEEP ids are kept per course, HXSYNC:<COURSE>).
   - Hours move at most +-50% a week per item, from the hours the item had when the week's first change came.
   - Items are found by ref, then node id, then the id of the task the node is linked to. */

var HXSYNC_PREFIX = 'HXSYNC:';
var HXSYNC_KEEP = 50;
var HXSYNC_STATES = ['not_started', 'in_progress', 'done'];

function _hxCourse(p) { return String((p && (p.course || p.courseId)) || '').trim().toUpperCase(); }
function _hxApply(p) { return !!p && (p.apply === true || p.apply === 'true'); }
function _hxWeekKey(ms) { return String(Math.floor((ms - 4 * 86400000) / (7 * 86400000))); } // weeks start Monday (epoch day 0 is a Thursday)
function _hxLoad(cid) {
  var rec = _psParse(_psProps().getProperty(HXSYNC_PREFIX + cid)) || {};
  if (!Array.isArray(rec.ids)) rec.ids = [];
  if (!rec.base || typeof rec.base !== 'object') rec.base = {};
  return rec;
}
function _hxSaveRec(cid, rec) { _psProps().setProperty(HXSYNC_PREFIX + cid, JSON.stringify(rec)); }
function _hxPct(f) { return Math.round(Number(f) * 100) + '%'; }

function _hxFind(root, it) {
  var hit = null;
  if (it.ref) _psEachNode(root, function (n) { if (!hit && n.ref === it.ref) hit = n; });
  if (!hit && (it.nodeId || it.id)) hit = _psFindNode(root, it.nodeId || it.id);
  if (!hit && it.taskId) _psEachNode(root, function (n) { if (!hit && n.linkedTaskId === it.taskId) hit = n; });
  return hit;
}

/* The items part, on a cloned tree. Fills the changes in words and the hour baselines to keep. */
function _hxApplyItems(root, items, nowMs, rec, changes, newBase) {
  var wk = _hxWeekKey(nowMs);
  items.forEach(function (it, i) {
    var label = it.ref || it.nodeId || it.id || it.taskId || ('item ' + (i + 1));
    var n = _hxFind(root, it);
    if (!n) { changes.push('"' + label + '": not found, nothing changed'); return; }
    var nm = '"' + n.name + '"';
    var isLeaf = !(n.children && n.children.length);
    if (it.state !== undefined) {
      if (HXSYNC_STATES.indexOf(it.state) < 0) changes.push(nm + ': state "' + it.state + '" is not one of ' + HXSYNC_STATES.join(', '));
      else if (!isLeaf || (n.attempts && n.attempts.length)) changes.push(nm + ': state left alone (it has parts or attempts; their results are the student\'s)');
      else if (n.state !== it.state) { changes.push(nm + ': ' + (n.state || 'not_started') + ' -> ' + it.state); n.state = it.state; }
    }
    var fr = it.fraction;
    if (fr === undefined && it.state === 'done') fr = 1;
    if (fr !== undefined) {
      fr = Number(fr);
      if (!isFinite(fr) || fr < 0 || fr > 1) changes.push(nm + ': fraction must be 0 to 1');
      else if (n.fraction !== fr) { changes.push(nm + ': progress ' + _hxPct(n.fraction || 0) + ' -> ' + _hxPct(fr)); n.fraction = fr; }
    }
    if (it.hours !== undefined) {
      var want = Number(it.hours);
      var cur = n.estimate && Number(n.estimate.hours);
      if (!isFinite(want) || want < 0) changes.push(nm + ': hours must be a number of 0 or more');
      else {
        var b = rec.base[n.id];
        var base = (b && b.wk === wk) ? b.hours : cur;
        if (base > 0) {
          var hi = base * 1.5, lo = base * 0.5;
          if (want > hi) { changes.push(nm + ': hours capped at +50% this week (asked ' + want + ', base ' + base + ', set ' + hi + ')'); want = hi; }
          else if (want < lo) { changes.push(nm + ': hours capped at -50% this week (asked ' + want + ', base ' + base + ', set ' + lo + ')'); want = lo; }
        }
        if (want !== cur) {
          changes.push(nm + ': hours ' + (cur == null ? 'none' : cur) + ' -> ' + want + (it.hoursWhy ? ' (' + it.hoursWhy + ')' : ''));
          n.estimate = { hours: want, source: 'harness', confidence: 'stated' };
          if (typeof it.hoursWhy === 'string' && it.hoursWhy.trim()) n.estimate.why = it.hoursWhy.trim().slice(0, 200);
          if (base != null && isFinite(base)) newBase[n.id] = { wk: wk, hours: base };
        }
      }
    }
  });
}

/* minutes: [{ ref | taskId, course?, minutes, atMs? }]. Credited through creditStudy: the study log and the task's
   studiedMin. A harness-managed item's progress comes from its fraction, never from these minutes. */
function _hxMinutes(cid, list, apply, changes) {
  var root = null;
  list.forEach(function (m, i) {
    var mins = Math.round(Number(m && m.minutes) || 0);
    if (!(mins > 0)) { changes.push('minutes entry ' + (i + 1) + ': minutes must be above 0'); return; }
    var taskId = m.taskId || null;
    if (!taskId && m.ref) {
      if (!root) root = (loadPassport(cid) || {}).root;
      var n = root ? _hxFind(root, { ref: m.ref }) : null;
      if (!n) { changes.push('"' + m.ref + '": not found, ' + mins + ' min not credited'); return; }
      taskId = n.linkedTaskId || null;
    }
    /* ONE LEDGER, MINUTES ONCE: a Focus session that opened the study app already logged its minutes on the block
       (log_focus_session, blockId). The study app naming that block credits only what goes beyond them. */
    if (m.blockId && typeof getSessionRecord === 'function') {
      var srec = getSessionRecord(String(m.blockId));
      var fmin = srec ? Number(srec.focusMin) || 0 : 0, hmin = srec ? Number(srec.harnessMin) || 0 : 0;
      var counted = Math.max(fmin, hmin);
      var extra = Math.max(0, mins - counted);
      if (counted > 0) changes.push(mins + ' min reported for block ' + m.blockId + ', ' + counted + ' already logged: ' + (extra ? extra + ' min added' : 'nothing added'));
      else changes.push(mins + ' min studied on block ' + m.blockId + ' (' + (m.course || cid) + ')');
      if (apply) {
        if (extra > 0) creditStudy({ taskId: taskId, course: m.course || cid, minutes: extra, source: 'harness', atMs: m.atMs });
        upsertSessionRecord(srec && srec.id ? srec.id : String(m.blockId), { harnessMin: Math.max(hmin, mins) });
      }
      return;
    }
    changes.push(mins + ' min studied' + (m.ref ? ' on "' + m.ref + '"' : '') + ' (' + (m.course || cid) + ')');
    if (apply) creditStudy({ taskId: taskId, course: m.course || cid, minutes: mins, source: 'harness', atMs: m.atMs });
  });
}

/* lectures: [{ eventId, status?: 'learned', preread?: true, review?: true }]. A pre-read or review marked done is not
   planned again (the lecture's own skip knobs); a learned lecture's catch-up debt is repaid. */
function _hxLectures(list, apply, changes) {
  list.forEach(function (l) {
    var id = String((l && l.eventId) || '').trim();
    if (!id) { changes.push('lecture entry without an eventId, skipped'); return; }
    var patch = {};
    if (l.preread === true) patch.skipPreread = true;
    if (l.review === true) patch.skipReview = true;
    if (Object.keys(patch).length) {
      changes.push('lecture ' + id + ': ' + [patch.skipPreread ? 'pre-read' : null, patch.skipReview ? 'review' : null].filter(Boolean).join(' and ') + ' done, not planned again');
      if (apply) applyInstancePolicyPatch(id, patch);
    }
    if (l.status === 'learned') {
      /* learned is not missed: off the Focus list of missed lectures (missedLecturesGet) */
      if (apply) PropertiesService.getScriptProperties().setProperty('LECATT:' + id, JSON.stringify({ course: '', at: Clock.now().toISOString(), learned: true }));
      var key = 'LECTURE_DEBT:' + id;
      var rec = getSessionRecord(key);
      if (!rec) { changes.push('lecture ' + id + ': learned, nothing was owed'); return; }
      changes.push('lecture ' + id + ': learned, ' + (rec.debtMinutes || 0) + ' min of catch-up repaid');
      if (apply) {
        /* A lecture chosen to skip stays skipped (no pre-read or review); only what it owed goes. */
        if (rec.skipped) upsertSessionRecord(key, { debtMinutes: 0, repaid: true });
        else removeSessionRecord(key);
      }
    }
  });
}

/* metrics: { name: number, ... } kept per course (HXMETRIC:<COURSE>), the last values the study app sent. */
function _hxMetricPairs(m) {
  var out = {};
  var keep = function (k, v) {
    if (typeof v === 'number' && isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && v.trim() && v.length <= 240) out[k] = v.trim();
  };
  Object.keys(m || {}).forEach(function (k) {
    var v = m[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      // { readiness: { now, atExam, grade } } is kept as readinessNow, readinessAtExam, readinessGrade
      Object.keys(v).forEach(function (c) { keep(k + c.charAt(0).toUpperCase() + c.slice(1), v[c]); });
    } else keep(k, v);
  });
  return out;
}

function _hxMetrics(cid, m, apply, changes) {
  var pairs = _hxMetricPairs(m);
  var keys = Object.keys(pairs);
  if (!keys.length) { changes.push('metrics: no numbers to keep'); return; }
  changes.push('metrics kept for ' + cid + ': ' + keys.map(function (k) { return k + ' ' + pairs[k]; }).join(', '));
  if (!apply) return;
  var rec = _psParse(_psProps().getProperty('HXMETRIC:' + cid)) || { metrics: {} };
  keys.forEach(function (k) { rec.metrics[k] = pairs[k]; });
  rec.updatedAt = _psNowMs();
  _psProps().setProperty('HXMETRIC:' + cid, JSON.stringify(rec));
}

/* harness_metrics { course }: what the study app last sent for a course. A pure read. */
function harnessMetrics(params) {
  var cid = _hxCourse(params);
  if (!cid) return { status: 'error', message: 'course is required' };
  var rec = _psParse(_psProps().getProperty('HXMETRIC:' + cid));
  return { status: 'success', course: cid, metrics: rec ? rec.metrics : {}, updatedAt: rec ? rec.updatedAt : null };
}

/* create: [{ ref, name, kind?, hours?, notBefore?, due?, after?: [refs], priority?, parentRef?, taskOnly? }].
   In a course with a passport it makes a passport item (which gets its task in the same write: one History entry, one
   Undo); with none (or taskOnly) a plain task. Idempotent by ref: a ref that exists is left alone and said. */
var HXCREATE_PRIORITIES = { low: 1, medium: 1, high: 1, urgent: 1 };

function _hxDateMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) && v > 0 ? v : null;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v).trim());
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  var ms = new Date(String(v).replace(' ', 'T')).getTime();
  return isFinite(ms) ? ms : null;
}

function _hxTaskByRef(ref) {
  var all = _psProps().getProperties(), pre = (typeof _getTaskPrefix === 'function') ? _getTaskPrefix() : 'TASK:';
  var keys = Object.keys(all);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf(pre) !== 0) continue;
    var r = _psParse(all[keys[i]]);
    if (r && r.harnessRef === ref) return r;
  }
  return null;
}

/* The passport part: runs on the cloned tree inside _psMutate. Fills `made` with what it created. */
function _hxCreateInTree(root, list, nowMs, changes, made) {
  var tree = root;
  list.forEach(function (c, i) {
    var label = (c && (c.ref || c.name)) || ('create ' + (i + 1));
    if (!c || !c.ref || !c.name) { changes.push('"' + label + '": ref and name are required, nothing created'); return; }
    if (_hxFind(tree, { ref: c.ref })) { changes.push('"' + c.ref + '": already exists, nothing created'); return; }
    var parent = c.parentRef ? _hxFind(tree, { ref: c.parentRef }) : null;
    var hours = c.hours === undefined ? undefined : Number(c.hours);
    var r = _psM('passportAddNode')(tree, parent ? parent.id : tree.id,
      { name: c.name, kind: c.kind || 'assignment', estimateHours: hours > 0 ? hours : undefined, dueBy: c.due != null ? _hxDateMs(c.due) : undefined }, nowMs);
    if (!r.ok) { changes.push('"' + c.name + '": not created (' + r.errors.join('; ') + ')'); return; }
    tree = r.root;
    var n = _psFindNode(tree, r.id);
    n.ref = String(c.ref).slice(0, 64);
    n.progressBy = 'harness';
    if (hours > 0) n.estimate = { hours: hours, source: 'harness', confidence: 'stated' };
    var nb = _hxDateMs(c.notBefore);
    if (nb) { n.opensAt = nb; n.opensFrom = 'user'; }
    var afterIds = [], unknown = [];
    (Array.isArray(c.after) ? c.after : []).forEach(function (ar) {
      var a = _hxFind(tree, { ref: ar });
      if (a) afterIds.push(a.id); else unknown.push(ar);
    });
    if (afterIds.length) n.afterIds = afterIds;
    var words = [];
    if (hours > 0) words.push(hours + ' h');
    if (nb) words.push('not before ' + new Date(nb).toDateString());
    if (afterIds.length) words.push('after ' + (c.after || []).filter(function (x) { return unknown.indexOf(x) < 0; }).join(', '));
    changes.push('create "' + c.name + '" (' + c.ref + (words.length ? '; ' + words.join('; ') : '') + ')');
    if (unknown.length) changes.push('"' + c.ref + '": after ' + unknown.join(', ') + ' not found, left out');
    made.push({ ref: c.ref, id: r.id, priority: c.priority });
  });
  return tree;
}

/* The plain-task part, for a course with no passport. */
function _hxCreateTasks(cid, list, apply, changes) {
  list.forEach(function (c, i) {
    var label = (c && (c.ref || c.name)) || ('create ' + (i + 1));
    if (!c || !c.ref || !c.name) { changes.push('"' + label + '": ref and name are required, nothing created'); return; }
    if (_hxTaskByRef(c.ref)) { changes.push('"' + c.ref + '": already exists, nothing created'); return; }
    var nb = _hxDateMs(c.notBefore), due = _hxDateMs(c.due), hours = Number(c.hours) > 0 ? Number(c.hours) : 2;
    changes.push('create task "' + c.name + '" (' + c.ref + '; ' + hours + ' h' + (nb ? '; not before ' + new Date(nb).toDateString() : '') + ')');
    if (Array.isArray(c.after) && c.after.length) changes.push('"' + c.ref + '": after is only kept for items in a passport, left out');
    if (!apply) return;
    var args = { course: cid, title: c.name, hours: String(hours), kind: 'assignment', skipAutoLink: true, skipEngine: true };
    if (due && due > _psNowMs()) args.dueTime = new Date(due).toISOString();
    var made = apiCall('add_task', args);
    if (!made || made.status !== 'success' || !made.taskId) { changes.push('"' + c.ref + '": the task could not be added'); return; }
    var patch = { harnessRef: c.ref };
    if (nb) patch.notBeforeMs = nb;
    if (HXCREATE_PRIORITIES[String(c.priority || '').toLowerCase()]) patch.priority = String(c.priority).toLowerCase();
    upsertTaskRecord(made.taskId, patch);
  });
}

/* After the write: every created item has its task (planned now if the write did not), tagged with its ref and priority. */
function _hxFinishCreated(cid, made) {
  made.forEach(function (m) {
    var node = _hxFind((loadPassport(cid) || {}).root, { ref: m.ref });
    if (!node) return;
    if (!node.linkedTaskId && typeof handlePassportPlanNode === 'function') {
      handlePassportPlanNode({ courseId: cid, nodeId: node.id, skipEngine: true });
      node = _hxFind((loadPassport(cid) || {}).root, { ref: m.ref });
    }
    if (!node || !node.linkedTaskId) return;
    var patch = { harnessRef: m.ref };
    if (HXCREATE_PRIORITIES[String(m.priority || '').toLowerCase()]) patch.priority = String(m.priority).toLowerCase();
    upsertTaskRecord(node.linkedTaskId, patch);
  });
}

function harnessSync(params) {
  var p = params || {};
  var cid = _hxCourse(p);
  if (!cid) return { status: 'error', message: 'course is required' };
  var syncId = p.syncId == null ? '' : String(p.syncId).slice(0, 80);
  var apply = _hxApply(p);
  var rec = _hxLoad(cid);
  if (syncId && rec.ids.indexOf(syncId) >= 0) {
    return { status: 'success', changed: false, changes: [], message: 'Sync "' + syncId + '" was already applied; nothing changed.' };
  }
  var changes = [], newBase = {};
  var items = Array.isArray(p.items) ? p.items : [];
  var creates = Array.isArray(p.create) ? p.create : [];
  var hasPass = !!(loadPassport(cid) || {}).root;
  var passCreates = hasPass ? creates.filter(function (c) { return !(c && c.taskOnly); }) : [];
  var taskCreates = creates.filter(function (c) { return passCreates.indexOf(c) < 0; });
  var made = [];
  var out = { status: apply ? 'success' : 'preview', changes: changes, message: apply ? 'Applied.' : 'PREVIEW, nothing was saved.' };
  if (items.length || passCreates.length) {
    var res = _psMutate('harness_sync', { courseId: cid, dryRun: !apply }, function (root, nowMs) {
      var tree = JSON.parse(JSON.stringify(root));
      tree = _hxCreateInTree(tree, passCreates, nowMs, changes, made);
      _hxApplyItems(tree, items, nowMs, rec, changes, newBase);
      return { ok: true, root: tree, changed: changes.some(function (c) { return /^create |->|capped/.test(c); }) };
    }, function () { return 'Study app sync' + (syncId ? ' ' + syncId : ''); });
    if (res.status === 'error') return res;
    out.status = res.status; out.message = res.message;
    out.changed = res.status === 'success' ? res.changed !== false : undefined;
    if (res.status === 'success' && res.undo) { out.undo = res.undo; out.undoId = res.undo.params.courseId + ':' + res.undo.params.expectRev; }
  }
  if (apply && made.length) _hxFinishCreated(cid, made);
  if (taskCreates.length) _hxCreateTasks(cid, taskCreates, apply, changes);
  if (Array.isArray(p.minutes)) _hxMinutes(cid, p.minutes, apply, changes);
  if (Array.isArray(p.lectures)) _hxLectures(p.lectures, apply, changes);
  if (p.metrics && typeof p.metrics === 'object') _hxMetrics(cid, p.metrics, apply, changes);
  if (Array.isArray(p.routines) && typeof routinesFromSync === 'function') routinesFromSync(p.routines, apply, changes);
  if (apply) {
    if (out.changed === undefined) out.changed = changes.length > 0;
    Object.keys(newBase).forEach(function (k) { rec.base[k] = newBase[k]; });
    if (syncId) { rec.ids.push(syncId); if (rec.ids.length > HXSYNC_KEEP) rec.ids = rec.ids.slice(-HXSYNC_KEEP); }
    _hxSaveRec(cid, rec);
  }
  return out;
}

/* ── CATCH UP (Focus, 2026-11-05; rule 31: nothing is named as if one case were the whole class) ─────────────────────
   Everything scheduled for learning that was missed or skipped, in every course, on a day with no blocks too:
     lecture / seminar / lab / exercise  a session of the last 21 days: a lecture not marked attended (LECATT:, "I was there")
                                         or learned; any other session only when the student said they skipped it (its
                                         LECTURE_DEBT: record), so a session nobody marked is not assumed missed
     block                               the student's own study block that was skipped or missed (debt, minutes owed)
     reading / work                      a task whose date has passed and is not done
   Each row: kind, course, title, date, what it is needed before (the course's next session of that kind, else its next
   lecture) as words, minutes owed where known. A compulsory session cannot be caught up by studying: it says the real
   next step (book a resit). catch_up_list is a pure read; missed_lectures_get is kept as its lectures-only alias. */
var MISSED_LECTURE_DAYS = 21;
var MISSED_LECTURE_SOON_DAYS = 3;
var MISSED_LECTURE_MAX = 60;
var CATCH_UP_KINDS = { lecture: 1, seminar: 1, lab: 1, exercise: 1, block: 1, reading: 1, work: 1, other: 1 };
var _CU_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var _CU_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function _cuDay(ms) { var d = new Date(ms); return _CU_DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + _CU_MONTHS[d.getMonth()]; }

/* which kind of session an academic calendar item is, or null when it is not one */
function _cuKindOfEvent(ev) {
  var t = (ev.getTitle && ev.getTitle()) || '';
  if (!t || ev.isAllDayEvent()) return null;
  if (/^(?:📖|🔁|🎯|🫐|🟢|🚨|🍌|📋|🔋)/.test(t) || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(t))) return null;
  var id = null;
  try { id = classifyAcademicEvent(t).id; } catch (e) { return null; }
  if (id === 'lecture') return 'lecture';
  if (id === 'lab') return 'lab';
  if (id === 'exercise') return /semin/i.test(t) ? 'seminar' : 'exercise';
  return null;
}

function _cuCleanTitle(t) { return String(t).replace(/^\[SIM\]\s*/i, '').replace(/^\[TEST-[^\]]+\]\s*/i, ''); }

function _cuNextStep(kind, mandatory) {
  if (!mandatory) return null;
  return kind === 'lab'
    ? 'This lab is compulsory, so studying does not replace it. Book a resit lab (ask the course for the next slot).'
    : 'This session is compulsory, so studying does not replace it. Ask the course for a make-up session.';
}

function catchUpList() {
  var now = Clock.now().getTime();
  var cal = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var horizon = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('PLANNING_HORIZON_DAYS', 35) : 35;
  var props = PropertiesService.getScriptProperties();
  var past = [], nextOf = {};   // nextOf[course][kind] = { id, title, ms }
  (cal.getEvents(new Date(now - MISSED_LECTURE_DAYS * 86400000), new Date(now + horizon * 86400000)) || []).forEach(function (ev) {
    var kind = _cuKindOfEvent(ev);
    if (!kind) return;
    var s = ev.getStartTime().getTime(), e = ev.getEndTime().getTime();
    var course = (typeof extractCourseTag === 'function' ? extractCourseTag(ev.getTitle()) : null) || 'General';
    if (e <= now) { past.push({ ev: ev, kind: kind, course: course, s: s, e: e }); return; }
    if (s > now) {
      nextOf[course] = nextOf[course] || {};
      if (!nextOf[course][kind] || s < nextOf[course][kind].ms) nextOf[course][kind] = { id: ev.getId(), title: _cuCleanTitle(ev.getTitle()), ms: s };
    }
  });
  var nextFor = function (course, kind) {
    var c = nextOf[course] || {};
    return c[kind] || c.lecture || null;
  };
  var rows = [];
  var push = function (r) {
    var nx = r.next || null;
    r.neededByMs = nx ? nx.ms : (r.overdue ? r.startMs : null);
    r.neededBy = nx ? 'needed before ' + nx.title + ' on ' + _cuDay(nx.ms) : (r.overdue ? 'overdue since ' + _cuDay(r.startMs) : '');
    r.beforeNext = r.overdue === true || (nx !== null && nx.ms - now <= MISSED_LECTURE_SOON_DAYS * 86400000);
    r.eventId = r.id; r.nextLectureMs = nx ? nx.ms : null; r.nextLectureTitle = nx ? nx.title : null;
    rows.push(r);
  };
  past.forEach(function (p) {
    var id = p.ev.getId();
    if (props.getProperty('LECATT:' + id)) return;
    var rec = (typeof getSessionRecord === 'function') ? getSessionRecord('LECTURE_DEBT:' + id) : null;
    if (rec && rec.repaid) return;
    if (p.kind !== 'lecture' && !rec) return;
    var text = String(p.ev.getTitle() || '') + ' ' + String((p.ev.getDescription && p.ev.getDescription()) || '');
    var mandatory = /obligator|mandatory|compulsory/i.test(text);
    push({ id: id, kind: p.kind, course: p.course, title: _cuCleanTitle(p.ev.getTitle()), startMs: p.s, endMs: p.e, next: nextFor(p.course, p.kind),
      debtKey: rec ? 'LECTURE_DEBT:' + id : null, booked: !!(rec && rec.booked === true),
      owedMin: rec && rec.debtMinutes ? rec.debtMinutes : null, mandatory: mandatory, studyable: !mandatory, nextStep: _cuNextStep(p.kind, mandatory) });
  });
  /* the student's own blocks that were skipped or missed (debt records; a lecture's own record is its row above) */
  try {
    var scan = (typeof _debtScan === 'function') ? _debtScan({}) : {};
    Object.keys(scan).forEach(function (course) {
      (scan[course].items || []).forEach(function (it) {
        if (/^(?:LECTURE_DEBT|REVIEW_DEBT|REVIEW):/.test(it.key)) return;
        var at = it.at ? new Date(it.at).getTime() : now;
        push({ id: it.key, kind: 'block', course: course, title: it.reason || 'Skipped study block', startMs: isFinite(at) ? at : now, endMs: isFinite(at) ? at : now,
          next: nextFor(course, 'lecture'), debtKey: it.key, booked: !it.quiet, owedMin: it.minutes || null, mandatory: false, studyable: true, nextStep: null });
      });
    });
  } catch (eB) { /* the other rows still stand */ }
  /* readings and work whose date has passed */
  try {
    var tasks = (typeof listOpenTaskRecords === 'function') ? listOpenTaskRecords() : [];
    tasks.forEach(function (tk) {
      var due = Number(tk.dueAtMs || tk.dueMs);
      if (!(due > 0) || due >= now || tk.kind === 'exam' || now - due > 60 * 86400000) return;
      var left = tk.estHours ? Math.max(0, Math.round(tk.estHours * 60 - (Number(tk.studiedMin) || 0))) : null;
      push({ id: tk.id, kind: (tk.kind === 'reading' || tk.workKind === 'reading') ? 'reading' : 'work', course: tk.course || 'General', title: tk.title || 'Work',
        startMs: due, endMs: due, next: null, overdue: true, owedMin: left || null, mandatory: false, studyable: true, nextStep: null });
    });
  } catch (eT) { /* the other rows still stand */ }
  /* what is needed soonest first; inside a course the oldest first, since each builds on the one before */
  rows.sort(function (a, b) {
    var an = a.neededByMs === null ? Infinity : a.neededByMs, bn = b.neededByMs === null ? Infinity : b.neededByMs;
    if (an !== bn) return an - bn;
    if (a.course !== b.course) return a.course < b.course ? -1 : 1;
    return a.startMs - b.startMs;
  });
  return { status: 'success', items: rows.slice(0, MISSED_LECTURE_MAX), total: rows.length };
}

/* the old name, kept so nothing breaks: the lecture rows of catch_up_list, in their old shape */
function missedLecturesGet() {
  var r = catchUpList();
  var lec = (r.items || []).filter(function (x) { return x.kind === 'lecture'; });
  return { status: 'success', lectures: lec, total: lec.length };
}

/* catch_up_seen { id | eventId, kind?, course? }: "I was there" or "not needed". A calendar item gets LECATT: (the one store
   for it, the same record the "I'm going" tap writes); a skipped block's debt record is removed. Work and reading are
   finished or deleted in Work, not here. */
function catchUpSeen(p) {
  var id = String((p && (p.id || p.eventId)) || '').trim();
  var kind = String((p && p.kind) || '').trim();
  if (!id) return { status: 'error', message: 'Which item? id is required.' };
  if (kind === 'work' || kind === 'reading') return { status: 'error', message: 'Finish it or remove it in Work: it is not marked from here.' };
  if (kind === 'block') {
    if (typeof removeSessionRecord === 'function') removeSessionRecord(id);
    return { status: 'success', changed: true, message: 'Taken off the list.' };
  }
  PropertiesService.getScriptProperties().setProperty('LECATT:' + id, JSON.stringify({ course: String((p && p.course) || ''), at: Clock.now().toISOString(), seen: true }));
  return { status: 'success', changed: true, message: 'Taken off the list.' };
}
function missedLectureSeen(p) { return catchUpSeen(p); }

/* "needed before <the course's next lecture> on <date>" for a catch-up block on Today (rule 31): the block repays a
   course's missed time, and what it is needed before is that course's next lecture. One calendar scan per call. */
var _cuNextCache = null;
function catchUpNeededBy(course, nowMs) {
  try {
    if (!_cuNextCache || _cuNextCache.nowMs !== nowMs || Date.now() - _cuNextCache.at > 5000) {
      var map = {};
      var cal = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var horizon = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('PLANNING_HORIZON_DAYS', 35) : 35;
      (cal.getEvents(new Date(nowMs), new Date(nowMs + horizon * 86400000)) || []).forEach(function (ev) {
        if (_cuKindOfEvent(ev) !== 'lecture') return;
        var s = ev.getStartTime().getTime();
        if (s <= nowMs) return;
        var c = (typeof extractCourseTag === 'function' ? extractCourseTag(ev.getTitle()) : null) || 'General';
        if (!map[c] || s < map[c].ms) map[c] = { title: _cuCleanTitle(ev.getTitle()), ms: s };
      });
      _cuNextCache = { nowMs: nowMs, at: Date.now(), map: map };
    }
    var nx = _cuNextCache.map[course];
    return nx ? 'needed before ' + nx.title + ' on ' + _cuDay(nx.ms) : null;
  } catch (e) { return null; }
}

/* COURSE RENAME. The course CODE is the stable id and never changes; the NAME is what every screen and calendar title
   says (policy alias, read by getCourseDisplayTag) plus the registry's name. rename_course { courseCode, name, dryRun? }
   sets both and appends { courseCode, from, to, atMs } to COURSE_RENAMES, which the study app reads (course_renames_get)
   to follow the new name. Events already on the calendar keep their old title until the next planning pass rewrites them. */
function _crProps() { return PropertiesService.getScriptProperties(); }

function courseRenamesGet() {
  var list = [];
  try { list = JSON.parse(_crProps().getProperty('COURSE_RENAMES') || '[]') || []; } catch (e) { list = []; }
  return { status: 'success', renames: list };
}

function renameCourse(p) {
  p = p || {};
  var code = String(p.courseCode || p.courseId || p.course || '').trim().toUpperCase();
  var to = String(p.name || '').trim();
  if (!code) return { status: 'error', message: 'courseCode is required' };
  if (!to) return { status: 'error', message: 'name is required' };
  var props = _crProps(), reg = {};
  try { reg = JSON.parse(props.getProperty('COURSE_REGISTRY') || '{}') || {}; } catch (e) { reg = {}; }
  var regKey = null;
  Object.keys(reg).forEach(function (k) { if (k.toUpperCase() === code) regKey = k; });
  var known = !!regKey;
  if (!known) {
    try { known = typeof getCoursePolicyRecord === 'function' && !!getCoursePolicyRecord(code); } catch (e2) { known = false; }
  }
  if (!known) return { status: 'error', message: 'Unknown course: ' + code };
  var from = (typeof courseSpokenName === 'function' ? courseSpokenName(code) : '') || (regKey && reg[regKey].name) || code;
  if (from === to) return { status: 'success', changed: false, courseCode: code, from: from, to: to, changes: ['name is already ' + to] };
  var changes = ['rename ' + code + ': ' + from + ' -> ' + to + ' (code ' + code + ' stays the id)'];
  if (p.dryRun === true || p.dryRun === 'true') return { status: 'preview', courseCode: code, from: from, to: to, changes: changes };
  var u = update_course_policy({ courseCode: code, courseId: code, alias: to });
  if (u && u.status === 'error') return u;
  if (regKey) { reg[regKey].name = to; props.setProperty('COURSE_REGISTRY', JSON.stringify(reg)); }
  var list = courseRenamesGet().renames;
  list.push({ courseCode: code, from: from, to: to, atMs: Clock.now().getTime() });
  props.setProperty('COURSE_RENAMES', JSON.stringify(list.slice(-50)));
  return { status: 'success', changed: true, courseCode: code, from: from, to: to, changes: changes };
}
