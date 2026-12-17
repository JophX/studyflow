import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Check, AlertTriangle, ClipboardPaste } from 'lucide-react';
import type { CalendarItem, Course, DeliverableCategory, StudyBlock, TaskItem } from '../../types';
import { Sheet } from '../kit/Sheet';
import { Button, Segmented } from '../kit/Button';
import { Field, Input, Select, Textarea } from '../kit/Field';
import { EmptyState } from '../kit/Surface';
import { ExamRunwayPreview } from '../ExamRunwayPreview';
import { getSmartDeadlineOptions } from '../../utils/calendarSmartDeadlines';
import { EventSpec, Priors, SessionPrefill, WorkSpec, localDue, nextFreeSlot, outsideSleep, parseQuickLine, priorFor, toInstant, todayStr } from '../../services/addModel';
import { useAiAdvanced } from '../../services/aiAdvanced';
import { ParsedPlan, PlanEvent, PlanTask, PlanUpdate, missingFor, parsePlan, planPrompt } from '../../services/planImport';

/* Add: the one place new work enters (Era 3). Four tabs for the four things a student adds: a piece of work, an
   exam, a fixed event, or a whole plan pasted from an AI or Canvas. Nothing here is pre-filled with invented
   content. The estimate starts from the student's own "hours assumed for new work" settings, a course is chosen
   (pre-selected only when there is one), and a gap in a pasted plan stays a gap until it is filled. */

export type AddTab = 'session' | 'work' | 'exam' | 'event' | 'paste';

export interface AddSheetProps {
  open: boolean;
  onClose: () => void;
  initialTab?: AddTab;
  courses: Course[];
  tasks: TaskItem[];
  priors: Priors;
  onAddWork: (spec: WorkSpec) => Promise<boolean>;
  onAddEvent: (spec: EventSpec) => Promise<boolean>;
  onImport: (plan: { work: WorkSpec[]; events: EventSpec[]; updates: PlanUpdate[] }) => Promise<boolean>;
  onOpenCourses: () => void;
  /** What is already booked, so "next free slot" can find a gap. */
  calendarItems?: CalendarItem[];
  studyBlocks?: StudyBlock[];
  /** A session at a time picked elsewhere (a free gap tapped in Today). */
  prefill?: SessionPrefill | null;
  /** An AI's answer pasted in "Your AI" (SF5): the Paste tab opens with it, ready to review. */
  initialReply?: string;
}

const TABS: { value: AddTab; label: string }[] = [
  { value: 'session', label: 'Session' },
  { value: 'work', label: 'Work' },
  { value: 'exam', label: 'Exam' },
  { value: 'event', label: 'Event' },
  { value: 'paste', label: 'Paste a plan' },
];

