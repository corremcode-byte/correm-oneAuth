import { AlertTriangle, CloudOff, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from './Button';

export type Tone = 'success' | 'warning' | 'error' | 'neutral' | 'primary';

const TONES: Record<Tone, string> = {
  success: 'bg-success-container text-on-success-container',
  warning: 'bg-warning-container text-on-warning-container',
  error: 'bg-error-container text-on-error-container',
  neutral: 'bg-surface-low text-on-surface-variant dark:bg-surface-container',
  primary: 'bg-secondary-container text-on-secondary-container',
};

const DOTS: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-error',
  neutral: 'bg-outline',
  primary: 'bg-primary',
};

/** Status pill (Stitch: rounded-full, label-md). */
export function Badge({
  tone = 'neutral',
  children,
  dot = false,
}: {
  tone?: Tone;
  children: ReactNode;
  dot?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-label-md whitespace-nowrap tabular-nums ${TONES[tone]}`}
    >
      {dot ? <span aria-hidden="true" className={`size-2 rounded-full ${DOTS[tone]}`} /> : null}
      {children}
    </span>
  );
}

export function Card({
  children,
  className = '',
  as: Tag = 'section',
  ...rest
}: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'article' | 'div';
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <Tag
      className={`rounded-card border border-outline-variant bg-surface-lowest shadow-sm dark:bg-surface-low ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
}

export function StatCard({
  label,
  value,
  icon,
  tone = 'primary',
  footer,
}: {
  label: string;
  value: ReactNode;
  icon: ReactNode;
  tone?: Tone;
  footer?: ReactNode;
}) {
  return (
    <Card
      as="article"
      className="flex h-full flex-col justify-between gap-4 p-5"
      aria-label={label}
    >
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-label-md text-on-surface-variant">{label}</h3>
        <span
          aria-hidden="true"
          className={`flex size-8 items-center justify-center rounded-badge ${TONES[tone]}`}
        >
          {icon}
        </span>
      </header>
      <div className="flex items-center justify-between gap-2">
        <p className="text-headline-lg text-on-surface tabular-nums">{value}</p>
        {footer}
      </div>
    </Card>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-headline-lg text-on-surface">{title}</h1>
        {description ? <p className="text-body-md text-on-surface-variant">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  message,
  action,
}: {
  icon: ReactNode;
  title: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-3 rounded-card border border-outline-variant bg-surface-lowest p-12 text-center dark:bg-surface-low"
    >
      <span aria-hidden="true" className="text-on-surface-variant [&>svg]:size-10">
        {icon}
      </span>
      <h2 className="text-title-lg text-on-surface">{title}</h2>
      <p className="max-w-md text-body-md text-on-surface-variant">{message}</p>
      {action}
    </div>
  );
}

/** Error banner with retry (Stitch "state-error"). */
export function ErrorState({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => unknown;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-error/40 bg-error-container p-4"
    >
      <div className="flex items-center gap-3">
        <CloudOff aria-hidden="true" className="size-5 text-on-error-container" />
        <div>
          <p className="text-title-md text-on-error-container">{title}</p>
          <p className="text-body-sm text-on-error-container">{message}</p>
        </div>
      </div>
      {onRetry ? (
        <Button
          variant="danger"
          size="sm"
          icon={<RotateCw aria-hidden="true" className="size-4" />}
          onClick={onRetry}
        >
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/** Inline warning / info box (alerts, notices). */
export function Notice({
  tone = 'warning',
  title,
  children,
}: {
  tone?: Tone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={`flex gap-3 rounded-control border border-current/20 p-3.5 ${TONES[tone]}`}>
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="text-body-sm">
        {title ? <p className="text-label-lg">{title}</p> : null}
        {children}
      </div>
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-card bg-surface-container ${className}`}
    />
  );
}

export function LoadingBlock({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="flex flex-col gap-3">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12" />
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}
