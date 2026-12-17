/**
 * test_energy_roundtrip.js — the energy you set is the energy that schedules.
 *
 * THE DEFECT THIS PINS DOWN
 * ---------------------------------------------------------------------------
 * Energy was two values that never met. The app's buttons called `set_energy`,
 * which wrote the script property `FATIGUE_SCORE`; the only thing that read that
 * property was `get_cockpit_state`, for display. The scheduler's only source of
 * energy was `getFatigueScoreForDay`, which read the daily card — and it could
 * not read it, for two independent reasons:
 *
 *   1. IT FOUND THE CARD BY ITS TITLE EMOJI. It tested the title for
 *      /🔋|fatigue|📋/. The card's title leads with the day's STATE — 🟢 Healthy,
 *      🚨 Critical Runway, 🏖️ Day Off — so on those days the test failed, the
 *      loop body never ran, and the function returned null. Every caller writes
 *      `|| DEFAULT_FATIGUE`, so the answer was 3.
 *   2. WHERE IT DID MATCH, IT READ THE ZONE WRONG. It asked
 *      `_extractUserZoneText`, the LECTURE extractor, which splits on the
 *      14-character rule and returns parts[1]. The daily card is ruled at 28
 *      characters, so the split yields two empty strings — "" on every card.
 *      The title fallback could not cover the gap either: it looks for the
 *      `(N/5)` form, and none of the five titles module2 now emits has one.
 *
 * Measured before the fix: `set_energy({score:5})` left `getFatigueScoreForDay`
 * returning 3, and 3 is what sets the day's capacity (5.0h). Setting 1 gave the
 * same 5.0h day as setting 5, whose real capacity is 6.0h. The user's own words
 * are requirement 4 — "I never want to go back ever and change any value" — and
 * the app offered a control that changed nothing.
 *
 * WHAT IS ASSERTED
 * ---------------------------------------------------------------------------
 * The whole path, through the real code: press the app's button -> the card the
 * user reads is rewritten -> the engine's reader returns the new level -> the
 * capacity constant that governs the day moves. Any single link can be
 * "correct" on its own while the path is broken, which is exactly how this
 * survived: every file was internally consistent.
 */

const fs = require('fs');
const vm = require('vm');

let failures = 0;
function ok(label, cond, detail) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
}
function section(n) { console.log('\n' + n); }

/* ── Environment ─────────────────────────────────────────────────────────── */
const store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {} };
global.Session = { getScriptTimeZone: () => 'Europe/Stockholm' };
global.Utilities = {
  formatDate: (d, tz, fmt) => {
    const p = (n) => String(n).padStart(2, '0');
    if (fmt === 'HH:mm') return p(d.getHours()) + ':' + p(d.getMinutes());
    if (fmt === 'EEEE') return ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][d.getDay()];
    if (fmt === 'yyyy-MM-dd') return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    return d.toISOString();
  }
};
const NOW = new Date(2026, 9, 5, 8, 0, 0); // Mon 5 Oct 2026, 08:00 local
/* The app's own Clock honours SIMULATION_NOW_MS, so pin that rather than inject
   a Clock — a top-level `var Clock` in the sandbox would overwrite the injected
   one and silently revert the suite to the real wall clock. */
store['SIMULATION_NOW_MS'] = String(NOW.getTime());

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

const cal = new MockCalendar();
global.CalendarApp = { getDefaultCalendar: () => cal, getCalendarById: () => cal };
global.getActiveCalendar = () => cal;
global.ScriptApp = { getService: () => ({ getUrl: () => 'https://example.invalid/exec' }) };

/* ── Load the real modules into one shared scope ─────────────────────────── */
/* Apps Script runs every file in a single global scope. This defect lives in the
   seam between three files — assignment_state writes, rules reads, module2
   renders — so `require`-style isolation would hide it. */
const vm2 = require('vm');
const INSPECT = 'scratch_inspect';
const FILES = ['rules.js', 'assignment_state.js', 'module2_generator.js'];
const ctx = {
  console: { log: () => {}, warn: () => {}, error: () => {} },
  PropertiesService: global.PropertiesService, Logger: global.Logger,
  Utilities: global.Utilities, Session: global.Session, CalendarApp: global.CalendarApp,
  ScriptApp: global.ScriptApp,
  getActiveCalendar: global.getActiveCalendar,
  Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Error, Promise,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
};
vm2.createContext(ctx);
for (const f of FILES) {
  try {
    vm2.runInContext(fs.readFileSync(INSPECT + '/' + f, 'utf8'), ctx, { filename: f });
  } catch (e) {
    console.log(`  (could not load ${f}: ${e.message})`);
  }
}

