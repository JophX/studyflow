/* ============================================================
   NO CROSS-SERVICE CALLS IN PER-EVENT LOOPS
   ============================================================
   What this pins, measured 2026-09-22:

     `get_cockpit_state` formats every event's start and end time. It did so with
     `Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), "HH:mm")`
     — and in Apps Script every `Utilities.*` and `Session.*` call is a
     CROSS-SERVICE call, not a local function. That is four of them per event, two
     of which re-fetch a constant.

     Measured on the live deployment with a 60-day window holding 130 items:
     `get_cockpit_state` took **105.6 s**. Replacing that one line with a local
     formatter took it to **3.5 s** — a 30x improvement — and all 130
     `timeFormatted` strings came back byte-identical, which is how the
     timezone equivalence was proved rather than assumed.

   The same pattern is what made `rebalance` take 60-70 s (`module2_generator.js`
   formats per block and per event) and it appears 29 more times across
   `module5a_reflections.js`, `module6_triggers.js` and `module1_timeedit.js`, all
   inside loops.

   SO THE RULE IS: a timezone lookup may happen ONCE per execution, and a
   script-timezone format should not cross the service boundary at all.

   WHY THE GUARD IS STATIC RATHER THAN A TIMING TEST. A perf regression is
   invisible: the app still works, it is just slow, and nothing fails. A test that
   asserts "under N seconds" measures the machine and the network as much as the
   code. Counting the calls is deterministic and fails the moment the pattern
   returns.

   IT CARRIES ITS OWN NEGATIVE CONTROL, for the reason every guard written in this
   session has one: two of them turned out to be decoration — one passed with its
   subject deleted because a regex fallback matched a comment, and one could not
   see the `.test(/regex/)` form at all. A detector that has not been seen to fire
   is not trusted here.
   ============================================================ */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'scratch_inspect');

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log('  ok  ' + label); }
  catch (e) { failed++; console.log('  FAIL ' + label + '\n       ' + e.message); }
}

/* Comments stripped: several files EXPLAIN the removed pattern in prose, and a
   guard that fails on its own documentation gets switched off. Block comments
   first, then whole-line `//`. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => (/^\s*(\/\/|\*)/.test(l) ? '' : l))
    .join('\n');
}

/* The memoised accessor is the ONLY place a raw lookup is allowed. */
const TZ_DEFINITION = /function\s+_scriptTz\s*\(/;

function violationsIn(src, label) {
  const code = stripComments(src);
  const out = [];
  /* WHERE THE LOOKUP IS ALLOWED, TRACKED AS A REGION RATHER THAN A LINE. The first
     version of this matched `TZ_DEFINITION` against the offending LINE, which never
     matches: the declaration is `function _scriptTz() {` and the lookup is two lines
     below it. So it flagged the one place a lookup is supposed to happen, and the
     negative control in section 3 is what caught it — the same class of mistake as
     every other guard fixed in this session, where a boundary was drawn in the
     wrong place and reported the opposite of the truth.
     `_scriptTz` is small and ends with a `}` at column 0, so the body is the region
     between its declaration and the next such brace. */
  let inTzDefinition = false;

  code.split('\n').forEach((line, i) => {
    if (TZ_DEFINITION.test(line)) { inTzDefinition = true; return; }
    if (inTzDefinition) {
      if (/^\}/.test(line)) inTzDefinition = false;
      return;                       // the memoised accessor may call the API
    }

    /* (a) the script timezone handed to formatDate — the exact shape removed. */
    if (/Utilities\.formatDate\([^)]*Session\.getScriptTimeZone\(\)/.test(line)) {
      out.push({ file: label, line: i + 1, what: 'formatDate(…, Session.getScriptTimeZone(), …)',
        fix: 'use _fmtHHmm / _fmtYmd for HH:mm and yyyy-MM-dd, or _scriptTz() for any other format' });
      return;
    }
    /* (b) a raw timezone lookup anywhere else. */
    if (/Session\.getScriptTimeZone\(\)/.test(line)) {
      out.push({ file: label, line: i + 1, what: 'Session.getScriptTimeZone()',
        fix: 'call _scriptTz() — it memoises the same value for the whole execution' });
    }
  });
  return out;
}

console.log('NO CROSS-SERVICE CALLS IN THE HOT PATH\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. The scan has a subject');

const files = fs.existsSync(BACKEND)
  ? fs.readdirSync(BACKEND).filter((f) => f.endsWith('.js')).map((f) => path.join(BACKEND, f))
  : [];
