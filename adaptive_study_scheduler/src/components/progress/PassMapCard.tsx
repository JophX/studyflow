import React from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Circle, Clock, Settings2, Sparkles, Stamp } from 'lucide-react';
import type { Course } from '../../types';
import { Surface } from '../kit/Surface';
import { Menu } from '../kit/Menu';
import { Button } from '../kit/Button';
import { RankMark } from '../kit/StepBits';
import type { RowView, CardView } from '../../services/progressModel';
import { useAiAdvanced } from '../../services/aiAdvanced';
import { standWords, countWords, courseWords, type PassMap, type PassRequirement, type MapTone } from '../../services/passMapModel';

/* A COURSE'S PASS MAP (Q115), AS A SCOREBOARD (design round 6, the student: "Courses can just tell me how good I'm doing in
   the whole course ... not a whole passport"). The course: what passes it and how far each requirement is, one line a
   requirement. The checklist of steps, its ticks, its dates and attempts, are the Passport's, once: a tap on a
   requirement opens the Passport at it. */

const TONE: Record<MapTone, string> = { done: 'text-ok', waiting: 'text-muted', short: 'text-attention', todo: 'text-ink' };
const TONE_CARD: Record<string, string> = { done: 'text-ok', ok: 'text-ok', short: 'text-attention', waiting: 'text-muted', todo: 'text-muted', next: 'text-muted' };
const GLYPH: Record<MapTone, React.ReactNode> = {
  done: <Check className="h-4 w-4 text-ok" />, waiting: <Clock className="h-4 w-4 text-muted" />,
  short: <AlertTriangle className="h-4 w-4 text-attention" />, todo: <Circle className="h-4 w-4 text-muted" />,
};
const SETTLED = ['done', 'waiting_result', 'failed', 'completion', 'next_chance', 'resit'];

function RequirementLine({ r, row, onOpen }: { r: PassRequirement; row?: RowView; onOpen: () => void }) {
  const st = standWords(r);
  const count = countWords(r.pass);
  const settled = SETTLED.includes(r.pass.stage || '');
  // open work: its date, how far, and what the plan will have done by then (the pace kept is said once, on the course)
  const bits = !settled && row ? [row.dueWords, row.progressWords].filter(Boolean) : [];
  const forecast = !settled && row && row.forecast ? row.forecast.text.replace(/\s*\(\d[^()]*a day, last \d+ days?\)/, '') : '';
  const short = !!(row && row.forecast && row.forecast.tone === 'short');
  const tone: MapTone = settled ? st.tone : short ? 'short' : 'todo';
  const fallback = !settled && !bits.length && !forecast ? st.words : '';
  return (
    <li data-pass-req={r.id} data-req={row ? row.id : undefined} data-tone={row ? row.tone : undefined} data-stage={r.pass.stage || 'open'}>
      <button type="button" onClick={onOpen} data-req-open={r.id} aria-label={`${r.label}: open in the passport`}
        className="flex w-full items-start gap-3 rounded-control px-2 py-2 text-left hover:bg-sunk cursor-pointer">
        <span className="mt-0.5 shrink-0">{GLYPH[tone]}</span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="min-w-0 text-small font-semibold text-ink">{r.label}{r.noun && r.noun.toLowerCase() !== r.label.toLowerCase() ? <span className="font-normal text-muted"> · {r.noun}</span> : null}
              {r.need !== 'required' && <RankMark need={r.need} withWord className="ml-2" />}</span>
            {count && <span className="text-caption tabular text-muted" data-pass-count>{count}</span>}
          </span>
          {/* the course's own name for it, when it says more than the label ("Assignment 1: Sorting") */}
          {r.detail && <span className="truncate text-caption text-muted" data-pass-detail>{r.detail}</span>}
          {settled && st.words && <span className={`text-caption font-medium ${TONE[st.tone]}`} data-pass-stand>{st.words}</span>}
          {!settled && (bits.length > 0 || forecast) && (
            <span className="text-caption text-muted" data-req-state>
              {bits.join(' · ')}{bits.length > 0 && forecast ? ' · ' : ''}
              {forecast && <span className={short ? 'text-attention' : undefined} data-req-forecast>{forecast}</span>}
            </span>
          )}
          {fallback && <span className="text-caption text-muted" data-pass-stand>{fallback}</span>}
        </span>
        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-faint" />
      </button>
    </li>
  );
}

