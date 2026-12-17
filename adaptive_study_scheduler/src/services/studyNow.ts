/* Studying now, shared with the study app (scratch_inspect/study_now.js). A Focus session running here is announced,
   repeated while it runs and cleared when it ends; what the study app has running comes back the same way. It is a
   live signal: a failed call is simply tried again on the next round, and never bothers the student. */
import { useEffect, useRef, useState } from 'react';
import { callServer } from './backendBridge';
import { readDeviceNote } from './deviceNotes';
import { liveFocusedMin, restoreLive } from './focusSession';

export interface StudyNow {
  source: 'harness' | 'studyflow';
  label: string;
  course?: string | null;
  taskId?: string | null;
  blockId?: string | null;
  startedMs: number;
}

const ROUND_MS = 45000;
const REPEAT_MS = 5 * 60000;

export function useStudyNow(): StudyNow | null {
  const [now, setNow] = useState<StudyNow | null>(null);
  const said = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    const round = () => {
      if (document.visibilityState !== 'visible') return;
      const t = Date.now();
      const live = restoreLive(readDeviceNote('focus_live'), t);
      if (live && live.state.running) {
        const key = (live.blockId || '') + '|' + live.title;
        if (!said.current || said.current.key !== key || t - said.current.at >= REPEAT_MS) {
          said.current = { key, at: t };
          void callServer('study_now_set', { source: 'studyflow', label: live.title, startedMs: t - liveFocusedMin(live, t) * 60000, ...(live.blockId ? { blockId: live.blockId } : {}), ...(live.course ? { course: live.course } : {}), ...(live.taskId ? { taskId: live.taskId } : {}) }).catch(() => {});
        }
      } else if (said.current) {
        said.current = null;
        void callServer('study_now_clear', { source: 'studyflow' }).catch(() => {});
      }
      void callServer('study_now_get').then((res) => {
        const r = res?.result || res || {};
        setNow(r.now && r.now.label ? (r.now as StudyNow) : null);
      }).catch(() => {});
    };
    round();
    const timer = setInterval(round, ROUND_MS);
    document.addEventListener('visibilitychange', round);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', round); };
  }, []);
  return now;
}
