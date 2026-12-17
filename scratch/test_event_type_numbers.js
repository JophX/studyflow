/* ============================================================
   A NEW EVENT TYPE'S NUMBERS NOW REACH THE PLANNER
   ============================================================
   The requirement:

     "I want the ability to add an object to be under an object, or create a new
      object with its own behaviour. Like if I don't have 'Laboration'
      automatically detected, I can create it and it has the rules I want — no
      review, longer prereads."

   Creating a type works: the editor, `save_event_type`, and the classifier are
   all wired, and the five behaviour flags arrive. What did not arrive was any
   NUMBER a type declares.

   `resolvePolicy`'s event-type tier copied five booleans by name —

     base.hasPreread = cat.hasPreread !== false;
     base.hasReview = cat.hasReview !== false;
     base.generatesMissedDebt = cat.generatesMissedDebt === true;
     base.canCollide = cat.canCollide === true;

   — and nothing else. The type editor offers three more fields in its "exam"
   group (taper window, taper max per day, quiet buffer), validates them, stores
   them and reads them back, and no tier ever put them on the resolved policy.
   The engine reads all three keys. So a "Laboration" created with a two-day
   taper saved the number and behaved as if it had not: the same defect as the
   per-course rhythm knobs, in a third tier.

   The four `preparation` fields are deliberately NOT mapped, and this file
   asserts that too — they are the RANGE a pre-read is chosen inside, not the
   length itself, and assigning them onto the policy is a bug this codebase has
   already fixed once. Section 4 closes the other end of that sentence: the
   range is not mapped onto the policy, so the only thing that can honour it is
   the placer, reading it from the classified record. Section 2 asserts the
   range is *declared*; section 4 asserts it is *read*, with a negative control,
   because a declared-but-unread band and a working one agree whenever the
   engine happens to want the same number.
   ============================================================ */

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
global.Clock = { now: () => new Date('2026-10-05T07:00:00Z'), getState: () => ({}), isSimulation: () => false };

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');
const rules = require(path.join(INSPECT, 'rules.js'));
const engine = require(path.join(INSPECT, 'scheduling_engine.js'));
Object.assign(globalThis, rules, engine);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function reset() { store = {}; rules.invalidatePolicyCache(); rules.invalidateEventTypeCache(); }

/** Create a type the way the editor does, then resolve a policy for it. */
function createAndResolve(rules_, typeId, keywords) {
  const res = rules.saveEventType(typeId, {
    name: typeId, order: 5, keywords: keywords || [typeId.toLowerCase()], rules: rules_
  });
  assert.strictEqual(res.status, 'success', 'the type must save: ' + JSON.stringify(res));
  return rules.resolvePolicy(typeId, null, typeId);
}

console.log('EVENT TYPE NUMBERS\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. The three "exam" fields a type declares reach the policy');

check('a type created with its own taper reaches EXAM_TAPER_HOURS', () => {
  reset();
  const p = createAndResolve(
    { hasPreread: true, hasReview: false, examTaperHours: 48, examTaperMaxChunks: 2, quietBufferMin: 90 },
    'laboration');
  assert.strictEqual(p.EXAM_TAPER_HOURS, 48,
    'the taper window was saved, echoed to the editor, and dropped here (got ' + p.EXAM_TAPER_HOURS + ')');
  assert.strictEqual(p.EXAM_TAPER_MAX_CHUNKS, 2, 'the taper cap did not reach the policy');
  assert.strictEqual(p.EXAM_QUIET_BUFFER_MIN, 90, 'the quiet buffer did not reach the policy');
});

check('the type\'s own numbers win over the globals', () => {
  // The globals are 24h / 1 chunk / 60min. A type that declares something else
  // must override them, or "create it and it has the rules I want" is false.
  reset();
  const globals = rules.getSystemPolicies();
  assert.strictEqual(globals.EXAM_TAPER_HOURS, 24, 'the shipped global taper is 24h');
  assert.strictEqual(globals.EXAM_QUIET_BUFFER_MIN, 60, 'the shipped global quiet buffer is 60min');

  const p = createAndResolve({ examTaperHours: 6, quietBufferMin: 15 }, 'dugga');
  assert.strictEqual(p.EXAM_TAPER_HOURS, 6, 'the type taper did not override the global');
  assert.strictEqual(p.EXAM_QUIET_BUFFER_MIN, 15, 'the type quiet buffer did not override the global');
});

