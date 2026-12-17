/**
 * test_exam_stress.js
 * ─────────────────────────────────────────────────────────────
 * Heavy-duty exam stress test for the scheduling engine.
 * 
 * Scenario (from now = Monday 09:00, 2026-01-05):
 * 
 *   Day 3 (Thursday):  Exam 1 — AI Final (14:00)         → 20h prep (24 chunks)
 *   Day 3 (Thursday):  Exam 2 — Matris Tenta (09:00)     → 15h prep (18 chunks)
 *   Day 5 (Saturday):  Exam 3 — Prestanda Tenta (10:00)  → 12h prep (15 chunks)
 *   Day 6 (Sunday):    Assignment — Lab Report (23:59)    →  5h work  (6 chunks)
 *
 * This is an insane workload: 52h of work across 63 chunks
 * in ~5 days with 2 exams on the SAME day (Thursday).
 * 
 * The engine MUST:
 *   1. Detect the massive deficit honestly
 *   2. Distribute blocks via BurnRate fairness
 *   3. Respect 4 chunks/day crunch ceiling
 *   4. Enforce 24h taper before each exam (max 1 chunk)
 *   5. Enforce 60-min quiet buffer before exam start
 *   6. Use progressive exam phase labels (Synthesis → Problem Sets → Gamla Tentor)
 *   7. Never schedule into sleep hours (23:20–07:20)
 *   8. Prioritize exams by BurnRate (Matris at 09:00 > AI at 14:00 Thursday)
 *   9. Give the Lab Report some blocks despite exam pressure
 *  10. Flight plan shows correct pacing status per task
 *
 * Usage: node scratch/test_exam_stress.js
 * ─────────────────────────────────────────────────────────────
 */

var engine = require('../scratch_inspect/scheduling_engine.js');

var computeSchedule = engine.computeSchedule;
var buildCapacityVector = engine.buildCapacityVector;
var SE_DEFAULTS = engine.SE_DEFAULTS;

if (typeof Logger === 'undefined') {
  global.Logger = { log: function() {} };
}

// ── Test infrastructure ──
var testsPassed = 0;
var testsFailed = 0;

function assert(condition, message) {
  if (condition) {
    testsPassed++;
    console.log('  ✅ ' + message);
  } else {
    testsFailed++;
    console.log('  ❌ FAIL: ' + message);
  }
}

function assertEq(actual, expected, message) {
  if (actual === expected) {
    testsPassed++;
    console.log('  ✅ ' + message + ' (got ' + actual + ')');
  } else {
    testsFailed++;
    console.log('  ❌ FAIL: ' + message + ' — expected ' + expected + ', got ' + actual);
  }
}

function assertGte(actual, threshold, message) {
  if (actual >= threshold) {
    testsPassed++;
    console.log('  ✅ ' + message + ' (' + actual + ' >= ' + threshold + ')');
  } else {
    testsFailed++;
    console.log('  ❌ FAIL: ' + message + ' — expected >= ' + threshold + ', got ' + actual);
  }
}

function section(name) {
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log('  ' + name);
  console.log('══════════════════════════════════════════════════════════════');
}

// ── Helpers ──
// Base date: Monday, 2026-01-05 at 00:00 local
var BASE_DAY_MS = new Date(2026, 0, 5, 0, 0, 0).getTime();
var NOW_MS = BASE_DAY_MS + 9 * 3600000; // Monday 09:00

function day(offset) {
  return BASE_DAY_MS + offset * 24 * 3600000;
}
function time(dayOffset, hour, min) {
  return day(dayOffset) + hour * 3600000 + (min || 0) * 60000;
}

