/* "Study in the harness": a link from a block, a task or a passport step to the student's local study app, which opens
   that course's folder and times the session against the same task and block (it reports back through StudyFlow's own
   log_focus_session). The address is a per-device preference like the theme: kept in this browser (localStorage, via
   deviceNotes), never on the server. Unset means the default below; 'off' hides the link everywhere. */
import { readDeviceNote, writeDeviceNote } from './deviceNotes';

export const HARNESS_DEFAULT = 'http://localhost:3000';
const KEY = 'harness_url';
const OFF = 'off';

/** "localhost:3000/" -> "http://localhost:3000"; null when it is not an http(s) address. */
export function normalizeHarnessUrl(raw: string): string | null {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch { return null; }
}

/** The harness address to link to, or null when the student turned the link off. */
export function readHarnessBase(): string | null {
  const v = readDeviceNote(KEY);
  if (v === OFF) return null;
  return (v && normalizeHarnessUrl(v)) || HARNESS_DEFAULT;
}

/** Saves the address; '' puts the default back, null turns the link off. Returns false for an address that is not http(s). */
export function writeHarnessBase(v: string | null): boolean {
  if (v === null) { writeDeviceNote(KEY, OFF); return true; }
  if (!v.trim()) { writeDeviceNote(KEY, ''); return true; }
  const n = normalizeHarnessUrl(v);
  if (!n) return false;
  writeDeviceNote(KEY, n === HARNESS_DEFAULT ? '' : n);
  return true;
}

/** True when something answers at the address, false when it does not (or the browser blocks the check: an http address
    from an https page can be blocked, so a false is "could not reach", not proof it is down). No-cors: only a connection is tested. */
export async function harnessReachable(base: string | null, ms = 3000): Promise<boolean> {
  if (!base) return false;
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => { try { ac && ac.abort(); } catch { /* */ } }, ms);
  try { await fetch(base + '/', { mode: 'no-cors', cache: 'no-store', signal: ac ? ac.signal : undefined }); return true; }
  catch { return false; } finally { clearTimeout(t); }
}

/** What the study app should do for a block (S07). */
export const HARNESS_PURPOSES = ['lesson', 'preview', 'lecture-review', 'catch-up', 'tutor', 'exam-practice', 'mock-exam', 'checkin', 'review'] as const;
export type HarnessPurpose = typeof HARNESS_PURPOSES[number];

/** The purpose of a study block, from its kind and (for exam work) its phase word in the title. Null for no block. */
export function harnessPurpose(b: { type?: string | null; title?: string | null } | null | undefined): HarnessPurpose | null {
  if (!b || !b.type) return null;
  switch (b.type) {
    case 'pre_read': return 'preview';
    case 'post_review': return 'lecture-review';
    case 'catch_up': return 'catch-up';
    case 'assignment_milestone': return 'tutor';
    case 'quick_drill': return 'review';
    case 'exam_prep': {
      const r = String(b.title || '').toLowerCase();
      if (/gamla|past|mock|old/.test(r)) return 'mock-exam';
      if (/problem/.test(r)) return 'exam-practice';
      if (/concept/.test(r)) return 'lesson';
      return 'exam-practice';
    }
    default: return 'lesson';
  }
}

/** The deep link: course plus task, or course plus block (or all three), plus what it is for and, for a pre-read or
    review, the lecture's event id. Null when there is no course code or no address. */
export function harnessStudyUrl(base: string | null, p: { courseCode?: string | null; taskId?: string | null; blockId?: string | null; purpose?: string | null; lectureId?: string | null }): string | null {
  const course = String(p.courseCode || '').trim();
  if (!base || !course || !(p.taskId || p.blockId)) return null;
  const q = new URLSearchParams({ course });
  if (p.taskId) q.set('task', String(p.taskId));
  if (p.blockId) q.set('block', String(p.blockId));
  if (p.purpose && (HARNESS_PURPOSES as readonly string[]).indexOf(p.purpose) >= 0) q.set('purpose', p.purpose);
  if (p.lectureId) q.set('lecture', String(p.lectureId));
  return `${base}/study?${q.toString()}`;
}

export const CATCH_UP_KINDS = ['lecture', 'seminar', 'lab', 'exercise', 'block', 'reading', 'work', 'other'] as const;
export type CatchUpKind = typeof CATCH_UP_KINDS[number];
const ymd = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Anything missed or skipped, opened in the study app (rule 31: not only lectures):
    /study?purpose=catch-up&kind=<lecture|seminar|lab|exercise|block|reading|work|other>&item=<id>&itemTitle=&itemDate=<YYYY-MM-DD>
    &course=<StudyFlow course name>&minutes=&block=&next=&nextTitle=&nextDate=<YYYY-MM-DD>.
    Minutes: 5 to 240, 20 when it is not a number. block, next, nextTitle and nextDate are left out when unknown. */
export function harnessCatchUpUrl(base: string | null, p: { kind: string; id: string; title: string; dateMs: number; course: string; minutes: number; blockId?: string | null; nextId?: string | null; nextTitle?: string | null; nextDateMs?: number | null }): string | null {
  if (!base || !String(p.course || '').trim() || !p.id) return null;
  const m = Number.isFinite(p.minutes) ? Math.min(240, Math.max(5, Math.round(p.minutes))) : 20;
  const kind = (CATCH_UP_KINDS as readonly string[]).indexOf(p.kind) >= 0 ? p.kind : 'other';
  const q = new URLSearchParams();
  q.set('purpose', 'catch-up'); q.set('kind', kind); q.set('item', String(p.id)); q.set('itemTitle', String(p.title || ''));
  q.set('itemDate', ymd(p.dateMs)); q.set('course', String(p.course).trim()); q.set('minutes', String(m));
  if (p.blockId) q.set('block', String(p.blockId));
  if (p.nextId) q.set('next', String(p.nextId));
  if (p.nextTitle) q.set('nextTitle', String(p.nextTitle));
  if (p.nextDateMs) q.set('nextDate', ymd(p.nextDateMs));
  return `${base}/study?${q.toString()}`;
}

/** S09: the study app's course set-up for this course. Null with no course code or no address. */
export function harnessSetupUrl(base: string | null, courseCode: string | null | undefined): string | null {
  const course = String(courseCode || '').trim();
  if (!base || !course) return null;
  return `${base}/course/new?${new URLSearchParams({ course }).toString()}`;
}

/** Opens a link in a new tab (from a click handler: a popup the user asked for). */
export function openHarness(url: string): void {
  try { window.open(url, '_blank', 'noopener'); } catch { /* popups blocked */ }
}
