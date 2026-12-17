/**
 * module2_generator.gs — Near-term study block generation engine
 * Features: Description Interface, Custom Duration Overrides (#Xm/#Xh), and Envelope Preservation.
 */

var TESTING_MODE = false;
var TEST_PREFIX = "[TEST-" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd") + "] ";
var NEAR_TERM_DAYS = 3;

/**
 * Satellite Lifecycle Management — the ONE job this function has.
 *
 * It was named `generateNearTermStudyBlocks`, which described a catch-all daily
 * generator and is what let its scope creep: daily HUD card rendering had been
 * folded in here, and the name gave no hint that the near-term pass is about
 * satellites. What it actually does is anchor 📖 Pre-Read before lectures,
 * anchor 🔁 Review after lecture clusters, slide them when a lecture moves, and
 * reap them when a class is cancelled.
 *
 * Renamed 2026-09-21. The old name is kept as an alias at the bottom of this
 * file, because callers in five other files reach for it inside a `typeof`
 * guard and a rename that silently unplugs them is worse than the name was.
 */
/* Runs inside one read snapshot (withReadSnapshot, assignment_state.js; P2-2b): its per-item readers cost memory
   lookups instead of a property round trip each. The body is _syncLectureSatellitesUnscoped. */
/* GIVES WAY TO A WAITING SAVE (S11b, 2026-11-11: live, a save sent 6 s into a rebalance waited ~12 s behind this
   sync). Inside an app call (or a giving-way replan around it) it checks sfShouldYield (assignment_state.js) between
   the lectures it reads, between the satellites it places and between the blocks it prunes, and stops there, lock
   released. Every placed satellite is its own session record as it is written and every prune stands on its own, so the
   next run reconciles from what is there and places the rest; the uid-map handshake is saved by that run. A time-driven
   run (the morning pipeline) never gives way. Returns { yielded: true } when it stopped. */
function _satShouldStop() { return typeof sfShouldYield === 'function' && sfShouldYield(); }
function syncLectureSatellites() {
  var run = function () {
    if (typeof withReadSnapshot !== 'function') return _syncLectureSatellitesUnscoped();
    return withReadSnapshot(function () { return _syncLectureSatellitesUnscoped(); });
  };
  var on = (typeof sfIsAppCall === 'function' && sfIsAppCall())
    || (typeof _SF_YIELD !== 'undefined' && !!(_SF_YIELD && _SF_YIELD.on));
  return (typeof sfYieldScope === 'function') ? sfYieldScope(on, run) : run();
}

function _syncLectureSatellitesUnscoped() {
  _resetPrepPolicyMemo();
  /* The nickname index is memoised for the run and would otherwise outlive a
     rename: a student who renames a course expects the next sync to show the new
     name, not the next cold start. Cleared here, beside the other per-run memo,
     because this is the function every satellite run enters through. */
  if (typeof resetCourseDisplayMemo === 'function') {
    try { resetCourseDisplayMemo(); } catch (e) {}
  }
  /* The near-term window as the settings define it. `NEAR_TERM_DAYS` declared
     above is the compiled-in default and stays, so the binding exists whatever
     loads first; this is the value the run actually uses. It was read as the
     bare global in three places in this function, so moving the window moved
     nothing. */
  var nearTermDays = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('NEAR_TERM_DAYS', (typeof NEAR_TERM_DAYS !== 'undefined' ? NEAR_TERM_DAYS : 3)) : 3;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    Logger.log("[GENERATOR] Could not obtain script lock. Skipping run.");
    return;
  }

  try {
    var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
    /* Daily HUD card rendering is NOT done here. `ensureDailyFatiguePlaceholders`
       used to sit on this line, which made the satellite placer a second owner
       of the daily HUD alongside the morning/evening pipeline. Two writers for
       one card means the last one to run decides what the day's card says, and
       which one that is depends on the order the pipeline happens to call them.
       The HUD belongs to the pipeline; this function places satellites. */
    var props = PropertiesService.getScriptProperties();

    var isSim = (typeof Clock !== "undefined" && Clock.isSimulation());
    var classUidMap = getUidMap({ sim: isSim });   // sharded per course (P2-4c)
    if (isSim && Object.keys(classUidMap).length === 0 && typeof getLecturesList === "function") {
      try {
        var autoLecs = getLecturesList(nearTermDays);
        autoLecs.forEach(function(l) {
          /* `"AI"` was the fallback here, which is the example course as a
             default: with `_extractCourseTag` absent every lecture in the
             simulation would be filed under one real course's name. 'General'
             is what `_extractCourseTag` itself answers when it cannot tell. */
          var courseTag = (typeof _extractCourseTag === "function") ? _extractCourseTag(l.rawTitle) : "General";
          classUidMap[(courseTag || "LEC") + ":" + l.id] = {
            eventId: l.id,
            start: new Date(l.startMs).toISOString(),
            end: new Date(l.endMs).toISOString(),
            courseTag: courseTag,
            summary: l.title
          };
        });
        saveUidMap(classUidMap, { sim: isSim });
      } catch (autoErr) {
        Logger.log("[GENERATOR] Error auto-populating classUidMap: " + autoErr);
      }
    }
    var blockMap = _loadSatelliteBlockMap();
    var seenKeysThisRun = {};
    var stats = {
      created: 0, repositioned: 0, lockedSkipped: 0, deletedStale: 0,
      repaired: 0, unplaceable: 0, errors: 0, skippedOutOfHorizon: 0
    };

    var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
    var horizonCutoff = new Date(now.getTime() + nearTermDays * 24 * 3600000);

    var eventCache = {};
    var uids = Object.keys(classUidMap);
    
    var sortedUids = uids.sort(function(a, b) {
       return new Date(classUidMap[a].start).getTime() - new Date(classUidMap[b].start).getTime();
    });

    for (var i = 0; i < sortedUids.length; i++) {
      if (_satShouldStop()) { Logger.log("[GENERATOR] Gave way to a waiting save before writing anything."); return { yielded: true }; }
      try {
        eventCache[sortedUids[i]] = calendar.getEventById(classUidMap[sortedUids[i]].eventId);
      } catch (e) {
        eventCache[sortedUids[i]] = null;
      }
    }

    sortedUids = sortedUids.filter(function (uid) { return !!eventCache[uid]; });

    var clusters = buildClusters(eventCache, sortedUids, horizonCutoff, stats);
    var clusterHoursByEventId = computeClusterHoursByEventId(clusters, eventCache);

    /* A PRE-READ OR REVIEW NAMED FOR ANOTHER COURSE (2026-09-27, production: after one lecture event was taken over
       by another course's, Prestanda's pre-read read "Pre-Read · MATRIS"). A future satellite whose title names a
       different course than its own key is removed here and placed again, correctly, just below. Only when the title
       names one of the student's other courses: a nickname or code for the same course is left alone. */
    var knownTags = {};
    Object.keys(classUidMap).forEach(function (u) { var t = String(u).split(':')[0]; if (t) knownTags[t.toUpperCase()] = true; });
    Object.keys(blockMap).forEach(function (bk) {
      var rec = blockMap[bk], own = String(bk).split(':')[1] || '';
      if (!rec || !rec.plannedStart || new Date(rec.plannedStart).getTime() < now.getTime() || !own) return;
      var liveTitle = rec.title || '';
      if (!liveTitle && rec.eventId) { try { var le = calendar.getEventById(rec.eventId); liveTitle = le ? (le.getTitle() || '') : ''; } catch (eLt) {} }
      var m = String(liveTitle).match(/·\s*([^·:]+?)\s*$/);
      var named = m ? m[1].trim().toUpperCase() : '';
      if (named && named !== own.toUpperCase() && knownTags[named]) _reapSatelliteBlock(bk, calendar, blockMap, stats);
    });

    var satStopped = false;
    clusters.forEach(function (cluster) {
      if (satStopped || (satStopped = _satShouldStop())) return;
      /* Which satellites exist is the table's question, not this caller's. */
      processSatellites(cluster, eventCache, calendar, blockMap, seenKeysThisRun, stats, clusterHoursByEventId);
    });
    if (satStopped || _satShouldStop()) {
      Logger.log("[GENERATOR] Gave way to a waiting save; the next run places the rest: " + JSON.stringify(stats));
      return { yielded: true, stats: stats };
    }

    /* A review owed for a lecture that has not happened yet is not owed (an earlier build recorded it the moment the
       review did not fit): it is taken back, and the catch-up planned for it goes with the next plan. */
    try {
      var smAll = (typeof getSessionMap === 'function') ? getSessionMap() : {};
      Object.keys(smAll).forEach(function (dk) {
        if (dk.indexOf('REVIEW_DEBT:') !== 0) return;
        var lec = classUidMap[dk.substring('REVIEW_DEBT:'.length)];
        if (lec && lec.end && new Date(lec.end).getTime() > now.getTime() && typeof removeSessionRecord === 'function') {
          removeSessionRecord(dk);
          stats.debtNotYetOwed = (stats.debtNotYetOwed || 0) + 1;
        }
      });
    } catch (eDebtSweep) { Logger.log("[GENERATOR] early review debt sweep skipped: " + eDebtSweep); }

    // Detect lecture overlaps with user events and other lectures (4-tier priority hierarchy)
    detectLectureOverlaps(calendar, eventCache, sortedUids, horizonCutoff, props);

    /* Built ONCE for the whole prune, not once per key: the vocabulary
       comes out of a script property, and this loop runs over every block
       in the map. `null` means "do not trust this", which is the safe
       answer for a loop that deletes. */
    var liveTags = _liveSatelliteTags();

    for (var key in blockMap) {
      if (_satShouldStop()) { Logger.log("[GENERATOR] Gave way to a waiting save during the prune."); return { yielded: true, stats: stats }; }
      var parentUid = _satelliteParentUid(key, classUidMap);
      var parentRecord = classUidMap[parentUid];
      var blockRecord = blockMap[key];
      var plannedStart = blockRecord && blockRecord.plannedStart ? new Date(blockRecord.plannedStart) : null;

      // Temporal Partition: Concluded/past study blocks are strictly immutable history (never delete)
      /* ...unless its lecture is gone and its EVENT stands in the future (2026-09-28, production: after the lecture
         takeover, a review planned for an earlier week's Matris lecture sat on Tuesday beside Tuesday's own review).
         What the student sees is the event; a block ahead of now with no lecture behind it is not history. */
      if (plannedStart && plannedStart.getTime() < now.getTime()) {
        var aheadOrphan = false;
        if (!parentRecord && blockRecord && blockRecord.eventId) {
          try {
            var sev = calendar.getEventById(blockRecord.eventId);
            if (sev && sev.getStartTime().getTime() >= now.getTime()) {
              var sevId = blockRecord.eventId, sevStart = sev.getStartTime();
              calendar.getEvents(new Date(sevStart.getTime() - 60000), new Date(sevStart.getTime() + 60000)).forEach(function (pe) { if (pe.getId() === sevId) aheadOrphan = true; });
            }
          } catch (eAhead) { aheadOrphan = false; }
        }
        if (!aheadOrphan) continue;
      }

      // Safe orphan pruning via two-phase handshake
      if (parentRecord && parentRecord.status === "CANCELLED") {
        // Consumer acknowledgment: signal to Module 1 compactor that cancellation was observed
        parentRecord.observedByModule2 = true;
        _reapSatelliteBlock(key, calendar, blockMap, stats);
      } else if (!parentRecord) {
        // Parent UID missing from map and block is in future: safe cleanup
        _reapSatelliteBlock(key, calendar, blockMap, stats);
      } else if (liveTags && !liveTags[String(key).split(':')[0]]) {
        /* The lecture is fine; the SATELLITE is gone. Deleting a declared
           satellite used to leave its blocks here for good -- the two
           branches above both ask about the parent, and the parent is
           healthy. A count multiplies the leftovers. */
        _reapSatelliteBlock(key, calendar, blockMap, stats);
      }
    }

    /* UNOWNED PRE-READS AND REVIEWS (2026-09-27, production: six app-made pre-reads/reviews on Monday and Tuesday that
       no record owned, left by the lecture takeover, doubling every lecture's). A future event in the window with a
       satellite title, written by the app, whose id no satellite record holds, is deleted. Past ones are history. */
    try {
      var ownedIds = {};
      Object.keys(blockMap).forEach(function (bk) { if (blockMap[bk] && blockMap[bk].eventId) ownedIds[blockMap[bk].eventId] = true; });
      calendar.getEvents(now, horizonCutoff).forEach(function (ev) {
        var t = ev.getTitle() || '';
        if (ev.isAllDayEvent() || ownedIds[ev.getId()] || !/^(?:📖\s*Pre-Read|🔁\s*Review)\s*·/.test(t)) return;
        if (typeof isAppOwnedEventTitle === 'function' && !isAppOwnedEventTitle(t)) return;
        try { ev.deleteEvent(); stats.deletedStale++; } catch (eDel) {}
      });
    } catch (eSweep) { Logger.log("[GENERATOR] unowned satellite sweep skipped: " + eSweep); }

    // Prune study blocks whose parent lecture ended >7 days ago
    var cutoff7d = new Date(now.getTime() - 7 * 24 * 3600000);
    for (var bKey in blockMap) {
      var pUid = _satelliteParentUid(bKey, classUidMap);
      var pInfo = classUidMap[pUid];
      if (pInfo && pInfo.start && new Date(pInfo.start) < cutoff7d) {
        delete blockMap[bKey];
        removeSessionRecord(bKey);
        stats.deletedStale++;
      }
    }

    // Persist classUidMap (handshake acknowledgment) under script lock. The satellite records are already persisted,
    // one session record per block, as they were written (STUDY_BLOCK_MAP is retired, P2-4a).
    saveUidMap(classUidMap, { sim: isSim });
    Logger.log("Near-term generation complete: " + JSON.stringify(stats));
  } finally {
    lock.releaseLock();
  }
}

/* Backward-compatibility alias for `syncLectureSatellites`.
   Assigned at load time, so every caller that still says
   `typeof generateNearTermStudyBlocks === 'function'` keeps resolving to the
   same function it always did. Apps Script gives every file one global scope,
   so this is visible to the other files exactly as the declaration was. */
var generateNearTermStudyBlocks = syncLectureSatellites;

/**
 * Immediate / Near-Term Post-Lecture Review Sweep (Tier 2 Engine)
 * Designed for snappiness (<500ms):
 * Only processes lectures that finished recently (e.g. within [now - 90m, now + 15m])
 * or are in progress today.
 *
 * 1. Checks lecture description for fresh in-class annotations ([EX] / [READ]).
 * 2. Creates missing review blocks or updates existing ones with newly assigned tasks/durations.
 * 3. Never touches pre-reads, future days, or unrelated calendar blocks (zero thrash).
 *
 * @param {Object} [opts]
 * @param {number} [opts.lookbackMinutes=90] - How far back to look for ended lectures
 * @param {number} [opts.lookaheadMinutes=15] - How far ahead to look for currently ending lectures
 * @param {Date} [opts.now] - Simulated 'now' for testing or manual invocation
 * @returns {Object} stats
 */
function generateRecentLectureReviewBlocks(opts) {
  opts = opts || {};
  _resetPrepPolicyMemo();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    Logger.log("[QUICK-REVIEW-SWEEP] Could not obtain script lock. Skipping run.");
    return { skippedLock: true };
  }

  try {
    var now = opts.now || new Date();
    var lookbackMin = opts.lookbackMinutes !== undefined ? opts.lookbackMinutes : 90;
    var lookaheadMin = opts.lookaheadMinutes !== undefined ? opts.lookaheadMinutes : 15;

    var windowStart = new Date(now.getTime() - lookbackMin * 60000);
    var windowEnd = new Date(now.getTime() + lookaheadMin * 60000);

    var calendar = CalendarApp.getDefaultCalendar();
    var props = PropertiesService.getScriptProperties();

    var classUidMap = getUidMap();
    var blockMap = _loadSatelliteBlockMap();
    var seenKeysThisRun = {};
    var stats = {
      created: 0, repositioned: 0, lockedSkipped: 0, deletedStale: 0,
      repaired: 0, unplaceable: 0, errors: 0
    };

    var recentUids = Object.keys(classUidMap).filter(function(uid) {
      var item = classUidMap[uid];
      if (!item || !item.end || !item.start) return false;
      var evEnd = new Date(item.end);
      var evStart = new Date(item.start);
      return (evEnd >= windowStart && evEnd <= windowEnd) || (evStart <= now && evEnd >= now);
    });

    if (recentUids.length === 0) {
      Logger.log("[QUICK-REVIEW-SWEEP] No recent or ending lectures found within [" +
                 lookbackMin + "m ago to +" + lookaheadMin + "m ahead].");
      return stats;
    }

    var eventCache = {};
    for (var i = 0; i < recentUids.length; i++) {
      try {
        eventCache[recentUids[i]] = calendar.getEventById(classUidMap[recentUids[i]].eventId);
      } catch (e) {
        eventCache[recentUids[i]] = null;
      }
    }

    var validRecentUids = recentUids.filter(function(uid) { return !!eventCache[uid]; });
    if (validRecentUids.length === 0) return stats;

    validRecentUids.sort(function(a, b) {
      return eventCache[a].getStartTime().getTime() - eventCache[b].getStartTime().getTime();
    });

    var clusters = buildClusters(eventCache, validRecentUids, null, stats);
    var clusterHoursByEventId = computeClusterHoursByEventId(clusters, eventCache);

    clusters.forEach(function (cluster) {
      processSatellites(cluster, eventCache, calendar, blockMap, seenKeysThisRun, stats, clusterHoursByEventId);
    });

    Logger.log("[QUICK-REVIEW-SWEEP] Complete: " + JSON.stringify(stats));
    return stats;
  } finally {
    lock.releaseLock();
  }
}


function _hasSkipTag(desc, tagPattern) {
  if (!desc) return false;
  var lines = desc.split('\n');
  return lines.some(function(line) {
    var trimmed = line.trim();
    if (trimmed.indexOf('💡') === 0) return false; // Ignore footer micro-manual
    return tagPattern.test(trimmed);
  });
}

