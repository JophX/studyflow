const assert = require('assert');
const path = require('path');

// Mock PropertiesService and Logger for Node environment
const mockStorage = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => mockStorage[k] || null,
    setProperty: (k, v) => { mockStorage[k] = String(v); },
    deleteProperty: (k) => { delete mockStorage[k]; },
    getProperties: () => ({ ...mockStorage })
  })
};
global.Logger = { log: () => {} };

// Load domain rules and state
const rules = require('../scratch_inspect/rules.js');
const {
  GLOBAL_DEFAULTS,
  resolveDomainCourse,
  createTaskRecord,
  createContainerRecord,
  createFlightPlanItem
} = rules;

const assignmentState = require('../scratch_inspect/assignment_state.js');
const {
  listAllContainers,
  safeMatchEventToContainer,
  resolveEventContainerChain,
  assignEventToContainer
} = assignmentState;

console.log('══════════════════════════════════════════════════════════════');
console.log('🧪 TEST: PHASE 2 FEATURES (PERSONAL CONTAINERS, UNGROUPED TIMEEDIT, EXAM END TIME, FLIGHT PLAN RETENTION)');
console.log('══════════════════════════════════════════════════════════════\n');

// 1. Personal Container Tests
console.log('Test 1: personal events are recognised, and carry no prep and no debt');
const allContainers = listAllContainers();
const pCont = allContainers.find(c => c.id === 'cat_personal');
assert(pCont, 'cat_personal must exist in listAllContainers()');
assert.strictEqual(pCont.id, 'cat_personal');
assert.strictEqual(pCont.name, 'Personal Events');

// This block used to assert the four flags on `pCont.rules`. They were dead
// there and the test could not tell: `hasPreread` and `hasReview` are
// CONTAINER_STRUCTURAL_RULE_KEYS, so the cascade discarded them, and module2
// gates on `classifyAcademicEvent(title).hasPreread` — the type, not the
// container — so it never consulted them either. Asserting on the container's
// rules bag was asserting that a value had been written, not that anything
// read it, which is how every lunch in the calendar got a pre-read.
// The policy now lives on a shipped, editable event type. So assert the thing
// the user actually experiences: what a personal event resolves to.
assert.deepStrictEqual(Object.keys(pCont.rules || {}), [],
  'cat_personal states a grouping, not a policy — the type layer owns behaviour');

const personal = rules.classifyAcademicEvent('Lunch på kårhuset');
assert.strictEqual(personal.id, 'personal', 'a lunch is recognised as a personal event');
assert.strictEqual(personal.hasPreread, false, 'Personal events must have 0 preread');
assert.strictEqual(personal.hasReview, false, 'Personal events must have 0 review');
assert.strictEqual(personal.generatesMissedDebt, false, 'Personal events must have 0 missed debt');
assert.strictEqual(personal.canCollide, false, 'Personal events must not collide');

// And that the type reaches the resolved policy, not just the classifier.
const personalPolicy = rules.resolvePolicy('Lunch på kårhuset', 'General', null, null, 'Lunch på kårhuset');
assert.strictEqual(personalPolicy.hasPreread, false, 'the resolved policy must agree');
assert.strictEqual(personalPolicy.canCollide, false, 'canCollide must survive into the policy');
assert.strictEqual(personalPolicy.generatesMissedDebt, false);

// Nothing academic was caught by the same net: the personal type is last, so
// every academic type outranks it.
assert.strictEqual(rules.classifyAcademicEvent('Föreläsning 1').id, 'lecture',
  'a lecture that mentions a personal word is still a lecture');
assert.strictEqual(rules.classifyAcademicEvent('Föreläsning om tandläkare').id, 'lecture',
  'the personal type must not outrank an academic one');

// Verify safeMatchEventToContainer(container, eventSummary, courseCode)
assert.strictEqual(safeMatchEventToContainer(pCont, 'Lunch på kårhuset', 'General'), true, 'Lunch should match cat_personal');
assert.strictEqual(safeMatchEventToContainer(pCont, 'Träning på gymmet', 'Personal'), true, 'Gym should match cat_personal');

