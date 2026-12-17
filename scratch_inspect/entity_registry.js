/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   ENTITY REGISTRY: the lifecycle contract for everything StudyFlow keeps in script properties.

   WHY THIS FILE EXISTS. The overhaul's Phase 1 removed a dozen data-destroying bugs one at a time: an exam
   reset by every sync, a course teardown that forgot the debt filed under its name, a read that deleted the
   second lab of a course. Every one of them was possible because nothing OWNED the question "is the store
   consistent, and what depends on what?". There are ~30 property keys, six of them sharded families with
   their own index arrays, written by different functions and deleted by hand-written lists. A new store or a
   new reference could be added without anything noticing that no teardown knew about it.

   This file is that owner. It provides:

     ENTITY_SCHEMA      the sharded families (prefix, index, shape): the ONE table a scan or a repair walks.
                        Adding a store means adding a row here, and the scan then covers it.
     integrityScan()    a PURE read. One batched getProperties(), no per-key reads. Finds every dangling
                        reference class with a stable code, so a probe can assert "no orphans".
     repairIntegrity()  dry-run by default; locked when it writes; repairs index drift; deletes dangling
                        records ONLY when asked (purge:['dangling']), because a default must never destroy
                        something the user might own.
     Tx                 an all-or-nothing multi-key write with an undo log, and a size guard that refuses an
                        oversized value BEFORE anything is written. PropertiesService has neither.
     withLock           the one public lock helper (re-entrant; see _runLocked in assignment_state.js).

   NOT IN THIS FILE: the store consolidation (P2-4) and the schema-driven cascade delete (P2-3) build on the
   schema and on Tx; they are separate ledger items.

   Runs in Apps Script (V8) and in the node probes (no fs/path here). Pinned by
   scratch/overhaul/probe_p2_registry.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/* One row per sharded family. `index` is the property that lists the ids; `shape` is how: an array of ids, or
   the session store's { __sharded__: true, keys: [...] } envelope. */
var ENTITY_SCHEMA = [
  { kind: 'task',       prefix: 'TASK:',      index: null,              shape: 'prefix',  courseRef: 'course' },   // P2-4e: listed by key scan
  { kind: 'override',   prefix: 'OVERRIDE:',  index: null,              shape: 'prefix',  courseRef: null },   // keyed by calendar event; reaches a course only through containerId
  { kind: 'course',     prefix: 'COURSE:',    index: null,              shape: 'prefix',  courseRef: 'courseId' },
  { kind: 'container',  prefix: 'CONTAINER:', index: null,              shape: 'prefix',  courseRef: 'courseFilter' },
  { kind: 'studynow',   prefix: 'STUDY_NOW:', index: null,              shape: 'prefix',  courseRef: null },   // what is being studied right now (study_now.js)
  { kind: 'session',    prefix: 'SESS:',      index: null,              shape: 'prefix',  courseRef: 'course' },  // 2026-09-28: listed by key scan; the SESSION_MAP index lost records under concurrent runs (assignment_state._sessionShardsFrom)
  { kind: 'triage',     prefix: 'TRIAGE:',    index: 'TRIAGE_INDEX',    shape: 'array',   courseRef: 'course' },  // the inbox of unsure items (triage.js)
  { kind: 'tombstone',  prefix: 'TOMB:',      index: null,              shape: 'prefix',  courseRef: 'course' },  // a deleted task, kept for Undo (reversible.js)
  { kind: 'pause',      prefix: 'PAUSE:',     index: null,              shape: 'prefix',  courseRef: null },
  { kind: 'moment_choice', prefix: 'MCHOICE:', index: null,             shape: 'prefix',  courseRef: null },      // which of two overlapping things the student goes to (moments.js, Q116)      // a paused day, read by the planner (reversible.js)
  { kind: 'passport',   prefix: 'PASSPORT:',  index: null,              shape: 'prefix',  courseRef: 'courseId' },  // a course passport's head (passport_state.js)
  { kind: 'passport_node', prefix: 'PNODE:',  index: null,              shape: 'prefix',  courseRef: 'courseId' },  // one node of a passport tree, PNODE:<COURSE>:<id>
  { kind: 'passport_history', prefix: 'PHIST:', index: null,           shape: 'prefix',  courseRef: 'courseId' },  // a passport change's before-image, PHIST:<COURSE>:<rev>[:<part>]
  { kind: 'attention',  prefix: 'ATTN:',      index: null,              shape: 'prefix',  courseRef: 'courseId' },  // the student's answer to one passport question (passport_state.js)
  { kind: 'harness_sync', prefix: 'HXSYNC:', index: null,           shape: 'prefix',  courseRef: null },        // syncIds already applied + hour baselines, HXSYNC:<COURSE> (harness_sync.js)
  { kind: 'harness_metrics', prefix: 'HXMETRIC:', index: null,        shape: 'prefix',  courseRef: null },        // the last numbers the study app sent for a course, HXMETRIC:<COURSE> (harness_sync.js)
  { kind: 'lecture_attended', prefix: 'LECATT:', index: null,         shape: 'prefix',  courseRef: null },        // a lecture of a self-taught course the student said they go to, LECATT:<calendar event id> (assignment_state.js lectureSelfTaught)
  { kind: 'course_renames', prefix: 'COURSE_RENAMES', index: null,  shape: 'prefix',  courseRef: null },        // the log of course renames, one key, read by the study app (harness_sync.js renameCourse)
  { kind: 'routine', prefix: 'ROUTINE:', index: null,               shape: 'prefix',  courseRef: null },        // the daily review and weekly check-in the planner places, ROUTINE:<id> (routines.js)
  { kind: 'study_log',  prefix: 'STUDYLOG:',  index: null,              shape: 'prefix',  courseRef: null },        // minutes studied per day per course, STUDYLOG:<yyyy-mm> (assignment_state.js creditStudy); courses are map keys, and a teardown removes them (removeStudyLogForCourse)
  { kind: 'focus_log',  prefix: 'FOCUSLOG:',  index: null,              shape: 'prefix',  courseRef: null }         // when Focus time ran: minutes per hour of day and per kind of time, FOCUSLOG:<yyyy-mm>[#i] (focus_day.js focusLogAdd); no course in it
];

