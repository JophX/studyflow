/* "Update with AI": the ONE way an AI changes a passport, from anywhere (the passport, one item in it, a task in Work,
   Focus). Pure, so a probe can bundle it against the real backend.

   The student gives their AI the item as it is now (updateSnapshotOf, the same shape the server's updateSnapshot
   makes: a probe pins them equal) and says what happened or what is wrong: "I finished chapter 1 and exercises
   1.1-1.6", "the AI Examination is a seminar", "split chapter 3 into its topics", "represent the exercises per
   chapter instead". The AI answers with the SAME tree, corrected, as a passport_update; the server
   (passport_model.js applyUpdate) diffs it, the screen shows the diff in words, and nothing changes until the
   student applies it (one change in the history, one Undo). Progress is part of the state: a part finished is
   `done: true` in the answer, so reporting and restructuring are the same act. */

import type { PNode } from './passportView';

export interface SnapNode {
  id: string;
  name: string;
  kind: string;
  hours?: number;
  hoursFrom?: string;
  done?: boolean;
  required?: boolean;
  /** Q111: a moment the course says you must attend, and what makes it up if missed */
  mandatory?: boolean;
  substitute?: string;
  /** Q112: what was said about what it does, its rank, its check words, a requirement's own word */
  act?: string;
  need?: string;
  check?: string;
  noun?: string;
  /** Q114: a count rule over its parts ("attend at least 8 of 10") */
  pass?: { atLeast: number };
  /** Q95: what it is, its pages, when it happens, when it can start, what it comes after (ids), when to sign up */
  description?: string;
  /** S02: an opaque tie to another app's module, at most 64 characters */
  ref?: string;
  /** S03: the study app manages this item's progress; a leaf's fraction done (0-1) */
  progressBy?: 'harness';
  fraction?: number;
  links?: { label: string; url: string }[];
  due?: string;
  dueFrom?: string;
  session?: { start: string; end: string; where?: string };
  sessionFrom?: string;
  opens?: string;
  opensFrom?: string;
  after?: string[];
  registerBy?: string;
  registerByFrom?: string;
  attempt?: { n: number; state: string; steps: string[] };
  /** every chance: how many there are and when each is; only `date`/`dateFrom` of an open one may be changed */
  attempts?: { n: number; state: string; date?: string; dateFrom?: string; mark?: string }[];
  /** Q73: the reason for its hours, a part to learn first, and the later chances (re-submission, re-exam) the page named */
  why?: string;
  learn?: boolean;
  laterChances?: { label: string; date: string; dateFrom: string }[];
  children?: SnapNode[];
}

const p2 = (x: number) => (x < 10 ? '0' : '') + x;
/** A moment as the snapshot gives it: "YYYY-MM-DD HH:MM" (passport_model.js _ppFmtMinute). */
const minute = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };

