import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, AlertTriangle } from 'lucide-react';
import type { FocusDayShape, CalendarItem, Course, StudyBlock, TaskItem } from '../../types';
import { addDays, courseOf, fmtClock, fmtMin, TimelineEntry } from '../../services/todayModel';
import { LoadLimits, dayLoads, withProjection, examSeason, wakingWindow, weekDays, weekStart, SeasonRow } from '../../services/weekModel';
import { KINDS, entryKind, kindStyle, phaseStyle } from '../../services/kinds';
import { useMedia } from '../../hooks/useMedia';
import { Page, Surface, SectionHeader, EmptyState } from '../kit/Surface';
import { Button, IconButton, Segmented } from '../kit/Button';
import { CourseChip, courseName } from '../kit/Tags';
import { LoadStrip, LoadLegend } from '../kit/LoadStrip';
import { TimeGrid } from '../kit/TimeGrid';
import { PlanChangesNote, type PlanChanges } from '../today/PlanChangesNote';
import { SessionPrefill, todayStr } from '../../services/addModel';

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/* Week: the load ahead and the shape of the week (Era 3, on the kit).

   The 14-day strip is planned study per day against the planner's two lines (a normal day, the crunch ceiling), the
   anti-cramming rule made visible. Below it the week in the one calendar renderer (TimeGrid): seven days from md up,
   three on a phone or a list, never a sideways scroll. The exam season puts every run-up on one timeline, so two
   exams competing for the same weeks are visible before they collide. */

interface WeekViewProps {
  /** What the planner just changed (Q57), and which blocks it touched. */
  planChanges?: PlanChanges | null;
  changeMarks?: Map<string, string> | null;
  onDismissPlanChanges?: () => void;
  calendarItems: CalendarItem[];
  studyBlocks: StudyBlock[];
  /** Q128: each day's shape for focus: its reset is drawn in the grid */
  focusDays?: FocusDayShape[];
  tasks: TaskItem[];
  courses: Course[];
  lim: LoadLimits;
  /** All-in: no daily limit, so a day past the full-day line is "past a full day", not "over your limit" */
  allIn?: boolean;
  onOpenDay: (dayOffset: number) => void;
  onOpenEntry: (e: TimelineEntry) => void;
  /** A free spot in the grid was clicked: add a session there. */
  onAddAt?: (prefill: SessionPrefill) => void;
  /** Opens the availability rules (containers and buffers). */
  onOpenGroups?: () => void;
  /** The engine's projection of the next days (outlook.days): shown beyond the three days it books. */
  projection?: { dayMs: number; min: number }[] | null;
}

const DAY = 86400000;

