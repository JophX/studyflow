/* "Paste a plan": turn text an AI (or Canvas) produced into work the planner can book. Pure, so a probe can check it.

   Ported from the retired AiBatchPlanImportModal's parser, with its inventions removed. That parser filled every gap
   with a guess: an untagged item went to whichever course sorted first, a missing time became 14:00 or 10:00 plus the
   row's index, a missing place became "University Campus", a missing estimate became an hour. Here a gap stays a
   gap and is said out loud: the row is shown with what is missing and is not imported until the student fills it.

   Study blocks in a pasted plan are not imported as fixed blocks. Where study goes is the planner's job, done
   against the real free time, the sleep boundary and the daily load; a plan's blocks are counted and reported. */

import type { Course, DeliverableCategory, TaskItem } from '../types';

export type PlanCategory = Extract<DeliverableCategory, 'assignment' | 'exam' | 'reading' | 'exercise' | 'revision' | 'tracker'>;

export interface PlanTask {
  key: string;
  kind: 'task';
  title: string;
  /** A course code the student has, or null when the plan named none (or one they do not have). */
  courseCode: string | null;
  /** What the plan wrote for the course, when it did not match. */
  courseAsWritten?: string;
  category: PlanCategory;
  /** YYYY-MM-DD, or null: the planner then assumes one and says so (D-19). */
  dueDate: string | null;
  /** Hours, or null when the plan gave no estimate. */
  hours: number | null;
  /** Minutes per study chunk the plan chose for this work (FX6), or null: the planner then picks for its size. */
  chunkMin?: number | null;
  notes?: string;
  /** Q73: the AI's date that was left out, and why ("Oct 9 left out: no words for it from the material") */
  dateNote?: string;
  /** Q73: what the AI's hours are based on */
  why?: string;
}

export interface PlanEvent {
  key: string;
  kind: 'event';
  title: string;
  courseCode: string | null;
  courseAsWritten?: string;
  category: 'exam' | 'lecture' | 'seminar' | 'exercise' | 'other';
  /** Local ISO without zone ("2026-10-04T09:00"), or null when the plan gave no time. */
  start: string | null;
  end: string | null;
  location?: string;
}

/** A change to work already on the list: an estimate raised or set. Matched to an existing task by title. */
export interface PlanUpdate {
  key: string;
  title: string;
  taskId: string;
  /** Hours to add (delta) or the new total (set), never both. */
  deltaHours?: number;
  setHours?: number;
}

export interface ParsedPlan {
  tasks: PlanTask[];
  events: PlanEvent[];
  updates: PlanUpdate[];
  /** Study blocks the plan proposed; the planner places study time itself. */
  blocksIgnored: number;
  /** Updates that matched nothing on the list, by the title the plan gave. */
  unmatched: string[];
  /** One line per thing the parser did that the student should know about. */
  notes: string[];
  error?: string;
}

/** What a row still needs before it can be added. Empty = ready. */
export function missingFor(item: PlanTask | PlanEvent): string[] {
  const out: string[] = [];
  if (!item.title.trim()) out.push('a title');
  if (!item.courseCode) out.push('a course');
  if (item.kind === 'task') {
    if (!(item.hours && item.hours > 0)) out.push('an estimate');
  } else {
    if (!item.start) out.push('a start time');
  }
  return out;
}

/* ── Canvas ───────────────────────────────────────────────────────────────────
   A Canvas assignment dump is a bare array, the same shape as a bare task list, so the keys decide: one row carrying
   our own `title` rejects it, one row with Canvas's `name` plus `due_at`/`all_day_date` accepts it. */
export function canvasLooksLikeDump(v: unknown): boolean {
  if (!Array.isArray(v) || v.length === 0) return false;
  let canvasish = 0;
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as Record<string, unknown>;
    if (typeof it.title === 'string') return false;
    if (typeof it.name === 'string' && (it.due_at !== undefined || it.all_day_date !== undefined)) canvasish++;
  }
  return canvasish > 0;
}