section('0. The harness has what it needs to be meaningful');
const NEEDED = ['set_energy', 'getFatigueScoreForDay', 'getFatigueDailyCapHours',
                '_extractDailyCardUserZone', '_writeDailyCardEnergy', '_isDailyHudCard',
                'parseEnergyLevelFromZone', 'ensureDailyFatiguePlaceholders'];
const absent = NEEDED.filter(n => typeof ctx[n] !== 'function');
ok('every function on the path is loaded', absent.length === 0,
   absent.length ? 'missing: ' + absent.join(', ') : NEEDED.length + ' functions');
if (absent.length) { console.log('\nCannot continue.\n'); process.exit(1); }

const SEP28 = '─'.repeat(28);
const today = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate());
function hudCardFor(day) {
  const end = new Date(day.getTime() + 86400000);
  return cal.getEvents(day, end).filter(e =>
    e.isAllDayEvent() && (e.getDescription() || '').indexOf('SYSTEM:DAILY_HUD') !== -1
  )[0] || null;
}
function capacityLine(day) {
  const card = hudCardFor(day);
  if (!card) return null;
  const m = (card.getDescription() || '').match(/⚡ Capacity: ([^\n]+)/);
  return m ? m[1] : null;
}

/* ── 1. The card is found whatever state the day is in ───────────────────── */
section('1. The reader finds the card by its marker, not by its title emoji');
/* The old gate was /🔋|fatigue|📋/ against the title. Four of the five states
   module2 emits fail it, so the loop body never ran and the function returned
   null. This asserts the gate directly, per state, because "it works today"
   depends on which emoji today's branch happened to pick. */
const STATES = [
  ['🟢 Today: Healthy · On Track · Free Day',  'all clear'],
  ['🚨 Today: Critical Runway · Focused on X · Done by 17:00', 'deficit'],
  ['🏖️ Today: Day Off · Rest & Recharge',      'day off'],
  ['📋 Today: Tight Runway · Schedule Compacted · Done by 17:00', 'backlog'],
  ['📋 Today: On Track · Session Verification · Done by 17:00',   'reflections']
];
let recognisedElsewhere = 0;
for (const [title, label] of STATES) {
  const titleGate = /🔋/i.test(title) || /fatigue/i.test(title) || /📋/i.test(title);
  if (!titleGate) recognisedElsewhere++;
  const probe = { getTitle: () => title, getDescription: () => '<!-- SYSTEM:DAILY_HUD -->\nx' };
  ok(`a ${label} card is recognised`, ctx._isDailyHudCard(probe) === true);
}
ok('the old title test would have missed at least one state',
   recognisedElsewhere > 0,
   recognisedElsewhere + ' of ' + STATES.length + ' states fail the title test — this is why the marker is used');

/* ── 2. The baseline: nothing set means the default ──────────────────────── */
section('2. With no level chosen the day is the default');
try { ctx.ensureDailyFatiguePlaceholders(cal, 1); } catch (e) {
  console.log('  (generation threw: ' + e.message + ')');
}
const card0 = hudCardFor(today);
ok('a daily card exists to work with', card0 !== null, card0 ? JSON.stringify(card0.getTitle()) : 'none built');
if (!card0) { console.log('\nCannot continue without a card.\n'); process.exit(1); }
ok('an untouched day reads as the default',
   ctx.getFatigueScoreForDay(cal, today) === ctx.DEFAULT_FATIGUE,
   'score ' + ctx.getFatigueScoreForDay(cal, today) + ', default ' + ctx.DEFAULT_FATIGUE);
const cap0 = capacityLine(today);
ok('and the card says so', /5h max \(Normal Load\)/.test(cap0 || ''), JSON.stringify(cap0));

/* ── 3. Press the app's button: 5 ────────────────────────────────────────── */
section('3. Setting energy in the app reaches the scheduler');
const res5 = ctx.set_energy({ score: 5 });
ok('set_energy reports the card was updated', res5.cardUpdated === true,
   'cardUpdated: ' + res5.cardUpdated + (res5.message ? ' — ' + res5.message : ''));
ok('the engine\'s own reader now returns 5',
   ctx.getFatigueScoreForDay(cal, today) === 5,
   'getFatigueScoreForDay -> ' + ctx.getFatigueScoreForDay(cal, today) + ' (was ' + ctx.DEFAULT_FATIGUE + ' before the fix)');
ok('and the capacity constant that governs the day moved with it',
   ctx.getFatigueDailyCapHours(5) === 6.0 && ctx.getFatigueDailyCapHours(3) === 5.0,
   'cap at 5 = ' + ctx.getFatigueDailyCapHours(5) + 'h, at 3 = ' + ctx.getFatigueDailyCapHours(3) + 'h');
