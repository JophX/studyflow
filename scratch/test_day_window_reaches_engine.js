/* ============================================================
   THE DAY WINDOW HAS TWO READERS, AND THEY MUST GIVE ONE ANSWER
   ============================================================
   Four registry knobs say when study MAY go:

       daytime_start        "Weekday day starts"     def 08:00
       weekend_start        "Weekend starts"         def 12:00
       daytime_end          "Preferred day ends"     def 17:00
       evening_triage_cap   "Absolute latest end"    def 22:00

   Two shipped functions answer "which minutes of this day are available":

       module4_whitespace.js:getFreeIntervalsForDay   — the module4 converter,
         the slot picker and the debt catch-up all draw from it
       scheduling_engine.js:buildCapacityVector       — the capacity vector the
         whole block placer, the burn rates, the deficit telemetry and the
         crunch/infeasible labels are computed from

   `getFreeIntervalsForDay` resolved all four through `resolveBoundaryParam` and
   clamped the result to the waking window. `buildCapacityVector` carried its
   own answer instead:

       var startHour = isWeekend ? 12 : 8;   // Weekend sleep protection
       var endHour = 17;                     // Default daytime end

   Three literals with comments naming the settings they stood in for. Measured
   with `scratch/_probe_day_window_reaches_engine.js`, before the fix:

       daytime_end  = '21:00'   module4 21:00   engine 17:00
       weekend_start= '09:00'   module4 09:00   engine 12:00
       sleep_end    = '09:00'   module4 clamps to 09:00
                                engine still offered 60 min INSIDE the sleep window

   The same probe measured the safety property FIRST — the three literals equal
   the registry defaults, 0/3 drift — which is what makes reading the registry
   behaviour-identical for every user who changed nothing, and is why this fix
   moves no existing plan. (That equality is separately guarded by section 1 of
   `test_settings_reach_readers.js`.)

   WHY THIS SUITE EXISTS SEPARATELY

   `test_settings_reach_readers.js` section 2 already drives the module4 reader
   for these three knobs. Its subject is "the setting reaches reader A". This
   suite's subject is "reader B reaches it too, and A and B agree" — which is
   the half a single-reader test cannot see, and the half this codebase has paid
   for repeatedly (see the CHUNK_DURATION_MIN family: two correct resolvers, one
   stale copy, every individual file internally consistent).

   A THIRD SITE, FOUND BY THE SAME MEASUREMENT

   The clamp raises the day start to `wakeMin / 60`, which with the shipped
   07:20 wake is 7.3333 — and `new Date(y, m, d, h, 0, 0)` runs the hour through
   ToIntegerOrInfinity, so 7.3333 became 7. `getFreeIntervalsForDay` and
   `splitDayIntoAnchorPartitions` both built their window that way, so with
   `daytime_start` at 07:00 and the default wake they offered their first study
   slot at **07:00 — twenty minutes inside the sleep window**, which is the one
   promise this codebase treats as absolute. Both now build the window from
   minutes. Section 3 guards it.

   HOW THE HARNESS WORKS

   Same seam as `test_settings_reach_readers.js`: the real files run together in
   ONE `vm` context, because Apps Script runs all files in one global scope and
   `require` gives each its own. A `require`-based harness cannot see this bug —
   `resolveBoundaryParam` would be undefined in the engine's scope and every
   reader would quietly take its compiled fallback, which is a green run for a
   live defect.

   Every day handed to the VM is a NUMBER of milliseconds, never a host-realm
   `Date`: a Date built outside a context is not `instanceof Date` inside it,
   and a reader that guarded on that would take a path the test never intended.
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

/* ONE property bag, reached two ways: the VM contexts read it through the stub
   in their own sandbox, and anything `require`d reads it through
   `global.PropertiesService`. Both close over this same object. */
let store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {}, warn: () => {}, error: () => {} };

function gasScope(files) {
  store = {};
  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    PropertiesService: global.PropertiesService,
    Logger: global.Logger,
    Utilities: {
      formatDate: (d) => new Date(d).toISOString().slice(0, 10),
      sleep: () => {},
      getUuid: () => 'uuid',
      newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
    },
    Session: {
      getScriptTimeZone: () => 'Europe/Stockholm',
      getScriptTimezone: () => 'Europe/Stockholm',
      getActiveUser: () => null
    },
    CalendarApp: { getDefaultCalendar: () => null },
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean,
    parseInt, parseFloat, isNaN, isFinite, Error, Promise
  };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox;
}

