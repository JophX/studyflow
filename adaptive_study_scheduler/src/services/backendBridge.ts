/**
 * Hardened Bridge between React Front-End and Google Apps Script / Node Engine.
 *
 * Guarantees:
 * 1. FIFO serialization for the `window.google.script.run` transport, so no two
 *    Apps Script calls are outstanding at once.
 * 2. In-flight request deduplication for identical concurrent actions.
 * 3. Backward-compatible return signatures (returns raw data directly; preserves `serverError`).
 *
 * WHAT (1) DOES AND DOES NOT BUY. The runner this file builds is already
 * per-call — `withSuccessHandler` returns a fresh runner object, so two
 * concurrent calls do not overwrite one another's handlers, and the original
 * "callback cross-wiring" premise does not hold here. What the queue does buy
 * is an execution cap: every Apps Script round trip is a separate server
 * execution, this app can fire a dozen of them in a burst (a save, a flush, a
 * rebalance, a cockpit refresh), and consumer accounts are limited to 30
 * concurrent executions. The queue turns that burst into a line.
 *
 * The cost is throughput, and it is real: the slowest handler in production is
 * `delete_course` at ~26 s (see the trace in `InteractiveSettingsView`), and a
 * call issued behind it waits for it. Reads are not exempt. If a burst ever
 * feels slow, this queue is the first place to look, and the honest fix is to
 * let `kind: 'read'` actions bypass it rather than to delete the dedup.
 */

declare global {
  interface Window {
    callServer?: (action: string, params?: any) => Promise<any>;
    google?: {
      script?: {
        run: {
          withSuccessHandler: (callback: (result: any) => void) => {
            withFailureHandler: (callback: (error: any) => void) => Record<string, Function>;
          };
        };
      };
    };
    __studyflow_openInspector?: (id: string) => void;
    __studyflow_setScope?: (scope: string) => void;
    __studyflow_navigateDay?: (delta: number) => void;
    __studyflow_resetLecture?: (id: string) => void;
  }
}

import { flightRecorder } from './flightRecorder';
import { isReadAction, isNonInvalidatingCall } from './readActions';
import { cacheGet, cachePut, cacheMarkStale, noteEpoch } from './readCache';
import { DURABLE_ACTIONS, REQUEST_ID_ACTIONS, configureOutbox, drainSoon, enqueue, outboxSize } from './outbox';

// -------------------------------------------------------------
// 1. Serialized Execution Queue for window.google.script.run
// -------------------------------------------------------------
let gasQueueTail: Promise<any> = Promise.resolve();

/* READS DO NOT WAIT IN THE LINE (speed, 2026-09-26). Every call costs ~3.5 s of Google starting the script, and this
   queue ran everything one after another: Passport's three reads took ~11 s, and a read behind a replan waited for
   the replan. A read (readActions.ts) now runs at once, alongside other reads, at most MAX_PARALLEL_READS at a time
   (the account allows 30 concurrent executions; writes keep the line, so their order and locking are unchanged). */
const MAX_PARALLEL_READS = 6;
let readsRunning = 0;
const readWaiters: (() => void)[] = [];

function callReadDirect(action: string, params: any): Promise<any> {
  const start = (): Promise<any> => {
    readsRunning++;
    return dispatchToGas(action, params).finally(() => {
      readsRunning--;
      const next = readWaiters.shift();
      if (next) next();
    });
  };
  if (readsRunning < MAX_PARALLEL_READS) return start();
  return new Promise((resolve, reject) => { readWaiters.push(() => { start().then(resolve, reject); }); });
}

/* How many writes are waiting in, or running at the head of, the line: a replan waits until it is empty (Q89). */
let writesInLine = 0;
export const writesPending = (): number => writesInLine;

/* A SHEET THAT IS BEING EDITED HOLDS THE REPLAN (2026-10-14, the student: "it takes forever to save"). A replan is 30-60 s
   in the same one line as every write, so one that fired while the Passport was still open (5 s after a tick, while the
   student read the next row) made the next click wait behind it. A sheet takes a hold while it is open and lets it go
   when it closes; the replan and the re-read wait for the release, and then run once for all the edits. */
