/* ============================================================
   WHAT TO CATCH UP FIRST
   ============================================================
   The requirement:

     "1. Review the missed lecture before the next occurrence.
      2. That upcoming lecture's assignments.   [really less priority]
      3. A hand-in assignment generally.        [not really that high a priority]
      Of course, it depends on the pace that you're doing it and how much the work is."

   The catch-up planner worked through the courses it is owed in INSERTION ORDER:

       for (var course in debtByCourse) { ... }

   and that is not a neutral default, because the loop inside it takes the
   EARLIEST days and stops at `MAX_BLOCKS_PER_DAY`. The first course the session
   map happened to enumerate consumed the best days and the two blocks a day
   those days allow — so recording an unrelated session record could change what
   got scheduled, and a course with a small, unimportant debt could starve a
   larger and more urgent one. An order nobody can predict is an order nobody
   can test, which is why this suite exists.

   Two things had to become true, and they are the two halves of this file:

     1. An order EXISTS and is total — rank, then the larger debt, then the
        course name, so two courses equal on the first two keys still come out
        in a fixed order rather than by enumeration luck.
     2. The order is the USER'S, not the source's. The ranks are rows in
        PARAM_REGISTRY, which is what the settings screen renders and what
        `GLOBAL_POLICY_SCHEMA_KEYS` accepts writes to, so the order can be
        changed from the app and not from an edit to this project.

   The KIND of a debt is decided once, in `_debtKindOf`, from the session key and
   type — never from words in the free-text `reason`, which is written for a
   human and improves as the prose improves. Both the totals and the order come
   from one scan (`_debtScan`), so the number on screen and the order applied
   cannot disagree about what is owed.

   SCOPE, so this suite is not read as claiming more than it tests: it covers
   CATCH-UP — work owed because an occasion was missed, skipped or moved. The
   user's tier 2 ("that upcoming lecture's assignments") is a Canvas assignment,
   ordered by a different subsystem that this change does not touch. Reconciling
   the two is open work, and the registry note says so on the screen.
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
  /* `saveSessionMap` shards each record into its own property and asks
     `checkPropertySize` (rules.js) how big it is, which measures it with a blob.
     Without this the writer throws and every fixture in this suite dies before
     it reaches the ordering — which is how the missing stub was found. */
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8'), getDataAsString: () => String(v) })
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm', getActiveUser: () => null };

/* The files Apps Script would have in one scope. `assignment_state.js` is here
   for the real `saveSessionMap` / `getSessionMap`, so the fixture is written
   through the same path the app writes it — a stubbed getter would let this
   suite pass against a session shape the app never produces. */
const FILES = ['assignment_state.js', 'rules.js', 'module5b_debt.js'];

function gasScope() {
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
  return ctx;
}

const run = (ctx, expr) => vm.runInContext(expr, ctx);
const asJson = (ctx, expr) => JSON.parse(run(ctx, `JSON.stringify(${expr})`));

/**
 * Source with its comments removed.
 *
 * A structural check has to ask about the CODE, and these checks read a file
 * whose comments quote the very thing being asserted absent — the replacement of
 * `for (var course in debtByCourse)` is explained in a comment that contains that
 * string. Without this the assertion fails on the explanation of its own fix,
 * and the tempting repair is to weaken the assertion until it stops meaning
 * anything. Block comments are removed first so a close-comment marker sitting
 * inside a line comment cannot leave the scanner mid-comment.
 */
function codeOnly(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .map((l) => l.replace(/\/\/.*$/, '')).join('\n');
}

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (err) { failed++; console.log('  FAIL ' + name + '\n       ' + (err && err.message)); }
}

/**
 * A session record owed as debt. `key` is the session-map key, which is what
 * carries the kind, and `minutes` is the owed amount.
 */
function owed(key, course, minutes, extra) {
  return [key, Object.assign({
    eventId: 'ev_' + key,
    course: course,
    sessionType: 'review',
    reflection: 'stuck',
    reflectionProcessed: true,
    debtMinutes: minutes,
    plannedStart: new Date(2026, 8, 15, 10, 0, 0).toISOString(),
    plannedEnd: new Date(2026, 8, 15, 11, 0, 0).toISOString()
  }, extra || {})];
}