export const AddSheet: React.FC<AddSheetProps> = (p) => {
  const aiAdv = useAiAdvanced();
  const [tab, setTab] = useState<AddTab>(p.initialTab || (p.prefill ? 'session' : 'work'));
  const [seed, setSeed] = useState<{ n: number; session?: SessionPrefill & { courseCode?: string | null }; workTitle?: string; workCourse?: string | null }>({ n: 0 });
  useEffect(() => {
    if (!p.open) return;
    setTab(p.initialTab || (p.prefill ? 'session' : 'work'));
    setSeed((x) => ({ n: x.n + 1, session: p.prefill || undefined }));
  }, [p.open, p.initialTab, p.prefill]);
  const busy = useMemo(() => [
    ...(p.calendarItems || []).map((i) => ({ startMs: new Date(i.startTime).getTime(), endMs: new Date(i.endTime).getTime() })),
    ...(p.studyBlocks || []).map((b) => ({ startMs: new Date(b.startTime).getTime(), endMs: new Date(b.endTime).getTime() })),
  ], [p.calendarItems, p.studyBlocks]);
  const [line, setLine] = useState('');
  const quick = (e: React.FormEvent) => {
    e.preventDefault();
    if (!line.trim()) return;
    const q = parseQuickLine(line, p.courses);
    if (q.kind === 'work') { setSeed((x) => ({ n: x.n + 1, workTitle: q.title, workCourse: q.courseCode })); setTab('work'); }
    else if (q.kind === 'event') { setTab('event'); }
    else { setSeed((x) => ({ n: x.n + 1, session: { ...nextFreeSlot(busy, q.minutes), title: q.title, kind: q.kind === 'break' ? 'break' : 'study', courseCode: q.courseCode } })); setTab('session'); }
    setLine('');
  };
  return (
    <Sheet open={p.open} onClose={p.onClose} title="Add" id="add-sheet" wide={tab === 'paste'}>
      {p.courses.length === 0 ? (
        <EmptyState title="Add a course first" detail="Work, exams and events belong to a course, so the planner knows its rules and the calendar knows what to call it."
          action={<Button variant="primary" onClick={() => { p.onClose(); p.onOpenCourses(); }}>Go to Courses</Button>} />
      ) : (
        <div className="grid gap-5">
          <form onSubmit={quick} className="flex gap-2" id="add-quick-line">
            <Input aria-label="Quick add" value={line} onChange={(e) => setLine(e.target.value)} placeholder="Type it: “linalg 45m”, “15m break”, “lab report due friday”" />
            <Button type="submit" disabled={!line.trim()}>Go</Button>
          </form>
          <Segmented label="What to add" value={tab} options={aiAdv ? TABS : TABS.filter((x) => x.value !== 'paste')} onChange={setTab} size="md" />
          {tab === 'session' && <SessionForm key={`s${seed.n}`} {...p} seed={seed.session} busy={busy} />}
          {tab === 'work' && <WorkForm key={`w${seed.n}`} {...p} seedTitle={seed.workTitle} seedCourse={seed.workCourse} />}
          {tab === 'exam' && <ExamForm {...p} />}
          {tab === 'event' && <EventForm {...p} />}
          {tab === 'paste' && aiAdv && <PasteForm {...p} />}
        </div>
      )}
    </Sheet>
  );
};

function CourseSelect({ id, value, onChange, courses, optional }: { id: string; value: string; onChange: (v: string) => void; courses: Course[]; optional?: boolean }) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={!optional}>
      <option value="">{optional ? 'No course' : 'Choose a course'}</option>
      {courses.map((c) => <option key={c.id} value={c.code}>{c.alias && c.alias !== c.code ? `${c.alias} (${c.code})` : c.code}{c.name && c.name !== c.alias ? ` · ${c.name}` : ''}</option>)}
    </Select>
  );
}

const soleCourse = (courses: Course[]) => (courses.length === 1 ? courses[0].code : '');

const WORK_TYPES: { value: DeliverableCategory; label: string }[] = [
  { value: 'assignment', label: 'Assignment' },
  { value: 'reading', label: 'Reading' },
  { value: 'exercise', label: 'Exercises' },
  { value: 'tracker', label: 'Other' },
];

/* A session you place yourself, at the time you choose: study, or a protected break. The old quick add's
   "schedule into the next free slot" is the button beside the times. */
