import React from 'react';

/* The parts studied before a failed sitting, kept out of the way: each is ticked "revised" when it has had its second
   pass (Q17). The chances themselves are drawn by ChanceTimeline (Q19). */
export const ReviseList: React.FC<{ parts: { id: string; name: string; hours: number }[]; onRevised: (partId: string) => void; busy?: boolean }> = ({ parts, onRevised, busy }) => (
  <details className="group" data-revise>
    <summary className="cursor-pointer text-small font-medium text-muted hover:text-ink">Revise · {parts.length} part{parts.length === 1 ? '' : 's'}</summary>
    <p className="mt-1 text-caption text-faint">Studied before the last sitting. They still count as done; each asks for a lighter second pass. Tick one when you have revised it.</p>
    <ul className="mt-2 grid gap-1.5">
      {parts.map((p) => (
        <li key={p.id} className="flex items-center gap-2 text-small" data-revise-part={p.id}>
          <input type="checkbox" className="h-4 w-4 shrink-0 cursor-pointer" aria-label={`${p.name}: revised`} disabled={busy} checked={false} onChange={() => onRevised(p.id)} />
          <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
          {p.hours > 0 && <span className="shrink-0 text-caption text-muted tabular">{Math.round(p.hours * 25) / 100} h</span>}
        </li>
      ))}
    </ul>
  </details>
);
