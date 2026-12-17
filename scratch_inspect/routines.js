/* ROUTINES (S08a): the study app's daily review and weekly check-in, kept by StudyFlow so the planner can place them.
   ROUTINE:<id> = { id, kind: 'review'|'checkin', cadence: 'daily'|'weekly', day?: 0-6 (Sunday 0), preferredTime?: 'HH:MM',
                    minutes, minutesToday?, todayKey? }
   minutes 0 means no block. minutesToday (with todayKey, a local YYYY-MM-DD) is the study app's figure for that one day
   (harness_sync.routines); every other day the routine's own minutes apply. A preferred time must keep the block inside
   the waking day, 07:20-23:20 (the planner's sleep rule, which routines never override). */

var ROUTINE_PREFIX = 'ROUTINE:';
var ROUTINE_KINDS = { review: 1, checkin: 1 };
var ROUTINE_CADENCES = { daily: 1, weekly: 1 };
var ROUTINE_DAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
var ROUTINE_MAX_MIN = 180;

function _rtProps() { return PropertiesService.getScriptProperties(); }
function _rtParse(raw) { try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }

function _rtDay(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' || /^[0-6]$/.test(String(v))) { var n = Number(v); return n >= 0 && n <= 6 ? n : NaN; }
  var d = ROUTINE_DAYS[String(v).trim().toLowerCase()];
  return d === undefined ? NaN : d;
}

function _rtClock(s) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  var h = Number(m[1]), mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

function routineList() {
  var all = _rtProps().getProperties(), out = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(ROUTINE_PREFIX) !== 0) return;
    var r = _rtParse(all[k]);
    if (r && r.id) out.push(r);
  });
  out.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  return out;
}

function routinesGet() {
  return { status: 'success', routines: routineList() };
}

/* The minutes a routine takes on a local day ('YYYY-MM-DD'): the study app's figure for that day, else its own. */
function routineMinutes(r, dayKey) {
  if (!r) return 0;
  if (r.todayKey && r.todayKey === dayKey && typeof r.minutesToday === 'number') return r.minutesToday;
  return Number(r.minutes) || 0;
}

function _rtDayKey(ms) {
  var d = new Date(ms);
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}

/* routine_set { id, kind, cadence, day?, preferredTime?, minutes, dryRun? }: one routine, replaced whole when the id exists. */
function routineSet(p) {
  p = p || {};
  var id = String(p.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40);
  if (!id) return { status: 'error', message: 'id is required' };
  var kind = String(p.kind || '').trim().toLowerCase();
  if (!ROUTINE_KINDS[kind]) return { status: 'error', message: "kind must be 'review' or 'checkin'" };
  var cadence = String(p.cadence || '').trim().toLowerCase();
  if (!ROUTINE_CADENCES[cadence]) return { status: 'error', message: "cadence must be 'daily' or 'weekly'" };
  var minutes = Number(p.minutes);
  if (!isFinite(minutes) || minutes < 0 || minutes > ROUTINE_MAX_MIN) return { status: 'error', message: 'minutes must be between 0 and ' + ROUTINE_MAX_MIN + ' (0 means no block)' };
  minutes = Math.round(minutes);
  var day = _rtDay(p.day);
  if (day !== null && isNaN(day)) return { status: 'error', message: 'day must be a weekday name or 0-6 (Sunday 0)' };
  if (cadence === 'weekly' && day === null) return { status: 'error', message: 'a weekly routine needs a day' };
  var rec = { id: id, kind: kind, cadence: cadence, minutes: minutes };
  if (cadence === 'weekly') rec.day = day;
  if (p.preferredTime !== undefined && p.preferredTime !== '') {
    var at = _rtClock(p.preferredTime);
    if (at === null) return { status: 'error', message: 'preferredTime must be HH:MM' };
    if (at < 7 * 60 + 20 || at + minutes > 23 * 60 + 20) return { status: 'error', message: 'preferredTime must keep the routine inside 07:20-23:20 (sleep hours are never used)' };
    rec.preferredTime = ('0' + Math.floor(at / 60)).slice(-2) + ':' + ('0' + (at % 60)).slice(-2);
  }
  var old = _rtParse(_rtProps().getProperty(ROUTINE_PREFIX + id));
  if (old && old.todayKey && typeof old.minutesToday === 'number') { rec.minutesToday = old.minutesToday; rec.todayKey = old.todayKey; }
  var words = (old ? 'change ' : 'add ') + kind + ' ' + id + ': ' + cadence + (rec.day !== undefined ? ' on day ' + rec.day : '') + ', ' + minutes + ' min' + (rec.preferredTime ? ' at ' + rec.preferredTime : '');
  if (p.dryRun === true || p.dryRun === 'true') return { status: 'preview', changes: [words], routine: rec };
  _rtProps().setProperty(ROUTINE_PREFIX + id, JSON.stringify(rec));
  return { status: 'success', changed: true, changes: [words], routine: rec };
}