function SessionForm(p: AddSheetProps & { seed?: SessionPrefill & { courseCode?: string | null }; busy: { startMs: number; endMs: number }[] }) {
  const free = nextFreeSlot(p.busy, 50);
  const first = p.seed?.start ? p.seed : p.seed?.date && p.seed.date !== free.date ? { date: p.seed.date, start: '09:00', end: '09:50' } : free;
  const [kind, setKind] = useState<'study' | 'break'>(p.seed?.kind || 'study');
  const [title, setTitle] = useState(p.seed?.title || '');
  const [course, setCourse] = useState(p.seed?.courseCode ?? soleCourse(p.courses));
  const [date, setDate] = useState(first.date);
  const [start, setStart] = useState(first.start);
  const [end, setEnd] = useState(first.end);
  const [busyState, setBusy] = useState(false);
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const length = start && end ? mins(end) - mins(start) : 0;
  const nightOk = start && end ? outsideSleep(start, end) : true;
  const ready = date && start && end && length > 0 && nightOk;
  const setLength = (m: number) => { if (!start) return; const e = mins(start) + m; setEnd(`${String(Math.floor(e / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`); };
  /* the form opens on the next free slot, so a second tap moves on to the one after it (a tap that changed nothing, 2026-10-02) */
  const findSlot = () => {
    const len = Math.max(15, length || 50);
    let s = nextFreeSlot(p.busy, len);
    if (s.date === date && s.start === start && end) {
      const after = new Date(`${date}T${end}:00`).getTime() - 10 * 60000;
      if (isFinite(after)) s = nextFreeSlot(p.busy, len, after);
    }
    setDate(s.date); setStart(s.start); setEnd(s.end);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const ok = await p.onAddEvent({
      title: title.trim() || (kind === 'break' ? 'Break' : course ? `Study ${course}` : 'Study session'),
      courseCode: kind === 'break' ? null : course || null,
      category: 'other',
      startIso: toInstant(`${date}T${start}`),
      endIso: toInstant(`${date}T${end}`),
    });
    setBusy(false);
    if (ok) p.onClose();
  };
  return (
    <form className="grid gap-4" onSubmit={submit} id="add-session-form">
      <p className="text-small text-muted">A block you place yourself, at the time you pick. It goes on your calendar and the planner works around it.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Kind"><Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: 'study', label: 'Study' }, { value: 'break', label: 'Break' }]} /></Field>
        {kind === 'study' && <Field label="Course" htmlFor="add-session-course"><CourseSelect id="add-session-course" value={course} onChange={setCourse} courses={p.courses} optional /></Field>}
      </div>
      <Field label="What" htmlFor="add-session-title" hint="Optional"><Input id="add-session-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'break' ? 'e.g. Lunch, gym' : 'e.g. Chapter 4 problems'} maxLength={200} /></Field>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Date" htmlFor="add-session-date" className="col-span-2 sm:col-span-1"><Input id="add-session-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Starts" htmlFor="add-session-start"><Input id="add-session-start" type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Ends" htmlFor="add-session-end"><Input id="add-session-end" type="time" required value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {[25, 45, 50, 90].map((m) => <Button key={m} size="sm" variant={length === m ? 'secondary' : 'quiet'} aria-pressed={length === m} onClick={() => setLength(m)}>{m} min</Button>)}
        <Button size="sm" id="add-session-next-free" onClick={findSlot}>Next free slot</Button>
      </div>
      {start && end && length <= 0 && <p className="text-caption text-over">It has to end after it starts.</p>}
      {start && end && length > 0 && !nightOk && <p className="text-caption text-over">23:20 to 07:20 is sleep. Pick a time outside it.</p>}
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex justify-end gap-2 border-t border-rule bg-surface px-5 py-3 sm:-mx-6 sm:px-6">
        <Button variant="quiet" onClick={p.onClose}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busyState} disabled={!ready}>Add {kind === 'break' ? 'break' : 'session'}</Button>
      </div>
    </form>
  );
}