/** The item as the AI is given it. Mirrors passport_model.js updateSnapshot field for field (probe_q95 pins them equal). */
export function updateSnapshotOf(node: PNode): SnapNode {
  const o: SnapNode = { id: node.id, name: node.name, kind: node.kind };
  const leaf = !node.children || node.children.length === 0;
  if (leaf) {
    if (node.estimate && typeof node.estimate.hours === 'number') {
      o.hours = Math.round(node.estimate.hours * 10) / 10;
      o.hoursFrom = node.estimate.source === 'coarse' || node.estimate.source === 'hpNominal' ? 'placeholder' : node.estimate.source;
    }
    if (!node.attempts) o.done = node.state === 'done';
  }
  if (node.required === false) o.required = false;
  if (node.mandatory === true || node.mandatory === false) o.mandatory = node.mandatory;
  if (node.substitute) o.substitute = node.substitute;
  if (node.act) o.act = node.act;
  if (node.need) o.need = node.need;
  if (node.check) o.check = node.check;
  if (node.noun) o.noun = node.noun;
  if (node.pass && Number(node.pass.atLeast) >= 1) o.pass = { atLeast: Math.floor(Number(node.pass.atLeast)) };
  // Q95: what it is and where its pages are
  if (node.description) o.description = node.description;
  if (node.ref) o.ref = node.ref;
  if (node.progressBy === 'harness') o.progressBy = 'harness';
  if (typeof node.fraction === 'number' && leaf) o.fraction = node.fraction;
  if (node.links && node.links.length) o.links = node.links.map((l) => ({ label: l.label, url: l.url }));
  const a = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  const due = a ? a.date : (node.dueBySource && node.dueBySource !== 'implied' ? node.dueBy : null);
  if (due) {
    o.due = minute(due);
    o.dueFrom = (a ? a.dateSource : node.dueBySource) || 'known';
  }
  // Q95: when it happens, when it can start, what it comes after
  if (node.session && node.session.startMs) {
    o.session = { start: minute(node.session.startMs), end: minute(node.session.endMs) };
    if (node.session.where) o.session.where = node.session.where;
    o.sessionFrom = node.session.source === 'user' ? 'user' : (node.session.from || 'known');
  }
  if (node.opensAt) { o.opens = minute(node.opensAt); o.opensFrom = node.opensFrom || 'known'; }
  if (node.afterIds && node.afterIds.length) o.after = node.afterIds.slice();
  if (a && a.checkpointDue && a.checkpointDue.registered) { o.registerBy = minute(a.checkpointDue.registered); o.registerByFrom = 'known'; }
  if (a) o.attempt = { n: a.n, state: a.state, steps: Object.keys(a.checkpoints || {}).filter((k) => a.checkpoints[k] != null) };
  if (node.attempts && node.attempts.length) {
    o.attempts = node.attempts.map((x) => {
      const r: { n: number; state: string; date?: string; dateFrom?: string; mark?: string } = { n: x.n, state: x.state };
      if (x.date) { r.date = minute(x.date); r.dateFrom = x.dateSource || 'known'; }
      if (x.mark) r.mark = x.mark;
      return r;
    });
  }
  // Q73: the reason for its hours, a part to learn first, and the later chances the page named (as the server's)
  if (leaf && node.estimate && typeof node.estimate.why === 'string' && node.estimate.why) o.why = node.estimate.why;
  if (node.learn === true) o.learn = true;
  const lcs = (node.laterSittings || []).filter((x) => x && /^page:/.test(String(x.uid || '')));
  if (lcs.length) o.laterChances = lcs.map((x) => ({ label: String(x.title || ''), date: minute(x.dateMs), dateFrom: x.dateText || x.source || 'known' }));
  if (node.children && node.children.length) o.children = node.children.map(updateSnapshotOf);
  return o;
}

