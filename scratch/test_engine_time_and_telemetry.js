/* ============================================================
   THE CLOCK, AND THE NUMBERS THAT LEAVE THE ENGINE
   ============================================================
   Three defects shipped together on @235 and none of them had a test. All
   three were found by an adversarial probe, not by the suite, which is the
   reason this file exists.

   1. THE DAY GRID DRIFTED OFF MIDNIGHT AT EVERY DST TRANSITION.
      `buildCapacityVector` anchored on one midnight and added a flat
      `d * 24 * 3600000`. Real calendar days are not all 24 hours long, so from
      the first transition onward the whole horizon was misaligned: measured
      across the 2026-10-25 fall-back, 9 of 16 capacity days began at 23:00 the
      previous evening, one calendar day was visited twice, and placements
      landed outside their configured day window -- a Sunday block at 11:00
      where the weekend window opens at 12:00. The error is cumulative and
      persists for the rest of the term. Europe/Stockholm is the declared
      timezone, so it is live roughly seven months of the year.

   2. A TASK WITH NO DUE DATE POISONED EVERY NUMBER DERIVED FROM IT.
      `undefined <= horizonEndMs` is false, so `_computeDeficitTelemetry` took
      the far-horizon branch and `Math.max(1, (undefined - horizonStartMs) /
      86400000)` returned NaN, which propagated to deficitChunks, deficitHours
      and totalDemandChunks. `_buildFlightPlan` reported a NaN `daysLeft` per
      row. `_computeBurnRates` was wrong in the opposite direction and quietly:
      its deadline `break` never fired, so the task was credited the entire
      horizon as legal days.

   3. AN OVERDUE TASK WAS LABELLED "ON TRACK".
      `_computeBurnRates` emits Infinity for a task with no legal days left,
      which is the honest answer and is what the sort should use. But
      `paceStatusFor` guarded with `isFinite(burnRate) ? burnRate : 0`, and
      `isFinite(Infinity)` is false -- so the most urgent item on the board
      became rate 0 and returned 'on_track', reading "Ahead of schedule · Calm
      Flow" while still sorting first. Over the wire `JSON.stringify(Infinity)`
      is `null`, and `cockpitMapper`'s `?? 0.8` fallback then classified it
      'high' rather than 'urgent'.

   The assertions below are written against BEHAVIOUR, not against the
   implementations that were fixed: they assert that a day starts at midnight,
   that a number arriving at the client is finite, and that an overdue task
   reads as urgent. A future rewrite that breaks any of those fails here, which
   is the point.
   ============================================================ */

/* The suite forces the timezone the GAS project declares. Without this it would
   inherit whatever the machine runs and quietly pass on a UTC box, where no
   transition exists to get wrong -- a vacuous green, which is the exact failure
   this file is written to prevent. `checkEnvironmentObservesDst` below asserts
   the forcing actually took. */
process.env.TZ = 'Europe/Stockholm';

const assert = require('assert');
const path = require('path');

let store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {} };
global.Utilities = {
  formatDate: (d) => new Date(d).toISOString().slice(0, 10),
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };
global.Clock = { now: () => new Date('2026-09-21T08:00:00Z'), getState: () => ({}), isSimulation: () => false };
global.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
global.CacheService = { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) };
const CAL = { getEvents: () => [] };
global.CalendarApp = { getDefaultCalendar: () => CAL };
global.getActiveCalendar = () => CAL;

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');
const rules = require(path.join(INSPECT, 'rules.js'));
const engine = require(path.join(INSPECT, 'scheduling_engine.js'));
Object.assign(globalThis, rules, engine);
/* Bound after the globals exist: `rules.js` resolves pace labels through them. */
const { computeSchedule, buildCapacityVector, SE_DEFAULTS, _mergePolicies, _dayStartMs } = engine;
const paceStatusFor = rules.paceStatusFor;

const HOUR = 3600000, DAY = 86400000;

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}

