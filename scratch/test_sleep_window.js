/* ============================================================
   THE SLEEP WINDOW THE USER SET
   ============================================================
   The requirement:

     "The program I want to eliminate completely needing to go back into [Apps
      Script] and edit values. Reaching the time I sleep for, for example — I
      want to be able to do that in the app. I never want to go back ever and
      change any value."

   The app does let you set it. Settings carries a "boundaries" group with
   "Sleep starts" and "Wake up" as time controls, both generated from
   PARAM_REGISTRY, both resolved into SLEEP_START_HOUR/MIN and
   SLEEP_END_HOUR/MIN, and the scheduler reads those.

   One placer did not. `findBestFreeSlot` — the function every near-term path
   uses to decide where a block lands (pre-reads, reviews, deep work, catch-up)
   — read the constants `SLEEP_START_HOUR` and `SLEEP_END_HOUR`: 23 and 7, whole
   hours, literals in the source. So setting your bed time to 22:00 moved the
   number the plan reported and left this function booking slots until 23:00,
   inside the window the setting exists to protect. Setting it to 01:00 refused
   everything after 23:00 rather than allowing it.

   It is the same concept in two tiers with the app writing the tier that is
   ignored, and it sits under the one invariant treated as sacred. It had no
   test, which is why it survived.

   The assertions below pin the setting, not the constants: change the setting,
   and every placer has to move with it.
   ============================================================ */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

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
/* `newBlob` is not decoration: `checkPropertySize` measures every stored value
   through it, so a `Utilities` that can only format dates cannot save a
   setting. */
global.Utilities = {
  formatDate: (d) => new Date(d).toISOString().slice(0, 10),
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
};
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };
global.Clock = { now: () => new Date('2026-10-05T07:00:00Z'), getState: () => ({}), isSimulation: () => false };
global.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
global.CacheService = { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) };

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');
const rules = require(path.join(INSPECT, 'rules.js'));
const engine = require(path.join(INSPECT, 'scheduling_engine.js'));
const state = require(path.join(INSPECT, 'assignment_state.js'));
const slots = require(path.join(INSPECT, 'slots.js'));
Object.assign(globalThis, rules, engine, state, slots);

const CAL = { getEvents: () => [] };
global.CalendarApp = { getDefaultCalendar: () => CAL };
global.getActiveCalendar = () => CAL;

/* The settings door, so this suite can write the window the way the app does.
   Required after the calendar globals exist, because the module reads them at
   load. */
const triggers = require(path.join(INSPECT, 'module6_triggers.js'));

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}

/* ── THE WINDOW IS SET THROUGH THE DOOR, NOT WRITTEN INTO THE STORE ────────
   This helper used to be

     store['SYSTEM_POLICIES'] = JSON.stringify({sleep_start: start, sleep_end: end});

   which is a *guess at the storage shape*, and it is the right guess: measured
   on 2026-09-16, `apiCall('save_system_settings', {policies:{sleep_start:
   '22:00', sleep_end:'06:00'}})` answers `savedKeys:['sleep_start',
   'sleep_end']` and leaves the store byte-identical to the line above. But a
   suite that hand-writes the property would have gone on passing if the door
   had started refusing the key, renaming it, or storing a different shape —
   the test would have been measuring its own assumption while the requirement
   ("I want to be able to do that in the app") was broken in the app. So the
   door is the writer here, and its answer is asserted.

   The store name is not spelled here either: it is READ out of the registry,
   because that is the string the settings screen actually sends
   (`renderPolicyField` does `const key = p.store`). If a row's `store` is
   renamed, this helper and the client cannot drift apart in silence. */
function sleepStoreKey(key) {
  const view = rules.buildParamRegistryView({}, {});
  const boundaries = (view.groups || []).filter((g) => g.id === 'boundaries')[0];
  assert.ok(boundaries, 'the boundaries group is gone, so the sleep window has no control');
  const row = boundaries.params.filter((p) => p.key === key)[0];
  assert.ok(row, 'no ' + key + ' row in the boundaries group');
  return row.store;
}