/** Case- and whitespace-insensitive key for matching a title or a course. */
export function matchKey(v: unknown): string {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The JSON inside a reply: a fenced block, else the outermost {...} or [...]; trailing commas dropped. */
export function extractJson(raw: string): unknown {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fence && fence[1]) {
    s = fence[1].trim();
  } else {
    const b = s.indexOf('{');
    const k = s.indexOf('[');
    const useBrace = b !== -1 && (k === -1 || b < k);
    const start = useBrace ? b : k;
    const end = useBrace ? s.lastIndexOf('}') : s.lastIndexOf(']');
    if (start !== -1 && end > start) s = s.slice(start, end + 1);
  }
  // `// comments` an AI leaves in "JSON", then trailing commas
  return JSON.parse(stripLineComments(s).replace(/,\s*([}\]])/g, '$1'));
}

/** Drops `// ...` to the end of the line wherever it is outside a string. */
export function stripLineComments(s: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      out += ch;
      if (ch === '\\') { out += s[++i] ?? ''; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    out += ch;
  }
  return out;
}

/** A course code the student has, from whatever the plan wrote: code, alias, id, or a name that contains it. */
export function resolveCourse(written: unknown, courses: Course[]): string | null {
  const w = matchKey(written);
  if (!w) return null;
  const exact = courses.find((c) => matchKey(c.code) === w || matchKey(c.alias) === w || matchKey(c.id) === w || matchKey(c.name) === w);
  if (exact) return exact.code;
  const loose = courses.find((c) => (c.code && w.includes(matchKey(c.code))) || (c.alias && w.includes(matchKey(c.alias))));
  return loose ? loose.code : null;
}

function dateOnly(v: unknown): string | null {
  const s = String(v == null ? '' : v).trim();
  // the date prefix, not a Date parse: Canvas sends 23:59Z, which a parse would move to the previous day east of UTC
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function localIso(v: unknown, dateFallback: string | null): string | null {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  const full = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})/);
  if (full) return `${full[1]}T${full[2].padStart(2, '0')}:${full[3]}`;
  const clock = s.match(/^(\d{1,2})[:.](\d{2})$/);
  if (clock && dateFallback) return `${dateFallback}T${clock[1].padStart(2, '0')}:${clock[2]}`;
  return null;
}

function categoryOf(raw: unknown, title: string): PlanCategory {
  const c = matchKey(raw);
  if (['assignment', 'exam', 'revision', 'reading', 'exercise', 'tracker'].includes(c)) return c as PlanCategory;
  if (c.includes('exam') || c.includes('tenta')) return 'exam';
  if (c.includes('read')) return 'reading';
  if (c.includes('exerc') || c.includes('problem')) return 'exercise';
  if (c.includes('revis') || c.includes('prep')) return 'revision';
  if (c.includes('assign') || c.includes('lab') || c.includes('report') || c.includes('project')) return 'assignment';
  return /\b(exam|tenta|tentamen)\b/i.test(title) ? 'exam' : 'assignment';
}

function hoursOf(t: Record<string, unknown>): number | null {
  // `hours` is a unit, not a rename of estimatedMinutes: 3.5 hours is 210 minutes
  const min = Number(t.estimatedMinutes ?? t.minutes);
  if (min > 0) return Math.round((min / 60) * 4) / 4;
  const h = Number(t.estimatedHours ?? t.hours ?? t.est);
  if (h > 0) return Math.round(h * 4) / 4;
  return null;
}

/** The chunk length a plan gave a task, in minutes (FX6). Rounded to 5; the server checks it against the student's bounds. */
function chunkOf(t: Record<string, unknown>): number | null {
  const m = Number(t.chunkMinutes ?? t.chunkMin ?? t.sessionMinutes ?? t.blockMinutes);
  return m > 0 && isFinite(m) ? Math.round(m / 5) * 5 : null;
}

const firstArray = (o: any, keys: string[]): any[] => {
  for (const k of keys) if (o && Array.isArray(o[k])) return o[k];
  return [];
};

/**
 * Parse pasted text into rows. `defaultCourse` is the course the student picked for rows the plan left untagged;
 * without one those rows wait for a course. `existing` is the work already on the list, which `taskUpdates` match.
 */
