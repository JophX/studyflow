#!/usr/bin/env node
/* ───────────────────────────────────────────────────────────────────────────
   THE FILE YOU EDIT. Add an entry to STEPS and it joins the story.

     node scratch/plan.js               list the steps
     node scratch/plan.js baseline      run one step on its own
     node scratch/plan.js all           run the story, showing what moved

   The runner is scratch/_plan_kit.js. It loads scratch_inspect/*.js in-process
   and calls the REAL computeSchedule() -- no deploy, no mock of the planner.

   Two things this gives you that a hand-checked list cannot:

     1. The steps carry state FORWARD. Step 3 injects a dentist appointment on
        top of the plan step 2 already produced, so it tests the thing the
        scheduler actually does -- absorb a new constraint into an existing
        plan -- rather than scheduling one task around one conflict.

     2. Every plan is checked against the same invariants. Those do not
        change when you improve the scheduler, so they never become noise you
        learn to ignore. Snapshots are expected to change; invariants are not.

   THE COUNT, since it has been quoted wrong and the number is the acceptance
   claim: SEVENTEEN invariants in `_plan_kit.js`'s INVARIANTS array (the original
   ten, plus seven placement invariants added in P5-2, several of which are RED
   on today's engine by design: scratch/overhaul/probe_p5_invariants.js lists
   each known red with the ledger item that fixes it), checked on all
   seven steps, PLUS the `idempotence` step below, which is not an invariant but
   a step that replans the plan it just produced and reports through `s.note`.
   "Eleven" was this header's own figure and it was never true of the code: it
   counted the array plus the fixed-point pass as though both were invariants,
   and printed the result. `_plan_kit.js` exports a `checkFixedPoint` helper that
   NOTHING calls -- the idempotence step does its own version inline, because it
   has to put the blocks on the calendar first. Read the count off the array.
   ─────────────────────────────────────────────────────────────────────────── */
'use strict';

const K = require('./_plan_kit');
K.loadBackend();

const DAY = K.DAY, HOUR = K.HOUR;
const ANCHOR = K.getNow().getTime();

// ── state carried between steps ─────────────────────────────────────────────

function newState() {
  return {
    dropped: new Set(),   // timetable indices marked "I missed that lecture"
    extras: [],           // appointments you inject
    tasks: [],            // task specs handed to the engine
    completed: {},        // taskId -> chunks already done
    blocks: [],           // the plan, as it currently sits on the calendar
    before: null,         // previous step's plan, for the diff
    note: []              // extra lines to print for this step
  };
}

/* The timetable is rebuilt every step from the state, so a step that drops a
   lecture changes the calendar every later step plans against. */
const TIMETABLE = K.weekdayLectures(ANCHOR, 4);

function rebuild(s) {
  K.fresh();
  TIMETABLE.forEach((l, i) => {
    if (s.dropped.has(i)) return;
    K.addEvent(l.title, l.startMs, l.endMs, false, 'lec' + i);
  });
  for (const x of s.extras) K.addEvent(x.title, x.startMs, x.endMs, false, x.id);
  // The plan is ON the calendar, and its ids match the existingBlocks we pass
  // back in -- otherwise reconciliation reads every block as "the user deleted
  // it" and quietly schedules a fresh set beside the old one.
  for (const b of s.blocks) K.addEvent(b.title, b.startMs, b.endMs, true, b.id);
}

function tasksOf(s) {
  return s.tasks.map((t) => Object.assign({}, t, {
    completedChunks: s.completed[t.id] || 0
  }));
}

function plan(s) {
  rebuild(s);
  return K.runPlan({ tasks: tasksOf(s), existingBlocks: s.blocks, horizonDays: 28 });
}

/* Take the engine's output as the new calendar state. Existing blocks keep their
   id -- reconciliation matches on it, and a block whose id changes reads as a
   different block. Only genuinely new blocks are issued one. */
let BLK = 0;
function materialize(s, blocks) {
  s.blocks = blocks.map((b) => Object.assign({}, b, { id: b.id || ('blk' + (BLK++)) }));
  /* AFTER the ids are assigned, not before. This is what the next step diffs
     against, and setting it from the pre-run state made every diff compare
     against the step before last -- so blocks that never moved were reported
     as newly placed, which is precisely the signal the diff exists to give. */
  s.before = s.blocks;
}

// ── the story ───────────────────────────────────────────────────────────────

