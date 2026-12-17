/* ============================================================
   THE FIVE NUMBERS THAT CAP A DAY, EDITABLE FROM THE APP
   ============================================================
   The requirement:

     "The program I want to eliminate completely needing to go back into [Apps
      Script] and edit values. Reaching the time I sleep for, for example — I
      want to be able to do that in the app. I never want to go back ever and
      change any value."

   How much study a day may hold was five compiled-in numbers:

       FATIGUE_PROFILES = { 1: {... dailyCapHours: 2.5}, ... 5: {... 6.0} }

   Load-bearing, not decorative. `getAvailableDailyCapacityMin` ends
   `return Math.min(remainingCapFromFatigue, physicalFreeMin)`, so this is the
   binding constraint on a heavy day whenever the calendar is freer than the
   user's energy allows; module5b measures fatigue debt against level 3's 5.0;
   and Module 2 prints it to the user on the daily card as
   "⚡ Capacity: 5h max (Normal Load)". Editing it meant editing Apps Script.

   WHY THIS FILE HAS ITS OWN HARNESS, AND WHY IT REBUILDS ONE PER CHECK
   -------------------------------------------------------------------
   The first version of this feature copied the saved value into
   FATIGUE_PROFILES[level].dailyCapHours during the settings ingest, and this
   suite would have passed — because every check would have called
   getSystemPolicies() on the way in. Apps Script does not work that way: every
   execution starts with a new global scope, so the compiled literal is what a
   reader sees unless something in the SAME execution has ingested first. The
   settings screen ingests; the scheduler need not.

   So each check below builds a FRESH `vm` context from the file on disk, with
   SYSTEM_POLICIES already in the property store and nothing else run. That is
   the only shape that can tell "the value reaches the reader" apart from "the
   value reaches the reader if you ask twice". Measured before the fix, with
   4.5 saved at level 1: a cold context read 2.5.
   ============================================================ */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function section(n) { console.log('\n' + n); }

/* ── one property bag, reached from every context ───────────────────────── */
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
global.Utilities = { formatDate: (d) => new Date(d).toISOString().slice(0, 10) };
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };

/* The daily card is built by module2_generator, which is where the user READS
   the capacity — the second door onto this number, and the one that would have
   gone on printing the old value while the engine used the new one. */
class MockEvent {
  constructor(id, title, start, end, opts) {
    this.id = id; this.title = title; this.start = new Date(start); this.end = new Date(end);
    this.color = (opts && opts.color) || 'default';
    this.description = (opts && opts.description) || '';
    this.allDay = !!(opts && opts.allDay);
    this._deleted = false;
  }
  getId() { return this.id; }
  getTitle() { return this.title; }
  getStartTime() { return this.start; }
  getEndTime() { return this.end; }
  getColor() { return this.color; }
  setColor(c) { this.color = String(c); }
  getDescription() { return this.description; }
  setDescription(d) { this.description = String(d); }
  isAllDayEvent() { return this.allDay; }
  getLastUpdated() { return new Date(); }
  deleteEvent() { this._deleted = true; }
  removeAllReminders() { return this; }
  addReminder() { return this; }
  setAllDayDates() { return this; }
  setTime() { return this; }
  setTitle(t) { this.title = String(t); }
  setVisibility() { return this; }
}
class MockCalendar {
  constructor() { this.events = []; this._n = 0; }
  createEvent(title, start, end, opts) {
    const e = new MockEvent('ev' + (++this._n), title, start, end, opts);
    this.events.push(e); return e;
  }
  createAllDayEvent(title, date, opts) {
    const s = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const e = new MockEvent('ev' + (++this._n), title, s, s, Object.assign({ allDay: true }, opts || {}));
    this.events.push(e); return e;
  }
  getEvents(start, end) {
    const s = start ? new Date(start).getTime() : 0;
    const e = end ? new Date(end).getTime() : Infinity;
    return this.events.filter(x => !x._deleted && x.end.getTime() >= s && x.start.getTime() <= e);
  }
  getEventById(id) { return this.events.find(x => x.id === id && !x._deleted) || null; }
}

const NOW = new Date(2026, 8, 16, 8, 0, 0); // Wed 16 Sep 2026
const cal = new MockCalendar();
global.CalendarApp = { getDefaultCalendar: () => cal, getCalendarById: () => cal };
global.getActiveCalendar = () => cal;
global.ScriptApp = { getService: () => ({ getUrl: () => 'https://example.invalid/exec' }) };