/* ─────────────────────────────────────────────────────────────────────────────
   THE SATELLITE KINDS.

   A "satellite" is a preparation block that hangs off a teaching event: one
   sits before the lecture, one after. Until this table existed each was its
   own function -- `processPrereadChain` and `processReviewChain`, 180 and 205
   lines -- and the two were the same program twice. The same category gate,
   the same skip tag, the same day-off scan, the same collision choice, the
   same stale-block reap, the same policy resolution, the same length decision,
   the same shape account, the same emit. Five things actually differed: which
   way the chain grows, what its gap is made of, which tasks it carries, what
   it is called, and whether an unplaced one becomes debt. Four are data.

   WHICH IS WHY THIS IS A TABLE. "A list exists in two places and only one is
   live" is a defect class this file keeps producing, and the day-off rule was
   in two places with nothing holding them equal -- a fix to one was a coin
   toss away from being a bug in the other. A third satellite (a lab prep, a
   problem-set pass, whatever a student invents next) was a 200-line copy. It
   is now one row.

   THE GATE IS ALREADY USER DATA, which is what `kind` buys. Whether a pre-read
   exists is not a code decision: `classifyAcademicEvent` answers with a record
   from the user's own event-type table, and that record carries `hasPreread` /
   `hasReview`. So this table says what a satellite IS; the event-type table
   says whether THIS lecture gets one. The flag is read off the kind's own name
   (`has` + Kind), so a new kind needs a flag on a type record and no new
   branch here.

   ADDING A KIND is one row. `direction` is the only structural choice: a
   'before' satellite walks leftwards from the lecture and an 'after' one walks
   rightwards from the cluster, and that single word drives the anchor, the
   ideal time, the placer's bound and which edge of a placed block becomes the
   next anchor.
   ───────────────────────────────────────────────────────────────────────────── */
/* The lecture's owed-material record. The generator's own records are keyed by the TimeEdit uid, the app's
   (mark_lecture: missed or skipped) by the calendar event id: both are asked, or a lecture marked in the app kept
   its review. */
function _lectureDebtRecordFor(uid, ev) {
  var sm = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  var id = null;
  try { id = ev && typeof ev.getId === 'function' ? ev.getId() : null; } catch (e) { id = null; }
  return sm['LECTURE_DEBT:' + uid] || (id ? sm['LECTURE_DEBT:' + id] : null) || null;
}

/* S06: a self-taught course's lecture (course policy lectureMode 'self', and not one the student said they go to)
   carries no pre-read or review: the study app teaches that content. */
function _selfTaughtWhy(c) {
  var id = null;
  try { id = c.ev && typeof c.ev.getId === 'function' ? c.ev.getId() : null; } catch (e) { id = null; }
  return (typeof lectureSelfTaught === 'function' && c.course && lectureSelfTaught(c.course, id)) ? 'the course is self-taught' : null;
}

var SATELLITE_KINDS = [
  {
    kind: 'preread',
    label: '📖 Pre-Read',
    logTag: 'PREREAD',
    errLabel: 'pre-read',
    noun: 'pre-read',
    chainKind: 'preread_chain',
    skipTag: /#skip-preread/i,
    tasksFrom: 'readings',
    direction: 'before',
    /* Which end of the teaching event the day's fatigue is read at. */
    fatigueAt: 'start',
    /* Null: a pre-read that could not be placed is not recorded as debt. A
       review that could not be placed is, and always was. */
    debtKeyPrefix: null,
    /* A lecture the student chose to skip gets no pre-read (mark_lecture 'skipped'). A lecture merely missed
       keeps its pre-read: it is still worth reading before the catch-up. */
    suppress: function (c) {
      var selfWhy = _selfTaughtWhy(c);
      if (selfWhy) return selfWhy;
      var rec = _lectureDebtRecordFor(c.uid, c.ev);
      return (rec && rec.skipped) ? 'the student is skipping this lecture' : null;
    },
    gap: function (c) {
      var policy = c.policy;
      var detailed = (typeof computeChainGapMinDetailed === 'function')
        ? (c.isAnchor
            ? computeChainGapMinDetailed('lecture', 'studyblock', policy)
            : computeChainGapMinDetailed('studyblock', 'studyblock', policy))
        : null;
      var gapMin = detailed ? detailed.gapMin
        : (c.isAnchor
            ? computeChainGapMin('lecture', 'studyblock', policy)
            : computeChainGapMin('studyblock', 'studyblock', policy));
      return {
        gapMin: gapMin,
        gapInfo: detailed || { gapMin: gapMin, source: 'inter_block_rule' },
        anchorKind: c.isAnchor ? 'lecture' : 'preread',
        anchorTitle: c.isAnchor ? c.bareTitle : null,
        reason: c.isAnchor
          ? 'Placed ' + gapMin + 'm before lecture start'
          : 'Placed ' + gapMin + 'm before next pre-read in chain'
      };
    }
  },
  {
    kind: 'review',
    label: '🔁 Review',
    logTag: 'REVIEW',
    errLabel: 'review',
    noun: 'review',
    chainKind: 'review_chain',
    skipTag: /#skip-review/i,
    tasksFrom: 'exercises',
    direction: 'after',
    fatigueAt: 'end',
    debtKeyPrefix: 'REVIEW_DEBT:',
    suppress: function (c) {
      var selfWhy = _selfTaughtWhy(c);
      if (selfWhy) return selfWhy;
      /* Item 3.2: if missed-lecture debt is already recorded for this lecture,
         a review on top of it would be the same minutes counted twice. */
      var rec = _lectureDebtRecordFor(c.uid, c.ev);
      if (!rec) return null;
      return rec.skipped ? 'the student is skipping this lecture' : 'debt already recorded for this missed lecture';
    },
    gap: function (c) {
      /* On the iteration that closes the chain `c.ev` IS the last member -- the
         loop runs from the last member down -- so `c.policy` is the resolved
         policy of the event this gap follows, which is exactly what
         POST_BUFFER_MIN floors. Left unset the floor is 0 and `getEventProfile`
         answers the band, as it always did. */
      var floorMin = (c.policy && typeof c.policy.POST_BUFFER_MIN === 'number')
        ? c.policy.POST_BUFFER_MIN : null;
      var gapMin = c.isAnchor
        ? getEventProfile(c.clusterLastEv, {
            precedingClusterHours: c.clusterHours,
            postBufferMin: floorMin
          }).postBufferMin
        : computeChainGapMin('studyblock', 'studyblock');
      /* The decompression buffer is the one gap in the engine that is neither a
         setting nor a fixed rhythm -- it is earned by how long the teaching
         block ran -- so it is named as its own source rather than being passed
         off as one of the two the chain helper knows about. */
      var gapInfo = c.isAnchor
        ? { gapMin: gapMin, source: 'cluster_buffer' }
        : ((typeof computeChainGapMinDetailed === 'function')
            ? computeChainGapMinDetailed('studyblock', 'studyblock')
            : { gapMin: gapMin, source: 'inter_block_rule' });
      return {
        gapMin: gapMin,
        gapInfo: gapInfo,
        anchorKind: c.isAnchor ? 'cluster' : 'review',
        anchorTitle: null,
        clusterHours: c.isAnchor ? c.clusterHours : null,
        reason: c.isAnchor
          ? 'Placed ' + gapMin + 'm after lecture cluster (decompression buffer based on '
            + c.clusterHours + 'h cluster)'
          : 'Placed ' + gapMin + 'm after next review in chain'
      };
    }
  }
];

/** The event-type flag that says whether a type carries this satellite.
 *  Derived from `kind`, so a new kind is a new row and a new flag on a type
 *  record -- never a new branch in the loop below. */
/* ── STUDENT-DECLARED SATELLITES ─────────────────────────────────────────────
   The table above says what a satellite IS, one row per kind. This is the layer
   that lets a student add a row without a deploy: a declared row is DATA, it
   names a built-in it BEHAVES like, and it inherits everything structural from
   it. See the patch note in the commit for the three safety properties.
   ───────────────────────────────────────────────────────────────────────── */

var SATELLITE_KINDS_DECLARED_PROP = "SATELLITE_KINDS_DECLARED";

/** A kind id a declared row may use: lower-case letters and digits only.
 *  The id becomes a script-property-safe token, a calendar title tag, a chain
 *  key and (by default) a flag name, so it has to survive all four. A row whose
 *  id cannot is dropped rather than rewritten into one that can. */
function _normaliseSatelliteKind(raw) {
  var s = String(raw == null ? '' : raw).toLowerCase().replace(/[^a-z0-9]/g, '');
  return s || null;
}

/** The built-in row a declared kind behaves like, or null. */
function _satelliteTemplate(name) {
  for (var i = 0; i < SATELLITE_KINDS.length; i++) {
    if (SATELLITE_KINDS[i].kind === name) return SATELLITE_KINDS[i];
  }
  return null;
}

/** The ceiling on copies, through the bridge the other cross-file constants
 *  use: rules.js holds the number and the registry row that documents it,
 *  and this file still answers when that file was never loaded. */
function _satelliteMaxCopies() {
  return (typeof SATELLITE_MAX_COPIES === 'number' && SATELLITE_MAX_COPIES > 0)
    ? SATELLITE_MAX_COPIES : 4;
}

/** How many copies one teaching event carries.
 *
 *  A count is a number a student typed, so it can arrive as a string, as
 *  nothing, or as ninety-nine. Absent means one, which is what every row
 *  written before this field existed means. A number outside
 *  1.._satelliteMaxCopies() answers null and is REFUSED with the range rather
 *  than clamped in silence, because a clamped row is a satellite the student
 *  asked for and did not get, with nothing anywhere to say so. */
function _satelliteCopyCount(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 1;
  var n = parseInt(String(raw).trim(), 10);
  if (isNaN(n) || n < 1 || n > _satelliteMaxCopies()) return null;
  return n;
}

/** One stored row, resolved against its template, or null if it cannot be.
 *
 *  Null is the answer for anything ambiguous: a row with no template has no
 *  direction and no gap rule, and a row with no label has no name to show and
 *  nothing to match on. Guessing either would place study time the student
 *  never chose, which is worse than not placing it. */
function resolveDeclaredSatellite(row) {
  if (!row || typeof row !== 'object') return null;
  var kind = _normaliseSatelliteKind(row.kind);
  if (!kind) return null;
  /* A declaration may not claim a built-in's id: the two would collide in the
     chain key, the calendar tag and the flag, and the built-in would win the
     lookup while losing the id. */
  if (_satelliteTemplate(kind)) return null;
  var base = _satelliteTemplate(row.behavesLike);
  if (!base) return null;
  var label = String(row.label == null ? '' : row.label).trim();
  if (!label) return null;
  /* Read before the copy is built, so a row asking for a count this build
     will not honour is refused rather than quietly given a different one. */
  var count = _satelliteCopyCount(row.count);
  if (count === null) return null;

  var out = {};
  for (var k in base) {
    if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
  }
  out.kind = kind;
  out.label = (row.icon ? String(row.icon).trim() + ' ' : '') + label;
  out.noun = label.toLowerCase();
  out.errLabel = out.noun;
  out.logTag = kind.toUpperCase();
  out.chainKind = kind + '_chain';
  /* Whatever the student typed, taken literally: every regex metacharacter is
     escaped, so "C++ prep" matches the string and not a repetition. */
  var m = String(row.match == null ? '' : row.match).trim() || label;
  out.match = new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  out.skipTag = new RegExp('#skip-' + kind, 'i');
  out.declared = true;
  out.behavesLike = base.kind;
  out.count = count;
  /* Null means "gate on the template's flag", which is the default and what a
     student almost always means. A name opts into a flag of its own. */
  out.gate = row.gate ? _normaliseSatelliteKind(row.gate) : null;
  return out;
}

/** Persist the declarations, whole-list. Returns a verdict rather than
 *  throwing, because the one thing the screen must not do is show a satellite
 *  as saved when the write failed. */
function writeDeclaredSatellites(rows) {
  if (typeof PropertiesService === 'undefined' || !PropertiesService.getScriptProperties) {
    return { ok: false, message: 'this build cannot store settings' };
  }
  try {
    PropertiesService.getScriptProperties().setProperty(
      SATELLITE_KINDS_DECLARED_PROP, JSON.stringify({ kinds: rows || [] }));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: String(e && e.message ? e.message : e) };
  }
}

/** Why a row could not be resolved, in the terms of the field to change.
 *
 *  `resolveDeclaredSatellite` answers null for four different reasons, and
 *  "could not save" is not something a student can act on. This names which. */
function _declaredSatelliteRefusal(raw) {
  if (!raw || typeof raw !== 'object') {
    return 'A satellite declaration is required.';
  }
  var label = String(raw.label == null ? '' : raw.label).trim();
  if (!label) return 'The satellite needs a name.';
  var kind = _normaliseSatelliteKind(raw.kind || label);
  if (!kind) {
    return 'A name made of letters and digits is needed: "' + label + '" has none.';
  }
  if (_satelliteTemplate(kind)) {
    return '"' + kind + '" is already a kind this build ships, so it cannot be declared again.';
  }
  var behavesLike = String(raw.behavesLike == null ? '' : raw.behavesLike).trim();
  if (!behavesLike) {
    return 'Choose what it behaves like: a pre-read runs before the lecture, a review after it.';
  }
  if (!_satelliteTemplate(behavesLike)) {
    return '"' + behavesLike + '" is not a kind this build knows, so there is nothing to behave like.';
  }
  if (_satelliteCopyCount(raw.count) === null) {
    return 'Copies must be a whole number from 1 to ' + _satelliteMaxCopies() + '.';
  }
  return 'That satellite could not be saved.';
}

/** Add a declaration, or replace the one with the same kind. Returns the stored
 *  rows so the caller can hand the screen the list it now has. */
function upsertDeclaredSatellite(raw) {
  var resolved = resolveDeclaredSatellite(raw);
  if (!resolved) return { ok: false, message: _declaredSatelliteRefusal(raw) };
  var rows = declaredSatelliteRows().slice();
  var kept = [];
  for (var i = 0; i < rows.length; i++) {
    var k = _normaliseSatelliteKind(rows[i] && rows[i].kind);
    if (k === resolved.kind) continue;          // replaced, not duplicated
    kept.push(rows[i]);
  }
  kept.push({
    kind: resolved.kind,
    label: String(raw.label).trim(),
    icon: raw.icon ? String(raw.icon).trim() : '',
    behavesLike: resolved.behavesLike,
    match: raw.match ? String(raw.match).trim() : '',
    gate: resolved.gate || '',
    count: resolved.count
  });
  var written = writeDeclaredSatellites(kept);
  if (!written.ok) return { ok: false, message: 'Could not save: ' + written.message };
  return { ok: true, kind: resolved.kind, rows: kept };
}

/** Remove a declaration by kind. Removing one that is not there is a success:
 *  the caller asked for it to be gone and it is. */
function removeDeclaredSatellite(kind) {
  var want = _normaliseSatelliteKind(kind);
  if (!want) return { ok: false, message: 'A satellite id is required.' };
  var rows = declaredSatelliteRows();
  var kept = [];
  for (var i = 0; i < rows.length; i++) {
    var k = _normaliseSatelliteKind(rows[i] && rows[i].kind);
    if (k === want) continue;
    kept.push(rows[i]);
  }
  var written = writeDeclaredSatellites(kept);
  if (!written.ok) return { ok: false, message: 'Could not save: ' + written.message };
  return { ok: true, rows: kept };
}

function _readDeclaredSatellites() {
  try {
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      var raw = PropertiesService.getScriptProperties()
        .getProperty(SATELLITE_KINDS_DECLARED_PROP);
      if (raw) return JSON.parse(raw);
    }
  } catch (e) {}
  return null;
}

/** The stored rows exactly as the student wrote them -- for the editor, which
 *  must be able to SHOW a row it cannot resolve rather than hide it. */
function declaredSatelliteRows() {
  var stored = _readDeclaredSatellites();
  var rows = (stored && stored.kinds) || [];
  /* `{kinds: [...]}` is the shape; a bare array is accepted because it is what
     a person writes by hand the first time. */
  if (Array.isArray(stored)) rows = stored;
  return Array.isArray(rows) ? rows : [];
}

/** Every declared kind, resolved. Unresolvable rows are skipped here and shown
 *  by the editor, so a broken declaration is visible without being obeyed. */
function declaredSatelliteKinds() {
  var rows = declaredSatelliteRows();
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var r = resolveDeclaredSatellite(rows[i]);
    if (r) out.push(r);
  }
  return out;
}

/** The built-in kinds, then the declared ones. The single list every reader
 *  uses: the chain loop, the title reader and the published vocabulary. */
function allSatelliteKinds() {
  var out = SATELLITE_KINDS.slice();
  var extra = declaredSatelliteKinds();
  for (var i = 0; i < extra.length; i++) out.push(extra[i]);
  return out;
}

/** The per-type flag that gates this satellite.
 *
 *  A built-in asks its own (`has<Kind>`). A declared kind asks its TEMPLATE's,
 *  because "put my lab prep where my pre-reads go" is a decision the student
 *  already recorded on the event-type records, and writing a second flag onto
 *  them would give the same intent two homes that can disagree. */
function _satelliteGateFlag(spec) {
  if (spec.gate) return spec.gate;
  if (spec.declared) return _satelliteFlag({ kind: spec.behavesLike });
  return _satelliteFlag(spec);
}

function _satelliteFlag(spec) {
  return 'has' + spec.kind.charAt(0).toUpperCase() + spec.kind.slice(1);
}

/** The category a kind assumes when `classifyAcademicEvent` is not in scope.
 *  The bands are the ones the two functions used to hardcode inline; they are
 *  stated per kind rather than per function so a third kind gets them too. */
function _satelliteFallbackCategory(spec) {
  var cat = {};
  cat[_satelliteGateFlag(spec)] = true;
  cat[spec.kind + 'MinMin'] = 20;
  cat[spec.kind + 'MaxMin'] = 30;
  return cat;
}

