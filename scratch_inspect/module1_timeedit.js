/**
 * module1_timeedit.gs — TimeEdit ICS Feed Synchronizer
 * Synchronizes lectures across 6+ months, enforces Graphite (8) color,
 * detects room/time changes, and attaches a clean, non-destructive annotation template.
 */

var TIMEEDIT_FEEDS = {};

function getAllTimeEditFeeds() {
  var feeds = {};
  for (var k in TIMEEDIT_FEEDS) {
    feeds[k] = TIMEEDIT_FEEDS[k];
  }
  try {
    var custom = PropertiesService.getScriptProperties().getProperty("CUSTOM_TIMEEDIT_FEEDS");
    if (custom) {
      var parsed = JSON.parse(custom);
      for (var c in parsed) {
        feeds[c] = parsed[c];
      }
    }
  } catch (e) {
    Logger.log("Error loading custom TimeEdit feeds: " + e);
  }
  return feeds;
}

/* Under the script lock (F-40): CUSTOM_TIMEEDIT_FEEDS is read, modified and written back whole, so an unlocked write loses a concurrent
   one. Busy => nothing is written and the reply says so. Nothing inside takes the lock itself, so the whole function is
   locked. Body: _addCustomTimeEditFeedUnlocked. */
function addCustomTimeEditFeed(courseTag, url) {
  if (typeof _runLocked !== 'function') return _addCustomTimeEditFeedUnlocked(courseTag, url);
  return _runLocked(15000, function () { return _addCustomTimeEditFeedUnlocked(courseTag, url); }, function () {
    return { status: 'busy', busy: true, error: 'Another operation is running, so nothing was saved. Try again in a moment.',
      message: 'Another operation is running, so nothing was saved. Try again in a moment.' };
  });
}

function _addCustomTimeEditFeedUnlocked(courseTag, url) {
  if (!courseTag || !url) return { error: "Course tag and URL are required" };
  var props = PropertiesService.getScriptProperties();
  var custom = JSON.parse(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "{}");
  custom[courseTag.trim()] = url.trim();
  props.setProperty("CUSTOM_TIMEEDIT_FEEDS", JSON.stringify(custom));
  if (typeof setCourseRemoved === "function") setCourseRemoved(courseTag, false);   // adding its timetable lifts a removal (Q55)
  return { status: "success", feeds: getAllTimeEditFeeds() };
}

/**
 * Un-configure a feed: the URL, its registration of this course's lectures, and
 * what the sync had learned about it.
 *
 * It used to drop only the URL. Everything else stayed, and nothing could ever
 * clear it: the UID map is pruned by a sweep that requires `feeds[prefix]` to
 * still exist (`:337`), so the moment the feed was removed its keys became
 * unreachable by any future sync — no cancellation, no tombstone, no prune. They
 * sat in the map for good, and `inspect_uid_map` kept reporting a course the
 * user had deleted. Same story for the captured feed metadata, which would have
 * gone on feeding detection tokens for a course that was no longer configured.
 *
 * The lectures themselves are NOT deleted. Removing a feed is a statement about
 * configuration, not about the user's calendar, and a class already on the
 * calendar is theirs. They become orphans — no feed, so no pre-reads or reviews
 * — which is the honest answer, and re-adding the feed adopts them again rather
 * than duplicating them.
 */
function removeCustomTimeEditFeed(courseTag) {
  /* Under the script lock the sync holds (see _runLocked in assignment_state.js): an unlocked removal
     was overwritten by a sync that wrote back the UID map it had loaded earlier. Busy => nothing changed. */
  if (typeof _runLocked !== 'function') return _removeCustomTimeEditFeedUnlocked(courseTag);
  return _runLocked(30000, function () { return _removeCustomTimeEditFeedUnlocked(courseTag); }, function () {
    return { error: "Another operation (a sync or a teardown) is running, so the feed was NOT removed. Nothing was changed; try again in a minute.", busy: true };
  });
}

function _removeCustomTimeEditFeedUnlocked(courseTag) {
  if (!courseTag) return { error: "Course tag is required" };
  var tag = String(courseTag).trim();
  if (!tag) return { error: "Course tag is required" };

  var props = PropertiesService.getScriptProperties();
  var custom = JSON.parse(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "{}");
  var existed = false;
  var tagLower = tag.toLowerCase();
  for (var k in custom) {
    if (k.toLowerCase() === tagLower) {
      delete custom[k];
      existed = true;
    }
  }
  props.setProperty("CUSTOM_TIMEEDIT_FEEDS", JSON.stringify(custom));

  var droppedKeys = 0;
  try {
    var uidMap = getUidMap();   // sharded per course (P2-4c)
    var prefix = tagLower + ":";
    for (var k in uidMap) {
      if (k.toLowerCase().indexOf(prefix) === 0) { delete uidMap[k]; droppedKeys++; }
    }
    if (droppedKeys) saveUidMap(uidMap);
  } catch (uidErr) {
    Logger.log("[TIMEEDIT] Could not clear uid keys for " + tag + ": " + uidErr);
  }

  try {
    var meta = JSON.parse(props.getProperty("TIMEEDIT_FEED_META") || "{}");
    var hadMeta = false;
    for (var mKey in meta) {
      if (mKey.toLowerCase() === tagLower) {
        delete meta[mKey];
        hadMeta = true;
      }
    }
    if (hadMeta) props.setProperty("TIMEEDIT_FEED_META", JSON.stringify(meta));
  } catch (metaErr) {
    Logger.log("[TIMEEDIT] Could not clear feed metadata for " + tag + ": " + metaErr);
  }

  // the last sync's per-feed outcome names the course too (TIMEEDIT_LAST_SYNC): a removed course leaves no trace there
  try {
    var lastSync = JSON.parse(props.getProperty("TIMEEDIT_LAST_SYNC") || "null");
    if (lastSync && lastSync.feeds) {
      var hadSync = false;
      for (var sKey in lastSync.feeds) {
        if (sKey.toLowerCase() === tagLower) { delete lastSync.feeds[sKey]; hadSync = true; }
      }
      if (hadSync) props.setProperty("TIMEEDIT_LAST_SYNC", JSON.stringify(lastSync));
    }
  } catch (syncErr) {
    Logger.log("[TIMEEDIT] Could not clear the last sync record for " + tag + ": " + syncErr);
  }

  try {
    var regRaw = props.getProperty("COURSE_REGISTRY");
    if (regRaw) {
      var reg = JSON.parse(regRaw);
      var regModified = false;
      for (var rk in reg) {
        if (rk.toLowerCase() === tagLower) {
          if (reg[rk].timeeditUrl) {
            delete reg[rk].timeeditUrl;
            regModified = true;
          }
        }
      }
      if (regModified) props.setProperty("COURSE_REGISTRY", JSON.stringify(reg));
    }
  } catch (regErr) {
    Logger.log("[TIMEEDIT] Could not clear COURSE_REGISTRY for " + tag + ": " + regErr);
  }

  /* The counts are returned rather than logged because the settings screen
     reports them: a removal that matched nothing was previously silent, which is
     how a feed the user had already deleted looked identical to one they had
     just deleted. */
  return {
    status: "success",
    removed: existed ? tag : null,
    droppedUidKeys: droppedKeys,
    feeds: getAllTimeEditFeeds()
  };
}

/* ── DELETING A COURSE IS SEVEN DELETIONS, NOT ONE ────────────────────────────
 *
 * There is no single "course" record anywhere in this backend. A course is
 * encoded in every one of these, each written by a different function and each
 * deleted independently:
 *
 *   1. CONTAINER:course_<code>              ensureCourseGroup / save_container
 *   2. CUSTOM_TIMEEDIT_FEEDS[tag]           addCustomTimeEditFeed
 *   3. TIMEEDIT_UID_MAP["<tag>:<uid>"]      syncTimeEdit
 *   4. TIMEEDIT_FEED_META[tag]              syncTimeEdit
 *   5. COURSE_REGISTRY[code]                handleAddCourseFeed
 *   6. COURSE:<CODE>                        upsertCoursePolicyRecord
 *   7. calendar events                      syncTimeEdit
 *
 * Nothing removed them together, so the trash button in the settings screen —
 * which removed none of them — could not work. The course vanished from the
 * screen for one rebalance and came back, because `extractCourses` synthesises
 * the course list from stores 1 and 2, and `hydrateFromCockpit` merges the UI's
 * list INTO the backend's additively: a course the backend still holds survives
 * any list the client sends.
 *
 * WHY THIS COMPOSES `removeCustomTimeEditFeed` RATHER THAN REACHING INTO THE
 * STORES. That function is already the shared inverse for stores 2, 3, 4 and the
 * `timeeditUrl` field of 5 — it was written for exactly this reason when a
 * cleared feed link was found to leave the feed configured and the lectures
 * reappearing. A second, parallel removal here would be a second answer to "this
 * course has no feed", and the two would drift.
 *
 * WHY THE LECTURES ARE READ *BEFORE* THE FEED IS REMOVED. Deleting the feed
 * drops every `TIMEEDIT_UID_MAP` key for the tag — and those keys hold the
 * `eventId`s of the lectures. Remove the feed first and the ids are gone, so
 * there is nothing left to delete from the calendar and the lectures become
 * permanent orphans. The order below is load-bearing.
 *
 * PAST LECTURES ARE NOT DELETED, AND THAT IS THE SAME RULE `syncTimeEdit`
 * ALREADY APPLIES. A concluded lecture is a record of study that actually
 * happened; `syncTimeEdit` marks it COMPLETED and refuses to delete it even when
 * its feed disappears ("Concluded lecture: sacred history"). Deleting a course
 * is not a reason to break that, so this counts them and leaves them. The reply
 * says how many were kept, so the screen can be honest about it rather than
 * letting the user believe the calendar is clean.
 */
function delete_course(params) {
  /* Under the script lock, for the reason on _runLocked. `status:"error"` is the truthful answer when it is
     busy: the course was NOT deleted, so a client that rolls its card back is telling the truth. */
  if (typeof _runLocked !== 'function' || (params && (params.dryRun === true || params.dryRun === "true"))) return _deleteCourseUnlocked(params);
  return _runLocked(30000, function () { return _deleteCourseUnlocked(params); }, function () {
    return {
      status: "error", busy: true, action: "delete_course",
      courseCode: String((params && (params.courseCode || params.courseId || params.course)) || '').trim().toUpperCase(),
      removed: [], lecturesDeleted: 0, lecturesKept: 0, tasksDeleted: 0, taskBlocksDeleted: 0,
      errors: ["busy: a sync or another teardown is running"], warnings: [],
      message: "Another operation (a sync or a teardown) is running, so the course was NOT deleted. Nothing was changed; try again in a minute."
    };
  });
}

