/* ============================================================
   THE TOLERANCE WEIGHTS AND THE THREE HORIZONS READ THE SETTINGS
   ============================================================
   MASTER_INSTRUCTION §0 job type (a) -- "route an existing hardcoded literal
   through the existing registry" -- as applied to the literals the advisor
   named in module5b_debt.js:

     calculateToleranceScore   w1=0.20 w2=0.40 w3=0.25 w4=0.15
     executeCapacityRecovery   hoursSinceEnd > 48
                               now + (72 * 3600000)
                               Math.min(14, ...)
     scheduleDebtCatchupBlocks isWeekend ? 12

   ...and the three the advisor named afterwards, which were still literals in
   the engine rather than in `calculateToleranceScore`:

     module5b_debt.js:415    opts.totalTermWeeks || 16.0   -> TERM_LENGTH_WEEKS
     module5b_debt.js:1497   now + 10 * 60000             -> BLOCK_LEAD_TIME_MIN
     slots.js:629            now + 10 * 60000             -> BLOCK_LEAD_TIME_MIN
     module4_converter.js:866 dueAt - 10 * 60000          -> DEADLINE_BUFFER_MIN

   The two lead-time sites share one row because they are one question asked in
   two files; the deadline buffer gets its own because it is slack against a
   deadline rather than lead time against the clock. Section 5 is that pair, and
   it is why three rows cover four sites rather than four rows covering four.

   Every one of those is now a PARAM_REGISTRY row. This is the falsifiable half:
   "the reader calls the resolver" is not the claim, "the user's number changes
   what happens" is. The structural half is test_settings_reach_readers.js.

   THE TRAP THIS ENCODES, found while writing it: `_coerceParamValue` rejects 0
   for every row that does not set `zeroOk`, and 0 is the MEANINGFUL value for
   each of these weights -- it is how a user switches one signal out of the
   score. Without `zeroOk` the save is refused and the default silently returns,
   which looks exactly like the setting having no effect. Section 3 is that
   check. Measured: tolerance_w_frequency:0 resolves to w1=0 with the flag and
   would resolve to 0.2 without it.

   HARNESS: Apps Script runs every file in ONE global scope, so `require` cannot
   see this code. The real files are run together in one `vm` context, exactly
   as the sibling capacity-recovery suite does.

   SCORES BELOW ARE MEASURED, NOT PREDICTED (scratch/_probe_tolerance_weights.js
   printed them). The fixture is a title the exam short-circuit does not claim,
   carrying exactly one keyword from the fallback map ('quiz' -> 0.7), with no
   due date so recoverability is the neutral midpoint 0.5:
       score = w1*(1/12) + w2*0.7 + w3*0 + w4*0.5
   ============================================================ */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

let store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {} };
global.Utilities = {
  formatDate: (d) => new Date(d).toISOString().slice(0, 10),
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };

const FILES = ['rules.js', 'slots.js', 'module4_whitespace.js',
               'assignment_state.js', 'module5b_debt.js'];