/** Which satellite kind wrote this calendar title, or null.
 *
 *  The day stream asks this question, and it used to answer it with its own
 *  hand-copied regex -- `/Pre-Read|Review/i` for "is this a satellite", then a
 *  ternary naming both ids for "which one". That is `SATELLITE_KINDS` stated a
 *  second time, two files away from the table, and the table's doc block above
 *  promises "ADDING A KIND is one row". Against a copy it was one row plus a
 *  silent omission: a third kind would arrive with a label the stream had never
 *  heard of, and every block it wrote would be filed as an ordinary study block.
 *
 *  The block title BEGINS with the kind's own `label` -- `formatStudyTitle`
 *  builds it from `spec.label` -- so the label is the thing to match, and it is
 *  read from the table here instead of being restated. A kind added tomorrow is
 *  visible to this function the moment its row exists.
 *
 *  Matching is a case-insensitive substring on the label's word part, which is
 *  what the old regex did for both shipped kinds: a label of "Pre-Read" still
 *  matches `Pre-Read` wherever it sits in the title, so no block that was a
 *  satellite before stops being one. The leading pictograph is dropped because a
 *  title written before the emoji existed, or stripped of it on the way through
 *  some other reader, still names its kind. */
function getSatelliteKindForTitle(title) {
  if (!title || typeof title !== 'string') return null;
  var clean = title.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, '');
  /* The two shipped loops run FIRST and are unchanged, so no title that named a
     built-in kind yesterday names a different one today whatever a student
     declares. A declared matcher is consulted only after every built-in has
     declined -- an overlap costs the declared kind its block and never costs a
     built-in its identity. */
  for (var i = 0; i < SATELLITE_KINDS.length; i++) {
    if (clean.indexOf(SATELLITE_KINDS[i].label) !== -1) return SATELLITE_KINDS[i].kind;
  }
  for (var j = 0; j < SATELLITE_KINDS.length; j++) {
    var word = SATELLITE_KINDS[j].label.replace(/^[^A-Za-z0-9]+/, '');
    if (word && clean.toLowerCase().indexOf(word.toLowerCase()) !== -1) {
      return SATELLITE_KINDS[j].kind;
    }
  }
  var declared = declaredSatelliteKinds();
  for (var d = 0; d < declared.length; d++) {
    if (declared[d].match && declared[d].match.test(clean)) return declared[d].kind;
  }
  return null;
}

function getSatelliteKind(kind) {
  var kinds = allSatelliteKinds();
  for (var i = 0; i < kinds.length; i++) {
    if (kinds[i].kind === kind) return kinds[i];
  }
  return null;
}

/** Is this teaching event on a Day Off?
 *
 *  A Day Off is an all-day event with a blocking title. The five prefixes that
 *  are the app's own bookkeeping -- the plan, the energy meter, the debt line,
 *  an alert, a session counter -- are not Days Off, and neither is the
 *  "🏖️ Today: Day Off" banner the app writes to explain itself. */
function _isDayOffFor(calendar, start) {
  var dayStart = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0);
  var dayEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 59);
  var allDay = calendar.getEvents(dayStart, dayEnd).filter(function (e) { return e.isAllDayEvent(); });
  return allDay.some(function (e) {
    var t = (e.getTitle() || '').replace(/^\[TEST-[^\]]+\]\s*/i, '');
    if (/^(?:📋|🔋|🍌\s*Debt:|🚨|📝\s*\d+\s*session)/i.test(t)) return false;
    if (/^🏖️\s*(?:Today|Tomorrow|[A-Za-z]+):\s*Day\s*Off/i.test(t)) return false;
    return (typeof BLOCKING_ALLDAY_TITLE_PATTERN !== 'undefined') && BLOCKING_ALLDAY_TITLE_PATTERN.test(t);
  });
}

/** Was this teaching event the one the student did NOT choose?
 *
 *  The choice is stored per date+time and per date, and the pending-conflict map
 *  is the second place it can be. "none", "skip_both" and "both_skipped" all
 *  mean no lecture; a chosen course name that is not this one means this one was
 *  dropped. */
