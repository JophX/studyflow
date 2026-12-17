/* TRIAGE INBOX: the view-model behind TriageInboxModal (P7-1).
 *
 * The backend holds items the classifier was not sure about (triage.js): "what is this event?" for a calendar
 * item, and "this deadline disappeared from your calendar; drop the task?" for a task whose event vanished. Each
 * kind of question takes only its own answers, and the server refuses any other. This module turns the
 * `list_triage` reply into rows a screen can draw and a `resolve_triage` reply into the next list, with no React
 * and no transport in it, so a probe can drive it with the server's real replies.
 *
 * A row leaves the inbox only when the server says the item was resolved. An error or a busy reply keeps the row
 * and carries the server's own words, because a decision that did not land must not look as if it did. */

export interface TriageVerdict {
  kindId: string | null;
  kindConf?: string;
  flags?: string[];
  runnerUp?: { kindId: string; by?: string; via?: string } | null;
  isResit?: boolean;
}

export interface TriageItem {
  fingerprint: string;
  type?: string;
  title: string;
  course?: string | null;
  source?: string;
  startMs?: number | null;
  taskId?: string;
  /** Exam questions (X6): the exams the question is about. */
  options?: { taskId: string; title: string; course?: string | null; startMs?: number; endMs?: number }[];
  /** course_link (W1): the unknown code the question is about; its options are courses, best fit first. */
  code?: string;
  /** feed_kind: one real title of the group the question is about (the question's title has its number removed) */
  example?: string;
  status: string;
  verdict?: TriageVerdict;
  /** The classifier's reading TODAY (list_triage adds it): a rule added since the question was asked shows here. */
  verdictNow?: TriageVerdict;
  seenCount?: number;
  lastSeen?: string;
}

export interface EventTypeOption { id: string; name: string }

export type TriageDecision = 'accept' | 'reclassify' | 'ignore' | 'drop_task' | 'keep_task'
  // the exam plan's questions (X6): which exam (choose + choice, or all), and the result
  | 'choose' | 'all' | 'passed' | 'failed' | 'absent' | 'later';

export interface TriageAction {
  decision: TriageDecision;
  label: string;
  /** reclassify needs an event type picked first */
  needsKind: boolean;
  tone: 'primary' | 'default' | 'danger';
  /** For 'choose': the exam (task id) this button picks. */
  choice?: string;
}

export interface TriageRow {
  fingerprint: string;
  isDeadlineQuestion: boolean;
  title: string;
  course: string | null;
  question: string;
  /** the classifier's best guess in words, or null when it had none */
  guess: string | null;
  /** The event type id behind `guess`, sent with "Yes" so the answer is the kind the row showed. */
  guessKindId?: string | null;
  confidence: string | null;
  runnerUp: string | null;
  evidence: string[];
  seenLine: string | null;
  actions: TriageAction[];
}

const CONFIDENCE_WORDS: Record<string, string> = { high: 'fairly sure', medium: 'unsure', low: 'guessing' };

/* The classifier's flags (classifier.js classifyItem) in words; an unknown flag is shown with spaces for underscores. */
const FLAG_WORDS: Record<string, string> = {
  deadline_missing: 'its calendar event is gone',
  ambiguous_type: 'two event types matched the title',
  exam_mention_only: 'the title mentions an exam without saying it is one',
  resit_marker_only: 'the title has a resit marker and nothing else to go on',
  unclassified: 'no event type matched the title',
  feed_event: 'it is in your course timetable',
};

function typeName(kindId: string | null | undefined, types: EventTypeOption[]): string | null {
  if (!kindId) return null;
  const t = types.find((x) => x.id === kindId);
  return t ? t.name : kindId;
}

function article(word: string): string { return /^[aeiouåäö]/i.test(word) ? 'an' : 'a'; }

