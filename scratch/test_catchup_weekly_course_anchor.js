/* A catch-up deadline must be the course's next lecture -- even when that
   lecture is a week away.

   MEASURED DEFECT (fixed in this commit). `findNextLectureStartMs` searched for
   the next meeting over `NEAR_TERM_DAYS` = 3 days, and `debtTasksForEngine` then
   clamped the deadline to the same window:

       var dueAtMs = Math.min(nextLectureMs, windowEndMs)

   For a course that meets weekly the two windows are different lengths. Miss
   Monday's lecture and the next is seven days out; a three-day scan returns
   null, the deadline falls back to `nowMs + 3 days`, and the task is paced
   against a week of runway compressed into three -- which is where the engine's
   false capacity deficits for weekly courses come from. The advisor named this
   as Finding 3.1.

   WHY IT WAS WRITTEN THAT WAY, AND WHY THAT WAS WRONG. The scan stopped where
   the near-term recovery window stops, on the reasoning that a lecture beyond it
   "cannot be prepared for from inside it". But `near_term_days` is labelled
   "Near-term recovery window" and is a PACING setting -- how far ahead the
   student wants to work on debt. When the timetable next meets is a property of
   the timetable. One key was answering both questions.

   THE CLAIMS BELOW, and what each one would look like if the fix were reverted
   or if it had been done by simply widening the fallback:

     1. a weekly course's deadline is its next lecture, seven days out -- the
        direct assertion, red on the tree before the fix;
     2. a course with NO lecture ahead still falls back to the recovery window.
        This is the case the fallback was written for and it must not have moved;
     3. the search window is the PLANNING HORIZON, not the recovery window: set
        `planning_horizon` below the lecture's distance and the anchor is not
        found, while setting `near_term_days` to 1 leaves it untouched. Without
        this pair, claim 1 would also pass against a tree that simply ignores
        both settings;
     4. the fallback still tracks the recovery window, so claim 3 is about the
        scan and not about the setting having stopped being read at all;
     5. the earliest upcoming lecture wins, not the last one scanned.
*/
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

/* Wed 16 Sep 2026, 09:00. A weekly Matris lecture is a full seven days out, so
   the old three-day scan could not reach it and the old clamp could not hold it. */
const NOW = new Date(2026, 8, 16, 9, 0, 0);
const DAY = 86400000;

const FILES = ['rules.js', 'course_matcher.js', 'slots.js', 'module4_whitespace.js',
               'module4_capacity.js', 'assignment_state.js', 'module5b_debt.js',
               'scheduling_engine.js', 'placement.js'];

function ev(title, s, e, desc) {
  return {
    getId: () => 'fx_' + title + '_' + s.getTime(),
    getTitle: () => title, getStartTime: () => s, getEndTime: () => e,
    getDescription: () => desc || '', getLocation: () => '',
    isAllDayEvent: () => false,
    setColor: () => {}, setTitle: () => {}, setDescription: () => {},
    setLocation: () => {}, deleteEvent: () => {}
  };
}

function lecture(dayOffset, hour, title, desc) {
  const s = new Date(NOW.getTime() + dayOffset * DAY);
  s.setHours(hour, 0, 0, 0);
  const e = new Date(s.getTime() + 2 * 3600000);
  return ev(title || 'Föreläsning Matris', s, e, desc);
}

/**
 * The dueAtMs `debtTasksForEngine` states for one course, with the given settings.
 *
 * `resolveBoundaryParam` is replaced rather than fed through storage, and that is
 * deliberate: the real one reads `getSystemPolicies()`, which is covered by
 * `test_param_cascade.js`. What is in question HERE is which KEY this function
 * asks for -- `NEAR_TERM_DAYS` or `PLANNING_HORIZON_DAYS` -- so the seam to
 * interrupt is the ask, not the storage beneath it. Keys are the registry keys
 * (`NEAR_TERM_DAYS`), not the store names (`near_term_days`), because the
 * registry key is the argument the code passes.
 */
function dueAt(fixture, settings) {
  store = {};
  /* THE COURSE UNDER TEST HAS TO BE CONFIGURED, BECAUSE THAT IS WHAT THE ANCHOR
     READS. This suite resolves `Matris` out of a lecture's title and body, and
     the bank it resolves against is derived from what the user has configured.
     It used to hold the developer's own course names as literals, so this
     fixture could name `Matris` and be recognised with nothing set up -- the
     name was in the code. With the literals gone, an unconfigured course is
     correctly unrecognised, the lecture does not resolve, and the deadline falls
     back to the recovery window. A feed is seeded here for the same reason a
     user adds one: without it there is no such course for a lecture to belong
     to, and every section below is asking about a course that does not exist. */
  store['CUSTOM_TIMEEDIT_FEEDS'] = JSON.stringify({ Matris: 'https://example.invalid/matris.ics' });
  store['COURSE_REGISTRY'] = JSON.stringify({ Matris: { code: 'Matris', name: 'Matris' } });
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
  const cal = {
    getEvents: (s, e) => fixture.filter(x => x.getStartTime() < e && x.getEndTime() > s),
    getEventById: () => null
  };
  ctx.__now = NOW;
  ctx.__cal = cal;
  ctx.__settings = Object.assign({}, settings || {});
  vm.runInContext([
    '_getDebtNow = function(){ return __now; };',
    '_getDebtCalendar = function(){ return __cal; };',
    'getSessionMap = function(){ return {}; };',
    "debtPriorityEntries = function(){ return [{ course: 'Matris', rank: 1, totalMin: 600 }]; };",
    /* Answers the key it is ASKED for, so a wrong key name shows up as the
       fallback being taken -- which is exactly what the settings below detect. */
    'resolveBoundaryParam = function(key, fallback){',
    '  var v = __settings[key];',
    '  return (v === undefined) ? fallback : Number(v);',
    '};'
  ].join('\n'), ctx);

  const out = vm.runInContext('debtTasksForEngine({})', ctx);
  return out.length ? out[0] : null;
}

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); console.log('ok   ' + name); passed++; }
  catch (e) { console.log('FAIL ' + name + '  -- ' + e.message); failed++; }
}