function _satelliteCollisionSkipped(ev, course, spec) {
  var start = ev.getStartTime();
  var dateStr = Utilities.formatDate(start, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var timeStr = Utilities.formatDate(start, Session.getScriptTimeZone(), 'HH:mm');
  var props = (typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null;
  var choice = props ? (props.getProperty('LECTURE_CHOICE_' + dateStr + '_' + timeStr)
                        || props.getProperty('LECTURE_CHOICE_' + dateStr)) : null;
  if (!choice && props) {
    var conflicts = JSON.parse(props.getProperty('PENDING_LECTURE_CONFLICTS') || '{}');
    for (var ck in conflicts) {
      if (conflicts[ck] && conflicts[ck].date === dateStr && conflicts[ck].chosen) {
        choice = conflicts[ck].chosen;
        break;
      }
    }
  }
  if (!choice) return false;
  var clean = choice.trim().toLowerCase();
  var dropped = (clean === 'none' || clean === 'skip_both' || clean === 'both_skipped'
    || (course && course.toLowerCase() !== clean));
  if (dropped) {
    Logger.log('[' + spec.logTag + '] Skipping ' + spec.noun + ' for unselected lecture: ' + ev.getTitle());
  }
  return dropped;
}

/** Every log tag a satellite may legitimately carry, or null.
 *
 *  Every key in the block map is `LOG_TAG:uid[:n]`, written by
 *  `processSatelliteChain`, so the tag before the first colon names the
 *  satellite that owns the block. A tag that is not in
 *  `allSatelliteKinds()` belongs to a satellite the student has deleted:
 *  no chain can produce that key again, so the block is unreachable and no
 *  pass will ever move it, resize it or clean it up.
 *
 *  IT DECIDES A DELETION, SO IT FAILS SAFE. `null` means the vocabulary
 *  cannot be trusted and NOTHING may be reaped. That is the answer when a
 *  read throws and when the vocabulary is empty or missing a built-in.
 *
 *  THE DECLARED ROWS ARE READ HERE, NOT THROUGH `_readDeclaredSatellites`.
 *  That reader swallows a failed property read and returns the same `null`
 *  it returns for a student who has declared nothing -- so a transient
 *  failure would produce a COMPLETE-LOOKING vocabulary of built-ins only,
 *  and every block of every live declared satellite would be reaped as an
 *  orphan. "I could not read it" and "there is nothing there" are not the
 *  same fact, and only one of them may delete.
 *
 *  The set is built ONCE per run rather than once per key: the vocabulary
 *  comes out of a script property and the prune loop runs over every block
 *  in the map. */
function _liveSatelliteTags() {
  try {
    var payload = PropertiesService.getScriptProperties()
      .getProperty(SATELLITE_KINDS_DECLARED_PROP);
    /* Well-formed-ness matters as much as availability: a corrupt payload
       resolves to no declared kinds, which would look like a deletion. */
    if (payload) JSON.parse(payload);
  } catch (e) { return null; }
  var kinds;
  try { kinds = allSatelliteKinds(); } catch (e) { return null; }
  if (!kinds || !kinds.length) return null;
  var live = {}, i;
  for (i = 0; i < kinds.length; i++) live[kinds[i].logTag] = true;
  var builtins = (typeof SATELLITE_KINDS !== 'undefined') ? SATELLITE_KINDS : [];
  for (i = 0; i < builtins.length; i++) {
    if (!live[builtins[i].logTag]) return null;
  }
  return live;
}

/** A satellite that must not exist but does: delete the block, forget it, and
 *  count it. Four gates lead here -- the type does not carry this satellite,
 *  the student tagged the event to skip it, the lecture lost a collision, or
 *  missed-lecture debt already covers it -- and the cleanup is the same for all
 *  four, which is why it is written once. */
function _reapSatelliteBlock(key, calendar, blockMap, stats) {
  if (!blockMap[key]) return false;
  try {
    var oldEv = calendar.getEventById(blockMap[key].eventId);
    if (oldEv) oldEv.deleteEvent();
  } catch (e) {}
  delete blockMap[key];
  if (typeof removeSessionRecord === 'function') removeSessionRecord(key);
  if (stats) stats.deletedStale++;
  return true;
}

/** Every satellite pass this build knows about, run over one teaching cluster. */
function processSatellites(cluster, eventCache, calendar, blockMap, seenKeysThisRun, stats, clusterHoursByEventId) {
  /* A declared kind reaches the chain here, through the same loop, with no
     branch of its own -- which is the whole claim. */
  var kinds = allSatelliteKinds();
  for (var i = 0; i < kinds.length; i++) {
    var spec = kinds[i];
    /* A declared satellite may ask for more than one copy -- two pre-reads
       before one long lecture, say. Each copy is its own pass over the whole
       chain with its own key, so every gate above, the debt path and the
       stale-block reaper apply to it unchanged. What places the copies apart
       is the placer and not a second loop here: the copy-0 block is a
       calendar event by the time copy 1 asks for a slot, so
       `getBusyWindows` hands copy 1 the nearest free time instead of the same
       one, honouring the same break it honours between two study blocks.
       A built-in kind has no count and is untouched. */
    var copies = spec.declared ? (spec.count || 1) : 1;
    for (var c = 0; c < copies; c++) {
      if (_satShouldStop()) return;   // a save is waiting (S11b): the next run places this one
      processSatelliteChain(spec, cluster, eventCache, calendar, blockMap,
                            seenKeysThisRun, stats, clusterHoursByEventId, c);
    }
  }
}

/**
 * One satellite kind, over one cluster.
 *
 * The loop runs from the LAST member of the cluster down to the first, in both
 * directions, because that is the order that lets each placed block become the
 * anchor for the next one: a 'before' chain grows leftwards off the lecture and
 * an 'after' chain grows rightwards off the cluster, and walking backwards
 * means the anchor is always already known.
 */
/* THE BLOCK-KEY FORMAT, IN BOTH DIRECTIONS AND IN ONE PLACE.
   A satellite block's key is `LOG_TAG:uid`, and `uid` is a key of
   `classUidMap`, which is itself `courseTag + ':' + eventId`. So a real
   key reads `PREREAD:AI:blk1`. A satellite carrying more than one copy
   numbers every copy after the first (`LOG_TAG:uid:2`), because the key is
   the only thing that tells two blocks of the same satellite apart.
   `_satelliteBlockKey` writes that; `_satelliteParentUid` takes it apart.
   They are a pair: the format grew a segment once, only the builder was
   told, and the orphan prune in `generateNearTermStudyBlocks` deleted the
   copies in the same pass that placed them. Change one, change the other. */
/* The course a satellite belongs to: the namespace of its lecture's uid ("DD1310:D-1" -> DD1310) when that is an
   enrolled course, else what the lecture's title names, else General. (P2-4a) */
function _satelliteCourseTag(uid, ev) {
  var ns = String(uid || '').indexOf(':') > 0 ? String(uid).split(':')[0] : '';
  if (ns && typeof isEnrolledCourseTag === 'function' && isEnrolledCourseTag(ns)) return ns;
  var fromTitle = (typeof _extractCourseTag === 'function' && ev) ? _extractCourseTag(ev.getTitle()) : 'General';
  return fromTitle || 'General';
}

/* The generator's working map: a VIEW over the session records marked satellite:true. (P2-4a)
   It used to be STUDY_BLOCK_MAP, a second copy of these records in ONE property (9 KB, about a dozen blocks), written
   beside the real shard and drifting from it: the generator merged its stale copy back over the shard, which could
   revert a reflection written in between. Every mutation already updates the session record
   (upsertSessionRecord / removeSessionRecord), so the view needs no save of its own. Selected by the MARKER, never by
   key shape: "OVERDUE:ev-x" looks like "PREREAD:uid", and the reaper deletes what this returns. */
function _loadSatelliteBlockMap() {
  var sm = (typeof getSessionMap === 'function') ? getSessionMap() : {};
  var view = {};
  Object.keys(sm).forEach(function (k) { if (sm[k] && sm[k].satellite === true) view[k] = sm[k]; });
  return view;
}

function _satelliteBlockKey(logTag, uid, copyIndex) {
  /* Copy 0 keeps the unnumbered key this build has always used, so raising
     a satellite's count REUSES the block already in the calendar instead
     of orphaning it and writing a second one beside it. `copyIndex` is
     undefined for the direct callers of the chain, and `undefined > 0` is
     false, so they get the key they always got. */
  return (copyIndex > 0) ? logTag + ':' + uid + ':' + copyIndex
                         : logTag + ':' + uid;
}

/* The parent uid a stored block key was built from.
   The second step is not a blind strip: it is only taken when the uid as
   written is NOT a lecture we know, which is exactly the numbered-copy
   case. An event id that genuinely ends in `:123` therefore resolves on
   the first try and is never shortened. A key whose parent is genuinely
   gone fails both tries and is reported as an orphan, which is what the
   two callers are asking about. */
function _satelliteParentUid(key, classUidMap) {
  var uid = String(key).replace(/^[A-Z]+:/, '');
  if (!classUidMap || classUidMap[uid]) return uid;
  var base = uid.replace(/:\d+$/, '');
  if (base !== uid && classUidMap[base]) return base;
  return uid;
}

function processSatelliteChain(spec, cluster, eventCache, calendar, blockMap, seenKeysThisRun, stats, clusterHoursByEventId, copyIndex) {
  var clusterLastEv = eventCache[cluster[cluster.length - 1]];
  var clusterHours = clusterHoursByEventId[clusterLastEv.getId()] || 0;
  /* The anchor is the edge of the cluster the chain hangs from and moves away
     from: a 'before' satellite ends where the first lecture begins, an 'after'
     one begins where the last lecture ends. */
  var chainAnchor = (spec.direction === 'before')
    ? eventCache[cluster[0]].getStartTime()
    : clusterLastEv.getEndTime();
  var chainBroken = false;

  for (var pi = cluster.length - 1; pi >= 0; pi--) {
    var uid = cluster[pi];
    var ev = eventCache[uid];
    try {
      /* The format and the reason copy 0 is unnumbered both live with
         `_satelliteBlockKey`, which is the only writer of this key. */
      var key = _satelliteBlockKey(spec.logTag, uid, copyIndex);

      // Academic category gating: does this event type carry this satellite?
      var cat = (typeof classifyAcademicEvent === 'function')
        ? classifyAcademicEvent(ev.getTitle()) : _satelliteFallbackCategory(spec);
      if (!cat[_satelliteGateFlag(spec)]) { _reapSatelliteBlock(key, calendar, blockMap, stats); continue; }

      var desc = ev.getDescription() || '';
      if (_hasSkipTag(desc, spec.skipTag)) { _reapSatelliteBlock(key, calendar, blockMap, stats); continue; }

      if (_isDayOffFor(calendar, ev.getStartTime())) continue;

      /* NO SATELLITE FOR A LECTURE THAT IS ALREADY HISTORY (B-22, reproduced 2026-09-25): the cluster window had an
         upper bound (the near-term horizon) and no lower one, so a lecture three days in the past got a brand-new
         pre-read and review, both written into the PAST. A pre-read is only for a lecture that has not started; a
         review only for one that ended today or later. Only a NEW satellite is refused: one that already exists
         keeps its maintenance path, and nothing is reaped here. */
      var satNowMs = ((typeof Clock !== 'undefined') ? Clock.now() : new Date()).getTime();
      var satNow = new Date(satNowMs);
      var satTodayStartMs = new Date(satNow.getFullYear(), satNow.getMonth(), satNow.getDate()).getTime();
      if (!blockMap[key] && (spec.direction === 'before' ? ev.getStartTime().getTime() <= satNowMs
                                                         : ev.getEndTime().getTime() < satTodayStartMs)) {
        stats.skippedPast = (stats.skippedPast || 0) + 1;
        continue;
      }

      var course = _extractCourseTag(stripTags(ev.getTitle()));
      if (_satelliteCollisionSkipped(ev, course, spec)) continue;

      if (spec.suppress) {
        var why = spec.suppress({ spec: spec, uid: uid, ev: ev, cat: cat, course: course });
        if (why) {
          Logger.log('[' + spec.logTag + '] Suppressing ' + spec.noun + ' for missed lecture ('
            + why + '): ' + ev.getTitle());
          _reapSatelliteBlock(key, calendar, blockMap, stats);
          continue;
        }
      }

      if (chainBroken) {
        stats.unplaceable++;
        continue;
      }

      var annotations = parseLectureAnnotations(desc);
      var classDurationMin = Math.round((ev.getEndTime().getTime() - ev.getStartTime().getTime()) / 60000);
      var fatigue = getFatigueScoreForDay(calendar,
        (spec.fatigueAt === 'end') ? ev.getEndTime() : ev.getStartTime()) || DEFAULT_FATIGUE;

      var policy = (typeof resolvePolicy === 'function') ? _prepPolicyFor(ev, uid, cat) : null;
      /* THE LENGTH COMES FROM THE TEMPLATE, NOT FROM THE DECLARATION. A
         declared kind has no length rules of its own: `EVENT_RULES.ACADEMIC`
         knows 'preread' and 'review' and nothing else, so passing
         `spec.kind` ('labprep') made `_prepBand` read
         `EVENT_RULES.ACADEMIC.labprep.minMin` on undefined and throw --
         inside this loop's own catch, so the run still looked healthy and
         simply placed no block for the satellite the student declared.
         And `resolveBlockLengthMin` picks which SETTING to read from the
         same string, `isPre = (kind === 'preread')`, so a declared pre-read
         would have been sized from the review settings once the throw was
         gone. `behavesLike` is what this mechanism already means by it --
         direction, chain kind, gap rule, skip tag and gate flag all come
         from the template -- and the length is one more thing it supplies.
         A built-in has no `behavesLike`, so this is its own kind. */
      var lengthKind = spec.behavesLike || spec.kind;
      var lengthInfo = _prepLengthDecision(policy, cat, lengthKind, classDurationMin, fatigue);
      var durationMin = lengthInfo ? lengthInfo.durationMin
        : _prepLengthMin(policy, cat, lengthKind, classDurationMin, fatigue);

      var bareTitle = stripTags(ev.getTitle());
      var isAnchor = (pi === cluster.length - 1);

      var gap = spec.gap({
        spec: spec, policy: policy, isAnchor: isAnchor, bareTitle: bareTitle,
        clusterHours: clusterHours, clusterLastEv: clusterLastEv, uid: uid, ev: ev
      });

      /* The same account, in a form a screen can read. The reason above is for
         the calendar description, which a person reads; this is for the block
         card, which has to say the same thing without a second author. */
      var placement = (typeof buildPlacementAccount === 'function')
        ? buildPlacementAccount(spec.chainKind, {
            gapMin: gap.gapMin,
            anchorKind: gap.anchorKind,
            anchorTitle: gap.anchorTitle || null,
            clusterHours: (gap.clusterHours === undefined) ? null : gap.clusterHours
          })
        : null;

      /* How the block got its shape: which type recognised the lecture, which of
         the user's containers took it, who chose the length, where the gap came
         from. Every field is read off an object already computed above. */
      var decisions = (typeof buildShapeDecisions === 'function')
        ? buildShapeDecisions({
            matchReport: (typeof classifyMatchReport === 'function')
              ? classifyMatchReport(ev.getTitle()) : null,
            containerMatch: policy ? policy.containerMatch : null,
            leafName: (policy && policy.leafContainer && policy.leafContainer.name) || null,
            lengthInfo: lengthInfo,
            classDurationMin: classDurationMin,
            fatigue: fatigue,
            gapInfo: gap.gapInfo,
            clusterHours: gap.clusterHours
          })
        : null;

      var startStr = _fmtHHmm(ev.getStartTime());
      var endStr = _fmtHHmm(ev.getEndTime());
      var args = {
        calendar: calendar, blockMap: blockMap, seenKeysThisRun: seenKeysThisRun, stats: stats,
        key: key,
        kind: spec.kind,
        courseName: bareTitle,
        courseTag: _satelliteCourseTag(uid, ev),
        tasks: annotations[spec.tasksFrom],
        title: tagTitle(formatStudyTitle(spec.label, bareTitle)),
        durationMin: durationMin,
        color: SYSTEM_COLORS.PRE_READ_REVIEW,
        clusterHoursByEventId: clusterHoursByEventId,
        placementReason: gap.reason,
        placement: placement,
        decisions: decisions,
        context: {
          lectureTitle: bareTitle,
          lectureTime: startStr + '–' + endStr,
          location: ev.getLocation() || '',
          links: (desc.match(/https?:\/\/[^\s\)\"\>]+/g) || [])
        }
      };

      /* PLACEMENT IS ONE EQUATION WITH A SIGN, so it is written once. A 'before'
         satellite ends where the gap says and is placed backwards from there;
         an 'after' satellite starts where the gap says. The exclusion handed to
         the placer is the same fact stated as a bound. */
      if (spec.direction === 'before') {
        var idealEnd = new Date(chainAnchor.getTime() - gap.gapMin * 60000);
        args.idealStart = new Date(idealEnd.getTime() - durationMin * 60000);
        args.mustEndBefore = idealEnd;
        args.allowBacktrack = true;
      } else {
        args.idealStart = new Date(chainAnchor.getTime() + gap.gapMin * 60000);
        args.mustStartAfter = chainAnchor;
      }

      var placedStart = processStudyBlock(args);

      if (placedStart) {
        /* The next anchor is the edge of the placed block AWAY from the
           direction of growth: the block just placed is the new far end of the
           chain. */
        chainAnchor = (spec.direction === 'before')
          ? placedStart
          : new Date(placedStart.getTime() + durationMin * 60000);
      } else {
        chainBroken = true;
        /* NOTHING IS MISSED BEFORE IT HAPPENS (2026-09-28, production: Tuesday's Prestanda lecture had no room for its
           review that day, and the calendar said "Catch-Up · Prestanda · Föreläsning Recovery" the evening before, as
           if the lecture had been missed). A review that does not fit is tried again on the next run as the calendar
           changes; only once the lecture is over and no review happened is it owed, quietly, under the COURSE (it was
           filed under the lecture's title, which showed as a course of its own). */
        var lectureOver = clusterLastEv && clusterLastEv.getEndTime().getTime() <= ((typeof Clock !== 'undefined') ? Clock.now() : new Date()).getTime();
        if (spec.debtKeyPrefix && lectureOver && typeof recordScheduleDebt === 'function' && bareTitle && durationMin) {
          var debtKey = spec.debtKeyPrefix + uid;
          var smDebt = (typeof getSessionMap === 'function') ? getSessionMap() : {};
          if (!smDebt[debtKey]) {
            var debtCourse = String(uid).split(':')[0] || bareTitle;
            recordScheduleDebt(debtCourse, durationMin, 'Missed lecture ' + spec.kind + ': ' + bareTitle, debtKey);
            Logger.log('[' + spec.logTag + '] 💰 Ingested unplaceable ' + spec.noun
              + ' for [' + bareTitle + '] (' + durationMin + 'm) into schedule debt.');
          }
        }
      }
    } catch (err) {
      stats.errors++;
      Logger.log('ERROR processing ' + spec.errLabel + ' for ' + uid + ': ' + err);
    }
  }
}


function processStudyBlock(args) {
  var calendar = args.calendar, blockMap = args.blockMap, key = args.key, stats = args.stats;
  args.seenKeysThisRun[key] = true;

  var idealStart = args.idealStart;
  var existing = blockMap[key];
  var slotOpts = {
    precedingClusterHoursByEventId: args.clusterHoursByEventId,
    mustEndBefore: args.mustEndBefore,
    mustStartAfter: args.mustStartAfter,
    allowBacktrack: args.allowBacktrack,
    // pre-reads and reviews end by the student's "Latest end for pre-reads and reviews" (slots.js)
    latestEndHour: (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('PREP_LATEST_END_HOUR', 20) : 20
  };

  var initialDesc = buildStudyBlockDescription(args.kind, args.courseName, args.tasks, null, args.placementReason, args.context);

  if (!existing) {
    /* The detailed search, not just its answer. `freeStart` is the same Date
       `findBestFreeSlot` returned — that function now delegates to this one —
       and the rejects come with it so the block can say whether it was given
       the time the engine wanted or the time the engine settled for. */
    var slotResult = (typeof findBestFreeSlotDetailed === "function")
      ? findBestFreeSlotDetailed(calendar, idealStart, args.durationMin, slotOpts)
      : { start: findBestFreeSlot(calendar, idealStart, args.durationMin, slotOpts) };
    var freeStart = slotResult.start;
    /* a NEW block is never written into the past (B-22): a review whose ideal start was the end of this morning's
       lecture is only placed if the slot found is still ahead */
    var procNowMs = ((typeof Clock !== 'undefined') ? Clock.now() : new Date()).getTime();
    if (freeStart && freeStart.getTime() < procNowMs) {
      freeStart = null;
      slotResult.blockedBy = slotResult.blockedBy || 'the only free slot found is already in the past';
    }
    if (!freeStart) {
      stats.unplaceable++;
      /* A block that could not be placed leaves no session record, so its reason
         has nowhere of its own to live. It goes to the engine decision log,
         which is the surface that already exists for "the engine wanted to and
         could not" — and which the app already marks as needing attention
         (`renderDecisionLog` matches /UNPLACEABLE|FAILED/). Without this the one
         case the user most needs told about is the one with no record at all. */
      if (typeof recordEngineDecision === 'function') {
        try {
          recordEngineDecision('UNPLACEABLE', String(args.title || key),
            'No free ' + args.durationMin + 'm could be found'
            + (slotResult.blockedBy ? ' — ' + slotResult.blockedBy : '')
            + ' (tried ' + slotResult.considered + ' candidate times)', 'FAILED');
        } catch (eLog) {}
      }
      return null;
    }
    var freeEnd = new Date(freeStart.getTime() + args.durationMin * 60000);

    // Guard against duplicate: check if an identical study event already exists at this exact slot
    var targetNormTitle = (args.title || "").replace(/^\[TEST-[^\]]+\]\s*/i, "").trim().toLowerCase();
    var existingAtSlot = calendar.getEvents(freeStart, freeEnd).filter(function(e) {
      if (e.isAllDayEvent()) return false;
      var eTitle = (e.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "").trim().toLowerCase();
      return eTitle === targetNormTitle && Math.abs(e.getStartTime().getTime() - freeStart.getTime()) < 60000;
    });

    var ev = existingAtSlot[0];
    if (!ev) {
      var loc = (args.context && args.context.location) || "";
      ev = calendar.createEvent(args.title, freeStart, freeEnd, { description: initialDesc, location: loc });
      ev.setColor(args.color);
      stats.created++;
    } else {
      ev.setDescription(initialDesc);
      if (args.color) {
        try { ev.setColor(args.color); } catch(err) {}
      }
    }
    
    var newRecord = {
      eventId: ev.getId(),
      plannedStart: freeStart.toISOString(),
      plannedEnd: freeEnd.toISOString(),
      locked: false,
      sessionType: args.kind,
      /* The COURSE, not the lecture title. This stored bareTitle ("DD1310 · Föreläsning 1"), a name no course has, so a
         course teardown (which matches sessions by course) never found its satellites and they outlived the course.
         The title still goes into the description. */
      course: args.courseTag || "General",
      satellite: true,
      reflection: null,
      reflectionProcessed: false,
      compressed: false,
      // The reason this block was placed, carried out of the placement and into
      // the record instead of being rebuilt from nothing when a screen asks. It
      // reaches the calendar description either way; the difference is that the
      // card in the app can now read the same account the description shows,
      // rather than printing a constant that describes no decision at all.
      placement: args.placement || null,
      /* The decisions behind its SHAPE, which is the other half of the same
         question: why THIS length, at THIS time, under THOSE settings. Stored
         as {key, params} and never as prose — one record is one script property
         with a 9KB limit, and phrasing rebuilt at display time cannot drift away
         from the numbers the way a stored sentence can. */
      decisions: (typeof buildBlockDecisions === 'function')
        ? buildBlockDecisions(args.decisions, {
            slot: slotResult,
            idealStart: idealStart
          })
        : null
    };
    blockMap[key] = newRecord;
    upsertSessionRecord(key, newRecord);
    return freeStart;
  }

  var liveEvent;
  try {
    liveEvent = calendar.getEventById(existing.eventId);
  } catch (e) {
    liveEvent = null;
  }

  if (!liveEvent) {
    delete blockMap[key];
    removeSessionRecord(key);
    return null; 
  }

  selfRepairTitle(liveEvent, args.title, stats);
  if (args.color) {
    try { liveEvent.setColor(args.color); } catch(e) {}
  }
  
  var currentDesc = liveEvent.getDescription() || "";
  var refreshedDesc = buildStudyBlockDescription(args.kind, args.courseName, args.tasks, currentDesc, args.placementReason, args.context);
  if (currentDesc !== refreshedDesc) {
    liveEvent.setDescription(refreshedDesc);
  }
  if (args.context && args.context.location && !liveEvent.getLocation()) {
    liveEvent.setLocation(args.context.location);
  }

  // 2-HOUR LOCK WINDOW (Spec Section 5): freeze any block starting within 2h
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var blockStartMs = liveEvent.getStartTime().getTime();
  if (!existing.locked && (blockStartMs - now.getTime()) < LOCK_WINDOW_MS && blockStartMs > now.getTime()) {
    existing.locked = true;
    blockMap[key] = existing;
    upsertSessionRecord(key, existing);
    stats.lockedSkipped++;
    return liveEvent.getStartTime();
  }

  if (existing.locked) {
    stats.lockedSkipped++;
    return liveEvent.getStartTime();
  }

  var liveStart = liveEvent.getStartTime().toISOString();
  var liveEnd = liveEvent.getEndTime().toISOString();

  if (liveStart !== existing.plannedStart || liveEnd !== existing.plannedEnd) {
    existing.locked = true;
    blockMap[key] = existing;
    upsertSessionRecord(key, existing);
    stats.lockedSkipped++;
    return liveEvent.getStartTime();
  }

  var freeStart2 = findBestFreeSlot(calendar, idealStart, args.durationMin, Object.assign({}, slotOpts, {
    excludeEventIds: [existing.eventId],
    currentStartMs: new Date(liveStart).getTime()
  }));

  if (!freeStart2) {
    stats.unplaceable++;
    var lStart = liveEvent.getStartTime();
    var lEnd = liveEvent.getEndTime();
    var hasCollision = calendar.getEvents(lStart, lEnd).some(function(ev) {
      if (ev.getId() === existing.eventId) return false;
      if (ev.isAllDayEvent()) {
        var cleanTitle = (ev.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
        return (typeof BLOCKING_ALLDAY_TITLE_PATTERN !== 'undefined') && BLOCKING_ALLDAY_TITLE_PATTERN.test(cleanTitle);
      }
      var t = ev.getTitle() || "";
      return !/^📋|⏰\s*Debt/i.test(t);
    });

    if (hasCollision) {
      Logger.log("[COLLISION-EVICTION] Evicting study block '" + (args.title || key) + "' colliding with calendar event.");
      try { liveEvent.deleteEvent(); } catch(e) {}
      delete blockMap[key];
      removeSessionRecord(key);
      if (typeof recordScheduleDebt === "function" && args.courseName && args.durationMin) {
        recordScheduleDebt(args.courseTag || "General", args.durationMin, "Evicted due to schedule conflict: " + args.title);
      }
      return null;
    }
    return liveEvent.getStartTime();
  }

  var freeEnd2 = new Date(freeStart2.getTime() + args.durationMin * 60000);

  if (freeStart2.toISOString() !== liveStart || freeEnd2.toISOString() !== liveEnd) {
    liveEvent.setTime(freeStart2, freeEnd2);
    existing.plannedStart = freeStart2.toISOString();
    existing.plannedEnd = freeEnd2.toISOString();
    existing.locked = false;
    blockMap[key] = existing;
    upsertSessionRecord(key, existing);
    if (typeof noteAppMovedBlock === 'function') noteAppMovedBlock(liveEvent);
    stats.repositioned++;
  }

  return freeStart2;
}

/* ── REPAIRING THE CANONICAL TITLE WITHOUT EATING THE REFLECTION MARKER ──────
   `reflect_session` rewrites a block's title to `✓ Done: <title>` / `🟡 Stuck:
   <title>` / `🟢 Flow: <title>` the moment the student taps. This function used
   to test `current.indexOf(desiredPrefix) !== 0` -- the canonical prefix must be
   at index ZERO -- and a marked title has the marker in front of it, so the test
   failed, `setTitle(desiredTitle)` fired, and the mark the student had just made
   was silently erased. It came back on no run: every satellite sync re-ran this,
   and the app's own Rebalance button calls `syncLectureSatellites` first
   (module6_triggers.js).

   So the marker is now read off, the prefix test runs against what is left, and
   the repair re-attaches the marker it found. `REFLECTION_TITLE_MARKER_RE` lives
   in rules.js beside the writer's strings, because a second copy of this
   vocabulary is exactly how the two would drift apart.

   The marker is PRESERVED rather than dropped, and that is a deliberate choice:
   this function repairs the canonical part of a title, and whether the block is
   done is the session record's answer, not a title's. Re-attaching keeps the two
   agreeing instead of letting a repair quietly contradict the store. */
function selfRepairTitle(liveEvent, desiredTitle, stats) {
  var current = liveEvent.getTitle() || "";
  if (current === desiredTitle) return;
  var desiredPrefix = desiredTitle.indexOf('·') !== -1
    ? desiredTitle.split('·')[0].trim()
    : (desiredTitle.indexOf(']') !== -1 ? desiredTitle.split(']')[0] + ']' : desiredTitle);
  var marker = "";
  if (typeof REFLECTION_TITLE_MARKER_RE !== 'undefined') {
    var m = current.match(REFLECTION_TITLE_MARKER_RE);
    if (m) marker = m[0];
  }
  var withoutMarker = marker ? current.slice(marker.length) : current;
  if (withoutMarker.indexOf(desiredPrefix) !== 0) {
    liveEvent.setTitle(marker + desiredTitle);
    stats.repaired++;
  }
}

function stripTags(title) {
  var clean = (title || "").replace(/^\[TEST-[^\]]+\]\s*/i, "").trim();
  clean = clean.replace(/^\[SIM\]\s*/i, "").trim();
  clean = clean.replace(/^\[S\]\s*/i, "").trim();
  clean = clean.replace(/^(?:📖\s*Pre-Read\s*·\s*|🔁\s*Review\s*·\s*|\[PRE-READ\]\s*|\[REVIEW\]\s*)/i, "").trim();
  return clean;
}

function formatStudyTitle(prefix, bareTitle) {
  var course = "";
  var rest = "";
  var mBracket = (bareTitle || "").match(/^\[([^\]]+)\]\s*(.*)$/);
  if (mBracket) {
    course = mBracket[1].trim();
    rest = mBracket[2].trim();
  } else {
    var mDot = (bareTitle || "").match(/^([^·]+)\s*·\s*(.*)$/);
    if (mDot) {
      course = mDot[1].trim();
      rest = mDot[2].trim();
    } else {
      course = bareTitle;
      rest = "";
    }
  }

  /* ── THE SATELLITE CARRIES THE COURSE'S NICKNAME, NOT ITS TAG ────────────
     A student reading their calendar wants `📖 Pre-Read · Prestanda`, not
     `📖 Pre-Read · 5DV200`.

     RESOLVED IN BOTH DIRECTIONS, which is what makes this correct whether the
     source title is old or new. `bareTitle` is the lecture's own title, so after
     the display change it already leads with the nickname and the parsed `course`
     is that nickname; before the change, and on every event already on the
     calendar, it leads with the tag. Canonicalising first (nickname → tag) and
     displaying second (tag → nickname) gives the same answer for both, where a
     single `getCourseDisplayTag` call would have silently done nothing on the new
     titles -- a lookup for a policy filed under `Prestanda` that does not exist.

     `bareTitle` arrives already stripped: the caller passes
     `stripTags(ev.getTitle())` (module2:968, used at :1013), so all this function
     has to do is split it. */
  var canonicalCourse = (typeof resolveCourseTagFromTitleToken === "function")
    ? resolveCourseTagFromTitleToken(course) : course;
  var displayCourse = (typeof getCourseDisplayTag === "function")
    ? getCourseDisplayTag(canonicalCourse) : canonicalCourse;

  // If rest is empty or generic lecture label like "Lecture 1", "Föreläsning 1", "Lektion 2"
  if (!rest || /^(?:lecture|föreläsning|lektion|övning|seminar|seminarium)\s*\d*$/i.test(rest)) {
    return prefix + " · " + displayCourse;
  }
  return prefix + " · " + displayCourse + ": " + rest;
}

function tagTitle(title) {
  return TESTING_MODE ? TEST_PREFIX + title : title;
}

/**
 * Generates or refreshes the Daily Focus Briefing card pinned to the top of each day.
 * Displays executive summary: total load, done-by time, classes, focus sessions, and interactive energy picker.
 *
 * Universal Single Daily HUD Engine:
 * Maintains exactly ONE polymorphic capsule per day pinned to the all-day section.
 *
 * 5 Dynamic Visual States & Color Hierarchy — the branch order below is the
 * precedence order, and `dayLabel` is "Today", "Tomorrow" or the weekday name:
 *   1. isDayOff              -> 💜 Lavender  ("1")  | "🏖️ <day>: Day Off · Rest & Recharge" (debt hidden)
 *   2. deficitHours > 0      -> 🔴 Tomato    ("11") | "📋 <day>: Full plan · [First: <X> · ]Done by HH:mm"
 *   3. totalDebt > 0         -> 🟡 Banana    ("5")  | "📋 <day>: Catching up · Done by HH:mm"
 *   4. pendingReflections>0  -> 🟠 Tangerine ("6")  | "📋 <day>: On Track · Session Verification · Done by HH:mm"
 *   5. otherwise (all clear) -> 🟢 Sage      ("2")  | "🟢 <day>: Healthy · On Track · Done by HH:mm"
 *
 * DO NOT describe a title here that the code does not emit. This block used to
 * promise the state-3/4/5 titles as "📋 Today: Normal Load (3/5) · …" — a format
 * the generator stopped writing — and `getFatigueScoreForDay` was written against
 * that promise: its title fallback searches for the `(N/5)` form, which appears in
 * none of the five titles above, so it silently matched nothing. The comment was
 * the only reason the dead reader looked correct. The energy level now lives in
 * the ✍️ zone of the card description and is found by the card's SYSTEM:DAILY_HUD
 * marker, not by its title or its emoji; `scratch/test_daily_card_title.js`
 * asserts the five strings above are the five strings this function emits.
 */
function ensureDailyFatiguePlaceholders(calendar, horizonDays) {
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  // Named in rules.js so it cannot drift from the reader again — see the
  // separator note above _extractDailyCardUserZone.
  var sep = (typeof DAILY_CARD_SEPARATOR !== 'undefined') ? DAILY_CARD_SEPARATOR : "────────────────────────────";
  /* Resolved once for the five surfaces below. `getFatigueProfile` is called
     unguarded a few lines down, so this call is unguarded for the same reason:
     rules.js is loaded in every execution. Every number in the Energy Levels
     footer is derived, so it follows what the user set instead of restating
     what the code shipped with. */
  var energy = describeEnergyLevels();

  // Pre-calculate active debt, course breakdown, and pending reflections
  var totalDebt = (typeof calculateScheduleDebt === 'function') ? calculateScheduleDebt() : 0;
  var debtByCourse = (typeof calculateScheduleDebtByCourse === 'function') ? calculateScheduleDebtByCourse() : {};
  
  var pendingReflections = 0;
  if (typeof getSessionMap === 'function') {
    var sm = getSessionMap();
    for (var k in sm) {
      if (k === "MANUAL_DEBT_RECORD") continue;
      var b = sm[k];
      if (b && !b.reflectionProcessed && b.plannedEnd) {
        var endMs = new Date(b.plannedEnd).getTime();
        if (endMs < now.getTime()) pendingReflections++;
      }
    }
  }

  var deficitHours = 0;
  var infeasibleAssignmentTitle = "";
  if (typeof listOpenAssignmentRecords === 'function') {
    var openRecs = listOpenAssignmentRecords();
    for (var oi = 0; oi < openRecs.length; oi++) {
      var oRec = openRecs[oi];
      if (typeof getAssignmentUrgency === 'function') {
        var urg = getAssignmentUrgency(oRec, now);
        if (urg && urg.infeasible) {
          deficitHours = Math.round((urg.remainingHours - urg.remainingDays * 5.0) * 10) / 10;
          infeasibleAssignmentTitle = oRec.title || "Assignment";
          break;
        }
      }
    }
  }

  // Aggregate Runway Deficit Check: detects cumulative overload across all open tasks
  if (deficitHours <= 0 && typeof calculateAggregateRunwayDeficit === 'function') {
    var aggDeficit = calculateAggregateRunwayDeficit(now, 4);
    if (aggDeficit && aggDeficit.deficitHours > 0) {
      deficitHours = aggDeficit.deficitHours;
      infeasibleAssignmentTitle = aggDeficit.infeasibleAssignmentTitle;
    }
  }

  for (var d = 0; d < horizonDays; d++) {
    var targetDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
    var dayStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, 0, 0);
    var dayEnd = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 23, 59, 59);

    var dayEventsAll = calendar.getEvents(dayStart, dayEnd);
    var allDayEvents = dayEventsAll.filter(function(e) { return e.isAllDayEvent(); });
    /* THE DAY'S FOCUS IS WHAT THE PLAN PUTS FIRST (2026-09-27). The card named the first "infeasible" assignment in
       list order ("Focused on Chapter 1 Reading") while the planner had given the day to the re-exam: the calendar and
       the app disagreed about what mattered. It now names the work of the day's first study block. */
    var dayFocus = "";
    try {
      var firstBlock = dayEventsAll.filter(function (e) { var tt = e.getTitle() || ""; return !e.isAllDayEvent() && /🎯/.test(tt) && (typeof isStudyBlockTitle !== 'function' || isStudyBlockTitle(tt)); })
        .sort(function (a, b) { return a.getStartTime().getTime() - b.getStartTime().getTime(); })[0];
      if (firstBlock) {
        dayFocus = String(firstBlock.getTitle() || "").replace(/^.*?·\s*/, "").replace(/^[A-Z0-9ÅÄÖ_]{2,12}:\s*/, "").trim();
      }
    } catch (eFocus) {}
    var briefingCandidates = allDayEvents.filter(function(e) { 
      var t = (e.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
      var d = e.getDescription() || "";
      var isHudByDesc = d.indexOf("SYSTEM:DAILY_HUD") !== -1 || d.indexOf("DAILY FOCUS BRIEFING") !== -1 || d.indexOf("REST & RECHARGE") !== -1 || d.indexOf("SCHEDULE DEFICIT ALERT") !== -1;
      var isHudByTitle = /^(?:📋|🔋|fatigue|🚨)|🏖️\s*(?:Today|Tomorrow|[A-Za-z]+):\s*Day\s*Off/i.test(t); 
      return isHudByDesc || isHudByTitle;
    });
    var briefingEv = briefingCandidates[0];
    for (var bi = 1; bi < briefingCandidates.length; bi++) {
      try { briefingCandidates[bi].deleteEvent(); } catch(e) {}
    }

    // Check if this day is a Day Off (user-created blocking event like Day off, vacation, etc.)
    var isDayOff = allDayEvents.some(function(e) {
      if (briefingEv && e.getId() === briefingEv.getId()) return false;
      var t = (e.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
      if (/^(?:📋|🔋|🍌\s*Debt:|🚨|📝\s*\d+\s*session)/i.test(t)) return false;
      if (/^🏖️\s*(?:Today|Tomorrow|[A-Za-z]+):\s*Day\s*Off/i.test(t)) return false;
      return (typeof BLOCKING_ALLDAY_TITLE_PATTERN !== 'undefined') && BLOCKING_ALLDAY_TITLE_PATTERN.test(t);
    });

    // Fetch and sort timed events for the schedule overview
    var timedEvents = calendar.getEvents(dayStart, dayEnd).filter(function(e) { return !e.isAllDayEvent(); });
    timedEvents.sort(function(a, b) { return a.getStartTime().getTime() - b.getStartTime().getTime(); });

    var latestEnd = null;
    var classesLines = [];
    var focusLines = [];

    timedEvents.forEach(function(e) {
      var tStart = _fmtHHmm(e.getStartTime());
      var tEnd = _fmtHHmm(e.getEndTime());
      var tTitle = (e.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
      /* Was `|| /^(?:AI|Matris|Prestanda)\b/i.test(tTitle)` — the developer's own
         three course names spelled into the code, so a course the user added
         from Settings was not recognised and a bare "<course>" lecture did not
         set "Done by". `isKnownCourseTitle` asks the same list the app shows the
         user under Active Courses & Feeds. */
      var isAcademic = (typeof classify === 'function' && classify(e) === EVENT_TYPE.ACADEMIC) ||
                       (typeof isKnownCourseTitle === 'function' && isKnownCourseTitle(tTitle));
      var isStudy = (typeof classify === 'function' && classify(e) === EVENT_TYPE.STUDY_BLOCK) || /📖|🔁|🎯|🫐|📤/i.test(tTitle);

      if (isAcademic || isStudy) {
        if (!latestEnd || e.getEndTime().getTime() > latestEnd.getTime()) {
          latestEnd = e.getEndTime();
        }
      }

      if (isAcademic) {
        classesLines.push("• " + tStart + "–" + tEnd + "  " + tTitle);
      } else if (isStudy) {
        focusLines.push("• " + tStart + "–" + tEnd + "  " + tTitle);
      }
    });

    var score = getFatigueScoreForDay(calendar, targetDay) || DEFAULT_FATIGUE;
    var profile = getFatigueProfile(score);

    var dayLabel = (d === 0) ? "Today" : ((d === 1) ? "Tomorrow" : Utilities.formatDate(targetDay, Session.getScriptTimeZone(), "EEEE"));
    var doneByLabel = latestEnd ? ("Done by " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm")) : "Free Day";

    // --- Dynamic 5-Tier State, Color & Title Evaluation ---
    var cardColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.HUD_ALL_CLEAR) ? SYSTEM_COLORS.HUD_ALL_CLEAR : "2";
    var title = "";
    var desc = "";

    /* Preserve existing user note if editing an existing card.
     *
     * This used to call `_extractUserZoneText`, which is written for the LECTURE
     * envelope: it splits on the 14-character rule and returns parts[1]. The
     * daily card is ruled at 28 characters and has four or five rules, so the
     * call returned "" on every card — the comment above promised to preserve
     * the note while the code could not find it, and the regeneration wrote the
     * zone back blank. The note the user typed was erased every morning.
     * `_extractDailyCardUserZone` finds the zone by its ✍️ marker, so it does
     * not care how many rules the branch emitted or how wide they are. */
    var existingUserNotes = "";
    if (briefingEv && typeof _extractDailyCardUserZone === "function") {
      existingUserNotes = _extractDailyCardUserZone(briefingEv.getDescription() || "");
    }

    // Check for pending lecture conflicts on targetDay
    var conflictBlock = "";
    var targetDateStr = Utilities.formatDate(targetDay, Session.getScriptTimeZone(), "yyyy-MM-dd");
    var props = (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) ? PropertiesService.getScriptProperties() : null;
    var pendingConflicts = (props && props.getProperty) ? JSON.parse(props.getProperty("PENDING_LECTURE_CONFLICTS") || "{}") : {};
    for (var ck in pendingConflicts) {
      var conf = pendingConflicts[ck];
      if (conf && conf.date === targetDateStr) {
        var webAppBase = "https://script.google.com/macros/s/AKfycbEXAMPLEdeploymentIDxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/exec";
        try {
          if (typeof ScriptApp !== 'undefined' && ScriptApp.getService) {
            var u = ScriptApp.getService().getUrl();
            if (u) webAppBase = u;
          }
        } catch(e) {}

        var cA = conf.courses[0];
        var cB = conf.courses[1];
        if (conf.chosen) {
          conflictBlock = "⚖️ LECTURE SELECTION (" + conf.time + "):\n" +
            "• Confirmed Attending: " + conf.chosen + "\n" +
            (conf.chosen.toLowerCase() !== "none" && conf.chosen.toLowerCase() !== "skip_both"
              ? ("↳ Prep & review active for " + conf.chosen + " · Catch-up recovery scheduled for other class\n\n")
              : "↳ Skipped both classes · Recovery catch-up scheduled for both\n\n");
        } else {
          var urlA = webAppBase + "?action=choose_lecture&key=" + encodeURIComponent(ck) + "&choice=" + encodeURIComponent(cA);
          var urlB = webAppBase + "?action=choose_lecture&key=" + encodeURIComponent(ck) + "&choice=" + encodeURIComponent(cB);
          var urlNone = webAppBase + "?action=choose_lecture&key=" + encodeURIComponent(ck) + "&choice=none";
          conflictBlock = "⚖️ LECTURE CONFLICT (" + conf.time + "):\n" +
            "• " + (conf.titles ? conf.titles.join(" ∩ ") : (cA + " ∩ " + cB)) + "\n" +
            "👉 Tap to choose your class (1-tap):\n" +
            "  ↳ Attend " + cA + ": " + urlA + "\n" +
            "  ↳ Attend " + cB + ": " + urlB + "\n" +
            "  ↳ Skip Both: " + urlNone + "\n\n";
        }
        break;
      }
    }

    var baseClassesBlock = classesLines.length > 0 
      ? ("🏛️ Classes (" + classesLines.length + "):\n" + classesLines.join("\n") + "\n\n") 
      : "🏛️ Classes: None scheduled\n\n";
    var classesBlock = (conflictBlock ? (conflictBlock + sep + "\n") : "") + baseClassesBlock;

    if (isDayOff) {
      // Tier 1: Day Off (Zero debt guilt in title, Lavender soothing color)
      cardColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.HUD_DAY_OFF) ? SYSTEM_COLORS.HUD_DAY_OFF : "1";
      title = tagTitle("🏖️ " + dayLabel + ": Day Off · Rest & Recharge");

      desc = 
        "🏖️ REST & RECHARGE\n" +
        sep + "\n" +
        "🌴 Status: Day Off (Study blocks paused)\n" +
        "🌙 Schedule: 100% Personal & Free Time\n\n" +
        sep + "\n" +
        (totalDebt > 0 
          ? ("☕ Backlog Note:\nYour " + totalDebt + "h backlog is safely preserved and will resume pacing on your next scheduled study day.\n\n")
          : "✨ All caught up! Enjoy your completely free day!\n\n") +
        sep + "\n" +
        "✍️ Adjust Energy Level (Type 1–5 below):\n" +
        (existingUserNotes ? (existingUserNotes + "\n") : "\n\n") +
        sep + "\n" +
        "💡 Energy Levels: " + energy.summary;

    } else if (deficitHours > 0) {
      // Tier 2: Schedule Infeasible Deficit / Critical Runway (Tomato Red)
      cardColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.HUD_DEFICIT) ? SYSTEM_COLORS.HUD_DEFICIT : "11";
      var focusName = dayFocus || infeasibleAssignmentTitle;
      /* Calm words (student-first SF3): the card read "🚨 Critical Runway" with "CRITICAL RUNWAY ALERT" and "Extension
         Ready: request drafted in Gmail" (no draft exists unless asked for) on every day of a full term. It now says
         what the day holds and where the choice is. The card is found by SYSTEM:DAILY_HUD, and 📋 is a card emoji. */
      title = tagTitle("📋 " + dayLabel + ": Full plan · " + (focusName ? ("First: " + focusName + " · ") : "") + doneByLabel);

      desc = 
        "📋 TODAY'S PLAN\n" +
        sep + "\n" +
        "Your deadlines need about " + Math.round(deficitHours) + " h more than your study time fits.\n" +
        "Nothing is lost: open StudyFlow to choose what to move to a later chance.\n" +
        "🎯 Schedule: " + doneByLabel + "\n\n" +
        sep + "\n" +
        classesBlock +
        (focusLines.length > 0 ? ("🎯 Focus Blocks (" + focusLines.length + "):\n" + focusLines.join("\n") + "\n\n") : "") +
        sep + "\n" +
        "✍️ Adjust Energy Level (Type 1–5 below):\n" +
        (existingUserNotes ? (existingUserNotes + "\n") : "\n\n") +
        sep + "\n" +
        "💡 Energy Levels: " + energy.summary;

    } else if (totalDebt > 0) {
      // Tier 3: Tight Runway on Study Day (Banana Yellow)
      cardColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.HUD_DEBT_ACTIVE) ? SYSTEM_COLORS.HUD_DEBT_ACTIVE : "5";
      title = tagTitle("📋 " + dayLabel + ": Catching up · " + doneByLabel);

      var debtCourseLines = [];
      for (var c in debtByCourse) {
        if (debtByCourse[c] > 0) debtCourseLines.push("• " + c + ": " + debtByCourse[c] + "h");
      }

      var focusBlock = focusLines.length > 0 
        ? ("🎯 Focus Blocks (" + focusLines.length + "):\n" + focusLines.join("\n") + "\n\n") 
        : "🎯 Focus Blocks: None scheduled\n\n";

      var freeEveText = (latestEnd && latestEnd.getHours() < 18)
        ? ("✨ Guaranteed Free Evening starting at " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm") + "!")
        : (latestEnd ? ("🌙 Study completed by " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm")) : "✨ Enjoy your completely free day!");

      desc = 
        "📋 DAILY FOCUS BRIEFING\n" +
        sep + "\n" +
        "🎯 Schedule: " + doneByLabel + "\n" +
        "⚡ Capacity: " + profile.dailyCapHours + "h max (" + profile.label + " Load)\n" +
        "🎉 Evening: " + freeEveText + "\n\n" +
        sep + "\n" +
        "⚡ Work Remaining & Recovery (" + totalDebt + "h):\n" +
        (debtCourseLines.length > 0 ? debtCourseLines.join("\n") + "\n" : "") +
        "↳ Recovery blocks automatically compacted into available slots\n\n" +
        sep + "\n" +
        classesBlock +
        focusBlock +
        sep + "\n" +
        "✍️ Adjust Energy Level (Type 1–5 below):\n" +
        (existingUserNotes ? (existingUserNotes + "\n") : "\n\n") +
        sep + "\n" +
        "💡 Energy Levels:\n" +
        energy.guide.join("\n");

    } else if (pendingReflections > 0 && d === 0) {
      // Tier 4: Session Verification Needed (Tangerine Orange)
      cardColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.HUD_REFLECTIONS) ? SYSTEM_COLORS.HUD_REFLECTIONS : "6";
      title = tagTitle("📋 " + dayLabel + ": On Track · Session Verification · " + doneByLabel);

      var focusBlock = focusLines.length > 0 
        ? ("🎯 Focus Blocks (" + focusLines.length + "):\n" + focusLines.join("\n") + "\n\n") 
        : "🎯 Focus Blocks: None scheduled\n\n";

      var freeEveText = (latestEnd && latestEnd.getHours() < 18)
        ? ("✨ Guaranteed Free Evening starting at " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm") + "!")
        : (latestEnd ? ("🌙 Study completed by " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm")) : "✨ Enjoy your completely free day!");

      desc = 
        "📋 DAILY FOCUS BRIEFING\n" +
        sep + "\n" +
        "🎯 Schedule: " + doneByLabel + "\n" +
        "⚡ Capacity: " + profile.dailyCapHours + "h max (" + profile.label + " Load)\n" +
        "🎉 Evening: " + freeEveText + "\n\n" +
        sep + "\n" +
        "📝 Pending Session Outcomes (" + pendingReflections + " sessions):\n" +
        "↳ Tap ✓ Done or + More in your Control Center\n\n" +
        sep + "\n" +
        classesBlock +
        focusBlock +
        sep + "\n" +
        "✍️ Adjust Energy Level (Type 1–5 below):\n" +
        (existingUserNotes ? (existingUserNotes + "\n") : "\n\n") +
        sep + "\n" +
        "💡 Energy Levels:\n" +
        energy.guide.join("\n");

    } else {
      // Tier 5: Healthy & On Track (Sage Green)
      cardColor = (typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.HUD_ALL_CLEAR) ? SYSTEM_COLORS.HUD_ALL_CLEAR : "2";
      title = tagTitle("🟢 " + dayLabel + ": Healthy · On Track · " + doneByLabel);

      var focusBlock = focusLines.length > 0 
        ? ("🎯 Focus Blocks (" + focusLines.length + "):\n" + focusLines.join("\n") + "\n\n") 
        : "🎯 Focus Blocks: None scheduled\n\n";

      var freeEveText = (latestEnd && latestEnd.getHours() < 18)
        ? ("✨ Guaranteed Free Evening starting at " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm") + "!")
        : (latestEnd ? ("🌙 Study completed by " + Utilities.formatDate(latestEnd, Session.getScriptTimeZone(), "HH:mm")) : "✨ Enjoy your completely free day!");

      desc = 
        "📋 DAILY FOCUS BRIEFING\n" +
        sep + "\n" +
        "🎯 Schedule: " + doneByLabel + "\n" +
        "⚡ Capacity: " + profile.dailyCapHours + "h max (" + profile.label + " Load)\n" +
        "🎉 Evening: " + freeEveText + "\n\n" +
        sep + "\n" +
        classesBlock +
        focusBlock +
        sep + "\n" +
        "✍️ Adjust Energy Level (Type 1–5 below):\n" +
        (existingUserNotes ? (existingUserNotes + "\n") : "\n\n") +
        sep + "\n" +
        "💡 Energy Levels:\n" +
        energy.guide.join("\n");
    }

    desc = "<!-- SYSTEM:DAILY_HUD -->\n" + desc;

    if (briefingEv) {
      briefingEv.setTitle(title);
      briefingEv.setDescription(desc);
      try { briefingEv.setColor(cardColor); } catch(e) {}
    } else {
      var ev = calendar.createAllDayEvent(title, targetDay);
      ev.removeAllReminders();
      ev.setDescription(desc);
      try { ev.setColor(cardColor); } catch(e) {}
      briefingEv = ev;
    }

    // Purge any legacy separate banners and surplus twin HUDs from this day
    allDayEvents.forEach(function(ev) {
      if (briefingEv && ev.getId() === briefingEv.getId()) return;
      var t = (ev.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
      var d = ev.getDescription() || "";
      if (/^(?:🍌\s*Debt:|🚨\s*IMPOSSIBLE|📝\s*\d+\s*session)/i.test(t) || d.indexOf("SYSTEM:DAILY_HUD") !== -1) {
        try { ev.deleteEvent(); } catch(e) {}
      }
    });
  }
}

/**
 * Lecture Overlap Detection Engine — 4-Tier Priority Hierarchy
 *
 * Priority Tiers (highest → lowest):
 *   Tier 1: User-created events (MANUAL)      → untouchable, everything else yields
 *   Tier 2: Lectures (ACADEMIC Föreläsning)    → yield only to user events
 *   Tier 3: Handledning / Labs / Övning        → overlap with lectures = no action
 *   Tier 4: Study blocks (Pre-Read/Review/etc)  → always get moved (handled elsewhere)
 *
 * Collision Rules:
 *   User event ∩ Lecture   → silence lecture notification, create course debt for overlap minutes
 *   Lecture ∩ Lecture       → create course debt for overlap duration (user attends one, misses other)
 *   Lecture ∩ Handledning   → no action (no missed material)
 *   Anything ∩ Study block  → move/evict study block (handled by processStudyBlock / evictCollidedCatchupBlocks)
 *
 * Tracks processed overlaps in OVERLAP_PROCESSED_MAP to prevent double-counting.
 */
/**
 * Is this occasion one you can give up without losing material?
 *
 * The engine asks this in two places and used to answer it two different ways.
 * The Day Off path asked the type (`classifyAcademicEvent(title).generatesMissedDebt`);
 * the overlap path matched two literal names. One concept, two vocabularies,
 * and the one the overlap path used is the one a user cannot edit.
 *
 * `isExam` is excluded deliberately rather than incidentally: an exam declares
 * `generatesMissedDebt: false` as well, because missing an exam is not "missed
 * material" — it is a different and much larger event. Skipping a lecture
 * because an exam is on at the same time really does lose the lecture, so the
 * exam must not confer the exemption its sibling flag would otherwise imply.
 */
function _isDropInOccasion(cat) {
  if (!cat) return false;
  return cat.generatesMissedDebt === false && cat.isExam !== true && cat.isStudy !== true;
}

/**
 * The title of whichever of the two overlapping occasions is a drop-in, or null.
 *
 * Either side confers the exemption, exactly as the two name lists did — a
 * lecture clashing with an övning is still just a lecture and an övning.
 */
function _dropInSelfOrOther(titleA, titleB) {
  if (typeof classifyAcademicEvent !== "function") return null;
  try {
    if (_isDropInOccasion(classifyAcademicEvent(titleA))) return titleA;
    if (_isDropInOccasion(classifyAcademicEvent(titleB))) return titleB;
  } catch (e) { return null; }
  return null;
}

/** An exam sitting, first or resit, by the event types the user can edit (isExam) or the exam vocabulary (X5). */
function _isExamOccasion(title) {
  /* The app's own blocks are never an exam sitting, whatever their title says (2026-09-27, production: the planner's
     "🎯 Exam (2/20) [Concept Synthesis]" study block landed where a lecture's event had gone missing; once the lecture
     came back, "the exam wins over the class" turned the Matris lecture into 85 min of catch-up debt). */
  var t0 = String(title || '');
  if (/^(?:✓\s*Done:\s*)?[🎯🫐📖🔁]/u.test(t0) || (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(t0))) return false;
  try {
    if (typeof classifyAcademicEvent === "function") {
      var cat = classifyAcademicEvent(title);
      if (cat && cat.isExam === true) return true;
    }
    if (typeof isExamTitle === "function" && isExamTitle(title)) return true;
    if (typeof isResitTitle === "function" && isResitTitle(title)) return true;
  } catch (e) { /* not an exam as far as we can tell */ }
  return false;
}

function detectLectureOverlaps(calendar, eventCache, sortedUids, horizonCutoff, props) {
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var overlapMap = JSON.parse(props.getProperty("OVERLAP_PROCESSED_MAP") || "{}");
  var changed = false;

  var cutoff = horizonCutoff || new Date(now.getTime() + 3 * 24 * 3600000);
  var horizonStart = new Date(now.getTime() - 24 * 3600000);

  // Gather lectures from both cache and calendar to ensure no classes are missed
  var lectureMap = {};
  if (sortedUids && eventCache) {
    sortedUids.forEach(function(uid) {
      var ev = eventCache[uid];
      if (ev && ev.getEndTime().getTime() > horizonStart.getTime() && (!cutoff || ev.getStartTime() <= cutoff)) {
        lectureMap[ev.getId()] = ev;
      }
    });
  }
  try {
    calendar.getEvents(horizonStart, cutoff).forEach(function(ev) {
      if (!ev.isAllDayEvent() && (typeof classify === "function" ? classify(ev) === EVENT_TYPE.ACADEMIC : false)) {
        lectureMap[ev.getId()] = ev;
      }
    });
  } catch(e) {}

  var lecturesToCheck = Object.keys(lectureMap).map(function(k) { return lectureMap[k]; });
  // a skipped lecture is owed already, and study placed over it is the point, not a clash
  var skippedLec = (typeof skippedLectureIdSet === 'function') ? skippedLectureIdSet() : {};

  /* ONE CALENDAR READ, NOT TWO PER LECTURE (2026-10-12, the student: "the loading times are ridiculous ... the bar moving
     and never ending"). Each lecture asked the calendar for its whole day (a day off?) and for its own hours (a clash?):
     26 of a replan's 33 calendar reads on the 2026-10-10 snapshot, each a round trip to Google Calendar. Nothing below
     moves an event, so the whole span is read once and each question is answered from it, with getEvents' own rule:
     an event is in a range when it starts before the range ends and ends after it starts. */
  var spanEvents = [];
  if (lecturesToCheck.length) {
    var spanStart = Infinity, spanEnd = -Infinity;
    lecturesToCheck.forEach(function(ev) {
      var s = ev.getStartTime();
      spanStart = Math.min(spanStart, new Date(s.getFullYear(), s.getMonth(), s.getDate()).getTime());
      spanEnd = Math.max(spanEnd, new Date(s.getFullYear(), s.getMonth(), s.getDate(), 23, 59, 59).getTime(), ev.getEndTime().getTime());
    });
    spanEvents = calendar.getEvents(new Date(spanStart), new Date(spanEnd)).map(function(ev) {
      return { ev: ev, s: ev.getStartTime().getTime(), e: ev.getEndTime().getTime() };
    });
  }
  var eventsIn = function(from, to) {
    var a = from.getTime(), b = to.getTime();
    return spanEvents.filter(function(x) { return x.s < b && x.e > a; }).map(function(x) { return x.ev; });
  };

  for (var i = 0; i < lecturesToCheck.length; i++) {
    var lectureEv = lecturesToCheck[i];
    if (!lectureEv) continue;
    if (skippedLec[lectureEv.getId()]) continue;
    // the timetable's cache can point at an event that now holds the app's own block: a block is never a class
    if (typeof isStudyBlockTitle === "function" && isStudyBlockTitle(lectureEv.getTitle() || "")) continue;

    var lecStart = lectureEv.getStartTime();
    var lecEnd = lectureEv.getEndTime();
    var lecTitle = (lectureEv.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
    var lecCourse = _extractCourseTag(lecTitle);
    var lecType = _classifyAcademicType(lecTitle);

    // 1. Check if this lecture falls on a Day Off
    var lecDayStart = new Date(lecStart.getFullYear(), lecStart.getMonth(), lecStart.getDate(), 0, 0, 0);
    var lecDayEnd = new Date(lecStart.getFullYear(), lecStart.getMonth(), lecStart.getDate(), 23, 59, 59);
    var dayAllDay = eventsIn(lecDayStart, lecDayEnd).filter(function(e) { return e.isAllDayEvent(); });
    var isDayOff = dayAllDay.some(function(e) {
      var t = (e.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
      if (/^(?:📋|🔋|🍌\s*Debt:|🚨|📝\s*\d+\s*session)/i.test(t)) return false;
      if (/^🏖️\s*(?:Today|Tomorrow|[A-Za-z]+):\s*Day\s*Off/i.test(t)) return false;
      return (typeof BLOCKING_ALLDAY_TITLE_PATTERN !== 'undefined') && BLOCKING_ALLDAY_TITLE_PATTERN.test(t);
    });

    if (isDayOff) {
      var dayOffKey = "DAY_OFF_MISSED:" + lectureEv.getId();
      if (!overlapMap[dayOffKey]) {
        var durMin = Math.round((lecEnd.getTime() - lecStart.getTime()) / 60000);
        var lecCat = (typeof classifyAcademicEvent === "function") ? classifyAcademicEvent(lecTitle) : null;
        // The fallback used to list `exercise` alongside the lectures, which is
        // the opposite of what the shipped `exercise` type declares
        // (`generatesMissedDebt: false`) and the opposite of what this file's
        // own Tier table says about Övning. It only fires when
        // `classifyAcademicEvent` is missing, so it was a second vocabulary for
        // one question that no test reached — which is how it survived.
        //
        // It now says `lecture` alone, and that is not a narrowing: `lecType`
        // came from `_classifyAcademicType`, which in this same state reads its
        // own list and can return only `exam`, `handledning`, `lab`, `exercise`
        // or `lecture` — never `föreläsning`, which the disjunct here claimed
        // until it was measured. Of those five the shipped table gives debt to
        // `lecture` and to nothing else, so the one id that is left is the whole
        // of the truth this fallback has access to. It cannot consult the type
        // table (the table is what is missing), so it must not pretend to.
        var generatesDebt = lecCat ? lecCat.generatesMissedDebt : (lecType === "lecture");
        if (generatesDebt && durMin > 0) {
          Logger.log("[OVERLAP] 🏖️ Lecture on Day Off: '" + lecTitle + "' (" + durMin + "m). Recording missed lecture debt.");
          if (typeof recordScheduleDebt === "function") {
            recordScheduleDebt(lecCourse || "General", durMin, "Missed lecture (" + lecTitle + ") due to Day Off", "LECTURE_DEBT:" + lectureEv.getId());
          }
          try { lectureEv.removeAllReminders(); } catch(e) {}
        }
        overlapMap[dayOffKey] = { type: "day_off_missed_lecture", minutes: durMin, course: lecCourse, timestamp: now.getTime() };
        changed = true;
      }
      continue;
    }

    // Get all overlapping events for this lecture's time window
    var overlaps = eventsIn(lecStart, lecEnd);

    for (var j = 0; j < overlaps.length; j++) {
      var otherEv = overlaps[j];
      if (otherEv.getId() === lectureEv.getId()) continue;
      if (otherEv.isAllDayEvent()) continue;

      var otherTitle = (otherEv.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "");
      var otherType = classify(otherEv);

      // Skip system banners and study blocks (handled elsewhere)
      if (/^📋|🍌|🚨|📝/i.test(otherTitle)) continue;
      if (otherType === EVENT_TYPE.STUDY_BLOCK) continue;

      // Calculate actual overlap minutes
      var overlapStart = new Date(Math.max(lecStart.getTime(), otherEv.getStartTime().getTime()));
      var overlapEnd = new Date(Math.min(lecEnd.getTime(), otherEv.getEndTime().getTime()));
      var overlapMin = Math.round((overlapEnd.getTime() - overlapStart.getTime()) / 60000);

      if (overlapMin <= 0) continue;

      // Build unique symmetric key based on event IDs to prevent double-counting
      var idA = lectureEv.getId();
      var idB = otherEv.getId();
      var overlapKey = (idA < idB) ? (idA + "__" + idB) : (idB + "__" + idA);
      if (overlapMap[overlapKey] && overlapMap[overlapKey].status !== "awaiting_choice") continue;

      if (otherType === EVENT_TYPE.ACADEMIC) {
        // --- LECTURE ∩ LECTURE ---
        var otherCourse = _extractCourseTag(otherTitle);
        var otherLecType = _classifyAcademicType(otherTitle);

        // ── Which overlaps cost nothing, asked of the type rather than its name ──
        //
        // Two blocks stood here, naming `handledning` and `lab` literally. Two
        // consequences, and both are the thing the type editor exists to stop:
        //
        //   `exercise` / Övning declares `generatesMissedDebt: false` and the
        //   Tier table above lists it with the other two — "Handledning / Labs /
        //   Övning → overlap with lectures = no action". It was not in either
        //   name list, so an övning clashing with a lecture was charged as
        //   missed lecture material. The code disagreed with its own spec, and
        //   the spec was the half that was right.
        //
        //   A type the user creates — "Läsgrupp", "Räknestuga med SI" — could
        //   never get this exemption, because the exemption was the spelling of
        //   two shipped names. The comment above says a created type "has the
        //   rules I want"; for this rule it could not.
        //
        // The declarations below are both in the type table and both editable
        // in the event-type editor. Read together they say: a non-exam occasion
        // that costs nothing when missed may be given up in favour of the other
        // side. An exam declares `generatesMissedDebt: false` as well — missing
        // an exam is a different kind of event, and skipping a lecture because
        // of one really does lose the lecture — so exams are excluded here.
        /* ── AN EXAM IS NOT A LECTURE (X5, user decision D-20) ──
           `classify` types a recognised exam EXAM (handled in its own branch below), but an exam type the user made,
           or one only its title reveals, can arrive here as ACADEMIC and would be treated as a lecture: a "which
           lecture?" choice, and once past, debt to whichever course sorted first. The user: an exam wins over a class
           with no question, and the class becomes catch-up; two exams are never overlap debt (the exam plan asks
           which one is sat, and the other's study moves to its resit: exam_plan.js). Asked BEFORE the drop-in test: a
           type table that does not know an exam title can call it an occasion that loses nothing when missed. */
        var lecIsExam = _isExamOccasion(lecTitle), otherIsExam = _isExamOccasion(otherTitle);
        if (lecIsExam && otherIsExam) {
          Logger.log("[OVERLAP] Two exams overlap (" + lecTitle + " ∩ " + otherTitle + "): no debt; the exam plan asks which one you sit.");
          overlapMap[overlapKey] = { type: "exam_exam", minutes: overlapMin, timestamp: now.getTime() };
          changed = true;
          continue;
        }
        if (lecIsExam || otherIsExam) {
          var missedEv = lecIsExam ? otherEv : lectureEv;
          var missedTitle = lecIsExam ? otherTitle : lecTitle;
          var missedCourse = lecIsExam ? otherCourse : lecCourse;
          var examTitle = lecIsExam ? lecTitle : otherTitle;
          Logger.log("[OVERLAP] Exam wins: '" + examTitle + "' over '" + missedTitle + "' (" + overlapMin + "m), the class becomes catch-up.");
          if (typeof recordScheduleDebt === "function") {
            recordScheduleDebt(missedCourse || "General", overlapMin, "Missed class (" + missedTitle + ") for the exam: " + examTitle, "LECTURE_DEBT:" + missedEv.getId());
          }
          try { missedEv.removeAllReminders(); } catch(e) {}
          overlapMap[overlapKey] = { type: "exam_lecture", minutes: overlapMin, debtCourse: missedCourse, timestamp: now.getTime() };
          changed = true;
          continue;
        }

        /* ONE COURSE IS NOT TWO (2026-09-30, the student: "why am I getting 'which lecture did you go to' for Matris,
           MATRIS"). Two feeds gave "Matris · Föreläsning" and "MATRIS · Föreläsning" at the same time: the same course
           under two spellings, compared as two, so the app asked which of them was attended. Two lectures of ONE course
           at the same time are never a choice between courses: no question, no debt, both stay. */
        if (_sameCourseTag(lecCourse, otherCourse)) {
          Logger.log("[OVERLAP] Same course twice (" + lecTitle + " ∩ " + otherTitle + "): no question, no debt.");
          overlapMap[overlapKey] = { type: "same_course_skip", minutes: overlapMin, timestamp: now.getTime() };
          changed = true;
          continue;
        }

        var otherCats = _dropInSelfOrOther(lecTitle, otherTitle);
        /* A DROP-IN THE COURSE DEMANDS IS NOT ONE (Q117): a seminar that is a step of a course plan ranked expected or
           required (the assignment's workshop) is not "come when you like": the pair is decided like two lectures. */
        if (otherCats && typeof momentRankOfEvent === "function"
            && Math.max(momentRankOfEvent({ ev: lectureEv, course: lecCourse }) || 0, momentRankOfEvent({ ev: otherEv, course: otherCourse }) || 0) >= 3) otherCats = null;
        if (otherCats) {
          // `drop_in_skip` rather than `handledning_skip`, which is what stood
          // here and named the one type that used to confer the exemption. The
          // log line below has printed the actual occasion since the exemption
          // was generalised; this label had not caught up, so a reader of the
          // stored map — or of the next person to edit this branch — would take
          // the exemption for handledning-specific and reintroduce the name
          // lists that were just removed. The value is a marker only: nothing
          // reads these strings to decide anything (the only `type` values any
          // code tests for are `lecture_choice` and `lecture_lecture`), which is
          // exactly why it must not be the place a wrong idea survives.
          var dropInReason = (lecCourse === otherCourse) ? "same_course_skip" : "drop_in_skip";
          Logger.log("[OVERLAP] Skipping overlap with a drop-in occasion ('" + otherCats
            + "'): " + lecTitle + " ∩ " + otherTitle);
          overlapMap[overlapKey] = { type: dropInReason, minutes: overlapMin, timestamp: now.getTime() };
          changed = true;
          continue;
        }

        // Two actual lectures overlap!
        var dateStr = Utilities.formatDate(lecStart, Session.getScriptTimeZone(), "yyyy-MM-dd");
        var timeStr = Utilities.formatDate(lecStart, Session.getScriptTimeZone(), "HH:mm");
        var conflictTimeKey = dateStr + "_" + timeStr;
        var choiceKey = "LECTURE_CHOICE_" + conflictTimeKey;
        var userChoice = props.getProperty(choiceKey) || props.getProperty("LECTURE_CHOICE_" + dateStr);
        /* THE LADDER ANSWERS FIRST (Q117, moments.js): the student's own "Go to this instead", or a class ranked higher (an
           assignment's workshop over an ordinary lecture). Only the same rank is left to ask, as before. */
        if (!userChoice && typeof momentWinnerBetween === "function") {
          var ladderWin = momentWinnerBetween({ ev: lectureEv, course: lecCourse }, { ev: otherEv, course: otherCourse });
          if (ladderWin) userChoice = ladderWin === lectureEv.getId() ? lecCourse : otherCourse;
        }

        // Record conflict in active conflicts map so Daily Briefing & Web App display it
        var pendingConflicts = JSON.parse(props.getProperty("PENDING_LECTURE_CONFLICTS") || "{}");
        if (!pendingConflicts[conflictTimeKey]) {
          pendingConflicts[conflictTimeKey] = {
            key: conflictTimeKey,
            date: dateStr,
            time: timeStr,
            courses: [lecCourse, otherCourse],
            titles: [lecTitle, otherTitle],
            overlapMin: overlapMin,
            chosen: userChoice || null
          };
          props.setProperty("PENDING_LECTURE_CONFLICTS", JSON.stringify(pendingConflicts));
        }

        if (userChoice) {
          var cleanChoice = userChoice.trim();
          if (cleanChoice.toLowerCase() === "none" || cleanChoice.toLowerCase() === "skip_both" || cleanChoice.toLowerCase() === "both_skipped") {
            Logger.log("[OVERLAP] User skipped both lectures at " + conflictTimeKey);
            if (typeof recordScheduleDebt === "function") {
              recordScheduleDebt(lecCourse, overlapMin, "Skipped lecture: " + lecTitle);
              recordScheduleDebt(otherCourse, overlapMin, "Skipped lecture: " + otherTitle);
            }
            try { lectureEv.removeAllReminders(); } catch(e) {}
            try { otherEv.removeAllReminders(); } catch(e) {}
            overlapMap[overlapKey] = { type: "lecture_choice", attended: "none", minutes: overlapMin, timestamp: now.getTime() };
            changed = true;
          } else if (cleanChoice.toLowerCase() === (lecCourse || "").toLowerCase()) {
            Logger.log("[OVERLAP] User confirmed attending " + lecCourse + ", skipping " + otherCourse);
            if (typeof recordScheduleDebt === "function") {
              recordScheduleDebt(otherCourse, overlapMin, "Missed lecture (" + otherTitle + ") - attended " + lecCourse, "LECTURE_DEBT:" + otherEv.getId());
            }
            try { otherEv.removeAllReminders(); } catch(e) {}
            overlapMap[overlapKey] = { type: "lecture_choice", attended: lecCourse, skipped: otherCourse, minutes: overlapMin, timestamp: now.getTime() };
            changed = true;
          } else if (cleanChoice.toLowerCase() === (otherCourse || "").toLowerCase()) {
            Logger.log("[OVERLAP] User confirmed attending " + otherCourse + ", skipping " + lecCourse);
            if (typeof recordScheduleDebt === "function") {
              recordScheduleDebt(lecCourse, overlapMin, "Missed lecture (" + lecTitle + ") - attended " + otherCourse, "LECTURE_DEBT:" + lectureEv.getId());
            }
            try { lectureEv.removeAllReminders(); } catch(e) {}
            overlapMap[overlapKey] = { type: "lecture_choice", attended: otherCourse, skipped: lecCourse, minutes: overlapMin, timestamp: now.getTime() };
            changed = true;
          }
        } else {
          // No user choice made yet
          var isPast = (now.getTime() > lecEnd.getTime() + 2 * 3600000);
          if (isPast) {
            var debtCourse = [lecCourse, otherCourse].sort()[0] || "General";
            Logger.log("[OVERLAP] Past unresolved lecture overlap: defaulting debt to " + debtCourse);
            if (typeof recordScheduleDebt === "function") {
              recordScheduleDebt(debtCourse, overlapMin, "Lecture overlap: " + lecTitle + " ∩ " + otherTitle);
            }
            overlapMap[overlapKey] = { type: "lecture_lecture", minutes: overlapMin, debtCourse: debtCourse, timestamp: now.getTime() };
            changed = true;
          } else {
            Logger.log("[OVERLAP] Active lecture conflict at " + conflictTimeKey + ": awaiting choice between " + lecCourse + " and " + otherCourse);
            overlapMap[overlapKey] = { type: "lecture_lecture", status: "awaiting_choice", minutes: overlapMin, courses: [lecCourse, otherCourse], timestamp: now.getTime() };
            changed = true;
          }
        }

      } else if (otherType === EVENT_TYPE.EXAM) {
        // --- EXAM ∩ CLASS (X5, D-20) --- the exam wins with no question; the class's overlapping minutes become
        // catch-up for the class's own course. (Before, an EXAM-typed event matched no branch here: the class you
        // miss for an exam was simply lost, never caught up.)
        Logger.log("[OVERLAP] Exam wins: '" + otherTitle + "' over '" + lecTitle + "' (" + overlapMin + "m), the class becomes catch-up.");
        if (typeof recordScheduleDebt === "function") {
          recordScheduleDebt(lecCourse || "General", overlapMin, "Missed class (" + lecTitle + ") for the exam: " + otherTitle, "LECTURE_DEBT:" + lectureEv.getId());
        }
        try { lectureEv.removeAllReminders(); } catch(e) {}
        overlapMap[overlapKey] = { type: "exam_lecture", minutes: overlapMin, debtCourse: lecCourse, timestamp: now.getTime() };
        changed = true;
      } else if (otherType === EVENT_TYPE.MANUAL && _isExamOccasion(lecTitle)) {
        // --- USER EVENT ∩ EXAM (X5) --- an exam is not material to catch up on: no debt, and its reminder stays
        Logger.log("[OVERLAP] Your event '" + otherTitle + "' overlaps the exam '" + lecTitle + "': no catch-up is recorded for an exam.");
        overlapMap[overlapKey] = { type: "exam_user_event", minutes: overlapMin, timestamp: now.getTime() };
        changed = true;
      } else if (otherType === EVENT_TYPE.MANUAL) {
        // --- USER EVENT ∩ LECTURE ---
        // User event always wins. Silence lecture notification, create course debt.
        Logger.log("[OVERLAP] 👤 User event ∩ Lecture: '" + otherTitle + "' overlaps with '" + lecTitle +
                   "' by " + overlapMin + "m. Silencing lecture and recording debt.");

        // Silence the lecture's notification (user event takes priority)
        try {
          lectureEv.removeAllReminders();
        } catch(e) {}

        // Record missed lecture material as course debt
        if (typeof recordScheduleDebt === "function") {
          recordScheduleDebt(lecCourse || "General", overlapMin,
            "Missed lecture (" + lecTitle + ") due to user event: " + otherTitle, "LECTURE_DEBT:" + lectureEv.getId());
        }

        overlapMap[overlapKey] = { type: "user_event_lecture", minutes: overlapMin, debtCourse: lecCourse, timestamp: now.getTime() };
        changed = true;
      }
      // Note: Study blocks overlapping lectures are already handled by processStudyBlock / evictCollidedCatchupBlocks
    }
  }

  // Prune old overlap records (older than 7 days) to keep the map small
  var pruneThreshold = now.getTime() - 7 * 24 * 3600000;
  for (var ok in overlapMap) {
    var rec = overlapMap[ok];
    if (rec && rec.timestamp && rec.timestamp < pruneThreshold) {
      delete overlapMap[ok];
      changed = true;
    }
  }

  if (changed) {
    props.setProperty("OVERLAP_PROCESSED_MAP", JSON.stringify(overlapMap));
  }

  // Prune stale lecture conflicts and choice keys older than 7 days
  pruneStaleConflicts(props);
}

/**
 * Prunes stale lecture conflicts and choice keys older than 7 days from ScriptProperties.
 */
function pruneStaleConflicts(props) {
  if (!props) props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
  if (!props) return { prunedConflicts: 0, prunedChoices: 0 };
  var cutoff7d = new Date(((typeof Clock !== 'undefined') ? Clock.now().getTime() : Date.now()) - 7 * 24 * 3600000);
  var prunedConflicts = 0;
  var prunedChoices = 0;

  // 1. Prune PENDING_LECTURE_CONFLICTS
  try {
    var raw = props.getProperty("PENDING_LECTURE_CONFLICTS");
    if (raw) {
      var conflicts = JSON.parse(raw);
      var changed = false;
      for (var ck in conflicts) {
        var conf = conflicts[ck];
        var confDate = conf.date ? new Date(conf.date) : (conf.timestamp ? new Date(conf.timestamp) : null);
        if (!confDate && ck.indexOf("_") !== -1) {
          confDate = new Date(ck.split("_")[0]);
        }
        if (confDate && !isNaN(confDate.getTime()) && confDate < cutoff7d) {
          delete conflicts[ck];
          prunedConflicts++;
          changed = true;
        }
      }
      if (changed) {
        props.setProperty("PENDING_LECTURE_CONFLICTS", JSON.stringify(conflicts));
      }
    }
  } catch (e) {
    Logger.log("⚠️ Failed to prune PENDING_LECTURE_CONFLICTS: " + e);
  }

  // 2. Prune LECTURE_CHOICE_* property keys
  try {
    var allKeys = (typeof props.getKeys === "function")
      ? props.getKeys()
      : (typeof props.getProperties === "function" ? Object.keys(props.getProperties()) : []);
    allKeys.forEach(function (k) {
      if (k.indexOf("LECTURE_CHOICE_") === 0) {
        var datePart = k.replace("LECTURE_CHOICE_", "").split("_")[0];
        var d = new Date(datePart);
        if (d && !isNaN(d.getTime()) && d < cutoff7d) {
          props.deleteProperty(k);
          prunedChoices++;
        }
      }
    });
  } catch (e) {
    Logger.log("⚠️ Failed to prune LECTURE_CHOICE keys: " + e);
  }

  return { prunedConflicts: prunedConflicts, prunedChoices: prunedChoices };
}

/**
 * Extracts the course tag from a lecture title.
 * Handles both "Course · Type" and "[Course] Type" formats. The tag is whatever
 * the title carries — no course name is known here.
 */
/* ============================================================
   PREPARATION LENGTH — resolved once per (course, event type)
   ============================================================
   A pre-read's length is a policy now, not a per-event calculation, so it is
   resolved once per course-and-type rather than once per event: resolvePolicy
   walks the whole container chain and reads sharded properties, while Module 2
   runs over every academic event in the window. Cleared at the start of each
   run so a settings change takes effect on the next pass.
   ============================================================ */
var _prepPolicyMemo = {};
function _resetPrepPolicyMemo() { _prepPolicyMemo = {}; }

function _prepPolicyFor(ev, uid, cat) {
  var title = (typeof stripTags === "function") ? stripTags(ev.getTitle()) : ev.getTitle();
  var course = (typeof extractCourseTag === "function") ? extractCourseTag(ev.getTitle()) : null;
  var ov = (typeof getOverrideRecord === "function") ? getOverrideRecord(uid) : null;

  // A per-event override is the one tier a memo cannot share between events.
  //
  // The test used to be the hardcoded pair `prereadMins` / `reviewMins`, so an
  // override that set any OTHER registered knob was answered from the memo:
  // the edit was stored, the Inspector showed it, and the engine used the
  // course's value instead. That is the shape the registry's own
  // `_looksLikeRuleBag` was written to end ("a hardcoded list of seven key
  // names, so an override that set anything else — a chunk length, a break, a
  // taper window — was silently discarded"), and it is the same list, so it is
  // asked of the same function rather than kept as a second copy. The
  // fallback preserves the old pair for a harness that has not published
  // rules.js onto its scope, where a bare call would throw.
  var ovIsRuleBag = (typeof _looksLikeRuleBag === 'function')
    ? _looksLikeRuleBag(ov)
    : (ov && (ov.prereadMins !== undefined || ov.reviewMins !== undefined));
  if (ov && ovIsRuleBag) {
    return resolvePolicy(uid, course, null, ov, title);
  }
  var mk = String(course || "") + "|" + String((cat && cat.id) || "");
  if (Object.prototype.hasOwnProperty.call(_prepPolicyMemo, mk)) return _prepPolicyMemo[mk];
  var pol = resolvePolicy(uid, course, null, null, title);
  _prepPolicyMemo[mk] = pol;
  return pol;
}

/**
 * The length of a preparation block, from the one function that decides it.
 *
 * The inline version this replaces clamped the placer's own guess into the
 * event type's band and never consulted the user's setting at all, which is why
 * the Inspector could show 20 minutes for a block the calendar placed at 23.
 */
function _prepLengthMin(policy, cat, kind, classDurationMin, fatigue) {
  if (typeof resolveBlockLengthMin === "function") {
    return resolveBlockLengthMin(policy, kind, classDurationMin, fatigue, cat).durationMin;
  }
  // Degraded path: no rules.js in scope (Node modules do not share one global
  // scope the way Apps Script files do, so this is reachable in a test harness
  // that forgot to assign the modules onto globalThis).
  var lo = cat && cat[kind + "MinMin"], hi = cat && cat[kind + "MaxMin"];
  return Math.min(hi || 30, Math.max(lo || 20, computeBlockDurationMin(classDurationMin, kind, fatigue)));
}

/**
 * The same length, with the account of how it was decided.
 *
 * `_prepLengthMin` above keeps only `.durationMin` and drops `source`, `wanted`,
 * `band` and `clamped` — which is the whole answer to "who chose this length,
 * and was it what the engine wanted?". It is returned here rather than
 * recomputed so the number the account describes is the number the block got.
 *
 * The degraded path (no rules.js in scope) reports no account rather than a
 * guessed one: an invented `source` would be worse than an absent one.
 *
 * @returns {{durationMin:number, source:string, wanted:number, band:Object, clamped:boolean}|null}
 */
function _prepLengthDecision(policy, cat, kind, classDurationMin, fatigue) {
  if (typeof resolveBlockLengthMin !== "function") return null;
  var out = resolveBlockLengthMin(policy, kind, classDurationMin, fatigue, cat);
  return (out && typeof out.durationMin === 'number') ? out : null;
}

function _extractCourseTag(title) {
  /* ── THE NICKNAME IS RESOLVED FIRST, BEFORE ANY PARSER SEES IT ───────────
     Not after, which is what this did on the first attempt and what a probe
     caught. `extractCourseTag` accepts the `Tag · Rest` form only when the tag
     is an ENROLLED course -- `isEnrolledCourseTag` is a membership test against
     the containers, and a nickname is by definition not one of them. So a
     nickname-led title reaches that gate, fails it, falls through the structural
     code matchers, and comes back `"General"`. Resolving afterwards would be
     resolving "General", which maps to nothing.

     Peeling the token off the front and asking the nickname index directly is
     what puts the raw tag back in front of the parser as its input rather than
     after it as a repair. The fallback below is unchanged for every title that
     is not nickname-led, so nothing that worked before moves. */
  var clean = String(title == null ? '' : title)
    .replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST-[^\]]+)\]\s*/i, '').trim();
  var lead = clean.match(/^\[([^\]]+)\]/) || clean.match(/^([^·]+?)\s*·/);
  if (lead && typeof resolveCourseTagFromTitleToken === "function") {
    var token = lead[1].trim();
    var resolvedLead = resolveCourseTagFromTitleToken(token);
    /* `!==` on purpose: a token that resolves to itself is a tag or an unknown
       word, and both should go through the full parser below rather than
       short-circuiting to something the parser might have read differently. */
    if (resolvedLead !== token) return resolvedLead;
  }

  var raw = (typeof extractCourseTag === "function")
    ? extractCourseTag(title)
    : _extractCourseTagFallback(title);
  return (typeof resolveCourseTagFromTitleToken === "function")
    ? resolveCourseTagFromTitleToken(raw) : raw;
}

/** The parser used when `extractCourseTag` from rules.js is not in scope. */
function _extractCourseTagFallback(title) {
  if (!title) return "General";
  var clean = title.replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST-[^\]]+)\]\s*/i, '').trim();
  var dotMatch = clean.match(/^([^·]+)\s*·/i);
  if (dotMatch) {
    var dTag = dotMatch[1].trim();
    if (dTag && !/^(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST|S)$/i.test(dTag)) return dTag;
  }
  var bracketMatch = clean.match(/^\[([^\]]+)\]/i);
  if (bracketMatch) {
    var bTag = bracketMatch[1].trim();
    if (bTag && !/^(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST|S)$/i.test(bTag)) return bTag;
  }
  var parenMatch = clean.match(/\(([A-Za-z0-9_]{2,8})\)/);
  if (parenMatch && !/^(?:EXAM|TEST|RETAKE|NEW|OLD)$/i.test(parenMatch[1])) return parenMatch[1].trim();
  var codeMatch = clean.match(/\b([1-5][A-Za-z]{2,4}\d{2,4}|[A-Za-z]{2,4}\d{3,4}[A-Za-z]?)\b/);
  if (codeMatch && !/^(?:EXAM|TEST|DATE|TIME|ROOM)$/i.test(codeMatch[1])) return codeMatch[1].trim().toUpperCase();
  return "General";
}

