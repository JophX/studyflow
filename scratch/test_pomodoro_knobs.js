/* ============================================================
   THE POMODORO KNOBS THE SCREEN OFFERS REACH THE BLOCKS IT PLACES
   ============================================================
   The requirement:

     "Pomodoro things like that, different for different classes. Matris is very
      heavy, Performance Engineering is a very heavy class. I might want longer
      breaks in between. I want to be able to change those kinds of things
      without needing to go back."

     "I never want to go back ever and change any value."

   `default_chunk_duration` ("Focus chunk", def 50) and
   `default_break_duration` ("Break between chunks", def 5) are registry knobs.
   The settings screen offers them, the Inspector offers them per course, and
   the Inspector's scope summary prints them back — `50m chunk · 5m break ·
   15m travel`. `scheduling_engine.js:_rhythmFor` resolved them correctly, per
   course, with `SE_DEFAULTS` behind them.

   And the code that actually places the blocks answered from compiled literals:

     module4_chunker.js   var POMODORO_WORK_MIN = 50; var POMODORO_BREAK_MIN = 10;
     module5b_debt.js     var POMODORO_WORK_MIN = 50; var POMODORO_BREAK_MIN = 10;
     slots.js             opts.workMin || 50, opts.breakMin || 10

   Measured before the fix, with `default_chunk_duration: 90` and
   `default_break_duration: 20` stored: the resolver said `{chunkMin:90,
   breakMin:20}` and the placer placed four 50-minute blocks with 10-minute
   gaps. The screen, the Inspector and the plan explainer all described the
   plan the resolver had produced; the calendar held a different one.

   Note what the shipped pair was, because it is the part that affected a user
   who changed nothing: the packer's break was 10 while the registry default is
   5, and the UI labels its options `5m (Default)`, `10m (Intense/Matris)`,
   `15m (Deep Rest)`. So every course, always, got the Matris break — the value
   the screen showed was never the value in force, and no shipped seed set a
   per-course break, so there was no way to reach the 5 the screen claimed.

   WHY THIS FILE NEEDS ITS OWN HARNESS. The defect is in the seam between
   files: `slots.js` asks whether `pomodoroRhythmFor` is defined, and
   `module4_chunker.js` declares it. Under `require` each file gets its own
   scope and that bare-name lookup resolves differently than it does on Apps
   Script, where every file shares one global scope. The real files are run
   together in one `vm` context, which is what Apps Script does — the same
   reason `test_settings_reach_readers.js` does it.

   WHAT THIS FILE DELIBERATELY DOES NOT DO. It does not load
   `module5b_debt.js` into the context: that file reaches for a calendar, a
   session map and a trigger surface at load-adjacent call sites, and stubbing
   all of it would make this suite a mock of the platform rather than a
   measurement of it. The debt path's rhythm is therefore guarded structurally
   (section 5, read from the source text) rather than executed. That is a
   weaker guard than the rest of this file, and it is labelled as such.
   ============================================================ */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

/* ── the shared-scope harness ───────────────────────────────────────────── */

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
  formatDate: (d) => new Date(d).toISOString(),
  sleep: () => {},
  getUuid: () => 'uuid'
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm', getActiveUser: () => null };

/* The files Apps Script would have in scope, loaded together in one context.
   `assignment_state.js` is here for `getAllCourseRhythms`, which is what puts a
   per-course chunk/break into the planner bag; without it section 2 would be
   measuring the global and calling it a course override. */
const FILES = [
  'assignment_state.js', 'rules.js', 'scheduling_engine.js', 'placement.js',
  'slots.js', 'module4_chunker.js'
];

