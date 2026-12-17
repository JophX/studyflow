/**
 * assignment_state.gs
 * -----------------------------------------------------------------------
 * Sharded persistent storage layer for Module 3.
 * An assignment is the `assign` facet of its TASK:<id> record. The old ASSIGN:<id> mirror and ASSIGN_INDEX were
 * folded in by migration 2 (migrations.js) and are no longer read (P8-1).
 */

/* The shipped pace thresholds, for the one path that has to answer without
   rules.js loaded. `test_pace_vocabulary.js` asserts both equal the `def` of the
   registry rows they mirror, and `rules.js`'s own PACE_DEFAULT_* constants -- so
   three declarations of two numbers are each watched, rather than one of them
   drifting silently the way `POMODORO_BREAK_MIN` did. */
var PACE_FALLBACK_BASELINE_CHUNKS = 2;
var PACE_FALLBACK_MAX_CHUNKS = 4;

var _scopedPropertiesStore = null;

/* THE SCOPE COVERS EVERY READER, NOT ONLY CALLERS OF _props(). (P2-2)
   get_cockpit_state opens this so the hundreds of reads it makes are one batched getProperties() plus memory
   lookups. It used to help only code that asked _props(); code that called
   PropertiesService.getScriptProperties() directly (isConfiguredCourse, getUnclassifiedEventTypeId, the feed
   list, Clock, ...) still paid a network round trip each: 362 reads to open the app, measured.
   Now, while the scope is open, PropertiesService.getScriptProperties() itself returns the snapshot. It is
   write-through (a write reaches the real store AND updates the snapshot), so a read after a write inside the
   scope sees it. It is closed in a finally by the caller, and _endScopedPropertiesCache is a full close even
   if begin was called twice, so a mistake degrades to live reads instead of to a stale process.
   `_SCOPED_DIRECT_READERS = false` switches the direct-reader half off (the answer is identical, only the cost
   returns); it is the parity check's control in probe_p2_boot_reads.js and a production off-switch.
   If Apps Script refuses the reassignment, the try/catch leaves everything as it was: the two dominant
   readers also go through _readerProps() (rules.js), so most of the saving does not depend on it. */
var _SCOPED_DIRECT_READERS = true;
var _scopedRealGetScriptProperties = null;

function _beginScopedPropertiesCache() {
  try {
    var p = (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties)
      ? (_scopedRealGetScriptProperties ? _scopedRealGetScriptProperties.call(PropertiesService) : PropertiesService.getScriptProperties())
      : (typeof global !== 'undefined' && global.__mockScriptProperties ? global.__mockScriptProperties : null);
    if (!p) return;
    var rawProps = p.getProperties ? p.getProperties() : {};
    var store = Object.assign({}, rawProps);
    var gen = 0;   // bumped by every write: what was worked out from the store before it may be stale (getTaskRecord)
    _scopedPropertiesStore = {
      __gen: function() { return gen; },
      __taskMemo: {},
      getProperty: function(k) { return store.hasOwnProperty(k) ? store[k] : null; },
      setProperty: function(k, v) {
        gen++;
        store[k] = String(v);
        if (p.setProperty) p.setProperty(k, String(v));
        return _scopedPropertiesStore;
      },
      setProperties: function(obj, deleteOthers) {
        gen++;
        if (deleteOthers) { for (var dk in store) delete store[dk]; }
        for (var sk in obj) store[sk] = String(obj[sk]);
        if (p.setProperties) p.setProperties(obj, deleteOthers);
        return _scopedPropertiesStore;
      },
      deleteProperty: function(k) {
        gen++;
        delete store[k];
        if (p.deleteProperty) p.deleteProperty(k);
        return _scopedPropertiesStore;
      },
      deleteAllProperties: function() {
        gen++;
        for (var ak in store) delete store[ak];
        if (p.deleteAllProperties) p.deleteAllProperties();
        return _scopedPropertiesStore;
      },
      getKeys: function() { return Object.keys(store); },
      getProperties: function() { return Object.assign({}, store); },
      /* Re-read the real store into the snapshot (picks up what OTHER executions wrote meanwhile). */
      __refresh: function() {
        gen++;
        var fresh = p.getProperties ? p.getProperties() : {};
        for (var rk in store) delete store[rk];
        for (var fk in fresh) store[fk] = fresh[fk];
      }
    };
    if (_SCOPED_DIRECT_READERS && !_scopedRealGetScriptProperties
        && typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      try {
        _scopedRealGetScriptProperties = PropertiesService.getScriptProperties;
        PropertiesService.getScriptProperties = function() {
          return _scopedPropertiesStore || _scopedRealGetScriptProperties.call(PropertiesService);
        };
      } catch (patchErr) {
        _scopedRealGetScriptProperties = null;   // the service refused: stay with the _props()-only scope
      }
    }
  } catch (e) {
    _scopedPropertiesStore = null;
  }
}

/* RUN A WHOLE OPERATION INSIDE ONE SNAPSHOT. (P2-2b)
   Measured: one scheduling-engine run made 3,224 individual property reads and 272 bulk reads (the per-task,
   per-block, per-classification readers), the full pipeline 4,686 and 362. DEPTH-AWARE: it opens a scope only if
   none is open, and only the opener closes it, so the pipeline calling the engine calling the cockpit refresh share
   ONE snapshot and an inner call can never close an outer one. The snapshot is write-through, so the run's own
   writes are seen by its later reads and reach the real store. What it gives up: a write by ANOTHER execution during
   the run is not seen until the run ends, which is the same exposure the engine already has (it reads its inputs
   before taking the lock; F-24, Phase 5). `_RUN_READ_SNAPSHOT = false` turns it off (the parity control). */
var _RUN_READ_SNAPSHOT = true;

/* Bring an open snapshot up to date with the real store (one bulk read). A long operation calls this at its natural
   boundaries (the pipeline, between stages) so a write another execution made meanwhile is not invisible for minutes. */
function refreshReadSnapshot() {
  if (_scopedPropertiesStore && _scopedPropertiesStore.__refresh) _scopedPropertiesStore.__refresh();
}

function withReadSnapshot(fn) {
  if (!_RUN_READ_SNAPSHOT || _scopedPropertiesStore) return fn();
  _beginScopedPropertiesCache();
  try {
    return fn();
  } finally {
    _endScopedPropertiesCache();
  }
}

function _endScopedPropertiesCache() {
  _scopedPropertiesStore = null;
  if (_scopedRealGetScriptProperties) {
    try { PropertiesService.getScriptProperties = _scopedRealGetScriptProperties; } catch (e) {}
    _scopedRealGetScriptProperties = null;
  }
}

function _props() {
  if (_scopedPropertiesStore) {
    return _scopedPropertiesStore;
  }
  if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
    return PropertiesService.getScriptProperties();
  }
  if (typeof global !== 'undefined') {
    if (!global.__mockScriptProperties) {
      var store = {};
      global.__mockScriptProperties = {
        getProperty: function(k) { return store.hasOwnProperty(k) ? store[k] : null; },
        setProperty: function(k, v) { store[k] = String(v); },
        deleteProperty: function(k) { delete store[k]; },
        getProperties: function() { return Object.assign({}, store); }
      };
    }
    return global.__mockScriptProperties;
  }
  return null;
}

/* ═══ THE ASSIGNMENT RECORD IS A FACET OF THE TASK RECORD (P2-4b, F-23) ═══════════════════════════════════════
   There used to be two stores for one thing: TASK:<id> (what the app, the cockpit and the engine read) and a legacy
   ASSIGN:<id> mirror (what the injector, the drift tracker, "complete" and "adjust hours" wrote). They diverged:
   marking an assignment complete or adding hours wrote only ASSIGN:, so the screen and the plan never saw it (F-23),
   and every task paid two index arrays toward the 9 KB cliff.

   Now there is ONE record. The fields both stores had (title, course, kind, due date, estimate, completion, drift)
   live on the task itself; the fields only the assignment tracker uses (placeholder and deep-work event ids,
   override tokens, the handledning event, hardness, ...) live in the task's `assign` facet. These four functions
   keep their names and contracts, so none of their ~30 callers changed:

     getAssignmentRecord(id)     the task's view in the old assignment shape, or null
     upsertAssignmentRecord(...) shared fields -> the task; the rest -> the facet. Creates the task only when the
                                 patch names a title (the injector's case); a bare patch for an unknown id writes nothing
     deleteAssignmentRecord(id)  drops the FACET and never the task: every caller meant "stop tracking this as an
                                 assignment", and a sanitizer that dedups by a digit-dropping key calls it
     listAllAssignmentRecords()  the tasks that carry a facet. A PURE view: it used to delete "duplicates" and leaked
                                 study blocks as it listed them (the F-07 defect in a copy F-07 missed)

   The legacy ASSIGN: keys were folded in by migration 2 (migrations.js); since P8-1 nothing reads or writes them.
   Pinned by scratch/overhaul/probe_p2_4b.js. */
var ASSIGN_SHARED_FIELDS = { title: 1, course: 1, kind: 1, dueAtMs: 1, estHours: 1, completed: 1, completedAt: 1, url: 1,
  completedChunks: 1, consecutiveStuck: 1, driftTier: 1, driftLocked: 1, source: 1 };
var ASSIGN_FACET_SKIP = { id: 1, eventId: 1, dueAt: 1, totalHours: 1, createdAt: 1, updatedAt: 1, assign: 1 };

function _rawTaskFor(eventId) {
  var raw = _props() ? _props().getProperty(_getTaskPrefix() + eventId) : null;
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function _assignView(task) {
  var facet = (task.assign && typeof task.assign === 'object') ? task.assign : {};
  return Object.assign({
    placeholderEventIds: [], deepWorkEventIds: [], overrideTokens: 0, handledningEventId: null
  }, facet, {
    eventId: task.id, id: task.id, title: task.title, course: task.course, kind: task.kind,
    dueAtMs: task.dueAtMs, dueAt: (task.dueAtMs ? new Date(task.dueAtMs).toISOString() : null),
    estHours: task.estHours, totalHours: task.estHours,
    completed: !!task.completed, completedAt: task.completedAt || null,
    completedChunks: task.completedChunks || 0,
    consecutiveStuck: task.consecutiveStuck || 0, driftTier: task.driftTier || 0, driftLocked: !!task.driftLocked,
    createdAt: task.createdAt, updatedAt: task.updatedAt
  });
}

function getAssignmentRecord(eventId) {
  if (!eventId) return null;
  var task = _rawTaskFor(eventId);
  return task ? _assignView(task) : null;
}

function upsertAssignmentRecord(eventId, patch) {
  if (!eventId) return null;
  patch = patch || {};
  var task = _rawTaskFor(eventId);
  if (!task) {
    // a bare patch ("mark complete") for an id with no task is not a reason to invent one
    if (!patch.title) return null;
    task = { id: eventId, title: patch.title, course: patch.course || 'General',
      kind: (patch.kind === 'exam') ? 'exam' : 'assignment', source: patch.source || 'injector' };
  }
  var shared = {};
  var facet = Object.assign({}, (task.assign && typeof task.assign === 'object') ? task.assign : {});
  Object.keys(patch).forEach(function (k) {
    var v = patch[k];
    if (k === 'totalHours') { if (typeof v === 'number' && v > 0) shared.estHours = v; return; }
    if (k === 'dueAt') { var d = v ? new Date(v).getTime() : NaN; if (isFinite(d)) shared.dueAtMs = d; return; }
    if (k === 'kind') { shared.kind = (v === 'exam') ? 'exam' : (v === 'deadline' ? (task.kind || 'assignment') : v); return; }
    if (ASSIGN_SHARED_FIELDS[k]) { shared[k] = v; return; }
    if (!ASSIGN_FACET_SKIP[k]) facet[k] = v;
  });
  var merged = Object.assign({}, task, shared, { id: eventId, assign: facet });
  var record = (typeof createTaskRecord === 'function') ? createTaskRecord(merged) : merged;
  if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(record.title)) return null;
  _props().setProperty(_getTaskPrefix() + eventId, JSON.stringify(record));
  _addToTaskIndex(eventId);
  return _assignView(record);
}

function deleteAssignmentRecord(eventId) {
  if (!eventId || !_props()) return;
  var task = _rawTaskFor(eventId);
  if (task && task.assign) {
    delete task.assign;
    _props().setProperty(_getTaskPrefix() + eventId, JSON.stringify(task));
  }
}

function listAllAssignmentRecords() {
  var out = [];
  _getTaskIndex().forEach(function (id) {
    var task = _rawTaskFor(id);
    if (!task || !task.assign || !task.title) return;
    if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(task.title)) return;
    out.push(_assignView(task));
  });
  return out;
}

function listOpenAssignmentRecords() {
  return listAllAssignmentRecords().filter(function (rec) {
    return !rec.completed;
  });
}

/**
 * Stops tracking completed assignments older than retentionDays (default 30). The task itself stays: it is the
 * record of work done; only its assignment facet is dropped.
 */
function pruneCompletedAssignments(retentionDays) {
  retentionDays = retentionDays || 30;
  var cutoff = new Date(Date.now() - retentionDays * 24 * 3600000);
  var pruned = 0;
  listAllAssignmentRecords().forEach(function (rec) {
    if (rec && rec.completed && rec.completedAt && new Date(rec.completedAt) < cutoff) {
      deleteAssignmentRecord(rec.eventId || rec.id);
      pruned++;
    }
  });
  return pruned;
}
/**
 * Unified Session Store (Sharded)
 * Keys: "PREREAD:<uid>", "REVIEW:<uid>", "DEEPWORK:<eventId>", "CATCHUP:<eventId>", etc.
 *
 * Each session record is stored under individual sharded properties (SESS:<key>)
 * to strictly prevent exceeding the Google Apps Script 9 KB (9,216 byte) property value limit.
 * Active keys are tracked in an index stored under SESSION_MAP.
 */
var SESSION_MAP_KEY = "SESSION_MAP";
var SESS_PREFIX = "SESS:";

function _getSessionPrefix() {
  return (typeof Clock !== "undefined" && Clock.isSimulation()) ? "SESS_SIM:" : SESS_PREFIX;
}

function _getSessionMapKey() {
  return (typeof Clock !== "undefined" && Clock.isSimulation()) ? "SESSION_MAP_SIM" : SESSION_MAP_KEY;
}

/**
 * Loads the complete session map from sharded storage.
 * Seamless backward-compatibility: If legacy monolithic SESSION_MAP exists, it auto-migrates.
 */
/* ── ONE RE-ENTRANT SCRIPT LOCK FOR THE MUTATORS THAT SHARE A BLOB ───────────────────────────────
   `delete_course`, `removeCustomTimeEditFeed` and `nuke` are read-modify-write over the same properties the
   sync and the satellite pass write (TIMEEDIT_UID_MAP, CUSTOM_TIMEEDIT_FEEDS, the session map), and took no
   lock. A delete that ran during a sync had its removals overwritten when the sync wrote back the copy it
   loaded earlier: the course came back while the reply said it was gone. They now take the same script lock
   the sync holds, so the two cannot interleave.

   RE-ENTRANT, because delete_course calls removeCustomTimeEditFeed and Apps Script's lock is not: a second
   tryLock from the same execution would wait out its whole timeout against a lock this execution already
   holds. The depth counter is per execution (every execution gets fresh globals), which is exactly the
   scope of the lock it guards.

   WHEN THE LOCK IS BUSY the function does not run, changes nothing, and says so via onBusy(): a busy
   answer is honest, and the caller can retry; a mutator that ran anyway is the bug. Released in a finally,
   so a throw inside cannot leave the whole app locked for the timeout. Pinned by
   scratch/overhaul/probe_f04_delete_lock.js. To become withLock in entity_registry.js (P2-1). */
var _SCRIPT_LOCK_DEPTH = 0;

/* ── A WAITING SAVE IS SEEN BY THE REPLAN (S11, 2026-11-11, the student: "the app is not saving, it is notorious for
   taking so long and sometimes not even saving") ──────────────────────────────────────────────────────────────────
   A replan holds the one script lock for 30-60 s (F-24: read, plan and write under one lock). A passport save made in
   that time waited 15 s and answered busy, and the tap was lost. A writer that cannot have the lock at once now says it
   is waiting (a script-cache stamp, renewed every 2 s while it waits, removed once it has the lock or gives up), and
   the replan gives way at its next safe point (runNewSchedulingEngine, _engineShouldYield): it stops before writing, or
   between two calendar writes, each of which is checkpointed. Every change still happens under the one lock, so no
   update can be lost between the replan and the save; the replan simply runs again after it. */
var SF_WRITER_WAITING_KEY = 'SF_WRITER_WAITING';
var SF_WRITER_WAITING_FRESH_MS = 30000;

/* ── WHO GIVES WAY (S11b, 2026-11-11: live, a save sent 6 s into a rebalance still waited ~12 s, behind the lecture
   satellite sync the rebalance runs first, which had no point at which to give way) ─────────────────────────────────
   Every long lock holder on a path the APP asked for runs in a giving-way scope and checks sfShouldYield() at its safe
   points: the satellite sync (between lectures, clusters and prunes), the engine (between its phases, the work-graph
   pass's courses, every calendar write and the mirrors), whether reached from rebalance or from an action that replans
   inline (do_today, skip_task, add_task ...). An app call is one that came in through the app's entries (callServer,
   doGet, doPost: sfMarkAppCall); a time-driven run (a trigger) never gives way. A scope that gave way REPLAN_MAX_YIELDS
   times running does not again (no starvation), and one that gave way asks for a follow-up replan (runYieldedReplan),
   which runs only if no complete replan came after it. */
var SF_YIELD_COUNT_KEY = 'SF_REPLAN_YIELDS';
var SF_MAX_YIELDS = 3;
var SF_REPLAN_DUE_KEY = 'SF_REPLAN_DUE_MS';
var _SF_APP_CALL = false;
var _SF_YIELD = null;            // the giving-way scope open in this execution: { on, yielded }
var _SF_REPLAN_PENDING = false;  // a scope gave way: the follow-up is asked for once the locks are released
function sfMarkAppCall() { _SF_APP_CALL = true; }
function sfIsAppCall() { return _SF_APP_CALL === true; }
function _sfYieldCount(delta) {
  var c = _sfLockCache();
  if (!c) return 0;
  try {
    var n = Number(c.get(SF_YIELD_COUNT_KEY)) || 0;
    if (delta === 0) return n;
    n = delta < 0 ? 0 : n + delta;
    if (n) c.put(SF_YIELD_COUNT_KEY, String(n), 600); else c.remove(SF_YIELD_COUNT_KEY);
    return n;
  } catch (e) { return 0; }
}
/* Run fn as a holder that gives way to a waiting writer when `on`. Inside an open giving-way scope an inner one that
   may give way shares it (the outer decides and counts); an inner one that may not (a run under someone else's lock)
   switches giving way off for its length. */
function sfYieldScope(on, fn) {
  var prev = _SF_YIELD;
  if (on && prev && prev.on) return fn();
  var mine = { on: !!on && _sfYieldCount(0) < SF_MAX_YIELDS, yielded: false };
  _SF_YIELD = mine;
  try {
    return fn();
  } finally {
    _SF_YIELD = prev;
    if (mine.on) {
      _sfYieldCount(mine.yielded ? 1 : -1);
      if (mine.yielded) _SF_REPLAN_PENDING = true;
    }
  }
}
/** At a safe point: should this run stop and let a waiting writer in? Once yes, yes for the rest of the scope. */
function sfShouldYield() {
  var y = _SF_YIELD;
  if (!y || !y.on) return false;
  if (y.yielded) return true;
  if (sfWriterWaiting()) { y.yielded = true; return true; }
  return false;
}
/** Has the open scope given way? */
function sfYielded() { return !!(_SF_YIELD && _SF_YIELD.yielded); }
/* After the locks are released (the app entries, the follow-up itself): a replan cut short is followed up by a
   one-shot trigger in two minutes, unless one is already waiting. Never inside a lock: creating a trigger costs time. */
function sfFlushReplanDue() {
  if (!_SF_REPLAN_PENDING) return;
  _SF_REPLAN_PENDING = false;
  var c = _sfLockCache();
  if (c) { try { c.put(SF_REPLAN_DUE_KEY, String(Date.now()), 21600); } catch (e) {} }
  try {
    if (typeof ScriptApp === 'undefined') return;
    var has = ScriptApp.getProjectTriggers().some(function (tr) { return tr.getHandlerFunction() === 'runYieldedReplan'; });
    if (!has) ScriptApp.newTrigger('runYieldedReplan').timeBased().after(120000).create();
  } catch (eTr) { if (typeof Logger !== 'undefined') Logger.log('follow-up replan not scheduled: ' + eTr); }
}
function _sfLockCache() {
  try { return (typeof CacheService !== 'undefined' && CacheService && CacheService.getScriptCache) ? CacheService.getScriptCache() : null; } catch (e) { return null; }
}
function sfSignalWriterWaiting() {
  var c = _sfLockCache();
  if (c) { try { c.put(SF_WRITER_WAITING_KEY, String(Date.now()), 60); } catch (e) {} }
}
function sfClearWriterWaiting() {
  var c = _sfLockCache();
  if (c) { try { c.remove(SF_WRITER_WAITING_KEY); } catch (e) {} }
}
/** Is a writer waiting for the script lock now? */
function sfWriterWaiting() {
  var c = _sfLockCache();
  if (!c) return false;
  try {
    var v = Number(c.get(SF_WRITER_WAITING_KEY));
    return v > 0 && Date.now() - v < SF_WRITER_WAITING_FRESH_MS;
  } catch (e) { return false; }
}
/* Take the lock as a writer: at once if it is free; else waiting in 2 s slices up to waitMs in all, saying so before
   each slice. tryLock blocks for its whole slice when it fails, so the slices add up to the time waited. */
function _sfTryLockAsWriter(lock, waitMs) {
  if (lock.tryLock(0)) return true;
  var waited = 0;
  try {
    while (waited < waitMs) {
      sfSignalWriterWaiting();
      var slice = Math.min(2000, waitMs - waited);
      if (lock.tryLock(slice)) return true;
      waited += slice;
    }
    return false;
  } finally {
    sfClearWriterWaiting();
  }
}

function _runLocked(waitMs, fn, onBusy) {
  if (_SCRIPT_LOCK_DEPTH > 0) return fn();
  if (typeof LockService === 'undefined') return fn();
  var lock = LockService.getScriptLock();
  if (!_sfTryLockAsWriter(lock, waitMs)) {
    return onBusy ? onBusy() : { status: 'busy', busy: true, message: 'Another operation is running. Nothing was changed; try again in a minute.' };
  }
  _SCRIPT_LOCK_DEPTH++;
  try {
    return fn();
  } finally {
    _SCRIPT_LOCK_DEPTH--;
    try { lock.releaseLock(); } catch (e) {}
  }
}

/* ── WHAT A MAP READ REMEMBERS, AND WHY A SAVE IS A DIFF ─────────────────────────────────────────
   Every caller does  var m = getSessionMap(); ...change one record...; saveSessionMap(m).  saveSessionMap
   used to be a whole-store REPLACE: it deleted every stored shard the caller's copy lacked, rewrote every
   shard from that copy, and replaced the index with the caller's keys. A trigger and a UI action are two
   executions, so anything the other one wrote between this read and this save -- a debt record, a
   reflection -- was erased or reverted. Nothing failed; the record was simply gone.

   Now getSessionMap remembers what each record looked like when it was read (a WeakMap keyed by the
   returned object, so nothing leaks and no caller changes), and saveSessionMap writes only the records THIS
   caller changed, deletes only the ones THIS caller removed, and merges into the CURRENT index. A map that
   was not read from getSessionMap (built by hand) has no baseline and keeps the explicit full-replace
   behaviour, which is what its author asked for. Where the SAME record is changed by both executions the
   last writer wins, which is honest and bounded; the UI mutators also take the script lock. Pinned by
   scratch/overhaul/probe_f03_session_race.js. */
var _SESSION_BASELINES = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;

function _rememberSessionBaseline(mapObj) {
  if (_SESSION_BASELINES && mapObj && typeof mapObj === 'object') {
    var snap = {};
    for (var k in mapObj) snap[k] = JSON.stringify(mapObj[k]);
    _SESSION_BASELINES.set(mapObj, snap);
  }
  return mapObj;
}

/* ── A SESSION RECORD EXISTS IF AND ONLY IF ITS SHARD EXISTS (2026-09-28, "exceeded property quota") ────────────
   The records used to be listed through an index, SESSION_MAP { __sharded__, keys }, rewritten read-modify-write on
   every save and never under a lock. A planning run reads the store once (withReadSnapshot) and can take 35 s, while
   three clock triggers and the app write meanwhile: each save wrote back the index it had read, without what the other
   executions had added. Measured on the 2026-09-25 backup: 335 SESS: shards, 16 of them in the index. The other 319
   were still stored and still read one at a time (getSessionRecord), but invisible to every list: the planner, the
   debt scan and the 7-day prune (pruneOldSessionHistory), so nothing ever removed them and the store grew until
   Script Properties hit its 500 KB total. The index is gone as a source of truth: the list IS the shards, from the
   one bulk read the old path already made, as the task store has been since P2-4e. No race can lose a record
   now; two writers of the SAME record still end last-writer-wins. SESSION_MAP is read only to recognise the legacy
   monolithic map (migrated below); a stale sharded index left in place is ignored. */
function _sessionShardsFrom(allProps, prefix) {
  var result = {};
  for (var sk in allProps) {
    if (sk.indexOf(prefix) !== 0) continue;
    try {
      result[sk.substring(prefix.length)] = JSON.parse(allProps[sk]);
    } catch (err) {
      Logger.log("[SESSION_STORE] Failed to parse shard " + sk + ": " + err);
    }
  }
  return result;
}

function getSessionMap() {
  var props = _props();
  if (!props) return {};
  var prefix = _getSessionPrefix();
  var mapKey = _getSessionMapKey();
  var rawMapProp = props.getProperty(mapKey);

  var parsedProp = null;
  if (rawMapProp) {
    try { parsedProp = JSON.parse(rawMapProp); } catch (e) { parsedProp = null; }
  }

  // the legacy monolithic map (every record in one property): migrated on read, as before
  if (parsedProp && typeof parsedProp === "object" && parsedProp.__sharded__ !== true) {
    try {
      saveSessionMap(parsedProp);   // no baseline yet: this is the explicit one-time full write that migrates
    } catch(err) {
      Logger.log("[SESSION_STORE] Auto-migration warning: " + err);
    }
    return _rememberSessionBaseline(parsedProp);
  }

  return _rememberSessionBaseline(_sessionShardsFrom(props.getProperties ? props.getProperties() : {}, prefix));
}

/* ── THE TIMEEDIT UID MAP, SHARDED (P2-4c) ────────────────────────────────────────────────────────────────────────
   It was ONE property, TIMEEDIT_UID_MAP, about 139 bytes per lecture against a 9 KB value limit: roughly 66 lectures in
   total. Measured: three courses of 30 lectures (an ordinary term) made syncTimeEdit throw "Argument too large" AFTER it
   had created all 90 calendar events, so the map that records them was never saved and the next sync could not recognise
   its own lectures. Now each course's entries live in UIDMAP:<TAG>:<n> shards of at most UIDMAP_SHARD_BYTES. The legacy
   key is still READ (entries in a shard win) until migration 3 folds it in, and every write removes the entries it
   touches from the legacy key, so the legacy blob can only shrink. These planners are pure; the accessors
   (getUidMap / saveUidMap, assignment_state.js), the integrity repair and migration 3 all use them. */
var UIDMAP_SHARD_BYTES = 7000;

function _uidParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

function _uidKeys(sim) {
  return sim ? { legacy: 'TIMEEDIT_UID_MAP_SIM', prefix: 'UIDMAP_SIM:' } : { legacy: 'TIMEEDIT_UID_MAP', prefix: 'UIDMAP:' };
}

function _uidTagOf(entryKey) {
  var s = String(entryKey);
  var i = s.indexOf(':');
  return i > 0 ? s.substring(0, i) : s;
}

/** The UID map a store snapshot holds: its UIDMAP:<TAG>:<n> shards. The single TIMEEDIT_UID_MAP blob they replaced was
    moved into them by migration 3 and is not read at run time (P8-1); only that migration reads it, through
    _uidMapWithLegacy. */
function _uidMapFromAll(all, sim) {
  return _uidShardEntries(all, sim, {});
}

/** For migration 3 only: the legacy blob first, shard entries on top. */
function _uidMapWithLegacy(all, sim) {
  return _uidShardEntries(all, sim, Object.assign({}, _uidParse(all[_uidKeys(sim).legacy], {}) || {}));
}

function _uidShardEntries(all, sim, map) {
  var k = _uidKeys(sim);
  Object.keys(all).forEach(function (pk) {
    if (pk.indexOf(k.prefix) !== 0) return;
    var shard = _uidParse(all[pk], {}) || {};
    Object.keys(shard).forEach(function (ek) { map[ek] = shard[ek]; });
  });
  return map;
}

/**
 * The writes that make the store hold `entries` for exactly the courses in `tags`: every shard of those courses is
 * rewritten from `entries` (chunked by bytes, keys sorted, so the same entries always give the same shards), shard
 * keys a course no longer needs are removed, and `dropFromLegacy` keys are taken out of the legacy blob.
 * @return {{sets:Object, removes:string[]}}
 */
function _uidPlanWrite(all, entries, tags, dropFromLegacy, sim) {
  var k = _uidKeys(sim);
  var sets = {}, removes = [];
  var wanted = {};
  (tags || []).forEach(function (tag) { wanted[tag] = []; });
  Object.keys(entries).sort().forEach(function (ek) { var tg = _uidTagOf(ek); if (wanted[tg]) wanted[tg].push(ek); });
  Object.keys(wanted).forEach(function (tag) {
    var chunks = [], cur = {}, curBytes = 2;
    wanted[tag].forEach(function (ek) {
      var piece = JSON.stringify(ek).length + JSON.stringify(entries[ek]).length + 2;
      if (curBytes + piece > UIDMAP_SHARD_BYTES && Object.keys(cur).length) { chunks.push(cur); cur = {}; curBytes = 2; }
      cur[ek] = entries[ek]; curBytes += piece;
    });
    if (Object.keys(cur).length) chunks.push(cur);
    var keep = {};
    chunks.forEach(function (ch, i) { var key = k.prefix + tag + ':' + i; keep[key] = true; sets[key] = JSON.stringify(ch); });
    Object.keys(all).forEach(function (pk) {
      if (pk.indexOf(k.prefix + tag + ':') === 0 && !keep[pk]) removes.push(pk);
    });
  });
  /* A rewritten course's shards now hold its WHOLE truth, so every legacy entry of that course goes too; otherwise an
     entry deleted from the map would come back from the legacy blob on the next read. */
  if (k.legacy in all) {
    var legacy = _uidParse(all[k.legacy], {}) || {};
    var before = Object.keys(legacy).length;
    Object.keys(legacy).forEach(function (ek) { if (wanted[_uidTagOf(ek)]) delete legacy[ek]; });
    (dropFromLegacy || []).forEach(function (ek) { delete legacy[ek]; });
    if (Object.keys(legacy).length !== before) {
      if (Object.keys(legacy).length) sets[k.legacy] = JSON.stringify(legacy); else removes.push(k.legacy);
    }
  }
  return { sets: sets, removes: removes };
}

/* ── THE TIMEEDIT UID MAP, THROUGH ACCESSORS (P2-4c) ───────────────────────────────────────────────────────────────
   getUidMap() returns the map held in the UIDMAP:<TAG>:<n> shards (see entity_registry.js) and remembers what
   it read; saveUidMap(map) writes a DIFF: only the courses whose entries changed are rewritten, from the CURRENT store
   with this caller's changes applied, so a concurrent writer's other courses are untouched (the same contract as the
   session map, F-03). A map that did not come from getUidMap is an explicit full replace. opts.sim selects the
   simulation twin (only the satellite generator ever asked for it). Every reader and writer of the old single
   TIMEEDIT_UID_MAP property goes through these now. */
var _UID_BASELINES = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;

function getUidMap(opts) {
  var sim = !!(opts && opts.sim);
  var props = _props();
  var map = props ? _uidMapFromAll(props.getProperties(), sim) : {};
  if (_UID_BASELINES) {
    var snap = {};
    for (var k in map) snap[k] = JSON.stringify(map[k]);
    _UID_BASELINES.set(map, snap);
  }
  return map;
}

function saveUidMap(map, opts) {
  var sim = !!(opts && opts.sim);
  var props = _props();
  if (!props || !map) return;
  var all = props.getProperties();
  var baseline = _UID_BASELINES ? _UID_BASELINES.get(map) : null;
  var plan;
  if (baseline) {
    var changed = [], removed = [];
    for (var k in map) if (baseline[k] !== JSON.stringify(map[k])) changed.push(k);
    for (var bk in baseline) if (!Object.prototype.hasOwnProperty.call(map, bk)) removed.push(bk);
    if (!changed.length && !removed.length) return;
    var current = _uidMapFromAll(all, sim);
    changed.forEach(function (ck) { current[ck] = map[ck]; });
    removed.forEach(function (rk) { delete current[rk]; });
    var tags = {};
    changed.concat(removed).forEach(function (x) { tags[_uidTagOf(x)] = true; });
    plan = _uidPlanWrite(all, current, Object.keys(tags), removed, sim);
    changed.forEach(function (ck) { baseline[ck] = JSON.stringify(map[ck]); });
    removed.forEach(function (rk) { delete baseline[rk]; });
  } else {
    var every = {};
    Object.keys(map).forEach(function (x) { every[_uidTagOf(x)] = true; });
    Object.keys(_uidMapFromAll(all, sim)).forEach(function (x) { every[_uidTagOf(x)] = true; });
    plan = _uidPlanWrite(all, map, Object.keys(every), Object.keys(_uidParse(all[_uidKeys(sim).legacy], {}) || {}), sim);
  }
  if (Object.keys(plan.sets).length) props.setProperties(plan.sets, false);
  plan.removes.forEach(function (rk) { props.deleteProperty(rk); });
}

