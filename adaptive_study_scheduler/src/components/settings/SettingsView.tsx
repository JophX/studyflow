import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, Download, Loader2, RotateCcw, Moon, Sun } from 'lucide-react';
import { callServer, getSystemSettingsBackend, saveSystemSettingsBackend, serverError, readCached } from '../../services/backendBridge';
import { useToast } from '../kit/Toast';
import {
  SettingGroup, SettingRow,
  toSettingGroups, changedDrafts, saveParams, resetParams, readSaveReply, inverseSave,
} from '../../services/settingsRegistry';
import { SETTINGS_SECTIONS, sectionOrder } from '../../services/settingsSections';
import { KINDS, Kind } from '../../services/kinds';
import { Page, Surface, SectionHeader } from '../kit/Surface';
import { Button, Segmented } from '../kit/Button';
import { HealthPanel } from '../HealthPanel';
import { setAiAdvanced, useAiAdvanced } from '../../services/aiAdvanced';
import { HARNESS_DEFAULT, harnessReachable, readHarnessBase, writeHarnessBase, normalizeHarnessUrl } from '../../services/harnessLink';

/* Settings (Era 3, Phase 1): one page, drawn from the planner's own registry (rules.js PARAM_REGISTRY), so no value is
   editable in two places and a fresh browser shows the server's values. The four legacy tabs and the browser-held
   WorkstationSettings object are gone; what they edited is here, under the registry's own rows and ranges.

   Sections are the registry's groups in the order a student reaches for them (settingsSections.ts). Technical groups
   and advanced rows sit under Advanced, with the data health check and the backup. Appearance is the only thing kept
   in this browser. The server judges every value and saves a batch atomically, so a refusal marks its own row and the
   drafts stay for the user to fix. The ids the browser smoke drives (#all-settings-panel, data-group, data-setting)
   are kept. */

/** "All-in is on: the day starts when you wake up." reads "The day starts when you wake up." under a row the section already
    says All-in has set aside. */
const liftedWords = (w: string) => { const t = String(w || '').replace(/^All-in is on:\s*/i, '').replace(/^Your pace sets the day:\s*/i, ''); return t.charAt(0).toUpperCase() + t.slice(1); };
/* set aside by All-in, or by the pace in force (Q103: the pace's hours are the day's limit) */
const byAllIn = (w: string | null) => /^All-in is on/i.test(String(w || ''));

export interface SettingsViewProps {
  onSaved?: () => void;
  isDarkMode: boolean;
  onSetDarkMode: (dark: boolean) => void;
  isFullWidth: boolean;
  onSetFullWidth: (full: boolean) => void;
  onOpenGroups?: () => void;
  onOpenTools?: () => void;
}

const inputCls = 'h-8 rounded-control border border-rule bg-surface px-2 text-small text-ink tabular disabled:opacity-60';