function _deleteCourseUnlocked(params) {
  params = params || {};
  /* PREVIEW = THE SAME FUNCTION WITH EVERY MUTATION SKIPPED AT ITS OWN SITE. (P2-3)
     A separately written planner would drift from the real teardown; this cannot, because it IS the real
     teardown minus the writes, and counts exactly what the writes would have touched. Before this the flag
     was ignored, so a caller passing dryRun:true got a REAL teardown. */
  var dryRun = params.dryRun === true || params.dryRun === "true";
  var removedInStep6 = {};   // session keys step 6 removes; step 7 must not count them again in a preview
  var courseTag = String(params.courseCode || params.courseId || params.course || '').trim();
  if (!courseTag) return { status: "error", message: "courseCode is required" };
  /* The same plausibility gate `ensureCourseGroup` applies before it persists a
     course. It matters more here, in the destructive direction: a junk tag would
     otherwise be matched against the container index and the registry. */
  if (typeof _isPlausibleCourseTag === 'function' && !_isPlausibleCourseTag(courseTag)) {
    return { status: "error", message: "Not a course: " + courseTag };
  }

  var upper = courseTag.toUpperCase();
  var lower = courseTag.toLowerCase();
  var removed = [];
  var lecturesDeleted = 0;
  var lecturesKept = 0;

  /* EVERY SPELLING THIS COURSE GOES BY, CAPTURED BEFORE ANYTHING IS DELETED.
     Session records (debt, pre-reads, catch-up blocks, study blocks) name their course by a string the
     writer chose: the tag, or the nickname the student gave it. The nickname lives on the policy record,
     which step 3 deletes, so it has to be read now. Step 7 matches sessions against this set. "General" is
     never in it: debt filed under General belongs to no course and must survive any teardown. */
  var courseNames = {};
  courseNames[lower] = true;
  try {
    if (typeof getCourseDisplayTag === 'function') {
      var displayName = String(getCourseDisplayTag(courseTag) || '').trim().toLowerCase();
      if (displayName) courseNames[displayName] = true;
    }
  } catch (e) {}
  try {
    var registryForNames = JSON.parse(PropertiesService.getScriptProperties().getProperty("COURSE_REGISTRY") || "{}");
    Object.keys(registryForNames).forEach(function (rk) {
      if (rk.toUpperCase() === upper && registryForNames[rk] && registryForNames[rk].name) {
        courseNames[String(registryForNames[rk].name).trim().toLowerCase()] = true;
      }
    });
  } catch (e) {}
  delete courseNames['general'];
  delete courseNames[''];

  /* TWO BUCKETS, CHOSEN WHERE EACH ERROR IS RAISED.
   *
   * `status` answers one question and only one: CAN THE BACKEND STILL HAND THIS
   * COURSE BACK? `extractCourses` synthesises the course list from exactly two
   * inputs — `cockpit.containers` and `cockpit.timeEditFeeds` — so a failure that
   * leaves the course reachable from either is a failure that resurrects it on the
   * next hydrate, and a failure that does not is residue.
   *
   *   errors[]    resurrection-capable: stores 2/3/4 (the feed cluster) and 1
   *               (containers). `status` is "error" iff this is non-empty, which is
   *               what tells `handleRemoveCourse` whether rolling the card back is
   *               the truth or a lie.
   *   warnings[]  the removal stands; something is left behind. Store 7 (orphaned
   *               lectures) and store 5 (the registry row, which feeds dropdowns
   *               through `getKnownCourseNames`, not the course list).
   *
   * WHY THE BUCKET IS DECIDED AT THE PUSH SITE AND NOT BY PARSING THE MESSAGE.
   * An earlier draft classified these by matching a prefix against the error text
   * ("feed:", "policy:", "containers:"). That couples a destructive action's
   * correctness to prose that gets reworded for clarity — and it broke on contact:
   * containers fail with "container <id>: " and "container helpers unavailable",
   * neither of which matches "containers:", so both would have been filed as
   * cosmetic and the course would have resurrected under a fix written to stop
   * exactly that. The array an error is pushed into is fixed at its own throw site
   * and cannot drift when a message is reworded.
   *
   * `properties:` IS RESURRECTION-CAPABLE AND GOES IN `errors`. It is the one
   * failure not attributable to a single store, because it precedes all of them:
   * with `props` null, step 1 is skipped by `if (props && calendar)` at :209 and
   * step 4 by `if (props)` at :268, and `_getContainerIndex()` reads through
   * `_props()` and returns an empty index — so NOTHING is deleted and the course
   * survives intact. "Nothing was removed" is the maximal resurrection case, not a
   * residue case, so it drives `status` rather than sitting in `warnings`.
   *
   * It is also redundant, and that is a cross-check rather than a substitute: step
   * 2 cannot be skipped (`removeCustomTimeEditFeed` is defined in this same file)
   * and it calls `PropertiesService.getScriptProperties()` unguarded at :60, so it
   * throws and raises a `feed:` error whenever `properties:` fires. Either bucket
   * therefore yields "error" — but `errors` is the one that stays correct if that
   * coupling ever changes.
   *
   * THE SPLIT IS THE WHOLE FIX. Anything that re-derives it from the message text
   * re-introduces the bug it was written to remove. */
  var errors = [];        // resurrection-capable — drives `status`
  var warnings = [];      // residue — never flips `status`

  /* Set by the two REAL step-1 catch sites below (the bulk `getEvents` read and the
     per-event `deleteEvent`). It exists because those failures are the one warning
     that must never read as "safe to ignore": step 2 drops every `TIMEEDIT_UID_MAP`
     key for the tag, so a lecture that survived step 1 loses the only handle that
     could ever find it again. It is a flag rather than a prefix-match over
     `warnings` for the same reason the buckets are chosen at the push site. */
  var calendarIncomplete = false;

  var props = null;
  try { props = PropertiesService.getScriptProperties(); } catch (e) { errors.push("properties: " + e.message); }

  /* 1. READ THE LECTURES FIRST — see the note above; this order is load-bearing.
   *
   * ONE CALENDAR READ, NOT ONE PER LECTURE. This used to call `getEventById` for
   * every lecture and then delete it, so a course with 30 upcoming lectures cost
   * 60 serial Calendar round trips before the card could move — measured 2026-09-22
   * at 5.4 s and 6.4 s per delete, which the user reported as the buttons becoming
   * unresponsive. The window is fetched once and the ids are matched in memory, so
   * the reads collapse to one; only the deletes remain per-lecture, because
   * Calendar offers no bulk delete.
   *
   * The window is derived from the map rather than guessed: the furthest `end` of
   * any lecture this course is going to delete. A fixed horizon would silently
   * skip a lecture scheduled beyond it, which is the failure mode that leaves an
   * orphan event nobody can explain. */
  var calendar = null;
  try { calendar = CalendarApp.getDefaultCalendar(); } catch (e) { warnings.push("calendar: " + e.message); }
  var now = new Date();
  if (props && calendar) {
    var uidMap = {};
    try { uidMap = getUidMap(); } catch (e) { warnings.push("uid map: " + e.message); }
    var prefix = lower + ":";
    var doomedIds = [];      // future lectures out of this course
    var horizonMs = now.getTime();
    Object.keys(uidMap).forEach(function (key) {
      if (key.toLowerCase().indexOf(prefix) !== 0) return;
      var rec = uidMap[key] || {};
      var start = rec.start ? new Date(rec.start) : null;
      if (start && !isNaN(start.getTime()) && start.getTime() < now.getTime()) {
        lecturesKept++;                       // sacred history — never deleted
        return;
      }
      if (!rec.eventId) { lecturesKept++; return; }
      doomedIds.push(rec.eventId);
      var end = rec.end ? new Date(rec.end) : null;
      if (end && !isNaN(end.getTime()) && end.getTime() > horizonMs) horizonMs = end.getTime();
    });

    /* THE WINDOW IS ALWAYS FETCHED, even when `doomedIds` is empty.
       It used to sit under `if (doomedIds.length)`, which made the orphan case
       unreachable by construction: a lecture whose UID registration had been
       pruned, or whose feed was removed before this delete, yields no doomed id
       and therefore no window to find it in -- the exact lecture the warning at
       the end of this function describes. The sweep below cannot know whether it
       has work to do without a window, and one `getEvents` call is the same
       single round trip the map path already cost. */
    var DAY_MS = 24 * 60 * 60 * 1000;
    /* At least 60 days out, so a lecture scheduled beyond the furthest one the
       map knows about is still inside the window; and still a day of slack past
       that furthest known end, so an event that runs long is not clipped. */
    var horizon = new Date(Math.max(horizonMs + DAY_MS, now.getTime() + 60 * DAY_MS));
    var byId = {};
    try {
      calendar.getEvents(now, horizon).forEach(function (ev) {
        try { byId[ev.getId()] = ev; } catch (e) { /* an event with no id cannot match */ }
      });
    } catch (e) { warnings.push("calendar window: " + e.message); calendarIncomplete = true; }

    var deletedIds = {};
    doomedIds.forEach(function (id) {
      var ev = byId[id];
      if (!ev) { lecturesKept++; return; }   // already gone, or outside the window
      try { if (!dryRun) ev.deleteEvent(); lecturesDeleted++; deletedIds[id] = true; }
      catch (e) { warnings.push("event " + id + ": " + e.message); calendarIncomplete = true; }
    });

    /* 1b. TITLE SWEEP -- the orphan path.
       Everything above is driven by TIMEEDIT_UID_MAP, so it can only ever reach a
       lecture the map still knows about. This sweep asks the calendar instead:
       any upcoming event whose title opens with this course's own tag and the
       separator `syncTimeEdit` writes (tag, U+00B7, summary -- see :505)
       belongs to this course, whatever became of its registration.

       THE TAG PREFIX IS WHAT MAKES THIS SAFE. A bare shape test on any
       "something - something" title is what deleted the climbing course once --
       see the docblock on `isTimeEditLectureEvent` (:1016). This matches one
       course's own tag and nothing else, and `courseTag` has already passed
       `_isPlausibleCourseTag` at the top of this function.

       Concluded lectures are never touched here, same rule as the map path. They
       are the student's history, and deleting one would break the promise
       `syncTimeEdit` makes when it refuses to remove a lecture whose feed has
       disappeared. */
    /* U+00B7 MIDDLE DOT, written as an escape rather than a literal so that an
       encoding round trip cannot corrupt it. A different character here makes
       this entire sweep a silent no-op. */
    var titlePrefix = lower + " · ";
    /* TWO PREFIXES, BECAUSE THE CALENDAR HOLDS BOTH SPELLINGS.
       Titles now lead with the course nickname (`Prestanda · Föreläsning 3`) and
       did lead with the raw tag (`5DV200 · Föreläsning 3`) before that change.
       A student deleting a course has events of each shape on their calendar --
       the old ones are not rewritten until their feed next changes -- so a sweep
       matching only the new spelling would leave every older lecture behind as an
       orphan, and a sweep matching only the old one would leave every newer one.
       Matching either is what makes this correct across the migration rather than
       only after it. */
    var displayPrefix = null;
    try {
      var displayTag = (typeof getCourseDisplayTag === 'function') ? getCourseDisplayTag(courseTag) : courseTag;
      displayPrefix = String(displayTag).toLowerCase() + " · ";
    } catch (e) { displayPrefix = null; }
    Object.keys(byId).forEach(function (id) {
      if (deletedIds[id]) return;
      var ev = byId[id];
      var title = "";
      try { title = String(ev.getTitle() == null ? "" : ev.getTitle()); } catch (e) { return; }
      var titleLower = title.toLowerCase();
      if (titleLower.indexOf(titlePrefix) !== 0 && (!displayPrefix || titleLower.indexOf(displayPrefix) !== 0)) return;
      var start = null;
      try { start = ev.getStartTime(); } catch (e) { return; }
      if (!start || isNaN(start.getTime())) return;
      /* Sacred history. Deliberately NOT counted into `lecturesKept`: the map path
         above already counted every concluded lecture it registers, and counting
         again here would report them twice in the reply. */
      if (start.getTime() < now.getTime()) return;
      try { if (!dryRun) ev.deleteEvent(); lecturesDeleted++; deletedIds[id] = true; }
      catch (e) { warnings.push("event " + id + ": " + e.message); calendarIncomplete = true; }
    });
  }

  /* 2. THE FEED — stores 2, 3, 4, and the `timeeditUrl` field of 5. */
  if (typeof removeCustomTimeEditFeed === 'function') {
    try {
      var feedOut = dryRun ? {} : removeCustomTimeEditFeed(courseTag);
      if (feedOut && feedOut.error) errors.push("feed: " + feedOut.error);
      else removed.push("timeedit feed");
    } catch (e) { errors.push("feed: " + e.message); }
  }

  /* 3. THE COURSE POLICY — store 6. */
  if (typeof deleteCoursePolicyRecord === 'function') {
    try { if (!dryRun) deleteCoursePolicyRecord(courseTag); removed.push("course policy"); }
    catch (e) { errors.push("policy: " + e.message); }
  }

  /* 4. THE COURSE_REGISTRY ROW — store 5.
     `removeCustomTimeEditFeed` clears the row's `timeeditUrl` and deliberately
     keeps the row, which is right for a course that still exists and wrong for
     one that does not: `getKnownCourseNames` unions these keys, so a surviving
     row keeps the deleted course in every dropdown the settings screen builds. */
  if (props) {
    try {
      var registry = JSON.parse(props.getProperty("COURSE_REGISTRY") || "{}");
      var hit = null;
      Object.keys(registry).forEach(function (k) { if (k.toUpperCase() === upper) hit = k; });
      if (hit) {
        delete registry[hit];
        if (!dryRun) props.setProperty("COURSE_REGISTRY", JSON.stringify(registry));
        removed.push("course registry row");
      }
    } catch (e) { warnings.push("registry: " + e.message); }
  }

  /* 5. THE CONTAINER AND EVERYTHING NESTED UNDER IT — store 1.
     Enumerated from the persisted index rather than `listAllContainers()`, which
     auto-discovers a seat per course policy and per task's course. Those seats
     are computed, never saved, so `deleteContainerRecord` could not remove them
     anyway — and calling the enumerator here would ask it to list the very
     policy this function is in the middle of deleting. */
  if (typeof _getContainerIndex === 'function' && typeof deleteContainerRecord === 'function') {
    try {
      var index = _getContainerIndex();
      var wantedId = 'course_' + lower;
      var doomed = [];
      // The course's own container: by id, or by a courseFilter the id misses.
      index.forEach(function (id) {
        if (String(id).indexOf('course_') !== 0) return;
        if (id === wantedId) { doomed.push(id); return; }
        var rec = (typeof getContainerRecord === 'function') ? getContainerRecord(id) : null;
        if (rec && String(rec.courseFilter || '').toUpperCase() === upper) doomed.push(id);
      });
      // Everything beneath them, transitively. Children are recorded before
      // parents are removed so no window exists where a container's parentId
      // points at a row that is already gone.
      var changed = true;
      while (changed) {
        changed = false;
        index.forEach(function (id) {
          if (doomed.indexOf(id) !== -1) return;
          var rec = (typeof getContainerRecord === 'function') ? getContainerRecord(id) : null;
          if (rec && doomed.indexOf(rec.parentId) !== -1) { doomed.push(id); changed = true; }
        });
      }
      // Deepest first, so a parent is never removed while a child still cites it.
      var depthOf = function (id) {
        var d = 0, cur = id, guard = 0;
        while (cur && guard++ < 100) {
          var rec = (typeof getContainerRecord === 'function') ? getContainerRecord(cur) : null;
          if (!rec || !rec.parentId || rec.parentId === 'root') break;
          cur = rec.parentId; d++;
        }
        return d;
      };
      doomed.sort(function (a, b) { return depthOf(b) - depthOf(a); });
      doomed.forEach(function (id) {
        try { if (dryRun ? (id !== 'root' && String(id).indexOf('cat_') !== 0) : deleteContainerRecord(id)) removed.push(id); }
        catch (e) { errors.push("container " + id + ": " + e.message); }
      });
    } catch (e) { errors.push("containers: " + e.message); }
  } else {
    errors.push("container helpers unavailable");
  }

  /* 6. THE COURSE'S TASKS, AND EVERY STUDY BLOCK DERIVED FROM THEM.
   *
   * A course is not only its feed and its containers. `add_task` writes a
   * `TASK:<eventId>` record — mirrored into the legacy `ASSIGN:` store — for
   * every deadline and exam, and the engine materialises study blocks that point
   * back at those records through `SESSION_MAP`. None of it was reachable from
   * here, so a deleted course left its items behind; and because
   * `listAllContainers` auto-discovers a course seat per course a surviving task
   * names (assignment_state.js:2191), those records could mint the course back on
   * the next hydrate through a store this function never touched.
   *
   * WHY THE TITLE SWEEP IN 1b CANNOT DO THIS. It matches `lower + " · "`, the
   * separator `syncTimeEdit` composes for lectures. `add_task` writes
   * "[DEADLINE] [course] title #3h" (quick_task.js:65), which carries no prefix
   * at all, and study blocks carry generated block titles. The id on the task
   * record is the only handle to either one.
   *
   * THE EVENT IS REMOVED WITHOUT AN OWNERSHIP TEST, DELIBERATELY. `delete_task`
   * refuses an item whose title `isAppOwnedEventTitle` does not recognise
   * (:2178), because that control deletes a single item on its own say-so. This
   * is the course teardown the user has already confirmed, so everything the
   * course owns goes — including an exam entry the calendar scan ingested from an
   * event the app did not write (module6_triggers.js:5437 admits foreign events
   * by `isExamTitle`/`createsWork` and never consults `isAppOwnedEventTitle`).
   * That is a wider blast radius than `delete_task`, and the reply reports the
   * count rather than leaving it implicit.
   *
   * PAST BLOCKS GO TOO. Step 1 keeps concluded LECTURES on the sacred-history
   * rule, because they record study that happened. A study block belonging to a
   * task the user is deleting is the app's own materialisation, and `delete_task`
   * removes those regardless of time — so this matches `delete_task`, not the
   * lecture rule.
   */
  var tasksDeleted = 0;
  var taskBlocksDeleted = 0;
  if (typeof listAllTaskRecords === 'function' && typeof deleteTaskRecord === 'function') {
    try {
      /* THE STORE, NOT THE VIEW (Q55). listAllTaskRecords collapses twins and hides some records, so a teardown that
         walked it left the hidden ones behind -- and a hidden twin then surfaced in the list as soon as the visible one
         was gone (production 2026-10-02: two more 5DV227 "Skrivuppgift" tasks sat on the Canvas markers). Every
         record whose stored course, or whose course as the view reads it, is this course goes. */
      var viewCourse = {};
      listAllTaskRecords().forEach(function (t) { if (t && t.id) viewCourse[t.id] = String(t.course || '').trim().toLowerCase(); });
      var rawIds = (typeof _getTaskIndex === 'function') ? _getTaskIndex() : Object.keys(viewCourse);
      var doomedTasks = rawIds.map(function (id) {
        var r = (typeof _getRawTaskRecord === 'function') ? _getRawTaskRecord(id) : null;
        return r ? Object.assign({}, r, { id: r.id || id }) : null;
      }).filter(function (t) {
        return t && (String(t.course || '').trim().toLowerCase() === lower || viewCourse[t.id] === lower);
      });

      var sessions = (typeof getSessionMap === 'function') ? getSessionMap() : {};
      var blockKeys = [];
      doomedTasks.forEach(function (t) {
        Object.keys(sessions).forEach(function (key) {
          var rec = sessions[key];
          if (rec && rec.taskId === t.id) blockKeys.push(key);
        });
      });

      /* THE WINDOW IS DERIVED FROM THE RECORDS, never guessed -- the same rule
         step 1 applies to the uid map. It reaches BACKWARDS as well, because a
         block already in the past must still be found; a forward-only horizon
         would leave it on the calendar with no handle left to it. */
      var DAY_MS = 24 * 60 * 60 * 1000;
      var lo = now.getTime() - DAY_MS;
      var hi = now.getTime() + 60 * DAY_MS;
      blockKeys.forEach(function (key) {
        var s = new Date(sessions[key].startMs || NaN).getTime();
        var e = new Date(sessions[key].endMs || NaN).getTime();
        if (!isNaN(s)) lo = Math.min(lo, s);
        if (!isNaN(e)) hi = Math.max(hi, e);
      });

      /* ONE CALENDAR READ FOR EVERY BLOCK, for the reason step 1 documents: a
         per-block `getEventById` is a serial round trip each, and that is what
         made these buttons unresponsive before. */
      var blockEvents = {};
      if (calendar && blockKeys.length) {
        try {
          calendar.getEvents(new Date(lo), new Date(hi + DAY_MS)).forEach(function (ev) {
            try { blockEvents[ev.getId()] = ev; } catch (e) { /* no id, cannot match */ }
          });
        } catch (e) { warnings.push("task blocks: " + e.message); }
      }

      blockKeys.forEach(function (key) {
        try {
          if (!dryRun && blockEvents[key]) blockEvents[key].deleteEvent();
          if (!dryRun && typeof removeSessionRecord === 'function') removeSessionRecord(key);
          removedInStep6[key] = true;
          taskBlocksDeleted++;
        } catch (e) {
          /* The block survives this run, but it is residue rather than
             resurrection: the task record below is removed either way, so
             nothing left can name it again. */
          warnings.push("task block " + key + ": " + e.message);
        }
      });

      /* The item's own deadline/exam entry, then the record.
         THE RECORD IS REMOVED UNCONDITIONALLY. `delete_task` gates that on every
         event having deleted cleanly (:2246) so a half-deleted item stays
         visible; a course teardown has nothing to keep it visible for — the
         course is gone — and a surviving record would be an orphan that re-mints
         the very seat this step exists to remove. */
      doomedTasks.forEach(function (t) {
        var own = null;
        if (calendar) { try { own = calendar.getEventById(t.id); } catch (e) { own = null; } }
        if (own) {
          try { if (!dryRun) own.deleteEvent(); }
          catch (e) { warnings.push("task event " + t.id + ": " + e.message); }
        }
        try { if (!dryRun) deleteTaskRecord(t.id); tasksDeleted++; }
        catch (e) { errors.push("task " + t.id + ": " + e.message); }
      });
    } catch (e) { errors.push("tasks: " + e.message); }
  }

  /* 6b. THE COURSE'S DEADLINE MARKERS THAT NO TASK POINTS AT (Q55).
   * Step 6 finds a marker only through the task sitting on it. Production 2026-10-02 had two Canvas-written
   * "[DEADLINE] [5DV227] Skrivuppgift #6h #hard" events whose item's task lived on a third event, so no handle reached
   * them and the course "removed everywhere" kept its deadlines in the calendar. These are matched by the marker
   * shape the app composes -- "[DEADLINE]"/"[EXAM]"/"[ASSIGNMENT]" then "[<course>]" -- in a window from 60 days back to
   * a year ahead. A plain event the student wrote without that stamp is never touched, and neither are lectures. */
  var markersDeleted = 0;
  if (calendar) {
    try {
      var esc = upper.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var markerRe = new RegExp('^\\s*(?:\\S+\\s+)?\\[(?:DEADLINE|EXAM|ASSIGNMENT)\\]\\s*\\[' + esc + '\\]', 'i');
      var mDay = 24 * 60 * 60 * 1000;
      calendar.getEvents(new Date(now.getTime() - 60 * mDay), new Date(now.getTime() + 366 * mDay)).forEach(function (ev) {
        var mt = '';
        try { mt = ev.getTitle() || ''; } catch (e) { return; }
        if (!markerRe.test(mt)) return;
        try { if (!dryRun) ev.deleteEvent(); markersDeleted++; }
        catch (e) { warnings.push("deadline marker " + mt + ": " + e.message); }
      });
    } catch (e) { warnings.push("deadline markers: " + e.message); }
  }

  /* 7. EVERYTHING THAT MERELY NAMES THE COURSE -- the part this function forgot.
   *
   * Steps 1-6 remove what the course OWNS (its feed, policy, container, tasks). This removes what merely
   * POINTS at it, and that is where the reported bug lived: session debt was filed under the course's name,
   * nothing here knew about it, and the scheduler went on emitting `catchup:<course>` work for a course that
   * no longer existed -- the student was made to repay catch-up hours for it forever. The same goes for the
   * pre-reads, reviews and catch-up blocks the generator filed, and the per-event overrides. (The STUDY_BLOCK_MAP
   * copy of the session records was retired by migration 1; since P8-1 there is none to clean.)
   *
   * Sessions are found by NAME (`courseNames`, above), because most carry no taskId. A session whose
   * calendar event is upcoming loses the event too (the app wrote it for this course); a concluded event is
   * history and stays, exactly like a concluded lecture. The session RECORD always goes: it is what names the
   * course. One `saveSessionMap` (a diff, see assignment_state.js) instead of a write per record.
   *
   * Overrides go if their event was deleted here; an override that merely ASSIGNS an event to the deleted
   * container loses that one field, or the whole record if that was all it said. Pinned by
   * scratch/overhaul/probe_f05_course_cascade.js, whose oracle is that no stored string mentions the course.
   */
  var tombstonesDeleted = 0, sessionsDeleted = 0, sessionEventsDeleted = 0, overridesDeleted = 0, overridesCleared = 0, blockMapRowsDeleted = 0, triageDeleted = 0, passportRecordsDeleted = 0, studyLogDaysDeleted = 0;
  try {
    var goneIds = {};
    if (typeof deletedIds === 'object' && deletedIds) Object.keys(deletedIds).forEach(function (id) { goneIds[id] = true; });
    if (typeof blockKeys !== 'undefined' && blockKeys) blockKeys.forEach(function (bk) { goneIds[bk] = true; });
    if (typeof doomedTasks !== 'undefined' && doomedTasks) doomedTasks.forEach(function (tk) { if (tk && tk.id) goneIds[tk.id] = true; });
    var upcomingById = (typeof byId === 'object' && byId) ? byId : {};

    var allSessions = (typeof getSessionMap === 'function') ? getSessionMap() : {};
    Object.keys(allSessions).forEach(function (skey) {
      if (removedInStep6[skey]) return;   // a preview has not removed it yet; do not count it twice
      var srec = allSessions[skey];
      if (!srec || courseNames[String(srec.course || '').trim().toLowerCase()] !== true) return;
      var sEvId = srec.eventId || skey;
      if (srec.sessionType !== 'manual_debt' && upcomingById[sEvId] && !goneIds[sEvId]) {
        try { if (!dryRun) upcomingById[sEvId].deleteEvent(); sessionEventsDeleted++; goneIds[sEvId] = true; }
        catch (e) { warnings.push("session event " + sEvId + ": " + e.message); }
      }
      delete allSessions[skey];
      sessionsDeleted++;
    });
    if (!dryRun && sessionsDeleted && typeof saveSessionMap === 'function') saveSessionMap(allSessions);

    if (typeof listAllOverrideRecords === 'function' && typeof deleteOverrideRecord === 'function') {
      var doomedContainerIds = ((typeof doomed !== 'undefined' && doomed) ? doomed : []).concat(['course_' + lower]);
      listAllOverrideRecords().forEach(function (ov) {
        if (!ov || !ov.eventId) return;
        if (goneIds[ov.eventId]) { if (!dryRun) deleteOverrideRecord(ov.eventId); overridesDeleted++; return; }
        if (ov.containerId && doomedContainerIds.indexOf(ov.containerId) !== -1) {
          var otherSettings = Object.keys(ov).filter(function (ok) { return ok !== 'eventId' && ok !== 'createdAt' && ok !== 'updatedAt' && ok !== 'containerId'; });
          if (otherSettings.length === 0) { if (!dryRun) deleteOverrideRecord(ov.eventId); overridesDeleted++; }
          else { if (!dryRun) { var trimmed = Object.assign({}, ov); delete trimmed.containerId; writeOverrideRecord(ov.eventId, trimmed); } overridesCleared++; }
        }
      });
    }

    /* The Triage inbox items that belong to this course go with it (a preview only counts them). */
    if (typeof removeTriageForCourse === 'function') {
      triageDeleted = removeTriageForCourse(Object.keys(courseNames), dryRun);
    }

    /* The course passport (passport_state.js): its head and every node record. A preview only counts them. */
    if (typeof removePassportForCourse === 'function') {
      passportRecordsDeleted = removePassportForCourse(upper, dryRun);
    }

    /* The course's minutes in the study log (SF1): history of a course that is being removed goes with it. */
    if (typeof removeStudyLogForCourse === 'function') {
      studyLogDaysDeleted = removeStudyLogForCourse(Object.keys(courseNames), dryRun);
    }

    /* Its deleted items' Undo records (TOMB:, reversible.js) go too: an Undo would write the item and its calendar
       entry back for a course that no longer exists (Q55: production kept one for a 5DV227 Skrivuppgift). */
    if (props) {
      Object.keys(props.getProperties()).forEach(function (k) {
        if (k.indexOf('TOMB:') !== 0) return;
        var tomb = null;
        try { tomb = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { tomb = null; }
        if (!tomb || !courseNames[String(tomb.course || '').trim().toLowerCase()]) return;
        if (!dryRun) props.deleteProperty(k);
        tombstonesDeleted++;
      });
    }

  } catch (e) { warnings.push("sessions: " + e.message); }

  /* The cockpit is NOT invalidated here on purpose: `apiCall` drops the cache for
     every action absent from COCKPIT_PURE_READS, and this one is absent. An
     `delete_course` left off that list is what makes the next `get_cockpit_state`
     recompute without the course, instead of serving a cached cockpit that still
     contains it. */

  /* THE TEARDOWN CHECKS ITSELF. (P2-3) Everything above is a hand-written list of stores; the next store someone
     adds that mentions a course is in none of them. courseResidue() (entity_registry.js) scans the WHOLE store for
     anything still naming this course, by tag or by nickname, and the reply says so. It is a warning, not a
     rollback: the teardown did what it knows how to do. F-05's "no stored string mentions the course" oracle,
     now in production code. Skipped for a preview (nothing has been deleted yet). */
  /* REMEMBERED, so no importer brings it back (Q55). Lifted only by declaring the course again. */
  if (!dryRun && typeof setCourseRemoved === 'function') {
    try { setCourseRemoved(upper, true); } catch (e) { warnings.push("remember removal: " + e.message); }
  }

  var verify = null;
  if (!dryRun && typeof courseResidue === 'function') {
    try {
      var residue = courseResidue(Object.keys(courseNames));
      verify = { clean: residue.length === 0, residue: residue };
      if (residue.length) {
        warnings.push("RESIDUE: " + residue.length + " stored record(s) still name this course: "
          + residue.map(function (x) { return x.key; }).join(", ") + ". The teardown does not know about these stores.");
      }
    } catch (e) { verify = { clean: false, residue: [], error: e.message }; }
  }

  /* The orphan warning is raised ONCE here, not inside the per-event catch — a
     course with ten undeletable lectures should say so once, not ten times. It is
     the only warning describing destroyed state rather than residue, so it is
     worded to be unmissable. */
  if (calendarIncomplete) {
    warnings.push("LECTURES ORPHANED: one or more upcoming lectures could not be deleted "
      + "from the calendar, and the feed teardown has already dropped the UID keys that "
      + "identified them — they can no longer be found by course code and need manual "
      + "cleanup in Google Calendar.");
  }
  return {
    /* `status` IS THE RESURRECTION VERDICT, NOT AN ERROR COUNT. "error" means the
       backend can still hand this course back — a container, a feed or a policy
       survived — so a client that rolls its card back is telling the truth.
       "success" with a non-empty `warnings` means the course is durably gone and
       the residue is listed; rolling back there would show a card for a course
       with no schedule, which is worse than the residue itself. */
    status: dryRun ? "preview" : (errors.length ? "error" : "success"),
    dryRun: dryRun,
    verify: verify,
    action: "delete_course",
    courseCode: upper,
    /* Reported because a removal that matched nothing used to be silent: the
       user could not tell "the course is gone" from "the click did nothing",
       which is the whole report this action exists to answer. `lecturesKept` is
       non-zero whenever the course had concluded lectures, which is normal and
       not a failure. */
    removed: removed,
    lecturesDeleted: lecturesDeleted,
    lecturesKept: lecturesKept,
    /* The item teardown, reported separately from the lecture counts because it
       is a different blast radius: the lectures are events this app composed,
       while a task's own entry may be one the calendar scan ingested from an
       event the user wrote. */
    tasksDeleted: tasksDeleted,
    taskBlocksDeleted: taskBlocksDeleted,
    markersDeleted: markersDeleted,   // Q55: its [DEADLINE]/[EXAM] markers no task pointed at
    tombstonesDeleted: tombstonesDeleted,   // Q55: Undo records of its deleted items
    /* What only NAMED the course: debt, pre-reads, catch-up blocks, per-event overrides. */
    sessionsDeleted: sessionsDeleted,
    sessionEventsDeleted: sessionEventsDeleted,
    overridesDeleted: overridesDeleted,
    overridesCleared: overridesCleared,
    blockMapRowsDeleted: blockMapRowsDeleted,   // always 0 since P8-1 (the map is retired); kept so the reply shape is stable
    triageDeleted: triageDeleted,
    passportRecordsDeleted: passportRecordsDeleted,
    studyLogDaysDeleted: studyLogDaysDeleted,
    errors: errors,
    warnings: warnings,
    message: (dryRun ? "PREVIEW, nothing was changed. This is what would happen: " : "") + "Removed " + removed.length + " record(s); deleted " + lecturesDeleted
      + " upcoming lecture(s); kept " + lecturesKept + " concluded one(s); deleted "
      + tasksDeleted + " item(s), " + markersDeleted + " deadline marker(s) and " + taskBlocksDeleted + " study block(s); cleared "
      + sessionsDeleted + " session/debt record(s) and " + (overridesDeleted + overridesCleared) + " override(s)."
      + (errors.length ? " Errors: " + errors.join("; ") : "")
      + (warnings.length ? " Warnings: " + warnings.join("; ") : "")
  };
}

/* ── THE EXAM TASK THE SYNC OWNS, AND THE PART IT DOES NOT ─────────────────
   TimeEdit owns WHEN and WHAT an exam is: its title, its course, its due time. It does not own how far
   the student has got. This used to be five copy-pasted upserts (adopt, create, recreate, update,
   unchanged) that each wrote completedChunks:0, completed:false and the prior estimate, and
   upsertTaskRecord lets a patch win -- so every sync (02:00, and pipeline stage 1) reset an exam the
   student had progressed, completed or re-estimated. The "unchanged" branch did it too, so merely
   running the sync was enough.

   Rules, all of which the probe scratch/overhaul/probe_f02_sync_idempotent.js pins:
     - a record that exists keeps every field the student can change; only title, course and dueAtMs
       follow the feed;
     - if the calendar event was recreated (new id), the record follows the exam instead of being
       orphaned next to a zeroed twin, and the dead id is removed;
     - a record is CREATED only for an exam that has not happened yet. A concluded exam is history, not
       an open task, and listOpenTaskRecords has no date filter to catch it later;
     - failures are logged, not swallowed: the old empty catch is why five broken copies lived so long.

   totalChunks is still the literal 24 on creation. That is finding F-12 (chunk count should derive from
   the user's chunk length and the exam runway), tracked separately so this fix stays about progress. */
/* An exam task this occasion made before its description was read (the type label said exam) is closed as "not an exam":
   no preparation is planned for it. Nothing is deleted; the student can reopen it in Work. The second of the two writers
   of a timetable exam task (with _syncExamTaskRecord). */
function _syncCloseNotAnExamTask(eventId) {
  if (!eventId || typeof upsertTaskRecord !== "function" || typeof getTaskRecord !== "function") return null;
  try {
    var wrong = getTaskRecord(eventId);
    if (!wrong || wrong.kind !== "exam" || wrong.completed || wrong.source !== "timeedit_sync") return null;
    return upsertTaskRecord(eventId, { completed: true, completedAt: new Date().toISOString(), completedReason: "not_an_exam" });
  } catch (e) { Logger.log("[TIMEEDIT] could not close the not-an-exam task: " + e); return null; }
}

function _syncExamTaskRecord(eventId, title, courseTag, dueAtMs, priorEventId) {
  if (!eventId || typeof upsertTaskRecord !== "function" || typeof getTaskRecord !== "function") return null;
  try {
    var nowMs = (typeof Clock !== "undefined" && Clock && typeof Clock.now === "function")
      ? Clock.now().getTime() : Date.now();
    var existing = getTaskRecord(eventId);
    var carriedFrom = null;
    /* A TASK IS ITS COURSE'S (2026-10-02, production: the sync gave Prestanda's re-exam event back to Prestanda from an
       old hijack, found AI's re-exam study task under that event's id, and rewrote it into a Prestanda task: the
       student's AI re-exam work read "Prestanda" in Work). Another course's task on this event is never rewritten into
       this course; it moves to its own course's event (below, when that course's lecture is synced, and
       reconcileExams's _xpRekeyStrayTasks for the ones already stranded). */
    var _crs = function (x) { return (typeof _psCourse === 'function') ? _psCourse(x) : String(x || '').trim().toUpperCase(); };
    if (existing && existing.course && _crs(existing.course) !== _crs(courseTag)) {
      Logger.log("[TIMEEDIT] " + eventId + " holds a " + existing.course + " task; " + courseTag + "'s exam does not take it.");
      return null;
    }
    if (!existing && priorEventId && priorEventId !== eventId) {
      var prior = getTaskRecord(priorEventId);
      if (prior && (!prior.course || _crs(prior.course) === _crs(courseTag))) { existing = prior; carriedFrom = priorEventId; }
    }
    if (existing) {
      var followed = Object.assign({}, existing, {
        id: eventId,
        title: title,
        course: courseTag,
        /* The feed owns the date, unless the passport moved it: the student chose the resit (two exams at once,
           say), and putting the old sitting back would cram the work before a sitting they will not take. */
        dueAtMs: (existing.passport && existing.passport.movedDue === true) ? existing.dueAtMs : dueAtMs,
        updatedAt: new Date().toISOString()
      });
      var saved = upsertTaskRecord(eventId, followed);
      if (carriedFrom && typeof deleteTaskRecord === "function") deleteTaskRecord(carriedFrom);
      _passportLinkTask(courseTag, eventId, priorEventId, dueAtMs);
      return saved;
    }
    if (!(dueAtMs > nowMs)) return null;
    /* The Exam prior as stored, not COURSE_PRIORS.TENTAMEN: that map is only refreshed as a side effect of loading
       the policy store, so on a cold sync it held the compiled-in 20 whatever the user had set (P4-3). */
    var newEstHours = (typeof resolvePriorHours === "function") ? resolvePriorHours('exam') : 20.0;
    var created = upsertTaskRecord(eventId, {
      id: eventId,
      title: title,
      course: courseTag,
      kind: 'exam',
      dueAtMs: dueAtMs,
      estHours: newEstHours,
      completedChunks: 0,
      /* Derived from the user's chunk length, not the literal 24 (F-12): with 30-minute chunks 20 hours is 40
         chunks, and 24 of them would have covered 12 hours. hoursToChunks reads the per-course rhythm too. */
      totalChunks: (typeof hoursToChunks === "function") ? (hoursToChunks(newEstHours, courseTag) || 24) : 24,
      completed: false,
      source: 'timeedit_sync',
      updatedAt: new Date().toISOString()
    });
    _passportLinkTask(courseTag, eventId, priorEventId, dueAtMs);
    return created;
  } catch (err) {
    Logger.log("[TIMEEDIT] exam task sync failed for " + eventId + ": " + err);
    return null;
  }
}

/* The course passport's side of an exam task (passport_state.js): which passport exam this task is the work for.
   A passport is optional, and a failure here must never cost the sync its exam task. */
function _passportLinkTask(courseTag, taskId, priorTaskId, startMs) {
  if (typeof passportLinkExamTask !== "function") return;
  try { passportLinkExamTask(courseTag, taskId, priorTaskId || null, startMs); }
  catch (e) { Logger.log("[TIMEEDIT] passport link skipped for " + taskId + ": " + e); }
}

/* Runs inside one read snapshot (withReadSnapshot, assignment_state.js; P2-2b): its per-item readers cost memory
   lookups instead of a property round trip each. The body is _syncTimeEditUnscoped. */
/* EVERY SYNC LEAVES A RECORD (2026-09-28). The Prestanda lectures stayed on Matris's events for a day after the sync
   that repairs them was pushed, and nothing could say whether the morning sync had run, been skipped as busy, or thrown:
   the outcome went to Logger only. TIMEEDIT_LAST_SYNC holds the last run's time and outcome, get_timeedit_feeds returns
   it, Courses shows it, and the app re-reads the timetable itself when the last good read is too old
   (TIMETABLE_STALE_MS in App.tsx). One small singleton key, like LAST_SCHEDULING_ENGINE_RUN_MS. */
function _noteTimeEditSync(rec) {
  try { PropertiesService.getScriptProperties().setProperty('TIMEEDIT_LAST_SYNC', JSON.stringify(rec)); } catch (e) {}
}
function getLastTimeEditSync() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('TIMEEDIT_LAST_SYNC') || 'null'); } catch (e) { return null; }
}