export function parsePlan(text: string, courses: Course[], existing: TaskItem[], defaultCourse: string | null): ParsedPlan {
  const out: ParsedPlan = { tasks: [], events: [], updates: [], blocksIgnored: 0, unmatched: [], notes: [] };
  if (!String(text || '').trim()) return out;
  let parsed: any;
  try {
    parsed = extractJson(text);
  } catch (e: any) {
    out.error = 'That is not JSON the importer can read (' + (e?.message || 'parse error') + '). Paste the whole reply, including its braces.';
    return out;
  }

  const canvas = Array.isArray(parsed) && canvasLooksLikeDump(parsed);
  const tasksRaw: any[] = Array.isArray(parsed) ? parsed : firstArray(parsed, ['tasks', 'deliverables', 'todos']);
  const eventsRaw = Array.isArray(parsed) ? [] : firstArray(parsed, ['calendarEvents', 'events', 'milestones']);
  const updatesRaw = Array.isArray(parsed) ? [] : firstArray(parsed, ['taskUpdates', 'task_updates']);
  out.blocksIgnored = Array.isArray(parsed) ? 0 : ['studyBlocks', 'study_blocks', 'blocks', 'sessions', 'milestoneBlocks', 'milestone_blocks']
    .reduce((n, k) => n + (Array.isArray(parsed[k]) ? parsed[k].length : 0), 0);

  tasksRaw.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const t = raw as Record<string, unknown>;
    const title = String(t.title ?? t.name ?? t.task ?? t.assignment ?? t.deliverable ?? '').trim();
    const written = t.courseCode ?? t.course ?? t.code ?? t.courseId;
    const code = resolveCourse(written, courses) || (written ? null : defaultCourse);
    let hours = hoursOf(t);
    if (canvas && hours === null) {
      // Canvas states weight as points; a graded hand-in is never under an hour
      const pts = Number(t.points_possible);
      if (pts > 0) hours = Math.max(1, Math.round((pts * 2) / 60 * 4) / 4);
    }
    /* AN AI'S DATE COMES WITH ITS WORDS (Q73). A Canvas export is the source itself; an AI's answer quotes the words
       each date came from (dueDateText), and a date without them, or whose words lack its day or name another weekday,
       is left out and said, never planned on (the student: "it completely hallucinated facts"). */
    let dueDate = dateOnly(t.dueDate ?? t.due_at ?? t.all_day_date ?? t.due ?? t.deadline ?? t.date);
    let dateNote: string | undefined;
    if (!canvas && dueDate) {
      const why = quoteProblem(dueDate, typeof t.dueDateText === 'string' ? t.dueDateText : '');
      if (why) { dateNote = `${dueDate} left out: ${why}`; dueDate = null; }
    }
    out.tasks.push({
      key: 't' + i,
      kind: 'task',
      title,
      courseCode: code,
      courseAsWritten: written && !resolveCourse(written, courses) ? String(written) : undefined,
      category: canvas && Number(t.points_possible) >= 100 ? 'exam' : categoryOf(t.category ?? t.type, title),
      dueDate,
      hours,
      chunkMin: chunkOf(t),
      notes: typeof t.notes === 'string' ? t.notes : typeof t.description === 'string' ? (t.description as string).slice(0, 500) : undefined,
      ...(dateNote ? { dateNote } : {}),
      ...(typeof t.why === 'string' && t.why.trim() ? { why: t.why.trim().slice(0, 200) } : {}),
    });
  });

  eventsRaw.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const e = raw as Record<string, unknown>;
    const title = String(e.title ?? e.name ?? '').trim();
    const written = e.courseCode ?? e.course ?? e.courseId;
    const day = dateOnly(e.date ?? e.startTime ?? e.start);
    const start = localIso(e.startTime ?? e.start, day);
    let end = localIso(e.endTime ?? e.end, day);
    const dur = Number(e.durationMinutes ?? e.duration);
    if (start && !end && dur > 0) {
      const d = new Date(start);
      d.setMinutes(d.getMinutes() + dur);
      end = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    const cat = matchKey(e.category ?? e.type);
    out.events.push({
      key: 'e' + i,
      kind: 'event',
      title,
      courseCode: resolveCourse(written, courses) || (written ? null : defaultCourse),
      courseAsWritten: written && !resolveCourse(written, courses) ? String(written) : undefined,
      category: cat.includes('exam') || /\b(exam|tenta)\b/i.test(title) ? 'exam' : cat.includes('lect') ? 'lecture' : cat.includes('semin') ? 'seminar' : cat.includes('exerc') || cat.includes('lab') ? 'exercise' : 'other',
      start,
      end,
      location: typeof e.location === 'string' && e.location.trim() ? e.location.trim() : undefined,
    });
  });

  const open = existing.filter((t) => !t.isDone);
  updatesRaw.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const u = raw as Record<string, unknown>;
    const want = matchKey(u.title ?? u.name ?? u.task);
    const target = want ? open.find((t) => matchKey(t.title) === want) : undefined;
    const setMin = Number(u.estimatedMinutes);
    const setH = Number(u.hours ?? u.estimatedHours);
    const addMin = Number(u.addMinutes);
    const addH = Number(u.addHours ?? u.additionalHours);
    const change = setMin > 0 ? { setHours: setMin / 60 } : setH > 0 ? { setHours: setH } : addMin > 0 ? { deltaHours: addMin / 60 } : addH > 0 ? { deltaHours: addH } : null;
    if (!target || !change) { out.unmatched.push(String(u.title ?? u.name ?? '(no title)')); return; }
    out.updates.push({ key: 'u' + i, title: target.title, taskId: target.id, ...change });
  });

  if (canvas) out.notes.push(`Read ${out.tasks.length} Canvas assignment${out.tasks.length === 1 ? '' : 's'}. Check the estimates: Canvas gives points, not hours.`);
  if (out.blocksIgnored > 0) out.notes.push(`${out.blocksIgnored} proposed study block${out.blocksIgnored === 1 ? ' was' : 's were'} left out. The planner books study time around your classes and daily limit.`);
  if (out.unmatched.length > 0) out.notes.push(`${out.unmatched.length} update${out.unmatched.length === 1 ? '' : 's'} matched nothing on your list: ${out.unmatched.join(', ')}.`);
  if (out.tasks.length === 0 && out.events.length === 0 && out.updates.length === 0 && !out.unmatched.length) {
    out.error = 'The reply parsed, but it has no "tasks", "calendarEvents" or "taskUpdates" to add.';
  }
  return out;
}

