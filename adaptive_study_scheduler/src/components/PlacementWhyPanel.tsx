import React, { useEffect, useState } from 'react';
import { HelpCircle, Loader2, ChevronDown, ChevronUp } from 'lucide-react';
import { explainPlanBackend } from '../services/backendBridge';
import { PlacementWhy, toPlacementWhy, whyParams, signed } from '../services/placementWhy';

/* "Why here?" for a study block (P7-4): the reasons the placer recorded when it chose this slot, and what it paid
 * for it. Asked for on demand, because explain_plan reads the calendar. Everything the panel decides lives in
 * services/placementWhy.ts; this file only draws it. */
interface PlacementWhyPanelProps {
  blockId: string | null | undefined;
  /** Drawn inside another card (the Today screen's Now card): no border or padding of its own. */
  bare?: boolean;
  /** false for a second copy on screen (the block sheet), so the smoke-driven ids stay unique. */
  anchorIds?: boolean;
}

export const PlacementWhyPanel: React.FC<PlacementWhyPanelProps> = ({ blockId, bare = false, anchorIds = true }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [why, setWhy] = useState<PlacementWhy | null>(null);
  const [showPlan, setShowPlan] = useState(false);

  // a different block is a different question
  useEffect(() => { setOpen(false); setWhy(null); setShowPlan(false); }, [blockId]);

  if (!blockId) return null;

  const ask = async () => {
    if (open) { setOpen(false); return; }
    setOpen(true);
    if (why) return;
    setLoading(true);
    try {
      // never spin forever: after 30 s the panel says so and can be asked again
      const reply = await Promise.race([explainPlanBackend(whyParams(blockId)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('The planner took too long to answer. Try again in a moment.')), 30000))]);
      setWhy(toPlacementWhy(reply, blockId));
    } catch (err: any) {
      setWhy(toPlacementWhy({ status: 'error', message: err?.message || 'The explanation did not load.' }, blockId));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div id={anchorIds ? 'placement-why-panel' : undefined} className={bare ? '' : 'rounded-surface border border-rule bg-surface p-4'}>
      <button type="button" id={anchorIds ? 'placement-why-btn' : undefined} onClick={ask}
        className="flex w-full items-center justify-between gap-2 text-small font-semibold text-ink cursor-pointer">
        <span className="flex items-center gap-2"><HelpCircle className="h-4 w-4 text-muted" /> Why here, and why now?</span>
        {open ? <ChevronUp className="h-4 w-4 text-faint" /> : <ChevronDown className="h-4 w-4 text-faint" />}
      </button>
      {open && (
        <div className="mt-3 space-y-3 text-small">
          {loading && <div className="flex items-center gap-2 text-muted"><Loader2 className="h-4 w-4 animate-spin" /> Asking the planner…</div>}
          {why && (
            <>
              <p className="text-ink">{why.sentence}</p>
              {why.parts.length > 0 && (
                <ul className="space-y-1">
                  {why.parts.map((p) => (
                    <li key={p.text} className="flex items-baseline justify-between gap-3 text-caption">
                      <span className="text-muted">{p.kind === 'cost' ? 'Cost: ' : ''}{p.text}</span>
                      <span className={`font-bold tabular ${p.kind === 'reason' ? 'text-ok' : 'text-over'}`}>{signed(p.points)}</span>
                    </li>
                  ))}
                  {why.score !== null && (
                    <li className="flex items-baseline justify-between gap-3 border-t border-rule pt-1 text-caption">
                      <span className="font-semibold text-ink">Slot score</span>
                      <span className="font-bold tabular text-ink">{why.score}</span>
                    </li>
                  )}
                </ul>
              )}
              {why.narrative.length > 0 && (
                <div>
                  <button type="button" onClick={() => setShowPlan((v) => !v)} className="text-caption font-semibold text-ink underline-offset-2 hover:underline cursor-pointer">
                    {showPlan ? 'Hide' : 'Show'} how the whole plan was shaped
                  </button>
                  {showPlan && (
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-caption text-muted">
                      {why.narrative.map((l, i) => <li key={i}>{l}</li>)}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
