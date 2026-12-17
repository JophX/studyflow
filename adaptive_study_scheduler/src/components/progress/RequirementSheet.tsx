import React, { useCallback, useEffect, useState } from 'react';
import { readCached } from '../../services/backendBridge';
import { toProgressView, type RowView, type ProgressReply } from '../../services/progressModel';
import type { ChanceItem } from '../../services/requirementModel';
import { Sheet } from '../kit/Sheet';
import { RequirementMeta } from '../kit/RequirementMeta';
import { ChanceTimeline, type TimelineActions } from '../kit/ChanceTimeline';
import { ReviseList } from '../kit/AttemptTrail';
import { useToast } from '../kit/Toast';
import { write } from '../passport/WorkTree';

/* ONE SCREEN FOR EVERY CHANCE (Q19, 2026-09-29: "the exam attempt section is just bad ... piling things on top of
   things"). Progress, Work and the passport used to each carry a slice of it inline. They now open this: where the
   requirement stands (the same two lines as everywhere), then its chances top to bottom, past with the work done then and
   any mark, the one it is on with what to do next, the ones ahead to aim at. The sheet reads its own row, so it is
   right after every action without the caller doing anything. */

export interface RequirementSheetProps {
  /** the row to open (its id is how it is found again after a change) */
  row: RowView;
  onClose: () => void;
  /** called after any change, so the screen behind re-reads */
  onChanged: () => void;
}

/* The body: every chance, top to bottom, with what to do next, and the Revise list. Shown in the sheet, and inline under a
   Progress row when it is opened (2026-09-30: "it shows dates in a separate menu, it is so weird ... make it expand in the
   same place as the tasks"). It reads its own row, so it is right after every action. */
export const RequirementBody: React.FC<{ row: RowView; onChanged: () => void; onRow?: (r: RowView) => void }> = ({ row: first, onChanged, onRow }) => {
  const toast = useToast();
  const [row, setRow] = useState<RowView>(first);
  const [busy, setBusy] = useState(false);
  const nowMs = Date.now();

  const reload = useCallback(async () => {
    const apply = (r: any) => {
      if (!r || r.status !== 'success') return;
      const v = toProgressView(r as ProgressReply);
      if (!v) return;
      for (const c of v.cards) {
        const hit = c.rows.concat(c.work).find((x) => x.id === first.id);
        if (hit) { setRow(hit); onRow?.(hit); return; }
      }
    };
    try { apply(await readCached('get_progress', { days: 28 }, apply)); } catch { /* the last row stays */ }
  }, [first.id]);
  useEffect(() => { reload(); }, [reload]);

  const courseId = row.courseId || '';
  const nodeId = row.nodeId || '';
  const chances = row.chances;
  const cur = chances?.current || null;

  const after = () => { onChanged(); setTimeout(reload, 200); };
  const run = async (action: string, params: Record<string, unknown>, said: string) => {
    setBusy(true);
    try { return await write(toast, action, { courseId, nodeId, ...params }, said, after); } finally { setBusy(false); }
  };

  const actions: TimelineActions = {
    busy,
    onStep: (step) => { if (cur && cur.n != null) run('passport_record_step', { step, attempt: cur.n }, `${row.name}: recorded.`); },
    onResult: (result) => { if (cur && cur.n != null) run('passport_record_step', { step: result, attempt: cur.n }, result === 'passed' ? `${row.name}: passed.` : `${row.name}: closed.`); },
    onSkip: () => { if (cur && cur.n != null) run('passport_skip_attempt', { attempt: cur.n }, `${cur.title} skipped. Its study is freed.`); },
    onAim: (it: ChanceItem) => { if (cur && cur.n != null && it.dateMs) run('passport_skip_attempt', { attempt: cur.n, toDate: it.dateMs }, `Aiming for ${it.dateWords}.`); },
    onDate: (ms) => { if (ms != null) run('passport_edit_node', { fields: { attemptDate: ms } }, 'Date saved. It is yours: Canvas and the timetable will not change it.'); },
    onOfficial: () => { run('passport_edit_node', { fields: { useOfficialDate: true } }, 'Back to the official date.'); },
    onMark: (n, mark) => { run('passport_edit_node', { fields: { attemptMark: mark || null, attemptN: n } }, mark ? 'Mark saved.' : 'Mark removed.'); },
  };

  return (
    <div className="grid gap-5" data-req-sheet={row.id}>
      {chances
        ? <ChanceTimeline chances={chances} kind={row.kind} nowMs={nowMs} actions={actions} />
        : <p className="text-small text-muted">This one has no attempts to track.</p>}
      {row.revise && <ReviseList parts={row.revise.parts} busy={busy} onRevised={(partId) => { write(toast, 'passport_edit_node', { courseId, nodeId: partId, fields: { revise: false } }, 'Revised.', after); }} />}
      {/* ITS STEPS (Q97): the parts with a date of their own, each planned by it, where each stands */}
      {row.steps && row.steps.length > 0 && (
        <div className="grid gap-1.5" data-req-steps>
          <p className="text-small font-semibold text-ink">Steps with their own dates</p>
          <ul className="grid gap-1 text-small">
            {row.steps.map((s) => (
              <li key={s.nodeId} className="flex flex-wrap items-baseline justify-between gap-x-3" data-req-step={s.nodeId}>
                <span className={s.done ? 'text-muted line-through' : 'text-ink'}>{s.name}</span>
                <span className="text-caption text-muted"><span className="tabular">{s.dueWords}</span>{s.words ? <span className={s.tone === 'short' ? ' font-medium text-over' : ''}> · {s.words}</span> : null}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export const RequirementSheet: React.FC<RequirementSheetProps> = ({ row: first, onClose, onChanged }) => {
  const [row, setRow] = useState<RowView>(first);
  return (
    <Sheet open onClose={onClose} title={row.name} subtitle={row.detail || row.kindWord} id="requirement-sheet">
      <div className="grid gap-5">
        <RequirementMeta row={row} />
        <RequirementBody row={first} onChanged={onChanged} onRow={setRow} />
      </div>
    </Sheet>
  );
};
