/* Shared world for the overhaul probes. Loads the REAL backend files into one vm scope (Apps Script
   runs every file in one global scope, so this is the faithful shape) against in-memory Apps Script
   services that COUNT what they are asked.

     const { makeWorld } = require('./_kit');
     const w = makeWorld({ now: new Date(2026, 9, 5, 9, 0) });
     w.call('pruneOldSessionHistory', 7);
     w.store            // the Properties store
     w.reads            // { get, getAll, set, del } counters, resettable with w.resetReads()
     w.cal.events       // the calendar
     w.snapshot()       // deep copy of the store, for before/after equality ("reads are pure")

   Rules for probes (see docs/overhaul/RESUME.md): run from the repo root; a probe exits non-zero on
   failure and prints one line per assertion; a probe for an item that is not fixed yet is EXPECTED red.

   Not a mock of the subject: only the Google services are stubbed. Session/task/policy code is the
   real code, so a probe measures the shipped behaviour and not a fixture. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.join(__dirname, '..', '..');
// SF_INSPECT=<dir> runs the worlds on another copy of the backend (e.g. scratch/gas_push, the stripped push folder: speed S5)
const INSPECT = process.env.SF_INSPECT ? path.resolve(process.env.SF_INSPECT) : path.join(REPO, 'scratch_inspect');
process.env.TZ = process.env.TZ || 'Europe/Stockholm';

const DEFAULT_FILES = [
  'rules.js', 'course_matcher.js', 'slots.js', 'module4_whitespace.js', 'module4_capacity.js',
  'assignment_state.js', 'module5b_debt.js', 'scheduling_engine.js', 'module6_triggers.js',
  'module5c_hud.js', 'module5a_reflections.js', 'module1_timeedit.js', 'module2_generator.js',
  'module3_sync.js', 'module3_injector.js', 'quick_task.js'
];

/* New backend files join the default world as they are created (P2-1 added entity_registry.js). Conditional on
   existence so that a probe written BEFORE its file goes red on its own assertions instead of breaking the
   load of every other probe. */
['study_now.js', 'entity_registry.js', 'classifier.js', 'triage.js', 'migrations.js', 'placement.js', 'plan_explainer.js', 'reversible.js', 'calendar_mirror.js', 'passport_model.js', 'passport_state.js', 'passport_attention.js', 'exam_plan.js', 'work_graph.js', 'progress.js', 'moments.js', 'focus_day.js', 'harness_sync.js', 'routines.js', 'action_catalog_data.js'].forEach((f) => { if (fs.existsSync(path.join(INSPECT, f)) && DEFAULT_FILES.indexOf(f) < 0) DEFAULT_FILES.push(f); });

function makeEvent(cal, rec) {
  const e = {
    _rec: rec,
    getId: () => rec.id,
    getTitle: () => rec.title,
    setTitle: (t) => { rec.title = String(t); return e; },
    getStartTime: () => new Date(rec.startMs),
    getEndTime: () => new Date(rec.endMs),
    setTime: (s, en) => { rec.startMs = s.getTime(); rec.endMs = en.getTime(); return e; },
    isAllDayEvent: () => !!rec.allDay,
    // Apps Script: makes it an all-day event on that date
    setAllDayDate: (d) => { const s = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); rec.startMs = s; rec.endMs = s + 86400000; rec.allDay = true; return e; },
    getAllDayStartDate: () => new Date(rec.startMs),
    getDescription: () => rec.description || '',
    setDescription: (d) => { rec.description = String(d); return e; },
    getLocation: () => rec.location || '',
    setLocation: (l) => { rec.location = String(l); return e; },
    getColor: () => rec.color || '',
    setColor: (c) => { rec.color = c; return e; },
    getLastUpdated: () => new Date(rec.updatedMs || rec.startMs),
    getTag: (k) => (rec.tags || {})[k] || null,
    setTag: (k, v) => { (rec.tags = rec.tags || {})[k] = String(v); return e; },
    removeAllReminders: () => e,
    addPopupReminder: () => e,
    addEmailReminder: () => e,
    setTransparency: (v) => { rec.transparency = v; return e; },
    setVisibility: (v) => { rec.visibility = v; return e; },
    getGuestList: () => [],
    isRecurringEvent: () => false,
    deleteEvent: () => { cal._delete(rec.id); }
  };
  return e;
}

