/**
 * test_reset_scope.js — what the reset deletes, and what it must not.
 *
 * THE THING UNDER TEST
 * ---------------------------------------------------------------------------
 * `nuke_scheduling_state` with `wipeLectures` set deletes events from the user's
 * real Google Calendar. It decides which events are lectures with
 * `isTimeEditLectureEvent` (module1_timeedit.js). Get that predicate wrong in
 * one direction and the reset does nothing; wrong in the other and it deletes
 * the user's climbing session.
 *
 * The user asked for this reset by name — "i want a system full reset, even on
 * the calender" — and the plan states the risk as: "`wipeLectures` removes real
 * classes from the calendar. They return only for courses that have a feed
 * configured." Real classes are the intent. A climbing session is not.
 *
 * WHY THE TEST IS SHAPED THIS WAY
 * ---------------------------------------------------------------------------
 * The predicate's first form was a title test: `Tag · Summary` with a plausible
 * tag. Run against the shapes a personal calendar actually holds, that form
 * returns TRUE for `Klättring · Nybörjarkurs`, `Sleep · 8h` and `Tutoring · Alma`
 * — three of the four kinds of event the plan names as things that must be
 * untouched. The test drives the real predicate over a corpus that includes them,
 * so the difference between "deletes lectures" and "deletes the user's life" is
 * a measured number rather than a reading of the regex.
 *
 * Section 3 is the one that would have caught it: every entry there must come
 * back false, and each carries the reason it looks like a lecture.
 */

const fs = require('fs');
const path = require('path');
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
    if (fmt === 'yyyy-MM-dd') return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    return d.toISOString();
  }
};
global.Clock = {
  now: () => new Date(2026, 9, 5, 8, 0, 0),
  isSimulation: () => false,
  getState: () => ({}),
  set: () => {}, reset: () => {}, advanceMinutes: () => {}, advanceHours: () => {}, advanceToTime: () => {}
};
global.CalendarApp = { getDefaultCalendar: () => ({ getEvents: () => [], createEvent: () => null }) };
global.UrlFetchApp = { fetch: () => ({ getContentText: () => '', getResponseCode: () => 200 }) };

/* Apps Script runs every file in one global scope; `require` would give each its
   own. The predicate is a seam between two files, so the seam is reproduced. */
const INSPECT = path.join(path.resolve(__dirname, '..'), 'scratch_inspect');
const FILES = ['rules.js', 'module1_timeedit.js'];
const ctx = {
  console: { log: () => {}, warn: () => {}, error: () => {} },
  PropertiesService: global.PropertiesService, Logger: global.Logger,
  Utilities: global.Utilities, Session: global.Session, CalendarApp: global.CalendarApp,
  UrlFetchApp: global.UrlFetchApp, Clock: global.Clock,
  Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Error, Promise,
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

/* A calendar event is whatever the predicate asks of it. Built from the plan's
   own mock shape rather than a fresh invention, so the two agree. */
function mockEvent(title, opts) {
  const o = opts || {};
  return {
    getId: () => o.id || 'ev-untracked',
    getTitle: () => title,
    getDescription: () => o.description || '',
    getStartTime: () => new Date(2026, 10, 2, 10, 0),
    getEndTime: () => new Date(2026, 10, 2, 12, 0)
  };
}

/* The template module1 writes into every lecture description. Read out of the
   file rather than retyped, so this test cannot drift from the writer. */
const M1 = fs.readFileSync(INSPECT + '/module1_timeedit.js', 'utf8');
const MARKER_M = M1.match(/var LECTURE_DESC_MARKER = "([^"]+)"/);
const MARKER = MARKER_M ? MARKER_M[1] : null;
const LECTURE_DESC = 'Matrisinlämning 2\n\n──────────────\n✍️ Prep Tasks (Type below if any):\n\n──────────────\n' +
  (MARKER || '');

function isLecture(title, opts) {
  const o = opts || {};
  return ctx.isTimeEditLectureEvent(mockEvent(title, o), o.tracked || {}, o.feedTags || {});
}
const FEED_TAGS = { MATRIS: true, REGLERTEKNIK: true, '5EL158': true };

