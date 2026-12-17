/* ============================================================
   TEST_STAGE3B.JS — Stage 3B Infrastructure & RPC State Tests
   ============================================================ */

const assert = require('assert');

// ── Load Modules ──
const rules = require('../scratch_inspect/rules.js');
const state = require('../scratch_inspect/assignment_state.js');

// Apps Script gives every file one shared global scope, so assignment_state.js
// can call createTaskRecord()/createContainerRecord() straight out of rules.js.
// Under require() each file is its own module scope and those lookups silently
// fall through their `typeof x === 'function'` guards, so the record builders
// quietly return raw, un-normalised input. Bridge the same set the other
// require()-based suites bridge, or these tests measure the harness, not the app.
global.createTaskRecord = state.createTaskRecord || rules.createTaskRecord;
global.createContainerRecord = state.createContainerRecord || rules.createContainerRecord;
global.createFlightPlanItem = state.createFlightPlanItem || rules.createFlightPlanItem;
global.classifyAcademicEvent = rules.classifyAcademicEvent;
global.resolveDomainCourse = rules.resolveDomainCourse;
global.cleanEventTitle = rules.cleanEventTitle;

let passed = 0;
let total = 0;

function check(desc, condition) {
  total++;
  if (condition) {
    passed++;
    console.log(`  ✅ ${desc}`);
  } else {
    console.error(`  ❌ FAIL: ${desc}`);
  }
}

console.log('\n══════════════════════════════════════════');
console.log('  TEST 1: rules.js Configuration & Policy Cascade');
console.log('══════════════════════════════════════════');

check('GLOBAL_DEFAULTS exists and is an object', typeof rules.GLOBAL_DEFAULTS === 'object');
check('BASELINE_CHUNKS_PER_DAY is 2', rules.GLOBAL_DEFAULTS.BASELINE_CHUNKS_PER_DAY === 2);
check('MAX_CHUNKS_PER_DAY is 4', rules.GLOBAL_DEFAULTS.MAX_CHUNKS_PER_DAY === 4);
check('CHUNK_DURATION_MIN is 50', rules.GLOBAL_DEFAULTS.CHUNK_DURATION_MIN === 50);
check('SETTLING_WINDOW_MS is 60000', rules.SETTLING_WINDOW_MS === 60000);
check('POMODORO_WORK_MIN is 50', rules.POMODORO_WORK_MIN === 50);
check('EXAM_TAPER_HOURS is 24', rules.GLOBAL_DEFAULTS.EXAM_TAPER_HOURS === 24);
check('EXAM_QUIET_BUFFER_MIN is 60', rules.GLOBAL_DEFAULTS.EXAM_QUIET_BUFFER_MIN === 60);

// Test resolvePolicy cascade:
// 1. Default fallback
const defaultPol = rules.resolvePolicy(null, null, null);
check('resolvePolicy default has BASELINE_CHUNKS_PER_DAY=2', defaultPol.BASELINE_CHUNKS_PER_DAY === 2);

// 2. Category level override
const examPol = rules.resolvePolicy(null, null, 'EXAM');
check('resolvePolicy with EXAM category has preBufferMin=60', examPol.preBufferMin === 60);

// 3. Course level override
rules.COURSE_RULES['TEST_COURSE'] = { maxDailyChunks: 3 };
const coursePol = rules.resolvePolicy(null, 'TEST_COURSE', null);
check('resolvePolicy course override took precedence', coursePol.maxDailyChunks === 3);

// 4. Event level override
const eventOverrides = { 'ev_123': { CHUNK_DURATION_MIN: 45, maxDailyChunks: 1 } };
const eventPol = rules.resolvePolicy('ev_123', 'TEST_COURSE', 'EXAM', eventOverrides);
check('resolvePolicy event-level override took highest precedence', eventPol.CHUNK_DURATION_MIN === 45 && eventPol.maxDailyChunks === 1);


console.log('\n══════════════════════════════════════════');
console.log('  TEST 2: Sharded Property Helpers (TASK, SESSION, OVERRIDE)');
console.log('══════════════════════════════════════════');

