import React, { useEffect, useState } from 'react';
import { callServer, readCached, serverReplyVerdict } from '../../services/backendBridge';
import { Button } from '../kit/Button';
import { Select } from '../kit/Field';
import { useToast } from '../kit/Toast';

/* "What is this?" on any calendar item. The app guesses what an item is from its title; the student's word outranks
   the guess everywhere (triage.js set_item_kind): how it is coloured, whether it is prepared for, and whether it is
   an exam the planner works back from. One answer covers every date the same title comes back. The change is
   previewed (an exam's preparation goes when it stops being one) and can be undone. */

interface Kinds { kindId: string | null; by: 'you' | 'classifier'; kinds: { id: string; name: string; isExam: boolean }[] }

export const ItemKindPanel: React.FC<{ title: string; eventId?: string; onChanged?: () => void }> = ({ title, eventId, onChanged }) => {
  const toast = useToast();
  const [k, setK] = useState<Kinds | null>(null);
  const [want, setWant] = useState<string>('');
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => callServer('get_item_kind', { title }).then((r) => { if (r && r.status === 'success') { setK(r); setWant(r.kindId || ''); } }).catch(() => {});
  // opening: the last answer at once (then fresh); after a change here: load() asks the server
  useEffect(() => {
    const apply = (r: any) => { if (r && r.status === 'success') { setK(r); setWant(r.kindId || ''); } };
    readCached('get_item_kind', { title }, apply).then(apply).catch(() => {});
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps
  /* FAST (2026-09-28: "there is a confirm button but it takes forever to appear"). The panel is there at once, the
     menu as soon as the kinds arrive, and the Change button the moment a kind is picked: what the change will do is
     asked of the server alongside and shown when it answers, instead of the button waiting for it. */
  if (!k) return (
    <div className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" id="item-kind-panel" data-loading>
      <span className="text-small font-semibold text-ink">What is this?</span>
      <span className="text-caption text-muted">Reading what the app thinks it is…</span>
    </div>
  );
  const name = (id: string | null) => (k.kinds.find((x) => x.id === id) || { name: id || '?' }).name;

  const ask = (kindId: string | null) => {
    setWant(kindId || '');
    if (kindId === k.kindId) { setPreview(null); return; }
    setPreview('');
    callServer('set_item_kind', { title, eventId, kindId }).then((r: any) => {
      // never silent: a refused change says why, and the menu goes back to what it is
      if (!r || r.status !== 'preview') {
        toast('Could not change it: ' + ((r && (r.message || r.error)) || 'no answer from the server') + '.', { tone: 'warn', duration: 8000 });
        setWant(k.kindId || ''); setPreview(null); return;
      }
      setPreview(r.message ? r.message.replace(/^PREVIEW, nothing was changed\.\s*/, '') : '');
    }).catch(() => { /* the change itself still says whether it worked */ });
  };
  const apply = async (kindId: string | null) => {
    setBusy(true);
    try {
      const r = await callServer('set_item_kind', { title, eventId, kindId, confirm: true });
      const v = serverReplyVerdict(r);
      if (!v.ok) { toast(v.message, { tone: 'warn', duration: 8000 }); return; }
      const undo = r.undo;
      toast(kindId ? `“${title}” is ${name(kindId)} now.` : 'The app decides what it is again.', undo ? {
        undo: async () => { await callServer(undo.action, undo.params); await load(); onChanged && onChanged(); return 'Back as it was.'; },
      } : {});
      setPreview(null);
      await load();
      onChanged && onChanged();
    } finally { setBusy(false); }
  };

  return (
    <div className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" id="item-kind-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-small font-semibold text-ink">What is this?</span>
        <Select aria-label="What is this?" className="w-auto" value={want} disabled={busy} onChange={(e) => ask(e.target.value || null)} data-item-kind>
          {k.kinds.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </Select>
        <span className="text-caption text-muted">{k.by === 'you' ? 'you said so' : 'the app’s guess from the title'}</span>
        {k.by === 'you' && <button type="button" className="text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline cursor-pointer" onClick={() => apply(null)} disabled={busy}>Let the app decide</button>}
      </div>
      {preview !== null && want && want !== k.kindId && (
        <div className="grid gap-2">
          <p className="text-small text-ink" data-kind-preview>{preview || `It becomes ${name(want)}. Checking what that changes…`}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" busy={busy} onClick={() => apply(want)} data-kind-apply>Change it</Button>
            <Button size="sm" variant="quiet" onClick={() => { setWant(k.kindId || ''); setPreview(null); }}>Keep it</Button>
          </div>
        </div>
      )}
    </div>
  );
};
