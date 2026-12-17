const mockStorage = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => mockStorage[k] || null,
    setProperty: (k, v) => { mockStorage[k] = String(v); },
    deleteProperty: (k) => { delete mockStorage[k]; },
    getProperties: () => ({ ...mockStorage })
  })
};

global.Logger = { log: console.log };
global.Session = { getScriptTimeZone: () => "Europe/Stockholm" };
global.Utilities = { formatDate: (d) => d.toISOString().slice(0, 16) };

// Virtual Clock Set to Monday 2026-10-05 08:00 Local
const baseMs = new Date('2026-10-05T08:00:00.000Z').getTime();
global.Clock = {
  now: () => new Date(baseMs),
  isSimulation: () => false,
  getState: () => ({}),
  set: () => {},
  reset: () => {}
};

// In-Memory Virtual Google Calendar
class MockCalendarEvent {
  constructor(id, title, start, end, options) {
    this.id = id;
    this.title = title;
    this.start = new Date(start);
    this.end = new Date(end);
    this.color = (options && options.color) || "default";
    this.lastUpdated = Date.now();
    this.isAllDay = false;
    this.description = (options && options.description) || "";
  }
  getId() { return this.id; }
  getTitle() { return this.title; }
  getStartTime() { return this.start; }
  getEndTime() { return this.end; }
  getColor() { return this.color; }
  setColor(c) { this.color = String(c); this.lastUpdated = Date.now(); }
  getLastUpdated() { return new Date(this.lastUpdated); }
  isAllDayEvent() { return this.isAllDay; }
  getDescription() { return this.description; }
  deleteEvent() { this._deleted = true; }
}

class MockCalendar {
  constructor() {
    this.events = [];
    this._nextId = 100;
  }
  createEvent(title, start, end, options) {
    const ev = new MockCalendarEvent('ev_' + (++this._nextId), title, start, end, options);
    this.events.push(ev);
    return ev;
  }
  getEvents(start, end) {
    const sMs = start ? new Date(start).getTime() : 0;
    const eMs = end ? new Date(end).getTime() : Infinity;
    return this.events.filter(e => !e._deleted && e.end.getTime() > sMs && e.start.getTime() < eMs);
  }
  getEventById(id) {
    return this.events.find(e => e.id === id && !e._deleted) || null;
  }
}

const mockCal = new MockCalendar();
global.CalendarApp = {
  getDefaultCalendar: () => mockCal,
  getCalendarById: () => mockCal
};
global.getActiveCalendar = () => mockCal;

// Load System Modules
const rules = require('../scratch_inspect/rules.js');
const state = require('../scratch_inspect/assignment_state.js');
const engine = require('../scratch_inspect/scheduling_engine.js');
const capMod = require('../scratch_inspect/module4_capacity.js');

global.classifyAcademicEvent = rules.classifyAcademicEvent;
global.extractCourseTag = rules.extractCourseTag;
global.ensureCourseGroup = state.ensureCourseGroup;
global.listAllContainers = state.listAllContainers;
global.listOpenTaskRecords = state.listOpenTaskRecords;
global.listAllTaskRecords = state.listAllTaskRecords;
global.getTaskRecord = state.getTaskRecord; global.upsertTaskRecord = state.upsertTaskRecord; global.createTaskRecord = state.createTaskRecord;
global.safeCreateOrUpdateTaskRecord = state.safeCreateOrUpdateTaskRecord;
global.deleteTaskRecord = state.deleteTaskRecord;
global.listAllSessionRecords = state.listAllSessionRecords;
global.upsertSessionRecord = state.upsertSessionRecord;
global.SYSTEM_COLORS = rules.SYSTEM_COLORS;
// The single source of truth for "did the app write this title?". This file used
// to hand-roll its own filter, which is defect class 3 in the test layer: two
// vocabularies for one concept, and the local copy was the broken one.
global.isStudyBlockTitle = rules.isStudyBlockTitle;
global.COURSE_PRIORS = { TENTAMEN: { priorHours: 20.0 } };
global.computeSchedule = engine.computeSchedule;
global.buildCapacityVector = engine.buildCapacityVector;
global.SE_DEFAULTS = engine.SE_DEFAULTS;
global.buildCapacityVectorForCalendar = capMod.buildCapacityVectorForCalendar;

const triggers = require('../scratch_inspect/module6_triggers.js');
global.syncCalendarExamsAndTasks = triggers.syncCalendarExamsAndTasks;
global.runNewSchedulingEngine = triggers.runNewSchedulingEngine;

