/* ============================================================
   THE ENERGY-LEVEL GUIDE IS DERIVED, NOT TYPED
   ============================================================
   FATIGUE_CAP_HOURS_1..5 are tier:'primary' rows: the settings screen shows
   them on the main page and invites the user to change them. The engine reads
   them (module5b_debt.js goes through getFatigueDailyCapHours). The TEXT did
   not. The same six numbers were typed as string literals in eleven places
   across four files -- the card's footer (3 copies), its one-line summary
   (2), the energy dropdown (5 rows) and the system manual (1 line) -- so a
   user who raised "Study hours at Normal energy" to 8.0 got an engine that
   applied 8.0 and three screens that still said 5.0h.

   And the footer was already wrong at the defaults, before anyone changed
   anything: the 1-2 band line printed LEVEL 1's cap (2.5h) as the whole
   band's, while level 2 is 3.5h. A user at energy 2 was told they had an hour
   less than the engine would give them. The 4-5 line directly below it used a
   range, so the block contradicted itself two lines apart. Nothing caught it
   because every other check in this repo compares code to code, and this was
   code to prose.

   WHAT THIS SUITE PROVES, and how each part could fail:

     1. the derived text IS the shipped text, with the one correction named --
        so this is a refactor and not a silent rewording of the card;
     2. the band line no longer speaks for one member of the band -- the
        pre-existing bug, asserted directly so it cannot come back;
     3. change a cap row and EVERY surface follows. This is the falsifiable
        check: on the tree before the fix, setting daily_cap_hours_3 to 8 left
        the card, the dropdown and the manual all saying 5.0h;
     4. no shipped file still types those numbers as text.
   ============================================================ */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');

let mockProps = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in mockProps ? mockProps[k] : null),
    setProperty: (k, v) => { mockProps[k] = String(v); },
    getProperties: () => Object.assign({}, mockProps)
  })
};
global.Logger = { log: () => {} };

eval(fs.readFileSync(path.join(INSPECT, 'rules.js'), 'utf8'));

let passed = 0;
let failed = 0;
function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${label}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${label}\n       ${e.message}`);
  }
}

/* Set a stored policy value the way the settings screen does, and drop the
   cache so the next read sees it. Two halves, because a test that forgot the
   invalidation would pass by accident and prove nothing. */
function setStoredPolicy(storeKey, value) {
  const blob = JSON.parse(mockProps['SYSTEM_POLICIES'] || '{}');
  blob[storeKey] = value;
  mockProps['SYSTEM_POLICIES'] = JSON.stringify(blob);
  invalidatePolicyCache();
}
function clearStoredPolicies() {
  delete mockProps['SYSTEM_POLICIES'];
  invalidatePolicyCache();
}

/* Mask comments, keep strings -- or mask both. The literals under test live
   INSIDE string literals in the callers (`"... 5.0h daily cap"`), so a masker
   that removed strings would delete the very thing being looked for; and one
   that kept comments would flag the docblock that explains the fix. Both are
   used, deliberately.

   The masker itself lives in _harness_scan.js and is shared, because the first
   version of this file inlined a pair of regexes and they collapsed
   module2_generator.js from 92,737 characters to 20,851 -- the line-comment
   regex sees the `//` inside the regex literal at line 388
   (`/https?:\/\/[^\s\)\"\>]+/g`, an escaped quote), deletes to end of line
   INCLUDING the closing quote, and every quote after that is off by one until
   the rest of the file is consumed. Check 4 below then searched a
   two-thirds-missing file, found nothing, and passed. See that file for the
   measurement: SIX of the twenty-five shipped files lose lines under it, and
   test_settings_reach_readers.js aligns raw against masked by LINE INDEX. */
const { maskComments, maskCode, audit } = require('./_harness_scan.js');
const stripComments = maskComments;
const stripCode = maskCode;

console.log('\nENERGY-LEVEL GUIDE (derived from the registry)\n');

/* ── 1 ─────────────────────────────────────────────────────────────────── */
console.log('1. The derived text is the shipped text, with one correction');

const e = describeEnergyLevels();

check('the guide is exactly the three lines the card used to carry', () => {
  assert.deepStrictEqual(e.guide, [
    '• 1–2 = Low Energy (0.5x duration, 2.5h–3.5h daily cap)',
    '• 3   = Normal / Default (1.0x duration, 5.0h daily cap)',
    '• 4–5 = High Energy (1.1x duration, 5.5h–6.0h daily cap)'
  ], 'the guide changed; if that was not deliberate, the card now reads differently');
});

