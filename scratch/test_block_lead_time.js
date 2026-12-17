/* ============================================================
   NO BLOCK STARTS WITHIN THE LEAD TIME OF NOW -- AND ONLY TODAY
   ============================================================
   the spec §5 item 1: `now + 10 * 60000`
   was one of the literals routed to a registry row. The row is
   `BLOCK_LEAD_TIME_MIN`, and the point of a lead time is that a block starting
   three minutes from now is not a plan, it is a notification.

   WHY THIS SUITE EXISTS, and it is not a hypothetical. When debt placement moved
   into `scheduling_engine.js`, the debt loop that held its own reader of this row
   was deleted with it -- and the engine did not read it. For a while the tree
   had a settings screen offering `BLOCK_LEAD_TIME_MIN`, a registry row for it, a
   resolver call in `slots.js`, and no effect on any block the engine placed.
   Every existing guard passed: `test_settings_reach_readers` checks that a
   resolver is still CALLED somewhere, `test_advisor_gap5_knobs` checks that the
   literal is gone, and `_stage_pomodoro_knobs` checks that nobody re-declares a
   shadow pair. None of them asks whether the number changes a block.

   That is the same shape as the defect this repo keeps producing -- a value the
   screen accepts and the engine ignores -- so the guard is behavioural. It
   measures where the first block of the day actually lands.

   THE THREE-WAY MEASUREMENT. With an empty calendar and a 07:20 waking window,
   today's only free interval opens at 07:20, which is already in the past at
   09:00. So the first block's start is decided entirely by the floor:

     lead time 10  ->  09:10     (now + 10)
     lead time 45  ->  09:45     (now + 45)
     no clamp      ->  09:00     (the packer's own `max(start, now)`)

   One number moves, one number does not, and the third state is the defect.
   ============================================================ */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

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
global.Utilities = {
  formatDate: (d) => new Date(d).toISOString().slice(0, 10),
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };

/* A Thursday, which the suites in this repo print rather than assume. */
const NOW = new Date(2026, 8, 17, 9, 0, 0);

const FILES = ['rules.js', 'slots.js', 'module4_whitespace.js',
               'module4_capacity.js', 'assignment_state.js', 'scheduling_engine.js', 'placement.js'];

function gasScope() {
  store = {};
  const ctx = {
    console, PropertiesService: global.PropertiesService, Logger: global.Logger,
    Utilities: global.Utilities, Session: global.Session,
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean,
    parseInt, parseFloat, isNaN, isFinite, Error
  };
  vm.createContext(ctx);
  for (const f of FILES) {
    vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

/** What the user does in the settings screen. */
function save(ctx, obj) {
  store['SYSTEM_POLICIES'] = JSON.stringify(obj);
  vm.runInContext('invalidatePolicyCache()', ctx);
}

const EMPTY_CAL = { getEvents: () => [], getEventById: () => null };

/** A calendar with one committed event, so a whole day can be closed off. */
function busyCal(start, end) {
  const ev = {
    getId: () => 'busy', getTitle: () => 'Laboration', getDescription: () => '',
    isAllDayEvent: () => false,
    getStartTime: () => start, getEndTime: () => end
  };
  return {
    getEvents: (s, e) => (ev.getStartTime() < e && ev.getEndTime() > s ? [ev] : []),
    getEventById: () => null
  };
}

/**
 * Ask the engine where it would put `chunks` blocks, and report the start of
 * each one in minutes-from-midnight of its own day.
 *
 * `noClamp` stages the defect in-process: it swaps `_clampIntervalWindow` for a
 * pass-through, so the post-check still runs and the engine still refuses a
 * block past the deadline -- only the floor and the deadline stop being offered
 * to the packer. This is the same edit `_stage_catchup_anchor.py` makes to the
 * shipped file, used here to state the third state of the measurement without
 * writing to disk.
 */
function placements(ctx, opts) {
  ctx.__now = NOW.getTime();
  ctx.__saved = opts.saved || null;
  ctx.__dueMs = opts.dueMs;
  ctx.__chunks = opts.chunks;
  ctx.__cap = opts.maxDailyChunks || 4;
  ctx.__noClamp = !!opts.noClamp;
  return JSON.parse(vm.runInContext(`(function () {
    if (__noClamp) {
      _clampIntervalWindow = function (iv) { return iv; };
    }
    var policies = getSystemPolicies();
    var cap = buildCapacityVectorForCalendar(__CAL, __now, 3, policies);
    var task = {
      id: 'lead', course: 'Matris', title: 'Deep Work', kind: 'assignment',
      dueAtMs: __dueMs, estHours: __chunks, totalChunks: __chunks,
      remainingChunks: __chunks, completedChunks: 0, maxDailyChunks: __cap
    };
    var plan = computeSchedule({
      nowMs: __now,
      materializationHorizonMs: __now + 3 * 86400000,
      capacityVector: cap.capacityVector || [],
      tasks: [task],
      existingBlocks: [],
      calendarEvents: cap.calendarEvents || [],
      policies: policies
    });
    var out = (plan.newBlocks || []).map(function (b) {
      var d = new Date(b.startMs);
      return {
        day: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
        minOfDay: d.getHours() * 60 + d.getMinutes(),
        startMs: b.startMs
      };
    });
    /* Tomorrow's own window opens where the capacity builder says it does, which
       is the number section 3 compares against -- read here, not typed. */
    var tomorrowStart = null;
    for (var i = 0; i < cap.capacityVector.length; i++) {
      var day = cap.capacityVector[i];
      if (day.dayMs > __now && day.freeIntervals && day.freeIntervals.length) {
        tomorrowStart = day.freeIntervals[0].startMs;
        break;
      }
    }
    return JSON.stringify({ blocks: out, tomorrowStart: tomorrowStart });
  })()`.replace(/__CAL/g, '__cal'), Object.assign(ctx, { __cal: opts.cal || EMPTY_CAL })));
}

/** Today's midnight, so a block's day can be compared without a timezone. */
const TODAY_MS = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate()).getTime();
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log('  ok  ' + label); }
  catch (e) { failed++; console.log('  FAIL ' + label + '\n       ' + e.message); }
}

