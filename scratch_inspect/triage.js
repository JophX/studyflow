/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   TRIAGE: what happens when the classifier is not sure.  (P3-3, Pillar III)

   The engine used to guess: an exam word made an exam, the first matching type won, an unrecognised item became
   whatever the fallback said. classifyItem (classifier.js) now says HOW sure it is; this file decides what the
   app does with an answer that is not sure, according to the user's UNKNOWN_POLICY setting:

       queue   (default) hold it in the Triage inbox, create nothing, and remember the user's answer
       act     trust the first matching type and carry on (the behaviour of older versions)
       ignore  never act on it and never ask

   The inbox is a persistent family, TRIAGE:<fingerprint> (index TRIAGE_INDEX), registered in ENTITY_SCHEMA so
   the integrity scan covers it. The fingerprint is the normalised title with digits kept, so ONE decision
   covers every date the same title comes back, and "Lab 1" and "Lab 10" are different items. A resolved item
   (accept / reclassify / ignore) is remembered: the next sync acts on it without asking, and never asks twice.

   ENQUEUE ONLY FROM THE SYNC PATHS, NEVER FROM A READ: reads stay pure (F-07). Names carry the _tr prefix
   (scratch/test_declaration_scope.js is name-based). Pinned by scratch/overhaul/probe_p3_triage.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var TRIAGE_PREFIX = 'TRIAGE:';
var TRIAGE_INDEX_KEY = 'TRIAGE_INDEX';
var TRIAGE_ACTIONS = { accept: 'accepted', reclassify: 'reclassified', ignore: 'ignored' };

/* ── A SECOND KIND OF QUESTION: "this deadline disappeared from your calendar; drop the task?" (F-23, user decision
   2026-09-25). The sync used to drop tracking silently and leave the task being scheduled; deleting it automatically
   could remove a hand-made task that has no event. So the sync asks. Keyed by the TASK id, not the title, because the
   question is about one task. "drop_task" runs the existing delete_task (task + its study blocks); "keep_task" keeps
   it and is remembered, so the app never asks again. */
var TRIAGE_DEADLINE_ACTIONS = { drop_task: 'dropped', keep_task: 'kept' };

function _trDeadlineFingerprint(taskId) { return 'dm' + triageFingerprint('deadline_missing:' + taskId); }

/**
 * Ask about a task whose calendar deadline disappeared. Idempotent: an open question is not duplicated and an
 * answered one is never re-asked. Ids that are not calendar events (TASK_..., catchup:...) and completed tasks are
 * never asked about.
 */
function enqueueMissingDeadline(task) {
  if (!task || !task.id || task.completed) return { queued: false };
  // work with no deadline (removed on purpose, or never given: X3/X3b) cannot have lost one
  if (task.dueAtAssumed === true) return { queued: false, reason: 'no_deadline' };
  var id = String(task.id);
  if (/^TASK_|^catchup:/.test(id)) return { queued: false };
  /* Only when the student chose to be asked (UNKNOWN_POLICY "queue"): otherwise the work stays as it is; Skip removes it. */
  var dmPolicy = 'ignore';
  try { dmPolicy = getSystemPolicies().UNKNOWN_POLICY || 'ignore'; } catch (eDm) { dmPolicy = 'ignore'; }
  if (dmPolicy !== 'queue') return { queued: false, reason: 'policy_' + dmPolicy };
  var fp = _trDeadlineFingerprint(id);
  return _runLocked(15000, function () {
    var rec = _trGet(fp);
    var now = _trNow();
    if (rec) {
      if (rec.status === 'pending') { rec.lastSeen = now; rec.seenCount = (rec.seenCount || 1) + 1; _trSave(rec); }
      return { queued: rec.status === 'pending', fingerprint: fp, repeated: true };
    }
    _trSave({ fingerprint: fp, type: 'deadline_missing', taskId: id, title: String(task.title || id), course: task.course || null,
      source: 'assignment_sync', status: 'pending', decision: null, firstSeen: now, lastSeen: now, seenCount: 1,
      verdict: { kindId: task.kind || 'assignment', kindConf: 'high', flags: ['deadline_missing'], runnerUp: null, isResit: false } });
    return { queued: true, fingerprint: fp, repeated: false };
  }, function () { return { queued: false, busy: true }; });
}