// ── Calendar events: typical lectures blocking whitespace ──
var CALENDAR_EVENTS = [
  // Monday: 2 lectures
  { id: 'lec-mon-1', title: 'AI Föreläsning 1', startMs: time(0, 10, 0), endMs: time(0, 12, 0), isStudyBlock: false },
  { id: 'lec-mon-2', title: 'Matris Föreläsning 4', startMs: time(0, 13, 0), endMs: time(0, 15, 0), isStudyBlock: false },
  // Tuesday: 1 lecture + 1 lab
  { id: 'lec-tue-1', title: 'Prestanda Föreläsning 2', startMs: time(1, 8, 0), endMs: time(1, 10, 0), isStudyBlock: false },
  { id: 'lab-tue', title: 'AI Lab Session', startMs: time(1, 13, 0), endMs: time(1, 17, 0), isStudyBlock: false },
  // Wednesday: 2 lectures
  { id: 'lec-wed-1', title: 'Matris Föreläsning 5', startMs: time(2, 10, 0), endMs: time(2, 12, 0), isStudyBlock: false },
  { id: 'lec-wed-2', title: 'Prestanda Föreläsning 3', startMs: time(2, 13, 0), endMs: time(2, 15, 0), isStudyBlock: false },
  // Thursday: THE TWO EXAMS (both are calendar events + tasks)
  { id: 'exam-matris-ev', title: 'Salstentamen Matris', startMs: time(3, 9, 0), endMs: time(3, 13, 0), isStudyBlock: false },
  { id: 'exam-ai-ev', title: 'Salstentamen AI', startMs: time(3, 14, 0), endMs: time(3, 18, 0), isStudyBlock: false },
  // Friday: 1 lecture
  { id: 'lec-fri-1', title: 'Prestanda Föreläsning 4', startMs: time(4, 10, 0), endMs: time(4, 12, 0), isStudyBlock: false },
  // Saturday: EXAM 3
  { id: 'exam-prest-ev', title: 'Salstentamen Prestanda', startMs: time(5, 10, 0), endMs: time(5, 14, 0), isStudyBlock: false }
];

// ── The 4 tasks ──
var TASKS = [
  {
    id: 'exam-ai',
    course: 'AI',
    title: 'Final Exam AI',
    kind: 'exam',
    dueAtMs: time(3, 14, 0),     // Thursday 14:00
    estHours: 20,
    completedChunks: 0,
    totalChunks: 24,
    maxDailyChunks: 2
  },
  {
    id: 'exam-matris',
    course: 'Matris',
    title: 'Tenta Matris',
    kind: 'exam',
    dueAtMs: time(3, 9, 0),     // Thursday 09:00 (EARLIER same day!)
    estHours: 15,
    completedChunks: 0,
    totalChunks: 18,
    maxDailyChunks: 2
  },
  {
    id: 'exam-prestanda',
    course: 'Prestanda',
    title: 'Tenta Prestanda',
    kind: 'exam',
    dueAtMs: time(5, 10, 0),    // Saturday 10:00
    estHours: 12,
    completedChunks: 0,
    totalChunks: 15,
    maxDailyChunks: 2
  },
  {
    id: 'lab-report',
    course: 'AI',
    title: 'Lab 3 Report',
    kind: 'assignment',
    dueAtMs: time(6, 23, 59),   // Sunday 23:59
    estHours: 5,
    completedChunks: 0,
    totalChunks: 6,
    maxDailyChunks: 2
  }
];


console.log('');
console.log('╔══════════════════════════════════════════════════════════════╗');
console.log('║  🔥 EXAM STRESS TEST — 3 EXAMS (2 SAME DAY) + 1 ASSIGNMENT ║');
console.log('║  Total workload: ~52h / 63 chunks across 5 days             ║');
console.log('╚══════════════════════════════════════════════════════════════╝');


// ════════════════════════════════════════════════════════════════
// TEST A: Capacity Vector sanity under heavy calendar load
// ════════════════════════════════════════════════════════════════
section('TEST A: Capacity vector with heavy lecture/exam load');

var capacity = buildCapacityVector(CALENDAR_EVENTS, NOW_MS, 14, SE_DEFAULTS);