const fmtNow = (ms: number) => {
  const d = new Date(ms);
  return `${d.toDateString()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
};

/* THE ONE ITEM SHAPE, AS THE AI IS TOLD IT (Q98, 2026-10-08, the student: "i dont want to think of every situation or things
   we want to import from ai ... pls think of all these situations and make them clear to the ai"). Every answer (a new
   course's requirements, the whole course, one item, a study session's ticks) says items in this one shape, which the
   server reads with one function (passport_model.js _ppNormSpec). Each field says what it is FOR, so the AI can place a
   situation nobody listed: a survey due before a workshop, a peer review after the hand-in, a video to watch, a bonus
   task, a supervision meeting. What the server cannot place is set aside and said, never a reason to refuse the answer. */
export const ITEM_SHAPE_GUIDE = [
  'WHAT AN ITEM CAN SAY. Every item (the course\'s requirements and their parts, at any depth) is one JSON object in this',
  'shape. Only "name" is needed; leave out what you do not know, and ask me (or put it in "unknowns").',
  '- "id": keep it for an item that is already there, even renamed or moved. A new item has none. An item you leave out',
  '  of a "tree" is DELETED, so include everything that should remain.',
  '- "name": what it is, as the course names it, so I know when it is done ("Read chapter 4", "Pre-workshop survey").',
  '- "kind": what it is. Handed in or done for a result: assignment, project, lab, quiz, home_exam, peer_review, presentation.',
  '  Sat at a fixed time: exam. Attended: seminar, workshop, meeting (supervision, group meeting), attendance. Work to do:',
  '  reading, video, exercise, part. Change it when an item is really something else.',
  '- "required": false for anything optional (bonus work, recommended reading, voluntary exercises): it stays on my checklist',
  '  but is not planned and does not count towards passing. Leave it out for what is mandatory.',
  '- "act": what the step IS, one of do, attend, confirm, result. do = work with hours (read, write, implement, study);',
  '  attend = be somewhere at a time (a seminar, workshop, lab session, rehearsal, the exam itself) with its "session";',
  '  confirm = a check-off by a date with little or no work (sign up, declare and post your choice, hand in, register a',
  '  group, pay) with its "due"; result = an outcome I record (passed, failed). Any requirement is these four, in the',
  '  order they happen: an exam, an assignment, mandatory seminars, a dance course alike.',
  '- "need": its rank, required, expected or optional. required = passing needs it (what the course says is',
  '  mandatory, the hand-in, the sitting); expected = I really should, it is how the work is meant to be done (a kick-off',
  '  where I choose my topic, the course\'s workshops); optional = extra (bonus, recommended reading). Leave it out and',
  '  the app decides from the rest.',
  '- "check": the words that tick it, when they are not just "Done" ("Signed up", "Declared and posted", "Handed in").',
  '- "noun": what a requirement is called when it is not an exam, assignment, project, lab, quiz or seminar ("Dance",',
  '  "Field trip", "Portfolio").',
  '- "pass": {"atLeast": N} on an item or group passed by SOME of its parts ("attend at least 8 of the 10 seminars",',
  '  "solve 4 of 6 problems"): list all of them, say how many are needed.',
  '- "description": what to do, how it is graded, what to hand in and where, group or individual: a few sentences from the',
  '  material (at most 700 characters). Its FIRST sentence says what I do, plainly ("Read the two articles and implement',
  '  three hash tables"): my list shows that line without opening anything.',
  '- "links": [{"label":"...","url":"https://..."}]: every page it needs: the assignment page, a video to watch, a reading, a',
  '  form or survey, the hand-in page, a meeting link. Copy each address exactly from the material; never make one up. At',
  '  most 8 per item: put links on the part they belong to. The item\'s own page (the assignment\'s home page) goes on the',
  '  item; each reading, video or form is a part of its own carrying its own link, labelled with what it is ("Article:',
  '  Cache-conscious hash tables"), so my list is where I open them. Keep every link the item already has.',
  '  They show in my app and on my calendar.',
  '- "hours": the study time it needs, for an item without parts, with "hoursFrom":"ai" (or "user" if I told you the number)',
  '  and "why" in a few words. An item with parts gets its hours from them. Time in a session is not study time.',
  '- "due" + "dueFrom": when it must be done ("YYYY-MM-DD HH:MM") and the exact words that say so, with that day\'s number',
  '  in them (and its weekday, if they name one). A date without such words is not used.',
  '- "session": {"start":"YYYY-MM-DD HH:MM","end":"YYYY-MM-DD HH:MM","where":"room, or online"} + "sessionFrom": the words.',
  '  For anything that happens at a fixed time: a seminar, workshop, lab session, presentation slot, supervision meeting, an',
  '  exam\'s sitting. It goes on my calendar as its own event and the planner keeps that time free. One session per item;',
  '  repeated sessions are items of their own.',
  '- "opens" + "opensFrom": the earliest it can be done (published later, a quiz that opens on a date).',
  '- "mandatory": true for a seminar, workshop, lab session or meeting the material says I MUST attend ("mandatory",',
  '  "obligatorisk", "compulsory", "[mandatory]" in the timetable); false when it says attendance is voluntary; leave it out',
  '  when it does not say. "substitute": what the course offers if I miss it, in its words ("a written substitute").',
  '- "after": ["<name of another item in the same requirement>"]: ONLY when it truly cannot start before that one ends (a',
  '  peer review needs the drafts handed in, a reflection needs the workshop). Not for the usual order of work: that is',
  '  the order you list the parts in.',
  '- "registerBy" + "registerByFrom": an exam\'s registration deadline.',
  '- "laterChances": [{"label":"Re-submission","date":"YYYY-MM-DD HH:MM","dateFrom":"<the exact words>"}]: the later',
  '  deadlines of the same item (re-submission, komplettering, re-exam). Never as extra "attempts".',
  '- "attempts" (in my app\'s JSON): every chance an exam or hand-in has, with its state and date. Return it as it is; set a',
  '  chance\'s "date" and "dateFrom" only when the material (or I) state it. Only chances that are not_started or in_progress',
  '  can change.',
  '- "done": true only for what I said I finished. "done": true on an item with parts ticks all its parts.',
  '- "children": its parts, in the order I do them, each in this same shape. Nest freely: an exam can hold chapters, a',
  '  chapter its pages, exercises and topics.',
  'THE ROUTE. An assignment is a route of stations: moments I attend (a "session") and hand-ins (their own "due"). List',
  'its parts in the order they happen, each moment and hand-in in its place, the work before each station before it: the',
  'app makes work with no date of its own due when the next station after it begins (read the articles before the kick-off',
  'seminar). A moment has no hours. The final hand-in is the item\'s own "due", not a part.',
  'STEPS AND ORDER. List parts in the order they are done. When part of the work has its own date before the item\'s (a survey',
  'due before a workshop, a draft before the final report) or after it (a peer review after the hand-in), make that step a',
  'part with its own "due" (or "session"), and put the work that must be finished by then INSIDE it as its parts. The app',
  'plans each dated step to be ready by its own date, and anything with "after" or "opens" not before then.',
  'NEVER: mark anything passed or failed, change "attempt" or the states and marks in "attempts" (results are mine to',
  'record); invent a date, a link or a requirement; change a date whose "dueFrom" is "timeedit", "canvas" or "user" (if the',
  'material says otherwise, keep ours and tell me in a sentence before the JSON).',
].join('\n');

/* One item with every kind of thing in it, from another course (dates whose weekdays are right, links that are not real). */
export const ITEM_SHAPE_EXAMPLE = [
  'EXAMPLE of one item, from another course (do not copy its values):',
  '{"name":"Assignment 4: Ethics of AI","kind":"assignment","due":"2031-05-20 13:00","dueFrom":"Reflection due Tuesday 20 May 13:00",',
  ' "description":"Prepare for and take part in the ethics workshop, then hand in a one-page reflection. Individual, pass or fail.",',
  ' "links":[{"label":"Assignment page","url":"https://canvas.example.edu/courses/1/assignments/4"}],',
  ' "laterChances":[{"label":"Re-submission","date":"2031-06-10 13:00","dateFrom":"Re-submission: Tuesday 10 June 13:00"}],',
  ' "children":[',
  '  {"name":"Before the workshop","due":"2031-05-12 23:59","dueFrom":"Answer the survey by Monday 12 May 23:59","children":[',
  '    {"name":"Watch: the seven requirements","kind":"video","hours":0.5,"why":"two 15-minute videos","links":[{"label":"Video","url":"https://video.example.edu/1"}]},',
  '    {"name":"Read: lecture 13 slides","kind":"reading","hours":1,"why":"30 slides, new to me","links":[{"label":"Slides","url":"https://canvas.example.edu/files/13"}]},',
  '    {"name":"Pre-workshop survey","hours":0.5,"why":"ten questions","links":[{"label":"Survey","url":"https://forms.example.edu/s1"}]}]},',
  '  {"name":"Ethics workshop","kind":"workshop","session":{"start":"2031-05-13 13:00","end":"2031-05-13 15:00","where":"Room A101"},',
  '   "sessionFrom":"Workshop Tuesday 13 May 13:00-15:00 in A101"},',
  '  {"name":"Write the reflection","hours":2,"why":"one page, you write quickly","after":["Ethics workshop"]},',
  '  {"name":"Further reading: the AI Act","kind":"reading","required":false,"hours":2,"why":"recommended, not graded"}]}',
].join('\n');

/** The prompt for the student's AI. `working` says it comes from a study session (Focus): progress first. */
export function updatePrompt(o: { node: PNode; courseLabel: string; nowMs: number; working?: boolean; courseId?: string }): string {
  const snap = updateSnapshotOf(o.node);
  const whole = o.node.kind === 'course';
  return [
    o.working
      ? `I am studying "${o.node.name}" in my course ${o.courseLabel}. Now is ${fmtNow(o.nowMs)}.`
      : `This is ${whole ? 'the plan to pass my course' : `"${o.node.name}" in my course`} ${o.courseLabel}, as my study app has it now (${fmtNow(o.nowMs)}).`,
    o.working
      ? 'From what we worked through in this conversation, update it: tick what I finished, and fix or break down anything that is wrong or too coarse.'
      : 'Help me make it accurate and complete. I will tell you what is wrong, what changed, or what I finished, or paste material (a course page, an assignment text, a book\'s contents).',
    '',
    'BEFORE YOU ANSWER WITH JSON: if anything important is unknown (a deadline, when a session is, how many chapters or exercises, what an item really is, whether it is optional), ASK ME first, in plain words. Do not fill gaps with guesses.',
    '',
    'The current state, as JSON:',
    JSON.stringify(snap, null, 1),
    '',
    'Answer with ONE JSON object and nothing else:',
    `{"type":"passport_update",${o.courseId ? `"courseId":"${o.courseId}",` : ''}"nodeId":"${snap.id}","tree":{ …the whole item, corrected, same shape as above… }}`,
    `"tree" is the WHOLE item, starting at "${snap.id}".`,
    '',
    ITEM_SHAPE_GUIDE,
    '',
    ITEM_SHAPE_EXAMPLE,
  ].join('\n');
}

export interface UpdateDiff {
  added: { id: string; name: string; path: string }[];
  removed: { id: string; name: string; progress: boolean }[];
  renamed: { id: string; from: string; to: string }[];
  moved: { id: string; name: string; from: string; to: string }[];
  changed: { id: string; name: string; what: string[] }[];
  count: number;
}

/** The diff in words, one line each, the removals of recorded progress marked. */
export function diffLines(d: UpdateDiff): { tone: 'add' | 'remove' | 'warn' | 'change'; text: string }[] {
  const out: { tone: 'add' | 'remove' | 'warn' | 'change'; text: string }[] = [];
  d.changed.forEach((c) => out.push({ tone: 'change', text: `${c.name}: ${c.what.join(', ')}` }));
  d.renamed.forEach((r) => out.push({ tone: 'change', text: `Renamed “${r.from}” → “${r.to}”` }));
  d.moved.forEach((m) => out.push({ tone: 'change', text: `Moved “${m.name}” from ${m.from} to ${m.to}` }));
  d.added.forEach((a) => out.push({ tone: 'add', text: `Added “${a.name}”${a.path ? ` under ${a.path}` : ''}` }));
  d.removed.forEach((r) => out.push({ tone: r.progress ? 'warn' : 'remove', text: `Removed “${r.name}”${r.progress ? ' (it has progress recorded)' : ''}` }));
  return out;
}

/* THE CONTEXT RECEIPT (design round 1, 2026-10-14: "I don't even know if we're giving enough information to the AI").
   What the prompt carries, counted from the SAME snapshot the prompt prints (updateSnapshotOf), so the receipt can
   never disagree with what is copied. Short lines the student reads before copying; nothing here is sent anywhere. */
export function promptReceipt(node: PNode): string[] {
  const snap = updateSnapshotOf(node);
  const kids = snap.children || [];
  let leaves = 0, ticked = 0, hours = 0, dated = 0, official = 0, sessions = 0, linked = 0;
  const walk = (n: SnapNode) => {
    const sub = n.children || [];
    if (!sub.length) {
      leaves++;
      if (n.done) ticked++;
      if (typeof n.hours === 'number') hours += n.hours;
    }
    if (n.due) { dated++; if (n.dueFrom && n.dueFrom !== 'user' && n.dueFrom !== 'known') official++; }
    if (n.session) sessions++;
    if (n.links && n.links.length) linked++;
    sub.forEach(walk);
  };
  walk(snap);
  const out: string[] = [];
  if (snap.kind === 'course') out.push(`${kids.length} requirement${kids.length === 1 ? '' : 's'}: ${kids.map((k) => k.name).slice(0, 4).join(', ')}${kids.length > 4 ? '…' : ''}`);
  else out.push(`“${snap.name}” with ${leaves} part${leaves === 1 ? '' : 's'}`);
  out.push(`${ticked} of ${leaves} part${leaves === 1 ? '' : 's'} ticked, ${Math.round(hours * 10) / 10} h estimated`);
  if (dated) out.push(`${dated} date${dated === 1 ? '' : 's'}${official ? `, ${official} from the timetable, Canvas or a page` : ''}`);
  if (sessions || linked) out.push([sessions ? `${sessions} fixed session${sessions === 1 ? '' : 's'}` : '', linked ? `${linked} item${linked === 1 ? '' : 's'} with links` : ''].filter(Boolean).join(', '));
  out.push('It asks your AI to ask you about anything unknown before it answers.');
  return out;
}