console.log('THE LEAD TIME REACHES THE ENGINE, AND ONLY TO TODAY\n');

/* ══════════════════════════════════════════════════════════════════════════
   1. The row is in force at its default.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('1. At the default, today\'s first block waits out the lead time');

const DEFAULT_LEAD = 10;

check('the registry default is the literal the debt loop used to hold', () => {
  const ctx = gasScope();
  const row = vm.runInContext('PARAM_REGISTRY', ctx).filter((r) => r.key === 'BLOCK_LEAD_TIME_MIN')[0];
  assert.ok(row, 'BLOCK_LEAD_TIME_MIN is not in PARAM_REGISTRY at all');
  assert.strictEqual(row.def, DEFAULT_LEAD,
    'the default is ' + row.def + ', not the ' + DEFAULT_LEAD + ' the debt loop held, so anyone who '
    + 'changed nothing now schedules differently');
});

check('no block today starts before now + the lead time', () => {
  const ctx = gasScope();
  const nowMin = NOW.getHours() * 60 + NOW.getMinutes();
  const { blocks } = placements(ctx, { dueMs: TODAY_MS + 36 * 3600000, chunks: 2 });
  const today = blocks.filter((b) => b.day === TODAY_MS);
  assert.ok(today.length > 0,
    'nothing was placed today at all, so this section would pass for the wrong reason');
  for (const b of today) {
    assert.ok(b.minOfDay >= nowMin + DEFAULT_LEAD,
      'a block starts at ' + hhmm(b.minOfDay) + ', inside the ' + DEFAULT_LEAD
      + '-minute lead time from ' + hhmm(nowMin));
  }
});

/* The measurement the suite is built on, printed rather than asserted, so a
   failure above can be read against the numbers it came from. */
check('and the first one lands exactly on the boundary, not later', () => {
  const ctx = gasScope();
  const nowMin = NOW.getHours() * 60 + NOW.getMinutes();
  const { blocks } = placements(ctx, { dueMs: TODAY_MS + 36 * 3600000, chunks: 2 });
  const first = blocks.filter((b) => b.day === TODAY_MS)[0];
  assert.strictEqual(first.minOfDay, nowMin + DEFAULT_LEAD,
    'expected the first block at ' + hhmm(nowMin + DEFAULT_LEAD) + ', got ' + hhmm(first.minOfDay)
    + ' -- a floor that overshoots costs the student time it was never asked to protect');
});

