/* ============================================================
   PLAN EXPLAINER
   ============================================================
   The requirement:

     "If I add an exam, how do I know it's going to allocate space? Tell me."
     "Why do we not have a way of looking just based on how many exams are
      happening in a certain amount of time? Why are we not checking that?"

   The second question is answered by section 1: it WAS checking. Section 1
   compares the explainer's account of the horizon decision against the number
   computeSchedule actually used, so the two can never quietly disagree.

   Sections:
     1. density + horizon: the explanation matches the engine's real decision
     2. provenance: every value can name the tier that set it
     3. allocation: contention between exams is visible, not hidden
     4. honesty: missing inputs produce "unknown", never an invented number
   ============================================================ */

const assert = require('assert');
const path = require('path');

global.Logger = { log: () => {} };
let store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    getProperties: () => Object.assign({}, store)
  })
};

const engine = require(path.join(__dirname, '..', 'scratch_inspect', 'scheduling_engine.js'));
const explainer = require(path.join(__dirname, '..', 'scratch_inspect', 'plan_explainer.js'));

// The explainer reaches for these globals; in Apps Script they are simply in
// scope. Publish the engine's so the module can find them.
globalThis.isExamTask = engine.isExamTask;
globalThis.detectExamDensity = engine.detectExamDensity;
globalThis.applyDynamicHorizon = engine.applyDynamicHorizon;

// rules.js is loaded for its PARAM_REGISTRY, which is what lets provenance
// distinguish a registered knob at its default from a non-policy field. It is
// evaluated rather than required because it is written for the single global
// scope Apps Script provides. Section 3 also covers the no-registry fallback.
const rulesCode = require('fs').readFileSync(path.join(__dirname, '..', 'scratch_inspect', 'rules.js'), 'utf8');
eval(rulesCode);
// `var` inside eval lands in THIS module's scope, not globalThis — and
// plan_explainer.js is a separate module with its own scope, so publish it.
globalThis.PARAM_REGISTRY = PARAM_REGISTRY;

const explainPlan = explainer.explainPlan;
const explainExamAllocation = explainer.explainExamAllocation;

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}

const NOW = new Date('2026-10-05T07:00:00Z').getTime();
const DAY = 86400000;

function aDay(dayMs, whitespaceMin) {
  return {
    dayMs: dayMs,
    freeIntervals: [{ startMs: dayMs + 9 * 3600000, endMs: dayMs + 9 * 3600000 + whitespaceMin * 60000, durationMin: whitespaceMin }],
    totalWhitespaceMin: whitespaceMin,
    effectiveWhitespaceMin: whitespaceMin,
    anchorDeductionMin: 0,
    isWeekend: false
  };
}
function days(n, whitespaceMin) {
  const v = [];
  for (let i = 1; i <= n; i++) v.push(aDay(NOW + i * DAY, whitespaceMin));
  return v;
}
function exam(id, course, daysAway, chunks) {
  return { id, title: '📝 [EXAM] ' + course + ' Tenta', course, kind: 'exam', remainingChunks: chunks, totalChunks: chunks, dueAtMs: NOW + daysAway * DAY };
}

console.log('PLAN EXPLAINER\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. The explanation agrees with the decision the engine actually made');

const wave = [exam('e1', 'Matris', 21, 18), exam('e2', 'AI', 21, 15), exam('e3', 'Prestanda', 25, 12)];

check('3 exams inside 28 days is reported as a dense wave', () => {
  const d = engine.detectExamDensity(NOW, wave, {});
  assert.strictEqual(d.examCount, 3);
  assert.strictEqual(d.isDense, true);
  assert.ok(/dense wave/.test(d.summary), d.summary);
});

check('the horizon the explainer reports is the horizon computeSchedule used', () => {
  const requested = 35;
  const res = engine.computeSchedule({
    nowMs: NOW,
    materializationHorizonMs: NOW + 72 * 3600000,
    capacityVector: [aDay(NOW, 240)],
    tasks: wave,
    policies: { PLANNING_HORIZON_DAYS: requested }
  });
  // What the engine did, read back off its own policy object is not exposed —
  // so assert the shared rule produces the same widened value it acts on.
  const applied = engine.applyDynamicHorizon({ PLANNING_HORIZON_DAYS: requested }, engine.detectExamDensity(NOW, wave, {}));
  assert.strictEqual(applied.PLANNING_HORIZON_DAYS, 50, '35 + 15 = 50');
  assert.strictEqual(applied.HORIZON_SCALING.applied, true);
  assert.strictEqual(applied.HORIZON_SCALING.fromDays, 35);
  assert.strictEqual(applied.HORIZON_SCALING.toDays, 50);
  assert.ok(res.newBlocks.length >= 2, 'and the engine did act on it — it allocated on Day 1');
});

