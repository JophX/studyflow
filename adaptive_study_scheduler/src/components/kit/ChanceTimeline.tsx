import React, { useState } from 'react';
import { Check, X, ChevronsRight, AlertCircle, Circle } from 'lucide-react';
import { Button } from './Button';
import { Menu } from './Menu';
import { Input } from './Field';
import { STEP_ACTION, thenWords, type Chances, type ChanceItem } from '../../services/requirementModel';

/* THE CHANCES OF A REQUIREMENT, AS A TIMELINE (Q19, 2026-09-29: "make the exam attempt more clear, able to check past
   work and marks, ... and I could choose to skip an attempt and free up space today").

   Top to bottom is time. Behind you, quiet: each closed chance says how it ended and, opened, what you had done then
   and its mark. The chance you are on is the one card, with its steps and what you can do about it (record the next
   step, the result, skip it). Ahead, dashed: sittings already on the calendar that you can aim at instead. */

export interface TimelineActions {
  busy: boolean;
  onStep: (step: string) => void;
  onResult: (result: 'passed' | 'failed' | 'komplettering' | 'missed') => void;
  onSkip: () => void;
  onAim: (item: ChanceItem) => void;
  onDate: (ms: number | null) => void;
  onMark: (n: number, mark: string) => void;
  /** go back to the official date (Canvas's, the timetable's) of a chance the student dated themselves (Q74) */
  onOfficial?: () => void;
}

