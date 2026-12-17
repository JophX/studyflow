/* ═══ THE FOCUS DAY (Q128, 2026-10-17) ══════════════════════════════════════════════════════════════════════════
   The student: "i have on my calender that i will study 12 hours per day, but it always ends up much much less, like
   only around 6 of focus ... so only around 4 hours of pure focus and im fried after ... how do we maximise". The
   research behind every rule and number here, its sources, and what it does NOT support (sugar top-ups, two naps,
   NSDR in place of a nap, smart drugs, a fixed 90-minute clock) is docs/overhaul/FOCUS_DAY.md. In short:
     - about 4 to 4.5 h a day of hard, new work is as much as the studies of deliberate practice support; the hours a
       day can hold past it are won by giving them lighter work, not more hard work;
     - hardest work first, at the start of the day, and again right after one midday reset: lunch, coffee and a nap
       of at most 20 minutes, then a brisk walk outside (one nap: a second or an evening one costs the night's sleep);
     - breaks of 15 to 20 min away from screens help more than short or phone breaks (Focus's timer);
     - caffeine late in the day costs sleep without being noticed;
     - a tired afternoon still works when the work is concrete and checkable (Focus's goal line);
     - your own numbers beat every study: log focus, change one thing a week (the report and the experiment).

   ONE DEFINITION of each, read by the planner (scheduling_engine.js), the cockpit (Today, Week, Focus) and the report:
     taskLoadOf(task)             hard / steady / light: the student's word, else what the work is
     focusDayShape(day, busy, p)  a day's reset and its hard, steady and light time, and the last caffeine
     focusDaysBetween(...)        the shapes of the days in a window, from the calendar's fixed events
     focusDayPlanningEvents(...)  the resets as busy time for the planner (it never plans a block in one)
     focusDayBandsFromEvents(...) the planner's view of a day's times, from its own events (resets included)
     focusFitOf(load, s, e, sh)   how well a span suits a kind of work, 0..1 (the placer's loadFit)
     focusLogAdd / readFocusLog   when Focus time happened (hour of day) and in which time (FOCUSLOG:<yyyy-mm>)
     getFocusReport               focus per day, by time and by hour, the peak, the experiment (get_focus_report)
     focusExperiment              one change a week, measured against the week before it (focus_experiment)

   The day is shaped only with "Shape each day for focus" (FOCUS_DAY) on. Off, no reset is placed, no time has a kind,
   and the placer scores as before; the log and the report work either way. Pinned by
   scratch/overhaul/probe_q128_focus_day.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════ */

var FD_MIN = 60000;
var FD_DAY = 86400000;

/* The three kinds of work, and of time. */
var FOCUS_LOADS = { hard: true, steady: true, light: true };
var FOCUS_BANDS = ['hard', 'steady', 'light'];

/* How well each kind of work suits each kind of time (the placer's loadFit feature). Hard work belongs in hard time
   and never at the end of the day; steady work is best in steady time and acceptable anywhere; light work belongs at
   the end. Time with no kind (outside the day's window) counts as FOCUS_FIT_UNBANDED. */
var FOCUS_FIT = {
  hard: { hard: 1, steady: 0.4, light: 0 },
  steady: { hard: 0.6, steady: 1, light: 0.5 },
  light: { hard: 0, steady: 0.5, light: 1 }
};
var FOCUS_FIT_UNBANDED = 0.5;

/* What a piece of work is, when the student has not said: by its passport part's kind, else its row's kind. Hard: new
   material and problem solving (exam study, assignments, projects). Steady: practice and execution where the way is
   known (exercises, labs, a draft, revision). Light: catch-up, readings, videos, quizzes, peer reviews. */
var FOCUS_LOAD_BY_PART = {
  exam: 'hard', home_exam: 'hard', assignment: 'hard', project: 'hard',
  lab: 'steady', exercise: 'steady', presentation: 'steady', revision: 'steady', part: 'steady',
  reading: 'light', video: 'light', quiz: 'light', peer_review: 'light'
};
var FOCUS_LOAD_BY_WORK_KIND = { exam: 'hard', assignment: 'hard', exercise: 'steady', revision: 'steady', reading: 'light' };

/* The reset: never shorter than this, only after a morning of at least FOCUS_RESET_LEAD_MIN, and moved at most this
   far from its time to find room between classes. */
var FOCUS_RESET_SHORTEST_MIN = 45;
var FOCUS_RESET_LEAD_MIN = 120;
var FOCUS_RESET_EARLIER_MIN = 60;
var FOCUS_RESET_LATER_MIN = 150;
var FOCUS_RESET_STEP_MIN = 15;

var FOCUSLOG_PREFIX = 'FOCUSLOG:';
var FOCUSLOG_KEEP_MONTHS = 4;
var FOCUS_EXPERIMENT_KEY = 'FOCUS_EXPERIMENT';
var FOCUS_EXPERIMENT_KEEP = 12;
/* A week is the unit of an experiment; a baseline is the week before it. */
var FOCUS_EXPERIMENT_DAYS = 7;

