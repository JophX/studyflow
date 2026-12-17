/**
 * module5c_hud.gs — Daily HUD Banner Management & Triage Orchestrator
 */



/* `opts.skipPlacement` says the caller has already placed catch-up debt in
   this execution. `runFullSystemPipeline` is that caller: its stage 4 is
   `runNewSchedulingEngine`, whose whole job is to place debt as a task
   alongside coursework, and it filed every block it wrote. Running the
   placement a second time here is not a safety net -- the second pass
   re-solves the same week and creates the blocks the first pass already
   created. What still belongs in this function is everything the engine
   does not do: ingest manual adjustments and fatigue deficit, prune ghost
   records, evict collisions, process reflections, and refresh the banner.
   Those are repairs and reporting, and they are not skipped. */
/* Runs inside one read snapshot (withReadSnapshot, assignment_state.js; P2-2b): its per-item readers cost memory
   lookups instead of a property round trip each. The body is _refreshDebtStateUnscoped. */
function refreshDebtState(opts) {
  if (typeof storageGuardFirst === 'function') { try { storageGuardFirst(); } catch (eSg) {} }   // room first (a full store fails every write, the run record too)
  var run = function () {
    if (typeof withReadSnapshot !== 'function') return _refreshDebtStateUnscoped(opts);
    return withReadSnapshot(function () { return _refreshDebtStateUnscoped(opts); });
  };
  // every run leaves a record (module6_triggers.js opsRecordRun): when, which build, and whether it threw
  return (typeof opsRecordRun === 'function') ? opsRecordRun('refreshDebtState', opts, run) : run();
}

function _refreshDebtStateUnscoped(opts) {
  opts = opts || {};
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    Logger.log("[TRIAGE] Could not obtain script lock. Skipping run.");
    return;
  }

  try {
    Logger.log("=========================================");
    Logger.log("🔍 [DEBUG-TRIAGE] Executing refreshDebtState");
    Logger.log("=========================================");
    
    // 1. Ingest any newly created ⏰ Debt Adjustment events & delete their calendar banner
    ingestManualDebtAdjustments();

    // 1b. Ingest low fatigue capacity deficit into debt (Guiding Principle 5)
    ingestFatigueDeficitDebt();

    // 2. Prune ghost catch-up records from deleted events & evict collided blocks
    pruneGhostCatchupRecords();
    evictCollidedCatchupBlocks();

    // 3. Process reflections (48h window)
    processPostBlockReflections();

    // 4. Clean 7-day old resolved sessions from memory
    pruneOldSessionHistory(7);

    var currentDebt = calculateScheduleDebt();
    Logger.log("[DEBUG-TRIAGE] Total Active Schedule Debt: " + currentDebt + "h");

    // 5. Update the Single Banana Banner (full 3-day horizon during nightly triage)
    updateDebtBanner(currentDebt, { fullHorizon: true });
    checkScheduleFeasibility(currentDebt);
    sendPendingReflectionDigest();
    
    // 6. Schedule catch-up blocks with pacing (unless the caller placed them)
    if (currentDebt > 0 && !opts.skipPlacement) {
      Logger.log("[DEBUG-TRIAGE] Debt > 0 -> Calling scheduleDebtCatchupBlocks()...");
      var placed = scheduleDebtCatchupBlocks();
      Logger.log("[DEBUG-TRIAGE] scheduleDebtCatchupBlocks() finished. Total blocks created: " + placed);
    } else {
      Logger.log("[DEBUG-TRIAGE] No debt active (0h). Skipping catch-up block scheduling.");
    }

    // 7. Refresh multi-day Daily HUD briefing cards after catch-up and study blocks are aligned
    if (typeof ensureDailyFatiguePlaceholders === 'function') {
      ensureDailyFatiguePlaceholders((typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar(), 3);
    }
  } finally {
    lock.releaseLock();
  }
}