(function() {
  assert(capacity.length >= 7, 'Capacity vector has at least 7 days');

  // Thursday (day 3) has both exams: 9-13 and 14-18 → only 07:20-09:00 and 13:00-14:00 free
  var thursdayCap = capacity.find(function(d) { return d.dayMs === day(3); });
  if (thursdayCap) {
    console.log('  📊 Thursday (exam day) whitespace: ' + thursdayCap.totalWhitespaceMin + ' min');
    assert(thursdayCap.totalWhitespaceMin < 480, 'Thursday has severely limited whitespace (< 8h) due to 2 exams');
    assert(thursdayCap.totalWhitespaceMin >= 0, 'Thursday whitespace is non-negative');
  }

  // Monday (day 0, today) still has a usable afternoon despite 2 lectures.
  // Since P5-4 (F-30) capacity keeps the 15 min travel buffer around each lecture and counts only gaps a
  // 50 min chunk fits in: 09:00-09:45 and 12:15-12:45 are too short, 15:15-17:00 is 105 min. The old
  // 240 min counted both short gaps and no buffer, which is capacity the placer could never use.
  var mondayCap = capacity.find(function(d) { return d.dayMs === day(0); });
  if (mondayCap) {
    console.log('  📊 Monday whitespace: ' + mondayCap.totalWhitespaceMin + ' min');
    assert(mondayCap.totalWhitespaceMin === 105, 'Monday counts only the gap a chunk fits in (15:15-17:00 = 105 min)');
  }

  // Saturday (day 5, exam 3): exam 10-14 → whitespace before and after
  var saturdayCap = capacity.find(function(d) { return d.dayMs === day(5); });
  if (saturdayCap) {
    console.log('  📊 Saturday (exam day 2) whitespace: ' + saturdayCap.totalWhitespaceMin + ' min');
    assert(saturdayCap.totalWhitespaceMin > 0, 'Saturday has some whitespace');
  }
})();


// ════════════════════════════════════════════════════════════════
// TEST B: Core scheduling under extreme pressure
// ════════════════════════════════════════════════════════════════
section('TEST B: Full schedule computation — 2 exams same day');

var result = computeSchedule({
  nowMs: NOW_MS,
  materializationHorizonMs: NOW_MS + 72 * 3600000, // 72h window
  capacityVector: capacity,
  tasks: TASKS,
  existingBlocks: [],
  calendarEvents: CALENDAR_EVENTS,
  policies: SE_DEFAULTS
});

var allBlocks = result.newBlocks;
console.log('\n  📊 Total blocks created: ' + allBlocks.length);

var aiBlocks = allBlocks.filter(function(b) { return b.taskId === 'exam-ai'; });
var matrisBlocks = allBlocks.filter(function(b) { return b.taskId === 'exam-matris'; });
var prestandaBlocks = allBlocks.filter(function(b) { return b.taskId === 'exam-prestanda'; });
var labBlocks = allBlocks.filter(function(b) { return b.taskId === 'lab-report'; });

console.log('  📊 AI exam blocks: ' + aiBlocks.length);
console.log('  📊 Matris exam blocks: ' + matrisBlocks.length);
console.log('  📊 Prestanda exam blocks: ' + prestandaBlocks.length);
console.log('  📊 Lab Report blocks: ' + labBlocks.length);


// ════════════════════════════════════════════════════════════════
// TEST C: BurnRate-driven priority (Matris exam due earliest)
// ════════════════════════════════════════════════════════════════
section('TEST C: BurnRate priority — Matris (09:00) should have higher urgency than AI (14:00)');

(function() {
  // Matris exam is due at 09:00 on Thursday, AI at 14:00 same day
  // Matris has less time → higher BurnRate → should get blocks first or equal
  assertGte(matrisBlocks.length, 1, 'Matris exam gets at least 1 block within 72h');
  assertGte(aiBlocks.length, 1, 'AI exam gets at least 1 block within 72h');
  
  // Both exams should get blocks (round-robin fairness)
  assert(matrisBlocks.length > 0 && aiBlocks.length > 0, 
    'Both same-day exams receive blocks (round-robin fairness)');
})();


// ════════════════════════════════════════════════════════════════
// TEST D: Absolute sleep guard — ZERO blocks in 23:20–07:20
// ════════════════════════════════════════════════════════════════
section('TEST D: Sacred sleep guard — zero blocks in 23:20–07:20');

