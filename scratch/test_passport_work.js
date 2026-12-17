/* ============================================================
   COURSE PASSPORT ↔ WORK: ONE ITEM, ONE TASK
   ============================================================
   From use: "my exercises are not showing up, my reading chapters are not showing up, my assignments are not
   showing up here. It is disjointed." An assignment in the passport and the same assignment in Work were two
   unrelated records. Now an item and its task are linked (passport_state.js): a task Work already has is linked to
   the item it names; "Plan it" puts an item into Work; the passport's word (done, its date, its hours) reaches the
   task; and a link can be made or undone by hand.
   W1 (2026-09-27, the student's decision): every piece of work in the passport is planned. An assignment or lab with
   no task gets one (source 'passport'); a real task that names it later (Canvas, Work) is adopted and the placeholder
   merged into it, so the item still has exactly one task.

   The real backend in one scope (scratch/overhaul/_kit.js), driven through apiCall. Each section runs its control
   first.
   ============================================================ */
'use strict';
const assert = require('assert');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
const { makeWorld } = require('./overhaul/_kit');

const DAY = 86400000;
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { console.log('  FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}
const BASE = Date.now();
const EXAM = (() => { const d = new Date(BASE + 30 * DAY); d.setHours(9, 0, 0, 0); return d.getTime(); })();
const LAB = (() => { const d = new Date(BASE + 6 * DAY); d.setHours(13, 0, 0, 0); return d.getTime(); })();
function world() {
  const w = makeWorld({ now: new Date(BASE) });
  assert.deepStrictEqual(w.loadErrors, []);
  w.addFeed('AI');
  const r = api(w, 'passport_create', { courseId: 'AI', requirements: [{ name: 'Lab 1', kind: 'lab' }, { name: 'Tentamen', kind: 'exam' }] });
  assert.strictEqual(r.status, 'success', r.message);
  return w;
}
const api = (w, a, p) => JSON.parse(JSON.stringify(w.call('apiCall', a, p || {})));
const ok = (r) => { assert.strictEqual(r.status, 'success', JSON.stringify(r).slice(0, 300)); return r; };
const node = (w, id) => { const p = api(w, 'get_passports', { courseId: 'AI' }).passports[0].passport; const f = (n) => n.id === id ? n : n.children.reduce((a, c) => a || f(c), null); return f(p); };
const task = (w, id) => (w.store['TASK:' + id] ? JSON.parse(w.store['TASK:' + id]) : null);
const addTask = (w, title, extra) => ok(api(w, 'add_task', Object.assign({ course: 'AI', title, hours: '4', dueTime: new Date(LAB + DAY).toISOString(), skipEngine: true }, extra || {}))).taskId;

console.log('Passport ↔ Work');
console.log('\n1. A task Work has is the item it names');
test('control: a task that names no item stays unlinked (Lab 1 has its own planned task, not this one)', () => {
  const w = world();
  const id = addTask(w, 'Handledning questions');
  const lab = node(w, 'lab_1').linkedTaskId;
  assert(lab && lab !== id, 'Lab 1 is planned by its own task');
  assert.strictEqual(task(w, lab).source, 'passport');
  assert(!task(w, id).passport, 'the unrelated task is linked to any item');
});
test('a task "Laboration 1" in Work is linked to Lab 1, and from then on is due when the passport says', () => {
  const w = world();
  const placeholder = node(w, 'lab_1').linkedTaskId;
  const id = addTask(w, 'Laboration 1 - Sortering');
  assert.strictEqual(node(w, 'lab_1').linkedTaskId, id);
  assert.deepStrictEqual([task(w, placeholder).completed, task(w, placeholder).completedReason, task(w, placeholder).mergedInto], [true, 'merged', id],
    'the placeholder task for Lab 1 is merged into the real one: one item, one task');
  ok(api(w, 'passport_edit_node', { courseId: 'AI', nodeId: 'lab_1', fields: { attemptDate: LAB } }));
  assert.strictEqual(task(w, id).dueAtMs, LAB);
});
test('an exam task only ever stands for an exam', () => {
  const w = world();
  const prep = addTask(w, 'Tentamen prep notes');
  assert.strictEqual(node(w, 'tentamen').linkedTaskId, null, 'an assignment named after the exam is not the exam');
  assert(prep);
  const ex = addTask(w, 'Tentamen', { kind: 'exam', dueTime: new Date(EXAM).toISOString() });
  assert.strictEqual(node(w, 'tentamen').linkedTaskId, ex);
});

console.log('\n2. "Plan it": an item into Work');
test('control: a chapter of the exam is not given a task unasked (the exam plans it); a lab is', () => {
  const w = world();
  ok(api(w, 'passport_add_node', { courseId: 'AI', parentId: 'tentamen', name: 'Kapitel 1', estimateHours: 6 }));
  assert.strictEqual(node(w, 'tentamen_kapitel_1').linkedTaskId, null);
  assert(node(w, 'lab_1').linkedTaskId);
});
test('a chapter of the exam goes into Work with its name, its hours and the exam\'s date, and is linked', () => {
  const w = world();
  ok(api(w, 'passport_edit_node', { courseId: 'AI', nodeId: 'tentamen', fields: { attemptDate: EXAM } }));
  ok(api(w, 'passport_add_node', { courseId: 'AI', parentId: 'tentamen', name: 'Kapitel 1', estimateHours: 6 }));
  const r = ok(api(w, 'passport_plan_node', { courseId: 'AI', nodeId: 'tentamen_kapitel_1' }));
  const t = task(w, r.taskId);
  assert.deepStrictEqual([t.title, t.estHours, t.dueAtMs, t.passport.nodeId], ['Tentamen: Kapitel 1', 6, EXAM, 'tentamen_kapitel_1']);
  assert.strictEqual(node(w, 'tentamen_kapitel_1').linkedTaskId, r.taskId);
  assert.strictEqual(api(w, 'passport_plan_node', { courseId: 'AI', nodeId: 'tentamen_kapitel_1' }).status, 'error', 'already in Work');
});

console.log('\n3. The passport\'s word reaches the task');
test('ticked done in the passport, the task is done; unticked, it opens again', () => {
  const w = world();
  ok(api(w, 'passport_add_node', { courseId: 'AI', parentId: 'tentamen', name: 'Kapitel 1', estimateHours: 6 }));
  const id = ok(api(w, 'passport_plan_node', { courseId: 'AI', nodeId: 'tentamen_kapitel_1' })).taskId;
  ok(api(w, 'passport_record_step', { courseId: 'AI', nodeId: 'tentamen_kapitel_1', step: 'done' }));
  assert.strictEqual(task(w, id).completed, true);
  ok(api(w, 'passport_record_step', { courseId: 'AI', nodeId: 'tentamen_kapitel_1', step: 'not_started' }));
  assert.strictEqual(!!task(w, id).completed, false);
});
test('a missed lab: planned as overdue since the missed date until the next chance has a date, then due then', () => {
  const w = world();
  const id = addTask(w, 'Lab 1');
  ok(api(w, 'passport_edit_node', { courseId: 'AI', nodeId: 'lab_1', fields: { attemptDate: LAB } }));
  ok(api(w, 'passport_record_step', { courseId: 'AI', nodeId: 'lab_1', step: 'missed', attempt: 1 }));
  assert.deepStrictEqual([task(w, id).passport.hold, task(w, id).dueAtMs], [false, LAB], 'W2: planned as overdue since the missed date, not held');
  ok(api(w, 'passport_edit_node', { courseId: 'AI', nodeId: 'lab_1', fields: { attemptDate: LAB + 14 * DAY } }));
  assert.deepStrictEqual([task(w, id).passport.hold, task(w, id).dueAtMs], [false, LAB + 14 * DAY]);
});

console.log('\n4. By hand');
test('link, refuse a task that stands for another item, unlink; one Undo takes back a write and the link it made', () => {
  const w = world();
  const id = addTask(w, 'Something else');
  ok(api(w, 'passport_link_task', { courseId: 'AI', nodeId: 'lab_1', taskId: id }));
  assert.strictEqual(node(w, 'lab_1').linkedTaskId, id);
  assert.strictEqual(api(w, 'passport_link_task', { courseId: 'AI', nodeId: 'tentamen', taskId: id }).status, 'error');
  ok(api(w, 'passport_link_task', { courseId: 'AI', nodeId: 'lab_1', taskId: null }));
  assert.strictEqual(node(w, 'lab_1').linkedTaskId, null);
  // a task first, then the item that names it: added and linked in one write, undone in one
  const t2 = addTask(w, 'Seminarium 2');
  const add = ok(api(w, 'passport_add_node', { courseId: 'AI', parentId: 'AI', name: 'Seminarium 2', kind: 'seminar' }));
  assert.strictEqual(node(w, add.extra.id).linkedTaskId, t2);
  ok(api(w, add.undo.action, add.undo.params));
  assert.strictEqual(node(w, add.extra.id), null);
});

console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