export function toTriageRows(reply: any, types: EventTypeOption[] = []): TriageRow[] {
  const items: TriageItem[] = (reply && Array.isArray(reply.items)) ? reply.items : [];
  return items
    .filter((it) => it && it.fingerprint && it.status === 'pending')
    .map((it) => {
      if (it.type && /^exam_/.test(it.type)) return examRow(it);
      if (it.type === 'course_link') return courseLinkRow(it);
      const stored = it.verdict || ({} as TriageVerdict);
      const now = it.verdictNow;
      // today's reading wins when it recognises the title (the stored one may predate a rule, e.g. "Papperstentamen")
      const v = now && now.kindId && (now.flags || []).indexOf('unclassified') < 0 ? now : stored;
      const deadline = it.type === 'deadline_missing';
      // an 'unclassified' verdict is the fallback type, not a guess worth confirming
      const guess = (v.flags || []).indexOf('unclassified') >= 0 ? null : typeName(v.kindId, types);
      const runner = v.runnerUp ? typeName(v.runnerUp.kindId, types) : null;
      /* B-26: an event from a course timetable that no type recognised. One question covers every numbered
         occurrence ("講義 1", "講義 2", ...), so the row names a real one, and the answer is remembered for all of them. */
      const feedKind = it.type === 'feed_kind';
      const evidence = (v.flags || []).map((f) => FLAG_WORDS[f] || f.replace(/_/g, ' '))
        .concat(feedKind && it.example && it.example !== it.title ? [`for example “${it.example}”`] : []);
      const actions: TriageAction[] = deadline
        ? [
            { decision: 'keep_task', label: 'Keep the task', needsKind: false, tone: 'primary' },
            { decision: 'drop_task', label: 'Drop the task', needsKind: false, tone: 'danger' },
          ]
        : [
            ...(guess ? [{ decision: 'accept' as TriageDecision, label: `Yes, it is ${guess}`, needsKind: false, tone: 'primary' as const }] : []),
            { decision: 'reclassify', label: 'It is something else', needsKind: true, tone: 'default' },
            { decision: 'ignore', label: 'Ignore it', needsKind: false, tone: 'default' },
          ];
      return {
        fingerprint: it.fingerprint,
        isDeadlineQuestion: deadline,
        title: it.title,
        course: it.course || null,
        question: deadline
          ? 'This deadline disappeared from your calendar. Drop the task, or keep it?'
          : feedKind
            ? (guess
              ? `This event in your timetable reads as ${article(guess)} ${guess.toLowerCase()} now. Is it? Your answer covers every event with this title.`
              : 'This event in your timetable matched no event type. What kind of event is it? Your answer covers every event with this title.')
            : (guess ? `Is this ${article(guess)} ${guess.toLowerCase()}?` : 'What kind of event is this?'),
        guess: deadline ? null : guess,
        guessKindId: deadline || !guess ? null : v.kindId || null,
        confidence: deadline ? null : (v.kindConf ? (CONFIDENCE_WORDS[v.kindConf] || v.kindConf) : null),
        runnerUp: deadline ? null : runner,
        evidence,
        seenLine: it.seenCount && it.seenCount > 1 ? `Seen ${it.seenCount} times` : null,
        actions,
      };
    });
}

export function pendingCount(reply: any): number {
  if (reply && reply.counts && typeof reply.counts.pending === 'number') return reply.counts.pending;
  return toTriageRows(reply).length;
}

/** The `resolve_triage` params for a decision, or an error when the decision is incomplete. */
export function resolveParams(row: TriageRow, decision: TriageDecision, kindId?: string, choice?: string):
  { ok: true; params: { fingerprint: string; decision: TriageDecision; kindId?: string; choice?: string } } | { ok: false; message: string } {
  const action = row.actions.find((a) => a.decision === decision && (choice === undefined || a.choice === choice));
  if (action && action.choice) return { ok: true, params: { fingerprint: row.fingerprint, decision, choice: action.choice } };
  if (!action) return { ok: false, message: 'That answer does not apply to this question.' };
  if (action.needsKind && !kindId) return { ok: false, message: 'Pick the event type first.' };
  // "Yes, it is X" answers with the kind the row showed (it may be today's reading, not the stored one)
  const kind = kindId || (decision === 'accept' ? row.guessKindId || undefined : undefined);
  return { ok: true, params: { fingerprint: row.fingerprint, decision, ...(kind ? { kindId: kind } : {}) } };
}

const RESOLVED = new Set(['accepted', 'reclassified', 'ignored', 'dropped', 'kept', 'chosen', 'answered', 'snoozed']);

/* ── The exam plan's questions (X6, D-20) ─────────────────────────────────────────────────────────────────────
   exam_pick: a course has two or more exams on the calendar, which is yours? (one button per exam, or "all")
   exam_clash: two courses' exams at the same time, which will you sit? (the other's study moves to its resit)
   exam_result: did you pass? (failed / didn't sit plan the resit; passed plans none; ask later = in 7 days) */
