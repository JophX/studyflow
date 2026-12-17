import React, { useState } from 'react';
import type { Course } from '../../types';
import { Sheet } from '../kit/Sheet';
import { Button } from '../kit/Button';
import { CourseChip } from '../kit/Tags';
import { Input } from '../kit/Field';
import { courseOf } from '../../services/todayModel';
import type { FitChoice, FitView } from '../../services/fitModel';
import { crunchRowTitle, type CrunchRow } from '../../services/crunchModel';

/* "Make the plan fit" (student-first SF3): the one decision, where the daily red wall used to be. Each row is a real
   choice with what it buys (the engine's own projection, services/fitModel.ts), every action has an Undo on its toast,
   and "Keep the plan as it is" is an answer too: nothing here is forced. */

export interface FitPlanSheetProps {
  open: boolean;
  view: FitView | null;
  courses: Course[];
  onClose: () => void;
  onDefer: (taskId: string) => Promise<void> | void;
  onSpare: (taskId: string) => Promise<void> | void;
  onSetLimit: (limit: number) => Promise<void> | void;
  /** All-in on (C4). */
  onAllIn?: () => Promise<void> | void;
  /** All-in is already on: every free hour is planned (Q92 says so instead of offering it) */
  allInOn?: boolean;
  /** "Focus on this" until its date (lean_in): it gets the days first (Q92, measured in the row) */
  onLeanIn?: (taskId: string) => Promise<void> | void;
  /** a new estimate of the hours it still needs: the estimate moves by the difference (update_task deltaHours) */
  onSetNeed?: (taskId: string, deltaHours: number) => Promise<void> | void;
  onKeep: () => void;
}

/* "Needs less than that?": the hours it still needs, typed, the estimate moved by the difference (its Undo puts it back). */
function NeedEditor({ row, busy, onSave }: { row: CrunchRow; busy: boolean; onSave: (hours: number) => void }) {
  const [v, setV] = useState(String(Math.round(row.needMin / 60)));
  const h = Number(v);
  const changed = isFinite(h) && h >= 0 && Math.abs(h * 60 - row.needMin) >= 30;
  return (
    <form className="flex flex-wrap items-center gap-2 text-caption" data-fit-need={row.id}
      onSubmit={(e) => { e.preventDefault(); if (changed) onSave(h); }}>
      <label htmlFor={`fit-need-${row.id}`} className="text-muted">Needs less? Hours it still needs</label>
      <span className="w-20 shrink-0"><Input id={`fit-need-${row.id}`} type="number" inputMode="numeric" min={0} step={1} value={v} onChange={(e) => setV(e.target.value)} className="h-8 text-small tabular" /></span>
      <Button type="submit" size="sm" variant="quiet" busy={busy} disabled={!changed}>Save</Button>
    </form>
  );
}