/** Write a session map through the app's own writer, then re-read the order. */
function orderFor(ctx, records) {
  const map = {};
  records.forEach((r) => { map[r[0]] = r[1]; });
  ctx.__map = map;
  run(ctx, 'saveSessionMap(__map)');
  run(ctx, 'invalidatePolicyCache()');
  return asJson(ctx, 'debtPriorityEntries()');
}

const courses = (entries) => entries.map((e) => e.course);

console.log('\n--- 1. there is an order, and it is the kind\'s rank ---');

check('a missed lecture outranks missed blocks, whatever the insertion order', () => {
  const ctx = gasScope();
  // The block debt is recorded FIRST, is five times larger, and sits on a course
  // whose name sorts earlier — so insertion order, size and the name tie-break
  // all point the wrong way, and only the rank can produce this answer.
  const entries = orderFor(ctx, [
    owed('blk_1', 'Alpha', 300, { sessionType: 'debt_catchup' }),
    owed('LECTURE_DEBT:uid_matris', 'Zeta', 60)
  ]);
  assert.deepStrictEqual(courses(entries), ['Zeta', 'Alpha'],
    'the lecture I missed did not come first: ' + JSON.stringify(courses(entries)));
});

check('a missed lecture outranks debt I entered by hand', () => {
  const ctx = gasScope();
  const entries = orderFor(ctx, [
    owed('MANUAL_DEBT_RECORD', 'AI', 600, { sessionType: 'manual_debt' }),
    owed('REVIEW_DEBT:uid_matris', 'Matris', 30)
  ]);
  assert.deepStrictEqual(courses(entries), ['Matris', 'AI']);
});

check('the review owed on a missed lecture counts as the lecture, not as a block', () => {
  /* `REVIEW_DEBT:` is what `recordScheduleDebt(..., "Missed lecture review: …")`
     writes, and `REVIEW:` is the review session itself. The file's own
     suppression already treats both as children of `LECTURE_DEBT:`, so they are
     one family here too — otherwise the review of the lecture I missed, which is
     literally the user's tier 1, would sort as an ordinary block. */
  const ctx = gasScope();
  const entries = orderFor(ctx, [
    owed('blk_1', 'Prestanda', 300, { sessionType: 'debt_catchup' }),
    owed('REVIEW:uid_ai', 'AI', 20),
    owed('REVIEW_DEBT:uid_se', 'SE', 20)
  ]);
  assert.strictEqual(entries[0].rank, 1, 'the review family did not rank as the lecture family');
  assert.deepStrictEqual(courses(entries).slice(0, 2).sort(), ['AI', 'SE']);
  assert.strictEqual(courses(entries)[2], 'Prestanda');
});

check('hand-entered debt sorts last by default, which is the shipped claim', () => {
  const ctx = gasScope();
  const entries = orderFor(ctx, [
    owed('MANUAL_DEBT_RECORD', 'AI', 600, { sessionType: 'manual_debt' }),
    owed('blk_1', 'Prestanda', 10, { sessionType: 'debt_catchup' })
  ]);
  assert.deepStrictEqual(courses(entries), ['Prestanda', 'AI']);
});

console.log('\n--- 2. the order is total, so it can be tested and reasoned about ---');

check('a tie on rank goes to the larger debt', () => {
  /* The names are chosen so the size rule and the name rule DISAGREE: the larger
     debt is on "Zeta", which sorts last. The first draft of this check used
     "Big"/"Small", where the name order happened to agree with the size order —
     so deleting the size comparison entirely still passed, and the check was
     measuring the tie-break it was not about. Mutating the source is what found
     that; the fixture now fails if the size key is removed. */
  const ctx = gasScope();
  const entries = orderFor(ctx, [
    owed('blk_1', 'Alpha', 30, { sessionType: 'debt_catchup' }),
    owed('blk_2', 'Zeta', 600, { sessionType: 'debt_catchup' })
  ]);
  assert.deepStrictEqual(courses(entries), ['Zeta', 'Alpha'],
    'two equally ranked debts were not ordered by size');
});