/** A cold execution: real files, one shared scope, nothing run yet. */
function gasScope(files, opts) {
  const c = new MockCalendar();
  const props = (opts && opts.brokenStore)
    ? { getScriptProperties: () => { throw new Error('property store unavailable'); } }
    : global.PropertiesService;
  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    PropertiesService: props, Logger: global.Logger,
    Utilities: global.Utilities, Session: global.Session,
    CalendarApp: { getDefaultCalendar: () => c, getCalendarById: () => c },
    getActiveCalendar: () => c, ScriptApp: global.ScriptApp,
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
  };
  vm.createContext(ctx);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f });
  }
  ctx.__cal = c;
  return ctx;
}
/* The engine path lives in rules + assignment_state + module2 (the card).
   module6_triggers is added by the checks that press the app's own button. */
const CORE = ['rules.js', 'assignment_state.js', 'module2_generator.js'];

/** Exactly what the settings screen leaves behind: one stored key. */
function withStored(obj, files) {
  store = obj ? { SYSTEM_POLICIES: JSON.stringify(obj) } : {};
  return gasScope(files || CORE);
}
const caps = (ctx) => [1, 2, 3, 4, 5].map(i =>
  vm.runInContext(`getFatigueDailyCapHours(${i})`, ctx));

/* The card's own line, read from the calendar the engine built. */
function capacityLine(ctx, day) {
  const end = new Date(day.getTime() + 86400000);
  const card = ctx.__cal.getEvents(day, end).filter(e =>
    e.isAllDayEvent() && (e.getDescription() || '').indexOf('SYSTEM:DAILY_HUD') !== -1)[0];
  if (!card) return null;
  const m = (card.getDescription() || '').match(/⚡ Capacity: ([^\n]+)/);
  return m ? m[1] : null;
}

console.log('THE PER-ENERGY DAILY STUDY CAP\n');

/* ══════════════════════════════════════════════════════════════════════════ */
section('1. An untouched install caps the day exactly as it always did');

check('the five registry defaults are the five compiled literals', () => {
  const r = require(path.join(INSPECT, 'rules.js'));
  const shipped = { 1: 2.5, 2: 3.5, 3: 5.0, 4: 5.5, 5: 6.0 };
  const drift = [];
  for (const lvl of [1, 2, 3, 4, 5]) {
    const row = r.PARAM_REGISTRY.filter(x => x.fatigueLevel === lvl)[0];
    assert.ok(row, 'no registry row for energy level ' + lvl);
    if (row.def !== shipped[lvl]) drift.push(`${lvl}: registry ${row.def} vs shipped ${shipped[lvl]}`);
  }
  assert.deepStrictEqual(drift, [],
    'a registry default disagrees with the number the engine will fall back to: ' + drift.join(', '));
});

check('with nothing stored, the engine reads the shipped numbers', () => {
  const ctx = withStored(null);
  assert.deepStrictEqual(caps(ctx), [2.5, 3.5, 5, 5.5, 6],
    'the shipped defaults moved: ' + caps(ctx).join(', '));
});

check('and the debt baseline is still level 3 at 5.0h', () => {
  // module5b measures every other level against level 3. If a default changed,
  // the debt arithmetic changes for every user without anyone asking for it.
  const ctx = withStored(null);
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(3)', ctx), 5.0);
});

check('if the property store cannot be read, the shipped number still governs', () => {
  // A robustness guard, and worth being precise about what it does and does not
  // prove. It does NOT prove the fallback in getFatigueProfile is exercised:
  // getSystemPolicies catches its own read error and returns the merged
  // defaults, so the registry answers here and the compiled literal is never
  // consulted. Measured, that fallback is unreachable in the shipped design —
  // which is why section 1's first check (registry default === compiled
  // literal) is the one that matters, and why this one asserts the outcome a
  // user would care about rather than a path: an unreadable store caps the day
  // at the shipped numbers, not at nothing and not at NaN.
  const ctx = gasScope(CORE, { brokenStore: true });
  assert.deepStrictEqual(caps(ctx), [2.5, 3.5, 5, 5.5, 6],
    'with no readable settings the day was capped at ' + caps(ctx).join(', '));
  assert.strictEqual(vm.runInContext('isFatigueInfeasible(1, 2.0)', ctx), false,
    'the feasibility test must still compare against a real cap');
});

/* ══════════════════════════════════════════════════════════════════════════ */
section('2. A saved cap reaches the reader in a COLD execution');

/* This is the check the first implementation failed. Nothing is called before
   the read, because in Apps Script nothing has been. */
