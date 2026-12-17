import React, { useEffect, useState } from 'react';
import { callServer } from '../../services/backendBridge';
import { harnessCatchUpUrl, readHarnessBase } from '../../services/harnessLink';
import { courseOf } from '../../services/todayModel';
import { courseName } from '../kit/Tags';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Sheet';
import { Hourglass } from 'lucide-react';
import type { Course } from '../../types';

/* CATCH UP (Focus, 2026-11-05; rule 31: not "missed lectures", anything scheduled for learning that was missed or
   skipped). Lectures, seminars, labs, exercise sessions, your own skipped study blocks, readings and overdue work, in
   every course, what is needed soonest first (catch_up_list, harness_sync.js). It reads the calendar and the records,
   so it is the same on a free day with no study blocks. A row: how long (20, 45, 90 or any number), then it opens the
   study app on exactly that item (harnessCatchUpUrl); "Not needed" takes it off. A compulsory session says its real
   next step (book a resit) instead of a study button, because studying does not replace it. */
export interface CatchUpRow {
  id: string; kind: string; course: string; title: string; startMs: number; endMs: number;
  next?: { id: string; title: string; ms: number } | null; neededBy?: string; beforeNext: boolean;
  debtKey?: string | null; booked?: boolean; owedMin: number | null; mandatory?: boolean; studyable?: boolean; nextStep?: string | null;
}

const PICKS = [20, 45, 90];
const KIND_WORDS: Record<string, string> = { lecture: 'Lecture', seminar: 'Seminar', lab: 'Lab', exercise: 'Exercise session', block: 'Study block', reading: 'Reading', work: 'Work', other: 'Other' };
const day = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function useCatchUp(active: boolean): { rows: CatchUpRow[] | null; failed: boolean; remove: (id: string) => void; reload: () => void } {
  const [rows, setRows] = useState<CatchUpRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    setFailed(false);
    callServer('catch_up_list', {}).then((r: any) => { if (live) setRows(Array.isArray(r && r.items) ? r.items : []); }).catch(() => { if (live) { setRows([]); setFailed(true); } });
    return () => { live = false; };
  }, [active, tick]);
  return { rows, failed, remove: (id) => setRows((cur) => (cur ? cur.filter((x) => x.id !== id) : cur)), reload: () => setTick((t) => t + 1) };
}

/* Put it in the calendar (or take it back), remove it, or log that you went over it yourself. App.tsx supplies these (undo,
   re-plan); Focus's own list has none, so the row talks to the server itself and the list is read again. */
export interface CatchUpActions {
  onBook?: (key: string, booked: boolean) => Promise<void> | void;
  onDismiss?: (key: string) => Promise<void> | void;
  onLog?: (course: string, minutes: number) => Promise<void> | void;
  onChanged?: () => void;
}