function gasScope() {
  store = {};
  const ctx = {
    console,
    PropertiesService: global.PropertiesService,
    Logger: global.Logger,
    Utilities: global.Utilities,
    Session: global.Session,
    CalendarApp: { getDefaultCalendar: () => null },
    Clock: { now: () => new Date(2026, 8, 16, 8, 0, 0), isSimulation: () => false, getState: () => ({}) },
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean,
    parseInt, parseFloat, isNaN, isFinite, Error
  };
  vm.createContext(ctx);
  for (const f of FILES) {
    vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

const run = (ctx, expr) => vm.runInContext(expr, ctx);

/** What the user does in the settings screen: save the two rhythm knobs. */
function saveKnobs(ctx, obj) {
  store['SYSTEM_POLICIES'] = JSON.stringify(obj);
  run(ctx, 'invalidatePolicyCache()');
}

/** What the user does in the Inspector, scoped to one course. */
function saveCourseRhythm(ctx, courseId, rhythm) {
  store['COURSE:' + courseId] = JSON.stringify(Object.assign({ courseId: courseId }, rhythm));
  run(ctx, 'invalidatePolicyCache()');
}

/** The blocks the placer builds for one interval, as data. */
function placed(ctx, intervalMin, neededMin, course) {
  ctx.__i = intervalMin; ctx.__n = neededMin; ctx.__c = course || 'MATRIS';
  return JSON.parse(run(ctx, `(function () {
    var start = new Date(2026, 8, 16, 8, 0, 0);
    var interval = { start: start, end: new Date(start.getTime() + __i * 60000),
                     durationMin: __i, classification: 'AFTER_ANCHOR' };
    var rec = { eventId: 'ev_1', course: __c, title: 'Problem Set 4' };
    var plan = planPomodoroChunksForDay(rec, [interval], 600, __n, null);
    return JSON.stringify({
      blocks: plan.proposedBlocks.map(function (b) {
        return { startMs: b.start.getTime(), endMs: b.end.getTime(), durationMin: b.durationMin };
      }),
      allocatedMinutes: plan.allocatedMinutes
    });
  })()`));
}

/** The rhythm the placer would resolve for a course, and the registry's own answer. */
const rhythmFor = (ctx, course) => JSON.parse(run(ctx, `JSON.stringify(pomodoroRhythmFor(${JSON.stringify(course)}))`));

/**
 * Every registry row, flattened, keyed by `spec.store`.
 *
 * The two arguments are the two the server passes (`handleGetSystemSettings`,
 * module6_triggers.js:4011): the RAW stored properties, keyed by `spec.store`,
 * and the effective bag from `getSystemPolicies()`, keyed by `spec.key`. Passing
 * the effective bag for both is the mistake this helper exists to avoid — it
 * makes `isSet` false for every knob, which is indistinguishable from the
 * screen badging a stored value "Default".
 */
function registryRows(ctx) {
  const raw = store['SYSTEM_POLICIES'] || '{}';
  ctx.__stored = JSON.parse(raw);
  const rows = JSON.parse(run(ctx, `(function () {
    var out = {};
    buildParamRegistryView(__stored, getSystemPolicies()).groups.forEach(function (g) {
      g.params.forEach(function (p) { out[p.store] = p; });
    });
    return JSON.stringify(out);
  })()`));
  return rows;
}

const gaps = (blocks) => blocks.slice(1).map((b, i) => Math.round((b.startMs - blocks[i].endMs) / 60000));
const lengths = (blocks) => blocks.map(b => b.durationMin);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}

console.log('THE POMODORO KNOBS REACH THE BLOCKS THEY PLACE\n');

/* ══════════════════════════════════════════════════════════════════════════
   1. The defect, reproduced inside the test.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('1. The defect, staged: the compiled pair is not the setting');

check('a 50/10 rhythm gives 50-minute blocks with 10-minute gaps — the old shape', () => {
  // This is the before-image. It is asserted so the assertions below are known
  // to be measuring the rhythm and not passing for some other reason: if this
  // and the next check both passed with the same numbers, nothing is measured.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  ctx.__r = { workMin: 50, breakMin: 10 };
  const p = JSON.parse(run(ctx, `(function () {
    var start = new Date(2026, 8, 16, 8, 0, 0);
    var interval = { start: start, end: new Date(start.getTime() + 240 * 60000),
                     durationMin: 240, classification: 'AFTER_ANCHOR' };
    var rec = { eventId: 'ev_1', course: 'MATRIS', title: 'Problem Set 4' };
    var plan = planPomodoroChunksForDay(rec, [interval], 600, 240, null, __r);
    return JSON.stringify({ blocks: plan.proposedBlocks.map(function (b) {
      return { startMs: b.start.getTime(), endMs: b.end.getTime(), durationMin: b.durationMin }; }) });
  })()`));
  assert.deepStrictEqual(lengths(p.blocks), [50, 50, 50, 50],
    'the compiled pair no longer produces the old shape, so the checks below measure nothing');
  assert.deepStrictEqual(gaps(p.blocks), [10, 10, 10]);
});

check('the settings do NOT produce that shape', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  const p = placed(ctx, 240, 240);
  assert.notDeepStrictEqual(lengths(p.blocks), [50, 50, 50, 50],
    'the placer still packed 50-minute blocks with 90 stored as "Focus chunk"');
});

/* ══════════════════════════════════════════════════════════════════════════
   2. The settings reach the placed blocks.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n2. The knobs reach the blocks the placer places');

check('"Focus chunk" is the length of every block placed', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  const p = placed(ctx, 240, 240);
  assert.ok(p.blocks.length > 0, 'the placer placed nothing, so nothing was measured');
  assert.deepStrictEqual(lengths(p.blocks), [90, 90],
    'blocks came out at ' + JSON.stringify(lengths(p.blocks)) + ' minutes, not the stored 90');
});

check('"Break between chunks" is the gap between consecutive blocks', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  const p = placed(ctx, 240, 240);
  assert.ok(p.blocks.length >= 2, 'fewer than two blocks: there is no gap to measure');
  assert.deepStrictEqual(gaps(p.blocks), [20],
    'the gaps were ' + JSON.stringify(gaps(p.blocks)) + ' minutes, not the stored 20');
});

check('and the pair is applied together, not one of the two', () => {
  // A 90-minute chunk with a 10-minute break is the "reads the chunk, ignores
  // the break" half-fix; a 50-minute chunk with a 20-minute break is the mirror.
  // Both are the same defect measuring as "it works" if only one is checked.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  // 90 + 20 + 90 + 20 + 90 = 310 minutes of interval for three blocks; at 300
  // the third does not fit and the pair would be measured on a two-block day.
  const p = placed(ctx, 310, 310);
  assert.deepStrictEqual(lengths(p.blocks), [90, 90, 90]);
  assert.deepStrictEqual(gaps(p.blocks), [20, 20]);
});

check('the placer resolves the settings itself, with no rhythm handed to it', () => {
  // `module4_converter.js` passed a resolved rhythm at both of its call sites,
  // and it is retired -- which leaves this placer with NO shipped caller at all
  // (see the note at SHIPPED in section 6). The check is kept because the
  // fallback is still a live behaviour of a function that ships: reachable
  // without a rhythm, its own fallback is what a caller that forgets would get,
  // and it must be the stored setting rather than the compiled literal. What it
  // is NOT is coverage of the plan the user sees -- nothing in production calls
  // this line today. Treat it as a property of the module, not of the schedule.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 45, default_break_duration: 12 });
  const p = placed(ctx, 240, 240);   // no 6th argument is passed by `placed`
  assert.deepStrictEqual(lengths(p.blocks), [45, 45, 45, 45],
    'with no explicit rhythm the placer used ' + JSON.stringify(lengths(p.blocks)) + ', not the stored 45');
  assert.deepStrictEqual(gaps(p.blocks), [12, 12, 12]);
});

check('a zero break is honoured — back-to-back chunks are a choice', () => {
  // The registry declares `zeroOk` for this knob and `_rhythmFor` accepts a zero
  // break, so the placer must not treat 0 as "unset" and substitute 5 or 10.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 50, default_break_duration: 0 });
  const p = placed(ctx, 150, 150);
  assert.deepStrictEqual(lengths(p.blocks), [50, 50, 50]);
  assert.deepStrictEqual(gaps(p.blocks), [0, 0]);
});

check('a zero chunk from the resolver is replaced with a real length', () => {
  /* `pomodoroRhythmFor` refuses a zero chunk, and this asserts the guard by
     handing the resolver a zero — the only way to reach it.

     It is reachable by NO other route, and that is measured rather than
     assumed: the registry declares `min: 15` and no `zeroOk` for
     `default_chunk_duration`, so a stored 0 is refused at `_coerceParamValue`;
     `GLOBAL_DEFAULTS` is derived from the same spec, so the bag cannot carry a
     0 either; and `_rhythmFor`'s `pick` refuses a non-positive candidate before
     falling back to `SE_DEFAULTS`, which is 50. So three routes already stop a
     zero chunk. The guard is the fourth and last, and it is the one that holds
     if any of the other three is ever widened — which is exactly what makes it
     worth a staging rather than a comment.

     An earlier version of this assertion asked it of a rhythm passed straight
     to `planPomodoroChunksForDay`, and it passed for the wrong reason: the
     placer trusts its caller's resolved rhythm, so a zero handed to it directly
     is placed as zero-length blocks. That is the documented contract of the 6th
     argument, not a defect — the resolver is where the guarantee lives. */
  const ctx = gasScope();
  run(ctx, '_rhythmFor = function () { return { chunkMin: 0, breakMin: 10 }; };');
  assert.strictEqual(rhythmFor(ctx, 'MATRIS').workMin, 50,
    'a zero chunk from the resolver survived into the rhythm the placer packs with');
});

