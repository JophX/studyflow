/**
 * module5a_reflections.gs — Post-Block Reflection, Flow State & Session History
 */


/**
 * module5_triage.gs — Triage, Post-Block Reflections, and Schedule Debt Engine
 * Hardened with Single-Banner Ingestion, 48h Lookback, Ghost Pruning, and Pacing.
 */
// _extractUserZoneText(description) — centralized in rules.gs

function _extractStuckDuration(userZone, defaultMin) {
  if (!userZone) return defaultMin;

  var minMatch = userZone.match(/#stuck[^\n#]*#(\d+(?:\.\d+)?)m\b/i);
  if (minMatch) return Math.round(parseFloat(minMatch[1]));

  var hourMatch = userZone.match(/#stuck[^\n#]*#(\d+(?:\.\d+)?)h\b/i);
  if (hourMatch) return Math.round(parseFloat(hourMatch[1]) * 60);

  var generalMin = userZone.match(/#(\d+(?:\.\d+)?)m\b/i);
  if (generalMin) return Math.round(parseFloat(generalMin[1]));

  var generalHour = userZone.match(/#(\d+(?:\.\d+)?)h\b/i);
  if (generalHour) return Math.round(parseFloat(generalHour[1]) * 60);

  return defaultMin;
}


/**
 * Prunes ghost catch-up records from SESSION_MAP if their event was deleted on Google Calendar.
 */

function pruneGhostCatchupRecords() {
  var sessionMap = getSessionMap();
  var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var pruned = 0;
  var changed = false;

  for (var k in sessionMap) {
    if (sessionMap[k].sessionType === "debt_catchup") {
      var s = sessionMap[k];
      var evId = s.eventId;
      var isLive = false;

      try {
        var pStart = new Date(s.plannedStart);
        var pEnd = new Date(s.plannedEnd);
        // Query the calendar index directly (never returns deleted events)
        var matching = calendar.getEvents(new Date(pStart.getTime() - 60000), new Date(pEnd.getTime() + 60000)).filter(function(e) {
          return e.getId() === evId;
        });
        if (matching.length > 0) {
          isLive = true;
        }
      } catch(e) {
        isLive = false;
      }

      if (!isLive) {
        Logger.log("[DEBUG-CATCHUP] Pruned ghost catch-up record: " + k);
        delete sessionMap[k];
        pruned++;
        changed = true;
      }
    }
  }
  if (changed) saveSessionMap(sessionMap);
  return pruned;
}

/**
 * Auto-prunes resolved/neutral sessions older than retentionDays (default 7)
 * and stuck debt records older than 14 days to keep SESSION_MAP far below the 9 KB limit.
 */
function pruneOldSessionHistory(retentionDays) {
  retentionDays = (typeof retentionDays === 'number' && !isNaN(retentionDays)) ? retentionDays : 7;
  var sessionMap = getSessionMap();
  var now = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now() : new Date();
  var cutoffMs = now.getTime() - retentionDays * 24 * 3600000;
  var stuckCutoffMs = now.getTime() - 14 * 24 * 3600000;
  var pruned = 0;
  var changed = false;

  for (var k in sessionMap) {
    if (k === "MANUAL_DEBT_RECORD") continue;
    var b = sessionMap[k];
    if (!b || typeof b !== 'object') continue;
    /* Owed time is not history: a debt record goes when it is repaid or dismissed, not after 14 days (it used to, as
       a 'stuck' record, so a skipped lecture's catch-up would quietly vanish). */
    if (b.sessionType === 'manual_debt' || /^(?:LECTURE_DEBT|REVIEW_DEBT):/.test(k)) continue;
    var endMs = (typeof b.endMs === 'number' && b.endMs > 0)
      ? b.endMs
      : (b.plannedEnd ? new Date(b.plannedEnd).getTime() : 0);
    if (!endMs && typeof b.startMs === 'number' && b.startMs > 0) {
      endMs = b.startMs + (b.durationMinutes || 40) * 60000;
    }
    if (!endMs && b.createdAt) {
      endMs = new Date(b.createdAt).getTime();
    }
    if (!endMs && k.indexOf("DEBT_") === 0) {
      var debtParts = k.split("_");
      if (debtParts[1]) endMs = parseInt(debtParts[1], 10) || 0;
    }
    /* A BLOCK THE PLANNER DELETED IS HISTORY FROM ITS DELETION (Q85, 2026-10-06, production at 86%: 182 records of blocks
       a replan removed, 65 KB, most planned for days ahead, so their END never fell behind the cutoff and they stayed).
       The planner reads nothing from them (no tombstone: that is user_deleted and vacated, untouched here). */
    if (b.status === 'engine_deleted' && typeof b.deletedAt === 'number' && b.deletedAt > 0) endMs = Math.min(endMs || b.deletedAt, b.deletedAt);
    if (endMs > 0 && endMs < cutoffMs && b.reflection !== 'stuck') {
      delete sessionMap[k];
      pruned++;
      changed = true;
    } else if (endMs > 0 && endMs < stuckCutoffMs && b.reflection === 'stuck') {
      delete sessionMap[k];
      pruned++;
      changed = true;
    }
  }
  if (changed) saveSessionMap(sessionMap);
  return pruned;
}

/* ── THE STORE CAN NOT FILL UP AGAIN (2026-09-28: "exceeded property quota, we need a permanent fix") ────────────
   Script Properties holds at most 500 KB in all (9 KB a value). What grows with use is the per-block session records
   (one per planned block, ~600 bytes) and the passport history (a before-image per change). Both have a retention
   rule; the guard makes sure the rule has run whenever the store is getting full, instead of only on the morning run
   (which never reached the records the old index had lost). Cheap when there is room: one sum over the read the run
   already holds. Called at the start of every writing planner run (runNewSchedulingEngine) and by the morning run.
     above 70%: sessions ended more than 7 days ago go, and each course keeps its 12 newest history entries;
     above 85%: sessions ended more than 2 days ago go, and each course keeps its 4 newest history entries.
   Owed time, tasks, passports and lectures are never touched. Returns what it measured and did. */
var PROPERTY_STORE_LIMIT_BYTES = 512000;

function propertyStoreBytes(all) {
  var n = 0;
  for (var k in all) {
    n += (typeof _erUtf8Len === 'function') ? _erUtf8Len(k) + _erUtf8Len(String(all[k])) : (k.length + String(all[k]).length);
  }
  return n;
}

/* THE GUARD RUNS FIRST, AT EVERY DOOR (2026-09-28: "memory still problem"). It ran only inside the planner, after
   other writes: at 95% every action's first write (a tick, a focus log, the replan's satellite pass) hit the quota
   and failed, so no run ever reached it and the store never shrank. It now runs at the start of every writing
   apiCall and every trigger. It only DELETES (Google allows a delete on a full store). A measurement under the
   first threshold is remembered for ten minutes (CacheService), so an ordinary action pays nothing. */
/* COMPACT WHAT IS ONLY HISTORY (2026-10-01, production at 97%: the guard above deletes sessions older than 2 days, and
   155 KB of session records were newer than that: 204 records of blocks the planner removed or the student deleted,
   each ~750 bytes, 30 KB of it the placement explanation). A removed or deleted block keeps what any reader uses (its
   status, times, work, title, why it went: a future deletion still keeps its slot empty) and loses the rest; a block
   whose time has passed loses its explanation (the "Why here?" panel is for blocks ahead). Nothing is deleted.
   @return the number of records made smaller */
var _SESS_KEEP_WHEN_GONE = { status: 1, startMs: 1, endMs: 1, taskId: 1, title: 1, course: 1, kind: 1, sessionType: 1, deleteReason: 1,
  deletedAt: 1, releasedAt: 1, locked: 1, userChosen: 1, satellite: 1, anchorUid: 1, lectureUid: 1, uid: 1, creditedMin: 1, creditDayMs: 1, creditCourse: 1 };
var _SESS_HEAVY = ['scoreComponents', 'decisions', 'placementScore', 'whyThisBlockExists', 'suggestedGroups'];
function compactSessionRecords() {
  var map = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  var nowMs = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
  var n = 0;
  Object.keys(map).forEach(function (k) {
    var r = map[k];
    if (!r || typeof r !== 'object' || /^(?:LECTURE_DEBT|REVIEW_DEBT|DEBT_)/.test(k) || r.sessionType === 'manual_debt' || r.sessionType === 'debt_catchup') return;
    var gone = r.status === 'engine_deleted' || r.status === 'user_deleted';
    var past = typeof r.endMs === 'number' && r.endMs < nowMs;
    if (!gone && !past) return;
    var out = {}, changed = false;
    Object.keys(r).forEach(function (f) {
      var keep = gone ? !!_SESS_KEEP_WHEN_GONE[f] : _SESS_HEAVY.indexOf(f) < 0;
      if (keep) out[f] = (f === 'title' && typeof r[f] === 'string' && r[f].length > 80) ? r[f].slice(0, 80) : r[f];
      if (!keep || out[f] !== r[f]) changed = true;
    });
    if (!changed) return;
    try {
      var props = (typeof _props === 'function') ? _props() : PropertiesService.getScriptProperties();
      props.setProperty(_getSessionPrefix() + k, JSON.stringify(out));
      n++;
    } catch (e) { /* the next guard tries again */ }
  });
  return n;
}

/* RETIRED STORES WRITTEN AGAIN BY OLD CODE (2026-10-01: the time triggers ran version 253 for a week and wrote the
   layouts migrations 1-4 had retired: ASSIGN:*, STUDY_BLOCK_MAP, TIMEEDIT_UID_MAP, the old indexes; 31 KB of a nearly full
   store, and an ASSIGN: copy is what getTaskRecord falls back to when a task's record is gone, so a deleted task could
   answer again). Once a store's migration has been applied (SCHEMA_VERSION), a copy of the retired layout is a stale
   write, not data to fold in: it goes. Before that (an old backup restored with its old version) nothing is touched and
   run_migrations folds it in as designed. @return the number of keys removed */
function dropStaleRetiredStores(all) {
  if (typeof RETIRED_STORES === 'undefined') return 0;
  var props = (typeof _props === 'function') ? _props() : PropertiesService.getScriptProperties();
  all = all || props.getProperties();
  var applied = parseInt(all.SCHEMA_VERSION, 10) || 0;
  var n = 0;
  Object.keys(all).forEach(function (k) {
    var r = RETIRED_STORES.filter(function (x) { return (x.key && k === x.key) || (x.prefix && k.indexOf(x.prefix) === 0); })[0];
    if (!r || applied < r.migration) return;
    try { props.deleteProperty(k); n++; } catch (e) { /* the next guard tries again */ }
  });
  return n;
}

function storageGuardFirst() {
  var cache = null;
  try { cache = (typeof CacheService !== 'undefined' && CacheService.getScriptCache) ? CacheService.getScriptCache() : null; } catch (e) { cache = null; }
  try { if (cache && cache.get('SF_STORAGE_OK') === '1') return { skipped: true }; } catch (e2) {}
  var r = null;
  try { r = storageGuard(); } catch (e3) { return { error: String(e3) }; }
  /* Remembered for ten minutes up to 90% (Q89, 2026-10-06): only under 70% was, so from 70% on EVERY write (each tick)
     read the whole store, pruned and compacted first: the student's ticks crawled at 86%. The guard has done its work
     for this stretch; ten minutes later it looks again. Above 90% it still runs at every door. */
  try { if (cache && r && typeof r.after === 'number' && r.after <= 0.90 * PROPERTY_STORE_LIMIT_BYTES) cache.put('SF_STORAGE_OK', '1', 600); } catch (e4) {}
  return r;
}

function storageGuard() {
  var props = (typeof _props === 'function') ? _props() : null;
  if (!props || !props.getProperties) return { ok: false };
  var retired = 0;
  try { retired = dropStaleRetiredStores(); } catch (eR) { retired = 0; }
  var before = propertyStoreBytes(props.getProperties());
  var out = { before: before, limit: PROPERTY_STORE_LIMIT_BYTES, pct: Math.round(before * 100 / PROPERTY_STORE_LIMIT_BYTES), pruned: 0, history: 0, retired: retired };
  if (before <= 0.70 * PROPERTY_STORE_LIMIT_BYTES) { out.after = before; return out; }
  var tight = before > 0.85 * PROPERTY_STORE_LIMIT_BYTES;
  try { out.pruned = pruneOldSessionHistory(tight ? 2 : 7); } catch (e) { out.pruneError = String(e); }
  try { out.compacted = compactSessionRecords(); } catch (eC) { out.compactError = String(eC); }
  try { if (typeof trimPassportHistory === 'function') out.history = trimPassportHistory(tight ? 4 : 12); } catch (e2) { out.historyError = String(e2); }
  out.after = propertyStoreBytes(props.getProperties());
  Logger.log('[STORAGE] ' + out.pct + '% used: ' + out.pruned + ' old sessions and ' + out.history + ' history entries removed; now ' + Math.round(out.after * 100 / PROPERTY_STORE_LIMIT_BYTES) + '%.');
  return out;
}


/**
 * Works off course debt with the minutes a catch-up block actually delivered.
 *
 * Declared at top level, which it was not. It used to sit inside
 * `processPostBlockReflections` — the function that owns the shard-loading
 * plumbing — because it needs a session map and that is where one was in hand.
 * Its only caller, though, is several hundred lines away in
 * `applyInstantReflection`, which holds its own map under a different name. A
 * nested declaration is not on the global object, so the call site's guard
 *
 *     if (isCatchUpBlock && typeof repayCourseDebt === "function") {
 *
 * was never true. Marking a catch-up block complete silently repaid nothing:
 * no error, no log, the debt simply stayed. The `typeof` guard is what made
 * this quiet — an unguarded call would have thrown and been noticed.
 *
 * `sessionMap` is a parameter rather than a closure now, which is the honest
 * signature anyway: this function's whole job is to mutate that map.
 *
 * @return {boolean} whether anything was repaid, so the caller can decide
 *                   whether the write is worth persisting.
 */
function repayCourseDebt(sessionMap, courseName, minutesToRepay) {
  if (!sessionMap) return false;
  var targetCourse = courseName || "General";
  Logger.log("[DEBUG-REFLECTIONS] 💰 Repaying debt for [" + targetCourse + "]: " + minutesToRepay + "m");
  var rem = minutesToRepay;
  var changed = false;

  // 1. Repay specific course stuck blocks first
  for (var k in sessionMap) {
    if (rem <= 0) break;
    var b = sessionMap[k];
    var bCourse = b.course || "General";
    var courseMatches = (targetCourse === "General") ? (bCourse === "General") : (bCourse === targetCourse);
    if (k !== "MANUAL_DEBT_RECORD" && b.sessionType !== "debt_catchup" && courseMatches && b.reflection === "stuck") {
      var currentDebt = (typeof b.debtMinutes === "number") ? b.debtMinutes : 50;
      if (currentDebt <= rem) {
        Logger.log("  -> Fully resolved stuck block " + k + " (" + currentDebt + "m debt cleared)");
        b.reflection = 'resolved';
        b.debtMinutes = 0;
        rem -= currentDebt;
        changed = true;
      } else {
        Logger.log("  -> Partially resolved stuck block " + k + " (Debt: " + currentDebt + "m -> " + (currentDebt - rem) + "m)");
        b.debtMinutes = currentDebt - rem;
        rem = 0;
        changed = true;
      }
    }
  }

  // 2. If remainder exists, deduct from manual debt
  if (rem > 0 && sessionMap["MANUAL_DEBT_RECORD"]) {
    var mRec = sessionMap["MANUAL_DEBT_RECORD"];
    var manualMins = mRec.debtMinutes || 0;
    if (manualMins <= rem) {
      Logger.log("  -> Fully cleared manual debt record (" + manualMins + "m cleared)");
      rem -= manualMins;
      delete sessionMap["MANUAL_DEBT_RECORD"];
    } else {
      Logger.log("  -> Partially reduced manual debt (" + manualMins + "m -> " + (manualMins - rem) + "m)");
      mRec.debtMinutes = manualMins - rem;
      rem = 0;
    }
    changed = true;
  }
  return changed;
}

function processPostBlockReflections() {
  Logger.log("--- [DEBUG-REFLECTIONS] Starting processPostBlockReflections ---");
  var sessionMap = getSessionMap();
  if (!sessionMap || Object.keys(sessionMap).length === 0) {
    Logger.log("[DEBUG-REFLECTIONS] SESSION_MAP is empty. Nothing to process.");
    return;
  }
  
  var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var changed = false;

  function _truncateEarlySession(ev, blk, k) {
    var nowMs = now.getTime();
    var sMs = new Date(blk.plannedStart).getTime();
    var eMs = new Date(blk.plannedEnd).getTime();

    // Case 1: Completed while in progress (start < now < end)
    if (nowMs >= sMs && nowMs < eMs) {
      var safeEndMs = Math.max(sMs + 15 * 60000, nowMs); // 15m visual minimum
      var safeEndDate = new Date(safeEndMs);
      ev.setTime(new Date(sMs), safeEndDate);
      if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(ev, sessionMap);
      blk.plannedEnd = safeEndDate.toISOString();
      Logger.log("  -> ⏱️ [TRUNCATE IN-PROGRESS] Snapped " + k + " end time from " + 
        Utilities.formatDate(new Date(eMs), Session.getScriptTimeZone(), "HH:mm") + " to " + 
        Utilities.formatDate(safeEndDate, Session.getScriptTimeZone(), "HH:mm"));
    } 
    // Case 2: Completed early before the scheduled start (now < start)
    else if (nowMs < sMs) {
      var earlyEndMs = nowMs + 15 * 60000;
      var earlyStartDate = new Date(nowMs);
      var earlyEndDate = new Date(earlyEndMs);
      ev.setTime(earlyStartDate, earlyEndDate);
      if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(ev, sessionMap);
      blk.plannedStart = earlyStartDate.toISOString();
      blk.plannedEnd = earlyEndDate.toISOString();
      Logger.log("  -> ⏱️ [TRUNCATE PRE-START] Completed ahead of schedule. Moved " + k + " to current time: " + 
        Utilities.formatDate(earlyStartDate, Session.getScriptTimeZone(), "HH:mm") + " - " + 
        Utilities.formatDate(earlyEndDate, Session.getScriptTimeZone(), "HH:mm") + " (Freed original upcoming slot)");
    } else {
      Logger.log("  -> ⏱️ [NO TRUNCATE] Session already ended at " + Utilities.formatDate(new Date(eMs), Session.getScriptTimeZone(), "HH:mm"));
    }
  }
  
  // Scan recent calendar study blocks in 48h lookback to ensure user reflections (e.g. #stuck #2h) are recognized
  var lookbackStart = new Date(now.getTime() - 48 * 3600000);
  var recentEvents = calendar.getEvents(lookbackStart, now);
  recentEvents.forEach(function(ev) {
    if (ev.isAllDayEvent()) return;
    var d = ev.getDescription() || "";
    var u = (typeof _extractUserZoneText === "function") ? _extractUserZoneText(d) : "";
    var evId = ev.getId();
    
    // Check if event already exists in sessionMap
    var existingKey = null;
    for (var sk in sessionMap) {
      if (sessionMap[sk] && (sessionMap[sk].eventId === evId || sessionMap[sk].calendarEventId === evId)) {
        existingKey = sk;
        break;
      }
    }

    if (/#stuck\b/i.test(u) && !/#resolved\b/i.test(u)) {
      if (!existingKey) {
        var title = ev.getTitle() || "";
        var course = "General";
        var cMatch = title.match(/(?:Pre-Read|Review|Deep Work|\[PRE-READ\]|\[REVIEW\]|\[DEEP WORK\])\s*[·:\s]*\[?([A-Za-z0-9]+)\]?/i);
        if (cMatch && cMatch[1]) course = cMatch[1];
        var dur = Math.round((ev.getEndTime().getTime() - ev.getStartTime().getTime()) / 60000);
        var sMins = _extractStuckDuration(u, dur);
        sessionMap["STUDY:" + evId] = {
          eventId: evId,
          calendarEventId: evId,
          title: title,
          course: course,
          plannedStart: ev.getStartTime().toISOString(),
          plannedEnd: ev.getEndTime().toISOString(),
          reflection: "stuck",
          reflectionProcessed: true,
          debtMinutes: sMins,
          sessionType: "study_block"
        };
        changed = true;
        Logger.log("[DEBUG-REFLECTIONS] Ingested stuck block from calendar: " + title + " (" + sMins + "m debt)");
      } else {
        if (sessionMap[existingKey].reflection !== "stuck") {
          var durE = Math.round((ev.getEndTime().getTime() - ev.getStartTime().getTime()) / 60000);
          sessionMap[existingKey].reflection = "stuck";
          sessionMap[existingKey].debtMinutes = _extractStuckDuration(u, durE);
          sessionMap[existingKey].reflectionProcessed = true;
          changed = true;
        }
      }
    }
  });

  for (var key in sessionMap) {
    if (key === "MANUAL_DEBT_RECORD") continue;
    var block = sessionMap[key];
    var blockEndMs = new Date(block.plannedEnd).getTime();
    var blockStartMs = new Date(block.plannedStart).getTime();
    var defaultDurationMin = Math.round((blockEndMs - blockStartMs) / 60000);

    // 1. Re-tagging check: Allow resolving a previously #stuck block
    if (block.reflection === 'stuck') {
      try {
        var existingEv = calendar.getEventById(block.eventId);
        if (existingEv) {
          var currentDesc = existingEv.getDescription() || "";
          var uZone = _extractUserZoneText(currentDesc);
          if (/#resolved\b|#caught-up\b|#fixed\b/i.test(uZone)) {
            Logger.log("[DEBUG-REFLECTIONS] 🔄 Block " + key + " was #stuck, now tagged #resolved by user.");
            block.reflection = 'resolved';
            block.resolvedAt = now.toISOString();
            block.debtMinutes = 0;
            existingEv.setColor(SYSTEM_COLORS.DEEP_WORK_FLOW);
            if (typeof updateAssignmentDriftState === 'function' && key.indexOf("DEEPWORK:") === 0) {
              updateAssignmentDriftState(key.replace("DEEPWORK:", ""), 'resolved');
            }
            changed = true;
          }
        }
      } catch(e) {}
      continue;
    }
    
    // Skip already-processed blocks
    if (block.reflectionProcessed) {
      continue;
    }
    
    try {
      var event = calendar.getEventById(block.eventId);
      if (!event) {
        Logger.log("[DEBUG-REFLECTIONS] 🗑️ Event missing on calendar for " + key + ". Marking deleted (0 debt).");
        block.reflection = 'deleted';
        block.debtMinutes = 0;
        block.reflectionProcessed = true;
        changed = true;
        continue;
      }
      
      var rawDesc = event.getDescription() || "";
      var userZone = _extractUserZoneText(rawDesc);
      var isCatchUpBlock = (block.sessionType === "debt_catchup");
      
      var hasResolvedTag = /#resolved\b|#caught-up\b/i.test(userZone);
      var hasStuckTag = /#stuck\b/i.test(userZone);
      var hasFlowTag = /#flow\b/i.test(userZone);
      var isPast = blockEndMs <= now.getTime();

      Logger.log("[DEBUG-REFLECTIONS] Inspecting " + key + " (" + (block.course || "General") + ") | Start: " + 
        Utilities.formatDate(new Date(blockStartMs), Session.getScriptTimeZone(), "HH:mm") + " End: " + 
        Utilities.formatDate(new Date(blockEndMs), Session.getScriptTimeZone(), "HH:mm") + 
        " | Tags: [Flow=" + hasFlowTag + ", Stuck=" + hasStuckTag + ", Resolved=" + hasResolvedTag + ", isPast=" + isPast + "]");

      if (hasResolvedTag) {
        Logger.log("  -> Processing #resolved for " + key);
        _truncateEarlySession(event, block, key);
        block.reflection = 'resolved';
        block.debtMinutes = 0;
        block.reflectionProcessed = true;
        event.setColor(SYSTEM_COLORS.DEEP_WORK_FLOW);
        if (isCatchUpBlock) repayCourseDebt(block.course, defaultDurationMin);
        changed = true;
      } else if (hasStuckTag) {
        var stuckMins = isCatchUpBlock ? 0 : _extractStuckDuration(userZone, defaultDurationMin);
        Logger.log("  -> Processing #stuck (" + stuckMins + "m debt) for " + key);
        block.reflection = 'stuck';
        block.debtMinutes = stuckMins;
        block.reflectionProcessed = true;
        event.setColor(SYSTEM_COLORS.DEEP_WORK_STUCK);
        if (typeof updateAssignmentDriftState === 'function' && key.indexOf("DEEPWORK:") === 0) {
          updateAssignmentDriftState(key.replace("DEEPWORK:", ""), 'stuck');
        }
        changed = true;
      } else if (hasFlowTag) {
        Logger.log("  -> Processing #flow for " + key);
        _truncateEarlySession(event, block, key);
        block.reflection = 'flow';
        block.debtMinutes = 0;
        block.reflectionProcessed = true;
        event.setColor(SYSTEM_COLORS.DEEP_WORK_FLOW);
        if (typeof updateAssignmentDriftState === 'function' && key.indexOf("DEEPWORK:") === 0) {
          updateAssignmentDriftState(key.replace("DEEPWORK:", ""), 'flow');
        }
        if (isCatchUpBlock) repayCourseDebt(block.course, defaultDurationMin);
        changed = true;
      } else if (isPast) {
        var hoursPassed = (now.getTime() - blockEndMs) / (1000 * 60 * 60);
        if (hoursPassed > 48) {
           Logger.log("  -> 48h passed without tags for " + key + ". Auto-marking neutral.");
           block.reflection = 'neutral';
           block.debtMinutes = 0;
           block.reflectionProcessed = true;
           if (isCatchUpBlock) repayCourseDebt(block.course, defaultDurationMin);
           changed = true;
        } else {
          Logger.log("  -> Past session awaiting reflection (within 48h window).");
        }
      } else {
        Logger.log("  -> Future session without explicit early completion tags. Waiting.");
      }
    } catch (e) {
      Logger.log("[DEBUG-REFLECTIONS] ❌ Error processing " + key + ": " + e);
    }
  }
  
  if (changed) {
    saveSessionMap(sessionMap);
  }
  Logger.log("--- [DEBUG-REFLECTIONS] Finished processPostBlockReflections ---");
}


function calculateFlowRatioByCourse() {
  var sessionMap = getSessionMap();
  var countsByCourse = {};

  for (var key in sessionMap) {
    if (key === "MANUAL_DEBT_RECORD") continue;
    var block = sessionMap[key];
    if (block.reflection !== 'flow' && block.reflection !== 'stuck' && block.reflection !== 'resolved') continue;

    var courseKey = block.course || 'General';
    if (!countsByCourse[courseKey]) {
      countsByCourse[courseKey] = { flow: 0, stuck: 0 };
    }
    
    if (block.reflection === 'flow') {
      countsByCourse[courseKey].flow++;
    } else {
      countsByCourse[courseKey].stuck++;
    }
  }

  var result = {};
  for (var course in countsByCourse) {
    var c = countsByCourse[course];
    var total = c.flow + c.stuck;
    result[course] = {
      flowCount: c.flow,
      stuckCount: c.stuck,
      flowRatio: total > 0 ? Math.round((c.flow / total) * 100) : null
    };
  }
  return result;
}


/**
 * Instant Reflection Engine (for Webhooks & Mobile 1-Tap Automation)
 * Allows reflecting directly via HTTP GET or BuzzKill/Tasker/HTTP Shortcuts.
 * 
 * @param {string} status - "flow", "stuck", or "resolved"
 * @param {string} [targetId] - optional calendarEventId or session key
 * @param {number} [customMinutes] - optional debt minutes if stuck
 * @return {Object} result summary with status, sessionKey, title, debtAdjusted
 */
function applyInstantReflection(status, targetId, customMinutes, opts) {
  opts = opts || {};
  var rawStatus = (status || "").toLowerCase().trim();
  var normalizedStatus = rawStatus;
  if (rawStatus === "done" || rawStatus === "complete") normalizedStatus = "flow";
  else if (rawStatus === "more" || rawStatus === "need_more") normalizedStatus = "stuck";
  else if (rawStatus === "later" || rawStatus === "defer") {
    if (typeof executeDeferCurrent === "function") {
      return executeDeferCurrent(opts);
    }
    normalizedStatus = "resolved";
  }

  if (normalizedStatus !== "flow" && normalizedStatus !== "stuck" && normalizedStatus !== "resolved") {
    throw new Error("Invalid reflection status: '" + status + "'. Expected 'done' ('flow'), 'more' ('stuck'), or 'later' ('resolved').");
  }

  var lock = null;
  if (!opts.skipLock && typeof LockService !== "undefined") {
    lock = LockService.getScriptLock();
    if (!(typeof _sfTryLockAsWriter === 'function' ? _sfTryLockAsWriter(lock, 20000) : lock.tryLock(10000))) {
      Logger.log("⚠️ [REFLECTIONS] Lock contention in applyInstantReflection.");
      return { status: "busy", message: "Another operation is currently modifying session state. Please retry." };
    }
  }

  try {
    var map = (typeof getSessionMap === "function") ? getSessionMap() : {};
  var keys = Object.keys(map);
  var targetKey = null;
  var block = null;

  if (targetId) {
    if (map[targetId]) {
      targetKey = targetId;
      block = map[targetId];
    } else {
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (map[k] && ((map[k].calendarEventId && map[k].calendarEventId === targetId) || (map[k].eventId && map[k].eventId === targetId) || map[k].title === targetId)) {
          targetKey = k;
          block = map[k];
          break;
        }
      }
    }
  }

  // If no targetId specified or matched, find the single target session using strict single-block rules
  if (!block) {
    var nowMs = ((typeof Clock !== "undefined") ? Clock.now() : new Date()).getTime();
    var activeCandidate = null;
    var finishedCandidates = [];

    // 1. Inspect SESSION_MAP
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      var b = map[key];
      if (!b || b.sessionType === "manual_debt") continue;
      var endMs = b.endMs || (b.plannedEnd ? new Date(b.plannedEnd).getTime() : 0);
      var startMs = b.startMs || (b.plannedStart ? new Date(b.plannedStart).getTime() : 0);
      if (!startMs || !endMs) continue;

      // In-progress session
      if (startMs <= nowMs && nowMs < endMs) {
        var halfwayMs = startMs + (endMs - startMs) / 2;
        var isHalfway = (nowMs >= halfwayMs);
        var elapsedMin = Math.round((nowMs - startMs) / 60000);
        var totalMin = Math.round((endMs - startMs) / 60000);
        var halfwayStr = Utilities.formatDate(new Date(halfwayMs), Session.getScriptTimeZone(), "HH:mm");
        activeCandidate = {
          key: key,
          block: b,
          startMs: startMs,
          endMs: endMs,
          isHalfway: isHalfway,
          elapsedMin: elapsedMin,
          totalMin: totalMin,
          halfwayStr: halfwayStr
        };
      }
      // Completed session within 48h lookback
      else if (endMs <= nowMs && endMs >= (nowMs - 48 * 60 * 60 * 1000)) {
        var isProcessed = !!b.reflectionProcessed || !!b.reflection;
        finishedCandidates.push({
          key: key,
          block: b,
          endMs: endMs,
          startMs: startMs,
          isProcessed: isProcessed
        });
      }
    }

    // 2. Direct Calendar Fallback if SESSION_MAP had no eligible active or finished block
    var activeCalCandidate = null;
    var finishedCalCandidates = [];

    if (!activeCandidate && finishedCandidates.length === 0 && typeof CalendarApp !== "undefined") {
      var calFallback = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var calStart = new Date(nowMs - 48 * 3600000);
      var calEvs = calFallback.getEvents(calStart, new Date(nowMs + 15 * 60000)).filter(function(e) {
        if (e.isAllDayEvent()) return false;
        var t = e.getTitle() || "";
        /* the app's own block forms (rules.js), not the bare words: "Paper Review" is the user's (P3-2b) */
        return isStudyBlockTitle(t);
      });

      for (var ci = 0; ci < calEvs.length; ci++) {
        var cEv = calEvs[ci];
        var cStartMs = cEv.getStartTime().getTime();
        var cEndMs = cEv.getEndTime().getTime();
        var cDesc = cEv.getDescription() || "";
        var cHasTag = /#(?:flow|stuck|resolved)\b/i.test(cDesc);

        if (cStartMs <= nowMs && nowMs < cEndMs) {
          var cHwMs = cStartMs + (cEndMs - cStartMs) / 2;
          activeCalCandidate = {
            ev: cEv,
            startMs: cStartMs,
            endMs: cEndMs,
            isHalfway: (nowMs >= cHwMs),
            elapsedMin: Math.round((nowMs - cStartMs) / 60000),
            totalMin: Math.round((cEndMs - cStartMs) / 60000),
            halfwayStr: Utilities.formatDate(new Date(cHwMs), Session.getScriptTimeZone(), "HH:mm")
          };
        } else if (cEndMs <= nowMs && cEndMs >= (nowMs - 48 * 3600000)) {
          finishedCalCandidates.push({
            ev: cEv,
            startMs: cStartMs,
            endMs: cEndMs,
            isProcessed: cHasTag
          });
        }
      }
    }

    // 3. Selection Evaluation:
    // Rule A: If in-progress session exists AND user is at least halfway through -> Target active session!
    var allowActive = activeCandidate && activeCandidate.isHalfway;
    var allowCalActive = !activeCandidate && activeCalCandidate && activeCalCandidate.isHalfway;
    var unreflectedFinished = finishedCandidates.filter(function(f) { return !f.isProcessed; });
    var unreflectedCalFinished = finishedCalCandidates.filter(function(f) { return !f.isProcessed; });
    var hasActiveSession = !!(activeCandidate || activeCalCandidate);

    if (allowActive) {
      targetKey = activeCandidate.key;
      block = activeCandidate.block;
    } else if (allowCalActive) {
      var aEv = activeCalCandidate.ev;
      var aId = aEv.getId();
      targetKey = "CALENDAR:" + aId;
      block = {
        calendarEventId: aId,
        eventId: aId,
        title: aEv.getTitle(),
        sessionType: "study_block",
        startMs: activeCalCandidate.startMs,
        endMs: activeCalCandidate.endMs,
        durationMinutes: activeCalCandidate.totalMin,
        course: "General",
        reflection: null,
        reflectionProcessed: false,
        debtMinutes: 0
      };
      map[targetKey] = block;
    } else if (unreflectedFinished.length > 0) {
      unreflectedFinished.sort(function(a, b) { return b.endMs - a.endMs; });
      targetKey = unreflectedFinished[0].key;
      block = unreflectedFinished[0].block;
    } else if (unreflectedCalFinished.length > 0) {
      unreflectedCalFinished.sort(function(a, b) { return b.endMs - a.endMs; });
      var ufEv = unreflectedCalFinished[0].ev;
      var ufId = ufEv.getId();
      targetKey = "CALENDAR:" + ufId;
      block = {
        calendarEventId: ufId,
        eventId: ufId,
        title: ufEv.getTitle(),
        sessionType: "study_block",
        startMs: unreflectedCalFinished[0].startMs,
        endMs: unreflectedCalFinished[0].endMs,
        durationMinutes: Math.round((unreflectedCalFinished[0].endMs - unreflectedCalFinished[0].startMs) / 60000),
        course: "General",
        reflection: null,
        reflectionProcessed: false,
        debtMinutes: 0
      };
      map[targetKey] = block;
    } else if (hasActiveSession) {
      // Rule C: In-progress session exists, but NOT yet halfway through, and no unreflected past sessions!
      var actCand = activeCandidate || activeCalCandidate;
      var actTitle = (actCand.block && actCand.block.title) ? actCand.block.title : (actCand.ev ? actCand.ev.getTitle() : "Active study session");
      return {
        status: "info",
        sessionKey: null,
        title: actTitle,
        reflection: normalizedStatus,
        calendarUpdated: false,
        message: "Current session '" + actTitle + "' is only " + actCand.elapsedMin + "m in (" + actCand.totalMin + "m total). Reflection unlocks halfway through (at " + actCand.halfwayStr + "). No unreflected completed sessions found to mark."
      };
    } else if (finishedCandidates.length > 0) {
      finishedCandidates.sort(function(a, b) { return b.endMs - a.endMs; });
      targetKey = finishedCandidates[0].key;
      block = finishedCandidates[0].block;
    } else if (finishedCalCandidates.length > 0) {
      finishedCalCandidates.sort(function(a, b) { return b.endMs - a.endMs; });
      var fEv = finishedCalCandidates[0].ev;
      var fId = fEv.getId();
      targetKey = "CALENDAR:" + fId;
      block = {
        calendarEventId: fId,
        eventId: fId,
        title: fEv.getTitle(),
        sessionType: "study_block",
        startMs: finishedCalCandidates[0].startMs,
        endMs: finishedCalCandidates[0].endMs,
        durationMinutes: Math.round((finishedCalCandidates[0].endMs - finishedCalCandidates[0].startMs) / 60000),
        course: "General",
        reflection: null,
        reflectionProcessed: false,
        debtMinutes: 0
      };
      map[targetKey] = block;
    }
  }

  if (!block) {
    if (normalizedStatus === "stuck") {
      var fallbackMins = customMinutes ? parseInt(customMinutes, 10) : 50;
      var fallbackKey = "MANUAL_DEBT_RECORD";
      var manualRecord = map[fallbackKey] || {
        sessionType: "manual_debt",
        course: "General",
        debtMinutes: 0,
        reflection: "stuck",
        reflectionProcessed: true,
        reason: "Off-calendar study session: " + fallbackMins + "m behind"
      };
      manualRecord.debtMinutes = (manualRecord.debtMinutes || 0) + fallbackMins;
      map[fallbackKey] = manualRecord;
      if (typeof saveSessionMap === "function") saveSessionMap(map);

      // Immediately place recovery catch-up block directly onto Google Calendar GUI
      if (typeof scheduleDebtCatchupBlocks === "function") {
        try { scheduleDebtCatchupBlocks(); } catch(e) {}
      }
      if (typeof calculateScheduleDebt === "function" && typeof updateDebtBanner === "function") {
        try { updateDebtBanner(calculateScheduleDebt()); } catch(e) {}
      }

      return {
        status: "success",
        sessionKey: fallbackKey,
        title: "Off-Calendar / General Study",
        reflection: "stuck",
        debtMinutes: fallbackMins,
        calendarUpdated: true,
        message: "Logged " + fallbackMins + "m debt and placed recovery catch-up block onto your calendar."
      };
    }

    return {
      status: "warning",
      message: "No active or recent study session found to apply reflection.",
      reflection: normalizedStatus
    };
  }

  var blockStartMs = block.startMs || (block.plannedStart ? new Date(block.plannedStart).getTime() : 0);
  var blockEndMs = block.endMs || (block.plannedEnd ? new Date(block.plannedEnd).getTime() : 0);
  var defaultDurationMin = block.durationMinutes || ((blockEndMs && blockStartMs) ? Math.round((blockEndMs - blockStartMs) / 60000) : 50);
  var isCatchUpBlock = (block.sessionType === "debt_catchup");
  var event = null;
  var targetEvId = block.calendarEventId || block.eventId;
  if (targetEvId && typeof CalendarApp !== "undefined") {
    var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    try {
      event = cal.getEventById(targetEvId);
    } catch(e) {
      Logger.log("Could not fetch calendar event from active calendar: " + e);
    }
    if (!event) {
      try {
        event = CalendarApp.getDefaultCalendar().getEventById(targetEvId);
      } catch(e2) {}
    }
  }

  if (normalizedStatus === "flow" || normalizedStatus === "resolved") {
    if (block.reflection === normalizedStatus && block.reflectionProcessed) {
      Logger.log("ℹ️ Rapid '" + normalizedStatus + "' tap debounced on session " + targetKey + " (already marked).");
      return {
        status: "idempotent_noop",
        sessionKey: targetKey,
        title: block.title || (event ? event.getTitle() : "Study Session"),
        reflection: normalizedStatus,
        debtMinutes: 0,
        calendarUpdated: false,
        message: "Session '" + (block.title || (event ? event.getTitle() : "Study Session")) + "' is already marked " + normalizedStatus + ". Idempotent no-op (0 writes)."
      };
    }
    block.reflection = normalizedStatus;
    block.debtMinutes = 0;
    block.reflectionProcessed = true;
    if (event) {
      if (typeof SYSTEM_COLORS !== "undefined" && SYSTEM_COLORS.DEEP_WORK_FLOW) {
        event.setColor(SYSTEM_COLORS.DEEP_WORK_FLOW);
      }
      var desc = event.getDescription() || "";
      event.setDescription(_injectTagIntoUserZone(desc, "#" + normalizedStatus));
    }
    if (isCatchUpBlock && typeof repayCourseDebt === "function") {
      // `map`, not a sessionMap this scope never had. The guard above used to
      // be permanently false because the function it names was nested inside
      // another function — so this branch ran, silently did nothing, and the
      // catch-up block's minutes were never credited against the debt.
      var repaid = repayCourseDebt(map, block.course, defaultDurationMin);
      if (repaid) Logger.log("💰 Catch-up block repaid " + defaultDurationMin + "m of [" + (block.course || "General") + "] debt.");
    }
  } else if (normalizedStatus === "stuck") {
    var nowMs = new Date().getTime();
    var debounceWindow = (typeof DEBOUNCE_STUCK_WINDOW_MS !== 'undefined') ? DEBOUNCE_STUCK_WINDOW_MS : 5 * 60 * 1000;
    var stuckMins = customMinutes ? parseInt(customMinutes, 10) : (isCatchUpBlock ? 0 : defaultDurationMin);

    if (block.reflection === "stuck" && block.lastReflectedAt && (nowMs - new Date(block.lastReflectedAt).getTime() < debounceWindow)) {
      Logger.log("ℹ️ Rapid 'stuck' tap debounced on session " + targetKey + " (within " + (debounceWindow / 60000) + "m).");
      return {
        status: "debounced",
        sessionKey: targetKey,
        title: block.title,
        reflection: "stuck",
        debtMinutes: block.debtMinutes || stuckMins,
        calendarUpdated: false,
        message: "Already marked stuck recently. Debounced to prevent duplicate debt."
      };
    }

    block.reflection = "stuck";
    block.debtMinutes = stuckMins;
    block.reflectionProcessed = true;
    block.lastReflectedAt = new Date().toISOString();
    if (event) {
      if (typeof SYSTEM_COLORS !== "undefined" && SYSTEM_COLORS.DEEP_WORK_STUCK) {
        event.setColor(SYSTEM_COLORS.DEEP_WORK_STUCK);
      }
      var descStuck = event.getDescription() || "";
      event.setDescription(_injectTagIntoUserZone(descStuck, "#stuck #" + stuckMins + "m"));
    }
  }

  map[targetKey] = block;
  if (typeof saveSessionMap === "function") {
    saveSessionMap(map);
  }

  // 1-TO-1 GUI UPDATE: If stuck, IMMEDIATELY place the catch-up block on Google Calendar!
  if (normalizedStatus === "stuck" && typeof scheduleDebtCatchupBlocks === "function") {
    try {
      scheduleDebtCatchupBlocks();
    } catch(e) {
      Logger.log("Error immediately scheduling catch-up block: " + e);
    }
  } else if ((normalizedStatus === "resolved" || normalizedStatus === "flow") && typeof calculateScheduleDebt === "function") {
    // If debt is now resolved/cleared, prune unneeded future catch-up blocks from Google Calendar
    try {
      var debtRemaining = calculateScheduleDebt();
      if (debtRemaining <= 0) {
        var calNow = (typeof Clock !== "undefined") ? Clock.now() : new Date();
        var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
        for (var smk in map) {
          var smb = map[smk];
          if (smb && smb.sessionType === "debt_catchup" && !smb.locked && new Date(smb.plannedStart) > calNow) {
            if (smb.eventId) {
              try {
                var cEv = cal.getEventById(smb.eventId);
                if (cEv) cEv.deleteEvent();
              } catch(e) {}
            }
            delete map[smk];
          }
        }
        if (typeof saveSessionMap === "function") saveSessionMap(map);
      }
    } catch(e) {
      Logger.log("Error pruning unneeded catch-up blocks on resolve: " + e);
    }
  }

  // Immediately roll over / update the Daily HUD banner on today's calendar
  if (typeof calculateScheduleDebt === "function" && typeof updateDebtBanner === "function") {
    try {
      var currentDebtAfterReflection = calculateScheduleDebt();
      updateDebtBanner(currentDebtAfterReflection);
    } catch(e) {}
  }

  var blockTitle = block.title || (event ? event.getTitle() : "") || block.course || "Study Session";
  var isPresentSession = (blockStartMs <= nowMs && nowMs < blockEndMs);
  var isActualHalfway = isPresentSession && (nowMs >= (blockStartMs + (blockEndMs - blockStartMs) / 2));
  var contextMsg = isPresentSession
    ? ("Marked active session '" + blockTitle + "' as " + normalizedStatus + (isActualHalfway ? " (past halfway mark)." : " (early completion)."))
    : ("Marked finished session '" + blockTitle + "' as " + normalizedStatus + ".");
  if (normalizedStatus === "stuck") {
    contextMsg += " (" + (block.debtMinutes || 0) + "m debt scheduled)";
  }

    return {
      status: "success",
      sessionKey: targetKey,
      title: blockTitle,
      reflection: block.reflection,
      debtMinutes: block.debtMinutes || 0,
      calendarUpdated: !!event,
      message: contextMsg
    };
  } finally {
    if (lock) lock.releaseLock();
  }
}

/**
 * Inserts the reflection tag (#flow, #stuck #Xm, #resolved) cleanly inside
 * the ✍️ Notes & Reflection user zone between the separator lines in the description.
 */
function _injectTagIntoUserZone(description, tag) {
  if (!description) {
    return "──────────────\n✍️ Notes & Reflection (Type below if any):\n" + tag + "\n\n──────────────";
  }
  var sep = "──────────────";
  var parts = description.split(sep);
  if (parts.length >= 3) {
    var rawUserZone = parts[1];
    // Strip existing reflection tags from user zone
    var cleanedUserZone = rawUserZone.replace(/#(?:flow|stuck(?:\s*#\d+[mh])?|resolved)\b/gi, '').trim();
    if (cleanedUserZone.indexOf("✍️ Notes & Reflection") === -1) {
      cleanedUserZone = "✍️ Notes & Reflection (Type below if any):\n" + cleanedUserZone;
    }
    var updatedUserZone = "\n" + cleanedUserZone.trim() + "\n" + tag + "\n\n";
    return parts[0] + sep + updatedUserZone + sep + parts.slice(2).join(sep);
  } else {
    // If no separator envelope, append with clean envelope
    var stripped = description.replace(/#(?:flow|stuck(?:\s*#\d+[mh])?|resolved)\b/gi, '').trim();
    return stripped + "\n\n" + sep + "\n✍️ Notes & Reflection (Type below if any):\n" + tag + "\n\n" + sep;
  }
}

/**
 * ⚡ Do It Now Operator:
 * Pulls the next upcoming study session to current moment + 2m buffer.
 * Preserves session duration and protects it with a 24-hour Temporary Trust Contract.
 */
/* ── STUDY WHAT YOU CHOOSE, NOW (2026-10-01, the student: "why is there no way to choose what I want to work on ... if I
   want to work on Matris 1 for 3 hours, I can do that, and that time still counts and I don't get punished for it like
   having missed blocks, so basically it replaces what is there; also the do now button does not work").
   Measured on the live snapshot: "Do it now" was refused for most of the day because ANY event in the span stopped it,
   a lecture the student had said they skip and a hand-in's [DEADLINE] marker included; and when it worked, the block it
   moved landed on top of the next planned block. One set of rules for both doors:
     - in the way: a lecture they sit, an exam, their own event. Not in the way: planner study time (it is released),
       a skipped lecture (its time is study time), a deadline marker (a moment, not an occupation), all-day items;
     - something fixed on now: refused, with its name and end; something fixed later, or sleep: the session ends there;
     - every planned block the session covers is RELEASED (engine_deleted, reason replaced_by_choice): not missed, not a
       tombstone, its work planned again by the next run. A block already ticked done stays. */
function _wnSkippedLecture(ev) {
  try { var r = (typeof getSessionRecord === 'function') ? getSessionRecord('LECTURE_DEBT:' + ev.getId()) : null; return !!(r && r.skipped); }
  catch (e) { return false; }
}
function _wnIsDeadlineMarker(title) {
  if (/^\[DEADLINE\]/i.test(String(title || '').replace(/^\[TEST-[^\]]+\]\s*/i, ''))) return true;
  try { return typeof classifyAcademicEvent === 'function' && classifyAcademicEvent(title).id === 'handin'; } catch (e) { return false; }
}
function _wnIsPlannerTime(title) {
  return isStudyBlockTitle(title) || (typeof isCatchUpBlockTitle === 'function' && isCatchUpBlockTitle(title));
}
/** Whether a calendar event keeps the student busy (see above). */
function _wnInTheWay(ev, ignoreId) {
  if (!ev || ev.isAllDayEvent() || ev.getId() === ignoreId) return false;
  var t = ev.getTitle() || '';
  if (_wnIsPlannerTime(t) || _wnIsDeadlineMarker(t) || _wnSkippedLecture(ev)) return false;
  return true;
}
/** [startMs, startMs + wantMin) cut to what is free: {startMs, endMs, endsAt: {why, title}} or {refused: message}. */
function _wnFreeSpan(cal, startMs, wantMin, ignoreId, policies, minMin) {
  minMin = minMin || 15;
  var fmt = function (ms) { return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), 'HH:mm'); };
  var inSleep = function (ms) { return typeof _isInSleepWindow === 'function' && _isInSleepWindow(ms, policies); };
  if (inSleep(startMs)) return { refused: 'Not now: this is inside your sleep and wind-down time.' };
  var endMs = startMs + Math.round(wantMin) * 60000, endsAt = null;
  for (var m = startMs + 5 * 60000; m <= endMs; m += 5 * 60000) {
    if (inSleep(m - 60000)) { endMs = m - 5 * 60000; endsAt = { why: 'sleep', title: 'your wind-down before sleep' }; break; }
  }
  var fixed = [];
  try { fixed = cal.getEvents(new Date(startMs), new Date(endMs)).filter(function (ev) { return _wnInTheWay(ev, ignoreId); }); } catch (e) { fixed = []; }
  var onNow = fixed.filter(function (ev) { return ev.getStartTime().getTime() <= startMs + 60000; })
    .sort(function (a, b) { return b.getEndTime().getTime() - a.getEndTime().getTime(); })[0];
  if (onNow) return { refused: 'Not now: ' + onNow.getTitle() + ' is on your calendar until ' + fmt(onNow.getEndTime().getTime()) + '.' };
  fixed.forEach(function (ev) {
    var s = ev.getStartTime().getTime();
    if (s < endMs) { endMs = s; endsAt = { why: 'event', title: ev.getTitle() }; }
  });
  if (endMs - startMs < minMin * 60000) {
    return { refused: 'Not now: only ' + Math.max(0, Math.round((endMs - startMs) / 60000)) + ' min before ' + (endsAt ? endsAt.title : 'the next thing') + '.' };
  }
  return { startMs: startMs, endMs: endMs, endsAt: endsAt };
}
/* ── WHERE THE STUDENT SENDS A BLOCK, NOTHING ELSE MAY BE (2026-10-04, the student: "something unacceptable happened,
   in the evening"). "Push to tomorrow" added a day without looking, and so did the Move sheet's "Another day" (it starts
   at the same time tomorrow): two Matris blocks pushed on Saturday evening landed on Sunday's Climbing 19:00-23:00 and
   on each other, and as the student's own placements (locked, Q66) the planner kept them there. What is in the way is
   do_now's (_wnInTheWay: a class they sit, an exam, their own event), plus the night and any other block the student
   placed; planner blocks are not, the planner plans around a placement. */
function _placedBlockInTheWay(ev, ignoreId) {
  if (!ev || ev.isAllDayEvent() || ev.getId() === ignoreId || !_wnIsPlannerTime(ev.getTitle() || '')) return false;
  var r = (typeof getSessionRecordByEventId === 'function') ? getSessionRecordByEventId(ev.getId()) : getSessionRecord(ev.getId());
  return !!(r && (r.locked || r.userChosen) && r.status !== 'completed');
}
/** What keeps [fromMs, toMs) busy for a block the student places: [{startMs, endMs, title}]. One calendar read. */
function _placementBusy(cal, fromMs, toMs, ignoreId) {
  var evs = [];
  try { evs = cal.getEvents(new Date(fromMs), new Date(toMs)) || []; } catch (e) { evs = []; }
  return evs.filter(function (ev) { return _wnInTheWay(ev, ignoreId) || _placedBlockInTheWay(ev, ignoreId); })
    .map(function (ev) { return { startMs: ev.getStartTime().getTime(), endMs: ev.getEndTime().getTime(), title: ev.getTitle() || 'something on your calendar' }; });
}
/** What [startMs, endMs) runs into: {why: 'sleep'|'event', title, startMs, endMs} or null when it is free. */
function _placementClash(busy, startMs, endMs, policies) {
  if (typeof _isInSleepWindow === 'function') {
    for (var m = startMs; m < endMs; m += 5 * 60000) {
      if (_isInSleepWindow(m, policies) || _isInSleepWindow(Math.min(m + 5 * 60000, endMs) - 60000, policies)) return { why: 'sleep', title: 'your night' };
    }
  }
  for (var i = 0; i < busy.length; i++) {
    if (busy[i].startMs < endMs && busy[i].endMs > startMs) return { why: 'event', title: busy[i].title, startMs: busy[i].startMs, endMs: busy[i].endMs };
  }
  return null;
}
/** The student's words for a clash: "Climbing is on your calendar 19:00–23:00". */
function _placementClashWords(c) {
  if (!c) return '';
  if (c.why === 'sleep') return 'that is inside your sleep and wind-down time';
  var fmt = function (ms) { return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), 'HH:mm'); };
  return c.title + ' is on your calendar ' + fmt(c.startMs) + '–' + fmt(c.endMs);
}
/** The free start nearest wantStartMs on wantStartMs's own day (5-minute steps, after now), or null. */
function _nearestFreeOnDay(cal, wantStartMs, lenMs, ignoreId, policies, nowMs) {
  var d = new Date(wantStartMs);
  var day0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  var day1 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  var busy = _placementBusy(cal, day0, day1 + lenMs, ignoreId);
  if (!_placementClash(busy, wantStartMs, wantStartMs + lenMs, policies)) return wantStartMs;
  var starts = [];
  for (var s = day0; s + lenMs <= day1; s += 5 * 60000) if (s > nowMs) starts.push(s);
  starts.sort(function (a, b) { return Math.abs(a - wantStartMs) - Math.abs(b - wantStartMs) || a - b; });
  for (var i = 0; i < starts.length; i++) {
    if (!_placementClash(busy, starts[i], starts[i] + lenMs, policies)) return starts[i];
  }
  return null;
}
/** Releases every planned block (not done) in [startMs, endMs) except keepId: its event goes and EVERY record of it is
    marked engine_deleted (the engine's own mark for its tidying: never debt, never a "not here" tombstone). */
