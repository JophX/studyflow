import React, { useEffect, useState } from 'react';
import { Flag } from 'lucide-react';
import { clockText, phaseText, type LiveFocus } from '../../services/focusSession';

/* A Focus session left running (student-first SF4): leaving Focus keeps its clock. It used to be a full-width bar on
   every screen, updated every 30 seconds. 2026-09-28, the student: "pomodoro shows a small non-intrusive counter when
   I am out of it". Now a small chip in the corner with the live clock (the same one Focus shows, counting down, then
   the overtime) and the phase; it turns to the attention colour, steadily, once the round or the break is over. A tap
   goes back into Focus where it was; "End" goes to the check-in. Nothing is lost either way. */
export const LiveFocusBar: React.FC<{ live: LiveFocus; onResume: (checkin: boolean) => void }> = ({ live, onResume }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = live.state;
  const clock = clockText(s, now);
  const over = clock.startsWith('+');
  const phase = s.running ? (over && s.phase === 'break' ? 'Break is over' : over ? 'Round done' : phaseText(s).split(' · ')[0]) : 'Paused';
  return (
    <div id="live-focus-bar" role="status" aria-label={`Focus: ${phase} ${clock}`}
      className={`fixed bottom-20 right-3 z-40 flex items-center gap-1 rounded-full border py-1 pl-1 pr-2 lg:bottom-4 ${over ? 'border-attention bg-attention text-ground' : 'border-rule bg-surface text-ink'}`}>
      <button type="button" onClick={() => onResume(false)} data-live-resume title={`Back to Focus: ${live.title}`}
        className="flex max-w-[16rem] items-center gap-2 rounded-full px-2 py-1 text-left cursor-pointer hover:opacity-90">
        <span className={`h-2 w-2 shrink-0 rounded-full ${s.running ? (s.phase === 'break' ? 'bg-ok' : over ? 'bg-ground' : 'bg-ink') : 'bg-faint'}`} aria-hidden="true" />
        <span className="tabular text-small font-semibold">{clock}</span>
        <span className={`truncate text-caption ${over ? '' : 'text-muted'}`}>{phase} · {live.title}</span>
      </button>
      <button type="button" onClick={() => onResume(true)} data-live-end title="Finish the session: tick what you did"
        className={`flex items-center gap-1 rounded-full px-1.5 py-1 text-caption font-semibold cursor-pointer ${over ? 'hover:bg-ground/20' : 'text-muted hover:bg-sunk hover:text-ink'}`}>
        <Flag className="h-3.5 w-3.5" />Finish
      </button>
    </div>
  );
};
