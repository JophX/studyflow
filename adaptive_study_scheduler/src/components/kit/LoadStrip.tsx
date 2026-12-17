import React from 'react';
import type { DayLoad, LoadLimits } from '../../services/weekModel';
import { fmtMin } from '../../services/todayModel';

/** Hours to the nearest half, the half as ½: "13½" fits a phone's day column where "13.5" did not. */
export const halfHours = (min: number): string => { const v = Math.round(min / 30) / 2; const w = Math.floor(v); return v === w ? String(w) : (w ? w + '½' : '½'); };

/* The 14-day load strip: planned study per day against the planner's two lines, a normal day (baseline chunks) and
   the crunch ceiling (max chunks). Always 14 columns that fit the width (22 px each at 390 px); it never scrolls
   sideways. Bars use the state colours: ok, attention for a crunch day, over for a day past the ceiling. */

const BAR: Record<DayLoad['level'], string> = {
  light: 'bg-rule',
  normal: 'bg-ok',
  crunch: 'bg-attention',
  over: 'bg-over',
};

const H = 96;

export const LoadStrip: React.FC<{ loads: DayLoad[]; lim: LoadLimits; todayMs: number; onOpenDay?: (index: number) => void; compact?: boolean }> = ({ loads, lim, todayMs, onOpenDay, compact }) => {
  const scaleMax = Math.max(lim.maxChunks + 1, ...loads.map((l) => (l.studyMin + (l.projectedMin || 0)) / lim.chunkMin));
  const h = compact ? 56 : H;
  const y = (c: number) => (c / scaleMax) * h;
  return (
    <div className="grid gap-2" data-load-strip>
      <div className="relative grid gap-[3px] sm:gap-1.5" style={{ gridTemplateColumns: `repeat(${loads.length}, minmax(0, 1fr))` }}>
        {[{ c: lim.baselineChunks, tone: 'border-attention/60', label: `${lim.baselineChunks} normal` }, { c: lim.maxChunks, tone: 'border-over/60', label: `${lim.maxChunks} max` }].map((l) => (
          <div key={l.label} aria-hidden="true" className={`pointer-events-none absolute inset-x-0 border-t border-dashed ${l.tone}`} style={{ bottom: `${(compact ? 18 : 34) + y(l.c)}px` }}>
            {/* the two lines are named in the legend: their labels here ran into each other and the last day's bar (2026-10-02) */}
          </div>
        ))}
        {loads.map((l, i) => {
          const d = new Date(l.dayMs);
          const isToday = l.dayMs === todayMs;
          const proj = l.projectedMin || 0;
          const total = l.studyMin + proj;
          const tip = `${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}: ${fmtMin(l.studyMin)} study booked${proj ? `, about ${fmtMin(proj)} more in the plan` : ''}, ${fmtMin(l.classMin)} classes${l.exams ? `, ${l.exams} exam` : ''}`;
          return (
            <button
              key={l.dayMs}
              type="button"
              onClick={onOpenDay ? () => onOpenDay(i) : undefined}
              data-day={i}
              data-level={l.level}
              title={tip}
              aria-label={tip}
              className={`grid min-w-0 content-end justify-items-center gap-0.5 rounded-chip pt-3 ${onOpenDay ? 'cursor-pointer hover:bg-sunk' : 'cursor-default'}`}
            >
              {/* the hours; the unit only where there is room for it (Q16: "3.5h3.5h" ran together on a phone); a half as ½
                  ("13.513.513.5" ran together under All-in, 2026-10-02), in proportional digits: a tabular "1" is as wide as an "8" */}
              {!compact && <span className="whitespace-nowrap text-micro tracking-tight text-muted">{total > 0 ? <>{halfHours(total)}<span className="hidden sm:inline">h</span></> : ''}</span>}
              {/* booked (solid) under projected (hatched): the plan beyond the three days the planner books */}
              <div className="flex w-full max-w-7 flex-col justify-end px-px" style={{ height: h }}>
                {proj > 0 && <div className="w-full rounded-t-[4px] border border-dashed border-ink/30 bg-sunk" data-projected style={{ height: `${Math.max(2, y(proj / lim.chunkMin))}px` }} />}
                <div className={`w-full ${proj > 0 ? '' : 'rounded-t-[4px]'} ${BAR[l.level]}`} style={{ height: `${l.studyMin > 0 ? Math.max(2, y(l.studyMin / lim.chunkMin)) : proj > 0 ? 0 : 2}px` }} />
              </div>
              <span className={`text-micro font-semibold ${isToday ? 'text-ink underline decoration-2 underline-offset-2' : 'text-muted'}`}>{d.toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
              {!compact && (
                <span className="flex items-center gap-0.5 text-micro tabular text-faint">
                  {d.getDate()}
                  {l.exams > 0 && <span className="h-1.5 w-1.5 rounded-full bg-kind-exam" aria-label="exam" />}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const LoadLegend: React.FC<{ lim: LoadLimits; allIn?: boolean }> = ({ lim, allIn }) => {
  // a Push day is always full (Q103): its normal day IS the full day, said once ("a normal day (7 blocks)", "a full day (up to 7)")
  const full = lim.baselineChunks >= lim.maxChunks;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted">
      {full
        ? <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-ok" />a full day ({lim.maxChunks} blocks, every day at your pace)</span>
        : <>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-ok" />a normal day ({lim.baselineChunks} blocks)</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-attention" />a full day (up to {lim.maxChunks})</span>
        </>}
      <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-over" />{allIn ? 'past a full day (All-in has no limit)' : 'over your limit'}</span>
      <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-xs border border-dashed border-ink/30 bg-sunk" />in the plan, not booked yet (the planner books 3 days ahead)</span>
      <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-kind-exam" />exam</span>
      {!full && <span className="flex items-center gap-1"><span className="w-3 border-t border-dashed border-attention/60" />{lim.baselineChunks} blocks</span>}
      <span className="flex items-center gap-1"><span className="w-3 border-t border-dashed border-over/60" />{lim.maxChunks} blocks</span>
    </p>
  );
};