(function() {
  var sleepViolations = 0;
  for (var i = 0; i < allBlocks.length; i++) {
    var blk = allBlocks[i];
    var startDate = new Date(blk.startMs);
    var endDate = new Date(blk.endMs);
    var startH = startDate.getHours();
    var startM = startDate.getMinutes();
    var endH = endDate.getHours();
    var endM = endDate.getMinutes();

    var startMin = startH * 60 + startM;
    var endMin = endH * 60 + endM;

    // Sleep window: 23:20 (1400) to 07:20 (440)
    var startsInSleep = (startMin >= 1400) || (startMin < 440);
    var endsInSleep = (endMin > 1400) || (endMin <= 440 && endMin > 0);

    if (startsInSleep || endsInSleep) {
      sleepViolations++;
      console.log('    ⚠️ VIOLATION: Block "' + blk.title.substring(0, 50) + '" at ' + 
        startH + ':' + (startM < 10 ? '0' : '') + startM + '–' + 
        endH + ':' + (endM < 10 ? '0' : '') + endM);
    }
  }
  assertEq(sleepViolations, 0, 'Zero blocks scheduled during sleep hours (23:20–07:20)');
})();


// ════════════════════════════════════════════════════════════════
// TEST E: Daily ceiling never exceeded (max 4 in crunch)
// ════════════════════════════════════════════════════════════════
section('TEST E: Daily ceiling — max 4 chunks/day even under extreme load');

(function() {
  var blocksPerDay = {};
  for (var i = 0; i < allBlocks.length; i++) {
    var dayKey = new Date(allBlocks[i].startMs).toDateString();
    if (!blocksPerDay[dayKey]) blocksPerDay[dayKey] = [];
    blocksPerDay[dayKey].push(allBlocks[i]);
  }

  console.log('\n  📅 Block distribution by day:');
  var sortedDays = Object.keys(blocksPerDay).sort();
  for (var d = 0; d < sortedDays.length; d++) {
    var dayBlocks = blocksPerDay[sortedDays[d]];
    var taskBreakdown = {};
    for (var b = 0; b < dayBlocks.length; b++) {
      var tid = dayBlocks[b].taskId;
      taskBreakdown[tid] = (taskBreakdown[tid] || 0) + 1;
    }
    var breakdown = Object.keys(taskBreakdown).map(function(t) { return t + ':' + taskBreakdown[t]; }).join(', ');
    console.log('    ' + sortedDays[d] + ': ' + dayBlocks.length + ' blocks [' + breakdown + ']');
    assert(dayBlocks.length <= SE_DEFAULTS.MAX_CHUNKS_PER_DAY, 
      sortedDays[d] + ' has ≤ ' + SE_DEFAULTS.MAX_CHUNKS_PER_DAY + ' chunks (got ' + dayBlocks.length + ')');
  }
})();


// ════════════════════════════════════════════════════════════════
// TEST F: Exam taper — within 24h before exam, max 1 chunk per exam
// ════════════════════════════════════════════════════════════════
section('TEST F: 24h exam taper enforcement');

(function() {
  // Exam AI: Thursday 14:00 → taper from Wednesday 14:00
  // Exam Matris: Thursday 09:00 → taper from Wednesday 09:00
  var taperAiStart = time(3, 14, 0) - 24 * 3600000; // Wed 14:00
  var taperMatrisStart = time(3, 9, 0) - 24 * 3600000; // Wed 09:00
  var taperPrestandaStart = time(5, 10, 0) - 24 * 3600000; // Fri 10:00

  function countTaperBlocks(blocks, taperStartMs, examMs) {
    return blocks.filter(function(b) {
      return b.startMs >= taperStartMs && b.startMs < examMs;
    }).length;
  }

  var aiTaper = countTaperBlocks(aiBlocks, taperAiStart, time(3, 14, 0));
  var matrisTaper = countTaperBlocks(matrisBlocks, taperMatrisStart, time(3, 9, 0));
  var prestandaTaper = countTaperBlocks(prestandaBlocks, taperPrestandaStart, time(5, 10, 0));

  console.log('  📊 AI taper blocks (24h before): ' + aiTaper);
  console.log('  📊 Matris taper blocks (24h before): ' + matrisTaper);
  console.log('  📊 Prestanda taper blocks (24h before): ' + prestandaTaper);

  assert(aiTaper <= SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS, 
    'AI exam taper: ≤ ' + SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS + ' chunk within 24h (got ' + aiTaper + ')');
  assert(matrisTaper <= SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS, 
    'Matris exam taper: ≤ ' + SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS + ' chunk within 24h (got ' + matrisTaper + ')');
  assert(prestandaTaper <= SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS, 
    'Prestanda exam taper: ≤ ' + SE_DEFAULTS.EXAM_TAPER_MAX_CHUNKS + ' chunk within 24h (got ' + prestandaTaper + ')');
})();


