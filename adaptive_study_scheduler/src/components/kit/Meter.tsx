import React from 'react';

/* A progress bar. Its tone is state (ok, attention, over) or ink; it never uses a kind colour, so "how much" and
   "what kind" do not share a signal.

   THE REACH (2026-10-02). Work's question is not only "how far am I" but "how far will I be by the date". `reach` (0..1)
   draws that as a paler continuation of the fill: where the finished plan takes it. `mark` (0..1) is a tick at where the
   pace kept lately takes it. A bar whose reach stops short of the end will not be ready in time, and it is visible
   before a word is read. */
export const Meter: React.FC<{ value: number; max: number; tone?: 'ink' | 'ok' | 'attention' | 'over'; label?: string; thin?: boolean; reach?: number | null; mark?: number | null }> = ({
  value,
  max,
  tone = 'ink',
  label,
  thin,
  reach,
  mark,
}) => {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;
  const fill = { ink: 'bg-ink', ok: 'bg-ok', attention: 'bg-attention', over: 'bg-over' }[tone];
  const h = reach != null || mark != null ? 'h-1.5' : thin ? 'h-1' : 'h-2';
  const reachPct = reach != null ? Math.max(pct, Math.min(100, Math.round(reach * 100))) : null;
  const markPct = mark != null ? Math.max(0, Math.min(100, Math.round(mark * 100))) : null;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className={`relative w-full rounded-full bg-sunk ${h}`}>
      {reachPct != null && <div className={`absolute inset-y-0 left-0 rounded-full ${fill} opacity-25`} style={{ width: `${reachPct}%` }} data-meter-reach={reachPct} />}
      <div className={`relative rounded-full ${fill} ${h} transition-[width] duration-500`} style={{ width: `${pct}%` }} />
      {markPct != null && <div className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-ink" style={{ left: `${markPct}%` }} data-meter-mark={markPct} title="At the pace you have kept lately" />}
    </div>
  );
};