function time(dayOff, h, m) {
  const d = new Date(baseMs + dayOff * 86400000);
  d.setUTCHours(h, m || 0, 0, 0);
  return d;
}

// 1. Stage Baseline Lectures
mockCal.createEvent('AI · Föreläsning 1', time(0, 13, 0), time(0, 15, 0));
mockCal.createEvent('Matris · Föreläsning 2', time(1, 10, 0), time(1, 12, 0));
mockCal.createEvent('AI · Föreläsning 2', time(2, 13, 0), time(2, 15, 0));

console.log('======================================================================');
console.log('  OFFLINE CALENDAR LIFECYCLE AUDIT (Connected Pipeline)');
console.log('======================================================================\n');

function printCalendarState(label) {
  const liveEvents = mockCal.getEvents(new Date(baseMs), new Date(baseMs + 35 * 86400000));
  console.log(`\n--- ${label} ---`);
  
  const studyBlocks = liveEvents.filter(e => rules.isStudyBlockTitle(e.title));
  const exams = liveEvents.filter(e => e.title.startsWith('Exam:'));
  
  console.log(`Exams present on calendar: ${exams.map(e => e.title).join(', ') || 'NONE'}`);
  console.log(`Study blocks created on calendar: ${studyBlocks.length}`);
  
  const byDay = {};
  studyBlocks.forEach(b => {
    const day = b.start.toISOString().slice(0, 10);
    if (!byDay[day]) byDay[day] = [];
    byDay[day].push(b);
  });

  for (const d of Object.keys(byDay).sort()) {
    console.log(`  [${d}]`);
    byDay[d].forEach(b => {
      const s = b.start.toISOString().slice(11, 16);
      const e = b.end.toISOString().slice(11, 16);
      console.log(`    ${s}–${e} [Color: ${b.color}] ${b.title}`);
    });
  }
  return { liveEvents, studyBlocks, exams };
}

// -------------------------------------------------------------
// STEP 1: Add Both Exams & Run Production Scheduler
// -------------------------------------------------------------
/* CHANGED by overhaul P3-5 (F-12, 2026-09-25): the exams were at day 21 and day 23. An exam now gets no study
   blocks before its RUNWAY starts (default 20 days for a 20 h estimate), so the day-23 exam correctly had nothing
   planned on the first run and this test's "both exams scheduled initially" pinned the old behaviour, in which an
   exam months away was studied for today. Both exams now sit inside their runway (days 14 and 16); every other
   assertion is unchanged. */
console.log('>>> ACTION 1: Adding 5DV037 and 5DV086 to calendar and executing scheduler...');
const ex1 = mockCal.createEvent('Exam: Fundamentals of Computer Science (5DV037)', time(14, 9, 0), time(14, 15, 0));
const ex2 = mockCal.createEvent('Exam: Programming Languages (5DV086)', time(16, 9, 0), time(16, 15, 0));

triggers.runNewSchedulingEngine();
const step1 = printCalendarState('STEP 1: BASELINE (Both Exams Active)');

// -------------------------------------------------------------
// STEP 2: User Deletes Exam 1 (5DV037)
// -------------------------------------------------------------
console.log('\n>>> ACTION 2: Simulating user deleting Exam: Fundamentals of Computer Science (5DV037)...');
ex1.deleteEvent();
state.deleteTaskRecord(ex1.getId());

triggers.runNewSchedulingEngine();
const step2 = printCalendarState('STEP 2: AFTER REMOVING 5DV037');

// -------------------------------------------------------------
// STEP 3: User Deletes Exam 2 (5DV086)
// -------------------------------------------------------------
console.log('\n>>> ACTION 3: Simulating user deleting Exam: Programming Languages (5DV086)...');
ex2.deleteEvent();
state.deleteTaskRecord(ex2.getId());

triggers.runNewSchedulingEngine();
const step3 = printCalendarState('STEP 3: AFTER REMOVING 5DV086 (All Exams Gone)');

// -------------------------------------------------------------
// STEP 4: User Re-Adds Exam 1 (5DV037 Alone)
// -------------------------------------------------------------
console.log('\n>>> ACTION 4: Simulating user re-adding Exam: Fundamentals of Computer Science (5DV037)...');
const ex1Readded = mockCal.createEvent('Exam: Fundamentals of Computer Science (5DV037)', time(14, 9, 0), time(14, 15, 0));

triggers.runNewSchedulingEngine();
const step4 = printCalendarState('STEP 4: AFTER RE-ADDING 5DV037 ALONE');