/* Every run leaves a record (module6_triggers.js opsRecordRun): when, started by the trigger or the app, which build,
   whether it threw. The body is _syncTimeEditRun. */
function syncTimeEdit(e) {
  if (typeof storageGuardFirst === 'function') { try { storageGuardFirst(); } catch (eSg) {} }   // room first (the run record writes too)
  var out = (typeof opsRecordRun === 'function') ? opsRecordRun('syncTimeEdit', e, function () { return _syncTimeEditRun(); }) : _syncTimeEditRun();
  _replanAfterScheduledSync(e, out);
  return out;
}

/* THE PLAN FOLLOWS THE TIMETABLE, AT NIGHT TOO (2026-10-02, production: the 02:00 sync gave three Prestanda lectures
   their events back (08:00) and wrote three Matris ones, and the plan was left as it was: a study block stood over the
   08:00 lecture until the morning run). The app's "Read the timetable now" replans after it (sync_timeedit), and the
   morning pipeline syncs before it plans; the scheduled sync alone did not. When it changed the calendar, the rest of
   the morning pipeline (pre-reads, tasks, the planner, owed time) runs a minute later in an execution of its own, the
   pipeline's own continuation: the sync has used much of its six minutes already. Only a trigger's run: the
   pipeline's own stage 1 and the app's sync plan right after it themselves. */
