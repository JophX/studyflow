/* RESEARCH WITH YOUR AI (Q73, 2026-10-03; the student: "the agent has to act very info-hungry ... it tries to fish for
   any kind of information ... it also quizzes the student based on how much they know and sets how much time they would
   need ... I asked the AI to make my plan and it basically completely hallucinated facts ... I definitely don't want that
   to happen again").

   One protocol for the student's AI, whatever the scope (the whole course, or one piece of work), in three steps:
     1. GATHER  it reads everything in the chat, lists each fact with the words it came from, and asks for every page it
                has not seen (the course page, the assessment page, each assignment's page, the re-submission and re-exam
                rules, pages the material only points to) until each fact has a quote or the student says "I don't know".
                Deadlines come in chains (a deadline, a re-submission, a final one; an exam, its registration, its
                re-exams): it finds every link.
     2. LEVEL   it lists what each piece of work needs the student to know, separates what the course itself teaches
                (part of the work: a course does not set work its own material does not prepare for) from what it
                assumes from before, asks a few short questions (how sure, and a one-minute task), and says its verdict
                per skill so the student can correct it. Hours follow, each with its reason; what the student lacks
                becomes a "Learn: ..." part before the work that needs it.
     3. ANSWER  one JSON object, checked by the app: every date quoted (a quote without the date's day, or naming another
                weekday, is refused), every chance listed, every estimate with its reason, everything it could not find
                in "unknowns". It checks itself against these rules first.

   No prompt makes an AI always right. This one makes it ask instead of invent, and makes every claim checkable: the
   server does not use a date without the words for it, keeps the student's own, Canvas's and the timetable's dates over
   the AI's, and the preview says where they differ and what else it set aside.
   ONE SHAPE (Q98, 2026-10-08): every answer says items in the one item shape (passportUpdate.ts ITEM_SHAPE_GUIDE: kinds,
   optional work, descriptions, links, sessions, steps with their own dates, "after", "opens"), a new course and one piece
   of work included (one piece of work is always an update of it, never a separate breakdown shape). Pure: no React. */

import type { PNode } from './passportView';
import { updatePrompt, ITEM_SHAPE_GUIDE, ITEM_SHAPE_EXAMPLE } from './passportUpdate';

export type ResearchScope = { kind: 'course' } | { kind: 'item'; nodeId: string; name: string; itemKind: string; due?: string | null };

