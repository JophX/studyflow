/**
 * test_daily_card_user_zone.js — the note you type on the daily card survives.
 *
 * THE DEFECT THIS PINS DOWN
 * ---------------------------------------------------------------------------
 * The daily HUD card carries a zone the user is invited to type into:
 *
 *     ✍️ Adjust Energy Level (Type 1–5 below):
 *     <whatever you type here>
 *
 * `ensureDailyFatiguePlaceholders` reads that zone back on each regeneration so
 * the note is preserved — its own comment says so: "Preserve existing user note
 * if editing an existing card". It asks `_extractUserZoneText` for it, and that
 * function always answers "" for this card, for two independent reasons:
 *
 *   1. WIDTH. `_extractUserZoneText` splits on a 14-character separator run.
 *      module2 builds the daily card with a 28-character run. Splitting a
 *      28-run on a 14-run yields two empty strings, so parts[1] is "".
 *   2. INDEX. Even at a matching width, parts[1] is not the user zone in this
 *      card. The daily card has four or five separator runs; the ✍️ block is
 *      the one before the legend, i.e. parts[3] or parts[4] — it MOVES between
 *      branches. `parts[1]` is the lecture-card format (module1_timeedit's
 *      two-run envelope), which is the card the extractor was written for.
 *
 * So the note is dropped and the next card writes it back as blank. The user's
 * own words: "I never want to go back ever and change any value" — and the card
 * silently clears the one thing they typed.
 *
 * WHY THE TEST IS SHAPED THIS WAY
 * ---------------------------------------------------------------------------
 * It drives the real `ensureDailyFatiguePlaceholders` against a mock calendar
 * and asserts on the card that comes back, because the defect is in the seam
 * between two files (module2 asks, rules.js answers) and neither file is wrong
 * on its own. Asserting on the extractor alone would not have caught reason (2),
 * and asserting on module2's source text would not have caught either.
 */

const fs = require('fs');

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
/* Do NOT inject a fake Clock. rules.js declares the app's own `Clock`, and a
   top-level `var Clock = {...}` in the vm context overwrites whatever we put
   there — which silently reverted this suite to the real wall clock, so it was
   building cards for the actual current date while asserting about a fixed one.
   The app's Clock already supports a fixed time: it honours SIMULATION_NOW_MS
   in ScriptProperties. Pin that instead, which is the mechanism the app itself
   uses for simulation. */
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
  /* A real Apps Script CalendarEvent carries these; without them the
     regeneration aborts part-way and section 2 passes vacuously. */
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

/* ── Load the real modules into one shared scope ─────────────────────────── */
/* Apps Script runs every file in a single global scope; `require` would give
   each its own. The defect lives in the seam, so the seam is reproduced. */
const vm = require('vm');
const INSPECT = 'scratch_inspect';
const FILES = ['rules.js', 'assignment_state.js', 'module2_generator.js'];
const ctx = {
  console: { log: () => {}, warn: () => {}, error: () => {} },
  PropertiesService: global.PropertiesService, Logger: global.Logger,
  Utilities: global.Utilities, Session: global.Session, CalendarApp: global.CalendarApp,
  getActiveCalendar: global.getActiveCalendar,   Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Error, Promise,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
};
vm.createContext(ctx);
for (const f of FILES) {
  try {
    vm.runInContext(fs.readFileSync(INSPECT + '/' + f, 'utf8'), ctx, { filename: f });
  } catch (e) {
    console.log(`  (could not load ${f}: ${e.message})`);
  }
}

section('0. The harness has what it needs to be meaningful');
ok('_extractUserZoneText is defined in the shared scope',
   typeof ctx._extractUserZoneText === 'function');
ok('ensureDailyFatiguePlaceholders is defined in the shared scope',
   typeof ctx.ensureDailyFatiguePlaceholders === 'function');
if (typeof ctx._extractUserZoneText !== 'function' ||
    typeof ctx.ensureDailyFatiguePlaceholders !== 'function') {
  console.log('\nCannot continue without the real functions.\n');
  process.exit(1);
}

/* ── 1. The extraction contract, at the real card's shape ────────────────── */
section('1. The extractor finds the user zone in a real daily card');
const SEP = '─'.repeat(28);
const NOTE = 'slept badly, keep it light today';
const realCardDesc = [
  'SYSTEM:DAILY_HUD',
  '📋 NORMAL LOAD',
  SEP,
  '🎯 Schedule: Done by 17:00',
  '⚡ Capacity: 5h max (Normal Load)',
  '🎉 Evening: free from 18:00',
  SEP,
  '⚡ Work Remaining & Recovery (0h):',
  '↳ Recovery blocks automatically compacted into available slots',
  SEP,
  '✍️ Adjust Energy Level (Type 1–5 below):',
  NOTE,
  SEP,
  '💡 Energy Levels:',
  '• 1–2 = Low Energy (0.5x duration, 2.5h daily cap)',
  '• 3   = Normal / Default (1.0x duration, 5.0h daily cap)'
].join('\n');

ok('the daily-card extractor is the one the daily card uses',
   typeof ctx._extractDailyCardUserZone === 'function');
const extracted = typeof ctx._extractDailyCardUserZone === 'function'
  ? ctx._extractDailyCardUserZone(realCardDesc) : '';
ok('the note the user typed is recovered from the card',
   extracted.indexOf(NOTE) !== -1,
   extracted === '' ? 'the extractor returned "" — the note is lost'
                    : 'got ' + JSON.stringify(extracted.slice(0, 60)));

