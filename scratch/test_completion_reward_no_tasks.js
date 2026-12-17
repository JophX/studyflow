/* ============================================================
   THE GREEN MARK SURVIVES GOOGLE TASKS
   ============================================================
   The requirement:

     "using the task api, we already have a system where we are checking
      something off as being done and get a satisfying green mark, remove
      that, it is unnecessary to have google tasks now"

   Read carefully, that asks for two opposite things at once — and the whole
   shape of this change comes from separating them. *Google Tasks* goes. The
   *green mark* stays, because it is the part he actually likes.

   What the integration was doing, measured: a one-way mirror into a
   `🎓 University` list, plus exactly ONE read-back — `getTaskStatus` at the top
   of `_syncSingleAssignment`. Checking a task off inside StudyFlow never
   reached Google Tasks at all, so the app's own completion flag was already
   the real source of truth. The Tasks read sat in front of it, and the two
   things hanging off that read are what this suite guards:

     1. `onAssignmentCompletedEarly` — the green mark. Basil colour, the
        `[COMPLETED] ✓` retitle, the removal of the assignment's remaining
        deep-work blocks.
     2. The `else` branch — overdue debt for an assignment left past its
        deadline.

   ═══════════════════════════════════════════════════════════════════════
   THE LATCH, WHICH IS THE REASON THIS FILE EXISTS
   ═══════════════════════════════════════════════════════════════════════

   Google Tasks was supplying `_syncSingleAssignment` a favour nobody had
   written down: its status flips exactly ONCE. So the `if` was entered once,
   and a DESTRUCTIVE function ran once.

   `rec.completed` does not behave that way. It is set true and stays true. A
   naive re-sourcing therefore enters the reward branch on EVERY pipeline run
   — and `onAssignmentCompletedEarly` deletes the assignment's future deep-work
   blocks and retitles the deadline event. Run every fifteen minutes, that is
   a function that keeps deleting and rewriting, forever, silently.

   The partial guard already in the code (`currentTitle.indexOf("✓") === -1`)
   covers only the TITLE. It does not stop the `setColor` above it, and it does
   not stop the deep-work deletions below it. So the latch is a new field,
   `rewardGrantedAt`, written onto the record when the reward is spent.

   The test below counts `setColor` calls — the one call in the reward that has
   NO guard at all. Remove the latch and it becomes 2, then 3, then one per
   pipeline run. That is the revert this suite is built to catch.
   ============================================================ */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

let store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    setProperties: (obj) => { Object.keys(obj).forEach((k) => { store[k] = String(obj[k]); }); },
    deleteProperty: (k) => { delete store[k]; },
    getKeys: () => Object.keys(store),
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {}, warn: () => {}, error: () => {} };
global.Utilities = {
  formatDate: (d) => new Date(d).toISOString(),
  sleep: () => {},
  getUuid: () => 'uuid',
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8'), getDataAsString: () => String(v) })
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm', getActiveUser: () => null };

const FILES = ['assignment_state.js', 'rules.js', 'module3_sync.js'];

/* The fake deadline event. `setColor` is counted because it is the reward's
   only UNGUARDED call — `setTitle` is skipped once the title carries a ✓, so a
   count taken there would under-report and let a missing latch pass. */
function deadlineEvent(title) {
  return {
    _title: title,
    colors: 0,
    remindersCleared: 0,
    getTitle() { return this._title; },
    setTitle(t) { this._title = t; },
    setColor() { this.colors++; },
    removeAllReminders() { this.remindersCleared++; },
    getStartTime() { return new Date(2026, 8, 20, 9, 0, 0); },
    deleteEvent() {}
  };
}

function gasScope(ev) {
  store = {};
  const ctx = {
    console,
    PropertiesService: global.PropertiesService,
    Logger: global.Logger,
    Utilities: global.Utilities,
    Session: global.Session,
    CalendarApp: { getDefaultCalendar: () => null },
    Clock: { now: () => new Date(2026, 8, 16, 8, 0, 0), isSimulation: () => false, getState: () => ({}) },
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean,
    parseInt, parseFloat, isNaN, isFinite, Error
  };
  vm.createContext(ctx);
  for (const f of FILES) {
    vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f });
  }
  ctx.__ev = ev;
  ctx.__calendar = { getEventById: (id) => (id === 'ev1' ? ctx.__ev : null) };
  return ctx;
}

const run = (ctx, expr) => vm.runInContext(expr, ctx);
const stats = () => ({ checked: 0, completedEarly: 0, completedOnTime: 0, deletedDeadlines: 0, errors: 0 });

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (err) { failed++; console.log('  FAIL ' + name + '\n       ' + (err && err.message)); }
}

/** A record shaped as the app stores it, already marked done. */
function doneRecord(dueAt, completedAt) {
  return {
    eventId: 'ev1', title: 'Lab Report', course: 'Matris',
    dueAt: dueAt.toISOString(), completedAt: completedAt.toISOString(),
    estHours: 3.0, completed: true,
    placeholderEventIds: [], deepWorkEventIds: []
  };
}