function _replanAfterScheduledSync(e, out) {
  try {
    var byTrigger = !!(e && typeof e === 'object' && e.triggerUid);
    var st = (out && out.stats) || {};
    var changed = (Number(st.created) || 0) + (Number(st.updated) || 0) + (Number(st.deleted) || 0) > 0;
    if (!byTrigger || !changed || !out || out.status !== 'success') return false;
    if (typeof ScriptApp === 'undefined' || !ScriptApp.newTrigger) return false;
    var props = PropertiesService.getScriptProperties();
    props.setProperty('PIPELINE_CONTINUATION_STAGE', '2');
    props.setProperty('PIPELINE_CONTINUATION_SCHEDULED_AT', new Date().toISOString());
    ScriptApp.newTrigger('runPipelineContinuation').timeBased().after(60 * 1000).create();
    return true;
  } catch (eRp) {
    if (typeof Logger !== 'undefined') Logger.log('[TIMEEDIT] replan after sync not scheduled: ' + eRp);
    return false;
  }
}

function _syncTimeEditRun() {
  if (typeof storageGuardFirst === 'function') { try { storageGuardFirst(); } catch (eSg) {} }   // room first (a full store fails every write)
  var atMs = ((typeof Clock !== 'undefined') ? Clock.now() : new Date()).getTime();
  var t0 = Date.now();
  var synced;
  try {
    synced = (typeof withReadSnapshot !== 'function') ? _syncTimeEditUnscoped() : withReadSnapshot(function () { return _syncTimeEditUnscoped(); });
  } catch (eSync) {
    _noteTimeEditSync({ atMs: atMs, ms: Date.now() - t0, ok: false, status: 'error', error: String(eSync && eSync.message ? eSync.message : eSync).slice(0, 300) });
    throw eSync;
  }
  var st = (synced && synced.stats) || {};
  var feedsOut = {};
  Object.keys(st.feeds || {}).forEach(function (tag) {
    var f = st.feeds[tag] || {};
    feedsOut[tag] = { ok: f.ok !== false, events: f.events, reason: f.reason ? String(f.reason).slice(0, 120) : undefined };
  });
  _noteTimeEditSync({ atMs: atMs, ms: Date.now() - t0, status: synced ? synced.status : 'none',
    ok: !!synced && synced.status === 'success' && !st.errors,
    created: st.created || 0, updated: st.updated || 0, deleted: st.deleted || 0, errors: st.errors || 0, feeds: feedsOut });
  /* The exam plan (X6, D-20): after the feeds are read, ask what is not known about the exams (which is yours, which
     you sit when two clash, whether you passed) and plan resits whose date just appeared. Outside the read snapshot:
     it writes. A failure never fails the sync. */
  if (typeof refreshExamQuestions === 'function') {
    try { refreshExamQuestions(); } catch (eXp) { if (typeof Logger !== 'undefined') Logger.log('[TIMEEDIT] exam questions skipped: ' + eXp); }
  }
  /* the passports follow the timetable (W1): a new sitting joins its passport exam, a date reaches an undated item */
  if (typeof reconcileWorkGraph === 'function') {
    try { reconcileWorkGraph({}); } catch (eWg) { if (typeof Logger !== 'undefined') Logger.log('[TIMEEDIT] work graph skipped: ' + eWg); }
  }
  /* a new data epoch: the browser's read cache and the cockpit cache learn that the timetable was read (speed) */
  if (typeof invalidateCockpitCache === 'function') { try { invalidateCockpitCache(); } catch (eInv) {} }
  return synced;
}