/* `slots.js` first for `getBusyWindows`, which `getFreeIntervalsForDay` calls;
   `rules.js` before the two readers that resolve against it. */
const ENGINE_FILES = ['slots.js', 'assignment_state.js', 'rules.js',
                      'module4_whitespace.js', 'scheduling_engine.js', 'placement.js'];

/** What the user does in the settings screen: some knobs get stored. */
function save(ctx, obj) {
  store['SYSTEM_POLICIES'] = JSON.stringify(obj);
  /* The write is direct, so it has to invalidate the same cache the real door
     would, or every section answers with the first section's settings. */
  vm.runInContext('invalidatePolicyCache()', ctx);
}
/** What the app reports back to the screen. */
const reported = (ctx, key) => vm.runInContext('getSystemPolicies()', ctx)[key];

const minsOfDay = (d) => d.getHours() * 60 + d.getMinutes();
const DAY = (y, m, d) => new Date(y, m, d, 0, 0, 0);
/* 2026-09-17 is a Thursday and 2026-09-20 a Sunday. Each section that depends
   on that prints the getDay() it actually got, so no assertion rests on it. */
const WEEKDAY = DAY(2026, 8, 17);
const WEEKEND = DAY(2026, 8, 20);
/* The same Thursday, one week on. Section 6 needs a day that is NOT today:
   `splitDayIntoAnchorPartitions` clamps its day start up to `now + lead time`
   when the target day is today, so on today the clamp moves the window past the
   wake time by itself and the assertion passes without ever reaching the line
   it names. Measured 2026-09-17: section 6 read `ok` against a tree that opened
   the day at 07:00 with a 07:20 wake, and FAILed the moment the fixture stopped
   being today. A guard whose verdict depends on the hour it is run at is not a
   guard, so the fixture is fixed rather than the clock. */
const WEEKDAY_NOT_TODAY = DAY(2026, 8, 24);

/** What `buildCapacityVector` says about one day. */
function engineDay(ctx, day) {
  ctx.__dayMs = day.getTime();
  return JSON.parse(vm.runInContext(`(function () {
    var cv = buildCapacityVector([], __dayMs, 1, getSystemPolicies());
    var d0 = cv[0];
    var fi = d0.freeIntervals || [];
    var sum = 0;
    for (var i = 0; i < fi.length; i++) sum += fi[i].durationMin;
    return JSON.stringify({
      isWeekend: d0.isWeekend,
      weekday: new Date(d0.dayMs).getDay(),
      noWindow: !!d0.noWindow,
      freeCount: fi.length,
      firstStart: fi.length ? fi[0].startMs : null,
      lastEnd: fi.length ? fi[fi.length - 1].endMs : null,
      intervalSumMin: sum,
      totalWhitespaceMin: d0.totalWhitespaceMin,
      anchorDeductionMin: d0.anchorDeductionMin,
      effectiveCapacityMin: d0.effectiveCapacityMin
    });
  })()`, ctx));
}

/** What `getFreeIntervalsForDay` says about the same day. */
function module4Day(ctx, day, opts) {
  ctx.__dayMs = day.getTime();
  ctx.__opts = opts || {};
  return JSON.parse(vm.runInContext(`(function () {
    /* An empty calendar, so the entire window is ONE free interval and its
       endpoints ARE the window — which is what makes the two readers
       comparable without a fixture that could itself be wrong. */
    var cal = { getEvents: function () { return []; } };
    var fi = getFreeIntervalsForDay(cal, new Date(__dayMs), __opts) || [];
    return JSON.stringify({
      freeCount: fi.length,
      firstStartMin: fi.length ? (fi[0].start.getHours() * 60 + fi[0].start.getMinutes()) : null,
      lastEndMin: fi.length ? (fi[fi.length - 1].end.getHours() * 60 + fi[fi.length - 1].end.getMinutes()) : null
    });
  })()`, ctx));
}

/** What `splitDayIntoAnchorPartitions` says — the third reader of the same window. */
function slotsDay(ctx, day) {
  ctx.__dayMs = day.getTime();
  return JSON.parse(vm.runInContext(`(function () {
    var cal = { getEvents: function () { return []; } };
    var parts = splitDayIntoAnchorPartitions(cal, new Date(__dayMs), {}) || [];
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i] || !parts[i].start) continue;
      out.push({
        startMin: parts[i].start.getHours() * 60 + parts[i].start.getMinutes(),
        endMin: parts[i].end.getHours() * 60 + parts[i].end.getMinutes()
      });
    }
    return JSON.stringify({ count: parts.length, parts: out });
  })()`, ctx));
}

