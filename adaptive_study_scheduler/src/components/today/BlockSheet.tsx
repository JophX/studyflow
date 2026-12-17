import React, { useState } from 'react';
import { Check, CalendarClock, Play, Waves, CircleHelp, MapPin, BookOpen, RotateCcw, Trash2, StickyNote, ExternalLink, MoveRight, CircleSlash } from 'lucide-react';
import type { CalendarItem, Course, TaskItem } from '../../types';
import type { TimelineEntry } from '../../services/todayModel';
import { addDays, fmtClock, fmtMin, bookedShare } from '../../services/todayModel';
import { fmtHours } from '../../services/pace';
import { KINDS, entryKind } from '../../services/kinds';
import { Sheet } from '../kit/Sheet';
import { Button, Segmented } from '../kit/Button';
import { CourseChip, KindTag, StatePill } from '../kit/Tags';
import { Field, Input } from '../kit/Field';
import { PlacementWhyPanel } from '../PlacementWhyPanel';
import { ItemKindPanel } from './ItemKindPanel';
import { HarnessLink } from '../HarnessLink';

/* One sheet for anything on the calendar (Era 3). Tapping a block, a class or an event in Today or Week opens it,
   and every change made here goes through App's command path, so each has an Undo in the toast.

   A study block: done or not, how it went (flow, stuck), push to tomorrow, why it is here, focus on it.
   A class: attended or missed (missed is owed as catch-up), and exercises from it for the planner to book.
   Anything else: what it is, and that the planner books around it. */

/* What is left of an exam's preparation, in the words every screen uses (hours left, and the one readiness forecast), not
   the planner's count of its blocks (2026-10-01: blocks are not the progress of work with a checklist). */
function workLeftWords(t: TaskItem, what = 'work'): string {
  const left = typeof t.remainingHours === 'number' ? `${fmtHours(t.remainingHours * 60)} of ${what} left` : `The ${what} is in your plan`;
  const r = t.readiness;
  const sh = r ? bookedShare(t, r.readyFraction) : null;
  const ready = r && r.verdict === 'ready' ? ' · all of it is booked in time'
    : r && sh ? ` · ${fmtMin(sh.bookedMin)} of ${fmtMin(sh.leftMin)} booked before its date` : '';
  return left + ready + '.';
}

const e_neededBy = (p: { entry: TimelineEntry | null }): string => { const n = p.entry && p.entry.neededBy; return n ? n.charAt(0).toUpperCase() + n.slice(1) : ''; };

export interface BlockSheetProps {
  entry: TimelineEntry | null;
  onClose: () => void;
  courses: Course[];
  item?: CalendarItem;
  task?: TaskItem;
  /** S07: what the study app link is for (harnessPurpose) and, for a pre-read or review, the lecture's event id */
  harnessPurpose?: string | null;
  harnessLectureId?: string | null;
  reflection?: string | null;
  onBlockDone: (id: string, done: boolean) => void;
  onReflect: (id: string, how: 'flow' | 'stuck' | 'clear') => void;
  onDefer: (id: string) => void;
  /** Design round 3: let this block go without choosing a time (release_block); the planner finds one */
  onNotNow?: (id: string) => void;
  /** what onDefer does to this block, in words ("Push to tomorrow", "Skip this pre-read") */
  deferLabel?: (id: string) => string;
  /** Q126: where this block lands on a day (its own clock time when free, else the free time nearest it; null: no room),
      and the move there, or to a day and time the student chose. */
  moveToDay?: (id: string, dayMs: number) => { startMs: number; endMs: number; instead?: string } | null;
  onMove?: (id: string, startMs: number, endMs: number) => void;
  /** Q76: what a time would sit on ("Climbing"), and where "Push to tomorrow" takes this block (null: no room tomorrow) */
  moveClash?: (startMs: number, endMs: number) => { title: string; startMs: number; endMs: number } | null;
  deferTo?: (id: string) => { startMs: number; endMs: number; instead?: string } | null;
  onFocus: (id: string) => void;
  /** Pull a block that is not running now to now, then Focus on it (X1). */
  onDoNow: (id: string) => void;
  onLecture: (item: CalendarItem, status: 'attended' | 'missed' | 'skipped') => void;
  onExercises: (item: CalendarItem, text: string, minutes: number) => Promise<boolean>;
  onOpenWork: () => void;
  /** The work a study block is for, opened in Work. */
  onOpenTask?: (taskId: string) => void;
  /** This event's own preparation (pre-read and review length, or skipping them), over the course's rules. */
  onCustomizePrep?: (item: CalendarItem, patch: PrepPatch) => Promise<boolean>;
  /** Takes an event off the calendar (with Undo). */
  onDeleteEvent?: (item: CalendarItem) => void;
  /** After "What is this?" changed the item's kind: replan, so its preparation follows. */
  onKindChanged?: () => void;
}