check('a stored zero chunk is refused at the registry, before the placer sees it', () => {
  /* The route a user's stored value travels: `getSystemPolicies` coerces every
     stored value through its spec, and `default_chunk_duration` declares
     `min: 15` with no `zeroOk`, so a stored 0 is replaced by the spec default.

     Asked of the registry rather than only of the plan, and that distinction was
     measured: the first version of this assertion asked for the placed blocks,
     and a staging that removed the `zeroOk` line produced NO failure — `pick` in
     `_rhythmFor` refuses a non-positive chunk a second time and `SE_DEFAULTS` is
     50, so the plan was protected by the other routes and the assertion passed
     for a reason that had nothing to do with the line it named. */
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 0, default_break_duration: 10 });
  assert.strictEqual(run(ctx, 'getSystemPolicies().CHUNK_DURATION_MIN'), 50,
    'a stored 0 chunk survived the registry as ' +
    run(ctx, 'getSystemPolicies().CHUNK_DURATION_MIN'));
});

check('a stored zero break is kept — back-to-back chunks are a choice', () => {
  /* The other half of the same asymmetry, and the one the user asked for: `min:
     0` and `zeroOk: true` on the break, so a 0 survives coercion, survives
     `pick` (which is allowed to accept it), and reaches the placer. Dropping
     `zeroOk` here would silently re-impose the shipped 5 on a course that asked
     for no gap at all. */
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 50, default_break_duration: 0 });
  assert.strictEqual(run(ctx, 'getSystemPolicies().BREAK_DURATION_MIN'), 0,
    'a stored 0 break was coerced to ' +
    run(ctx, 'getSystemPolicies().BREAK_DURATION_MIN'));
  assert.deepStrictEqual(gaps(placed(ctx, 150, 150).blocks), [0, 0]);
});

