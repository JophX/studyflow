/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   MIGRATIONS: the only way the store's layout changes.  (P2-5)

   The store consolidation (P2-4a..g: drop STUDY_BLOCK_MAP, fold ASSIGN: into TASK:, shard the UID map, one COURSE:
   record, ...) rewrites a student's live data. A mistake there is not a wrong schedule, it is lost work. So a layout
   change is a registered migration, and migrations run only through runMigrations, which is:

     explicit      nothing runs on page load; SCHEMA_VERSION records what has been applied
     dry-run       the default; the report lists every key each migration would set or remove
     backed up     a real run needs `backupDigest`: the digest export_backup returned for EXACTLY the current store.
                   That is proof the caller holds a backup of this state. A stale export (the store changed since) or
                   none is refused. The backup lives with the caller (the app downloads it); no new storage or scope.
     atomic        every pending migration and the version stamp commit in ONE Tx (entity_registry.js); a failure
                   rolls back; a plan that throws aborts the run before anything is written
     self-checking if integrityScan has more error findings afterwards, the run reverts to the pre-migration image

   A migration is { version, id, describe, plan(all) -> { sets:{key:value}, removes:[key], notes:[text] } }. plan is
   PURE over a copy of the store (`all`) and must be idempotent. Plans run in version order, each over the result of
   the previous one, so a later migration sees an earlier one's output. Prefix _mg (test_declaration_scope is
   name-based). Pinned by scratch/overhaul/probe_p2_migrate.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var SCHEMA_VERSION_KEY = 'SCHEMA_VERSION';
var MIGRATIONS = [];
var _MG_EXCLUDED_FROM_DIGEST = /^(?:CACHE:|SCRIPT_SECRET$|ADMIN_KEY$|TRIGGER_)/;

function registerMigration(m) {
  if (!m || typeof m.version !== 'number' || typeof m.plan !== 'function' || !m.id) throw new Error('registerMigration: version, id and plan are required');
  if (MIGRATIONS.some(function (x) { return x.version === m.version; })) throw new Error('registerMigration: version ' + m.version + ' is taken');
  MIGRATIONS.push(m);
  MIGRATIONS.sort(function (a, b) { return a.version - b.version; });
}

/**
 * A digest of the user's data (every key except derived caches, secrets and trigger metadata). export_backup returns
 * it; run_migrations compares it, so "you have a backup of exactly this" is checkable. FNV-1a over sorted keys.
 */
function storeDigest(all) {
  all = all || PropertiesService.getScriptProperties().getProperties();
  var keys = Object.keys(all).filter(function (k) { return !_MG_EXCLUDED_FROM_DIGEST.test(k); }).sort();
  var h1 = 0x811c9dc5, h2 = 0x01000193 ^ keys.length;
  var feed = function (s) {
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + 131 * (i & 7)), 0x5bd1e995) >>> 0;
    }
  };
  keys.forEach(function (k) { feed(k); feed('\u0000'); feed(String(all[k])); feed('\u0001'); });
  return h1.toString(16) + h2.toString(16) + keys.length.toString(16);
}

function _mgCurrentVersion(all) {
  var v = parseInt(all[SCHEMA_VERSION_KEY], 10);
  return isFinite(v) && v > 0 ? v : 0;
}

/** { current, target, pending:[{version,id,describe}] }. A pure read. */
function migrationStatus() {
  var all = PropertiesService.getScriptProperties().getProperties();
  var current = _mgCurrentVersion(all);
  var pending = MIGRATIONS.filter(function (m) { return m.version > current; })
    .map(function (m) { return { version: m.version, id: m.id, describe: m.describe || '' }; });
  return { current: current, target: MIGRATIONS.length ? MIGRATIONS[MIGRATIONS.length - 1].version : current, pending: pending };
}

/* Plan every pending migration in sequence over an in-memory copy. Throws if a plan throws. */
function _mgPlan(all) {
  var sim = Object.assign({}, all);
  var current = _mgCurrentVersion(all);
  var report = [];
  var net = { sets: {}, removes: {} };
  MIGRATIONS.forEach(function (m) {
    if (m.version <= current) return;
    var p = m.plan(Object.assign({}, sim)) || {};
    var sets = p.sets || {}, removes = p.removes || [];
    var preview = {};
    Object.keys(sets).forEach(function (k) { sim[k] = String(sets[k]); net.sets[k] = String(sets[k]); delete net.removes[k]; preview[k] = String(sets[k]); });
    removes.forEach(function (k) { delete sim[k]; delete net.sets[k]; net.removes[k] = true; });
    report.push({ version: m.version, id: m.id, describe: m.describe || '', sets: Object.keys(sets), removes: removes.slice(), notes: (p.notes || []).slice(), preview: preview });
    current = m.version;
  });
  return { report: report, net: net, version: current };
}

