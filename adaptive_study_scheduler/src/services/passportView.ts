import { fmtDuration } from './duration';
/* The course passport as the screen draws it (Course Passport, Phases 2-3). Pure, so a probe can bundle it and check
   it against what the real backend returns.

   The server keeps the tree (passport_state.js) and decides everything about it: what is done, what a pass needs,
   when something needs detail. This file only turns its answer into rows, words and choices. It never recomputes a
   state the server already derived, so the screen cannot disagree with the planner.

   Visual rule (plan §7): weight follows ROLE, not depth. A node the student has not broken down yet is hollow; one
   that has children fills in as its leaves are ticked; a sat or submitted item gets a stamp when it is passed; the
   course gets the big stamp. A failed attempt is a neutral cross and the next attempt an empty slot. */

export type PState = 'done' | 'failed' | 'unknown';

export interface PAttempt {
  n: number;
  state: string;
  date: number | null;
  dateEnd?: number | null;
  dateSource: string | null;
  mark?: string | null;
  checkpoints: Record<string, number | boolean | null>;
  checkpointDue?: Record<string, number>;
  /** the sitting's room, and the words a date came from (Q95) */
  where?: string | null;
  dateFrom?: string | null;
}

export interface PDueAnchor { kind: 'event' | 'end_of_day' | 'end_of_week' | 'date'; label: string; eventId?: string }

export interface PNode {
  id: string;
  parentId: string | null;
  name: string;
  kind: string;
  origin?: string | null;
  /** S02: an opaque tie to a study-app module, at most 64 characters */
  ref?: string;
  /** S03 */
  progressBy?: 'harness';
  fraction?: number;
  required: boolean;
  children: PNode[];
  attempts: PAttempt[] | null;
  estimate: { hours: number; source: string; confidence: string; why?: string } | null;
  state: string | null;
  dueBy: number | null;
  dueBySource: string | null;
  dueAnchor?: PDueAnchor | null;
  source?: string | null;
  aiPolicy?: string | null;
  enrollment?: { source: string; url?: string } | null;
  passedAt?: number | boolean | null;
  unknowns?: { item: string | null; question: string }[];
  /** The planner task this item stands for (an exam linked to its task), and focused minutes logged on it. */
  linkedTaskId?: string | null;
  focusMinutes?: number;
  /** studied before a failed sitting; still done, owes a lighter second pass (Q17) */
  revise?: boolean;
  sittingMinutes?: number | null;
  refinedFrom?: { hours: number; source: string } | null;
  /** Q73: something the student must learn first; later chances the page named; the student's level (on the course) */
  learn?: boolean;
  laterSittings?: { uid?: string; dateMs: number; endMs?: number | null; title?: string; source?: string; dateText?: string }[];
  levelNotes?: { skill: string; verdict: 'knows' | 'rusty' | 'new' | null; evidence: string | null }[];
  /** Q95: what it is (from the course's material), its pages (videos, readings, forms, the hand-in page), when it happens
      at a fixed time (a seminar, a workshop: on the calendar), when it can start, and what it comes after */
  description?: string;
  links?: PLink[];
  session?: PSession | null;
  /** Q109: a moment the course says you must attend (the server reads the timetable, the page, the item's words) */
  mandatory?: boolean;
  /** Q109: what the student said once it started; the substitute part planned for a missed mandatory one */
  attendance?: 'attended' | 'missed' | 'excused';
  substitute?: string;
  substituteId?: string;
  substituteFor?: string;
  /** Q108: the course page's items this one is (merged into it) */
  sameAs?: { id: string; name: string; kind?: string }[];
  /** Q112: what was said about what it does, its rank, its check words, a requirement's own word (the view has them
   *  derived for every node: PView.act / need / check) */
  act?: StepAct;
  need?: StepNeed;
  check?: string;
  noun?: string;
  /** Q114: a count rule over its parts (pass when this many are done) */
  pass?: { atLeast: number };
  opensAt?: number | null;
  opensFrom?: string | null;
  afterIds?: string[];
  /** Q105: the tasks from outside (Canvas, the calendar) found to be this same work, closed into its task */
  twins?: { taskId: string; title: string; dueMs?: number; source?: string }[];
  /** the sitting's room, on an exam's attempt (Q95) */
  where?: string | null;
}

