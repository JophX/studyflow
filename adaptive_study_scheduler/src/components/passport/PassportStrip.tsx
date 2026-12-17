import React, { useCallback, useEffect, useState } from 'react';
import { outboxItems, subscribeOutbox } from '../../services/outbox';
import { ArrowRight, Inbox, AlertTriangle } from 'lucide-react';
import type { Course } from '../../types';
import { callServer, callServerDurable, serverReplyVerdict, readCached } from '../../services/backendBridge';
import { fmtDayTime } from '../../services/passportView';
import { Sheet } from '../kit/Sheet';
import { Button } from '../kit/Button';
import { useToast } from '../kit/Toast';
import { PassportSheet } from './PassportSheet';
import { courseName } from '../kit/Tags';

/* "What's next?" (Course Passport, Phase 4). ONE line on Today, and only when the passport has something worth
   asking: the single item the attention engine chose (passport_attention.js), and a quiet link to the rest ("Needs
   info"), which is also the weekly check-in. Nothing else in the app asks about passports, so nothing competes.

   Every question has three answers where it is shown: act on it (opens the course's passport at that row), "Later"
   (hidden, each time longer, never past the moment it matters more) and "I don't know yet" (a real answer: asked
   again in a few days). There is no dismiss. */

export interface Signal {
  key: string; question: string; courseId: string; nodeId: string; name: string; text: string;
  /** the requirement's label ("Assignment 2"), the words the question itself uses */
  label?: string;
  tier: 'interrupt' | 'next' | 'queued'; irreversible: boolean; deadlineAt: number | null; attemptN: number | null;
  /** For "missed": the step that hands it in (sat, submitted, worked). */
  hand?: string;
}

const HANDED: Record<string, string> = { sat: 'I sat it', submitted: 'I handed it in', worked: 'I did it' };

/* Which editor tab a question opens on the row it is about. */
export const QUESTION_TAB: Record<string, 'add' | 'due' | 'ai' | 'result' | undefined> = {
  refine: 'ai', resit_date: 'due', due_unknown: 'due', window_empty: 'due', missed: 'due', outcome: 'result', register_unknown: 'result', clash: undefined, overview: undefined, register: undefined,
};

