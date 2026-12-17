/**
 * demo_engine.js — Live Scenario Fixtures & Autonomous Action Operators
 * 
 * Target: Air-gapped Secondary Calendar ('Study Flow Simulation')
 * Synchronized with Deterministic Virtual Clock (Clock.now())
 */

var SIM_BASE_DATE = "2027-01-11"; // Monday, Week 2 of 2027 (Pristine Empty Canvas)

var SCENARIOS = {

  /**
   * PHASE 0: Containment & Baseline Validation (~20 min)
   * Proves laboratory isolation: 0 writes to Primary Calendar.
   */
  containmentBaseline: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    
    // Set Clock to Mon Jan 11, 2027 at 08:00
    Clock.set(new Date(2027, 0, 11, 8, 0, 0));
    resetSimulationRunId();

    // Stage external anchor: TimeEdit Lecture
    var lec = createSimulatedEvent(cal, "AI · Föreläsning 1", new Date(2027, 0, 11, 13, 0, 0), new Date(2027, 0, 11, 15, 0, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    var props = PropertiesService.getScriptProperties();
    var simUid = "AI:sim-lec-1";
    var uidMap = {};
    uidMap[simUid] = {
      eventId: lec.getId(),
      start: lec.getStartTime().toISOString(),
      end: lec.getEndTime().toISOString(),
      courseTag: "AI",
      summary: "Föreläsning 1"
    };
    saveUidMap(uidMap, { sim: true });

    // External anchor staged ONLY. Zero study blocks, zero banners.
    // The user triggers the morning pipeline in OPERATE to generate them autonomously.
    captureSimulationSnapshot(cal);

    var allSimEvents = cal.getEvents(new Date(2027, 0, 11, 0, 0, 0), new Date(2027, 0, 11, 23, 59, 59));
    var stagedTitles = allSimEvents.map(function(e) { return e.getTitle(); });

    return {
      phase: 0,
      name: "Containment & Baseline",
      simDate: "2027-01-11",
      clock: Clock.getState(),
      calendarId: cal.getId(),
      calendarName: SIMULATION_CALENDAR_NAME,
      stagedCount: stagedTitles.length,
      stagedEvents: stagedTitles,
      instructions: "Inspect the 'Study Flow Simulation' calendar. Verify your Primary Calendar has ZERO new events."
    };
  },

  /**
   * PHASE 1: Healthy Week / Anchor-Hugging Baseline (~30 min)
   * External inputs staged: TimeEdit Lecture (13:00–15:00) + Personal Gym (17:00–17:50).
   * Engine dynamically executes processPrereadChain and processReviewChain.
   * Proves anchor gravity and morning freedom (08:00–12:15 free).
   */
  anchorHugging: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    Clock.set(new Date(2027, 0, 11, 8, 0, 0));
    resetSimulationRunId();

    // 0. Clean existing simulation events for the week and completely reset simulation database
    var weekStart = new Date(2027, 0, 10, 0, 0, 0);
    var weekEnd = new Date(2027, 0, 18, 23, 59, 59);
    var oldEvents = cal.getEvents(weekStart, weekEnd);
    oldEvents.forEach(function(e) {
      try { e.deleteEvent(); } catch(err) {}
    });

    var props = PropertiesService.getScriptProperties();
    props.deleteProperty("SESSION_MAP_SIM");
    props.deleteProperty("STUDY_BLOCK_MAP_SIM");
    clearUidMap({ sim: true });
    props.deleteProperty("ASSIGN_INDEX_SIM");
    var allProps = props.getProperties();
    for (var pk in allProps) {
      if (pk.indexOf("ASSIGN_SIM:") === 0) {
        props.deleteProperty(pk);
      }
    }

    // 1. Stage the external inputs: AI Lecture 2 + Gym on Monday, and next AI Lecture 3 on Wednesday
    var lec = createSimulatedEvent(cal, "AI · Föreläsning 2", new Date(2027, 0, 11, 13, 0, 0), new Date(2027, 0, 11, 15, 0, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });
    // External constraint: Personal commitment
    createSimulatedEvent(cal, "Gym & Fitness", new Date(2027, 0, 11, 17, 0, 0), new Date(2027, 0, 11, 17, 50, 0), {
      color: "3",
      entityType: "MANUAL"
    });
    // Next lecture in series (Wednesday anchor)
    var lec3 = createSimulatedEvent(cal, "AI · Föreläsning 3", new Date(2027, 0, 13, 13, 0, 0), new Date(2027, 0, 13, 15, 0, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    // 2. Register lectures in simulation map
    var props = PropertiesService.getScriptProperties();
    var uidMap = {
      "AI:sim-lec-2": {
        eventId: lec.getId(),
        start: lec.getStartTime().toISOString(),
        end: lec.getEndTime().toISOString(),
        courseTag: "AI",
        summary: "Föreläsning 2"
      },
      "AI:sim-lec-3": {
        eventId: lec3.getId(),
        start: lec3.getStartTime().toISOString(),
        end: lec3.getEndTime().toISOString(),
        courseTag: "AI",
        summary: "Föreläsning 3"
      }
    };
    saveUidMap(uidMap, { sim: true });

    // External anchors staged ONLY. Zero study blocks, zero banners.
    // The user triggers the morning pipeline in OPERATE to generate them autonomously.
    captureSimulationSnapshot(cal);

    var allSimEvents = cal.getEvents(new Date(2027, 0, 11, 0, 0, 0), new Date(2027, 0, 13, 23, 59, 59));
    var stagedTitles = allSimEvents.map(function(e) { return e.getTitle(); });

    return {
      phase: 1,
      name: "Anchor-Hugging Baseline (External Anchors Staged)",
      simDate: "2027-01-11",
      clock: Clock.getState(),
      stagedCount: stagedTitles.length,
      stagedEvents: stagedTitles,
      instructions: "Baseline ready: AI Lecture 2 & 3 staged with bounded Pre-Read & Review buffers. Primary Calendar protected."
    };
  },

  /**
   * PHASE 2: Adversarial Compaction & Slivers (~40 min)
   * Staged with external ground truth ONLY:
   * - External Academic Anchor: Prestanda Lecture 2 (13:30–15:30)
   * - External Personal Anchor: Morning Appointment (08:30–09:15)
   * - Academic Task: Lab 1 (1.5h) due Jan 14
   * Engine dynamically generates Pre-Read, Review, Deep Work Pomodoro chunks, and Daily HUD.
   * 1D Compactor then slides them contiguously into anchor gravity (0 minutes shaved).
   */
  adversarialCompaction: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    Clock.set(new Date(2027, 0, 12, 7, 15, 0)); // Tuesday Jan 12 at 07:15 (Morning Pipeline)

    // Clean any existing events on Tuesday Jan 12
    var tStart = new Date(2027, 0, 12, 0, 0, 0);
    var tEnd = new Date(2027, 0, 12, 23, 59, 59);
    var oldEvents = cal.getEvents(tStart, tEnd);
    oldEvents.forEach(function(e) { try { e.deleteEvent(); } catch(err) {} });

    // 1. External Academic Anchor: Prestanda Lecture 2 (13:30–15:30)
    var lec = createSimulatedEvent(cal, "Prestanda · Föreläsning 2", new Date(2027, 0, 12, 13, 30, 0), new Date(2027, 0, 12, 15, 30, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    // 2. External Personal Anchor: Morning commitment (08:30–09:15)
    createSimulatedEvent(cal, "Dentist Appointment", new Date(2027, 0, 12, 8, 30, 0), new Date(2027, 0, 12, 9, 15, 0), {
      color: "3",
      entityType: "MANUAL"
    });

    // Register lecture in simulation TimeEdit map
    var props = PropertiesService.getScriptProperties();
    var uidMap = getUidMap({ sim: true });
    uidMap["Prestanda:sim-lec-2"] = {
      eventId: lec.getId(),
      start: lec.getStartTime().toISOString(),
      end: lec.getEndTime().toISOString(),
      courseTag: "Prestanda",
      summary: "Föreläsning 2"
    };
    saveUidMap(uidMap, { sim: true });

    // 3. External Academic Assignment: Lab 1 due Thursday Jan 14 at 17:00 (1.5h workload)
    // Staged as external ground truth deadline; deep work is generated when user runs morning pipeline!
    var dueStart = new Date(2027, 0, 14, 17, 0, 0);
    var dueEnd = new Date(dueStart.getTime() + 60 * 60000);
    var assnEv = createSimulatedEvent(cal, "[DEADLINE] [Prestanda] Lab 1: Memory Profiling #1.5h #hard", dueStart, dueEnd, {
      color: SYSTEM_COLORS.DEADLINE_URGENT || "11"
    });
    if (typeof injectAssignment === "function") {
      try { injectAssignment(cal, assnEv); } catch(e) {}
    }

    // External anchors staged ONLY. Zero study blocks, zero banners.
    captureSimulationSnapshot(cal);

    var allSimEvents = cal.getEvents(tStart, tEnd);
    var stagedTitles = allSimEvents.map(function(e) { return e.getTitle(); });

    return {
      phase: 2,
      name: "Adversarial Compaction & Slivers",
      simDate: "2027-01-12",
      clock: Clock.getState(),
      stagedCount: stagedTitles.length,
      stagedEvents: stagedTitles,
      instructions: "Observe the dynamically generated Deep Work blocks and the idle gap before Pre-Read. Tap '📐 1D Timeline Compactor' in OPERATE to consolidate whitespace into anchor gravity."
    };
  },

  /**
   * PHASE 3: Human Override Assault (~45 min)
   * Staged with external ground truth ONLY:
   * - AI Lecture 3 (13:00–15:00)
   * - Algorithms Deadline due Jan 15 (1.0h)
   * User runs Morning Pipeline to populate Deep Work.
   * Student then moves/drags in Google Calendar app. Temporary Trust Contract protects it for 24h.
   */
  humanOverride: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    Clock.set(new Date(2027, 0, 13, 7, 15, 0)); // Wed Jan 13 at 07:15 AM (Morning Pipeline)

    // Clean Wednesday Jan 13
    var wStart = new Date(2027, 0, 13, 0, 0, 0);
    var wEnd = new Date(2027, 0, 13, 23, 59, 59);
    var oldEvents = cal.getEvents(wStart, wEnd);
    oldEvents.forEach(function(e) { try { e.deleteEvent(); } catch(err) {} });

    // 1. External Academic Anchor: AI Lecture 3 (13:00–15:00)
    var lec = createSimulatedEvent(cal, "AI · Föreläsning 3", new Date(2027, 0, 13, 13, 0, 0), new Date(2027, 0, 13, 15, 0, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    var props = PropertiesService.getScriptProperties();
    var uidMap = getUidMap({ sim: true });
    uidMap["AI:sim-lec-3"] = {
      eventId: lec.getId(),
      start: lec.getStartTime().toISOString(),
      end: lec.getEndTime().toISOString(),
      courseTag: "AI",
      summary: "Föreläsning 3"
    };
    saveUidMap(uidMap, { sim: true });

    // 2. External Academic Assignment: Algorithms Problem Set (1.0h, due Friday Jan 15 at 17:00)
    var dueStart = new Date(2027, 0, 15, 17, 0, 0);
    var dueEnd = new Date(dueStart.getTime() + 60 * 60000);
    var assnEv = createSimulatedEvent(cal, "[DEADLINE] [Algorithms] Dynamic Programming #1.0h #hard", dueStart, dueEnd, {
      color: SYSTEM_COLORS.DEADLINE_URGENT || "11"
    });
    if (typeof injectAssignment === "function") {
      try { injectAssignment(cal, assnEv); } catch(e) {}
    }

    // External anchors staged ONLY. Zero study blocks, zero banners.
    captureSimulationSnapshot(cal);

    var allSimEvents = cal.getEvents(wStart, wEnd);
    var stagedTitles = allSimEvents.map(function(e) { return e.getTitle(); });

    return {
      phase: 3,
      name: "Human Override Assault (External Anchors Staged)",
      simDate: "2027-01-13",
      clock: Clock.getState(),
      stagedCount: stagedTitles.length,
      stagedEvents: stagedTitles,
      instructions: "External anchors staged (AI Lecture 3 + Algorithms Deadline). Go to OPERATE tab and tap '🌅 07:15 Morning Pipeline' to populate study blocks, then drag the session in Google Calendar."
    };
  },

  /**
   * PHASE 4: Crisis / Runway Collapse (~45 min)
   * Injects 20h Salstentamen due in 4 days + two 6h assignments.
   * Health shifts: HEALTHY -> TIGHT -> CRITICAL. Sacrifices +7d work to protect +48h exam.
   */
  overloadCrisis: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    Clock.set(new Date(2027, 0, 14, 7, 15, 0)); // Thu Jan 14 at 07:15 AM (Morning Pipeline)

    var staged = [];
    // 1. External Academic Anchor on Thursday Jan 14
    var lec = createSimulatedEvent(cal, "AI · Föreläsning 4", new Date(2027, 0, 14, 13, 0, 0), new Date(2027, 0, 14, 15, 0, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    var props = PropertiesService.getScriptProperties();
    var uidMap = getUidMap({ sim: true });
    uidMap["AI:sim-lec-4"] = {
      eventId: lec.getId(),
      start: lec.getStartTime().toISOString(),
      end: lec.getEndTime().toISOString(),
      courseTag: "AI",
      summary: "Föreläsning 4"
    };
    saveUidMap(uidMap, { sim: true });

    // 2. Overload Crisis Deadlines (32.0h total workload):
    // 20h Salstentamen in 4 days (Monday Jan 18)
    var examDue = new Date(2027, 0, 18, 14, 0, 0);
    var exam = createSimulatedEvent(cal, "🚨 [DEADLINE] [AI] Salstentamen Exam (20.0h) #hard", examDue, new Date(examDue.getTime() + 60000), {
      color: SYSTEM_COLORS.DEADLINE_URGENT || "11",
      entityType: "EXAM"
    });
    // Assignment A (6h due +3d, Sunday Jan 17)
    var aDue = new Date(2027, 0, 17, 17, 0, 0);
    var assnA = createSimulatedEvent(cal, "🚨 [DEADLINE] [Prestanda] Lab 2 (6.0h) #hard", aDue, new Date(aDue.getTime() + 60000), {
      color: SYSTEM_COLORS.DEADLINE_URGENT || "11"
    });
    // Assignment B (6h due +7d, Thursday Jan 21, lower priority)
    var bDue = new Date(2027, 0, 21, 17, 0, 0);
    var assnB = createSimulatedEvent(cal, "[DEADLINE] [General] Seminar Essay (6.0h)", bDue, new Date(bDue.getTime() + 60000), {
      color: SYSTEM_COLORS.PLACEHOLDER || "4"
    });

    // Ingest into assignment database so morning pipeline calculates runway ratio
    if (typeof injectAssignment === "function") {
      try {
        injectAssignment(cal, exam);
        injectAssignment(cal, assnA);
        injectAssignment(cal, assnB);
      } catch(e) {}
    }

    // Deadlines & lecture staged ONLY. Zero study blocks, zero banners.
    captureSimulationSnapshot(cal);

    staged.push(lec.getTitle(), exam.getTitle(), assnA.getTitle(), assnB.getTitle());
    captureSimulationSnapshot(cal);

    return {
      phase: 4,
      name: "Crisis / Runway Collapse",
      simDate: "2027-01-14",
      clock: Clock.getState(),
      stagedCount: staged.length,
      stagedEvents: staged,
      instructions: "Observe Runway Health drop to CRITICAL. Lower-priority +7d essay is deferred to protect the +48h exam."
    };
  },

  /**
   * PHASE 5: The 36-Hour Blackout (~35 min)
   * Inactivity > 24–36 hours without user interaction.
   * Clock fast-forwards +36h. Blackout Rebase purges stale past blocks without a 15h debt mountain.
   */
  blackout36h: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    Clock.set(new Date(2027, 0, 15, 7, 15, 0)); // Fri Jan 15 at 07:15 AM (Morning Pipeline)

    // Clean Friday Jan 15 through Sunday Jan 17
    var fStart = new Date(2027, 0, 15, 0, 0, 0);
    var fEnd = new Date(2027, 0, 17, 23, 59, 59);
    var oldEvents = cal.getEvents(fStart, fEnd);
    oldEvents.forEach(function(e) { try { e.deleteEvent(); } catch(err) {} });

    var staged = [];

    // 1. External Academic Anchor: Prestanda Laboration 1 (13:00–15:00)
    var lab = createSimulatedEvent(cal, "Prestanda · Laboration 1", new Date(2027, 0, 15, 13, 0, 0), new Date(2027, 0, 15, 15, 0, 0), {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    var props = PropertiesService.getScriptProperties();
    var uidMap = getUidMap({ sim: true });
    uidMap["Prestanda:sim-lab-1"] = {
      eventId: lab.getId(),
      start: lab.getStartTime().toISOString(),
      end: lab.getEndTime().toISOString(),
      courseTag: "Prestanda",
      summary: "Laboration 1"
    };
    saveUidMap(uidMap, { sim: true });
    staged.push(lab.getTitle());

    // 2. External Personal Anchor: Gym Workout (17:00–18:00)
    var gym = createSimulatedEvent(cal, "Gym Workout", new Date(2027, 0, 15, 17, 0, 0), new Date(2027, 0, 15, 18, 0, 0), {
      color: "3",
      entityType: "MANUAL"
    });
    staged.push(gym.getTitle());

    // 3. External Assignment Deadlines (Ground truth only)
    var lab2Due = new Date(2027, 0, 17, 17, 0, 0);
    var assnLab = createSimulatedEvent(cal, "[DEADLINE] [Prestanda] Lab 2 (6.0h) #hard", lab2Due, new Date(lab2Due.getTime() + 60000), {
      color: SYSTEM_COLORS.DEADLINE_URGENT || "11"
    });
    var examDue = new Date(2027, 0, 18, 14, 0, 0);
    var exam = createSimulatedEvent(cal, "[DEADLINE] [AI] Salstentamen Exam (20.0h) #hard", examDue, new Date(examDue.getTime() + 60000), {
      color: SYSTEM_COLORS.DEADLINE_URGENT || "11",
      entityType: "EXAM"
    });

    if (typeof injectAssignment === "function") {
      try {
        injectAssignment(cal, assnLab);
        injectAssignment(cal, exam);
      } catch(e) {}
    }
    staged.push(assnLab.getTitle(), exam.getTitle());

    // External anchors staged ONLY. Zero study blocks, zero banners.
    captureSimulationSnapshot(cal);

    return {
      phase: 5,
      name: "The 36-Hour Blackout (External Anchors Staged)",
      simDate: "2027-01-15",
      clock: Clock.getState(),
      stagedCount: staged.length,
      stagedEvents: staged,
      instructions: "External anchors staged ONLY (Prestanda Lab + Gym + Deadlines). Zero study blocks. Tap '07:15 Morning Pipeline' to let the system generate Deep Work. Then advance clock +36h to simulate disconnect, and run Blackout Rebase."
    };
  },

  /**
   * PHASE 6: Collision & Authoritative Arbitration (~35 min)
   * Two university classes collide at 13:00.
   * Student chooses Keep AI. Pre/review schedule for AI; catch-up recovery schedules for Systems.
   */
  collisionArbitration: function() {
    var cal = getOrCreateSimulationCalendar();
    assertSimulationTarget(cal);
    Clock.set(new Date(2027, 0, 18, 11, 0, 0)); // Mon Jan 18

    var staged = [];
    var lStart = new Date(2027, 0, 18, 13, 0, 0);
    var lEnd = new Date(2027, 0, 18, 15, 0, 0);

    var ev1 = createSimulatedEvent(cal, "AI · Föreläsning 4", lStart, lEnd, {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });
    var ev2 = createSimulatedEvent(cal, "Systems · Föreläsning 1", lStart, lEnd, {
      color: SYSTEM_COLORS.LECTURE || "8",
      entityType: "ACADEMIC"
    });

    // Register conflict
    var props = PropertiesService.getScriptProperties();
    var conflicts = JSON.parse(props.getProperty("PENDING_LECTURE_CONFLICTS") || "{}");
    conflicts["SIM-2027-01-18-1300"] = {
      key: "SIM-2027-01-18-1300",
      date: "2027-01-18",
      time: "13:00",
      courses: ["AI", "Systems"],
      titles: ["[SIM] AI · Föreläsning 4", "[SIM] Systems · Föreläsning 1"],
      chosen: null,
      isSimulation: true
    };
    props.setProperty("PENDING_LECTURE_CONFLICTS", JSON.stringify(conflicts));

    if (typeof ensureDailyFatiguePlaceholders === "function") {
      try { ensureDailyFatiguePlaceholders(cal, 1); } catch(e) {}
    }

    staged.push(ev1.getTitle(), ev2.getTitle());
    captureSimulationSnapshot(cal);

    return {
      phase: 6,
      name: "Collision & Authoritative Arbitration",
      simDate: "2027-01-18",
      clock: Clock.getState(),
      stagedCount: staged.length,
      stagedEvents: staged,
      instructions: "Observe conflict alert. Tap 'Keep AI' to confirm attendance. Subsequent triage runs will never reopen this choice."
    };
  }
};

/**
 * Stages a scenario fixture by ID (0 to 6).
 */
function stageSimulationScenario(phaseId) {
  var pid = parseInt(phaseId, 10) || 0;
  if (pid === 0) return SCENARIOS.containmentBaseline();
  if (pid === 1) return SCENARIOS.anchorHugging();
  if (pid === 2) return SCENARIOS.adversarialCompaction();
  if (pid === 3) return SCENARIOS.humanOverride();
  if (pid === 4) return SCENARIOS.overloadCrisis();
  if (pid === 5) return SCENARIOS.blackout36h();
  if (pid === 6) return SCENARIOS.collisionArbitration();
  return { status: "unknown_phase", phase: pid };
}

/**
 * Returns current status of simulation calendar and virtual clock.
 */
function getSimulationLabState() {
  var cal = getOrCreateSimulationCalendar();
  assertSimulationTarget(cal);

  var clockState = (typeof Clock !== "undefined") ? Clock.getState() : null;
  var enumState = enumerateSimulationState();

  return {
    calendarId: cal.getId(),
    calendarName: SIMULATION_CALENDAR_NAME,
    clock: clockState,
    runId: getSimulationRunId(),
    eventCount: enumState.eventCount,
    events: enumState.events,
    sessionMapCount: enumState.sessionMapKeyCount
  };
}