export interface PLink { label: string; url: string }
export interface PSession { startMs: number; endMs: number; endAssumed?: boolean; where?: string | null; from?: string | null; source?: string | null }

/** Q112: the four things a step can do, and the three ranks (passport_model.js stepAct / needOf). */
export type StepAct = 'do' | 'attend' | 'confirm' | 'result';
export type StepNeed = 'required' | 'expected' | 'optional';

export interface PView {
  id: string;
  name: string;
  kind: string;
  /** Q112: what it does, its rank and the words of its check, derived on the server for every step (not the course) */
  act?: StepAct;
  need?: StepNeed;
  check?: string;
  required: boolean;
  leaf: boolean;
  state: PState;
  needsCompletion: boolean;
  missingSteps: string[];
  hours: number;
  doneHours: number;
  estimateSource: string | null;
  scopeGrewBy: number | null;
  /** Hours of a hand-built breakdown not broken down yet (its earlier estimate minus its parts). */
  unbrokenHours: number;
  /** Q95: the hours of its optional parts (not what it takes), and of those ticked */
  optionalHours?: number;
  optionalDoneHours?: number;
  awaitingDate: boolean;
  children: PView[];
  /** A requirement's identity, from the server's one definition (passport_model.js requirementIdentity): "Assignment 2",
      "Exam", "Re-exam 2"; its place in THE order; the course's own name when it says more. Only on a course's direct items. */
  label?: string;
  number?: number | null;
  order?: number;
  detail?: string | null;
}

export type Role = 'course' | 'attempt' | 'container' | 'task';

export interface AttemptDot { n: number; mark: 'open' | 'passed' | 'failed' | 'completion' | 'deferred' | 'missed'; label: string }

export interface Row {
  id: string;
  depth: number;
  name: string;
  kind: string;
  role: Role;
  state: PState;
  /** Broken down into children yet (solid) or still coarse (hollow). */
  refined: boolean;
  /** 0..1, the ticked share of a container's hours. */
  fill: number;
  hours: number;
  doneHours: number;
  hoursFrom: string;
  scopeGrewBy: number | null;
  unbrokenHours: number;
  /** the course's own name for a requirement, under its label, when it says more (requirementIdentity) */
  detail?: string | null;
  required: boolean;
  origin: string | null;
  needsCompletion: boolean;
  missingSteps: string[];
  awaitingDate: boolean;
  /** The Work task this item stands for, if any. */
  linkedTaskId: string | null;
  /** The attempt before the open one was missed (its date went by, nothing handed in): when it was due. */
  missed: { n: number; dueMs: number | null } | null;
  attempts: AttemptDot[];
  /** The latest attempt's number, which every step the screen sends names (the server's idempotency key). */
  attemptN: number | null;
  /** The one question worth asking about this row, as a step name and the words on its button. */
  nextStep: string | null;
  nextStepLabel: string | null;
  due: { ms: number; label: string } | null;
  /** when it happens, for an item with a session and no date of its own (a seminar): shown where the date would be */
  when: string | null;
  stamp: string | null;
  /** Q115: what it does and its rank (derived on the server, PView.act / need) */
  act?: StepAct;
  need?: StepNeed;
}

/* The words for each step of a pass chain (rules.js PASSPORT_KIND_TEMPLATES checkpoints, plus the chain's ends). */
export const STEP_LABELS: Record<string, string> = {
  enrolled: 'Admitted to the course',
  registered: 'Signed up',
  sat: 'Wrote it',
  worked: 'Did the work',
  submitted: 'Handed in',
  passed: 'Passed',
  failed: 'Did not pass',
  komplettering: 'Needs completion',
  deferred: 'Taking the resit instead',
  missed: 'Missed it',
  presented: 'Presented',
};

/* Mirrors rules.js PASSPORT_KIND_TEMPLATES noun (probe_q99 pins every server kind to a word here, Q95). */
const KIND_LABELS: Record<string, string> = {
  exam: 'Exam', home_exam: 'Home exam', assignment: 'Assignment', project: 'Project', lab: 'Lab', quiz: 'Quiz',
  presentation: 'Presentation', peer_review: 'Peer review', seminar: 'Seminar', workshop: 'Workshop',
  attendance: 'Attendance', meeting: 'Meeting', reading: 'Reading', video: 'Video', exercise: 'Exercises', part: 'Part', course: 'Course',
};
export const kindLabel = (k: string) => KIND_LABELS[k] || k;