/**
 * Classifies an academic event as exam, lecture, handledning, lab, etc.
 * based on the Swedish/English type suffix.
 */
function _classifyAcademicType(title) {
  /* The type table decides (rules.js). The substring fallback that stood here ("exam" anywhere, so
     "Examensarbete" and "Genomgång inför tentamen" were exams) is retired in P3-2. */
  if (typeof classifyAcademicEvent !== "function") return "lecture";
  return classifyAcademicEvent(title).id;
}

/**
 * Applies user lecture choice for an overlapping lecture collision (Option A).
 *
 * @param {string} conflictKey - e.g. "2026-09-04_13:00" or date string
 * @param {string} choice - the course tag to keep, or "none" / "skip_both"
 */
function applyLectureChoice(conflictKey, choice) {
  var props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
  if (!props) return { error: "PropertiesService not available" };
  choice = (choice || "").trim();
  
  // Save user choice
  props.setProperty("LECTURE_CHOICE_" + conflictKey, choice);

  var pendingConflicts = JSON.parse(props.getProperty("PENDING_LECTURE_CONFLICTS") || "{}");
  for (var k in pendingConflicts) {
    if (k === conflictKey || k.indexOf(conflictKey) !== -1 || conflictKey.indexOf(k) !== -1) {
      pendingConflicts[k].chosen = choice;
      break;
    }
  }
  props.setProperty("PENDING_LECTURE_CONFLICTS", JSON.stringify(pendingConflicts));

  var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  /* B-21 (resolved 2026-09-25): a getStudyBlockMap()/saveStudyBlockMap() pair stood here. Neither function exists
     anywhere, so the map was always {} and the loop over it did nothing; since P2-4a the satellite records it meant
     are session records (satellite:true), which the sessionMap loop below already removes. Deleted, not revived. */
  var sessionMap = (typeof getSessionMap === "function") ? getSessionMap() : {};

  // Extract date safely (handles SIM-2027-01-18-1300 and 2027-01-18_1300)
  var dateMatch = conflictKey.match(/(\d{4})-(\d{2})-(\d{2})/);
  var dayStart = null;
  var dayEnd = null;
  if (dateMatch) {
    var year = parseInt(dateMatch[1], 10);
    var month = parseInt(dateMatch[2], 10) - 1;
    var day = parseInt(dateMatch[3], 10);
    dayStart = new Date(year, month, day, 0, 0, 0);
    dayEnd = new Date(year, month, day, 23, 59, 59);
    props.setProperty("LECTURE_CHOICE_" + dateMatch[0], choice);
  } else {
    var nowD = (typeof Clock !== "undefined") ? Clock.now() : new Date();
    dayStart = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate(), 0, 0, 0);
    dayEnd = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate(), 23, 59, 59);
  }
  var curNowMs = (typeof Clock !== "undefined") ? Clock.now().getTime() : Date.now();
  var targetCutoff = new Date(Math.max(curNowMs + 3 * 24 * 3600000, dayEnd.getTime() + 24 * 3600000));

  // Reset overlap map for this conflict so detectLectureOverlaps re-evaluates cleanly
  var overlapMap = JSON.parse(props.getProperty("OVERLAP_PROCESSED_MAP") || "{}");
  for (var ok in overlapMap) {
    if (overlapMap[ok].type && (overlapMap[ok].type === "lecture_choice" || overlapMap[ok].type === "lecture_lecture")) {
      delete overlapMap[ok];
    }
  }
  props.setProperty("OVERLAP_PROCESSED_MAP", JSON.stringify(overlapMap));

  // If a course is skipped (or both), remove its pre-read and review blocks from this day
  var timedEvents = calendar.getEvents(dayStart, dayEnd).filter(function(e) { return !e.isAllDayEvent(); });
  timedEvents.forEach(function(ev) {
    var title = ev.getTitle() || "";
    var isPreReadOrReview = /^(?:\[TEST-[^\]]+\]\s*)?(?:📖\s*Pre-Read|🔁\s*Review|\[PRE-READ\]|\[REVIEW\])/i.test(title);
    if (!isPreReadOrReview) return;

    var cleanTitle = (typeof stripTags === "function" ? stripTags(title) : title).replace(/^\[TEST-[^\]]+\]\s*/i, "").trim();
    var courseTag = "";
    var preRevMatch = title.match(/^(?:\[TEST-[^\]]+\]\s*)?(?:📖\s*Pre-Read|🔁\s*Review|\[PRE-READ\]|\[REVIEW\])\s*·\s*([^:·\n]+)/i);
    if (preRevMatch) {
      courseTag = preRevMatch[1].trim();
    } else {
      courseTag = (typeof _extractCourseTag === "function" ? _extractCourseTag(cleanTitle) : "") || cleanTitle.split(":")[0].trim();
    }

    var shouldDelete = false;
    var cleanChoice = choice.toLowerCase();

    if (cleanChoice === "none" || cleanChoice === "skip_both" || cleanChoice === "both_skipped") {
      shouldDelete = true;
    } else if (courseTag && courseTag.toLowerCase() !== cleanChoice) {
      shouldDelete = true;
    }

    if (shouldDelete) {
      var evId = ev.getId();
      for (var sk in sessionMap) {
        if (sessionMap[sk] && (sessionMap[sk].eventId === evId || sessionMap[sk].calendarEventId === evId)) delete sessionMap[sk];
      }
      try { ev.deleteEvent(); } catch(e) {}
    }
  });

  if (typeof saveSessionMap === "function") saveSessionMap(sessionMap);

  // Generate pre-read and review study blocks for the confirmed lecture
  if (typeof generateNearTermStudyBlocks === "function") {
    try { generateNearTermStudyBlocks(); } catch(ge) {}
  }

  // Run overlap detection to ingest debt for the skipped course with extended horizon
  detectLectureOverlaps(calendar, {}, [], targetCutoff, props);

  // Schedule blueberry catchup blocks for the newly incurred debt
  /* One call, not two. The first of the two passed `{ targetTestDay:
     dayStart }` and the second passed nothing -- but `targetTestDay` is
     read nowhere in `module5b_debt.js`, so the two calls were the same
     call, and the second one re-solved the week the first had just
     committed. */
  if (typeof scheduleDebtCatchupBlocks === "function") {
    scheduleDebtCatchupBlocks();
  }

  // Refresh Daily Focus Briefing card
  if (typeof ensureDailyFatiguePlaceholders === "function") {
    ensureDailyFatiguePlaceholders(calendar, 3);
  }

  return {
    status: "success",
    conflictKey: conflictKey,
    choice: choice,
    message: (choice.toLowerCase() === "none" || choice.toLowerCase() === "skip_both")
      ? "Skipped both lectures. Recovery blocks scheduled for both."
      : "Attendance confirmed for " + choice + ". Pre-read/review active; catch-up recovery scheduled for other class."
  };
}
/**
 * The pending lecture conflicts, as a list a client can render and answer.
 *
 * `detectLectureOverlaps` has always recorded these. `PENDING_LECTURE_CONFLICTS`
 * is written at :1456 with the comment "so Daily Briefing & Web App display it",
 * and the Daily Briefing half is true — :1042 builds three `choose_lecture`
 * links into the email. The Web App half was never built: `webapp.html` does not
 * mention this property, or `choose_lecture`, or `PENDING_LECTURE_CONFLICTS`,
 * anywhere. So a clash the user was emailed about could not be seen or answered
 * inside the app, and a clash whose email he had lost could not be answered at
 * all — the only route to `applyLectureChoice` was a link in an old message.
 *
 * Read-only. This reports what `applyLectureChoice` is able to answer; it
 * decides nothing and writes nothing.
 *
 * Each entry carries its conflict `key`, because that string is
 * `applyLectureChoice`'s first argument and the client must send back the same
 * one. `chosen` is returned exactly as stored — a course name, or "none" — so a
 * clash already answered reads as answered in the panel rather than vanishing
 * before the next generator pass gets round to consuming it.
 */
