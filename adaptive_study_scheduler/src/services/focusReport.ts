/* YOUR FOCUS (Q128): the report's view-model over get_focus_report (scratch_inspect/focus_day.js). What Focus timed per
   day, split by the kind of time it ran in; the hours of the day the focus happens in; the change being tried this week
   against the week before it. Focus minutes only: a planned block is the plan's suggestion, never evidence (Q78).
   Pure, so the probe checks the words the screen draws. The research and its limits: docs/overhaul/FOCUS_DAY.md. */
import type { FocusLoad } from '../types';
import { fmtDuration } from './duration';

export type BandKey = FocusLoad | 'none';
export const BAND_KEYS: BandKey[] = ['hard', 'steady', 'light', 'none'];
export const BAND_LABEL: Record<BandKey, string> = { hard: 'Hard', steady: 'Steady', light: 'Light', none: 'Not sorted' };

export interface FocusReportDay { dayMs: number; focusMin: number; otherMin: number; bands: Partial<Record<BandKey, number>> }
export interface ExperimentRun {
  lever: string; label: string; how: string; startMs: number; endMs: number | null; day: number;
  baselineMin: number | null; baselineDays: number; trialMin: number | null; trialDays: number;
}
export interface Lever { id: string; label: string; how: string }
export interface FocusReport {
  days: FocusReportDay[];
  hours: number[];
  sinceMs: number | null;
  avgMin: number | null;
  avgDays: number;
  bestMin: number | null;
  bestDayMs: number | null;
  peak: { fromHour: number; toHour: number; strongHours: number[] } | null;
  experiment: { cur: ExperimentRun | null; past: ExperimentRun[]; levers: Lever[]; weekDays: number };
  on: boolean;
  settings: { resetOn: boolean; resetAtH: number; resetMin: number; hardBeforeMin: number; hardAfterMin: number; lightLastMin: number; caffeineHours: number };
}

const n = (v: unknown, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const nn = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : null);

/** The server's reply, checked; null when it is not one. */
export function toFocusReport(res: any): FocusReport | null {
  const r = res && (res.result || res);
  if (!r || r.status !== 'success' || !Array.isArray(r.days)) return null;
  const run = (e: any): ExperimentRun => ({ lever: String(e.lever || ''), label: String(e.label || e.lever || ''), how: String(e.how || ''), startMs: n(e.startMs),
    endMs: nn(e.endMs), day: n(e.day, 1), baselineMin: nn(e.baselineMin), baselineDays: n(e.baselineDays), trialMin: nn(e.trialMin), trialDays: n(e.trialDays) });
  const ex = r.experiment || {};
  const s = r.settings || {};
  return {
    days: r.days.map((d: any) => ({ dayMs: n(d.dayMs), focusMin: n(d.focusMin), otherMin: n(d.otherMin), bands: d.bands || {} })),
    hours: Array.from({ length: 24 }, (_, h) => n(Array.isArray(r.hours) ? r.hours[h] : 0)),
    sinceMs: nn(r.sinceMs), avgMin: nn(r.avgMin), avgDays: n(r.avgDays), bestMin: nn(r.bestMin), bestDayMs: nn(r.bestDayMs),
    peak: r.peak && typeof r.peak.fromHour === 'number' ? { fromHour: r.peak.fromHour, toHour: r.peak.toHour, strongHours: Array.isArray(r.peak.strongHours) ? r.peak.strongHours : [] } : null,
    experiment: { cur: ex.cur ? run(ex.cur) : null, past: Array.isArray(ex.past) ? ex.past.map(run) : [], levers: Array.isArray(ex.levers) ? ex.levers : [], weekDays: n(ex.weekDays, 7) },
    on: r.on === true,
    settings: { resetOn: s.resetOn !== false, resetAtH: n(s.resetAtH, 11.75), resetMin: n(s.resetMin, 90), hardBeforeMin: n(s.hardBeforeMin, 225),
      hardAfterMin: n(s.hardAfterMin, 90), lightLastMin: n(s.lightLastMin, 60), caffeineHours: n(s.caffeineHours, 8) },
  };
}

