/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   MOMENTS AND THE LADDER (Q116, docs/overhaul/DESIGN_STEPS.md).

   The student, 2026-10-10: "if i really can't attend that, so like it's in conjunction with something else, like an
   exam, exam is like the highest priority, of course I'll skip it. but if it's some kind of lecture [of an assignment],
   then it takes the higher precedence ... you should have a priority system for all these things". Asked: decide by
   rank, I can override; the same rank asks; an ordinary class sits below expected.

   Every fixed thing in the day has a RANK (rankOfMoment):
     5  an exam you sit (a sitting decides a chance)
     4  a required step (a mandatory seminar)          3  an expected one (the kick-off, the assignment's workshop)
     2  an ordinary class (its event type's attendRank, editable on the Event Types screen)
     1  an optional one (supervision, office hours)    0  one you are not going to (an exam you chose not to sit)
   A passport moment has its step's rank (passport_model.js needOf, carried by passportSessionsBetween); a timetable
   class is that moment when it is its course's and covers half of it (the same test as calendar_mirror.js
   sessionOnTimetable). Personal events have none: they are the student's, never overruled.

   Where two ranked things overlap (resolveDayMoments): the student's own answer for that pair first (moment_choose),
   then the higher rank goes and the other is skipped, saying why and what missing it costs; the same rank is asked
   ("Which will you go to?"). A personal event over something ranked expected or higher is said on it, not decided.
   Each fixed item of the day stream carries rank, rankWord and clash { decision go | skip | ask, with, withTitle,
   reason, cost, personal }. Today and Week draw it. A read: nothing here writes but moment_choose.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var MOMENT_CHOICE_PREFIX = 'MCHOICE:';
var MOMENT_RANK_WORDS = { 5: 'an exam you sit', 4: 'required', 3: 'expected', 2: 'a class', 1: 'optional', 0: 'not going' };
var MOMENT_RANK_OF_NEED = { required: 4, expected: 3, optional: 1 };
// an event type's rank when it says none (rules.js DEFAULT_EVENT_TYPES carries attendRank; a stored table may not yet)
var MOMENT_TYPE_DEFAULT_RANK = { exam: 5, lecture: 2, lab: 2, exercise: 2, handledning: 1 };
var MOMENT_COST = {
  5: 'An exam: it moves to its next chance.',
  4: 'Required: ask the teacher how to make it up, or plan its substitute.',
  3: 'Expected: catch up on what you miss (the slides, a classmate, the teacher).',
  2: 'A class: catch up on it later if you need to.',
  1: 'Optional: nothing is owed.',
  0: ''
};

function _mmProps() { return PropertiesService.getScriptProperties(); }
function _mmPairKey(a, b) { return MOMENT_CHOICE_PREFIX + [String(a), String(b)].sort().join('|'); }
function _mmChoices() {
  var out = {};
  try {
    var all = _mmProps().getProperties();
    Object.keys(all).forEach(function (k) {
      if (k.indexOf(MOMENT_CHOICE_PREFIX) !== 0) return;
      try { var r = JSON.parse(all[k]); if (r && r.go) out[k] = r; } catch (e) { /* a broken record is no choice */ }
    });
  } catch (e2) { /* no store: no choices */ }
  return out;
}
function _mmCourse(c) {
  var s = String(c || '').trim();
  if (!s) return '';
  if (typeof _psCourse === 'function') { try { return _psCourse(s) || s.toUpperCase(); } catch (e) { /* fall through */ } }
  return s.toUpperCase();
}
function _mmSameCourse(itemCourse, cid) {
  var a = _mmCourse(itemCourse), b = _mmCourse(cid);
  if (a && a === b) return true;
  var spoken = (typeof courseSpokenName === 'function') ? String(courseSpokenName(cid) || '').toUpperCase() : '';
  return !!spoken && String(itemCourse || '').toUpperCase() === spoken;
}

/* The rank of one day-stream item, or null (not a moment: a study block, a deadline marker, a personal event). */
function rankOfMoment(item, sessions) {
  if (!item || !item.startMs || !item.endMs) return null;
  var type = item.type;
  if (type !== 'lecture' && type !== 'exam' && type !== 'handledning') return null;
  if (item.lectureSkipped) return { rank: 0, from: 'skipped' };
  if (type === 'exam') {
    // an exam the student chose not to sit (X6: another at the same time, not theirs) is one they are not going to
    var tk = (typeof getTaskRecord === 'function') ? getTaskRecord(item.taskId || item.id) : null;
    var notMine = tk && (tk.examRole === 'deferred' || tk.examRole === 'not_mine' || (tk.completed && /^(deferred|not_mine|not_an_exam)$/.test(String(tk.completedReason || ''))));
    return notMine ? { rank: 0, from: 'exam_choice', note: tk.examNote || null } : { rank: 5, from: 'sitting' };
  }
  // a passport moment: by its key (the mirrored session), else the timetable's class that is it
  var s = null;
  if (item.sessKey) s = (sessions || []).filter(function (x) { return x.key === item.sessKey; })[0] || null;
  if (!s) {
    s = (sessions || []).filter(function (x) {
      if (!_mmSameCourse(item.course, x.courseId)) return false;
      var ov = Math.min(item.endMs, x.endMs) - Math.max(item.startMs, x.startMs);
      return ov >= Math.min(item.endMs - item.startMs, x.endMs - x.startMs) / 2;
    })[0] || null;
  }
  if (s && s.need) return { rank: s.mandatory ? 4 : (MOMENT_RANK_OF_NEED[s.need] || 2), from: 'step', step: s };
  // S06: a self-taught course's lecture is optional (the study app teaches it) unless the student said they go
  if (type === 'lecture' && typeof lectureSelfTaught === 'function' && lectureSelfTaught(item.course, item.id)) return { rank: 1, from: 'self_taught' };
  // an ordinary class: its event type's rank
  var cls = (typeof classifyAcademicEvent === 'function') ? classifyAcademicEvent(item.title || '') : null;
  var r = cls && cls.rules && typeof cls.rules.attendRank === 'number' ? cls.rules.attendRank : null;
  if (r === null && cls && MOMENT_TYPE_DEFAULT_RANK[cls.id] != null) r = MOMENT_TYPE_DEFAULT_RANK[cls.id];
  if (r === null) r = type === 'handledning' ? 1 : 2;
  return { rank: Math.max(1, Math.min(5, r)), from: 'type' };
}

/* Ranks every fixed item and decides where they overlap. Mutates and returns the stream. */
function resolveDayMoments(stream) {
  try {
    if (!stream || !stream.length) return stream;
    var from = Infinity, to = -Infinity;
    stream.forEach(function (e) { if (e && e.startMs < from) from = e.startMs; if (e && e.endMs > to) to = e.endMs; });
    var sessions = (typeof passportSessionsBetween === 'function') ? passportSessionsBetween(from, to) : [];
    var choices = _mmChoices();
    var ranked = [];
    stream.forEach(function (e) {
      var r = rankOfMoment(e, sessions);
      if (!r) return;
      e.rank = r.rank; e.rankWord = MOMENT_RANK_WORDS[r.rank];
      if (r.step) {
        e.stepCourse = r.step.courseId; e.stepNodeId = r.step.nodeId; e.stepName = r.step.name;
        // what the student said about it (Q117: Today asks "Were you there?" once it is over, until answered)
        e.step = { courseId: r.step.courseId, nodeId: r.step.nodeId, name: r.step.name, need: r.step.need || null, mandatory: !!r.step.mandatory,
          attendance: r.step.attendance || (r.step.state === 'done' ? 'attended' : null), substitute: r.step.substitute || null, substituteId: r.step.substituteId || null };
      }
      e._mmNote = r.note || null;
      ranked.push(e);
    });
    var personal = stream.filter(function (e) { return e && e.type === 'personal' && e.startMs && e.endMs && !/^(sleep|sömn)$/i.test(String(e.title || '').trim()); });
    var overlap = function (a, b) { return a.startMs < b.endMs && b.startMs < a.endMs; };
    // what it is called in a reason: its step's name when it is one ("Prestanda · Assignment Workshop"), else its title
    var nm = function (e) { return e.stepName ? (String(e.course || '').trim() ? e.course + ' · ' : '') + e.stepName : e.title; };
    var order = { skip: 3, ask: 2, go: 1 };
    var set = function (e, c) { if (!e.clash || order[c.decision] > order[e.clash.decision]) e.clash = c; };
    for (var i = 0; i < ranked.length; i++) {
      for (var j = i + 1; j < ranked.length; j++) {
        var a = ranked[i], b = ranked[j];
        if (!overlap(a, b)) continue;
        var ch = choices[_mmPairKey(a.id, b.id)];
        var win = null, lose = null, chosen = false;
        if (ch && (ch.go === a.id || ch.go === b.id)) { win = ch.go === a.id ? a : b; lose = win === a ? b : a; chosen = true; }
        else if (a.rank !== b.rank) { win = a.rank > b.rank ? a : b; lose = win === a ? b : a; }
        if (!win) {
          set(a, { decision: 'ask', with: b.id, withTitle: nm(b), reason: 'At the same time as ' + nm(b) + ', ranked the same: which will you go to?', cost: '' });
          set(b, { decision: 'ask', with: a.id, withTitle: nm(a), reason: 'At the same time as ' + nm(a) + ', ranked the same: which will you go to?', cost: '' });
          continue;
        }
        var why = chosen ? 'You chose ' + nm(win) + ' (same time).'
          : lose.rank === 0 ? 'You chose ' + nm(win) + ' (same time)' + (lose._mmNote ? ': ' + lose._mmNote : '.')
          : 'You’ll be at ' + nm(win) + ' (' + win.rankWord + ') at that time.';
        set(lose, { decision: 'skip', with: win.id, withTitle: nm(win), reason: why, cost: MOMENT_COST[lose.rank] || '', chosen: chosen });
        set(win, { decision: 'go', with: lose.id, withTitle: nm(lose), reason: 'Over ' + nm(lose) + ' (' + lose.rankWord + ').', cost: '', chosen: chosen });
      }
    }
    // a personal event over something that matters is said on it, never decided
    ranked.forEach(function (e) {
      if (e.rank < 3) return;
      var p = personal.filter(function (x) { return overlap(x, e); })[0];
      if (!p) return;
      if (!e.clash) e.clash = { decision: 'go', with: p.id, withTitle: p.title, reason: '', cost: '' };
      e.clash.personal = p.title;
    });
    ranked.forEach(function (e) { delete e._mmNote; });
  } catch (err) {
    if (typeof Logger !== 'undefined') Logger.log('resolveDayMoments: ' + err);
  }
  return stream;
}

/* WHICH OF TWO CLASSES THE LADDER GOES TO (Q117), for the generator's own record of overlapping lectures (module2_generator
   detectLectureOverlaps: the one not attended loses its pre-read and review, its catch-up follows, only when booked).
   `a`, `b` = { ev (a calendar event), course }. The student's own answer for the pair first, then the higher rank;
   the same rank: null (the generator asks, as it always did). Returns the winning event's id, or null. */
/* The ladder's rank of one calendar event (same `x` as below), or null. */
function momentRankOfEvent(x) {
  try {
    var it = { id: x.ev.getId(), type: 'lecture', title: x.ev.getTitle() || '', course: x.course, startMs: x.ev.getStartTime().getTime(), endMs: x.ev.getEndTime().getTime() };
    try { var tg = typeof x.ev.getTag === 'function' ? x.ev.getTag('sf_session_for') : null; if (tg) it.sessKey = tg; } catch (eT) { /* untagged */ }
    var r = rankOfMoment(it, (typeof passportSessionsBetween === 'function') ? passportSessionsBetween(it.startMs, it.endMs) : []);
    return r ? r.rank : null;
  } catch (e) { return null; }
}
function momentWinnerBetween(a, b) {
  try {
    var item = function (x) {
      var s = x.ev.getStartTime().getTime(), e = x.ev.getEndTime().getTime();
      var tag = null;
      try { tag = typeof x.ev.getTag === 'function' ? x.ev.getTag('sf_session_for') : null; } catch (eT) { tag = null; }
      return { id: x.ev.getId(), type: 'lecture', title: x.ev.getTitle() || '', course: x.course, startMs: s, endMs: e, sessKey: tag || undefined };
    };
    var ia = item(a), ib = item(b);
    var ch = _mmChoices()[_mmPairKey(ia.id, ib.id)];
    if (ch && (ch.go === ia.id || ch.go === ib.id)) return ch.go;
    var sessions = (typeof passportSessionsBetween === 'function') ? passportSessionsBetween(Math.min(ia.startMs, ib.startMs), Math.max(ia.endMs, ib.endMs)) : [];
    var ra = rankOfMoment(ia, sessions), rb = rankOfMoment(ib, sessions);
    if (!ra || !rb || ra.rank === rb.rank) return null;
    return ra.rank > rb.rank ? ia.id : ib.id;
  } catch (e) { return null; }
}

/* moment_choose { a, b, go } (Q116): which of two overlapping things the student goes to; go null takes the answer back
   (the ladder decides again). Its undo puts the previous answer back. */
function handleMomentChoose(params) {
  var p = params || {};
  var a = p.a != null ? String(p.a) : '', b = p.b != null ? String(p.b) : '';
  if (!a || !b || a === b) return { status: 'error', action: 'moment_choose', message: 'Two things are needed: a and b.' };
  var go = p.go == null ? null : String(p.go);
  if (go !== null && go !== a && go !== b) return { status: 'error', action: 'moment_choose', message: 'What you go to is one of the two (a or b).' };
  var key = _mmPairKey(a, b);
  var props = _mmProps();
  var before = null;
  try { var raw = props.getProperty(key); before = raw ? JSON.parse(raw).go || null : null; } catch (e) { before = null; }
  if (go === null) props.deleteProperty(key);
  else props.setProperty(key, JSON.stringify({ a: a, b: b, go: go, at: (typeof Clock !== 'undefined' && Clock.now ? Clock.now() : new Date()).getTime() }));
  return { status: 'success', action: 'moment_choose', changed: before !== go, go: go,
    undo: { action: 'moment_choose', params: { a: a, b: b, go: before } } };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { rankOfMoment: rankOfMoment, resolveDayMoments: resolveDayMoments, handleMomentChoose: handleMomentChoose, momentWinnerBetween: momentWinnerBetween, momentRankOfEvent: momentRankOfEvent, MOMENT_RANK_WORDS: MOMENT_RANK_WORDS };
}