function makeCalendar() {
  const cal = { events: [], created: [], deleted: [], _seq: 0 };
  cal._delete = (id) => {
    const i = cal.events.findIndex((r) => r.id === id);
    if (i >= 0) { cal.deleted.push(cal.events[i]); cal.events.splice(i, 1); }
  };
  cal.add = (title, startMs, endMs, extra) => {
    const rec = Object.assign({ id: 'ev' + (++cal._seq), title, startMs, endMs }, extra || {});
    cal.events.push(rec);
    return rec;
  };
  cal.api = {
    getEvents: (s, e) => cal.events
      .filter((r) => r.startMs < e.getTime() && r.endMs > s.getTime())
      .map((r) => makeEvent(cal, r)),
    getEventById: (id) => {
      const r = cal.events.find((x) => x.id === id);
      return r ? makeEvent(cal, r) : null;
    },
    createEvent: (title, s, e, opts) => {
      const rec = cal.add(title, s.getTime(), e.getTime(), { description: (opts && opts.description) || '', location: (opts && opts.location) || '' });
      cal.created.push(rec);
      return makeEvent(cal, rec);
    },
    createAllDayEvent: (title, d, opts) => {
      const rec = cal.add(title, d.getTime(), d.getTime() + 86400000, { allDay: true, description: (opts && opts.description) || '' });
      cal.created.push(rec);
      return makeEvent(cal, rec);
    },
    getName: () => 'probe-calendar',
    getId: () => 'probe@calendar'
  };
  return cal;
}

/**
 * opts.now        Date used by the fixed clock (default Mon 5 Oct 2026 09:00 local)
 * opts.files      backend files to load, in order (default DEFAULT_FILES)
 * opts.realClock  true = leave the backend's own Clock in place (so property reads by Clock are counted)
 * opts.props      initial Properties content (plain object of strings)
 * opts.locks      'ok' (default) | 'busy' (tryLock returns false) -- to prove a mutator takes the lock
 */
