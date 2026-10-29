import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A button that opens a panel below it; closes on outside click and Escape.
 * `children` may be a function of `close` for panels that act and close.
 */
export function Popover({
  label,
  title,
  className = '',
  buttonClass = '',
  align = 'left',
  disabled = false,
  testId,
  children,
}: {
  label: ReactNode;
  title?: string;
  className?: string;
  buttonClass?: string;
  align?: 'left' | 'right';
  disabled?: boolean;
  testId?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div className={`popover ${className}`} ref={root}>
      <button
        className={buttonClass}
        aria-haspopup="true"
        aria-expanded={open}
        title={title}
        disabled={disabled}
        data-testid={testId}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </button>
      {open && (
        <div className={`popover-panel ${align}`}>
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </div>
  );
}
