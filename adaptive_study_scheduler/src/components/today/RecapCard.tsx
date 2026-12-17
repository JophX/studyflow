import React from 'react';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import { Surface } from '../kit/Surface';
import { RecapView } from '../../services/recapModel';

/* Yesterday, and the streak (recapModel.ts). A quiet row of seven dots is the streak: filled for a day with every
   block done, half for some, hollow for none, faint for a day with nothing planned. */
const DOT: Record<string, string> = {
  all: 'bg-ok', some: 'bg-attention', none: 'border border-over bg-transparent', empty: 'bg-sunk', today: 'border border-ink bg-transparent',
};
export const RecapCard: React.FC<{ view: RecapView }> = ({ view }) => (
  /* one quiet line, not a card (Q16) */
  <div id="today-recap" className="flex items-start justify-between gap-4 px-1" data-tone={view.tone}>
    <div className="flex min-w-0 flex-1 items-start gap-3">
      {view.tone === 'ok'
        ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
        : <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-muted" />}
      <div className="grid min-w-0 gap-0.5">
        <p className="text-small font-medium text-ink" data-recap-headline>{view.headline}</p>
        {view.detail && <p className="text-caption text-muted">{view.detail}</p>}
      </div>
    </div>
    <div className="mt-1.5 flex shrink-0 items-center gap-1.5" aria-label="The last seven days">
      {view.dots.map((d) => <span key={d.dayMs} title={d.label} aria-label={d.label} className={`h-2 w-2 rounded-full ${DOT[d.state]}`} />)}
    </div>
  </div>
);