const isLocalMidnight = (ms) => {
  const d = new Date(ms);
  return d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
};

/* One lecture a day, 08:00-10:00, so the days have real content to carve. */
function lecturesFrom(anchorMs, days) {
  const evs = [];
  for (let d = 0; d < days; d++) {
    const dd = new Date(anchorMs); dd.setDate(dd.getDate() + d); dd.setHours(0, 0, 0, 0);
    evs.push({ id: 'l' + d, title: 'Föreläsning', startMs: dd.getTime() + 8 * HOUR,
               endMs: dd.getTime() + 10 * HOUR, isStudyBlock: false, lastUpdatedMs: 0 });
  }
  return evs;
}

/* ── 1. THE DAY GRID ─────────────────────────────────────────────────────── */
console.log('\n=== 1. the capacity day grid ===');

check('the test environment actually observes DST (guards a vacuous pass)', () => {
  const jan = new Date(2026, 0, 15).getTimezoneOffset();
  const jul = new Date(2026, 6, 15).getTimezoneOffset();
  assert.notStrictEqual(jan, jul,
    'this process reports the same UTC offset in January and July, so forcing TZ=Europe/Stockholm '
    + 'did not take and every DST assertion below would pass without testing anything');
});

const TRANSITIONS = [
  ['fall back', new Date(2026, 9, 22, 8, 0).getTime()],
  ['spring forward', new Date(2026, 2, 26, 8, 0).getTime()]
];

for (const [name, anchor] of TRANSITIONS) {
  check(`every day in a ${name} horizon begins at local midnight`, () => {
    const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
    const off = vec.filter((d) => !isLocalMidnight(d.dayMs))
      .map((d) => new Date(d.dayMs).toString().slice(0, 24));
    assert.strictEqual(off.length, 0,
      `${off.length} of ${vec.length} days do not start at midnight: ${off.slice(0, 3).join(' | ')}`);
  });

  check(`no calendar day is visited twice in a ${name} horizon`, () => {
    const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
    const dates = vec.map((d) => new Date(d.dayMs).toDateString());
    const dupes = [...new Set(dates.filter((d, i) => dates.indexOf(d) !== i))];
    assert.strictEqual(dupes.length, 0, `repeated day(s): ${dupes.join(', ')}`);
  });

  /* Deliberately NOT "every gap is 23, 24 or 25 hours". Flat `d * 24h`
     arithmetic produces exactly 24 every time, so that assertion never trips
     and passed on the broken code. What actually distinguishes real calendar
     stepping is that the transition day is longer or shorter than 24h, so the
     assertion is that such a day EXISTS. */
  check(`the ${name} transition produces its ${name === 'fall back' ? '25h' : '23h'} day`, () => {
    const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
    const gaps = [];
    for (let i = 1; i < vec.length; i++) gaps.push((vec[i].dayMs - vec[i - 1].dayMs) / HOUR);
    const expected = name === 'fall back' ? 25 : 23;
    assert.ok(gaps.includes(expected),
      `no ${expected}h day in the horizon; gaps seen were ${[...new Set(gaps)].join(', ')}h -- `
      + 'flat 24h-per-day arithmetic cannot produce one');
  });
}

check('a window with no transition is unaffected (the fix does not over-correct)', () => {
  const anchor = new Date(2026, 8, 21, 8, 0).getTime();
  const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
  for (let i = 0; i < vec.length; i++) {
    assert.ok(isLocalMidnight(vec[i].dayMs), `day ${i} is ${new Date(vec[i].dayMs)}`);
    if (i > 0) {
      assert.strictEqual((vec[i].dayMs - vec[i - 1].dayMs) / HOUR, 24, `day ${i} gap is not 24h`);
    }
  }
});

