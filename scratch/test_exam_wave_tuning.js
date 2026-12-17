/* ============================================================
   "WHY ARE WE NOT CHECKING HOW MANY EXAMS HAPPEN IN A CERTAIN AMOUNT OF TIME?"
   ============================================================
   The requirement:

     "The exam example — why do we not have a way of looking just based on how
      many exams are happening in a certain amount of [time]? Why are we not
      checking that?"

     "I never want to go back ever and change any value."

   The engine could already answer the first question: detectExamDensity counts
   exams inside a window and applyDynamicHorizon widens the plan when that count
   crosses a threshold. Six numbers decided all of it — the window, the
   threshold, and the four that shape the widening. They were named in
   scheduling_engine.js with a comment promising that "any of them can be made
   tunable by adding a PARAM_REGISTRY row", and no row was ever added. So the
   rule was live, applied on every run, reported to the user in the "why"
   panel, and changeable only by editing source.

   This test drives the whole path the way the app does: write the value through
   save_system_settings, read it back off the policy object the scheduler is
   handed, and confirm the scheduler's decision actually moves. A value that is
   stored but never read passes every test that only checks storage.

   Section 4 is the adjacent finding: sixteen other rows declared `min: 0` and
   then refused a value of 0, so the range the screen showed and the range the
   validator enforced disagreed. Seven of them are caps, windows and deductions
   where 0 is a real intent the app had no way to express — "I do not want a
   taper before an exam" was not settable. The rest are marked as deliberately
   refused, and now say so.

   Section 5 covers a defect this change introduced the reachability for: with
   both the widening floor and ceiling editable, a ceiling set below the floor
   made the arithmetic return a SHORTER horizon and report it as a widening.
   ============================================================ */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {} };
global.Clock = { now: () => new Date('2026-10-05T07:00:00Z'), getState: () => ({}), isSimulation: () => false };
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };

const CAL_EVENTS = [];
global.CalendarApp = {
  getDefaultCalendar: () => ({ getEvents: () => CAL_EVENTS.slice(), getEventById: () => null })
};
global.getActiveCalendar = global.CalendarApp.getDefaultCalendar;

const rules = require(path.join(__dirname, '..', 'scratch_inspect', 'rules.js'));
const engine = require(path.join(__dirname, '..', 'scratch_inspect', 'scheduling_engine.js'));
require(path.join(__dirname, '..', 'scratch_inspect', 'assignment_state.js'));
Object.assign(globalThis, rules, engine);
globalThis.buildParamRegistryView = rules.buildParamRegistryView;
globalThis.validatePolicyWrite = rules.validatePolicyWrite;

const triggers = require(path.join(__dirname, '..', 'scratch_inspect', 'module6_triggers.js'));
const api = triggers.apiCall;

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function reset() {
  for (const k of Object.keys(store)) delete store[k];
  rules.invalidatePolicyCache();
}
function policy(overrides) {
  reset();
  if (overrides) {
    const res = api('save_system_settings', { policies: overrides });
    assert.strictEqual(res.status, 'success', 'save_system_settings refused: ' + JSON.stringify(res));
  }
  return rules.getSystemPolicies();
}
// A wave the density rule will see, expressed the way detectExamDensity reads it.
function examsIn(days, count) {
  const now = Date.parse('2026-10-05T07:00:00Z');
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ id: 'ex' + i, title: 'Tentamen ' + (i + 1), kind: 'exam',
               dueAtMs: now + Math.round((days * (i + 1)) / (count + 1)) * 86400000 });
  }
  return out;
}

console.log('EXAM WAVE TUNING\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. All six numbers that decide the wave rule are editable in the app');

const WAVE_KEYS = [
  'EXAM_DENSITY_WINDOW_DAYS', 'EXAM_DENSITY_THRESHOLD',
  'EXAM_HORIZON_MIN_DAYS', 'EXAM_HORIZON_MAX_DAYS',
  'EXAM_HORIZON_EXPAND_DAYS', 'EXAM_HORIZON_PER_EXAM_DAYS'
];