const cap5 = capacityLine(today);
ok('the card the user reads states the new capacity',
   /6h max \(Very High Load\)/.test(cap5 || ''),
   JSON.stringify(cap5) + ' (was ' + JSON.stringify(cap0) + ')');

/* Down as well as up — a one-directional fix would pass the check above. */
const res1 = ctx.set_energy({ score: 1 });
ok('setting 1 lowers it again', ctx.getFatigueScoreForDay(cal, today) === 1,
   'score ' + ctx.getFatigueScoreForDay(cal, today));
ok('and the card follows down', /2\.5h max \(Very Low Load\)/.test(capacityLine(today) || ''),
   JSON.stringify(capacityLine(today)));
ctx.set_energy({ score: 5 });

/* ── 4. The note the user typed is not collateral ────────────────────────── */
section('4. Changing energy does not delete what the user wrote');
const NOTE = 'slept badly, keep it light';
{
  const card = hudCardFor(today);
  const typed = (card.getDescription() || '').replace(/(✍️[^\n]*\n)/, '$1' + NOTE + '\n');
  ok('a note could be typed into the zone', typed !== card.getDescription());
  card.setDescription(typed);
}
ctx.set_energy({ score: 4 });
{
  const desc = (hudCardFor(today) || {}).getDescription ? hudCardFor(today).getDescription() : '';
  ok('the note survives the app changing the level', desc.indexOf(NOTE) !== -1,
     desc.indexOf(NOTE) !== -1 ? 'preserved' : 'the level write ate the note');
  ok('and the level changed anyway', ctx.getFatigueScoreForDay(cal, today) === 4,
     'score ' + ctx.getFatigueScoreForDay(cal, today));
}
/* And the reverse direction: the user edits the card in Calendar by hand. */
{
  const card = hudCardFor(today);
  card.setDescription((card.getDescription() || '').replace(/\b4\b/, '2'));
  ok('a level typed into the calendar card is read back',
     ctx.getFatigueScoreForDay(cal, today) === 2,
     'score ' + ctx.getFatigueScoreForDay(cal, today));
}

/* ── 5. A level set for today does not leak onto tomorrow ────────────────── */
section('5. "I am tired today" is not a statement about Thursday');
ctx.set_energy({ score: 1 });
const tomorrow = new Date(today.getTime() + 86400000);
ok('today carries the level', ctx.getFatigueScoreForDay(cal, today) === 1);
/* Generate a card for tomorrow too. Asserting against a day with NO card would
   prove nothing about leaking: `null` there just means "no card", and the leak
   this guards against needs a card to leak INTO. */
try { ctx.ensureDailyFatiguePlaceholders(cal, 3); } catch (e) {
  console.log('  (generation threw: ' + e.message + ')');
}
ok('tomorrow has its own card', hudCardFor(tomorrow) !== null,
   hudCardFor(tomorrow) ? JSON.stringify(hudCardFor(tomorrow).getTitle()) : 'none');
const tomorrowScore = ctx.getFatigueScoreForDay(cal, tomorrow);
ok('tomorrow does not inherit today\'s level', tomorrowScore !== 1,
   'tomorrow -> ' + tomorrowScore + ' (today is 1)');
ok('tomorrow is scheduled at the default',
   (tomorrowScore === null ? ctx.DEFAULT_FATIGUE : tomorrowScore) === ctx.DEFAULT_FATIGUE,
   'effective score ' + (tomorrowScore === null ? ctx.DEFAULT_FATIGUE : tomorrowScore));
/* And the reverse, which is the same bug seen from the other side: what the
   user sets for tomorrow must not be overwritten by today's value. */
ctx.set_energy({ score: 1 });
ok('today still reads 1 after tomorrow was generated',
   ctx.getFatigueScoreForDay(cal, today) === 1,
   'today -> ' + ctx.getFatigueScoreForDay(cal, today));

/* ── 6. The storage works before a card exists ───────────────────────────── */
section('6. Setting energy before the card is generated still holds');
{
  const fresh = new MockCalendar();
  global.CalendarApp.getDefaultCalendar = () => fresh;
  ctx.getActiveCalendar = () => fresh;
  const saved = ctx.set_energy({ score: 2 });
  ok('with no card, the reply says the card was not updated', saved.cardUpdated === false,
     'cardUpdated: ' + saved.cardUpdated);
  ok('but the level is not silently dropped', /stored/.test(saved.message || ''),
     JSON.stringify(saved.message));
  /* It must not have leaked onto a day it was not chosen for. */
  ok('and it does not apply to a different day',
     ctx.getFatigueScoreForDay(fresh, tomorrow) === null,
     'a card-less calendar returns null -> callers fall back to the default');
}

