import { Navigate, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from './AuthProvider';

/** Route guard: signed-out visitors go to /login (with the page to return to). */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const location = useLocation();
  if (state.status === 'checking') {
    return (
      <div
        role="status"
        aria-label="Checking your session"
        className="flex min-h-screen items-center justify-center"
      >
        <ShieldCheck aria-hidden="true" className="size-8 animate-pulse text-primary" />
        <span className="sr-only">Checking your session…</span>
      </div>
    );
  }
  if (state.status === 'signedOut') {
    const next = `${location.pathname}${location.search}`;
    const params = new URLSearchParams();
    if (next !== '/') params.set('next', next);
    if (state.reason === 'expired') params.set('reason', 'expired');
    const query = params.toString();
    return <Navigate to={`/login${query ? `?${query}` : ''}`} replace />;
  }
  return <>{children}</>;
}