function WorkForm(p: AddSheetProps & { seedTitle?: string; seedCourse?: string | null }) {
  const [title, setTitle] = useState(p.seedTitle || '');
  const [course, setCourse] = useState(p.seedCourse || soleCourse(p.courses));
  const [category, setCategory] = useState<DeliverableCategory>('assignment');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [hours, setHours] = useState<string>(String(priorFor('assignment', p.priors)));
  const [hoursTouched, setHoursTouched] = useState(false);
  const [priority, setPriority] = useState<'medium' | 'high' | 'urgent'>('medium');
  const [busy, setBusy] = useState(false);

  const courseId = p.courses.find((c) => c.code === course)?.id || null;
  const smart = useMemo(() => (courseId ? getSmartDeadlineOptions(p.calendarItems || [], courseId, category).slice(0, 5) : []), [p.calendarItems, courseId, category]);
  const hoursN = parseFloat(hours);
  const ready = title.trim() && course && hoursN > 0;

  const pickCategory = (c: DeliverableCategory) => {
    setCategory(c);
    if (!hoursTouched) setHours(String(priorFor(c, p.priors)));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const due = localDue(date, time);
    const ok = await p.onAddWork({
      title: title.trim(),
      courseCode: course,
      category,
      dueIso: due ? toInstant(due) : undefined,
      hours: Math.round(hoursN * 4) / 4,
      ...(priority !== 'medium' ? { priority } : {}),
    });
    setBusy(false);
    if (ok) p.onClose();
  };

  return (
    <form className="grid gap-4" onSubmit={submit} id="add-work-form">
      <Field label="What is it?" htmlFor="add-work-title">
        <Input id="add-work-title" required autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Lab report 2" maxLength={200} />
      </Field>
      {/* each on its own line: four types do not fit half the sheet, and a row of options that does not fit hides the
          rest sideways ("Assignment" was off the edge on a computer, 2026-10-01) */}
      <Field label="Course" htmlFor="add-work-course"><CourseSelect id="add-work-course" value={course} onChange={setCourse} courses={p.courses} /></Field>
      <Field label="Type"><Segmented label="Type" value={category} options={WORK_TYPES} onChange={pickCategory} /></Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Due" htmlFor="add-work-date"><Input id="add-work-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} min={todayStr()} /></Field>
        <Field label="Time" htmlFor="add-work-time" hint={date && !time ? 'End of that day' : undefined}><Input id="add-work-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={!date} /></Field>
      </div>
      {smart.length > 0 && (
        <div className="flex flex-wrap gap-1.5" id="add-work-smart-deadlines" aria-label="Quick deadlines">
          {smart.map((o) => (
            <button key={o.id} type="button" title={o.description} onClick={() => { setDate(o.targetDate); setTime(o.targetTime); }}
              className={`h-7 rounded-chip px-2.5 text-caption font-medium cursor-pointer ${date === o.targetDate && time === o.targetTime ? 'bg-ink text-ground' : 'bg-sunk text-muted hover:text-ink'}`}>{o.label}</button>
          ))}
        </div>
      )}
      {!date && <p className="text-caption text-muted">No deadline? It starts as soon as there is room, and shows as “no date yet” until you give one.</p>}
      <Field label="Priority"><Segmented label="Priority" value={priority} onChange={setPriority} options={[{ value: 'medium', label: 'Normal' }, { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' }]} /></Field>

      <Field label="Hours it will take" htmlFor="add-work-hours" hint={hoursTouched ? undefined : 'From your settings for this kind of work. Change it if you know better.'}>
        <Input id="add-work-hours" type="number" min={0.25} max={400} step={0.25} inputMode="decimal" value={hours}
          onChange={(e) => { setHours(e.target.value); setHoursTouched(true); }} className="w-28" />
      </Field>
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex justify-end gap-2 border-t border-rule bg-surface px-5 py-3 sm:-mx-6 sm:px-6">
        <Button variant="quiet" onClick={p.onClose}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>Add work</Button>
      </div>
    </form>
  );
}

function ExamForm(p: AddSheetProps) {
  const [title, setTitle] = useState('');
  const [course, setCourse] = useState(soleCourse(p.courses));
  const [date, setDate] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [hours, setHours] = useState(String(p.priors.exam));
  const [busy, setBusy] = useState(false);
  const startLocal = date && start ? `${date}T${start}` : '';
  const hoursN = parseFloat(hours);
  const ready = course && startLocal && hoursN > 0;
  const name = title.trim() || 'Exam';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const ok = await p.onAddWork({
      title: name,
      courseCode: course,
      category: 'exam',
      dueIso: toInstant(startLocal),
      endIso: end ? toInstant(`${date}T${end}`) : undefined,
      hours: Math.round(hoursN * 4) / 4,
    });
    setBusy(false);
    if (ok) p.onClose();
  };

  return (
    <form className="grid gap-4" onSubmit={submit} id="add-exam-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Course" htmlFor="add-exam-course"><CourseSelect id="add-exam-course" value={course} onChange={setCourse} courses={p.courses} /></Field>
        <Field label="Name" htmlFor="add-exam-title" hint="Optional"><Input id="add-exam-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Final exam, Re-sit" maxLength={200} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Date" htmlFor="add-exam-date" className="col-span-2 sm:col-span-1"><Input id="add-exam-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} min={todayStr()} /></Field>
        <Field label="Starts" htmlFor="add-exam-start"><Input id="add-exam-start" type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Ends" htmlFor="add-exam-end"><Input id="add-exam-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      {startLocal && !end && <p className="text-caption text-muted">Without an end time the sitting is drawn as 4 hours.</p>}
      <Field label="Hours of preparation" htmlFor="add-exam-hours" hint="From your exam setting. The planner splits it into concept review, problem sets and past exams, then a rest day.">
        <Input id="add-exam-hours" type="number" min={1} max={400} step={0.5} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} className="w-28" />
      </Field>
      {ready && <ExamRunwayPreview course={course} title={name} hours={hoursN} dueIso={toInstant(startLocal)} />}
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex justify-end gap-2 border-t border-rule bg-surface px-5 py-3 sm:-mx-6 sm:px-6">
        <Button variant="quiet" onClick={p.onClose}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>Add exam</Button>
      </div>
    </form>
  );
}