function _mgErrorCount(scan) {
  return (scan.findings || []).filter(function (f) { return f.severity === 'error'; }).length;
}

/**
 * Apply the pending migrations. A DRY RUN unless opts.dryRun === false; a real run requires opts.backupDigest to equal
 * storeDigest() of the current store.
 * @param {{dryRun?:boolean, backupDigest?:string}} [opts]
 */
function runMigrations(opts) {
  opts = opts || {};
  var dryRun = opts.dryRun !== false && opts.dryRun !== 'false';
  var all = PropertiesService.getScriptProperties().getProperties();
  var planned;
  try { planned = _mgPlan(all); }
  catch (e) { return { status: 'error', dryRun: dryRun, message: 'A migration plan failed, so nothing was applied: ' + (e && e.message || e) }; }
  if (dryRun) {
    return { status: 'success', dryRun: true, from: _mgCurrentVersion(all), to: planned.version, report: planned.report };
  }
  if (!planned.report.length) {
    return { status: 'success', dryRun: false, from: _mgCurrentVersion(all), to: planned.version, report: [], message: 'Nothing to migrate.' };
  }
  if (!opts.backupDigest) {
    return { status: 'error', dryRun: false, message: 'A backup is required first: call export_backup, keep the file, and pass its digest as backupDigest.' };
  }

  return withLock(30000, function () {
    var before = PropertiesService.getScriptProperties().getProperties();
    if (storeDigest(before) !== String(opts.backupDigest)) {
      return { status: 'error', dryRun: false, message: 'The store changed since that backup was exported, so it would not restore this state. Export a fresh backup and try again.' };
    }
    var fresh;
    try { fresh = _mgPlan(before); }
    catch (e) { return { status: 'error', dryRun: false, message: 'A migration plan failed, so nothing was applied: ' + (e && e.message || e) }; }
    var scanBefore = integrityScan();

    var tx = Tx.begin();
    Object.keys(fresh.net.sets).forEach(function (k) { tx.set(k, fresh.net.sets[k]); });
    Object.keys(fresh.net.removes).forEach(function (k) { tx.remove(k); });
    tx.set(SCHEMA_VERSION_KEY, String(fresh.version));
    var committed = tx.commit({ maxBytes: ENTITY_VALUE_HARD_BYTES });
    if (!committed.ok) {
      return { status: 'error', dryRun: false, message: 'The migration could not be written and was rolled back: ' + committed.error, rolledBack: committed.rolledBack };
    }

    var scanAfter = integrityScan();
    if (_mgErrorCount(scanAfter) > _mgErrorCount(scanBefore)) {
      var revert = Tx.begin();
      var now = PropertiesService.getScriptProperties().getProperties();
      Object.keys(now).forEach(function (k) { if (!(k in before)) revert.remove(k); });
      Object.keys(before).forEach(function (k) { if (now[k] !== before[k]) revert.set(k, before[k]); });
      var reverted = revert.commit({ maxBytes: ENTITY_VALUE_HARD_BYTES });
      return { status: reverted.ok ? 'reverted' : 'error', dryRun: false, report: fresh.report,
        message: 'The migrated store failed the integrity check (' + JSON.stringify(scanAfter.counts) + '), so it was '
          + (reverted.ok ? 'reverted to its state before the run.' : 'NOT fully reverted: restore the backup.') };
    }
    return { status: 'success', dryRun: false, from: _mgCurrentVersion(before), to: fresh.version, report: fresh.report };
  }, function () {
    return { status: 'busy', busy: true, dryRun: false, message: 'Another operation is running, so nothing was migrated. Try again in a minute.' };
  });
}

/* ── MIGRATION 1 (P2-4a): retire STUDY_BLOCK_MAP ────────────────────────────────────────────────────────────────────
   Each row becomes (or marks) its SESS: record with satellite:true, which is what the generator's view now selects.
   A row whose shard is gone is folded in as a new session record and added to the session index. A record filed under
   the lecture TITLE (what older builds wrote) is re-filed under its course (the uid namespace: PREREAD:DD1310:uid),
   so a course teardown can find it. Then the map is removed. Handles the SIM twin the same way. Idempotent. */
