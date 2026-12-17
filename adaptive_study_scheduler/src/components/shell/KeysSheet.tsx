import React from 'react';
import { Keyboard } from 'lucide-react';
import { Sheet } from '../kit/Sheet';
import { MOD } from './CommandPalette';

/* The keyboard, in one list (Q60): opened with ?, from the palette, or from the menu. */
const K: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <kbd className="inline-flex min-w-6 items-center justify-center rounded-chip border border-rule bg-surface px-1.5 py-0.5 text-caption font-medium text-ink">{children}</kbd>
);

const ROWS: { keys: React.ReactNode; what: string }[] = [
  { keys: <><K>{MOD}</K><K>K</K> or <K>/</K></>, what: 'Find work, a day, or something to do' },
  { keys: <><K>1</K><K>2</K><K>3</K><K>4</K></>, what: 'Today, Week, Work, Progress' },
  { keys: <><K>←</K><K>→</K></>, what: 'The day before or after (on Today)' },
  { keys: <K>T</K>, what: 'Back to today' },
  { keys: <K>N</K>, what: 'Add' },
  { keys: <K>F</K>, what: 'Focus' },
  { keys: <><K>{MOD}</K><K>Z</K></>, what: 'Undo your last change (for a minute after it)' },
  { keys: <K>?</K>, what: 'This list' },
  { keys: <K>Esc</K>, what: 'Close what is on top' },
  { keys: <K>Space</K>, what: 'In Focus: start or pause the clock' },
  { keys: <K>B</K>, what: 'In Focus: take a break, or come back from one' },
];

export const KeysSheet: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => (
  <Sheet open={open} onClose={onClose} id="keys-sheet" title="Keyboard shortcuts" icon={<Keyboard className="h-4 w-4" />}
    subtitle="Single keys work when you are not typing in a field.">
    <dl className="grid divide-y divide-rule">
      {ROWS.map((r, i) => (
        <div key={i} className="flex items-center justify-between gap-4 py-2.5">
          <dt className="text-small text-ink">{r.what}</dt>
          <dd className="flex shrink-0 items-center gap-1 text-caption text-muted">{r.keys}</dd>
        </div>
      ))}
    </dl>
  </Sheet>
);