check('a stored zero chunk still cannot produce a zero-length block', () => {
  // End to end, with the plan as the subject. Three independent routes stop a
  // zero chunk — the registry assertion above, `pick` in `_rhythmFor`, and
  // `SE_DEFAULTS` — so no single revert can break this: it states a property,
  // not a guard on one line, and it is deliberately not staged. It is here
  // because the property is what the user actually depends on.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 0, default_break_duration: 10 });
  assert.deepStrictEqual(lengths(placed(ctx, 240, 240).blocks), [50, 50, 50, 50],
    'a stored 0 chunk became a ' + JSON.stringify(lengths(placed(ctx, 240, 240).blocks)) + ' chunk');
});

/* ══════════════════════════════════════════════════════════════════════════
   3. Different for different classes — the per-course override.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n3. Different for different classes');

check('a course break reaches that course\'s gaps and no other course\'s', () => {
  const ctx = gasScope();
  saveCourseRhythm(ctx, 'MATRIS', { breakDurationMin: 25 });
  // A 25-minute break makes every batch longer, so MATRIS fits three blocks in
  // 240 minutes (50+25+50+25+50 = 200) where PRESTANDA fits four
  // (50+5+50+5+50+5+50 = 215). The differing counts are the point: one knob,
  // two courses, two plans.
  const matris = placed(ctx, 240, 240, 'MATRIS');
  const prestanda = placed(ctx, 240, 240, 'PRESTANDA');
  assert.deepStrictEqual(lengths(matris.blocks), [50, 50, 50]);
  assert.deepStrictEqual(gaps(matris.blocks), [25, 25],
    'MATRIS gaps were ' + JSON.stringify(gaps(matris.blocks)) + ', not the stored 25');
  assert.deepStrictEqual(lengths(prestanda.blocks), [50, 50, 50, 50]);
  assert.deepStrictEqual(gaps(prestanda.blocks), [5, 5, 5],
    'MATRIS leaked its break into PRESTANDA: ' + JSON.stringify(gaps(prestanda.blocks)));
});

check('a course chunk reaches that course\'s blocks and no other course\'s', () => {
  const ctx = gasScope();
  saveCourseRhythm(ctx, 'MATRIS', { chunkDurationMin: 25, breakDurationMin: 25 });
  assert.deepStrictEqual(lengths(placed(ctx, 240, 240, 'MATRIS').blocks), [25, 25, 25, 25, 25]);
  assert.deepStrictEqual(lengths(placed(ctx, 240, 240, 'PRESTANDA').blocks), [50, 50, 50, 50]);
});

check('a course override outranks the global knob', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  saveCourseRhythm(ctx, 'PRESTANDA', { chunkDurationMin: 30, breakDurationMin: 8 });
  assert.deepStrictEqual(lengths(placed(ctx, 240, 240, 'PRESTANDA').blocks), [30, 30, 30, 30, 30, 30]);
  assert.deepStrictEqual(gaps(placed(ctx, 240, 240, 'PRESTANDA').blocks), [8, 8, 8, 8, 8]);
  // A course that set nothing keeps the global pair.
  assert.deepStrictEqual(lengths(placed(ctx, 240, 240, 'MATRIS').blocks), [90, 90]);
});

check('the per-course spelling without a course falls back to the global', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 45, default_break_duration: 12 });
  saveCourseRhythm(ctx, 'MATRIS', { chunkDurationMin: 25 });
  assert.deepStrictEqual(rhythmFor(ctx, 'PRESTANDA'), { workMin: 45, breakMin: 12 });
  assert.deepStrictEqual(rhythmFor(ctx, undefined), { workMin: 45, breakMin: 12 });
});

/* ══════════════════════════════════════════════════════════════════════════
   4. The screen and the planner report the same number.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n4. What the screen shows is what the planner uses');

check('the registry\'s effectiveValue for both knobs equals the placer\'s rhythm', () => {
  // This is the requirement-6 assertion: "Tell me ... that it's actually
  // working." The screen reads `effectiveValue`; the placer resolves through
  // `pomodoroRhythmFor`. Two readers, one number, or the screen is describing a
  // plan nobody is building.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  const rows = registryRows(ctx);
  const r = rhythmFor(ctx, 'MATRIS');
  assert.strictEqual(rows['default_chunk_duration'].effectiveValue, r.workMin,
    'the screen reports ' + rows['default_chunk_duration'].effectiveValue +
    ' as the chunk in force while the placer packs ' + r.workMin);
  assert.strictEqual(rows['default_break_duration'].effectiveValue, r.breakMin,
    'the screen reports ' + rows['default_break_duration'].effectiveValue +
    ' as the break in force while the placer packs ' + r.breakMin);
});

check('both knobs are marked as set, so the badge does not say "Default"', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  const rows = registryRows(ctx);
  assert.strictEqual(rows['default_chunk_duration'].isSet, true,
    'a stored chunk is reported as unset, so the screen would badge it "Default"');
  assert.strictEqual(rows['default_break_duration'].isSet, true);
});

/* NOT ASSERTED, and the reason is measured rather than assumed: "with nothing
   stored, the registry's `def` equals the placer's resolved value" cannot fail.
   The placer's shipped value comes from `GLOBAL_DEFAULTS`, which is derived from
   the registry's `def` by construction (rules.js: `_applyParam(d, spec,
   undefined)`), so drifting `def` moves both sides together. It reads like a
   guard and is a tautology. The two drift guards that CAN fail — the registry
   against the compiled fallback (section 5) and the registry against the
   scheduler's last-resort `SE_DEFAULTS` (below) — are where the real risk is. */