// ════════════════════════════════════════════════════════════════
// TEST G: 60-minute quiet buffer before each exam start
// ════════════════════════════════════════════════════════════════
section('TEST G: 60-minute quiet buffer before exam start');

(function() {
  var examsConfig = [
    { name: 'AI', taskId: 'exam-ai', examStartMs: time(3, 14, 0) },
    { name: 'Matris', taskId: 'exam-matris', examStartMs: time(3, 9, 0) },
    { name: 'Prestanda', taskId: 'exam-prestanda', examStartMs: time(5, 10, 0) }
  ];

  for (var e = 0; e < examsConfig.length; e++) {
    var exam = examsConfig[e];
    var quietStartMs = exam.examStartMs - SE_DEFAULTS.EXAM_QUIET_BUFFER_MIN * 60000;

    var violatingBlocks = allBlocks.filter(function(b) {
      return b.taskId === exam.taskId && b.endMs > quietStartMs && b.startMs < exam.examStartMs;
    });

    assertEq(violatingBlocks.length, 0, 
      exam.name + ' exam: zero blocks in 60-min quiet buffer before ' + 
      new Date(exam.examStartMs).getHours() + ':00');
  }
})();


// ════════════════════════════════════════════════════════════════
// TEST H: Exam blocks use correct color and phase labels
// ════════════════════════════════════════════════════════════════
section('TEST H: Exam phase labels and colors');

(function() {
  // All exam blocks should be purple (color '3')
  var examBlocks = allBlocks.filter(function(b) { return b.kind === 'exam'; });
  for (var i = 0; i < examBlocks.length; i++) {
    assertEq(examBlocks[i].color, '3', 'Exam block ' + i + ' is Grape purple');
  }

  /* Lab report blocks are ordinary study blocks: the study colour of KIND_CALENDAR_COLOR (Era 3 E5; '7', Peacock).
     This expected '2' (Sage) from the retired scheme and passed only because the lab got no blocks at all -- a loop
     over nothing. It gets its time now (2026-09-27: the unplaced share handed back, the pressure evening), so the
     check runs, and it must also not be vacuous. */
  assertEq(labBlocks.length > 0, true, 'the Lab Report gets study blocks');
  for (var j = 0; j < labBlocks.length; j++) {
    assertEq(labBlocks[j].color, '7', 'Lab block ' + j + ' has the study colour (Peacock)');
  }

  // Check phase labels exist on exam blocks
  if (examBlocks.length > 0) {
    var hasPhaseLabel = examBlocks.every(function(b) {
      return b.title.indexOf('Concept Synthesis') !== -1 || 
             b.title.indexOf('Problem Sets') !== -1 || 
             b.title.indexOf('Gamla Tentor') !== -1;
    });
    assert(hasPhaseLabel, 'All exam blocks have phase scaffolding labels');
  }

  // First exam blocks should start with Concept Synthesis
  var firstAi = aiBlocks[0];
  if (firstAi) {
    assert(firstAi.title.indexOf('Concept Synthesis') !== -1, 
      'First AI exam block starts in Concept Synthesis phase');
  }
  var firstMatris = matrisBlocks[0];
  if (firstMatris) {
    assert(firstMatris.title.indexOf('Concept Synthesis') !== -1, 
      'First Matris exam block starts in Concept Synthesis phase');
  }
})();


// ════════════════════════════════════════════════════════════════
// TEST I: Deficit telemetry — system must honestly report capacity deficit
// ════════════════════════════════════════════════════════════════
section('TEST I: Honest deficit telemetry for 52h in 5 days');

(function() {
  var deficit = result.deficitTelemetry;
  console.log('  📊 Has deficit: ' + deficit.hasDeficit);
  console.log('  📊 Total demand chunks: ' + deficit.totalDemandChunks);
  console.log('  📊 Total supply chunks: ' + deficit.totalSupplyChunks);
  if (deficit.unserviceableChunks !== undefined) {
    console.log('  📊 Unserviceable chunks: ' + deficit.unserviceableChunks);
  }

  // 63 chunks of demand, ~4 max/day * 5 days = 20 max supply → massive deficit
  assert(deficit.hasDeficit === true, 'System honestly reports capacity deficit (63 chunks > supply)');
  assertGte(deficit.totalDemandChunks, 40, 'Total demand ≥ 40 chunks');
})();