check('the one-line summary still reads as it did', () => {
  assert.strictEqual(e.summary, '1–2 Low | 3 Normal | 4–5 High');
});

check('the overall range still reads as it did', () => {
  assert.strictEqual(e.range, '2.5h to 6.0h');
});

check('the dropdown labels still read as they did', () => {
  assert.deepStrictEqual(e.menu, [
    { value: '1', label: '1 - Very Low (2.5h cap, 0.5x duration)' },
    { value: '2', label: '2 - Low (3.5h cap, 0.5x duration)' },
    { value: '3', label: '3 - Normal (5.0h cap, 1.0x duration)' },
    { value: '4', label: '4 - High (5.5h cap, 1.1x duration)' },
    { value: '5', label: '5 - Very High (6.0h cap, 1.1x duration)' }
  ], 'a dropdown label changed, so the menu the user picks from reads differently');
});

check('the column alignment is computed, not typed', () => {
  /* The shipped block aligned the span column with literal spaces: "1-2",
     "3  ", "4-5". If the spans are ever re-grouped the padding has to follow,
     so it is derived from the widest span. Asserted by measuring the rendered
     "=" column, which is what a reader actually sees. */
  const cols = e.guide.map((l) => l.indexOf(' = '));
  assert.strictEqual(new Set(cols).size, 1,
    'the "=" column is ragged at positions ' + cols.join(', '));
});

/* ── 2 ─────────────────────────────────────────────────────────────────── */
console.log('\n2. The band line no longer speaks for one member of the band');

check('the 1-2 line carries both caps, not just level 1', () => {
  assert.ok(e.guide[0].indexOf('2.5h–3.5h') !== -1,
    'the 1-2 band does not show a range; it reads: ' + e.guide[0]);
  assert.ok(e.guide[0].indexOf('2.5h daily cap') === -1,
    'the 1-2 band still claims a single 2.5h cap, which is level 1\'s alone -- '
    + 'a user at energy 2 is given 3.5h by the engine and was told 2.5h here');
});

check('the two band members really do differ, so the range is not decorative', () => {
  const c1 = getFatigueDailyCapHours(1);
  const c2 = getFatigueDailyCapHours(2);
  assert.notStrictEqual(c1, c2,
    'levels 1 and 2 now share a cap, so this check no longer tests anything -- '
    + 'the band line is allowed to collapse back to a single value, but say so');
});

/* ── 3 ─────────────────────────────────────────────────────────────────── */
console.log('\n3. Change a cap row and every surface follows (the falsifiable check)');

check('raising the level-3 cap moves the guide, the menu and the range', () => {
  clearStoredPolicies();
  const before = describeEnergyLevels();
  assert.ok(before.guide[1].indexOf('5.0h') !== -1, 'precondition: level 3 starts at 5.0h');
  assert.ok(before.range.indexOf('6.0h') !== -1, 'precondition: the range ends at 6.0h');

  setStoredPolicy('daily_cap_hours_3', 8.0);
  try {
    const after = describeEnergyLevels();
    assert.ok(after.guide[1].indexOf('8.0h') !== -1,
      'the card footer did not follow the setting; it reads: ' + after.guide[1]);
    assert.ok(after.guide[1].indexOf('5.0h') === -1,
      'the card footer still shows the old 5.0h beside the new setting');
    assert.ok(after.menu[2].label.indexOf('8.0h cap') !== -1,
      'the dropdown did not follow the setting; option 3 reads: ' + after.menu[2].label);
    assert.strictEqual(after.range, '2.5h to 8.0h',
      'the manual\'s overall range is ' + after.range + ', so it does not bound what the engine allows');
    assert.strictEqual(getFatigueDailyCapHours(3), 8.0,
      'the engine itself did not take the value, so this suite is testing the wrong thing');
  } finally {
    clearStoredPolicies();
  }
});

check('a fractional cap is shown as written, not rounded to one decimal', () => {
  /* _energyNumText rounds only when that is lossless. A user who types 2.25
     must not be shown 2.3 -- that is the same lie in a smaller size. */
  setStoredPolicy('daily_cap_hours_1', 2.25);
  try {
    const r = describeEnergyLevels();
    assert.ok(r.menu[0].label.indexOf('2.25h cap') !== -1,
      'a cap of 2.25 is displayed as: ' + r.menu[0].label);
  } finally {
    clearStoredPolicies();
  }
});

