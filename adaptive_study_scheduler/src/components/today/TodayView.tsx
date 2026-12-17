import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Play, Check, CalendarClock, AlertTriangle, Inbox, CircleSlash, Loader2, ArrowRight, MapPin, Plus, ChevronDown, ArrowLeftRight, CornerDownRight } from 'lucide-react';
import type { CalendarItem, Course, StudyBlock, TaskItem, MomentStep, FocusDayShape } from '../../types';
import { shapeOf, resetSteps } from '../../services/focusDay';
import { callServer, serverError, readCached } from '../../services/backendBridge';
import {
  buildTimeline, pickNowBlock, pickNextClass, dayTotals, comingUp, courseOf, cleanTitle, fmtMin, fmtClock, dayBounds, isSleepEntry, TimelineEntry, blockTitle,
} from '../../services/todayModel';
import { toClashes, chooseParams, pendingClashes, LectureClash } from '../../services/lectureClashes';
import { entryKind, kindStyle, KINDS } from '../../services/kinds';
import { PlacementWhyPanel } from '../PlacementWhyPanel';
import { Page, Surface, SectionHeader, EmptyState } from '../kit/Surface';
import { Button, IconButton } from '../kit/Button';
import { CourseChip, KindTag, PacePill, StatePill, courseName, entryName } from '../kit/Tags';
import { Meter } from '../kit/Meter';
import { Menu } from '../kit/Menu';
import { allocations, type BlockAllocation } from '../../services/blockParts';
import type { PassportEntry } from '../../services/focusWork';
import { Input } from '../kit/Field';
import { PassportStrip } from '../passport/PassportStrip';
import { write } from '../passport/WorkTree';
import { useToast } from '../kit/Toast';
import { harnessCatchUpUrl, openHarness, readHarnessBase } from '../../services/harnessLink';
import { RecapCard } from './RecapCard';
import { toRecapView, Recap } from '../../services/recapModel';
import type { Outlook } from '../../services/outlookModel';
import { SessionPrefill, todayStr } from '../../services/addModel';
import type { FitView } from '../../services/fitModel';
import { toVerdict } from '../../services/verdictModel';
import { fmtHours } from '../../services/outlookModel';
import { PlanChangesNote, type PlanChanges } from './PlanChangesNote';
import { WhatsNewNote, WHATS_NEW_ID } from './WhatsNewNote';
import { DayDoneBurst } from './DayDoneBurst';
import { anyLayerOpen } from '../kit/layers';
import { isTyping } from '../../hooks/useShortcuts';
import { useSwipe, slideIn } from '../../hooks/useSwipe';
import { readDeviceNote, writeDeviceNote } from '../../services/deviceNotes';

const clockOf = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/* Today: what to do now, what needs a decision, and the day in order (Era 3, on the kit).

   The order is the order of the questions a student has when they open the app between lectures: what now (the Now
   card), what needs me (Needs you), the day (a list, each row opening the block sheet), then the look-ahead (study
   against today's pace, exams, what is due) in a rail that drops below on a phone. */

interface TodayViewProps {
  /** Days from today to open on (Week opens a tapped day here). */
  initialDayOffset?: number;
  calendarItems: CalendarItem[];
  studyBlocks: StudyBlock[];
  tasks: TaskItem[];
  courses: Course[];
  /** Study minutes today's pace allows (pace.ts), 0 on a rest day. */
  paceCapMin: number;
  /** All-in (C4): no daily limit; the pace's cap is then only the size of a usual full day, said as such */
  allIn?: boolean;
  catchUpMinutes: number;
  /** Skipped lectures' catch-up: owed, never pressed. A muted line, not the attention callout. */
  quietCatchUpMin?: number;
  triageCount: number;
  onOpenCatchUp: () => void;
  onOpenTriage: () => void;
  onOpenEntry: (e: TimelineEntry) => void;
  onBlockDone: (id: string, done: boolean) => void;
  onDefer: (id: string) => void;
  /** what onDefer does to this block, in words ("Push to tomorrow", "Skip this pre-read") */
  deferLabel?: (id: string) => string;
  onPause: () => Promise<boolean>;
  onFocus: (blockId?: string) => void;
  /** Work on something else now (Focus's picker: the clock counts on what is picked, Q80) */
  onChooseWork?: () => void;
  /** "Not now" on a planned block (design round 3): it is let go, and the planner finds its time (release_block) */
  onNotNow?: (blockId: string) => void;
  /** A class from its own row: going, skipping, attended, missed (mark_lecture) */
  onLecture?: (entryId: string, status: 'attended' | 'missed' | 'skipped') => void;
  onOpenWork: () => void;
  onOpenWeek: () => void;
  onReplan: () => void;
  onToast: (msg: string) => void;
  /** A free gap was tapped: add a session there, at times the student can still change. */
  onAddAt?: (prefill: SessionPrefill) => void;
  /** the student's sleep window: an event that fills it is the night, not an entry */
  sleep?: { start: string; end: string };
  /** The engine's projection of the next days (deficitTelemetry.outlook). */
  outlook?: Outlook | null;
  /** Yesterday and the streak (studyRecap). */
  recap?: Recap | null;
  /** Study slots deleted today that are still kept empty (clearedSlotsToday); `scope` 'work' keeps only their work out. */
  clearedToday?: { count: number; minutes: number; scope?: 'work' | 'all' } | null;
  onReleaseCleared?: () => Promise<void> | void;
  /** Set the daily limit (the student's own setting) from the outlook's lever. */
  onSetDailyLimit?: (limit: number) => Promise<void> | void;
  /** The plan does not hold everything (SF3): one row that opens the decision; null when it fits or was kept. */
  fit?: FitView | null;
  onOpenFit?: () => void;
  /** The Progress tab (SF6): Coming up's "Progress" link. */
  onOpenProgress?: () => void;
  /** Add work (Q82): said where the deadlines are, not only behind the header's "+". */
  onAddWork?: () => void;
  /** The plan's shortfall even when the student kept it (C1: the verdict never says "fits" while it is short). */
  fitShortMin?: number;
  fitKept?: boolean;
  /** What the planner just changed (Q57), and each touched block's mark ("moved from 10:15"). */
  planChanges?: PlanChanges | null;
  changeMarks?: Map<string, string> | null;
  onDismissPlanChanges?: () => void;
  /** When the tick that finished today landed (Q58): the day's moment plays once. */
  dayDoneAt?: number | null;
  /** What was really studied today (Q78): the study log by course code (Focus, time logged by hand), never block lengths. */
  studiedToday?: { total: number; byCourse: Record<string, number> } | null;
  /** Q128: each day's shape for focus (the reset, hard, steady and light time, the last caffeine) */
  focusDays?: FocusDayShape[];
  /** Q128: Your focus (the report) */
  onOpenFocusReport?: () => void;
}

const DAY = 86400000;

