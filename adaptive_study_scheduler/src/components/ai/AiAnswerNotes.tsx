import React, { useState } from 'react';
import { callServer, serverReplyVerdict } from '../../services/backendBridge';
import { useToast } from '../kit/Toast';

/* WHAT YOUR AI SAID THAT WAS NOT TAKEN (Q94, 2026-10-08, the student: "why do i feel like passport is restricting what the ai
   imports in"). An answer is no longer refused for what cannot be placed: the rest lands, and this says what was set aside,
   under every preview of an AI answer (Your AI, Update with AI):
     - a date that was not used, because a date the student already has says otherwise (the student's own, Canvas's, the
       timetable's: reason "known") or because the words given do not say that date (reason "unquoted"); one tap ("Use
       it") makes the AI's date the student's own, in the field it belongs to (an attempt's date, a due date, a session,
       when it opens);
     - everything else left out, in the server's words ("kind \"milestone\" is not one the app has: kept as a part"). */

export interface KeptDate {
  id: string;
  name: string;
  /** where "Use it" puts the date (passport_edit_node): an attempt's date, a due date, a session, when it opens */
  field?: 'attemptDate' | 'dueBy' | 'session' | 'opensAt';
  attempt?: number | null;
  keptMs: number | null;
  keptFrom: string | null;
  aiMs: number;
  aiEndMs?: number | null;
  reason?: 'known' | 'unquoted';
  problem?: string;
}

export const keptFromWords = (s: string | null) => (s === 'user' ? 'your date' : s === 'canvas' ? 'Canvas' : s === 'timeedit' ? 'the timetable' : s === 'task' ? 'the date in Work' : 'the date you have');
export const dayWords = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
  + ' ' + new Date(ms).toTimeString().slice(0, 5);

/** The fields "Use it" sends for a date set aside: the field the server named (an older answer: the attempt's date). */
export function fieldsForUseIt(k: KeptDate): Record<string, unknown> {
  const field = k.field || 'attemptDate';
  if (field === 'session') return { session: k.aiEndMs ? { startMs: k.aiMs, endMs: k.aiEndMs } : { startMs: k.aiMs } };
  return { [field]: k.aiMs };
}

export const AiAnswerNotes: React.FC<{
  courseId: string;
  kept: KeptDate[];
  notes: string[];
  /** after a date was taken: re-read and check the answer again */
  onTaken: () => void;
  idPrefix?: string;
}> = ({ courseId, kept, notes, onTaken, idPrefix = 'ai' }) => {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const known = kept.filter((k) => k.reason !== 'unquoted');
  const unquoted = kept.filter((k) => k.reason === 'unquoted');
  const take = async (k: KeptDate) => {
    setBusy(true);
    const r = await callServer('passport_edit_node', { courseId, nodeId: k.id, fields: fieldsForUseIt(k) }).catch((e) => ({ status: 'error', message: e?.message }));
    setBusy(false);
    const v = serverReplyVerdict(r);
    toast(v.ok ? `${k.name}: ${dayWords(k.aiMs)}, your date now.` : v.message, v.ok ? {} : { tone: 'warn' });
    if (v.ok) onTaken();
  };
  const row = (k: KeptDate, extra?: string) => (
    <div key={k.id + (k.field || '') + k.aiMs} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-ink">{k.name}: {dayWords(k.aiMs)}{extra ? <span className="text-muted"> ({extra})</span> : null}</span>
      <button type="button" disabled={busy} className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer" data-use-ai-date={k.id}
        onClick={() => { void take(k); }}>
        Use it
      </button>
    </div>
  );
  if (!kept.length && !notes.length) return null;
  return (
    <div className="grid gap-2 text-small" data-ai-notes>
      {known.length > 0 && (
        <div className="grid gap-1.5" id={`${idPrefix}-kept`}>
          <p className="text-muted">Not used, because a date you already have says otherwise. If your AI is right, use its date:</p>
          {known.map((k) => row(k, k.keptMs ? `you have ${dayWords(k.keptMs)}, ${keptFromWords(k.keptFrom)}` : undefined))}
        </div>
      )}
      {unquoted.length > 0 && (
        <div className="grid gap-1.5" id={`${idPrefix}-unquoted`}>
          <p className="text-muted">Not used, because the words your AI gave do not say these dates. If one is right, use it:</p>
          {unquoted.map((k) => row(k, k.problem))}
        </div>
      )}
      {notes.length > 0 && (
        <div className="grid gap-1" id={`${idPrefix}-left-out`}>
          <p className="text-muted">What else was not taken from the answer (the rest applies):</p>
          <ul className="list-disc pl-5 text-muted">{notes.slice(0, 20).map((n, i) => <li key={i}>{n}</li>)}</ul>
          {notes.length > 20 && <p className="text-caption text-muted">…and {notes.length - 20} more.</p>}
        </div>
      )}
    </div>
  );
};
