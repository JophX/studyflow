/* ============================================================
   PARAM_REGISTRY + GENERIC CONTAINER CASCADE
   ============================================================
   The system used to keep the same knob in four places:

     1. GLOBAL_DEFAULTS              the in-code default
     2. GLOBAL_POLICY_SCHEMA_KEYS    the names settings may write
     3. getSystemPolicies()          20 hand-written if-statements
     4. createContainerRecord()      five more hardcoded defaults

   ...plus a fifth copy of list (2) inline in module6_triggers.js and a sixth
   in webapp.html. Adding one knob meant editing all of them, and forgetting
   one silently dropped the setting. That friction is why so many values
   stayed hardcoded, and why the container hierarchy — the supposed heart of
   the architecture — could not actually change behaviour.

   Now PARAM_REGISTRY is the one table, and everything derives from it.

   Part 1 guards the derivation (defaults, schema, ingestion).
   Part 2 guards the cascade, and reproduces the old four-field filter so the
   behavioural change is executed rather than asserted.
   ============================================================ */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let mockProps = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in mockProps ? mockProps[k] : null),
    setProperty: (k, v) => { mockProps[k] = String(v); },
    getProperties: () => Object.assign({}, mockProps)
  })
};
global.Logger = { log: () => {} };

const rulesCode = fs.readFileSync(path.join(__dirname, '..', 'scratch_inspect', 'rules.js'), 'utf8');
eval(rulesCode);

// resolvePolicy reaches for the container chain through a typeof guard, which
// is how it stays usable outside Apps Script. Supply a controllable one.
let __fakeChain = null;
var resolveEventContainerChain = function () { return __fakeChain; };