export const TodayView: React.FC<TodayViewProps> = (p) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  /* "Go to this instead" / "Which will you go to?" (Q116): the student's answer for two overlapping things, with Undo;
     the app reads the day again by itself (App listens for the write) */
  const toastQ = useToast();
  const chooseMoment = (a: string, b: string, go: string) => {
    write(toastQ, 'moment_choose', { a, b, go }, 'Done: that one is where you will be.', () => {});
  };
  const ATTEND_SAID: Record<string, string> = { attended: 'you were there.', missed: 'missed.', substitute: 'its substitute is planned (2 h; change it in its passport).', excused: 'excused.' };
  const attendMoment = (s: MomentStep, answer: string) => {
    write(toastQ, 'passport_attendance', { courseId: s.courseId, nodeId: s.nodeId, answer }, `${s.name}: ${ATTEND_SAID[answer] || answer}`, () => {});
  };
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  const [dayOffset, setDayOffset] = useState(p.initialDayOffset || 0);
  /* a sideways flick moves a day on a phone (Q61), and every day change (flick, arrows, keys) slides the new day in from
     the side it came from */
  const swipeRef = useRef<HTMLDivElement>(null);
  useSwipe(swipeRef, { onLeft: () => setDayOffset((d) => d + 1), onRight: () => setDayOffset((d) => d - 1) });
  const prevOffset = useRef(dayOffset);
  useEffect(() => {
    const dir = dayOffset - prevOffset.current;
    prevOffset.current = dayOffset;
    if (dir) slideIn(swipeRef.current, dir);
  }, [dayOffset]);
  // the arrows move a day (Q60): only when nothing is open on top and nobody is typing in a field
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented || anyLayerOpen() || isTyping(e.target)) return;
      if (e.key === 'ArrowLeft') setDayOffset((d) => d - 1);
      else if (e.key === 'ArrowRight') setDayOffset((d) => d + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const viewMs = dayBounds(nowMs).start + dayOffset * DAY + 12 * 3600000;
  const isToday = dayOffset === 0;
  /* WHAT EACH BLOCK IS ALLOCATED FOR (design round 3): the passports, read from the cache and then fresh, tell which parts
     a block is time for (services/blockParts.ts) */
  const [passports, setPassports] = useState<PassportEntry[]>([]);
  useEffect(() => {
    const apply = (r: any) => { if (r && r.status === 'success') setPassports((r.passports || []).map((x: any) => ({ courseId: x.courseId, passport: x.passport, view: x.view }))); };
    readCached('get_passports', {}, apply).then(apply).catch(() => { /* without passports a block is just named */ });
  }, []);
  const alloc = useMemo(() => allocations(p.studyBlocks, passports, nowMs), [p.studyBlocks, passports, Math.floor(nowMs / 300000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showEarlier, setShowEarlier] = useState(false);

  // the student's own "Sleep" events are the day boundary, not part of the day's list
  const timeline = useMemo(() => buildTimeline(p.calendarItems, p.studyBlocks, viewMs, nowMs).filter((e) => !isSleepEntry(e, p.sleep)), [p.calendarItems, p.studyBlocks, viewMs, nowMs, p.sleep]);
  const totals = useMemo(() => dayTotals(timeline, dayBounds(viewMs)), [timeline, viewMs]);
  /* THE DAY'S RESET (Q128): the midday stretch the planner keeps free (focusDay.ts; the server shapes it, this only draws
     it). The rest of Q128's day drawing (the shape line, the last coffee, the kind of time on each block, the hard-hours
     note) was taken out on 2026-10-18: the student read none of it ("invisible"), and on their days the kinds of time
     could not be kept (the work is nearly all hard and due), so the tags described a plan breaking its own rule. */
  const shape = useMemo(() => shapeOf(p.focusDays, viewMs), [p.focusDays, viewMs]);
  const nowBlock = isToday ? pickNowBlock(timeline, nowMs) : null;
  const nextClass = isToday ? pickNextClass(timeline, nowMs) : null;
  /* One short "Coming up" list (SF6): the next exams and deadlines with how ready each will be at this pace. The outlook
     card, the exam and "due later" rails with their pace pills, and the crunch note said the same thing four ways. */
  const coming = useMemo(() => comingUp(p.tasks, p.calendarItems, (p.outlook as any)?.ready, nowMs), [p.tasks, p.calendarItems, p.outlook, nowMs]);
  // work with no deadline (dueAssumed) cannot miss one: never "won't fit before it is due" (X3c)
  /* Overdue work (W2): past its date, not done, not an exam. The planner plans it as soon as there is room, right after
     exams and deadlines in the next days; said here instead of "won't fit before it is due" (its date has passed). */
  const overdue = useMemo(() => p.tasks.filter((t) => !t.isDone && !t.dueAssumed && t.dueDate && new Date(t.dueDate).getTime() < nowMs
    && t.category !== 'exam' && t.category !== 'revision'), [p.tasks, nowMs]);
  const recapView = useMemo(() => toRecapView(p.recap, nowMs, (id) => { const t = p.tasks.find((x) => x.id === id); return t ? (t.reqLabel || t.title) : null; }), [p.recap, nowMs, p.tasks]);

  // lecture clashes waiting for an answer
  const [clashes, setClashes] = useState<LectureClash[]>([]);
  const [answering, setAnswering] = useState<string | null>(null);
  const loadClashes = async () => {
    try {
      const apply = (r: any) => setClashes(toClashes(r).clashes);
      apply(await readCached('get_pending_overlaps', {}, apply));   // Today remounts on every tab switch (speed)
    } catch {
      /* a convenience: a failed read shows no rows, and the email link still works */
    }
  };
  useEffect(() => { loadClashes(); }, []);
  const openClashes = pendingClashes(clashes);
  const answerClash = async (c: LectureClash, choice: string) => {
    setAnswering(c.key);
    try {
      const res = await callServer('choose_lecture', chooseParams(c.key, choice));
      const err = serverError(res);
      p.onToast(err ? 'Not saved: ' + err : res?.choiceResult?.message || 'Saved.');
      if (!err) { await loadClashes(); p.onReplan(); }
    } catch (e: any) {
      p.onToast('Not saved: ' + (e?.message || 'check the connection.'));
    } finally {
      setAnswering(null);
    }
  };

  // said once on this device (Q71)
  const [whatsNew, setWhatsNew] = useState(() => readDeviceNote('whats_new') !== WHATS_NEW_ID);
  const [confirmPause, setConfirmPause] = useState(false);
  const [pausing, setPausing] = useState(false);
  const pause = async () => {
    setPausing(true);
    await p.onPause();
    setPausing(false);
    setConfirmPause(false);
  };

  const dateLabel = new Date(viewMs).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  // said only when the time really is kept empty: under the default ('work') other work may use it, so nothing is
  const cleared = isToday && p.clearedToday && p.clearedToday.count > 0 && p.clearedToday.minutes >= 20 && p.clearedToday.scope !== 'work' ? p.clearedToday : null;
  /* THE VERDICT (C1) and "Done for today" (C2): one sentence first; when the day's blocks are all done, Today folds
     to that sentence and tomorrow's start, and the rest waits behind "Show the rest". */
  const dayBlocks = timeline.filter((e) => e.source === 'block' && e.blockType !== 'pre_read' && e.blockType !== 'post_review');
  // named by its requirement, as every row is ("Re-exam 2 (problem sets)", not the feed's full exam name)
  const nextBlock = useMemo(() => p.studyBlocks.map((b) => ({ startMs: new Date(b.startTime).getTime(), title: blockTitle(b), done: b.isCompleted }))
    .filter((b) => b.startMs >= dayBounds(nowMs).end && !b.done).sort((a, b) => a.startMs - b.startMs)[0] || null, [p.studyBlocks, nowMs]);
  // what was really studied today (Q78): the study log, never the blocks' lengths
  const courseByCode = (k: string) => p.courses.find((c) => c.code === k || c.id === k || c.code.toUpperCase() === k.toUpperCase());
  const studiedMin = isToday && p.studiedToday ? Math.round(p.studiedToday.total) : 0;
  const verdict = isToday ? toVerdict({
    shortMin: p.fitShortMin || 0, fitKept: !!p.fitKept,
    horizonWords: p.fit ? (p.fit.headline.match(/before (.+)$/) || [])[1] || null : null,
    // which days are over (Q92): the verdict names them, with what gets less time there
    crunch: p.fit && p.fit.crunch ? p.fit.crunch : null,
    blocksToday: dayBlocks.length, blocksLeft: totals.blocksLeft,
    doneMin: studiedMin, restDay: p.paceCapMin === 0 && dayBlocks.length === 0,
    next: nextBlock ? { startMs: nextBlock.startMs, title: nextBlock.title } : null, nowMs, allIn: !!p.allIn,
  }) : null;
  const [showRest, setShowRest] = useState(false);
  /* TODAY'S STUDY IS WHAT WAS STUDIED (Q78, 2026-10-06, the student: "it seems like it is the blocks that I've studied
     that count, when it should be the amount of focus that I'm doing"): the day's summary, the verdict's "studied" and
     the moment's colours come from the study log (Focus, time logged by hand), by course, not from ticked blocks. The
     "Did you do it?" question for a passed block (Q59) is gone: it was answered by ticking blocks that were not done. */
  const dayCourses = useMemo(() => (isToday && p.studiedToday ? Object.keys(p.studiedToday.byCourse) : [])
    .map((k) => ({ courseId: courseByCode(k)?.id || k, min: Math.round(p.studiedToday!.byCourse[k]) }))
    .filter((c) => c.min > 0).sort((a, b) => b.min - a.min), [p.studiedToday, p.courses, isToday]); // eslint-disable-line react-hooks/exhaustive-deps
  const [burstAt, setBurstAt] = useState<number | null>(null);
  useEffect(() => { if (p.dayDoneAt && isToday) setBurstAt(p.dayDoneAt); }, [p.dayDoneAt, isToday]);
  const folded = !!verdict && verdict.state === 'done' && !showRest;
  /* "Won't fit before it is due" rows are gone (SF3/SF6), and the fit decision is the verdict's own action (C1). */
  const needsYou = isToday && (!!cleared || openClashes.length > 0 || p.triageCount > 0 || overdue.length > 0);
  const over = p.paceCapMin > 0 && totals.studyMin > p.paceCapMin;
  /* what is behind you folds into one line once it is three or more (design round 3): the day starts at what is next */
  // only what is finished with: a block ticked done, a class or event that is over. A block that was not done stays in view.
  // A class that still waits on an answer (Were you there?, a missed mandatory step, a clash decision) stays in view.
  const waitsOnYou = (e: (typeof timeline)[number]) => !!e.clash
    || (!!e.step && !!attendMoment && ((!e.step.attendance && (e.state === 'past' || e.state === 'missed')) || (e.step.mandatory && !e.step.substituteId && e.step.attendance === 'missed')));
  const earlier = isToday ? timeline.filter((e) => e.endMs <= nowMs && (e.source === 'block' ? e.state === 'done' : e.state === 'past') && !waitsOnYou(e)) : [];
  const foldEarlier = earlier.length >= 3 && !showEarlier;
  const earlierKeys = new Set(earlier.map((e) => e.id + ':' + e.startMs));
  /* where the reset and the last-coffee line go in the day's list: before the first entry that starts at or after them */
  const firstFrom = (ms: number) => { const k = timeline.findIndex((x) => x.startMs >= ms); return k < 0 ? timeline.length : k; };
  const resetIdx = shape && shape.reset ? firstFrom(shape.reset.startMs) : -1;

  return (
    <div ref={swipeRef} data-swipe-days>
    <Page
      id="today-view"
      eyebrow={isToday ? undefined : dayOffset === 1 ? 'Tomorrow' : dayOffset === -1 ? 'Yesterday' : ' '}
      title={dateLabel}
      subtitle={<>{totals.classMin > 0 ? `${fmtMin(totals.classMin)} of classes and ` : 'No classes, '}{fmtMin(totals.studyMin)} of study{isToday && totals.blocksLeft > 0 ? `, ${totals.blocksLeft} block${totals.blocksLeft === 1 ? '' : 's'} to go` : ''}.</>}
      right={
        <div className="flex items-center gap-0.5 rounded-full border border-rule bg-surface p-0.5">
          <IconButton label="Previous day" onClick={() => setDayOffset((d) => d - 1)}><ChevronLeft className="h-4 w-4" /></IconButton>
          <Button size="sm" variant="quiet" onClick={() => setDayOffset(0)} disabled={isToday}>Today</Button>
          <IconButton label="Next day" onClick={() => setDayOffset((d) => d + 1)}><ChevronRight className="h-4 w-4" /></IconButton>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 content-start gap-5">
          {/* the one thing to do now comes first (design round 3); the verdict and the notes follow it */}
          {!folded && isToday && (
            <Surface id="today-now-card" pad={false} className={`overflow-hidden ${nowBlock && nowBlock.startMs <= nowMs && nowMs < nowBlock.endMs ? 'sf-glow' : ''}`}
              style={nowBlock ? ({ ['--glow' as any]: KINDS[entryKind(nowBlock)].hex } as React.CSSProperties) : undefined}>
              {nowBlock ? (
                <NowBlock entry={nowBlock} course={courseOf(p.courses, nowBlock.courseId)} nowMs={nowMs}
                  onFocus={() => p.onFocus(nowBlock.id)} onDone={() => p.onBlockDone(nowBlock.id, true)} onDefer={() => p.onDefer(nowBlock.id)} deferLabel={p.deferLabel ? p.deferLabel(nowBlock.id) : undefined} onNotNow={p.onNotNow ? () => p.onNotNow!(nowBlock.id) : undefined} alloc={alloc[nowBlock.id]} onOpen={() => p.onOpenEntry(alloc[nowBlock.id] ? { ...nowBlock, alloc: alloc[nowBlock.id] } : nowBlock)} onChooseWork={p.onChooseWork} />
              ) : (
                <div className="grid gap-1 p-5">
                  <p className="text-small font-medium text-ok">Nothing left to study today</p>
                  <p className="text-title font-semibold text-ink">{nextClass ? `Next: ${nextClass.label.toLowerCase()} at ${fmtClock(nextClass.startMs)}` : 'The rest of the day is yours.'}</p>
                  {nextClass && <p className="text-small text-muted">{nextClass.title}</p>}
                  {p.onChooseWork && <div className="pt-2"><Button id="today-choose-work" icon={<Play className="h-4 w-4" />} onClick={p.onChooseWork}>Work on something</Button></div>}
                </div>
              )}
              {/* THE DAY SO FAR (2026-09-28: "today shows some kind of progression of what is done"): the day's study blocks
                  in order, one segment each (done filled, the one running now marked), and the count and the time. */}
              {dayBlocks.length > 0 && (
                <div id="today-progress" className="grid gap-1.5 border-t border-rule px-5 py-3 sm:px-6" aria-label={`${dayBlocks.filter((e) => e.state === 'done').length} of ${dayBlocks.length} blocks done`}>
                  <div className="flex gap-1" data-day-strip>
                    {dayBlocks.map((e) => {
                      const mins = Math.max(10, Math.round((e.endMs - e.startMs) / 60000));
                      const c = courseOf(p.courses, e.courseId);
                      return (
                        <button key={e.id + ':' + e.startMs} type="button" onClick={() => p.onOpenEntry(e)} title={`${cleanTitle(e.title)} · ${fmtClock(e.startMs)}${e.state === 'done' ? ' · done' : e.state === 'now' ? ' · now' : ''}`}
                          data-strip-state={e.state} style={{ flexGrow: mins, flexBasis: 0 }}
                          className={`h-1.5 min-w-[6px] rounded-full cursor-pointer ${e.state === 'done' ? 'bg-ok' : e.state === 'now' ? 'bg-ink/45' : e.state === 'past' ? 'bg-rule' : 'bg-sunk'}`}>
                          <span className="sr-only">{c ? courseName(c) : ''}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-caption text-muted" id="today-studied">
                    <span className="tabular text-ink">{fmtMin(studiedMin)}</span> studied today · <span className="tabular">{fmtMin(totals.studyMin)}</span> planned
                  </p>
                </div>
              )}
              {nowBlock && <div className="border-t border-rule px-5 py-3 sm:px-6"><PlacementWhyPanel blockId={nowBlock.id} bare /></div>}
              {totals.blocksLeft > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule px-5 py-3 text-small">
                  {confirmPause ? (
                    <>
                      <span className="text-ink">Take the rest of today off? Today’s remaining blocks move to other days. You can undo it.</span>
                      <span className="flex gap-2">
                        <Button size="sm" variant="quiet" onClick={() => setConfirmPause(false)}>Cancel</Button>
                        <Button size="sm" variant="primary" id="today-pause-confirm" busy={pausing} onClick={pause}>Take today off</Button>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-muted">Can’t study today?</span>
                      <button type="button" id="today-pause-btn" onClick={() => setConfirmPause(true)} className="font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">Take the rest of today off</button>
                    </>
                  )}
                </div>
              )}
            </Surface>
          )}

          {verdict && (
            <div id="today-verdict" data-state={verdict.state} style={{ position: 'relative' }}
              className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-l-[3px] pl-4 ${verdict.state === 'done' ? (verdict.tone === 'ok' ? 'border-ok py-2' : 'border-rule py-2') : verdict.tone === 'attention' ? 'border-attention py-1' : 'border-rule py-1'}`}>
              <div className="grid min-w-[min(100%,16rem)] flex-1 gap-0.5">
                <p className={`${verdict.state === 'done' ? 'text-title' : 'text-body'} font-semibold ${verdict.tone === 'attention' ? 'text-attention' : 'text-ink'}`}>{verdict.headline}</p>
                <p className="text-small text-muted">{verdict.detail}</p>
                {/* the day's summary when it is done (Q58): what each course got today */}
                {verdict.state === 'done' && dayCourses.length > 0 && (
                  <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-small text-ink" data-day-summary>
                    {dayCourses.map((c) => (
                      <span key={c.courseId} className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: courseOf(p.courses, c.courseId)?.color || 'var(--sf-faint)' }} />
                        {courseName(courseOf(p.courses, c.courseId)) || c.courseId} <span className="tabular font-medium">{fmtMin(c.min)}</span>
                      </span>
                    ))}
                  </p>
                )}
              </div>
              {burstAt && <DayDoneBurst key={burstAt} colors={dayCourses.map((c) => courseOf(p.courses, c.courseId)?.color).filter((x): x is string => !!x)} onEnd={() => setBurstAt(null)} />}
              <div className="flex flex-wrap gap-2">
                {verdict.action === 'fit' && p.onOpenFit && <Button size="sm" variant={verdict.state === 'decide' ? 'primary' : 'quiet'} id="today-fit" onClick={p.onOpenFit}>Choose what changes</Button>}
                {verdict.state === 'done' && <Button size="sm" variant="quiet" id="today-show-rest" onClick={() => setShowRest((x) => !x)}>{showRest ? 'Fold it away' : 'Show the rest'}</Button>}
              </div>
            </div>
          )}
          {isToday && p.planChanges && p.onDismissPlanChanges && (
            <PlanChangesNote id="today-plan-changes" changes={p.planChanges} courses={p.courses} nowMs={nowMs} onDismiss={p.onDismissPlanChanges} />
          )}
          {isToday && whatsNew && <WhatsNewNote onDismiss={() => { writeDeviceNote('whats_new', WHATS_NEW_ID); setWhatsNew(false); }} />}
          {/* folded: only what cannot wait until tomorrow (an irreversible question at its last moment) */}
          {folded && <PassportStrip courses={p.courses} onlyInterrupt />}
          {!folded && isToday && recapView && <RecapCard view={recapView} />}
          {!folded && needsYou && (
            <section id="today-needs-you" className="grid gap-2.5">
              <SectionHeader title="Needs you" />
              <Surface pad={false} className="divide-y divide-rule">
                {openClashes.map((c) => (
                  <div key={c.key} className="grid gap-2.5 p-4" data-clash={c.key}>
                    <NeedHead icon={<AlertTriangle className="h-4 w-4" />} tone="attention" title="Which lecture did you go to?"
                      detail={`${[c.date, c.time].filter(Boolean).join(' at ')} · ${c.overlapMin} min overlap. The other one is listed in Catch-up.`} />
                    <div className="flex flex-wrap gap-2 pl-10">
                      {c.courses.map((course, i) => (
                        <button key={course + i} type="button" disabled={answering !== null} onClick={() => answerClash(c, course)}
                          className="rounded-control border border-rule px-3 py-1.5 text-left text-small hover:bg-sunk disabled:opacity-50 cursor-pointer">
                          <span className="font-semibold text-ink">{course}</span>
                          {c.titles[i] && <span className="block text-caption text-muted">{c.titles[i]}</span>}
                        </button>
                      ))}
                      <Button variant="quiet" disabled={answering !== null} onClick={() => answerClash(c, 'none')}>
                        {answering === c.key ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Neither'}
                      </Button>
                    </div>
                  </div>
                ))}
                {cleared && p.onReleaseCleared && (
                  <NeedRow icon={<CalendarClock className="h-4 w-4" />} tone="neutral" id="today-cleared"
                    title={`${fmtMin(cleared.minutes)} of today is being kept empty`}
                    detail={`You deleted ${cleared.count} study block${cleared.count === 1 ? '' : 's'} today, so the planner leaves those slots free until they pass. Want the time back for other work?`}
                    action="Use this time" onClick={() => { p.onReleaseCleared!(); }} />
                )}
                {p.triageCount > 0 && (
                  <NeedRow icon={<Inbox className="h-4 w-4" />} tone="neutral" title={`${p.triageCount} question${p.triageCount === 1 ? '' : 's'} for you`}
                    detail="Exams to confirm, or calendar items the planner was not sure about. It plans around them once you answer." action="Answer" onClick={p.onOpenTriage} />
                )}
                {overdue.length > 0 && (
                  <NeedRow icon={<AlertTriangle className="h-4 w-4" />} tone="attention" id="today-overdue"
                    title={`${overdue.length} overdue, being planned as soon as there is room`}
                    detail={`${overdue.slice(0, 3).map((t) => t.title).join(', ')}${overdue.length > 3 ? ` and ${overdue.length - 3} more` : ''}. Right after exams and deadlines in the next days. Tick done, set a new date, or drop.`}
                    action="Open" onClick={p.onOpenWork} />
                )}
              </Surface>
            </section>
          )}

          {/* the course passports' one question ("What's next?"), after what needs you now */}
          {!folded && isToday && <PassportStrip courses={p.courses} />}

          {!folded && <section className="grid gap-2.5">
            <SectionHeader title={isToday ? 'Your day' : 'That day'} right={<span className="flex gap-1">{p.onAddAt && <Button id="today-add-session" size="sm" variant="quiet" icon={<Plus className="h-4 w-4" />} onClick={() => p.onAddAt!({ date: todayStr(viewMs), start: '', end: '' })}>Session</Button>}<Button size="sm" variant="quiet" onClick={p.onOpenWeek}>Week</Button></span>} />
            <Surface pad={false} className="p-2 sm:p-3" id="today-timeline">
              {timeline.length === 0 ? (
                <EmptyState title={`Nothing is scheduled${isToday ? ' today' : ''}.`} />
              ) : (
                <ol className="grid">
                  {(() => {
                    return earlier.length >= 3 ? (
                      <li className="px-1 pb-1" data-earlier-fold>
                        <button type="button" onClick={() => setShowEarlier((x) => !x)} aria-expanded={showEarlier}
                          className="flex w-full items-center justify-between gap-3 rounded-control bg-sunk px-3 py-2 text-left text-small text-muted hover:text-ink cursor-pointer">
                          <span><Check className="mr-1.5 inline h-3.5 w-3.5 text-ok" aria-hidden="true" />{earlier.length} earlier item{earlier.length === 1 ? '' : 's'} behind you{studiedMin > 0 ? ` · ${fmtMin(studiedMin)} focused` : ''}</span>
                          <span className="inline-flex items-center gap-1 font-medium text-ink">{showEarlier ? 'Hide' : 'Show'}<ChevronDown className={`h-4 w-4 transition-transform ${showEarlier ? 'rotate-180' : ''}`} /></span>
                        </button>
                      </li>
                    ) : null;
                  })()}
                  {timeline.map((e, i) => {
                    if (foldEarlier && earlierKeys.has(e.id + ':' + e.startMs)) return null;
                    // the reset (Q128) holds its own time: the free gap after it starts where it ends
                    const resetHere = !!shape && !!shape.reset && resetIdx === i && !(foldEarlier && shape.reset.endMs <= nowMs);
                    const prevEnd0 = i > 0 ? Math.max(...timeline.slice(0, i).map((x) => x.endMs)) : 0;
                    const prevEnd = shape && shape.reset && resetIdx <= i && shape.reset.endMs <= e.startMs ? Math.max(prevEnd0, shape.reset.endMs) : prevEnd0;
                    const gap = i > 0 ? Math.round((e.startMs - prevEnd) / 60000) : 0;
                    /* NOW (Q59): a line at the moment, before the first entry that has not started; inside a free gap it is
                       an offer ("Free now until 12:15") rather than a line, since that is the time a session could use */
                    const nowHere = isToday && e.startMs > nowMs && (i === 0 || timeline[i - 1].startMs <= nowMs);
                    const freeNow = nowHere && i > 0 && prevEnd <= nowMs ? Math.round((e.startMs - nowMs) / 60000) : 0;
                    const offer = freeNow >= 15;
                    return (
                      /* id AND start: a recurring event's occurrences share one id (two "Personal" 23:20s in one day) */
                      <React.Fragment key={e.id + ':' + e.startMs}>
                        {/* the reset where it falls in time: after the now line when it is later */}
                        {resetHere && !(nowHere && nowMs < shape!.reset!.startMs) && <ResetRow reset={shape!.reset!} nowMs={nowMs} />}
                        {offer && (
                          <li className="py-1 pl-[60px]" data-now-free>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-sunk px-3 py-2">
                              <span className="tabular text-caption font-semibold text-over">{clockOf(nowMs)}</span>
                              <span className="min-w-0 flex-1 text-small text-ink">Free now until <span className="tabular font-medium">{clockOf(e.startMs)}</span> <span className="text-muted">({fmtMin(freeNow)})</span></span>
                              {p.onAddAt && (
                                <button type="button" data-now-free-use
                                  onClick={() => { const s0 = Math.ceil(nowMs / 300000) * 300000; p.onAddAt!({ date: todayStr(s0), start: clockOf(s0), end: clockOf(Math.min(e.startMs - 5 * 60000, s0 + Math.min(freeNow, 50) * 60000)) }); }}
                                  className="text-small font-semibold text-ink underline-offset-2 hover:underline cursor-pointer">Use it</button>
                              )}
                            </div>
                          </li>
                        )}
                        {nowHere && !offer && (
                          <li className="flex items-center gap-2 py-1 pl-[60px]" data-now-line aria-label={`Now, ${clockOf(nowMs)}`}>
                            <span className="tabular text-caption font-semibold text-over">{clockOf(nowMs)}</span><span className="h-0.5 flex-1 rounded-full bg-over/70" />
                          </li>
                        )}
                        {resetHere && nowHere && nowMs < shape!.reset!.startMs && <ResetRow reset={shape!.reset!} nowMs={nowMs} />}
                        {gap >= 20 && !offer && !(isToday && e.startMs <= nowMs) && (
                          <li className="pl-[68px]">
                            <button type="button" data-gap={i} aria-label={`${fmtMin(gap)} free, add a session`} disabled={!p.onAddAt}
                              onClick={() => p.onAddAt?.({ date: todayStr(prevEnd), start: clockOf(prevEnd), end: clockOf(Math.min(e.startMs, prevEnd + Math.min(gap, 50) * 60000)) })}
                              className="group flex w-full items-center gap-3 rounded-control py-1.5 text-caption text-faint hover:bg-sunk hover:text-ink cursor-pointer">
                              <span className="h-px flex-1 border-t border-dashed border-rule" /><Plus className="h-3.5 w-3.5 opacity-60 group-hover:opacity-100" />{fmtMin(gap)} free<span className="h-px flex-1 border-t border-dashed border-rule" />
                            </button>
                          </li>
                        )}
                        <TimelineRow e={e} course={courseOf(p.courses, e.courseId)} mark={p.changeMarks ? p.changeMarks.get(e.id) : undefined} onChoose={chooseMoment} onAttend={attendMoment}
                          clashNames={e.clashesWith.map((id) => timeline.find((x) => x.id === id)?.title || '').filter(Boolean)}
                          onOpen={() => p.onOpenEntry(alloc[e.id] ? { ...e, alloc: alloc[e.id] } : e)} onToggle={() => p.onBlockDone(e.id, e.state !== 'done')} alloc={alloc[e.id]} onLecture={p.onLecture} />
                      </React.Fragment>
                    );
                  })}
                  {shape && shape.reset && resetIdx >= timeline.length && <ResetRow reset={shape.reset} nowMs={nowMs} />}
                  {/* everything today has started: the line goes after the last entry */}
                  {isToday && timeline[timeline.length - 1].startMs <= nowMs && (
                    <li className="flex items-center gap-2 py-1 pl-[60px]" data-now-line aria-label={`Now, ${clockOf(nowMs)}`}>
                      <span className="tabular text-caption font-semibold text-over">{clockOf(nowMs)}</span><span className="h-0.5 flex-1 rounded-full bg-over/70" />
                    </li>
                  )}
                </ol>
              )}
            </Surface>
          </section>}
        </div>

        {!folded && <aside className="grid min-w-0 content-start gap-5">
          <Surface className="grid gap-3">
            <SectionHeader title={isToday && dayBlocks.length > 0 ? 'Your pace' : `Study ${isToday ? 'today' : 'that day'}`} />
            {/* the hero card's strip already says how much is done today; said here only when that strip is not shown */}
            {!(isToday && dayBlocks.length > 0) && <>
              <div className="flex items-baseline gap-1.5">
                <span className="text-heading font-semibold tabular text-ink">{fmtMin(totals.studyDoneMin)}</span>
                <span className="text-small text-muted">of {fmtMin(totals.studyMin)} done</span>
              </div>
              <Meter value={totals.studyDoneMin} max={Math.max(1, totals.studyMin)} tone="ok" label="Study done" />
            </>}
            <p className="text-caption text-muted">
              {/* All-in has no daily limit (2026-10-01: "Your pace allows up to 5h" under an All-in pill, over a 12 h plan) */}
              {p.allIn
                ? `All-in: no daily limit.${over ? ` Today is ${fmtMin(totals.studyMin - p.paceCapMin)} past a usual full day (${fmtMin(p.paceCapMin)}).` : ''}`
                : <>{p.paceCapMin > 0 ? `Your pace allows up to ${fmtMin(p.paceCapMin)}.` : 'Rest day: no study planned.'}{over ? ' The plan is over it today.' : ''}</>}
            </p>
            {p.onOpenFocusReport && (
              <button type="button" id="today-focus-report" onClick={p.onOpenFocusReport} className="justify-self-start text-left text-caption font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">Your focus: the hours you focused, and when</button>
            )}
            {p.catchUpMinutes > 0 && (
              <button type="button" onClick={p.onOpenCatchUp} className="flex items-center justify-between rounded-control bg-attention-soft px-3 py-2 text-left text-small text-attention cursor-pointer">
                <span>{fmtMin(p.catchUpMinutes)} of catch-up booked</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {(p.quietCatchUpMin || 0) > 0 && (
              <button type="button" onClick={p.onOpenCatchUp} id="today-quiet-catchup" className="justify-self-start text-caption text-muted hover:text-ink hover:underline cursor-pointer">
                {fmtMin(p.quietCatchUpMin || 0)} of missed lectures listed, nothing booked
              </button>
            )}
          </Surface>

          <Surface className="grid gap-3" id="today-coming">
            <SectionHeader title="Coming up" right={<span className="flex gap-1">
              {p.onAddWork && <Button id="today-add-work" size="sm" variant="quiet" icon={<Plus className="h-4 w-4" />} onClick={p.onAddWork}>Add work</Button>}
              {p.onOpenProgress ? <Button size="sm" variant="quiet" onClick={p.onOpenProgress}>Progress</Button> : <Button size="sm" variant="quiet" onClick={p.onOpenWork}>All work</Button>}
            </span>} />
            {coming.length === 0 ? (
              <p className="text-small text-muted">No exams or deadlines coming up.</p>
            ) : (
              <ul className="grid gap-2.5">
                {coming.map((x) => (
                                    <li key={x.id} className="flex items-start gap-3" data-coming={x.kind}>
                                        <span className="grid w-11 shrink-0 justify-items-center leading-none" title={`${Math.max(0, Math.floor(x.daysLeft))} days`}>
                      <span className="tabular text-heading font-bold text-ink">{Math.max(0, Math.floor(x.daysLeft))}</span>
                      <span className="mt-0.5 text-caption text-muted">{Math.max(0, Math.floor(x.daysLeft)) === 1 ? 'day' : 'days'}</span>
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-small font-medium text-ink">{x.title}</p>
                      {x.detail && <p className="truncate text-caption text-muted" data-coming-detail>{x.detail}</p>}
                      <p className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
                        <CourseChip course={courseOf(p.courses, x.courseId)} />
                        {x.kind === 'exam' ? 'Exam' : 'Due'} {new Date(x.dueMs).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
                      </p>
                      {x.readyWords && <p className={`text-caption ${x.tone === 'ok' ? 'text-ok' : 'text-attention'}`} data-coming-ready>{x.readyWords.charAt(0).toUpperCase() + x.readyWords.slice(1)}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Surface>
        </aside>}
      </div>
    </Page>
    </div>
  );
};

function NeedHead({ icon, tone, title, detail }: { icon: React.ReactNode; tone: 'attention' | 'over' | 'neutral'; title: string; detail: string }) {
  const cls = tone === 'over' ? 'bg-over-soft text-over' : tone === 'attention' ? 'bg-attention-soft text-attention' : 'bg-sunk text-ink';
  return (
    <div className="flex min-w-0 items-start gap-3">
      <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${cls}`}>{icon}</span>
      <div className="min-w-0">
        <p className="text-small font-semibold text-ink">{title}</p>
        <p className="text-small text-muted">{detail}</p>
      </div>
    </div>
  );
}

function NeedRow(props: { icon: React.ReactNode; tone: 'attention' | 'over' | 'neutral'; title: string; detail: string; action: string; onClick: () => void; id?: string }) {
  return (
    <div className="flex items-start gap-3 p-4" id={props.id}>
      <div className="min-w-0 flex-1"><NeedHead icon={props.icon} tone={props.tone} title={props.title} detail={props.detail} /></div>
      <Button size="sm" variant="secondary" className="!rounded-full" onClick={props.onClick}>{props.action}</Button>
    </div>
  );
}

function NowBlock(props: { entry: TimelineEntry; course?: Course; nowMs: number; alloc?: BlockAllocation; onFocus: () => void; onDone: () => void; onDefer: () => void; deferLabel?: string; onNotNow?: () => void; onOpen: () => void; onChooseWork?: () => void }) {
  const { entry: e, course, nowMs, alloc } = props;
  const running = e.startMs <= nowMs && nowMs < e.endMs;
  const minsTo = Math.max(0, Math.round(((running ? e.endMs : e.startMs) - nowMs) / 60000));
  const kind = entryKind(e);
  // a pre-read or review belongs to its class: it is skipped for it, never "let go" (Q66); any other block is let go
  const isPrep = /^Skip/.test(props.deferLabel || '');
  /* A DEPARTURE LINE (2026-10-02). What the student needs from here is when, and what: the time is set large in the
     timetable face, the work beside it. Running, the large figure is what is left of it. */
  return (
    <div className="grid gap-5 p-5 sm:p-6">
      <button type="button" onClick={props.onOpen} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-5 gap-y-1 text-left cursor-pointer" data-now-state={running ? 'now' : 'next'}>
        {/* on a phone the figure and its words share the first line and the work gets the full width under them */}
        <span className="tabular font-bold text-figure text-ink sm:row-span-2 sm:text-figure-lg" data-now-figure>
          {running ? fmtMin(minsTo) : fmtClock(e.startMs)}
        </span>
        <span className="min-w-0 self-center text-small text-muted sm:self-end">
          {running
            ? <>left, until <span className="tabular text-ink">{fmtClock(e.endMs)}</span></>
            : <>next, in <span className="tabular font-medium text-ink">{fmtMin(minsTo)}</span>, until <span className="tabular">{fmtClock(e.endMs)}</span></>}
        </span>
        <span className="col-span-2 grid min-w-0 gap-1 sm:col-span-1 sm:col-start-2">
          <span className="line-clamp-2 text-title font-semibold text-ink sm:text-heading">{entryName(e.title, course, e.label)}</span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-muted"><KindTag kind={kind} label={e.label} /><CourseChip course={course} /></span>
          {/* what the passport put into this block: the next parts of the work, and where this block stands among the week's */}
          {alloc && (
            <span className="mt-1 grid gap-0.5" data-now-alloc>
              <span className="flex items-start gap-1.5 text-small text-ink"><CornerDownRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span className="min-w-0">{alloc.parts[0].name}{alloc.parts.length > 1 ? <span className="text-muted"> +{alloc.parts.length - 1} more</span> : null}</span></span>
              <span className="pl-5 text-caption text-muted">Block {alloc.nth} of {alloc.of} this week for this · {alloc.partsLeft} part{alloc.partsLeft === 1 ? '' : 's'} left</span>
            </span>
          )}
        </span>
      </button>
      {running && <Meter value={nowMs - e.startMs} max={e.endMs - e.startMs} thin label="Time through the block" />}
      <div className="flex flex-wrap items-center gap-2">
        <Button id="today-start-focus" variant="primary" icon={<Play className="h-4 w-4" />} onClick={props.onFocus}>Focus</Button>
        {/* do something else instead (2026-10-01): the chosen work replaces what is planned, nothing is missed */}
        {props.onChooseWork && <Button id="today-choose-work" variant="secondary" icon={<ArrowLeftRight className="h-4 w-4" />} onClick={props.onChooseWork}>Work on something else</Button>}
        {/* NOT NOW (design round 3): not sent to a day and a time; the planner finds one. A pre-read or review is skipped. */}
        <button type="button" id="today-defer" onClick={isPrep || !props.onNotNow ? props.onDefer : props.onNotNow}
          className="inline-flex items-center gap-1.5 px-1 text-small font-medium text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer">
          {isPrep ? <><CircleSlash className="h-4 w-4" />{props.deferLabel}</> : 'Not now'}
        </button>
      </div>
    </div>
  );
}

/* THE MIDDAY RESET (Q128): the one stretch the planner keeps free of study, with what goes in it and when. */
function ResetRow({ reset, nowMs }: { reset: { startMs: number; endMs: number }; nowMs: number }) {
  const steps = resetSteps(reset);
  const past = reset.endMs <= nowMs, now = reset.startMs <= nowMs && nowMs < reset.endMs;
  return (
    <li className={`grid gap-1 rounded-control px-2 py-2 ${now ? 'bg-sunk' : ''} ${past ? 'opacity-60' : ''}`} data-entry="reset" data-kind="reset">
      <div className="flex items-stretch gap-3">
        <div className="w-14 shrink-0 text-right">
          <p className="text-body font-semibold tabular text-ink">{fmtClock(reset.startMs)}</p>
          <p className="text-caption tabular text-faint">{fmtClock(reset.endMs)}</p>
        </div>
        <div className="min-w-0 flex-1 py-0.5 pl-2.5" style={{ borderLeft: '3px solid var(--sf-kind-rest)' }}>
          <span className="block text-body font-medium text-ink">Reset</span>
          <span className="mt-0.5 block text-caption text-muted">
            {steps.map((s, i) => <React.Fragment key={s.label}>{i > 0 ? ' · ' : ''}{i > 0 && <span className="tabular">{fmtClock(s.startMs)} </span>}{s.label.toLowerCase()}</React.Fragment>)}
          </span>
          <span className="mt-0.5 block text-caption text-faint">Lie down at most 20 minutes; one nap a day, never in the evening.</span>
        </div>
      </div>
    </li>
  );
}

function TimelineRow(props: { e: TimelineEntry; course?: Course; clashNames: string[]; onOpen: () => void; onToggle: () => void; mark?: string; alloc?: BlockAllocation; onLecture?: (entryId: string, status: 'attended' | 'missed' | 'skipped') => void; onChoose?: (a: string, b: string, go: string) => void; onAttend?: (s: MomentStep, answer: string) => void }) {
  const { e, course } = props;
  const kind = entryKind(e);
  const isBlock = e.source === 'block';
  const done = e.state === 'done';
  const now = e.state === 'now';
  // a class (not an exam, not a block): going, skipping, attended, missed, on the row itself (design round 3)
  const attendable = !!props.onLecture && !isBlock && kind === 'class' && e.kind !== 'exam';
  return (
    <li className={`grid gap-1 rounded-control px-2 py-2 transition-opacity ${now ? 'bg-sunk' : ''} ${e.state === 'past' || (e.clash && e.clash.decision === 'skip') ? 'opacity-60' : ''}`} data-entry={e.id} data-kind={kind}
      data-clash-decision={e.clash ? e.clash.decision : undefined} data-rank={e.rank}>
      <div className="flex items-stretch gap-3">
      <div className="w-14 shrink-0 text-right">
        <p className={`text-body font-semibold tabular ${done || e.skipped ? 'text-faint' : 'text-ink'}`}>{fmtClock(e.startMs)}</p>
        <p className="text-caption tabular text-faint">{fmtClock(e.endMs)}</p>
      </div>
      <button type="button" onClick={props.onOpen} className="min-w-0 flex-1 rounded-chip py-0.5 pl-2.5 text-left hover:bg-sunk cursor-pointer" style={kindStyle(kind, { tint: false })}>
        <span className={`block text-body font-medium ${done ? 'text-faint line-through' : e.skipped ? 'text-faint' : 'text-ink'}`}>{entryName(e.title, course, e.label)}</span>
        {/* the rule on the left is the kind's colour, so its label here is words only; the dot is the course's */}
        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-muted">
          <span>{e.label || KINDS[kind].label}</span>
          <CourseChip course={course} className="!font-normal !text-muted" />
          {props.mark && <span className="font-medium text-ink" data-change-mark>{props.mark}</span>}
          {e.state === 'missed' && <span className="font-medium text-attention">Not done</span>}
          {e.skipped && <span className="font-medium">Skipped</span>}
        </span>
        {props.alloc && !done && (
          <span className="mt-0.5 flex items-start gap-1 text-caption text-muted" data-row-alloc>
            <CornerDownRight className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{props.alloc.parts[0].name}{props.alloc.parts.length > 1 ? ` +${props.alloc.parts.length - 1} more` : ''}</span>
          </span>
        )}
        {e.location && <span className="mt-0.5 flex items-center gap-1 text-caption text-muted"><MapPin className="h-3 w-3" />{e.location}</span>}
        {/* the ladder decided it (Q116); a bare overlap only when nothing was decided */}
        {!e.clash && props.clashNames.length > 0 && <span className="mt-1 flex items-center gap-1 text-caption font-medium text-attention"><AlertTriangle className="h-3 w-3" /> Overlaps {props.clashNames.join(', ')}</span>}
        {e.clash && e.clash.decision === 'skip' && <span className="mt-1 block text-caption text-muted">{e.clash.reason}{e.clash.cost ? ' ' + e.clash.cost : ''}</span>}
        {e.clash && e.clash.decision === 'go' && e.clash.with && !e.clash.personal && <span className="mt-1 block text-caption text-muted">{e.clash.reason}</span>}
        {e.clash && e.clash.personal && <span className="mt-1 flex items-center gap-1 text-caption font-medium text-attention"><AlertTriangle className="h-3 w-3" /> Your own {e.clash.personal} is at the same time.</span>}
      </button>
      {attendable && <AttendPill e={e} kindWord={(e.label || KINDS[kind].label).toLowerCase()} onLecture={props.onLecture!} course={course} />}
      {isBlock && (
        <button type="button" onClick={props.onToggle} aria-label={done ? 'Mark not done' : 'Mark done'}
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 cursor-pointer ${done ? 'border-ok bg-ok text-on-ink' : 'border-rule text-transparent hover:border-ok'}`}>
          <Check className="h-3.5 w-3.5" />
        </button>
      )}
      </div>
      {e.clash && e.clash.decision === 'skip' && props.onChoose && (
        <div className="pl-[68px]"><button type="button" data-clash-go onClick={() => props.onChoose!(e.id, e.clash!.with, e.id)}
          className="text-caption font-semibold text-ink underline-offset-2 hover:underline cursor-pointer">Go to this instead</button></div>
      )}
      {/* WERE YOU THERE (Q117): a step of a course plan that is over and not answered; a missed mandatory one offers what
          the course does about it. Skipped by the ladder, it is not asked: you were at the other one. */}
      {e.step && props.onAttend && (e.state === 'past' || e.state === 'missed') && !(e.clash && e.clash.decision === 'skip') && !e.step.attendance && (
        <div className="flex flex-wrap items-center gap-2 pl-[68px] text-caption" data-attend-ask={e.step.nodeId}>
          <span className="text-ink">Were you there?</span>
          <button type="button" data-attend-yes onClick={() => props.onAttend!(e.step!, 'attended')} className="rounded-chip border border-rule px-2 py-0.5 font-medium text-ink hover:bg-sunk cursor-pointer">Yes</button>
          <button type="button" data-attend-no onClick={() => props.onAttend!(e.step!, 'missed')} className="rounded-chip border border-rule px-2 py-0.5 font-medium text-ink hover:bg-sunk cursor-pointer">No</button>
        </div>
      )}
      {e.step && props.onAttend && e.step.mandatory && !e.step.substituteId && (e.step.attendance === 'missed' || (e.clash && e.clash.decision === 'skip')) && (
        <div className="flex flex-wrap items-center gap-2 pl-[68px] text-caption" data-attend-makeup={e.step.nodeId}>
          <span className="text-attention">Mandatory{e.step.substitute ? `: the course offers ${e.step.substitute.replace(/\s+for\s+non-attendance.*$/i, '')}` : ''}.</span>
          <button type="button" data-attend-substitute onClick={() => props.onAttend!(e.step!, 'substitute')} className="rounded-chip border border-rule px-2 py-0.5 font-medium text-ink hover:bg-sunk cursor-pointer">Plan the substitute</button>
          <button type="button" data-attend-excused onClick={() => props.onAttend!(e.step!, 'excused')} className="rounded-chip border border-rule px-2 py-0.5 font-medium text-ink hover:bg-sunk cursor-pointer">I was excused</button>
        </div>
      )}
      {e.clash && e.clash.decision === 'ask' && props.onChoose && (
        <div className="flex flex-wrap items-center gap-2 pl-[68px] text-caption" data-clash-ask>
          <span className="text-ink">Which will you go to?</span>
          <button type="button" data-clash-go onClick={() => props.onChoose!(e.id, e.clash!.with, e.id)} className="rounded-chip border border-rule px-2 py-0.5 font-medium text-ink hover:bg-sunk cursor-pointer">This one</button>
          <button type="button" data-clash-other onClick={() => props.onChoose!(e.id, e.clash!.with, e.clash!.with)} className="rounded-chip border border-rule px-2 py-0.5 font-medium text-ink hover:bg-sunk cursor-pointer">{e.clash.withTitle}</button>
        </div>
      )}
    </li>
  );
}

/* GOING OR NOT, ON THE CLASS'S OWN ROW (design round 3, the student: "I couldn't tick that I attended ... or I couldn't tell
   what it does"). One pill says where the class stands, its menu says what to change: before it, skip it (its time is free,
   its length is noted quietly as catch-up); after it, say you missed it; skipped or missed, say you were there after all. */
function AttendPill({ e, kindWord, onLecture, course }: { e: TimelineEntry; kindWord: string; onLecture: (entryId: string, status: 'attended' | 'missed' | 'skipped') => void; course?: Course }) {
  const upcoming = e.state === 'upcoming';
  const st = e.selfTaught && !e.skipped && upcoming ? { word: 'Optional', cls: 'border-dashed border-rule text-muted', items: [{ label: 'I’m going', s: 'attended' as const }, { label: `Skip this ${kindWord}`, s: 'skipped' as const }] }
    : e.skipped ? { word: 'Skipping', cls: 'border-dashed border-rule text-muted', items: upcoming ? [{ label: 'I’m going after all', s: 'attended' as const }] : [] }
    : e.state === 'missed' ? { word: 'Missed', cls: 'border-attention text-attention', items: [{ label: 'I was there', s: 'attended' as const }] }
    : e.state === 'past' || e.state === 'done' ? { word: 'Attended', cls: 'border-ok/40 bg-ok/10 text-ok', items: [{ label: 'I missed it', s: 'missed' as const }] }
    : e.state === 'now' ? { word: 'Going', cls: 'border-rule text-ink', items: [{ label: 'I missed it', s: 'missed' as const }] }
    : { word: 'Going', cls: 'border-rule text-ink', items: [{ label: `Skip this ${kindWord}`, s: 'skipped' as const }] };
  const catchUpHref = e.state === 'missed' ? harnessCatchUpUrl(readHarnessBase(), { kind: kindWord, id: e.id, title: e.title, dateMs: e.startMs, course: courseName(course) || e.courseId, minutes: 45 }) : null;
  if (!st.items.length) return <span className={`mt-0.5 inline-flex h-7 shrink-0 items-center self-start rounded-full border px-2.5 text-caption font-medium whitespace-nowrap ${st.cls}`} data-attend-state={st.word.toLowerCase()}>{st.word}</span>;
  return (
    <Menu label={`${e.title}: ${st.word}. Change`} align="right" id={`attend-${e.id}`}
      items={[...st.items.map((it) => ({ label: it.label, data: { attend: it.s }, onClick: () => onLecture(e.id, it.s) })),
        /* a class you missed is one tap from catching up on it in the study app (no dead end at "Missed") */
        !!catchUpHref && { label: 'Catch up in the study app', data: { attend: 'catch-up' }, onClick: () => openHarness(catchUpHref) }]}
      triggerClass={`mt-0.5 inline-flex h-7 shrink-0 items-center gap-1 self-start rounded-full border px-2.5 text-caption font-medium whitespace-nowrap cursor-pointer ${st.cls}`}
      trigger={<>{(e.state === 'past' || e.state === 'done') && !e.skipped && <Check className="h-3 w-3" />}<span data-attend-state={st.word.toLowerCase()}>{st.word}</span>{st.items.length > 0 && <ChevronDown className="h-3 w-3 opacity-60" />}</>} />
  );
}