/* The kinds a student can add by hand, in the order they are usually thought of. */
export const ADDABLE_KINDS = ['part', 'reading', 'video', 'exercise', 'exam', 'assignment', 'project', 'lab', 'quiz', 'home_exam', 'presentation', 'peer_review', 'seminar', 'workshop', 'meeting', 'attendance'];

/* Mirrors the ordered checkpoints of rules.js PASSPORT_KIND_TEMPLATES for the kinds that have attempts. The server
   is the judge (passportRecordStep refuses a step that is not the kind's); this only picks the next button. */
const CHAINS: Record<string, string[]> = {
  exam: ['registered', 'sat'],
  home_exam: ['registered', 'worked', 'submitted'],
  assignment: ['worked', 'submitted'],
  project: ['worked', 'submitted'],
  quiz: ['worked', 'submitted'],
  peer_review: ['worked', 'submitted'],
  presentation: ['worked', 'presented'],
  lab: ['worked'],
};
/* Q115: the chain's steps a requirement shows in its checklist (rules.js CHAIN_STEP_DEFS: "worked" is its own steps),
   with the words the editor uses for them. The server names them in the pass map; this only lists what can be edited. */
const CHAIN_STEP_WORDS: Record<string, string> = { registered: 'Sign up', sat: 'Sit it', submitted: 'Hand it in', presented: 'Present it', result: 'Result' };
export function chainStepKeys(kind: string): { key: string; words: string }[] {
  const ks = (CHAINS[kind] || []).filter((k) => CHAIN_STEP_WORDS[k]);
  return CHAINS[kind] ? ks.concat(['result']).map((k) => ({ key: k, words: CHAIN_STEP_WORDS[k] })) : [];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n: number) => (n < 10 ? '0' : '') + n;