check('a type that declares none leaves the globals alone', () => {
  reset();
  const p = createAndResolve({ hasPreread: true, hasReview: true }, 'laboration');
  assert.strictEqual(p.EXAM_TAPER_HOURS, 24, 'an undeclared taper must fall back to the global');
  assert.strictEqual(p.EXAM_QUIET_BUFFER_MIN, 60, 'an undeclared buffer must fall back to the global');
});

check('a nonsense number on a type is refused at save time', () => {
  reset();
  const res = rules.saveEventType('laboration', {
    name: 'Laboration', keywords: ['laboration'],
    rules: { examTaperHours: 9999 }
  });
  assert.strictEqual(res.status, 'error',
    'the registry declares 0..168 for this field; 9999 must be refused, not stored');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. The preparation fields stay bounds, not values');

check('a declared pre-read range does not become the pre-read length', () => {
  // This was a real bug once: assigning PREREAD_MINS from prereadMinMin made
  // the global "Default pre-read" unreachable for every shipped type. The range
  // is a bound the placer chooses inside, so mapping these would undo that fix.
  reset();
  const p = createAndResolve(
    { hasPreread: true, prereadMinMin: 45, prereadMaxMin: 60, reviewMinMin: 25, reviewMaxMin: 40 },
    'laboration');

  const globals = rules.getSystemPolicies();
  assert.strictEqual(p.PREREAD_MINS, globals.PREREAD_MINS,
    'the declared range leaked into the resolved pre-read length');
  assert.strictEqual(p.REVIEW_MINS, globals.REVIEW_MINS,
    'the declared range leaked into the resolved review length');
  // And the range itself is still reachable where the placer looks for it.
  const cat = rules.classifyAcademicEvent('laboration');
  assert.strictEqual(cat.prereadMinMin, 45, 'the range must still be declared on the type');
  assert.strictEqual(cat.prereadMaxMin, 60);
});

check('the flags still arrive exactly as before', () => {
  reset();
  const p = createAndResolve({ hasPreread: true, hasReview: false, generatesMissedDebt: false }, 'laboration');
  assert.strictEqual(p.hasPreread, true);
  assert.strictEqual(p.hasReview, false, 'the user asked for no review');
  assert.strictEqual(p.generatesMissedDebt, false);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. The engine is the thing that has to see it');

check('the taper a type declares survives the engine\'s merge', () => {
  // Two separate gates had to open for a type's taper to reach a run: the type
  // tier has to put it on the resolved policy (section 1), and the engine's
  // `_mergePolicies` has to stop discarding everything SE_DEFAULTS does not
  // name. EXAM_TAPER_HOURS happens to be in that table; the exam-wave family
  // below is not, and was being dropped here whatever the type said.
  reset();
  const resolved = createAndResolve({ examTaperHours: 6 }, 'dugga');
  assert.strictEqual(resolved.EXAM_TAPER_HOURS, 6, 'the type tier did not apply the taper');

  const merged = engine._mergePolicies(resolved);
  assert.strictEqual(merged.EXAM_TAPER_HOURS, 6,
    'the engine dropped the taper on the way in');
  assert.strictEqual(merged.EXAM_DENSITY_WINDOW_DAYS, 28,
    'the engine bag must carry registry knobs, not only the SE_DEFAULTS keys');
  assert.strictEqual(merged.DYNAMIC_HORIZON_SCALING, true,
    'a registry switch must survive the merge too');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. A type created from scratch delivers "no review, longer prereads"');

/* Section 2 asserts the declared range stays OUT of `PREREAD_MINS` — correct,
   because that key is the *chosen* length. It then asserts the range is still
   declared on the type, and stops there. Nothing measured whether the range
   does anything, so "longer prereads" rested on an assertion that the number
   was stored, which is the exact shape of evidence this codebase keeps
   mistaking for effect. The placer reads the range from the classified record
   as `typeRules`, so that is what has to be driven — with a negative control,
   because a band that is merely *present* and a band that is *read* produce
   the same number whenever the two happen to agree.

   The call shape matters and is asserted below: `resolvePolicy(uid, course,
   null, override, TITLE)` reaches the type tier through its fifth argument.
   Handing the title to the first argument instead is silently accepted, leaves
   the tier unrun, and answers with the global defaults — which is how the
   first draft of this measurement "proved" a working feature broken. */

/** The title through the shape the generator actually uses (module2:1547). */
const resolveForTitle = (title, course) => rules.resolvePolicy(null, course || null, null, null, title);
/** What the placer hands the calendar, from the record the classifier returned. */
const placedFor = (title, classMin, fatigue) => {
  const cat = rules.classifyAcademicEvent(title);
  const policy = resolveForTitle(title);
  return { cat, policy, placed: rules.resolveBlockLengthMin(policy, 'preread', classMin || 60, fatigue || 3, cat) };
};

/* THE SHIPPED LAB BAND MOVED, DELIBERATELY, ON 2026-09-25. It was 15–20 and is
   now 60–90: a lab's real preparation is the protocol, the equipment list and
   the pre-lab calculations, not a glance at a handout. This guard is updated to
   state the new baseline rather than deleted, for the reason rules.js gives on
   `test_prep_length_policy.js` — the sweep it performs is what would catch an
   ACCIDENTAL replan, and a deleted guard catches nothing. The property under
   test is unchanged: the shipped band is the control, and a type that declares
   its own numbers must beat it. */
check('the shipped lab is the baseline: a 60–90 minute band places 60', () => {
  reset();
  const { cat, placed } = placedFor('Laboration 3');
  assert.strictEqual(cat.id, 'lab');
  assert.deepStrictEqual(placed.band, { min: 60, max: 90 });
  assert.strictEqual(placed.durationMin, 60, 'the shipped band must be the number to beat');
});

check('a NEW type declaring 45–60 places 45, not 20', () => {
  reset();
  const res = rules.saveEventType('laboration', {
    name: 'Laboration (egen)', order: 5, keywords: ['laboration'],
    rules: { hasPreread: true, hasReview: false, prereadMinMin: 45, prereadMaxMin: 60 }
  });
  assert.strictEqual(res.status, 'success', JSON.stringify(res));

  const { cat, policy, placed } = placedFor('Laboration 3');
  assert.strictEqual(cat.id, 'laboration', 'the created type has to win the title');
  assert.deepStrictEqual(placed.band, { min: 45, max: 60 }, 'the type declares its own band');
  assert.strictEqual(placed.source, 'auto', 'nobody chose a length, so the engine sizes it inside the band');
  assert.strictEqual(placed.durationMin, 45,
    'the created type\'s band did not reach the placer — got ' + placed.durationMin + ' minutes');
  assert.deepStrictEqual(policy.prereadBand, { min: 45, max: 60 },
    'and the resolved policy agrees with what was placed');
});

check('the number is READ, not coincidentally equal — a shorter band places less', () => {
  // Without this, "45" is consistent with a band that is never consulted on a
  // day the engine happens to want 45 anyway. Moving the band the other way is
  // the only direction that cannot pass by accident.
  reset();
  rules.saveEventType('laboration', {
    name: 'Laboration (egen)', order: 5, keywords: ['laboration'],
    rules: { hasPreread: true, hasReview: false, prereadMinMin: 5, prereadMaxMin: 6 }
  });
  const { placed } = placedFor('Laboration 3');
  assert.strictEqual(placed.durationMin, 6, 'a 5–6 minute band must not place 45');
  assert.deepStrictEqual(placed.band, { min: 5, max: 6 });
});

check('"no review" arrives as a flag, and the generator gates on it', () => {
  reset();
  rules.saveEventType('laboration', {
    name: 'Laboration (egen)', order: 5, keywords: ['laboration'],
    rules: { hasPreread: true, hasReview: false, prereadMinMin: 45, prereadMaxMin: 60 }
  });
  const cat = rules.classifyAcademicEvent('Laboration 3');
  assert.strictEqual(cat.hasReview, false, 'the created type says no review');
  assert.strictEqual(resolveForTitle('Laboration 3').hasReview, false,
    'and the flag survives resolution rather than being overwritten by a default');

  /* The consequence, stated structurally: module2 skips the whole review block
     when the classified record says no. This is a source check and is labelled
     as one — it asserts the gate reads the SAME flag asserted false above, and
     that is the whole chain. Driving a real calendar through the generator to
     observe a missing block belongs in the generator's own suite. */
  const fs = require('fs');
  const gen = fs.readFileSync(path.join(INSPECT, 'module2_generator.js'), 'utf8');
  const loopStart = gen.indexOf('function processSatelliteChain(');
  assert.ok(loopStart !== -1,
    'the satellite loop is gone, so every assertion below would pass on nothing');
  const loop = gen.slice(loopStart);

  /* `ev` is the event the loop is ON. Re-pointing it at the cluster's anchor is
     the bug this asserts against: every satellite in a chain would take one
     sibling's type, so a review of a lab would be sized as a review of the
     lecture that opened the clash. */
  assert.ok(/var ev = eventCache\[uid\];/.test(loop),
    'the satellite loop no longer binds `ev` to the event it is iterating');
  assert.ok(/classifyAcademicEvent\(ev\.getTitle\(\)\)/.test(loop),
    'the satellite path must classify the event\'s own title');

  /* And the gate reads the record's flag for THIS kind. That the flag is built
     from the kind's own name is the part that generalises: `hasReview` for a
     review, `hasPreread` for a pre-read, and `has<Kind>` for anything added
     later — where a hardcoded `if (!rCat.hasReview)` would have left a third
     kind ungated and therefore always generated. */
  /* This used to require the literal `var flag = _satelliteFlag(spec);`. The
     gate now inlines the call AND reaches it through `_satelliteGateFlag`,
     which is the same claim made better: a declared kind asks its TEMPLATE's
     flag (`spec.gate`, or its `behavesLike` row), because "put my lab prep
     where my pre-reads go" is an intent the student already recorded on the
     event-type records and a second flag would give it two homes that can
     disagree. So the assertion is retargeted at the property that matters --
     the flag is COMPUTED FROM THE SPEC, not named -- and paired with the
     negative that names the shape it guards against: a literal `cat.hasReview`
     is what would leave a third kind ungated and therefore always generated. */
  assert.ok(/cat\[\s*_satelliteGateFlag\(spec\)\s*\]|cat\[flag\]/.test(loop),
    'the flag is not derived from the kind, so a kind added later would be gated on nothing');
  assert.ok(!/cat\.has(Review|Preread)\b/.test(loop),
    'the gate names one kind\'s flag literally instead of asking the spec, which is the shape '
    + 'that left a third kind ungated and therefore always generated');
  assert.ok(/if \(!cat\[_satelliteGateFlag\(spec\)\]\)|if \(!cat\[flag\]\)/.test(loop),
    'and must skip the block on the record\'s flag, or "no review" is a setting nothing honours');
});

check('the type tier is reached through the title argument, not the first one', () => {
  // Documents the trap rather than the accident: both shapes run, they just
  // answer differently. If a future change makes the first argument a title
  // too, this fails and whoever changed it gets to decide that deliberately.
  reset();
  rules.saveEventType('laboration', {
    name: 'Laboration (egen)', order: 5, keywords: ['laboration'],
    rules: { hasPreread: true, hasReview: false }
  });
  assert.strictEqual(resolveForTitle('Laboration 3').hasReview, false,
    'fifth argument: the type tiers runs');
  assert.strictEqual(rules.resolvePolicy('Laboration 3', 'KEMI101').hasReview, true,
    'first argument: the type tier does not run, so the unclassified default answers — ' +
    'anything reading the policy for a title must pass it fifth');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
