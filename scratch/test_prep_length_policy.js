/* ============================================================
   "I NEVER WANT TO GO BACK EVER AND CHANGE ANY VALUE"
   ============================================================
   The requirement:

     "The program I want to eliminate completely needing to go back into
      [Apps Script] and edit values. Reaching the time I sleep for, for
      example — I want to be able to do that in the app. I never want to go
      back ever and change any value."

   How long a pre-read lasts was decided by three things that disagreed:

     1. Module 2 sized it from the class length and the day's fatigue.
     2. The event type clamped that into the band it declares.
     3. DEFAULT_PREREAD_MIN sat on the settings screen as "Default pre-read"
        and was read by nothing at all.

   So the Inspector showed 20 minutes for a block the calendar placed at 23,
   and moving the control changed only the display. This suite pins the fix:

     - an untouched install places exactly what it placed before (the whole
       point — the default path must not move), and
     - a length somebody chooses is the length that gets placed, and
     - the number the user is shown is the number the placer uses.

   It also pins the removal of four separate places that invented a length
   nobody chose: the root container, the category containers, a course group
   created on discovery, and the course-policy record's own defaults.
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

const rules = require(path.join(__dirname, '..', 'scratch_inspect', 'rules.js'));
const engine = require(path.join(__dirname, '..', 'scratch_inspect', 'scheduling_engine.js'));
Object.assign(globalThis, rules, engine);

const assignment = require(path.join(__dirname, '..', 'scratch_inspect', 'assignment_state.js'));
Object.assign(globalThis, assignment);

const m6 = require(path.join(__dirname, '..', 'scratch_inspect', 'module6_triggers.js'));
Object.assign(globalThis, m6);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function reset() { store = {}; rules.invalidatePolicyCache(); rules.invalidateEventTypeCache(); }
function setGlobal(patch) {
  const r = m6.handleSaveSystemSettings({ policies: patch });
  if (r.status !== 'success') throw new Error('the settings door refused: ' + r.message);
}
// What a screen would call with a real event: title for classification, course
// for the course tier.
function policyFor(title, course) {
  return rules.resolvePolicy(title, course || null, null, null, title);
}
function placedFor(title, course, classMin, fatigue) {
  const cat = rules.classifyAcademicEvent(title);
  return rules.resolveBlockLengthMin(policyFor(title, course), 'preread', classMin, fatigue, cat);
}

console.log('PREPARATION LENGTH AS A POLICY\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. Nothing configured: the plan is exactly what it always was');

check('the automatic path reproduces the shipped formula, event for event', () => {
  reset();
  // The shipped types, the durations a real timetable produces, and every
  // fatigue score. If the extraction had changed any of these the default
  // install would be planning differently without being asked to.
  //
  // "The shipped formula" is computeBlockDurationMin with its inner CEILING
  // removed: `Math.min(spec.maxMin, ...)` on the fraction of the class. That
  // ceiling is what made the type's own band unable to lengthen anything — it
  // crushed the want to the shipped 30 before the band was applied, so
  // "Pre-read — longest: 60" in the type editor could only ever shorten. The
  // floor stays, which is why every duration a real timetable produces is
  // untouched at every fatigue; the four cells below are the ones that move.
  const titles = ['Föreläsning 1', 'Laboration 3', 'Övning 5', 'Handledning 2', 'Tentamen'];
  const durations = [45, 60, 75, 90, 120, 180, 240];
  const fatigues = [1, 2, 3, 4, 5];
  const frac = rules.EVENT_RULES.ACADEMIC.preread.fracOfDuration;
  const specMin = rules.EVENT_RULES.ACADEMIC.preread.minMin;
  const specMax = rules.EVENT_RULES.ACADEMIC.preread.maxMin;
  let checked = 0, moved = 0, movedWrongly = [];
  for (const title of titles) {
    const t = rules.classifyAcademicEvent(title);
    const lo = t.prereadMinMin || specMin, hi = t.prereadMaxMin || specMax;
    for (const d of durations) {
      for (const f of fatigues) {
        const mult = rules.getFatigueBlockMultiplier(f);
        // The shipped answer: the band applied to computeBlockDurationMin.
        const shipped = Math.min(hi, Math.max(lo, rules.computeBlockDurationMin(d, 'preread', f)));
        // The answer now: the same band applied once, to a want without the
        // inner ceiling. Nothing else about the formula changed.
        const want = Math.max(specMin, Math.round(Math.max(specMin, Math.round(d * frac)) * mult));
        const expected = Math.min(hi, Math.max(lo, want));
        const after = placedFor(title, null, d, f).durationMin;
        assert.strictEqual(after, expected,
          `${title} ${d}min fatigue ${f}: was ${shipped}, now ${after}`);
        if (after !== shipped) {
          moved++;
          // The change is allowed in exactly one situation: the fraction of the
          // class had already crossed the shipped ceiling, so the old formula
          // saturated and then scaled DOWN. Anywhere else it must be a no-op.
          if (!(d * frac > specMax)) movedWrongly.push(`${title} ${d}m/f${f} ${shipped}->${after}`);
        }
        checked++;
      }
    }
  }
  assert.ok(checked >= 175, 'expected a real sweep, got ' + checked);
  assert.strictEqual(movedWrongly.length, 0,
    'a cell moved where the old formula was NOT ceiling-limited, so this '
    + 'change is a replan and not a correction: ' + movedWrongly.join(', '));
  assert.ok(moved > 0, 'nothing moved at all — the guard is vacuous, so it is no longer testing the ceiling');
});

check('the type band can lengthen a pre-read, which is the whole control', () => {
  reset();
  // Requirement: "create a new object with its own
  // behaviour ... it has the rules I want — no review, longer prereads."
  // Before the ceiling was removed this was inert: a 240-minute lecture placed
  // 30 minutes whether the type said "at most 30" or "at most 60", and the
  // account rendered "which the range allows" over a length that had been
  // clamped. Measured, both ways, right here.
  const cat = rules.classifyAcademicEvent('Föreläsning 240');
  const wide = Object.assign({}, cat, { prereadMaxMin: 60 });
  const narrow = Object.assign({}, cat, { prereadMaxMin: 25 });

  const asShipped = rules.resolveBlockLengthMin(policyFor('Föreläsning 240', null), 'preread', 240, 4, cat);
  const raised = rules.resolveBlockLengthMin(policyFor('Föreläsning 240', null), 'preread', 240, 4, wide);
  const lowered = rules.resolveBlockLengthMin(policyFor('Föreläsning 240', null), 'preread', 240, 4, narrow);

  assert.strictEqual(raised.durationMin, 60,
    'raising "Pre-read — longest" to 60 changed nothing, so the one control that exists '
    + 'to make a pre-read longer is inert: got ' + raised.durationMin);
  assert.strictEqual(lowered.durationMin, 25, 'lowering the band did not shorten the pre-read');
  assert.ok(raised.durationMin > asShipped.durationMin,
    'a wider band must place a longer pre-read than the shipped band does');
  assert.strictEqual(raised.clamped, true, 'a want above the band must report as clamped');
  assert.strictEqual(lowered.clamped, true, 'a want below the band must report as clamped');
  assert.deepStrictEqual(raised.band, { min: 20, max: 60 }, 'the band is reported as the type declared it');

  // And the band must not be able to starve the block below the shipped floor.
  const floor = rules.resolveBlockLengthMin(policyFor('Föreläsning 240', null), 'preread', 240, 4,
    Object.assign({}, cat, { prereadMaxMin: 1, prereadMinMin: 1 }));
  assert.strictEqual(floor.durationMin, 1, 'the band is the band: a type may declare a 1-minute pre-read');

  // A short review band on a review block goes through the same door.
  const rev = rules.resolveBlockLengthMin(policyFor('Föreläsning 240', null), 'review', 240, 4,
    Object.assign({}, cat, { reviewMaxMin: 45 }));
  assert.strictEqual(rev.durationMin, 45, 'the review band is inert the same way');
});

check('and it reports itself as automatic rather than as a chosen number', () => {
  reset();
  const p = placedFor('Föreläsning 1', null, 90, 3);
  assert.strictEqual(p.source, 'auto');
  assert.strictEqual(p.clamped, false, 'nothing was clamped, so nothing should be reported as clamped');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. A length somebody chooses is the length that gets placed');

check('raising the global default changes what is placed, in every course', () => {
  reset();
  const before = placedFor('Föreläsning 1', 'MATRIS', 90, 3).durationMin;
  setGlobal({ default_preread_min: 45 });
  const matris = placedFor('Föreläsning 1', 'MATRIS', 90, 3);
  const andra = placedFor('Föreläsning 1', 'PRESTANDA', 90, 3);
  assert.strictEqual(matris.durationMin, 45, 'the global setting did not reach the placer');
  assert.strictEqual(andra.durationMin, 45, 'the global setting did not reach another course');
  assert.strictEqual(matris.source, 'set');
  assert.notStrictEqual(before, 45, 'the test is vacuous if the default was already 45');
});

check('an explicit length is not overruled by the type band', () => {
  reset();
  // The lecture type declares 20-30. A person who says 75 means 75: the band is
  // the engine's own discretion over where to pick when nobody has said.
  setGlobal({ default_preread_min: 75 });
  const p = placedFor('Föreläsning 1', null, 90, 3);
  assert.strictEqual(p.durationMin, 75, 'a chosen length must not be clamped by the band');
  assert.deepStrictEqual(p.band, { min: 20, max: 30 }, 'the band is still reported');
});

check('a course outranks the global setting', () => {
  reset();
  setGlobal({ default_preread_min: 45 });
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS',
    rules: { prereadMins: 15 }
  });
  assert.strictEqual(placedFor('Föreläsning 1', 'MATRIS', 90, 3).durationMin, 15,
    'the course was ignored');
  assert.strictEqual(placedFor('Föreläsning 1', 'ANNAN', 90, 3).durationMin, 45,
    'the course leaked into another course');
});

check('a SINGLE EVENT outranks the course', () => {
  reset();
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS',
    rules: { prereadMins: 15 }
  });
  const one = rules.resolvePolicy('Föreläsning 1', 'MATRIS', null, { prereadMins: 90 }, 'Föreläsning 1');
  const cat = rules.classifyAcademicEvent('Föreläsning 1');
  const placed = rules.resolveBlockLengthMin(one, 'preread', 90, 3, cat);
  assert.strictEqual(placed.durationMin, 90, 'the per-event choice was overruled');
});

check('an empty container changes nothing at all', () => {
  reset();
  const before = placedFor('Föreläsning 1', 'MATRIS', 90, 3).durationMin;
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS', rules: {}
  });
  const after = placedFor('Föreläsning 1', 'MATRIS', 90, 3);
  assert.strictEqual(after.durationMin, before,
    'a course group with no opinion moved the length from ' + before + ' to ' + after.durationMin);
  assert.strictEqual(after.source, 'auto', 'and it must still be automatic');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. What the user is shown is what the placer uses');

check('the resolved length equals the placed length', () => {
  reset();
  setGlobal({ default_preread_min: 40 });
  const p = policyFor('Föreläsning 1', 'MATRIS');
  const cat = rules.classifyAcademicEvent('Föreläsning 1');
  const placed = rules.resolveBlockLengthMin(p, 'preread', 120, 5, cat);
  // This is the assertion that would have caught the original defect: the
  // policy said 20, the placer used 23, and both were "working as designed".
  assert.strictEqual(p.prereadMins, placed.durationMin,
    'the resolved policy and the placer disagree: ' + p.prereadMins + ' vs ' + placed.durationMin);
});

check('an unchosen length is reported as automatic, not as a number', () => {
  reset();
  const p = policyFor('Föreläsning 1', 'MATRIS');
  assert.strictEqual(p.prereadMins, null, 'an unchosen length must not be a number');
  assert.strictEqual(p.prereadExplicit, false);
  assert.ok(p.prereadBand, 'the band must be exposed so a screen can explain the automatic range');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. No layer invents a length nobody chose');

check('no built-in container pins a rhythm value', () => {
  reset();
  const builtinIds = ['root', 'cat_lecture', 'cat_lab', 'cat_handledning',
                      'cat_exercise', 'cat_exam', 'cat_assignment'];
  const all = listAllContainers();
  for (const id of builtinIds) {
    const rec = all.filter(c => c.id === id)[0];
    assert.ok(rec, `${id} is missing from the container list`);
    const keys = Object.keys(rec.rules || {});
    assert.deepStrictEqual(keys, [],
      `${id} pins ${keys.join(', ')} — a group is structure, not a rhythm`);
  }
});

check('a course group created on discovery carries no rules', () => {
  reset();
  const g = ensureCourseGroup('5DV037');
  assert.ok(g, 'the group was not created');
  assert.deepStrictEqual(Object.keys(g.rules || {}), [],
    'a discovered course must not arrive pre-configured');
});

check('a course policy record is born with no lengths to its name', () => {
  reset();
  upsertCoursePolicyRecord('TOM', {});
  const rec = getCoursePolicyRecord('TOM');
  assert.strictEqual(rec.defaultPrereadMins, undefined, 'a length appeared from nowhere');
  assert.strictEqual(rec.defaultReviewMins, undefined, 'a length appeared from nowhere');
  assert.strictEqual(rec.hasPreread, undefined);
});

check('a container that sets nothing does not blank the course policy', () => {
  reset();
  upsertCoursePolicyRecord('MATRIS', { defaultPrereadMins: 75 });
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS', rules: {}
  });
  // The sync used to write `undefined` over whatever was there.
  assert.strictEqual(getCoursePolicyRecord('MATRIS').defaultPrereadMins, 75,
    'saving a container with no lengths erased the course policy');
});

check('the root container no longer supplies a fallback length', () => {
  reset();
  setGlobal({ default_preread_min: 45 });
  // Root is in every chain. Its hardcoded 30 used to win whenever a course
  // container was the leaf and the lecture category was therefore absent.
  const chain = globalThis.resolveEventContainerChain('Föreläsning 1', 'MATRIS');
  const root = chain.chain.filter(c => c.id === 'root')[0];
  assert.deepStrictEqual(root.rules, {}, 'root still carries rules');
  assert.strictEqual(placedFor('Föreläsning 1', 'MATRIS', 90, 3).durationMin, 45,
    'root overruled the global setting again');
});

check('an out-of-range length falls through rather than becoming the answer', () => {
  reset();
  setGlobal({ default_preread_min: 45 });
  saveContainerRecord('course_bad', {
    id: 'course_bad', name: 'Bad', courseCode: 'Bad', courseFilter: 'BAD',
    rules: { prereadMins: 0 }
  });
  const p = placedFor('Föreläsning 1', 'BAD', 90, 3);
  assert.strictEqual(p.durationMin, 45, 'a zero-minute pre-read must not be placed');
  assert.strictEqual(p.source, 'set', 'the global setting should still apply');
});

check('a string where a number belongs cannot reach the placer', () => {
  reset();
  saveContainerRecord('course_str', {
    id: 'course_str', name: 'Str', courseCode: 'Str', courseFilter: 'STR',
    rules: { prereadMins: 'lång' }
  });
  const p = placedFor('Föreläsning 1', 'STR', 90, 3);
  assert.strictEqual(p.source, 'auto', 'a non-numeric length was treated as a choice');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n5. The placer is wired to the one decision');

check('module2 asks rules.js for the length instead of computing its own', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'scratch_inspect', 'module2_generator.js'), 'utf8');
  assert.ok(/_prepLengthMin\s*\(/.test(src),
    'module2 must call the shared length decision');
  assert.ok(!/Math\.min\(maxMin, Math\.max\(minMin, computeBlockDurationMin/.test(src),
    'the old inline clamp is back — the display and the placer will drift again');
  assert.ok(!/Math\.min\(rMaxMin, Math\.max\(rMinMin, computeBlockDurationMin/.test(src),
    'the old inline review clamp is back');
});

check('the shared decision is reachable from module2 in one global scope', () => {
  // Apps Script runs every file in one scope; Node does not. A missing export
  // would silently take module2's degraded path in a Node harness while
  // working in production — the exact trap this assertion exists to catch.
  assert.strictEqual(typeof globalThis.resolveBlockLengthMin, 'function',
    'module2 calls resolveBlockLengthMin by bare name, so it must be in scope');
  assert.strictEqual(typeof rules.resolveBlockLengthMin, 'function',
    'rules.js must export it for a harness to assign onto globalThis');
});

// ══════════════════════════════════════════════════════════════════════════
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
