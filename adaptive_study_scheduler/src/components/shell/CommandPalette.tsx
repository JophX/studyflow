import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, CornerDownLeft } from 'lucide-react';
import { Sheet } from '../kit/Sheet';
import { PaletteItem, searchPalette } from '../../services/palette';

/* THE COMMAND PALETTE (Q60). One box that finds anything and does anything: Ctrl/Cmd+K or / opens it, typing narrows,
   the arrows move, Enter runs, Ctrl/Cmd+Enter focuses on a piece of work, Escape closes (the layer stack, layers.ts).
   On a phone it is the same box at the top of the screen, reached from the header's search button. */

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const MOD = isMac ? '⌘' : 'Ctrl';

export const CommandPalette: React.FC<{ open: boolean; items: PaletteItem[]; onRun: (it: PaletteItem, focus: boolean) => void; onClose: () => void }> = ({ open, items, onRun, onClose }) => {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => searchPalette(items, q), [items, q]);

  /* the one overlay (kit/Sheet, placed at the top): its backdrop, Escape, focus return and scroll lock; the field takes
     the focus after the sheet has */
  useEffect(() => {
    if (!open) return;
    setQ(''); setSel(0);
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-palette-index="${sel}"]`) as HTMLElement | null;
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  const run = (it: PaletteItem | undefined, focus: boolean) => { if (it) { onClose(); onRun(it, focus && !!it.focusKey); } };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(results.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(results[sel], e.ctrlKey || e.metaKey); }
    else if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onClose(); }
  };
  let lastGroup = '';
  return (
    <Sheet open={open} onClose={onClose} id="command-palette" label="Find and do" title="" placement="top" bare>
        <div className="flex items-center gap-3 border-b border-rule px-4">
          <Search className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} data-palette-input
            role="combobox" aria-expanded="true" aria-controls="command-palette-list" aria-activedescendant={results[sel] ? 'palette-' + results[sel].id : undefined}
            placeholder="Find work, a day, or something to do" className="h-12 min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-faint" />
          <kbd className="hidden shrink-0 rounded-chip border border-rule px-1.5 text-micro text-muted sm:block">Esc</kbd>
        </div>
        <ul id="command-palette-list" ref={listRef} role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {results.length === 0 && <li className="px-3 py-6 text-center text-small text-muted">Nothing matches “{q}”.</li>}
          {results.map((it, i) => {
            const head = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            const on = i === sel;
            return (
              <React.Fragment key={it.id}>
                {head && <li role="presentation" className="px-3 pb-1 pt-2.5 text-caption font-medium text-faint">{head}</li>}
                <li id={'palette-' + it.id} role="option" aria-selected={on} data-palette-index={i} data-palette-item={it.id}
                  onMouseMove={() => { if (!on) setSel(i); }} onClick={(e) => run(it, e.ctrlKey || e.metaKey)}
                  className={`flex cursor-pointer items-center gap-3 rounded-control px-3 py-2 ${on ? 'bg-sunk' : ''}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-small font-medium text-ink">{it.title}</span>
                    {it.detail && <span className="block truncate text-caption text-muted">{it.detail}</span>}
                  </span>
                  {on && (
                    <span className="hidden shrink-0 items-center gap-2 text-caption text-muted sm:flex">
                      <span className="inline-flex items-center gap-1"><CornerDownLeft className="h-3 w-3" />{it.run.kind === 'task' ? 'Open' : it.run.kind === 'action' ? 'Do' : 'Go'}</span>
                      {it.focusKey && <span>{MOD} ↵ Focus</span>}
                    </span>
                  )}
                </li>
              </React.Fragment>
            );
          })}
        </ul>
    </Sheet>
  );
};