export interface PrepPatch { skipPreread?: boolean; skipReview?: boolean; prereadMins?: number; reviewMins?: number }

/* WHERE TO MOVE IT: A DAY, NOT A TIME (Q126, 2026-10-15, the student: "why am I still forced to choose a specific time
   when I am moving something, I don't really care about a specific time, maybe date I care but not time"). Q69 offered
   free stretches as clock times and "Another day" needed a time too. Now the student picks a day (the next six, or any
   date) and the block lands at its own time that day, or the free time nearest it (the push's rule, Q76); the time is
   said quietly beside the day. Setting a time yourself is still there, folded. A ruled list, no box in the sheet. */
function dayWords(ms: number, nowMs: number): string {
  const d = new Date(ms), n = new Date(nowMs);
  const day0 = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day0(d) - day0(n)) / 86400000);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
function MovePicker(p: { entry: TimelineEntry; onDefer: () => void; onMove: (startMs: number, endMs: number) => void;
  toDay: (dayMs: number) => { startMs: number; endMs: number; instead?: string } | null;
  clash?: (startMs: number, endMs: number) => { title: string; startMs: number; endMs: number } | null;
  deferTo?: { startMs: number; endMs: number; instead?: string } | null }) {
  const e = p.entry;
  const len = e.endMs - e.startMs;
  const nowMs = Date.now();
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
  const t0 = new Date(e.startMs);
  const [date, setDate] = useState(ymd(new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + 7)));
  const [ownTime, setOwnTime] = useState(false);
  const [time, setTime] = useState(`${pad(t0.getHours())}:${pad(t0.getMinutes())}`);
  // the next six days after the block's own (today's block: tomorrow on); tomorrow is the push, the server's same rule
  const n0 = new Date(nowMs);
  const first = Math.max(1, Math.round((new Date(t0.getFullYear(), t0.getMonth(), t0.getDate()).getTime() - new Date(n0.getFullYear(), n0.getMonth(), n0.getDate()).getTime()) / 86400000) + 1);
  const days = Array.from({ length: 6 }, (_, k) => new Date(n0.getFullYear(), n0.getMonth(), n0.getDate() + first + k).getTime());
  const tomorrowMs = new Date(n0.getFullYear(), n0.getMonth(), n0.getDate() + 1).getTime();
  // a date of your own: where it lands that day, or at the time you set
  const dayMs = new Date(`${date}T00:00`).getTime();
  const typed = ownTime ? new Date(`${date}T${time}`).getTime() : NaN;
  const landed = !isFinite(dayMs) ? null : ownTime ? (isFinite(typed) ? { startMs: typed, endMs: typed + len } : null) : p.toDay(dayMs);
  const startMs = landed ? landed.startMs : NaN;
  const endMin = (() => { const x = new Date(startMs + len); return x.getHours() * 60 + x.getMinutes(); })();
  const startMin = (() => { const x = new Date(startMs); return x.getHours() * 60 + x.getMinutes(); })();
  const nightFree = isFinite(startMs) && startMin >= 7 * 60 + 20 && endMin <= 23 * 60 + 20 && endMin > startMin;
  // not onto a class, an exam or your own event (Q76)
  const onTop = isFinite(startMs) && p.clash ? p.clash(startMs, startMs + len) : null;
  const ok = isFinite(startMs) && startMs > nowMs && nightFree && !onTop;
  const why = !isFinite(dayMs) ? '' : !landed ? (dayMs < nowMs - 86400000 ? 'That day has passed.' : 'No free time that long that day.')
    : startMs <= nowMs ? 'That time has passed.' : !nightFree ? 'That is inside your night (23:20–07:20).'
    : onTop ? `${onTop.title} is on your calendar then (${fmtClock(onTop.startMs)}–${fmtClock(onTop.endMs)}).` : '';
  const row = 'flex w-full items-center justify-between gap-3 rounded-control px-2 py-2 text-left text-small hover:bg-sunk cursor-pointer disabled:cursor-default disabled:opacity-50';
  const at = (x: { startMs: number; instead?: string }) => `${fmtClock(x.startMs)}${x.instead ? ` (${x.instead} is at ${fmtClock(e.startMs)})` : ''}`;
  return (
    <div id="block-move" className="grid gap-1 border-l-2 border-rule pl-3">
      <p className="px-2 pb-1 text-caption text-muted">Move to</p>
      {days.map((d) => {
        const push = d === tomorrowMs;
        const to = push ? (p.deferTo === undefined ? { startMs: addDays(e.startMs, 1), endMs: addDays(e.endMs, 1) } : p.deferTo) : p.toDay(d);
        return (
          <button key={d} type="button" id={push ? 'block-defer-btn' : undefined} data-move-day={d} className={row} disabled={!to}
            onClick={() => { if (!to) return; if (push) p.onDefer(); else p.onMove(to.startMs, to.endMs); }}>
            <span className="text-ink">{dayWords(d, nowMs)}</span>
            <span className="tabular text-caption text-muted">{to ? at(to) : 'full'}</span>
          </button>
        );
      })}
      <div className="flex flex-wrap items-end gap-2 px-2 pt-2">
        <Field label="Another day" htmlFor="block-move-date"><Input id="block-move-date" type="date" value={date} onChange={(ev) => setDate(ev.target.value)} /></Field>
        {ownTime && <Field label="At" htmlFor="block-move-time"><Input id="block-move-time" type="time" value={time} onChange={(ev) => setTime(ev.target.value)} /></Field>}
        <Button id="block-move-go" size="sm" disabled={!ok} onClick={() => p.onMove(startMs, startMs + len)}>Move</Button>
      </div>
      <p className="px-2 text-caption text-muted" role="status">
        {why ? <span className="text-attention">{why}</span> : landed && !ownTime ? <>Lands at {at(landed)}.</> : null}
        {' '}<button type="button" id="block-move-own-time" className="underline underline-offset-2 hover:text-ink" onClick={() => setOwnTime((v) => !v)}>{ownTime ? 'Let it find the time' : 'Set the time yourself'}</button>
      </p>
    </div>
  );
}