function _wnReleaseCovered(cal, startMs, endMs, keepId) {
  var out = [];
  var evs = [];
  try { evs = cal.getEvents(new Date(startMs), new Date(endMs)); } catch (e) { evs = []; }
  var map = null;
  evs.forEach(function (ev) {
    var id = ev.getId();
    if (id === keepId || ev.isAllDayEvent() || !_wnIsPlannerTime(ev.getTitle() || '')) return;
    if (ev.getEndTime().getTime() <= startMs || ev.getStartTime().getTime() >= endMs) return;
    var rec = (typeof getSessionRecord === 'function') ? getSessionRecord(id) : null;
    if (rec && rec.status === 'completed') return;
    map = map || ((typeof getSessionMap === 'function') ? getSessionMap() : {});
    var keys = Object.keys(map).filter(function (k) { var r = map[k] || {}; return k === id || r.id === id || r.eventId === id || r.calendarEventId === id; });
    if (!keys.length) keys = [id];
    var t = ev.getTitle(), s = ev.getStartTime().getTime(), e = ev.getEndTime().getTime();
    try { ev.deleteEvent(); } catch (eDel) { return; }
    keys.forEach(function (k) { upsertSessionRecord(k, { status: 'engine_deleted', deletedAt: Date.now(), deleteReason: 'replaced_by_choice' }); });
    out.push({ eventId: id, title: t, startMs: s, endMs: e, taskId: (rec && rec.taskId) || null });
  });
  return out;
}

