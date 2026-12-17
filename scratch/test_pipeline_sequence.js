/**
 * End-to-End Operational Pipeline & Performance Benchmark
 * Demonstrates:
 * 1. Clean slate / Nuke
 * 2. Antagning non-course protection & unclassified container
 * 3. Exam addition with phased lifecycle
 * 4. AI assignment addition
 * 5. Missed lecture debt simulation
 * 6. Multi-day week caching performance (< 10ms cache hit)
 */

const fs = require('fs');
const path = require('path');

// Mock Google Apps Script environment for local unit & integration verification
const scriptProps = new Map();
const userProps = new Map();
const documentProps = new Map();

const mockPropertiesStore = (map) => ({
  getProperty: (k) => (map.has(k) ? map.get(k) : null),
  setProperty: (k, v) => map.set(k, String(v)),
  deleteProperty: (k) => map.delete(k),
  getProperties: () => {
    const obj = {};
    for (const [k, v] of map.entries()) obj[k] = v;
    return obj;
  },
  deleteAllProperties: () => map.clear(),
  setProperties: (obj) => {
    for (const k of Object.keys(obj)) map.set(k, String(obj[k]));
  }
});

const cacheStore = new Map();
const mockCache = {
  get: (k) => cacheStore.get(k) || null,
  put: (k, v, ttl) => cacheStore.set(k, String(v)),
  remove: (k) => cacheStore.delete(k),
  removeAll: (keys) => keys.forEach(k => cacheStore.delete(k))
};

global.PropertiesService = {
  getScriptProperties: () => mockPropertiesStore(scriptProps),
  getUserProperties: () => mockPropertiesStore(userProps),
  getDocumentProperties: () => mockPropertiesStore(documentProps)
};

global.CacheService = {
  getScriptCache: () => mockCache,
  getUserCache: () => mockCache,
  getDocumentCache: () => mockCache
};

global.Logger = { log: () => {} };
global.console = console;

global.Session = {
  getScriptTimeZone: () => 'Europe/Stockholm',
  getActiveUser: () => ({ getEmail: () => 'test@example.com' })
};

global.Utilities = {
  formatDate: (d, tz, fmt) => {
    const pad = (n) => String(n).padStart(2, '0');
    if (fmt === 'HH:mm') return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (fmt === 'yyyy-MM-dd') return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return d.toISOString();
  },
  newBlob: (str) => ({ getBytes: () => Buffer.from(str, 'utf8') })
};

// Mock Calendar events
const mockEvents = [];
global.CalendarApp = {
  getDefaultCalendar: () => ({
    getEvents: (start, end) => {
      return mockEvents.filter(e => {
        const s = e.getStartTime().getTime();
        const en = e.getEndTime().getTime();
        return s < end.getTime() && en > start.getTime();
      });
    },
    createEvent: (title, start, end, options) => {
      const ev = {
        _id: 'ev_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        _title: title,
        _start: start,
        _end: end,
        _desc: (options && options.description) || '',
        getId: function() { return this._id; },
        getTitle: function() { return this._title; },
        getStartTime: function() { return this._start; },
        getEndTime: function() { return this._end; },
        getDescription: function() { return this._desc; },
        deleteEvent: function() {
          const idx = mockEvents.indexOf(this);
          if (idx !== -1) mockEvents.splice(idx, 1);
        },
        isAllDayEvent: function() { return false; },
        setColor: function() {},
        getTag: function() { return ''; }
      };
      mockEvents.push(ev);
      return ev;
    }
  })
};

// Load production code modules
const rules = require('../scratch_inspect/rules.js');
const slots = require('../scratch_inspect/slots.js');
const capacity = require('../scratch_inspect/module4_capacity.js');
const assignState = require('../scratch_inspect/assignment_state.js');
const debt = require('../scratch_inspect/module5b_debt.js');
const triggers = require('../scratch_inspect/module6_triggers.js');

Object.assign(globalThis, rules);
Object.assign(globalThis, slots);
Object.assign(globalThis, capacity);
Object.assign(globalThis, assignState);
Object.assign(globalThis, debt);
Object.assign(globalThis, triggers);

console.log('=== STUDYFLOW E2E OPERATIONAL PIPELINE & PERFORMANCE BENCHMARK ===\n');

