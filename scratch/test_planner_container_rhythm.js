/* ============================================================
   THE BAG THE PLACER USES MUST KNOW WHAT THE RESOLVER KNOWS
   ============================================================
   The app has exactly one answer to "what rules apply here":
   `resolvePolicy(eventId, course, type, overrides, summary)` in rules.js, which
   walks system settings, the event type, the course's own record, the
   SINGLE-PARENT PROTOTYPE CONTAINER CASCADE, and an instance override.

   The planner does not ask it. `computeSchedule` is pure by design -- plain
   data in, plain data out, which is what makes it testable against a virtual
   clock -- so its per-course rhythms arrive in a bag built by
   `buildPlannerPolicyBag()`. That bag was built from `resolvePolicy()` WITH NO
   ARGUMENTS (system tier only) plus `getAllCourseRhythms()`, which reads the
   stored per-course records straight out of ScriptProperties. Neither walks
   the container chain.

   MEASURED before this suite existed, on a store holding one user group
   ("Heavy maths", courseFilter MATRIS, priority 30) carrying chunk 25 / break
   12, and nothing else:

       resolvePolicy(course, 'MATRIS')  -> CHUNK_DURATION_MIN 25
       _rhythmFor(buildPlannerPolicyBag(), 'MATRIS').chunkMin -> 50

   So the group's 25 was honoured by every screen that asks the resolver and
   ignored by the only code that decides where a block goes. A student who made
   a heavy-maths group and gave it shorter chunks got blocks packed at the
   global length, and nothing anywhere said so. Worse, adding a course record
   of 40 produced a THIRD answer: the resolver still said 25 (the group is the
   leaf and wins the cascade), while the packer said 40.

   WHAT THIS SUITE PROVES, and how each part could fail:

     1. a group's chunk and break reach the bag the placer uses -- the direct
        assertion, which fails on the tree before the fix;
     2. the bag and the resolver give the SAME number for the same course. This
        is the property that matters more than either value: two answers for one
        knob is the defect, and which of the two is "right" is a separate and
        lesser question;
     3. the same number set on a course with no group still works (the tier that
        already worked must not regress);
     4. a group scoped to a different course does not leak;
     5. a course whose ONLY rhythm comes from a group is still visible to the
        packer -- the case a flat read of stored records cannot see at all,
        because the course has no record to read;
     6. building the bag terminates when task records exist. `listAllContainers`
        discovers courses from task records, reading a task record runs it
        through `createTaskRecord`, and that needs the bag -- so the bag build
        has to survive being asked for from inside task creation, which is the
        cycle that made the previous author give up on the container tier;
     7. one definition, two consumers: both bags route through the one
        container-aware rhythm map, so they cannot drift apart.
   ============================================================ */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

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
global.Logger = { log: () => {} };
global.Clock = { now: () => new Date('2026-10-05T07:00:00Z'), getState: () => ({}), isSimulation: () => false };
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };
global.Utilities = {
  formatDate: (d) => String(d),
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
};

const rules = require(path.join(INSPECT, 'rules.js'));
const engine = require(path.join(INSPECT, 'scheduling_engine.js'));
/* Apps Script runs every file in ONE global scope, and these files call each
   other by bare name across file boundaries. Under Node they are invisible and
   a `typeof x === 'function'` guard silently takes the degraded path, so the
   harness has to stand in for the platform or it measures itself. */
Object.assign(globalThis, rules, engine);
const assignment = require(path.join(INSPECT, 'assignment_state.js'));
Object.assign(globalThis, assignment);

const COURSE = 'MATRIS';
const OTHER = 'PRESTANDA';

let passed = 0;
let failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function reset() {
  store = {};
  rules.invalidatePolicyCache();
  if (typeof rules.invalidateEventTypeCache === 'function') rules.invalidateEventTypeCache();
}
/* The number the ONLY resolver gives for this course, asked the way a screen
   asks it. The suite compares the packer against this rather than against a
   literal, so it tests agreement and not a coincidence. */
function resolverChunk(course) {
  const pol = rules.resolvePolicy(null, course, null, null, course);
  return pol ? pol.CHUNK_DURATION_MIN : null;
}
function packerChunk(course) {
  const r = engine._rhythmFor(rules.buildPlannerPolicyBag(), course);
  return r ? r.chunkMin : null;
}
function packerBreak(course) {
  const r = engine._rhythmFor(rules.buildPlannerPolicyBag(), course);
  return r ? r.breakMin : null;
}
/* Exactly what the group creator in the app sends. `opts.matchTokens` is used by
   check 5: a token-scoped group is the case a flat read of stored records cannot
   see, because the course->policy bridge declines to write a record for it. A
   course-level group (no tokens) is treated as a dedicated course container and
   does get a record, which is what made check 5's precondition unachievable. */
function makeGroup(id, filter, priority, groupRules, opts) {
  return saveContainerRecord(id, Object.assign({
    id: id, name: id, parentId: 'root',
    courseCode: filter, courseFilter: filter,
    priority: priority, rules: groupRules, isBuiltin: false
  }, opts || {}));
}

console.log('THE PLANNER BAG AND THE CONTAINER CASCADE\n');

console.log('1. a group\'s rhythm reaches the bag the placer uses');

check('a group chunk reaches _rhythmFor(buildPlannerPolicyBag(), course)', () => {
  reset();
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25, breakDurationMin: 12 });
  assert.strictEqual(packerChunk(COURSE), 25,
    'the group set 25 and the packer reads ' + packerChunk(COURSE)
    + ' — the calendar is packed by a bag that cannot see the group');
});