/* STORES THE MIGRATIONS RETIRED (P8-1). Nothing reads or writes these at run time any more; migrations.js is the only
   code that still understands them. One can only come back through an old backup restored with import_backup, and
   then the integrity scan says so (retired_store) and run_migrations folds it in again. `key` is an exact property
   name, `prefix` a family of them; each has its simulation twin. */
var RETIRED_STORES = [
  { key: 'STUDY_BLOCK_MAP', migration: 1 }, { key: 'STUDY_BLOCK_MAP_SIM', migration: 1 },
  { prefix: 'ASSIGN:', migration: 2 }, { prefix: 'ASSIGN_SIM:', migration: 2 },
  { key: 'ASSIGN_INDEX', migration: 2 }, { key: 'ASSIGN_INDEX_SIM', migration: 2 },
  { key: 'TIMEEDIT_UID_MAP', migration: 3 }, { key: 'TIMEEDIT_UID_MAP_SIM', migration: 3 },
  { key: 'TASK_INDEX', migration: 4 }, { key: 'OVERRIDE_INDEX', migration: 4 }, { key: 'COURSE_INDEX', migration: 4 }, { key: 'CONTAINER_INDEX', migration: 4 },
  { key: 'TASK_INDEX_SIM', migration: 4 }, { key: 'OVERRIDE_INDEX_SIM', migration: 4 }, { key: 'COURSE_INDEX_SIM', migration: 4 }, { key: 'CONTAINER_INDEX_SIM', migration: 4 }
];

function _erRetiredStoreOf(propertyName) {
  for (var i = 0; i < RETIRED_STORES.length; i++) {
    var r = RETIRED_STORES[i];
    if (r.key ? propertyName === r.key : propertyName.indexOf(r.prefix) === 0) return r;
  }
  return null;
}

/* HOW A FAMILY NAMES A COURSE, STATED ON PURPOSE. `courseRef` is the field of a record that holds a course tag or
   nickname, or null when the family reaches a course only indirectly. Every family must say (a probe fails a row
   that omits it), so a new store cannot be added without someone deciding whether a course teardown has to
   reach it. The teardown's own self-check (courseResidue, below) is the safety net for the stores nobody
   declared. */