export const BlockSheet: React.FC<BlockSheetProps> = (p) => {
  const e = p.entry;
  if (!e) return null;
  const kind = entryKind(e);
  const course = p.courses.find((c) => c.id === e.courseId);
  const when = `${new Date(e.startMs).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })} · ${fmtClock(e.startMs)}–${fmtClock(e.endMs)} (${fmtMin(Math.round((e.endMs - e.startMs) / 60000))})`;
  const isBlock = e.source === 'block';
  const isClass = kind === 'class' && !!p.item;
  return (
    <Sheet open onClose={p.onClose} id="block-sheet" label={e.title}
      title={<span className="grid gap-1"><span className="flex flex-wrap items-center gap-2"><KindTag kind={kind} label={e.label} /><CourseChip course={course} /></span><span>{e.title}</span></span>}
      subtitle={when}>
      <div className="grid gap-5">
        {isBlock && <BlockBody {...p} entry={e} />}
        {isClass && <ClassBody {...p} entry={e} item={p.item!} />}
        {!isBlock && !isClass && (
          <div className="grid gap-2 text-small text-muted">
            {e.location && <p className="flex items-center gap-1.5 text-ink"><MapPin className="h-4 w-4" />{e.location}</p>}
            {e.kind === 'deadline'
              // a hand-in's deadline: what is left of its work, and the work itself (2026-10-02)
              ? <><p id="block-deadline-work">{p.task ? `Due then. ${workLeftWords(p.task)}` : 'Due then. The planner plans its work before it.'}</p><Button className="justify-self-start" onClick={() => { p.onClose(); p.onOpenWork(); }}>Open in Work</Button></>
              : kind === 'exam'
                ? <><p>{p.task ? workLeftWords(p.task, 'preparation') : 'A fixed date the planner works back from.'}</p><Button className="justify-self-start" onClick={() => { p.onClose(); p.onOpenWork(); }}>Open in Work</Button></>
                : <p>From your own calendar. The planner books study around it and never moves it.</p>}
          </div>
        )}
        {e_neededBy(p) && <p className="text-small font-medium text-ink" data-needed-by>{e_neededBy(p)}</p>}
        {p.item?.notes && <p className="flex items-start gap-1.5 whitespace-pre-wrap text-small text-muted"><StickyNote className="mt-0.5 h-4 w-4 shrink-0" />{p.item.notes}</p>}
        {isClass && p.onCustomizePrep && <PrepPanel item={p.item!} onSave={p.onCustomizePrep} />}
        {/* a deadline drawn from its work is not an event: nothing to classify or remove, its work is below */}
        {!isBlock && p.item && !p.item.deadlineFor && <ItemKindPanel title={p.item.title} eventId={p.item.id} onChanged={p.onKindChanged} />}
        {p.item && p.onDeleteEvent && (
          <Button id="block-delete-event" variant="quiet" className="justify-self-start text-over" icon={<Trash2 className="h-4 w-4" />}
            onClick={() => { p.onDeleteEvent!(p.item!); p.onClose(); }}>Remove from calendar</Button>
        )}
        {e.clashesWith.length > 0 && <p className="border-l-2 border-attention py-0.5 pl-3 text-small text-attention">This overlaps another class. Today’s “Needs you” asks which one you went to.</p>}
      </div>
    </Sheet>
  );
};