export function fmtDay(ms: number): string {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
export function fmtDayTime(ms: number): string {
  const d = new Date(ms);
  const t = d.getHours() || d.getMinutes() ? ` ${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
  return fmtDay(ms) + t;
}
/** Hours as the app says every duration (duration.ts, Q63): "2 h 30 min", not "2.5 h". */
export const fmtHours = (h: number) => fmtDuration((Number(h) || 0) * 60);

/* WHAT A PART SAYS (Q99, 2026-10-08, the student: "allow descriptions of a task, allow links so that if an assignment
   requires me to do something like watch a video i can just do things from the calender app"): the facts an item keeps
   since Q95, in the words every checklist shows them. Pure, so a probe can read it without a screen.
     session   when it happens at a fixed time ("Wed 14 Oct 10:00-12:00"), and where
     opens     when it can start, while that is still ahead; after: the names of what it comes after
     optional  not needed to pass, not planned
     ownTask   a step planned as its own task (a date of its own), when the list is shown for another task
     description, links  what to do, and its pages */
export interface PartFactsView {
  session: string | null;
  where: string | null;
  opens: string | null;
  after: string[];
  optional: boolean;
  ownTask: string | null;
  description: string | null;
  links: PLink[];
  /** Q105: what Canvas (or the calendar) called this same work: one task, counted once */
  twins: { taskId: string; words: string }[];
  /** Q109: "mandatory", with what the course offers if missed; and what the student said */
  mandatory: string | null;
  attendance: string | null;
}
const hhmm = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** Every node's name by id, for the "after" words. */
export function namesOf(root: PNode | null): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (n: PNode) => { out[n.id] = n.name; (n.children || []).forEach(walk); };
  if (root) walk(root);
  return out;
}
export function partFacts(n: PNode, names: Record<string, string>, rootTaskId: string | null, nowMs: number): PartFactsView {
  const s = n.session && n.session.startMs ? n.session : null;
  const sameDay = s ? new Date(s.startMs).toDateString() === new Date(s.endMs).toDateString() : false;
  const session = s ? `${fmtDayTime(s.startMs)}–${sameDay ? hhmm(s.endMs) : fmtDayTime(s.endMs)}${s.endAssumed ? ' (end not known)' : ''}` : null;
  const a = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
  const where = (s && s.where) || (a && a.where) || null;
  const opens = n.opensAt && n.opensAt > nowMs ? `opens ${fmtDayTime(n.opensAt)}` : null;
  const after = (n.afterIds || []).map((id) => names[id]).filter((x): x is string => !!x);
  const due = a && a.date ? a.date : (n.dueBy && n.dueBySource !== 'implied' ? n.dueBy : (s ? s.startMs : null));
  // the row already shows a date of its own; the words add one only when the row has none (a session's start)
  const rowShowsDate = !!((a && a.date) || (n.dueBy && n.dueBySource !== 'implied'));
  const ownTask = n.linkedTaskId && rootTaskId && n.linkedTaskId !== rootTaskId ? `planned on its own${due && !rowShowsDate ? `, by ${fmtDayTime(due)}` : ''}` : null;
  const twins = (n.twins || []).map((x) => ({ taskId: x.taskId, words: `${x.source === 'calendar_scan' ? 'Your calendar' : 'Canvas'} calls it “${x.title}”` }));
  const mandatory = n.mandatory ? `mandatory${n.substitute ? ` (if missed: ${n.substitute.replace(/\s+for\s+non-attendance.*$/i, '')})` : ''}` : null;
  const attendance = n.attendance === 'attended' ? 'you were there' : n.attendance === 'excused' ? 'missed, excused'
    : n.attendance === 'missed' ? (n.substituteId ? 'missed: its substitute is planned' : n.mandatory ? 'missed: make it up' : 'missed') : null;
  return { session, where, opens, after, optional: n.required === false, ownTask, description: n.description || null, links: n.links || [], twins, mandatory, attendance };
}
export const hasPartFacts = (f: PartFactsView) => !!(f.session || f.opens || f.after.length || f.optional || f.ownTask || f.description || f.links.length || f.twins.length || f.mandatory || f.attendance);
/** Q109: a moment you attend (a seminar, a workshop, anything with a session), not work you study. */
export const isMomentNode = (n: PNode) => !(n.children && n.children.length) && (['seminar', 'workshop', 'attendance', 'meeting'].indexOf(n.kind) >= 0 || !!(n.session && n.session.startMs));

function dotFor(a: PAttempt): AttemptDot {
  const mark: AttemptDot['mark'] = a.state === 'passed' ? 'passed' : a.state === 'failed' ? 'failed'
    : a.state === 'komplettering' ? 'completion' : a.state === 'deferred' ? 'deferred' : a.state === 'missed' ? 'missed' : 'open';
  const when = a.date ? ' · ' + fmtDay(a.date) : '';
  return { n: a.n, mark, label: `Attempt ${a.n}: ${mark === 'open' ? 'open' : STEP_LABELS[a.state] || a.state}${when}` };
}

/* The first step of the chain not yet taken, from the latest attempt (the server's nextStep, for the button). */
function nextStepOf(node: PNode, admitted: boolean): string | null {
  const chain = CHAINS[node.kind];
  if (!chain || !node.attempts || !node.attempts.length) return null;
  if (!admitted) return 'enrolled';
  const a = node.attempts[node.attempts.length - 1];
  if (a.state === 'passed') return null;
  for (const c of chain) if (a.checkpoints[c] == null) return c;
  return 'passed';
}

function dueOf(node: PNode): { ms: number; label: string } | null {
  if (node.attempts && node.attempts.length) {
    const a = node.attempts[node.attempts.length - 1];
    const from: Record<string, string> = { slide: ' (slide)', canvas: ' (Canvas)', timeedit: ' (timetable)' };
    if (a.date) return { ms: a.date, label: fmtDayTime(a.date) + (from[a.dateSource || ''] || '') };
  }
  if (node.dueBy && node.dueBySource !== 'implied') {
    return { ms: node.dueBy, label: node.dueAnchor ? node.dueAnchor.label : 'Due ' + fmtDayTime(node.dueBy) };
  }
  return null;
}

/** A short, honest note to the teacher after a missed deadline: what was missed, when, and the one question that
    matters (is there another chance, and when). The reason is the student's to give; the line for it says so. */
export function missedEmail(o: { item: string; kind: string; courseCode: string; courseName?: string; dueMs: number | null }): { subject: string; body: string } {
  const exam = o.kind === 'exam' || o.kind === 'home_exam';
  const what = exam ? 'the exam' : 'the deadline for';
  // the course by code and name, without saying the code twice when the name already carries it ("DD1310 Course")
  const named = !!o.courseName && o.courseName.split(/[^\p{L}\p{N}]+/u).some((w) => w.toUpperCase() === o.courseCode.toUpperCase());
  const course = !o.courseName ? o.courseCode : named ? o.courseName : `${o.courseCode} ${o.courseName}`;
  const when = o.dueMs ? ` (${fmtDayTime(o.dueMs)})` : '';
  return {
    subject: `${o.courseCode}: missed ${o.item}, is there another chance?`,
    body: [
      'Hello,',
      '',
      `I missed ${what} "${o.item}"${when} in ${course}.`,
      '[One line on why, if you want to say.]',
      '',
      exam
        ? 'When is the next sitting, and how do I sign up for it?'
        : 'Is it still possible to hand it in, and if so by when? If not, when is the next chance to complete it?',
      '',
      'Thank you,',
    ].join('\n'),
  };
}

/** The tree as rows, depth-first, each with what the screen needs to draw and to ask. */
export function roadmapRows(passport: PNode, view: PView): Row[] {
  const out: Row[] = [];
  const admitted = !!passport.enrollment;
  const walk = (n: PNode, v: PView, depth: number) => {
    const hasAttempts = !!n.attempts;
    const refined = n.children.length > 0;
    const role: Role = n.kind === 'course' ? 'course' : hasAttempts ? 'attempt' : refined ? 'container' : 'task';
    const latest = hasAttempts && n.attempts!.length ? n.attempts![n.attempts!.length - 1] : null;
    const next = hasAttempts ? nextStepOf(n, admitted) : null;
    const passedAttempt = n.attempts ? n.attempts.find((a) => a.state === 'passed') : null;
    const prev = hasAttempts && n.attempts!.length > 1 ? n.attempts![n.attempts!.length - 2] : null;
    out.push({
      // a course's requirement by its identity ("Assignment 2"), with the course's own name under it when it says more
      id: n.id, depth, name: v.label || n.name, detail: v.label ? (v.detail || null) : null, kind: n.kind, role, state: v.state, refined,
      fill: v.hours > 0 ? Math.min(1, v.doneHours / v.hours) : v.state === 'done' ? 1 : 0,
      hours: v.hours, doneHours: v.doneHours, hoursFrom: v.estimateSource || 'derived', scopeGrewBy: v.scopeGrewBy,
      unbrokenHours: v.unbrokenHours || 0,
      required: v.required, act: v.act, need: v.need, origin: n.origin || null, needsCompletion: v.needsCompletion, missingSteps: v.missingSteps || [],
      awaitingDate: v.awaitingDate, linkedTaskId: n.linkedTaskId || null, missed: prev && prev.state === 'missed' ? { n: prev.n, dueMs: prev.date || null } : null, attempts: (n.attempts || []).map(dotFor), attemptN: latest ? latest.n : null,
      nextStep: next, nextStepLabel: next ? STEP_LABELS[next] : null,
      due: dueOf(n),
      when: !dueOf(n) && n.session && n.session.startMs ? fmtDayTime(n.session.startMs) : null,
      stamp: role === 'course' ? (v.state === 'done' ? 'Course complete' : null)
        : passedAttempt && v.state === 'done' ? 'Passed' + (passedAttempt.checkpoints.result && typeof passedAttempt.checkpoints.result === 'number' ? ' · ' + fmtDay(passedAttempt.checkpoints.result as number) : '')
        : null,
    });
    // a course's requirements in THE order (exams, hand-ins, labs, seminars; by number), as every screen shows them
    const kids = n.children.map((c, i) => ({ c, cv: v.children[i] }));
    if (n.kind === 'course') kids.sort((a, b) => ((a.cv && a.cv.order) ?? 9e15) - ((b.cv && b.cv.order) ?? 9e15));
    kids.forEach(({ c, cv }) => walk(c, cv, depth + 1));
  };
  walk(passport, view, 0);
  return out;
}

/** The course-level summary: how much is left to pass, and how much work is done. */
export function passportSummary(view: PView) {
  const reqs = view.children.filter((c) => c.required);
  return {
    requirementsDone: reqs.filter((c) => c.state === 'done').length,
    requirements: reqs.length,
    hoursDone: view.doneHours,
    hours: view.hours,
    complete: view.state === 'done',
  };
}

export interface Lecture { id: string; title: string; startMs: number; endMs?: number; course?: string | null }
export interface DueOption { key: string; label: string; dueBy: number; anchor: PDueAnchor }

/* Due-date choices that mean something for this course (the student's words): before one of its next lectures,
   tonight, the end of the week. A lecture choice is tied to that lecture's event, so a moved lecture can move it. */
export function dueOptions(nowMs: number, lectures: Lecture[], courseCodes: string[], max = 4): DueOption[] {
  const out: DueOption[] = [];
  const codes = courseCodes.filter(Boolean).map((c) => c.toUpperCase());
  const mine = lectures
    .filter((l) => l.startMs > nowMs && !!l.course && codes.includes(String(l.course).toUpperCase()))
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, max);
  mine.forEach((l, i) => {
    const label = `Before ${i === 0 ? 'the next lecture' : l.title} (${fmtDayTime(l.startMs)})`;
    out.push({ key: 'ev:' + l.id, label, dueBy: l.startMs, anchor: { kind: 'event', eventId: l.id, label } });
  });
  const now = new Date(nowMs);
  const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 22, 0).getTime();
  if (tonight > nowMs) out.push({ key: 'tonight', label: 'Tonight (22:00)', dueBy: tonight, anchor: { kind: 'end_of_day', label: 'Tonight' } });
  const toSunday = (7 - now.getDay()) % 7;
  const sunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + toSunday, 22, 0).getTime();
  if (sunday > nowMs && sunday !== tonight) out.push({ key: 'week', label: `End of the week (${fmtDay(sunday)})`, dueBy: sunday, anchor: { kind: 'end_of_week', label: 'End of the week' } });
  return out;
}

const fmtNow = (ms: number) => {
  const d = new Date(ms);
  return `${fmtDay(ms)} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** The prompt the student gives their AI with the course's examination page (plan §9, revised after use). It is an
    INTERVIEW before it is an extraction: the AI asks for what the page does not say (every deadline, the exam's date
    and registration, how many chances) and only then answers, quoting where every fact came from. What stays unknown
    is listed, not papered over. Today's date is in it, so a deadline that has passed is noticed. */
export function ingestPrompt(courseLabel: string, nowMs: number = Date.now(), courseId?: string): string {
  return [
    `I am building the plan to pass my course "${courseLabel}". Today is ${fmtNow(nowMs)}.`,
    'I will paste the course’s examination information (a slide, a page, a screenshot).',
    '',
    'STEP 1 — ASK FIRST. Before any JSON, check what is missing and ASK ME, in one short list, then wait for my reply:',
    '- the deadline (date and time) of every assignment, lab, hand-in and seminar;',
    '- the date and time of the exam, and when exam registration closes;',
    '- how many chances there are for each part, and anything I have already done or already missed.',
    'Do not guess any of it. If I answer "I don’t know", go on without it.',
    '',
    'STEP 2 — ANSWER with ONE JSON object and nothing else. Use the course’s own names for each item (e.g. "Lab 1 -',
    'Assignment 1"), one item per separately dated piece of work. EXAMPLE, from another course (do not copy its values):',
    `{"type":"passport_ingest",${courseId ? `"courseId":"${courseId}",` : ''}"hp":7.5,"requirements":[`,
    '  {"name":"Final exam","kind":"exam","sittingHours":5,"gradeInfo":"pass at 50 points","source":"The final exam is a 5 hour written exam, pass at 50 points."},',
    '  {"name":"Lab 2 report","kind":"assignment","date":"2031-05-14T13:00","dateText":"2031-05-14 13:00","source":"Lab 2 report. Deadline: 2031-05-14 13:00"}',
    '],"unknowns":[',
    '  {"item":"Final exam","question":"When is the exam, and when does registration close?"}',
    ']}',
    'Rules:',
    '- kind is one of: exam, home_exam, assignment, lab, seminar, attendance, part.',
    '- source is the exact words the item comes from: copied from the page, OR from what I told you in step 1.',
    '- hp only when the page states it FOR THAT ITEM, and then the number must be in its source.',
    '- sittingHours is how long an exam sitting lasts (e.g. "a 4 hour written exam"). It is NOT study time.',
    '- estimate only if the page states the expected WORK in hours: "estimate":{"hours":N,"source":"lecturer","quote":"<those words>"}.',
    '- A date only with "date":"YYYY-MM-DD" (or "YYYY-MM-DDTHH:MM") and "dateText": the date exactly as written in its',
    '  source. The same for exam registration: "registrationDeadline" and "registrationDeadlineText". No other date fields.',
    '- If a deadline is already past (compare with today), still include the item, and add to unknowns what now happens.',
    '- "aiPolicy":"off" or "describe_only" only if the page limits AI tools.',
    '- unknowns: everything still missing after step 1, each as {"item": name or null, "question": what to find out}.',
  ].join('\n');
}

/** The prompt that breaks one item down (plan §8, refine). It says what the plan already knows about the item and
    today's date, and lets a deadline stated in the pasted text be recorded with its quote (parentFacts). */
export function refinePrompt(row: Pick<Row, 'id' | 'name' | 'kind'> & { due?: { ms: number; label: string } | null }, courseLabel: string, nowMs: number = Date.now()): string {
  return [
    `I am preparing for "${row.name}" (${kindLabel(row.kind).toLowerCase()}) in my course "${courseLabel}". Today is ${fmtNow(nowMs)}.`,
    row.due ? `My plan says it is due ${row.due.label}.` : 'My plan does not know its deadline yet.',
    'Below this prompt I paste what I know about it (the assignment text, the book’s contents, what I think the exam covers).',
    'If anything you need is missing (the deadline, the size of the work, whether it is group work), ask me first.',
    'Then break it into the parts I need to work through, each with an honest estimate of MY hours (my share, if it is group work).',
    'Answer with ONE JSON object and nothing else, in exactly this shape:',
    `{"type":"passport_refine","parentNodeId":"${row.id}","children":[`,
    '  {"name":"<a part>","estimate":{"hours":3,"source":"ai"}}',
    ']}',
    'If what I pasted states this item’s deadline, add to that object:',
    '"parentFacts":{"deadline":"YYYY-MM-DDTHH:MM","deadlineText":"<the date exactly as written>","source":"<the line that states it, copied>"}',
    'Rules: no other dates, no pass/fail, no percentages. 3 to 12 parts, each named so I know when it is done.',
    'Only real work goes in parts: if the deadline has passed, say so in a sentence BEFORE the JSON instead of adding a part for it.',
  ].join('\n');
}

/** The items a progress report may tick: plain tasks (no attempts), not yet done. Exams and assignments are passed
    by the student alone, so they are never offered (the server refuses them anyway: applyReport). */
export function reportableLeaves(passport: PNode): { id: string; name: string; state: string; path: string }[] {
  const out: { id: string; name: string; state: string; path: string }[] = [];
  const walk = (n: PNode, trail: string[]) => {
    const here = n.kind === 'course' ? trail : [...trail, n.name];
    if (!n.children.length && !n.attempts && n.kind !== 'course' && n.state !== 'done') out.push({ id: n.id, name: n.name, state: n.state || 'not_started', path: here.join(' › ') });
    n.children.forEach((c) => walk(c, here));
  };
  walk(passport, []);
  return out;
}

/** "off" anywhere up the tree wins, then "describe_only": the strictest course rule is the one shown. */
export function aiPolicyOf(passport: PNode): 'full' | 'describe_only' | 'off' | null {
  let seen: 'full' | 'describe_only' | 'off' | null = null;
  const walk = (n: PNode) => {
    const p = n.aiPolicy as any;
    if (p === 'off') seen = 'off';
    else if (p === 'describe_only' && seen !== 'off') seen = 'describe_only';
    else if (p === 'full' && seen === null) seen = 'full';
    n.children.forEach(walk);
  };
  walk(passport);
  return seen;
}

/** The prompt for the end of a study session (plan §8, report): which of these items the session finished or
    started. Ids are the passport's own, so the answer can only name what exists. */
export function reportPrompt(passport: PNode, courseLabel: string): string {
  const leaves = reportableLeaves(passport);
  const describe = aiPolicyOf(passport) === 'describe_only';
  return [
    `I have been studying for "${courseLabel}" (now ${fmtNow(Date.now())}). These are the open items of my course plan, as "id: item":`,
    ...leaves.map((l) => `- ${l.id}: ${l.path}`),
    describe
      ? 'This course limits AI use, so do not look at my work: go only by what I tell you I did in this session.'
      : 'Go by what we actually worked through in this session.',
    'Answer with ONE JSON object and nothing else, in exactly this shape:',
    '{"type":"passport_report","leafUpdates":[',
    `  {"nodeId":"${leaves[0] ? leaves[0].id : '<id>'}","observedState":"done","note":"<one short line>"}`,
    '],"confidence":"low"}',
    'Rules: only ids from the list above. observedState is done, in_progress or blocked. Leave out anything this',
    'session did not touch. No percentages, no new items, no pass/fail.',
  ].join('\n');
}

/* ITS OWN SHARE (Q104, the student 2026-10-10: "i see 3 parts to assignment 3, all have duplicates of survey one"). A part
   with a task of its own (a step with its own date, Q97) is a line of its own in Work. Under every row above it as well,
   Survey one stood three times in one card: its own row, inside "Before the workshop", inside "The rest of Assignment 3".
   A task's checklist is what that task plans: the parts owned by another task are left out, with their hours, the same
   rule the server carves hours by (passport_state.js _psCarved). Progress and the passport still show the whole item. */
export function ownShare(node: PNode, view: PView): { node: PNode; view: PView; elsewhere: number } {
  let elsewhere = 0;
  const cut = (n: PNode, v: PView): { n: PNode; v: PView; hours: number; doneHours: number } => {
    let hours = 0, doneHours = 0;
    const kids: PNode[] = [], vkids: PView[] = [];
    n.children.forEach((c, i) => {
      const vc = v.children[i];
      if (!vc) return;
      if (c.linkedTaskId && c.linkedTaskId !== node.linkedTaskId) { elsewhere++; hours += vc.hours || 0; doneHours += vc.doneHours || 0; return; }
      const sub = cut(c, vc);
      kids.push(sub.n); vkids.push(sub.v); hours += sub.hours; doneHours += sub.doneHours;
    });
    if (kids.length === n.children.length) return { n, v, hours, doneHours };
    return {
      n: { ...n, children: kids },
      v: { ...v, children: vkids, hours: Math.max(0, v.hours - hours), doneHours: Math.max(0, v.doneHours - doneHours) },
      hours, doneHours,
    };
  };
  const out = cut(node, view);
  return { node: out.n, view: out.v, elsewhere };
}

/* A PIECE OF WORK'S PAGES, AT A GLANCE (Q106, the student 2026-10-10: "the description should be used as quick way to find
   the things i need to do, it could be the whole assignment, it could be reading articles ... the head task could be a
   canvas page to the home page for the assignment, while if it needs reading material, the sub tasks for those reading
   could be links"). A row shows its own pages (its part's links, and the page its task came from), and how many more its
   parts have; the parts' own links are on the parts, inside. */
export function pageLabel(url: string): string {
  const u = String(url).toLowerCase();
  if (/labresults/.test(u)) return 'Lab submission';
  if (/canvas|instructure/.test(u)) return /\/quizzes\//.test(u) ? 'Canvas quiz' : /\/discussion_topics\//.test(u) ? 'Canvas discussion' : 'Canvas page';
  return 'Page';
}
export function ownPages(node: PNode | null, taskUrl?: string | null): PLink[] {
  const out: PLink[] = [];
  (node && node.links ? node.links : []).forEach((l) => { if (l && l.url && !out.some((x) => x.url === l.url)) out.push(l); });
  if (taskUrl && !out.some((x) => x.url === taskUrl)) out.push({ label: pageLabel(taskUrl), url: taskUrl });
  return out;
}
/** The links its parts have (any depth), not its own. */
export function innerPageCount(node: PNode | null): number {
  let n = 0;
  const walk = (x: PNode) => (x.children || []).forEach((c) => { n += (c.links || []).length; walk(c); });
  if (node) walk(node);
  return n;
}