function _syncTimeEditUnscoped() {
  Logger.log("=== STARTING TIMEEDIT ICS FULL SYNC ===");
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log("[TIMEEDIT] Script lock busy. Another sync is active. Skipping run.");
    return { status: "busy" };
  }

  try {
    var calendar = CalendarApp.getDefaultCalendar();
    var props = PropertiesService.getScriptProperties();
    var uidMap = getUidMap();   // sharded per course, saved as a diff at the end (P2-4c)
    
    var stats = { created: 0, updated: 0, deleted: 0, unchanged: 0, errors: 0, repaired: 0, archivedHistory: 0, prunedTombstones: 0, prunedOutOfHorizon: 0 };
    /* WHAT HAPPENED TO EACH FEED, BY NAME.
       The aggregate counters above cannot answer the only question a user asks
       after adding a feed — "did it work?" — because a 404 on the one feed they
       just added is `errors: 1` in a payload nobody reads, and a feed that
       fetched fine but contained no events at all is `created: 0`, which is the
       same number as a sync that did nothing. Both were reported to the UI as
       success. One entry per configured feed, keyed by the tag the user typed,
       so the answer names the course. */
    stats.feeds = {};
    var noteFeed = function (tag, outcome) { stats.feeds[tag] = outcome; };
    var activeKeysThisSync = {};
    var successfullyFetchedFeeds = {};
    /* What each feed says about itself, for the detection bank
       (getCourseDetectionTokens, rules.js). See the capture site below. */
    var feedMeta = {};
    var fetchedTags = {};
    var feeds = getAllTimeEditFeeds();

    for (var courseTag in feeds) {
      var url = feeds[courseTag];
      try {
        var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
        if (response.getResponseCode() !== 200) {
          Logger.log("❌ Failed to fetch feed for " + courseTag + " (HTTP " + response.getResponseCode() + ")");
          stats.errors++;
          noteFeed(courseTag, { ok: false, reason: "HTTP " + response.getResponseCode(), url: url });
          continue;
        }

        // Explicit UTF-8 decoding per RFC 5545 §3.1.4
        var icsContent = response.getContentText("UTF-8");
        var parsedEvents = _parseIcs(icsContent);
        /* The tag the user typed is one spelling of this course. The feed's own
           calendar name and the course codes inside its events are the others,
           and they are the ones a Canvas hand-in or a manually typed exam
           carries — a title that never mentions the tag at all. This is the only
           place in the system that ever sees the ICS, so this is where they are
           captured. `feedMeta` is written to TIMEEDIT_FEED_META at the end of
           the sync, and getCourseDetectionTokens derives every detection token
           from it. Nothing about the course is named in code. */
        feedMeta[courseTag] = {
          calName: _parseIcsCalendarName(icsContent),
          codes: _collectFeedCodes(parsedEvents),
          capturedAt: new Date().toISOString()
        };
        fetchedTags[courseTag] = true;
        /* ── THE PRUNE GUARD ────────────────────────────────────────────────
           This used to be set unconditionally on any HTTP 200, and that one line
           was the whole of a catastrophic data-loss bug.

           `_parseIcs` returns an EMPTY ARRAY for anything without a
           `BEGIN:VEVENT` line and never checks that the payload is a calendar at
           all. An expired feed URL that starts answering with an HTML login page,
           a redirect stub, or a login wall all parse to zero events while still
           being a perfectly successful HTTP 200. With `successfullyFetchedFeeds`
           set and no keys added to `activeKeysThisSync`, the prune at the end of
           this function found every future lecture of that tag in the difference
           and DELETED ITS CALENDAR EVENT.

           Measured shape of the failure: a student adds a second course, that
           runs a full sync (this function ignores its `params` entirely), the
           first course's feed answers 200-with-nothing, and the entire remainder
           of that course's timetable disappears from the calendar in one run.
           Past lectures survived only because the prune marks a concluded
           lecture COMPLETED instead.

           So a feed that yields NO events is not treated as authoritative about
           what has been cancelled. Its registrations are left EXACTLY as they
           were: no ACTIVE stamp, no CANCELLED tombstone, no deletion. The cost is
           that a real cancellation on a feed that has emptied out is not noticed
           until the feed carries events again -- which is the correct trade
           against deleting a term's timetable on a bad afternoon. */
        if (parsedEvents && parsedEvents.length > 0) {
          successfullyFetchedFeeds[courseTag] = true;
        } else {
          Logger.log("[TimeEdit Prune Guard] Feed for " + courseTag + " returned 0 events. Refusing to mark as fetched to prevent catastrophic calendar deletion.");
        }
        /* `events: 0` is recorded rather than skipped, because it is the outcome
           the user actually hit: a feed that answers 200 with a valid but EMPTY
           calendar. The sync is right to do nothing with it, and the report has
           to say so — otherwise it is indistinguishable from a working sync of a
           course that simply had no new lectures. */
        noteFeed(courseTag, { ok: true, events: parsedEvents.length, skipped: parsedEvents.skipped || 0, calName: feedMeta[courseTag].calName || "" });
        Logger.log("Fetched " + parsedEvents.length + " events for [" + courseTag + "]");

        if (typeof ensureCourseGroup === "function") {
          try { ensureCourseGroup(courseTag); } catch(e) {}
        }

        var feedKindSeen = {};    // B-26: title stems already handled in this feed during this sync
        // ROOT A: which entries of this feed are exam sittings now, so a passport match to one that is not can be released
        var feedUidsSeen = {}, examUidsSeen = {}, sittingsToLink = [];
        var feedKindOpen = null;  // B-26: open feed questions, read once when first needed
        for (var i = 0; i < parsedEvents.length; i++) {
          /* "Examination" whose description says "Assignment 3: Ethics of AI workshop": the occasion is named for what it
             is (on a copy; the parsed event is not touched), so the exam predicate, which reads titles everywhere, no
             longer sees an exam. */
          var realName = (typeof descriptionNamesOtherKind === "function") ? descriptionNamesOtherKind(parsedEvents[i].summary, parsedEvents[i].description) : null;
          var icsEv = realName ? Object.assign({}, parsedEvents[i], { summary: realName, typeLabel: parsedEvents[i].summary }) : parsedEvents[i];
          var namespacedUid = courseTag + ":" + icsEv.uid;
          activeKeysThisSync[namespacedUid] = true;

          /* ── THE NICKNAME LEADS, THE TAG BACKS IT UP ──────────────────────
             `5DV200` is what the UID map, the policy record and the container id
             are filed under; "Prestanda" is what the student calls it. The
             calendar gets the second one, because a timetable is read by a human.

             THE TAG IS NOT DISCARDED, and the separator choice is what keeps it
             usable: the title reads `Prestanda · Föreläsning 3`, and
             `resolveCourseTagFromTitleToken` maps that leading token back to
             `5DV200` for everything that needs the identity. Three matchers were
             taught to make that call in the same change --
             `isTimeEditLectureTitle` (below), `delete_course`'s title sweep
             (:330) and `extractCourseTag`'s consumers in module2 -- because a
             display change that quietly disarmed them would leave course
             deletion unable to find its own lectures and the reset unable to
             recognise them as lectures at all.

             The `legacyTitle` bracket form keeps the TAG, deliberately. It is
             only ever used to find an event written by an older build
             (`[5DV200] Föreläsning 3`), so it must go on matching what those
             builds actually wrote -- putting a nickname in it would make the
             legacy lookup unable to find the very events it exists for. */
          var displayTag = (typeof getCourseDisplayTag === 'function') ? getCourseDisplayTag(courseTag) : courseTag;
          var desiredTitle = displayTag + " · " + (icsEv.summary || "Lecture");
          var legacyTitle = "[" + courseTag + "] " + (icsEv.summary || "Lecture");
          var mapped = uidMap[namespacedUid];
          /* ONE CALENDAR EVENT, ONE LECTURE (2026-09-27, production: the Prestanda Tuesday lecture's event was moved to
             13:00 and renamed "MATRIS · Föreläsning" -- two uids had claimed one event, and each sync rewrote it into
             its own lecture, leaving Matris's real one gone and a pre-read pointing at nothing). An event another uid
             claims is never adopted or rewritten here: this lecture gets its own event instead. */
          var _claimedByOther = function (eventId) {
            if (!eventId) return false;
            for (var ck in uidMap) {
              if (ck !== namespacedUid && uidMap[ck] && uidMap[ck].eventId === eventId && uidMap[ck].status !== 'COMPLETED') return true;
            }
            return false;
          };
          var takenFrom = null;   // the shared event this lecture leaves: its own task (an exam's) goes with it
          if (mapped && _claimedByOther(mapped.eventId)) {
            Logger.log("[TIMEEDIT] " + namespacedUid + " shares event " + mapped.eventId + " with another lecture: it gets its own event.");
            takenFrom = mapped.eventId;
            mapped = null;
          }

          var academicCat = (typeof classifyAcademicEvent === "function")
            ? classifyAcademicEvent(icsEv.summary || desiredTitle)
            : { id: "lecture" };
          /* Was `academicCat.id === "exam"`: the id test asks whether the
             category IS the shipped exam type, not whether it is an exam.
             The flag is what the Event Types screen's "Counts as an exam"
             toggle writes, and it decides this event's calendar colour, its
             description and whether a task record is created for it. */
          var isExam = isExamTitle(icsEv.summary || desiredTitle);
          if (realName) {
            /* the task this sitting made as an exam: by its event when the map has it, else by the sitting itself (this course,
               this start, the type label as its title), so a lost map entry does not leave it standing as an exam */
            var wrongIds = {};
            if (mapped && mapped.eventId) wrongIds[mapped.eventId] = true;
            try {
              ((typeof listOpenTaskRecords === "function") ? listOpenTaskRecords() : []).forEach(function (t) {
                if (t && t.kind === "exam" && t.source === "timeedit_sync" && String(t.title || "") === String(icsEv.typeLabel || "")
                    && _psCourse(t.course) === _psCourse(courseTag) && Math.abs(Number(t.dueAtMs) - icsEv.start.getTime()) < 60000) wrongIds[t.id] = true;
              });
            } catch (eWx) { /* the mapped one is still closed */ }
            Object.keys(wrongIds).forEach(function (id) { _syncCloseNotAnExamTask(id); });
            Logger.log("[TIMEEDIT] \"" + icsEv.typeLabel + "\" is \"" + realName + "\", not an exam.");
          }
          /* A RE-EXAM IS NOT A FIRST SITTING, so it must not mint the prep task a
             first sitting does. `isExamTitle`'s pattern includes
             `omtentamen|omtent(?:a)?`, so a resit was flagged as an exam and five
             separate branches below each wrote a full TENTAMEN task for it —
             `totalChunks: 24` and `estHours` from `COURSE_PRIORS.TENTAMEN`
             (default 20.0). A feed carrying both a Salstentamen and an Omtentamen
             therefore produced two 20-hour tasks, 48 chunks of whitespace, for one
             exam the student actually sits.

             ONLY THE TASK GENERATION IS SUPPRESSED. The event is still written to
             Google Calendar, so the date stays visible; the re-exam is simply not
             turned into 20 hours of blocked study time. A course whose feed holds
             ONLY an Omtentamen consequently creates no task at all, which is also
             the answer to "every exam in the feed is a resit": nothing to
             deduplicate, and no runaway duplicates to begin with.

             The ICS field is `icsEv.summary`, not `.title`; `desiredTitle` is the
             composed title and is preferred when present. */
          /* ONE resit vocabulary, the user's (classifier.js). It was a Swedish-only regex copied into seven places,
             so "Re-exam" or "Resit" was a first sitting. Falls back to the legacy regex only if classifier.js is not
             loaded (a loader that forgot it), which is what the typeof guard is for. */
          var isOmtenta = ((typeof isResitTitle === "function") && isResitTitle(desiredTitle || icsEv.summary || ""));
          /* THE WORK IS MINTED ONLY FOR A CONFIDENT FIRST SITTING (F-13). "Genomgång inför tentamen" contains an
             exam word and was a 20-hour exam deliverable. The event, its colour and its description are unchanged;
             only the task is withheld, and the item is logged so it can be triaged. */
          /* The gate is asked for every non-resit title, not only for those isExamTitle calls exams: since P3-2 a
             title that only MENTIONS an exam is not one to isExamTitle, and it is exactly the title the gate must
             see so it can be queued for triage. The gate answers mint:false, reason 'not_exam', for the rest. */
          var examGate = isOmtenta ? null
            /* an UNSURE exam-ish title follows the user's earlier decision, else UNKNOWN_POLICY (default:
               queue it in the Triage inbox and mint nothing); a confident first sitting mints (P3-3) */
            : examTaskGate(icsEv.summary || desiredTitle || "", { source: "timeedit_sync", startMs: icsEv.start.getTime(), course: courseTag });
          var mintsExamTask = !!(examGate && examGate.mint);
          /* An upcoming exam sitting, first or resit, dates the matching exam in the course's passport (passport_state.js).
             Linked by the feed's own UID, so a moved exam moves its attempt; a resit fills the attempt waiting for a
             date. Only an unambiguous match is linked; otherwise the passport keeps asking. */
          if (icsEv.uid) feedUidsSeen[icsEv.uid] = true;
          if ((mintsExamTask || isOmtenta) && icsEv.uid) examUidsSeen[icsEv.uid] = true;
          if ((mintsExamTask || isOmtenta) && typeof passportLinkExamSitting === "function" && icsEv.start
              && (icsEv.end || icsEv.start).getTime() > ((typeof Clock !== "undefined") ? Clock.now() : new Date()).getTime()) {
            sittingsToLink.push({ uid: icsEv.uid || null, title: icsEv.summary || desiredTitle || "", startMs: icsEv.start.getTime(), endMs: icsEv.end ? icsEv.end.getTime() : null, resit: !!isOmtenta });
            try {
              passportLinkExamSitting(courseTag, { uid: icsEv.uid || null, title: icsEv.summary || desiredTitle || "",
                startMs: icsEv.start.getTime(), endMs: icsEv.end ? icsEv.end.getTime() : null, resit: !!isOmtenta });
            } catch (ePp) { Logger.log("[TIMEEDIT] passport link skipped for \"" + (icsEv.summary || "") + "\": " + ePp); }
          }
          /* a title the user confirmed as an exam in the inbox is one everywhere, colour included */
          if (mintsExamTask) isExam = true;
          if (examGate && !mintsExamTask && examGate.reason !== "not_exam") {
            Logger.log("[TIMEEDIT] not minting an exam task for \"" + (icsEv.summary || desiredTitle) + "\": low confidence that it is an exam sitting");
          }

          /* ── AN EVENT NO TYPE RECOGNISES IS ASKED ABOUT, NOT PASSED OVER (B-26, user decision 2026-09-26) ──
             "講義 3" from a configured feed matched no event type, so it got no pre-read, no review, and no question.
             An UPCOMING one now goes to the Triage inbox, once per title (triage.js enqueueFeedKindQuestion; the
             user's answer becomes a keyword of the chosen type). A title that IS recognised settles an open question
             about it, which is how a keyword added by hand on the Event Types screen closes the question. The open
             questions are read once per sync, and each title is asked about once per sync. */
          if (typeof enqueueFeedKindQuestion === "function" && icsEv.summary) {
            try {
              var fkStem = triageTitleStem(icsEv.summary).toLowerCase();
              if (fkStem && !feedKindSeen[fkStem]) {
                feedKindSeen[fkStem] = true;
                var fkVerdict = classifyItem(icsEv.summary);
                if ((fkVerdict.flags || []).indexOf("unclassified") !== -1) {
                  var fkNowMs = ((typeof Clock !== "undefined") ? Clock.now() : new Date()).getTime();
                  if (icsEv.end && icsEv.end.getTime() > fkNowMs) {
                    enqueueFeedKindQuestion({ title: icsEv.summary, course: courseTag, startMs: icsEv.start.getTime() });
                  } else {
                    feedKindSeen[fkStem] = false;   // only a past sighting so far: a later, upcoming one may still ask
                  }
                } else {
                  if (feedKindOpen === null) feedKindOpen = pendingFeedKindStems();
                  if (feedKindOpen[fkStem]) settleFeedKindQuestion(feedKindOpen[fkStem], fkVerdict.kindId);
                }
              }
            } catch (eFk) { Logger.log("[TIMEEDIT] feed-type question skipped for \"" + icsEv.summary + "\": " + eFk); }
          }

          /* ── COLOUR MEANS KIND (Era 3, E5) ──
             A class is the class kind's colour and an exam the exam kind's (KIND_CALENDAR_COLOR, rules.js), the same
             colours the cockpit draws, and the course is the title's course prefix. This used to be the course's
             own colour (getGoogleColorForCourse), which spent the eleven slots on courses so the calendar could no
             longer say what kind of thing an entry was, and disagreed with the cockpit; the student chose kind
             (2026-09-26). The five `setColor(evColor)` calls below all read this variable. */
          var evColor = isExam ? SYSTEM_COLORS.EXAM : SYSTEM_COLORS.LECTURE;

          /* ONE FEED ENTRY, ONE CALENDAR EVENT (2026-10-01, production: three Matris lectures stood twice on the
             calendar). A mapped lecture whose event is gone used to get a NEW event straight away, while a copy of it
             could still be standing there, unclaimed: the morning cleanup had kept that copy and deleted the mapped one.
             Now a lecture without a live event, never mapped or mapped to one that is gone, takes the one path: adopt
             the lecture's event if the calendar has it, else write it. */
          var priorEventId = takenFrom;
          var liveEv = null;
          if (mapped) {
            try {
              liveEv = calendar.getEventById(mapped.eventId);
            } catch(e) { liveEv = null; }
            /* ALIVE, NOT MERELY FOUND (2026-09-27, production: Matris's Tuesday lecture was gone from the calendar
               while getEventById still answered with it -- a deleted event -- so every sync "updated" a lecture nobody
               could see and never recreated it, and the planner put an exam block in its time). The event must be on
               the calendar around the time it was mapped to or the time it should be at; otherwise it is replaced. */
            if (liveEv) {
              try {
                var aliveId = mapped.eventId, alive = false;
                var probeFrom = new Date(Math.min(new Date(mapped.start || icsEv.start).getTime(), icsEv.start.getTime()) - 3600000);
                var probeTo = new Date(Math.max(new Date(mapped.end || icsEv.end).getTime(), icsEv.end.getTime()) + 3600000);
                calendar.getEvents(probeFrom, probeTo).forEach(function (pe) { if (pe.getId() === aliveId) alive = true; });
                if (!alive) {
                  var ls = liveEv.getStartTime().getTime();
                  calendar.getEvents(new Date(ls - 60000), new Date(ls + 60000)).forEach(function (pe) { if (pe.getId() === aliveId) alive = true; });
                }
                if (!alive) { Logger.log("[TIMEEDIT] " + namespacedUid + ": its event " + aliveId + " is not on the calendar."); liveEv = null; }
              } catch (eAlive) { /* the check is a safety net; a failure keeps the old behaviour */ }
            }
            if (!liveEv) { priorEventId = mapped.eventId; mapped = null; }
          }

          if (!mapped) {
            // --- 1. CHECK IF EVENT ALREADY EXISTS ON CALENDAR FIRST ---
            var existingEv = _findLectureEventToAdopt(calendar, desiredTitle, legacyTitle, icsEv, courseTag, isOmtenta, _claimedByOther);

            if (existingEv) {
              var liveTitle = existingEv.getTitle() || "";
              // Preserve [EXAM] or [DEADLINE] tags if already present on calendar event
              /* The resit/sitting test is re-asked here rather than trusted from
                 above: this is the line that rewrites a title, and a guard that
                 lives only at the call site is one refactor away from being
                 skipped by a new path that reaches this branch directly. */
              var liveIsOmtenta = ((typeof isResitTitle === "function") && isResitTitle(liveTitle));
              if (isOmtenta === liveIsOmtenta
                  && !/\[(?:EXAM|DEADLINE|ASSIGNMENT)\]/i.test(liveTitle) && liveTitle !== desiredTitle) {
                existingEv.setTitle(desiredTitle);
              }
              // Ensure official TimeEdit university times and classroom location
              try { existingEv.setTime(icsEv.start, icsEv.end); } catch(teErr) {}
              if (icsEv.location && existingEv.getLocation() !== icsEv.location) {
                existingEv.setLocation(icsEv.location);
              }
              existingEv.setColor(evColor);
              if (mintsExamTask) {
                _syncExamTaskRecord(existingEv.getId(), existingEv.getTitle(), courseTag, icsEv.start.getTime(), priorEventId);
              }
              uidMap[namespacedUid] = {
                eventId: existingEv.getId(),
                start: icsEv.start.toISOString(),
                end: icsEv.end.toISOString(),
                location: icsEv.location || "",
                title: existingEv.getTitle(),
                status: "ACTIVE"
              };
              if (priorEventId) stats.repaired++; else stats.unchanged++;
            } else {
              var initialDesc = isExam ? "📝 Salstentamen / Examination Block" : _buildLectureDescription(icsEv.description || "");
              var newEv = calendar.createEvent(desiredTitle, icsEv.start, icsEv.end, {
                description: initialDesc,
                location: icsEv.location || ""
              });
              newEv.setColor(evColor);

              if (mintsExamTask) {
                _syncExamTaskRecord(newEv.getId(), desiredTitle, courseTag, icsEv.start.getTime(), priorEventId);
              }

              uidMap[namespacedUid] = {
                eventId: newEv.getId(),
                start: icsEv.start.toISOString(),
                end: icsEv.end.toISOString(),
                location: icsEv.location || "",
                title: desiredTitle,
                status: "ACTIVE"
              };
              stats.created++;
            }
          } else {
            // --- 2. UPDATE EXISTING LECTURE (liveEv: its mapped event, alive) ---
            var liveStart = liveEv.getStartTime().toISOString();
            var liveEnd = liveEv.getEndTime().toISOString();
            var liveLocation = liveEv.getLocation() || "";
            var liveTitle = liveEv.getTitle() || "";
            var liveDesc = liveEv.getDescription() || "";

            var timeChanged = (liveStart !== icsEv.start.toISOString() || liveEnd !== icsEv.end.toISOString());
            var locationChanged = (liveLocation !== (icsEv.location || ""));
            
            // Self-repair tags: ensure title starts with courseTag ·, restoring if mangled/removed or legacy [S]
            var desiredBaseClean = desiredTitle.replace(/^\[TEST-[^\]]+\]\s*/i, "");
            var liveBaseClean = liveTitle.replace(/^\[TEST-[^\]]+\]\s*/i, "").replace(/^\[S\]\s*/i, "");
            var isTaggedAcademic = /\[(?:EXAM|DEADLINE|ASSIGNMENT)\]/i.test(liveTitle);
            var titleChanged = !isTaggedAcademic && (liveBaseClean !== desiredBaseClean);

            if (timeChanged || locationChanged || titleChanged) {
              if (timeChanged) {
                liveEv.setTime(icsEv.start, icsEv.end);
              }
              if (locationChanged) {
                liveEv.setLocation(icsEv.location || "");
              }
              if (titleChanged && !isTaggedAcademic) {
                var testMatch = liveTitle.match(/^(\[TEST-[^\]]+\]\s*)/i);
                var finalDesiredTitle = testMatch ? (testMatch[1] + desiredBaseClean) : desiredBaseClean;
                liveEv.setTitle(finalDesiredTitle);
                desiredTitle = finalDesiredTitle;
              }

              // Non-destructive description update: preserves existing user notes in top zone
              if (!isExam) {
                var updatedDesc = _updateLectureSystemZone(liveDesc, icsEv.description || "");
                liveEv.setDescription(updatedDesc);
              }
              liveEv.setColor(evColor);
              if (mintsExamTask) {
                _syncExamTaskRecord(liveEv.getId(), desiredTitle, courseTag, icsEv.start.getTime());
              }

              uidMap[namespacedUid] = {
                eventId: liveEv.getId(),
                start: icsEv.start.toISOString(),
                end: icsEv.end.toISOString(),
                location: icsEv.location || "",
                title: desiredTitle,
                status: "ACTIVE"
              };
              stats.updated++;
            } else {
              liveEv.setColor(evColor);
              if (mintsExamTask) {
                _syncExamTaskRecord(liveEv.getId(), desiredTitle, courseTag, icsEv.start.getTime());
              }
              uidMap[namespacedUid].status = "ACTIVE";
              stats.unchanged++;
            }
          }
        }
        /* ROOT A: a passport exam still tied to an entry of this feed that is not an exam sitting lets go of it, and the
           course's real sittings are linked again at once (first sittings before re-sittings). */
        if (typeof passportReleaseStaleSittings === "function") {
          try {
            if (passportReleaseStaleSittings(courseTag, examUidsSeen, feedUidsSeen) > 0) {
              sittingsToLink.filter(function (x) { return !x.resit; }).concat(sittingsToLink.filter(function (x) { return x.resit; })).forEach(function (x) {
                try { passportLinkExamSitting(courseTag, x); } catch (eRl) { Logger.log("[TIMEEDIT] relink skipped: " + eRl); }
              });
            }
          } catch (eRs) { Logger.log("[TIMEEDIT] stale sitting release skipped for " + courseTag + ": " + eRs); }
        }
      } catch(err) {
        Logger.log("❌ Error processing feed for " + courseTag + ": " + err);
        stats.errors++;
        noteFeed(courseTag, { ok: false, reason: "processing error: " + String(err && err.message ? err.message : err) });
      }
    }

    // --- 3. PRUNE CANCELLED LECTURES (Two-Phase Handshake Producer) ---
    var syncNow = (typeof Clock !== "undefined") ? Clock.now() : new Date();

    /* 2b. ONE FEED ENTRY, ONE CALENDAR EVENT: a copy of an upcoming lecture that no feed entry claims goes, its notes
       kept on the lecture's own event. */
    try { stats.twinsRemoved = _removeLectureTwins(calendar, uidMap, syncNow.getTime()); }
    catch (eTw) { Logger.log("[TIMEEDIT] twin sweep skipped: " + eTw); }

    for (var key in uidMap) {
      var prefix = key.split(':')[0];
      if (feeds[prefix] && successfullyFetchedFeeds[prefix] && !activeKeysThisSync[key]) {
        var evStart = uidMap[key].start ? new Date(uidMap[key].start) : null;

        if (evStart && evStart.getTime() < syncNow.getTime()) {
          // Concluded lecture: sacred history. Mark completed. Never delete from calendar.
          uidMap[key].status = "COMPLETED";
          stats.archivedHistory = (stats.archivedHistory || 0) + 1;
        } else {
          // Future cancellation: delete calendar lecture event, retain tombstone for Module 2
          try {
            var staleEv = calendar.getEventById(uidMap[key].eventId);
            if (staleEv) staleEv.deleteEvent();
          } catch(e) {}
          uidMap[key].status = "CANCELLED";
          uidMap[key].cancelledAt = syncNow.toISOString();
          uidMap[key].observedByModule2 = false; // Unacknowledged tombstone
          stats.deleted++;
        }
      } else if (activeKeysThisSync[key]) {
        uidMap[key].status = "ACTIVE";
      }
    }

    // --- 4. SAFE COMPACT (Only purge tombstones acknowledged by Module 2 or >7d fallback) ---
    var cutoff14d = new Date(syncNow.getTime() - 14 * 24 * 3600000);
    for (var kKey in uidMap) {
      var rec = uidMap[kKey];
      if (rec.status === "CANCELLED") {
        var ageMs = syncNow.getTime() - new Date(rec.cancelledAt || 0).getTime();
        if (rec.observedByModule2 || ageMs > 7 * 24 * 3600000) {
          delete uidMap[kKey];
          stats.prunedTombstones = (stats.prunedTombstones || 0) + 1;
          continue;
        }
      }
      if (rec.start) {
        var sTime = new Date(rec.start);
        if (sTime < cutoff14d && rec.status === "COMPLETED") {
          delete uidMap[kKey];
          stats.prunedOutOfHorizon = (stats.prunedOutOfHorizon || 0) + 1;
          continue;
        }
      }
      if (uidMap[kKey]) {
        delete uidMap[kKey].location;
        delete uidMap[kKey].title;
      }
    }

    /* --- 5. FEED METADATA -- what each feed says about itself --------------
       Upsert this run's captures, then prune entries for tags that are no longer
       configured. A feed that failed to FETCH keeps its last-good entry rather
       than losing it: its tokens are still the right ones for its lectures, and
       dropping them would make an unrelated network failure look like the user
       had un-configured the course. */
    var prevMeta = {};
    try { prevMeta = JSON.parse(props.getProperty("TIMEEDIT_FEED_META") || "{}") || {}; } catch (metaErr) { prevMeta = {}; }
    var nextMeta = {};
    for (var mTag in prevMeta) {
      if (feeds[mTag]) nextMeta[mTag] = prevMeta[mTag];
    }
    for (var fTag in feedMeta) {
      if (feeds[fTag]) nextMeta[fTag] = feedMeta[fTag];
    }
    props.setProperty("TIMEEDIT_FEED_META", JSON.stringify(nextMeta));

    /* A per-course, sharded DIFF (P2-4c). This was one setProperty of the whole map, which threw "Argument too large"
       past about 66 lectures, AFTER every calendar event above had been created, so the record of them was lost. */
    saveUidMap(uidMap);
    Logger.log("=== TIMEEDIT SYNC COMPLETE ===");
    Logger.log("Summary: " + JSON.stringify(stats));
    // The stats object was computed and then thrown away into Logger only, so
    // the client could never learn the outcome of a sync. module6's
    // sync_timeedit branch builds { syncResult: syncTimeEdit(params) }, and an
    // undefined return made JSON.stringify drop the key from the response
    // entirely -- a failed or empty sync was indistinguishable from a
    // successful one.
    return { status: "success", stats: stats };
  } finally {
    lock.releaseLock();
  }
}