function when(o: { startMs?: number; endMs?: number }): string {
  if (!o.startMs) return '';
  const s = new Date(o.startMs);
  const day = s.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return o.endMs && o.endMs > o.startMs ? `${day} ${hm(s)}–${hm(new Date(o.endMs))}` : `${day} ${hm(s)}`;
}

function examRow(it: TriageItem): TriageRow {
  const opts = it.options || [];
  const base = { fingerprint: it.fingerprint, isDeadlineQuestion: false, title: it.title, course: it.course || null,
    guess: null, guessKindId: null, confidence: null, runnerUp: null, seenLine: null };
  if (it.type === 'exam_result') {
    return { ...base, question: `${opts[0] ? when(opts[0]) + '. ' : ''}Failed or didn't sit: study for the resit is planned. Passed: none is.`,
      evidence: [], actions: [
        { decision: 'passed', label: 'Passed', needsKind: false, tone: 'primary' },
        { decision: 'failed', label: 'Failed', needsKind: false, tone: 'default' },
        { decision: 'absent', label: "Didn't sit it", needsKind: false, tone: 'default' },
        { decision: 'later', label: 'Ask me later', needsKind: false, tone: 'default' },
      ] };
  }
  const clash = it.type === 'exam_clash';
  return { ...base,
    question: clash
      ? 'These exams are at the same time, so you can sit only one. Which will you sit? The other moves to its re-exam: what is left of it is planned now, and gets the re-exam’s date when it is known.'
      : 'This course lists more than one exam on your calendar (several sittings, or one for another group). Which is the one you sit? The others get no study time.',
    evidence: opts.map((o) => `${o.course ? o.course + ': ' : ''}${o.title}, ${when(o)}`),
    actions: [
      ...opts.map((o) => ({ decision: 'choose' as TriageDecision, choice: o.taskId, needsKind: false, tone: 'default' as const,
        label: clash ? `I'll sit ${o.course || o.title}` : `${o.title} (${when(o)})` })),
      ...(clash ? [] : [{ decision: 'all' as TriageDecision, label: 'All of them', needsKind: false, tone: 'default' as const }]),
    ] };
}

/* ── "Which course is 5DV243?" (W1, work_graph.js) ─────────────────────────────────────────────────────────────
   Work filed under a code that is no course yet, matching some course's passport items. One button per course (best
   fit first; the answer links the code, its tasks join that course and nothing is doubled), or "None of them". */
interface CourseLinkOption { course: string; items?: number; fit?: number; examples?: string[] }
function courseLinkRow(it: TriageItem): TriageRow {
  const opts = ((it.options || []) as unknown as CourseLinkOption[]).filter((o) => o && o.course);
  const code = it.code || it.title;
  return { fingerprint: it.fingerprint, isDeadlineQuestion: false, title: it.title, course: null,
    guess: null, guessKindId: null, confidence: null, runnerUp: null, seenLine: null,
    question: `Some work in your calendar is filed under ${code}, which is not one of your courses. It matches items in a course passport. Which course is ${code}? Its work then joins that course, once, instead of being planned twice.`,
    evidence: opts.flatMap((o) => (o.examples || []).slice(0, 2).map((e) => `${o.course}: ${e}`)),
    actions: [
      ...opts.map((o, i) => ({ decision: 'choose' as TriageDecision, choice: o.course, needsKind: false,
        tone: (i === 0 ? 'primary' : 'default') as 'primary' | 'default', label: `It is ${o.course}` })),
      { decision: 'ignore' as TriageDecision, label: 'None of them', needsKind: false, tone: 'default' as const },
    ] };
}

/** The rows after a `resolve_triage` reply: the row goes only when the server resolved it. */
export function applyResolution(rows: TriageRow[], fingerprint: string, reply: any):
  { rows: TriageRow[]; ok: boolean; message: string } {
  const status = reply && reply.item && reply.item.status;
  if (reply && reply.status === 'success' && RESOLVED.has(status)) {
    return { rows: rows.filter((r) => r.fingerprint !== fingerprint), ok: true, message: '' };
  }
  const msg = (reply && (reply.message || reply.error)) || 'The server did not record that answer.';
  return { rows, ok: false, message: String(msg) };
}

export function eventTypeOptions(reply: any): EventTypeOption[] {
  const list = (reply && Array.isArray(reply.eventTypes)) ? reply.eventTypes : [];
  return list.filter((t: any) => t && t.id).map((t: any) => ({ id: String(t.id), name: String(t.name || t.id) }));
}