// ════════════════════════════════════════════════════════════════
// TEST J: Flight plan — correct pacing statuses
// ════════════════════════════════════════════════════════════════
section('TEST J: Flight plan pacing status per task');

(function() {
  var fp = result.flightPlan;
  console.log('\n  📊 Flight plan:');
  for (var i = 0; i < fp.length; i++) {
    console.log('    ' + fp[i].id + ': BurnRate=' + fp[i].burnRate + 
      ', pacing=' + fp[i].pacingStatus +
      ', remaining=' + fp[i].remainingChunks + '/' + fp[i].totalChunks +
      ', legalDays=' + fp[i].legalDays);
  }

  // With 24 chunks in 3 days (max), at least one exam should be crunch or infeasible
  var crunchOrInfeasible = fp.filter(function(t) { 
    return t.pacingStatus === 'crunch' || t.pacingStatus === 'infeasible'; 
  });
  assertGte(crunchOrInfeasible.length, 1, 'At least 1 task is in crunch/infeasible pacing');

  // Lab report (6 chunks, 6 days) should be more manageable
  var labFp = fp.find(function(t) { return t.id === 'lab-report'; });
  if (labFp) {
    console.log('  📊 Lab report pacing: ' + labFp.pacingStatus + ' (BurnRate=' + labFp.burnRate + ')');
  }
})();


// ════════════════════════════════════════════════════════════════
// TEST K: No block overlaps with lectures or exams
// ════════════════════════════════════════════════════════════════
section('TEST K: Zero block–lecture/exam collisions');

(function() {
  var collisions = 0;
  for (var b = 0; b < allBlocks.length; b++) {
    var blk = allBlocks[b];
    for (var e = 0; e < CALENDAR_EVENTS.length; e++) {
      var ev = CALENDAR_EVENTS[e];
      if (ev.isStudyBlock) continue;
      // Check overlap: two intervals overlap if start1 < end2 && start2 < end1
      if (blk.startMs < ev.endMs && ev.startMs < blk.endMs) {
        collisions++;
        console.log('    ⚠️ COLLISION: Block "' + blk.title.substring(0, 40) + '..." overlaps with "' + ev.title + '"');
      }
    }
  }
  assertEq(collisions, 0, 'Zero study blocks overlap with lectures or exams');
})();


// ════════════════════════════════════════════════════════════════
// TEST L: Block timeline printout for visual inspection
// ════════════════════════════════════════════════════════════════
section('TEST L: Complete block timeline (visual inspection)');

(function() {
  var sorted = allBlocks.slice().sort(function(a, b) { return a.startMs - b.startMs; });
  console.log('');
  var prevDay = '';
  for (var i = 0; i < sorted.length; i++) {
    var b = sorted[i];
    var d = new Date(b.startMs);
    var dayStr = d.toDateString();
    if (dayStr !== prevDay) {
      console.log('  ─── ' + dayStr + ' ─────────────────────────────────');
      prevDay = dayStr;
    }
    var startH = d.getHours();
    var startM = d.getMinutes();
    var endD = new Date(b.endMs);
    var endH = endD.getHours();
    var endM = endD.getMinutes();
    console.log('    ' + 
      (startH < 10 ? '0' : '') + startH + ':' + (startM < 10 ? '0' : '') + startM + '–' +
      (endH < 10 ? '0' : '') + endH + ':' + (endM < 10 ? '0' : '') + endM + 
      '  ' + b.color + '  ' + b.title.substring(0, 70));
  }
  console.log('');
})();


// ════════════════════════════════════════════════════════════════
// FINAL RESULTS
// ════════════════════════════════════════════════════════════════
console.log('');
console.log('╔══════════════════════════════════════════════════════════════╗');
if (testsFailed === 0) {
  console.log('║  🎉 ALL ' + testsPassed + ' EXAM STRESS TESTS PASSED                        ║');
} else {
  console.log('║  ⚠️  ' + testsPassed + ' passed, ' + testsFailed + ' FAILED                                   ║');
}
console.log('╚══════════════════════════════════════════════════════════════╝');
console.log('');

if (testsFailed > 0) {
  process.exit(1);
}
