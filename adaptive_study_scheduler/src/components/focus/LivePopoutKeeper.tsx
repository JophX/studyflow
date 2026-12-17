import { useEffect, useRef } from 'react';
import * as FS from '../../services/focusSession';
import { popoutHold, type PopoutView } from '../../services/focusPopout';
import { startTicker } from '../../services/focusAlerts';
import { readDeviceNote, writeDeviceNote } from '../../services/deviceNotes';

/* Keeps the video pop-out alive while Focus is closed (2026-09-30, the student: leaving Focus closed the pop-out and
   the timer). It draws the saved live session every second and answers the pop-out's buttons from it: play/pause and
   +5 min. "Break" is only offered from a break (back to focus); ending a focus round logs minutes to the work, which
   only Focus does, so from here that button does nothing. Renders nothing. */
export function LivePopoutKeeper({ live, onLive }: { live: FS.LiveFocus | null; onLive: (l: FS.LiveFocus | null) => void }) {
  const recRef = useRef<FS.LiveFocus | null>(live);
  recRef.current = live;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;

  useEffect(() => {
    const v = popoutHold.video;
    if (!live || !v || !v.isOpen) return;
    const save = (state: FS.FocusState, round?: number) => {
      const cur = recRef.current;
      if (!cur) return;
      const next: FS.LiveFocus = { ...cur, state, round: round ?? cur.round, savedAt: Date.now() };
      recRef.current = next;
      writeDeviceNote('focus_live', JSON.stringify(next));
      onLiveRef.current(next);
    };
    v.setHandlers({
      toggle: () => { const s = recRef.current?.state; if (s) save(s.running ? FS.pause(s, Date.now()) : FS.start(s, Date.now())); },
      plus5: () => { const s = recRef.current?.state; if (s) save(FS.setLength(s, s.lengthMin + 5, Date.now())); },
      breakOrBack: () => { const r = recRef.current; if (r && r.state.phase === 'break') save(FS.backToFocus(r.state, Date.now()), r.round + 1); },
    }, () => { popoutHold.video = null; });
    const draw = () => {
      const r = recRef.current;
      const pv = popoutHold.video;
      if (!r || !pv || !pv.isOpen) return;
      const s = r.state;
      const now = Date.now();
      const el = FS.elapsedMs(s, now);
      const total = s.lengthMin * 60000;
      const nudgeMs = (s.breakNudgeMin ?? 5) * 60000;
      const view: PopoutView = {
        phase: s.phase, clock: FS.clockText(s, now), title: r.title, line: FS.phaseText(s, now),
        progress: s.phase === 'focus' ? Math.min(1, el / Math.max(1, total)) : Math.min(1, el / Math.max(1, nudgeMs)),
        running: s.running, alert: false,
      };
      pv.draw(view);
    };
    draw();
    return startTicker(draw, 1000);
  }, [!!live]); // eslint-disable-line react-hooks/exhaustive-deps

  // the session ended elsewhere (the check-in saved): nothing left to show
  useEffect(() => {
    if (live) return;
    if (popoutHold.video && !readDeviceNote('focus_live')) { popoutHold.video.close(); popoutHold.video = null; }
  }, [live]);
  return null;
}
