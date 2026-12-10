import { FileQuestion, ShieldX } from 'lucide-react';
import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center">
      <FileQuestion aria-hidden="true" className="size-10 text-on-surface-variant" />
      <h1 className="text-headline-md text-on-surface">Page not found</h1>
      <p className="max-w-md text-body-md text-on-surface-variant">
        This page does not exist or has moved.
      </p>
      <Link
        to="/"
        className="mt-2 rounded-control bg-primary px-4 py-2 text-label-lg text-on-primary"
      >
        Go to dashboard
      </Link>
    </section>
  );
}

/** Shown when the server answers 403 FORBIDDEN for a whole page. */
export function ForbiddenPage() {
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center">
      <ShieldX aria-hidden="true" className="size-10 text-error" />
      <h1 className="text-headline-md text-on-surface">Access denied</h1>
      <p className="max-w-md text-body-md text-on-surface-variant">
        Only superadmins can use the admin console. Sign in with a superadmin account.
      </p>
      <Link
        to="/login"
        className="mt-2 rounded-control bg-primary px-4 py-2 text-label-lg text-on-primary"
      >
        Go to sign in
      </Link>
    </section>
  );
}
