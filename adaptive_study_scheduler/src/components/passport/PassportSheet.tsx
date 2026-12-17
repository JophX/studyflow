import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiUpdatePanel, useTicks, type Ticks } from './WorkTree';
import { PartFacts } from './PartFacts';
import { namesOf, partFacts, hasPartFacts } from '../../services/passportView';
import { Menu } from '../kit/Menu';
import { ContractBar, ReqHeader, FactPill, DateIcon, HoursIcon, EstimateEditor, AddPartRow } from './PassportRows';
import { ReviseList } from '../kit/AttemptTrail';
import { RequirementSheet } from '../progress/RequirementSheet';
import { attemptsOfNode } from '../../services/requirementModel';
import { toRowView, type RowView as ReqRowView } from '../../services/progressModel';
import { Copy, Plus, Trash2, Check, Circle, X, CornerDownRight, Stamp, AlertTriangle, ChevronRight, ChevronDown, History, RotateCcw } from 'lucide-react';
import type { Course } from '../../types';
import { callServer, callServerDurable, serverReplyVerdict, readCached, holdPlan } from '../../services/backendBridge';
import { outboxItems, subscribeOutbox, type OutItem } from '../../services/outbox';
import {
  roadmapRows, dueOptions, aiPolicyOf, kindLabel, fmtHours, fmtDayTime, STEP_LABELS,
  ADDABLE_KINDS, missedEmail, type PNode, type PView, type Row, type Lecture,
} from '../../services/passportView';
import { researchPrompt } from '../../services/researchPrompt';
import { packHeader } from '../../services/aiBridge';
import { Steps } from '../kit/Surface';
import { AiAnswerNotes } from '../ai/AiAnswerNotes';
import { Sheet } from '../kit/Sheet';
import { ActIcon, RankMark } from '../kit/StepBits';
import { NEED_WORDS, ACT_WORDS } from '../../services/passMapModel';
import { chainStepKeys, type StepAct, type StepNeed } from '../../services/passportView';
import { Button, Segmented } from '../kit/Button';
import { Field, Input, Select, Textarea } from '../kit/Field';
import { Meter } from '../kit/Meter';
import { useToast } from '../kit/Toast';
import { HarnessSetupLink } from '../HarnessLink';
import { useAiAdvanced } from '../../services/aiAdvanced';

/* The course passport (Course Passport, Phases 2-3): everything this course needs to be passed, ticked off until it
   is. The server holds the tree and judges every change (passport_state.js); this sheet shows its answer and sends
   one action per tap. Every change the server makes comes back with its own undo, which the toast offers.

   Not a new tab (plan §10): it opens from the course's row on the Courses screen. */

type Loaded = { passport: PNode; view: PView } | 'none' | null;

/* Can this change open or close a clash between two courses' sittings? A result, or a date. */
const CLASH_FIELDS = ['attemptDate', 'attemptEnd', 'dueBy', 'dueAnchor', 'useOfficialDate'];
const CLASH_STEPS = ['passed', 'failed', 'komplettering', 'deferred', 'missed'];
function clashCanChange(action: string, params: Record<string, unknown>): boolean {
  if (action === 'passport_record_step') return CLASH_STEPS.indexOf(String(params.step || '')) >= 0;
  if (action === 'passport_edit_node') return Object.keys((params.fields as Record<string, unknown>) || {}).some((k) => CLASH_FIELDS.indexOf(k) >= 0);
  return action === 'passport_skip_attempt';
}
interface Clash { a: { courseId: string; nodeId: string; name: string; attempt: number; start: number }; b: Clash['a']; certain: boolean }

