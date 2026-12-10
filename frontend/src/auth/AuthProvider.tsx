import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { adminApi, type AdminApi } from '../api/admin';
import type { AdminSessionInfo } from '../api/types';
import { useApiClient } from '../lib/api-context';
import { SessionStore } from './session-store';

export type SignedOutReason = 'expired' | 'logout' | undefined;

export type AuthState =
  | { status: 'checking' }
  | { status: 'signedOut'; reason: SignedOutReason }
  | { status: 'signedIn'; info: AdminSessionInfo };

interface AuthContextValue {
  state: AuthState;
  api: AdminApi;
  /** After the login flow (cookie already set by the server). */
  signedIn: (info: AdminSessionInfo) => void;
  /** Merge fresh session timing (keepalive, re-approval). */
  updateSession: (patch: Partial<AdminSessionInfo['session']>) => void;
  signOut: () => Promise<void>;
  /** Called when the server says the session is gone (401). */
  sessionEnded: () => void;
  /** Local idle deadline (ms epoch), moved forward by every API call. */
  idleDeadline: () => number;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Admin console session (doc 9.9): the session itself is the HttpOnly cookie
 * (never visible to JS); the CSRF token lives in memory only (no storage) and
 * is sent as X-CSRF-Token on every state-changing request.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const base = useApiClient();
  const [store] = useState(() => new SessionStore());
  const [state, setState] = useState<AuthState>({ status: 'checking' });
  const api = useMemo(() => adminApi(store.client(base)), [store, base]);

  const signedIn = useCallback(
    (info: AdminSessionInfo) => {
      store.start(info);
      setState({ status: 'signedIn', info });
    },
    [store],
  );

  const sessionEnded = useCallback(() => {
    store.clear();
    setState((prev) =>
      prev.status === 'signedIn' ? { status: 'signedOut', reason: 'expired' } : prev,
    );
  }, [store]);

  useEffect(() => store.subscribe(sessionEnded), [store, sessionEnded]);

  const updateSession = useCallback(
    (patch: Partial<AdminSessionInfo['session']>) => {
      setState((prev) => {
        if (prev.status !== 'signedIn') return prev;
        const info = { ...prev.info, session: { ...prev.info.session, ...patch } };
        if (patch.idleExpiresAt || patch.absoluteExpiresAt) store.applyTiming(info.session);
        return { status: 'signedIn', info };
      });
    },
    [store],
  );

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Already gone on the server: sign out locally anyway.
    }
    store.clear();
    setState({ status: 'signedOut', reason: 'logout' });
  }, [api, store]);

  // On load: is there still a session cookie? (GET /admin/me)
  useEffect(() => {
    const controller = new AbortController();
    api.me(controller.signal).then(
      (info) => {
        if (!controller.signal.aborted) signedIn(info);
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'signedOut', reason: undefined });
      },
    );
    return () => controller.abort();
  }, [api, signedIn]);

  const idleDeadline = useCallback(() => store.idleDeadline(), [store]);

  const value = useMemo(
    () => ({ state, api, signedIn, updateSession, signOut, sessionEnded, idleDeadline }),
    [state, api, signedIn, updateSession, signOut, sessionEnded, idleDeadline],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>.');
  return value;
}

/** Signed-in info (only inside RequireAuth). */
// eslint-disable-next-line react-refresh/only-export-components
export function useSession(): AdminSessionInfo {
  const { state } = useAuth();
  if (state.status !== 'signedIn') throw new Error('useSession needs a signed-in admin.');
  return state.info;
}
