import React, { createContext, useContext } from 'react';

/** The layout width the student chose (Settings, Appearance): every Page reads it. */
export const WideContext = createContext(false);

/* The kit's layout pieces (Era 3, Phase 2). Three depths only: the ground, a surface (1 px rule, no shadow), and an
   overlay (Sheet, the one shadow). A Surface is for things you act on, not for every section. */

export const Surface: React.FC<React.HTMLAttributes<HTMLElement> & { as?: 'section' | 'div' | 'aside' | 'li'; pad?: boolean }> = ({
  as = 'section',
  pad = true,
  className = '',
  children,
  ...rest
}) => {
  const Tag = as as any;
  return (
    <Tag className={`rounded-surface border border-rule bg-surface ${pad ? 'p-4 sm:p-5' : ''} ${className}`} {...rest}>
      {children}
    </Tag>
  );
};

export const SectionHeader: React.FC<{ title: React.ReactNode; right?: React.ReactNode; id?: string; className?: string }> = ({ title, right, id, className = '' }) => (
  <div className={`flex items-center justify-between gap-2 ${className}`}>
    <h2 id={id} className="text-small font-semibold text-ink">{title}</h2>
    {right}
  </div>
);

export const EmptyState: React.FC<{ title: string; detail?: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode }> = ({ title, detail, action, icon }) => (
  <div className="grid justify-items-center gap-2 px-4 py-8 text-center">
    {icon && <span className="text-faint">{icon}</span>}
    <p className="text-body font-medium text-ink">{title}</p>
    {detail && <p className="max-w-sm text-small text-muted">{detail}</p>}
    {action}
  </div>
);

/** A page's frame: the width every screen shares, and its heading. */
export const Page: React.FC<{ id?: string; title?: React.ReactNode; eyebrow?: React.ReactNode; subtitle?: React.ReactNode; right?: React.ReactNode; wide?: boolean; children: React.ReactNode }> = ({
  id,
  title,
  eyebrow,
  subtitle,
  right,
  wide,
  children,
}) => {
  const wideAll = useContext(WideContext);
  return (
  <div id={id} className={`mx-auto grid grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 sm:py-8 ${wide || wideAll ? 'max-w-none' : 'max-w-6xl'}`}>
    {(title || right) && (
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {eyebrow && <p className="text-small font-medium text-muted">{eyebrow}</p>}
          {title && <h1 className="display text-heading text-ink sm:text-display">{title}</h1>}
          {subtitle && <p className="mt-1.5 text-small text-muted">{subtitle}</p>}
        </div>
        {right}
      </div>
    )}
    {children}
  </div>
  );
};

/* ── Q16 (2026-09-29, "make the whole program look nicer"): the pieces every list and flow is built from ── */

/** One line of a list: a leading slot (a tick, a dot, a badge), the title with one quiet meta line, and a trailing slot
    (a number, a chip, a ⋯ menu). Lists put rows in a `divide-y divide-rule` column instead of boxing each one. */
export const Row: React.FC<{
  leading?: React.ReactNode; title: React.ReactNode; meta?: React.ReactNode; trailing?: React.ReactNode;
  onClick?: () => void; className?: string; muted?: boolean; children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'title' | 'onClick'>> = ({ leading, title, meta, trailing, onClick, className = '', muted, children, ...rest }) => {
  const body = (
    <div className="min-w-0 flex-1">
      <p className={`text-small font-medium ${muted ? 'text-muted' : 'text-ink'}`}>{title}</p>
      {meta && <div className="mt-0.5 text-caption text-muted">{meta}</div>}
    </div>
  );
  return (
    <div className={`py-3 ${className}`} {...rest}>
      <div className="flex items-center gap-3">
        {leading && <div className="flex shrink-0 items-center">{leading}</div>}
        {onClick ? <button type="button" onClick={onClick} className="min-w-0 flex-1 text-left cursor-pointer">{body}</button> : body}
        {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
      </div>
      {children}
    </div>
  );
};

/** Numbered steps (the AI flows): a number bubble, a title, and what to do there. */
export const Steps: React.FC<{ steps: { title: React.ReactNode; body?: React.ReactNode; done?: boolean; id?: string }[]; className?: string }> = ({ steps, className = '' }) => (
  <ol className={`grid gap-4 ${className}`}>
    {steps.map((s, i) => (
      <li key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-3" id={s.id}>
        <span className={`mt-px flex h-6 w-6 items-center justify-center rounded-full text-caption font-semibold tabular ${s.done ? 'bg-ok text-on-ink' : 'bg-sunk text-ink'}`}>{i + 1}</span>
        <div className="grid min-w-0 gap-2">
          <p className="text-small font-semibold text-ink">{s.title}</p>
          {s.body}
        </div>
      </li>
    ))}
  </ol>
);

/** A number that matters, with its label: "0m of 5h 40m". */
export const Stat: React.FC<{ value: React.ReactNode; label?: React.ReactNode; tone?: 'ink' | 'attention' | 'ok'; className?: string }> = ({ value, label, tone = 'ink', className = '' }) => (
  <div className={`flex items-baseline gap-1.5 ${className}`}>
    <span className={`text-heading font-semibold tabular ${tone === 'attention' ? 'text-attention' : tone === 'ok' ? 'text-ok' : 'text-ink'}`}>{value}</span>
    {label && <span className="text-small text-muted">{label}</span>}
  </div>
);
