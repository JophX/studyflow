import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DueEditor } from './DueEditor';
import { ExamAnswers, EXAM_REASON_WORDS, type ExamAnswer } from './ExamAnswers';
import { Play, Plus, Check, Minus, Trash2, Mail, MessageCircleQuestion, ChevronDown, ChevronRight, GraduationCap, Stamp, Timer, CalendarClock, Crosshair, SkipForward, Undo2, BookOpenCheck } from 'lucide-react';
import type { Course, StudyBlock, TaskItem } from '../../types';
import { callServer, readCached, serverError } from '../../services/backendBridge';
import { groupWork, summarize, examPhases, currentPhase, WorkFilter, WorkGroupKey, entriesOf, keepRequirementsTogether, workByDate, memberLabel, nextMoment, reqKeyOf,
  type WorkEntry, type WorkCard, type ReqSession, type Moment } from '../../services/workModel';
import { readDeviceNote, writeDeviceNote } from '../../services/deviceNotes';
import { harnessStudyUrl, openHarness, readHarnessBase } from '../../services/harnessLink';
import { courseOf, fmtMin, fmtDaysLeft, fmtDue, paceOf } from '../../services/todayModel';
import { fmtHours } from '../../services/pace';
import { KINDS, phaseStyle } from '../../services/kinds';
/** A change to a task (update_task): its date, its kind, its chunk length. */
export type UpdateQuantity = (taskId: string, params: Record<string, unknown>, okMsg: string) => Promise<boolean>;
import { Page, Surface, SectionHeader, EmptyState } from '../kit/Surface';
import { Button, Segmented } from '../kit/Button';
import { CourseChip, courseName } from '../kit/Tags';
import { Meter } from '../kit/Meter';
import { Input } from '../kit/Field';
import { Menu } from '../kit/Menu';
import { RequirementMeta } from '../kit/RequirementMeta';
import { RequirementSheet } from '../progress/RequirementSheet';
import { toRowView, paceFromProgress, type ProgressReply, type RowView, type Pace } from '../../services/progressModel';
import { WorkTree, AiUpdatePanel, leavesOf, ownShare, write } from '../passport/WorkTree';
import { useToast } from '../kit/Toast';
import { RankMark } from '../kit/StepBits';
import { PassportSheet } from '../passport/PassportSheet';
import { namesOf, ownPages, innerPageCount, type PNode, type PView, type PLink } from '../../services/passportView';
import { LinkList } from '../passport/PartFacts';
import { waitingItems, type WaitingItem } from '../../services/waitingModel';
import type { FitView } from '../../services/fitModel';

/* A task's passport item: the task in Work and the item in its course passport are one piece of work (linked by the
   server, passport_state.js). Work shows what it takes (the item's parts), lets them be ticked and focused on. */
/** Where a focus ends: the work's own date, another date (an exam's sitting), or when the student stops it. */
export type LeanEnd = { until: 'due' | 'open' } | { untilMs: number };

export interface LinkedItem { courseId: string; node: PNode; view: PView; names?: Record<string, string> }

/** Every passport item that stands for a task, by task id. */
function linkedItems(passports: { courseId: string; passport: PNode; view: PView }[]): Record<string, LinkedItem> {
  const out: Record<string, LinkedItem> = {};
  passports.forEach((p) => {
    const names = namesOf(p.passport);
    const walk = (n: PNode, v: PView) => { if (n.linkedTaskId) out[n.linkedTaskId] = { courseId: p.courseId, node: n, view: v, names }; n.children.forEach((c, i) => walk(c, v.children[i])); };
    walk(p.passport, p.view);
  });
  return out;
}

/** Focus's key for an item: its task when it has one (Focus lists it as the task), else the item itself. */
export const focusKeyFor = (courseId: string, n: PNode) => (n.linkedTaskId ? 'task:' + n.linkedTaskId : `pp:${courseId}:${n.id}`);

/* Ticking a linked task done in Work says so in the passport too: a part is done, an assignment handed in, a lab's
   work done. An exam is not passed by a tick here: that stays the student's own record in its passport. */
const HAND_STEP: Record<string, string> = { assignment: 'submitted', home_exam: 'submitted', lab: 'worked' };

/* Work: everything you owe, grouped by whether it fits (the planner's own verdict): Won't fit, Tight, On track. Each
   row says how much is left, by when, and how much a day that takes, with the moves that change the answer. */

interface WorkViewProps {
  tasks: TaskItem[];
  courses: Course[];
  studyBlocks: StudyBlock[];
  onTaskDone: (id: string, done: boolean) => void;
  onAdjustHours: (id: string, deltaHours: number) => void;
  onDeleteTask: (id: string) => void;
  /** "Do today": the task gets the first claim on today's free time (do_today). */
  onDoToday?: (id: string) => void;
  /** "Lean in": focus on this work for some days (lean_in); it has the first claim on them. */
  onLeanIn?: (id: string, end: LeanEnd) => void;
  onStopLean?: (id: string) => void;
  /** Skip any work (skip_task), or bring it back (restore). */
  onSkipTask?: (id: string, restore?: boolean) => void;
  onAdd: () => void;
  onToast: (msg: string) => void;
  onUpdateQuantity: UpdateQuantity;
  /** Open Focus on a piece of work (a Focus chooser key: "task:<id>" or "pp:<course>:<item>"). */
  onFocusPick?: (key: string) => void;
  /** The exam plan (X6): not my exam, the resit, passed, failed, didn't sit, reopen. */
  onExamAnswer?: (taskId: string, answer: ExamAnswer) => void;
  /** "Not an exam": the student's word on the title (set_item_kind); its exam preparation goes. */
  onNotExam?: (task: TaskItem) => void;
  /** Open on this task (from a study block or Focus): filters cleared, its row open and scrolled to. */
  openTaskId?: string | null;
  onOpened?: () => void;
  /** which days are over (Q92): said once, on the red group, with the decision one tap away */
  fit?: FitView | null;
  onOpenFit?: () => void;
  /** work that waits for the red work (Q91): the day it starts (scheduling_engine.js outlook.waits) */
  waits?: Record<string, number> | null;
}

/* Q101: the list by status (pace groups) or by date (what comes first: a planned block, when it opens, its date). It
   replaced a "due within 48 h / 7 days" filter that read deadlines only, so a week of planned work read as nothing. */
type WorkOrder = 'status' | 'date';

const FILTERS: { value: WorkFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'exam', label: 'Exams' },
  { value: 'assignment', label: 'Assignments' },
  { value: 'reading', label: 'Reading' },
  { value: 'exercise', label: 'Exercises' },
];

// the dot beside a group's name (literal classes, so the build keeps them)
const GROUP_DOT: Record<WorkGroupKey, string> = {
  overdue: 'bg-attention', infeasible: 'bg-over', crunch: 'bg-attention', on_track: 'bg-ok', undated: 'bg-faint', moved: 'bg-faint', done: 'bg-faint',
};
const GROUP_TONE: Record<WorkGroupKey, string> = {
  overdue: 'text-attention',
  infeasible: 'text-attention',
  crunch: 'text-attention',
  on_track: 'text-ok',
  undated: 'text-muted',
  moved: 'text-muted',
  done: 'text-muted',
};