/* the course as one bar, a segment a requirement, as the Passport draws it */
function CourseBar({ map, rowsByNode }: { map: PassMap; rowsByNode: Record<string, RowView> }) {
  return (
    <div className="flex gap-1" aria-hidden="true" data-course-bar>
      {map.requirements.map((r) => {
        const st = r.pass.stage;
        const cls = st === 'done' ? 'bg-ok' : st === 'failed' || st === 'completion' ? 'bg-attention' : st === 'waiting_result' ? 'bg-ink'
          : (rowsByNode[r.id]?.fraction || 0) > 0 ? 'bg-ink/40' : 'bg-sunk';
        return <span key={r.id} title={`${r.label}: ${standWords(r).words || 'not started'}`} style={{ flexGrow: 1, flexBasis: 0 }} className={`h-1.5 rounded-full ${cls}`} />;
      })}
    </div>
  );
}

export const PassMapCard: React.FC<{
  map: PassMap; card: CardView; course: Course | null; chip: React.ReactNode; rowsByNode: Record<string, RowView>;
  /** the Passport, at a requirement when one was tapped */
  onPassport: (nodeId?: string) => void; onAi: () => void; extra?: React.ReactNode;
  /** the course's settings, timetable and rules (they used to be a second list of the same courses below) */
  onSettings?: () => void;
  /** folded or open, kept on this device; `foldAll` moves every card at once */
  folded: boolean; onFold: () => void;
}> = ({ map, card, course, chip, rowsByNode, onPassport, onAi, extra, onSettings, folded, onFold }) => {
  const aiAdv = useAiAdvanced();
  // open, the requirements below say what is next; the line says it only while the card is folded
  const head = courseWords(map, folded);
  return (
    <Surface className="grid content-start gap-3" data-course={card.id} data-pass-map data-folded={folded ? '1' : undefined}>
      <div className="flex items-start justify-between gap-2">
        <button type="button" onClick={onFold} aria-expanded={!folded} aria-label={`${folded ? 'Open' : 'Fold'} ${card.name}`} data-card-fold={card.id}
          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-muted hover:bg-sunk hover:text-ink cursor-pointer">
          {folded ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-body font-semibold tracking-tight text-ink">{chip}<span className="truncate">{card.name}</span>{card.hp ? <span className="text-caption font-normal text-muted">{card.hp} hp</span> : null}</p>
          {/* the forecast at the plan and at the pace kept (Q43), then what passes it (Q115) */}
          <p className={`text-small font-medium ${TONE_CARD[card.tone] || 'text-ink'}`} data-card-headline>{card.headline}</p>
          {head && <p className="text-small text-ink" data-course-headline>{head}</p>}
          <p className="text-caption text-muted">{card.weekWords}</p>
        </div>
        {course && <Button size="sm" variant="secondary" icon={<Stamp className="h-4 w-4" />} onClick={() => onPassport()} data-card-plan={card.id}>Passport</Button>}
        <Menu label={`More for ${card.name}`} items={[
          aiAdv && { label: 'Copy it for your AI', icon: <Sparkles className="h-4 w-4" />, onClick: onAi, data: { 'card-ai': card.id } },
          !!onSettings && { label: 'Settings, timetable and rules', icon: <Settings2 className="h-4 w-4" />, onClick: onSettings, data: { 'card-settings': card.id }, divider: true },
        ]} />
      </div>
      <div hidden={folded} className="grid gap-3">
        <CourseBar map={map} rowsByNode={rowsByNode} />
        <ul className="grid gap-0.5" data-pass-reqs>
          {map.requirements.map((r) => <RequirementLine key={r.id} r={r} row={rowsByNode[r.id]} onOpen={() => onPassport(rowsByNode[r.id]?.nodeId || r.id)} />)}
        </ul>
        {extra}
      </div>
    </Surface>
  );
};