function makeWorld(opts) {
  opts = opts || {};
  const now = opts.now || new Date(2026, 9, 5, 9, 0, 0);
  const files = opts.files || DEFAULT_FILES;
  const store = Object.assign({}, opts.props || {});
  const reads = { get: 0, getAll: 0, set: 0, del: 0 };
  const lockLog = { tryLock: 0, waitLock: 0, release: 0, held: 0 };
  const cal = makeCalendar();
  const cache = {};

  const props = {
    getProperty: (k) => { reads.get++; return k in store ? store[k] : null; },
    setProperty: (k, v) => { reads.set++; store[k] = String(v); },
    setProperties: (obj, deleteOthers) => {
      reads.set++;
      if (deleteOthers) for (const k of Object.keys(store)) delete store[k];
      for (const k in obj) store[k] = String(obj[k]);
    },
    deleteProperty: (k) => { reads.del++; delete store[k]; },
    getKeys: () => Object.keys(store),
    getProperties: () => { reads.getAll++; return Object.assign({}, store); },
    deleteAllProperties: () => { for (const k of Object.keys(store)) delete store[k]; }
  };

  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Logger: { log: () => {} },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        const o = { timeZone: tz || 'Europe/Stockholm', hour12: false };
        if (fmt === 'HH:mm') return new Intl.DateTimeFormat('sv-SE', Object.assign({ hour: '2-digit', minute: '2-digit' }, o)).format(d);
        return new Intl.DateTimeFormat('sv-SE', o).format(d).slice(0, 10);
      },
      /* bytes or text in, like Apps Script's Blob; gzip/ungzip/base64Decode so a compressed cache entry round-trips (Q56) */
      newBlob: (v, type) => { const b = (Buffer.isBuffer(v) || Array.isArray(v) || v instanceof Uint8Array) ? Buffer.from(v) : Buffer.from(String(v), 'utf8'); return { getBytes: () => b, getDataAsString: () => b.toString('utf8'), getContentType: () => type || null }; },
      base64Encode: (s) => ((Buffer.isBuffer(s) || Array.isArray(s) || s instanceof Uint8Array) ? Buffer.from(s) : Buffer.from(String(s))).toString('base64'),
      base64Decode: (s) => Buffer.from(String(s), 'base64'),
      gzip: (blob) => { const z = require('zlib').gzipSync(Buffer.from(blob.getBytes())); return { getBytes: () => z, getDataAsString: () => z.toString('utf8') }; },
      ungzip: (blob) => { const u = require('zlib').gunzipSync(Buffer.from(blob.getBytes())); return { getBytes: () => u, getDataAsString: () => u.toString('utf8') }; },
      computeDigest: () => [1, 2, 3],
      sleep: () => {}
    },
    Session: { getScriptTimeZone: () => 'Europe/Stockholm', getActiveUser: () => ({ getEmail: () => 'probe@local' }) },
    PropertiesService: { getScriptProperties: () => props, getUserProperties: () => props, getDocumentProperties: () => props },
    CacheService: { getScriptCache: () => ({
      /* Apps Script refuses a value over 100 KB ("Argument too large"); the kit used to take anything, which hid that the
         35-day cockpit (~160 KB) was never cached on production (Q56) */
      get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { if (Buffer.byteLength(String(v), 'utf8') > 100 * 1024) throw new Error('Argument too large: value'); cache[k] = String(v); },
      remove: (k) => { delete cache[k]; }, removeAll: () => { for (const k in cache) delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({
      tryLock: () => { lockLog.tryLock++; if (opts.locks === 'busy') return false; lockLog.held++; return true; },
      waitLock: () => { lockLog.waitLock++; lockLog.held++; },
      releaseLock: () => { lockLog.release++; lockLog.held--; },
      hasLock: () => lockLog.held > 0 }) },
    CalendarApp: { getDefaultCalendar: () => cal.api, getCalendarById: () => cal.api, getAllCalendars: () => [cal.api] },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({ getContent: () => '' }) }) },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create: () => {} }) }) }) }),
                 deleteTrigger: () => {} },
    UrlFetchApp: { fetch: () => { throw new Error('probe world makes no network calls'); } },
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Map, Set, Symbol, Promise,
    parseInt, parseFloat, isNaN, isFinite, Error, TypeError, encodeURIComponent, decodeURIComponent,
    Intl
  };
  vm.createContext(ctx);
  /* PIN_NOW=<ms or ISO>: the world's own Date (the "real clock" the backend sometimes reads) stands at that instant, for a
     sweep of the probes across hours (2026-10-02: F-21 went red only at Friday 08:45). See _pin_clock.js. */
  if (process.env.PIN_NOW) {
    const pinMs = /^\d+$/.test(process.env.PIN_NOW) ? Number(process.env.PIN_NOW) : Date.parse(process.env.PIN_NOW);
    vm.runInContext('(function(){ var R = Date, N = ' + pinMs + '; function F(a,b,c,d,e,f,g){ if (!(this instanceof F)) return new R(N).toString(); if (!arguments.length) return new R(N); if (arguments.length===1) return new R(a); return new R(a,b,c===undefined?1:c,d||0,e||0,f||0,g||0); } F.now = function(){ return N; }; F.UTC = R.UTC; F.parse = R.parse; F.prototype = R.prototype; Date = F; })()', ctx);
  }
  ctx.__cal = cal.api;
  ctx.__now = now;

  const loaded = [];
  const loadErrors = [];
  for (const f of files) {
    try {
      vm.runInContext(fs.readFileSync(path.join(INSPECT, f), 'utf8'), ctx, { filename: f });
      loaded.push(f);
    } catch (err) {
      loadErrors.push({ file: f, error: String(err && err.message || err) });
    }
  }

  const prelude = [
    'getActiveCalendar = function(){ return __cal; };',
    'isBudgetExceeded = function(){ return false; };'
  ];
  if (!opts.realClock) {
    prelude.push('Clock = { now: function(){ return new Date(__now.getTime()); }, isSimulation: function(){ return false; },'
      + ' getState: function(){ return {}; }, set: function(){}, reset: function(){},'
      + ' advanceMinutes: function(){}, advanceHours: function(){}, advanceToTime: function(){} };');
  }
  /* S06b: lectures are self-taught by default now; the older probes were written for a planner that gives every lecture a
     pre-read and review, so they run with the old default unless a probe asks for the real one (realLectureDefault). */
  if (!opts.realLectureDefault) prelude.push("if (typeof LECTURE_MODE_DEFAULT !== 'undefined') LECTURE_MODE_DEFAULT = 'attend';");
  vm.runInContext(prelude.join('\n'), ctx);

  let argSeq = 0;
  const world = {
    ctx, store, reads, cal, cache, lockLog, now, loaded, loadErrors,
    resetReads() { reads.get = reads.getAll = reads.set = reads.del = 0; },
    /* Call a backend function by name, exactly as production would. Throws what it throws. */
    call(name /* , ...args */) {
      const args = Array.prototype.slice.call(arguments, 1);
      const key = '__a' + (++argSeq);
      ctx[key] = args;
      try { return vm.runInContext(name + '.apply(null, ' + key + ')', ctx); }
      finally { delete ctx[key]; }
    },
    /* Same, but never throws: { ok, value } or { ok:false, error }. For probes that assert "does not throw". */
    tryCall(name) {
      try { return { ok: true, value: world.call.apply(world, arguments) }; }
      catch (err) { return { ok: false, error: String(err && err.stack || err) }; }
    },
    eval(code) { return vm.runInContext(code, ctx); },
    /* Serve a fixed body (or fn(url) -> body) for every UrlFetchApp.fetch, as HTTP 200. */
    setFetch(bodyOrFn) {
      ctx.__fetchBody = bodyOrFn;
      vm.runInContext('UrlFetchApp = { fetch: function(url){ var b = (typeof __fetchBody === "function") ? __fetchBody(url) : __fetchBody;'
        + ' return { getResponseCode: function(){ return 200; }, getContentText: function(){ return b; } }; } };', ctx);
    },
    /* Register a TimeEdit feed the way the app stores it. */
    addFeed(tag, url) {
      const cur = JSON.parse(store.CUSTOM_TIMEEDIT_FEEDS || '{}');
      cur[tag] = url || ('https://probe.invalid/' + tag + '.ics');
      store.CUSTOM_TIMEEDIT_FEEDS = JSON.stringify(cur);
    },
    has(name) { return vm.runInContext('typeof ' + name, ctx) === 'function'; },
    snapshot() { return JSON.parse(JSON.stringify(store)); },
    /* Keys whose value differs, appeared or vanished between two snapshots. */
    diff(a, b) {
      const out = { added: [], removed: [], changed: [] };
      for (const k of Object.keys(b)) { if (!(k in a)) out.added.push(k); else if (a[k] !== b[k]) out.changed.push(k); }
      for (const k of Object.keys(a)) if (!(k in b)) out.removed.push(k);
      return out;
    }
  };
  /* The app's default is to decide from evidence and ask nothing (UNKNOWN_POLICY "ignore", 2026-09-30). The probes of the
     question machinery (the Triage inbox, feed questions, deadline questions, "which exam") opt in to the setting that asks. */
  if (opts.askQuestions) world.tryCall('handleSaveSystemSettings', { policies: { unknown_policy: 'queue' } });
  return world;
}