/** The engine's window for a day, as minutes since local midnight. */
function engineWindowMin(ctx, day) {
  const e = engineDay(ctx, day);
  return {
    startMin: e.firstStart === null ? null : minsOfDay(new Date(e.firstStart)),
    endMin: e.lastEnd === null ? null : minsOfDay(new Date(e.lastEnd)),
    raw: e
  };
}

const clock = (min) => Math.floor(min / 60) + ':' + ('0' + (min % 60)).slice(-2);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log('  ok   ' + label); }
  catch (e) { failed++; console.log('  FAIL ' + label + '\n         ' + e.message); }
}

console.log('THE DAY WINDOW REACHES THE SCHEDULING ENGINE\n');

/* ══════════════════════════════════════════════════════════════════════════
   1. With nothing set, the engine's window IS the resolved knob.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('1. With nothing set, the engine\'s window is the resolved default');

check('a weekday window runs from "Weekday day starts" to "Preferred day ends"', () => {
  const ctx = gasScope(ENGINE_FILES);
  const w = engineWindowMin(ctx, WEEKDAY);
  const start = reported(ctx, 'DAYTIME_START_HOUR') * 60;
  const end = reported(ctx, 'DAYTIME_END_HOUR') * 60;
  assert.strictEqual(w.startMin, start,
    'the engine starts the weekday at ' + clock(w.startMin) + ' while "Weekday day starts" '
    + 'resolves to ' + clock(start));
  assert.strictEqual(w.endMin, end,
    'the engine ends the weekday at ' + clock(w.endMin) + ' while "Preferred day ends" '
    + 'resolves to ' + clock(end));
});

check('a weekend window starts at "Weekend starts", not at a literal', () => {
  const ctx = gasScope(ENGINE_FILES);
  const e = engineDay(ctx, WEEKEND);
  assert.strictEqual(e.weekday, 0, 'fixture: the probe day is not a Sunday (getDay=' + e.weekday + ')');
  assert.strictEqual(e.isWeekend, true, 'fixture: the engine does not read the day as a weekend');
  const w = engineWindowMin(ctx, WEEKEND);
  const start = reported(ctx, 'WEEKEND_START_HOUR') * 60;
  assert.strictEqual(w.startMin, start,
    'the engine starts the weekend at ' + clock(w.startMin) + ' while "Weekend starts" '
    + 'resolves to ' + clock(start));
});

check('the two readers agree with nothing set, on both a weekday and a weekend', () => {
  const ctx = gasScope(ENGINE_FILES);
  for (const day of [WEEKDAY, WEEKEND]) {
    const w = engineWindowMin(ctx, day);
    const m = module4Day(ctx, day);
    assert.strictEqual(w.startMin, m.firstStartMin,
      'on ' + day.toDateString() + ' the engine begins at ' + clock(w.startMin)
      + ' and getFreeIntervalsForDay at ' + clock(m.firstStartMin));
    assert.strictEqual(w.endMin, m.lastEndMin,
      'on ' + day.toDateString() + ' the engine ends at ' + clock(w.endMin)
      + ' and getFreeIntervalsForDay at ' + clock(m.lastEndMin));
  }
});

/* ══════════════════════════════════════════════════════════════════════════
   2. Each knob moves the engine, and both readers move together.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n2. A knob the user moves moves the ENGINE, and the readers then agree');

check('"Preferred day ends" = 21:00 moves the engine\'s last minute to 21:00', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_end: '21:00' });
  assert.strictEqual(reported(ctx, 'DAYTIME_END_HOUR'), 21, 'precondition: stored and resolved as 21');

  const w = engineWindowMin(ctx, WEEKDAY);
  assert.strictEqual(w.endMin, 21 * 60,
    'the user set the day to end at 21:00 and the capacity vector still ends it at '
    + clock(w.endMin) + '. Every burn rate, deficit figure and crunch/infeasible label is '
    + 'computed from this vector, so four hours of the day the user asked for are invisible '
    + 'to the planner.');

  const m = module4Day(ctx, WEEKDAY);
  assert.strictEqual(m.lastEndMin, w.endMin,
    'the two readers disagree about where the day ends: getFreeIntervalsForDay says '
    + clock(m.lastEndMin) + ', the capacity vector says ' + clock(w.endMin));
});

check('"Weekday day starts" = 09:30 moves the engine\'s first minute to 09:30', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_start: '09:30' });
  assert.strictEqual(reported(ctx, 'DAYTIME_START_HOUR'), 9.5, 'precondition: stored and resolved as 09:30');

  /* A half hour on purpose: it is the case a reader that treats the value as a
     whole hour gets wrong, and the case that made the clamp's `Date`
     construction drop the minutes. */
  const w = engineWindowMin(ctx, WEEKDAY);
  assert.strictEqual(w.startMin, 9 * 60 + 30,
    'the user set the day to start at 09:30 and the capacity vector still starts it at '
    + clock(w.startMin));

  const m = module4Day(ctx, WEEKDAY);
  assert.strictEqual(m.firstStartMin, w.startMin,
    'the two readers disagree about when the day starts: getFreeIntervalsForDay says '
    + clock(m.firstStartMin) + ', the capacity vector says ' + clock(w.startMin));
});