// -------------------------------------------------------------
// STEP 5: User Re-Adds Exam 2 (5DV086 Back)
// -------------------------------------------------------------
console.log('\n>>> ACTION 5: Simulating user re-adding Exam: Programming Languages (5DV086)...');
const ex2Readded = mockCal.createEvent('Exam: Programming Languages (5DV086)', time(16, 9, 0), time(16, 15, 0));

triggers.runNewSchedulingEngine();
const step5 = printCalendarState('STEP 5: AFTER RE-ADDING 5DV086 (Both Exams Back)');

// -------------------------------------------------------------
// FINAL SCORECARD
// -------------------------------------------------------------
console.log('\n======================================================================');
console.log('  OFFLINE CALENDAR VERIFICATION SCORECARD');
console.log('======================================================================');

const e1BlocksStep1 = step1.studyBlocks.filter(b => b.title.includes('5DV037')).length;
const e2BlocksStep1 = step1.studyBlocks.filter(b => b.title.includes('5DV086')).length;
const e1BlocksStep2 = step2.studyBlocks.filter(b => b.title.includes('5DV037')).length;
const e2BlocksStep2 = step2.studyBlocks.filter(b => b.title.includes('5DV086')).length;
const allBlocksStep3 = step3.studyBlocks.length;
const e1BlocksStep4 = step4.studyBlocks.filter(b => b.title.includes('5DV037')).length;
const e2BlocksStep4 = step4.studyBlocks.filter(b => b.title.includes('5DV086')).length;
const e1BlocksStep5 = step5.studyBlocks.filter(b => b.title.includes('5DV037')).length;
const e2BlocksStep5 = step5.studyBlocks.filter(b => b.title.includes('5DV086')).length;

/* Each check now FAILS THE PROCESS, not just the line.
 *
 * This scorecard used to be pure console.log: three of the five checks could
 * read FAILED and the file still exited 0, so `node scratch/test_*.js` counted
 * it green. That is the same "a control that reports success over a write that
 * did not happen" defect this project keeps producing, one layer up — the suite
 * reported its own failure and nothing consumed it. It was not theoretical:
 * the block filter above had been mangled to `includes('??')` by a lossy
 * encoding, which matched no real title, so Checks 1/4/5 read FAILED for as
 * long as that damage existed and every run still exited 0. Checks 2 and 3
 * passed *vacuously* on the same damage, because 0 === 0.
 *
 * A check that cannot fail is worse than no check: it converts an unknown into
 * a false assurance. So the verdict is asserted here, and the exit code is the
 * report. */
let failures = 0;
function check(n, label, detail, ok) {
  console.log(`Check ${n}: ${label} -> ${detail} : ${ok ? 'PASSED' : 'FAILED'}`);
  if (!ok) failures++;
}

check(1, 'Both exams scheduled initially',
      `5DV037: ${e1BlocksStep1}, 5DV086: ${e2BlocksStep1}`,
      e1BlocksStep1 > 0 && e2BlocksStep1 > 0);
check(2, 'Removing 5DV037 deletes all its blocks',
      `5DV037 blocks remaining: ${e1BlocksStep2}`,
      e1BlocksStep2 === 0);
/* Step 3 must also prove it had something to remove. Without the `> 0` on step
   1's count this check is satisfied by a scheduler that never placed a block at
   all — which is exactly how it passed while the filter was broken. */
check(3, 'Removing both exams leaves 0 exam study blocks',
      `Remaining: ${allBlocksStep3} (had ${step1.studyBlocks.length} before)`,
      allBlocksStep3 === 0 && step1.studyBlocks.length > 0);
check(4, 'Re-adding 5DV037 alone schedules only 5DV037',
      `5DV037: ${e1BlocksStep4}, 5DV086: ${e2BlocksStep4}`,
      e1BlocksStep4 > 0 && e2BlocksStep4 === 0);
check(5, 'Re-adding 5DV086 restores both exams',
      `5DV037: ${e1BlocksStep5}, 5DV086: ${e2BlocksStep5}`,
      e1BlocksStep5 > 0 && e2BlocksStep5 > 0);
console.log('======================================================================');

// The harness itself has to be able to fail, or this file certifies nothing.
// A missing predicate would make every filter above match nothing and turn
// Checks 1/4/5 green-by-emptiness in the other direction.
if (typeof rules.isStudyBlockTitle !== 'function') {
  console.log('FAILED: isStudyBlockTitle is not exported — the block filter is not loading');
  failures++;
}
if (failures > 0) {
  console.log(`\n${failures} CHECK(S) FAILED\n`);
  process.exit(1);
}
console.log('\nAll 5 lifecycle checks passed.\n');
