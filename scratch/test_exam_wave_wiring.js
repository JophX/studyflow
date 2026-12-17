/* ============================================================
   "WHY ARE WE NOT CHECKING HOW MANY EXAMS ARE HAPPENING?"
   ============================================================
   The question:

     "The exam example — why do we not have a way of looking just based on how
      many exams are happening in a certain amount of [time]? Why are we not
      checking that?"

   We were checking it. `detectExamDensity` has existed at scheduling_engine.js
   and counts exactly that: exams with `daysAway <= EXAM_DENSITY_WINDOW_DAYS`
   against `EXAM_DENSITY_THRESHOLD`. It even has registry rows, so both numbers
   are editable in the app.

   The check was reading numbers the user did not choose. `computeSchedule`
   called it as

     detectExamDensity(nowMs, tasks)

   with no third argument, so `_examWaveNum` found nothing on `policies`, fell
   through to the registry row's *default*, and counted over 28 days against a
   threshold of 3 no matter what was stored — while `handleExplainPlan` passed
   the policies and reported the window the user had set. Setting "Exam wave
   window" to 90 gave a panel that said 90 and a scheduler that used 28.

   Two more links in the same chain were broken and are covered here: the
   `DYNAMIC_HORIZON_SCALING` switch was saved and read by nothing, and the
   horizon decision was computed inside `computeSchedule` and then dropped, so
   the panel had to re-derive it — the one thing that lets two screens disagree.

   And a fourth, which decides whether any of it fires on real data:
   `getSystemHomeworkList` strips `[EXAM]` out of the title it returns and never
   carried `kind`, so an exam whose name lacks the words "tenta"/"dugga" reached
   the planner as an ordinary task and was not counted at all.
   ============================================================ */

const assert = require('assert');
const fs = require('fs');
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
global.Clock = { now: () => new Date('2026-10-05T07:00:00Z'), getState: () => ({}), isSimulation: () => false };

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');
const rules = require(path.join(INSPECT, 'rules.js'));
const engine = require(path.join(INSPECT, 'scheduling_engine.js'));
Object.assign(globalThis, rules, engine);
const explainer = require(path.join(INSPECT, 'plan_explainer.js'));
Object.assign(globalThis, explainer);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}

const DAY = 86400000;
const BASE_DAY_MS = new Date(2026, 9, 5, 0, 0, 0).getTime();
const NOW_MS = BASE_DAY_MS + 9 * 3600000;

/** An exam due `days` from now, named so nothing but `kind` identifies it. */
function exam(id, days, hours) {
  return {
    id: id, course: 'MATRIS', title: 'Skriftlig omprovning ' + id,
    kind: 'exam', dueAtMs: NOW_MS + days * DAY,
    estHours: hours, remainingHours: hours, completedChunks: 0, maxDailyChunks: 2
  };
}

/** A full run, so the assertion is about the scheduler and not a helper. */
function run(tasks, policies) {
  const capacity = buildCapacityVector([], NOW_MS, 90, policies);
  return computeSchedule({
    nowMs: NOW_MS,
    materializationHorizonMs: NOW_MS + 72 * 3600000,
    capacityVector: capacity,
    tasks: tasks,
    existingBlocks: [], calendarEvents: [],
    policies: policies
  });
}

console.log('EXAM WAVE WIRING\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. The scheduler counts exams over the window the user set');

check('the scheduler uses the stored exam-wave window, not the registry default', () => {
  // Three exams inside 90 days and outside 28. With the default window the
  // count is 0 and nothing widens; with the user's 90 the count is 3.
  const tasks = [exam('e1', 40, 8), exam('e2', 50, 8), exam('e3', 60, 8)];

  const narrow = run(tasks, rules.getSystemPolicies());
  assert.strictEqual(narrow.horizonScaling.densityWindowDays, 28,
    'the default window should be the registry default of 28');
  assert.strictEqual(narrow.horizonScaling.examCount, 0,
    'no exam is inside 28 days, so none should be counted');

  const widePolicies = Object.assign({}, rules.getSystemPolicies(), { EXAM_DENSITY_WINDOW_DAYS: 90 });
  const wide = run(tasks, widePolicies);
  assert.strictEqual(wide.horizonScaling.densityWindowDays, 90,
    'the scheduler did not use the stored 90-day window — it is reading the registry default');
  assert.strictEqual(wide.horizonScaling.examCount, 3,
    'all three exams are inside 90 days and must be counted');
  assert.strictEqual(wide.horizonScaling.applied, true,
    'three exams in the window is a wave at the default threshold, so the horizon should widen');
});