/* ── 1. THE LATCH ─────────────────────────────────────────────────────── */

check('the reward fires ONCE across repeated syncs, not once per sync', () => {
  const ev = deadlineEvent('[DEADLINE] [Matris] Lab Report');
  const ctx = gasScope(ev);
  const due = new Date(2026, 8, 20, 23, 59, 0);
  const early = new Date(2026, 8, 16, 8, 0, 0);

  run(ctx, `__s = ${JSON.stringify(stats())}`);
  ctx.upsertAssignmentRecord('ev1', doneRecord(due, early));

  /* Three consecutive pipeline runs, each re-reading the record the way the
     real sync does — so a latch written to the store is visible to the next
     run and a latch that only lived in a local would not be. */
  for (let i = 0; i < 3; i++) {
    run(ctx, `_syncSingleAssignment(__calendar, getAssignmentRecord('ev1'), new Date(2026,8,16,8,0,0), __s)`);
  }

  assert.strictEqual(ev.colors, 1,
    'the reward ran ' + ev.colors + ' times across 3 syncs (expected 1). '
    + 'Without the rewardGrantedAt latch this equals the number of pipeline runs, '
    + 'and each one re-deletes the assignment\'s remaining deep-work blocks.');
});

check('the latch is persisted on the record, not merely in memory', () => {
  const ev = deadlineEvent('[DEADLINE] [Matris] Lab Report');
  const ctx = gasScope(ev);
  const due = new Date(2026, 8, 20, 23, 59, 0);
  const early = new Date(2026, 8, 16, 8, 0, 0);

  run(ctx, `__s = ${JSON.stringify(stats())}`);
  ctx.upsertAssignmentRecord('ev1', doneRecord(due, early));
  run(ctx, `_syncSingleAssignment(__calendar, getAssignmentRecord('ev1'), new Date(2026,8,16,8,0,0), __s)`);

  const stored = ctx.getAssignmentRecord('ev1');
  assert.ok(stored.rewardGrantedAt,
    'no rewardGrantedAt on the stored record — the next pipeline run cannot know the '
    + 'reward was already spent, which is precisely how it re-fires');
});

/* ── 2. LATE COMPLETION IS NOT THE REWARD ─────────────────────────────── */

check('a LATE completion gets no green mark', () => {
  const ev = deadlineEvent('[DEADLINE] [Matris] Lab Report');
  const ctx = gasScope(ev);
  const due = new Date(2026, 8, 16, 7, 0, 0);      // was due an hour ago
  const late = new Date(2026, 8, 16, 8, 0, 0);     // finished now

  run(ctx, `__s = ${JSON.stringify(stats())}`);
  ctx.upsertAssignmentRecord('ev1', doneRecord(due, late));
  run(ctx, `_syncSingleAssignment(__calendar, getAssignmentRecord('ev1'), new Date(2026,8,16,8,0,0), __s)`);

  assert.strictEqual(ev.colors, 0, 'a task finished after its deadline was rewarded');
  assert.strictEqual(run(ctx, '__s.completedOnTime'), 1, 'late completion was not counted as on-time');
});

check('EARLY vs LATE is read from completedAt, not from when the sync happened', () => {
  /* The subtle one. This assignment was finished EARLY, but the sync that
     notices it runs after the deadline — exactly what happens when the app is
     not opened for a day. Reading `now < dueAt` (the old test) calls this
     on-time and it silently never gets its green mark; reading `completedAt`
     rewards it. Same record, same sync time — only the reading differs. */
  const ev = deadlineEvent('[DEADLINE] [Matris] Lab Report');
  const ctx = gasScope(ev);
  const due = new Date(2026, 8, 16, 12, 0, 0);
  const early = new Date(2026, 8, 15, 9, 0, 0);
  const syncAt = new Date(2026, 8, 17, 8, 0, 0);   // AFTER the deadline

  run(ctx, `__s = ${JSON.stringify(stats())}`);
  ctx.upsertAssignmentRecord('ev1', doneRecord(due, early));
  run(ctx, `_syncSingleAssignment(__calendar, getAssignmentRecord('ev1'), new Date(2026,8,17,8,0,0), __s)`);

  assert.strictEqual(ev.colors, 1,
    'finished early but synced late was treated as on-time, so the green mark never came');
});

/* ── 3. OVERDUE DEBT STILL LANDS ──────────────────────────────────────── */

/* W2 (2026-09-27): ONE overdue mechanism. The assignment record is a facet of its task (P2-4b), and a live overdue
   task is planned AS ITSELF (the engine's as-soon-as-possible window, shown as overdue). Turning it into OVERDUE:
   debt as well counted the work twice -- the whole estimate as catch-up beside the task's own remaining chunks. */
