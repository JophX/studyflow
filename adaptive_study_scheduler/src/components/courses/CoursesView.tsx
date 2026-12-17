import React, { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Link2, ChevronRight, Trash2, Stamp } from 'lucide-react';
import { Menu } from '../kit/Menu';
import type { Course, CourseRules } from '../../types';
import { callServer, serverReplyVerdict } from '../../services/backendBridge';
import { removeCourseFlow } from '../../services/courseRemovalFlow';
import { deriveCourseCode, CHIP_COLOURS, ruleSummary } from '../../services/courseModel';
import { Page, Surface, EmptyState } from '../kit/Surface';
import { Button, Segmented } from '../kit/Button';
import { Sheet } from '../kit/Sheet';
import { useToast } from '../kit/Toast';
import { CourseDeleteModal } from '../CourseDeleteModal';
import { PassportSheet } from '../passport/PassportSheet';
import { timetableLine, type TimetableSync } from '../../services/timetableHealth';
import { courseName } from '../kit/Tags';
import { readDeviceNote, writeDeviceNote } from '../../services/deviceNotes';

/* Courses (Era 3, Phase 1): what you are taking and how each is paced. Its own screen, out of the old "Courses and
   settings" page, with the per-course rules that used to live in Container Studio: focus chunk, break, pre-reads and
   reviews, priority. Every one of them is stored on the course's policy record (update_course_policy) and read back
   from it (get_course_policies), so the screen shows what the planner uses and a fresh browser shows the same.

   The course code is still the backend key (container id, feed tag, policy key, delete argument), derived once when
   the course is added (courseModel.deriveCourseCode) and never re-derived. Removing a course is the one confirmation
   left in the app: a dry-run preview first (CourseDeleteModal), then removeCourseFlow, unchanged. */

export interface CoursesViewProps {
  courses: Course[];
  inFlightRemovals?: React.MutableRefObject<Set<string>>;
  /** replaces the list and replans */
  onUpdateCourses: (courses: Course[]) => void;
  /** replaces the list without a replan (labels, colours) */
  onSaveCourseSettings: (courses: Course[]) => void;
  onSyncCourseFeed: (courseCode: string, url: string) => Promise<void>;
  /** The last timetable read (TIMEEDIT_LAST_SYNC): when, and what failed. */
  lastSync?: TimetableSync | null;
  onReplan: () => void;
  /** A course card above asked for this course's settings (design round 5) */
  openCourseId?: string | null;
  onOpenHandled?: () => void;
  /** "Add a course" lives in the Courses page header above; each tap there bumps this */
  addNonce?: number;
}