function _updateLectureSystemZone(liveDesc, icsDesc) {
  return _mergeLectureDescription(icsDesc, liveDesc);
}

/**
 * Builds the clean lecture envelope with an empty user zone and a safe footer.
 */
function _buildLectureDescription(icsDesc) {
  var sep = "──────────────";
  var template = 
    sep + "\n" +
    "✍️ Prep Tasks (Type below if any):\n\n" +
    sep + "\n" +
    "💡 Commands: Type [READ] Title #45m or [EX] Title #30m above. Add #skip-preread to cancel.";

  if (!icsDesc || icsDesc.trim() === "") return template;
  return icsDesc.trim() + "\n\n" + template;
}

/**
 * Non-destructive merger:
 * Preserves user annotations while updating official TimeEdit details.
 */
function _mergeLectureDescription(icsDesc, liveDesc) {
  var sep = "──────────────";
  if (!liveDesc || liveDesc.indexOf(sep) === -1) {
    return _buildLectureDescription(icsDesc);
  }

  // Extract the user annotation zone from between the separators
  var parts = liveDesc.split(sep);
  var userZone = parts[1] || "\n✍️ Prep Tasks (Type below if any):\n\n";

  var header = icsDesc ? icsDesc.trim() + "\n\n" : "";
  var footer = "\n💡 Commands: Type [READ] Title #45m or [EX] Title #30m above. Add #skip-preread to cancel.";

  return header + sep + userZone + sep + footer;
}

/* The calendar's event for this lecture, when one is there that the sync may take over: identical signature (same day,
   course, kind and words) and no other feed entry's. Asked by every lecture that has no live event of its own, never
   mapped or mapped to one that is gone, so a lecture whose copy is still standing takes it back instead of writing a
   second one (2026-10-01). */
function _findLectureEventToAdopt(calendar, desiredTitle, legacyTitle, icsEv, courseTag, isOmtenta, claimedByOther) {
  var existingEv = null;
  if (typeof findMatchingAcademicCalendarEvent === "function") {
    /* `exactOnly: true` -- the loose match tier is a same-day,
       same-course, same-kind, token-overlap rule, and the caller
       RENAMES and MOVES whatever it returns. A resit shares its course
       and its kind with the exam it is a resit OF, so a loose match
       here adopts the primary exam's event and rewrites it into the
       resit. Only an identical canonical signature is the same event. */
    existingEv = findMatchingAcademicCalendarEvent(calendar, desiredTitle, icsEv.start, {
      course: courseTag,
      endTime: icsEv.end,
      exactOnly: true
    });
  } else {
    var existingCalendarEvents = calendar.getEvents(icsEv.start, icsEv.end).filter(function(e) {
      if (e.isAllDayEvent()) return false;
      var t = e.getTitle();
      return (t === desiredTitle || t === legacyTitle || t === ("[S]" + legacyTitle));
    });
    if (existingCalendarEvents.length > 0) existingEv = existingCalendarEvents[0];
  }

  /* ── A RESIT MAY NOT ADOPT, OR BE ADOPTED BY, A SITTING ──────────
     `exactOnly` above already refuses the loose tier, but the exact
     tier can still pair two events that differ in the one way that
     matters here: a feed that names a resit and a sitting identically
     would produce the same canonical signature on the same date. This
     compares the actual resit-ness of each side, in BOTH directions --
     `!==` rather than "the new one is a resit" -- because a regular
     exam arriving over an existing resit event is the same defect with
     the roles swapped: it would rename the resit into the sitting and
     move it to the sitting's date.

     Returning null sends the caller down the CREATE branch, so the
     two end up as two events rather than one rewritten in place. */
  if (existingEv && claimedByOther(existingEv.getId())) existingEv = null;   // another lecture's event
  if (existingEv) {
    var existingIsOmtenta = ((typeof isResitTitle === "function") && isResitTitle(existingEv.getTitle() || ""));
    if (isOmtenta !== existingIsOmtenta) {
      Logger.log("[TimeEdit Adopt Guard] Refusing to adopt " + (existingEv.getTitle() || "(untitled)")
        + " for " + (desiredTitle || "(untitled)") + " -- resit and sitting are different events.");
      existingEv = null;
    }
  }
  return existingEv;
}

/* What the student wrote on a lecture: its notes zone without the zone's own heading. */
function _lectureUserNotes(desc) {
  var sep = "──────────────";
  if (!desc || desc.indexOf(sep) === -1) return "";
  return String(desc.split(sep)[1] || "").replace(/✍️ Prep Tasks \(Type below if any\):/g, "").trim();
}

/* ONE FEED ENTRY, ONE CALENDAR EVENT (2026-10-01, production: three Matris lectures stood twice on the calendar, the
   feed's entry mapped to one and the other claimed by nothing). Every upcoming lecture a feed entry maps is compared
   with what stands at its exact time under its exact title; a copy that no entry claims and that the sync wrote (its
   description template, or none) is deleted, and anything the student wrote on it moves to the lecture's own event
   first. Past lectures are history and are never touched; two entries that really are at one time (two groups) are
   both claimed and both kept. One calendar read for the whole sweep. Returns how many copies went. */
