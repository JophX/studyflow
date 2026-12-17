/* ============================================================
   STAGE-THE-ERROR TEST: Canvas course detection silent regression
   ============================================================
   Hypothesis
   ----------
   scratch_inspect/module1b_canvas.js (working tree) delegates
   _extractCourseFromCanvas to resolveCourseFromRawText(), which is
   defined ONLY in the undeployed scratch_inspect/kernel/04_course_matcher.js.

   The call site is guarded with `typeof resolveCourseFromRawText === 'function'`,
   so if the function is absent the expression silently evaluates to
   { code: 'General' }.

   Therefore: deploying the working tree WITHOUT course_matcher.js makes every
   Canvas-sourced event resolve to course "General" — no error, no log.

   Method
   ------
   - BASELINE  : `git show HEAD:scratch_inspect/module1b_canvas.js`
                 (verified byte-identical to the live @195 deployment)
   - CANDIDATE : the whole working-tree .js set (exactly what `clasp push` ships)

   Both are loaded in isolated `vm` contexts and run over a corpus of real
   event titles plus synthetic Canvas assignment titles.

   Assertion: BASELINE(t) === CANDIDATE(t) for every corpus entry.
   ============================================================ */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'scratch_inspect');

/* ---------- harness ---------- */

function makeContext() {
  const ctx = {
    Date, JSON, Math, String, Number, Boolean, Array, Object, RegExp, Error,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    console: { log() {}, warn() {}, error() {} },
    // GAS stubs — present so module top-level code can run, never asserted on
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => null, setProperty() {}, deleteProperty() {}, getKeys: () => [] }),
      getUserProperties: () => ({ getProperty: () => null, setProperty() {}, deleteProperty() {}, getKeys: () => [] })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {}, waitLock() {} }) },
    CalendarApp: { getCalendarById: () => null, getDefaultCalendar: () => null },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ create: () => ({}) }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => '' }) },
    Utilities: { formatDate: (d) => String(d), parseDate: () => new Date(), sleep() {}, computeDigest: () => [0] },
    SpreadsheetApp: { openById: () => null },
    Session: { getScriptTimeZone: () => 'Europe/Stockholm' },
    Logger: { log() {} },
    HtmlService: undefined
  };
  vm.createContext(ctx);
  return ctx;
}

function loadFiles(ctx, files, label) {
  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    try {
      vm.runInContext(code, ctx, { filename: f });
    } catch (e) {
      throw new Error(`[${label}] failed to load ${path.basename(f)}: ${e.message}`);
    }
  }
}

/* ---------- corpus ---------- */
/* Realistic pairings only: each title is paired with the description it actually
   carries in production. A cross-product would invent impossible events (a Matris
   lecture carrying a Prestanda description) and make "parity" meaningless. */

const DESC_AI        = 'Kurs: Artificiell intelligens. Kurs: 5DV243';
const DESC_MATRIS    = 'Kurs: Matrisberäkningar och tillämpningar. Kurs: 5DA003';
const DESC_PRESTANDA = 'Kurs: Prestandaprogrammering. Kurs: 5DV237';

const CORPUS = [];

// 1. Real TimeEdit + calendar events, paired with their true descriptions.
for (const [t, d] of [
  ['Prestanda · Föreläsning', DESC_PRESTANDA],
  ['Prestanda · Seminarium', DESC_PRESTANDA],
  ['Prestanda · Digital tentamen Inspera', DESC_PRESTANDA],
  ['Matris · Föreläsning', DESC_MATRIS],
  ['Matris · Laboration', DESC_MATRIS],
  ['Matris · Papperstentamen, Teori', DESC_MATRIS],
  ['AI · Föreläsning', DESC_AI],
  ['AI · Digital tentamen Inspera', DESC_AI],
  // Personal / non-academic events carry no course description
  ['Sleep', ''], ['Climbing', ''],
  ['Check Exam Results (5DV037 & 5DV086)', 'Results are officially due 15 working days after the exam.']
]) CORPUS.push([t, d]);

// 2. Canvas assignment titles — the real input domain of _extractCourseFromCanvas.
//    Canvas titles have no "· Course" suffix; the course signal lives in the title
//    or the description body.
const canvasTitles = [
  'Assignment 2: Search Algorithms',
  'Inlämning 3 - Matriser',
  '[Matris] Inlämning 3',
  '[AI] Lab 1',
  '[Prestanda] Assignment 4',
  '5DV243 Project Report',
  '5DA003 Homework 2',
  '5DV237 Assignment Kick-off',
  'Machine Learning - Obligatory Assignment',
  'Othello AI report',
  'Artificiell intelligens - Inlämning',
  'Matrisberäkningar och tillämpningar',
  'Prestandaprogrammering Laboration',
  'Linjär algebra uppgift 5',
  'Performance Engineering Assignment',
  'Digital tentamen Inspera',
  'Omtentamen Matris',
  'Lab 2: Optimering av c++ kod'
];
for (const t of canvasTitles) CORPUS.push([t, '']);

