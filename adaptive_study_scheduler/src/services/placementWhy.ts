/* PLACEMENT WHY: the view-model behind the "Why here?" panel on a study block (P7-4).
 *
 * When the placer chooses a slot it records the score and its signed parts on the block's session record
 * (placement.js, P5-6), and `explain_plan` turns them into words (plan_explainer.js explainPlacement). Nothing is
 * recomputed on the way: a block with no recorded score says so rather than inventing a reason. This module picks
 * the one block out of the reply, orders its parts for display and keeps the plan-wide narrative beside it, with no
 * React and no transport in it, so a probe can drive it with the server's real replies. */

export interface WhyPart { text: string; points: number; kind: 'reason' | 'cost' }

export interface PlacementWhy {
  found: boolean;
  /** the server's sentence, or why there is none */
  sentence: string;
  score: number | null;
  /** reasons first (largest first), then costs */
  parts: WhyPart[];
  /** the plan-wide lines: exam pressure, horizon, overrides */
  narrative: string[];
}

export function whyParams(blockId: string): { blockId: string } {
  return { blockId };
}

export function toPlacementWhy(reply: any, blockId: string): PlacementWhy {
  const narrative: string[] = (reply && Array.isArray(reply.narrative))
    ? reply.narrative.map(String).filter((l: string) => !/ below says? why each slot was chosen/.test(l))
    : [];
  if (!reply || reply.status !== 'success') {
    return { found: false, sentence: String((reply && (reply.message || reply.error)) || 'The explanation did not load.'), score: null, parts: [], narrative: [] };
  }
  const list: any[] = Array.isArray(reply.placements) ? reply.placements : [];
  const hit = list.find((p) => p && String(p.blockId) === String(blockId));
  if (!hit) {
    return {
      found: false,
      sentence: 'StudyFlow has no placement record for this block, so it cannot say why it sits here (it may have been placed by hand or before scores were kept).',
      score: null, parts: [], narrative,
    };
  }
  const raw: any[] = Array.isArray(hit.reasons) ? hit.reasons : [];
  const parts: WhyPart[] = raw
    .filter((r) => r && typeof r.points === 'number' && r.points !== 0)
    .map((r) => ({ text: String(r.text || r.component), points: r.points, kind: (r.points > 0 ? 'reason' : 'cost') as WhyPart['kind'] }))
    .sort((a, b) => (a.kind === b.kind ? Math.abs(b.points) - Math.abs(a.points) : a.kind === 'reason' ? -1 : 1));
  return {
    found: true,
    sentence: String(hit.sentence || ''),
    score: typeof hit.score === 'number' ? Math.round(hit.score * 10) / 10 : null,
    parts,
    narrative,
  };
}

/** "+6.7" / "−3" for a part's points. */
export function signed(points: number): string {
  const v = Math.round(points * 10) / 10;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
}