/* The changes worth trying one at a time (docs/overhaul/FOCUS_DAY.md says why each). */
var FOCUS_LEVERS = [
  { id: 'nap', label: 'A coffee nap after lunch', how: 'Coffee, then lie down for at most 20 minutes, in the reset. One nap a day, never in the evening.' },
  { id: 'walk', label: 'A brisk walk after the nap', how: '15 to 20 minutes outside, in the reset.' },
  { id: 'breaks', label: 'Real breaks', how: 'When the 50-minute chime goes, 15 to 20 minutes away from screens: stand up, water, a window or outside. Not the phone.' },
  { id: 'hard_first', label: 'Hard work first', how: 'Start the day on the hardest new material; the easy things wait for the afternoon.' },
  { id: 'goals', label: 'A goal for every run', how: 'Before you start, what will be done so you can check it: "these 4 problems, checked against the solutions".' },
  { id: 'caffeine', label: 'No caffeine late', how: 'The last coffee by the time Today shows.' },
  { id: 'sleep', label: 'Sleep the whole night', how: 'In bed for all of your sleep window, at the same times every day.' },
  { id: 'phone', label: 'Phone in another room', how: 'While a Focus run is on, the phone is out of reach.' },
  { id: 'custom', label: 'Something of your own', how: '' }
];

/* ── settings ─────────────────────────────────────────────────────────────────────────────────────────────────── */

/* A setting from the caller's policy bag (the planner's), else the stored settings, else the default. */
function _fdSetting(policies, key, def) {
  var v = policies ? policies[key] : undefined;
  if (v === undefined || v === null || v === '') {
    try {
      var sys = (typeof getSystemPolicies === 'function') ? getSystemPolicies() : null;
      if (sys) v = sys[key];
    } catch (e) { v = undefined; }
  }
  return (v === undefined || v === null || v === '') ? def : v;
}
function _fdNum(policies, key, def) {
  var n = Number(_fdSetting(policies, key, def));
  return isFinite(n) ? n : def;
}
function _fdBool(v) { return v === true || v === 'true' || v === 1 || v === '1'; }

/** Is the day shaped for focus ("Shape each day for focus")? */
function focusDayOn(policies) { return _fdBool(_fdSetting(policies, 'FOCUS_DAY', false)); }

/* ── the load of a piece of work ──────────────────────────────────────────────────────────────────────────────── */

/** What kind of work a task is: { load: 'hard'|'steady'|'light', byUser: boolean }. The student's word wins. */
function taskLoadOf(task) {
  if (!task) return { load: 'steady', byUser: false };
  if (FOCUS_LOADS[task.load] === true) return { load: task.load, byUser: true };
  if (String(task.id || '').indexOf('catchup:') === 0) return { load: 'light', byUser: false };
  var part = task.passport && task.passport.kind;
  if (part && FOCUS_LOAD_BY_PART[part]) return { load: FOCUS_LOAD_BY_PART[part], byUser: false };
  if (task.workKind && FOCUS_LOAD_BY_WORK_KIND[task.workKind]) return { load: FOCUS_LOAD_BY_WORK_KIND[task.workKind], byUser: false };
  // an exam or an assignment that says nothing more is new problem solving
  return { load: 'hard', byUser: false };
}

/* ── interval arithmetic (spans are { startMs, endMs }, half-open) ───────────────────────────────────────────── */

function _fdMerge(spans) {
  var sorted = (spans || []).filter(function (s) { return s && s.endMs > s.startMs; })
    .map(function (s) { return { startMs: s.startMs, endMs: s.endMs }; })
    .sort(function (a, b) { return a.startMs - b.startMs; });
  var out = [];
  sorted.forEach(function (s) {
    var last = out[out.length - 1];
    if (last && s.startMs <= last.endMs) last.endMs = Math.max(last.endMs, s.endMs);
    else out.push(s);
  });
  return out;
}
/* The parts of [fromMs, toMs) that no busy span covers. */
function _fdFree(fromMs, toMs, busy) {
  var out = [], cur = fromMs;
  _fdMerge(busy).forEach(function (b) {
    if (b.endMs <= cur || b.startMs >= toMs) return;
    if (b.startMs > cur) out.push({ startMs: cur, endMs: Math.min(b.startMs, toMs) });
    cur = Math.max(cur, b.endMs);
  });
  if (cur < toMs) out.push({ startMs: cur, endMs: toMs });
  return out;
}
function _fdClip(spans, fromMs, toMs) {
  var out = [];
  (spans || []).forEach(function (s) {
    var a = Math.max(s.startMs, fromMs), b = Math.min(s.endMs, toMs);
    if (b > a) out.push({ startMs: a, endMs: b });
  });
  return out;
}
/* The first `minutes` of the spans, in time order. */
function _fdTake(spans, minutes) {
  var out = [], left = Math.max(0, minutes) * FD_MIN;
  for (var i = 0; i < (spans || []).length && left > 0; i++) {
    var s = spans[i], len = Math.min(s.endMs - s.startMs, left);
    if (len > 0) out.push({ startMs: s.startMs, endMs: s.startMs + len });
    left -= len;
  }
  return out;
}
function _fdMinus(spans, cut) {
  var out = [];
  (spans || []).forEach(function (s) { out = out.concat(_fdFree(s.startMs, s.endMs, cut)); });
  return out;
}
function _fdSpanMin(spans) {
  return Math.round((spans || []).reduce(function (n, s) { return n + (s.endMs - s.startMs); }, 0) / FD_MIN);
}