check('an unfinished past-due assignment is planned as overdue work, not ALSO filed as OVERDUE: debt', () => {
  const ev = deadlineEvent('[DEADLINE] [Matris] Lab Report');
  const ctx = gasScope(ev);
  const pastDue = new Date(2026, 8, 15, 8, 0, 0);

  run(ctx, `__s = ${JSON.stringify(stats())}`);
  ctx.upsertAssignmentRecord('ev1', {
    eventId: 'ev1', title: 'Lab Report', course: 'Matris',
    dueAt: pastDue.toISOString(), estHours: 3.0, completed: false,
    placeholderEventIds: [], deepWorkEventIds: []
  });
  // a debt record left by an older build is cleared by the sync
  run(ctx, `upsertSessionRecord('OVERDUE:ev1', { sessionType: 'manual_debt', course: 'Matris', debtMinutes: 180 })`);
  run(ctx, `_syncSingleAssignment(__calendar, getAssignmentRecord('ev1'), new Date(2026,8,16,8,0,0), __s)`);

  assert.ok(run(ctx, `!!getTaskRecord('ev1')`), 'precondition: the assignment is a live task');
  assert.ok(!run(ctx, `!!getSessionMap()['OVERDUE:ev1']`), 'a live overdue task was also filed as OVERDUE: debt (counted twice)');
});

check('completing the assignment clears the overdue debt it had accrued', () => {
  const ev = deadlineEvent('[DEADLINE] [Matris] Lab Report');
  const ctx = gasScope(ev);
  const pastDue = new Date(2026, 8, 15, 8, 0, 0);
  const late = new Date(2026, 8, 16, 9, 0, 0);

  run(ctx, `__s = ${JSON.stringify(stats())}`);
  ctx.upsertAssignmentRecord('ev1', {
    eventId: 'ev1', title: 'Lab Report', course: 'Matris',
    dueAt: pastDue.toISOString(), estHours: 3.0, completed: false,
    placeholderEventIds: [], deepWorkEventIds: []
  });
  // debt accrued earlier (by an older build, or for a record with no task behind it)
  run(ctx, `upsertSessionRecord('OVERDUE:ev1', { sessionType: 'manual_debt', course: 'Matris', debtMinutes: 180 })`);
  assert.ok(run(ctx, `!!getSessionMap()['OVERDUE:ev1']`), 'precondition: debt was recorded');

  ctx.upsertAssignmentRecord('ev1', { completed: true, completedAt: late.toISOString() });
  run(ctx, `_syncSingleAssignment(__calendar, getAssignmentRecord('ev1'), new Date(2026,8,16,9,0,0), __s)`);

  assert.ok(!run(ctx, `!!getSessionMap()['OVERDUE:ev1']`),
    'the overdue debt survived the assignment being completed — the student would keep '
    + 'being asked to repay work they have already handed in');
});

/* ── 4. THE REMOVAL IS REAL ───────────────────────────────────────────── */

/* A source scan, not a behaviour test — the point is that no future edit can
   quietly reintroduce the dependency. `test_exam_allocation_answer.js` already
   uses this technique for the title formula, so it is the house pattern rather
   than a new instrument. Comments are stripped first, so the several comments
   that DISCUSS Google Tasks (including this file's own header) do not trip it. */
function shippedCode(file) {
  const src = fs.readFileSync(path.join(INSPECT, file), 'utf8');
  return src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .map((l) => l.replace(/\/\/.*$/, '')).join('\n');
}

check('no shipped file calls the Google Tasks API any more', () => {
  const files = fs.readdirSync(INSPECT).filter((f) => f.endsWith('.js'));
  const offenders = [];
  for (const f of files) {
    const code = shippedCode(f);
    if (/\bTasks\.(?:Tasks|Tasklists)\b/.test(code)) offenders.push(f);
  }
  assert.deepStrictEqual(offenders, [],
    'these files still call the Google Tasks API: ' + offenders.join(', '));
});

check('the Google Tasks client file is gone', () => {
  assert.ok(!fs.existsSync(path.join(INSPECT, 'tasks_client.js')),
    'tasks_client.js is back — it was deleted because the app no longer mirrors into Tasks');
});

check('the Add-Item path survived the removal', () => {
  /* The removal took `tasks_client.js` with it, and that file also held
     `createQuickUniversityTask` — the live Add-Item handler, which was never
     about Tasks. It moved to `quick_task.js` rather than being dropped, and
     this is the assertion that says so. */
  const code = shippedCode('quick_task.js');
  assert.ok(/function createQuickUniversityTask\s*\(/.test(code),
    'createQuickUniversityTask is missing from quick_task.js — Add Item is broken');
  assert.ok(
    fs.readFileSync(path.join(INSPECT, 'quick_task.js'), 'utf8')
      .includes('var eventTitle = tagPrefix + " [" + course + "] " + cleanTitle + " #" + estHours + "h";'),
    'the served-title formula changed; test_exam_allocation_answer.js pins it');
});

console.log('\n' + (failed ? 'FAIL' : 'PASS') + ' — ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