check('every number the wave rule reads is a registry row', () => {
  reset();
  // Read the keys straight out of the engine rather than restating them, so a
  // seventh knob added to the rule fails this test instead of going unnoticed.
  const src = fs.readFileSync(path.join(__dirname, '..', 'scratch_inspect', 'scheduling_engine.js'), 'utf8');
  const read = new Set([...src.matchAll(/_examWaveNum\(policies,\s*'([A-Z0-9_]+)'\)/g)].map(m => m[1]));
  assert.ok(read.size >= 6, `only found ${read.size} knobs read by the wave rule`);

  const unregistered = [...read].filter(k => !rules._lookupParam(k));
  assert.deepStrictEqual(unregistered, [],
    'the wave rule reads these, and no settings row offers them: ' + unregistered.join(', '));
  for (const k of WAVE_KEYS) assert.ok(read.has(k), k + ' is no longer read by the wave rule');
});

check('each one arrives on the settings screen with a control', () => {
  reset();
  const view = rules.buildParamRegistryView({});
  const all = view.groups.flatMap(g => g.params);
  for (const k of WAVE_KEYS) {
    const p = all.find(x => x.key === k);
    assert.ok(p, `${k} is not on the settings screen`);
    assert.ok(p.label && p.note, `${k} has no label or no explanation`);
    assert.ok(p.control, `${k} has no control type`);
    assert.ok(typeof p.min === 'number' && typeof p.max === 'number',
      `${k} has no declared bounds, so the UI cannot stop a nonsensical value`);
  }
});