export const PassportSheet: React.FC<{ course: Course; onClose: () => void; focusNodeId?: string; focusTab?: EditTab }> = ({ course, onClose, focusNodeId, focusTab }) => {
  const toast = useToast();
  const cid = course.code.toUpperCase();
  const label = course.alias || course.name || course.code;
  const [state, setState] = useState<Loaded>(null);
  const [clashes, setClashes] = useState<Clash[]>([]);
  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [busy, setBusy] = useState(false);

  /* Drawn from the last replies at once and refreshed in the background (readCached, speed 2026-09-26): the three
     reads used to wait ~11 s in the call queue on every open. After a change here the cache is empty, so the next
     load waits for the server's fresh answer, as before. Only the first load draws from the cache: a reload after a
     change here (a tick, an Undo) would otherwise show the copy from before the change first (2026-09-29). */
  const drawn = useRef(false);
  const load = useCallback(async () => {
    const read = (action: string, params: any, apply: (r: any) => void) => (drawn.current
      ? callServer(action, params) : readCached(action, params, apply)).then(apply);
    const applyMine = (mine: any) => {
      const p = mine && mine.status === 'success' && mine.passports && mine.passports[0];
      setState(p ? { passport: p.passport, view: p.view } : 'none');
    };
    const applyAll = (all: any) => setClashes(((all && all.clashes) || []).filter((c: Clash) => c.a.courseId === cid || c.b.courseId === cid));
    const applyLec = (lec: any) => setLectures((lec && lec.lectures) || []);
    try {
      await Promise.all([
        read('get_passports', { courseId: cid }, applyMine),
        read('get_passports', {}, applyAll),
        read('get_lectures', { days: 28 }, applyLec).catch(() => applyLec(null)),
      ]);
      drawn.current = true;
    } catch (e: any) {
      toast('Could not load the passport: ' + (e?.message || 'check the connection.'), { tone: 'warn' });
      setState('none');
    }
  }, [cid, toast]);
  useEffect(() => { load(); }, [load]);
  // open for editing: the plan is not replanned under the student's hands; it is, once, when this closes
  useEffect(() => holdPlan(), []);

  /* A SAVE IS NEVER LOST, AND NEVER LOOKS SAVED BEFORE IT IS (S11, 2026-11-11, the student: "the app is not saving ...
     sometimes not even saving"). A save answered busy (the planner held the server's one lock) was an 8 s toast and
     gone. Now callServerDurable sends it again (1.5 s, 3 s, 6 s), then keeps it on this device and sends it until the
     server has it (outbox.ts). While any change of this course waits, a line stays at the top of the sheet; it goes when
     the server answers, and the sheet then shows the server's passport. A change the server refuses then is said on
     the same line until it is dismissed. */
  const mine = (it: { action?: string; params?: Record<string, unknown> }) => !!it.action && it.action.indexOf('passport_') === 0
    && String((it.params && it.params.courseId) || '').toUpperCase() === cid;
  const [waiting, setWaiting] = useState(() => outboxItems().filter(mine).length);
  const [retrying, setRetrying] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => subscribeOutbox(() => setWaiting(outboxItems().filter((it: OutItem) => mine(it)).length)), []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onSent = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      if (!mine(d)) return;
      const res = d.res;
      if (res && res.passport && res.view) setState({ passport: res.passport, view: res.view }); else void load();
    };
    const onRefused = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      if (!mine(d)) return;
      setRefused(String(d.message || 'the planner refused the change.'));
      void load();
    };
    const onRetry = (e: Event) => { const d = (e as CustomEvent).detail || {}; if (mine(d)) setRetrying(true); };
    window.addEventListener('studyflow:outbox-sent', onSent);
    window.addEventListener('studyflow:outbox-refused', onRefused);
    window.addEventListener('studyflow:save-retrying', onRetry);
    return () => {
      window.removeEventListener('studyflow:outbox-sent', onSent);
      window.removeEventListener('studyflow:outbox-refused', onRefused);
      window.removeEventListener('studyflow:save-retrying', onRetry);
    };
  }, [cid, load]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* One action, its outcome said, its undo offered. Resolves true when the server accepted it (never for a change that
     is only kept on this device: that one is not saved yet, and the line above says so). */
  const run = useCallback(async (action: string, params: Record<string, unknown>, said: string): Promise<boolean> => {
    setBusy(true);
    setRefused(null);
    try {
      const res = await callServerDurable(action, { courseId: cid, ...params });
      if (res && res.queued) return false;
      const v = serverReplyVerdict(res);
      if (!v.ok) { toast(v.message, { tone: 'warn', duration: 8000 }); return false; }
      if (res.passport && res.view) setState({ passport: res.passport, view: res.view });
      else if (res && 'passport' in res && !res.passport) setState('none');   // deleted, or gone back to before it existed
      const undo = res.undo;
      toast(res.changed === false && !res.replayed ? 'Already so; nothing changed.' : said, undo ? {
        undo: async () => {
          const back = await callServer(undo.action, undo.params);
          const bv = serverReplyVerdict(back);
          if (!bv.ok) throw new Error(bv.message);
          await load();
          return 'Undone.';
        },
      } : {});
      if (clashCanChange(action, params)) {
        // a result or a date can open or close a clash between courses (only those: the read is ~3 s)
        callServer('get_passports', {}).then((all) => setClashes(((all && all.clashes) || []).filter((c: Clash) => c.a.courseId === cid || c.b.courseId === cid))).catch(() => {});
      }
      return true;
    } catch (e: any) {
      toast('Not saved: ' + (e?.message || 'check the connection.'), { tone: 'warn' });
      return false;
    } finally {
      setBusy(false);
      setRetrying(false);
    }
  }, [cid, load, toast]);

  return (
    <Sheet open onClose={onClose} wide id="passport-sheet" title={label} subtitle="What this course needs to be passed" icon={<Stamp className="h-4 w-4" />}>
      {(waiting > 0 || retrying || refused) && (
        <div role="status" data-save-state={refused ? 'refused' : 'retrying'}
          className={`mb-3 flex items-start gap-2 border-l-[3px] py-1 pl-3 text-small ${refused ? 'border-attention text-attention' : 'border-rule text-ink'}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {refused ? (
            <span className="flex-1">Not saved: {refused} <button type="button" className="ml-1 font-semibold underline cursor-pointer" onClick={() => setRefused(null)}>OK</button></span>
          ) : (
            <span className="flex-1">{waiting > 0
              ? `Not saved yet, retrying${waiting > 1 ? ` (${waiting} changes)` : ''}. Kept on this device and sent as soon as the planner is free.`
              : 'Saving: the planner is busy, retrying.'}</span>
          )}
        </div>
      )}
      {state === null && <p className="text-small text-muted">Loading…</p>}
      {state === 'none' && <>
        <BringBack cid={cid} busy={busy} run={run} />
        <SetupPanel course={course} label={label} busy={busy} run={run} />
      </>}
      {state && state !== 'none' && (
        <Roadmap course={course} label={label} passport={state.passport} view={state.view} clashes={clashes} lectures={lectures} busy={busy} run={run} focusNodeId={focusNodeId} focusTab={focusTab} reload={load} />
      )}
    </Sheet>
  );
};

/* ── History: every change in words, and going back ────────────────────────── */

interface HistEntry { rev: number; at: number; action: string; label: string | null; quiet: boolean; gone: boolean; revertible: boolean }
type Run = (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>;

const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)} h ago`;
  return fmtDayTime(ms);
};

/* After a delete (or going back past the import), the earlier passport is still in the history: one button brings it
   back, before anything new is set up. */
function BringBack({ cid, busy, run }: { cid: string; busy: boolean; run: Run }) {
  const [top, setTop] = useState<HistEntry | null>(null);
  useEffect(() => {
    callServer('get_passport_history', { courseId: cid }).then((r) => {
      const e = r && r.status === 'success' && r.entries && r.entries[0];
      setTop(e && e.gone && e.revertible && r.entries.length > 1 ? e : null);
    }).catch(() => {});
  }, [cid]);
  if (!top) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-surface border border-rule p-3" id="passport-bring-back">
      <p className="text-small text-ink">This course had a passport ({top.label?.toLowerCase()} {ago(top.at)}).</p>
      <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} disabled={busy}
        onClick={() => run('passport_revert', { rev: top.rev, confirm: true }, 'The earlier passport is back.')}>Bring it back</Button>
    </div>
  );
}

function HistoryPanel({ cid, version, busy, run, onClose }: { cid: string; version: unknown; busy: boolean; run: Run; onClose: () => void }) {
  const [entries, setEntries] = useState<HistEntry[] | null>(null);
  const [all, setAll] = useState(false);
  const [pending, setPending] = useState<{ rev: number; undoes: string[] } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const toast = useToast();
  useEffect(() => {
    callServer('get_passport_history', { courseId: cid }).then((r) => setEntries(r && r.status === 'success' ? r.entries : [])).catch(() => setEntries([]));
  }, [cid, version]);   // every change to the passport is a new line here
  const ask = async (e: HistEntry) => {
    const r = await callServer('passport_revert', { courseId: cid, rev: e.rev }).catch((x) => ({ status: 'error', message: x?.message }));
    if (r && r.status === 'preview') setPending({ rev: e.rev, undoes: r.undoes || [] });
    else toast((r && r.message) || 'Cannot go back to that.', { tone: 'warn' });
  };
  const shown = (entries || []).filter((e) => all || !e.quiet);
  const hidden = (entries || []).length - shown.length;
  return (
    <div className="grid gap-3 rounded-surface border border-rule p-4" id="passport-history">
      <div className="flex items-center justify-between gap-2">
        <p className="text-small font-semibold text-ink">History</p>
        <Button size="sm" variant="quiet" onClick={onClose}>Close</Button>
      </div>
      {entries === null && <p className="text-small text-muted">Loading…</p>}
      {entries && entries.length === 0 && <p className="text-small text-muted">No changes recorded yet. Changes from now on are kept here, and each can be undone.</p>}
      <ol className="grid gap-1">
        {shown.map((e, i) => (
          <li key={e.rev} className="grid gap-1.5 rounded-control px-2 py-1.5 hover:bg-sunk" data-hist={e.rev}>
            <div className="flex items-baseline justify-between gap-3">
              <span className={`min-w-0 text-small ${e.quiet ? 'text-muted' : 'text-ink'}`}>{e.label || e.action}</span>
              <span className="flex shrink-0 items-baseline gap-2">
                <span className="text-caption text-muted tabular">{ago(e.at)}</span>
                {e.revertible && (i > 0 || !e.gone) && (
                  <button type="button" disabled={busy} onClick={() => ask(e)} data-hist-back={e.rev}
                    className="text-caption font-semibold text-ink underline-offset-2 hover:underline cursor-pointer">Undo from here</button>
                )}
              </span>
            </div>
            {pending && pending.rev === e.rev && (
              <div className="grid gap-2 rounded-control border border-attention bg-surface p-2.5" data-hist-confirm>
                <p className="text-small text-ink">This undoes {pending.undoes.length === 1 ? 'this change' : `these ${pending.undoes.length} changes`}, newest first:</p>
                <ul className="list-disc pl-5 text-caption text-muted">{pending.undoes.map((u, j) => <li key={j}>{u}</li>)}</ul>
                <div className="flex gap-2">
                  <Button size="sm" variant="primary" disabled={busy} onClick={async () => {
                    if (await run('passport_revert', { rev: e.rev, confirm: true }, `Back to before: ${e.label || e.action}.`)) setPending(null);
                  }} data-hist-go>Go back</Button>
                  <Button size="sm" variant="quiet" onClick={() => setPending(null)}>Cancel</Button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>
      {hidden > 0 && <button type="button" onClick={() => setAll(true)} className="justify-self-start text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">Show {hidden} automatic change{hidden === 1 ? '' : 's'} (focus time, timetable)</button>}
      <div className="border-t border-rule pt-3">
        {!deleting ? (
          <button type="button" onClick={() => setDeleting(true)} className="text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer" data-start-over>Delete this passport and start over</button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-small text-ink">Delete it? Its history stays, so it can be brought back.</span>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => run('passport_delete', { confirm: true }, 'Passport deleted. Set it up again, or bring it back.')} data-start-over-go>Delete</Button>
            <Button size="sm" variant="quiet" onClick={() => setDeleting(false)}>Cancel</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Setting a passport up ──────────────────────────────────────────────── */

/* A NEW COURSE'S PLAN, FROM YOUR AI (2026-11-02, the student: "I'm trying to start a new course and have its course
   material parsed with an AI ... the passport is bad, it looks bad, it behaves bad"). The same three steps as every other
   AI round trip (Your AI, Update with AI): copy, ask, paste. The prompt is THE research protocol (services/researchPrompt.ts:
   gather every page and deadline chain, my level, one checked answer in the one item shape), not an older prompt of its own
   that asked for a slide and taught a shape the app had moved on from. The answer is checked the moment it is pasted,
   shown as the tree it would create (requirements, their parts, dates, sessions, links) with what was set aside, and
   nothing is saved until "Create the passport". Starting empty is one quiet line below. */
function SetupPanel({ course, label, busy, run }: {
  course: Course; label: string; busy: boolean;
  run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>;
}) {
  const toast = useToast();
  const aiAdv = useAiAdvanced();
  const [enrolled, setEnrolled] = useState(true);
  const [paste, setPaste] = useState('');
  const [preview, setPreview] = useState<{ passport: PNode; view: PView; notes: string[] } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [raw, setRaw] = useState(false);
  const cid = course.code.toUpperCase();
  const hasLink = !!course.timeEditUrl;
  const base = { enrolled: hasLink ? undefined : enrolled };
  const prompt = useMemo(() => researchPrompt({ scope: { kind: 'course' }, courseLabel: label, courseId: cid, nowMs: Date.now(), root: null, header: packHeader(label, Date.now()) }), [label, cid]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      toast('Copied. Paste it into the chat that has the course’s pages; answer its questions, then paste its answer here.');
      setTimeout(() => { const t = document.getElementById('passport-paste'); if (t) t.focus(); }, 60);
    } catch { setRaw(true); toast('Copying was blocked here: the text is shown below, select it and copy.', { tone: 'warn' }); }
  };
  const check = async (text: string = paste) => {
    if (!text.trim()) return;
    setChecking(true); setErrors([]); setPreview(null);
    try {
      const res = await callServer('passport_create', { courseId: cid, payload: text, dryRun: true, ...base });
      if (res && res.status === 'preview') setPreview({ passport: res.passport, view: res.view, notes: (res.extra && Array.isArray(res.extra.notes)) ? res.extra.notes : [] });
      else setErrors((res && (res.errors || [res.message])) || ['No answer from the server.']);
    } catch (e: any) { setErrors([e?.message || 'Check the connection.']); }
    finally { setChecking(false); }
  };
  /* the server's answer carries the new passport, which `run` already shows: no second read (a call is ~3 s on Apps
     Script, and the roadmap was on screen before it answered) */
  const create = async (withPaste: boolean) => {
    const n = preview ? preview.passport.children.length : 0;
    await run('passport_create', { ...(withPaste ? { payload: paste } : {}), ...base }, withPaste ? `Passport created: ${n} requirement${n === 1 ? '' : 's'}.` : 'Passport started. Add what the course needs as you learn it.');
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5" id="passport-setup">
      <p className="text-small text-muted">
        {aiAdv
          ? `${label} has no plan yet. Your AI builds it from the course’s pages: everything that must be passed, each part, every date, sized to what you already know. Nothing is saved until you create it.`
          : `${label} has no plan yet. The study app sets a course up from its pages; start from there, or start empty below and add what the course needs as you learn it.`}
      </p>
      <HarnessSetupLink courseCode={course.code} className="justify-self-start" />
      {aiAdv && <Steps steps={[
        {
          title: 'Copy the prompt', done: copied,
          body: (
            <div className="grid justify-items-start gap-2.5">
              <ul className="grid w-full gap-0.5 rounded-control border border-rule px-3 py-2 text-caption text-muted" data-setup-receipt aria-label="What the prompt asks for">
                {[
                  'Asks for every page it has not seen: the examination page, each assignment, the schedule, the re-exam rules.',
                  'Every deadline and every later chance (re-submissions, re-exams), each quoted from the page.',
                  'Checks what you already know with a few quick questions, and sizes the hours to you.',
                  'Answers with one JSON for this app, parts and links included.',
                ].map((l, i) => <li key={i} className="flex gap-2"><span aria-hidden="true" className="text-ok">✓</span>{l}</li>)}
              </ul>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} onClick={copy} id="passport-copy-prompt">{copied ? 'Copied. Copy again' : 'Copy the prompt'}</Button>
                <button type="button" className="text-caption text-muted underline underline-offset-2 hover:text-ink cursor-pointer" aria-expanded={raw} onClick={() => setRaw(!raw)} data-setup-raw-toggle>{raw ? 'Hide the text' : 'Show the text'}</button>
              </div>
              {raw && <pre className="max-h-48 w-full overflow-auto whitespace-pre-wrap rounded-control bg-sunk p-2 text-caption text-muted" data-setup-raw>{prompt}</pre>}
            </div>
          ),
        },
        {
          title: 'Ask your AI',
          body: <p className="text-caption text-muted">Paste it into a chat that has the course’s material (Canvas pages, the examination page, PDFs). It asks about what it has not seen; answer, and it ends with one JSON.</p>,
        },
        {
          title: 'Paste its answer', done: !!preview,
          body: (
            <div className="grid gap-2.5">
              <Textarea rows={4} value={paste} placeholder="Paste the whole answer here (words around it are fine)"
                onChange={(e) => { setPaste(e.target.value); setPreview(null); setErrors([]); }}
                onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t) setTimeout(() => check(t), 0); }}
                aria-label="Your AI’s answer" id="passport-paste" />
              {errors.length > 0 && (
                <div className="grid gap-1 text-small" role="alert" id="passport-errors">
                  <p className="font-medium text-over">Not created. Ask your AI to fix exactly these:</p>
                  <ul className="list-disc pl-5 text-muted">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                </div>
              )}
              {preview && <IngestPreview passport={preview.passport} view={preview.view} />}
              {preview && preview.notes.length > 0 && <AiAnswerNotes courseId={cid} kept={[]} notes={preview.notes} idPrefix="passport-setup" onTaken={() => {}} />}
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={() => create(true)} busy={busy} disabled={!preview || checking} id="passport-create">
                  {preview ? `Create the passport: ${preview.passport.children.length} requirement${preview.passport.children.length === 1 ? '' : 's'}` : 'Create the passport'}
                </Button>
                <Button variant="quiet" onClick={() => check()} busy={checking} disabled={!paste.trim() || checking} id="passport-check">Check</Button>
              </div>
            </div>
          ),
        },
      ]} />}

      <div className="grid gap-2 border-t border-rule pt-4">
        {!hasLink && (
          <label className="flex items-start gap-2 text-small text-ink">
            <input type="checkbox" checked={enrolled} onChange={(e) => setEnrolled(e.target.checked)} className="sf-check mt-0.5" />
            <span>I am admitted to this course <span className="text-muted">(without a timetable link, a pass counts once you say so)</span></span>
          </label>
        )}
        <p className="text-small text-muted">
          No material at hand?{' '}
          <button type="button" onClick={() => create(false)} disabled={busy} className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer disabled:opacity-50" id="passport-start-empty">Start an empty passport</button>
          {' '}and add the exam, assignments and anything else by hand.
        </p>
      </div>
    </div>
  );
}

/* WHAT WOULD BE CREATED: the tree the server would make, as the passport will show it. Requirements as lines with their
   kind, date (or session), hours and links; their parts under them, indented, so a 30-part answer reads as a plan and not
   as a flat wall (the old preview listed every depth as siblings, "Exam · Exam"). */
function IngestPreview({ passport, view }: { passport: PNode; view: PView }) {
  const rows = useMemo(() => roadmapRows(passport, view).slice(1), [passport, view]);
  const names = useMemo(() => namesOf(passport), [passport]);
  const now = Date.now();
  const reqs = rows.filter((r) => r.depth === 1);
  const parts = rows.filter((r) => r.depth > 1 && r.role === 'task');
  const links = rows.reduce((a, r) => { const n = findNode(passport, r.id); return a + ((n && n.links && n.links.length) ? 1 : 0); }, 0);
  const sessions = rows.filter((r) => { const n = findNode(passport, r.id); return !!(n && n.session && n.session.startMs); }).length;
  const summary = [
    `${reqs.length} requirement${reqs.length === 1 ? '' : 's'}`,
    parts.length ? `${parts.length} part${parts.length === 1 ? '' : 's'}` : '',
    view.hours > 0 ? `${fmtHours(view.hours)} estimated` : '',
    sessions ? `${sessions} fixed session${sessions === 1 ? '' : 's'}` : '',
    links ? `${links} item${links === 1 ? '' : 's'} with links` : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" id="passport-preview">
      <p className="text-small text-ink"><span className="font-semibold">This is what would be created.</span> <span className="text-muted">{summary}</span></p>
      <ul className="grid gap-0.5">
        {rows.map((r) => {
          const n = findNode(passport, r.id);
          const f = n ? partFacts(n, names, null, now) : null;
          const req = r.depth === 1;
          const when = r.due ? r.due.label : f && f.session ? f.session : null;
          const kindWord = req && r.name.toLowerCase() !== kindLabel(r.kind).toLowerCase() ? kindLabel(r.kind) : (!req && r.kind !== 'part' && !r.refined ? kindLabel(r.kind) : '');
          return (
            <li key={r.id} data-preview-row={r.id} data-depth={r.depth} className={`flex items-baseline justify-between gap-3 text-small ${req ? 'pt-2 first:pt-0' : ''}`} style={{ paddingLeft: (r.depth - 1) * 16 }}>
              <span className={`min-w-0 ${req ? 'font-semibold text-ink' : r.refined ? 'font-medium text-ink' : 'text-ink'}`}>
                {r.name}
                {(kindWord || !r.required || r.detail) && <span className="font-normal text-muted">{r.detail ? ` · ${r.detail}` : ''}{kindWord ? ` · ${kindWord.toLowerCase()}` : ''}{!r.required ? ' · optional' : ''}</span>}
                {f && f.links.length > 0 && <span className="font-normal text-muted"> · {f.links.length} link{f.links.length === 1 ? '' : 's'}</span>}
              </span>
              <span className="shrink-0 tabular text-caption text-muted">{[when, r.hours > 0 && !(r.refined && !req) ? fmtHours(r.hours) : ''].filter(Boolean).join(' · ')}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ── The roadmap ─────────────────────────────────────────────────────────── */

const TAB_OF: Record<string, 'date' | 'result' | 'ai' | 'add' | 'details'> = { due: 'date', result: 'result', ai: 'ai', add: 'add', step: 'details', type: 'details', place: 'details', remove: 'details' };
type Tool = { id: string; kind: 'date' | 'result' | 'ai' | 'add' | 'details' | 'estimate'; tab?: EditTab };

/** Parts a failed sitting left to revise, under a requirement (ReviseList's input). */
function revisePartsOf(node: PNode) {
  const parts: { id: string; name: string; hours: number }[] = [];
  const walk = (x: PNode) => x.children.forEach((c) => { if (c.children.length) walk(c); else if (c.revise && c.state === 'done') parts.push({ id: c.id, name: c.name, hours: c.estimate ? c.estimate.hours : 0 }); });
  walk(node);
  return parts;
}

function Roadmap({ course, label, passport, view, clashes, lectures, busy, run, focusNodeId, focusTab, reload }: {
  course: Course; label: string; passport: PNode; view: PView; clashes: Clash[]; lectures: Lecture[]; busy: boolean;
  run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>; focusNodeId?: string; focusTab?: EditTab;
  reload: () => void;
}) {
  const rows = useMemo(() => roadmapRows(passport, view), [passport, view]);
  const aiAdv = useAiAdvanced();
  const cid = course.code.toUpperCase();
  /* A tick shows at once and never waits for another write (2026-09-29: the second of two quick ticks landed on a
     button disabled by the first one's write, so it was never sent). The same ticks as Work and Focus (useTicks). */
  const ticks = useTicks(cid, reload, view);
  const [showHistory, setShowHistory] = useState(false);
  const reqRows = useMemo(() => rows.filter((r) => r.depth === 1), [rows]);
  /* a requirement and what is under it; which requirement every item belongs to */
  const { descOf, reqOf } = useMemo(() => {
    const d: Record<string, Row[]> = {}; const o: Record<string, string> = {};
    let cur: Row | null = null;
    rows.forEach((r) => {
      if (r.depth === 1) { cur = r; d[r.id] = []; o[r.id] = r.id; } else if (r.depth > 1 && cur) { d[cur.id].push(r); o[r.id] = cur.id; }
    });
    return { descOf: d, reqOf: o };
  }, [rows]);
  const doneOf = (r: Row) => (ticks.pending[r.id] !== undefined ? ticks.pending[r.id] : r.state === 'done');
  const partsOf = (req: Row) => { const leaves = (descOf[req.id] || []).filter((x) => x.role === 'task'); return leaves.length ? { done: leaves.filter(doneOf).length, total: leaves.length } : null; };

  /* WHICH REQUIREMENTS ARE OPEN. Every requirement starts as its one line; only the one asked about (a tap on it in
     Courses, Work or Focus) opens (Q125, 2026-10-15, the student: "there is way too much clutter, why are the
     assignments unminimised ... it takes too much space": Prestanda's sheet opened on its exam's eleven study parts,
     because the first requirement that still needed something opened by itself and what was open last time came back
     on this device. 2026-09-28 already: "things don't start out minimised, it can be overwhelming"). What is opened
     stays open while the sheet is; on a phone one at a time. */
  const narrow = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
  const [openReq, setOpenReq] = useState<Record<string, boolean>>(() => {
    const target = focusNodeId ? reqOf[focusNodeId] : null;
    return target ? { [target]: true } : {};
  });
  const putOpen = (next: Record<string, boolean>) => setOpenReq(next);
  const toggleReq = (id: string) => putOpen(narrow() ? { [id]: !openReq[id] } : { ...openReq, [id]: !openReq[id] });
  const anyOpen = reqRows.some((r) => openReq[r.id]);
  // a requirement just broken down (by hand or by the AI) opens, so its new parts are seen
  const wasRefined = React.useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(reqRows.filter((r) => r.refined).map((r) => r.id));
    const before = wasRefined.current;
    wasRefined.current = now;
    if (!before) return;
    const fresh = [...now].filter((id) => !before.has(id));
    if (fresh.length) putOpen(narrow() ? { [fresh[0]]: true } : { ...openReq, ...Object.fromEntries(fresh.map((id) => [id, true])) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  /* what each item says (Q99): its session, its links, what to do, its order; a step with a task of its own (its
     requirement's task is another) says so */
  const factNames = useMemo(() => namesOf(passport), [passport]);
  const reqTaskOf = useMemo(() => {
    const out: Record<string, string | null> = {};
    (passport.children || []).forEach((req) => { const walk = (x: PNode) => { out[x.id] = req.linkedTaskId || null; (x.children || []).forEach(walk); }; walk(req); });
    return out;
  }, [passport]);
  const factsNow = Date.now();
  const [reqFor, setReqFor] = useState<ReqRowView | null>(null);
  // the one inline tool that is open (a date, a result, hours, a part to add, the AI, the details of an item)
  const [tool, setTool] = useState<Tool | null>(() => (focusNodeId && focusTab && TAB_OF[focusTab] ? { id: focusNodeId, kind: TAB_OF[focusTab], tab: focusTab } : null));
  const [openPart, setOpenPart] = useState<Record<string, boolean>>({});
  // a requirement that is passed or handed in keeps its finished parts out of sight until asked (design round 6)
  const [showDone, setShowDone] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!focusNodeId) return;
    const el = document.querySelector(`[data-node="${focusNodeId}"]`);
    if (el && (el as HTMLElement).scrollIntoView) (el as HTMLElement).scrollIntoView({ block: 'center' });
  }, [focusNodeId]);
  const course0 = rows[0];
  const requiredReqs = reqRows.filter((r) => r.required);
  const complete = view.state === 'done';
  const scopes = useMemo(() => [{ id: 'course', label: 'The whole course', node: passport }, ...reqRows.map((r) => ({ id: r.id, label: r.name, node: findNode(passport, r.id)! })).filter((s) => s.node)], [passport, reqRows]);

  const openTool = (t: Tool) => { setTool(t); const q = reqOf[t.id]; if (q && !openReq[q]) putOpen(narrow() ? { [q]: true } : { ...openReq, [q]: true }); };

  /* the editor an item's tool asks for, drawn right under the item it is about */
  const toolFor = (r: Row) => {
    if (!tool || tool.id !== r.id || tool.kind === 'ai') return null;
    const close = () => setTool(null);
    const node = findNode(passport, r.id);
    if (!node) return null;
    if (tool.kind === 'estimate') return <EstimateEditor row={r} current={node.estimate ? node.estimate.hours : r.hours} busy={busy} run={run} onDone={close} />;
    if (tool.kind === 'add') return <AddPartRow parentId={r.id} busy={busy} run={run} onAdded={close} />;
    const only: EditTab[] = tool.kind === 'date' ? ['due'] : tool.kind === 'result' ? ['result'] : ['step', 'type', 'place', 'remove'];
    return <RowEditor key={r.id + '|' + tool.kind + '|' + (tool.tab || '')} row={r} rows={rows} node={node} course={course} label={label} lectures={lectures} busy={busy} run={run} onDone={close} reload={reload} only={only} stack={tool.kind === 'details'} initialTab={tool.tab} />;
  };

  const attemptsOf = (r: Row) => (r.role === 'attempt' ? () => setReqFor(toRowView({ id: cid + ':' + r.id, nodeId: r.id, name: r.name, kind: r.kind, required: true, stage: '', dueMs: null, taskId: r.linkedTaskId || null, progress: { fraction: 0, doneMin: 0, needMin: 0, studiedMin: 0, parts: null, units: null }, verdict: '', readyFraction: null, readyOnMs: null, plannedMin: 0, attempts: attemptsOfNode(findNode(passport, r.id) as any) } as any)) : undefined);

  /* the ⋯ of an item: the rare things, in the words of what they do */
  const menuFor = (r: Row, level: 'req' | 'section' | 'part') => (
    <Menu label={`More for ${r.name}`} items={[
      level === 'req' && !r.linkedTaskId && r.state !== 'done' && { label: 'Plan it in Work', data: { plan: r.id }, onClick: () => run('passport_plan_node', { nodeId: r.id }, `${r.name} is in Work.`) },
      r.unbrokenHours > 0.05 && { label: 'These parts are everything', data: { 'complete-breakdown': r.id }, onClick: () => run('passport_edit_node', { nodeId: r.id, fields: { breakdownComplete: true } }, `${r.name}: its parts are all of it.`) },
      level === 'part' && { label: 'Change the hours', data: { 'edit-hours': r.id }, onClick: () => openTool({ id: r.id, kind: 'estimate' }) },
      level === 'section' && { label: 'Add a part here', data: { 'add-here': r.id }, onClick: () => openTool({ id: r.id, kind: 'add' }) },
      { label: r.role === 'attempt' ? 'Date' : 'Due date', onClick: () => openTool({ id: r.id, kind: 'date', tab: 'due' }) },
      level === 'req' && aiAdv && { label: 'Update with AI', onClick: () => openTool({ id: r.id, kind: 'ai' }) },
      { label: 'Details…', data: { details: r.id }, onClick: () => openTool({ id: r.id, kind: 'details' }), divider: true },
      { label: 'Remove', danger: true, onClick: () => openTool({ id: r.id, kind: 'details', tab: 'remove' }) },
    ]} />
  );

  /* a requirement's open body: its date and hours as controls, its parts flat under their sections, the one add line */
  const body = (req: Row) => {
    const desc = descOf[req.id] || [];
    const node = findNode(passport, req.id)!;
    const revise = revisePartsOf(node);
    const cstack: { rel: number; name: string }[] = [];
    const items: React.ReactNode[] = [];
    const settledReq = req.state === 'done' || req.nextStep === 'passed';
    const hideDone = settledReq && !showDone[req.id];
    let hiddenDone = 0;
    desc.forEach((r, idx) => {
      const rel = r.depth - req.depth;
      while (cstack.length && cstack[cstack.length - 1].rel >= rel) cstack.pop();
      const pn = findNode(passport, r.id);
      const f = pn ? partFacts(pn, factNames, reqTaskOf[r.id] || null, factsNow) : null;
      const facts = f && hasPartFacts(f) ? <PartFacts facts={f} idPrefix={`pp-f-${r.id}`} indent={r.role === 'task' ? 30 : 0} onSplitTwin={(taskId) => run('passport_split_twin', { nodeId: r.id, taskId }, `“${((pn!.twins || []).find((x) => x.taskId === taskId) || { title: 'That task' }).title}” is its own work again.`)} /> : null;
      if (r.role === 'container' || (r.refined && r.role !== 'task')) {
        cstack.push({ rel, name: r.name });
        let end = idx + 1;
        while (end < desc.length && desc[end].depth > r.depth) end++;
        const leaves = desc.slice(idx + 1, end).filter((x) => x.role === 'task');
        const dn = leaves.filter(doneOf).length;
        if (hideDone && leaves.length > 0 && dn === leaves.length) return;
        const path = cstack.map((c) => c.name).join(' · ');
        items.push(
          <li key={r.id} data-node={r.id} data-role="container" className="pt-3">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-caption font-semibold text-muted" title={path}>{path}</p>
              {leaves.length > 0 && <span className="tabular shrink-0 text-caption text-muted">{dn}/{leaves.length} · {fmtHours(r.hours)}</span>}
              {menuFor(r, 'section')}
            </div>
            {facts}{toolFor(r)}
          </li>,
        );
        return;
      }
      const done = doneOf(r);
      if (hideDone && done) { hiddenDone++; return; }
      const full = !!openPart[r.id];
      items.push(
        <li key={r.id} data-node={r.id} data-role={r.role} className="border-l-2 border-rule pl-3">
          <div className="flex items-start gap-2 py-1">
            <button type="button" aria-pressed={done} aria-label={done ? `Mark ${r.name} not done` : `Mark ${r.name} done`}
              onClick={() => ticks.tick(r.id, !done, done ? `${r.name}: not done.` : `${r.name}: done.`)}
              className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-chip border cursor-pointer ${done ? 'border-ok bg-ok text-on-ink' : 'border-rule'}`}>
              {done && <Check className="h-3.5 w-3.5" />}
            </button>
            <button type="button" aria-expanded={full} onClick={() => setOpenPart({ ...openPart, [r.id]: !full })} className="grid min-w-0 flex-1 cursor-pointer gap-0.5 text-left">
              <span className={`${full ? '' : 'truncate'} text-small ${done ? 'text-muted line-through' : 'text-ink'}`}>
                {r.name}{!r.required && <span className="text-muted"> · optional</span>}
              </span>
              {r.due && <span className="truncate text-caption text-muted">{r.due.label}</span>}
            </button>
            {r.hours > 0 && (
              <button type="button" onClick={() => openTool({ id: r.id, kind: 'estimate' })} aria-label={`Hours for ${r.name}: ${fmtHours(r.hours)}. Change`} data-hours-pill={r.id}
                className="tabular mt-0.5 shrink-0 cursor-pointer rounded-full border border-rule px-2 py-0.5 text-caption text-muted hover:bg-sunk hover:text-ink">{fmtHours(r.hours)}</button>
            )}
            {menuFor(r, 'part')}
          </div>
          {facts}{toolFor(r)}
        </li>,
      );
    });
    const grew = req.unbrokenHours <= 0.05 && req.scopeGrewBy !== null && req.scopeGrewBy > 0.05 ? `Its scope grew by ${fmtHours(req.scopeGrewBy)} when it was broken down.` : null;
    const reqFacts = (() => { const f = partFacts(node, factNames, reqTaskOf[req.id] || null, factsNow); return f && (hasPartFacts(f) || grew) ? <PartFacts about aboutNote={grew} facts={f} idPrefix={`pp-f-${req.id}`} indent={0} onSplitTwin={(taskId) => run('passport_split_twin', { nodeId: req.id, taskId }, `“${((node.twins || []).find((x) => x.taskId === taskId) || { title: 'That task' }).title}” is its own work again.`)} /> : null; })();
    const aiHere = tool && tool.kind === 'ai' && reqOf[tool.id] === req.id ? findNode(passport, tool.id) : null;
    return (
      <div className="grid gap-2 pb-4 pl-7" data-editor-open={req.id}>
        <div className="flex flex-wrap items-center gap-2">
          <FactPill icon={DateIcon} onClick={() => openTool({ id: req.id, kind: 'date', tab: 'due' })} active={!!tool && tool.id === req.id && tool.kind === 'date'} data-date-pill={req.id}>{req.due ? req.due.label : 'Add a date'}</FactPill>
          {req.refined || req.role === 'task'
            ? <FactPill icon={HoursIcon} data-hours-total={req.id}>{fmtHours(req.hours)}</FactPill>
            : <FactPill icon={HoursIcon} onClick={() => openTool({ id: req.id, kind: 'estimate' })} active={!!tool && tool.id === req.id && tool.kind === 'estimate'} data-hours-pill={req.id}>{req.hours > 0 ? fmtHours(req.hours) : 'Add hours'}</FactPill>}
        </div>
        {toolFor(req)}
        {reqFacts}
        {revise.length > 0 && <ReviseList parts={revise} busy={busy} onRevised={(pid) => run('passport_edit_node', { nodeId: pid, fields: { revise: false } }, 'Revised.')} />}
        {settledReq && (hiddenDone > 0 || showDone[req.id]) && (
          <button type="button" aria-expanded={!!showDone[req.id]} data-show-done={req.id} onClick={() => setShowDone({ ...showDone, [req.id]: !showDone[req.id] })}
            className="inline-flex items-center gap-1 justify-self-start text-caption font-medium text-muted hover:text-ink cursor-pointer">
            {showDone[req.id] ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}{showDone[req.id] ? 'Hide the finished parts' : `Show ${hiddenDone} finished part${hiddenDone === 1 ? '' : 's'}`}
          </button>
        )}
        {items.length > 0 && <ul className="grid grid-cols-[minmax(0,1fr)]">{items}</ul>}
        <AddPartRow parentId={req.id} busy={busy} run={run} onAi={aiPolicyOf(passport) === 'off' || !aiAdv ? undefined : () => setTool(aiHere ? null : { id: req.id, kind: 'ai' })} aiOpen={!!aiHere} />
        {aiHere && <div className="rounded-control border border-rule p-3"><AiUpdatePanel courseId={cid} node={aiHere} courseLabel={label} onChanged={() => { reload(); setTool(null); }} startOpen id={`ai-update-${req.id}`} /></div>}
      </div>
    );
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4" id="passport-roadmap">
      <div className="grid gap-2.5">
        <ContractBar reqs={requiredReqs} hoursLeft={Math.max(0, view.hours - view.doneHours)} complete={complete} pending={ticks.pending} />
        {!passport.enrollment && (
          <p className="text-small text-muted">Not marked as admitted: a pass here counts once you are. <button type="button" className="font-semibold text-ink underline cursor-pointer" onClick={() => run('passport_edit_node', { nodeId: passport.id, fields: { enrolled: true } }, 'Marked as admitted.')}>I am admitted</button></p>
        )}
        {course0 && course0.missingSteps.length > 0 && <p className="text-small text-muted">Marked passed, but still missing: {course0.missingSteps.map((s) => STEP_LABELS[s] || s).join(', ')}.</p>}
      </div>

      {(passport.unknowns || []).length > 0 && (
        <div className="grid gap-1.5 border-l-2 border-attention pl-4" id="passport-unknowns">
          <p className="text-small font-semibold text-ink">Still unknown ({(passport.unknowns || []).length})</p>
          <ul className="grid gap-1">
            {(passport.unknowns || []).map((u, i) => (
              <li key={i} className="flex items-start justify-between gap-3 text-small" data-unknown={i}>
                <span className="text-ink">{u.item ? <span className="font-medium">{u.item}: </span> : null}{u.question}</span>
                <button type="button" className="shrink-0 text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer" disabled={busy}
                  onClick={() => run('passport_edit_node', { nodeId: passport.id, fields: { unknowns: (passport.unknowns || []).filter((_, j) => j !== i) } }, 'Crossed off.')}>Sorted</button>
              </li>
            ))}
          </ul>
          <p className="text-caption text-muted">Add what you find out on the item itself (its date, or a part), then cross it off here.</p>
        </div>
      )}

      {aiPolicyOf(passport) === 'off' ? (
        <p className="text-small text-muted" data-ai-off>This course does not allow AI tools: change the list by hand below.</p>
      ) : (
        <AiUpdatePanel courseId={cid} node={passport} courseLabel={label} onChanged={reload} scopes={scopes} id="passport-ai-update" label="Update the passport with AI" />
      )}

      {clashes.map((c, i) => {
        const mine = c.a.courseId === passport.id ? c.a : c.b;
        const other = mine === c.a ? c.b : c.a;
        // every exam named with its course: "Written exam" alone does not say whose it is
        const mineName = `${passport.name || mine.courseId}: ${mine.name}`;
        const otherName = `${other.courseId}: ${other.name}`;
        return (
          <div key={i} className="grid gap-2 border-l-2 border-attention pl-4" role="alert" data-clash>
            <p className="flex items-center gap-2 text-small font-semibold text-ink"><AlertTriangle className="h-4 w-4" />
              {c.certain ? 'Two exams at the same time' : 'Two exams on the same day'}</p>
            <p className="text-small text-muted">
              {mineName} ({fmtDayTime(mine.start)}) {c.certain ? 'overlaps' : 'is on the same day as'} {otherName} ({fmtDayTime(other.start)}).
              {c.certain ? ' You can sit only one. The other moves to its resit: the same work, spread over more time.' : ' One of them has no end time yet, so the app cannot tell whether they overlap. If they do, choose one; if not, nothing to do.'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => run('passport_record_step', { courseId: other.courseId, nodeId: other.nodeId, step: 'deferred', attempt: other.attempt }, `${otherName} moves to its resit.`)}>Sit {mineName}</Button>
              <Button size="sm" onClick={() => run('passport_record_step', { nodeId: mine.nodeId, step: 'deferred', attempt: mine.attempt }, `${mineName} moves to its resit.`)}>Sit {otherName}; take the resit of {mine.name}</Button>
            </div>
          </div>
        );
      })}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-small font-semibold text-ink">What it takes</p>
        <div className="flex gap-1">
          {reqRows.length > 1 && (
            <Button size="sm" variant="quiet" className="max-md:hidden" onClick={() => putOpen(anyOpen ? {} : Object.fromEntries(reqRows.map((r) => [r.id, true])))} data-fold-all>
              {anyOpen ? 'Fold all' : 'Unfold all'}
            </Button>
          )}
          <Button size="sm" variant="quiet" icon={<History className="h-3.5 w-3.5" />} onClick={() => setShowHistory(!showHistory)} aria-expanded={showHistory} id="passport-history-btn">History</Button>
        </div>
      </div>
      {reqFor && <RequirementSheet row={reqFor} onClose={() => { setReqFor(null); reload(); }} onChanged={() => reload()} />}
      {showHistory && <HistoryPanel cid={cid} version={passport} busy={busy} run={run} onClose={() => setShowHistory(false)} />}

      <ul className="grid grid-cols-[minmax(0,1fr)] divide-y divide-rule border-y border-rule" id="passport-rows">
        {reqRows.map((r) => (
          <li key={r.id} data-node={r.id} data-role={r.role}>
            <ReqHeader row={r} open={!!openReq[r.id]} onToggle={() => toggleReq(r.id)} busy={busy} run={run} done={doneOf(r)} parts={partsOf(r)}
              tick={r.role === 'task' ? () => ticks.tick(r.id, !doneOf(r), doneOf(r) ? `${r.name}: not done.` : `${r.name}: done.`) : undefined}
              onAttempts={attemptsOf(r)} onDate={() => openTool({ id: r.id, kind: 'date', tab: 'due' })} menu={menuFor(r, 'req')} />
            {openReq[r.id] && body(r)}
          </li>
        ))}
      </ul>

      <AddChild parentId={passport.id} parentLabel={label} busy={busy} run={run} topLevel />
    </div>
  );
}

/* After a missed deadline: the note to the teacher, drafted, to copy or open in the mail app. Nothing is sent. */
function MissedNote({ row, course }: { row: Row; course: Course }) {
  const toast = useToast();
  const mail = missedEmail({ item: row.name, kind: row.kind, courseCode: course.code, courseName: course.name, dueMs: row.missed ? row.missed.dueMs : null });
  const [body, setBody] = useState(mail.body);
  const copy = async () => {
    try { await navigator.clipboard.writeText(`${mail.subject}\n\n${body}`); toast('Copied. Paste it into an email to your teacher.'); }
    catch { toast('Could not copy; select the text and copy it by hand.', { tone: 'warn' }); }
  };
  return (
    <div className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" data-missed-note>
      <p className="text-small font-semibold text-ink">Ask your teacher</p>
      <p className="text-caption text-muted">Subject: {mail.subject}</p>
      <Textarea rows={7} value={body} onChange={(e) => setBody(e.target.value)} aria-label="The note to your teacher" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={copy}>Copy</Button>
        <a className="inline-flex items-center rounded-control border border-rule px-3 py-1.5 text-small font-semibold text-ink hover:bg-sunk" target="_blank" rel="noreferrer"
          href={`mailto:?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(body)}`}>Open in email</a>
      </div>
    </div>
  );
}

export type EditTab = 'add' | 'due' | 'ai' | 'result' | 'step' | 'type' | 'place' | 'remove';

const findNode = (n: PNode, id: string): PNode | null => (n.id === id ? n : n.children.reduce<PNode | null>((a, c) => a || findNode(c, id), null));

/** A stored moment as a datetime-local value, in the student's own time zone (not UTC: toISOString shifts it). */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function RowEditor({ row, rows, node, course, label, lectures, busy, run, onDone, initialTab, reload, only, stack }: {
  row: Row; rows: Row[]; node: PNode; course: Course; label: string; lectures: Lecture[]; busy: boolean;
  run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>; onDone: () => void; initialTab?: EditTab;
  reload: () => void;
  /** The tools this editor offers (the date, the result, or the rare details); the tab bar shows only when there are several. */
  only?: EditTab[];
  /** Details as ONE small form (name, move, type, how it counts, remove), no tabs. */
  stack?: boolean;
}) {
  const allTabs: { value: EditTab; label: string }[] = [
    { value: 'due', label: row.role === 'attempt' ? 'Date' : 'Due' },
    ...(row.role === 'attempt' ? [{ value: 'result' as EditTab, label: 'Result' }] : []),
    { value: 'step', label: 'What it is' },
    { value: 'type', label: 'Type' },
    { value: 'place', label: 'Name & place' },
    { value: 'remove', label: 'Remove' },
  ];
  const tabs = only ? allTabs.filter((t) => only.includes(t.value)) : allTabs;
  const [tab, setTab] = useState<EditTab>(initialTab && tabs.some((t) => t.value === initialTab) ? initialTab : (row.awaitingDate && tabs.some((t) => t.value === 'due') ? 'due' : tabs[0].value));
  /* THE DATE FIELD SHOWS THE DATE (2026-09-27, the student: "it has a date but when you click it, it deletes it, and a
     date I add does not persist"). The field was seeded with '' whatever was stored, one state served both tabs, and
     saving closed the editor, so reopening showed an empty field again. Now the field opens with the stored date (local
     time), follows the server's value after a save unless the student is typing, and the editor stays open saying
     it was saved. Removing the date is its own labelled action (undoable from the toast). */
  const storedMs = row.due ? row.due.ms : null;
  const [custom, setCustom] = useState(() => (storedMs ? toLocalInput(storedMs) : ''));
  const [typing, setTyping] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => { if (!typing) setCustom(storedMs ? toLocalInput(storedMs) : ''); }, [storedMs, typing]);
  const options = useMemo(() => dueOptions(Date.now(), lectures, [course.code, course.alias || '', course.name]), [lectures, course]);

  const setDue = (fields: Record<string, unknown>, said: string) =>
    run('passport_edit_node', { nodeId: row.id, fields }, said).then((ok) => {
      setTyping(false);
      setSaved(ok ? said : null);
      return ok;
    });
  const unchanged = !!custom && storedMs !== null && toLocalInput(storedMs) === custom;

  if (stack) {
    return (
      <div className="mb-3 ml-2 grid gap-4 border-l-2 border-rule py-1 pl-4" data-editor={row.id} data-details={row.id}>
        <PlaceRow row={row} rows={rows} node={node} busy={busy} run={run} onDone={onDone} />
        <Field label="Type" htmlFor={`kind-${row.id}`} hint="An exam is signed up for and sat, an assignment handed in, a seminar attended, a part just done.">
          <Select id={`kind-${row.id}`} value={row.kind} disabled={busy} data-kind-choices
            onChange={(e) => { const k = e.target.value; if (k !== row.kind) run('passport_edit_node', { nodeId: row.id, fields: { kind: k } }, `${row.name} is now ${kindLabel(k).toLowerCase()}.`).then((ok) => { if (ok) onDone(); }); }}>
            {!ADDABLE_KINDS.includes(row.kind) && <option value={row.kind}>{kindLabel(row.kind)}</option>}
            {ADDABLE_KINDS.map((k) => <option key={k} value={k}>{kindLabel(k)}</option>)}
          </Select>
        </Field>
        <details className="group" data-how-it-counts>
          <summary className="cursor-pointer text-small font-medium text-ink">How it counts <span className="font-normal text-muted">· rank, what it does, its tick, at least how many parts</span></summary>
          <div className="pt-3"><StepEditor row={row} node={node} busy={busy} run={run} /></div>
        </details>
        <div className="border-t border-rule pt-3"><RemoveRow row={row} courseId={course.code.toUpperCase()} busy={busy} run={run} onDone={onDone} /></div>
      </div>
    );
  }

  return (
    <div className="mb-3 ml-2 grid gap-3 border-l-2 border-rule py-1 pl-4" data-editor={row.id}>
      {tabs.length > 1 && <div role="tablist" aria-label="What to change" className="flex flex-wrap gap-x-4 gap-y-1">
        {tabs.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} onClick={() => setTab(t.value)}
            className={`text-small font-medium underline-offset-4 cursor-pointer ${tab === t.value ? 'text-ink underline decoration-2' : 'text-muted hover:text-ink'}`}>{t.label}</button>
        ))}
      </div>}

      {tab === 'due' && row.role !== 'attempt' && (
        <div className="grid gap-2">
          <p className="text-small text-muted">When should “{row.name}” be done?{row.due ? <> Now: <span className="font-medium text-ink" data-due-now>{row.due.label}</span>.</> : ' No date yet.'}</p>
          <div className="flex flex-wrap gap-1.5">
            {options.map((o) => (
              <Button key={o.key} size="sm" disabled={busy} onClick={() => setDue({ dueBy: o.dueBy, dueAnchor: o.anchor }, `${row.name}: ${o.anchor.label.toLowerCase()}.`)}>{o.label}</Button>
            ))}
            {options.length === 0 && <p className="text-caption text-muted">No upcoming lectures of this course in the timetable; pick a date.</p>}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={row.due ? 'Change the date' : 'Or a date'} htmlFor={`due-${row.id}`}><Input id={`due-${row.id}`} type="datetime-local" value={custom} onChange={(e) => { setTyping(true); setSaved(null); setCustom(e.target.value); }} /></Field>
            <Button size="sm" variant="primary" disabled={!custom || busy || unchanged} onClick={() => setDue({ dueBy: new Date(custom).getTime(), dueAnchor: { kind: 'date', label: 'Due ' + fmtDayTime(new Date(custom).getTime()) } }, `${row.name}: due ${fmtDayTime(new Date(custom).getTime())}.`)}>Save date</Button>
            {saved && <span className="text-caption font-medium text-ok" role="status" data-due-saved>Saved ✓</span>}
          </div>
          {row.due && (
            <p className="text-caption text-muted">No fixed date after all?{' '}
              <button type="button" disabled={busy} className="font-medium text-over underline-offset-2 hover:underline cursor-pointer disabled:opacity-50" data-due-remove
                onClick={() => setDue({ dueBy: null, dueAnchor: null }, `${row.name}: no due date (planned as soon as there is room).`)}>Remove the date</button></p>
          )}
        </div>
      )}

      {tab === 'due' && row.role === 'attempt' && (
        <div className="grid gap-2">
          <p className="text-small text-muted">{row.awaitingDate
            ? (row.missed ? `You missed it${row.missed.dueMs ? ` (${fmtDayTime(row.missed.dueMs)})` : ''}. When is the next chance? Until it has a date, its work waits instead of being planned against the wrong day.`
              : 'The resit needs its date. Until it has one, its work is not planned against the wrong day.')
            : `When is attempt ${row.attemptN}?`}</p>
          {row.missed && <MissedNote row={row} course={course} />}
          <div className="flex flex-wrap items-end gap-2">
            <Field label={row.kind === 'exam' ? 'Starts' : row.missed ? 'Next chance, due' : 'Due'} htmlFor={`att-${row.id}`}><Input id={`att-${row.id}`} type="datetime-local" value={custom} onChange={(e) => { setTyping(true); setSaved(null); setCustom(e.target.value); }} /></Field>
            <Button size="sm" variant="primary" disabled={!custom || busy || unchanged} onClick={() => setDue({ attemptDate: new Date(custom).getTime() }, `${row.name}: ${fmtDayTime(new Date(custom).getTime())}.`)}>Save date</Button>
            {saved && <span className="text-caption font-medium text-ok" role="status" data-due-saved>Saved ✓</span>}
          </div>
        </div>
      )}

      {tab === 'place' && <PlaceRow row={row} rows={rows} node={node} busy={busy} run={run} onDone={onDone} />}

      {tab === 'result' && (
        <div className="grid gap-2">
          <p className="text-small text-muted">Attempt {row.attemptN}. Saying it is passed fills in the steps before it.</p>
          <div className="flex flex-wrap gap-1.5">
            {(['passed', 'komplettering', 'failed', row.kind === 'exam' ? 'deferred' : null, 'missed'].filter(Boolean) as ('passed' | 'komplettering' | 'failed' | 'deferred' | 'missed')[]).map((s) => (
              <Button key={s} size="sm" disabled={busy} onClick={() => run('passport_record_step', { nodeId: row.id, step: s, attempt: row.attemptN }, `${row.name}: ${STEP_LABELS[s].toLowerCase()}.`).then((ok) => { if (ok) onDone(); })}>{STEP_LABELS[s]}</Button>
            ))}
          </div>
          <p className="text-caption text-muted">“Did not pass”, “Taking the resit instead” and “Missed it” open the next chance. None is a warning: it is the next step.</p>
        </div>
      )}

      {tab === 'type' && (
        <div className="grid gap-2">
          <p className="text-small text-muted">What “{row.name}” really is decides how it behaves: an exam is signed up for and sat, an assignment handed in, a seminar attended, a part just done.</p>
          <div className="flex flex-wrap gap-1.5" data-kind-choices>
            {ADDABLE_KINDS.map((k) => (
              <Button key={k} size="sm" variant={k === row.kind ? 'primary' : 'secondary'} disabled={busy || k === row.kind}
                onClick={() => run('passport_edit_node', { nodeId: row.id, fields: { kind: k } }, `${row.name} is now ${kindLabel(k).toLowerCase()}.`).then((ok) => { if (ok) onDone(); })}>{kindLabel(k)}</Button>
            ))}
          </div>
          <p className="text-caption text-muted">Its sign-ups and results so far are kept, and come back if you change it again.</p>
        </div>
      )}

      {tab === 'step' && <StepEditor row={row} node={node} busy={busy} run={run} />}
      {tab === 'remove' && <RemoveRow row={row} courseId={course.code.toUpperCase()} busy={busy} run={run} onDone={onDone} />}
    </div>
  );
}

/* WHAT IT IS (Q115, docs/overhaul/DESIGN_STEPS.md): a step's rank, what it does, the words that tick it, how many of
   its parts it needs; for a requirement, its chain's steps (sign up, sit, hand in, result) renamed or turned off.
   Every change is one passport_edit_node, with its Undo; "As it comes" takes a stated value back (derived again). */
function StepEditor({ row, node, busy, run }: { row: Row; node: PNode; busy: boolean; run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean> }) {
  const [check, setCheck] = useState(node.check || '');
  const [atLeast, setAtLeast] = useState(node.pass ? String(node.pass.atLeast) : '');
  const [names, setNames] = useState<Record<string, string>>({});
  const edit = (fields: Record<string, unknown>, said: string) => run('passport_edit_node', { nodeId: row.id, fields }, said);
  const kids = node.children.length;
  const chain = row.role === 'attempt' ? chainStepKeys(node.kind) : [];
  const ov = (node as PNode & { chainSteps?: Record<string, { name?: string; need?: StepNeed; off?: boolean }> }).chainSteps || {};
  return (
    <div className="grid gap-3" data-step-editor={row.id}>
      <div className="grid gap-1.5">
        <p className="text-small text-ink">How much it matters{row.need ? <span className="text-muted"> (now: {NEED_WORDS[row.need].toLowerCase()}{node.need ? '' : ', as it comes'})</span> : null}</p>
        <div className="flex flex-wrap gap-1.5" data-need-choices>
          {(['required', 'expected', 'optional'] as StepNeed[]).map((n) => (
            <Button key={n} size="sm" variant={row.need === n ? 'primary' : 'secondary'} disabled={busy} data-need={n}
              onClick={() => edit({ need: n }, `${row.name}: ${NEED_WORDS[n].toLowerCase()}.`)}><RankMark need={n} />{NEED_WORDS[n]}</Button>
          ))}
          {node.need && <Button size="sm" variant="quiet" disabled={busy} onClick={() => edit({ need: null }, `${row.name}: rank as it comes.`)}>As it comes</Button>}
        </div>
        <p className="text-caption text-muted">Required: passing needs it. Expected: you really should; kept like required unless something ranked higher clashes. Optional: extra, not planned.</p>
      </div>
      {/* what a single step does; a requirement or group is what its parts are */}
      {row.role !== 'course' && kids === 0 && chain.length === 0 && (
        <div className="grid gap-1.5">
          <p className="text-small text-ink">What it is{row.act ? <span className="text-muted"> (now: {ACT_WORDS[row.act].toLowerCase()}{node.act ? '' : ', as it comes'})</span> : null}</p>
          <div className="flex flex-wrap gap-1.5" data-act-choices>
            {(['do', 'attend', 'confirm', 'result'] as StepAct[]).map((a) => (
              <Button key={a} size="sm" variant={row.act === a ? 'primary' : 'secondary'} disabled={busy} data-act={a}
                onClick={() => edit({ act: a }, `${row.name}: ${ACT_WORDS[a].toLowerCase()}.`)}><ActIcon act={a} className="h-3.5 w-3.5" />{ACT_WORDS[a]}</Button>
            ))}
            {node.act && <Button size="sm" variant="quiet" disabled={busy} onClick={() => edit({ act: null }, `${row.name}: what it is, as it comes.`)}>As it comes</Button>}
          </div>
          <p className="text-caption text-muted">Do: work with hours. Attend: be there at a time. Confirm: tick it off by a date (sign up, declare your choice, hand in). Result: how it went.</p>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Its tick says" htmlFor={`check-${row.id}`}><Input id={`check-${row.id}`} value={check} placeholder="Done" onChange={(e) => setCheck(e.target.value)} /></Field>
        <Button size="sm" disabled={busy || check.trim() === (node.check || '')} onClick={() => edit({ check: check.trim() || null }, `${row.name}: ticked as "${check.trim() || 'Done'}".`)}>Save</Button>
      </div>
      {kids > 0 && (
        <div className="flex flex-wrap items-end gap-2" data-count-rule>
          <Field label={`At least how many of its ${kids} parts`} htmlFor={`least-${row.id}`}><Input id={`least-${row.id}`} type="number" min={1} max={kids} value={atLeast} placeholder="All" onChange={(e) => setAtLeast(e.target.value)} /></Field>
          <Button size="sm" disabled={busy} onClick={() => edit({ pass: atLeast ? { atLeast: Number(atLeast) } : null }, atLeast ? `${row.name}: at least ${atLeast} of ${kids}.` : `${row.name}: all of its parts.`)}>Save</Button>
        </div>
      )}
      {chain.length > 0 && (
        <div className="grid gap-1.5" data-chain-editor>
          <p className="text-small text-ink">Its own steps, every chance</p>
          {chain.map((c) => {
            const o = ov[c.key] || {};
            const typed = names[c.key] ?? (o.name || '');
            return (
              <div key={c.key} className="flex flex-wrap items-center gap-2" data-chain-step={c.key}>
                <Input aria-label={`Name of ${c.words}`} className="max-w-[12rem]" value={typed} placeholder={c.words} onChange={(e) => setNames({ ...names, [c.key]: e.target.value })} />
                <Button size="sm" variant="secondary" disabled={busy || typed === (o.name || '')} onClick={() => edit({ chainStep: { key: c.key, name: typed.trim() || null } }, `${c.words}: renamed.`)}>Rename</Button>
                {c.key !== 'result' && <Button size="sm" variant="quiet" disabled={busy} data-chain-off={c.key} onClick={() => edit({ chainStep: { key: c.key, off: !o.off } }, o.off ? `${c.words}: back in its checklist.` : `${c.words}: not needed for this one.`)}>{o.off ? 'Needed after all' : 'Not needed'}</Button>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* Rename an item, or move it under another one (the student regrouping by hand what the AI can regroup too). */
function PlaceRow({ row, rows, node, busy, run, onDone }: { row: Row; rows: Row[]; node: PNode; busy: boolean; run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>; onDone: () => void }) {
  const [name, setName] = useState(row.name);
  const [to, setTo] = useState('');
  const mine = new Set<string>();
  const walk = (n: PNode) => { mine.add(n.id); n.children.forEach(walk); };
  walk(node);
  const parentOf = rows.find((r) => r.depth === row.depth - 1 && rows.indexOf(r) < rows.indexOf(row) && rows.slice(rows.indexOf(r) + 1, rows.indexOf(row)).every((x) => x.depth >= row.depth));
  const targets = rows.filter((r) => !mine.has(r.id) && (!parentOf || r.id !== parentOf.id));
  return (
    <div className="grid gap-3" data-place={row.id}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== row.name) run('passport_edit_node', { nodeId: row.id, fields: { name: name.trim() } }, `Renamed to “${name.trim()}”.`).then((ok) => { if (ok) onDone(); }); }}>
        <Field label="Name" htmlFor={`name-${row.id}`}><Input id={`name-${row.id}`} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Button size="sm" type="submit" disabled={busy || !name.trim() || name.trim() === row.name}>Rename</Button>
      </form>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Move under" htmlFor={`move-${row.id}`}>
          <Select id={`move-${row.id}`} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose where…</option>
            {targets.map((r) => <option key={r.id} value={r.id}>{'\u00a0'.repeat(Math.max(0, r.depth) * 2)}{r.role === 'course' ? 'The course (top level)' : r.name}</option>)}
          </Select>
        </Field>
        <Button size="sm" disabled={busy || !to} onClick={() => run('passport_edit_node', { nodeId: row.id, fields: { parentId: to } }, `${row.name} moved.`).then((ok) => { if (ok) onDone(); })} data-move-go>Move</Button>
      </div>
    </div>
  );
}

function RemoveRow({ row, courseId, busy, run, onDone }: { row: Row; courseId: string; busy: boolean; run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>; onDone: () => void }) {
  const [names, setNames] = useState<string[] | null>(null);
  return (
    <div className="grid gap-2">
      {!names ? (
        <div><Button size="sm" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={async () => {
          // no confirm: the server answers with a preview and changes nothing
          const res = await callServer('passport_remove_node', { courseId, nodeId: row.id }).catch(() => null);
          setNames(res && res.wouldRemove ? res.wouldRemove : [row.name]);
        }}>What would go?</Button></div>
      ) : (
        <>
          <p className="text-small text-ink">Removing “{row.name}” removes {names.length} item{names.length === 1 ? '' : 's'}: {names.join(', ')}. Undo brings it back.</p>
          <div className="flex gap-2">
            <Button size="sm" variant="danger" disabled={busy} onClick={() => run('passport_remove_node', { nodeId: row.id, confirm: true }, `${row.name} removed.`).then((ok) => { if (ok) onDone(); })}>Remove</Button>
            <Button size="sm" variant="quiet" onClick={() => setNames(null)}>Keep it</Button>
          </div>
        </>
      )}
    </div>
  );
}

function AddChild({ parentId, parentLabel, busy, run, onAdded, topLevel }: {
  parentId: string; parentLabel: string; busy: boolean; topLevel?: boolean; onAdded?: () => void;
  run: (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(!topLevel);
  const [kind, setKind] = useState(topLevel ? 'exam' : 'part');
  const [hours, setHours] = useState('');
  const submit = async () => {
    const h = parseFloat(hours.replace(',', '.'));
    const ok = await run('passport_add_node', { parentId, name: name.trim(), kind, ...(h > 0 ? { estimateHours: h } : {}) }, `${name.trim()} added.`);
    if (ok) { setName(''); setHours(''); onAdded && onAdded(); }
  };
  if (!adding) return (
    <div><Button size="sm" variant="quiet" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)} data-add-requirement>Add a requirement</Button></div>
  );
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) submit(); }}>
      <Field label={topLevel ? 'Add a requirement' : 'Add a part'} htmlFor={`add-${parentId}`} className="min-w-[12rem] flex-1">
        <Input id={`add-${parentId}`} value={name} onChange={(e) => setName(e.target.value)} placeholder={topLevel ? 'e.g. Re-exam, Lab 3, Seminar 2' : 'e.g. Chapter 4, Exercises 4.1–4.9'} />
      </Field>
      <Field label="Kind" htmlFor={`kind-${parentId}`}>
        <Select id={`kind-${parentId}`} value={kind} onChange={(e) => setKind(e.target.value)}>
          {ADDABLE_KINDS.map((k) => <option key={k} value={k}>{kindLabel(k)}</option>)}
        </Select>
      </Field>
      <Field label="Hours" htmlFor={`hours-${parentId}`} hint="Optional">
        <Input id={`hours-${parentId}`} value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" className="w-20" />
      </Field>
      <Button type="submit" size="md" icon={<Plus className="h-4 w-4" />} disabled={!name.trim() || busy}>Add</Button>
    </form>
  );
}
