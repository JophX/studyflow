/* ───────────────────────────────────────────────────────────────────────────
   THE PLUMBING. You should not need to edit this file.

   It does four things:
     1. stubs the Apps Script globals the backend expects
     2. loads scratch_inspect/*.js in-process, no deploy
     3. runs computeSchedule() and returns the plan
     4. checks the seventeen invariants against any plan (ten, plus seven P5-2 placement ones)

   Add your own scenarios in scratch/plan.js instead.
   ─────────────────────────────────────────────────────────────────────────── */
'use strict';

const path = require('path');
const REPO = path.join(__dirname, '..');
const INSPECT = path.join(REPO, 'scratch_inspect');

/* The engine's day grid is timezone-dependent by design, and a UTC machine has
   no DST transition to get wrong -- so a suite that does not force a zone is
   measuring nothing. Force it, and prove it took. */
process.env.TZ = process.env.TZ || 'Europe/Stockholm';

const HOUR = 3600000;
const DAY = 24 * HOUR;

// ── 1. Apps Script globals ──────────────────────────────────────────────────

let PROPS = {};
let CACHE = {};

globalThis.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in PROPS ? PROPS[k] : null),
    setProperty: (k, v) => { PROPS[k] = String(v); },
    deleteProperty: (k) => { delete PROPS[k]; },
    getProperties: () => Object.assign({}, PROPS),
    setProperties: (o) => { Object.assign(PROPS, o); }
  }),
  getUserProperties: () => globalThis.PropertiesService.getScriptProperties(),
  getDocumentProperties: () => globalThis.PropertiesService.getScriptProperties()
};
globalThis.Logger = { log: () => {} };
globalThis.Utilities = {
  formatDate: (d, tz, fmt) => {
    const opts = { timeZone: tz || 'Europe/Stockholm', hour12: false };
    if (fmt === 'HH:mm') return new Intl.DateTimeFormat('sv-SE', { ...opts, hour: '2-digit', minute: '2-digit' }).format(d);
    if (fmt === 'yyyy-MM-dd') return new Intl.DateTimeFormat('sv-SE', opts).format(d);
    return new Intl.DateTimeFormat('sv-SE', opts).format(d);
  },
  sleep: () => {},
  newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') }),
  base64Encode: (s) => Buffer.from(String(s)).toString('base64'),
  computeDigest: () => [1, 2, 3]
};
globalThis.Session = { getScriptTimeZone: () => 'Europe/Stockholm', getActiveUser: () => ({ getEmail: () => 'dev@local' }) };
globalThis.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {}, waitLock: () => {} }) };
globalThis.CacheService = {
  getScriptCache: () => ({
    get: (k) => (k in CACHE ? CACHE[k] : null),
    put: (k, v) => { CACHE[k] = String(v); },
    remove: (k) => { delete CACHE[k]; },
    removeAll: () => { CACHE = {}; }
  })
};
globalThis.HtmlService = { createTemplateFromFile: () => ({ evaluate: () => ({ getContent: () => '' }) }) };
globalThis.ScriptApp = { getProjectTriggers: () => [] };
globalThis.UrlFetchApp = { fetch: () => { throw new Error('the harness makes no network calls'); } };

/* The clock is fixed so a scenario is reproducible. Every scenario anchors on
   this, never on the real "now". */
let NOW = new Date('2026-10-05T05:30:00Z');   // Mon 5 Oct 2026, 07:30 local (CEST)
globalThis.Clock = {
  now: () => new Date(NOW.getTime()),
  getState: () => ({}),
  isSimulation: () => false,
  reset: () => {}
};

// ── 2. the calendar ─────────────────────────────────────────────────────────

/* A real Apps Script CalendarEvent, as far as the backend can tell. */
function makeEvent(id, title, startMs, endMs, allDay, isStudyBlock) {
  const e = {
    isStudyBlock: !!isStudyBlock,
    getId: () => id,
    getTitle: () => title,
    getStartTime: () => new Date(startMs),
    getEndTime: () => new Date(endMs),
    isAllDayEvent: () => !!allDay,
    getDescription: () => '',
    getLocation: () => '',
    deleteEvent: () => { EVENTS.delete(id); },
    setTime: () => e
  };
  return e;
}

let EVENTS = new Map();