const toLocalInput = (ms: number) => {
  const d = new Date(ms); const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const dayOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function Dot({ item }: { item: ChanceItem }) {
  const base = 'relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full';
  switch (item.state) {
    case 'passed': return <span className={`${base} bg-ok text-on-ink`}><Check className="h-3 w-3" strokeWidth={3} /></span>;
    case 'failed': case 'missed': return <span className={`${base} border border-rule bg-surface text-muted`}><X className="h-3 w-3" /></span>;
    case 'skipped': return <span className={`${base} border border-rule bg-surface text-muted`}><ChevronsRight className="h-3 w-3" /></span>;
    case 'completion': return <span className={`${base} border border-attention bg-surface text-attention`}><AlertCircle className="h-3 w-3" /></span>;
    case 'current': return <span className={`${base} bg-ink ring-4 ring-sunk`}><span className="h-1.5 w-1.5 rounded-full bg-on-ink" /></span>;
    default: return <span className={`${base} border border-dashed border-faint bg-surface`} />;
  }
}

/* A chance that is over: one line, and behind it the work you had done and the mark. */
function Closed({ item, a }: { item: ChanceItem; a: TimelineActions }) {
  const tone = item.state === 'passed' ? 'text-ok' : item.state === 'completion' ? 'text-attention' : 'text-muted';
  const then = thenWords(item.snapshot);
  const [mark, setMark] = useState(item.mark || '');
  return (
    <details className="group" data-chance={item.key} data-chance-state={item.state}>
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2 gap-y-0.5 [&::-webkit-details-marker]:hidden">
        <span className="text-small font-medium text-ink">{item.title}</span>
        <span className="text-caption text-muted">{item.dateWords}</span>
        <span className={`text-caption font-semibold ${tone}`}>{item.stateWords}</span>
        {item.mark && <span className="rounded-full bg-sunk px-2 py-px text-caption font-semibold text-ink" data-mark>{item.mark}</span>}
        {then && <span className="basis-full text-caption text-faint">{then}</span>}
      </summary>
      <div className="mt-2 grid gap-3 rounded-surface bg-sunk p-3">
        {item.steps.some((s) => s.key !== 'result') && (
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-caption">
            {item.steps.filter((s) => s.key !== 'result').map((s) => (
              <span key={s.key} className={s.done ? 'text-ink' : 'text-faint'}>{s.done ? '✓' : '–'} {s.label}{s.done && s.atMs ? ` · ${dayOf(s.atMs)}` : ''}</span>
            ))}
          </p>
        )}
        <label className="flex flex-wrap items-center gap-2 text-caption text-muted">
          <span className="w-10">Mark</span>
          <Input value={mark} maxLength={16} onChange={(e) => setMark(e.target.value)} placeholder="VG, 72%…" aria-label={`Mark for ${item.title}`}
            onBlur={() => { if ((item.mark || '') !== mark.trim() && item.n != null) a.onMark(item.n, mark.trim()); }}
            className="!h-8 !w-32 !px-2 text-small" data-mark-input />
        </label>
        {item.snapshot && item.snapshot.done.length > 0 && (
          <details>
            <summary className="cursor-pointer text-caption font-medium text-muted hover:text-ink">The {item.snapshot.doneParts} parts you had done · {item.snapshot.doneHours} of {item.snapshot.hours} h</summary>
            <ul className="mt-1.5 grid max-h-44 gap-1 overflow-auto text-small text-ink">
              {item.snapshot.done.map((p, i) => <li key={i} className="flex gap-2"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" /><span className="min-w-0">{p.name}</span></li>)}
            </ul>
          </details>
        )}
        {!item.snapshot && <p className="text-caption text-faint">What you had done then was not recorded for this one.</p>}
      </div>
    </details>
  );
}

/* The chance you are on: the only card. */
function Current({ item, kind, a, nowMs }: { item: ChanceItem; kind: string; a: TimelineActions; nowMs: number }) {
  const [editDate, setEditDate] = useState(false);
  const [draft, setDraft] = useState(item.dateMs ? toLocalInput(item.dateMs) : '');
  const preSteps = item.steps.filter((s) => s.key !== 'result');
  const nextStep = preSteps.find((s) => !s.done);
  const allPre = !nextStep;
  const past = !!item.dateMs && item.dateMs < nowMs;
  const showResults = allPre || past;
  const undated = !item.dateMs;
  return (
    <div className="grid gap-3 rounded-surface border border-rule bg-surface p-4" data-chance={item.key} data-chance-state="current">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-small"><span className="font-semibold text-ink">{item.title}</span> <span className="text-muted">· {item.dateWords}{item.yours ? ' (your date)' : ''}</span></p>
        <span className="rounded-full bg-sunk px-2 py-px text-caption font-medium text-ink">You are here</span>
      </div>
      {/* YOUR DATE WINS (Q74): the official one is said beside it, never put over it; one tap takes it instead */}
      {item.official && a.onOfficial && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted" data-chance-official={item.official.source}>
          <span>{item.official.words}.</span>
          <button type="button" disabled={a.busy} onClick={a.onOfficial} className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer" data-use-official>
            Use {item.official.source === 'canvas' ? 'Canvas’s' : 'the timetable’s'} date
          </button>
        </p>
      )}

      {(undated || editDate) ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="datetime-local" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Date of this chance" className="!h-8 !w-56 !px-2 text-small" data-chance-date />
          <Button size="sm" disabled={!draft || a.busy} onClick={() => { const ms = new Date(draft).getTime(); if (isFinite(ms)) { a.onDate(ms); setEditDate(false); } }}>Save the date</Button>
          {editDate && <Button size="sm" variant="quiet" onClick={() => setEditDate(false)}>Cancel</Button>}
        </div>
      ) : null}

      {preSteps.length > 0 && (
        <ol className="grid gap-1.5" data-trail-steps>
          {item.steps.map((s) => (
            <li key={s.key} className="flex items-center gap-2 text-small" data-step={s.key} data-step-done={s.done ? '1' : '0'} data-step-current={s.current ? '1' : '0'}>
              {s.done
                ? <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ok text-on-ink"><Check className="h-2.5 w-2.5" strokeWidth={3} /></span>
                : <Circle className={`h-4 w-4 shrink-0 ${s.current ? 'text-ink' : 'text-rule'}`} strokeWidth={s.current ? 2.5 : 2} />}
              <span className={s.done ? 'text-ink' : s.current ? 'font-semibold text-ink' : 'text-faint'}>{s.label}</span>
              {s.done && s.atMs && <span className="text-caption text-faint">{dayOf(s.atMs)}</span>}
            </li>
          ))}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {nextStep && <Button size="sm" variant="primary" disabled={a.busy} onClick={() => a.onStep(nextStep.key)} data-step-action={nextStep.key}>{STEP_ACTION[nextStep.key] || nextStep.label}</Button>}
        {showResults && <>
          <Button size="sm" variant={nextStep ? 'secondary' : 'primary'} disabled={a.busy} onClick={() => a.onResult('passed')}>Passed</Button>
          <Button size="sm" variant="secondary" disabled={a.busy} onClick={() => a.onResult('failed')}>Not passed</Button>
          {(kind === 'assignment' || kind === 'lab' || kind === 'home_exam') && <Button size="sm" variant="quiet" disabled={a.busy} onClick={() => a.onResult('komplettering')}>Needs a completion</Button>}
        </>}
        <Button size="sm" variant="quiet" disabled={a.busy} onClick={a.onSkip} data-skip-chance>Skip this chance</Button>
        <Menu label="More about this chance" items={[
          !!item.dateMs && { label: 'Change the date', onClick: () => { setDraft(toLocalInput(item.dateMs!)); setEditDate(true); } },
          past && { label: 'I missed it', onClick: () => a.onResult('missed') },
        ]} />
      </div>
      <p className="text-caption text-faint">Skipping frees the study planned for it today. The work moves to the next chance.</p>
    </div>
  );
}

function Upcoming({ item, a }: { item: ChanceItem; a: TimelineActions }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2" data-chance={item.key} data-chance-state="upcoming">
      <p className="text-small"><span className="font-medium text-muted">{item.title}</span> <span className="text-caption text-faint">· {item.dateWords} · {item.stateWords}</span></p>
      <Button size="sm" variant="quiet" disabled={a.busy} onClick={() => a.onAim(item)} data-aim>Aim for this one</Button>
    </div>
  );
}

export const ChanceTimeline: React.FC<{ chances: Chances; kind: string; nowMs: number; actions: TimelineActions }> = ({ chances, kind, nowMs, actions }) => (
  <ol className="grid" data-chances>
    {chances.items.map((it, i) => (
      <li key={it.key} className="relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 pb-5 last:pb-0">
        {i < chances.items.length - 1 && <span className="absolute bottom-0 left-[9.5px] top-5 w-px bg-rule" aria-hidden="true" />}
        <div className="pt-0.5"><Dot item={it} /></div>
        <div className="min-w-0">
          {it.state === 'current' ? <Current item={it} kind={kind} a={actions} nowMs={nowMs} />
            : it.state === 'upcoming' ? <Upcoming item={it} a={actions} />
            : <Closed item={it} a={actions} />}
        </div>
      </li>
    ))}
  </ol>
);