check('a tie on rank AND size still has a fixed order', () => {
  /* Without the name as a final key these two come out in whatever order the
     session map enumerated, which is the accident being removed. Asserting the
     exact order twice over — once with the records written one way, once the
     other — is what makes this a claim about determinism rather than about one
     lucky run. */
  const ctxA = gasScope();
  const a = orderFor(ctxA, [
    owed('blk_b', 'Zeta', 60, { sessionType: 'debt_catchup' }),
    owed('blk_a', 'Alpha', 60, { sessionType: 'debt_catchup' })
  ]);
  const ctxB = gasScope();
  const b = orderFor(ctxB, [
    owed('blk_a', 'Alpha', 60, { sessionType: 'debt_catchup' }),
    owed('blk_b', 'Zeta', 60, { sessionType: 'debt_catchup' })
  ]);
  assert.deepStrictEqual(courses(a), ['Alpha', 'Zeta']);
  assert.deepStrictEqual(courses(b), courses(a),
    'the order changed when the records were written in the other order — it is still accidental');
});

check('a course with any urgent debt takes that rank, not its average', () => {
  /* The question the order answers is "what is the first thing I owe here?" A
     course with two hours of missed lecture and forty hours of missed blocks is
     a course with a missed lecture in it. */
  const ctx = gasScope();
  const entries = orderFor(ctx, [
    owed('blk_1', 'Blocks Only', 600, { sessionType: 'debt_catchup' }),
    owed('LECTURE_DEBT:uid_1', 'Mixed', 30),
    owed('blk_2', 'Mixed', 2400, { sessionType: 'debt_catchup' })
  ]);
  assert.strictEqual(courses(entries)[0], 'Mixed');
  assert.strictEqual(entries[0].rank, 1, 'the course took the rank of its blocks, not its lecture');
});

console.log('\n--- 3. the order is the user\'s ---');

check('saving a rank in the settings screen changes the order', () => {
  const ctx = gasScope();
  const records = [
    owed('LECTURE_DEBT:uid_1', 'Matris', 60),
    owed('MANUAL_DEBT_RECORD', 'AI', 600, { sessionType: 'manual_debt' })
  ];
  assert.deepStrictEqual(courses(orderFor(ctx, records)), ['Matris', 'AI'], 'the default order is wrong');
  // Exactly what the settings screen writes, and what `handleSaveSystemSettings`
  // accepts because `GLOBAL_POLICY_SCHEMA_KEYS` is derived from the registry.
  store['SYSTEM_POLICIES'] = JSON.stringify({ debt_rank_missed_lecture: 5, debt_rank_declared: 1 });
  run(ctx, 'invalidatePolicyCache()');
  assert.deepStrictEqual(courses(asJson(ctx, 'debtPriorityEntries()')), ['AI', 'Matris'],
    'raising the lecture rank did not reorder the catch-up');
});

check('the ranks the settings screen offers are the ones the engine reads', () => {
  /* The registry is the single source: `GLOBAL_POLICY_SCHEMA_KEYS` (what a save
     is allowed to write) and `GLOBAL_DEFAULTS` (what it starts as) are both
     derived from it, so this asks the loaded app rather than restating the names
     a third time — a row that stopped being derived would fail here. */
  const ctx = gasScope();
  const schemaKeys = asJson(ctx, 'GLOBAL_POLICY_SCHEMA_KEYS');
  ['debt_rank_missed_lecture', 'debt_rank_missed_block', 'debt_rank_declared'].forEach((k) => {
    assert.ok(schemaKeys.indexOf(k) !== -1, k + ' is not a storage key the settings screen may write');
  });
  const groups = asJson(ctx, 'PARAM_GROUPS');
  assert.ok(groups.some((g) => g.id === 'priority'),
    'no settings section is registered for the priority group, so it never renders');
  const bag = asJson(ctx, 'getSystemPolicies()');
  assert.strictEqual(bag.DEBT_RANK_MISSED_LECTURE, 1);
  assert.strictEqual(bag.DEBT_RANK_MISSED_BLOCK, 2);
  assert.strictEqual(bag.DEBT_RANK_DECLARED, 3);
});