/**
 * Study a piece of work now, for as long as the student says: {taskId, minutes} (or {title, course} for work that is not
 * in the list). A real study block for that work (its time counts for it, like any planned block: Focus logs to it, Done
 * ticks it), locked where the student put it, over whatever the planner had there, which is released and planned again.
 * @return {{status, eventId?, taskId?, startMs?, endMs?, released?, message}}
 */
function executeWorkNow(opts) {
  opts = opts || {};
  var lock = null;
  if (!opts.skipLock && typeof LockService !== 'undefined') {
    lock = LockService.getScriptLock();
    if (!(typeof _sfTryLockAsWriter === 'function' ? _sfTryLockAsWriter(lock, 20000) : lock.tryLock(10000))) return { status: 'busy', message: 'Another scheduling operation is in progress. Please retry.' };
  }
  try {
    var nowMs = ((typeof Clock !== 'undefined') ? Clock.now() : new Date()).getTime();
    var cal = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    var task = opts.taskId ? getTaskRecord(opts.taskId) : null;
    if (opts.taskId && !task) return { status: 'error', message: 'That work is no longer in your list.' };
    if (task && task.completed) return { status: 'error', message: '"' + task.title + '" is already done.' };
    if (!task && !String(opts.title || '').trim()) return { status: 'error', message: 'Say what you want to work on.' };
    var want = Math.round(Number(opts.minutes) || 0);
    if (!(want >= 10 && want <= 600)) return { status: 'error', message: 'Choose between 10 minutes and 10 hours.' };
    var policies = (typeof getSystemPolicies === 'function') ? getSystemPolicies() : null;
    var startMs = Math.ceil((nowMs + 60000) / 60000) * 60000;
    var span = _wnFreeSpan(cal, startMs, want, null, policies, Math.min(15, want));
    if (span.refused) return { status: 'warning', message: span.refused };

    var released = _wnReleaseCovered(cal, span.startMs, span.endMs, null);

    var subject = task || { title: String(opts.title).trim(), course: opts.course || null, kind: 'assignment', totalChunks: 1 };
    var place = (Number(subject.completedChunks) || 0) + 1;
    var title = (typeof _getBlockTitlePrefix === 'function') ? _getBlockTitlePrefix(subject, place)
      : '🎯 Deep Work · ' + (subject.course ? subject.course + ': ' : '') + subject.title;
    var ev = cal.createEvent(title, new Date(span.startMs), new Date(span.endMs));
    try { if (typeof _getBlockColor === 'function') { var col = _getBlockColor(subject); if (col) ev.setColor(col); } } catch (eCol) {}
    var id = ev.getId();
    var unit = (typeof taskChunkUnitMin === 'function' && task) ? taskChunkUnitMin(task) : 50;
    upsertSessionRecord(id, {
      id: id, eventId: id, plannedStart: new Date(span.startMs).toISOString(), plannedEnd: new Date(span.endMs).toISOString(),
      taskId: task ? task.id : null, title: title, course: subject.course || null, kind: task ? (task.kind || 'assignment') : 'adhoc',
      startMs: span.startMs, endMs: span.endMs, parts: Math.max(1, Math.round((span.endMs - span.startMs) / 60000 / unit)),
      totalChunks: task ? task.totalChunks : 1, status: 'created',
      // where the student put it: the planner keeps it (locked) and plans the rest around it
      locked: true, userChosen: true, lastKnownUpdated: ev.getLastUpdated().getTime(), createdAt: Date.now()
    });
    var fmt = function (ms) { return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), 'HH:mm'); };
    var mins = Math.round((span.endMs - span.startMs) / 60000);
    var msg = 'Working on ' + subject.title + ' until ' + fmt(span.endMs)
      + (span.endsAt ? (span.endsAt.why === 'sleep' ? ' (your wind-down starts then)' : ' (' + span.endsAt.title + ' starts then)') : '')
      + '.' + (released.length ? ' ' + released.length + ' planned block' + (released.length === 1 ? '' : 's') + ' in that time go back into the plan: nothing is missed.' : '');
    return { status: 'success', eventId: id, taskId: task ? task.id : null, title: title, startMs: span.startMs, endMs: span.endMs, minutes: mins,
      shortened: mins < want, released: released, message: msg };
  } finally {
    if (lock) lock.releaseLock();
  }
}

