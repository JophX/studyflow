/* ============================================================
   COURSE PASSPORT: CANVAS DEADLINES DATE THE ITEMS THEY NAME
   ============================================================
   From use: Lab 1 was due 2026-09-22 13:00, a date Canvas had all along, and the passport did not know it, so the
   deadline went by unannounced. The Canvas sync now hands every deadline to passportLinkCanvasDeadline
   (passport_state.js), which dates the ONE passport item the title names (passport_model.js deadlineMatch).

   The matcher in isolation first, then end to end: the real backend in one scope (scratch/overhaul/_kit.js), a
   Canvas feed as ICS, the real syncCanvasFeed. Each section runs its control first.
   ============================================================ */
'use strict';
const assert = require('assert');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
const P = require('../scratch_inspect/passport_model.js');
const { makeWorld, icsCalendar, DEFAULT_FILES } = require('./overhaul/_kit');

const DAY = 86400000;
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { console.log('  FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}
const course = (reqs) => P.normalizeIngest(reqs, { id: 'AI', enrolled: true }, {}).root;

console.log('Canvas deadlines and the passport');
console.log('\n1. Which item a title names');
test('control: a title naming nothing in the passport matches nothing', () => {
  assert.strictEqual(P.deadlineMatch(course([{ name: 'Lab 1', kind: 'lab' }]), 'Seminar preparation'), null);
});
test('whole words, in order, with Swedish forms folded: "Laboration 1: Sortering" is Lab 1, never Lab 10', () => {
  const root = course([{ name: 'Lab 1', kind: 'lab' }, { name: 'Lab 10', kind: 'lab' }]);
  assert.strictEqual(P.deadlineMatch(root, 'Laboration 1: Sortering'), 'lab_1');
  assert.strictEqual(P.deadlineMatch(root, 'Lab 10 - Grafer'), 'lab_10');
  assert.strictEqual(P.deadlineMatch(root, 'Lab 11'), null);
});
test('the most specific name wins; two items equally named is no answer; a sit-down exam is never matched', () => {
  const root = course([{ name: 'Lab 1', kind: 'lab' }, { name: 'Tenta', kind: 'exam' }, { name: 'Rapport', kind: 'assignment' }, { name: 'Rapport', kind: 'assignment' }]);
  assert.strictEqual(P.deadlineMatch(root, 'Tenta: anmälan'), null, 'exams are dated by the timetable');
  assert.strictEqual(P.deadlineMatch(root, 'Rapport'), null, 'two “Rapport”: not guessed');
  const deeper = P.passportAddNode(root, 'lab_1', { name: 'Lab 1 part 2', kind: 'assignment' }).root;
  assert.strictEqual(P.deadlineMatch(deeper, 'Lab 1 part 2 deadline'), 'lab_1_lab_1_part_2');
});

console.log('\n2. End to end: the Canvas sync dates the item');
const DUE = (() => { const d = new Date(Date.now() + 6 * DAY); d.setHours(13, 0, 0, 0); return d.getTime(); })();
function world(reqs) {
  const w = makeWorld({ now: new Date(), files: DEFAULT_FILES.concat(['module1b_canvas.js']) });   // the app loads it (backendEngine.ts)
  assert.deepStrictEqual(w.loadErrors, []);
  w.addFeed('AI');
  const r = JSON.parse(JSON.stringify(w.call('apiCall', 'passport_create', { courseId: 'AI', requirements: reqs || [{ name: 'Lab 1', kind: 'lab' }, { name: 'Projekt', kind: 'assignment' }] })));
  assert.strictEqual(r.status, 'success', r.message);
  return w;
}
const canvas = (w, events) => w.call('syncCanvasFeed', icsCalendar(events.map((e, i) => Object.assign({ uid: 'cv-' + i, startMs: e.dueMs, endMs: e.dueMs }, e))));
const node = (w, id) => { const p = JSON.parse(JSON.stringify(w.call('apiCall', 'get_passports', { courseId: 'AI' }))).passports[0].passport; const f = (n) => n.id === id ? n : n.children.reduce((a, c) => a || f(c), null); return f(p); };
const tag = (t) => t + ' [AI]';
test('control: without a Canvas feed the lab has no date', () => {
  assert.strictEqual(node(world(), 'lab_1').attempts[0].date, null);
});
test('a Canvas deadline dates the lab it names, from Canvas, and leaves the rest alone', () => {
  const w = world();
  const r = JSON.parse(JSON.stringify(canvas(w, [{ summary: tag('Laboration 1: Sortering'), dueMs: DUE }])));
  assert.notStrictEqual(r.status, 'error', JSON.stringify(r));
  const a = node(w, 'lab_1').attempts[0];
  assert.deepStrictEqual([a.date, a.dateSource, a.sourceUid], [DUE, 'canvas', 'cv-0']);
  assert.strictEqual(node(w, 'projekt').attempts[0].date, null);
  const hs = JSON.parse(JSON.stringify(w.call('apiCall', 'get_passport_history', { courseId: 'AI' }))).entries;
  assert(hs.some((h) => h.label === 'Canvas dated “Lab 1”' && h.quiet), JSON.stringify(hs.map((h) => h.label)));
  // the task Canvas made for it in Work is the same item: linked, and due when the passport says
  const taskId = node(w, 'lab_1').linkedTaskId;
  assert(taskId, 'linked to its Work task');
  const task = JSON.parse(w.store['TASK:' + taskId]);
  assert.deepStrictEqual([task.dueAtMs, task.passport.nodeId], [DUE, 'lab_1']);
});
test('a moved deadline follows; the student\'s own date is never overwritten', () => {
  const w = world();
  canvas(w, [{ summary: tag('Lab 1'), dueMs: DUE }]);
  canvas(w, [{ summary: tag('Lab 1'), dueMs: DUE + DAY }]);
  assert.strictEqual(node(w, 'lab_1').attempts[0].date, DUE + DAY);
  const w2 = world();
  w2.call('apiCall', 'passport_edit_node', { courseId: 'AI', nodeId: 'lab_1', fields: { attemptDate: DUE - DAY } });
  canvas(w2, [{ summary: tag('Lab 1'), dueMs: DUE }]);
  assert.deepStrictEqual([node(w2, 'lab_1').attempts[0].date, node(w2, 'lab_1').attempts[0].dateSource], [DUE - DAY, 'user']);
});
test('a missed lab\'s old deadline does not become its next chance\'s; the next chance waits for its own date', () => {
  const w = world();
  canvas(w, [{ summary: tag('Lab 1'), dueMs: DUE }]);
  w.call('apiCall', 'passport_record_step', { courseId: 'AI', nodeId: 'lab_1', step: 'missed', attempt: 1 });
  canvas(w, [{ summary: tag('Lab 1'), dueMs: DUE }]);
  const n = node(w, 'lab_1');
  assert.deepStrictEqual([n.attempts.length, n.attempts[1].date], [2, null]);
});

console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