/** Remove the whole UID map: the legacy blob and every shard (a full reset). */
function clearUidMap(opts) {
  var sim = !!(opts && opts.sim);
  var props = _props();
  if (!props) return 0;
  var k = _uidKeys(sim);
  var n = 0;
  Object.keys(props.getProperties()).forEach(function (pk) {
    if (pk === k.legacy || pk.indexOf(k.prefix) === 0) { props.deleteProperty(pk); n++; }
  });
  return n;
}

/**
 * Saves a session map. If the map came from getSessionMap() this is a DIFF against what was read (see
 * the note above _SESSION_BASELINES); otherwise it is an explicit full replace.
 */
function saveSessionMap(sessionMap) {
  var baseline = (_SESSION_BASELINES && sessionMap && typeof sessionMap === 'object')
    ? _SESSION_BASELINES.get(sessionMap) : null;
  if (!baseline) return _saveSessionMapReplacing(sessionMap);

  var props = _props();
  if (!props) return;
  var prefix = _getSessionPrefix();
  var mapKey = _getSessionMapKey();

  var setNow = {}, changed = [], removed = [];
  for (var k in sessionMap) {
    var json = JSON.stringify(sessionMap[k]);
    if (baseline[k] !== json) {
      if (typeof checkPropertySize === "function") checkPropertySize(prefix + k, json);
      setNow[prefix + k] = json;
      changed.push(k);
    }
  }
  for (var bk in baseline) {
    if (!Object.prototype.hasOwnProperty.call(sessionMap, bk)) removed.push(bk);
  }
  if (changed.length === 0 && removed.length === 0) return;

  // the shards are the list (see _sessionShardsFrom): nothing else to keep in step
  if (changed.length) props.setProperties(setNow, false);
  removed.forEach(function(x) { props.deleteProperty(prefix + x); });

  // what we just wrote is the new baseline, so saving this same object again is a no-op
  changed.forEach(function(x) { baseline[x] = JSON.stringify(sessionMap[x]); });
  removed.forEach(function(x) { delete baseline[x]; });
}

/**
 * The original whole-store replace: deletes every stored shard the given map lacks and rewrites the
 * index to exactly its keys. Kept for maps that were built by hand rather than read from getSessionMap,
 * and for the one-time migration of the legacy monolithic format. It cannot know what another execution
 * wrote in the meantime, which is why a map that was READ never takes this path.
 * Guarantees no property exceeds 9 KB.
 */
function _saveSessionMapReplacing(sessionMap) {
  var props = _props();
  if (!props) return;
  var prefix = _getSessionPrefix();
  var mapKey = _getSessionMapKey();
  
  sessionMap = sessionMap || {};
  var newKeys = Object.keys(sessionMap);
  
  // 1. Fetch current index/shards to find removed keys
  var rawMapProp = props.getProperty(mapKey);
  var oldKeys = [];
  if (rawMapProp) {
    try {
      var parsed = JSON.parse(rawMapProp);
      if (parsed && parsed.__sharded__ === true && Array.isArray(parsed.keys)) {
        oldKeys = parsed.keys;
      } else if (parsed && typeof parsed === "object") {
        oldKeys = Object.keys(parsed);
      }
    } catch(e) {}
  }
  // every stored shard counts, not only the ones an index named (the shards are the list, _sessionShardsFrom)
  var storedAll = props.getProperties ? props.getProperties() : {};
  for (var sk in storedAll) {
    if (sk.indexOf(prefix) === 0 && oldKeys.indexOf(sk.substring(prefix.length)) === -1) oldKeys.push(sk.substring(prefix.length));
  }
  
  // 2. Identify keys to delete
  var newKeySet = {};
  for (var i = 0; i < newKeys.length; i++) {
    newKeySet[newKeys[i]] = true;
  }
  for (var j = 0; j < oldKeys.length; j++) {
    if (!newKeySet[oldKeys[j]]) {
      props.deleteProperty(prefix + oldKeys[j]);
    }
  }
  
  // 3. Prepare shard properties
  if (newKeys.length === 0) {
    props.deleteProperty(mapKey);
    return;
  }

  var shardsToSet = {};
  for (var k in sessionMap) {
    var recordJson = JSON.stringify(sessionMap[k]);
    if (typeof checkPropertySize === "function") checkPropertySize(prefix + k, recordJson);
    shardsToSet[prefix + k] = recordJson;
  }

  // 4. Batch set all shard properties in a single roundtrip
  props.setProperties(shardsToSet, false);

  /* 5. A format marker, not a list: the shards are the list (_sessionShardsFrom). It only tells getSessionMap that
     a legacy monolithic map is no longer here to migrate. */
  props.setProperty(mapKey, JSON.stringify({ __sharded__: true, v: 2 }));
}

function _normalizeSessionKey(key) {
  if (!key) return '';
  return String(key).replace(/^(?:SESSION:|SESS:)/i, '');
}

/**
 * Retrieves a single session record from sharded storage.
 */
function getSessionRecord(key) {
  key = _normalizeSessionKey(key);
  var props = _props();
  var raw = props ? props.getProperty(_getSessionPrefix() + key) : null;
  if (raw) {
    try { return JSON.parse(raw); } catch(e) { return null; }
  }
  var fullMap = getSessionMap();
  return fullMap[key] || null;
}

/**
 * The session records, indexed by the calendar event each one belongs to.
 *
 * There are two keys for one concept and the app writes both.
 * `runNewSchedulingEngine` files a new block under the calendar event's own id;
 * the generator's chains file one under `"PREREAD:" + uid`, `"DEEPWORK:" + id`,
 * `"CATCHUP:" + id`. Both records carry `eventId` inside them, so a record knows
 * which event it belongs to even when its key does not say so.
 *
 * A reader that asked by event id could therefore only ever find the first kind.
 * A block from a chain reported no reflection, no status and no placement — the
 * fields fell through to their defaults, which look like "nothing to report"
 * rather than like "this lookup never matched", and the block card was left
 * saying nothing about a block that had plenty recorded. That is the same
 * two-vocabularies defect the container chain had, one layer down.
 *
 * Built once per reader rather than per event: `getSessionMap()` reads every
 * shard, and a day stream asks this question once per event on the day.
 */
/* The record filed under the event's own id wins (2026-10-04): a push also left an old "CALENDAR:<id>" trust contract
   with no task and no status, and whichever of the two came first in storage order was the block's record, so Today
   drew the pushed block as "General", with no work behind it. */
function getSessionIndexByEventId() {
  var map = getSessionMap();
  var out = {};
  for (var k in map) {
    var rec = map[k];
    if (rec && rec.eventId && (!out[rec.eventId] || k === rec.eventId)) out[rec.eventId] = rec;
  }
  return out;
}

/**
 * The record for one calendar event, whichever key it was filed under.
 *
 * The exact key is tried first — one property read, and it is the right answer
 * for everything the scheduling engine created — and the index is the fallback.
 */
function getSessionRecordByEventId(eventId) {
  if (!eventId) return null;
  var direct = getSessionRecord(eventId);
  if (direct) return direct;
  var idx = getSessionIndexByEventId();
  return idx[eventId] || null;
}

/**
 * Upserts a single session record into sharded storage.
 */
/* THE APP MOVED ONE OF ITS OWN BLOCKS; THAT IS NOT A DRAG (F-20).
   The engine locks a block whose calendar position and stamp both differ from what its session record says the
   engine last wrote. Every app path that re-times an engine block (reflections, do-it-now, defer, capacity
   recovery, compression, the compaction diff) calls this right after `setTime`, so the record follows the move and
   only a move made in Google Calendar itself reads as the student's. Records only an engine block (keyed by its
   event id, carrying `id`); anything else is left alone. Never throws: a move that happened is not undone by
   failing to note it. `pendingMap` is a session map the caller read EARLIER and will save afterwards: saving it
   would write the old position back over this note, so the same fields are patched into it too. */
function noteAppMovedBlock(ev, pendingMap) {
  try {
    if (!ev || typeof ev.getId !== 'function') return;
    var id = ev.getId();
    var rec = getSessionRecord(id);
    if (!rec || !rec.id) return;
    var pos = {
      startMs: ev.getStartTime().getTime(),
      endMs: ev.getEndTime().getTime(),
      lastKnownUpdated: (typeof ev.getLastUpdated === 'function') ? ev.getLastUpdated().getTime() : rec.lastKnownUpdated
    };
    upsertSessionRecord(id, pos);
    var mk = _normalizeSessionKey(id);
    if (pendingMap && pendingMap[mk]) Object.assign(pendingMap[mk], pos);
  } catch (e) {
    if (typeof Logger !== 'undefined') Logger.log('noteAppMovedBlock: ' + e);
  }
}

function upsertSessionRecord(key, record) {
  key = _normalizeSessionKey(key);
  var props = _props();
  var prefix = _getSessionPrefix();

  // the shard is the record: no shard, no record (the old fallback read the whole map to find the same answer)
  var existingRaw = props ? props.getProperty(prefix + key) : null;
  var existing = null;
  try { existing = existingRaw ? JSON.parse(existingRaw) : null; } catch (e) { existing = null; }

  var merged = Object.assign(existing || {}, record);
  var shardJson = JSON.stringify(merged);
  if (typeof checkPropertySize === "function") checkPropertySize(prefix + key, shardJson);
  props.setProperty(prefix + key, shardJson);

  return merged;
}

/**
 * Removes a single session record from sharded storage.
 */
function removeSessionRecord(key) {
  var props = _props();
  if (!props) return;
  var prefix = _getSessionPrefix();
  // deleting the shard IS removing the record (the shards are the list, _sessionShardsFrom)
  props.deleteProperty(prefix + _normalizeSessionKey(key));
}

/**
 * Completely purges all session shards and index.
 */
function clearSessionMap() {
  var props = _props();
  if (!props) return;
  var prefix = _getSessionPrefix();
  var allProps = props.getProperties();
  for (var k in allProps) {
    if (k.indexOf(prefix) === 0) {
      props.deleteProperty(k);
    }
  }
  props.deleteProperty(_getSessionMapKey());
}

/**
 * Records schedule debt into SESSION_MAP so the triage / catch-up engine
 * will automatically schedule 50m [DEBT CATCH-UP] blocks for it.
 */
function recordScheduleDebt(course, minutes, reason, customKey) {
  if (!minutes || minutes <= 0) return;
  // S06: a self-taught course's lecture owes nothing, whoever notices it was missed
  if (customKey && String(customKey).indexOf('LECTURE_DEBT:') === 0 && lectureSelfTaught(course, String(customKey).slice(13))) return;
  var courseName = course || "General";
  var key = customKey || ("DEBT_" + Date.now() + "_" + Math.floor(Math.random() * 10000));
  upsertSessionRecord(key, {
    sessionType: "manual_debt",
    course: courseName,
    debtMinutes: Math.round(minutes),
    reflection: "stuck",
    reflectionProcessed: true,
    reason: reason || "Schedule debt",
    createdAt: new Date().toISOString()
  });
  Logger.log("[DEBUG-DEBT] Recorded " + Math.round(minutes) + "m debt for [" + courseName + "]: " + (reason || ""));
}

/* LECTURE MODE (S06). A course is 'attend' (unset: today's planner) or 'self' (self-taught: its lectures are optional,
   carry no pre-read or review, and owe nothing). One lecture of a self-taught course can still be one the student
   goes to: a single tap (mark_lecture 'attended') writes LECATT:<calendar event id>, and that lecture is an attend
   lecture from then on. Mandatory sessions are passport moments and keep their rank either way (moments.js). */
function lectureModeFor(course) {
  var rec = course ? getCoursePolicyRecord(course) : null;
  if (!course) return 'attend';
  if (rec && (rec.lectureMode === 'self' || rec.lectureMode === 'attend')) return rec.lectureMode;
  return (typeof LECTURE_MODE_DEFAULT !== 'undefined' && LECTURE_MODE_DEFAULT === 'self') ? 'self' : 'attend';
}
function isLectureAttended(eventId) {
  return !!(eventId && _props() && _props().getProperty('LECATT:' + eventId));
}
function lectureSelfTaught(course, eventId) {
  return lectureModeFor(course) === 'self' && !isLectureAttended(eventId);
}

/* SKIPPED LECTURES (2026-09-28: "be able to skip lectures and focus on studying something ... preread and review
   removed, that time can be used for other studies like exam, but debt is accumulated, but don't be annoying about
   recovering it"). mark_lecture 'skipped' writes the lecture's LECTURE_DEBT:<calendar event id> record with
   skipped + quiet. One record, read by four places: the planner's busy time (the slot is free), the satellite
   generator (no pre-read, no review), the clash detector (a skipped lecture is not "missed" again) and the debt scan
   (owed, listed, but never placed as catch-up on its own: quiet). Undo ('attended') removes the record. */
function skippedLectureIdSet() {
  var out = {};
  var sm = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  for (var k in sm) {
    if (k.indexOf('LECTURE_DEBT:') === 0 && sm[k] && sm[k].skipped) out[k.slice(13)] = true;
  }
  return out;
}

/**
 * Repository interfaces abstracting domain persistent storage (Item 4.3).
 * Decouples core business logic from PropertiesService, enabling pluggable
 * storage backends (e.g. Supabase, Firebase, or Postgres in standalone migrations).
 */
var AssignmentRepository = {
  get: getAssignmentRecord,
  save: upsertAssignmentRecord,
  delete: deleteAssignmentRecord,
  listAll: listAllAssignmentRecords,
  listOpen: listOpenAssignmentRecords,
  pruneCompleted: pruneCompletedAssignments
};

var SessionRepository = {
  get: getSessionRecord,
  save: upsertSessionRecord,
  delete: removeSessionRecord,
  getAll: getSessionMap,
  saveAll: saveSessionMap,
  clearAll: clearSessionMap,
  recordDebt: recordScheduleDebt
};

/**
 * Reality-Plan Drift Sentinel:
 * Updates assignment drift state upon logging reflections (#stuck vs #flow/#resolved).
 * Escalates across 3 tiers (0: Normal, 1: Lock with Override Available, 2: Relapse with Override Revoked).
 */
function updateAssignmentDriftState(dwEventId, reflectionType) {
  if (!dwEventId || typeof listOpenAssignmentRecords !== 'function') return;
  var openRecords = listOpenAssignmentRecords();
  var assn = null;
  for (var i = 0; i < openRecords.length; i++) {
    if ((openRecords[i].deepWorkEventIds || []).indexOf(dwEventId) !== -1) {
      assn = openRecords[i];
      break;
    }
  }
  if (!assn) return;

  if (reflectionType === 'stuck') {
    var nextStuck = (assn.consecutiveStuck || 0) + 1;
    var nextTier = assn.driftTier || 0;
    var nextLocked = assn.driftLocked || false;
    var nextOverride = assn.overrideTokens || 0;

    if (nextStuck >= 2) {
      if (nextTier === 0) {
        // Tier 1: Initial Drift Lock
        nextTier = 1;
        nextLocked = true;
        Logger.log("[DRIFT-SENTINEL] 🟡 Tier 1 Drift Lock triggered for [" + (assn.course || "") + "] " + assn.title + " (" + nextStuck + " consecutive stuck sessions). Override available.");
      } else {
        // Tier 2: Relapse! Override failed.
        nextTier = 2;
        nextLocked = true;
        nextOverride = 0; // Revoke override
        Logger.log("[DRIFT-SENTINEL] 🔴 Tier 2 Relapse triggered for [" + (assn.course || "") + "] " + assn.title + ". Override revoked. Handledning required.");
      }
    }
    upsertAssignmentRecord(assn.eventId, {
      consecutiveStuck: nextStuck,
      driftTier: nextTier,
      driftLocked: nextLocked,
      overrideTokens: nextOverride
    });
  } else if (reflectionType === 'flow' || reflectionType === 'resolved') {
    if (assn.consecutiveStuck > 0 || assn.driftLocked) {
      Logger.log("[DRIFT-SENTINEL] 🟢 Breakthrough reflection (" + reflectionType + ") for [" + (assn.course || "") + "] " + assn.title + ". Unlocking task.");
    }
    upsertAssignmentRecord(assn.eventId, {
      consecutiveStuck: 0,
      driftTier: 0,
      driftLocked: false,
      overrideTokens: 0
    });
  }
}

function grantAssignmentOverrideToken(eventId) {
  var rec = getAssignmentRecord(eventId);
  if (!rec) return false;
  if (rec.driftTier >= 2) {
    Logger.log("[DRIFT-SENTINEL] 🚫 Cannot grant override in Tier 2 (Relapse). Handledning required.");
    return false;
  }
  upsertAssignmentRecord(eventId, {
    overrideTokens: (rec.overrideTokens || 0) + 1,
    driftLocked: false
  });
  Logger.log("[DRIFT-SENTINEL] ⚡ Granted 1 override token for [" + (rec.course || "") + "] " + rec.title);
  return true;
}

function anchorAssignmentToHandledning(eventId, handledningEventId) {
  var rec = getAssignmentRecord(eventId);
  if (!rec) return false;
  upsertAssignmentRecord(eventId, {
    handledningEventId: handledningEventId,
    driftLocked: true
  });
  if (typeof Logger !== 'undefined') Logger.log("[DRIFT-SENTINEL] 🙋 Anchored [" + (rec.course || "") + "] " + rec.title + " to Handledning session " + handledningEventId);
  return true;
}

/**
 * Returns all active session records from sharded storage.
 */
function listAllSessionRecords() {
  var map = getSessionMap();
  return Object.keys(map).map(function(k) { return map[k]; });
}

/** Study slots the student deleted today that are still ahead: the planner keeps them empty until they pass
    (tombstones, F-27). Today says so, with a way to give the time back (release_cleared_slots). */
function clearedSlotsToday(nowMs) {
  nowMs = nowMs || ((typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now());
  var d = new Date(nowMs), end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  var rows = [], min = 0;
  (listAllSessionRecords() || []).forEach(function (r) {
    if (!r || r.status !== 'user_deleted' || !(r.endMs > nowMs) || !(r.startMs < end)) return;
    rows.push({ key: r.id || r.eventId, startMs: r.startMs, endMs: r.endMs });
    min += Math.round((r.endMs - Math.max(r.startMs, nowMs)) / 60000);
  });
  /* what the slots are kept from (DELETED_SLOT_SCOPE): 'all' keeps them empty; 'work' (the default) keeps only the
     deleted work out, so nothing is "kept empty" and Today does not say so (2026-10-02) */
  var scope = 'work';
  try { var pol = (typeof getSystemPolicies === 'function') ? getSystemPolicies() : null; if (pol && String(pol.DELETED_SLOT_SCOPE) === 'all') scope = 'all'; } catch (eSc) {}
  return { count: rows.length, minutes: min, slots: rows.slice(0, 20), scope: scope };
}

/**
 * THE RECAP: what the student did with the plan (2026-09-27, living the week forward).
 * A day's study blocks, from their session records: planned, done (ticked), missed (their time passed, not ticked;
 * their work was never credited, so the planner has already put it back). A block the planner itself removed or
 * moved (engine_deleted), or the student moved or deleted, is not "planned" for that day. The streak counts days, back
 * from yesterday, on which every planned block was done; a day with nothing planned neither extends nor breaks it.
 * @return {{today:Object, yesterday:Object|null, days:Array, streakDays:number}}
 */
var _RECAP_GONE = { engine_deleted: 1, user_deleted: 1, pushed: 1, moved: 1, vacated: 1 };
function studyRecap(nowMs) {
  nowMs = nowMs || ((typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now());
  var dayOf = function (ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  // calendar days, not 24 h steps: the night the clocks change a day is 23 or 25 h, and today - 24 h is not yesterday's key
  var dayAdd = function (k, n) { var d = new Date(k); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime(); };
  var today = dayOf(nowMs);
  var byDay = {};
  (listAllSessionRecords() || []).forEach(function (r) {
    if (!r || !(r.startMs > 0) || !(r.endMs > r.startMs) || _RECAP_GONE[r.status]) return;
    if (r.sessionType && r.sessionType !== 'study') return;   // catch-up, pre-reads and reviews have their own ledgers
    if (typeof isStudyBlockTitle === 'function' && r.title && !isStudyBlockTitle(r.title)) return;
    var k = dayOf(r.startMs);
    if (k < dayAdd(today, -14) || k > today) return;
    var d = byDay[k] || (byDay[k] = { dayMs: k, planned: 0, done: 0, missed: 0, doneMin: 0, plannedMin: 0, missedTitles: [], missedTaskIds: [] });
    var min = Math.round((r.endMs - r.startMs) / 60000);
    d.planned++; d.plannedMin += min;
    if (r.status === 'completed') { d.done++; d.doneMin += min; }
    else if (r.endMs <= nowMs) { d.missed++; if (d.missedTitles.length < 4) { d.missedTitles.push(String(r.title || '').replace(/^🎯\s*/, '')); d.missedTaskIds.push(r.taskId || null); } }   // the task id lets the app name it by its label (2026-10-02)
  });
  var streak = 0;
  for (var k2 = dayAdd(today, -1); k2 >= dayAdd(today, -14); k2 = dayAdd(k2, -1)) {
    var dd = byDay[k2];
    if (!dd || !dd.planned) continue;
    if (dd.done === dd.planned) streak++; else break;
  }
  var days = [];
  for (var k3 = dayAdd(today, -6); k3 <= today; k3 = dayAdd(k3, 1)) days.push(byDay[k3] || { dayMs: k3, planned: 0, done: 0, missed: 0, doneMin: 0, plannedMin: 0, missedTitles: [] });
  /* exams sat yesterday: the morning after, the recap says it (a sitting is a milestone, not a silent date passing) */
  var satYesterday = [];
  try {
    (typeof listAllTaskRecords === 'function' ? listAllTaskRecords() : []).forEach(function (t) {
      if (!t || t.kind !== 'exam' || t.examRole === 'not_mine' || t.completedReason === 'merged' || t.examRole === 'deferred') return;
      var dm = Number(t.dueAtMs);
      if (dm >= dayAdd(today, -1) && dm < today) satYesterday.push(String(t.title || '').replace(/^\[[^\]]*\]\s*/g, ''));
    });
  } catch (eSat) {}
  return { today: byDay[today] || days[days.length - 1], yesterday: byDay[dayAdd(today, -1)] || null, days: days, streakDays: streak,
    examsYesterday: satYesterday.slice(0, 3) };
}

// ════════════════════════════════════════════════════════════════
// TASK:<id> SHARDED STORAGE
// ════════════════════════════════════════════════════════════════
var TASK_PREFIX = 'TASK:';
var TASK_INDEX_KEY = 'TASK_INDEX';

function _getTaskPrefix() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'TASK_SIM:' : TASK_PREFIX;
}

function _getTaskIndexKey() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'TASK_INDEX_SIM' : TASK_INDEX_KEY;
}

/* A TASK IS BUILT ONCE PER STORE STATE (2026-10-12, the student: "the loading times are ridiculous ... the bar moving
   and never ending"). One replan on the 2026-10-10 snapshot listed every task 101 times and so built 31 tasks 3,149
   times: each build resolves the course, its policy chain and the classifier (11,029 classifier runs), 2.9 s of the
   replan's 4.1 s in Node and several times that on Apps Script. Inside a read snapshot a built task is kept beside the
   stored text it came from and the snapshot's write count; any write to the store, or different text, builds it again.
   Every caller gets its own copy, so a caller that edits the record it was handed cannot change the next one's. */
function _cloneTaskRec(v) {
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(_cloneTaskRec);
  var o = {};
  for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = _cloneTaskRec(v[k]);
  return o;
}

function getTaskRecord(taskId) {
  if (!taskId) return null;
  var raw = _props() ? _props().getProperty(_getTaskPrefix() + taskId) : null;
  if (!raw) return null;
  var memo = _scopedPropertiesStore && _scopedPropertiesStore.__taskMemo;
  if (memo) {
    var gen = _scopedPropertiesStore.__gen();
    var hit = memo[taskId];
    if (hit && hit.gen === gen && hit.raw === raw) return _cloneTaskRec(hit.rec);
    var rec = _buildTaskRecord(raw);
    memo[taskId] = { gen: gen, raw: raw, rec: rec };
    return _cloneTaskRec(rec);
  }
  return _buildTaskRecord(raw);
}

function _buildTaskRecord(raw) {
  try {
    var parsed = JSON.parse(raw);
    /* A study block that leaked into the task store is not a task: report it as absent. It used to be
       DELETED here, in the lowest-level reader, which every list and every scheduler pass goes
       through -- so a read destroyed the record. It stays in the store; repairAssignmentStore() finds
       it through _getRawTaskRecord and removes it when asked. */
    if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(parsed.title)) {
      return null;
    }
    return (typeof createTaskRecord === 'function') ? createTaskRecord(parsed) : parsed;
  } catch(e) {
    return null;
  }
}

/**
 * safeCreateOrUpdateTaskRecord — Single Authoritative Gateway for TASK:<id> writes.
 *
 * Does not create a NEW duplicate of a task that already exists:
 * 1. Matches by an exact id, else by natural key (_taskNaturalKey): course + the WHOLE normalised
 *    title. Never by a fragment of the title ("Lab 1" is not "Lab 10", "Tentamen" is not "Omtentamen").
 * 2. If an existing record matches:
 *    - Reuses its ID.
 *    - Merges the new taskData into it.
 *    - DELETES NOTHING. Exact duplicates that already exist are collapsed for display by
 *      listAllTaskRecords and removed only by the explicit repairAssignmentStore().
 * 3. If no matching record found:
 *    - Creates the task record under taskData.id.
 * 4. Returns the authoritative task record.
 */
function safeCreateOrUpdateTaskRecord(taskData) {
  if (!taskData) return null;
  if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(taskData.title)) {
    return null;
  }
  var naturalKey = _taskNaturalKey(taskData);
  var allRecords = listAllTaskRecords();

  /* THE NATURAL KEY IS THE WHOLE NORMALISED TITLE, NOT A FRAGMENT OF IT.
     This used to also match when one title CONTAINED the other, so "tentamen" swallowed "omtentamen"
     and "lab 1" swallowed "lab 10" -- and the code then rewrote the first record with the second's
     text and deleted the rest. Adding "Lab 10" renamed "Lab 1" out of existence. An id match wins over
     a key match; nothing is deleted here. Exact duplicates are collapsed for display by
     listAllTaskRecords and removed only by the explicit repairAssignmentStore. */
  var byId = null, byKey = null;
  for (var i = 0; i < allRecords.length; i++) {
    var r = allRecords[i];
    if (taskData.id && r.id === taskData.id) { byId = r; break; }
    if (!byKey && _taskNaturalKey(r) === naturalKey) byKey = r;
  }
  var primaryRecord = byId || byKey || null;
  var authoritativeId = primaryRecord ? primaryRecord.id : (taskData.id || ("TASK_" + Date.now()));

  var patch = Object.assign({}, primaryRecord || {}, taskData, { id: authoritativeId });
  return upsertTaskRecord(authoritativeId, patch);
}

function upsertTaskRecord(taskId, patch) {
  if (!taskId) return null;
  if (patch && typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(patch.title)) {
    return null;
  }
  var key = _getTaskPrefix() + taskId;
  var existing = getTaskRecord(taskId);
  var rawData = Object.assign({}, existing || {}, patch || {}, { id: taskId });
  // a real deadline arriving in the patch replaces an assumed one, and the "assumed" mark goes with it
  if (patch && typeof patch.dueAtMs === 'number' && patch.dueAtAssumed !== true) delete rawData.dueAtAssumed;
  if (patch && patch.dueAtMs === null) { delete rawData.dueAtMs; delete rawData.dueAtAssumed; }
  /* Every task carries an assignment facet (the old mirror gave every task an ASSIGN: record). The facet on the
     STORED record wins over getTaskRecord's normalised view, which may not carry it. */
  var storedForFacet = _rawTaskFor(taskId);
  rawData.assign = (patch && patch.assign) || (storedForFacet && storedForFacet.assign) || {};

  var record = (typeof createTaskRecord === 'function')
    ? createTaskRecord(rawData)
    : rawData;

  if (_props()) _props().setProperty(key, JSON.stringify(record));
  _addToTaskIndex(taskId);

  /* No second store to mirror into any more (P2-4b): the assignment facet lives on this record, and is kept below. */
  return record;
}

/**
 * Remove a task record, and the legacy `ASSIGN:` mirror of it.
 *
 * Both stores, or neither is really gone. `getTaskRecord` falls back to the
 * legacy assignment store when the sharded `TASK:` key is absent, so deleting
 * only the sharded copy left the legacy one to answer the next read — the item
 * came back. Every caller that appeared to delete a task was deleting a copy:
 * the two cleanup paths in module6 passed `deleteAssignmentRecord` alongside
 * this one to paper over it, and every other caller leaked.
 *
 * Doing it here rather than at the call sites is the point. A delete control
 * that reports success over a write that did not stick is worse than no delete
 * control, and the caller cannot be relied on to remember the second store.
 */
function deleteTaskRecord(taskId) {
  if (!taskId) return;
  if (_props()) _props().deleteProperty(_getTaskPrefix() + taskId);
  _removeFromTaskIndex(taskId);
  if (typeof deleteAssignmentRecord === 'function') {
    try { deleteAssignmentRecord(taskId); } catch (e) {}
  }
}

// Alias for backward compatibility
var removeTaskRecord = deleteTaskRecord;

function listAllTaskRecords() {
  var index = _getTaskIndex();
  var records = index.map(function(id) { return getTaskRecord(id); }).filter(Boolean);
  if (records.length === 0 && typeof listAllAssignmentRecords === 'function') {
    records = listAllAssignmentRecords().map(function(a) {
      return {
        id: a.eventId || a.id,
        course: a.course || "General",
        title: a.title || "Assignment",
        kind: /exam/i.test(a.title || "") ? "exam" : "assignment",
        dueAtMs: a.dueAtMs || (a.dueAt ? new Date(a.dueAt).getTime() : (typeof assumedDueAtMs === 'function' ? assumedDueAtMs() : Date.now() + 7 * 86400000)),
        dueAtAssumed: !(a.dueAtMs || a.dueAt) || undefined,
        estHours: a.estHours || a.totalHours || 4.0,
        completedChunks: a.completedChunks || 0,
        totalChunks: (typeof hoursToChunks === 'function')
          ? hoursToChunks(a.estHours || a.totalHours || 4.0, a.course)
          : Math.ceil((a.estHours || a.totalHours || 4.0) * 60 / 50),
        completed: !!a.completed,
        completedAt: a.completedAt || null
      };
    });
  }

  /* ── THIS IS A VIEW, AND A VIEW WRITES NOTHING ───────────────────────────────
     It used to delete records as it listed them: study-block leftovers, "auto-minted resits", and
     "duplicates" found by a canonical signature that drops digits, so "Lab 1" and "Lab 2" of one
     course were the same task and the second was deleted. It also rewrote a record's course. This runs
     on every UI open (get_cockpit_state) and inside the scheduler's task read, so merely looking at the
     app could destroy a student's work, and a transient failure could too.

     Now: junk is filtered out of the RESULT, exact duplicates are collapsed in the RESULT (progress
     merged in memory only), a wrong-looking course is corrected in the RESULT, and the store is left
     byte-identical. Removing the residue is repairAssignmentStore(), which is explicit and dry-run by
     default. Pinned by scratch/overhaul/probe_f07_reads_pure.js. */
  records = records.filter(function(r) {
    if (!r || !r.title) return false;
    if (_isLeakedStudyBlockTaskRecord(r)) return false;
    if (_isAutoMintedResitTaskRecord(r)) return false;
    return true;
  });
  records.forEach(function(r) {
    var fixed = _correctedCourseForTaskRecord(r);
    if (fixed) r.course = fixed;
  });

  var seenKeys = {};
  var deduped = [];
  for (var i = 0; i < records.length; i++) {
    var rec = records[i];
    /* A task the app closed itself because it was the same work as another (merged into it, its passport item
       removed, not the student's exam) is listed but never collapsed with a namesake: its "done" would otherwise
       mark the real, open task done (W1: the passport's placeholder "Lab 1" merged into Work's "Lab 1"). */
    if (rec.completed && _TASK_MACHINE_CLOSED[rec.completedReason]) { deduped.push(rec); continue; }
    var naturalKey = _taskNaturalKey(rec);
    if (seenKeys[naturalKey]) {
      var kept = seenKeys[naturalKey];
      kept.completedChunks = Math.max(kept.completedChunks || 0, rec.completedChunks || 0);
      if (rec.completed) kept.completed = true;
    } else {
      seenKeys[naturalKey] = rec;
      deduped.push(rec);
    }
  }

  return deduped;
}

var _TASK_MACHINE_CLOSED = { merged: 1, removed_from_passport: 1, not_mine: 1 };

/* The identity of a task for matching and de-duplication: the course and the WHOLE title, normalised for
   case, tag prefixes ([DEADLINE], [EXAM], [anything]) and "#3h" hour markers. Digits and words are kept:
   "Lab 1" and "Lab 10" are different tasks. (The canonical signature this replaced dropped digits.) */
function _taskNaturalKey(rec) {
  var course = String((rec && rec.course) || "General").trim().toLowerCase();
  var title = String((rec && rec.title) || "")
    .replace(/^\[(?:DEADLINE|EXAM)\]\s*/i, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/#[\w\.-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return course + "::" + title;
}

/* A study block that leaked into the task store. */
function _isLeakedStudyBlockTaskRecord(r) {
  if (!r) return false;
  return /^🎯|\[STUDY\]|\bDeep Work\b/i.test(r.title || "") || /^🎯|\[STUDY\]|\bDeep Work\b/i.test(r.course || "")
    || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(r.title));
}

/* The stored JSON exactly as written: parsed, never normalised, never filtered, never deleted. The repair
   needs this because getTaskRecord deliberately reports a leaked study block as absent. */