export const CoursesView: React.FC<CoursesViewProps> = (p) => {
  const toast = useToast();
  const [openId, setOpenId] = useState<string | null>(null);
  // a course card on the page above can open this course's settings (design round 5: one place for them, reached from the card)
  useEffect(() => { if (p.addNonce) setAdding(true); }, [p.addNonce]);
  useEffect(() => { if (p.openCourseId) { setOpenId(p.openCourseId); p.onOpenHandled?.(); } }, [p.openCourseId]); // eslint-disable-line react-hooks/exhaustive-deps
  /* The list of the same courses the cards above already are is folded by default (design round 5): its work is the
     course's settings, now also one tap from each card; Add a course stays in view. */
  const [listOpen, setListOpen] = useState(() => { try { return readDeviceNote('courses_list_open') === '1'; } catch { return false; } });
  const putListOpen = (v: boolean) => { setListOpen(v); try { writeDeviceNote('courses_list_open', v ? '1' : '0'); } catch { /* it holds for this visit */ } };
  const [adding, setAdding] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Course | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [passportFor, setPassportFor] = useState<Course | null>(null);
  const coursesRef = useRef<Course[]>(p.courses);
  useEffect(() => { coursesRef.current = p.courses; }, [p.courses]);

  const report = (res: any, okFallback = 'Saved.'): boolean => {
    const v = serverReplyVerdict(res);
    toast(v.ok ? (v.message || okFallback) : v.message, v.ok ? {} : { tone: 'warn', duration: 8000 });
    return v.ok;
  };

  /* A rule change is saved on the course's policy record, and the reply carries its own opposite (`undo`: the
     previous values, and the fields that were unset before), which the toast's Undo sends back. */
  const savePolicy = async (course: Course, params: Record<string, unknown>, patch: Partial<Course>, what: string, replan: boolean): Promise<boolean> => {
    const before = coursesRef.current.find((c) => c.id === course.id) || course;
    const next = coursesRef.current.map((c) => (c.id === course.id ? { ...c, ...patch } : c));
    // shown at once, and put back if the server refuses: the screen never keeps a value the planner does not have
    const putBack = () => p.onSaveCourseSettings(coursesRef.current.map((c) => (c.id === before.id ? before : c)));
    p.onSaveCourseSettings(next);
    try {
      const res = await (typeof params.alias === 'string' && params.alias && Object.keys(params).length === 1 ? callServer('rename_course', { courseCode: course.code, name: params.alias }) : callServer('update_course_policy', { courseCode: course.code, ...params }));
      const v = serverReplyVerdict(res);
      if (!v.ok) {
        putBack();
        toast(v.message, { tone: 'warn', duration: 8000 });
        return false;
      }
      const inverse = res && res.undo && typeof res.undo === 'object' ? res.undo : null;
      toast(`${what} saved.`, inverse ? {
        undo: async () => {
          const back = await callServer('update_course_policy', inverse);
          const v2 = serverReplyVerdict(back);
          if (!v2.ok) throw new Error(v2.message);
          putBack();
          if (replan) p.onReplan();
          return `${what} put back.`;
        },
      } : {});
      if (replan) p.onReplan();
      return true;
    } catch (e: any) {
      putBack();
      toast(`${what} not saved: ` + (e?.message || 'check the connection.'), { tone: 'warn' });
      return false;
    }
  };

  const sync = async (course: Course, url?: string) => {
    const feed = (url ?? course.timeEditUrl ?? '').trim();
    if (!feed) { toast('Add the course\'s TimeEdit link first.'); return; }
    setSyncing(course.id);
    try { await p.onSyncCourseFeed(course.code, feed); } finally { setSyncing(null); }
  };

  const remove = async (courseId: string) => {
    await removeCourseFlow(courseId, {
      getCourses: () => coursesRef.current,
      callServer,
      markRemoving: (id: string) => { p.inFlightRemovals?.current.add(id); },
      clearRemoving: (id: string) => { p.inFlightRemovals?.current.delete(id); },
      commitOptimistic: (next) => p.onSaveCourseSettings(next),
      commitFinal: (next) => p.onUpdateCourses(next),
      notify: {
        failure: (m: string) => toast(m, { tone: 'warn', duration: 8000 }),
        saved: (m: string) => toast(m || 'Course removed.'),
      },
    });
    setOpenId(null);
  };

  const open = p.courses.find((c) => c.id === openId) || null;

  return (
    <Page id="courses-view" title="Timetables and rules" subtitle="Where each course's timetable comes from, and how it is paced."
      right={p.courses.length > 0 ? <Button variant="quiet" id="courses-list-toggle" aria-expanded={listOpen} onClick={() => putListOpen(!listOpen)}>{listOpen ? 'Hide the list' : `Show the list · ${p.courses.length}`}</Button> : undefined}>
      {p.courses.length === 0 ? (
        <Surface>
          <EmptyState title="No courses yet" detail="Add your first course with its TimeEdit link, and the planner reads its lectures, labs and exams from it."
            action={<Button variant="primary" onClick={() => setAdding(true)} icon={<Plus className="h-4 w-4" />}>Add your first course</Button>} />
        </Surface>
      ) : (
        <Surface pad={false} as="section" hidden={!listOpen && !(p.lastSync && timetableLine(p.lastSync, Date.now()).warn)}>
          {p.courses.some((c) => c.timeEditUrl) && (() => {
            const l = timetableLine(p.lastSync, Date.now());
            return <p id="courses-timetable-read" data-warn={l.warn ? '1' : '0'} title={l.text} className={`border-b border-rule px-4 py-2.5 text-caption ${l.warn ? 'text-attention' : 'text-muted'}`}><span className="line-clamp-2">{l.text}</span></p>;
          })()}
          <ul className="divide-y divide-rule" id="courses-list" hidden={!listOpen}>
            {p.courses.map((c) => (
              /* the name keeps room to be read; on a phone the buttons go to a second line (2026-09-28: "things are cut off") */
              <li key={c.id} data-course={c.code} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} aria-hidden="true" />
                <button type="button" onClick={() => setOpenId(c.id)} className="min-w-[11rem] flex-1 text-left cursor-pointer">
                  <p className="truncate text-small font-semibold text-ink">{c.alias || c.name || c.code}</p>
                  <p className="truncate text-caption text-muted">
                    <span className="tabular">{c.code}</span>
                    {' · '}{c.timeEditUrl ? 'Timetable connected' : 'No timetable link'}
                    {ruleSummary(c) ? ' · ' + ruleSummary(c) : ''}
                  </p>
                </button>
                <span className="ml-auto flex shrink-0 items-center gap-1">
                <Button size="sm" variant="quiet" onClick={() => setPassportFor(c)} icon={<Stamp className="h-3.5 w-3.5" />} title="What this course needs to be passed" data-passport-open={c.code}>Passport</Button>
                {syncing === c.id && <RefreshCw className="h-3.5 w-3.5 animate-spin text-muted" aria-label="Reading the timetable" />}
                <Menu label={`More for ${courseName(c)}`} items={[
                  { label: 'Settings and rules', icon: <ChevronRight className="h-4 w-4" />, onClick: () => setOpenId(c.id) },
                  !!c.timeEditUrl && { label: 'Read the timetable now', icon: <RefreshCw className="h-4 w-4" />, onClick: () => sync(c), disabled: syncing === c.id },
                  { label: `Remove ${courseName(c)}`, title: 'Remove course', icon: <Trash2 className="h-4 w-4" />, danger: true, divider: true, onClick: () => setDeleteTarget(c) },
                ]} />
                </span>
              </li>
            ))}
          </ul>
        </Surface>
      )}

      {open && (
        <CourseSheet
          course={open}
          syncing={syncing === open.id}
          onClose={() => setOpenId(null)}
          onSave={savePolicy}
          onSync={(url) => sync(open, url)}
          onRemove={() => setDeleteTarget(open)}
          onLinkCode={async (code) => {
            /* One course, two names (X11): "5DV243" in a deadline's title is this course from now on, and work already
               stored under the code moves here. The reply names what moved. */
            try {
              const res = await callServer('link_course_code', { course: open.code, code });
              const ok = report(res, `${code} is now ${courseName(open)}.`);
              if (ok) p.onReplan();
              return ok;
            } catch (e: any) { toast('Not linked: ' + (e?.message || 'check the connection.'), { tone: 'warn' }); return false; }
          }}
        />
      )}

      {adding && (
        <AddCourseSheet
          courses={p.courses}
          onClose={() => setAdding(false)}
          onAdded={async (course, syncNow) => {
            p.onUpdateCourses([...coursesRef.current, course]);
            setAdding(false);
            let ok = true;
            try {
              const res = await callServer('update_course_policy', {
                courseCode: course.code,
                timeEditUrl: course.timeEditUrl || '',
                color: course.color,
                ...(course.alias ? { alias: course.alias } : {}),
              });
              ok = report(res, `${courseName(course)} added.`);
            } catch (e: any) {
              ok = false;
              toast('Course added, but not saved: ' + (e?.message || 'check the connection.'), { tone: 'warn' });
            }
            if (ok && syncNow && course.timeEditUrl) await sync(course, course.timeEditUrl);
            /* A NEW COURSE OPENS ON ITS PLAN (2026-11-02): the student added a course and the page showed "added" and
               nothing else, its Passport button sitting in the folded list below. The next thing to do is the plan, so
               the passport opens on its set-up, with the AI prompt one tap away. */
            if (ok) setPassportFor(course);
          }}
        />
      )}

      {passportFor && <PassportSheet course={passportFor} onClose={() => setPassportFor(null)} />}

      <CourseDeleteModal course={deleteTarget} onClose={() => setDeleteTarget(null)} onConfirm={(id) => { setDeleteTarget(null); remove(id); }} />
    </Page>
  );
};