export const FitPlanSheet: React.FC<FitPlanSheetProps> = ({ open, view, courses, onClose, onDefer, onSpare, onSetLimit, onAllIn, allInOn, onLeanIn, onSetNeed, onKeep }) => {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<void> | void) => {
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
  };
  const courseChip = (c: string | null) => <CourseChip course={courseOf(courses, c || '') || (c ? ({ id: c, code: c, name: c } as Course) : undefined)} />;
  const act = (c: FitChoice) => (c.action === 'defer' ? onDefer(c.id) : onSpare(c.id));

  return (
    <Sheet open={open} onClose={onClose} id="fit-plan" title="Make the plan fit"
      subtitle={view ? (view.crunch ? 'You choose what changes; each choice says what it buys, and every one can be undone.' : view.detail) : 'Everything fits now.'}
      footer={<div className="flex flex-wrap justify-between gap-2">
        <Button variant="quiet" onClick={() => { onKeep(); onClose(); }} data-fit-keep>Keep the plan as it is</Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </div>}>
      {!view ? (
        <p className="text-small text-muted">Your plan holds everything before its dates.</p>
      ) : (
        <div className="grid gap-5">
          <p className="text-body font-semibold text-ink" data-fit-headline>{view.headline}</p>

          {/* WHICH DAYS ARE OVER (Q92): what gets less time there as planned, and what each way out buys */}
          {view.crunch && (
            <section className="grid gap-2" data-fit-crunch>
              <h3 className="text-small font-semibold text-ink">What gets less time</h3>
              <p className="text-small text-muted">{view.crunch.need}{allInOn ? ' All-in is on: every free hour before then is already planned.' : ''}{view.atPaceWords ? ' ' + view.atPaceWords : ''}</p>
              <ul className="grid divide-y divide-rule border-y border-rule">
                {view.crunch.rows.map((r) => (
                  <li key={r.id} className="grid gap-2 py-3" data-fit-crunch-row={r.id}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <p className="text-small font-medium text-ink">{crunchRowTitle(r.name)}</p>
                      <p className="text-caption text-muted tabular">{r.words}</p>
                    </div>
                    {r.first && onLeanIn && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 flex-1 text-caption text-muted">{r.first}</p>
                        <Button size="sm" busy={busy === 'lean:' + r.id} disabled={busy !== null} onClick={() => run('lean:' + r.id, () => onLeanIn(r.id))} data-fit-first={r.id}>Focus on this</Button>
                      </div>
                    )}
                    {onSetNeed && <NeedEditor row={r} busy={busy === 'need:' + r.id}
                      onSave={(h) => run('need:' + r.id, () => onSetNeed(r.id, Math.round((h - r.needMin / 60) * 10) / 10))} />}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view.clashes.map((x) => (
            <section key={x.a.id + x.b.id} className="grid gap-2" data-fit-clash>
              <h3 className="text-small font-semibold text-ink">Two exams at the same time · {x.when}</h3>
              <p className="text-small text-muted">You can sit only one. The other moves to its next chance (its resit), and its study leaves this term’s plan.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {[{ sit: x.a, move: x.b }, { sit: x.b, move: x.a }].map(({ sit, move }) => (
                  <button key={sit.id} type="button" disabled={busy !== null} onClick={() => run(move.id, () => onDefer(move.id))}
                    className="grid gap-1 rounded-surface border border-rule p-3.5 text-left hover:bg-sunk disabled:opacity-50 cursor-pointer" data-fit-sit={sit.id}>
                    <span className="flex items-center gap-1.5 text-small font-semibold text-ink">{courseChip(sit.course)} Sit {sit.title}</span>
                    <span className="text-caption text-muted">{move.title} moves · {move.buys.replace(/^Frees/, 'frees')}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}

          {view.choices.length > 0 && (
            <section className="grid gap-2">
              <h3 className="text-small font-semibold text-ink">What could move</h3>
              <p className="text-small text-muted">Least ready first: moving it loses the least. A mandatory hand-in is never offered here.</p>
              <ul className="grid divide-y divide-rule border-y border-rule">
                {view.choices.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3" data-fit-choice={c.id}>
                    <div className="min-w-0">
                      <p className="text-small font-medium text-ink">{c.title}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption text-muted">{courseChip(c.course)}<span>{c.when}</span><span>{c.buys}</span></p>
                    </div>
                    <Button size="sm" busy={busy === c.id} disabled={busy !== null} onClick={() => run(c.id, () => act(c))}>{c.label}</Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view.levers.length > 0 && (
            <section className="grid gap-2" data-fit-levers>
              <h3 className="text-small font-semibold text-ink">Or study more each day</h3>
              {view.levers.filter((l) => !l.allIn || onAllIn).map((l) => (
                <div key={l.limit + (l.allIn ? 'a' : '')} className="flex flex-wrap items-center justify-between gap-2 border-t border-rule py-3" data-fit-lever={l.allIn ? 'all-in' : 'limit'}>
                  <p className="text-small text-ink">{l.action}. <span className="text-muted">{l.words}{l.allIn ? '' : ' A healthy day, at most.'}</span></p>
                  <Button size="sm" variant={l.allIn ? 'primary' : 'secondary'} busy={busy === (l.allIn ? 'allin' : 'limit')} disabled={busy !== null}
                    onClick={() => (l.allIn ? run('allin', () => onAllIn!()) : run('limit', () => onSetLimit(l.limit)))}>{l.allIn ? 'Turn on All-in' : 'Use this'}</Button>
                </div>
              ))}
            </section>
          )}

          <p className="text-caption text-faint">Nothing here marks anything failed. A moved exam is prepared for at its resit; spare-time work keeps its place in Work.</p>
        </div>
      )}
    </Sheet>
  );
};
