/**
 * test_runway_single_source.js
 * -----------------------------------------------------------------------
 * "How many days of runway does this deadline get?" must have ONE answer, and
 * every part of the app that asks must get that same answer.
 *
 * The defect this guards was measured before the fix with
 * `_probe_runway_default.js` (retired alongside it to
 * `scratch/retired_backend/`, since it reproduced the converter's arithmetic):
 * `upsertAssignmentRecord`'s default record
 * shape carried the literal `runwayDays: 7`, and `getAssignmentRecord` is a raw
 * `JSON.parse` with no normalisation — so that literal was PERSISTED onto every
 * record created through the calendar, because the injector's patch never
 * mentions the field. A truthy stored 7 then short-circuited the whole
 * computation in the reader that consumed it:
 *
 *   exam, est 20h:   resolveExamRunwayDays -> 20 days, the reader used 7
 *   assignment, 30h: computed               -> 18 days, the reader used 7
 *
 * That also defeated the exam estimate fix upstream: the estimate was corrected
 * to reach `resolveExamRunwayDays`, and the reader then ignored its answer.
 *
 * The reason this file exists rather than a comment: the stored default is
 * invisible to every grep for the resolver's name, and identical to the
 * registry default (7) at shipped settings — the same "a second NAME for the
 * same concept" trap that hid the injector's `DEFAULT_EST_HOURS`. Only driving
 * the record path and comparing the reader's number against the resolver's can
 * catch it.
 *
 * WHAT CHANGED ON 2026-09-21, and why this file is shorter than it was. The
 * reader in that story was `module4_converter.js`, retired to
 * `scratch/retired_backend/`. It PLACED the work, so two of the three sections
 * here measured ITS arithmetic — lifting the runway block out of its source
 * with `extractFn` and driving that lifted text inside the vm, precisely so the
 * test could not assert against a transcription of its own. That machinery is
 * gone with the file, because there is no engine equivalent to lift: the engine
 * computes its own deadline runup internally and never calls
 * `resolveExamRunwayDays`. A driver kept for code that does not exist is the
 * exact failure the removed comment warned about — "a driver that has stopped
 * keeping up with the code it drives".
 *
 * The checks WITHDRAWN with it, so the drop from ELEVEN to SIX is accounted for
 * rather than silent -- eleven being what this file ran before the retirement
 * and six being what it runs now, which the label list below accounts for
 * exactly, one for one:
 *
 *   'an exam's converter runway IS resolveExamRunwayDays's answer'
 *   'a big exam is still capped by the window, not by a stored default'
 *   'an assignment gets its computed runway, not a flat 7'
 *   'an explicit runwayDays in the patch is honoured'
 *   'the runway block was located in module4_converter.js'
 *
 * WHAT SURVIVES IS THE HALF THAT WAS NEVER ABOUT THE CONVERTER:
 *
 *   1. the record does not STORE a runway it did not choose. This is the
 *      original defect, and it lives entirely inside `upsertAssignmentRecord` /
 *      `getAssignmentRecord`, both live and both shipped.
 *   2. every live reader of the stored field still tolerates its absence. A
 *      record with no runwayDays is only safe because the readers guard it.
 *   3. the number the app SHOWS comes from the shared resolver — the projection
 *      in `module6_triggers.js`, also live.
 *
 * Recorded here so it is not rediscovered as a surprise: because the engine
 * does not consult `resolveExamRunwayDays`, the setting still moves what the
 * app SAYS about an exam and no longer moves where the work goes. That gap is
 * asserted where a reader looking for it would look —
 * `test_inspector_controls_wired.js` — and described in the retirement README.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');
// `module4_chunker.js` stood in this list to supply `pomodoroRhythmFor`, which
// only the withdrawn converter section needed. Nothing left here reads from it.
const FILES = ['rules.js', 'assignment_state.js'];

let passed = 0;
let failed = 0;
function check(label, fn) {
  try {
    fn();
    passed++;
    console.log('  ok   ' + label);
  } catch (e) {
    failed++;
    console.log('  FAIL ' + label);
    console.log('       ' + (e && e.message ? e.message : e));
  }
}

const store = {};
const props = {
  getProperty: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
  setProperty: (k, v) => { store[k] = String(v); },
  deleteProperty: (k) => { delete store[k]; },
  getKeys: () => Object.keys(store),
  getProperties: () => Object.assign({}, store)
};
global.PropertiesService = { getScriptProperties: () => props, getDocumentProperties: () => props, getUserProperties: () => props };

const ctx = vm.createContext({
  console, PropertiesService: global.PropertiesService, Logger: { log: () => {} },
  Utilities: {
    formatDate: (d) => new Date(d).toISOString(), sleep: () => {},
    newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
  },
  Session: { getScriptTimeZone: () => 'Europe/Stockholm' },
  Date, Math, JSON, Object, Array, String, Number, isNaN, parseFloat, parseInt
});
FILES.forEach((f) => vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f }));
const run = (expr) => vm.runInContext(expr, ctx);

// The injector's own patch shape (module3_injector.js:80-93): estHours IS set,
// runwayDays is NOT mentioned. If this ever gains a runwayDays, the fixture is
// no longer modelling the path under test.
function injectorPatch(id, kind, estHours, course) {
  return run(`upsertAssignmentRecord(${JSON.stringify(id)}, {
    taskListId: null, taskId: null,
    kind: ${JSON.stringify(kind)}, course: ${JSON.stringify(course)},
    title: ${JSON.stringify(kind === 'exam' ? 'Tentamen i Matris' : 'Inlamning 3')},
    dueAt: new Date(Date.now() + 30 * 86400000).toISOString(),
    estHours: ${estHours}, estHoursWasDefaulted: true, hardness: 'hard',
    cognitiveLoad: ${JSON.stringify(kind === 'exam' ? 'high' : 'medium')},
    placeholderEventIds: [], deepWorkEventIds: []
  })`);
}

/* THE CONVERTER'S RUNWAY ARITHMETIC WAS LIFTED HERE, and it is gone with the
   file. Three things stood in this space -- `converterRunwaySlice()`, the
   `RUNWAY_SLICE` it built at load, and `converterRunway(id)` which ran that
   slice inside the vm against a real record. They existed so the checks below
   measured the converter's own lines rather than a transcription of them, and
   they did that job well. There is simply nothing left to measure: the engine
   does not compute a runway through `resolveExamRunwayDays`, so an engine-side
   equivalent would be a test asserting a behaviour no shipped code performs. */

