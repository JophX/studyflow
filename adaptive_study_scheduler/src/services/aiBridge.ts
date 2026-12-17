/* ONE AI PROTOCOL (student-first SF5, 2026-09-27): copy the app's state out, paste the AI's answer in.

   The student studies with a chat assistant that already has the material (the 50-page PDF, the lecture slides, what
   was just worked through); the app has the state (dates, what is done, what is next). Settled with the student: no API
   key; the bridge is copy-paste, made one tap each way. There were seven separate copy/paste boxes (plan import,
   passport set-up, break down, session report, Update with AI, Focus progress, the Focus report), each in its own
   corner. This is the one door: the app says what the AI needs, and whatever the AI answers is recognised and sent to
   the preview that already exists for it. Nothing is applied without that preview.

     plan              {tasks|deliverables|todos|events|calendarEvents|milestones|taskUpdates} or a Canvas export
                       -> Add > Paste a plan (planImport.ts parsePlan), per-row review, then add
     passport_update   the whole item, corrected (passportUpdate.ts) -> passport_apply_patch dry run: the diff in words
     passport_refine   a breakdown -> the same
     passport_report   which parts a session finished -> the same
     passport_ingest   a course's requirements from its page -> passport_create dry run
     progress          "PROGRESS: 12 of 28 exercises" (focusProgress.ts) -> update_task on the chosen work
   Pure: a probe bundles it and feeds it the AIs' answers. */

import type { Course } from '../types';
import { canvasLooksLikeDump, extractJson, resolveCourse } from './planImport';
import { parseProgressReply } from './focusProgress';

export type ReplyKind = 'plan' | 'passport_update' | 'passport_refine' | 'passport_report' | 'passport_ingest' | 'progress' | 'unknown';

export interface DetectedReply {
  kind: ReplyKind;
  /** The course the answer names (resolved against the student's courses), or null: the sheet then asks. */
  courseId: string | null;
  /** What the student reads: "An update to Matris's plan", "A new plan: 4 pieces of work". */
  label: string;
  /** The JSON to send on, without the routing fields the server does not take. */
  payload: unknown;
  /** Why it was not recognised, in words the student can pass back to the AI. */
  reason?: string;
}

const PLAN_KEYS = ['tasks', 'deliverables', 'todos', 'events', 'calendarEvents', 'milestones', 'taskUpdates'];
const PASSPORT_KINDS: ReplyKind[] = ['passport_update', 'passport_refine', 'passport_report', 'passport_ingest'];
const KIND_WORDS: Record<string, string> = {
  passport_update: 'An update to the course plan',
  passport_refine: 'A breakdown into parts',
  passport_report: 'What a study session finished',
  passport_ingest: 'A course set up from its page',
};

export function detectReply(text: string, courses: Course[]): DetectedReply {
  const raw = String(text || '').trim();
  if (!raw) return { kind: 'unknown', courseId: null, label: '', payload: null, reason: 'Paste the AI’s answer first.' };
  let json: unknown = null;
  try { json = extractJson(raw); } catch { json = null; }

  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const o = json as Record<string, unknown>;
    const type = String(o.type || '');
    const courseId = resolveCourse(o.courseId ?? o.course ?? null, courses);
    if ((PASSPORT_KINDS as string[]).includes(type)) {
      const payload: Record<string, unknown> = { ...o };
      delete payload.courseId;
      delete payload.course;
      const where = courseId ? ` for ${courses.find((c) => c.id === courseId || c.code === courseId)?.code || courseId}` : '';
      return { kind: type as ReplyKind, courseId, label: KIND_WORDS[type] + where, payload };
    }
    if (PLAN_KEYS.some((k) => Array.isArray(o[k]))) {
      const n = PLAN_KEYS.reduce((a, k) => a + (Array.isArray(o[k]) ? (o[k] as unknown[]).length : 0), 0);
      return { kind: 'plan', courseId, label: `A plan to add: ${n} item${n === 1 ? '' : 's'}`, payload: raw };
    }
    if (typeof o.done === 'number' || (typeof o.done === 'string' && /^\d+$/.test(o.done))) {
      return { kind: 'progress', courseId, label: 'Progress on one piece of work', payload: raw };
    }
  }
  if (Array.isArray(json) || canvasLooksLikeDump(json)) {
    const n = Array.isArray(json) ? json.length : 0;
    return { kind: 'plan', courseId: null, label: `A plan to add${n ? `: ${n} item${n === 1 ? '' : 's'}` : ''}`, payload: raw };
  }
  if (/progress\s*:/i.test(raw) || /\b\d+\s*(?:\/|of|av)\s*\d+\b/i.test(raw)) {
    const p = parseProgressReply(raw);
    if (p.ok) return { kind: 'progress', courseId: null, label: `Progress: ${p.done}${p.total != null ? ` of ${p.total}` : ''}${p.unit ? ' ' + p.unit : ''}`, payload: raw };
  }
  return {
    kind: 'unknown', courseId: null, label: '', payload: null,
    reason: json ? 'That JSON is not one of the answers the app asks for (it has no "type" the app knows, and no tasks). Paste the prompt again and ask your AI to answer in its format.'
      : 'No JSON and no "PROGRESS:" line in that answer. Ask your AI to answer in the format the prompt gives.',
  };
}

/** The line a context pack starts with, so the AI knows where it is and what the app needs from it. */
export function packHeader(courseLabel: string, nowMs: number): string {
  const d = new Date(nowMs);
  const p2 = (x: number) => (x < 10 ? '0' : '') + x;
  return `From my study app (StudyFlow), ${d.toDateString()} ${p2(d.getHours())}:${p2(d.getMinutes())}. Course: ${courseLabel}. You have my course material in this chat; the app has my dates and progress. Use both.`;
}