function gasScope() {
  store = {};
  const ctx = {
    console, PropertiesService: global.PropertiesService, Logger: global.Logger,
    Utilities: global.Utilities, Session: global.Session,
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean,
    parseInt, parseFloat, isNaN, isFinite, Error
  };
  vm.createContext(ctx);
  for (const f of FILES) {
    vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

function save(ctx, obj) {
  store['SYSTEM_POLICIES'] = JSON.stringify(obj);
  vm.runInContext('invalidatePolicyCache()', ctx);
}

const reported = (ctx, key) => vm.runInContext('getSystemPolicies()', ctx)[key];

/* The fixture. A title the exam short-circuit must not claim -- asserted, not
   assumed, because a title it DID claim would return 0.0 from the hard override
   and every weight check below would pass for the wrong reason. */
const REC = { title: 'Weekly quiz' };
function score(ctx, saved) {
  if (saved) save(ctx, saved);
  ctx.__rec = REC;
  return vm.runInContext('calculateToleranceScore(__rec, { totalTermWeeks: 16 })', ctx);
}

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}

console.log('THE TOLERANCE WEIGHTS AND THE THREE HORIZONS READ THE SETTINGS\n');

/* ══════════════════════════════════════════════════════════════════════════
   1. Nobody who changed nothing gets a different plan.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('1. With nothing set, the defaults are exactly the old literals');

check('the registry default equals the compiled-in literal for all ten rows', () => {
  const ctx = gasScope();
  const pairs = [
    ['TOLERANCE_W_FREQUENCY', 0.20], ['TOLERANCE_W_KEYWORD', 0.40],
    ['TOLERANCE_W_WEIGHT', 0.25], ['TOLERANCE_W_RECOVERABILITY', 0.15],
    ['RUNWAY_CUTOFF_HOURS', 72], ['DEBT_SEARCH_MAX_DAYS', 14],
    ['STALE_REVIEW_HOURS', 48],
    ['BLOCK_LEAD_TIME_MIN', 10], ['DEADLINE_BUFFER_MIN', 10],
    ['TERM_LENGTH_WEEKS', 16]
  ];
  for (const [k, literal] of pairs) {
    assert.strictEqual(reported(ctx, k), literal,
      k + ': the registry default is ' + reported(ctx, k) + ', not the literal ' + literal
      + '. A reader that consults the policy bag now schedules differently from one that '
      + 'reads the constant -- the split this suite exists to prevent.');
  }
});

check('the fixture title is not claimed by the exam override', () => {
  const ctx = gasScope();
  ctx.__rec = REC;
  assert.strictEqual(vm.runInContext(
    "(/\\[EXAM\\]/i.test(__rec.title) || (typeof EVENT_RULES!=='undefined' && "
    + "EVENT_RULES.EXAM && EVENT_RULES.EXAM.titleMatch.test(__rec.title)))", ctx), false,
    'the fixture now hits the exam hard-override, which returns 0.0 regardless of the '
    + 'weights -- every check in section 2 would then pass for the wrong reason');
});

check('the unchanged score is what it always was: 0.37', () => {
  assert.strictEqual(score(gasScope(), null), 0.37,
    'with nothing saved the score is ' + score(gasScope(), null) + ', not 0.37. '
    + 'Note the weights are rounded to 2dp on return, so this is the observable value.');
});

/* ══════════════════════════════════════════════════════════════════════════
   2. Each weight moves the score by its own arithmetic.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n2. Each weight is read, and the score is the weighted sum');

check('zeroing the wording weight drops 0.37 to 0.09', () => {
  // 0.2*(1/12) + 0.4*0.7 + 0.15*0.5 = 0.3717 -> 0.37 ; without the 0.28 term -> 0.0917
  assert.strictEqual(score(gasScope(), { tolerance_w_keyword: 0 }), 0.09,
    'the wording weight did not reach the formula');
});

check('leaving frequency alone gives 0.08', () => {
  // 1.0*(1/12) = 0.0833 -> 0.08
  assert.strictEqual(score(gasScope(), {
    tolerance_w_frequency: 1, tolerance_w_keyword: 0,
    tolerance_w_recoverability: 0, tolerance_w_weight: 0
  }), 0.08, 'the frequency weight did not reach the formula');
});

check('leaving recoverability alone gives 0.5', () => {
  // 1.0*0.5 = 0.5 -- the neutral midpoint, because the fixture has no due date
  assert.strictEqual(score(gasScope(), {
    tolerance_w_frequency: 0, tolerance_w_keyword: 0,
    tolerance_w_recoverability: 1, tolerance_w_weight: 0
  }), 0.5, 'the recoverability weight did not reach the formula');
});

/* ══════════════════════════════════════════════════════════════════════════
   3. Zero is a value, not a rejection.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n3. A weight of 0 is accepted, which is how a signal is switched off');

check('saving 0 for a weight stores 0 and does not fall back to the default', () => {
  const ctx = gasScope();
  save(ctx, { tolerance_w_frequency: 0 });
  assert.strictEqual(reported(ctx, 'TOLERANCE_W_FREQUENCY'), 0,
    'the row is missing `zeroOk`, so _coerceParamValue rejected 0 and the default 0.2 '
    + 'came back -- the setting would look like it had no effect');
});

check('and a zeroed weight really is out of the sum', () => {
  const ctx = gasScope();
  save(ctx, { tolerance_w_frequency: 0, tolerance_w_keyword: 0,
              tolerance_w_weight: 0, tolerance_w_recoverability: 0 });
  assert.strictEqual(score(ctx, null), 0,
    'with every weight at 0 the score must be 0; got ' + score(ctx, null)
    + '. A non-zero value here means a weight is still being read from its literal.');
});

/* ══════════════════════════════════════════════════════════════════════════
   4. The three horizons are settings too.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n4. The runway, the search bound and the stale-review age are settings');

check('all three resolve to what was saved', () => {
  const ctx = gasScope();
  save(ctx, { runway_cutoff_hours: 24, debt_search_max_days: 7, stale_review_hours: 12 });
  assert.strictEqual(reported(ctx, 'RUNWAY_CUTOFF_HOURS'), 24, 'runway did not resolve');
  assert.strictEqual(reported(ctx, 'DEBT_SEARCH_MAX_DAYS'), 7, 'search bound did not resolve');
  assert.strictEqual(reported(ctx, 'STALE_REVIEW_HOURS'), 12, 'stale age did not resolve');
});

check('each horizon rejects a value outside its declared range', () => {
  const ctx = gasScope();
  save(ctx, { runway_cutoff_hours: 9999, debt_search_max_days: 9999, stale_review_hours: 9999 });
  assert.strictEqual(reported(ctx, 'RUNWAY_CUTOFF_HOURS'), 72,
    'a runway of 9999 hours is past max:336 and must be refused, leaving the default');
  assert.strictEqual(reported(ctx, 'DEBT_SEARCH_MAX_DAYS'), 14, 'search bound accepted 9999');
  assert.strictEqual(reported(ctx, 'STALE_REVIEW_HOURS'), 48, 'stale age accepted 9999');
});

/* ══════════════════════════════════════════════════════════════════════════
   5. The three literals the engine still held.
   ══════════════════════════════════════════════════════════════════════════ */
console.log('\n5. The term length reaches the score, and the two buffers resolve');

check('all three resolve to what was saved', () => {
  const ctx = gasScope();
  save(ctx, { block_lead_time_min: 5, deadline_buffer_min: 45, term_length_weeks: 12 });
  assert.strictEqual(reported(ctx, 'BLOCK_LEAD_TIME_MIN'), 5, 'lead time did not resolve');
  assert.strictEqual(reported(ctx, 'DEADLINE_BUFFER_MIN'), 45, 'deadline buffer did not resolve');
  assert.strictEqual(reported(ctx, 'TERM_LENGTH_WEEKS'), 12, 'term length did not resolve');
});

check('each rejects a value outside its declared range', () => {
  const ctx = gasScope();
  save(ctx, { block_lead_time_min: 9999, deadline_buffer_min: 9999, term_length_weeks: 999 });
  assert.strictEqual(reported(ctx, 'BLOCK_LEAD_TIME_MIN'), 10,
    'a 9999-minute lead time is past max:120 and must be refused, leaving the default');
  assert.strictEqual(reported(ctx, 'DEADLINE_BUFFER_MIN'), 10,
    'a 9999-minute buffer is past max:240 and must be refused');
  assert.strictEqual(reported(ctx, 'TERM_LENGTH_WEEKS'), 16,
    'a 999-week term is past max:60 and must be refused');
});

check('the term length changes the recoverability signal, and so the score', () => {
  /* The falsifiable half. A row that resolves is not a row that is READ -- the
     defect this repo keeps producing is a value the settings screen accepts and
     the engine never consults. So the check drives the real score with a record
     that HAS a due date, because `totalTermWeeks` is the denominator of
     `weeksRemaining / totalTermWeeks` and is only reached inside `if (rec.dueAt)`.
     A record without one lands on the neutral 0.5 midpoint and every setting
     below would score identically -- passing for the wrong reason.

     MEASURED (scratch/_probe_gap5_routed_literals.js), dueAt = now + 21 days:
       16 weeks -> 0.32    8 weeks -> 0.35    60 weeks -> 0.30
     A shorter term means less time left relative to its length, which is less
     recoverable, which is a HIGHER tolerance score -- the direction matters. */
  const ctx = gasScope();
  ctx.__rec = { title: REC.title, dueAt: new Date(Date.now() + 21 * 86400000).toISOString() };
  const s = (saved) => { save(ctx, saved); return vm.runInContext('calculateToleranceScore(__rec, {})', ctx); };
  const at16 = s({ term_length_weeks: 16 });
  const at8 = s({ term_length_weeks: 8 });
  const at60 = s({ term_length_weeks: 60 });
  assert.strictEqual(at16, 0.32, 'the 16-week score is ' + at16 + ', not the measured 0.32');
  assert.notStrictEqual(at8, at16,
    'an 8-week term scores the same as a 16-week one, so the row never reaches the formula');
  assert.ok(at8 > at16, 'a shorter term is LESS recoverable, so its score must be higher: '
    + 'got ' + at8 + ' against ' + at16);
  assert.ok(at60 < at16, 'a longer term is MORE recoverable, so its score must be lower: '
    + 'got ' + at60 + ' against ' + at16);
  assert.strictEqual(s({ term_length_weeks: 999 }), at16,
    'the out-of-range value did not fall back to the 16-week behaviour');
});

/* ══════════════════════════════════════════════════════════════════════════
   6. The literals have not come back.
   ══════════════════════════════════════════════════════════════════════════

   Section 5 proves the term length is READ. It cannot prove the other two sites
   still consult the registry: `BLOCK_LEAD_TIME_MIN` is read inside
   `getFreeIntervalsForDay` and in the engine's `_materializeNewBlocks`, which no
   cheap fixture drives end to end -- and a reverted literal there would
   score every check above green, because those checks ask the policy bag rather
   than the engine. Measured: reverting `slots.js:629` to the bare number leaves
   the whole suite passing.

   There WAS a third such site, and it is the reason this banner is worth reading
   a second time. `DEADLINE_BUFFER_MIN` was read in
   `module4_converter.js`'s `ensureAssignmentPreDeadlineReviews`, and it was the
   site this scan was originally written for. That file is retired (2026-09-21),
   so there is no longer a literal there to revert and no row to point at -- and
   the check below says so in as many words rather than quietly listing three
   where it used to list four. A scan that silently loses a row looks identical
   to a scan whose row went green.

   `test_settings_reach_readers.js` does NOT cover this either, which is worth
   being precise about because it looks like it should: that scan iterates over
   STORE-BACKED KNOB NAMES and asks whether each is read from a global. A reverted
   site does not mention the knob at all -- it says `10 * 60000` -- so there is no
   name for the scan to find. Name-driven scans cannot see a literal, and
   literal-driven scans cannot see a name; these three sites need both.

   So this is the §1 grep self-check, kept as an assertion over the shipped tree.

   THE STRIPPING TRAP, and it bit this check on its first run: a resolver's knob
   name IS its first argument, and that is a string literal -- so a helper that
   strips strings makes `resolveBoundaryParam('X')` unreadable, and the check
   reports "nothing reads it" for every site that reads it correctly.
   `test_settings_reach_readers.js:504` documents this exact mistake from its own
   history. Hence TWO strippers, used for the two different questions:

     stripComments  comments out, strings KEPT    -> is the resolver still called?
     stripCode      comments and strings out      -> is the literal still computed?

   A literal scan wants strings gone (a message may quote the number); a resolver
   scan wants them kept (the knob name is one). One shared stripper cannot be
   right for both, which is why this reads as two functions rather than one.
   ============================================================ */

/** Comments gone, strings kept — for asking whether a call is still made. */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

/** Comments and strings gone — for asking whether a literal is still computed. */
function stripCode(s) {
  return stripComments(s)
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
}
console.log('\n6. No engine file still holds the literal it was routed from');

check('the three routed literals are gone and their resolvers are in place', () => {
  const ROUTED = [
    /* The lead-time site moved rather than disappeared. It lived in
       `module5b_debt.js` because the debt loop did its own slot choosing;
       debt is placed by `scheduling_engine.js` now (`_materializeNewBlocks`
       clamps each day's intervals to `now + BLOCK_LEAD_TIME_MIN`), so that is
       where the resolver has to be. The claim this row makes is unchanged --
       the number is read from the row and never computed -- and so is its
       value: without it the engine would place a block starting at `now`, on
       today, which is the behaviour this row exists to forbid. */
    { file: 'scheduling_engine.js', literal: '10 * 60000', key: 'BLOCK_LEAD_TIME_MIN' },
    { file: 'module5b_debt.js', literal: '16.0', key: 'TERM_LENGTH_WEEKS' },
    { file: 'slots.js', literal: '10 * 60000', key: 'BLOCK_LEAD_TIME_MIN' },
    /* A FOURTH ROW STOOD HERE and is deliberately not replaced:
         { file: 'module4_converter.js', literal: '10 * 60000', key: 'DEADLINE_BUFFER_MIN' }
       `module4_converter.js:866` held `dueAt - 10 * 60000` and the row was
       routed to it, so this scan had somewhere to point. Both ends are gone --
       the file went to `scratch/retired_backend/` on 2026-09-21, and the row's
       note now says NOT IN FORCE, because nothing reads it. Dropped rather than
       re-pointed: a re-pointed row would have to name a site, and there is no
       site. The registry row itself is KEPT on purpose, so that a user who sets
       it is told it does nothing rather than being quietly ignored -- §8 is
       that claim. */
  ];

  const problems = [];
  for (const r of ROUTED) {
    const raw = fs.readFileSync(path.join(INSPECT, r.file), 'utf8');
    if (stripCode(raw).includes(r.literal)) {
      problems.push(r.file + ' still computes with `' + r.literal + '` outside a comment -- '
        + 'the literal is back, so the setting it was routed to reaches nothing');
    }
    if (!stripComments(raw).includes("resolveBoundaryParam('" + r.key + "'")) {
      problems.push(r.file + ' no longer calls resolveBoundaryParam(\'' + r.key + '\') -- '
        + 'the row exists but nothing reads it');
    }
  }
  assert.deepStrictEqual(problems, [], problems.join('\n       '));
});

check('the two strippers answer the two questions differently, and rightly', () => {
  /* Without this, the pair above could be one function used twice and the check
     would still pass -- which is exactly the failure it was written after. */
  const call = "  var x = resolveBoundaryParam('BLOCK_LEAD_TIME_MIN', 10);";
  assert.ok(stripComments(call).includes("resolveBoundaryParam('BLOCK_LEAD_TIME_MIN'"),
    'stripComments ate the knob name, so every resolver check below it is unsatisfiable');
  assert.ok(!stripCode(call).includes('BLOCK_LEAD_TIME_MIN'),
    'stripCode kept the string, so a message quoting a knob name would read as code');
});

check('the scan can actually fail — the pre-change tree is caught', () => {
  /* Negative control, because a scan that cannot fail certifies everything. The
     three lines below are quoted from the tree as it was before this change. */
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ').replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  const BEFORE = [
    '    var minNowMs = now.getTime() + 10 * 60000;',
    '  var totalTermWeeks = (opts.totalTermWeeks || 16.0);',
    '      var mustEndBefore = new Date(dueAtDate.getTime() - 10 * 60000);'
  ];
  for (const line of BEFORE) {
    assert.ok(strip(line).includes('10 * 60000') || strip(line).includes('16.0'),
      'the scan no longer sees the literal in this pre-change line: ' + line);
  }
  assert.ok(!strip('      // 3. Ideal timing: 10 minutes buffer before deadline').includes('10 * 60000'),
    'a comment quoting the old number is being read as code, which would make the '
    + 'check above fail on the tree for a reason that is not a regression');
});