check('every capacity day is a real local midnight AND its free time lies in that day\'s real window', () => {
  /* THE FRAMES MUST BE INDEPENDENT, which is the whole point. `dayMs` is what
     the engine says the day is. The window is derived from the REAL calendar
     date of that `dayMs` via `_dayStartMs` (a plain local-midnight constructor,
     not part of the code under test) plus the shipped day-window defaults
     (`DAYTIME_START_HOUR` 8 / `WEEKEND_START_HOUR` 12 / `DAYTIME_END_HOUR` 17,
     registry rows at rules.js:2844-2848).

     Two earlier versions of this test were vacuous and both passed on the
     broken code, so neither is worth restoring:
       - it compared an interval's offset-from-dayMs against a window also
         defined as offset-from-dayMs -- self-consistent by construction, since
         `windowStartMs = dayMs + startHour * 3600000` (scheduling_engine.js:2044)
         moves with dayMs;
       - it asserted on PLACED BLOCKS, which land wherever the placement search
         finds room, not at the window's leading edge. With the window shifted an
         hour early the intervals move with it and the blocks land in the same
         clock slots regardless, so nothing tripped.
     Asserting on `dayMs` itself cannot be vacuous: on the broken code dayMs is
     23:00 the previous evening, so `_dayStartMs(dayMs) !== dayMs` on the first
     transition day and every day after it.

     `bad` collects both faults separately -- an interval can sit inside a
     correctly-shifted window and still be wrong if the day itself is wrong. */
  const anchor = new Date(2026, 9, 22, 8, 0).getTime();
  const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
  assert.ok(vec.length > 0, 'the vector is empty, so this test proves nothing');

  let sawWeekend = 0;
  const drift = [], outside = [];
  for (const day of vec) {
    const realMidnight = _dayStartMs(day.dayMs);
    const d = new Date(day.dayMs);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    if (weekend) sawWeekend++;
    if (day.dayMs !== realMidnight) {
      drift.push(`${d.toDateString()} dayMs is ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}, not midnight`);
    }
    const opensAt = weekend ? 12 : 8;
    for (const iv of (day.freeIntervals || [])) {
      if (iv.startMs < realMidnight + opensAt * HOUR || iv.endMs > realMidnight + 17 * HOUR) {
        const s = new Date(iv.startMs);
        outside.push(`${d.toDateString()} free time opens ${s.getHours()}:${String(s.getMinutes()).padStart(2, '0')}, before its own ${opensAt}:00`);
      }
    }
  }
  /* The weekend window is where the drift first showed itself, so a horizon
     with no weekend day in it would silently skip half the check. */
  assert.ok(sawWeekend > 0, 'the horizon contained no weekend day, so the weekend window was never exercised');
  assert.strictEqual(drift.length, 0,
    `${drift.length}/${vec.length} day(s) do not start at local midnight: ${drift.slice(0, 3).join(' | ')}`);
  assert.strictEqual(outside.length, 0,
    `${outside.length} free interval(s) outside their own day window: ${outside.slice(0, 3).join(' | ')}`);
});

check('every placed block falls inside the day window of the calendar day it lands on', () => {
  /* Deliberately load-bearing on a DIFFERENT invariant from the test above:
     this one asks whether the placement search respects the windows it was
     given, not whether the windows themselves are right. It passes on the
     broken code and that is correct -- a broken clock is not a placement bug.
     Kept so that a future change to `_findBestSlot` that leaks a block past
     `windowEndMs` fails somewhere. */
  const anchor = new Date(2026, 9, 22, 8, 0).getTime();
  const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
  const task = { id: 't1', title: 'Term Paper', course: 'Matris', kind: 'assignment',
                 estHours: 40, dueAtMs: anchor + 10 * DAY, completedChunks: 0 };
  const out = computeSchedule({ nowMs: anchor, tasks: [task], existingBlocks: [], calendarEvents: [],
    capacityVector: vec, policies: SE_DEFAULTS, materializationHorizonMs: anchor + 72 * HOUR });

  assert.ok(out.newBlocks.length > 0, 'nothing was placed, so this test proves nothing');

  const bad = [];
  for (const b of out.newBlocks) {
    const d = new Date(b.startMs);
    const dayStart = _dayStartMs(b.startMs);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const opensAt = weekend ? 12 : 8;
    if (b.startMs < dayStart + opensAt * HOUR || b.endMs > dayStart + 17 * HOUR) {
      const hh = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
      bad.push(`${d.toDateString()} placed at ${hh}, outside its ${opensAt}:00-17:00 window`);
    }
  }
  assert.strictEqual(bad.length, 0,
    `${bad.length} block(s) outside their own day window: ${bad.slice(0, 3).join(' | ')}`);
});

