import { Smartphone, Timer } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ReauthStarted } from '../api/types';
import { Button } from '../components/ui/Button';
import { Notice } from '../components/ui/Display';
import { Modal } from '../components/ui/Modal';
import { useCountdown } from '../hooks/useCountdown';
import { errorMessage, isReauthRequired } from '../lib/errors';
import { formatCountdown } from '../lib/format';
import { useAuth } from './AuthProvider';
import { REAUTH_POLL_MS, ReauthCancelled } from './reauth-errors';

type Phase =
  | { kind: 'starting' }
  | { kind: 'waiting'; challenge: ReauthStarted; deadline: number }
  | { kind: 'failed'; message: string };

interface Pending {
  resolve: () => void;
  reject: (error: Error) => void;
  reason: string;
}

interface ReauthContextValue {
  /**
   * Runs a sensitive action (doc 9.9: disable user, policy change, recovery
   * approve/reject, device revoke, force sign-out). Asks for a fresh phone
   * approval first unless one is still valid; retries once if the server
   * still says REAUTH_REQUIRED.
   */
  runSensitive: <T>(reason: string, action: () => Promise<T>) => Promise<T>;
}

const ReauthContext = createContext<ReauthContextValue | null>(null);

export function ReauthProvider({ children }: { children: ReactNode }) {
  const { state, api, updateSession } = useAuth();
  const [pending, setPending] = useState<Pending | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });
  const reauthUntil = state.status === 'signedIn' ? state.info.session.reauthUntil : null;
  const untilRef = useRef(reauthUntil);
  useEffect(() => {
    untilRef.current = reauthUntil;
  }, [reauthUntil]);

  const start = useCallback(async () => {
    setPhase({ kind: 'starting' });
    try {
      const challenge = await api.reauthStart();
      setPhase({ kind: 'waiting', challenge, deadline: Date.now() + challenge.expiresIn * 1000 });
    } catch (error) {
      setPhase({ kind: 'failed', message: errorMessage(error) });
    }
  }, [api]);

  const ask = useCallback(
    (reason: string) =>
      new Promise<void>((resolve, reject) => {
        setPending({ resolve, reject, reason });
        void start();
      }),
    [start],
  );

  const runSensitive = useCallback(
    async <T,>(reason: string, action: () => Promise<T>): Promise<T> => {
      const until = untilRef.current;
      const fresh = until !== null && Date.parse(until) - Date.now() > 10_000;
      if (!fresh) await ask(reason);
      try {
        return await action();
      } catch (error) {
        if (!isReauthRequired(error)) throw error;
        await ask(reason);
        return action();
      }
    },
    [ask],
  );

  // Poll the waiting re-approval.
  const challengeId = phase.kind === 'waiting' ? phase.challenge.challengeId : null;
  useEffect(() => {
    if (!challengeId || !pending) return undefined;
    let stopped = false;
    const controller = new AbortController();
    const tick = async () => {
      try {
        const status = await api.reauthStatus(challengeId, controller.signal);
        if (stopped) return;
        if (status.status === 'approved') {
          updateSession({ reauthUntil: status.reauthUntil });
          untilRef.current = status.reauthUntil;
          pending.resolve();
          setPending(null);
          return;
        }
        if (status.status !== 'pending') {
          setPhase({
            kind: 'failed',
            message:
              status.status === 'denied'
                ? 'The request was denied on your phone.'
                : status.status === 'expired'
                  ? 'The request expired. Send a new one.'
                  : 'The request could not be completed. Send a new one.',
          });
          return;
        }
      } catch (error) {
        if (stopped) return;
        setPhase({ kind: 'failed', message: errorMessage(error) });
        return;
      }
      timer = window.setTimeout(() => void tick(), REAUTH_POLL_MS);
    };
    let timer = window.setTimeout(() => void tick(), REAUTH_POLL_MS);
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, challengeId, pending, updateSession]);

  const cancel = () => {
    pending?.reject(new ReauthCancelled());
    setPending(null);
  };

  const deadline = phase.kind === 'waiting' ? phase.deadline : null;
  const left = useCountdown(
    deadline,
    phase.kind === 'waiting' ? phase.challenge.expiresIn : undefined,
  );

  const value = useMemo(() => ({ runSensitive }), [runSensitive]);
  return (
    <ReauthContext value={value}>
      {children}
      <Modal
        open={pending !== null}
        title="Confirm on your phone"
        description={
          pending
            ? `${pending.reason} needs a fresh approval from your registered phone.`
            : undefined
        }
        onClose={cancel}
        icon={<Smartphone aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />}
        footer={
          <>
            <Button variant="secondary" onClick={cancel}>
              Cancel
            </Button>
            {phase.kind === 'failed' ? <Button onClick={start}>Send a new request</Button> : null}
          </>
        }
      >
        {phase.kind === 'starting' ? (
          <p role="status" className="text-body-md text-on-surface-variant">
            Sending the request to your phone…
          </p>
        ) : null}
        {phase.kind === 'waiting' ? (
          <div className="flex flex-col items-center gap-3 py-2" data-testid="reauth-waiting">
            <p className="text-body-md text-on-surface-variant">
              Open Correm OneAuth and type this number:
            </p>
            <p
              aria-label={`Number ${phase.challenge.number}`}
              className="font-mono text-display-lg text-primary tabular-nums"
            >
              {phase.challenge.number}
            </p>
            <p className="flex items-center gap-1.5 text-label-md text-on-surface-variant tabular-nums">
              <Timer aria-hidden="true" className="size-4" />
              {left > 0 ? `Expires in ${formatCountdown(left)}` : 'Expired'}
            </p>
          </div>
        ) : null}
        {phase.kind === 'failed' ? (
          <Notice tone="error" title="Not confirmed">
            {phase.message}
          </Notice>
        ) : null}
      </Modal>
    </ReauthContext>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useReauth(): ReauthContextValue {
  const value = useContext(ReauthContext);
  if (!value) throw new Error('useReauth must be used inside <ReauthProvider>.');
  return value;
}