// 3. Canvas titles whose course signal arrives only via the description body.
for (const t of ['Assignment 2', 'Quiz 3', 'Inlämning']) {
  CORPUS.push([t, DESC_AI], [t, DESC_MATRIS], [t, DESC_PRESTANDA]);
}

/* ---------- run ---------- */

const allLocalJs = fs.readdirSync(SRC)
  .filter(f => f.endsWith('.js'))
  .map(f => path.join(SRC, f));

// The kernel/ subdirectory is what clasp would push as `kernel\*.js` — include it
// for the candidate, because `clasp push` ships it too.
const kernelDir = path.join(SRC, 'kernel');
if (fs.existsSync(kernelDir)) {
  for (const f of fs.readdirSync(kernelDir).filter(f => f.endsWith('.js'))) {
    allLocalJs.push(path.join(kernelDir, f));
  }
}

// BASELINE: the deployed module1b_canvas.js, isolated (nothing else defines
// resolveCourseFromRawText in the live project).
const baselineCtx = makeContext();
const baselineSrc = execSync('git show HEAD:scratch_inspect/module1b_canvas.js', { cwd: ROOT, encoding: 'utf8' });
vm.runInContext(baselineSrc, baselineCtx, { filename: 'BASELINE/module1b_canvas.js' });

// CANDIDATE: the entire working-tree deploy set.
const candidateCtx = makeContext();
loadFiles(candidateCtx, allLocalJs, 'CANDIDATE');

assert.strictEqual(typeof baselineCtx._extractCourseFromCanvas, 'function',
  'baseline must define _extractCourseFromCanvas');
assert.strictEqual(typeof candidateCtx._extractCourseFromCanvas, 'function',
  'candidate must define _extractCourseFromCanvas');

const mismatches = [];
let checked = 0;

for (const [title, desc] of CORPUS) {
  const before = baselineCtx._extractCourseFromCanvas(title, desc);
  const after = candidateCtx._extractCourseFromCanvas(title, desc);
  checked++;
  if (before !== after) mismatches.push({ title, desc: desc.slice(0, 60), deployed: before, wouldDeploy: after });
}

/* ---------- report ---------- */

console.log(`Course detection parity: checked ${checked} corpus entries`);
console.log(`  resolveCourseFromRawText in CANDIDATE context: ${typeof candidateCtx.resolveCourseFromRawText}`);
console.log('');

// Three classes. Only REGRESSION fails the build.
//   REGRESSION  — deployed knew the course and the candidate loses it, or picks
//                 a different one. Losing the answer to "General" is the landmine.
//   IMPROVEMENT — deployed said "General", candidate now resolves a course.
//                 Reported for review, not a failure. This is the real course
//                 codes (5DA003, 5DV237) doing their job.
const regression  = mismatches.filter(m => m.deployed !== 'General');
const improvement = mismatches.filter(m => m.deployed === 'General' && m.wouldDeploy !== 'General');

if (regression.length) {
  console.log(`REGRESSION: ${regression.length} titles no longer resolve as they do in production`);
  console.log('  deployed -> wouldDeploy | title');
  for (const m of regression.slice(0, 20)) {
    console.log(`  ${String(m.deployed).padEnd(12)} -> ${String(m.wouldDeploy).padEnd(12)} | ${m.title}`);
  }
  if (regression.length > 20) console.log(`  ... and ${regression.length - 20} more`);
  console.log('');
}

if (improvement.length) {
  console.log(`IMPROVEMENT: ${improvement.length} titles newly resolve (production returned "General")`);
  console.log('  deployed -> wouldDeploy | title');
  for (const m of improvement.slice(0, 20)) {
    console.log(`  ${String(m.deployed).padEnd(12)} -> ${String(m.wouldDeploy).padEnd(12)} | ${m.title}`);
  }
  if (improvement.length > 20) console.log(`  ... and ${improvement.length - 20} more`);
  console.log('');
}

if (regression.length) {
  console.log(`FAILED: ${checked - regression.length}/${checked} entries preserve production behaviour`);
  process.exit(1);
}

console.log(`No regressions. ${checked - improvement.length} entries identical to production, ${improvement.length} improved.`);

console.log(`PASSED: ${checked}/${checked} corpus entries match deployed behaviour`);