function BlockBody(p: BlockSheetProps & { entry: TimelineEntry }) {
  const e = p.entry;
  const done = e.state === 'done';
  const upcoming = e.state === 'upcoming' || e.state === 'now';
  const how = p.reflection === 'flow' || p.reflection === 'stuck' ? p.reflection : undefined;
  const movable = !!(p.moveToDay && p.onMove) && e.blockType !== 'pre_read' && e.blockType !== 'post_review';
  const [moving, setMoving] = useState(false);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {/* the one thing to do first: study it (design round 3); done is a tick, the rare moves are quiet below */}
        {/* Running now: focus on it. Any other block that is not done: "Do it now" pulls it to now and opens Focus on
            it, so an upcoming (or missed) block can be studied the moment you want to (X1). It was only 'now'. */}
        {!done && e.state === 'now' && <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => { p.onClose(); p.onFocus(e.id); }}>Focus on it</Button>}
        {!done && e.state !== 'now' && <Button id="block-do-now-btn" variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => { p.onClose(); p.onDoNow(e.id); }}>Do it now</Button>}
        {/* a pre-read or review belongs to its class: it is skipped, never moved (Q66); any other block is moved (Q69) */}
        <Button id="block-done-btn" variant={done ? 'primary' : 'secondary'} icon={done ? <RotateCcw className="h-4 w-4" /> : <Check className="h-4 w-4" />} onClick={() => p.onBlockDone(e.id, !done)}>
          {done ? 'Not done' : 'Done'}
        </Button>
        {!done && upcoming && movable && p.onNotNow && <Button id="block-not-now-btn" variant="quiet" onClick={() => { p.onNotNow!(e.id); p.onClose(); }}>Not now</Button>}
        {!done && upcoming && !movable && <Button id="block-defer-btn" icon={p.deferLabel && /^Skip/.test(p.deferLabel(e.id)) ? <CircleSlash className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />} onClick={() => { p.onDefer(e.id); p.onClose(); }}>{p.deferLabel ? p.deferLabel(e.id) : 'Push to tomorrow'}</Button>}
        {!done && upcoming && movable && <Button id="block-move-btn" aria-expanded={moving} icon={<MoveRight className="h-4 w-4" />} onClick={() => setMoving((m) => !m)}>Move to another day</Button>}
        {/* the local study app, on this course and timed against this task and block; drawn only when its address is on (Settings) */}
        {!done && <HarnessLink id="block-harness-link" courseCode={p.courses.find((c) => c.id === e.courseId)?.code} taskId={p.task?.id} blockId={e.id} purpose={p.harnessPurpose} lectureId={p.harnessLectureId} />}
      </div>
      {/* WHAT THE PASSPORT PUT INTO THIS BLOCK (design round 3): the next parts of its work, and where it stands in the week */}
      {e.alloc && (
        <div className="grid gap-1.5 border-l-2 border-rule pl-4 py-0.5" id="block-allocated">
          <p className="text-small font-semibold text-ink">This block is for</p>
          <ul className="grid gap-0.5 text-small text-ink">
            {e.alloc.parts.map((x) => <li key={x.id} className="flex justify-between gap-3"><span className="min-w-0">{x.name}</span>{x.hours > 0 && <span className="tabular shrink-0 text-muted">{fmtMin(Math.round(x.hours * 60))}</span>}</li>)}
          </ul>
          <p className="text-caption text-muted">Block {e.alloc.nth} of {e.alloc.of} planned this week for this work · {e.alloc.partsLeft} part{e.alloc.partsLeft === 1 ? '' : 's'} left. Tick parts as you finish them, in Focus or in Work.</p>
        </div>
      )}
      {moving && movable && <MovePicker entry={e} toDay={(d) => p.moveToDay!(e.id, d)} clash={p.moveClash} deferTo={p.deferTo ? p.deferTo(e.id) : undefined} onDefer={() => { p.onDefer(e.id); p.onClose(); }} onMove={(s, en) => { p.onMove!(e.id, s, en); p.onClose(); }} />}
      {(done || e.state === 'past' || e.state === 'now') && (
        <Field label="How did it go?" hint={how === 'stuck' ? 'Stuck twice in a row on the same work and the planner suggests taking it to handledning.' : 'Optional. It tunes how much time the planner gives this work.'}>
          <Segmented label="How did it go?" value={how} onChange={(v) => p.onReflect(e.id, v === how ? 'clear' : v)}
            options={[{ value: 'flow', label: <span className="inline-flex items-center gap-1"><Waves className="h-3.5 w-3.5" />In flow</span> }, { value: 'stuck', label: <span className="inline-flex items-center gap-1"><CircleHelp className="h-3.5 w-3.5" />Stuck</span> }]} />
        </Field>
      )}
      {p.task && (
        <div className="grid gap-1.5 border-l-2 border-rule pl-4 py-0.5" id="block-work">
          <p className="text-small text-muted">Part of <span className="font-medium text-ink">{p.task.reqLabel || p.task.title}</span>: {workLeftWords(p.task)}</p>
          {p.task.byChecklist && <p className="text-caption text-muted" id="block-checklist-hint">Its progress is its checklist: tick the parts you finished (open it below). Marking the block done records the time you studied, which only counts for hours not broken into parts yet.</p>}
          {p.onOpenTask && (
            <Button id="block-open-work" size="sm" className="justify-self-start" icon={<ExternalLink className="h-4 w-4" />}
              onClick={() => { const id = p.task!.id; p.onClose(); p.onOpenTask!(id); }}>Open {p.task.reqLabel || p.task.title} in Work</Button>
          )}
        </div>
      )}
      <div className="border-l-2 border-rule pl-4 py-0.5"><PlacementWhyPanel blockId={e.id} bare /></div>
    </>
  );
}