export const WorkView: React.FC<WorkViewProps> = (p) => {
  const nowMs = Date.now();
  const [filter, setFilter] = useState<WorkFilter>('all');
  const [courseId, setCourseId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [order, setOrderState] = useState<WorkOrder>(() => { try { return readDeviceNote('work_order') === 'status' ? 'status' : 'date'; } catch { return 'date'; } });
  const setOrder = (o: WorkOrder) => { setOrderState(o); try { writeDeviceNote('work_order', o); } catch { /* the choice holds for this visit */ } };
  /* THE SAME NUMBERS AS PROGRESS (Q17, 2026-09-29): Work used to judge each task alone ("On track") while Progress
     judged the finished plan ("57% ready"); the two contradicted each other. Work now reads get_progress too: its
     groups and its rows come from that one projection, and a task without one falls back to its own pace. */
  const [prog, setProg] = useState<ProgressReply | null>(null);
  const applyProg = useCallback((r: any) => { if (r && r.status === 'success') setProg(r as ProgressReply); }, []);
  const progDrawn = useRef(false);
  useEffect(() => {
    if (progDrawn.current) { callServer('get_progress', { days: 28 }).then(applyProg).catch(() => {}); return; }
    readCached('get_progress', { days: 28 }, applyProg).then((r) => { progDrawn.current = true; applyProg(r); }).catch(() => {});
  }, [applyProg, p.tasks]);
  const reqOf = useMemo(() => {
    const m: Record<string, RowView> = {};
    const paces: Record<string, Pace> = {};
    if (prog) prog.courses.forEach((c) => c.requirements.concat(c.work).forEach((r) => {
      if (!r.taskId) return;
      m[r.taskId] = toRowView(r, nowMs);
      const pc = paceFromProgress(r);
      if (pc !== 'unknown') paces[r.taskId] = pc;
    }));
    return { rows: m, paces };
  }, [prog]);
  // a requirement's tasks (its own and its steps) stand together, in the most urgent group of them (Q101)
  const groups = useMemo(() => keepRequirementsTogether(groupWork(p.tasks, filter, courseId, nowMs, reqOf.paces)), [p.tasks, filter, courseId, reqOf]);
  const sum = useMemo(() => summarize(p.tasks, Date.now(), reqOf.paces), [p.tasks, reqOf]);
  const exams = useMemo(
    () => p.tasks.filter((t) => !t.isDone && t.category === 'exam' && (!courseId || t.courseId === courseId))
      .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime()),
    [p.tasks, courseId],
  );
  const activeCourses = p.courses.filter((c) => p.tasks.some((t) => t.courseId === c.id));

  const [passports, setPassports] = useState<{ courseId: string; passport: PNode; view: PView }[]>([]);
  /* Opening Work draws the checklists from the last copy at once (readCached) and refreshes; after a change made here
     (a tick, an AI update) the read goes to the server, so a stale copy never overrules the change just made. */
  const applyPassports = useCallback((r: any) => { if (r && r.status === 'success') setPassports(r.passports || []); }, []);
  const loadPassports = useCallback(() => callServer('get_passports', {}).then(applyPassports).catch(() => { /* Work stands without them */ }), [applyPassports]);
  /* Only the FIRST draw comes from the cache. The tasks change after every write (App re-reads them), and drawing the
     cached copy again then showed the checklists from before the write for the seconds the fresh read took (2026-09-29:
     two parts ticked, both shown unticked again, "only one gets sent"). Once drawn, a refresh goes to the server. */
  const drawn = useRef(false);
  useEffect(() => {
    if (drawn.current) { loadPassports(); return; }
    readCached('get_passports', {}, applyPassports).then((r) => { drawn.current = true; applyPassports(r); }).catch(() => {});
  }, [applyPassports, loadPassports, p.tasks]);
  const linked = useMemo(() => linkedItems(passports), [passports]);
  /* every requirement's sessions (a workshop, a seminar), by its card's key, so a card shows them in its sequence (Q101) */
  const sessionsByReq = useMemo(() => {
    const out: Record<string, ReqSession[]> = {};
    passports.forEach((pp) => (pp.passport.children || []).forEach((req, ri) => {
      // the node and its view side by side: the view says its rank (Q115, one definition on the server)
      const walk = (n: PNode, v: PView | undefined) => {
        if (n.session && n.session.startMs) (out[`${String(pp.courseId).toUpperCase()}|${req.id}`] = out[`${String(pp.courseId).toUpperCase()}|${req.id}`] || [])
          .push({ name: n.name, startMs: n.session.startMs, endMs: n.session.endMs, where: n.session.where || null,
            courseId: pp.courseId, nodeId: n.id, mandatory: !!n.mandatory, attendance: n.attendance || null, need: v && v.need ? v.need : undefined,
            settled: n.state === 'done' || (n.attendance === 'missed' && !n.mandatory), substitute: n.substitute || null });
        (n.children || []).forEach((c, i) => walk(c, v && v.children ? v.children[i] : undefined));
      };
      walk(req, pp.view && pp.view.children ? pp.view.children[ri] : undefined);
    }));
    return out;
  }, [passports]);
  /* every requirement's node by its card's key (Q106: the card says what it is and its pages) */
  const reqNodes = useMemo(() => {
    const out: Record<string, PNode> = {};
    passports.forEach((pp) => (pp.passport.children || []).forEach((req) => { out[`${String(pp.courseId).toUpperCase()}|${req.id}`] = req; }));
    return out;
  }, [passports]);
  const dateSections = useMemo(() => (order === 'date' ? workByDate(p.tasks, filter, courseId, nowMs, p.studyBlocks, sessionsByReq) : []),
    [order, p.tasks, filter, courseId, p.studyBlocks, sessionsByReq]); // eslint-disable-line react-hooks/exhaustive-deps
  /* WAITING FOR RESULTS (Q87): handed in or sat, no result yet. Not "done": its own folded list, from the passports (so a
     hand-in with no task behind it is here too), and the result is one tap when it comes. Done recently keeps what is
     really finished. */
  const waiting = useMemo(() => waitingItems(passports), [passports]);
  const waitingTask = useMemo(() => new Set(waiting.map((w) => w.taskId).filter((x): x is string => !!x)), [waiting]);
  const doneAll = groups.find((g) => g.key === 'done');
  // a duplicate the planner merged into its real work is not something the student did (Q90): never listed, never reopened
  const done = doneAll ? { ...doneAll, items: doneAll.items.filter((t) => !waitingTask.has(t.id) && t.completedReason !== 'merged') } : doneAll;
  const [showWaiting, setShowWaiting] = useState(false);
  const [resultBusy, setResultBusy] = useState<string | null>(null);
  const recordResult = async (w: WaitingItem, step: 'passed' | 'komplettering' | 'failed', said: string) => {
    setResultBusy(w.nodeId);
    try {
      const res = await callServer('passport_record_step', { courseId: w.courseId, nodeId: w.nodeId, step, attempt: w.attempt });
      const err = serverError(res);
      p.onToast(err ? 'Not saved: ' + err : `${w.name}: ${said}.`);
      if (!err) loadPassports();
    } catch (e: any) {
      p.onToast('Not saved: ' + (e?.message || 'check the connection.'));
    } finally { setResultBusy(null); }
  };
  const [passportOf, setPassportOf] = useState<{ course: Course; nodeId: string } | null>(null);

  /* Opened on one task: nothing may hide it (filters back to all, done work shown if it is done), then its row opens
     and is scrolled to once it is drawn. */
  const [spotlight, setSpotlight] = useState<string | null>(null);
  useEffect(() => {
    if (!p.openTaskId) return;
    const want = p.tasks.find((t) => t.id === p.openTaskId);
    setFilter('all'); setCourseId(null);
    if (want && want.isDone) setShowDone(true);
    setSpotlight(p.openTaskId);
    p.onOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.openTaskId]);
  useEffect(() => {
    if (!spotlight) return;
    const el = document.querySelector(`[data-task="${CSS.escape(spotlight)}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setSpotlight(null), 2500);
    return () => clearTimeout(t);
  }, [spotlight]);

  const onDone = async (t: TaskItem) => {
    p.onTaskDone(t.id, true);
    const it = linked[t.id];
    if (!it) return;
    const step = !it.node.children.length && !it.node.attempts ? 'done' : HAND_STEP[it.node.kind];
    if (!step) return;
    const a = it.node.attempts && it.node.attempts.length ? it.node.attempts[it.node.attempts.length - 1].n : undefined;
    await callServer('passport_record_step', { courseId: it.courseId, nodeId: it.node.id, step, attempt: a }).catch(() => {});
    loadPassports();
  };

  const renderRow = (t: TaskItem, extra: { label?: string; moment?: Moment | null; metaInHeader?: boolean } = {}) => (
    <WorkRow key={t.id} t={t} label={extra.label} moment={extra.moment} metaInHeader={extra.metaInHeader} spotlit={spotlight === t.id} startOpen={p.openTaskId === t.id || spotlight === t.id} course={courseOf(p.courses, t.courseId)} nowMs={nowMs} tasks={p.tasks} blocks={p.studyBlocks} onUpdateQuantity={p.onUpdateQuantity}
      onDone={() => onDone(t)} onHours={(d) => p.onAdjustHours(t.id, d)} onDelete={() => p.onDeleteTask(t.id)} onToast={p.onToast}
      onDoToday={p.onDoToday ? () => p.onDoToday!(t.id) : undefined}
      onLeanIn={p.onLeanIn ? (end) => p.onLeanIn!(t.id, end) : undefined}
      onStopLean={p.onStopLean ? () => p.onStopLean!(t.id) : undefined}
      onSkipTask={p.onSkipTask ? (restore) => p.onSkipTask!(t.id, restore) : undefined}
      item={linked[t.id]} req={reqOf.rows[t.id]} waitsFrom={p.waits && typeof p.waits[t.id] === 'number' ? p.waits[t.id] : undefined} onItemChanged={loadPassports} onFocusPick={p.onFocusPick} onExamAnswer={p.onExamAnswer} onNotExam={p.onNotExam ? () => p.onNotExam!(t) : undefined}
      onOpenPassport={(it) => setPassportOf({ course: p.courses.find((c) => c.code.toUpperCase() === it.courseId) || ({ id: it.courseId, code: it.courseId, name: it.courseId } as Course), nodeId: it.node.id })} />
  );

  /* ONE CARD PER REQUIREMENT (Q101): its tasks and sessions in the order the student meets them, each saying when, under
     one header that says what it is and how far it is (the requirement's own numbers, as Progress has them). By date a
     card is cut by section and its header says how much of it is here ("2 of 5 today"). */
  const momentOf = (t: TaskItem) => nextMoment(t, p.studyBlocks, nowMs);
  const renderSession = (s: ReqSession, m: Moment) => <MomentLine key={'s' + s.startMs + s.name} s={s} m={m} nowMs={nowMs} onChanged={loadPassports} />;
  const renderCard = (c: WorkCard, here?: string) => {
    const course = courseOf(p.courses, c.courseId);
    const row = c.itemTaskId ? reqOf.rows[c.itemTaskId] : undefined;
    const fr = row ? Math.round(row.fraction * 100) : null;
    const whole = c.tasksOpen + c.sessionsAhead;
    const counts = `${c.tasksOpen} to do${c.sessionsAhead ? ` · ${c.sessionsAhead} session${c.sessionsAhead === 1 ? '' : 's'}` : ''}`;
    return (
      <div key={c.key + (here || '')} data-card={c.key} className="grid">
        {here ? (
          /* by date the same requirement can stand in several sections: there its header only says whose these lines are */
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-4 pt-3 pb-2">
            <span className="text-body font-semibold text-ink" data-card-label>{c.label}</span>
            <CourseChip course={course} />
            <span className="text-caption text-muted tabular" data-card-count>{c.lines.length < whole ? `${c.lines.length} of ${whole} ${here}` : counts}</span>
          </div>
        ) : (
          <div className="grid gap-1 px-4 pt-3 pb-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-body font-semibold text-ink" data-card-label>{c.label}</span>
              {fr !== null && <span className="text-caption text-muted tabular">{fr}% done</span>}
            </div>
            {c.detail && <span className="text-small text-muted" data-card-detail>{c.detail}</span>}
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
              <CourseChip course={course} />
              <span className="tabular" data-card-count>{counts}</span>
            </span>
            <CardAbout node={reqNodes[c.key] || null} taskUrl={c.itemTaskId ? (p.tasks.find((x) => x.id === c.itemTaskId) || {} as TaskItem).url : undefined} />
            {/* the requirement's own line (how far, the forecast) once, here, not under its "The rest of" row (Q104) */}
            {row && <RequirementMeta row={row} />}
          </div>
        )}
        <div className="ml-4 divide-y divide-rule border-l-2 border-rule">
          {c.lines.map((l) => ('session' in l ? renderSession(l.session, l.moment)
            : renderRow(l.task, { label: memberLabel(l.task, c.label, c.tasksOpen > 1), moment: l.moment, metaInHeader: !here && !!row && l.task.id === c.itemTaskId })))}
        </div>
      </div>
    );
  };
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const renderEntries = (entries: WorkEntry[], byDate: boolean, here?: string) => entries.map((e) => ('card' in e ? (e.card.folded && !unfolded[e.card.key + '|' + here] ? (
    /* the rest of a requirement that is already in view above: one line, opened with a tap (design round 4) */
    <button key={e.card.key + '|' + here} type="button" onClick={() => setUnfolded((u) => ({ ...u, [e.card.key + '|' + here]: true }))} data-card-folded={e.card.key}
      className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-small text-muted hover:bg-sunk hover:text-ink cursor-pointer">
      <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate"><span className="font-medium text-ink">{e.card.label}</span>{courseOf(p.courses, e.card.courseId) ? ` · ${courseName(courseOf(p.courses, e.card.courseId))}` : ''}</span>
      <span className="ml-auto shrink-0 tabular">+ {e.card.folded.count} later step{e.card.folded.count === 1 ? '' : 's'}{e.card.folded.fromMs ? `, ${fmtDayShort(e.card.folded.fromMs)}${e.card.folded.toMs > e.card.folded.fromMs + 86400000 ? `–${fmtDayShort(e.card.folded.toMs)}` : ''}` : ''}</span>
    </button>
  ) : renderCard(e.card, here)) : 'parent' in e ? (
    <div key={e.parent.key} data-unit={e.parent.label}>
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="text-body font-semibold">{e.parent.label}</span>
        <span className="text-caption text-muted">
          {e.parent.partsDone} of {e.parent.partsTotal} parts done · {Math.round(e.parent.progress * 100)}% · {e.parent.hoursLeft} h left
        </span>
      </div>
      <div className="h-1 bg-rule"><div className="h-1 bg-ok" style={{ width: `${Math.round(e.parent.progress * 100)}%` }} /></div>
      <div className="divide-y divide-rule pl-4 border-l-2 border-rule ml-4">
        {e.parent.items.map((t) => renderRow(t, { moment: byDate ? momentOf(t) : undefined }))}
      </div>
    </div>
  ) : renderRow(e.task, { moment: byDate ? momentOf(e.task) : undefined })));

  return (
    <Page
      id="work-view"
      title="Work"
      /* what is open is the cards you see (a requirement is one), the hours are what is left; the red counts belong to
         By status, where they are the groups' own headers (design round 4: the first line was a row of red) */
      subtitle={<>{new Set(p.tasks.filter((t) => !t.isDone).map((t) => reqKeyOf(t) || t.id)).size} open · {fmtHours(sum.hoursLeft * 60)} left
        {order === 'status' && sum.infeasible > 0 && <span className="text-over"> · {sum.infeasible} won’t fit</span>}
        {order === 'status' && sum.crunch > 0 && <span className="text-attention"> · {sum.crunch} tight</span>}</>}
      right={<Button id="work-add-btn" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={p.onAdd}>Add work</Button>}
    >
      <>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Filter" value={filter} options={FILTERS} onChange={setFilter} size="md" />
        <Segmented label="Order" value={order} onChange={setOrder} options={[{ value: 'status', label: 'By status' }, { value: 'date', label: 'By date' }]} size="md" />
        {activeCourses.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {/* which filter is on is said to assistive tech too (aria-pressed), not only by colour */}
            <button type="button" aria-pressed={!courseId} onClick={() => setCourseId(null)} className={`rounded-full border px-2.5 py-1 text-caption font-medium cursor-pointer ${!courseId ? 'border-ink bg-ink text-on-ink' : 'border-rule text-muted hover:text-ink'}`}>All courses</button>
            {activeCourses.map((c) => (
              <button key={c.id} type="button" aria-pressed={courseId === c.id} onClick={() => setCourseId(courseId === c.id ? null : c.id)}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption font-medium cursor-pointer ${courseId === c.id ? 'border-ink bg-ink text-on-ink' : 'border-rule text-muted hover:text-ink'}`}>
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: c.color }} />{courseName(c)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 content-start gap-5">
          {/* the days that are over, said once whatever the order (design round 4): the red group says it in By status */}
          {order === 'date' && p.fit && p.fit.crunch && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-l-[3px] border-attention py-0.5 pl-3" data-work-crunch>
              <p className="min-w-[min(100%,16rem)] flex-1 text-small text-ink">
                <span className="font-semibold">{p.fit.crunch.headline}.</span>{p.fit.crunch.need ? <span className="text-muted"> {p.fit.crunch.need}</span> : null}
              </p>
              {p.onOpenFit && <Button size="sm" onClick={p.onOpenFit} data-work-crunch-open>Choose what changes</Button>}
            </div>
          )}
          {order === 'date' && dateSections.map((sec) => (
            <section key={sec.key} className="grid gap-2" data-date-section={sec.key}>
              <h2 className="flex items-center gap-2 text-small font-semibold text-ink">{sec.title}<span className="font-normal text-muted tabular">{sec.count}</span></h2>
              <Surface pad={false} className="divide-y divide-rule">{renderEntries(sec.entries, true, sec.here)}</Surface>
            </section>
          ))}
          {groups.filter((g) => g.key !== 'done' && g.items.length > 0 && (order === 'status' || g.key === 'moved')).map((g) => g.key === 'moved' ? (
            /* exams the student is not sitting this time stay in view with the reason: their answer registered */
            <section key={g.key} className="grid gap-2" data-group={g.key}>
              <h2 className="flex items-center gap-2 text-small font-semibold text-ink"><span className="h-2 w-2 rounded-full bg-faint" aria-hidden="true" />{g.title}<span className="font-normal text-muted tabular">{g.items.length}</span></h2>
              <Surface pad={false} className="divide-y divide-rule">
                {g.items.map((t) => (
                  <div key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5" data-task={t.id} data-moved>
                    <span className="min-w-0 flex-1 text-small"><span className="font-medium text-ink">{t.reqLabel || t.title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption text-muted" data-exam-note><CourseChip course={courseOf(p.courses, t.courseId)} className="!font-normal" /><span>{t.examNote || EXAM_REASON_WORDS[t.completedReason || ''] || t.completedReason}</span><span className="tabular">{new Date(t.dueDate).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span></span></span>
                    {p.onExamAnswer && <Button size="sm" variant="quiet" data-exam-reopen onClick={() => p.onExamAnswer!(t.id, 'reopen')}>Sit this one after all</Button>}
                  </div>
                ))}
              </Surface>
            </section>
          ) : (
            <section key={g.key} className="grid gap-2" data-group={g.key}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="flex shrink-0 items-center gap-2 whitespace-nowrap text-small font-semibold text-ink">
                  <span className={`h-2 w-2 rounded-full ${GROUP_DOT[g.key]}`} aria-hidden="true" />{g.title}<span className="font-normal text-muted tabular">{g.items.length}</span>
                </h2>
                <p className="hidden text-caption text-faint sm:block">{g.hint}</p>
              </div>
              {/* WHICH DAYS ARE OVER (Q92): the red group says why once, on every width, instead of only colouring rows */}
              {g.key === 'infeasible' && p.fit && p.fit.crunch && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-l-[3px] border-attention py-0.5 pl-3" data-work-crunch>
                  <p className="min-w-[min(100%,16rem)] flex-1 text-small text-ink">
                    <span className="font-semibold">{p.fit.crunch.headline}.</span>{p.fit.crunch.need ? <span className="text-muted"> {p.fit.crunch.need}</span> : null}
                  </p>
                  {p.onOpenFit && <Button size="sm" onClick={p.onOpenFit} data-work-crunch-open>Choose what changes</Button>}
                </div>
              )}
              <Surface pad={false} className="divide-y divide-rule">
                {renderEntries(entriesOf(g.items, p.tasks, sessionsByReq, p.studyBlocks, nowMs), false)}
              </Surface>
            </section>
          ))}
          {groups.every((g) => g.key === 'done' || g.items.length === 0) && (
            <Surface><EmptyState title="Nothing open here." detail="Add a deadline, a reading or an exam and the planner books the time." action={<Button onClick={p.onAdd} icon={<Plus className="h-4 w-4" />}>Add work</Button>} /></Surface>
          )}
          {waiting.length > 0 && (
            <section className="grid gap-2" id="work-waiting">
              <button type="button" onClick={() => setShowWaiting((v) => !v)} aria-expanded={showWaiting} className="flex items-center gap-1 text-small font-semibold text-muted hover:text-ink cursor-pointer">
                {showWaiting ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} Waiting for results · {waiting.length}
              </button>
              {showWaiting && (
                <Surface pad={false} className="divide-y divide-rule">
                  {waiting.map((w) => {
                    const c = p.courses.find((x) => x.code.toUpperCase() === w.courseId.toUpperCase() || x.id === w.courseId);
                    const sat = w.kind === 'exam';
                    return (
                      <div key={w.courseId + ':' + w.nodeId} className="grid gap-2 px-4 py-2.5" data-waiting={w.nodeId}>
                        <span className="min-w-0 text-small"><span className="font-medium text-ink">{w.name}</span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption text-muted">
                            {c ? <CourseChip course={c} className="!font-normal" /> : <span>{w.courseId}</span>}
                            <span>{sat ? 'Sat' : 'Handed in'}{w.sinceMs ? ' ' + new Date(w.sinceMs).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''}: waiting for the result</span>
                          </span>
                        </span>
                        <span className="flex flex-wrap gap-2">
                          <Button size="sm" variant="secondary" disabled={resultBusy === w.nodeId} onClick={() => recordResult(w, 'passed', 'passed')}>Passed</Button>
                          {!sat && <Button size="sm" variant="quiet" disabled={resultBusy === w.nodeId} onClick={() => recordResult(w, 'komplettering', 'needs a completion')}>Needs a completion</Button>}
                          <Button size="sm" variant="quiet" disabled={resultBusy === w.nodeId} onClick={() => recordResult(w, 'failed', 'not passed')}>Not passed</Button>
                        </span>
                      </div>
                    );
                  })}
                </Surface>
              )}
            </section>
          )}
          {done && done.items.length > 0 && (
            <section className="grid gap-2">
              <button type="button" onClick={() => setShowDone((v) => !v)} className="flex items-center gap-1 text-small font-semibold text-muted hover:text-ink cursor-pointer">
                {showDone ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} Done recently · {done.items.length}
              </button>
              {showDone && (
                <Surface pad={false} className="divide-y divide-rule">
                  {done.items.map((t) => (
                    <div key={t.id} className="flex items-center gap-3 px-4 py-2.5">
                      <button type="button" onClick={() => (t.completedReason && p.onExamAnswer ? p.onExamAnswer(t.id, 'reopen') : p.onTaskDone(t.id, false))} aria-label="Reopen" className="flex h-5 w-5 items-center justify-center rounded-full bg-ok text-on-ink cursor-pointer"><Check className="h-3 w-3" /></button>
                      <span className="flex-1 text-small text-muted"><span className="line-through">{t.title}</span>
                        {t.completedReason && <span className="ml-2 text-caption" data-exam-reason={t.completedReason}>{EXAM_REASON_WORDS[t.completedReason] || t.completedReason}</span>}</span>
                    </div>
                  ))}
                </Surface>
              )}
            </section>
          )}
        </div>

        <aside className="grid content-start gap-5">
          <Surface className="grid gap-4" id="work-exams">
            <SectionHeader title="Exam run-ups" />
            {exams.length === 0 && <p className="text-small text-muted">No exams yet. Add one and the planner builds a phased run-up: concept review, problem sets, past exams, then a rest day.</p>}
            {exams.map((x) => <ExamRunup key={x.id} t={x} course={courseOf(p.courses, x.courseId)} blocks={p.studyBlocks} nowMs={nowMs} />)}
          </Surface>
        </aside>
      </div>
      </>
      {passportOf && <PassportSheet course={passportOf.course} focusNodeId={passportOf.nodeId} onClose={() => { setPassportOf(null); loadPassports(); }} />}
    </Page>
  );
};