/* ── 2. THE SLEEP WINDOW IS INVIOLABLE, INCLUDING ACROSS A TRANSITION ────── */
console.log('\n=== 2. the sleep window across a transition ===');

check('no placed block overlaps 23:20-07:20 anywhere in a DST-spanning plan', () => {
  const anchor = new Date(2026, 9, 22, 8, 0).getTime();
  const vec = buildCapacityVector(lecturesFrom(anchor, 16), anchor, 16, SE_DEFAULTS);
  const task = { id: 't1', title: 'Term Paper', course: 'Matris', kind: 'assignment',
                 estHours: 12, dueAtMs: anchor + 10 * DAY, completedChunks: 0 };
  const out = computeSchedule({ nowMs: anchor, tasks: [task], existingBlocks: [], calendarEvents: [],
    capacityVector: vec, policies: SE_DEFAULTS, materializationHorizonMs: anchor + 72 * HOUR });

  /* Expressed in minutes past the block's own local midnight: the protected
     stretch is [23:20, 24:00) plus [00:00, 07:20), i.e. [1400, 1880) in a frame
     that runs one day forward. */
  const breaches = [];
  for (const b of out.newBlocks) {
    const dayStart = _dayStartMs(b.startMs);
    const start = (b.startMs - dayStart) / 60000;
    const end = (b.endMs - dayStart) / 60000;
    if (start < 1880 && end > 1400) {
      breaches.push(`${new Date(b.startMs).toString().slice(0, 21)} (${Math.round(start)}-${Math.round(end)} min)`);
    }
  }
  assert.strictEqual(breaches.length, 0, `${breaches.length} block(s) inside the sleep window: ${breaches.join(', ')}`);
});

/* ── 3. NOTHING NON-FINITE REACHES THE CLIENT ───────────────────────────── */
console.log('\n=== 3. every number leaving the engine is finite ===');

function nonFiniteIn(result) {
  const bad = [];
  const walk = (obj, prefix, depth) => {
    if (!obj || depth > 3) return;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (typeof v === 'number' && !isFinite(v)) bad.push(prefix + k + '=' + v);
      else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, prefix + k + '.', depth + 1);
    }
  };
  walk(result.deficitTelemetry, 'deficitTelemetry.', 0);
  for (const row of (result.flightPlan || [])) walk(row, 'flightPlan.', 0);
  return [...new Set(bad)];
}

function planFor(task, anchor) {
  const vec = buildCapacityVector(lecturesFrom(anchor, 10), anchor, 10, SE_DEFAULTS);
  return computeSchedule({ nowMs: anchor, tasks: [task], existingBlocks: [], calendarEvents: [],
    capacityVector: vec, policies: SE_DEFAULTS, materializationHorizonMs: anchor + 72 * HOUR });
}

const ANCHOR = new Date(2026, 8, 21, 8, 0).getTime();

check('a task with NO due date produces no NaN anywhere', () => {
  const out = planFor({ id: 'f', title: 'No deadline', estHours: 4, completedChunks: 0 }, ANCHOR);
  const bad = nonFiniteIn(out);
  assert.strictEqual(bad.length, 0, `non-finite values: ${bad.join(', ')}`);
});

