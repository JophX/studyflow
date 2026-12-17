import React, { useEffect, useState } from 'react';
import { readHarnessBase } from '../services/harnessLink';
import type { StudyNow } from '../services/studyNow';

/* The study app has a session running: a small chip in the corner, above the Focus chip, with a way over to it. */
export const StudyNowChip: React.FC<{ now: StudyNow }> = ({ now }) => {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => { const i = setInterval(() => setT(Date.now()), 30000); return () => clearInterval(i); }, []);
  const min = Math.max(0, Math.round((t - now.startedMs) / 60000));
  const base = readHarnessBase();
  return (
    <div id="study-now-chip" role="status" className="fixed bottom-32 right-3 z-30 flex max-w-[20rem] items-center gap-2 rounded-full border border-rule bg-surface py-1 pl-3 pr-2 text-caption shadow-sm lg:bottom-16">
      <span className="h-2 w-2 shrink-0 rounded-full bg-ok" />
      <span className="truncate">In the study app: {now.label} · {min} min</span>
      {base && <a href={base} target="_blank" rel="noopener" className="shrink-0 font-semibold underline underline-offset-2">Open</a>}
    </div>
  );
};