/* Two course tags that name one course: the same letters in any case, or a code linked to the other (Courses > Also known as). */
function _sameCourseTag(a, b) {
  var x = String(a == null ? "" : a).trim().toUpperCase(), y = String(b == null ? "" : b).trim().toUpperCase();
  if (!x || !y || x === "GENERAL" || y === "GENERAL") return false;
  if (x === y) return true;
  try {
    if (typeof courseForLinkedCode === "function") {
      var lx = courseForLinkedCode(a), ly = courseForLinkedCode(b);
      var cx = String(lx || a).trim().toUpperCase(), cy = String(ly || b).trim().toUpperCase();
      if (cx === cy) return true;
    }
  } catch (e) { /* the plain comparison stands */ }
  return false;
}

function getPendingLectureConflicts() {
  var props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
  if (!props) return { status: "error", message: "PropertiesService not available", conflicts: [] };

  var map;
  try {
    map = JSON.parse(props.getProperty("PENDING_LECTURE_CONFLICTS") || "{}");
  } catch (e) {
    // A corrupt property must not take the panel down with it. An empty list is
    // a state the client already has to render, and `unreadable` says why it is
    // empty rather than letting a parse failure masquerade as "no clashes".
    return { status: "success", conflicts: [], count: 0, unreadable: true };
  }

  var out = [];
  for (var k in map) {
    if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
    var c = map[k] || {};
    // a clash recorded before one course under two spellings was recognised ("Matris" / "MATRIS"): nothing to choose
    if (c.courses && c.courses.length === 2 && _sameCourseTag(c.courses[0], c.courses[1])) continue;
    // a clash recorded when planner blocks were taken for classes ("🎯 Deep Work · AI: Before the workshop"): not a lecture
    if (c.titles && c.titles.some(function(t) { return typeof isStudyBlockTitle === "function" && isStudyBlockTitle(t); })) continue;
    out.push({
      key: c.key || k,
      date: c.date || "",
      time: c.time || "",
      courses: c.courses || [],
      titles: c.titles || [],
      overlapMin: c.overlapMin || 0,
      chosen: c.chosen || null,
      answered: !!c.chosen
    });
  }

  /* Unanswered first, then chronological.
     Unanswered first because those are the ones with something left to do — a
     clash from three days ago that was never answered is still owed a decision,
     and after two hours past its end the generator defaults it to debt on one
     course at :1499, so leaving it buried under answered rows loses the choice
     silently. Chronological within each group because the key is
     "yyyy-MM-dd_HH:mm", which sorts by occurrence as a plain string, so this
     needs no parsed date per row. */
  out.sort(function(a, b) {
    if (a.answered !== b.answered) return a.answered ? 1 : -1;
    var ka = a.key || "", kb = b.key || "";
    if (ka === kb) return 0;
    return ka < kb ? -1 : 1;
  });

  return { status: "success", conflicts: out, count: out.length };
}