check('"Weekend starts" = 09:00 moves the engine on a weekend only', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { weekend_start: '09:00' });
  assert.strictEqual(reported(ctx, 'WEEKEND_START_HOUR'), 9, 'precondition: stored and resolved as 09');

  const wk = engineWindowMin(ctx, WEEKEND);
  assert.strictEqual(wk.startMin, 9 * 60,
    'the user set the weekend to start at 09:00 and the capacity vector still starts it at '
    + clock(wk.startMin) + ' — three weekend hours the plan cannot see');

  const wd = engineWindowMin(ctx, WEEKDAY);
  const start = reported(ctx, 'DAYTIME_START_HOUR') * 60;
  assert.strictEqual(wd.startMin, start,
    'the weekend knob moved the WEEKDAY too: the weekday now starts at ' + clock(wd.startMin)
    + ' instead of ' + clock(start));

  const m = module4Day(ctx, WEEKEND);
  assert.strictEqual(m.firstStartMin, wk.startMin,
    'the two readers disagree about the weekend: getFreeIntervalsForDay says '
    + clock(m.firstStartMin) + ', the capacity vector says ' + clock(wk.startMin));
});

/* ══════════════════════════════════════════════════════════════════════════
   3. The promise: study is never offered inside the sleep window.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n3. The day window may narrow the waking hours, never widen them');

check('a wake time of 09:00 with the day still set to start at 08:00 clamps to 09:00', () => {
  const ctx = gasScope(ENGINE_FILES);
  /* Written straight to storage rather than through the settings door: the door
     validates each day-window key against the sleep window as a SET, so it would
     refuse a day start already inside it — and the reader is precisely the
     backstop for values that got there another way. */
  save(ctx, { sleep_end: '09:00' });

  const wake = reported(ctx, 'SLEEP_END_HOUR') * 60 + reported(ctx, 'SLEEP_END_MIN');
  assert.strictEqual(wake, 9 * 60, 'fixture: the wake time did not resolve to 09:00');
  assert.strictEqual(reported(ctx, 'DAYTIME_START_HOUR'), 8,
    'precondition: an untouched "Weekday day starts" resolves to 08:00, inside the 09:00 wake');

  const w = engineWindowMin(ctx, WEEKDAY);
  assert.ok(w.startMin >= wake,
    'the wake time is 09:00 and the capacity vector begins the day at ' + clock(w.startMin)
    + ' — study capacity inside the sleep window. The day window narrows the waking hours and '
    + 'never widens them.');

  const m = module4Day(ctx, WEEKDAY);
  assert.ok(m.firstStartMin >= wake,
    'getFreeIntervalsForDay begins the day at ' + clock(m.firstStartMin) + ', inside the 09:00 wake');
});