check('a task with no due date does not have its input object mutated', () => {
  const task = { id: 'f', title: 'No deadline', estHours: 4, completedChunks: 0 };
  planFor(task, ANCHOR);
  assert.strictEqual(task.dueAtMs, undefined,
    'the engine wrote a resolved due date into the caller\'s task object');
  assert.ok(!('dueAtAssumed' in task), 'the engine tagged the caller\'s object');
});

check('an OVERDUE task produces no non-finite value over the wire', () => {
  const out = planFor({ id: 'b', title: 'Overdue', estHours: 4, dueAtMs: ANCHOR - 3 * DAY, completedChunks: 0 }, ANCHOR);
  const wire = JSON.parse(JSON.stringify(out.flightPlan || []));
  const bad = [];
  for (const row of wire) {
    for (const k of Object.keys(row)) if (row[k] === null) bad.push('flightPlan.' + k + '=null');
  }
  assert.strictEqual(bad.length, 0,
    `Infinity survives JSON.stringify as null: ${bad.join(', ')}`);
});

check('an OVERDUE task is labelled infeasible, NOT on_track', () => {
  const out = planFor({ id: 'b', title: 'Overdue', estHours: 4, dueAtMs: ANCHOR - 3 * DAY, completedChunks: 0 }, ANCHOR);
  const row = (out.flightPlan || [])[0];
  assert.ok(row, 'no flight-plan row was produced for the overdue task');
  assert.notStrictEqual(row.pacingStatus, 'on_track',
    'a task whose deadline has passed with work outstanding is reported as on track');
  assert.strictEqual(row.pacingStatus, 'infeasible', `expected infeasible, got ${row.pacingStatus}`);
});

check('paceStatusFor treats an infinite burn rate as infeasible, not as zero', () => {
  assert.strictEqual(paceStatusFor(Infinity, SE_DEFAULTS), 'infeasible',
    'Infinity was zeroed by the guard instead of flowing through the ladder');
  assert.strictEqual(paceStatusFor(NaN, SE_DEFAULTS), 'on_track',
    'a genuine NaN should still be defended against and read as no pressure');
});

check('the client classifies an overdue task urgent (cockpitMapper rule)', () => {
  const out = planFor({ id: 'b', title: 'Overdue', estHours: 4, dueAtMs: ANCHOR - 3 * DAY, completedChunks: 0 }, ANCHOR);
  const row = JSON.parse(JSON.stringify((out.flightPlan || [])[0] || {}));
  // adaptive_study_scheduler/src/services/cockpitMapper.ts:454-455
  const burnRate = row.burnRate ?? 0.8;
  const priority = burnRate >= 1.0 ? 'urgent' : burnRate >= 0.6 ? 'high' : 'medium';
  assert.strictEqual(priority, 'urgent',
    `burnRate reached the client as ${JSON.stringify(row.burnRate)} and was classified ${priority}`);
});

check('a well-formed task is unaffected (regression guard)', () => {
  const out = planFor({ id: 'n', title: 'Normal', estHours: 10, dueAtMs: ANCHOR + 6 * DAY, completedChunks: 0 }, ANCHOR);
  const bad = nonFiniteIn(out);
  assert.strictEqual(bad.length, 0, `non-finite values: ${bad.join(', ')}`);
  assert.ok(out.newBlocks.length > 0, 'a comfortable task produced no blocks at all');
});

/* ── 4. THE POLICY BAG CANNOT SILENTLY EMPTY THE CALENDAR ───────────────── */
console.log('\n=== 4. a partial policy bag is not a zero-capacity calendar ===');

const capacityOf = (bag) => {
  const vec = buildCapacityVector(lecturesFrom(ANCHOR, 5), ANCHOR, 5, bag);
  let minutes = 0;
  for (const day of vec) for (const iv of (day.freeIntervals || [])) minutes += iv.durationMin;
  return minutes;
};