function executeDoItNow(opts) {
  opts = opts || {};
  var lock = null;
  if (!opts.skipLock && typeof LockService !== "undefined") {
    lock = LockService.getScriptLock();
    if (!(typeof _sfTryLockAsWriter === 'function' ? _sfTryLockAsWriter(lock, 20000) : lock.tryLock(10000))) {
      return { status: "busy", message: "Another scheduling operation is in progress. Please retry." };
    }
  }

  try {
    var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
    var nowMs = now.getTime();
    var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

    /* THE BLOCK: the one asked for, at any distance (X1). This used to require "a study block within 48 h" before it
       looked at the id it was given, so "do it now" on a block next week answered "No upcoming study blocks". */
    var targetEv = null;
    if (opts.eventId) {
      try { targetEv = cal.getEventById(opts.eventId); } catch (e) { targetEv = null; }
      if (!targetEv) return { status: "error", message: "That study block is no longer on the calendar." };
      if (!isStudyBlockTitle(targetEv.getTitle() || "")) return { status: "error", message: "Only a study block can be pulled to now." };
    } else {
      var events = cal.getEvents(now, new Date(nowMs + 48 * 3600000)).filter(function (e) {
        return !e.isAllDayEvent() && isStudyBlockTitle(e.getTitle() || "");
      });
      if (events.length === 0) return { status: "warning", message: "No upcoming study blocks found to pull to right now." };
      events.sort(function (a, b) { return a.getStartTime().getTime() - b.getStartTime().getTime(); });
      targetEv = events[0];
    }
    var origStart = targetEv.getStartTime();
    var origEnd = targetEv.getEndTime();
    var durationMin = Math.round((origEnd.getTime() - origStart.getTime()) / 60000);

    /* THE SAME RULES AS "work on this now" (_wnFreeSpan, 2026-10-01): the user's sleep and wind-down, and only what really
       keeps them busy (a skipped lecture and a deadline marker did not, and refused the button for most of the day).
       Something fixed later shortens the block to the time there is; the planned blocks it now covers are released. */
    var sleepPolicies = (typeof getSystemPolicies === "function") ? getSystemPolicies() : null;
    var span = _wnFreeSpan(cal, Math.ceil((nowMs + 60000) / 60000) * 60000, durationMin, targetEv.getId(), sleepPolicies, Math.min(15, durationMin));
    if (span.refused) return { status: "warning", message: span.refused };
    var newStart = new Date(span.startMs);
    var newEnd = new Date(span.endMs);
    var releasedDn = _wnReleaseCovered(cal, span.startMs, span.endMs, targetEv.getId());
    var shortenedDn = Math.round((span.endMs - span.startMs) / 60000) < durationMin;
    durationMin = Math.round((span.endMs - span.startMs) / 60000);

    var recBeforeDn = (typeof getSessionRecord === 'function') ? getSessionRecord(targetEv.getId()) : null;
    targetEv.setTime(newStart, newEnd);
    if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(targetEv);
    // the student put it here: the planner keeps it (locked), whatever it would have done with the slot; what it was is
    // kept, so the Undo gives it back to the planner as it was
    _placeByStudent(targetEv, origStart, origEnd, recBeforeDn);

    /* No "24-hour trust contract" under a CALENDAR:<id> key any more (F-64, 2026-10-06): the planner reads only the
       block's own record, which _placeByStudent has just locked; the retired key was a second record of the same block
       that the planner's deletions then had to find and relabel too. */
    var tId = targetEv.getId();

    var timeStr = Utilities.formatDate(newStart, Session.getScriptTimeZone(), "HH:mm");
    return {
      status: "success",
      eventId: tId,
      title: targetEv.getTitle(),
      newStart: timeStr,
      // where it was: move_block with these puts it back (the Undo, X1)
      fromStartMs: origStart.getTime(),
      fromEndMs: origEnd.getTime(),
      released: releasedDn,
      message: "Moved to now (" + timeStr + ")" + (shortenedDn ? ", until " + Utilities.formatDate(newEnd, Session.getScriptTimeZone(), "HH:mm") + (span.endsAt ? " (" + span.endsAt.title + " then)" : "") : "") + ". Focus is open on it."
        + (releasedDn.length ? " " + releasedDn.length + " planned block" + (releasedDn.length === 1 ? "" : "s") + " in that time go back into the plan." : "")
    };
  } finally {
    if (lock) lock.releaseLock();
  }
}

