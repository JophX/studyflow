import React from 'react';
import { Loader2 } from 'lucide-react';

/* One button. Primary is ink (near-black on light, near-white on dark): no purple, no second accent, so nothing
   competes with the kind colours. Danger is only for what cannot be undone. */
type Variant = 'primary' | 'secondary' | 'quiet' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const base = 'inline-flex items-center justify-center gap-1.5 rounded-control font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap';
const variants: Record<Variant, string> = {
  primary: 'bg-ink text-on-ink hover:opacity-90',
  secondary: 'border border-rule bg-surface text-ink hover:bg-sunk',
  quiet: 'text-muted hover:bg-sunk hover:text-ink',
  danger: 'bg-over text-on-ink hover:opacity-90',
};
const sizes: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-small',
  md: 'h-9 px-3.5 text-small',
  lg: 'h-11 px-5 text-body',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  busy?: boolean;
  icon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', busy, icon, className = '', children, type = 'button', disabled, ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || busy} className={`${base} ${variants[variant]} ${sizes[size]} ${className}`} {...rest}>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
});

/** A square icon-only button; the label is required, for screen readers and tooltips. */
export const IconButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }> = ({ label, className = '', children, type = 'button', ...rest }) => (
  <button type={type} aria-label={label} title={label} className={`inline-flex h-8 w-8 items-center justify-center rounded-control text-muted transition-colors hover:bg-sunk hover:text-ink cursor-pointer disabled:opacity-40 ${className}`} {...rest}>
    {children}
  </button>
);

/** A segmented choice: one of a few values, e.g. Attended · Missed, or a chunk length. */
export function Segmented<T extends string | number>({ value, options, onChange, label, size = 'sm' }: {
  value: T | undefined;
  options: { value: T; label: React.ReactNode }[];
  onChange: (v: T) => void;
  label: string;
  size?: Size;
}) {
  return (
    /* never wraps (Q16: Add's Type broke into a 2x2 block): a long set scrolls sideways on a phone */
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-control bg-sunk p-0.5 [scrollbar-width:none]">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`shrink-0 whitespace-nowrap rounded-chip px-2.5 font-medium transition-colors cursor-pointer ${size === 'sm' ? 'h-7 text-caption' : 'h-8 text-small'} ${on ? 'bg-surface text-ink ring-1 ring-rule' : 'text-muted hover:text-ink'}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