/* A minimal RFC 5545 calendar from [{uid, summary, startMs, endMs, description?, location?}]. */
function icsCalendar(events, calName) {
  const z = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//probe//EN'];
  if (calName) out.push('X-WR-CALNAME:' + calName);
  for (const e of events) {
    out.push('BEGIN:VEVENT', 'UID:' + e.uid, 'DTSTART:' + z(e.startMs), 'DTEND:' + z(e.endMs),
      'SUMMARY:' + e.summary, 'DESCRIPTION:' + (e.description || ''), 'LOCATION:' + (e.location || ''), 'END:VEVENT');
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n');
}

/* Tiny assertion runner: one line per check, exit code 1 if any failed. */
function makeRunner(name) {
  const results = [];
  return {
    check(label, cond, detail) {
      results.push({ label, ok: !!cond });
      console.log((cond ? '  PASS ' : '  FAIL ') + label + (!cond && detail !== undefined ? '  -> ' + detail : ''));
    },
    done() {
      const bad = results.filter((r) => !r.ok).length;
      console.log((bad ? 'RED   ' : 'GREEN ') + name + '  (' + (results.length - bad) + '/' + results.length + ')');
      process.exitCode = bad ? 1 : 0;
    }
  };
}

/* The chunks of its task a study block holds (2026-09-28: a day's share of a task is one sitting): the session record
   the engine wrote says so (`parts`); a block written before that holds one. Titles carry no part number any more. */
function blockParts(w, e) {
  let rec = null;
  try { rec = w.call('getSessionRecord', e.id); } catch (err) { rec = null; }
  return rec && rec.parts > 0 ? rec.parts : 1;
}

/* Catch-up is placed only when the student books it (Q13, 2026-09-29). A probe about how booked catch-up is placed books
   every debt record first. */
function bookAllDebt(w) {
  const m = w.call('getSessionMap');
  Object.keys(m).forEach((k) => { const r = m[k]; if (r && (r.sessionType === 'manual_debt' || r.reflection === 'stuck')) w.call('upsertSessionRecord', k, { booked: true }); });
}

module.exports = { bookAllDebt, makeWorld, makeRunner, icsCalendar, blockParts, REPO, INSPECT, DEFAULT_FILES };
