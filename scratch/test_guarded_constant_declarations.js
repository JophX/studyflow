/* ============================================================
   A GUARDED READ MUST HAVE SOMETHING TO GUARD
   ============================================================
   Apps Script puts every file in ONE scope, so `var X = 40;` in any shipped
   file makes `X` visible everywhere and no file ever imports anything. The
   idiom the engine uses to cope with that is the typeof guard:

     var floorMin = (typeof MIN_VIABLE_CHUNK_MIN !== 'undefined') ? MIN_VIABLE_CHUNK_MIN : 40;

   The guard exists so a file still runs when a sibling has not loaded. That is
   a real convenience and it is also the sharpest edge in this codebase, because
   the fallback is a SILENT second opinion: delete the file that declares the
   constant and the reader does not fail, does not warn, and does not log. It
   carries on with the literal, forever, and the only symptom is a number that
   is quietly wrong.

   ═══════════════════════════════════════════════════════════════════════
   THIS IS A MEASURED DEFECT CLASS HERE, NOT A HYPOTHETICAL
   ═══════════════════════════════════════════════════════════════════════

   `rules.js:1902` and `rules.js:2661` both cite `POMODORO_BREAK_MIN` by name as
   a thing that "drifting silently" cost this project real time: a per-course
   break value that the engine had stopped reading while every screen went on
   describing the plan it thought it had. `_stage_chunk_duration_readers.py`
   proved the mechanism directly — delete a declaring file and its readers fall
   back with no error anywhere.

   The removal this file was written alongside deletes `module4_chunker.js`.
   Measured before writing it, that file declares:

     · POMODORO_WORK_MIN       also declared in rules.js:2157  → survives
     · POMODORO_BREAK_MIN      declared ONLY here               → the hazard
     · SESSION_GAP_RESET_HOURS read only by this file itself    → dies with it

   So exactly one constant would have gone silent, through four readers, in
   three files. Nothing about deleting a file announces that. This suite does.

   ═══════════════════════════════════════════════════════════════════════
   THE TWO CLAIMS
   ═══════════════════════════════════════════════════════════════════════

     1. Every name read through a numeric typeof fallback is DECLARED by some
        shipped file. If it is not, the fallback is not a fallback — it is the
        value, and the guard is decoration.

     2. The fallback literal EQUALS the declared value. Two numbers for one
        concept is the same defect one step earlier: it cannot be seen until
        somebody changes one of them, and then the readers that took the guard
        disagree with the readers that took the global.

   The scan is restricted to numeric fallbacks on purpose. `typeof Clock`,
   `typeof CalendarApp` and friends are legitimately undeclared — the test
   harness and the Apps Script runtime inject them — so a blanket "must be
   declared" rule would report noise and be switched off within a week.
   A number is unambiguous: it is a value the app believes in.

   WHY THE FILE IS NAMED FOR THE FAILURE CLASS, NOT THE FEATURE
   -----------------------------------------------------------
   It is not a pomodoro test. Chunk lengths are being removed and this stays,
   because the next constant that gets guarded and then orphaned will not be a
   chunk length. `_stage_chunk_duration_readers.py` retires with the chunker;
   this is where that instrument lives now.
   ============================================================ */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'scratch_inspect');

/* Shipped files only — the same set `_digest.js` counts, so a file that ships
   is a file this reads and there is no corner of the deployment it misses. */
const SHIPPED = fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).sort();

