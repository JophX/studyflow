/**
 * module6_triggers.gs — Master Pipeline & Background Automation Engine
 */

/**
 * Single Master Pipeline Function:
 * Executes the entire multi-horizon system end-to-end in strict architectural order:
 * 1. Syncs 6+ months of lectures from TimeEdit, ingests the Canvas LMS feed,
 *    then self-heals duplicates across the 120-day semester horizon
 * 2. Anchors near-term [PRE-READ] & [REVIEW] lecture satellites (3-day rolling window)
 * 3. Syncs Tasks & reconciles deadlines
 * 4. Runs the autonomous scheduling engine — THE SOLVE, and the only one
 * 5. Reconciles Schedule Debt & Triage state
 * then prunes completed assignments past retention and caches the cockpit state.
 *
 * The order is load-bearing, and the numbering is not decoration. Stage 2 anchors
 * satellites BEFORE Stage 4 measures whitespace, because an anchor written after
 * the scheduler has allocated minutes is competing for minutes it already handed
 * out. Stage 4 is reached by every path that reaches Stage 1 -- it is the single
 * solve, and it is why no earlier stage re-runs the engine.
 *
 * Two of these lines used to say something else, and both were false: stage 3
 * promised "📌 Reserve placeholders" and stage 4 "Converts near-term placeholders
 * into 50m [DEEP WORK] chunks". The reserve design is retired (the engine deletes
 * legacy reserve events), and near-term conversion was the file that went with it.
 */

// Node.js environment bridge
if (typeof require !== 'undefined') {
  try {
    var _rules = require('./rules.js');
    for (var _k in _rules) {
      if (typeof global !== 'undefined' && typeof global[_k] === 'undefined') {
        global[_k] = _rules[_k];
      }
    }
  } catch(e) {}
}

var MAX_PIPELINE_EXECUTION_BUDGET_MS = 270000; // 4.5 minutes (leaves 1.5m safety margin before GAS 6m hard abort)

/* The pipeline runs inside one read snapshot (P2-2b), RE-READ at every stage boundary so a write another execution
   makes during a multi-minute run is seen by the next stage. Body: _runFullSystemPipelineUnscoped. */
function runFullSystemPipeline(opts) {
  if (typeof withReadSnapshot !== 'function') return _runFullSystemPipelineUnscoped(opts);
  return withReadSnapshot(function () { return _runFullSystemPipelineUnscoped(opts); });
}

function _runFullSystemPipelineUnscoped(opts) {
  var startMs = Date.now();
  var startStage = (opts && opts.stage) ? parseInt(opts.stage, 10) : 1;
  var examsSyncedThisRun = false;
  Logger.log("=========================================");
  Logger.log("🚀 EXECUTING SMART TIME-BLOCKING MASTER PIPELINE (Stage " + startStage + "/5)");
  Logger.log("=========================================");

  /* WILL THE NEXT STAGE FIT, NOT ONLY "IS THERE TIME LEFT" (2026-10-02, production, seen the first morning runs were
     recorded: the 07:15 run reached stage 5 at 3 min 26 s, under the 4.5 min line, started it, and was stopped at Apps
     Script's six minutes inside it: refreshDebtState alone takes 75 s, then the prune and the cockpit cache. Owed time,
     the inbox and the prune did not run, and the run left no record). Each stage's last duration is kept
     (PIPELINE_STAGE_MS); a stage starts only if what is used plus what it took last time stays under 5.5 min, else
     the pipeline continues from it in a new execution a minute later. Stage 5 counts the prune and the cache too. */
  var STAGE_DEFAULT_MS = { 2: 60000, 3: 60000, 4: 120000, 5: 150000 };
  var HARD_LIMIT_MS = 330000;
  var stageMs = {};
  try { stageMs = JSON.parse(((typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties().getProperty("PIPELINE_STAGE_MS") : null) || "{}") || {}; } catch (eSm) { stageMs = {}; }
  var stageT0 = startMs;
  function noteStage(n) {
    var took = Date.now() - stageT0;
    stageT0 = Date.now();
    stageMs[n] = took;
    try { if (typeof PropertiesService !== "undefined") PropertiesService.getScriptProperties().setProperty("PIPELINE_STAGE_MS", JSON.stringify(stageMs)); } catch (eNs) {}
  }
  function isBudgetExceeded(nextStage) {
    var used = Date.now() - startMs;
    if (used > MAX_PIPELINE_EXECUTION_BUDGET_MS) return true;
    if (!nextStage) return false;
    var expect = Number(stageMs[nextStage]) > 0 ? Number(stageMs[nextStage]) * 1.2 : (STAGE_DEFAULT_MS[nextStage] || 60000);
    return used + expect > HARD_LIMIT_MS;
  }

  function schedulePipelineContinuation(nextStage) {
    Logger.log("⏳ [BUDGET GUARD] Pipeline approaching 4.5m limit. Scheduling automatic continuation trigger for Stage " + nextStage + " in 1 minute.");
    var props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
    if (props) {
      props.setProperty("PIPELINE_CONTINUATION_STAGE", String(nextStage));
      props.setProperty("PIPELINE_CONTINUATION_SCHEDULED_AT", new Date().toISOString());
    }
    if (typeof ScriptApp !== "undefined" && ScriptApp.newTrigger) {
      ScriptApp.newTrigger('runPipelineContinuation')
               .timeBased()
               .after(60 * 1000)
               .create();
    }
  }

  // Stage 1: TimeEdit Sync, Canvas Ingest & Self-Healing Deduplication
  if (startStage <= 1) {
    try {
      Logger.log("1/5 Running TimeEdit 6-Month Sync...");
      syncTimeEdit();
    } catch(e) { Logger.log("⚠️ TimeEdit Sync Warning: " + e); }

    /* CANVAS MOVED HERE from `runMorningPipeline`, which was its only pipeline
       caller. Retiring that body without moving this would have stopped Canvas
       ingestion outright, and nothing would have reported it: no trigger fails,
       no stage throws, the run just silently knows about fewer assignments.

       It sits BEFORE the dedup pass, which is the opposite of the order the
       morning pipeline used -- and that order was the defect. Canvas writes
       [DEADLINE] events; dedup then ran first, so anything Canvas created
       waited a full day for its duplicate check while `injectAssignment` and
       `syncCalendarExamsAndTasks` were both writing records for it. Ingest,
       then clean up what you ingested.

       The `Clock.isSimulation()` guard is carried over unchanged: a simulated
       run must not reach the network. */
    try {
      if (typeof syncCanvasFeed === 'function' && (typeof Clock === 'undefined' || !Clock.isSimulation())) {
        Logger.log("1a/5 Running Canvas LMS Feed Sync...");
        syncCanvasFeed();
      }
    } catch(e) { Logger.log("⚠️ Canvas Sync Warning: " + e); }

    try {
      if (typeof cleanupAllDuplicates === 'function') {
        Logger.log("1b/5 Running Full-Horizon Self-Healing Deduplication...");
        // the pipeline refreshes the cockpit cache once, at its end or at a checkpoint; the dedup pass's own
        // refresh here was a second 28-day cockpit build per run (probe_p6_io.js)
        cleanupAllDuplicates(null, null, { cockpitRefreshedByCaller: true });
        examsSyncedThisRun = true;   // it ends in syncCalendarExamsAndTasks; stage 4 need not repeat it (F-45)
      }
    } catch(e) { Logger.log("⚠️ Deduplication Warning: " + e); }

    noteStage(1);
    if (isBudgetExceeded(2)) {
      schedulePipelineContinuation(2);
      try { if (typeof prewarmCockpitCache === "function") prewarmCockpitCache(); } catch (ePw) {}   // this execution ends here
      return { status: "checkpoint", stage: 1, nextStage: 2, elapsedMs: Date.now() - startMs };
    }
  }

  // Stage 2: Near-Term Lecture Satellites (Pre-Reads & Reviews)
  /* Re-engaged 2026-09-21. This stage used to be silenced whenever
     USE_NEW_SCHEDULING_ENGINE was on: it logged "bypassing legacy generator,
     deferred to Stage 4" and generated nothing. The flag was set on the
     assumption that the task scheduler would place the pre-reads, and it does
     not -- satellites are ANCHORS, not study blocks, and the engine has no
     notion of them.

     The order is the whole point. Stage 4 measures open whitespace and packs
     task chunks into it; a 📖 Pre-Read or 🔁 Review written after that is
     competing for minutes the scheduler has already handed out, so it either
     lands on top of a planned block or cannot be placed at all. Anchoring
     first makes the satellites part of the day the engine then plans around.

     The `typeof` fallback below is not dead code: the dev sandbox
     (src/server/backendEngine.ts) does not load module2_generator.js, so in
     that one environment neither name exists and the stage is a no-op. */
  if (typeof refreshReadSnapshot === 'function') refreshReadSnapshot();
  if (startStage <= 2) {
    try {
      Logger.log("2/5 Syncing Lecture Satellites (Pre-Reads & Reviews)...");
      if (typeof syncLectureSatellites === 'function') {
        syncLectureSatellites();
      } else if (typeof generateNearTermStudyBlocks === 'function') {
        generateNearTermStudyBlocks();
      }
    } catch(e) { Logger.log("⚠️ Satellite Sync Warning: " + e); }

    noteStage(2);
    if (isBudgetExceeded(3)) {
      schedulePipelineContinuation(3);
      try { if (typeof prewarmCockpitCache === "function") prewarmCockpitCache(); } catch (ePw) {}   // this execution ends here
      return { status: "checkpoint", stage: 2, nextStage: 3, elapsedMs: Date.now() - startMs };
    }
  }

  // Stage 3: Sync Tasks & Deadlines
  if (typeof refreshReadSnapshot === 'function') refreshReadSnapshot();
  if (startStage <= 3) {
    try {
      Logger.log("3/5 Syncing Tasks & Processing Deadlines...");
      if (typeof syncAssignmentState === 'function') {
        syncAssignmentState();
      }
      /* `processDeadlineEvents()` stood here, gated on `!USE_NEW_SCHEDULING_ENGINE`.
         It scanned for `[DEADLINE]`/`[EXAM]` titles and injected any with no
         record yet. `syncCalendarExamsAndTasks` does that job now, and does it
         better: it gates on the Event Types `createsWork` table instead of a
         word list -- the old `\bdeadline\b` regex admitted "FINAL DEADLINE:
         Antagning.se: Spring 2027 Application" as a five-hour assignment while
         never ingesting "Rapport" or "Projektarbete" -- and it dedupes on a
         canonical signature. Retired to
         scratch/retired_backend/legacy_deadline_injector_fragment.js. */
    } catch(e) { Logger.log("⚠️ Deadline/Task Sync Warning: " + e); }

    noteStage(3);
    if (isBudgetExceeded(4)) {
      schedulePipelineContinuation(4);
      try { if (typeof prewarmCockpitCache === "function") prewarmCockpitCache(); } catch (ePw) {}   // this execution ends here
      return { status: "checkpoint", stage: 3, nextStage: 4, elapsedMs: Date.now() - startMs };
    }
  }

  // Stage 4: Autonomous Scheduling Engine
  if (typeof refreshReadSnapshot === 'function') refreshReadSnapshot();
  if (startStage <= 4) {
    try {
      Logger.log("4/5 Running Autonomous Scheduling Engine...");
      if (typeof runNewSchedulingEngine === 'function') {
        var engineOpts = {};
        if (opts) for (var ok in opts) if (Object.prototype.hasOwnProperty.call(opts, ok)) engineOpts[ok] = opts[ok];
        if (examsSyncedThisRun) engineOpts.examsSynced = true;
        engineOpts.cockpitRefreshedByCaller = true;   // this pipeline refreshes the cache once, at its end
        if (typeof engineOpts.deadlineMs !== 'number') engineOpts.deadlineMs = startMs + MAX_PIPELINE_EXECUTION_BUDGET_MS;
        runNewSchedulingEngine(engineOpts);
      }
    } catch(e) { Logger.log("⚠️ Scheduler Warning: " + e); }

    noteStage(4);
    if (isBudgetExceeded(5)) {
      schedulePipelineContinuation(5);
      // the engine left the cache to this pipeline's end, which is now a later execution: refresh it here
      try { if (typeof prewarmCockpitCache === "function") prewarmCockpitCache(); } catch (ePw) {}
      return { status: "checkpoint", stage: 4, nextStage: 5, elapsedMs: Date.now() - startMs };
    }
  }

  // Stage 5: Reconcile Debt & Triage
  if (typeof refreshReadSnapshot === 'function') refreshReadSnapshot();
  if (startStage <= 5) {
    try {
      Logger.log("5/5 Reconciling Schedule Debt & Triage...");
      if (typeof refreshDebtState === 'function') {
        /* Stage 4 above IS the placement: `runNewSchedulingEngine` states
           each course's debt as a task and commits it with everything
           else, so stage 5 must not place it again. The engine is the one
           allocator; this stage reconciles and reports. */
        refreshDebtState({ skipPlacement: true });
      }
    } catch(e) { Logger.log("⚠️ Debt/Triage Engine Warning: " + e); }
  }

  // Stage 5.5: Retention housekeeping
  /* The 30-day completed-assignment prune lived only in `runMorningPipeline`.
     It is not part of reconciling debt, so it is not inside Stage 5; it runs
     after it so the prune cannot delete a record the debt pass is reading.
     The other caller is the manual `prune_state` apiCall action, which is a
     person asking for it, not a schedule -- without this line nothing pruned
     completed assignments on a timetable at all, and the sharded record store
     would grow without bound. */
  try {
    if (typeof pruneCompletedAssignments === 'function') pruneCompletedAssignments(30);
  } catch(e) { Logger.log("⚠️ Assignment Pruning Warning: " + e); }

  // Clear any continuation checkpoint upon successful full run
  var propsClean = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
  if (propsClean) {
    propsClean.deleteProperty("PIPELINE_CONTINUATION_STAGE");
    propsClean.deleteProperty("PIPELINE_CONTINUATION_SCHEDULED_AT");
  }

  Logger.log("=========================================");
  // Pre-compute and cache the fresh cockpit state for instant WebApp hydration
  try {
    if (typeof prewarmCockpitCache === "function") {
      prewarmCockpitCache();   // the 28-day key the page reads, after a fresh epoch (F-34)
      Logger.log("⚡ [COCKPIT CACHE] Pre-computed fresh cockpit state for instant WebApp hydration.");
    } else if (typeof computeAndCacheCockpitState === "function") {
      computeAndCacheCockpitState();
    }
  } catch (cacheErr) {
    Logger.log("⚠️ [COCKPIT CACHE] Pre-compute warning: " + cacheErr);
  }

  if (startStage <= 5) noteStage(5);   // stage 5 with the prune and the cache: what a continuation must leave room for
  Logger.log("✅ MASTER PIPELINE RUN COMPLETE (Elapsed: " + Math.round((Date.now() - startMs)/1000) + "s)");
  Logger.log("=========================================");
  return { status: "complete", elapsedMs: Date.now() - startMs };
}

/**
 * Trigger handler for continuation runs scheduled by the execution budget guard.
 * Cleans up old one-shot triggers to prevent trigger leakage.
 */
function runPipelineContinuation() {
  Logger.log("🔄 [PIPELINE CONTINUATION] Resuming pipeline from saved checkpoint...");
  var props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
  var nextStage = 1;
  if (props) {
    var savedStage = props.getProperty("PIPELINE_CONTINUATION_STAGE");
    if (savedStage) nextStage = parseInt(savedStage, 10);
  }

  // Clean up any one-shot continuation triggers so they don't accumulate
  if (typeof ScriptApp !== "undefined" && ScriptApp.getProjectTriggers) {
    try {
      var triggers = ScriptApp.getProjectTriggers();
      for (var i = 0; i < triggers.length; i++) {
        if (triggers[i].getHandlerFunction() === "runPipelineContinuation") {
          ScriptApp.deleteTrigger(triggers[i]);
        }
      }
    } catch(e) { Logger.log("⚠️ Continuation trigger cleanup warning: " + e); }
  }

  // recorded like every scheduled run (a continuation is one: a sync or a long morning run hands over to it)
  return (typeof opsRecordRun === 'function')
    ? opsRecordRun('runPipelineContinuation', { triggerUid: 'continuation' }, function () { return runFullSystemPipeline({ stage: nextStage }); })
    : runFullSystemPipeline({ stage: nextStage });
}

// ════════════════════════════════════════════════════════════════
// NEW SCHEDULING ENGINE ORCHESTRATOR & OPERATIONAL CUTOVER UTILITIES
// ════════════════════════════════════════════════════════════════

/**
 * runNewSchedulingEngine — Thin I/O orchestrator for the pure scheduling engine.
 * 
 * Executes the complete Stage 3 scheduling lifecycle:
 * 1. On-demand calendar scan for the planning horizon (~300ms, zero cache), from
 *    24h in the past so blocks that started earlier today stay visible.
 * 2. Maps it inline, preserving lastUpdatedMs for the drag check and dropping
 *    all-day events, then builds the capacity vector via buildCapacityVector().
 * 3. Reads open tasks from sharded TASK:<id> storage and existing sessions from SESSION:<id>.
 * 4. Calls pure computeSchedule(...) — zero side effects, virtual-clock testable.
 * 5. Dry-run guard: If opts.dryRun === true, logs complete plan and exits without mutations.
 * 6. Acquires ScriptLock (15s timeout) for write phase.
 * 7. Deletions & updates: Re-fetches each target event by ID, verifies getLastUpdated() against
 *    the snapshot value. If student dragged/edited on phone mid-pipeline, marks locked:true and skips!
 * 8. New blocks: Creates events with per-event try/catch and immediately checkpoints SESSION:<id>.
 *    If block 2 fails, block 1 is checkpointed; next run resumes without duplicating!
 * 9. Commits LAST_DEFICIT_TELEMETRY and flight plan to PropertiesService.
 * 10. Releases lock in finally block.
 *
 * @param {Object} [opts] - Execution options
 * @param {boolean} [opts.dryRun] - If true, calculate and log plan without mutating calendar or properties
 * @returns {Object} { status: 'complete'|'dry_run'|'busy'|'error', plan: Object, created: number }
 */
/* Runs inside one read snapshot (withReadSnapshot, assignment_state.js; P2-2b): its per-item readers cost memory
   lookups instead of a property round trip each. The body is _runNewSchedulingEngineUnscoped. */
/* THE LOCK COMES BEFORE THE READ (F-24). The lock used to be taken at Step 6, after tasks, sessions and the
   calendar had been read and the plan computed, so a task deleted or a second run finished in between was
   planned from the stale read (and the read snapshot below memoises those reads, so a re-read inside it would
   see the same stale values). A writing run now holds the script lock for its whole read-plan-write cycle and
   hands the body `lockHeld`, the flag it already honours for callers that locked first. A dry run writes
   nothing and takes no lock. */
/* ── THE REPLAN GIVES WAY TO A WAITING SAVE (S11, 2026-11-11) ─────────────────────────────────────────────────────
   A save made during a replan waited out the whole 30-60 s run and then answered busy (the tap was lost). A writer that
   waits for the lock says so (sfSignalWriterWaiting, assignment_state.js), and a replan the app asked for
   (opts.yieldToWriters: the rebalance action) checks at its safe points and stops there:
     - before it writes any of its plan (after the work-graph pass, after the calendar read, around computing the plan):
       nothing of the plan is written, the lock is released, the save runs;
     - between two calendar writes (Steps 7-9): each block is checkpointed as it is written (the F-47 budget stop makes
       the same cut), so the next run plans again from the truth and writes the rest.
   Every write still happens under the one lock, so no update is lost between the replan and the save (the F-24 reason
   the lock covers the read). The reply says `yielded: true`, and the app replans again once the save is in. The scope,
   the no-starvation count and the follow-up are sfYieldScope's (assignment_state.js, S11b): any run reached through
   the app's entries gives way (an action that replans inline too); time-driven runs (the morning pipeline) never do. */
function _EngineYield() { this.engineYield = true; }
/* One script-cache read (~10-30 ms), asked only at the phase points and once per calendar write (each ~0.3-1 s). */
function _engineShouldYield() {
  return typeof sfShouldYield === 'function' && sfShouldYield();
}
/* Is this run one that may give way at all (an app-asked run holding its own lock)? */
function _SF_YIELD_ON() { return typeof _SF_YIELD !== 'undefined' && !!(_SF_YIELD && _SF_YIELD.on); }
/* Where a replan's time went, for the rebalance reply (S11b): the time since the last mark, added to a phase. */
var _SF_PHASES = null;
function sfPhaseMark(name) {
  if (!_SF_PHASES) return;
  var t = Date.now();
  _SF_PHASES.ms[name] = (_SF_PHASES.ms[name] || 0) + (t - _SF_PHASES.last);
  _SF_PHASES.last = t;
}

function runNewSchedulingEngine(opts) {
  opts = opts || {};
  var lock = null;
  if (!opts.dryRun && !opts.lockHeld && typeof LockService !== 'undefined') {
    lock = LockService.getScriptLock();
    var got = false;
    try { got = lock.tryLock(15000); } catch (eLock) { Logger.log("⚠️ Could not acquire ScriptLock: " + eLock); }
    if (!got) {
      Logger.log("⚠️ Scheduling engine lock contention. Skipping this run; will retry on next trigger.");
      return { status: "busy" };
    }
    var held = {};
    for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) held[k] = opts[k];
    held.lockHeld = true;
    opts = held;
  }
  /* THE WORK GRAPH FIRST (W1): every run plans the current truth. Passport items that became work, exams joined to
     their sitting, removed items closed: all settled before the engine reads, in the same (write-through) snapshot so
     it costs no extra reads. A failure never stops the plan. */
  var wgFirst = function () {
    if (opts.dryRun || opts.skipWorkGraph === true || typeof reconcileWorkGraph !== 'function') return;
    sfPhaseMark('engineLockWait');
    try { reconcileWorkGraph({ lockHeld: !!(lock || opts.lockHeld) }); } catch (eWg) { Logger.log("⚠️ work graph skipped: " + eWg); }
    sfPhaseMark('workGraph');
    if (_engineShouldYield()) throw new _EngineYield();
    try { if (typeof wgClearDoubleCountedDebt === 'function') wgClearDoubleCountedDebt(); } catch (eOd) { Logger.log("⚠️ overdue debt sweep skipped: " + eOd); }
    /* THE EXAM DECISIONS TOO (Q27/Q28): what the student said about their exams is put back if anything undid it, and the
       passport follows, before the plan reads -- on every replan, not only on a timetable read. The engine already holds the
       script lock; the depth tells withLock inside not to wait for it again. */
    if (typeof reconcileExams === 'function') {
      var held = !!(lock || opts.lockHeld) && typeof _SCRIPT_LOCK_DEPTH === 'number';
      if (held) _SCRIPT_LOCK_DEPTH++;
      try { reconcileExams(); } catch (eEx) { Logger.log("⚠️ exam reconcile skipped: " + eEx); }
      finally { if (held) _SCRIPT_LOCK_DEPTH--; }
    }
    sfPhaseMark('exams');
    if (_engineShouldYield()) throw new _EngineYield();
  };
  /* Whether this run gives way to a waiting save (_engineShouldYield): a writing run asked for by the app
     (yieldToWriters, or any run inside an app call: sfIsAppCall). That includes a run under the caller's lock
     (lockHeld): a stuck reflection places its catch-up through the whole engine after its own change is saved, and
     stopping the engine there lets the caller finish and let go. The lock this run holds IS the script lock, so code
     inside it that asks for the lock (withLock) runs at once instead of waiting on itself (_SCRIPT_LOCK_DEPTH). */
  var mayYield = !opts.dryRun && !!(lock || opts.lockHeld) && (opts.yieldToWriters === true || (typeof sfIsAppCall === 'function' && sfIsAppCall()));
  var depthHeld = !!lock && typeof _SCRIPT_LOCK_DEPTH === 'number';
  if (depthHeld) _SCRIPT_LOCK_DEPTH++;
  var body = function () {
    try {
      if (_engineShouldYield()) throw new _EngineYield();   // a writer already waiting: not even the work-graph pass
      if (typeof withReadSnapshot !== 'function') { wgFirst(); return _runNewSchedulingEngineUnscoped(opts); }
      return withReadSnapshot(function () { wgFirst(); return _runNewSchedulingEngineUnscoped(opts); });
    } catch (eY) {
      if (!(eY && eY.engineYield)) throw eY;
      Logger.log("⏸️ Replan gave way to a waiting save before writing its plan; it runs again after it.");
      return { status: "yielded", yielded: true, created: 0, stoppedEarly: true };
    }
  };
  try {
    return (typeof sfYieldScope === 'function') ? sfYieldScope(mayYield, body) : body();
  } finally {
    if (depthHeld) _SCRIPT_LOCK_DEPTH--;
    if (lock) { try { lock.releaseLock(); } catch (eRel) {} }
  }
}

function _runNewSchedulingEngineUnscoped(opts) {
  opts = opts || {};
  var engineStartedMs = Date.now();   // real time, not Clock: the write budget is about the execution limit
  var isDryRun = !!opts.dryRun;
  /* ── Compaction (opt-in) ──
     A run-scoped flag carried on the caller's bag, NOT a stored setting. The
     Rebalance button sends no `compact` and gets the engine it always got; the
     Compact button sends `{compact:true}` and gets one whose existing blocks may
     be re-timed. Reading it from `opts` rather than from the policy bag is
     deliberate -- `_mergePolicies` copies every key it is handed, so a stored
     `compact` would be a decision one run takes on behalf of every later one. */
  var compactMode = !!opts.compact;
  // before this run writes anything: make sure the property store has room (module5a_reflections.js storageGuard)
  if (!isDryRun && typeof storageGuard === 'function') {
    try { storageGuard(); } catch (eGuard) { Logger.log("⚠️ storage guard: " + eGuard); }
  }
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var nowMs = now.getTime();
  var policies = (typeof buildPlannerPolicyBag === 'function') ? buildPlannerPolicyBag()
               : (typeof resolvePolicy === 'function') ? resolvePolicy() : null;
  var horizonDays = (policies && policies.PLANNING_HORIZON_DAYS) || (typeof GLOBAL_DEFAULTS !== 'undefined' && GLOBAL_DEFAULTS.PLANNING_HORIZON_DAYS) || 35;
  var materializationHours = (policies && policies.MATERIALIZATION_HORIZON_HOURS)
    || (typeof GLOBAL_DEFAULTS !== 'undefined' && GLOBAL_DEFAULTS.MATERIALIZATION_HORIZON_HOURS)
    || 72;
  var calendar = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

  Logger.log("=========================================");
  Logger.log("⚙️ RUNNING NEW SCHEDULING ENGINE" + (isDryRun ? " [DRY RUN / OBSERVE ONLY]" : ""));
  Logger.log("=========================================");

  // ── Step 1 & 2: Authoritative Live Calendar Scan with Drag-Check Parity ──
  /* This scan replaced a call to `buildCapacityVectorForCalendar`. Two things
     about the replacement are load-bearing, and both were measured:

     1. `lastUpdatedMs` MUST be carried through. module6_triggers.js:307 builds
        the engine's snapshot with
            lastKnownUpdated: liveEv ? liveEv.lastUpdatedMs : sess.lastKnownUpdated
        -- a ternary on `liveEv` being TRUTHY, not on the property existing. Since
        `liveEv` is an object that branch is always taken, so an omitted field
        yields `undefined` and does NOT fall back to the session value. That
        silently disarms drag detection in `_reconcileExistingBlocks`, whose
        branch-2 check is gated on this field: a block the student moved by hand
        stops being recognised as theirs and the next rebalance may relocate or
        delete it. Nothing logs an error -- the guard just goes quiet.

     2. All-day events must be dropped. A birthday or public holiday is not
        available study minutes, and feeding one into buildCapacityVector spends
        the day's capacity on a block that is not there.

     The window opens 24h BEFORE now, not at now, so blocks that started earlier
     today are still visible to the reconciler rather than looking user-deleted. */
  var scanStart = new Date(nowMs - 24 * 3600000);
  var lastScanEvents = [];
  var lastScanEndMs = nowMs;
  var writtenEvents = [];
  var sessionsInScan = [];
  function scanCalendarEvents(days) {
    var rawEvents = [];
    lastScanEndMs = nowMs + days * 86400000;
    try {
      rawEvents = calendar.getEvents(scanStart, new Date(lastScanEndMs)) || [];
    } catch(eScan) {
      Logger.log("⚠️ Calendar scan error in runNewSchedulingEngine: " + eScan);
    }
    lastScanEvents = rawEvents;   // the calendar mirror (Step 9b) projects these, so it reads no calendar of its own

    var calendarEvents = [];
    // a lecture the student chose to skip is free time (skippedLectureIdSet, assignment_state.js)
    var skippedLec = (typeof skippedLectureIdSet === 'function') ? skippedLectureIdSet() : {};
    for (var csi = 0; csi < rawEvents.length; csi++) {
      var ev = rawEvents[csi];
      // 1. Never treat all-day events as busy time slices
      if (typeof ev.isAllDayEvent === 'function' && ev.isAllDayEvent()) continue;
      if (ev.isAllDay === true) continue;
      if (skippedLec[typeof ev.getId === 'function' ? ev.getId() : ev.id]) continue;

      var title = typeof ev.getTitle === 'function' ? ev.getTitle() : (ev.title || '');
      var s = typeof ev.getStartTime === 'function' ? ev.getStartTime().getTime() : new Date(ev.start).getTime();
      var e = typeof ev.getEndTime === 'function' ? ev.getEndTime().getTime() : new Date(ev.end).getTime();
      var isStudy = isStudyBlockTitle(title);

      // 2. CRITICAL: Preserve lastUpdatedMs so write-side drag detection remains active!
      var lastUpdatedMs = typeof ev.getLastUpdated === 'function'
        ? ev.getLastUpdated().getTime()
        : (ev.lastUpdatedMs || nowMs);

      calendarEvents.push({
        id: typeof ev.getId === 'function' ? ev.getId() : ev.id,
        title: title,
        startMs: s,
        endMs: e,
        lastUpdatedMs: lastUpdatedMs,
        isStudyBlock: isStudy
      });
    }
    /* A paused day (pause_today, reversible.js) is busy from the pause to midnight. It is a store record rather than
       a calendar event, so it is added here: the all-day "Day Off" banner is skipped by rule 1 above. */
    if (typeof pausedWindowsBetween === 'function') {
      pausedWindowsBetween(scanStart.getTime(), nowMs + days * 86400000).forEach(function (pw) {
        calendarEvents.push({ id: pw._eventId, title: 'Paused', startMs: pw.start, endMs: pw.end, lastUpdatedMs: nowMs, isStudyBlock: false });
      });
    }
    /* A SESSION IS BUSY TIME (Q96): a workshop or seminar from the course plan is on the calendar after this run (Step 9d),
       and its time is kept free in this one already, so the first plan after the AI added it is not laid over it. */
    if (typeof passportSessionsBetween === 'function') {
      try {
        sessionsInScan = passportSessionsBetween(scanStart.getTime(), nowMs + days * 86400000);
        sessionsInScan.forEach(function (ss) {
          calendarEvents.push({ id: 'session:' + ss.key, title: ss.title, startMs: ss.startMs, endMs: ss.endMs, lastUpdatedMs: nowMs, isStudyBlock: false });
        });
      } catch (eSess) { Logger.log("⚠️ Passport sessions not read: " + eSess); }
    }
    /* THE MIDDAY RESET IS BUSY TIME (Q128, focus_day.js): with "Shape each day for focus" each day's reset (lunch, a
       coffee nap, a walk) is placed between the fixed events above and kept free of study, like a paused day. */
    if (typeof focusDayPlanningEvents === 'function') {
      try { calendarEvents = calendarEvents.concat(focusDayPlanningEvents(scanStart.getTime(), nowMs + days * 86400000, calendarEvents, policies)); }
      catch (eFd) { Logger.log("Focus day not shaped: " + eFd); }
    }
    /* THE DAILY REVIEW AND WEEKLY CHECK-IN ARE BUSY TIME TOO (S08b, routines.js): placed before ordinary work. */
    if (typeof routinePlanningEvents === 'function') {
      try { calendarEvents = calendarEvents.concat(routinePlanningEvents(scanStart.getTime(), nowMs + days * 86400000, calendarEvents, policies)); }
      catch (eRt) { Logger.log("Routines not placed: " + eRt); }
    }
    return calendarEvents;
  }
  var calendarEvents = scanCalendarEvents(horizonDays);

  // Auto-sync calendar exams & deadlines into TASK:<id> storage before scheduling
  /* `examsSynced` is set by runFullSystemPipeline when its stage 1 (cleanupAllDuplicates, which ends in this same
     sync) ran earlier in the same execution: syncing again read the same 120 days a third time (F-45). Any other
     caller syncs here, as before. */
  if (typeof syncCalendarExamsAndTasks === 'function' && !opts.examsSynced) {
    try { syncCalendarExamsAndTasks(calendar, horizonDays); } catch(e) {}
  }

  sfPhaseMark('calendarRead');
  if (!isDryRun && _engineShouldYield()) throw new _EngineYield();
  // ── Step 3: Read tasks & existing session records from sharded storage ──
  var openTasks = (typeof listOpenTaskRecords === 'function') ? listOpenTaskRecords() : [];
  /* An exam the student moved to its resit, whose resit has no date yet, waits (the course passport's hold,
     passport_state.js): with no date the engine would pace it "as soon as it fits" at the daily maximum, the
     opposite of spreading the same work over the longer runway. Once the resit is dated, the task carries that date
     and is planned again. */
  openTasks = openTasks.filter(function (t) { return !(t && t.passport && t.passport.hold === true); });
  /* OPTIONAL WORK IS NOT PLANNED (Q97, the student: 'mandatory and non mandatory ones'): a bonus task or a recommended
     reading stays on the list and on its checklist; it is planned only while the student chose to focus on it. */
  openTasks = openTasks.filter(function (t) {
    return !(t && t.optional === true && t.focusOpen !== true && !(Number(t.focusUntilMs) > nowMs) && !(Number(t.doTodayMs) > 0 && Number(t.doTodayMs) > nowMs - 86400000));
  });
  var allSessions = (typeof listAllSessionRecords === 'function') ? listAllSessionRecords() : [];

  /* Catch-up debt is a task in this list, not a second pass after it.
   *
   * It used to be placed by `scheduleDebtCatchupBlocks`, which ran its own day
   * loop with its own pacing counters and its own `calendar.createEvent` after
   * this function had already committed a plan. Both read the calendar, so
   * neither double-booked the other -- but the week got two allocations instead
   * of one, and `scratch/_probe_dual_scheduler_overlap.js` measures the cost:
   * with a fixed five afternoons of whitespace and 40h of demand between them,
   * whichever loop ran second found less room, so the same day, demand and
   * capacity produced two different plans.
   *
   * Appending the debt tasks here is what makes it one allocation. They are
   * ranked by the same `workRankFor` ladder, paced by the same per-day caps and
   * placed by the same `_findBestSlot` against the same capacity vector as the
   * assignment they are competing with -- so "catch-up or coursework" is now a
   * comparison the ranker makes once, rather than an accident of call order. */
  if (typeof debtTasksForEngine === 'function') {
    try {
      openTasks = openTasks.concat(debtTasksForEngine(opts));
    } catch (eDebt) {
      /* Debt is an addition to the plan, not the plan. A malformed debt record
         must not cost the student their coursework blocks, so this degrades to
         "no debt this run" and says so. */
      Logger.log("⚠️ Could not gather catch-up debt for the engine: " + eDebt);
    }
  }

  /* THE HORIZON IS DECIDED BEFORE THE CAPACITY VECTOR IS BUILT. (F-26)
     `computeSchedule` widens PLANNING_HORIZON_DAYS during a dense exam wave
     (applyDynamicHorizon), but the vector it plans against used to be built
     here from the UNWIDENED horizon before the tasks were even read. The
     widening then changed the explanation and nothing else: the days it
     added had no whitespace in the vector, so no block could land on them.
     The same function now decides the horizon for both, from the same tasks,
     and the calendar is re-read out to that horizon when it grew. */
  if (typeof applyDynamicHorizon === 'function' && typeof detectExamDensity === 'function' && policies) {
    try {
      var widened = applyDynamicHorizon(policies, detectExamDensity(nowMs, openTasks, policies));
      if (widened && widened.PLANNING_HORIZON_DAYS > horizonDays) {
        horizonDays = widened.PLANNING_HORIZON_DAYS;
        calendarEvents = scanCalendarEvents(horizonDays);
      }
    } catch (eHz) {
      Logger.log("⚠️ Could not apply the exam-wave horizon before the capacity scan: " + eHz);
    }
  }

  var capacityVector = [];
  if (typeof buildCapacityVector === 'function') {
    capacityVector = buildCapacityVector(calendarEvents, nowMs, horizonDays, policies);
  }

  // Reconcile existing blocks from session records + self-heal directly from live calendar
  var existingBlocks = [];
  var tombstones = [];
  var seenBlockIds = {};
  /* A batch of blocks found gone in one run is the app's doing, not the student (computeSchedule Step 1b,
     MASS_VANISH_MIN): such records, written before that rule, are not tombstones either. One run writes its deletions
     within seconds, so records whose deletedAt lie within two minutes of the next are one batch. */
  var massVanishMin = (typeof SE_DEFAULTS !== 'undefined' && SE_DEFAULTS.MASS_VANISH_MIN) || 4;
  var inVanishBatch = {};
  (function () {
    var del = allSessions.filter(function (vs) { return vs && vs.status === 'user_deleted' && typeof vs.deletedAt === 'number'; })
      .sort(function (a, b) { return a.deletedAt - b.deletedAt; });
    for (var vi = 0; vi < del.length;) {
      var vj = vi + 1;
      while (vj < del.length && del[vj].deletedAt - del[vj - 1].deletedAt <= 120000) vj++;
      if (vj - vi >= massVanishMin) for (var vm = vi; vm < vj; vm++) inVanishBatch[del[vm].id] = true;
      vi = vj;
    }
  })();

  for (var s = 0; s < allSessions.length; s++) {
    var sess = allSessions[s];
    if (sess.status === 'user_deleted' || sess.status === 'engine_deleted' || sess.status === 'vacated') {
      // A slot the student deleted stays empty until it has passed (F-27; computeSchedule's Step 1b).
      if (sess.status === 'user_deleted' && !inVanishBatch[sess.id] && typeof sess.startMs === 'number' && typeof sess.endMs === 'number' && sess.endMs > nowMs) {
        tombstones.push({ id: sess.id, taskId: sess.taskId, startMs: sess.startMs, endMs: sess.endMs });
      }
      // ...and so does a slot the student pushed a block out of (defer_session, 2026-10-02): the same statement
      if (sess.status === 'vacated' && sess.taskId && typeof sess.startMs === 'number' && typeof sess.endMs === 'number' && sess.endMs > nowMs) {
        tombstones.push({ id: null, taskId: sess.taskId, startMs: sess.startMs, endMs: sess.endMs });
      }
      continue;
    }
    /* ONLY A RECORD THAT STANDS FOR A CALENDAR BLOCK IS AN EXISTING BLOCK. A block the engine wrote carries
       its own `id` (the calendar event id). A manual-debt record has no event at all, and a satellite
       (pre-read/review) record names its event as `eventId` but has no `id`; both used to be handed to the
       engine as blocks, reached its "the user deleted this block" branch, and produced a deletion with no
       blockId on EVERY run -- which the executor turned into a getEventById(undefined) lookup each time.
       They are bookkeeping, not blocks. (F-28; pinned by probe_f28_session_records_not_blocks.js) */
    if (!sess || !sess.id) continue;
    /* HISTORY IS NOT INPUT (2026-09-27, found by living the week forward). The calendar is read from 24 h before now,
       so a block that ended before that has no live event to be found -- and the reconciler read "no event" as "the
       student deleted it": every past block, done or not, was re-filed as user_deleted, so yesterday's ticks
       vanished from the record and a missed day looked like a deliberate deletion. A block that ended before the scan
       window is history: left exactly as it is, and not handed to the planner. */
    if (typeof sess.endMs === 'number' && sess.endMs < nowMs - 24 * 3600000) continue;
    var liveEv = null;
    for (var ce = 0; ce < calendarEvents.length; ce++) {
      if (calendarEvents[ce].id === sess.id) {
        liveEv = calendarEvents[ce];
        break;
      }
    }
    seenBlockIds[sess.id] = true;
    /* STORED, NOT LIVE (F-20). The engine's drag check compares the live event against what the engine last
       wrote, and the session record is where it wrote it. This block used to carry the live event's position
       and stamp as the "stored" ones, so the reconciler compared the calendar with itself and no drag was ever
       seen: a block the student moved stayed unlocked and could be compacted or trimmed. The record's own
       values are sent; the live values reach the reconciler through `calendarEvents`, and it adopts the live
       position for planning. A record written before these fields existed falls back to the live values,
       which is the old behaviour (no drag seen) rather than a false one. */
    existingBlocks.push({
      id: sess.id,
      taskId: sess.taskId,
      startMs: (typeof sess.startMs === 'number') ? sess.startMs : (liveEv ? liveEv.startMs : sess.startMs),
      endMs: (typeof sess.endMs === 'number') ? sess.endMs : (liveEv ? liveEv.endMs : sess.endMs),
      status: sess.status,
      locked: !!sess.locked,
      lastKnownUpdated: sess.lastKnownUpdated || (liveEv ? liveEv.lastUpdatedMs : null),
      createdAt: (typeof sess.createdAt === 'number') ? sess.createdAt : null,
      title: liveEv ? liveEv.title : sess.title
    });
  }

  // SELF-HEALING FALLBACK: If calendar has StudyFlow blocks not in allSessions, ingest them
  for (var cbi = 0; cbi < calendarEvents.length; cbi++) {
    var cEv = calendarEvents[cbi];
    if (seenBlockIds[cEv.id]) continue;
    var t = cEv.title || '';
    var isStudy = /🎯|\[DEEP WORK\]|\[STUDY\]|\[PRE-READ\]|\[REVIEW\]/i.test(t) || isCatchUpBlockTitle(t);
    if (isStudy) {
      // Find matching open task by course or title
      var matchedTaskId = null;
      for (var ti = 0; ti < openTasks.length; ti++) {
        var ot = openTasks[ti];
        if (ot.title && t.indexOf(ot.title) !== -1) {
          matchedTaskId = ot.id;
          break;
        }
      }
      existingBlocks.push({
        id: cEv.id,
        taskId: matchedTaskId || '__inferred__',
        startMs: cEv.startMs,
        endMs: cEv.endMs,
        status: 'active',
        locked: false,
        lastKnownUpdated: cEv.lastUpdatedMs || nowMs,
        title: t
      });
      seenBlockIds[cEv.id] = true;
    }
  }

  // ── Step 4: Pure computeSchedule calculation ──
  var scheduleCalculator = (typeof computeSchedule === 'function')
    ? computeSchedule
    : (typeof require !== 'undefined' ? require('./scheduling_engine.js').computeSchedule : null);

  if (!scheduleCalculator) {
    Logger.log("❌ computeSchedule function not found!");
    return { status: "error", message: "computeSchedule not found" };
  }

  sfPhaseMark('readTasks');
  if (!isDryRun && _engineShouldYield()) throw new _EngineYield();
  var schedulePlan = scheduleCalculator({
    nowMs: nowMs,
    /* THE WRITE WINDOW IS A SETTING, NOT A 72.
       This was the literal `nowMs + 72 * 3600000`. `MATERIALIZATION_HORIZON_HOURS`
       is a primary registry row with a store, a range and a default of 72, and
       `plan_explainer.js:176` already tells the user that this engine "honours
       the <setting>h write window" -- so the screen was stating a setting the
       code never read, which is the app's oldest way of lying. Resolved the same
       way `horizonDays` above is resolved, from the policy bag the caller
       already built, so the default is unchanged and the knob now reaches.
       It also decides how far ahead catch-up debt may be written, which is why
       it matters here: with the debt door delegating below, this is the only
       write horizon in the scheduler. */
    materializationHorizonMs: nowMs + materializationHours * 3600000,
    capacityVector: capacityVector,
    tasks: openTasks,
    existingBlocks: existingBlocks,
    tombstones: tombstones,
    calendarEvents: calendarEvents,
    policies: policies,
    /* The one run-scoped input on this call. `computeSchedule` reads it from
       `input`, never from `policies`, for the reason stated at the top of this
       function. */
    compact: compactMode,
    trace: (typeof opts.trace === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.trace)) ? opts.trace : !!opts.trace,
    /* TODAY'S PACE (2026-09-27) capped today only; since Q103 the pace is the day's limit on EVERY day, applied in the
       planner's bag (buildPlannerPolicyBag, resolvePlanPace), and Rest is today's PAUSE: record. Nothing extra for
       today: a second, today-only cap is how the pill and the plan came to disagree on every later day. */
    todayCapMin: null
  });

  Logger.log("📊 Schedule Plan: " + schedulePlan.newBlocks.length + " new blocks, " +
             schedulePlan.updates.length + " updates, " +
             schedulePlan.deletions.length + " deletions. Deficit: " +
             (schedulePlan.deficitTelemetry && schedulePlan.deficitTelemetry.hasDeficit ? schedulePlan.deficitTelemetry.deficitChunks + " chunks" : "None"));

  // ── Step 5: Dry-Run Guard ──
  if (isDryRun) {
    Logger.log("🔍 [DRY RUN] Observe-only run complete. Zero mutations applied.");
    for (var di = 0; di < schedulePlan.newBlocks.length; di++) {
      var nb = schedulePlan.newBlocks[di];
      Logger.log("  [DRY RUN PROPOSED BLOCK] " + nb.title + " | " + new Date(nb.startMs).toLocaleString() + " - " + new Date(nb.endMs).toLocaleTimeString());
    }
    return {
      status: "dry_run",
      plan: schedulePlan,
      schedResult: Object.assign({}, schedulePlan, { capacityVector: capacityVector }),
      newBlocks: schedulePlan.newBlocks,
      capacityVector: capacityVector,
      elapsedMs: Date.now() - nowMs
    };
  }

  /* ── Step 6: Acquire Lock for mutations ──
   *
   * `opts.lockHeld` means the caller already owns the ScriptLock. That is
   * the case when `scheduleDebtCatchupBlocks` delegates here: it is reached
   * from locking entry points (`refreshDebtState`, `applyInstantReflection`)
   * and has never taken a lock of its own. Asking for the same lock again
   * would either deadlock or -- worse, because it is silent -- return false
   * and turn a lock the caller holds into "placed nothing". Releasing is
   * skipped with it: whoever took the lock is the one who gives it back. */
  var lock = null;
  var hasLock = false;
  if (opts.lockHeld) {
    hasLock = true;
  } else if (typeof LockService !== 'undefined') {
    lock = LockService.getScriptLock();
    try {
      hasLock = lock.tryLock(15000);
    } catch(eLock) {
      Logger.log("⚠️ Could not acquire ScriptLock: " + eLock);
    }
    if (!hasLock) {
      Logger.log("⚠️ Scheduling engine lock contention. Skipping write; will retry on next trigger.");
      return { status: "busy" };
    }
  }

  /* the plan is made and none of it written: a waiting save goes first (S11). Only a run that runNewSchedulingEngine
     or its caller locked can give way (opts.lockHeld), so this function took no lock of its own above. */
  sfPhaseMark('plan');
  if (_engineShouldYield()) throw new _EngineYield();
  var yieldedMidWrite = false;
  try {
    // ── Step 7: Apply deletions with Write-Side Concurrency & Drag Check ──
    for (var d = 0; d < schedulePlan.deletions.length; d++) {
      if (_engineShouldYield()) { yieldedMidWrite = true; break; }
      var del = schedulePlan.deletions[d];
      try {
        /* A block the reconciler already found missing from the calendar is not looked up again: getEventById can
           answer with the DELETED event, whose changed timestamp then read as "the student dragged it" -- the block
           was locked instead of recorded as deleted, and found missing again on every run (2026-09-27, production:
           a whole afternoon kept empty). */
        var evDel = (del.reason === 'user_deleted_reconcile' || del.reason === 'vanished') ? null : calendar.getEventById(del.blockId);
        if (evDel) {
          var currentUpdatedMs = evDel.getLastUpdated().getTime();
          // Write-Side Concurrency Guard (Directive R9 Q2):
          // If the student dragged or edited this event between step 1 snapshot and now,
          // do NOT delete or overwrite it! Mark locked in SESSION and preserve it.
          if (del.lastKnownUpdated && currentUpdatedMs !== del.lastKnownUpdated) {
            Logger.log("🛡️ [DRAG GUARD] User modified event " + del.blockId + " mid-pipeline. Skipping deletion and marking locked.");
            if (typeof upsertSessionRecord === 'function') {
              upsertSessionRecord(del.blockId, { locked: true, lastKnownUpdated: currentUpdatedMs, status: 'locked' });
            }
            continue;
          }
          evDel.deleteEvent();
        }
        /* Who removed it is recorded (F-27). Every deletion used to be filed as `user_deleted`, the engine's own
           trims and collision yields included, so a record could not tell the student's "not here" (which
           tombstones the slot) from the engine tidying up (which must not). */
        /* a block the student ticked done stays done: its event may be gone (tidied, retitled), its work is not */
        var delPrev = (typeof getSessionRecord === 'function') ? getSessionRecord(del.blockId) : null;
        if (delPrev && delPrev.status === 'completed' && typeof delPrev.endMs === 'number' && delPrev.endMs <= nowMs) continue;
        /* GONE IS NOT "THE STUDENT DELETED IT" WHEN SOMEONE ALREADY SAID WHY (F-63, 2026-10-06, production 2026-10-03
           17:08): the run read the records before taking the lock; "Do it now" then released the student's own booked
           Matris block under its new time (engine_deleted, replaced_by_choice) and deleted its event; the run, finding
           the event gone, filed it "user_deleted", which tombstones that work out of the slot. A block whose record
           already says it was removed keeps that word. */
        if ((del.reason === 'user_deleted_reconcile' || del.reason === 'vanished') && delPrev
            && (delPrev.status === 'engine_deleted' || delPrev.status === 'user_deleted' || delPrev.status === 'vacated')) continue;
        if (typeof upsertSessionRecord === 'function') {
          var delPatch = del.reason === 'user_deleted_reconcile'
            ? { status: 'user_deleted', deletedAt: Date.now(), deleteReason: del.reason }
            : { status: 'engine_deleted', deletedAt: Date.now(), deleteReason: del.reason || 'engine' };
          /* EVERY record of this block, whatever key it is stored under (2026-09-27, production: the marker went to the
             event id while the record with the block's times lived under another key, so the block was "deleted" again
             on every run and its slot was kept empty for good). */
          var delMap = (typeof getSessionMap === 'function') ? getSessionMap() : {};
          var delKeys = Object.keys(delMap).filter(function (dk) {
            var dr = delMap[dk] || {};
            return dk === del.blockId || dr.id === del.blockId || dr.eventId === del.blockId || dr.calendarEventId === del.blockId;
          });
          if (!delKeys.length) delKeys = [del.blockId];
          delKeys.forEach(function (dk) { upsertSessionRecord(dk, delPatch); });
        }
      } catch(eDel) {
        Logger.log("⚠️ Deletion error for " + del.blockId + ": " + eDel);
      }
    }

    // ── Step 8: Apply updates with Write-Side Concurrency Check ──
    for (var u = 0; !yieldedMidWrite && u < schedulePlan.updates.length; u++) {
      if (_engineShouldYield()) { yieldedMidWrite = true; break; }
      var upd = schedulePlan.updates[u];
      try {
        var evUpd = calendar.getEventById(upd.blockId);
        if (evUpd) {
          var currUpdMs = evUpd.getLastUpdated().getTime();

          /* ── A move is performed; a lock is only recorded ──
           *
           * This loop used to do one thing for every entry: write a session
           * field and leave the calendar alone. `newStatus: 'moved'` is the
           * first entry that is an instruction rather than a note, so it is
           * handled before the session write and the two are not exclusive --
           * a moved block needs BOTH the event re-timed and its record updated
           * to the new position, which is the pair `_reconcileExistingBlocks`
           * reads back next run to decide whether the student dragged it.
           *
           * The drag guard is the same one Step 7 applies to deletions, and it
           * is not optional here. The plan was computed from a snapshot taken
           * before the lock was acquired, so a student who dragged this block on
           * their phone in between has a position that is theirs, not ours;
           * overwriting it would silently undo a manual edit. On a mismatch the
           * move is abandoned and the block is marked locked instead -- the
           * block stays where the student put it, and the next run treats it as
           * immovable rather than trying again. */
          if (upd.newStatus === 'moved' && upd.newStartMs && upd.newEndMs) {
            if (upd.lastKnownUpdated && currUpdMs !== upd.lastKnownUpdated) {
              Logger.log("🛡️ [DRAG GUARD] User modified event " + upd.blockId + " mid-pipeline. Skipping compaction move and marking locked.");
              if (typeof upsertSessionRecord === 'function') {
                upsertSessionRecord(upd.blockId, { locked: true, lastKnownUpdated: currUpdMs, status: 'locked' });
              }
              continue;
            }
            try {
              evUpd.setTime(new Date(upd.newStartMs), new Date(upd.newEndMs));
            } catch (eMove) {
              Logger.log("⚠️ Compaction move failed for " + upd.blockId + ": " + eMove);
              continue;
            }
            /* Re-read: `setTime` is a write, so the event's modification stamp
               belongs to us now. Storing the pre-move stamp would make this very
               move read as a user drag on the next run. */
            try { currUpdMs = evUpd.getLastUpdated().getTime(); } catch (eStamp) {}
            if (typeof upsertSessionRecord === 'function') {
              upsertSessionRecord(upd.blockId, {
                startMs: upd.newStartMs,
                endMs: upd.newEndMs,
                lastKnownUpdated: currUpdMs,
                status: 'active'
              });
            }
            continue;
          }

          /* ── A renumber is a re-title (F-29) ──
             The engine numbers a task's live blocks in time order across runs. The title is the only place
             the number lives on the calendar, so this writes it -- unless the student edited the event after
             we last wrote it, in which case their title stands and the number waits for the next run. */
          if (upd.newStatus === 'renumbered' && upd.title) {
            if (upd.lastKnownUpdated && currUpdMs !== upd.lastKnownUpdated) {
              Logger.log("🛡️ [EDIT GUARD] " + upd.blockId + " was edited since the engine wrote it. Keeping its title.");
              continue;
            }
            try { evUpd.setTitle(upd.title); } catch (eTitle) { Logger.log("⚠️ Re-title failed for " + upd.blockId + ": " + eTitle); continue; }
            try { currUpdMs = evUpd.getLastUpdated().getTime(); } catch (eStamp2) {}
            if (typeof upsertSessionRecord === 'function') {
              upsertSessionRecord(upd.blockId, { title: upd.title, chunkNumber: upd.chunkNumber, lastKnownUpdated: currUpdMs });
            }
            continue;
          }

          if (typeof upsertSessionRecord === 'function') {
            var updRec = {
              locked: (upd.newStatus === 'locked'),
              lastKnownUpdated: currUpdMs,
              status: upd.newStatus || 'active'
            };
            /* A drag lock records where the student put the block, so the record and the calendar agree and
               the next run's drag check starts from the student's position (F-20). */
            if (upd.newStatus === 'locked') {
              try { updRec.startMs = evUpd.getStartTime().getTime(); updRec.endMs = evUpd.getEndTime().getTime(); } catch (ePos) {}
            }
            upsertSessionRecord(upd.blockId, updRec);
          }
        }
      } catch(eUpd) {
        Logger.log("⚠️ Update error for " + upd.blockId + ": " + eUpd);
      }
    }

    // ── Step 9: Apply new blocks with atomic per-event try/catch & immediate SESSION checkpoint ──
    var createdCount = 0;
    /* How many blocks this run fitted for each task. A catch-up record says how
       big the batch it came from was, and that is a fact about the task, not
       about the block carrying it: the batch account this replaces read the
       count from the placement's own block list, so all three blocks of a
       three-block placement said three. Counted here from the plan rather than
       from a loop counter, so a course that got three of the five blocks it
       wanted reports three -- the property `test_block_decisions.js` asserts. */
    var blocksPerTask = {};
    for (var bt = 0; bt < schedulePlan.newBlocks.length; bt++) {
      var btBlk = schedulePlan.newBlocks[bt];
      blocksPerTask[btBlk.taskId] = (blocksPerTask[btBlk.taskId] || 0) + 1;
    }
    /* A TIME CHECK INSIDE THE WRITE LOOP (F-47). The pipeline's 270 s budget was checked only between its stages,
       so a long plan could run into the Apps Script execution limit halfway through writing, with the rest of the
       run (telemetry, the cache refresh, the lock release) cut off. Each block is checkpointed to its session
       record as it is written, so stopping between two blocks is clean: the next run plans again and writes what
       is left. The deadline is the caller's (`opts.deadlineMs`, the pipeline's own budget), else the same budget
       counted from this run's start. */
    var writeDeadlineMs = (typeof opts.deadlineMs === 'number') ? opts.deadlineMs
      : (engineStartedMs + ((typeof MAX_PIPELINE_EXECUTION_BUDGET_MS === 'number') ? MAX_PIPELINE_EXECUTION_BUDGET_MS : 270000));
    var stoppedEarly = yieldedMidWrite, unwrittenBlocks = yieldedMidWrite ? schedulePlan.newBlocks.length : 0;
    // the words each piece of work's calendar entries carry (Q96), read once for the run
    var workNotes = null;
    try { workNotes = (typeof passportWorkNotes === 'function') ? passportWorkNotes() : null; } catch (eNotes) { workNotes = null; Logger.log("⚠️ Work notes not read: " + eNotes); }
    for (var bIdx = 0; !yieldedMidWrite && bIdx < schedulePlan.newBlocks.length; bIdx++) {
      if (_engineShouldYield()) {
        yieldedMidWrite = true; stoppedEarly = true;
        unwrittenBlocks = schedulePlan.newBlocks.length - bIdx;
        Logger.log("⏸️ Replan gave way to a waiting save: " + unwrittenBlocks + " block(s) left for the next run.");
        break;
      }
      if (Date.now() > writeDeadlineMs) {
        stoppedEarly = true;
        unwrittenBlocks = schedulePlan.newBlocks.length - bIdx;
        Logger.log("⏱️ Engine write budget reached: " + unwrittenBlocks + " block(s) left for the next run.");
        break;
      }
      var blk = schedulePlan.newBlocks[bIdx];
      try {
        var eventTitle = blk.title;
        /* A catch-up block is written with the course's own room and
           reading links, which the engine does not know and the debt
           subsystem did. Both readers answer empty on failure and both
           are allowed to throw: a block with no description is a
           scheduling result, a block that was never created is a lost
           one, so a failure here must not cost the block. */
        var blockOpts = null;
        /* WHAT TO DO, ON THE BLOCK (Q96): the work's description and every link of it and its parts, so a video to watch
           opens from the calendar app */
        if (blk.kind !== 'catchup' && workNotes && workNotes[blk.taskId]) blockOpts = { description: workNotes[blk.taskId] };
        if (blk.kind === 'catchup' && typeof _catchupDescriptionFor === 'function') {
          try {
            blockOpts = {
              description: _catchupDescriptionFor(calendar, nowMs, blk.course),
              location: _catchupLocationFor(calendar, nowMs, blk.course)
            };
          } catch (eRich) { blockOpts = null; }
        }
        /* ADOPT THE SLOT BEFORE WRITING A SECOND BLOCK INTO IT.
         *
         * A catch-up block already on the calendar at this exact start is
         * adopted -- retitled, recoloured and re-filed -- rather than written
         * a second time. The debt loop did this and it is the only part of
         * that loop that was not a scheduling decision, so it is the part
         * that had to survive the merge: without it, re-run safety rests on
         * the session record alone, and a record that went missing would
         * leave two blocks stacked in one slot. The match is tight on
         * purpose -- the same catch-up title vocabulary the debt readers
         * use, and a start within a minute. */
        var newCalEvent = null;
        if (blk.kind === 'catchup') {
          try {
            var atSlot = calendar.getEvents(new Date(blk.startMs), new Date(blk.endMs)).filter(function(ev) {
              if (ev.isAllDayEvent()) return false;
              var t = (ev.getTitle() || "").replace(/^\[TEST-[^\]]+\]\s*/i, "").trim();
              return isCatchUpBlockTitle(t)
                && Math.abs(ev.getStartTime().getTime() - blk.startMs) < 60000;
            });
            newCalEvent = atSlot[0] || null;
          } catch (eAdopt) { newCalEvent = null; }
          if (newCalEvent) {
            try { newCalEvent.setTitle(eventTitle); } catch (eAdoptTitle) {}
          }
        }
        if (!newCalEvent) {
          newCalEvent = blockOpts
            ? calendar.createEvent(eventTitle, new Date(blk.startMs), new Date(blk.endMs), blockOpts)
            : calendar.createEvent(eventTitle, new Date(blk.startMs), new Date(blk.endMs));
        }
        if (blk.color) {
          try { newCalEvent.setColor(blk.color); } catch(eColor) {}
        }
        writtenEvents.push(newCalEvent);
        var newEventId = newCalEvent.getId();
        var newUpdatedMs = newCalEvent.getLastUpdated().getTime();

        // Immediate SESSION checkpoint (Directive R9 Q3)
        if (typeof upsertSessionRecord === 'function') {
          var sessRec = {
            id: newEventId,
            /* The three fields every other record writer in this tree stamps,
               and which this one did not. They are not decoration:
               `pruneGhostCatchupRecords` looks a catch-up record up by
               `eventId` and `plannedStart`, and treats a record it cannot find
               that way as a ghost of a deleted event -- so a catch-up record
               filed without them is deleted by the next run's prune, the debt
               it repaid becomes outstanding again, and the same debt is placed
               a second time. `evictCollidedCatchupBlocks` reads `plannedStart`
               for the same reason. Measured before this fix, one course owing
               600 min with a daily cap of 2: the debt door placed three
               catch-up chunks on one Monday across two calls.
               `module2_generator` and the reflection writers both stamp these;
               the engine was the one that did not. */
            eventId: newEventId,
            plannedStart: new Date(blk.startMs).toISOString(),
            plannedEnd: new Date(blk.endMs).toISOString(),
            taskId: blk.taskId,
            title: eventTitle,
            course: blk.course,
            kind: blk.kind,
            startMs: blk.startMs,
            endMs: blk.endMs,
            // the chunks of its task this sitting holds (the planner reads it back from the length, _blockSpan)
            parts: blk.parts || 1,
            totalChunks: blk.totalChunks,
            status: 'created',
            locked: false,
            lastKnownUpdated: newUpdatedMs,
            createdAt: Date.now(),
            // why this slot, as the placer scored it; the explain panel turns the parts into words (P5-6)
            placementScore: (typeof blk.score === 'number') ? blk.score : null,
            scoreComponents: blk.scoreComponents || null
          };
          /* A catch-up block placed by this engine is the same object the debt
             subsystem used to create itself, so it has to be filed where the
             debt readers look. `sessionType` is that key: `debtTasksForEngine`
             sums a course's outstanding minutes by counting records with
             `sessionType === 'debt_catchup'`, and without this the engine would
             re-place the same debt on every run -- the blocks would exist on the
             calendar and be invisible to the ledger that says they do. Set only
             for catch-up: a study block has never carried a sessionType and
             readers that test for its absence must keep finding it absent. */
          if (blk.kind === 'catchup') {
            sessRec.sessionType = 'debt_catchup';
            /* What the block is repaying and what the placement that
               produced it fitted. Both were built by the debt loop and
               both are built here from the block's own numbers rather
               than from a loop counter, so a course that got three of
               the five blocks it wanted reports three. The debt figure
               is the task's own estimate, which for catch-up IS the
               outstanding minutes. */
            if (typeof buildPlacementAccount === 'function') {
              try {
                sessRec.placement = buildPlacementAccount('catchup_debt', {
                  debtMin: blk.taskEstMinutes || 0,
                  forCourse: blk.course
                });
              } catch (ePl) {}
            }
            if (typeof buildBlockDecisions === 'function') {
              try {
                sessRec.decisions = buildBlockDecisions([{
                  key: 'batch',
                  params: {
                    blocks: blocksPerTask[blk.taskId] || 1,
                    blockMin: Math.round((blk.endMs - blk.startMs) / 60000),
                    orphanMinutes: Math.max(0, (blk.taskEstMinutes || 0)
                      - Math.round((blk.endMs - blk.startMs) / 60000)),
                    score: (typeof blk.score === 'number') ? blk.score : null,
                    direction: blk.direction || null
                  }
                }], null);
              } catch (eDec) {}
            }
          }
          upsertSessionRecord(newEventId, sessRec);
        }
        createdCount++;
      } catch(eCreate) {
        Logger.log("⚠️ Failed to write block " + bIdx + " for task " + blk.taskId + ": " + eCreate);
        // Error on this block does NOT abort loop. Prior blocks are safely checkpointed,
        // and next run will resume cleanly without duplicating already written blocks!
      }
    }

    // ── Step 9b: The calendar mirror (Era 3, E5) ──
    /* Every StudyFlow event in the window is brought to its kind's colour and sf_kind tag, so the calendar and the
       cockpit say the same thing. It only sets colours and tags, changes nothing already right (a second run makes
       no writes) and is skipped when the write budget is spent, like the rest of this loop. */
    sfPhaseMark('blocks');
    if (!stoppedEarly && _engineShouldYield()) { yieldedMidWrite = true; stoppedEarly = true; }
    if (!stoppedEarly && typeof projectEventKinds === 'function') {
      try {
        /* Over the events the scan above already read, plus the blocks this run wrote: no second calendar read
           (probe_p6_io pins the reads per run). */
        var mirrorRes = projectEventKinds(lastScanEvents.concat(writtenEvents));
        if (mirrorRes.recoloured || mirrorRes.tagged) Logger.log("🎨 Calendar mirror: " + mirrorRes.recoloured + " recoloured, " + mirrorRes.tagged + " tagged of " + mirrorRes.owned + ".");
      } catch (eMirror) { Logger.log("⚠️ Calendar mirror skipped: " + eMirror); }
    }

    // ── Step 9c: every deadline on the calendar (2026-10-02, calendar_mirror.js mirrorTaskDeadlines) ──
    /* Work dated by the course plan gets an all-day marker on its due day, over the window this run read (no read of
       its own); markers whose work is done, removed or re-dated follow. */
    if (!stoppedEarly && _engineShouldYield()) { yieldedMidWrite = true; stoppedEarly = true; }
    if (!stoppedEarly && typeof mirrorTaskDeadlines === 'function') {
      try {
        var dlRes = mirrorTaskDeadlines(calendar, openTasks, lastScanEvents.concat(writtenEvents), scanStart.getTime(), lastScanEndMs, { notesByTask: workNotes });
        if (dlRes.created || dlRes.moved || dlRes.renamed || dlRes.removed) {
          Logger.log("⏰ Deadlines on the calendar: " + dlRes.created + " added, " + dlRes.moved + " moved, " + dlRes.renamed + " renamed, " + dlRes.removed + " removed.");
        }
      } catch (eDl) { Logger.log("⚠️ Deadline markers skipped: " + eDl); }
    }

    // ── Step 9d: every session of the course plans on the calendar (Q96, calendar_mirror.js mirrorPassportSessions) ──
    if (!stoppedEarly && _engineShouldYield()) { yieldedMidWrite = true; stoppedEarly = true; }
    if (!stoppedEarly && typeof mirrorPassportSessions === 'function') {
      try {
        var sesRes = mirrorPassportSessions(calendar, sessionsInScan, lastScanEvents.concat(writtenEvents), scanStart.getTime(), lastScanEndMs);
        if (sesRes.created || sesRes.moved || sesRes.updated || sesRes.removed) {
          Logger.log("📅 Sessions on the calendar: " + sesRes.created + " added, " + sesRes.moved + " moved, " + sesRes.updated + " updated, " + sesRes.removed + " removed (" + sesRes.onTimetable + " already on the timetable).");
        }
      } catch (eSes) { Logger.log("⚠️ Sessions skipped: " + eSes); }
    }

    // ── Step 9e: what to do, on the blocks and markers already there (Q96, calendar_mirror.js mirrorWorkNotes) ──
    if (!stoppedEarly && _engineShouldYield()) { yieldedMidWrite = true; stoppedEarly = true; }
    if (!stoppedEarly && workNotes && typeof mirrorWorkNotes === 'function') {
      try {
        // every block's record, by its event id and by the key it is filed under (one read of the records)
        var sessIdxNotes = {};
        var smNotes = (typeof getSessionMap === 'function') ? getSessionMap() : {};
        Object.keys(smNotes).forEach(function (kN) { var rN = smNotes[kN]; if (!rN) return; if (!sessIdxNotes[kN]) sessIdxNotes[kN] = rN; if (rN.eventId) sessIdxNotes[rN.eventId] = rN; });
        var wnRes = mirrorWorkNotes(lastScanEvents, workNotes, sessIdxNotes, nowMs);
        if (wnRes.written) Logger.log("📝 What to do written on " + wnRes.written + " calendar entr" + (wnRes.written === 1 ? "y." : "ies."));
      } catch (eWn) { Logger.log("⚠️ Work notes skipped: " + eWn); }
    }

    // ── Step 10: Commit Deficit Telemetry and Flight Plan to PropertiesService ──
    /* TELEMETRY CAN NEVER FAIL THE RUN. This step runs AFTER every calendar write, and it used to set three
       properties with no guard. `LAST_FLIGHT_PLAN` held an entry for every task, was read by nothing (only
       `LAST_DEFICIT_TELEMETRY` has a reader, assignment_state.js), and a property is capped at 9 KB -- so a
       big enough plan made setProperty throw at the end of a SUCCESSFUL run, skipping the cockpit-cache
       refresh below and the return value while the blocks were already on the calendar. The dead key is no
       longer written and a copy from an older build is removed (it counted against the 500 KB budget); the
       two that remain are written one at a time inside their own try, and a failure is logged, not thrown.
       Pinned by scratch/overhaul/probe_f32_flightplan.js. (F-32) */
    sfPhaseMark('mirrors');
    /* A run that gave way (S11) leaves the last complete run's outlook and stamp: it was cut short, and the replan after
       the save writes both. */
    var scriptProps = (!yieldedMidWrite && typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
    if (scriptProps) {
      try { scriptProps.deleteProperty("LAST_FLIGHT_PLAN"); } catch (fpErr) {}
      /* the outlook fits its 9 KB property (Q92): over it, nothing was saved and the screens kept the old forecast */
      try {
        var dtJson = JSON.stringify(schedulePlan.deficitTelemetry);
        if (dtJson.length > 8800 && typeof _trimDeficitTelemetry === 'function') {
          dtJson = JSON.stringify(_trimDeficitTelemetry(schedulePlan.deficitTelemetry, 8800));
          Logger.log("[ENGINE] deficit telemetry trimmed to " + dtJson.length + " chars to fit its property");
        }
        scriptProps.setProperty("LAST_DEFICIT_TELEMETRY", dtJson);
      }
      catch (dtErr) { Logger.log("[ENGINE] deficit telemetry not saved: " + dtErr); }
      try { scriptProps.setProperty("LAST_SCHEDULING_ENGINE_RUN_MS", String(Date.now())); }
      catch (rtErr) { Logger.log("[ENGINE] run timestamp not saved: " + rtErr); }
    }

    Logger.log("✅ New Scheduling Engine complete. Created " + createdCount + " blocks.");

    /* Refresh the cockpit cache before returning. Every other mutating
       path in this file invalidates it -- `:2895`, `:2982`, `:3526`,
       `:4305` -- and the engine was the one writer that did not, so the
       next `get_cockpit_state` served the PRE-mutation snapshot. It is
       cache-first keyed by day (`assignment_state.js:3585`) with a 6-hour
       TTL (`:3289`), so a Rebalance's blocks could be invisible to a
       reload for the rest of the day. The pipeline refreshes here for the
       same reason at `:215-222`; this is the same call at the same point
       in the engine's own lifecycle.

       Placed BEFORE the `return`, so it runs while the lock is still held
       and no other run can mutate between the write loop and the refresh.
       It does not itself take the ScriptLock (`assignment_state.js:3391`),
       which is what makes that safe rather than a deadlock. The dry-run
       return at `:500` and the busy return at `:532` both exit earlier, so
       a preview still writes nothing and a lock-contended run still
       refreshes nothing. */
    try {
      // the plan is all written; only the cache prewarm is left, and it can wait for a save that is waiting (S11b)
      var saveWaiting = !!(_SF_YIELD_ON() && typeof sfWriterWaiting === 'function' && sfWriterWaiting());
      if (opts.cockpitRefreshedByCaller || yieldedMidWrite || saveWaiting) {
        // the pipeline refreshes once at its end; a second 28-day build here would be the same work twice. A run that
        // gave way leaves it: the save waiting now changes the store, and the replan after it refreshes it.
      } else if (typeof prewarmCockpitCache === "function") {
        prewarmCockpitCache();
        Logger.log("⚡ [COCKPIT CACHE] Refreshed after engine run.");
      } else if (typeof computeAndCacheCockpitState === "function") {
        computeAndCacheCockpitState();
      }
    } catch (eCache) {
      Logger.log("⚠️ [COCKPIT CACHE] Post-engine refresh warning: " + eCache);
    }
    return {
      status: "complete",
      created: createdCount,
      yielded: yieldedMidWrite,
      stoppedEarly: stoppedEarly,
      unwrittenBlocks: unwrittenBlocks,
      plan: schedulePlan
    };

  } finally {
    if (hasLock && lock) {
      try { lock.releaseLock(); } catch(eRel) {}
    }
  }
}

/**
 * listLegacyPlaceholders — Step 1 of safe operational cutover (Directive R9 Q4).
 * 
 * Read-only scanner that lists every event matching legacy placeholders
 * (e.g. "📌 Reserve:", "⚡ Focus:", etc.) in the next 14 days.
 * Prints the list to Logger.log for manual inspection. Does NOT delete anything.
 *
 * @returns {Array} List of matching legacy events: [{ id, title, start, end }]
 */
function listLegacyPlaceholders() {
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var horizonEnd = new Date(now.getTime() + 14 * 24 * 3600000);
  var calendar = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

  Logger.log("🔍 [LEGACY AUDIT] Scanning for legacy placeholders between " + now.toLocaleString() + " and " + horizonEnd.toLocaleString() + "...");
  var events = [];
  try {
    events = calendar.getEvents(now, horizonEnd) || [];
  } catch(e) {
    Logger.log("⚠️ getEvents error in listLegacyPlaceholders: " + e);
    return [];
  }
  var legacyEvents = [];
  var legacyPattern = /^(📌|⚡\s*Focus:|\[PRE-READ\]|\[REVIEW\]|\[DEEP WORK\])/;

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    var title = ev.getTitle() || '';
    if (legacyPattern.test(title)) {
      legacyEvents.push({
        id: ev.getId(),
        title: title,
        start: ev.getStartTime().toISOString(),
        end: ev.getEndTime().toISOString()
      });
      Logger.log("  Found [" + (legacyEvents.length) + "]: \"" + title + "\" (" + ev.getStartTime().toLocaleString() + " - " + ev.getEndTime().toLocaleTimeString() + ")");
    }
  }

  Logger.log("📋 [LEGACY AUDIT] Found " + legacyEvents.length + " legacy placeholder events.");
  Logger.log("ℹ️ To delete these events, execute purgeLegacyPlaceholders(true) after reviewing.");
  return legacyEvents;
}

/**
 * purgeLegacyPlaceholders — Step 2 of safe operational cutover (Directive R9 Q4).
 *
 * Requires explicit confirmed === true argument to delete.
 * Deletes events matching legacy placeholder prefixes.
 *
 * @param {boolean} confirmed - Must be explicitly true to proceed with deletion
 * @returns {{ deletedCount: number, status: string }}
 */
function purgeLegacyPlaceholders(confirmed) {
  if (confirmed !== true) {
    Logger.log("⚠️ [SAFETY GUARD] Deletion blocked: You must call purgeLegacyPlaceholders(true) to confirm deletion.");
    Logger.log("ℹ️ Run listLegacyPlaceholders() first to inspect matching events.");
    return { status: "blocked", message: "Explicit confirmation (confirmed === true) required", deletedCount: 0 };
  }

  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var horizonEnd = new Date(now.getTime() + 14 * 24 * 3600000);
  var calendar = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : CalendarApp.getDefaultCalendar();

  Logger.log("🗑️ [LEGACY PURGE] Purging legacy placeholders with explicit confirmation...");
  var events = [];
  try {
    events = calendar.getEvents(now, horizonEnd) || [];
  } catch(e) {
    Logger.log("⚠️ getEvents error in purgeLegacyPlaceholders: " + e);
    return { status: "error", message: String(e), deletedCount: 0 };
  }

  var legacyPattern = /^(📌|⚡\s*Focus:|\[PRE-READ\]|\[REVIEW\]|\[DEEP WORK\])/;
  var deletedCount = 0;

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    var title = ev.getTitle() || '';
    if (legacyPattern.test(title)) {
      try {
        ev.deleteEvent();
        deletedCount++;
        Logger.log("  Deleted: \"" + title + "\"");
      } catch(e) {
        Logger.log("  ⚠️ Failed to delete event " + ev.getId() + ": " + e);
      }
    }
  }

  Logger.log("✅ [LEGACY PURGE] Successfully purged " + deletedCount + " legacy placeholder events.");
  return { status: "success", deletedCount: deletedCount };
}

/**
 * cleanupAllDuplicates — Authoritative Universal Deduplication & Pruning Pass.
 *
 * Scans and deduplicates across all layers:
 * 1. Google Calendar:
 *    - Next 35 days: groups academic events/exams/deadlines by day and clean title.
 *    - Keeps the primary event and deletes any duplicate copies.
 *    - Purges any orphaned 📌 Reserve: blocks.
 * 2. Google Tasks:
 *    - Scans 🎓 University task list.
 *    - Groups tasks by clean title.
 *    - Keeps the primary task and deletes duplicates.
 * 3. PropertiesService (TASK_INDEX & ASSIGN_INDEX):
 *    - Triggers read-time natural key deduplication via listAllTaskRecords() & listAllAssignmentRecords().
 * 4. Re-runs runNewSchedulingEngine() to freshly synchronize the calendar and flight plan.
 */
function cleanupAllDuplicates(calendar, customHorizonDays, options) {
  if (!calendar) {
    calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : (typeof CalendarApp !== "undefined" ? CalendarApp.getDefaultCalendar() : null);
  }
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var horizonDays = customHorizonDays || (typeof EVENT_RULES !== "undefined" && EVENT_RULES.SEMESTER_HORIZON_DAYS ? EVENT_RULES.SEMESTER_HORIZON_DAYS : 120);
  var horizonEnd = new Date(now.getTime() + horizonDays * 86400000);
  var stats = {
    calendarEventsPruned: 0,
    taskRecordsPruned: 0,
    placeholdersPurged: 0
  };

  // 1. Google Calendar
  if (calendar) {
    try {
      var events = calendar.getEvents(now, horizonEnd) || [];
      var seenEventGroups = {};
      var deletedEventIds = {};

      /* The events the timetable map claims: the sync owns them, and a twin of one is the copy, never it. */
      var uidMap = (options && options.uidMap) ? options.uidMap : {};
      if (Object.keys(uidMap).length === 0) {
        try { if (typeof getUidMap === "function") uidMap = getUidMap(); } catch (eUm) {}
      }
      var activeTimeEditEventIds = {};
      for (var uKey in uidMap) {
        var uEntry = uidMap[uKey];
        if (uEntry && uEntry.eventId && uEntry.status !== "CANCELLED") {
          activeTimeEditEventIds[uEntry.eventId] = uKey;
          if (uEntry.eventId.indexOf("@google.com") !== -1) {
            activeTimeEditEventIds[uEntry.eventId.replace("@google.com", "")] = uKey;
          }
        }
      }
      var isTracked = function (e) { var id = e.getId(); return !!(activeTimeEditEventIds[id] || activeTimeEditEventIds[id.replace("@google.com", "")]); };

      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        var t = ev.getTitle() || "";
        if (!t) continue;
        /* THE APP'S OWN STUDY BLOCKS ARE NEVER TWINS (2026-09-29). "🎯 Exam [Concept Synthesis] · DVG: ..." reads as an
           exam title, and since titles carry no part number (Q6) two exam-prep blocks of one exam on one day have the
           same signature: every morning all but one were deleted here, with no word to their session records, and the
           next plan run read each as "the student deleted this" and kept the work out of that time (the day came out
           in slivers). The planner owns its blocks; only it removes them. */
        if (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(t)) continue;

        // Purge legacy Reserve placeholders
        if (/📌\s*Reserve:/i.test(t)) {
          try {
            ev.deleteEvent();
            deletedEventIds[ev.getId()] = true;
            stats.placeholdersPurged++;
          } catch(e) {}
          continue;
        }

        // Deduplicate academic exams, deadlines, and classes using Canonical Signature Engine (Pass 1: Same-Day)
        /* Exams, hand-ins and lectures, asked of the type table (P3-2): its own word list was a copy of three
           types' keywords plus "deadline", which no type claims on purpose. */
        var dupCat = /\[(?:EXAM|DEADLINE|ASSIGNMENT)\]|^Exam\s*:/i.test(t) ? null : matchNamedEventType(t);
        var isAcademicEvent = !dupCat ? /\[(?:EXAM|DEADLINE|ASSIGNMENT)\]|^Exam\s*:/i.test(t)
          : (isExamTitle(t) || dupCat.createsWork === true || dupCat.canCollide === true);
        if (isAcademicEvent) {
          var groupKey = null;
          if (typeof getCanonicalAcademicSignature === 'function') {
            groupKey = getCanonicalAcademicSignature(t, ev.getStartTime());
          } else {
            var cleanTitle = t.replace(/^\[(?:DEADLINE|EXAM)\]\s*/i, '').replace(/^\[[^\]]+\]\s*/, '').replace(/#\w+/g, '').trim().toLowerCase();
            var evDay = ev.getStartTime().toISOString().slice(0, 10);
            groupKey = evDay + "::" + cleanTitle;
          }

          if (!groupKey) continue;

          /* A TWIN IS AT THE SAME TIME (2026-10-01). The signature is a day, not a time, so two lectures of one course
             on one day ("Föreläsning" 10:00 and 13:00) were one group and one of them was deleted; and the group kept
             whichever it met first, so a copy nobody's timetable claims could win over the lecture the feed maps. The
             sync then wrote the lecture again, and the copy stood beside it for good (Matris, three lectures). Now:
             events that do not overlap are not twins (a tagged [EXAM]/[DEADLINE] entry keeps the day rule it was
             written for), the event the timetable claims is always the one kept, and two it claims are both kept. */
          var groupHead = seenEventGroups[groupKey];
          if (groupHead && !/\[(?:EXAM|DEADLINE|ASSIGNMENT)\]/i.test(t + " " + (groupHead.getTitle() || ""))
              && !(ev.getStartTime().getTime() < groupHead.getEndTime().getTime() && groupHead.getStartTime().getTime() < ev.getEndTime().getTime())) {
            groupKey = groupKey + "@" + ev.getStartTime().getTime();
            groupHead = seenEventGroups[groupKey];
          }
          if (groupHead && isTracked(groupHead) && isTracked(ev)) continue;

          if (groupHead) {
            var primaryEv = groupHead;
            var secondaryEv = ev;

            // Smart twin reconciliation: prioritize official university classroom location or longer exam block
            var secLoc = (secondaryEv.getLocation ? secondaryEv.getLocation() : "") || "";
            var primLoc = (primaryEv.getLocation ? primaryEv.getLocation() : "") || "";
            var secDurMs = secondaryEv.getEndTime().getTime() - secondaryEv.getStartTime().getTime();
            var primDurMs = primaryEv.getEndTime().getTime() - primaryEv.getStartTime().getTime();

            // If secondary has a physical university hall or longer scheduled block (e.g. 4-hour exam vs 30-min deadline):
            var secTracked = isTracked(secondaryEv), primTracked = isTracked(primaryEv);
            if ((secTracked && !primTracked)
                || (!primTracked && ((secLoc && !primLoc) || (secDurMs > primDurMs && secDurMs >= 2 * 3600000)))) {
              var temp = primaryEv;
              primaryEv = secondaryEv;
              secondaryEv = temp;
              seenEventGroups[groupKey] = primaryEv;
            }

            // Merge description and location into primary event
            var primDesc = primaryEv.getDescription() || "";
            var secDesc = secondaryEv.getDescription() || "";
            if (secDesc && primDesc.indexOf(secDesc.slice(0, 30)) === -1) {
              try { primaryEv.setDescription(primDesc + "\n\n" + secDesc); } catch(e) {}
            }
            if (secLoc && !primLoc) {
              try { primaryEv.setLocation(secLoc); } catch(e) {}
            }

            // Ensure primary title carries [EXAM] tag if either twin had it
            var primTitle = primaryEv.getTitle() || "";
            var secTitle = secondaryEv.getTitle() || "";
            if (/\[EXAM\]/i.test(secTitle) && !/\[EXAM\]/i.test(primTitle)) {
              var cTag = (typeof extractCourseTag === "function") ? extractCourseTag(primTitle) : "";
              var cleanT = (typeof cleanEventTitle === "function") ? cleanEventTitle(primTitle, cTag) : primTitle;
              try { primaryEv.setTitle("[EXAM] [" + cTag + "] " + cleanT); } catch(e) {}
            }

            // Delete secondary duplicate twin from Google Calendar
            try {
              var secId = secondaryEv.getId();
              secondaryEv.deleteEvent();
              deletedEventIds[secId] = true;
              stats.calendarEventsPruned++;
              if (typeof Logger !== 'undefined') {
                Logger.log("🧹 [CLEANUP] Deleted duplicate calendar event: " + secTitle + " (" + secId + ")");
              }

              // Prune orphan task records and assignment shards for deleted twin
              var delTask = (typeof deleteTaskRecord === "function") ? deleteTaskRecord : ((typeof removeTaskRecord === "function") ? removeTaskRecord : null);
              if (delTask) {
                try { delTask(secId); stats.taskRecordsPruned++; } catch(te) {}
                if (secId.indexOf("@google.com") !== -1) {
                  try { delTask(secId.replace("@google.com", "")); } catch(te2) {}
                }
              }
              if (typeof deleteAssignmentRecord === "function") {
                try { deleteAssignmentRecord(secId); } catch(ae) {}
                if (secId.indexOf("@google.com") !== -1) {
                  try { deleteAssignmentRecord(secId.replace("@google.com", "")); } catch(ae2) {}
                }
              }
            } catch(delErr) {
              if (typeof Logger !== 'undefined') Logger.log("⚠️ Failed to delete duplicate event: " + delErr);
            }
          } else {
            seenEventGroups[groupKey] = ev;
          }
        }
      }

      // Pass 1.5: Multi-Day Rescheduled Exam Period Window Reconciliation (<= 7-day collision)
      var survivingExams = [];
      for (var sIdx = 0; sIdx < events.length; sIdx++) {
        var sEv = events[sIdx];
        var sId = sEv.getId();
        if (deletedEventIds[sId]) continue;
        var sTitle = sEv.getTitle() || "";
        if (!sTitle) continue;
        /* The table decides, through the one predicate. An exam-prep block ("🎯 Exam [Problem Sets] · DVG: ...") reads
           as an exam title and is the app's own: it is never a rescheduled sitting (2026-09-29, see Pass 1). */
        var isExam = isExamTitle(sTitle) && !(typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(sTitle));
        if (isExam) {
          survivingExams.push(sEv);
        }
      }

      if (survivingExams.length > 1) {
        survivingExams.sort(function(a, b) {
          return a.getStartTime().getTime() - b.getStartTime().getTime();
        });

        for (var j = 0; j < survivingExams.length; j++) {
          var evA = survivingExams[j];
          var idA = evA.getId();
          if (deletedEventIds[idA]) continue;

          var titleA = evA.getTitle() || "";
          var courseA = (typeof resolveDomainCourse === "function")
            ? resolveDomainCourse(null, titleA)
            : ((typeof extractCourseTag === "function") ? extractCourseTag(titleA) : "");

          var sigA = (typeof getCanonicalAcademicSignature === "function")
            ? getCanonicalAcademicSignature(titleA, evA.getStartTime(), courseA)
            : "";
          var partsA = sigA ? sigA.split("::") : [];
          var tokensA = partsA.length >= 4 ? partsA.slice(3).join("::") : "";

          for (var k = j + 1; k < survivingExams.length; k++) {
            var evB = survivingExams[k];
            var idB = evB.getId();
            if (deletedEventIds[idB]) continue;

            var titleB = evB.getTitle() || "";
            var courseB = (typeof resolveDomainCourse === "function")
              ? resolveDomainCourse(null, titleB)
              : ((typeof extractCourseTag === "function") ? extractCourseTag(titleB) : "");

            if (!courseA || !courseB || courseA.toUpperCase() !== courseB.toUpperCase()) continue;

            var diffMs = Math.abs(evB.getStartTime().getTime() - evA.getStartTime().getTime());
            if (diffMs > 7 * 86400000) break; // Exceeds 7-day window

            var sigB = (typeof getCanonicalAcademicSignature === "function")
              ? getCanonicalAcademicSignature(titleB, evB.getStartTime(), courseB)
              : "";
            var partsB = sigB ? sigB.split("::") : [];
            var tokensB = partsB.length >= 4 ? partsB.slice(3).join("::") : "";

            var tokensMatch = false;
            if (tokensA && tokensB && tokensA === tokensB) {
              tokensMatch = true;
            } else if (tokensA && tokensB) {
              var arrA = tokensA.split("_");
              var arrB = tokensB.split("_");
              var intersect = arrA.filter(function(x) { return arrB.indexOf(x) !== -1; });
              if (intersect.length >= 2 || (intersect.length >= 1 && intersect.length === Math.min(arrA.length, arrB.length))) {
                tokensMatch = true;
              }
            }

            if (tokensMatch) {
              var idAClean = idA.replace("@google.com", "");
              var idBClean = idB.replace("@google.com", "");
              var isAActiveTe = !!(activeTimeEditEventIds[idA] || activeTimeEditEventIds[idAClean]);
              var isBActiveTe = !!(activeTimeEditEventIds[idB] || activeTimeEditEventIds[idBClean]);

              var primary = null;
              var ghost = null;

              /* two sittings the timetable both lists are two sittings; deleting one only made the sync write it again */
              if (isAActiveTe && isBActiveTe) continue;
              if (isAActiveTe && !isBActiveTe) {
                primary = evA;
                ghost = evB;
              } else if (isBActiveTe && !isAActiveTe) {
                primary = evB;
                ghost = evA;
              } else {
                var locA = (evA.getLocation ? evA.getLocation() : "") || "";
                var locB = (evB.getLocation ? evB.getLocation() : "") || "";
                if (locB && !locA) {
                  primary = evB;
                  ghost = evA;
                } else if (locA && !locB) {
                  primary = evA;
                  ghost = evB;
                } else {
                  var durA = evA.getEndTime().getTime() - evA.getStartTime().getTime();
                  var durB = evB.getEndTime().getTime() - evB.getStartTime().getTime();
                  if (durB > durA) {
                    primary = evB;
                    ghost = evA;
                  } else {
                    primary = evA;
                    ghost = evB;
                  }
                }
              }

              var ghostId = ghost.getId();
              var primId = primary.getId();
              deletedEventIds[ghostId] = true;

              try {
                var primLoc = primary.getLocation ? primary.getLocation() : "";
                var ghostLoc = ghost.getLocation ? ghost.getLocation() : "";
                if (ghostLoc && !primLoc && primary.setLocation) primary.setLocation(ghostLoc);
                var primDesc = primary.getDescription ? primary.getDescription() : "";
                var ghostDesc = ghost.getDescription ? ghost.getDescription() : "";
                if (ghostDesc && primDesc.indexOf(ghostDesc.slice(0, 30)) === -1 && primary.setDescription) {
                  primary.setDescription(primDesc + "\n\n" + ghostDesc);
                }
                var primTitle = primary.getTitle() || "";
                var ghostTitle = ghost.getTitle() || "";
                if (/\[EXAM\]/i.test(ghostTitle) && !/\[EXAM\]/i.test(primTitle)) {
                  var cTag = (typeof extractCourseTag === "function") ? extractCourseTag(primTitle) : "";
                  var cleanT = (typeof cleanEventTitle === "function") ? cleanEventTitle(primTitle, cTag) : primTitle;
                  primary.setTitle("[EXAM] [" + cTag + "] " + cleanT);
                }
              } catch(me) {}

              try {
                ghost.deleteEvent();
                stats.calendarEventsPruned++;
                if (typeof Logger !== "undefined") {
                  Logger.log("🧹 [CLEANUP] Deleted multi-day rescheduled ghost exam: " + ghost.getTitle() + " (" + ghostId + ") in favor of active exam (" + primId + ")");
                }
              } catch(delErr) {
                if (typeof Logger !== "undefined") Logger.log("⚠️ Failed to delete ghost exam: " + delErr);
              }

              var delTaskFn = (typeof deleteTaskRecord === "function") ? deleteTaskRecord : ((typeof removeTaskRecord === "function") ? removeTaskRecord : null);
              if (delTaskFn) {
                try { delTaskFn(ghostId); stats.taskRecordsPruned++; } catch(te) {}
                if (ghostId.indexOf("@google.com") !== -1) {
                  try { delTaskFn(ghostId.replace("@google.com", "")); } catch(te2) {}
                }
              }
              if (typeof deleteAssignmentRecord === "function") {
                try { deleteAssignmentRecord(ghostId); } catch(ae) {}
                if (ghostId.indexOf("@google.com") !== -1) {
                  try { deleteAssignmentRecord(ghostId.replace("@google.com", "")); } catch(ae2) {}
                }
              }

              if (ghost === evA) {
                break;
              }
            }
          }
        }
      }
    } catch(calErr) {
      if (typeof Logger !== 'undefined') Logger.log("⚠️ Calendar dedup error: " + calErr);
    }
  }

  /* 2. Google Tasks — REMOVED. This pass listed the `🎓 University` list and deleted any
     task whose cleaned title repeated an earlier one. With the mirror gone there is nothing
     to deduplicate, and nothing in the app reads that list. The tasks already in it are left
     alone deliberately: deleting them is not ours to do, and no longer writing to the list
     is the whole of what was asked. Recorded here rather than silently dropped so a reader
     counting the numbered steps below does not think one went missing. */

  // 3. PropertiesService Task Record Deduplication
  try {
    if (typeof listAllTaskRecords === 'function') {
      var beforeCount = (typeof _getTaskIndex === 'function') ? _getTaskIndex().length : 0;
      listAllTaskRecords();
      var afterCount = (typeof _getTaskIndex === 'function') ? _getTaskIndex().length : 0;
      stats.taskRecordsPruned = Math.max(0, beforeCount - afterCount);
    }
    if (typeof listAllAssignmentRecords === 'function') {
      listAllAssignmentRecords();
    }
  } catch(propErr) {
    if (typeof Logger !== 'undefined') Logger.log("⚠️ Properties dedup error: " + propErr);
  }

  // 3.5 Re-sync authoritative calendar exams & deadlines into tasks across semester horizon
  if (typeof syncCalendarExamsAndTasks === 'function' && calendar) {
    try {
      // the window this pass already read, minus what it deleted (F-45: one semester scan, not two)
      var stillThere = null;
      if (events && deletedEventIds) {
        stillThere = events.filter(function (e) {
          try { return !deletedEventIds[e.getId()]; } catch (eId) { return false; }
        });
      }
      syncCalendarExamsAndTasks(calendar, horizonDays, stillThere ? { events: stillThere, coversDays: horizonDays } : null);
    } catch(se) {}
  }

  /* 4. THE SOLVE THAT STOOD HERE IS GONE, and it is not replaced.
     This pass used to finish by calling `runNewSchedulingEngine()`. Stage 4 of
     `runFullSystemPipeline` calls it too, so every pipeline run solved the
     whole schedule TWICE -- and the first solve read a calendar that stages 2
     and 3 were about to change. It ran at Stage 1, before the lecture
     satellites were anchored and before tasks were synced, so the plan it
     produced described a day that no longer existed by the time Stage 4
     recomputed it. The second solve was not a refinement of the first; it was
     the only one whose inputs were true, and it silently discarded the first.

     Dedup dedups; Stage 4 solves. That is the whole of the change.

     The only caller of this function that is NOT the master pipeline is the
     `cleanup_duplicates` apiCall action, which now cleans and exits. That
     action is not reachable from the webapp -- nothing in
     `adaptive_study_scheduler/src/` names `cleanup_duplicates` or `dedup`; it
     is an API-surface action -- so no button changes behaviour. A caller that
     wants a re-solve after deduping asks for one: `schedule_run` runs the
     engine alone, and `pipeline` runs this pass and then Stages 2-5, which
     ends in Stage 4. */

  // 5. Invalidate & refresh cockpit state cache, under the key the page reads (F-34), unless the caller does it
  if (options && options.cockpitRefreshedByCaller) {
    // the pipeline refreshes once, after every stage has written
  } else if (typeof prewarmCockpitCache === 'function') {
    try { prewarmCockpitCache(); } catch(ce) {}
  } else if (typeof computeAndCacheCockpitState === 'function') {
    try {
      computeAndCacheCockpitState();
    } catch(ce) {}
  }

  return {
    status: "success",
    action: "cleanup_duplicates",
    summary: stats,
    timestamp: new Date().toISOString()
  };
}



/**
 * module6_triggers.gs — Realistic Staggered Background Automation
 */

/**
 * Consolidated Morning Pipeline: Runs daily at 07:15.
 *
 * A NAME, NOT A PIPELINE. This function used to carry its own copy of the
 * daily run -- dedup, Canvas sync, task-state sync, the engine, the HUD card,
 * the 30-day prune, a SECOND Canvas sync, and the cockpit cache -- with stages
 * overlapping `runFullSystemPipeline` and in a different order. Two bodies for
 * one job is precisely why the morning run never anchored satellites: Stage 2
 * was added to the master pipeline and this copy was not, and nothing in the
 * system compares the two.
 *
 * THE NAME SURVIVES BECAUSE GOOGLE BINDS TRIGGERS BY STRING. `setupAllSystemTriggers`
 * installs `ScriptApp.newTrigger('runMorningPipeline')`, and whatever the live
 * deployment already has installed on Google's servers holds that same name. A
 * time-driven trigger whose handler does not exist fails silently -- at 07:15,
 * every morning, with no caller to return an error to. So the entry point stays
 * and the body does not.
 *
 * WHERE EVERYTHING THE OLD BODY DID WENT. Recorded because "it was collapsed"
 * is not an answer to "where did the Canvas sync go":
 *
 *   cleanupAllDuplicates()        -> Stage 1
 *   syncCanvasFeed()              -> Stage 1, moved BEFORE dedup (see the note there)
 *   syncAssignmentState()         -> Stage 3
 *   runNewSchedulingEngine()      -> Stage 4
 *   pruneCompletedAssignments(30) -> after Stage 5
 *   computeAndCacheCockpitState() -> end of the master pipeline
 *   ensureDailyFatiguePlaceholders(calM, 3)
 *                                 -> NOT moved, because Stage 5 already does it:
 *                                    `refreshDebtState` reaches it twice over,
 *                                    via `updateDebtBanner({fullHorizon:true})`
 *                                    (step 5) and its own step 7, both at
 *                                    horizon 3. Calling it again here would make
 *                                    the pipeline a second writer of the same
 *                                    card, which is the failure
 *                                    `syncLectureSatellites` documents at the
 *                                    line where it deliberately gave the HUD up.
 *   the SECOND syncCanvasFeed()   -> dropped. It was the same no-argument call
 *                                    twice in one run, ~30 lines apart, with the
 *                                    scheduler in between; the second had nothing
 *                                    new to read.
 *
 * The `isMorning: true` marker is NOT passed. `runFullSystemPipeline` reads no
 * such key, so it would be a parameter with no reader -- the shape Phase 1 spent
 * a whole commit removing, and the shape that makes the next reader believe a
 * branch exists when it does not. If the morning run ever genuinely needs to
 * diverge, give the pipeline the branch and the parameter together.
 *
 * @param {Object} [opts] - passed through to `runFullSystemPipeline`; `{stage: N}`
 *   resumes at a stage, which is how the budget continuation re-enters. A
 *   time-driven trigger passes its own event object here, which is harmless:
 *   it carries no `stage`, so the pipeline starts at Stage 1.
 * @returns {Object} the master pipeline's result
 */
function runMorningPipeline(opts) {
  if (typeof storageGuardFirst === 'function') { try { storageGuardFirst(); } catch (eSg) {} }   // room first (the run record writes too)
  return opsRecordRun('runMorningPipeline', opts, function () {
    Logger.log("🌅 MORNING PIPELINE — delegating to the master pipeline");
    return runFullSystemPipeline(opts);
  });
}

/* ── OPERATIONS: WHAT RAN, WHICH CODE, AND HOW IT WENT (2026-10-01) ─────────────────────────────────────────────────
   For a week the three time triggers were bound to version 253 (Sep 24): every morning run, sync and evening run used
   pre-overhaul code, the evening run threw every night ("b is not defined"), and nothing the app or its checks could
   read said so (the student's helper found it in the Apps Script UI). Now every scheduled run, and every run the app
   starts itself, leaves one record per handler: when, how it was started, which build it ran (STUDYFLOW_BUILD, written
   by strip-backend at push), whether it threw and with what, and since when it has been failing. get_ops_health reads
   them with the build being served, the installed triggers and the store's room; audit_live.js judges them. */
var OPS_RUNS_KEY = 'OPS_RUNS';
var _OPS_IN_RUN = {};

/** The build this code is: {sha, dirty, at}; 'dev' where no push stamped it (the local kit, a plain clasp push). */
function studyflowBuild() {
  return (typeof STUDYFLOW_BUILD !== 'undefined' && STUDYFLOW_BUILD && STUDYFLOW_BUILD.sha) ? STUDYFLOW_BUILD : { sha: 'dev', dirty: true, at: null };
}

/** Runs fn as handler `name`, recording the run (re-entry inside one run is not a second run). `e` is the trigger's
    event object when a trigger started it. The record never changes what fn returns or throws. */
function opsRecordRun(name, e, fn) {
  if (_OPS_IN_RUN[name]) return fn();
  _OPS_IN_RUN[name] = true;
  var t0 = Date.now();
  var rec = { atMs: t0, via: (e && typeof e === 'object' && e.triggerUid) ? 'trigger' : 'app', build: studyflowBuild().sha, ok: false, ms: 0, error: null };
  /* THE START IS RECORDED TOO (2026-10-02: the 02:00 sync ran, wrote its outcome, and left no run record: Apps Script
     stops an execution outright at six minutes, and a stopped run never reaches `finally`). `startedMs` without a later
     finish is a run that was stopped; get_ops_health shows it and audit_live.js flags it. */
  try {
    var p0 = PropertiesService.getScriptProperties();
    var all0 = {};
    try { all0 = JSON.parse(p0.getProperty(OPS_RUNS_KEY) || '{}') || {}; } catch (eP0) { all0 = {}; }
    all0[name] = Object.assign({}, all0[name] || {}, { startedMs: t0, startedVia: rec.via, startedBuild: rec.build });
    p0.setProperty(OPS_RUNS_KEY, JSON.stringify(all0));
  } catch (eStart) { /* a record that cannot be written never stops the run */ }
  try {
    var out = fn();
    rec.ok = true;
    return out;
  } catch (err) {
    rec.error = String((err && (err.stack || err.message)) || err).slice(0, 400);
    throw err;
  } finally {
    rec.ms = Date.now() - t0;
    _OPS_IN_RUN[name] = false;
    try {
      var p = PropertiesService.getScriptProperties();
      var all = {};
      try { all = JSON.parse(p.getProperty(OPS_RUNS_KEY) || '{}') || {}; } catch (eP) { all = {}; }
      var prev = all[name] || {};
      rec.lastOkMs = rec.ok ? rec.atMs : (prev.lastOkMs || null);
      rec.failStreak = rec.ok ? 0 : (Number(prev.failStreak) || 0) + 1;
      rec.lastTriggerMs = rec.via === 'trigger' ? rec.atMs : (prev.lastTriggerMs || null);
      rec.lastTriggerBuild = rec.via === 'trigger' ? rec.build : (prev.lastTriggerBuild || null);
      rec.startedMs = t0; rec.finishedMs = Date.now();   // started and finished: not a stopped run
      all[name] = rec;
      p.setProperty(OPS_RUNS_KEY, JSON.stringify(all));
    } catch (eRec) { /* a record that cannot be written never fails the run */ }
  }
}

/** get_ops_health: a pure read of how the deployment is doing. */
function handleGetOpsHealth() {
  var props = (typeof _props === 'function') ? _props() : PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var runs = {};
  try { runs = JSON.parse(all[OPS_RUNS_KEY] || '{}') || {}; } catch (e) { runs = {}; }
  var triggers = [];
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      triggers.push({ handler: t.getHandlerFunction(), type: String(t.getEventType()), id: t.getUniqueId() });
    });
  } catch (eT) { triggers = null; }
  var bytes = (typeof propertyStoreBytes === 'function') ? propertyStoreBytes(all) : null;
  var limit = (typeof PROPERTY_STORE_LIMIT_BYTES !== 'undefined') ? PROPERTY_STORE_LIMIT_BYTES : 512000;
  var retired = [];
  if (typeof RETIRED_STORES !== 'undefined') {
    Object.keys(all).forEach(function (k) {
      RETIRED_STORES.forEach(function (r) { if ((r.key && k === r.key) || (r.prefix && k.indexOf(r.prefix) === 0)) retired.push(k); });
    });
  }
  var lastSync = null;
  try { lastSync = JSON.parse(all.TIMEEDIT_LAST_SYNC || 'null'); } catch (eS) { lastSync = null; }
  // which families take the room (a key's prefix before ':' or '_<digits>'), largest first: a "75% full" can then say why
  var fam = {};
  Object.keys(all).forEach(function (k) {
    var f = k.indexOf(':') > 0 ? k.slice(0, k.indexOf(':')) : k.replace(/_\d+$/, '');
    var n = k.length + String(all[k]).length;
    fam[f] = fam[f] || { bytes: 0, keys: 0 }; fam[f].bytes += n; fam[f].keys++;
  });
  var byFamily = Object.keys(fam).map(function (f) { return { family: f, bytes: fam[f].bytes, keys: fam[f].keys }; })
    .sort(function (a, b) { return b.bytes - a.bytes; }).slice(0, 8);
  return {
    status: 'success', action: 'get_ops_health', build: studyflowBuild(), runs: runs, triggers: triggers,
    storage: bytes === null ? null : { bytes: bytes, limit: limit, pct: Math.round(bytes * 100 / limit), keys: Object.keys(all).length, byFamily: byFamily },
    retiredKeys: retired.length, retiredSample: retired.slice(0, 5),
    lastEngineRunMs: Number(all.LAST_SCHEDULING_ENGINE_RUN_MS) || null, lastSync: lastSync
  };
}

function setupAllSystemTriggers() {
  Logger.log("--- Configuring Consolidated System Triggers ---");
  
  var allTriggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < allTriggers.length; i++) {
    ScriptApp.deleteTrigger(allTriggers[i]);
  }
  Logger.log("✅ Cleared old triggers.");

  // 1. TimeEdit Sync: Every 2 days at 02:00 AM
  ScriptApp.newTrigger('syncTimeEdit')
           .timeBased()
           .everyDays(2)
           .atHour(2)
           .create();

  // 2. Morning Pipeline: Daily at 07:15 (forwards to the master pipeline -- see `runMorningPipeline`)
  ScriptApp.newTrigger('runMorningPipeline')
           .timeBased()
           .everyDays(1)
           .atHour(7)
           .nearMinute(15)
           .create();

  // 3. Evening Triage: Daily at 21:00 (reflections + debt triage + catch-up blocks)
  if (typeof refreshDebtState === 'function') {
    ScriptApp.newTrigger('refreshDebtState')
             .timeBased()
             .everyDays(1)
             .atHour(21)
             .create();
  }

  Logger.log("✅ Consolidated Triggers installed successfully (3 daily/bi-daily triggers).");
}

/**
 * Web App Endpoint for Zero-Latency Instant Mobile Automation:
 * Supports 1-tap phone widgets (Tasker, HTTP Shortcuts) and BuzzKill webhooks.
 *
 * Example URLs:
 * https://script.google.com/macros/s/.../exec?action=post_lecture
 * https://script.google.com/macros/s/.../exec?action=pipeline
 */
function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var action = (params.action || "").toLowerCase();

  /* 0. The field-test checklist page (test_plan.html) that stood here was a developer page on the anonymous web
     app. It moved to scratch/dev_backend/ with the other developer files (Era 3 E3). */

  // 1. Web App UI route: if no action specified or action === "app", serve the modern Academic Workstation
  if (!action || action === "app") {
    if (typeof HtmlService !== "undefined") {
      try {
        /* the page's window, the one the app reads (Q56): it inlined {days: 28} while the app read 35 days with a
           week back, so the app computed the plan a second time on every open */
        var pageWindow = (typeof cockpitPageWindow === "function") ? cockpitPageWindow() : { days: 35, days_back: 7 };
        /* ONLY WHAT IS ALREADY CACHED (Q56): Google sends nothing until this returns, so computing the plan here made every
           open after a change wait for it (measured 4-10 s for the page). On a miss the page goes out now; the app draws
           the plan this device last saw and reads the live one, which also fills this cache for the next open. */
        var cachedCockpit = (typeof peekCachedCockpitState === "function") ? peekCachedCockpitState(pageWindow) : null;
        var output = HtmlService.createHtmlOutputFromFile("webapp");
        if (cachedCockpit) {
          var stateJson = JSON.stringify(cachedCockpit).replace(/\/\//g, '\\u002F\\u002F');
          output.append("<script>try { window.INITIAL_COCKPIT_STATE = " + stateJson + "; } catch(e){}</script>");
        }
        return output
          .setTitle("Study Flow · Academic Workstation")
          .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
          .addMetaTag("viewport", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no");
      } catch (err) {
        Logger.log("[WEBAPP] HTML output creation failed: " + err);
        try {
          return HtmlService.createHtmlOutputFromFile("webapp")
            .setTitle("Study Flow · Academic Workstation")
            .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
            .addMetaTag("viewport", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no");
        } catch (fbErr) {
          Logger.log("[WEBAPP] Falling back to JSON status: " + fbErr);
        }
      }
    }
    action = "status";
  }

  // 2. 1-Tap URL Import for Android HTTP Shortcuts: serves full import JSON
  if (action === "shortcuts" || action === "shortcuts.json" || action === "http_shortcuts") {
    var shortcutsExport = _getAndroidHttpShortcutsConfig();
    return ContentService.createTextOutput(JSON.stringify(shortcutsExport, null, 2))
                         .setMimeType(ContentService.MimeType.JSON);
  }

  // 3. Interactive Lecture Choice prompt (Item 2.4 Anti-Crawler Guard)
  // Link crawlers and URL previewers fetching GET must not trigger mutations.
  // Require interactive click confirmation unless calling via programmatic JSON API.
  if (action === "choose_lecture" || action === "resolve_conflict") {
    var isConfirmed = (params.confirm === "true" || params.confirmed === "true");
    var isJson = (params.format === "json");
    var conflictKeyParam = params.key || params.date || params.conflict || "";
    var choiceParam = params.choice || params.course || params.attended || "";

    if (!isConfirmed && !isJson && typeof HtmlService !== "undefined" && HtmlService.createHtmlOutput) {
      var promptHtml = _renderChoicePromptHtml(conflictKeyParam, choiceParam);
      return HtmlService.createHtmlOutput(promptHtml)
        .setTitle("Confirm Lecture Attendance")
        .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
        .addMetaTag("viewport", "width=device-width, initial-scale=1");
    }
  }

  // 4. Administrative & Destructive Endpoints Security Guard (Item 2.3)
  var ADMIN_ACTIONS = _adminActions();

  var isSimOrDemo = action && (action.indexOf("sim_") === 0 || action.indexOf("demo_") === 0);
  if (action && (ADMIN_ACTIONS[action] || isSimOrDemo)) {
    if (!_isAuthorizedAdminRequest(e)) {
      return ContentService.createTextOutput(JSON.stringify({
        status: "forbidden",
        error: "Unauthorized: Action '" + action + "' is an administrative/simulation endpoint that requires a valid &key= parameter matching SCRIPT_SECRET.",
        timestamp: new Date().toISOString()
      }, null, 2)).setMimeType(ContentService.MimeType.JSON);
    }
  }

  // 5. Delegate directly to unified apiCall(action, params) dispatcher (Item 3.7)
  var result;
  var _t0Get = Date.now();
  if (typeof sfMarkAppCall === 'function') sfMarkAppCall();   // a client asked: long holders give way to saves (S11b)
  try {
    result = _stampReply(apiCall(action, params), _t0Get);
  } catch (err) {
    result = {
      status: "error",
      message: err.toString(),
      timestamp: new Date().toISOString()
    };
  }
  if (typeof sfFlushReplanDue === 'function') sfFlushReplanDue();

  // 6. Post-action HTML confirmation rendering for interactive browser navigations
  if ((action === "choose_lecture" || action === "resolve_conflict") && params.format !== "json" && typeof HtmlService !== "undefined" && HtmlService.createHtmlOutput) {
    var htmlContent = _renderChoiceConfirmationHtml(result.choiceResult || result);
    return HtmlService.createHtmlOutput(htmlContent)
      .setTitle("Lecture Attendance Confirmed")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
      .addMetaTag("viewport", "width=device-width, initial-scale=1");
  }

  return ContentService.createTextOutput(JSON.stringify(result, null, 2))
                       .setMimeType(ContentService.MimeType.JSON);
}

/* The actions that need the admin key over HTTP: doGet and doPost read the same list. */
function _adminActions() {
  return {
    // harness_sync, routine_set, rename_course, missed_lecture_seen and catch_up_seen are the study app's everyday
    // writes. They are NOT listed here: the owner is the only person with the link, and the app sends no key.
    "clear_today": true,
    "clear_missed_today": true,
    "nuke_scheduling_state": true,
    "nuke": true,
    "purge_study_blocks": true,
    "wipe_state": true,
    "clean_demo": true,
    "clean_deepwork_tomorrow": true,
    "clean_test_session": true,
    "create_test_session": true,
    "sanitize_calendar": true,
    "install_triggers": true,
    "setup_triggers": true,
    "prune_state": true,
    "demo_canvas": true,
    "set_canvas_url": true,
    "add_timeedit_feed": true,
    "remove_timeedit_feed": true,
    "sim_wipe": true,
    "sim_arm_wipe": true,
    "sim_reset": true,
    "sim_wipe_clean": true,
    "reset_sandbox": true,
    "demo_stage": true,
    "demo_action": true,
    "demo_clean": true,
    "stop_all_automation": true,
    "stop_automation": true,
    // Course detection tokens change how every future event is classified,
    // so they are administrative writes rather than student-facing actions.
    "set_course_tokens": true,
    "link_course_code": true,
    "seed_course_tokens": true,
    "reconcile_work_graph": true,
    "dismiss_debt": true,                // removes a debt record (the app calls it via google.script.run)
    "restore_debt": true,        // links, creates and closes tasks (W1); the app runs it via google.script.run
    "book_debt": true,                   // books or unbooks catch-up, and re-plans (the engine takes unbooked blocks off)

    // ── DESTRUCTIVE ACTIONS THAT WERE SITTING IN THE UNGATED BUCKET ────────
    // These remove work the student did not create, or remove their own work
    // without a preview, and they were reachable over HTTP with no key. They
    // were not missed by the registry -- it simply filed them as
    // `scope: "unclassified"`, and this gate is built from `scope: "admin"`,
    // so "unclassified" silently meant "no key required". Every entry above
    // this comment is admin-scoped in the registry; these six now are too.
    //
    // Gating them costs nothing on either real path:
    //   * the webapp calls google.script.run.apiCall(action, params), which
    //     invokes apiCall DIRECTLY and never passes through doGet at all, so
    //     this gate does not apply to it;
    //   * no generated Android HTTP Shortcut calls any of these six.
    // The gate therefore closes the public `?action=` surface only.
    "cleanup_duplicates": true,
    "dedup": true,                       // alias of cleanup_duplicates
    "purge_legacy_placeholders": true,
    "delete_container": true,
    "delete_declared_satellite": true,
    "reset_course_policy": true,
    "delete_course": true,
    "canvas_teardown": true,             // deletes the events Canvas created and the tasks made from them (Q124)
    "repair_integrity": true,            // rebuilds indexes and (with purge:["dangling"]) deletes dangling records
    "run_migrations": true,              // rewrites the store layout (backup digest required; dry-run by default)
    /* The whole store in, and the whole store out. The web app is deployed ANYONE_ANONYMOUS, so without a key
       `?action=import_backup&wipe=true&backup=...` could overwrite or wipe every record, and `?action=export_backup`
       handed anyone with the link every task, feed URL and setting. The app itself calls neither over HTTP. */
    "export_backup": true,
    "import_backup": true,
    /* The Era 3 opposites that move or delete calendar events (reversible.js). The app reaches them through
       google.script.run; over HTTP they need the key like every other write that can remove something. */
    "move_block": true,
    "resume_today": true,
    /* delete_event and delete_task are NOT listed: the study app undoes its own mistakes with them. Bulk and whole-data deletes stay above. */
    /* The passport's two writes that remove or overwrite (passport_state.js): a subtree removed, and a before-image
       written back. The app reaches them through google.script.run. */
    "passport_remove_node": true,
    "passport_restore": true,
    /* Going back through the passport's history, and deleting a passport to start over: both overwrite it. */
    "passport_revert": true,
    "passport_delete": true,
    /* "What is this?" (triage.js): changing an item's kind can remove the exam task it minted. */
    "set_item_kind": true
  };
}

/* doPost: a JSON body { action, params, key? } for writes too large or too typed for a link (S01). It is routed through
   apiCall with the same admin gate as doGet; params keep their types. A body over 1 MB is refused. The key may also ride
   in the query string (?key=), like doGet's. */
var DOPOST_MAX_BYTES = 1000000;
function doPost(e) {
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o, null, 2)).setMimeType(ContentService.MimeType.JSON); };
  var raw = (e && e.postData && e.postData.contents) || "";
  if (raw.length > DOPOST_MAX_BYTES) return out({ status: "error", message: "The body is over 1 MB; send it in parts.", timestamp: new Date().toISOString() });
  var body;
  try { body = JSON.parse(raw); } catch (err) { body = null; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return out({ status: "error", message: "The body must be one JSON object: { action, params }.", timestamp: new Date().toISOString() });
  var action = String(body.action || "").toLowerCase();
  if (!action) return out({ status: "error", message: "The body needs an action.", timestamp: new Date().toISOString() });
  var params = (body.params && typeof body.params === "object" && !Array.isArray(body.params)) ? body.params : {};
  var q = (e && e.parameter) ? e.parameter : {};
  var gate = { parameter: { key: q.key || q.secret || q.token || q.admin_key || body.key || "" } };
  var isSimOrDemo = action.indexOf("sim_") === 0 || action.indexOf("demo_") === 0;
  if ((_adminActions()[action] || isSimOrDemo) && !_isAuthorizedAdminRequest(gate)) {
    return out({ status: "forbidden", error: "Unauthorized: Action '" + action + "' is an administrative endpoint that requires a valid key.", timestamp: new Date().toISOString() });
  }
  var result;
  var t0 = Date.now();
  if (typeof sfMarkAppCall === 'function') sfMarkAppCall();   // a client asked: long holders give way to saves (S11b)
  try { result = _stampReply(apiCall(action, params), t0); }
  catch (err2) { result = { status: "error", message: err2.toString(), timestamp: new Date().toISOString() }; }
  if (typeof sfFlushReplanDue === 'function') sfFlushReplanDue();
  return out(result);
}

function syncAndPolishToday() {
  var calendar = CalendarApp.getDefaultCalendar();
  var now = new Date();
  var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);

  // 1. Single round-trip: fetch all events for today
  var todayEvents = calendar.getEvents(dayStart, dayEnd);
  var timedEvents = todayEvents.filter(function(e) { return !e.isAllDayEvent(); });

  var duplicatesDeleted = 0;
  var retitled = 0;

  // 2. Safe Duplicate Elimination: only delete genuine twin duplicates of the exact same event
  var slotMap = {};
  var uniqueTimed = [];
  timedEvents.forEach(function(ev) {
    var rawTitle = ev.getTitle() || "";
    if (/^\[TEST-/i.test(rawTitle)) return;

    // Normalize title: strip [S], brackets, icons to find true duplicates
    var normTitle = rawTitle.replace(/^\[S\]\s*/i, "")
                            .replace(/[\[\]📖🔁🎯🫐📤🚨⚡📋]/g, "")
                            .replace(/\s+/g, " ")
                            .trim()
                            .toLowerCase();

    // Key includes normalized title + start + end so overlapping lectures are NEVER treated as duplicates
    var slotKey = normTitle + "_" + ev.getStartTime().getTime() + "_" + ev.getEndTime().getTime();
    if (!slotMap[slotKey]) {
      slotMap[slotKey] = ev;
      uniqueTimed.push(ev);
    } else {
      // Never delete academic lectures in duplicate cleanup
      var evType = (typeof classify === "function") ? classify(ev) : null;
      if (evType !== (typeof EVENT_TYPE !== "undefined" ? EVENT_TYPE.ACADEMIC : "ACADEMIC")) {
        try {
          ev.deleteEvent();
          duplicatesDeleted++;
        } catch(e) {}
      } else {
        uniqueTimed.push(ev);
      }
    }
  });

  // 3. Fast Title Polish for Today (brackets -> clean middle-dots)
  uniqueTimed.forEach(function(ev) {
    var title = ev.getTitle() || "";
    var newTitle = title.replace(/^\[S\]\s*/i, "");

    if (/^\[PRE-READ\]/i.test(newTitle)) {
      var bare = newTitle.replace(/^\[PRE-READ\]\s*/i, "").trim();
      var cName = (bare.match(/^\[([^\]]+)\]/i) || [])[1] || "";
      var rest = bare.replace(/^\[[^\]]+\]\s*/i, "").replace(/Lecture\s*\d*/i, "").trim();
      newTitle = cName ? ("📖 Pre-Read · " + cName + (rest ? ": " + rest : "")) : ("📖 Pre-Read · " + bare);
    } else if (/^\[REVIEW\]/i.test(newTitle)) {
      var bareR = newTitle.replace(/^\[REVIEW\]\s*/i, "").trim();
      var cNameR = (bareR.match(/^\[([^\]]+)\]/i) || [])[1] || "";
      var restR = bareR.replace(/^\[[^\]]+\]\s*/i, "").replace(/Lecture\s*\d*/i, "").trim();
      newTitle = cNameR ? ("🔁 Review · " + cNameR + (restR ? ": " + restR : "")) : ("🔁 Review · " + bareR);
    } else if (/^\[DEEP WORK\]/i.test(newTitle)) {
      newTitle = newTitle.replace(/^\[DEEP WORK\]\s*/i, "🎯 Deep Work · ");
    }

    if (newTitle !== title) {
      ev.setTitle(newTitle);
      retitled++;
    }
  });

  // 4. Align today's lecture reviews
  var reviewStats = null;
  if (typeof generateRecentLectureReviewBlocks === "function") {
    try {
      reviewStats = generateRecentLectureReviewBlocks();
    } catch(e) {}
  }

  // 5. Update Today's pinned Briefing Card (Done-by time, class schedule, load)
  if (typeof ensureDailyFatiguePlaceholders === "function") {
    try {
      ensureDailyFatiguePlaceholders(calendar, 1);
    } catch(e) {}
  }

  return {
    scanned: timedEvents.length,
    duplicatesDeleted: duplicatesDeleted,
    retitled: retitled,
    reviews: reviewStats
  };
}

/**
 * Attaches reading or exercise annotations to the most recent or ongoing lecture event
 * without needing to open the Google Calendar app.
 */
function annotateRecentOrNextLecture(taskText, durationMins, type) {
  if (!taskText) {
    return { status: "warning", message: "No task text provided." };
  }

  var isRead = (type && type.toLowerCase() === "read");
  var tagType = isRead ? "[READ]" : "[EX]";
  var minsStr = (durationMins && !isNaN(durationMins)) ? (" #" + durationMins + "m") : "";
  var lineToAdd = tagType + " " + taskText.trim() + minsStr;

  var cal = CalendarApp.getDefaultCalendar();
  var props = PropertiesService.getScriptProperties();
  var classUidMap = getUidMap();
  var now = new Date();
  var nowMs = now.getTime();

  var bestEvent = null;
  var bestDiff = Infinity;
  var bestUid = null;

  for (var uid in classUidMap) {
    var item = classUidMap[uid];
    if (!item || !item.eventId) continue;
    try {
      var ev = cal.getEventById(item.eventId);
      if (!ev) continue;
      var sMs = ev.getStartTime().getTime();
      var eMs = ev.getEndTime().getTime();
      var diff = Infinity;
      if (nowMs >= sMs && nowMs <= eMs) {
        diff = 0; // Currently ongoing lecture has top priority
      } else if (nowMs > eMs) {
        diff = (nowMs - eMs); // Past lecture ended recently
      } else {
        diff = (sMs - nowMs) * 1.3; // Upcoming lecture
      }
      if (diff < bestDiff && diff < (36 * 60 * 60 * 1000)) {
        bestDiff = diff;
        bestUid = uid;
        bestEvent = ev;
      }
    } catch(e) {}
  }

  // Fallback: If not found in map, inspect calendar events within +-12h
  if (!bestEvent) {
    var dayStart = new Date(nowMs - 12 * 3600000);
    var dayEnd = new Date(nowMs + 12 * 3600000);
    var evs = cal.getEvents(dayStart, dayEnd);
    for (var i = 0; i < evs.length; i++) {
      var candidate = evs[i];
      if (candidate.isAllDayEvent()) continue;
      var cTitle = candidate.getTitle() || "";
      if (cTitle.indexOf("·") !== -1 || cTitle.indexOf("[") !== -1 || /lecture|seminar|lab|class/i.test(cTitle)) {
        if (isStudyBlockTitle(cTitle)) continue;
        var csMs = candidate.getStartTime().getTime();
        var ceMs = candidate.getEndTime().getTime();
        var cDiff = (nowMs >= csMs && nowMs <= ceMs) ? 0 : Math.abs(nowMs - ceMs);
        if (cDiff < bestDiff) {
          bestDiff = cDiff;
          bestEvent = candidate;
        }
      }
    }
  }

  if (!bestEvent) {
    return { status: "warning", message: "No active, recent, or upcoming lecture found." };
  }

  var curDesc = bestEvent.getDescription() || "";
  var updatedDesc = curDesc ? (curDesc + "\n" + lineToAdd) : lineToAdd;
  bestEvent.setDescription(updatedDesc);

  var sweepStats = null;
  if (!isRead && typeof generateRecentLectureReviewBlocks === "function") {
    sweepStats = generateRecentLectureReviewBlocks();
  } else if (isRead && typeof generateNearTermStudyBlocks === "function") {
    sweepStats = generateNearTermStudyBlocks();
  }

  return {
    status: "success",
    lectureTitle: bestEvent.getTitle(),
    addedAnnotation: lineToAdd,
    sweepStats: sweepStats,
    message: "Attached to '" + bestEvent.getTitle() + "': " + lineToAdd
  };
}

function _renderChoicePromptHtml(conflictKey, choice) {
  var isNone = choice && (choice.toLowerCase() === "none" || choice.toLowerCase() === "skip_both" || choice.toLowerCase() === "both_skipped");
  var title = isNone ? "Skip Both Lectures?" : ("Attend " + choice + "?");
  var subtitle = isNone
    ? "Confirming will schedule catch-up recovery blocks for both classes across your open free slots."
    : ("Confirming will keep pre-read and review blocks for " + choice + ", and schedule catch-up recovery for the conflicting class.");

  return '<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    '<style>' +
    'body { background: #0b0f19; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }' +
    '.card { background: rgba(30, 41, 59, 0.7); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 24px; padding: 32px 24px; max-width: 400px; text-align: center; backdrop-filter: blur(12px); box-shadow: 0 20px 40px rgba(0,0,0,0.5); }' +
    '.icon { width: 64px; height: 64px; border-radius: 50%; background: linear-gradient(135deg, #3b82f6, #6366f1); color: #fff; font-size: 32px; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px auto; box-shadow: 0 0 24px rgba(99, 102, 241, 0.4); }' +
    'h1 { font-size: 22px; font-weight: 800; margin: 0 0 10px 0; color: #f8fafc; letter-spacing: -0.02em; }' +
    'p { font-size: 14px; line-height: 1.5; color: #94a3b8; margin: 0 0 24px 0; }' +
    '.btn { display: inline-block; width: 100%; box-sizing: border-box; padding: 14px 24px; border-radius: 12px; border: none; background: linear-gradient(135deg, #6366f1, #a855f7); color: #fff; text-decoration: none; font-weight: 700; font-size: 15px; cursor: pointer; transition: transform 0.15s ease; }' +
    '.btn:active { transform: scale(0.97); }' +
    '.btn-secondary { display: inline-block; margin-top: 14px; color: #64748b; text-decoration: none; font-size: 13px; }' +
    '</style></head><body>' +
    '<div class="card">' +
    '<div class="icon">🏛️</div>' +
    '<h1>' + title + '</h1>' +
    '<p>' + subtitle + '</p>' +
    '<form method="GET">' +
    '<input type="hidden" name="action" value="choose_lecture">' +
    '<input type="hidden" name="key" value="' + conflictKey + '">' +
    '<input type="hidden" name="choice" value="' + choice + '">' +
    '<input type="hidden" name="confirm" value="true">' +
    '<button type="submit" class="btn">Confirm Attendance</button>' +
    '</form>' +
    '<a href="?action=app" class="btn-secondary">Open Control Center</a>' +
    '</div></body></html>';
}

function _renderChoiceConfirmationHtml(res) {
  var isNone = res.choice && (res.choice.toLowerCase() === "none" || res.choice.toLowerCase() === "skip_both" || res.choice.toLowerCase() === "both_skipped");
  var title = isNone ? "Skipped Both Lectures" : ("Attending " + res.choice);
  var subtitle = isNone
    ? "Recovery catch-up blocks have been scheduled for both classes across your open free slots."
    : ("Pre-read and review blocks are active for " + res.choice + ". Catch-up recovery has been scheduled for the other class.");

  return '<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    '<style>' +
    'body { background: #0b0f19; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }' +
    '.card { background: rgba(30, 41, 59, 0.7); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 24px; padding: 32px 24px; max-width: 400px; text-align: center; backdrop-filter: blur(12px); box-shadow: 0 20px 40px rgba(0,0,0,0.5); }' +
    '.icon { width: 64px; height: 64px; border-radius: 50%; background: linear-gradient(135deg, #10b981, #059669); color: #fff; font-size: 32px; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px auto; box-shadow: 0 0 24px rgba(16, 185, 129, 0.4); }' +
    'h1 { font-size: 22px; font-weight: 800; margin: 0 0 10px 0; color: #f8fafc; letter-spacing: -0.02em; }' +
    'p { font-size: 14px; line-height: 1.5; color: #94a3b8; margin: 0 0 24px 0; }' +
    '.btn { display: inline-block; padding: 12px 24px; border-radius: 12px; background: linear-gradient(135deg, #6366f1, #a855f7); color: #fff; text-decoration: none; font-weight: 700; font-size: 14px; transition: transform 0.15s ease; }' +
    '.btn:active { transform: scale(0.97); }' +
    '</style></head><body>' +
    '<div class="card">' +
    '<div class="icon">✓</div>' +
    '<h1>' + title + '</h1>' +
    '<p>' + subtitle + '</p>' +
    '<a href="?action=app" class="btn">Open Daily Control Center</a>' +
    '</div></body></html>';
}

/**
 * Resolves or initializes the administrative SCRIPT_SECRET.
 */
function _getScriptSecret() {
  try {
    var props = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
    if (!props) return null;
    var secret = props.getProperty("SCRIPT_SECRET") || props.getProperty("ADMIN_TOKEN") || props.getProperty("ADMIN_KEY");
    if (!secret) {
      secret = Utilities.getUuid();
      props.setProperty("SCRIPT_SECRET", secret);
    }
    return secret;
  } catch(e) {
    return null;
  }
}

/**
 * Validates whether an incoming HTTP GET request has administrative authorization.
 */
function _isAuthorizedAdminRequest(e) {
  var expectedSecret = _getScriptSecret();
  if (!expectedSecret) return false;
  var providedKey = (e && e.parameter && (e.parameter.key || e.parameter.secret || e.parameter.token || e.parameter.admin_key)) || "";
  return providedKey === expectedSecret;
}

function STOP_ALL_AUTOMATION() {
  var allTriggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < allTriggers.length; i++) {
    ScriptApp.deleteTrigger(allTriggers[i]);
  }
  Logger.log("🛑 ALL AUTOMATION STOPPED.");
}

/**
 * Returns the complete Android HTTP Shortcuts JSON schema for 1-tap URL import.
 * Dynamically resolves the active deployment URL.
 */
function _getAndroidHttpShortcutsConfig() {
  var baseUrl = "https://script.google.com/macros/s/AKfycbEXAMPLEdeploymentIDxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/exec";
  try {
    if (typeof ScriptApp !== "undefined" && ScriptApp.getService) {
      var u = ScriptApp.getService().getUrl();
      if (u) baseUrl = u;
    }
  } catch(e) {}

  return {
    "version": 4,
    "categories": [
      {
        "name": "Study Flow",
        "layout": "grid",
        "shortcuts": [
          {
            "name": "✓ Done",
            "description": "Mark session completed early/on time (Basil green, 0 debt)",
            "url": baseUrl + "?action=reflect&status=done",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "+ More (50m)",
            "description": "Need another session; context-aware recovery",
            "url": baseUrl + "?action=reflect&status=more&mins=50",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "+ More (Custom Mins)",
            "description": "Prompt for minutes needed and auto-schedule recovery",
            "url": baseUrl + "?action=reflect&status=more&mins={{mins}}",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "→ Later (Defer)",
            "description": "Push session to tomorrow with 24h Trust Contract",
            "url": baseUrl + "?action=defer_session",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "⚡ Do It Now",
            "description": "Pull next study block forward to right now & repair schedule",
            "url": baseUrl + "?action=do_now",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "⏸️ Pause Today",
            "description": "Take rest of the day off; zero penalty, rebase forward",
            "url": baseUrl + "?action=pause_today",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "🔋 Set Energy",
            "description": "Prompt for 1–5 energy score to adjust study load and capacity",
            "url": baseUrl + "?action=set_energy&score={{energy}}",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "📊 Runway Status",
            "description": "Check runway health gradient, work remaining, and energy",
            "url": baseUrl + "?action=status",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "➕ Add Assignment",
            "description": "Quickly create university task and runway reserves",
            "url": baseUrl + "?action=add_task&course={{course}}&title={{task_title}}&hours={{task_hours}}&days={{due_days}}",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          },
          {
            "name": "📝 Lecture Tasks",
            "description": "Log reading or exercises for current/recent lecture",
            "url": baseUrl + "?action=annotate_lecture&tasks={{lecture_tasks}}&mins={{lecture_mins}}&type={{lecture_type}}",
            "method": "GET",
            "feedback": "toast_simple",
            "executionType": "app",
            "timeout": 30000
          }
        ]
      }
    ],
    "variables": [
      {
        "key": "mins",
        "type": "select",
        "title": "Minutes to recover",
        "options": [
          { "value": "15", "label": "15 minutes (Small setback)" },
          { "value": "30", "label": "30 minutes (Half hour behind)" },
          { "value": "45", "label": "45 minutes" },
          { "value": "60", "label": "60 minutes (1 hour lost)" },
          { "value": "90", "label": "90 minutes (Major blocker)" },
          { "value": "120", "label": "120 minutes (Entire session lost)" }
        ]
      },
      {
        "key": "energy",
        "type": "select",
        "title": "Today's Energy Level",
        /* Derived, following the `course` options immediately below. These five
           labels typed the daily-cap rows out as text, so a user who raised
           "Study hours at Normal energy" saw their new number on the settings
           screen and the old 5.0h here. The fallback lists the bare levels and
           no numbers: a level with no cap printed is better than a level with
           the wrong one. */
        "options": (function () {
          if (typeof describeEnergyLevels !== 'function') {
            return [{ "value": "1", "label": "1" }, { "value": "2", "label": "2" },
                    { "value": "3", "label": "3" }, { "value": "4", "label": "4" },
                    { "value": "5", "label": "5" }];
          }
          return describeEnergyLevels().menu;
        })()
      },
      {
        "key": "hours",
        "type": "select",
        "title": "Hours missed to recover",
        "options": [
          { "value": "0.5", "label": "0.5 hours (30 mins)" },
          { "value": "1.0", "label": "1.0 hour" },
          { "value": "1.5", "label": "1.5 hours" },
          { "value": "2.0", "label": "2.0 hours" },
          { "value": "3.0", "label": "3.0 hours" }
        ]
      },
      {
        "key": "course",
        "type": "select",
        "title": "Select Course",
        /* The user's own courses -- the TimeEdit feeds and the course registry,
           which is the same list the classifier and the container rules read. Four
           names typed here meant a course added on the Courses screen never appeared
           in this dropdown. */
        "options": (function () {
          var names = (typeof getKnownCourseNames === 'function') ? getKnownCourseNames() : [];
          var opts = [];
          for (var ci = 0; ci < names.length; ci++) {
            opts.push({ "value": names[ci], "label": names[ci] });
          }
          opts.push({ "value": "General", "label": "General / Other" });
          return opts;
        })()
      },
      {
        "key": "task_title",
        "type": "text",
        "title": "Assignment / Task Title"
      },
      {
        "key": "task_hours",
        "type": "select",
        "title": "Estimated Hours Needed",
        "options": [
          { "value": "1.0", "label": "1 hour" },
          { "value": "2.0", "label": "2 hours" },
          { "value": "3.0", "label": "3 hours (Standard)" },
          { "value": "4.0", "label": "4 hours" },
          { "value": "6.0", "label": "6 hours" },
          { "value": "8.0", "label": "8 hours (Large)" },
          { "value": "12.0", "label": "12 hours (Major project)" }
        ]
      },
      {
        "key": "due_days",
        "type": "select",
        "title": "Due in how many days?",
        "options": [
          { "value": "3", "label": "In 3 days" },
          { "value": "5", "label": "In 5 days" },
          { "value": "7", "label": "In 7 days (1 week)" },
          { "value": "14", "label": "In 14 days (2 weeks)" },
          { "value": "21", "label": "In 21 days (3 weeks)" }
        ]
      },
      {
        "key": "lecture_type",
        "type": "select",
        "title": "Task Type",
        "options": [
          { "value": "ex", "label": "✏️ Exercise / Problem Set (For Review block)" },
          { "value": "read", "label": "📖 Reading / Chapter (For Pre-Read block)" }
        ]
      },
      {
        "key": "lecture_tasks",
        "type": "text",
        "title": "What chapters or exercises?"
      },
      {
        "key": "lecture_mins",
        "type": "select",
        "title": "Estimated Minutes",
        "options": [
          { "value": "30", "label": "30 minutes" },
          { "value": "45", "label": "45 minutes" },
          { "value": "60", "label": "60 minutes (1 hour)" },
          { "value": "90", "label": "90 minutes (1.5 hours)" },
          { "value": "120", "label": "120 minutes (2 hours)" }
        ]
      }
    ]
  };
}

/**
 * Direct RPC endpoint for WebApp HtmlService client via google.script.run
 *
 * The client's RPC door onto the cockpit state, for the day it asked for.
 *
 * `params` used to be accepted and then not read: this called
 * `getCachedCockpitState()` with no argument, so `targetDateMs` died here and
 * every day the client requested came back as today. The date arrows in the
 * timeline were the visible symptom, and it is also what stopped any screen
 * from showing a day other than this one — a week view built on this call
 * would have drawn the same day seven times.
 *
 * `apiCall` has always forwarded the day (`getCachedCockpitState(params.targetDateMs)`),
 * which is why the two doors disagreed; the cache reader is the one place that
 * knows a cache entry describes exactly one day, so both doors now hand it the
 * day and it decides.
 */
function getCockpitStateRpc(params) {
  params = params || {};
  var res = (typeof getCachedCockpitState === "function")
    ? getCachedCockpitState(params)
    : ((typeof get_cockpit_state === "function") ? get_cockpit_state(params) : { status: "error", message: "get_cockpit_state not available" });
  try {
    return JSON.parse(JSON.stringify(res));
  } catch(e) {
    return res;
  }
}

/**
 * delete_task — remove an item the app created, and everything derived from it.
 *
 * The counterpart to `add_task`. Without it an item could be added and never
 * taken back: `deleteTaskRecord` existed and was exported, and two internal
 * cleanup paths called it, but nothing the user could reach did. That is the
 * "or maybe even deleted" half of the requirement.
 *
 * Deleting is the one operation here that is not reversible, so this refuses
 * more readily than it acts:
 *
 *   · It previews by default. `confirm: true` is required to write anything.
 *   · It removes only titles `isAppOwnedEventTitle` recognises — the study
 *     blocks the engine materialised and the deadline/exam entries `add_task`
 *     wrote. A session record pointing at a real lecture is left in place and
 *     reported, because the rule is that a real event is never deleted.
 *   · It refuses outright when the task itself is a real calendar item. The
 *     record would be gone and the next calendar sync would rebuild it, which
 *     is a control reporting success over a write that did not stick.
 *
 * @param {Object} params - { taskId, confirm }
 * @returns {Object} { status: 'preview'|'success'|'error', ... }
 */
/* Is this event really still on the calendar? getEventById can return a deleted event (a ghost), so the answer comes
   from listing the calendar around its time, which does not include deleted events. Unknown times: assume it is there
   (the safe answer: nothing is half-deleted). */
function _deleteTaskEventStillThere(calendar, id, startMs, endMs) {
  if (!calendar || !(startMs > 0)) return true;
  try {
    var end = endMs > startMs ? endMs : startMs + 3600000;
    var evs = calendar.getEvents(new Date(startMs - 60000), new Date(end + 60000)) || [];
    var bare = String(id).replace(/@google\.com$/, '');
    for (var i = 0; i < evs.length; i++) {
      var eid = String(evs[i].getId()).replace(/@google\.com$/, '');
      if (eid === bare) return true;
    }
    return false;
  } catch (e) { return true; }
}

function delete_task(params) {
  params = params || {};
  var taskId = params.taskId || params.id;
  if (!taskId) {
    return { status: "error", message: "taskId is required.", deleted: false };
  }
  taskId = String(taskId);

  var getRec = (typeof getTaskRecord === "function") ? getTaskRecord : null;
  if (!getRec) {
    return { status: "error", message: "Task storage is unavailable.", deleted: false };
  }
  var task = getRec(taskId);
  if (!task) {
    return {
      status: "error",
      message: "No item with id " + taskId + " was found — nothing to delete.",
      deleted: false
    };
  }

  // Everything derived from this task: the study blocks the engine wrote, keyed
  // back to it by `taskId` on the session record.
  var sessions = (typeof getSessionMap === "function") ? getSessionMap() : {};
  var ours = [], theirs = [];
  for (var key in sessions) {
    if (!Object.prototype.hasOwnProperty.call(sessions, key)) continue;
    var rec = sessions[key];
    if (!rec || rec.taskId !== taskId) continue;
    var entry = {
      key: key,
      title: rec.title || "",
      startMs: rec.startMs || null,
      endMs: rec.endMs || null
    };
    if (typeof isAppOwnedEventTitle === "function" && isAppOwnedEventTitle(entry.title)) ours.push(entry);
    else theirs.push(entry);
  }

  var preview = {
    task: { id: taskId, title: task.title || "", course: task.course || "", kind: task.kind || null },
    blocks: ours,
    protectedBlocks: theirs
  };

  var calendar = null;
  try {
    calendar = (typeof getActiveCalendar === "function")
      ? getActiveCalendar()
      : (typeof CalendarApp !== "undefined" ? CalendarApp.getDefaultCalendar() : null);
  } catch (eCal) { calendar = null; }

  // The ownership question is asked of the event as it actually exists in the
  // calendar — never of a title this function assembles. Rebuilding the tagged
  // form and testing that would be circular: the app writes the tag, so the tag
  // would always say the app owns it, including when the entry is a real
  // lecture the user typed and a task record merely points at.
  var own = null;
  if (calendar) {
    try { own = calendar.getEventById(taskId); } catch (eOwn) { own = null; }
  }
  var ownTitle = own ? (own.getTitle() || "") : "";
  /* keepEvent: remove the WORK derived from an event (the task and the study blocks the app wrote for it), never the
     event itself. "What is this?" uses it: a seminar the app took for an exam loses its exam preparation, and the
     seminar stays in the calendar. The tombstone then carries no event, so an Undo restores the task alone. */
  var keepEvent = params.keepEvent === true;

  if (!keepEvent && own && typeof isAppOwnedEventTitle === "function" && !isAppOwnedEventTitle(ownTitle)) {
    return {
      status: "error",
      deleted: false,
      message: "“" + (ownTitle || task.title || taskId) + "” is a real calendar item rather than "
        + "something the app created, so the app will not delete it. Remove it in Google Calendar "
        + "and it will disappear here on the next sync.",
      preview: preview
    };
  }

  if (params.confirm !== true) {
    return {
      status: "preview",
      deleted: false,
      requiresConfirmation: true,
      message: "This would delete “" + (task.title || taskId) + "”"
        + (ours.length ? " and " + ours.length + " study block" + (ours.length === 1 ? "" : "s") : "")
        + (theirs.length ? ". " + theirs.length + " block" + (theirs.length === 1 ? "" : "s")
            + " will be left alone because they are not the app's to remove" : "")
        + ". Send confirm: true to go ahead.",
      willDelete: preview
    };
  }

  var deletedBlocks = [], skipped = [], failed = [];

  for (var i = 0; i < theirs.length; i++) skipped.push(theirs[i]);

  for (var j = 0; j < ours.length; j++) {
    var blk = ours[j];
    // Re-assert ownership at the moment of the delete. Between building the
    // preview and acting on it the calendar can change, and this is the one
    // place where being wrong costs something that cannot be restored.
    if (typeof isAppOwnedEventTitle === "function" && !isAppOwnedEventTitle(blk.title)) {
      skipped.push(blk);
      continue;
    }
    try {
      if (calendar) {
        var ev = calendar.getEventById(blk.key);
        if (ev) ev.deleteEvent();
      }
      if (typeof removeSessionRecord === "function") removeSessionRecord(blk.key);
      deletedBlocks.push(blk);
    } catch (eDel) {
      /* A GHOST (D1, 2026-09-27): getEventById can answer with an event the student already deleted in Google Calendar,
         and deleting that throws. It is gone, which is what was asked: its record goes and it counts as removed. Only an
         event still on the calendar that refuses to go is a failure. */
      if (!_deleteTaskEventStillThere(calendar, blk.key, blk.startMs, blk.endMs)) {
        if (typeof removeSessionRecord === "function") removeSessionRecord(blk.key);
        deletedBlocks.push(blk);
        continue;
      }
      Logger.log("⚠️ [delete_task] Could not remove block " + blk.key + ": " + eDel);
      failed.push({ key: blk.key, title: blk.title, reason: String(eDel && eDel.message || eDel) });
    }
  }

  // The item's own calendar entry, then the record. Order matters: if the event
  // cannot be removed the record is left in place, so the item is still visible
  // rather than half-deleted. An item whose event is already absent — the user
  // removed it in Google Calendar — is an orphan, and removing the record is
  // exactly right, so an absent event is not a failure.
  var calendarItemRemoved = false;
  if (own && !keepEvent) {
    try {
      own.deleteEvent();
      calendarItemRemoved = true;
    } catch (eOwnDel) {
      var ownS = null, ownE = null;
      try { ownS = own.getStartTime().getTime(); ownE = own.getEndTime().getTime(); } catch (eT) {}
      if (!_deleteTaskEventStillThere(calendar, taskId, ownS, ownE)) {
        calendarItemRemoved = true;   // already gone (a ghost): nothing to remove
      } else {
        Logger.log("⚠️ [delete_task] Could not remove the item's calendar entry: " + eOwnDel);
        failed.push({ key: taskId, title: ownTitle, reason: String(eOwnDel && eOwnDel.message || eOwnDel) });
      }
    }
  }

  var removedRecord = false;
  if (failed.length === 0 && typeof deleteTaskRecord === "function") {
    // what restore_task brings back (reversible.js): the stored record and the item's own calendar entry
    if (typeof writeTaskTombstone === "function") {
      try { writeTaskTombstone(taskId, (typeof _rawTaskFor === "function" ? _rawTaskFor(taskId) : null) || task, keepEvent ? null : own); } catch (eTomb) {
        Logger.log("⚠️ [delete_task] No tombstone written, so this delete has no Undo: " + eTomb);
      }
    }
    deleteTaskRecord(taskId);
    removedRecord = true;
    /* A passport item's task: the item is marked not planned, or the work graph would make the task again on the
       next passport write ("I delete those assignments and they refuse to go", 2026-09-28). Undo plans it again. */
    var ppCourse = task.passport && task.passport.courseId ? task.passport.courseId : null;
    if (ppCourse && typeof passportUnplanTask === "function") {
      try { passportUnplanTask(ppCourse, taskId, false); } catch (eUnplan) { Logger.log("⚠️ [delete_task] passport item not unplanned: " + eUnplan); }
    }
  }

  return {
    status: failed.length === 0 ? "success" : "error",
    deleted: removedRecord,
    action: "delete_task",
    taskId: taskId,
    message: removedRecord
      ? "Deleted “" + (task.title || taskId) + "”"
        + (deletedBlocks.length ? " and " + deletedBlocks.length + " study block" + (deletedBlocks.length === 1 ? "" : "s") : "")
        + (skipped.length ? ". Left " + skipped.length + " alone that the app did not create." : ".")
      : "Nothing was deleted: Google Calendar would not remove “" + (failed[0].title || failed[0].key) + "” (" + failed[0].reason + ")"
        + (failed.length > 1 ? " and " + (failed.length - 1) + " more" : "") + ". Remove it in Google Calendar, then try again.",
    deletedBlocks: deletedBlocks,
    skipped: skipped,
    failed: failed,
    calendarItemRemoved: calendarItemRemoved,
    preview: preview
  };
}

/**
 * Force-refresh RPC endpoint to recompute cockpit state and update the cache
 */
function forceRefreshCockpitStateRpc(params) {
  var res = (typeof computeAndCacheCockpitState === "function")
    ? computeAndCacheCockpitState(params)
    : ((typeof get_cockpit_state === "function") ? get_cockpit_state(params) : { status: "error", message: "refresh not available" });
  try {
    return JSON.parse(JSON.stringify(res));
  } catch(e) {
    return res;
  }
}

/**
 * Unified RPC endpoint for WebApp HtmlService client via google.script.run
 */
/* Actions with NO COCKPIT-VISIBLE SIDE EFFECT. Everything else drops the cockpit
   cache on the way in -- see `invalidateCockpitCache` for why.

   THE NAME IS LOOSER THAN THE RULE, AND THAT IS DELIBERATE. This list is about the
   cockpit and nothing else: membership means "calling this cannot change what
   `get_cockpit_state` would return", which is what decides whether the cache may
   survive. `draft_extension` is the one member that is not a read in any other
   sense -- it creates a draft in the user's Gmail through `GmailApp` -- and it
   belongs here anyway, because a Gmail draft changes no task, no container, no
   event, and no block. Moving it out would invalidate the cache on every draft for
   no gain. Reading this list as "these functions are pure" is the mistake: read it
   as "these cannot make the cockpit stale".

   The list is short on purpose and the default is the safe side. An action
   wrongly treated as a mutation costs one calendar scan; an action wrongly
   treated as a read is exactly the staleness this removes, and to the user it
   looks like a button that does nothing.

   WHICH IS WHY `get_cockpit_state` HAD TO STOP WRITING. It was on this list --
   correctly, it is the client's own post-mutation refetch -- while it PERSISTED a
   course container for every course tag it found in a calendar title. A read that
   writes, on the list of things that do not invalidate, is the staleness above
   arriving by the one route nobody would look for. It no longer writes; see
   `isConfiguredCourse` in rules.js and test_course_existence_requires_configuration.js.
   `test_cockpit_pure_reads_are_pure.js` is the guard that keeps this list honest.

   The client's own post-mutation refetch is `get_cockpit_state`, which is a
   read: the mutation has already emptied the cache by the time that call
   arrives, so it recomputes and the user sees the change. Reads do not
   invalidate, so `doGet` and the client's polling keep the cached fast path. */
/* Actions that rebuild the cockpit cache themselves: dropped on the way in like any mutation, never on the way out. */
var COCKPIT_REFRESH_ACTIONS = { force_refresh_cockpit: 1, refresh_cockpit: 1 };

/* A cockpit an action computed at its very end, to keep once the action's own last invalidation has run (Q56): a replan
   answers with the fresh 35-day cockpit, and keeping it makes the app's next read a hit instead of the same computation.
   { window, state, epoch }: kept only if the epoch is still the one it was computed under, so a change that landed from
   anywhere else in between is never hidden behind it. Set by the action, consumed by apiCall's finally. */
var _COCKPIT_KEEP_AFTER = null;

var COCKPIT_PURE_READS = {
  get_cockpit_state: 1, cockpit_state: 1, batch_read: 1,
  get_containers: 1, get_courses: 1, get_course_policy: 1, get_course_policies: 1, get_course_tokens: 1,
  get_decision_log: 1, decision_log: 1, get_event_types: 1,
  get_homework_list: 1, homework_list: 1, get_lectures: 1, lectures: 1,
  get_pending_overlaps: 1, pending_overlaps: 1,
  get_system_settings: 1, get_timeedit_feeds: 1,
  explain_plan: 1, explain_exam_allocation: 1, preview_exam_allocation: 1,
  find_events: 1, inspect_blocks: 1, inspect_calendar_events: 1,
  inspect_tomorrow: 1, inspect_week: 1, inspect_triggers: 1, inspect_uid_map: 1, inspect_tasks: 1, inspect_satellites: 1, integrity_scan: 1, list_triage: 1, migration_status: 1,
  status: 1, health: 1, health_check: 1, healthcheck: 1, now: 1,
  telemetry: 1, draft_extension: 1,
  get_catch_up: 1, get_passports: 1, get_attention: 1, get_item_kind: 1, get_passport_history: 1,
  data_epoch: 1, describe_actions: 1, get_progress: 1, get_ops_health: 1, get_focus_report: 1, study_now_get: 1, harness_metrics: 1, routines_get: 1, catch_up_list: 1, course_renames_get: 1, missed_lectures_get: 1
};

/* ---------------------------------------------------------------
   What the calendar cleanup may never delete
   ---------------------------------------------------------------
   Both of these lived inside the `sanitize_calendar` action body, which
   meant the one rule in this app about what must NEVER be deleted was the
   one rule no test could call. They are pure -- neither reads anything from
   that block -- so they are declared here, at module scope, where a suite
   can ask them a question. The answers are unchanged.
 */
function isProtectedEvent(title, desc) {
    if (!title) return false;
    var t = title.trim();
    var d = (desc || "").toLowerCase();
    var isFeedMarked = (d.indexOf("mazemap") !== -1 || d.indexOf("timeedit") !== -1);
    // Catch-up blocks or fake exam blocks are NEVER protected
    if (isCatchUpBlockTitle(t)) return false;
    if (/Exam\s*\(\d+(?:[–-]\d+)?\/\d+\)/i.test(t)) return false;
    if (/🎯\s*Exam/i.test(t)) return false;
    /* This project's own fixtures answer EXACTLY as they did before the general rules
       below existed: the feed marker, and nothing else. A simulated or test class names
       a real course and a real event type, so without this line the rules below would
       protect debris that used to be swept. */
    if (/\[TEST-|\[SIM\]/i.test(t)) return isFeedMarked;
    /* Real items, answered from the tables rather than from a list of the names that
       happened to be in this calendar the day it was written: an exam is whatever type
       carries `isExam` -- every spelling of tentamen, and any exam type the user adds --
       a personal item is whatever type carries `isPersonal`, and a class is a title that
       names a known course AND an academic occasion. */
    var cat = (typeof matchNamedEventType === 'function') ? matchNamedEventType(t) : null;
    if (cat && (cat.isExam || cat.isPersonal)) return true;
    if (typeof isKnownCourseTitle === 'function' && typeof isNamedAcademicTitle === 'function' &&
        isKnownCourseTitle(t) && isNamedAcademicTitle(t)) return true;
    // TimeEdit class feeds carry the room link in the description
    if (isFeedMarked) return true;
    return false;
  }


function getAssignmentCanonicalKey(title) {
    if (!title) return null;
    // Generated study blocks or reserves are NEVER assignment deadlines
    if (/🎯|📌|Exam\s*\(/i.test(title) || isCatchUpBlockTitle(title)) return null;
    /* Any hand-in the type table recognises, not the three titles that happened to be
       in this calendar: the hand-in type carries `isHandin` and its keywords are the
       user's own list, so an assignment called something else deduplicates the same
       way. The canonical key is the title itself, normalised -- two instances of one
       assignment carry the same summary, which is the whole question this answers. */
    var cat = (typeof matchNamedEventType === 'function') ? matchNamedEventType(title) : null;
    if (!cat || !cat.isHandin) return null;
    var key = String(title).replace(/\s+/g, " ").trim().toLowerCase();
    /* A bare type word identifies nothing: every Canvas item whose summary was missing
       lands on "Assignment", and treating those as one assignment would delete real
       work. Something distinguishing has to be in the key. */
    if (!/[0-9]/.test(key) && key.split(" ").length < 2) return null;
    return key;
  }


/* ── THE ACTION REGISTRY ───────────────────────────────────────────────────
   One row per branch of `apiCall`, and NOTHING READS IT YET. This is Piece 1 of
   `API_ACTION_REGISTRY_PLAN.md`: the table is built and pinned first, and the
   dispatcher is moved onto it one family at a time afterwards. A row here is
   therefore a claim about the chain, not a thing that runs.

   MEASURED, and the measurement corrected the plan it came from. The plan said
   "147 branches testing a literal action". That conflates two numbers:

     147  action NAMES the chain answers to
     107  BRANCH STATEMENTS, because 37 of them test several names at once
     77   names live in one of those 37 statements, so for those the unit of
          dispatch is the STATEMENT and not the name

   `action` is the first name on a statement's `||` chain and `alias` the rest.
   Nothing in the shipped tree stated that grouping before; it is what Pieces 2
   to 6 have to move, one statement at a time, and what Piece 6 has to prove.

   `scope` is assigned ONLY where a rule decides it with certainty, and the two
   rules are `doGet`'s own, read off it rather than invented:
     sim   the `sim_` / `demo_` prefix test at :1312
     admin membership of ADMIN_ACTIONS at :1281
   Everything else is `unclassified` -- 76 rows -- which is a statement about the
   measured state and not a guess. Pieces 3 and 4 are where read and write are
   decided, by routing them; classifying them here would be a second, weaker
   statement of what the handlers already do. The check in `test_api_call.js`
   asserts these counts, so this remainder cannot quietly become "done".

   `aliasScope` appears on the 2 statements whose names the gate's TWO halves
   classify differently, and it exists because a row cannot hold one scope for
   such a group without lying: `scope` is a property of the NAME (the gate tests
   the name the caller sent) while a row is a STATEMENT (one handler).
     sim_reset   / reset_sandbox   sim   vs admin
     sim_compact / compact         sim   vs unclassified
   `reset_sandbox` is in ADMIN_ACTIONS, so the short name is guarded like its
   `sim_` sibling. `compact` is not, and that is NOT the same defect: the branch
   resolves `getOrCreateSimulationCalendar()` and touches only the sandbox, so
   the short alias reaches no real calendar. Recorded because the pair looks
   alike and is not.

   Two ADMIN_ACTIONS entries -- `stop_all_automation`, `stop_automation` -- name
   actions `apiCall` has no branch for. They are absent from this table for the
   same reason: the table is generated from the chain. NOTE THEY ARE NOT A
   DEFECT TO FIX IN PASSING. TODO.md records the guard entry as a deliberate
   protection of destructive actions, an unauthorized caller is refused rather
   than told which names exist, and the dispatcher's "Unknown action" is the
   correct answer for a name nothing serves. Removing a guard entry on the
   strength of a grep is the failure mode §4 of the plan names.
   ------------------------------------------------------------------------- */
var API_ACTION_REGISTRY = [
      { action: "sim_state", alias: [], scope: "sim" },
      { action: "sim_stage", alias: [], scope: "sim" },
      { action: "sim_clock", alias: [], scope: "sim" },
      { action: "sim_arm_wipe", alias: [], scope: "sim" },
      { action: "sim_wipe", alias: [], scope: "sim" },
      { action: "sim_reset", alias: ["sim_wipe_clean", "reset_sandbox"], scope: "sim", aliasScope: { "reset_sandbox": "admin" } },
      { action: "sim_snapshot", alias: [], scope: "sim" },
      { action: "sim_diff", alias: [], scope: "sim" },
      { action: "sim_pipeline", alias: ["sim_morning"], scope: "sim" },
      { action: "sim_sweep", alias: ["sim_review_sweep"], scope: "sim" },
      { action: "sim_triage", alias: [], scope: "sim" },
      { action: "sim_compact", alias: ["compact"], scope: "sim", aliasScope: { "compact": "unclassified" } },
      { action: "sim_rebase", alias: [], scope: "sim" },
      { action: "reflect_session", alias: [], scope: "unclassified" },
      { action: "edit_block", alias: [], scope: "unclassified" },
      { action: "data_epoch", alias: [], scope: "unclassified" },
      { action: "describe_actions", alias: [], scope: "unclassified" },
      { action: "push_session", alias: ["push"], scope: "unclassified" },
      { action: "restore_session", alias: ["restore"], scope: "unclassified" },
      { action: "update_task", alias: [], scope: "unclassified" },
      { action: "set_energy", alias: [], scope: "unclassified" },
      { action: "get_cockpit_state", alias: ["cockpit_state"], scope: "unclassified" },
      { action: "force_refresh_cockpit", alias: ["refresh_cockpit"], scope: "unclassified" },
      { action: "assign_event_to_container", alias: ["assign_event_group"], scope: "unclassified" },
      { action: "schedule_dry_run", alias: [], scope: "unclassified" },
      { action: "schedule_run", alias: [], scope: "unclassified" },
      { action: "list_legacy_placeholders", alias: [], scope: "unclassified" },
      { action: "purge_legacy_placeholders", alias: [], scope: "admin" },
      { action: "cleanup_duplicates", alias: ["dedup"], scope: "admin" },
      { action: "reflect", alias: [], scope: "unclassified" },
      { action: "do_now", alias: ["now"], scope: "unclassified" },
      { action: "work_now", alias: [], scope: "unclassified" },
      { action: "get_ops_health", alias: [], scope: "unclassified" },
      { action: "do_today", alias: [], scope: "unclassified" },
      { action: "lean_in", alias: [], scope: "unclassified" },
      { action: "skip_task", alias: [], scope: "unclassified" },
      { action: "inspect_satellites", alias: [], scope: "unclassified" },
      { action: "release_cleared_slots", alias: [], scope: "unclassified" },
      { action: "release_block", alias: [], scope: "unclassified" },
      { action: "dismiss_debt", alias: [], scope: "admin" },
      { action: "restore_debt", alias: [], scope: "admin" },
      { action: "book_debt", alias: [], scope: "admin" },
      { action: "keep_momentum", alias: ["momentum"], scope: "unclassified" },
      { action: "repay_debt", alias: ["log_study", "offline_study"], scope: "unclassified" },
      { action: "defer_session", alias: ["defer"], scope: "unclassified" },
      { action: "pause_today", alias: ["pause"], scope: "unclassified" },
      { action: "inspect_calendar_events", alias: ["find_events"], scope: "unclassified" },
      { action: "inspect_uid_map", alias: [], scope: "unclassified" },
      { action: "inspect_tasks", alias: [], scope: "unclassified" },
      { action: "integrity_scan", alias: [], scope: "unclassified" },
      { action: "migration_status", alias: [], scope: "unclassified" },
      { action: "register_course", alias: [], scope: "unclassified" },
      { action: "list_triage", alias: [], scope: "unclassified" },
      { action: "batch_read", alias: [], scope: "unclassified" },
      { action: "resolve_triage", alias: [], scope: "unclassified" },
      { action: "exam_answer", alias: [], scope: "unclassified" },
      { action: "refresh_exam_questions", alias: [], scope: "unclassified" },
      { action: "reconcile_work_graph", alias: [], scope: "admin" },
      { action: "get_lectures", alias: ["lectures"], scope: "unclassified" },
      { action: "customize_lecture", alias: ["annotate_lecture"], scope: "unclassified" },
      { action: "get_course_policy", alias: [], scope: "unclassified" },
      { action: "get_course_policies", alias: [], scope: "unclassified" },
      { action: "update_course_policy", alias: [], scope: "unclassified" },
      { action: "reset_course_policy", alias: [], scope: "admin" },
      { action: "delete_course", alias: [], scope: "admin" },
      { action: "repair_integrity", alias: [], scope: "admin" },
      { action: "run_migrations", alias: [], scope: "admin" },
      { action: "get_containers", alias: [], scope: "unclassified" },
      { action: "save_container", alias: [], scope: "unclassified" },
      { action: "delete_container", alias: [], scope: "admin" },
      { action: "get_course_tokens", alias: [], scope: "unclassified" },
      { action: "set_course_tokens", alias: [], scope: "admin" },
      { action: "link_course_code", alias: [], scope: "admin" },
      { action: "seed_course_tokens", alias: [], scope: "admin" },
      { action: "resolve_event_scope_chain", alias: [], scope: "unclassified" },
      { action: "schedule_lecture_exercise", alias: ["schedule_exercise"], scope: "unclassified" },
      { action: "preview_exam_allocation", alias: ["explain_exam_allocation"], scope: "unclassified" },
      { action: "add_task", alias: [], scope: "unclassified" },
      { action: "create_event", alias: [], scope: "unclassified" },
      { action: "delete_task", alias: [], scope: "harness" },
      { action: "status", alias: ["health", "telemetry"], scope: "unclassified" },
      { action: "get_homework_list", alias: ["homework_list"], scope: "unclassified" },
      { action: "get_decision_log", alias: ["decision_log"], scope: "unclassified" },
      { action: "adjust_assignment_hours", alias: [], scope: "unclassified" },
      { action: "complete_assignment", alias: [], scope: "unclassified" },
      { action: "grant_override", alias: [], scope: "unclassified" },
      { action: "anchor_handledning", alias: [], scope: "unclassified" },
      { action: "resolve_handledning", alias: [], scope: "unclassified" },
      { action: "queue_handledning_question", alias: [], scope: "unclassified" },
      { action: "get_courses", alias: ["courses"], scope: "unclassified" },
      { action: "get_timeedit_feeds", alias: [], scope: "unclassified" },
      { action: "add_timeedit_feed", alias: [], scope: "admin" },
      { action: "remove_timeedit_feed", alias: [], scope: "admin" },
      { action: "get_system_settings", alias: [], scope: "unclassified" },
      { action: "save_system_settings", alias: [], scope: "unclassified" },
      { action: "get_pending_overlaps", alias: ["pending_overlaps"], scope: "unclassified" },
      { action: "get_event_types", alias: [], scope: "unclassified", routed: true,
        handler: handleGetEventTypes },
      { action: "save_declared_satellite", alias: [], scope: "unclassified", routed: true,
        handler: handleSaveDeclaredSatellite },
      { action: "delete_declared_satellite", alias: [], scope: "admin", routed: true,
        handler: handleDeleteDeclaredSatellite },
      { action: "save_event_type", alias: [], scope: "unclassified", routed: true,
        handler: handleSaveEventType },
      { action: "get_catch_up", alias: [], scope: "unclassified", routed: true,
        handler: handleGetCatchUp },
      { action: "mark_lecture", alias: [], scope: "unclassified", routed: true,
        handler: handleMarkLecture },
      /* The opposites (reversible.js). The handler is looked up when called: reversible.js loads after this file. */
      { action: "move_block", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handleMoveBlock(p); } },
      { action: "resume_today", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handleResumeToday(p); } },
      { action: "restore_task", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleRestoreTask(p); } },
      { action: "delete_event", alias: [], scope: "harness", routed: true,
        handler: function (p) { return handleDeleteEvent(p); } },
      /* The course passport (passport_state.js; looked up when called, like the opposites above). Every write
         replies with an undo that passport_restore serves. */
      { action: "get_passports", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleGetPassports(p); } },
      { action: "passport_create", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportCreate(p); } },
      { action: "passport_add_node", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportAddNode(p); } },
      { action: "passport_edit_node", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportEditNode(p); } },
      { action: "passport_record_step", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportRecordStep(p); } },
      { action: "moment_choose", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleMomentChoose(p); } },
      { action: "passport_attendance", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportAttendance(p); } },
      { action: "passport_split_twin", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportSplitTwin(p); } },
      { action: "passport_skip_attempt", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportSkipAttempt(p); } },
      { action: "passport_log_focus", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportLogFocus(p); } },
      { action: "passport_apply_patch", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportApplyPatch(p); } },
      { action: "passport_remove_node", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handlePassportRemoveNode(p); } },
      { action: "passport_restore", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handlePassportRestore(p); } },
      /* An item and its task in Work: linked by hand, or put into Work from the passport. */
      { action: "passport_link_task", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportLinkTask(p); } },
      { action: "passport_plan_node", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handlePassportPlanNode(p); } },
      /* Its history: every change in words, going back to before any of them, and deleting it to start over. */
      { action: "get_passport_history", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleGetPassportHistory(p); } },
      { action: "passport_revert", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handlePassportRevert(p); } },
      { action: "passport_delete", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handlePassportDelete(p); } },
      /* The passport's questions (passport_attention.js through passport_state.js). */
      { action: "get_attention", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleGetAttention(p); } },
      { action: "attention_answer", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleAttentionAnswer(p); } },
      { action: "attention_restore", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleAttentionRestore(p); } },
      { action: "attention_checkin", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleAttentionCheckin(p); } },
      /* "What is this?": the student's word on an item's kind, which outranks the classifier (triage.js). */
      { action: "get_item_kind", alias: [], scope: "unclassified", routed: true,
        handler: function (p) { return handleGetItemKind(p); } },
      { action: "set_item_kind", alias: [], scope: "admin", routed: true,
        handler: function (p) { return handleSetItemKind(p); } },
      { action: "explain_plan", alias: [], scope: "unclassified" },
      { action: "add_course_feed", alias: [], scope: "unclassified" },
      { action: "sync_course", alias: [], scope: "unclassified" },
      { action: "add_debt", alias: [], scope: "unclassified" },
      { action: "post_lecture", alias: ["review_sweep"], scope: "unclassified" },
      { action: "pipeline", alias: [], scope: "unclassified" },
      { action: "choose_lecture", alias: ["resolve_conflict"], scope: "unclassified" },
      { action: "demo_stage", alias: [], scope: "sim" },
      { action: "demo_action", alias: [], scope: "sim" },
      { action: "demo_clean", alias: [], scope: "sim" },
      { action: "demo_status", alias: [], scope: "sim" },
      { action: "triggers", alias: ["inspect_triggers"], scope: "unclassified" },
      { action: "install_triggers", alias: ["setup_triggers"], scope: "admin" },
      { action: "healthcheck", alias: ["health_check"], scope: "unclassified" },
      { action: "sync_timeedit", alias: [], scope: "unclassified" },
      { action: "prune_state", alias: [], scope: "admin" },
      { action: "clean_demo", alias: [], scope: "admin" },
      { action: "blackout_rebase", alias: ["rebase"], scope: "unclassified" },
      { action: "demo_canvas", alias: [], scope: "sim" },
      { action: "sync_canvas", alias: ["canvas_sync"], scope: "unclassified" },
      { action: "set_canvas_url", alias: [], scope: "admin" },
      { action: "create_test_session", alias: [], scope: "admin" },
      { action: "clean_test_session", alias: [], scope: "admin" },
      { action: "inspect_tomorrow", alias: [], scope: "unclassified" },
      { action: "clean_deepwork_tomorrow", alias: [], scope: "admin" },
      { action: "clear_today", alias: ["clear_missed_today"], scope: "admin" },
      { action: "nuke_scheduling_state", alias: ["nuke", "purge_study_blocks", "wipe_state"], scope: "admin" },
      { action: "inspect_week", alias: [], scope: "unclassified" },
      { action: "inspect_blocks", alias: [], scope: "unclassified" },
      { action: "restore_today_lecture", alias: [], scope: "unclassified" },
      { action: "rerun_pipeline_with_debt", alias: ["repack_schedule"], scope: "unclassified" },
      { action: "draft_extension", alias: [], scope: "unclassified" },
      { action: "polish_calendar", alias: ["sync_today"], scope: "unclassified" },
      { action: "generate_dashboard", alias: [], scope: "unclassified" },
      { action: "create_manual", alias: [], scope: "unclassified" },
      { action: "sanitize_calendar", alias: [], scope: "admin" },
      { action: "rebalance", alias: ["rebalance_schedule"], scope: "unclassified" },
      { action: "log_focus_session", alias: ["log_pomodoro"], scope: "unclassified" },
      { action: "correct_focus_minutes", alias: [], scope: "harness" },
      { action: "study_now_get", alias: [], scope: "unclassified" },
      { action: "harness_sync", alias: [], scope: "harness" },
      { action: "harness_metrics", alias: [], scope: "harness" },
      { action: "routine_set", alias: [], scope: "harness" },
      { action: "rename_course", alias: [], scope: "harness" },
      { action: "course_renames_get", alias: [], scope: "harness" },
      { action: "routines_get", alias: [], scope: "harness" },
      { action: "catch_up_list", alias: [], scope: "harness" },
      { action: "catch_up_seen", alias: [], scope: "harness" },
      { action: "missed_lectures_get", alias: [], scope: "harness" },
      { action: "missed_lecture_seen", alias: [], scope: "harness" },
      { action: "study_now_set", alias: [], scope: "unclassified" },
      { action: "study_now_clear", alias: [], scope: "unclassified" },
      { action: "get_progress", alias: [], scope: "unclassified" },
      { action: "get_focus_report", alias: [], scope: "unclassified" },
      { action: "focus_experiment", alias: [], scope: "unclassified" },
      { action: "update_system_settings", alias: [], scope: "unclassified" },
];

/* ── PIECE 2 OF API_ACTION_REGISTRY_PLAN.md ──────────────────────────────────
   One dispatcher reads the table. A row that carries a `handler` is served from
   the row and never reaches the chain below; a row that does not returns
   `{ handled: false }` here and falls through to the chain exactly as it did
   before. That is what lets Pieces 3-6 move families across one at a time
   instead of in one flag day.

   The reply is wrapped rather than returned bare because a handler is free to
   answer `null`, and `null` must not be confusable with "not mine".

   Aliases are routed too. A row reachable under its primary name and not under
   its alias would be the same defect as a branch that answers one spelling of
   its own name.
   ─────────────────────────────────────────────────────────────────────────── */
function _dispatchRegisteredAction(action, params) {
  if (typeof API_ACTION_REGISTRY === 'undefined' || !API_ACTION_REGISTRY) {
    return { handled: false };
  }
  for (var i = 0; i < API_ACTION_REGISTRY.length; i++) {
    var row = API_ACTION_REGISTRY[i];
    if (!row || typeof row.handler !== 'function') continue;
    if (row.action === action) return { handled: true, reply: row.handler(params) };
    var al = row.alias || [];
    for (var j = 0; j < al.length; j++) {
      if (al[j] === action) return { handled: true, reply: row.handler(params) };
    }
  }
  return { handled: false };
}

/* THE APP'S ENTRY POINT (speed, 2026-09-26). The React bridge asks google.script.run for `callServer` first, so this
   wrapper is what the app reaches; it runs apiCall unchanged and stamps two fields on an object reply:
     serverMs   time spent inside this execution (the round trip minus this is Google starting the script);
     dataEpoch  the data version (CACHE:COCKPIT_EPOCH): every write bumps it, so the browser's read cache can tell
                that something changed elsewhere (a trigger, another device) and drop what it holds. */
/* THE ACTION CATALOG (describe_actions). Everything but `params` is read live from this file's own tables
   (API_ACTION_REGISTRY, COCKPIT_PURE_READS, _adminActions); `params`, the destructive set and the undo hints come from
   action_catalog_data.js, which scratch/gen_action_catalog.js generates from the handlers' source (a probe fails if stale).
   kind: read | destructive | admin (key needed over HTTP; sim_/demo_) | write. */
function describeActions() {
  var data = (typeof ACTION_CATALOG_DATA !== 'undefined' && ACTION_CATALOG_DATA) ? ACTION_CATALOG_DATA : { actions: {}, destructive: [] };
  var admin = _adminActions();
  var destructive = {};
  (data.destructive || []).forEach(function (n) { destructive[n] = true; });
  var dre = data.destructiveNames ? new RegExp(data.destructiveNames) : null;
  var list = [];
  API_ACTION_REGISTRY.forEach(function (row) {
    var d = (data.actions || {})[row.action] || {};
    var names = [row.action].concat(row.alias || []);
    var isRead = names.some(function (n) { return !!COCKPIT_PURE_READS[n]; });
    var isAdmin = names.some(function (n) { return !!admin[n]; }) || row.scope === 'admin' || row.scope === 'sim' || /^(sim|demo)_/.test(row.action);
    var isDestructive = !!destructive[row.action] || (isAdmin && !!dre && dre.test(row.action));
    var kind = isRead ? 'read' : (isDestructive ? 'destructive' : (isAdmin ? 'admin' : 'write'));
    var e = { name: row.action, aliases: row.alias || [], kind: kind, gated: isAdmin, params: d.params || [], dryRun: !!d.dryRun };
    if (d.replaces) e.replaces = true;
    if (d.note) e.description = d.note;
    var undo = null;
    if (d.undoVia) undo = { via: d.undoVia };
    else if (d.undoFields && d.undoFields.length) undo = { via: row.action, reply: d.undoFields, note: 'the reply carries the previous values; call again with them' };
    if (undo && kind !== 'read') e.undo = undo;
    list.push(e);
  });
  var counts = {};
  list.forEach(function (e) { counts[e.kind] = (counts[e.kind] || 0) + 1; });
  return { ok: true, status: 'success', count: list.length, counts: counts, actions: list };
}

function callServer(action, params) {
  var t0 = Date.now();
  if (typeof sfMarkAppCall === 'function') sfMarkAppCall();   // the app asked: long holders give way to saves (S11b)
  try { return _stampReply(apiCall(action, params), t0); }
  finally { if (typeof sfFlushReplanDue === 'function') sfFlushReplanDue(); }
}

/* THE FOLLOW-UP OF A REPLAN THAT GAVE WAY (S11b): a one-shot trigger two minutes after it (sfFlushReplanDue). If no
   complete replan ran since, it runs one, the way rebalance does (satellites, then the engine), itself giving way to a
   save; else it does nothing. It removes its own trigger first. */
function runYieldedReplan() {
  try {
    if (typeof ScriptApp !== 'undefined') {
      ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'runYieldedReplan') { try { ScriptApp.deleteTrigger(tr); } catch (eDel) {} } });
    }
  } catch (eTr) {}
  var c = (typeof _sfLockCache === 'function') ? _sfLockCache() : null;
  var due = 0;
  try { due = c ? Number(c.get(SF_REPLAN_DUE_KEY)) || 0 : 0; } catch (eC) { due = 0; }
  var last = Number(PropertiesService.getScriptProperties().getProperty('LAST_SCHEDULING_ENGINE_RUN_MS')) || 0;
  if (!due || last >= due) return { ran: false, reason: due ? 'a complete replan ran after it' : 'nothing due' };
  var run = sfYieldScope(true, function () {
    try { if (typeof syncLectureSatellites === 'function') syncLectureSatellites(); } catch (eSat) { Logger.log("follow-up satellites: " + eSat); }
    if (sfShouldYield()) return { status: 'yielded', yielded: true };
    return runNewSchedulingEngine({ yieldToWriters: true });
  });
  if (!(run && run.yielded) && c) { try { c.remove(SF_REPLAN_DUE_KEY); } catch (eR) {} }
  sfFlushReplanDue();
  return { ran: true, yielded: !!(run && run.yielded), status: run && run.status };
}
function _stampReply(res, t0) {
  if (res && typeof res === 'object' && !Array.isArray(res)) {
    try {
      res.serverMs = Date.now() - t0;
      res.dataEpoch = (typeof _getCockpitEpoch === 'function') ? _getCockpitEpoch() : null;
    } catch (e) { /* a reply is never lost to its stamp */ }
  }
  return res;
}

/* Calls that are not reads but must not drop the cockpit cache or bump the data epoch: a preview (dryRun) changes
   nothing, and "seen" on an attention item only records that it was shown (the Today strip sends it on every visit,
   which used to throw the server's cached plan away each time). */
function _isNonInvalidatingCall(action, params) {
  var p = params || {};
  if (p.dryRun === true || p.dryRun === 'true') return true;
  if (action === 'attention_answer' && String(p.answer || '') === 'seen') return true;
  return false;
}

function apiCall(action, params) {
  /* Every client action crosses here, so this is the one place a mutation has
     to announce itself. Anything that is not a known pure read leaves the
     cockpit cache dropped, and the screen cannot then show a world that has
     moved on. Placed before the chain rather than around it: the chain is ~149
     early-returning branches with no single exit, and a wrapper would put a
     second declaration of apiCall ahead of this one, which `test_api_call.js`
     and `_stage_api_call.py` locate by that exact header line and brace-match
     from. Dropping it on the way in is equivalent -- the mutation empties the
     cache, the read that follows recomputes. */
  try {
    var _readKey = String(action || '').toLowerCase();
    var _isMutation = !COCKPIT_PURE_READS[_readKey] && !_isNonInvalidatingCall(_readKey, params);
    // room first: a full property store fails every write after this line (storageGuardFirst, module5a_reflections.js)
    if (_isMutation && typeof storageGuardFirst === 'function') {
      try { storageGuardFirst(); } catch (_sgErr) {}
    }
    if (_isMutation && typeof invalidateCockpitCache === 'function') {
      invalidateCockpitCache();
    }
  } catch (_invErr) { /* a failed invalidation must never fail the action */ }

  /* ONE READ OF THE STORE PER PURE READ (2026-10-01, the student: "why is loading Progress always ultra slow"). Measured:
     get_progress 30-48 s of server time on production, from 66 full reads of the ~450 KB property store; explain_plan
     ("Why here?") 380, get_homework_list 273, get_attention 37, get_containers 30. Every reader asks the store again, and
     each full read is a round trip. A pure read now runs inside one read snapshot (withReadSnapshot, assignment_state.js):
     the first full read is kept, the rest are memory, and a write still goes through to the store. Re-entry is a no-op
     (withReadSnapshot runs fn() directly inside an open snapshot), so the call below runs the chain once. */
  if (COCKPIT_PURE_READS[String(action || '').toLowerCase()] && String(action).toLowerCase() !== 'data_epoch' && String(action).toLowerCase() !== 'describe_actions' && typeof withReadSnapshot === 'function'
      && typeof _scopedPropertiesStore !== 'undefined' && !_scopedPropertiesStore) {
    return withReadSnapshot(function () { return apiCall(action, params); });
  }

  params = params || {};
  action = (action || "").toLowerCase();

  try {
    /* Piece 2: a row carrying a handler is served from the table and the chain
       below never sees it. Inside the try on purpose, so a handler that throws
       is caught by the same catch the chain already relies on. The cache
       invalidation above has already run by this point, so a routed MUTATION
       still drops the cockpit cache. */
    var _routed = _dispatchRegisteredAction(action, params);
    if (_routed && _routed.handled) return _routed.reply;

    if (action === "sim_state") {
      var stateRes = (typeof getSimulationLabState === "function") ? getSimulationLabState() : { error: "getSimulationLabState not available" };
      return { status: "success", action: action, state: stateRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_stage") {
      var phase = (params.phase !== undefined) ? params.phase : 0;
      var stageRes = (typeof stageSimulationScenario === "function") ? stageSimulationScenario(phase) : { error: "stageSimulationScenario not available" };
      return { status: "success", action: action, stage: stageRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_clock") {
      var op = params.op || "status";
      if (op === "advance_mins" || op === "mins") {
        Clock.advanceMinutes(parseInt(params.mins || 50, 10));
      } else if (op === "advance_hours" || op === "hours") {
        Clock.advanceHours(parseFloat(params.hours || 2));
      } else if (op === "jump_triage") {
        Clock.advanceToTime(21, 0);
      } else if (op === "tomorrow_morning") {
        Clock.advanceToTime(8, 0);
      } else if (op === "reset") {
        Clock.reset();
      } else if (op === "set") {
        Clock.set(params.time);
      }
      return { status: "success", action: action, operation: op, clock: Clock.getState(), timestamp: new Date().toISOString() };
    }
    if (action === "sim_arm_wipe") {
      var armRes = (typeof armSimulationWipe === "function") ? armSimulationWipe() : { error: "armSimulationWipe not available" };
      return { status: "success", action: action, arm: armRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_wipe") {
      var wipeRes = (typeof executeMasterWipe === "function") ? executeMasterWipe(params.token || "") : { error: "executeMasterWipe not available" };
      return { status: "success", action: action, wipe: wipeRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_reset" || action === "sim_wipe_clean" || action === "reset_sandbox") {
      var cleanRes = (typeof executeCleanReset === "function") ? executeCleanReset() : { error: "executeCleanReset not available" };
      return { status: "success", action: action, reset: cleanRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_snapshot") {
      var snapRes = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot() : { error: "captureSimulationSnapshot not available" };
      return { status: "success", action: action, snapshot: snapRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_diff") {
      var diffRes = (typeof computeSimulationDiff === "function") ? computeSimulationDiff() : { error: "computeSimulationDiff not available" };
      return { status: "success", action: action, diff: diffRes, timestamp: new Date().toISOString() };
    }
    if (action === "sim_pipeline" || action === "sim_morning") {
      var simCal = (typeof getOrCreateSimulationCalendar === "function") ? getOrCreateSimulationCalendar() : null;
      var preSnap = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot(simCal) : null;
      runMorningPipeline();
      var postSnap = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot(simCal) : null;
      var pipeDiff = (typeof computeSimulationDiff === "function") ? computeSimulationDiff(preSnap, postSnap) : null;
      return {
        status: "success",
        action: action,
        message: "Morning pipeline (07:15) executed.",
        diff: pipeDiff,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "sim_sweep" || action === "sim_review_sweep") {
      var sweepNow = Clock.now();
      var sweepRes = (typeof generateRecentLectureReviewBlocks === "function")
        ? generateRecentLectureReviewBlocks({ now: sweepNow })
        : null;
      return {
        status: "success",
        action: action,
        message: "Post-lecture review sweep executed.",
        stats: sweepRes,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "sim_triage") {
      var simCal = (typeof getOrCreateSimulationCalendar === "function") ? getOrCreateSimulationCalendar() : null;
      var triageNow = Clock.now();
      var preSnap = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot(simCal) : null;
      var triageRes = (typeof refreshDebtState === "function") ? refreshDebtState({ calendar: simCal, now: triageNow, mode: "SIMULATION" }) : null;
      var postSnap = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot(simCal) : null;
      var triageDiff = (typeof computeSimulationDiff === "function") ? computeSimulationDiff(preSnap, postSnap) : null;
      return {
        status: "success",
        action: action,
        simulatedTime: triageNow.toISOString(),
        triageResult: triageRes,
        diff: triageDiff,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "sim_compact" || action === "compact") {
      var simCal = (typeof getOrCreateSimulationCalendar === "function") ? getOrCreateSimulationCalendar() : CalendarApp.getDefaultCalendar();
      var cNow = (typeof Clock !== "undefined") ? Clock.now() : new Date();
      var targetDayParam = (params && params.day) ? new Date(params.day) : cNow;
      var preSnap = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot(simCal) : null;
      var compRes = (typeof compactDaySoftRuns === "function")
        ? compactDaySoftRuns(simCal, targetDayParam, { allowEvening: false, lockWindowMs: 0 })
        : { diff: [] };
      var applied = 0;
      if (compRes && compRes.diff && compRes.diff.length > 0) {
        applied = applyCompactionDiff(simCal, compRes.diff);
      }
      var postSnap = (typeof captureSimulationSnapshot === "function") ? captureSimulationSnapshot(simCal) : null;
      var compDiff = (typeof computeSimulationDiff === "function") ? computeSimulationDiff(preSnap, postSnap) : null;
      return {
        status: "success",
        action: action,
        appliedCount: applied,
        diff: compDiff,
        compactionDiff: compRes.diff || [],
        message: "1D Compactor: slid " + applied + " fragmented blocks contiguously into anchor gravity (0 minutes shaved)."
      };
    }
    if (action === "sim_rebase") {
      var rebaseCal = (typeof getOrCreateSimulationCalendar === "function") ? getOrCreateSimulationCalendar() : null;
      var rebaseRes = (typeof runBlackoutRebase === "function") ? runBlackoutRebase({ calendar: rebaseCal, now: Clock.now(), clearManualDebt: true, mode: "SIMULATION" }) : null;
      return { status: "success", action: action, rebaseResult: rebaseRes, timestamp: new Date().toISOString() };
    }
    /* data_epoch: the data version alone, one property read (no snapshot), for the app's 30 s "did anything change" poll. */
    if (action === "data_epoch") {
      return { ok: true, status: "success", dataEpoch: (typeof _getCockpitEpoch === 'function') ? _getCockpitEpoch() : null };
    }
    /* describe_actions: the catalog of every action (name, aliases, kind, params, undo), built from the registry. */
    if (action === "describe_actions") {
      return describeActions();
    }
    /* edit_block: rename / re-describe one StudyFlow block (reversible.js). A write: not in COCKPIT_PURE_READS, so the epoch moves. */
    if (action === "edit_block") {
      return handleEditBlock(params);
    }
    if (action === "reflect_session") {
      var reflectRes = (typeof reflect_session === 'function')
        ? reflect_session(params)
        : { status: "error", message: "reflect_session not available" };
      return reflectRes;
    }
    if (action === "push_session" || action === "push") {
      var pushRes = (typeof push_session === 'function')
        ? push_session(params)
        : { status: "error", message: "push_session not available" };
      return pushRes;
    }
    if (action === "restore_session" || action === "restore") {
      var restoreRes = (typeof restore_session === 'function')
        ? restore_session(params)
        : { status: "error", message: "restore_session not available" };
      return restoreRes;
    }
    if (action === "update_task") {
      var updateRes = (typeof update_task === 'function')
        ? update_task(params)
        : { status: "error", message: "update_task not available" };
      return updateRes;
    }
    if (action === "set_energy") {
      var energyRes = (typeof set_energy === 'function')
        ? set_energy(params)
        : { status: "error", message: "set_energy not available" };
      return energyRes;
    }
    if (action === "rebalance" || action === "rebalance_schedule") {
      /* WHERE THE TIME GOES (S11b): satellites, the engine's phases, the state built for the reply, in ms */
      _SF_PHASES = { last: Date.now(), ms: {} };
      try {
        if (typeof runNewSchedulingEngine === "function") {
          /* Step 0: anchor the lecture satellites before the engine measures
             whitespace, exactly as `runFullSystemPipeline` runs its Stage 2
             ahead of its Stage 4. The order is the whole point: a 📖 Pre-Read or
             🔁 Review written AFTER the engine has packed the day is competing
             for minutes the scheduler has already handed out, so it either lands
             on top of a planned block or cannot be placed at all.

             This belongs HERE and not inside `runNewSchedulingEngine`, which is
             where it looks like it should go. The engine is called from sixteen
             places, including Stage 4 of `runFullSystemPipeline` -- which has
             already synced satellites in its Stage 2. Putting the sync inside
             the engine would run it twice on every morning and full-pipeline
             run: a second `getEventById` scan per lecture, a second cluster
             build, and a second `tryLock`. It reconciles against
             `STUDY_BLOCK_MAP`, so the second pass would mostly find nothing to
             do and charge the run for finding it. The button is the entry point
             that was missing the step, so the button is where it goes.

             The fallback name is not dead: `module2_generator.js` assigns
             `generateNearTermStudyBlocks = syncLectureSatellites` at load time.
             In the dev sandbox neither exists and this is a no-op, which is the
             same way Stage 2 behaves there. */
          /* A dry run must not write to the calendar. `runNewSchedulingEngine`
             honours `opts.dryRun` -- its Step 5 returns before the first
             mutation -- and this sync runs BEFORE the engine, so without the
             guard a preview would anchor satellites to the calendar and then
             report "zero mutations applied". `params` is the caller's bag;
             the UI sends only `dailyCapacity` and `catchUpMinutes`, so the
             Rebalance button is not itself a dry run. The contract is the
             engine's, though, and a dry run is only meaningful if nothing
             on the path writes. */
          var rbDryRun = !!(params && params.dryRun);
          /* A REPLAN THE APP ASKED FOR GIVES WAY TO A WAITING SAVE IN EVERY PHASE (S11, S11b): the satellite sync and the
             engine run in one giving-way scope (sfYieldScope, assignment_state.js); a writer waiting when the satellites
             let go of the lock stops the engine before it starts. The app runs the replan again after the save. */
          var rbRun = (typeof sfYieldScope === "function" ? sfYieldScope : function (on, f) { return f(); })(!rbDryRun, function () {
            if (!rbDryRun && typeof syncLectureSatellites === "function") {
              try { syncLectureSatellites(); } catch(eSat) {
                if (typeof Logger !== "undefined") Logger.log("⚠️ Satellite sync notice: " + eSat);
              }
            } else if (!rbDryRun && typeof generateNearTermStudyBlocks === "function") {
              try { generateNearTermStudyBlocks(); } catch(eGen) {
                if (typeof Logger !== "undefined") Logger.log("⚠️ Satellite sync notice: " + eGen);
              }
            }
            sfPhaseMark('satellites');
            if (typeof sfShouldYield === "function" && sfShouldYield()) return { status: "yielded", yielded: true, created: 0 };
            params.yieldToWriters = !rbDryRun;
            try { return runNewSchedulingEngine(params); } finally { delete params.yieldToWriters; sfPhaseMark('engineEnd'); }
          });
          var rbYielded = !!(rbRun && rbRun.yielded);
          /* What this replan changed, in words the student can check against the calendar (2026-09-27: "Plan updated"
             said nothing, so a rebalance that moved nothing and one that moved ten looked the same). */
          if (rbRun && rbRun.plan) {
            var rbDel = (rbRun.plan.deletions || []).filter(function (d) { return d.reason !== 'user_deleted_reconcile' && d.reason !== 'vanished'; });
            var rbMoved = rbDel.filter(function (d) { return d.reason === 'replan'; }).length;
            var rbNew = (rbRun.plan.newBlocks || []).length;
            var rbOut = rbRun.plan.deficitTelemetry && rbRun.plan.deficitTelemetry.outlook;
            var rbSummary = { added: Math.max(0, rbNew - rbMoved), moved: Math.min(rbMoved, rbNew), removed: Math.max(0, rbDel.length - rbNew),
              short: rbOut ? rbOut.shortCount : 0 };
            var rbWords = [];
            if (rbSummary.moved) rbWords.push(rbSummary.moved + ' block' + (rbSummary.moved === 1 ? '' : 's') + ' moved');
            if (rbSummary.added) rbWords.push(rbSummary.added + ' added');
            if (rbSummary.removed) rbWords.push(rbSummary.removed + ' removed');
            rbSummary.words = rbWords.length ? 'Plan updated: ' + rbWords.join(', ') + '.' : 'Plan checked: nothing needed to change.';
            if (rbRun.plan.trace) rbSummary.trace = rbRun.plan.trace;
          }
        } else if (typeof runFullSystemPipeline === "function") {
          /* `stage: 4` still skips the satellite stage, because `startStage <= 2`
             is false. Left as it was: this arm only runs in an environment with
             no engine at all. */
          runFullSystemPipeline({ stage: 4 });
        }
      } catch(rbErr) {
        if (typeof Logger !== "undefined") Logger.log("[REBALANCE] Pipeline error: " + rbErr);
        var rbFailure = String((rbErr && rbErr.message) || rbErr);
      }
      /* X9 (2026-09-26): the app hydrates from this state after every change, so it covers the window the app draws
         (28 days) unless the caller names one. Built from `params` alone it fell to get_cockpit_state's one-day
         default, and every replan blanked the Week grid. And a planner failure is said, not swallowed as success:
         the state still comes back, so the screen stays drawn. */
      var rbWindow = {};
      for (var rbk in (params || {})) { if (Object.prototype.hasOwnProperty.call(params, rbk)) rbWindow[rbk] = params[rbk]; }
      if (!rbWindow.days && !rbWindow.rangeDays) { var rbPage = (typeof cockpitPageWindow === "function") ? cockpitPageWindow() : { days: 35, days_back: 7 }; rbWindow.days = rbPage.days; if (rbWindow.days_back == null) rbWindow.days_back = rbPage.days_back; }
      var rbEpoch = (typeof _getCockpitEpoch === "function") ? _getCockpitEpoch() : null;
      sfPhaseMark('summary');
      var refreshedState = (typeof get_cockpit_state === "function")
        ? get_cockpit_state(rbWindow)
        : { status: "success" };
      sfPhaseMark('state');
      var rbPhases = null;
      if (_SF_PHASES) {
        rbPhases = _SF_PHASES.ms;
        // the engine as one number beside its parts
        rbPhases.engine = ['engineLockWait', 'workGraph', 'exams', 'calendarRead', 'readTasks', 'plan', 'blocks', 'mirrors', 'engineEnd']
          .reduce(function (a, k) { return a + (rbPhases[k] || 0); }, 0);
        if (typeof rbPhases.satellites !== 'number') rbPhases.satellites = 0;
        _SF_PHASES = null;
      }
      /* kept, so the app's next read of this window is a hit instead of the same computation again (Q56); apiCall
         keeps it after its own last invalidation, if nothing else changed in between */
      if (!rbFailure && rbEpoch) _COCKPIT_KEEP_AFTER = { window: rbWindow, state: refreshedState, epoch: rbEpoch };
      if (rbFailure) {
        return {
          status: "error",
          action: action,
          message: "The planner stopped before finishing: " + rbFailure,
          state: refreshedState,
          timestamp: new Date().toISOString()
        };
      }
      return {
        status: "success",
        action: action,
        message: (typeof rbYielded !== 'undefined' && rbYielded) ? "Plan paused for a change being saved; it finishes after it."
          : (typeof rbSummary !== 'undefined' && rbSummary) ? rbSummary.words : "Autonomous schedule rebalance complete.",
        summary: (typeof rbSummary !== 'undefined' && rbSummary) ? rbSummary : null,
        yielded: (typeof rbYielded !== 'undefined' && rbYielded) || undefined,
        phaseMs: rbPhases || undefined,
        state: refreshedState,
        timestamp: new Date().toISOString()
      };
    }
    /* Studying now, shared with the study app (study_now.js). */
    if (action === "study_now_get") return studyNowGet();
    if (action === "harness_sync") return harnessSync(params);
    if (action === "harness_metrics") return harnessMetrics(params);
    if (action === "routine_set") return routineSet(params);
    if (action === "rename_course") return renameCourse(params);
    if (action === "course_renames_get") return courseRenamesGet(params);
    if (action === "routines_get") return routinesGet(params);
    if (action === "catch_up_list") return catchUpList(params);
    if (action === "catch_up_seen") return catchUpSeen(params);
    if (action === "missed_lectures_get") return missedLecturesGet(params);
    if (action === "missed_lecture_seen") return missedLectureSeen(params);
    if (action === "study_now_set") return studyNowSet(params);
    if (action === "study_now_clear") return studyNowClear(params);
    if (action === "log_focus_session" || action === "log_pomodoro") {
      /* THE STUDY LEDGER (SF1): focused minutes are credited to the work and the day (assignment_state.js
         logFocusSession). This used to store nothing unless "+1 chunk" was pressed, and answer minutesLogged anyway,
         so the app said "Logged 25 min of focus" over a no-op. The old call shape (completedChunk:true) is accepted:
         its minutes count like any others. */
      var lfRes = (typeof logFocusSession === "function") ? logFocusSession(params) : { status: "error", message: "logFocusSession not available" };
      lfRes.timestamp = new Date().toISOString();
      return lfRes;
    }
    if (action === "correct_focus_minutes") {
      /* take minutes back off a day (assignment_state.js correctFocusMinutes): once per correctionId, audited */
      var cfRes = (typeof correctFocusMinutes === "function") ? correctFocusMinutes(params) : { status: "error", message: "correctFocusMinutes not available" };
      cfRes.timestamp = new Date().toISOString();
      return cfRes;
    }
    if (action === "get_progress") {
      var gpRes = (typeof getProgress === "function") ? getProgress(params) : { status: "error", message: "getProgress not available" };
      gpRes.timestamp = new Date().toISOString();
      return gpRes;
    }
    /* Your focus (Q128, focus_day.js): focus per day, by kind of time and by hour, the best hours, the week's change. */
    if (action === "get_focus_report") {
      return (typeof getFocusReport === "function") ? getFocusReport(params) : { status: "error", message: "getFocusReport not available" };
    }
    if (action === "focus_experiment") {
      return (typeof focusExperiment === "function") ? focusExperiment(params) : { status: "error", message: "focusExperiment not available" };
    }
    if (action === "update_system_settings") {
      /* THE DOOR THE REACT APP USES (backendBridge.ts). It translates the app's WorkstationSettings shape
         into the registry's own store keys and hands them to handleSaveSystemSettings, which validates and
         writes. It used to be a second, parallel writer that:
           - wrote four keys the registry never reads (planning_horizon_days, materialization_horizon_hours,
             exam_quiet_buffer_min, anchor_deduction_min; the registry's are planning_horizon,
             materialization_horizon, default_exam_quiet_buffer, anchor_deduction), so those settings were
             saved and inert -- the reply said success and the engine read the default;
           - accepted a hardcoded 25 of the registry's 66 keys;
           - skipped validation, including the sleep-window rule, so "day starts at 05:00" was stored and then
             quietly overruled by the planner.
         Now there is ONE writer. A refused value is reported with its reason and NOTHING is saved (the batch
         is atomic), and the workstation copy is only updated after a save that actually happened.
         Pinned by scratch/overhaul/probe_f22_settings_door.js, which asserts the number the engine READS. */
      var incomingRaw = params.settings || "{}";
      var incoming = {};
      try {
        incoming = JSON.parse(typeof incomingRaw === "string" ? incomingRaw : JSON.stringify(incomingRaw));
      } catch (parseErr) {
        return { status: "error", action: action, saved: false, message: "settings is not valid JSON, so nothing was saved.", timestamp: new Date().toISOString() };
      }
      if (!incoming || typeof incoming !== "object") incoming = {};

      var uwsPolicies = {};
      var uwsB = incoming.boundaries || {};
      var uwsFr = incoming.focusRhythm || {};
      var uwsCv = incoming.cognitiveViability || {};
      var uwsPh = incoming.planningHorizons || {};
      var uwsEp = incoming.examPolicy || {};

      /* WorkstationSettings -> registry store keys. */
      if (uwsB.sleepStart)      uwsPolicies.sleep_start   = uwsB.sleepStart;
      if (uwsB.wakeUp)          uwsPolicies.sleep_end     = uwsB.wakeUp;
      if (uwsB.weekdayStart)    uwsPolicies.daytime_start = uwsB.weekdayStart;
      if (uwsB.preferredDayEnd) uwsPolicies.daytime_end   = uwsB.preferredDayEnd;
      if (typeof uwsFr.chunkMinutes === "number")        uwsPolicies.default_chunk_duration = uwsFr.chunkMinutes;
      if (typeof uwsFr.breakMinutes === "number")        uwsPolicies.default_break_duration = uwsFr.breakMinutes;
      if (typeof uwsFr.travelBufferMinutes === "number") uwsPolicies.default_travel_buffer  = uwsFr.travelBufferMinutes;
      if (typeof uwsFr.preReadMinutes === "number")      uwsPolicies.default_preread_min    = uwsFr.preReadMinutes;
      if (typeof uwsFr.reviewMinutes === "number")       uwsPolicies.default_review_min     = uwsFr.reviewMinutes;
      if (typeof uwsCv.baselineChunksPerDay === "number") uwsPolicies.baseline_chunks = uwsCv.baselineChunksPerDay;
      if (typeof uwsCv.maxChunksPerDay === "number")      uwsPolicies.max_chunks      = uwsCv.maxChunksPerDay;
      if (typeof uwsPh.planningHorizonDays === "number")       uwsPolicies.planning_horizon        = uwsPh.planningHorizonDays;
      if (typeof uwsPh.calendarWriteHorizonHours === "number") uwsPolicies.materialization_horizon = uwsPh.calendarWriteHorizonHours;
      if (typeof uwsEp.preExamTaperHours === "number")         uwsPolicies.exam_taper_hours        = uwsEp.preExamTaperHours;
      if (typeof uwsEp.preExamQuietBufferMinutes === "number") uwsPolicies.default_exam_quiet_buffer = uwsEp.preExamQuietBufferMinutes;
      if (typeof uwsEp.examRunwayDays === "number")            uwsPolicies.runway_cutoff_hours     = uwsEp.examRunwayDays * 24;

      /* Top-level scalars: a registry store key passes straight through (derived from the registry, not a
         hardcoded list, so a knob added there is reachable here); the four legacy names map to the
         registry's; anything else is passed on so the writer REPORTS it as ignored instead of this door
         swallowing it. Nested objects are the app's own shape and are handled above. */
      var uwsAlias = {
        planning_horizon_days: "planning_horizon",
        materialization_horizon_hours: "materialization_horizon",
        exam_quiet_buffer_min: "default_exam_quiet_buffer",
        anchor_deduction_min: "anchor_deduction"
      };
      for (var uwsKey in incoming) {
        if (!Object.prototype.hasOwnProperty.call(incoming, uwsKey)) continue;
        var uwsVal = incoming[uwsKey];
        if (uwsVal === undefined || uwsVal === null || typeof uwsVal === "object") continue;
        uwsPolicies[uwsAlias[uwsKey] || uwsKey] = uwsVal;
      }

      var uwsSaved = handleSaveSystemSettings({ policies: uwsPolicies });
      if (!uwsSaved || uwsSaved.status !== "success") {
        return {
          status: "error", action: action, saved: false,
          message: (uwsSaved && uwsSaved.message) || "The settings were not saved.",
          rejected: (uwsSaved && uwsSaved.rejected) || [],
          timestamp: new Date().toISOString()
        };
      }
      var uwsProps = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
      if (uwsProps) {
        /* The original shape, for the WebApp to read back. Written only after a save that happened. */
        uwsProps.setProperty("USER_WORKSTATION_SETTINGS", typeof incomingRaw === "string" ? incomingRaw : JSON.stringify(incomingRaw));
      }
      if (typeof invalidatePolicyCache === "function") { try { invalidatePolicyCache(); } catch (e2) {} }
      /* The cockpit cache too: settings change the schedule. */
      if (typeof invalidateCockpitCache === "function") { try { invalidateCockpitCache(); } catch (e2) {} }
      return {
        status: "success",
        action: action,
        message: "Workstation settings saved.",
        savedKeys: uwsSaved.savedKeys || [],
        ignoredKeys: uwsSaved.ignoredKeys || [],
        timestamp: new Date().toISOString()
      };
    }
    if (action === "export_backup") {
      /* Serialise every PropertiesService key into a self-contained JSON envelope.
         This is the full cloud backup: tasks, sessions, overrides, containers, policies. */
      var exportProps = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
      var envelope = {
        version: 4,
        exportedAt: new Date().toISOString(),
        properties: {}
      };
      if (exportProps) {
        try {
          /* ONE bulk read (it was a getProperty per key), and the digest run_migrations checks against. */
          var exportAll = exportProps.getProperties();
          Object.keys(exportAll).forEach(function (ek) {
            /* Skip secrets and trigger metadata. */
            if (ek === "SCRIPT_SECRET" || ek === "ADMIN_KEY" || ek.indexOf("TRIGGER_") === 0) return;
            envelope.properties[ek] = exportAll[ek];
          });
          envelope.digest = (typeof storeDigest === "function") ? storeDigest(exportAll) : null;
        } catch (exportErr) {
          return { status: "error", message: "Failed to read properties: " + String(exportErr), action: action };
        }
      }
      return {
        status: "success",
        action: action,
        backup: JSON.stringify(envelope),
        digest: envelope.digest,
        keyCount: Object.keys(envelope.properties).length,
        exportedAt: envelope.exportedAt,
        message: "Backup exported. " + Object.keys(envelope.properties).length + " properties serialised.",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "import_backup") {
      /* Validate and restore a backup envelope produced by export_backup.
         Only restores properties from the envelope — does NOT wipe keys missing from the backup,
         so partial restores and merges are safe. Pass params.wipe=true to fully reset first. */
      var importRaw = params.backup || params.data || "{}";
      var importEnvelope = {};
      try {
        importEnvelope = JSON.parse(typeof importRaw === "string" ? importRaw : JSON.stringify(importRaw));
      } catch (importParseErr) {
        return { status: "error", message: "Invalid backup JSON: " + String(importParseErr), action: action };
      }
      if (!importEnvelope.properties || typeof importEnvelope.properties !== "object") {
        return { status: "error", message: "Backup envelope missing 'properties' map.", action: action };
      }
      var importProps = (typeof PropertiesService !== "undefined") ? PropertiesService.getScriptProperties() : null;
      if (!importProps) {
        return { status: "error", message: "PropertiesService not available.", action: action };
      }
      var importedCount = 0;
      var skippedKeys = [];
      var bringsRetired = false;
      var IMPORT_BLOCK_LIST = ["SCRIPT_SECRET", "ADMIN_KEY"];
      try {
        /* ONE WRITE (F-41). A wipe used to delete every key and then write the backup back one key at a time, so a
           failure part-way left a half-empty store. The restored map (plus the secrets, which a backup never carries)
           is now written in a single setProperties call; with wipe it replaces everything else in the same call. */
        var importWipe = (params.wipe === true || params.wipe === "true");
        var restoreMap = {};
        Object.keys(importEnvelope.properties).forEach(function (pk) {
          if (IMPORT_BLOCK_LIST.indexOf(pk) !== -1) { skippedKeys.push(pk); return; }
          var pv = importEnvelope.properties[pk];
          if (pv !== null && pv !== undefined) { restoreMap[pk] = String(pv); importedCount++; }
        });
        if (importWipe) {
          var keepSecrets = importProps.getProperties();
          IMPORT_BLOCK_LIST.forEach(function (sk) { if (keepSecrets[sk] !== undefined && keepSecrets[sk] !== null) restoreMap[sk] = keepSecrets[sk]; });
        }
        /* A backup from before a migration brings a retired layout back, which nothing reads any more (P8-1). Its
           schema version comes with it (none = 0), so migration_status shows the migrations as pending again and
           run_migrations folds it in. A merge would otherwise keep the newer version and strand the old data. */
        var schemaKey = (typeof SCHEMA_VERSION_KEY !== "undefined") ? SCHEMA_VERSION_KEY : "SCHEMA_VERSION";
        bringsRetired = (typeof _erRetiredStoreOf === "function")
          && Object.keys(restoreMap).some(function (rk) { return !!_erRetiredStoreOf(rk); });
        importProps.setProperties(restoreMap, importWipe);
        if (bringsRetired && !importWipe && !(schemaKey in restoreMap)) importProps.deleteProperty(schemaKey);   // a wipe already dropped it
      } catch (importWriteErr) {
        return { status: "error", message: "Failed to write properties: " + String(importWriteErr), action: action };
      }
      /* Invalidate caches so the restored state takes effect immediately. */
      if (typeof invalidatePolicyCache === "function") { try { invalidatePolicyCache(); } catch(e3){} }
      if (typeof invalidateCockpitCache === "function") { try { invalidateCockpitCache(); } catch(e3){} }
      return {
        status: "success",
        action: action,
        importedCount: importedCount,
        skippedKeys: skippedKeys,
        backupVersion: importEnvelope.version || "unknown",
        backupExportedAt: importEnvelope.exportedAt || "unknown",
        migrationsPending: !!bringsRetired,
        message: "Backup restored. " + importedCount + " properties imported."
          + (bringsRetired ? " It is from before a store migration: run run_migrations to bring it up to date." : ""),
        timestamp: new Date().toISOString()
      };
    }
    if (action === "get_cockpit_state" || action === "cockpit_state") {
      /* The requested day has to reach the cache reader, or the timeline's date
         arrows are decoration: the client has always sent `targetDateMs` and
         this call used to drop it on the floor. */
      var cockpitRes = (typeof getCachedCockpitState === "function")
        ? getCachedCockpitState(params)
        : ((typeof get_cockpit_state === "function") ? get_cockpit_state(params) : { status: "error", message: "get_cockpit_state not available" });
      try {
        return JSON.parse(JSON.stringify(cockpitRes));
      } catch(serErr) {
        return cockpitRes;
      }
    }
    if (action === "force_refresh_cockpit" || action === "refresh_cockpit") {
      var refreshRes = (typeof computeAndCacheCockpitState === "function")
        ? computeAndCacheCockpitState(params)
        : ((typeof get_cockpit_state === "function") ? get_cockpit_state(params) : { status: "error", message: "refresh not available" });
      try {
        return JSON.parse(JSON.stringify(refreshRes));
      } catch(serErr) {
        return refreshRes;
      }
    }
    if (action === "assign_event_to_container" || action === "assign_event_group") {
      var assignRes = (typeof assign_event_to_container === 'function')
        ? assign_event_to_container(params)
        : { status: "error", message: "assign_event_to_container not available" };
      return assignRes;
    }
    if (action === "schedule_dry_run") {
      var dryRes = (typeof runNewSchedulingEngine === 'function')
        ? runNewSchedulingEngine({ dryRun: true })
        : { status: "error", message: "runNewSchedulingEngine not available" };
      return dryRes;
    }
    if (action === "schedule_run") {
      var schedRes = (typeof runNewSchedulingEngine === 'function')
        ? runNewSchedulingEngine()
        : { status: "error", message: "runNewSchedulingEngine not available" };
      return schedRes;
    }
    if (action === "list_legacy_placeholders") {
      var listRes = (typeof listLegacyPlaceholders === 'function')
        ? listLegacyPlaceholders()
        : [];
      return { status: "success", action: action, events: listRes };
    }
    if (action === "purge_legacy_placeholders") {
      var isConfirmed = (params.confirmed === true || params.confirm === true || params.confirmed === "true");
      var purgeRes = (typeof purgeLegacyPlaceholders === 'function')
        ? purgeLegacyPlaceholders(isConfirmed)
        : { status: "error", message: "purgeLegacyPlaceholders not available" };
      return purgeRes;
    }
    if (action === "cleanup_duplicates" || action === "dedup") {
      var dedupRes = (typeof cleanupAllDuplicates === 'function')
        ? cleanupAllDuplicates()
        : { status: "error", message: "cleanupAllDuplicates not available" };
      return (dedupRes && typeof dedupRes === 'object' && !Array.isArray(dedupRes)) ? Object.assign({}, dedupRes, { action: action }) : dedupRes;   // the worker names ITSELF, so a caller that asked by the alias `dedup` was answered with `cleanup_duplicates`
    }
    if (action === "reflect") {
      var statusParam = params.status || params.type || "flow";
      var eventIdParam = params.eventId || null;
      var minsParam = params.mins || null;
      var reflectStats = (typeof applyInstantReflection === 'function')
        ? applyInstantReflection(statusParam, eventIdParam, minsParam)
        : { error: "applyInstantReflection not available" };
      return {
        status: (reflectStats && reflectStats.status) ? reflectStats.status : "success",
        action: action,
        message: (reflectStats && reflectStats.message) ? reflectStats.message : "Reflection applied",
        reflectionResult: reflectStats,
        timestamp: new Date().toISOString()
      };
    }
    /* "DO TODAY" on a task (2026-09-27, the to-do app's first action): the task gets the first claim on today's free
       time (one block, before every priority class) and the plan is made again. The reply says when it landed, or
       that today has no free time left. clear:true takes the request back (its Undo). */
    /* ONE CATCH-UP DEBT REMOVED, AND PUT BACK (2026-09-27). A debt the student does not owe (an old overdue-deadline
       debt, a missed lecture they caught up on elsewhere) could only be worked off block by block. dismiss_debt
       removes one record and replies with it, so restore_debt (its Undo) puts exactly that record back. Only debt
       records: nothing else can be removed through here. Admin over HTTP (they delete). */
    /* Read-only: every pre-read / review record, with the lecture it belongs to (diagnostics, 2026-09-27). */
    if (action === "inspect_satellites") {
      var isMap = (typeof getSessionMap === "function") ? getSessionMap() : {};
      var isRows = Object.keys(isMap).filter(function (k) { return isMap[k] && isMap[k].satellite === true; }).map(function (k) {
        var r = isMap[k];
        return { key: k, eventId: r.eventId || r.calendarEventId || null, start: r.plannedStart || (r.startMs ? new Date(r.startMs).toISOString() : null),
          title: r.title || null, status: r.status || null, anchor: r.anchorUid || r.lectureUid || r.uid || null };
      });
      return { status: "success", action: action, count: isRows.length, satellites: isRows };
    }
    /* "Use this time": today's deleted slots stop holding their time empty (their records stay, marked released). */
    if (action === "release_cleared_slots") {
      var rcNow = (typeof Clock !== "undefined") ? Clock.now().getTime() : Date.now();
      var rcDay = new Date(rcNow), rcEnd = new Date(rcDay.getFullYear(), rcDay.getMonth(), rcDay.getDate() + 1).getTime();
      var rcN = 0;
      // by the STORED key (a record's id field is not always its key)
      var rcMap = (typeof getSessionMap === "function") ? getSessionMap() : {};
      Object.keys(rcMap).forEach(function (rk) {
        var r = rcMap[rk];
        // all:true -- every future day (the one-off repair after the double-record bug, 2026-09-27)
        // one slot only (the Undo of "Not now"): by its key, or its record's own id
        if (params.key && String(params.key) !== rk && String(params.key) !== String(r && r.id)) return;
        if (r && r.status === 'user_deleted' && r.endMs > rcNow && (params.all === true || params.all === 'true' || r.startMs < rcEnd)) {
          upsertSessionRecord(rk, { status: 'engine_deleted', releasedAt: rcNow, deleteReason: 'released_by_student' }); rcN++;
        }
      });
      try { runNewSchedulingEngine({}); } catch (eRc) {}
      return { status: "success", action: action, released: rcN, message: rcN ? ("The time is yours again: " + rcN + " cleared slot" + (rcN === 1 ? "" : "s") + " can be planned.") : "Nothing was being kept empty today.",
        state: (typeof get_cockpit_state === "function") ? get_cockpit_state(params) : null };
    }
    if (action === "dismiss_debt") {
      var ddKey = String(params.key || '');
      var ddMap = (typeof getSessionMap === "function") ? getSessionMap() : {};
      var ddRec = ddMap[ddKey];
      if (!ddRec || !(ddRec.sessionType === 'manual_debt' || ddRec.reflection === 'stuck' || /^(LECTURE_DEBT|REVIEW_DEBT|REVIEW|OVERDUE):/.test(ddKey))) {
        return { status: "error", action: action, message: "That is not a catch-up debt." };
      }
      removeSessionRecord(ddKey);
      try { runNewSchedulingEngine({}); } catch (eDd) {}
      return { status: "success", action: action, key: ddKey, record: ddRec, message: "Removed from Catch-up." };
    }
    /* BOOK TIME FOR ONE CATCH-UP, OR TAKE IT BACK (2026-09-29). Catch-up is never placed by itself any more (see
       _debtScan): the student books the ones they want. booked:false (its Undo) unbooks it, and the engine's orphan
       sweep takes the blocks it had off the calendar. */
    if (action === "book_debt") {
      var bdKey = String(params.key || '');
      var bdRec = (typeof getSessionRecord === "function") ? getSessionRecord(bdKey) : null;
      if (!bdRec || !(bdRec.sessionType === 'manual_debt' || bdRec.reflection === 'stuck' || /^(LECTURE_DEBT|REVIEW_DEBT|REVIEW|OVERDUE):/.test(bdKey))) {
        return { status: "error", action: action, message: "That is not a catch-up debt." };
      }
      var bdOn = !(params.booked === false || params.booked === 'false');
      if ((bdRec.booked === true) === bdOn) return { status: "success", action: action, changed: false, message: "Already so; nothing changed." };
      upsertSessionRecord(bdKey, { booked: bdOn });
      try { runNewSchedulingEngine({}); } catch (eBd) { Logger.log("book_debt: engine " + eBd); }
      /* What the plan did with it, said plainly: a full week places nothing, and "Booked" alone would be a lie. */
      var bdNow = (typeof Clock !== "undefined") ? Clock.now().getTime() : Date.now();
      var bdCourse = (typeof _debtCourseKey === "function") ? _debtCourseKey(bdRec.course) : bdRec.course;
      var bdBlocks = ((typeof listAllSessionRecords === "function") ? listAllSessionRecords() : []).filter(function (r) {
        return r && r.sessionType === 'debt_catchup' && r.startMs > bdNow && r.status !== 'engine_deleted' && r.status !== 'user_deleted'
          && String(r.taskId || '') === 'catchup:' + bdCourse;
      }).sort(function (a, b) { return a.startMs - b.startMs; });
      var bdMsg = !bdOn ? "Not booked: its catch-up time is taken off the plan."
        : bdBlocks.length ? ("Booked: " + bdBlocks.length + " catch-up block" + (bdBlocks.length === 1 ? "" : "s") + " for " + bdCourse + ", the first "
          + Utilities.formatDate(new Date(bdBlocks[0].startMs), Session.getScriptTimeZone(), "EEE HH:mm") + ".")
        : ("Booked, but this week has no free time left for it: exams and hand-ins come first. It goes in as soon as there is room.");
      return { status: "success", action: action, key: bdKey, booked: bdOn, placedBlocks: bdBlocks.length,
        undo: { action: "book_debt", params: { key: bdKey, booked: !bdOn } }, message: bdMsg };
    }
    if (action === "restore_debt") {
      if (!params.key || !params.record || typeof params.record !== 'object') return { status: "error", action: action, message: "key and record are required" };
      upsertSessionRecord(String(params.key), params.record);
      try { runNewSchedulingEngine({}); } catch (eRd) {}
      return { status: "success", action: action, message: "The catch-up is back." };
    }
    if (action === "do_today") {
      var dtTask = (typeof getTaskRecord === "function") ? getTaskRecord(params.taskId) : null;
      if (!dtTask) return { status: "error", action: action, message: "No such work." };
      var dtNow = (typeof Clock !== "undefined") ? Clock.now().getTime() : Date.now();
      upsertTaskRecord(dtTask.id, { doTodayMs: (params.clear === true || params.clear === 'true') ? null : dtNow });
      try { runNewSchedulingEngine({}); } catch (eDt) { Logger.log("do_today: engine " + eDt); }
      var dtDay0 = new Date(dtNow); dtDay0.setHours(0, 0, 0, 0);
      var dtEnd = dtDay0.getTime() + 86400000;
      var dtBlocks = ((typeof listAllSessionRecords === "function") ? listAllSessionRecords() : []).filter(function (r) {
        return r && r.taskId === dtTask.id && r.startMs >= dtNow && r.startMs < dtEnd && r.status !== 'engine_deleted' && r.status !== 'user_deleted';
      }).sort(function (a, b) { return a.startMs - b.startMs; });
      var dtMsg = (params.clear === true || params.clear === 'true') ? "Back to the plan's own order."
        : dtBlocks.length ? (dtTask.title + " today at " + Utilities.formatDate(new Date(dtBlocks[0].startMs), Session.getScriptTimeZone(), "HH:mm") + ".")
        : ("No free time left today for " + dtTask.title + "; it goes first tomorrow.");
      return { status: "success", action: action, message: dtMsg, state: (typeof get_cockpit_state === "function") ? get_cockpit_state(params) : null,
        timestamp: new Date().toISOString() };
    }
    /* "LEAN IN" (2026-09-30, the student: "focus on one thing until the exam", not for a number of days). params
       { taskId, until, untilMs?, clear? }: the work has the first claim on the day's chunks until an END, which is one of
         until: 'due'    its own date (an exam's sitting, a hand-in's deadline; refused when it has only an assumed one)
         untilMs         a date (ms), e.g. another exam's sitting, from the list the app shows
         until: 'open'   until the student stops it, or the work is done or skipped
       (scheduling_engine.js _leanOn). Undo is the same action with clear. */
    if (action === "lean_in") {
      var liTask = (typeof getTaskRecord === "function") ? getTaskRecord(params.taskId) : null;
      if (!liTask) return { status: "error", action: action, message: "No such work." };
      var liClear = params.clear === true || params.clear === 'true';
      var liNow = (typeof Clock !== "undefined") ? Clock.now().getTime() : Date.now();
      var liEnd = null, liOpen = false;
      if (!liClear) {
        if (params.until === 'open') liOpen = true;
        else if (params.until === 'due') {
          if (liTask.dueAtAssumed || !(Number(liTask.dueAtMs) > liNow)) return { status: "error", action: action, message: liTask.title + " has no date to focus until. Choose another end." };
          liEnd = Number(liTask.dueAtMs);
        } else {
          liEnd = Number(params.untilMs);
          if (!isFinite(liEnd) || liEnd <= liNow || liEnd > Date.UTC(2100, 0, 1)) return { status: "error", action: action, message: "The end of the focus must be a date in the future." };
        }
      }
      upsertTaskRecord(liTask.id, { focusUntilMs: liEnd, focusOpen: liOpen ? true : null });
      try { runNewSchedulingEngine({}); } catch (eLi) { Logger.log("lean_in: engine " + eLi); }
      var liWhen = liOpen ? "until you stop" : (liEnd ? ("until " + Utilities.formatDate(new Date(liEnd), Session.getScriptTimeZone(), "EEE d MMM")) : "");
      return { status: "success", action: action, message: liClear ? "Back to the plan's own order." : ("Focusing on " + liTask.title + " " + liWhen + "."),
        focusUntilMs: liEnd, focusOpen: liOpen, state: (typeof get_cockpit_state === "function") ? get_cockpit_state(params) : null, timestamp: new Date().toISOString() };
    }
    /* SKIP ANY WORK (2026-09-30, the student: "I should be able to skip all Canvas work ... it seems hard coded to only
       skip lectures"). params { taskId, restore? }: the task is closed with the reason 'skipped' (no planned time, no
       questions about it, nothing owed), and restore opens it again. It never deletes: a Canvas task that is deleted
       comes back with the next sync, a skipped one stays skipped. */
    if (action === "skip_task") {
      var skTask = (typeof getTaskRecord === "function") ? getTaskRecord(params.taskId) : null;
      if (!skTask) return { status: "error", action: action, message: "No such work." };
      var skRestore = params.restore === true || params.restore === 'true';
      var skNow = (typeof Clock !== "undefined") ? Clock.now().getTime() : Date.now();
      if (skRestore) upsertTaskRecord(skTask.id, { completed: false, completedAt: null, completedReason: null, skippedAt: null });
      else upsertTaskRecord(skTask.id, { completed: true, completedAt: new Date(skNow).toISOString(), completedReason: 'skipped', skippedAt: skNow, focusUntilMs: null });
      try { runNewSchedulingEngine({}); } catch (eSk) { Logger.log("skip_task: engine " + eSk); }
      return { status: "success", action: action, message: skRestore ? (skTask.title + " is back in the plan.") : ("Skipped " + skTask.title + ". No time is planned for it."),
        state: (typeof get_cockpit_state === "function") ? get_cockpit_state(params) : null, timestamp: new Date().toISOString() };
    }
    if (action === "do_now" || action === "now") {
      var doNowRes = (typeof executeDoItNow === "function") ? executeDoItNow(params) : { status: "error", message: "executeDoItNow not available" };
      /* The operator's own status, not a blanket "success": a refusal (sleep, a lecture now, a vanished block) was
         reported as done, so the app showed a move that never happened (X1). */
      return { status: (doNowRes && doNowRes.status) || "error", action: action, message: (doNowRes && doNowRes.message) || "Do Now applied", result: doNowRes, timestamp: new Date().toISOString() };
    }
    if (action === "get_ops_health") return handleGetOpsHealth();
    /* Study what the student chooses, now, for as long as they say (executeWorkNow, module5a_reflections.js, 2026-10-01). */
    if (action === "work_now") {
      var wnRes = (typeof executeWorkNow === "function") ? executeWorkNow(params) : { status: "error", message: "executeWorkNow not available" };
      // the day controls' shape: a refusal (status warning) rides in `result`, where the app reads it as "not done, because ..."
      return { status: (wnRes && wnRes.status) || "error", action: action, message: (wnRes && wnRes.message) || "", result: wnRes, timestamp: new Date().toISOString() };
    }
    if (action === "keep_momentum" || action === "momentum") {
      var momRes = (typeof executeKeepMomentum === "function") ? executeKeepMomentum() : { status: "error", message: "executeKeepMomentum not available" };
      return { status: (momRes && momRes.status) ? momRes.status : "success", action: action, message: (momRes && momRes.message) || "Keep Momentum applied", result: momRes, timestamp: new Date().toISOString() };
    }
    if (action === "repay_debt" || action === "log_study" || action === "offline_study") {
      var rHours = parseFloat(params.hours || params.h || 1.0);
      var rCourse = params.course || "General";
      var repayRes = (typeof executeRepayOfflineDebt === "function") ? executeRepayOfflineDebt(rCourse, rHours) : { status: "error", message: "executeRepayOfflineDebt not available" };
      return { status: (repayRes && repayRes.status) ? repayRes.status : "success", action: action, message: (repayRes && repayRes.message) || "Study logged & debt repaid", result: repayRes, timestamp: new Date().toISOString() };
    }
    if (action === "defer_session" || action === "defer") {
      var deferRes = (typeof executeDeferCurrent === "function") ? executeDeferCurrent({ eventId: params.eventId || null }) : { status: "error", message: "executeDeferCurrent not available" };
      return { status: "success", action: action, message: (deferRes && deferRes.message) || "Session deferred", result: deferRes, timestamp: new Date().toISOString() };
    }
    if (action === "release_block") {
      var rbRes = (typeof executeReleaseBlock === "function") ? executeReleaseBlock({ eventId: params.eventId || params.id }) : { status: "error", message: "executeReleaseBlock not available" };
      return { status: rbRes.status === "success" ? "success" : (rbRes.status || "error"), action: action, message: rbRes.message, result: rbRes,
        eventId: rbRes.eventId || null, startMs: rbRes.startMs || null, endMs: rbRes.endMs || null,
        undo: rbRes.status === "success" ? { action: "release_cleared_slots", params: { key: rbRes.eventId } } : null, timestamp: new Date().toISOString() };
    }
    if (action === "pause_today" || action === "pause") {
      var pauseRes = (typeof executePauseToday === "function") ? executePauseToday() : { status: "error", message: "executePauseToday not available" };
      return { status: "success", action: action, message: (pauseRes && pauseRes.message) || "Today paused", result: pauseRes, timestamp: new Date().toISOString() };
    }
    if (action === "inspect_calendar_events" || action === "find_events") {
      var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var fromDate = params.from ? new Date(params.from) : new Date();
      var toDate = params.to ? new Date(params.to) : new Date(fromDate.getTime() + 14 * 86400000);
      var queryEvents = cal.getEvents(fromDate, toDate) || [];
      var mapped = queryEvents.map(function(ev) {
        return {
          id: ev.getId(),
          title: ev.getTitle(),
          start: ev.getStartTime().toISOString(),
          end: ev.getEndTime().toISOString(),
          isAllDay: ev.isAllDayEvent(),
          location: ev.getLocation() || "",
          description: (ev.getDescription() || "").slice(0, 100)
        };
      });
      return { status: "success", count: mapped.length, events: mapped };
    }
    /* THE STORE'S OWN HEALTH CHECK (entity_registry.js). A pure read with one batched property read; it is
       what every "no orphans" claim in the overhaul probes calls. */
    /* THE TRIAGE INBOX (triage.js). list_triage is a pure read; resolve_triage writes a remembered decision (accept /
       reclassify / ignore) and is deliberately NOT a pure read, so the cockpit cache is dropped after it. */
    /* DECLARE A COURSE (F-48). A course could only be created by adding a TimeEdit feed URL, so a Canvas-only or
       manual student had no way to say "AI is a course", and nothing may INFER one from punctuation any more
       (extractCourseTag only accepts an enrolled tag). This writes the registry row and, if given, the
       nickname, and opens the course's container seat. Idempotent. A write, so not a pure read. */
    if (action === "register_course") {
      var rcRaw = params.code != null ? params.code : params.courseCode;
      if (typeof rcRaw !== "string" || !rcRaw.trim()) {
        return { status: "error", action: action, message: "code must be text, such as 5DV200 or AI." };
      }
      var rcCode = rcRaw.trim();
      /* Strict on purpose: this is an explicit declaration, so it accepts only what a course code is made of
         (letters and digits in ANY script, and space . - _ inside, up to 24 characters). That admits "MATH 101",
         "ECON-101", "6.006" and Japanese codes, and refuses "Sleep · 8h". The looser _isPlausibleCourseTag is a
         guess about free text and is the wrong tool for a declaration. */
      if (rcCode.length > 24 || !/^[\p{L}\p{N}][\p{L}\p{N} ._\-]*$/u.test(rcCode)) {
        return { status: "error", action: action, message: "\"" + rcCode + "\" is not a usable course code: use letters and digits (space . - _ allowed inside), at most 24 characters." };
      }
      return _runLocked(15000, function () {
        var rcProps = PropertiesService.getScriptProperties();
        var rcRegistry = {};
        try { rcRegistry = JSON.parse(rcProps.getProperty("COURSE_REGISTRY") || "{}") || {}; } catch (rcE) { rcRegistry = {}; }
        var rcKey = rcCode.toUpperCase();
        var rcExisting = null;
        Object.keys(rcRegistry).forEach(function (k) { if (k.toUpperCase() === rcKey) rcExisting = k; });
        var rcName = (typeof params.name === "string" && params.name.trim()) ? params.name.trim() : null;
        var rcAlready = !!rcExisting;
        if (rcExisting) {
          if (rcName) rcRegistry[rcExisting].name = rcName;
        } else {
          rcRegistry[rcKey] = { name: rcName || rcKey, timeeditUrl: null, canvasUrl: null, source: "manual", registeredAt: new Date().toISOString() };
        }
        rcProps.setProperty("COURSE_REGISTRY", JSON.stringify(rcRegistry));
        if (typeof setCourseRemoved === "function") setCourseRemoved(rcKey, false);   // declaring it again lifts a removal (Q55)
        if (typeof params.alias === "string" && params.alias.trim() && typeof upsertCoursePolicyRecord === "function") {
          upsertCoursePolicyRecord(rcKey, { alias: params.alias.trim() });
        }
        if (typeof ensureCourseGroup === "function") { try { ensureCourseGroup(rcKey); } catch (rcG) {} }
        if (typeof invalidateCockpitCache === "function") { try { invalidateCockpitCache(); } catch (rcC) {} }
        return { status: "success", action: action, code: rcKey, alreadyRegistered: rcAlready, timestamp: new Date().toISOString() };
      }, function () { return { status: "busy", busy: true, action: action, message: "Another operation is running; nothing was changed. Try again in a moment." }; });
    }
    /* THE EXAM PLAN (X6, D-20; exam_plan.js). exam_answer: the student says it on the exam itself (Work):
       mine | not_mine | defer | passed | failed | absent | reopen. refresh_exam_questions: ask what is not known
       (the sync does this too). Both write; neither deletes a task. */
    if (action === "exam_answer") {
      var xa = (typeof applyExamAnswer === "function") ? applyExamAnswer(params.taskId, params.answer)
        : { status: "error", message: "The exam plan is not loaded." };
      if (xa.status === "success" && typeof refreshExamQuestions === "function") { try { refreshExamQuestions(); } catch (eXq) {} }
      return { status: xa.status, action: action, message: xa.message, task: xa.task || null, resit: xa.resit || null, timestamp: new Date().toISOString() };
    }
    /* THE WORK GRAPH (W1, work_graph.js): passports and Work made one list. dryRun (the default over HTTP) only
       reports what it would link, create, merge and close. */
    if (action === "reconcile_work_graph") {
      var wg = (typeof reconcileWorkGraph === "function") ? reconcileWorkGraph({ dryRun: params.dryRun === true })
        : { status: "error", message: "The work graph is not loaded." };
      return { status: wg.status === "success" ? "success" : "error", action: action, dryRun: params.dryRun === true, report: wg,
        message: wg.message || null, timestamp: new Date().toISOString() };
    }
    if (action === "refresh_exam_questions") {
      var xq = (typeof refreshExamQuestions === "function") ? refreshExamQuestions() : null;
      return { status: xq ? "success" : "error", action: action, result: xq, timestamp: new Date().toISOString() };
    }
    /* SEVERAL READS, ONE EXECUTION (speed, 2026-09-26). Every call costs ~3.5 s of Google starting the script before it
       does anything, so a screen that needs three reads waits for three starts. calls: [{action, params}], at most
       12, each a pure read (COCKPIT_PURE_READS); anything else is refused, not run. Each reply is returned in order,
       a failing one as {status:'error'} without failing the others. */
    if (action === "batch_read") {
      var brCalls = params.calls;
      if (typeof brCalls === "string") { try { brCalls = JSON.parse(brCalls); } catch (eBr) { brCalls = null; } }
      if (!Array.isArray(brCalls) || brCalls.length === 0 || brCalls.length > 12) {
        return { status: "error", action: action, message: "calls must be a list of 1 to 12 {action, params}." };
      }
      for (var bri = 0; bri < brCalls.length; bri++) {
        var brA = String((brCalls[bri] && brCalls[bri].action) || "").toLowerCase();
        if (!COCKPIT_PURE_READS[brA] || brA === "batch_read") {
          return { status: "error", action: action, message: "\"" + brA + "\" is not a read; batch_read only runs reads." };
        }
      }
      var brOut = brCalls.map(function (c) {
        try { return apiCall(String(c.action).toLowerCase(), c.params || {}); }
        catch (eOne) { return { status: "error", message: String(eOne) }; }
      });
      return { status: "success", action: action, results: brOut, timestamp: new Date().toISOString() };
    }
    if (action === "list_triage") {
      var triageItems = listTriage({ status: params.status });
      var triageCounts = {};
      listTriage({}).forEach(function (it) { triageCounts[it.status] = (triageCounts[it.status] || 0) + 1; });
      return { status: "success", action: action, items: triageItems, counts: triageCounts, timestamp: new Date().toISOString() };
    }
    if (action === "resolve_triage") {
      var triageResolved = resolveTriage(params.fingerprint, { action: params.decision || params.action, kindId: params.kindId, choice: params.choice });
      return { status: triageResolved.status, action: action, fingerprint: params.fingerprint, item: triageResolved.item || null, message: triageResolved.message || null, timestamp: new Date().toISOString() };
    }
    /* THE STORE LAYOUT (migrations.js). migration_status is a pure read. run_migrations is a DRY RUN unless
       params.dryRun === false, and a real run needs params.backupDigest: the digest export_backup returned for exactly
       the current store (proof the caller holds a backup of it). Admin-gated. */
    if (action === "migration_status") {
      var mgStatus = migrationStatus();
      return { status: "success", action: action, current: mgStatus.current, target: mgStatus.target, pending: mgStatus.pending, timestamp: new Date().toISOString() };
    }
    if (action === "run_migrations") {
      var mgRun = runMigrations({ dryRun: params.dryRun, backupDigest: params.backupDigest });
      return Object.assign({ action: action, timestamp: new Date().toISOString() }, mgRun);
    }
    if (action === "integrity_scan") {
      return { status: "success", action: action, result: integrityScan(params), timestamp: new Date().toISOString() };
    }
    /* Destructive only when asked: a DRY RUN unless params.dryRun === false, index drift is rebuilt (destroys
       nothing), dangling records are deleted ONLY with params.purge including "dangling". Admin-gated. */
    if (action === "repair_integrity") {
      var repairReport = repairIntegrity({ dryRun: params.dryRun !== false && params.dryRun !== "false", purge: params.purge || [] });
      return { status: repairReport.status === "busy" ? "busy" : (repairReport.status === "error" ? "error" : "success"),
        action: action, report: repairReport, timestamp: new Date().toISOString() };
    }
    /* the stored task records themselves, closed ones too (2026-10-02: an exam task closed as "deferred" came back open and
       no read said how). ids=a,b,c or course=AI; read-only. */
    if (action === "inspect_tasks") {
      var itIds = String(params.ids || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
      var itCourse = params.course ? String(params.course).trim().toUpperCase() : null;
      var itAll = (typeof listAllTaskRecords === "function") ? listAllTaskRecords() : [];
      var itOut = itAll.filter(function (t) {
        if (!t) return false;
        if (itIds.length && itIds.some(function (i) { return String(t.id).indexOf(i) === 0; })) return true;
        return !!itCourse && String(t.course || "").toUpperCase().indexOf(itCourse) === 0;
      });
      return { status: "success", action: action, count: itOut.length, tasks: itOut };
    }
    if (action === "inspect_uid_map") {
      var props = PropertiesService.getScriptProperties();
      var uidMap = getUidMap();
      var courseFilter = params.course || "";
      var res = {};
      for (var k in uidMap) {
        if (!courseFilter || k.indexOf(courseFilter) === 0) {
          res[k] = uidMap[k];
        }
      }
      return { status: "success", count: Object.keys(res).length, uidMap: res };
    }
    if (action === "get_lectures" || action === "lectures") {
      var lecturesList = (typeof getLecturesList === "function") ? getLecturesList(params.days || 7) : [];
      return { status: "success", action: action, lectures: lecturesList, timestamp: new Date().toISOString() };
    }
    if (action === "customize_lecture" || action === "annotate_lecture") {
      var annoRes = (typeof annotateLecture === "function") ? annotateLecture(params) : { error: "annotateLecture not available" };
      /* ── THE INSTANCE TIER, WHICH THIS ACTION NEVER WROTE ───────────────────
         `annotateLecture` is a description-tag editor. It reads `params.duration`
         twice and stores no number at all — once to build a `#Nm` tag on a task
         line, once to compose a sleep-guard WARNING string — and there is no
         third read. So the Inspector's "🎯 This Event" scope sent six numbers,
         got `✅ Saved settings for this event!`, and the resolved chunk stayed 50.
         Measured end to end in scratch/_probe_inspector_instance_tier.js, which
         drives the real payload through this real dispatch.

         `params.settings` is the bag a caller declares as settings, and every key
         in it must resolve to a knob `resolvePolicy` would act on. A key that
         does not comes back named in `refusedSettings` rather than disappearing:
         a silent drop is what let `duration` — which on this action is the length
         of a task LINE — look like the chunk for three layers.

         The flat form is kept because two callers legitimately send one key at a
         time: `writeInspectorPatch` (the cluster toggles) and the iOS Shortcut.
         `duration` and `mins` are excluded there by name, so the task path keeps
         its meaning and cannot be mistaken for a setting. */
      var instSettings = params.settings || null;
      if (!instSettings) {
        instSettings = {};
        for (var ik in params) {
          if (!Object.prototype.hasOwnProperty.call(params, ik)) continue;
          if (ik === 'duration' || ik === 'mins') continue;
          if (typeof isInstanceKnob === 'function' && isInstanceKnob(ik)) instSettings[ik] = params[ik];
        }
      }
      var instRes = (typeof applyInstancePolicyPatch === "function")
        ? applyInstancePolicyPatch(params.eventId || params.id, instSettings)
        : null;
      var resetRes = null;
      if (params.reset === true || params.reset === "true") {
        /* Reset has to forget the stored settings too, or a value set at This
           Event could be changed but never returned to the course's — the
           opposite of what the button promises. */
        resetRes = (typeof clearInstancePolicy === "function") ? clearInstancePolicy(params.eventId || params.id) : null;
      }
      return { status: (annoRes && annoRes.status) ? annoRes.status : "success", action: action, message: (annoRes && annoRes.message) || "Lecture annotated", instancePolicy: instRes, storedSettings: (instRes && instRes.stored) || [], refusedSettings: (instRes && instRes.refused) || {}, clearedSettings: (resetRes && resetRes.cleared) || [], result: annoRes, timestamp: new Date().toISOString() };
    }
    if (action === "get_course_policy") {
      var gcpRes = (typeof get_course_policy === "function") ? get_course_policy(params) : { status: "error", message: "get_course_policy not available" };
      return gcpRes;
    }
    if (action === "get_course_policies") {
      /* The bulk sibling of `get_course_policy`. The app writes per-course
         priority and chunk duration but had no way to read them back: the
         settings screen rebuilds its course list from the cockpit alone, so
         after a reload it showed no priority and its 50m default while the
         engine went on honouring the stored values -- and tapping the displayed
         default then wrote it back over the real setting. One round trip
         rather than one per course. */
      var gcpsRes = (typeof getAllCourseRhythms === "function") ? getAllCourseRhythms() : {};
      return { status: "success", action: action, policies: gcpsRes, timestamp: new Date().toISOString() };
    }
    if (action === "update_course_policy") {
      var ucpRes = (typeof update_course_policy === "function") ? update_course_policy(params) : { status: "error", message: "update_course_policy not available" };
      return ucpRes;
    }
    if (action === "reset_course_policy") {
      var rcpRes = (typeof reset_course_policy === "function") ? reset_course_policy(params) : { status: "error", message: "reset_course_policy not available" };
      return rcpRes;
    }
    if (action === "delete_course") {
      var dcRes = (typeof delete_course === "function") ? delete_course(params) : { status: "error", message: "delete_course not available" };
      return dcRes;
    }
    if (action === "get_containers") {
      var allConts = (typeof listAllContainers === "function") ? listAllContainers() : [];
      return { status: "success", action: action, containers: allConts, timestamp: new Date().toISOString() };
    }
    if (action === "save_container") {
      var contId = params.id || params.containerId;
      if (!contId && params.name) {
        contId = 'custom_' + String(params.name).toLowerCase().replace(/[^a-z0-9]+/g, '_');
      }
      if (!contId) return { status: "error", message: "id or name is required" };
      /* A group with no scope is a MANUAL group: it holds only the events the user assigns to it by hand (an override
         routes them straight to it). It is valid, so it is saved; what changed (F-18) is that it no longer
         AUTOMATICALLY matches every event on the calendar (see safeMatchEventToContainer). */
      /* ── WHAT A GROUP CAN HOLD IS DECIDED ONCE, AND REPORTED ─────────────
         This handler used to hand `params` straight to `saveContainerRecord`,
         so the answer was always `status: "success"` and the caller could not
         tell a rule the record kept from one it dropped or one nothing reads:
         `{rules: {nonsense: 7}}` was stored verbatim, and
         `{rules: {hasPreread: false}}` was dropped by the record's own filter.
         Both answered the same thing.

         `validateContainerRules` is the writer's half of the container's
         vocabulary (the read half is `containerRuleRefusal`, and they share one
         table in rules.js), so a refused rule comes back NAMED with a reason
         that says where the setting does live. Only `rules` is judged here; the
         container's own fields — its name, its course filter, its tokens —
         travel through untouched. */
      var contChecked = (typeof validateContainerRules === "function")
        ? validateContainerRules(params.rules)
        : { accepted: params.rules, stored: Object.keys(params.rules || {}), refused: {} };
      var contPayload = Object.assign({}, params, { rules: contChecked.accepted });
      var savedCont = (typeof saveContainerRecord === "function") ? saveContainerRecord(contId, contPayload) : null;
      /* Read back what the record KEPT rather than assuming the accepted list
         landed. `createContainerRecord` deliberately does not store a rule that
         equals the registry default — a group holding the default must stay
         indistinguishable from a group holding nothing, or a later change to
         the global could never reach it. Such a rule was neither refused nor
         stored, so it is reported as its own answer instead of being counted as
         a save. */
      var contKept = (savedCont && savedCont.rules) ? savedCont.rules : {};
      var contUnchanged = {};
      var contStored = [];
      for (var ckIdx = 0; ckIdx < contChecked.stored.length; ckIdx++) {
        var ckName = contChecked.stored[ckIdx];
        if (Object.prototype.hasOwnProperty.call(contKept, ckName)) {
          contStored.push(ckName);
        } else {
          contUnchanged[ckName] = (typeof _containerUnchangedWhy === "function")
            ? _containerUnchangedWhy(ckName)
            : 'this equals the default, so the group keeps following it';
        }
      }
      return {
        status: savedCont ? "success" : "error", action: action, container: savedCont,
        storedSettings: contStored,
        unchangedSettings: contUnchanged,
        refusedSettings: contChecked.refused,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "delete_container") {
      /* ── A GROUP CAN BE REMOVED, AND IT IS THE ONLY THING THIS REMOVES ────
         The creator has always been able to write a durable container in one
         tap; nothing could take one back. `delete_container` existed here, was
         guarded, and was called by NOTHING in the shipped client, so a group
         made by a stray tap stayed in the chain for good and the panel that
         made it offered no way out.

         It is TWO PHASES, the same shape `delete_task` uses and for the same
         reason: the first call says exactly what would go and writes nothing,
         and only `confirm: true` commits. A destructive action the student
         cannot preview is one they stop using. The original reply keys
         -- `status`, `action`, `id` -- are all kept.

         WHAT IT REFUSES, each naming its reason rather than answering "error":
           * a BUILT-IN record. It is asked of the record -- `isBuiltin`, which
             `createContainerRecord` (rules.js:2157) preserves when present and
             otherwise derives from `root` / `cat_`. So this is a fact about the
             record and NOT a list of names kept here, which is the copy that
             would drift the first time a group was added.
           * a container that still CONTAINS others. `deleteContainerRecord`
             unlinks one id and does not reparent, so a parent removed first
             would leave its children pointing at an id that no longer exists
             and silently shorten their chain.
           * a group that is already gone, which is the ordinary outcome of two
             taps on a stale screen.

         WHAT IT DOES NOT DO, stated because the student is about to press it:
         no calendar event is touched. A container carries RULES; the events
         that matched it keep their own titles, times and courses and simply
         resolve through the rest of the chain afterwards. */
      var delId = params.id || params.containerId;
      if (!delId) return { status: "error", action: action, message: "id or containerId is required" };
      var delRecord = (typeof getContainerRecord === "function") ? getContainerRecord(delId) : null;
      if (!delRecord) {
        return { status: "error", action: action, id: delId,
                 message: "There is no group called \"" + delId + "\" any more." };
      }
      if (delRecord.isBuiltin) {
        return { status: "error", action: action, id: delId,
                 message: "\"" + (delRecord.name || delId) + "\" is one of the app's built-in groups and cannot be removed." };
      }
      /* Children come from the same enumerator the parent picker fills itself
         from, so "what is inside this group" has ONE answer in the app. */
      var delSiblings = (typeof listAllContainers === "function") ? listAllContainers() : [];
      var delChildren = delSiblings.filter(function (c) {
        return c && c.id !== delId && c.parentId === delId;
      });
      if (delChildren.length) {
        return { status: "error", action: action, id: delId,
                 message: "\"" + (delRecord.name || delId) + "\" still contains " + delChildren.length
                   + " group" + (delChildren.length === 1 ? "" : "s") + " ("
                   + delChildren.map(function (c) { return c.name || c.id; }).join(", ")
                   + "), so it cannot be removed yet. Remove those first." };
      }
      if (params.confirm !== true) {
        return {
          status: "success", action: action, id: delId,
          willDelete: {
            container: { id: delRecord.id || delId, name: delRecord.name || delId },
            rules: delRecord.rules || {},
            /* Named so the confirmation can say it out loud rather than imply
               it: this removes a rule set, never an event. */
            affectsEvents: false
          },
          timestamp: new Date().toISOString()
        };
      }
      var delRes = (typeof deleteContainerRecord === "function") ? deleteContainerRecord(delId) : false;
      return { status: delRes ? "success" : "error", action: action, id: delId,
               removed: !!delRes, timestamp: new Date().toISOString() };
    }
    if (action === "get_course_tokens") {
      // Read the detection tokens a course container declares, so the settings UI
      // can show what currently decides that course's events.
      var gctCourse = String(params.course || params.courseId || "").trim().toUpperCase();
      if (!gctCourse) return { status: "error", action: action, message: "course is required" };
      var gctContainer = (typeof getContainerRecord === "function") ? getContainerRecord("course_" + gctCourse.toLowerCase()) : null;
      var gctTokens = (gctContainer && gctContainer.rules && Array.isArray(gctContainer.rules.courseDetectionTokens))
        ? gctContainer.rules.courseDetectionTokens : [];
      /* The bank is keyed by the tag the user typed, and the course arrives here
         uppercased for the container lookup. Comparing the two directly reported
         `seedTokens: null` for every course whose tag had any lowercase in it —
         which is nearly all of them, so the diagnostic that exists to show what
         decides a course's events was blank for the courses it was built for. */
      var gctBank = (typeof getCourseDetectionTokens === "function") ? getCourseDetectionTokens() : {};
      var gctSeed = null;
      for (var gctKey in gctBank) {
        if (gctKey.toUpperCase() === gctCourse) { gctSeed = gctBank[gctKey]; break; }
      }
      return {
        status: "success", action: action, course: gctCourse,
        tokens: gctTokens,
        seedTokens: gctSeed,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "set_course_tokens") {
      // Replace the detection tokens for a course container. Adding or retuning a
      // course becomes a data edit — no source change, no redeploy.
      var sctTyped = String(params.course || params.courseId || "").trim();
      var sctCourse = sctTyped.toUpperCase();
      if (!sctCourse) return { status: "error", action: action, message: "course is required" };

      var sctRaw = params.tokens;
      if (typeof sctRaw === "string") {
        try { sctRaw = JSON.parse(sctRaw); } catch (e) {
          sctRaw = sctRaw.split(",").map(function (s) { return s.trim(); });
        }
      }
      if (!Array.isArray(sctRaw)) return { status: "error", action: action, message: "tokens must be an array or comma-separated string" };

      var sctId = "course_" + sctCourse.toLowerCase();
      var sctExisting = (typeof getContainerRecord === "function") ? getContainerRecord(sctId) : null;
      if (!sctExisting && typeof ensureCourseGroup === "function") {
        // Pass the admin's original spelling: ensureCourseGroup keeps it as
        // courseCode so the calendar shows '[Fysik]', not '[FYSIK]'.
        ensureCourseGroup(sctTyped);
        sctExisting = (typeof getContainerRecord === "function") ? getContainerRecord(sctId) : null;
      }
      if (!sctExisting) return { status: "error", action: action, message: "course container not found: " + sctId };

      sctExisting.rules = sctExisting.rules || {};
      sctExisting.rules.courseDetectionTokens = sctRaw;
      if (!sctExisting.courseCode) sctExisting.courseCode = sctTyped;
      // saveContainerRecord runs the record back through createContainerRecord,
      // which normalises casing, de-duplicates, and canonicalises the modes.
      var sctSaved = (typeof saveContainerRecord === "function") ? saveContainerRecord(sctId, sctExisting) : null;
      if (!sctSaved) return { status: "error", action: action, message: "failed to save container " + sctId };

      return {
        status: "success", action: action, course: sctCourse,
        tokens: (sctSaved.rules && sctSaved.rules.courseDetectionTokens) || [],
        timestamp: new Date().toISOString()
      };
    }
    /* ONE COURSE, TWO NAMES (2026-09-26). Production: the AI assignments were stored under "5DV243" (the code in their
       deadline titles) while the timetable is "AI", so the app showed two courses. link_course_code adds the code to
       the course's detection tokens (so it is recognised from now on) and moves the work already stored under the code
       to the course. It changes nothing else; unlinking is set_course_tokens without the code (the moved work stays).
       Admin over HTTP (it rewrites records); the app calls it through google.script.run. */
    if (action === "link_course_code") {
      var lcTyped = String(params.course || "").trim();
      var lcCode = String(params.code || "").trim();
      if (!lcTyped || !lcCode) return { status: "error", action: action, message: "course and code are required" };
      if (lcTyped.toUpperCase() === lcCode.toUpperCase()) return { status: "error", action: action, message: "The code is already the course's name." };
      var lcKnown = (typeof getKnownCourseNames === "function") ? getKnownCourseNames() : [];
      if (lcKnown.length && !lcKnown.some(function (n) { return String(n).toUpperCase() === lcTyped.toUpperCase(); })) {
        return { status: "error", action: action, message: "There is no course \"" + lcTyped + "\"." };
      }
      if (lcKnown.some(function (n) { return String(n).toUpperCase() === lcCode.toUpperCase(); })) {
        return { status: "error", action: action, message: "\"" + lcCode + "\" is a course of its own; delete or rename it first." };
      }
      var lcId = "course_" + lcTyped.toUpperCase().toLowerCase();
      var lcCont = (typeof getContainerRecord === "function") ? getContainerRecord(lcId) : null;
      if (!lcCont && typeof ensureCourseGroup === "function") { ensureCourseGroup(lcTyped); lcCont = getContainerRecord(lcId); }
      if (!lcCont) return { status: "error", action: action, message: "course container not found: " + lcId };
      lcCont.rules = lcCont.rules || {};
      var lcTokens = Array.isArray(lcCont.rules.courseDetectionTokens) ? lcCont.rules.courseDetectionTokens.slice() : [];
      if (!lcTokens.some(function (t) { return String(t).toUpperCase() === lcCode.toUpperCase(); })) lcTokens.push(lcCode);
      lcCont.rules.courseDetectionTokens = lcTokens;
      if (!lcCont.courseCode) lcCont.courseCode = lcTyped;
      var lcSaved = (typeof saveContainerRecord === "function") ? saveContainerRecord(lcId, lcCont) : null;
      if (!lcSaved) return { status: "error", action: action, message: "failed to save container " + lcId };
      if (typeof resetCourseAliasCodes === "function") resetCourseAliasCodes();   // recognised from this call on
      var lcMoved = [];
      (typeof listAllTaskRecords === "function" ? listAllTaskRecords() : []).forEach(function (t) {
        if (t && String(t.course || "").toUpperCase() === lcCode.toUpperCase()) {
          upsertTaskRecord(t.id, { course: lcTyped });
          lcMoved.push(t.title);
        }
      });
      return { status: "success", action: action, course: lcTyped, code: lcCode, tokens: (lcSaved.rules && lcSaved.rules.courseDetectionTokens) || lcTokens,
        moved: lcMoved, message: lcCode + " is now " + lcTyped + (lcMoved.length ? "; moved " + lcMoved.length + " item" + (lcMoved.length === 1 ? "" : "s") + ": " + lcMoved.join(", ") : "") + ".",
        timestamp: new Date().toISOString() };
    }
    if (action === "seed_course_tokens") {
      // Idempotent backfill of the detection bank onto the known course
      // containers. The bank is derived from the configured feeds and the course
      // registry, so this seeds the user's own courses. Pass dryRun=true to
      // preview without writing.
      var sctDry = params.dryRun === true || params.dryRun === "true";
      var sctResult = (typeof seedCourseDetectionTokens === "function")
        ? seedCourseDetectionTokens({ dryRun: sctDry, force: params.force === true || params.force === "true" })
        : { seeded: [], created: [], skipped: [{ code: "*", reason: "course_matcher.js not loaded" }] };
      return { status: "success", action: action, dryRun: sctDry, result: sctResult, timestamp: new Date().toISOString() };
    }
    if (action === "resolve_event_scope_chain") {
      var evSum = params.summary || params.title || "";
      var evCourse = params.course || params.courseId || "";
      var evId = params.eventId || params.id || "";
      /* THE ID IS THE RESOLVER'S FIRST BRANCH, and this call dropped it.
         `resolveEventContainerChain` takes an `eventId` and tests it BEFORE
         matching anything, because an explicit `assignEventToContainer` -- the
         student putting an event into a group by hand -- outranks every token
         and course rule. That branch cannot fire without the id, so a group the
         student had assigned this event to was missing from the Inspector's chip
         row while the day stream, which asks the SAME function WITH the id, drew
         the same event as grouped.

         Measured on the fixture: a group whose match word does not occur in the
         event (`mikael` against "Forelasning"), that event assigned to it.
         Asked without the id the chain is ["root","cat_lecture"]; asked with it,
         ["root","custom_mikaels_grupp"]. */
      var chainInfo = (typeof resolveEventContainerChain === "function") ? resolveEventContainerChain(evSum, evCourse, evId) : { chain: [], leafContainer: null };
      return { status: "success", action: action, chain: chainInfo.chain, leafContainer: chainInfo.leafContainer, timestamp: new Date().toISOString() };
    }
    if (action === "schedule_lecture_exercise" || action === "schedule_exercise") {
      var schedRes = (typeof scheduleLectureExercise === "function") ? scheduleLectureExercise(params) : { error: "scheduleLectureExercise not available" };
      return { status: (schedRes && schedRes.status) ? schedRes.status : "success", action: action, message: (schedRes && schedRes.message) || "Exercise scheduled", taskId: (schedRes && schedRes.taskId) || null, result: schedRes, timestamp: new Date().toISOString() };
    }
    /* The read-only sibling of `add_task`, asked by the Add Item form while the
       user is still choosing a date. It creates nothing, schedules nothing and
       writes nothing: it runs the SAME resolver the planner will run and hands
       the numbers back, so the screen can state the runway instead of claiming
       one. "If I add an exam, how do I know it's going to allocate space? Tell
       me." */
    if (action === "preview_exam_allocation" || action === "explain_exam_allocation") {
      var pvAlloc = (typeof explainExamRunway === "function")
        ? explainExamRunway({
            course: params.course || "General",
            title: params.title || "",
            hours: (params.hours !== undefined) ? params.hours : params.est,
            dueTime: params.dueTime || params.due_time || null,
            eventId: params.eventId || null
          })
        : null;
      if (!pvAlloc) {
        return { status: "error", action: action, message: "This build cannot preview an exam runway.", timestamp: new Date().toISOString() };
      }
      return {
        status: "success",
        action: action,
        allocation: pvAlloc,
        sentence: pvAlloc.sentence,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "add_task" || action === "create_task") {
      var courseParam = params.course || "General";
      var titleParam = params.title || "Study Task";
      var hoursParam = params.hours || params.est || "3.0";
      var dueDaysParam = params.days || params.due || "7";
      var dueTimeParam = params.dueTime || params.due_time || null;
      /* No date and no day count: the work has no deadline (X3, D-20). It is not given the "7" above. */
      var undatedParam = !dueTimeParam && params.days === undefined && params.due === undefined;
      var endTimeParam = params.endTime || params.end_time || params.dueEnd || null;
      var durationHoursParam = params.durationHours || params.duration_hours || null;
      /* Its chunk length (FX6), decided BEFORE the record exists: createQuickUniversityTask runs the engine itself,
         so a length set afterwards found 50-minute blocks already on the calendar. Asked for (a pasted AI plan, the
         student) = used if inside the bounds, else said and the planner's used; none = the planner's for its size. */
      var chunkWarning = null;
      var chunkAsk = (params.chunkMin !== undefined && params.chunkMin !== null && params.chunkMin !== "") ? String(params.chunkMin).trim().toLowerCase() : "auto";
      var chunkPick = null;
      if (chunkAsk !== "auto" && chunkAsk !== "course") {
        var chunkN = parseInt(chunkAsk, 10);
        var chunkB = (typeof chunkBounds === "function") ? chunkBounds() : { min: 15, max: 180 };
        if (chunkN >= chunkB.min && chunkN <= chunkB.max) chunkPick = chunkN;
        else { chunkWarning = "Chunk length " + chunkAsk + " is outside " + chunkB.min + " to " + chunkB.max + " minutes, so the planner chose one."; chunkAsk = "auto"; }
      }
      if (chunkAsk === "auto" && typeof plannerChunkMin === "function") chunkPick = plannerChunkMin(parseFloat(hoursParam) || 0, courseParam);
      var createdTask = (typeof createQuickUniversityTask === "function")
        ? createQuickUniversityTask(courseParam, titleParam, hoursParam, dueDaysParam, {
            dueTime: dueTimeParam,
            endTime: endTimeParam,
            durationHours: durationHoursParam,
            kind: (params.kind || (isExamTitle(titleParam) ? 'exam' : 'assignment')),
            priority: params.priority || 'medium',
            urgent: !!params.urgent,
            undated: undatedParam,
            chunkMin: chunkPick || undefined,
            skipEngine: true   // add_task plans once, below (after the passport link and the counts)
          })
        : null;
      /* Pages or problems given with the task are stored in the same call, before the engine runs, so a
         task added as "120 pages" is never briefly a task in hours only. */
      var qtyWarning = null;
      if (createdTask && createdTask.id && params.qtyUnit && typeof update_task === "function") {
        var qtyRes = update_task({ taskId: createdTask.id, qtyUnit: params.qtyUnit, qtyTotal: params.qtyTotal,
          qtyPerHour: params.qtyPerHour, estFromQty: params.estFromQty });
        if (qtyRes.status !== "success") qtyWarning = qtyRes.message;
      }
      /* A count that set the estimate (estFromQty) re-sizes the planner's chunk from the new estimate. */
      if (createdTask && createdTask.id && params.estFromQty && chunkAsk === "auto" && typeof update_task === "function") {
        update_task({ taskId: createdTask.id, chunkMin: "auto" });
      }
      /* What kind of work it is, as the Add form or the AI plan said (reading, exercise, ...): kept on the task. */
      if (createdTask && createdTask.id && typeof params.category === 'string' && typeof TASK_WORK_KINDS !== 'undefined'
          && TASK_WORK_KINDS[params.category] && typeof upsertTaskRecord === 'function') {
        upsertTaskRecord(createdTask.id, { workKind: params.category });
      }
      /* The course passport: a new task that names one of its items is that item's work (passport_state.js). */
      if (createdTask && createdTask.id && params.skipAutoLink !== true) {
        try {
          if (typeof reconcileWorkGraph === "function") reconcileWorkGraph({});
          else if (typeof passportAutoLinkTasks === "function") passportAutoLinkTasks(courseParam);
        } catch (ppErr) { Logger.log("⚠️ passport link skipped: " + ppErr); }
      }
      var chunkRec = (createdTask && createdTask.id && typeof getTaskRecord === "function") ? getTaskRecord(createdTask.id) : null;
      var dueFormatted = "";
      if (dueTimeParam) {
        try { dueFormatted = ", due " + Utilities.formatDate(new Date(dueTimeParam), Session.getScriptTimeZone(), "EEE d/M HH:mm"); } catch(e) {}
      } else if (undatedParam) {
        dueFormatted = ", no deadline: it starts as soon as there is room";
      } else {
        dueFormatted = ", due in " + dueDaysParam + " days";
      }

      // Immediately run scheduling engine so blocks materialize on Google Calendar and WebApp Cockpit
      var schedResult = null;
      if (params.skipEngine !== true && params.skipEngine !== "true") {
        try {
          if (typeof runNewSchedulingEngine === "function") {
            schedResult = runNewSchedulingEngine();
          }
        } catch(seErr) {
          Logger.log("⚠️ Post-add_task scheduling engine run error: " + seErr);
        }
      }

      return {
        status: "success",
        action: action,
        message: "Created " + (titleParam.indexOf("[EXAM]") !== -1 ? "exam" : "assignment") + " [" + courseParam + "] " + titleParam + " (" + hoursParam + "h" + dueFormatted + ")",
        taskId: createdTask ? createdTask.id : null,
        qtyWarning: qtyWarning,
        chunkWarning: chunkWarning,
        chunkMin: chunkRec && chunkRec.chunkMin ? chunkRec.chunkMin : null,
        schedResult: schedResult,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "create_event") {
      var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var title = params.title || "University Event";
      var start = params.startTime ? new Date(params.startTime) : new Date();
      var end = params.endTime ? new Date(params.endTime) : new Date(start.getTime() + 2 * 3600000);
      var location = params.location || "";
      var category = (params.category || "").toLowerCase();
      var course = params.course || params.courseId || "";
      if (typeof course === 'string' && course.indexOf("c-") === 0) course = course.substring(2);

      var isExam = category === "exam" || isExamTitle(title);

      var calEvent = null;
      var createdTaskId = null;
      var schedResult = null;

      if (isExam && typeof createQuickUniversityTask === "function") {
        var hours = params.hours || params.estHours || "20.0";
        var cleanTitle = title.replace(/^\[(?:DEADLINE|EXAM)\]\s*/i, '').trim();
        var examCourse = course || (typeof extractCourseTag === "function" ? extractCourseTag(title) : "General");
        var examRes = createQuickUniversityTask(examCourse, cleanTitle, hours, null, {
          dueTime: start,
          endTime: end,
          kind: 'exam',
          skipEngine: true   // planned once, below
        });
        createdTaskId = examRes && examRes.id ? examRes.id : null;
        if (createdTaskId) {
          try { calEvent = cal.getEventById(createdTaskId); } catch(e) {}
        }
      } else {
        var eventOptions = {};
        if (location) eventOptions.location = location;
        calEvent = cal.createEvent(title, start, end, eventOptions);
        if (typeof markStudyFlowCreated === "function") markStudyFlowCreated(calEvent);
        if (category === "lecture" || category === "exercise" || category === "lab") {
          try { calEvent.setColor(SYSTEM_COLORS.LECTURE); } catch(e) {}   // the class kind (Era 3 E5)
        }
      }

      // skipEngine: a pasted plan adds many items and plans once at the end (as add_task does)
      if (params.skipEngine !== true && params.skipEngine !== "true") {
        if (typeof runNewSchedulingEngine === "function") {
          try { schedResult = runNewSchedulingEngine(); } catch(e) {}
        } else if (typeof runFullSystemPipeline === "function") {
          try { runFullSystemPipeline(); } catch(e) {}
        }
      }

      if (typeof invalidateCockpitCache === "function") {
        try { invalidateCockpitCache(); } catch(e) {}
      }

      return {
        status: "success",
        action: action,
        eventId: calEvent ? calEvent.getId() : createdTaskId,
        // an exam is a task: its opposite is delete_task, not delete_event
        taskId: createdTaskId,
        title: title,
        schedResult: schedResult,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "delete_task") {
      return delete_task(params);
    }
    if (action === "canvas_teardown") {
      return canvasTeardown(params);
    }
    if (action === "status" || action === "health" || action === "telemetry") {
      var debtHours = (typeof calculateScheduleDebt === "function") ? calculateScheduleDebt() : 0;
      var debtMin = Math.round(debtHours * 60);
      var flowRatio = (typeof calculateRollingFlowRatio === "function") ? calculateRollingFlowRatio() : 1.0;
      var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
      var nowMs = now.getTime();
      
      // Energy Level & Multiplier
      var fatigue = (typeof getFatigueScoreForDay === "function") ? (getFatigueScoreForDay(cal, now) || 3) : 3;
      var energyMult = (typeof FATIGUE_MULTIPLIERS !== "undefined" && FATIGUE_MULTIPLIERS[fatigue]) ? FATIGUE_MULTIPLIERS[fatigue] : 1.0;
      
      // Trust Contracts Active
      var sMap = (typeof getSessionMap === "function") ? getSessionMap() : {};
      var activeContracts = [];
      for (var sk in sMap) {
        var rec = sMap[sk];
        if (rec && rec.userModified && rec.overrideUntil && rec.overrideUntil > nowMs) {
          var remainingMin = Math.round((rec.overrideUntil - nowMs) / 60000);
          activeContracts.push({
            title: rec.title || sk,
            remainingHours: (remainingMin / 60).toFixed(1),
            remainingMin: remainingMin
          });
        }
      }

      // Active Study Session & Gate Info
      var activeGate = null;
      var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
      var todayEvs = cal.getEvents(dayStart, dayEnd).filter(function(e) {
        if (e.isAllDayEvent()) return false;
        var t = e.getTitle() || "";
        return isStudyBlockTitle(t);
      });
      for (var ei = 0; ei < todayEvs.length; ei++) {
        var tev = todayEvs[ei];
        var ts = tev.getStartTime().getTime();
        var te = tev.getEndTime().getTime();
        if (ts <= nowMs && nowMs < te) {
          var hwMs = ts + (te - ts) / 2;
          activeGate = {
            title: tev.getTitle(),
            isHalfway: nowMs >= hwMs,
            halfwayTime: Utilities.formatDate(new Date(hwMs), Session.getScriptTimeZone(), "HH:mm"),
            unlocksInMin: Math.max(0, Math.round((hwMs - nowMs) / 60000))
          };
          break;
        }
      }

      // Upcoming session if no session active right now
      var nextSession = null;
      if (!activeGate) {
        var upcomingEvs = cal.getEvents(now, new Date(now.getTime() + 48 * 3600000)).filter(function(e) {
          if (e.isAllDayEvent()) return false;
          var t = e.getTitle() || "";
          return isStudyBlockTitle(t) && e.getStartTime().getTime() > nowMs;
        });
        if (upcomingEvs.length > 0) {
          nextSession = {
            title: upcomingEvs[0].getTitle(),
            time: Utilities.formatDate(upcomingEvs[0].getStartTime(), Session.getScriptTimeZone(), "HH:mm"),
            date: Utilities.formatDate(upcomingEvs[0].getStartTime(), Session.getScriptTimeZone(), "EEE d/M")
          };
        }
      }

      return {
        status: "success",
        action: action,
        debtMinutes: debtMin,
        totalDebtHours: debtHours,
        flowRatio: Math.round(flowRatio * 100) + "%",
        energyScore: fatigue,
        energyMultiplier: energyMult,
        trustContracts: activeContracts,
        trustContractCount: activeContracts.length,
        activeGate: activeGate,
        nextSession: nextSession,
        summaryToast: "📊 Debt: " + debtMin + "m | 🔋 Energy: " + fatigue + " (" + energyMult + "x) | 🔒 Contracts: " + activeContracts.length,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "get_homework_list" || action === "homework_list") {
      return { status: "success", action: action, assignments: getSystemHomeworkList(), timestamp: new Date().toISOString() };
    }
    if (action === "get_decision_log" || action === "decision_log") {
      return { status: "success", action: action, decisions: getSystemDecisionLog(), timestamp: new Date().toISOString() };
    }
    if (action === "adjust_assignment_hours") {
      var aId = params.assignmentId || params.id;
      /* `parseFloat(params.deltaHours || params.delta || 1.0)` treated a delta of
         0 as absent and quietly substituted +1h — the same shape as the
         fabricated base a few lines down, one parameter up: a value the caller
         sent is not the value acted on. Not reachable from today's ±1h buttons,
         but `deltaHours` is the documented parameter and the contract is broken
         for 0, so it is written out. */
      var deltaH = 1.0;
      if (params.deltaHours !== undefined && params.deltaHours !== null && params.deltaHours !== "") {
        deltaH = parseFloat(params.deltaHours);
      } else if (params.delta !== undefined && params.delta !== null && params.delta !== "") {
        deltaH = parseFloat(params.delta);
      }
      if (!isFinite(deltaH)) deltaH = 1.0;
      if (typeof getAssignmentRecord === "function" && typeof upsertAssignmentRecord === "function") {
        var rec = getAssignmentRecord(aId);
        if (rec) {
          /* `estHours` is the name every reader of a STORED assignment record
             uses — the scheduling engine builds each task's chunk count from
             `task.estHours` and reads no other hours field — while `totalHours`
             is the WIRE name on the homework payload the card renders
             (`assignments.push({… totalHours:
             estH …})`). This handler wrote the wire name into the record, so the
             control was inert for the plan: measured, on a 20h assignment
             tapping "+5h" left `estHours` at 20 and the plan still placed
             20 hours of work, while the server answered "Added 5.0h to
             assignment." The base was a fabricated `3.0` as well, so the first
             tap reported 8h (3 + 5) on a 20h assignment. Both names are now
             written so the record cannot hold two different answers, and the
             base is the estimate under whichever name it was stored with,
             falling back to the labelled prior for its kind rather than to a
             literal. */
          var baseH = rec.estHours || rec.totalHours || 0;
          /* The last resort is the labelled prior for the record's kind, not the
             `0` the chain above lands on. `0` is not a neutral default here: no
             door onto this record can produce it, so a record saved before any
             estimate existed was priced from nothing. Measured, with the
             "Assignment prior" set to 12 and the "Exam prior" to 30, a
             zero-delta tap on a record with no estimate left 0.5h — the floor —
             and an EXAM took the assignment rate rather than its own prior.
             Guarded on `> 0` rather than folded into the chain so a stored
             non-positive value is repaired too. */
          if (!(baseH > 0) && typeof resolvePriorHours === "function") {
            baseH = resolvePriorHours(rec.kind === "exam" ? "exam" : "assignment", rec.title) || 0;
          }
          var nextH = Math.max(0.5, baseH + deltaH);
          rec.estHours = nextH;
          rec.totalHours = nextH;
          upsertAssignmentRecord(aId, rec);
        }
      }
      return { status: "success", action: action, message: "Added " + deltaH + "h to assignment.", timestamp: new Date().toISOString() };
    }
    if (action === "complete_assignment") {
      var compId = params.assignmentId || params.id;
      /* Writes the TASK now (P2-4b, F-23): it used to write only the legacy ASSIGN: mirror, so the app and the plan
         never saw the completion. An id with no task is reported, not answered with a success for nothing. */
      var compDone = (typeof upsertAssignmentRecord === "function")
        ? upsertAssignmentRecord(compId, { completed: true, completedAt: new Date().toISOString() }) : null;
      if (!compDone) {
        return { status: "error", action: action, message: "There is no item \"" + compId + "\" to mark complete.", timestamp: new Date().toISOString() };
      }
      return { status: "success", action: action, message: "Assignment marked complete and archived.", timestamp: new Date().toISOString() };
    }
    if (action === "grant_override") {
      var oId = params.assignmentId || params.id;
      var ok = (typeof grantAssignmentOverrideToken === "function") ? grantAssignmentOverrideToken(oId) : false;
      if (ok) {
        if (typeof runNewSchedulingEngine === "function") {
          try { runNewSchedulingEngine(); } catch(e) {}
        }
      }
      return { status: ok ? "success" : "error", action: action, message: ok ? "Granted 1 override token." : "Override not eligible in Tier 2.", timestamp: new Date().toISOString() };
    }
    if (action === "anchor_handledning") {
      var aId = params.assignmentId || params.id;
      var hId = params.handledningEventId || "NEXT_HANDLEDNING";
      var ok = (typeof anchorAssignmentToHandledning === "function") ? anchorAssignmentToHandledning(aId, hId) : false;
      return { status: ok ? "success" : "error", action: action, message: "Anchored to Handledning session. Deep work will resume after.", timestamp: new Date().toISOString() };
    }
    if (action === "resolve_handledning") {
      var course = params.course || "";
      var unblocked = 0;
      var resolvedQuestions = 0;
      if (typeof listOpenTaskRecords === "function" && typeof upsertTaskRecord === "function") {
        var openAssignments = listOpenTaskRecords();
        for (var a = 0; a < openAssignments.length; a++) {
          var assign = openAssignments[a];
          if (!course || assign.course === course || assign.courseId === course) {
            var wasStuck = assign.consecutiveStuck > 0 || assign.isStuck;
            var hadQuestion = !!assign.handledningQuestion;
            if (wasStuck || hadQuestion) {
              upsertTaskRecord(assign.id, {
                consecutiveStuck: 0,
                isStuck: false,
                status: "in_progress",
                handledningQuestion: "",
                handledningQuestionQueuedAt: null,
                lastHandledningEventId: params.eventId || null,
                lastHandledningResolvedAt: new Date().toISOString()
              });
              if (wasStuck) unblocked++;
              if (hadQuestion) resolvedQuestions++;
            }
          }
        }
      }
      return { status: "success", action: action, unblockedCount: unblocked, resolvedQuestionCount: resolvedQuestions, message: "Handledning attended. Unblocked " + unblocked + " task(s) and cleared " + resolvedQuestions + " queued question(s).", timestamp: new Date().toISOString() };
    }
    if (action === "queue_handledning_question") {
      var taskId = String(params.assignmentId || params.taskId || "").trim();
      var question = String(params.question || "").trim();
      if (!taskId || !question) {
        return { status: "error", action: action, message: "Choose a task and enter the question you want to bring to Handledning." };
      }
      if (question.length > 1000) {
        return { status: "error", action: action, message: "Keep a Handledning question under 1,000 characters." };
      }
      if (typeof getTaskRecord !== "function" || typeof upsertTaskRecord !== "function") {
        return { status: "error", action: action, message: "Task storage is unavailable." };
      }
      var questionTask = getTaskRecord(taskId);
      if (!questionTask || questionTask.completed) {
        return { status: "error", action: action, message: "That task is no longer open." };
      }
      var questionCourse = params.course || "";
      if (questionCourse && questionTask.course !== questionCourse && questionTask.courseId !== questionCourse) {
        return { status: "error", action: action, message: "Choose a task from the same course as this Handledning session." };
      }
      upsertTaskRecord(taskId, {
        handledningQuestion: question,
        handledningQuestionQueuedAt: new Date().toISOString(),
        handledningQuestionEventId: params.eventId || null
      });
      return { status: "success", action: action, message: "Question queued for Handledning.", taskId: taskId, timestamp: new Date().toISOString() };
    }
    if (action === "get_courses" || action === "courses") {
      /* The user's courses, from the feeds and the course registry. Three names typed
         here meant a course added on the Courses screen never reached this endpoint.
         "General" is appended because every course-scoped form needs a not-a-course
         answer, and it is not a course. */
      var knownCourses = (typeof getKnownCourseNames === 'function') ? getKnownCourseNames() : [];
      if (knownCourses.indexOf("General") === -1) knownCourses.push("General");
      /* courseRows: the same courses as {code, name}; the code is the stable id (additive, `courses` is unchanged) */
      var courseRows = knownCourses.filter(function (n) { return !/^(?:general|personal)$/i.test(n); }).map(function (n) {
        var code = String(n).trim().toUpperCase(), nm = n;
        try { if (typeof courseSpokenName === 'function') nm = courseSpokenName(code) || n; } catch (eN) {}
        return { code: code, name: nm };
      });
      return { status: "success", action: action, courses: knownCourses, courseRows: courseRows, timestamp: new Date().toISOString() };
    }
    if (action === "get_timeedit_feeds") {
      var allFeeds = (typeof getAllTimeEditFeeds === "function") ? getAllTimeEditFeeds() : (typeof TIMEEDIT_FEEDS !== "undefined" ? TIMEEDIT_FEEDS : {});
      /* the last sync's time and outcome ride along (TIMEEDIT_LAST_SYNC), so a stale or failing timetable is visible */
      var lastSync = (typeof getLastTimeEditSync === "function") ? getLastTimeEditSync() : null;
      return { status: "success", action: action, feeds: allFeeds, lastSync: lastSync, timestamp: new Date().toISOString() };
    }
    if (action === "add_timeedit_feed") {
      var course = params.course || params.tag || params.courseTag || "";
      var feedUrl = params.url || params.feed || "";
      var addRes = (typeof addCustomTimeEditFeed === "function") ? addCustomTimeEditFeed(course, feedUrl) : { error: "addCustomTimeEditFeed not available" };
      /* THE TOP-LEVEL STATUS IS THE WRITE'S OWN OUTCOME, not an announcement that
         the dispatcher ran. It used to be the unconditional string "success"
         with `addRes.error` nested one level down, which meant a rejected feed
         (empty tag, empty URL) reached the client as a success it could not
         distinguish from a working one — the client checked `status` and showed
         a green toast, and the user's report was "adding one course did nothing
         this time". A nested error is not a reported error; the envelope says
         one thing and carries another. */
      if (!addRes || addRes.error) {
        return {
          status: "error", action: action, addResult: addRes,
          message: (addRes && addRes.error) || "The feed was not added.",
          timestamp: new Date().toISOString()
        };
      }
      /* And the SYNC's outcome is part of the answer, because adding a feed is
         not finished until it has been fetched: a URL that saves but 404s is a
         feed the user believes is working. `syncTimeEdit` now reports per feed
         (`stats.feeds[tag]`), so this returns what actually happened to the one
         they just added rather than the aggregate. */
      var addSync = null;
      if (typeof syncTimeEdit === "function") {
        try { addSync = syncTimeEdit(); } catch(err) { Logger.log("TimeEdit sync error: " + err); addSync = { status: "error", message: String(err && err.message ? err.message : err) }; }
      }
      var addOutcome = (addSync && addSync.stats && addSync.stats.feeds) ? addSync.stats.feeds[course] : null;
      var addStatus = (addSync && (addSync.status === "busy" || addSync.status === "error")) ? "error"
        : ((addOutcome && addOutcome.ok === false) ? "error" : "success");
      var addMessage = "Added " + course + ".";
      if (!addSync) addMessage += " The sync did not run.";
      else if (addSync.status === "busy") addMessage += " Another sync was already running, so it has not been fetched yet — reload in a moment.";
      else if (addOutcome && addOutcome.ok === false) addMessage += " It saved, but the feed could not be read (" + addOutcome.reason + "). Check the URL.";
      else if (addOutcome && addOutcome.events === 0) addMessage += " It saved and the feed was read, but it contained no events. Check that the feed's date range covers this term.";
      else if (addOutcome) addMessage += " It saved and " + addOutcome.events + " events were read.";
      return {
        status: addStatus, action: action, addResult: addRes, sync: addSync,
        feedOutcome: addOutcome, message: addMessage,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "remove_timeedit_feed") {
      var rmCourse = params.course || params.tag || params.courseTag || "";
      var rmRes = (typeof removeCustomTimeEditFeed === "function") ? removeCustomTimeEditFeed(rmCourse) : { error: "removeCustomTimeEditFeed not available" };
      if (!rmRes || rmRes.error) {
        return {
          status: "error", action: action, removeResult: rmRes,
          message: (rmRes && rmRes.error) || "The feed was not removed.",
          timestamp: new Date().toISOString()
        };
      }
      /* Said out loud, because it is the thing a user cannot otherwise see: the
         lectures stay on the calendar, and they stop getting pre-reads. The
         `removed: false` case is not an error — asking to remove a feed that is
         not configured leaves the configuration the user asked for — but it is
         not "removed" either, and reporting it as such is how a dead control
         looks alive. */
      var rmDropped = rmRes.droppedUidKeys || 0;
      var rmMessage = rmRes.removed
        ? "Removed " + rmCourse + ". Its " + rmDropped + " registered lecture(s) are no longer tracked; the lectures themselves stay on your calendar."
        : rmCourse + " was not a configured feed, so nothing changed.";
      return {
        status: "success", action: action, removeResult: rmRes, message: rmMessage,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "get_system_settings") {
      return handleGetSystemSettings();
    }
    if (action === "save_system_settings") {
      return handleSaveSystemSettings(params);
    }
    if (action === "get_pending_overlaps" || action === "pending_overlaps") {
      /* The read half of `choose_lecture`. That action and its crawler guard can
         apply an answer, but nothing could list what was waiting to be answered:
         the only route in was a link in the Daily Briefing email. This returns
         the same records `applyLectureChoice` writes to, so the app can offer
         the choice the mail already offered. Read-only, so it needs no key —
         it is in the same class as `get_lectures`, not the ADMIN_ACTIONS list. */
      var overlapRes = (typeof getPendingLectureConflicts === "function")
        ? getPendingLectureConflicts()
        : { status: "error", message: "getPendingLectureConflicts not available", conflicts: [] };
      return {
        status: overlapRes.status || "success",
        action: action,
        conflicts: overlapRes.conflicts || [],
        count: overlapRes.count || 0,
        unreadable: overlapRes.unreadable === true,
        message: overlapRes.message,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "explain_plan") {
      return handleExplainPlan(params);
    }
    if (action === "add_course_feed") {
      return handleAddCourseFeed(params);
    }
    if (action === "sync_course") {
      return handleSyncCourse(params);
    }
    if (action === "add_debt") {
      var debtHours = parseFloat(params.hours || params.debt || params.h || 1.0);
      var courseDebt = params.course || "General";
      var reason = params.reason || ("Missed study debt (" + debtHours + "h)");
      if (typeof recordScheduleDebt === "function") {
        recordScheduleDebt(courseDebt, Math.round(debtHours * 60), reason);
      }
      if (typeof scheduleDebtCatchupBlocks === "function" && params.skipSchedule !== true && params.skipSchedule !== "true") {
        scheduleDebtCatchupBlocks();
      }
      if (typeof updateDebtBanner === "function" && typeof calculateScheduleDebt === "function" && params.skipBanner !== true) {
        try { updateDebtBanner(calculateScheduleDebt()); } catch(e) {}
      }
      return {
        status: "success",
        action: action,
        debtHours: debtHours,
        course: courseDebt,
        message: "Added " + debtHours + "h of missed study debt for [" + courseDebt + "]. Catch-Up recovery blocks scheduled!",
        timestamp: new Date().toISOString()
      };
    }
    
    if (action === "post_lecture" || action === "review_sweep") {
      var stats = (typeof generateRecentLectureReviewBlocks === 'function')
        ? generateRecentLectureReviewBlocks(params)
        : { error: "generateRecentLectureReviewBlocks not available" };
      return {
        status: "success",
        action: action,
        message: "Recent lecture review sweep executed successfully.",
        stats: stats,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "pipeline") {
      runFullSystemPipeline();
      return {
        status: "success",
        action: action,
        message: "Full master pipeline executed successfully.",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "choose_lecture" || action === "resolve_conflict") {
      var conflictKeyParam = params.key || params.date || params.conflict || "";
      var choiceParam = params.choice || params.course || params.attended || "";
      var choiceResult = (typeof applyLectureChoice === "function")
        ? applyLectureChoice(conflictKeyParam, choiceParam)
        : { error: "applyLectureChoice not available" };
      return {
        status: "success",
        action: action,
        choiceResult: choiceResult,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "demo_stage") {
      var sid = (params.scenario || params.sid || params.id) ? (params.scenario || params.sid || params.id) : 1;
      var stageRes = (typeof stageDemoScenario === "function")
        ? stageDemoScenario(sid)
        : { status: "error", message: "stageDemoScenario not available" };
      return {
        status: "success",
        action: action,
        scenarioId: sid,
        stageResult: stageRes,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "demo_action") {
      var dSid = (params.scenario || params.sid || params.id) ? (params.scenario || params.sid || params.id) : 1;
      var dType = (params.type || params.act) ? (params.type || params.act) : "test";
      var actRes = (typeof executeDemoScenarioAction === "function")
        ? executeDemoScenarioAction(dSid, dType, params)
        : { status: "error", message: "executeDemoScenarioAction not available" };
      return {
        status: "success",
        action: action,
        scenarioId: dSid,
        actionType: dType,
        actionResult: actRes,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "demo_clean") {
      var cleanRes = (typeof cleanDemoSandbox === "function")
        ? cleanDemoSandbox()
        : { status: "error", message: "cleanDemoSandbox not available" };
      return {
        status: "success",
        action: action,
        cleanResult: cleanRes,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "demo_status") {
      var statusRes = (typeof getDemoSandboxState === "function")
        ? getDemoSandboxState()
        : { status: "error", message: "getDemoSandboxState not available" };
      return {
        status: "success",
        action: action,
        state: statusRes,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "triggers" || action === "inspect_triggers") {
      var allTriggers = (typeof ScriptApp !== 'undefined' && ScriptApp.getProjectTriggers)
        ? ScriptApp.getProjectTriggers()
        : [];
      var triggerList = allTriggers.map(function(t) {
        return {
          id: t.getUniqueId(),
          handler: t.getHandlerFunction(),
          source: t.getTriggerSource().toString(),
          eventType: t.getEventType().toString()
        };
      });
      return {
        status: "success",
        action: action,
        triggerCount: triggerList.length,
        triggers: triggerList,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "install_triggers" || action === "setup_triggers") {
      if (typeof setupAllSystemTriggers === "function") {
        setupAllSystemTriggers();
      }
      var afterTriggers = (typeof ScriptApp !== 'undefined' && ScriptApp.getProjectTriggers)
        ? ScriptApp.getProjectTriggers()
        : [];
      var afterList = afterTriggers.map(function(t) {
        return {
          id: t.getUniqueId(),
          handler: t.getHandlerFunction()
        };
      });
      return {
        status: "success",
        action: action,
        message: "Installed " + afterList.length + " automated system triggers.",
        triggerCount: afterList.length,
        triggers: afterList,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "healthcheck" || action === "health_check") {
      var props = (typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null;
      var allKeys = props ? ((typeof props.getKeys === "function") ? props.getKeys() : Object.keys(props.getProperties())) : [];
      var propertyReport = {};
      var totalBytes = 0;
      allKeys.forEach(function (key) {
        var val = (props && props.getProperty) ? (props.getProperty(key) || "") : "";
        var bytes = (typeof _utf8Bytes === "function") ? _utf8Bytes(val) : val.length;
        var limit = (typeof COCKPIT_CACHE_LIMIT_BYTES === "number") ? COCKPIT_CACHE_LIMIT_BYTES : 9216;
        totalBytes += bytes;
        propertyReport[key] = {
          bytes: bytes,
          pctOfLimit: Math.round((bytes / limit) * 100),
          /* An explicit over-the-limit state. This used to report a value at
             143% of the quota as "APPROACHING 9KB LIMIT", which is the one
             thing it was not doing -- it was past it. */
          warning: bytes > limit
            ? "⛔ OVER THE " + Math.round(limit / 1024) + "KB LIMIT"
            : (bytes > limit * 0.76 ? "⚠️ APPROACHING 9KB LIMIT"
              : (bytes > limit * 0.54 ? "🟡 MONITOR" : "✅ OK"))
        };
      });

      var todayEventCount = 0;
      try {
        var cal = CalendarApp.getDefaultCalendar();
        var dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
        var dayEnd = new Date(); dayEnd.setHours(23, 59, 59, 999);
        todayEventCount = cal.getEvents(dayStart, dayEnd).length;
      } catch (ce) { }

      var triggerList = [];
      try {
        triggerList = ((typeof ScriptApp !== 'undefined' && ScriptApp.getProjectTriggers)
          ? ScriptApp.getProjectTriggers()
          : []).map(function (t) {
            return {
              handler: t.getHandlerFunction(),
              type: t.getEventType ? t.getEventType().toString() : "TIME"
            };
          });
      } catch (te) { }

      return {
        status: "success",
        action: action,
        properties: {
          totalKeys: allKeys.length,
          totalBytes: totalBytes,
          totalBytesLimit: 512000,
          pctOfTotalLimit: Math.round((totalBytes / 512000) * 100),
          perKey: propertyReport
        },
        calendar: { todayEventCount: todayEventCount },
        triggers: { count: triggerList.length, list: triggerList },
        timestamp: new Date().toISOString()
      };
    }
    if (action === "sync_timeedit") {
      if (params && params.url && (params.courseCode || params.courseTag || params.courseId)) {
        var cTag = params.courseCode || params.courseTag || params.courseId;
        // Mirror the feed URL onto the course policy as well. Feed discovery
        // reads CUSTOM_TIMEEDIT_FEEDS (written just below) and this policy
        // field is a second, independent source that get_cockpit_state merges
        // in -- so a course whose policy carries the URL still finds its feed.
        if (typeof update_course_policy === "function") {
          try { update_course_policy({ courseId: cTag, timeEditUrl: params.url }); } catch(e) {}
        }
        if (typeof addCustomTimeEditFeed === "function") {
          try { addCustomTimeEditFeed(cTag, params.url); } catch(e) {}
        } else if (typeof PropertiesService !== "undefined") {
          try {
            var props = PropertiesService.getScriptProperties();
            var custom = JSON.parse(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "{}");
            custom[String(cTag).trim()] = String(params.url).trim();
            props.setProperty("CUSTOM_TIMEEDIT_FEEDS", JSON.stringify(custom));
          } catch(e) {}
        }
      }
      var syncResult = (typeof syncTimeEdit === "function") ? syncTimeEdit(params) : { status: "error", message: "syncTimeEdit not found" };

      // Automatically re-run scheduling engine so study blocks pack around the new classes without wiping
      if (typeof runNewSchedulingEngine === "function") {
        try { runNewSchedulingEngine(); } catch(seErr) {
          Logger.log("⚠️ Post-syncTimeEdit scheduling engine error: " + seErr);
        }
      }

      var refreshed = (typeof get_cockpit_state === "function") ? get_cockpit_state({ days: (params && params.days) ? params.days : 60 }) : { status: "success" };
      /* THE ENVELOPE REPORTS THE SYNC, NOT THE DISPATCH.
         It used to say `status: "success"` unconditionally with the sync's own
         verdict nested under `syncResult` — and because `state` is always
         present (get_cockpit_state answers something on every path), the client's
         `res.status === 'success' && res.state` test passed even when the sync
         had been skipped as busy or had failed outright. The UI then said
         "✅ <course> schedule synced cleanly!" for a sync that never ran. That
         is the exact sentence the user was reading while reporting that adding a
         course did nothing.
         The per-feed outcome from module1 (`stats.feeds[tag]`) is lifted to the
         top level too, so a caller who asked to sync ONE course can read the
         answer about that course without understanding the aggregate counters. */
      var syncFailed = !syncResult || syncResult.status === "error";
      var syncBusy = !!(syncResult && syncResult.status === "busy");
      var syncTag = (params && (params.courseCode || params.courseTag || params.courseId)) || null;
      var syncFeedOutcome = (syncTag && syncResult && syncResult.stats && syncResult.stats.feeds)
        ? syncResult.stats.feeds[syncTag]
        : null;
      var syncStatus = (syncFailed || syncBusy) ? "error" : "success";
      var syncMessage = "Sync finished.";
      if (syncBusy) syncMessage = "Another sync was already running, so nothing was fetched. Try again in a moment.";
      else if (syncFailed) syncMessage = "The sync failed: " + ((syncResult && syncResult.message) || "unknown reason") + ".";
      else if (syncResult && syncResult.stats) {
        syncMessage = "Sync finished: " + syncResult.stats.created + " created, "
          + syncResult.stats.updated + " updated, " + syncResult.stats.deleted + " removed, "
          + syncResult.stats.errors + " error(s).";
        if (syncFeedOutcome && syncFeedOutcome.ok === false) {
          syncStatus = "error";
          syncMessage = "The feed for " + syncTag + " could not be read (" + syncFeedOutcome.reason + "). Check the URL.";
        } else if (syncFeedOutcome && syncFeedOutcome.events === 0) {
          syncMessage = syncTag + " was read successfully but the feed contained no events — check that its date range covers this term.";
        } else if (syncFeedOutcome) {
          syncMessage = syncTag + ": " + syncFeedOutcome.events + " event(s) read, "
            + syncResult.stats.created + " created, " + syncResult.stats.updated + " updated.";
        }
      }
      return {
        status: syncStatus,
        action: action,
        syncResult: syncResult,
        feedOutcome: syncFeedOutcome,
        state: refreshed,
        message: syncMessage,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "prune_state") {
      var props = PropertiesService.getScriptProperties();
      var report = {};

      // 1. TimeEdit UID Map prune (>7 days past)
      try {
        var teMap = getUidMap();
        var beforeTe = Object.keys(teMap).length;
        var cutoff7d = new Date(Date.now() - 7 * 24 * 3600000);
        var cutoff35d = new Date(Date.now() + 35 * 24 * 3600000);
        for (var k in teMap) {
          if (teMap[k].start) {
            var sTime = new Date(teMap[k].start);
            if (sTime < cutoff7d || sTime > cutoff35d) {
              delete teMap[k];
              continue;
            }
          }
          if (teMap[k]) {
            delete teMap[k].location;
            delete teMap[k].title;
          }
        }
        var afterTe = Object.keys(teMap).length;
        var teJson = JSON.stringify(teMap);
        saveUidMap(teMap);
        report.TIMEEDIT_UID_MAP = { beforeKeys: beforeTe, afterKeys: afterTe, bytes: Utilities.newBlob(teJson).getBytes().length };
      } catch (pe1) { report.TIMEEDIT_UID_MAP = { error: String(pe1) }; }

      /* 2. (retired) STUDY_BLOCK_MAP was folded into the session records by migration 1 (P2-4a). This step used to
         write "{}" back even when the key was absent, which recreated the retired store after the migration had
         removed it (probe_p8_retired.js). Satellite session records are pruned with the other sessions. */

      // 3. Stale Conflicts & Choices
      try {
        if (typeof pruneStaleConflicts === "function") pruneStaleConflicts(props);
        report.conflictsPruned = true;
      } catch (pe3) { report.conflictsPruned = String(pe3); }

      // 4. Completed Assignments (>30 days)
      try {
        if (typeof pruneCompletedAssignments === "function") pruneCompletedAssignments(30);
        report.assignmentsPruned = true;
      } catch (pe4) { report.assignmentsPruned = String(pe4); }

      // 5. Old stuck session history (>14 days, completed >7 days)
      try {
        if (typeof pruneOldSessionHistory === "function") pruneOldSessionHistory(7);
        report.sessionHistoryPruned = true;
      } catch (pe5) { report.sessionHistoryPruned = String(pe5); }

      // 6. Purge deprecated ntfy properties
      props.deleteProperty("NTFY_TOPIC");
      props.deleteProperty("NTFY_SERVER");
      props.deleteProperty("NTFY_TOKEN");

      return {
        status: "success",
        action: action,
        pruneReport: report,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "clean_demo") {
      var calCd = CalendarApp.getDefaultCalendar();
      var nowCd = new Date();
      var startCd = new Date(nowCd.getTime() - 14 * 24 * 3600000);
      var futCd = new Date(nowCd.getTime() + 14 * 24 * 3600000);
      var deletedCd = [];
      calCd.getEvents(startCd, futCd).forEach(function(ev) {
        var t = ev.getTitle() || "";
        if (t.indexOf("Inlämningsuppgift 2") !== -1 || t.indexOf("Salstentamen Del 1") !== -1) {
          deletedCd.push(t);
          if (typeof deleteAssignmentRecord === "function") {
            deleteAssignmentRecord(ev.getId());
          }
          try { ev.deleteEvent(); } catch(e) {}
        }
      });
      return {
        status: "success",
        action: action,
        deletedCount: deletedCd.length,
        deletedTitles: deletedCd,
        message: "Cleaned " + deletedCd.length + " demo events from calendar.",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "blackout_rebase" || action === "rebase") {
      var rebaseStats = (typeof runBlackoutRebase === "function")
        ? runBlackoutRebase({ clearManualDebt: true })
        : { error: "runBlackoutRebase not available" };
      return {
        status: "success",
        action: action,
        message: "Blackout rebase completed successfully. Stale past blocks purged; schedule aligned to live deadlines.",
        stats: rebaseStats,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "nuke_scheduling_state" || action === "nuke" || action === "purge_study_blocks" || action === "wipe_state") {
      /* Under the same script lock the sync holds (F-04): a wipe that interleaves with a sync is
         overwritten by the sync's write-back, or wipes half of what the sync is mid-way through building.
         Busy => nothing is touched and the reply says so. Released in the finally at the end of this branch. */
      var nukeLockAcquired = false;
      if (typeof _runLocked === "function" && typeof LockService !== "undefined" && _SCRIPT_LOCK_DEPTH === 0) {
        var nukeLock = LockService.getScriptLock();
        if (!nukeLock.tryLock(30000)) {
          return { status: "busy", busy: true, action: action,
            message: "Another operation (a sync or a teardown) is running, so nothing was wiped. Nothing was changed; try again in a minute.",
            timestamp: new Date().toISOString() };
        }
        _SCRIPT_LOCK_DEPTH++;
        nukeLockAcquired = true;
      }
      try {
      var cal = CalendarApp.getDefaultCalendar();
      var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
      var report = { deletedStudyBlocks: 0, deletedTasks: 0, clearedDebt: 0, deletedJunkContainers: 0, deletedEvents: [] };
      var props = PropertiesService.getScriptProperties();

      /* A fresh start has to reach further than the scheduler's own output, and
         the three things it has to reach are all destructive in ways the
         existing params are not: `wipeLectures` removes real classes from the
         calendar, `wipeFeeds` forgets the feeds that would bring them back, and
         `wipeCourses` forgets the course groups and their policies. So none of
         them is implied by `wipeAll`, whose meaning (also wipe exams) is
         unchanged — a caller that asked to keep exams must not get its lectures
         deleted as a side effect of the name it chose. */
      var wipeLectures = (params.wipeLectures === true || params.wipeLectures === "true");
      var wipeFeeds = (params.wipeFeeds === true || params.wipeFeeds === "true");
      var wipeCourses = (params.wipeCourses === true || params.wipeCourses === "true");

      /* Read BEFORE the loop clears anything: the lecture rule needs to know
         which titles the sync wrote, and `wipeFeeds` below is about to delete
         the very configuration that answers that. Two signals, because neither
         is sufficient on its own —
           `trackedLectureIds`  the event ids TIMEEDIT_UID_MAP recorded, which is
                                exact but only covers lectures whose registration
                                has not since been pruned;
           `feedTags`           every tag that has ever been a feed: the ones
                                configured now, plus every prefix in the uid map.
         The title test needs a tag set because a feed the user has removed can
         still have left its lectures behind. */
      var feedTags = {};
      try {
        if (typeof getAllTimeEditFeeds === "function") {
          var wipeFeedsMap = getAllTimeEditFeeds() || {};
          for (var ft in wipeFeedsMap) feedTags[String(ft).toUpperCase()] = true;
        }
      } catch (ftErr) {}
      var trackedLectureIds = {};
      try {
        var uidMapForWipe = getUidMap();
        for (var uk in uidMapForWipe) {
          var uidRec = uidMapForWipe[uk] || {};
          if (uidRec.eventId) trackedLectureIds[String(uidRec.eventId)] = true;
          var uidPrefix = String(uk).split(":")[0];
          if (uidPrefix) feedTags[uidPrefix.toUpperCase()] = true;
        }
      } catch (umErr) {}

      // 1. Delete all generated study, catch-up, and review blocks from Google Calendar (-7 days to +45 days)
      var startCal = new Date(now.getTime() - 7 * 24 * 3600000);
      var endCal = new Date(now.getTime() + 45 * 24 * 3600000);
      var calEvents = cal.getEvents(startCal, endCal);
      var wipeExams = (params.wipeExams === true || params.wipeExams === "true" || params.wipeAll === true || params.wipeAll === "true");
      /* Hoisted above the loop: the [DEADLINE]/[ASSIGNMENT] branch below needs
         it, and it used to be declared after this loop -- at step 3, right
         where it is consumed. */
      var wipeTasks = params.wipeTasks !== "false";
      calEvents.forEach(function(ev) {
        var t = ev.getTitle() || "";
        var isStudy = (typeof isStudyBlockTitle === "function") ? isStudyBlockTitle(t) : false;
        var isCatchup = isCatchUpBlockTitle(t);
        var isExamBlock = /^🎯\s*Exam\b/i.test(t);
        var isDeepWork = /^🎯\s*(?:Deep Work|Study Block)|\[DEEP WORK\]|\[STUDY\]/i.test(t);
        var isPrep = /^(?:📖\s*Pre-Read|🔁\s*Review|\[PRE-READ\]|\[REVIEW\])/i.test(t);
        var isTest = /\[TEST-/i.test(t) || /Feasibility Test/i.test(t);
        var isExamOrDeadline = wipeExams && (/^\[EXAM\]|^Exam\s*:|\[DEADLINE\]/i.test(t));
        /* The daily HUD cards. They were never in this list, so a reset left one
           behind for every day it had run on — 16 of them, by the time this was
           measured — each still reading "Today: …" for a day whose plan had just
           been deleted. `_isDailyHudCard` (rules.js) is the predicate the rest of
           the app asks, and it answers from the SYSTEM:DAILY_HUD marker rather
           than from a title emoji, so it covers the states a title test misses. */
        var isHudCard = (typeof _isDailyHudCard === "function") ? _isDailyHudCard(ev) : false;
        /* A lecture the FEED wrote. `isTimeEditLectureEvent` is what decides this
           (module1_timeedit.js), and it takes the feed's own bookkeeping and the
           feed tags rather than the title alone — see its docblock for why a
           title-shaped rule deletes `Klättring · Nybörjarkurs`. */
        var isFeedLecture = wipeLectures && (typeof isTimeEditLectureEvent === "function")
          ? isTimeEditLectureEvent(ev, trackedLectureIds, feedTags)
          : false;
        /* THE EVENTS STEP 3 DELETES TASKS FOR.
           Deleting a task record does not stop the calendar scan recreating
           it: `calendar_scan` builds a task for any event whose title matches
           /\[DEADLINE\]|\[ASSIGNMENT\]/i and whose id has no task record, and
           there is no tombstone -- absence of the record reads as "new task"
           (see the `if (!existingTask)` gate, `isStamped`). With `wipeTasks`
           true (the default) and `wipeExams` false, step 3 deleted every
           record while this pass left the [DEADLINE] events standing, so the
           next scan resurrected the lot. These two tags are the source, so
           when the tasks go the sources go with them. `[ASSIGNMENT]` is
           included because `isStamped` ingests it identically; omitting it
           would leave the same bug open for every item added from Add Item.
           Exam titles stay under `wipeExams`, which is a deliberate
           retention, and [STUDY] blocks are already covered by isDeepWork. */
        var isTaskSource = wipeTasks && /\[DEADLINE\]|\[ASSIGNMENT\]/i.test(t);

        if (isStudy || isCatchup || isExamBlock || isDeepWork || isPrep || isTest || isExamOrDeadline || isTaskSource || isHudCard || isFeedLecture) {
          report.deletedEvents.push(t);
          report.deletedStudyBlocks++;
          if (isFeedLecture) {
            report.deletedLectures = (report.deletedLectures || 0) + 1;
            report.deletedLectureTitles = report.deletedLectureTitles || [];
            report.deletedLectureTitles.push(t);
          }
          try { ev.deleteEvent(); } catch(e) {}
        }
      });

      /* 2. Clear all debt and session state from PropertiesService.
         This used to delete the raw "SESSION_MAP" INDEX property and nothing else. Session records are
         sharded, one `SESS:<key>` property each (see saveSessionMap), so the index vanished while every
         record stayed: the reply said "cleared all debt & sessions", getSessionRecord(key) still read
         each one straight from its shard, and `clearedDebt` was never incremented, so the report could
         not have said otherwise. clearSessionMap() removes every shard and the index, and the counts
         are taken first so the report is true. (F-08) */
      var sessionsBeforeNuke = (typeof getSessionMap === "function") ? getSessionMap() : {};
      report.clearedSessions = Object.keys(sessionsBeforeNuke).length;
      report.clearedDebt = Object.keys(sessionsBeforeNuke).filter(function (nk) {
        return sessionsBeforeNuke[nk] && sessionsBeforeNuke[nk].sessionType === "manual_debt";
      }).length;
      if (typeof clearSessionMap === "function") clearSessionMap();
      props.deleteProperty("SESSION_MAP");
      props.deleteProperty("STUDY_BLOCK_MAP");
      if (typeof clearUidMap === "function") clearUidMap(); else props.deleteProperty("TIMEEDIT_UID_MAP");   // every shard too (P2-4c)
      props.deleteProperty("COCKPIT_STATE_CACHE");
      props.deleteProperty("COCKPIT_STATE_CACHE_TIME");
      props.deleteProperty("MANUAL_DEBT_RECORD");
      props.deleteProperty("DEBT_MINUTES");
      props.deleteProperty("SIMULATION_NOW_MS");
      props.deleteProperty("SIMULATION_ENABLED");

      // 3. Clear tasks if wipeTasks !== 'false' (declared above, at step 1)
      if (wipeTasks && typeof listAllTaskRecords === "function" && typeof deleteTaskRecord === "function") {
        try {
          var allTasks = listAllTaskRecords();
          for (var ti = 0; ti < allTasks.length; ti++) {
            deleteTaskRecord(allTasks[ti].id);
            report.deletedTasks++;
          }
        } catch(te) { report.tasksError = String(te); }
      }

      // 4. Clean up junk containers and course policies
      /* The two prefixes swept here were `SCHED_CONTAINER_` and `COURSE_POLICY_`,
         and no writer in this codebase has ever produced either: the real ones
         are `CONTAINER:` and `COURSE:` (assignment_state.js:1635, :1246). So this
         loop matched nothing on every run it has ever had, and the reset reported
         `deletedJunkContainers: 0` as though it had looked. It had not — the
         count was the shape of an answer, not a measurement. The keys are now
         deleted through the API functions rather than raw, because those are
         what maintain CONTAINER_INDEX / COURSE_INDEX: a raw `deleteProperty`
         leaves the index pointing at a record that is gone. */
      try {
        var allP = props.getProperties ? props.getProperties() : {};
        var junkKeys = [];
        for (var pk in allP) {
          var isContainerKey = pk.indexOf("CONTAINER:") === 0;
          var isCourseKey = pk.indexOf("COURSE:") === 0;
          if (!isContainerKey && !isCourseKey) continue;
          var pkl = pk.slice(pk.indexOf(":") + 1).toLowerCase();
          if (pkl.indexOf("antagning") !== -1 || pkl.indexOf("final deadline") !== -1 || pkl.indexOf("action required") !== -1) {
            junkKeys.push(pk);
          }
        }
        for (var jk = 0; jk < junkKeys.length; jk++) {
          var junkId = junkKeys[jk].slice(junkKeys[jk].indexOf(":") + 1);
          if (junkKeys[jk].indexOf("CONTAINER:") === 0) {
            if (typeof deleteContainerRecord === "function") deleteContainerRecord(junkId);
            else props.deleteProperty(junkKeys[jk]);
          } else {
            if (typeof deleteCoursePolicyRecord === "function") deleteCoursePolicyRecord(junkId);
            else props.deleteProperty(junkKeys[jk]);
          }
          report.deletedJunkContainers++;
        }
      } catch(jpe) {}

      if (typeof listAllCoursePolicies === "function" && typeof deleteCoursePolicyRecord === "function") {
        try {
          var allPolicies = listAllCoursePolicies();
          for (var pi = 0; pi < allPolicies.length; pi++) {
            var pItem = allPolicies[pi];
            if (pItem && pItem.courseId) {
              if (typeof _isPlausibleCourseTag === "function" && !_isPlausibleCourseTag(pItem.courseId)) {
                deleteCoursePolicyRecord(pItem.courseId);
                report.deletedJunkContainers++;
              }
            }
          }
        } catch(pe) {}
      }

      if (typeof listAllContainers === "function" && typeof deleteContainerRecord === "function") {
        try {
          var allContainers = listAllContainers();
          for (var ci = 0; ci < allContainers.length; ci++) {
            var cont = allContainers[ci];
            if (cont && !cont.isBuiltin && cont.id !== "root") {
              var cid = cont.id.toLowerCase();
              if (cid.indexOf("antagning") !== -1 || cid.indexOf("final deadline") !== -1 || cid.indexOf("action required") !== -1) {
                deleteContainerRecord(cont.id);
                report.deletedJunkContainers++;
              }
            }
          }
        } catch(ce) { report.containersError = String(ce); }
      }

      /* 4b. Forget the configured feeds (opt-in).
         Independent of `wipeLectures` on purpose. Doing this alone leaves the
         lectures on the calendar with nothing that will ever re-sync them: they
         keep their titles and their colour and stop getting pre-reads, because
         `processSatellites` anchors to TIMEEDIT_UID_MAP and that is cleared in
         step 2 either way. Doing `wipeLectures` alone leaves the feeds configured,
         so the next sync re-creates every lecture within its window — a reset
         that undoes itself. The two belong together, but a caller that wants only
         one of them is making a coherent statement, so neither implies the other.

         `TIMEEDIT_UID_MAP` is not listed here because step 2 already clears it.
         `TIMEEDIT_UID_MAP_SIM` is deliberately left alone: it is the simulation
         harness's own state (demo_engine.js, simulation_harness.js), not the
         user's configuration, and a production reset has no business in it. */
      if (wipeFeeds) {
        try {
          var feedsBeforeWipe = (typeof getAllTimeEditFeeds === "function") ? (getAllTimeEditFeeds() || {}) : {};
          report.deletedFeeds = Object.keys(feedsBeforeWipe);
          props.deleteProperty("CUSTOM_TIMEEDIT_FEEDS");
          props.deleteProperty("TIMEEDIT_FEED_META");
        } catch (fe) { report.feedsError = String(fe); }
      }

      /* 4c. Forget the course groups (opt-in).
         "Non-junk" and "non-builtin" are not the same set, and the difference is
         the whole point of a fresh start: the sweep above deletes only what
         `_isPlausibleCourseTag` refuses, which is to say only what was never a
         course. A real course group the user made, or one `ensureCourseGroup`
         discovered (assignment_state.js:1950), passes that test and survives — so
         a "reset" left the old course structure standing and the next sync filed
         new lectures into pre-existing groups. Nothing was recognised from
         scratch, because the containers it would have recognised into were
         already there.

         Every non-builtin container goes, not only `course_*`: a token-scoped
         subgroup (_prepRulesFromCoursePolicy, :1928) is just as much a statement
         about a course, and leaving one behind pointing at a course that no longer
         exists is the fossil problem this phase is about. `deleteContainerRecord`
         refuses root and `cat_*` itself, so builtin category structure is safe. */
      if (wipeCourses) {
        report.deletedCourses = [];
        try {
          if (typeof listAllCoursePolicies === "function" && typeof deleteCoursePolicyRecord === "function") {
            var policiesForWipe = listAllCoursePolicies();
            for (var wp = 0; wp < policiesForWipe.length; wp++) {
              var wpItem = policiesForWipe[wp];
              if (wpItem && wpItem.courseId) {
                deleteCoursePolicyRecord(wpItem.courseId);
                report.deletedCourses.push(wpItem.courseId);
              }
            }
          }
        } catch (wpe) { report.coursesError = String(wpe); }
        try {
          if (typeof listAllContainers === "function" && typeof deleteContainerRecord === "function") {
            /* skipDiscovered: the default enumerator also invents a seat per
               stored course policy and per course a task names (:2003), and
               deleting those would report removals for records that were never
               stored. Only what is really on disk is swept. */
            var containersForWipe = listAllContainers({ skipDiscovered: true });
            for (var wc = 0; wc < containersForWipe.length; wc++) {
              var wcItem = containersForWipe[wc];
              if (!wcItem || wcItem.isBuiltin || wcItem.id === "root") continue;
              deleteContainerRecord(wcItem.id);
              report.deletedCourses.push(wcItem.id);
            }
          }
        } catch (wce) { report.coursesError = String(wce); }
        try { props.deleteProperty("COURSE_REGISTRY"); } catch (wre) {}
      }

      // 5. Ensure unclassified default event type is set to 'other'
      if (typeof setUnclassifiedEventTypeId === "function") {
        try { setUnclassifiedEventTypeId("other"); } catch(ue) {}
      }

      if (typeof invalidateCockpitCache === "function") {
        try { invalidateCockpitCache(); } catch(e) {}
      }

      /* The message reports what each opt-in actually did, and says so when it was
         not asked for. An earlier version of this line would have read the same
         whether a wipe ran or was skipped, which is how "removing them is not
         working" gets reported as success. */
      var nukeParts = [
        "removed " + report.deletedStudyBlocks + " calendar blocks",
        report.deletedTasks + " tasks",
        "cleared all debt & sessions",
        "deleted " + report.deletedJunkContainers + " junk containers"
      ];
      nukeParts.push(wipeLectures
        ? "deleted " + (report.deletedLectures || 0) + " feed lectures"
        : "lectures kept (wipeLectures not set)");
      nukeParts.push(wipeFeeds
        ? "forgot " + ((report.deletedFeeds || []).length) + " TimeEdit feeds"
        : "feeds kept (wipeFeeds not set)");
      nukeParts.push(wipeCourses
        ? "deleted " + ((report.deletedCourses || []).length) + " course groups + policies"
        : "courses kept (wipeCourses not set)");

      return {
        status: "success",
        action: action,
        report: report,
        message: "Nuke complete: " + nukeParts.join(", ") + ".",
        timestamp: new Date().toISOString()
      };
      } finally {
        if (nukeLockAcquired) {
          _SCRIPT_LOCK_DEPTH--;
          try { nukeLock.releaseLock(); } catch (nukeRelErr) {}
        }
      }
    }
    if (action === "demo_canvas") {
      var cal = CalendarApp.getDefaultCalendar();
      var nowD = new Date();
      var dueDemoAssn = new Date(nowD.getTime() + 48 * 3600000); // 2 days ahead
      var dueDemoExam = new Date(nowD.getTime() + 96 * 3600000); // 4 days ahead

      var toIcsD = function(d) {
        // `\.\d{3}` -- the dot must be escaped. Written as `/.d{3}/` this never
        // matched anything, so every DTSTART kept its milliseconds
        // (`20261005T170000.000Z`), which `_parseIcs` cannot read: it produced an
        // Invalid Date, and the next `toISOString()` on it threw RangeError out
        // of the dispatch response decoration. The demo did not fail loudly, it
        // failed *later*, which is why it looked like a cockpit bug.
        return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
      };

      var demoIcs = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:Canvas-Demo\r\n" +
        "BEGIN:VEVENT\r\n" +
        "UID:canvas-demo-matris-lab2\r\n" +
        "SUMMARY:[Matris] Inlämningsuppgift 2 #4h #hard\r\n" +
        "DESCRIPTION:Matrisinlämning 2: Linjära ekvationssystem och minsta kvadratmetoden.\r\n" +
        "URL:https://canvas.umu.se/courses/12345/assignments/67890\r\n" +
        "DTSTART:" + toIcsD(dueDemoAssn) + "\r\n" +
        "DTEND:" + toIcsD(dueDemoAssn) + "\r\n" +
        "END:VEVENT\r\n" +
        "BEGIN:VEVENT\r\n" +
        "UID:canvas-demo-ai-tentamen\r\n" +
        "SUMMARY:[AI] Salstentamen Del 1 #15h #hard\r\n" +
        "DESCRIPTION:Skriftlig salstentamen i Östra Paviljongen.\r\n" +
        "URL:https://canvas.umu.se/courses/12345/assignments/99999\r\n" +
        "DTSTART:" + toIcsD(dueDemoExam) + "\r\n" +
        "DTEND:" + toIcsD(dueDemoExam) + "\r\n" +
        "END:VEVENT\r\n" +
        "END:VCALENDAR";

      var demoResult = (typeof syncCanvasFeed === "function")
        ? syncCanvasFeed(demoIcs)
        : { error: "syncCanvasFeed not available" };

      // Ingest newly created Canvas events into TASK:<id> records and schedule runway blocks.
      // An ingested calendar event is not a task: `openTasks` reads TASK records, so
      // without this pass the demo put two events on the calendar and left the
      // task list empty -- the ingest reported success while nothing became work.
      if (typeof syncCalendarExamsAndTasks === "function") {
        try { syncCalendarExamsAndTasks(cal, 60); } catch(e) {}
      }
      if (typeof runNewSchedulingEngine === "function") {
        try { runNewSchedulingEngine(); } catch(e) {}
      }

      return {
        status: "success",
        action: action,
        demoResult: demoResult,
        instructions: "Demo Canvas assignment & exam injected. Check Google Calendar and Google Tasks!",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "sync_canvas" || action === "canvas_sync") {
      var customUrl = params.url || params.feed || null;
      var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
      var canvasRes = (typeof syncCanvasFeed === "function")
        ? syncCanvasFeed(customUrl)
        : { error: "syncCanvasFeed not available" };

      // Ingest Canvas events into TASK:<id> storage and rebalance schedule. This is
      // the same pass the demo path needs: a feed fetch that only writes calendar
      // events leaves the task list -- and therefore every screen that lists work --
      // unaware that anything arrived.
      if (typeof syncCalendarExamsAndTasks === "function") {
        try { syncCalendarExamsAndTasks(cal, 60); } catch(e) {}
      }
      if (typeof runNewSchedulingEngine === "function") {
        try { runNewSchedulingEngine(); } catch(e) {}
      }

      return {
        status: "success",
        action: action,
        canvasResult: canvasRes,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "set_canvas_url") {
      var newUrl = params.url || params.feed || "";
      if (newUrl) {
        PropertiesService.getScriptProperties().setProperty("CANVAS_FEED_URL", newUrl);
      }
      return {
        status: "success",
        action: action,
        message: newUrl ? "Canvas feed URL saved successfully." : "No URL provided.",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "create_test_session") {
      var cal = CalendarApp.getDefaultCalendar();
      var now = new Date();
      var start = new Date(now.getTime() - 45 * 60000);
      var end = new Date(now.getTime() - 5 * 60000);
      var ev = cal.createEvent("[DEEP WORK] [Matris] Feasibility Test Block", start, end, {
        description: "Feasibility test block created by automated verification."
      });
      var evId = ev.getId();
      var sm = (typeof getSessionMap === "function") ? getSessionMap() : {};
      sm["DEEPWORK:" + evId] = {
        calendarEventId: evId,
        course: "Matris",
        title: "[DEEP WORK] [Matris] Feasibility Test Block",
        sessionType: "deep_work",
        startMs: start.getTime(),
        endMs: end.getTime(),
        durationMinutes: 40,
        reflection: null,
        reflectionProcessed: false,
        debtMinutes: 0
      };
      if (typeof saveSessionMap === "function") saveSessionMap(sm);

      return {
        status: "success",
        action: action,
        message: "Created live test session on your Google Calendar ending 5 mins ago.",
        eventId: evId,
        title: "[DEEP WORK] [Matris] Feasibility Test Block",
        initialColor: ev.getColor() || "default",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "clean_test_session") {
      var calClean = CalendarApp.getDefaultCalendar();
      var smClean = (typeof getSessionMap === "function") ? getSessionMap() : {};
      var cleaned = 0;
      for (var k in smClean) {
        if (smClean[k].title && smClean[k].title.indexOf("Feasibility Test Block") !== -1) {
          try {
            var targetEv = calClean.getEventById(smClean[k].calendarEventId);
            if (targetEv) targetEv.deleteEvent();
          } catch(e) {}
          delete smClean[k];
          cleaned++;
        }
      }
      if (typeof saveSessionMap === "function") saveSessionMap(smClean);

      return {
        status: "success",
        action: action,
        cleanedCount: cleaned,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "inspect_tomorrow") {
      var cal = CalendarApp.getDefaultCalendar();
      var now = (typeof Clock !== "undefined" && Clock && Clock.now) ? Clock.now() : new Date();   // the app's clock (a replayed day too)
      var tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
      var tomorrowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 23, 59, 59);
      var events = cal.getEvents(tomorrowStart, tomorrowEnd);
      var evList = events.map(function(e) {
        return {
          id: e.getId(),
          title: e.getTitle(),
          start: Utilities.formatDate(e.getStartTime(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"),
          end: Utilities.formatDate(e.getEndTime(), Session.getScriptTimeZone(), "HH:mm")
        };
      });
      return {
        status: "success",
        action: action,
        eventsCount: evList.length,
        events: evList,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "clean_deepwork_tomorrow") {
      var calD = CalendarApp.getDefaultCalendar();
      var nowD = new Date();
      var tomorrowStartD = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() + 1, 0, 0, 0);
      var tomorrowEndD = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() + 1, 23, 59, 59);
      var eventsD = calD.getEvents(tomorrowStartD, tomorrowEndD);
      var deletedD = 0;
      var deletedTitles = [];
      eventsD.forEach(function(e) {
        if (e.getTitle().indexOf("[DEEP WORK]") !== -1 || e.getTitle().indexOf("Test") !== -1) {
          deletedTitles.push(e.getTitle());
          try { e.deleteEvent(); } catch(err) {}
          deletedD++;
        }
      });
      return {
        status: "success",
        action: action,
        deletedCount: deletedD,
        deletedTitles: deletedTitles,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "clear_today" || action === "clear_missed_today") {
      var calCl = CalendarApp.getDefaultCalendar();
      var nowCl = new Date();
      var dayStartCl = new Date(nowCl.getFullYear(), nowCl.getMonth(), nowCl.getDate(), 0, 0, 0);
      var dayEndCl = new Date(nowCl.getFullYear(), nowCl.getMonth(), nowCl.getDate(), 23, 59, 59);
      var eventsTodayCl = calCl.getEvents(dayStartCl, dayEndCl);

      var deletedTitlesCl = [];
      var missedMinutesCl = 0;
      var missedMinutesByCourseCl = {};
      /* B-21: the getStudyBlockMap/saveStudyBlockMap pair that stood here is defined nowhere (always {}); the
         satellite records it meant are session records since P2-4a and are removed by the loop below. */
      var sessionMapCl = (typeof getSessionMap === "function") ? getSessionMap() : {};

      eventsTodayCl.forEach(function(ev) {
        var title = ev.getTitle() || "";
        var isTest = (title.indexOf("[TEST-") !== -1 || title.indexOf("Test Custom Stuck") !== -1);
        var isStudyBlock = (typeof isStudyBlockTitle === "function") ? isStudyBlockTitle(title) : (/^(?:📖\s*Pre-Read|🔁\s*Review|🎯\s*Deep Work|🫐\s*Catch-Up|\[PRE-READ\]|\[REVIEW\]|\[DEEP WORK\]|\[DEBT CATCH-UP\])/i.test(title));

        if (isTest) {
          deletedTitlesCl.push(title);
          try { ev.deleteEvent(); } catch(e) {}
        } else if (isStudyBlock) {
          deletedTitlesCl.push(title);
          var sMs = ev.getStartTime().getTime();
          var eMs = ev.getEndTime().getTime();
          var durMin = Math.round((eMs - sMs) / 60000);

          if (!isCatchUpBlockTitle(title)) {
            missedMinutesCl += durMin;
            var cName = "General";
            var match = title.match(/(?:Pre-Read|Review|Deep Work|Catch-Up)\s*[·:]\s*([^\s:·]+)/i);
            if (match && match[1]) cName = match[1];
            missedMinutesByCourseCl[cName] = (missedMinutesByCourseCl[cName] || 0) + durMin;
          }

          var evId = ev.getId();
          for (var k in sessionMapCl) {
            if (sessionMapCl[k] && (sessionMapCl[k].eventId === evId || sessionMapCl[k].calendarEventId === evId)) {
              delete sessionMapCl[k];
            }
          }

          try { ev.deleteEvent(); } catch(e) {}
        }
      });

      if (typeof saveSessionMap === "function") saveSessionMap(sessionMapCl);

      if (missedMinutesCl > 0 && typeof recordScheduleDebt === "function") {
        var dayDateStr = Utilities.formatDate(nowCl, Session.getScriptTimeZone(), "yyyy-MM-dd");
        var coursesRecorded = Object.keys(missedMinutesByCourseCl);
        if (coursesRecorded.length > 0) {
          coursesRecorded.forEach(function(c) {
            recordScheduleDebt(c, missedMinutesByCourseCl[c], "Missed " + c + " study blocks on " + dayDateStr);
          });
        } else {
          recordScheduleDebt("General", missedMinutesCl, "Missed study blocks on " + dayDateStr);
        }
      }

      if (typeof scheduleDebtCatchupBlocks === "function") {
        scheduleDebtCatchupBlocks();
      }

      if (typeof ensureDailyFatiguePlaceholders === "function") {
        ensureDailyFatiguePlaceholders(calCl, 1);
      }

      return {
        status: "success",
        action: action,
        deletedCount: deletedTitlesCl.length,
        deletedTitles: deletedTitlesCl,
        missedMinutesRecorded: missedMinutesCl,
        message: "Cleared " + deletedTitlesCl.length + " study/test events for today. Recorded " + Math.round(missedMinutesCl/60*10)/10 + "h debt for future catch-up."
      };
    }
    if (action === "inspect_week") {
      var calW = CalendarApp.getDefaultCalendar();
      var nowW = (typeof Clock !== "undefined" && Clock && Clock.now) ? Clock.now() : new Date();   // the app's clock (a replayed day too)
      var daysBack = params.days_back ? parseInt(params.days_back, 10) : 0;
      var weekStart = new Date(nowW.getFullYear(), nowW.getMonth(), nowW.getDate() - daysBack, 0, 0, 0);
      var daysAhead = (params.days_ahead || params.days) ? parseInt(params.days_ahead || params.days, 10) : 7;
      var weekEnd = new Date(nowW.getTime() + daysAhead * 24 * 3600000);
      var eventsW = calW.getEvents(weekStart, weekEnd);
      var weekList = eventsW.map(function(e) {
        return {
          id: e.getId(),
          title: e.getTitle(),
          isAllDay: e.isAllDayEvent(),
          start: Utilities.formatDate(e.getStartTime(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"),
          end: Utilities.formatDate(e.getEndTime(), Session.getScriptTimeZone(), "HH:mm"),
          color: e.getColor() || "",
          location: e.getLocation() || "",
          description: e.getDescription() || ""
        };
      });
      return {
        status: "success",
        action: action,
        eventsCount: weekList.length,
        events: weekList,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "inspect_blocks") {
      /* `studyBlockMap` is now the satellite view over the session records (satellite:true), which is what the
         retired STUDY_BLOCK_MAP property used to copy (migration 1, P8-1). */
      var sessB = (typeof getSessionMap === "function") ? getSessionMap() : {};
      var satB = {};
      Object.keys(sessB).forEach(function (sbk) { if (sessB[sbk] && sessB[sbk].satellite === true) satB[sbk] = sessB[sbk]; });
      return {
        status: "success",
        action: action,
        studyBlockMap: satB,
        sessionMap: sessB,
        eventRules: typeof EVENT_RULES !== "undefined" ? EVENT_RULES : null,
        timestamp: new Date().toISOString()
      };
    }
    /* This action used to be named after one course, whose lecture was spelled
       into the filter, into the description it wrote and into a room number.
       None of that is specific to a course now. "Restore" means re-read the
       course's own feed, because that is where the real title, room and link
       live -- so a course the user has not invented yet works the same way, and
       a day with no lecture for it SAYS SO instead of fabricating a room number
       and a MazeMap link that belong to some other course.
       The old course-named action id is gone rather than kept as an alias: it
       had no caller, and an id that names one course is the same hard code in a
       new place. */
    if (action === "restore_today_lecture") {
      var calR = CalendarApp.getDefaultCalendar();
      var nowR = new Date();
      var startR = new Date(nowR.getFullYear(), nowR.getMonth(), nowR.getDate(), 0, 0, 0);
      var endR = new Date(startR.getTime() + 24 * 3600000);
      var wantedCourse = (params && params.course) ? String(params.course) : "";

      var matchR = function (ev) {
        if (ev.isAllDayEvent()) return false;
        var t = ev.getTitle() || "";
        if (!((typeof isKnownCourseTitle === 'function') ? isKnownCourseTitle(t) : true)) return false;
        if (!((typeof isNamedAcademicTitle === 'function') ? isNamedAcademicTitle(t) : false)) return false;
        if (!wantedCourse) return true;
        return t.toLowerCase().indexOf(wantedCourse.toLowerCase()) !== -1;
      };

      var existingR = calR.getEvents(startR, endR).filter(matchR);
      if (existingR.length === 0 && typeof syncTimeEdit === "function") {
        /* The lecture is missing because something removed it. The feed still has it,
           and re-reading the feed is the only way to restore the REAL one rather than
           a plausible-looking stand-in. */
        syncTimeEdit();
        existingR = calR.getEvents(startR, endR).filter(matchR);
      }

      if (existingR.length === 0) {
        return {
          status: "error",
          action: action,
          message: wantedCourse
            ? ("No " + wantedCourse + " class on today's calendar, and its feed has none either.")
            : "No class on today's calendar, and the feeds have none either.",
          timestamp: new Date().toISOString()
        };
      }

      if (typeof generateNearTermStudyBlocks === "function") {
        generateNearTermStudyBlocks();
      }

      return {
        status: "success",
        action: action,
        restored: existingR.map(function (ev) { return ev.getTitle(); }),
        message: "Restored " + existingR.length + " class(es) from the course feed and regenerated study blocks.",
        timestamp: new Date().toISOString()
      };
    }
    if (action === "rerun_pipeline_with_debt" || action === "repack_schedule") {
      var calRP = CalendarApp.getDefaultCalendar();
      var nowRP = new Date();
      var smRP = (typeof getSessionMap === "function") ? getSessionMap() : {};

      var nearFutureRP = new Date(nowRP.getTime() + 7 * 24 * 3600000);
      var futureCatchupsRP = calRP.getEvents(nowRP, nearFutureRP).filter(function(e) {
        var t = e.getTitle() || "";
        return isCatchUpBlockTitle(t) && !e.isAllDayEvent();
      });
      futureCatchupsRP.forEach(function(e) {
        var eId = e.getId();
        for (var k in smRP) {
          if (smRP[k] && (smRP[k].eventId === eId || smRP[k].calendarEventId === eId)) {
            delete smRP[k];
          }
        }
        try { e.deleteEvent(); } catch(err) {}
      });
      if (typeof saveSessionMap === "function") saveSessionMap(smRP);

      runFullSystemPipeline();

      return {
        status: "success",
        action: action,
        message: "Repacked schedule contiguously and re-ingested all debt.",
        totalDebt: (typeof calculateScheduleDebt === "function") ? calculateScheduleDebt() : 0,
        debtByCourse: (typeof calculateScheduleDebtByCourse === "function") ? calculateScheduleDebtByCourse() : {},
        timestamp: new Date().toISOString()
      };
    }
    /* run_test stood here: it ran the developer suites in test_utils.js inside the production web app, with no
       key, and those suites write to CalendarApp.getDefaultCalendar(), the student's own calendar. The suites moved
       to scratch/dev_backend/ (Era 3 E3); they run under node through scratch/run_all.js. */
    if (action === "draft_extension") {
      var courseName = params.course || "General";
      var defHours = params.hours ? parseFloat(params.hours) : 2.0;
      if (typeof GmailApp !== "undefined") {
        var subject = "[DRAFT - ACTION NEEDED] Course Assignment Extension Request - " + courseName;
        var body =
          "Dear Professor / TA,\n\n" +
          "I am writing to request a short extension on the upcoming assignment deadline for " + courseName + ".\n\n" +
          "Due to overlapping academic commitments and course project milestones this week, " +
          "I am currently facing a scheduling deficit of approximately " + defHours + " hours.\n\n" +
          "Would it be possible to submit by [Proposed Date/Time]?\n\n" +
          "Thank you very much for your understanding and guidance.\n\n" +
          "Best regards,\n" +
          "[Your Name]";
        GmailApp.createDraft("", subject, body);
      }
      return {
        status: "success",
        action: action,
        message: "Extension request draft created in Gmail for " + courseName,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "polish_calendar" || action === "sync_today") {
      var syncStats = syncAndPolishToday();
      return {
        status: "success",
        action: action,
        summaryToast: "✨ Today synced: " + (syncStats.scanned || 0) + " events verified",
        stats: syncStats,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "generate_dashboard") {
      var dashUrl = null;
      if (typeof generateDashboardSheet === "function") {
        dashUrl = generateDashboardSheet();
      }
      return {
        status: "success",
        action: action,
        dashboardUrl: dashUrl,
        timestamp: new Date().toISOString()
      };
    }
    if (action === "create_manual") {
      var manualUrl = (typeof generateSystemManualDoc === "function")
        ? generateSystemManualDoc()
        : null;
      return {
        status: "success",
        action: action,
        manualUrl: manualUrl,
        timestamp: new Date().toISOString()
      };
    }
if (action === "sanitize_calendar") {
      var isDry = (params && (params.dry_run === true || params.dry_run === "true"));
      return executeCalendarSanitization(isDry);
    }
    return { status: "error", message: "Unknown action: " + action };
  } catch (err) {
    Logger.log("[apiCall] Error: " + err);
    return { status: "error", message: String(err) };
  } finally {
    /* AND ON THE WAY OUT (F-34). The drop on the way in leaves a window: a client refresh that lands while this
       action is still working recomputes the world as it was and caches it as fresh, and nothing retired it.
       Dropping again once the action has returned closes that window. The refresh actions are the exception:
       they just wrote the cache on purpose. */
    try {
      if (_isMutation && !COCKPIT_REFRESH_ACTIONS[_readKey] && typeof invalidateCockpitCache === 'function') {
        var _keep = _COCKPIT_KEEP_AFTER;
        _COCKPIT_KEEP_AFTER = null;
        var _keepIt = !!(_keep && typeof _getCockpitEpoch === 'function' && _getCockpitEpoch() === _keep.epoch);
        invalidateCockpitCache();
        if (_keepIt && typeof storeCockpitWindow === 'function') storeCockpitWindow(_keep.window, _keep.state, _getCockpitEpoch());
      }
    } catch (_invErr2) { /* a failed invalidation must never fail the action */ }
  }
}

/**
 * Sanitizes the user's primary calendar and persistent storage:
 * 1. Strictly PRESERVES all real university classes (TimeEdit), real exams, and personal events.
 * 2. Deduplicates real Canvas assignments (keeps 1 unique instance, removes duplicate copies).
 * 3. Deletes all test clutter events (Test Verification Task, Problem Set 1, Tentamen Del 1, test catch-up sessions, reserve placeholders).
 * 4. Drops the assignment facet of deleted/duplicate tasks.
 * 5. Prunes SESSION_MAP of test sessions and stuck reflections, returning Catch-up debt to 0m.
 * 6. Clears warning banners and re-renders clean Daily Focus Briefing cards.
 */


function executeCalendarSanitization(dryRun) {
  var cal = CalendarApp.getDefaultCalendar();
  var now = new Date();
  var scanStart = new Date(now.getTime() - 14 * 86400000);
  var scanEnd = new Date(now.getTime() + 90 * 86400000);
  var allEvents = cal.getEvents(scanStart, scanEnd);

  var keptEvents = [];
  var keptAssignments = {};
  var duplicateAssignmentsDeleted = [];
  var testDebrisDeleted = [];

  // Patterns that MUST NEVER be deleted (whitelist)
  // Real Canvas Assignment canonical keys to deduplicate
  // Test clutter patterns to eliminate
  var testPatterns = [
    /\[TEST-/i,
    /Test Verification Task/i,
    /Problem Set 1 \(Tonight/i,
    /\[DEADLINE\]\s*\[AI\]\s*Problem Set 1/i,
    /\[EXAM\]\s*Tentamen Del 1/i,
    /Salstentamen Del 1/i,
    /H48_Test/i,
    /^\[(?:PRE-READ|REVIEW|DEBT CATCH-UP)\]/i,
    /^🔋\s*Fatigue:/i,
    /Exam\s*\(\d+(?:[–-]\d+)?\/\d+\)/i,
    /🎯\s*Exam/i,
    /🎯\s*Deep Work.*(?:Assignment 1|Assignment 2|Assignment 3)/i,
    /📌\s*Reserve:/i,
    /* the app's catch-up block forms, not the words: "Recovery run" and "Catch-Up with Anna" are the user's (P3-2b) */
    CATCH_UP_BLOCK_TITLE_RE
  ];

  for (var i = 0; i < allEvents.length; i++) {
    var ev = allEvents[i];
    var title = ev.getTitle() || "";
    var desc = ev.getDescription() || "";

    if (isProtectedEvent(title, desc)) {
      keptEvents.push({ id: ev.getId(), title: title, reason: "Protected (Real class / personal / exam)" });
      continue; // Strictly preserve
    }

    var canonAssignKey = getAssignmentCanonicalKey(title);
    if (canonAssignKey) {
      if (!keptAssignments[canonAssignKey]) {
        // Keep the first instance!
        keptAssignments[canonAssignKey] = {
          id: ev.getId(),
          title: title,
          start: ev.getStartTime().toISOString()
        };
        keptEvents.push({ id: ev.getId(), title: title, reason: "Kept unique Canvas assignment instance" });
      } else {
        // Duplicate instance of the assignment! Delete it.
        duplicateAssignmentsDeleted.push({
          id: ev.getId(),
          title: title,
          start: ev.getStartTime().toISOString()
        });
        if (!dryRun) {
          try { ev.deleteEvent(); } catch(err) { Logger.log("Error deleting duplicate assignment: " + err); }
        }
      }
      continue;
    }

    // Check if it matches test debris patterns
    var isTestDebris = false;
    for (var p = 0; p < testPatterns.length; p++) {
      if (testPatterns[p].test(title)) {
        isTestDebris = true;
        break;
      }
    }

    // Also check for stale HUD Daily Focus briefing that mentions Test Verification Task
    if (ev.isAllDayEvent() && /📋\s*Daily Focus Briefing/i.test(title) && /Test Verification Task|Problem Set 1/i.test(desc)) {
      isTestDebris = true;
    }

    if (isTestDebris) {
      testDebrisDeleted.push({
        id: ev.getId(),
        title: title,
        start: ev.getStartTime().toISOString()
      });
      if (!dryRun) {
        try { ev.deleteEvent(); } catch(err) { Logger.log("Error deleting test debris: " + err); }
      }
    } else {
      keptEvents.push({ id: ev.getId(), title: title, reason: "Non-test event preserved" });
    }
  }

  // 2. Storage cleanup: the assignment facet of each task (the ASSIGN: store was retired by migration 2)
  var keptAssignIds = {};
  for (var k in keptAssignments) {
    keptAssignIds[keptAssignments[k].id] = true;
  }

  var deletedRecords = [];
  if (typeof listAllAssignmentRecords === "function" && typeof deleteAssignmentRecord === "function") {
    var allRecords = listAllAssignmentRecords();
    allRecords.forEach(function(rec) {
      if (!rec || !rec.eventId) return;
      var rTitle = rec.title || "";
      if (/Problem Set 1|Test Verification Task/i.test(rTitle)) {
        deletedRecords.push(rec.eventId + " (" + rTitle + ")");
        if (!dryRun) deleteAssignmentRecord(rec.eventId);
      } else {
        var cKey = getAssignmentCanonicalKey(rTitle);
        if (cKey && !keptAssignIds[rec.eventId]) {
          deletedRecords.push(rec.eventId + " (" + rTitle + " duplicate)");
          if (!dryRun) deleteAssignmentRecord(rec.eventId);
        }
      }
    });
  }

  // 3. Storage cleanup: SESSION_MAP and artificial debt
  var prunedSmKeys = [];
  if (typeof getSessionMap === "function" && typeof saveSessionMap === "function") {
    var sm = getSessionMap();
    for (var sk in sm) {
      var sRec = sm[sk];
      if (!sRec) continue;
      // Reset any stuck debt or manual debt or test session entries
      if (sRec.reflection === 'stuck' || sRec.sessionType === 'manual_debt' || /Problem Set 1|H48_Test|Test Verification/i.test(sRec.title || "") || /Problem Set 1|H48_Test/i.test(sRec.reason || "")) {
        prunedSmKeys.push(sk);
        if (!dryRun) delete sm[sk];
      }
    }
    if (!dryRun) saveSessionMap(sm);
  }

  // 4. Clear warning banner script property
  if (!dryRun) {
    var props = PropertiesService.getScriptProperties();
    props.deleteProperty("CURRENT_WARNING_BANNER_ID");
  }

  // 5. Refresh Daily Focus Briefing card with zero debt
  if (!dryRun && typeof ensureDailyFatiguePlaceholders === "function") {
    try {
      ensureDailyFatiguePlaceholders(cal, 3);
    } catch(err) {
      Logger.log("Error refreshing Daily Focus Briefing: " + err);
    }
  }

  // 6. Check new debt after cleanup
  var newDebtHours = 0;
  if (!dryRun && typeof calculateScheduleDebt === "function") {
    newDebtHours = calculateScheduleDebt();
  }

  return {
    status: "success",
    dryRun: !!dryRun,
    timestamp: new Date().toISOString(),
    keptAssignments: keptAssignments,
    duplicateAssignmentsDeletedCount: duplicateAssignmentsDeleted.length,
    duplicateAssignmentsDeleted: duplicateAssignmentsDeleted,
    testDebrisDeletedCount: testDebrisDeleted.length,
    testDebrisDeleted: testDebrisDeleted,
    deletedStorageRecords: deletedRecords,
    prunedSessionMapKeys: prunedSmKeys,
    prunedSessionMapCount: prunedSmKeys.length,
    resultingDebtMinutes: Math.round(newDebtHours * 60)
  };
}

/**
 * Automatically scans the calendar for exams and academic deadlines,
 * ensures course groups are auto-created in the prototype hierarchy,
 * and ingests missing calendar items into authoritative TASK:<id> storage.
 */
/* `scanned` (optional, F-45): the caller's own read of this exact window, from now to at least the horizon below,
   with nothing deleted still in it. cleanupAllDuplicates reads the same 120 days a moment earlier; reading them
   twice was one of three identical semester scans per pipeline run. Without it the window is read here. */
function syncCalendarExamsAndTasks(cal, horizonDays, scanned) {
  if (!cal || typeof cal.getEvents !== 'function') return { ingested: 0, groups: [] };
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var horizon = (typeof EVENT_RULES !== 'undefined' && EVENT_RULES.SEMESTER_HORIZON_DAYS)
    ? Math.max(horizonDays || 0, EVENT_RULES.SEMESTER_HORIZON_DAYS)
    : Math.max(horizonDays || 0, 120);
  var horizonEnd = new Date(now.getTime() + horizon * 86400000);
  
  var events = [];
  try {
    events = (scanned && scanned.events && scanned.coversDays >= horizon ? scanned.events : cal.getEvents(now, horizonEnd)).filter(function(e) {
      return !e.isAllDayEvent();
    });
  } catch(e) {
    if (typeof Logger !== 'undefined') Logger.log('[syncCalendarExamsAndTasks] error: ' + e);
    return { ingested: 0, groups: [] };
  }

  var ingestedCount = 0;
  var createdGroups = [];
  var seenSignatures = {};

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    var title = ev.getTitle() || '';
    if (!title) continue;
    if (/^🎯|\[STUDY\]|\bDeep Work\b/i.test(title)) continue;
    // a session StudyFlow wrote from the course plan (Q96) is the plan's, never new work
    try { if (typeof ev.getTag === 'function' && ev.getTag('sf_session_for')) continue; } catch (eSessTag) {}

    var academicCat = (typeof classifyAcademicEvent === 'function')
      ? classifyAcademicEvent(title)
      : { id: 'other' };

    /* What becomes a task is the TYPE's decision, not a word list's. The
       regexes used to be the whole gate and `\bdeadline\b` was wrong in both
       directions at once: it admitted any event that merely said the word --
       measured on this user's calendar, "FINAL DEADLINE: Antagning.se:
       Spring 2027 Application" became a five-hour assignment -- while
       coursework that does not use one of the three words (Assignment 2,
       Redovisning, Rapport, Projektarbete) was never ingested at all. The
       type table is the app's own answer to "what kind of occasion is
       this", it is edited from the Event Types screen, and `createsWork`
       is the flag there that separates work you study for from an occasion
       you attend. */
    var createsWork = !!(academicCat && academicCat.createsWork);
    /* Was `academicCat.id === 'exam'` -- the example's id, not the flag the
       Event Types screen's "Counts as an exam" toggle sets. */
    var isExam = isExamTitle(title);
    /* The two tags the app stamps on an item it created itself, so anything
       added from Add Item still becomes a task whatever the type table says.
       The bare word `deadline` is deliberately not here -- see above. */
    var isStamped = /\[DEADLINE\]|\[ASSIGNMENT\]/i.test(title);

    /* ── A RESIT IS A DATE, NOT 20 HOURS OF WORK ─────────────────────────────
       `isExamTitle` matches `omtentamen` and `omtenta`, so a resit reached the
       gate below on the exam branch and was minted as a full exam deliverable --
       20 prior hours, 24 chunks, phase labels, an exam runway. The planner then
       built a preparation runway for a date the student cannot prepare for: the
       sitting already happened, and the resit is a second attempt at it.

       Refused here rather than by narrowing `isExamTitle`, because that function
       answers a different question ("is this an exam?") and the answer for a
       resit is YES. What a resit must not do is become work, and that decision
       belongs at the point where work is minted.

       The event is left on the calendar and keeps the exam colour, which is
       stamped here rather than below because the `continue` skips the rest of
       the loop. A resit IS an exam -- that is the whole reason `isExamTitle`
       matches it -- so it should look like one; what it must not be is work. */
    var isOmtenta = ((typeof isResitTitle === "function") && isResitTitle(title));
    /* AN EXAM WORD IS NOT AN EXAM (F-13). "Genomgång inför tentamen" is a review lecture; it used to be minted as a
       20-hour exam deliverable because its title contains "tentamen". The work is withheld unless the user stamped
       it themselves ([DEADLINE]/[ASSIGNMENT]) or said "that is an exam" in the Triage inbox. The gate is asked for
       every unstamped non-resit title: since P3-2 isExamTitle no longer calls such a title an exam, and it is
       exactly the one the gate must see to queue it; the gate answers reason 'not_exam' for everything else. */
    var examGate = (isStamped || isOmtenta) ? null
      : examTaskGate(title, { source: 'calendar_scan', eventId: ev.getId(), startMs: ev.getStartTime().getTime() });
    if (examGate && examGate.mint) isExam = true;
    var examWordOnly = !!(examGate && !examGate.mint && examGate.reason !== 'not_exam');
    if (isOmtenta || examWordOnly) {
      /* a resit IS an exam and wears its colour; a title that only mentions one does not (P3-2) */
      if (isExam) {
        try {
          ev.setColor((typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.EXAM) ? SYSTEM_COLORS.EXAM : "11");
        } catch(e) {}
      }
      continue; // Do not mint study task
    }

    if (isExam || isStamped || createsWork) {
      var course = (typeof extractCourseTag === 'function')
        ? extractCourseTag(title)
        : ((typeof _extractCourseTag === 'function') ? _extractCourseTag(title) : 'General');
      /* a removed course's event (one the student wrote, or one left from before the removal) makes no task (Q55) */
      if (typeof isRemovedCourse === 'function' && (isRemovedCourse(course) || titleNamesRemovedCourse(title))) continue;

      // Canonical signature deduplication guard: prevent twin events from creating duplicate task records
      var canonicalSig = (typeof getCanonicalAcademicSignature === 'function')
        ? getCanonicalAcademicSignature(title, ev.getStartTime(), course)
        : null;
      if (canonicalSig) {
        if (seenSignatures[canonicalSig]) {
          continue; // Already ingested an authoritative task for this canonical event on this date
        }
        seenSignatures[canonicalSig] = true;
      }

      // Auto-ensure course group in prototype hierarchy
      if (course && course !== 'General' && typeof ensureCourseGroup === 'function') {
        try {
          var grp = ensureCourseGroup(course);
          if (grp && createdGroups.indexOf(course) === -1) createdGroups.push(course);
        } catch(ge) {}
      }

      var evId = ev.getId();
      var existingTask = (typeof getTaskRecord === 'function') ? getTaskRecord(evId) : null;

      if (!existingTask) {
        /* The two settings the app offers for exactly this -- "Exam prior" and
           "Assignment prior" -- used to be restated here as literals, so
           changing either one moved nothing on the path that creates the
           records. `resolvePriorHours` reads the same table
           `createTaskRecord` does. */
        var priorHours = (typeof resolvePriorHours === 'function')
          ? resolvePriorHours(isExam ? 'exam' : 'assignment', title)
          : (isExam ? 20.0 : 5.0);
        /* "u specify time" -- and this path was throwing it away. Add Item
           writes the estimate into the calendar title as `#12h`, and this
           passed `estHours: priorHours` unconditionally while
           createTaskRecord prefers a numeric estHours over the `#Nh` match,
           so the number the user typed lost to the prior every time. The
           typed estimate wins where there is one, and totalChunks is derived
           from whichever won so the two cannot disagree. */
        var typedMatch = title.match(/#(\d+(?:\.\d+)?)h/i);
        var estHours = (typedMatch && parseFloat(typedMatch[1]) > 0)
          ? parseFloat(typedMatch[1])
          : priorHours;
        var chunksCount = (typeof hoursToChunks === 'function')
          ? hoursToChunks(estHours)
          : Math.ceil(estHours * 60 / 50);
        var taskPayload = (typeof createTaskRecord === 'function')
          ? createTaskRecord({
              id: evId,
              title: title,
              course: course,
              kind: isExam ? 'exam' : 'assignment',
              dueAtMs: (!isExam && typeof canvasDeadlineMsOf === 'function') ? canvasDeadlineMsOf(ev) : ev.getStartTime().getTime(),
              url: (typeof deadlineUrlOf === 'function') ? deadlineUrlOf(ev) || undefined : undefined,
              estHours: estHours,
              totalChunks: chunksCount,
              source: 'calendar_scan'
            })
          : {
              id: evId,
              title: title,
              course: course,
              kind: isExam ? 'exam' : 'assignment',
              dueAtMs: (!isExam && typeof canvasDeadlineMsOf === 'function') ? canvasDeadlineMsOf(ev) : ev.getStartTime().getTime(),
              estHours: estHours,
              totalChunks: chunksCount,
              completedChunks: 0,
              completed: false,
              source: 'calendar_scan'
            };

        if (typeof upsertTaskRecord === 'function') {
          try {
            upsertTaskRecord(evId, taskPayload);
            ingestedCount++;
          } catch(te) {}
        }
      } else if (!existingTask.url && typeof deadlineUrlOf === 'function' && typeof upsertTaskRecord === 'function') {
        // a task made before Q106 learns its page on the next scan (nothing else about it changes)
        var pageUrl = deadlineUrlOf(ev);
        if (pageUrl) { try { upsertTaskRecord(evId, { url: pageUrl }); } catch (ue) {} }
      }

      // Ensure visual fidelity on calendar (Grape for exams)
      if (isExam && typeof SYSTEM_COLORS !== 'undefined' && SYSTEM_COLORS.EXAM) {
        try {
          if (ev.getColor() !== SYSTEM_COLORS.EXAM) {
            ev.setColor(SYSTEM_COLORS.EXAM);
          }
        } catch(ce) {}
      }
    }
  }

  return { ingested: ingestedCount, groups: createdGroups };
}

function getSystemHomeworkList() {
  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var assignments = [];
  var seenIds = {};

  // Auto-sync calendar exams & deadlines into TASK:<id> storage first
  if (typeof syncCalendarExamsAndTasks === "function") {
    try { syncCalendarExamsAndTasks(cal, 60); } catch(e) {}
  }

  // 1. Read from authoritative TASK:<id> storage (Stage 3+)
  if (typeof listOpenTaskRecords === "function") {
    try {
      var taskRecs = listOpenTaskRecords();
      taskRecs.forEach(function(tRec) {
        if (!tRec || !tRec.id || seenIds[tRec.id]) return;
        seenIds[tRec.id] = true;
        var ev = null;
        try { ev = cal.getEventById(tRec.id); } catch(e) {}
        var title = (ev ? ev.getTitle() : tRec.title) || "Task";
        var cleanTitle = title.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, "").replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT)\]\s*/i, "").replace(/^Exam\s*:\s*/i, "");
        var course = (typeof extractCourseTag === "function") ? extractCourseTag(title) : (tRec.course || "General");
        var estH = tRec.estHours || ((typeof chunksToHours === 'function')
          ? (tRec.totalChunks ? chunksToHours(tRec.totalChunks, tRec) : 3.0)
          : (tRec.totalChunks ? (tRec.totalChunks * 50 / 60) : 3.0));
        var compH = (typeof chunksToHours === 'function')
          ? chunksToHours(tRec.completedChunks || 0, tRec)
          : (tRec.completedChunks || 0) * (50 / 60);
        // the passport moved its date (a skipped sitting's work is due at the re-exam): the moved date, not the old event's
        var moved = tRec.passport && tRec.passport.movedDue === true && tRec.dueAtMs;
        var dueTime = moved ? new Date(tRec.dueAtMs) : ev ? ev.getStartTime() : (tRec.dueAtMs ? new Date(tRec.dueAtMs) : new Date(now.getTime() + 5 * 86400000));
        var daysLeft = Math.max(0, Math.round((dueTime.getTime() - now.getTime()) / 86400000));
        var dueFormatted = Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "EEE d/M HH:mm");
        /* The runway the app SHOWS has to be the runway the converter USES.
           These used to be three compiled literals — an exam floor of 14, an
           assignment floor of 7, and a flat 1.67 hours of pacing per day — so
           the list could state one number for an exam whose own estimate
           resolves to another and which the converter was giving a third
           (measured: 20 resolved, 14 shown, 7 used). `resolveExamRunwayDays` is
           the exam answer everywhere else, so an exam goes through it; an
           assignment keeps the converter's shape — its workload at the course's
           own chunk length, against the same floor — read from the same
           sources rather than re-typed. */
        var projRhythm = (typeof pomodoroRhythmFor === 'function')
          ? pomodoroRhythmFor(course)
          : { workMin: (typeof POMODORO_WORK_MIN !== "undefined") ? POMODORO_WORK_MIN : 50 };
        var projMaxDailyChunks = ((typeof EVENT_RULES !== "undefined" && EVENT_RULES.ASSIGNMENT && EVENT_RULES.ASSIGNMENT.maxDailyChunks) ? EVENT_RULES.ASSIGNMENT.maxDailyChunks : 2);
        var projDailyPacing = projMaxDailyChunks * (projRhythm.workMin / 60);
        var projMinRunway = ((typeof EVENT_RULES !== "undefined" && EVENT_RULES.ASSIGNMENT && EVENT_RULES.ASSIGNMENT.runwayDaysMin) ? EVENT_RULES.ASSIGNMENT.runwayDaysMin : 7);
        var workNeededDays = Math.ceil(estH / projDailyPacing);
        var runwayDays;
        if (tRec.kind === "exam" && typeof resolveExamRunwayDays === 'function') {
          var projPolicies = (typeof resolvePolicyForEvent === 'function')
            ? resolvePolicyForEvent(tRec.id, course, "exam", cleanTitle)
            : null;
          runwayDays = resolveExamRunwayDays(projPolicies, estH).days;
        } else {
          runwayDays = Math.max(projMinRunway, workNeededDays);
        }
        var runwayStartMs = dueTime.getTime() - (runwayDays * 86400000);
        var runwayPhase = (now.getTime() < runwayStartMs) ? "COLD" : (daysLeft <= 1 ? "DUE_SOON" : "ACTIVE");

        assignments.push({
          id: tRec.id,
          course: course,
          title: cleanTitle,
          totalHours: estH,
          completedHours: compH,
          // A number, not `toFixed(1)`. Every other consumer either displays it
          // or runs it through `Number()`, and the one that needs arithmetic —
          // the plan explainer's demand projection — was reading a string it
          // could not use, which is why every exam in the "will each exam get
          // space?" card answered "Not enough information". A measurement
          // belongs in a number.
          remainingHours: Math.round(Math.max(0, (estH - compH)) * 10) / 10,
          // Carried so `isExamTask` has a fact to read. `cleanTitle` above
          // strips the `[EXAM]` marker, so exam detection downstream depended on
          // the words "tenta"/"dugga" surviving the cleanup — an exam named
          // without one was invisible to the density count.
          kind: tRec.kind || null,
          /* The date as a number, for the same reason (2026-10-01): detectExamDensity and the explainer's exam card read
             dueAtMs, which this item never had, so "Why here?" said "No exams in the next 28 days" with five ahead. */
          dueAtMs: dueTime.getTime(),
          daysRemaining: daysLeft,
          dueDateFormatted: dueFormatted,
          runwayDays: runwayDays,
          runwayPhase: runwayPhase,
          disambiguationNote: "📅 Due: " + dueFormatted,
          consecutiveStuck: tRec.consecutiveStuck || 0,
          driftTier: tRec.driftTier || 0,
          driftLocked: tRec.driftLocked || false,
          overrideTokens: 0,
          handledningEventId: null,
          status: daysLeft <= 1 ? "AT_RISK" : "ON_TRACK",
          nextSessionFormatted: (runwayPhase === "COLD" ? "Pending runway start" : "Scheduled in study blocks")
        });
      });
    } catch(err) {
      Logger.log("[getSystemHomeworkList] error from task records: " + err);
    }
  }

  // 2. Read from legacy ASSIGNMENT:<id> storage
  if (typeof listOpenAssignmentRecords === "function") {
    try {
      var openRecs = listOpenAssignmentRecords();
      openRecs.forEach(function(rec) {
        if (!rec || !rec.eventId || seenIds[rec.eventId]) return;
        seenIds[rec.eventId] = true;
        var ev = null;
        try { ev = cal.getEventById(rec.eventId); } catch(e) {}
        var title = (ev ? ev.getTitle() : rec.title) || "Assignment";
        var cleanTitle = title.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, "").replace(/^\[DEADLINE\]\s*/i, "").replace(/^\[[^\]]+\]\s*/i, "");
        var course = (typeof extractCourseTag === "function") ? extractCourseTag(title) : (rec.course || "General");
        /* `rec.estHours` FIRST. This legacy-assignment projection read
           `rec.totalHours || rec.estimatedHours || 3.0`, and `totalHours` is a
           name nothing writes on an assignment record — the injector, the Add
           Item form and `upsertAssignmentRecord` all store `estHours`. Measured
           consequence: a 30h assignment created through the calendar was read
           here as the compiled **3.0**, an order of magnitude under its own
           estimate, so its `runwayPhase` and the hours the list showed belonged
           to a different assignment. The two older names are kept behind it so a
           record written by either still reads, and `estHours` is the one the
           rest of the codebase agrees on. */
        var estH = rec.estHours || rec.totalHours || rec.estimatedHours || 3.0;
        var compH = rec.completedHours || 0;
        var dueTime = ev ? ev.getStartTime() : (rec.dueAt ? new Date(rec.dueAt) : new Date(now.getTime() + 5 * 86400000));
        var daysLeft = Math.max(0, Math.round((dueTime.getTime() - now.getTime()) / 86400000));
        var dueFormatted = Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "EEE d/M HH:mm");
        /* Same shared-resolver treatment as the projection above: the number
           this list states must be the one the converter uses. */
        var legRhythm = (typeof pomodoroRhythmFor === 'function')
          ? pomodoroRhythmFor(course)
          : { workMin: (typeof POMODORO_WORK_MIN !== "undefined") ? POMODORO_WORK_MIN : 50 };
        var legMaxDailyChunks = ((typeof EVENT_RULES !== "undefined" && EVENT_RULES.ASSIGNMENT && EVENT_RULES.ASSIGNMENT.maxDailyChunks) ? EVENT_RULES.ASSIGNMENT.maxDailyChunks : 2);
        var legMinRunway = ((typeof EVENT_RULES !== "undefined" && EVENT_RULES.ASSIGNMENT && EVENT_RULES.ASSIGNMENT.runwayDaysMin) ? EVENT_RULES.ASSIGNMENT.runwayDaysMin : 7);
        var workNeededDays = Math.ceil(estH / (legMaxDailyChunks * (legRhythm.workMin / 60)));
        var resolvedRunway;
        if (rec.kind === "exam" && typeof resolveExamRunwayDays === 'function') {
          var legPolicies = (typeof resolvePolicyForEvent === 'function')
            ? resolvePolicyForEvent(rec.eventId || rec.id, course, "exam", cleanTitle)
            : null;
          resolvedRunway = resolveExamRunwayDays(legPolicies, estH).days;
        } else {
          resolvedRunway = Math.max(legMinRunway, workNeededDays);
        }
        var runwayDays = rec.runwayDays || resolvedRunway;
        var runwayStartMs = dueTime.getTime() - (runwayDays * 86400000);
        var runwayPhase = (now.getTime() < runwayStartMs) ? "COLD" : (daysLeft <= 1 ? "DUE_SOON" : "ACTIVE");

        assignments.push({
          id: rec.eventId,
          course: course,
          title: cleanTitle,
          totalHours: estH,
          completedHours: compH,
          remainingHours: Math.round(Math.max(0, (estH - compH)) * 10) / 10,
          kind: rec.kind || null,
          daysRemaining: daysLeft,
          dueDateFormatted: dueFormatted,
          runwayDays: runwayDays,
          runwayPhase: runwayPhase,
          disambiguationNote: "📅 Due: " + dueFormatted,
          consecutiveStuck: rec.consecutiveStuck || 0,
          driftTier: rec.driftTier || 0,
          driftLocked: rec.driftLocked || false,
          overrideTokens: rec.overrideTokens || 0,
          handledningEventId: rec.handledningEventId || null,
          status: rec.driftLocked ? "DRIFT_LOCKED" : (daysLeft <= 1 ? "AT_RISK" : "ON_TRACK"),
          nextSessionFormatted: rec.driftLocked ? "Paused by Drift Sentinel" : (runwayPhase === "COLD" ? "Pending runway start" : "Scheduled in study blocks")
        });
      });
    } catch(err) {
      Logger.log("[getSystemHomeworkList] error from records: " + err);
    }
  }

  // 3. Fallback direct calendar scan
  try {
    var horizonEnd = new Date(now.getTime() + 30 * 86400000);
    var calEvents = cal.getEvents(now, horizonEnd).filter(function(e) {
      if (e.isAllDayEvent()) return false;
      var t = e.getTitle() || "";
      if (/^🎯|\[STUDY\]|\bDeep Work\b/i.test(t)) return false;
      /* The exam half is the one predicate. The deadline/assignment half is
         this sweep's own question -- "is this work at all?" -- and stays. */
      /* One question, one answer (P3-2): this sweep's own word list said "deadline" and "uppgift", so
         "FINAL DEADLINE: Antagning.se" was homework and a review lecture was an exam. */
      return titleCreatesWork(t);
    });

    calEvents.forEach(function(ev) {
      var id = ev.getId();
      if (seenIds[id]) return;
      seenIds[id] = true;
      var rawTitle = ev.getTitle();
      /* Was an id test plus a private copy of the regex -- one of the two
         that had drifted SHORT (no `omtent(?:a)?`, `final exam`,
         `midterm`). isExamTitle carries the union as its fallback, so this
         site gains that coverage rather than losing any. */
      var isEx = isExamTitle(rawTitle);
      var course = (typeof extractCourseTag === "function") ? extractCourseTag(rawTitle) : "General";
      var hMatch = rawTitle.match(/#(\d+(?:\.\d+)?)h/i);
      var estH = hMatch ? parseFloat(hMatch[1]) : (isEx ? 20.0 : 3.0);
      var cleanTitle = rawTitle.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, "")
                               .replace(/^Exam\s*:\s*/i, "")
                               .replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT)\]\s*/i, "")
                               .replace(/#[\w\.-]+/g, "")
                               .trim();
      var dueTime = ev.getStartTime();
      var daysLeft = Math.max(0, Math.round((dueTime.getTime() - now.getTime()) / 86400000));
      var dueFormatted = Utilities.formatDate(dueTime, Session.getScriptTimeZone(), "EEE d/M HH:mm");

      assignments.push({
        id: id,
        course: course,
        title: cleanTitle,
        totalHours: estH,
        completedHours: 0,
        remainingHours: Math.round(estH * 10) / 10,
        // `isEx` was computed two lines up and then dropped, so a calendar exam
        // reached the planner as an ordinary task. The density count is the
        // thing that decides whether a wave is happening; it cannot count exams
        // it cannot recognise.
        kind: isEx ? 'exam' : null,
        daysRemaining: daysLeft,
        dueDateFormatted: dueFormatted,
        status: daysLeft <= 1 ? "AT_RISK" : "ON_TRACK",
        nextSessionFormatted: "Scheduled in free whitespace"
      });
    });
  } catch(err) {
    Logger.log("[getSystemHomeworkList] error from calendar: " + err);
  }

  return assignments.filter(function(a) {
    return a && !/^🎯|\[STUDY\]|\bDeep Work\b/i.test(a.title) && !/^🎯|\[STUDY\]|\bDeep Work\b/i.test(a.course);
  });
}

/**
 * Why this block is where it is, read from the record the placement wrote.
 *
 * The log used to answer this question with three constants chosen by the
 * event's title. One of them said "Anchored 10m post-lecture" — the 10 was a
 * literal, and the decompression buffer the engine actually used is 10, 15 or
 * 30 minutes depending on how long the teaching block ran, so the sentence was
 * wrong for most blocks and right for some by coincidence. Another claimed a
 * "high-cognitive-energy" slot and an "upcoming assignment deadline", neither of
 * which anything measured or checked. They read as findings, which is what makes
 * them worse than saying nothing: this screen exists to be the account of what
 * the planner did.
 *
 * The record holds the truth and always did — the placement account says what
 * the block is for, and the decisions say how it got its shape. When there is no
 * record, the entry says the reason was never recorded rather than being handed
 * a sentence that describes nothing.
 */
function _recordedBlockReason(ev, byEventId) {
  var rec = (byEventId && byEventId[ev.getId()]) || null;
  if (!rec) {
    try {
      rec = (typeof getSessionRecordByEventId === 'function')
        ? getSessionRecordByEventId(ev.getId())
        : ((typeof getSessionRecord === 'function') ? getSessionRecord(ev.getId()) : null);
    } catch (eRec) { rec = null; }
  }
  if (!rec) return "This block was placed before the app started recording why.";

  var parts = [];
  if (typeof describePlacement === 'function') {
    var p = describePlacement(rec.placement);
    if (p) parts.push(p);
  }
  if (typeof describeBlockDecisions === 'function') {
    describeBlockDecisions(rec.decisions).forEach(function (d) {
      parts.push(d.label + ': ' + d.text);
    });
  }
  if (!parts.length) return "This block was placed before the app started recording why.";
  return parts.join(' ');
}

function getSystemDecisionLog() {
  var props = PropertiesService.getScriptProperties();
  var isSim = (typeof Clock !== "undefined" && Clock.isSimulation());
  var logKey = isSim ? "DECISION_LOG_SIM" : "DECISION_LOG";
  var stored = [];
  try {
    stored = JSON.parse(props.getProperty(logKey) || "[]");
  } catch(e) {}

  var cal = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== "undefined") ? Clock.now() : new Date();
  var horizon = new Date(now.getTime() + 48 * 3600000);

  var liveDecisions = [];
  try {
    var evs = cal.getEvents(now, horizon).filter(function(e) { return !e.isAllDayEvent(); });
    /* Once for the whole scan: records are filed under two different key shapes
       and the generated ones are not filed under their event id. */
    var sessByEventId = (typeof getSessionIndexByEventId === 'function') ? getSessionIndexByEventId() : {};
    evs.forEach(function(ev) {
      var t = ev.getTitle() || "";
      var timeStr = Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), "EEE HH:mm");
      var action = null;
      if (/📖\s*Pre-Read/i.test(t)) action = "PREREAD";
      else if (/🔁\s*Review/i.test(t)) action = "REVIEW";
      else if (/🎯\s*Deep Work/i.test(t)) action = "DEEP_WORK";
      if (!action) return;
      liveDecisions.push({
        timestamp: ev.getStartTime().toISOString(),
        action: action,
        target: t + " (" + timeStr + ")",
        status: "SCHEDULED",
        reason: _recordedBlockReason(ev, sessByEventId)
      });
    });

    if (typeof getLecturesList === "function") {
      var lecs = getLecturesList(3);
      lecs.forEach(function(l) {
        if (l.skipPreread) {
          liveDecisions.push({
            timestamp: new Date(l.startMs).toISOString(),
            action: "SKIP_PREREAD",
            target: l.title + " (" + l.timeFormatted + ")",
            status: "SKIPPED",
            reason: "Pre-Read skipped due to explicit user #skip-preread override tag."
          });
        }
      });
    }
  } catch(err) {
    Logger.log("[getSystemDecisionLog] error inspecting live: " + err);
  }

  var combined = stored.concat(liveDecisions);
  var seen = {};
  var result = [];
  combined.forEach(function(d) {
    var k = (d.target || "") + "_" + (d.action || "") + "_" + (d.status || "");
    if (!seen[k]) {
      seen[k] = true;
      result.push(d);
    }
  });

  return result.slice(0, 30);
}

function recordEngineDecision(action, target, reason, status) {
  var props = PropertiesService.getScriptProperties();
  var isSim = (typeof Clock !== "undefined" && Clock.isSimulation());
  var logKey = isSim ? "DECISION_LOG_SIM" : "DECISION_LOG";
  var logs = [];
  try {
    logs = JSON.parse(props.getProperty(logKey) || "[]");
  } catch(e) {}
  /* CAPPED BY BYTES, NOT BY COUNT (P2-4g). This kept 35 entries, but realistic UNPLACEABLE entries are ~330 bytes, so the
     27th pushed the property past its 9 KB limit; from then on every call threw and both callers swallow the error, so
     the log silently stopped recording the "could not place X" warnings a student most needs. Now: one oversized field is
     trimmed, and the oldest entries are dropped until the whole log fits in 8 KB, so this write can never fail. */
  var clip = function (v, n) { v = String(v == null ? "" : v); return v.length > n ? v.slice(0, n - 1) + "…" : v; };
  logs.unshift({
    timestamp: new Date().toISOString(),
    action: clip(action, 64),
    target: clip(target, 300),
    reason: clip(reason, 2000),
    status: clip(status || "OK", 32)
  });
  if (logs.length > 35) logs = logs.slice(0, 35);
  var DECISION_LOG_MAX_BYTES = 8192;
  var logJson = JSON.stringify(logs);
  while (logs.length > 1 && Utilities.newBlob(logJson).getBytes().length > DECISION_LOG_MAX_BYTES) {
    logs.pop();
    logJson = JSON.stringify(logs);
  }
  props.setProperty(logKey, logJson);
}

function handleGetSystemSettings() {
  var props = PropertiesService.getScriptProperties();
  var policies = {};
  try {
    var rawPol = props.getProperty("SYSTEM_POLICIES");
    if (rawPol) policies = JSON.parse(rawPol);
  } catch(e) {}

  var registry = {};
  try {
    var rawReg = props.getProperty("COURSE_REGISTRY");
    if (rawReg) registry = JSON.parse(rawReg);
  } catch(e) {}

  var allFeeds = (typeof getAllTimeEditFeeds === "function") ? getAllTimeEditFeeds() : (typeof TIMEEDIT_FEEDS !== "undefined" ? TIMEEDIT_FEEDS : {});
  var canvasUrl = props.getProperty("CANVAS_FEED_URL") || null;

  var courseMap = {};
  for (var tag in allFeeds) {
    courseMap[tag] = {
      name: tag,
      code: tag,
      timeeditUrl: allFeeds[tag],
      canvasUrl: canvasUrl,
      timeEditActive: !!allFeeds[tag],
      canvasActive: !!(canvasUrl && canvasImportOn()),
      overridesSummary: null
    };
  }
  for (var cCode in registry) {
    var entry = registry[cCode];
    courseMap[cCode] = {
      name: entry.name || cCode,
      code: cCode,
      timeeditUrl: entry.timeeditUrl || (allFeeds[cCode] || null),
      canvasUrl: entry.canvasUrl || canvasUrl,
      timeEditActive: !!(entry.timeeditUrl || allFeeds[cCode]),
      canvasActive: !!((entry.canvasUrl || canvasUrl) && canvasImportOn()),
      overridesSummary: (entry.defaults && entry.defaults.prereadMins) ? (entry.defaults.prereadMins + "m preread") : null
    };
  }

  var courseList = [];
  for (var k in courseMap) {
    courseList.push(courseMap[k]);
  }

  // The settings screen is generated from this, not from a hand-written copy in
  // the webapp. Without it the screen has nothing to render and says so, rather
  // than showing a stale duplicate that would silently omit newer knobs.
  // Named `registryView` and not `registry`: the latter is already taken above
  // by COURSE_REGISTRY, and `var` would have shared one binding between them.
  var registryView = null;
  if (typeof buildParamRegistryView === "function") {
    var effectivePolicies = null;
    try { effectivePolicies = (typeof getSystemPolicies === "function") ? getSystemPolicies() : null; } catch (e2) {}
    try { registryView = buildParamRegistryView(policies, effectivePolicies); } catch (e3) { registryView = null; }
  }

  // The knobs a course or group may override, for the same reason as the
  // registry above: the container editor used to be driven by a hand-written
  // table in the webapp, and two of these — how many chunks a day a course
  // asks for — were written onto every course container by the storage layer
  // while no screen offered a control for them.
  var containerView = null;
  if (typeof buildContainerFieldView === "function") {
    try { containerView = buildContainerFieldView({}); } catch (e4) { containerView = null; }
  }

  return {
    status: "success",
    policies: policies,
    registry: registryView,
    containerFields: containerView,
    courses: courseList,
    timestamp: new Date().toISOString()
  };
}

/* Under the script lock (F-40): SYSTEM_POLICIES is read, modified and written back whole, so an unlocked write loses a concurrent
   one. Busy => nothing is written and the reply says so. Nothing inside takes the lock itself, so the whole function is
   locked. Body: _handleSaveSystemSettingsUnlocked. */
function handleSaveSystemSettings(params) {
  if (typeof _runLocked !== 'function') return _handleSaveSystemSettingsUnlocked(params);
  return _runLocked(15000, function () { return _handleSaveSystemSettingsUnlocked(params); }, function () {
    return { status: 'busy', busy: true, error: 'Another operation is running, so nothing was saved. Try again in a moment.',
      message: 'Another operation is running, so nothing was saved. Try again in a moment.' };
  });
}

function _handleSaveSystemSettingsUnlocked(params) {
  if (!params || typeof params.policies !== "object") {
    return { status: "error", message: "policies object is required" };
  }
  // Derive the accepted names from the registry rather than restating them.
  // The literal list that used to live here was a sixth copy of the parameter
  // table; a knob added to the registry but forgotten here was silently
  // undroppable, and one removed there became a value nothing read.
  var allowedKeys = (typeof GLOBAL_POLICY_SCHEMA_KEYS !== "undefined" && GLOBAL_POLICY_SCHEMA_KEYS)
    ? GLOBAL_POLICY_SCHEMA_KEYS
    : (typeof PARAM_REGISTRY !== "undefined" && PARAM_REGISTRY
        ? PARAM_REGISTRY.filter(function (s) { return !!s.store; }).map(function (s) { return s.store; })
        : []);

  // Read the stored bag BEFORE validating, not after. A boundary setting is not
  // legal or illegal on its own — whether it is allowed depends on the sleep
  // window, which is a different row. Passing the running projection lets the
  // validator judge each write against the settings it will actually sit beside,
  // so "day starts at 05:00" is refused with a reason the user can act on
  // instead of being stored and then quietly overruled by the planner.
  var props = PropertiesService.getScriptProperties();
  var existing = {};
  try {
    var rawExisting = props.getProperty("SYSTEM_POLICIES");
    if (rawExisting) existing = JSON.parse(rawExisting);
  } catch (e) { existing = {}; }

  var clean = {};
  var rejected = [];
  var unknown = [];
  for (var k in params.policies) {
    if (!Object.prototype.hasOwnProperty.call(params.policies, k)) continue;
    if (allowedKeys.indexOf(k) === -1) { unknown.push(k); continue; }

    // What the bag will look like if this write lands. Later keys in the same
    // request are therefore checked against earlier ones, which is the order
    // they are actually applied in.
    var projected = {};
    for (var ek in existing) {
      if (Object.prototype.hasOwnProperty.call(existing, ek)) projected[ek] = existing[ek];
    }
    for (var ck2 in clean) {
      if (Object.prototype.hasOwnProperty.call(clean, ck2)) projected[ck2] = clean[ck2];
    }

    // One validator, owned by the module that owns the registry. Guarded on
    // typeof for the same reason every other cross-file call here is — but the
    // guard now degrades to "no registry, no opinion" rather than to a
    // validator that silently accepts everything.
    var verdict = (typeof validatePolicyWrite === "function")
      ? validatePolicyWrite(k, params.policies[k], projected)
      : { ok: true, spec: null, reason: null, value: params.policies[k] };

    if (!verdict.ok) {
      rejected.push({ key: k, value: params.policies[k], reason: verdict.reason });
      continue;
    }
    // Store what the validator returned, not what was sent. For a bool that is
    // a real boolean; for a clock it is the canonical zero-padded 'HH:MM' the
    // validator range-checked. Writing `params.policies[k]` back threw away the
    // only normalisation this path has, so the stored form was whatever the
    // browser happened to submit.
    clean[k] = verdict.value;
  }

  if (rejected.length > 0) {
    return {
      status: "error",
      message: rejected.map(function (r) { return r.reason; }).join(' '),
      rejected: rejected,
      saved: false
    };
  }

  // Merge rather than replace: a partial write from one section of the settings
  // screen must not wipe the sections it did not render. `existing` was already
  // read above, because the boundary validator needs it to judge each write.
  for (var ck in clean) {
    if (Object.prototype.hasOwnProperty.call(clean, ck)) existing[ck] = clean[ck];
  }

  // Merging means a value can never go back to its default by omission, so
  // "reset to default" has to be sayable explicitly.
  var reset = params.reset;
  var resetKeys = [];
  if (reset && reset.length) {
    for (var ri = 0; ri < reset.length; ri++) {
      var rk = reset[ri];
      if (allowedKeys.indexOf(rk) === -1) continue;
      if (Object.prototype.hasOwnProperty.call(existing, rk)) { delete existing[rk]; resetKeys.push(rk); }
    }
  }

  // ── The two times that only mean something together ──────────────────────
  // Every check above judges one key. A sleep window is a relationship between
  // two of them, so nothing here could see that 08:00–07:20 is not a window —
  // and the engine, which reads a start past its end as a wrap over midnight,
  // would have acted on it as though it were. Asked after the merge and after
  // the resets, so it judges the values that are actually about to be written
  // rather than the ones this particular screen happened to send.
  var windowVerdict = (typeof validateSleepWindow === 'function')
    ? validateSleepWindow(existing)
    : { ok: true, reason: null };
  if (!windowVerdict.ok) {
    return { status: "error", message: windowVerdict.reason, saved: false };
  }

  props.setProperty("SYSTEM_POLICIES", JSON.stringify(existing));
  if (typeof invalidatePolicyCache === "function") {
    invalidatePolicyCache();
  }
  return {
    status: "success",
    message: "System settings saved.",
    savedKeys: Object.keys(clean),
    resetKeys: resetKeys,
    ignoredKeys: unknown
  };
}

/**
 * get_catch_up -- what is owed, per course, in the order the planner repays it.
 *
 * The header used to show a catch-up number the browser made up: a local
 * counter that started at 90 minutes on a fresh device and moved only when the
 * user pressed +45 / -45. The owed minutes live in the session map and
 * `debtPriorityEntries` already sums them by course and kind and orders them the
 * way the planner repays them, so this is that answer and nothing else. A pure
 * read (COCKPIT_PURE_READS).
 */
function handleGetCatchUp() {
  if (typeof debtPriorityEntries !== "function") {
    return { status: "error", message: "The catch-up ledger is not available in this build.", courses: [], totalMin: 0 };
  }
  var entries = debtPriorityEntries() || [];
  var total = 0, quiet = 0;
  var courses = entries.map(function (e) {
    total += e.totalMin || 0;
    quiet += e.quietMin || 0;
    return { course: e.course, minutes: Math.round(e.totalMin || 0), quietMin: Math.round(e.quietMin || 0), kinds: e.kinds || {}, rank: e.rank, items: e.items || [] };
  });
  // quietMin: skipped lectures, owed and listed but never pressed on the student (the app's banners leave it out)
  return { status: "success", courses: courses, totalMin: Math.round(total), quietMin: Math.round(quiet) };
}

/**
 * mark_lecture -- "I missed this lecture" / "I was there after all".
 *
 * A missed lecture is owed as review time, and the generator already records
 * that owing under `LECTURE_DEBT:<eventId>` when it decides a lecture was
 * missed (a clash, a day off, a personal event on top of it). The app's own
 * attended / missed buttons wrote nothing: they changed a label on screen and a
 * local counter, and both were gone on the next load. This writes the same
 * record the generator writes, under the same key, so the debt scan, the
 * catch-up placer and the ledger all see it, and a second tap is a no-op.
 *
 * `attended` takes back only what this action wrote (`markedInApp`). A record
 * the generator wrote from a clash is left alone and reported: undoing it here
 * would silently contradict the clash answer, which has its own screen.
 *
 * `skipped` is the same record written ahead of time with skipped + quiet (see the branch below).
 *
 * params: { eventId, status: 'missed'|'skipped'|'attended', course, title, minutes }
 */
function handleMarkLecture(params) {
  params = params || {};
  var eventId = String(params.eventId || "").trim();
  var status = String(params.status || "").toLowerCase();
  if (!eventId) return { status: "error", message: "Which lecture? eventId is required." };
  if (status !== "missed" && status !== "attended" && status !== "skipped") {
    return { status: "error", message: "status must be missed, skipped or attended." };
  }
  if (typeof getSessionRecord !== "function" || typeof upsertSessionRecord !== "function") {
    return { status: "error", message: "Session storage is unavailable." };
  }
  var key = "LECTURE_DEBT:" + eventId;
  return _runLocked(15000, function () {
    var existing = getSessionRecord(key);
    /* SKIPPED: chosen ahead of time (skippedLectureIdSet, assignment_state.js). The slot becomes free study time,
       the pre-read and review go on the next plan, and the lecture's length is owed quietly: listed, never chased. */
    if (status === "skipped") {
      if (existing && existing.skipped) {
        return { status: "success", changed: false, owedMin: existing.debtMinutes || 0, message: "Already skipped." };
      }
      if (existing && !existing.markedInApp) {
        return { status: "success", changed: false, kept: true, owedMin: existing.debtMinutes || 0,
          message: "This lecture is already owed from a clash. Change the clash answer instead." };
      }
      var sMin = parseInt(params.minutes, 10);
      if (isNaN(sMin) || sMin < 5 || sMin > 300) {
        return { status: "error", message: "minutes must be the lecture length, between 5 and 300." };
      }
      var sCourse = String(params.course || "").trim() || "General";
      var sTitle = String(params.title || "").trim() || "lecture";
      recordScheduleDebt(sCourse, sMin, "Skipped lecture (" + sTitle + ")", key);
      upsertSessionRecord(key, { markedInApp: true, lectureEventId: eventId, skipped: true, quiet: true });
      if (typeof lectureModeFor === "function" && lectureModeFor(sCourse) === "self") {
        PropertiesService.getScriptProperties().deleteProperty("LECATT:" + eventId);
        return { status: "success", changed: true, owedMin: 0, message: "Skipping it: the time is free for other study. " + sCourse + " is self-taught, so nothing is owed." };
      }
      return { status: "success", changed: true, owedMin: sMin,
        message: "Skipping it: the time is free for other study, and " + sMin + " min is noted for " + sCourse + " without reminders." };
    }
    if (status === "missed" && typeof lectureModeFor === "function" && lectureModeFor(String(params.course || "").trim()) === "self") {
      /* A self-taught course owes nothing for a lecture not gone to; this also takes back a "going" tap. */
      var hadAtt = !!(typeof isLectureAttended === "function" && isLectureAttended(eventId));
      if (hadAtt) PropertiesService.getScriptProperties().deleteProperty("LECATT:" + eventId);
      return { status: "success", changed: hadAtt, owedMin: 0, message: "Self-taught course: nothing is owed for a lecture you did not go to." };
    }
    if (status === "missed") {
      /* "Book time for it" on a skipped lecture's quiet catch-up: it stays skipped (the slot stays free, no pre-read
         or review) and the planner now books its catch-up like any missed lecture's. */
      if (existing && existing.skipped && existing.booked !== true) {
        upsertSessionRecord(key, { booked: true });
        return { status: "success", changed: true, owedMin: existing.debtMinutes || 0,
          message: (existing.debtMinutes || 0) + " min of catch-up will be booked for " + (existing.course || "it") + "." };
      }
      if (existing) {
        return { status: "success", changed: false, owedMin: existing.debtMinutes || 0,
          message: "Already counted as missed; " + (existing.debtMinutes || 0) + " min is listed in Catch-up." };
      }
      var minutes = parseInt(params.minutes, 10);
      if (isNaN(minutes) || minutes < 5 || minutes > 300) {
        return { status: "error", message: "minutes must be the lecture length, between 5 and 300." };
      }
      var course = String(params.course || "").trim() || "General";
      var title = String(params.title || "").trim() || "lecture";
      recordScheduleDebt(course, minutes, "Missed lecture (" + title + ")", key);
      upsertSessionRecord(key, { markedInApp: true, lectureEventId: eventId });
      return { status: "success", changed: true, owedMin: minutes,
        message: minutes + " min noted for " + course + " in Catch-up; nothing is booked unless you press Book time there." };
    }
    /* ONE TAP IN A SELF-TAUGHT COURSE: "I'm going to this one" marks that lecture attended (LECATT:<event id>); it is an
       attend lecture from then on (pre-read, review, rank, debt). A second tap changes nothing. */
    var selfTap = false;
    var aCourse = String(params.course || "").trim();
    if (aCourse && typeof lectureModeFor === "function" && lectureModeFor(aCourse) === "self" && !isLectureAttended(eventId)) {
      PropertiesService.getScriptProperties().setProperty("LECATT:" + eventId, JSON.stringify({ course: aCourse, at: new Date().toISOString() }));
      selfTap = true;
    }
    if (!existing) {
      if (selfTap) return { status: "success", changed: true, message: "Marked attended: its pre-read and review are planned like any class you go to." };
      return { status: "success", changed: false, message: (aCourse && lectureModeFor(aCourse) === "self") ? "Already marked attended." : "Nothing was owed for this lecture." };
    }
    if (!existing.markedInApp) {
      return { status: "success", changed: false, kept: true, owedMin: existing.debtMinutes || 0,
        message: "This catch-up came from a lecture clash. Change the clash answer instead." };
    }
    removeSessionRecord(key);
    return { status: "success", changed: true, owedMin: 0, message: existing.skipped
      ? "Not skipping it any more; its pre-read and review come back on the next plan."
      : "Marked attended; its catch-up is removed." };
  });
}

/**
 * Event types are user data, not code. These two handlers are the whole
 * editing surface: list the table (shipped seeds overlaid with the user's
 * stored definitions) and write one back.
 */
function handleGetEventTypes() {
  if (typeof getEventTypes !== "function") {
    return { status: "error", message: "Event type registry is not available." };
  }
  var types = getEventTypes();
  var shippedIds = (typeof DEFAULT_EVENT_TYPE_IDS !== "undefined") ? DEFAULT_EVENT_TYPE_IDS : {};

  // The rules a type may declare, with their groups. This used to hand back all
  // 34 global knobs, which offered a lecture the ability to set the sleep
  // window — an editor whose options are mostly meaningless teaches the user
  // that the screen is noise. The vocabulary is declared once, in rules.js.
  var ruleFields = (typeof EVENT_TYPE_RULE_FIELDS !== "undefined") ? EVENT_TYPE_RULE_FIELDS : [];
  var ruleGroups = (typeof EVENT_TYPE_RULE_GROUPS !== "undefined") ? EVENT_TYPE_RULE_GROUPS : [];
  var flagFields = (typeof EVENT_TYPE_FLAGS !== "undefined") ? EVENT_TYPE_FLAGS : [];

  var declaredKeys = [];
  for (var r = 0; r < ruleFields.length; r++) declaredKeys.push(ruleFields[r].key);
  for (var g = 0; g < flagFields.length; g++) declaredKeys.push(flagFields[g].key);

  var list = types.list.map(function (t) {
    // A compiled type carries its rules spread flat on itself, not in a `rules`
    // sub-object — so reading `t.rules` returned {} for every type, and the
    // editor would have opened showing "no pre-read, no review" on a lecture
    // that has both. Project the declared vocabulary off the flat object
    // instead of guessing at a shape.
    var declared = {};
    for (var d = 0; d < declaredKeys.length; d++) {
      if (t[declaredKeys[d]] !== undefined) declared[declaredKeys[d]] = t[declaredKeys[d]];
    }
    // Keywords two types both claim, reported per type so a shadowed type says
    // so the moment the editor opens it — the user should not have to save
    // again to be told their type is matching nothing.
    var mine = [];
    if (typeof findKeywordConflicts === 'function') {
      var found = findKeywordConflicts(t.id, t.keywords || [], t.order);
      for (var c = 0; c < found.length; c++) if (!found[c].mineWins) mine.push(found[c]);
    }
    return {
      id: t.id,
      name: t.name,
      order: t.order,
      keywords: t.keywords || [],
      patterns: t.patterns ? t.patterns.map(function (re) { return re.source || String(re); }) : [],
      rules: declared,
      // Only the ones this type loses. A conflict it already wins is not a
      // problem for this type — it is a problem for the other one, and that
      // type reports it on its own row.
      shadowedBy: mine,
      // The order that would settle all of them, so the UI can offer a fix
      // without the user choosing a precedence number they have no reason to
      // have an opinion about.
      suggestedOrder: (mine.length && typeof suggestedWinningOrder === 'function')
        ? suggestedWinningOrder(mine) : null,
      // So the UI can say "starter" vs "yours". The reset this once promised in
      // a comment is `removedTypes` below -- a removed type is not in this list
      // at all, so it could never have been offered from here.
      isShipped: !!shippedIds[t.id]
    };
  });

  return {
    status: "success",
    eventTypes: list,
    // The satellite kinds, for the same reason the group refusal table
    // travels with the registry (rules.js) and the event-type vocabulary
    // travels here: so the client keeps no second copy of it. It kept one
    // anyway, and decided with it -- `resolveBlockType` answered "review"
    // for any kind that was not "preread", so a third row in
    // SATELLITE_KINDS would have opened Review's fields on a block the
    // server had classified correctly. Declared in module2_generator.js;
    // the guard is the one the four reads above use.
    /* `allSatelliteKinds()`, not the built-in table: a declared kind that the
       engine places and the screen has never heard of is the same defect this
       line was added to fix, arriving from the other end. PROJECTED to the
       fields a transport can carry and the screen actually reads -- the table
       rows hold functions and regexes, which do not survive the trip, so
       publishing the rows themselves would hand the screen `undefined`. */
    satelliteKinds: publishSatelliteKinds(),
    /* The rows as the student wrote them, so the editor can populate its fields
       from a stored declaration instead of re-deriving them from a label. */
    declaredSatellites: (typeof declaredSatelliteRows === "function")
      ? declaredSatelliteRows() : [],
    ruleFields: ruleFields,
    ruleGroups: ruleGroups,
    flagFields: flagFields,
    // What an unrecognised item becomes. This is a setting, so the UI shows the
    // current choice and can change it — the user's "treat it like just another
    // item" is a decision the app makes, not one a developer makes in source.
    defaultTypeId: (typeof getUnclassifiedEventTypeId === "function") ? getUnclassifiedEventTypeId() : null,
    // HOW that id was arrived at, and whether the user's own choice survived.
    // `defaultTypeFallback` used to sit here carrying the literal
    // UNCLASSIFIED_EVENT_TYPE_FALLBACK — a field named as though it reported a
    // fallback, holding a constant, and read by nothing anywhere. A reader would
    // reasonably have concluded it said whether the id above was a fallback. It
    // does not, so it is replaced rather than reworded: `source` is the honest
    // answer to the question that name promised, and the screen needs it to say
    // WHY an inherited type is in effect instead of presenting it as a choice.
    defaultTypePolicy: (typeof unclassifiedPolicyReport === "function")
      ? unclassifiedPolicyReport()
      : { effectiveId: null, effectiveName: null, chosenId: null, chosenName: null, starterId: null, source: 'unknown' },
    // The types the user removed. A tombstone takes a type out of `eventTypes`
    // above, so without this the screen cannot tell the difference between a
    // type that was never there and one it hid, and there is no way back from
    // the app. `save_event_type {id, removed:false}` clears it and the whole
    // definition returns -- the tombstone never erased it.
    removedTypes: (typeof getRemovedEventTypes === "function") ? getRemovedEventTypes() : [],
    timestamp: new Date().toISOString()
  };
}

/**
 * Declare a satellite: `satellites: [...]` as data.
 *
 * A satellite is study time the planner puts beside a lecture — a pre-read
 * before it, a review after it. The two shipped kinds are rows in
 * `SATELLITE_KINDS`; this is how a student adds a third without a deploy. The
 * declared row is pure data: a name, how to recognise it in a title, and which
 * built-in it BEHAVES like. Direction, anchor, gap rule and task list all come
 * from that template, so nothing in the chain learns a new branch.
 *
 * Returns the resolved list AND the published projection, so the screen updates
 * in one round trip instead of re-reading a vocabulary it just changed.
 */
function handleSaveDeclaredSatellite(params) {
  if (typeof upsertDeclaredSatellite !== "function") {
    return { status: "error", message: "Satellite declarations are not available in this build." };
  }
  params = params || {};
  var res = upsertDeclaredSatellite(params.satellite || params);
  if (!res.ok) return { status: "error", message: res.message };
  return {
    status: "success",
    kind: res.kind,
    message: "Satellite saved.",
    satellites: declaredSatelliteRows(),
    satelliteKinds: publishSatelliteKinds()
  };
}

function handleDeleteDeclaredSatellite(params) {
  if (typeof removeDeclaredSatellite !== "function") {
    return { status: "error", message: "Satellite declarations are not available in this build." };
  }
  params = params || {};
  var res = removeDeclaredSatellite(params.kind);
  if (!res.ok) return { status: "error", message: res.message };
  return {
    status: "success",
    message: "Satellite removed.",
    satellites: res.rows,
    satelliteKinds: publishSatelliteKinds()
  };
}

/** The published vocabulary: the fields a transport can carry and the screen
 *  reads. Shared by `get_event_types` and the two writes above, so the reply a
 *  save returns has the same shape as the one the screen cached. */
function publishSatelliteKinds() {
  if (typeof allSatelliteKinds !== "function") return [];
  return allSatelliteKinds().map(function (r) {
    return { kind: r.kind, label: r.label, behavesLike: r.behavesLike || r.kind,
             direction: r.direction, declared: r.declared === true,
             count: r.count || 1,
             /* The ceiling travels with the vocabulary so the editor offers
                exactly what the engine will accept, instead of a second copy
                of the same opinion living in the screen. */
             maxCopies: (typeof _satelliteMaxCopies === 'function') ? _satelliteMaxCopies() : 1 };
  });
}

function handleSaveEventType(params) {
  if (typeof saveEventType !== "function") {
    return { status: "error", message: "Event type registry is not available." };
  }
  if (!params || !params.id) {
    return { status: "error", message: "An event type id is required." };
  }
  var id = String(params.id).trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (!id) return { status: "error", message: "That id has no usable characters." };

  var def = {};
  if (params.name !== undefined) def.name = String(params.name);
  if (params.order !== undefined) {
    var ord = parseInt(params.order, 10);
    if (isNaN(ord)) return { status: "error", message: "Order must be a number." };
    def.order = ord;
  }
  if (params.keywords !== undefined) {
    if (!Array.isArray(params.keywords)) return { status: "error", message: "Keywords must be a list." };
    // Words only: a keyword containing regex syntax would either throw when
    // compiled or silently match something the user did not ask for.
    def.keywords = params.keywords
      .map(function (k) { return String(k).trim().toLowerCase(); })
      .filter(function (k) { return k.length > 0; });
  }
  if (params.rules !== undefined) {
    if (typeof params.rules !== 'object' || params.rules === null) {
      return { status: "error", message: "Rules must be an object." };
    }
    def.rules = params.rules;
  }
  if (params.removed !== undefined) def.removed = !!params.removed;
  /* The list of rules to REMOVE. Forwarded as a list rather than folded into
     `rules` because the two mean different things at the merge: a key in
     `rules` is a value to write, and a key here is a value to have none of.
     Originals only — the registry judges each name against its own vocabulary,
     so the shape is checked here and the meaning there, exactly as for `rules`. */
  if (params.reset !== undefined) {
    if (!Array.isArray(params.reset)) {
      return { status: "error", message: "Reset must be a list of rule names." };
    }
    def.reset = params.reset;
  }

  var res = saveEventType(id, def);
  if (!res || res.status !== 'success') {
    return res || { status: "error", message: "Could not save the event type." };
  }

  // Setting which type unknown items become travels with the same save, because
  // it is only meaningful in terms of a type that exists — and it is validated
  // against the live table at the moment of the write.
  var defaultTypeId = null;
  if (params.setAsDefault === true) {
    if (typeof setUnclassifiedEventTypeId !== "function") {
      return { status: "error", message: "The default event type could not be set: the registry is unavailable." };
    }
    defaultTypeId = setUnclassifiedEventTypeId(id);
    if (defaultTypeId && typeof defaultTypeId === 'object') return defaultTypeId;
  }

  var payload = {
    status: "success",
    id: id,
    message: "Event type saved.",
    eventTypes: res.eventTypes,
    /* What was actually removed, so the screen can tell "the rule is gone and
       the default decides again" from "your clear was not carried out" — the two
       look identical in the reply otherwise, and the second is what this key
       exists to make sayable. The settings door reports `resetKeys` for the same
       reason. */
    resetKeys: res.resetKeys || []
  };
  if (defaultTypeId) payload.defaultTypeId = defaultTypeId;

  // A keyword that two types both list means one of them never matches, and the
  // app has never said so. Reported here rather than left to be discovered from
  // a calendar that stays empty, because a type that matches nothing looks
  // exactly like a type with nothing to match this term.
  //
  // Both directions are reported, since both cost something: losing means this
  // type never claims the word, and winning means the other type stops claiming
  // it. `suggestedOrder` is offered only when something is actually being lost,
  // and it is the lowest order that settles every conflict at once.
  var conflicts = [];
  var suggestedOrder = null;
  if (typeof findKeywordConflicts === 'function') {
    var table = (typeof getEventTypes === 'function') ? getEventTypes() : null;
    var savedType = (table && table.byId) ? table.byId[id] : null;
    if (savedType) {
      conflicts = findKeywordConflicts(id, savedType.keywords || [], savedType.order);
      var losing = [];
      for (var ci = 0; ci < conflicts.length; ci++) if (!conflicts[ci].mineWins) losing.push(conflicts[ci]);
      if (losing.length && typeof suggestedWinningOrder === 'function') {
        suggestedOrder = suggestedWinningOrder(losing);
      }
    }
  }
  if (conflicts.length) {
    payload.conflicts = conflicts;
    if (suggestedOrder !== null) payload.suggestedOrder = suggestedOrder;
  }
  return payload;
}

/**
 * explain_plan — the "why" surface.
 *
 * Reads the same inputs the scheduler used and accounts for them. It does not
 * reschedule anything: it builds a capacity vector from the current calendar if
 * one was not supplied, runs the explanation, and returns it.
 */
function handleExplainPlan(params) {
  params = params || {};
  if (typeof explainPlan !== "function") {
    return { status: "error", message: "Plan explanation is not available." };
  }

  var nowMs = (typeof Clock !== "undefined" && Clock.now) ? Clock.now().getTime() : Date.now();
  var policies = (typeof getSystemPolicies === "function") ? getSystemPolicies() : {};

  // Tasks: whatever the caller supplied, else the live task set.
  var tasks = params.tasks;
  if (!tasks) {
    try {
      if (typeof getSystemHomeworkList === "function") tasks = getSystemHomeworkList();
    } catch (e) { tasks = null; }
  }
  if (!tasks) tasks = [];

  // ── Scale the horizon before anything is measured, not after ────────────
  // The panel used to read `policies.HORIZON_SCALING` off `getSystemPolicies()`,
  // which never sets it, so `plan_explainer` recomputed the widening for
  // display while the capacity vector below was built over the un-widened
  // horizon. The result was a card that could announce "horizon widened 35d →
  // 49d" directly above room numbers measured over 35 days. Running the same
  // decision the scheduler runs, first, makes the sentence and the numbers
  // describe one plan. `applyDynamicHorizon` copies rather than mutates, so the
  // cached system policies are left alone.
  try {
    if (typeof applyDynamicHorizon === "function" && typeof detectExamDensity === "function") {
      policies = applyDynamicHorizon(policies, detectExamDensity(nowMs, tasks, policies));
    }
  } catch (eH) {
    Logger.log("[explain_plan] horizon scaling unavailable: " + eH);
  }

  // Capacity: a real one built from the calendar where available, so the
  // numbers shown are about this user's week rather than a generic estimate.
  var capacityVector = params.capacityVector;
  if (!capacityVector) {
    capacityVector = [];
    try {
      if (typeof buildCapacityVector === "function" && typeof getActiveCalendar === "function") {
        var cal = getActiveCalendar();
        var horizonDays = policies.PLANNING_HORIZON_DAYS || 35;
        /* "Why here?" about ONE block needs the room around it, not the whole horizon: live, every event costs several
           calendar calls, and 35-49 days of them kept the panel on "Asking the planner..." for a minute (2026-09-27). */
        if (params.blockId) horizonDays = Math.min(horizonDays, 7);
        var endMs = nowMs + horizonDays * 86400000;
        var events = cal.getEvents(new Date(nowMs), new Date(endMs)).map(function (ev) {
          return {
            startMs: ev.getStartTime().getTime(),
            endMs: ev.getEndTime().getTime(),
            title: ev.getTitle() || "",
            isAllDay: ev.isAllDayEvent()
          };
        });
        // the same midday resets the planner keeps free (Q128), so the room this panel counts is the planner's
        if (typeof focusDayPlanningEvents === "function") {
          try { events = events.concat(focusDayPlanningEvents(nowMs, endMs, events, policies)); } catch (eFd) { /* counted without them */ }
        }
        if (typeof routinePlanningEvents === "function") {
          try { events = events.concat(routinePlanningEvents(nowMs, endMs, events, policies)); } catch (eRt) { /* counted without them */ }
        }
        capacityVector = buildCapacityVector(events, nowMs, horizonDays, policies);
      }
    } catch (e2) {
      Logger.log("[explain_plan] capacity unavailable: " + e2);
      capacityVector = [];
    }
  }

  // Provenance needs a resolved policy to attribute. An exam is what this panel
  // is about — it leads with exam pressure and a per-exam allocation card — so
  // an exam is what the provenance should describe. It used `tasks[0]`, which
  // is whichever open task happens to come first, so a second course's
  // overrides silently never appeared.
  var resolvedPolicy = null;
  try {
    if (typeof resolvePolicy === "function" && tasks.length > 0) {
      var subject = tasks[0];
      for (var si = 0; si < tasks.length; si++) {
        if (typeof isExamTask === "function" && isExamTask(tasks[si])) { subject = tasks[si]; break; }
      }
      // The fifth argument is the event's own name, and it is not optional in
      // practice: `resolvePolicy` searches the container chain with
      // `eventSummary || type || eventId`, so leaving it out searched the
      // containers for the string "exam" instead of for the event. Any group
      // matched by what the occasion is called — the whole point of
      // `matchTokens` — was invisible here while the planner, which does pass
      // the title, applied it. That is a panel reporting a rhythm no block was
      // built from.
      resolvedPolicy = resolvePolicy(subject.title || '', subject.course || '', subject.kind || null,
                                     subject.overrides || null, subject.title || '');
    }
  } catch (e3) { resolvedPolicy = null; }

  /* The blocks the engine wrote that have not started, oldest first, so the panel can say why each slot was
     chosen from the score recorded when it was placed. A read: nothing here writes or prunes a record. */
  var upcomingBlocks = params.blocks || null;
  if (!upcomingBlocks) {
    upcomingBlocks = [];
    try {
      var allSess = (typeof listAllSessionRecords === "function") ? listAllSessionRecords() : [];
      var liveBlock = function (r) {
        return r && r.id && r.taskId && typeof r.startMs === "number"
          && r.status !== "user_deleted" && r.status !== "engine_deleted";
      };
      /* One block by id (the "Why here?" panel, P7-4): the block the user is looking at, wherever it sits, rather
         than only if it happens to be among the next 20. */
      upcomingBlocks = params.blockId
        ? allSess.filter(function (r) { return liveBlock(r) && String(r.id) === String(params.blockId); })
        : allSess.filter(function (r) { return liveBlock(r) && r.startMs > nowMs; })
            .sort(function (a, b) { return a.startMs - b.startMs; }).slice(0, 20);
    } catch (eB) { upcomingBlocks = []; }
  }

  var payload = explainPlan({
    nowMs: nowMs,
    tasks: tasks,
    capacityVector: capacityVector,
    policies: policies,
    resolvedPolicy: resolvedPolicy,
    blocks: upcomingBlocks
  });

  payload.status = "success";
  payload.capacitySource = params.capacityVector ? 'supplied' : (capacityVector.length ? 'calendar' : 'unavailable');
  payload.tasksConsidered = tasks.length;
  return payload;
}

function handleAddCourseFeed(params) {
  if (!params || !params.name || !params.code || !params.timeeditUrl) {
    return { status: "error", message: "name, code, and timeeditUrl are required." };
  }
  var code = String(params.code).trim();
  var name = String(params.name).trim();
  var timeeditUrl = String(params.timeeditUrl).trim();
  var canvasUrl = params.canvasUrl ? String(params.canvasUrl).trim() : null;

  var urlCheck = validateIcsUrlReachable_(timeeditUrl);
  if (!urlCheck.ok) {
    return { status: "error", message: "TimeEdit URL unreachable: " + urlCheck.reason + ". Registration cancelled — nothing was written." };
  }
  var canvasWarning = null;
  if (canvasUrl) {
    var canvasCheck = validateIcsUrlReachable_(canvasUrl);
    if (!canvasCheck.ok) {
      canvasUrl = null;
      canvasWarning = "Canvas URL unreachable (" + canvasCheck.reason + ") — course added without it. Add it later from Settings.";
    }
  }

  var props = PropertiesService.getScriptProperties();
  /* The registry is one blob read, modified and written back: under the script lock (F-40), so a concurrent course
     edit is not lost. Only this part is locked; the sync further down takes the lock itself. Nothing has been written
     yet at this point, so a busy lock simply returns. */
  var regWrite = (typeof _runLocked === 'function') ? _runLocked : function (ms, fn) { return fn(); };
  var regBusy = regWrite(15000, function () {
    var registry = {};
    try {
      var rawReg = props.getProperty("COURSE_REGISTRY");
      if (rawReg) registry = JSON.parse(rawReg);
    } catch(e) {}
    registry[code] = {
      name: name,
      code: code,
      timeeditUrl: timeeditUrl,
      canvasUrl: canvasUrl,
      defaults: params.defaults || {}
    };
    props.setProperty("COURSE_REGISTRY", JSON.stringify(registry));
    return false;
  }, function () { return true; });
  if (regBusy) {
    return { status: "busy", busy: true, message: "Another operation is running, so the course was not added. Nothing was written; try again in a moment." };
  }

  if (typeof addCustomTimeEditFeed === "function") {
    addCustomTimeEditFeed(code, timeeditUrl);
  }
  if (canvasUrl && !props.getProperty("CANVAS_FEED_URL")) {
    props.setProperty("CANVAS_FEED_URL", canvasUrl);
  }
  if (params.defaults && typeof upsertCoursePolicyRecord === "function") {
    try {
      // Only what the caller actually supplied. This used to write
      // `hasPreread: params.defaults.hasPreread !== false` and
      // `defaultPrereadMins: params.defaults.prereadMins || 30` — so a course
      // created with `defaults: {}` (truthy, therefore entering this branch)
      // arrived pinned to a 30-minute pre-read and a pre-read switch nobody had
      // touched. Those live on the COURSE tier, above the global settings, so
      // the number silently outranked the settings screen that offers to change
      // it. An absent key now stays absent and the course inherits.
      var patch = {};
      if (params.defaults.hasPreread !== undefined) patch.hasPreread = params.defaults.hasPreread !== false;
      if (params.defaults.prereadMins !== undefined && params.defaults.prereadMins !== null) {
        var pm = parseInt(params.defaults.prereadMins, 10);
        if (!isNaN(pm) && pm > 0) patch.defaultPrereadMins = pm;
      }
      if (Object.keys(patch).length > 0) upsertCoursePolicyRecord(code, patch);
    } catch(err) {
      Logger.log("Error upserting course policy defaults: " + err);
    }
  }

  var syncedCount = 0;
  if (typeof syncTimeEdit === "function") {
    try {
      var syncRes = syncTimeEdit();
      if (syncRes && syncRes.count) syncedCount = syncRes.count;
    } catch(err) {
      Logger.log("TimeEdit sync error: " + err);
    }
  }

  var msg = name + " (" + code + ") registered" + (canvasWarning ? (" — " + canvasWarning) : " and synced!");
  return { status: "success", message: msg, syncedEvents: syncedCount, course: { name: name, code: code, timeeditUrl: timeeditUrl, canvasUrl: canvasUrl, defaults: params.defaults || {} } };
}

function handleSyncCourse(params) {
  var code = params.code || params.course || "";
  if (typeof syncTimeEdit === "function") {
    try { syncTimeEdit(); } catch(err) { Logger.log("TimeEdit sync error: " + err); }
  }
  return { status: "success", message: (code ? code + " " : "") + "synced." };
}

function validateIcsUrlReachable_(url) {
  try {
    if (typeof UrlFetchApp === "undefined" || !UrlFetchApp.fetch) {
      return { ok: true };
    }
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    var code = resp.getResponseCode();
    var content = resp.getContentText();
    if (code >= 200 && code < 300 && content.indexOf('BEGIN:VCALENDAR') !== -1) {
      return { ok: true };
    }
    return { ok: false, reason: code >= 400 ? ("HTTP " + code) : "not a valid ICS feed" };
  } catch (e) {
    return { ok: false, reason: "fetch failed: " + e };
  }
}

// ── Module exports for Node.js testing ──
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    runFullSystemPipeline: runFullSystemPipeline,
    runNewSchedulingEngine: runNewSchedulingEngine,
    listLegacyPlaceholders: listLegacyPlaceholders,
    purgeLegacyPlaceholders: purgeLegacyPlaceholders,
    cleanupAllDuplicates: cleanupAllDuplicates,
    handleGetSystemSettings: handleGetSystemSettings,
    handleSaveSystemSettings: handleSaveSystemSettings,
    handleGetEventTypes: handleGetEventTypes,
    handleSaveEventType: handleSaveEventType,
    // The satellite declarations. Missing from this map, these are reachable
    // in Apps Script -- where every file shares one scope -- and INVISIBLE to
    // every suite that bridges with Object.assign, which is the worst
    // direction for a fidelity bug to point.
    handleSaveDeclaredSatellite: handleSaveDeclaredSatellite,
    handleDeleteDeclaredSatellite: handleDeleteDeclaredSatellite,
    publishSatelliteKinds: publishSatelliteKinds,
    handleExplainPlan: handleExplainPlan,
    handleAddCourseFeed: handleAddCourseFeed,
    handleSyncCourse: handleSyncCourse,
    validateIcsUrlReachable_: validateIcsUrlReachable_,
    syncCalendarExamsAndTasks: syncCalendarExamsAndTasks,
    getSystemHomeworkList: getSystemHomeworkList,
    delete_task: delete_task,
    apiCall: apiCall,
    isProtectedEvent: isProtectedEvent,
    getAssignmentCanonicalKey: getAssignmentCanonicalKey,
    // The decision log's reader and writer. They are a pair — the writer puts
    // an entry where the reader looks — and a test that can only reach one of
    // them cannot tell a log that is empty from a log nothing writes to.
    getSystemDecisionLog: getSystemDecisionLog,
    recordEngineDecision: recordEngineDecision
  };
}