function ExamRunup({ t, course, blocks, nowMs }: { t: TaskItem; course?: Course; blocks: StudyBlock[]; nowMs: number }) {
  const phases = examPhases(t, blocks);
  const total = Math.max(1, t.totalChunks || 1);
  const dueMs = new Date(t.dueDate).getTime();
  const fmtD = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
  return (
    <div className="grid gap-2" data-exam={t.id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-start gap-1.5 text-small font-semibold text-ink"><GraduationCap className="mt-0.5 h-4 w-4 shrink-0" style={{ color: KINDS.exam.hex }} /><span className="min-w-0">{t.reqLabel || t.title}{t.reqLabel && t.reqDetail ? <span className="block text-caption font-normal text-muted">{t.reqDetail}</span> : null}</span></p>
          <p className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
            <CourseChip course={course} />
            {isFinite(dueMs) ? new Date(dueMs).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + fmtDaysLeft((dueMs - nowMs) / 86400000) : 'no date'}
          </p>
        </div>
        <span className="grid shrink-0 justify-items-end">
          {isFinite(dueMs) && dueMs > nowMs && <span className="text-small font-semibold tabular text-ink" data-countdown>{Math.floor((dueMs - nowMs) / 86400000)}d {Math.floor(((dueMs - nowMs) % 86400000) / 3600000)}h</span>}
          <span className="text-caption font-medium text-muted">{currentPhase(t)}</span>
        </span>
      </div>
      <div className="relative flex h-2 overflow-hidden rounded-full bg-sunk">
        {phases.map((ph, i) => <div key={ph.name} style={{ width: `${ph.share * 100}%`, ...phaseStyle(i), opacity: 0.35 }} />)}
        <div className="absolute inset-y-0 left-0 rounded-full bg-ink" style={{ width: `${Math.min(100, Math.round(((t.completedChunks || 0) / total) * 100))}%` }} />
      </div>
      <ul className="grid gap-0.5 text-caption">
        {phases.map((ph, i) => (
          <li key={ph.name} className="flex items-center justify-between gap-2 text-muted">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={phaseStyle(i)} />{ph.name}</span>
            <span className="tabular text-faint">{ph.blocks > 0 ? `${fmtD(ph.startMs)}${ph.endMs && fmtD(ph.endMs) !== fmtD(ph.startMs) ? '–' + fmtD(ph.endMs) : ''} · ${ph.blocks} block${ph.blocks === 1 ? '' : 's'}` : 'not booked yet'}</span>
          </li>
        ))}
        <li className="flex items-center justify-between gap-2 text-muted">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: KINDS.rest.hex }} />Rest before the exam</span>
          <span className="tabular text-faint">{isFinite(dueMs) ? fmtD(dueMs - 86400000) : ''}</span>
        </li>
      </ul>
      <p className="text-micro text-faint">{t.completedChunks || 0} of {total} blocks done{t.remainingHours !== undefined ? ` · ${fmtHours(t.remainingHours * 60)} left` : ''}</p>
    </div>
  );
}

