import { Clock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { formatCountdown } from '../lib/format';
import { useAuth } from './AuthProvider';

/** The idle warning appears this long before the 15-minute idle timeout. */
export const IDLE_WARNING_MS = 2 * 60_000;

/**
 * Idle-expiry handling (doc 4.10: idle 15 min, absolute 12 h): warns two
 * minutes before the idle timeout with "Stay signed in"; when the time is up
 * it asks the server (peek, does not extend) and the console signs out.
 */
export function SessionWatcher() {
  const { state, api, idleDeadline, updateSession, signOut } = useAuth();
  const [now, setNow] = useState(() => Date.now());
  const checking = useRef(false);
  const signedIn = state.status === 'signedIn';
  const absolute = signedIn ? Date.parse(state.info.session.absoluteExpiresAt) : 0;

  useEffect(() => {
    if (!signedIn) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [signedIn]);

  const deadline = idleDeadline();
  const idleLeft = deadline - now;
  const absoluteLeft = absolute - now;

  useEffect(() => {
    if (!signedIn || checking.current) return;
    if (idleLeft > 0 && absoluteLeft > 0) return;
    checking.current = true;
    // The server decides (it may have seen activity from another tab).
    api
      .sessionPeek()
      .then((info) => updateSession(info.session))
      .catch(() => undefined)
      .finally(() => {
        checking.current = false;
      });
  }, [signedIn, idleLeft, absoluteLeft, api, updateSession]);

  if (!signedIn) return null;
  const showIdle = idleLeft > 0 && idleLeft <= IDLE_WARNING_MS;
  const showAbsolute = !showIdle && absoluteLeft > 0 && absoluteLeft <= 5 * 60_000;

  return (
    <>
      <Modal
        open={showIdle}
        role="alertdialog"
        title="Are you still there?"
        description="For security, the admin console signs you out after 15 minutes without activity."
        onClose={() => void api.keepalive().then((info) => updateSession(info.session))}
        icon={<Clock aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-warning" />}
        footer={
          <>
            <Button variant="secondary" onClick={signOut}>
              Sign out
            </Button>
            <Button
              data-autofocus
              onClick={async () => {
                const info = await api.keepalive();
                updateSession(info.session);
              }}
            >
              Stay signed in
            </Button>
          </>
        }
      >
        <p role="timer" className="text-title-lg text-on-surface tabular-nums">
          Signing out in {formatCountdown(idleLeft / 1000)}
        </p>
      </Modal>
      {showAbsolute ? (
        <div
          role="status"
          className="fixed top-20 right-5 z-40 max-w-sm rounded-control border border-warning/40 bg-warning-container px-4 py-3 text-body-sm text-on-warning-container shadow-lg"
        >
          Your session reaches its 12-hour limit in {formatCountdown(absoluteLeft / 1000)}. Save
          your work; you will need to sign in again.
        </div>
      ) : null}
    </>
  );
}
