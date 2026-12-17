import { useAiAdvanced } from '../../services/aiAdvanced';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Sparkles, Stamp, Timer, ArrowRight, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import type { Course } from '../../types';
import { readCached } from '../../services/backendBridge';
import { toProgressView, paceGroups, type ProgressReply, type RowView, type CardView, type RowTone } from '../../services/progressModel';
import { fmtHours } from '../../services/outlookModel';
import type { FitView } from '../../services/fitModel';
import { Page, Surface, SectionHeader, EmptyState } from '../kit/Surface';
import { Button } from '../kit/Button';
import { CourseChip, CourseDot, courseName } from '../kit/Tags';
import { RequirementMeta } from '../kit/RequirementMeta';
import { RequirementBody } from './RequirementSheet';
import { WorkTree, leavesOf } from '../passport/WorkTree';
import type { PNode, PView } from '../../services/passportView';
import { Menu } from '../kit/Menu';
import { PassportSheet } from '../passport/PassportSheet';
import { PassMapCard } from './PassMapCard';
import { readDeviceNote, writeDeviceNote } from '../../services/deviceNotes';
import type { PassMap } from '../../services/passMapModel';

/* PROGRESS (student-first SF6): "am I going to pass this course?", answered per course from what was actually done.
   Each course is what it needs to be passed, where each requirement stands, and what the plan will have done by its
   date (services/progressModel.ts over get_progress). The week is minutes really studied (the study ledger). Where the
   student's own pace says an estimate is off, or a piece of work has used all its time, the app asks, one tap each.
   The course's settings (timetable, rules, removal) stay below, under "Your courses". */

export interface ProgressViewProps {
  /** All-in (no daily limit): the plan's shortfall is said as "even All-in" (2026-10-02) */
  allIn?: boolean;
  courses: Course[];
  fit?: FitView | null;
  onOpenFit?: () => void;
  onOpenAi: (courseId: string) => void;
  onAdjustHours: (taskId: string, deltaHours: number, paceF?: number) => void;
  onTaskDone: (taskId: string, done: boolean) => void;
  onFocusPick: (key: string) => void;
  /** Bumped by App after a change, so the numbers are read again. */
  refreshKey?: number;
  /** A course's settings, timetable and rules (the sheet that used to be reached from a second list below) */
  onOpenSettings?: (courseId: string) => void;
  /** the one "Add a course" button of the Courses tab */
  onAddCourse?: () => void;
}

const TONE_TEXT: Record<RowTone, string> = { done: 'text-ok', ok: 'text-ok', short: 'text-attention', waiting: 'text-muted', todo: 'text-muted', next: 'text-muted' };
const TONE_DOT: Record<RowTone, string> = { done: 'bg-ok', ok: 'bg-ok', short: 'bg-attention', waiting: 'bg-muted', todo: 'bg-rule', next: 'bg-muted' };

