/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   COURSE PASSPORT STATE (Phase 1): where the passport tree lives, and the actions that change it.

   passport_model.js is pure: it takes a tree and returns a new one. This file is the only one that reads or
   writes a passport, and every write goes the same way: lock → load → one pure operation → diff → one Tx.

   STORES (each has its ENTITY_SCHEMA row in entity_registry.js):
     PASSPORT:<COURSE>           { courseId, rootId, rev, updatedAt, reqs? } the head: where the tree starts; `reqs` are the
                                 last client requestIds written, [{ id, rev }] (S11: a resent save is not applied twice)
     PNODE:<COURSE>:<nodeId>     one node, compact, with `childIds`          one per node, so no value nears 9 KB
   A node is stored without its children's bodies and without null fields; loading fills the rest back in. <COURSE>
   is the course code as COURSE_REGISTRY / CUSTOM_TIMEEDIT_FEEDS key it (upper case).

   A write touches only the node records whose stored text changed, so ticking a leaf rewrites one record and the
   head. Tx refuses an oversized value before writing anything and restores the before-image on a failed write.

   UNDO. Every write replies with `undo: { action: "passport_restore", params: { courseId, restore, expectRev } }`:
   `restore` is the before-image of exactly the keys it touched. passport_restore puts it back only if the passport
   is still at `expectRev` (nothing changed since), only for this course's keys, and replies with its own undo, so
   Undo can be undone. One opposite for every passport action, instead of one hand-written opposite per action.

   HISTORY. Every write also leaves its before-image in PHIST:<COURSE>:<rev> (see _psHistAdd), with a line in words
   ("Lab 1: handed in", "Imported from your AI"). Going back to before any change is those images put back newest
   first; the history is the Undo stack kept, so an import, a delete or a type change a week ago can still be undone.
   Revisions only go up (an undo is a new revision), so a history entry names one moment for good.

   READS NEVER WRITE. Admission from a TimeEdit feed linked after the passport was created is read at load time and
   shown; it reaches the store with the next write. Pinned by scratch/test_passport_state.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var PASSPORT_PREFIX = 'PASSPORT:';
var PASSPORT_NODE_PREFIX = 'PNODE:';
var PASSPORT_HIST_PREFIX = 'PHIST:';
/* Entries kept per course; the oldest go first. Was 60: a before-image each, sixty per course across six courses
   could by itself pass the whole 500 KB store (2026-09-28). Undo needs the last few; storageGuard trims further
   when the store is filling (trimPassportHistory). */
var PASSPORT_HIST_KEEP = 20;

function _psProps() { return PropertiesService.getScriptProperties(); }
function _psNowMs() { return (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now(); }
function _psParse(raw) { try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }
/* The model's functions: globals of the one shared scope under Apps Script (and in the probe sandbox), the
   module's exports under a plain Node require. */
function _psM(name) {
  if (typeof globalThis !== 'undefined' && typeof globalThis[name] === 'function') return globalThis[name];
  return require('./passport_model.js')[name];
}

/* Blocks for `hours` of a task's work, in ITS block length (taskChunkUnitMin: its own chunkMin, else its course's). */
function _psChunksFor(task, hours) {
  var h = Number(hours);
  if (!(h > 0)) return 0;
  var unit = (typeof taskChunkUnitMin === 'function') ? taskChunkUnitMin(task) : 50;
  return Math.ceil(h * 60 / Math.max(1, unit));
}

function _psFindNode(n, id) {
  if (!n) return null;
  if (n.id === id) return n;
  var kids = n.children || [];
  for (var i = 0; i < kids.length; i++) { var hit = _psFindNode(kids[i], id); if (hit) return hit; }
  return null;
}

function _psEachNode(n, fn) { fn(n); (n.children || []).forEach(function (c) { _psEachNode(c, fn); }); }
function _psCourse(courseId) { return String(courseId == null ? '' : courseId).trim().toUpperCase(); }
function _psHeadKey(cid) { return PASSPORT_PREFIX + cid; }
function _psNodeKey(cid, nid) { return PASSPORT_NODE_PREFIX + cid + ':' + nid; }
function _psBytes(s) { return (typeof _erUtf8Len === 'function') ? _erUtf8Len(s) : unescape(encodeURIComponent(String(s))).length; }

/* ── serialisation (pure) ────────────────────────────────────────────────────────────────────── */

/* JSON with every object's keys in sorted order, at every depth. The diff in _psSave compares stored TEXT, so the
   same node must always serialise to the same text: a node built fresh and the same node loaded back list their
   fields in different orders, and without this every write after a load rewrote records that had not changed. */
function _psStableJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(_psStableJson).join(',') + ']';
  return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
    .map(function (k) { return JSON.stringify(k) + ':' + _psStableJson(v[k]); }).join(',') + '}';
}

function _psCompact(node, cid) {
  var rec = {};
  Object.keys(node).forEach(function (k) {
    if (k === 'children') return;
    var v = node[k];
    if (v === null || v === undefined) return;
    rec[k] = v;
  });
  rec.childIds = (node.children || []).map(function (c) { return c.id; });
  rec.courseId = cid;
  return _psStableJson(rec);
}

/* A NODE OF ANY SIZE (2026-10-16, production: "Passed" on Program Språk's re-exam refused with "value too large", the
   exam's record 10.6 KB against the store's 8 KB per value): a record that does not fit is stored in parts
   (entity_registry.js erSplitValue), PNODE:<COURSE>:<id>#i. Ids are slugs, so "#" never occurs in one. The parts sit
   under the course's node prefix, so the save's stale-key removal, passport_delete, the course teardown and
   integrityScan cover them unchanged; a part has no `id`, so the tree is built from records only. */
function _psStoreNode(out, key, text, cid) {
  var m = erSplitValue(key, text, { courseId: cid });
  Object.keys(m).forEach(function (k) { out[k] = m[k]; });
}
/* The node record at `key`, joined from its parts when it was split; null when a part is missing or unreadable. */
function _psReadNode(all, key) {
  return _psParse(erJoinValue(function (k) { return all[k]; }, key));
}

/* The whole passport as the key → value map the store holds for it (the head excluded). */
function passportSerialize(root, courseId) {
  var cid = _psCourse(courseId);
  var out = {};
  _psEachNode(root, function (n) { _psStoreNode(out, _psNodeKey(cid, n.id), _psCompact(n, cid), cid); });
  return out;
}

var _PS_NODE_DEFAULTS = {
  parentId: null, origin: null, required: true, attempts: null, estimate: null, state: null, dueBy: null,
  dueBySource: null, linkedTaskId: null, aiPolicy: null, source: null, refinedFrom: null
};

/* Rebuild the tree of one course from a key → value map (a getProperties() result). Pure. Nodes the head cannot
   reach are reported as `orphans`; child ids with no record as `missing`. Neither stops the load: there is always
   something to show. */
function passportAssemble(all, courseId) {
  var cid = _psCourse(courseId);
  var head = _psParse(all[_psHeadKey(cid)]);
  if (!head || !head.rootId) return { root: null, head: null, orphans: [], missing: [], bytes: 0 };
  var prefix = PASSPORT_NODE_PREFIX + cid + ':';
  var recs = {};
  var bytes = _psBytes(_psHeadKey(cid)) + _psBytes(all[_psHeadKey(cid)]);
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(prefix) !== 0) return;
    bytes += _psBytes(k) + _psBytes(all[k]);
    if (k.indexOf('#', prefix.length) >= 0) return;   // a part of a split record: read with its record
    var r = _psReadNode(all, k);
    if (r && r.id) recs[r.id] = r;
  });
  var seen = {}, missing = [];
  var root = _psBuild(recs, seen, missing, head.rootId);
  var orphans = Object.keys(recs).filter(function (id) { return !seen[id]; });
  return { root: root, head: head, orphans: orphans, missing: missing, bytes: bytes };
}

/* One node and, recursively, its children, from the parsed records. A record reached twice (a cycle in bad
   data) is built once; a child id with no record goes to `missing`. */
function _psBuild(recs, seen, missing, id) {
  var r = recs[id];
  if (!r) { missing.push(id); return null; }
  if (seen[id]) return null;
  seen[id] = true;
  var n = {};
  Object.keys(_PS_NODE_DEFAULTS).forEach(function (k) { n[k] = _PS_NODE_DEFAULTS[k]; });
  Object.keys(r).forEach(function (k) { if (k !== 'childIds' && k !== 'courseId') n[k] = r[k]; });
  n.children = (r.childIds || []).map(function (cid) { return _psBuild(recs, seen, missing, cid); })
    .filter(function (c) { return c !== null; });
  return n;
}

/* ── the course this passport belongs to ─────────────────────────────────────────────────────── */

/* The course as the app knows it, from any of the three places a course lives: its policy record COURSE:<CODE>
   (what the Courses screen writes, with or without a timetable link), a COURSE_REGISTRY row (register_course), or
   a TimeEdit feed. A timetable link in any of them is admission. */
function _psCourseInfo(all, cid) {
  var reg = _psParse(all['COURSE_REGISTRY']) || {};
  var feeds = _psParse(all['CUSTOM_TIMEEDIT_FEEDS']) || {};
  var pol = _psParse(all['COURSE:' + cid]);
  var row = null, feedUrl = null;
  Object.keys(reg).forEach(function (k) { if (k.toUpperCase() === cid) row = reg[k]; });
  Object.keys(feeds).forEach(function (k) { if (k.toUpperCase() === cid) feedUrl = feeds[k]; });
  var url = (pol && pol.timeEditUrl) || (row && row.timeeditUrl) || feedUrl || null;
  var name = (pol && (pol.alias || pol.name)) || (row && row.name) || cid;
  return { known: !!(pol || row || feedUrl), name: name, timeEditUrl: url };
}

function _psWithEnrollment(root, info) {
  if (root && !root.enrollment && info.timeEditUrl) root.enrollment = { source: 'timeedit', url: info.timeEditUrl };
  return root;
}

/* ── load, save ──────────────────────────────────────────────────────────────────────────────── */

function loadPassport(courseId) {
  var cid = _psCourse(courseId);
  var all = _psProps().getProperties();
  var a = passportAssemble(all, cid);
  _psWithEnrollment(a.root, _psCourseInfo(all, cid));
  a.courseId = cid;
  a.all = all;
  return a;
}

/* ── history (PHIST:<COURSE>:<rev>[:<part>]) ───────────────────────────────────────────────────────
   An entry is { courseId, rev, at, action, label, quiet, gone, parts } and its before-image, JSON, split over `parts`
   records { courseId, rev, part, text } so no value nears the 8 KB limit however much a write touched (a delete, an
   import). `quiet` marks writes the student did not make by hand (focus time, TimeEdit dating); `gone` that the
   write left no passport (a delete). */
function _psHistKey(cid, rev, part) { return PASSPORT_HIST_PREFIX + cid + ':' + rev + (part == null ? '' : ':' + part); }

/* Every entry of a course, newest first, from the one-read map. */
function _psHistEntries(all, cid) {
  var prefix = PASSPORT_HIST_PREFIX + cid + ':';
  var out = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(prefix) !== 0 || k.substring(prefix.length).indexOf(':') >= 0) return;
    var e = _psParse(all[k]);
    if (e && typeof e.rev === 'number') out.push(e);
  });
  return out.sort(function (a, b) { return b.rev - a.rev; });
}

/* The before-image an entry holds, or null when a part is missing. */
function _psHistImage(all, cid, e) {
  var text = '';
  for (var i = 0; i < (e.parts || 0); i++) {
    var part = _psParse(all[_psHistKey(cid, e.rev, i)]);
    if (!part || typeof part.text !== 'string') return null;
    text += part.text;
  }
  return _psParse(text || '{}');
}

/* The highest revision this course has had, passport or history: the next write is one above it. */
function _psLastRev(all, cid) {
  var head = _psParse(all[_psHeadKey(cid)]);
  var h = _psHistEntries(all, cid)[0];
  return Math.max(head && head.rev || 0, h ? h.rev : 0);
}

/* `text` in pieces whose stored record stays under the size limit (bytes, after JSON escaping). */
function _psHistChunks(cid, rev, text) {
  return erChunks(text, function (i, piece) { return JSON.stringify({ courseId: cid, rev: rev, part: i, text: piece }); });
}

/* Stage one history entry into `tx`, and drop the oldest beyond PASSPORT_HIST_KEEP. `meta` { action, label, quiet }. */
function _psHistAdd(tx, all, cid, rev, restore, meta, nowMs, gone) {
  var chunks = _psHistChunks(cid, rev, JSON.stringify(restore));
  chunks.forEach(function (c, i) { tx.set(_psHistKey(cid, rev, i), c); });
  tx.set(_psHistKey(cid, rev), JSON.stringify({ courseId: cid, rev: rev, at: nowMs, action: (meta && meta.action) || null,
    label: (meta && meta.label) || null, quiet: !!(meta && meta.quiet), gone: !!gone, parts: chunks.length }));
  var old = _psHistEntries(all, cid);
  old.slice(PASSPORT_HIST_KEEP - 1).forEach(function (e) {
    tx.remove(_psHistKey(cid, e.rev));
    for (var i = 0; i < (e.parts || 0); i++) tx.remove(_psHistKey(cid, e.rev, i));
  });
}

/* Keep each course's `keep` newest history entries (and their image parts); remove the rest. Returns how many entries
   went. Called by storageGuard (module5a_reflections.js) when the property store is filling. */