check('the backend tree was found', () => {
  assert.ok(files.length >= 15, 'only ' + files.length + ' backend files found — the path is wrong');
});
check('the memoised accessor exists (this guard assumes it)', () => {
  const rules = fs.readFileSync(path.join(BACKEND, 'rules.js'), 'utf8');
  assert.ok(TZ_DEFINITION.test(rules),
    '_scriptTz() is gone from rules.js — either it was removed, or this guard is now describing '
    + 'a mechanism that no longer exists');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. The converted hot paths stay converted');

/* WHAT THIS ASSERTS, AND WHY IT IS NOT "THE WHOLE BACKEND IS CLEAN". The scan
   finds 84 cross-service timezone calls outside the memoised accessor — the
   pattern is older and wider than the two hot paths this change measured and
   converted. A guard that is red from the day it lands stops being read, which is
   already true of test_api_call.js's three standing failures.

   So it does two things instead of lying in either direction:

     1. PINS the total at the measured 84. The count may fall as the sweep reaches
        more files; it may not rise. A change that adds a cross-service call in a
        loop fails here even while the backlog exists.
     2. ASSERTS the two converted hot paths directly, because they are what the
        105.6 s -> 3.5 s result depends on. Those are the lines that must never
        come back, whatever happens to the rest.

   The backlog is printed with exact locations so the remaining sweep is a list to
   work through rather than a thing to rediscover. */
const PINNED_TOTAL = 84;

const all = [];
for (const f of files) all.push(...violationsIn(fs.readFileSync(f, 'utf8'), path.basename(f)));

check('the count of cross-service timezone calls has not risen (ratchet)', () => {
  assert.ok(all.length <= PINNED_TOTAL,
    all.length + ' cross-service timezone call(s), up from the pinned ' + PINNED_TOTAL + '. '
    + 'A new one was added:\n'
    + all.slice(0, 6).map((v) => '  ' + v.file + ':' + v.line + '  ' + v.what).join('\n')
    + '\n\nEach is a network hop. The cockpit went from 105.6 s to 3.5 s by removing\n'
    + 'exactly this pattern.');
  if (all.length < PINNED_TOTAL) {
    console.log('       count fell ' + PINNED_TOTAL + ' -> ' + all.length
      + ' — lower PINNED_TOTAL to lock the gain in');
  }
});

check('the converted cockpit hot path still uses the local formatter', () => {
  const src = fs.readFileSync(path.join(BACKEND, 'assignment_state.js'), 'utf8');
  assert.ok(/var timeFmt = _fmtHHmm\(ev\.getStartTime\(\)\)/.test(src),
    'the cockpit\'s per-event time line no longer calls _fmtHHmm — this is the line that took '
    + 'get_cockpit_state from 105.6 s to 3.5 s, and it has been reverted or rewritten');
});

check('the converted generator hot paths still use it', () => {
  const src = fs.readFileSync(path.join(BACKEND, 'module2_generator.js'), 'utf8');
  assert.ok(/var startStr = _fmtHHmm\(ev\.getStartTime\(\)\)/.test(src),
    'the block generator\'s start-time line no longer calls _fmtHHmm');
  assert.ok(/var tStart = _fmtHHmm\(e\.getStartTime\(\)\)/.test(src),
    'the timedEvents formatter no longer calls _fmtHHmm');
});

if (all.length) {
  const byFile = {};
  for (const v of all) byFile[v.file] = (byFile[v.file] || 0) + 1;
  console.log('\n  BACKLOG (' + all.length + ' site(s) not yet converted, count pinned):');
  for (const k of Object.keys(byFile).sort()) console.log('    ' + String(byFile[k]).padStart(3) + '  ' + k);
  console.log('    fix: _fmtHHmm / _fmtYmd for HH:mm and yyyy-MM-dd, or _scriptTz() for other formats');
}

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. The detector can actually fire (negative control)');

const FIXTURES = [
  ["var timeFmt = Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), \"HH:mm\");",
    'the exact cockpit line that was removed'],
  ["var startStr = Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), 'HH:mm');",
    'the generator line, single-quoted'],
  ["var d = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');",
    'a date-format variant'],
  ["var tz = Session.getScriptTimeZone();", 'a bare lookup hoisted by hand'],
  ["timedEvents.forEach(function(e) { return Session.getScriptTimeZone(); });", 'a lookup inside a loop'],
];

for (const [src, label] of FIXTURES) {
  check('fires on: ' + label, () => {
    const hits = violationsIn(src, 'fixture');
    assert.ok(hits.length > 0, 'the detector did NOT fire on: ' + src);
  });
}

check('and stays quiet on the memoised accessor itself', () => {
  const def = [
    'function _scriptTz() {',
    '  if (_scriptTzMemo === null) {',
    '    _scriptTzMemo = Session.getScriptTimeZone();',
    '  }',
    '  return _scriptTzMemo;',
    '}',
  ].join('\n');
  const hits = violationsIn(def, 'fixture');
  assert.deepStrictEqual(hits, [],
    'the guard flags the one place a lookup is SUPPOSED to happen, so it would fail on a '
    + 'correct tree: ' + JSON.stringify(hits));
});

check('and stays quiet on the replacements', () => {
  const clean = [
    'var timeFmt = _fmtHHmm(ev.getStartTime()) + " – " + _fmtHHmm(ev.getEndTime());',
    'var day = _fmtYmd(new Date());',
    'var tz = _scriptTz();',
  ].join('\n');
  const hits = violationsIn(clean, 'fixture');
  assert.deepStrictEqual(hits, [], 'false positive on the fix itself: ' + JSON.stringify(hits));
});

check('and stays quiet on prose about the pattern', () => {
  const prose = [
    '/* This used Utilities.formatDate(x, Session.getScriptTimeZone(), "HH:mm") per event. */',
    '// Session.getScriptTimeZone() was called twice per event; now it is memoised.',
  ].join('\n');
  const hits = violationsIn(prose, 'fixture');
  assert.deepStrictEqual(hits, [],
    'the guard flagged its own documentation, which would make it fail on the comments that '
    + 'explain why the pattern was removed');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