/* ══════════════════════════════════════════════════════════════════════════
   2. The user's value moves it.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n2. The setting the screen writes is the number the engine uses');

check('raising it to 45 pushes the first block to now + 45', () => {
  const ctx = gasScope();
  save(ctx, { block_lead_time_min: 45 });
  assert.strictEqual(vm.runInContext('getSystemPolicies()', ctx).BLOCK_LEAD_TIME_MIN, 45,
    'the value did not survive the registry, so this section would be testing nothing');
  const nowMin = NOW.getHours() * 60 + NOW.getMinutes();
  const { blocks } = placements(ctx, { dueMs: TODAY_MS + 36 * 3600000, chunks: 2 });
  const first = blocks.filter((b) => b.day === TODAY_MS)[0];
  assert.ok(first, 'nothing was placed today');
  assert.strictEqual(first.minOfDay, nowMin + 45,
    'with the lead time at 45 the first block still starts at ' + hhmm(first.minOfDay)
    + '; the row is being stored and not read');
});

check('setting it to 0 lets the block start at now', () => {
  const ctx = gasScope();
  save(ctx, { block_lead_time_min: 0 });
  const nowMin = NOW.getHours() * 60 + NOW.getMinutes();
  const { blocks } = placements(ctx, { dueMs: TODAY_MS + 36 * 3600000, chunks: 2 });
  const first = blocks.filter((b) => b.day === TODAY_MS)[0];
  assert.ok(first, 'nothing was placed today');
  assert.strictEqual(first.minOfDay, nowMin,
    'a lead time of zero is a value, not an absence: the block should start at ' + hhmm(nowMin)
    + ' and started at ' + hhmm(first.minOfDay));
});

/* ══════════════════════════════════════════════════════════════════════════
   3. It is a floor on today, and nothing else.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n3. Tomorrow is not measured from now');

check('a block on a later day opens with that day\'s own window', () => {
  const ctx = gasScope();
  /* Today is closed off outright rather than merely filled up. The alternative
     -- leaving today open and capping the task at one block a day -- does not
     work, and the reason is worth recording: a sole active task that is due
     within 24 hours takes the engine's emergency unlock and its daily cap is
     raised to MAX_CHUNKS_PER_DAY, so both blocks land today and the later day is
     never reached. Measured, not assumed: the fixture placed 09:10 and 10:05 on
     the Thursday it was supposed to leave. A closed day cannot be unlocked. */
  const closed = busyCal(new Date(2026, 8, 17, 0, 0), new Date(2026, 8, 17, 23, 59));
  save(ctx, { block_lead_time_min: 45 });
  const { blocks, tomorrowStart } = placements(ctx, {
    dueMs: TODAY_MS + 36 * 3600000, chunks: 2, cal: closed
  });
  assert.ok(tomorrowStart, 'the capacity builder offered no later day, so this section proves nothing');
  assert.ok(blocks.length > 0, 'nothing was placed at all');
  assert.ok(blocks.every((b) => b.day !== TODAY_MS),
    'a block was placed today even though the day was closed');
  assert.strictEqual(blocks[0].startMs, tomorrowStart,
    'the first block on the next day starts at ' + new Date(blocks[0].startMs).toTimeString().slice(0, 5)
    + ' rather than at that day\'s window start ('
    + new Date(tomorrowStart).toTimeString().slice(0, 5) + '), so a lead time measured from now'
    + ' was applied to a day that has not begun');
});

/* ══════════════════════════════════════════════════════════════════════════
   4. The three-way measurement, including the defect.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n4. The clamp is what produces the floor -- the post-check alone does not');

check('with the clamp removed the block moves back to now, and the guard misses it', () => {
  const ctx = gasScope();
  const nowMin = NOW.getHours() * 60 + NOW.getMinutes();
  const { blocks } = placements(ctx, {
    dueMs: TODAY_MS + 36 * 3600000, chunks: 2, noClamp: true
  });
  const first = blocks.filter((b) => b.day === TODAY_MS)[0];
  assert.ok(first, 'nothing was placed today even without the clamp');
  /* This is the assertion that makes section 1 falsifiable. Without it, "no
     block starts before now + lead" is satisfied by a tree that places no block
     at all, and the clamp could be deleted in silence -- which is how the row
     lost its reader the first time. */
  assert.ok(first.minOfDay < nowMin + DEFAULT_LEAD,
    'removing the clamp changed nothing, so section 1 is not measuring the clamp: the first '
    + 'block still starts at ' + hhmm(first.minOfDay));
});

console.log('\n' + (failed === 0
  ? 'All ' + passed + ' lead-time checks passed.'
  : passed + ' passed, ' + failed + ' FAILED'));

process.exit(failed === 0 ? 0 : 1);
