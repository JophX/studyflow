const assert = require('assert');
const path = require('path');

const DIR = path.resolve(__dirname, '..', 'scratch_inspect');
const triggers = require(path.join(DIR, 'module6_triggers.js'));

// Mock CalendarApp, PropertiesService, Clock
globalThis.Clock = { now: () => new Date() };
globalThis.isStudyBlockTitle = (t) => /^🎯|\[STUDY\]|\[PRE-READ\]|\[REVIEW\]|🫐/i.test(t);

let deletedEvents = [];
globalThis.CalendarApp = {
  getDefaultCalendar: () => ({
    getEvents: (s, e) => [
      { getTitle: () => '🫐 Catch-Up · Matris · Laboration Recovery', deleteEvent: function() { deletedEvents.push(this.getTitle()); } },
      { getTitle: () => '🎯 Exam (1/18) [Concept Synthesis] · 5DV037: Exam', deleteEvent: function() { deletedEvents.push(this.getTitle()); } },
      { getTitle: () => 'Real Lecture Matris', deleteEvent: function() { deletedEvents.push(this.getTitle()); } }
    ]
  })
};

let deletedProps = [];
globalThis.PropertiesService = {
  getScriptProperties: () => ({
    deleteProperty: (k) => { deletedProps.push(k); },
    getProperty: (k) => null,
    setProperty: (k, v) => {}
  })
};

let deletedTasks = [];
globalThis.listAllTaskRecords = () => [{ id: 'task-1' }, { id: 'task-2' }];
globalThis.deleteTaskRecord = (id) => { deletedTasks.push(id); };

let deletedContainers = [];
globalThis.listAllContainers = () => [
  { id: 'root', isBuiltin: true },
  { id: 'course_antagning.se', isBuiltin: false },
  { id: 'course_ai', isBuiltin: false }
];
globalThis.deleteContainerRecord = (id) => { deletedContainers.push(id); };

globalThis.setUnclassifiedEventTypeId = (id) => id;

const res = triggers.apiCall('nuke_scheduling_state', {});
console.log('nuke result:', res);

assert.strictEqual(res.status, 'success');
assert.strictEqual(res.report.deletedStudyBlocks, 2);
assert.strictEqual(res.report.deletedTasks, 2);
assert.strictEqual(res.report.deletedJunkContainers, 1);
assert.ok(deletedProps.includes('SESSION_MAP'));
assert.ok(deletedProps.includes('DEBT_MINUTES'));
assert.ok(deletedEvents.includes('🫐 Catch-Up · Matris · Laboration Recovery'));
assert.ok(deletedEvents.includes('🎯 Exam (1/18) [Concept Synthesis] · 5DV037: Exam'));
assert.ok(!deletedEvents.includes('Real Lecture Matris'), 'Real lecture must NOT be deleted');

console.log('ALL NUKE TESTS PASSED!');