function trimPassportHistory(keep) {
  var props = (typeof _props === 'function') ? _props() : PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var courses = {};
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(PASSPORT_HIST_PREFIX) !== 0) return;
    var cid = k.substring(PASSPORT_HIST_PREFIX.length).split(':')[0];
    if (cid) courses[cid] = true;
  });
  var removed = 0;
  Object.keys(courses).forEach(function (cid) {
    _psHistEntries(all, cid).slice(Math.max(0, keep)).forEach(function (e) {
      props.deleteProperty(_psHistKey(cid, e.rev));
      for (var i = 0; i < (e.parts || 0); i++) props.deleteProperty(_psHistKey(cid, e.rev, i));
      removed++;
    });
    // image parts whose entry line is already gone
    var prefix = PASSPORT_HIST_PREFIX + cid + ':';
    var live = {};
    _psHistEntries(props.getProperties(), cid).forEach(function (e) { live[e.rev] = true; });
    Object.keys(all).forEach(function (k) {
      if (k.indexOf(prefix) !== 0) return;
      var rest = k.substring(prefix.length).split(':');
      if (rest.length === 2 && !live[Number(rest[0])]) props.deleteProperty(k);
    });
  });
  return removed;
}

/* Write `root` over what `all` holds for this course: only changed node records, every vanished one removed, the
   head bumped. Returns { ok, rev, restore, touched } or { ok:false, error }. `restore` is the before-image. `meta`
   { action, label, quiet } is the history line. */
function _psSave(cid, root, all, head, nowMs, meta) {
  var want = passportSerialize(root, cid);
  var prefix = PASSPORT_NODE_PREFIX + cid + ':';
  var tx = Tx.begin();
  var restore = {};
  var touched = 0;
  Object.keys(want).forEach(function (k) {
    if (all[k] === want[k]) return;
    tx.set(k, want[k]);
    restore[k] = (k in all) ? all[k] : null;
    touched++;
  });
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(prefix) === 0 && !(k in want)) { tx.remove(k); restore[k] = all[k]; touched++; }
  });
  var rev = Math.max((head && head.rev) || 0, _psLastRev(all, cid)) + 1;
  var hk = _psHeadKey(cid);
  /* THE REQUESTS ALREADY WRITTEN (S11): a client save carries a requestId, kept on the head in the same Tx as the
     change, so a resend of a save that landed (its reply was lost, or the app retried) is answered, not applied again.
     Every write carries the list forward; the last PASSPORT_REQ_KEEP are kept. */
  var reqs = (head && Array.isArray(head.reqs)) ? head.reqs.slice() : [];
  if (meta && meta.requestId) reqs.push({ id: String(meta.requestId), rev: rev });
  var headRec = { courseId: cid, rootId: root.id, rev: rev, updatedAt: nowMs };
  if (reqs.length) headRec.reqs = reqs.slice(-PASSPORT_REQ_KEEP);
  tx.set(hk, JSON.stringify(headRec));
  restore[hk] = (hk in all) ? all[hk] : null;
  _psHistAdd(tx, all, cid, rev, restore, meta, nowMs, false);
  /* In _psMutate `all` was read inside this same lock just before (loadPassport; nothing is written in between), so it
     is the before-image Tx needs: no second read of the whole store (S11, diagnosis C). Other writers read it as before. */
  var res = tx.commit((meta && meta.freshAll === true) ? { before: all } : undefined);
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, rev: rev, restore: restore, touched: touched };
}

/* ── derived view the app draws ──────────────────────────────────────────────────────────────── */

function _psView(root) {
  var derive = _psM('deriveNode');
  return root ? derive(root) : null;
}

var PASSPORT_REQ_KEEP = 30;
/* A client requestId: a short string, or none. */
function _psReqId(params) {
  var id = params && params.requestId;
  return (typeof id === 'string' && id && id.length <= 80) ? id : null;
}

/* The reply to a save that already landed (S11): the passport as it is now, nothing written, and its Undo while that
   save is still the latest revision. */
function _psReplayed(action, cid, loaded, hit) {
  var reply = { status: 'success', action: action, courseId: cid, changed: false, replayed: true, rev: loaded.head.rev,
    passport: loaded.root, view: _psView(loaded.root), extra: null, message: 'Already saved.' };
  if (hit.rev === loaded.head.rev) {
    var e = _psHistEntries(loaded.all, cid).filter(function (x) { return x.rev === hit.rev; })[0];
    var image = e ? _psHistImage(loaded.all, cid, e) : null;
    if (image) reply.undo = { action: 'passport_restore', params: { courseId: cid, restore: image, expectRev: hit.rev } };
  }
  return reply;
}

function _psBusy(action) {
  return { status: 'busy', busy: true, action: action, message: 'Another operation is running; nothing was changed. Try again in a moment.' };
}

/* The one write path: lock, load, one pure op, save, reply with the new tree and its undo. `op(root, nowMs, ctx)`
   returns the model's { ok, root, errors, changed? } plus anything extra to put in the reply (`extra`).
   `params.requestId` (optional, S11): the client's id for this save, the same on every resend; one already written
   is answered with the passport as it is (replayed: true) and changes nothing, so any passport write is safe to retry.
   The lock is waited for up to 25 s: a replan gives way to a waiting save (runNewSchedulingEngine), so this is the
   backstop, not the usual wait. */
function _psMutate(action, params, op, labelOf) {
  var cid = _psCourse(params && params.courseId);
  if (!cid) return { status: 'error', action: action, message: 'courseId is required' };
  var reqId = _psReqId(params);
  /* ONE READ OF THE STORE PER SAVE (S11): loading, the work-graph pass and the task sync each read the whole store
     again (15 whole-store reads in one tick, measured in probe_s11_save_vs_replan). The body runs in one write-through
     snapshot (withReadSnapshot, assignment_state.js), opened INSIDE the lock, so its one read is current and nothing
     else writes while it is open. */
  var body = function () {
    var nowMs = _psNowMs();
    var loaded = loadPassport(cid);
    if (!loaded.root) return { status: 'error', action: action, courseId: cid, message: 'This course has no passport yet (passport_create).' };
    if (reqId && params.dryRun !== true) {
      var hit = ((loaded.head && loaded.head.reqs) || []).filter(function (x) { return x && x.id === reqId; })[0];
      if (hit) return _psReplayed(action, cid, loaded, hit);
    }
    var r = op(loaded.root, nowMs, loaded);
    if (!r.ok) return { status: 'error', action: action, courseId: cid, dryRun: params.dryRun === true, message: r.errors.join('; '), errors: r.errors };
    if (params.dryRun === true) {
      // the tree this WOULD make, and nothing written: the screen previews what the server will do
      return { status: 'preview', action: action, courseId: cid, dryRun: true, passport: r.root, view: _psView(r.root),
        extra: r.extra || null, message: 'PREVIEW, nothing was saved.' };
    }
    if (r.changed === false) {
      return { status: 'success', action: action, courseId: cid, changed: false, rev: loaded.head.rev,
        passport: r.root, view: _psView(r.root), extra: r.extra || null, message: 'Already so; nothing changed.' };
    }
    var meta = { action: action, label: labelOf ? labelOf(loaded.root, r) : null, quiet: action === 'passport_log_focus', requestId: reqId, freshAll: true };
    /* THE WORK GRAPH, IN THE SAME WRITE (W1): a new or changed item is linked to its task, joined to its timetable
       exam, or given a task, in this very revision, so one Undo takes the edit and its consequences back. The task
       writes wait until the passport is saved. (The old name-only auto-link is the fallback if the graph is absent.) */
    var afterSave = null;
    if (action !== 'passport_link_task' && action !== 'passport_log_focus') {
      r.root = JSON.parse(JSON.stringify(r.root));
      if (typeof wgReconcileInWrite === 'function') afterSave = wgReconcileInWrite(cid, r.root, loaded.all);
      else _psAutoLinkInto(r.root, cid, loaded.all);
    }
    var saved = _psSave(cid, r.root, loaded.all, loaded.head, nowMs, meta);
    if (!saved.ok) return { status: 'error', action: action, courseId: cid, message: 'Not saved: ' + saved.error };
    if (afterSave) afterSave();
    _psSyncLinkedTasks(cid, r.root);
    return { status: 'success', action: action, courseId: cid, changed: true, rev: saved.rev,
      passport: r.root, view: _psView(r.root), extra: r.extra || null,
      undo: { action: 'passport_restore', params: { courseId: cid, restore: saved.restore, expectRev: saved.rev } } };
  };
  return withLock(25000, function () {
    return (typeof withReadSnapshot === 'function') ? withReadSnapshot(body) : body();
  }, function () { return _psBusy(action); });
}

/* The name of a node in a tree, quoted, for a history line. */
function _psName(root, id) { var n = _psFindNode(root, id); return '“' + (n ? n.name : id) + '”'; }
var _PS_STEP_WORDS = { registered: 'signed up', sat: 'sat', worked: 'work done', submitted: 'handed in', passed: 'passed',
  failed: 'did not pass', komplettering: 'needs completion', deferred: 'taking the resit instead', missed: 'missed',
  done: 'done', not_started: 'not done', in_progress: 'started', blocked: 'blocked' };
var _PS_FIELD_WORDS = { name: 'renamed', kind: 'type changed', dueBy: 'due date', dueAnchor: 'due date', attemptDate: 'date',
  attemptEnd: 'date', estimateHours: 'hours', required: 'required or optional', enrolled: 'admission', breakdownComplete: 'parts are all of it',
  unknowns: 'open questions', useOfficialDate: 'back to the official date',
  description: 'description', links: 'links', session: 'session', opensAt: 'opens',
  need: 'rank', act: 'what it is', check: 'its check', noun: 'what it is called', chainStep: 'a step of its chain', pass: 'how many it needs' };

/* ── actions ─────────────────────────────────────────────────────────────────────────────────── */

/* get_passports { courseId? }: one course's passport, or every course's. A pure read. */
function handleGetPassports(params) {
  var all = _psProps().getProperties();
  var want = params && params.courseId ? _psCourse(params.courseId) : null;
  var ids = want ? [want] : Object.keys(all).filter(function (k) { return k.indexOf(PASSPORT_PREFIX) === 0; })
    .map(function (k) { return k.substring(PASSPORT_PREFIX.length); });
  var passports = ids.map(function (cid) {
    var a = passportAssemble(all, cid);
    _psWithEnrollment(a.root, _psCourseInfo(all, cid));
    var view = _psView(a.root);
    // Q113: every requirement as one checklist of steps, where it stands, the next required step (the Courses screen)
    var pm = null;
    try { pm = a.root ? _psM('passMap')(a.root, view) : null; } catch (ePm) { pm = null; }
    return { courseId: cid, rev: a.head ? a.head.rev : null, passport: a.root, view: view, passMap: pm,
      bytes: a.bytes, orphans: a.orphans, missing: a.missing };
  }).filter(function (p) { return p.passport !== null; });
  if (want && !passports.length) return { status: 'error', action: 'get_passports', courseId: want, message: 'No passport for ' + want + '.' };
  // Sittings that overlap across courses, so the app can ask "which one will you sit?" (listing every course only:
  // a clash is between courses).
  var clashes = want ? [] : _psM('examClashes')(passports.map(function (p) { return { courseId: p.courseId, root: p.passport }; }));
  return { status: 'success', action: 'get_passports', passports: passports, clashes: clashes };
}

/* THE AI'S DATE NEVER REPLACES A KNOWN ONE, ON A NEW PLAN TOO (Q73). A course set up from its page by the student's AI
   can name work the app already has from Canvas or the timetable, with their dates; the work graph then links them and
   the plan's date used to win (_psSyncLinkedTasks: "the task is due when the passport says"), so an AI misreading the page
   moved a Canvas deadline. Before a new plan is saved or previewed, each item dated from the page that names existing,
   dated work takes that work's date; what the AI claimed is returned (kept) for the preview to say. */
function _psKeepKnownDates(cid, root) {
  var kept = [];
  if (typeof listOpenTaskRecords !== 'function') return kept;
  var tasks = [];
  try {
    tasks = listOpenTaskRecords().filter(function (t) {
      if (!t || /^TASK_|^catchup:/.test(String(t.id)) || t.dueAtAssumed || t.resitUndated || !isFinite(Number(t.dueAtMs))) return false;
      var c = (typeof wgCourseOfTask === 'function') ? wgCourseOfTask(t) : String(t.course || '');
      return String(c).toUpperCase() === cid;
    });
  } catch (e) { return kept; }
  var seen = {};
  tasks.forEach(function (t) {
    var id = _psM('taskMatch')(root, t.title || '', t.kind);
    var n = id && !seen[id] ? _psFindNode(root, id) : null;
    if (!n) return;
    seen[id] = true;
    var a = n.attempts && n.attempts.length ? n.attempts[0] : null;
    var cur = a ? a.date : n.dueBy, src = a ? a.dateSource : n.dueBySource;
    if (!cur || src !== 'slide') return;
    var off = Number(t.dueAtMs);
    if (Math.floor(cur / 60000) === Math.floor(off / 60000)) return;
    kept.push({ id: n.id, name: n.name, keptMs: off, keptFrom: t.kind === 'exam' ? 'timeedit' : 'canvas', aiMs: cur });
    if (a) { a.date = off; a.dateSource = 'task'; } else { n.dueBy = off; n.dueBySource = 'task'; }
  });
  return kept;
}

/* passport_create { courseId, requirements? | payload?, hp?, periodEnd?, enrolled?, dryRun? }: a new passport for a
   course the app knows. Create-only: an existing passport is never overwritten. `requirements` is the flat
   ingestion list; `payload` is what the student pasted from the AI (text or object), read by parseIngestPayload.
   Neither is needed: an empty passport asks for its overview. `dryRun: true` answers with the tree it WOULD
   create, or every reason it cannot, and writes nothing: the paste screen previews exactly what the server does. */
