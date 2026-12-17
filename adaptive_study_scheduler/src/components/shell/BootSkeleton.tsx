import React from 'react';

/* What a screen looks like before the first plan arrives (2026-10-02): the shape of Today, quiet, so the first real
   paint lands where the eye already is. It used to be an empty Today ("Nothing is scheduled today") for the seconds the
   first read took, which says something false. Shown only when this device has no plan to draw from yet. */
const Bar: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`rounded-control bg-sunk motion-safe:animate-pulse ${className}`} />
);

export const BootSkeleton: React.FC = () => (
  <div id="boot-skeleton" role="status" aria-label="Loading your plan" className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 sm:py-8">
    <div className="grid gap-2">
      <Bar className="h-9 w-64 max-w-full" />
      <Bar className="h-4 w-80 max-w-full" />
    </div>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="grid content-start gap-5">
        <div className="grid gap-4 rounded-surface border border-rule bg-surface p-5 sm:p-6">
          <div className="flex items-start gap-5">
            <Bar className="h-11 w-28 sm:h-16 sm:w-40" />
            <div className="grid flex-1 gap-2 pt-1">
              <Bar className="h-3.5 w-40" />
              <Bar className="h-6 w-56 max-w-full" />
              <Bar className="h-3.5 w-32" />
            </div>
          </div>
          <div className="flex gap-2"><Bar className="h-9 w-24" /><Bar className="h-9 w-20" /></div>
        </div>
        <div className="grid gap-1 rounded-surface border border-rule bg-surface p-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3 px-2 py-2.5">
              <Bar className="h-4 w-12" />
              <div className="grid flex-1 gap-1.5"><Bar className="h-4 w-1/2" /><Bar className="h-3 w-1/3" /></div>
            </div>
          ))}
        </div>
      </div>
      <div className="hidden content-start gap-5 lg:grid">
        <div className="grid gap-3 rounded-surface border border-rule bg-surface p-5"><Bar className="h-4 w-24" /><Bar className="h-8 w-32" /></div>
        <div className="grid gap-3 rounded-surface border border-rule bg-surface p-5">{[0, 1, 2].map((i) => <Bar key={i} className="h-10 w-full" />)}</div>
      </div>
    </div>
  </div>
);