/* A property value may not exceed 9 KB in Apps Script. The guard sits below it so a value that is close is
   reported as a risk before it becomes a failed write. Bytes, not characters: "å" is two. */
var ENTITY_VALUE_WARN_BYTES = 8192;
var ENTITY_VALUE_HARD_BYTES = 9216;

function _erUtf8Len(s) {
  s = String(s == null ? '' : s);
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }   // a surrogate pair is one 4-byte code point
    else n += 3;
  }
  return n;
}

/* A VALUE OF ANY SIZE (2026-10-16, production: "Passed" on Program Språk's re-exam refused with "value too large", the
   exam's passport record 10.6 KB; a deleted task's tombstone at 9.4 KB). A record that grows with the student's data
   is stored through these, never refused and never cut to fit:
     <key>     { ...base, _split: k }
     <key>#i   { ...base, part: i, text }   (i = 0..k-1; the record's JSON, cut into pieces)
   `base` carries what the family's sweeps read without joining (courseId, course, deletedAt), so the parts are found
   by the same prefix scans, teardowns and expiry as their record. Keys of records that use this never contain "#". */
var ENTITY_SPLIT_MAX = 7600;
function erPartKey(key, i) { return key + '#' + i; }
function _erWith(base, extra) {
  var r = {};
  Object.keys(base || {}).forEach(function (k) { r[k] = base[k]; });
  Object.keys(extra).forEach(function (k) { r[k] = extra[k]; });
  return r;
}
/* `text` cut into records wrap(i, piece), each within ENTITY_SPLIT_MAX bytes. A piece never ends between the two
   halves of a surrogate pair, so the joined text is the text. */
function erChunks(text, wrap) {
  var out = [];
  var i = 0;
  while (i < text.length) {
    var n = Math.min(1800, text.length - i);
    var end = function () { var e = i + n; if (e < text.length && /[\uD800-\uDBFF]/.test(text.charAt(e - 1))) e--; return e; };
    var rec = wrap(out.length, text.substring(i, end()));
    while (_erUtf8Len(rec) > ENTITY_SPLIT_MAX && n > 50) { n = Math.floor(n / 2); rec = wrap(out.length, text.substring(i, end())); }
    out.push(rec);
    i = end();
  }
  return out;
}
/* The key -> value map that stores `text` at `key`: itself when it fits, else the head and its parts. */
function erSplitValue(key, text, base) {
  var out = {};
  if (_erUtf8Len(text) <= ENTITY_SPLIT_MAX) { out[key] = text; return out; }
  var parts = erChunks(text, function (i, piece) { return JSON.stringify(_erWith(base, { part: i, text: piece })); });
  parts.forEach(function (rec, i) { out[erPartKey(key, i)] = rec; });
  out[key] = JSON.stringify(_erWith(base, { _split: parts.length }));
  return out;
}
/* The text stored at `key` (joined from its parts when split), or null. `get(k)` reads one raw value. */
function erJoinValue(get, key) {
  var raw = get(key);
  if (raw == null) return null;
  var head = null;
  try { head = JSON.parse(raw); } catch (e) { return raw; }
  if (!head || typeof head._split !== 'number') return raw;
  var text = '';
  for (var i = 0; i < head._split; i++) {
    var part = null;
    try { part = JSON.parse(get(erPartKey(key, i)) || 'null'); } catch (e2) { part = null; }
    if (!part || typeof part.text !== 'string') return null;
    text += part.text;
  }
  return text;
}
/* The part keys of a split record at `key`, from its head (none when it is whole). */
function erPartKeys(key, raw) {
  var head = null;
  try { head = JSON.parse(raw || 'null'); } catch (e) { head = null; }
  var out = [];
  if (head && typeof head._split === 'number') for (var i = 0; i < head._split; i++) out.push(erPartKey(key, i));
  return out;
}

var ENTITY_COURSE_FIELDS = ['course', 'courseId', 'courseTag', 'courseCode', 'courseName', 'courseFilter'];

function _erParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

/* Every spelling a course goes by, taken from ONE snapshot: the registry (code and name), configured feeds,
   feed metadata, and the policy records (code and nickname). Lower-cased. "General" belongs to no course and is
   always known. */