const EVENT_KINDS: { value: EventSpec['category']; label: string }[] = [
  { value: 'lecture', label: 'Lecture' },
  { value: 'seminar', label: 'Seminar' },
  { value: 'exercise', label: 'Lab' },
  { value: 'other', label: 'Other' },
];

function EventForm(p: AddSheetProps) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<EventSpec['category']>('lecture');
  const [course, setCourse] = useState(soleCourse(p.courses));
  const [date, setDate] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const endsAfter = start && end && end > start;
  const ready = title.trim() && date && start && endsAfter;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const ok = await p.onAddEvent({
      title: title.trim(),
      courseCode: course || null,
      category,
      startIso: toInstant(`${date}T${start}`),
      endIso: toInstant(`${date}T${end}`),
      location: location.trim() || undefined,
    });
    setBusy(false);
    if (ok) p.onClose();
  };

  return (
    <form className="grid gap-4" onSubmit={submit} id="add-event-form">
      <p className="text-small text-muted">Something fixed on your calendar that TimeEdit does not have. The planner books study around it and, for a lecture, adds its pre-read and review.</p>
      <Field label="Title" htmlFor="add-event-title"><Input id="add-event-title" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Extra lecture" maxLength={200} /></Field>
      {/* the kinds on a line of their own, for the same reason as Work's types */}
      <Field label="Kind"><Segmented label="Kind" value={category} options={EVENT_KINDS} onChange={setCategory} /></Field>
      <Field label="Course" htmlFor="add-event-course"><CourseSelect id="add-event-course" value={course} onChange={setCourse} courses={p.courses} optional /></Field>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Date" htmlFor="add-event-date" className="col-span-2 sm:col-span-1"><Input id="add-event-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Starts" htmlFor="add-event-start"><Input id="add-event-start" type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Ends" htmlFor="add-event-end"><Input id="add-event-end" type="time" required value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      {start && end && !endsAfter && <p className="text-caption text-over">It has to end after it starts.</p>}
      <Field label="Where" htmlFor="add-event-location" hint="Optional"><Input id="add-event-location" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} /></Field>
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex justify-end gap-2 border-t border-rule bg-surface px-5 py-3 sm:-mx-6 sm:px-6">
        <Button variant="quiet" onClick={p.onClose}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>Add event</Button>
      </div>
    </form>
  );
}