check('the scheduler\'s last-resort default equals the registry default', () => {
  // `_rhythmFor` falls back to `SE_DEFAULTS` when neither the course nor the bag
  // carries a value. It is unreachable from the shipped bag, which always has
  // the key — but it is a second declaration of the same two numbers, and a
  // second declaration is how the first version of this defect started. Drift
  // here would give a bare-bag caller a different rhythm from the screen's.
  const ctx = gasScope();
  const rows = registryRows(ctx);
  assert.strictEqual(run(ctx, 'SE_DEFAULTS.CHUNK_DURATION_MIN'), rows['default_chunk_duration'].def,
    'the scheduler\'s last-resort chunk (' + run(ctx, 'SE_DEFAULTS.CHUNK_DURATION_MIN') +
    ') is not the shipped chunk (' + rows['default_chunk_duration'].def + ')');
  assert.strictEqual(run(ctx, 'SE_DEFAULTS.BREAK_DURATION_MIN'), rows['default_break_duration'].def,
    'the scheduler\'s last-resort break (' + run(ctx, 'SE_DEFAULTS.BREAK_DURATION_MIN') +
    ') is not the shipped break (' + rows['default_break_duration'].def + ')');
});

/* ══════════════════════════════════════════════════════════════════════════
   5. The compiled fallbacks are not a second opinion.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n5. The compiled fallbacks cannot drift from the registry');

check('POMODORO_WORK_MIN equals the registry default for "Focus chunk"', () => {
  const ctx = gasScope();
  const rows = registryRows(ctx);
  assert.strictEqual(run(ctx, 'POMODORO_WORK_MIN'), rows['default_chunk_duration'].def,
    'the chunker\'s fallback (' + run(ctx, 'POMODORO_WORK_MIN') + ') has drifted from the ' +
    'registry default (' + rows['default_chunk_duration'].def + ')');
});

check('POMODORO_BREAK_MIN equals the registry default for "Break between chunks"', () => {
  const ctx = gasScope();
  const rows = registryRows(ctx);
  assert.strictEqual(run(ctx, 'POMODORO_BREAK_MIN'), rows['default_break_duration'].def,
    'the compiled break (' + run(ctx, 'POMODORO_BREAK_MIN') + ') is not the shipped break (' +
    rows['default_break_duration'].def + ') — which is exactly the defect this file exists for');
});

check('_slotRhythm honours an explicitly passed pair over the resolver', () => {
  // A caller that has already resolved the rhythm must not pay for a second
  // lookup, and must not have its answer replaced by one.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  ctx.__o = { workMin: 40, breakMin: 7 };
  assert.deepStrictEqual(JSON.parse(run(ctx, 'JSON.stringify(_slotRhythm(__o))')),
    { workMin: 40, breakMin: 7 });
});

check('_slotRhythm honours one explicitly passed field without losing the other', () => {
  // The two-sided case above is satisfied by EITHER the early return OR the two
  // per-field fallbacks, so staging one of them alone produces no failure —
  // measured, not assumed. This input reaches past the early return and is
  // satisfied only by the per-field fallback, which is therefore the line the
  // one-sided contract rests on.
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  ctx.__o = { workMin: 40 };
  assert.deepStrictEqual(JSON.parse(run(ctx, 'JSON.stringify(_slotRhythm(__o))')),
    { workMin: 40, breakMin: 20 },
    'a caller that named only the chunk length had its break replaced');
  ctx.__o = { breakMin: 7 };
  assert.deepStrictEqual(JSON.parse(run(ctx, 'JSON.stringify(_slotRhythm(__o))')),
    { workMin: 90, breakMin: 7 },
    'a caller that named only the break had its chunk length replaced');
});

check('_slotRhythm resolves per course when only a course is passed', () => {
  const ctx = gasScope();
  saveCourseRhythm(ctx, 'MATRIS', { breakDurationMin: 25 });
  ctx.__o = { course: 'MATRIS' };
  assert.deepStrictEqual(JSON.parse(run(ctx, 'JSON.stringify(_slotRhythm(__o))')),
    { workMin: 50, breakMin: 25 });
  ctx.__o = { course: 'PRESTANDA' };
  assert.deepStrictEqual(JSON.parse(run(ctx, 'JSON.stringify(_slotRhythm(__o))')),
    { workMin: 50, breakMin: 5 });
});

check('the batch footprint is measured with the resolved pair', () => {
  const ctx = gasScope();
  saveKnobs(ctx, { default_chunk_duration: 90, default_break_duration: 20 });
  ctx.__o = { course: 'MATRIS' };
  // Two 90-minute blocks with one 20-minute break between them.
  assert.strictEqual(run(ctx, 'getBatchFootprint(2, _slotRhythm(__o).workMin, _slotRhythm(__o).breakMin)'), 200);
});

/* ══════════════════════════════════════════════════════════════════════════
   6. Structural guard: no shipped call site can silently take a literal.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n6. No shipped call site can silently fall back to a literal');

/* `module4_converter.js` stood first in this list. It shipped, it called
   `planPomodoroChunksForDay`, and it was the site this scan was written for --
   the one that read the literal pair instead of the resolved rhythm. It was
   retired to `scratch/retired_backend/` on 2026-09-21 with the rest of the
   placeholder design (see the README there), so it is no longer a shipped call
   site and cannot be one.

   AND WITH IT WENT THE LAST SHIPPED CALLER. That is recorded here rather than
   discovered later: `planPomodoroChunksForDay` is now defined in
   `module4_chunker.js` and called by NOTHING that ships. So the loop in the
   check below finds zero sites, and an empty `bad` array would mean "nothing
   was wrong" for the same reason it would mean "nothing was looked at". The
   check therefore asserts the count as well -- see the two-way assertion at
   its end, which fails the moment a caller appears so that this note cannot go
   stale. The three names below are the files that would call it. */