check('a stored day start of 07:00 against the 07:20 wake lands on 07:20, not 07:00', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_start: '07:00' });

  const wake = reported(ctx, 'SLEEP_END_HOUR') * 60 + reported(ctx, 'SLEEP_END_MIN');
  assert.strictEqual(wake, 7 * 60 + 20, 'fixture: the shipped wake is expected to be 07:20');
  assert.strictEqual(reported(ctx, 'DAYTIME_START_HOUR'), 7,
    'precondition: the stored day start resolves to 07:00, inside the sleep window');

  /* wakeMin / 60 is 7.3333. A window built as `new Date(y, m, d, 7.3333, 0, 0)`
     runs the hour through ToIntegerOrInfinity and lands at 07:00 — the clamp
     gives back the twenty minutes it just took away. */
  const m = module4Day(ctx, WEEKDAY);
  assert.ok(m.firstStartMin >= wake,
    'getFreeIntervalsForDay begins the day at ' + clock(m.firstStartMin) + ' while the wake time '
    + 'is 07:20 — the clamp is landing on a truncated hour and handing back '
    + (wake - m.firstStartMin) + ' minute(s) of the sleep window');

  const w = engineWindowMin(ctx, WEEKDAY);
  assert.ok(w.startMin >= wake,
    'the capacity vector begins the day at ' + clock(w.startMin) + ', inside the 07:20 wake time');

  assert.strictEqual(m.firstStartMin, w.startMin,
    'the two readers disagree about the clamped start: getFreeIntervalsForDay says '
    + clock(m.firstStartMin) + ', the capacity vector says ' + clock(w.startMin));
});

check('no free interval ever begins inside the sleep window, across a sweep of day starts', () => {
  const ctx = gasScope(ENGINE_FILES);
  const wake = 7 * 60 + 20;
  const offenders = [];
  for (const savedStart of ['05:00', '06:00', '07:00', '07:20', '07:30', '08:00', '23:00']) {
    save(ctx, { daytime_start: savedStart });
    const w = engineWindowMin(ctx, WEEKDAY);
    if (w.startMin !== null && w.startMin < wake) {
      offenders.push(savedStart + ' -> the capacity vector opens at ' + clock(w.startMin));
    }
    const m = module4Day(ctx, WEEKDAY);
    if (m.firstStartMin !== null && m.firstStartMin < wake) {
      offenders.push(savedStart + ' -> getFreeIntervalsForDay opens at ' + clock(m.firstStartMin));
    }
  }
  assert.deepStrictEqual(offenders, [],
    'a stored day start inside the sleep window produced study capacity inside it. The reader is '
    + 'the backstop that makes the promise hold for values already on disk:\n         '
    + offenders.join('\n         '));
});

/* ══════════════════════════════════════════════════════════════════════════
   4. Two day-window knobs that contradict each other.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n4. A weekend start after the day end reports no window, and invents nothing');

check('"Weekend starts" 12:00 with "Preferred day ends" 10:00 leaves the weekend empty', () => {
  /* Both values are legal alone — each is outside the sleep window, which is
     the only rule `validateWakeWindowConsistency` applies, and it never compares
     the day-window keys against each other. So this pair is storable. While the
     engine used the literals 12 and 17 it could not matter; read through the
     registry it is a window whose end precedes its start. */
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { weekend_start: '12:00', daytime_end: '10:00' });
  assert.strictEqual(reported(ctx, 'WEEKEND_START_HOUR'), 12, 'precondition: the weekend start is stored');
  assert.strictEqual(reported(ctx, 'DAYTIME_END_HOUR'), 10, 'precondition: the day end is stored');

  const e = engineDay(ctx, WEEKEND);
  assert.strictEqual(e.noWindow, true,
    'the weekend window is 12:00 to 10:00 and the capacity vector did not report it as having no '
    + 'window (freeCount=' + e.freeCount + ', totalWhitespaceMin=' + e.totalWhitespaceMin + ')');
  assert.strictEqual(e.totalWhitespaceMin, 0,
    'a window that ends before it starts reported ' + e.totalWhitespaceMin + ' minutes of capacity');
  assert.strictEqual(e.effectiveCapacityMin, 0,
    'and ' + e.effectiveCapacityMin + ' minutes of effective capacity');
  assert.strictEqual(e.freeCount, 0, 'and ' + e.freeCount + ' free interval(s)');

  /* The weekday is untouched by a weekend-only contradiction and must stay useful. */
  const wd = engineDay(ctx, WEEKDAY);
  assert.strictEqual(wd.noWindow, false, 'the weekday was affected by a weekend-only contradiction');
  assert.ok(wd.totalWhitespaceMin > 0, 'the weekday lost its capacity too');
});

