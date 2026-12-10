import { Loader2 } from 'lucide-react';
import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'link';
export type ButtonSize = 'sm' | 'md';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-on-primary hover:opacity-90 border border-transparent',
  secondary:
    'border border-outline-variant bg-surface-lowest text-on-surface hover:bg-surface-low dark:bg-surface-low dark:hover:bg-surface-container',
  danger: 'bg-error text-on-error hover:opacity-90 border border-transparent',
  ghost: 'border border-transparent text-on-surface-variant hover:bg-surface-low',
  link: 'border border-transparent text-primary hover:underline px-0',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'px-2.5 py-1 text-label-md',
  md: 'px-4 py-2 text-label-lg',
};

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  /** Shows a spinner and blocks clicks. */
  loading?: boolean;
  /** A returned promise keeps the button busy: double clicks are ignored. */
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => unknown;
};

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  disabled,
  onClick,
  className = '',
  children,
  type = 'button',
  ...rest
}: Props) {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const isBusy = loading || busy;

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (inFlight.current || isBusy || !onClick) return;
    const result = onClick(event);
    if (result instanceof Promise) {
      inFlight.current = true;
      setBusy(true);
      void result.finally(() => {
        inFlight.current = false;
        setBusy(false);
      });
    }
  };

  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 rounded-control font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      disabled={disabled || isBusy}
      aria-busy={isBusy || undefined}
      onClick={handleClick}
      {...rest}
    >
      {isBusy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}
