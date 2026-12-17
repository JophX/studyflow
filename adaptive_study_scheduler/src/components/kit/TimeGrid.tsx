import React from 'react';
import type { Course } from '../../types';
import type { LaidOut } from '../../services/weekModel';
import { courseOf, fmtClock } from '../../services/todayModel';
import { KINDS, entryKind } from '../../services/kinds';
import { CourseDot, courseName, entryName } from './Tags';

/* The only calendar renderer (Era 3). Its rules, which generalise the 15:00-sleep fix:
   - every entry arrives clipped to the waking window (weekModel.clipToWindow); one that continues past an edge gets a
     torn edge and its real times in the label;
   - sleep is hatched shading outside the window, drawn from the boundary setting, never an event;
   - overlaps sit side by side in lanes, and a clash between fixed classes gets an attention ring;
   - colour is kind (kinds.ts): fixed classes grey, placed blocks coloured, personal events dashed.
   It draws whatever days it is given; the screen decides how many fit (7, 3, or a list). */

export interface TimeGridDay { dayMs: number; entries: LaidOut[] }

export const TimeGrid: React.FC<{
  days: TimeGridDay[];
  win: { startH: number; endH: number };
  nowMs: number;
  todayMs: number;
  courses: Course[];
  hourPx?: number;
  sleepLabel?: { start: string; end: string };
  onOpenEntry?: (e: LaidOut) => void;
  onOpenDay?: (dayMs: number) => void;
  /** An empty spot was clicked: the day and the minute of the day, snapped to 15. Only waking time is offered. */
  onPickTime?: (dayMs: number, minuteOfDay: number) => void;
  /** Blocks the planner just moved or added (Q57): outlined, with where they were in their tooltip. */
  marks?: Map<string, string>;
}> = ({ days, win, nowMs, todayMs, courses, hourPx = 44, sleepLabel, onOpenEntry, onOpenDay, onPickTime, marks }) => {
  const startH = Math.floor(win.startH);
  const endH = Math.ceil(win.endH);
  const hours = Array.from({ length: Math.max(1, endH - startH) }, (_, i) => startH + i);
  const cols = `44px repeat(${days.length}, minmax(0, 1fr))`;
  return (
    <div className="overflow-hidden rounded-surface border border-rule bg-surface" data-time-grid>
      <div className="grid border-b border-rule" style={{ gridTemplateColumns: cols }}>
        <div />
        {days.map((d) => {
          const dt = new Date(d.dayMs);
          const isToday = d.dayMs === todayMs;
          return (
            <button key={d.dayMs} type="button" onClick={onOpenDay ? () => onOpenDay(d.dayMs) : undefined} className="min-w-0 py-2 text-center cursor-pointer hover:bg-sunk">
              <span className="block text-caption font-medium text-muted">{dt.toLocaleDateString(undefined, { weekday: 'short' })}</span>
              <span className={`mx-auto mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-title font-bold tabular ${isToday ? 'bg-ink text-on-ink' : 'text-ink'}`}>{dt.getDate()}</span>
            </button>
          );
        })}
      </div>
      <div className="relative grid" style={{ gridTemplateColumns: cols, height: hours.length * hourPx }}>
        <div className="relative">
          {hours.map((h, i) => (
            <span key={h} className="absolute right-1.5 -translate-y-1/2 text-micro tabular text-faint" style={{ top: i * hourPx }}>{i === 0 ? '' : `${String(h).padStart(2, '0')}:00`}</span>
          ))}
        </div>
        {days.map((d) => (
          <div key={d.dayMs} className={`relative min-w-0 border-l border-rule ${onPickTime ? 'cursor-copy' : ''}`}
            title={onPickTime ? 'Click a free spot to add a session there' : undefined}
            onClick={onPickTime ? (ev) => {
              if (ev.target !== ev.currentTarget && !(ev.target as HTMLElement).dataset.gridline) return;
              const y = ev.clientY - ev.currentTarget.getBoundingClientRect().top;
              const minute = Math.round(((y / hourPx + startH) * 60) / 15) * 15;
              if (minute >= win.startH * 60 && minute < win.endH * 60) onPickTime(d.dayMs, minute);
            } : undefined}>
            {hours.map((h, i) => <div key={h} data-gridline="1" className="pointer-events-none absolute inset-x-0 border-t border-rule/60" style={{ top: i * hourPx }} />)}
            {win.startH > startH && <div aria-hidden="true" className="sf-hatch absolute inset-x-0 top-0" style={{ height: (win.startH - startH) * hourPx }} title={sleepLabel ? `Sleep until ${sleepLabel.end}` : 'Sleep'} />}
            {endH > win.endH && <div aria-hidden="true" className="sf-hatch absolute inset-x-0 bottom-0" style={{ height: (endH - win.endH) * hourPx }} title={sleepLabel ? `Sleep from ${sleepLabel.start}` : 'Sleep'} />}
            {d.dayMs === todayMs && nowMs >= d.dayMs + startH * 3600000 && nowMs < d.dayMs + endH * 3600000 && (
              <div className="absolute inset-x-0 z-10 border-t-2 border-over" style={{ top: ((nowMs - d.dayMs) / 3600000 - startH) * hourPx }} aria-label="now" />
            )}
            {d.entries.map((e) => <GridEntry key={e.id + ':' + e.startMs} e={e} dayMs={d.dayMs} startH={startH} hourPx={hourPx} course={courseOf(courses, e.courseId)} onOpen={onOpenEntry} mark={marks ? marks.get(e.id) : undefined} />)}
          </div>
        ))}
      </div>
    </div>
  );
};