function _erKnownCourseNames(all) {
  var known = { 'general': true };
  var _erKnow = function (v) { var s = String(v == null ? '' : v).trim().toLowerCase(); if (s) known[s] = true; };
  var registry = _erParse(all['COURSE_REGISTRY'], {});
  Object.keys(registry).forEach(function (k) { _erKnow(k); if (registry[k] && registry[k].name) _erKnow(registry[k].name); });
  Object.keys(_erParse(all['CUSTOM_TIMEEDIT_FEEDS'], {})).forEach(_erKnow);
  Object.keys(_erParse(all['TIMEEDIT_FEED_META'], {})).forEach(_erKnow);
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('COURSE:') !== 0) return;
    _erKnow(k.substring('COURSE:'.length));
    var pol = _erParse(all[k], null);
    if (pol) { _erKnow(pol.courseId); _erKnow(pol.alias); }
  });
  return known;
}

/**
 * Is the store consistent? A PURE read: one batched getProperties(), nothing written, nothing deleted.
 *
 * Finding codes (each finding is { code, severity, store, key, detail }):
 *   index_dangling         the index lists an id that has no record                    error
 *   record_unindexed       a record exists that the index does not list (invisible)    error
 *   index_corrupt          an index that is not valid JSON of the expected shape       error
 *   session_unknown_course a session filed under a course that does not exist          warn
 *   session_missing_task   a session that points at a task that does not exist         warn
 *   task_unknown_course    a task filed under a course that does not exist             info (may be the user's own)
 *   uid_unknown_feed       a TimeEdit UID row whose feed is not configured             warn
 *   retired_store          a store a migration retired is back (an old backup)         warn
 *   oversize_value         a value within reach of the 9 KB property limit             warn
 *   policy_rejected        a stored setting the engine replaces with its default       warn
 *   policy_store_corrupt   SYSTEM_POLICIES is not a JSON object                        error
 *
 * @return {{status:string, findings:Array, counts:Object, stats:{keys:number, bytes:number, reads:number}}}
 */