registerMigration({
  version: 1,
  id: 'p2_4a_retire_study_block_map',
  describe: 'Fold STUDY_BLOCK_MAP into the session records (satellite:true) and remove it.',
  plan: function (all) {
    var sets = {}, removes = [], notes = [];
    var known = (typeof _erKnownCourseNames === 'function') ? _erKnownCourseNames(all) : { general: true };
    [['STUDY_BLOCK_MAP', 'SESS:', 'SESSION_MAP'], ['STUDY_BLOCK_MAP_SIM', 'SESS_SIM:', 'SESSION_MAP_SIM']].forEach(function (v) {
      var mapKey = v[0], prefix = v[1], indexKey = v[2];
      if (!(mapKey in all)) return;
      var map = {};
      try { map = JSON.parse(all[mapKey] || '{}') || {}; } catch (e) { notes.push(mapKey + ' was not valid JSON; removed without folding'); }
      var index = null;
      try { index = JSON.parse(all[indexKey] || 'null'); } catch (e) { index = null; }
      var keys = (index && index.__sharded__ === true && Array.isArray(index.keys)) ? index.keys.slice() : [];
      var folded = 0, marked = 0, refiled = 0;
      Object.keys(map).forEach(function (k) {
        var rec = null;
        if ((prefix + k) in all) {
          try { rec = JSON.parse(all[prefix + k]); } catch (e) { rec = null; }
          if (rec) marked++;
        }
        if (!rec) { rec = Object.assign({}, map[k] || {}); folded++; }
        rec.satellite = true;
        var ns = String(k).split(':')[1] || '';
        if (rec.course && !known[String(rec.course).trim().toLowerCase()] && ns && known[ns.toLowerCase()]) { rec.course = ns; refiled++; }
        sets[prefix + k] = JSON.stringify(rec);
        if (keys.indexOf(k) === -1) keys.push(k);
      });
      if (Object.keys(map).length) {
        sets[indexKey] = JSON.stringify({ __sharded__: true, keys: keys, count: keys.length, updatedAt: new Date().toISOString() });
      }
      removes.push(mapKey);
      notes.push(mapKey + ': ' + marked + ' record(s) marked, ' + folded + ' folded in from the map alone, ' + refiled + ' re-filed from a lecture title to its course');
    });
    return { sets: sets, removes: removes, notes: notes };
  }
});

/* ── MIGRATION 2 (P2-4b): fold the legacy ASSIGN: store into TASK: ─────────────────────────────────────────────────
   For each ASSIGN:<id>: if TASK:<id> exists, the completion and hours the old actions wrote ONLY to the mirror (F-23)
   are carried over (completed if EITHER says so; the estimate from whichever record was updated last; drift counters
   take the larger), and the tracker-only fields become the task's `assign` facet. If there is no task, one is created
   from the legacy record and indexed (it was already visible through getTaskRecord's fallback), and the migration notes
   list it so a dry run shows the user exactly which. Then the ASSIGN: keys and ASSIGN_INDEX go. SIM twin too. */