function _fdDayStart(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
/* A clock time on a day, through the calendar (a DST day is 23 or 25 hours long). */
function _fdAt(dayMs, minutes) { var d = new Date(dayMs); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, Math.round(minutes)).getTime(); }
function _fdYmd(ms) { var d = new Date(ms); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

/* The day's own window and its evening: the planner's one definition (scheduling_engine.js dayWindowFor). */
function _fdWindow(dayMs, policies) {
  if (typeof dayWindowFor === 'function') return dayWindowFor(dayMs, policies);
  return { startMs: _fdAt(dayMs, 8 * 60), endMs: _fdAt(dayMs, 17 * 60), eveningEndMs: _fdAt(dayMs, 22 * 60), noWindow: false };
}

function _fdIsMarker(title) {
  var t = String(title || '');
  if (/^\[DEADLINE\]/i.test(t.replace(/^\[TEST-[^\]]+\]\s*/i, ''))) return true;
  return typeof _wnIsDeadlineMarker === 'function' && _wnIsDeadlineMarker(t);
}
function _fdIsPlannerTime(ev) {
  if (!ev) return false;
  if (ev.isStudyBlock || ev.taskId) return true;
  var t = String(ev.title || '');
  return (typeof isStudyBlockTitle === 'function' && isStudyBlockTitle(t)) || (typeof isCatchUpBlockTitle === 'function' && isCatchUpBlockTitle(t));
}

/* ── the shape of a day ───────────────────────────────────────────────────────────────────────────────────────── */

/**
 * The fixed time of a window: what the calendar holds that is not the planner's own (study blocks, catch-up,
 * deadline markers, all-day banners, a lecture the student skips, this file's resets), and the planner's other busy
 * time (a paused day, a course session). ONE list for the planner's scan and the cockpit, so both shape a day alike.
 * `opts.fromPlanner`: the events already carry the paused days and sessions and leave out skipped lectures (the
 * planner's scan did that), so they are not read again.
 * @return {Array<{startMs:number,endMs:number}>} merged, in time order
 */
function focusDayFixedBusy(fromMs, toMs, events, opts) {
  opts = opts || {};
  var skipped = {};
  if (!opts.fromPlanner && typeof skippedLectureIdSet === 'function') { try { skipped = skippedLectureIdSet() || {}; } catch (e) { skipped = {}; } }
  var out = [], seen = {}, markerByTitle = {};
  (events || []).forEach(function (ev) {
    if (!ev || ev.isAllDay || ev.focusDay) return;
    // the window first (cheap): the planner asks once per day over the whole horizon's events
    var s = Number(ev.startMs), e = Number(ev.endMs);
    if (!(e > s) || e <= fromMs || s >= toMs || e - s >= 16 * 3600000) return;   // a night-long event is sleep, not a class
    if (_fdIsPlannerTime(ev) || (ev.id && skipped[ev.id])) return;
    // the classifier behind a deadline marker is asked once per title (it was most of a replan's time once: Q120)
    var t = String(ev.title || '');
    if (!markerByTitle.hasOwnProperty(t)) markerByTitle[t] = _fdIsMarker(t);
    if (markerByTitle[t]) return;
    if (ev.id) seen[ev.id] = true;
    out.push({ startMs: s, endMs: e });
  });
  if (!opts.fromPlanner) {
    if (typeof pausedWindowsBetween === 'function') {
      try { pausedWindowsBetween(fromMs, toMs).forEach(function (pw) { if (!seen[pw._eventId]) out.push({ startMs: pw.start, endMs: pw.end }); }); } catch (e1) {}
    }
    if (typeof passportSessionsBetween === 'function') {
      try { passportSessionsBetween(fromMs, toMs).forEach(function (ss) { if (!seen['session:' + ss.key]) out.push({ startMs: ss.startMs, endMs: ss.endMs }); }); } catch (e2) {}
    }
  }
  return _fdMerge(out);
}

/* The reset: as close to "Reset starts around" as the fixed time allows (later first on a tie: a lunch a little late
   beats one too early), its full length where it fits, else the longest free stretch of at least
   FOCUS_RESET_SHORTEST_MIN. Only on a day whose window opens at least FOCUS_RESET_LEAD_MIN before it: a reset follows a
   morning of work (a weekend that starts at noon starts rested). */
