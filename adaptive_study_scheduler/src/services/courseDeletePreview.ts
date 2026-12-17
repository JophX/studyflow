/* COURSE DELETE PREVIEW: the view-model behind CourseDeleteModal (P7-3).
 *
 * `delete_course {dryRun: true}` is the real teardown with every write skipped at its own site (module1_timeedit.js,
 * P2-3), so its counts are exactly what the delete would touch. This module turns that reply into what the confirm
 * screen shows: what goes, what stays, and whether the user may confirm at all. A delete is never offered without a
 * preview that loaded and says it changed nothing. Concluded lectures are history and always stay; the preview says
 * so with their number. */

export interface PreviewLine { label: string; count: number }

export interface DeletePreview {
  /** true only for a real preview: status "preview" and dryRun true */
  ok: boolean;
  courseCode: string;
  goes: PreviewLine[];
  stays: PreviewLine[];
  /** the server's warnings and errors, in its words */
  notes: string[];
  /** the message to show when the preview did not load */
  message: string;
  canConfirm: boolean;
}

export function previewParams(courseCode: string): { courseCode: string; dryRun: true } {
  return { courseCode, dryRun: true };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function toDeletePreview(reply: any): DeletePreview {
  const courseCode = String((reply && reply.courseCode) || '');
  const isPreview = !!reply && reply.status === 'preview' && reply.dryRun === true;
  if (!isPreview) {
    /* A reply that is not a preview is either an error (show its words) or, worse, a real teardown: a server that
       ignored the flag. Neither may lead to a confirm button. */
    const why = reply && reply.status === 'success'
      ? 'The server did not return a preview. Nothing is offered for deletion.'
      : String((reply && (reply.message || reply.error)) || 'The preview did not load, so the course cannot be deleted from here yet.');
    return { ok: false, courseCode, goes: [], stays: [], notes: [], message: why, canConfirm: false };
  }
  const removed: string[] = Array.isArray(reply.removed) ? reply.removed : [];
  const lectures = n(reply.lecturesDeleted);
  const items = n(reply.tasksDeleted);
  const blocks = n(reply.taskBlocksDeleted) + n(reply.sessionEventsDeleted);
  const records = n(reply.sessionsDeleted);
  const overrides = n(reply.overridesDeleted) + n(reply.overridesCleared);
  const triage = n(reply.triageDeleted);
  const kept = n(reply.lecturesKept);
  const goes: PreviewLine[] = [
    { label: plural(lectures, 'upcoming lecture or exam event', 'upcoming lecture and exam events'), count: lectures },
    { label: plural(items, 'task (exam, assignment or item)', 'tasks (exams, assignments and items)'), count: items },
    { label: plural(blocks, 'planned study block on the calendar', 'planned study blocks on the calendar'), count: blocks },
    { label: plural(records, 'study or catch-up record', 'study and catch-up records'), count: records },
    { label: plural(overrides, 'per-event setting', 'per-event settings'), count: overrides },
    { label: plural(triage, 'Triage inbox question', 'Triage inbox questions'), count: triage },
    { label: plural(removed.length, 'course setting (feed, policy or group)', 'course settings (feed, policy and group)'), count: removed.length },
  ].filter((l) => l.count > 0);
  const stays: PreviewLine[] = [
    { label: plural(kept, 'concluded lecture (kept as history)', 'concluded lectures (kept as history)'), count: kept },
  ].filter((l) => l.count > 0);
  const notes = [
    ...(Array.isArray(reply.errors) ? reply.errors : []),
    ...(Array.isArray(reply.warnings) ? reply.warnings : []),
  ].map(String);
  const errors = Array.isArray(reply.errors) ? reply.errors.length : 0;
  return {
    ok: true,
    courseCode,
    goes,
    stays,
    notes,
    message: goes.length === 0 ? 'Nothing belongs to this course yet, so deleting it only removes its card.' : '',
    canConfirm: errors === 0,
  };
}