let planHolds = 0;
export const planHeld = (): boolean => planHolds > 0;
export function holdPlan(): () => void {
  planHolds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    planHolds = Math.max(0, planHolds - 1);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('studyflow:plan-released'));
  };
}

function callViaGoogleScript(action: string, params: any): Promise<any> {
  if (isReadAction(action)) return callReadDirect(action, params);
  writesInLine++;
  const result = gasQueueTail.then(
    () => dispatchToGas(action, params),
    () => dispatchToGas(action, params)
  );
  result.then(() => { writesInLine--; }, () => { writesInLine--; });

  // Keep queue alive even if this specific invocation rejects
  gasQueueTail = result.catch(() => undefined);
  return result;
}

function dispatchToGas(action: string, params: any): Promise<any> {
  return new Promise((resolve, reject) => {
    try {
      const runner = window.google!.script!.run
        .withSuccessHandler((res: any) => resolve(res))
        .withFailureHandler((err: any) => reject(err));

      if (typeof (runner as any).callServer === 'function') {
        (runner as any).callServer(action, params);
      } else if (typeof (runner as any).apiCall === 'function') {
        (runner as any).apiCall(action, params);
      } else if (typeof (runner as any)[action] === 'function') {
        (runner as any)[action](params);
      } else {
        fetchViaHttp(action, params).then(resolve).catch(reject);
      }
    } catch (e) {
      fetchViaHttp(action, params).then(resolve).catch(reject);
    }
  });
}

// -------------------------------------------------------------
// 2. In-Flight Request Deduplication
// -------------------------------------------------------------
const inFlight = new Map<string, Promise<any>>();

/* Mutations where firing twice produces distinct side-effects must NOT be
   collapsed. This is a DENYLIST, so a mutating action that is not named here is
   deduplicated by default — which means the failure mode of forgetting an entry
   is a silently dropped user action, not a duplicate one. Anything that APPENDS a
   record (a task, a reflection, a logged minute) belongs in this set.

   `add_task` was the one append missing it. Two identical adds in one tick
   collapsed to a single task, and the caller of the second was told nothing —
   the same invisible-write-loss shape as the rest of this file's history. */
const NON_DEDUPABLE = new Set<string>([
  'add_debt',
  'repay_debt',
  'log_focus_session',
  'reflect_session',
  'create_event',
  'add_task',
]);