function _getRawTaskRecord(taskId) {
  if (!taskId || !_props()) return null;
  var raw = _props().getProperty(_getTaskPrefix() + taskId);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/* AN AUTO-MINTED RESIT. `syncCalendarExamsAndTasks` no longer mints a task from an Omtentamen event,
   but records it already minted sit in the store as 20-hour exam deliverables for a date that has
   passed. The guard is narrow on purpose: only the two auto-minters' sources (`calendar_scan`,
   `timeedit_sync`), plus the pre-source `General: Omtentamen` vintage. A hand-typed "Omtentamen" carries
   no source and is the user's own deliverable; a previous revision deleted those. */
function _isAutoMintedResitTaskRecord(r) {
  if (!r) return false;
  if (!((typeof isResitTitle === "function") && isResitTitle(r.title || ""))) return false;
  /* the re-exam study the exam plan made (on the re-exam's own event id) is the student's work, never residue */
  if (r.examRole === 'resit_prep') return false;
  return r.source === 'calendar_scan' || r.source === 'timeedit_sync'
    || (r.title || "").indexOf('General: Omtentamen') !== -1;
}

/* The course a record SHOULD carry when its stored one is an unparsed title, or null if it is fine. */
function _correctedCourseForTaskRecord(r) {
  if (!r || !r.course || typeof extractCourseTag !== 'function') return null;
  if (!(/^Exam\s*:/i.test(r.course) || r.course.length > 20)) return null;
  var fixed = extractCourseTag(r.title || r.course);
  return (fixed && fixed !== r.course && fixed !== 'General') ? fixed : null;
}

/* A container record that is residue rather than the user's structure: a study block or "Exam:" string
   that was minted as a course seat, or a `course_<tag>` seat for a tag the user is not enrolled in
   (the phantom-course residue, e.g. minted from "Sleep · 8h"). `cat_`, `custom_` and `root` are the
   user's own structure and are never judged by course membership. */
function _isJunkContainerRecord(rec) {
  if (!rec || !rec.id) return false;
  if (/^course_🎯|^course_exam:/i.test(rec.id) || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(rec.id))) return true;
  if (typeof isEnrolledCourseTag === 'function' && String(rec.id).indexOf('course_') === 0) {
    var enrollTag = String(rec.courseFilter || String(rec.id).substring('course_'.length)).trim();
    if (enrollTag && !isEnrolledCourseTag(enrollTag)) return true;
  }
  return false;
}

/**
 * THE ONLY PLACE THE RESIDUE OF OLD BUGS IS REMOVED. Explicit, and a DRY RUN unless opts.dryRun === false,
 * so it reports what it would do and does nothing until asked. Reads never call this.
 *
 * Covers what the list functions used to delete as a side effect of being read: leaked study blocks,
 * auto-minted resits, exact duplicate tasks (progress merged into the survivor and PERSISTED, which the
 * old in-memory merge never did), wrong-looking courses, junk container seats, and course policies filed
 * under a study-block title. Task duplicates are judged by _taskNaturalKey, so Lab 1 / Lab 2 / Lab 10 are
 * never merged. Wired to an apiCall action by P2-1 (integrityScan / repairIntegrity).
 *
 * @param {{dryRun?: boolean}} [opts]
 * @return {{dryRun:boolean, status:string, tasks:{delete:Array,fixCourse:Array,merge:Array}, containers:{delete:Array}, policies:{delete:Array}}}
 */
function repairAssignmentStore(opts) {
  var dryRun = !(opts && opts.dryRun === false);
  var report = { dryRun: dryRun, status: 'ok', tasks: { delete: [], fixCourse: [], merge: [] },
                 containers: { delete: [] }, policies: { delete: [] } };
  var lock = null;
  if (!dryRun && typeof LockService !== 'undefined') {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) { report.status = 'busy'; return report; }
  }
  try {
    // 1. tasks: read the RAW records (getTaskRecord), not the filtered view
    var live = [];
    _getTaskIndex().forEach(function(id) {
      var rawRec = _getRawTaskRecord(id);
      if (!rawRec) return;
      if (_isLeakedStudyBlockTaskRecord(rawRec)) { report.tasks.delete.push({ id: id, title: rawRec.title, reason: 'leaked study block' }); return; }
      if (_isAutoMintedResitTaskRecord(rawRec)) { report.tasks.delete.push({ id: id, title: rawRec.title, reason: 'auto-minted resit' }); return; }
      var r = getTaskRecord(id);
      if (r) live.push(r);
    });
    live.forEach(function(r) {
      var fixed = _correctedCourseForTaskRecord(r);
      if (fixed) report.tasks.fixCourse.push({ id: r.id, from: r.course, to: fixed });
    });
    var groups = {};
    live.forEach(function(r) { (groups[_taskNaturalKey(r)] = groups[_taskNaturalKey(r)] || []).push(r); });
    Object.keys(groups).forEach(function(k) {
      var g = groups[k];
      if (g.length < 2) return;
      // survivor: the FIRST in index order (the oldest, so its id is the stable one); the apply step below
      // persists the best progress of the group onto it.
      var keeper = g[0];
      for (var i = 1; i < g.length; i++) {
        report.tasks.merge.push({ keep: keeper.id, remove: g[i].id, title: g[i].title });
      }
    });

    // 2. containers and policies (the same residue listAllContainers used to delete while listing)
    _getContainerIndex().forEach(function(id) {
      var rec = null;
      try { rec = getContainerRecord(id); } catch (e) { rec = null; }
      if (rec && _isJunkContainerRecord(rec)) report.containers.delete.push({ id: rec.id, reason: 'junk or unenrolled course seat' });
    });
    if (typeof listAllCoursePolicies === 'function') {
      listAllCoursePolicies().forEach(function(cp) {
        if (cp && cp.courseId && typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(cp.courseId)) {
          report.policies.delete.push({ id: cp.courseId, reason: 'policy filed under a study-block title' });
        }
      });
    }

    if (dryRun) return report;

    report.tasks.delete.forEach(function(d) {
      deleteTaskRecord(d.id);
      if (typeof deleteAssignmentRecord === 'function') deleteAssignmentRecord(d.id);
    });
    report.tasks.fixCourse.forEach(function(f) { upsertTaskRecord(f.id, { course: f.to }); });
    report.tasks.merge.forEach(function(m) {
      var keeper = getTaskRecord(m.keep), dup = getTaskRecord(m.remove);
      if (keeper && dup) {
        upsertTaskRecord(m.keep, {
          completedChunks: Math.max(keeper.completedChunks || 0, dup.completedChunks || 0),
          completed: !!(keeper.completed || dup.completed)
        });
      }
      deleteTaskRecord(m.remove);
      if (typeof deleteAssignmentRecord === 'function') deleteAssignmentRecord(m.remove);
    });
    report.containers.delete.forEach(function(c) { deleteContainerRecord(c.id); });
    report.policies.delete.forEach(function(p) { if (typeof deleteCoursePolicyRecord === 'function') deleteCoursePolicyRecord(p.id); });
    return report;
  } finally {
    if (lock) { try { lock.releaseLock(); } catch (e) {} }
  }
}

function listOpenTaskRecords() {
  return listAllTaskRecords().filter(function(r) { return !r.completed; });
}

/* ── THE LIST IS THE RECORDS (P2-4e) ────────────────────────────────────────────────────────────────────────────────
   TASK_INDEX, OVERRIDE_INDEX, COURSE_INDEX and CONTAINER_INDEX were each ONE property listing every id of the family.
   Measured: about 40 bytes per task id, so the 9 KB limit was reached at the 220th task, and completed tasks are never
   pruned: a long-term student would eventually be unable to add one. The arrays could also drift from the records
   (index_dangling / record_unindexed). Now the ids come from a scan of the family's key prefix, ordered by createdAt then
   id, which is the old insertion order the "first one wins" dedup rules rely on. Adding to and removing from an index are
   no-ops. Inside a read snapshot (withReadSnapshot) the scan costs no round trip. Migration 4 deletes the old arrays.
   The session store keeps its index (actively pruned, far from the limit). */
function _prefixIds(prefix, legacyIndexKey) {
  var p = _props();
  if (!p) return [];
  var all;
  if (typeof p.getProperties === 'function') {
    all = p.getProperties();
  } else if (typeof p.getKeys === 'function') {
    /* A store without bulk reads (only hand-built test stubs; Apps Script always has getProperties): scan its keys. */
    all = {};
    p.getKeys().forEach(function (key) { if (key.indexOf(prefix) === 0) all[key] = p.getProperty(key); });
  } else {
    try { return JSON.parse(p.getProperty(legacyIndexKey) || '[]') || []; } catch (e) { return []; }
  }
  var rows = [];
  for (var k in all) {
    if (k.indexOf(prefix) !== 0) continue;
    var ts = 0;
    try { var rec = JSON.parse(all[k]); ts = Date.parse(rec && rec.createdAt) || 0; } catch (e) { ts = 0; }
    rows.push([k.substring(prefix.length), ts]);
  }
  rows.sort(function (a, b) { return (a[1] - b[1]) || (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0)); });
  return rows.map(function (r) { return r[0]; });
}

function _getTaskIndex() {
  return _prefixIds(_getTaskPrefix(), _getTaskIndexKey());
}

function _addToTaskIndex(taskId) { /* no-op: the list is the records (P2-4e) */ }

function _removeFromTaskIndex(taskId) { /* no-op: the list is the records (P2-4e) */ }


// ════════════════════════════════════════════════════════════════
// OVERRIDE:<id> SHARDED STORAGE
// ════════════════════════════════════════════════════════════════
var OVERRIDE_PREFIX = 'OVERRIDE:';
var OVERRIDE_INDEX_KEY = 'OVERRIDE_INDEX';

function _getOverridePrefix() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'OVERRIDE_SIM:' : OVERRIDE_PREFIX;
}

function _getOverrideIndexKey() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'OVERRIDE_INDEX_SIM' : OVERRIDE_INDEX_KEY;
}

function getOverrideRecord(eventId) {
  if (!eventId) return null;
  var raw = _props() ? _props().getProperty(_getOverridePrefix() + eventId) : null;
  return raw ? JSON.parse(raw) : null;
}

/**
 * Write a whole override record. The one place the record's bytes are set.
 *
 * Split out of `upsertOverrideRecord` because a MERGE cannot express a removal:
 * `upsertOverrideRecord(id, patch)` merges into whatever is already stored, so
 * deleting a key from a record in hand and writing it back is undone by the
 * merge. `clearInstancePolicy` needs the write, not the merge.
 */
function writeOverrideRecord(eventId, rec) {
  if (!eventId || !rec) return null;
  var merged = Object.assign({}, rec, { updatedAt: new Date().toISOString() });
  if (_props()) _props().setProperty(_getOverridePrefix() + eventId, JSON.stringify(merged));
  _addToOverrideIndex(eventId);
  return merged;
}

function upsertOverrideRecord(eventId, patch) {
  if (!eventId) return null;
  var existing = getOverrideRecord(eventId) || { eventId: eventId, createdAt: new Date().toISOString() };
  return writeOverrideRecord(eventId, Object.assign(existing, patch));
}

function deleteOverrideRecord(eventId) {
  if (!eventId) return;
  if (_props()) _props().deleteProperty(_getOverridePrefix() + eventId);
  _removeFromOverrideIndex(eventId);
}

function listAllOverrideRecords() {
  var index = _getOverrideIndex();
  return index.map(function(id) { return getOverrideRecord(id); }).filter(Boolean);
}

/* ── WHICH KEYS OF AN OVERRIDE RECORD ARE SETTINGS ───────────────────────────
   `getOverrideRecord(eventId)` is read by four callers — `resolvePolicy`
   (rules.js:3256), `_prepPolicyFor` (:1621), the satellite decision (:2358) and
   the memo bypass in module2_generator.js:1627 — and until now it had exactly
   ONE writer: `assignEventToContainer`, storing `{containerId, course}`. So the
   only per-event settings the engine could ever see were a group and a course,
   while the Inspector's "🎯 This Event" scope sent six numbers to
   `customize_lecture` → `annotateLecture`, a description-tag editor that stores
   no number at all. Measured end to end in
   scratch/_probe_inspector_instance_tier.js: chunk 90 in, resolved chunk 50 out,
   "✅ Saved settings for this event!".

   A key is a SETTING if `resolvePolicy` would act on it. That merge
   (rules.js:3456-3485) accepts two things and says so in its own comments: any
   spelling the registry knows, plus the four rows it deliberately does NOT own
   — the two skip toggles, which have no registry row because an on/off is not a
   number, and the two preparation lengths, whose rows are `autoWhenUnset` (the
   merge's loop skips those by design, so it reads them by name instead).
   INSTANCE_KNOB_NAMES is that same answer written once, so the publisher, the
   writer and the reader cannot disagree about which key is a setting.
   scratch/test_instance_override_tier.js asserts the agreement rather than
   trusting it, in the form the code can actually keep: every name the WRITER
   stores must change what `resolvePolicy` resolves, and every name it does not
   store must come back with a reason. The two `autoWhenUnset` rows are the only
   names this accepts and the writer refuses — deliberately, and with a reason —
   because their canonical key is one nothing reads.
*/
var INSTANCE_KNOB_NAMES = ['skipPreread', 'skipReview', 'prereadMins', 'reviewMins'];

/* ── THE THREE KNOBS THIS TIER MUST NOT PRETEND TO HOLD ──────────────────────
   Measured, not assumed — scratch/_probe_instance_chunk_vs_packer.js:

     · `pomodoroRhythmFor(course)` is what packs study blocks, and it builds its
       bag with `buildPlannerPolicyBag()`, a call with NO event at all, then
       takes the course's own rhythm out of `getAllCourseRhythms()`.
     · Every `.CHUNK_DURATION_MIN` / `.BREAK_DURATION_MIN` /
       `.TRAVEL_BUFFER_MIN` read in the project is fed by that bag, by
       `systemPolicies`, or by a course record. None is fed by
       `resolvePolicy(eventId, …)`.

   So a chunk stored on an event is read by nothing. The probe's own numbers:
   chunk 90 at This Event → the packer still packs 50; the same 90 at the course
   → 90, and the calendar moves.

   Storing it anyway is the exact lie this whole change is about — the user moves
   the chip, the app says saved, and the calendar never moves — so this tier
   refuses it and says where it does live. The requirement was "different for
   different CLASSES": the course is where that is honoured, and it works.

   Delete an entry here the day a reader consults the event's own bag for that
   knob. The capability then appears with no other change, which is the point of
   keeping the reason next to the refusal rather than in a screen's copy.
*/
var INSTANCE_TIER_REFUSALS = {
  CHUNK_DURATION_MIN: 'the calendar packs a course\'s study blocks with one rhythm, so this is set for the course rather than for one event',
  BREAK_DURATION_MIN: 'the calendar packs a course\'s study blocks with one rhythm, so this is set for the course rather than for one event',
  TRAVEL_BUFFER_MIN: 'every block of a course is placed with one travel buffer, so this is set for the course rather than for one event'
};

function isInstanceKnob(key) {
  if (!key) return false;
  if (INSTANCE_KNOB_NAMES.indexOf(key) !== -1) return true;
  return !!(typeof _lookupParam === 'function' && _lookupParam(key));
}

/**
 * True when this key is a setting the cockpit PUBLISHES for this event.
 *
 * `isInstanceKnob` answers "would the resolver act on this key", which stays
 * true for the three rhythm knobs above — `resolvePolicy`'s merge is generic and
 * does write them into the event's bag. What it must not do is put them on the
 * screen as decisions this event made, because no reader of that bag uses them.
 */
function isInstanceSettingKey(key) {
  if (!isInstanceKnob(key)) return false;
  var spec = (typeof _lookupParam === 'function') ? _lookupParam(key) : null;
  var canon = (spec && spec.key) ? spec.key : key;
  return !Object.prototype.hasOwnProperty.call(INSTANCE_TIER_REFUSALS, canon);
}

/**
 * The settings of a per-event override record, and only those.
 *
 * The record also carries bookkeeping — `eventId`, `containerId`, `course`,
 * `createdAt`, `updatedAt` — which is not a setting: it must not be published to
 * a screen that offers controls, and it must not be read back as one. This is
 * what the cockpit publishes as `streamItem.overrides` and what the writer
 * accepts, so "what the Inspector shows", "what the Inspector sends" and "what
 * the engine reads" are one set of keys rather than three.
 */
function instanceOverridesFrom(rec) {
  if (!rec) return {};
  var out = {};
  for (var k in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, k)) continue;
    if (!isInstanceSettingKey(k)) continue;
    out[k] = rec[k];
  }
  return out;
}

function readInstanceOverrides(eventId) {
  return instanceOverridesFrom(getOverrideRecord(eventId));
}

/**
 * Why a value was refused, in the registry's own terms.
 *
 * `_coerceParamValue` answers ok/not-ok and nothing else, and a refusal nobody
 * can read is as useless as a silent drop. Every reason below is derived from
 * the row's own declared bounds, so it cannot describe a range the registry has
 * since changed.
 */
function _instanceRefusalWhy(spec, v) {
  /* A time of day is the one thing no tier of the registry loop can hold, and
     saying "not a number" would blame the caller for a limit of the engine.
     `_coerceParamValue` answers ok/not-ok for numbers and on/off settings only,
     so a `clock` or `hour` row is refused by `update_course_policy` and
     `save_container` too — while the Global Settings screen writes those two
     through their own storage key. The reason therefore says WHERE the setting
     does live: a refusal with no destination is the same dead end as a silent
     drop, which is the failure this whole change is about. */
  if (spec.type === 'clock' || spec.type === 'hour') {
    return 'a time of day is set once for the whole week in Global Settings, not per event';
  }
  if (spec.type !== 'int' && spec.type !== 'number' && spec.type !== 'bool') {
    return 'this tier stores numbers and on/off settings, and this one is a ' + spec.type;
  }
  var n = Number(v);
  if (isNaN(n) || !isFinite(n)) return 'not a number, and this setting is a ' + spec.type;
  if (n === 0 && !spec.zeroOk) return 'zero is not accepted for this setting';
  if (spec.min !== undefined && n < spec.min) return 'below the registered minimum of ' + spec.min;
  if (spec.max !== undefined && n > spec.max) return 'above the registered maximum of ' + spec.max;
  return 'not a readable ' + spec.type;
}

/**
 * Store a per-event settings patch. The ONE writer of the settings half.
 *
 * MERGES rather than replaces, deliberately. The client's draft is not a
 * complete mirror of the record: this record lives in PropertiesService and is
 * read back through a screen that may not have been opened. A replace would
 * treat "the screen did not mention this key" as "delete it", so setting the
 * chunk for an event would silently drop the break set on it last week.
 *
 * A key that is NOT a setting is neither stored nor dropped in silence: it comes
 * back in `refused` with a reason, which the caller reports. Silence is what let
 * `duration` — the client's name for the chunk, and on this same action the
 * length of a task LINE — travel three layers without anybody noticing it was
 * not a knob.
 *
 * Returns `{stored, refused, record}`, or null when there was no event to write
 * to. `stored` empty with `refused` empty means the caller sent nothing to
 * store, and the caller says so instead of reporting a save that saved nothing.
 */
function applyInstancePolicyPatch(eventId, settings) {
  if (!eventId || !settings) return null;
  var patch = {};
  var refused = {};
  for (var k in settings) {
    if (!Object.prototype.hasOwnProperty.call(settings, k)) continue;
    var v = settings[k];
    if (v === undefined || v === null || v === '') continue;
    /* ── THE FOUR NAMES THIS TIER READS DIRECTLY, WHICH WERE THE ONE ──────
       UNVALIDATED DOOR IN THIS WRITER ───────────────────────────────────────

       These four are stored under the spelling the engine reads rather than
       through the registry's alias pass, so they short-circuited every check
       below them. A junk length therefore went straight into the record and was
       PUBLISHED back to the screen as this event's own decision — badge "Event
       Override", the box showing 0 or "lång" — while the engine's own reader
       (`_firstChosenPrepValue`) validated it, refused it, and fell through to
       the tier underneath. A value stored and not honoured, wearing the user's
       name: the same lie as a value honoured and not stored, from the other
       side. Measured before the fix: `{prereadMins: 0}` was stored.

       Validation here is the registry's own validator and the registry's own
       row, so there is still exactly one answer per knob; the only thing that
       changes is that this tier now has to pass it. */
    if (INSTANCE_KNOB_NAMES.indexOf(k) !== -1) {
      if (k === 'skipPreread' || k === 'skipReview') {
        if (v === true || v === false || v === 'true' || v === 'false') {
          patch[k] = (v === true || v === 'true');
          continue;
        }
        refused[k] = 'this is an on/off setting, and ' + JSON.stringify(v) + ' is neither on nor off';
        continue;
      }
      var prepSpec = (typeof _lookupParam === 'function') ? _lookupParam(k) : null;
      if (!prepSpec) {
        refused[k] = 'nothing in the engine reads a setting of that name';
        continue;
      }
      var prepCoerced = _coerceParamValue(prepSpec, v);
      if (!prepCoerced.ok) {
        refused[k] = _instanceRefusalWhy(prepSpec, v);
        continue;
      }
      patch[k] = prepCoerced.value;
      continue;
    }
    var spec = (typeof _lookupParam === 'function') ? _lookupParam(k) : null;
    if (!spec) {
      refused[k] = 'nothing in the engine reads a setting of that name';
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(INSTANCE_TIER_REFUSALS, spec.key)) {
      refused[k] = INSTANCE_TIER_REFUSALS[spec.key];
      continue;
    }
    if (spec.autoWhenUnset) {
      // The preparation lengths have two spellings because two tiers store them
      // differently, and this tier reads the Inspector's (`prereadMins`). The
      // registry's own alias for the same knob would be stored under a name this
      // tier never reads, so it is refused by name rather than written blind.
      refused[k] = 'this tier reads the preparation length as '
        + (spec.key === 'DEFAULT_REVIEW_MIN' ? 'reviewMins' : 'prereadMins')
        + ', not through the registry alias ' + k;
      continue;
    }
    var coerced = _coerceParamValue(spec, v);
    if (!coerced.ok) {
      refused[k] = _instanceRefusalWhy(spec, v);
      continue;
    }
    patch[(spec.alias && spec.alias.length) ? spec.alias[0] : spec.key] = coerced.value;
  }
  if (!Object.keys(patch).length) return { stored: [], refused: refused, record: null };
  var record = upsertOverrideRecord(eventId, patch);
  return { stored: Object.keys(patch), refused: refused, record: record };
}

/**
 * Forget every setting stored for one event, keeping what is not a setting.
 *
 * The record can also carry `containerId` and `course` — the group the user put
 * this event in — and forgetting those would be a deletion nobody asked for. So
 * this removes the settings and nothing else, and removes the record itself only
 * once nothing but bookkeeping is left in it.
 *
 * This is what Reset means now that the instance tier stores numbers: without
 * it, a value set at This Event could be changed but never returned to the
 * course's, which is the opposite of what the reset button promises.
 */
function clearInstancePolicy(eventId) {
  var rec = getOverrideRecord(eventId);
  if (!rec) return { cleared: [], record: null };
  var cleared = [];
  for (var k in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, k)) continue;
    if (!isInstanceKnob(k)) continue;
    delete rec[k];
    cleared.push(k);
  }
  if (!cleared.length) return { cleared: [], record: rec };
  var rest = Object.keys(rec).filter(function(k) {
    return k !== 'eventId' && k !== 'createdAt' && k !== 'updatedAt';
  });
  if (!rest.length) {
    deleteOverrideRecord(eventId);
    return { cleared: cleared, record: null };
  }
  return { cleared: cleared, record: writeOverrideRecord(eventId, rec) };
}

function _getOverrideIndex() {
  return _prefixIds(_getOverridePrefix(), _getOverrideIndexKey());
}

function _addToOverrideIndex(eventId) { /* no-op: the list is the records (P2-4e) */ }

function _removeFromOverrideIndex(eventId) { /* no-op: the list is the records (P2-4e) */ }

// ════════════════════════════════════════════════════════════════
// COURSE POLICY SHARDED STORAGE (COURSE:<courseId>)
// ════════════════════════════════════════════════════════════════

var COURSE_PREFIX = 'COURSE:';
var COURSE_INDEX_KEY = 'COURSE_INDEX';

function _getCoursePrefix() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'COURSE_SIM:' : COURSE_PREFIX;
}

function _getCourseIndexKey() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'COURSE_INDEX_SIM' : COURSE_INDEX_KEY;
}

function getCoursePolicyRecord(courseId) {
  if (!courseId) return null;
  var cleanId = String(courseId).trim().toUpperCase();
  var key = _getCoursePrefix() + cleanId;
  var raw = _props() ? _props().getProperty(key) : null;
  return raw ? JSON.parse(raw) : null;
}

/**
 * Mirror a stored course policy's preparation lengths onto a container.
 *
 * Only what the policy actually declares. Filling in 30/25 for the fields it
 * left alone is precisely how a course the user never configured came to
 * outrank their global settings: the container's invented number won the
 * cascade, and the course looked like it had chosen a value.
 */
function _prepRulesFromCoursePolicy(rec) {
  var out = {};
  if (!rec) return out;
  // Preparation lengths, in both spellings. A course policy record stores
  // `defaultPrereadMins`; a container rule stores `prereadMins`. Bridging in
  // both directions is what lets this one helper serve the course->container
  // synthesis and the container->course bridge below.
  if (typeof rec.defaultPrereadMins === 'number') out.prereadMins = rec.defaultPrereadMins;
  if (typeof rec.defaultReviewMins === 'number') out.reviewMins = rec.defaultReviewMins;
  if (typeof rec.prereadMins === 'number') out.defaultPrereadMins = rec.prereadMins;
  if (typeof rec.reviewMins === 'number') out.defaultReviewMins = rec.reviewMins;

  // Rhythm and pacing keys. The canonical UPPER_SNAKE spellings are emitted
  // alongside the camelCase ones because the two tiers spell these differently
  // and a container rule may arrive in either: the app writes `chunkDurationMin`
  // while the policy vocabulary is `CHUNK_DURATION_MIN`. Only emitting one
  // spelling is what made an UPPER_SNAKE container rule resolve to the global
  // default -- the key was stored and coerced, then dropped on the way to the
  // course record where the planner reads it.
  //
  // Every value is put through the registry's own validator first, and one the
  // registry refuses is written under NEITHER spelling. That is not belt and
  // braces: the course tier's registry pass in rules.js skips any key that is
  // ALREADY canonical (`if (!ckSpec || ckSpec.key === ck || ckSpec.autoWhenUnset)
  // continue;`), so a canonical spelling on a course record is copied verbatim
  // and never range-checked. Writing the canonical twin from here therefore used
  // to hand the engine whatever number arrived: `breakDurationMin: 9999` was
  // refused at the camelCase tier while the `BREAK_DURATION_MIN: 9999` beside it
  // was honoured, and an out-of-range value became the effective one depending
  // on which spelling a reader preferred. `_mergeContainerRules` is the house
  // pattern -- look up, coerce, drop what fails -- and it is the only one of the
  // two that cannot be talked out of its range check by a key's spelling.
  // Deliberately written as a table and one loop, with no local helper: this
  // file shares ONE global scope with `scheduling_engine.js`, which has its own
  // `var _knob = function (key)` local at line 716. A nested `_knob` here is a
  // different function in a different scope, so it changes no behaviour -- but it
  // makes every `scheduling_engine.js` call site resolve, by name, to a
  // declaration it cannot reach, which is the ambiguity
  // `test_declaration_scope.js` fails on. A loop over data cannot shadow
  // anything.
  var KNOB_SPELLINGS = [
    ['CHUNK_DURATION_MIN', 'chunkDurationMin',
      [rec.chunkDurationMin, rec.CHUNK_DURATION_MIN, rec.pomodoroBlockMinutes, rec.chunkMin]],
    ['BREAK_DURATION_MIN', 'breakDurationMin',
      [rec.breakDurationMin, rec.BREAK_DURATION_MIN, rec.breakMinutes, rec.breakMin]],
    ['TRAVEL_BUFFER_MIN', 'travelBufferMin',
      [rec.travelBufferMin, rec.TRAVEL_BUFFER_MIN, rec.travelBufferMinutes]],
    // Pacing, on the same basis. A course's daily chunk count is a per-course
    // knob the registry offers, so it survives the same bridge the rhythm keys do.
    ['BASELINE_CHUNKS_PER_DAY', 'pacingBaseline',
      [rec.pacingBaseline, rec.BASELINE_CHUNKS_PER_DAY, rec.baselineChunks]],
    ['MAX_CHUNKS_PER_DAY', 'pacingMax',
      [rec.pacingMax, rec.MAX_CHUNKS_PER_DAY, rec.maxChunks]]
  ];
  for (var ki = 0; ki < KNOB_SPELLINGS.length; ki++) {
    var canonKey = KNOB_SPELLINGS[ki][0];
    var spec = (typeof _lookupParam === 'function') ? _lookupParam(canonKey) : null;
    // Without the registry there is no declared range to test against, and
    // guessing one is the defect this guard exists to remove.
    if (!spec) continue;
    var chosen = null;
    for (var ci = 0; ci < KNOB_SPELLINGS[ki][2].length; ci++) {
      var raw = KNOB_SPELLINGS[ki][2][ci];
      if (raw === undefined || raw === null || raw === '') continue;
      if (typeof raw !== 'number' || !isFinite(raw)) continue;
      // A refused spelling falls through to the next, so a record holding both
      // a bad camelCase value and a good canonical one still resolves.
      var coerced = _coerceParamValue(spec, raw);
      if (coerced.ok) { chosen = coerced.value; break; }
    }
    if (chosen === null) continue;
    out[KNOB_SPELLINGS[ki][1]] = chosen;
    out[canonKey] = chosen;
  }
  return out;
}

/**
 * Every stored course policy, keyed by course id.
 *
 * `computeSchedule` places a block using the course's own rhythm, and it reads
 * that from `policies.coursePolicies`. It is a pure function with no storage
 * access by design, so somebody has to hand it the map — and nobody did. The
 * engine's per-course break lookup was guarded on a bag that was always empty,
 * so it had never once run.
 *
 * Only the rhythms are returned. A course policy also carries the preparation
 * lengths and its notes, and those already reach the planner through
 * `resolvePolicy` per event; folding them in here would give one knob two
 * sources of truth.
 *
 * @returns {Object} courseId → {chunkDurationMin?, breakDurationMin?, travelBufferMin?}
 */
function getAllCourseRhythms() {
  var out = {};
  var props = _props();
  if (!props || !props.getProperties) return out;
  var prefix = _getCoursePrefix();
  var all = props.getProperties() || {};
  for (var key in all) {
    if (!Object.prototype.hasOwnProperty.call(all, key)) continue;
    if (key.indexOf(prefix) !== 0) continue;
    var rec = null;
    try { rec = JSON.parse(all[key]); } catch (e) { continue; }
    if (!rec) continue;
    var courseId = key.substring(prefix.length);
    var rhythm = {};
    if (typeof rec.chunkDurationMin === 'number') rhythm.chunkDurationMin = rec.chunkDurationMin;
    if (typeof rec.breakDurationMin === 'number') rhythm.breakDurationMin = rec.breakDurationMin;
    if (typeof rec.travelBufferMin === 'number') rhythm.travelBufferMin = rec.travelBufferMin;
    if (rec.priority) rhythm.priority = String(rec.priority).trim().toLowerCase();
    /* The nickname rides along with the rhythm fields because this function is
       the only route by which a stored policy reaches the settings screen. It is
       deliberately added BEFORE the emptiness guard below: a course whose policy
       holds nothing but a nickname must still be returned, or the name would be
       stored and never read back. */
    if (typeof rec.alias === 'string' && rec.alias.trim()) rhythm.alias = rec.alias.trim();
    /* The course colour rides along for the same reason the nickname does, and
       it is the reason the settings screen can show the swatch it stored. It
       sits BEFORE the emptiness guard for the same reason too: a course whose
       policy holds nothing but a colour must still be returned, or the swatch
       would be written and never read back -- the exact shape of the
       `chunkDurationMin`/`customChunkMinutes` defect this tier already fixed.
       `color` is also read by module1_timeedit.js to paint the calendar, so a
       field dropped here would be a stored setting that drives nothing. */
    if (typeof rec.color === 'string' && rec.color.trim()) rhythm.color = rec.color.trim();
    /* The per-course preparation rules (Era 3: per-course rules live in Courses, on update_course_policy). The
       Courses screen shows what a course is set to, so the choices it can make have to come back here too. */
    if (typeof rec.hasPreread === 'boolean') rhythm.hasPreread = rec.hasPreread;
    if (typeof rec.hasReview === 'boolean') rhythm.hasReview = rec.hasReview;
    if (typeof rec.defaultPrereadMins === 'number') rhythm.defaultPrereadMins = rec.defaultPrereadMins;
    if (typeof rec.defaultReviewMins === 'number') rhythm.defaultReviewMins = rec.defaultReviewMins;

    if (Object.keys(rhythm).length > 0) out[courseId] = rhythm;
  }
  return out;
}

function upsertCoursePolicyRecord(courseId, patch) {
  if (!courseId) return null;
  var cleanId = String(courseId).trim().toUpperCase();
  var key = _getCoursePrefix() + cleanId;
  // The record starts as an identity, not a set of choices. It used to be born
  // declaring hasPreread/defaultPrereadMins/hasReview/defaultReviewMins — four
  // values the user never picked, indistinguishable afterwards from four they
  // had. Absent means absent now; the resolver reads a missing length as
  // automatic and sizes the block from the class and the day.
  var existing = getCoursePolicyRecord(cleanId) || {
    courseId: cleanId,
    notes: "",
    createdAt: new Date().toISOString()
  };
  // A patch that names a field with undefined is not a write. Without this an
  // upsert of "the container's rules" would blank out fields it never meant to
  // touch, because Object.assign copies an explicit undefined over a value.
  var cleanPatch = {};
  if (patch) {
    for (var pk in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, pk)) continue;
      if (patch[pk] === undefined) continue;
      cleanPatch[pk] = patch[pk];
    }
  }
  var merged = Object.assign(existing, cleanPatch, {
    courseId: cleanId,
    updatedAt: new Date().toISOString()
  });
  if (_props()) _props().setProperty(key, JSON.stringify(merged));
  _addToCourseIndex(cleanId);
  return merged;
}

function deleteCoursePolicyRecord(courseId) {
  if (!courseId) return;
  var cleanId = String(courseId).trim().toUpperCase();
  if (_props()) _props().deleteProperty(_getCoursePrefix() + cleanId);
  _removeFromCourseIndex(cleanId);
}

