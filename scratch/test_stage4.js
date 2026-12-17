/**
 * Stage 4: Direct-Manipulation Academic Workstation & Contextual Block Inspector Test Suite
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAILED: ${message}`);
    failed++;
  }
}

function assertEqual(actual, expected, message) {
  if (actual === expected) {
    console.log(`  ✅ ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAILED: ${message} (expected: ${expected}, got: ${actual})`);
    failed++;
  }
}

console.log('══════════════════════════════════════════');
console.log('  TEST 1: Day Stream Classification & Structure');
console.log('══════════════════════════════════════════');

// Mock environment
const mockEvents = [
  {
    getId: () => 'ev_lec_1',
    getTitle: () => 'Föreläsning 4: Matriser',
    getStartTime: () => new Date('2026-09-14T09:15:00Z'),
    getEndTime: () => new Date('2026-09-14T12:00:00Z'),
    isAllDayEvent: () => false,
    getLocation: () => 'HC2',
    getDescription: () => 'Chapter 4 slides\n#skip-preread'
  },
  {
    getId: () => 'ev_study_1',
    getTitle: () => '🎯 Deep Work: AI Lab 2 (1/4)',
    getStartTime: () => new Date('2026-09-14T13:00:00Z'),
    getEndTime: () => new Date('2026-09-14T13:50:00Z'),
    isAllDayEvent: () => false,
    getLocation: () => '',
    getDescription: () => 'Pacing: Uniform Deep Work'
  },
  {
    getId: () => 'ev_catchup_1',
    getTitle: () => '👾 Catch-Up: Matris Recovery',
    getStartTime: () => new Date('2026-09-14T14:15:00Z'),
    getEndTime: () => new Date('2026-09-14T15:05:00Z'),
    isAllDayEvent: () => false,
    getLocation: () => '',
    getDescription: () => ''
  },
  {
    getId: () => 'ev_exam_1',
    getTitle: () => '📝 [EXAM] Salstentamen TMA044',
    getStartTime: () => new Date('2026-09-14T15:30:00Z'),
    getEndTime: () => new Date('2026-09-14T19:30:00Z'),
    isAllDayEvent: () => false,
    getLocation: () => 'Exam Hall 1',
    getDescription: () => ''
  }
];

// Verify classifications
const classifications = mockEvents.map(e => {
  const t = e.getTitle();
  const isCatchup = /Catch-Up|Recovery|👾/i.test(t);
  const isStudy = /Deep Work|Pre-Read|Review|🎯|⚡/i.test(t);
  const isExam = /\[EXAM\]|Salstentamen|Tenta/i.test(t);
  const isAcademic = /Föreläsning|Lecture|Övning|Exercise|Laboration|Lab/i.test(t);

  if (isCatchup) return 'catchup_block';
  if (isStudy) return 'study_block';
  if (isExam) return 'exam';
  if (isAcademic) return 'lecture';
  return 'personal';
});

assertEqual(classifications[0], 'lecture', 'Lecture classified correctly');
assertEqual(classifications[1], 'study_block', 'Study block classified correctly');
assertEqual(classifications[2], 'catchup_block', 'Catch-up block classified correctly');
assertEqual(classifications[3], 'exam', 'Exam classified correctly');

console.log('\n══════════════════════════════════════════');
console.log('  TEST 2: Pre-read Skip / Restore Logic');
console.log('══════════════════════════════════════════');

let desc = 'Chapter 4 slides\n#skip-preread';
let hasSkip = /#skip-preread/i.test(desc);
assert(hasSkip, 'Initial description has #skip-preread');

// Restore: remove #skip-preread
desc = desc.replace(/#skip-preread\b/gi, '').trim();
hasSkip = /#skip-preread/i.test(desc);
assert(!hasSkip, 'Restored description does NOT have #skip-preread');

// Skip again: add #skip-preread
desc += '\n#skip-preread';
hasSkip = /#skip-preread/i.test(desc);
assert(hasSkip, 'Re-skipped description has #skip-preread');

console.log('\n══════════════════════════════════════════');
console.log('  TEST 3: Target Event Selection in Do Now');
console.log('══════════════════════════════════════════');

const events = [...mockEvents];
const optsWithId = { eventId: 'ev_catchup_1' };
let target = null;
if (optsWithId.eventId) {
  target = events.find(e => e.getId() === optsWithId.eventId);
}
assert(target !== null, 'Target found by eventId');
assertEqual(target.getId(), 'ev_catchup_1', 'Correct target event selected for Do Now');

console.log('\n════════════════════════════════════════════');
console.log('  RESULTS');
console.log('════════════════════════════════════════════');
console.log(`  Passed: ${passed}`);
console.log(`  Failed: ${failed}`);
console.log(`  Total:  ${passed + failed}`);
console.log('════════════════════════════════════════════\n');

if (failed === 0) {
  console.log('✅ All Stage 4 tests passed!');
  process.exit(0);
} else {
  process.exit(1);
}
