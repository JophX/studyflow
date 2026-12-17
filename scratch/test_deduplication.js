const assert = require('assert');

// ── Mock Setup ──
const store = {};
global.PropertiesService = {
  getScriptProperties: function() {
    return {
      getProperty: function(k) { return store.hasOwnProperty(k) ? store[k] : null; },
      setProperty: function(k, v) { store[k] = String(v); },
      deleteProperty: function(k) { delete store[k]; },
      getProperties: function() { return Object.assign({}, store); }
    };
  }
};

global.Logger = {
  log: function(msg) { /* silent during tests */ }
};

global.Session = {
  getScriptTimeZone: function() { return 'Europe/Stockholm'; }
};

global.Utilities = {
  formatDate: function(date, tz, fmt) {
    const d = new Date(date);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  }
};

const rules = require('../scratch_inspect/rules.js');
const assignmentState = require('../scratch_inspect/assignment_state.js');

console.log('══════════════════════════════════════════════════════════════');
console.log('  TEST SUITE: Zero-Duplicate Enforcement & Single Creator Pattern');
console.log('══════════════════════════════════════════════════════════════\n');

let totalTests = 0;
let passedTests = 0;

function it(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  ✅ [PASS] ${name}`);
  } catch(e) {
    console.error(`  ❌ [FAIL] ${name}`);
    console.error(`     Error: ${e.message}\n${e.stack}`);
  }
}

// ── TEST 1: Calendar Event Deduplication via safeCreateOrUpdateCalendarEvent ──
console.log('── Part 1: Calendar Event Deduplication ──');

class MockCalendarEvent {
  constructor(id, title, start, end, opts = {}) {
    this._id = id;
    this._title = title;
    this._start = new Date(start);
    this._end = new Date(end);
    this._description = opts.description || '';
    this._color = null;
    this.deleted = false;
  }
  getId() { return this._id; }
  getTitle() { return this._title; }
  setTitle(t) { this._title = t; }
  getStartTime() { return this._start; }
  getEndTime() { return this._end; }
  getDescription() { return this._description; }
  setDescription(d) { this._description = d; }
  setColor(c) { this._color = c; }
  getColor() { return this._color; }
  deleteEvent() { this.deleted = true; }
  isAllDayEvent() { return false; }
}

class MockCalendar {
  constructor() {
    this.events = [];
  }
  createEvent(title, start, end, opts) {
    const ev = new MockCalendarEvent('ev_' + Math.random().toString(36).substring(2, 8), title, start, end, opts);
    this.events.push(ev);
    return ev;
  }
  getEvents(start, end) {
    return this.events.filter(e => !e.deleted && e.getEndTime() >= start && e.getStartTime() <= end);
  }
}

const mockCal = new MockCalendar();
const oct14 = new Date('2026-10-14T09:00:00Z');
const oct14End = new Date('2026-10-14T10:00:00Z');

// Pre-populate 3 duplicate events on the calendar (simulating the user's issue)
const ev1 = mockCal.createEvent('[EXAM] [AI] Tenta Maskininlarning #15h', oct14, oct14End);
const ev2 = mockCal.createEvent('[EXAM] [AI] Tenta Maskininlarning #15h', oct14, oct14End);
const ev3 = mockCal.createEvent('[EXAM] [AI] Tenta Maskininlarning #15h', oct14, oct14End);

it('Calendar initially has 3 duplicate events', () => {
  const active = mockCal.getEvents(new Date('2026-10-14T00:00:00Z'), new Date('2026-10-14T23:59:59Z'));
  assert.strictEqual(active.length, 3);
});

it('safeCreateOrUpdateCalendarEvent prunes duplicates and returns primary', () => {
  const result = rules.safeCreateOrUpdateCalendarEvent(
    mockCal,
    '[EXAM] [AI] Tenta Maskininlarning #15h #hard',
    oct14,
    oct14End,
    { color: '3', description: 'Exam on ML' }
  );

  assert.strictEqual(result.getId(), ev1.getId(), 'Must keep the first/primary event');
  assert.strictEqual(ev2.deleted, true, 'Duplicate 2 must be deleted');
  assert.strictEqual(ev3.deleted, true, 'Duplicate 3 must be deleted');

  const activeAfter = mockCal.getEvents(new Date('2026-10-14T00:00:00Z'), new Date('2026-10-14T23:59:59Z'));
  assert.strictEqual(activeAfter.length, 1, 'Exactly 1 event must remain on calendar');
  assert.strictEqual(activeAfter[0].getColor(), '3', 'Color must be set to Grape Purple');
});

it('safeCreateOrUpdateCalendarEvent called again is 100% idempotent (creates 0 new events)', () => {
  const result = rules.safeCreateOrUpdateCalendarEvent(
    mockCal,
    '[EXAM] [AI] Tenta Maskininlarning #15h #hard',
    oct14,
    oct14End,
    { color: '3' }
  );

  assert.strictEqual(result.getId(), ev1.getId(), 'Must reuse the existing event ID');
  const activeAfter = mockCal.getEvents(new Date('2026-10-14T00:00:00Z'), new Date('2026-10-14T23:59:59Z'));
  assert.strictEqual(activeAfter.length, 1, 'Still exactly 1 event on calendar');
});

// ── TEST 2: Task Record Deduplication via safeCreateOrUpdateTaskRecord ──
console.log('\n── Part 2: Task Record Deduplication ──');

// Inject 3 duplicate task records under distinct IDs into store
store['TASK_INDEX'] = JSON.stringify(['id_1', 'id_2', 'id_3']);
store['TASK:id_1'] = JSON.stringify({ id: 'id_1', course: 'AI', title: 'Tenta Maskininlarning', estHours: 15, completedChunks: 1 });
store['TASK:id_2'] = JSON.stringify({ id: 'id_2', course: 'AI', title: 'Tenta Maskininlarning', estHours: 15, completedChunks: 2 });
store['TASK:id_3'] = JSON.stringify({ id: 'id_3', course: 'AI', title: 'Tenta Maskininlarning', estHours: 15, completedChunks: 0 });

/* CONTRACT CHANGED by overhaul F-07 (2026-09-25). This test used to assert that LISTING deleted the
   duplicate shards from storage. A read must not write (that is how opening the app destroyed data), so
   the listing now collapses duplicates for display and leaves storage alone; the shards are removed by
   the explicit repairAssignmentStore({dryRun:false}). Same outcome, reached on purpose instead of as a
   side effect. See scratch/overhaul/probe_f07_reads_pure.js. */
it('listAllTaskRecords collapses duplicates for display WITHOUT touching storage', () => {
  const records = assignmentState.listAllTaskRecords();
  assert.strictEqual(records.length, 1, 'Must return exactly 1 deduplicated record');
  assert.strictEqual(records[0].course, 'AI');
  assert.strictEqual(records[0].title, 'Tenta Maskininlarning');
  assert.strictEqual(records[0].completedChunks, 2, 'Must merge max completedChunks');

  assert.notStrictEqual(store['TASK:id_2'], undefined, 'A read must not delete task property 2');
  assert.notStrictEqual(store['TASK:id_3'], undefined, 'A read must not delete task property 3');
  // CHANGED by overhaul P2-4e: TASK_INDEX is retired (the list is the TASK: keys); a read still must not touch it
  assert.strictEqual(JSON.parse(store['TASK_INDEX']).length, 3, 'A read must not touch TASK_INDEX');
});

it('repairAssignmentStore() removes the duplicate shards and persists the merged progress', () => {
  const dry = assignmentState.repairAssignmentStore();
  assert.strictEqual(dry.dryRun, true, 'default is a dry run');
  assert.notStrictEqual(store['TASK:id_2'], undefined, 'a dry run deletes nothing');

  assignmentState.repairAssignmentStore({ dryRun: false });
  assert.strictEqual(store['TASK:id_2'], undefined, 'Duplicate task property 2 must be deleted');
  assert.strictEqual(store['TASK:id_3'], undefined, 'Duplicate task property 3 must be deleted');
  /* CHANGED by overhaul P2-4e (2026-09-25): TASK_INDEX is retired; the task list is the TASK: keys, so the assertion is
     on the records: exactly one survives, and it is id_1. */
  const taskKeys = Object.keys(store).filter((k) => k.indexOf('TASK:') === 0);
  assert.strictEqual(taskKeys.length, 1, 'exactly one task record must remain');
  assert.strictEqual(taskKeys[0], 'TASK:id_1');
  assert.strictEqual(JSON.parse(store['TASK:id_1']).completedChunks, 2, 'the best progress is persisted onto the survivor');
});

it('safeCreateOrUpdateTaskRecord reuses existing record by natural business key', () => {
  // Calling with a brand new event ID
  const result = assignmentState.safeCreateOrUpdateTaskRecord({
    id: 'new_cal_event_id_999',
    course: 'AI',
    title: 'Tenta Maskininlarning',
    estHours: 15,
    kind: 'exam'
  });

  assert.strictEqual(result.id, 'id_1', 'Must match by course + title and reuse id_1');
  const records = assignmentState.listAllTaskRecords();
  assert.strictEqual(records.length, 1, 'Still exactly 1 record in system');
});

/* ── PART 3 REMOVED: Google Tasks API Deduplication ──────────────────────────
   This part built a mock `Tasks.Tasks` and asserted that
   `safeCreateOrUpdateGoogleTask` returned the primary task and deleted the
   duplicate. Both that function and the whole Google Tasks client are gone —
   the app no longer mirrors into a task list, so there is nothing to
   deduplicate and no mock left to build.

   Parts 1, 2 and 4 are untouched: they test `safeCreateOrUpdateCalendarEvent`,
   `safeCreateOrUpdateTaskRecord` and the calendar delete path, none of which
   ever involved Google Tasks despite sitting in a suite named for it.
   ─────────────────────────────────────────────────────────────────────────── */

// ── TEST 4: The delete path must not eat real events ──
// safeCreateOrUpdateCalendarEvent is the only place in the app that deletes a
// calendar event. Its duplicate-pruning must therefore be provably narrow: two
// exams for the same course on the same day that merely look similar are
// distinct events, and deleting one is unrecoverable data loss.
console.log('\n── Part 4: Deletion Safety (Zero Deletion Tolerance) ──');

it('a same-day re-sit with an overlapping title is never deleted as a duplicate', () => {
  const cal = new MockCalendar();
  const start = new Date('2026-12-15T09:00:00Z');
  const end = new Date('2026-12-15T13:00:00Z');

  // The event the caller is reconciling.
  const primary = cal.createEvent('[EXAM] [AI] Tenta Maskininlarning', start, end);
  // A genuinely different second sitting: same day, same course, same kind,
  // heavy token overlap — but its own event.
  const resit = cal.createEvent('[EXAM] [AI] Tenta Maskininlarning omtentamen del 2', start, end);

  rules.safeCreateOrUpdateCalendarEvent(cal, '[EXAM] [AI] Tenta Maskininlarning', start, end, {});

  assert.strictEqual(resit.deleted, false, 'A distinct re-sit must survive pruning');
  const alive = cal.getEvents(new Date('2026-12-15T00:00:00Z'), new Date('2026-12-15T23:59:59Z'));
  assert.strictEqual(alive.length, 2, 'Both the primary and the re-sit must remain');
});

it('an unrelated event on the same day is untouched', () => {
  const cal = new MockCalendar();
  const start = new Date('2026-12-16T09:00:00Z');
  cal.createEvent('[EXAM] [AI] Tenta Maskininlarning', start, new Date('2026-12-16T13:00:00Z'));
  const other = cal.createEvent('[EXAM] [Matris] Papperstentamen, Teori', start, new Date('2026-12-16T13:00:00Z'));

  rules.safeCreateOrUpdateCalendarEvent(cal, '[EXAM] [AI] Tenta Maskininlarning', start, new Date('2026-12-16T13:00:00Z'), {});

  assert.strictEqual(other.deleted, false, 'A different course on the same day must survive');
});

it('two generic same-day deadlines at different hours are both kept', () => {
  // The signature only pins the day, so 'Inlämning 3' due at 10:00 and a
  // different 'Inlämning 3' due at 17:00 look identical to the matcher. They are
  // two real deadlines; pruning on signature alone would silently destroy one.
  const cal = new MockCalendar();
  const day = new Date('2026-12-18T00:00:00Z');
  const morning = new Date('2026-12-18T10:00:00Z');
  const evening = new Date('2026-12-18T17:00:00Z');

  const a = cal.createEvent('[DEADLINE] [Matris] Inlämning 3', morning, morning);
  const b = cal.createEvent('[DEADLINE] [Matris] Inlämning 3', evening, evening);

  rules.safeCreateOrUpdateCalendarEvent(cal, '[DEADLINE] [Matris] Inlämning 3', morning, morning, {});

  assert.strictEqual(a.deleted, false);
  assert.strictEqual(b.deleted, false, 'A different due hour is a different deadline');
  const alive = cal.getEvents(day, new Date('2026-12-18T23:59:59Z'));
  assert.strictEqual(alive.length, 2, 'Both deadlines must survive');
});

it('study blocks are never touched by the reconciler', () => {
  const cal = new MockCalendar();
  const start = new Date('2026-12-17T09:00:00Z');
  cal.createEvent('[EXAM] [AI] Tenta Maskininlarning', start, new Date('2026-12-17T13:00:00Z'));
  const block = cal.createEvent('🎯 Deep Work — AI tenta', start, new Date('2026-12-17T13:00:00Z'));

  rules.safeCreateOrUpdateCalendarEvent(cal, '[EXAM] [AI] Tenta Maskininlarning', start, new Date('2026-12-17T13:00:00Z'), {});

  assert.strictEqual(block.deleted, false, 'Study blocks are engine-owned and must not be pruned here');
});

console.log('\n══════════════════════════════════════════════════════════════');
console.log(`  RESULTS: ${passedTests} / ${totalTests} Passed (${totalTests - passedTests} Failed)`);
console.log('══════════════════════════════════════════════════════════════\n');

if (passedTests === totalTests) {
  console.log('🎉 ALL DEDUPLICATION TESTS PASSED PERFECTLY!\n');
  process.exit(0);
} else {
  process.exit(1);
}
