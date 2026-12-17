import React, { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Clock, Plus, Sparkles, CalendarDays, Timer } from 'lucide-react';
import { Menu, type MenuItem } from '../kit/Menu';
import { Meter } from '../kit/Meter';
import { Button } from '../kit/Button';
import { Input } from '../kit/Field';
import { fmtHours, STEP_LABELS, type Row } from '../../services/passportView';

/* THE PASSPORT'S ROWS (design round 1, 2026-10-14): a requirement is one line, its stage one pill,
   what is under it a flat list of sections and parts. Pure presentation: every change is still the one
   passport_edit_node / passport_record_step the sheet already sent, with its Undo.

   - One pill says where a requirement stands and offers the next real step and the results that exist (STEP_LABELS,
     the server's own words), instead of a status word AND an action button side by side.
   - "6 of 14 h" is the hours of the parts ticked of the hours the parts add up to. It is derived, never typed. The
     only hours a student types are a part's own estimate (or a requirement's, while it has no parts). */

export type Run = (a: string, p: Record<string, unknown>, said: string) => Promise<boolean>;

/* ── The stage of a requirement ────────────────────────────────────────────── */

type Tone = 'todo' | 'wait' | 'done' | 'revise' | 'date';
export interface Stage { word: string; tone: Tone }

const TO_WORD: Record<string, string> = {
  registered: 'Not signed up', sat: 'To sit', worked: 'To do', submitted: 'To hand in', presented: 'To present',
};

/** Where a requirement stands, in the student's words, from what the server says is next. Null: nothing to say. */
export function stageOf(row: Row): Stage | null {
  if (row.role !== 'attempt') return null;
  if (row.state === 'done') return { word: row.stamp || 'Passed', tone: 'done' };
  if (row.needsCompletion) return { word: 'Revise', tone: 'revise' };
  if (row.awaitingDate) return { word: row.missed ? 'Next chance?' : 'Date needed', tone: 'date' };
  const n = row.nextStep;
  if (!n || n === 'enrolled') return null;
  if (n === 'passed') return { word: 'Result?', tone: 'wait' };
  return { word: TO_WORD[n] || row.nextStepLabel || 'Next', tone: 'todo' };
}

const PILL: Record<Tone, string> = {
  todo: 'border border-rule bg-surface text-ink hover:bg-sunk',
  wait: 'border border-rule bg-sunk text-ink',
  done: 'border border-ok/40 bg-ok/10 text-ok',
  revise: 'border border-attention bg-attention/10 text-attention',
  date: 'border border-dashed border-attention text-attention',
};