let passed = 0;
let failed = 0;
function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${label}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${label}\n       ${e.message}`);
  }
}

function node(name, rules, priority) {
  return { id: 'course_' + name.toLowerCase(), name: name, priority: priority || 0, rules: rules };
}

// ── The four-field filter exactly as it shipped, for comparison ────────────
function legacyCascade(base, chain) {
  for (let i = 0; i < chain.length; i++) {
    const r = chain[i].rules;
    if (!r) continue;
    if (r.hasPreread !== undefined) base.hasPreread = r.hasPreread;
    if (r.prereadMins !== undefined && r.prereadMins > 0) base.prereadMins = parseInt(r.prereadMins, 10);
    if (r.hasReview !== undefined) base.hasReview = r.hasReview;
    if (r.reviewMins !== undefined && r.reviewMins > 0) base.reviewMins = parseInt(r.reviewMins, 10);
  }
  return base;
}

console.log('PARAM_REGISTRY & CONTAINER CASCADE\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. GLOBAL_DEFAULTS is derived from the registry, not maintained beside it');

// The literal table as it stood before the refactor. If the registry ever
// drifts from these values, settings silently change meaning.
//
// ONE ENTRY WAS MOVED ON PURPOSE, and it is recorded here rather than quietly
// relaxed, because a guard edited to go green is worth nothing:
//
//   AFTERNOON_CUTOFF_HOUR  14 -> 13
//
// `module4_converter.js` gated hard tasks on the literal 13 while this row -- which
// has a settings surface and is written to the property store -- carried 14 and was
// read by nothing. §5 item 2 wired the reader. Routing 13 to a row defaulting to 14
// would have moved every hard task's afternoon boundary by an hour for every user
// who had changed nothing; correcting the row to 13 instead leaves the plan
// byte-identical at defaults. The number that was decoration moved, not the number
// that shaped plans.
//
// AND THEN THE READER WAS RETIRED. `module4_converter.js` went to
// `scratch/retired_backend/` on 2026-09-21, so the gate §5 wired is gone and this
// row is read by nothing again -- its registry note now says NOT IN FORCE and names
// the file that used to read it. The value stays 13 for the reason above: if that
// gate is ever ported into the engine, 13 is the number that keeps existing plans
// byte-identical. The lesson this line was written to record still holds in both
// directions -- pinning a row to a literal is worth less than connecting it to a
// reader, and a connected reader is worth nothing once its file is retired.
//
// The value below is still pinned to an exact literal, so this still fails on any
// OTHER drift, and it still fails if 13 drifts again. What ties it to the engine is
// `test_advisor_gap5_knobs.js` §8, which asserts that
// resolveBoundaryParam('AFTERNOON_CUTOFF_HOUR', 13) === 13 with nothing saved and
// that each of the three rows says NOT IN FORCE and names what retired its reader.
const ORIGINAL_DEFAULTS = {
  CHUNK_DURATION_MIN: 50, BREAK_DURATION_MIN: 5, TRAVEL_BUFFER_MIN: 15,
  DEFAULT_PREREAD_MIN: 30, DEFAULT_REVIEW_MIN: 25,
  BASELINE_CHUNKS_PER_DAY: 2, MAX_CHUNKS_PER_DAY: 4, MAX_DEEP_WORK_CAP_HOURS: 6.0,
  SLEEP_START_HOUR: 23, SLEEP_START_MIN: 20, SLEEP_END_HOUR: 7, SLEEP_END_MIN: 20,
  DAYTIME_START_HOUR: 8, WEEKEND_START_HOUR: 12, DAYTIME_END_HOUR: 17, EVENING_END_HOUR: 22,
  HEAVY_LECTURE_HOURS_PER_DAY: 4.0, AFTERNOON_CUTOFF_HOUR: 13,  // was 14; see the note above
  DYNAMIC_HORIZON_SCALING: true,
  EXAM_TAPER_HOURS: 24, EXAM_QUIET_BUFFER_MIN: 60, EXAM_TAPER_MAX_CHUNKS: 1, EXAM_TAPER_MAX_MIN: 50,
  SETTLING_WINDOW_MS: 60000, MIN_USABLE_CHUNK_MIN: 40, MATERIALIZATION_HORIZON_HOURS: 72,
  PLANNING_HORIZON_DAYS: 35, EXAM_FAR_HORIZON_DAYS: 14, EXAM_CRUNCH_HORIZON_DAYS: 7,
  ANCHOR_DEDUCTION_MIN_PER_LECTURE: 30,
  PRIOR_INLAMNING_HOURS: 5.0, PRIOR_LAB_HOURS: 8.0,
  PRIOR_TENTAMEN_HOURS: 20.0, PRIOR_SEMINARIUM_HOURS: 3.0, PRIOR_DEFAULT_HOURS: 4.0
};

check('every pre-existing default survives with its exact value and type', () => {
  for (const k of Object.keys(ORIGINAL_DEFAULTS)) {
    assert.ok(k in GLOBAL_DEFAULTS, `registry dropped ${k}`);
    assert.strictEqual(GLOBAL_DEFAULTS[k], ORIGINAL_DEFAULTS[k],
      `${k}: derived ${JSON.stringify(GLOBAL_DEFAULTS[k])} vs literal ${JSON.stringify(ORIGINAL_DEFAULTS[k])}`);
  }
});

check('clock defaults land as numeric HOUR/MIN pairs, never "HH:MM" strings', () => {
  for (const spec of PARAM_REGISTRY) {
    if (spec.type !== 'clock') continue;
    for (const f of spec.fields) {
      assert.strictEqual(typeof GLOBAL_DEFAULTS[f], 'number', `${f} must be a number`);
    }
  }
});

check('no default is a non-primitive that would break the JSON property store', () => {
  for (const k of Object.keys(GLOBAL_DEFAULTS)) {
    assert.ok(['number', 'boolean', 'string'].includes(typeof GLOBAL_DEFAULTS[k]),
      `${k} is ${typeof GLOBAL_DEFAULTS[k]}`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. GLOBAL_POLICY_SCHEMA_KEYS is derived from the registry');

check('every user-settable registry row appears in the schema', () => {
  for (const spec of PARAM_REGISTRY) {
    if (!spec.store) continue;
    assert.ok(GLOBAL_POLICY_SCHEMA_KEYS.includes(spec.store), `schema missing ${spec.store}`);
  }
});

check('the 29 keys the settings UI already writes are all still accepted', () => {
  const shipped = ['default_chunk_duration', 'default_break_duration', 'sleep_start', 'sleep_end',
    'daytime_start', 'daytime_end', 'weekend_start', 'evening_triage_cap', 'max_deep_work_cap',
    'baseline_chunks', 'max_chunks', 'heavy_lecture_cap', 'afternoon_cutoff', 'default_travel_buffer',
    'planning_horizon', 'materialization_horizon', 'dynamic_horizon_scaling', 'anchor_deduction',
    'exam_far_horizon', 'exam_crunch_horizon', 'default_exam_quiet_buffer', 'exam_taper_hours',
    'exam_taper_max_chunks', 'min_usable_chunk', 'prior_inlamning_hours', 'prior_lab_hours',
    'prior_tenta_hours', 'prior_seminar_hours', 'prior_general_hours'];
  for (const k of shipped) assert.ok(GLOBAL_POLICY_SCHEMA_KEYS.includes(k), `regression: ${k} no longer settable`);
});

check('code-only rows (store:null) are not exposed to the settings UI', () => {
  assert.strictEqual(PARAM_REGISTRY.find(p => p.key === 'SETTLING_WINDOW_MS').store, null);
  assert.strictEqual(GLOBAL_POLICY_SCHEMA_KEYS.includes(null), false);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. getSystemPolicies() ingests through the registry');

invalidatePolicyCache();
mockProps['SYSTEM_POLICIES'] = JSON.stringify({
  default_chunk_duration: '75',        // numeric string
  default_break_duration: 10,
  dynamic_horizon_scaling: 'false',    // the bug: Boolean('false') is true
  max_deep_work_cap: 'not-a-number',   // the bug: Number('x') is NaN
  daytime_start: '09:30',
  sleep_start: '22:45',
  afternoon_cutoff: '15:00',
  prior_lab_hours: 10.0
});
const merged = getSystemPolicies();

check('a numeric string is coerced to a number', () => {
  assert.strictEqual(merged.CHUNK_DURATION_MIN, 75);
});
check('"false" is read as false, not truthy', () => {
  assert.strictEqual(merged.DYNAMIC_HORIZON_SCALING, false,
    'Boolean("false") is true — the registry coercion must handle it');
});
check('unparseable input falls back to the default instead of NaN', () => {
  assert.strictEqual(merged.MAX_DEEP_WORK_CAP_HOURS, 6.0);
  assert.ok(Number.isFinite(merged.MAX_DEEP_WORK_CAP_HOURS));
});
check('an hour knob keeps the minutes the time picker offers it', () => {
  /* This assertion read `merged.DAYTIME_START_HOUR === 9` under the label
     "dropping minutes for hour-typed knobs". That recorded what `_coerceHour`
     did, and the rest of the system disagreed with it:

       - the row's control is a `<input type="time">` (rules.js `_paramControl`
         returns 'time' for `hour`, and webapp.html's time branch sets no
         `step`), so the picker offers minutes;
       - the value the control binds to is formatted with its minutes intact
         (`buildParamRegistryView`: "Clock/hour knobs surface as 'HH:MM' so they
         can bind straight to <input type=\"time\">"), so the screen showed 09:30;
       - `handleSaveSystemSettings` accepted '09:30' and stored it;
       - and the one warning that would have said the engine disagreed is
         suppressed for exactly this type (webapp.html `diverged`, which exempts
         `clock` and `hour`).

     So 09:30 was displayed, saved, and computed with as 09:00, silently. The
     minutes now reach the engine. A `clock` knob is untouched, and so is every
     whole hour -- see `test_day_window_reaches_engine.js` section 8b. */
  assert.strictEqual(merged.DAYTIME_START_HOUR, 9.5);
  assert.strictEqual(merged.AFTERNOON_CUTOFF_HOUR, 15);
});
check('clock knobs keep both halves', () => {
  assert.strictEqual(merged.SLEEP_START_HOUR, 22);
  assert.strictEqual(merged.SLEEP_START_MIN, 45);
});
check('a prior reaches COURSE_PRIORS, which the scheduler reads directly', () => {
  assert.strictEqual(COURSE_PRIORS.LAB.priorHours, 10.0);
  assert.strictEqual(merged.PRIOR_LAB_HOURS, 10.0);
});
check('unspecified keys keep their defaults', () => {
  assert.strictEqual(merged.EXAM_TAPER_HOURS, 24);
  assert.strictEqual(merged.PLANNING_HORIZON_DAYS, 35);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. The container cascade carries every registered key, not just four');

// Section 3 left stored policies behind; the cascade tests are about container
// rules against stock defaults, so clear the store and the cache.
mockProps = {};
invalidatePolicyCache();

const chain = [
  node('Root', { priority: 0 }, 0),
  node('GlobalType', { breakDurationMin: 12, maxChunks: 3 }, 10),
  node('Matris', { examTaperHours: 48 }, 20),
  node('MatrisLecture', { chunkDurationMin: 40 }, 30)
];
__fakeChain = { chain: chain, leafContainer: chain[chain.length - 1] };

const resolved = resolvePolicy('Föreläsning 1: Introduktion', 'MATRIS', null);

check('the old four-field filter dropped every one of these keys (reproduction)', () => {
  const legacy = legacyCascade({}, chain);
  assert.strictEqual(legacy.breakDurationMin, undefined, 'old code ignored breakDurationMin');
  assert.strictEqual(legacy.maxChunks, undefined, 'old code ignored maxChunks');
  assert.strictEqual(legacy.examTaperHours, undefined, 'old code ignored examTaperHours');
  assert.strictEqual(legacy.chunkDurationMin, undefined, 'old code ignored chunkDurationMin');
});

check('the registry cascade now delivers them', () => {
  assert.strictEqual(resolved.BREAK_DURATION_MIN, 12);
  assert.strictEqual(resolved.MAX_CHUNKS_PER_DAY, 3);
  assert.strictEqual(resolved.EXAM_TAPER_HOURS, 48);
  assert.strictEqual(resolved.CHUNK_DURATION_MIN, 40);
});

check('leaf wins over ancestor for the same key', () => {
  __fakeChain = {
    chain: [node('Root', { breakDurationMin: 5 }, 0), node('Leaf', { breakDurationMin: 20 }, 9)],
    leafContainer: node('Leaf', { breakDurationMin: 20 }, 9)
  };
  assert.strictEqual(resolvePolicy('Föreläsning 1', 'MATRIS', null).BREAK_DURATION_MIN, 20);
});

check('an untouched container leaves the global default in place', () => {
  __fakeChain = { chain: [node('Root', { priority: 0 }, 0)], leafContainer: node('Root', { priority: 0 }, 0) };
  assert.strictEqual(resolvePolicy('Föreläsning 1', 'MATRIS', null).CHUNK_DURATION_MIN, 50);
});

check('unregistered domain rules still pass through untouched', () => {
  __fakeChain = {
    chain: [node('Matris', { maxDailyChunks: 3, hardness: 'soft', cognitiveLoad: 'high' }, 1)],
    leafContainer: node('Matris', { maxDailyChunks: 3 }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', null);
  assert.strictEqual(r.maxDailyChunks, 3, 'COURSE_RULES-style extension point must keep working');
  assert.strictEqual(r.hardness, 'soft');
  assert.strictEqual(r.cognitiveLoad, 'high');
});

check('container matching metadata never leaks into the resolved policy', () => {
  __fakeChain = {
    chain: [node('Matris', { courseDetectionTokens: ['matris'], matchTokens: ['x'], priority: 5 }, 1)],
    leafContainer: node('Matris', { priority: 5 }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', null);
  assert.strictEqual(r.courseDetectionTokens, undefined);
  assert.strictEqual(r.matchTokens, undefined);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n5. The cascade validates what it merges');

check('a numeric 0 is treated as an untouched field, not an instruction', () => {
  __fakeChain = {
    chain: [node('Matris', { prereadMins: 0, reviewMins: 0 }, 1)],
    leafContainer: node('Matris', { prereadMins: 0 }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', 'lecture');
  // A zero-minute pre-read is not a length, so the container did not choose
  // one — the block stays automatic rather than becoming zero-length. The
  // engine then sizes it inside the band the event type declares.
  assert.strictEqual(r.prereadExplicit, false, 'a refused 0 must not count as a choice');
  assert.strictEqual(r.prereadMins, null, 'a refused 0 must not become the length');
  const placed = resolveBlockLengthMin(r, 'preread', 90, 3, classifyAcademicEvent('Föreläsning 1'));
  assert.ok(placed.durationMin >= placed.band.min && placed.durationMin <= placed.band.max,
    'the automatic length lands inside the type band, not at zero');
  assert.strictEqual(placed.source, 'auto');
});

check('but a knob marked zeroOk may legitimately be zero', () => {
  __fakeChain = {
    chain: [node('Matris', { breakDurationMin: 0, travelBufferMin: 0 }, 1)],
    leafContainer: node('Matris', { breakDurationMin: 0 }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', null);
  assert.strictEqual(r.BREAK_DURATION_MIN, 0, 'back-to-back chunks is a real choice');
  assert.strictEqual(r.TRAVEL_BUFFER_MIN, 0, 'same-building days are a real choice');
});

check('a string where a number belongs cannot reach the scheduler', () => {
  __fakeChain = {
    chain: [node('Matris', { chunkDurationMin: 'soon', maxChunks: 'lots' }, 1)],
    leafContainer: node('Matris', { chunkDurationMin: 'soon' }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', null);
  assert.strictEqual(r.CHUNK_DURATION_MIN, 50, 'falls back rather than poisoning arithmetic with NaN');
  assert.strictEqual(r.MAX_CHUNKS_PER_DAY, 4);
});

check('out-of-range values are rejected rather than clamped silently', () => {
  __fakeChain = {
    chain: [node('Matris', { chunkDurationMin: 9999, maxChunks: -5 }, 1)],
    leafContainer: node('Matris', { chunkDurationMin: 9999 }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', null);
  assert.strictEqual(r.CHUNK_DURATION_MIN, 50);
  assert.strictEqual(r.MAX_CHUNKS_PER_DAY, 4);
});

check('booleans coerce from the strings a form actually submits', () => {
  __fakeChain = {
    chain: [node('Matris', { dynamicHorizonScaling: 'false' }, 1)],
    leafContainer: node('Matris', {}, 1)
  };
  assert.strictEqual(resolvePolicy('Föreläsning 1', 'MATRIS', null).DYNAMIC_HORIZON_SCALING, false);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n6. Precedence is unchanged where it was already specified');

check('the instance override still beats the container chain', () => {
  __fakeChain = {
    chain: [node('Matris', { chunkDurationMin: 40, breakDurationMin: 12 }, 1)],
    leafContainer: node('Matris', { chunkDurationMin: 40 }, 1)
  };
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', { chunkDurationMin: 90 });
  assert.strictEqual(r.CHUNK_DURATION_MIN, 90);
  assert.strictEqual(r.BREAK_DURATION_MIN, 12, 'untouched keys still come from the chain');
});

check('the chain and leaf are still exposed for the UI', () => {
  const r = resolvePolicy('Föreläsning 1', 'MATRIS', null);
  assert.ok(Array.isArray(r.chain), 'chain must remain inspectable');
  assert.ok(r.leafContainer, 'leaf container must remain exposed');
});

console.log(`\n${passed}/${passed + failed} assertions passed`);
if (failed) process.exit(1);
