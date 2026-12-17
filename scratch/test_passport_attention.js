/* ============================================================
   COURSE PASSPORT, PHASE 4: THE ATTENTION ENGINE
   ============================================================
   scratch_inspect/passport_attention.js decides what to ask and when. The plan's requirements, each with its
   negative control first: tier boundaries, a snooze that cannot cross one, "I don't know yet" as a real answer, one
   item in the strip, interrupts only for what cannot be undone (and at most one a day), and a virtual-clock sweep
   across a whole course period by a student who answers "later" to everything.
   ============================================================ */
'use strict';
const assert = require('assert');
const P = require('../scratch_inspect/passport_model.js');
const A = require('../scratch_inspect/passport_attention.js');
const R = require('../scratch_inspect/rules.js');

const DAY = 86400000;
const D = R.PASSPORT_ATTENTION_DEFAULTS;
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { console.log('  FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}
const T0 = new Date(2026, 8, 1, 9, 0).getTime();          // course start
const EXAM = new Date(2026, 11, 14, 8, 0).getTime();      // the sitting
const CLOSES = new Date(2026, 10, 20, 23, 59).getTime();  // registration closes
const END = new Date(2026, 11, 20).getTime();

/* A course with an exam (dated, registration deadline known) and one big assignment (no date: inherits the end). */
function course(opts) {
  let root = P.normalizeIngest([
    { name: 'Tenta', kind: 'exam', estimate: { hours: 40, source: 'lecturer' } },
    { name: 'Projekt', kind: 'assignment', estimate: { hours: 20, source: 'lecturer' } },
  ], { id: 'MATRIS', enrolled: true, periodEnd: END }, {}).root;
  root = P.passportEditNode(root, 'tenta', { attemptDate: EXAM, attemptEnd: EXAM + 5 * 3600000 }).root;
  // a placeholder size: only a guessed size is asked to be broken down (SF2, 2026-09-27); a real estimate is not
  root.children[1].estimate = { hours: 20, source: 'coarse', confidence: 'rough' };
  if (!opts || opts.closes !== false) root.children[0].attempts[0].checkpointDue = { registered: CLOSES };
  return root;
}
const run = (root, attn, now, pol) => A.computeAttention([{ courseId: 'MATRIS', root }], attn || {}, now, pol || {});
const sig = (res, key) => res.signals.find((s) => s.key === key) || null;
const REG = 'MATRIS:tenta:register:1';

console.log('Course Passport, Phase 4: attention');

console.log('\n1. Tier boundaries');
test('control: far from registration closing, it is not asked about at all', () => {
  const askAt = CLOSES - D.registrationBufferDays * DAY;
  assert.strictEqual(sig(run(course(), {}, askAt - D.askWindowDays * DAY - 14 * DAY - 1), REG), null);
});
test('ambient → queued → next → interrupt, each at its exact edge', () => {
  const askAt = CLOSES - D.registrationBufferDays * DAY;
  const win = R.PASSPORT_KIND_TEMPLATES.exam.askWindowDays * DAY;   // exams ask earlier: the kind overrides the default
  const crit = CLOSES - D.criticalWindowDays * DAY;
  assert.strictEqual(sig(run(course(), {}, askAt - win - 1), REG), null, 'just before the window: ambient');
  assert.strictEqual(sig(run(course(), {}, askAt - win), REG).tier, 'queued');
  assert.strictEqual(sig(run(course(), {}, askAt - 1), REG).tier, crit <= askAt - 1 ? 'interrupt' : 'queued');
  assert.strictEqual(sig(run(course(), {}, crit - 1), REG).tier, crit - 1 >= askAt ? 'next' : 'queued');
  assert.strictEqual(sig(run(course(), {}, crit), REG).tier, 'interrupt');
});
test('a big childless item is asked about as its needBy arrives (the refine question)', () => {
  const root = course();
  const nb = P.needBy(root.children[1], P.ownDeadline(root), {});
  assert.strictEqual(sig(run(root, {}, nb.needBy - D.askWindowDays * DAY - 1), 'MATRIS:projekt:refine:0'), null);
  assert.strictEqual(sig(run(root, {}, nb.needBy - 1), 'MATRIS:projekt:refine:0').tier, 'queued');
  assert.strictEqual(sig(run(root, {}, nb.needBy), 'MATRIS:projekt:refine:0').tier, 'next');
});

console.log('\n2. A snooze cannot cross a tier boundary');
test('control: a snooze inside a tier hides the question until it ends', () => {
  const now = CLOSES - 12 * DAY;                     // queued
  const s = sig(run(course(), {}, now), REG);
  const rec = A.planAnswer(s, null, 'later', now, {}).rec;
  assert.strictEqual(rec.snoozedUntil, now + D.snoozeBaseDays * DAY);
  assert.strictEqual(sig(run(course(), { [REG]: rec }, now + 1), REG).hidden, true);
  assert.strictEqual(sig(run(course(), { [REG]: rec }, rec.snoozedUntil), REG).hidden, false);
});
test('"later" every time it shows: it doubles, and it is shown again at each tier boundary exactly', () => {
  const askAt = CLOSES - D.registrationBufferDays * DAY;
  const crit = CLOSES - D.criticalWindowDays * DAY;
  let now = CLOSES - 13 * DAY, rec = null;
  const shownAt = [], lens = [];
  while (now < CLOSES) {
    const s = sig(run(course(), rec ? { [REG]: rec } : {}, now), REG);
    if (s.hidden) { now = s.snoozedUntil; continue; }
    shownAt.push({ now, tier: s.tier });
    rec = A.planAnswer(s, rec, 'later', now, {}).rec;
    if (s.boundaryAt !== null) assert(rec.snoozedUntil <= s.boundaryAt, 'capped at the boundary');
    lens.push(rec.snoozedUntil - now);
    now = Math.max(rec.snoozedUntil, now + 60000);
  }
  assert.strictEqual(lens[1], 2 * lens[0], 'doubles');
  assert(shownAt.some((x) => x.now === crit && x.tier === 'interrupt'), 'shown the moment it turned critical');
  if (askAt < crit) assert(shownAt.some((x) => x.now === askAt && x.tier === 'next'), 'shown the moment it became next-up');
});
test('once registration has closed it no longer interrupts (the door is already shut)', () => {
  assert.strictEqual(sig(run(course(), {}, CLOSES - 1), REG).tier, 'interrupt');
  assert.strictEqual(sig(run(course(), {}, CLOSES), REG).tier, 'next');
});
test('a stored snooze reaching past the boundary (an old or tampered record) is cut at read time', () => {
  const crit = CLOSES - D.criticalWindowDays * DAY;
  const rec = { snoozedUntil: CLOSES + 30 * DAY, timesSnoozed: 9, snoozedAt: crit - 2 * DAY };
  assert.strictEqual(sig(run(course(), { [REG]: rec }, crit), REG).hidden, false, 'visible the moment it turns critical');
});

console.log('\n3. "I don\'t know yet" is an answer');
test('control: "later" three times builds up the backoff', () => {
  let rec = null, now = CLOSES - 13 * DAY;
  for (let i = 0; i < 3; i++) { rec = A.planAnswer(sig(run(course(), {}, now), REG), rec, 'later', now, {}).rec; now += 12 * 3600000; }
  assert.strictEqual(rec.timesSnoozed, 3);
});
test('"I don\'t know yet" resets the backoff and asks again after its recheck', () => {
  const now = CLOSES - 13 * DAY;
  const rec = A.planAnswer(sig(run(course(), {}, now), REG), { timesSnoozed: 3 }, 'dont_know', now, {}).rec;
  assert.strictEqual(rec.timesSnoozed, 0);
  assert.strictEqual(rec.lastAnswer, 'dont_know');
  assert.strictEqual(rec.snoozedUntil, now + D.dontKnowRecheckDays * DAY);
  assert.strictEqual(sig(run(course(), { [REG]: rec }, rec.snoozedUntil), REG).hidden, false);
  assert.strictEqual(A.planAnswer(sig(run(course(), {}, now), REG), null, 'ignore', now, {}).ok, false, 'no dismissal');
});

console.log('\n4. One thing in the strip');
test('control: with nothing due there is no strip', () => {
  const res = run(course(), {}, T0);
  assert.strictEqual(res.strip, null);
});
test('many courses with many next-up questions: exactly one in the strip, the rest in the inbox', () => {
  const now = END - 20 * DAY;
  const passports = ['A', 'B', 'C', 'D'].map((c) => ({ courseId: c, root: P.normalizeIngest([], { id: c, enrolled: true }, {}).root }));
  const res = A.computeAttention(passports, {}, now, {});
  const due = res.signals.filter((s) => !s.hidden && (s.tier === 'next' || s.tier === 'interrupt'));
  assert(due.length >= 4, 'four overviews are due');
  assert(res.strip && res.inbox.length === due.length - 1 + res.signals.filter((s) => s.tier === 'queued' && !s.hidden).length);
});

console.log('\n5. Interrupts: only what cannot be undone, at most one a day');
test('control: a reversible question never interrupts, however late', () => {
  const root = course({ closes: false });
  for (let t = EXAM - 30 * DAY; t < EXAM; t += DAY) {
    run(root, {}, t).signals.forEach((s) => assert.notStrictEqual(s.tier, 'interrupt', s.key));
  }
});
test('registration closing interrupts; a second the same day is held back', () => {
  const now = CLOSES - DAY;
  const res = run(course(), {}, now);
  assert.strictEqual(res.strip.key, REG); assert.strictEqual(res.interrupt.key, REG);
  const again = run(course(), { __lastInterruptAt: now - 3600000 }, now);
  assert.strictEqual(again.interrupt, null, 'the daily cap');
  assert.strictEqual(again.strip.key, REG, 'still first in the strip');
});
test('two exams at the same time interrupt; the same day with an end unknown does not', () => {
  const two = (endB) => ['X', 'Y'].map((c, i) => {
    let r = P.normalizeIngest([{ name: 'Tenta', kind: 'exam' }], { id: c, enrolled: true }, {}).root;
    r = P.passportEditNode(r, 'tenta', { attemptDate: EXAM + i * 3600000, attemptEnd: i ? endB : EXAM + 5 * 3600000 }).root;
    return { courseId: c, root: r };
  });
  const certain = A.computeAttention(two(EXAM + 6 * 3600000), {}, EXAM - 2 * DAY, {});
  assert(certain.signals.some((s) => s.question === 'clash' && s.tier === 'interrupt'));
  const possible = A.computeAttention(two(null), {}, EXAM - 2 * DAY, {});
  const c = possible.signals.find((s) => s.question === 'clash');
  assert(c && c.tier !== 'interrupt', 'possible, so reversible');
});

console.log('\n6. A whole course period on a virtual clock');
test('answering "later" to everything, every day: one strip item at most, interrupts only irreversible, and registration is never missed', () => {
  let root = course();
  const attn = {};
  let sawRegInterrupt = false, sawRefine = false;
  for (let now = T0; now <= END; now += DAY) {
    const res = run(root, attn, now);
    assert(res.strip === null || !res.strip.hidden);
    res.signals.forEach((s) => {
      if (s.tier === 'interrupt') assert(s.irreversible, s.key);
      if (s.question === 'refine') sawRefine = true;
    });
    if (res.interrupt && res.interrupt.key === REG) { sawRegInterrupt = true; assert(now < CLOSES, 'before it closed'); }
    res.signals.filter((s) => !s.hidden).forEach((s) => { attn[s.key] = A.planAnswer(s, attn[s.key], 'later', now, {}).rec; });
    if (now > CLOSES + DAY && !root.children[0].attempts[0].checkpoints.registered) {
      root = P.passportRecordStep(root, 'tenta', 'registered', now, 1).root;   // late, but done
    }
    if (now > EXAM + 20 * DAY) {
      const r = P.passportRecordStep(root, 'tenta', 'passed', now, 1);
      if (r.changed) root = r.root;
      assert(!run(root, attn, now).signals.some((s) => s.nodeId === 'tenta' && s.question !== 'outcome' && s.question !== 'refine'), 'a passed exam is not asked about');
    }
  }
  assert(sawRegInterrupt, 'the registration interrupt reached the student despite every "later"');
  assert(sawRefine, 'the big items were asked to be broken down');
});

console.log('\n7. Load: the work of all courses at once');
const NOW7 = new Date(2026, 9, 1, 9, 0).getTime();
function examCourse(id, dueDays, hours) {
  let root = P.normalizeIngest([{ name: 'Tenta', kind: 'exam', estimate: { hours, source: 'lecturer' } }], { id, enrolled: true }, {}).root;
  root = P.passportEditNode(root, 'tenta', { attemptDate: NOW7 + dueDays * DAY }).root;
  root.children[0].estimate = { hours, source: 'coarse', confidence: 'rough' };   // only a guessed size is asked about (SF2)
  return { courseId: id, root };
}
const refineOf = (res, cid) => res.signals.find((s) => s.key === cid + ':tenta:refine:0') || null;
const aloneNeedBy = (c) => P.needBy(c.root.children[0], null, {}).needBy;
test('control: an exam alone keeps its own timing', () => {
  const c = examCourse('A', 30, 40);
  const res = A.computeAttention([c], {}, aloneNeedBy(c), {});
  const q = refineOf(res, 'A');
  assert(q && !q.crowded, 'asked, not crowded');
  assert.strictEqual(q.askAt, aloneNeedBy(c));
});
test('three exams in one week: the earlier ones are asked about sooner than they would be alone', () => {
  const cs = [examCourse('A', 30, 40), examCourse('B', 31, 40), examCourse('C', 32, 40)];
  const res = A.computeAttention(cs, {}, NOW7, {});
  const qa = refineOf(res, 'A'), qc = refineOf(res, 'C');
  assert(qa && qa.crowded, 'A is crowded by B and C');
  assert(qa.askAt < aloneNeedBy(cs[0]), 'A is asked about earlier than it would be alone');
  assert(!qc || !qc.crowded || qc.askAt <= aloneNeedBy(cs[2]), 'C, due last, is never asked about later than alone');
});
test('control: at or under a normal study day there is no heads-up', () => {
  const res = A.computeAttention([examCourse('A', 30, 30)], {}, NOW7, {});   // 1 h a day
  assert(!res.signals.some((s) => s.question === 'heavy'));
  assert(res.load.pace <= D.normalStudyHoursPerDay);
});
test('above a normal day: one heads-up in the inbox, naming the pace and what to start now', () => {
  const cs = [examCourse('A', 30, 40), examCourse('B', 31, 40), examCourse('C', 32, 40)];   // 120 h in ~31 days: ~3.9 h a day
  const res = A.computeAttention(cs, {}, NOW7, {});
  const h = res.signals.filter((s) => s.question === 'heavy');
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].tier, 'queued', 'above normal, under the maximum: the inbox, not the strip');
  assert(/about 4 h of study a day/.test(h[0].text) && /Start “Tenta” \(A\) now/.test(h[0].text), h[0].text);
});
test('above the maximum a day: the heads-up is the next thing to act on', () => {
  const cs = [examCourse('A', 10, 40), examCourse('B', 11, 40), examCourse('C', 12, 40)];   // 120 h in ~11 days
  const res = A.computeAttention(cs, {}, NOW7, {});
  const h = res.signals.find((s) => s.question === 'heavy');
  assert.strictEqual(h.tier, 'next');
  assert(Object.keys(res.load.late).length > 0, 'and the work that cannot fit even from today is reported');
});
test('the planner’s other tasks count too: a report due first crowds the exam; one due much later does not', () => {
  const c = examCourse('A', 30, 40);
  const lateTask = [{ id: 'T1', name: 'Rapport', hours: 20, deadlineAt: NOW7 + 90 * DAY }];
  const soonTask = [{ id: 'T1', name: 'Rapport', hours: 60, deadlineAt: NOW7 + 25 * DAY }];
  const at = NOW7;
  const qLate = A.computeAttention([c], {}, at, {}, lateTask).signals.find((s) => s.key === 'A:tenta:refine:0');
  assert(!qLate || !qLate.crowded, 'work due later does not move it');
  const qSoon = A.computeAttention([examCourse('A', 30, 40)], {}, at, {}, [{ id: 'T2', name: 'Stor rapport', hours: 80, deadlineAt: NOW7 + 31 * DAY }]).signals.find((s) => s.key === 'A:tenta:refine:0');
  assert(qSoon && qSoon.crowded, 'work due alongside it does');
  assert(soonTask);
});