/* ── 0. The harness can answer the question at all ───────────────────────── */
section('0. The harness has the real predicate');
ok('isTimeEditLectureEvent is defined in the shared scope',
   typeof ctx.isTimeEditLectureEvent === 'function');
ok('isTimeEditLectureTitle is defined in the shared scope',
   typeof ctx.isTimeEditLectureTitle === 'function');
ok('_isDailyHudCard is defined in the shared scope',
   typeof ctx._isDailyHudCard === 'function');
ok('_isPlausibleCourseTag is defined in the shared scope',
   typeof ctx._isPlausibleCourseTag === 'function');
ok('the lecture description marker was found in module1',
   typeof MARKER === 'string' && MARKER.length > 20,
   MARKER ? `"${MARKER.slice(0, 40)}…"` : 'NOT FOUND');
if (typeof ctx.isTimeEditLectureEvent !== 'function' || !MARKER) {
  console.log('\nCannot continue without the real predicate and the real marker.\n');
  process.exit(1);
}

/* ── 1. The exact signals ────────────────────────────────────────────────── */
section('1. The feed\'s own bookkeeping identifies its events exactly');
ok('an event whose id TIMEEDIT_UID_MAP recorded is a lecture',
   isLecture('whatever the user renamed it to', { id: 'abc123', tracked: { abc123: true } }));
ok('   …even with no feed tag configured and a title that says nothing',
   isLecture('Möte', { id: 'abc123', tracked: { abc123: true }, feedTags: {} }));
ok('an event carrying the lecture description template is a lecture',
   isLecture('Matris · Föreläsning 3', { description: LECTURE_DESC, feedTags: {} }));
ok('   …even when its title has been renamed to something with no · at all',
   isLecture('Flyttad föreläsning', { description: LECTURE_DESC, feedTags: {} }));
ok('an untracked event with no marker and no feed tag is not a lecture',
   isLecture('Möte med handledaren', { id: 'zzz' }) === false);

/* ── 2. Titles the feed actually writes ──────────────────────────────────── */
section('2. Real feed titles are recognised when the tag is a configured feed');
const REAL_FEED_TITLES = [
  'Matris · Föreläsning 3',
  'Matris · Övning 2',
  'Reglerteknik · Laboration 1',
  'Reglerteknik · Dugga',
  '5EL158 · Föreläsning'
];
for (const t of REAL_FEED_TITLES) {
  ok(`"${t}" is a lecture`, isLecture(t, { feedTags: FEED_TAGS }));
}

/* ── 3. The events that must survive ─────────────────────────────────────── */
section('3. Personal events are not lectures, including the ones that look like them');
/* Each entry carries why it is dangerous: a ` · ` a title-only rule acts on, and
   a head that `_isPlausibleCourseTag` accepts. */
const MUST_SURVIVE = [
  ['Sleep',                        'a bare personal block'],
  ['Klättring',                    'a bare personal block'],
  ['Tutoring',                     'a bare personal block'],
  ['Klättring · Nybörjarkurs',     'a · and a head that passes the plausible-tag test'],
  ['Sleep · 8h',                   'a · and a head that passes the plausible-tag test'],
  ['Tutoring · Alma',              'a · and a head that passes the plausible-tag test'],
  ['Lunch · med Sam',              'a · and a head that passes the plausible-tag test'],
  ['Jobb · Kvällspass',            'a · and a head that passes the plausible-tag test'],
  ['Möte · Projektgrupp',          'a · and a head that passes the plausible-tag test'],
  ['[Matris] Inlämningsuppgift 2', 'the Canvas bracket form'],
  ['[Matris] Lab 2 #4h #hard',     'the Canvas bracket form with hashtags'],
  ['[DEADLINE] Inlämning 3',       'a task source, deleted for a different reason'],
  ['📖 Pre-Read · Matris',         'an app block that happens to contain a ·'],
  ['🔁 Review · Matris',           'an app block that happens to contain a ·'],
  ['🎯 Deep Work · Matris',        'an app block that happens to contain a ·'],
  ['🟢 Today: 3 blocks · 45m left','a HUD card that happens to contain a ·'],
  ['📋 Today: on track',           'a HUD card'],
  ['Examen · Matte 2',             'a head that passes, from a calendar that is not a feed']
];
let survived = 0;
for (const [t, why] of MUST_SURVIVE) {
  const got = isLecture(t, { feedTags: FEED_TAGS });
  ok(`"${t}" is NOT a lecture`, got === false, got ? 'WOULD BE DELETED' : why);
  if (!got) survived++;
}
console.log(`  → ${survived}/${MUST_SURVIVE.length} of the user's own events survive`);