/* A MOMENT ON ITS CARD (Q109, the student 2026-10-10: "these dated events don't make such sense, are they mandatory,
   should they have a check mark for having attended them?"). When and where; "Mandatory" when the course says so; once
   it has started, "Were you there?": Yes ticks it; No settles one that is not mandatory, and for a mandatory one says
   what the course offers (plan the substitute, or it was excused). Every answer has an Undo. */
function MomentLine({ s, m, nowMs, onChanged }: { s: ReqSession; m: Moment; nowMs: number; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const started = s.startMs <= nowMs;
  const answer = (a: string, said: string, extra: Record<string, unknown> = {}) => {
    if (!s.courseId || !s.nodeId) return;
    setBusy(true);
    write(toast, 'passport_attendance', { courseId: s.courseId, nodeId: s.nodeId, answer: a, ...extra }, said, onChanged).finally(() => setBusy(false));
  };
  const missedOpen = s.attendance === 'missed' && s.mandatory;
  return (
    <div className="flex items-start gap-3 px-4 py-2.5" data-card-session={s.nodeId || s.name} data-mandatory={s.mandatory ? '1' : undefined}>
      <CalendarClock className={`mt-0.5 h-5 w-5 shrink-0 ${missedOpen ? 'text-attention' : 'text-muted'}`} aria-hidden="true" />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-small font-semibold text-ink">{s.name}</span>
          {/* its rank (Q115): "required" for a mandatory one; the old tag stays for the probes that read it */}
          {s.need ? <RankMark need={s.need} withWord /> : null}
          {s.mandatory && <span className="sr-only" data-moment-mandatory>Mandatory</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-caption text-muted"><span className="font-medium text-ink tabular" data-moment>{m.words}</span>{s.where ? <span>{s.where}</span> : null}</span>
        {started && !s.attendance && (
          <span className="flex flex-wrap items-center gap-2 text-caption" data-moment-ask>
            <span className="text-ink">Were you there?</span>
            <Button size="sm" variant="secondary" disabled={busy} data-moment-yes onClick={() => answer('attended', `${s.name}: you were there.`)}>Yes</Button>
            <Button size="sm" variant="quiet" disabled={busy} data-moment-no onClick={() => answer('missed', s.mandatory ? `${s.name}: missed. It is mandatory: make it up below.` : `${s.name}: missed. Nothing is owed for it.`)}>No</Button>
          </span>
        )}
        {missedOpen && (
          <span className="flex flex-wrap items-center gap-2 text-caption" data-moment-makeup>
            <span className="text-attention">Missed, and it is mandatory{s.substitute ? `: the course offers ${s.substitute.replace(/\s+for\s+non-attendance.*$/i, '')}` : ''}.</span>
            <Button size="sm" variant="secondary" disabled={busy} data-moment-substitute onClick={() => answer('substitute', `${s.name}: its substitute is planned (2 h; change it in its row).`)}>Plan the substitute</Button>
            <Button size="sm" variant="quiet" disabled={busy} data-moment-excused onClick={() => answer('excused', `${s.name}: excused.`)}>I was excused</Button>
          </span>
        )}
      </span>
    </div>
  );
}

/** A row's description (one line) and pages, and how many more its parts have (a tap opens it). Nothing when it has none. */
function RowPages({ id, links, description, inner, onOpen }: { id: string; links: PLink[]; description: string | null; inner: number; onOpen: () => void }) {
  if (!links.length && !description && !inner) return null;
  return (
    <div className="grid min-w-0 gap-0.5 text-caption sm:ml-8" data-row-pages={id}>
      {description && <p className="line-clamp-1 text-muted" title={description} data-row-description>{description}</p>}
      {(links.length > 0 || inner > 0) && (
        <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-0.5">
          {links.length > 0 && <LinkList links={links} idPrefix={`row-${id}`} />}
          {inner > 0 && <button type="button" onClick={onOpen} data-row-inner-pages
            className="font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">{inner} {links.length ? 'more ' : ''}page{inner === 1 ? '' : 's'} in its parts</button>}
        </span>
      )}
    </div>
  );
}

/** A card's own words: what the requirement is (two lines, the rest on a tap) and its pages (Q106). */
function CardAbout({ node, taskUrl }: { node: PNode | null; taskUrl?: string }) {
  const [more, setMore] = useState(false);
  const links = ownPages(node, taskUrl);
  const d = node && node.description ? node.description : null;
  if (!links.length && !d) return null;
  return (
    <div className="grid min-w-0 gap-0.5 text-caption text-muted" data-card-about>
      {d && <span data-card-description><span className={more ? 'whitespace-pre-line' : 'line-clamp-2'}>{d}</span>
        {d.length > 140 && <button type="button" onClick={() => setMore(!more)} className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer">{more ? 'Less' : 'More'}</button>}</span>}
      {links.length > 0 && <LinkList links={links} idPrefix="card" />}
    </div>
  );
}

const fmtDayShort = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function WorkRow(props: {
  t: TaskItem;
  /** Just opened from a block or Focus: drawn open and marked for a moment. */
  spotlit?: boolean;
  startOpen?: boolean;
  course?: Course;
  nowMs: number;
  onDone: () => void;
  onHours: (d: number) => void;
  onDelete: () => void;
  onDoToday?: () => void;
  onLeanIn?: (end: LeanEnd) => void;
  onStopLean?: () => void;
  onSkipTask?: (restore?: boolean) => void;
  onToast: (m: string) => void;
  tasks: TaskItem[];
  blocks: StudyBlock[];
  onUpdateQuantity: UpdateQuantity;
  item?: LinkedItem;
  /** the same requirement line Progress draws (Q17): fact, status, forecast, attempts */
  req?: RowView;
  onItemChanged: () => void;
  onFocusPick?: (key: string) => void;
  onOpenPassport: (it: LinkedItem) => void;
  onExamAnswer?: (taskId: string, answer: ExamAnswer) => void;
  onNotExam?: () => void;
  /** it waits for the red work (Q91): the day it starts (its own forecast line says when it is ready) */
  waitsFrom?: number;
  /** Q101: its name inside its requirement's card ("Before the workshop"), and what comes first for it (in a card, and by
   *  date): said once, so its own "opens" or "due" is not said again beside it */
  label?: string;
  moment?: Moment | null;
  /** Q104: its requirement's line is in its card's header: the row says only its own share */
  metaInHeader?: boolean;
}) {
  const { t, course, item } = props;
  const harnessHref = harnessStudyUrl(readHarnessBase(), { courseCode: course?.code, taskId: t.id });
  const itemLeaves = item ? leavesOf(ownShare(item.node, item.view).view) : [];
  const [open, setOpen] = useState(!!props.startOpen);
  const [reqSheet, setReqSheet] = useState(false);
  useEffect(() => { if (props.startOpen) setOpen(true); }, [props.startOpen]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmSkip, setConfirmSkip] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const dueMs = new Date(t.dueDate).getTime();
  const total = Math.max(1, t.totalChunks || 1);
  const hoursLeft = typeof t.remainingHours === 'number' ? t.remainingHours : null;
  /* The pace in TIME a day, for dated work that is not overdue ("15 chunks a day" was the planner's arithmetic for an
     overdue item, not a pace anyone could follow). Overdue and no-date work: "as soon as there is room". */
  const unitMin = t.chunkMin && t.chunkMin > 0 ? t.chunkMin : 50;
  const overdueNow = isFinite(new Date(t.dueDate).getTime()) && new Date(t.dueDate).getTime() < props.nowMs;
  const perDayMin = !t.handIn && !t.dueAssumed && !overdueNow && typeof t.burnRate === 'number' && t.burnRate > 0 ? Math.round(t.burnRate * unitMin / 5) * 5 : null;
  const pace = paceOf(t);
  const skipped = t.completedReason === 'skipped';
  const leaning = t.focusOpen === true || (typeof t.focusUntilMs === 'number' && t.focusUntilMs > props.nowMs);
  /* Graded work is what the passport says has chances to pass (an exam, a hand-in, a lab) or the planner calls an exam;
     skipping it says so first. Work with no passport item makes no claim. */
  const graded = !!props.req?.chances || t.kind === 'exam';
  /* The ends a focus can have come from the student's own dates, not a fixed list: this work's date, each course's next
     exam sitting, or until they stop it. */
  const dateWords = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const ownEnd = !t.dueAssumed && isFinite(dueMs) && dueMs > props.nowMs ? dueMs : null;
  const examEnds = props.tasks.filter((x) => x.id !== t.id && !x.isDone && x.kind === 'exam' && !x.dueAssumed && new Date(x.dueDate).getTime() > props.nowMs && new Date(x.dueDate).getTime() !== ownEnd)
    .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())
    .filter((x, i, all) => all.findIndex((y) => y.courseId === x.courseId) === i);   // each course's next exam: no fixed count
  const leanItems = (skipped || t.isDone || leaning || !props.onLeanIn) ? [] : [
    ownEnd !== null && { label: `Focus on this until its date (${dateWords(ownEnd)})`, data: { 'lean-in': 'due' }, end: { until: 'due' } as LeanEnd },
    ...examEnds.map((x) => ({ label: `Focus on this until ${x.title.length > 28 ? x.title.slice(0, 27) + '…' : x.title} (${dateWords(new Date(x.dueDate).getTime())})`, data: { 'lean-in': x.id }, end: { untilMs: new Date(x.dueDate).getTime() } as LeanEnd })),
    { label: 'Focus on this until I stop', data: { 'lean-in': 'open' }, end: { until: 'open' } as LeanEnd },
  ].filter(Boolean) as { label: string; data: Record<string, string>; end: LeanEnd }[];
  const tone = pace === 'infeasible' ? 'over' : pace === 'crunch' ? 'attention' : 'ok';

  const call = async (key: string, action: string, params: any, ok: (res: any) => string) => {
    setBusy(key);
    try {
      const res = await callServer(action, params);
      const err = serverError(res);
      props.onToast(err ? 'Did not work: ' + err : ok(res));
      return !err;
    } catch (e: any) {
      props.onToast('Did not work: ' + (e?.message || 'check the connection.'));
      return false;
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`grid gap-2 px-4 py-3 transition-colors ${props.spotlit ? 'bg-attention-soft' : ''}`} data-task={t.id} data-spotlit={props.spotlit ? '1' : undefined}>
      <div className="flex items-start gap-3">
        <button type="button" onClick={props.onDone} aria-label="Mark done" className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-rule text-transparent hover:border-ok hover:text-ok cursor-pointer">
          <Check className="h-3 w-3" />
        </button>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="min-w-0 flex-1 text-left cursor-pointer" data-task-open>
          {/* its requirement's label ("Assignment 2") when it is one, the same as Progress and the passport; its own title under it */}
          <span className={`block font-semibold text-ink ${props.label ? 'text-small' : 'text-body'}`} data-task-label>{props.label || t.reqLabel || t.title}
            {item && item.view.need && item.view.need !== 'required' && <RankMark need={item.view.need} withWord className="ml-2 align-middle" />}
            {(props.req?.attemptWords || (t.isResit && !/^Re-exam\b/.test(t.reqLabel || ''))) && <span className="ml-2 text-small font-medium text-muted" data-attempt-chip>{props.req?.attemptWords || 'Re-exam'}</span>}
            {/* in a card its title only repeats the card's name and its own (the card's header says the requirement's title) */}
            {t.reqLabel && t.reqDetail && !props.label && <span className="block text-small font-normal text-muted" data-task-detail>{t.reqDetail}</span>}
          </span>
          {/* data-task-parts marks a task that has a checklist (the smokes find it); the count itself is the fact line below */}
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted" data-task-parts={item && itemLeaves.length > 0 ? '1' : undefined}>
            {!props.label && <CourseChip course={course} />}
            {props.moment && <span className="font-medium text-ink" data-moment>{props.moment.words}{props.moment.kind === 'due' && props.moment.ms > props.nowMs ? ` (${fmtDaysLeft((props.moment.ms - props.nowMs) / 86400000)})` : ''}</span>}
            {(() => { const kw = t.category === 'revision' ? 'exam prep' : t.category === 'tracker' ? 'other' : String(t.category || ''); return kw && !String(t.reqLabel || '').toLowerCase().startsWith(kw.toLowerCase()) ? <span className="capitalize">{kw}</span> : null; })()}
            {skipped && <span className="font-medium text-ink" data-skipped>Skipped</span>}
            {/* said once: the requirement line below says it when it carries the note as its status */}
            {!t.isDone && t.examNote && !(props.req && props.req.status && props.req.status.word === t.examNote.replace(/\.$/, '')) && <span className="text-ink" data-exam-choice>{t.examNote}</span>}
            {leaning && <span className="font-medium text-ink" data-leaning>{t.focusOpen === true ? 'Focused until you stop' : `Focused until ${dateWords(t.focusUntilMs as number)}`}</span>}
            {/* Q97: optional work is not planned; a step that opens later is not planned before then */}
            {!t.isDone && t.optional && !leaning && <span className="font-medium text-ink" data-optional>Optional · not planned</span>}
            {!t.isDone && t.notBeforeMs && t.notBeforeMs > props.nowMs && props.moment?.kind !== 'opens' && <span data-opens>{`opens ${dateWords(t.notBeforeMs)} ${new Date(t.notBeforeMs).toTimeString().slice(0, 5)}`}</span>}
            {props.moment?.kind === 'due' ? null : props.req && props.req.chances && props.req.chances.attemptN > 1
              ? <span>{props.req.chances.current && props.req.chances.current.dateMs
                ? `due ${props.req.dueWords} (${fmtDaysLeft((props.req.chances.current.dateMs - props.nowMs) / 86400000)})`
                : props.req.dueWords}</span>
              : isFinite(dueMs) && (t.dueAssumed
                ? <span>no date yet</span>
                : <span>due {new Date(dueMs).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ({fmtDaysLeft((dueMs - props.nowMs) / 86400000)})</span>)}
            {/* why it has that date (Q110): the next station on its route, not a date of its own */}
            {t.dueFor && !t.isDone && <span data-due-for>for {t.dueFor}</span>}
            {/* its gate, while not checked (Q118): what comes first */}
            {t.waitsFor && !t.isDone && <span className="font-medium text-attention" data-waits-for>first: {t.waitsFor.join(', ')}</span>}
            <span className="sm:hidden">{perDayMin !== null ? `about ${fmtMin(perDayMin)} a day` : (t.dueAssumed || overdueNow) ? 'as soon as there is room' : ''}</span>
          </span>
        </button>
        <div className="shrink-0 text-right">
          {t.handIn
            ? <p className="text-small font-semibold leading-tight text-ink" data-hand-in>Hand-in</p>
            : (
              /* the figure is a control (design round 4): a big AI estimate is often why it "won't fit"; change it here */
              <button type="button" onClick={() => setHoursOpen((v) => !v)} aria-expanded={hoursOpen} data-hours-open
                aria-label={`${hoursLeft !== null ? fmtHours(hoursLeft * 60) : fmtHours(t.estimatedMinutes)} left. Change the estimate`}
                className="-mr-1 rounded-control px-1 text-title font-bold tabular leading-tight text-ink hover:bg-sunk cursor-pointer">{/* to the 5 minutes, as Progress counts it (the same work says the same time on both) */}{hoursLeft !== null ? fmtHours(hoursLeft * 60) : fmtHours(t.estimatedMinutes)}</button>
            )}
          {/* a phone keeps the right column to the figure, so titles get the width; the pace moves into the meta line */}
          <p className="hidden text-caption text-muted sm:block">{perDayMin !== null ? `about ${fmtMin(perDayMin)} a day` : t.handIn ? 'nothing to plan' : (t.dueAssumed || overdueNow) ? 'as soon as there is room' : 'left'}</p>
        </div>
        {/* study it now: one tap from the card (design round 4) */}
        {!t.isDone && !skipped && props.onFocusPick && (
          <button type="button" onClick={() => props.onFocusPick!(item ? focusKeyFor(item.courseId, item.node) : 'task:' + t.id)} aria-label={`Focus on ${props.label || t.reqLabel || t.title}`} title="Focus on this" data-card-focus={t.id}
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-rule text-ink hover:bg-sunk cursor-pointer"><Play className="h-3.5 w-3.5" /></button>
        )}
        {/* the rare actions in a menu (Q17: anti-clutter); "Do today" is the first */}
        <Menu label={`More for ${t.title}`} className="-mr-2 self-start" items={[
          skipped && !!props.onSkipTask && { label: 'Bring back', icon: <Undo2 className="h-4 w-4" />, data: { 'skip-restore': t.id }, title: 'Plan this again', onClick: () => props.onSkipTask!(true) },
          ...leanItems.map((li) => ({ label: li.label, icon: <Crosshair className="h-4 w-4" />, data: li.data, title: 'It gets the first claim on your days until then', onClick: () => props.onLeanIn!(li.end) })),
          leaning && !!props.onStopLean && { label: 'Stop focusing on this', icon: <Crosshair className="h-4 w-4" />, data: { 'lean-stop': t.id }, onClick: props.onStopLean! },
          !t.isDone && !skipped && !!harnessHref && { label: 'Study in the harness', icon: <BookOpenCheck className="h-4 w-4" />, data: { 'harness-link': t.id }, title: 'Opens your study app on this course, timed against this task', onClick: () => openHarness(harnessHref!) },
          !skipped && !t.isDone && !!props.onSkipTask && { label: 'Skip this', icon: <SkipForward className="h-4 w-4" />, data: { 'skip-task': t.id }, title: 'Plan no time for it; you can bring it back', onClick: () => setConfirmSkip(true) },
          !!props.onDoToday && !t.isDone && t.category !== 'exam' && { label: 'Do today', icon: <CalendarClock className="h-4 w-4" />, data: { 'do-today': '1' }, title: 'Plan this today, before everything else', onClick: props.onDoToday! },
          !!(props.req && (props.req.chances || props.req.revise)) && { label: 'Attempts and marks', icon: <Stamp className="h-4 w-4" />, data: { 'req-sheet': t.id }, onClick: () => setReqSheet(true) },
          !!item && { label: 'In its passport', icon: <Stamp className="h-4 w-4" />, onClick: () => props.onOpenPassport(item!) },
        ]} />
      </div>
      {hoursOpen && !t.handIn && (
        <div className="flex flex-wrap items-center gap-2 text-caption sm:ml-8" data-hours-editor>
          <span className="text-ink">Estimate</span>
          <Button size="sm" onClick={() => props.onHours(-1)} icon={<Minus className="h-3 w-3" />} aria-label="One hour less">1h</Button>
          <Button size="sm" onClick={() => props.onHours(1)} icon={<Plus className="h-3 w-3" />} aria-label="One hour more">1h</Button>
          <span className="text-muted">{hoursLeft !== null ? `${fmtHours(hoursLeft * 60)} left` : ''}{typeof t.estimatedMinutes === 'number' && t.estimatedMinutes > 0 ? ` of ${fmtHours(t.estimatedMinutes)}` : ''}</span>
          <Button size="sm" variant="quiet" onClick={() => setHoursOpen(false)}>Done</Button>
        </div>
      )}
      {confirmSkip && (
        <div className="flex flex-wrap items-center gap-2 text-small sm:ml-8" data-skip-confirm>
          <span className="text-ink">{graded ? 'This counts toward your grade. ' : ''}Skip it? No time is planned for it, and you can bring it back.</span>
          <Button size="sm" variant="quiet" onClick={() => setConfirmSkip(false)}>Cancel</Button>
          <Button size="sm" variant="primary" data-skip-go onClick={() => { setConfirmSkip(false); props.onSkipTask?.(); }}>Skip it</Button>
        </div>
      )}
      {/* what it is and its pages, without opening it (Q106); open, its checklist says them */}
      {!open && <RowPages id={t.id} links={props.metaInHeader ? [] : ownPages(item ? item.node : null, t.url)}
        description={props.metaInHeader || !item ? null : item.node.description || null}
        inner={item && !t.handIn ? innerPageCount(ownShare(item.node, item.view).node) : 0} onOpen={() => setOpen(true)} />}
      {/* the same two lines as in Progress: how far it is, and where it stands (Q17) */}
      {props.req && props.metaInHeader
        ? (itemLeaves.length > 0 && !t.handIn && <div className="flex items-center gap-2 sm:ml-8"><div className="min-w-0 flex-1"><Meter value={itemLeaves.filter((l) => l.state === 'done').length} max={itemLeaves.length} thin tone={tone} label="Parts done" /></div>
            <span className="shrink-0 text-caption tabular text-muted" data-row-share>{itemLeaves.filter((l) => l.state === 'done').length} of {itemLeaves.length} part{itemLeaves.length === 1 ? '' : 's'}</span></div>)
        : props.req
        ? <RequirementMeta row={props.req} className="sm:ml-8" />
        : <div className="sm:ml-8"><Meter value={t.completedChunks || 0} max={total} tone={tone} thin label="Chunks done" /></div>}
      {/* red work first (Q91): on track, so it waits for the work that would not be ready; said, with the day it starts */}
      {typeof props.waitsFrom === 'number' && !t.isDone && !props.moment && (
        <p className="text-caption text-muted sm:ml-8" data-waits>Waits for the red work: starts {dateWords(props.waitsFrom)}.</p>
      )}
      {reqSheet && props.req && <RequirementSheet row={props.req} onClose={() => setReqSheet(false)} onChanged={props.onItemChanged} />}
      {open && (
        <div className="ml-2 grid gap-4 border-l-2 border-rule py-1 pl-4 sm:ml-8">
          {item && (
            <div className="grid gap-2" data-task-item={item.node.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-small font-semibold text-ink">What it takes</p>
                <div className="flex flex-wrap gap-1">
                  {props.onFocusPick && <Button size="sm" variant="primary" icon={<Timer className="h-3.5 w-3.5" />} onClick={() => props.onFocusPick!(focusKeyFor(item.courseId, item.node))} data-task-focus>Focus on this</Button>}
                  <Button size="sm" variant="quiet" icon={<Stamp className="h-3.5 w-3.5" />} onClick={() => props.onOpenPassport(item)} data-task-passport>In its passport</Button>
                </div>
              </div>
              <WorkTree courseId={item.courseId} node={item.node} view={item.view} onChanged={props.onItemChanged} idPrefix={`w-${t.id}`} ownOnly courseNames={item.names}
                onFocus={props.onFocusPick ? (nodeId) => {
                  const find = (n: PNode): PNode | null => n.id === nodeId ? n : n.children.reduce<PNode | null>((a, c) => a || find(c), null);
                  const n = find(item.node);
                  if (n) props.onFocusPick!(focusKeyFor(item.courseId, n));
                } : undefined} />
              <AiUpdatePanel courseId={item.courseId} node={item.node} courseLabel={course ? courseName(course) : item.courseId} onChanged={props.onItemChanged} id={`ai-update-${t.id}`} />
            </div>
          )}
          {/* blocks are this work's progress only when it has no checklist; the planner's own pacing note ("17 chunks left ·
              Crunch", its units, and it could disagree with the card's group) is not shown (2026-10-01) */}
          {!(item && itemLeaves.length > 0) && <p className="text-caption text-muted">{t.completedChunks || 0} of {total} study blocks ticked done: with no checklist, that is its progress.</p>}
          {/* one date editor for every piece of work (DueEditor), and the exam's own answers (ExamAnswers) */}
          <DueEditor t={t} nowMs={props.nowMs} onUpdate={props.onUpdateQuantity} />
          {t.category === 'exam' && props.onExamAnswer && <ExamAnswers t={t} nowMs={props.nowMs} onAnswer={props.onExamAnswer} onNotExam={props.onNotExam} />}
          {/* the occasional settings, folded (2026-09-29: "make things cleaner"): the checklist, the date and the exam's
              answers stay in view; what the work is, its chunk length, its estimate, removing it and a handledning
              question are one tap away */}
          <details className="group rounded-control" data-work-more>
            <summary className="flex cursor-pointer list-none items-center gap-1 text-caption font-medium text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
              <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />Type, chunk length, estimate, remove
            </summary>
            <div className="mt-2 grid gap-3">
              {t.category !== 'exam' && (
                /* What it is: which Work filter it sits under (2026-09-27: readings filled the Assignments list) */
                <div className="flex flex-wrap items-center gap-1.5 text-caption" data-work-kind>
                  <span className="text-muted">What it is:</span>
                  {(['assignment', 'reading', 'exercise', 'revision'] as const).map((k) => (
                    <button key={k} type="button" aria-pressed={t.category === k}
                      onClick={() => t.category !== k && props.onUpdateQuantity(t.id, { workKind: k }, `${t.title} is now ${k === 'revision' ? 'exam prep' : k === 'exercise' ? 'an exercise' : k === 'assignment' ? 'an assignment' : 'reading'}.`)}
                      className={`rounded-chip border px-2 py-0.5 cursor-pointer ${t.category === k ? 'border-ink bg-ink text-surface' : 'border-rule text-ink hover:bg-sunk'}`}>
                      {k === 'revision' ? 'Exam prep' : k[0].toUpperCase() + k.slice(1)}
                    </button>
                  ))}
                </div>
              )}
              {t.category !== 'exam' && (
                /* How long each study chunk on this is (FX6): the planner's pick for its size, the focus chunk, or a length
                   of the student's own. The server refuses one outside Settings' shortest/longest chunk, and says why. */
                <div className="flex flex-wrap items-center gap-2 text-caption" id={`chunk-${t.id}`}>
                  <span className="text-muted">Chunks: {t.chunkMin ? `${t.chunkMin} min` : 'your focus chunk'}</span>
                  <Segmented label="Chunk length" value={t.chunkMin ? String(t.chunkMin) : 'course'}
                    onChange={async (v: string) => { setBusy('chunk'); await props.onUpdateQuantity(t.id, { chunkMin: v }, v === 'auto' ? 'The planner picked a chunk length for its size.' : v === 'course' ? 'Back to your focus chunk.' : `Chunks of ${v} min.`); setBusy(null); }}
                    options={[{ value: 'course', label: 'Focus' }, { value: '25', label: '25' }, { value: '50', label: '50' }, { value: '75', label: '75' }, { value: '90', label: '90' }, { value: 'auto', label: 'Planner' }]} />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 text-caption">
                <span className="text-ink">Estimate</span>
                <Button size="sm" onClick={() => props.onHours(-1)} icon={<Minus className="h-3 w-3" />}>1h</Button>
                <Button size="sm" onClick={() => props.onHours(1)} icon={<Plus className="h-3 w-3" />}>1h</Button>
                {pace === 'infeasible' && course && (
                  <Button size="sm" busy={busy === 'ext'} disabled={busy !== null} icon={<Mail className="h-3 w-3" />}
                    onClick={() => call('ext', 'draft_extension', { course: course.code, hours: hoursLeft ?? 2 }, (r) => r?.message || 'A draft is waiting in Gmail.')}>
                    Draft an extension request
                  </Button>
                )}
                <span className="flex-1" />
                {confirmDelete ? (
                  <span className="flex items-center gap-1.5">
                    <span className="text-ink">Remove this and its study blocks?</span>
                    <Button size="sm" variant="quiet" onClick={() => setConfirmDelete(false)}>Cancel</Button>
                    <Button size="sm" variant="danger" onClick={props.onDelete}>Remove</Button>
                  </span>
                ) : (
                  <Button size="sm" variant="quiet" className="text-over" icon={<Trash2 className="h-3 w-3" />} onClick={() => setConfirmDelete(true)}>Remove</Button>
                )}
              </div>
              {t.category !== 'exam' && (
                <form className="flex gap-2" onSubmit={async (e) => {
                  e.preventDefault();
                  if (!question.trim()) return;
                  const ok = await call('q', 'queue_handledning_question', { taskId: t.id, question: question.trim() }, (r) => r?.message || 'Saved for your next handledning.');
                  if (ok) setQuestion('');
                }}>
                  <label htmlFor={`q-${t.id}`} className="sr-only">Question for handledning</label>
                  <Input id={`q-${t.id}`} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} placeholder="Stuck? Write a question to take to handledning" className="h-8 text-small" />
                  <Button type="submit" size="sm" variant="primary" busy={busy === 'q'} disabled={busy !== null || !question.trim()} icon={<MessageCircleQuestion className="h-3 w-3" />}>Save</Button>
                </form>
              )}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