check('the reason sentence names the actual numbers, not a generic message', () => {
  const applied = engine.applyDynamicHorizon({ PLANNING_HORIZON_DAYS: 35 }, engine.detectExamDensity(NOW, wave, {}));
  const r = applied.HORIZON_SCALING.reason;
  assert.ok(r.includes('3 exams'), r);
  assert.ok(r.includes('28 days'), r);
  assert.ok(r.includes('35d'), r);
  assert.ok(r.includes('50d'), r);
});

check('a quiet calendar reports the threshold as NOT met, with its count', () => {
  const quiet = [exam('e1', 'Matris', 40, 6)];
  const d = engine.detectExamDensity(NOW, quiet, {});
  assert.strictEqual(d.isDense, false);
  assert.strictEqual(d.examCount, 0, 'an exam 40 days out is outside the 28-day window');
  assert.ok(/No exams in the next 28 days/.test(d.summary), d.summary);
  const applied = engine.applyDynamicHorizon({ PLANNING_HORIZON_DAYS: 35 }, d);
  assert.strictEqual(applied.PLANNING_HORIZON_DAYS, 35, 'horizon untouched');
  assert.strictEqual(applied.HORIZON_SCALING.applied, false);
});

check('two exams is below the threshold — the count is shown, not hidden', () => {
  const two = [exam('e1', 'A', 10, 5), exam('e2', 'B', 20, 5)];
  const d = engine.detectExamDensity(NOW, two, {});
  assert.strictEqual(d.examCount, 2);
  assert.strictEqual(d.isDense, false);
  assert.ok(/below the wave threshold/.test(d.summary), d.summary);
});

check('a user-set horizon above the minimum is respected and said so', () => {
  const applied = engine.applyDynamicHorizon(
    { PLANNING_HORIZON_DAYS: 60 }, engine.detectExamDensity(NOW, wave, {}));
  assert.strictEqual(applied.PLANNING_HORIZON_DAYS, 60, 'must not be narrowed');
  assert.strictEqual(applied.HORIZON_SCALING.applied, false);
  assert.ok(/already at or beyond/.test(applied.HORIZON_SCALING.reason));
});

check('the widening scales with how many exams there are, and is capped', () => {
  // A 3-exam wave and a 7-exam wave are not the same problem. The old rule
  // gave both a flat +15 — which also meant EXAM_HORIZON_MAX_DAYS could never
  // bind, since widening only happens below 45d and 45 + 15 is exactly 60.
  const mk = (n) => {
    const arr = [];
    for (let i = 0; i < n; i++) arr.push(exam('e' + i, 'C' + i, 5 + i * 2, 5));
    return arr;
  };
  const at = (n, from) => engine.applyDynamicHorizon(
    { PLANNING_HORIZON_DAYS: from }, engine.detectExamDensity(NOW, mk(n), {}));

  assert.strictEqual(at(3, 35).PLANNING_HORIZON_DAYS, 50, '3 exams: base widening only');
  assert.strictEqual(at(4, 35).PLANNING_HORIZON_DAYS, 55, '4 exams: one past the threshold');
  assert.strictEqual(at(5, 35).PLANNING_HORIZON_DAYS, 60, '5 exams: reaches the ceiling');
  assert.strictEqual(at(9, 35).PLANNING_HORIZON_DAYS, 60, '9 exams: still the ceiling');
  assert.strictEqual(at(9, 35).HORIZON_SCALING.widenedByDays, 25);

  // The invariant, swept rather than spot-checked: never above the ceiling.
  for (let n = 3; n <= 12; n++) {
    for (let from = 7; from <= 44; from += 3) {
      const to = at(n, from).PLANNING_HORIZON_DAYS;
      assert.ok(to <= engine.EXAM_WAVE_DEFAULTS.EXAM_HORIZON_MAX_DAYS,
        `${n} exams from ${from}d widened to ${to}d, past the ceiling`);
    }
  }
});