const SHIPPED = ['module4_chunker.js', 'module5b_debt.js', 'slots.js'];
const sourceOf = (f) => fs.readFileSync(path.join(INSPECT, f), 'utf8');

/** Call sites of `name`, with the arguments of each, comment lines excluded. */
function callSites(src, name) {
  const out = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(\/\/|\*|\/\*)/.test(l)) continue;
    let at = l.indexOf(name + '(');
    while (at !== -1) {
      // The argument list, allowing for a call split over several lines.
      let depth = 0, j = at + name.length, args = '', seen = false;
      for (let k = i; k < lines.length && args.length < 600; k++) {
        const text = (k === i) ? lines[k].slice(at + name.length) : lines[k];
        for (const ch of text) {
          if (ch === '(') { depth++; seen = true; if (depth === 1) continue; }
          else if (ch === ')') { depth--; if (depth === 0) break; }
          if (seen) args += ch;
        }
        if (depth === 0 && seen) break;
        args += ' ';
      }
      out.push({ line: i + 1, args: args.trim() });
      at = l.indexOf(name + '(', at + name.length + 1);
    }
  }
  return out;
}

/**
 * The object literal bound to `name` in this file, as text, or '' if the name is
 * not bound to a literal here. A call site that passes `taskOpts` names nothing
 * by itself; the literal it was built from is the thing that does or does not
 * carry a course.
 */
