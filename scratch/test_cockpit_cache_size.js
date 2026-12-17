/*
 * The cockpit cache must fit, and must be seen to fit before it is written.
 *
 * WHAT THIS EXISTS TO CATCH. `computeAndCacheCockpitState` guards the payload it
 * is about to hand PropertiesService with `payload.length` — UTF-16 code units.
 * The quota it is guarding against is counted in BYTES, and the app's own
 * healthcheck counted bytes, so the writer and the reporter were answering
 * different questions about the same value. On a payload carrying Swedish titles
 * and emoji — which is every payload this app builds — the byte count is larger.
 *
 * The shed step then did not look at its own result:
 *
 *     if (payload.length > 8500) { ...slim containers and openTasks... }
 *     props.setProperty('CACHE:COCKPIT_STATE', payload);   // unconditional
 *
 * It slims the two SMALL fields. The heavy field is `dayStream`, where every
 * item carries `whyThisBlockExists` (a whole sentence) and `suggestedGroups` (an
 * array). So the shed could run, the payload could stay over the ceiling, and the
 * value went out anyway for the store to refuse — a refusal caught and reported
 * to `console.warn`, which in a deployed web app reaches the Apps Script
 * execution log and not the browser console. Nobody sees it, and every later
 * reader is served a stale value whose timestamp the failed write never touched.
 *
 * The live property measured 13218 bytes: 143% of the ceiling, reported by a
 * healthcheck that had no state for "over" and printed "APPROACHING 9KB LIMIT".
 *
 * Every check below is written so that reverting the fix turns it red.
 */

const fs = require('fs');
const vm = require('vm');

let failures = 0;
let checks = 0;
/* The detail goes on the line AFTER the label, which is the convention the
   staging harnesses read: `_stage_*.py`'s `detail_for` looks up `FAIL <label>`
   and takes the next non-empty line. Inlining it here would leave every staging
   report reading `?` instead of naming what it broke. */