/* ── One course ─────────────────────────────────────────────────────────── */

const CHUNKS = [25, 45, 50, 60, 90];
const PREP = [15, 30, 45];

function CourseSheet({ course, syncing, onClose, onSave, onSync, onRemove, onLinkCode }: {
  course: Course;
  syncing: boolean;
  onClose: () => void;
  onSave: (course: Course, params: Record<string, unknown>, patch: Partial<Course>, what: string, replan: boolean) => Promise<boolean>;
  onSync: (url: string) => void;
  onRemove: () => void;
  onLinkCode: (code: string) => Promise<boolean>;
}) {
  const [aka, setAka] = useState('');
  const [linking, setLinking] = useState(false);
  const [alias, setAlias] = useState(course.alias || '');
  const [url, setUrl] = useState(course.timeEditUrl || '');
  const r: CourseRules = course.rules || {};
  const setRule = (params: Record<string, unknown>, rules: CourseRules, what: string) =>
    onSave(course, params, { rules: { ...r, ...rules }, ...(rules.chunkMin ? { customChunkMinutes: rules.chunkMin } : {}) }, what, true);

  const commitAlias = () => {
    const next = alias.trim();
    if (next === (course.alias || '')) return;
    onSave(course, { alias: next }, { alias: next || undefined }, 'Name', false);
  };
  const saveUrl = async () => {
    const next = url.trim();
    if (next === (course.timeEditUrl || '')) return true;
    return onSave(course, { timeEditUrl: next }, { timeEditUrl: next || undefined, timeEditFeedConnected: !!next }, 'Timetable link', false);
  };

  return (
    <Sheet open onClose={onClose} id="course-sheet" title={course.alias || course.name || course.code} subtitle={`Course code ${course.code}`}
      footer={<div className="flex justify-between gap-2"><Button variant="quiet" onClick={onRemove} icon={<Trash2 className="h-4 w-4" />} className="text-over">Remove course</Button><Button variant="primary" onClick={onClose}>Done</Button></div>}>
      <div className="grid gap-6">
        <section className="grid gap-2">
          <label className="text-small font-semibold text-ink" htmlFor="course-alias">Name</label>
          <input id="course-alias" value={alias} onChange={(e) => setAlias(e.target.value)} onBlur={commitAlias}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitAlias(); } }}
            placeholder={course.name && course.name !== course.code ? course.name : "e.g. Prestanda, LinAlg"} className="h-9 rounded-control border border-rule bg-surface px-3 text-body text-ink" />
          <p className="text-caption text-muted">What every screen calls it, and how its calendar titles start.</p>
        </section>

        <section className="grid gap-2">
          <p className="text-small font-semibold text-ink">Chip colour</p>
          <Swatches value={course.color} onChange={(hex) => onSave(course, { color: hex, colorPicked: true }, { color: hex }, 'Colour', false)} />
          <p className="text-caption text-muted">Only the small course chip uses it. Calendar colours mean what a block is, not whose course it is.</p>
        </section>

        <section className="grid gap-2">
          <label className="flex items-center gap-1.5 text-small font-semibold text-ink" htmlFor="course-url"><Link2 className="h-3.5 w-3.5" />TimeEdit link</label>
          <input id="course-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => { saveUrl(); }}
            placeholder="https://cloud.timeedit.net/…/ri.ics" className="h-9 rounded-control border border-rule bg-surface px-3 font-mono text-small text-ink" />
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={async () => { if (await saveUrl()) onSync(url.trim()); }} busy={syncing} disabled={!url.trim()} icon={<RefreshCw className="h-3.5 w-3.5" />}>Save and sync</Button>
            <span className="text-caption text-muted">Empty the field and save to disconnect the timetable.</span>
          </div>
        </section>

        <section className="grid gap-2" id="course-aka">
          <label className="text-small font-semibold text-ink" htmlFor="course-aka-input">Also known as</label>
          <form className="flex items-center gap-2" onSubmit={async (e) => {
            e.preventDefault();
            const code = aka.trim();
            if (!code) return;
            setLinking(true);
            if (await onLinkCode(code)) setAka('');
            setLinking(false);
          }}>
            <input id="course-aka-input" value={aka} onChange={(e) => setAka(e.target.value)} placeholder="e.g. 5DV243"
              className="h-9 w-40 rounded-control border border-rule bg-surface px-3 font-mono text-small text-ink" />
            <Button size="sm" type="submit" busy={linking} disabled={!aka.trim()}>Link</Button>
          </form>
          <p className="text-caption text-muted">A course code that means this course, e.g. the code in Canvas deadlines. Work stored under it moves here, and it is recognised from then on.</p>
        </section>

        <section className="grid gap-3" data-course-rules>
          <div>
            <p className="text-title font-semibold text-ink">How this course is paced</p>
            <p className="text-small text-muted">Unset means the global setting. Changing one replans.</p>
          </div>
          <RuleRow label="Priority" hint="Higher goes first when days are full.">
            <Segmented label="Priority" value={(course.priority as string) || 'medium'}
              options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Normal' }, { value: 'high', label: 'High' }]}
              onChange={(v) => onSave(course, { priority: v }, { priority: v as Course['priority'] }, 'Priority', true)} />
          </RuleRow>
          <RuleRow label="Focus chunk" hint="How long one study block for this course lasts.">
            <Segmented label="Focus chunk" value={r.chunkMin ?? course.customChunkMinutes}
              options={CHUNKS.map((m) => ({ value: m, label: `${m} min` }))}
              onChange={(m) => setRule({ CHUNK_DURATION_MIN: m }, { chunkMin: m }, 'Focus chunk')} />
          </RuleRow>
          <RuleRow label="Break between chunks">
            <Segmented label="Break between chunks" value={r.breakMin}
              options={[0, 5, 10, 15].map((m) => ({ value: m, label: `${m} min` }))}
              onChange={(m) => setRule({ BREAK_DURATION_MIN: m }, { breakMin: m }, 'Break')} />
          </RuleRow>
          <RuleRow label="Pre-read before each class" hint={r.preread === undefined ? 'Global setting' : undefined}>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented label="Pre-read" value={r.preread === undefined ? 'default' : r.preread ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => setRule({ hasPreread: v === 'on' }, { preread: v === 'on' }, 'Pre-reads')} />
              {r.preread !== false && (
                <Segmented label="Pre-read length" value={r.prereadMin}
                  options={PREP.map((m) => ({ value: m, label: `${m} min` }))}
                  onChange={(m) => setRule({ DEFAULT_PREREAD_MIN: m }, { prereadMin: m }, 'Pre-read length')} />
              )}
            </div>
          </RuleRow>
          <RuleRow label="Review after each class" hint={r.review === undefined ? 'Global setting' : undefined}>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented label="Review" value={r.review === undefined ? 'default' : r.review ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => setRule({ hasReview: v === 'on' }, { review: v === 'on' }, 'Reviews')} />
              {r.review !== false && (
                <Segmented label="Review length" value={r.reviewMin}
                  options={PREP.map((m) => ({ value: m, label: `${m} min` }))}
                  onChange={(m) => setRule({ DEFAULT_REVIEW_MIN: m }, { reviewMin: m }, 'Review length')} />
              )}
            </div>
          </RuleRow>
        </section>
      </div>
    </Sheet>
  );
}

function RuleRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5 border-t border-rule pt-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-body font-medium text-ink">{label}</span>
        {hint && <span className="text-caption text-faint">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Swatches({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Chip colour">
      {CHIP_COLOURS.map((hex) => {
        const on = hex.toLowerCase() === String(value || '').toLowerCase();
        return (
          <button key={hex} type="button" role="radio" aria-checked={on} aria-label={hex} onClick={() => onChange(hex)}
            className={`h-7 w-7 rounded-full cursor-pointer ${on ? 'ring-2 ring-ink ring-offset-2 ring-offset-surface' : ''}`} style={{ backgroundColor: hex }} />
        );
      })}
    </div>
  );
}

/* ── Adding a course ────────────────────────────────────────────────────── */

function AddCourseSheet({ courses, onClose, onAdded }: { courses: Course[]; onClose: () => void; onAdded: (course: Course, syncNow: boolean) => void }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [color, setColor] = useState(CHIP_COLOURS[courses.length % CHIP_COLOURS.length]);
  const submit = (syncNow: boolean) => {
    const alias = name.trim();
    if (!alias) return;
    const code = deriveCourseCode(alias, url.trim(), courses.map((c) => c.code));
    onAdded({
      id: `c-${code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      code,
      name: alias,
      alias,
      color,
      credits: 0,
      difficultyMultiplier: 1,
      targetHoursWeekly: 0,
      timeEditUrl: url.trim() || undefined,
      timeEditFeedConnected: !!url.trim(),
    }, syncNow);
  };
  return (
    <Sheet open onClose={onClose} id="course-add-sheet" title="Add a course" subtitle="A name is enough; the timetable link brings its lectures, labs and exams."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onClick={onClose}>Cancel</Button>
          {url.trim() ? (
            <>
              <Button onClick={() => submit(false)} disabled={!name.trim()}>Add only</Button>
              <Button variant="primary" onClick={() => submit(true)} disabled={!name.trim()} icon={<RefreshCw className="h-4 w-4" />}>Add and sync</Button>
            </>
          ) : (
            <Button variant="primary" onClick={() => submit(false)} disabled={!name.trim()}>Add course</Button>
          )}
        </div>
      }>
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); submit(!!url.trim()); }}>
        <div className="grid gap-1.5">
          <label className="text-small font-semibold text-ink" htmlFor="add-course-name">Name</label>
          <input id="add-course-name" required autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Prestanda, LinAlg"
            className="h-9 rounded-control border border-rule bg-surface px-3 text-body text-ink" />
        </div>
        <div className="grid gap-1.5">
          <label className="text-small font-semibold text-ink" htmlFor="add-course-url">TimeEdit link <span className="font-normal text-muted">(optional)</span></label>
          <input id="add-course-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://cloud.timeedit.net/…/ri.ics"
            className="h-9 rounded-control border border-rule bg-surface px-3 font-mono text-small text-ink" />
        </div>
        <div className="grid gap-1.5">
          <p className="text-small font-semibold text-ink">Chip colour</p>
          <Swatches value={color} onChange={setColor} />
        </div>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