export const CatchUp: React.FC<{ rows: CatchUpRow[] | null; courses: Course[]; onSeen: (id: string) => void; failed?: boolean } & CatchUpActions> = ({ rows, courses, onSeen, failed, onBook, onDismiss, onLog, onChanged }) => {
  const [mins, setMins] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (id: string, fn: () => Promise<unknown> | unknown) => { setBusy(id); try { await fn(); onChanged && onChanged(); } catch { /* the list is read again */ } finally { setBusy(null); } };
  const book = (r: CatchUpRow) => run(r.id, () => onBook ? onBook(r.debtKey!, !r.booked) : callServer('book_debt', { key: r.debtKey, booked: !r.booked }));
  const dismiss = (r: CatchUpRow) => run(r.id, () => onDismiss ? onDismiss(r.debtKey!) : callServer('dismiss_debt', { key: r.debtKey }));
  const logIt = (r: CatchUpRow, m: number) => run(r.id, () => onLog ? onLog(r.course, m) : callServer('repay_debt', { course: r.course, hours: (m / 60).toFixed(2) }));
  const base = readHarnessBase();
  if (rows === null) return <p className="text-small text-muted">Looking at your calendar…</p>;
  if (failed && !rows.length) return <p className="text-small text-muted" data-catch-up-failed>Could not read your calendar, so this list may be incomplete. Check the connection and reopen Catch up.</p>;
  if (!rows.length) return <p className="text-small text-muted">Nothing to catch up on. A session you skipped, a study block you missed or work past its date shows up here.</p>;
  return (
    <div className="grid gap-3" data-catch-up>
      {!base && <p className="text-caption text-muted">The study app link is off (Settings, Study app address), so an item cannot be opened from here.</p>}
      <ul className="grid gap-2">
        {rows.map((r) => {
          const course = courseOf(courses, r.course);
          const name = (course && courseName(course)) || r.course;
          const val = mins[r.id] ?? String(r.owedMin && r.owedMin >= 5 ? Math.min(240, r.owedMin) : 20);
          const canStudy = r.studyable !== false;
          const href = canStudy ? harnessCatchUpUrl(base, { kind: r.kind, id: r.id, title: r.title, dateMs: r.startMs, course: name, minutes: Number(val),
            nextId: r.next?.id, nextTitle: r.next?.title, nextDateMs: r.next?.ms }) : null;
          return (
            <li key={r.id} className="grid gap-1.5 rounded-control border border-rule p-2.5" data-catch-up-item={r.id} data-kind={r.kind}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="flex min-w-0 items-center gap-2 font-semibold text-ink">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: course?.color || 'var(--sf-faint)' }} aria-hidden="true" />
                  <span className="truncate">{name}</span>
                  <span className="shrink-0 rounded-chip border border-rule px-1.5 text-caption font-normal text-muted">{KIND_WORDS[r.kind] || KIND_WORDS.other}</span>
                </span>
                <span className="text-caption text-muted">{r.title} · {day(r.startMs)}</span>
              </div>
              {r.neededBy && <p className={`text-caption ${r.beforeNext ? 'font-medium text-ink' : 'text-muted'}`} data-before-next>{sentence(r.neededBy)}</p>}
              {r.owedMin ? <p className="text-caption text-muted">About {r.owedMin} min owed</p> : null}
              {r.nextStep && <p className="text-small text-ink" data-next-step>{r.nextStep}</p>}
              <div className="flex flex-wrap items-center gap-1.5">
                {canStudy && PICKS.map((m) => (
                  <button key={m} type="button" aria-pressed={val === String(m)} onClick={() => setMins({ ...mins, [r.id]: String(m) })}
                    className={`h-7 rounded-chip border px-2.5 text-small cursor-pointer ${val === String(m) ? 'border-ink bg-sunk text-ink' : 'border-rule text-muted hover:text-ink'}`}>{m} min</button>
                ))}
                {canStudy && <input type="number" min={5} max={240} inputMode="numeric" aria-label="Minutes to study" value={val} onChange={(e) => setMins({ ...mins, [r.id]: e.target.value })}
                  className="h-7 w-16 rounded-control border border-rule bg-surface px-2 text-small tabular" />}
                {canStudy && <span className="text-caption text-muted">min</span>}
                <span className="grow" />
                {canStudy && (
                  <details className="relative" data-catch-up-more>
                    <summary className="h-7 cursor-pointer list-none rounded-chip border border-rule px-2.5 text-small leading-7 text-muted hover:text-ink" aria-label="More for this item">More</summary>
                    <div className="absolute right-0 z-10 mt-1 grid min-w-48 gap-0.5 rounded-control border border-rule bg-surface p-1 shadow-lg">
                      {r.debtKey && (
                        <button type="button" disabled={busy !== null} onClick={() => book(r)} data-book-debt={r.booked ? 'unbook' : 'book'}
                          className="rounded-control px-2 py-1 text-left text-small text-ink hover:bg-sunk disabled:opacity-40 cursor-pointer">{r.booked ? 'Unbook' : 'Book time in the calendar'}</button>
                      )}
                      <button type="button" disabled={busy !== null} onClick={() => logIt(r, Number(val) >= 5 ? Number(val) : 20)} data-log-debt
                        className="rounded-control px-2 py-1 text-left text-small text-ink hover:bg-sunk disabled:opacity-40 cursor-pointer">I went over it myself: log {Number(val) >= 5 ? Number(val) : 20} min</button>
                      {r.kind !== 'work' && r.kind !== 'reading' && (
                        <button type="button" onClick={() => { callServer('catch_up_seen', { id: r.id, kind: r.kind, course: r.course }).catch(() => {}); onSeen(r.id); }}
                          className="rounded-control px-2 py-1 text-left text-small text-ink hover:bg-sunk cursor-pointer">{r.kind === 'block' ? 'Not needed' : 'I was there'}</button>
                      )}
                      {r.debtKey && (
                        <button type="button" disabled={busy !== null} onClick={() => dismiss(r)} data-dismiss-debt
                          className="rounded-control px-2 py-1 text-left text-small text-over hover:bg-sunk disabled:opacity-40 cursor-pointer">Remove</button>
                      )}
                    </div>
                  </details>
                )}
                {!canStudy && r.kind !== 'work' && r.kind !== 'reading' && (
                  <button type="button" onClick={() => { callServer('catch_up_seen', { id: r.id, kind: r.kind, course: r.course }).catch(() => {}); onSeen(r.id); }}
                    className="text-caption text-muted underline underline-offset-2 hover:text-ink cursor-pointer">I was there</button>
                )}
                {href && <a href={href} target="_blank" rel="noopener" data-catch-up-open><Button size="sm" variant="primary">Study this in the study app</Button></a>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/* The one Catch up list, opened from the header, Today and the menu as well as from Focus (the old debt panel is gone). */
export const CatchUpSheet: React.FC<{ onClose: () => void; courses: Course[] } & CatchUpActions> = ({ onClose, courses, onBook, onDismiss, onLog }) => {
  const missed = useCatchUp(true);
  return (
    <Modal id="catch-up-panel" isOpen onClose={onClose} title="Catch up" icon={<Hourglass className="h-4 w-4" />} maxWidth="max-w-lg"
      subtitle={missed.rows && missed.rows.length ? `${missed.rows.length} to catch up on` : 'Anything you missed or skipped'}>
      <CatchUp rows={missed.rows} failed={missed.failed} courses={courses} onSeen={missed.remove} onBook={onBook} onDismiss={onDismiss} onLog={onLog} onChanged={missed.reload} />
    </Modal>
  );
};