function stableStringify(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

/* A requestId is the same save's name on every resend (S11), not part of what the save is: a double tap of the same
   change is still the same write. */
function getDedupeKey(action: string, params: any): string {
  if (params && typeof params === 'object' && !Array.isArray(params) && 'requestId' in params) {
    const { requestId, ...rest } = params;
    void requestId;
    return action + '::' + stableStringify(rest);
  }
  return action + '::' + stableStringify(params);
}

// -------------------------------------------------------------
// 3. Core Call Dispatcher
// -------------------------------------------------------------
/* A WRITE IS SHARED ONLY WITH THE SAME WRITE JUST BEFORE IT (2026-09-29). Tick, untick, tick one box quickly: the third
   call is identical to the first, which was still in flight, so it was handed the first's promise and never sent; the
   server ended on "not done" while the screen said done. An identical write is now collapsed only when it is the last
   write in line (a double tap); once any other write has been queued after it, the repeat is sent in its own turn. */
let lastWriteKey: string | null = null;

/* ACTIVITY (2026-10-02). Every change takes ~3 s to reach the server and come back, and a tap that shows nothing for
   that long reads as a tap that did not register. Writes in flight are counted here; the app's activity bar and header
   status subscribe (useActivity). Reads are not counted: they run in the background and change nothing. */
/* By kind, so the header says what is happening: the student's own change ("Saving"), a replan, or the app's own
   timetable read, which is not something the student saved (it said "Saving..." on a reload with no tap at all). */
export type ActivityKind = 'save' | 'replan' | 'sync';
export interface Activity { save: number; replan: number; sync: number }
const activityKindOf = (action: string): ActivityKind => (action === 'rebalance' || action === 'rebalance_schedule' ? 'replan' : action === 'sync_timeedit' || action === 'sync_canvas' ? 'sync' : 'save');
let activity: Activity = { save: 0, replan: 0, sync: 0 };
const activityListeners = new Set<() => void>();
function bumpActivity(kind: ActivityKind, d: number) {
  activity = { ...activity, [kind]: Math.max(0, activity[kind] + d) };
  activityListeners.forEach((f) => { try { f(); } catch { /* a listener never breaks a call */ } });
}
export function subscribeActivity(f: () => void): () => void { activityListeners.add(f); return () => { activityListeners.delete(f); }; }
/** The changes on their way to the server now, by kind (a new object only when a count changes). */
export function currentActivity(): Activity { return activity; }

export async function callServer(action: string, params: any = {}): Promise<any> {
  const isRead = isReadAction(action);
  const key = getDedupeKey(action, params);
  const isDedupable = !NON_DEDUPABLE.has(action) && (isRead || lastWriteKey === key);
  if (!isRead) lastWriteKey = key;

  if (isDedupable) {
    const existing = inFlight.get(key);
    if (existing) return existing;
  }

  const startMs = Date.now();
  const genAtStart = writeGen;
  flightRecorder.record('API_REQUEST', { action });
  const kind = isRead ? null : activityKindOf(action);
  if (kind) bumpActivity(kind, +1);

  const promise = executeActualCall(action, params)
    .then((res) => {
      /* `dayStreamCount`/`openTasksCount` are the two numbers that answer "did
         the cockpit actually carry anything", which is the question an empty
         render leaves behind. Recorded here rather than at the call site so
         every RPC reports them without each caller remembering to.

         A SUCCESSFUL CALL CAN STILL CARRY AN ERROR, and this records it as one.
         `fetchViaHttp` returns `{status:'error', ...}` on a non-ok HTTP response
         instead of throwing, so the catch below never sees it; without this test
         a 500 would be traced as `API_SUCCESS` with the error hidden in an
         unrecorded envelope. */
      afterReply(action, params, key, res, genAtStart);
      const envelopeFailed = res && res.status === 'error';
      if (envelopeFailed) {
        flightRecorder.record('API_ERROR', {
          action,
          durationMs: Date.now() - startMs,
          error: String(res.message || 'error envelope'),
        });
      } else {
        flightRecorder.record('API_SUCCESS', {
          action,
          durationMs: Date.now() - startMs,
          dayStreamCount: res?.dayStream?.length,
          openTasksCount: res?.openTasks?.length,
        });
      }
      return res;
    })
    .catch((err) => {
      flightRecorder.record('API_ERROR', {
        action,
        durationMs: Date.now() - startMs,
        error: String(err?.message || err),
      });
      throw err;
    })
    .finally(() => {
      if (inFlight.get(key) === promise) {
        inFlight.delete(key);
      }
      if (kind) bumpActivity(kind, -1);
    });

  if (!NON_DEDUPABLE.has(action)) {   // registered even when not shared, so a double tap right behind it can find it
    inFlight.set(key, promise);
  }

  return promise;
}

/* The read cache's bookkeeping, for every reply (readCache.ts). The data epoch first: a changed one drops the cache.
   Then a successful read is kept, and a successful write drops everything (a preview or "seen" changes nothing and
   keeps it); a write that returns the fresh cockpit (rebalance, sync) puts it back as the page's 28-day read. */
/* A write completed while a read was running makes that read's reply suspect: it may have been computed before the
   write. Such a reply is returned to its caller but neither cached nor allowed to move the epoch back; and once a write
   completes, reads already in flight are no longer shared with new callers (they start their own, after the write). */
let writeGen = 0;

function afterReply(action: string, params: any, key: string, res: any, genAtStart: number) {
  try {
    if (!res || typeof res !== 'object') return;
    if (isReadAction(action) && genAtStart !== writeGen) return;
    noteEpoch(res.dataEpoch);
    const failed = res.status === 'error' || res.status === 'busy' || res.busy === true;
    if (failed) return;
    if (isReadAction(action)) {
      if (!(params && (params.dryRun === true || params.dryRun === 'true'))) cachePut(key, res);
      return;
    }
    if (isNonInvalidatingCall(action, params)) return;
    writeGen++;
    cacheMarkStale();
    /* Announce the write: screens that hold data another screen may have just changed (App's tasks after a passport
       edit) refresh themselves (App listens for 'studyflow:wrote'). */
    try { if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent('studyflow:wrote', { detail: { action } })); } catch { /* no DOM */ }
    for (const k of Array.from(inFlight.keys())) {
      if (isReadAction(k.slice(0, k.indexOf('::')))) inFlight.delete(k);
    }
    if (res.state && typeof res.state === 'object' && res.state.status !== 'error' && (res.state.dayStream || res.state.openTasks)) {
      cachePut(getDedupeKey('get_cockpit_state', COCKPIT_WINDOW), res.state);
    }
  } catch { /* the cache never breaks a call */ }
}