function integrityScan(opts) {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();                      // the ONE read
  var findings = [];
  var _erFlag = function (code, severity, store, key, detail) {
    findings.push({ code: code, severity: severity, store: store, key: key, detail: detail });
  };

  var keyNames = Object.keys(all);
  var bytes = 0;
  keyNames.forEach(function (k) {
    var vb = _erUtf8Len(all[k]);
    bytes += _erUtf8Len(k) + vb;
    if (vb > ENTITY_VALUE_WARN_BYTES) _erFlag('oversize_value', 'warn', 'properties', k, vb + ' bytes of a 9216-byte limit');
  });

  // ── 1. index <-> record drift, for every sharded family ──────────────────────────────────────────
  var sessionKeysListed = {};
  ENTITY_SCHEMA.forEach(function (fam) {
    if (fam.shape === 'prefix') return;   // listed by key scan: there is no index to drift (P2-4e)
    var rawIdx = all[fam.index];
    var ids = null;
    if (rawIdx != null) {
      var parsed = _erParse(rawIdx, undefined);
      if (fam.shape === 'sharded') {
        if (parsed && parsed.__sharded__ === true && Array.isArray(parsed.keys)) ids = parsed.keys;
        else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ids = null;   // legacy monolithic map: getSessionMap migrates it on read
        else _erFlag('index_corrupt', 'error', fam.kind, fam.index, 'not a valid sharded index');
      } else if (Array.isArray(parsed)) {
        ids = parsed;
      } else {
        _erFlag('index_corrupt', 'error', fam.kind, fam.index, 'not a JSON array');
      }
    } else {
      ids = [];
    }
    if (ids === null) return;

    var listed = {};
    ids.forEach(function (id) { listed[id] = true; });
    if (fam.kind === 'session') sessionKeysListed = listed;

    ids.forEach(function (id) {
      var hasRecord = (fam.prefix + id) in all;
      if (!hasRecord) _erFlag('index_dangling', 'error', fam.kind, id, fam.index + ' lists an id with no ' + fam.prefix + ' record');
    });
    keyNames.forEach(function (k) {
      if (k.indexOf(fam.prefix) !== 0) return;
      var id = k.substring(fam.prefix.length);
      if (!listed[id]) _erFlag('record_unindexed', 'error', fam.kind, id, k + ' exists but ' + fam.index + ' does not list it');
    });
  });

  // ── 2. references that point at something that does not exist ───────────────────────────────────
  var known = _erKnownCourseNames(all);
  var isKnown = function (course) { var s = String(course == null ? '' : course).trim().toLowerCase(); return !s || known[s] === true; };

  keyNames.forEach(function (k) {
    if (k.indexOf('SESS:') === 0) {
      var id = k.substring('SESS:'.length);
      var rec = _erParse(all[k], null);
      if (!rec || typeof rec !== 'object') return;
      if (!isKnown(rec.course)) _erFlag('session_unknown_course', 'warn', 'session', id, 'filed under "' + rec.course + '", which is not a course');
      var tid = rec.taskId;
      if (tid && tid !== '__inferred__' && String(tid).indexOf('catchup:') !== 0
          && !(('TASK:' + tid) in all)) {
        _erFlag('session_missing_task', 'warn', 'session', id, 'points at task "' + tid + '", which does not exist');
      }
    } else if (k.indexOf('TASK:') === 0) {
      var trec = _erParse(all[k], null);
      if (trec && typeof trec === 'object' && !isKnown(trec.course)) {
        _erFlag('task_unknown_course', 'info', 'task', k.substring('TASK:'.length), 'filed under "' + trec.course + '", which is not a course');
      }
    }
  });

  var feedTags = {};
  Object.keys(_erParse(all['CUSTOM_TIMEEDIT_FEEDS'], {})).forEach(function (t) { feedTags[String(t).toLowerCase()] = true; });
  var uidMap = _uidMapFromAll(all, false);   // the shards (P2-4c)
  Object.keys(uidMap).forEach(function (uk) {
    var tag = uk.split(':')[0].toLowerCase();
    if (!feedTags[tag]) _erFlag('uid_unknown_feed', 'warn', 'uid_map', uk, 'feed "' + tag + '" is not configured');
  });

  // a store a migration retired, back in the store (an old backup restored): nothing reads it, so say so
  var retiredSeen = {};
  keyNames.forEach(function (rk) {
    var r = _erRetiredStoreOf(rk);
    if (!r) return;
    var name = r.key || r.prefix;
    if (retiredSeen[name]) { retiredSeen[name]++; return; }
    retiredSeen[name] = 1;
    _erFlag('retired_store', 'warn', 'retired', name, 'this layout was retired by migration ' + r.migration
      + ' and is no longer read; run run_migrations to fold it in again');
  });

  // ── 3. stored settings the engine will not honour (P4-4) ─────────────────────────────────────────
  // A value that reached the store around the validating door (an old backup, an older version) is replaced by its
  // default at run time, because the planner cannot refuse to run. That replacement must not be silent: judged by the
  // same function the settings door uses, so "refused on save" and "flagged here" can never disagree.
  var storedPolicies = _erParse(all['SYSTEM_POLICIES'], null);
  if (all['SYSTEM_POLICIES'] != null && (!storedPolicies || typeof storedPolicies !== 'object' || Array.isArray(storedPolicies))) {
    _erFlag('policy_store_corrupt', 'error', 'settings', 'SYSTEM_POLICIES', 'not a JSON object: every setting is at its default');
  } else if (storedPolicies && typeof _validatePolicyValue === 'function') {
    Object.keys(storedPolicies).forEach(function (sk) {
      var verdict = _validatePolicyValue(sk, storedPolicies[sk]);
      if (verdict && verdict.ok === false) {
        _erFlag('policy_rejected', 'warn', 'settings', sk, 'stored ' + JSON.stringify(storedPolicies[sk]) + ' is not used (the default is): ' + verdict.reason);
      }
    });
    if (typeof validateSleepWindow === 'function') {
      var sw = validateSleepWindow(storedPolicies);
      if (sw && sw.ok === false) _erFlag('policy_rejected', 'warn', 'settings', 'sleep_window', sw.reason);
    }
  }

  // ── 4. the passport trees (passport_state.js): a child id with no record is a lost branch ──────────
  if (typeof passportScanFindings === 'function') {
    passportScanFindings(all).forEach(function (f) { _erFlag(f.code, f.severity, f.store, f.key, f.detail); });
  }

  var counts = {};
  findings.forEach(function (f) { counts[f.code] = (counts[f.code] || 0) + 1; });
  return {
    status: findings.length === 0 ? 'clean' : 'issues',
    findings: findings,
    counts: counts,
    stats: { keys: keyNames.length, bytes: bytes, reads: 1 }
  };
}

