import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardCopy, Sparkles, Timer, Check } from 'lucide-react';
import { callServer, serverReplyVerdict } from '../../services/backendBridge';
import { fmtHours, fmtDayTime, kindLabel, namesOf, partFacts, hasPartFacts, ownShare, type PNode, type PView } from '../../services/passportView';
export { ownShare };
import { PartFacts } from './PartFacts';
import { updatePrompt, promptReceipt, diffLines, type UpdateDiff } from '../../services/passportUpdate';
import { Button } from '../kit/Button';
import { Select, Textarea } from '../kit/Field';
import { Meter } from '../kit/Meter';
import { Steps } from '../kit/Surface';
import { useToast } from '../kit/Toast';
import { HarnessLink, HarnessSetupLink } from '../HarnessLink';
import { useAiAdvanced } from '../../services/aiAdvanced';
import { AiAnswerNotes, type KeptDate } from '../ai/AiAnswerNotes';

/* What an item takes, the same everywhere it is shown (Work, Focus, the passport): its parts at every depth (an exam's
   chapters, a chapter's pages, exercises and topics), ticked where they are done, each one something to focus on. */

type Toast = ReturnType<typeof useToast>;

/** Undo offered on every write, as everywhere else. onUndone runs once the Undo has been answered. */
export async function write(toast: Toast, action: string, params: Record<string, unknown>, said: string, after: () => void, onUndone?: () => void): Promise<any> {
  const r = await callServer(action, params).catch((e) => ({ status: 'error', message: e?.message }));
  const v = serverReplyVerdict(r);
  if (!v.ok) { toast(v.message, { tone: 'warn' }); return null; }
  const undo = r.undo;
  toast(r.changed === false ? 'Already so; nothing changed.' : said, undo ? {
    undo: async () => { const b = await callServer(undo.action, undo.params); const bv = serverReplyVerdict(b); if (!bv.ok) throw new Error(bv.message); if (onUndone) onUndone(); after(); return 'Undone.'; },
  } : {});
  after();
  return r;
}

/** "Not the same" (Q105): a task joined to this part as the same work is its own task again, and never joined to it again. */
export function splitTwin(toast: Toast, courseId: string, n: PNode, taskId: string, after: () => void) {
  const tw = (n.twins || []).find((x) => x.taskId === taskId);
  return write(toast, 'passport_split_twin', { courseId, nodeId: n.id, taskId }, `“${tw ? tw.title : 'That task'}” is its own work again.`, after);
}

export function leavesOf(v: PView): PView[] {
  const out: PView[] = [];
  const walk = (x: PView) => { if (!x.children.length) out.push(x); else x.children.forEach(walk); };
  v.children.forEach(walk);
  return out;
}

/* A TICK SHOWS AT ONCE (2026-09-28: "why does it take so long to tick something off"). The box used to wait for the
   write and then for the whole passport to be read again: two Apps Script round trips, about six seconds. It now flips
   the moment it is clicked; the write goes on behind it, a refusal puts it back, and once the write is answered the next
   fresh read is the truth again (so an Undo shows too). */
export type Ticks = { pending: Record<string, boolean>; tick: (id: string, done: boolean, said: string) => void };

/* WHAT THE SCREEN SHOWS IS WHAT THE AI IS GIVEN (2026-09-28: "are you sure that if I untick an item it gets updated
   everywhere, even in the update with AI?"). A tick shows at once but its write takes seconds, and "Update with AI"
   built its prompt from the passport as last read: copied in that window, the prompt said the part was still done,
   and the AI's echo of it would have ticked it again on apply. Ticks still being written are kept here, per course
   and node, and the prompt is built with them (withPendingTicks). */
const PENDING_TICKS: Record<string, boolean> = {};
const tickKey = (courseId: string, nodeId: string) => String(courseId).toUpperCase() + '|' + nodeId;

/** The item as the screen shows it: its parts' ticks still being written applied over the last read. */
export function withPendingTicks(courseId: string, node: PNode): PNode {
  const walk = (n: PNode): PNode => {
    const k = tickKey(courseId, n.id);
    const own = PENDING_TICKS[k];
    const out: PNode = { ...n, children: (n.children || []).map(walk) };
    if (own !== undefined && !(n.children && n.children.length)) out.state = own ? 'done' : 'not_started';
    return out;
  };
  return walk(node);
}