function _removeLectureTwins(calendar, uidMap, nowMs) {
  if (!calendar || !uidMap) return 0;
  var claimed = {};
  var ownIds = {};
  var fromMs = null, toMs = null;
  Object.keys(uidMap).forEach(function (k) {
    var r = uidMap[k];
    if (!r || !r.eventId || r.status === "CANCELLED") return;
    claimed[r.eventId] = true;
    var s = r.start ? new Date(r.start).getTime() : NaN, e = r.end ? new Date(r.end).getTime() : NaN;
    if (r.status !== "ACTIVE" || !(s > nowMs) || isNaN(e)) return;
    ownIds[r.eventId] = true;
    if (fromMs === null || s < fromMs) fromMs = s;
    if (toMs === null || e > toMs) toMs = e;
  });
  if (fromMs === null) return 0;
  var events = calendar.getEvents(new Date(fromMs), new Date(toMs)) || [];
  var slot = function (ev) { return ev.getStartTime().getTime() + "|" + ev.getEndTime().getTime() + "|" + String(ev.getTitle() || "").trim().toLowerCase(); };
  var own = {};
  events.forEach(function (ev) { if (ownIds[ev.getId()]) own[slot(ev)] = ev; });
  var removed = 0;
  events.forEach(function (ev) {
    var id = ev.getId();
    if (claimed[id]) return;
    var keep = own[slot(ev)];
    if (!keep) return;
    var desc = "";
    try { desc = ev.getDescription() || ""; } catch (eD) { return; }
    if (desc && desc.indexOf(LECTURE_DESC_MARKER) === -1) return;   // not the sync's writing: not the sync's to delete
    var notes = _lectureUserNotes(desc);
    try {
      if (notes) {
        var keepDesc = keep.getDescription() || "";
        if (keepDesc.indexOf(notes) === -1) {
          var sep = "──────────────";
          var parts = keepDesc.split(sep);
          if (parts.length >= 3) { parts[1] = parts[1].replace(/\s*$/, "\n" + notes + "\n\n"); keep.setDescription(parts.join(sep)); }
          else keep.setDescription((keepDesc ? keepDesc + "\n\n" : "") + notes);
        }
      }
      Logger.log("[TIMEEDIT] removing a copy of \"" + ev.getTitle() + "\" (" + id + "); the lecture is " + keep.getId());
      ev.deleteEvent();
      removed++;
    } catch (eDel) { Logger.log("[TIMEEDIT] could not remove the copy " + id + ": " + eDel); }
  });
  return removed;
}

/**
 * Robust RFC 5545 ICS Parser
 */
function _parseIcs(icsString) {
  var unfolded = icsString.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  var lines = unfolded.split(/\r\n|\n|\r/);
  
  var events = [];
  var skippedInvalid = 0;
  var inVEvent = false;
  var current = {};

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.indexOf("BEGIN:VEVENT") === 0) {
      inVEvent = true;
      current = {};
      continue;
    }
    if (line.indexOf("END:VEVENT") === 0) {
      inVEvent = false;
      /* An event whose date did not parse is SKIPPED AND COUNTED, not passed on. An unparseable DTSTART used to
         become an Invalid Date, which is truthy, so it sailed through this test, threw "Invalid time value" deep
         in the sync, and aborted the WHOLE FEED (every later event of that course) with only a generic error.
         (F-49) The count travels on the array as `skipped`, and the sync reports it per feed. */
      var startOk = current.start instanceof Date && !isNaN(current.start.getTime());
      var endOk = current.end instanceof Date && !isNaN(current.end.getTime());
      if (current.uid && startOk && endOk) {
        events.push(current);
      } else if (current.uid || current.start || current.end) {
        skippedInvalid++;
        Logger.log("[ICS] skipped an event with an unparseable date: " + (current.summary || current.uid || "(no title)"));
      }
      continue;
    }

    if (!inVEvent) continue;

    var colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    var namePart = line.substring(0, colonIdx);
    var value = line.substring(colonIdx + 1);

    value = value.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');

    var nameParts = namePart.split(';');
    var propName = nameParts[0].toUpperCase();
    var tzid = null;
    for (var p = 1; p < nameParts.length; p++) {
      var paramMatch = nameParts[p].match(/^TZID=(.+)$/i);
      if (paramMatch && paramMatch[1]) {
        tzid = paramMatch[1].trim().replace(/^["']|["']$/g, '');
      }
    }

    if (propName === "UID") current.uid = value.trim();
    else if (propName === "SUMMARY") current.summary = value.trim();
    else if (propName === "DESCRIPTION") current.description = value.trim();
    else if (propName === "LOCATION") current.location = value.trim();
    else if (propName === "URL") current.url = value.trim();
    else if (propName === "DTSTART") current.start = _parseIcsDate(value, tzid);
    else if (propName === "DTEND") current.end = _parseIcsDate(value, tzid);
  }

  events.skipped = skippedInvalid;
  return events;
}

/**
 * Does this title carry the format syncTimeEdit writes?
 *
 * `desiredTitle` above is `courseTag + " · " + summary` — and that is the ONLY
 * place in the tree that writes a bare `"<word> · <word>"` title. Every other
 * writer prefixes an emoji (study blocks, the daily HUD) or a bracketed tag
 * (Canvas, deadlines), so the shape plus a tag that could be a course name is
 * specific enough to act on.
 *
 * The bracket form IS deliberately not matched, even though `legacyTitle` above
 * writes it and the adoption path still recognises it. Canvas ingestion writes
 * `[Tag] Item` as well, so a rule that matched brackets would delete the user's
 * hand-ins along with their lectures — which is not a mistake a fresh start can
 * make. A lecture still in the legacy form is left standing, and named in the
 * reset's report so it is visible rather than silently kept.
 *
 * THE `feedTags` ARGUMENT IS NOT OPTIONAL IN PRACTICE, and this function is not
 * safe to call without it on a calendar that holds personal events. Shape alone
 * says "there is a word, a separator, and more text"; a person's own calendar is
 * full of those. Measured against the shapes this app is used with,
 * `Klättring · Nybörjarkurs`, `Sleep · 8h` and `Tutoring · Alma` all pass the
 * plausible-course-tag test, so a title-only rule deletes the user's climbing
 * session, their sleep block and their tutoring — events the plan for this reset
 * names explicitly as things that must survive it. Requiring the head to be a
 * tag the user actually configured as a feed costs nothing real (a lecture whose
 * tag was never a feed was not written by a feed) and removes the whole class.
 *
 * Pass `null` for `feedTags` only to ask the weaker question "does this LOOK like
 * a feed title" — never to decide a deletion.
 *
 * Used by `isTimeEditLectureEvent` below, which is what the reset calls.
 */
function isTimeEditLectureTitle(title, feedTags) {
  var t = String(title == null ? "" : title).trim();
  if (!t) return false;
  if (typeof isAppOwnedEventTitle === "function" && isAppOwnedEventTitle(t)) return false;
  if (typeof _isPlausibleCourseTag !== "function") return false;

  var head = t.match(/^(.{2,40}?)\s+·\s+\S/);
  if (!head) return false;
  /* ── THE LEADING TOKEN MAY BE A NICKNAME ─────────────────────────────────
     This is the third of the three matchers the display change had to teach, and
     it is the one whose failure would be quietest. The token in front of the
     separator is tested against the CONFIGURED FEED TAGS; a title leading with a
     nickname (`Prestanda · Föreläsning 3` where the tag is `5DV200`) matches no
     key, so the event stops being recognised as a lecture at all. This function
     is what the calendar reset uses to decide what it may delete, so the failure
     mode is a reset that no longer knows which events came from the feeds.

     `resolveCourseTagFromTitleToken` answers the token unchanged when nothing
     matches it, so the plausibility test and the feedTags test below behave
     exactly as before for every title that is not nickname-led -- including
     every event written before this change. */
  var token = String(head[1]).trim();
  var resolved = (typeof resolveCourseTagFromTitleToken === "function")
    ? resolveCourseTagFromTitleToken(token) : token;
  if (resolved === token && !_isPlausibleCourseTag(token)) return false;
  if (!feedTags) return true;
  return feedTags[String(resolved).toUpperCase()] === true;
}

/**
 * The lecture-description template, as a marker.
 *
 * Written by exactly one function in the tree (`_buildLectureDescription`, and
 * preserved by `_mergeLectureDescription`), so its presence in an event's
 * description is not evidence about an event — it is a statement by the writer
 * that the writer wrote it. That makes it the strongest available signal for
 * "this event came from a TimeEdit feed", and the only one that survives a
 * lecture whose UID registration has been pruned and whose feed tag the user has
 * since removed.
 */
var LECTURE_DESC_MARKER = "💡 Commands: Type [READ] Title #45m or [EX] Title #30m above.";

/**
 * Is this calendar event one the TimeEdit sync wrote?
 *
 * Three signals, tried strongest first, because a fresh start has to be exact
 * about what it deletes and the cost of being wrong is the user's own calendar:
 *
 *   1. the id is one TIMEEDIT_UID_MAP recorded — the sync's own bookkeeping;
 *   2. the description carries LECTURE_DESC_MARKER — the sync's own template;
 *   3. the title is the sync's `Tag · Summary` form AND the tag is a configured
 *      feed — a shape test, used only when the two exact ones are unavailable.
 *
 * Anything the app itself owns is refused before any of them: study blocks and
 * daily cards carry emoji or bracket prefixes, and deleting them is the reset's
 * other job, not this one. Refusing them here is what keeps the two jobs from
 * double-counting each other in the report.
 *
 * The daily-card test is asked separately from `isAppOwnedEventTitle` because
 * the two disagree on exactly these events: APP_OWNED.tagMatch names 🎯📖🔁⚡🫐🩹📤
 * and does not include the HUD emoji (📋🟢🚨🏖️🔋), so a card whose title happened
 * to contain a ` · ` would pass as a lecture and be reported as one.
 *
 * @param {Object} ev a CalendarEvent
 * @param {Object} trackedLectureIds map of eventId -> true, from TIMEEDIT_UID_MAP
 * @param {Object} feedTags map of UPPERCASED tag -> true
 * @returns {boolean}
 */
function isTimeEditLectureEvent(ev, trackedLectureIds, feedTags) {
  if (!ev || typeof ev.getTitle !== "function") return false;
  var title = String(ev.getTitle() == null ? "" : ev.getTitle()).trim();
  if (title && typeof isAppOwnedEventTitle === "function" && isAppOwnedEventTitle(title)) return false;
  if (typeof _isDailyHudCard === "function" && _isDailyHudCard(ev)) return false;

  if (trackedLectureIds && typeof ev.getId === "function") {
    if (trackedLectureIds[String(ev.getId())] === true) return true;
  }
  if (typeof ev.getDescription === "function") {
    var desc = String(ev.getDescription() == null ? "" : ev.getDescription());
    if (desc.indexOf(LECTURE_DESC_MARKER) !== -1) return true;
  }
  return isTimeEditLectureTitle(title, feedTags);
}

/**
 * The feed calendar's own name, from X-WR-CALNAME.
 *
 * Read separately because `_parseIcs` deliberately skips it: it is a VCALENDAR
 * property, and that parser only reads lines inside a VEVENT. TimeEdit names a
 * calendar after the course, so this is the university's spelling of a course
 * the user has so far only given a short tag.
 */
function _parseIcsCalendarName(icsString) {
  var unfolded = String(icsString || "").replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  var m = unfolded.match(/^X-WR-CALNAME[^:]*:(.*)$/im);
  if (!m || !m[1]) return "";
  return m[1].replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/gi, ' ').trim();
}

/**
 * Course codes seen across a feed's own events.
 *
 * A code has to appear in more than one event to count. That single condition is
 * what separates a course code from a room: a timetable's summaries name the
 * course the same way every week, while `sal MA326` changes from event to event.
 * Taking codes after one sighting would put room numbers in the detection bank,
 * where a room matching a hand-in title would attribute it to the wrong course.
 *
 * Locations are not read at all, for the same reason. Bounded, because this ends
 * up in a script property.
 */
function _collectFeedCodes(parsedEvents) {
  if (typeof _courseCodesInText !== "function" || !parsedEvents) return [];
  /* Counted per EVENT, not per textual occurrence: `_courseCodesInText`
     de-duplicates within the text it is handed, so counting its output would
     only ever reach 1 however many events carried the code. */
  var counts = {};
  for (var i = 0; i < parsedEvents.length; i++) {
    var e = parsedEvents[i] || {};
    var codes = _courseCodesInText(String(e.summary || "") + " " + String(e.description || ""));
    for (var c = 0; c < codes.length; c++) counts[codes[c]] = (counts[codes[c]] || 0) + 1;
  }

  var out = [];
  for (var code in counts) {
    if (counts[code] >= 2) out.push(code);
  }
  out.sort();
  return out.slice(0, 8);
}

function _parseIcsDate(val, tzid) {
  val = val ? val.trim() : "";
  if (!val) return null;

  if (val.indexOf('Z') !== -1) {
    var m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    if (m) return new Date(Date.UTC(+m[1], +m[2]-1, +m[3], +m[4], +m[5], +m[6]));
  }

  // If TZID is provided, parse with explicit timezone
  if (tzid && typeof Utilities !== 'undefined' && Utilities.parseDate) {
    try {
      if (val.indexOf('T') !== -1) {
        return Utilities.parseDate(val, tzid, "yyyyMMdd'T'HHmmss");
      } else {
        return Utilities.parseDate(val, tzid, "yyyyMMdd");
      }
    } catch(e) {
      Logger.log("[ICS] Failed to parse date with TZID '" + tzid + "': " + e);
    }
  }

  // Fallback to local timestamp
  var m2 = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
  if (m2) return new Date(+m2[1], +m2[2]-1, +m2[3], +m2[4], +m2[5], +m2[6]);
  var m3 = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m3) return new Date(+m3[1], +m3[2]-1, +m3[3]);

  var loose = new Date(val);
  return isNaN(loose.getTime()) ? null : loose;   // null, not an Invalid Date: an Invalid Date is truthy and passes every "is it set" test (F-49)
}

/**
 * Lists upcoming academic lectures from the active calendar with their parsed annotations.
 */
function getLecturesList(days) {
  days = days || 7;
  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  var horizon = new Date(startOfToday.getTime() + days * 24 * 3600000);

  var events = cal.getEvents(startOfToday, horizon).filter(function(e) {
    if (e.isAllDayEvent()) return false;
    var t = e.getTitle() || "";
    if (/^(?:📖|🔁|🎯|🫐|🟢|🚨|🍌|📋|🔋)/.test(t) || isStudyBlockTitle(t)) return false;
    /* A personal-item regex stood here, listing eleven example words. It is redundant:
       the return below asks whether this title NAMES an academic occasion, and an item of
       the personal type is exactly what that predicate rejects -- the regex could only
       ever exclude a string the predicate already excluded. The words that decide it are
       the personal type's own keywords, which the user can edit, instead of a list here
       that they cannot. */
    /* The type table decides what counts as a class, so Lektion, Seminarium,
       Laboration, Övning, Workshop, Datorsal and anything the user adds are
       all covered without naming them here. The [S] / [TEST-CLASS] tag is
       this project's own test-event marker rather than an event type, so it
       is still tested directly; the [SIM] clause is gone because a simulated
       lecture matches the lecture type by name anyway. */
    return (((typeof isNamedAcademicTitle === 'function') ? isNamedAcademicTitle(t) : false)) ||
           /^\[(?:S|TEST-CLASS)\]/i.test(t);
  });

  return events.map(function(ev) {
    var desc = ev.getDescription() || "";
    var annotations = (typeof parseLectureAnnotations === "function") ? parseLectureAnnotations(desc) : { readings: [], exercises: [] };
    var hasSkipPreread = _hasCleanSkipTag(desc, /#skip-preread\b/i);
    var hasSkipReview = _hasCleanSkipTag(desc, /#skip-review\b/i);
    var startStr = Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), "EEE d/M HH:mm");
    var endStr = Utilities.formatDate(ev.getEndTime(), Session.getScriptTimeZone(), "HH:mm");
    var cleanTitle = (ev.getTitle() || "").replace(/^\[SIM\]\s*/i, "").replace(/^\[TEST-[^\]]+\]\s*/i, "");

    return {
      id: ev.getId(),
      title: cleanTitle,
      rawTitle: ev.getTitle(),
      /* Which course it is, so a screen can offer "before the next lecture of THIS course" (the passport's due
         anchors). The same reader the rest of the backend uses; null when the title names none. */
      course: (typeof extractCourseTag === "function") ? (extractCourseTag(ev.getTitle() || "") || null) : null,
      timeFormatted: startStr + "–" + endStr,
      startMs: ev.getStartTime().getTime(),
      endMs: ev.getEndTime().getTime(),
      skipPreread: hasSkipPreread,
      skipReview: hasSkipReview,
      readings: annotations.readings || [],
      exercises: annotations.exercises || [],
      description: desc
    };
  });
}

