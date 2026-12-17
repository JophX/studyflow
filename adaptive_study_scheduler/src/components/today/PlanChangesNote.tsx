import React, { useState } from 'react';
import { ArrowRightLeft, X } from 'lucide-react';
import type { Course } from '../../types';
import { PlanDiff, diffWords, moveWords, whenWords } from '../../services/planDiff';
import { planAgeWords } from '../../services/lastPlan';
import { courseOf } from '../../services/todayModel';
import { CourseDot } from '../kit/Tags';
import { IconButton } from '../kit/Button';

/* What the planner changed (Q57): one ruled line, the list behind "What changed". Shown on Today and Week after a
   replan, and on open when the plan moved since this device last saw it (an overnight run, a timetable read). */

export interface PlanChanges { at: number; since: number | null; diff: PlanDiff }

export const PlanChangesNote: React.FC<{ changes: PlanChanges; courses: Course[]; nowMs: number; onDismiss: () => void; id?: string }> = (p) => {
  const [open, setOpen] = useState(false);
  const d = p.changes.diff;
  const lead = p.changes.since ? `Since ${planAgeWords(p.changes.since, p.nowMs)}, the planner changed your plan` : 'The planner just changed your plan';
  const rows = [
    ...d.moved.map((m) => ({ id: 'm' + m.toId, title: m.title, courseId: m.courseId, words: moveWords(m, p.nowMs) })),
    ...d.added.map((a) => ({ id: 'a' + a.id, title: a.title, courseId: a.courseId, words: `new, ${whenWords(a.startMs, p.nowMs)}` })),
    ...d.removed.map((r) => ({ id: 'r' + r.id, title: r.title, courseId: r.courseId, words: `taken out, was ${whenWords(r.startMs, p.nowMs)}` })),
  ];
  return (
    <div id={p.id} data-plan-changes={d.count} className="grid gap-2 border-l-[3px] border-ink/20 py-1 pl-4">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 pt-1 text-small text-ink">
          <ArrowRightLeft className="mr-1.5 inline h-3.5 w-3.5 -translate-y-px text-muted" aria-hidden="true" />
          {lead}: <span className="font-semibold">{diffWords(d)}</span>.
          {' '}
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-plan-changes-toggle
            className="font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">{open ? 'Hide' : 'What changed'}</button>
        </p>
        <IconButton label="Dismiss" onClick={p.onDismiss}><X className="h-4 w-4" /></IconButton>
      </div>
      {open && (
        <ul className="grid gap-1.5 pb-1" data-plan-changes-list>
          {rows.slice(0, 8).map((r) => (
            <li key={r.id} className="flex min-w-0 items-center gap-2 text-small">
              <CourseDot course={courseOf(p.courses, r.courseId)} className="!h-2 !w-2" />
              <span className="min-w-0 truncate font-medium text-ink">{r.title}</span>
              <span className="shrink-0 tabular text-muted">{r.words}</span>
            </li>
          ))}
          {rows.length > 8 && <li className="text-caption text-muted">and {rows.length - 8} more</li>}
        </ul>
      )}
    </div>
  );
};