function _fdPlaceReset(dayMs, win, fixed, policies) {
  var atH = _fdNum(policies, 'FOCUS_RESET_AT', 11.75);
  var len = Math.max(FOCUS_RESET_SHORTEST_MIN, Math.round(_fdNum(policies, 'FOCUS_RESET_MIN', 90)));
  var target = _fdAt(dayMs, atH * 60);
  var offsets = [0];
  for (var k = 1; k * FOCUS_RESET_STEP_MIN <= Math.max(FOCUS_RESET_EARLIER_MIN, FOCUS_RESET_LATER_MIN); k++) {
    if (k * FOCUS_RESET_STEP_MIN <= FOCUS_RESET_LATER_MIN) offsets.push(k * FOCUS_RESET_STEP_MIN);
    if (k * FOCUS_RESET_STEP_MIN <= FOCUS_RESET_EARLIER_MIN) offsets.push(-k * FOCUS_RESET_STEP_MIN);
  }
  var best = null;
  for (var i = 0; i < offsets.length; i++) {
    var s = target + offsets[i] * FD_MIN;
    if (s - win.startMs < FOCUS_RESET_LEAD_MIN * FD_MIN) continue;
    if (s + FOCUS_RESET_SHORTEST_MIN * FD_MIN > win.endMs) continue;
    var inside = fixed.some(function (b) { return b.startMs <= s && b.endMs > s; });
    if (inside) continue;
    var next = win.endMs;
    fixed.forEach(function (b) { if (b.startMs > s && b.startMs < next) next = b.startMs; });
    var room = Math.floor((next - s) / FD_MIN / 5) * 5;
    if (room >= len) return { startMs: s, endMs: s + len * FD_MIN };
    if (room >= FOCUS_RESET_SHORTEST_MIN && (!best || room > best.len)) best = { s: s, len: room };
  }
  return best ? { startMs: best.s, endMs: best.s + best.len * FD_MIN } : null;
}

/* The kinds of a day's free time: the first free minutes are hard time (up to "Hard time before the reset", and the
   first "Hard time after the reset" after it; with no reset, both in a row), the last "Light time at the end of the
   day" and the evening are light time, the rest is steady time. Free means free of fixed time and the reset. */
function _fdBands(win, eveEndMs, fixed, reset, policies) {
  var before = Math.max(0, _fdNum(policies, 'FOCUS_HARD_BEFORE_MIN', 225));
  var after = Math.max(0, _fdNum(policies, 'FOCUS_HARD_AFTER_MIN', 90));
  var lightLast = Math.max(0, _fdNum(policies, 'FOCUS_LIGHT_LAST_MIN', 60));
  var busy = reset ? fixed.concat([reset]) : fixed;
  var dayFree = _fdFree(win.startMs, win.endMs, busy);
  var hard = reset
    ? _fdTake(_fdClip(dayFree, win.startMs, reset.startMs), before).concat(_fdTake(_fdClip(dayFree, reset.endMs, win.endMs), after))
    : _fdTake(dayFree, before + after);
  var hardEnd = hard.length ? hard[hard.length - 1].endMs : win.startMs;
  var lightFrom = Math.max(hardEnd, win.endMs - lightLast * FD_MIN);
  var light = _fdClip(dayFree, lightFrom, win.endMs).concat(eveEndMs > win.endMs ? _fdFree(win.endMs, eveEndMs, fixed) : []);
  var steady = _fdMinus(_fdMinus(dayFree, hard), light);
  var bands = [];
  [['hard', hard], ['steady', steady], ['light', light]].forEach(function (pair) {
    _fdMerge(pair[1]).forEach(function (s) { bands.push({ startMs: s.startMs, endMs: s.endMs, band: pair[0] }); });
  });
  return bands.sort(function (a, b) { return a.startMs - b.startMs; });
}

/* The last caffeine: "Last caffeine, hours before sleep" before the night that follows this day. */
function _fdCaffeineBy(dayMs, policies) {
  var h = _fdNum(policies, 'SLEEP_START_HOUR', 23), m = _fdNum(policies, 'SLEEP_START_MIN', 20);
  var sleepMin = h * 60 + m + (h < 12 ? 24 * 60 : 0);   // a bedtime after midnight is this day's night
  return _fdAt(dayMs, sleepMin - _fdNum(policies, 'FOCUS_CAFFEINE_HOURS', 8) * 60);
}

/**
 * A day's shape: { dayMs, windowStartMs, windowEndMs, eveningEndMs, reset: {startMs,endMs}|null,
 * bands: [{startMs, endMs, band}], caffeineByMs, minutes: {hard, steady, light} }. `busy` is the fixed time
 * (focusDayFixedBusy); `reset`, when given, is taken as the day's reset instead of placing one (the planner reads its
 * own resets back: placing again against a list that holds them would move them).
 */