export const SettingsView: React.FC<SettingsViewProps> = ({ onSaved, isDarkMode, onSetDarkMode, isFullWidth, onSetFullWidth, onOpenGroups, onOpenTools }) => {
  const toast = useToast();
  const [groups, setGroups] = useState<SettingGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, unknown>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      // the same cached read App holds (speed): drawn at once, refreshed behind
      const res = await readCached('get_system_settings', {}, (fresh) => { if (!serverError(fresh)) setGroups(toSettingGroups(fresh)); });
      const err = serverError(res);
      if (err) { setLoadError(err); return; }
      setGroups(toSettingGroups(res));
    } catch (e: any) {
      setLoadError(e?.message || 'No answer from the planner.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const pending = useMemo(() => changedDrafts(rows, drafts), [rows, drafts]);
  const pendingCount = Object.keys(pending).length;
  const byId = useMemo(() => Object.fromEntries(groups.map((g) => [g.id, g])), [groups]);
  const order = useMemo(() => sectionOrder(groups.map((g) => g.id)), [groups]);

  const send = async (params: { policies: Record<string, unknown>; reset?: string[] }) => {
    setSaving(true);
    try {
      const out = readSaveReply(await saveSystemSettingsBackend(params));
      setRowErrors(out.rowErrors);
      setBanner({ ok: out.ok, text: out.message });
      if (out.savedKeys.length || out.resetKeys.length) {
        const done = new Set([...out.savedKeys, ...out.resetKeys]);
        const inverse = inverseSave(rows, [...out.savedKeys, ...out.resetKeys]);
        if (out.ok) {
          toast(out.message || 'Saved.', {
            undo: async () => {
              const back = readSaveReply(await saveSystemSettingsBackend(inverse));
              if (!back.ok) throw new Error(back.message);
              await load();
              onSaved?.();
              return 'Settings put back.';
            },
          });
        }
        setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !done.has(k))));
        await load();
        onSaved?.();
      }
    } catch (e: any) {
      setBanner({ ok: false, text: 'Not saved: ' + (e?.message || 'check the connection.') });
    } finally {
      setSaving(false);
    }
  };

  const setDraft = (store: string, v: unknown) => {
    setDrafts((d) => ({ ...d, [store]: v }));
    setRowErrors((e) => (e[store] ? { ...e, [store]: '' } : e));
    setBanner(null);
  };

  const valueOf = (row: SettingRow): unknown => (row.store && row.store in drafts ? drafts[row.store] : row.current);

  const control = (row: SettingRow) => {
    const v = valueOf(row);
    const disabled = !row.editable || saving;
    const store = row.store || row.key;
    if (row.control === 'toggle') {
      return (
        <button type="button" role="switch" aria-checked={!!v} aria-label={row.label} disabled={disabled} onClick={() => setDraft(store, !v)}
          className={`relative h-6 w-10 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50 ${v ? 'bg-ink' : 'bg-rule'}`}>
          {/* left-0: an absolute child of a button with no left starts from the button's centre, and the knob stood half outside the track when on (2026-10-02) */}
          <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-surface transition-transform ${v ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
        </button>
      );
    }
    if (row.control === 'time') {
      return <input type="time" aria-label={row.label} disabled={disabled} value={String(v ?? '')} onChange={(e) => setDraft(store, e.target.value)} className={inputCls} />;
    }
    if (row.control === 'select' && row.options) {
      return (
        <select aria-label={row.label} disabled={disabled} value={String(v ?? '')} onChange={(e) => setDraft(store, e.target.value)} className={inputCls}>
          {row.options.map((o) => <option key={String(o)} value={String(o)}>{String(o).replace(/_/g, ' ')}</option>)}
        </select>
      );
    }
    if (row.control === 'chips' && row.options) {
      return (
        <Segmented
          label={row.label}
          value={String(v)}
          options={row.options.map((o) => ({ value: String(o), label: `${o}${row.unit ? ' ' + row.unit : ''}` }))}
          onChange={(o) => setDraft(store, Number(o))}
        />
      );
    }
    return (
      <span className="flex items-center gap-1.5">
        <input type="number" aria-label={row.label} disabled={disabled} step={row.step}
          min={row.min ?? undefined} max={row.max ?? undefined}
          value={v === null || v === undefined ? '' : String(v)}
          onChange={(e) => setDraft(store, e.target.value)} className={`${inputCls} w-20`} />
        {row.unit && <span className="text-caption text-muted">{row.unit}</span>}
      </span>
    );
  };

  const rowView = (row: SettingRow) => {
    const err = row.store ? rowErrors[row.store] : '';
    const changed = !!row.store && row.store in pending;
    return (
      <li key={row.key} data-setting={row.store || row.key} className="grid gap-1 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-body font-medium text-ink">
              {row.label}
              {changed && <span className="h-1.5 w-1.5 rounded-full bg-attention" title="Changed, not saved yet" />}
              {!row.inForce && <span className="rounded-full bg-attention-soft px-2 text-caption font-semibold text-attention" title="The planner does not read this value yet, so changing it changes nothing.">Not in force</span>}
              {!row.editable && <span className="text-caption font-medium text-faint">Fixed</span>}
              {row.liftedBy && <span className="text-caption font-medium text-attention" data-lifted>{byAllIn(row.liftedBy) ? 'Set aside by All-in' : 'Set by your pace'}</span>}
            </p>
            {row.rangeLine && <p className="text-caption text-faint">{row.rangeLine}</p>}
            {/* what the planner uses instead while All-in is on (2026-10-01: "the hard limit no day may exceed" under 13.5 h days) */}
            {/* said once per section that it waits for All-in to be off (nine rows said it each, 2026-10-02) */}
            {row.liftedBy && <p className="text-caption text-muted" data-lifted-why>{liftedWords(row.liftedBy)}</p>}
          </div>
          <div className="flex items-center gap-1">
            {control(row)}
            {/* only where it would change something: a value stored equal to its default showed "back to the default" (2026-10-02) */}
            {row.editable && row.isSet && String(row.current).trim() !== String(row.def).trim() && (
              <button type="button" disabled={saving} title="Back to the default" aria-label={`Reset ${row.label} to its default`}
                onClick={() => { const r = resetParams(row); if (r.ok) send(r.params); }}
                className="rounded-control p-1.5 text-faint hover:bg-sunk hover:text-ink cursor-pointer disabled:opacity-50">
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        {row.note && <p className="text-small text-muted">{row.note}</p>}
        {row.storedRejection && <p className="text-small text-attention">The stored value is being ignored: {row.storedRejection}</p>}
        {err && <p className="text-small font-semibold text-over">{err}</p>}
      </li>
    );
  };

  const visibleRows = (g: SettingGroup, all: boolean) =>
    g.rows.filter((r) => all || !r.advanced || r.isSet || r.storedRejection || (r.store && rowErrors[r.store]));

  const groupView = (g: SettingGroup | undefined, all: boolean, title?: string, note?: string | null) => {
    if (!g) return null;
    const vis = visibleRows(g, all);
    if (!vis.length) return null;
    return (
      <Surface key={g.id} data-group={g.id} className="grid gap-1">
        <h3 className="text-title font-semibold text-ink">{title || g.title}</h3>
        {(note ?? g.note) && <p className="text-small text-muted">{note ?? g.note}</p>}
        {vis.some((r) => byAllIn(r.liftedBy)) && <p className="text-small text-attention" data-lifted-group>All-in is on, so the values set aside below wait. Turn All-in off and they apply again.</p>}
        <ul className="divide-y divide-rule">{vis.map(rowView)}</ul>
      </Surface>
    );
  };

  const downloadBackup = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const res = await callServer('export_backup', {});
      const err = serverError(res);
      if (err || !res?.backup) { setBackupMsg('No backup made: ' + (err || 'the planner sent nothing.')); return; }
      const blob = new Blob([res.backup], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `studyflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupMsg('Backup downloaded. Keep it: a data migration asks for its digest.');
    } catch (e: any) {
      setBackupMsg('No backup made: ' + (e?.message || 'check the connection.'));
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <Page id="settings-view" title="Settings" subtitle="How the planner behaves. Every value here is the one it plans with."
      right={(onOpenGroups || onOpenTools) ? <span className="flex gap-2">{onOpenGroups && <Button size="sm" id="settings-groups-btn" onClick={onOpenGroups}>Groups and buffers</Button>}{onOpenTools && <Button size="sm" id="settings-tools-btn" onClick={onOpenTools}>Engine and backup</Button>}</span> : undefined}>
      <div id="all-settings-panel" className="grid gap-4 pb-20">
        {banner && (
          <div role="status" className={`flex items-start gap-2 rounded-surface p-3 text-small ${banner.ok ? 'bg-ok-soft text-ok' : 'bg-over-soft text-over'}`}>
            {banner.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />} {banner.text}
          </div>
        )}
        {loading && groups.length === 0 && <p className="flex items-center gap-2 text-small text-muted"><Loader2 className="h-4 w-4 animate-spin" /> Reading your settings…</p>}
        {loadError && (
          <div className="flex items-start justify-between gap-2 rounded-surface bg-over-soft p-3 text-small text-over">
            <span className="flex items-start gap-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {loadError}</span>
            <Button size="sm" onClick={load}>Try again</Button>
          </div>
        )}

        {SETTINGS_SECTIONS.map((s) => (
          <React.Fragment key={s.id}>{s.groups.map((gid) => groupView(byId[gid], showAdvanced, s.groups.length === 1 ? s.title : undefined, s.groups.length === 1 ? s.note : undefined))}</React.Fragment>
        ))}

        <CalendarLegend />

        <Surface data-group="appearance" className="grid gap-3">
          <h3 className="text-title font-semibold text-ink">Appearance</h3>
          <p className="text-small text-muted">Kept in this browser only.</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-medium text-ink">Theme</span>
            <Segmented label="Theme" value={isDarkMode ? 'dark' : 'light'} onChange={(v) => onSetDarkMode(v === 'dark')}
              options={[{ value: 'light', label: <span className="flex items-center gap-1"><Sun className="h-3 w-3" />Light</span> }, { value: 'dark', label: <span className="flex items-center gap-1"><Moon className="h-3 w-3" />Dark</span> }]} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-medium text-ink">Layout width</span>
            <Segmented label="Layout width" value={isFullWidth ? 'full' : 'standard'} onChange={(v) => onSetFullWidth(v === 'full')}
              options={[{ value: 'standard', label: 'Standard' }, { value: 'full', label: 'Full width' }]} />
          </div>
        </Surface>

        <StudyAppSetting />
        <AiAdvancedSetting />

        <section className="grid gap-3" id="settings-advanced">
          <button type="button" onClick={() => setShowAdvanced((v) => !v)} aria-expanded={showAdvanced} id="settings-advanced-toggle"
            className="flex items-center gap-2 justify-self-start rounded-control px-1 py-1 text-small font-semibold text-muted hover:text-ink cursor-pointer">
            <ChevronDown className={`h-4 w-4 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
            {showAdvanced ? 'Hide advanced' : 'Advanced: placement weights, triage, assumed hours, data health, backup'}
          </button>
          {showAdvanced && (
            <div className="grid gap-4">
              {order.advanced.map((gid) => groupView(byId[gid], true))}
              <Surface data-group="health" className="grid gap-2">
                <SectionHeader title="Data health" />
                <HealthPanel onRepaired={onSaved} />
              </Surface>
              <Surface data-group="backup" className="grid gap-2">
                <h3 className="text-title font-semibold text-ink">Backup</h3>
                <p className="text-small text-muted">Everything the planner has stored (tasks, blocks, courses, settings) as one file.</p>
                <div className="flex flex-wrap items-center gap-3">
                  <Button id="settings-backup-btn" onClick={downloadBackup} busy={backupBusy} icon={<Download className="h-4 w-4" />}>Download a backup</Button>
                  {backupMsg && <span className="text-small text-muted">{backupMsg}</span>}
                </div>
              </Surface>
            </div>
          )}
        </section>
      </div>

      {pendingCount > 0 && (
        <div className="fixed inset-x-0 bottom-16 z-40 flex justify-center px-4 lg:bottom-4" id="settings-save-bar">
          <div className="flex items-center gap-3 rounded-surface border border-rule bg-surface px-4 py-2.5 shadow-overlay">
            <span className="text-small text-ink">{pendingCount} unsaved change{pendingCount === 1 ? '' : 's'}</span>
            <Button variant="quiet" size="sm" onClick={() => { setDrafts({}); setRowErrors({}); }} disabled={saving}>Discard</Button>
            <Button id="all-settings-save-btn" variant="primary" size="sm" busy={saving} onClick={() => send(saveParams(pending))}>Save</Button>
          </div>
        </div>
      )}
    </Page>
  );
};

/* The local study app ("harness"): where "Study in the harness" points. A per-device preference kept in this browser like
   the theme (services/harnessLink.ts), saved as it is edited; empty puts the default back, the switch hides the link. */
const StudyAppSetting: React.FC = () => {
  const [on, setOn] = useState(() => readHarnessBase() !== null);
  const [text, setText] = useState(() => readHarnessBase() || HARNESS_DEFAULT);
  const bad = on && text.trim() !== '' && !normalizeHarnessUrl(text);
  const change = (v: string) => { setText(v); if (!v.trim() || normalizeHarnessUrl(v)) writeHarnessBase(v); };
  const [reach, setReach] = useState<'idle' | 'testing' | 'yes' | 'no'>('idle');
  const test = async () => { setReach('testing'); setReach((await harnessReachable(readHarnessBase())) ? 'yes' : 'no'); };
  const toggle = () => { const next = !on; setOn(next); if (next) writeHarnessBase(text); else writeHarnessBase(null); };
  return (
    <Surface data-group="study-app" className="grid gap-3">
      <h3 className="text-title font-semibold text-ink">Study app address</h3>
      <p className="text-small text-muted">Where the "Study in the study app" links open. On the computer that runs the study app, leave it as {HARNESS_DEFAULT}. On a phone or another computer, type the address of the computer that runs it (for example http://my-pc:3000). Each browser keeps its own address.</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-body font-medium text-ink">Show the link</span>
        <button type="button" role="switch" aria-checked={on} aria-label="Show the study app link" id="settings-harness-toggle" onClick={toggle}
          className={`relative h-6 w-10 shrink-0 rounded-full transition-colors cursor-pointer ${on ? 'bg-ink' : 'bg-rule'}`}>
          <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-surface transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
        </button>
      </div>
      {on && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="settings-harness-url" className="text-body font-medium text-ink">Study app address</label>
          <input id="settings-harness-url" type="url" inputMode="url" value={text} placeholder={HARNESS_DEFAULT} onChange={(e) => change(e.target.value)}
            className={`${inputCls} w-64 max-w-full`} aria-invalid={bad} />
        </div>
      )}
      {on && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={test} disabled={reach === 'testing'} id="settings-harness-test" className="h-8 rounded-control border border-rule px-3 text-small text-ink cursor-pointer disabled:opacity-40">{reach === 'testing' ? 'Checking…' : 'Check the address'}</button>
          {reach === 'yes' && <span className="text-small text-ink" data-harness-reach="yes">The study app answered.</span>}
          {reach === 'no' && <span className="text-small text-over" data-harness-reach="no">The study app did not answer at this address. Is it running, and is this the right computer?</span>}
        </div>
      )}
      {bad && <p className="text-small text-over">That is not a web address (http:// or https://), so the last good one is still used.</p>}
    </Surface>
  );
};

/* ADVANCED: AI COPY-PASTE. Off: no "Your AI", no "Update with AI", no copy-the-prompt or paste-the-answer steps anywhere
   (services/aiAdvanced.ts). On: all of them, exactly as they were. */
const AiAdvancedSetting: React.FC = () => {
  const on = useAiAdvanced();
  return (
    <Surface data-group="ai-advanced" className="grid gap-3">
      <h3 className="text-title font-semibold text-ink">Advanced: AI copy-paste</h3>
      <p className="text-small text-muted">The study app does this now. Turn this on to bring back the buttons that copy a prompt for a chat assistant (Your AI, Update with AI, Paste a plan, the course set-up steps) and paste its answer back. Kept in this browser only.</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-body font-medium text-ink">Show AI copy-paste</span>
        <button type="button" role="switch" aria-checked={on} aria-label="Show AI copy-paste" id="settings-ai-advanced-toggle" onClick={() => setAiAdvanced(!on)}
          className={`relative h-6 w-10 shrink-0 rounded-full transition-colors cursor-pointer ${on ? 'bg-ink' : 'bg-rule'}`}>
          <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-surface transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
        </button>
      </div>
    </Surface>
  );
};

/* What each colour means, on this screen and on the calendar: the same eight slots. */
const CalendarLegend: React.FC = () => {
  const order: Kind[] = ['class', 'study', 'prep', 'catchup', 'examprep', 'exam', 'rest', 'done'];
  return (
    <Surface data-group="calendar-colours" className="grid gap-2">
      <h3 className="text-title font-semibold text-ink">Colours</h3>
      <p className="text-small text-muted">Colour means what a thing is, here and in your Google Calendar. The course is the small chip and the start of the calendar title.</p>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4">
        {order.map((k) => (
          <li key={k} className="flex items-center gap-2 text-small text-ink">
            <span className="h-3 w-3 shrink-0 rounded-xs" style={{ backgroundColor: KINDS[k].hex }} />
            {KINDS[k].label === 'Pre-read' ? 'Pre-read, review' : KINDS[k].label === 'Exam' ? 'Exam, deadline' : KINDS[k].label}
          </li>
        ))}
      </ul>
    </Surface>
  );
};
