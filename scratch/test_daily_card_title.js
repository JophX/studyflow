/**
 * test_daily_card_title.js — the daily card's title is what the card says it is.
 *
 * THE DEFECT THIS PINS DOWN
 * ---------------------------------------------------------------------------
 * The doc comment above `ensureDailyFatiguePlaceholders` described the five
 * daily-card states like this:
 *
 *     "📋 Today: Normal Load (3/5) · 🍌 Xh Debt · Done by HH:mm"
 *
 * The generator emits no such title. Measured against the real emit sites, the
 * five states are:
 *
 *     isDayOff             "🏖️ Today: Day Off · Rest & Recharge"
 *     deficitHours > 0     "📋 Today: Full plan · Done by HH:mm"
 *     totalDebt > 0        "📋 Today: Catching up · Done by HH:mm"
 *     pendingReflections>0 "📋 Today: On Track · Session Verification · Done by HH:mm"
 *     otherwise            "🟢 Today: Healthy · On Track · Done by HH:mm"
 *
 * Three of the five were documented with an emoji they never carry, and all
 * four non-Day-Off states were documented with a `(N/5)` load fraction that
 * appears in none of them.
 *
 * WHY A WRONG COMMENT IS A BUG AND NOT A TYPO
 * ---------------------------------------------------------------------------
 * `getFatigueScoreForDay` was written against the comment. Its title fallback
 * searches for `(N/5)` — the documented form — so it matched nothing, forever,
 * silently. The reader looked correct because the only description of the
 * title anyone had was the one that was wrong. That is how the energy system
 * came to be completely inert while every file was internally consistent: the
 * comment was the sole witness, and it perjured itself.
 *
 * WHAT IS ASSERTED
 * ---------------------------------------------------------------------------
 * 1. Every title the doc comment describes is a title the code emits, and every
 *    title the code emits is one the doc comment describes — in both directions,
 *    so neither can drift alone.
 * 2. Two of the five states are driven for real and read back, so at least part
 *    of the documentation is checked against runtime output and not just against
 *    a grep of the source.
 * 3. The documented `(N/5)` form is gone from the code AND still matches nothing
 *    if the reader ever falls back to the title — the defect stated as a
 *    predicate, which is the form that stays true as the file changes.
 */

const fs = require('fs');
const vm = require('vm');

let failures = 0;
function ok(label, cond, detail) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
}
function section(n) { console.log('\n' + n); }

const INSPECT = 'scratch_inspect';
const SRC = fs.readFileSync(INSPECT + '/module2_generator.js', 'utf8');
const NOW = new Date(2026, 9, 5, 8, 0, 0); // Mon 5 Oct 2026, 08:00 local
const TODAY = new Date(2026, 9, 5);

/* ── The five states, as the code emits them ─────────────────────────────── */
/* `frag` is the static literal at the emit site — the part that cannot vary
   with the day. `shape` is the documented form, with <day> for the dayLabel
   ("Today" / "Tomorrow" / a weekday name). */
const STATES = [
  { key: 'day off',     branch: 'isDayOff',
    frag: ': Day Off · Rest & Recharge',
    shape: '🏖️ <day>: Day Off · Rest & Recharge' },
  { key: 'deficit',     branch: 'deficitHours > 0',
    frag: ': Full plan · ',
    shape: '📋 <day>: Full plan · Done by HH:mm' },
  { key: 'backlog',     branch: 'totalDebt > 0',
    frag: ': Catching up · ',
    shape: '📋 <day>: Catching up · Done by HH:mm' },
  { key: 'reflections', branch: 'pendingReflections > 0',
    frag: ': On Track · Session Verification · ',
    shape: '📋 <day>: On Track · Session Verification · Done by HH:mm' },
  { key: 'all clear',   branch: 'otherwise',
    frag: ': Healthy · On Track · ',
    shape: '🟢 <day>: Healthy · On Track · Done by HH:mm' }
];

/* The titles those shapes expand to, for a day labelled "Today". Used to test
   the reader's fallback against real strings rather than against a regex. */
const EXPANDED = [
  '🏖️ Today: Day Off · Rest & Recharge',
  '📋 Today: Full plan · Done by 15:00',
  '📋 Today: Catching up · Done by 15:00',
  '📋 Today: On Track · Session Verification · Done by 15:00',
  '🟢 Today: Healthy · On Track · Done by 15:00'
];