function focusDayShape(dayMs, busy, policies, reset) {
  dayMs = _fdDayStart(dayMs);
  var win = _fdWindow(dayMs, policies);
  var shape = { dayMs: dayMs, windowStartMs: win.startMs, windowEndMs: win.endMs, eveningEndMs: Math.max(win.endMs, win.eveningEndMs || win.endMs),
    reset: null, bands: [], caffeineByMs: _fdCaffeineBy(dayMs, policies), minutes: { hard: 0, steady: 0, light: 0 } };
  if (win.noWindow || !(win.endMs > win.startMs)) return shape;
  var fixed = _fdMerge(_fdClip(busy || [], win.startMs, shape.eveningEndMs));
  if (reset !== undefined) shape.reset = reset || null;
  else if (_fdBool(_fdSetting(policies, 'FOCUS_RESET', true))) shape.reset = _fdPlaceReset(dayMs, win, fixed, policies);
  shape.bands = _fdBands(win, shape.eveningEndMs, fixed, shape.reset, policies);
  shape.bands.forEach(function (b) { shape.minutes[b.band] += Math.round((b.endMs - b.startMs) / FD_MIN); });
  return shape;
}

/** The shapes of the days that touch [fromMs, toMs), when the day is shaped for focus; [] when it is not. */
function focusDaysBetween(fromMs, toMs, events, policies, opts) {
  if (!focusDayOn(policies)) return [];
  var busy = focusDayFixedBusy(_fdDayStart(fromMs), _fdDayStart(toMs) + 2 * FD_DAY, events, opts);
  var out = [];
  for (var d = new Date(_fdDayStart(fromMs)); d.getTime() < toMs; d.setDate(d.getDate() + 1)) {
    out.push(focusDayShape(d.getTime(), busy, policies));
  }
  return out;
}

/** The resets of [fromMs, toMs) as busy time for the planner. `lastUpdatedMs` 0: a block the student put there (locked)
    stays; only a reset newer than it would push it out, and a reset is never newer than anything. */
function focusDayPlanningEvents(fromMs, toMs, events, policies) {
  return focusDaysBetween(fromMs, toMs, events, policies, { fromPlanner: true }).filter(function (s) { return !!s.reset; }).map(function (s) {
    return { id: 'focusday:reset:' + _fdYmd(s.dayMs), title: 'Reset', startMs: s.reset.startMs, endMs: s.reset.endMs,
      isStudyBlock: false, focusDay: 'reset', lastUpdatedMs: 0 };
  });
}

/** The planner's view of a day's kinds of time, from its own events (the reset it planned around included). Null when
    the day is not shaped for focus. */
function focusDayBandsFromEvents(dayMs, events, policies) {
  if (!focusDayOn(policies)) return null;
  var d0 = _fdDayStart(dayMs), reset = null;
  (events || []).forEach(function (ev) {
    if (ev && ev.focusDay === 'reset' && _fdDayStart(ev.startMs) === d0) reset = { startMs: ev.startMs, endMs: ev.endMs };
  });
  return focusDayShape(d0, focusDayFixedBusy(d0, d0 + 2 * FD_DAY, events, { fromPlanner: true }), policies, reset);
}

/** How well [startMs, endMs) suits work of `load` on a day of `shape`, 0..1; null without a shape or a load. */
function focusFitOf(load, startMs, endMs, shape) {
  if (!shape || !FOCUS_FIT[load] || !(endMs > startMs)) return null;
  var total = endMs - startMs, acc = 0, covered = 0;
  (shape.bands || []).forEach(function (b) {
    var o = Math.min(endMs, b.endMs) - Math.max(startMs, b.startMs);
    if (o > 0) { acc += o * FOCUS_FIT[load][b.band]; covered += o; }
  });
  acc += Math.max(0, total - covered) * FOCUS_FIT_UNBANDED;
  return acc / total;
}

/** The kind of time most of [startMs, endMs) is, or null. */
function focusBandOf(shape, startMs, endMs) {
  if (!shape) return null;
  var by = {};
  (shape.bands || []).forEach(function (b) {
    var o = Math.min(endMs, b.endMs) - Math.max(startMs, b.startMs);
    if (o > 0) by[b.band] = (by[b.band] || 0) + o;
  });
  var best = null;
  FOCUS_BANDS.forEach(function (k) { if (by[k] && (!best || by[k] > by[best])) best = k; });
  return best;
}

/* ── the focus log: when Focus time happened ──────────────────────────────────────────────────────────────────── */
/* FOCUSLOG:<yyyy-mm> { d: { "<day>": { h: { "<hour>": min }, b: { hard|steady|light|none: min } } } }: the minutes
   Focus logged, by the hour of the day they ran in and the kind of time they were (the band the app showed, sent by
   Focus with the minutes). The study log (STUDYLOG) keeps how much and on what; this keeps when. Stored through the
   split store (erSplitValue), so a month is never too large to keep. Kept FOCUSLOG_KEEP_MONTHS. */
