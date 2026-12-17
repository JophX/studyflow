import React from 'react';
import { PenLine, CalendarClock, Send, Flag, Check } from 'lucide-react';
import type { StepAct, StepNeed } from '../../services/passportView';
import { NEED_WORDS, ACT_WORDS } from '../../services/passMapModel';

/* THE STEP'S LOOK, THE SAME ON EVERY SCREEN (Q115, docs/overhaul/DESIGN_STEPS.md). What a step does is an icon (do: a
   pen, attend: a calendar, confirm: a send arrow, result: a flag); its rank a small square, filled for required, half
   for expected, open for optional, with the word for a screen reader and on hover; its check a box that says its own
   words when ticked ("Signed up", "Attended"). The Courses screen, the passport sheet, Work and Today draw these. */

const ACT_ICON: Record<StepAct, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = { do: PenLine, attend: CalendarClock, confirm: Send, result: Flag };

export const ActIcon: React.FC<{ act: StepAct; className?: string }> = ({ act, className = 'h-4 w-4' }) => {
  const I = ACT_ICON[act] || PenLine;
  return <span title={ACT_WORDS[act]} className="inline-flex shrink-0 text-muted" data-act={act}><I className={className} aria-hidden={true} /><span className="sr-only">{ACT_WORDS[act]}</span></span>;
};

export const RankMark: React.FC<{ need: StepNeed; withWord?: boolean; className?: string }> = ({ need, withWord, className = '' }) => (
  <span className={`inline-flex shrink-0 items-center gap-1 ${className}`} data-rank={need} title={NEED_WORDS[need]}>
    <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-[2px] border border-ink ${need === 'required' ? 'bg-ink' : need === 'expected' ? 'bg-[linear-gradient(90deg,var(--sf-ink)_50%,transparent_50%)]' : 'border-dashed opacity-60'}`} />
    {withWord ? <span className="text-caption text-muted">{NEED_WORDS[need].toLowerCase()}</span> : <span className="sr-only">{NEED_WORDS[need]}</span>}
  </span>
);

/** A step's check box: ticked or not, saying its own words when ticked. Disabled when the step is ticked by its parts. */
export const StepCheck: React.FC<{ done: boolean; words: string; name: string; onToggle?: () => void; busy?: boolean; failed?: boolean }> = ({ done, words, name, onToggle, busy, failed }) => (
  <button type="button" onClick={onToggle} disabled={!onToggle || busy} aria-pressed={done} data-step-check
    aria-label={done ? `${name}: ${words}. Untick` : `${name}: mark ${words.toLowerCase()}`}
    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${done ? 'border-ok bg-ok text-on-ink' : failed ? 'border-over' : 'border-rule'} ${onToggle ? 'cursor-pointer hover:border-ok' : 'cursor-default'} disabled:opacity-60`}>
    {done && <Check className="h-3 w-3" />}
  </button>
);