/* A real declaration, and it has to be at COLUMN 0. Both halves of that are
   load-bearing, and both were found by running this scan against the real tree
   rather than by reasoning about it:

     · Column 0 because Apps Script's shared scope is only shared at the top
       level. `var score = 50;` inside a function is a local, and four of them
       sharing a name with a global is not a collision — measured, `score` is
       declared in three files and `NEAR_TERM_DAYS` in four, and every one but
       the top-level pair is a local.

     · Any right-hand side, not just a number, because most of this app's
       constants are tables: `EVENT_RULES`, `SCHEDULE_STATUS`, `COURSE_PRIORS`,
       `TOLERANCE_KEYWORDS`, `FATIGUE_MULTIPLIERS` are all declared at column 0
       with an object literal, and all five are read through a typeof guard.

   The self-declaring idiom (`var X = (typeof X !== 'undefined') ? X : 40;`) is
   deliberately NOT counted as a declaration: it does not create the value, it
   picks up whatever already exists, so it can never be the thing a guard
   relies on. `isNumeric` below therefore rejects it — the RHS is not a number,
   it is parenthesised code — which is what keeps `slots.js:126` and
   `module4_whitespace.js:9` classified as readers rather than as sources. */
const DECL = /^var\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

const isNumeric = (rhs) => /^-?\d+(?:\.\d+)?\s*;/.test(rhs);

/* Line endings in this tree are PER FILE and several files are still CRLF —
   `rules.js` among them. That matters more than it looks: in JavaScript `.`
   does not match `\r`, so a `(.*)$` anchored at end-of-string can never reach
   the end of a CRLF line, and every declaration in every CRLF file is silently
   invisible to the scan. Measured: with `split('\n')` this suite found 32
   declarations and not one of them was from `rules.js`, which declares
   `SETTLING_WINDOW_MS` — and the failure that produced was a confident report
   that `SETTLING_WINDOW_MS` was declared nowhere. Splitting on `\r?\n` is the
   fix, and the `\r` in the fallback terminator below is the same fix again. */
const splitLines = (src) => src.split(/\r?\n/);

/* The guard and its fallback, matched as ONE expression: optional close-paren,
   the `?`, and then the SAME bare identifier on the true branch before the `:`.

   Requiring the true branch to be the bare name is what keeps the scan honest,
   and it was added after measuring. Three shapes in this tree look like guarded
   constants and are not:

     EVENT_RULES.ASSIGNMENT.maxDailyChunks : 2   the fallback belongs to a
                                                 PROPERTY, not to EVENT_RULES
     SCHEDULE_STATUS.FEASIBLE : "FEASIBLE"       a string, and a property again
     COURSE_PRIORS.TENTAMEN.priorHours : 20.0    never reaches the `?` at all

   A looser scan reported all three, and the reported "constants" — `Logger`,
   `ScriptApp`, `PropertiesService` — are host globals that no shipped file
   declares or should. Anchoring here removes that whole class structurally,
   instead of suppressing it with a list of names to ignore. */
const GUARD_FALLBACK =
  /typeof\s+([A-Za-z_][A-Za-z0-9_]*)\s*[!=]==?\s*['"]undefined['"]\s*\)?\s*\?\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(-?\d+(?:\.\d+)?)\s*[)};,\r\n]/g;

/**
 * Every top-level `var NAME = …` in the shipped tree.
 * `value` is the number when the right-hand side is a bare literal, else null.
 * @returns {Object<string, Array<{file:string,line:number,value:number|null,rhs:string}>>}
 */
function declarations() {
  const found = {};
  for (const file of SHIPPED) {
    const lines = splitLines(fs.readFileSync(path.join(DIR, file), 'utf8'));
    lines.forEach((text, i) => {
      const m = DECL.exec(text);
      if (!m) return;
      (found[m[1]] = found[m[1]] || []).push({
        file, line: i + 1, rhs: m[2].trim(),
        value: isNumeric(m[2]) ? parseFloat(m[2]) : null
      });
    });
  }
  return found;
}

/**
 * Every `<guard> ? NAME : <number>` in the shipped tree.
 * @returns {Array<{name:string,file:string,line:number,fallback:number,snippet:string}>}
 */
function guardedReads() {
  const sites = [];
  for (const file of SHIPPED) {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');

    /* Comments carry worked examples of this idiom — the chunker's own header,
       `module5b_debt.js:1046` and `:1284`, and this file's. Unmasked they are
       indistinguishable from live code. The mask replaces comment bytes with
       spaces of the SAME LENGTH, so every offset in the masked text is still a
       valid offset in the original and line numbers need no correction. */
    const masked = src
      .replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:])\/\/[^\n]*/g, (b, keep) => keep + ' '.repeat(b.length - keep.length));

    GUARD_FALLBACK.lastIndex = 0;
    let g;
    while ((g = GUARD_FALLBACK.exec(masked)) !== null) {
      /* The true branch must be the guarded name itself. `typeof X !== 'u' ? X.y : 2`
       * is a property fallback and says nothing about X. */
      if (g[1] !== g[2]) continue;
      sites.push({
        name: g[1],
        file,
        line: masked.slice(0, g.index).split('\n').length,
        fallback: parseFloat(g[3]),
        snippet: src.split('\n')[masked.slice(0, g.index).split('\n').length - 1].trim()
      });
    }
  }
  return sites;
}

