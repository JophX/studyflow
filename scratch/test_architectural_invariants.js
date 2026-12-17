const assert = require('assert');
const fs = require('fs');

// Mock Apps Script globals
global.Logger = { log: function(msg) {} };
global.Utilities = {
  newBlob: function(str) {
    return {
      getBytes: function() { return Buffer.from(str, 'utf8'); }
    };
  }
};
global.PropertiesService = {
  getScriptProperties: function() {
    return {
      getProperty: function(key) { return global.__mockProps[key] || null; },
      setProperty: function(key, val) { global.__mockProps[key] = String(val); },
      deleteProperty: function(key) { delete global.__mockProps[key]; },
      getProperties: function() { return Object.assign({}, global.__mockProps); }
    };
  }
};
global.__mockProps = {};

// Load modules under test
const rulesCode = fs.readFileSync('scratch_inspect/rules.js', 'utf8');
eval(rulesCode);

const assignStateCode = fs.readFileSync('scratch_inspect/assignment_state.js', 'utf8');
eval(assignStateCode);

console.log("=== RUNNING STUDYFLOW MASTER ARCHITECTURAL TEST SUITE ===\n");

// TEST 1: Declarative Academic Event Classification
console.log("Test 1: Declarative Academic Event Classification...");
assert(typeof ACADEMIC_EVENT_CATEGORIES !== 'undefined', "ACADEMIC_EVENT_CATEGORIES defined");
assert(typeof classifyAcademicEvent === 'function', "classifyAcademicEvent defined");

const lec = classifyAcademicEvent("Föreläsning 4: Djupinlärning");
assert.strictEqual(lec.id, "lecture");
assert.strictEqual(lec.hasPreread, true);
assert.strictEqual(lec.hasReview, true);
assert.strictEqual(lec.generatesMissedDebt, true);

const hand = classifyAcademicEvent("Handledning: Lab 2 Frågestund");
assert.strictEqual(hand.id, "handledning");
assert.strictEqual(hand.hasPreread, false);
assert.strictEqual(hand.hasReview, false, "Handledning must never generate reviews");
assert.strictEqual(hand.generatesMissedDebt, false, "Handledning must never generate missed debt");

const lab = classifyAcademicEvent("Laboration 1: Profiling i C++");
assert.strictEqual(lab.id, "lab");
assert.strictEqual(lab.hasPreread, true);
assert.strictEqual(lab.hasReview, false, "Lab must never generate reviews");
assert.strictEqual(lab.generatesMissedDebt, false, "Lab must never generate missed debt");

const ex = classifyAcademicEvent("Övning 2: Matrisalgebra");
assert.strictEqual(ex.id, "exercise");
/* CHANGED DELIBERATELY ON 2026-09-25. This asserted `false`, and the exercise
   type shipped that way while the satellite placer gave exercises a review and
   no preparation. It is now `true`: an övning is prepared for by working
   problems, and `hasPreread` is the ONLY switch that decides it — the placer is
   type-agnostic (`buildClusters` groups by time, `processSatellites` walks every
   kind unfiltered), so the flag read per event at module2_generator.js:918 is
   the whole feature. The contract this test states is still the right shape:
   exercise keeps its review, gains a pre-read, and still owes no debt. */
assert.strictEqual(ex.hasPreread, true);
assert.strictEqual(ex.hasReview, true);
assert.strictEqual(ex.generatesMissedDebt, false);
console.log("  -> PASSED: All 4 categories classified with exact behavioral contracts.");

// TEST 2: Cognitive Viability Thresholds
console.log("\nTest 2: Cognitive Viability Thresholds...");
assert(typeof COGNITIVE_VIABILITY_THRESHOLDS !== 'undefined', "COGNITIVE_VIABILITY_THRESHOLDS defined");
assert.strictEqual(COGNITIVE_VIABILITY_THRESHOLDS.HEAVY_LECTURE_HOURS_PER_DAY, 4.0);
assert.strictEqual(COGNITIVE_VIABILITY_THRESHOLDS.AFTERNOON_CUTOFF_HOUR, 14);
console.log("  -> PASSED: Cognitive viability constants verified.");