/* Where a node stands in a view (a PView tree): done or not, or undefined when the view does not hold it. */
function viewDone(view: unknown, id: string): boolean | undefined {
  const walk = (v: any): boolean | undefined => {
    if (!v || typeof v !== 'object') return undefined;
    if (v.id === id) return v.state === 'done';
    for (const c of v.children || []) { const r = walk(c); if (r !== undefined) return r; }
    return undefined;
  };
  return walk(view);
}

/* A TICK STAYS TICKED UNTIL THE SERVER SAYS SO (2026-09-29: "if I did 2 tasks ... they both update in the UI but only
   one gets sent"). After a write is answered the screen reads the passport again, and the read cache draws its last
   copy AT ONCE, taken before the tick, then the fresh one behind it. Clearing the tick on the first redraw showed the
   box unticked for the seconds the fresh read took, one box after the other, so two ticks looked like one. A settled
   tick now gives way only to a view that agrees with it; a view that still disagrees is the stale copy, unless it
   keeps disagreeing well past any fresh read (STALE_MS), when the server's word stands. An Undo clears it at once. */
const STALE_MS = 20000;

/** The instant tick, one implementation for every checklist box (the tree, the passport, the check-in's parts). */
export function useTicks(courseId: string, onChanged: () => void, freshness: unknown): Ticks {
  const toast = useToast();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const settled = useRef<Map<string, number>>(new Map());
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const drop = (ids: string[]) => {
    if (!ids.length) return;
    ids.forEach((id) => { settled.current.delete(id); delete PENDING_TICKS[tickKey(courseId, id)]; });
    setPending((p) => { const n = { ...p }; ids.forEach((id) => delete n[id]); return n; });
  };
  useEffect(() => {
    if (!settled.current.size) return;
    const now = Date.now();
    const gone: string[] = [];
    settled.current.forEach((at, id) => {
      const shown = viewDone(freshness, id);
      if (shown === undefined || shown === pendingRef.current[id] || now - at > STALE_MS) gone.push(id);
    });
    drop(gone);
  }, [freshness]);
  return {
    pending,
    tick: (id, done, said) => {
      settled.current.delete(id);   // a newer tick of the same box waits for its own answer
      pendingRef.current = { ...pendingRef.current, [id]: done };
      setPending((p) => ({ ...p, [id]: done }));
      PENDING_TICKS[tickKey(courseId, id)] = done;
      write(toast, 'passport_record_step', { courseId, nodeId: id, step: done ? 'done' : 'not_started' }, said, onChanged, () => drop([id])).then((r) => {
        if (pendingRef.current[id] !== done) return;   // ticked again since: the later tick owns the box
        if (!r) drop([id]);
        else settled.current.set(id, Date.now());
      });
    },
  };
}