check('and the same pair does not produce a negative or non-finite fortnight', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { weekend_start: '12:00', daytime_end: '10:00' });
  ctx.__dayMs = WEEKDAY.getTime();
  const days = vm.runInContext('buildCapacityVector([], __dayMs, 14, getSystemPolicies())', ctx);
  assert.strictEqual(days.length, 14, 'the vector did not return a fortnight');
  for (const d of days) {
    assert.ok(d.totalWhitespaceMin >= 0, 'a day reported negative capacity: ' + d.totalWhitespaceMin);
    assert.ok(d.effectiveCapacityMin >= 0, 'a day reported negative effective capacity');
    assert.strictEqual(typeof d.effectiveCapacityMin, 'number', 'effectiveCapacityMin is not a number');
  }
});

/* ══════════════════════════════════════════════════════════════════════════
   5. The arithmetic that feeds the burn rates is honest.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n5. The capacity arithmetic adds up, whatever the window is');

check('totalWhitespaceMin is the sum of the intervals, and the deduction is subtracted once', () => {
  const ctx = gasScope(ENGINE_FILES);
  const bad = [];
  for (const bag of [{}, { daytime_end: '21:00' }, { daytime_start: '09:30' },
                     { weekend_start: '09:00' }, { min_usable_chunk: 200 }]) {
    save(ctx, bag);
    for (const day of [WEEKDAY, WEEKEND]) {
      const e = engineDay(ctx, day);
      if (e.intervalSumMin !== e.totalWhitespaceMin) {
        bad.push(JSON.stringify(bag) + ' ' + day.toDateString() + ': the intervals sum to '
          + e.intervalSumMin + ' but totalWhitespaceMin is ' + e.totalWhitespaceMin);
      }
      const expected = Math.max(0, e.totalWhitespaceMin - e.anchorDeductionMin);
      if (e.effectiveCapacityMin !== expected) {
        bad.push(JSON.stringify(bag) + ' ' + day.toDateString() + ': effectiveCapacityMin is '
          + e.effectiveCapacityMin + ', expected ' + expected);
      }
    }
  }
  assert.deepStrictEqual(bad, [], 'the capacity vector does not add up:\n         ' + bad.join('\n         '));
});

check('every reported interval lies inside the window the knobs describe', () => {
  const ctx = gasScope(ENGINE_FILES);
  const bad = [];
  for (const bag of [{ daytime_end: '21:00' }, { daytime_start: '09:30' }, { weekend_start: '09:00' }]) {
    save(ctx, bag);
    for (const day of [WEEKDAY, WEEKEND]) {
      const dow = day.getDay();
      const startMin = reported(ctx, dow === 0 || dow === 6
        ? 'WEEKEND_START_HOUR' : 'DAYTIME_START_HOUR') * 60;
      const endMin = reported(ctx, 'DAYTIME_END_HOUR') * 60;
      const e = engineDay(ctx, day);
      if (e.noWindow) continue;
      if (e.firstStart !== null && minsOfDay(new Date(e.firstStart)) < startMin) {
        bad.push(JSON.stringify(bag) + ' ' + day.toDateString() + ': an interval starts at '
          + clock(minsOfDay(new Date(e.firstStart))) + ', before the window opens at ' + clock(startMin));
      }
      if (e.lastEnd !== null && minsOfDay(new Date(e.lastEnd)) > endMin) {
        bad.push(JSON.stringify(bag) + ' ' + day.toDateString() + ': an interval ends at '
          + clock(minsOfDay(new Date(e.lastEnd))) + ', after the window closes at ' + clock(endMin));
      }
    }
  }
  assert.deepStrictEqual(bad, [], 'intervals escaped the window:\n         ' + bad.join('\n         '));
});

/* ══════════════════════════════════════════════════════════════════════════
   6. The third reader of the same window.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n6. The anchor-partition reader honours the same window');

check('splitDayIntoAnchorPartitions does not open the day inside the sleep window', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_start: '07:00' });   // inside the 07:20 wake, stored directly
  const wake = reported(ctx, 'SLEEP_END_HOUR') * 60 + reported(ctx, 'SLEEP_END_MIN');
  assert.strictEqual(wake, 7 * 60 + 20, 'fixture: the shipped wake is expected to be 07:20');
  /* Both halves of the fixture are asserted, because either one failing makes
     this check silently vacuous rather than red: a weekend day would read the
     other start knob, and today would be clamped to `now` before the window is
     ever built. */
  const dow = WEEKDAY_NOT_TODAY.getDay();
  assert.ok(dow !== 0 && dow !== 6, 'fixture: the day must be a weekday, got getDay()=' + dow);
  assert.notStrictEqual(WEEKDAY_NOT_TODAY.toDateString(), new Date().toDateString(),
    'fixture: the day must not be today, or the `now` clamp answers for the line under test');

  const s = slotsDay(ctx, WEEKDAY_NOT_TODAY);
  const early = s.parts.filter((p) => p.startMin < wake);
  assert.deepStrictEqual(early, [],
    'splitDayIntoAnchorPartitions opened the day at ' + (early[0] ? clock(early[0].startMin) : '?')
    + ' with a 07:20 wake time. It builds its window the way getFreeIntervalsForDay did, so it '
    + 'truncates a fractional wake hour the same way.');
});