/* onlyInterrupt (C2): on a finished day, Today shows only a question that cannot wait (irreversible, at its last moment). */
export const PassportStrip: React.FC<{ courses: Course[]; onlyInterrupt?: boolean }> = ({ courses, onlyInterrupt }) => {
  const toast = useToast();
  const [att, setAtt] = useState<{ strip: Signal | null; inbox: Signal[]; interrupt: Signal | null; checkinDue: boolean } | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [openAt, setOpenAt] = useState<{ course: Course; nodeId?: string; tab?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const apply = (r: any) => { if (r && r.status === 'success') setAtt({ strip: r.strip, inbox: r.inbox || [], interrupt: r.interrupt, checkinDue: !!r.checkinDue }); };
      apply(await readCached('get_attention', {}, apply));   // cached at once, refreshed behind (speed)
    } catch { /* a convenience: without it Today is unchanged */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  // the day's one interrupt is recorded as shown, so tomorrow's cap counts it
  useEffect(() => {
    if (att && att.interrupt) callServer('attention_answer', { answer: 'seen' }).catch(() => {});
  }, [att && att.interrupt && att.interrupt.key]); // eslint-disable-line react-hooks/exhaustive-deps

  /* A RESULT ENTERED HERE IS NEVER LOST (S11): sent again while the planner is busy, kept on this device if it still
     cannot land, and said on this line until the server has it (callServerDurable, outbox.ts). */
  const waitingOf = () => outboxItems().filter((it) => it.action === 'passport_record_step').length;
  const [waiting, setWaiting] = useState(waitingOf);
  useEffect(() => subscribeOutbox(() => setWaiting(waitingOf())), []);
  useEffect(() => {
    const onDone = (e: Event) => { const d = (e as CustomEvent).detail || {}; if (d.action === 'passport_record_step') load(); };
    window.addEventListener('studyflow:outbox-sent', onDone);
    window.addEventListener('studyflow:outbox-refused', onDone);
    return () => { window.removeEventListener('studyflow:outbox-sent', onDone); window.removeEventListener('studyflow:outbox-refused', onDone); };
  }, [load]);

  const answer = async (s: Signal, a: 'later' | 'dont_know') => {
    // busy changed nothing, so it is sent again (callServerDurable); never kept: a second "later" would snooze longer
    const res = await callServerDurable('attention_answer', { key: s.key, answer: a }).catch((e) => ({ status: 'error', message: e?.message }));
    const v = serverReplyVerdict(res);
    if (!v.ok) { toast(v.message, { tone: 'warn' }); return; }
    const undo = res.undo;
    toast(a === 'later' ? `Later: ${s.label || s.name}.` : `Noted. Asked again in a few days: ${s.label || s.name}.`, undo ? {
      undo: async () => { await callServer(undo.action, undo.params); await load(); return 'Back.'; },
    } : {});
    load();
  };
  /* "Did you hand it in?" is answered where it is asked. "I missed it" closes that chance and opens the passport on
     the next one: its date, and a note to the teacher asking for it. */
  const settle = async (s: Signal, missed: boolean) => {
    const step = missed ? 'missed' : s.hand || 'submitted';
    const res = await callServerDurable('passport_record_step', { courseId: s.courseId, nodeId: s.nodeId, step, attempt: s.attemptN }).catch((e) => ({ status: 'error', message: e?.message }));
    if (res && res.queued) { if (missed) open(s); return; }   // not saved yet: the line below says so until it is
    const v = serverReplyVerdict(res);
    if (!v.ok) { toast(v.message, { tone: 'warn' }); return; }
    const undo = res.undo;
    toast(missed ? `${s.label || s.name}: missed. Next: its next chance.` : `${s.label || s.name}: ${(HANDED[s.hand || 'submitted'] || 'done').replace(/^I /, '')}.`, undo ? {
      undo: async () => { await callServer(undo.action, undo.params); await load(); return 'Back.'; },
    } : {});
    if (missed) open(s); else load();
  };
  const answers = (q: Signal, primary: boolean) => q.question === 'missed' ? (
    <>
      <Button size="sm" variant={primary ? 'primary' : 'secondary'} onClick={() => settle(q, false)} data-strip-handed>{HANDED[q.hand || 'submitted'] || 'I did it'}</Button>
      <Button size="sm" onClick={() => settle(q, true)} data-strip-missed>I missed it</Button>
    </>
  ) : null;
  const open = (s: Signal) => {
    const course = courses.find((c) => c.code.toUpperCase() === s.courseId) || { id: s.courseId, code: s.courseId, name: s.courseId } as Course;
    setInboxOpen(false);
    setOpenAt({ course, nodeId: s.question === 'overview' ? undefined : s.nodeId, tab: QUESTION_TAB[s.question] });
  };

  if (!att || (!att.strip && !att.inbox.length)) return null;
  if (onlyInterrupt && !(att.strip && att.strip.tier === 'interrupt')) return null;
  const s = att.strip;
  const rest = att.inbox.length;
  return (
    <>
      <div id="passport-strip" data-tier={s ? s.tier : 'none'}
        className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-l-[3px] py-1 pl-4 ${s && s.tier === 'interrupt' ? 'border-attention' : 'border-rule'}`}>
        {s ? (
          <>
            <div className="min-w-[min(100%,18rem)] flex-1">
              {/* the question is the heading; "What's next" above it said nothing the question does not (2026-10-02) */}
              <p className={`flex items-start gap-1.5 text-body font-medium ${s.tier === 'interrupt' ? 'text-attention' : 'text-ink'}`}>
                {s.tier === 'interrupt' && <AlertTriangle className="mt-1 h-4 w-4 shrink-0" />}<span>{s.text}{s.irreversible && s.deadlineAt ? <span className="font-normal text-muted">, by {fmtDayTime(s.deadlineAt)}</span> : null}</span></p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {answers(s, true) || (s.courseId && <Button size="sm" variant="primary" icon={<ArrowRight className="h-3.5 w-3.5" />} onClick={() => open(s)} data-strip-open>Open</Button>)}
              <Button size="sm" variant="quiet" onClick={() => answer(s, 'later')} data-strip-later>Later</Button>
              <Button size="sm" variant="quiet" onClick={() => answer(s, 'dont_know')} data-strip-dontknow>I don’t know yet</Button>
            </div>
          </>
        ) : (
          <p className="min-w-0 flex-1 text-small text-muted">Nothing needs doing now.</p>
        )}
        {waiting > 0 && (
          <p role="status" data-save-state="retrying" className="w-full text-small text-attention">
            Not saved yet, retrying{waiting > 1 ? ` (${waiting} answers)` : ''}: kept on this device and sent as soon as the planner is free.
          </p>
        )}
        {rest > 0 && (
          <button type="button" onClick={() => setInboxOpen(true)} className="flex items-center gap-1 text-caption font-semibold text-ink underline-offset-2 hover:underline cursor-pointer" data-strip-inbox>
            <Inbox className="h-3.5 w-3.5" />{att.checkinDue ? `Weekly check-in · ${rest}` : `Needs info · ${rest}`}
          </button>
        )}
      </div>

      <Sheet open={inboxOpen} onClose={() => setInboxOpen(false)} id="passport-inbox" title={att.checkinDue ? 'Weekly check-in' : 'Needs info'}
        subtitle="What your courses will need to know. Answer what you can; “I don’t know yet” is an answer."
        footer={<div className="flex justify-end"><Button variant="primary" onClick={async () => { await callServer('attention_checkin', {}).catch(() => {}); setInboxOpen(false); toast('Check-in done.'); load(); }} data-checkin-done>Done for now</Button></div>}>
        <ul className="grid gap-2">
          {att.inbox.map((q) => (
            <li key={q.key} className="grid gap-2 border-b border-rule pb-3 last:border-b-0" data-inbox-key={q.key}>
              <p className="text-small text-ink">{q.text}{q.courseId ? <span className="text-muted">, {courseName(courses.find((c) => c.code.toUpperCase() === String(q.courseId).toUpperCase())) || q.courseId}</span> : null}</p>
              <div className="flex flex-wrap gap-1.5">
                {answers(q, false) || (q.courseId && <Button size="sm" onClick={() => open(q)}>Open</Button>)}
                <Button size="sm" variant="quiet" onClick={() => answer(q, 'later')}>Later</Button>
                <Button size="sm" variant="quiet" onClick={() => answer(q, 'dont_know')}>I don’t know yet</Button>
              </div>
            </li>
          ))}
        </ul>
      </Sheet>

      {openAt && <PassportSheet course={openAt.course} focusNodeId={openAt.nodeId} focusTab={openAt.tab as any} onClose={() => { setOpenAt(null); load(); }} />}
    </>
  );
};