/** The suggested parts of a sitting, tickable where the check-in asks (the same ticks as the tree). */
export const QuickTicks: React.FC<{ courseId: string; parts: { id: string; name: string; done: boolean }[]; onChanged: () => void; freshness: unknown; idPrefix?: string }> = ({ courseId, parts, onChanged, freshness, idPrefix = 'qt' }) => {
  const ticks = useTicks(courseId, onChanged, freshness);
  return (
    <ul className="grid gap-1" data-quickticks>
      {parts.map((p) => {
        const done = ticks.pending[p.id] !== undefined ? ticks.pending[p.id] : p.done;
        return (
          <li key={p.id}>
            <label className="flex cursor-pointer items-center gap-2 text-small" htmlFor={`${idPrefix}-${p.id}`}>
              <input id={`${idPrefix}-${p.id}`} type="checkbox" className="sf-check" checked={done} data-quicktick={p.id}
                onChange={() => ticks.tick(p.id, !done, `${p.name}: ${done ? 'not done' : 'done'}.`)} />
              <span className={done ? 'text-muted line-through' : 'text-ink'}>{p.name}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
};

export const WorkTree: React.FC<{
  courseId: string; node: PNode; view: PView; onChanged: () => void;
  /** Focus on the item or one of its parts (absent: no Focus buttons). */
  onFocus?: (nodeId: string) => void;
  idPrefix?: string;
  /** Q104: a task's share only (Work, Focus): parts that are tasks of their own are their own lines, not listed here. */
  ownOnly?: boolean;
  /** every name in its course, so "after X" is said when X is another task's part (Q104) */
  courseNames?: Record<string, string>;
}> = ({ courseId, node: whole, view: wholeView, onChanged, onFocus, idPrefix = 'wt', ownOnly, courseNames }) => {
  const share = ownOnly ? ownShare(whole, wholeView) : { node: whole, view: wholeView, elsewhere: 0 };
  const { node, view } = share;
  const toast = useToast();
  const ticks = useTicks(courseId, onChanged, view);
  const [selfSplit, setSelfSplit] = useState(false);
  const pending = ticks.pending;
  const isDoneV = (l: PView) => (pending[l.id] !== undefined ? pending[l.id] : l.state === 'done');
  const leaves = leavesOf(view);
  const done = leaves.filter(isDoneV).length;
  const selfDone = isDoneV(view);
  // what the parts say (Q99): their sessions, links, descriptions, order; the item's own facts on top
  const names = courseNames || namesOf(whole);
  const nowMs = Date.now();
  const own = partFacts(node, names, node.linkedTaskId || null, nowMs);
  return (
    <div className="grid gap-2" data-worktree={node.id}>
      {hasPartFacts(own) && <PartFacts facts={own} idPrefix={`${idPrefix}-item`} onSplitTwin={(taskId) => splitTwin(toast, courseId, node, taskId, onChanged)} />}
      {leaves.length > 0 ? (
        <div className="grid gap-1">
          <div className="flex items-baseline justify-between gap-3 text-small">
            <span className="text-ink" data-parts-done>{done} of {leaves.length} part{leaves.length === 1 ? '' : 's'} done</span>
            {view.hours > 0 && <span className="text-caption text-muted tabular">{fmtHours(view.doneHours)} of {fmtHours(view.hours)} ticked</span>}
          </div>
          <Meter value={done} max={leaves.length} thin tone={done === leaves.length ? 'ok' : 'ink'} label="Parts done" />
        </div>
      ) : share.elsewhere > 0 && whole.children.length > 0 ? (
        /* every part of it is a line of its own: nothing to list twice */
        <p className="text-small text-muted" data-parts-elsewhere>Each of its parts is a line of its own in Work.</p>
      ) : !node.attempts ? (
        /* a single piece of work (a part being focused on): ticked here when it is finished */
        <div className="grid gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-small text-ink" data-self-done={node.id}>
            <input type="checkbox" className="sf-check" checked={selfDone}
              onChange={() => ticks.tick(node.id, !selfDone, `${node.name}: ${selfDone ? 'not done' : 'done'}.`)} />
            <span className={selfDone ? 'text-muted line-through' : ''}>Done{view.hours > 0 ? ` (${fmtHours(view.hours)} estimated)` : ''}</span>
          </label>
          {!selfDone && onFocus && (selfSplit
            ? <SplitPart courseId={courseId} n={node} v={view} onChanged={onChanged} toast={toast} onClose={() => setSelfSplit(false)} />
            : <button type="button" onClick={() => setSelfSplit(true)} data-self-split={node.id}
                className="justify-self-start text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">I did part of it</button>)}
        </div>
      ) : (
        <p className="text-small text-muted">No parts yet. Add them in its passport, or let your AI break it down (Update with AI).</p>
      )}
      {node.children.length > 0 && (
        <ul className="grid gap-0.5" data-parts>
          {node.children.map((c, i) => <TreeRow key={c.id} courseId={courseId} n={c} v={view.children[i]} depth={0} onChanged={onChanged} onFocus={onFocus} toast={toast} idPrefix={idPrefix} ticks={ticks} names={names} rootTaskId={node.linkedTaskId || null} nowMs={nowMs} />)}
        </ul>
      )}
    </div>
  );
};

function TreeRow({ courseId, n, v, depth, onChanged, onFocus, toast, idPrefix, ticks, names, rootTaskId, nowMs }: {
  courseId: string; n: PNode; v: PView; depth: number; onChanged: () => void; onFocus?: (id: string) => void; toast: Toast; idPrefix: string; ticks: Ticks;
  names: Record<string, string>; rootTaskId: string | null; nowMs: number;
}) {
  const facts = partFacts(n, names, rootTaskId, nowMs);
  // folded until asked (2026-09-28: "things don't start out minimised, it can be overwhelming"): the top level shows
  const [open, setOpen] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const hasKids = n.children.length > 0;
  const plainLeaf = !hasKids && !n.attempts;
  const doneOf = (x: PView) => (ticks.pending[x.id] !== undefined ? ticks.pending[x.id] : x.state === 'done');
  const leaves = hasKids ? leavesOf(v) : [];
  // a parent follows its parts only while one of them is waiting on its write; otherwise the server's state stands
  const isDone = hasKids ? (leaves.some((l) => ticks.pending[l.id] !== undefined) ? leaves.every(doneOf) : v.state === 'done') : doneOf(v);
  const own = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1].date : (n.dueBySource && n.dueBySource !== 'implied' ? n.dueBy : null);
  const tick = () => ticks.tick(n.id, !isDone, `${n.name}: ${isDone ? 'not done' : 'done'}.`);
  return (
    <li data-tree-node={n.id}>
      {/* the name keeps its line on a phone: what is on the right wraps under it when the row is too narrow (Q99) */}
      <div className="group flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-control py-1 pr-1 hover:bg-sunk" style={{ paddingLeft: depth * 12 }}>
        {hasKids ? (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${open ? 'Fold' : 'Unfold'} ${n.name}`}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-chip text-muted hover:text-ink cursor-pointer" data-tree-fold={n.id}>
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        ) : plainLeaf ? (
          <input type="checkbox" checked={isDone} onChange={tick} className="sf-check" aria-label={`${n.name} done`} data-part={n.id} id={`${idPrefix}-${n.id}`} />
        ) : (
          <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${isDone ? 'border-ok bg-ok text-on-ink' : 'border-rule'}`} title={kindLabel(n.kind)}>
            {isDone && <Check className="h-3 w-3" />}
          </span>
        )}
        <label htmlFor={plainLeaf ? `${idPrefix}-${n.id}` : undefined} className={`min-w-[9rem] flex-1 basis-[9rem] break-words text-small ${isDone ? 'text-muted line-through' : 'text-ink'} ${plainLeaf ? 'cursor-pointer' : ''}`}>
          {n.name}
          {n.kind !== 'part' && <span className="text-caption text-muted no-underline"> · {kindLabel(n.kind)}</span>}
          {n.revise && isDone && <span className="text-caption text-attention no-underline" data-revise-tag> · revise</span>}
        </label>
        <span className="ml-auto flex shrink-0 items-center gap-2">
        {/* a part with parts shows how far it is, as a bar and a count (2026-09-28: "better show of progress in the task and sub task") */}
        {hasKids && leaves.length > 0 && (
          <span className="hidden h-1 w-12 shrink-0 overflow-hidden rounded-full bg-sunk sm:block" aria-hidden="true" data-part-bar={n.id}>
            <span className={`block h-1 rounded-full ${leaves.every(doneOf) ? 'bg-ok' : 'bg-ink'}`} style={{ width: `${Math.round((leaves.filter(doneOf).length / leaves.length) * 100)}%` }} />
          </span>
        )}
        <span className="shrink-0 text-caption text-muted tabular">
          {hasKids ? `${leaves.filter(doneOf).length}/${leaves.length}` : v.hours > 0 ? fmtHours(v.hours) : ''}
          {own ? ` · ${fmtDayTime(own)}` : ''}
        </span>
        {/* a session you only attend has nothing to split */}
        {onFocus && plainLeaf && !isDone && !(n.session && !(v.hours > 0)) && (
          <button type="button" onClick={() => setSplitting((x) => !x)} title="You did some of it: say what, and what is left" data-tree-split={n.id}
            className="shrink-0 rounded-chip px-1.5 py-0.5 text-caption font-semibold text-muted opacity-70 hover:bg-surface hover:text-ink group-hover:opacity-100 cursor-pointer">
            Did part
          </button>
        )}
        {!isDone && n.linkedTaskId && <HarnessLink compact courseCode={courseId} taskId={n.linkedTaskId} />}
        {onFocus && !isDone && (
          <button type="button" onClick={() => onFocus(n.id)} title={`Focus on ${n.name}`} data-tree-focus={n.id}
            className="flex shrink-0 items-center gap-1 rounded-chip px-1.5 py-0.5 text-caption font-semibold text-muted opacity-70 hover:bg-surface hover:text-ink group-hover:opacity-100 cursor-pointer">
            <Timer className="h-3.5 w-3.5" /><span className="hidden sm:inline">Focus</span>
          </button>
        )}
        </span>
      </div>
      {hasPartFacts(facts) && <PartFacts facts={facts} idPrefix={`${idPrefix}-f-${n.id}`} indent={depth * 12 + 24} onSplitTwin={(taskId) => splitTwin(toast, courseId, n, taskId, onChanged)} />}
      {splitting && <div style={{ paddingLeft: depth * 16 + 24 }}><SplitPart courseId={courseId} n={n} v={v} onChanged={onChanged} toast={toast} onClose={() => setSplitting(false)} /></div>}
      {hasKids && open && (
        <ul className="grid gap-0.5">
          {n.children.map((c, i) => <TreeRow key={c.id} courseId={courseId} n={c} v={v.children[i]} depth={depth + 1} onChanged={onChanged} onFocus={onFocus} toast={toast} idPrefix={idPrefix} ticks={ticks} names={names} rootTaskId={rootTaskId} nowMs={nowMs} />)}
        </ul>
      )}
    </li>
  );
}

/* "I DID PART OF IT" (2026-09-28, the student: "say I have done one task and did half of the other task, I can update
   the tasks and add what I did"). A part only partly done becomes two parts in one write, the same passport_update the
   study chat sends: what was done (ticked, with the hours it took) and what is left (with the hours still needed). The
   ticked hours are progress at once; the planner plans what is left; Undo puts the one part back. */
export function splitPatch(node: PNode, doneName: string, leftName: string, doneHours: number, leftHours: number): string {
  return JSON.stringify({
    type: 'passport_update', nodeId: node.id,
    tree: { id: node.id, name: node.name, kind: node.kind, children: [
      { name: doneName.trim() || `${node.name}: done so far`, kind: 'part', hours: Math.max(0.1, Math.round(doneHours * 10) / 10), hoursFrom: 'user', done: true },
      { name: leftName.trim() || `${node.name}: the rest`, kind: 'part', hours: Math.max(0.1, Math.round(leftHours * 10) / 10), hoursFrom: 'user' },
    ] },
  });
}

function SplitPart({ courseId, n, v, onChanged, toast, onClose }: { courseId: string; n: PNode; v: PView; onChanged: () => void; toast: Toast; onClose: () => void }) {
  const est = v.hours > 0 ? v.hours : 1;
  const [did, setDid] = useState('');
  const [left, setLeft] = useState('');
  const [leftH, setLeftH] = useState(String(Math.max(0.5, Math.round((est / 2) * 2) / 2)));
  const [busy, setBusy] = useState(false);
  const lh = Math.max(0.1, Number(leftH.replace(',', '.')) || 0.5);
  const dh = Math.max(0.1, est - lh);
  const save = async () => {
    setBusy(true);
    const r = await write(toast, 'passport_apply_patch', { courseId, patch: splitPatch(n, did || `${n.name}: done so far`, left || `${n.name}: the rest`, dh, lh) },
      `${n.name}: split into what you did and what is left.`, onChanged);
    setBusy(false);
    if (r) onClose();
  };
  return (
    <div className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" data-split={n.id}>
      <label className="grid gap-1 text-caption text-muted">What you did
        <input className="h-8 rounded-control border border-rule bg-surface px-2 text-small text-ink" value={did} placeholder={`e.g. exercises 1–4 of ${n.name}`} onChange={(e) => setDid(e.target.value)} data-split-did />
      </label>
      <label className="grid gap-1 text-caption text-muted">What is left
        <input className="h-8 rounded-control border border-rule bg-surface px-2 text-small text-ink" value={left} placeholder="e.g. exercises 5–8" onChange={(e) => setLeft(e.target.value)} data-split-left />
      </label>
      <label className="flex items-center gap-2 text-caption text-muted">Hours still needed
        <input className="h-8 w-20 rounded-control border border-rule bg-surface px-2 text-small text-ink tabular" inputMode="decimal" value={leftH} onChange={(e) => setLeftH(e.target.value)} data-split-hours />
        <span>of {fmtHours(est)} ({fmtHours(dh)} done)</span>
      </label>
      <div className="flex gap-2">
        <Button size="sm" variant="primary" busy={busy} onClick={save} data-split-save>Save</Button>
        <Button size="sm" variant="quiet" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/* "Update with AI": copy the item as it is, let the AI correct it (ask first, then one JSON), check the answer as a list
   of changes in words, apply. One change in the history; Undo takes it back. */
/* Hidden unless "Advanced: AI copy-paste" is on (Settings, services/aiAdvanced.ts). */
export const AiUpdatePanel: React.FC<React.ComponentProps<typeof AiUpdatePanelInner>> = (p) => (useAiAdvanced() ? <AiUpdatePanelInner {...p} /> : null);

const AiUpdatePanelInner: React.FC<{
  courseId: string; node: PNode; courseLabel: string; onChanged: () => void;
  /** What the prompt can be about: the whole course or one requirement (a choice above the receipt). */
  scopes?: { id: string; label: string; node: PNode }[];
  /** Asked from a study session: "tick what I finished" first. */
  working?: boolean;
  label?: string;
  id?: string;
  /** Shown open, without its button (a tab of its own). */
  startOpen?: boolean;
}> = ({ courseId, node: nodeIn, courseLabel, onChanged, scopes, working, label, id = 'ai-update', startOpen }) => {
  const toast = useToast();
  const [scopeId, setScopeId] = useState('');
  const node = (scopes && scopes.find((x) => x.id === scopeId)?.node) || nodeIn;
  const [raw, setRaw] = useState(false);
  const [open, setOpen] = useState(!!startOpen);
  const [reply, setReply] = useState('');
  const [diff, setDiff] = useState<UpdateDiff | null>(null);
  const [aside, setAside] = useState<{ kept: KeptDate[]; notes: string[] }>({ kept: [], notes: [] });
  const [errs, setErrs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    // the item as the screen shows it, ticks still being written included (withPendingTicks)
    try { await navigator.clipboard.writeText(updatePrompt({ node: withPendingTicks(courseId, node), courseLabel, nowMs: Date.now(), working })); toast('Copied. Paste it into your AI chat, answer its questions, then paste its answer here.'); setCopied(true); setTimeout(() => { const t = document.getElementById(`${id}-reply`); if (t) t.focus(); }, 60); }
    catch { toast('Copying was blocked; select the prompt by hand.', { tone: 'warn' }); }
  };
  const check = async (text: string = reply) => {
    if (!text.trim()) return;
    setBusy(true); setErrs([]); setDiff(null); setAside({ kept: [], notes: [] });
    const r = await callServer('passport_apply_patch', { courseId, patch: text, dryRun: true }).catch((e) => ({ status: 'error', message: e?.message }));
    setBusy(false);
    // what was not taken from the answer (Q94): dates set aside (Use it) and anything left out, said under the changes
    if (r && r.status === 'preview' && r.extra) setAside({ kept: Array.isArray(r.extra.kept) ? r.extra.kept : [], notes: Array.isArray(r.extra.notes) ? r.extra.notes : [] });
    if (r && r.status === 'preview' && r.extra && r.extra.diff) setDiff(r.extra.diff);
    else if (r && r.status === 'preview') setErrs(['That answer is not an update (type "passport_update"). Ask your AI to answer in the format of the prompt.']);
    else setErrs((r && (r.errors || [r.message])) || ['No answer from the server.']);
  };
  const apply = async () => {
    setBusy(true);
    const r = await write(toast, 'passport_apply_patch', { courseId, patch: reply }, `${node.name}: updated.`, onChanged);
    setBusy(false);
    if (r) { setReply(''); setDiff(null); setAside({ kept: [], notes: [] }); setOpen(false); setCopied(false); }
  };
  const lines = diff ? diffLines(diff) : [];
  const mark: Record<string, string> = { add: '+', remove: '−', warn: '!', change: '~' };
  /* THREE STEPS (Q16, 2026-09-29: "I hate how the update with AI things look"): copy, ask, paste; the answer is checked
     the moment it is pasted and shown change by change; nothing changes until Apply. */
  return (
    <div className="grid gap-2" id={id}>
      {!startOpen && <div>
        <Button size="sm" variant={open ? 'secondary' : 'quiet'} icon={<Sparkles className="h-4 w-4" />} onClick={() => setOpen(!open)} aria-expanded={open} data-ai-update-open>
          {label || (working ? 'Tell your AI what you did' : 'Update with AI')}
        </Button>
      </div>}
      {open && (
        <div className="pt-2" data-ai-update>
          <HarnessSetupLink courseCode={courseId} className="mb-2" />
          <Steps steps={[
            {
              title: 'Copy the prompt', done: copied,
              body: (
                <div className="grid justify-items-start gap-2.5">
                  {scopes && scopes.length > 1 && (
                    <label className="flex items-center gap-2 text-caption text-muted">About
                      <Select aria-label="What the prompt is about" className="h-8 py-0 text-small" value={scopeId || scopes[0].id} onChange={(e) => { setScopeId(e.target.value); setCopied(false); setRaw(false); }} data-ai-scope>
                        {scopes.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                      </Select>
                    </label>
                  )}
                  {/* what the prompt carries, counted from the same snapshot it prints (promptReceipt) */}
                  <ul className="grid w-full gap-0.5 rounded-control border border-rule px-3 py-2 text-caption text-muted" data-ai-receipt aria-label="What the prompt carries">
                    {promptReceipt(withPendingTicks(courseId, node)).map((l, i) => <li key={i} className="flex gap-2"><span aria-hidden="true" className="text-ok">✓</span>{l}</li>)}
                  </ul>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? <Check className="h-4 w-4" /> : <ClipboardCopy className="h-4 w-4" />} onClick={copy} data-ai-update-copy>{copied ? 'Copied. Copy again' : 'Copy the prompt'}</Button>
                    <button type="button" className="text-caption text-muted underline underline-offset-2 hover:text-ink cursor-pointer" aria-expanded={raw} onClick={() => setRaw(!raw)} data-ai-raw-toggle>{raw ? 'Hide the text' : 'Show the text'}</button>
                  </div>
                  {raw && <pre className="max-h-48 w-full overflow-auto whitespace-pre-wrap rounded-control bg-sunk p-2 text-caption text-muted" data-ai-raw>{updatePrompt({ node: withPendingTicks(courseId, node), courseLabel, nowMs: Date.now(), working })}</pre>}
                </div>
              ),
            },
            {
              title: 'Ask your AI',
              body: <p className="text-caption text-muted">Paste it into the chat that has your course material, and say {working ? 'what you did' : 'what changed or is wrong'}. It asks about what it does not know.</p>,
            },
            {
              title: 'Paste its answer', done: !!diff && diff.count > 0,
              body: (
                <div className="grid gap-2.5">
                  <Textarea rows={4} value={reply} placeholder="Paste the whole answer here"
                    onChange={(e) => { setReply(e.target.value); setDiff(null); setAside({ kept: [], notes: [] }); setErrs([]); }}
                    onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t) setTimeout(() => check(t), 0); }}
                    id={`${id}-reply`} aria-label="Your AI's answer" data-ai-update-reply />
                  {errs.length > 0 && (
                    <div className="grid gap-1 text-small" role="alert" data-ai-update-errors>
                      <p className="font-medium text-over">Not applied. Ask your AI to fix exactly these:</p>
                      <ul className="list-disc pl-5 text-muted">{errs.map((e, i) => <li key={i}>{e}</li>)}</ul>
                    </div>
                  )}
                  {diff && (
                    <ul className="grid gap-1 border-l-2 border-rule pl-3 text-small" data-ai-update-diff>
                      {lines.length ? lines.map((l, i) => (
                        <li key={i} className={`flex gap-2 ${l.tone === 'warn' ? 'font-medium text-over' : l.tone === 'remove' ? 'text-muted' : 'text-ink'}`}>
                          <span className={`w-3 shrink-0 text-center font-semibold ${l.tone === 'add' ? 'text-ok' : l.tone === 'warn' ? 'text-over' : 'text-muted'}`}>{mark[l.tone]}</span>{l.text}
                        </li>
                      )) : <li className="text-muted">Nothing would change.</li>}
                    </ul>
                  )}
                  {diff && <AiAnswerNotes courseId={courseId} kept={aside.kept} notes={aside.notes} idPrefix={id} onTaken={() => { onChanged(); void check(); }} />}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="primary" onClick={apply} disabled={!diff || !diff.count || busy} data-ai-update-apply>
                      {diff && diff.count ? `Apply ${diff.count} change${diff.count === 1 ? '' : 's'}` : 'Apply'}
                    </Button>
                    <Button size="sm" variant="quiet" onClick={() => check()} disabled={!reply.trim() || busy} busy={busy && !diff} data-ai-update-check>Check</Button>
                  </div>
                </div>
              ),
            },
          ]} />
        </div>
      )}
    </div>
  );
};