function _fdProps() { return (typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null; }
function _fdLogPrefix() {
  return (typeof Clock !== 'undefined' && Clock.isSimulation && Clock.isSimulation()) ? 'FOCUSLOG_SIM:' : FOCUSLOG_PREFIX;
}
function _fdMonth(ms) { var d = new Date(ms); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); }
function _fdLogRead(props, key) {
  var text = (typeof erJoinValue === 'function') ? erJoinValue(function (k) { return props.getProperty(k); }, key) : props.getProperty(key);
  if (!text) return { d: {} };
  try { var r = JSON.parse(text); if (r && typeof r === 'object' && r.d && typeof r.d === 'object') return r; } catch (e) {}
  return { d: {} };
}
function _fdLogWrite(props, key, rec) {
  var oldParts = (typeof erPartKeys === 'function') ? erPartKeys(key, props.getProperty(key)) : [];
  var text = JSON.stringify(rec);
  var parts = (typeof erSplitValue === 'function') ? erSplitValue(key, text, {}) : (function () { var o = {}; o[key] = text; return o; })();
  Object.keys(parts).forEach(function (k) { props.setProperty(k, parts[k]); });
  oldParts.forEach(function (k) { if (!parts.hasOwnProperty(k)) props.deleteProperty(k); });
}
function _fdBump(map, k, minutes) {
  var v = Math.round(((map[k] || 0) + minutes) * 10) / 10;
  if (v > 0.05) map[k] = v; else delete map[k];
}
function _fdLogPrune(props, nowMs) {
  var cutoff = new Date(nowMs); cutoff.setDate(1); cutoff.setMonth(cutoff.getMonth() - FOCUSLOG_KEEP_MONTHS);
  var oldest = _fdMonth(cutoff.getTime()), prefix = _fdLogPrefix();
  props.getKeys().forEach(function (k) {
    if (k.indexOf(prefix) !== 0) return;
    var month = k.substring(prefix.length).split('#')[0];
    if (month < oldest) props.deleteProperty(k);
  });
}

/**
 * Focus minutes that ran up to `atMs`: spread over the hours (and days) they fell in, under `band` (hard, steady,
 * light; anything else is "none"). Returns the minutes logged.
 */
function focusLogAdd(atMs, minutes, band) {
  var props = _fdProps();
  minutes = Math.round(Number(minutes) || 0);
  if (!props || !(minutes > 0) || !isFinite(atMs)) return 0;
  var kind = FOCUS_LOADS[band] === true ? band : 'none';
  var startMs = atMs - minutes * FD_MIN, cur = startMs, byKey = {};
  while (cur < atMs) {
    var d = new Date(cur);
    var hourEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    var segEnd = Math.min(atMs, hourEnd);
    var key = _fdLogPrefix() + _fdMonth(cur);
    (byKey[key] = byKey[key] || []).push({ day: String(d.getDate()), hour: String(d.getHours()), min: (segEnd - cur) / FD_MIN });
    cur = segEnd;
  }
  Object.keys(byKey).forEach(function (key) {
    var isNew = !props.getProperty(key);
    var rec = _fdLogRead(props, key);
    byKey[key].forEach(function (x) {
      var row = rec.d[x.day] || (rec.d[x.day] = { h: {}, b: {} });
      _fdBump(row.h, x.hour, x.min);
      _fdBump(row.b, kind, x.min);
    });
    _fdLogWrite(props, key, rec);
    if (isNew) _fdLogPrune(props, atMs);
  });
  return minutes;
}

/**
 * Take minutes back out of one day's Focus log (a correction, correct_focus_minutes). Removed from `hours` (an array of
 * hours of the day) when given, else from every hour of the day, in proportion to what each holds; the day's kinds
 * (bands) give up the same minutes in proportion, so hours and kinds still add up. Never below 0. Returns the minutes removed.
 */
function focusLogRemove(dayMs, minutes, hours) {
  var props = _fdProps();
  minutes = Number(minutes) || 0;
  if (!props || !(minutes > 0) || !isFinite(dayMs)) return 0;
  var key = _fdLogPrefix() + _fdMonth(dayMs);
  var rec = _fdLogRead(props, key);
  var dayKey = String(new Date(dayMs).getDate());
  var row = rec.d[dayKey];
  if (!row || !row.h) return 0;
  var only = Array.isArray(hours) && hours.length ? hours.map(function (h) { return String(Number(h)); }) : null;
  var cands = Object.keys(row.h).filter(function (h) { return !only || only.indexOf(h) >= 0; });
  var total = 0;
  cands.forEach(function (h) { total += Number(row.h[h]) || 0; });
  if (!(total > 0)) return 0;
  var take = Math.min(minutes, total), share = take / total;
  cands.forEach(function (h) { _fdBump(row.h, h, -(Number(row.h[h]) || 0) * share); });
  var bTotal = 0;
  Object.keys(row.b || {}).forEach(function (b) { bTotal += Number(row.b[b]) || 0; });
  if (bTotal > 0) {
    var bShare = Math.min(1, take / bTotal);
    Object.keys(row.b).forEach(function (b) { _fdBump(row.b, b, -(Number(row.b[b]) || 0) * bShare); });
  }
  if (!Object.keys(row.h).length) delete rec.d[dayKey];
  _fdLogWrite(props, key, rec);
  return take;
}