registerMigration({
  version: 2,
  id: 'p2_4b_fold_assign_into_task',
  describe: 'Fold the legacy ASSIGN: mirror into the task records (the assignment facet) and remove it.',
  plan: function (all) {
    var sets = {}, removes = [], notes = [];
    var SHARED = { title: 1, course: 1, kind: 1, dueAtMs: 1, estHours: 1, totalHours: 1, dueAt: 1, completed: 1, completedAt: 1,
      completedChunks: 1, consecutiveStuck: 1, driftTier: 1, driftLocked: 1, source: 1, id: 1, eventId: 1, createdAt: 1, updatedAt: 1 };
    [['ASSIGN:', 'ASSIGN_INDEX', 'TASK:', 'TASK_INDEX'], ['ASSIGN_SIM:', 'ASSIGN_INDEX_SIM', 'TASK_SIM:', 'TASK_INDEX_SIM']].forEach(function (v) {
      var ap = v[0], aIdx = v[1], tp = v[2], tIdx = v[3];
      var keys = Object.keys(all).filter(function (k) { return k.indexOf(ap) === 0; });
      if (!keys.length && !(aIdx in all)) return;
      var taskIndex = [];
      try { taskIndex = JSON.parse(all[tIdx] || '[]') || []; } catch (e) { taskIndex = []; }
      var merged = 0, created = [], dropped = [], indexChanged = false;
      /* A record that cannot become or join a task is still removed, so it must be NAMED, with its raw content, or it
         is silent data loss (F-61: production's report removed 4 records and accounted for 3). Up to 300 characters
         of the raw value, so the note alone is enough to recover it by hand. */
      var dropRaw = function (id, why) {
        var raw = String(all[ap + id] == null ? '' : all[ap + id]);
        dropped.push(id + ' (' + why + ': ' + (raw.length > 300 ? raw.slice(0, 300) + '...' : raw) + ')');
      };
      keys.forEach(function (k) {
        var id = k.substring(ap.length);
        var legacy = null;
        try { legacy = JSON.parse(all[k]); } catch (e) { legacy = null; }
        removes.push(k);
        if (!legacy || typeof legacy !== 'object') { dropRaw(id, 'not valid JSON'); return; }
        var facet = {};
        Object.keys(legacy).forEach(function (f) { if (!SHARED[f]) facet[f] = legacy[f]; });
        var task = null;
        try { task = all[tp + id] ? JSON.parse(all[tp + id]) : null; } catch (e) { task = null; }
        if (task) {
          var legacyNewer = legacy.updatedAt && task.updatedAt && new Date(legacy.updatedAt) > new Date(task.updatedAt);
          var legacyHours = legacy.estHours || legacy.totalHours;
          if (legacyNewer && legacyHours > 0) task.estHours = legacyHours;
          if (legacy.completed && !task.completed) { task.completed = true; task.completedAt = legacy.completedAt || task.completedAt || null; }
          ['consecutiveStuck', 'driftTier'].forEach(function (f) { task[f] = Math.max(task[f] || 0, legacy[f] || 0); });
          if (legacy.driftLocked) task.driftLocked = true;
          task.assign = Object.assign({}, task.assign || {}, facet);
          sets[tp + id] = JSON.stringify(task);
          merged++;
        } else if (legacy.title) {
          var fresh = {
            id: id, title: legacy.title, course: legacy.course || 'General',
            kind: (legacy.kind === 'exam' || /exam/i.test(legacy.title || '')) ? 'exam' : 'assignment',
            dueAtMs: legacy.dueAtMs || (legacy.dueAt ? new Date(legacy.dueAt).getTime() : Date.now() + 7 * 86400000),
            estHours: legacy.estHours || legacy.totalHours || 4.0, completedChunks: legacy.completedChunks || 0,
            completed: !!legacy.completed, completedAt: legacy.completedAt || null, source: legacy.source || 'legacy_assign',
            consecutiveStuck: legacy.consecutiveStuck || 0, driftTier: legacy.driftTier || 0, driftLocked: !!legacy.driftLocked,
            createdAt: legacy.createdAt, assign: facet
          };
          var rec = (typeof createTaskRecord === 'function') ? createTaskRecord(fresh) : fresh;
          sets[tp + id] = JSON.stringify(rec);
          if (taskIndex.indexOf(id) === -1) { taskIndex.push(id); indexChanged = true; }
          created.push(id + ' "' + legacy.title + '"' + (legacy.completed ? ' (completed)' : ''));
        } else {
          // no task to join and no title to create one under: not guessed into a task, reported
          dropRaw(id, 'no title and no task to merge into');
        }
      });
      if (aIdx in all) removes.push(aIdx);
      if (indexChanged) sets[tIdx] = JSON.stringify(taskIndex);
      notes.push(ap + ' ' + keys.length + ' legacy record(s): ' + merged + ' merged into their task, ' + created.length
        + ' became tasks' + (created.length ? ' (' + created.join(', ') + ')' : '')
        + (dropped.length ? '; ' + dropped.length + ' dropped, recoverable from this note or the backup: ' + dropped.join('; ') : ''));
    });
    return { sets: sets, removes: removes, notes: notes };
  }
});

/* ── MIGRATION 3 (P2-4c): shard the TimeEdit UID map ─────────────────────────────────────────────────────────────────
   The single TIMEEDIT_UID_MAP property (about 139 bytes per lecture, 9 KB limit) is rewritten as UIDMAP:<TAG>:<n>
   shards, every entry kept, and removed. Readers already see both forms, so this only moves bytes. SIM twin too. */