function listAllCoursePolicies() {
  var index = _getCourseIndex();
  return index.map(function(id) { return getCoursePolicyRecord(id); }).filter(Boolean);
}

function _getCourseIndex() {
  return _prefixIds(_getCoursePrefix(), _getCourseIndexKey());
}

function _addToCourseIndex(courseId) { /* no-op: the list is the records (P2-4e) */ }

function _removeFromCourseIndex(courseId) { /* no-op: the list is the records (P2-4e) */ }

function get_course_policy(params) {
  params = params || {};
  var courseId = params.courseId || params.course || params.courseCode;
  if (!courseId) return { status: "error", message: "courseId is required" };
  var policy = getCoursePolicyRecord(courseId);
  return { status: "success", action: "get_course_policy", courseId: String(courseId).trim().toUpperCase(), policy: policy, effectiveLectureMode: lectureModeFor(courseId) };
}

function update_course_policy(params) {
  params = params || {};
  var courseId = params.courseId || params.course || params.courseCode;
  if (!courseId) return { status: "error", message: "courseId is required" };
  // A caller that sends a key has stated an intent; a value we cannot read is
  // not an invitation to substitute a number of our own. Every field below
  // used to be `parseInt(v, 10) || <literal>`, which did two bad things: it
  // turned junk (`''`, NaN) into a chosen-looking value on the COURSE tier —
  // which outranks the global settings screen — and it turned a deliberate
  // `0` into a non-zero one, so "no break" became a 5-minute break and "no
  // travel buffer" became 15 minutes. A 0 is now kept as 0, and a key whose
  // value cannot be read is omitted rather than invented.
  var num = function (v) {
    if (v === null || v === undefined || String(v).trim() === '') return undefined;
    var n = parseInt(v, 10);
    return (isNaN(n) || n < 0) ? undefined : n;
  };
  var flag = function (v) { return (v === true || v === 'true'); };

  var patch = {};
  var stored = [];            // the names this save left stored at this tier
  var refused = {};           // name -> why, for everything it could not hold
  /* The record as it was, so the reply can carry this save's exact opposite (Era 3, universal undo). */
  var before = getCoursePolicyRecord(courseId);
  before = before ? JSON.parse(JSON.stringify(before)) : null;
  if (params.hasPreread !== undefined) { patch.hasPreread = flag(params.hasPreread); stored.push('hasPreread'); }
  if (params.hasReview !== undefined) { patch.hasReview = flag(params.hasReview); stored.push('hasReview'); }
  /* S06: how the course's lectures are treated. 'self': optional, no pre-read or review, nothing owed when one is
     skipped or missed (the study app teaches the content). 'attend' (also when unset): the planner as it always was. */
  if (params.lectureMode !== undefined) {
    var lmStr = String(params.lectureMode).trim().toLowerCase();
    if (lmStr === 'attend' || lmStr === 'self') { patch.lectureMode = lmStr; stored.push('lectureMode'); }
    else refused.lectureMode = "lectureMode must be 'attend' or 'self'";
  }
  if (params.priority !== undefined) {
    var pStr = String(params.priority).trim().toLowerCase();
    var VALID_PRIORITIES = { low: 1, medium: 1, high: 1, urgent: 1 };
    if (VALID_PRIORITIES[pStr]) {
      patch.priority = pStr;
      stored.push('priority');
    } else {
      refused.priority = "Priority must be 'low', 'medium', 'high', or 'urgent'";
    }
  }
  /* The course nickname. It is a LABEL, not a scheduling input, but it is stored
     on the policy record beside priority and chunkDurationMin so it outlives the
     session — and it is read back by `getAllCourseRhythms`, which is a WHITELIST.
     A field added here and not there is written and never returned, which is the
     exact shape of the `chunkDurationMin`/`customChunkMinutes` defect this tier
     already had to fix. An empty string is a real value: it is how a nickname is
     cleared, and `if (policy.alias)` on the read side treats it as absent. */
  if (typeof params.alias === 'string') {
    patch.alias = params.alias.trim();
    stored.push('alias');
  }
  if (params.timeEditUrl !== undefined) {
    patch.timeEditUrl = String(params.timeEditUrl).trim();
    stored.push('timeEditUrl');
    var rawUrl = String(params.timeEditUrl).trim();
    /* CLEARING THE FIELD HAS TO MEAN SOMETHING.
       This branch used to write the feed only when the URL was non-empty, and do
       nothing at all when it was empty. So a user who deleted a course's TimeEdit
       link kept the feed configured in `CUSTOM_TIMEEDIT_FEEDS`, the next sync
       re-created every lecture from it, and the lectures reappeared — which is
       the user's own report, "removin g them from here is not working, they rea
       apperar when i reload". The link was gone from the screen and from the
       policy; nothing else had changed, because nothing else was asked to.
       Empty now means "no feed for this course", which is the only reading of an
       emptied field that matches what the user did. The removal is the shared
       one (`removeCustomTimeEditFeed`) rather than a second write here, so it
       also drops the tag's TIMEEDIT_UID_MAP registrations and its captured feed
       metadata — the three things that together constitute "this course has a
       feed" — instead of only the URL. */
    if (rawUrl) {
      if (typeof addCustomTimeEditFeed === 'function') {
        var addOutcome = null;
        try { addOutcome = addCustomTimeEditFeed(courseId, rawUrl); } catch(e) { addOutcome = { error: String(e && e.message ? e.message : e) }; }
        if (addOutcome && addOutcome.error) refused.timeEditUrl = addOutcome.error;
      } else if (typeof PropertiesService !== 'undefined') {
        try {
          var props = PropertiesService.getScriptProperties();
          var custom = JSON.parse(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "{}");
          custom[String(courseId).trim()] = rawUrl;
          props.setProperty("CUSTOM_TIMEEDIT_FEEDS", JSON.stringify(custom));
        } catch(e) { refused.timeEditUrl = String(e && e.message ? e.message : e); }
      }
    } else if (typeof removeCustomTimeEditFeed === 'function') {
      var wasConfigured = false;
      var matchedTag = String(courseId).trim();
      try {
        var feedsNow = (typeof getAllTimeEditFeeds === 'function') ? (getAllTimeEditFeeds() || {}) : {};
        var cIdLower = matchedTag.toLowerCase();
        for (var fn in feedsNow) {
          if (fn.toLowerCase() === cIdLower) {
            wasConfigured = true;
            matchedTag = fn;
            break;
          }
        }
      } catch (fe) { wasConfigured = false; }
      if (wasConfigured) {
        try {
          var rmOutcome = removeCustomTimeEditFeed(matchedTag);
          if (rmOutcome && rmOutcome.error) refused.timeEditUrl = rmOutcome.error;
        } catch(e) { refused.timeEditUrl = String(e && e.message ? e.message : e); }
      }
    }

    /* Also keep COURSE_REGISTRY in sync if present. Under the script lock (F-40): the registry is one blob read,
       modified and written back, so an unlocked write loses a concurrent one. Only this part is locked: the
       regeneration further down takes the lock itself. Busy => the registry is left as it was and the reply says so. */
    var regLocked = (typeof _runLocked === 'function') ? _runLocked : function (ms, fn) { return fn(); };
    regLocked(15000, function () {
    if (typeof PropertiesService !== 'undefined') {
      try {
        var pService = PropertiesService.getScriptProperties();
        var regRaw = pService.getProperty("COURSE_REGISTRY");
        if (regRaw) {
          var reg = JSON.parse(regRaw);
          var regKey = null;
          var cIdStr = String(courseId).trim().toLowerCase();
          for (var rk in reg) {
            if (rk.toLowerCase() === cIdStr) {
              regKey = rk;
              break;
            }
          }
          if (regKey && reg[regKey]) {
            if (rawUrl) {
              reg[regKey].timeeditUrl = rawUrl;
            } else {
              delete reg[regKey].timeeditUrl;
            }
            pService.setProperty("COURSE_REGISTRY", JSON.stringify(reg));
          }
        }
      } catch(regErr) {}
    }
    }, function () { refused.registry = 'Another operation is running, so the course registry was not updated. Try again in a moment.'; });
  }
  // `notes` is stored and not reported: it is not a setting, no registry row
  // answers to it, and nothing on the Inspector writes it.
  if (params.notes !== undefined) patch.notes = String(params.notes);

  /* ── THE COURSE COLOUR ────────────────────────────────────────────────────
     Stored on the policy record so it outlives the session, exactly like the
     nickname and for a stronger reason: this one is read by the TimeEdit sync
     (`getGoogleColorForCourse(courseTag, hex)` in module1_timeedit.js) to decide
     what colour the course's events get on Google Calendar. Before this, the
     swatch the student picked in `CourseColorPicker` never left the browser --
     it was set on the in-memory Course object and sent nowhere -- so the backend
     always resolved a colour from a hash of the course code and the picker was
     decorative with respect to the calendar.

     VALIDATED RATHER THAN COERCED. A colour that is not a hex is refused with a
     reason, the way `priority` is, because storing junk here would put a value
     in the record that `_hexToHsl` reads as "no colour" and silently falls back
     to the hash -- a save that reports success and does nothing. An EMPTY STRING
     IS ACCEPTED and means "cleared", matching how an empty alias clears a
     nickname; it is stored rather than deleted so the record still says the
     student made a choice. */
  if (params.color !== undefined) {
    var rawColor = String(params.color === null ? '' : params.color).trim();
    if (rawColor === '') {
      patch.color = '';
      stored.push('color');
    } else if (/^#?[0-9a-f]{3}$/i.test(rawColor) || /^#?[0-9a-f]{6}$/i.test(rawColor)) {
      patch.color = (rawColor.charAt(0) === '#') ? rawColor : ('#' + rawColor);
      stored.push('color');
    } else {
      refused.color = "Color must be a hex value such as #16A34A";
    }
  }

  // ── The two preparation lengths: ONE knob, EVERY spelling ───────────────
  // Their storage name at this tier is the course spelling, because
  // `_prepRulesFromCoursePolicy` and `resolvePolicy` both read
  // `defaultPrereadMins`; the registry calls the same knob `prereadMins` and
  // also answers to `DEFAULT_PREREAD_MIN`. Reading only the course spelling
  // meant the other two were discarded in silence — `status: "success"`, the
  // policy unchanged, nothing said. Measured before the fix: `{prereadMins: 45}`
  // and `{DEFAULT_PREREAD_MIN: 45}` both stored nothing.
  //
  // And `num()` accepted a `0` that the engine's own reader refuses
  // (`_firstChosenPrepValue`), so a zero was STORED and NOT HONOURED: the
  // course record said 0, the resolved policy said `prereadMins: null,
  // prereadExplicit: false`, and the block was sized automatically. Measured
  // before the fix. Both halves now go through the registry row's own
  // validator, which is the one place that judges a value.
  var PREP_STORAGE = {
    DEFAULT_PREREAD_MIN: 'defaultPrereadMins',
    DEFAULT_REVIEW_MIN: 'defaultReviewMins'
  };

  /* `alias` belongs here, and the omission is not cosmetic. The loop below
     refuses every param it does not recognise as an engine knob, so without this
     entry a nickname was written to the record by the branch above AND reported
     in `refusedSettings` as "nothing in the engine reads a setting of that name"
     — a reply that contradicts itself, and a UI reading it would tell the user
     their nickname was rejected while it was in fact saved. The alias is a
     course-tier LABEL handled by this function, exactly like `notes` and
     `priority`, not a scheduling knob the registry answers for. */
  var HANDLED = { courseId: 1, course: 1, courseCode: 1, hasPreread: 1, hasReview: 1, notes: 1, priority: 1, lectureMode: 1, timeEditUrl: 1, alias: 1, color: 1, unset: 1 };
  for (var pk in params) {
    if (!Object.prototype.hasOwnProperty.call(params, pk)) continue;
    if (HANDLED[pk]) continue;
    var pkSpec = _lookupParam(pk);
    // A name no row answers to is REFUSED, not skipped. It used to `continue`,
    // so `{nonsense: 7}` came back `status: "success"` and stored nothing.
    if (!pkSpec) {
      refused[pk] = 'nothing in the engine reads a setting of that name';
      continue;
    }
    if (PREP_STORAGE[pkSpec.key]) {
      var prepCoerced = _coerceParamValue(pkSpec, params[pk]);
      if (!prepCoerced.ok) {
        refused[pk] = (typeof _instanceRefusalWhy === 'function')
          ? _instanceRefusalWhy(pkSpec, params[pk]) : 'not a readable value for this setting';
        continue;
      }
      patch[PREP_STORAGE[pkSpec.key]] = prepCoerced.value;
      stored.push(pk);
      continue;
    }
    // The two rows above are the only `autoWhenUnset` knobs: their tier walk
    // belongs to `_markPrepLength` / `_firstChosenPrepValue`, which reads the
    // GLOBAL out of `base[spec.key]` on purpose. A course value must not be
    // written under the canonical key, or a course's own pre-read would read
    // as a global setting somebody stored.
    if (pkSpec.autoWhenUnset) continue;
    var pkCoerced = _coerceParamValue(pkSpec, params[pk]);
    if (!pkCoerced.ok) {
      refused[pk] = (typeof _instanceRefusalWhy === 'function')
        ? _instanceRefusalWhy(pkSpec, params[pk]) : 'not a readable value for this setting';
      continue;
    }
    // Stored under the course spelling — the row's first alias, which is what
    // the Inspector reads back and what `buildContainerFieldView` shows.
    patch[(pkSpec.alias && pkSpec.alias.length) ? pkSpec.alias[0] : pkSpec.key] = pkCoerced.value;
    stored.push(pk);
  }

  // ── A save that stored nothing does not mint a record ───────────────────
  // `upsertCoursePolicyRecord` creates one for a course that has none — a
  // record declaring `courseId`, `createdAt` and nothing else. That is the
  // shape this tier's own comment calls out at length (see above: "The record
  // starts as an identity, not a set of choices"), so a payload that stored no
  // setting answers with the record that was already there rather than
  // manufacturing an identity to hang around it.
  /* `unset`: stored fields to remove, so the course reads the level above again. It is what the undo of a first-time
     setting sends (the field did not exist, so there is no value to put back). Identity fields cannot be unset, and a
     record left holding nothing but its identity is removed, as if the setting had never been made. */
  var IDENTITY = { courseId: 1, createdAt: 1, updatedAt: 1 };
  var unsetKeys = Array.isArray(params.unset) ? params.unset.map(String).filter(function (k) { return !IDENTITY[k] && !(k in patch); }) : [];
  var removed = [];
  if (unsetKeys.length) {
    var cur = getCoursePolicyRecord(courseId);
    if (cur) {
      unsetKeys.forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(cur, k)) return;
        if (k === 'timeEditUrl' && cur.timeEditUrl && typeof removeCustomTimeEditFeed === 'function') {
          try { removeCustomTimeEditFeed(String(courseId).trim()); } catch (eRm) { refused.timeEditUrl = String(eRm && eRm.message ? eRm.message : eRm); return; }
        }
        delete cur[k];
        removed.push(k);
      });
      if (removed.length && _props()) {
        var left = Object.keys(cur).filter(function (k) { return !IDENTITY[k] && !(k === 'notes' && !cur.notes); });
        if (!left.length && !Object.keys(patch).length) deleteCoursePolicyRecord(courseId);
        else { cur.updatedAt = new Date().toISOString(); _props().setProperty(_getCoursePrefix() + String(courseId).trim().toUpperCase(), JSON.stringify(cur)); }
      }
    }
  }

  if (!Object.keys(patch).length) {
    return {
      status: "success", action: "update_course_policy",
      courseId: String(courseId).trim().toUpperCase(),
      policy: getCoursePolicyRecord(courseId),
      storedSettings: stored, refusedSettings: refused, unsetSettings: removed,
      undo: _coursePolicyUndo(courseId, before, {}, removed)
    };
  }

  var updated = upsertCoursePolicyRecord(courseId, patch);

  /* Re-run the satellite pass only when the edit can change a satellite (F-46). A colour and a note change no
     pre-read or review (their colour is the system's, not the course's), and running a full satellite pass
     to store a swatch cost a calendar sweep per click. Anything else, a nickname included (it is in the
     titles), still re-runs it. */
  var LIGHT = { color: 1, notes: 1 };
  var needsSatellites = Object.keys(patch).some(function (k) { return !LIGHT[k]; });
  if (needsSatellites && typeof generateNearTermStudyBlocks === "function") {
    try { generateNearTermStudyBlocks(); } catch(e) {}
  }

  // What was stored and what was refused travel together, always. A caller that
  // reads only `status` cannot tell a save that stored seven settings from one
  // that stored none, and this action answered `status: "success"` for both.
  return {
    status: "success", action: "update_course_policy",
    courseId: updated.courseId, policy: updated,
    storedSettings: stored, refusedSettings: refused, unsetSettings: removed,
    undo: _coursePolicyUndo(courseId, before, patch, removed)
  };
}

/* The opposite of one update_course_policy, as the params that perform it: every field the save wrote goes back to
   the value it had, a field that did not exist is unset, and a field the save unset comes back. A timetable link that
   did not exist is cleared with an empty link, which also removes the feed it added. */
function _coursePolicyUndo(courseId, before, patch, removed) {
  var undo = { courseCode: String(courseId).trim().toUpperCase() };
  var unset = [];
  var had = function (k) { return !!before && Object.prototype.hasOwnProperty.call(before, k); };
  Object.keys(patch || {}).forEach(function (k) {
    if (k === 'timeEditUrl') { undo.timeEditUrl = had(k) ? before.timeEditUrl : ''; return; }
    if (had(k)) undo[k] = before[k];
    else unset.push(k);
  });
  (removed || []).forEach(function (k) { if (had(k)) undo[k] = before[k]; });
  if (unset.length) undo.unset = unset;
  return undo;
}

function reset_course_policy(params) {
  params = params || {};
  var courseId = params.courseId || params.course || params.courseCode;
  if (!courseId) return { status: "error", message: "courseId is required" };
  deleteCoursePolicyRecord(courseId);

  if (typeof generateNearTermStudyBlocks === "function") {
    try { generateNearTermStudyBlocks(); } catch(e) {}
  }

  return { status: "success", action: "reset_course_policy", courseId: String(courseId).trim().toUpperCase() };
}

var CourseRepository = {
  get: getCoursePolicyRecord,
  save: upsertCoursePolicyRecord,
  delete: deleteCoursePolicyRecord,
  listAll: listAllCoursePolicies
};

// ════════════════════════════════════════════════════════════════
// PROTOTYPE CONTAINER SHARDED STORAGE (CONTAINER:<containerId>)
// Single-Parent Prototype Chain & Safe Linear Token Matching
// ════════════════════════════════════════════════════════════════

var CONTAINER_PREFIX = 'CONTAINER:';
var CONTAINER_INDEX_KEY = 'CONTAINER_INDEX';

function _getContainerPrefix() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'CONTAINER_SIM:' : CONTAINER_PREFIX;
}

function _getContainerIndexKey() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation()) ? 'CONTAINER_INDEX_SIM' : CONTAINER_INDEX_KEY;
}

var SYSTEM_BUILTIN_CONTAINERS = [
  // ── These carry structure only: an id, a parent, a priority, match tokens.
  // ── They deliberately carry NO rules.
  //
  // Each of these used to pin hasPreread / prereadMins / hasReview / reviewMins,
  // duplicating what the event-type table already says — and duplicating it in
  // a way that could not agree with it. Because `root` is in every chain, its
  // hardcoded 30-minute pre-read won the cascade whenever a course container
  // was the leaf and the lecture category was therefore absent, so raising the
  // global "Default pre-read" changed the Inspector and nothing else.
  //
  // What a kind of occasion asks for belongs to the event type, which is
  // editable in the app. What a group of events *is* belongs here.
  {
    id: 'root',
    name: 'All Events',
    parentId: null,
    priority: 0,
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_lecture',
    name: 'All Lectures',
    parentId: 'root',
    priority: 10,
    matchTokens: ['föreläsning', 'lecture', 'fmn', 'föl'],
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_lab',
    name: 'All Labs',
    parentId: 'root',
    priority: 10,
    matchTokens: ['lab', 'laboration', 'labb'],
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_handledning',
    name: 'All Handledning',
    parentId: 'root',
    priority: 10,
    matchTokens: ['handledning', 'supervision', 'tutor', 'tutorial', 'helpdesk', 'frågestund'],
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_exercise',
    name: 'All Exercises',
    parentId: 'root',
    priority: 10,
    matchTokens: ['övning', 'exercise', 'seminarium', 'seminar', 'räknestuga', 'lektion'],
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_exam',
    name: 'All Exams',
    parentId: 'root',
    priority: 10,
    matchTokens: ['tenta', 'tentamen', 'exam', 'examination', 'salstenta', 'salstentamen', 'digital tentamen', 'omtentamen', 'dugga'],
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_assignment',
    name: 'All Assignments',
    parentId: 'root',
    priority: 10,
    matchTokens: ['inlämning', 'assignment', 'deadline', 'uppgift', 'projekt', 'project', 'hemtenta'],
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_personal',
    name: 'Personal Events',
    parentId: 'root',
    priority: 10,
    matchTokens: ['lunch', 'träning', 'fika', 'läkarbesök', 'möte', 'personal', 'privat', 'gym', 'tandläkare'],
    // Emptied for the same reason as the six above, but the reason had to be
    // found rather than assumed: this container used to say
    // `hasPreread: false, hasReview: false`, and it looked load-bearing,
    // because "Lunch with Sam" falls through to the unclassified default —
    // which is a lecture, which takes a pre-read. It was not load-bearing.
    // `hasPreread` and `hasReview` are CONTAINER_STRUCTURAL_RULE_KEYS, so
    // _mergeContainerRules discarded them and every personal event in the
    // calendar was silently given a pre-read and a review anyway. The intent
    // was right and the layer was wrong: what an occasion IS belongs to the
    // event type, so "personal" is now a shipped type the user can edit.
    rules: {},
    isBuiltin: true
  },
  {
    id: 'cat_unclassified',
    name: 'Unclassified Events',
    parentId: 'root',
    // Demoted from 90: the leaf is picked by depth then priority, so 90 let
    // this fallback seat outrank every real course (15) and custom group (20)
    // and silently discard their rules. It is now below all of them, which is
    // what "fallback" has to mean for a field the leaf uses as a winner.
    priority: 1,
    matchTokens: [],
    rules: {},
    isBuiltin: true
  }
];

function _getContainerIndex() {
  return _prefixIds(_getContainerPrefix(), _getContainerIndexKey());
}

function _addToContainerIndex(containerId) { /* no-op: the list is the records (P2-4e) */ }

function _removeFromContainerIndex(containerId) { /* no-op: the list is the records (P2-4e) */ }

function getContainerRecord(containerId) {
  if (!containerId) return null;
  var cleanId = String(containerId).trim();
  
  // 1. Check ScriptProperties shard
  var raw = _props() ? _props().getProperty(_getContainerPrefix() + cleanId) : null;
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      if ((typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(parsed.id || cleanId)) || /^course_🎯|^course_exam:/i.test(parsed.id || cleanId)) {
        try { deleteContainerRecord(cleanId); } catch(delErr) {}
        return null;
      }
      return (typeof createContainerRecord === 'function') ? createContainerRecord(parsed) : parsed;
    } catch(e) {
      if (typeof Logger !== 'undefined') Logger.log('[CONTAINER_STORE] Corrupt/invalid record purged for ' + cleanId + ': ' + e);
      try { deleteContainerRecord(cleanId); } catch(delErr) {}
      return null;
    }
  }
  
  // 2. Check built-in system containers
  for (var i = 0; i < SYSTEM_BUILTIN_CONTAINERS.length; i++) {
    if (SYSTEM_BUILTIN_CONTAINERS[i].id === cleanId) {
      var builtin = SYSTEM_BUILTIN_CONTAINERS[i];
      return (typeof createContainerRecord === 'function') ? createContainerRecord(builtin) : JSON.parse(JSON.stringify(builtin));
    }
  }
  
  // 3. Fallback check for Course policies migrated as containers
  if (cleanId.startsWith('course_') || cleanId.startsWith('COURSE_')) {
    var cCode = cleanId.replace(/^(course_|COURSE_)/i, '').toUpperCase();
    if ((typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(cCode)) || /^🎯|\[STUDY\]|\bDeep Work\b|^Exam\s*:/i.test(cCode)) {
      if (typeof deleteCoursePolicyRecord === 'function') {
        try { deleteCoursePolicyRecord(cCode); } catch(delCpErr) {}
      }
      return null;
    }
    var courseRec = (typeof getCoursePolicyRecord === 'function') ? getCoursePolicyRecord(cCode) : null;
    if (courseRec) {
      if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(courseRec.courseId || cCode)) {
        if (typeof deleteCoursePolicyRecord === 'function') {
          try { deleteCoursePolicyRecord(courseRec.courseId || cCode); } catch(delCpErr) {}
        }
        return null;
      }
      var rawCourse = {
        id: 'course_' + cCode.toLowerCase(),
        name: cCode + ' Course',
        parentId: 'root',
        courseFilter: cCode,
        courseCode: cCode,
        priority: 15,
        rules: _prepRulesFromCoursePolicy(courseRec),
        isCourseBridged: true
      };
      try {
        return (typeof createContainerRecord === 'function') ? createContainerRecord(rawCourse) : rawCourse;
      } catch(crErr) {
        return null;
      }
    }
  }
  
  return null;
}

/**
 * Which of these rules a group can hold, why the rest cannot, and what it kept.
 *
 * The writer used to hand every rule straight to `createContainerRecord`, which
 * keeps a name it does not recognise verbatim. So `save_container
 * {rules: {nonsense: 7}}` answered `status: "success"` and stored a rule no
 * reader in the engine asks about — a value kept where nothing reads it, which
 * is the same lie as a value dropped in silence, from the other side. Measured
 * before the fix.
 *
 * The vocabulary and the refusal reasons are NOT restated here: they live in
 * rules.js beside the container merging that reads them (`CONTAINER_TIER_REFUSALS`
 * and `containerRuleRefusal`), so the record's read path and this write path
 * cannot drift apart. This function is the writer's half — accept what the
 * record will keep, and NAME what it will not.
 *
 * `unchanged` is the third answer, and it is the reason this returns more than
 * two lists. A rule equal to the registry default is deliberately not stored
 * (see `createContainerRecord`), because a group holding the default is
 * indistinguishable from a group holding nothing — and the difference matters
 * the moment the global changes. The rule was not refused, and it was not
 * stored; saying "saved" for it would be false in the way this whole change is
 * about, so it is reported as what it is: the group still follows the default.
 */
function validateContainerRules(rules) {
  var accepted = {};
  var stored = [];
  var refused = {};
  if (!rules) return { accepted: accepted, stored: stored, refused: refused };
  for (var k in rules) {
    if (!Object.prototype.hasOwnProperty.call(rules, k)) continue;
    var v = rules[k];
    if (v === undefined || v === null || v === '') continue;
    var why = (typeof containerRuleRefusal === 'function') ? containerRuleRefusal(k) : null;
    if (why) { refused[k] = why; continue; }
    // A structural key is one of the record's OWN fields (its detection tokens,
    // its match tokens, its priority) — not a setting, so it is accepted and
    // not reported as one.
    if (typeof CONTAINER_STRUCTURAL_RULE_KEYS !== 'undefined' && CONTAINER_STRUCTURAL_RULE_KEYS[k]) {
      accepted[k] = v;
      continue;
    }
    var spec = (typeof _lookupParam === 'function') ? _lookupParam(k) : null;
    if (!spec) { accepted[k] = v; continue; }
    var c = _coerceParamValue(spec, v);
    if (!c.ok) {
      refused[k] = (typeof _instanceRefusalWhy === 'function')
        ? _instanceRefusalWhy(spec, v) : 'not a readable value for this setting';
      continue;
    }
    accepted[k] = c.value;
    stored.push(k);
  }
  return { accepted: accepted, stored: stored, refused: refused };
}

/**
 * The keys the record DROPPED as already-the-default, read back from what was
 * actually written rather than predicted from a second copy of the rule.
 */
function _containerUnchangedWhy(k) {
  return 'this equals the default, so the group keeps following it — set a different value to pin it here';
}

function saveContainerRecord(containerId, containerObj) {
  if (!containerId || !containerObj) return null;
  var raw = Object.assign({}, containerObj, { id: containerId });
  var record = (typeof createContainerRecord === 'function')
    ? createContainerRecord(raw)
    : raw;

  var json = JSON.stringify(record);
  if (typeof checkPropertySize === 'function') checkPropertySize(_getContainerPrefix() + record.id, json);
  
  if (_props()) {
    _props().setProperty(_getContainerPrefix() + record.id, json);
    _addToContainerIndex(record.id);
  }
  
  // Sync Course Policy only when this container is a DEDICATED course container,
  // i.e. it carries no match tokens. A token-scoped subgroup is a narrower
  // statement about some of a course's events, and it applies where it belongs --
  // through resolveEventContainerChain on the events it matches. Copying its
  // rules onto the course's baseline policy record would widen them to the whole
  // course, which is the opposite of what a scoped subgroup asked for.
  //
  // The `Object.keys` guard below is what protects a container with no opinion
  // from erasing a policy record that has one.
  var isDedicatedCourseContainer = record.courseFilter
    && (!record.matchTokens || record.matchTokens.length === 0);
  if (isDedicatedCourseContainer && typeof upsertCoursePolicyRecord === 'function') {
    var policyPatch = _prepRulesFromCoursePolicy(record.rules);
    if (Object.keys(policyPatch).length > 0) {
      try { upsertCoursePolicyRecord(record.courseFilter, policyPatch); } catch(e) {}
    }
  }
  
  return record;
}

function deleteContainerRecord(containerId) {
  if (!containerId || containerId === 'root' || containerId.startsWith('cat_')) return false;
  var cleanId = String(containerId).trim();
  if (_props()) {
    _props().deleteProperty(_getContainerPrefix() + cleanId);
    _removeFromContainerIndex(cleanId);
  }
  return true;
}

function ensureCourseGroup(courseCode) {
  if (!courseCode || typeof courseCode !== 'string') return null;
  var cleanCourse = courseCode.trim().toUpperCase();
  if (!cleanCourse || cleanCourse === 'GENERAL' || cleanCourse === 'OTHER' || /^(?:EXAM|TEST|DATE|TIME|ROOM|SIM)$/i.test(cleanCourse) || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(cleanCourse)) || /^Exam\s*:/i.test(cleanCourse)) {
    return null;
  }
  // This function persists a course container into the user's hierarchy, so it is
  // the last line of defence against junk: whatever reaches it becomes durable
  // state. Anything that is not plausibly a course name is refused here rather
  // than trusted from the caller.
  if (typeof _isPlausibleCourseTag === 'function' && !_isPlausibleCourseTag(courseCode.trim())) {
    if (typeof Logger !== 'undefined') Logger.log('⚠️ [CONTAINER] Refusing implausible course group: ' + courseCode);
    return null;
  }
  var cId = 'course_' + cleanCourse.toLowerCase();
  var existing = getContainerRecord(cId);
  if (existing) return existing;

  /* ── THE ONE PLACE A COURSE IS BORN, AND IT REQUIRES CONFIGURATION ──────────
   *
   * A course exists because the user configured it, and nothing else may create
   * one. `isConfiguredCourse` (rules.js) is the single definition of that, and it
   * is asked HERE rather than at each call site so that every path is treated the
   * same — this is the only function in the backend that persists a course
   * container from a non-explicit route, and all five of its callers pass through
   * this line:
   *
   *   get_cockpit_state       a READ that scanned calendar titles     -> now refused
   *   syncCalendarExamsAndTasks  the same scan on the sync path       -> now refused
   *   assignEventToContainer  a container id from an assignment       -> now refused
   *   syncTimeEdit            a feed the user configured              -> allowed
   *   set_course_tokens       an admin naming a course explicitly     -> allowed if registered
   *
   * WHY THE GUARD SITS AFTER THE `existing` RETURN, AND THAT ORDER MATTERS. A
   * container that already exists is returned untouched, so this can never break
   * a course the user has been using — including the ones created before this
   * rule existed. It blocks CREATION only, which is the whole defect: the course
   * that kept coming back was re-created, not preserved.
   *
   * WHY NOT `_isPlausibleCourseTag`, WHICH ALREADY SITS ABOVE. That test asks
   * whether a string LOOKS like a course ("Antagning.se" does not). This asks
   * whether the user ever said this course exists. A calendar title can pass the
   * first and still be the bug: "PRESTANDA" is perfectly plausible as a course and
   * was invented from a lecture title all the same.
   */
  if (typeof isConfiguredCourse === 'function' && !isConfiguredCourse(cleanCourse)) {
    if (typeof Logger !== 'undefined') {
      Logger.log('⛔ [CONTAINER] Not creating unconfigured course: ' + cleanCourse
        + ' (a course must be added in Settings, or have a TimeEdit feed, to exist)');
    }
    return null;
  }

  // courseCode keeps the caller's spelling for display: cleanCourse is forced
  // uppercase for matching, but '[PRESTANDA]' in a calendar title is a regression.
  var displayCode = courseCode.trim() || cleanCourse;

  // An auto-created course group carries NO rhythm rules. It exists so the
  // course's events have somewhere to hang; the length of a pre-read belongs to
  // the event type and to whatever the user has chosen. This used to pin
  // 20/20 onto every course the system discovered, which meant a course the
  // user never configured silently outranked their global settings.
  var newContainer = (typeof createContainerRecord === 'function')
    ? createContainerRecord({
        id: cId,
        name: cleanCourse + ' Course',
        parentId: 'root',
        courseFilter: cleanCourse,
        courseCode: displayCode,
        priority: 15,
        rules: {}
      })
    : {
        id: cId,
        name: cleanCourse + ' Course',
        parentId: 'root',
        courseFilter: cleanCourse,
        courseCode: displayCode,
        priority: 15,
        rules: {},
        isBuiltin: false
      };

  saveContainerRecord(cId, newContainer);

  return newContainer;
}

