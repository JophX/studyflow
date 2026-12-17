/* The read cache (speed, 2026-09-26). Every server call costs ~3.5 s of Google starting the script, so a screen the
   student has seen is drawn from the last reply at once and refreshed in the background (backendBridge.readCached).

   Careful by construction:
   - only successful replies of READ actions are kept (readActions.ts);
   - ANY successful write marks everything stale (backendBridge.callServer), and so does a reply whose data epoch differs
     from the one the cache was filled under (a trigger or another device changed something): see STALE, NOT GONE below;
   - kept in memory and in this browser's localStorage (the student asked for "remember across reloads"), under a key
     that includes the build, so a new deploy never reads an old shape; storage failures are ignored (private window,
     full quota): the cache is then memory only;
   - a size cap: the newest entries are kept when the stored copy would pass ~1.5 MB. */

declare const __STUDYFLOW_BUILD__: string | undefined;
const BUILD = typeof __STUDYFLOW_BUILD__ !== 'undefined' ? __STUDYFLOW_BUILD__ : 'dev';
const LS_KEY = 'sf_readcache_' + BUILD;
const LS_CAP = 1_500_000;

interface Entry { v: any; at: number; stale?: boolean }
const mem = new Map<string, Entry>();
let loaded = false;
let epoch: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function storage(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

function load() {
  if (loaded) return;
  loaded = true;
  const ls = storage();
  if (!ls) return;
  try {
    // older builds' caches are removed, not read
    for (let i = ls.length - 1; i >= 0; i--) {
      const k = ls.key(i);
      if (k && k.indexOf('sf_readcache_') === 0 && k !== LS_KEY) ls.removeItem(k);
    }
    const raw = ls.getItem(LS_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    epoch = o.epoch || null;
    for (const k of Object.keys(o.entries || {})) mem.set(k, o.entries[k]);
  } catch { /* unreadable: start empty */ }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const ls = storage();
    if (!ls) return;
    try {
      const newest = Array.from(mem.entries()).sort((a, b) => b[1].at - a[1].at);
      const entries: Record<string, Entry> = {};
      let size = 0;
      for (const [k, e] of newest) {
        const n = k.length + JSON.stringify(e).length;
        if (size + n > LS_CAP) continue;
        entries[k] = e; size += n;
      }
      ls.setItem(LS_KEY, JSON.stringify({ epoch, entries }));
    } catch { /* quota or private mode: memory only */ }
  }, 400);
}

/* STALE, NOT GONE (2026-09-28: "why are some things not saved to cache, like the progress chart"). A write, or data
   changed elsewhere (a new epoch), used to empty the whole cache, and in this app nearly every action is a write (a
   tick, a replan, the timetable check), so the Progress chart waited ~3 s on nearly every open. Entries are now kept
   and marked stale: a screen that takes the fresh reply when it comes (readCached with onFresh; every cached screen
   does) is drawn from the last copy at once, and the fresh one replaces it a moment later. A read without onFresh
   never gets a stale copy. A reply computed before a write still never lands (backendBridge's writeGen). */
export function cacheGet(key: string): { v: any; stale: boolean } | undefined {
  load();
  const e = mem.get(key);
  return e ? { v: e.v, stale: !!e.stale } : undefined;
}

export function cachePut(key: string, value: any): void {
  load();
  mem.set(key, { v: value, at: Date.now() });
  scheduleSave();
}

/** Everything held is from before a change: kept for an instant first draw, and refreshed before it is trusted. */
export function cacheMarkStale(): void {
  load();
  mem.forEach((e) => { e.stale = true; });
  scheduleSave();
}

/** A reply's data epoch: a change from the one the cache holds means the data moved elsewhere: all of it is stale. */
export function noteEpoch(next: unknown): void {
  load();
  if (typeof next !== 'string' || !next) return;
  if (epoch !== null && epoch !== next) mem.forEach((e) => { e.stale = true; });
  if (epoch !== next) { epoch = next; scheduleSave(); }
}

/** For probes: the number of entries and the epoch held. */
export function cacheStats(): { entries: number; epoch: string | null } {
  load();
  return { entries: mem.size, epoch };
}