/* THE WEEKDAY A QUOTE NAMES, or null (the server's _ppWeekdayIn, passport_model.js: the same rule). */
const WEEKDAY_NAMES = [
  ['sunday', 'söndag', 'sun', 'sön'], ['monday', 'måndag', 'mon', 'mån'], ['tuesday', 'tisdag', 'tue', 'tues', 'tis'],
  ['wednesday', 'onsdag', 'wed', 'ons'], ['thursday', 'torsdag', 'thu', 'thur', 'thurs', 'tor', 'tors'],
  ['friday', 'fredag', 'fri', 'fre'], ['saturday', 'lördag', 'sat', 'lör']];
const WEEKDAY_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function weekdayIn(text: string): number | null {
  const t = ' ' + String(text || '').toLowerCase() + ' ';
  const L = 'a-zåäöé';
  let hit: number | null = null, many = false;
  WEEKDAY_NAMES.forEach((names, wd) => {
    const full = new RegExp('(^|[^' + L + '])(' + names[0] + '|' + names[1] + ')(?![' + L + '])');
    const short = new RegExp('(^|[^' + L + '])(' + names.slice(2).join('|') + ')\\.?,?\\s+\\d');
    if (full.test(t) || short.test(t)) { if (hit !== null && hit !== wd) many = true; hit = wd; }
  });
  return many ? null : hit;
}
/** What is wrong with a date's quote ('' when it holds): no words, no day number in them, or another weekday. */
export function quoteProblem(isoDay: string, quote: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDay);
  if (!m) return 'not a date';
  if (!quote.trim()) return 'no words for it from the material';
  if (!new RegExp('(^|\\D)0?' + (+m[3]) + '(\\D|$)').test(quote)) return `its words "${quote}" do not have the day ${+m[3]}`;
  const wd = weekdayIn(quote), real = new Date(+m[1], +m[2] - 1, +m[3]).getDay();
  if (wd !== null && wd !== real) return `its words say ${WEEKDAY_EN[wd]}, but it is a ${WEEKDAY_EN[real]}`;
  return '';
}