/**
 * 🔥 Keep Momentum Operator:
 * Completes current session (if active/in-progress) and credits debt repayment.
 * Then immediately pulls the next upcoming study or catch-up session to now + 5m (breather break),
 * granting a 24-hour Temporary Trust Contract.
 */
function executeKeepMomentum(opts) {
  opts = opts || {};
  var lock = null;
  if (!opts.skipLock && typeof LockService !== "undefined") {
    lock = LockService.getScriptLock();
    if (!(typeof _sfTryLockAsWriter === 'function' ? _sfTryLockAsWriter(lock, 20000) : lock.tryLock(10000))) {
      return { status: "busy", message: "Another scheduling operation is in progress. Please retry." };
    }
  }

  try {
    var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
    var nowMs = now.getTime();
    var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

    // Sleep guard: the user's own sleep window and wind-down (the planner's _isInSleepWindow), not the literal
    // 23:00-07:30 that stood here (X1, Pillar II)
    var kmPolicies = (typeof getSystemPolicies === "function") ? getSystemPolicies() : null;
    var kmInSleep = (typeof _isInSleepWindow === "function") ? _isInSleepWindow(nowMs, kmPolicies)
      : ((now.getHours() * 60 + now.getMinutes()) >= 23 * 60 + 20 || (now.getHours() * 60 + now.getMinutes()) < 7 * 60 + 20);
    if (kmInSleep) {
      return {
        status: "warning",
        message: "Not now: this is inside your sleep and wind-down time."
      };
    }

    var completedTitle = null;
    // 1. Check if an active session is in progress, and mark it complete
    var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    var todayEvs = cal.getEvents(dayStart, dayEnd).filter(function(e) {
      if (e.isAllDayEvent()) return false;
      var t = e.getTitle() || "";
      return isStudyBlockTitle(t);
    });

    for (var i = 0; i < todayEvs.length; i++) {
      var ev = todayEvs[i];
      var s = ev.getStartTime().getTime();
      var e = ev.getEndTime().getTime();
      if (s <= nowMs && nowMs < e) {
        completedTitle = ev.getTitle();
        try {
          applyInstantReflection("flow", ev.getId(), null, { skipLock: true });
        } catch (refErr) {
          Logger.log("Error marking active session flow in keepMomentum: " + refErr);
        }
        break;
      }
    }

    // 2. Search for the next upcoming study / catch-up block across the next 7 days
    var searchEnd = new Date(nowMs + 7 * 24 * 3600000);
    var futureEvs = cal.getEvents(new Date(nowMs + 60000), searchEnd).filter(function(e) {
      if (e.isAllDayEvent()) return false;
      var t = e.getTitle() || "";
      return isStudyBlockTitle(t);
    });

    if (futureEvs.length === 0) {
      return {
        status: "warning",
        completedTitle: completedTitle,
        message: completedTitle
          ? "Completed '" + completedTitle + "'! No future sessions found to chain."
          : "No upcoming sessions found to chain right now."
      };
    }

    // Sort strictly chronologically to pull the immediate next upcoming study/catch-up block
    futureEvs.sort(function(a, b) {
      return a.getStartTime().getTime() - b.getStartTime().getTime();
    });

    var nextEv = futureEvs[0];
    /* THROUGH DO IT NOW'S RULES (F-64 class, 2026-10-06): this moved the next block to now + 5 min over whatever was
       there, unlocked (so the next replan put it back, Q66), and wrote the retired trust contract. Do it now finds the
       free span (a class, an exam, your own event and the wind-down stop it), releases the planned blocks it covers and
       locks it where the student put it. */
    var dn = executeDoItNow({ eventId: nextEv.getId(), skipLock: true });
    if (!dn || dn.status !== 'success') {
      return { status: (dn && dn.status) || 'error', completedTitle: completedTitle, message: (completedTitle ? "Completed '" + completedTitle + "'. " : '') + ((dn && dn.message) || 'The next block could not be moved to now.') };
    }
    return {
      status: "success",
      completedTitle: completedTitle,
      chainedTitle: dn.title,
      newStart: dn.newStart,
      released: dn.released,
      message: (completedTitle ? "Completed '" + completedTitle + "'. " : '') + "Next: '" + dn.title + "' now (" + dn.newStart + ")."
    };
  } finally {
    if (lock) lock.releaseLock();
  }
}

