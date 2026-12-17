import React, { useCallback, useEffect, useState } from 'react';
import { Inbox, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { Modal } from './kit/Sheet';
import { resolveTriageBackend, serverError, readCached } from '../services/backendBridge';
import {
  TriageRow, TriageDecision, EventTypeOption,
  toTriageRows, resolveParams, applyResolution, eventTypeOptions,
} from '../services/triageInbox';

/* The Triage inbox (P7-1). Items the classifier was not sure about wait here instead of being guessed; an answer is
 * remembered by the server, so the same title is never asked about twice. Everything the screen decides lives in
 * services/triageInbox.ts; this file only draws it. */
interface TriageInboxModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** called with the new pending count after every load and every answer */
  onCountChange?: (count: number) => void;
  /** an answer can change what gets scheduled */
  onResolved?: () => void;
}

const TONE: Record<string, string> = {
  primary: 'bg-ink text-on-ink hover:opacity-90',
  default: 'border border-rule bg-surface text-ink hover:bg-sunk',
  danger: 'bg-over-soft text-over hover:opacity-90',
};

export const TriageInboxModal: React.FC<TriageInboxModalProps> = ({ isOpen, onClose, onCountChange, onResolved }) => {
  const [rows, setRows] = useState<TriageRow[]>([]);
  const [types, setTypes] = useState<EventTypeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyFp, setBusyFp] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      /* Drawn from the last replies at once, refreshed behind (readCached, speed): a fresh copy of either read
         rebuilds the rows from both. An answer here is a write, which empties the cache for the next open. */
      let typesNow: any = null, listNow: any = null;
      const apply = () => {
        if (!listNow || serverError(listNow)) return;
        const opts = eventTypeOptions(typesNow);
        setTypes(opts);
        const next = toTriageRows(listNow, opts);
        setRows(next);
        onCountChange?.(next.length);
      };
      const [typesRes, listRes] = await Promise.all([
        readCached('get_event_types', {}, (f) => { typesNow = f; apply(); }),
        readCached('list_triage', { status: 'pending' }, (f) => { listNow = f; apply(); }),
      ]);
      const err = serverError(listRes);
      if (err) { setLoadError(err); return; }
      typesNow = typesRes; listNow = listRes;
      apply();
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => { if (isOpen) load(); }, [isOpen, load]);

  const answer = async (row: TriageRow, decision: TriageDecision, choice?: string) => {
    const req = resolveParams(row, decision, picking[row.fingerprint], choice);
    if (!req.ok) { setRowError((m) => ({ ...m, [row.fingerprint]: req.message })); return; }
    setBusyFp(row.fingerprint);
    setRowError((m) => ({ ...m, [row.fingerprint]: '' }));
    try {
      const reply = await resolveTriageBackend(req.params.fingerprint, req.params.decision, req.params.kindId, req.params.choice);
      const out = applyResolution(rows, row.fingerprint, reply);
      if (!out.ok) { setRowError((m) => ({ ...m, [row.fingerprint]: out.message })); return; }
      setRows(out.rows);
      onCountChange?.(out.rows.length);
      onResolved?.();
    } finally {
      setBusyFp(null);
    }
  };

  return (
    <Modal
      id="triage-inbox-modal"
      isOpen={isOpen}
      onClose={onClose}
      title="Items to sort"
      subtitle="Items StudyFlow was not sure about. Nothing is scheduled for them until you answer."
      icon={<Inbox className="h-4 w-4" />}
    >
      {loading && (
        <div className="flex items-center gap-2 text-small text-muted"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
      )}
      {!loading && loadError && (
        <div className="flex items-start gap-2 rounded-control bg-over-soft p-3 text-small text-over">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" /> {loadError}
        </div>
      )}
      {!loading && !loadError && rows.length === 0 && (
        <div className="flex items-center gap-2 text-small text-muted"><CheckCircle2 className="h-4 w-4 text-ok" /> Nothing is waiting for you.</div>
      )}
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.fingerprint} className="rounded-surface border border-rule p-4" data-fingerprint={row.fingerprint}>
            <div className="flex items-baseline justify-between gap-3">
              <p className="break-words font-semibold text-ink">{row.title}</p>
              {row.course && <span className="shrink-0 text-caption font-semibold text-muted">{row.course}</span>}
            </div>
            <p className="mt-1 text-small text-ink">{row.question}</p>
            {(row.confidence || row.runnerUp || row.evidence.length > 0 || row.seenLine) && (
              <p className="mt-1 text-caption text-muted">
                {[row.confidence ? `The classifier is ${row.confidence}` : null,
                  row.runnerUp ? `it could also be ${row.runnerUp}` : null,
                  ...row.evidence,
                  row.seenLine].filter(Boolean).join(' · ')}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {row.actions.some((a) => a.needsKind) && (
                <select
                  aria-label="Event type"
                  value={picking[row.fingerprint] || ''}
                  onChange={(e) => setPicking((m) => ({ ...m, [row.fingerprint]: e.target.value }))}
                  className="h-7 rounded-control border border-rule bg-surface px-2 text-small text-ink"
                >
                  <option value="">Pick a type…</option>
                  {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
              {row.actions.map((a) => {
                /* Picking a type in the list is not an answer by itself: the "something else" button becomes the
                   confirm for it, named after the pick, and is the primary action once a type is chosen. It used to
                   keep its generic label, so a student who picked "Exam" saw no button that meant "save this". */
                const picked = a.needsKind ? types.find((t) => t.id === picking[row.fingerprint]) : undefined;
                return (
                  <button
                    key={a.decision + (a.choice || '')}
                    type="button"
                    id={a.needsKind ? `triage-confirm-${row.fingerprint}` : undefined}
                    disabled={busyFp === row.fingerprint}
                    onClick={() => answer(row, a.decision, a.choice)}
                    className={`h-7 rounded-control px-2.5 text-small font-medium transition-colors cursor-pointer disabled:opacity-50 ${TONE[picked ? 'primary' : a.tone]}`}
                  >
                    {picked ? `Confirm: ${picked.name}` : a.label}
                  </button>
                );
              })}
              {busyFp === row.fingerprint && <Loader2 className="h-4 w-4 animate-spin text-faint" />}
            </div>
            {rowError[row.fingerprint] && (
              <p className="mt-2 text-caption text-over">{rowError[row.fingerprint]}</p>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
};