/** Days in [fromMs, toMs], oldest first: { dayMs, hours: {hour: min}, bands: {band: min} }. A pure read. */
function readFocusLog(fromMs, toMs) {
  var props = _fdProps(), out = [], cache = {};
  if (!props) return out;
  var d = new Date(fromMs); d.setHours(0, 0, 0, 0);
  for (var guard = 0; d.getTime() <= toMs && guard < 400; guard++) {
    var key = _fdLogPrefix() + _fdMonth(d.getTime());
    if (!cache[key]) cache[key] = _fdLogRead(props, key);
    var row = cache[key].d[String(d.getDate())] || { h: {}, b: {} };
    out.push({ dayMs: d.getTime(), hours: row.h || {}, bands: row.b || {} });
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/* ── the experiment: one change a week ────────────────────────────────────────────────────────────────────────── */
/* FOCUS_EXPERIMENT { cur: { lever, label, startMs } | null, past: [{ lever, label, startMs, endMs }] }. Only the dates
   are stored: what each week gave is read from the study log every time it is shown, so a late log still counts. */
function _fdExpRead() {
  var props = _fdProps();
  var rec = null;
  try { rec = JSON.parse((props && props.getProperty(FOCUS_EXPERIMENT_KEY)) || 'null'); } catch (e) { rec = null; }
  if (!rec || typeof rec !== 'object') rec = {};
  return { cur: rec.cur && rec.cur.lever ? rec.cur : null, past: Array.isArray(rec.past) ? rec.past.filter(function (p) { return p && p.lever; }) : [] };
}
function _fdLever(id) {
  for (var i = 0; i < FOCUS_LEVERS.length; i++) if (FOCUS_LEVERS[i].id === id) return FOCUS_LEVERS[i];
  return null;
}
function _fdNow() { return (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now(); }

/**
 * focus_experiment { op: 'start', lever, label? } | { op: 'stop' }: start a week of one change (ending the one before
 * it) or end the current one. The result is never stored; the report measures it from the log.
 */
function focusExperiment(params) {
  params = params || {};
  var props = _fdProps();
  if (!props) return { status: 'error', message: 'No store.' };
  var nowMs = _fdNow();
  var rec = _fdExpRead();
  var op = String(params.op || '').toLowerCase();
  if (op === 'start') {
    var lever = _fdLever(String(params.lever || ''));
    if (!lever) return { status: 'error', message: 'Pick one of the changes: ' + FOCUS_LEVERS.map(function (l) { return l.id; }).join(', ') + '.' };
    var label = String(params.label || '').trim().slice(0, 80);
    if (lever.id === 'custom' && !label) return { status: 'error', message: 'Say what you will change.' };
    if (rec.cur) rec.past.unshift({ lever: rec.cur.lever, label: rec.cur.label || null, startMs: rec.cur.startMs, endMs: nowMs });
    rec.cur = { lever: lever.id, label: label || null, startMs: nowMs };
  } else if (op === 'stop') {
    if (!rec.cur) return { status: 'error', message: 'No change is being tried.' };
    rec.past.unshift({ lever: rec.cur.lever, label: rec.cur.label || null, startMs: rec.cur.startMs, endMs: nowMs });
    rec.cur = null;
  } else {
    return { status: 'error', message: 'op must be start or stop.' };
  }
  rec.past = rec.past.slice(0, FOCUS_EXPERIMENT_KEEP);
  props.setProperty(FOCUS_EXPERIMENT_KEY, JSON.stringify(rec));
  return { status: 'success', action: 'focus_experiment', experiment: _fdExperimentView(nowMs) };
}

/* Focus minutes a day over the whole days of [fromMs, toMs): { avgMin, days }. Days with nothing count as 0. */
function _fdFocusAvg(fromMs, toMs) {
  if (!(toMs > fromMs) || typeof readStudyLog !== 'function') return { avgMin: null, days: 0 };
  var rows = readStudyLog(fromMs, toMs - 1);
  if (!rows.length) return { avgMin: null, days: 0 };
  var sum = rows.reduce(function (n, r) { return n + (Number(r.bySource && r.bySource.focus) || 0); }, 0);
  return { avgMin: Math.round(sum / rows.length), days: rows.length };
}

/* Each experiment with its week and the week before it, measured from the study log's Focus minutes. */
function _fdExperimentView(nowMs) {
  var rec = _fdExpRead();
  var today = _fdDayStart(nowMs);
  var measure = function (e, running) {
    var s0 = _fdDayStart(e.startMs);
    var end = running ? today : Math.min(today, _fdDayStart(e.endMs) + FD_DAY);
    var trialEnd = Math.min(end, s0 + 2 * FOCUS_EXPERIMENT_DAYS * FD_DAY);
    var base = _fdFocusAvg(s0 - FOCUS_EXPERIMENT_DAYS * FD_DAY, s0);
    var trial = _fdFocusAvg(s0, trialEnd);
    var lever = _fdLever(e.lever) || { label: e.lever, how: '' };
    return { lever: e.lever, label: e.label || lever.label, how: lever.how, startMs: e.startMs, endMs: running ? null : e.endMs,
      day: Math.floor((today - s0) / FD_DAY) + 1, baselineMin: base.avgMin, baselineDays: base.days, trialMin: trial.avgMin, trialDays: trial.days };
  };
  return { cur: rec.cur ? measure(rec.cur, true) : null, past: rec.past.map(function (p) { return measure(p, false); }), levers: FOCUS_LEVERS, weekDays: FOCUS_EXPERIMENT_DAYS };
}

/* ── the report ───────────────────────────────────────────────────────────────────────────────────────────────── */

/* The two hours in a row with the most focus, and every hour with at least 60% of the best hour's. */
function _fdPeak(hours) {
  var best = -1, at = null;
  for (var h = 0; h < 23; h++) { var v = hours[h] + hours[h + 1]; if (v > best) { best = v; at = h; } }
  var top = Math.max.apply(null, hours);
  if (!(top > 0)) return null;
  var strong = [];
  hours.forEach(function (v, h2) { if (v >= 0.6 * top) strong.push(h2); });
  return { fromHour: at, toHour: at + 2, strongHours: strong };
}

/**
 * get_focus_report { days?: 7..90 (28) }: { days: [{ dayMs, focusMin, otherMin, bands }], hours: [24], avgMin,
 * avgDays, bestMin, bestDayMs, peak, sinceMs (the first day the log has when-data), experiment, settings, on }.
 * Focus minutes are the study log's Focus source (what Focus timed), never a planned block. A pure read.
 */
function getFocusReport(params) {
  params = params || {};
  var nowMs = _fdNow();
  var n = Math.max(7, Math.min(90, parseInt(params.days, 10) || 28));
  var today = _fdDayStart(nowMs);
  var from = new Date(today); from.setDate(from.getDate() - (n - 1));
  var study = (typeof readStudyLog === 'function') ? readStudyLog(from.getTime(), today + FD_DAY - 1) : [];
  var when = readFocusLog(from.getTime(), today + FD_DAY - 1);
  var whenBy = {};
  when.forEach(function (w) { whenBy[w.dayMs] = w; });
  var hours = [];
  for (var h = 0; h < 24; h++) hours.push(0);
  var sinceMs = null;
  var days = study.map(function (r) {
    var focus = Math.round(Number(r.bySource && r.bySource.focus) || 0);
    var w = whenBy[r.dayMs] || { hours: {}, bands: {} };
    Object.keys(w.hours).forEach(function (k) { var hh = parseInt(k, 10); if (hh >= 0 && hh < 24) hours[hh] += Number(w.hours[k]) || 0; });
    if (sinceMs === null && Object.keys(w.hours).length) sinceMs = r.dayMs;
    var bands = {};
    Object.keys(w.bands).forEach(function (k) { bands[k] = Math.round(Number(w.bands[k]) || 0); });
    return { dayMs: r.dayMs, focusMin: focus, otherMin: Math.max(0, Math.round((Number(r.total) || 0) - focus)), bands: bands };
  });
  hours = hours.map(function (v) { return Math.round(v); });
  // the last whole week, from the first day anything was focused (before that the app was not timing)
  var whole = days.filter(function (d) { return d.dayMs < today; });
  var first = -1;
  for (var i = 0; i < whole.length; i++) if (whole[i].focusMin > 0) { first = i; break; }
  var week = first < 0 ? [] : whole.slice(Math.max(first, whole.length - 7));
  var best = null;
  whole.forEach(function (d) { if (d.focusMin > 0 && (!best || d.focusMin > best.focusMin)) best = d; });
  var policies = (typeof buildPlannerPolicyBag === 'function') ? (function () { try { return buildPlannerPolicyBag(); } catch (e) { return null; } })() : null;
  return {
    status: 'success', action: 'get_focus_report',
    days: days, hours: hours, sinceMs: sinceMs,
    avgMin: week.length ? Math.round(week.reduce(function (s, d) { return s + d.focusMin; }, 0) / week.length) : null,
    avgDays: week.length,
    bestMin: best ? best.focusMin : null, bestDayMs: best ? best.dayMs : null,
    peak: _fdPeak(hours),
    experiment: _fdExperimentView(nowMs),
    on: focusDayOn(policies),
    settings: {
      resetOn: _fdBool(_fdSetting(policies, 'FOCUS_RESET', true)),
      resetAtH: _fdNum(policies, 'FOCUS_RESET_AT', 11.75),
      resetMin: _fdNum(policies, 'FOCUS_RESET_MIN', 90),
      hardBeforeMin: _fdNum(policies, 'FOCUS_HARD_BEFORE_MIN', 225),
      hardAfterMin: _fdNum(policies, 'FOCUS_HARD_AFTER_MIN', 90),
      lightLastMin: _fdNum(policies, 'FOCUS_LIGHT_LAST_MIN', 60),
      caffeineHours: _fdNum(policies, 'FOCUS_CAFFEINE_HOURS', 8)
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { taskLoadOf: taskLoadOf, focusDayShape: focusDayShape, focusDaysBetween: focusDaysBetween, focusFitOf: focusFitOf,
    focusBandOf: focusBandOf, focusDayFixedBusy: focusDayFixedBusy, FOCUS_FIT: FOCUS_FIT };
}
