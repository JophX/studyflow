import React, { useRef, useState } from 'react';
import { Activity, Download, Upload, RefreshCw } from 'lucide-react';
import { callServer, serverError } from '../../services/backendBridge';
import { Sheet } from '../kit/Sheet';
import { Button } from '../kit/Button';
import { HealthPanel } from '../HealthPanel';

/* Engine and backup (the old engine diagnostics and cloud sync, redrawn on the kit, with the invented device list
   and pairing code gone). What is real stays: a dry run of the planner that changes nothing, a fresh read of the
   server's state, the data health check with its previewed repair, and a JSON snapshot to download or bring back. */

export const ToolsSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  initial?: 'engine' | 'backup';
  snapshot: () => unknown;
  onImport: (json: string) => void;
  onRefresh: () => void;
}> = (p) => {
  const [busy, setBusy] = useState<'' | 'dry' | 'refresh'>('');
  const [out, setOut] = useState<{ ok: boolean; text: string; raw?: unknown } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const bridge = typeof window !== 'undefined' && !!(window as any).google?.script?.run;

  const dry = async () => {
    setBusy('dry');
    try {
      const res = await callServer('schedule_dry_run', {});
      const err = serverError(res);
      const placed = res?.placed ?? res?.blocksPlaced ?? res?.scheduled ?? (Array.isArray(res?.blocks) ? res.blocks.length : undefined);
      setOut(err ? { ok: false, text: 'The dry run failed: ' + err, raw: res } : { ok: true, text: `The planner ran without writing anything${placed != null ? ` and would place ${placed} block${placed === 1 ? '' : 's'}` : ''}.`, raw: res });
    } catch (e: any) {
      setOut({ ok: false, text: 'No answer: ' + (e?.message || 'check the connection.') });
    } finally { setBusy(''); }
  };
  const refresh = async () => {
    setBusy('refresh');
    try {
      const res = await callServer('force_refresh_cockpit', {});
      const err = serverError(res);
      setOut(err ? { ok: false, text: 'Not refreshed: ' + err } : { ok: true, text: 'Read the latest state from the server.' });
      if (!err) p.onRefresh();
    } catch (e: any) {
      setOut({ ok: false, text: 'No answer: ' + (e?.message || 'check the connection.') });
    } finally { setBusy(''); }
  };
  const download = () => {
    const blob = new Blob([JSON.stringify(p.snapshot(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `studyflow-snapshot-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Sheet open={p.open} onClose={p.onClose} id="tools-sheet" title="Engine and backup" wide>
      <div className="grid gap-5">
        <section className="grid gap-2" id="tools-engine">
          <h3 className="flex items-center gap-1.5 text-small font-semibold text-ink"><Activity className="h-4 w-4 text-muted" />Engine</h3>
          <p className="text-caption text-muted">Connected through {bridge ? 'Apps Script' : 'the development server'}.</p>
          <div className="flex flex-wrap gap-2">
            <Button id="tools-dry-run" busy={busy === 'dry'} onClick={dry}>Dry run the planner</Button>
            <Button id="tools-refresh" busy={busy === 'refresh'} icon={<RefreshCw className="h-4 w-4" />} onClick={refresh}>Refresh from server</Button>
          </div>
          {out && (
            <div className={`grid gap-1 rounded-control px-3 py-2 text-small ${out.ok ? 'bg-sunk text-ink' : 'bg-attention-soft text-attention'}`}>
              <p>{out.text}</p>
              {out.raw !== undefined && (
                <details><summary className="cursor-pointer text-caption text-muted">Full reply</summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap text-micro text-muted">{JSON.stringify(out.raw, null, 2)}</pre>
                </details>
              )}
            </div>
          )}
        </section>

        <section className="grid gap-2 border-t border-rule pt-4">
          <h3 className="text-small font-semibold text-ink">Data health</h3>
          <HealthPanel onRepaired={p.onRefresh} />
        </section>

        <section className="grid gap-2 border-t border-rule pt-4" id="tools-backup">
          <h3 className="text-small font-semibold text-ink">Snapshot</h3>
          <p className="text-caption text-muted">Download everything as JSON. Bringing a snapshot back adds the open work it has that is not here yet; it never deletes.</p>
          <div className="flex flex-wrap gap-2">
            <Button id="tools-export" icon={<Download className="h-4 w-4" />} onClick={download}>Download snapshot</Button>
            <Button id="tools-import" icon={<Upload className="h-4 w-4" />} onClick={() => file.current?.click()}>Bring one back</Button>
            <input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              f.text().then(p.onImport);
              e.target.value = '';
            }} />
          </div>
        </section>
      </div>
    </Sheet>
  );
};