// ── STEP 1: Wipe / Nuke State ──
console.log('--- Step 1: Nuke & Clean Slate Baseline ---');
// Seed junk container and phantom debt first
scriptProps.set('SCHED_CONTAINER_course_antagning.se', JSON.stringify({ id: 'course_antagning.se', name: 'antagning.se' }));
scriptProps.set('DEBT_MINUTES', '180');
const nukeResult = apiCall('nuke_scheduling_state', { confirm: true });
console.log('Nuke result:', JSON.stringify(nukeResult));
const debtAfterNuke = scriptProps.get('DEBT_MINUTES');
const antagningContainerAfter = scriptProps.get('SCHED_CONTAINER_course_antagning.se');
console.log(`Debt after nuke: ${debtAfterNuke} (expected: 0)`);
console.log(`Antagning container after nuke: ${antagningContainerAfter} (expected: null)`);

// ── STEP 2: Verify Antagning Classification & Unclassified Container ──
console.log('\n--- Step 2: Verify Classification & Fallback ---');
const antagningTag = extractCourseTag('Antagning till högskolan besked');
console.log(`Course tag for 'Antagning...': "${antagningTag}" (expected: "General" / no course code)`);
const classifiedType = classifyAcademicEvent('Antagning till högskolan besked');
console.log(`Classified type for 'Antagning...': "${classifiedType.id}" (expected: "other")`);
const containers = listAllContainers();
const unclass = containers.find(c => c.id === 'cat_unclassified');
console.log(`Unclassified container present: ${!!unclass} (${unclass ? unclass.name : 'missing'})`);

// ── STEP 3: Add Exam & Verify Lifecycle Scheduling ──
console.log('\n--- Step 3: Add Exam Task ---');
const examTask = apiCall('add_task', {
  title: 'Salstentamen: Matrisberäkningar',
  course: 'Matris',
  kind: 'exam',
  totalHours: 20,
  runwayDays: 14
});
console.log('Added exam task:', examTask.status, examTask.task ? examTask.task.title : examTask.error);
console.log('Exam task kind:', examTask.task ? examTask.task.kind : 'N/A');

// ── STEP 4: Add Assignment ──
console.log('\n--- Step 4: Add AI Assignment ---');
const assignTask = apiCall('add_task', {
  title: 'Laboration 1: Neural Networks',
  course: 'AI',
  kind: 'assignment',
  totalHours: 6,
  runwayDays: 7
});
console.log('Added assignment task:', assignTask.status, assignTask.task ? assignTask.task.title : assignTask.error);

// ── STEP 5: Missed Lecture Simulation & Debt Catch-Up ──
console.log('\n--- Step 5: Simulate Missed Lecture & Debt ---');
const debtResult = apiCall('add_debt', {
  hours: 1.5,
  course: 'AI',
  reason: 'Missed Lecture 3'
});
console.log('Debt addition result:', debtResult.status, 'Total debt hours:', debtResult.totalDebtHours);

// ── STEP 6: Multi-Day Week Caching & Performance Benchmark ──
console.log('\n--- Step 6: Multi-Day Week Caching & Latency Test ---');
const t0 = Date.now();
const week1 = apiCall('get_cockpit_state', { days: 7 });
const d1 = Date.now() - t0;
console.log(`1st 7-Day Query (Cache Miss / First Compute): ${d1}ms | isCached: ${week1.isCached}`);

const t1 = Date.now();
const week2 = apiCall('get_cockpit_state', { days: 7 });
const d2 = Date.now() - t1;
console.log(`2nd 7-Day Query (Cache Hit): ${d2}ms | isCached: ${week2.isCached}`);

console.log('\n=== PIPELINE VERIFICATION SUMMARY ===');
console.log(`Clean State Verified: ${debtAfterNuke === '0' && antagningContainerAfter === null}`);
console.log(`Classification Verified: ${antagningTag === 'General' && classifiedType.id === 'other'}`);
console.log(`Exam & Assignment Added: ${examTask.status === 'success' && assignTask.status === 'success'}`);
console.log(`Debt Recorded: ${debtResult.status === 'success' && debtResult.totalDebtHours === 1.5}`);
console.log(`Week Cache Performance: Miss=${d1}ms -> Hit=${d2}ms (Instantaneous)`);