// Test TASK:<id>
state.upsertTaskRecord('task_ai_1', {
  course: 'AI',
  title: 'Problem Set 1',
  estHours: 5.0,
  completedChunks: 2
});

const task1 = state.getTaskRecord('task_ai_1');
check('getTaskRecord retrieves inserted task', task1 && task1.title === 'Problem Set 1');
check('Task auto-calculates totalChunks', task1.totalChunks === 6);

const allTasks = state.listAllTaskRecords();
check('listAllTaskRecords contains task_ai_1', allTasks.some(t => t.id === 'task_ai_1'));

const openTasks = state.listOpenTaskRecords();
check('listOpenTaskRecords contains incomplete task', openTasks.some(t => t.id === 'task_ai_1'));

// Complete task
state.update_task({ taskId: 'task_ai_1', completed: true });
const openAfterComp = state.listOpenTaskRecords();
check('listOpenTaskRecords excludes completed task', !openAfterComp.some(t => t.id === 'task_ai_1'));

// Test OVERRIDE:<id>
state.upsertOverrideRecord('ev_override_1', { notes: 'Custom focus', skipPreread: true });
const ov1 = state.getOverrideRecord('ev_override_1');
check('getOverrideRecord retrieves inserted override', ov1 && ov1.skipPreread === true);

const allOverrides = state.listAllOverrideRecords();
check('listAllOverrideRecords includes override', allOverrides.some(o => o.eventId === 'ev_override_1'));

state.deleteOverrideRecord('ev_override_1');
check('deleteOverrideRecord removes override', state.getOverrideRecord('ev_override_1') === null);

// Test SESSION normalization
state.upsertSessionRecord('SESSION:sess_99', { course: 'Math', title: 'Calculus Block' });
const sNorm1 = state.getSessionRecord('SESSION:sess_99');
const sNorm2 = state.getSessionRecord('sess_99');
check('getSessionRecord works with SESSION: prefix', sNorm1 && sNorm1.title === 'Calculus Block');
check('getSessionRecord works without SESSION: prefix', sNorm2 && sNorm2.title === 'Calculus Block');


console.log('\n══════════════════════════════════════════');
console.log('  TEST 3: Reversible Oppositional Counterparts & 60s Settling Window');
console.log('══════════════════════════════════════════');

const t0 = 1770000000000;
const testSessId = 'sess_stuck_test';

// Step 3a: Fresh stuck tap at t0
const resStuck1 = state.reflect_session({
  sessionId: testSessId,
  reflection: 'stuck',
  nowMs: t0
});
check('reflect_session returns success', resStuck1.status === 'success');
check('First stuck tap records settlingSince timestamp', resStuck1.session.settlingSince === t0);
check('First stuck tap does NOT increment consecutiveStuck yet (in settling window)', (resStuck1.session.consecutiveStuck || 0) === 0);

// Step 3b: Oppositional correction within 30s (t0 + 30s): Tapping Flow clears Stuck immediately
const resFlow1 = state.reflect_session({
  sessionId: testSessId,
  reflection: 'flow',
  nowMs: t0 + 30000
});
check('Flow clears consecutiveStuck back to 0', resFlow1.session.consecutiveStuck === 0);
check('Flow clears settlingSince timer', resFlow1.session.settlingSince === null);
check('Flow clears handledningRecommended', resFlow1.session.handledningRecommended === false);

// Step 3c: Student gets stuck again at t1, remains stuck past 60s (t1 + 65s)
const t1 = t0 + 100000;
state.reflect_session({ sessionId: testSessId, reflection: 'stuck', nowMs: t1 });

// Second check after settling window has elapsed:
const resStuckElapsed = state.reflect_session({
  sessionId: testSessId,
  reflection: 'stuck',
  nowMs: t1 + 65000
});
check('Settling window elapsed: consecutiveStuck incremented to 1', resStuckElapsed.session.consecutiveStuck === 1);
check('settlingSince reset for subsequent transition', resStuckElapsed.session.settlingSince === null);