function GridEntry({ e, dayMs, startH, hourPx, course, onOpen, mark }: { e: LaidOut; dayMs: number; startH: number; hourPx: number; course?: Course; onOpen?: (e: LaidOut) => void; mark?: string }) {
  const kind = entryKind(e);
  const spec = KINDS[kind];
  const top = ((e.startMs - dayMs) / 3600000 - startH) * hourPx;
  const h = Math.max(18, ((e.endMs - e.startMs) / 3600000) * hourPx - 2);
  const realS = e.realStartMs ?? e.startMs;
  const realE = e.realEndMs ?? e.endMs;
  // decided by the ladder (Q116): the skipped one is drawn as skipped; a bare ring only when nothing was decided
  const clash = e.clashesWith.length > 0 && !e.clash;
  const ladderSkip = !!e.clash && e.clash.decision === 'skip';
  const fixed = kind === 'class' || kind === 'exam';
  const tip = `${e.label}: ${e.title} · ${fmtClock(realS)}–${fmtClock(realE)}${clash ? ' · overlaps another class' : ''}${ladderSkip && e.clash ? ' · skipped: ' + e.clash.reason : ''}${mark ? ' · ' + mark : ''}`;
  const style: React.CSSProperties = {
    top,
    height: h,
    left: `calc(${(e.lane / e.lanes) * 100}% + 2px)`,
    width: `calc(${100 / e.lanes}% - 4px)`,
    borderLeft: `3px ${kind === 'personal' ? 'dashed' : 'solid'} ${spec.hex}`,
    background: kind === 'personal' ? 'var(--sf-sunk)' : fixed ? `color-mix(in srgb, ${spec.hex} 16%, var(--sf-surface))` : `color-mix(in srgb, ${spec.hex} 12%, var(--sf-surface))`,
    // a torn edge where the entry continues past the window
    maskImage: e.clippedStart || e.clippedEnd
      ? `linear-gradient(${e.clippedStart ? 'to bottom, transparent 0, #000 6px' : 'to bottom, #000 0'}${e.clippedEnd ? ', #000 calc(100% - 6px), transparent 100%' : ''})`
      : undefined,
  };
  return (
    <button
      type="button"
      data-entry={e.id}
      data-changed={mark ? 'true' : undefined}
      data-state={e.state}
      data-kind={kind}
      data-clipped={e.clippedStart || e.clippedEnd ? 'true' : undefined}
      title={tip}
      aria-label={tip}
      onClick={onOpen && !e.virtual ? () => onOpen(e) : undefined}
      className={`absolute overflow-hidden rounded-chip px-1.5 py-1 text-left text-micro leading-tight text-ink ${onOpen && !e.virtual ? 'cursor-pointer hover:brightness-95' : 'cursor-default'} ${clash ? 'ring-2 ring-attention' : mark ? 'ring-2 ring-ink/40' : ''} ${e.state === 'done' ? 'opacity-60' : ''} ${e.state === 'missed' ? 'opacity-50 outline outline-1 outline-dashed outline-over' : ''} ${e.skipped || ladderSkip ? 'opacity-40 outline outline-1 outline-dashed outline-rule' : ''}`}
      style={style}
    >
      {/* the course's own colour as a dot, beside the kind colour of the block (2026-09-28: one colour language) */}
      {/* what it is first (a narrow column showed "Exam prep · Program…" and cut the title, 2026-10-02); the kind is the block's
          colour, so its word goes second, with the course */}
      <span className={`flex gap-1 font-semibold ${h > 46 ? 'items-start' : 'items-center truncate'} ${e.state === 'done' ? 'line-through' : ''}`}>
        <CourseDot course={course} className={h > 46 ? 'mt-1' : ''} />
        <span className={h > 46 ? 'line-clamp-2' : 'truncate'}>{entryName(e.title, course, e.label)}</span>
      </span>
      {h > 30 && <span className="block truncate text-muted">{e.state === 'missed' ? 'Missed, back in the plan' : e.skipped ? 'Skipped, free for study' : `${e.label}${course ? ' · ' + courseName(course) : ''}`}</span>}
      {h > 46 && (e.clippedStart || e.clippedEnd) && <span className="block text-micro tabular text-faint">{fmtClock(realS)}–{fmtClock(realE)}</span>}
    </button>
  );
}