const WEEKLY = lecture(7, 10);          // Wed 23 Sep, 7 days out
const TOMORROW = lecture(1, 10);        // Thu 17 Sep
const NO_LECTURE = [ev('Laboration Annat',
                       new Date(NOW.getTime() + 1 * DAY), new Date(NOW.getTime() + 1 * DAY + 3600000))];
const LATER = lecture(8, 10);

// ── 1. the defect ──────────────────────────────────────────────────────────
check('a weekly course is due at its next lecture, seven days out', () => {
  const t = dueAt([WEEKLY]);
  assert.ok(t, 'no debt task was stated at all, so this would pass for the wrong reason');
  assert.strictEqual(t.dueAtMs, WEEKLY.getStartTime().getTime(),
    'the deadline is not the lecture. It is ' + new Date(t.dueAtMs).toLocaleString()
    + '; the lecture is ' + WEEKLY.getStartTime().toLocaleString());
});

check('and it is not the three-day recovery window', () => {
  const t = dueAt([WEEKLY]);
  const windowEnd = NOW.getTime() + 3 * DAY;
  assert.notStrictEqual(t.dueAtMs, windowEnd,
    'the deadline is the recovery window end, so a week of runway is being paced as three days');
  assert.ok(t.dueAtMs > windowEnd,
    'the deadline must be LATER than the clipped window, not earlier');
});

// ── 2. the fallback is unchanged ───────────────────────────────────────────
check('a course with no lecture ahead still falls back to the recovery window', () => {
  const t = dueAt([NO_LECTURE]);
  assert.ok(t, 'no debt task stated');
  assert.strictEqual(t.dueAtMs, NOW.getTime() + 3 * DAY,
    'the fallback moved: expected the 3-day window end, got '
    + new Date(t.dueAtMs).toLocaleString());
});

// ── 3. which setting governs the scan ──────────────────────────────────────
check('the search window is the planning horizon, not the recovery window', () => {
  const withHorizon5 = dueAt([WEEKLY], { PLANNING_HORIZON_DAYS: 5 });
  assert.strictEqual(withHorizon5.dueAtMs, NOW.getTime() + 3 * DAY,
    'a five-day planning horizon did not bound the scan: the seven-day lecture was '
    + 'still found, so the scan is not reading the planning horizon');

  const withNearTerm1 = dueAt([WEEKLY], { NEAR_TERM_DAYS: 1 });
  assert.strictEqual(withNearTerm1.dueAtMs, WEEKLY.getStartTime().getTime(),
    'the recovery window still bounds the lecture scan -- the two questions are '
    + 'still being answered by one setting');
});

// ── 4. the fallback still tracks the recovery window ───────────────────────
check('the fallback still tracks the recovery window', () => {
  const t = dueAt([NO_LECTURE], { NEAR_TERM_DAYS: 1 });
  assert.strictEqual(t.dueAtMs, NOW.getTime() + 1 * DAY,
    'the fallback stopped reading near_term_days, so claim 3 is passing because '
    + 'the setting is not read at all rather than because the scan moved');
});

// ── 5. the earliest lecture wins ───────────────────────────────────────────
check('the deadline is the earliest upcoming lecture', () => {
  const t = dueAt([WEEKLY, LATER]);
  assert.strictEqual(t.dueAtMs, WEEKLY.getStartTime().getTime(),
    'the later lecture was used: ' + new Date(t.dueAtMs).toLocaleString());
});

check('a lecture in another course does not bound this one', () => {
  const t = dueAt([lecture(2, 10, 'Föreläsning Annat')]);
  assert.strictEqual(t.dueAtMs, NOW.getTime() + 3 * DAY,
    'Matris debt was anchored to an Annat lecture');
});

// ── 6. the course is read the way every other door reads it ────────────────
/* Which course a lecture belongs to is `resolveCourseFromRawText(title, desc)`
   — it reads BOTH, and so does the seed fallback under it. The canvas door that
   ingests a lecture passes the body; this scan passed ''. A lecture the one door
   filed under Matris was filed under General here, so the scan skipped its own
   timetable and the deadline fell back to the recovery window.

   Every fixture above carries its course in the TITLE, which is why nothing
   noticed. These two do not. */
check('a lecture whose course is named only in its body still anchors the deadline',
      () => {
  const bare = lecture(7, 10, 'Föreläsning 3', 'Kurs: Matris');
  const t = dueAt([bare]);
  assert.ok(t, 'no debt task was stated at all, so this would pass for the wrong reason');
  assert.strictEqual(t.dueAtMs, bare.getStartTime().getTime(),
    'the body was not read, so the lecture did not resolve to Matris and the deadline fell '
    + 'back to ' + new Date(t.dueAtMs).toLocaleString()
    + '; the lecture is ' + bare.getStartTime().toLocaleString());
});

check('and a body naming another course does not turn it into a Matris lecture', () => {
  /* The falsifier. Without it the check above would also pass on a resolver that
     answered 'Matris' to anything, which is the vacuity that makes a
     must-pass row worthless. */
  const t = dueAt([lecture(7, 10, 'Föreläsning 3', 'Kurs: Annat')]);
  assert.ok(t, 'no debt task was stated at all');
  assert.strictEqual(t.dueAtMs, NOW.getTime() + 3 * DAY,
    'a body about another course bounded the Matris deadline at '
    + new Date(t.dueAtMs).toLocaleString());
});

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