export const WeekView: React.FC<WeekViewProps> = (p) => {
  const nowMs = Date.now();
  const wide = useMedia('(min-width: 768px)');
  const [phoneMode, setPhoneMode] = useState<'days' | 'list'>('days');
  const [offset, setOffset] = useState(0);
  const todayMs = new Date(new Date(nowMs).toDateString()).getTime();
  const span = wide ? 7 : phoneMode === 'days' ? 3 : 7;
  // a week from Monday on a wide screen; from today in steps of three on a phone
  const start = wide || phoneMode === 'list' ? addDays(weekStart(nowMs), offset * 7) : addDays(todayMs, offset * 3);

  const loads = useMemo(() => withProjection(dayLoads(p.calendarItems, p.studyBlocks, p.tasks, nowMs, 14, p.lim), p.projection, p.lim), [p.calendarItems, p.studyBlocks, p.tasks, p.lim, p.projection]);
  const win = useMemo(() => wakingWindow(p.lim), [p.lim]);
  const days = useMemo(() => weekDays(p.calendarItems, p.studyBlocks, start, nowMs, win, span, p.focusDays), [p.calendarItems, p.studyBlocks, start, win, span, p.focusDays]);
  const season = useMemo(() => examSeason(p.tasks, p.calendarItems, p.studyBlocks, nowMs), [p.tasks, p.calendarItems, p.studyBlocks]);

  const crunchDays = loads.filter((l) => l.level === 'crunch').length;
  const overDays = loads.filter((l) => l.level === 'over').length;
  const rangeLabel = `${new Date(start).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} – ${new Date(addDays(start, span - 1)).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
  const openDay = (dayMs: number) => p.onOpenDay(Math.round((dayMs - todayMs) / DAY));

  return (
    <Page
      id="week-view"
      title="Week"
      subtitle={<>Next 14 days: {fmtMin(loads.reduce((s, l) => s + l.studyMin + (l.projectedMin || 0), 0))} of study in the plan ({fmtMin(loads.reduce((s, l) => s + l.studyMin, 0))} booked)
        {crunchDays > 0 && <span className="text-attention"> · {crunchDays} crunch day{crunchDays === 1 ? '' : 's'}</span>}
        {overDays > 0 && <span className="text-attention"> · {p.allIn ? `${overDays} day${overDays === 1 ? '' : 's'} past a full day (All-in)` : `${overDays} over the limit`}</span>}</>}
    >
      {p.planChanges && p.onDismissPlanChanges && (
        <PlanChangesNote id="week-plan-changes" changes={p.planChanges} courses={p.courses} nowMs={nowMs} onDismiss={p.onDismissPlanChanges} />
      )}
      <Surface className="grid gap-3" id="week-load">
        <SectionHeader title="Load ahead" />
        <LoadStrip loads={loads} lim={p.lim} todayMs={todayMs} onOpenDay={(i) => p.onOpenDay(i)} />
        <LoadLegend lim={p.lim} allIn={p.allIn} />
      </Surface>

      {season.rows.length > 0 && (
        <Surface className="grid gap-3" id="week-exams">
          <SectionHeader title="Exam season" />
          <ExamSeason rows={season.rows} courses={p.courses} nowMs={nowMs} allIn={p.allIn} />
          {season.overlaps.length > 0 && (
            <p className="flex items-start gap-1.5 border-l-2 border-attention py-0.5 pl-3 text-small text-attention">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {/* each exam named once, not every pair (Q16: a phone showed a paragraph of pairs) */}
              {Array.from(new Set(season.overlaps.flat())).map((id) => season.rows.find((r) => r.id === id)?.title).filter(Boolean).join(', ')} share weeks of run-up. The planner splits the days between them; the load strip shows any crunch days.
            </p>
          )}
        </Surface>
      )}

      <section className="grid gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeader title={rangeLabel} />
          <div className="flex flex-wrap items-center gap-2">
            {p.onOpenGroups && <Button id="week-groups-btn" size="sm" variant="quiet" onClick={p.onOpenGroups}>Groups and buffers</Button>}
            {!wide && <Segmented label="Show as" value={phoneMode} onChange={(v) => { setPhoneMode(v); setOffset(0); }} options={[{ value: 'days', label: '3 days' }, { value: 'list', label: 'List' }]} />}
            <div className="flex items-center gap-0.5 rounded-full border border-rule bg-surface p-0.5">
              <IconButton label="Earlier" onClick={() => setOffset((w) => w - 1)}><ChevronLeft className="h-4 w-4" /></IconButton>
              <Button size="sm" variant="quiet" onClick={() => setOffset(0)} disabled={offset === 0}>{span === 3 ? 'Today' : 'This week'}</Button>
              <IconButton label="Later" onClick={() => setOffset((w) => w + 1)}><ChevronRight className="h-4 w-4" /></IconButton>
            </div>
          </div>
        </div>

        {wide || phoneMode === 'days' ? (
          <div id="week-grid">
            <TimeGrid days={days} win={win} nowMs={nowMs} todayMs={todayMs} courses={p.courses} sleepLabel={{ start: p.lim.sleepStart, end: p.lim.sleepEnd }} marks={p.changeMarks || undefined}
              onOpenEntry={(e) => p.onOpenEntry(e)} onOpenDay={openDay}
              onPickTime={p.onAddAt ? (dayMs, m) => p.onAddAt!({ date: todayStr(dayMs + 12 * 3600000), start: hm(m), end: hm(Math.min(m + 50, 23 * 60 + 20)) }) : undefined} />
          </div>
        ) : (
          <div className="grid gap-3" id="week-list">
            {days.map((d) => {
              const entries = d.entries;
              return (
                <Surface key={d.dayMs} className="p-3">
                  <button type="button" onClick={() => openDay(d.dayMs)} className={`mb-1.5 text-small font-semibold cursor-pointer ${d.dayMs === todayMs ? 'text-ink underline decoration-2 underline-offset-4' : 'text-ink'}`}>
                    {new Date(d.dayMs).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}
                  </button>
                  {entries.length === 0 ? <p className="text-caption text-faint">Nothing scheduled.</p> : (
                    <ul className="grid gap-1">
                      {entries.map((e) => {
                        const kind = entryKind(e);
                        return (
                          <li key={e.id + ':' + e.startMs}>
                            <button type="button" onClick={() => p.onOpenEntry(e)} className="flex w-full min-w-0 items-center gap-2 rounded-chip py-0.5 pl-2 text-left text-caption hover:bg-sunk cursor-pointer" style={kindStyle(kind, { tint: false })}>
                              <span className="w-20 shrink-0 tabular text-muted">{fmtClock(e.realStartMs ?? e.startMs)}–{fmtClock(e.realEndMs ?? e.endMs)}</span>
                              <span className={`min-w-0 truncate ${e.source === 'block' ? 'text-muted' : 'font-medium text-ink'} ${e.state === 'done' ? 'line-through' : ''}`}>{e.label}: {e.title}</span>
                              {e.clashesWith.length > 0 && <AlertTriangle className="h-3 w-3 shrink-0 text-attention" />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Surface>
              );
            })}
          </div>
        )}
        {days.every((d) => d.entries.length === 0) && <EmptyState title="Nothing scheduled in these days." />}
      </section>
    </Page>
  );
};

function ExamSeason({ rows, courses, nowMs, allIn }: { rows: SeasonRow[]; courses: Course[]; nowMs: number; allIn?: boolean }) {
  const t0 = new Date(new Date(nowMs).toDateString()).getTime();
  const t1 = Math.max(...rows.map((r) => r.examMs)) + 2 * DAY;
  const span = Math.max(DAY, t1 - t0);
  const x = (ms: number) => `${Math.min(100, Math.max(0, ((ms - t0) / span) * 100))}%`;
  const weeks: number[] = [];
  for (let w = t0; w <= t1; w = addDays(w, 7)) weeks.push(w);
  // as many dates as the axis has room for, not a count of weeks: at 390 px "Oct 2" and "Oct 16" ran into each other
  // ("Oct 2Oct 16", 2026-10-02). A label is ~40 px; one every 56 px at least.
  const axisRef = React.useRef<HTMLDivElement>(null);
  const [axisW, setAxisW] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = axisRef.current; if (!el) return;
    const measure = () => setAxisW(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const weekPx = axisW ? axisW * (7 * DAY) / span : 0;
  const every = weekPx ? Math.max(1, Math.ceil(56 / weekPx)) : (weeks.length > 6 ? 2 : 1);
  return (
    <div className="grid gap-2">
      <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-3">
        <span />
        <div className="relative h-4 text-micro text-faint" ref={axisRef} data-season-axis>
          {weeks.map((w, i) => i % every === 0 && <span key={w} className={`absolute whitespace-nowrap ${i === 0 ? '' : '-translate-x-1/2'}`} style={{ left: x(w) }}>{new Date(w).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>)}
        </div>
      </div>
      {rows.map((r) => {
        const c = courseOf(courses, r.courseId);
        return (
          <div key={r.id} className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-2 sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-3" data-exam={r.id}>
            <div className="min-w-0">
              {/* the course leads (short, and one per row), then which sitting and when; the full name is on hover (2026-10-02:
                  "5DV037 Fundamental..." cut off on every row) */}
              <p className="flex min-w-0 items-center gap-1.5 text-caption font-semibold text-ink" title={r.title}>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: c?.color || 'var(--sf-faint)' }} /><span className="truncate">{courseName(c) || r.title}</span>
              </p>
              <p className="truncate text-micro text-muted"><span className="tabular">{new Date(r.examMs).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>{c ? `, ${r.label || 'exam'}` : ''}</p>
            </div>
            <div className="relative h-5 rounded-xs bg-sunk">
              {weeks.map((w) => <div key={w} className="absolute inset-y-0 border-l border-rule" style={{ left: x(w) }} />)}
              {r.startMs === null ? (
                <div className="absolute inset-y-2 border-t-2 border-dashed border-faint" style={{ left: x(Math.max(t0, r.examMs - 21 * DAY)), right: `calc(100% - ${x(r.examMs)})` }} title="Run-up not booked yet; the planner books it closer to the exam" />
              ) : r.phases.map((ph, i) => ph.startMs !== null && ph.endMs !== null && (
                <div key={ph.name} className="absolute inset-y-1 rounded-xs" style={{ left: x(ph.startMs), width: `calc(${x(ph.endMs)} - ${x(ph.startMs)} + 3px)`, ...phaseStyle(i) }} title={ph.name} />
              ))}
              {/* All-in studies the day before an exam (its taper is 0): no rest day to mark */}
              {!allIn && <div className="absolute inset-y-0 w-0.5" style={{ left: x(r.examMs - DAY), backgroundColor: KINDS.rest.hex }} title="Rest day" />}
              <div className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45" style={{ left: x(r.examMs), backgroundColor: KINDS.exam.hex }} title="Exam" />
            </div>
          </div>
        );
      })}
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-micro text-muted">
        {['concept review', 'problem sets', 'past exams'].map((n, i) => <span key={n} className="flex items-center gap-1"><span className="h-2 w-2 rounded-xs" style={phaseStyle(i)} />{n}</span>)}
        {!allIn && <span className="flex items-center gap-1"><span className="h-2 w-0.5" style={{ backgroundColor: KINDS.rest.hex }} />rest day</span>}
        <span className="flex items-center gap-1"><span className="h-2 w-2 rotate-45" style={{ backgroundColor: KINDS.exam.hex }} />exam</span>
        <span className="flex items-center gap-1"><span className="w-3 border-t-2 border-dashed border-faint" />not booked yet</span>
      </p>
    </div>
  );
}