check('the fallbacks a Node test uses are the registry defaults', () => {
  /* `module5b_debt.js` carries literal fallbacks for when the registry is
     unreachable. They must be the shipped numbers or they are a second opinion
     about the order — the same rule the chunker's `POMODORO_WORK_MIN` follows. */
  const ctx = gasScope();
  const fb = asJson(ctx, '_DEBT_RANK_DEFAULT');
  const bag = asJson(ctx, 'getSystemPolicies()');
  assert.strictEqual(fb.missed_lecture, bag.DEBT_RANK_MISSED_LECTURE);
  assert.strictEqual(fb.missed_block, bag.DEBT_RANK_MISSED_BLOCK);
  assert.strictEqual(fb.declared, bag.DEBT_RANK_DECLARED);
});

check('a stored rank outside the declared range is refused, not honoured', () => {
  /* The registry range-checks a write the same way it does for every other row.
     A rank of 0 or "abc" must fall back to the shipped number rather than
     ordering the list by NaN. */
  const ctx = gasScope();
  store['SYSTEM_POLICIES'] = JSON.stringify({ debt_rank_missed_lecture: 0, debt_rank_missed_block: 'abc' });
  run(ctx, 'invalidatePolicyCache()');
  const bag = asJson(ctx, 'getSystemPolicies()');
  assert.strictEqual(bag.DEBT_RANK_MISSED_LECTURE, 1, 'a rank below the declared minimum was stored');
  assert.strictEqual(bag.DEBT_RANK_MISSED_BLOCK, 2, 'a non-numeric rank was stored');
});

console.log('\n--- 4. the totals did not move ---');

check('the per-course totals are unchanged by the refactor', () => {
  const ctx = gasScope();
  const records = [
    owed('LECTURE_DEBT:uid_1', 'Matris', 60),
    owed('blk_1', 'Matris', 120, { sessionType: 'debt_catchup' }),
    owed('MANUAL_DEBT_RECORD', 'AI', 600, { sessionType: 'manual_debt' })
  ];
  const map = {};
  records.forEach((r) => { map[r[0]] = r[1]; });
  ctx.__map = map;
  run(ctx, 'saveSessionMap(__map)');
  const totals = asJson(ctx, 'calculateScheduleDebtByCourse()');
  // Matris: 60 + 120 = 180m = 3.0h. AI: 600m = 10.0h.
  assert.strictEqual(totals['Matris'], 3.0, 'Matris total moved: ' + totals['Matris']);
  assert.strictEqual(totals['AI'], 10.0, 'AI total moved: ' + totals['AI']);
});

check('a review whose parent lecture debt exists is still suppressed from the totals', () => {
  /* The item 3.2 suppression, which must survive the extraction of the scan:
     a review is not counted twice when the lecture it belongs to is already
     owed. The uid is what pairs them. */
  const ctx = gasScope();
  const map = {};
  [owed('LECTURE_DEBT:uid_x', 'Matris', 60), owed('REVIEW:uid_x', 'Matris', 45)]
    .forEach((r) => { map[r[0]] = r[1]; });
  ctx.__map = map;
  run(ctx, 'saveSessionMap(__map)');
  const totals = asJson(ctx, 'calculateScheduleDebtByCourse()');
  assert.strictEqual(totals['Matris'], 1.0, 'the suppressed review was counted: ' + totals['Matris']);
});

check('ignoreManualAdjustments is honoured now, and excludes only hand-entered debt', () => {
  /* The parameter was accepted by `calculateScheduleDebtByCourse` and read by
     nothing, so a caller asking for manual debt to be excluded got it included
     and no way to find out. It is honoured in the single scan. */
  const ctx = gasScope();
  const map = {};
  [owed('LECTURE_DEBT:uid_1', 'Matris', 60), owed('MANUAL_DEBT_RECORD', 'General', 600, { sessionType: 'manual_debt' })]
    .forEach((r) => { map[r[0]] = r[1]; });
  ctx.__map = map;
  run(ctx, 'saveSessionMap(__map)');
  const withManual = asJson(ctx, 'calculateScheduleDebtByCourse()');
  const without = asJson(ctx, 'calculateScheduleDebtByCourse({ ignoreManualAdjustments: true })');
  assert.strictEqual(withManual['General'], 10.0);
  assert.ok(!without['General'], 'hand-entered debt was still counted when it was excluded');
  assert.strictEqual(without['Matris'], 1.0, 'excluding hand-entered debt also dropped real debt');
});