function installCalendar() {
  const cal = {
    getEventById: (id) => EVENTS.get(id) || null,
    getEvents: (a, b) => {
      const from = a ? a.getTime() : -Infinity;
      const to = b ? b.getTime() : Infinity;
      return [...EVENTS.values()].filter((e) => {
        const s = e.getStartTime().getTime();
        const en = e.getEndTime().getTime();
        return s < to && en > from;
      });
    },
    createEvent: (title, start, end) => {
      const id = 'ev_' + (EVENTS.size + 1) + '_' + Math.random().toString(36).slice(2, 7);
      const e = makeEvent(id, title, start.getTime(), end.getTime(), false);
      EVENTS.set(id, e);
      return e;
    }
  };
  globalThis.CalendarApp = { getDefaultCalendar: () => cal };
  globalThis.getActiveCalendar = () => cal;
  return cal;
}

// ── 3. load the backend ─────────────────────────────────────────────────────

function loadBackend() {
  for (const f of ['rules.js', 'scheduling_engine.js', 'assignment_state.js', 'module6_triggers.js']) {
    Object.assign(globalThis, require(path.join(INSPECT, f)));
  }
}

// ── 4. the timetable ────────────────────────────────────────────────────────

/* A plausible Mon-Fri timetable: the whitespace the scheduler gets to fill. */
function weekdayLectures(anchorMs, weeks) {
  const d = new Date(anchorMs);
  d.setHours(0, 0, 0, 0);
  const monday = new Date(d);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));

  const out = [];
  const slot = (dayOffset, h, m, mins, title) => {
    const s = new Date(monday);
    s.setDate(s.getDate() + dayOffset);
    s.setHours(h, m, 0, 0);
    out.push({ title, startMs: s.getTime(), endMs: s.getTime() + mins * 60000 });
  };

  for (let w = 0; w < weeks; w++) {
    const o = w * 7;
    slot(o + 0, 8, 15, 105, 'Föreläsning Matris');
    slot(o + 0, 13, 15, 90, 'Övning Matris');
    slot(o + 1, 10, 0, 90, 'Föreläsning Fysik');
    slot(o + 2, 8, 15, 105, 'Föreläsning Matris');
    slot(o + 2, 15, 15, 90, 'Laboration Fysik');
    slot(o + 3, 10, 0, 90, 'Föreläsning Statistik');
    slot(o + 4, 8, 15, 105, 'Föreläsning Statistik');
  }
  return out;
}

// ── 5. the runner ───────────────────────────────────────────────────────────

function fresh() {
  PROPS = {};
  CACHE = {};
  EVENTS = new Map();
  const cal = installCalendar();
  if (typeof globalThis.invalidatePolicyCache === 'function') globalThis.invalidatePolicyCache();
  if (typeof globalThis.invalidateEventTypeCache === 'function') globalThis.invalidateEventTypeCache();
  return cal;
}

/* Put one event on the calendar. `id` is optional but pass it when you intend to
   feed the event back in as an existing block -- reconciliation matches on id,
   and a block whose id is not on the calendar reads as "the user deleted it". */
function addEvent(title, startMs, endMs, isStudyBlock, id) {
  const eid = id || ('x' + (EVENTS.size + 1) + '_' + Math.random().toString(36).slice(2, 6));
  const e = makeEvent(eid, title, startMs, endMs, false, isStudyBlock);
  EVENTS.set(eid, e);
  return e;
}

/* Put the timetable on the calendar so capacity and collision both see it. */
function putLectures(lectures) {
  const evs = [];
  lectures.forEach((l, i) => {
    const id = 'lec' + i;
    const e = makeEvent(id, l.title, l.startMs, l.endMs, false);
    EVENTS.set(id, e);
    evs.push(e);
  });
  return evs;
}

/* Run the real scheduler. This is the whole point of the kit: no reimplementation,
   no mock of the planner -- computeSchedule itself, on a state you control. */
/* The engine wants PLAIN objects -- {id, startMs, endMs, title, isStudyBlock} --
   not Apps Script CalendarEvents. Handing it the GAS shape produces an EMPTY
   calendar rather than an error: every `ev.startMs` reads undefined, no busy
   slot is ever recorded (buildCapacityVector:2077), the whole day is reported
   free, and the planner cheerfully puts blocks on top of lectures. Nothing
   throws. This bit the kit itself on its first run. */
