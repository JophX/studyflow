import React, { useEffect, useState } from 'react';

/* A hairline along the top edge while the student's own change is on its way to the server (2026-10-02; replans,
   timetable reads and refreshes are said in the header only since 2026-10-12, the bar ran without end). Every change takes
   seconds to come back; without a sign, a tap that is working looks like a tap that did nothing. It appears only after
   a short delay (a quick answer never flickers it) and lingers a moment after the last one (a burst reads as one). */
export const ActivityBar: React.FC<{ active: boolean }> = ({ active }) => {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(active), active ? 250 : 350);
    return () => clearTimeout(t);
  }, [active]);
  return (
    <div aria-hidden="true" data-activity={shown ? 'on' : 'off'}
      className={`pointer-events-none fixed inset-x-0 top-0 z-[70] h-0.5 overflow-hidden transition-opacity duration-300 ${shown ? 'opacity-100' : 'opacity-0'}`}>
      <div className="sf-activity h-full w-1/3 rounded-full bg-ink/60" />
    </div>
  );
};