function handlePassportCreate(params) {
  var action = 'passport_create';
  var p = params || {};
  var cid = _psCourse(p.courseId);
  if (!cid) return { status: 'error', action: action, message: 'courseId is required' };
  return withLock(15000, function () {
    var all = _psProps().getProperties();
    if (all[_psHeadKey(cid)] != null) return { status: 'error', action: action, courseId: cid, message: cid + ' already has a passport; edit it instead.' };
    var info = _psCourseInfo(all, cid);
    if (!info.known) return { status: 'error', action: action, courseId: cid, message: cid + ' is not a course yet: register it (or add its TimeEdit feed) first.' };
    var reqs = p.requirements || [];
    var hp = typeof p.hp === 'number' ? p.hp : undefined;
    var parseNotes = [];
    if (p.payload != null) {
      var parsed = _psM('parseIngestPayload')(p.payload);
      if (!parsed.ok) return { status: 'error', action: action, courseId: cid, dryRun: p.dryRun === true, message: parsed.errors.join('; '), errors: parsed.errors };
      reqs = parsed.requirements;
      parseNotes = parsed.notes || [];
      if (hp === undefined && parsed.hp !== null) hp = parsed.hp;
      var unknowns = parsed.unknowns;
      var level = parsed.level;
    }
    var made = _psM('normalizeIngest')(reqs, {
      id: cid, name: p.name || info.name, hp: hp,
      periodEnd: p.periodEnd, timeEditUrl: info.timeEditUrl, enrolled: p.enrolled === true, unknowns: unknowns || [], level: level || []
    }, null);
    if (!made.ok) return { status: 'error', action: action, courseId: cid, dryRun: p.dryRun === true, message: made.errors.join('; '), errors: made.errors };
    var keptKnown = _psKeepKnownDates(cid, made.root);
    // what the answer said that was not taken (Q94): left out and said, never a reason to refuse the rest
    var createNotes = parseNotes.concat(made.notes || []);
    if (p.dryRun === true) {
      return { status: 'preview', action: action, courseId: cid, dryRun: true, passport: made.root, view: _psView(made.root),
        extra: { kept: keptKnown, notes: createNotes },
        message: 'PREVIEW, nothing was saved. ' + made.root.children.length + ' requirement(s) would be created.' };
    }
    // the tasks Work already has for these items, the sittings, and a task for each piece of work (W1): one revision
    var afterSave = (typeof wgReconcileInWrite === 'function') ? wgReconcileInWrite(cid, made.root, all) : (_psAutoLinkInto(made.root, cid, all), null);
    var saved = _psSave(cid, made.root, all, null, _psNowMs(), { action: action,
      label: (p.payload != null ? 'Imported from your AI' : 'Created') + ' (' + made.root.children.length + ' requirement' + (made.root.children.length === 1 ? '' : 's') + ')' });
    if (!saved.ok) return { status: 'error', action: action, courseId: cid, message: 'Not saved: ' + saved.error };
    if (afterSave) afterSave();
    _psSyncLinkedTasks(cid, made.root);
    return { status: 'success', action: action, courseId: cid, changed: true, rev: saved.rev,
      passport: made.root, view: _psView(made.root),
      undo: { action: 'passport_restore', params: { courseId: cid, restore: saved.restore, expectRev: saved.rev } } };
  }, function () { return _psBusy(action); });
}

/* passport_add_node { courseId, parentId, name, kind?, estimateHours?, required?, dueBy?, attemptDate? } */
function handlePassportAddNode(params) {
  var p = params || {};
  return _psMutate('passport_add_node', p, function (root, nowMs) {
    var r = _psM('passportAddNode')(root, p.parentId, {
      name: p.name, kind: p.kind, estimateHours: p.estimateHours, required: p.required, dueBy: p.dueBy, attemptDate: p.attemptDate
    }, nowMs);
    if (r.ok) r.extra = { id: r.id };
    return r;
  }, function (before) { return 'Added “' + p.name + '” to ' + _psName(before, p.parentId); });
}

/* passport_edit_node { courseId, nodeId, fields: { name?, required?, estimateHours?, dueBy?, attemptDate?, … } } */
function handlePassportEditNode(params) {
  var p = params || {};
  return _psMutate('passport_edit_node', p, function (root, nowMs) {
    return _psM('passportEditNode')(root, p.nodeId, p.fields || {}, nowMs);
  }, function (before) {
    var f = p.fields || {};
    if (f.parentId) return 'Moved ' + _psName(before, p.nodeId) + ' under ' + _psName(before, f.parentId);
    if (f.kind) return _psName(before, p.nodeId) + ' is now ' + String(f.kind).replace('_', ' ');
    var words = [];
    Object.keys(f).forEach(function (k) { var w = _PS_FIELD_WORDS[k] || k; if (words.indexOf(w) < 0) words.push(w); });
    return _psName(before, p.nodeId) + ': ' + words.join(', ');
  });
}

/* passport_record_step { courseId, nodeId, step, attempt? , at? }. A node with attempts needs `attempt` (the one
   the student was looking at): it is what makes a double tap harmless. */
function handlePassportRecordStep(params) {
  var p = params || {};
  return _psMutate('passport_record_step', p, function (root, nowMs) {
    var node = _psFindNode(root, p.nodeId);
    var attemptN = p.attempt == null ? null : Number(p.attempt);
    if (node && node.attempts && attemptN === null) {
      return { ok: false, errors: ['attempt is required for "' + p.nodeId + '" (the attempt number the step is for)'] };
    }
    return _psM('passportRecordStep')(root, p.nodeId, p.step, p.at != null ? p.at : nowMs, attemptN, { clear: p.clear === true });
  }, function (before) { return _psName(before, p.nodeId) + ': ' + (p.clear === true ? 'not ' : '') + (_PS_STEP_WORDS[p.step] || p.step); });
}

/* passport_attendance { courseId, nodeId, answer: attended|missed|substitute|excused|unknown, hours? } (Q109): what the
   student says about a moment (passport_model.js passportAttendance). A substitute is planned like any part. */
var _PS_ATTEND_WORDS = { attended: 'you were there', missed: 'missed', substitute: 'missed; its substitute is planned', excused: 'missed, excused', unknown: 'not answered' };
function handlePassportAttendance(params) {
  var p = params || {};
  return _psMutate('passport_attendance', p, function (root, nowMs) {
    var r = _psM('passportAttendance')(root, p.nodeId, p.answer, { hours: p.hours, nowMs: nowMs });
    if (r.ok && r.id) r.extra = { id: r.id };
    return r;
  }, function (before) { return _psName(before, p.nodeId) + ': ' + (_PS_ATTEND_WORDS[p.answer] || p.answer); });
}

/* passport_skip_attempt { courseId, nodeId, attempt, toDate? }: skip the open chance (Q19). The work moves to the next
   chance: `toDate` (the student picked one), else the earliest other exam on the course's calendar after this one, else
   no date yet. The task follows (the passport sync), so today's study for the skipped chance is freed. */
function handlePassportSkipAttempt(params) {
  var p = params || {};
  return _psMutate('passport_skip_attempt', p, function (root, nowMs) {
    var node = _psFindNode(root, p.nodeId);
    if (!node || !node.attempts || !node.attempts.length) return { ok: false, errors: ['"' + p.nodeId + '" has no attempts to skip'] };
    var attemptN = p.attempt == null ? null : Number(p.attempt);
    if (attemptN === null) return { ok: false, errors: ['attempt is required (the attempt number to skip)'] };
    var to = p.toDate != null ? Number(p.toDate) : null;
    if (to === null && typeof _pgUpcoming === 'function') {
      var cur = node.attempts[node.attempts.length - 1];
      var next = _pgUpcoming(_psCourse(p.courseId), node, (typeof listAllTaskRecords === 'function') ? listAllTaskRecords() : [], nowMs, cur && cur.date, true)[0];
      if (next) to = next.dateMs;
    }
    return _psM('passportSkipAttempt')(root, p.nodeId, attemptN, to, nowMs);
  }, function (before) { return _psName(before, p.nodeId) + ': skipped'; });
}

/* passport_log_focus { courseId, nodeId, minutes }: time focused on an item in Focus. */
function handlePassportLogFocus(params) {
  var p = params || {};
  return _psMutate('passport_log_focus', p, function (root) {
    return _psM('passportLogFocus')(root, p.nodeId, Number(p.minutes));
  }, function (before) { return 'Focused ' + Number(p.minutes) + ' min on ' + _psName(before, p.nodeId); });
}

/* passport_apply_patch { courseId, patch, dryRun? }: the AI's JSON, refine (new children), report (ticks) or update
   (the whole state, or one item's part of it, corrected: applyUpdate; `extra.diff` says what changes). The
   model's merge rules decide; nothing in the patch is trusted beyond them. A dry run answers with what it would do
   (for a report, `extra.changes`: each leaf's state before and after) and writes nothing. */