/* harness_sync.routines: [{ id, minutesToday }] sets today's minutes for a routine that exists (an unknown id is said). */
function routinesFromSync(list, apply, changes) {
  var today = _rtDayKey(Clock.now().getTime());
  list.forEach(function (it) {
    var id = String((it && it.id) || '').trim().toLowerCase();
    var r = _rtParse(_rtProps().getProperty(ROUTINE_PREFIX + id));
    if (!r) { changes.push('routine "' + (it && it.id) + '": not found, nothing changed'); return; }
    var mins = Number(it.minutesToday);
    if (!isFinite(mins) || mins < 0 || mins > ROUTINE_MAX_MIN) { changes.push('routine ' + id + ': minutesToday must be 0-' + ROUTINE_MAX_MIN + ', left alone'); return; }
    mins = Math.round(mins);
    changes.push('routine ' + id + ' today: ' + routineMinutes(r, today) + ' -> ' + mins + ' min');
    if (!apply) return;
    r.minutesToday = mins; r.todayKey = today;
    _rtProps().setProperty(ROUTINE_PREFIX + id, JSON.stringify(r));
  });
}

/* S08b: the routines due in [fromMs, toMs) as busy time for the planner (the focus-day precedent: synthetic events the
   placer plans around; nothing is written to the calendar). Each goes in the day's whitespace: at its preferred time
   when that is free, else the first gap that fits in the day window, else in the evening before bed. Never in sleep
   hours, never on a fixed event or another routine, minutes 0 means no block, no gap means no block. */
function routinePlanningEvents(fromMs, toMs, events, policies) {
  var out = [], routines = routineList().filter(function (r) { return r.kind && r.cadence; });
  if (!routines.length) return out;
  routines.sort(function (a, b) { return (a.preferredTime ? 0 : 1) - (b.preferredTime ? 0 : 1); });
  var MIN = 60000;
  for (var d = new Date(fromMs), d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()); d0.getTime() < toMs; d0 = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + 1)) {
    var dayMs = d0.getTime(), key = _rtDayKey(dayMs);
    var win = dayWindowFor(dayMs, policies);
    var wakeMin = win.wake && win.wake.enforced ? win.wake.wakeMin : 7 * 60 + 20;
    var bedMin = win.wake && win.wake.enforced ? win.wake.bedMin : 23 * 60 + 20;
    var lo = Math.max(dayMs + wakeMin * MIN, fromMs), hi = dayMs + bedMin * MIN;
    var busy = (events || []).filter(function (e) { return e && !e.isStudyBlock && e.endMs > lo && e.startMs < hi; })
      .map(function (e) { return { startMs: e.startMs, endMs: e.endMs }; });
    routines.forEach(function (r) {
      if (r.cadence === 'weekly' && r.day !== d0.getDay()) return;
      var mins = routineMinutes(r, key), len = mins * MIN;
      if (!(mins > 0)) return;
      var free = function (a, b) { return _fdFree(Math.max(a, lo), Math.min(b, hi), busy).filter(function (s) { return s.endMs - s.startMs >= len; }); };
      var start = null;
      if (r.preferredTime) {
        var at = _rtClock(r.preferredTime), s0 = dayMs + at * MIN;
        if (s0 >= lo && s0 + len <= hi && !busy.some(function (e) { return e.startMs < s0 + len && e.endMs > s0; })) start = s0;
      }
      if (start === null) {
        var gaps = free(win.startMs, win.endMs);
        if (!gaps.length) gaps = free(win.endMs, win.eveningEndMs);
        if (gaps.length) start = gaps[0].startMs;
      }
      if (start === null) return;
      busy.push({ startMs: start, endMs: start + len });
      out.push({ id: 'routine:' + r.id + ':' + key, title: r.kind === 'review' ? 'Review' : 'Check-in', startMs: start, endMs: start + len,
        isStudyBlock: false, focusDay: 'routine', routineKind: r.kind, lastUpdatedMs: 0 });
    });
  }
  out.sort(function (a, b) { return a.startMs - b.startMs; });
  return out;
}
