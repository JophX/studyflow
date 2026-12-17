import type { Course, TaskItem } from '../types';
import type { TimelineEntry } from './todayModel';
import { fmtClock } from './todayModel';

/* THE COMMAND PALETTE'S MODEL (Q60, 2026-10-02). Ctrl/Cmd+K (or /) opens one box that finds anything and does anything:
   a piece of work (open it in Work, or Focus on it), a block today (its sheet), a place (Today, tomorrow, Week, Work,
   Progress), and the app's actions (add, replan, your AI, settings, the theme). Typing narrows it; accents do not
   matter ("sprak" finds Program Språk). Pure, so a probe reads the ranking. */

export type PaletteRun =
  | { kind: 'tab'; tab: 'today' | 'week' | 'work' | 'courses' | 'settings' }
  | { kind: 'day'; offset: number }
  | { kind: 'task'; taskId: string }
  | { kind: 'entry'; entry: TimelineEntry }
  | { kind: 'action'; action: PaletteAction };

export type PaletteAction = 'focus' | 'add' | 'add-work' | 'add-session' | 'add-exam' | 'add-event' | 'paste' | 'replan' | 'compact'
  | 'ai' | 'triage' | 'catchup' | 'fit' | 'groups' | 'tools' | 'theme' | 'wide' | 'keys' | 'focus_report';

export interface PaletteItem {
  id: string;
  group: 'Work' | 'Today' | 'Go to' | 'Do';
  title: string;
  detail?: string;
  /** extra words it is found by (the course's code, the work's full title) */
  keywords?: string;
  run: PaletteRun;
  /** a piece of work can also be focused on (Ctrl/Cmd+Enter) */
  focusKey?: string;
}

export interface PaletteInput {
  tasks: TaskItem[];
  courses: Course[];
  today: TimelineEntry[];
  nowMs: number;
  darkMode: boolean;
  wide: boolean;
  hasFit: boolean;
  catchUp: boolean;
  triage: number;
}