check('the one-line summary carries no cap, so it cannot go stale', () => {
  /* Stated rather than assumed: this is WHY the summary has no check-3 case.
     The levels themselves are numbers ("1-2 Low"), so the test is for a
     NUMBER WITH THE HOURS UNIT after it -- that is the thing that would go
     stale, and the only thing that would. */
  const s = describeEnergyLevels().summary;
  assert.ok(!/\d\s*h\b/i.test(s),
    'the summary now quotes an hours figure (' + s + '), so it needs its own '
    + 'follow-the-setting case in section 3');
});

/* ── 4 ─────────────────────────────────────────────────────────────────── */
console.log('\n4. No shipped file still types those numbers as text');

check('the masker keeps strings, drops comments, and says which is which', () => {
  const probe = 'var a = 1; /* 5.0h daily cap */ var b = "5.0h daily cap";';
  assert.ok(stripComments(probe).indexOf('5.0h daily cap') !== -1,
    'stripComments removed a string literal, so check 4 would look for the '
    + 'literals in a place they were already deleted from and pass vacuously');
  assert.ok(stripCode(probe).indexOf('5.0h daily cap') === -1,
    'stripCode kept a string literal, so check 4 cannot see a typed number at all');
});

check('check 4 searches the mask that can actually see a typed cap', () => {
  /* The wiring, asserted, because it was wrong once: check 4 was written against
     stripCode, whose whole job is to remove string literals -- and a typed cap
     IS a string literal. Reverting the dropdown and the manual left check 4
     green. This control uses the real shapes from the real files, so a future
     edit that swaps the mask back fails here rather than going quiet. */
  const reverted = [
    'rows.push(["x", "Scales study capacity (2.5h to 6.0h) and filters tasks"]);',
    '{ "value": "1", "label": "1 - Very Low (2.5h cap, 0.5x duration)" },'
  ];
  for (const line of reverted) {
    assert.ok(stripComments(line).indexOf('2.5h') !== -1,
      'the mask check 4 uses cannot see a typed cap in: ' + line);
    assert.ok(stripCode(line).indexOf('2.5h') === -1,
      'this control no longer demonstrates the difference between the two masks');
  }
});

check('the masker cannot run away on a quote-shaped character (the real bug)', () => {
  /* This is the case that broke the first version of this file: a `//` inside a
     string literal. A regex masker deletes from the `//` to end of line,
     including the closing quote, and every quote after that is off by one --
     so it silently eats the rest of the file and every search over it passes
     for the wrong reason. Both inputs below are real shapes from this codebase.
     The invariant is length and line count: masking replaces characters, it
     never removes them. */
  const cases = [
    'var u = "https://example.com/x"; var v = 1;',
    'var s = "it\'s fine"; var t = 2;',
    'var p = "C:\\\\path\\\\to"; var q = 3;'
  ];
  for (const probe of cases) {
    const masked = stripCode(probe);
    assert.strictEqual(masked.length, probe.length,
      'masking changed the length of: ' + probe + '  -> ' + masked);
    assert.strictEqual((masked.match(/\n/g) || []).length, (probe.match(/\n/g) || []).length,
      'masking changed the line count of: ' + probe);
  }
});

check('no carrier loses text to the masker (guards check 4 against a vacuous pass)', () => {
  /* The invariant that catches the collapse: masking is a substitution, so the
     masked file is exactly as long as the real one and has as many lines. The
     old inline regexes failed this on module2_generator.js (1980 -> 417) and on
     module6_triggers.js (4995 -> 1658), which is why check 4 was passing for
     the wrong reason. Verified against every shipped file, not just carriers,
     so a file that grows this construct later is caught on the next run. */
  const files = fs.readdirSync(INSPECT).filter((f) => f.endsWith('.js'));
  const unsound = [];
  for (const f of files) {
    const a = audit(fs.readFileSync(path.join(INSPECT, f), 'utf8'), f);
    if (!a.ok) unsound.push(a.problems.join('; '));
  }
  assert.deepStrictEqual(unsound, [],
    'the masker is unsound on ' + unsound.length + ' of ' + files.length
    + ' shipped files, so every check that searches masked text is unreliable:\n       '
    + unsound.join('\n       '));
});