// ── Module exports for Node.js testing ──
// This file had none, so every function in it was unreachable from a test —
// which is why the pre-read and review placement paths, the two that decide
// where preparation goes relative to a lecture, had no coverage of their own.
// `processStudyBlock` is the single writer for both, so exporting it is what
// lets a test place a block for real and read back the record it wrote.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    detectLectureOverlaps: detectLectureOverlaps,
    getPendingLectureConflicts: getPendingLectureConflicts,
    // Exported as a PAIR on purpose. `_prepLengthMin` is the number and
    // `_prepLengthDecision` is the number plus the account of how it was
    // decided, and the difference between them is the whole assertion: a test
    // that can only reach one of them cannot tell a placer that kept its
    // reasoning from one that threw it away.
    _prepLengthMin: _prepLengthMin,
    _prepLengthDecision: _prepLengthDecision,
    _isDropInOccasion: _isDropInOccasion,
    _dropInSelfOrOther: _dropInSelfOrOther,
    /* Exported because the bug it had was invisible from the outside: a marked
       title was rewritten to the unmarked one, and the only way to state that
       as an assertion is to hand it a fake event and read what it wrote. */
    selfRepairTitle: selfRepairTitle,
    /* The two halves of a satellite title: what course it resolves to, and
       how it is spelled. A test that could reach only one could not tell a
       nickname that renders correctly from one that renders correctly by
       accident while resolving to the wrong course. */
    _extractCourseTag: _extractCourseTag,
    formatStudyTitle: formatStudyTitle,
    processStudyBlock: processStudyBlock,
    // The satellite table and the loop that walks it. Exported as the TABLE,
    // not as a pair of named pipelines: a guard that can only reach two names
    // cannot tell a general pass from two hardcoded ones, which is exactly the
    // distinction every assertion below turns on.
    SATELLITE_KINDS: SATELLITE_KINDS,
    getSatelliteKind: getSatelliteKind,
    getSatelliteKindForTitle: getSatelliteKindForTitle,
    processSatellites: processSatellites,
    processSatelliteChain: processSatelliteChain,
    _satelliteFlag: _satelliteFlag,
    _satelliteGateFlag: _satelliteGateFlag,
    SATELLITE_KINDS_DECLARED_PROP: SATELLITE_KINDS_DECLARED_PROP,
    declaredSatelliteRows: declaredSatelliteRows,
    writeDeclaredSatellites: writeDeclaredSatellites,
    upsertDeclaredSatellite: upsertDeclaredSatellite,
    removeDeclaredSatellite: removeDeclaredSatellite,
    _declaredSatelliteRefusal: _declaredSatelliteRefusal,
    declaredSatelliteKinds: declaredSatelliteKinds,
    allSatelliteKinds: allSatelliteKinds,
    resolveDeclaredSatellite: resolveDeclaredSatellite,
    _reapSatelliteBlock: _reapSatelliteBlock,
    _isDayOffFor: _isDayOffFor,
    _satelliteCollisionSkipped: _satelliteCollisionSkipped,
    // Both names, deliberately: the alias is what the other files still call,
    // and exporting only the new name would make a suite that reaches for the
    // old one read as "the function vanished" rather than "it was renamed".
    syncLectureSatellites: syncLectureSatellites,
    generateNearTermStudyBlocks: syncLectureSatellites,
    NEAR_TERM_DAYS: NEAR_TERM_DAYS,
    TESTING_MODE: TESTING_MODE,
    TEST_PREFIX: TEST_PREFIX
  };
}