export function StagePill({ row, busy, run, onAttempts, onDate }: { row: Row; busy: boolean; run: Run; onAttempts?: () => void; onDate: () => void }) {
  const st = stageOf(row);
  if (!st) return null;
  const step = (s: string) => run('passport_record_step', { nodeId: row.id, step: s, attempt: row.attemptN }, `${row.name}: ${STEP_LABELS[s].toLowerCase()}.`);
  const next = row.nextStep && row.nextStep !== 'enrolled' && row.nextStep !== 'passed' ? row.nextStep : null;
  const results = (['passed', 'komplettering', 'failed', row.kind === 'exam' ? 'deferred' : null, 'missed'].filter(Boolean) as string[])
    .filter((s) => !(s === 'passed' && row.state === 'done'));
  const items: (MenuItem | false)[] = [
    st.tone === 'date' && { label: row.missed ? 'Set the next chance…' : 'Set the date…', onClick: onDate, data: { 'stage-date': row.id } },
    !!next && { label: `✓ ${STEP_LABELS[next]}`, onClick: () => { void step(next); }, data: { 'stage-step': next } },
    ...results.map((s, i) => ({ label: STEP_LABELS[s], onClick: () => { void step(s); }, divider: i === 0 && !!(next || st.tone === 'date'), data: { 'stage-result': s } })),
    !!onAttempts && { label: 'Attempts and marks', onClick: onAttempts, divider: true, data: { 'attempts-sheet': row.id } },
  ];
  return (
    <Menu label={`${row.name}: ${st.word}. Change`} align="right" items={busy ? [] : items} id={`stage-${row.id}`}
      triggerClass={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-small font-medium whitespace-nowrap cursor-pointer transition-colors ${PILL[st.tone]}`}
      trigger={<>
        {st.tone === 'done' && <Check className="h-3.5 w-3.5" />}
        {st.tone === 'wait' && <Clock className="h-3.5 w-3.5" />}
        <span data-stage={st.tone}>{st.word}</span>
        <ChevronDown className="h-3 w-3 opacity-60" />
      </>} />
  );
}

/* ── The contract bar: one segment per requirement ─────────────────────────── */

export function barToneOf(r: Row, pending: Record<string, boolean>): { cls: string; word: string } {
  if (r.state === 'done' || pending[r.id] === true) return { cls: 'bg-ok', word: 'passed' };
  if (r.needsCompletion) return { cls: 'bg-attention', word: 'to revise' };
  if (r.nextStep === 'passed') return { cls: 'bg-ink', word: 'waiting for the result' };
  if (r.doneHours > 0) return { cls: 'bg-ink/40', word: 'in progress' };
  return { cls: 'bg-sunk', word: 'not started' };
}

export function ContractBar({ reqs, hoursLeft, complete, pending }: { reqs: Row[]; hoursLeft: number; complete: boolean; pending: Record<string, boolean> }) {
  const tones = reqs.map((r) => barToneOf(r, pending));
  const passed = tones.filter((t) => t.word === 'passed').length;
  const waiting = tones.filter((t) => t.word === 'waiting for the result').length;
  const revise = tones.filter((t) => t.word === 'to revise').length;
  return (
    <div className="grid gap-2" data-contract-bar data-complete={complete}>
      <p className="text-title font-semibold tracking-tight text-ink">
        {complete ? 'Course complete' : `${passed} of ${reqs.length} passed`}
        {!complete && hoursLeft > 0.05 && <span className="font-normal text-muted"> · {fmtHours(hoursLeft)} left</span>}
      </p>
      <div className="flex gap-1" aria-hidden="true">
        {reqs.map((r, i) => (
          <span key={r.id} title={`${r.name}: ${tones[i].word}`} style={{ flexGrow: Math.max(r.hours, 2), flexBasis: 0 }} className={`h-1.5 rounded-full ${tones[i].cls}`} />
        ))}
      </div>
      {(waiting > 0 || revise > 0) && (
        <p className="text-caption text-muted">
          {[waiting ? `${waiting} waiting for a result` : '', revise ? `${revise} to revise` : ''].filter(Boolean).join(' · ')}
        </p>
      )}
    </div>
  );
}

/* ── One line of facts under a requirement's name ──────────────────────────── */

export function ReqFacts({ row, parts, open }: { row: Row; parts: { done: number; total: number } | null; open?: boolean }) {
  const bits: React.ReactNode[] = [];
  // open, the date and the hours are the controls just below: not said twice
  if (row.due && !open) bits.push(<span key="due">{row.due.label}</span>);
  else if (row.when && !open) bits.push(<span key="when">{row.when}</span>);
  // the hours said once, and only as "x of y" while the work is partly done (not "0 min of 27 h", not "19 h of 19 h")
  if (!open && (row.hours > 0 || row.refined)) {
    const partly = row.refined && row.doneHours > 0.05 && row.doneHours < row.hours - 0.05;
    bits.push(<span key="h" className="tabular">{partly ? `${fmtHours(row.doneHours)} of ${fmtHours(row.hours)} done` : `${fmtHours(row.hours)}${!row.refined && row.hoursFrom === 'coarse' ? ' (a rough guess)' : ''}`}</span>);
  }
  if (parts && parts.total > 0) bits.push(<span key="p" className="tabular">{parts.done}/{parts.total} parts</span>);
  if (row.attempts.length > 1) bits.push(<span key="a">attempt {row.attemptN}</span>);
  if (row.unbrokenHours > 0.05) bits.push(<span key="u">{fmtHours(row.unbrokenHours)} not broken down yet</span>);
  if (row.missingSteps.length) bits.push(<span key="m">still missing: {row.missingSteps.map((s) => STEP_LABELS[s] || s).join(', ')}</span>);
  if (!bits.length) return null;
  // one run of text, so a wrapped line never starts with a dot
  return <span className="block text-caption text-muted" data-req-facts>{bits.map((b, i) => <React.Fragment key={i}>{i > 0 && ' · '}{b}</React.Fragment>)}</span>;
}

/* ── A requirement's header line ───────────────────────────────────────────── */

export function ReqHeader({ row, open, onToggle, tick, done, busy, run, onAttempts, onDate, menu, parts }: {
  row: Row; open: boolean; onToggle: () => void; busy: boolean; run: Run;
  /** a step without parts is its own tick */
  tick?: () => void; done: boolean;
  onAttempts?: () => void; onDate: () => void; menu: React.ReactNode;
  parts: { done: number; total: number } | null;
}) {
  const hollow = !row.refined && row.role !== 'task';
  return (
    <div className={`flex items-start gap-2 py-3 ${hollow ? 'opacity-90' : ''}`}>
      {row.role === 'task' && tick && (
        <button type="button" onClick={tick} aria-pressed={done} aria-label={done ? `Mark ${row.name} not done` : `Mark ${row.name} done`}
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-chip border cursor-pointer ${done ? 'border-ok bg-ok text-on-ink' : 'border-rule'}`}>
          {done && <Check className="h-3.5 w-3.5" />}
        </button>
      )}
      <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Fold' : 'Open'} ${row.name}`} data-fold={row.id}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-left">
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center text-muted">{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className={`line-clamp-2 text-small font-semibold ${done && row.role === 'task' ? 'text-muted line-through' : 'text-ink'}`}>
            {row.name}{!row.required && <span className="font-normal text-muted"> · optional</span>}
          </span>
          {row.detail && <span className="truncate text-caption text-muted" data-req-detail-name>{row.detail}</span>}
          <ReqFacts row={row} parts={parts} open={open} />
          {/* the bar only while the work is under way: untouched has nothing to show, finished is on the contract bar */}
          {row.refined && row.doneHours > 0.05 && row.doneHours < row.hours - 0.05  && <span className="mt-1 block max-w-xs"><Meter value={row.doneHours} max={row.hours} thin tone={row.state === 'done' ? 'ok' : 'ink'} label={`${row.name} progress`} /></span>}
        </span>
      </button>
      <StagePill row={row} busy={busy} run={run} onAttempts={onAttempts} onDate={onDate} />
      {menu}
    </div>
  );
}