const fmtNow = (ms: number) => {
  const d = new Date(ms);
  const p = (x: number) => (x < 10 ? '0' : '') + x;
  return `${d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** The protocol: what to research and how, before the answer's own shape (which the caller appends). */
export function researchProtocol(o: { scope: ResearchScope; courseLabel: string; nowMs: number }): string {
  const item = o.scope.kind === 'item' ? o.scope : null;
  const what = item ? `"${item.name}" in my course ${o.courseLabel}` : `my course ${o.courseLabel}`;
  const ask = item
    ? [
      '   - its full instructions (the assignment or lab page, the exam description), and every file it links to;',
      '   - its deadline, and every later one: re-submission (komplettering), completion, late submission; for an exam its',
      '     registration deadline, the sitting, and every re-exam;',
      '   - every step with its own date or time: something due before (a survey, a draft, a sign-up), a session tied to it',
      '     (a seminar, workshop, lab session, presentation slot, supervision) with its time and room, something after (a peer',
      '     review, a reflection);',
      '   - every link it needs (videos to watch, readings, forms, the hand-in page), copied exactly;',
      '   - how it is graded (criteria, points, pass level), whether it is group work, what exactly I hand in, what is optional;',
      '   - which lectures, chapters or earlier labs it builds on.',
    ]
    : [
      '   - the course page and the examination / assessment page (what must be passed, and how; what is optional or bonus);',
      '   - every assignment, lab, quiz, seminar, workshop and project page; the schedule; the course literature;',
      '   - every deadline and every later one: re-submission (komplettering), completion, late submission; for each exam',
      '     its registration deadline, the sitting, and every re-exam;',
      '   - every step with its own date or time inside a piece of work (a survey before a workshop, a draft, a peer review',
      '     after the hand-in) and every session tied to one (seminars, workshops, lab sessions, presentation slots);',
      '   - every link the work needs (videos, readings, forms, hand-in pages), copied exactly;',
      '   - how each part is graded, whether it is group work, how many chances each part has.',
    ];
  return [
    `YOUR JOB: research ${what} for my study planner. My whole plan rests on what you give me: a wrong date or an`,
    'invented requirement costs me far more than a question. Ask as many questions as you need.',
    '',
    'THE RULES (they matter more than anything else here)',
    '1. Never invent. Every date, time, chance, number, requirement and rule must be copied word for word from the course',
    '   material in this chat, or from what I tell you. If you cannot quote it, it is unknown: say so, and put it in "unknowns".',
    `2. Today is ${fmtNow(o.nowMs)}. A deadline that has passed stays in; ask me what happened.`,
    '3. If the material contradicts itself or me, ask. Never fill a gap with what courses "usually" do.',
    '4. My own word wins: if I tell you a date (the teacher said so, a document says so), use mine and quote me.',
    '',
    'STEP 1 - GATHER. Be hungry for information.',
    'a) Read everything I have pasted in this chat. List each fact you found and the exact words it came from.',
    'b) Then ask me, in ONE numbered list, for everything the plan needs that you have not seen:',
    ...ask,
    'c) A page that points to another page ("see the lab instructions", "details on Canvas", a link) means: ask me to',
    '   paste that page too.',
    'd) Deadlines come in chains. Find every link of every chain, each with its date AND time.',
    'e) Wait for my answers. Repeat a) to d) until every fact the plan needs has a quote, or I say "I don\'t know".',
    '',
    'STEP 2 - MY LEVEL. What I already know decides how long the work takes.',
    'a) For each piece of work, list what it needs me to know or be able to do ("Python: functions, recursion",',
    '   "training a neural network").',
    'b) A course teaches what its work needs: an assignment is meant to be doable with the course\'s own lectures and',
    '   material plus what earlier courses in the programme teach. Split each need into "the course teaches it" (it is part',
    '   of the work) and "assumed from before".',
    'c) Ask me 3 to 8 short questions to find my level: how sure I am of each important skill (not at all / a bit / sure),',
    '   and one or two tiny tasks I can answer in a minute ("what does this 4-line function return?").',
    'd) Tell me your verdict, one line per skill (knows it / rusty / new to me), and let me correct it.',
    'e) Hours follow from that: what I know goes quickly; what I lack becomes a part named "Learn: ..." before the work',
    '   that needs it. Every hours number gets a "why" in a few words.',
    '',
    'STEP 3 - ANSWER with ONE JSON object and nothing else, in the shape below. Before you send it, check it yourself:',
    '- every date has its words ("dueFrom", "sessionFrom", "dateFrom") copied from its source, with that day\'s number in',
    '  them (and the right weekday, if the words name one);',
    '- every chance of every item is there, in time order; every step with its own date is a part with its own "due";',
    '- every session (a seminar, workshop, lab session, presentation slot) has its start, end and room;',
    '- every link is copied exactly, on the part it belongs to; what is optional says "required": false;',
    '- every hours number has its "why";',
    '- anything you are not sure of is in "unknowns", not in the answer.',
    '',
  ].join('\n');
}

const LEVEL_WORDS: Record<string, string> = { knows: 'knows it', rusty: 'rusty', new: 'new to me' };

/** What the student's AI found out about their level before, so it checks rather than asks from scratch. */
function levelLines(root: PNode | null): string[] {
  const notes = (root && root.levelNotes) || [];
  if (!notes.length) return [];
  return [
    'WHAT YOU FOUND OUT ABOUT MY LEVEL BEFORE (check it in step 2, do not start over; I may have learnt more since):',
    ...notes.map((n) => `- ${n.skill}: ${n.verdict ? LEVEL_WORDS[n.verdict] || n.verdict : 'not judged'}${n.evidence ? ` (${n.evidence})` : ''}`),
    '',
  ];
}

/** The answer's shape for a course with no plan yet: every requirement in the one item shape, sized to me. */
function ingestShape(courseId: string): string {
  return [
    'THE ANSWER, for a course with no plan yet:',
    `{"type":"passport_ingest","courseId":"${courseId}","hp":7.5,"requirements":[ <every requirement: one item each> ],`,
    ' "level":[{"skill":"Python","verdict":"knows it|rusty|new to me","evidence":"answered the list question right"}],',
    ' "unknowns":[{"item":"Final exam","question":"When is the re-exam?"}]}',
    '"requirements": everything the course requires to pass it, and its optional work, one item per separately graded or',
    'dated piece of work, named as the course names it, each with its parts sized to me (what I must learn first is a part',
    'named "Learn: ..." with "learn": true). hp only when the material states the course\'s credits. "level": your verdict per',
    'skill from step 2. "unknowns": everything still missing.',
    '',
    ITEM_SHAPE_GUIDE,
    '',
    ITEM_SHAPE_EXAMPLE,
  ].join('\n');
}

/** What a research answer adds to an update (the whole course with a plan, or one piece of work). */
const UPDATE_EXTRAS = [
  '',
  'ALSO (research): a part I must learn first is named "Learn: ..." with "learn": true. Beside "tree":',
  '"level":[{"skill":"...","verdict":"knows it|rusty|new to me","evidence":"..."}] and "unknowns":[{"item":"...","question":"..."}].',
].join('\n');

/**
 * The whole text the student copies into their AI: the app's header line, the protocol, what the app knows (their
 * level, the plan as it is) and the shape of the answer for this scope.
 */
export function researchPrompt(o: { scope: ResearchScope; courseLabel: string; courseId: string; nowMs: number; root: PNode | null; header: string }): string {
  const head = [o.header, '', researchProtocol({ scope: o.scope, courseLabel: o.courseLabel, nowMs: o.nowMs }), ...levelLines(o.root)].join('\n');
  if (o.scope.kind === 'course') {
    if (!o.root || !o.root.children || !o.root.children.length) return head + ingestShape(o.courseId);
    return head + 'MY PLAN AS THE APP HAS IT NOW, and the shape of your answer:\n\n'
      + updatePrompt({ node: o.root, courseLabel: o.courseLabel, nowMs: o.nowMs, courseId: o.courseId }) + UPDATE_EXTRAS;
  }
  const sc = o.scope;
  const find = (n: PNode): PNode | null => (n.id === sc.nodeId ? n : n.children.reduce<PNode | null>((a, c) => a || find(c), null));
  const node = o.root ? find(o.root) : null;
  // one piece of work is always an update of it (Q98), with or without parts yet: the same shape as everything else
  if (node) {
    return head + (sc.due ? '' : 'The app does not know its deadline yet.\n')
      + 'THIS PIECE OF WORK AS THE APP HAS IT NOW, and the shape of your answer:\n\n'
      + updatePrompt({ node, courseLabel: o.courseLabel, nowMs: o.nowMs, courseId: o.courseId }) + UPDATE_EXTRAS;
  }
  return head + 'The app does not have this piece of work yet: research the whole course first.\n';
}