function plainEvents() {
  return [...EVENTS.values()].map((e) => ({
    id: e.getId(),
    title: e.getTitle(),
    startMs: e.getStartTime().getTime(),
    endMs: e.getEndTime().getTime(),
    isStudyBlock: !!e.isStudyBlock
  }));
}

/* The plan as it stands AFTER the run: what was already on the calendar, minus
   what the engine deleted, plus what it added.
   `newBlocks` alone is NOT the plan. A run where everything is already in place
   correctly returns none -- and a renderer that shows only `newBlocks` makes a
   fully-satisfied plan look empty. That mistake was in this kit's first draft
   and made step 3 of the story appear to wipe the schedule. */
function fullPlan(existingBlocks, result) {
  const dead = new Set((result.deletions || []).map((d) => d.blockId));
  // a renumber (F-29) re-titles a kept block; apply it the way the write phase does
  const renum = {};
  (result.updates || []).forEach((u) => { if (u.newStatus === 'renumbered') renum[u.blockId] = u; });
  const kept = (existingBlocks || []).filter((b) => !dead.has(b.id))
    .map((b) => renum[b.id] ? Object.assign({}, b, { title: renum[b.id].title, chunkNumber: renum[b.id].chunkNumber }) : b);
  return kept.concat(result.newBlocks || []);
}

function runPlan(opts) {
  opts = opts || {};
  const nowMs = opts.nowMs || NOW.getTime();
  const horizonDays = opts.horizonDays || 21;
  const policies = opts.policies || globalThis.SE_DEFAULTS;
  const events = opts.events || plainEvents();

  const capacityVector = globalThis.buildCapacityVector(events, nowMs, horizonDays, policies);
  const tasks = (opts.tasks || []).map((t) => buildTask(t, nowMs, policies));

  const result = globalThis.computeSchedule({
    nowMs,
    policies,
    tasks,
    existingBlocks: opts.existingBlocks || [],
    calendarEvents: events,
    capacityVector,
    materializationHorizonMs: nowMs + horizonDays * DAY
  });
  return { result, tasks, capacityVector, events, policies, nowMs, horizonDays };
}

/* A task as the engine wants it. Only `title`, `dueAtMs` and the hours are
   yours to set; the rest is derived the way the real ingestion derives it. */
function buildTask(spec, nowMs, policies) {
  const estHours = spec.estHours != null ? spec.estHours : 5;
  const totalChunks = (typeof globalThis.hoursToChunks === 'function')
    ? globalThis.hoursToChunks(estHours, spec.course)
    : Math.ceil(estHours * 60 / 50);
  return Object.assign({
    id: spec.id,
    title: spec.title,
    course: spec.course || 'General',
    kind: spec.kind || 'assignment',
    dueAtMs: spec.dueAtMs != null ? spec.dueAtMs : nowMs + 7 * DAY,
    estHours,
    totalChunks,
    completedChunks: spec.completedChunks || 0,
    completed: false,
    source: spec.source || 'harness'
  }, spec.extra || {});
}

// ── 6. the invariants ───────────────────────────────────────────────────────

const SLEEP_START_H = 23, SLEEP_START_M = 20;   // 23:20
const WAKE_H = 7, WAKE_M = 20;                  // 07:20
const MAX_CHUNKS_PER_DAY = 4;                   // crunch ceiling, per the design notes

function minutesOfDay(ms) {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
}

/* Every check returns null when it holds, or a string describing the violation.
   A string, not a boolean: "no overlap" is useless, "these two blocks overlap
   Tue 09:00-10:00 and 09:30-10:30" is actionable. */