const STEPS = [
  {
    name: 'baseline',
    what: 'a clean slate: the timetable, no tasks',
    run: (s) => {
      s.note.push('nothing to schedule, so the plan should be empty');
      s.note.push('the free time below is what every later step gets to fill');
    }
  },

  {
    name: 'urgent',
    what: 'one deliverable, due in 2 days',
    run: (s) => {
      s.tasks.push({
        id: 't1', title: 'Matris Inlämning 3', course: 'Matris',
        kind: 'assignment', estHours: 5, dueAtMs: ANCHOR + 2 * DAY
      });
      s.note.push('5h = 6 chunks over 2 days: does it split evenly, or cram?');
    }
  },

  {
    name: 'collision',
    what: 'a dentist appointment arrives at 09:00, on top of the existing plan',
    run: (s) => {
      /* Land it ON a block that already exists. An appointment dropped on an
         empty day collides with nothing, so the step runs green without having
         tested anything -- which is what the first draft of this file did. */
      const target = s.blocks.slice().sort((a, b) => a.startMs - b.startMs)[0];
      if (!target) { s.note.push('no plan to collide with -- run the earlier steps first'); return; }
      const start = target.startMs + 10 * 60000;   // 10 minutes into the block
      s.extras.push({ id: 'dentist', title: 'Tandläkare', startMs: start, endMs: start + 45 * 60000 });
      s.note.push(`THE STEP THAT MATTERS: it lands inside ${K.fmtBlock(target)}.`);
      s.note.push('the engine sees a foreign collision, deletes that block, and re-places it.');
      s.note.push('watch the diff below -- that is the scheduler replanning, not re-planning.');
    }
  },

  {
    name: 'missed-lecture',
    what: 'you miss the 13:15 lecture',
    run: (s) => {
      const idx = TIMETABLE.findIndex((l) => /Övning/.test(l.title));
      if (idx >= 0) s.dropped.add(idx);
      const due = s.tasks[0];
      if (due) due.estHours += 1.5;            // the 90 minutes now has to be made up
      s.note.push('the 90m lecture leaves the calendar and 1.5h of debt enters the task.');
      s.note.push('its slot should be reused, and sleep must still hold.');
    }
  },

  {
    name: 'exam',
    what: 'a final exam, three weeks out',
    run: (s) => {
      const d = new Date(ANCHOR);
      d.setDate(d.getDate() + 21);
      s.tasks.push({
        id: 'x1', title: '[EXAM] Salstentamen — Matris', course: 'Matris',
        kind: 'exam', estHours: 20, dueAtMs: d.getTime()
      });
      s.note.push('20h of exam prep over 3 weeks -- phased, or piled at the end?');
    }
  },

  {
    name: 'progress',
    what: 'you finish chunk 1 of the deliverable',
    run: (s) => {
      s.completed['t1'] = 1;
      const gone = s.blocks.find((b) => b.taskId === 't1' && b.chunkNumber === 1);
      if (gone) s.blocks = s.blocks.filter((b) => b !== gone);
      s.note.push('the finished block leaves the calendar; the remaining work is re-planned.');
    }
  },

  {
    name: 'idempotence',
    what: 'rebalance twice -- the second run must change nothing',
    run: (s) => {
      s.note.push('the classic bug: a planner that keeps "improving" its own output.');
    }
  }
];

// ── the runner ──────────────────────────────────────────────────────────────

const BAR = '═'.repeat(74);

function stepHeader(step, i) {
  console.log('\n' + BAR);
  console.log(`  STEP ${i} · ${step.name}   —   ${step.what}`);
  console.log(BAR);
}

function renderCalendar(s) {
  const evs = K.plainEvents().filter((e) => !e.isStudyBlock)
    .sort((a, b) => a.startMs - b.startMs)
    .filter((e) => new Date(e.startMs).toDateString() === new Date(ANCHOR).toDateString());
  console.log('\n  calendar (today)');
  if (!evs.length) console.log('    (empty)');
  for (const e of evs) {
    const fresh = s.extras.some((x) => x.id === e.id) ? '   ← new' : '';
    console.log(`    ${K.hhmm(e.startMs)}-${K.hhmm(e.endMs)}  ${e.title}${fresh}`);
  }
}