/** What a reply looks like without the fields that change on every call, to tell a real change from none. */
function comparable(res: any): string {
  if (!res || typeof res !== 'object') return JSON.stringify(res);
  const { serverMs, dataEpoch, timestamp, ...rest } = res;
  void serverMs; void dataEpoch; void timestamp;
  return stableStringify(rest);
}

/**
 * A read drawn from the last reply at once, refreshed in the background (stale-while-revalidate).
 * With a cached copy: resolves with it immediately, then asks the server; if the fresh reply differs, `onFresh` gets
 * it. Without one: waits for the server like callServer. Only for read actions; anything else goes to callServer.
 */
export async function readCached(action: string, params: any = {}, onFresh?: (fresh: any) => void): Promise<any> {
  if (!isReadAction(action)) return callServer(action, params);
  const key = getDedupeKey(action, params);
  const got = cacheGet(key);
  // nothing held, or only a stale copy and no way to replace it when fresh data comes: wait for the server
  if (got === undefined || (got.stale && !onFresh)) return callServer(action, params);
  const hit = got.v;
  /* A refresh that was running while a write completed may carry the world from BEFORE the write (2026-09-27: a date
     saved in the Passport vanished again when the older refresh landed). Such a reply never reaches the screen; the
     screen already has the write's own fresh reply. */
  const genAtStart = writeGen;
  callServer(action, params).then((fresh) => {
    if (genAtStart !== writeGen) return;
    if (onFresh && fresh && fresh.status !== 'error' && comparable(fresh) !== comparable(hit)) onFresh(fresh);
  }).catch(() => { /* the cached copy stands */ });
  return hit;
}

async function executeActualCall(action: string, params: any): Promise<any> {
  if (typeof window !== 'undefined' && window.google?.script?.run) {
    return callViaGoogleScript(action, params);
  }
  return fetchViaHttp(action, params);
}

async function fetchViaHttp(action: string, params: any = {}): Promise<any> {
  try {
    const res = await fetch('/api/callServer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, params }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`RPC call [${action}] failed HTTP ${res.status}:`, errText);
      return {
        status: 'error',
        message: `HTTP ${res.status}: ${errText}`,
        timestamp: new Date().toISOString(),
      };
    }

    return await res.json();
  } catch (error: any) {
    console.warn(`Network error calling [${action}]:`, error);
    return {
      status: 'error',
      message: error?.message || 'Network unavailable',
      fallback: true,
      timestamp: new Date().toISOString(),
    };
  }
}

if (typeof window !== 'undefined') {
  window.callServer = callServer;
}

/** Did the server answer "busy, nothing was changed" (its one lock was held, e.g. by a replan)? Top level or nested. */
export function isBusyReply(res: any): boolean {
  if (!res || typeof res !== 'object') return false;
  if (res.status === 'busy' || res.busy === true) return true;
  const inner = res.result;
  return !!(inner && typeof inner === 'object' && (inner.status === 'busy' || inner.busy === true));
}
/* No answer at all: google.script.run failed (it rejects), or the HTTP fallback could not reach the server. */
const isTransportReply = (res: any): boolean => !!(res && typeof res === 'object' && res.status === 'error' && res.fallback === true);

/* Writes a busy answer may be sent again for, at once (busy changed nothing): the durable ones, and these. */
const RETRY_ON_BUSY = new Set<string>(['attention_answer', 'passport_revert', 'passport_restore', 'passport_delete', 'passport_create']);
/** The waits between in-line tries of a write answered busy, before it is kept in the outbox (S11). */
export const BUSY_RETRY_MS = [1500, 3000, 6000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let reqSeq = 0;
const newRequestId = () => 'r' + Date.now().toString(36) + (++reqSeq).toString(36) + Math.random().toString(36).slice(2, 6);
function announceRetry(action: string, params: Record<string, unknown>, attempt: number) {
  try { if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent('studyflow:save-retrying', { detail: { action, params, attempt } })); } catch { /* no DOM */ }
}