check('the scheduler uses the stored threshold, not the registry default', () => {
  const tasks = [exam('e1', 10, 8), exam('e2', 12, 8), exam('e3', 14, 8)];

  const atThree = run(tasks, Object.assign({}, rules.getSystemPolicies(), { EXAM_DENSITY_THRESHOLD: 3 }));
  assert.strictEqual(atThree.horizonScaling.applied, true, '3 exams meet a threshold of 3');

  const atFive = run(tasks, Object.assign({}, rules.getSystemPolicies(), { EXAM_DENSITY_THRESHOLD: 5 }));
  assert.strictEqual(atFive.horizonScaling.examCount, 3, 'the count does not depend on the threshold');
  assert.strictEqual(atFive.horizonScaling.applied, false,
    '3 exams do not meet a threshold of 5 — raising the threshold must make the engine react less often');
});

check('an exam the user asked about is counted even without the magic words in its name', () => {
  // `isExamTask` falls back to a title regex. This title contains none of the
  // words it looks for, so only `kind` can identify it.
  const t = exam('e1', 5, 8);
  assert.ok(!/tenta|dugga|exam/i.test(t.title), 'the fixture must not be recognisable by title');
  assert.strictEqual(isExamTask(t), true, 'kind: "exam" must be enough on its own');

  const res = run([t, exam('e2', 6, 8), exam('e3', 7, 8)],
    Object.assign({}, rules.getSystemPolicies(), { EXAM_DENSITY_THRESHOLD: 3 }));
  assert.strictEqual(res.horizonScaling.examCount, 3, 'all three are exams and all three must count');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. The switch that was saved and read by nothing');

check('turning exam-wave scaling off actually stops the widening', () => {
  const tasks = [exam('e1', 10, 8), exam('e2', 12, 8), exam('e3', 14, 8)];
  const on = run(tasks, rules.getSystemPolicies());
  assert.strictEqual(on.horizonScaling.applied, true, 'the wave should widen by default');

  const off = run(tasks, Object.assign({}, rules.getSystemPolicies(), { DYNAMIC_HORIZON_SCALING: false }));
  assert.strictEqual(off.horizonScaling.applied, false,
    'the switch was saved, shown and honoured by nothing — turning it off changed nothing');
  assert.strictEqual(off.horizonScaling.toDays, off.horizonScaling.fromDays,
    'with scaling off the horizon must be left exactly where it was');
  assert.ok(/switched off/.test(off.horizonScaling.reason),
    'the reason must say why nothing widened: ' + off.horizonScaling.reason);
});

check('a stored false survives the read', () => {
  // The mirror of the sleep bug: a false value is falsy, and a `||` read of it
  // would silently turn the switch back on.
  assert.strictEqual(engine._policyFlag({ DYNAMIC_HORIZON_SCALING: false }, 'DYNAMIC_HORIZON_SCALING', true), false);
  assert.strictEqual(engine._policyFlag({ DYNAMIC_HORIZON_SCALING: true }, 'DYNAMIC_HORIZON_SCALING', false), true);
  assert.strictEqual(engine._policyFlag({}, 'DYNAMIC_HORIZON_SCALING', true), true, 'absent takes the default');
  assert.strictEqual(engine._policyFlag({ DYNAMIC_HORIZON_SCALING: 'false' }, 'DYNAMIC_HORIZON_SCALING', true), false,
    'a stringified false from storage must still read as false');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. The panel reports the decision the scheduler made');

check('the engine hands back the horizon decision it used', () => {
  // It computed HORIZON_SCALING and then dropped it, so the panel re-derived
  // the widening for display — which is how a card announces a horizon the
  // scheduler never used.
  const res = run([exam('e1', 40, 8), exam('e2', 50, 8), exam('e3', 60, 8)],
    Object.assign({}, rules.getSystemPolicies(), { EXAM_DENSITY_WINDOW_DAYS: 90 }));
  assert.ok(res.horizonScaling, 'computeSchedule returned no horizonScaling');
  assert.strictEqual(res.horizonScaling.applied, true);
  assert.ok(res.horizonScaling.toDays > res.horizonScaling.fromDays,
    'the reported horizon must be the widened one');
  assert.strictEqual(res.effectivePolicies.PLANNING_HORIZON_DAYS, res.horizonScaling.toDays,
    'the effective policies and the reported decision must agree');
});

check('the explanation and the scheduler count the same exams in the same window', () => {
  const tasks = [exam('e1', 40, 8), exam('e2', 50, 8), exam('e3', 60, 8)];
  const policies = Object.assign({}, rules.getSystemPolicies(), { EXAM_DENSITY_WINDOW_DAYS: 90 });

  const res = run(tasks, policies);
  const plan = explainPlan({
    nowMs: NOW_MS, tasks: tasks,
    capacityVector: buildCapacityVector([], NOW_MS, 90, policies),
    policies: policies, resolvedPolicy: null
  });

  assert.strictEqual(plan.density.windowDays, res.horizonScaling.densityWindowDays,
    'the panel and the scheduler disagree about the window');
  assert.strictEqual(plan.density.examCount, res.horizonScaling.examCount,
    'the panel and the scheduler disagree about how many exams are in it');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. "If I add an exam, how do I know it will get space?"');

check('an exam that carries only remaining hours still gets a verdict', () => {
  // The live task records carry `remainingHours`, not `remainingChunks` and not
  // `estHours`. Demand was underivable for every one of them, so the card
  // answered "Not enough information" for every exam — the single question the
  // panel exists to answer.
  const policies = rules.getSystemPolicies();
  const examTask = {
    id: 'e1', course: 'MATRIS', title: 'Skriftlig omprovning',
    kind: 'exam', dueAtMs: NOW_MS + 20 * DAY, remainingHours: 12
  };
  const plan = explainPlan({
    nowMs: NOW_MS, tasks: [examTask],
    capacityVector: buildCapacityVector([], NOW_MS, 60, policies),
    policies: policies, resolvedPolicy: null
  });
  const row = plan.allocation.exams[0];
  assert.ok(row, 'the exam did not reach the allocation card at all');
  assert.notStrictEqual(row.verdict, 'unknown',
    'the exam has an hour estimate and must be projected, not shrugged at');
  assert.ok(row.chunksNeeded > 0, 'the demand must be a positive number of chunks');
});

check('a demand in hours is converted with the chunk length in force', () => {
  const policies = Object.assign({}, rules.getSystemPolicies(), { CHUNK_DURATION_MIN: 25 });
  const plan = explainPlan({
    nowMs: NOW_MS,
    tasks: [{ id: 'e1', course: 'MATRIS', title: 'T', kind: 'exam',
              dueAtMs: NOW_MS + 20 * DAY, remainingHours: 10 }],
    capacityVector: buildCapacityVector([], NOW_MS, 60, policies),
    policies: policies, resolvedPolicy: null
  });
  // 10 hours is 600 minutes; at 25 minutes a chunk that is 24 chunks. Reading
  // the default 50 would say 12 — the panel would then be measuring a plan
  // built at a different granularity than the one it describes.
  assert.strictEqual(plan.allocation.exams[0].chunksNeeded, 24,
    'the conversion did not use the chunk length in force');
});

check('a stringified hour count is no longer silently unusable', () => {
  // `_peNum` accepts numbers only, and `getSystemHomeworkList` emitted
  // `remainingHours: x.toFixed(1)`. A record that reverts to a string must be
  // caught here rather than quietly becoming "unknown" again.
  const src = fs.readFileSync(path.join(INSPECT, 'module6_triggers.js'), 'utf8');
  const list = src.slice(src.indexOf('function getSystemHomeworkList'));
  assert.ok(!/remainingHours:\s*[^,\n]*\.toFixed\(/.test(list),
    'getSystemHomeworkList must emit remainingHours as a number, not a string');
  assert.ok(/kind:\s*tRec\.kind/.test(list) && /kind:\s*isEx/.test(list),
    'the task records must carry kind so an exam is recognisable without its title');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