check('a saved 4.5h at level 1 is what the engine reads', () => {
  const ctx = withStored({ daily_cap_hours_1: 4.5 });
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(1)', ctx), 4.5,
    'a cold execution still read ' + vm.runInContext('getFatigueDailyCapHours(1)', ctx)
    + ' — the value only lands if something ingests first, and nothing does in a fresh run');
});

check('the levels the user did not touch are untouched', () => {
  const ctx = withStored({ daily_cap_hours_1: 4.5 });
  assert.deepStrictEqual(caps(ctx), [4.5, 3.5, 5, 5.5, 6],
    'saving one level moved another: ' + caps(ctx).join(', '));
});

check('the compiled table is not mutated — the shipped number survives as the fallback', () => {
  const ctx = withStored({ daily_cap_hours_1: 4.5 });
  // Read the cap FIRST. Asserting on the table before anything has resolved
  // would pass against an implementation that mutates it, because nothing has
  // asked yet — a check that cannot fail is not a check.
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(1)', ctx), 4.5,
    'precondition: the override should be in force for this check to mean anything');
  assert.strictEqual(vm.runInContext('FATIGUE_PROFILES[1].dailyCapHours', ctx), 2.5,
    'the override was written into the compiled table, so it is now the value a later '
    + 'reset would fall back TO — a number the user withdrew would outlive the withdrawal');
});

check('clearing the setting restores the shipped number', () => {
  const ctx = withStored({});
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(1)', ctx), 2.5);
});

check('a value below the cap is feasible and one above it is not', () => {
  // isFatigueInfeasible is the same accessor, so it has to move with it.
  const ctx = withStored({ daily_cap_hours_1: 4.5 });
  assert.strictEqual(vm.runInContext('isFatigueInfeasible(1, 4.0)', ctx), false,
    '4.0h was still called infeasible at a level whose cap the user raised to 4.5h');
  assert.strictEqual(vm.runInContext('isFatigueInfeasible(1, 5.0)', ctx), true,
    '5.0h must still be infeasible at 4.5h');
});

check('the daily card the user reads states the same number as the engine', () => {
  // The second door onto this value, and the one that speaks to the user. A fix
  // that moved only the accessor would leave the card printing the old figure.
  const ctx = withStored({ daily_cap_hours_1: 4.5 });
  assert.strictEqual(vm.runInContext('getFatigueProfile(1).dailyCapHours', ctx), 4.5,
    'the card reads profile.dailyCapHours, which is a different path from the accessor');
  assert.strictEqual(vm.runInContext('getFatigueProfile(1).blockMultiplier', ctx), 0.5,
    'resolving the cap must not disturb the rest of the profile');
  assert.strictEqual(vm.runInContext('getFatigueProfile(1).label', ctx), 'Very Low');
});

/* ══════════════════════════════════════════════════════════════════════════ */
section('3. The app\'s own door: handleSaveSystemSettings');

/* The store is written here rather than by hand, so this covers the write path
   the screen actually uses — a key the handler refuses would otherwise look
   like a value that "saved" and did nothing. */
check('saving through the handler is accepted, not ignored', () => {
  store = {};
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  const res = vm.runInContext(
    'JSON.stringify(handleSaveSystemSettings({policies:{daily_cap_hours_2: 4.25}}))', ctx);
  const parsed = JSON.parse(res);
  assert.strictEqual(parsed.status, 'success', 'the save was refused: ' + parsed.message);
  assert.deepStrictEqual(parsed.ignoredKeys, [],
    'the handler accepted it and then dropped it: ' + parsed.ignoredKeys);
  assert.deepStrictEqual(parsed.savedKeys, ['daily_cap_hours_2'],
    'saved keys were ' + JSON.stringify(parsed.savedKeys));
});

check('after that save, a NEW cold execution reads 4.25 at level 2', () => {
  // The round trip that matters: write, then start over the way Apps Script
  // does, and ask again.
  assert.ok(store['SYSTEM_POLICIES'] && store['SYSTEM_POLICIES'].indexOf('daily_cap_hours_2') !== -1,
    'the handler reported success without writing the property');
  const cold = withStored(JSON.parse(store['SYSTEM_POLICIES']));
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(2)', cold), 4.25,
    'the saved value did not survive into a fresh execution');
});