function ClassBody(p: BlockSheetProps & { entry: TimelineEntry; item: CalendarItem }) {
  const e = p.entry;
  const [text, setText] = useState('');
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const canMark = e.state !== 'upcoming';
  const missed = e.state === 'missed';
  /* SKIPPING (2026-09-28; widened 2026-10-05, the student: handledning showed up like a lecture — attendance tracked
     — with no way to skip it, and deleting it from the menu just brought it back on the next sync). Any class
     occurrence that isn't mandatory (lecture, lab, seminar/handledning — never exam, which has its own body and
     never reaches here) can be skipped before it starts. Its time becomes free for other study, its pre-read and
     review go, and its length is owed quietly (listed in catch-up, never chased). Undo is going after all. */
  const skippable = (e.state === 'upcoming' || !!e.skipped);
  const kindWord = e.label.toLowerCase();
  return (
    <>
      {e.location && <p className="flex items-center gap-1.5 text-small text-ink"><MapPin className="h-4 w-4 text-muted" />{e.location}</p>}
      {e.skipped ? (
        <div className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" id="lecture-skipped">
          <StatePill tone="neutral" className="justify-self-start">Skipping this one</StatePill>
          <p className="text-small text-muted">Its time is free for other study, with no pre-read or review. Its length is noted under catch-up for when you want it; nothing will remind you.</p>
          {e.state === 'upcoming' && <Button id="lecture-unskip" size="sm" className="justify-self-start" onClick={() => p.onLecture(p.item, 'attended')}>I’m going after all</Button>}
        </div>
      ) : skippable ? (
        <div className="grid gap-1.5">
          <Button id="lecture-skip" size="sm" variant="secondary" className="justify-self-start" onClick={() => p.onLecture(p.item, 'skipped')}>Skip this {kindWord}</Button>
          <p className="text-caption text-muted">Frees its time for other study and drops its pre-read and review. What you miss is noted quietly as catch-up.</p>
        </div>
      ) : null}
      {e.skipped ? null : canMark ? (
        <Field label="Were you there?" hint={missed ? 'Its length is owed as catch-up for this course.' : undefined}>
          <Segmented label="Were you there?" value={missed ? 'missed' : e.state === 'past' ? 'attended' : undefined}
            onChange={(v) => p.onLecture(p.item, v)} options={[{ value: 'attended', label: 'Attended' }, { value: 'missed', label: 'Missed' }]} />
        </Field>
      ) : (
        <p className="text-small text-muted">You can mark it attended or missed once it has started.</p>
      )}
      {missed && <StatePill tone="attention" className="justify-self-start">Missed</StatePill>}
      <form className="grid gap-2" onSubmit={async (ev) => {
        ev.preventDefault();
        const m = parseInt(minutes, 10);
        if (!text.trim() || !(m > 0)) return;
        setBusy(true);
        const ok = await p.onExercises(p.item, text.trim(), m);
        setBusy(false);
        if (ok) { setText(''); setMinutes(''); }
      }}>
        <p className="flex items-center gap-1.5 text-small font-semibold text-ink"><BookOpen className="h-4 w-4 text-muted" />Exercises from this class</p>
        <p className="text-caption text-muted">The planner books them before the next {KINDS.class.label.toLowerCase()} of this course.</p>
        <div className="flex gap-2">
          <Input value={text} onChange={(ev) => setText(ev.target.value)} placeholder="e.g. 4.1–4.8" aria-label="Which exercises" maxLength={300} />
          <Input type="number" min={5} max={600} step={5} inputMode="numeric" value={minutes} onChange={(ev) => setMinutes(ev.target.value)} placeholder="min" aria-label="Minutes" className="w-24" />
          <Button type="submit" busy={busy} disabled={!text.trim() || !(parseInt(minutes, 10) > 0)}>Add</Button>
        </div>
      </form>
    </>
  );
}