/* The session record of the slot a pushed block left (executeDeferCurrent); read as a tombstone by the engine run. */
var VACATED_PREFIX = 'VACATED:';

/* A block the student placed (pushed to tomorrow, started now) is theirs: locked, so the planner keeps it there, and
   with what it was before (placedFrom: where, and whether the planner owned it) so moving it back gives it back
   exactly. Status stays an ordinary planned one ('created', as do_now's): the recap counts it on its new day. */
function _placeByStudent(ev, fromStart, fromEnd, recBefore) {
  try {
    var prev = recBefore && recBefore.placedFrom ? recBefore.placedFrom
      : { startMs: fromStart.getTime(), endMs: fromEnd.getTime(), locked: !!(recBefore && recBefore.locked), userChosen: !!(recBefore && recBefore.userChosen),
          status: (recBefore && recBefore.status) || null };
    upsertSessionRecord(ev.getId(), { startMs: ev.getStartTime().getTime(), endMs: ev.getEndTime().getTime(),
      plannedStart: ev.getStartTime().toISOString(), plannedEnd: ev.getEndTime().toISOString(), locked: true, userChosen: true, status: 'created',
      placedFrom: prev, lastKnownUpdated: (typeof ev.getLastUpdated === 'function') ? ev.getLastUpdated().getTime() : null });
  } catch (e) {
    if (typeof Logger !== 'undefined') Logger.log('_placeByStudent: ' + e);
  }
}

