import React from 'react';
import { Sparkle } from 'lucide-react';
import { Button } from '../kit/Button';

/* WHAT'S NEW (Q71, 2026-10-02). The new ways in (a flick between days, the keyboard, Move, ticks kept without a
   connection, the plan read again on coming back) cannot be seen until they are found. Said once on this device, as a
   ruled note on Today like the planner's own notes, in the words for this device's input (a flick on a touch screen,
   the keys with a keyboard), and gone for good after "Got it". */

/** Bump to say the next set of new things once more. */
export const WHATS_NEW_ID = '2026-10-18';

export const WhatsNewNote: React.FC<{ onDismiss: () => void }> = ({ onDismiss }) => {
  /* 2026-10-17 (Q128): the focus day, from the research on how long focus lasts and what brings it back. 2026-10-18:
     the round is 50 minutes again, with a chime; the quiet run on to 90 is gone (said first, since it was just shown). */
  const lines = [
    'Focus rounds are 50 minutes: a chime at 50, then a break or keep going 10 or 25 more, your call each time. Past 50 the screen says it plainly: each extra minute tends to give less. Breaks are 15 minutes, 20 after a round kept going to 75, away from screens. If you were on 25-minute rounds before, you are again.',
    'Your focus (in the ⋯ menu): what Focus has timed each day, the hours you focus best, and what the research says.',
    'A midday reset (lunch, a coffee nap, a walk) is kept free of study, on Today and in Week. Settings, "Your midday reset", sets its time.',
  ];
  /* one line until it is wanted (design round 3): the day's one thing comes first, this is not in its way */
  const [open, setOpen] = React.useState(false);
  return (
    <div id="today-whats-new" className="grid gap-2 border-l-[3px] border-ink/20 py-1 pl-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="flex items-center gap-1.5 text-small font-semibold text-ink">
          <Sparkle className="h-3.5 w-3.5 text-muted" aria-hidden="true" />New in StudyFlow
        </p>
        <span className="flex gap-1">
          <Button size="sm" variant="quiet" aria-expanded={open} onClick={() => setOpen(!open)} id="today-whats-new-toggle">{open ? 'Hide' : 'What changed'}</Button>
          <Button size="sm" variant="quiet" id="today-whats-new-ok" onClick={onDismiss}>Got it</Button>
        </span>
      </div>
      {open && (
        <ul className="grid gap-1 text-small text-muted">
          {lines.map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
    </div>
  );
};