check('and the SAME execution sees it too — the cache is invalidated, not stale', () => {
  // The settings screen saves and re-renders without a new execution. Since
  // getSystemPolicies now caches the bag the cap is resolved from, a save that
  // did not invalidate that cache would leave the screen echoing the new number
  // while the engine still planned on the old one.
  store = {};
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  const before = vm.runInContext('getFatigueDailyCapHours(2)', ctx);
  assert.strictEqual(before, 3.5, 'precondition: the shipped cap should be 3.5h');
  vm.runInContext('handleSaveSystemSettings({policies:{daily_cap_hours_2: 4.25}})', ctx);
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(2)', ctx), 4.25,
    'the save did not invalidate the policy cache, so the engine kept the old cap');
  assert.strictEqual(vm.runInContext('getSystemPolicies().FATIGUE_CAP_HOURS_2', ctx), 4.25,
    'the bag the screen reports and the cap the engine uses disagree');
});

/* ══════════════════════════════════════════════════════════════════════════ */
section('4. A value the engine could not use is refused, with a reason');

check('a cap outside the declared range is rejected', () => {
  store = {};
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  const parsed = JSON.parse(vm.runInContext(
    'JSON.stringify(handleSaveSystemSettings({policies:{daily_cap_hours_1: 99}}))', ctx));
  assert.strictEqual(parsed.status, 'error', '99 hours of study a day was accepted');
  assert.ok(/between/.test(parsed.message), 'the reason must name the range: ' + parsed.message);
  assert.strictEqual(parsed.saved, false);
});

check('zero is refused — a cap of nothing is a broken day, not a choice', () => {
  store = {};
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  const parsed = JSON.parse(vm.runInContext(
    'JSON.stringify(handleSaveSystemSettings({policies:{daily_cap_hours_3: 0}}))', ctx));
  assert.strictEqual(parsed.status, 'error', 'a zero cap was stored, which caps the day at nothing');
  assert.ok(/zero/i.test(parsed.message), 'the reason should say why zero is not allowed: ' + parsed.message);
});

check('an unparseable value is refused rather than becoming NaN', () => {
  store = {};
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  const parsed = JSON.parse(vm.runInContext(
    'JSON.stringify(handleSaveSystemSettings({policies:{daily_cap_hours_1: "lots"}}))', ctx));
  assert.strictEqual(parsed.status, 'error');
  assert.ok(/number/.test(parsed.message), parsed.message);
});

check('a refusal leaves the previously stored value alone', () => {
  store = { SYSTEM_POLICIES: JSON.stringify({ daily_cap_hours_1: 4.5 }) };
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  vm.runInContext('handleSaveSystemSettings({policies:{daily_cap_hours_1: 99}})', ctx);
  const after = JSON.parse(store['SYSTEM_POLICIES']);
  assert.strictEqual(after.daily_cap_hours_1, 4.5,
    'a rejected write changed the value it rejected');
});

/* ══════════════════════════════════════════════════════════════════════════ */
section('5. Reset puts the shipped number back');

check('resetting level 4 restores 5.5h and leaves the others alone', () => {
  store = { SYSTEM_POLICIES: JSON.stringify({ daily_cap_hours_1: 4.5, daily_cap_hours_4: 9.0 }) };
  const ctx = gasScope(CORE.concat(['module6_triggers.js']));
  const parsed = JSON.parse(vm.runInContext(
    'JSON.stringify(handleSaveSystemSettings({policies:{}, reset:["daily_cap_hours_4"]}))', ctx));
  assert.strictEqual(parsed.status, 'success', parsed.message);
  assert.deepStrictEqual(parsed.resetKeys, ['daily_cap_hours_4']);

  const cold = withStored(JSON.parse(store['SYSTEM_POLICIES']));
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(4)', cold), 5.5,
    'the reset did not return level 4 to the shipped 5.5h');
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(1)', cold), 4.5,
    'resetting one level wiped another');
});

/* ══════════════════════════════════════════════════════════════════════════ */
section('6. The other direction: a lower cap really does shorten the day');

check('a lowered cap is what the capacity calculation answers to', () => {
  // Same accessor, but proving the value is not merely readable — it is the
  // term the day is min()'d against. Level 3 is used because the default is the
  // one every existing plan was built on, so lowering it is the visible test.
  const ctx = withStored({ daily_cap_hours_3: 1.0 });
  assert.strictEqual(vm.runInContext('getFatigueDailyCapHours(3)', ctx), 1.0);
  assert.strictEqual(vm.runInContext('isFatigueInfeasible(3, 2.0)', ctx), true,
    '2.0h of study was still feasible at a 1.0h cap');
});

console.log(`\n${passed}/${passed + failed} assertions passed`);
if (failed) process.exit(1);