/**
 * → Later / Defer Operator:
 * Pushes the active or next upcoming session to tomorrow (+24 hours).
 * Grants 24-hour Temporary Trust Contract so automated compaction does not revert it.
 */
function executeDeferCurrent(opts) {
  opts = opts || {};
  var lock = null;
  if (!opts.skipLock && typeof LockService !== "undefined") {
    lock = LockService.getScriptLock();
    if (!(typeof _sfTryLockAsWriter === 'function' ? _sfTryLockAsWriter(lock, 20000) : lock.tryLock(10000))) {
      return { status: "busy", message: "Another scheduling operation is in progress. Please retry." };
    }
  }

  try {
    var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
    var nowMs = now.getTime();
    var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

    // 1. Look for active session first, then upcoming sessions today
    var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    var events = cal.getEvents(dayStart, dayEnd).filter(function(e) {
      if (e.isAllDayEvent()) return false;
      var t = e.getTitle() || "";
      return isStudyBlockTitle(t);
    });

    // Find active session or next upcoming session today (or the block the caller named: Era 3, a block's sheet)
    var targetEv = null;
    if (opts.eventId) {
      var named = null;
      try { named = cal.getEventById(opts.eventId); } catch (eNamed) { named = null; }
      if (!named || !isStudyBlockTitle(named.getTitle() || "")) {
        return { status: "error", message: "That block is no longer on the calendar, or is not a StudyFlow block." };
      }
      events = [named];
    }
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      var s = ev.getStartTime().getTime();
      var e = ev.getEndTime().getTime();
      if (s <= nowMs && nowMs < e) {
        targetEv = ev;
        break;
      }
      if ((s > nowMs || opts.eventId) && !targetEv) {
        targetEv = ev;
      }
    }

    if (!targetEv) {
      return {
        status: "warning",
        message: "No active or upcoming study sessions found today to defer."
      };
    }

    /* Tomorrow, at the same time when that is free; otherwise the free time nearest it tomorrow (2026-10-04: the same
       time tomorrow was Climbing). No room tomorrow: refused, and nothing moves. */
    var oldStart = targetEv.getStartTime();
    var oldEnd = targetEv.getEndTime();
    var lenMs = oldEnd.getTime() - oldStart.getTime();
    // the same clock time tomorrow (setDate), not 24 h on: the night the clocks change those are an hour apart
    var sameTimeD = new Date(oldStart.getTime()); sameTimeD.setDate(sameTimeD.getDate() + 1);
    var sameTime = sameTimeD.getTime();
    var dPolicies = (typeof getSystemPolicies === 'function') ? getSystemPolicies() : {};
    var dBusy = _placementBusy(cal, sameTime, sameTime + lenMs, targetEv.getId());
    var sameClash = _placementClash(dBusy, sameTime, sameTime + lenMs, dPolicies);
    var startTo = sameClash ? _nearestFreeOnDay(cal, sameTime, lenMs, targetEv.getId(), dPolicies, nowMs) : sameTime;
    if (startTo === null) {
      return { status: "error", message: "Not pushed: tomorrow has no free " + Math.round(lenMs / 60000) + " min (" + _placementClashWords(sameClash) + " at this time). Move it to another day instead." };
    }
    var newStart = new Date(startTo);
    var newEnd = new Date(startTo + lenMs);

    var recBefore = (typeof getSessionRecord === 'function') ? getSessionRecord(targetEv.getId()) : null;
    targetEv.setTime(newStart, newEnd);
    if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(targetEv);
    /* THE STUDENT SENT IT THERE (2026-10-02). The 24 h contract below lives in the old session map, which the planner
       no longer reads, so the pushed block was an ordinary planner block again: the replan that follows every push
       deleted it as surplus and planned the same work straight back into the slot it was pushed out of (driven on the
       2026-10-02 snapshot: "Re-exam 2" pushed from 15:15 came back at 15:15 today under a new id, and the Undo then
       found no block). Locked as do_now's block is: the planner keeps it where the student sent it. What it was is
       kept beside it (placedFrom), so the Undo (move_block back) gives it back to the planner as it was. */
    if (recBefore && recBefore.id) {
      _placeByStudent(targetEv, oldStart, oldEnd, recBefore);
      /* ...and the slot it left says what a deleted block's slot says (the student, 2026-09-27: "if I don't want to do
         something it means I don't want to do THAT; it can schedule something else"): not this work at this time,
         DELETED_SLOT_SCOPE deciding whether other work may use it. Without it the same replan planned the same work
         straight back into the slot. Kept under its own key and status (no id, no eventId: it is not a block and is
         never found as one); the Undo removes it, and it means nothing once its time has passed. */
      if (recBefore.taskId) {
        try {
          var vacFor = targetEv.getId();
          upsertSessionRecord(VACATED_PREFIX + vacFor, { status: 'vacated', taskId: recBefore.taskId, course: recBefore.course || null,
            title: targetEv.getTitle(), startMs: oldStart.getTime(), endMs: oldEnd.getTime(), vacatedBy: vacFor, vacatedAt: nowMs });
        } catch (eVac) {}
      }
    }

    /* No "24-hour trust contract" under a CALENDAR:<id> key any more (F-64, 2026-10-06): the planner reads only the
       block's own record, which _placeByStudent has just locked; the retired key was a second record of the same block
       that the planner's deletions then had to find and relabel too. */
    var tId = targetEv.getId();

    var deferredDateStr = Utilities.formatDate(newStart, Session.getScriptTimeZone(), "EEE MMM d, HH:mm");
    return {
      status: "success",
      eventId: tId,
      title: targetEv.getTitle(),
      // where it was: move_block with these puts it back (the Undo)
      fromStartMs: oldStart.getTime(),
      fromEndMs: oldEnd.getTime(),
      // where it went: the same time tomorrow, or the free time nearest it (said, with why)
      startMs: newStart.getTime(),
      endMs: newEnd.getTime(),
      sameTime: !sameClash,
      deferredTo: deferredDateStr,
      message: sameClash
        ? "Pushed to tomorrow at " + Utilities.formatDate(newStart, Session.getScriptTimeZone(), "HH:mm") + ": " + _placementClashWords(sameClash) + "."
        : "Deferred '" + targetEv.getTitle() + "' to tomorrow (" + deferredDateStr + ") with 24h Trust Contract."
    };
  } finally {
    if (lock) lock.releaseLock();
  }
}