/* ── 7. A note is not a level ─────────────────────────────────────────────── */
section('7. A number inside a sentence is read as a sentence');
/* The card's box holds the level and the user's notes together, so the parse has
   to know where a level is allowed. A loose \b([1-5])\b — which is what the
   reader this replaces used, and what the zone was never reachable enough to
   expose — reads "slept 3 hours" as level 3 and re-plans the day around a
   sentence. These pin the accepted positions and, just as importantly, the
   refused ones. */
const LEVEL_CASES = [
  ['4',                                              4,    'a bare level'],
  ['4 - exhausted',                                  4,    'a level with a reason'],
  ['#4',                                             4,    'the legacy hash marker'],
  ['fatigue: 4',                                     4,    'the legacy fatigue prefix'],
  ['slept badly, keep it light\n4',                  4,    'a level under a note'],
  ['slept 3 hours',                                  null, 'a duration is not a level'],
  ['did 5 practice problems',                        null, 'a count is not a level'],
  ['nothing here',                                   null, 'no level at all'],
  ['',                                               null, 'an empty zone'],
];
for (const [zone, want, why] of LEVEL_CASES) {
  const got = ctx.parseEnergyLevelFromZone(zone);
  ok(`${why}: ${JSON.stringify(zone)}`,
     got === want,
     'got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want));
}

/* The parser and the writer must agree about where the level lives, or a write
   lands somewhere the read does not look — the exact class of defect this whole
   suite is about. Round-trip every shape through the writer and read it back. */
section('8. What the writer writes is what the reader reads');
function zoneOf(desc) { return ctx._extractDailyCardUserZone(desc); }
for (const start of ['', '4', '4 - exhausted', 'slept badly', 'slept badly\n4']) {
  const card = ['<!-- SYSTEM:DAILY_HUD -->', 'x', SEP28, '✍️ Adjust Energy Level (Type 1–5 below):',
                start, '', SEP28, '💡 Energy Levels: 1–2 Low | 3 Normal | 4–5 High'].join('\n');
  const written = ctx._writeDailyCardEnergy(card, 2);
  const readBack = ctx.parseEnergyLevelFromZone(zoneOf(written));
  ok(`writing 2 over ${JSON.stringify(start)} reads back as 2`,
     readBack === 2,
     'read ' + JSON.stringify(readBack) + ' from ' + JSON.stringify(zoneOf(written)));
}
/* And the note is still there afterwards in every one of those shapes. */
for (const start of ['slept badly', 'slept badly\n4']) {
  const card = ['<!-- SYSTEM:DAILY_HUD -->', 'x', SEP28, '✍️ Adjust Energy Level (Type 1–5 below):',
                start, '', SEP28, 'legend'].join('\n');
  const written = ctx._writeDailyCardEnergy(card, 2);
  ok(`the note survives writing over ${JSON.stringify(start)}`,
     zoneOf(written).indexOf('slept badly') !== -1,
     JSON.stringify(zoneOf(written)));
}

/* ── 9. This suite can fail ──────────────────────────────────────────────── */
section('9. This suite can actually fail (negative control)');
/* Reproduce the old reader's two failures against the CURRENT card, so that a
   regression to either one is visible rather than silent. */
const liveCard = hudCardFor(today);
const titleGate = /🔋/i.test(liveCard.getTitle()) || /fatigue/i.test(liveCard.getTitle()) || /📋/i.test(liveCard.getTitle());
ok('the title gate alone would not find this card today', titleGate === false,
   'title ' + JSON.stringify(liveCard.getTitle()));
ok('the lecture extractor still cannot read the daily card',
   ctx._extractUserZoneText(liveCard.getDescription() || '').indexOf('5') === -1 ||
   ctx._extractUserZoneText(liveCard.getDescription() || '') === '',
   'parts[1] of a 28-character-ruled card is empty — that is the bug, not a choice');
ok('the zone extractor can', ctx._extractDailyCardUserZone(liveCard.getDescription() || '').length > 0,
   JSON.stringify(ctx._extractDailyCardUserZone(liveCard.getDescription() || '')));
/* The loose match really would misread a note — asserted directly, so that
   "simplify the parser back to one \b[1-5]\b" fails loudly. */
ok('a loose number match would misread a note as a level',
   /(\b([1-5])\b)/.exec('slept 3 hours') !== null && ctx.parseEnergyLevelFromZone('slept 3 hours') === null,
   'the loose rule finds 3 in "slept 3 hours"; the parser refuses it');

console.log('\n' + '='.repeat(60));
if (failures > 0) { console.log(`${failures} FAILURE(S)\n`); process.exit(1); }
console.log('All energy round-trip checks passed.\n');