// Verify resolveEventContainerChain resolves to cat_personal leaf
const resolvedPersonal = resolveEventContainerChain('Lunch på kårhuset', 'General');
assert(resolvedPersonal && resolvedPersonal.leafContainer, 'Should resolve leafContainer');
assert.strictEqual(resolvedPersonal.leafContainer.id, 'cat_personal', 'Leaf container must be cat_personal');
console.log('  ✅ personal events resolve with non-colliding zero-debt policy and token matching');

// 2. Exam End Time & Duration Tests in quick_task
console.log('\nTest 2: Exam end time defaults to 4 hours in quick_task');
const tasksClient = require('../scratch_inspect/quick_task.js');
let createdEventData = null;
global.CalendarApp = {
  getDefaultCalendar: () => ({
    getEvents: () => [],
    createEvent: (title, start, end, opts) => {
      createdEventData = { title, start, end, opts };
      return {
        getId: () => 'ev_exam_test_123',
        getTitle: () => title,
        getStartTime: () => start,
        getEndTime: () => end,
        setColor: () => {},
        setDescription: () => {}
      };
    }
  })
};
global.getActiveCalendar = global.CalendarApp.getDefaultCalendar;

const startTime = new Date('2026-10-15T09:00:00Z');
tasksClient.createQuickUniversityTask('5DV037', 'Sluttentamen', 20, 14, {
  dueTime: startTime,
  kind: 'exam'
});
assert(createdEventData, 'createdEventData should be recorded');
const durationMs = createdEventData.end.getTime() - createdEventData.start.getTime();
assert.strictEqual(durationMs, 4 * 3600000, 'Default exam duration must be 4 hours (14400000 ms)');
console.log('  ✅ Exam task created with verified 4-hour duration (09:00 -> 13:00)');

// Test custom 5-hour duration
tasksClient.createQuickUniversityTask('5DV037', 'Salstenta 5h', 25, 14, {
  dueTime: startTime,
  durationHours: 5.0,
  kind: 'exam'
});
const duration5hMs = createdEventData.end.getTime() - createdEventData.start.getTime();
assert.strictEqual(duration5hMs, 5 * 3600000, 'Custom 5h exam duration must be 5 hours');
console.log('  ✅ Custom 5-hour duration option verified');

// 3. Flight Plan Item Invariant for Completed Tasks
console.log('\nTest 3: Flight plan retains completed tasks with emerald badge');
const completedItem = createFlightPlanItem({
  taskId: 'task_math_comp',
  course: 'Matris',
  title: 'Lab 1 Matrix Algebra',
  totalChunks: 6,
  remainingChunks: 0,
  burnRate: 0,
  daysLeft: 2,
  status: 'completed',
  pacingStatus: 'complete'
});
assert.strictEqual(completedItem.status, 'completed', 'Completed item status must be completed');
assert.strictEqual(completedItem.remainingChunks, 0);
assert.strictEqual(completedItem.statusColor, '#34d399', 'Completed item status color must be emerald');
assert.strictEqual(completedItem.isCompleted, true, 'isCompleted flag must be true');
console.log('  ✅ Flight plan completed item verified with emerald styling');

// 4. TimeEdit Ungrouped Item Assignment Persistence
console.log('\nTest 4: TimeEdit ungrouped item assignment to container');
const assignRes = assignEventToContainer('ev_timeedit_999', 'course_5dv037', '5DV037');
assert(assignRes.success, 'assignEventToContainer should return success');
assert.strictEqual(assignRes.override.containerId, 'course_5dv037');

// Verify resolution uses the override
const resOv = resolveEventContainerChain('Unknown Lecture', 'Unknown', 'ev_timeedit_999');
assert(resOv && resOv.chain.length > 0, 'Chain should resolve');
assert.strictEqual(resOv.leafContainer.id, 'course_5dv037', 'Resolved container should be course_5dv037 via OVERRIDE shard');
console.log('  ✅ assignEventToContainer persisted to OVERRIDE shard and resolved correctly in chain');

console.log('\n══════════════════════════════════════════════════════════════');
console.log('🎉 ALL PHASE 2 FEATURE TESTS PASSED (4/4)');
console.log('══════════════════════════════════════════════════════════════\n');