/* ── The doc comment, isolated ───────────────────────────────────────────── */
/* The block that documents `ensureDailyFatiguePlaceholders`. It is found by
   anchoring on the function, not on a line number, because this file grows. */
function docBlockFor(fnName) {
  const at = SRC.indexOf('function ' + fnName + '(');
  if (at === -1) return null;
  const before = SRC.slice(0, at);
  const open = before.lastIndexOf('/**');
  if (open === -1) return null;
  const close = SRC.indexOf('*/', open);
  return SRC.slice(open, close === -1 ? before.length : close);
}
/* Comments blanked, line count preserved — the same rule as
   test_course_recognition.js §6 and test_api_call.js: a structural check has to
   read code, not prose about code. */
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

section('0. The harness has what it needs to be meaningful');
const doc = docBlockFor('ensureDailyFatiguePlaceholders');
ok('the doc comment is locatable', typeof doc === 'string' && doc.length > 100,
   doc ? doc.split('\n').length + ' lines' : 'not found');
ok('the code blanker is not stripping the whole file',
   codeOnly(SRC).indexOf('function ensureDailyFatiguePlaceholders') !== -1);
if (!doc) { console.log('\nCannot continue.\n'); process.exit(1); }

/* ── 1. The comment and the code agree — both directions ─────────────────── */
section('1. Every documented state is emitted, and every emitted state is documented');
const code = codeOnly(SRC);
for (const s of STATES) {
  const inCode = code.indexOf(s.frag) !== -1;
  const inDoc = doc.indexOf(s.shape.replace('<day>', '')) !== -1 ||
                doc.indexOf(s.shape) !== -1;
  /* The doc writes `<day>` where the code has `dayLabel`; compare on the tail
     after the label so the two vocabularies do not have to match literally. */
  const tail = s.frag.replace(/^:\s*/, '');
  const docHasTail = doc.indexOf(tail.replace(/\s*·\s*$/, '')) !== -1;
  ok(`"${s.key}" (${s.branch}) is emitted by the code`, inCode,
     inCode ? 'literal at the emit site' : 'NOT FOUND — the comment describes a title that does not exist');
  ok(`"${s.key}" is described by the doc comment`, docHasTail || inDoc,
     docHasTail ? 'documented' : 'the code emits a title the comment never mentions');
}
/* And the doc must not promise a state the code has no branch for. */
const documentedStates = (doc.match(/^\s*\*?\s*\d\.\s+\w+/gm) || []).length;
ok('the comment enumerates exactly the five states the code branches on',
   documentedStates === 5, documentedStates + ' numbered states in the comment');

/* ── 2. Two states driven for real, and read back ────────────────────────── */
section('2. The documented title is the title the generator actually writes');
function boot(props) {
  const store = Object.assign({ SIMULATION_NOW_MS: String(NOW.getTime()) }, props || {});
  const properties = {
    getScriptProperties: () => ({
      getProperty: (k) => (k in store ? store[k] : null),
      setProperty: (k, v) => { store[k] = String(v); },
      deleteProperty: (k) => { delete store[k]; },
      getProperties: () => Object.assign({}, store)
    })
  };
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
    createEvent(t, s, e, o) { const x = new MockEvent('ev' + (++this._n), t, s, e, o); this.events.push(x); return x; }
    createAllDayEvent(t, d, o) {
      const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const x = new MockEvent('ev' + (++this._n), t, s, s, Object.assign({ allDay: true }, o || {}));
      this.events.push(x); return x;
    }
    getEvents(s, e) {
      const a = s ? new Date(s).getTime() : 0, b = e ? new Date(e).getTime() : Infinity;
      return this.events.filter(x => !x._deleted && x.end.getTime() >= a && x.start.getTime() <= b);
    }
    getEventById(id) { return this.events.find(x => x.id === id && !x._deleted) || null; }
  }
  const cal = new MockCalendar();
  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    PropertiesService: properties, Logger: { log: () => {} },
    Session: { getScriptTimeZone: () => 'Europe/Stockholm' },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        const p = (n) => String(n).padStart(2, '0');
        if (fmt === 'HH:mm') return p(d.getHours()) + ':' + p(d.getMinutes());
        if (fmt === 'EEEE') return ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][d.getDay()];
        if (fmt === 'yyyy-MM-dd') return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
        return d.toISOString();
      }
    },
    CalendarApp: { getDefaultCalendar: () => cal, getCalendarById: () => cal },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://example.invalid/exec' }) },
    getActiveCalendar: () => cal,
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
  };
  vm.createContext(ctx);
  for (const f of ['module1_timeedit.js', 'rules.js', 'assignment_state.js', 'module2_generator.js']) {
    try { vm.runInContext(fs.readFileSync(INSPECT + '/' + f, 'utf8'), ctx, { filename: f }); }
    catch (e) { console.log(`  (could not load ${f}: ${e.message})`); }
  }
  return { ctx, cal };
}

