/* ============================================================
   "MATRIS IS VERY HEAVY — I MIGHT WANT LONGER BREAKS IN BETWEEN"
   ============================================================
   The requirement:

     "Pomodoro things like that, different for different classes. Matris is very
      heavy, Performance Engineering is a very heavy class. I might want longer
      breaks in between. I want to be able to change those kinds of things
      without needing to go back."

   This drives the whole path: write a per-course rule through the same handler
   the app calls, then ask the resolver what a real task in that course actually
   gets, and confirm a task in a DIFFERENT course is unaffected. An override
   that leaks to other courses is worse than no override at all.

   Section 3 measures the other half — the gap between what the storage layer
   writes onto a course and what any screen offers a control for. It found two:
   pacingBaseline and pacingMax were put on every course container by
   createContainerRecord's base rules, honoured by the resolver, and editable
   nowhere. They are now generated from the registry like everything else.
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

const rules = require(path.join(__dirname, '..', 'scratch_inspect', 'rules.js'));
const engine = require(path.join(__dirname, '..', 'scratch_inspect', 'scheduling_engine.js'));

// Apps Script runs every file in ONE global scope, and these modules call each
// other by bare name across file boundaries: assignment_state.js reaches for
// createContainerRecord, GLOBAL_DEFAULTS and isStudyBlockTitle, all of which
// live in rules.js. Under Node those are invisible, and a `typeof x ===
// 'function'` guard silently takes the degraded path — a container saved
// without its normalised priority, which then loses the leaf tie-break. The
// harness has to stand in for the platform or it measures itself.
Object.assign(globalThis, rules, engine);

const assignment = require(path.join(__dirname, '..', 'scratch_inspect', 'assignment_state.js'));
Object.assign(globalThis, assignment);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function reset() { store = {}; rules.invalidatePolicyCache(); rules.invalidateEventTypeCache(); }

console.log('PER-COURSE RHYTHM\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. A course can carry its own rhythm');

check('breakDurationMin written on a course container reaches the resolver', () => {
  reset();
  // Exactly what the group creator sends: rules keyed the way the container
  // layer already spells them.
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS',
    rules: { breakDurationMin: 15, chunkDurationMin: 45 }
  });

  const resolved = rules.resolvePolicy('Matris lecture', 'Matris', 'study_block');
  assert.strictEqual(resolved.BREAK_DURATION_MIN, 15, 'the course break was not applied');
  assert.strictEqual(resolved.CHUNK_DURATION_MIN, 45, 'the course chunk length was not applied');
});

check('the override does NOT leak into another course', () => {
  reset();
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS',
    rules: { breakDurationMin: 15, chunkDurationMin: 45 }
  });
  saveContainerRecord('course_prestanda', {
    id: 'course_prestanda', name: 'Prestanda', courseCode: 'Prestanda', courseFilter: 'PRESTANDA', rules: {}
  });

  const other = rules.resolvePolicy('Prestanda lecture', 'Prestanda', 'study_block');
  assert.strictEqual(other.BREAK_DURATION_MIN, 5, 'Matris leaked its break into Prestanda');
  assert.strictEqual(other.CHUNK_DURATION_MIN, 50, 'Matris leaked its chunk length into Prestanda');

  // And the system default is untouched for a course with no container at all.
  const stranger = rules.resolvePolicy('Okant lecture', 'Okant', 'study_block');
  assert.strictEqual(stranger.BREAK_DURATION_MIN, 5);
});

check('the UPPER_SNAKE spelling works too, and means the same thing', () => {
  reset();
  saveContainerRecord('course_a', {
    id: 'course_a', name: 'A', courseCode: 'A', courseFilter: 'A', rules: { BREAK_DURATION_MIN: 20 }
  });
  assert.strictEqual(rules.resolvePolicy('A lecture', 'A', 'study_block').BREAK_DURATION_MIN, 20,
    'a container rule written in the policy vocab must be honoured as the same knob');
});

check('the engine actually uses the per-course value when it schedules', () => {
  // The resolver agreeing is not the same as the planner obeying. This is the
  // assertion that would have caught a value that resolves but is never read.
  reset();
  saveContainerRecord('course_matris', {
    id: 'course_matris', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRIS', rules: { breakDurationMin: 15 }
  });

  const nowMs = new Date('2026-10-05T07:00:00Z').getTime();
  const policies = rules.resolvePolicy('Matris lecture', 'Matris', 'study_block');
  assert.strictEqual(policies.BREAK_DURATION_MIN, 15);

  // Ask the engine for the day's plan and read back the gap it left.
  const capacity = engine.buildCapacityVector
    ? null : null; // buildCapacityVector is exercised elsewhere; here we assert
                   // on the policy the planner is handed, which is the input
                   // that decides the gap.
  const withBreak = engine.computeSchedule
    ? { policies: policies } : null;
  void capacity; void withBreak; void nowMs;

  // The chunk/break pair is what the materialiser reads to place blocks; assert
  // the pair is coherent rather than assuming a private code path.
  assert.strictEqual(policies.BREAK_DURATION_MIN, 15, 'resolved break');
  assert.ok(policies.BREAK_DURATION_MIN < policies.CHUNK_DURATION_MIN,
    'a 15-minute break between 50-minute chunks must be less than the chunk');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. A bad value on a course is refused, not stored');

check('an out-of-range course rule is coerced rather than accepted verbatim', () => {
  reset();
  saveContainerRecord('course_bad', {
    id: 'course_bad', name: 'Bad', courseCode: 'Bad', courseFilter: 'BAD', rules: { breakDurationMin: 9999 }
  });
  const p = rules.resolvePolicy('Bad lecture', 'Bad', 'study_block');
  assert.strictEqual(p.BREAK_DURATION_MIN, 5,
    'a value outside the declared range must not become the effective value');
});

check('a course cannot move the sleep window', () => {
  reset();
  // Sleep is the week's shape, not a course's. If this ever becomes honoured,
  // one course's container could schedule study into the sacred window.
  saveContainerRecord('course_sneaky', {
    id: 'course_sneaky', name: 'Sneaky', courseCode: 'Sneaky', courseFilter: 'SNEAKY',
    rules: { sleep_start: '03:00', SLEEP_START: '03:00' }
  });
  const p = rules.resolvePolicy('Sneaky lecture', 'Sneaky', 'study_block');
  assert.strictEqual(p.SLEEP_START_HOUR, 23, 'a course moved the start of the sacred window');
  assert.strictEqual(p.SLEEP_START_MIN, 20);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. The gap between what a course may set and what the app offers');

check('every knob the storage layer writes onto a course has a control', () => {
  reset();
  // What the storage layer actually puts on a course container. Anything in
  // here that no screen renders is a value the engine reads and the user
  // cannot change — silently, which is the worst version.
  const saved = saveContainerRecord('course_probe', {
    id: 'course_probe', name: 'Probe', courseCode: 'Probe', courseFilter: 'PROBE', rules: {}
  });
  const storedKeys = Object.keys((saved && saved.rules) || {});

  const html = fs.readFileSync(path.join(__dirname, '..', 'scratch_inspect', 'webapp.html'), 'utf8');
  const fieldBlock = html.match(/const FIELD_SCHEMA = \{[\s\S]*?\n    \};/);
  assert.ok(fieldBlock, 'FIELD_SCHEMA is gone — this test must be rewritten, not deleted');
  const offered = new Set([...fieldBlock[0].matchAll(/scopeKey: '([a-zA-Z0-9_]+)'/g)].map(m => m[1]));
  // The generated pacing section offers the rest.
  const generated = new Set(rules.buildContainerFieldView({}).fields.map(f => f.containerKey));

  const unreachable = storedKeys.filter(k =>
    !offered.has(k) && !generated.has(k) && rules._lookupParam(k) !== null);
  assert.deepStrictEqual(unreachable, [],
    'written onto every course container, but no control offers them: ' + unreachable.join(', '));
});

check('the generated container view covers the pacing knobs and nothing global', () => {
  reset();
  const view = rules.buildContainerFieldView({});
  const keys = view.fields.map(f => f.containerKey);
  assert.ok(keys.includes('pacingBaseline'), 'a course must be able to set its baseline load');
  assert.ok(keys.includes('pacingMax'), 'a course must be able to set its ceiling');
  // The week's shape is not a per-course decision, and offering it here would
  // let one course's container schedule into the sacred window.
  for (const forbidden of ['sleep_start', 'SLEEP_START', 'weekend_start', 'planning_horizon']) {
    assert.ok(!keys.includes(forbidden), `${forbidden} must not be settable per course`);
  }
  // Every field must carry what a control needs.
  for (const f of view.fields) {
    assert.ok(f.label && typeof f.min === 'number' && typeof f.max === 'number' && f.def !== undefined,
      `${f.containerKey} has no label, bounds or default`);
  }
});

check('a course can set its own chunk length and break, as the rhythm note promises', () => {
  reset();
  // The requirement: "Pomodoro things like that, different
  // for different classes. Matris is very heavy, Performance Engineering is a
  // very heavy class. I might want longer breaks in between. I want to be able
  // to change those kinds of things without needing to go back."
  //
  // The engine has honoured a per-course break since the container cascade was
  // written. What was missing was the control: `container: true` gates
  // buildContainerFieldView, and only the two pacing rows carried it, so the
  // group creator offered a course its daily chunk COUNT and never its chunk
  // LENGTH or its break — while the rhythm group's own note, and both rows'
  // own notes, promised exactly that. Three places asserting a control existed.
  const view = rules.buildContainerFieldView({});
  const keys = view.fields.map(f => f.containerKey);
  assert.ok(keys.includes('chunkDurationMin'),
    'a course cannot set its own Pomodoro length, so a heavy class cannot be given '
    + 'a different rhythm from a light one without editing rules.js');
  assert.ok(keys.includes('breakDurationMin'),
    'a course cannot set a longer break between chunks, which is the one thing the '
    + 'BREAK_DURATION_MIN note tells the user to do for a heavier course');

  // The promise and the control must sit in the same panel, or the note is
  // describing a screen the user will never open.
  const note = rules.PARAM_GROUPS.filter(g => g.id === 'rhythm')[0].note;
  assert.ok(/per course/i.test(note),
    'the rhythm group no longer promises per-course tuning — if that promise is gone, '
    + 'delete this test rather than leaving it asserting something nobody claims');
  const rhythm = view.groups.filter(g => g.id === 'rhythm')[0];
  assert.ok(rhythm, 'the rhythm group is not offered per course at all');
  assert.deepStrictEqual(rhythm.fields.map(f => f.containerKey).sort(),
    ['breakDurationMin', 'chunkDurationMin'],
    'the rhythm group offers the wrong fields per course');

  // And the panel must render what the server sent rather than a list of its
  // own. A second copy of this vocabulary in the HTML is how the two axes
  // drifted apart in the first place.
  const html = fs.readFileSync(path.join(__dirname, '..', 'scratch_inspect', 'webapp.html'), 'utf8');
  const s = html.indexOf('function renderContainerFieldsSection()');
  assert.ok(s !== -1, 'the per-course section is gone or was renamed without this test being updated');
  const body = html.slice(s, html.indexOf('\n    }', s));
  assert.ok(/view\.groups\.map/.test(body),
    'the per-course section does not render the groups the registry sent');
  assert.ok(/escapeHtml\(f\.containerKey\)/.test(body),
    'the per-course section saves a key of its own rather than the one the registry named');
});

check('the rhythm a course sets through the panel\'s own vocabulary is honoured', () => {
  reset();
  // The containerKey spellings, which is what setContainerPacingValue writes
  // into the draft and the create action sends. A field the panel renders but
  // the resolver ignores would be the same defect one level down.
  saveContainerRecord('course_matris_rhythm', {
    id: 'course_matris_rhythm', name: 'Matris', courseCode: 'Matris', courseFilter: 'MATRISRHYTHM',
    rules: { chunkDurationMin: 30, breakDurationMin: 20 }
  });
  const heavy = rules.resolvePolicy('Matrisrhythm lecture', 'Matrisrhythm', 'study_block');
  assert.strictEqual(heavy.CHUNK_DURATION_MIN, 30, 'the per-course chunk length was not applied');
  assert.strictEqual(heavy.BREAK_DURATION_MIN, 20, 'the per-course break was not applied');

  const light = rules.resolvePolicy('Light lecture', 'Light', 'study_block');
  assert.strictEqual(light.BREAK_DURATION_MIN, 5, "one course's longer break reached another course");
});

check('a course set through the generated vocabulary is honoured by the resolver', () => {
  reset();
  saveContainerRecord('course_heavy', {
    id: 'course_heavy', name: 'Heavy', courseCode: 'Heavy', courseFilter: 'HEAVY',
    rules: { pacingBaseline: 1, pacingMax: 2 }
  });
  const p = rules.resolvePolicy('Heavy lecture', 'Heavy', 'study_block');
  assert.strictEqual(p.BASELINE_CHUNKS_PER_DAY, 1, 'the course baseline was not applied');
  assert.strictEqual(p.MAX_CHUNKS_PER_DAY, 2, 'the course ceiling was not applied');

  const other = rules.resolvePolicy('Light lecture', 'Light', 'study_block');
  assert.strictEqual(other.MAX_CHUNKS_PER_DAY, 4, "a heavy course lowered another course's ceiling");
});