type Row = (PlanTask | PlanEvent) & { selected: boolean };

function PasteForm(p: AddSheetProps) {
  const [material, setMaterial] = useState('');
  const [copied, setCopied] = useState(false);
  const [reply, setReply] = useState(p.initialReply || '');
  useEffect(() => { if (p.initialReply) setReply(p.initialReply); }, [p.initialReply]);
  const [fallback, setFallback] = useState(soleCourse(p.courses));
  const [rows, setRows] = useState<Row[]>([]);
  const [updates, setUpdates] = useState<(PlanUpdate & { selected: boolean })[]>([]);
  const [busy, setBusy] = useState(false);
  const prompt = useMemo(() => planPrompt(p.courses, todayStr(), material, p.tasks), [p.courses, material, p.tasks]);
  const parsed: ParsedPlan = useMemo(() => parsePlan(reply, p.courses, p.tasks, fallback || null), [reply, p.courses, p.tasks, fallback]);
  useEffect(() => {
    setRows([...parsed.tasks, ...parsed.events].map((r) => ({ ...r, selected: missingFor(r).length === 0 })));
    setUpdates(parsed.updates.map((u) => ({ ...u, selected: true })));
  }, [parsed]);

  const patch = (key: string, change: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? ({ ...r, ...change } as Row) : r)));
  const chosen = rows.filter((r) => r.selected && missingFor(r).length === 0);
  const chosenUpdates = updates.filter((u) => u.selected);
  const count = chosen.length + chosenUpdates.length;

  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* the prompt is shown below to copy by hand */ }
  };

  const submit = async () => {
    if (!count) return;
    setBusy(true);
    const work: WorkSpec[] = chosen.filter((r): r is Row & PlanTask => r.kind === 'task').map((t) => ({
      title: t.title.trim(),
      courseCode: t.courseCode!,
      category: t.category,
      dueIso: t.dueDate ? toInstant(localDue(t.dueDate, '')!) : undefined,
      hours: t.hours!,
      ...(t.chunkMin ? { chunkMin: t.chunkMin } : {}),
    }));
    const events: EventSpec[] = chosen.filter((r): r is Row & PlanEvent => r.kind === 'event').map((e) => {
      const startMs = new Date(e.start!).getTime();
      return {
        title: e.title.trim(),
        courseCode: e.courseCode,
        category: e.category,
        startIso: toInstant(e.start!),
        // no end given: an hour, said on the row
        endIso: e.end ? toInstant(e.end) : new Date(startMs + 3600000).toISOString(),
        location: e.location,
      };
    });
    const ok = await p.onImport({ work, events, updates: chosenUpdates });
    setBusy(false);
    if (ok) p.onClose();
  };

  return (
    <div className="grid gap-5" id="add-paste">
      <section className="grid gap-2">
        <p className="text-small font-semibold text-ink">1. Ask an AI</p>
        <p className="text-small text-muted">Paste a syllabus or an assignment list below, copy the prompt, and give it to ChatGPT, Gemini or Claude. It names your courses and asks for work and dates only; the planner books the study time itself.</p>
        <Textarea rows={3} value={material} onChange={(e) => setMaterial(e.target.value)} placeholder="Syllabus, assignment list… (optional)" aria-label="Material for the prompt" />
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={copy} icon={copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}>{copied ? 'Copied' : 'Copy the prompt'}</Button>
          <details className="text-caption text-muted"><summary className="cursor-pointer">Show it</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-control bg-sunk p-2 font-mono text-micro">{prompt}</pre></details>
        </div>
      </section>

      <section className="grid gap-2">
        <label htmlFor="add-paste-reply" className="text-small font-semibold text-ink">2. Paste the reply</label>
        <p className="text-caption text-muted">Or a Canvas assignment export as it is.</p>
        <Textarea id="add-paste-reply" rows={6} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="{ &quot;tasks&quot;: [ … ] }" className="font-mono text-caption" />
        <Field label="Course for rows that name none" htmlFor="add-paste-course">
          <CourseSelect id="add-paste-course" value={fallback} onChange={setFallback} courses={p.courses} optional />
        </Field>
      </section>

      {parsed.error && <p className="flex items-start gap-1.5 text-small text-over"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{parsed.error}</p>}
      {parsed.notes.map((n) => <p key={n} className="text-small text-muted">{n}</p>)}

      {(rows.length > 0 || updates.length > 0) && (
        <section className="grid gap-2">
          <p className="text-small font-semibold text-ink">3. Check and add</p>
          <ul className="grid divide-y divide-rule rounded-control border border-rule">
            {rows.map((r) => {
              const missing = missingFor(r);
              return (
                <li key={r.key} className="grid gap-2 p-3" data-plan-row={r.key}>
                  <label className="flex items-start gap-2.5">
                    <input type="checkbox" className="mt-1" checked={r.selected} disabled={missing.length > 0} onChange={(e) => patch(r.key, { selected: e.target.checked })} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-small font-medium text-ink">{r.title || <em className="text-muted">No title</em>}</span>
                      <span className="block text-caption text-muted">
                        {r.kind === 'task' ? `${r.category === 'revision' ? 'exam prep' : r.category}${r.dueDate ? ' · due ' + r.dueDate : ' · no deadline given'}` : `${r.category}${r.start ? ' · ' + r.start.replace('T', ' ') : ''}${r.start && !r.end ? ' · no end given, drawn as 1 hour' : ''}`}
                        {/* Q73: an AI's date that was not taken, and the reason for its hours */}
                        {r.kind === 'task' && r.dateNote && <span className="block text-attention" data-date-note>{r.dateNote}</span>}
                        {r.kind === 'task' && r.why && <span className="block" data-hours-why>Hours: {r.why}</span>}
                        {r.courseAsWritten ? ` · "${r.courseAsWritten}" is not one of your courses` : ''}
                      </span>
                    </span>
                  </label>
                  <div className="ml-6 flex flex-wrap items-center gap-2">
                    <div className="w-44"><CourseSelect id={`plan-course-${r.key}`} value={r.courseCode || ''} onChange={(v) => patch(r.key, { courseCode: v || null, selected: !!v })} courses={p.courses} /></div>
                    {r.kind === 'task' && (
                      <label className="flex items-center gap-1.5 text-caption text-muted">
                        <Input type="number" min={0.25} step={0.25} className="h-8 w-20" value={r.hours ?? ''} aria-label={`Hours for ${r.title}`}
                          onChange={(e) => { const h = parseFloat(e.target.value); patch(r.key, { hours: h > 0 ? h : null } as Partial<Row>); }} />
                        hours
                      </label>
                    )}
                    {missing.length > 0 && <span className="text-caption font-medium text-attention">Needs {missing.join(' and ')}</span>}
                  </div>
                </li>
              );
            })}
            {updates.map((u) => (
              <li key={u.key} className="p-3" data-plan-update={u.key}>
                <label className="flex items-start gap-2.5">
                  <input type="checkbox" className="mt-1" checked={u.selected} onChange={(e) => setUpdates((us) => us.map((x) => (x.key === u.key ? { ...x, selected: e.target.checked } : x)))} />
                  <span className="text-small text-ink">{u.title}: {u.setHours !== undefined ? `estimate set to ${u.setHours}h` : `+${u.deltaHours}h`}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-end gap-2">
            <Button variant="quiet" onClick={p.onClose}>Cancel</Button>
            <Button variant="primary" busy={busy} disabled={!count} onClick={submit} icon={<ClipboardPaste className="h-4 w-4" />}>Add {count} item{count === 1 ? '' : 's'}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
