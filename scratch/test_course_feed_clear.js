/**
 * test_course_feed_clear.js — clearing a course's TimeEdit link un-configures it.
 *
 * THE DEFECT THIS PINS DOWN
 * ---------------------------------------------------------------------------
 * The user's report was "removin g them from here is not working, they rea
 * apperar when i reload". The screen they mean is the course row in Settings:
 * you paste a TimeEdit .ics link, press Save, and later clear the field and
 * press Save again.
 *
 * The clear did nothing. Two independent reasons, and both had to be fixed:
 *
 *   1. The CLIENT sent `timeEditUrl: teUrl || undefined`. `undefined` is dropped
 *      from the JSON payload, so `params.timeEditUrl !== undefined` was false and
 *      `update_course_policy` never entered the branch at all. The backend could
 *      not tell "cleared" from "not mentioned".
 *   2. The BACKEND wrote the feed only when the URL was non-empty:
 *      `if (rawUrl) { addCustomTimeEditFeed(...) }`. Even a request that did
 *      carry `timeEditUrl: ''` left `CUSTOM_TIMEEDIT_FEEDS` exactly as it was.
 *
 * So the link left the policy record and the screen, and stayed in the feed
 * configuration — and the next `syncTimeEdit` re-created every lecture from it.
 * Nothing was broken about the sync; the removal had simply never been asked
 * for. This test drives the real `update_course_policy` both ways, because the
 * claim is about the pair: sending `''` is only useful if the backend acts on
 * it, and the backend acting on it is only reachable if the client sends it.
 *
 * WHY THE TEST IS SHAPED THIS WAY
 * ---------------------------------------------------------------------------
 * It asserts on `CUSTOM_TIMEEDIT_FEEDS` and on the tag's UID-map entries (UIDMAP:<TAG> shards)
 * keys, not on the returned patch. The patch said `timeEditUrl: ''` the whole
 * time the feed was still configured — which is why a test of the reply, or of
 * the policy record, would have passed while the lectures kept coming back.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failures = 0;
function ok(label, cond, detail) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
}
function section(n) { console.log('\n' + n); }

const SHIPPED = path.join(path.resolve(__dirname, '..'), 'scratch_inspect');
const NOW = new Date(2026, 9, 5, 8, 0, 0);

function buildContext() {
  const props = {};
  const ctx = vm.createContext({
    console: { log: () => {}, warn: () => {}, error: () => {} },
    JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    encodeURIComponent, decodeURIComponent, escape, unescape,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props[k] === undefined ? null : props[k]),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: (k) => { delete props[k]; },
        getKeys: () => Object.keys(props),
        getProperties: () => Object.assign({}, props)
      }),
      getUserProperties: () => ({ getProperty: () => null, setProperty: () => {} }),
      getDocumentProperties: () => ({ getProperty: () => null, setProperty: () => {} })
    },
    Utilities: {
      formatDate: () => '', sleep: () => {}, computeDigest: () => [0],
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      base64Encode: (s) => s, base64Decode: (s) => s,
      newBlob: () => ({ getBytes: () => [] }), formatString: (s) => s,
      Charset: { UTF_8: 'UTF_8' }
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => 'fixture@example.invalid' }),
      getScriptTimeZone: () => 'Europe/Stockholm'
    },
    Logger: { log: () => {} },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => [],
      newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create: () => {} }) }), atHour: () => ({ create: () => {} }) }), create: () => {} }),
      deleteTrigger: () => {}
    },
    CalendarApp: {
      getDefaultCalendar: () => ({ getEvents: () => [], createEvent: () => null, getName: () => 'f', getId: () => 'f' }),
      getCalendarById: () => null
    },
    getActiveCalendar: () => ({ getEvents: () => [], createEvent: () => null }),
    MailApp: { sendEmail: () => {} },
    UrlFetchApp: { fetch: () => ({ getContentText: () => '{}', getResponseCode: () => 200 }) },
    HtmlService: {},
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {}, waitLock: () => {} }) },
    Clock: {
      now: () => new Date(NOW.getTime()), isSimulation: () => false, getState: () => ({}),
      set: () => {}, reset: () => {}, advanceMinutes: () => {}, advanceHours: () => {}, advanceToTime: () => {}
    }
  });
  for (const f of fs.readdirSync(SHIPPED).filter((x) => x.endsWith('.js')).sort()) {
    try { vm.runInContext(fs.readFileSync(path.join(SHIPPED, f), 'utf8'), ctx, { filename: f }); }
    catch (e) { console.log(`  (could not load ${f}: ${e.message})`); }
  }
  ctx.__props = props;
  ctx.__feeds = () => {
    try { return JSON.parse(props['CUSTOM_TIMEEDIT_FEEDS'] || '{}'); } catch (e) { return {}; }
  };
  /* the UID map lives in UIDMAP:<TAG>:<n> shards (P2-4c); since P8-1 the one-blob TIMEEDIT_UID_MAP is not read,
     so the suite reads it through the shipped getUidMap and plants shards */
  ctx.__uidMap = () => {
    try { return ctx.getUidMap() || {}; } catch (e) { return {}; }
  };
  ctx.__meta = () => {
    try { return JSON.parse(props['TIMEEDIT_FEED_META'] || '{}'); } catch (e) { return {}; }
  };
  return ctx;
}