const hh = (h: number) => String(Math.round(h) % 24).padStart(2, '0') + ':00';
const dayWords = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const span = (a: number, b: number) => {
  const x = new Date(a), y = new Date(b);
  const m = (d: Date) => d.toLocaleDateString(undefined, { month: 'short' });
  return x.getMonth() === y.getMonth() ? `${x.getDate()}–${y.getDate()} ${m(y)}` : `${x.getDate()} ${m(x)} – ${y.getDate()} ${m(y)}`;
};
const signed = (min: number) => (min > 0 ? '+' : min < 0 ? '−' : '±') + fmtDuration(Math.abs(Math.round(min)));

export interface DayBar { dayMs: number; weekday: string; date: string; total: number; segs: { band: BandKey; min: number }[]; today: boolean }
export interface HourBar { hour: number; label: string; min: number; strong: boolean }
export interface ExperimentWords { title: string; how: string; when: string; baseline: string; trial: string; delta: string | null; better: boolean | null }

export interface ReportView {
  /** the week's focus a day, the number the screen leads with; null before anything was timed */
  perDay: { value: string; label: string } | null;
  best: string | null;
  bars: DayBar[];
  barMax: number;
  hours: HourBar[];
  hoursWords: string;
  experiment: { cur: ExperimentWords | null; past: ExperimentWords[] };
}

/* What a run of an experiment did, against the week before it: the same measure (Focus minutes a day, days with none
   count as none), never a guess. Fewer than 3 days in is said as early. */
function experimentWords(e: ExperimentRun, weekDays: number): ExperimentWords {
  const when = e.endMs ? span(e.startMs, e.endMs) : `day ${Math.min(e.day, 99)} of ${weekDays}`;
  const baseline = e.baselineMin === null ? 'nothing timed the week before' : `${fmtDuration(e.baselineMin)} a day the week before`;
  const trial = e.trialMin === null || e.trialDays === 0 ? 'no whole day yet'
    : `${fmtDuration(e.trialMin)} a day ${e.endMs ? 'with it' : 'so far'} (${e.trialDays} day${e.trialDays === 1 ? '' : 's'}${e.trialDays < 3 ? ', too early to say' : ''})`;
  const delta = e.baselineMin !== null && e.trialMin !== null && e.trialDays > 0 ? `${signed(e.trialMin - e.baselineMin)} a day` : null;
  return { title: e.label, how: e.how, when, baseline, trial, delta, better: delta === null || e.trialDays < 3 ? null : (e.trialMin as number) > (e.baselineMin as number) };
}