/* ══════════════════════════════════════════════════════════════════════════
   7. The catch-up need gate is a named invariant, not a bare 30.
   ══════════════════════════════════════════════════════════════════════════

   `remainingNeededMin < 30` appeared twice in `scheduleDebtCatchupBlocks`, once
   as a `continue` over courses and once as a `break` out of the day loop, and
   both became `MIN_CATCHUP_NEED_MIN`. Debt allocation has since moved into
   `scheduling_engine.js` and the gate travels with it: `debtTasksForEngine`
   asks it once, over one entry list, because there is no day loop left to break
   out of. The count below moved from two to one with the code rather than
   staying at two and describing a site that no longer exists.

   IT IS store:null, so this cannot be checked the way section 5 checks the other
   three: a store:null row is never written into the policy bag, which is
   deliberate -- `resolveBoundaryParam('MIN_VIABLE_CHUNK_MIN', 40)` returns its
   own fallback by design, and such rows exist so the Plan Explanation can cite
   the number by name. Asking `reported(ctx, 'MIN_CATCHUP_NEED_MIN')` would
   return undefined and read as a defect. So this section asks the registry, and
   asks the two call sites, which is what the claim actually is.
   ============================================================ */
console.log('\n7. The catch-up need gate is a row, and the bare 30 is gone');

