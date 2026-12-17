import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCopy, Check, Sparkles } from 'lucide-react';
import type { Course, TaskItem } from '../../types';
import { callServer, readCached, serverReplyVerdict } from '../../services/backendBridge';
import { detectReply, packHeader } from '../../services/aiBridge';
import { diffLines, type UpdateDiff } from '../../services/passportUpdate';
import { type PNode } from '../../services/passportView';
import { researchPrompt } from '../../services/researchPrompt';
import { planPrompt } from '../../services/planImport';
import { withPendingTicks } from '../passport/WorkTree';
import { todayStr } from '../../services/addModel';
import { Sheet } from '../kit/Sheet';
import { Button, Segmented } from '../kit/Button';
import { Select, Textarea } from '../kit/Field';
import { useToast } from '../kit/Toast';
import { Steps } from '../kit/Surface';
import { courseName } from '../kit/Tags';
import { AiAnswerNotes, dayWords, keptFromWords, type KeptDate } from './AiAnswerNotes';

/* YOUR AI (student-first SF5): one place for the two directions of the copy-paste bridge.
     1. Copy for AI: what the app knows about a course (its whole plan, as the AI can correct it), or the frame for new
        material (a syllabus, an assignment list), to paste into the chat that already has the PDFs and lectures.
     2. Paste from AI: whatever it answered is recognised (services/aiBridge.ts) and goes to its existing preview; nothing
        changes until the student applies it, and every apply has an Undo in the history or on the toast. */

export interface AiSheetProps {
  open: boolean;
  onClose: () => void;
  courses: Course[];
  tasks: TaskItem[];
  /** Open on this course (a Progress card's "Copy for AI"). */
  courseId?: string | null;
  /** A pasted plan goes to Add > Paste a plan with the answer filled in (its per-row review). */
  onReviewPlan: (reply: string) => void;
  onUpdateQuantity: (taskId: string, params: Record<string, unknown>, okMsg: string) => Promise<boolean>;
  /** After a passport changed, so App re-reads the plan. */
  onChanged: () => void;
}

type Copyable = 'course' | 'item' | 'material';