registerMigration({
  version: 3,
  id: 'p2_4c_shard_uid_map',
  describe: 'Split the TimeEdit UID map into per-course shards under the 9 KB property limit.',
  plan: function (all) {
    var sets = {}, removes = [], notes = [];
    [false, true].forEach(function (sim) {
      var k = _uidKeys(sim);
      if (!(k.legacy in all)) return;
      /* An UNREADABLE blob is kept, not removed, and named (F-61): reading it as empty and deleting it would report
         "0 entries" for a map that was lost, and the report could not tell that apart from a genuinely empty one. */
      var legacyParsed;
      try { legacyParsed = JSON.parse(all[k.legacy] || '{}'); } catch (eLeg) { legacyParsed = undefined; }
      if (!legacyParsed || typeof legacyParsed !== 'object' || Array.isArray(legacyParsed)) {
        notes.push(k.legacy + ': NOT valid JSON, so it was KEPT for recovery (' + String(all[k.legacy]).length
          + ' characters); nothing was moved. The health scan reports it as a retired store.');
        return;
      }
      var entries = _uidMapWithLegacy(all, sim);
      var tags = {};
      Object.keys(entries).forEach(function (ek) { tags[_uidTagOf(ek)] = true; });
      var plan = _uidPlanWrite(all, entries, Object.keys(tags), Object.keys(entries), sim);
      Object.keys(plan.sets).forEach(function (sk) { sets[sk] = plan.sets[sk]; });
      plan.removes.forEach(function (rk) { if (removes.indexOf(rk) === -1) removes.push(rk); });
      if (removes.indexOf(k.legacy) === -1 && !(k.legacy in plan.sets)) removes.push(k.legacy);
      notes.push(k.legacy + ': ' + Object.keys(entries).length + ' entr(ies) for ' + Object.keys(tags).length + ' course(s) moved into '
        + Object.keys(plan.sets).filter(function (sk) { return sk.indexOf(k.prefix) === 0; }).length + ' shard(s)');
    });
    return { sets: sets, removes: removes, notes: notes };
  }
});

/* ── MIGRATION 4 (P2-4e): retire the id-list arrays ─────────────────────────────────────────────────────────────────
   TASK_INDEX, OVERRIDE_INDEX, COURSE_INDEX and CONTAINER_INDEX (and their SIM twins) are deleted: the lists are now read
   from the records' key prefixes. Nothing else changes, but two things become visible and the notes name them so a dry
   run shows the user: a record the old array had LOST (it was invisible and now appears), and an id the array listed
   with no record behind it (it was a ghost and simply goes). */
registerMigration({
  version: 4,
  id: 'p2_4e_retire_index_arrays',
  describe: 'Delete the per-family id arrays; lists are read from the records themselves.',
  plan: function (all) {
    var removes = [], notes = [];
    [['TASK_INDEX', 'TASK:'], ['OVERRIDE_INDEX', 'OVERRIDE:'], ['COURSE_INDEX', 'COURSE:'], ['CONTAINER_INDEX', 'CONTAINER:'],
     ['TASK_INDEX_SIM', 'TASK_SIM:'], ['OVERRIDE_INDEX_SIM', 'OVERRIDE_SIM:'], ['COURSE_INDEX_SIM', 'COURSE_SIM:'], ['CONTAINER_INDEX_SIM', 'CONTAINER_SIM:']
    ].forEach(function (v) {
      var idxKey = v[0], prefix = v[1];
      if (!(idxKey in all)) return;
      var listed = [];
      try { listed = JSON.parse(all[idxKey] || '[]') || []; } catch (e) { listed = []; }
      var records = Object.keys(all).filter(function (k) { return k.indexOf(prefix) === 0; }).map(function (k) { return k.substring(prefix.length); });
      var nowVisible = records.filter(function (id) { return listed.indexOf(id) === -1; });
      var ghosts = listed.filter(function (id) { return !((prefix + id) in all); });
      removes.push(idxKey);
      notes.push(idxKey + ': removed' + (nowVisible.length ? '; now visible (the array had lost them): ' + nowVisible.join(', ') : '')
        + (ghosts.length ? '; ghost ids dropped: ' + ghosts.join(', ') : ''));
    });
    return { sets: {}, removes: removes, notes: notes };
  }
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { registerMigration: registerMigration, storeDigest: storeDigest, migrationStatus: migrationStatus, runMigrations: runMigrations, MIGRATIONS: MIGRATIONS };
}