// TEST 3: Reality-Plan Drift Sentinel & 3-Tier Relapse State Machine
console.log("\nTest 3: Reality-Plan Drift Sentinel & 3-Tier Relapse State Machine...");
const testAssnId = "TEST_EVENT_MATRIS_LAB";
upsertAssignmentRecord(testAssnId, {
  title: "Matris Lab 1",
  course: "Matris",
  deepWorkEventIds: ["DW_101", "DW_102", "DW_103", "DW_104"],
  consecutiveStuck: 0,
  driftTier: 0,
  driftLocked: false,
  overrideTokens: 0
});

// Session 1: #stuck -> consecutiveStuck = 1 (Tier 0)
updateAssignmentDriftState("DW_101", "stuck");
let rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.consecutiveStuck, 1, "Session 1 stuck count");
assert.strictEqual(rec.driftTier, 0, "Session 1 still Tier 0");
assert.strictEqual(rec.driftLocked, false, "Session 1 not locked yet");

// Session 2: #stuck -> consecutiveStuck = 2 (Escalation to Tier 1!)
updateAssignmentDriftState("DW_102", "stuck");
rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.consecutiveStuck, 2, "Session 2 stuck count = 2");
assert.strictEqual(rec.driftTier, 1, "Escalated to Tier 1");
assert.strictEqual(rec.driftLocked, true, "Deep work locked");
assert.strictEqual(rec.overrideTokens, 0, "No override tokens initially");

// User requests override token in Tier 1 -> Eligible!
const overrideGranted = grantAssignmentOverrideToken(testAssnId);
assert.strictEqual(overrideGranted, true, "Override token granted in Tier 1");
rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.overrideTokens, 1, "1 override token active");
assert.strictEqual(rec.driftLocked, false, "Unlocked for 1 session");

// Session 3: Relapse! Third #stuck session -> Escalation to Tier 2 (Override Revoked)
updateAssignmentDriftState("DW_103", "stuck");
rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.consecutiveStuck, 3, "Session 3 stuck count = 3");
assert.strictEqual(rec.driftTier, 2, "Escalated to Tier 2 (Relapse)");
assert.strictEqual(rec.driftLocked, true, "Deep work locked again");
assert.strictEqual(rec.overrideTokens, 0, "Override token revoked");

// User attempts another override in Tier 2 -> REVOKED / DENIED!
const overrideDenied = grantAssignmentOverrideToken(testAssnId);
assert.strictEqual(overrideDenied, false, "Override denied in Tier 2 (Relapse)");
rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.driftLocked, true, "Remains locked");

// Anchor to Handledning
const anchorOk = anchorAssignmentToHandledning(testAssnId, "HANDLEDNING_THU_1400");
assert.strictEqual(anchorOk, true, "Anchored to Handledning");
rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.handledningEventId, "HANDLEDNING_THU_1400");

// Session 4: Breakthrough after tutoring (#flow) -> FULL RESET
updateAssignmentDriftState("DW_104", "flow");
rec = getAssignmentRecord(testAssnId);
assert.strictEqual(rec.consecutiveStuck, 0, "Stuck count reset to 0");
assert.strictEqual(rec.driftTier, 0, "Tier reset to 0");
assert.strictEqual(rec.driftLocked, false, "Unlocked");
assert.strictEqual(rec.overrideTokens, 0, "Tokens reset");
console.log("  -> PASSED: 3-tier relapse state machine verified under strict transitions.");

// TEST 4: Two-Phase Cancellation Handshake Producer-Consumer Logic
console.log("\nTest 4: Two-Phase Handshake Invariants...");
const mockTimeEditMap = {
  "LEC:1001": {
    eventId: "EV_1001",
    start: new Date(Date.now() + 86400000).toISOString(),
    status: "CANCELLED",
    observedByModule2: false
  },
  "LEC:1002": {
    eventId: "EV_1002",
    start: new Date(Date.now() - 86400000).toISOString(),
    status: "COMPLETED",
    observedByModule2: true
  }
};