/* Chunk numbers are RENUMBERED every time the plan is rebuilt -- a block that
   holds its slot comes back as 3/8 where it was 2/6 -- so the diff compares
   occupied SLOTS per task, not block identities. Diffing on chunk number
   reports the whole plan as replaced on every run, which is worse than no diff
   at all: it buries the one block that actually moved. */
function renderDiff(before, after) {
  const slots = (list) => {
    const m = new Map();
    for (const b of list) {
      if (!m.has(b.taskId)) m.set(b.taskId, new Set());
      m.get(b.taskId).add(b.startMs);
    }
    return m;
  };
  const B = slots(before), A = slots(after);
  const lines = [];
  for (const t of new Set([...B.keys(), ...A.keys()])) {
    const bs = B.get(t) || new Set(), as = A.get(t) || new Set();
    for (const g of [...bs].filter((x) => !as.has(x)).sort((a, b) => a - b)) {
      lines.push(`    vacated  ${t.padEnd(4)} ${K.dayLabel(g)} ${K.hhmm(g)}`);
    }
    for (const a of [...as].filter((x) => !bs.has(x)).sort((a, b) => a - b)) {
      lines.push(`    placed   ${t.padEnd(4)} ${K.dayLabel(a)} ${K.hhmm(a)}`);
    }
  }
  if (!lines.length) return;
  console.log('\n  what changed');
  lines.forEach((l) => console.log(l));
}

function renderInvariants(failures) {
  console.log('\n  invariants');
  if (!failures.length) { console.log('    all hold'); return; }
  for (const f of failures) console.log(`    FAIL  ${f.label}\n            ${f.msg}`);
}

function runStep(step, s, index, total) {
  stepHeader(step, index);
  s.note = [];
  step.run(s);

  const r = plan(s);
  const blocks = K.fullPlan(s.blocks, r.result);

  if (step.name === 'idempotence') {
    /* Feed the plan back in as the calendar and replan. Anything the second run
       wants to add or delete is churn: the scheduler improving on its own
       output forever, which the user experiences as blocks that will not sit
       still. The blocks have to go ON the calendar first -- an existingBlock
       whose id has no matching event reads as "the user deleted it". */
    const saved = s.blocks;
    s.blocks = blocks;
    const twice = plan(s);
    s.blocks = saved;
    const extra = (twice.result.newBlocks || []).length;
    const lost = (twice.result.deletions || []).length;
    // a re-title is churn too: numbers that flip on every run are blocks the user sees renamed forever (F-29)
    const retitled = (twice.result.updates || []).filter((u) => u.newStatus === 'renumbered').length;
    s.note.push(extra === 0 && lost === 0 && retitled === 0
      ? 'fixed point: re-planning its own output changes nothing'
      : `NOT a fixed point: a second run adds ${extra}, deletes ${lost} and re-titles ${retitled}`);
  }

  console.log('');
  for (const n of s.note) console.log('  · ' + n);

  renderCalendar(s);
  renderDiff(s.before || [], blocks);

  console.log('\n  plan');
  process.stdout.write(K.renderPlan(blocks));

  renderInvariants(K.checkAll(blocks, { tasks: r.tasks, result: r.result, events: K.plainEvents(), policies: r.policies, nowMs: r.nowMs, horizonDays: r.horizonDays }));
  materialize(s, blocks);
}

// ── entry ───────────────────────────────────────────────────────────────────

const arg = process.argv[2];

if (!arg) {
  console.log('\n  node scratch/plan.js <step>     run one step\n');
  STEPS.forEach((s, i) => console.log(`    ${String(i + 1).padStart(2)}  ${s.name.padEnd(16)} ${s.what}`));
  console.log('\n  node scratch/plan.js all        run the whole story\n');
  process.exit(0);
}

if (arg === 'all') {
  const s = newState();
  STEPS.forEach((step, i) => runStep(step, s, i + 1, STEPS.length));
  console.log('\n' + BAR + '\n');
  process.exit(0);
}

const idx = STEPS.findIndex((s) => s.name === arg);
if (idx < 0) {
  console.error(`\n  no step named "${arg}". Run with no argument to list them.\n`);
  process.exit(2);
}

const s = newState();
// A step run on its own needs the state its predecessors would have built.
for (let i = 0; i < idx; i++) {
  STEPS[i].run(s);
  materialize(s, plan(s).result.newBlocks || []);
}
runStep(STEPS[idx], s, idx + 1, STEPS.length);
console.log('');