/* A course with a live feed: configured, with two registered lectures and the
   metadata the detection bank reads. This is the state the user is in when they
   clear the field. */
function withFeed(ctx, tag, url, uids) {
  ctx.apiCall('update_course_policy', { courseId: tag, timeEditUrl: url });
  const map = ctx.__uidMap();
  const existing = ctx.__uidMap();
  const merged = Object.assign({}, existing);
  for (const u of uids) merged[tag + ':' + u] = { eventId: 'ev_' + u, status: 'ACTIVE' };
  const shard = {};   // this tag's shard, as saveUidMap would write it (the suite's property mock has no setProperties)
  for (const k of Object.keys(merged)) if (k.indexOf(tag + ':') === 0) shard[k] = merged[k];
  ctx.__props['UIDMAP:' + tag + ':0'] = JSON.stringify(shard);
  ctx.__props['TIMEEDIT_FEED_META'] = JSON.stringify(Object.assign({}, ctx.__meta(), {
    [tag]: { calName: 'TimeEdit-' + tag, codes: [], capturedAt: '2026-09-01T00:00:00Z' }
  }));
  return map;
}

/* ── 0. Harness ──────────────────────────────────────────────────────────── */
section('0. The harness drives the real action');
{
  const ctx = buildContext();
  ok('apiCall is defined', typeof ctx.apiCall === 'function');
  ok('update_course_policy is defined', typeof ctx.update_course_policy === 'function');
  ok('addCustomTimeEditFeed is defined', typeof ctx.addCustomTimeEditFeed === 'function');
  ok('removeCustomTimeEditFeed is defined', typeof ctx.removeCustomTimeEditFeed === 'function');
}

/* ── 1. Sending a URL configures the feed ────────────────────────────────── */
section('1. Saving a URL configures the feed');
{
  const ctx = buildContext();
  const res = ctx.apiCall('update_course_policy', { courseId: '5EL158', timeEditUrl: 'https://example.invalid/a.ics' });
  ok('the reply does not claim a refusal', !res.refusedSettings || !res.refusedSettings.timeEditUrl,
     JSON.stringify(res.refusedSettings));
  ok('CUSTOM_TIMEEDIT_FEEDS carries the tag', ctx.__feeds()['5EL158'] === 'https://example.invalid/a.ics',
     JSON.stringify(ctx.__feeds()));
}

/* ── 2. Clearing the URL un-configures it — the whole point ──────────────── */
section('2. Sending an empty URL removes the feed, its registrations and its metadata');
{
  const ctx = buildContext();
  withFeed(ctx, '5EL158', 'https://example.invalid/a.ics', ['u1', 'u2']);
  ok('the feed is configured to begin with', !!ctx.__feeds()['5EL158']);
  ok('its two uid registrations are present to begin with',
     Object.keys(ctx.__uidMap()).filter((k) => k.indexOf('5EL158:') === 0).length === 2);
  ok('its feed metadata is present to begin with', !!ctx.__meta()['5EL158']);

  const res = ctx.apiCall('update_course_policy', { courseId: '5EL158', timeEditUrl: '' });

  ok('the feed is GONE from CUSTOM_TIMEEDIT_FEEDS', !ctx.__feeds()['5EL158'],
     JSON.stringify(ctx.__feeds()));
  ok('its uid registrations are gone — so no pre-reads will be anchored to it',
     Object.keys(ctx.__uidMap()).filter((k) => k.indexOf('5EL158:') === 0).length === 0,
     JSON.stringify(Object.keys(ctx.__uidMap())));
  ok('its feed metadata is gone — so its tokens leave the detection bank',
     !ctx.__meta()['5EL158'], JSON.stringify(ctx.__meta()));
  ok('the reply does not claim a refusal', !res.refusedSettings || !res.refusedSettings.timeEditUrl,
     JSON.stringify(res.refusedSettings));
  ok('the policy no longer carries the URL', !res.policy.timeEditUrl, JSON.stringify(res.policy.timeEditUrl));
}