function setSleep(start, end) {
  const startKey = sleepStoreKey('SLEEP_START');
  const endKey = sleepStoreKey('SLEEP_END');
  const policies = {};
  policies[startKey] = start;
  policies[endKey] = end;
  const res = triggers.apiCall('save_system_settings', { policies: policies });
  assert.strictEqual(res.status, 'success',
    'the settings door refused the sleep window: ' + JSON.stringify(res));
  assert.ok(res.savedKeys.indexOf(startKey) !== -1 && res.savedKeys.indexOf(endKey) !== -1,
    'the door did not save the sleep window: ' + JSON.stringify(res));
  rules.invalidatePolicyCache();
}

const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/** Does a block fall inside a window that may or may not cross midnight? */
function insideWindow(startMin, endMin, winStart, winEnd) {
  if (winStart > winEnd) return startMin < winEnd || endMin > winStart;
  return startMin < winEnd && endMin > winStart;
}

/** Place a block and report where it landed, or that it refused. */
function place(desired, durationMin) {
  const [h, m] = desired.split(':').map(Number);
  const got = slots.findBestFreeSlot(CAL, new Date(2026, 9, 7, h, m, 0), durationMin || 50, {});
  if (!got) return null;
  const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  return { start: hhmm(got), end: hhmm(new Date(got.getTime() + (durationMin || 50) * 60000)) };
}

console.log('THE SLEEP WINDOW\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. The window is a setting, and the screen offers it');

check('the settings screen exposes a bed time and a wake time', () => {
  const view = rules.buildParamRegistryView({}, {});
  const boundaries = (view.groups || []).filter((g) => g.id === 'boundaries')[0];
  assert.ok(boundaries, 'the boundaries group is gone from the settings screen');
  const keys = boundaries.params.map((p) => p.key);
  assert.ok(keys.indexOf('SLEEP_START') !== -1, 'no "Sleep starts" control');
  assert.ok(keys.indexOf('SLEEP_END') !== -1, 'no "Wake up" control');
  const start = boundaries.params.filter((p) => p.key === 'SLEEP_START')[0];
  assert.strictEqual(start.control, 'time',
    'the bed time is not a time control, so it cannot be edited as one: ' + start.control);
  assert.strictEqual(start.current, '23:20', 'the default bed time is not 23:20: ' + start.current);
});