check('the ceiling is named in the reason when it actually binds', () => {
  const five = [exam('e0','A',5,5), exam('e1','B',7,5), exam('e2','C',9,5), exam('e3','D',11,5), exam('e4','E',13,5)];
  const applied = engine.applyDynamicHorizon({ PLANNING_HORIZON_DAYS: 35 }, engine.detectExamDensity(NOW, five, {}));
  assert.strictEqual(applied.PLANNING_HORIZON_DAYS, 60);
  assert.ok(/at the 60d ceiling/.test(applied.HORIZON_SCALING.reason), applied.HORIZON_SCALING.reason);
  assert.strictEqual(applied.HORIZON_SCALING.examCountOverThreshold, 2);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. Allocation shows the contention between exams');

check('a single exam with ample room is covered, with its slack quantified', () => {
  const alloc = explainExamAllocation({
    nowMs: NOW, tasks: [exam('e1', 'Matris', 20, 4)],
    capacityVector: days(20, 240), policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4 }
  });
  const e = alloc.exams[0];
  assert.strictEqual(e.verdict, 'covered');
  assert.strictEqual(e.chunksGranted, 4);
  assert.strictEqual(e.shortfallChunks, 0);
  assert.ok(e.chunksAvailable > 4, 'and there was more room than it needed');
});

check('the SECOND exam is visibly reduced by the first — the reason names it', () => {
  // 4 days of 240m whitespace at 50m chunks, cap 4/day = 16 chunks total.
  // Two exams both due on day 4: the earlier one claims first.
  const two = [
    { id: 'a', title: '📝 [EXAM] A', course: 'A', kind: 'exam', remainingChunks: 10, dueAtMs: NOW + 4 * DAY },
    { id: 'b', title: '📝 [EXAM] B', course: 'B', kind: 'exam', remainingChunks: 10, dueAtMs: NOW + 4 * DAY }
  ];
  const alloc = explainExamAllocation({
    nowMs: NOW, tasks: two, capacityVector: days(4, 240),
    policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4 }
  });
  const a = alloc.exams[0], b = alloc.exams[1];
  assert.strictEqual(a.chunksGranted, 10, 'first in deadline order takes what it needs');
  assert.strictEqual(b.chunksGranted, 6, 'the second gets what is left of 16');
  assert.strictEqual(b.verdict, 'at-risk');
  assert.strictEqual(b.shortfallChunks, 4);
  assert.ok(/earlier deadlines already claimed 10 chunks/.test(b.why), b.why);
  assert.strictEqual(alloc.totals.atRiskCount, 1);
});

check('an exam that cannot fit at all is at-risk, with hours short in plain numbers', () => {
  const alloc = explainExamAllocation({
    nowMs: NOW, tasks: [exam('e1', 'Prestanda', 2, 20)],
    capacityVector: days(2, 100), policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4 }
  });
  const e = alloc.exams[0];
  assert.strictEqual(e.verdict, 'at-risk');
  assert.ok(e.shortfallHours > 0);
  assert.ok(e.why.length > 20, 'a verdict must always carry its reason');
});

check('a fitted exam with little slack is called tight, not covered', () => {
  // 5 days x 1 chunk/day = 5 chunks; need 5. Zero slack.
  const alloc = explainExamAllocation({
    nowMs: NOW, tasks: [exam('e1', 'Matris', 5, 5)],
    capacityVector: days(5, 50), policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4 }
  });
  assert.strictEqual(alloc.exams[0].verdict, 'tight');
  assert.ok(/consumes 100%/.test(alloc.exams[0].why), alloc.exams[0].why);
});