const DAY = 86400000;
const courseOfId = (courses: Course[], id: string) => courses.find((c) => c.id === id || String(c.code).toUpperCase() === String(id).toUpperCase());
const nameOf = (c?: Course) => (c ? c.alias || (c.name && c.name.length <= 18 ? c.name : '') || c.code : '');
const dueWords = (t: TaskItem, nowMs: number) => {
  if (t.dueAssumed || !t.dueDate) return 'no date yet';
  const ms = new Date(t.dueDate).getTime();
  const days = Math.floor((ms - nowMs) / DAY);
  const d = new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return days < 0 ? `was due ${d}` : days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due ${d}, in ${days} days`;
};

export function buildPalette(i: PaletteInput): PaletteItem[] {
  const out: PaletteItem[] = [];
  // the work, soonest first
  const open = i.tasks.filter((t) => !t.isDone).slice().sort((a, b) => {
    const da = a.dueAssumed || !a.dueDate ? Infinity : new Date(a.dueDate).getTime();
    const db = b.dueAssumed || !b.dueDate ? Infinity : new Date(b.dueDate).getTime();
    return da - db;
  });
  for (const t of open) {
    const c = courseOfId(i.courses, t.courseId);
    out.push({
      id: 'task:' + t.id, group: 'Work', title: t.reqLabel || t.title,
      detail: [nameOf(c), dueWords(t, i.nowMs)].filter(Boolean).join(', '),
      keywords: [t.title, t.reqDetail || '', c ? c.code : '', c ? c.name : '', t.category].join(' '),
      run: { kind: 'task', taskId: t.id }, focusKey: 'task:' + t.id,
    });
  }
  // today, in order
  for (const e of i.today) {
    if (e.kind === 'event' && /sleep|sömn/i.test(e.title)) continue;
    const c = courseOfId(i.courses, e.courseId);
    // a block titled only by its course reads as on Today ("Matris pre-read", entryName in Tags.tsx)
    const same = !!c && [c.code, c.name, c.alias].some((x) => !!x && fold(String(x)) === fold(e.title));
    const title = same ? `${nameOf(c)} ${e.label.toLowerCase()}` : e.title;
    out.push({ id: 'entry:' + e.id + ':' + e.startMs, group: 'Today', title, detail: `${fmtClock(e.startMs)}–${fmtClock(e.endMs)}, ${e.label}${c ? ', ' + nameOf(c) : ''}`,
      keywords: [e.label, c ? c.code : ''].join(' '), run: { kind: 'entry', entry: e } });
  }
  // places
  out.push(
    { id: 'go:today', group: 'Go to', title: 'Today', run: { kind: 'day', offset: 0 } },
    { id: 'go:tomorrow', group: 'Go to', title: 'Tomorrow', keywords: 'next day', run: { kind: 'day', offset: 1 } },
    { id: 'go:yesterday', group: 'Go to', title: 'Yesterday', keywords: 'previous day', run: { kind: 'day', offset: -1 } },
    { id: 'go:week', group: 'Go to', title: 'Week', keywords: 'calendar load exams season', run: { kind: 'tab', tab: 'week' } },
    { id: 'go:work', group: 'Go to', title: 'Work', keywords: 'assignments exams tasks', run: { kind: 'tab', tab: 'work' } },
    { id: 'go:progress', group: 'Go to', title: 'Progress', keywords: 'courses passport studied', run: { kind: 'tab', tab: 'courses' } },
    { id: 'go:settings', group: 'Go to', title: 'Settings', keywords: 'preferences limits sleep pace', run: { kind: 'tab', tab: 'settings' } },
  );
  // actions
  const act = (id: PaletteAction, title: string, keywords = '', detail?: string): PaletteItem => ({ id: 'do:' + id, group: 'Do', title, detail, keywords, run: { kind: 'action', action: id } });
  out.push(
    act('focus', 'Focus', 'timer pomodoro start study now'),
    act('focus_report', 'Your focus', 'hours focused best hours reset lunch nap break research'),
    act('add-work', 'Add work', 'assignment task hand-in new'),
    act('add-session', 'Add a session', 'study block time new'),
    act('add-exam', 'Add an exam', 'tentamen test new'),
    act('add-event', 'Add an event', 'lecture seminar lab new'),
    act('paste', 'Paste a plan', 'import list'),
    act('replan', 'Replan now', 'refresh rebalance schedule'),
    act('compact', 'Pull study blocks earlier', 'compact earlier'),
    act('ai', 'Your AI', 'chat gpt claude passport update'),
  );
  if (i.triage > 0) out.push(act('triage', 'Items to sort', 'triage inbox questions', `${i.triage} waiting`));
  if (i.catchUp) out.push(act('catchup', 'Catch-up', 'missed lectures debt'));
  if (i.hasFit) out.push(act('fit', 'Make the plan fit', 'choose what moves short'));
  out.push(
    act('groups', 'Groups and buffers', 'containers rules'),
    act('tools', 'Engine and backup', 'snapshot export health'),
    act('theme', i.darkMode ? 'Light theme' : 'Dark theme', 'dark light mode appearance'),
    act('wide', i.wide ? 'Standard width' : 'Full width', 'layout width'),
    act('keys', 'Keyboard shortcuts', 'keys help'),
  );
  return out;
}

/** Lowercase, accents off: "Språk" -> "sprak". */
export const fold = (s: string) => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/* How well one word of the query fits a text: the title starting with it, then a word starting with it, then anywhere,
   then its letters in order (a typo-tolerant last resort, title only). 0 is no fit. */
function wordScore(q: string, title: string, rest: string): number {
  if (title.startsWith(q)) return 100;
  if (new RegExp('(^|[^\\p{L}\\p{N}])' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'u').test(title)) return 80;
  if (title.includes(q)) return 60;
  if (rest.includes(q)) return 40;
  let k = 0;
  for (const ch of title) { if (ch === q[k]) k++; if (k === q.length) return 15; }
  return 0;
}

const GROUP_WEIGHT: Record<PaletteItem['group'], number> = { Work: 6, Today: 4, 'Go to': 5, Do: 3 };

/** The items that fit the query, best first; with no query, a short starting list (what is next, the soonest work, the places). */
export function searchPalette(items: PaletteItem[], query: string, limit = 40): PaletteItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) {
    // what is still ahead today (the next three), the soonest work, the three things done most, the places
    const ahead = items.filter((x) => x.group === 'Today' && x.run.kind === 'entry' && (x.run.entry.state === 'now' || x.run.entry.state === 'upcoming')).slice(0, 3);
    return [
      ...ahead,
      ...items.filter((x) => x.group === 'Work').slice(0, 5),
      ...items.filter((x) => x.group === 'Do' && (x.id === 'do:focus' || x.id === 'do:add-work' || x.id === 'do:add-session')),
      ...items.filter((x) => x.group === 'Go to'),
    ].slice(0, limit);
  }
  const scored: { it: PaletteItem; s: number; i: number }[] = [];
  items.forEach((it, i) => {
    const title = fold(it.title);
    const rest = fold([it.detail || '', it.keywords || ''].join(' '));
    let total = 0;
    for (const w of words) {
      const s = wordScore(w, title, rest);
      if (!s) return;
      total += s;
    }
    scored.push({ it, s: total + GROUP_WEIGHT[it.group], i });
  });
  return scored.sort((a, b) => b.s - a.s || a.i - b.i).slice(0, limit).map((x) => x.it);
}
