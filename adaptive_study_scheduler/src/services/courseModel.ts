/* The Courses screen's view-model. Pure. */
import type { Course } from '../types';

/** The chip colours offered when a course is added or recoloured. A chip colour is the course's identity only; it
    never colours a calendar event (colour means kind, kinds.ts). */
/* The same eight as rules.js COURSE_APP_PALETTE: no green (done), red (exam) or yellow (catch-up), 2026-09-28. */
export const CHIP_COLOURS = ['#2563EB', '#7C3AED', '#DB2777', '#EA580C', '#92400E', '#475569', '#C026D3', '#1E3A8A'];

/**
 * The backend key for a new course. It becomes the container id (`course_<code>`), the feed tag, the policy key and
 * the delete argument, so it is derived once and never re-derived when the name changes.
 *
 * Best first: a real course code found in the feed URL (the university's own identifier), then a slug of the name,
 * then a timestamped fallback. A code already taken gets a suffix, because two courses sharing a key would share
 * their records and a delete of either would take both.
 */
export function deriveCourseCode(name: string, feedUrl: string, taken: string[]): string {
  const m = String(feedUrl || '').match(/\b([A-Za-z]{2,4}\d{3,4}[A-Za-z]?|\d[A-Za-z]{2}\d{3})\b/);
  const slug = String(name || '').replace(/[^a-zA-Z0-9]/g, '');
  const base = (m ? m[1] : slug).toUpperCase().slice(0, 10) || `CRS_${Date.now().toString().slice(-4)}`;
  const used = new Set(taken.map((c) => String(c || '').toUpperCase()));
  let code = base;
  let n = 2;
  while (used.has(code)) {
    const suffix = `_${n++}`;
    code = base.slice(0, Math.max(1, 10 - suffix.length)) + suffix;
  }
  return code;
}

/** One line of what a course is set to, for the list: only what differs from the global settings. */
export function ruleSummary(c: Course): string {
  const r = c.rules || {};
  const parts: string[] = [];
  const chunk = r.chunkMin ?? c.customChunkMinutes;
  if (chunk) parts.push(`${chunk}m chunks`);
  if (r.preread === false) parts.push('no pre-reads');
  if (r.review === false) parts.push('no reviews');
  if (c.priority === 'high') parts.push('high priority');
  if (c.priority === 'low') parts.push('low priority');
  return parts.join(', ');
}
