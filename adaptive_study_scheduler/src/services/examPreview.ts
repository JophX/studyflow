/* What adding an exam will book, before it is added: preview_exam_allocation (plan_explainer.js explainExamRunway)
   answers with the runway the planner will protect and the sentence that explains it. This turns that reply into
   the phases the engine will title the blocks with (20% concept review, 45% problem sets, 35% past exams by chunk,
   then the rest day), with dates, so the form can draw the run-up. Pure. */

const DAY = 86400000;

export interface RunwayPhase {
  name: string;
  startMs: number;
  endMs: number;
}

export interface RunwayPreview {
  sentence: string;
  estHours: number;
  runwayDays: number;
  startMs: number;
  dueMs: number;
  /** Fewer days are left than the runway wants: the run-up is squeezed. */
  squeezed: boolean;
  phases: RunwayPhase[];
}

export function toRunwayPreview(res: any, nowMs: number): RunwayPreview | null {
  const a = res && res.status === 'success' ? res.allocation : null;
  if (!a || a.available === false) return null;
  const dueMs = new Date(a.dueTime).getTime();
  const runwayDays = Number(a.bookedDays ?? a.runwayDays);
  if (!isFinite(dueMs) || !(runwayDays > 0)) return null;
  const taperMs = (Number(a.taperHours) || 24) * 3600000;
  const startMs = Math.max(nowMs, dueMs - runwayDays * DAY);
  const workEnd = Math.max(startMs, dueMs - taperMs);
  const span = workEnd - startMs;
  const at = (f: number) => startMs + span * f;
  return {
    sentence: String(a.sentence || res.sentence || ''),
    estHours: Number(a.estHours) || 0,
    runwayDays,
    startMs,
    dueMs,
    squeezed: typeof a.daysUntilDue === 'number' && a.daysUntilDue < runwayDays,
    phases: [
      { name: 'Concept review', startMs: at(0), endMs: at(0.2) },
      { name: 'Problem sets', startMs: at(0.2), endMs: at(0.65) },
      { name: 'Past exams', startMs: at(0.65), endMs: workEnd },
      { name: 'Rest', startMs: workEnd, endMs: dueMs },
    ],
  };
}
