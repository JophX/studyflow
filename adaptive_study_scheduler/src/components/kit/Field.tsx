import React from 'react';

/* Form pieces: one input look, one label look. */

export const inputCls = 'h-9 w-full min-w-0 rounded-control border border-rule bg-surface px-3 text-body text-ink placeholder:text-faint disabled:opacity-50';

export const Field: React.FC<{ label: React.ReactNode; htmlFor?: string; hint?: React.ReactNode; className?: string; children: React.ReactNode }> = ({ label, htmlFor, hint, className = '', children }) => (
  <div className={`grid min-w-0 content-start gap-1.5 ${className}`}>
    <label htmlFor={htmlFor} className="text-small font-medium text-ink">{label}</label>
    {children}
    {hint && <p className="text-caption text-muted">{hint}</p>}
  </div>
);

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className = '', ...rest }, ref) {
  return <input ref={ref} className={`${inputCls} ${className}`} {...rest} />;
});

export const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement>> = ({ className = '', children, ...rest }) => (
  <select className={`${inputCls} pr-8 ${className}`} {...rest}>{children}</select>
);

export const Textarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = ({ className = '', ...rest }) => (
  <textarea className={`w-full min-w-0 rounded-control border border-rule bg-surface px-3 py-2 text-small text-ink placeholder:text-faint ${className}`} {...rest} />
);
