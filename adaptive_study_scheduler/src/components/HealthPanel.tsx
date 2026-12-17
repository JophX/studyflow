import React, { useState } from 'react';
import { Loader2, ShieldCheck, AlertTriangle, AlertCircle, Info, Wrench } from 'lucide-react';
import { callServer } from '../services/backendBridge';
import {
  HealthReport, RepairPlan, RepairChoice,
  toHealthReport, dryRunParams, toRepairPlan, applyParams, toRepairResult,
} from '../services/healthCheck';

/* The Health tab (P7-5): is the stored data consistent, and what would a repair do? The check is a pure read. The
 * repair runs as a dry run first and shows its plan; the real repair is offered only for that plan, behind an explicit
 * confirm. Everything the tab decides lives in services/healthCheck.ts; this file only draws it. */
interface HealthPanelProps {
  onRepaired?: () => void;
}

const SEV_ICON = {
  error: <AlertCircle className="h-3.5 w-3.5 shrink-0 text-over" />,
  warn: <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-attention" />,
  info: <Info className="h-3.5 w-3.5 shrink-0 text-faint" />,
};

const btn = 'flex h-8 items-center gap-1.5 rounded-control px-3 text-small font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
const PRIMARY = 'bg-ink text-on-ink hover:opacity-90';
const SECONDARY = 'border border-rule bg-surface text-ink hover:bg-sunk';
const DANGER = 'bg-over text-on-ink hover:opacity-90';

export const HealthPanel: React.FC<HealthPanelProps> = ({ onRepaired }) => {
  const [report, setReport] = useState<HealthReport | null>(null);
  const [plan, setPlan] = useState<RepairPlan | null>(null);
  const [choice, setChoice] = useState<RepairChoice>({ purgeDangling: false });
  const [busy, setBusy] = useState<'scan' | 'dry' | 'apply' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const runScan = async () => {
    setBusy('scan');
    try { setReport(toHealthReport(await callServer('integrity_scan', {}))); }
    catch (err: any) { setReport(toHealthReport({ status: 'error', message: err?.message })); }
    finally { setBusy(null); }
  };

  const runDry = async () => {
    setBusy('dry'); setResult(null); setConfirming(false);
    try { setPlan(toRepairPlan(await callServer('repair_integrity', dryRunParams(choice)), choice)); }
    catch (err: any) { setPlan(toRepairPlan({ status: 'error', message: err?.message }, choice)); }
    finally { setBusy(null); }
  };

  const runApply = async () => {
    const go = applyParams(plan, choice);
    if (!go.ok) { setResult({ ok: false, message: go.message }); return; }
    setBusy('apply'); setConfirming(false);
    try {
      const out = toRepairResult(await callServer('repair_integrity', go.params));
      setResult(out);
      if (out.ok) { setPlan(null); onRepaired?.(); await runScan(); }
    } catch (err: any) {
      setResult(toRepairResult({ status: 'error', message: err?.message }));
    } finally { setBusy(null); }
  };

  const canApply = applyParams(plan, choice).ok;

  return (
    <div id="health-panel" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-small text-muted">Checks that every stored record is reachable and points at something real. The check changes nothing.</p>
        <button type="button" id="health-scan-btn" onClick={runScan} disabled={!!busy} className={`${btn} ${PRIMARY}`}>
          {busy === 'scan' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Run the check
        </button>
      </div>

      {report && !report.ok && <p className="rounded-control bg-over-soft p-3 text-small text-over">{report.message}</p>}
      {report && report.ok && (
        <div>
          <p className={`text-small font-semibold ${report.clean ? 'text-ok' : 'text-ink'}`}>{report.message}</p>
          {report.rows.length > 0 && (
            <ul className="mt-2 divide-y divide-rule rounded-control border border-rule">
              {report.rows.map((r, i) => (
                <li key={r.code + r.key + i} className="flex items-start gap-2 px-3 py-2 text-small">
                  {SEV_ICON[r.severity]}
                  <div className="min-w-0">
                    <p className="text-ink">{r.what}</p>
                    <p className="break-all font-mono text-caption text-faint">{r.key}{r.detail ? ` · ${r.detail}` : ''}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {report && report.ok && !report.clean && (
        <div className="space-y-3 rounded-surface border border-rule p-4">
          <h4 className="flex items-center gap-1.5 text-small font-semibold text-ink"><Wrench className="h-3.5 w-3.5" /> Repair</h4>
          <label className="flex cursor-pointer items-center gap-2 text-small text-ink">
            <input type="checkbox" checked={choice.purgeDangling}
              onChange={(e) => { setChoice({ purgeDangling: e.target.checked }); setConfirming(false); }} />
            Also delete records that point at nothing (a task under an unknown course is never deleted)
          </label>
          <button type="button" id="health-dry-btn" onClick={runDry} disabled={!!busy} className={`${btn} ${SECONDARY}`}>
            {busy === 'dry' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Show what a repair would do
          </button>
          {plan && (
            <div className="text-small">
              <p className={plan.ok ? 'text-ink' : 'text-over'}>{plan.message}</p>
              {[...plan.steps, ...plan.residue].length > 0 && (
                <ul className="mt-1.5 list-disc space-y-0.5 break-all pl-4 font-mono text-caption text-muted">
                  {[...plan.steps, ...plan.residue].map((s, i) => <li key={i}>{s}</li>)}
                </ul>
              )}
            </div>
          )}
          {canApply && !confirming && (
            <button type="button" id="health-apply-btn" onClick={() => setConfirming(true)} disabled={!!busy} className={`${btn} ${DANGER}`}>
              Repair now
            </button>
          )}
          {canApply && confirming && (
            <div className="flex flex-wrap items-center gap-2 rounded-control bg-over-soft p-2 text-small text-over">
              This changes stored data. Carry out the plan above?
              <button type="button" id="health-confirm-btn" onClick={runApply} disabled={!!busy} className={`${btn} ${DANGER}`}>
                {busy === 'apply' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Yes, repair
              </button>
              <button type="button" onClick={() => setConfirming(false)} className={`${btn} ${SECONDARY}`}>Cancel</button>
            </div>
          )}
          {result && <p className={`text-small font-semibold ${result.ok ? 'text-ok' : 'text-over'}`}>{result.message}</p>}
        </div>
      )}
    </div>
  );
};