export function toReportView(r: FocusReport, nowMs: number): ReportView {
  const d0 = new Date(nowMs); d0.setHours(0, 0, 0, 0);
  const bars: DayBar[] = r.days.map((d) => {
    const sorted = (['hard', 'steady', 'light', 'none'] as BandKey[]).map((b) => ({ band: b, min: Math.round(n(d.bands[b])) })).filter((x) => x.min > 0);
    const sortedSum = sorted.reduce((s, x) => s + x.min, 0);
    const total = Math.max(d.focusMin, sortedSum);
    // minutes the log has no kind for (timed before the day had a shape, or on a day with none) are "Not sorted"
    if (total - sortedSum > 0) {
      const none = sorted.find((x) => x.band === 'none');
      if (none) none.min += total - sortedSum; else sorted.push({ band: 'none', min: total - sortedSum });
    }
    return { dayMs: d.dayMs, weekday: new Date(d.dayMs).toLocaleDateString(undefined, { weekday: 'narrow' }), date: dayWords(d.dayMs), total, segs: sorted, today: d.dayMs === d0.getTime() };
  });
  const barMax = Math.max(60, ...bars.map((b) => b.total));
  const strong = new Set(r.peak ? r.peak.strongHours : []);
  const firstH = r.hours.findIndex((m) => m > 0), lastH = 23 - [...r.hours].reverse().findIndex((m) => m > 0);
  const from = firstH < 0 ? 7 : Math.min(7, firstH), to = firstH < 0 ? 22 : Math.max(22, lastH);
  const hours: HourBar[] = [];
  for (let h = from; h <= to; h++) hours.push({ hour: h, label: hh(h), min: Math.round(r.hours[h]), strong: strong.has(h) });
  const hourDays = r.sinceMs ? Math.max(0, Math.round((d0.getTime() - r.sinceMs) / 86400000) + 1) : 0;
  const hoursWords = !r.peak || hourDays < 3
    ? `Not enough timed yet to see your best hours${r.sinceMs ? ` (Focus has kept the hour since ${dayWords(r.sinceMs)})` : ''}. A week of Focus shows them.`
    : `Most of your focus has been between ${hh(r.peak.fromHour)} and ${hh(r.peak.toHour)}${r.peak.strongHours.length > 2 ? `; strong hours: ${r.peak.strongHours.map(hh).join(', ')}` : ''}. Hard work belongs in the hours you focus best.`;
  return {
    perDay: r.avgMin === null ? null : { value: fmtDuration(r.avgMin), label: `focused a day, last ${r.avgDays} day${r.avgDays === 1 ? '' : 's'}` },
    best: r.bestMin && r.bestDayMs ? `Best day: ${fmtDuration(r.bestMin)}, ${dayWords(r.bestDayMs)}` : null,
    bars, barMax, hours, hoursWords,
    experiment: { cur: r.experiment.cur ? experimentWords(r.experiment.cur, r.experiment.weekDays) : null, past: r.experiment.past.map((e) => experimentWords(e, r.experiment.weekDays)) },
  };
}

/* WHAT THE RESEARCH SAYS, AND WHAT IT DOES NOT (the student asked for research, not reassurance): each rule the app
   follows, the finding behind it, and its source. Kept short; the long form is docs/overhaul/FOCUS_DAY.md. */
export const RESEARCH: { rule: string; finding: string; source: string }[] = [
  { rule: 'One short nap, coffee first', finding: 'Caffeine just before a short nap cut sleepy-driving errors to 9% of placebo (34% with caffeine alone). A 10-minute nap helped for up to 155 minutes; 30 minutes brought grogginess. An evening nap delayed and lightened night sleep.', source: 'Reyner & Horne 1997; Brooks & Lack 2006; Werth et al. 1996' },
  { rule: 'Breaks of 15 to 20 minutes, away from screens', finding: 'Breaks of 10 minutes or less helped energy but not performance; longer ones helped more. A phone break left people 19% slower and solving 22% fewer problems than other breaks.', source: 'Albulescu et al. 2022, PLOS ONE; Kang & Kurtzberg 2019' },
  { rule: 'A round ends at 50 minutes; going on is your call', finding: 'Students who timed their own breaks drifted into long sessions and ended more tired; fixed short rounds raised fatigue faster for some. So a round ends at 50 with a chime, more time is your tap each time, and past 50 the screen says the extra time gives less.', source: 'Biwer et al. 2023, British Journal of Educational Psychology' },
  { rule: 'A walk after the nap', finding: 'One bout of exercise gives a small boost to thinking afterwards (79 studies). Its bigger value here is a real break: moving, outside, off screens.', source: 'Chang et al. 2012, Brain Research' },
  { rule: 'The whole night, every night', finding: 'Two weeks of 6 hours a night gave deficits like up to two nights without sleep, mostly unnoticed.', source: 'Van Dongen et al. 2003, Sleep' },
  { rule: 'Not used: sugar top-ups, two naps, NSDR for a nap, smart drugs', finding: 'Sugar as willpower fuel failed a meta-analysis; NSDR showed no effect on attention in sleep-deprived students; in healthy adults stimulants raised effort but lowered the quality of the work.', source: 'Vadillo et al. 2016; Bowman et al. 2023, Science Advances' },
];