function handlePassportApplyPatch(params) {
  var p = params || {};
  var patch = p.patch;
  if (typeof patch === 'string') {
    // an AI's answer, often with words or a code fence around the JSON
    var txt = patch.replace(/```[a-zA-Z]*/g, ' ');
    var o = txt.indexOf('{'), c = txt.lastIndexOf('}');
    patch = o >= 0 && c > o ? _psParse(txt.substring(o, c + 1)) : null;
    if (!patch) return { status: 'error', action: 'passport_apply_patch', message: 'No JSON object in what was pasted: the answer should be one JSON object.' };
  }
  /* A COURSE WITH NO PLAN YET (Q94): an update of the whole course is its plan. It used to answer "This course has no
     passport yet"; now the course's tree becomes its requirements, read as a new course is (passport_create). */
  var cidP = _psCourse(p.courseId);
  if (patch && patch.type === 'passport_update' && cidP && !loadPassport(cidP).root) {
    var treeP = patch.tree && typeof patch.tree === 'object' ? patch.tree : {};
    var made = handlePassportCreate({ courseId: cidP, dryRun: p.dryRun === true,
      payload: { type: 'passport_ingest', requirements: Array.isArray(treeP.children) ? treeP.children : [], level: patch.level, unknowns: patch.unknowns } });
    if (made && made.status !== 'error') made.message = (made.message || '') + ' (Your AI\u2019s update became the course\u2019s plan.)';
    return made;
  }
  return _psMutate('passport_apply_patch', p, function (root, nowMs) {
    if (patch && patch.type === 'passport_refine') {
      var r = _psM('applyRefine')(root, patch, nowMs);
      // the known dates the AI's would have replaced (Q73): kept, and said in the preview; what was not taken (Q94)
      if (r.ok) r.extra = { addedIds: r.addedIds, kept: r.kept || [], notes: r.notes || [], diff: r.diff || null };
      return r;
    }
    if (patch && patch.type === 'passport_report') {
      var rr = _psM('applyReport')(root, patch);
      if (rr.ok) {
        // what each update changes, in words the preview can show
        rr.extra = { changes: (patch.leafUpdates || []).map(function (u) {
          var n = _psFindNode(root, u.nodeId);
          return { nodeId: u.nodeId, name: n ? n.name : u.nodeId, from: n ? n.state : null, to: u.observedState, note: u.note || null };
        }).filter(function (c) { return c.from !== c.to; }) };
      }
      return rr;
    }
    if (patch && patch.type === 'passport_update') {
      var u = _psM('applyUpdate')(root, patch, nowMs);
      if (u.ok) { u.extra = { diff: u.diff, kept: u.kept || [], notes: u.notes || [] }; if (u.diff.count === 0) u.changed = false; }
      return u;
    }
    return { ok: false, errors: ['patch.type must be "passport_refine", "passport_report" or "passport_update"'] };
  }, function (before, r) {
    if (patch && patch.type === 'passport_update') {
      var d = (r.extra && r.extra.diff) || {};
      var bits = [];
      [['changed', 'changed'], ['added', 'added'], ['moved', 'moved'], ['renamed', 'renamed'], ['removed', 'removed']].forEach(function (x) {
        if (d[x[0]] && d[x[0]].length) bits.push(d[x[0]].length + ' ' + x[1]);
      });
      var at = patch.nodeId && patch.nodeId !== before.id ? ' ' + _psName(before, patch.nodeId) : ' the passport';
      return 'Your AI updated' + at + (bits.length ? ' (' + bits.join(', ') + ')' : '');
    }
    if (patch && patch.type === 'passport_refine') return 'Your AI broke down ' + _psName(before, patch.nodeId) + ' (' + ((r.extra && r.extra.addedIds) || []).length + ' parts)';
    return 'Your AI’s progress report (' + ((r.extra && r.extra.changes) || []).length + ' change(s))';
  });
}

/* passport_remove_node { courseId, nodeId, confirm? }: a PREVIEW unless confirm === true (the boolean). The
   preview names what would go. */
function handlePassportRemoveNode(params) {
  var p = params || {};
  if (p.confirm !== true) {
    var loaded = loadPassport(p.courseId);
    if (!loaded.root) return { status: 'error', action: 'passport_remove_node', message: 'No passport for ' + _psCourse(p.courseId) + '.' };
    var hit = _psFindNode(loaded.root, p.nodeId);
    if (!hit) return { status: 'error', action: 'passport_remove_node', message: 'no node "' + p.nodeId + '"' };
    var names = [];
    _psEachNode(hit, function (n) { names.push(n.name); });
    return { status: 'preview', action: 'passport_remove_node', dryRun: true, courseId: loaded.courseId, nodeId: p.nodeId,
      wouldRemove: names, message: 'PREVIEW, nothing was changed. Removing "' + hit.name + '" removes ' + names.length + ' item(s). Send confirm: true to remove.' };
  }
  return _psMutate('passport_remove_node', p, function (root) {
    return _psM('passportRemoveNode')(root, p.nodeId);
  }, function (before) { return 'Removed ' + _psName(before, p.nodeId); });
}

/* passport_restore { courseId, restore, expectRev }: put back a before-image an earlier write handed out. Refused
   when the passport has moved on (rev differs), or when a key is not this course's, or a value is not one of its
   records. Replies with its own undo. */
function handlePassportRestore(params) {
  var action = 'passport_restore';
  var p = params || {};
  var cid = _psCourse(p.courseId);
  var restore = p.restore;
  if (!cid || !restore || typeof restore !== 'object') return { status: 'error', action: action, message: 'courseId and restore are required' };
  var hk = _psHeadKey(cid);
  var nodePrefix = PASSPORT_NODE_PREFIX + cid + ':';
  var errors = [];
  Object.keys(restore).forEach(function (k) {
    if (k !== hk && k.indexOf(nodePrefix) !== 0) { errors.push('"' + k + '" is not part of ' + cid + '’s passport'); return; }
    var v = restore[k];
    if (v === null) return;
    var rec = typeof v === 'string' ? _psParse(v) : null;
    if (!rec || rec.courseId !== cid) errors.push('"' + k + '" is not a passport record of ' + cid);
  });
  if (errors.length) return { status: 'error', action: action, courseId: cid, message: errors.join('; '), errors: errors };
  return withLock(15000, function () {
    var all = _psProps().getProperties();
    var head = _psParse(all[hk]);
    var rev = head ? head.rev : null;
    if (p.expectRev != null && rev !== p.expectRev) {
      return { status: 'error', action: action, courseId: cid, message: 'The passport changed since; this undo no longer applies. Nothing was changed.' };
    }
    return _psApplyImage(cid, restore, all, action, { action: action, label: 'Undo' });
  }, function () { return _psBusy(action); });
}

/* Put a before-image back (an undo, or a whole stretch of history) as ONE new revision: the head keeps the restored
   tree's root but takes the next revision number, so revisions only go up and a history entry names one moment for
   good. Logged like any write, and replied with its own undo. */
function _psApplyImage(cid, image, all, action, meta) {
  var hk = _psHeadKey(cid);
  var nowMs = _psNowMs();
  var rev = _psLastRev(all, cid) + 1;
  var tx = Tx.begin();
  var back = {};
  Object.keys(image).forEach(function (k) {
    back[k] = (k in all) ? all[k] : null;
    if (image[k] === null) tx.remove(k); else tx.set(k, image[k]);
  });
  var headAfter = (hk in image) ? image[hk] : (all[hk] != null ? all[hk] : null);
  if (headAfter !== null) {
    var h = _psParse(headAfter) || {};
    h.rev = rev; h.updatedAt = nowMs;
    tx.set(hk, JSON.stringify(h));
    if (!(hk in back)) back[hk] = (hk in all) ? all[hk] : null;
  }
  _psHistAdd(tx, all, cid, rev, back, meta, nowMs, headAfter === null);
  var res = tx.commit();
  if (!res.ok) return { status: 'error', action: action, courseId: cid, message: 'Not restored: ' + res.error };
  var loaded = passportAssemble(_psProps().getProperties(), cid);
  if (loaded.root) {
    // the tasks follow the restored tree: an undone item closes the task it made, an undone removal reopens it
    if (typeof wgFollowRestore === 'function') wgFollowRestore(cid, loaded.root);
    _psSyncLinkedTasks(cid, loaded.root);   // an undone deferral lifts the hold it put on the task
  }
  return { status: 'success', action: action, courseId: cid, changed: true, rev: headAfter !== null ? rev : null,
    passport: loaded.root, view: _psView(loaded.root),
    undo: { action: 'passport_restore', params: { courseId: cid, restore: back, expectRev: headAfter !== null ? rev : null } } };
}

/* get_passport_history { courseId }: what changed, newest first, in words. A pure read. `revertible` says whether
   going back to before that change is possible (every later change is still in the history, and nothing wrote the
   passport outside it). */
function handleGetPassportHistory(params) {
  var action = 'get_passport_history';
  var cid = _psCourse(params && params.courseId);
  if (!cid) return { status: 'error', action: action, message: 'courseId is required' };
  var all = _psProps().getProperties();
  var entries = _psHistEntries(all, cid);
  var ok = _psHistInSync(all, cid, entries);
  var chain = ok;
  var out = entries.map(function (e, i) {
    if (i > 0 && entries[i - 1].rev !== e.rev + 1) chain = false;   // a gap: nothing at or before it can be reached
    return { rev: e.rev, at: e.at, action: e.action, label: e.label, quiet: e.quiet, gone: e.gone, revertible: chain };
  });
  return { status: 'success', action: action, courseId: cid, hasPassport: all[_psHeadKey(cid)] != null, entries: out,
    inSync: ok };
}

/* The history describes the passport as it is: its newest entry is the head's revision (or the delete that left none). */
function _psHistInSync(all, cid, entries) {
  var head = _psParse(all[_psHeadKey(cid)]);
  var top = entries[0];
  if (!top) return false;
  return head ? head.rev === top.rev : top.gone === true;
}

/* The image that takes this course back to just before revision `rev`: every later before-image, newest first,
   the older one winning for a key both touched. Or { error }. */
function _psImageBefore(all, cid, rev) {
  var entries = _psHistEntries(all, cid);
  if (!_psHistInSync(all, cid, entries)) return { error: 'The passport changed outside its history; going back is not safe.' };
  var image = {};
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (i > 0 && entries[i - 1].rev !== e.rev + 1) return { error: 'That change is older than the history kept.' };
    var part = _psHistImage(all, cid, e);
    if (!part) return { error: 'A history record of revision ' + e.rev + ' is missing.' };
    Object.keys(part).forEach(function (k) { image[k] = part[k]; });
    if (e.rev === rev) return { image: image, entry: e };
  }
  return { error: 'No change ' + rev + ' in the history of ' + cid + '.' };
}

/* passport_revert { courseId, rev, confirm? }: back to just before change `rev` (and everything after it). A PREVIEW
   unless confirm === true: the tree it would give, and what it undoes. Logged as one new change, so it can itself be
   undone. */
function handlePassportRevert(params) {
  var action = 'passport_revert';
  var p = params || {};
  var cid = _psCourse(p.courseId);
  var rev = Number(p.rev);
  if (!cid || !(rev > 0)) return { status: 'error', action: action, message: 'courseId and rev are required' };
  var compute = function (all) {
    var got = _psImageBefore(all, cid, rev);
    if (got.error) return got;
    var undone = _psHistEntries(all, cid).filter(function (e) { return e.rev >= rev; }).map(function (e) { return e.label || e.action; });
    // the tree the image gives: the store as it is, with the image laid over it
    var sim = {};
    Object.keys(all).forEach(function (k) { sim[k] = all[k]; });
    Object.keys(got.image).forEach(function (k) { if (got.image[k] === null) delete sim[k]; else sim[k] = got.image[k]; });
    return { image: got.image, entry: got.entry, undone: undone, root: passportAssemble(sim, cid).root };
  };
  if (p.confirm !== true) {
    var pre = compute(_psProps().getProperties());
    if (pre.error) return { status: 'error', action: action, courseId: cid, message: pre.error };
    return { status: 'preview', action: action, courseId: cid, dryRun: true, passport: pre.root, view: _psView(pre.root), undoes: pre.undone,
      message: 'PREVIEW, nothing was changed. Going back undoes ' + pre.undone.length + ' change(s). Send confirm: true to go back.' };
  }
  return withLock(15000, function () {
    var all = _psProps().getProperties();
    var c = compute(all);
    if (c.error) return { status: 'error', action: action, courseId: cid, message: c.error };
    var r = _psApplyImage(cid, c.image, all, action, { action: action, label: 'Went back to before: ' + (c.entry.label || c.entry.action) });
    if (r.status === 'success') r.undoes = c.undone;
    return r;
  }, function () { return _psBusy(action); });
}

/* passport_delete { courseId, confirm? }: the whole passport goes (to start over); its history stays, so it can be
   brought back from there, and the reply's Undo brings it back at once. A PREVIEW unless confirm === true. */
function handlePassportDelete(params) {
  var action = 'passport_delete';
  var p = params || {};
  var cid = _psCourse(p.courseId);
  if (!cid) return { status: 'error', action: action, message: 'courseId is required' };
  var keysOf = function (all) {
    var prefix = PASSPORT_NODE_PREFIX + cid + ':';
    return Object.keys(all).filter(function (k) { return k === _psHeadKey(cid) || k.indexOf(prefix) === 0; });
  };
  if (p.confirm !== true) {
    var all0 = _psProps().getProperties();
    if (all0[_psHeadKey(cid)] == null) return { status: 'error', action: action, courseId: cid, message: 'No passport for ' + cid + '.' };
    var n = keysOf(all0).length - 1;
    return { status: 'preview', action: action, courseId: cid, dryRun: true, wouldRemoveNodes: n,
      message: 'PREVIEW, nothing was changed. Deleting removes the passport of ' + cid + ' (' + n + ' item(s)); its history stays. Send confirm: true to delete.' };
  }
  return withLock(15000, function () {
    var all = _psProps().getProperties();
    if (all[_psHeadKey(cid)] == null) return { status: 'error', action: action, courseId: cid, message: 'No passport for ' + cid + '.' };
    var image = {};
    keysOf(all).forEach(function (k) { image[k] = null; });
    return _psApplyImage(cid, image, all, action, { action: action, label: 'Deleted the passport' });
  }, function () { return _psBusy(action); });
}

/* ── TimeEdit and the planner (Phase 5) ──────────────────────────────────────────────────────────
   The feed dates exams; the passport knows which exam is which attempt and what the student chose; the planner plans
   TASK records. Three small bridges, each a no-op for a course with no passport:

   passportLinkExamSitting (called by the TimeEdit sync for every upcoming exam sitting, first or resit): dates the
     passport attempt it belongs to (dateSource "timeedit", its end, the feed's UID). An attempt already linked to
     that UID follows it when the exam moves. Otherwise a resit fills the ONE attempt waiting for a date, and a first
     sitting the ONE open first attempt not yet linked; with none or several, nothing is guessed (the passport asks).
   passportLinkExamTask (called when the sync writes the exam's TASK): remembers that task as the exam's work.
   _psSyncLinkedTasks (after every passport write): the passport's decision reaches the task. A resit with a date
     moves the task's deadline to it (movedDue, which the sync then leaves alone); a resit with no date holds the task
     (the engine skips it rather than pacing it "as soon as possible"); a passed exam completes it. The work itself
     (hours, chunks) is not touched: taking the resit changes when, not how much. */
function _psFeedExamNodes(root) {
  var out = [];
  _psEachNode(root, function (n) {
    var tpl = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined' ? PASSPORT_KIND_TEMPLATES : require('./rules.js').PASSPORT_KIND_TEMPLATES)[n.kind];
    if (tpl && tpl.feedExam && n.attempts && n.attempts.length) out.push(n);
  });
  return out;
}
var _PS_CLOSED = { passed: 1, failed: 1, komplettering: 1, deferred: 1, missed: 1 };

/* ROOT A (2026-10-01, the AI exam): a passport attempt is matched to a timetable sitting by its UID, and the match was never
   checked again. AI's exam was matched to "Examination" (a workshop, 19 Oct) on the first sync; when that entry stopped
   being an exam the attempt kept its UID and date, so the real exam (26 Oct) could never take the attempt and every later
   step built on the workshop. Called by the sync after it has seen the whole feed: an open attempt tied to an entry of THIS
   feed that is not an exam sitting now lets go of it (its UID, and its date when the timetable gave it), and the sync then
   links the course's real sittings again. Returns how many attempts were released. */
function passportReleaseStaleSittings(courseTag, examUids, feedUids) {
  var cid = _psCourse(courseTag);
  if (!cid || !examUids || !feedUids) return 0;
  return withLock(15000, function () {
    var loaded = loadPassport(cid);
    if (!loaded.root) return 0;
    var root = JSON.parse(JSON.stringify(loaded.root));
    var released = 0;
    _psFeedExamNodes(root).forEach(function (node) {
      node.attempts.forEach(function (a) {
        if (_PS_CLOSED[a.state] || !a.sourceUid || !feedUids[a.sourceUid] || examUids[a.sourceUid]) return;
        delete a.sourceUid;
        if (a.dateSource === 'timeedit') { a.date = null; delete a.dateEnd; a.dateSource = null; }
        released++;
      });
    });
    if (!released) return 0;
    var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'timeedit', label: 'A timetable entry that is not an exam no longer dates an exam', quiet: true });
    if (!saved.ok) return 0;
    _psSyncLinkedTasks(cid, root);
    return released;
  }, function () { return 0; });
}

/* Keeps a timetable re-sitting on the course's ONE feed exam (with more than one, which exam it is for is not guessed). */
function _psRecordLaterSitting(cid, loaded, root, nodes, ev) {
  if (nodes.length !== 1 || !ev.uid) return null;
  var n = nodes[0];
  var list = (n.laterSittings || []).filter(function (x) { return x && x.uid !== ev.uid; });
  var entry = { uid: ev.uid, dateMs: ev.startMs, endMs: ev.endMs || null, title: String(ev.title || '').replace(/^\s*[^·]{1,24}\s·\s+/, '') };
  var same = (n.laterSittings || []).some(function (x) { return x && x.uid === ev.uid && x.dateMs === entry.dateMs && x.endMs === entry.endMs; });
  if (same) return n.id;
  list.push(entry);
  n.laterSittings = list;
  var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'timeedit', label: 'TimeEdit listed a re-sitting of “' + n.name + '”', quiet: true });
  return saved.ok ? n.id : null;
}

function passportLinkExamSitting(courseTag, ev) {
  var cid = _psCourse(courseTag);
  if (!cid || !ev || typeof ev.startMs !== 'number') return null;
  return withLock(15000, function () {
    var loaded = loadPassport(cid);
    if (!loaded.root) return null;
    var root = JSON.parse(JSON.stringify(loaded.root));
    var nodes = _psFeedExamNodes(root);
    var target = null, attempt = null;
    if (ev.uid) {
      nodes.forEach(function (n) { n.attempts.forEach(function (a) { if (a.sourceUid === ev.uid) { target = n; attempt = a; } }); });
    }
    if (!target) {
      var cands = nodes.filter(function (n) {
        var a = n.attempts[n.attempts.length - 1];
        if (_PS_CLOSED[a.state] || a.sourceUid) return false;
        return ev.resit ? (a.n >= 2 && !a.date) : (a.n === 1);
      });
      if (cands.length !== 1) {
        /* A RE-SITTING NOBODY IS WAITING FOR (2026-09-30, the student: "if you read TimeEdit re-examination, it only gets
           recorded as a re-examination, 2nd attempt, and does not schedule time blocks"). The exam has no second attempt
           yet, so the sitting is kept on it as a later chance (node.laterSittings: shown in the exam's chances, "aim for
           this one"); no task is made, so nothing is planned for it. When an attempt is waiting for a date, the branch
           above fills it and this entry is dropped. */
        if (ev.resit) return _psRecordLaterSitting(cid, loaded, root, nodes, ev);
        return null;   // a first sitting: none, or ambiguous, nothing is guessed
      }
      target = cands[0]; attempt = target.attempts[target.attempts.length - 1];
    }
    /* THE STUDENT'S OWN DATE WINS (Q74): the timetable's sitting is kept beside it, never written over it */
    if (attempt.date && attempt.dateSource === 'user') {
      if (ev.uid && !attempt.sourceUid) attempt.sourceUid = ev.uid;
      var offT = attempt.date === ev.startMs ? null : { source: 'timeedit', ms: ev.startMs };
      if (offT && ev.endMs) offT.endMs = ev.endMs;
      if (JSON.stringify(attempt.officialDate || null) === JSON.stringify(offT)) return target.id;
      if (offT) attempt.officialDate = offT; else delete attempt.officialDate;
      var savedT = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'timeedit', label: 'The timetable says another date for “' + target.name + '” (yours is kept)', quiet: true });
      return savedT.ok ? target.id : null;
    }
    if (attempt.date === ev.startMs && attempt.dateEnd === (ev.endMs || null) && attempt.dateSource === 'timeedit' && attempt.sourceUid === (ev.uid || attempt.sourceUid)) return target.id;
    attempt.date = ev.startMs;
    attempt.dateEnd = ev.endMs || null;
    attempt.dateSource = 'timeedit';
    if (ev.uid) attempt.sourceUid = ev.uid;
    if (target.laterSittings && ev.uid) target.laterSittings = target.laterSittings.filter(function (x) { return x && x.uid !== ev.uid; });
    var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'timeedit', label: 'TimeEdit dated “' + target.name + '”', quiet: true });
    if (!saved.ok) return null;
    _psSyncLinkedTasks(cid, root);
    return target.id;
  }, function () { return null; });
}

function passportLinkExamTask(courseTag, taskId, priorTaskId, startMs) {
  var cid = _psCourse(courseTag);
  if (!cid || !taskId) return null;
  return withLock(15000, function () {
    var loaded = loadPassport(cid);
    if (!loaded.root) return null;
    var root = JSON.parse(JSON.stringify(loaded.root));
    /* ONLY A TASK OF THIS COURSE (2026-10-01, production): AI's exam was linked to PRESTANDA's re-exam. Both courses have a
       "Digital omtentamen Inspera" on 11 Dec; a timetable mix-up re-id'd one into the other, and the link followed the
       prior id across courses. Progress then found no AI task behind the exam and said "0% ready". */
    var linkTask = (typeof getTaskRecord === 'function') ? getTaskRecord(taskId) : null;
    if (linkTask && linkTask.course && _psCourse(linkTask.course) !== cid) return null;
    var hit = null;
    _psFeedExamNodes(root).forEach(function (n) {
      if (n.linkedTaskId === taskId || (priorTaskId && n.linkedTaskId === priorTaskId)) hit = n;
    });
    if (!hit) {
      var byDate = _psFeedExamNodes(root).filter(function (n) {
        return n.attempts.some(function (a) { return a.n === 1 && a.date === startMs && a.dateSource === 'timeedit'; });
      });
      if (byDate.length === 1) hit = byDate[0];
    }
    if (!hit || hit.linkedTaskId === taskId) { if (hit) _psSyncLinkedTasks(cid, root); return hit ? hit.id : null; }
    hit.linkedTaskId = taskId;
    var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'timeedit', label: '“' + hit.name + '” linked to its planner task', quiet: true });
    if (!saved.ok) return null;
    _psSyncLinkedTasks(cid, root);
    return hit.id;
  }, function () { return null; });
}

/* passportUnplanTask (delete_task, restore_task): the student deleted the task behind a passport item, so the item is
   marked `unplanned` and keeps no task. 2026-09-28, the student: "I delete those assignments and they refuse to go":
   the work graph gives every item that needs work exactly one task, so a deleted task was made again on the next
   passport write. The item stays in the passport (it is still a requirement of the course, with its attempts); it
   just has no planned work until the student asks for it (Plan it, or an Undo of the delete: `planned` true brings
   the link back). Returns the node id, or null when no item was linked to the task. */
function passportUnplanTask(courseTag, taskId, planned, newTaskId) {
  var cid = _psCourse(courseTag);
  if (!cid || !taskId) return null;
  return withLock(15000, function () {
    var loaded = loadPassport(cid);
    if (!loaded.root) return null;
    var root = JSON.parse(JSON.stringify(loaded.root));
    var hit = null;
    _psEachNode(root, function (n) {
      if (planned ? n.unplannedTaskId === taskId : n.linkedTaskId === taskId) hit = n;
    });
    if (!hit) return null;
    if (planned) { hit.linkedTaskId = newTaskId || taskId; delete hit.unplanned; delete hit.unplannedTaskId; }
    else { hit.unplanned = true; hit.unplannedTaskId = taskId; hit.linkedTaskId = null; }
    var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: planned ? 'plan' : 'unplan',
      label: '“' + hit.name + '” ' + (planned ? 'planned again' : 'not planned (its task was deleted)') });
    if (!saved.ok) return null;
    return hit.id;
  }, function () { return null; });
}

/* passportLinkCanvasDeadline (called by the Canvas sync for every deadline it reads): a Canvas deadline whose title
   names exactly one passport item that is handed in (deadlineMatch) dates that item's open attempt, and remembers the
   Canvas uid so a moved deadline follows. Never over a date the student set; never onto a chance already closed
   (a missed Lab 1's old deadline does not become its next chance's). Returns the node id it dated, or null. */
function passportLinkCanvasDeadline(courseTag, ev) {
  var cid = _psCourse(courseTag);
  if (!cid || !ev || typeof ev.dueMs !== 'number' || !ev.title) return null;
  return withLock(15000, function () {
    var loaded = loadPassport(cid);
    if (!loaded.root) return null;
    var root = JSON.parse(JSON.stringify(loaded.root));
    var target = null, attempt = null;
    if (ev.uid) _psEachNode(root, function (n) { (n.attempts || []).forEach(function (a) { if (a.sourceUid === ev.uid) { target = n; attempt = a; } }); });
    if (attempt && _PS_CLOSED[attempt.state]) return null;          // that chance is over; its deadline stays history
    if (!target) {
      var id = _psM('deadlineMatch')(root, ev.title);
      target = id ? _psFindNode(root, id) : null;
      if (!target || !target.attempts || !target.attempts.length) return null;
      attempt = target.attempts[target.attempts.length - 1];
      if (_PS_CLOSED[attempt.state] || attempt.sourceUid) return null;
    }
    /* THE STUDENT'S OWN DATE WINS (Q74), linked or not: it stays, and Canvas's is kept beside it to show ("Canvas says
       ..."). The uid branch above had no such guard: a date the student set was written back to Canvas's on the next
       sync of the same entry. */
    if (attempt.date && attempt.dateSource === 'user') {
      if (ev.uid && !attempt.sourceUid) attempt.sourceUid = ev.uid;
      var offC = attempt.date === ev.dueMs ? null : { source: 'canvas', ms: ev.dueMs };
      var sameC = JSON.stringify(attempt.officialDate || null) === JSON.stringify(offC);
      if (sameC) return target.id;
      if (offC) attempt.officialDate = offC; else delete attempt.officialDate;
      var savedC = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'canvas', label: 'Canvas says another date for “' + target.name + '” (yours is kept)', quiet: true });
      return savedC.ok ? target.id : null;
    }
    if (attempt.date === ev.dueMs && attempt.dateSource === 'canvas') return target.id;
    attempt.date = ev.dueMs;
    attempt.dateSource = 'canvas';
    if (ev.uid) attempt.sourceUid = ev.uid;
    var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'canvas', label: 'Canvas dated “' + target.name + '”', quiet: true });
    if (!saved.ok) return null;
    _psSyncLinkedTasks(cid, root);
    return target.id;
  }, function () { return null; });
}

/* A node's hours when they are a real estimate, else null (a placeholder: HP nominal or the coarse guess). */
function _psRealHours(node, view) {
  // the student's or the lecturer's own (quoted) number; a top-level AI guess never sets an exam's planned work
  var REAL = { lecturer: 1, user: 1, harness: 1 };
  if (!node.children || !node.children.length) return node.estimate && REAL[node.estimate.source] ? (view ? view.hours : node.estimate.hours) : null;
  if (!view) return null;
  // broken down: complete, its parts are the work; partial, the rest is only known if the estimate it replaces was
  // real. Partial over a placeholder says nothing yet (one chapter listed must not make a 20 h exam task 4 h).
  if ((view.unbrokenHours || 0) > 0.05 && !(node.refinedFrom && REAL[node.refinedFrom.source])) return null;
  return view.hours;
}

/* EVERY HOUR IN ONE TASK (Q97): the hours of the parts under a node that have a task of their own (a step planned on its
   own, a part linked to a task that names it), nearest first, so the node's own task does not count them a second time.
   Before Q97 an assignment nested in an exam was counted in both tasks. */
function _psCarved(n, viewById) {
  var out = { hours: 0, doneHours: 0, unbrokenHours: 0, ids: [] };
  var walk = function (x) {
    (x.children || []).forEach(function (c) {
      var vc = viewById[c.id];
      if (c.linkedTaskId && c.linkedTaskId !== n.linkedTaskId && vc) {
        out.hours += Number(vc.hours) || 0; out.doneHours += Number(vc.doneHours) || 0; out.unbrokenHours += Number(vc.unbrokenHours) || 0;
        out.ids.push(c.id);
      } else walk(c);
    });
  };
  walk(n);
  return out;
}

function _psSyncLinkedTasks(cid, root) {
  if (typeof getTaskRecord !== 'function' || typeof upsertTaskRecord !== 'function') return;
  var view = _psView(root);
  var viewById = {};
  _psEachNode(view, function (v) { viewById[v.id] = v; });
  // who plans what (Q97): a step's window, optional work, the task each hour is counted in
  var units = _psM('planUnits')(root, view);
  var ids = _psM('requirementIdentity')(root);
  var reqOf = {};
  (root.children || []).forEach(function (r0) { _psEachNode(r0, function (x) { reqOf[x.id] = r0; }); });
  var nowSync = _psNowMs();
  var feedExam = {};
  _psFeedExamNodes(root).forEach(function (n) { feedExam[n.id] = true; });
  var inherited = {};
  var stepRank = _psM('stepFacts')(root);   // Q118: every step's rank, carried to its task (the planner orders by it)
  var stations = _psM('routeStations')(root);   // Q110: a part is due at the next station on its route
  var walk = function (n, dl) {
    var here = _psM('routeDeadline')(n, dl, stations);
    inherited[n.id] = here;
    (n.children || []).forEach(function (c) { walk(c, here); });
  };
  walk(root, null);
  _psEachNode(root, function (n) {
    if (!n.linkedTaskId || n.kind === 'course') return;
    var task = getTaskRecord(n.linkedTaskId);
    if (!task) return;
    var v = viewById[n.id];
    var cur = task.passport || {};
    var facet = { courseId: cid, nodeId: n.id, hold: false, movedDue: false, completedByPassport: cur.completedByPassport === true };
    var patch = {};
    var unit = units[n.id] || {};
    var carved = _psCarved(n, viewById);
    var a = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
    /* HANDED IN IS DONE FOR THE PLAN (Q90, 2026-10-06, production: Matris assignments 1 and 2 handed in at 23:31 and 23:41;
       the task had been closed by its ticked checklist, the hand-in turned the item to "waiting for the result", and this
       sync, seeing "not done", opened both tasks again: the planner gave the day after to work already handed in). The
       requirement waits for its result (progress.js _pgStage, the rule Progress and Work's "Waiting for results" use);
       its work is finished. A completion asked for (komplettering) is not waiting, so the task opens again for it. */
    var waitsForResult = typeof _pgStage === 'function' && _pgStage(n, v) === 'waiting_result';
    if ((v && v.state === 'done') || waitsForResult) {
      if (!task.completed) { patch.completed = true; patch.completedAt = new Date(_psNowMs()).toISOString(); facet.completedByPassport = true; }
    } else {
      // ticked done here, then undone here: the task opens again (one the student closed in Work stays closed)
      if (task.completed && cur.completedByPassport) { patch.completed = false; patch.completedAt = null; }
      facet.completedByPassport = false;
      if (feedExam[n.id]) {
        if (a.n >= 2 && !_PS_CLOSED[a.state]) {
          if (a.date) {
            facet.movedDue = true; if (task.dueAtMs !== a.date) patch.dueAtMs = a.date;
            // the re-exam is dated: back to being an exam with a sitting to run up to
            if (task.resitUndated) { patch.resitUndated = false; patch.dueAtAssumed = false; }
          } else {
            /* THE RE-EXAM HAS NO DATE YET (Q18, the student: "when I choose one in a conflict, the other should automatically be
               scheduled for re-examination, with the remaining portions carried over"). It used to be on HOLD: nothing was
               planned until a date appeared. Now what is left of it is undated study work: planned in the time nothing
               dated needs (class 2, little by little), and it becomes the exam again the day the re-exam has a date. */
            if (!task.resitUndated || task.dueAtAssumed !== true) { patch.resitUndated = true; patch.dueAtAssumed = true; }
          }
        } else if (a.dateSource === 'user' && a.date) {
          // the student's own date for the sitting (Q74): the work is due then, whatever the timetable says
          facet.movedDue = true; if (task.dueAtMs !== a.date) patch.dueAtMs = a.date;
          if (task.resitUndated) { patch.resitUndated = false; patch.dueAtAssumed = false; }
        } else if (cur.movedDue && n.attempts[0].date) {
          patch.dueAtMs = n.attempts[0].date;   // back to the first sitting (an undone deferral)
          if (task.resitUndated) { patch.resitUndated = false; patch.dueAtAssumed = false; }
        } else if (task.resitUndated && a.n < 2) {
          patch.resitUndated = false; patch.dueAtAssumed = false;
        }
      } else {
        /* Any other item: the task is due when the passport says (its own date, or the one it inherits), and waits
           while the passport waits for a date (a missed lab's next chance). */
        var dl = inherited[n.id];
        if (dl && dl.awaitingDate) {
          /* MISSED, NEXT CHANCE NOT DATED YET (W2, the student's decision): not a hold. The work is planned as soon as
             possible, as overdue since the chance that was missed, until it is done or dropped. */
          var missed = null;
          (n.attempts || []).forEach(function (x) { if (x && x.date && _PS_CLOSED[x.state]) missed = x; });
          var lastClosed = n.attempts && n.attempts.length > 1 ? n.attempts[n.attempts.length - 2] : null;
          if (lastClosed && lastClosed.state === 'deferred') {
            /* SKIPPED ON PURPOSE (Q19): not overdue and not urgent. Undated study work, in the time nothing dated needs,
               until the next chance has a date. */
            if (!task.resitUndated || task.dueAtAssumed !== true) { patch.resitUndated = true; patch.dueAtAssumed = true; }
          } else {
            if (missed && task.dueAtMs !== missed.date) { patch.dueAtMs = missed.date; facet.movedDue = true; }
            else if (missed) facet.movedDue = true;
            if (task.dueAtAssumed) patch.dueAtAssumed = false;
            if (task.resitUndated) patch.resitUndated = false;
          }
        } else if (dl && dl.at != null && !dl.implied) {
          facet.movedDue = true;
          if (task.dueAtMs !== dl.at) patch.dueAtMs = dl.at;
          // due at the next station on its route (Q110): which one, so every screen can say "for the workshop"
          if (dl.station) facet.station = dl.station;
          if (task.dueAtAssumed) patch.dueAtAssumed = false;
          if (task.resitUndated) patch.resitUndated = false;
        }
      }
    }
    /* HOURS. An item's work is the passport's estimate once it is a real one (the lecturer's, the student's, the
       AI's, or the sum of a breakdown), never the HP placeholder, which counts lectures and is padded on purpose.
       Once the student changes the task's hours themselves, theirs win: the passport stops setting them. */
    facet.syncedHours = cur.syncedHours != null ? cur.syncedHours : null;
    /* a 0 the task store cannot hold (it keeps a task's last hours, or 5) is not the student's number (Q107: both
       assignments' "The rest of" kept 5 h of nothing, read as the student's own, for good) */
    facet.hoursByStudent = cur.syncedHours !== 0 && (cur.hoursByStudent === true || (cur.syncedHours != null && Number(task.estHours) !== cur.syncedHours));
    var real = _psRealHours(n, v);
    if (real !== null && carved.hours > 0) real = Math.max(0, real - carved.hours);   // its steps are planned on their own (Q97)
    /* ALL ITS WORK IS IN ITS STEPS (Q107): what is left of it is the hand-in, a moment and not hours. Nothing is planned
       for it (hold, as the planner reads it) and the screens draw it as the hand-in (handIn). */
    var onlyHandIn = real !== null && real <= 0.01 && carved.hours > 0 && !facet.hoursByStudent;
    if (onlyHandIn) { facet.hold = true; facet.handIn = true; }
    /* THE EXAM'S LENGTH IS NOT ITS STUDY TIME (W1, 2026-09-27). Matris's exam item carried "4 h (lecturer)" -- the
       sitting, 13:00-17:00 -- and linking it to its timetable task would have cut the exam's planned study from 20 h
       to 4 h. For an exam item with no breakdown, an estimate equal to its sitting's length (within 15 minutes) is read
       as the length; the student's own number always counts. */
    if (real !== null && feedExam[n.id] && !(n.children && n.children.length) && !(n.estimate && n.estimate.source === 'user')) {
      var sitH = (typeof _wgSittingHours === 'function') ? _wgSittingHours(n.linkedTaskId) : null;
      if (sitH && Math.abs(real - sitH) <= 0.25) real = null;
    }
    if (!facet.hoursByStudent && !onlyHandIn && real !== null && Math.abs(real - Number(task.estHours)) > 0.05 && !patch.completed) {
      patch.estHours = Math.round(real * 10) / 10;
      patch.totalChunks = _psChunksFor(task, patch.estHours) || task.totalChunks;
      facet.syncedHours = patch.estHours;
    }
    /* THE CHECKLIST (the student 2026-09-28: "the ticked off tasks tell us how much the student actually does and
       how much is left, and that is dynamic as well, if the checklist changes"). The item's hours, its ticked hours
       and its hours not broken into parts yet ride on the task, and the task's work done is derived from them with
       its time studied (taskProgressFraction, assignment_state.js: ticks where there are parts, time only for the
       unbroken rest). A tick, an added part or a re-estimate moves the plan through this one definition. */
    facet.byChecklist = !!(n.children && n.children.length) && !!v && v.hours - carved.hours > 0;
    // the requirement's identity, for every screen that shows the task (passport_model.js requirementIdentity)
    facet.label = (v && v.label) || null;
    /* A STEP (Q97): its task is the step of its requirement ("Assignment 3 · Before the workshop"), due on its own date,
       never before it opens; the item it belongs to is named for the screens that group it */
    var req0 = reqOf[n.id] && reqOf[n.id].id !== n.id ? reqOf[n.id] : null;
    if (req0) {
      var reqLabel = (ids[req0.id] && ids[req0.id].label) || req0.name;
      facet.item = { nodeId: req0.id, label: reqLabel };
      if (!facet.label) facet.label = reqLabel + ' · ' + n.name;
    }
    if (unit.step) facet.step = true;
    facet.kind = n.kind;   // what the part is (Q110: its Work filter follows it, rules.js PASSPORT_PART_WORK_KIND)
    // its rank (Q118: on the same date required work is placed before expected; the fit options name expected first)
    facet.need = stepRank[n.id] ? stepRank[n.id].need : null;
    /* what it waits for and is not checked yet (Q118: "first: Declare and post your option"); a checked gate holds nothing */
    var waits = (n.afterIds || []).map(function (aid) { return _psFindNode(root, aid); })
      .filter(function (x) {
        if (!x || (viewById[x.id] && viewById[x.id].state === 'done')) return false;
        // a gate with a time is its "opens" already; only one with none (declare, sign up) is said as "first"
        var dlx = _psM('ownDeadline')(x);
        return !(x.session && x.session.startMs) && !(dlx && dlx.at != null && !dlx.implied);
      }).map(function (x) { return x.name; });
    if (waits.length) facet.waitsFor = waits;
    var opensAt = unit.opens && unit.opens > nowSync ? unit.opens : null;
    if ((Number(task.notBeforeMs) || null) !== opensAt) patch.notBeforeMs = opensAt;
    // optional work is not planned (the student can still focus on it, or make it required)
    if ((task.optional === true) !== !!unit.optional) patch.optional = !!unit.optional;
    if (carved.ids.length) facet.carved = carved.ids.length;
    // the task's own title under the label when it says more (the same rule as the passport's subtitle)
    facet.detail = facet.label ? _psM('requirementDetailOf')(task.title, facet.label) : null;
    /* the earlier hand-ins of this kind under the same parent that are not done, by their tasks (scheduling_engine.js
       _markSequence: the passport's own order, not a name) */
    var parentN = n.parentId ? _psFindNode(root, n.parentId) : null;
    var afterIds = [];
    if (parentN) {
      for (var si = 0; si < parentN.children.length && parentN.children[si].id !== n.id; si++) {
        var sib = parentN.children[si];
        /* a completion (komplettering) or a retake of the earlier one does not hold the next back (2026-10-01, the student:
           "it is fine to start on an assignment while the other is being worked on, especially if it is a komplettering") */
        var sibA = sib.attempts && sib.attempts.length ? sib.attempts[sib.attempts.length - 1] : null;
        var sibRedo = !!sibA && (sibA.n > 1 || sibA.state === 'komplettering');
        if (sib.kind === n.kind && sib.linkedTaskId && sib.required !== false && !sibRedo && !(viewById[sib.id] && viewById[sib.id].state === 'done')) afterIds.push(sib.linkedTaskId);
      }
    }
    // what it was told to come after (Q97): the tasks those items are counted in, waited for while they are open
    (n.afterIds || []).forEach(function (aid) {
      var ow = units[aid] && units[aid].owner ? _psFindNode(root, units[aid].owner) : null;
      if (ow && ow.linkedTaskId && ow.linkedTaskId !== n.linkedTaskId && afterIds.indexOf(ow.linkedTaskId) < 0) afterIds.push(ow.linkedTaskId);
    });
    if (afterIds.length) facet.after = afterIds;
    facet.hours = v ? Math.round(Math.max(0, (Number(v.hours) || 0) - carved.hours) * 100) / 100 : 0;
    facet.doneHours = v ? Math.round(Math.max(0, (Number(v.doneHours) || 0) - carved.doneHours) * 100) / 100 : 0;
    /* THE COUNT IS IN THE TASK'S OWN BLOCK LENGTH (2026-10-01, production: Programming Languages has 90-minute blocks and
       32.5 h of checklist, but its count was made in the course's 50-minute blocks, 39; read back in 90 that is 58.5 h,
       so every screen and the plan said 48 h left where 26 h were). A count that disagrees with the hours is put right on
       every sync, never below what is done. */
    var hoursNow = patch.estHours !== undefined ? patch.estHours : Number(task.estHours);
    var wantChunks = _psChunksFor(task, hoursNow);
    if (wantChunks && !patch.completed && (patch.totalChunks !== undefined ? patch.totalChunks : Number(task.totalChunks)) !== wantChunks) {
      // never below what is done, counted in the same block length (a checklist's done is its ticked hours; a stored
      // completedChunks may still be in the old length)
      var doneInUnit = (facet.byChecklist && typeof facet.doneHours === 'number') ? _psChunksFor(task, facet.doneHours) : (Number(task.completedChunks) || 0);
      patch.totalChunks = Math.max(wantChunks, doneInUnit);
    }
    facet.unbrokenHours = v ? Math.round(Math.max(0, (Number(v.unbrokenHours) || 0) - carved.unbrokenHours) * 100) / 100 : 0;
    /* S03: work the study app manages (the item or one above it says progressBy "harness"): its progress is what is
       ticked or its fraction, never the minutes studied (taskProgressFraction) */
    delete facet.progressBy;
    for (var hn = n, hg = 0; hn && hg < 12; hn = hn.parentId ? _psFindNode(root, hn.parentId) : null, hg++) { if (hn.progressBy === 'harness') { facet.progressBy = 'harness'; break; } }
    // the student's pace, measured where a tick meets the time studied for it (_psPaceStep)
    var paceNext = _psPaceStep(task.pace, facet.byChecklist ? facet.doneHours : null, Number(task.studiedMin) || 0);
    if (paceNext) patch.pace = paceNext;
    if (!patch.completed && !task.completed && typeof taskCompletedChunks === 'function') {
      var probe = {};
      for (var pk in task) if (Object.prototype.hasOwnProperty.call(task, pk)) probe[pk] = task[pk];
      for (var pk2 in patch) if (Object.prototype.hasOwnProperty.call(patch, pk2)) probe[pk2] = patch[pk2];
      probe.passport = facet;
      var doneChunks = taskCompletedChunks(probe);
      if (doneChunks !== (Number(task.completedChunks) || 0)) { patch.completedChunks = doneChunks; patch.minutesCarry = 0; }
    }
    if (cur.hold !== facet.hold || cur.movedDue !== facet.movedDue || cur.nodeId !== facet.nodeId || cur.courseId !== facet.courseId
        || cur.syncedHours !== facet.syncedHours || (cur.hoursByStudent === true) !== facet.hoursByStudent
        || (cur.completedByPassport === true) !== facet.completedByPassport || (cur.byChecklist === true) !== facet.byChecklist
        || cur.hours !== facet.hours || cur.doneHours !== facet.doneHours || cur.unbrokenHours !== facet.unbrokenHours || (cur.progressBy || null) !== (facet.progressBy || null)
        || JSON.stringify(cur.after || []) !== JSON.stringify(facet.after || []) || (cur.label || null) !== facet.label || (cur.detail || null) !== facet.detail
        || (cur.step === true) !== (facet.step === true) || JSON.stringify(cur.item || null) !== JSON.stringify(facet.item || null) || (cur.carved || 0) !== (facet.carved || 0)
        // Q107 / Q110: the hand-in, and the station of its route it is due at (a facet field left off this list is never written)
        || (cur.handIn === true) !== (facet.handIn === true) || (cur.station || null) !== (facet.station || null) || (cur.kind || null) !== (facet.kind || null)
        || (cur.need || null) !== (facet.need || null) || JSON.stringify(cur.waitsFor || null) !== JSON.stringify(facet.waitsFor || null)) patch.passport = facet;
    if (Object.keys(patch).length) upsertTaskRecord(n.linkedTaskId, patch);
  });
}

/* ── THE STUDENT'S PACE, MEASURED (Q34, 2026-10-01) ─────────────────────────────────────────────────
   Every estimate was a guess (the lecturer's, the AI's, a prior) and nothing ever checked it: progress is ticked parts
   or time studied over the estimate, so a wrong estimate only ever moved "how far along", never "how much is left". The
   one honest measurement is a part ticked after the app saw the time spent on it: on a task with a checklist, each rise
   in its ticked hours is compared with the minutes studied on it since the previous one.
     task.pace = { mark: {d: ticked hours, s: minutes studied} at the last tick seen, est: minutes of parts measured,
                   act: minutes it took, n: parts measured, acceptedF?: the pace the student accepted (update_task) }
   The first time a task is seen, only the mark is set: ticks made before (work done before the app, an earlier attempt)
   are history and measure nothing, or the student's re-exam would read as three times faster than its estimate. A tick
   with under a quarter of its hours studied since the last one is the student recording work, not doing it: the mark
   moves and nothing is measured. One part counts at most four times its hours (a block left running). An untick
   moves the mark back. Read by studyPace (progress.js). Returns the task's new pace, or null when nothing changes. */
var PACE_RECORDING_SHARE = 0.25;
var PACE_PART_MAX = 4;
function _psPaceStep(prev, doneH, studiedMin) {
  if (doneH === null || !isFinite(doneH)) return null;
  var s = Math.max(0, Number(studiedMin) || 0);
  var base = prev && typeof prev === 'object' ? prev : {};
  var mark = base.mark && isFinite(base.mark.d) && isFinite(base.mark.s) ? base.mark : null;
  var next = function (m, add) {
    var out = {};
    for (var k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
    out.mark = m;
    out.est = Math.round(((Number(base.est) || 0) + (add ? add.est : 0)) * 10) / 10;
    out.act = Math.round(((Number(base.act) || 0) + (add ? add.act : 0)) * 10) / 10;
    out.n = (Number(base.n) || 0) + (add ? 1 : 0);
    return out;
  };
  var here = { d: Math.round(doneH * 100) / 100, s: Math.round(s) };
  if (!mark) return next(here, null);
  var dH = doneH - mark.d;
  if (dH < -0.01) return next(here, null);                 // unticked: measure from here
  if (dH <= 0.01) return null;                             // no new tick: time keeps adding up against the mark
  var estMin = dH * 60;
  var spent = Math.max(0, s - mark.s);
  if (spent < PACE_RECORDING_SHARE * estMin) return next(here, null);   // recorded, not measured
  return next(here, { est: estMin, act: Math.min(spent, PACE_PART_MAX * estMin) });
}

/* ── the passport and Work: one item, one task ───────────────────────────────────────────────────
   An item that is work to be planned (an assignment, a lab, an exam, a chapter to read) and its task in Work are
   the same thing seen twice: the passport says what it takes, Work books the time. `linkedTaskId` on the item is the
   link; _psSyncLinkedTasks carries the passport's word (done, its date, its hours) to the task after every write. */

/* Every task id some passport item already stands for, across courses. */
function _psLinkedTaskIds(all) {
  var out = {};
  _psAllPassports(all).forEach(function (p) { _psEachNode(p.root, function (n) { if (n.linkedTaskId) out[n.linkedTaskId] = p.courseId + ':' + n.id; }); });
  return out;
}

/* Link this course's open Work tasks to the passport items they name (taskMatch: whole words, exams to exams), where
   neither side is linked yet. Called after passport writes, Canvas syncs and new tasks. Returns the ids it linked. */
function passportAutoLinkTasks(courseId) {
  var cid = _psCourse(courseId);
  if (!cid || typeof listOpenTaskRecords !== 'function') return [];
  return withLock(15000, function () {
    var loaded = loadPassport(cid);
    if (!loaded.root) return [];
    var root = JSON.parse(JSON.stringify(loaded.root));
    var linked = _psAutoLinkInto(root, cid, loaded.all);
    if (!linked.length) return [];
    var saved = _psSave(cid, root, loaded.all, loaded.head, _psNowMs(), { action: 'link',
      label: 'Linked ' + linked.map(function (id) { return _psName(root, id); }).join(', ') + ' to Work', quiet: true });
    if (!saved.ok) return [];
    _psSyncLinkedTasks(cid, root);
    return linked;
  }, function () { return []; });
}

/* The linking itself, into `root` (mutated): each open task of the course no item stands for yet, matched by name. */
function _psAutoLinkInto(root, cid, all) {
  if (typeof listOpenTaskRecords !== 'function') return [];
  var taken = _psLinkedTaskIds(all);
  _psEachNode(root, function (n) { if (n.linkedTaskId) taken[n.linkedTaskId] = true; });
  var linked = [];
  listOpenTaskRecords().filter(function (t) { return t && t.id && !taken[t.id] && _psCourse(t.course) === cid; })
    .sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : 1; })
    .forEach(function (t) {
      var id = _psM('taskMatch')(root, t.title || '', t.kind);
      if (!id) return;
      _psFindNode(root, id).linkedTaskId = t.id;
      linked.push(id);
    });
  return linked;
}

/* passport_link_task { courseId, nodeId, taskId | null }: the student's own link (or unlink) between an item and a
   Work task. A task stands for one item at most. */
function handlePassportLinkTask(params) {
  var p = params || {};
  var taskId = p.taskId == null || p.taskId === '' ? null : String(p.taskId);
  if (taskId && typeof getTaskRecord === 'function' && !getTaskRecord(taskId)) return { status: 'error', action: 'passport_link_task', message: 'No Work task "' + taskId + '".' };
  var other = taskId ? _psLinkedTaskIds(_psProps().getProperties())[taskId] : null;
  if (other && other !== _psCourse(p.courseId) + ':' + p.nodeId) return { status: 'error', action: 'passport_link_task', message: 'That task already stands for another passport item (' + other + ').' };
  return _psMutate('passport_link_task', p, function (root) {
    var n = _psFindNode(root, p.nodeId);
    if (!n || n.kind === 'course') return { ok: false, errors: ['no item "' + p.nodeId + '"'] };
    if ((n.linkedTaskId || null) === taskId) return { ok: true, root: root, errors: [], changed: false };
    var out = JSON.parse(JSON.stringify(root));
    var on = _psFindNode(out, p.nodeId);
    on.linkedTaskId = taskId;
    // linking a task (Plan it) is asking for planned work: a deleted task's "not planned" mark goes (passportUnplanTask)
    if (taskId) { delete on.unplanned; delete on.unplannedTaskId; }
    return { ok: true, root: out, errors: [] };
  }, function (before) { return (taskId ? 'Linked ' : 'Unlinked ') + _psName(before, p.nodeId) + (taskId ? ' to its Work task' : ' from Work'); });
}

/* passport_plan_node { courseId, nodeId }: put an item into Work. A task is made with the item's name, its date (its
   own, or the one it inherits; none means "as soon as there is room"), its hours, and the planner books time for it;
   the item is linked to it. An item already in Work is refused (it is there). */
function handlePassportPlanNode(params) {
  var action = 'passport_plan_node';
  var p = params || {};
  var cid = _psCourse(p.courseId);
  var loaded = loadPassport(cid);
  if (!loaded.root) return { status: 'error', action: action, message: 'No passport for ' + cid + '.' };
  var n = _psFindNode(loaded.root, p.nodeId);
  if (!n || n.kind === 'course') return { status: 'error', action: action, message: 'no item "' + p.nodeId + '"' };
  if (n.linkedTaskId && typeof getTaskRecord === 'function' && getTaskRecord(n.linkedTaskId)) {
    return { status: 'error', action: action, message: '“' + n.name + '” is already in Work.' };
  }
  var view = null;
  _psEachNode(_psView(loaded.root), function (v) { if (v.id === n.id) view = v; });
  var dl = null;
  var stationsP = _psM('routeStations')(loaded.root);   // Q110: the same date the plan reads
  var findDl = function (x, inh) {
    var here = _psM('routeDeadline')(x, inh, stationsP);
    if (x.id === n.id) { dl = here; return; }
    (x.children || []).forEach(function (c) { findDl(c, here); });
  };
  findDl(loaded.root, null);
  var parent = n.parentId ? _psFindNode(loaded.root, n.parentId) : null;
  var title = parent && parent.kind !== 'course' ? parent.name + ': ' + n.name : n.name;
  var hours = view && view.hours > 0 ? Math.round(view.hours * 10) / 10 : 3;
  var kind = n.kind === 'exam' || n.kind === 'home_exam' ? 'exam' : 'assignment';
  var args = { course: cid, title: title, hours: String(hours), kind: kind, skipAutoLink: true, skipEngine: true };
  if (dl && dl.at != null && !dl.implied && dl.at > _psNowMs()) args.dueTime = new Date(dl.at).toISOString();
  var made = apiCall('add_task', args);
  if (!made || made.status !== 'success' || !made.taskId) return { status: 'error', action: action, message: 'Work could not add it: ' + ((made && made.message) || 'no task') };
  var r = handlePassportLinkTask({ courseId: cid, nodeId: n.id, taskId: made.taskId });
  if (r.status !== 'success') return r;
  // linked first, then planned (the engine's own reconcile would otherwise give the new task to another item)
  if (p.skipEngine !== true && typeof runNewSchedulingEngine === 'function') {
    try { runNewSchedulingEngine(); } catch (eSe) { if (typeof Logger !== 'undefined') Logger.log('plan_node: engine run skipped: ' + eSe); }
  }
  r.action = action;
  r.taskId = made.taskId;
  r.message = '“' + n.name + '” is in Work' + (args.dueTime ? '' : ', with no deadline: it starts when there is room') + '.';
  return r;
}

/* ── attention (Phase 4): the answers, and the actions that serve passport_attention.js ─────────
   ATTN:<key> holds what the student answered to one question ({ snoozedUntil, timesSnoozed, lastAnswer, courseId });
   ATTN:__state holds { lastInterruptAt, lastCheckinAt }. The questions themselves are derived on every read. */
var PASSPORT_ATTN_PREFIX = 'ATTN:';
var _PS_ATTN_STATE = PASSPORT_ATTN_PREFIX + '__state';

function _psAttnFrom(all) {
  var attn = {};
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(PASSPORT_ATTN_PREFIX) !== 0 || k === _PS_ATTN_STATE) return;
    var r = _psParse(all[k]);
    if (r) attn[k.substring(PASSPORT_ATTN_PREFIX.length)] = r;
  });
  var st = _psParse(all[_PS_ATTN_STATE]) || {};
  attn.__lastInterruptAt = st.lastInterruptAt || null;
  attn.__lastCheckinAt = st.lastCheckinAt || null;
  return attn;
}

function _psAllPassports(all) {
  return Object.keys(all).filter(function (k) { return k.indexOf(PASSPORT_PREFIX) === 0; }).map(function (k) {
    var cid = k.substring(PASSPORT_PREFIX.length);
    var a = passportAssemble(all, cid);
    _psWithEnrollment(a.root, _psCourseInfo(all, cid));
    return { courseId: cid, root: a.root };
  }).filter(function (p) { return p.root; });
}

/* ── SESSIONS AND WHAT TO DO, FOR THE CALENDAR (Q96, 2026-10-08) ──────────────────────────────────────────────────
   The student: "allow to add some things to the calender, for example this assignment has a seminar connected to it ...
   allow links so that if an assignment requires me to do something like watch a video i can just do things from the
   calender app". Two reads over the passports, both pure over the store map:
     passportSessionsBetween  every item's session (a workshop, a seminar, a presentation slot) in a window: the calendar
                              mirror puts each on the calendar (calendar_mirror.js mirrorPassportSessions) and the planner
                              keeps its time free even before its event exists (module6_triggers.js scanCalendarEvents);
     passportWorkNotes        for each task an item stands for, the words its calendar entries carry: what it is, when it
                              is due, its description and every link of it and its parts, in the checklist's order. The
                              text does not follow the ticks (it changes only when the passport's facts do), so the
                              calendar is written when something is learnt, not at every tick. */
var _PS_NOTES_LINKS_MAX = 16;
function _psWorkText(cid, n, req, opts) {
  opts = opts || {};
  var lines = [];
  var label = req && req.label ? req.label : null;
  if (req && req.id !== n.id) lines.push('Part of: ' + (label ? label + ' (' + req.name + ')' : req.name));
  var dl = _psM('ownDeadline')(n);
  if (!opts.session && dl && dl.at && !dl.implied && !dl.session) lines.push('Due: ' + new Date(dl.at).toString().slice(0, 21));
  if (n.session && n.session.where && !opts.session) lines.push('Where: ' + n.session.where);
  if (n.description) lines.push('', n.description);
  else if (req && req.id !== n.id && req.description && opts.session) lines.push('', req.description);
  var links = [];
  var add = function (who, l) { if (links.length < _PS_NOTES_LINKS_MAX && !links.some(function (x) { return x.url === l.url; })) links.push({ who: who, label: l.label, url: l.url }); };
  (n.links || []).forEach(function (l) { add(null, l); });
  if (!opts.session) {
    var walk = function (x) { (x.children || []).forEach(function (c) { (c.links || []).forEach(function (l) { add(c.name, l); }); walk(c); }); };
    walk(n);
  } else if (req && req.id !== n.id) (req.links || []).forEach(function (l) { add(req.name, l); });
  if (links.length) {
    lines.push('', 'Links:');
    links.forEach(function (l) { lines.push('• ' + (l.who ? l.who + ': ' : '') + (l.label && l.label !== l.who ? l.label + ' ' : '') + l.url); });
  }
  if (!lines.length) return null;
  lines.push('', '· StudyFlow ·');
  return lines.join('\n');
}

/** Every passport session overlapping [fromMs, toMs): { key, courseId, nodeId, name, title, startMs, endMs, where,
    endAssumed, optional, text }. `all` is the store map (read once when absent). */
function passportSessionsBetween(fromMs, toMs, all) {
  all = all || _psProps().getProperties();
  var out = [];
  _psAllPassports(all).forEach(function (p) {
    var cid = p.courseId;
    var spoken = (typeof courseSpokenName === 'function') ? courseSpokenName(cid) : cid;
    var ids = _psM('requirementIdentity')(p.root);
    var facts = _psM('stepFacts')(p.root);   // Q116: each moment's rank (the ladder reads it)
    var walk = function (n, req) {
      var s = n.session;
      if (s && Number(s.startMs) < toMs && Number(s.endMs) > fromMs) {
        var reqLabel = req ? ((ids[req.id] && ids[req.id].label) || req.name) : null;
        out.push({ key: cid + '|' + n.id, courseId: cid, nodeId: n.id, name: n.name, startMs: Number(s.startMs), endMs: Number(s.endMs),
          where: s.where || null, endAssumed: !!s.endAssumed, optional: n.required === false,
          need: facts[n.id] ? facts[n.id].need : null, mandatory: n.mandatory === true, attendance: n.attendance || null, state: n.state || null,
          substitute: n.substitute || null, substituteId: n.substituteId || null,
          title: spoken + ' · ' + n.name + (req && req.id !== n.id ? ' (' + reqLabel + ')' : '') + (n.required === false ? ' · optional' : ''),
          text: _psWorkText(cid, n, req ? { id: req.id, name: req.name, label: reqLabel, description: req.description, links: req.links } : null, { session: true }) });
      }
      (n.children || []).forEach(function (c) { walk(c, req); });
    };
    (p.root.children || []).forEach(function (c) { walk(c, c); });
  });
  return out.sort(function (a, b) { return a.startMs - b.startMs; });
}

/** { taskId: text } for every task an item stands for (an item, or a step planned on its own): what its study blocks
    and its deadline marker say. Items with nothing to say (no description, no links) are left out. */
function passportWorkNotes(all) {
  all = all || _psProps().getProperties();
  var out = {};
  _psAllPassports(all).forEach(function (p) {
    var ids = _psM('requirementIdentity')(p.root);
    var walk = function (n, req) {
      if (n.linkedTaskId) {
        var reqLabel = req ? ((ids[req.id] && ids[req.id].label) || req.name) : null;
        var text = _psWorkText(p.courseId, n, req ? { id: req.id, name: req.name, label: reqLabel } : null, {});
        if (text && (n.description || /\nLinks:\n/.test(text))) out[n.linkedTaskId] = text;
      }
      (n.children || []).forEach(function (c) { walk(c, req); });
    };
    (p.root.children || []).forEach(function (c) { walk(c, c); });
  });
  return out;
}

/* The planner's own open work that no passport item stands for, so the load the passport measures is ALL of it:
   dated tasks (an undated one has no deadline to crowd), not held, not the work of a passport exam (counted there). */
function _psOtherWork(all, nowMs) {
  var out = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('TASK:') !== 0) return;
    var t = _psParse(all[k]);
    if (!t || t.completed || t.dueAtAssumed || typeof t.dueAtMs !== 'number' || t.dueAtMs <= nowMs) return;
    if (t.passport && (t.passport.nodeId || t.passport.hold)) return;
    var total = Number(t.totalChunks) || 0, done = Number(t.completedChunks) || 0, est = Number(t.estHours) || 0;
    var hours = total > 0 ? est * Math.max(0, total - done) / total : est;
    if (hours > 0) out.push({ id: t.id, courseId: t.course || null, name: t.title || t.id, kind: t.kind === 'exam' ? 'exam' : 'part', hours: hours, deadlineAt: t.dueAtMs });
  });
  return out;
}

function _psAttention(all, nowMs) {
  // Every setting comes from rules.js (kind templates, attention defaults) and per-node overrides (node.policy).
  return _psM('computeAttention')(_psAllPassports(all), _psAttnFrom(all), nowMs, {}, _psOtherWork(all, nowMs));
}

/* get_attention: every question worth asking now, the one "What's next?" item, the inbox. A pure read. */
function handleGetAttention() {
  var all = _psProps().getProperties();
  var res = _psAttention(all, _psNowMs());
  /* ONE VOICE FOR "TOO MUCH" (SF3): when the planner's own projection already offers the fit decision (the outlook has
     a shortfall), the passport's "your courses need 11.5 h a day" heads-up says the same thing from coarser hours, so
     it is left out; Today's "Make the plan fit" row is where that choice lives. */
  try {
    var tel = JSON.parse(all['LAST_DEFICIT_TELEMETRY'] || 'null');
    if (tel && tel.outlook && Number(tel.outlook.shortMin) >= 60) {
      var notHeavy = function (s) { return s && s.question !== 'heavy'; };
      res.signals = res.signals.filter(notHeavy);
      res.inbox = (res.inbox || []).filter(notHeavy);
      if (res.strip && !notHeavy(res.strip)) res.strip = res.inbox.filter(function (s) { return s.tier === 'next' || s.tier === 'interrupt'; })[0] || null;
      if (res.strip) res.inbox = res.inbox.filter(function (s) { return s !== res.strip; });
      if (res.interrupt && !notHeavy(res.interrupt)) res.interrupt = null;
    }
  } catch (eTel) { /* the passport's own heads-up stays */ }
  return { status: 'success', action: 'get_attention', strip: res.strip, inbox: res.inbox, interrupt: res.interrupt, load: res.load,
    checkinDue: res.checkinDue, lastCheckinAt: res.lastCheckinAt, counts: {
      next: res.signals.filter(function (s) { return !s.hidden && (s.tier === 'next' || s.tier === 'interrupt'); }).length,
      queued: res.signals.filter(function (s) { return !s.hidden && s.tier === 'queued'; }).length } };
}

/* attention_answer { key, answer: "later" | "dont_know" | "seen" }. "seen" records that the day's interrupt was
   shown (the cap). Anything else (registering, breaking down, a date) is done on the passport, which makes the
   question go away by itself. */
function handleAttentionAnswer(params) {
  var action = 'attention_answer';
  var p = params || {};
  return withLock(15000, function () {
    var props = _psProps();
    var all = props.getProperties();
    var nowMs = _psNowMs();
    if (p.answer === 'seen') {
      var st0 = _psParse(all[_PS_ATTN_STATE]) || {};
      st0.lastInterruptAt = nowMs;
      props.setProperty(_PS_ATTN_STATE, JSON.stringify(st0));
      return { status: 'success', action: action, changed: true };
    }
    var res = _psAttention(all, nowMs);
    var sig = res.signals.filter(function (s) { return s.key === p.key; })[0];
    if (!sig) return { status: 'error', action: action, message: 'That question is no longer open.' };
    var k = PASSPORT_ATTN_PREFIX + sig.key;
    var planned = _psM('planAnswer')(sig, _psParse(all[k]), p.answer, nowMs, {});
    if (!planned.ok) return { status: 'error', action: action, message: planned.error };
    var before = (k in all) ? all[k] : null;
    props.setProperty(k, JSON.stringify(planned.rec));
    return { status: 'success', action: action, changed: true, until: planned.rec.snoozedUntil,
      undo: { action: 'attention_restore', params: { key: sig.key, rec: before } } };
  }, function () { return _psBusy(action); });
}

/* attention_restore { key, rec }: an answer's undo. Writes back only an ATTN record (or removes it). */
function handleAttentionRestore(params) {
  var p = params || {};
  if (typeof p.key !== 'string' || !p.key || p.key.indexOf('__') === 0) return { status: 'error', action: 'attention_restore', message: 'key is required' };
  var k = PASSPORT_ATTN_PREFIX + p.key;
  if (p.rec === null || p.rec === undefined) _psProps().deleteProperty(k);
  else if (typeof p.rec === 'string' && _psParse(p.rec)) _psProps().setProperty(k, p.rec);
  else return { status: 'error', action: 'attention_restore', message: 'rec must be a stored answer or null' };
  return { status: 'success', action: 'attention_restore', changed: true };
}

/* attention_checkin: the weekly check-in was walked. Keeps "last reviewed N days ago" honest. */
function handleAttentionCheckin() {
  var props = _psProps();
  var st = _psParse(props.getProperty(_PS_ATTN_STATE)) || {};
  st.lastCheckinAt = _psNowMs();
  props.setProperty(_PS_ATTN_STATE, JSON.stringify(st));
  return { status: 'success', action: 'attention_checkin', lastCheckinAt: st.lastCheckinAt };
}

/* ── course teardown and integrity ───────────────────────────────────────────────────────────── */

/* delete_course's step for the passport: every PASSPORT:/PNODE: record of the course. A preview only counts. */
function removePassportForCourse(courseId, dryRun) {
  var cid = _psCourse(courseId);
  if (!cid) return 0;
  var props = _psProps();
  var nodePrefix = PASSPORT_NODE_PREFIX + cid + ':';
  var attnPrefix = PASSPORT_ATTN_PREFIX + cid + ':';
  var keys = props.getKeys().filter(function (k) {
    if (k === _psHeadKey(cid) || k.indexOf(nodePrefix) === 0 || k.indexOf(attnPrefix) === 0) return true;
    if (k.indexOf(PASSPORT_HIST_PREFIX + cid + ':') === 0) return true;
    // a clash question names two courses; its answer goes with either
    if (k.indexOf(PASSPORT_ATTN_PREFIX + 'clash:') === 0) { var r = _psParse(props.getProperty(k)); return !!(r && r.courses && r.courses.indexOf(cid) >= 0); }
    return false;
  });
  if (!dryRun) keys.forEach(function (k) { props.deleteProperty(k); });
  return keys.length;
}

/* What integrityScan adds for the passport families, from the same one-read map. Codes are stable. */
function passportScanFindings(all) {
  var out = [];
  var heads = {};
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(PASSPORT_PREFIX) === 0) heads[k.substring(PASSPORT_PREFIX.length)] = true;
  });
  var nodeCourses = {};
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(PASSPORT_NODE_PREFIX) !== 0) return;
    var cid = k.substring(PASSPORT_NODE_PREFIX.length).split(':')[0];
    nodeCourses[cid] = true;
    if (!heads[cid]) out.push({ code: 'passport_node_headless', severity: 'warn', store: 'passport_node', key: k, detail: 'a passport node of ' + cid + ', which has no passport' });
  });
  Object.keys(heads).forEach(function (cid) {
    var a = passportAssemble(all, cid);
    if (!a.root) { out.push({ code: 'passport_root_missing', severity: 'error', store: 'passport', key: cid, detail: 'the head names a root node that is not stored' }); return; }
    a.missing.forEach(function (id) { out.push({ code: 'passport_child_missing', severity: 'error', store: 'passport_node', key: cid + ':' + id, detail: 'listed as a child but not stored: that branch is lost' }); });
    a.orphans.forEach(function (id) { out.push({ code: 'passport_node_orphan', severity: 'warn', store: 'passport_node', key: cid + ':' + id, detail: 'stored but no node lists it' }); });
  });
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PASSPORT_PREFIX: PASSPORT_PREFIX, PASSPORT_NODE_PREFIX: PASSPORT_NODE_PREFIX,
    passportSerialize: passportSerialize, passportAssemble: passportAssemble, loadPassport: loadPassport,
    handleGetPassports: handleGetPassports, handlePassportCreate: handlePassportCreate,
    handlePassportAddNode: handlePassportAddNode, handlePassportEditNode: handlePassportEditNode,
    handlePassportRecordStep: handlePassportRecordStep, handlePassportSkipAttempt: handlePassportSkipAttempt, handlePassportApplyPatch: handlePassportApplyPatch,
    handlePassportRemoveNode: handlePassportRemoveNode, handlePassportRestore: handlePassportRestore,
    removePassportForCourse: removePassportForCourse, passportScanFindings: passportScanFindings,
    handleGetAttention: handleGetAttention, handleAttentionAnswer: handleAttentionAnswer,
    handleAttentionRestore: handleAttentionRestore, handleAttentionCheckin: handleAttentionCheckin,
    passportLinkExamSitting: passportLinkExamSitting, passportLinkExamTask: passportLinkExamTask,
    handlePassportLogFocus: handlePassportLogFocus, handleGetPassportHistory: handleGetPassportHistory,
    handlePassportRevert: handlePassportRevert, handlePassportDelete: handlePassportDelete,
    handlePassportLinkTask: handlePassportLinkTask, handlePassportPlanNode: handlePassportPlanNode, passportAutoLinkTasks: passportAutoLinkTasks,
    passportLinkCanvasDeadline: passportLinkCanvasDeadline
  };
}
