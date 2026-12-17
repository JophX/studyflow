/**
 * simulation_harness.js — Adversarial Testing Laboratory & Air-Gapped Simulation Surface
 * 
 * Implements:
 * 1. Dedicated Secondary Calendar ('Study Flow Simulation') with Fatal Containment Guards.
 * 2. Deterministic Virtual Time Integration (Clock.now()).
 * 3. Three-Stage Master Wipe Transaction (Arm -> Enumerate -> Delete -> Verify).
 * 4. Golden State Snapshot & Diff Engine.
 * 5. Concurrency Race & Idempotency Defenses (Request IDs & LockService).
 */

var SIMULATION_CALENDAR_NAME = "Study Flow Simulation";

/**
 * Resolves or creates the dedicated secondary simulation calendar.
 * Caches its ID in ScriptProperties.
 */
function getOrCreateSimulationCalendar() {
  var props = PropertiesService.getScriptProperties();
  var cachedId = props.getProperty("SIMULATION_CALENDAR_ID");
  
  if (cachedId) {
    try {
      var existing = CalendarApp.getCalendarById(cachedId);
      if (existing) return existing;
    } catch(e) {
      Logger.log("[SIM-HARNESS] Cached simulation calendar ID invalid: " + e);
    }
  }

  // Look up by name
  var calendars = CalendarApp.getCalendarsByName(SIMULATION_CALENDAR_NAME);
  if (calendars && calendars.length > 0) {
    var found = calendars[0];
    props.setProperty("SIMULATION_CALENDAR_ID", found.getId());
    return found;
  }

  // Create air-gapped secondary calendar
  var newCal = CalendarApp.createCalendar(SIMULATION_CALENDAR_NAME, {
    timeZone: Session.getScriptTimeZone()
  });
  props.setProperty("SIMULATION_CALENDAR_ID", newCal.getId());
  Logger.log("[SIM-HARNESS] Created dedicated secondary simulation calendar: " + newCal.getId());
  return newCal;
}

function getSimulationCalendarId() {
  var props = PropertiesService.getScriptProperties();
  var cached = props.getProperty("SIMULATION_CALENDAR_ID");
  if (cached) return cached;
  var cal = getOrCreateSimulationCalendar();
  return cal.getId();
}

/**
 * FATAL CONTAINMENT GUARD:
 * Hard invariant asserting that the target calendar is strictly the secondary simulation calendar.
 * Immediately throws a fatal exception if any operation attempts to write to the Primary Calendar!
 */
function assertSimulationTarget(calendar) {
  if (!calendar) throw new Error("FATAL: Target calendar is null or undefined!");
  
  var primaryId = CalendarApp.getDefaultCalendar().getId();
  var simCalId = getSimulationCalendarId();
  var targetId = calendar.getId();

  if (targetId === primaryId) {
    throw new Error("🚨 CRITICAL CONTAINMENT BREACH: Simulation operation attempted to write to Primary Calendar! [Target ID: " + targetId + "]");
  }

  if (targetId !== simCalId) {
    throw new Error("🚨 TARGET MISMATCH: Calendar ID [" + targetId + "] does not match Simulation Calendar ID [" + simCalId + "]");
  }

  return true;
}

/**
 * Returns current active simulation Run ID or generates a new one.
 */
function getSimulationRunId() {
  var props = PropertiesService.getScriptProperties();
  var runId = props.getProperty("SIMULATION_RUN_ID");
  if (!runId) {
    runId = "ACID-" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd-HHmm") + "-" + Math.random().toString(36).substring(2, 6).toUpperCase();
    props.setProperty("SIMULATION_RUN_ID", runId);
  }
  return runId;
}

function resetSimulationRunId() {
  var props = PropertiesService.getScriptProperties();
  var newId = "ACID-" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd-HHmm") + "-" + Math.random().toString(36).substring(2, 6).toUpperCase();
  props.setProperty("SIMULATION_RUN_ID", newId);
  return newId;
}

/**
 * Safe Event Creator with Explicit Simulation Metadata
 */