// Step 3d: Second consecutive stuck session past settling window triggers Handledning recommendation
const t2 = t1 + 200000;
state.reflect_session({ sessionId: testSessId, reflection: 'stuck', nowMs: t2 });
const resStuck2 = state.reflect_session({
  sessionId: testSessId,
  reflection: 'stuck',
  nowMs: t2 + 65000
});
check('Second stuck incremented consecutiveStuck to 2', resStuck2.session.consecutiveStuck === 2);
check('consecutiveStuck >= 2 flags handledningRecommended=true', resStuck2.session.handledningRecommended === true);

// Step 3e: Breakthrough! Tapping Flow immediately clears everything (zero-anxiety undo)
const resBreakthrough = state.reflect_session({
  sessionId: testSessId,
  reflection: 'flow',
  nowMs: t2 + 70000
});
check('Breakthrough Flow resets consecutiveStuck to 0', resBreakthrough.session.consecutiveStuck === 0);
check('Breakthrough Flow clears handledningRecommended', resBreakthrough.session.handledningRecommended === false);


console.log('\n══════════════════════════════════════════');
console.log('  TEST 4: Reversible Push <-> Restore Actions');
console.log('══════════════════════════════════════════');

const pushSessId = 'sess_push_test';
state.upsertSessionRecord(pushSessId, { course: 'Prestanda', title: 'Profiling Lab', status: 'active' });

const resPush = state.push_session({ sessionId: pushSessId });
check('push_session marks status=pushed', resPush.session.status === 'pushed');
check('push_session sets pushedAt timestamp', !!resPush.session.pushedAt);

const resRestore = state.restore_session({ sessionId: pushSessId });
check('restore_session marks status=active', resRestore.session.status === 'active');
check('restore_session clears pushedAt', resRestore.session.pushedAt === null);


console.log('\n══════════════════════════════════════════');
console.log('  TEST 5: update_task and set_energy RPCs');
console.log('══════════════════════════════════════════');

state.upsertTaskRecord('task_hours_test', { course: 'AI', title: 'Neural Nets', estHours: 4.0 });
const resUpdH = state.update_task({ taskId: 'task_hours_test', deltaHours: 1.5 });
check('update_task with deltaHours increased estHours to 5.5', resUpdH.task.estHours === 5.5);

const resEnergy = state.set_energy({ score: 4 });
check('set_energy returns success', resEnergy.status === 'success');
check('set_energy score is 4', resEnergy.score === 4);
check('set_energy multiplier > 1.0 for score 4', resEnergy.multiplier >= 1.1);


console.log('\n══════════════════════════════════════════');
console.log('  TEST 6: get_cockpit_state Aggregation');
console.log('══════════════════════════════════════════');

// Create active task for flight plan
state.upsertTaskRecord('flight_task_1', {
  course: 'Matris',
  title: 'Eigenvalues Lab',
  estHours: 6.0,
  completedChunks: 2,
  completed: false,
  dueAtMs: t0 + 4 * 86400000 // 4 days left
});

const cockpit = state.get_cockpit_state({ nowMs: t0 });
check('get_cockpit_state returns success', cockpit.status === 'success');
check('cockpit includes flightPlan array', Array.isArray(cockpit.flightPlan));
check('flightPlan has at least one active task', cockpit.flightPlan.length > 0);

const flightItem = cockpit.flightPlan.find(f => f.taskId === 'flight_task_1');
check('flightPlan calculates remainingChunks', flightItem && flightItem.remainingChunks === (flightItem.totalChunks - 2));
check('flightPlan calculates burnRate', flightItem && flightItem.burnRate > 0);
check('flightPlan provides pacingStatus and pacingMessage', flightItem && !!flightItem.pacingStatus && !!flightItem.pacingMessage);
check('cockpit includes deficitTelemetry structure', typeof cockpit.deficitTelemetry === 'object');
check('cockpit includes energyScore', typeof cockpit.energyScore === 'number');


console.log('\n════════════════════════════════════════════');
console.log('  RESULTS');
console.log('════════════════════════════════════════════');
console.log(`  Passed: ${passed}`);
console.log(`  Failed: ${total - passed}`);
console.log(`  Total:  ${total}`);
console.log('════════════════════════════════════════════\n');

if (passed === total) {
  console.log('✅ All Stage 3B tests passed!');
  process.exit(0);
} else {
  console.error(`❌ ${total - passed} tests failed!`);
  process.exit(1);
}
