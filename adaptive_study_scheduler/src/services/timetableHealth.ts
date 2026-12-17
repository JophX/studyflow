/* When the timetable was last read, and whether that is too long ago (2026-09-28). Pure.

   The server keeps the last TimeEdit sync's time and outcome (TIMEEDIT_LAST_SYNC, module1_timeedit.js). The scheduled
   syncs run daily; a read that is older than TIMETABLE_STALE_MS, or that failed, or that never happened, means the
   calendar may no longer match the timetable, so the app reads it again itself and Courses says so. */

export interface TimetableSync {
  atMs: number;
  ok: boolean;
  status?: string;
  error?: string;
  created?: number;
  updated?: number;
  errors?: number;
  feeds?: Record<string, { ok: boolean; events?: number; reason?: string }>;
}

/** A day and a bit: the daily 07:15 run plus slack, so one late run does not trigger a second read. */
export const TIMETABLE_STALE_MS = 30 * 3600000;

export function timetableStale(last: TimetableSync | null | undefined, nowMs: number): boolean {
  if (!last || typeof last.atMs !== 'number') return true;
  if (!last.ok) return true;
  return nowMs - last.atMs > TIMETABLE_STALE_MS;
}

const ago = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 2) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};

/** One line for Courses: when it was read, and what failed if anything did. */
export function timetableLine(last: TimetableSync | null | undefined, nowMs: number): { text: string; warn: boolean } {
  if (!last || typeof last.atMs !== 'number') return { text: 'Timetables not read yet.', warn: true };
  const failed = Object.keys(last.feeds || {}).filter((k) => last.feeds![k] && last.feeds![k].ok === false);
  if (!last.ok) {
    const why = failed.length ? failed.map((k) => `${k}${last.feeds![k].reason ? ` (${last.feeds![k].reason})` : ''}`).join(', ')
      : last.error || last.status || 'unknown reason';
    return { text: `Last timetable read ${ago(nowMs - last.atMs)} did not finish: ${why}.`, warn: true };
  }
  return { text: `Timetables read ${ago(nowMs - last.atMs)}.`, warn: nowMs - last.atMs > TIMETABLE_STALE_MS };
}