function createSimulatedEvent(calendar, title, startTime, endTime, options) {
  assertSimulationTarget(calendar);
  options = options || {};
  
  var prefixedTitle = title.indexOf("[SIM]") === 0 ? title : ("[SIM] " + title);
  var runId = getSimulationRunId();
  var nowIso = (typeof Clock !== "undefined" && Clock.now) ? Clock.now().toISOString() : new Date().toISOString();

  var metaPayload = {
    environment: "SIMULATION",
    runId: runId,
    entityType: options.entityType || "STUDY_BLOCK",
    simCreatedAt: nowIso,
    source: "ACID_TEST"
  };

  var fullDescription = (options.description || "") + "\n\n────────────────────────────\n" +
    "SIMULATION_METADATA: " + JSON.stringify(metaPayload);

  var evOptions = {
    description: fullDescription,
    location: options.location || ""
  };

  var ev = calendar.createEvent(prefixedTitle, startTime, endTime, evOptions);
  if (options.color) ev.setColor(options.color);
  return ev;
}

/**
 * Safe All-Day Event Creator with Explicit Simulation Metadata
 */
function createSimulatedAllDayEvent(calendar, title, date, options) {
  assertSimulationTarget(calendar);
  options = options || {};
  
  var prefixedTitle = title.indexOf("[SIM]") === 0 ? title : ("[SIM] " + title);
  var runId = getSimulationRunId();
  var nowIso = (typeof Clock !== "undefined" && Clock.now) ? Clock.now().toISOString() : new Date().toISOString();

  var metaPayload = {
    environment: "SIMULATION",
    runId: runId,
    entityType: options.entityType || "DAILY_HUD",
    simCreatedAt: nowIso,
    source: "ACID_TEST"
  };

  var fullDescription = (options.description || "") + "\n\n────────────────────────────\n" +
    "SIMULATION_METADATA: " + JSON.stringify(metaPayload);

  var evOptions = {
    description: fullDescription
  };

  var ev = calendar.createAllDayEvent(prefixedTitle, date, evOptions);
  if (options.color) ev.setColor(options.color);
  return ev;
}

/* ============================================================
   THREE-STAGE MASTER WIPE TRANSACTION
   ============================================================ */

/**
 * Stage 1: Arm the wipe transaction with an ephemeral token valid for 90 seconds.
 */
function armSimulationWipe() {
  var token = "ARM-" + Math.random().toString(36).substring(2, 8).toUpperCase();
  var expiresAt = Date.now() + 90000;
  var props = PropertiesService.getScriptProperties();
  props.setProperty("SIM_WIPE_ARM_TOKEN", token);
  props.setProperty("SIM_WIPE_EXPIRES_AT", String(expiresAt));

  var enumState = enumerateSimulationState();
  return {
    armed: true,
    token: token,
    expiresInSeconds: 90,
    targetCalendar: SIMULATION_CALENDAR_NAME,
    stateSummary: enumState
  };
}

/**
 * Stage 2: Enumerate all simulated objects across calendar and storage.
 */