function listAllContainers(opts) {
  var map = {};

  /* Steps 3 and 4 below AUTO-DISCOVER a seat per stored course policy and per
     course a task record names. Both kinds of seat carry no rules at all --
     step 3 fills prereadMins and reviewMins, step 4 passes `rules: {}` -- so a
     reader that wants only RULES gets an identical answer from steps 1 and 2,
     at O(#groups + #courses) instead of O(#tasks).

     That matters because step 4 reads every task record and `getTaskRecord`
     normalises each one through `createTaskRecord`, which resolves a chunk
     length, which asks the rhythm map, which lists containers. A reader on that
     path that lists tasks is a cycle; a reader that does it once per course is a
     cycle that terminates by accident. Measured: storing one task record cost
     O(N) instead of O(1), and 30 records cost 9,455 `createTaskRecord` calls.

     It is the same enumerator with one documented narrowing, not a second
     enumerator: two ways to list the container set would be two answers to what
     the user's groups are. */
  var skipDiscovered = !!(opts && opts.skipDiscovered);
  
  // 1. Add built-in system containers
  for (var i = 0; i < SYSTEM_BUILTIN_CONTAINERS.length; i++) {
    var b = SYSTEM_BUILTIN_CONTAINERS[i];
    map[b.id] = JSON.parse(JSON.stringify(b));
  }
  
  // 2. Add containers from ScriptProperties index
  var index = _getContainerIndex();
  for (var j = 0; j < index.length; j++) {
    try {
      var rec = getContainerRecord(index[j]);
      if (rec) {
        /* SKIP, DO NOT DELETE. Residue (a study block or "Exam:" string minted as a course seat, or a
           `course_<tag>` seat for a tag the user is not enrolled in -- the phantom course minted from
           `Sleep · 8h`) is kept out of the RESULT, which is what fixes the screen. It used to be deleted
           here, on read, and the catch below deleted a container on ANY exception, so a transient
           `isEnrolledCourseTag` failure could erase a real course seat. Removal is the explicit
           repairAssignmentStore(). See _isJunkContainerRecord. */
        if (_isJunkContainerRecord(rec)) continue;

        map[rec.id] = rec;
      }
    } catch(e) {
      // A container that fails to load is left in the store and left out of the result. It used to be deleted.
      if (typeof Logger !== 'undefined') Logger.log("[containers] could not load " + index[j] + ": " + e);
    }
  }
  
  // 3. Auto-discover Course policies and register course containers
  if (!skipDiscovered && typeof listAllCoursePolicies === 'function') {
    try {
      var courses = listAllCoursePolicies();
      for (var k = 0; k < courses.length; k++) {
        var cp = courses[k];
        if (!cp || !cp.courseId || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(cp.courseId)) || /^🎯|\[STUDY\]|\bDeep Work\b|^Exam\s*:/i.test(cp.courseId)) {
          if (cp && cp.courseId && typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(cp.courseId) && typeof deleteCoursePolicyRecord === 'function') {
            try { deleteCoursePolicyRecord(cp.courseId); } catch(delCpErr) {}
          }
          continue;
        }
        if (typeof _isPlausibleCourseTag === 'function' && !_isPlausibleCourseTag(cp.courseId)) {
          if (typeof deleteCoursePolicyRecord === 'function') {
            try { deleteCoursePolicyRecord(cp.courseId); } catch(delCpErr) {}
          }
          continue;
        }
        var cId = 'course_' + String(cp.courseId).toLowerCase();
        if (!map[cId]) {
          try {
            map[cId] = (typeof createContainerRecord === 'function')
              ? createContainerRecord({
                  id: cId,
                  name: cp.courseId + ' Course',
                  parentId: 'root',
                  courseFilter: cp.courseId,
                  priority: 15,
                  rules: _prepRulesFromCoursePolicy(cp),
                  isBuiltin: false
                })
              : {
                  id: cId,
                  name: cp.courseId + ' Course',
                  parentId: 'root',
                  courseFilter: cp.courseId,
                  priority: 15,
                  rules: _prepRulesFromCoursePolicy(cp),
                  isBuiltin: false
                };
          } catch(crErr) {}
        }
      }
    } catch(e) {}
  }

  // 4. Auto-discover courses from task records if not already present
  if (!skipDiscovered && typeof listAllTaskRecords === 'function') {
    try {
      var tasks = listAllTaskRecords();
      for (var m = 0; m < tasks.length; m++) {
        var tCourse = tasks[m].course;
        if (tCourse && tCourse !== 'General' && tCourse !== 'Other') {
          if (typeof _isPlausibleCourseTag === 'function' && !_isPlausibleCourseTag(tCourse)) continue;
          if ((typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(tCourse)) || /^🎯|\[STUDY\]|\bDeep Work\b|^Exam\s*:/i.test(tCourse)) continue;
          /* A task's label is DATA, NOT CONFIGURATION.
           *
           * This step minted a course seat for any plausible-looking word in a
           * task's `course` field, which is the same fault as the calendar-title
           * scan arriving through a different store: something the user typed once
           * into a task becomes a course they cannot get rid of. The two checks
           * above ask whether the tag LOOKS like a course; this one asks whether
           * the user ever said this course exists. Same rule, same definition, no
           * exception for this path. */
          if (typeof isConfiguredCourse === 'function' && !isConfiguredCourse(tCourse)) continue;
          var tCId = 'course_' + String(tCourse).toLowerCase();
          if (!map[tCId]) {
            try {
              // A course discovered from a task's label is a grouping decision,
              // not a rhythm decision: it carries no rules at all.
              map[tCId] = (typeof createContainerRecord === 'function')
                ? createContainerRecord({
                    id: tCId,
                    name: tCourse + ' Course',
                    parentId: 'root',
                    courseFilter: tCourse,
                    priority: 15,
                    rules: {},
                    isBuiltin: false
                  })
                : {
                    id: tCId,
                    name: tCourse + ' Course',
                    parentId: 'root',
                    courseFilter: tCourse,
                    priority: 15,
                    rules: {},
                    isBuiltin: false
                  };
            } catch(crErr) {}
          }
        }
      }
    } catch(e) {}
  }
  
  // Return sorted by priority ascending (root first, then categories, courses, subgroups)
  var list = [];
  for (var key in map) {
    list.push(map[key]);
  }
  list.sort(function(a, b) {
    return (a.priority || 0) - (b.priority || 0);
  });
  return list;
}

/**
 * Safe linear pattern match (Pillar 5 hard mitigation: O(N) contains check, zero backtracking).
 */
/* One match token against a title, under the user's CONTAINER_TOKEN_MODE. "substring" (the default, and the documented
   behaviour Swedish compounds rely on) finds the word anywhere. "word" is the convention the course matcher uses: a
   BARE token is a whole word ("lab" is not in "Available" or "Collaboration") and a "*" makes the substring the user's
   explicit choice: "*labb*" anywhere, "tenta*" a word that starts with it, "*tenta" a word that ends with it. */
function _ctTokenMatches(text, rawToken) {
  var raw = String(rawToken == null ? '' : rawToken).trim();
  var lead = raw.charAt(0) === '*';
  var trail = raw.charAt(raw.length - 1) === '*';
  var tok = raw.replace(/^\*+|\*+$/g, '').trim();
  if (!tok) return false;
  var hay = String(text == null ? '' : text);
  if (typeof hay.normalize === 'function') hay = hay.normalize('NFKC');
  var mode = 'substring';
  try { mode = (typeof getSystemPolicies === 'function' && getSystemPolicies().CONTAINER_TOKEN_MODE) || 'substring'; } catch (e) { mode = 'substring'; }
  if (mode !== 'word') return hay.toLowerCase().indexOf(tok.toLowerCase()) !== -1;   // the long-standing, documented behaviour
  if (!lead && !trail) {
    return (typeof classifierBoundaryMatch === 'function')
      ? classifierBoundaryMatch(hay, tok)
      : new RegExp('(^|[^a-zåäö0-9_])' + tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-zåäö0-9_])', 'i').test(hay);
  }
  var body = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    var pattern = (lead && trail) ? body
      : (trail ? '(?<![\\p{L}\\p{N}_])' + body : body + '(?![\\p{L}\\p{N}_])');
    return new RegExp(pattern, 'iu').test(hay);
  } catch (e) {
    return hay.toLowerCase().indexOf(tok.toLowerCase()) !== -1;
  }
}

function safeMatchEventToContainer(container, eventSummary, courseCode) {
  if (!container) return false;
  if (container.id === 'root') return true;
  
  // Course filter constraint
  if (container.courseFilter) {
    /* EXACT, NOT SUBSTRING (F-18). This was `evCourse.includes(target) || target.includes(evCourse) ||
       summary.includes(target)`, so a filter "AI" matched "TRAINING session" and any course whose code contains
       AI. A course matches when its tag EQUALS the filter (through the nickname index), or when the filter occurs
       in the title as a WHOLE word. */
    var targetCourse = String(container.courseFilter).trim().toUpperCase();
    var evCourse = courseCode ? String(courseCode).trim() : '';
    if (evCourse && typeof resolveCourseTagFromTitleToken === 'function') evCourse = resolveCourseTagFromTitleToken(evCourse);
    evCourse = evCourse.toUpperCase();
    var matchesCourse = (evCourse && evCourse === targetCourse)
      || (eventSummary && (typeof classifierBoundaryMatch === 'function'
            ? classifierBoundaryMatch(eventSummary, targetCourse)
            : new RegExp('(^|[^A-Za-z0-9_])' + targetCourse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^A-Za-z0-9_])', 'i').test(String(eventSummary))));
    if (!matchesCourse) return false;
  }

  // Token matching constraint
  var hasTokens = !!(container.matchTokens && Array.isArray(container.matchTokens) && container.matchTokens.length > 0);
  if (hasTokens) {
    var text = (eventSummary || '');
    var matched = false;
    for (var i = 0; i < container.matchTokens.length; i++) {
      if (_ctTokenMatches(text, container.matchTokens[i])) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }

  /* A group with NO scope matches NOTHING. A custom group with neither a course filter nor a token used to fall
     through to `return true` and claim every event on the calendar. (A child group refines its parent's scope
     and is exempt.) Structural containers (root, the cat_*
     categories, the per-course seats) are handled above/below by their own rules. (F-18) */
  if (String(container.id).indexOf('custom_') === 0 && !container.courseFilter && !hasTokens
      && (!container.parentId || container.parentId === 'root')) return false;   // a CHILD group refines its parent's scope, so only a top-level group needs its own
  
  // Unclassified container matches events classified as 'other' or unclassified
  if (container.id === 'cat_unclassified') {
    var cat = (typeof classifyAcademicEvent === 'function') ? classifyAcademicEvent(eventSummary) : null;
    if (cat && (cat.id === 'other' || cat.unclassified === true)) return true;
    return false;
  }
  
  return true;
}

/**
 * Resolves the Single-Parent Prototype Chain for an academic event.
 * Returns { chain: [root, ..., parent, leaf], leafContainer: leaf, matching: [...] }
 */
function resolveEventContainerChain(eventSummary, courseCode, eventId, cachedContainers) {
  var all = (cachedContainers && Array.isArray(cachedContainers)) ? cachedContainers : listAllContainers();
  var containerMap = {};
  for (var i = 0; i < all.length; i++) {
    containerMap[all[i].id] = all[i];
  }

  // 1. Direct explicit container assignment from sharded override
  if (eventId && typeof getOverrideRecord === 'function') {
    var ov = getOverrideRecord(eventId);
    if (ov && ov.containerId) {
      var customLeaf = containerMap[ov.containerId] || (typeof getContainerRecord === 'function' ? getContainerRecord(ov.containerId) : null);
      if (customLeaf) {
        var customChain = [];
        var cur = customLeaf;
        var vis = {};
        while (cur && !vis[cur.id]) {
          vis[cur.id] = true;
          customChain.unshift(cur);
          if (!cur.parentId) break;
          cur = containerMap[cur.parentId] || (typeof getContainerRecord === 'function' ? getContainerRecord(cur.parentId) : null);
        }
        if (customChain.length === 0 || customChain[0].id !== 'root') {
          var rN = containerMap['root'] || SYSTEM_BUILTIN_CONTAINERS[0];
          customChain.unshift(rN);
        }
        return { chain: customChain, leafContainer: customLeaf, matching: [customLeaf] };
      }
    }
  }

  // Find all matching containers
  var matching = all.filter(function(c) {
    return safeMatchEventToContainer(c, eventSummary, courseCode);
  });

  // SPECIFICITY GUARD: cat_unclassified is a fallback seat. Its rules are
  // empty, so winning the leaf is the same as having no group at all -- but it
  // used to win anyway, because the leaf is chosen by depth then priority and
  // it carried priority 90 against a course container's 15. Any container that
  // matched a real course or group is a narrower statement about the event than
  // "we do not know what this is", so the fallback seat must never compete.
  if (matching.length > 1) {
    matching = matching.filter(function(c) { return c && c.id !== 'cat_unclassified'; });
  }
  
  if (matching.length === 0) {
    var rootObj = containerMap['root'] || SYSTEM_BUILTIN_CONTAINERS[0];
    var unclassObj = containerMap['cat_unclassified'];
    if (unclassObj) {
      return { chain: [rootObj, unclassObj], leafContainer: unclassObj, matching: [unclassObj] };
    }
    return { chain: [rootObj], leafContainer: rootObj, matching: [rootObj] };
  }

  // Which of the matching containers is the leaf — the one nearest the event,
  // whose rules are applied last and therefore win.
  //
  // Depth first, then priority. Depth first is the whole point of nesting an
  // object under an object: if a container and its own ancestor both match, the
  // one underneath is the narrower statement and has to win. Sorting on
  // priority alone threw that away. Both objects carry a priority of 20 by
  // default, so the tie fell to the order `listAllContainers` happened to
  // return — builtins first, then creation order — which is the parent, because
  // a parent is created before its child. The result was silent: a group made
  // under another group matched, was collected into `matching`, and was then
  // discarded, so its rules never applied to anything and nothing said so.
  //
  // `priority` keeps its meaning as the tie-breaker between containers at the
  // SAME depth — two siblings, neither an ancestor of the other, where the user
  // has said which should win.
  function _depthOf(node) {
    var d = 0, cur = node, seen = {};
    while (cur && cur.parentId && !seen[cur.id]) {
      seen[cur.id] = true;
      d++;
      cur = containerMap[cur.parentId] || null;
    }
    return d;
  }
  matching.sort(function(a, b) {
    var byDepth = _depthOf(b) - _depthOf(a);
    if (byDepth !== 0) return byDepth;
    return (b.priority || 0) - (a.priority || 0);
  });
  var leaf = matching[0];
  
  // Trace single-parent prototype chain upwards to root
  var chain = [];
  var curr = leaf;
  var visited = {};
  while (curr && !visited[curr.id]) {
    visited[curr.id] = true;
    chain.unshift(curr);
    if (!curr.parentId) break;
    curr = containerMap[curr.parentId] || null;
  }
  
  // Guarantee root is at chain[0]
  if (chain.length === 0 || chain[0].id !== 'root') {
    var rNode = containerMap['root'] || SYSTEM_BUILTIN_CONTAINERS[0];
    chain.unshift(rNode);
  }
  
  return {
    chain: chain,
    leafContainer: leaf,
    matching: matching
  };
}

/**
 * Binds an academic event to a specific container group.
 * Persists to sharded OVERRIDE:<eventId> and annotates calendar event description.
 */
function assignEventToContainer(eventId, containerId, customCourse) {
  if (!eventId) throw new Error('[assignEventToContainer] eventId is required');
  if (!containerId) throw new Error('[assignEventToContainer] containerId is required');

  var container = getContainerRecord(containerId);
  if (!container && containerId.startsWith('course_') && typeof ensureCourseGroup === 'function') {
    var rawCourse = customCourse || containerId.replace(/^course_/i, '');
    container = ensureCourseGroup(rawCourse);
  }
  var courseName = customCourse;
  if (!courseName && container) {
    courseName = container.courseFilter || (container.name ? container.name.replace(/\s+Course$/i, '') : '');
  }
  if (!courseName) courseName = (containerId === 'cat_personal' ? 'Personal' : 'General');

  var patch = {
    containerId: containerId,
    course: courseName,
    updatedAt: new Date().toISOString()
  };

  var saved = upsertOverrideRecord(eventId, patch);

  // If calendar event is accessible, annotate description
  try {
    var cal = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    if (cal && cal.getEventById) {
      var ev = cal.getEventById(eventId);
      if (ev) {
        var curDesc = ev.getDescription() || '';
        if (!curDesc.includes('[StudyFlow Group:')) {
          ev.setDescription(curDesc + (curDesc ? '\n\n' : '') + '[StudyFlow Group: ' + (container ? container.name : courseName) + ']');
        }
      }
    }
  } catch(e) {
    if (typeof Logger !== 'undefined') Logger.log('[assignEventToContainer] Notice: could not annotate calendar event: ' + e);
  }

  return {
    success: true,
    eventId: eventId,
    containerId: containerId,
    course: courseName,
    override: saved
  };
}

/**
 * RPC endpoint action for assigning an event to a container group.
 */
function assign_event_to_container(params) {
  params = params || {};
  var eventId = params.eventId || params.id;
  var containerId = params.containerId || params.groupId;
  if (!eventId) return { status: "error", message: "eventId required" };
  if (!containerId) return { status: "error", message: "containerId required" };

  try {
    var res = assignEventToContainer(eventId, containerId, params.course);
    return {
      status: "success",
      action: "assign_event_to_container",
      eventId: res.eventId,
      containerId: res.containerId,
      course: res.course,
      override: res.override
    };
  } catch(err) {
    return {
      status: "error",
      action: "assign_event_to_container",
      message: err.toString()
    };
  }
}

var ContainerRepository = {
  get: getContainerRecord,
  save: saveContainerRecord,
  delete: deleteContainerRecord,
  listAll: listAllContainers,
  match: safeMatchEventToContainer,
  resolveChain: resolveEventContainerChain,
  assignEvent: assignEventToContainer
};


// ════════════════════════════════════════════════════════════════
// RPC API ACTIONS & REVERSIBLE OPPOSITIONAL STATE MACHINE
// ════════════════════════════════════════════════════════════════

/**
 * Synchronous downstream calendar mutation (Option A):
 * Instantly updates Google Calendar event color and title upon WebApp tap.
 */
function _mutateCalendarEventReflection(eventId, reflection, completed) {
  if (typeof CalendarApp === 'undefined' || !eventId) return;
  try {
    var cal = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    var ev = cal.getEventById(eventId);
    if (!ev) return;

    var colors = (typeof SYSTEM_COLORS !== 'undefined') ? SYSTEM_COLORS : {
      DEEP_WORK_FLOW: "10",
      DEEP_WORK_STUCK: "6",
      DEEP_WORK_DEFAULT: "2"
    };

    var currentTitle = ev.getTitle() || "";
    /* Only an earlier reflection marker is stripped; the engine's own prefix ("🎯 Deep Work (1/4) · ") stays.
       This used to strip the prefix too, so a block marked done became "✓ Done: DD1310: Rapport", which the
       cockpit no longer recognised as a study block and filed as a lecture, and which no later state could turn
       back into the original title. Marker + canonical title is also the form selfRepairTitle keeps. */
    var markerRe = (typeof REFLECTION_TITLE_MARKER_RE !== 'undefined') ? REFLECTION_TITLE_MARKER_RE
      : /^(?:✓\s*Done|🟡\s*Stuck|🟢\s*Flow)\s*:\s*/i;
    var cleanTitle = currentTitle.replace(markerRe, "").trim();
    if (!cleanTitle) cleanTitle = currentTitle;

    /* The marker strings come from rules.js rather than being spelled again
       here. `selfRepairTitle` has to recognise what this writes -- it reads the
       canonical prefix at index 0 and a marked title does not have one -- so the
       vocabulary is one table with two readers. Local fallback keeps this
       function working if rules.js never loaded, matching the `colors` pattern
       just above. */
    var markers = (typeof REFLECTION_TITLE_MARKERS !== 'undefined') ? REFLECTION_TITLE_MARKERS
      : { done: "✓ Done", stuck: "🟡 Stuck", flow: "🟢 Flow" };

    /* Colour means kind (Era 3, E5): a finished block is the done colour, and anything else is its own kind's
       colour whatever note it carries (flow and stuck are notes, and the title's marker says which). The kind is
       sfKindForBlock's (calendar_mirror.js), the answer the cockpit draws with too. */
    var kindOf = function (done) {
      var k = done ? 'done' : ((typeof sfKindForBlock === 'function')
        ? sfKindForBlock(cleanTitle, { taskId: (getSessionRecord(eventId) || {}).taskId }) : null);
      return (typeof sfKindColor === 'function' && sfKindColor(k)) || (done ? colors.DEEP_WORK_FLOW : colors.DEEP_WORK_DEFAULT) || "7";
    };
    if (reflection === 'clear') {
      /* The opposite of done, flow and stuck: the plain title and the kind's colour. */
      ev.setColor(kindOf(false));
      ev.setTitle(cleanTitle);
    } else if (completed) {
      ev.setColor(kindOf(true));
      ev.setTitle(markers.done + ": " + cleanTitle);
    } else if (reflection === 'stuck') {
      ev.setColor(kindOf(false));
      ev.setTitle(markers.stuck + ": " + cleanTitle);
    } else if (reflection === 'flow') {
      ev.setColor(kindOf(false));
      ev.setTitle(markers.flow + ": " + cleanTitle);
    }
    if (typeof ev.setTag === 'function' && typeof sfKindForBlock === 'function') {
      try { ev.setTag('sf_kind', completed ? 'done' : (sfKindForBlock(cleanTitle, { taskId: (getSessionRecord(eventId) || {}).taskId }) || 'study')); } catch (eTag) {}
    }
  } catch(e) {
    if (typeof Logger !== 'undefined') Logger.log("[reflect_session] Calendar mutation warning: " + e);
  }
}

/* ═══ THE STUDY LEDGER (student-first SF1, 2026-09-27) ═══════════════════════════════════════════════════════════
   Every minute studied is credited ONCE, through creditStudy, from wherever it was recorded: a block ticked done
   (reflect_session), a Focus session (log_focus_session), or time logged by hand. Found on the student's own data:
   Focus's minutes were thrown away on the server while the app said "Logged 25 min of focus" (only its "+1 chunk"
   button counted), and a ticked block was the only other way anything moved.

     the task   completedChunks + minutesCarry, the planner's own representation (unchanged, so the engine reads
                progress as before), and studiedMin: every minute credited to it, the real pace behind a re-estimate.
                Minutes are the unit: chunks * chunk length + carry always equals what was credited (a credit moves
                the count to the NEAREST chunk and keeps the difference in the carry; a negative credit is the undo).
     the day    STUDYLOG:<yyyy-mm>: minutes per day per course and per source, the history Progress draws. One key a
                month (about 3 KB at six courses), kept STUDYLOG_KEEP_MONTHS.
     the block  a Focus session on a block adds to its session's focusMin. Ticking a block done credits NO time since
                Q78 (2026-10-06: a block is the plan's suggestion, and the student ticks blocks to clear them while
                studying something else); a tick from before Q78 kept its top-up in creditedMin, which an un-tick takes
                back and later Focus on that block shrinks. */
var STUDYLOG_PREFIX = 'STUDYLOG:';
var STUDYLOG_KEEP_MONTHS = 13;

function _studyLogPrefix() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation && Clock.isSimulation()) ? 'STUDYLOG_SIM:' : STUDYLOG_PREFIX;
}
function _studyLogMonth(ms) {
  var d = new Date(ms);
  return d.getFullYear() + '-' + (d.getMonth() < 9 ? '0' : '') + (d.getMonth() + 1);
}
function _studyLogRead(key) {
  var raw = _props() ? _props().getProperty(key) : null;
  if (!raw) return { d: {} };
  try { var r = JSON.parse(raw); if (r && typeof r === 'object' && r.d && typeof r.d === 'object') return r; } catch (e) {}
  return { d: {} };
}
function _studyLogWrite(key, rec) {
  if (!_props()) return;
  if (!Object.keys(rec.d).length) { _props().deleteProperty(key); return; }
  var s = JSON.stringify(rec);
  if (typeof _erUtf8Len === 'function' && _erUtf8Len(s) > 9000) return;   // never a failed write; a month this full is not real
  _props().setProperty(key, s);
}
function _studyLogBump(map, k, minutes) {
  var v = Math.round(((map[k] || 0) + minutes) * 10) / 10;
  if (v > 0.05) map[k] = v; else delete map[k];
}

/** Add (or, negative, take back) minutes on a day, under a course and a source. */
function _studyLogAdd(dayMs, course, minutes, source) {
  if (!_props() || !isFinite(minutes) || !minutes) return;
  var key = _studyLogPrefix() + _studyLogMonth(dayMs);
  var isNew = !_props().getProperty(key);
  var rec = _studyLogRead(key);
  var day = String(new Date(dayMs).getDate());
  var row = rec.d[day] || { c: {}, s: {} };
  _studyLogBump(row.c, String(course || 'General'), minutes);
  _studyLogBump(row.s, String(source || 'manual'), minutes);
  if (Object.keys(row.c).length) rec.d[day] = row; else delete rec.d[day];
  _studyLogWrite(key, rec);
  if (isNew) _studyLogPrune(dayMs);
}

/* THE PACE THE STUDENT ACTUALLY KEEPS (2026-10-01, the student: "I am skeptical of the numbers in Progress ... just want
   to be sure I am not calming down for no reason"). Every forecast said "ready at this pace" meaning the plan's pace (All-in:
   up to 13 h a day); measured, the student studied about 9.5 h a day. The pace here is what the study log holds: minutes
   per day over the last 7 full days (today is not over), counting only from the first day anything was logged (before
   that the app was not recording, which is not the same as not studying). Days in the window with nothing count as 0.
   @return {{dailyMin:number, days:number, fromMs:number}|null} null with fewer than 2 days measured */
function studyPaceMeasured(nowMs) {
  if (!_props()) return null;
  var DAY = 86400000;
  var today = new Date(nowMs); today = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  var minutesOn = {};
  var first = null;
  for (var back = 1; back <= 40; back++) {
    var dms = today - back * DAY;
    var rec = _studyLogRead(_studyLogPrefix() + _studyLogMonth(dms));
    var row = rec.d[String(new Date(dms).getDate())];
    var m = 0;
    if (row && row.c) Object.keys(row.c).forEach(function (k) { m += Number(row.c[k]) || 0; });
    minutesOn[dms] = m;
    if (m > 0) first = dms;
  }
  if (first === null) return null;
  var from = Math.max(first, today - 7 * DAY);
  var days = Math.round((today - from) / DAY);
  if (days < 2) return null;
  var sum = 0;
  for (var d = from; d < today; d += DAY) sum += minutesOn[d] || 0;
  return { dailyMin: Math.round(sum / days), days: days, fromMs: from };
}

/* Months older than the keep window go, once, when a new month's key is first written. */
function _studyLogPrune(nowMs) {
  var cutoff = new Date(nowMs); cutoff.setDate(1); cutoff.setMonth(cutoff.getMonth() - STUDYLOG_KEEP_MONTHS);
  var oldest = _studyLogMonth(cutoff.getTime());
  var prefix = _studyLogPrefix();
  _props().getKeys().forEach(function (k) {
    if (k.indexOf(prefix) === 0 && k.substring(prefix.length) < oldest) _props().deleteProperty(k);
  });
}

/** Days in [fromMs, toMs], oldest first: { dayMs, total, byCourse: {course: min}, bySource: {block|focus|manual: min} }.
    A pure read (one property per month touched). */