/**
 * Everything in the store that still names one of these courses (tags or nicknames). The teardown's self-check:
 * hand-written teardown lists cannot know about a store added next year, but a scan of the whole store can.
 *
 * A record names a course when one of ENTITY_COURSE_FIELDS holds one of the names (case-insensitive, whole
 * value), when it is a map keyed by the name or by "<name>:<something>" (the registry, the feed list, the UID
 * map), when it is an index array listing the name (or "course_<name>"), or when its property key ends in it.
 * "General" is never a course and is never matched. Derived caches (CACHE:*) are ignored.
 *
 * @param {string[]} names
 * @return {Array<{key:string, why:string}>}
 */
function courseResidue(names) {
  var wanted = {};
  (names || []).forEach(function (n) {
    var v = String(n == null ? '' : n).trim().toLowerCase();
    if (v && v !== 'general') wanted[v] = true;
  });
  var isName = function (v) {
    if (typeof v !== 'string') return false;
    var l = v.trim().toLowerCase();
    return wanted[l] === true || (l.indexOf('course_') === 0 && wanted[l.substring(7)] === true);
  };
  var all = PropertiesService.getScriptProperties().getProperties();
  var out = [];
  var seen = {};
  var hit = function (key, why) { var id = key + '|' + why; if (!seen[id]) { seen[id] = true; out.push({ key: key, why: why }); } };

  var walk = function (key, node, depth) {
    if (depth > 3 || node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(function (el) {
        if (typeof el === 'string' && isName(el)) hit(key, 'an index lists "' + el + '"');
        else walk(key, el, depth + 1);
      });
      return;
    }
    Object.keys(node).forEach(function (f) {
      var v = node[f];
      if (ENTITY_COURSE_FIELDS.indexOf(f) !== -1 && isName(v)) hit(key, 'field ' + f + ' = "' + v + '"');
      var head = f.split(':')[0];
      if (depth > 0 || f.indexOf(':') !== -1) { if (isName(head) && f !== head || (depth === 0 && isName(f))) hit(key, 'map key "' + f + '"'); }
      else if (isName(f)) hit(key, 'map key "' + f + '"');
      if (v && typeof v === 'object') walk(key, v, depth + 1);
    });
  };

  Object.keys(all).forEach(function (k) {
    if (k.indexOf('CACHE:') === 0) return;
    if (k === 'REMOVED_COURSES') return;   // the memory that a course was removed, not residue of it (Q55)
    var tail = k.toLowerCase().split(':').pop();
    if (isName(tail)) hit(k, 'the property key names the course');
    var parsed = _erParse(all[k], undefined);
    if (parsed && typeof parsed === 'object') walk(k, parsed, 0);
  });
  return out;
}

/* The TimeEdit UID map planners (_uidMapFromAll, _uidPlanWrite, ...) live in assignment_state.js beside the accessors
   that use them, so a loader that has that file alone still works. The scan and the repair below call them. */

/**
 * Turn a scan into a plan. Index drift is always planned (it restores visibility and destroys nothing);
 * dangling references are planned ONLY when opts.purge includes 'dangling'.
 */
function _erPlanRepair(scan, purge) {
  var actions = [];
  var wantDangling = (purge || []).indexOf('dangling') !== -1;
  scan.findings.forEach(function (f) {
    if (f.code === 'index_dangling') actions.push({ action: 'unindex', code: f.code, store: f.store, key: f.key });
    else if (f.code === 'record_unindexed') actions.push({ action: 'reindex', code: f.code, store: f.store, key: f.key });
    else if (wantDangling && (f.code === 'session_unknown_course' || f.code === 'session_missing_task')) actions.push({ action: 'delete_session', code: f.code, store: f.store, key: f.key });
    else if (wantDangling && f.code === 'uid_unknown_feed') actions.push({ action: 'delete_uid_row', code: f.code, store: f.store, key: f.key });
  });
  return actions;
}