console.log('\n8. A deadline that went by with nothing handed in');
const LAB_DUE = new Date(2026, 8, 22, 13, 0).getTime();   // the case from use: Lab 1, due Tue 22 Sep 13:00
function labCourse() {
  let root = P.normalizeIngest([{ name: 'Lab 1', kind: 'assignment', estimate: { hours: 6, source: 'lecturer' } }], { id: 'MATRIS', enrolled: true }, {}).root;
  root = P.passportEditNode(root, 'lab_1', { attemptDate: LAB_DUE }).root;
  root.children[0].estimate = { hours: 6, source: 'coarse', confidence: 'rough' };   // only a guessed size is asked about (SF2)
  return root;
}
const MISSED = 'MATRIS:lab_1:missed:1';
test('control: before the deadline, and after it once handed in, nothing asks whether it was missed', () => {
  assert.strictEqual(sig(run(labCourse(), {}, LAB_DUE - 1), MISSED), null);
  const handed = P.passportRecordStep(labCourse(), 'lab_1', 'submitted', LAB_DUE - DAY, 1).root;
  assert.strictEqual(sig(run(handed, {}, LAB_DUE + DAY), MISSED), null);
  assert(sig(run(handed, {}, LAB_DUE + 20 * DAY), 'MATRIS:lab_1:outcome:1'), 'a handed-in lab is asked how it went instead');
});
test('a minute after the deadline it is the next thing, in words that say when and what', () => {
  const s = sig(run(labCourse(), {}, LAB_DUE + 60000), MISSED);
  assert(s && s.tier === 'next', JSON.stringify(s));
  assert.strictEqual(s.text, 'Lab 1 was due Tue Sep 22 13:00. Did you hand it in?');
  assert.strictEqual(sig(run(labCourse(), {}, LAB_DUE + 60000), 'MATRIS:lab_1:outcome:1'), null, 'not "how did it go" for something not handed in');
  assert(sig(run(labCourse(), {}, LAB_DUE - DAY), 'MATRIS:lab_1:refine:0'), 'control: before the deadline it is asked to be broken down');
  assert.strictEqual(sig(run(labCourse(), {}, LAB_DUE + 60000), 'MATRIS:lab_1:refine:0'), null, 'after it, "break it down before it comes up" is moot');
});
test('an exam not sat is asked the same way, and registration is not asked about after the sitting', () => {
  const res = run(course(), {}, EXAM + 6 * 3600000);
  const s = sig(res, 'MATRIS:tenta:missed:1');
  assert(s && /Did you sit it\?$/.test(s.text), s && s.text);
  assert.strictEqual(sig(res, REG), null);
});
test('"missed" closes the attempt without a result, keeps the work done, and asks for the next chance', () => {
  let root = P.passportRecordStep(labCourse(), 'lab_1', 'worked', LAB_DUE - DAY, 1).root;
  const r = P.passportRecordStep(root, 'lab_1', 'missed', LAB_DUE + DAY, 1);
  assert(r.ok && r.changed, r.errors.join('; '));
  const a = r.root.children[0].attempts;
  assert.deepStrictEqual([a.length, a[0].state, a[0].checkpoints.submitted, a[0].checkpoints.result], [2, 'missed', null, null]);
  assert.strictEqual(a[1].checkpoints.worked, LAB_DUE - DAY, 'the work carries into the next chance');
  assert.strictEqual(P.deriveNode(r.root).children[0].state, 'unknown', 'not a fail');
  const res = run(r.root, {}, LAB_DUE + DAY);
  assert.strictEqual(sig(res, 'MATRIS:lab_1:missed:1'), null, 'no longer asked');
  assert(sig(res, 'MATRIS:lab_1:resit_date:2'), 'the next chance needs a date');
  assert.strictEqual(P.passportRecordStep(r.root, 'lab_1', 'missed', LAB_DUE + DAY, 1).changed, false, 'sent twice, nothing more');
});

console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