check('changing the setting changes what the app resolves', () => {
  setSleep('22:00', '06:00');
  const p = rules.getSystemPolicies();
  assert.strictEqual(p.SLEEP_START_HOUR, 22, 'the bed time did not reach the policy');
  assert.strictEqual(p.SLEEP_START_MIN, 0);
  assert.strictEqual(p.SLEEP_END_HOUR, 6, 'the wake time did not reach the policy');
  setSleep('23:20', '07:20');
  assert.strictEqual(rules.getSystemPolicies().SLEEP_START_MIN, 20,
    'the minutes of the bed time are dropped');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. Where a block lands follows the setting');

check('an earlier bed time pushes blocks out of the night', () => {
  setSleep('22:00', '06:00');
  const got = place('22:10');
  assert.ok(got, 'no slot at all was found, so this proves nothing');
  const s = toMin(got.start), e = toMin(got.end);
  assert.ok(!insideWindow(s, e, toMin('22:00'), toMin('06:00')),
    'a block was placed at ' + got.start + '-' + got.end + ', inside the 22:00-06:00 window '
    + 'the user set in the app');
});

check('a block wanted deep in the night still lands in the waking day', () => {
  setSleep('22:00', '06:00');
  const got = place('23:30');
  const s = toMin(got.start), e = toMin(got.end);
  assert.ok(!insideWindow(s, e, toMin('22:00'), toMin('06:00')),
    'a block was placed at ' + got.start + '-' + got.end + ' while the sleep window is 22:00-06:00');
});

check('a waking day that does not cross midnight is handled as one', () => {
  // Someone who sleeps 01:00-08:00 is awake late. The window does not cross
  // midnight here, so it is a single asleep interval rather than two, and late
  // evening is theirs to use. An implementation that assumes the ordinary night
  // refuses this block and quietly moves the work to the afternoon.
  setSleep('01:00', '08:00');
  const got = place('23:30');
  assert.ok(got, 'no slot found');
  const s = toMin(got.start), e = toMin(got.end);
  assert.ok(!insideWindow(s, e, toMin('01:00'), toMin('08:00')),
    'a block landed inside the 01:00-08:00 sleep window');
  assert.ok(s >= toMin('21:00'),
    'a 23:30 request was pushed back to ' + got.start + '. With sleep starting at 01:00, '
    + 'the late evening is awake time and a block belongs there.');

  // The other side of the same window: after 08:00 is awake, before 01:00 is not.
  const morning = place('08:30');
  assert.ok(morning, 'no morning slot found');
  assert.ok(toMin(morning.start) >= toMin('08:00'),
    'a block was placed at ' + morning.start + ', before the 08:00 wake time');
});

/* THE WIND-DOWN IS PART OF THE WINDOW (verified 2026-09-25, B-08). These two checks were red because they predate
   WIND_DOWN_BUFFER_MIN (default 60, a user setting in the boundaries group): _isInSleepWindow folds it into the
   window's start, so with bed at 23:20 the last block ends at 22:20. The bed-time MINUTES are used: measured, with
   the wind-down at 0 the window opens at exactly 23:20 (23:19 awake, 23:20 asleep), and at 30 it opens at 22:50.
   So each check now states the wind-down it assumes, and a third pins the default. */
function setWindDown(min) {
  const res = triggers.apiCall('save_system_settings', { policies: { [sleepStoreKey('WIND_DOWN_BUFFER_MIN')]: min } });
  assert.strictEqual(res.status, 'success', 'the settings door refused the wind-down: ' + JSON.stringify(res));
  rules.invalidatePolicyCache();
}

check('with no wind-down, a block may end exactly at the bed time, and not a minute past', () => {
  setSleep('23:20', '07:20');
  setWindDown(0);
  const got = place('22:30');
  assert.strictEqual(got.end, '23:20',
    'the last usable slot of the day should end at the bed time, got ' + got.start + '-' + got.end);
});

check('the minutes of the bed time are used, not rounded to the hour', () => {
  // The default is 23:20. Rounding it to 23:00 loses twenty minutes of usable
  // evening every single day, which is what the constant read did.
  setSleep('23:20', '07:20');
  setWindDown(0);
  const got = place('23:00');
  assert.ok(toMin(got.end) > toMin('23:00'),
    'a 23:00 request was placed at ' + got.start + '-' + got.end + ', so the twenty minutes '
    + 'between 23:00 and the 23:20 bed time are unreachable');
  assert.strictEqual(got.end, '23:20', 'got ' + got.end);
});

check('with the default 60-minute wind-down, the last block ends an hour before bed', () => {
  setSleep('23:20', '07:20');
  setWindDown(60);
  const got = place('22:30');
  assert.strictEqual(got.end, '22:20', 'got ' + got.start + '-' + got.end);
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. One window, not two');

check('nothing decides the night from the source constants any more', () => {
  // The defect was two readers of one concept. Wherever a placer asks what time
  // the night starts, it has to be asking the policy.
  const slotsSrc = fs.readFileSync(path.join(INSPECT, 'slots.js'), 'utf8');
  const body = slotsSrc.slice(slotsSrc.indexOf('function findBestFreeSlot'));
  assert.ok(!/typeof SLEEP_START_HOUR !== 'undefined'/.test(body),
    'the placer is reading the source constants again instead of the setting');
  assert.ok(/getSystemPolicies\(\)/.test(body),
    'the placer does not consult the resolved policy at all');
});

check('the placer and the scheduler agree on the window', () => {
  // Two readers is only a defect when they disagree. This is the assertion that
  // would have caught the original bug: both must answer the same thing for the
  // same setting.
  setSleep('22:00', '06:00');
  const p = rules.getSystemPolicies();
  const policyStart = p.SLEEP_START_HOUR * 60 + p.SLEEP_START_MIN;
  const got = place('21:30');
  assert.ok(got, 'no slot found');
  assert.ok(toMin(got.end) <= policyStart,
    'the scheduler protects the night from ' + (policyStart / 60) + ':00 but a block was placed '
    + 'ending at ' + got.end);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