/** The prompt to paste into an AI, naming the student's real courses and the schema parsePlan reads. */
export function planPrompt(courses: Course[], todayStr: string, material: string, existing: TaskItem[] = []): string {
  /* The AI sees the whole course: every course with the work already on the list under it (what it is, when it is
     due), so it files new work the same way, nests parts under their unit and does not add what is already there. */
  const workOf = (c: Course) => existing.filter((t) => !t.isDone && t.courseId === c.id)
    .map((t) => `    - ${t.title} [${t.category}${t.dueDate && !t.dueAssumed ? `, due ${String(t.dueDate).slice(0, 10)}` : ''}]`);
  const list = courses.length ? courses.map((c) => {
    const w = workOf(c);
    return `${c.code}${c.alias && c.alias !== c.code ? ` ("${c.alias}")` : ''}: ${c.name}${w.length ? '\n  Already on my list:\n' + w.join('\n') : ''}`;
  }).join('\n') : '(no courses yet)';
  return `Today is ${todayStr}. Turn the material below into a list of work for my study planner.

My courses (use these codes exactly):
${list}

BEFORE ANY JSON: never invent. Every date and every piece of work must come from the material (quote it) or from me.
If something the plan needs is missing (a deadline, how big the work is, whether it is group work), ask me first, in one
short list, and wait. If you are unsure how long something takes me, ask me how well I know what it needs.

Then reply with ONLY this JSON, no other text:
{
  "tasks": [
    { "title": "...", "courseCode": "one of the codes above", "category": "assignment | exam | reading | exercise | revision",
      "dueDate": "YYYY-MM-DD", "dueDateText": "the date exactly as the material writes it", "estimatedHours": 4,
      "why": "what the hours are based on", "chunkMinutes": 50, "notes": "optional" }
  ],
  "calendarEvents": [
    { "title": "...", "courseCode": "...", "category": "exam | lecture | seminar | exercise | other",
      "startTime": "YYYY-MM-DDTHH:MM", "endTime": "YYYY-MM-DDTHH:MM", "location": "only if the material says" }
  ],
  "taskUpdates": [
    { "title": "exact title of work already on my list", "addHours": 2 }
  ]
}

Rules:
- One task per graded or required piece of work. Only use dates the material states, each with "dueDateText" copied word
  for word (my app leaves out a date whose words are missing, lack its day, or name another weekday); leave "dueDate" out
  when the material gives none.
- Estimate MY hours from the work's size and what I already know, and say why in "why". Do not propose study sessions or
  times: my planner books those.
- "chunkMinutes" (optional, 25 to 90): how long each study sitting on that work should be. Longer (75-90) for deep,
  heavy work such as a project, proofs or a long report; shorter (25-50) for reading, drills or light review.
- "calendarEvents" only for fixed things with a stated time, such as an exam sitting.
- "taskUpdates" only when I say an estimate for existing work changed.
- Never add work that is "Already on my list" above; file new work the way that list files similar work.
- "category": exam = a sitting or its preparation; reading = chapters, pages, articles; exercise = problem sets, labs,
  drills; revision = going over earlier material; assignment = only graded hand-ins.
- Work that belongs to one unit of the course starts its title with that unit, word then number ("Chapter 3 Reading",
  "Chapter 3 Exercises 1-12"), so my planner shows it as parts of "Chapter 3". Split big readings into parts the same
  way ("Chapter 3 Reading: pages 1-20").

Material:
${material.trim() || '(paste a syllabus, an assignment list or a Canvas export here)'}`;
}