/* The same events, with a marker or a tracked id, must be treated as lectures —
   otherwise section 3 could be passing because the predicate says false to
   everything. */
section('4. …but the same events ARE lectures when the feed really did write them');
ok('"Klättring · Nybörjarkurs" with a tracked id is a lecture',
   isLecture('Klättring · Nybörjarkurs', { id: 'k1', tracked: { k1: true }, feedTags: {} }));
ok('"Sleep · 8h" with the lecture description template is a lecture',
   isLecture('Sleep · 8h', { description: LECTURE_DESC, feedTags: {} }));
ok('a previously-suspect title with a CONFIGURED feed tag is a lecture',
   isLecture('Klättring · Nybörjarkurs', { feedTags: { KLÄTTRING: true } }));

/* ── 5. The case-sensitivity of the tag lookup ───────────────────────────── */
section('5. The tag is matched case-insensitively, as the rest of the app does');
/* rules.js:1727 builds its signature with `course.toUpperCase()`, and the reset
   builds feedTags the same way. A feed the user tagged `matris` must still
   match a title the sync wrote with that spelling. */
ok('"matris · Föreläsning" matches the tag MATRIS',
   isLecture('matris · Föreläsning', { feedTags: FEED_TAGS }));
ok('"MATRIS · Föreläsning" matches the tag MATRIS',
   isLecture('MATRIS · Föreläsning', { feedTags: FEED_TAGS }));
ok('a tag that is not a feed does not match',
   isLecture('Prestanda · Föreläsning', { feedTags: FEED_TAGS }) === false);

/* ── 6. The weaker question, asked alone ─────────────────────────────────── */
section('6. isTimeEditLectureTitle with no feedTags answers the weaker question');
/* Documented as unsafe for a deletion. It still has to be coherent, because it
   is the title half of the composed predicate. */
ok('it accepts a feed-shaped title', ctx.isTimeEditLectureTitle('Matris · Föreläsning 3', null) === true);
ok('it accepts the dangerous ones too — which is why feedTags is required',
   ctx.isTimeEditLectureTitle('Klättring · Nybörjarkurs', null) === true);
ok('it refuses the bracket form', ctx.isTimeEditLectureTitle('[Matris] Lab 2', null) === false);
ok('it refuses a title with no separator', ctx.isTimeEditLectureTitle('Matris Föreläsning', null) === false);
ok('it refuses an app-owned title', ctx.isTimeEditLectureTitle('📖 Pre-Read · Matris', null) === false);
ok('it refuses an empty title', ctx.isTimeEditLectureTitle('', null) === false);
ok('it refuses a null title', ctx.isTimeEditLectureTitle(null, null) === false);

/* ── 7. The title regex, at its boundaries ───────────────────────────────── */
section('7. The shape test does not fall over on its own edges');
ok('a 1-character head is refused', ctx.isTimeEditLectureTitle('A · B', null) === false);
ok('a 41-character head is refused',
   ctx.isTimeEditLectureTitle('x'.repeat(41) + ' · B', null) === false);
ok('a 40-character head is accepted',
   ctx.isTimeEditLectureTitle('x'.repeat(40) + ' · B', null) === true);
ok('a title that is only the separator is refused', ctx.isTimeEditLectureTitle(' · ', null) === false);
ok('a bare multi-space separator is refused', ctx.isTimeEditLectureTitle('Matris  ·  ', null) === false);

/* ── Report ──────────────────────────────────────────────────────────────── */
console.log('');
if (failures === 0) console.log('all reset-scope assertions passed');
else console.log(`${failures} assertion(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