/* ── A THIRD KIND OF QUESTION: "what kind of event is this?" for an event from a configured course FEED that no event
   type recognises (B-26, user decision 2026-09-26). Such an event was passed over quietly: classified "other" (low),
   no pre-read, no review, and nothing asked. The sync now asks, ONCE PER TITLE: the numbering is ignored, because
   "講義 1".."講義 12" are one question about what 講義 is (unlike a task, where "Lab 1" and "Lab 10" are different work).
   The answer TEACHES the classifier: the title without its number becomes a keyword of the chosen type, the same list
   the Event Types screen edits, so every reader agrees from then on and the user can see or undo it there. "Ignore"
   is remembered. A keyword the user adds by hand settles an open question on the next sync. Only UNKNOWN_POLICY
   "queue" (the default) asks. */
var TRIAGE_FEED_KIND = 'feed_kind';

/** The identity of a title GROUP: numbering removed, whether spaced ("講義 3", "#12 Workshop", "Övning (4)") or glued
    to a non-Latin word ("講義3", "Лекция5", "第3回 講義"); edge punctuation trimmed. Numbers glued to Latin letters are
    kept, because that is how course codes are written ("5DV200", "DD1310"). */
function triageTitleStem(title) {
  return classifierNormalize(String(title == null ? '' : title))
    .replace(/(^|\s)[#(]?\p{N}+[.):]?(?=\s|$)/gu, ' ')
    .replace(/([^\P{L}\p{sc=Latin}])\p{N}+/gu, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—·:|,.]+|[\s\-–—·:|,.]+$/g, '')
    .trim();
}

/** The keyword an answer can teach: the longest run of whole words with no digits in them (a trailing number glued to a
    non-Latin word is dropped: "講義3" -> "講義"), and only if it really matches the example title. null when there is no
    such word ("第3回" alone); the stored decision still covers the title then. */
function triageTeachKeyword(title) {
  var text = classifierNormalize(String(title == null ? '' : title)).trim();
  var runs = [], cur = [];
  text.split(/\s+/).forEach(function (tok) {
    var clean = /\p{N}/u.test(tok) ? ((tok.match(/^([^\P{L}\p{sc=Latin}]+)\p{N}+$/u) || [])[1] || null) : tok;
    if (clean) cur.push(clean); else { if (cur.length) runs.push(cur); cur = []; }
  });
  if (cur.length) runs.push(cur);
  var best = null;
  runs.forEach(function (r) {
    var s = r.join(' ').replace(/^[\s\-–—·:|,.#()]+|[\s\-–—·:|,.#()]+$/g, '').trim();
    if (/\p{L}/u.test(s) && (!best || s.length > best.length)) best = s;
  });
  return (best && classifierBoundaryMatch(text, best)) ? best : null;
}

/* What the user decided a feed title GROUP is, for the classifier (classifier.js consults this only when no event type
   matched). Loaded once per execution from the inbox and dropped whenever the inbox is written. */
var _trFeedDecisionCache = null;
function triageFeedKindDecision(title) {
  if (_trFeedDecisionCache === null) {
    _trFeedDecisionCache = {};
    try {
      _trIndex().forEach(function (fp) {
        if (fp.indexOf('fk') !== 0) return;
        var rec = _trGet(fp);
        if (rec && rec.type === TRIAGE_FEED_KIND && rec.status !== 'pending' && rec.decision) {
          _trFeedDecisionCache[String(rec.title).toLowerCase()] = { status: rec.status, kindId: rec.decision.kindId || null };
        }
      });
    } catch (e) { _trFeedDecisionCache = {}; }
  }
  return _trFeedDecisionCache[triageTitleStem(title).toLowerCase()] || null;
}

function _trFeedKindFingerprint(stem) { return 'fk' + triageFingerprint('feed_kind:' + stem.toLowerCase()); }

/**
 * Ask what an unrecognised FEED event is. Called by the TimeEdit sync for an upcoming event whose title no event type
 * matched. Idempotent per title stem; an answered question is never re-asked.
 * @param {{title:string, course?:string, eventId?:string, startMs?:number}} ev
 */
function enqueueFeedKindQuestion(ev) {
  var policy = 'ignore';
  try { policy = getSystemPolicies().UNKNOWN_POLICY || 'ignore'; } catch (e) { policy = 'ignore'; }
  if (policy !== 'queue') return { queued: false, reason: 'policy_' + policy };
  var stem = triageTitleStem(ev && ev.title);
  if (!stem) return { queued: false, reason: 'no_title' };
  var fp = _trFeedKindFingerprint(stem);
  return _runLocked(15000, function () {
    var rec = _trGet(fp);
    var now = _trNow();
    if (rec) {
      if (rec.status !== 'pending') return { queued: false, fingerprint: fp, decision: rec };
      rec.lastSeen = now;
      rec.seenCount = (rec.seenCount || 1) + 1;
      _trSave(rec);
      return { queued: true, fingerprint: fp, repeated: true };
    }
    var v = classifyItem(ev.title);
    _trSave({ fingerprint: fp, type: TRIAGE_FEED_KIND, title: stem, example: String(ev.title), source: 'timeedit_sync',
      eventId: ev.eventId || null, startMs: ev.startMs || null, course: ev.course || null,
      verdict: { kindId: v.kindId, kindConf: v.kindConf, flags: (v.flags || []).concat(['feed_event']), runnerUp: v.runnerUp || null, isResit: !!v.isResit },
      status: 'pending', decision: null, firstSeen: now, lastSeen: now, seenCount: 1 });
    return { queued: true, fingerprint: fp, repeated: false };
  }, function () { return { queued: false, busy: true }; });
}

/** The open feed questions, stem (lower-case) -> fingerprint. One index read per sync, not one per event. A pure read. */
function pendingFeedKindStems() {
  var out = {};
  _trIndex().forEach(function (fp) {
    if (fp.indexOf('fk') !== 0) return;
    var rec = _trGet(fp);
    if (rec && rec.type === TRIAGE_FEED_KIND && rec.status === 'pending') out[String(rec.title).toLowerCase()] = fp;
  });
  return out;
}

/** An open feed question whose title the classifier now recognises (the user taught a type by hand) is settled. */
function settleFeedKindQuestion(fp, kindId) {
  return _runLocked(15000, function () {
    var rec = _trGet(fp);
    if (!rec || rec.status !== 'pending') return false;
    rec.status = TRIAGE_ACTIONS.accept;
    rec.decision = { action: 'accept', kindId: kindId || null, by: 'event_types', at: _trNow() };
    _trSave(rec);
    return true;
  }, function () { return false; });
}

/** The identity of an item across dates: normalised title, digits kept. Two independent hashes plus the length. */
function triageFingerprint(title) {
  var norm = classifierNormalize(title).toLowerCase().replace(/\s+/g, ' ').trim();
  var h1 = 5381, h2 = 52711;
  for (var i = 0; i < norm.length; i++) {
    var c = norm.charCodeAt(i);
    h1 = (((h1 << 5) + h1) ^ c) >>> 0;
    h2 = (((h2 << 5) + h2) ^ (c + i)) >>> 0;
  }
  return 't' + h1.toString(36) + h2.toString(36) + norm.length.toString(36);
}

function _trStore() {
  return (typeof _props === 'function') ? _props() : PropertiesService.getScriptProperties();
}

function _trIndex() {
  var raw = _trStore().getProperty(TRIAGE_INDEX_KEY);
  try { var a = raw ? JSON.parse(raw) : []; return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

function _trGet(fp) {
  var raw = _trStore().getProperty(TRIAGE_PREFIX + fp);
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

function _trSave(rec) {
  _trFeedDecisionCache = null;   // a written answer is visible to the classifier at once
  _trUserKindCache = null;
  var store = _trStore();
  store.setProperty(TRIAGE_PREFIX + rec.fingerprint, JSON.stringify(rec));
  var idx = _trIndex();
  if (idx.indexOf(rec.fingerprint) === -1) { idx.push(rec.fingerprint); store.setProperty(TRIAGE_INDEX_KEY, JSON.stringify(idx)); }
}

function _trNow() { return (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().toISOString() : new Date().toISOString(); }

/**
 * Put an uncertain item in the inbox (idempotent per title). Called by the sync paths only.
 * @param {{title:string, source:string, eventId?:string, startMs?:number, course?:string, verdict?:Object}} item
 * @return {{queued:boolean, fingerprint?:string, repeated?:boolean, decision?:Object, busy?:boolean}}
 */
function enqueueTriage(item) {
  var fp = triageFingerprint(item.title);
  return _runLocked(15000, function () {
    var rec = _trGet(fp);
    var now = _trNow();
    if (rec) {
      if (rec.status !== 'pending') return { queued: false, fingerprint: fp, decision: rec };
      rec.lastSeen = now;
      rec.seenCount = (rec.seenCount || 1) + 1;
      if (!rec.eventId && item.eventId) rec.eventId = item.eventId;
      if (!rec.course && item.course) rec.course = item.course;
      _trSave(rec);
      return { queued: true, fingerprint: fp, repeated: true };
    }
    var v = item.verdict || classifyItem(item.title);
    _trSave({
      fingerprint: fp,
      title: String(item.title),
      source: item.source || 'unknown',
      eventId: item.eventId || null,
      startMs: item.startMs || null,
      course: item.course || v.courseId || null,
      verdict: { kindId: v.kindId, kindConf: v.kindConf, flags: (v.flags || []).slice(), runnerUp: v.runnerUp || null, isResit: !!v.isResit },
      status: 'pending',
      decision: null,
      firstSeen: now,
      lastSeen: now,
      seenCount: 1
    });
    return { queued: true, fingerprint: fp, repeated: false };
  }, function () { return { queued: false, busy: true }; });
}

/** What the user already decided about this title, or null. Only a RESOLVED item counts. */
function triageDecisionFor(title) {
  var rec = _trGet(triageFingerprint(title));
  if (!rec || rec.status === 'pending') return null;
  return { status: rec.status, kindId: rec.decision ? rec.decision.kindId : null, action: rec.decision ? rec.decision.action : null };
}

/** The inbox, newest sighting first. opts.status filters ('pending' | 'accepted' | 'reclassified' | 'ignored'). A pure read. */
function listTriage(opts) {
  var want = opts && opts.status;
  var out = [];
  _trIndex().forEach(function (fp) {
    var rec = _trGet(fp);
    if (rec && (!want || rec.status === want)) out.push(rec);
  });
  out.sort(function (a, b) { return String(b.lastSeen).localeCompare(String(a.lastSeen)); });
  /* TODAY'S VERDICT, NOT ONLY THE ONE FROM WHEN IT WAS ASKED (2026-09-26). The stored verdict is the classifier's at
     enqueue time; a keyword or rule added since (X2: "Papperstentamen" is an exam) left the question showing "other,
     guessing" until the next sync settled it, hours later. A pending question now carries `verdictNow` as well, so
     the inbox can offer the current reading to confirm. A copy: this is a read, the record is not changed. */
  if (typeof classifyItem === 'function') {
    out = out.map(function (rec) {
      if (rec.status !== 'pending' || rec.type === 'deadline_missing' || rec.type === 'course_link' || /^exam_/.test(String(rec.type || '')) || !rec.title) return rec;
      var copy = {};
      for (var k in rec) if (Object.prototype.hasOwnProperty.call(rec, k)) copy[k] = rec[k];
      try { copy.verdictNow = classifyItem(String(rec.title)); } catch (e) { /* the stored verdict stands */ }
      return copy;
    });
  }
  return out;
}

/**
 * Resolve an item. action: 'accept' (the classifier's kind, or opts.kindId, is right), 'reclassify' (opts.kindId
 * is required and must be a real event type), or 'ignore' (not something to act on). Remembered from then on.
 */
function resolveTriage(fingerprint, opts) {
  opts = opts || {};
  var examAction = (typeof EXAM_TRIAGE_ACTIONS !== 'undefined') && !!EXAM_TRIAGE_ACTIONS[opts.action];
  if (!TRIAGE_ACTIONS[opts.action] && !TRIAGE_DEADLINE_ACTIONS[opts.action] && !examAction) {
    return { status: 'error', message: 'action must be one of: accept, reclassify, ignore, drop_task, keep_task (or an exam answer).' };
  }
  return _runLocked(15000, function () {
    var rec = _trGet(fingerprint);
    if (!rec) return { status: 'error', message: 'There is no triage item "' + fingerprint + '".' };
    // the exam plan's questions (X6, exam_plan.js) take their own answers
    if (/^exam_/.test(String(rec.type || ''))) {
      if (typeof resolveExamQuestion !== 'function') return { status: 'error', message: 'The exam plan is not loaded.' };
      var xr = resolveExamQuestion(rec, opts);
      return { status: xr.status, fingerprint: fingerprint, item: xr.item || rec, message: xr.message || null };
    }
    // "Which course is 5DV243?" (W1, work_graph.js): a course links the code, "none" is remembered
    if (rec.type === 'course_link') {
      if (typeof resolveCourseLinkQuestion !== 'function') return { status: 'error', message: 'The work graph is not loaded.' };
      var cl = resolveCourseLinkQuestion(rec, opts);
      return { status: cl.status, fingerprint: fingerprint, item: cl.item || rec, message: cl.message || null };
    }
    if (examAction) return { status: 'error', message: 'This item is not an exam question.' };
    // each kind of question takes only its own answers
    if (rec.type === 'deadline_missing') {
      if (!TRIAGE_DEADLINE_ACTIONS[opts.action]) return { status: 'error', message: 'This item asks whether to drop a task: answer drop_task or keep_task.' };
      var dropped = null;
      if (opts.action === 'drop_task' && typeof delete_task === 'function') {
        dropped = delete_task({ taskId: rec.taskId, confirm: true });
        if (!dropped || dropped.deleted === false) {
          return { status: 'error', message: 'The task could not be deleted: ' + ((dropped && dropped.message) || 'unknown reason'), result: dropped };
        }
      }
      rec.status = TRIAGE_DEADLINE_ACTIONS[opts.action];
      rec.decision = { action: opts.action, at: _trNow() };
      _trSave(rec);
      return { status: 'success', fingerprint: fingerprint, item: rec, result: dropped };
    }
    if (!TRIAGE_ACTIONS[opts.action]) return { status: 'error', message: 'This item asks what an event is: answer accept, reclassify or ignore.' };
    var kindId = null;
    if (opts.action !== 'ignore') {
      kindId = String(opts.kindId || (opts.action === 'accept' ? rec.verdict.kindId : '') || '').trim().toLowerCase();
      var types = getEventTypes();
      if (!kindId || !types.byId[kindId]) return { status: 'error', message: 'There is no event type "' + kindId + '" to use.' };
      /* a feed question's answer teaches the type: its title stem becomes a keyword, so the classifier (and every
         reader of it) recognises the title from now on, and the Event Types screen shows where the rule came from */
      var teach = (rec.type === TRIAGE_FEED_KIND) ? triageTeachKeyword(rec.example || rec.title) : null;
      if (teach && typeof saveEventType === 'function') {
        var kws = (types.byId[kindId].keywords || []).slice();
        var have = kws.some(function (k) { return String(k).toLowerCase() === teach.toLowerCase(); });
        if (!have) {
          var taught = saveEventType(kindId, { keywords: kws.concat([teach]) });
          if (!taught || taught.status !== 'success') {
            return { status: (taught && taught.status) || 'error',
              message: 'Your answer was not saved: the event type could not be updated (' + ((taught && (taught.message || taught.error)) || 'unknown reason') + ').' };
          }
        }
      }
    }
    rec.status = TRIAGE_ACTIONS[opts.action];
    rec.decision = { action: opts.action, kindId: kindId, at: _trNow() };
    _trSave(rec);
    return { status: 'success', fingerprint: fingerprint, item: rec };
  }, function () { return { status: 'busy', busy: true, message: 'Another operation is running; try again in a moment.' }; });
}

/**
 * Remove every inbox item that belongs to one of these courses (a course teardown). With dryRun it only counts.
 * @return {number}
 */
function removeTriageForCourse(names, dryRun) {
  var wanted = {};
  (names || []).forEach(function (n) { var s = String(n == null ? '' : n).trim().toLowerCase(); if (s && s !== 'general') wanted[s] = true; });
  var removed = 0;
  var store = _trStore();
  var keep = [];
  _trIndex().forEach(function (fp) {
    var rec = _trGet(fp);
    if (rec && rec.course && wanted[String(rec.course).trim().toLowerCase()]) {
      removed++;
      if (!dryRun) store.deleteProperty(TRIAGE_PREFIX + fp);
    } else keep.push(fp);
  });
  if (!dryRun && removed) {
    if (keep.length) store.setProperty(TRIAGE_INDEX_KEY, JSON.stringify(keep)); else store.deleteProperty(TRIAGE_INDEX_KEY);
  }
  return removed;
}

/**
 * May an EXAM task be minted for this title, given the classifier, the user's earlier decisions and UNKNOWN_POLICY?
 * The gate the sync and the calendar scan both use. A confident first sitting mints; a resit or a title that is not
 * about an exam never does; an UNSURE exam-ish title follows the user's decision if there is one, else the policy.
 *
 * @param {string} title
 * @param {{source?:string, eventId?:string, startMs?:number, course?:string}} [ctx]
 * @return {{mint:boolean, reason:string, verdict:Object}}
 */
function triageGateExamTask(title, ctx) {
  var v = classifyItem(title);
  if (v.isResit) return { mint: false, reason: 'resit', verdict: v };
  var types = getEventTypes();
  var examPrimary = !!(types.byId[v.kindId] && types.byId[v.kindId].isExam === true);
  var examRunner = !!(v.runnerUp && types.byId[v.runnerUp.kindId] && types.byId[v.runnerUp.kindId].isExam === true);
  if (examPrimary && v.kindConf !== 'low') return { mint: true, reason: 'confident', verdict: v };
  if (!examPrimary && !examRunner && (v.flags || []).indexOf('exam_mention_only') === -1) return { mint: false, reason: 'not_exam', verdict: v };

  var decided = triageDecisionFor(title);
  if (decided) {
    if (decided.status === 'ignored') return { mint: false, reason: 'user_ignored', verdict: v };
    var dk = types.byId[decided.kindId];
    return { mint: !!(dk && dk.isExam === true), reason: 'user_decision', verdict: v };
  }

  var policy = 'ignore';
  try { policy = getSystemPolicies().UNKNOWN_POLICY || 'ignore'; } catch (e) { policy = 'ignore'; }
  if (policy === 'act') return { mint: examPrimary, reason: 'policy_act', verdict: v };
  if (policy === 'ignore') return { mint: false, reason: 'policy_ignore', verdict: v };
  ctx = ctx || {};
  enqueueTriage({ title: title, source: ctx.source, eventId: ctx.eventId, startMs: ctx.startMs, course: ctx.course, verdict: v });
  return { mint: false, reason: 'queued', verdict: v };
}

/* ═══ "WHAT IS THIS?" — THE STUDENT'S WORD ON AN ITEM'S KIND, WHICH OUTRANKS THE CLASSIFIER ══════════════════════
   The classifier's own rule was that a user answer "never overrides a type that DID match", so an event whose title
   says "Examination" was an exam for good: an exam task was minted, it was coloured and prepared for as one, and
   nothing in the app could say otherwise. That is the opposite of what groups and types are for. This is the other
   kind of answer: the student said what this title IS. It is stored per title (the triage fingerprint, so every date
   the title comes back is covered, and "Lab 1" is not "Lab 10") in the triage family as TRIAGE:uk<fingerprint>, and
   the classifier, the type matcher and the exam predicate read it FIRST (classifier.js, rules.js). */
var _trUserKindCache = null;
/* A title without the course prefix the app puts on feed events ("AI · Omtentamen" → "Omtentamen"), so an answer
   given on the calendar's name holds for the feed's, and the other way round. */
function _trBareTitle(title) { return String(title || '').replace(/^\s*[^·]{1,24}\s·\s+/, ''); }

function _trUserKindFingerprint(title) { return 'uk' + triageFingerprint(title); }

/** The kind the student set for this title, or null. Read once per execution, then from memory. */
function userKindForTitle(title) {
  if (!title) return null;
  if (_trUserKindCache === null) {
    _trUserKindCache = {};
    try {
      _trIndex().forEach(function (fp) {
        if (fp.indexOf('uk') !== 0) return;
        var rec = _trGet(fp);
        if (rec && rec.type === 'user_kind' && rec.decision && rec.decision.kindId) {
          _trUserKindCache[fp] = rec.decision.kindId;
          // the same item under its other name: the app shows a feed's "Omtentamen" as "AI · Omtentamen"
          if (rec.title) _trUserKindCache[_trUserKindFingerprint(_trBareTitle(rec.title))] = rec.decision.kindId;
        }
      });
    } catch (e) { _trUserKindCache = {}; }
  }
  return _trUserKindCache[_trUserKindFingerprint(title)] || _trUserKindCache[_trUserKindFingerprint(_trBareTitle(title))] || null;
}

function _trDelete(fp) {
  _trFeedDecisionCache = null; _trUserKindCache = null;
  var store = _trStore();
  store.deleteProperty(TRIAGE_PREFIX + fp);
  var idx = _trIndex().filter(function (x) { return x !== fp; });
  if (idx.length) store.setProperty(TRIAGE_INDEX_KEY, JSON.stringify(idx)); else store.deleteProperty(TRIAGE_INDEX_KEY);
}

/* The exam tasks this title's events have minted: what stops being an exam takes them with it. */
function _trExamTasksForTitle(title, eventId) {
  if (typeof listAllTaskRecords !== 'function') return [];
  var fp = triageFingerprint(title);
  /* The calendar says "AI · Examination", its task says "Examination" (2026-09-27, production: changing the item's
     type left the exam task open, so it stayed in Exams and kept its study and "nothing happened"). The course prefix
     and bracket tags are compared off, within the same course. */
  var bare = function (x) { return String(x || '').replace(/^(?:\[[^\]]*\]\s*)+/, '').replace(/^([^·]{1,24})\s*·\s*/, '').trim(); };
  var m = String(title).replace(/^(?:\[[^\]]*\]\s*)+/, '').match(/^([^·]{1,24})\s*·/);
  var titleCourse = m ? m[1].trim().toUpperCase() : null;
  var fpBare = triageFingerprint(bare(title));
  return listAllTaskRecords().filter(function (t) {
    if (!t || t.kind !== 'exam' || t.completed) return false;
    if (t.id === eventId || triageFingerprint(t.title || '') === fp) return true;
    var sameCourse = !titleCourse || String(t.course || '').toUpperCase() === titleCourse;
    return sameCourse && triageFingerprint(bare(t.title)) === fpBare;
  });
}

/** get_item_kind { title }: what this item is, who decided (you or the classifier), and the kinds it could be. A pure read. */
function handleGetItemKind(params) {
  var title = String((params && params.title) || '').trim();
  if (!title) return { status: 'error', message: 'title is required' };
  var types = getEventTypes();
  var yours = userKindForTitle(title);
  var cat = (typeof classifyAcademicEvent === 'function') ? classifyAcademicEvent(title) : null;
  return { status: 'success', action: 'get_item_kind', title: title, kindId: cat ? cat.id : null, name: cat ? cat.name : null,
    by: yours ? 'you' : 'classifier', isExam: !!(cat && cat.isExam),
    kinds: types.list.filter(function (t) { return !t.isStudy; }).map(function (t) { return { id: t.id, name: t.name, isExam: !!t.isExam }; }) };
}

/** set_item_kind { title, kindId | null, eventId?, confirm?, restore? }: say what this title is. A PREVIEW unless
    confirm === true: it names what changes (an exam task and its study blocks go when the item stops being an exam;
    one is created by the next sync when it becomes one). kindId null forgets the answer (the classifier decides
    again). The reply's undo puts the previous answer and any removed task back. */
function handleSetItemKind(params) {
  var p = params || {};
  var title = String(p.title || '').trim();
  if (!title) return { status: 'error', action: 'set_item_kind', message: 'title is required' };
  var fp = _trUserKindFingerprint(title);
  var types = getEventTypes();
  var kindId = p.kindId == null || p.kindId === '' ? null : String(p.kindId).trim().toLowerCase();
  if (kindId !== null && !types.byId[kindId]) return { status: 'error', action: 'set_item_kind', message: 'There is no type "' + kindId + '".' };
  var before = (typeof classifyAcademicEvent === 'function') ? classifyAcademicEvent(title) : null;
  var toExam = kindId !== null && types.byId[kindId].isExam === true;
  var affected = toExam ? [] : _trExamTasksForTitle(title, p.eventId || null);
  var summary = (kindId === null ? 'The app decides what "' + title + '" is again.' : '"' + title + '" becomes ' + types.byId[kindId].name + '.')
    + (affected.length ? ' Its exam preparation goes: ' + affected.map(function (t) { return t.title; }).join(', ') + ' (restorable).' : '')
    + (toExam && !(before && before.isExam) ? ' The next sync creates its exam preparation.' : '');
  if (p.confirm !== true) {
    return { status: 'preview', action: 'set_item_kind', dryRun: true, title: title, from: before ? before.id : null, to: kindId,
      wouldRemoveTasks: affected.map(function (t) { return { id: t.id, title: t.title }; }), message: 'PREVIEW, nothing was changed. ' + summary };
  }
  return _runLocked(15000, function () {
    var prevRaw = _trStore().getProperty(TRIAGE_PREFIX + fp);
    if (p.restore !== undefined) {
      // an undo: the exact previous answer (or none) for THIS title's key, and nothing else
      var r = p.restore === null ? null : (function () { try { return JSON.parse(p.restore); } catch (e) { return undefined; } })();
      if (r === undefined || (r && r.fingerprint !== fp)) return { status: 'error', action: 'set_item_kind', message: 'That undo does not belong to this item.' };
      if (r === null) _trDelete(fp); else _trSave(r);
    } else if (kindId === null) {
      _trDelete(fp);
    } else {
      _trSave({ fingerprint: fp, type: 'user_kind', title: title, status: 'reclassified', source: 'user',
        decision: { action: 'reclassify', kindId: kindId, at: _trNow() }, lastSeen: _trNow() });
    }
    var removed = [];
    affected.forEach(function (t) {
      // the preparation goes, the event stays: it still happens, it is just not an exam
      var d = (typeof delete_task === 'function') ? delete_task({ taskId: t.id, confirm: true, keepEvent: true }) : null;
      if (d && d.deleted !== false && d.status !== 'error') removed.push(t.id);
    });
    (p.restoreTaskIds || []).forEach(function (id) { if (typeof handleRestoreTask === 'function') handleRestoreTask({ taskId: id }); });
    return { status: 'success', action: 'set_item_kind', title: title, kindId: kindId, removedTasks: removed, message: summary,
      undo: { action: 'set_item_kind', params: { title: title, confirm: true, restore: prevRaw, restoreTaskIds: removed } } };
  }, function () { return { status: 'busy', busy: true, action: 'set_item_kind', message: 'Another operation is running; try again in a moment.' }; });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { userKindForTitle: userKindForTitle, handleGetItemKind: handleGetItemKind, handleSetItemKind: handleSetItemKind,
    triageFingerprint: triageFingerprint, enqueueTriage: enqueueTriage, enqueueMissingDeadline: enqueueMissingDeadline, triageDecisionFor: triageDecisionFor,
    listTriage: listTriage, resolveTriage: resolveTriage, removeTriageForCourse: removeTriageForCourse, triageGateExamTask: triageGateExamTask,
    triageTitleStem: triageTitleStem, triageTeachKeyword: triageTeachKeyword, triageFeedKindDecision: triageFeedKindDecision,
    enqueueFeedKindQuestion: enqueueFeedKindQuestion, pendingFeedKindStems: pendingFeedKindStems,
    settleFeedKindQuestion: settleFeedKindQuestion };
}
