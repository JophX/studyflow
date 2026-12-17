const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Mock Google Apps Script environment
const scriptProperties = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => scriptProperties[k] || null,
    setProperty: (k, v) => { scriptProperties[k] = String(v); },
    deleteProperty: (k) => { delete scriptProperties[k]; },
    getProperties: () => ({ ...scriptProperties })
  })
};

global.Logger = {
  log: (...args) => {} // silent in test
};

// Load modules
const stateModule = require('../scratch_inspect/assignment_state.js');
const rulesModule = require('../scratch_inspect/rules.js');

console.log('══════════════════════════════════════════════════════════════');
console.log('🧪 PROTOTYPE CONTAINER & HIERARCHICAL SCOPE ENGINE TEST SUITE');
console.log('══════════════════════════════════════════════════════════════\n');

// -------------------------------------------------------------
// Test 1: Built-in System Containers
// -------------------------------------------------------------
console.log('Test 1: Built-in System Containers exist & return defaults');
const allContainers = stateModule.listAllContainers();
assert(allContainers.length >= 5, 'Must have at least 5 built-in containers');
const rootContainer = stateModule.getContainerRecord('root');
assert.strictEqual(rootContainer.id, 'root');
assert.strictEqual(rootContainer.parentId, null);
assert.strictEqual(rootContainer.priority, 0);

const lectureContainer = stateModule.getContainerRecord('cat_lecture');
assert.strictEqual(lectureContainer.parentId, 'root');
assert.strictEqual(lectureContainer.priority, 10);
assert(lectureContainer.matchTokens.includes('föreläsning'), 'Must include Swedish lecture keyword');
console.log('  ✅ Built-in containers verified (root, cat_lecture, cat_lab, cat_handledning, cat_exam)\n');

// -------------------------------------------------------------
// Test 2: Safe Linear Pattern Matching (Pillar 5 Hard Mitigation)
// -------------------------------------------------------------
console.log('Test 2: Safe linear pattern matching without regex backtracking');
assert(stateModule.safeMatchEventToContainer(rootContainer, 'Random Event Title', 'ANY'), 'Root matches everything');

const testContainer = {
  id: 'test_c',
  courseFilter: 'AI',
  matchTokens: ['gästföreläsning', 'guest']
};

assert(stateModule.safeMatchEventToContainer(testContainer, 'AI - Gästföreläsning med Mikael', 'AI'), 'Matches course and keyword');
assert(!stateModule.safeMatchEventToContainer(testContainer, 'Matris - Gästföreläsning', 'MATRIS'), 'Fails course filter');
assert(!stateModule.safeMatchEventToContainer(testContainer, 'AI - Normal Lecture', 'AI'), 'Fails token match');

// Verify token stripping handles accidental wildcards safely
const wildContainer = {
  id: 'wild_c',
  matchTokens: ['*handledning*']
};
assert(stateModule.safeMatchEventToContainer(wildContainer, 'Handledning Sal 1', 'AI'), 'Wildcard stripped safely');
console.log('  ✅ Safe linear substring matching confirmed (zero regex backtracking risk)\n');

// -------------------------------------------------------------
// Test 3: Sibling Tie-Breaking via Explicit Priority Integer (Pillar 1)
// -------------------------------------------------------------
console.log('Test 3: Sibling Tie-Breaking via Explicit Priority Integer');
// Register two containers matching the same event:
// Container A: AI General (priority 15)
// Container B: AI Föreläsning (priority 20)
// Container C: AI Gästföreläsning (priority 30)
stateModule.saveContainerRecord('course_ai', {
  name: 'AI Course',
  parentId: 'root',
  courseFilter: 'AI',
  priority: 15,
  rules: { hasPreread: true, prereadMins: 30 }
});

stateModule.saveContainerRecord('sub_ai_lecture', {
  name: 'AI Föreläsning',
  parentId: 'course_ai',
  courseFilter: 'AI',
  matchTokens: ['föreläsning'],
  priority: 20,
  rules: { hasPreread: true, prereadMins: 45 }
});

stateModule.saveContainerRecord('custom_ai_guest', {
  name: 'AI Gästföreläsning',
  parentId: 'sub_ai_lecture',
  courseFilter: 'AI',
  matchTokens: ['gästföreläsning'],
  priority: 30,
  rules: { hasPreread: true, prereadMins: 60 }
});

const chainRes = stateModule.resolveEventContainerChain('AI - Gästföreläsning 3', 'AI');
assert.strictEqual(chainRes.leafContainer.id, 'custom_ai_guest', 'Priority 30 must win as leaf');

// Single-parent lineage check: root -> course_ai -> sub_ai_lecture -> custom_ai_guest
const chainIds = chainRes.chain.map(c => c.id);
assert.deepStrictEqual(chainIds, ['root', 'course_ai', 'sub_ai_lecture', 'custom_ai_guest'], 'Must form strict single-parent chain');
console.log('  ✅ Sibling tie-breaking: explicit priority 30 won over 20 and 15');
console.log('  ✅ Single-parent prototype lineage strictly verified:', chainIds.join(' -> '), '\n');

