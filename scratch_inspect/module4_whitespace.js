/**
 * module4_whitespace.gs
 * -----------------------------------------------------------------------
 * Interval discovery engine with weekend sleep protection (12:00 PM start)
 * and configurable time windows.
 */

// DAYTIME_START_HOUR, WEEKEND_START_HOUR, DAYTIME_END_HOUR, EVENING_END_HOUR — centralized in rules.gs
var MIN_USABLE_CHUNK_MIN = (typeof MIN_USABLE_CHUNK_MIN !== 'undefined') ? MIN_USABLE_CHUNK_MIN : 40;

function getFreeIntervalsForDay(calendar, targetDay, opts) {
  opts = opts || {};
  var allowEvening = !!opts.allowEvening;
  var isWeekend = (targetDay.getDay() === 0 || targetDay.getDay() === 6);
  
  var startHour;
  if (typeof opts.startHour === 'number') {
    startHour = opts.startHour;
  } else if (isWeekend) {
    startHour = resolveBoundaryParam('WEEKEND_START_HOUR', WEEKEND_START_HOUR);
  } else {
    startHour = resolveBoundaryParam('DAYTIME_START_HOUR', DAYTIME_START_HOUR);
  }

  var endHour = allowEvening
    ? resolveBoundaryParam('EVENING_END_HOUR', EVENING_END_HOUR)
    : resolveBoundaryParam('DAYTIME_END_HOUR', DAYTIME_END_HOUR);

  /* The day window narrows the waking window; it may never widen it.
     `validateWakeWindowConsistency` refuses to *store* a boundary inside the
     sleep window, but a value stored before that guard existed — or left behind
     when the sleep window later moved — is still on disk, and this is the
     function the module4 converter draws from. So the window is clamped here
     too, not as a substitute for telling the user but as the backstop that
     makes the promise hold regardless of what is stored. Only applied when the
     waking window is a single stretch; when sleep is mid-day the waking hours
     wrap and a one-day clamp would be wrong, so the window is left alone and
     the engine's own sleep check remains the guard. */
  var wake = (typeof resolveWakeBounds === 'function') ? resolveWakeBounds(null) : null;
  if (wake && wake.enforced && wake.contiguous) {
    var wakeHourMin = wake.wakeMin / 60;
    var bedHourMin = wake.bedMin / 60;
    if (startHour < wakeHourMin) startHour = wakeHourMin;
    if (endHour > bedHourMin) endHour = bedHourMin;
  }

  /* Built from MINUTES, not by passing the hour to the Date constructor.
     `new Date(y, m, d, h, 0, 0)` runs `h` through ToIntegerOrInfinity, so the
     clamp above -- which raises `startHour` to `wakeMin / 60`, 7.3333 with the
     shipped 07:20 wake -- landed on 07:00 and handed back the twenty minutes of
     the sleep window it had just taken away. Measured by
     `_probe_day_window_reaches_engine.js` section 4b. Identical for a whole
     hour: `new Date(y, m, d, 0, 480, 0)` is 08:00. */
  var windowStartMin = Math.round(startHour * 60);
  var windowEndMin = Math.round(endHour * 60);
  var windowStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, windowStartMin, 0);
  var windowEnd = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, windowEndMin, 0);

  /* `maxEndMs` is this window's ceiling, the counterpart of the `minStartMs`
     floor a few lines down: "the free time must end by this instant", asked of
     the same window rather than of each interval after the fact. It exists
     because a deadline can fall INSIDE the day window -- the next lecture in a
     course starts at 10:00, and the day does not end at 10:00 -- so a caller
     with a deadline had no way to say so and was left to filter results it had
     already been handed, which is how a caller ends up re-deriving a window this
     function already owns. Absent, the option changes nothing: every existing
     caller gets the window it got before. */
  if (typeof opts.maxEndMs === 'number' && opts.maxEndMs < windowEnd.getTime()) {
    windowEnd = new Date(opts.maxEndMs);
  }
  if (windowEnd.getTime() <= windowStart.getTime()) return [];

  var busyWindows = getBusyWindows(calendar, windowStart, windowEnd, opts);

  var freeIntervals = [];
  var currentCursorMs = windowStart.getTime();
  if (opts.minStartMs && opts.minStartMs > currentCursorMs) {
    currentCursorMs = opts.minStartMs;
  }

  var minChunkMin = (typeof opts.minChunkMin === 'number')
    ? opts.minChunkMin
    : resolveBoundaryParam('MIN_USABLE_CHUNK_MIN', MIN_USABLE_CHUNK_MIN);

  for (var i = 0; i < busyWindows.length; i++) {
    var busy = busyWindows[i];

    if (busy.start > currentCursorMs) {
      var gapStartMs = Math.max(currentCursorMs, windowStart.getTime());
      if (opts.minStartMs && gapStartMs < opts.minStartMs) gapStartMs = opts.minStartMs;

      var gapEndMs = Math.min(busy.start, windowEnd.getTime());
      var gapDurationMin = Math.round((gapEndMs - gapStartMs) / 60000);

      if (gapDurationMin >= minChunkMin) {
        var prevBusy = (i > 0) ? busyWindows[i - 1] : null;
        var isAnchoredBefore = !!(prevBusy && typeof isMeaningfulAnchor === 'function' && isMeaningfulAnchor(prevBusy) && Math.abs(prevBusy.end - gapStartMs) < 60000);
        var isAnchoredAfter = !!(busy && typeof isMeaningfulAnchor === 'function' && isMeaningfulAnchor(busy) && Math.abs(busy.start - gapEndMs) < 60000);

        var classification = "FLOATING";
        if (isAnchoredBefore && isAnchoredAfter) classification = "SANDWICHED";
        else if (isAnchoredAfter) classification = "BEFORE_ANCHOR";
        else if (isAnchoredBefore) classification = "AFTER_ANCHOR";

        freeIntervals.push({
          start: new Date(gapStartMs),
          end: new Date(gapEndMs),
          durationMin: gapDurationMin,
          classification: classification,
          isAnchoredBefore: isAnchoredBefore,
          isAnchoredAfter: isAnchoredAfter,
          previousAnchor: prevBusy,
          nextAnchor: busy
        });
      }
    }

    if (busy.end > currentCursorMs) {
      currentCursorMs = busy.end;
      if (opts.minStartMs && currentCursorMs < opts.minStartMs) {
        currentCursorMs = opts.minStartMs;
      }
    }
  }

  if (currentCursorMs < windowEnd.getTime()) {
    var gapStartMs = currentCursorMs;
    if (opts.minStartMs && gapStartMs < opts.minStartMs) gapStartMs = opts.minStartMs;
    var trailingDurationMin = Math.round((windowEnd.getTime() - gapStartMs) / 60000);

    if (trailingDurationMin >= minChunkMin) {
      var lastBusy = (busyWindows.length > 0) ? busyWindows[busyWindows.length - 1] : null;
      var isAnchoredBefore = !!(lastBusy && typeof isMeaningfulAnchor === 'function' && isMeaningfulAnchor(lastBusy) && Math.abs(lastBusy.end - gapStartMs) < 60000);

      freeIntervals.push({
        start: new Date(gapStartMs),
        end: new Date(windowEnd.getTime()),
        durationMin: trailingDurationMin,
        classification: isAnchoredBefore ? "AFTER_ANCHOR" : "FLOATING",
        isAnchoredBefore: isAnchoredBefore,
        isAnchoredAfter: false,
        previousAnchor: lastBusy,
        nextAnchor: null
      });
    }
  }

  return freeIntervals;
}