check('the stale phrases are gone from code in every file that carried them', () => {
  /* stripComments, NOT stripCode, and the control below is why. A typed cap
     lives INSIDE a string literal -- `"• 1-2 = Low Energy (0.5x duration, 2.5h
     daily cap)\n"` -- so a masker that removes strings removes the evidence.
     MEASURED: with stripCode here, reverting the energy dropdown in
     module6_triggers.js and the manual line in Module7_dashboard.js left this
     check GREEN; only section 5's consumer regex noticed. Comments must still
     be masked, or the docblock in rules.js that explains this whole fix reads
     as a regression. */
  const phrases = [
    '2.5h daily cap', '5.0h daily cap', '5.5h–6.0h daily cap',
    '(2.5h cap', '(5.0h cap', '(2.5h to 6.0h)'
  ];
  const carriers = ['module2_generator.js', 'module6_triggers.js',
                    'Module7_dashboard.js', 'rules.js'];
  const found = [];
  for (const f of carriers) {
    const code = stripComments(fs.readFileSync(path.join(INSPECT, f), 'utf8'));
    for (const p of phrases) {
      if (code.indexOf(p) !== -1) found.push(f + ': ' + p);
    }
  }
  assert.deepStrictEqual(found, [],
    'these files still type a cap as text, so it will not follow the setting:\n       '
    + found.join('\n       '));
});

check('no shipped file types ANY of the derived text as a literal', () => {
  /* The list above is the text this codebase USED TO ship, so it catches a
     revert to the old wording -- which is what a staging does, and what a
     careless merge would do. It cannot catch a fresh copy of the CURRENT
     wording, because it does not know what that is. This check does: it asks
     the renderer for all four surfaces and requires that none of them appears
     as a literal in any shipped file.

     It cannot go stale, and it is what caught the guarded-gap this suite had
     until a staging found it: reverting the card's one-line summary to a typed
     string left every other check green, because no phrase in the list above
     happened to appear in `1-2 Low | 3 Normal | 4-5 High`. */
  const derived = [].concat(e.guide, [e.summary], e.menu.map((m) => m.label), [e.range])
    .filter((s) => s.length >= 12);
  const files = fs.readdirSync(INSPECT).filter((f) => f.endsWith('.js'));
  const found = [];
  for (const f of files) {
    const text = stripComments(fs.readFileSync(path.join(INSPECT, f), 'utf8'));
    for (const s of derived) {
      if (text.indexOf(s) !== -1) found.push(f + ': ' + s);
    }
  }
  assert.deepStrictEqual(found, [],
    'the text the renderer produces is typed out literally in a shipped file, so that '
    + 'copy will not follow the settings:\n       ' + found.join('\n       '));
});

/* ── 5 ─────────────────────────────────────────────────────────────────── */
console.log('\n5. One definition, four consumers');

check('describeEnergyLevels is defined once and called by every consumer', () => {
  const files = fs.readdirSync(INSPECT).filter((f) => f.endsWith('.js'));
  const defs = files.filter((f) => /function describeEnergyLevels\s*\(/.test(
    fs.readFileSync(path.join(INSPECT, f), 'utf8')));
  assert.deepStrictEqual(defs, ['rules.js'],
    'the renderer is defined in ' + defs.join(', ') + '; two definitions of one '
    + 'concept is this codebase\'s most common defect, and a second one would '
    + 'drift from the first');

  /* Every pattern listed must be present. The card has THREE surfaces and all
     three are named: it was `energy.guide.join` alone until a staging reverted
     the one-line summary to a typed string and nothing went red -- the footer
     still derived, so the file-level check passed while half the card had gone
     back to quoting numbers the engine no longer applies. */
  const consumers = {
    'module2_generator.js': [/energy\.guide\.join/, /energy\.summary/],
    'module6_triggers.js': [/describeEnergyLevels\(\)\.menu/],
    'Module7_dashboard.js': [/describeEnergyLevels\(\)\.range/]
  };
  const missing = [];
  for (const f of Object.keys(consumers)) {
    const text = stripComments(fs.readFileSync(path.join(INSPECT, f), 'utf8'));
    for (const re of consumers[f]) {
      if (!re.test(text)) missing.push(f + ' ' + re);
    }
  }
  assert.deepStrictEqual(missing, [],
    'these consumers no longer derive their text:\n       ' + missing.join('\n       '));
});

check('the card resolves the guide once, not once per branch', () => {
  const src = stripCode(fs.readFileSync(path.join(INSPECT, 'module2_generator.js'), 'utf8'));
  const n = (src.match(/describeEnergyLevels\(\)/g) || []).length;
  assert.strictEqual(n, 1,
    'describeEnergyLevels() is called ' + n + ' times in module2_generator.js; the '
    + 'point of resolving it once is that the five HUD branches cannot disagree '
    + 'about the numbers they print');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