function optsLiteral(src, name) {
  const m = new RegExp('var\\s+' + name + '\\s*=\\s*\\{');
  const at = src.search(m);
  if (at === -1) return '';
  let depth = 0, out = '', started = false;
  for (let i = at; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { depth--; if (depth === 0) break; }
    if (started) out += ch;
  }
  return out;
}

/** Split an argument list on top-level commas. */
function argList(args) {
  const out = []; let depth = 0, cur = '';
  for (const ch of args) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

check('every planPomodoroChunksForDay call passes a resolved rhythm', () => {
  /* First, the subject: a scan for call sites of a function that no longer
     exists anywhere would also find none. */
  const definers = fs.readdirSync(INSPECT).filter((f) => f.endsWith('.js'))
    .filter((f) => /function planPomodoroChunksForDay\s*\(/.test(sourceOf(f)));
  assert.deepStrictEqual(definers, ['module4_chunker.js'],
    'the placer this scan is about is defined in ' + JSON.stringify(definers) + ', not in '
    + 'module4_chunker.js alone. Either it moved -- in which case retarget this scan -- or it was '
    + 'deleted, in which case delete the check rather than leaving it scanning for a name that '
    + 'cannot appear.');

  const bad = [];
  const found = [];
  for (const f of SHIPPED) {
    const lines = sourceOf(f).split('\n');
    for (const site of callSites(sourceOf(f), 'planPomodoroChunksForDay')) {
      /* The declaration is not a call site. `callSites` skips comment lines, not
         definitions, and `module4_chunker.js` is both the definer and one of the
         three files scanned -- so without this the scan finds the `function`
         line and reports the placer's own signature as a caller. */
      if (/function\s+planPomodoroChunksForDay\s*\(/.test(lines[site.line - 1])) continue;
      found.push(f + ':' + site.line);
      const args = argList(site.args);
      if (args.length < 6) bad.push(f + ':' + site.line + ' (' + args.length + ' args)');
    }
  }
  assert.deepStrictEqual(bad, [],
    'these call sites let the placer resolve the rhythm on its own, so a caller that ' +
    'resolved a different one for its own arithmetic would disagree with it: ' + bad.join(', '));

  /* The other direction, so that "no offences" cannot be "no subject". When the
     converter was retired this list went to zero call sites, and a scan with no
     subject passes for the wrong reason -- the same defect as a check that is
     green against dead code. If a caller comes back and passes a resolved
     rhythm, that is correct code and this assertion is what tells you so. */
  assert.deepStrictEqual(found, [],
    '`planPomodoroChunksForDay` has a shipped call site again (' + found.join(', ') + '). If it '
    + 'passed a resolved rhythm, delete this assertion and the note above it -- the placer has a '
    + 'caller again and the empty case no longer needs explaining. If it did not, the assertion '
    + 'above is already the one that caught it.');
});

check('every findBestBatchPlacement call names a course or the pair', () => {
  // `findBestBatchPlacement` forwards its 4th argument to `packBatchIntoInterval`,
  // which resolves the rhythm from `opts.course` when `workMin`/`breakMin` are
  // absent. So a call site must either pass the pair, pass a course, or build its
  // opts object from a literal that carries one of them.
  const bad = [];
  for (const f of SHIPPED) {
    const src = sourceOf(f);
    for (const site of callSites(src, 'findBestBatchPlacement')) {
      // The declaration, not a call.
      if (/^\s*function\s/.test(src.split(/\r?\n/)[site.line - 1])) continue;
      const args = argList(site.args);
      const opts = args[3] || '';
      if (!opts) { bad.push(f + ':' + site.line + ' opts=(none)'); continue; }
      if (/course|workMin|breakMin/.test(opts)) continue;
      const name = opts.replace(/[^A-Za-z0-9_$].*$/s, '');
      const literal = optsLiteral(src, name);
      if (!/course\s*:|workMin\s*:|breakMin\s*:/.test(literal)) {
        bad.push(f + ':' + site.line + ' opts=' + opts + ' literal=' + (literal || '(not a literal here)'));
      }
    }
  }
  assert.deepStrictEqual(bad, [],
    'these call sites give the placer no way to know whose rhythm to use: ' + bad.join(', '));
});

check('no file declares its own POMODORO_WORK_MIN / POMODORO_BREAK_MIN but the chunker', () => {
  const bad = [];
  for (const f of SHIPPED) {
    if (f === 'module4_chunker.js') continue;
    const lines = sourceOf(f).split('\n');
    lines.forEach((l, i) => {
      if (/^\s*var\s+POMODORO_(WORK|BREAK)_MIN\s*=/.test(l)) bad.push(f + ':' + (i + 1) + ' ' + l.trim());
    });
  }
  assert.deepStrictEqual(bad, [],
    'a second declaration is a second answer — this is the module5b_debt.js shadow that made ' +
    'catch-up use a different break from the planner: ' + bad.join(' | '));
});

check('slots.js has no literal workMin/breakMin default left', () => {
  const bad = [];
  sourceOf('slots.js').split('\n').forEach((l, i) => {
    if (/^\s*(\/\/|\*)/.test(l)) return;
    // `: 50` / `: 10` as the value of a workMin/breakMin fallback, in either the
    // `x || 50` or the ternary spelling.
    if (/(workMin|breakMin)\s*[:=][^\n]*\|\|\s*(50|10)\b/.test(l)) bad.push('slots.js:' + (i + 1) + ' ' + l.trim());
    if (/(workMin|breakMin)\s*\)\s*\?\s*(opts|taskOpts)\.(workMin|breakMin)\s*:\s*(50|10)\b/.test(l)) {
      bad.push('slots.js:' + (i + 1) + ' ' + l.trim());
    }
  });
  assert.deepStrictEqual(bad, [],
    'a literal here is the packer answering from a compiled number again: ' + bad.join(' | '));
});

check('the guard above can fail — the negative control', () => {
  // A guard nobody has seen fail is a comment with extra steps. Feed the same
  // regexes a source that has the defect and require them to notice.
  const shadow = '  var POMODORO_WORK_MIN = 50;\n';
  const literal = '  var workMin = opts.workMin || 50;\n  var breakMin = opts.breakMin || 10;\n';
  const sawShadow = /^\s*var\s+POMODORO_(WORK|BREAK)_MIN\s*=/.test(shadow);
  const sawLiteral = literal.split('\n').some(l => /(workMin|breakMin)\s*[:=][^\n]*\|\|\s*(50|10)\b/.test(l));
  assert.ok(sawShadow, 'the declaration guard does not match a shadowing declaration');
  assert.ok(sawLiteral, 'the literal guard does not match a literal default');
  // And the call-site guard: a five-argument call must be reported.
  const five = 'var plan = planPomodoroChunksForDay(rec, freeIntervals, cap, need, lastEnd);';
  const args = argList(callSites(five, 'planPomodoroChunksForDay')[0].args);
  assert.strictEqual(args.length, 5, 'the argument splitter miscounted: ' + JSON.stringify(args));
});

/* ══════════════════════════════════════════════════════════════════════════
   7. A shipped plan does not silently grow.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n7. The shipped default is measured, and its direction is stated');

check('the shipped pair is 50/5 — the pair the UI labels "(Default)"', () => {
  const ctx = gasScope();
  assert.deepStrictEqual(rhythmFor(ctx, 'MATRIS'), { workMin: 50, breakMin: 5 });
});

check('a shipped plan can fit MORE blocks than before, and never fewer', () => {
  // The packer used a 10-minute break and now uses the shipped 5. A smaller
  // break cannot reduce the block count — floor((dur+b)/(w+b)) is non-increasing
  // in b — but it CAN increase it, and an increase is more study scheduled in
  // the same window. That is a real change and this assertion records it rather
  // than leaving it to be discovered.
  const ctx = gasScope();
  const oldCount = (dur) => Math.floor((dur + 10) / 60);
  const newCount = (dur) => placed(ctx, dur, 1200).blocks.length;
  const grew = [];
  for (let dur = 60; dur <= 700; dur++) {
    const o = oldCount(dur), n = newCount(dur);
    assert.ok(n >= o, 'interval ' + dur + ' lost a block: was ' + o + ', now ' + n);
    if (n > o) grew.push(dur);
  }
  assert.ok(grew.length > 0,
    'the measured change is nil — if the sweep were empty this assertion would be vacuous');
  console.log('       measured: a shipped plan fits one more block at interval lengths '
    + grew[0] + '..' + grew[grew.length - 1] + ' (' + grew.length + ' of 641 lengths tested)');
  console.log('       and every block after the first in a batch moves 5 minutes earlier per preceding gap.');
});

/* ══════════════════════════════════════════════════════════════════════════ */
console.log('\n' + '='.repeat(60));
console.log(`${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