check('an empty {} bag yields the same capacity as SE_DEFAULTS', () => {
  const full = capacityOf(SE_DEFAULTS), empty = capacityOf({});
  assert.ok(full > 0, 'the reference bag itself produced no capacity, so this test proves nothing');
  assert.strictEqual(empty, full, `SE_DEFAULTS gave ${full} min, an empty bag gave ${empty} min`);
});

check('an explicit undefined does not clobber a default', () => {
  assert.strictEqual(_mergePolicies({ MIN_USABLE_CHUNK_MIN: undefined }).MIN_USABLE_CHUNK_MIN, 40);
});

check('an explicit 0 survives the merge (a stored 0 is a decision)', () => {
  assert.strictEqual(_mergePolicies({ MAX_CHUNKS_PER_DAY: 0 }).MAX_CHUNKS_PER_DAY, 0);
});

check('every field the capacity builder reads resolves on an empty bag', () => {
  const merged = _mergePolicies({});
  const keys = ['MIN_USABLE_CHUNK_MIN', 'BASELINE_CHUNKS_PER_DAY', 'MAX_CHUNKS_PER_DAY',
    'CHUNK_DURATION_MIN', 'PLANNING_HORIZON_DAYS', 'EXAM_FAR_HORIZON_DAYS',
    'EXAM_CRUNCH_HORIZON_DAYS', 'EXAM_TAPER_HOURS', 'EXAM_TAPER_MAX_CHUNKS',
    'EXAM_QUIET_BUFFER_MIN', 'ANCHOR_DEDUCTION_MIN_PER_LECTURE'];
  const missing = keys.filter((k) => merged[k] === undefined || merged[k] === null);
  assert.strictEqual(missing.length, 0, `undefined on an empty bag: ${missing.join(', ')}`);
});

/* ── 5. CONVERGENCE -- THE CLASS THE ORIGINAL BUG CAME FROM ─────────────── */
console.log('\n=== 5. the scheduler is a fixed point of itself ===');

function fixedPointRun() {
  const vec = buildCapacityVector(lecturesFrom(ANCHOR, 8), ANCHOR, 8, SE_DEFAULTS);
  const task = { id: 't1', title: 'Matris Assignment 3', course: 'Matris', kind: 'assignment',
                 estHours: 10, dueAtMs: ANCHOR + 6 * DAY, completedChunks: 0 };
  const run = (tasks, blocks) => computeSchedule({
    nowMs: ANCHOR, tasks, existingBlocks: blocks,
    calendarEvents: blocks.map((b) => ({ id: b.id, startMs: b.startMs, endMs: b.endMs,
      isStudyBlock: true, lastUpdatedMs: b.lastKnownUpdated })),
    capacityVector: vec, policies: SE_DEFAULTS, materializationHorizonMs: ANCHOR + 72 * HOUR
  });

  const first = run([task], []);
  const live = first.newBlocks.map((b, i) => Object.assign({}, b, { id: 'b' + i, locked: false, lastKnownUpdated: 0 }));
  const second = run([task], live.map((b) => Object.assign({}, b)));
  const third = run([task], live.map((b) => Object.assign({}, b)));
  return { first, second, third };
}

check('re-running on its own output changes nothing', () => {
  const { second } = fixedPointRun();
  assert.strictEqual(second.deletions.length, 0, `${second.deletions.length} block(s) deleted on a no-op run`);
  assert.strictEqual(second.newBlocks.length, 0, `${second.newBlocks.length} block(s) re-created on a no-op run`);
});

check('the same input twice gives the same answer', () => {
  const { second, third } = fixedPointRun();
  const shape = (r) => JSON.stringify({
    d: r.deletions.length, n: r.newBlocks.map((b) => b.startMs).sort()
  });
  assert.strictEqual(shape(second), shape(third), 'two identical runs disagreed');
});

check('a first run on an empty calendar actually places something', () => {
  const { first } = fixedPointRun();
  assert.ok(first.newBlocks.length > 0,
    'the fixed-point assertions above would pass trivially if nothing was ever placed');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