function updateDebtBanner(debtHours, opts) {
  opts = opts || {};
  var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var scriptProperties = PropertiesService.getScriptProperties();
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);

  var existingBannerId = scriptProperties.getProperty('CURRENT_DEBT_BANNER_ID');
  if (existingBannerId) {
    try {
      var oldEvent = calendar.getEventById(existingBannerId);
      if (oldEvent && /^🍌\s*Debt:/i.test(oldEvent.getTitle() || "")) oldEvent.deleteEvent();
    } catch (e) {}
    scriptProperties.deleteProperty('CURRENT_DEBT_BANNER_ID');
  }

  // Targeted clean-up of legacy standalone debt banners for today only (avoiding slow 9-day scan)
  try {
    calendar.getEvents(dayStart, dayEnd).forEach(function(ev) {
      if (ev.isAllDayEvent() && /^🍌\s*Debt:/i.test(ev.getTitle() || "")) {
        try { ev.deleteEvent(); } catch(e) {}
      }
    });
  } catch(e) {}
  
  // Refresh the Universal Single Daily HUD (horizon 1 for instant sub-2s response, 3 during full triage)
  var horizon = opts.fullHorizon ? 3 : 1;
  if (typeof ensureDailyFatiguePlaceholders === 'function') {
    ensureDailyFatiguePlaceholders(calendar, horizon);
  }

  // Bind the current HUD event ID as the active banner reference
  /* Which all-day event is the day's HUD card. `_isDailyHudCard` answers this,
     and answers it by the card's own `SYSTEM:DAILY_HUD` marker first -- a title
     test "silently recognises only the states its author thought of" (rules.js),
     which is how the copy this replaces came to be missing 🚨 while its
     siblings had it. One question, one answer. */
  var hud = calendar.getEvents(dayStart, dayEnd).filter(function(e) {
    if (!e.isAllDayEvent()) return false;
    if (typeof _isDailyHudCard === 'function') return _isDailyHudCard(e);
    return (typeof HUD_CARD_TITLE_PATTERN !== 'undefined')
      && HUD_CARD_TITLE_PATTERN.test(e.getTitle() || '');
  })[0];
  if (hud) {
    scriptProperties.setProperty('CURRENT_DEBT_BANNER_ID', hud.getId());
  }
  Logger.log("[DEBUG-TRIAGE] Refreshed Universal Single Daily HUD for Debt: " + debtHours + "h");
}


function sendPendingReflectionDigest() {
  var sessionMap = getSessionMap();
  var props = PropertiesService.getScriptProperties();
  var calendar = (typeof getActiveCalendar === "function") ? getActiveCalendar() : CalendarApp.getDefaultCalendar();
  var now = (typeof Clock !== 'undefined') ? Clock.now() : new Date();
  
  var existingBannerId = props.getProperty('CURRENT_REFLECTION_NUDGE_BANNER_ID');
  if (existingBannerId) {
    try {
      var oldBanner = calendar.getEventById(existingBannerId);
      if (oldBanner && /^📝\s*\d+\s*session/i.test(oldBanner.getTitle() || "")) oldBanner.deleteEvent();
    } catch(e) {}
    props.deleteProperty('CURRENT_REFLECTION_NUDGE_BANNER_ID');
  }

  // Purge any legacy reflection nudge events
  var dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  var dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
  try {
    calendar.getEvents(dayStart, dayEnd).forEach(function(ev) {
      if (ev.isAllDayEvent() && /^📝\s*\d+\s*session/i.test(ev.getTitle() || "")) {
        try { ev.deleteEvent(); } catch(e) {}
      }
    });
  } catch(e) {}

  // Refresh Universal Single Daily HUD into Tier 4 (Tangerine Orange Pending Reflections card)
  if (typeof ensureDailyFatiguePlaceholders === 'function') {
    ensureDailyFatiguePlaceholders(calendar, 1);
  }

  /* Which all-day event is the day's HUD card. `_isDailyHudCard` answers this,
     and answers it by the card's own `SYSTEM:DAILY_HUD` marker first -- a title
     test "silently recognises only the states its author thought of" (rules.js),
     which is how the copy this replaces came to be missing 🚨 while its
     siblings had it. One question, one answer. */
  var hud = calendar.getEvents(dayStart, dayEnd).filter(function(e) {
    if (!e.isAllDayEvent()) return false;
    if (typeof _isDailyHudCard === 'function') return _isDailyHudCard(e);
    return (typeof HUD_CARD_TITLE_PATTERN !== 'undefined')
      && HUD_CARD_TITLE_PATTERN.test(e.getTitle() || '');
  })[0];
  if (hud) {
    props.setProperty('CURRENT_REFLECTION_NUDGE_BANNER_ID', hud.getId());
  }
}