function readStudyLog(fromMs, toMs) {
  var out = [], cache = {};
  var d = new Date(fromMs); d.setHours(0, 0, 0, 0);
  for (var guard = 0; d.getTime() <= toMs && guard < 800; guard++) {
    var key = _studyLogPrefix() + _studyLogMonth(d.getTime());
    if (!cache[key]) cache[key] = _studyLogRead(key);
    var row = cache[key].d[String(d.getDate())] || { c: {}, s: {} };
    var total = 0;
    Object.keys(row.c || {}).forEach(function (c) { total += row.c[c]; });
    out.push({ dayMs: d.getTime(), total: Math.round(total * 10) / 10, byCourse: row.c || {}, bySource: row.s || {} });
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/** A course teardown's part: that course's minutes leave the log (every spelling it goes by). Returns the day entries
    removed; a preview only counts them. */
function removeStudyLogForCourse(names, dryRun) {
  if (!_props()) return 0;
  var wanted = {};
  (names || []).forEach(function (n) { var v = String(n == null ? '' : n).trim().toLowerCase(); if (v && v !== 'general') wanted[v] = true; });
  var removed = 0, prefix = _studyLogPrefix();
  _props().getKeys().forEach(function (k) {
    if (k.indexOf(prefix) !== 0) return;
    var rec = _studyLogRead(k), changed = false;
    Object.keys(rec.d).forEach(function (day) {
      var row = rec.d[day];
      Object.keys(row.c || {}).forEach(function (c) {
        if (!wanted[c.toLowerCase()]) return;
        removed++; changed = true;
        delete row.c[c];
      });
      if (!Object.keys(row.c || {}).length) delete rec.d[day];
    });
    if (changed && !dryRun) _studyLogWrite(k, rec);
  });
  return removed;
}

/* ── PROGRESS: ONE DEFINITION (2026-09-28, the student's model) ───────────────────────────────────────────────
   A piece of work is its estimate in hours. Where it is broken into parts (its passport item's checklist), the
   ticked parts are the truth. For hours not broken into parts yet -- all of a piece of work with no checklist, or the
   rest of an estimate beyond its parts -- nothing but time can say anything, so time studied counts there and only
   there (first against the ticked parts, the rest towards the unbroken hours). Time studied is the one study ledger:
   Focus's minutes, and a block ticked done tops up to its length (reflect_session), each minute once.
   completedChunks is DERIVED from that, in whole chunks rounded down, never incremented: the same answer however the
   ticks and the minutes arrived, and an untick or a changed checklist moves it back. */
function taskProgressFraction(t) {
  if (!t) return 0;
  var studiedH = Math.max(0, Number(t.studiedMin) || 0) / 60;
  var pp = t.passport || null;
  /* S03: harness-managed work counts progress only: its ticked and fractional hours over its hours, never time studied
     (the minutes still reach the day's log and the focus report) */
  if (pp && pp.progressBy === 'harness') return Number(pp.hours) > 0 ? Math.min(1, Math.max(0, (Number(pp.doneHours) || 0) / Number(pp.hours))) : 0;
  if (pp && pp.byChecklist && Number(pp.hours) > 0) {
    var done = Math.max(0, Number(pp.doneHours) || 0), unbroken = Math.max(0, Number(pp.unbrokenHours) || 0);
    return Math.min(1, (done + Math.min(unbroken, Math.max(0, studiedH - done))) / Number(pp.hours));
  }
  var est = Number(t.estHours) || 0;
  return est > 0 ? Math.min(1, studiedH / est) : 0;
}
function taskCompletedChunks(t) {
  var total = Number(t && t.totalChunks) || 0;
  return total > 0 ? Math.floor(total * taskProgressFraction(t) + 1e-9) : 0;
}
/** Re-derive a task's work done after anything that feeds it changed (time studied, the checklist, the estimate). */
function refreshTaskProgress(taskId) {
  var t = taskId ? getTaskRecord(taskId) : null;
  if (!t || t.completed) return t;
  var next = taskCompletedChunks(t);
  if (next !== (Number(t.completedChunks) || 0) || t.minutesCarry) t = upsertTaskRecord(t.id, { completedChunks: next, minutesCarry: 0 }) || t;
  return t;
}

/**
 * Credit minutes of study (negative: take them back): the task's studiedMin and the day's log (the recap). The task's
 * work done follows from it (refreshTaskProgress), where the model says time counts.
 * @param {{taskId?:string, course?:string, minutes:number, source?:string, atMs?:number}} o
 * @return {{minutes:number, taskId:string|null, course:string, dayMs:number, source:string}} what was credited
 */
function creditStudy(o) {
  o = o || {};
  var minutes = Math.round(Number(o.minutes) || 0);
  var nowMs = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
  var atMs = isFinite(Number(o.atMs)) && Number(o.atMs) > 0 ? Number(o.atMs) : nowMs;
  var source = o.source || 'manual';
  var ct = o.taskId ? getTaskRecord(o.taskId) : null;
  // the work's own course first: a caller's course is only for time with no work behind it (the app once sent a made-up one)
  var course = (ct && ct.course) || o.course || 'General';
  var credit = { minutes: 0, taskId: ct ? ct.id : null, course: course, dayMs: atMs, source: source };
  if (!minutes) return credit;
  if (ct) {
    upsertTaskRecord(ct.id, { studiedMin: Math.max(0, (Number(ct.studiedMin) || 0) + minutes) });
    refreshTaskProgress(ct.id);
  }
  _studyLogAdd(atMs, course, minutes, source);
  credit.minutes = minutes;
  return credit;
}

/* The block's minutes, from its session record (a record without times counts as one chunk of its task). */
function _sessionBlockMin(rec, task) {
  if (rec && rec.endMs > rec.startMs) return Math.round((rec.endMs - rec.startMs) / 60000);
  return Math.max(1, (typeof taskChunkUnitMin === 'function' && task) ? taskChunkUnitMin(task) : 50);
}

/**
 * log_focus_session { taskId?, blockId?, course?, minutes }: focused minutes, credited through the ledger.
 * On a block: its task and course are the block's (unless the caller picked other work), and the block's focusMin
 * grows; on a block already ticked done, only what goes beyond the tick's cover is new. The old "+1 chunk" call
 * (completedChunk:true) is the same call: its minutes count, nothing else.
 * atMs (optional): when the focus ended. The study app queues its writes and may send them later (offline, StudyFlow
 * busy); the minutes then still count on the day and in the hours they ran. Only the last 35 days, never the future.
 * requestId (optional): a stable id per queued item. A resend of an id already logged (the first try timed out but landed)
 * changes nothing and answers success with deduped:true, minutesLogged:0. The last 200 ids are kept.
 */
function logFocusSession(params) {
  params = params || {};
  var reqId = params.requestId ? String(params.requestId).slice(0, 120) : '';
  var reqProps = null, reqSeen = [];
  if (reqId && typeof _fdProps === 'function') {
    try {
      reqProps = _fdProps();
      reqSeen = reqProps ? JSON.parse(reqProps.getProperty('LOG_FOCUS_REQUEST_IDS') || '[]') : [];
    } catch (eRq) { reqProps = null; reqSeen = []; }
    if (reqSeen.indexOf(reqId) >= 0) return { status: 'success', action: 'log_focus_session', deduped: true, minutesFocused: 0, minutesLogged: 0, message: 'Already logged (same requestId); nothing added.' };
  }
  var minutes = Math.round(Number(params.minutes));
  if (!(minutes > 0)) return { status: 'error', message: 'minutes must be a positive number of focused minutes.' };
  if (minutes > 600) return { status: 'error', message: 'That is more than ten hours in one log; log it in parts.' };
  var nowMs = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
  var endedMs = Number(params.atMs);
  var whenMs = (isFinite(endedMs) && endedMs > nowMs - 35 * 86400000 && endedMs <= nowMs + 60000) ? Math.min(endedMs, nowMs) : nowMs;
  var blockId = params.blockId || params.eventId || null;
  var srec = blockId ? (getSessionRecord(blockId) || (typeof getSessionRecordByEventId === 'function' ? getSessionRecordByEventId(blockId) : null)) : null;
  var taskId = params.taskId || (srec && srec.taskId) || null;
  var task = taskId ? getTaskRecord(taskId) : null;
  if (taskId && !task) return { status: 'error', message: 'No work with that id: nothing was logged.' };
  var course = params.course || (task && task.course) || (srec && srec.course) || 'General';

  var credit = minutes, sessionPatch = null;
  if (srec && (!params.taskId || !srec.taskId || srec.taskId === taskId)) {
    var focusBefore = Number(srec.focusMin) || 0;
    var focusAfter = focusBefore + minutes;
    sessionPatch = { focusMin: focusAfter };
    if (srec.status === 'completed' && srec.creditedMin !== undefined) {
      // the tick covered the block: count only what the focus now goes beyond it, and shrink the tick's part to match
      var blockMin = _sessionBlockMin(srec, task);
      var tickBefore = Number(srec.creditedMin) || 0;
      // only ever shrinks: a tick from before Q78 credited a top-up; one since credits nothing and must not start now
      var tickAfter = Math.min(tickBefore, Math.max(0, blockMin - focusAfter));
      credit = (focusAfter + tickAfter) - (focusBefore + tickBefore);
      sessionPatch.creditedMin = tickAfter;
    }
  }
  /* the study app already reported minutes on this block (harness_sync.minutes + blockId): those are counted, so Focus
     credits only what goes beyond them (minutes once, whichever app reports first) */
  if (srec && credit > 0) {
    var absorb = Math.min(credit, Math.max(0, (Number(srec.harnessMin) || 0) - (Number(srec.focusMin) || 0)));
    credit -= absorb;
  }
  var c = (credit === 0) ? { minutes: 0 } : creditStudy({ taskId: taskId, course: course, minutes: credit, source: 'focus', atMs: whenMs });
  if (sessionPatch) upsertSessionRecord(srec.id || blockId, sessionPatch);
  /* WHEN IT RAN (Q128, focus_day.js): the minutes just focused, by the hour they ran in and the kind of time Focus showed
     (params.band: hard, steady, light), for the report's best hours and its days by kind. All of them, as focused: a
     tick's old cover changes what the ledger credits, not when the focus happened. */
  if (typeof focusLogAdd === 'function') { try { focusLogAdd(whenMs, minutes, params.band); } catch (eFl) { /* the ledger has the minutes */ } }
  var after = taskId ? getTaskRecord(taskId) : null;
  if (reqId && reqProps) {
    try { reqSeen.push(reqId); reqProps.setProperty('LOG_FOCUS_REQUEST_IDS', JSON.stringify(reqSeen.slice(-200))); } catch (eRs) { /* the ledger has the minutes */ }
  }
  return {
    status: 'success', action: 'log_focus_session', taskId: taskId, blockId: blockId, course: course,
    minutesFocused: minutes, minutesLogged: c.minutes, task: after,
    message: 'Logged ' + minutes + ' min of focus' + (after ? ' on ' + after.title : (course && course !== 'General' ? ' for ' + course : '')) + '.'
  };
}

/**
 * correct_focus_minutes { course, day:'YYYY-MM-DD', minutes, source?, reason?, correctionId, hours? }: take minutes back
 * off a day's course total in the study ledger (STUDYLOG) and out of the hour-of-day Focus log (FOCUSLOG) when the app
 * logged more than was studied. Never below 0: it removes at most what the day holds for that course. Applied once per
 * correctionId (a resend answers deduped:true); every correction is kept in the audit list FOCUS_CORRECTIONS (the last
 * 200: id, what, why, when, by). `hours` (optional, e.g. [16,17,18]) limits the Focus-log removal to those hours of
 * the day; without it the removal is spread over the day's hours in proportion. Tasks are not touched (the wrong
 * logs carried no task); the audit entry says how much each ledger gave up.
 */
var FOCUS_CORRECTIONS_KEY = 'FOCUS_CORRECTIONS';
function correctFocusMinutes(params) {
  params = params || {};
  var id = String(params.correctionId || params.requestId || params.id || '').slice(0, 120);
  if (!id) return { status: 'error', message: 'correctionId is required: it makes the correction apply once.' };
  var course = String(params.course || '').trim();
  if (!course) return { status: 'error', message: 'course is required.' };
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(params.day || ''));
  if (!m) return { status: 'error', message: 'day must be YYYY-MM-DD.' };
  var minutes = Number(params.minutes);
  if (!(minutes > 0) || !isFinite(minutes)) return { status: 'error', message: 'minutes must be a positive number of minutes to take back.' };
  if (minutes > 2000) return { status: 'error', message: 'That is more than 2000 minutes in one correction.' };
  var props = _props();
  if (!props) return { status: 'error', message: 'No script properties.' };
  var audit = [];
  try { audit = JSON.parse(props.getProperty(FOCUS_CORRECTIONS_KEY) || '[]'); } catch (eA) { audit = []; }
  if (!Array.isArray(audit)) audit = [];
  for (var i = 0; i < audit.length; i++) {
    if (audit[i] && audit[i].id === id) return { status: 'success', action: 'correct_focus_minutes', deduped: true, removedStudyLog: 0, removedFocusLog: 0, message: 'Already corrected (same correctionId); nothing changed.', entry: audit[i] };
  }
  var dayMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime();
  var source = String(params.source || 'focus');
  var rec = _studyLogRead(_studyLogPrefix() + _studyLogMonth(dayMs));
  var row = rec.d[String(new Date(dayMs).getDate())] || { c: {}, s: {} };
  var want = course.toLowerCase(), key = null;
  Object.keys(row.c || {}).forEach(function (k) { if (k.toLowerCase() === want) key = k; });
  var held = key ? Number(row.c[key]) || 0 : 0;
  var take = Math.min(minutes, held);
  var sBefore = Number((row.s || {})[source]) || 0;
  if (take > 0) _studyLogAdd(dayMs, key, -take, source);
  var flRemoved = 0;
  if (take > 0 && typeof focusLogRemove === 'function') {
    try { flRemoved = focusLogRemove(dayMs, take, params.hours); } catch (eFl) { flRemoved = 0; }
  }
  var entry = {
    id: id, course: key || course, day: String(params.day), asked: minutes, removedStudyLog: Math.round(take * 10) / 10,
    removedFocusLog: Math.round(flRemoved * 10) / 10, heldBefore: Math.round(held * 10) / 10, source: source,
    sourceHeldBefore: Math.round(sBefore * 10) / 10, reason: String(params.reason || '').slice(0, 400),
    at: new Date().toISOString(), by: 'learnharness correction'
  };
  audit.push(entry);
  try { props.setProperty(FOCUS_CORRECTIONS_KEY, JSON.stringify(audit.slice(-200))); } catch (eW) { /* the ledger is already corrected */ }
  return {
    status: 'success', action: 'correct_focus_minutes', deduped: false, course: entry.course, day: entry.day,
    removedStudyLog: entry.removedStudyLog, removedFocusLog: entry.removedFocusLog, heldBefore: entry.heldBefore,
    heldAfter: Math.round((held - take) * 10) / 10, entry: entry,
    message: 'Took ' + entry.removedStudyLog + ' min of ' + entry.course + ' off ' + entry.day + (take < minutes ? ' (that was all the day held)' : '') + '.'
  };
}

/**
 * Reversible Oppositional Counterparts with 60-Second Settling Window:
 * - Stuck <-> Flow: Tapping Flow clears Stuck immediately (last-write-wins).
 * - Tapping Stuck starts a 60s settling window (recorded as settlingSince).
 *   Only after 60s of remaining continuously stuck does it increment consecutiveStuck.
 */
function reflect_session(params) {
  params = params || {};
  var sessionId = params.sessionId || params.id || params.eventId;
  if (!sessionId) {
    return { status: "error", message: "sessionId is required" };
  }
  var reflection = (params.reflection || params.status || "").toLowerCase();
  var completed = !!params.completed;
  var nowMs = params.nowMs || (typeof Clock !== "undefined" ? Clock.now().getTime() : Date.now());

  var existing = getSessionRecord(sessionId) || {
    id: sessionId,
    eventId: params.eventId || sessionId,
    taskId: params.taskId || null,
    course: params.course || "General",
    title: params.title || "Study Session",
    status: "active",
    consecutiveStuck: 0,
    settlingSince: null,
    createdAt: new Date(nowMs).toISOString()
  };

  var settlingWindowMs = (typeof SETTLING_WINDOW_MS !== "undefined") ? SETTLING_WINDOW_MS : 60000;
  var patch = {
    reflection: reflection,
    lastReflectedAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString()
  };

  if (completed) {
    patch.status = "completed";
    patch.completedAt = new Date(nowMs).toISOString();
  }

  /* Done and how it went are two facts (Era 3). "done" / "undone" set whether the block is finished and keep a flow
     or stuck note; "flow" / "stuck" set the note and leave done alone; "clear" drops the note, and also reopens the
     block only when the caller says completed:false (the E0 un-tick). So each has an exact opposite: done <-> undone,
     and a note <-> the note it replaced (or clear). */
  var priorNote = (existing.reflection === "flow" || existing.reflection === "stuck") ? existing.reflection : null;
  if (reflection === "done") {
    patch.status = "completed";
    patch.completedAt = existing.status === "completed" && existing.completedAt ? existing.completedAt : new Date(nowMs).toISOString();
    patch.reflection = priorNote || "done";
  } else if (reflection === "undone") {
    patch.status = "active";
    patch.completedAt = null;
    patch.reflection = priorNote;
  } else if (reflection === "clear") {
    patch.reflection = null;
    patch.settlingSince = null;
    if (params.completed === false) {
      patch.status = "active";
      patch.completedAt = null;
    } else if (existing.status === "completed") {
      patch.reflection = "done";
    }
  } else if (reflection === "flow") {
    // Breakthrough or correction: clear stuck counter and cancel settling timer
    patch.consecutiveStuck = 0;
    patch.settlingSince = null;
    patch.handledningRecommended = false;
    if (existing.taskId && typeof updateAssignmentDriftState === "function") {
      updateAssignmentDriftState(existing.eventId, "flow");
    }
  } else if (reflection === "stuck") {
    if (!existing.settlingSince) {
      // Fresh stuck tap: record timestamp and start settling window
      patch.settlingSince = nowMs;
    } else {
      var elapsed = nowMs - existing.settlingSince;
      if (elapsed >= settlingWindowMs || completed) {
        // Settling window has elapsed or session completed while stuck: increment count
        var newCount = (existing.consecutiveStuck || 0) + 1;
        patch.consecutiveStuck = newCount;
        patch.settlingSince = null;
        if (newCount >= 2) {
          patch.handledningRecommended = true;
        }
        if (existing.taskId && typeof updateAssignmentDriftState === "function") {
          updateAssignmentDriftState(existing.eventId, "stuck");
        }
      }
    }
  }

  var updated = upsertSessionRecord(sessionId, patch);

  /* A BLOCK TICKED DONE IS PROGRESS (2026-09-27, found by living the week forward: scratch/overhaul/sim_days.js).
     Only Focus's "+1 chunk" (log_focus_session) credited a task, so a student who ticked every block on Today kept the
     same work left: the planner asked for the same hours again, the block numbers started over at (1/20), and the
     exam read 0/20 the morning of the sitting. Now the moment a block becomes done its minutes are credited to its
     task, in the task's own chunk length, and remembered on the session (creditedChunks) so the un-tick takes back
     exactly that. Only on the transition, so a repeated "done" credits nothing. The task is not closed here: whether
     the work is finished is the student's call (Work, the passport). */
  var wasDone = existing.status === "completed", isDone = updated.status === "completed";
  var creditTaskId = updated.taskId || existing.taskId || null;
  var creditTask = (creditTaskId && typeof getTaskRecord === "function") ? getTaskRecord(creditTaskId) : null;
  /* A SESSION THE STUDENT CHOSE ENDS WHEN THEY SAY IT IS DONE (2026-10-01, measured: "Matris 1 for 3 hours" ticked done
     after 59 min credited 180 min to the task, the day and the pace). Its length was theirs to pick, so stopping early is
     the expected case: the block ends now, the time studied is what was studied, and the rest goes back to the plan.
     A planned block keeps its meaning (done = that chunk of work is done). */
  if (!wasDone && isDone && updated.userChosen === true && updated.startMs < nowMs && nowMs < updated.endMs - 60000) {
    var cutMs = Math.max(updated.startMs + 60000, Math.round(nowMs / 60000) * 60000);
    try {
      var calT = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var evT = calT.getEventById(updated.eventId || sessionId);
      if (evT) { evT.setTime(new Date(updated.startMs), new Date(cutMs)); if (typeof noteAppMovedBlock === "function") noteAppMovedBlock(evT); }
    } catch (eCut) { /* the record still says when it ended */ }
    updated = upsertSessionRecord(sessionId, { endMs: cutMs, plannedEnd: new Date(cutMs).toISOString(), endedEarlyAt: nowMs, chosenEndMs: existing.endMs });
  }
  if (wasDone !== isDone) {
    if (isDone) {
      /* A TICKED BLOCK CREDITS NO TIME (Q78, 2026-10-06, the student: "those blocks are kind of like recommendation ...
         what I actually get done is what I tick off that I've done and how much I've done in a focus block"). The tick
         used to top the time studied up to the block's length (2026-09-27), so a block ticked to clear it while the
         student was deep in OTHER work credited the planned course: MATRIS read further along than it was, the pace and
         the plan followed (F-62). The time studied is what Focus recorded and the work done is the ticked parts; a tick
         on a block only says the plan's suggestion is settled. creditedMin 0: an un-tick takes nothing back. */
      updated = upsertSessionRecord(sessionId, { creditedMin: 0, creditDayMs: updated.startMs || nowMs,
        creditCourse: (creditTask && creditTask.course) || updated.course, creditedChunks: 0, creditedCarry: 0 });
    } else if (existing.creditedMin !== undefined) {
      creditStudy({ taskId: creditTask ? creditTaskId : null, course: existing.creditCourse || (creditTask && creditTask.course) || existing.course,
        minutes: -(Number(existing.creditedMin) || 0), source: 'block', atMs: existing.creditDayMs || existing.startMs || nowMs });
      updated = upsertSessionRecord(sessionId, { creditedMin: 0 });
    } else if (creditTask && (Number(existing.creditedChunks) > 0 || Number(existing.creditedCarry))) {
      /* A tick from before the ledger recorded no time: the work done is derived again from what is recorded. */
      refreshTaskProgress(creditTaskId);
      updated = upsertSessionRecord(sessionId, { creditedChunks: 0, creditedCarry: 0 });
    }
  }

  // Synchronously update Calendar event (Option A), from the state the record is now in rather than the word sent
  var targetEventId = updated.eventId || sessionId;
  var shown = (updated.reflection === "flow" || updated.reflection === "stuck") ? updated.reflection
    : (updated.status === "completed" ? "done" : "clear");
  _mutateCalendarEventReflection(targetEventId, shown, shown === "done");

  return {
    status: "success",
    action: "reflect_session",
    session: updated,
    timestamp: new Date(nowMs).toISOString()
  };
}

/**
 * Reversible Push / Reschedule action.
 */
function push_session(params) {
  params = params || {};
  var sessionId = params.sessionId || params.id || params.eventId;
  if (!sessionId) return { status: "error", message: "sessionId required" };
  var nowMs = params.nowMs || (typeof Clock !== "undefined" ? Clock.now().getTime() : Date.now());

  var patch = {
    status: "pushed",
    pushedAt: new Date(nowMs).toISOString(),
    previousStatus: "active"
  };
  var updated = upsertSessionRecord(sessionId, patch);
  return { status: "success", action: "push_session", session: updated };
}

/**
 * Oppositional counterpart to Push: restores a postponed block.
 */
function restore_session(params) {
  params = params || {};
  var sessionId = params.sessionId || params.id || params.eventId;
  if (!sessionId) return { status: "error", message: "sessionId required" };
  var nowMs = params.nowMs || (typeof Clock !== "undefined" ? Clock.now().getTime() : Date.now());

  var patch = {
    status: "active",
    restoredAt: new Date(nowMs).toISOString(),
    pushedAt: null
  };
  var updated = upsertSessionRecord(sessionId, patch);
  return { status: "success", action: "restore_session", session: updated };
}

/**
 * Updates task properties (hours, completion, due date).
 */
function update_task(params) {
  params = params || {};
  var taskId = params.taskId || params.id || params.assignmentId;
  if (!taskId) return { status: "error", message: "taskId required" };

  var patch = {};
  if (params.estHours !== undefined) patch.estHours = parseFloat(params.estHours);
  if (params.deltaHours !== undefined) {
    var cur = getTaskRecord(taskId) || {};
    var baseH = cur.estHours || 4.0;
    patch.estHours = Math.max(0.5, baseH + parseFloat(params.deltaHours));
  }
  /* the student took Progress's "your pace says" (Q34): the pace it was measured at is kept, so the same pace is not
     offered again, only a pace that has moved since (progress.js studyPace) */
  var paceF = Number(params.paceF);
  if (params.paceF !== undefined && isFinite(paceF) && paceF >= 0.5 && paceF <= 3) {
    var curPace = (getTaskRecord(taskId) || {}).pace || {};
    patch.pace = Object.assign({}, curPace, { acceptedF: Math.round(paceF * 100) / 100 });
  }
  if (params.completed !== undefined) {
    // a duplicate stays merged (Q90): reopening it would plan the same work twice
    var curMerged = getTaskRecord(taskId);
    if (!params.completed && curMerged && curMerged.mergedInto) {
      var t = curMerged;
      return { status: 'error', action: 'update_task', taskId: taskId, message: '"' + t.title + '" was a duplicate of "' + ((getTaskRecord(t.mergedInto) || {}).title || 'another piece of work') + '": that one is the one to plan, so this stays closed.' };
    }
    patch.completed = !!params.completed;
    if (patch.completed) patch.completedAt = new Date().toISOString();
    // a duplicate closed again is closed AS merged (Q90): Work keeps it out of "Done recently"
    if (patch.completed && curMerged && curMerged.mergedInto) patch.completedReason = 'merged';
  }
  if (params.completedChunks !== undefined) patch.completedChunks = parseInt(params.completedChunks, 10);
  if (params.dueAtMs !== undefined) {
    /* Refused with a reason, not stored: this value was passed through unchecked, so a string or NaN became the
       task's deadline. A real date here also clears an ASSUMED one (upsertTaskRecord drops the mark, D-19). */
    var dueN = Number(params.dueAtMs);
    if (!isFinite(dueN) || dueN < Date.UTC(2000, 0, 1) || dueN > Date.UTC(2100, 0, 1)) {
      return { status: "error", message: "dueAtMs must be a date (milliseconds since 1970) between 2000 and 2100." };
    }
    patch.dueAtMs = dueN;
  }
  if (params.priority !== undefined) patch.priority = params.priority;
  // what kind of work it is (Work's filters); anything else is refused
  if (params.workKind !== undefined) {
    if (typeof TASK_WORK_KINDS === 'undefined' || !TASK_WORK_KINDS[params.workKind]) return { status: "error", message: "workKind must be one of: assignment, reading, exercise, revision, exam." };
    patch.workKind = params.workKind;
    patch.workKindByUser = true;   // the student's word is final: never re-derived from the name
  }
  if (params.urgent !== undefined) patch.urgent = !!params.urgent;
  /* What kind of work it is to focus on (Q128, focus_day.js): hard, steady or light, the student's word over what the
     work is; 'auto' (or empty) gives it back to the work's kind. The planner puts it in the time that suits it. */
  if (params.load !== undefined) {
    var ldRaw = String(params.load === null ? '' : params.load).trim().toLowerCase();
    if (ldRaw === 'auto' || ldRaw === '') patch.load = null;
    else if (ldRaw === 'hard' || ldRaw === 'steady' || ldRaw === 'light') patch.load = ldRaw;
    else return { status: "error", message: "load must be hard, steady, light or auto." };
  }

  /* REMOVE THE DEADLINE (X3b, D-20): the task becomes work with no deadline (marked, paced as soon as it fits from
     now), and its own "[DEADLINE] ..." event goes -- only if the app created it (isAppOwnedEventTitle), never a real
     calendar item that a task merely points at. The counterpart of setting one (U8). */
  var clearedEvent = false;
  if (params.clearDue === true || params.clearDue === 'true') {
    if (params.dueAtMs !== undefined) return { status: "error", message: "Either set a deadline or remove it, not both." };
    patch.dueAtMs = null;
    try {
      var cdCal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var cdEv = cdCal ? cdCal.getEventById(taskId) : null;
      var cdTitle = cdEv ? (cdEv.getTitle() || "") : "";
      if (cdEv && /^\[DEADLINE\]/.test(cdTitle) && typeof isAppOwnedEventTitle === "function" && isAppOwnedEventTitle(cdTitle)) {
        cdEv.deleteEvent();
        clearedEvent = true;
      }
    } catch (eCd) { /* the record still changes; a stray event is visible and can be removed by hand */ }
  }

  var qty = _taskQuantityPatch(taskId, params);
  if (qty.error) return { status: "error", message: qty.error };
  for (var qk in qty.patch) if (Object.prototype.hasOwnProperty.call(qty.patch, qk)) patch[qk] = qty.patch[qk];

  /* CHUNK LENGTH (FX6, D-21): chunkMin = minutes (within the Shortest/Longest chunk settings, refused outside
     them), 'auto' = the planner's length for the work's size, 'course' (or 0) = the course's focus chunk. The
     task's counts are in its chunk length, so a change rescales them: the minutes already done stay done. */
  var curRec = getTaskRecord(taskId) || {};
  var unitBefore = (typeof taskChunkUnitMin === 'function') ? taskChunkUnitMin(curRec) : 50;
  var unitAfter = unitBefore;
  if (params.chunkMin !== undefined && params.chunkMin !== null) {
    var cmRaw = String(params.chunkMin).trim().toLowerCase();
    var estForSize = (patch.estHours !== undefined && isFinite(patch.estHours)) ? patch.estHours : (curRec.estHours || 0);
    var cmNew;
    if (cmRaw === 'auto') cmNew = (typeof plannerChunkMin === 'function') ? plannerChunkMin(estForSize, curRec.course) : null;
    else if (cmRaw === 'course' || cmRaw === '' || cmRaw === '0') cmNew = null;
    else {
      var cmN = parseInt(cmRaw, 10);
      var cb = (typeof chunkBounds === 'function') ? chunkBounds() : { min: 15, max: 180 };
      if (!(cmN >= cb.min && cmN <= cb.max)) {
        return { status: "error", message: "A chunk length must be " + cb.min + " to " + cb.max + " minutes (Settings: Shortest chunk, Longest chunk), or \"auto\", or \"course\"." };
      }
      cmNew = cmN;
    }
    patch.chunkMin = cmNew;   // null clears it (upsert keeps a null, createTaskRecord drops it)
    // the engine re-sizes this task's untouched future blocks when the length really changed (_resizeStaleBlocks)
    if ((cmNew || null) !== (parseInt(curRec.chunkMin, 10) > 0 ? parseInt(curRec.chunkMin, 10) : null)) patch.chunkMinSetAt = Date.now();
    unitAfter = (cmNew > 0) ? cmNew : ((typeof resolveChunkDurationMin === 'function') ? resolveChunkDurationMin(curRec.course) : 50);
    if (unitAfter !== unitBefore && patch.completedChunks === undefined) {
      var minutesDone = (curRec.completedChunks || 0) * unitBefore;
      patch.completedChunks = Math.round(minutesDone / unitAfter);
      if (patch.estHours === undefined) patch.estHours = Number(curRec.estHours) || 0;
    }
  }

  /* A changed estimate has to change the chunk count, or it changes nothing. The record carries
     `totalChunks` from the day it was made, and every reader (flight plan, engine, burn rates) prefers
     it over estHours -- so "+1h" on a task used to be stored and then ignored by the planner. The
     count never drops below what is already done. It is counted in the task's own chunk length (FX6). */
  if (patch.estHours !== undefined && isFinite(patch.estHours)) {
    var chunks = Math.ceil(patch.estHours * 60 / unitAfter);
    var doneSoFar = patch.completedChunks !== undefined ? patch.completedChunks : (curRec.completedChunks || 0);
    patch.totalChunks = Math.max(1, doneSoFar, chunks || 1);
  }

  var updated = upsertTaskRecord(taskId, patch);
  /* The task stands for a passport item: its new date / hours are written to the item (work_graph.js, W1), so the
     next passport sync keeps them instead of putting the old ones back. */
  var passportWrite = null;
  if (typeof wgWriteBackTaskEdit === "function") {
    try { passportWrite = wgWriteBackTaskEdit(taskId, params); } catch (eWb) { passportWrite = { status: "error", message: String(eWb) }; }
    if (passportWrite && passportWrite.status === "success") updated = getTaskRecord(taskId) || updated;
  }
  // a changed estimate or chunk length changes what the time studied and the ticks come to (one definition)
  updated = refreshTaskProgress(taskId) || updated;
  if (params.clearDue === true || params.clearDue === 'true') {
    return { status: "success", action: "update_task", task: updated, clearedEvent: clearedEvent, passportWrite: passportWrite,
      message: "The deadline is removed: it starts as soon as there is room" + (clearedEvent ? ", and its deadline entry is off your calendar." : ".") };
  }
  return { status: "success", action: "update_task", task: updated, passportWrite: passportWrite };
}

/* Units a task can be counted in, besides hours: what a student actually gets told ("read ch. 3-5,
   120 pages", "problem set 4, 18 problems"). */
var TASK_QTY_UNITS = ['pages', 'problems', 'exercises', 'slides', 'questions'];
var TASK_QTY_LOG_MAX = 90;

/**
 * The quantity fields of an update_task call, validated, as a patch. They live in one facet on the
 * task record, `qty: {unit, total, done, perHour, log}`, passed through by createTaskRecord the way
 * `assign` is. A record without it is a task counted in hours only, so no migration.
 *   qtyUnit     one of TASK_QTY_UNITS; '' or 'none' removes the facet
 *   qtyTotal    how many there are (1..100000)
 *   qtyDone     how many are done (clamped to 0..total); qtyDelta adds to it instead
 *   qtyPerHour  the student's own rate, so an estimate can come from the count
 *   since       when the count was first set: where the burn-down's straight line starts
 *   log         [{t, done}], one entry per day (the last write of the day wins), for the burn-down
 * estFromQty=true sets estHours from total / perHour, which then moves totalChunks.
 */
function _taskQuantityPatch(taskId, params) {
  var out = { patch: {} };
  var touched = ['qtyUnit', 'qtyTotal', 'qtyDone', 'qtyDelta', 'qtyPerHour', 'estFromQty'].some(function (k) { return params[k] !== undefined; });
  if (!touched) return out;
  var cur = getTaskRecord(taskId) || {};
  var was = (cur.qty && typeof cur.qty === 'object') ? cur.qty : {};
  var nowMs = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
  var q = { unit: was.unit || null, total: was.total || null, done: was.done || 0, perHour: was.perHour || null,
            since: was.since || nowMs, log: (was.log || []).slice() };

  if (params.qtyUnit !== undefined) {
    var unit = String(params.qtyUnit || '').toLowerCase().trim();
    if (unit === '' || unit === 'none') { out.patch.qty = null; return out; }
    if (TASK_QTY_UNITS.indexOf(unit) === -1) return { error: 'qtyUnit must be one of ' + TASK_QTY_UNITS.join(', ') };
    q.unit = unit;
  }
  if (!q.unit) return { error: 'set qtyUnit before a count' };

  if (params.qtyTotal !== undefined) {
    var total = parseInt(params.qtyTotal, 10);
    if (!(total >= 1 && total <= 100000)) return { error: 'qtyTotal must be a whole number from 1 to 100000' };
    q.total = total;
    if (q.done > total) q.done = total;
  }
  if (params.qtyPerHour !== undefined) {
    var rate = parseFloat(params.qtyPerHour);
    if (!(rate > 0 && rate <= 1000)) return { error: 'qtyPerHour must be above 0 and at most 1000' };
    q.perHour = Math.round(rate * 10) / 10;
  }

  var done = null;
  if (params.qtyDone !== undefined) done = parseInt(params.qtyDone, 10);
  else if (params.qtyDelta !== undefined) done = q.done + parseInt(params.qtyDelta, 10);
  if (done !== null) {
    if (!isFinite(done)) return { error: 'qtyDone must be a number' };
    done = Math.max(0, q.total ? Math.min(q.total, done) : done);
    q.done = done;
    var dayOf = function (ms) { var d = new Date(ms); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); };
    if (q.log.length && dayOf(q.log[q.log.length - 1].t) === dayOf(nowMs)) q.log.pop();
    q.log.push({ t: nowMs, done: done });
    if (q.log.length > TASK_QTY_LOG_MAX) q.log = q.log.slice(q.log.length - TASK_QTY_LOG_MAX);
    /* Progress in pages is progress in chunks: 30 of 120 pages read is a quarter of the task, so the
       planner stops booking time for it. Only ever raised (a finished block already counted stays
       counted, so the two never add up twice), and reaching the total finishes the task the way the
       last pomodoro does (log_focus_session). */
    if (q.total) {
      var tc = cur.totalChunks || 1;
      var byQty = Math.floor((done / q.total) * tc);
      if (byQty > (cur.completedChunks || 0)) out.patch.completedChunks = Math.min(tc, byQty);
      if (done >= q.total) { out.patch.completed = true; out.patch.completedAt = new Date(nowMs).toISOString(); }
    }
  }

  if (params.estFromQty === true || params.estFromQty === 'true') {
    if (!(q.total > 0 && q.perHour > 0)) return { error: 'estFromQty needs qtyTotal and qtyPerHour' };
    out.patch.estHours = Math.max(0.5, Math.round((q.total / q.perHour) * 2) / 2);
  }
  out.patch.qty = q;
  return out;
}

/**
 * Sets daily energy level (1-5).
 *
 * This used to write FATIGUE_SCORE and stop. Nothing in the scheduling engine
 * read that property — `getFatigueScoreForDay` is the only reader of energy, and
 * it read the daily card. So the button updated a number that only
 * `get_cockpit_state` echoed back, and the day was scheduled identically at 1 and
 * at 5. Verified before the fix: `set_energy({score:5})` left
 * `getFatigueScoreForDay` returning 3, the value that drives capacity.
 *
 * It now writes the card's ✍️ zone — the surface `getFatigueScoreForDay` reads —
 * and regenerates so the day is re-planned at the new level. The property is
 * still written, tagged with the day it applies to, so the level holds even if no
 * card exists yet; it is not allowed to leak onto other days, because "I am tired
 * today" is not a statement about next Thursday.
 *
 * The reply says whether the card was actually updated. A caller that is told
 * `cardUpdated: false` can see that the level will apply on the next
 * regeneration instead of assuming the screen and the schedule agree.
 */
function set_energy(params) {
  params = params || {};
  var score = parseInt(params.score || params.energyScore || 3, 10);
  if (isNaN(score) || score < 1) score = 1;
  if (score > 5) score = 5;

  var now = (typeof Clock !== "undefined" && Clock.now) ? Clock.now() : new Date();
  var dayKey = (typeof Utilities !== "undefined" && Utilities.formatDate)
    ? Utilities.formatDate(now, Session.getScriptTimeZone(), "yyyy-MM-dd")
    : "";

  /* THE PACE HOLDS UNTIL IT IS CHANGED (Q103): Light (2), Standard (3) and Push (5) are stored as the pace for every
     day. Rest (1) is today only -- the app pauses today (pause_today, the PAUSE: record), which is what makes the pill
     say Rest -- so it does not overwrite the pace the student comes back to tomorrow. */
  if (_props() && score >= 2) {
    _props().setProperty("FATIGUE_SCORE", String(score));
    _props().setProperty("FATIGUE_SCORE_DATE", dayKey);
  }

  var cardUpdated = false;
  var cardMessage = "";
  try {
    var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    var cards = cal.getEvents(dayStart, dayEnd).filter(function (ev) {
      return typeof _isDailyHudCard === "function" ? _isDailyHudCard(ev) : false;
    });
    if (cards.length > 0) {
      var card = cards[0];
      var newDesc = (typeof _writeDailyCardEnergy === "function")
        ? _writeDailyCardEnergy(card.getDescription() || "", score)
        : (card.getDescription() || "");
      card.setDescription(newDesc);
      cardUpdated = true;
      /* Re-plan the day at the new level so capacity and block lengths follow. */
      if (typeof ensureDailyFatiguePlaceholders === "function") {
        ensureDailyFatiguePlaceholders(cal, 1);
      }
    } else {
      cardMessage = "No daily card for today yet — the level is stored and will be applied when the card is generated.";
    }
  } catch (e) {
    cardMessage = "The energy level was stored, but the daily card could not be updated: " + e.message;
  }

  var multiplier = (typeof getFatigueBlockMultiplier === "function")
    ? getFatigueBlockMultiplier(score)
    : ((typeof getFatigueCapacityMultiplier === "function") ? getFatigueCapacityMultiplier(score) : (score === 1 ? 0.6 : (score === 2 ? 0.8 : (score === 4 ? 1.2 : (score === 5 ? 1.3 : 1.0)))));

  return {
    status: "success",
    action: "set_energy",
    score: score,
    multiplier: multiplier,
    dailyCapHours: (typeof getFatigueDailyCapHours === "function") ? getFatigueDailyCapHours(score) : null,
    cardUpdated: cardUpdated,
    message: "Energy set to " + score + "/5" + (cardUpdated ? " and the day re-planned" : "") + (cardMessage ? ". " + cardMessage : ""),
    timestamp: new Date().toISOString()
  };
}