/* The event's own tier (the old inspector's "this event" scope): how long its pre-read and review are, or none. */
function PrepPanel({ item, onSave }: { item: CalendarItem; onSave: (item: CalendarItem, patch: PrepPatch) => Promise<boolean> }) {
  const ov = item.instanceOverride || {};
  const [skipPre, setSkipPre] = useState(!!ov.skipPreread);
  const [skipRev, setSkipRev] = useState(!!ov.skipReview);
  const [pre, setPre] = useState(ov.customPreReadMin != null ? String(ov.customPreReadMin) : '');
  const [rev, setRev] = useState(ov.customReviewMin != null ? String(ov.customReviewMin) : '');
  const [busy, setBusy] = useState(false);
  const patch: PrepPatch = {};
  if (skipPre !== !!ov.skipPreread) patch.skipPreread = skipPre;
  if (skipRev !== !!ov.skipReview) patch.skipReview = skipRev;
  if (pre && Number(pre) !== ov.customPreReadMin) patch.prereadMins = Number(pre);
  if (rev && Number(rev) !== ov.customReviewMin) patch.reviewMins = Number(rev);
  const dirty = Object.keys(patch).length > 0;
  return (
    <form id="block-prep" className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" onSubmit={async (ev) => {
      ev.preventDefault();
      if (!dirty) return;
      setBusy(true);
      await onSave(item, patch);
      setBusy(false);
    }}>
      <p className="text-small font-semibold text-ink">Preparation for this one</p>
      <p className="text-caption text-muted">Leave a length empty to use the course rule.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Pre-read (min)"><Input type="number" min={0} max={240} step={5} value={pre} disabled={skipPre} onChange={(ev) => setPre(ev.target.value)} placeholder="Course rule" /></Field>
        <Field label="Review (min)"><Input type="number" min={0} max={240} step={5} value={rev} disabled={skipRev} onChange={(ev) => setRev(ev.target.value)} placeholder="Course rule" /></Field>
      </div>
      <div className="flex flex-wrap gap-4 text-small text-ink">
        <label className="flex items-center gap-2"><input type="checkbox" checked={skipPre} onChange={(ev) => setSkipPre(ev.target.checked)} />No pre-read</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={skipRev} onChange={(ev) => setSkipRev(ev.target.checked)} />No review</label>
      </div>
      <Button type="submit" size="sm" className="justify-self-end" busy={busy} disabled={!dirty}>Save</Button>
    </form>
  );
}