function _erApplyPlan(actions) {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var tx = Tx.begin();
  var famByKind = {};
  ENTITY_SCHEMA.forEach(function (fam) { famByKind[fam.kind] = fam; });

  // final index contents per family, starting from what is stored NOW
  var lists = {};
  var listOf = function (fam) {
    if (!lists[fam.kind]) {
      var parsed = _erParse(all[fam.index], fam.shape === 'sharded' ? {} : []);
      lists[fam.kind] = (fam.shape === 'sharded') ? ((parsed && Array.isArray(parsed.keys)) ? parsed.keys.slice() : []) : (Array.isArray(parsed) ? parsed.slice() : []);
    }
    return lists[fam.kind];
  };
  var deletedSessions = {};
  actions.forEach(function (a) { if (a.action === 'delete_session') deletedSessions[a.key] = true; });

  actions.forEach(function (a) {
    var fam = famByKind[a.store];
    if (a.action === 'unindex' && fam) {
      var l1 = listOf(fam); var i1 = l1.indexOf(a.key); if (i1 >= 0) l1.splice(i1, 1);
    } else if (a.action === 'reindex' && fam) {
      if (a.store === 'session' && deletedSessions[a.key]) return;
      var l2 = listOf(fam); if (l2.indexOf(a.key) < 0) l2.push(a.key);
    } else if (a.action === 'delete_session') {
      tx.remove('SESS:' + a.key);
      // the session family is listed by key scan now (no index): removing the shard is the whole removal
      if (famByKind['session'] && famByKind['session'].index) { var l3 = listOf(famByKind['session']); var i3 = l3.indexOf(a.key); if (i3 >= 0) l3.splice(i3, 1); }
    }
  });

  Object.keys(lists).forEach(function (kind) {
    var fam = famByKind[kind];
    var ids = lists[kind];
    if (!fam || !fam.index) return;   // a key-scanned family has no index to write
    if (fam.shape === 'sharded') {
      if (ids.length === 0) tx.remove(fam.index);
      else tx.set(fam.index, JSON.stringify({ __sharded__: true, keys: ids, count: ids.length, updatedAt: new Date().toISOString() }));
    } else {
      tx.set(fam.index, JSON.stringify(ids));
    }
  });

  var uidActions = actions.filter(function (a) { return a.action === 'delete_uid_row'; });
  if (uidActions.length) {
    var uidMap = _uidMapFromAll(all, false);
    var uidTags = {};
    uidActions.forEach(function (a) { delete uidMap[a.key]; uidTags[_uidTagOf(a.key)] = true; });
    var uidPlan = _uidPlanWrite(all, uidMap, Object.keys(uidTags), uidActions.map(function (a) { return a.key; }), false);
    Object.keys(uidPlan.sets).forEach(function (sk) { tx.set(sk, uidPlan.sets[sk]); });
    uidPlan.removes.forEach(function (rk) { tx.remove(rk); });
  }
  // a repair only ever SHRINKS data, so it may use the full property limit rather than the write guard
  return tx.commit({ maxBytes: ENTITY_VALUE_HARD_BYTES });
}

/**
 * Repair what integrityScan finds. A DRY RUN unless opts.dryRun === false, so it reports and changes nothing
 * until asked. Index drift is repaired by rebuilding the index from the records (which destroys nothing);
 * dangling references are removed ONLY with opts.purge = ['dangling']; a task filed under an unknown course is
 * never removed (it may be the user's own work). The residue of older bugs (leaked study blocks, auto-minted
 * resits, duplicate tasks, junk container seats) is handled by repairAssignmentStore and included in the report.
 *
 * @param {{dryRun?:boolean, purge?:string[]}} [opts]
 */