// -------------------------------------------------------------
// Test 4: Deep-Merge Policy Cascade in rules.js
// -------------------------------------------------------------
console.log('Test 4: Deep-Merge Policy Cascade in rules.js');
// Evaluate policy for AI - Gästföreläsning
global.resolveEventContainerChain = stateModule.resolveEventContainerChain;
global.getOverrideRecord = stateModule.getOverrideRecord;
global.getCoursePolicyRecord = stateModule.getCoursePolicyRecord;

const resolvedPolicy = rulesModule.resolvePolicy('ev_101', 'AI', 'Lecture', null, 'AI - Gästföreläsning 3');
assert.strictEqual(resolvedPolicy.prereadMins, 60, 'Should inherit 60m from custom_ai_guest');
assert.strictEqual(resolvedPolicy.hasPreread, true);
assert.strictEqual(resolvedPolicy.hasReview, true, 'Should inherit review default from root/lecture');
assert.strictEqual(resolvedPolicy.isInstanceOverridden, false);
console.log('  ✅ Inherited leaf container prereadMins: 60m and inherited ancestor review rules\n');

// -------------------------------------------------------------
// Test 5: Instance Override Highest Precedence
// -------------------------------------------------------------
console.log('Test 5: Instance Override Highest Precedence');
stateModule.upsertOverrideRecord('ev_101', {
  skipPreread: true
});

const overriddenPolicy = rulesModule.resolvePolicy('ev_101', 'AI', 'Lecture', null, 'AI - Gästföreläsning 3');
assert.strictEqual(overriddenPolicy.hasPreread, false, 'Instance override must disable preread');
assert.strictEqual(overriddenPolicy.isInstanceOverridden, true, 'Must flag instance overridden');
assert(overriddenPolicy.overriddenFields.includes('hasPreread'));
console.log('  ✅ Instance override took absolute precedence over container chain\n');

// -------------------------------------------------------------
// Test 6: ScriptProperties Sharded Persistence & Indexing
// -------------------------------------------------------------
console.log('Test 6: Sharded Persistence & Indexing (CONTAINER:<id>)');
const customContainer = stateModule.saveContainerRecord('custom_lab_special', {
  name: 'Special Lab Session',
  parentId: 'cat_lab',
  matchTokens: ['special'],
  priority: 25,
  rules: { hasPreread: false, prereadMins: 0, hasReview: true, reviewMins: 45 }
});

assert(scriptProperties['CONTAINER:custom_lab_special'], 'Must store sharded key CONTAINER:custom_lab_special');
/* CHANGED by overhaul P2-4e (2026-09-25): CONTAINER_INDEX is retired; the container list is read from the CONTAINER:
   keys themselves (it used to be one array property that could overflow and drift). The record above IS the listing. */
assert(!('CONTAINER_INDEX' in scriptProperties) || String(scriptProperties['CONTAINER_INDEX']).includes('custom_lab_special'), 'no stale index array is written');

const retrieved = stateModule.getContainerRecord('custom_lab_special');
assert.strictEqual(retrieved.name, 'Special Lab Session');
assert.strictEqual(retrieved.rules.reviewMins, 45);

// Test Deletion
stateModule.deleteContainerRecord('custom_lab_special');
assert(!scriptProperties['CONTAINER:custom_lab_special'], 'Must delete sharded property');
// CHANGED by overhaul P2-4e: CONTAINER_INDEX is retired; deleting the record IS the removal from the list
assert(!String(scriptProperties['CONTAINER_INDEX'] || '').includes('custom_lab_special'), 'Must purge from CONTAINER_INDEX');
console.log('  ✅ Sharded storage, indexing, and deletion verified cleanly\n');

console.log('══════════════════════════════════════════════════════════════');
console.log('🎉 ALL CONTAINER ENGINE UNIT TESTS PASSED CLEANLY (6/6)');
// -------------------------------------------------------------
// Test 7: Junk course groups are refused at the persistence boundary
// -------------------------------------------------------------
//
// ensureCourseGroup() writes a durable course container into the user's
// hierarchy, so whatever reaches it stays. Live production had accumulated
// containers named after prose ('course_final deadline') and a domain
// ('course_antagning.se'), all of which surfaced as bogus Course Groups.
//
// Under require() each file is its own module scope, so the guard inside
// ensureCourseGroup() — which looks the predicate up as a global, exactly as it
// does in Apps Script's shared scope — needs the bridge below or it silently
// no-ops and this test asserts nothing.
global._isPlausibleCourseTag = rulesModule._isPlausibleCourseTag;
assert.strictEqual(typeof global._isPlausibleCourseTag, 'function', 'predicate must be bridged');

console.log('Test 7: Junk course groups are refused');
const junk = ['Antagning.se', 'antagning.se', 'FINAL DEADLINE', 'Heads up, everyone'];
for (const j of junk) {
  assert.strictEqual(stateModule.ensureCourseGroup(j), null, `must refuse junk course group: ${j}`);
}
assert(!scriptProperties['CONTAINER:course_antagning.se'], 'no property may be written for junk');

const real = ['Matris', 'Prestanda', 'Fysik', 'Programming Languages', 'TMATC'];
for (const r of real) {
  const rec = stateModule.ensureCourseGroup(r);
  assert(rec && rec.id === 'course_' + r.toLowerCase(), `must still create a container for: ${r}`);
  assert.strictEqual(rec.courseCode, r, `must preserve the spelling for: ${r}`);
}
console.log('  ✅ Junk refused, real courses still created\n');

console.log('══════════════════════════════════════════════════════════════\n');