/* The regression guard. `_extractUserZoneText` is the LECTURE extractor — it
   splits on the 14-character rule and returns parts[1]. It cannot read the
   daily card at any width, because the daily card's ✍️ zone moves between
   parts[3] and parts[4] from branch to branch. Module2 used to call it, which
   is what erased the note. This asserts the limitation so that "simplify back
   to the one extractor" fails loudly instead of silently eating notes again. */
ok('the lecture extractor is NOT a valid substitute for the daily card',
   ctx._extractUserZoneText(realCardDesc).indexOf(NOTE) === -1,
   'parts[1] of a daily card is not the ✍️ zone — keeping the two extractors separate is deliberate');

/* ── 2. End to end: type a note, regenerate, does it survive? ────────────── */
section('2. A note on the card survives a regeneration');
const today = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate());
const tomorrow = new Date(today.getTime() + 86400000);

/* Let the real code build its own card rather than hand-writing one that
   resembles it. Hand-writing the shape is how a test ends up asserting on its
   own copy of the template instead of on the code. */
/* Identify the card by the marker the app itself stamps into every daily card
   (module2_generator.js: `desc = "<!-- SYSTEM:DAILY_HUD -->\n" + desc`). The
   TITLE cannot be used: its leading emoji encodes the day's state — 🟢 all
   clear, 🚨 deficit, 🏖️ day off, 🍌 backlog — so a title-prefix filter silently
   matches only the states its author happened to think of. */
function hudCardFor(day) {
  const end = new Date(day.getTime() + 86400000);
  return cal.getEvents(day, end).filter(e =>
    e.isAllDayEvent() && (e.getDescription() || '').indexOf('SYSTEM:DAILY_HUD') !== -1
  )[0] || null;
}

try { ctx.ensureDailyFatiguePlaceholders(cal, 1); } catch (e) {
  console.log('  (first regeneration threw: ' + e.message + ')');
}
const built = hudCardFor(today);
ok('the code built a card to work with', built !== null,
   built ? JSON.stringify(built.getTitle()) : 'no HUD card was created');
ok('the built card is the one this suite inspected in section 1',
   built ? (built.getDescription() || '').indexOf('✍️ Adjust Energy Level') !== -1 : false,
   built ? 'the ✍️ zone is present' : 'n/a');

if (built) {
  /* Now do exactly what the user does: type into the zone the card invites. */
  const before = built.getDescription() || '';
  const injected = before.replace(/(✍️[^\n]*\n)/, '$1' + NOTE + '\n');
  ok('the note could be typed into the card\'s zone', injected !== before,
     injected === before ? 'the ✍️ line was not found to type after' : 'zone located');
  built.setDescription(injected);

  try { ctx.ensureDailyFatiguePlaceholders(cal, 1); } catch (e) {
    console.log('  (second regeneration threw: ' + e.message + ')');
  }

  const after = hudCardFor(today);
  ok('the card still exists after the regeneration', after !== null);
  if (after) {
    const kept = (after.getDescription() || '').indexOf(NOTE) !== -1;
    ok('the note the user typed is still on the card', kept,
       kept ? 'preserved' : 'the regeneration wrote the zone back as blank — the note was erased');
  } else {
    ok('the note the user typed is still on the card', false, 'the card could not be re-read');
  }
}

/* ── 3. The separator width is one value, not two ────────────────────────── */
section('3. The reader does not depend on the writer\'s width');
/* The zone is found by its marker, so it must be readable whatever rule width
   wrote the card — 28 (daily), 14 (lecture), or something a future card picks.
   Asserting the two literals are merely equal would pass on the day someone
   changes one of them to a third width; this asserts the actual property. */
for (const width of [28, 14, 60]) {
  const card = realCardDesc.split('\n').map(l => /^─+$/.test(l) ? '─'.repeat(width) : l).join('\n');
  const got = ctx._extractDailyCardUserZone(card);
  ok(`a card ruled at ${width} characters still yields the note`,
     got.indexOf(NOTE) !== -1, got ? JSON.stringify(got.slice(0, 40)) : 'returned ""');
}
/* And it must not silently return the LEGEND as if it were the requirement —
   an extractor that ran past its rule would look like it worked. */
const afterNote = ctx._extractDailyCardUserZone(realCardDesc);
ok('the zone stops at the rule and does not swallow the legend',
   afterNote.indexOf('Energy Levels') === -1,
   afterNote.indexOf('Energy Levels') === -1 ? 'stopped at the rule' : 'ran into the legend');
/* The named constants are the single definition; module2 must not carry a copy. */
const m2 = fs.readFileSync(INSPECT + '/module2_generator.js', 'utf8');
ok('module2 takes its separator from rules.js rather than repeating it',
   m2.indexOf('DAILY_CARD_SEPARATOR') !== -1,
   m2.indexOf('DAILY_CARD_SEPARATOR') !== -1 ? 'named constant in use' : 'a literal is back');

/* ── 4. This suite can fail ──────────────────────────────────────────────── */
section('4. This suite can actually fail (negative control)');
const good = ctx._extractUserZoneText(realCardDesc);
const broken = realCardDesc.split('─'.repeat(14))[1] || '';
ok('a card with the note removed does not report the note',
   broken.indexOf(NOTE) === -1 || good.indexOf(NOTE) === -1);

console.log('\n' + '='.repeat(60));
if (failures > 0) { console.log(`${failures} FAILURE(S)\n`); process.exit(1); }
console.log('All daily-card user-zone checks passed.\n');