export const ProgressView: React.FC<ProgressViewProps> = (p) => {
  const [reply, setReply] = useState<ProgressReply | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const apply = (r: any) => { if (r && r.status === 'success') { setReply(r as ProgressReply); setFailed(false); } };
    try { apply(await readCached('get_progress', { days: 28 }, apply)); } catch { setFailed(true); }
  }, []);
  useEffect(() => { load(); }, [load, p.refreshKey]);
  const view = useMemo(() => toProgressView(reply), [reply]);
  const [passportFor, setPassportFor] = useState<{ course: Course; nodeId?: string } | null>(null);
  /* WHICH COURSES ARE FOLDED (design round 5, the student: "it's not even minimizable"): a course folds to its header (what
     it needs, what is next); kept on this device, a setting of nothing. */
  const [foldedMap, setFoldedMap] = useState<Record<string, boolean>>(() => { try { return JSON.parse(readDeviceNote('courses_folded') || '{}') || {}; } catch { return {}; } });
  const putFolded = (next: Record<string, boolean>) => { setFoldedMap(next); try { writeDeviceNote('courses_folded', JSON.stringify(next)); } catch { /* it holds for this visit */ } };
  /* A requirement opens in place, its checklist and its dates together (2026-09-30). The passports are read once, for
     the checklists. */
  const [passports, setPassports] = useState<{ courseId: string; passport: PNode; view: PView; passMap?: PassMap | null }[]>([]);
  const loadPassports = useCallback(async () => {
    const apply = (r: any) => { if (r && r.status === 'success') setPassports(r.passports || []); };
    try { apply(await readCached('get_passports', {}, apply)); } catch { /* the dates still open without the checklist */ }
  }, []);
  useEffect(() => { loadPassports(); }, [loadPassports, p.refreshKey]);
  const itemOf = useCallback((r: RowView): { courseId: string; node: PNode; view: PView } | null => {
    if (!r.courseId || !r.nodeId) return null;
    const pp = passports.find((x) => x.courseId.toUpperCase() === r.courseId!.toUpperCase());
    if (!pp) return null;
    let hit: { courseId: string; node: PNode; view: PView } | null = null;
    const walk = (n: PNode, v: PView) => { if (n.id === r.nodeId) hit = { courseId: pp.courseId, node: n, view: v }; else n.children.forEach((c, i) => { if (v.children[i]) walk(c, v.children[i]); }); };
    walk(pp.passport, pp.view);
    return hit;
  }, [passports]);
  const changed = () => { load(); loadPassports(); };
  const courseOf = (id: string) => p.courses.find((c) => c.code.toUpperCase() === id.toUpperCase() || c.id === id) || null;
  const chip = (id: string) => <CourseChip course={courseOf(id) || ({ id, code: id, name: id, color: '' } as Course)} />;

  const after = (fn: () => void) => { fn(); setTimeout(load, 1500); };

  /* A COURSE THAT IS PASSED STEPS ASIDE (2026-11-02, the student: "if I've completed a course, I don't want to see it
     immediately or in my progress; I want it somehow minimized"). Complete = every required requirement done (the pass
     map's word, progress.js passedAll, or the passport's own state). Its card leaves the grid for one folded line at the
     bottom, "Completed · N", still one tap from its passport and history. Kept on this device like the folds. */
  const isComplete = useCallback((id: string) => {
    const card = view ? view.cards.find((c) => c.id === id) : null;
    const pp = passports.find((x) => x.courseId.toUpperCase() === id.toUpperCase());
    return !!((card && card.passedAll) || (pp && pp.view && pp.view.state === 'done'));
  }, [view, passports]);
  const openCards = useMemo(() => (view ? view.cards.filter((c) => !isComplete(c.id)) : []), [view, isComplete]);
  const doneCards = useMemo(() => (view ? view.cards.filter((c) => isComplete(c.id)) : []), [view, isComplete]);
  const [doneOpen, setDoneOpen] = useState(() => { try { return readDeviceNote('courses_done_open') === '1'; } catch { return false; } });
  const putDoneOpen = (v: boolean) => { setDoneOpen(v); try { writeDeviceNote('courses_done_open', v ? '1' : '0'); } catch { /* it holds for this visit */ } };
  /* A COURSE WITH NO PLAN YET IS STILL A CARD (2026-11-02): a course just added had no card here (get_progress has
     nothing to say about it) and its Passport button sat in the folded list below, so there was no visible way to the
     plan. One line: no plan yet, set it up. */
  const noPlan = useMemo(() => (view ? p.courses.filter((c) => !/^general$/i.test(c.code) && !view.cards.some((k) => k.id.toUpperCase() === c.code.toUpperCase() || k.id === c.id)
    && !passports.some((x) => x.courseId.toUpperCase() === c.code.toUpperCase())) : []), [view, p.courses, passports]);

  const renderCard = (c: CardView) => {
    const chipC = <CourseDot course={courseOf(c.id) || ({ id: c.id, code: c.id, name: c.id, color: '' } as Course)} className="!h-2.5 !w-2.5" />;
    const onAi = () => p.onOpenAi(courseOf(c.id)?.code || c.id);
    const onPassport = (nodeId?: string) => { const co = courseOf(c.id); if (co) setPassportFor({ course: co, nodeId }); };
    // Q115: a course with a passport is its pass map; one without is its work, as before
    const map = passports.find((x) => x.courseId.toUpperCase() === c.id.toUpperCase())?.passMap;
    if (map && map.requirements.length) {
      const rowsByNode: Record<string, RowView> = {};
      c.rows.forEach((r) => { if (r.nodeId) rowsByNode[r.nodeId] = r; });
      return <PassMapCard key={c.id} map={map} card={c} course={courseOf(c.id)} chip={chipC} rowsByNode={rowsByNode} onPassport={onPassport} onAi={onAi} folded={!!foldedMap[c.id]} onFold={() => putFolded({ ...foldedMap, [c.id]: !foldedMap[c.id] })} onSettings={p.onOpenSettings && courseOf(c.id) ? () => p.onOpenSettings!(courseOf(c.id)!.id) : undefined}
        extra={<CourseWork card={c} onFocus={(taskId) => p.onFocusPick('task:' + taskId)} itemOf={itemOf} onChanged={changed} onFocusPick={p.onFocusPick} />} />;
    }
    return <CourseCard key={c.id} card={c} course={courseOf(c.id)} chip={chipC} onAi={onAi} onPassport={() => onPassport()}
      onFocus={(taskId) => p.onFocusPick('task:' + taskId)} itemOf={itemOf} onChanged={changed} onFocusPick={p.onFocusPick} />;
  };

  return (
    <Page id="progress-view" title="Courses" subtitle="How each course stands: every requirement and how far it is. Open the Passport for its checklist."
      right={<span className="flex items-center gap-1">
        {view && openCards.length > 1 && (() => {
          const anyOpen = openCards.some((c) => !foldedMap[c.id]);
          return <Button size="sm" variant="quiet" id="courses-fold-all" icon={anyOpen ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            onClick={() => putFolded(anyOpen ? { ...foldedMap, ...Object.fromEntries(openCards.map((c) => [c.id, true])) } : Object.fromEntries(Object.entries(foldedMap).filter(([k]) => !openCards.some((c) => c.id === k))))}>{anyOpen ? 'Fold all' : 'Unfold all'}</Button>;
        })()}
        {p.onAddCourse && <Button size="sm" variant="primary" id="courses-add-btn" icon={<Plus className="h-4 w-4" />} onClick={p.onAddCourse}>Add a course</Button>}
      </span>}>
      {p.fit && p.onOpenFit && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-l-[3px] border-attention py-1 pl-4" id="progress-fit">
          <div className="min-w-0">
            <p className="text-body font-semibold text-attention">{p.fit.headline}</p>
            {/* which days are over (Q92): what gets less time there, as planned */}
            <p className="text-caption text-muted">{p.fit.crunch ? `${p.fit.crunch.need || ''} You choose what changes.`.trim()
              : <>About {fmtHours(p.fit.shortMin)} won’t be ready by its dates{p.allIn ? ', even All-in (every free hour planned)' : ' at your daily limit'}. You choose what moves.</>}</p>
          </div>
          <Button size="sm" variant="primary" onClick={p.onOpenFit} icon={<ArrowRight className="h-4 w-4" />}>Choose</Button>
        </div>
      )}

      {!view ? (
        <Surface>{failed ? <EmptyState title="Progress could not be read." detail="Check the connection; it is read again when you come back here." /> : <p className="text-small text-muted">Reading your progress…</p>}</Surface>
      ) : (
        <>
          {/* Q115: the pass maps first: what passes each course; the week and the pace advice below */}
          {view.cards.length === 0 && noPlan.length === 0
            ? <Surface><EmptyState title="No courses yet." detail="Add a course above, or set one up in the study app." /></Surface>
            : <div className="grid gap-4 lg:grid-cols-2" id="progress-courses">
                {openCards.map(renderCard)}
                {noPlan.map((c) => (
                  <Surface key={c.id} className="grid content-start gap-3" data-course={c.code} data-no-plan>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-body font-semibold tracking-tight text-ink"><CourseDot course={c} className="!h-2.5 !w-2.5" /><span className="truncate">{courseName(c)}</span></p>
                        <p className="text-small font-medium text-muted" data-card-headline>No plan yet</p>
                        <p className="text-caption text-muted">Set up its passport: your AI reads the course’s pages and lists what passes it, part by part.</p>
                      </div>
                      <Button size="sm" variant="secondary" icon={<Stamp className="h-4 w-4" />} onClick={() => setPassportFor({ course: c })} data-card-plan={c.code}>Set up</Button>
                      {p.onOpenSettings && <Menu label={`More for ${courseName(c)}`} items={[{ label: 'Settings, timetable and rules', onClick: () => p.onOpenSettings!(c.id), data: { 'card-settings': c.code } }]} />}
                    </div>
                  </Surface>
                ))}
              </div>}

          {doneCards.length > 0 && (
            <section className="grid gap-3" id="progress-completed" data-open={doneOpen ? '1' : '0'}>
              <button type="button" onClick={() => putDoneOpen(!doneOpen)} aria-expanded={doneOpen} id="courses-completed-toggle"
                className="flex items-center gap-2 text-left text-small text-muted hover:text-ink cursor-pointer">
                {doneOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                <span><span className="font-semibold text-ink">Completed · {doneCards.length}</span>{!doneOpen && <span> · {doneCards.map((c) => courseName(courseOf(c.id)) || c.name).join(', ')}</span>}</span>
              </button>
              {doneOpen && <div className="grid gap-4 lg:grid-cols-2" id="progress-completed-courses">{doneCards.map(renderCard)}</div>}
            </section>
          )}

          <Surface className="grid gap-3" id="progress-week">
            <SectionHeader title="The last seven days" />
            {/* the chart only when there is something to draw (Q16: an empty chart took a screen) */}
            {view.week.bars.some((b) => b.total > 0) && <div className="flex h-28 items-end gap-2" role="img" aria-label="Minutes studied per day, by course">
              {view.week.bars.map((b) => (
                <div key={b.dayMs} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${b.label}: ${fmtHours(b.total)}`}>
                  <div className="flex w-full max-w-10 flex-1 flex-col-reverse overflow-hidden rounded-t">
                    {b.segments.map((s) => (
                      <div key={s.course} style={{ height: `${(s.min / view.week.maxMin) * 100}%`, backgroundColor: courseOf(s.course)?.color || 'var(--sf-ink)' }} title={`${courseName(courseOf(s.course)) || s.course}: ${fmtHours(s.min)}`} />
                    ))}
                  </div>
                  <span className="text-micro font-medium text-muted">{b.label}</span>
                </div>
              ))}
            </div>}
            {/* which colour is which course, with its hours this week (the bars had no key, 2026-10-02) */}
            {view.week.bars.some((b) => b.total > 0) && (() => {
              const tot: Record<string, number> = {};
              view.week.bars.forEach((b) => b.segments.forEach((sg) => { tot[sg.course] = (tot[sg.course] || 0) + sg.min; }));
              return (
                <p className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted" data-week-key>
                  {Object.keys(tot).sort((a, b) => tot[b] - tot[a]).map((c) => (
                    <span key={c} className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: courseOf(c)?.color || 'var(--sf-ink)' }} />
                      {courseName(courseOf(c)) || c} <span className="tabular text-ink">{fmtHours(tot[c])}</span>
                    </span>
                  ))}
                </p>
              );
            })()}
            <p className="text-small text-ink" id="progress-week-line">{view.week.line}</p>
          </Surface>

          {reply && (reply.estimates.length > 0 || reply.overruns.length > 0) && (
            <Surface className="grid gap-3" id="progress-suggestions">
              <SectionHeader title="Your pace says" />
              {(() => { const pg = paceGroups(reply.estimates); return (<>
              {pg.shared && <p className="text-small text-ink" data-pace-shared>{pg.shared}</p>}
              <ul className="grid gap-3">
                {pg.groups.map((g) => (
                  <li key={g.key} className="flex flex-wrap items-start justify-between gap-2" data-estimate={g.items.map((e) => e.taskId).join(' ')}>
                    <div className="min-w-0"><p className="flex flex-wrap items-center gap-1.5 text-small font-medium text-ink">{chip(g.course)}{g.label}</p>
                      <p className="text-caption text-muted">{g.words}</p></div>
                    <Button size="sm" onClick={() => after(() => g.items.forEach((e) => p.onAdjustHours(e.taskId, Math.round((e.suggestedHours - e.estHours) * 10) / 10, e.paceF)))}>
                      {g.items.length === 1 ? `Plan ${g.items[0].suggestedHours} h in total` : `Plan ${fmtHours(g.moreHours * 60)} more`}</Button>
                  </li>
                ))}
                {reply.overruns.map((o) => (
                  <li key={o.taskId} className="grid gap-1.5" data-overrun={o.taskId}>
                    <p className="flex flex-wrap items-center gap-1.5 text-small font-medium text-ink">{chip(o.course)}{o.title}</p>
                    <p className="text-caption text-muted">You have studied all {fmtHours(o.studiedMin)} planned for it, so the planner books nothing more. How much is left?</p>
                    <span className="flex flex-wrap gap-1.5">
                      {[1, 2, 4].map((h) => <Button key={h} size="sm" variant="secondary" onClick={() => after(() => p.onAdjustHours(o.taskId, h))}>{h} h more</Button>)}
                      <Button size="sm" onClick={() => after(() => p.onTaskDone(o.taskId, true))}>It’s done</Button>
                    </span>
                  </li>
                ))}
              </ul>
              </>); })()}
            </Surface>
          )}

        </>
      )}
      {/* closing the passport reads the passports again too: a course set up in it was still "No plan yet" here (2026-11-02) */}
      {passportFor && <PassportSheet course={passportFor.course} focusNodeId={passportFor.nodeId} onClose={() => { setPassportFor(null); changed(); }} />}
    </Page>
  );
};

/* The course's work that no requirement stands for (an exam the passport has not joined, readings outside the plan),
   under its pass map (Q115): the same rows as before. */
function CourseWork({ card, onFocus, itemOf, onChanged, onFocusPick }: {
  card: CardView; onFocus: (taskId: string) => void;
  itemOf: (r: RowView) => { courseId: string; node: PNode; view: PView } | null; onChanged: () => void; onFocusPick: (key: string) => void;
}) {
  if (!card.work.length) return null;
  return (
    <details className="group" data-course-work>
      <summary className="cursor-pointer text-caption font-medium text-muted hover:text-ink">Other work · {card.work.length}</summary>
      <ul className="mt-2 grid gap-2.5">{card.work.map((r) => <Row key={r.id} r={r} onFocus={onFocus} itemOf={itemOf} onChanged={onChanged} onFocusPick={onFocusPick} />)}</ul>
    </details>
  );
}

function CourseCard({ card, course, chip, onAi, onPassport, onFocus, itemOf, onChanged, onFocusPick }: {
  card: CardView; course: Course | null; chip: React.ReactNode; onAi: () => void; onPassport: () => void; onFocus: (taskId: string) => void;
  itemOf: (r: RowView) => { courseId: string; node: PNode; view: PView } | null; onChanged: () => void; onFocusPick: (key: string) => void;
}) {
  const aiAdv = useAiAdvanced();
  const examWork = card.work.filter((r) => /exam/i.test(r.kindWord));
  const otherWork = card.work.filter((r) => !/exam/i.test(r.kindWord));
  return (
    <Surface className="grid content-start gap-3" data-course={card.id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-body font-semibold tracking-tight text-ink">{chip}<span className="truncate">{card.name}</span>{card.hp ? <span className="text-caption font-normal text-muted">{card.hp} hp</span> : null}</p>
          <p className={`text-small font-medium ${TONE_TEXT[card.tone]}`} data-card-headline>{card.headline}</p>
          <p className="text-caption text-muted">{card.weekWords}</p>
          {card.hx && (
            <div className="mt-1 grid gap-0.5 text-small text-ink" data-hx-words>
              {card.hx.line && <p>{card.hx.line} · {card.hx.efficiency}</p>}
              {card.hx.readiness && <p>{card.hx.readiness}</p>}
              {card.hx.note && <p className="text-muted">{card.hx.note}</p>}
              {card.hx.cause && <p className="text-muted">{card.hx.cause}</p>}
              {card.hx.next && <p className="text-muted">{card.hx.next}{card.hx.more ? ` ${card.hx.more}` : ''}</p>}
              {card.hx.small && <p className="text-caption text-muted">{card.hx.small}</p>}
            </div>
          )}
        </div>
        <Menu label={`More for ${card.name}`} items={[
          course && { label: 'Open its passport', icon: <Stamp className="h-4 w-4" />, onClick: onPassport, data: { 'card-plan': card.id } },
          aiAdv && { label: 'Copy it for your AI', icon: <Sparkles className="h-4 w-4" />, onClick: onAi, data: { 'card-ai': card.id } },
        ]} />
      </div>
      {card.rows.length > 0 && (
        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-muted">To pass</p>
          <ul className="grid gap-2.5">{card.rows.map((r) => <Row key={r.id} r={r} onFocus={onFocus} itemOf={itemOf} onChanged={onChanged} onFocusPick={onFocusPick} />)}</ul>
        </div>
      )}
      {/* AN EXAM IS NEVER FOLDED AWAY (2026-09-28: "some things are cut off, important things, exam"): the AI exam
          the planner prepares for was a task its passport had not joined, so it sat in "Other work", folded to a count. */}
      {examWork.length > 0 && (
        <div className="grid gap-1.5" data-exam-work>
          {card.rows.length === 0 && <p className="text-caption font-medium text-muted">Exams</p>}
          <ul className="grid gap-2.5">{examWork.map((r) => <Row key={r.id} r={r} onFocus={onFocus} itemOf={itemOf} onChanged={onChanged} onFocusPick={onFocusPick} />)}</ul>
        </div>
      )}
      {otherWork.length > 0 && (
        <details className="group" open={card.rows.length === 0 && examWork.length === 0}>
          <summary className="cursor-pointer text-caption font-medium text-muted hover:text-ink">Other work · {otherWork.length}</summary>
          <ul className="mt-2 grid gap-2.5">{otherWork.map((r) => <Row key={r.id} r={r} onFocus={onFocus} itemOf={itemOf} onChanged={onChanged} onFocusPick={onFocusPick} />)}</ul>
        </details>
      )}
    </Surface>
  );
}

function Row({ r, onFocus, itemOf, onChanged, onFocusPick }: {
  r: RowView; onFocus: (taskId: string) => void;
  itemOf: (r: RowView) => { courseId: string; node: PNode; view: PView } | null; onChanged: () => void; onFocusPick: (key: string) => void;
}) {
  const focusable = !!r.taskId && r.tone !== 'done' && r.tone !== 'waiting';
  const item = itemOf(r);
  const parts = item ? leavesOf(item.view).length : 0;
  const hasMore = !!r.chances || !!r.revise || parts > 0;
  const [open, setOpen] = useState(false);
  /* One opening for everything about the requirement (2026-09-30: "it shows dates in a separate menu ... make it expand
     in the same place as the tasks"): its checklist, then every chance with its date. The row keeps the fact and where
     it stands. */
  return (
    <li className="grid gap-1.5" data-req={r.id} data-tone={r.tone} data-attempt={r.chances ? r.chances.attemptN : undefined}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_DOT[r.tone]}`} aria-hidden="true" />
          <button type="button" onClick={() => hasMore && setOpen((v) => !v)} disabled={!hasMore} aria-expanded={hasMore ? open : undefined}
            className={`min-w-0 flex-1 text-left ${hasMore ? 'cursor-pointer' : 'cursor-default'}`} data-req-open>
            <p className={`text-small font-medium ${r.tone === 'done' ? 'text-muted' : 'text-ink'}`}>
              {hasMore && (open ? <ChevronDown className="mr-1 inline h-3.5 w-3.5 text-muted" /> : <ChevronRight className="mr-1 inline h-3.5 w-3.5 text-muted" />)}
              {r.name}{!r.required && <span className="text-caption font-normal text-muted"> · optional</span>}
              {r.attemptWords && <span className="ml-2 text-caption font-medium text-muted" data-attempt-chip>{r.attemptWords}</span>}
            </p>
            {/* the label says what it is; under it the course's own name when it says more, and when it is due */}
            <p className="text-caption text-muted">{r.detail ? `${r.detail} · ` : ''}{r.dueWords}</p>
          </button>
        </div>
        {focusable && <button type="button" onClick={() => onFocus(r.taskId!)} className="flex shrink-0 items-center gap-1 rounded-chip px-1.5 py-0.5 text-caption font-semibold text-muted hover:bg-sunk hover:text-ink cursor-pointer" aria-label={`Focus on ${r.name}`}><Timer className="h-3.5 w-3.5" />Focus</button>}
      </div>
      <RequirementMeta row={r} className="pl-4" />
      {open && (
        <div className="ml-4 grid gap-4 border-l-2 border-rule py-1 pl-4" data-req-detail={r.id}>
          {item && parts > 0 && (
            <div className="grid gap-2">
              <p className="text-small font-semibold text-ink">What it takes</p>
              <WorkTree courseId={item.courseId} node={item.node} view={item.view} onChanged={onChanged} idPrefix={`pg-${r.id.replace(/[^A-Za-z0-9_-]/g, '_')}`}
                onFocus={(nodeId) => {
                  const find = (n: PNode): PNode | null => n.id === nodeId ? n : n.children.reduce<PNode | null>((a, c) => a || find(c), null);
                  const n = find(item.node);
                  if (n) onFocusPick(n.linkedTaskId ? 'task:' + n.linkedTaskId : `pp:${item.courseId}:${n.id}`);
                }} />
            </div>
          )}
          {(r.chances || r.revise) && (
            <div className="grid gap-2">
              <p className="text-small font-semibold text-ink">Dates and attempts</p>
              <RequirementBody row={r} onChanged={onChanged} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}
