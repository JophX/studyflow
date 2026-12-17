import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import type { FocusDayShape } from '../../types';
import { Sheet } from '../kit/Sheet';
import { Button } from '../kit/Button';
import { callServer, readCached, saveSystemSettingsBackend, serverError } from '../../services/backendBridge';
import { toFocusReport, toReportView, RESEARCH, type FocusReport as Report } from '../../services/focusReport';
import { resetSteps, shapeOf } from '../../services/focusDay';
import { fmtDuration } from '../../services/duration';

/* YOUR FOCUS (Q128, the student: "i have on my calender that i will study 12 hours per day, but it always ends up ... around
   4 hours of pure focus ... i need things to increase that time"). One sheet: what Focus has timed a day, the hours the
   focus happens in, the midday reset, and the research each rule rests on. Numbers are Focus's own minutes, never planned
   blocks. Taken out on 2026-10-18 (the student: "invisible", "weak"): the kinds of time (hard / steady / light) and the
   one-change-a-week experiment. */
const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

export const FocusReport: React.FC<{
  open: boolean;
  onClose: () => void;
  focusDays?: FocusDayShape[];
  /** Settings, at "Your focus day" */
  onOpenSettings?: () => void;
  /** "Shape each day for focus" was turned on here: the plan is asked again around it */
  onShaped?: () => void;
}> = ({ open, onClose, focusDays, onOpenSettings, onShaped }) => {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [why, setWhy] = useState(false);
  const apply = (res: any) => { const r = toFocusReport(res); if (r) { setReport(r); setError(null); } else if (serverError(res)) setError(serverError(res)); };
  const load = () => readCached('get_focus_report', { days: 28 }, apply).then(apply).catch((e) => setError(e?.message || 'Not read: check the connection.'));
  useEffect(() => { if (open) load(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = Date.now();
  const view = useMemo(() => (report ? toReportView(report, now) : null), [report, Math.floor(now / 60000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const today = shapeOf(focusDays, now);

  const turnOn = async () => {
    setBusy('on');
    try {
      const res = await saveSystemSettingsBackend({ policies: { focus_day: true } });
      const err = serverError(res);
      if (err) setError(err);
      else { await load(); onShaped?.(); }
    } catch (e: any) { setError(e?.message || 'Not saved: check the connection.'); }
    finally { setBusy(null); }
  };

  return (
    <Sheet open={open} onClose={onClose} id="focus-report" wide title="Your focus" subtitle="What Focus has timed, and your midday reset">
      {!view && !error && <p className="flex items-center gap-2 text-small text-muted"><Loader2 className="h-4 w-4 animate-spin" />Reading your focus…</p>}
      {error && <p className="text-small text-over" id="focus-report-error">{error}</p>}
      {view && report && (
        <div className="grid gap-8">
          {/* the number first: what a day of focus has really been */}
          <section className="grid gap-1" id="focus-report-head">
            {view.perDay ? (
              <>
                <p className="display text-display font-semibold tracking-tight text-ink" data-per-day>{view.perDay.value}</p>
                <p className="text-small text-muted">{view.perDay.label}{view.best ? ` · ${view.best}` : ''}</p>
              </>
            ) : <p className="text-small text-muted">Nothing timed yet. Every minute Focus runs is counted here, on the work you pick.</p>}
          </section>

          <DayBars view={view} />
          <HourBars view={view} />

          {/* the midday reset the plan keeps free */}
          <section className="grid gap-2.5 border-t border-rule pt-5" id="focus-report-day">
            <h3 className="text-body font-semibold text-ink">Your midday reset</h3>
            {!report.on ? (
              <div className="grid gap-2">
                <p className="text-small text-muted">The plan does not keep a reset yet. On, it keeps a midday stretch free of study for lunch, a coffee nap and a walk, and Today shows it.</p>
                <Button variant="primary" className="justify-self-start" id="focus-report-on" busy={busy === 'on'} onClick={turnOn}>Keep a midday reset</Button>
              </div>
            ) : (
              <div className="grid gap-2 text-small">
                {today && today.reset ? (
                  <ol className="grid gap-0.5 border-l-2 border-rule pl-3 text-muted" data-day-line>
                    {resetSteps(today.reset).map((s) => <li key={s.label}><span className="tabular text-ink">{clock(s.startMs)}</span> {s.label} · {s.detail}</li>)}
                  </ol>
                  /* just turned on: the reset comes with the plan the replan makes (a minute on the server) */
                ) : <p className="text-muted" data-day-line>{focusDays && focusDays.length ? 'No reset today: the day has no free stretch for it.' : 'The plan is being redone around it; the time shows here and on Today.'}</p>}
                {onOpenSettings && <Button size="sm" variant="quiet" className="justify-self-start" id="focus-report-settings" onClick={onOpenSettings}>Change the time</Button>}
              </div>
            )}
          </section>

          {/* the evidence, and its limits */}
          <section className="grid gap-2 border-t border-rule pt-5" id="focus-report-research">
            <button type="button" aria-expanded={why} onClick={() => setWhy((x) => !x)} className="flex items-center justify-between gap-3 text-left cursor-pointer">
              <span className="text-body font-semibold text-ink">What the research says</span>
              <ChevronDown className={`h-4 w-4 text-muted transition-transform ${why ? 'rotate-180' : ''}`} />
            </button>
            {why && (
              <ul className="grid gap-3">
                {RESEARCH.map((r) => (
                  <li key={r.rule} className="grid gap-0.5 text-small">
                    <span className="font-medium text-ink">{r.rule}</span>
                    <span className="text-muted">{r.finding}</span>
                    <span className="text-caption text-faint">{r.source}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Sheet>
  );
};

/* Focus a day, the last four weeks: one column a day (2px gaps, rounded top, at most 24px wide), hairlines at whole
   hours, the value on hover and in a table for a screen reader. */
function DayBars({ view }: { view: NonNullable<ReturnType<typeof toReportView>> }) {
  const hoursTop = Math.max(2, Math.ceil(view.barMax / 60));
  const top = hoursTop * 60;
  const lines = Array.from({ length: Math.min(hoursTop, 8) + 1 }, (_, i) => Math.round((i * hoursTop) / Math.min(hoursTop, 8)));
  return (
    <section className="grid gap-2" id="focus-report-days" aria-label="Focus a day, last four weeks">
      <h3 className="text-body font-semibold text-ink">Every day</h3>
      <div className="relative h-40 pl-9" aria-hidden="true">
        {lines.map((h) => (
          <div key={h} className="absolute inset-x-0 border-t border-rule" style={{ bottom: `${(h * 60 / top) * 100}%` }}>
            <span className="absolute -top-2 left-0 w-8 pr-1 text-right text-micro text-faint tabular">{h} h</span>
          </div>
        ))}
        <div className="relative flex h-full items-end gap-[2px] pl-0.5">
          {view.bars.map((b) => (
            <div key={b.dayMs} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end" data-day-bar={b.total}
              title={`${b.date}: ${b.total ? fmtDuration(b.total) : 'nothing timed'}`}>
              <div className="w-full max-w-[24px] rounded-t-[4px] bg-band-hard" style={{ height: `${(b.total / top) * 100}%`, minHeight: b.total ? 2 : 0 }} />
            </div>
          ))}
        </div>
      </div>
      <div className="flex gap-[2px] pl-[38px] text-micro text-faint tabular" aria-hidden="true">
        {view.bars.map((b, i) => (
          <span key={b.dayMs} className={`min-w-0 flex-1 overflow-visible whitespace-nowrap text-center ${b.today ? 'font-semibold text-ink' : ''}`}>
            {b.today ? 'Today' : (view.bars.length - 1 - i) % 7 === 0 ? new Date(b.dayMs).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Focus a day</caption>
        <thead><tr><th>Day</th><th>Focus</th></tr></thead>
        <tbody>{view.bars.map((b) => <tr key={b.dayMs}><td>{b.date}</td><td>{fmtDuration(b.total)}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

/* When the focus happens: minutes by hour of the day over the four weeks, the strong hours in the accent and the rest
   recessive (one series: emphasis, no legend; the words say which hours). */
function HourBars({ view }: { view: NonNullable<ReturnType<typeof toReportView>> }) {
  const max = Math.max(1, ...view.hours.map((h) => h.min));
  return (
    <section className="grid gap-2" id="focus-report-hours" aria-label="When you focus">
      <h3 className="text-body font-semibold text-ink">When you focus</h3>
      <div className="flex h-24 items-end gap-[2px]" aria-hidden="true">
        {view.hours.map((h) => (
          <div key={h.hour} className="flex h-full min-w-0 flex-1 items-end justify-center" title={`${h.label}: ${h.min ? fmtDuration(h.min) : 'nothing'}`} data-hour={h.hour} data-hour-min={h.min}>
            <div className={`w-full max-w-[24px] rounded-t-[4px] ${h.strong ? 'bg-band-hard' : 'bg-rule'}`} style={{ height: h.min ? `${Math.max(3, (h.min / max) * 100)}%` : 0 }} />
          </div>
        ))}
      </div>
      <div className="flex gap-[2px] text-micro text-faint tabular" aria-hidden="true">
        {view.hours.map((h) => <span key={h.hour} className="min-w-0 flex-1 text-center">{h.hour % 3 === 0 ? String(h.hour).padStart(2, '0') : ''}</span>)}
      </div>
      <p className="text-small text-muted" id="focus-report-hours-words">{view.hoursWords}</p>
      <table className="sr-only">
        <caption>Minutes focused by hour of the day</caption>
        <tbody>{view.hours.map((h) => <tr key={h.hour}><td>{h.label}</td><td>{fmtDuration(h.min)}</td></tr>)}</tbody>
      </table>
    </section>
  );
}
