import React, { useEffect, useState } from 'react';
import type { TaskItem } from '../../types';
import { Button } from '../kit/Button';
import { Input } from '../kit/Field';
import { fmtDaysLeft } from '../../services/todayModel';

type Update = (taskId: string, params: Record<string, unknown>, okMsg: string) => Promise<boolean>;

/* ONE DATE EDITOR FOR EVERY PIECE OF WORK (2026-09-27; the student: "a date is shown, clicking it deletes it, a date I
   add does not persist"). Work only offered a date form for work whose date was assumed, and it opened empty. This
   shows the date the work has now, in a field seeded with it (local time), saves a new one (update_task dueAtMs; for
   an item linked to a passport the server writes the item too, so the passport never overwrites it), or says there is
   no fixed date (planned as soon as there is room). It stays open and says "Saved" after a save. An exam's date is its
   sitting, from the timetable: shown, not edited here. */

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const DueEditor: React.FC<{ t: TaskItem; nowMs: number; onUpdate: Update }> = ({ t, nowMs, onUpdate }) => {
  const dueMs = new Date(t.dueDate).getTime();
  const has = isFinite(dueMs) && !t.dueAssumed;
  const overdue = has && dueMs < nowMs;
  const [value, setValue] = useState(has ? toLocalInput(dueMs) : '');
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => { if (!typing) setValue(has ? toLocalInput(dueMs) : ''); }, [dueMs, has, typing]);

  if (t.category === 'exam') {
    return (
      <p className="text-caption text-muted" id={`due-edit-${t.id}`}>
        {has ? <>Sitting: <span className="font-medium text-ink">{new Date(dueMs).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> (from your timetable).</> : 'No sitting date yet.'}
      </p>
    );
  }

  const save = async (params: Record<string, unknown>, msg: string) => {
    setBusy(true);
    const ok = await onUpdate(t.id, params, msg);
    setBusy(false);
    setTyping(false);
    setSaved(ok ? 'Saved ✓' : null);
  };
  const unchanged = has && value === toLocalInput(dueMs);

  return (
    <div className="grid gap-1.5 text-caption" id={`due-edit-${t.id}`}>
      <p className={overdue ? 'font-medium text-over' : 'text-muted'} data-due-state>
        {!has ? 'No fixed date: planned as soon as there is room.'
          : overdue ? `Overdue since ${new Date(dueMs).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}: planned as soon as possible until it is done.`
            : <>Due <span className="font-medium text-ink">{new Date(dueMs).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> ({fmtDaysLeft((dueMs - nowMs) / 86400000)}).</>}
      </p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
        e.preventDefault();
        const ms = new Date(value).getTime();
        if (!value || !isFinite(ms)) return;
        save({ dueAtMs: ms }, `Due ${new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. The plan is being updated.`);
      }}>
        <label htmlFor={`due-${t.id}`} className="text-ink">{has ? 'Change the date' : 'Give it a date'}</label>
        <Input id={`due-${t.id}`} type="datetime-local" value={value} onChange={(e) => { setTyping(true); setSaved(null); setValue(e.target.value); }} className="h-8 w-auto" />
        <Button type="submit" size="sm" variant="primary" busy={busy} disabled={busy || !value || unchanged}>Save date</Button>
        {saved && <span className="font-medium text-ok" role="status" data-due-saved>{saved}</span>}
      </form>
      {has && (
        <p className="text-muted">No fixed date after all?{' '}
          <button type="button" disabled={busy} data-due-remove className="font-medium text-over underline-offset-2 hover:underline cursor-pointer disabled:opacity-50"
            onClick={() => save({ clearDue: true }, 'No fixed date: planned as soon as there is room.')}>Remove the date</button></p>
      )}
    </div>
  );
};