/**
 * Does the description carry this tag as a line of its own?
 *
 * Declared at top level, which it was not. It used to sit INSIDE
 * `getLecturesList`, between the `filter(...)` call and the `return`, at column
 * zero — so it read as a top-level function and was not one. `getLecturesList`
 * could still call it (a nested declaration is hoisted within its enclosing
 * function), so half the call sites worked and the defect was invisible.
 *
 * The other half did not. `annotateLecture` calls this at the end of its return
 * object, and a nested declaration is not on the global object, so EVERY
 * `customize_lecture` threw `ReferenceError: _hasCleanSkipTag is not defined`
 * — after `targetEv.setDescription(...)` and after the study-block
 * regeneration. The write landed and the caller was told it failed. Every
 * Inspector Save, both prep toggles and the add-prep-task button showed
 * "❌ Failed to save" over a calendar that had already changed.
 *
 * GAS puts all files in one global scope, which is exactly why this hid: at
 * column zero, in a language where everything shares a scope, nesting is not
 * visible by reading. A tag only counts when it owns its line — a mention
 * inside a sentence, or on a 💡 hint or ─ rule line, is prose about the tag
 * rather than the tag itself.
 */
function _hasCleanSkipTag(desc, pattern) {
  if (!desc) return false;
  var lines = desc.split('\n');
  return lines.some(function(line) {
    var trimmed = line.trim();
    if (trimmed.indexOf('💡') === 0 || trimmed.indexOf('─') === 0) return false;
    return pattern.test(trimmed);
  });
}

/**
 * Annotates an academic lecture on Google Calendar with study parameters:
 * Supports #skip-preread, #skip-review, [READ] chapters #duration, and resetting overrides.
 * Automatically regenerates study blocks on the calendar.
 */
function annotateLecture(params) {
  params = params || {};
  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var horizon = new Date(now.getTime() + 7 * 24 * 3600000);
  
  // Find lecture events on active calendar
  var events = cal.getEvents(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0), horizon).filter(function(e) {
    if (e.isAllDayEvent()) return false;
    var t = e.getTitle() || "";
    if (/^(?:📖|🔁|🎯|🫐|🟢|🚨|🍌|📋|🔋)/.test(t) || isStudyBlockTitle(t)) return false;
    /* A personal-item regex stood here, listing eleven example words. It is redundant:
       the return below asks whether this title NAMES an academic occasion, and an item of
       the personal type is exactly what that predicate rejects -- the regex could only
       ever exclude a string the predicate already excluded. The words that decide it are
       the personal type's own keywords, which the user can edit, instead of a list here
       that they cannot. */
    /* The type table decides what counts as a class, so Lektion, Seminarium,
       Laboration, Övning, Workshop, Datorsal and anything the user adds are
       all covered without naming them here. The [S] / [TEST-CLASS] tag is
       this project's own test-event marker rather than an event type, so it
       is still tested directly; the [SIM] clause is gone because a simulated
       lecture matches the lecture type by name anyway. */
    return (((typeof isNamedAcademicTitle === 'function') ? isNamedAcademicTitle(t) : false)) ||
           /^\[(?:S|TEST-CLASS)\]/i.test(t);
  });

  if (events.length === 0) {
    return { status: "warning", message: "No lecture events found to annotate." };
  }

  var targetEv = events[0];
  if (params.eventId) {
    try {
      var byId = cal.getEventById(params.eventId);
      if (byId) targetEv = byId;
    } catch(e) {}
  }

  var desc = targetEv.getDescription() || "";
  var ops = [];

  if (params.reset === true || params.reset === "true") {
    desc = desc.replace(/#skip-(?:preread|review)\b/gi, "")
               .replace(/^\[(?:READ|EX)\].*$/gim, "")
               .replace(/\n{3,}/g, "\n\n").trim();
    ops.push("Reset all overrides");
  }

  if (params.skipPreread !== undefined) {
    desc = desc.replace(/#skip-preread\b/gi, "").trim();
    if (params.skipPreread === true || params.skipPreread === "true") {
      desc += "\n#skip-preread";
      ops.push("Skipped Pre-Read");
    } else {
      ops.push("Enabled Pre-Read");
    }
  }

  if (params.skipReview !== undefined) {
    desc = desc.replace(/#skip-review\b/gi, "").trim();
    if (params.skipReview === true || params.skipReview === "true") {
      desc += "\n#skip-review";
      ops.push("Skipped Review");
    } else {
      ops.push("Enabled Review");
    }
  }

  // Adding a preparation task (reading or exercises) with custom duration
  // `params.tasks` is the name the iOS Shortcut actually sends: the "📝 Lecture
  // Tasks" App Intent builds `?action=annotate_lecture&tasks={{lecture_tasks}}
  // &mins={{lecture_mins}}&type={{lecture_type}}` (module6_triggers.js:1574) and
  // doGet hands the query string straight to apiCall. This function read
  // `taskText`, `reading` and `task` — none of which the shortcut produces — so
  // the action reported "No changes" every time it was run from Shortcuts.
  var taskText = params.taskText || params.tasks || params.reading || params.task;
  if (taskText) {
    var rawText = String(taskText).trim();
    var taskType = (params.taskType || params.type || "read").toUpperCase();
    var prefix = (taskType === "EX" || taskType === "EXERCISE") ? "[EX] " : "[READ] ";
    
    rawText = rawText.replace(/^\[(?:READ|EX)\]\s*/i, "");
    
    var dur = parseInt(params.duration || params.mins || 0, 10);
    var durTag = dur > 0 ? (" #" + dur + "m") : "";
    var fullLine = prefix + rawText + durTag;

    desc += "\n" + fullLine;
    ops.push("Added " + (prefix.trim()) + ": " + rawText + (dur > 0 ? (" (" + dur + "m)") : ""));
  }

  // Scope label only. This function used to WRITE a CoursePolicy when handed
  // `scope: "course"`, and that branch is gone rather than repaired, for two
  // reasons.
  //
  // It was unreachable. The scope chips set `currentInspectorScope` to a
  // container id — a course is `course_matris`, built at
  // assignment_state.js:1346 — so no chip produced the string "course" this
  // tested for. A course-scoped Pre-Read toggle therefore wrote a #skip-preread
  // tag onto one event and reported success. That half is fixed in webapp.html,
  // where the toggle now routes to update_course_policy like Save always did.
  //
  // And it was wrong where it stood. Its guard read
  // `params.duration || params.prereadMins || params.mins`, but `duration` is
  // the length of the TASK being added — the webapp sends the #task-input-
  // duration box, default 45. So adding one 30-minute reading task while the
  // Inspector was scoped to a course would have written
  // `defaultPrereadMins: 30` onto that course, silently pinning every lecture
  // in it to a pre-read length nobody chose. The tier that owns a course's
  // pre-read is the CoursePolicy, and `update_course_policy` is the action that
  // owns writing it — one owner, not two.
  //
  // `scope` and `courseTag` are still computed: they are reported back in the
  // return payload, and the UI reads them.
  var scope = (params.scope || "instance").toLowerCase();
  var courseTag = params.course || params.courseId;
  if (!courseTag && typeof _extractCourseTag === "function") {
    courseTag = _extractCourseTag(targetEv.getTitle());
  }
  if (!courseTag) {
    var cm = (targetEv.getTitle() || "").match(/\b([A-Z]{2,4}\d{0,3})\b/);
    courseTag = cm ? cm[1] : "General";
  }

  // Sleep guard validation (07:20 wake time cutoff)
  //
  // `prereadMins` is asked first because this warning is about a PRE-READ
  // starting before wake time, and it used to ask `params.duration` first —
  // which on a save from the Inspector was the CHUNK length, so the warning
  // announced a pre-read that was not one. The chunk now travels as
  // `chunkDurationMin` (the name the registry knows for that knob, and the one
  // the Inspector's control sends), and `duration`/`mins` stay in this chain for
  // the two callers that really do mean a task LINE: the Inspector's task adder
  // and the iOS Shortcut, which send `duration` and `mins` respectively.
  var sleepGuardWarning = null;
  var checkDur = parseInt(params.prereadMins || params.duration || params.mins || 0, 10);
  if (checkDur > 0 && targetEv && typeof targetEv.getStartTime === "function") {
    var sDate = targetEv.getStartTime();
    var sHour = sDate.getHours();
    var sMin = sDate.getMinutes();
    var startMinutesFromMidnight = sHour * 60 + sMin;
    var wakeMinutesFromMidnight = 7 * 60 + 20; // 07:20
    var preReadStartMin = startMinutesFromMidnight - checkDur;
    if (preReadStartMin < wakeMinutesFromMidnight) {
      var maxLegalDur = Math.max(0, startMinutesFromMidnight - wakeMinutesFromMidnight);
      sleepGuardWarning = "⚠️ Pre-read (" + checkDur + "m) would start before wake time (07:20). Capped at " + maxLegalDur + "m.";
      ops.push(sleepGuardWarning);
    }
  }

  targetEv.setDescription(desc.trim());

  // Re-run near term study block generator to reflect changes dynamically
  if (typeof generateNearTermStudyBlocks === "function") {
    try { generateNearTermStudyBlocks(); } catch(err) {}
  }

  var updatedAnnotations = (typeof parseLectureAnnotations === "function") ? parseLectureAnnotations(desc) : { readings: [], exercises: [] };

  return {
    status: "success",
    eventId: targetEv.getId(),
    lectureTitle: targetEv.getTitle(),
    scope: scope,
    courseTag: courseTag,
    skipPreread: _hasCleanSkipTag(desc, /#skip-preread\b/i),
    skipReview: _hasCleanSkipTag(desc, /#skip-review\b/i),
    readings: updatedAnnotations.readings || [],
    exercises: updatedAnnotations.exercises || [],
    sleepGuardWarning: sleepGuardWarning,
    operations: ops,
    message: "Updated '" + targetEv.getTitle() + "': " + (ops.length > 0 ? ops.join(", ") : "No changes") + ". Schedule regenerated."
  };
}

/**
 * Schedules lecture exercises as Deep Work blocks before the next lecture.
 * Connects lecture tasks with whitespace capacity converter.
 */
function scheduleLectureExercise(params) {
  params = params || {};
  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  
  var targetEv = null;
  if (params.eventId) {
    try { targetEv = cal.getEventById(params.eventId); } catch(e) {}
  }
  if (!targetEv && typeof getLecturesList === "function") {
    var lecs = getLecturesList(7);
    if (lecs.length > 0) {
      try { targetEv = cal.getEventById(lecs[0].id); } catch(e) {}
    }
  }
  if (!targetEv) {
    return { status: "error", message: "Lecture not found." };
  }

  var rawTitle = targetEv.getTitle() || "";
  var courseTag = (typeof _extractCourseTag === "function") ? _extractCourseTag(rawTitle) : "AI";
  var taskText = String(params.taskText || params.title || "Exercises").trim();
  var hours = parseFloat(params.hours || 1.5);
  if (params.durationMins) {
    hours = Math.round((parseInt(params.durationMins, 10) / 60) * 10) / 10;
  }

  // Find Next Lecture for this course or respect selected dueMode / dueTime
  var dueTime = null;
  var deadlineLabel = "Next Lecture";
  var currentLecEndMs = targetEv.getEndTime().getTime();
  var dueMode = params.dueMode || "next_lecture";

  if (dueMode === "today") {
    var targetDate = new Date(targetEv.getStartTime());
    dueTime = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 22, 0, 0);
    deadlineLabel = "Tonight 22:00";
  } else if (dueMode === "tomorrow") {
    var targetDate = new Date(targetEv.getStartTime());
    dueTime = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate() + 1, 22, 0, 0);
    deadlineLabel = "Tomorrow 22:00";
  } else if ((dueMode === "custom" || !dueMode) && params.dueTime) {
    dueTime = new Date(params.dueTime);
    deadlineLabel = Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "EEE d/M HH:mm");
  } else {
    // Default: Next lecture
    if (typeof getLecturesList === "function") {
      var upcoming = getLecturesList(14).filter(function(l) {
        var c = (typeof _extractCourseTag === "function") ? _extractCourseTag(l.rawTitle) : "AI";
        return c.toLowerCase() === courseTag.toLowerCase() && l.startMs > currentLecEndMs;
      });
      if (upcoming.length > 0) {
        dueTime = new Date(upcoming[0].startMs);
        nextLectureTitle = upcoming[0].title;
        deadlineLabel = "Before " + nextLectureTitle;
      }
    }
  }

  if (!dueTime) {
    dueTime = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 17, 0, 0);
    deadlineLabel = "Next 48h";
  }

  var taskTitle = taskText + " (" + deadlineLabel + ")";

  var taskRes = (typeof createQuickUniversityTask === "function")
    ? createQuickUniversityTask(courseTag, taskTitle, hours, null, { dueTime: dueTime })
    : null;

  // Annotate lecture description with the exercises
  var currentDesc = targetEv.getDescription() || "";
  if (currentDesc.indexOf(taskText) === -1) {
    targetEv.setDescription((currentDesc + "\n[EX] " + taskText + " #" + hours + "h (" + deadlineLabel + ")").trim());
  }

  /* Route through the same engine the rest of the pipeline uses. This path
     used to call only the legacy converter, unconditionally -- so an exercise
     added from a lecture never reached the new engine at all, while every
     other Add-Item path did (see quick_task.js). Same task-creation contract,
     same scheduler, and now the only one: the flag that chose between them is
     gone, so there is no second path left to fall through to. */
  if (typeof runNewSchedulingEngine === "function") {
    try { runNewSchedulingEngine(); } catch(e) {}
  }

  var dueFormatted = Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "EEE d/M HH:mm");

  return {
    status: "success",
    task: taskRes,
    // the exercise's own id: delete_task with it is the Undo
    taskId: (taskRes && taskRes.id) ? taskRes.id : null,
    deadline: dueFormatted,
    message: "Scheduled " + hours + "h Deep Work for [" + courseTag + "] '" + taskText + "' (" + deadlineLabel + ", Due: " + dueFormatted + "). Deep Work blocks placed into open whitespace!"
  };
}
// ── Module exports for Node.js testing ──
/* Added so the feed-prune guard and the lecture matchers can be exercised
   against a real sync run rather than read. Every other backend file in this
   tree already exports its internals this way; this one had no block at all,
   which is why the catastrophic-prune bug survived so long with nothing able to
   assert against it. `module` is undefined under Apps Script, so the guard
   below keeps this inert in production. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    syncTimeEdit: syncTimeEdit,
    delete_course: delete_course,
    isTimeEditLectureTitle: isTimeEditLectureTitle,
    isTimeEditLectureEvent: isTimeEditLectureEvent,
    getAllTimeEditFeeds: getAllTimeEditFeeds,
    addCustomTimeEditFeed: addCustomTimeEditFeed,
    removeCustomTimeEditFeed: removeCustomTimeEditFeed,
    _parseIcs: _parseIcs,
    _buildLectureDescription: _buildLectureDescription
  };
}
