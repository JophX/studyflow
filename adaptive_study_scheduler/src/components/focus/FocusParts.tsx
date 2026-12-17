import React from 'react';
import { Check, ChevronRight } from 'lucide-react';
import { useTicks } from '../passport/WorkTree';
import { fmtDuration } from '../../services/duration';

/* THE PARTS OF WHAT YOU ARE ON, ON THE CLOCK'S OWN SCREEN (design round 2, 2026-10-14): the next few
   parts still to do, tickable while the clock runs (the same ticks as the Passport, Work and the check-in: useTicks),
   so the student sees what they are doing without opening a drawer. The rest is one tap away. */
export interface FocusPart { id: string; name: string; hours: number; done: boolean }

export const FocusParts: React.FC<{
  courseId: string; title: string; parts: FocusPart[]; doneCount: number; total: number; freshness: unknown;
  onChanged: () => void; onAll?: () => void; max?: number; heading?: React.ReactNode;
}> = ({ courseId, title, parts, doneCount, total, freshness, onChanged, onAll, max = 3, heading }) => {
  const ticks = useTicks(courseId, onChanged, freshness);
  const next = parts.filter((x) => !x.done || ticks.pending[x.id] === true).slice(0, max);
  return (
    <section id="focus-parts" aria-label={`Parts of ${title}`} className="grid w-full max-w-md gap-1 rounded-surface border border-rule p-3 text-left">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <p className="min-w-0 truncate text-caption font-semibold text-muted">{heading || `Parts of ${title}`}</p>
        <p className="shrink-0 tabular text-caption text-muted" data-parts-count>{doneCount}/{total} done</p>
      </div>
      {next.length === 0 ? <p className="px-1 py-1 text-small text-muted">Every part is ticked.</p> : (
        <ul className="grid">
          {next.map((x) => {
            const done = ticks.pending[x.id] !== undefined ? ticks.pending[x.id] : x.done;
            return (
              <li key={x.id} className="flex items-center gap-2.5 py-1">
                <button type="button" aria-pressed={done} aria-label={done ? `Mark ${x.name} not done` : `Mark ${x.name} done`} data-focus-part={x.id} data-quicktick={x.id}
                  onClick={() => ticks.tick(x.id, !done, `${x.name}: ${done ? 'not done' : 'done'}.`)}
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-chip border cursor-pointer ${done ? 'border-ok bg-ok text-on-ink' : 'border-rule'}`}>
                  {done && <Check className="h-3.5 w-3.5" />}
                </button>
                <span className={`min-w-0 flex-1 truncate text-small ${done ? 'text-muted line-through' : 'text-ink'}`}>{x.name}</span>
                {x.hours > 0 && <span className="tabular shrink-0 text-caption text-muted">{fmtDuration(Math.round(x.hours * 60))}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {onAll && total > next.length && (
        <button type="button" onClick={onAll} data-parts-all
          className="inline-flex items-center gap-1 justify-self-start px-1 pt-1 text-caption font-medium text-muted hover:text-ink cursor-pointer">
          Show all {total} parts<ChevronRight className="h-3.5 w-3.5" />
        </button>
      )}
    </section>
  );
};