/**
 * Aggregates complete cockpit state for the WebApp HUD.
 */
function get_cockpit_state(params) {
  /* Depth-aware: inside an operation that already holds a snapshot (withReadSnapshot), reuse it and do not close it. */
  var ownsReadScope = !_scopedPropertiesStore;
  if (ownsReadScope) _beginScopedPropertiesCache();
  try {
    params = params || {};
    var nowMs = params.nowMs || (typeof Clock !== "undefined" ? Clock.now().getTime() : Date.now());
    var nowDate = new Date(nowMs);

    // 1. The pace (Q103): the one the student chose, on every day, and Rest (1) when today is off
    var energyScore = 3;
    var paceNow = null;
    try {
      if (typeof resolvePlanPace === 'function') {
        paceNow = resolvePlanPace(null);
        paceNow.allIn = (typeof resolveBoundaryParam === 'function') && resolveBoundaryParam('ALL_IN_MODE', false) === true;
        energyScore = paceNow.restToday ? 1 : paceNow.level;
      } else {
        var rawEnergy = _props() ? _props().getProperty("FATIGUE_SCORE") : null;
        if (rawEnergy) energyScore = parseInt(rawEnergy, 10) || 3;
      }
    } catch(e) {}

    // 2. Open tasks
    var openTasks = listOpenTaskRecords();

    // 3. Today's Day Stream & Active/Upcoming session scan
    var dayStream = [];
    var activeFocusSession = null;
    var upcomingSession = null;
    var targetDateMs = params.targetDateMs ? parseInt(params.targetDateMs, 10) : nowMs;
    var targetDate = new Date(targetDateMs);
    var numDays = (params.days || params.rangeDays) ? parseInt(params.days || params.rangeDays, 10) : 1;
    if (isNaN(numDays) || numDays < 1) numDays = 1;
    var daysBack = params.days_back ? parseInt(params.days_back, 10) : 0;
    var dayStart = params.startDateMs
      ? new Date(parseInt(params.startDateMs, 10))
      : new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate() - daysBack, 0, 0, 0);
    var dayEnd = params.endDateMs
      ? new Date(parseInt(params.endDateMs, 10))
      : new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + (numDays - 1), 23, 59, 59);

    try {
      if (typeof CalendarApp !== "undefined") {
        var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var allDayEvs = cal.getEvents(dayStart, dayEnd).filter(function(e) {
        return !e.isAllDayEvent();
      });

      allDayEvs.sort(function(a, b) {
        return a.getStartTime().getTime() - b.getStartTime().getTime();
      });

      var allContainersList = (typeof listAllContainers === "function") ? listAllContainers() : [];
      /* A course's name as Progress says it (its passport, else its alias): the course list said "PROGRAMSPR Course" under
         a card titled "Program Språk" (2026-10-01). Read inside the cockpit's read snapshot: no extra round trip. */
      try {
        if (typeof _psAllPassports === "function" && typeof _psCourseInfo === "function") {
          var _cnAll = _props().getProperties(), _cnByCourse = {};
          _psAllPassports(_cnAll).forEach(function (pp) { if (pp && pp.root && pp.root.name) _cnByCourse[pp.courseId] = pp.root.name; });
          allContainersList = allContainersList.map(function (c) {
            if (!c || !c.id || String(c.id).indexOf("course_") !== 0) return c;
            var cid = String(c.courseFilter || c.id.replace(/^course_/, "")).toUpperCase();
            var nm = (_cnByCourse[cid] && _cnByCourse[cid] !== cid) ? _cnByCourse[cid] : _psCourseInfo(_cnAll, cid).name;
            return Object.assign({}, c, { displayName: nm || cid });   // Progress falls back to the code too
          });
        }
      } catch (eCn) { /* the stored names stand */ }
      var cachedCourseContainers = allContainersList.filter(function(c) { return c.id !== 'root' && !c.id.startsWith('cat_'); });
      /* Built once for the whole day rather than once per event: the records are
         filed under two different key shapes and the blocks from the generator's
         chains — every pre-read, review, deep-work and catch-up block on this
         screen — are not filed under their event id. See the helper. */
      var sessByEventId = (typeof getSessionIndexByEventId === "function") ? getSessionIndexByEventId() : {};

      for (var i = 0; i < allDayEvs.length; i++) {
        var ev = allDayEvs[i];
        var sMs = ev.getStartTime().getTime();
        var eMs = ev.getEndTime().getTime();
        var t = ev.getTitle() || "";
        var course = (typeof extractCourseTag === "function")
          ? extractCourseTag(t)
          : ((typeof _extractCourseTag === "function") ? _extractCourseTag(t) : "General");

        /* A READ MUST NOT WRITE, AND THIS ONE DID.
         *
         * This block called `ensureCourseGroup(course)` for every course tag it
         * found in a calendar title, which PERSISTS a container. That is the
         * defect: deleting a course could never stick, because the next app load
         * re-created it from the lectures still on the calendar — measured
         * 2026-09-22, a just-deleted course's container was written 28 seconds
         * INTO a `get_cockpit_state` call.
         *
         * `ensureCourseGroup` now refuses unconfigured courses, so this line
         * would be a no-op. It is deleted anyway rather than left to rely on that
         * guard: a read that contains a persistence call is the shape of the bug,
         * and the next person to loosen the guard would silently restore it.
         *
         * The course is still DETECTED here and used for every display decision
         * below — it simply has to already exist to be shown, which is the rule.
         */

        /* FOUR CROSS-SERVICE CALLS PER EVENT BECAME ZERO.
         *
         * This read:
         *   Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), "HH:mm")
         *   + " – " + <the same for getEndTime()>
         * and every `Utilities.*` and `Session.*` call is a cross-service call in
         * Apps Script, not a local function — so it cost four of them per event and
         * re-fetched a constant (`getScriptTimeZone`) twice to do it. Measured
         * 2026-09-22 on a 60-day window holding 130 items: `get_cockpit_state` took
         * 105.6 s, and this line ran on every one of those items.
         *
         * `_fmtHHmm` is the same computation without the service hop: the runtime
         * already expresses `Date` objects in the script's own timezone, which is
         * the zone `getScriptTimeZone()` names. See the block comment in rules.js. */
        var timeFmt = _fmtHHmm(ev.getStartTime()) + " – " + _fmtHHmm(ev.getEndTime());
        var isActive = (sMs <= nowMs && nowMs < eMs);
        var isUpcoming = (sMs > nowMs);
        var isPast = (nowMs >= eMs);
        var remainingMin = Math.max(0, Math.round((eMs - nowMs) / 60000));
        var totalMin = Math.max(1, Math.round((eMs - sMs) / 60000));
        var hwMs = sMs + (eMs - sMs) / 2;
        var isHalfway = nowMs >= hwMs;

        var itemType = "other";
        /* the app's own forms (rules.js), not the words: "Recovery run" is the user's (P3-2b) */
        var isCatchup = isCatchUpBlockTitle(t) || /👾/.test(t);
        var isStudy = isStudyBlockTitle(t);
        /* One predicate, in rules.js beside the table it reads. The id test
           this replaced asked whether the category IS the shipped exam type
           rather than whether it is an exam. */
        var isExam = isExamTitle(t);
        var isHandledning = (typeof classifyAcademicEvent === "function")
          ? (classifyAcademicEvent(t).id === "handledning")
          : /(?:^|[^a-zåäö0-9_])(?:handledning|tutor(?:ial)?|supervision|helpdesk|frågestund)(?:$|[^a-zåäö0-9_])/i.test(t);
        /* A type the classifier marks personal (Gym, Lunch, Tandläkare) is not academic. This asked only for
           "not other", so the better the classifier knew an event was personal, the more surely it was filed as a
           lecture ("Gym" came back as a lecture, "Sleep" as personal). */
        var tClass = (typeof classifyAcademicEvent === "function") ? classifyAcademicEvent(t) : null;
        var isAcademic = isExam || isHandledning || (tClass !== null && tClass.id !== "other" && !tClass.isPersonal) ||
                         (((typeof isNamedAcademicTitle === 'function') ? isNamedAcademicTitle(t) : false));
        /* Which kind wrote this block, asked of the table that defines the
           kinds. This was `/Pre-Read|Review/i` plus a ternary naming both ids
           -- the same vocabulary in a second place, so a kind added to
           SATELLITE_KINDS (module2_generator.js) would have been invisible
           here and its blocks filed as ordinary study blocks. The inline form
           is the fallback for a loader that has this file without the
           generator, the same idiom as the estimates resolved elsewhere in
           this file. */
        var satelliteType = (typeof getSatelliteKindForTitle === 'function')
          ? getSatelliteKindForTitle(t)
          : (/📖\s*Pre-Read|\[PRE-READ\]/i.test(t) ? "preread" : (/🔁\s*Review|\[REVIEW\]/i.test(t) ? "review" : null));
        var isSatellite = satelliteType !== null;

        /* a session from the course plan (Q96, calendar_mirror.js): a class of its course, whatever its words */
        var sessKey = null;
        try { sessKey = (typeof ev.getTag === "function") ? ev.getTag("sf_session_for") : null; } catch (eSk) { sessKey = null; }
        if (sessKey) {
          itemType = "lecture";
          if (!course || course === "General") course = String(sessKey).split("|")[0];
        } else if (isCatchup) {
          itemType = "catchup_block";
        } else if (isStudy) {
          itemType = "study_block";
        } else if (isExam) {
          itemType = "exam";
        } else if (isHandledning) {
          itemType = "handledning";
        } else if (/^\[DEADLINE\]/i.test(t) || (tClass && tClass.id === "handin")) {
          /* a hand-in's deadline marker is not a class (2026-10-01: "[DEADLINE] [5DV227] Skrivuppgift" showed on Today as a
             Lecture and counted as 30 min of classes); "assignment" is drawn as a deadline */
          itemType = "assignment";
        } else if (isAcademic) {
          itemType = "lecture";
        } else {
          itemType = "personal";
          if (!course || course === "General") {
            course = "Personal";
          }
        }

        var overrideRec = (typeof getOverrideRecord === "function") ? getOverrideRecord(ev.getId()) : null;
        if (overrideRec && overrideRec.course) {
          course = overrideRec.course;
        }
        // The event's own settings, key-only: the bookkeeping above travels with
        // the record but is not a setting, and a screen that renders controls
        // must not be handed `containerId` as if it were one.
        var overrideSettings = instanceOverridesFrom(overrideRec);

        var isUngrouped = false;
        var suggestedGroups = [];
        if (itemType === "lecture" || itemType === "exam" || itemType === "handledning" || (itemType !== "study_block" && itemType !== "catchup_block" && itemType !== "personal")) {
          var chainRes = (typeof resolveEventContainerChain === "function")
            ? resolveEventContainerChain(t, course, ev.getId(), allContainersList)
            : null;
          if (chainRes && chainRes.leafContainer) {
            var leafId = chainRes.leafContainer.id;
            /* The resolved container decides, and only the resolved container.
               This ended with `|| course === 'General'`, which never looks at
               the chain: `course` comes from `extractCourseTag(title)` and is
               'General' for every event with no course code, so for those the
               answer was fixed before the chain was read. A `Sleep` container
               matching by match word -- or a manual "Assign to ..." -- could not
               make an event grouped, because the tag said General.

               Dropping it loses nothing. `resolveEventContainerChain` returns
               `root` when no container matches, and `root` is tested above, so
               "nothing governs this event" is still reported. */
            if (leafId === 'root' || leafId === 'cat_lecture' || leafId === 'cat_lab' || leafId === 'cat_exercise' || leafId === 'cat_exam' || leafId === 'cat_handledning') {
              isUngrouped = true;
            }
          }
          if (isUngrouped) {
            var containers = cachedCourseContainers;
            var tLower = (t + ' ' + (course || '')).toLowerCase();
            suggestedGroups = containers.map(function(c) {
              var score = 0;
              var cName = (c.name || '').toLowerCase();
              var cFilter = (c.courseFilter || '').toLowerCase();
              if (cFilter && tLower.includes(cFilter)) score += 50;
              if (cName && tLower.includes(cName)) score += 30;
              var tokens = (c.matchTokens || []).concat([cFilter, c.id.replace(/^course_/, '')]);
              for (var ti = 0; ti < tokens.length; ti++) {
                if (tokens[ti] && tLower.includes(tokens[ti].toLowerCase())) {
                  score += 20;
                  break;
                }
              }
              return {
                id: c.id,
                name: c.name,
                courseFilter: c.courseFilter || c.name,
                matchScore: score
              };
            });
            suggestedGroups.sort(function(a, b) {
              return b.matchScore - a.matchScore;
            });
          }
        }

        var streamItem = {
          id: ev.getId(),
          // a session from the course plan (Q96): which step it is, so its rank and attendance follow it (Q116)
          sessKey: sessKey || undefined,
          type: itemType,
          title: t,
          course: course,
          startMs: sMs,
          endMs: eMs,
          timeFormatted: timeFmt,
          durationMin: totalMin,
          isActive: isActive,
          isUpcoming: isUpcoming,
          isPast: isPast,
          isSatellite: isSatellite,
          satelliteType: satelliteType,
          isUngrouped: isUngrouped,
          suggestedGroups: suggestedGroups
        };

        if (itemType === "study_block" || itemType === "catchup_block") {
          var sessRec = sessByEventId[ev.getId()] || getSessionRecord(ev.getId()) || {};          streamItem.remainingMin = remainingMin;
          streamItem.isHalfway = isHalfway;
          streamItem.reflection = sessRec.reflection || null;
          streamItem.consecutiveStuck = sessRec.consecutiveStuck || 0;
          streamItem.status = sessRec.status || "active";
          streamItem.isPushed = (sessRec.status === "pushed");
          // the work the block is for (Era 3: a block sheet links to its task)
          streamItem.taskId = sessRec.taskId || null;
          /* The block's course is its work's course, which the engine wrote on the record (2026-09-28: blocks titled
             "PROGRAMSPR: 5dv086 ..." were read as course "5DV086" from the code in the work's title; the app found no
             such course, made one up, and Focus logged study time to it). The title is only the fallback. */
          if (sessRec.course && sessRec.course !== 'General' && sessRec.course !== 'Personal') streamItem.course = sessRec.course;
          // its kind, the one answer the calendar colour comes from too (calendar_mirror.js, Era 3 E5)
          streamItem.sfKind = (typeof sfKindForBlock === 'function') ? sfKindForBlock(t, sessRec) : null;
          // Why this block exists, said by the placement that made it.
          //
          // This line used to fall back to "Pacing: Steady-State Deep Work" —
          // a sentence nothing computed, printed under every generated block
          // whatever had actually placed it. It was not even a fallback in
          // practice: the engine never wrote `whyThisBlockExists`, so the
          // constant was what every real block showed.
          //
          // Now the reason comes from the record, and when the record has none
          // the field is left empty on purpose. The screen says so in its own
          // words rather than being handed a sentence to print as though it
          // were a finding.
          streamItem.whyThisBlockExists = (typeof describePlacement === 'function')
            ? describePlacement(sessRec.placement || sessRec.whyThisBlockExists)
            : (sessRec.whyThisBlockExists || null);
          streamItem.placement = sessRec.placement || null;
          /* what a catch-up block is needed before: its course's next lecture (harness_sync.js) */
          streamItem.neededBy = (itemType === "catchup_block" && typeof catchUpNeededBy === "function") ? catchUpNeededBy(streamItem.course || course, nowMs) : null;
          /* The other half of "tell me why it's doing this". The placement says
             WHY THE BLOCK EXISTS — what it is repaying, which chain it serves.
             These say how it got its SHAPE: which type recognised it, which of
             the user's own objects took it, who chose the length, where the gap
             came from, and whether the time it was given was the time the engine
             wanted. They are rebuilt from {key, params} here rather than stored
             as prose, so the numbers and the sentence cannot drift apart. */
          streamItem.decisions = (typeof describeBlockDecisions === 'function')
            ? describeBlockDecisions(sessRec.decisions)
            : [];
          /* And whether the account still describes this block. A block the user
             has dragged or resized is not an error — it is a block whose account
             has gone stale, which is a different thing to say and the only
             honest one. */
          var verify = (typeof verifyBlockAgainstAccount === 'function')
            ? verifyBlockAgainstAccount(sessRec, { startMs: sMs, endMs: eMs })
            : null;
          streamItem.accountMismatches = (verify && verify.mismatches.length)
            ? verify.mismatches.map(function (m) { return m.text; })
            : [];
          // The rhythm the block was actually built with, resolved through the
          // same cascade the planner uses. This read the course record directly
          // with `|| 5` and `|| 50` fallbacks, which was wrong in both
          // directions: a course with no policy showed 5 and 50 even after the
          // global was changed to something else, and a course that HAD set a
          // rhythm showed its number while the planner was quietly building
          // blocks from the global one. A number on screen that no block was
          // built from is the same lie whichever way it leans.
          // The title goes in twice on purpose. `t` is the event's own title
          // (`ev.getTitle()`), and this path has always passed it first — that
          // is the key the per-event override is looked up under. The fifth
          // argument answers a different question: the text the container chain
          // is searched with. Supplying only the first searched every group for
          // the literal string "study_block", so a group matched by
          // `matchTokens` — the way a group is normally defined — never fired
          // here even when the planner applied it.
          var rhythm = (typeof resolvePolicy === "function") ? resolvePolicy(t, course, "study_block", null, t) : null;
          var systemPolicies = (typeof getSystemPolicies === "function") ? getSystemPolicies() : {};
          streamItem.breakDurationMin = (rhythm && rhythm.BREAK_DURATION_MIN !== undefined && rhythm.BREAK_DURATION_MIN !== null)
            ? rhythm.BREAK_DURATION_MIN : systemPolicies.BREAK_DURATION_MIN;
          streamItem.chunkDurationMin = (rhythm && rhythm.CHUNK_DURATION_MIN !== undefined && rhythm.CHUNK_DURATION_MIN !== null)
            ? rhythm.CHUNK_DURATION_MIN : systemPolicies.CHUNK_DURATION_MIN;

          if (isActive && !activeFocusSession) {
            activeFocusSession = {
              id: ev.getId(),
              eventId: ev.getId(),
              title: t,
              course: course,
              startMs: sMs,
              endMs: eMs,
              durationMin: totalMin,
              remainingMin: remainingMin,
              isHalfway: isHalfway,
              reflection: sessRec.reflection || null,
              consecutiveStuck: sessRec.consecutiveStuck || 0,
              status: sessRec.status || "active",
              whyThisBlockExists: streamItem.whyThisBlockExists
            };
          } else if (isUpcoming && !upcomingSession) {
            upcomingSession = {
              id: ev.getId(),
              title: t,
              startMs: sMs,
              endMs: eMs,
              startsInMin: Math.max(0, Math.round((sMs - nowMs) / 60000))
            };
          }
        } else if (itemType === "handledning") {
          var hLoc = ev.getLocation() || "";
          var stuckTasks = openTasks.filter(function(tk) {
            return (tk.course === course || tk.courseId === course) &&
              (tk.consecutiveStuck > 0 || tk.isStuck || tk.handledningQuestion);
          });
          var hStuckTasks = stuckTasks;
          var hCourseTasks = openTasks.filter(function(tk) {
            return (tk.course === course || tk.courseId === course);
          });
          streamItem.room = hLoc || "";
          streamItem.stuckTasks = hStuckTasks.map(function(tk) {
            return {
              id: tk.id,
              title: tk.title,
              consecutiveStuck: tk.consecutiveStuck || 0,
              question: tk.handledningQuestion || "",
              queuedAt: tk.handledningQuestionQueuedAt || null
            };
          });
          streamItem.courseTasks = hCourseTasks.map(function(tk) { return { id: tk.id, title: tk.title }; });
          // The travel buffer is a real setting — global, and overridable per
          // course — and this line was a bare `15` that ignored both. Anything
          // the user chose here was displayed as 15 forever.
          // Same two-argument shape as the rhythm read above, and the same
          // reason: without the title the chain is searched for "handledning".
          var travel = (typeof resolvePolicy === "function") ? resolvePolicy(t, course, "handledning", null, t) : null;
          var travelFallback = (typeof getSystemPolicies === "function") ? getSystemPolicies().TRAVEL_BUFFER_MIN : null;
          streamItem.travelBufferMin = (travel && travel.TRAVEL_BUFFER_MIN !== undefined && travel.TRAVEL_BUFFER_MIN !== null)
            ? travel.TRAVEL_BUFFER_MIN : travelFallback;
        } else if (itemType === "lecture") {
          var loc = ev.getLocation() || "";
          var desc = ev.getDescription() || "";
          var overrideRec = (typeof getOverrideRecord === "function") ? getOverrideRecord(ev.getId()) : null;
          var skipPreread = /#skip-preread/i.test(desc) || (overrideRec && overrideRec.skipPreread);
          var skipReview = /#skip-review/i.test(desc) || (overrideRec && overrideRec.skipReview);
          var coursePolicy = (typeof getCoursePolicyRecord === "function") ? getCoursePolicyRecord(course) : null;
          var annotations = (typeof parseLectureAnnotations === "function") ? parseLectureAnnotations(desc) : { readings: [], exercises: [] };

          streamItem.room = loc || "";
          streamItem.skipPreread = !!skipPreread;
          streamItem.hasPreread = !skipPreread;
          streamItem.skipReview = !!skipReview;
          streamItem.hasReview = !skipReview;
          streamItem.coursePolicy = coursePolicy;
          streamItem.readings = annotations.readings || [];
          streamItem.exercises = annotations.exercises || [];
          /* Whether this lecture is owed as catch-up (mark_lecture, or the generator deciding it was missed),
             so the app can show "missed" after a reload instead of forgetting what the user told it. */
          var lecDebt = (typeof getSessionRecord === "function") ? getSessionRecord("LECTURE_DEBT:" + ev.getId()) : null;
          streamItem.missedDebtMin = lecDebt ? (lecDebt.debtMinutes || 0) : 0;
          streamItem.missedMarkedInApp = !!(lecDebt && lecDebt.markedInApp);
          streamItem.lectureSkipped = !!(lecDebt && lecDebt.skipped);
          streamItem.lectureSelfTaught = lectureSelfTaught(course, ev.getId());   // S06: optional, no pre-read or review, until the student taps "going"
          // "This event was customised" used to mean "this event's description
          // carries a tag", because a tag was the only per-event home there was.
          // The override record is a second home and now holds real settings, so
          // the flag has to consult both or a saved setting would read as
          // uncustomised.
          streamItem.isInstanceOverridden = !!(/#skip-(?:preread|review)/i.test(desc) || (annotations.readings && annotations.readings.length > 0) || (annotations.exercises && annotations.exercises.length > 0) || Object.keys(overrideSettings).length > 0);
        }

        /* ── The per-event tier, published like the course tier above ─────────
           `streamItem.coursePolicy` is published so the Inspector's course scope
           can show what the course actually holds. The instance tier was never
           published at all, so a setting stored on the record was invisible to
           the screen that had just set it: `buildScopeStack` fell back to the
           item's own keys, and for a study block `chunkDurationMin` is the
           rhythm the block was built with — so a number the engine had resolved
           from the course or the global settings was badged "Event Override".
           The screen claiming the user's decision for the engine's is the same
           defect from the other side, and it is why the writer and this
           publisher have to land together. */
        streamItem.overrides = overrideSettings;

        dayStream.push(streamItem);
      }
    }
  } catch(e) {
    if (typeof Logger !== "undefined") Logger.log("[get_cockpit_state] Calendar scan warning: " + e);
  }

  // 4. Flight plan
  var allTasks = listAllTaskRecords();
  var openTasks = allTasks.filter(function(r) { return !r.completed; });
  var completedTasks = allTasks.filter(function(r) { return !!r.completed; });

  var flightPlan = [];
  for (var t = 0; t < openTasks.length; t++) {
    var task = openTasks[t];
    var totalChunks = task.totalChunks || Math.ceil((task.estHours || 4.0) * 60
      / ((typeof taskChunkUnitMin === 'function') ? taskChunkUnitMin(task) : 50));   // in the task's own block length
    var doneChunks = task.completedChunks || 0;
    var remChunks = Math.max(0, totalChunks - doneChunks);
    var daysLeft = Math.max(0.1, Math.round((task.dueAtMs - nowMs) / 86400000 * 10) / 10);
    var burnRate = Math.round((remChunks / Math.max(1, Math.floor(daysLeft))) * 10) / 10;
    /* One ladder. This loop used to compute the pace TWICE from one burn rate,
       one line apart, with different thresholds -- `pacingStatus` at 2.0/4.0 and
       `status` (the field the card colours by) at 1.0/2.0 -- so at a burn rate of
       3.0 the card printed "Crunch Pace" in red under "High Urgency". The pace now
       comes from `paceStatusFor`, which reads the two editable knobs, so the
       colour, the sentence and the engine's own answer are the same variable.

       The branch below only runs if this file is loaded WITHOUT rules.js, which
       cannot happen on the platform (Apps Script gives every file one global
       scope) and does not happen in the tests. It carries the shipped defaults so
       a bare load still answers something sane, and `test_pace_vocabulary.js`
       asserts those two constants equal the `def` of `BASELINE_CHUNKS_PER_DAY` and
       `MAX_CHUNKS_PER_DAY` -- a fallback asserted equal to the source of truth is
       not a second opinion. Same treatment as `SE_DEFAULTS`. */
    var pacingStatus = (typeof paceStatusFor === 'function')
      ? paceStatusFor(burnRate)
      : ((burnRate > PACE_FALLBACK_MAX_CHUNKS) ? "infeasible"
        : ((burnRate > PACE_FALLBACK_BASELINE_CHUNKS) ? "crunch" : "on_track"));
    // work with no deadline cannot miss one (X3c): at most it is going as fast as the day allows
    if (pacingStatus === 'infeasible' && task.dueAtAssumed === true) pacingStatus = 'crunch';
    /* The sentence's status phrase comes from the SAME vocabulary as the colour,
       not from a third table of words. It used to be a chained ternary whose
       final `else` was a catch-all: any status the chain did not recognise --
       including one added later by the engine -- was printed as "High Urgency".
       That is the mirror of the client's retired `|| statusColors.on_track`
       fallback, and it fails the same way: a state nobody understands is
       reported as the most alarming thing rather than surfacing as unknown.
       `on_track` was also named "Steady Flow" here, "Calm Flow" in
       scheduling_engine.js and "On Track" in the vocabulary -- three names for
       one state. Derived, so the words cannot disagree with the colour the card
       paints, and an unknown status names itself.

       The engine's "Calm Flow" survives, deliberately: its composer writes into
       `LAST_FLIGHT_PLAN`, which nothing reads (measured -- the property has no
       reader outside the line that sets it), so that prose reaches no user and
       unifying dead wording would be churn. What the engine's composer DOES have
       to keep is its shape: an if/else-if chain with no catch-all, so an
       unrecognised status leaves the sentence empty and the label path shows it.
       `test_pace_vocabulary.js` asserts both facts. */
    var pacingWord = (typeof paceStyle === 'function')
      ? paceStyle(pacingStatus).label
      : pacingStatus;
    var pacingMsg = remChunks + " chunks left · " + pacingWord;

    var fpItem = (typeof createFlightPlanItem === 'function')
      ? createFlightPlanItem({
          taskId: task.id,
          course: task.course,
          title: task.title,
          burnRate: burnRate,
          status: pacingStatus,
          remainingChunks: remChunks,
          // what is left of its estimate (Q107), not its chunks rounded up: the checklist and this say the same
          remainingHours: (task.passport && task.passport.hold === true) ? 0 : (typeof taskNeedMinutes === 'function')
            ? (function () { var mm = taskNeedMinutes(task); return Math.round(Math.max(0, mm.needMin - mm.doneMin) / 60 * 100) / 100; })()
            : Math.round(remChunks * 50 / 60 * 10) / 10,
          daysLeft: daysLeft
        })
      : {
          taskId: task.id,
          course: task.course,
          title: task.title,
          burnRate: burnRate,
          status: pacingStatus
        };

    var fullFp = Object.assign(fpItem, {
      kind: task.kind,
      totalChunks: totalChunks,
      pacingStatus: pacingStatus,
      pacingMessage: pacingMsg
    });

    flightPlan.push(fullFp);

    // A pacing status is a real answer to "how is this task going", but it is a
    // different question from "why is this block in this slot". It used to be
    // written over the placement account whenever one was not the literal
    // string "Pacing: Active Focus Session" — which, since the engine recorded
    // nothing, was always. Now it fills the line only when the placement left
    // nothing behind, so a block that knows which deadline it was built around
    // keeps saying that, and a block that does not gets the pacing read.
    if (activeFocusSession && !activeFocusSession.whyThisBlockExists) {
      if (activeFocusSession.title.indexOf(task.course) !== -1 || activeFocusSession.title.indexOf(task.title) !== -1) {
        activeFocusSession.whyThisBlockExists = "Pacing: " + pacingMsg;
        activeFocusSession.course = task.course;
      }
    }
  }

  // Include completed tasks with emerald badge
  for (var c = 0; c < completedTasks.length; c++) {
    var cTask = completedTasks[c];
    var cFp = (typeof createFlightPlanItem === 'function')
      ? createFlightPlanItem({
          taskId: cTask.id,
          course: cTask.course,
          title: cTask.title,
          burnRate: 0,
          status: 'completed',
          remainingChunks: 0,
          remainingHours: 0,
          daysLeft: 0
        })
      : {
          taskId: cTask.id,
          course: cTask.course,
          title: cTask.title,
          burnRate: 0,
          status: 'completed'
        };

    flightPlan.push(Object.assign(cFp, {
      kind: cTask.kind,
      totalChunks: cTask.totalChunks,
      completedChunks: cTask.totalChunks || cTask.completedChunks || 0,
      pacingStatus: 'completed',
      pacingMessage: '✓ Completed'
    }));
  }

  // 5. Deficit telemetry
  var deficitTelemetry = {
    hasDeficit: false,
    deficitChunks: 0,
    deficitHours: 0,
    affectedTask: null,
    message: "Schedule is fully balanced."
  };
  try {
    var rawDeficit = _props() ? _props().getProperty("LAST_DEFICIT_TELEMETRY") : null;
    if (rawDeficit) {
      var parsedDeficit = JSON.parse(rawDeficit);
      if (parsedDeficit && parsedDeficit.hasDeficit) {
        deficitTelemetry = parsedDeficit;
      } else if (parsedDeficit && parsedDeficit.outlook) {
        deficitTelemetry.outlook = parsedDeficit.outlook;   // the outlook is shown when nothing is short, too
      }
    }
  } catch(e) {}

  // 6. TimeEdit Feeds (Auto-populate from script properties and course policies)
  var timeEditFeeds = {};
  if (typeof getAllTimeEditFeeds === "function") {
    try {
      var allFeeds = getAllTimeEditFeeds() || {};
      for (var fKey in allFeeds) {
        if (allFeeds[fKey]) timeEditFeeds[fKey] = allFeeds[fKey];
      }
    } catch(e) {}
  } else if (typeof PropertiesService !== "undefined") {
    try {
      var rawCustom = PropertiesService.getScriptProperties().getProperty("CUSTOM_TIMEEDIT_FEEDS");
      if (rawCustom) {
        var parsedFeeds = JSON.parse(rawCustom);
        for (var pKey in parsedFeeds) {
          if (parsedFeeds[pKey]) timeEditFeeds[pKey] = parsedFeeds[pKey];
        }
      }
    } catch(e) {}
  }
  // Also collect any timeEditUrl stored directly on course policies
  if (typeof listAllCoursePolicies === "function") {
    try {
      var pols = listAllCoursePolicies() || [];
      for (var pi = 0; pi < pols.length; pi++) {
        if (pols[pi] && pols[pi].courseId && pols[pi].timeEditUrl) {
          timeEditFeeds[pols[pi].courseId] = pols[pi].timeEditUrl;
        }
      }
    } catch(e) {}
  }

    return {
      status: "success",
      action: "get_cockpit_state",
      activeFocusSession: activeFocusSession,
      upcomingSession: upcomingSession,
      // every fixed thing ranked, overlaps decided (Q116, moments.js)
      dayStream: _withBlockLabels((typeof resolveDayMoments === 'function') ? resolveDayMoments(dayStream) : dayStream),
      flightPlan: flightPlan,
      deficitTelemetry: deficitTelemetry,
      recap: (function () { try { return studyRecap(); } catch (eRc) { return null; } })(),
      clearedToday: (function () { try { return clearedSlotsToday(); } catch (eCl) { return null; } })(),
      /* What was really studied today, by course (Q78): the study log, which since Q78 is Focus and time logged by hand,
         never a block's length. Today says "studied" from this, not from the blocks ticked. */
      studiedToday: (function () {
        try {
          var d0 = new Date(nowMs); d0.setHours(0, 0, 0, 0);
          var row = readStudyLog(d0.getTime(), d0.getTime())[0];
          return row ? { dayMs: row.dayMs, total: row.total, byCourse: row.byCourse, bySource: row.bySource } : null;
        } catch (eSt) { return null; }
      })(),
      energyScore: energyScore,
      // the pace in force and what a day holds at each pace (Q103): the pill, the pace menu, Today and Week read it
      pace: paceNow,
      /* Each day's shape for focus (Q128, focus_day.js): its midday reset, its hard, steady and light time, the last
         caffeine; from the same fixed events and settings the planner shapes it with. Today and Week draw it, Focus says
         which kind of time it is now. [] when "Shape each day for focus" is off. */
      focusDays: (function () {
        try {
          /* asked first, from the stored settings, so a day that is not shaped costs nothing: the planner's bag below is
             built once per run otherwise (P6-1), and only a shaped day needs it here (All-in moves the day's window) */
          if (typeof focusDaysBetween !== 'function' || typeof focusDayOn !== 'function' || !focusDayOn(null)) return [];
          var fdEvents = (allDayEvs || []).map(function (ev) {
            return { id: ev.getId(), title: ev.getTitle() || '', startMs: ev.getStartTime().getTime(), endMs: ev.getEndTime().getTime() };
          });
          var fdBag = (typeof buildPlannerPolicyBag === 'function') ? buildPlannerPolicyBag() : null;
          return focusDaysBetween(dayStart.getTime(), dayEnd.getTime() + 1000, fdEvents, fdBag);
        } catch (eFd) { return []; }
      })(),
      openTasks: _withTaskFacts(openTasks, deficitTelemetry && deficitTelemetry.outlook && deficitTelemetry.outlook.ready, deficitTelemetry && deficitTelemetry.outlook && deficitTelemetry.outlook.atPace),
      completedTasks: _withResitFlag(completedTasks),
      containers: allContainersList,
      timeEditFeeds: timeEditFeeds,
      /* The per-course app palette, so the UI does not have to carry its own.
         It used to: `cockpitMapper.ts` had an eight-value `PALETTE` of its own,
         which meant the app's colours were a second source of truth that no
         other surface could see. Sent here rather than through a new action
         because this read already carries the rest of the cross-cutting config
         (`timeEditFeeds`, `containers`) and a new action is a three-place edit
         (chain, registry, pure-read list) for one array. */
      coursePalette: (typeof COURSE_APP_PALETTE !== "undefined" && COURSE_APP_PALETTE) ? COURSE_APP_PALETTE : [],
      /* When the planner last ran (Q102, 2026-10-08): the app compares it with its open work's createdAt and replans once
         when there is work the plan has never seen. Production: an AI answer made Assignment 3's steps tasks at 14:09,
         the planner had last run at 14:06, and nothing ran it again (a passport write only re-read the plan), so the
         steps due that Friday had no time all evening. */
      lastEngineRunMs: (function () {
        try { return Number(PropertiesService.getScriptProperties().getProperty("LAST_SCHEDULING_ENGINE_RUN_MS")) || null; } catch (eLr) { return null; }
      })(),
      timestamp: new Date(nowMs).toISOString()
    };
  } finally {
    if (ownsReadScope) _endScopedPropertiesCache();
  }
}