/* NO TAP IS LOST (Q65, outbox.ts; S11). A change that is safe to send twice is sent at once when nothing waits.
   - Answered BUSY (the planner held the server's lock): busy changed nothing, so it is sent again after 1.5 s, 3 s, 6 s
     (said with 'studyflow:save-retrying' so a screen can show "Saving, retrying"); still busy, it is kept.
   - No answer at all: it is kept.
   Kept means on this device, sent in order later (outbox.ts), and the reply is { status: 'queued', queued: true,
   reason: 'busy' | 'offline' | 'waiting' }: the caller keeps the change as not yet saved (never settles it as saved)
   and says so where the student looks. A passport write carries a requestId, the same on every resend, so a resend of
   one that landed is answered, not applied twice. An answer that refuses the change is never kept: it is returned. */
export async function callServerDurable(action: string, params: Record<string, unknown> = {}): Promise<any> {
  const durable = DURABLE_ACTIONS.has(action);
  if (!durable && !RETRY_ON_BUSY.has(action)) return callServer(action, params);
  const p: Record<string, unknown> = REQUEST_ID_ACTIONS.has(action) && !params.requestId ? { ...params, requestId: newRequestId() } : params;
  const keep = (reason: string, wait: number) => { enqueue(action, p); drainSoon(wait); return { status: 'queued', queued: true, reason }; };
  if (durable && outboxSize() > 0) return keep('waiting', 0);
  for (let i = 0; ; i++) {
    let res: any;
    try {
      res = await callServer(action, p);
    } catch (e: any) {
      if (durable) return { ...keep('offline', 5000), message: String((e && e.message) || e) };
      throw e;
    }
    if (durable && isTransportReply(res)) return keep('offline', 5000);
    if (!isBusyReply(res)) return res;
    if (i >= BUSY_RETRY_MS.length) return durable ? keep('busy', 8000) : res;
    announceRetry(action, p, i + 1);
    await sleep(BUSY_RETRY_MS[i]);
  }
}
configureOutbox((a, p) => callServer(a, p).then((res) => {
  if (isTransportReply(res)) throw new Error(String(res.message || 'no connection'));
  return res;
}), (res) => {
  const err = serverError(res);
  if (err) return err;
  const inner = res && res.result;
  return inner && typeof inner === 'object' && (inner.status === 'error' || inner.status === 'busy') ? String(inner.message || 'The change was refused.') : null;
}, isBusyReply);

// -------------------------------------------------------------
// 4. Response Verdict Judge (Preserved for compatibility)
// -------------------------------------------------------------

/**
 * Did this reply say the action failed? If so, why — in words fit for a toast.
 *
 * WHY THIS EXISTS. `callServer` above never rejects for a backend failure: a
 * handler that answers `{status:'error', message:'…'}` resolves, exactly like a
 * successful one. So every `callServer(...).catch(...)` in the app is dead code
 * for the failure it was written to catch, and every `await` followed by an
 * unconditional success toast reports success for a write that was refused.
 *
 * The user's report of this was "adding one course did nothing this time" —
 * true, and invisible, because nothing in the UI was capable of noticing. The
 * fix belongs here rather than at each call site: a call site can only get it
 * right by remembering to ask, and a helper makes asking the default.
 *
 * Returns `null` when the reply does not claim failure, which includes both a
 * real success and a reply with no `status` at all — an unclassifiable reply is
 * not evidence of failure, and inventing one would train the user to ignore the
 * toast.
 *
 * `refusedSettings` counts as failure even though those replies carry
 * `status:'success'`, and that is deliberate rather than a liberty taken here.
 * Several save actions answer success per REQUEST and report refusals per KEY —
 * `update_course_policy` returns `{status:'success', storedSettings:[…7 names…],
 * refusedSettings:{timeEditUrl:'…'}}` — so a caller reading only `status` cannot
 * tell a save that stored everything from one that stored none of it. Those
 * replies were written to be read; until this line, nothing read them.
 */
