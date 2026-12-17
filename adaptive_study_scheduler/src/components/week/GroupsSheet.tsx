import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Search } from 'lucide-react';
import type { Course } from '../../types';
import { callServer, serverError, readCached } from '../../services/backendBridge';
import { Sheet } from '../kit/Sheet';
import { Button, Segmented } from '../kit/Button';
import { Field, Input, Select } from '../kit/Field';
import { EmptyState } from '../kit/Surface';

/* Groups (the old container and buffer studio, redrawn on the kit and wired to the server).

   A group is a set of calendar events, picked by words in their title and optionally a course, that share
   preparation rules: whether there is a pre-read and a review, and how long each is. The server keeps the groups
   (get_containers, save_container, delete_container) and says which rules it stored, which equal the default, and
   which it refused; this sheet shows that answer instead of assuming the save landed. "Which group?" asks the
   server's own resolver where an event title would land. */

interface Group { id: string; name?: string; courseFilter?: string; matchTokens?: string[]; rules?: Record<string, unknown>; isBuiltin?: boolean }
interface Draft { id?: string; name: string; words: string; course: string; hasPreread: 'on' | 'off' | 'default'; prereadMins: string; hasReview: 'on' | 'off' | 'default'; reviewMins: string }

const toDraft = (g?: Group): Draft => {
  const r = g?.rules || {};
  const tri = (v: unknown): Draft['hasPreread'] => (v === true ? 'on' : v === false ? 'off' : 'default');
  return {
    id: g?.id, name: g?.name || '', words: (g?.matchTokens || []).join(', '), course: g?.courseFilter || '',
    hasPreread: tri(r.hasPreread), prereadMins: r.prereadMins != null ? String(r.prereadMins) : '',
    hasReview: tri(r.hasReview), reviewMins: r.reviewMins != null ? String(r.reviewMins) : '',
  };
};