const INVARIANTS = [
  {
    id: 'sleep',
    label: 'no block intersects 23:20-07:20',
    run: (blocks) => {
      /* Sleep wraps midnight, so measure in a frame where it does not: minutes
         from the midnight that OPENS the night. A block starting before the
         wake time belongs to the previous night's frame, so shift it forward a
         day -- otherwise a 06:00 block reads as 06:00 (outside 23:20-24:00) and
         passes, even though it is squarely inside the sleep window.
         Half-open on both ends: a block ENDING exactly at 23:20 does not
         intersect sleep, and must not be reported as though it did. */
      const sleepFrom = SLEEP_START_H * 60 + SLEEP_START_M;   // 1400
      const sleepTo = sleepFrom + (24 * 60 - sleepFrom) + (WAKE_H * 60 + WAKE_M);  // 1880
      const bad = [];
      for (const b of blocks) {
        const d = new Date(b.startMs);
        let midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        let s = (b.startMs - midnight) / 60000;
        if (s < WAKE_H * 60 + WAKE_M) { midnight -= DAY; s += 1440; }
        const e = s + (b.endMs - b.startMs) / 60000;
        if (s < sleepTo && e > sleepFrom) bad.push(b);
      }
      return bad.length ? `${bad.length} block(s) intersect the sleep window, e.g. ${fmtBlock(bad[0])}` : null;
    }
  },
  {
    id: 'overlap',
    label: 'no two blocks overlap',
    run: (blocks) => {
      const sorted = [...blocks].sort((a, b) => a.startMs - b.startMs);
      const hits = [];
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].startMs < sorted[i - 1].endMs) {
          hits.push(`${fmtBlock(sorted[i - 1])} overlaps ${fmtBlock(sorted[i])}`);
        }
      }
      return hits.length ? `${hits.length} collision(s): ${hits.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'lecture-collision',
    label: 'no block lands on top of a lecture or appointment',
    run: (blocks, ctx) => {
      const busy = (ctx && ctx.events ? ctx.events : []).filter((e) => !e.isStudyBlock);
      const hits = [];
      for (const b of blocks) {
        for (const e of busy) {
          if (b.startMs < e.endMs && b.endMs > e.startMs) {
            hits.push(`${fmtBlock(b)} collides with "${e.title}"`);
          }
        }
      }
      return hits.length ? `${hits.length} collision(s) with real events: ${hits.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'duration',
    label: 'every block has start < end',
    run: (blocks) => {
      const bad = blocks.filter((b) => !(b.endMs > b.startMs));
      return bad.length ? `${bad.length} zero-or-negative-length block(s)` : null;
    }
  },
  {
    id: 'chunks-per-day',
    label: `no day holds more than ${MAX_CHUNKS_PER_DAY} chunks`,
    run: (blocks) => {
      const perDay = {};
      for (const b of blocks) {
        const k = new Date(b.startMs).toDateString();
        perDay[k] = (perDay[k] || 0) + 1;
      }
      const bad = Object.entries(perDay).filter(([, n]) => n > MAX_CHUNKS_PER_DAY);
      return bad.length ? `${bad.length} day(s) over the ceiling: ${bad.map(([d, n]) => `${d} has ${n}`).slice(0, 2).join(', ')}` : null;
    }
  },
  {
    id: 'finite',
    label: 'every number in the plan is finite',
    run: (blocks, ctx) => {
      const bad = [];
      const walk = (v, p) => {
        if (typeof v === 'number' && !Number.isFinite(v)) bad.push(p);
        else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
        else if (v && typeof v === 'object') for (const k in v) walk(v[k], `${p}.${k}`);
      };
      walk(blocks, 'blocks');
      if (ctx && ctx.result && ctx.result.deficitTelemetry) walk(ctx.result.deficitTelemetry, 'deficitTelemetry');
      return bad.length ? `${bad.length} non-finite value(s): ${bad.slice(0, 3).join(', ')}` : null;
    }
  },
  {
    id: 'before-deadline',
    label: "every task's chunks land before its deadline",
    run: (blocks, ctx) => {
      const due = {};
      for (const t of (ctx.tasks || [])) due[t.id] = t.dueAtMs;
      const bad = blocks.filter((b) => {
        const d = due[b.taskId];
        return d != null && b.startMs > d;
      });
      return bad.length ? `${bad.length} chunk(s) scheduled after the deadline, e.g. ${fmtBlock(bad[0])}` : null;
    }
  },
  {
    id: 'not-over-allocated',
    label: 'no task is scheduled more chunks than it has',
    run: (blocks, ctx) => {
      const need = {}, got = {};
      for (const t of (ctx.tasks || [])) need[t.id] = (t.totalChunks || 0) - (t.completedChunks || 0);
      for (const b of blocks) got[b.taskId] = (got[b.taskId] || 0) + 1;
      const bad = Object.keys(got).filter((id) => need[id] != null && got[id] > need[id]);
      return bad.length ? `${bad.length} over-allocated task(s): ${bad.map((id) => `${id} got ${got[id]} of ${need[id]}`).slice(0, 2).join(', ')}` : null;
    }
  },
  {
    id: 'real-day-window',
    label: 'no block lands outside its own calendar day',
    run: (blocks) => {
      const bad = [];
      for (const b of blocks) {
        const d = new Date(b.startMs);
        const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        if (b.startMs < midnight || b.endMs > midnight + DAY) {
          bad.push(`${fmtBlock(b)} crosses its own day boundary`);
        }
      }
      return bad.length ? `${bad.length} block(s) outside their day: ${bad.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'timezone-forced',
    label: 'the harness is actually running in Europe/Stockholm',
    run: (blocks, ctx) => {
      if (ctx && ctx.checkedTz) return null;
      const jan = new Date(2026, 0, 15).getTimezoneOffset();
      const jul = new Date(2026, 6, 15).getTimezoneOffset();
      if (jan === jul) {
        return `TZ=${process.env.TZ} has no DST offset change (jan=${jan}, jul=${jul}) -- every time assertion here is vacuous`;
      }
      if (ctx) ctx.checkedTz = true;
      return null;
    }
  },

  /* ── P5-2: the placement invariants (Pillar V) ─────────────────────────────
     Each reads its required gap from the policies the plan was made with
     (ctx.policies, else SE_DEFAULTS) and from the registry's `inForce` flag: a
     setting DECLARED not in force (TRAVEL_BUFFER_MIN until P5-3) requires 0,
     so an invariant never demands what the settings screen admits it does not
     do, and tightens by itself the day the declaration is removed. */
  {
    id: 'ascending-parts',
    label: "each task's part numbers ascend with time",
    run: (blocks) => {
      const byTask = {};
      for (const b of blocks) if (b.taskId && typeof b.chunkNumber === 'number') (byTask[b.taskId] = byTask[b.taskId] || []).push(b);
      const bad = [];
      for (const id of Object.keys(byTask)) {
        const l = byTask[id].sort((a, b) => a.startMs - b.startMs);
        for (let i = 1; i < l.length; i++) {
          if (l[i].chunkNumber <= l[i - 1].chunkNumber) { bad.push(`${id}: part ${l[i - 1].chunkNumber} at ${dayLabel(l[i - 1].startMs)} ${hhmm(l[i - 1].startMs)} precedes part ${l[i].chunkNumber} at ${dayLabel(l[i].startMs)} ${hhmm(l[i].startMs)}`); break; }
        }
      }
      return bad.length ? `${bad.length} task(s) out of order: ${bad.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'min-gap',
    label: 'the break between study blocks and the travel buffer before events hold',
    run: (blocks, ctx) => {
      const brk = requiredGapMin(ctx, 'BREAK_DURATION_MIN');
      const travel = requiredGapMin(ctx, 'TRAVEL_BUFFER_MIN');
      const isNew = placedNow(ctx);
      const sorted = [...blocks].sort((a, b) => a.startMs - b.startMs);
      const hits = [];
      for (let i = 1; i < sorted.length; i++) {
        const gap = (sorted[i].startMs - sorted[i - 1].endMs) / 60000;
        if (!isNew(sorted[i]) && !isNew(sorted[i - 1])) continue;
        if (gap >= 0 && gap < brk) hits.push(`${fmtBlock(sorted[i - 1])} then ${fmtBlock(sorted[i])}: ${gap} min, break is ${brk}`);
      }
      if (travel > 0) {
        for (const b of blocks.filter(isNew)) for (const e of realEvents(ctx)) {
          const lead = (e.startMs - b.endMs) / 60000;
          const trail = (b.startMs - e.endMs) / 60000;
          if ((lead >= 0 && lead < travel) || (trail >= 0 && trail < travel)) hits.push(`${fmtBlock(b)} is ${Math.min(lead >= 0 ? lead : 1e9, trail >= 0 ? trail : 1e9)} min from "${e.title}", travel buffer is ${travel}`);
        }
      }
      return hits.length ? `${hits.length} gap(s) too short: ${hits.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'no-orphan-sliver',
    label: 'no block floats and strands a sliver beside it',
    run: (blocks, ctx) => {
      /* A block FLOATS when it has free time on both sides beyond the gap the
         rules require there (the break beside a block, the buffer beside an
         event). A floating block that leaves less than a chunk on one side
         has stranded that time: sliding it flush would have kept the free
         time in one usable piece. A tight fit that leaves a few spare
         minutes is not this -- a block flush on one side is not floating. */
      const P = policiesOf(ctx);
      const brk = requiredGapMin(ctx, 'BREAK_DURATION_MIN');
      const travel = requiredGapMin(ctx, 'TRAVEL_BUFFER_MIN');
      const post = Math.max(travel, requiredGapMin(ctx, 'POST_BUFFER_MIN'));
      const nowMs = (ctx && ctx.nowMs) || NOW.getTime();
      const evs = realEvents(ctx);
      const hits = [];
      for (const b of blocks.filter(placedNow(ctx))) {
        const dur = b.endMs - b.startMs;
        const day = new Date(b.startMs); day.setHours(0, 0, 0, 0);
        const wake = new Date(day); wake.setHours(Number(P.SLEEP_END_HOUR != null ? P.SLEEP_END_HOUR : WAKE_H), Number(P.SLEEP_END_MIN != null ? P.SLEEP_END_MIN : WAKE_M), 0, 0);
        let leftBound = Math.max(wake.getTime(), nowMs, dayWindowStartMs(day, P));
        let rightBound = null;
        for (const o of blocks) {
          if (o === b) continue;
          if (o.endMs <= b.startMs) leftBound = Math.max(leftBound, o.endMs + brk * MIN_MS);
          if (o.startMs >= b.endMs) rightBound = Math.min(rightBound == null ? Infinity : rightBound, o.startMs - brk * MIN_MS);
        }
        for (const e of evs) {
          if (e.endMs <= b.startMs) leftBound = Math.max(leftBound, e.endMs + post * MIN_MS);
          if (e.startMs >= b.endMs) rightBound = Math.min(rightBound == null ? Infinity : rightBound, e.startMs - travel * MIN_MS);
        }
        if (rightBound == null || !isFinite(rightBound)) continue;          // nothing after it that day bounds it
        if (new Date(rightBound).toDateString() !== new Date(b.startMs).toDateString()) continue;
        const sl = b.startMs - leftBound, sr = rightBound - b.endMs;
        if (sl > MIN_MS && sr > MIN_MS && (sl < dur || sr < dur)) {
          hits.push(`${fmtBlock(b)} on ${dayLabel(b.startMs)} floats with ${Math.round(sl / MIN_MS)} min before and ${Math.round(sr / MIN_MS)} min after`);
        }
      }
      return hits.length ? `${hits.length} floating block(s): ${hits.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'morning-whitespace',
    label: 'no evening block while that morning had room for it',
    run: (blocks, ctx) => {
      const P = policiesOf(ctx);
      const brk = requiredGapMin(ctx, 'BREAK_DURATION_MIN');
      const nowMs = (ctx && ctx.nowMs) || NOW.getTime();
      const busy = realEvents(ctx).concat(blocks);
      const hits = [];
      for (const b of blocks.filter(placedNow(ctx))) {
        const d = new Date(b.startMs);
        if (d.getHours() < EVENING_FROM_H) continue;
        const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const wake = new Date(day); wake.setHours(Number(P.SLEEP_END_HOUR != null ? P.SLEEP_END_HOUR : WAKE_H), Number(P.SLEEP_END_MIN != null ? P.SLEEP_END_MIN : WAKE_M), 0, 0);
        const noon = new Date(day); noon.setHours(12, 0, 0, 0);
        const from = Math.max(wake.getTime(), nowMs), to = noon.getTime();
        const need = (b.endMs - b.startMs) + 2 * brk * 60000;
        const inside = busy.filter((x) => x.startMs < to && x.endMs > from).sort((x, y) => x.startMs - y.startMs);
        let cur = from, room = false;
        for (const x of inside) { if (x.startMs - cur >= need) { room = true; break; } cur = Math.max(cur, x.endMs); }
        if (!room && to - cur >= need) room = true;
        if (room) hits.push(`${fmtBlock(b)} on ${dayLabel(b.startMs)} while its morning was free`);
      }
      return hits.length ? `${hits.length} evening block(s) with an unused morning: ${hits.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'post-lecture-buffer',
    label: 'no block starts inside the post-lecture buffer',
    run: (blocks, ctx) => {
      const post = requiredGapMin(ctx, 'POST_BUFFER_MIN');
      if (!(post > 0)) return null;
      const hits = [];
      for (const b of blocks.filter(placedNow(ctx))) for (const e of realEvents(ctx)) {
        const gap = (b.startMs - e.endMs) / 60000;
        if (gap >= 0 && gap < post) hits.push(`${fmtBlock(b)} starts ${gap} min after "${e.title}", buffer is ${post}`);
      }
      return hits.length ? `${hits.length} block(s) inside the buffer: ${hits.slice(0, 2).join(' | ')}` : null;
    }
  },
  {
    id: 'exam-taper',
    label: 'an exam keeps its rest taper and quiet buffer',
    run: (blocks, ctx) => {
      const P = policiesOf(ctx);
      const taperMs = (Number(P.EXAM_TAPER_HOURS) || 24) * HOUR;
      const quietMs = (Number(P.EXAM_QUIET_BUFFER_MIN) || 0) * 60000;
      const maxIn = P.EXAM_TAPER_MAX_CHUNKS != null ? Number(P.EXAM_TAPER_MAX_CHUNKS) : 1;
      const hits = [];
      for (const t of (ctx && ctx.tasks) || []) {
        if (t.kind !== 'exam' || !t.dueAtMs) continue;
        const mine = blocks.filter((b) => b.taskId === t.id);
        const inTaper = mine.filter((b) => b.endMs > t.dueAtMs - taperMs && b.startMs < t.dueAtMs);
        const inQuiet = mine.filter((b) => b.endMs > t.dueAtMs - quietMs && b.startMs < t.dueAtMs);
        if (inTaper.length > maxIn) hits.push(`${t.id}: ${inTaper.length} chunks in the last ${taperMs / HOUR} h (max ${maxIn})`);
        if (inQuiet.length) hits.push(`${t.id}: ${fmtBlock(inQuiet[0])} inside the ${quietMs / 60000} min quiet buffer`);
      }
      return hits.length ? hits.slice(0, 2).join(' | ') : null;
    }
  },
  {
    id: 'honest-shortfall',
    label: 'a task left short is reported as short',
    run: (blocks, ctx) => {
      /* The crunch case: several tasks due inside the horizon, less placed
         than they need, and nothing saying so. A shortfall the user is told
         about is a hard week; one they are not told about is a missed
         deadline discovered on the day. */
      const tel = (ctx && ctx.result && ctx.result.deficitTelemetry) || {};
      if (tel.hasDeficit) return null;
      const got = {};
      for (const b of blocks) got[b.taskId] = (got[b.taskId] || 0) + 1;
      const horizonEnd = ((ctx && ctx.nowMs) || NOW.getTime()) + ((ctx && ctx.horizonDays) || 14) * DAY;
      const short = ((ctx && ctx.tasks) || []).filter((t) => {
        if (!t.dueAtMs || t.dueAtMs > horizonEnd) return false;
        const need = (t.totalChunks || 0) - (t.completedChunks || 0);
        return need > 0 && (got[t.id] || 0) < need;
      });
      return short.length ? `${short.length} task(s) short with no deficit reported: ${short.slice(0, 3).map((t) => `${t.id} got ${got[t.id] || 0} of ${(t.totalChunks || 0) - (t.completedChunks || 0)}`).join(', ')}` : null;
    }
  }
];

/* The P5-2 invariants' helpers. */
const MIN_MS = 60000;
const EVENING_FROM_H = 19;    // a block starting at or after this hour is "evening"

/* The placement invariants judge what the placer did THIS run. A block an earlier run placed correctly can
   end up beside an appointment that arrived later, or floating when a lecture beside it was dropped; the
   engine moves a block only when something lands ON it (moving every block whose neighbourhood changed is
   churn the user sees), so those are not placement failures. With no result in the context (a hand-built
   plan), every block is judged. */
function placedNow(ctx) {
  const nb = ctx && ctx.result && ctx.result.newBlocks;
  if (!nb) return () => true;
  const ids = new Set(nb);
  return (b) => ids.has(b) || nb.some((n) => n.startMs === b.startMs && n.taskId === b.taskId);
}

function policiesOf(ctx) { return (ctx && ctx.policies) || globalThis.SE_DEFAULTS || {}; }

/* A gap the rules require, as the user can see it: 0 when the registry
   declares the setting not in force. */
function requiredGapMin(ctx, key) {
  const row = (globalThis.PARAM_REGISTRY || []).find((r) => r.key === key);
  if (row && row.inForce === false) return 0;
  const v = Number(policiesOf(ctx)[key]);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/* The start of the engine's day window: DAYTIME_START_HOUR on a weekday, WEEKEND_START_HOUR on a weekend, with the
   engine's own fallbacks (8 and 12). Nothing is placed before it, so time before it is not a sliver. */
function dayWindowStartMs(day, P) {
  const weekend = day.getDay() === 0 || day.getDay() === 6;
  const raw = weekend ? P.WEEKEND_START_HOUR : P.DAYTIME_START_HOUR;
  let h = weekend ? 12 : 8;
  if (typeof raw === 'number' && isFinite(raw)) h = raw;
  else if (typeof raw === 'string' && /^\d{1,2}:\d{2}$/.test(raw)) { const [a, b] = raw.split(':').map(Number); h = a + b / 60; }
  return day.getTime() + h * HOUR;
}

function realEvents(ctx) {
  return ((ctx && ctx.events) || []).filter((e) => !e.isStudyBlock && !/^\[STUDY\]|StudyFlow/.test(e.title || ''));
}

/* Idempotence is not a property of one plan, so it runs as its own pass:
   feed the plan back in and see whether the scheduler wants to change it. */
function checkFixedPoint(runFn, firstResult, opts) {
  const blocks = firstResult.newBlocks || [];
  const again = runFn({
    ...opts,
    existingBlocks: blocks,
    calendarEvents: [...(opts.events || [])]
  });
  const second = again.result.newBlocks || [];
  if (second.length === 0) return null;
  return `the scheduler is not a fixed point: re-planning its own output wants to add ${second.length} more block(s), e.g. ${fmtBlock(second[0])}`;
}

function checkAll(blocks, ctx) {
  const failures = [];
  for (const inv of INVARIANTS) {
    let msg = null;
    try { msg = inv.run(blocks, ctx); }
    catch (e) { msg = `the check itself threw: ${e.message}`; }
    if (msg) failures.push({ id: inv.id, label: inv.label, msg });
  }
  return failures;
}

// ── 7. rendering ────────────────────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (ms) => { const d = new Date(ms); return `${DAYS[d.getDay()]} ${pad(d.getDate())} ${MON[d.getMonth()]}`; };
const fmtBlock = (b) => `${hhmm(b.startMs)}-${hhmm(b.endMs)} ${b.title || '(untitled)'}`;

/* The readable plan. This is the primary output -- you read this, not JSON. */
function renderPlan(blocks) {
  if (!blocks.length) return '    (nothing scheduled)\n';
  const byDay = {};
  for (const b of blocks) {
    const k = new Date(b.startMs).toDateString();
    (byDay[k] = byDay[k] || []).push(b);
  }
  let out = '';
  for (const k of Object.keys(byDay).sort((a, b) => new Date(a) - new Date(b))) {
    const list = byDay[k].sort((a, b) => a.startMs - b.startMs);
    out += `    ${dayLabel(list[0].startMs)}   (${list.length} block${list.length > 1 ? 's' : ''})\n`;
    for (const b of list) {
      out += `      ${hhmm(b.startMs)}-${hhmm(b.endMs)}  ${(b.title || '(untitled)').padEnd(38)} ${b.taskId || ''}\n`;
    }
  }
  return out;
}

module.exports = {
  HOUR, DAY, REPO, INSPECT,
  loadBackend, fresh, putLectures, weekdayLectures, makeEvent, addEvent, runPlan, plainEvents, fullPlan,
  buildTask, checkAll, checkFixedPoint, INVARIANTS, renderPlan, fmtBlock, hhmm, dayLabel,
  setNow: (d) => { NOW = new Date(d); },
  getNow: () => new Date(NOW.getTime()),
  EVENTS: () => EVENTS,
  PROPS: () => PROPS,
  CACHE: () => CACHE
};