export function serverError(res: any): string | null {
  if (res === undefined || res === null) return 'No response from the server.';
  if (typeof res === 'string') return null;
  if (res.error) return String(res.error);
  if (res.status === 'error') return String(res.message || res.error || 'The action failed.');
  if (res.status === 'forbidden') return String(res.message || 'You do not have access to that.');
  if (res.status === 'busy') return String(res.message || 'The server was busy — try again in a moment.');
  if (res.refusedSettings && typeof res.refusedSettings === 'object') {
    const refused = Object.keys(res.refusedSettings);
    if (refused.length) {
      return refused.map((k) => `${k}: ${res.refusedSettings[k]}`).join('; ');
    }
  }
  return null;
}

/* THE VERDICT HALF OF `reportServerReply`, SPLIT FROM THE PRESENTATION HALF.
 *
 * `reportServerReply` (InteractiveSettingsView) does two things: decides whether a
 * reply means the write happened, and surfaces that decision as a toast. Only the
 * second half needs to be in React. Separating them here lets a non-React caller
 * reach the SAME decision instead of re-implementing it or accepting one as an
 * argument.
 *
 * That distinction is load-bearing for `removeCourseFlow` (services/
 * courseRemovalFlow.ts), whose rollback turns entirely on this verdict. A flow that
 * took an injectable "did it work" callback could be handed a fake by its test —
 * and then the test would be asserting the fake, not the logic. Since `delete_course`
 * now reports "error" only when the course can still be resurrected, this function
 * IS the subject under test, so it is called for real.
 *
 * Behaviour is identical to the inline logic it replaces: an error envelope is a
 * failure; a reply carrying a `message` is a success that has something to say;
 * anything else is a success with nothing to add. */
export function serverReplyVerdict(res: any): { ok: boolean; message: string } {
  const err = serverError(res);
  if (err) return { ok: false, message: err };
  if (res && typeof res.message === 'string' && res.message.trim()) {
    return { ok: true, message: res.message.trim() };
  }
  return { ok: true, message: '' };
}

// -------------------------------------------------------------
// 5. Workstation Helper Endpoints
// -------------------------------------------------------------
/* The no-arg default horizon. 28 days, not 60: the client renders a 7-day week
   or a single day and never iterates the horizon it requests, so the extra 32
   days were paying a full serial calendar scan for data nothing on screen reads.
   Callers that want a different window still override it through `params`. */
/* The window the app draws from: the past week too (2026-09-27: the Week grid showed this week's Monday and Tuesday
   empty once they had passed -- the blocks done and skipped, even the lectures, gone), and four weeks ahead. The
   server counts `days` from the first day back, so 7 back + 28 ahead is 35. */
export const COCKPIT_WINDOW = { days: 35, days_back: 7 };

export async function fetchCockpitState(params: any = {}) {
  return callServer('get_cockpit_state', { ...COCKPIT_WINDOW, ...params });
}

export async function rebalanceBackendSchedule(params: any = {}) {
  /* The same window fetchCockpitState asks for: the app hydrates from the state this returns (X9). */
  return callServer('rebalance', { ...COCKPIT_WINDOW, ...params });
}

export async function explainPlanBackend(params: any = {}) {
  return callServer('explain_plan', params);
}

/* The Triage inbox (P7-1): what the classifier was not sure about, and the answers that settle it. */
export async function listTriageBackend(status: string = 'pending') {
  return callServer('list_triage', { status });
}

export async function resolveTriageBackend(fingerprint: string, decision: string, kindId?: string, choice?: string) {
  return callServer('resolve_triage', { fingerprint, decision, ...(kindId ? { kindId } : {}), ...(choice ? { choice } : {}) });
}

export async function getEventTypesBackend() {
  return callServer('get_event_types', {});
}

/* The registry settings tab (P7-2): every knob with its range, default and effective value, and the one writer. */
export async function getSystemSettingsBackend() {
  return callServer('get_system_settings', {});
}

export async function saveSystemSettingsBackend(params: { policies: Record<string, unknown>; reset?: string[] }) {
  return callServer('save_system_settings', params);
}