check('a group break reaches it too', () => {
  reset();
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25, breakDurationMin: 12 });
  assert.strictEqual(packerBreak(COURSE), 12,
    'the group set a 12-minute break and the packer reads ' + packerBreak(COURSE));
});

console.log('\n2. the bag and the resolver agree — one knob, one answer');

check('the packer and resolvePolicy give the same chunk for a grouped course', () => {
  reset();
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25, breakDurationMin: 12 });
  assert.strictEqual(packerChunk(COURSE), resolverChunk(COURSE),
    'resolvePolicy says ' + resolverChunk(COURSE) + ' and the packer says '
    + packerChunk(COURSE) + ' — two answers for one knob');
});

check('adding a course record does not create a third answer', () => {
  reset();
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25, breakDurationMin: 12 });
  upsertCoursePolicyRecord(COURSE, { chunkDurationMin: 40, breakDurationMin: 15 });
  assert.strictEqual(packerChunk(COURSE), resolverChunk(COURSE),
    'with both a group and a course record the resolver says '
    + resolverChunk(COURSE) + ' and the packer says ' + packerChunk(COURSE));
});

console.log('\n3. the tier that already worked must not regress');

check('a course record with no group still reaches the packer', () => {
  reset();
  upsertCoursePolicyRecord(COURSE, { chunkDurationMin: 40, breakDurationMin: 15 });
  assert.strictEqual(packerChunk(COURSE), 40, 'the course tier stopped reaching the packer');
  assert.strictEqual(packerBreak(COURSE), 15);
});

check('with nothing configured the global default still applies', () => {
  reset();
  assert.strictEqual(packerChunk(COURSE), 50);
  assert.strictEqual(packerBreak(COURSE), 5);
});

console.log('\n4. a group scoped elsewhere does not leak');

check('a MATRIS group does not change what PRESTANDA packs', () => {
  reset();
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25, breakDurationMin: 12 });
  assert.strictEqual(packerChunk(OTHER), 50,
    'a group filtered to ' + COURSE + ' changed ' + OTHER + ' to ' + packerChunk(OTHER));
  assert.strictEqual(packerBreak(OTHER), 5);
});

check('a token-scoped group does not match every course', () => {
  reset();
  saveContainerRecord('grp_tok', {
    id: 'grp_tok', name: 'Heavy', parentId: 'root',
    matchTokens: ['matris'], priority: 30,
    rules: { chunkDurationMin: 25 }, isBuiltin: false
  });
  assert.strictEqual(packerChunk(OTHER), 50,
    'a token group matched ' + OTHER + ', which does not contain the token');
});

console.log('\n5. a course whose ONLY rhythm comes from a group is visible');

check('a course with no stored record still packs at its group\'s length', () => {
  reset();
  /* Token-scoped on purpose. A group with no match tokens is indistinguishable
     from a dedicated course container, so the bridge writes the course a policy
     record and this check would only be measuring that record. Scoping the group
     is what makes the flat read genuinely unable to see it -- which is the case
     this check exists to prove the cascade handles. */
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25 }, { matchTokens: [COURSE.toLowerCase()] });
  /* No upsertCoursePolicyRecord call: this course has no record at all, which
     is exactly the case a flat read of stored records cannot see. */
  assert.strictEqual(Object.keys(getAllCourseRhythms()).length, 0,
    'this check is only meaningful when no course record exists');
  assert.strictEqual(packerChunk(COURSE), 25,
    'the group is the only source of this course\'s rhythm and the packer reads '
    + packerChunk(COURSE));
});

console.log('\n6. building the bag terminates even with task records present');

check('the bag build returns with a task record in the store', () => {
  reset();
  makeGroup('grp_heavy', COURSE, 30, { chunkDurationMin: 25 });
  if (typeof createTaskRecord === 'function') {
    createTaskRecord({
      id: 'task_1', title: 'Inlämning 1', course: COURSE,
      dueAt: '2026-10-20T17:00:00Z', estimatedHours: 4, kind: 'assignment'
    });
  }
  /* The cycle this guards: listAllContainers discovers courses from task
     records, reading one runs createTaskRecord, and createTaskRecord needs the
     bag. If the bag build re-enters without a guard this does not return. */
  const bag = rules.buildPlannerPolicyBag();
  assert.ok(bag && typeof bag === 'object', 'the bag build did not return');
  assert.strictEqual(packerChunk(COURSE), 25, 'the value was lost once a task existed');
});

console.log('\n7. one definition, two consumers');

check('both bags route through the one container-aware rhythm map', () => {
  const src = fs.readFileSync(path.join(INSPECT, 'rules.js'), 'utf8');
  const n = (src.match(/getPlannerCourseRhythms\s*\(/g) || []).length;
  assert.ok(n >= 3,
    'getPlannerCourseRhythms is referenced ' + n + ' time(s) in rules.js; it must be '
    + 'defined once and used by buildPlannerPolicyBag and by the narrow bag in '
    + 'resolveChunkDurationMin, or the two bags can disagree about the group tier');
});

check('no file outside rules.js assembles a coursePolicies bag by hand', () => {
  const files = fs.readdirSync(INSPECT).filter((f) => f.endsWith('.js'));
  const bad = [];
  for (const f of files) {
    if (f === 'rules.js') continue;
    const text = fs.readFileSync(path.join(INSPECT, f), 'utf8');
    if (/\.coursePolicies\s*=/.test(text)) bad.push(f);
  }
  assert.deepStrictEqual(bad, [],
    'these files build a planner bag by hand instead of calling the one builder: '
    + bad.join(', '));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
