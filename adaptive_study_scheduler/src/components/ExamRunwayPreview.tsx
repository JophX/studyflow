import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { callServer } from '../services/backendBridge';
import { toRunwayPreview, RunwayPreview } from '../services/examPreview';
import { phaseStyle } from '../services/kinds';

/* Shown in the Add sheet while an exam is being entered: the run-up the planner will protect for it, drawn as its
   phases, and the planner's own sentence for why that long. Asked again (debounced) when the date, hours or title
   change. A failed read shows nothing; the exam can still be added. */
export function ExamRunwayPreview({ course, title, hours, dueIso }: { course: string; title: string; hours: number; dueIso: string }) {
  const [pv, setPv] = useState<RunwayPreview | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!dueIso || !course) { setPv(null); return; }
    let live = true;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await callServer('preview_exam_allocation', { course, title: title || 'Exam', hours, dueTime: dueIso });
        if (live) setPv(toRunwayPreview(res, Date.now()));
      } catch {
        if (live) setPv(null);
      } finally {
        if (live) setLoading(false);
      }
    }, 450);
    return () => { live = false; clearTimeout(t); };
  }, [course, title, hours, dueIso]);

  if (!pv) return loading ? <p className="flex items-center gap-1.5 text-caption text-muted"><Loader2 className="h-3 w-3 animate-spin" />Working out the run-up…</p> : null;
  const span = Math.max(1, pv.dueMs - pv.startMs);
  const d = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return (
    <div id="quickadd-exam-preview" className="grid gap-2 border-l-2 border-rule pl-4 py-0.5">
      <p className="text-small font-semibold text-ink">The planner will book a {pv.runwayDays}-day run-up, from {d(pv.startMs)}</p>
      <div className="flex h-2 overflow-hidden rounded-full bg-rule">
        {pv.phases.map((ph, i) => <div key={ph.name} style={{ width: `${((ph.endMs - ph.startMs) / span) * 100}%`, ...phaseStyle(i) }} title={ph.name} />)}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted">
        {pv.phases.map((ph, i) => (
          <span key={ph.name} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={phaseStyle(i)} />{ph.name} {d(ph.startMs)}</span>
        ))}
      </div>
      {pv.squeezed && <p className="text-caption font-medium text-attention">Fewer days are left than this run-up wants, so it starts today and is tighter.</p>}
      {pv.sentence && <p className="text-caption text-muted">{pv.sentence}</p>}
    </div>
  );
}