/* ── Inline pieces of an open requirement ──────────────────────────────────── */

/** A pill that is a control: the date, the hours. */
export function FactPill({ icon, children, onClick, active, ...rest }: { icon: React.ReactNode; children: React.ReactNode; onClick?: () => void; active?: boolean } & React.HTMLAttributes<HTMLElement>) {
  const cls = `inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-left text-small ${active ? 'border-ink text-ink' : 'border-rule text-ink'}`;
  return onClick
    ? <button type="button" onClick={onClick} aria-pressed={active} className={`${cls} cursor-pointer hover:bg-sunk`} {...(rest as object)}><span className="text-muted">{icon}</span>{children}</button>
    : <span className="inline-flex min-h-8 items-center gap-1.5 px-1 text-small text-muted" {...rest}><span>{icon}</span>{children} total</span>;
}
export const DateIcon = <CalendarDays className="h-3.5 w-3.5" />;
export const HoursIcon = <Timer className="h-3.5 w-3.5" />;

/** The estimate of one item and nothing else: ± half an hour, or typed. */
export function EstimateEditor({ row, current, busy, run, onDone }: { row: Row; current: number; busy: boolean; run: Run; onDone: () => void }) {
  const [v, setV] = useState(String(Math.round(current * 10) / 10));
  const n = parseFloat(v.replace(',', '.'));
  const ok = n > 0 && n <= 400;
  const step = (d: number) => setV(String(Math.max(0.5, Math.round(((ok ? n : current) + d) * 2) / 2)));
  const save = () => { if (ok) void run('passport_edit_node', { nodeId: row.id, fields: { estimateHours: n } }, `${row.name}: ${fmtHours(n)}.`).then((s) => { if (s) onDone(); }); };
  return (
    <form className="flex flex-wrap items-center gap-2 py-1" data-estimate-editor={row.id} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Button size="sm" variant="secondary" aria-label="Half an hour less" onClick={() => step(-0.5)}>−</Button>
      <div className="w-16 shrink-0"><Input aria-label={`Hours for ${row.name}`} inputMode="decimal" className="text-center" value={v} onChange={(e) => setV(e.target.value)} /></div>
      <Button size="sm" variant="secondary" aria-label="Half an hour more" onClick={() => step(0.5)}>+</Button>
      <span className="text-caption text-muted">h</span>
      <Button size="sm" variant="primary" type="submit" disabled={!ok || busy || n === current}>Save</Button>
      <Button size="sm" variant="quiet" onClick={onDone}>Cancel</Button>
    </form>
  );
}

/** The one line that adds a part: its name, its hours if known, Enter. The AI button asks about this requirement. */
export function AddPartRow({ parentId, busy, run, onAdded, onAi, aiOpen, id }: {
  parentId: string; busy: boolean; run: Run; onAdded?: () => void; onAi?: () => void; aiOpen?: boolean; id?: string;
}) {
  const [name, setName] = useState('');
  const [hours, setHours] = useState('');
  const submit = async () => {
    if (!name.trim()) return;
    const h = parseFloat(hours.replace(',', '.'));
    const ok = await run('passport_add_node', { parentId, name: name.trim(), kind: 'part', ...(h > 0 ? { estimateHours: h } : {}) }, `${name.trim()} added.`);
    if (ok) { setName(''); setHours(''); onAdded && onAdded(); }
  };
  return (
    <form className="flex items-center gap-2 pt-2" data-add-part={parentId} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Plus className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      <div className="min-w-0 flex-1"><Input id={id || `add-${parentId}`} aria-label="Add a part: its name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a part" /></div>
      <div className="w-14 shrink-0"><Input aria-label="Hours, if you know" className="text-center" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="h" /></div>
      <Button type="submit" size="md" disabled={!name.trim() || busy}>Add</Button>
      {onAi && (
        <Button size="md" variant={aiOpen ? 'secondary' : 'quiet'} className="shrink-0 px-2.5" onClick={onAi} aria-label="Update this with AI" aria-pressed={aiOpen} data-ai-scoped>
          <Sparkles className="h-4 w-4" />
        </Button>
      )}
    </form>
  );
}