/* ── 3. Clearing a course that has no feed is a quiet no-op ──────────────── */
section('3. Clearing a course that never had a feed changes nothing and refuses nothing');
{
  const ctx = buildContext();
  /* A different course DOES have a feed, so "nothing was removed" is a claim
     about this tag rather than about an empty store. */
  withFeed(ctx, 'Andra', 'https://example.invalid/o.ics', ['o1']);
  ctx.apiCall('update_course_policy', { courseId: 'Tom', priority: 'high' });
  const uidBefore = JSON.stringify(ctx.__uidMap());
  const feedsBefore = JSON.stringify(ctx.__feeds());
  const res = ctx.apiCall('update_course_policy', { courseId: 'Tom', timeEditUrl: '' });
  ok('nothing was refused', !res.refusedSettings || Object.keys(res.refusedSettings).length === 0,
     JSON.stringify(res.refusedSettings));
  ok('CUSTOM_TIMEEDIT_FEEDS was not created or altered',
     JSON.stringify(ctx.__feeds()) === feedsBefore, JSON.stringify(ctx.__feeds()));
  ok('Tom did not appear in CUSTOM_TIMEEDIT_FEEDS', !ctx.__feeds()['Tom']);
  ok('no uid registrations were touched', JSON.stringify(ctx.__uidMap()) === uidBefore);
  /* A policy save legitimately writes (the record itself), so the claim is
     scoped to the feed state rather than to "the store is byte-identical" —
     which the other course's own setup would have made false anyway. */
}

/* ── 4. Other courses' feeds survive a clear ─────────────────────────────── */
section('4. Clearing one course leaves the others alone');
{
  const ctx = buildContext();
  withFeed(ctx, 'Matris', 'https://example.invalid/m.ics', ['m1']);
  withFeed(ctx, 'Prestanda', 'https://example.invalid/p.ics', ['p1']);
  ctx.apiCall('update_course_policy', { courseId: 'Matris', timeEditUrl: '' });
  ok('Matris is gone', !ctx.__feeds()['Matris']);
  ok('Prestanda is still configured', !!ctx.__feeds()['Prestanda'], JSON.stringify(ctx.__feeds()));
  ok('Prestanda still has its uid registration',
     Object.keys(ctx.__uidMap()).some((k) => k.indexOf('Prestanda:') === 0));
  ok('Prestanda still has its metadata', !!ctx.__meta()['Prestanda']);
}

/* ── 5. A refused write is reported, not swallowed ───────────────────────── */
section('5. A write that fails says so in refusedSettings');
{
  const ctx = buildContext();
  /* `addCustomTimeEditFeed` refuses an empty tag. Reaching it with an empty tag
     is not possible through this branch (a non-empty URL with a courseId is the
     only way in), so the refusal is provoked by removing the writer entirely —
     which is the shape of a partial deployment, and is exactly the case the old
     bare `catch(e) {}` would have hidden. */
  const saved = ctx.addCustomTimeEditFeed;
  ctx.addCustomTimeEditFeed = () => ({ error: 'feed store unavailable' });
  const res = ctx.apiCall('update_course_policy', { courseId: 'X', timeEditUrl: 'https://example.invalid/x.ics' });
  ok('the refusal is reported under the key that caused it',
     !!(res.refusedSettings && res.refusedSettings.timeEditUrl === 'feed store unavailable'),
     JSON.stringify(res.refusedSettings));
  ctx.addCustomTimeEditFeed = saved;
}

/* ── 6. The client's payload shape ───────────────────────────────────────── */
section('6. The client sends an emptied field instead of dropping the key');
{
  /* The other half of the fix, and the half a backend test cannot see: if the
     client omits the key, nothing above is reachable. Measured on the source
     rather than shouted about, because the browser is not available here. */
  // Era 3: the course sheet's "Timetable link" field (CoursesView saveUrl -> savePolicy) replaced handleSaveCourseUrls.
  const src = fs.readFileSync(
    path.join(path.resolve(__dirname, '..'), 'adaptive_study_scheduler', 'src', 'components', 'courses', 'CoursesView.tsx'),
    'utf8');
  const body = src.slice(src.indexOf('const saveUrl'));
  const payload = body.slice(0, body.indexOf('};'));
  ok('the save payload does NOT use `timeEditUrl: next || undefined` for the server',
     /onSave\(course, \{ timeEditUrl: next \}/.test(payload), payload.replace(/\s+/g, ' ').slice(0, 200));
  ok('an emptied field is sent (the trimmed value, even when it is empty)',
     /const next = url\.trim\(\);/.test(payload), payload.replace(/\s+/g, ' ').slice(0, 160));
  const saver = src.slice(src.indexOf('const savePolicy'), src.indexOf('const sync ='));
  ok('local state is put back when the server refuses or the call fails',
     (saver.match(/putBack\(\);/g) || []).length >= 2 && /if \(!v\.ok\) \{\s*putBack\(\);/.test(saver), saver.replace(/\s+/g, ' ').slice(0, 200));
}

/* ── Report ──────────────────────────────────────────────────────────────── */
console.log('');
if (failures === 0) console.log('all course-feed-clear assertions passed');
else console.log(`${failures} assertion(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