const DECLS = declarations();
const SITES = guardedReads();

let passed = 0, failed = 0;
const failures = [];
function check(label, fn) {
  try { fn(); passed++; console.log('  ok   ' + label); }
  catch (e) { failed++; failures.push(label); console.log('  FAIL ' + label + '\n        ' + e.message); }
}

console.log('\n══════════════════════════════════════════════════════════════');
console.log('🧪 TEST: EVERY GUARDED CONSTANT IS DECLARED, AND AGREES WITH ITS GUARD');
console.log('══════════════════════════════════════════════════════════════\n');

/* ── the scan is not vacuous ────────────────────────────────────────────────
   A scanner that matches nothing reports zero defects for free. These counts
   are not the contract; they are the evidence that the contract was tested. */
check('the scan sees the declarations and the guards that are really there', () => {
  assert.ok(SITES.length >= 8,
    'the scan found only ' + SITES.length + ' numeric typeof guards, so its clean bill of health '
    + 'is about a tree it is not reading — check GUARD against the real spelling');
  assert.ok(Object.keys(DECLS).length >= 20,
    'the scan found only ' + Object.keys(DECLS).length + ' declarations — DECL is not matching `var NAME = <n>;`');
});

check('and it is reading the whole shipped tree, not one file', () => {
  const files = new Set(SITES.map((s) => s.file));
  assert.ok(files.size >= 4,
    'numeric typeof fallbacks were found in only ' + files.size + ' file(s): ' + [...files].join(', '));
});

check('comments are masked, so a documented example is not read as live code', () => {
  /* The guard idiom is quoted in prose several times in this tree — the
     chunker's own header, `module5b_debt.js:1046` and `:1284`, and this file's.
     Unmasked, those lines are indistinguishable from real code and every
     constant they merely *mention* becomes a reported defect. So the check is
     that no reported site sits on a line that is wholly a comment. */
  const commentLine = new Set();
  for (const file of SHIPPED) {
    fs.readFileSync(path.join(DIR, file), 'utf8').split('\n').forEach((text, i) => {
      const t = text.trim();                 // also strips the `\r` on CRLF files
      if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) {
        commentLine.add(file + ':' + (i + 1));
      }
    });
  }
  const fromProse = SITES
    .filter((s) => commentLine.has(s.file + ':' + s.line))
    .map((s) => s.file + ':' + s.line);
  assert.deepStrictEqual(fromProse, [],
    'these sites are comment lines being scanned as code: ' + fromProse.join(', ')
    + ' — the mask is off, so every constant named in prose is a false positive');
});

/* ── CLAIM 1: the guarded name exists ───────────────────────────────────── */
check('every name behind a numeric guard is declared by some shipped file', () => {
  const orphans = SITES.filter((s) => !DECLS[s.name]);
  const unique = [...new Set(orphans.map((s) => s.name))];
  assert.deepStrictEqual(unique, [],
    'these constants are READ THROUGH A GUARD BUT DECLARED NOWHERE:\n'
    + orphans.map((s) => '          ' + s.name + '  at ' + s.file + ':' + s.line).join('\n')
    + '\n        The guard does not fall back — its literal IS the value, and it will keep\n'
    + '        being the value no matter what the rest of the app does. Either declare the\n'
    + '        constant in a file that ships, or delete the guard and read the constant\n'
    + '        directly, which turns a future deletion into a ReferenceError instead of a\n'
    + '        number nobody chose.');
});