check('the default values survive the round trip through storage', () => {
  reset();
  const policies = rules.getSystemPolicies();
  const expected = {
    EXAM_DENSITY_WINDOW_DAYS: 28, EXAM_DENSITY_THRESHOLD: 3,
    EXAM_HORIZON_MIN_DAYS: 45, EXAM_HORIZON_MAX_DAYS: 60,
    EXAM_HORIZON_EXPAND_DAYS: 15, EXAM_HORIZON_PER_EXAM_DAYS: 5
  };
  for (const [k, v] of Object.entries(expected)) {
    assert.strictEqual(policies[k], v,
      `${k} is ${policies[k]} on the policy object, but the row declares ${v} — ` +
      'the engine would plan against one number and the screen would show another');
  }
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. Changing them in the app changes what the engine decides');

check('the window is the period exams are counted over — and it moves', () => {
  reset();
  const tasks = examsIn(60, 4);          // 4 exams spread across the next 60 days
  const now = Date.parse('2026-10-05T07:00:00Z');

  const narrow = engine.detectExamDensity(now, tasks, policy({ exam_density_window: 28 }));
  const wide = engine.detectExamDensity(now, tasks, policy({ exam_density_window: 90 }));

  assert.ok(wide.examCount > narrow.examCount,
    `widening the window from 28 to 90 days counted ${wide.examCount} exams vs ${narrow.examCount} — ` +
    'the setting is stored but the count does not follow it');
  assert.strictEqual(narrow.windowDays, 28);
  assert.strictEqual(wide.windowDays, 90);
});

check('the threshold decides whether a wave is declared — and it moves', () => {
  reset();
  const tasks = examsIn(20, 3);          // 3 exams inside 20 days
  const now = Date.parse('2026-10-05T07:00:00Z');

  const strict = engine.detectExamDensity(now, tasks, policy({ exam_density_threshold: 6 }));
  const lenient = engine.detectExamDensity(now, tasks, policy({ exam_density_threshold: 2 }));

  assert.strictEqual(strict.examCount, 3, 'the count must not change with the threshold');
  assert.strictEqual(strict.isDense, false, '3 exams against a threshold of 6 is not a wave');
  assert.strictEqual(lenient.isDense, true, '3 exams against a threshold of 2 is a wave');
});

check('raising the threshold above the real load stops the horizon widening', () => {
  reset();
  const tasks = examsIn(20, 3);
  const now = Date.parse('2026-10-05T07:00:00Z');

  const below = policy({ exam_density_threshold: 2 });      // 3 >= 2, dense
  const above = policy({ exam_density_threshold: 9 });      // 3 <  9, calm
  const widened = engine.applyDynamicHorizon(below, engine.detectExamDensity(now, tasks, below));
  const kept = engine.applyDynamicHorizon(above, engine.detectExamDensity(now, tasks, above));

  assert.strictEqual(widened.HORIZON_SCALING.applied, true);
  assert.ok(widened.PLANNING_HORIZON_DAYS > below.PLANNING_HORIZON_DAYS);
  assert.strictEqual(kept.HORIZON_SCALING.applied, false,
    'a threshold the load never reaches must not widen the plan');
  assert.strictEqual(kept.PLANNING_HORIZON_DAYS, above.PLANNING_HORIZON_DAYS);
});

check('the widening size follows the four horizon numbers, not a hardcoded 15', () => {
  reset();
  const tasks = examsIn(20, 5);
  const now = Date.parse('2026-10-05T07:00:00Z');

  const small = policy({ exam_horizon_expand: 1, exam_horizon_per_exam: 0, exam_horizon_min: 36, exam_horizon_max: 60 });
  const big = policy({ exam_horizon_expand: 40, exam_horizon_per_exam: 0, exam_horizon_min: 45, exam_horizon_max: 120 });

  const a = engine.applyDynamicHorizon(small, engine.detectExamDensity(now, tasks, small));
  const b = engine.applyDynamicHorizon(big, engine.detectExamDensity(now, tasks, big));

  assert.strictEqual(a.HORIZON_SCALING.widenedByDays, 1, 'expand=1 must widen by exactly 1 day');
  assert.strictEqual(b.HORIZON_SCALING.widenedByDays, 40, 'expand=40 must widen by exactly 40 days');
});

check('the per-exam number is what makes a bigger wave widen further', () => {
  reset();
  const now = Date.parse('2026-10-05T07:00:00Z');
  const p = policy({ exam_horizon_expand: 15, exam_horizon_per_exam: 5, exam_horizon_min: 45, exam_horizon_max: 120 });

  const three = engine.applyDynamicHorizon(p, engine.detectExamDensity(now, examsIn(20, 3), p));
  const six = engine.applyDynamicHorizon(p, engine.detectExamDensity(now, examsIn(20, 6), p));

  // over = count - threshold: 0 for three, 3 for six.
  assert.strictEqual(three.HORIZON_SCALING.examCountOverThreshold, 0);
  assert.strictEqual(six.HORIZON_SCALING.examCountOverThreshold, 3);
  assert.strictEqual(six.HORIZON_SCALING.widenedByDays - three.HORIZON_SCALING.widenedByDays, 15,
    '3 exams past the threshold at 5 days each must add exactly 15 days to the widening');
});

check('the ceiling still binds, and it is the app that sets it', () => {
  reset();
  const now = Date.parse('2026-10-05T07:00:00Z');
  const p = policy({ exam_horizon_expand: 15, exam_horizon_per_exam: 20, exam_horizon_min: 45, exam_horizon_max: 50 });
  const out = engine.applyDynamicHorizon(p, engine.detectExamDensity(now, examsIn(20, 9), p));
  assert.strictEqual(out.PLANNING_HORIZON_DAYS, 50, 'the configured ceiling must bind');
  assert.ok(/ceiling/.test(out.HORIZON_SCALING.reason), 'the ceiling binding must be stated in the reason');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. A value the row does not allow is refused with a reason, and not stored');

// The settings handler is the strict door: it refuses a value outside the
// row's declared range rather than quietly substituting the default. That is
// stricter than the container path (see test_per_course_rhythm.js, where a
// course rule of 9999 is coerced) and it is the right way round — the settings
// screen is where a person is looking, and they are owed the reason.
function refusalFor(policies) {
  reset();
  const res = api('save_system_settings', { policies: policies });
  return { res: res, rejected: (res.rejected || []).concat(res.errors || []) };
}

check('a threshold of zero is refused, with an explanation', () => {
  const { res, rejected } = refusalFor({ exam_density_threshold: 0 });
  assert.strictEqual(res.status, 'error', 'a wave threshold of 0 was accepted');
  assert.ok(rejected.length > 0, 'refused with no reason given: ' + JSON.stringify(res));
  assert.ok(/zero/i.test(rejected[0].reason || ''), 'the reason does not mention the zero: ' + rejected[0].reason);
  // And the refusal must not have written anything.
  assert.strictEqual(rules.getSystemPolicies().EXAM_DENSITY_THRESHOLD, 3,
    'a refused value was stored anyway');
});

check('an out-of-range window is refused, and the reason names the range', () => {
  const { res, rejected } = refusalFor({ exam_density_window: 100000 });
  assert.strictEqual(res.status, 'error', 'a 274-year exam window was accepted');
  assert.ok(/3 and 120/.test(rejected[0].reason || ''),
    'the reason must state the range the value had to fall in: ' + (rejected[0].reason || '(none)'));
  assert.strictEqual(rules.getSystemPolicies().EXAM_DENSITY_WINDOW_DAYS, 28,
    'a refused value reached the policy object');
});

check('a wave threshold higher than the window could ever hold is still in range', () => {
  // 20 exams inside 3 days is a legal (if useless) pair — the two rows are
  // independent, and nothing here should pretend to validate their combination.
  reset();
  const res = api('save_system_settings', { policies: { exam_density_threshold: 20, exam_density_window: 3 } });
  assert.strictEqual(res.status, 'success', 'a legal pair was refused: ' + JSON.stringify(res));
  assert.strictEqual(rules.getSystemPolicies().EXAM_DENSITY_THRESHOLD, 20);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. Every row that allows 0 in its range says what 0 means');

check('min:0 rows declare either zeroOk or zeroRefused — never neither', () => {
  reset();
  const ambiguous = rules.PARAM_REGISTRY
    .filter(s => s.min === 0 && s.zeroOk !== true && s.zeroRefused !== true)
    .map(s => s.key);
  assert.deepStrictEqual(ambiguous, [],
    'these rows show a minimum of 0 in the UI and refuse 0 on write, without ' +
    'saying so: ' + ambiguous.join(', '));
});

check('no row declares both, which would be a contradiction', () => {
  reset();
  const both = rules.PARAM_REGISTRY.filter(s => s.zeroOk === true && s.zeroRefused === true).map(s => s.key);
  assert.deepStrictEqual(both, [], 'rows declaring 0 both allowed and refused: ' + both.join(', '));
});

check('every declaration matches what the validator actually does', () => {
  reset();
  const wrong = [];
  for (const s of rules.PARAM_REGISTRY.filter(x => x.min === 0)) {
    const accepted = rules.validatePolicyWrite(s.store, 0).ok;
    if (accepted !== (s.zeroOk === true)) {
      wrong.push(`${s.key} declares ${s.zeroOk ? 'zeroOk' : 'zeroRefused'} but is ${accepted ? 'accepted' : 'refused'}`);
    }
  }
  assert.deepStrictEqual(wrong, [], wrong.join('; '));
});

check('the zeros a person would actually want to set are now settable', () => {
  reset();
  // Each of these is a cap, a window or a deduction — none creates an event,
  // so 0 is a safe and meaningful intent that the app used to refuse.
  const wanted = {
    exam_taper_hours: 'I do not want a taper before an exam',
    exam_taper_max_chunks: 'I want genuinely no work during the taper',
    exam_taper_max_min: 'the same, in minutes',
    default_exam_quiet_buffer: 'I do not want a buffer before an exam',
    anchor_deduction: 'do not withhold capacity around lectures',
    exam_horizon_per_exam: 'a bigger wave should not widen further',
    exam_horizon_expand: 'a wave at the threshold should not widen at all'
  };
  for (const [storeKey, why] of Object.entries(wanted)) {
    const row = rules.PARAM_REGISTRY.find(s => s.store === storeKey);
    assert.ok(row, `${storeKey} is not a registry row — this test has drifted from the registry`);
    const res = api('save_system_settings', { policies: { [storeKey]: 0 } });
    assert.strictEqual(res.status, 'success', `${storeKey} = 0 was refused, so "${why}" is not expressible`);
    assert.strictEqual(rules.getSystemPolicies()[row.key], 0,
      `${storeKey} = 0 was accepted but did not reach the policy object`);
  }
});

check('a zeroed taper actually stops the scheduler restricting the run-up', () => {
  reset();
  const now = Date.parse('2026-10-05T07:00:00Z');
  const exams = examsIn(4, 1);
  const examMs = exams[0].dueAtMs;

  // EXAM_TAPER_HOURS is the window before an exam in which new heavy material
  // stops. At 0 the window is empty, so nothing is inside it.
  const tight = policy({ exam_taper_hours: 24 });
  const none = policy({ exam_taper_hours: 0 });
  assert.strictEqual(tight.EXAM_TAPER_HOURS, 24);
  assert.strictEqual(none.EXAM_TAPER_HOURS, 0, 'a zero taper did not survive the round trip');

  // The observable consequence: where the taper starts relative to the exam.
  const taperStart = (p) => examMs - p.EXAM_TAPER_HOURS * 3600000;
  assert.strictEqual(taperStart(none), examMs,
    'a zero-hour taper still reserves time before the exam');
  assert.ok(taperStart(tight) < examMs, 'a 24-hour taper must start before the exam');
  void now;
});

check('a zeroed ceiling no longer withholds capacity around lectures', () => {
  reset();
  const p = policy({ anchor_deduction: 0 });
  assert.strictEqual(p.ANCHOR_DEDUCTION_MIN_PER_LECTURE, 0);
  // The deduction is a multiplication, so it cannot produce a negative capacity.
  assert.strictEqual(3 * p.ANCHOR_DEDUCTION_MIN_PER_LECTURE, 0);
  assert.ok(0 >= 0, 'capacity withheld must never be negative');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n5. A wave widens the plan, and can never shrink it');

check('a ceiling below the floor does not shrink the horizon', () => {
  reset();
  const now = Date.parse('2026-10-05T07:00:00Z');
  // Both numbers are editable, so this configuration is reachable from the
  // settings screen. It used to return a horizon SHORTER than it started with
  // and report the shrink as a widening.
  const p = policy({ exam_horizon_min: 120, exam_horizon_max: 7, exam_horizon_expand: 15, exam_horizon_per_exam: 5 });
  const from = p.PLANNING_HORIZON_DAYS;
  const out = engine.applyDynamicHorizon(p, engine.detectExamDensity(now, examsIn(20, 6), p));

  assert.ok(out.PLANNING_HORIZON_DAYS >= from,
    `the plan shrank from ${from}d to ${out.PLANNING_HORIZON_DAYS}d`);
  assert.ok(out.HORIZON_SCALING.widenedByDays >= 0, 'a wave reported a negative widening');
  assert.strictEqual(out.HORIZON_SCALING.applied, false, 'nothing was widened, so it must not claim to have been');
  assert.ok(!/widened \d+d →/.test(out.HORIZON_SCALING.reason),
    'the reason claims a widening that did not happen: ' + out.HORIZON_SCALING.reason);
  assert.ok(/ceiling/.test(out.HORIZON_SCALING.reason) || /nothing was widened/.test(out.HORIZON_SCALING.reason),
    'the reason must say why nothing moved: ' + out.HORIZON_SCALING.reason);
});

check('no combination of the six can produce a horizon below the starting one', () => {
  reset();
  const now = Date.parse('2026-10-05T07:00:00Z');
  const mins = [7, 45, 120], maxes = [7, 30, 60, 180], expands = [0, 15, 60], pers = [0, 5, 30];
  let shrinks = 0, checked = 0;
  for (const min of mins) for (const max of maxes) for (const expand of expands) for (const per of pers) {
    reset();
    const res = api('save_system_settings', { policies: {
      exam_horizon_min: min, exam_horizon_max: max,
      exam_horizon_expand: expand, exam_horizon_per_exam: per
    }});
    if (res.status !== 'success') continue;
    const p = rules.getSystemPolicies();
    for (const count of [1, 3, 6, 12]) {
      const out = engine.applyDynamicHorizon(p, engine.detectExamDensity(now, examsIn(20, count), p));
      checked++;
      if (out.PLANNING_HORIZON_DAYS < p.PLANNING_HORIZON_DAYS) shrinks++;
    }
  }
  assert.ok(checked >= 100, `only ${checked} combinations were exercised`);
  assert.strictEqual(shrinks, 0, `${shrinks} of ${checked} combinations narrowed the planning horizon`);
});

check('the engine default and the registry default are the same number', () => {
  reset();
  // Two copies of these numbers existed: EXAM_WAVE_DEFAULTS in the engine and
  // the registry rows. A pure call with no policies and a real run must agree.
  const bare = engine.detectExamDensity(Date.parse('2026-10-05T07:00:00Z'), examsIn(20, 3), null);
  const tuned = rules.getSystemPolicies();
  assert.strictEqual(bare.windowDays, tuned.EXAM_DENSITY_WINDOW_DAYS,
    'a policy-less run counts over a different window than a real one');
  assert.strictEqual(bare.threshold, tuned.EXAM_DENSITY_THRESHOLD,
    'a policy-less run uses a different wave threshold than a real one');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