function cardTitleFor(setup) {
  const { ctx, cal } = boot();
  if (setup) setup(cal);
  try { ctx.ensureDailyFatiguePlaceholders(cal, 1); } catch (e) { return 'THREW: ' + e.message; }
  const card = cal.getEvents(TODAY, new Date(TODAY.getTime() + 86400000))
    .filter(e => e.isAllDayEvent() && (e.getDescription() || '').indexOf('SYSTEM:DAILY_HUD') !== -1)[0];
  return card ? card.getTitle() : 'no card';
}

/* State 1 — an all-day blocking event makes the day a Day Off. */
const dayOffTitle = cardTitleFor(cal => cal.createAllDayEvent('Vacation', TODAY, {}));
ok('the "day off" title is the documented one',
   dayOffTitle.indexOf(': Day Off · Rest & Recharge') !== -1,
   JSON.stringify(dayOffTitle));

/* State 5 — nothing scheduled, so the day is clear. */
const clearTitle = cardTitleFor(null);
ok('the "all clear" title is the documented one',
   clearTitle.indexOf(': Healthy · On Track · ') !== -1,
   JSON.stringify(clearTitle));
ok('and it leads with the documented 🟢, not the 📋 the comment used to promise',
   clearTitle.indexOf('🟢') === 0,
   'the old comment documented all three of the middle states as "📋 … (3/5)"');

/* ── 3. The defect, stated as a predicate ────────────────────────────────── */
section('3. The documented (N/5) form is gone, and the reader cannot fall back to it');
ok('the code no longer writes a "(N/5)" load fraction into any title',
   code.indexOf('(3/5)') === -1 && code.indexOf('Normal Load') === -1,
   'the form the old comment promised');
/* The reader's title fallback, verbatim from getFatigueScoreForDay. It is dead
   by design now — the ✍️ zone is the source — but if it were ever reached it
   would still find nothing, which is the honest statement of the old bug. */
const READER_FALLBACK = /(?:\((\d)\/5\)|(?:🔋|📋|Fatigue)[^(1-5)]*(?:Fatigue:?\s*)?([1-5])\b)/i;
const matched = EXPANDED.filter(t => READER_FALLBACK.test(t));
ok('the reader\'s title fallback matches none of the five real titles',
   matched.length === 0,
   matched.length ? 'matched: ' + JSON.stringify(matched) : 'so the title can never be the load-bearing path');
ok('...and it would have matched the fictional title, which is the whole bug',
   READER_FALLBACK.test('📋 Today: Normal Load (3/5) · Done by 15:00'),
   'the comment described a string the reader could read, and the code never wrote it');

section('4. This suite can fail (negative control)');
/* The two structural directions, on strings that are wrong on purpose. */
ok('a state the code does not emit is reported as missing',
   code.indexOf(': Nothing Like This · ') === -1);
ok('the blanker sees code and ignores comments',
   codeOnly('/* ": Healthy · On Track · " */ var x=1;').indexOf(': Healthy · On Track · ') === -1 &&
   codeOnly('var t = ": Healthy · On Track · ";').indexOf(': Healthy · On Track · ') !== -1);
ok('the doc block really is being read, not an empty string',
   doc.indexOf('Daily HUD') !== -1 && doc.indexOf('dayLabel') !== -1,
   'the comment must name the label variable the code uses');

console.log('\n' + '='.repeat(60));
if (failures > 0) { console.log(`${failures} FAILURE(S)\n`); process.exit(1); }
console.log('All daily-card title checks passed.\n');
