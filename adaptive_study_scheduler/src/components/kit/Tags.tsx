import React from 'react';
import type { Course } from '../../types';
import { KINDS, Kind } from '../../services/kinds';

/** What a course is called on screen: the student's nickname, else its short name ("Matris", "Program Språk"), else
    its code. Codes are identifiers; "MATRIS" in capitals on every row shouted (2026-10-02). */
export const courseName = (course?: Pick<Course, 'alias' | 'name' | 'code'> | null): string => {
  if (!course) return '';
  const name = String(course.name || '').trim();
  return course.alias || (name && name.length <= 18 ? name : '') || course.code;
};

/** An entry's name on screen. A planner block titled only by its course ("MATRIS", "Matris": a pre-read or a review)
    reads "Matris pre-read", so the title says what it is and Focus does not print "Matris · Matris". */
export const entryName = (title: string, course?: Pick<Course, 'alias' | 'name' | 'code'> | null, label?: string): string => {
  const t = String(title || '').trim();
  if (!course) return t;
  const same = [course.code, course.name, course.alias].some((x) => !!x && String(x).trim().toUpperCase() === t.toUpperCase());
  if (same) return `${courseName(course)}${label ? ' ' + label.toLowerCase() : ''}`;
  // a calendar title that starts with the code ("MATRIS · Föreläsning") starts with the name
  const code = String(course.code || '');
  return code && t.toUpperCase().startsWith(code.toUpperCase() + ' · ') ? courseName(course) + t.slice(code.length) : t;
};

/* Course identity is a dot in the course's own colour and its name, no box around it; colour elsewhere means kind. */
export const CourseChip: React.FC<{ course?: Course | null; className?: string }> = ({ course, className = '' }) => {
  if (!course) return null;
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 text-caption font-medium text-ink ${className}`} title={course.name}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: course.color || 'var(--sf-faint)' }} />
      <span className="truncate">{courseName(course)}</span>
    </span>
  );
};

/** The chip's dot alone, for a place too small for the name (a block on the week grid): course identity, never the
    entry's colour (that is its kind). */
export const CourseDot: React.FC<{ course?: Course | null; className?: string }> = ({ course, className = '' }) => {
  if (!course) return null;
  return <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${className}`} style={{ backgroundColor: course.color || 'var(--sf-faint)' }} aria-hidden="true" data-course-dot />;
};

/** The kind label: the colour is the dot's alone, the words are quiet (Q16: loud uppercase labels on every row). */
export const KindTag: React.FC<{ kind: Kind; label?: string; className?: string }> = ({ kind, label, className = '' }) => (
  <span className={`inline-flex items-center gap-1.5 text-caption font-medium text-muted ${className}`}>
    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: KINDS[kind].hex }} />
    {label || KINDS[kind].label}
  </span>
);

export type Tone = 'ok' | 'attention' | 'over' | 'neutral';
const toneCls: Record<Tone, string> = {
  ok: 'bg-ok-soft text-ok',
  attention: 'bg-attention-soft text-attention',
  over: 'bg-over-soft text-over',
  neutral: 'bg-sunk text-muted',
};

/** A state pill: On track, Tight, Won't fit, Missed. State colours are never decorative. */
export const StatePill: React.FC<{ tone: Tone; children: React.ReactNode; className?: string }> = ({ tone, children, className = '' }) => (
  <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-px text-caption font-semibold ${toneCls[tone]} ${className}`}>{children}</span>
);

/** A pace verdict from the planner (flightPlan): infeasible, crunch, on_track. */
export const PacePill: React.FC<{ pace: 'infeasible' | 'crunch' | 'on_track' | 'unknown' }> = ({ pace }) => {
  if (pace === 'unknown') return null;
  const map = { infeasible: ['over', 'Won’t fit'], crunch: ['attention', 'Tight'], on_track: ['ok', 'On track'] } as const;
  const [tone, label] = map[pace];
  return <StatePill tone={tone}>{label}</StatePill>;
};
