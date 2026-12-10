import { AlertTriangle, X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal (Stitch modal-standard / modal-alert): portal, scrim,
 * focus moved inside and trapped, Escape closes, focus restored on close.
 */
export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  role = 'dialog',
  closable = true,
  icon,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  role?: 'dialog' | 'alertdialog';
  /** false while an action runs (Escape / scrim do nothing). */
  closable?: boolean;
  icon?: ReactNode;
}) {
  const titleId = useId();
  const descId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const closableRef = useRef(closable);

  useEffect(() => {
    closeRef.current = onClose;
    closableRef.current = closable;
  });

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement as HTMLElement | null;
    const node = panel.current;
    const first =
      node?.querySelector<HTMLElement>('[data-autofocus]') ??
      node?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node)?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closableRef.current) {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const firstItem = items[0] as HTMLElement;
      const lastItem = items[items.length - 1] as HTMLElement;
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-scrim"
        onClick={() => {
          if (closable) onClose();
        }}
      />
      <div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className="relative w-full max-w-md overflow-hidden rounded-card border border-outline-variant bg-surface-lowest text-on-surface shadow-xl dark:bg-surface-low"
      >
        <header className="flex items-start gap-3 p-6 pb-2">
          {icon}
          <div className="flex-1">
            <h2 id={titleId} className="text-title-lg text-on-surface">
              {title}
            </h2>
            {description ? (
              <div id={descId} className="mt-1 text-body-md text-on-surface-variant">
                {description}
              </div>
            ) : null}
          </div>
          {closable ? (
            <button
              type="button"
              aria-label="Close dialog"
              onClick={onClose}
              className="rounded p-1 text-on-surface-variant hover:bg-surface-low"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          ) : null}
        </header>
        {children ? <div className="px-6 pt-2 pb-6">{children}</div> : <div className="pb-4" />}
        {footer ? (
          <footer className="flex items-center justify-end gap-3 border-t border-outline-variant bg-surface-low px-6 py-4 dark:bg-surface-container">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

/** Confirmation for every destructive / sensitive action. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  tone = 'danger',
  onConfirm,
  onCancel,
  busy = false,
  children,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  onConfirm: () => unknown;
  onCancel: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <Modal
      open={open}
      role="alertdialog"
      title={title}
      description={message}
      onClose={onCancel}
      closable={!busy}
      icon={
        tone === 'danger' ? (
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-error" />
        ) : undefined
      }
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={busy}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  );
}
