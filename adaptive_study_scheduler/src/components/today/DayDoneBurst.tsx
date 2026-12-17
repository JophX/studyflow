import React, { useEffect, useMemo, useState } from 'react';

/* THE DAY'S MOMENT (Q58). When the tick that finishes the day lands, a short burst in the colours of the courses studied
   rises from where the student is looking, and is gone in about a second. Once per day (App remembers it on this device),
   never for a partial day, and not at all with reduced motion: the "That's the day" line and the summary carry it then. */

const N = 26;

export const DayDoneBurst: React.FC<{ colors: string[]; onEnd?: () => void }> = ({ colors, onEnd }) => {
  const [alive, setAlive] = useState(true);
  const reduce = typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bits = useMemo(() => Array.from({ length: N }, (_, i) => {
    const a = (-90 + (i / (N - 1) - 0.5) * 150 + (Math.random() - 0.5) * 18) * (Math.PI / 180);
    const v = 90 + Math.random() * 120;
    return {
      dx: Math.cos(a) * v, dy: Math.sin(a) * v, rot: (Math.random() - 0.5) * 540,
      color: colors.length ? colors[i % colors.length] : 'var(--sf-kind-done)',
      w: 5 + Math.round(Math.random() * 4), h: 8 + Math.round(Math.random() * 6), delay: Math.round(Math.random() * 90),
      round: i % 3 === 0,
    };
  }), [colors]);
  // the latest onEnd, but one timer from the mount: a parent re-rendering (a new onEnd each time) restarted it, and a busy
  // Today (replies landing, its minute clock) could keep the moment on screen (2026-10-06)
  const endRef = React.useRef(onEnd);
  endRef.current = onEnd;
  useEffect(() => {
    const t = setTimeout(() => { setAlive(false); endRef.current?.(); }, reduce ? 0 : 1500);
    return () => clearTimeout(t);
  }, [reduce]);
  if (!alive || reduce) return null;
  return (
    <div aria-hidden="true" data-day-done-burst className="pointer-events-none absolute left-1/2 top-12 z-30 h-0 w-0">
      {bits.map((b, i) => (
        /* two spans so the path is an arc: sideways at an even pace (outer), up then down under gravity (inner) */
        <span key={i} className="sf-burst-x absolute block" style={{ animationDelay: `${b.delay}ms`, ['--dx' as any]: `${b.dx}px` }}>
          <span className="sf-burst-y block"
            style={{ width: b.w, height: b.round ? b.w : b.h, borderRadius: b.round ? 999 : 2, background: b.color, animationDelay: `${b.delay}ms`,
              ['--dy' as any]: `${b.dy}px`, ['--rot' as any]: `${b.rot}deg` }} />
        </span>
      ))}
    </div>
  );
};