function ok(label, cond, detail) {
  checks++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}`);
  if (detail) console.log(`        ${detail}`);
  if (!cond) failures++;
}
function section(n) { console.log('\n' + n); }

const INSPECT = 'scratch_inspect';
const LIMIT = 9216;

/* A string of `n` emoji. Each is a surrogate PAIR: 2 UTF-16 code units, 4 UTF-8
   bytes. That is a bytes-per-code-unit ratio of 2 — the fixture that separates
   the two measures, because it is precisely the payload a `.length` guard
   under-counts most. */
function emojiBlob(n) {
  return '🎯'.repeat(n);
}

/** A cockpit-shaped state, with one field made heavy by the caller. */
function cockpitFixture(heavy) {
  return {
    status: 'success',
    action: 'get_cockpit_state',
    activeFocusSession: null,
    upcomingSession: null,
    dayStream: heavy.dayStream || [
      { id: 'ev1', type: 'study', title: 'Matris · Laboration', course: 'Matris',
        startMs: 1, endMs: 2, whyThisBlockExists: 'Placed 5m before the next pre-read.' }
    ],
    flightPlan: heavy.flightPlan || [],
    deficitTelemetry: { hasDeficit: false, deficitChunks: 0, deficitHours: 0 },
    energyScore: 3,
    openTasks: heavy.openTasks || [],
    completedTasks: heavy.completedTasks || [],
    containers: heavy.containers || [],
    timestamp: '2026-09-16T12:00:00.000Z'
  };
}

function bootServer(withUtilities, withCache) {
  const store = {};
  const cache = {};
  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Logger: { log: () => {} },
    /* `doGet` ends in `ContentService.createTextOutput`. Without this the
       healthcheck check below does not fail — it throws out of the suite, which
       reads as the suite being broken rather than as the thing under test. */
    ContentService: {
      MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
      createTextOutput: (t) => ({
        getContent: () => String(t),
        setMimeType: function () { return this; }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in store ? store[k] : null),
        setProperty: (k, v) => { store[k] = String(v); },
        deleteProperty: (k) => { delete store[k]; },
        getProperties: () => Object.assign({}, store)
      })
    },
    /* A REAL in-memory cache, and only when the caller asks for one. Sections 2
       to 5 deliberately run WITHOUT it, because that is the property fallback --
       the path taken when there is no cache service. Section 7 asks for it.
       A no-op stub here would report a permanent cold cache that is an artefact
       of the stub rather than a fact about the writer. */
    CacheService: withCache ? {
      getScriptCache: () => ({
        get: (k) => (k in cache ? cache[k] : null),
        put: (k, v) => {
          /* The real service throws above 100 KB in one key. Modelling that is
             the point: a stub that accepted anything would never contradict us. */
          if (Buffer.byteLength(String(v), 'utf8') > 102400) {
            throw new Error('The value is too large to be stored in the cache');
          }
          cache[k] = String(v);
        },
        remove: (k) => { delete cache[k]; },
        getAll: (ks) => ks.reduce((o, k) => (k in cache ? (o[k] = cache[k], o) : o), {}),
        putAll: (o) => { Object.keys(o).forEach((k) => { cache[k] = String(o[k]); }); },
        removeAll: (ks) => { ks.forEach((k) => { delete cache[k]; }); }
      })
    } : undefined,
    Session: { getScriptTimeZone: () => 'Europe/Stockholm' },
    CalendarApp: {
      getDefaultCalendar: () => ({
        getEvents: () => [],
        createEvent: () => null, createAllDayEvent: () => null, getEventById: () => null
      })
    },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://example.invalid/exec' }) },
    Date, Math, JSON, Object, Array, String, Number, RegExp, Boolean, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
  };
  if (withUtilities) {
    ctx.Utilities = {
      newBlob: (s) => ({ getBytes: () => Buffer.from(String(s), 'utf8') }),
      formatDate: (d, tz, fmt) => {
        const p = (n) => String(n).padStart(2, '0');
        if (fmt === 'yyyy-MM-dd') return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
        if (fmt === 'HH:mm') return p(d.getHours()) + ':' + p(d.getMinutes());
        return d.toISOString();
      }
    };
  }
  vm.createContext(ctx);
  for (const f of ['module1_timeedit.js', 'rules.js', 'assignment_state.js', 'module6_triggers.js']) {
    try { vm.runInContext(fs.readFileSync(INSPECT + '/' + f, 'utf8'), ctx, { filename: f }); }
    catch (e) { console.log(`  (could not load ${f}: ${e.message})`); }
  }
  ctx.__store = store;
  ctx.__cache = cache;
  return ctx;
}

const server = bootServer(true);

/* ── 1. One measure, and it is bytes ─────────────────────────────────────── */
section('1. `_utf8Bytes` counts bytes, and the count is the one the quota uses');

ok('the helper is published',
  typeof server._utf8Bytes === 'function');

const ascii = 'Matris';
const swedish = 'Föreläsning · Övning · Inlämning';
const emoji = emojiBlob(10);

ok('ASCII: bytes and code units agree',
  server._utf8Bytes(ascii) === ascii.length,
  `${server._utf8Bytes(ascii)} vs ${ascii.length}`);

ok('a Swedish title costs more bytes than code units',
  server._utf8Bytes(swedish) > swedish.length,
  `${server._utf8Bytes(swedish)} bytes for ${swedish.length} code units`);

ok('and the count is exactly what Buffer says',
  server._utf8Bytes(swedish) === Buffer.byteLength(swedish, 'utf8'),
  `${server._utf8Bytes(swedish)} vs ${Buffer.byteLength(swedish, 'utf8')}`);

ok('emoji are 4 bytes each, so a 10-emoji string is 40 bytes over 20 code units',
  server._utf8Bytes(emoji) === 40 && emoji.length === 20,
  `${server._utf8Bytes(emoji)} bytes / ${emoji.length} units`);

/* The fallback is not decoration: the test sandboxes run this file with no
   `Utilities` at all, and a guard that falls back to `.length` there would be
   measuring the wrong unit in the one place that cannot notice. */
const bare = bootServer(false);
ok('with no `Utilities` in scope the helper still counts bytes',
  bare._utf8Bytes(swedish) === Buffer.byteLength(swedish, 'utf8'),
  `${bare._utf8Bytes(swedish)} vs ${Buffer.byteLength(swedish, 'utf8')}`);
ok('and the two paths agree on the emoji fixture',
  bare._utf8Bytes(emoji) === server._utf8Bytes(emoji));

/* ── 2. A payload that already fits is written untouched ─────────────────── */
section('2. A normal day is not shed at all');

function write(fixture) {
  server.get_cockpit_state = () => fixture;
  delete server.__store['CACHE:COCKPIT_STATE'];
  delete server.__store['CACHE:COCKPIT_STATE_TS'];
  const returned = server.computeAndCacheCockpitState({ targetDateMs: Date.now() });
  return {
    returned,
    stored: server.__store['CACHE:COCKPIT_STATE'],
    storedBytes: server.__store['CACHE:COCKPIT_STATE']
      ? Buffer.byteLength(server.__store['CACHE:COCKPIT_STATE'], 'utf8') : 0
  };
}

const small = cockpitFixture({});
const smallRun = write(small);
ok('a small payload is written',
  typeof smallRun.stored === 'string', `stored=${typeof smallRun.stored}`);
ok('and it is under the ceiling',
  smallRun.storedBytes > 0 && smallRun.storedBytes < LIMIT,
  `${smallRun.storedBytes} bytes`);
ok('nothing was shed from it — the prose survives',
  /whyThisBlockExists/.test(smallRun.stored || ''),
  'a day that fits must not lose its rationale text');

/* ── 3. The unit bug: under 8,500 chars, over 9,216 bytes ────────────────── */
section('3. The guard measures bytes, not code units');

/* 1,400 emoji = 2,800 code units = 5,600 bytes. TWO of these fields put the
   payload over the ceiling in bytes while the char count — what the old guard
   asked — stays under the 8,500 it looked for. Three would overshoot the char
   count too and stop being evidence of anything. */
const heavyProse = cockpitFixture({
  dayStream: [
    { id: 'e1', type: 'study', title: 'Matris', whyThisBlockExists: emojiBlob(1400) },
    { id: 'e2', type: 'study', title: 'AI', whyThisBlockExists: emojiBlob(1400) },
    { id: 'e3', type: 'study', title: 'Prestanda', whyThisBlockExists: '' }
  ]
});
const heavyJson = JSON.stringify(heavyProse);
const heavyChars = heavyJson.length;
const heavyBytes = Buffer.byteLength(heavyJson, 'utf8');

ok('the fixture is over the ceiling in bytes',
  heavyBytes > LIMIT, `${heavyBytes} bytes vs limit ${LIMIT}`);
ok('and the same fixture is UNDER the 8,500 the old guard looked for',
  heavyChars < 8500,
  `${heavyChars} code units — a .length guard waves this through`);

const heavyRun = write(heavyProse);
ok('it was rescued rather than written oversized',
  heavyRun.storedBytes > 0 && heavyRun.storedBytes <= LIMIT,
  `${heavyRun.storedBytes} bytes`);
ok('the rescue dropped the heavy prose, which is the field that made it heavy',
  heavyRun.stored !== undefined && !/whyThisBlockExists/.test(heavyRun.stored || ''),
  'the shed ladder must reach `dayStream`, not just the small lists');
ok('the items themselves survive — the timeline still has its blocks',
  /"id":"e1"/.test(heavyRun.stored || '') && /"id":"e3"/.test(heavyRun.stored || ''),
  'shedding prose must not empty the stream');

/* ── 4. When it cannot be made to fit, it is not written ─────────────────── */
section('4. A payload that cannot fit is not written at all');

/* Heavy in `title` — a field no rung drops, because the timeline needs it. */
const hopeless = cockpitFixture({
  dayStream: [
    { id: 'h1', type: 'study', title: emojiBlob(1200) },
    { id: 'h2', type: 'study', title: emojiBlob(1200) },
    { id: 'h3', type: 'study', title: emojiBlob(1200) },
    { id: 'h4', type: 'study', title: emojiBlob(1200) }
  ]
});
ok('the fixture really is beyond rescue',
  Buffer.byteLength(JSON.stringify(hopeless), 'utf8') > LIMIT,
  `${Buffer.byteLength(JSON.stringify(hopeless), 'utf8')} bytes`);

/* Plant a previous, good value first: the question is whether a doomed write
   replaces it. */
server.__store['CACHE:COCKPIT_STATE'] = '{"previous":true}';
server.__store['CACHE:COCKPIT_STATE_TS'] = '111';
server.get_cockpit_state = () => hopeless;
const doomed = server.computeAndCacheCockpitState({ targetDateMs: Date.now() });

ok('the previous value was left alone, not replaced by an oversized one',
  server.__store['CACHE:COCKPIT_STATE'] === '{"previous":true}',
  `store holds ${String(server.__store['CACHE:COCKPIT_STATE']).slice(0, 40)}`);
ok('and its timestamp was NOT refreshed, so a reader can see it is stale',
  server.__store['CACHE:COCKPIT_STATE_TS'] === '111',
  `ts=${server.__store['CACHE:COCKPIT_STATE_TS']}`);
ok('the caller still gets an answer to render',
  doomed && doomed.status === 'success' && Array.isArray(doomed.dayStream),
  'refusing to CACHE is not refusing to ANSWER');

/* ── 5. One number, shared with the reporter ─────────────────────────────── */
section('5. The writer and the healthcheck share the ceiling');

ok('the ceiling is published as a constant',
  server.COCKPIT_CACHE_LIMIT_BYTES === LIMIT,
  `COCKPIT_CACHE_LIMIT_BYTES=${server.COCKPIT_CACHE_LIMIT_BYTES}`);

const health = server.doGet({ parameter: { action: 'healthcheck' } });
let healthObj = null;
try { healthObj = JSON.parse(health.getContent()); } catch (e) {}
/* Nested under `properties.perKey`; the top-level key is not the report. */
const report = (healthObj && healthObj.properties && healthObj.properties.perKey) || {};
const sizeKey = Object.keys(report).find(k => /COCKPIT_STATE$/.test(k));
ok('the healthcheck still reports property sizes, per key',
  !!sizeKey, sizeKey ? `${sizeKey}=${report[sizeKey].bytes}` : 'no COCKPIT_STATE row');

/* The healthcheck must be able to SAY "over". The live value sat at 143% of the
   ceiling and the old code printed "APPROACHING 9KB LIMIT", which is the one
   thing it was not doing.

   The two checks below are BEHAVIOURAL — a planted property with a known byte
   size, read back out of the real report — and they are paired with the two
   source scans under them rather than replaced by them. The pair is deliberate
   and each half catches what the other cannot: the behavioural check proves the
   NUMBER is right but would pass for a second, coincidentally-equal measure, and
   the source scan proves the one shared helper is what computes it but would
   pass for a helper that had stopped measuring bytes. This repo has shipped both
   of those defects separately. */
const KNOWN = 'Ö'.repeat(50);              // 50 code units, 100 UTF-8 bytes
server.__store['TEST:KNOWN'] = KNOWN;
const BIG = '🎯'.repeat(2500);             // 10,000 bytes: over the ceiling
server.__store['TEST:OVER'] = BIG;
const health2 = server.doGet({ parameter: { action: 'healthcheck' } });
let report2 = null;
try { report2 = JSON.parse(health2.getContent()).properties.perKey; } catch (e) {}

ok('the healthcheck reports the byte size of a property, not its length',
  report2 && report2['TEST:KNOWN'] && report2['TEST:KNOWN'].bytes === Buffer.byteLength(KNOWN, 'utf8'),
  report2 && report2['TEST:KNOWN']
    ? `${report2['TEST:KNOWN'].bytes} reported for ${KNOWN.length} code units / ${Buffer.byteLength(KNOWN, 'utf8')} bytes`
    : 'no TEST:KNOWN row');
ok('and it names a value past the ceiling as over it',
  report2 && report2['TEST:OVER'] && /OVER/.test(report2['TEST:OVER'].warning || ''),
  report2 && report2['TEST:OVER'] ? String(report2['TEST:OVER'].warning) : 'no TEST:OVER row');
ok('while a small value is not described as over',
  report2 && report2['TEST:KNOWN'] && !/OVER/.test(report2['TEST:KNOWN'].warning || ''),
  report2 && report2['TEST:KNOWN'] ? String(report2['TEST:KNOWN'].warning) : 'no TEST:KNOWN row');
delete server.__store['TEST:KNOWN'];
delete server.__store['TEST:OVER'];

const triggersSrc = fs.readFileSync(INSPECT + '/module6_triggers.js', 'utf8');
ok('the healthcheck asks `_utf8Bytes`, the same measure the writer uses',
  /_utf8Bytes\(val\)/.test(triggersSrc),
  'a second measure is a second answer');
ok('and it has a state for being over the limit, not only approaching it',
  /OVER THE/.test(triggersSrc),
  'a value past the ceiling needs a word for it');

/* ── 6. The shape of the fix, asserted in the source ─────────────────────── */
section('6. The old guard is gone, not merely shadowed');

const stateSrc = fs.readFileSync(INSPECT + '/assignment_state.js', 'utf8');
ok('the code-unit guard is not in the file',
  !/payload\.length\s*>\s*8500/.test(stateSrc),
  'the char-count guard must be replaced, not left beside the new one');
ok('the write is inside a branch, so it can decline',
  /if\s*\(\s*bytes\s*>\s*ceiling\s*\)/.test(stateSrc),
  'an unconditional setProperty is what wrote the oversized value');
/* The ceiling is a property of the store, so it is asked for rather than
   assumed. Measuring a cache-bound payload against the property limit refuses
   one that fits; measuring a property-bound payload against the cache limit
   writes one the store throws on. */
ok('and the ceiling it declines against follows the store the payload goes to',
  /var ceiling = cacheStore \? COCKPIT_CACHE_STORE_LIMIT_BYTES : COCKPIT_CACHE_LIMIT_BYTES;/.test(stateSrc),
  'two stores have two ceilings, and the writer must ask which one it is writing to');
ok('and the shed re-measures rather than running once',
  /while\s*\(/.test(stateSrc) && /_utf8Bytes\(payload\)/.test(stateSrc),
  'the loop is the whole point: shed, measure, stop when it fits');

/* ── 7. The store the payload actually goes to ────────────────────────────────
   Sections 2 to 5 run with NO `CacheService` in scope, so they exercise the
   PROPERTY fallback -- real code, and the only path when there is no cache
   service, but not the path the deployed app takes. This section takes it.

   The change, as one assertion: a payload the property store would REFUSE lands
   in the cache, with a day marker, so the next read is a hit. Before this, that
   payload was refused and no day key was ever written -- and the reader accepts
   a cache only when `day === wantDay`. So the cache was not cold once, or
   occasionally: nothing could ever write the key the reader gates on, and every
   single read paid a full calendar scan. Measured on the owner's own 20-event
   day, the payload was 20,022 bytes against a 9,216 ceiling.
   `scratch/_probe_cockpit_cold_cache.js` reproduces that; this stops it coming
   back. */
section('7. A payload too big for the property store lands in the cache');

const cached = bootServer(true, true);

function writeCached(fixture) {
  cached.get_cockpit_state = () => fixture;
  delete cached.__cache['COCKPIT_STATE_V2'];
  delete cached.__store['CACHE:COCKPIT_STATE'];
  delete cached.__store['CACHE:COCKPIT_STATE_TS'];
  delete cached.__store['CACHE:COCKPIT_STATE_DAY'];
  return {
    returned: cached.computeAndCacheCockpitState({ targetDateMs: Date.now() }),
    inCache: cached.__cache['COCKPIT_STATE_V2'],
    inProps: cached.__store['CACHE:COCKPIT_STATE'],
    day: cached.__store['CACHE:COCKPIT_STATE_DAY']
  };
}

/* Sized BETWEEN the two ceilings on purpose: the property store must refuse it
   and the cache must take it. Heavy in `whyThisBlockExists`, so the ladder sheds
   it first -- and the shed payload is what has to land. */
const between = cockpitFixture({
  dayStream: [
    { id: 'b1', type: 'study', title: 'Matris', whyThisBlockExists: emojiBlob(1400) },
    { id: 'b2', type: 'study', title: 'AI', whyThisBlockExists: emojiBlob(1400) }
  ]
});
const betweenBytes = Buffer.byteLength(JSON.stringify(between), 'utf8');

ok('the fixture is over the PROPERTY ceiling',
  betweenBytes > LIMIT, `${betweenBytes} bytes vs property limit ${LIMIT}`);
ok('and under the CACHE ceiling, so it has somewhere to go',
  betweenBytes < server.COCKPIT_CACHE_STORE_LIMIT_BYTES,
  `${betweenBytes} bytes vs cache limit ${server.COCKPIT_CACHE_STORE_LIMIT_BYTES}`);

const cachedRun = writeCached(between);
ok('the payload is written to the cache and NOT to the property',
  typeof cachedRun.inCache === 'string' && cachedRun.inProps === undefined,
  `cache=${typeof cachedRun.inCache} property=${typeof cachedRun.inProps}`);
ok('and the day marker lands with it, so the next read can be a hit',
  typeof cachedRun.day === 'string' && cachedRun.day.length === 10,
  `DAY=${cachedRun.day}`);
ok('it was still over the property ceiling, so the cache is what made it fit',
  Buffer.byteLength(cachedRun.inCache || '', 'utf8') > LIMIT,
  `${Buffer.byteLength(cachedRun.inCache || '', 'utf8')} bytes against a ${LIMIT} property ceiling`);

/* THE ORDER OF THE WRITE. The payload leaves the property before it enters the
   cache, so no interruption between the two can leave an older payload behind
   for the reader to fall back to and serve as fresh. */
ok('no stale property copy survives for a reader to fall back to',
  cachedRun.inProps === undefined,
  'a leftover property value under a current day key is served as fresh');

/* And a read is a HIT. Three reads, and the expensive path must not run at all:
   that is the difference between a cache and a comment about one. */
let cacheScans = 0;
const realState = cached.get_cockpit_state;
cached.get_cockpit_state = function () { cacheScans++; return realState.apply(null, arguments); };
for (let i = 0; i < 3; i++) cached.getCachedCockpitState();
cached.get_cockpit_state = realState;

ok('three reads are served from the cache without one recomputation',
  cacheScans === 0, `${cacheScans} expensive scan(s) across 3 reads`);

/* `description` was 8,849 of a real day's 20,022 bytes -- 44% of the payload --
   and the client reads it nowhere: an exhaustive grep of `webapp.html` finds no
   read of a `description` property outside four comments. It is no longer
   copied onto the stream item. The behavioural proof, over the owner's own
   twenty real events, is `scratch/_probe_cockpit_real_day.js`, which reports the
   payload falling from 20,022 to 10,993 bytes; this is the source guard that
   stops it being copied back on. */
ok('the raw calendar description is not copied onto the stream item',
  !/streamItem\.description\s*=/.test(stateSrc),
  'eight kilobytes the client never reads, shipped on every block of every day');

console.log(`\n${checks - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