function enumerateSimulationState() {
  var cal = getOrCreateSimulationCalendar();
  assertSimulationTarget(cal);

  // Scan wide window covering simulation dates (2026-01-01 to 2028-01-01)
  var scanStart = new Date(2026, 0, 1);
  var scanEnd = new Date(2028, 0, 1);
  var events = cal.getEvents(scanStart, scanEnd);

  var simEvents = [];
  events.forEach(function(e) {
    simEvents.push({
      id: e.getId(),
      title: e.getTitle(),
      start: Utilities.formatDate(e.getStartTime(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"),
      isAllDay: e.isAllDayEvent(),
      description: e.getDescription() || ""
    });
  });

  // Enumerate Session Map
  var sm = (typeof getSessionMap === "function") ? getSessionMap() : {};
  var simSessionKeys = [];
  for (var k in sm) {
    if (k.indexOf("SIM_") === 0 || (sm[k] && sm[k].isSimulation)) {
      simSessionKeys.push(k);
    }
  }

  return {
    eventCount: simEvents.length,
    events: simEvents,
    sessionMapKeyCount: simSessionKeys.length,
    sessionKeys: simSessionKeys,
    clockState: (typeof Clock !== "undefined") ? Clock.getState() : null
  };
}

/**
 * Stage 3: Execute Master Wipe with Arming Token Verification.
 */
function executeMasterWipe(token) {
  var props = PropertiesService.getScriptProperties();
  var savedToken = props.getProperty("SIM_WIPE_ARM_TOKEN");
  var expiresAt = parseInt(props.getProperty("SIM_WIPE_EXPIRES_AT") || "0", 10);

  if (!token || token !== savedToken) {
    throw new Error("WIPE REJECTED: Invalid arming token. Call armSimulationWipe() first.");
  }

  if (Date.now() > expiresAt) {
    props.deleteProperty("SIM_WIPE_ARM_TOKEN");
    throw new Error("WIPE REJECTED: Arming token expired. Please re-arm.");
  }

  var cal = getOrCreateSimulationCalendar();
  assertSimulationTarget(cal);

  var scanStart = new Date(2026, 0, 1);
  var scanEnd = new Date(2028, 0, 1);
  var events = cal.getEvents(scanStart, scanEnd);
  var deletedCount = 0;

  events.forEach(function(ev) {
    try {
      ev.deleteEvent();
      deletedCount++;
    } catch(e) {
      Logger.log("Error deleting sim event: " + e);
    }
  });

  // Clean simulation session and assignment state
  props.deleteProperty("SESSION_MAP_SIM");
  props.deleteProperty("STUDY_BLOCK_MAP_SIM");
  clearUidMap({ sim: true });
  props.deleteProperty("ASSIGN_INDEX_SIM");

  var allProps = props.getProperties();
  for (var pk in allProps) {
    if (pk.indexOf("ASSIGN_SIM:") === 0 || pk.indexOf("SESS_SIM:") === 0) {
      props.deleteProperty(pk);
    }
  }

  // Reset clock to wall-clock time
  if (typeof Clock !== "undefined") Clock.reset();

  // Clear arming tokens and snapshots
  props.deleteProperty("SIM_WIPE_ARM_TOKEN");
  props.deleteProperty("SIM_WIPE_EXPIRES_AT");
  props.deleteProperty("SIM_LAST_SNAPSHOT");
  resetSimulationRunId();

  // VERIFY: assert 0 events remain
  var remaining = cal.getEvents(scanStart, scanEnd).length;
  var verifiedEmpty = (remaining === 0);

  Logger.log("MASTER WIPE COMPLETED: Deleted " + deletedCount + " events. Verified empty: " + verifiedEmpty);

  return {
    success: true,
    deletedEventCount: deletedCount,
    cleanedSessionKeys: 0,
    verifiedCalendarEmpty: verifiedEmpty,
    verifiedClockReset: !Clock.isSimulation()
  };
}

/**
 * Clean Sweep Reset: Unconditionally wipes ALL simulation events and properties.
 * Leaves the simulation calendar at 0 events (pure blank slate).
 */
function executeCleanReset() {
  var cal = getOrCreateSimulationCalendar();
  assertSimulationTarget(cal);

  var scanStart = new Date(2026, 0, 1);
  var scanEnd = new Date(2028, 0, 1);
  var events = cal.getEvents(scanStart, scanEnd);
  var deletedCount = 0;

  events.forEach(function(ev) {
    try {
      ev.deleteEvent();
      deletedCount++;
    } catch(e) {
      Logger.log("Error deleting sim event: " + e);
    }
  });

  var props = PropertiesService.getScriptProperties();
  props.deleteProperty("SESSION_MAP_SIM");
  props.deleteProperty("STUDY_BLOCK_MAP_SIM");
  clearUidMap({ sim: true });
  props.deleteProperty("ASSIGN_INDEX_SIM");
  props.deleteProperty("ASSIGNMENT_RECORDS_SIM");
  props.deleteProperty("PENDING_LECTURE_CONFLICTS");

  var allProps = props.getProperties();
  for (var pk in allProps) {
    if (pk.indexOf("ASSIGN_SIM:") === 0 || pk.indexOf("SESS_SIM:") === 0 || pk.indexOf("SIM_") === 0) {
      props.deleteProperty(pk);
    }
  }

  if (typeof Clock !== "undefined") {
    Clock.set(new Date(2027, 0, 11, 8, 0, 0));
  }
  resetSimulationRunId();

  var remaining = cal.getEvents(scanStart, scanEnd).length;
  Logger.log("CLEAN RESET COMPLETED: Deleted " + deletedCount + " events. Remaining: " + remaining);

  return {
    status: "success",
    deletedCount: deletedCount,
    remainingCount: remaining,
    clock: (typeof Clock !== "undefined") ? Clock.getState() : null,
    message: "Simulation calendar completely wiped (0 events). Blank canvas ready."
  };
}

/* ============================================================
   GOLDEN STATE SNAPSHOT & DIFF ENGINE
   ============================================================ */

/**
 * Captures an instantaneous snapshot of the simulation calendar and engine state.
 */
function captureSimulationSnapshot(calendar) {
  calendar = calendar || getOrCreateSimulationCalendar();
  assertSimulationTarget(calendar);

  var simNow = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var startOfWeek = new Date(simNow.getFullYear(), simNow.getMonth(), simNow.getDate() - 2, 0, 0, 0);
  var endOfWeek = new Date(simNow.getFullYear(), simNow.getMonth(), simNow.getDate() + 8, 23, 59, 59);

  var events = calendar.getEvents(startOfWeek, endOfWeek);
  var eventList = [];

  events.forEach(function(ev) {
    eventList.push({
      id: ev.getId(),
      title: ev.getTitle(),
      startMs: ev.getStartTime().getTime(),
      endMs: ev.getEndTime().getTime(),
      startTimeStr: Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"),
      endTimeStr: Utilities.formatDate(ev.getEndTime(), Session.getScriptTimeZone(), "HH:mm"),
      color: ev.getColor() || "default",
      isAllDay: ev.isAllDayEvent()
    });
  });

  var snapshot = {
    timestamp: Date.now(),
    simulatedNow: simNow.toISOString(),
    eventCount: eventList.length,
    events: eventList
  };

  PropertiesService.getScriptProperties().setProperty("SIM_LAST_SNAPSHOT", JSON.stringify(snapshot));
  return snapshot;
}

/**
 * Computes structured diff between previous snapshot and current state.
 */
function computeSimulationDiff(prevSnapshot, curSnapshot) {
  prevSnapshot = prevSnapshot || JSON.parse(PropertiesService.getScriptProperties().getProperty("SIM_LAST_SNAPSHOT") || "null");
  curSnapshot = curSnapshot || captureSimulationSnapshot();

  if (!prevSnapshot) {
    return {
      status: "initial_snapshot",
      diffs: [],
      currentCount: curSnapshot.eventCount
    };
  }

  var prevMap = {};
  prevSnapshot.events.forEach(function(e) { prevMap[e.id] = e; });

  var curMap = {};
  curSnapshot.events.forEach(function(e) { curMap[e.id] = e; });

  var diffs = [];

  // 1. Created events
  curSnapshot.events.forEach(function(e) {
    if (!prevMap[e.id]) {
      diffs.push({
        type: "CREATED",
        id: e.id,
        title: e.title,
        time: e.startTimeStr + "–" + e.endTimeStr,
        badge: "+ CREATED"
      });
    }
  });

  // 2. Moved or Resized events
  curSnapshot.events.forEach(function(e) {
    var prev = prevMap[e.id];
    if (prev) {
      var moved = (prev.startMs !== e.startMs);
      var resized = ((prev.endMs - prev.startMs) !== (e.endMs - e.startMs));

      if (moved || resized) {
        diffs.push({
          type: moved ? "MOVED" : "RESIZED",
          id: e.id,
          title: e.title,
          fromTime: prev.startTimeStr + "–" + prev.endTimeStr,
          toTime: e.startTimeStr + "–" + e.endTimeStr,
          badge: moved ? "~ MOVED" : "~ RESIZED"
        });
      }
    }
  });

  // 3. Deleted events
  prevSnapshot.events.forEach(function(e) {
    if (!curMap[e.id]) {
      diffs.push({
        type: "DELETED",
        id: e.id,
        title: e.title,
        time: e.startTimeStr + "–" + e.endTimeStr,
        badge: "- DELETED"
      });
    }
  });

  return {
    status: "computed",
    diffCount: diffs.length,
    diffs: diffs,
    prevEventCount: prevSnapshot.eventCount,
    currentEventCount: curSnapshot.eventCount
  };
}

/* ============================================================
   REQUEST ID IDEMPOTENCY & CONCURRENCY DEFENSES
   ============================================================ */

/**
 * Checks request ID for mobile and web invocations to reject duplicate rapid taps.
 * Returns true if request is new; false if duplicate within 30 seconds.
 */
function validateRequestId(requestId) {
  if (!requestId) return true;
  var cache = CacheService.getScriptCache();
  var existing = cache.get("REQ_" + requestId);
  if (existing) {
    Logger.log("[CONCURRENCY] Duplicate request rejected: " + requestId);
    return false;
  }
  cache.put("REQ_" + requestId, "processed", 45); // 45s TTL
  return true;
}