/**
 * Computes the complete cockpit state and caches it in PropertiesService.
 * Called by the 15-minute background trigger (or on explicit refresh/mutation).
 */
/**
 * Which calendar day a cockpit state describes -- the property a cache has to
 * match before it is allowed to answer.
 *
 * Deliberately a string and not a timestamp: the cockpit is a view of ONE
 * calendar day, and two instants inside the same day are the same view.
 * `Utilities.formatDate` with the script timezone is the same clock the day
 * window in `get_cockpit_state` is built from, so the key and the query agree
 * about where midnight falls.
 */
function cockpitDayKey(ms) {
  var d = new Date(ms);
  try {
    var tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone)
      ? Session.getScriptTimeZone() : 'UTC';
    return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  } catch (e) {
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
}

/* ── the cockpit cache and the 9KB property ceiling ──────────────────────────

   PropertiesService refuses a value larger than the per-property quota, and the
   unit it refuses on is BYTES. This file used to guard with `payload.length`,
   which is UTF-16 code units -- a different number on every payload this app
   builds, because every payload it builds carries Swedish titles and emoji. The
   healthcheck measured bytes, so the writer and the reporter disagreed about the
   size of the same value. Both now call `_utf8Bytes`, and
   `COCKPIT_CACHE_LIMIT_BYTES` is the one number they share.
   ------------------------------------------------------------------------- */

var COCKPIT_CACHE_LIMIT_BYTES = 9216;
/* Left unwritten on every payload: the quota is checked by the store AFTER the
   value is built, so a payload that lands exactly on the limit is a payload
   whose acceptance depends on the store's arithmetic rather than ours. */
var COCKPIT_CACHE_HEADROOM_BYTES = 512;

/* The cockpit payload outgrew the property store, and no amount of
   shedding brings it back: a real sixteen-event day is 20,022 bytes,
   and the fields the screen actually reads already come to more than
   9,216 once it has sixteen items on it. So the payload moved to the
   store that has room, and `description` -- 8,849 bytes of it, with no
   reader anywhere in the client -- stopped being sent at all.

   This is NOT `COCKPIT_CACHE_LIMIT_BYTES` and must never become it.
   The healthcheck measures every property against that one, so raising
   it would silently stop it reporting a property that really is over,
   such as TIMEEDIT_UID_MAP at 11,193 bytes. Two stores, two ceilings. */
var COCKPIT_CACHE_STORE_LIMIT_BYTES = 102400;
var COCKPIT_CACHE_KEY = 'COCKPIT_STATE_V2';
var COCKPIT_CACHE_TTL_SECONDS = 21600;

/**
 * The store the cockpit payload is cached in, or null when there is none.
 *
 * `CacheService` holds 100 KB in a single key, against the 9 KB a script
 * property holds, and the payload needs the room. A null return is not a
 * failure to work around: it means the caller keeps the payload in the
 * property store, which is exactly what it did before this existed.
 */
function _cockpitCacheStore() {
  try {
    if (typeof CacheService !== 'undefined' && CacheService && CacheService.getScriptCache) {
      return CacheService.getScriptCache();
    }
  } catch (e) { /* no cache service: the payload stays in the property store */ }
  return null;
}

/**
 * The UTF-8 length of a string, in bytes.
 *
 * `Utilities.newBlob` is the authority and is preferred whenever it is there.
 * The manual count below it is not a convenience: the tests run this file in a
 * sandbox with no `Utilities`, and a size guard that silently falls back to
 * `str.length` would be measuring the wrong unit again in exactly the place
 * that cannot notice.
 */
function _utf8Bytes(str) {
  if (str === null || str === undefined) return 0;
  var s = String(str);
  if (typeof Utilities !== 'undefined' && Utilities && Utilities.newBlob) {
    try { return Utilities.newBlob(s).getBytes().length; } catch (e) { /* fall through */ }
  }
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }   // surrogate pair -> 4 bytes
    else n += 3;
  }
  return n;
}

/**
 * Delete `keys` from `state` and from the records inside it, one level deep.
 *
 * Shallow on purpose. The payload is a record of arrays of records, and a
 * recursive walk over a structure this app builds is a walk that will one day
 * delete a key the client needs from somewhere nobody thought to look.
 */
function _cockpitDropKeys(state, keys) {
  function scrub(o) {
    if (!o || typeof o !== 'object') return;
    for (var i = 0; i < keys.length; i++) {
      if (Object.prototype.hasOwnProperty.call(o, keys[i])) delete o[keys[i]];
    }
  }
  scrub(state);
  for (var k in state) {
    if (!Object.prototype.hasOwnProperty.call(state, k)) continue;
    var v = state[k];
    if (Object.prototype.toString.call(v) === '[object Array]') {
      for (var j = 0; j < v.length; j++) scrub(v[j]);
    } else if (v && typeof v === 'object') {
      scrub(v);
    }
  }
}

/**
 * The shed ladder, cheapest loss first. Applied in order, and after every rung
 * the payload is measured again -- the point of the ladder is that it stops as
 * soon as the payload fits, so an ordinary day sheds nothing at all.
 */
/* Each task with `isResit`, so Work says "Re-exam" from one definition (classifier.js isResitWork), not from a word list in the UI. */
function _withResitFlag(list) {
  return (list || []).map(function (t) {
    return (typeof isResitWork === 'function' && isResitWork(t)) ? Object.assign({}, t, { isResit: true }) : t;
  });
}

/* Each open task with the facts every screen must say the same way: `isResit`, and `readiness` (how ready it will be by its
   date at this pace), from progress.js _pgVerdict, the ONE definition Progress uses (2026-10-01, the student: "Coming up
   says 94, Progress says 97": Today computed its own number in the browser from other inputs). */
function _withTaskFacts(list, ready, atPace) {
  var now = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
  var ident = _taskRequirementIdentity();
  return _withResitFlag(list).map(function (t) {
    if (!t) return t;
    var out = t;
    var _cc = _stableCourseCode(t.course);
    if (_cc) out = Object.assign({}, out, { courseCode: _cc });
    // what kind of work it is to focus on (Q128, focus_day.js): the student's word, else what the work is
    if (typeof taskLoadOf === 'function') { var ld = taskLoadOf(t); out = Object.assign({}, out, { load: ld.load, loadByUser: ld.byUser }); }
    // its requirement's identity, read now from the passports (never a copy that can go stale)
    if (ident[t.id]) out = Object.assign({}, out, { reqLabel: ident[t.id].label,
      reqDetail: (typeof _psM === 'function') ? _psM('requirementDetailOf')(t.title, ident[t.id].label) : null });
    if (typeof _pgVerdict !== 'function' || typeof _pgTaskMinutes !== 'function' || t.completed) return out;
    // the passport's word first, as Progress reads it (progress.js _pgRow): sat or handed in, the result is awaited
    var st = ident[t.id] && ident[t.id].stage;
    if (st === 'waiting_result' || st === 'done') return Object.assign({}, out, { readiness: { verdict: st === 'done' ? 'done' : 'waiting', readyFraction: st === 'done' ? 1 : null, readyOnMs: null } });
    try {
      var v = _pgVerdict(t, _pgTaskMinutes(t), ready || {}, now);
      var rd = { verdict: v.verdict, readyFraction: v.readyFraction === undefined ? null : v.readyFraction, readyOnMs: v.readyOnMs || null };
      // the same forecast at the pace kept, as Progress says it (progress.js _pgRow atPace): one rule, so the screens agree
      if (atPace && atPace.ready && (v.verdict === 'ready' || v.verdict === 'short' || v.verdict === 'on_the_way')) {
        var kv = _pgVerdict(t, _pgTaskMinutes(t), atPace.ready, now);
        if (kv && (kv.verdict === 'ready' || kv.verdict === 'short' || kv.verdict === 'on_the_way') && (kv.verdict !== v.verdict || Math.abs((kv.readyFraction || 0) - (v.readyFraction || 0)) >= 0.02)) {
          rd.atPace = { verdict: kv.verdict, readyFraction: kv.readyFraction === undefined ? null : kv.readyFraction, readyOnMs: kv.readyOnMs || null, dailyMin: atPace.dailyMin, days: atPace.days };
        }
      }
      return Object.assign({}, out, { readiness: rd });
    } catch (e) { return out; }
  });
}

/* Each study block of a course requirement's work carries that requirement's label ("Assignment 2"), so the timeline, the
   Now card and the Week grid name it as Progress and Work do; its own title stays for what the block is (a phase). */
/* A course's stable code (the feed tag / registry key, upper-cased): null for General, Personal and an empty value. */
function _stableCourseCode(course) {
  var c = String(course || '').trim();
  if (!c || /^(?:general|personal)$/i.test(c)) return null;
  return c.toUpperCase();
}

function _withBlockLabels(stream) {
  var ident = _taskRequirementIdentity();
  return (stream || []).map(function (e) {
    if (!e) return e;
    var o = e.taskId && ident[e.taskId] ? Object.assign({}, e, { reqLabel: ident[e.taskId].label }) : e;
    /* the course's stable code beside its name (additive): the study app ties a folder to a course by it */
    var cc = _stableCourseCode(o.course);
    return cc ? Object.assign({}, o, { courseCode: cc }) : o;
  });
}

/* {taskId: {label}} for every task a course requirement stands for: passport_model.js requirementIdentity, over the
   passports as they are now (inside the read snapshot: no extra store reads). One definition for every screen. */
function _taskRequirementIdentity() {
  var out = {};
  try {
    if (typeof _psAllPassports !== 'function' || typeof _psM !== 'function') return out;
    var all = (typeof _props === 'function' ? _props() : PropertiesService.getScriptProperties()).getProperties();
    _psAllPassports(all).forEach(function (p) {
      var ids = _psM('requirementIdentity')(p.root);
      // ...and where it stands on its chain (progress.js _pgStage: sat and waiting for the result, passed), so Today and
      // Work say what Progress says (2026-10-06, audit_live: a re-exam sat yesterday read "unknown" beside "waiting")
      (p.root.children || []).forEach(function (n) {
        if (n.linkedTaskId && ids[n.id]) out[n.linkedTaskId] = { label: ids[n.id].label,
          stage: (typeof _pgStage === 'function') ? _pgStage(n, null) : null };
        /* a step of it planned on its own (Q97): the step of that requirement, "Assignment 3 · Before the workshop" */
        if (!ids[n.id]) return;
        (function walk(x) { (x.children || []).forEach(function (c) {
          if (c.linkedTaskId && c.linkedTaskId !== n.linkedTaskId && !out[c.linkedTaskId]) out[c.linkedTaskId] = { label: ids[n.id].label + ' · ' + c.name, stage: null, step: true };
          walk(c);
        }); })(n);
      });
    });
  } catch (e) { /* the titles stand */ }
  return out;
}

var COCKPIT_SHED_STEPS = [
  /* 1 -- the list fields, cut to what a list needs to render. */
  function (s) {
    s.containers = (s.containers || []).map(function (c) {
      return { id: c.id, name: c.name, type: c.type, icon: c.icon, courseCode: c.courseCode };
    });
    s.openTasks = (s.openTasks || []).map(function (t) {
      return { id: t.id, title: t.title, course: t.course, kind: t.kind, workKind: t.workKind, dueAt: t.dueAt,
               totalChunks: t.totalChunks, completedChunks: t.completedChunks };
    });
  },
  /* 2 -- the prose, and this is the rung that matters. `dayStream` is the heavy
     field: every item carries `whyThisBlockExists`, a full sentence, and
     `suggestedGroups`, an array. Dropping them costs the first paint its
     rationale text and nothing else -- the Why? panel asks the server again when
     it is opened, which is the path it already uses on every other day. */
  function (s) {
    _cockpitDropKeys(s, ['whyThisBlockExists', 'suggestedGroups', 'reflection']);
  },
  /* 3 -- the completed history. No card on the page reads it. */
  function (s) {
    s.completedTasks = [];
  }
];


/* The cockpit cache's "now" is the app's Clock, like the cockpit it caches (2026-10-02): it asked Date.now() which day was
   today, so a simulated or replayed day (Clock set by audit_sim, sim_days, look.js, the probes) was served the real
   day's stream once real midnight passed. In production the two are the same clock. */
function _ckNowMs() { return (typeof Clock !== "undefined" && Clock && typeof Clock.now === "function") ? Clock.now().getTime() : Date.now(); }

function computeAndCacheCockpitState(params) {
  var state = get_cockpit_state(params || { targetDateMs: Date.now() });

  // Safe payload creation (strip any undefined fields and ensure compact footprint)
  var safeState = JSON.parse(JSON.stringify(state));

  var payload = JSON.stringify(safeState);
  var bytes = _utf8Bytes(payload);
  var shed = 0;

  /* The store the payload is about to be written to decides how much room
     there is, so the ceiling is asked for rather than assumed. Measuring a
     cache-bound payload against the property limit refuses a payload that
     fits perfectly; measuring a property-bound payload against the cache
     limit writes one the store will throw on. */
  var cacheStore = _cockpitCacheStore();
  var ceiling = cacheStore ? COCKPIT_CACHE_STORE_LIMIT_BYTES : COCKPIT_CACHE_LIMIT_BYTES;
  var working = ceiling - COCKPIT_CACHE_HEADROOM_BYTES;

  /* Shed in order, and measure after every rung. The shed used to run once and
     the payload was written whatever came out of it, so a payload that stayed
     over the limit was written anyway and the store was left to refuse it. */
  while (bytes > working &&
         shed < COCKPIT_SHED_STEPS.length) {
    COCKPIT_SHED_STEPS[shed](safeState);
    shed++;
    payload = JSON.stringify(safeState);
    bytes = _utf8Bytes(payload);
  }

  try {
    var props = (typeof _props === 'function') ? _props() : ((typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null);
    /* The cache is TODAY's cockpit -- that is what `doGet` injects and what the
       background trigger refreshes. A caller who asked about another day gets an
       answer, but not a cache: writing tomorrow's stream under today's key is
       how the timeline came to show a day that is not the one it named. */
    var askedMs = (params && params.targetDateMs) ? parseInt(params.targetDateMs, 10) : Date.now();
    if (isNaN(askedMs)) askedMs = Date.now();
    var askedDay = cockpitDayKey(askedMs);
    var isMultiDay = params && ((params.days && params.days > 1) || (params.rangeDays && params.rangeDays > 1) || params.startDateMs);
    if (props && !isMultiDay && askedDay === cockpitDayKey(_ckNowMs())) {
      if (bytes > ceiling) {
        /* Every rung ran and it is still over. Writing it means the store may
           refuse, and a refusal is caught below and reported to the Apps Script
           execution log -- which nobody reads -- so the caller would get a fresh
           answer while every later reader was served a stale value under a
           timestamp that still looked current. Not writing is the honest
           outcome: the previous value keeps its own old timestamp, and a reader
           can see the cache is stale rather than being told it is fresh. */
        if (typeof console !== 'undefined') {
          console.warn('[StudyFlow] cockpit cache NOT written: ' + bytes +
                       ' bytes after ' + shed + ' shed step(s); limit is ' +
                       ceiling +
                       '. Readers will recompute until this fits.');
        }
      } else {
        if (cacheStore) {
          /* THE ORDER IS THE SAFETY, and it is the whole reason this is not
             one line. The payload is taken OUT of the property before it is
             put into the cache, so no interruption between the two can leave
             an old payload in the property for the reader to fall back to
             and serve as fresh. Every prefix of this sequence ends with
             either the right payload or no payload -- never with a stale
             one wearing a current day key. */
          props.deleteProperty('CACHE:COCKPIT_STATE');
          cacheStore.put(COCKPIT_CACHE_KEY, payload, COCKPIT_CACHE_TTL_SECONDS);
          props.setProperty('CACHE:COCKPIT_STATE_TS', String(_ckNowMs()));
          props.setProperty('CACHE:COCKPIT_STATE_DAY', askedDay);
        } else {
          props.setProperty('CACHE:COCKPIT_STATE', payload);
          props.setProperty('CACHE:COCKPIT_STATE_TS', String(Date.now()));
          props.setProperty('CACHE:COCKPIT_STATE_DAY', askedDay);
        }
      }
    }
  } catch(err) {
    if (typeof console !== 'undefined') console.warn('Failed to cache cockpit state:', err);
  }

  return safeState;
}

/**
 * Retrieves the pre-computed cached cockpit state in sub-50ms without calendar API calls.
 * Used by doGet() for 0ms template injection and getCockpitStateRpc for fast client updates.
 */
/**
 * Drop the cached cockpit state, so the next read recomputes it.
 *
 * The cache is a function of the stores -- containers, overrides, task records,
 * course policies. A write to any of them makes it a statement about a world
 * that no longer exists, and until this existed nothing ever said so: the value
 * was written by the 15-minute trigger and read by every client refresh, so a
 * click took effect on the server and stayed invisible on screen until the
 * trigger happened to run again.
 *
 * Deleting the day key alone would be enough -- the reader refuses a cache whose
 * day is not the day it was asked for -- but all three go together, so no half
 * of the pair can be read back on its own.
 */
function _getCockpitEpoch() {
  try {
    var p = (typeof _props === 'function') ? _props() : ((typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null);
    var ep = p ? p.getProperty('CACHE:COCKPIT_EPOCH') : null;
    return ep || '1';
  } catch(e) { return '1'; }
}

function invalidateCockpitCache() {
  try {
    var props = (typeof _props === 'function') ? _props() : ((typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null);
    if (props) {
      props.deleteProperty('CACHE:COCKPIT_STATE');
      props.deleteProperty('CACHE:COCKPIT_STATE_TS');
      props.deleteProperty('CACHE:COCKPIT_STATE_DAY');
      /* A fresh value, not the old one plus one (F-34). The increment was a read-modify-write with no lock: two
         invalidations that read the same epoch wrote the same next one, so a reader that cached between them
         kept a key the second change never retired. Nothing compares epochs by size; they only key the cache. */
      props.setProperty('CACHE:COCKPIT_EPOCH', Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
    }
    var cacheStore = _cockpitCacheStore();
    if (cacheStore) cacheStore.remove(COCKPIT_CACHE_KEY);
    return true;
  } catch (e) {
    return false;
  }
}

/* Refresh the cockpit cache AFTER a change, under the key the page reads (F-34).
   The engine and the pipeline used to call computeAndCacheCockpitState() here, which writes the single-day key;
   doGet and the client read the 28-day key (`{days: 28}`, backendBridge.fetchCockpitState), which a background
   run never retired, so the page could be served the plan from before the run for the life of that entry.
   Invalidating first gives the change a new epoch, so the 28-day read below computes and stores the new world. */
function prewarmCockpitCache() {
  invalidateCockpitCache();
  return getCachedCockpitState(cockpitPageWindow());
}

/* THE PAGE'S WINDOW, ONE DEFINITION (Q56, 2026-10-02). What the app draws from: the past week and four weeks ahead
   (backendBridge.ts COCKPIT_WINDOW says the same; probe_q56_open_fast.js holds them equal). doGet inlined, and every
   warm-up cached, {days: 28} while the app read {days: 35, days_back: 7}: a different cache key, so the app's own read
   computed the whole plan again on every open (8.1 s measured on production) after the page had paid for one already. */
var COCKPIT_PAGE_WINDOW_DAYS = 35;
var COCKPIT_PAGE_WINDOW_BACK = 7;
function cockpitPageWindow() { return { days: COCKPIT_PAGE_WINDOW_DAYS, days_back: COCKPIT_PAGE_WINDOW_BACK }; }

/* A MULTI-DAY COCKPIT IS STORED COMPRESSED (Q56). Apps Script's cache refuses a value over 100 KB, and the student's
   35-day cockpit is ~114 KB of JSON (160 KB as the page receives it): every put was refused, so on production this cache
   never held a single entry and every read built the plan again (7-11 s measured). gzip takes it to a fraction of that.
   'gz:' marks a packed value; anything else is read as plain JSON (an entry written before this change). */
function _ckPack(payload) {
  try {
    if (typeof Utilities !== 'undefined' && Utilities.gzip && Utilities.base64Encode) {
      var packed = 'gz:' + Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(payload, 'application/json')).getBytes());
      if (_utf8Bytes(packed) < COCKPIT_CACHE_STORE_LIMIT_BYTES) return packed;
    }
  } catch (e) { /* plain below */ }
  return _utf8Bytes(payload) < COCKPIT_CACHE_STORE_LIMIT_BYTES ? payload : null;
}
function _ckUnpack(raw) {
  if (typeof raw !== 'string' || raw.indexOf('gz:') !== 0) return raw;
  return Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(raw.slice(3)), 'application/x-gzip')).getDataAsString();
}

/* A multi-day cockpit's cache key: the data epoch (any write retires it), the day it starts from, how many days, and
   how many days back. days_back was not in it, so {days: 35, days_back: 0} was served a {days: 35, days_back: 7}
   entry. */
function _cockpitWindowKey(params, epoch) {
  var dayAnchor = params.startDateMs ? Math.floor(parseInt(params.startDateMs, 10) / 86400000) : cockpitDayKey(_ckNowMs());
  var back = parseInt(params.days_back, 10) || 0;
  return 'CKPT_W_' + epoch + '_' + dayAnchor + '_' + (params.days || params.rangeDays || 7) + '_b' + back;
}

/* The cached cockpit for a window if there is one, WITHOUT computing it (Q56). What doGet inlines: Google cannot send the
   page until doGet returns, and computing the plan there added seconds to every open after a change (a tick retires the
   cache). On a miss the page goes out at once and the app draws the plan this device last saw while it reads the live
   one. */
function peekCachedCockpitState(params) {
  try {
    var cacheStore = _cockpitCacheStore();
    if (!cacheStore) return null;
    var raw = cacheStore.get(_cockpitWindowKey(params || cockpitPageWindow(), _getCockpitEpoch()));
    if (!raw) return null;
    var c = JSON.parse(_ckUnpack(raw));
    c.isCached = true;
    return c;
  } catch (e) { return null; }
}

/* Keep a multi-day cockpit someone just computed (a replan's reply), under the epoch read BEFORE it was computed: a
   change that lands in between gives the world a new epoch, so this entry is never served for it. */
function storeCockpitWindow(params, state, epochBefore) {
  try {
    var cacheStore = _cockpitCacheStore();
    if (!cacheStore || !state || state.status === 'error') return false;
    var packed = _ckPack(JSON.stringify(state));
    if (!packed) return false;
    cacheStore.put(_cockpitWindowKey(params, epochBefore || _getCockpitEpoch()), packed, 1800);
    return true;
  } catch (e) { return false; }
}

function getCachedCockpitState(paramsOrTargetDateMs) {
  var params = (typeof paramsOrTargetDateMs === 'object' && paramsOrTargetDateMs !== null)
    ? paramsOrTargetDateMs
    : { targetDateMs: paramsOrTargetDateMs };
  var isMultiDay = !!((params.days && params.days > 1) || (params.rangeDays && params.rangeDays > 1) || params.startDateMs);
  if (isMultiDay) {
    var cacheStore = _cockpitCacheStore();
    var epoch = _getCockpitEpoch();
    var weekKey = _cockpitWindowKey(params, epoch);
    if (cacheStore) {
      try {
        var rawWeek = cacheStore.get(weekKey);
        if (rawWeek) {
          var cachedWeek = JSON.parse(_ckUnpack(rawWeek));
          cachedWeek.isCached = true;
          return cachedWeek;
        }
      } catch(cwErr) {}
    }

    var multiState = get_cockpit_state(params);
    multiState.isCached = false;
    multiState.cacheAgeMs = null;

    if (cacheStore) {
      try {
        var weekPayload = _ckPack(JSON.stringify(multiState));
        if (weekPayload) {
          /* 1800, not 300. A multi-day payload is the expensive one -- it is the
             full serial calendar scan over the whole window -- and it keyed on
             the DAY, so a five-minute TTL meant the cache expired several times
             inside the span it was caching, which is most of a working session.
             A day-keyed entry cannot go stale within its own day, so the shorter
             TTL bought nothing but recomputation. Still well under the
             CacheService ceiling of 21600 (COCKPIT_CACHE_TTL_SECONDS). */
          cacheStore.put(weekKey, weekPayload, 1800);
        }
      } catch(putErr) {}
    }
    return multiState;
  }
  var wantMs = params.targetDateMs ? parseInt(params.targetDateMs, 10) : _ckNowMs();
  if (isNaN(wantMs)) wantMs = Date.now();
  var wantDay = cockpitDayKey(wantMs);

  /* A cache is an answer about the day it was computed for, and about no other
     day. Asking for a different day is not a cache miss waiting to be filled
     in -- it is a different question, and it is answered by computing that day.
     This is the branch that makes the timeline's date arrows do anything at
     all: the `get_cockpit_state` action used to reach this function with no
     argument whatever, so `targetDateMs` died here and every day rendered as
     today. */
  if (wantDay !== cockpitDayKey(_ckNowMs())) {
    var other = get_cockpit_state(params);
    other.isCached = false;
    other.cacheAgeMs = null;
    return other;
  }

  try {
    var props = (typeof _props === 'function') ? _props() : ((typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null);
    if (props) {
      /* The payload lives in the cache when there is one, and in the property
         only when there is not. Reading the property first would serve
         whatever an older deploy left there, under a DAY key that is current
         -- which is the stale-value defect this cache exists to avoid. */
      var cacheStore = _cockpitCacheStore();
      var raw = cacheStore ? cacheStore.get(COCKPIT_CACHE_KEY) : props.getProperty('CACHE:COCKPIT_STATE');
      var ts = props.getProperty('CACHE:COCKPIT_STATE_TS');
      var day = props.getProperty('CACHE:COCKPIT_STATE_DAY');
      /* `day === wantDay` and not `!day || day === wantDay`: a cache written
         before this key existed carries no day, so nothing on the machine can
         say which day it describes. It is treated as stale and recomputed once.
         Accepting it is the same defect one step quieter. */
      if (raw && day === wantDay) {
        var state = JSON.parse(raw);
        state.cacheAgeMs = Date.now() - Number(ts || 0);
        state.isCached = true;
        return state;
      }
    }
  } catch(e) {
    if (typeof console !== 'undefined') console.warn('Error reading cockpit cache:', e);
  }
  
  // Fallback if cache is empty: compute once synchronously
  return computeAndCacheCockpitState({ targetDateMs: _ckNowMs() });
}

var TaskRepository = {
  get: getTaskRecord,
  save: upsertTaskRecord,
  safeCreateOrUpdate: safeCreateOrUpdateTaskRecord,
  delete: deleteTaskRecord,
  listAll: listAllTaskRecords,
  listOpen: listOpenTaskRecords
};

var OverrideRepository = {
  get: getOverrideRecord,
  save: upsertOverrideRecord,
  delete: deleteOverrideRecord,
  listAll: listAllOverrideRecords
};

// ── Module exports for Node.js testing ──
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getAssignmentRecord: getAssignmentRecord,
    upsertAssignmentRecord: upsertAssignmentRecord,
    deleteAssignmentRecord: deleteAssignmentRecord,
    listAllAssignmentRecords: listAllAssignmentRecords,
    listOpenAssignmentRecords: listOpenAssignmentRecords,
    getSessionRecord: getSessionRecord,
    getSessionRecordByEventId: getSessionRecordByEventId,
    getSessionIndexByEventId: getSessionIndexByEventId,
    upsertSessionRecord: upsertSessionRecord,
    prewarmCockpitCache: prewarmCockpitCache,
    noteAppMovedBlock: noteAppMovedBlock,
    removeSessionRecord: removeSessionRecord,
    getSessionMap: getSessionMap,
    saveSessionMap: saveSessionMap,
    clearSessionMap: clearSessionMap,
    listAllSessionRecords: listAllSessionRecords,
    getTaskRecord: getTaskRecord,
    upsertTaskRecord: upsertTaskRecord,
    safeCreateOrUpdateTaskRecord: safeCreateOrUpdateTaskRecord,
    deleteTaskRecord: deleteTaskRecord,
    listAllTaskRecords: listAllTaskRecords,
    listOpenTaskRecords: listOpenTaskRecords,
    repairAssignmentStore: repairAssignmentStore,
    getUidMap: getUidMap,
    saveUidMap: saveUidMap,
    clearUidMap: clearUidMap,
    _uidMapFromAll: _uidMapFromAll,
    _uidMapWithLegacy: _uidMapWithLegacy,
    _uidPlanWrite: _uidPlanWrite,
    _uidKeys: _uidKeys,
    _uidTagOf: _uidTagOf,
    _runLocked: _runLocked,
    getOverrideRecord: getOverrideRecord,
    upsertOverrideRecord: upsertOverrideRecord,
    deleteOverrideRecord: deleteOverrideRecord,
    listAllOverrideRecords: listAllOverrideRecords,
    /* The instance tier's own functions, exported for the same reason as the
       four above: under `require` a cross-file call is a GLOBAL lookup, so a
       collaborator that is not published reads as `undefined` and the guarded
       line that calls it never runs — a Node-driven guard then reports "no
       fault" for a defect that fires in production. */
    writeOverrideRecord: writeOverrideRecord,
    isInstanceKnob: isInstanceKnob,
    instanceOverridesFrom: instanceOverridesFrom,
    readInstanceOverrides: readInstanceOverrides,
    applyInstancePolicyPatch: applyInstancePolicyPatch,
    clearInstancePolicy: clearInstancePolicy,
    reflect_session: reflect_session,
    push_session: push_session,
    restore_session: restore_session,
    update_task: update_task,
    set_energy: set_energy,
    get_cockpit_state: get_cockpit_state,
    AssignmentRepository: AssignmentRepository,
    SessionRepository: SessionRepository,
    TaskRepository: TaskRepository,
    OverrideRepository: OverrideRepository,
    CourseRepository: CourseRepository,
    getCoursePolicyRecord: getCoursePolicyRecord,
    getAllCourseRhythms: getAllCourseRhythms,
    upsertCoursePolicyRecord: upsertCoursePolicyRecord,
    deleteCoursePolicyRecord: deleteCoursePolicyRecord,
    listAllCoursePolicies: listAllCoursePolicies,
    get_course_policy: get_course_policy,
    update_course_policy: update_course_policy,
    reset_course_policy: reset_course_policy,
    ContainerRepository: ContainerRepository,
    getContainerRecord: getContainerRecord,
    saveContainerRecord: saveContainerRecord,
    deleteContainerRecord: deleteContainerRecord,
    listAllContainers: listAllContainers,
    resolveEventContainerChain: resolveEventContainerChain,
    safeMatchEventToContainer: safeMatchEventToContainer,
    ensureCourseGroup: ensureCourseGroup,
    assignEventToContainer: assignEventToContainer,
    assign_event_to_container: assign_event_to_container,
    computeAndCacheCockpitState: computeAndCacheCockpitState,
    getCachedCockpitState: getCachedCockpitState,
    // ── The group writer's two answers, addressable by name ───────────────
    // `module6_triggers.js` guards its call with `typeof validateContainerRules
    // === 'function'`, which is TRUE in Apps Script (one global scope across all
    // files) and FALSE under `require` alone. Left out of this list, the
    // `save_container` handler silently takes its degraded path: it hands every
    // rule to `createContainerRecord`, which drops the ones no reader asks
    // about, and then reports those names as "still following the default" —
    // a rule refused by the engine, described to the user as a rule in force.
    // Measured with scratch/_probe_tier_save_reports.js, which is how it was
    // found. Same trap as the event-type names below it, same fix.
    validateContainerRules: validateContainerRules,
    _containerUnchangedWhy: _containerUnchangedWhy,
    /* The two actions in module6_triggers.js (`grant_override`,
       `anchor_handledning`) guard these and fall back to `false`, so
       without them in the map every suite reads a user-facing action as
       having FAILED -- "Override not eligible in Tier 2." for every
       input. Same class as `containerRuleRefusal` in rules.js. */
    grantAssignmentOverrideToken: grantAssignmentOverrideToken,
    anchorAssignmentToHandledning: anchorAssignmentToHandledning
  };
}
