import React from 'react';
import type { TaskItem } from '../../types';
import { Button } from '../kit/Button';

export type ExamAnswer = 'mine' | 'not_mine' | 'defer' | 'passed' | 'failed' | 'absent' | 'reopen';

/* The exam plan's answers on the exam itself (X6/X7), in plain words (Q18, 2026-09-29: "I don't get it, 'it is mine',
   'not mine' ... what is this"). Before the sitting: is this the exam you sit (a course can list several sittings or
   groups), or do you take the re-exam instead. Moving to the re-exam keeps what you have ticked; what is left is planned
   now, and gets the re-exam's date when it is known. After the sitting: how it went. The server records the passport step
   too when the exam is linked to one (one resit mechanism). */
export const ExamAnswers: React.FC<{ t: TaskItem; nowMs: number; onAnswer: (taskId: string, a: ExamAnswer) => void; onNotExam?: () => void }> = ({ t, nowMs, onAnswer, onNotExam }) => {
  const dueMs = new Date(t.dueDate).getTime();
  const future = isFinite(dueMs) && dueMs > nowMs;
  const deferred = t.examRole === 'deferred';
  if (deferred) {
    return (
      <div className="grid gap-1.5 text-caption" id={`exam-answer-${t.id}`} data-exam-state="reexam">
        {t.examNote && <p className="text-muted" data-exam-note>{t.examNote}</p>}
        <p className="text-ink"><span className="font-semibold">You are taking the re-exam.</span>{' '}
          <span className="text-muted">What you have ticked stays; what is left is planned{t.dueAssumed ? ' now, and gets its date when the re-exam is known' : ''}.</span></p>
        <div><Button size="sm" variant="quiet" onClick={() => onAnswer(t.id, 'reopen')}>Sit this one after all</Button></div>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5 text-caption" id={`exam-answer-${t.id}`}>
      {future ? (
        <>
          {/* no question: the planner decides from the calendar; these are corrections, one tap each (2026-09-30) */}
          {t.examNote && <p className="text-muted" data-exam-note>{t.examNote}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="quiet" title="What you have ticked stays; the rest is planned for the re-exam" onClick={() => onAnswer(t.id, 'defer')}>Take the re-exam instead</Button>
            {onNotExam && <Button size="sm" variant="quiet" data-not-exam onClick={onNotExam}>Not an exam</Button>}
          </div>
        </>
      ) : (
        <>
          <span className="text-muted">How did it go?</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" onClick={() => onAnswer(t.id, 'passed')}>Passed</Button>
            <Button size="sm" onClick={() => onAnswer(t.id, 'failed')}>Failed</Button>
            <Button size="sm" onClick={() => onAnswer(t.id, 'absent')}>Didn't sit it</Button>
          </div>
        </>
      )}
    </div>
  );
};

/* Why the exam plan closed an exam, in words. */
export const EXAM_REASON_WORDS: Record<string, string> = {
  not_mine: 'not your exam',
  not_an_exam: 'not an exam',
  deferred: 'you sit another exam then; the re-exam is planned',
  passed: 'passed',
  failed: 'not passed; the re-exam is planned',
  absent: 'not sat; the re-exam is planned',
  passed_already: 'passed earlier',
  not_needed: 'not needed',
  merged: 'the same exam as another entry (merged)',
  removed_from_passport: 'removed from its passport',
};