function repairIntegrity(opts) {
  opts = opts || {};
  var dryRun = opts.dryRun !== false;
  var purge = opts.purge || [];

  var scan = integrityScan();
  var actions = _erPlanRepair(scan, purge);
  var residue = (typeof repairAssignmentStore === 'function') ? repairAssignmentStore({ dryRun: true }) : null;
  var report = { dryRun: dryRun, status: 'ok', actions: actions, counts: scan.counts, residue: residue };
  if (dryRun) return report;

  return withLock(30000, function () {
    // re-plan against the store as it is NOW, inside the lock: the dry run may be minutes old
    var fresh = _erPlanRepair(integrityScan(), purge);
    var result = fresh.length ? _erApplyPlan(fresh) : { ok: true };
    if (!result.ok) {
      return { dryRun: false, status: 'error', actions: fresh, error: result.error, rolledBack: result.rolledBack, counts: scan.counts, residue: residue };
    }
    var residueApplied = (typeof repairAssignmentStore === 'function') ? repairAssignmentStore({ dryRun: false }) : null;
    return { dryRun: false, status: 'ok', actions: fresh, counts: integrityScan().counts, residue: residueApplied };
  }, function () {
    return { dryRun: false, status: 'busy', busy: true, actions: actions, counts: scan.counts,
      message: 'Another operation is running, so nothing was repaired. Nothing was changed; try again in a minute.' };
  });
}

/* ── Tx: an all-or-nothing multi-key write ───────────────────────────────────────────────────────
   PropertiesService gives one atomic call (setProperties) and per-key deletes, so a multi-store change (a
   cascade, an index rewrite) can be left half-applied by a failure in the middle. Tx stages every set and
   removal, checks sizes BEFORE touching anything, records the before-image of every key it will touch in ONE
   read, applies them, and on any failure restores that before-image. */
function _Tx() {
  this.sets = {};
  this.removes = {};
}
_Tx.prototype.set = function (key, value) { this.sets[key] = String(value); delete this.removes[key]; return this; };
_Tx.prototype.remove = function (key) { this.removes[key] = true; delete this.sets[key]; return this; };
_Tx.prototype.commit = function (opts) {
  var limit = (opts && opts.maxBytes) || ENTITY_VALUE_WARN_BYTES;
  var setKeys = Object.keys(this.sets);
  var removeKeys = Object.keys(this.removes);

  // 1. refuse an oversized value BEFORE writing anything
  for (var i = 0; i < setKeys.length; i++) {
    var vb = _erUtf8Len(this.sets[setKeys[i]]);
    if (vb > limit) {
      return { ok: false, error: 'value too large: ' + setKeys[i] + ' is ' + vb + ' bytes (limit ' + limit + ')', key: setKeys[i], bytes: vb, rolledBack: false, written: 0 };
    }
  }

  var props = PropertiesService.getScriptProperties();
  // 2. the before-image of every key this commit touches, from ONE read (or the caller's read, made inside the same lock
  //    with nothing written since: opts.before, S11)
  var all = (opts && opts.before && typeof opts.before === 'object') ? opts.before : props.getProperties();
  var touched = setKeys.concat(removeKeys);
  var before = {};
  touched.forEach(function (k) { before[k] = (k in all) ? { had: true, value: all[k] } : { had: false }; });

  // 3. apply
  try {
    if (setKeys.length) props.setProperties(this.sets, false);
    for (var r = 0; r < removeKeys.length; r++) props.deleteProperty(removeKeys[r]);
    return { ok: true, written: setKeys.length, removed: removeKeys.length };
  } catch (err) {
    // 4. restore the before-image
    var restore = {}, dropAgain = [];
    touched.forEach(function (k) { if (before[k].had) restore[k] = before[k].value; else dropAgain.push(k); });
    var rollbackErrors = [];
    try { if (Object.keys(restore).length) props.setProperties(restore, false); } catch (e1) { rollbackErrors.push(String(e1)); }
    dropAgain.forEach(function (k) { try { props.deleteProperty(k); } catch (e2) { rollbackErrors.push(k + ': ' + e2); } });
    return { ok: false, error: String(err), rolledBack: rollbackErrors.length === 0, rollbackErrors: rollbackErrors };
  }
};

var Tx = {
  begin: function () { return new _Tx(); }
};

/* The one public lock helper. Re-entrant; returns onBusy() (or a busy envelope) without running fn when the
   lock cannot be had. Implemented by _runLocked (assignment_state.js), which the F-04 mutators already use. */
function withLock(waitMs, fn, onBusy) {
  return _runLocked(waitMs, fn, onBusy);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ENTITY_SCHEMA: ENTITY_SCHEMA,
    RETIRED_STORES: RETIRED_STORES,
    courseResidue: courseResidue,
    integrityScan: integrityScan,
    repairIntegrity: repairIntegrity,
    Tx: Tx,
    withLock: withLock
  };
}