/**
 * NOT NOW (design round 3, 2026-10-14, the student: "I don't want it to pin to the exact time tomorrow ... I just want to
 * work with what I want to work with"). One study block is let go without being sent anywhere: its slot is filed exactly
 * as if the student had deleted the block in the calendar (status user_deleted: that work is kept out of that slot, and
 * DELETED_SLOT_SCOPE decides whether other work may use it), its event is removed, and the caller replans. The planner
 * then puts the work where it fits, with no time chosen and nothing locked. Undo is release_cleared_slots with the
 * block's key (the slot stops holding the work out, and the next plan may place it again).
 * Refused: a block that is not the planner's, or whose time has passed.
 */
function executeReleaseBlock(opts) {
  opts = opts || {};
  var eventId = opts.eventId || opts.id;
  if (!eventId) return { status: "error", message: "eventId is required." };
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var nowMs = now.getTime();
  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var ev = null;
  try { ev = cal.getEventById(eventId); } catch (eGet) { ev = null; }
  if (!ev || !isStudyBlockTitle(ev.getTitle() || "")) {
    return { status: "error", message: "That block is no longer on the calendar, or is not a StudyFlow block." };
  }
  var startMs = ev.getStartTime().getTime(), endMs = ev.getEndTime().getTime();
  if (endMs <= nowMs) return { status: "error", message: "That block's time has already passed." };
  var rec = (typeof getSessionRecord === "function") ? getSessionRecord(eventId) : null;
  if (!rec || !rec.id) return { status: "error", message: "That block has no plan record, so there is nothing to let go of." };
  var title = ev.getTitle() || "";
  // the record first, then the event: the next plan finds a deleted slot with its record already saying who let it go
  upsertSessionRecord(eventId, { status: "user_deleted", deletedAt: nowMs, deleteReason: "not_now", startMs: startMs, endMs: endMs });
  ev.deleteEvent();
  return {
    status: "success", eventId: eventId, title: title, taskId: rec.taskId || null, startMs: startMs, endMs: endMs,
    message: "Not now: the planner will find another time for it."
  };
}

/**
 * ⏸️ Pause Today Operator:
 * Registers an all-day Day Off event for today with zero guilt / zero debt penalty.
 * Re-baselines the schedule forward.
 */
var PAUSE_DAY_OFF_TITLE = "🏖️ Today: Day Off · Rest & Recharge";

function executePauseToday() {
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  /* The pause itself is a store record the planner reads (reversible.js): the banner below is only what the calendar
     shows, and the HUD refresh replaces it, after which a replan used to put today's blocks straight back. */
  if (typeof recordPauseToday === "function") recordPauseToday();
  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

  var todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);

  // Check if Day Off already exists
  var allDayEvents = cal.getEvents(todayDate, new Date(todayDate.getTime() + 86400000)).filter(function(e) { return e.isAllDayEvent(); });
  var alreadyDayOff = allDayEvents.some(function(e) {
    return /🏖️|Day\s*Off|Vacation/i.test(e.getTitle());
  });

  if (!alreadyDayOff) {
    var dayOffTitle = PAUSE_DAY_OFF_TITLE;
    cal.createAllDayEvent(dayOffTitle, todayDate, {
      description: "Rest of today taken off via ⏸️ Pause Today action.\nZero schedule debt penalty applied."
    });
  }

  // Prune any remaining unstarted study blocks scheduled for today
  var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
  var remainingToday = cal.getEvents(now, dayEnd).filter(function(e) {
    if (e.isAllDayEvent()) return false;
    var t = e.getTitle() || "";
    return /^(?:📖\s*Pre-Read|🔁\s*Review|🎯\s*Deep Work|🫐\s*Catch-Up)/i.test(t);
  });

  var removedCount = 0;
  remainingToday.forEach(function(e) {
    try {
      e.deleteEvent();
      removedCount++;
    } catch(err) {}
  });

  // Refresh daily HUD to reflect Day Off
  if (typeof ensureDailyFatiguePlaceholders === "function") {
    try { ensureDailyFatiguePlaceholders(cal, 3); } catch(e) {}
  }

  return {
    status: "success",
    removedBlocksCount: removedCount,
    message: "Rest of today paused. Day Off registered (0 debt penalty). Removed " + removedCount + " remaining study blocks."
  };
}