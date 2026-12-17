import React from 'react';
import type { RowView } from '../../services/progressModel';
import { Meter } from './Meter';

/* THE SAME TWO LINES ON EVERY SCREEN (Q17, 2026-09-29: "we are so inconsistent in how progress is shown"):
     the fact      a thin bar and how far it is ("10 h of 31 h · 9 of 45 parts"): what has been done
     where it is  its status (Missed 22 Sep, Waiting for the result, Passed) and, if it is not finished, what the plan
                  will have done by its date. Only a forecast that is behind takes the attention colour.
   Progress and Work read the same RowView, so the two cannot tell different stories. */

const METER: Record<string, 'ok' | 'attention' | 'ink'> = { done: 'ok', ok: 'ink', short: 'attention', waiting: 'ink', todo: 'ink', next: 'ink' };

export const RequirementMeta: React.FC<{ row: RowView; className?: string }> = ({ row, className = '' }) => {
  const finished = row.tone === 'done' || row.tone === 'waiting';
  const words = row.status || row.forecast;
  return (
    <div className={`grid gap-1 ${className}`} data-req-meta>
      {!finished && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1"><Meter value={Math.round(row.fraction * 100)} max={100} thin tone={METER[row.tone] || 'ink'} label={`${row.name}: how far`}
            reach={row.reach ? row.reach.plan : null} mark={row.reach && row.reach.pace != null && row.reach.pace !== row.reach.plan ? row.reach.pace : null} /></div>
          {row.progressWords && <span className="shrink-0 text-caption tabular text-muted" data-req-fact>{row.progressWords}</span>}
        </div>
      )}
      {words && (
        <p className="text-caption" data-req-state>
          {row.status && <span className={`font-medium ${row.status.tone === 'done' ? 'text-ok' : 'text-ink'}`}>{row.status.word}</span>}
          {row.status && row.forecast && <span className="text-faint"> · </span>}
          {/* the pace kept and how long it was measured are said once, on the course (Progress) and on hover here: every row
              repeated "(9 h 45 min a day, last 4 days)" (2026-10-02) */}
          {row.forecast && <span className={row.forecast.tone === 'short' ? 'text-attention' : 'text-muted'} data-req-forecast title={row.forecast.text}>{row.forecast.text.replace(/\s*\(\d[^()]*a day, last \d+ days?\)/, '')}</span>}
        </p>
      )}
    </div>
  );
};