console.log('\n--- 5. the planner actually consumes the order ---');

check('the catch-up loop iterates the priority order, not the course keys', () => {
  /* The order existing is not the same as the planner using it. A list computed
     and then iterated with `for (var course in debtByCourse)` would leave every
     assertion above true and the scheduling unchanged.

     The loop this reads is `debtTasksForEngine`, not `scheduleDebtCatchupBlocks`.
     That is where the order is turned into work now: it builds one engine Task
     per priority entry and stamps `workRank` on it, and `workRank` is what the
     engine's `_workRankWeight` sorts by -- so the rank does not merely survive
     the handover, it IS the ordering the solver uses. Sections 1-4 cover the
     order being computed correctly; this covers it being consumed. */
  const src = codeOnly(fs.readFileSync(path.join(INSPECT, 'module5b_debt.js'), 'utf8'));
  assert.ok(/var entries = debtPriorityEntries\(opts\);/.test(src),
    'debtTasksForEngine does not build the priority order');
  assert.ok(/for \(var i = 0; i < entries\.length; i\+\+\)/.test(src),
    'the loop does not iterate the priority order it built');
  assert.ok(/workRank: e\.rank/.test(src),
    'the priority rank is not carried onto the engine Task, so the order reaches the'
    + ' solver as nothing at all -- the rank would be computed, logged, and ignored');
  /* Scoped to the placement function, and deliberately not to the whole file.
     Two `for (var course in ...)` loops are still legitimate and must stay: one
     in `calculateScheduleDebtByCourse` and one in `debtPriorityEntries`, both of
     which iterate the debt scan's per-course map to BUILD the list, before
     anything has been sorted. An earlier version of this line banned the shape
     file-wide and flagged them, which is the assertion being wrong rather than
     the code. What must not exist is an iteration of course keys on the
     PLACEMENT side, where the sorted order is the only thing entitled to
     decide who goes first. */
  const body = src.slice(src.indexOf('function debtTasksForEngine'));
  const NL = String.fromCharCode(10);
  const placementHalf = body.slice(0, body.indexOf(NL + 'function scheduleDebtCatchupBlocks'));
  assert.ok(placementHalf.length > 200, 'could not locate debtTasksForEngine in the source');
  /* Named `course` specifically. Banning every `for (... in ...)` here was the
     first attempt and it was wrong: the placement path legitimately walks the
     session map with `for (var k in sessionMap)` to total what is already
     scheduled, and that key set is not an ordering. The loop this guards
     against is the one that decides WHO GOES FIRST, and that one iterates
     courses. */
  assert.ok(!/for \(var course in /.test(placementHalf),
    'the placement path iterates course keys instead of the built priority order,'
    + ' so the order is computed and then not used');});

check('the catch-up order is logged, so a user can see why a course went first', () => {
  const src = fs.readFileSync(path.join(INSPECT, 'module5b_debt.js'), 'utf8');
  assert.ok(/Catch-up order:/.test(src),
    'nothing states the order it used, so an unexpected schedule cannot be explained');
});

check('the kind is decided from the key and type, never from the reason prose', () => {
  /* A reason string is written for a human. Matching words in it is the defect
     the event-type work removed elsewhere, and it would silently reclassify a
     debt the day somebody improved the wording. */
  const src = fs.readFileSync(path.join(INSPECT, 'module5b_debt.js'), 'utf8');
  const fn = src.slice(src.indexOf('function _debtKindOf'), src.indexOf('function _debtScan'));
  assert.ok(fn.length > 0, '_debtKindOf is gone');
  assert.ok(fn.indexOf('.reason') === -1 && fn.indexOf('reason') === -1,
    '_debtKindOf reads the reason prose');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