export const GroupsSheet: React.FC<{ open: boolean; onClose: () => void; courses: Course[]; onChanged: () => void; toast: (m: string, o?: any) => void }> = (p) => {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [err, setErr] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState('');
  const [probeOut, setProbeOut] = useState('');

  const applyGroups = (res: any) => {
    const e = serverError(res);
    if (e) { setErr(e); return; }
    setGroups((res?.containers || []).filter((g: Group) => g && g.id && g.id !== 'root'));
  };
  const load = () => readCached('get_containers', {}, applyGroups).then(applyGroups)
    .catch((e) => setErr(e?.message || 'Could not load the groups.'));
  useEffect(() => { if (p.open) { setErr(''); load(); } }, [p.open]);

  const save = async () => {
    if (!draft || !draft.name.trim()) return;
    setBusy(true);
    const rules: Record<string, unknown> = {};
    if (draft.hasPreread !== 'default') rules.hasPreread = draft.hasPreread === 'on';
    if (draft.hasReview !== 'default') rules.hasReview = draft.hasReview === 'on';
    if (draft.prereadMins) rules.prereadMins = Number(draft.prereadMins);
    if (draft.reviewMins) rules.reviewMins = Number(draft.reviewMins);
    const matchTokens = draft.words.split(',').map((w) => w.trim()).filter(Boolean);
    try {
      const res = await callServer('save_container', { ...(draft.id ? { id: draft.id } : {}), name: draft.name.trim(), matchTokens, courseFilter: draft.course || undefined, rules });
      const e = serverError(res);
      if (e) { p.toast('Not saved: ' + e, { tone: 'warn' }); return; }
      const refused = Object.entries(res?.refusedSettings || {}).map(([k, why]) => `${k}: ${why}`);
      const same = Object.keys(res?.unchangedSettings || {});
      p.toast(refused.length ? `Saved, but not ${refused.join('; ')}` : same.length ? `Saved. ${same.join(', ')} equal${same.length === 1 ? 's' : ''} the default, so it keeps following it.` : `Saved ${draft.name.trim()}.`, refused.length ? { tone: 'warn', duration: 8000 } : {});
      setDraft(null);
      await load();
      p.onChanged();
    } catch (e: any) {
      p.toast('Not saved: ' + (e?.message || 'check the connection.'), { tone: 'warn' });
    } finally { setBusy(false); }
  };

  const remove = async (g: Group) => {
    setBusy(true);
    try {
      const res = await callServer('delete_container', { id: g.id, confirm: true });
      const e = serverError(res);
      p.toast(e ? 'Not removed: ' + e : `Removed ${g.name || g.id}. Its events follow the other rules now.`, e ? { tone: 'warn' } : {});
      if (!e) { setDraft(null); await load(); p.onChanged(); }
    } finally { setBusy(false); }
  };

  const which = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!probe.trim()) return;
    const res = await callServer('resolve_event_scope_chain', { summary: probe.trim() }).catch(() => null);
    const leaf = res?.leafContainer;
    const name = leaf ? (groups || []).find((g) => g.id === (leaf.id || leaf))?.name || leaf.name || leaf.id || String(leaf) : null;
    setProbeOut(name ? `“${probe.trim()}” falls in ${name}.` : `“${probe.trim()}” falls in no group, so the course and global rules apply.`);
  };

  const d = draft;
  const set = (patch: Partial<Draft>) => setDraft((x) => (x ? { ...x, ...patch } : x));
  return (
    <Sheet open={p.open} onClose={p.onClose} id="groups-sheet" title="Groups and buffers" subtitle="Events that share preparation rules, picked by words in their title." wide>
      {d ? (
        <div className="grid gap-4" id="group-editor">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="group-name"><Input id="group-name" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Datorsal sessions" disabled={!!groups?.find((g) => g.id === d.id)?.isBuiltin} /></Field>
            <Field label="Course" htmlFor="group-course" hint="Optional">
              <Select id="group-course" value={d.course} onChange={(e) => set({ course: e.target.value })}>
                <option value="">Any course</option>
                {p.courses.map((c) => <option key={c.id} value={c.code}>{c.code}{c.name ? ` · ${c.name}` : ''}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Words in the title" htmlFor="group-words" hint="Comma separated. With none, the group holds only events you put in it by hand.">
            <Input id="group-words" value={d.words} onChange={(e) => set({ words: e.target.value })} placeholder="datorsal, workshop, lab" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Field label="Pre-read"><Segmented label="Pre-read" value={d.hasPreread} onChange={(v) => set({ hasPreread: v })} options={[{ value: 'default', label: 'Default' }, { value: 'on', label: 'Yes' }, { value: 'off', label: 'No' }]} /></Field>
              <Input type="number" min={5} max={240} step={5} aria-label="Pre-read minutes" placeholder="Minutes (default)" value={d.prereadMins} disabled={d.hasPreread === 'off'} onChange={(e) => set({ prereadMins: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Field label="Review"><Segmented label="Review" value={d.hasReview} onChange={(v) => set({ hasReview: v })} options={[{ value: 'default', label: 'Default' }, { value: 'on', label: 'Yes' }, { value: 'off', label: 'No' }]} /></Field>
              <Input type="number" min={5} max={240} step={5} aria-label="Review minutes" placeholder="Minutes (default)" value={d.reviewMins} disabled={d.hasReview === 'off'} onChange={(e) => set({ reviewMins: e.target.value })} />
            </div>
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            {d.id && !groups?.find((g) => g.id === d.id)?.isBuiltin
              ? <Button variant="quiet" className="text-over" icon={<Trash2 className="h-4 w-4" />} busy={busy} onClick={() => remove(groups!.find((g) => g.id === d.id)!)}>Remove group</Button> : <span />}
            <span className="flex gap-2">
              <Button variant="quiet" onClick={() => setDraft(null)}>Back</Button>
              <Button variant="primary" busy={busy} disabled={!d.name.trim()} onClick={save}>Save</Button>
            </span>
          </div>
        </div>
      ) : (
        <div className="grid gap-4">
          {err && <p className="rounded-control bg-attention-soft px-3 py-2 text-small text-attention">{err}</p>}
          {groups === null && !err && <p className="text-small text-muted">Loading…</p>}
          {groups && groups.length === 0 && <EmptyState title="No groups yet" detail="Make one to give, say, every lab a 20-minute prep and no review." />}
          {groups && groups.length > 0 && (
            <ul className="grid divide-y divide-rule rounded-control border border-rule" id="groups-list">
              {groups.map((g) => {
                const r = g.rules || {};
                const bits = [
                  r.hasPreread === false ? 'no pre-read' : r.prereadMins != null ? `pre-read ${r.prereadMins} min` : null,
                  r.hasReview === false ? 'no review' : r.reviewMins != null ? `review ${r.reviewMins} min` : null,
                ].filter(Boolean);
                return (
                  <li key={g.id}>
                    <button type="button" onClick={() => setDraft(toDraft(g))} className="grid w-full gap-0.5 px-3 py-2.5 text-left hover:bg-sunk cursor-pointer">
                      <span className="text-small font-medium text-ink">{g.name || g.id}{g.courseFilter ? ` · ${g.courseFilter}` : ''}{g.isBuiltin ? <span className="text-faint"> · built in</span> : null}</span>
                      <span className="text-caption text-muted">{(g.matchTokens || []).length ? `“${(g.matchTokens || []).join('”, “')}”` : 'Hand-picked events'}{bits.length ? ` · ${bits.join(', ')}` : ''}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <Button className="justify-self-start" icon={<Plus className="h-4 w-4" />} onClick={() => setDraft(toDraft())}>New group</Button>
          <form onSubmit={which} className="grid gap-2 border-l-2 border-rule pl-4 py-0.5" id="groups-which">
            <p className="text-small font-semibold text-ink">Which group would an event fall in?</p>
            <div className="flex gap-2">
              <Input value={probe} onChange={(e) => { setProbe(e.target.value); setProbeOut(''); }} placeholder="Type an event title, e.g. Datorsal 3" aria-label="Event title" />
              <Button type="submit" icon={<Search className="h-4 w-4" />} disabled={!probe.trim()}>Check</Button>
            </div>
            {probeOut && <p className="text-small text-muted">{probeOut}</p>}
          </form>
        </div>
      )}
    </Sheet>
  );
};
