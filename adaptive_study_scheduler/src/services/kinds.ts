/* One colour language for the cockpit and the calendar (Era 3, decision: colour means kind).

   Every entry the student sees is one of these kinds, and a kind has one colour: the exact hex Google Calendar uses
   for the event colour slot the server writes (rules.js KIND_CALENDAR_COLOR carries the same slot ids), so a block is
   the same colour on the laptop and on the lock screen. Course identity is a small chip, never the colour.

   Fixed things are grey; things StudyFlow placed are coloured. Personal commitments are dashed neutral. Pure. */
import type { CSSProperties } from 'react';
import type { StudyBlock } from '../types';

export type Kind =
  | 'class'      // lecture, lab, seminar: fixed teaching
  | 'study'      // an ordinary study block
  | 'prep'       // pre-read or review, tied to a class
  | 'catchup'    // owed time
  | 'examprep'   // an exam run-up block
  | 'exam'       // an exam sitting or a hard deadline
  | 'rest'       // the 24 h rest before an exam
  | 'done'       // a finished block
  | 'personal';  // a commitment from the student's own calendar

export interface KindSpec {
  label: string;
  /** Google Calendar event colour id (CalendarApp.EventColor). Null: not written with a colour. */
  googleColorId: string | null;
  /** The Google hex for that slot, which the cockpit draws with. */
  hex: string;
  /** Tailwind colour token name (tokens.css): bg-kind-<token>, text-kind-<token>. */
  token: string;
}

export const KINDS: Record<Kind, KindSpec> = {
  class: { label: 'Class', googleColorId: '8', hex: '#616161', token: 'class' },
  study: { label: 'Study', googleColorId: '7', hex: '#039BE5', token: 'study' },
  prep: { label: 'Pre-read', googleColorId: '1', hex: '#7986CB', token: 'prep' },
  catchup: { label: 'Catch-up', googleColorId: '5', hex: '#F6BF26', token: 'catchup' },
  examprep: { label: 'Exam prep', googleColorId: '3', hex: '#8E24AA', token: 'examprep' },
  exam: { label: 'Exam', googleColorId: '11', hex: '#D50000', token: 'exam' },
  rest: { label: 'Rest day', googleColorId: '2', hex: '#33B679', token: 'rest' },
  done: { label: 'Done', googleColorId: '10', hex: '#0B8043', token: 'done' },
  personal: { label: 'Personal', googleColorId: null, hex: '#A8A29E', token: 'personal' },
};

/** A kind the server named for a block, when it is one of the block kinds (not done: done follows isCompleted here,
    so an Undo that un-ticks a block redraws it at once). */
function serverBlockKind(k: string | null | undefined): Kind | null {
  return k === 'study' || k === 'prep' || k === 'catchup' || k === 'examprep' ? k : null;
}

/** The kind a planned block is drawn as. A finished block is drawn as done whatever it was. Otherwise the server's
    kind (calendar_mirror.js sfKindForBlock, which the calendar colour comes from) decides, and the block type is
    the fallback for a stream that carries none. */
export function blockKind(b: Pick<StudyBlock, 'type' | 'isCompleted'> & { title?: string; sfKind?: string | null }): Kind {
  if (b.isCompleted) return 'done';
  const server = serverBlockKind(b.sfKind);
  if (server) return server;
  switch (b.type) {
    case 'pre_read':
    case 'post_review':
      return 'prep';
    case 'catch_up':
      return 'catchup';
    case 'exam_prep':
      return 'examprep';
    default:
      return 'study';
  }
}

/** The kind of a timeline entry (todayModel's TimelineKind plus its source and state). */
export function entryKind(e: { kind: string; source: 'calendar' | 'block'; state?: string; blockType?: string; sfKind?: string | null; virtual?: boolean }): Kind {
  // the midday reset (Q128) is rest: the same green as a rest day, on Today's row and in the Week alike
  if (e.virtual) return 'rest';
  if (e.source === 'block') {
    if (e.state === 'done') return 'done';
    return blockKind({ type: (e.blockType || 'deep_work') as StudyBlock['type'], isCompleted: false, sfKind: e.sfKind });
  }
  if (e.kind === 'exam' || e.kind === 'deadline') return 'exam';
  if (e.kind === 'lecture' || e.kind === 'lab' || e.kind === 'seminar') return 'class';
  return 'personal';
}

/** Inline style for an entry drawn in its kind: a 3 px edge and a 12% tint (the blueprint's rule). */
export function kindStyle(kind: Kind, opts: { tint?: boolean } = {}): CSSProperties {
  const hex = KINDS[kind].hex;
  if (kind === 'personal') return { borderLeft: `3px dashed ${hex}`, background: opts.tint === false ? undefined : 'var(--sf-sunk)' };
  return { borderLeft: `3px solid ${hex}`, background: opts.tint === false ? undefined : `color-mix(in srgb, ${hex} 12%, transparent)` };
}

/** An exam run-up's phases (concept review, problem sets, past exams) in the exam-prep colour, lightest first; the
    rest day that follows is kind "rest". One hue, so a run-up reads as one thing. */
export function phaseStyle(i: number): CSSProperties {
  const pct = [40, 70, 100][Math.max(0, Math.min(2, i))];
  return { backgroundColor: `color-mix(in srgb, ${KINDS.examprep.hex} ${pct}%, transparent)` };
}