/* ══════════════════════════════════════════════════════════════════════════
   7. The evening cap is a DIFFERENT window and must not be spent as ordinary
      capacity.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n7. The evening cap is not silently spent as ordinary capacity');

check('raising "Absolute latest end" alone does not extend the capacity vector', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { evening_triage_cap: '23:00' });
  assert.strictEqual(reported(ctx, 'EVENING_END_HOUR'), 23, 'precondition: the cap is stored as 23:00');
  const w = engineWindowMin(ctx, WEEKDAY);
  const end = reported(ctx, 'DAYTIME_END_HOUR') * 60;
  assert.strictEqual(w.endMin, end,
    'the ordinary day window ran to ' + clock(w.endMin) + ' — the evening cap is the triage '
    + 'extension `getFreeIntervalsForDay` only honours when a caller asks for it (`allowEvening`), '
    + 'and a capacity vector is computed before anything has been triaged. Spending it here would '
    + 'promise hours the placer will not use.');
});

check('and the evening cap still extends the module4 reader when it IS asked for', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { evening_triage_cap: '23:00' });
  const withEvening = module4Day(ctx, WEEKDAY, { allowEvening: true });
  const without = module4Day(ctx, WEEKDAY, {});
  assert.strictEqual(withEvening.lastEndMin, 23 * 60,
    'the cap was raised to 23:00 and getFreeIntervalsForDay with allowEvening ends the day at '
    + clock(withEvening.lastEndMin));
  assert.strictEqual(without.lastEndMin, reported(ctx, 'DAYTIME_END_HOUR') * 60,
    'and without allowEvening it must still stop at "Preferred day ends", but it ended at '
    + clock(without.lastEndMin));
});

/* ══════════════════════════════════════════════════════════════════════════
   8. An 'hour' knob keeps the minutes its control offers it.

   `_paramControl` gives every `type:'hour'` row the `time` control, which
   webapp.html renders as `<input type="time">` with no `step` — minute
   granularity. `handleSaveSystemSettings` accepted '09:30' and stored it. And
   `_coerceHour` dropped the minutes:

       var h = parseInt(raw.split(':')[0], 10);
       return isNaN(h) ? def : h;

   so the engine got 9. The screen offered 09:30, the app said saved, and the
   plan started at 09:00 — the failure this codebase keeps paying for, on six
   knobs the user asked to control from the app.

   Nothing had ever worked at a fractional hour, so the change takes nothing
   away; what it must not do is MOVE anything. Section 8b is that promise, and
   it is the reason the five readers were fixed in the same pass: making the
   reader keep the minutes while a window builder still truncated them would
   only move the silent drop one layer down.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n8. An hour knob keeps the minutes its control offers it');

check('a stored 09:30 resolves to 9.5, not 9', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_start: '09:30' });
  assert.strictEqual(reported(ctx, 'DAYTIME_START_HOUR'), 9.5,
    '"Weekday day starts" was set to 09:30 and resolves to '
    + reported(ctx, 'DAYTIME_START_HOUR') + ' — the minutes the time picker offers are dropped '
    + 'between the door that accepted them and the engine that uses them');
});

check('and the engines day then starts at 09:30, in both readers', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_start: '09:30' });

  const w = engineWindowMin(ctx, WEEKDAY);
  assert.strictEqual(w.startMin, 9 * 60 + 30,
    'the capacity vector starts the day at ' + clock(w.startMin) + ' when 09:30 was stored');

  const m = module4Day(ctx, WEEKDAY);
  assert.strictEqual(m.firstStartMin, 9 * 60 + 30,
    'getFreeIntervalsForDay starts the day at ' + clock(m.firstStartMin)
    + ' when 09:30 was stored');
});

check('a fractional day END is honoured too', () => {
  const ctx = gasScope(ENGINE_FILES);
  save(ctx, { daytime_end: '21:30' });
  assert.strictEqual(reported(ctx, 'DAYTIME_END_HOUR'), 21.5, 'precondition: 21:30 resolves to 21.5');
  const w = engineWindowMin(ctx, WEEKDAY);
  const m = module4Day(ctx, WEEKDAY);
  assert.strictEqual(w.endMin, 21 * 60 + 30, 'the capacity vector ends the day at ' + clock(w.endMin));
  assert.strictEqual(m.lastEndMin, 21 * 60 + 30, 'getFreeIntervalsForDay ends it at ' + clock(m.lastEndMin));
});

check('_hourToClock formats a fractional hour as the clock time it means', () => {
  const ctx = gasScope(ENGINE_FILES);
  const got = vm.runInContext('JSON.stringify([_hourToClock(9.5), _hourToClock(21.25), _hourToClock(0)])', ctx);
  assert.deepStrictEqual(JSON.parse(got), ['09:30', '21:15', '00:00'],
    '_hourToClock is the formatter the settings screen and the debt message bind to, so a '
    + 'fractional hour printed as the whole hour below it is the same divergence the reader fix '
    + 'was for — one layer out');
});

check('8b. a whole hour is byte-identical to what the literals produced', () => {
  /* The safety property. Every one of the five readers now builds its window
     from minutes; for a whole hour that is the same instant, and `_coerceHour`
     of "HH:00" is the same number. So a user who has only ever picked a whole
     hour — which is every user, because a fractional one was discarded — sees
     nothing move. */
  const ctx = gasScope(ENGINE_FILES);
  const bad = [];
  const wholeHours = [0, 5, 6, 7, 8, 9, 12, 17, 21, 22, 23];
  for (const h of wholeHours) {
    const clockStr = ('0' + h).slice(-2) + ':00';
    const got = JSON.parse(vm.runInContext(
      'JSON.stringify([_coerceHour(' + JSON.stringify(clockStr) + ', 0), _hourToClock(' + h + ', "00:00")])', ctx));
    if (got[0] !== h) bad.push(clockStr + ' resolved to ' + got[0] + ' instead of ' + h);
    if (got[1] !== clockStr) bad.push('the hour ' + h + ' formatted as ' + got[1] + ' instead of ' + clockStr);
  }
  assert.deepStrictEqual(bad, [], 'a whole hour no longer means itself:\n         ' + bad.join('\n         '));

  /* And the windows agree with the pre-patch construction for a whole hour.
     `new Date(y, m, d, 8, 0, 0)` and `new Date(y, m, d, 0, 480, 0)` are the
     same instant, which is what the build-from-minutes change asserts. */
  const same = JSON.parse(vm.runInContext(`(function () {
    var out = [];
    for (var h = 0; h < 24; h++) {
      out.push(new Date(2026, 8, 17, h, 0, 0).getTime() === new Date(2026, 8, 17, 0, h * 60, 0).getTime());
    }
    return JSON.stringify(out);
  })()`, ctx));
  assert.ok(same.every(Boolean), 'the Date construction is not equivalent for hours '
    + same.map((v, i) => (v ? null : i)).filter((v) => v !== null).join(', '));
});

check('the day window still may not be widened by a fractional knob', () => {
  const ctx = gasScope(ENGINE_FILES);
  /* 09:10 wake, day start stored at the fractional 09:00+ — the clamp has to
     hold against a fractional start too, not only a whole one. */
  save(ctx, { sleep_end: '09:10', daytime_start: '05:00' });
  const wake = reported(ctx, 'SLEEP_END_HOUR') * 60 + reported(ctx, 'SLEEP_END_MIN');
  assert.strictEqual(wake, 9 * 60 + 10, 'fixture: the wake did not resolve to 09:10');
  const m = module4Day(ctx, WEEKDAY);
  assert.ok(m.firstStartMin >= wake,
    'getFreeIntervalsForDay opens the day at ' + clock(m.firstStartMin) + ' with a 09:10 wake');
  const w = engineWindowMin(ctx, WEEKDAY);
  assert.ok(w.startMin >= wake,
    'the capacity vector opens the day at ' + clock(w.startMin) + ' with a 09:10 wake');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