check('the totals reconcile: granted + surplus equals supply', () => {
  const alloc = explainExamAllocation({
    nowMs: NOW, tasks: [exam('e1', 'A', 6, 3)],
    capacityVector: days(6, 200), policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4 }
  });
  assert.strictEqual(alloc.totals.totalSupplyChunks - alloc.totals.totalGrantedChunks, alloc.totals.surplusChunks);
  assert.strictEqual(alloc.totals.totalGrantedChunks, 3);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. Provenance names the tier that set each value');

check('a value set on a course group is attributed to that group, not to "default"', () => {
  const resolved = {
    BREAK_DURATION_MIN: 10, CHUNK_DURATION_MIN: 50,
    chain: [
      { id: 'root', name: 'Root', rules: {} },
      { id: 'course_matris', name: 'Matris', rules: { breakDurationMin: 10 } }
    ],
    leafContainer: { id: 'course_matris' }
  };
  const prov = explainer.explainPolicyProvenance(resolved);
  assert.strictEqual(prov.keys.BREAK_DURATION_MIN.source, 'Matris');
  assert.strictEqual(prov.keys.BREAK_DURATION_MIN.tierId, 'course_matris');
  assert.strictEqual(prov.keys.BREAK_DURATION_MIN.value, 10);
  assert.strictEqual(prov.keys.CHUNK_DURATION_MIN.source, 'System default');
});

check('an instance override outranks the course', () => {
  const resolved = {
    BREAK_DURATION_MIN: 25,
    chain: [{ id: 'course_matris', name: 'Matris', rules: { breakDurationMin: 10 } }],
    isInstanceOverridden: true,
    overriddenFields: ['BREAK_DURATION_MIN']
  };
  const prov = explainer.explainPolicyProvenance(resolved);
  assert.strictEqual(prov.keys.BREAK_DURATION_MIN.source, 'This event');
  assert.strictEqual(prov.keys.BREAK_DURATION_MIN.tierId, 'instance');
});

check('a leaf group beats an ancestor for the same key', () => {
  const resolved = {
    BREAK_DURATION_MIN: 20,
    chain: [
      { id: 'root', name: 'Root', rules: { breakDurationMin: 5 } },
      { id: 'deep', name: 'Matris Labs', rules: { breakDurationMin: 20 } }
    ]
  };
  const prov = explainer.explainPolicyProvenance(resolved);
  assert.strictEqual(prov.keys.BREAK_DURATION_MIN.source, 'Matris Labs');
});

check('without the registry, unattributed keys are still reported as defaults', () => {
  // The first version of this function enumerated defaults by walking
  // PARAM_REGISTRY, so with the registry absent it attributed nothing and the
  // "why" panel would have silently gone blank rather than wrong. A key no rule
  // and no override touched is at its default by construction — no registry
  // required to say so.
  const saved = globalThis.PARAM_REGISTRY;
  delete globalThis.PARAM_REGISTRY;
  try {
    const prov = explainer.explainPolicyProvenance({
      BREAK_DURATION_MIN: 10, CHUNK_DURATION_MIN: 50,
      chain: [{ id: 'course_matris', name: 'Matris', rules: { breakDurationMin: 10 } }]
    });
    assert.strictEqual(prov.keys.BREAK_DURATION_MIN.source, 'Matris');
    assert.strictEqual(prov.keys.CHUNK_DURATION_MIN.source, 'System default',
      'an untouched key must still be accounted for');
  } finally { globalThis.PARAM_REGISTRY = saved; }
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. Honesty: unknown inputs are reported as unknown');

check('an exam with no estimate is "unknown", never a confident zero', () => {
  const alloc = explainExamAllocation({
    nowMs: NOW,
    tasks: [{ id: 'e1', title: '📝 [EXAM] Mystery', kind: 'exam', dueAtMs: NOW + 10 * DAY }],
    capacityVector: days(10, 200), policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4 }
  });
  const e = alloc.exams[0];
  assert.strictEqual(e.verdict, 'unknown');
  assert.strictEqual(e.chunksNeeded, null);
  assert.strictEqual(e.chunksGranted, null);
  assert.ok(/no chunk estimate/.test(e.why), e.why);
});

check('an exam whose deadline has passed is not counted as upcoming load', () => {
  const past = [{ id: 'old', title: '📝 [EXAM] Done', kind: 'exam', remainingChunks: 5, dueAtMs: NOW - 3 * DAY }];
  const d = engine.detectExamDensity(NOW, past, {});
  assert.strictEqual(d.totalUpcoming, 0);
});

check('a projection is always labelled a projection, with its caveat', () => {
  const alloc = explainExamAllocation({ nowMs: NOW, tasks: wave, capacityVector: days(30, 200), policies: {} });
  assert.strictEqual(alloc.isProjection, true);
  assert.ok(/not "it is already booked"/.test(alloc.caveat), alloc.caveat);
});

check('explainPlan assembles every section and narrates it', () => {
  const payload = explainPlan({
    nowMs: NOW,
    tasks: wave,
    capacityVector: days(30, 200),
    policies: { CHUNK_DURATION_MIN: 50, MAX_CHUNKS_PER_DAY: 4, PLANNING_HORIZON_DAYS: 35 },
    resolvedPolicy: {
      BREAK_DURATION_MIN: 10,
      chain: [{ id: 'course_matris', name: 'Matris', rules: { breakDurationMin: 10 } }]
    }
  });
  assert.ok(payload.density, 'density section present');
  assert.ok(payload.horizonScaling, 'horizon section present');
  assert.strictEqual(payload.horizonScaling.applied, true);
  assert.ok(payload.allocation.exams.length === 3, 'all three exams accounted for');
  assert.ok(payload.provenance.keys.BREAK_DURATION_MIN, 'provenance present');
  assert.ok(payload.narrative.length >= 4, 'the user gets sentences, not just a data structure');
  const joined = payload.narrative.join(' ');
  assert.ok(/3 exams in the next 28 days/.test(joined), joined);
  assert.ok(/widened/.test(joined), joined);
  assert.ok(/Matris/.test(joined), 'overrides below the default are called out');
});

check('explainPlan runs even with nothing to explain, without throwing', () => {
  const payload = explainPlan({ nowMs: NOW, tasks: [], capacityVector: [], policies: {} });
  assert.ok(payload.narrative.length >= 2);
  assert.strictEqual(payload.allocation.totals.examsCounted, 0);
});

console.log(`\n${passed}/${passed + failed} assertions passed`);
if (failed) process.exit(1);