console.log('\n--- 1. the record does not store a runway it did not choose ---');
check('a record created the way the injector creates one stores no runwayDays', () => {
  const rec = injectorPatch('evt-r1', 'deadline', 30, 'Prestanda');
  assert.strictEqual(rec.estHours, 30, 'the fixture must carry its estimate through');
  assert.ok(!rec.runwayDays,
    'the record stores runwayDays=' + JSON.stringify(rec.runwayDays) + '. A stored truthy runway '
    + 'short-circuits the reader\'s `rec.runwayDays || ...`, so this one value decides how many '
    + 'days of the calendar the deadline occupies no matter what the resolvers say. It must be '
    + 'absent so the `||` falls through.');
});
check('and the same for an exam', () => {
  const rec = injectorPatch('evt-r2', 'exam', 20, 'Matris');
  assert.ok(!rec.runwayDays,
    'an exam record stores runwayDays=' + JSON.stringify(rec.runwayDays) + ', which is what let a 7 '
    + 'override the 20-day runway its own estimate resolves to.');
});

console.log('\n--- 2. every live reader of the stored field tolerates its absence ---');
// This check used to name two readers and now names one. The converter held the
// other `rec.runwayDays ||` and it is retired; the projection at
// `module6_triggers.js:5302` is the reader that survives, and it is the one that
// decides the number on the legacy-assignment list. If its guard ever goes, an
// absent runwayDays stops falling through to the resolver's answer and becomes
// NaN -- which is the same class of silent wrong number section 1 is about.
check('the surviving reader keeps the guarded fall-through', () => {
  const trig = fs.readFileSync(path.join(INSPECT, 'module6_triggers.js'), 'utf8');
  assert.ok(/var runwayDays = rec\.runwayDays \|\| resolvedRunway/.test(trig),
    'module6_triggers no longer reads the stored field as `rec.runwayDays || resolvedRunway`. If it '
    + 'was rewritten to read the field unguarded, an absent runwayDays becomes NaN; if the whole '
    + 'projection moved, retarget this check at its new home rather than deleting it -- section 1 '
    + 'stores nothing, and that is only safe while every reader has something to fall back to.');
});

console.log('\n--- 3. the number the app SHOWS comes from the same resolver ---');
// This section is structural, and says so: the projection is inline in a long
// function and cannot be lifted without its whole enclosing scope. It is still
// worth asserting, because the property that matters is that the screen asks the
// SHARED resolver -- the one the Add Exam panel already asks -- rather than
// re-deriving the number from its own literals.
check('the app\'s projection routes an exam through resolveExamRunwayDays', () => {
  const trig = fs.readFileSync(path.join(INSPECT, 'module6_triggers.js'), 'utf8');
  assert.ok(/resolveExamRunwayDays\(projPolicies, estH\)\.days/.test(trig),
    'the assignment list no longer asks the shared exam resolver, so the runway it displays is free '
    + 'to disagree with the one the Add Exam panel states.');
});
check('the projection no longer carries an exam floor of 14 or a flat 1.67', () => {
  const trig = fs.readFileSync(path.join(INSPECT, 'module6_triggers.js'), 'utf8');
  assert.ok(!/tRec\.kind === "exam" \? 14 : 7/.test(trig),
    'the compiled exam floor of 14 is back: measured before the fix, a 20h exam resolved to a '
    + '20-day runway, was shown as 14, and the placement path used 7.');
  assert.ok(!/Math\.ceil\(estH \/ 1\.67\)/.test(trig),
    'the flat 1.67h/day pacing is back — it ignores the course\'s own chunk length, which is the '
    + 'same "the screen computes in units the placer is not using" defect fixed elsewhere.');
});

check('the legacy projection reads the estimate under the name it is written with', () => {
  const trig = fs.readFileSync(path.join(INSPECT, 'module6_triggers.js'), 'utf8');
  assert.ok(/var estH = rec\.estHours \|\| rec\.totalHours/.test(trig),
    'the legacy-assignment list reads `rec.totalHours` first, but nothing writes that name on an '
    + 'assignment record — the injector, the Add Item form and `upsertAssignmentRecord` all store '
    + '`estHours`. Measured, a 30h assignment created through the calendar was read there as the '
    + 'compiled 3.0. A second NAME for one concept is invisible to a search for the first name.');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