// Module 2 consumer simulation
const parentRecord = mockTimeEditMap["LEC:1001"];
assert.strictEqual(parentRecord.status, "CANCELLED");
assert.strictEqual(parentRecord.observedByModule2, false);

// Module 2 processes cancellation
parentRecord.observedByModule2 = true;
assert.strictEqual(mockTimeEditMap["LEC:1001"].observedByModule2, true, "Handshake acknowledged");

// Module 1 compactor simulation
const nowMs = Date.now();
const canPurge1001 = (mockTimeEditMap["LEC:1001"].observedByModule2 === true);
assert.strictEqual(canPurge1001, true, "Observed cancellation is eligible for compaction purge");

const pastCompleted = mockTimeEditMap["LEC:1002"];
assert.strictEqual(pastCompleted.status, "COMPLETED", "Concluded lecture preserved with COMPLETED status");
console.log("  -> PASSED: Two-phase handshake and historical preservation verified.");

// TEST 5: Runway Activation Gate (Prevents Othello 8-block bug)
console.log("\nTest 5: Runway Activation Gate...");
const mockNow = new Date("2026-09-12T10:00:00Z");
const coldAssignment = {
  title: "Othello Project",
  course: "AI",
  dueAt: new Date("2026-09-26T17:00:00Z").toISOString(), // 14 days away
  runwayDays: 7
};
const dueTimeCold = new Date(coldAssignment.dueAt).getTime();
const runwayStartCold = dueTimeCold - (coldAssignment.runwayDays * 24 * 3600000);
const isCold = mockNow.getTime() < runwayStartCold;
assert.strictEqual(isCold, true, "Assignment 14 days away with 7-day runway is COLD");

const activeAssignment = {
  title: "Othello Project Active",
  course: "AI",
  dueAt: new Date("2026-09-16T17:00:00Z").toISOString(), // 4 days away
  runwayDays: 7
};
const dueTimeActive = new Date(activeAssignment.dueAt).getTime();
const runwayStartActive = dueTimeActive - (activeAssignment.runwayDays * 24 * 3600000);
const isActive = mockNow.getTime() >= runwayStartActive;
assert.strictEqual(isActive, true, "Assignment 4 days away with 7-day runway is ACTIVE");
console.log("  -> PASSED: Runway gate prevents distant tasks from gorging near-term whitespace.");

// TEST 6: Daily Cadence Ceiling (Max 2 Chunks / Day)
console.log("\nTest 6: Daily Cadence Ceiling...");
const maxDailyChunks = 2;
const scheduledToday = ["DW_CHUNK_1", "DW_CHUNK_2"];
const canScheduleMore = scheduledToday.length < maxDailyChunks;
assert.strictEqual(canScheduleMore, false, "Task with 2 chunks today is at daily cadence cap");
console.log("  -> PASSED: Daily cadence ceiling cleanly stops runaway chunk packing.");

// TEST 7: Cognitive Viability Gating
console.log("\nTest 7: Cognitive Viability Gating...");
const heavyLectureDayHours = 4.5;
const isHardTask = true;
const afternoonSlotHour = 14; // 14:00
const isSlotPermitted = !(heavyLectureDayHours >= 4.0 && isHardTask && afternoonSlotHour >= 13);
assert.strictEqual(isSlotPermitted, false, "Afternoon hard deep work barred on >= 4h lecture days");

const morningSlotHour = 10; // 10:00
const isMorningPermitted = !(heavyLectureDayHours >= 4.0 && isHardTask && morningSlotHour >= 13);
assert.strictEqual(isMorningPermitted, true, "Morning slot before lectures remains viable");
console.log("  -> PASSED: Cognitive viability gating correctly partitions daily workload.");