check('the row exists, is code-only, and its default is the literal it replaced', () => {
  const ctx = gasScope();
  const rows = vm.runInContext('PARAM_REGISTRY', ctx);
  const row = rows.filter((r) => r.key === 'MIN_CATCHUP_NEED_MIN')[0];
  assert.ok(row, 'MIN_CATCHUP_NEED_MIN is not in PARAM_REGISTRY at all');
  assert.strictEqual(row.def, 30,
    'MIN_CATCHUP_NEED_MIN default is ' + row.def + ', not the 30 it replaced -- anyone who '
    + 'changed nothing now schedules differently');
  assert.strictEqual(row.store, null,
    'it is store-backed, so it needs a settings control to be worth anything and a user '
    + 'could raise it past the 40-minute block floor it deliberately sits below');
  assert.ok(/below|BELOW/.test(row.note),
    'the note does not record that it sits below MIN_VIABLE_CHUNK_MIN, which is the one thing '
    + 'a reader of this row needs to know');
});

check('and the engine reads the row instead of comparing to 30', () => {
  const raw = fs.readFileSync(path.join(INSPECT, 'module5b_debt.js'), 'utf8');
  assert.strictEqual((stripCode(raw).match(/<\s*30\b/g) || []).length, 0,
    'a bare `< 30` is back in module5b_debt.js outside a comment, so the gate stopped reading '
    + 'the row it was routed to and the two can now disagree');
  assert.strictEqual((stripComments(raw).match(
    /resolveBoundaryParam\('MIN_CATCHUP_NEED_MIN'/g) || []).length, 1,
    'the row is resolved somewhere other than exactly once -- twice means the two sites each '
    + 'resolve their own copy, which is the shape this row was added to remove');
  /* It was three matches -- one declaration, two uses -- because the loop asked
     the gate twice: once to decide whether to enter a day and again to decide
     whether to keep going inside it. There is one gate now, and one is the
     better answer to the question the count was standing in for. The old shape
     is what let the two sites disagree; a single `continue` cannot disagree
     with itself.

     So the count is asserted as what it actually needs to be -- declared once,
     read at least once -- and the property underneath it is asserted directly
     by the bare-30 line above, which is the check that catches a site that
     stopped asking the row. Asserting 3 forever would have made the count the
     requirement instead of the reader. */
    const uses = (stripCode(raw).match(/minCatchupNeedMin/g) || []).length;
  const decls = (stripCode(raw).match(/var[ ]+minCatchupNeedMin[ ]*=/g) || []).length;
  assert.strictEqual(decls, 1,
    'minCatchupNeedMin is declared ' + decls + ' times, so two copies of the gate can drift');
  assert.ok(uses >= 2,
    'minCatchupNeedMin is declared but never compared; the gate reads nothing. Found '
    + uses + ' mention(s)');
});

/* ══════════════════════════════════════════════════════════════════════════
   8. The three rows are NOT IN FORCE again, and now say so.
   ══════════════════════════════════════════════════════════════════════════

   THIS SECTION IS THE INVERSION OF WHAT STOOD HERE, and the reversal is the
   point rather than an embarrassment. §5 item 2 read `_convertAssignmentPlaceholders`
   in `module4_converter.js` (269-814, in full) and found three registry rows
   whose own notes said "NOT IN FORCE -- no engine code reads this" while that
   function hardcoded all three concepts. The fix was to route the literals
   through the rows, and this section used to assert that the rows were in force
   -- `HEAVY_LECTURE_HOURS_PER_DAY`, `AFTERNOON_CUTOFF_HOUR` and
   `DEADLINE_BUFFER_MIN` read by the converter, and the notes no longer denying
   it.

   Then the converter was retired (2026-09-21, Phase 2 of the one-engine
   consolidation -- it had no callers once `USE_NEW_SCHEDULING_ENGINE` went), and
   every one of those three rows lost its only reader. So the notes went back to
   saying NOT IN FORCE, now naming what retired the reader instead of merely
   asserting that no engine code reads it.

   THAT IS A DIFFERENT CLAIM FROM THE ONE THAT WAS HERE, and the checks below
   were rewritten rather than deleted, because "the rows are inert and admit it"
   is falsifiable in a way that deleting the section is not:

     1. each row's note says NOT IN FORCE and names the file that retired it;
     2. no shipped `.js` names the retired converter at all;
     3. the `AFTERNOON_CUTOFF_HOUR` default is still 13:00.

   (3) is kept from the old section on purpose, with its reasoning narrowed.
   The old text justified it as "the engine boundary it feeds" -- which is no
   longer true, nothing feeds -- but the number still matters, because the
   obvious wrong move when someone eventually ports the gate is to take the
   default from `COGNITIVE_VIABILITY_THRESHOLDS` (`rules.js:1447`, which says
   14) instead of from the row (13:00). Pinning it here means that re-port has
   to argue with an assertion instead of with a comment nobody read.

   WHAT IS *NOT* CLAIMED: that the policy is dead. It is not -- on a day
   carrying a heavy lecture load a hard task should not land in the afternoon,
   and an assignment's final pass should not land on the deadline. The engine
   does neither of those things today. These rows are a feature gap written down
   where a user can see it, and porting the gate is open work, not a reversal of
   the retirement. See `scratch/retired_backend/README.md`.
   ============================================================ */
console.log('\n8. The three rows are inert, and their notes admit it');

check('each row says NOT IN FORCE and names what retired its reader', () => {
  const rows = vm.runInContext('PARAM_REGISTRY', gasScope());
  const orphaned = ['HEAVY_LECTURE_HOURS_PER_DAY', 'AFTERNOON_CUTOFF_HOUR', 'DEADLINE_BUFFER_MIN'];
  const wrong = [];
  for (const k of orphaned) {
    const row = rows.filter((r) => r.key === k)[0];
    if (!row) { wrong.push(k + ' is no longer in PARAM_REGISTRY at all'); continue; }
    const note = row.note || '';
    if (!/NOT IN FORCE/i.test(note)) {
      wrong.push(k + ' does not say NOT IN FORCE, so it promises a behaviour nothing '
        + 'performs. Note reads: ' + JSON.stringify(note.slice(0, 120)));
    }
    /* Naming the file is the half that makes the note checkable. Without it the
       next reader has to reconstruct why the row is inert, and the reconstruction
       available to them is "someone must have forgotten to wire this" -- which is
       the reading that gets a gate half-ported. */
    if (!/module4_converter/.test(note)) {
      wrong.push(k + ' does not name module4_converter.js as what retired its reader, '
        + 'so the note cannot be checked against the tree');
    }
  }
  assert.deepStrictEqual(wrong, [], wrong.join('\n       '));
});

check('no shipped file depends on the retired converter', () => {
  /* The structural half. A note is copy and can be wrong in either direction;
     this asks the tree. Scoped to `scratch_inspect/` because that is what
     `rootDir` uploads -- a mention in `scratch/` is a harness reading the
     archive, which is legitimate and is how §6's dropped row documents itself.

     THE QUESTION IS "DEPENDS ON", NOT "MENTIONS", and the first draft of this
     check got that wrong in a way worth keeping written down: it failed on
     `rules.js` on its first run, because the three NOT IN FORCE notes written
     for the rows above NAME the retired file on purpose -- that is the whole
     point of them. Naming something in order to explain that it is gone is the
     opposite of depending on it. So the scan runs `stripCode`, which drops
     comments and string literals, and the notes vanish while a call to
     `_convMinUsableChunkMin` would not. */
  const depending = fs.readdirSync(INSPECT)
    .filter((f) => /\.js$/.test(f))
    .filter((f) => stripCode(fs.readFileSync(path.join(INSPECT, f), 'utf8')).includes('module4_converter'));
  assert.deepStrictEqual(depending, [],
    'these shipped files refer to module4_converter.js outside a comment or string, which is '
    + 'a call site for a file that is no longer in the tree:\n       '
    + depending.join('\n       '));

  /* Negative control, because the check above passes trivially if the stripper
     eats too much: `rules.js` MUST mention the file in raw text, and must NOT
     once stripped. Both halves asserted, so a stripper that started dropping
     code would make these two disagree instead of quietly certifying the tree. */
  const rules = fs.readFileSync(path.join(INSPECT, 'rules.js'), 'utf8');
  assert.ok(rules.includes('module4_converter'),
    'the NOT IN FORCE notes no longer name the retired file, so this scan is not being '
    + 'exercised by the one mention it is supposed to tolerate');
  assert.ok(!stripCode(rules).includes('module4_converter'),
    'stripCode left a string literal in place, so every note mentioning the file would read '
    + 'as a dependency and the check above could never pass for a reason that is not a bug');
});

check('the cutoff default is still the 13 the converter used, not the table\'s 14', () => {
  const rows = vm.runInContext('PARAM_REGISTRY', gasScope());
  const row = rows.filter((r) => r.key === 'AFTERNOON_CUTOFF_HOUR')[0];
  assert.ok(row, 'AFTERNOON_CUTOFF_HOUR is not in PARAM_REGISTRY');
  assert.strictEqual(String(row.def), '13:00',
    'the row default is ' + row.def + '. It is inert today, so this changes nothing now -- '
    + 'but a re-port of the gate would inherit it, and 14 is what the never-read '
    + 'COGNITIVE_VIABILITY_THRESHOLDS table says. Two answers to one question, and this '
    + 'assertion is here so the second one cannot be picked up by accident.');
  assert.strictEqual(vm.runInContext('resolveBoundaryParam("AFTERNOON_CUTOFF_HOUR", 13)', gasScope()),
    13, 'with nothing saved the cutoff must still resolve to the 13 the converter used');
});

/* ══════════════════════════════════════════════════════════════════════════ */

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