export const AiSheet: React.FC<AiSheetProps> = (p) => {
  const toast = useToast();
  const [course, setCourse] = useState<string>(p.courseId || p.courses[0]?.code || '');
  // the sheet is mounted before the courses arrive: on opening, a course the student has (the asked one, else the first)
  useEffect(() => {
    if (!p.open) return;
    if (p.courseId) { setCourse(p.courseId); return; }
    setCourse((cur) => (p.courses.some((x) => x.code === cur) ? cur : p.courses[0]?.code || ''));
  }, [p.open, p.courseId, p.courses]);
  const [what, setWhat] = useState<Copyable>('course');
  const [passports, setPassports] = useState<Record<string, PNode>>({});
  useEffect(() => {
    if (!p.open) return;
    const apply = (r: any) => {
      if (r && r.status === 'success') {
        const m: Record<string, PNode> = {};
        (r.passports || []).forEach((x: any) => { m[String(x.courseId).toUpperCase()] = x.passport; });
        setPassports(m);
      }
    };
    readCached('get_passports', {}, apply).then(apply).catch(() => { /* the material prompt still works */ });
  }, [p.open]);

  const c = p.courses.find((x) => x.code === course || x.id === course) || null;
  // the course by its name (the AI sees its code too, which the course's pages carry)
  const label = c ? `${courseName(c)}${courseName(c).toUpperCase() !== c.code.toUpperCase() ? ` (${c.code})` : ''}` : course;
  const root = c ? passports[String(c.code).toUpperCase()] || null : null;
  // one piece of work: the course's requirements (Q73)
  const items = useMemo(() => (root ? root.children : []), [root]);
  const [itemId, setItemId] = useState<string>('');
  useEffect(() => { setItemId((cur) => (items.some((x) => x.id === cur) ? cur : items[0]?.id || '')); }, [items]);
  const prompt = useMemo(() => {
    const now = Date.now();
    if (what === 'material') return packHeader(label || 'several courses', now) + '\n\n' + planPrompt(p.courses, todayStr(), '', p.tasks);
    if (!c) return '';
    // as the screen shows it: a tick still being written counts (withPendingTicks, 2026-09-28)
    const live = root ? withPendingTicks(c.code, root) : null;
    if (what === 'item') {
      const it = items.find((x) => x.id === itemId);
      if (!it) return '';
      const a = it.attempts && it.attempts.length ? it.attempts[it.attempts.length - 1] : null;
      const dueMs = a ? a.date : it.dueBy;
      return researchPrompt({ scope: { kind: 'item', nodeId: it.id, name: it.name, itemKind: it.kind, due: dueMs ? new Date(dueMs).toString().slice(0, 21) : null },
        courseLabel: label, courseId: c.code, nowMs: now, root: live, header: packHeader(label, now) });
    }
    return researchPrompt({ scope: { kind: 'course' }, courseLabel: label, courseId: c.code, nowMs: now, root: live, header: packHeader(label, now) });
  }, [what, c, root, label, p.courses, p.tasks, items, itemId]);

  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [prompt]);
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(prompt); ok = true; } catch { /* the frame may block the clipboard */ }
    // blocked: show the text and select it, so Ctrl+C works (it is folded away otherwise)
    if (!ok && promptRef.current) { setShowPrompt(true); promptRef.current.hidden = false; promptRef.current.select(); try { ok = document.execCommand('copy'); } catch { ok = false; } }
    setCopied(ok);
    toast(ok ? 'Copied. Paste it into the chat that has your course material.' : 'Copying was blocked here: the text is selected, press Ctrl+C (Cmd+C).', ok ? {} : { tone: 'warn' });
  };

  // ── paste ──
  const [reply, setReply] = useState('');
  const found = useMemo(() => detectReply(reply, p.courses), [reply, p.courses]);
  const [target, setTarget] = useState<string>('');
  useEffect(() => { setTarget(found.courseId || course || ''); }, [found.courseId, found.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const [preview, setPreview] = useState<{ lines: string[]; count: number; kept?: KeptDate[]; notes?: string[] } | null>(null);
  const [errs, setErrs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPreview(null); setErrs([]); }, [reply, target]);

  const passportCall = async (dryRun: boolean) => {
    const courseId = target;
    if (found.kind === 'passport_ingest') {
      return callServer('passport_create', { courseId, payload: JSON.stringify(found.payload), ...(dryRun ? { dryRun: true } : {}) });
    }
    return callServer('passport_apply_patch', { courseId, patch: JSON.stringify(found.payload), ...(dryRun ? { dryRun: true } : {}) });
  };
  const check = async () => {
    setBusy(true); setErrs([]); setPreview(null);
    const r = await passportCall(true).catch((e) => ({ status: 'error', message: e?.message }));
    setBusy(false);
    if (r && r.status === 'preview') {
      const x = r.extra || {};
      // the known dates kept over the AI's (Q73): said, and offered
      const kept: KeptDate[] = Array.isArray(x.kept) ? x.kept : [];
      // what the answer said that was not taken (Q94): the rest applies, this is said under the changes
      const notes: string[] = Array.isArray(x.notes) ? x.notes : [];
      const keptLines = kept.filter((k) => k.keptMs).map((k) => `${k.name}: kept ${dayWords(k.keptMs as number)} (${keptFromWords(k.keptFrom)}); your AI said ${dayWords(k.aiMs)}`);
      if (x.diff) { const ls = diffLines(x.diff as UpdateDiff); setPreview({ lines: ls.map((l) => l.text), count: (x.diff as UpdateDiff).count, kept, notes }); return; }
      if (x.changes) { setPreview({ lines: x.changes.map((ch: any) => `${ch.name}: ${ch.from || 'open'} → ${ch.to}`), count: x.changes.length, notes }); return; }
      if (x.addedIds) { setPreview({ lines: keptLines.concat([`${x.addedIds.length} part${x.addedIds.length === 1 ? '' : 's'} added`]), count: x.addedIds.length, kept, notes }); return; }
      const reqs = (r.passport && r.passport.children) || [];
      const reqLine = (n: any) => `${n.name} (${n.kind})`
        + ((n.attempts || []).length && n.attempts[0].date ? ' · ' + dayWords(n.attempts[0].date) : (n.dueBy ? ' · ' + dayWords(n.dueBy) : ''))
        + (n.laterSittings && n.laterSittings.length ? ' · then ' + n.laterSittings.map((l: any) => `${l.title} ${dayWords(l.dateMs)}`).join(', ') : '')
        + ((n.children || []).length ? ` · ${n.children.length} parts` : '');
      setPreview({ lines: keptLines.concat(reqs.map(reqLine)), count: reqs.length || 1, kept: [], notes });
      return;
    }
    setErrs((r && (r.errors || [r.message])) || ['No answer from the server.']);
  };
  const apply = async () => {
    setBusy(true);
    const r = await passportCall(false).catch((e) => ({ status: 'error', message: e?.message }));
    setBusy(false);
    const v = serverReplyVerdict(r);
    toast(v.ok ? (v.message || 'Applied. It is in the course’s history, where it can be undone.') : v.message, v.ok ? {} : { tone: 'warn' });
    if (v.ok) { setReply(''); setPreview(null); p.onChanged(); }
  };
  const needsCourse = found.kind.startsWith('passport_');
  // checked as soon as it is recognised and its course is known (Q16): the Check button stays for a second look
  useEffect(() => { if (needsCourse && target && reply.trim()) check(); }, [found.kind, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showPrompt, setShowPrompt] = useState(false);
  /* THREE STEPS, ONE COLUMN (Q16, 2026-09-29): what to give it, copy it, paste its answer; the same steps as "Update
     with AI" on a piece of work, so the two AI places look alike. */
  return (
    <Sheet open={p.open} onClose={p.onClose} id="ai-sheet" title="Your AI" icon={<Sparkles className="h-4 w-4" />}
      subtitle="Your chat has the course material, the app has your dates and progress. Nothing changes until you apply it.">
      <Steps steps={[
        {
          id: 'ai-copy', title: 'What to give it',
          body: (
            <div className="grid gap-2.5">
              <Segmented label="What to give it" value={what} onChange={setWhat} options={[{ value: 'course', label: 'Whole course' }, { value: 'item', label: 'One item' }, { value: 'material', label: 'New material' }]} />
              {what !== 'material' && (
                <Select aria-label="Course" value={course} onChange={(e) => setCourse(e.target.value)} id="ai-course">
                  {p.courses.map((x) => <option key={x.id} value={x.code}>{courseName(x)}</option>)}
                </Select>
              )}
              {what === 'item' && items.length > 0 && (
                <Select aria-label="Which piece of work" value={itemId} onChange={(e) => setItemId(e.target.value)} id="ai-item">
                  {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              )}
              <p className="text-caption text-muted" id="ai-what-words">
                {what === 'material'
                  ? 'A syllabus, an assignment list or a Canvas export: paste the material in the chat after this. Its answer adds the work, with a review of every row first.'
                  : what === 'item'
                    ? (items.length ? 'Your AI researches this item: it asks for its page and every deadline (re-submissions too), checks what you already know with a few quick questions, and sizes the work to you. Every date it gives needs a quote.'
                      : 'This course has no plan yet: research the whole course first.')
                    : root ? 'Your AI researches the whole course: it asks for every page it has not seen and every deadline (re-submissions and re-exams too), checks what you already know, and sizes the work to you. Every date it gives needs a quote.'
                      : 'This course has no plan yet: your AI builds it from the course\'s pages, asking for every page and deadline it has not seen, and checks what you already know so the hours fit you.'}
              </p>
            </div>
          ),
        },
        {
          title: 'Copy it into your chat', done: copied,
          body: (
            <div className="grid justify-items-start gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant={copied ? 'secondary' : 'primary'} icon={copied ? <Check className="h-4 w-4" /> : <ClipboardCopy className="h-4 w-4" />} onClick={copy} disabled={!prompt} id="ai-copy-btn">{copied ? 'Copied' : 'Copy'}</Button>
                <button type="button" onClick={() => setShowPrompt((v) => !v)} className="text-caption font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">{showPrompt ? 'Hide' : 'Show'} what gets copied</button>
              </div>
              <textarea ref={promptRef} readOnly value={prompt} rows={8} aria-label="What to paste into your AI" id="ai-prompt" hidden={!showPrompt}
                className="w-full resize-none rounded-control border border-rule bg-sunk p-2.5 font-mono text-caption text-ink" />
            </div>
          ),
        },
        {
          id: 'ai-paste', title: 'Paste its answer', done: !!preview && preview.count > 0,
          body: (
            <div className="grid gap-2.5">
              <Textarea rows={6} value={reply} onChange={(e) => setReply(e.target.value)} id="ai-reply" aria-label="Your AI's answer"
                placeholder="Paste the whole answer here (words around it are fine)" />
              {reply.trim() && (
                found.kind === 'unknown'
                  ? <p className="text-small text-over" role="alert" id="ai-unknown">{found.reason}</p>
                  : <p className="text-small font-medium text-ink" id="ai-kind" data-kind={found.kind}>{found.label}</p>
              )}
              {needsCourse && (
                <Select aria-label="Which course" value={target} onChange={(e) => setTarget(e.target.value)} id="ai-target">
                  <option value="">Which course is it for?</option>
                  {p.courses.map((x) => <option key={x.id} value={x.code}>{courseName(x)}</option>)}
                </Select>
              )}
              {found.kind === 'progress' && (
                <p className="text-small text-muted" id="ai-progress-retired">
                  Counts (pages, exercises) are no longer tracked: progress is the ticked checklist. Ask your AI for a checklist
                  update instead ("Update with AI" on the work's checklist), or tick the parts yourself.
                </p>
              )}
              {errs.length > 0 && (
                <div className="grid gap-1 text-small" role="alert" id="ai-errors">
                  <p className="font-medium text-over">Not applied. Ask your AI to fix exactly these:</p>
                  <ul className="list-disc pl-5 text-muted">{errs.map((e, i) => <li key={i}>{e}</li>)}</ul>
                </div>
              )}
              {preview && (
                <ul className="grid gap-1 border-l-2 border-rule pl-3 text-small text-ink" id="ai-preview">
                  {preview.lines.length ? preview.lines.slice(0, 40).map((l, i) => <li key={i}>{l}</li>) : <li className="text-muted">Nothing would change.</li>}
                </ul>
              )}
              {/* YOUR DATES ARE KEPT (Q73, Q74), AND NOTHING IS SILENTLY DROPPED (Q94): a date the AI gave against yours, Canvas's or
                  the timetable's, or without the words for it, was not used and is one tap from being yours; whatever else was
                  left out is said. A new course has no items yet to take a date (its kept dates are in the lines above). */}
              {preview && ((preview.kept && preview.kept.length > 0) || (preview.notes && preview.notes.length > 0)) && (
                <AiAnswerNotes courseId={target} kept={found.kind === 'passport_ingest' ? [] : (preview.kept || [])} notes={preview.notes || []} idPrefix="ai"
                  onTaken={() => { p.onChanged(); check(); }} />
              )}
              <div className="flex flex-wrap items-center gap-2">
                {found.kind === 'plan' && <Button variant="primary" id="ai-review-plan" onClick={() => p.onReviewPlan(reply)}>Review and add</Button>}
                {needsCourse && <Button variant="primary" id="ai-apply" onClick={apply} disabled={!preview || !preview.count || busy}>{preview && preview.count ? `Apply ${preview.count} change${preview.count === 1 ? '' : 's'}` : 'Apply'}</Button>}
                {needsCourse && <Button variant="quiet" id="ai-check" onClick={check} disabled={!target || busy} busy={busy && !preview}>Check</Button>}
              </div>
            </div>
          ),
        },
      ]} />
    </Sheet>
  );
};