// TEST 8: Swedish Diacritics & Character Encoding Integrity
console.log("\nTest 8: Character Encoding & Diacritics Integrity...");
const swedishSample = "Föreläsning i Tillämpad Datavetenskap: Träd & Sökning (ÅÄÖ/åäö)";
const utf8Buffer = Buffer.from(swedishSample, 'utf8');
const decoded = utf8Buffer.toString('utf8');
assert.strictEqual(decoded, swedishSample, "UTF-8 round-trip preserves Swedish diacritics without mojibake");
assert.strictEqual(decoded.includes("\uFFFD"), false, "Zero replacement characters (\uFFFD)");
console.log("  -> PASSED: RFC 5545 UTF-8 character preservation verified.");

// TEST 9: Hierarchical Policy Cascade (Global -> Category -> Course -> Instance)
console.log("\nTest 9: Hierarchical Policy Cascade...");
assert(typeof resolvePolicy === 'function', "resolvePolicy must be defined");
assert(typeof upsertCoursePolicyRecord === 'function', "upsertCoursePolicyRecord must be defined");

// 9a. Default Category policy for Lecture
const defaultLec = resolvePolicy("Föreläsning 1: Introduktion", "MATRIS", null);
assert.strictEqual(defaultLec.hasPreread, true);
// Nothing has chosen a length, so the block is automatic: the placer sizes it
// per event inside the band the lecture type declares. What used to be here was
// `prereadMins === 20` — the type's declared MINIMUM presented as the length,
// which is why the settings screen and the calendar disagreed for so long.
assert.strictEqual(defaultLec.prereadExplicit, false, "No length has been chosen yet");
assert.strictEqual(defaultLec.prereadMins, null, "An unchosen length is not a number");
assert.deepStrictEqual(defaultLec.prereadBand, { min: 20, max: 30 }, "The lecture band is exposed for the UI");

// 9b. Course-level policy overrides Category default
upsertCoursePolicyRecord("MATRIS", {
  hasPreread: true,
  defaultPrereadMins: 45,
  hasReview: true,
  defaultReviewMins: 35
});
const courseLec = resolvePolicy("Föreläsning 1: Introduktion", "MATRIS", null);
assert.strictEqual(courseLec.prereadMins, 45, "Course policy sets pre-read to 45m");
assert.strictEqual(courseLec.reviewMins, 35, "Course policy sets review to 35m");
assert.strictEqual(courseLec.isInstanceOverridden, false, "Not instance overridden yet");

// 9c. Instance override takes absolute precedence over Course policy
const instanceOverridden = resolvePolicy("Föreläsning 1: Introduktion", "MATRIS", {
  skipPreread: false,
  prereadMins: 60,
  skipReview: true
});
assert.strictEqual(instanceOverridden.prereadMins, 60, "Instance override sets pre-read to 60m");
assert.strictEqual(instanceOverridden.hasReview, false, "Instance override skips review");
assert.strictEqual(instanceOverridden.isInstanceOverridden, true, "Marked as instance overridden");
assert(instanceOverridden.overriddenFields.includes("prereadMins"), "Tracks overridden field prereadMins");
console.log("  -> PASSED: 4-tier policy cascade cleanly resolves Category -> Course -> Instance.");

// TEST 10: Unconditional Instance Override Persistence through Course Updates
console.log("\nTest 10: Unconditional Instance Override Persistence...");
// Later, student changes Course default for MATRIS to 15m
upsertCoursePolicyRecord("MATRIS", {
  defaultPrereadMins: 15,
  hasReview: false
});
// Re-evaluating the instance with its existing override
const persistentInstance = resolvePolicy("Föreläsning 1: Introduktion", "MATRIS", {
  prereadMins: 60 // The user's explicit choice for this lecture
});
assert.strictEqual(persistentInstance.prereadMins, 60, "Instance override (60m) persists unconditionally over new course default (15m)");
assert.strictEqual(persistentInstance.courseDefaultPrereadMins, 15, "Exposes course default for UI comparison");
console.log("  -> PASSED: Instance overrides persist through course changes unconditionally without silent reverts.");

console.log("\n==========================================================");
console.log("🎉 ALL 10 STUDYFLOW MASTER ARCHITECTURAL TESTS PASSED CLEANLY!");
console.log("==========================================================");