/* ── CLAIM 2: the two numbers are one number ────────────────────────────── */
check('and its fallback literal equals the value the app actually declares', () => {
  const disagreeing = [];
  for (const s of SITES) {
    const decls = DECLS[s.name];
    if (!decls) continue;                      // reported by the claim above
    /* Every NUMERIC declaration of the name must agree with the fallback. A
       name declared twice with two different values is its own defect — which
       is why this does not simply take the first.
       Declarations whose right-hand side is a table (`EVENT_RULES`, an object)
       have no value to compare, and a numeric fallback against them is not
       reachable through this pattern anyway — `? EVENT_RULES.ASSIGNMENT.x : 2`
       is rejected by GUARD_FALLBACK, because the true branch is not the bare
       name. Those declarations are still checked by claim 1. */
    for (const d of decls) {
      if (d.value !== null && d.value !== s.fallback) {
        disagreeing.push({ s, d });
      }
    }
  }
  assert.deepStrictEqual(disagreeing.map((x) => x.s.name), [],
    'the guard and the declaration disagree — two numbers for one concept:\n'
    + disagreeing.map((x) => '          ' + x.s.name + ': ' + x.s.file + ':' + x.s.line
      + ' falls back to ' + x.s.fallback + ', but ' + x.d.file + ':' + x.d.line
      + ' declares ' + x.d.value).join('\n'));
});

check('no constant is declared twice with two different values', () => {
  /* `POMODORO_WORK_MIN` is declared in both module4_chunker.js and rules.js
     today. Both say 50, so nothing is visibly wrong — and in Apps Script the
     file that loads last wins, which means the two could be moved apart by an
     edit that looks local to one of them. This is the assertion that makes the
     duplicate visible while it is still harmless. */
  const split = [];
  for (const [name, decls] of Object.entries(DECLS)) {
    const values = [...new Set(decls.map((d) => d.value).filter((v) => v !== null))];
    if (values.length > 1) split.push({ name, decls, values });
  }
  assert.deepStrictEqual(split.map((x) => x.name), [],
    'these constants are declared with different values in different files, and which one wins\n'
    + '        depends on Apps Script load order:\n'
    + split.map((x) => '          ' + x.name + ': ' + x.decls.map((d) => d.file + ':' + d.line + ' = ' + d.value).join('  vs  ')).join('\n'));
});

/* ── what this suite is currently watching ──────────────────────────────────
   Printed, not asserted, and deliberately so. The value of a tripwire is that
   you can see it is strung where you think it is; asserting it would pin the
   tree to a shape that is scheduled to change. The proof that claim 1 can
   actually fail is `_stage_guard_declarations.py`, which deletes the declaring
   file and requires this suite to go red naming the orphan — the house
   instrument, rather than a second in-suite copy of the same logic. */
console.log('\n  watching ' + SITES.length + ' guarded reads across '
  + [...new Set(SITES.map((s) => s.file))].length + ' files, '
  + Object.keys(DECLS).length + ' declared constants\n');
for (const name of [...new Set(SITES.map((s) => s.name))].sort()) {
  const where = DECLS[name];
  const readers = SITES.filter((s) => s.name === name);
  console.log('    ' + name.padEnd(26)
    + (where ? 'declared ' + where.map((d) => d.file + ':' + d.line).join(', ')
             : '*** DECLARED NOWHERE ***')
    + '   read by ' + readers.length);
}

console.log('\n' + (failed ? '❌ ' + failed + ' FAILED, ' + passed + ' passed' : '🎉 ALL GUARD-DECLARATION TESTS PASSED (' + passed + '/' + passed + ')'));
if (failed) for (const f of failures) console.log('   - ' + f);
console.log('══════════════════════════════════════════════════════════════\n');
process.exit(failed ? 1 : 0);
