import {
  AlertCircle,
  KeyRound,
  Moon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sun,
  Timer,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import type { LoginStarted } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../components/ui/Button';
import { Notice } from '../components/ui/Display';
import { PasswordField, TextField } from '../components/ui/Field';
import { useCountdown } from '../hooks/useCountdown';
import { errorCode, errorMessage } from '../lib/errors';
import { formatCountdown } from '../lib/format';
import { useTheme } from '../theme/theme';

/** How often the login screen asks whether the phone approved. */
export const LOGIN_POLL_MS = 2000;

type Step =
  | { kind: 'credentials' }
  | { kind: 'approval'; started: LoginStarted; deadline: number }
  | { kind: 'ended'; started: LoginStarted; outcome: 'expired' | 'denied' | 'failed' | 'cancelled' }
  | { kind: 'recovery'; started: LoginStarted }
  | { kind: 'otp'; started: LoginStarted; otpId: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function safeNext(value: string | null): string {
  // Only same-app paths (no //host or scheme): no open redirect.
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

function loginError(error: unknown): string {
  switch (errorCode(error)) {
    case 'INVALID_CREDENTIALS':
      return 'Email or password is incorrect.';
    case 'APPROVAL_REQUIRED':
      return 'Register the Correm OneAuth app on your phone first: admin sign-in needs approval from it.';
    case 'TOO_MANY_PENDING_CHALLENGES':
      return 'There are already sign-in requests waiting on your phone. Answer them or wait 2 minutes.';
    default:
      return errorMessage(error);
  }
}

export function LoginPage() {
  const { state, api, signedIn } = useAuth();
  const { resolved, toggle } = useTheme();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [step, setStep] = useState<Step>({ kind: 'credentials' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const deadline = step.kind === 'approval' ? step.deadline : null;
  const left = useCountdown(
    deadline,
    step.kind === 'approval' ? step.started.expiresIn : undefined,
  );

  // Poll the approval while waiting.
  const waitingId = step.kind === 'approval' ? step.started.challengeId : null;
  const waitingToken = step.kind === 'approval' ? step.started.challengeToken : null;
  useEffect(() => {
    if (!waitingId || !waitingToken || step.kind !== 'approval') return undefined;
    const started = step.started;
    let stopped = false;
    const controller = new AbortController();
    let timer = 0;
    const tick = async () => {
      try {
        const status = await api.loginStatus(waitingId, waitingToken, controller.signal);
        if (stopped) return;
        if (status.status === 'approved') {
          setPassword('');
          signedIn(status.session);
          void navigate(next, { replace: true });
          return;
        }
        if (status.status === 'completed') {
          const info = await api.me();
          if (stopped) return;
          signedIn(info);
          void navigate(next, { replace: true });
          return;
        }
        if (status.status !== 'pending') {
          setStep({ kind: 'ended', started, outcome: status.status });
          return;
        }
      } catch (error) {
        if (stopped) return;
        if (errorCode(error) === 'CHALLENGE_NOT_FOUND') {
          setStep({ kind: 'ended', started, outcome: 'expired' });
          return;
        }
        // Network blip: keep polling until the deadline.
      }
      timer = window.setTimeout(() => void tick(), LOGIN_POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), LOGIN_POLL_MS);
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, waitingId, waitingToken, step, signedIn, navigate, next]);

  // Local countdown reached zero: show "expired" without waiting for the server.
  useEffect(() => {
    if (step.kind !== 'approval' || left > 0) return undefined;
    const started = step.started;
    const timer = window.setTimeout(
      () => setStep({ kind: 'ended', started, outcome: 'expired' }),
      1500,
    );
    return () => window.clearTimeout(timer);
  }, [left, step]);

  if (state.status === 'signedIn') return <Navigate to={next} replace />;

  const guard = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const startLogin = (event?: FormEvent) => {
    event?.preventDefault();
    const errors: { email?: string; password?: string } = {};
    if (!EMAIL.test(email.trim())) errors.email = 'Enter your work email.';
    if (password.length === 0) errors.password = 'Enter your password.';
    setFieldErrors(errors);
    if (errors.email || errors.password) return;
    void guard(async () => {
      setBanner(null);
      try {
        const started = await api.login(email.trim(), password);
        setStep({ kind: 'approval', started, deadline: Date.now() + started.expiresIn * 1000 });
      } catch (error) {
        setBanner(loginError(error));
        setStep({ kind: 'credentials' });
      }
    });
  };

  const backToSignIn = async () => {
    if (step.kind === 'approval') {
      await api
        .cancelLogin(step.started.challengeId, step.started.challengeToken)
        .catch(() => undefined);
    }
    setPassword('');
    setCode('');
    setOtp('');
    setBanner(null);
    setStep({ kind: 'credentials' });
  };

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    if (step.kind !== 'recovery') return;
    const started = step.started;
    if (code.trim().length < 8) {
      setBanner('Enter one of your recovery codes (for example ABCDE-12345).');
      return;
    }
    void guard(async () => {
      setBanner(null);
      try {
        const res = await api.fallbackStart(
          started.challengeId,
          started.challengeToken,
          code.trim(),
        );
        setCode('');
        setStep({ kind: 'otp', started, otpId: res.otpId });
      } catch (error) {
        setBanner(
          errorCode(error) === 'CHALLENGE_NOT_FOUND'
            ? 'This sign-in request has expired. Start again.'
            : errorCode(error) === 'INVALID_CREDENTIALS'
              ? 'That recovery code is not valid.'
              : errorMessage(error),
        );
      }
    });
  };

  const submitOtp = (event: FormEvent) => {
    event.preventDefault();
    if (step.kind !== 'otp') return;
    const { started, otpId } = step;
    if (!/^\d{6}$/.test(otp.trim())) {
      setBanner('Enter the 6-digit code from the email.');
      return;
    }
    void guard(async () => {
      setBanner(null);
      try {
        const res = await api.fallbackVerify(
          started.challengeId,
          started.challengeToken,
          otpId,
          otp.trim(),
        );
        setPassword('');
        signedIn(res.session);
        void navigate(next, { replace: true });
      } catch (error) {
        setBanner(
          errorCode(error) === 'OTP_INVALID'
            ? 'The code is wrong or has expired.'
            : errorMessage(error),
        );
      }
    });
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface text-on-surface">
      <header className="flex h-16 items-center justify-between border-b border-outline-variant bg-surface-lowest px-6 dark:bg-surface-low">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-badge bg-primary text-on-primary">
            <ShieldCheck aria-hidden="true" className="size-[18px]" />
          </span>
          <span className="text-title-md">
            Correm OneAuth <span className="text-on-surface-variant">Admin</span>
          </span>
        </div>
        <button
          type="button"
          aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={toggle}
          className="inline-flex size-9 items-center justify-center rounded-control border border-outline-variant text-on-surface-variant"
        >
          {resolved === 'dark' ? (
            <Sun aria-hidden="true" className="size-5" />
          ) : (
            <Moon aria-hidden="true" className="size-5" />
          )}
        </button>
      </header>

      <main className="flex flex-1 items-center justify-center p-6">
        <section className="w-full max-w-md rounded-card border border-outline-variant bg-surface-lowest p-8 shadow-sm dark:bg-surface-low">
          {params.get('reason') === 'expired' && step.kind === 'credentials' ? (
            <div className="mb-4">
              <Notice tone="warning" title="Session ended">
                Your admin session ended (inactivity, time limit or signed out elsewhere). Sign in
                again.
              </Notice>
            </div>
          ) : null}
          {banner ? (
            <div
              role="alert"
              className="mb-4 flex gap-2 rounded-control bg-error-container p-3 text-body-sm text-on-error-container"
            >
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {banner}
            </div>
          ) : null}

          {step.kind === 'credentials' ? (
            <form
              noValidate
              onSubmit={startLogin}
              className="flex flex-col gap-5"
              aria-label="Sign in"
            >
              <div>
                <h1 className="text-headline-md">Sign in to Admin Console</h1>
                <p className="text-body-md text-on-surface-variant">
                  Enter your administrator credentials to continue.
                </p>
              </div>
              <TextField
                label="Work email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                error={fieldErrors.email}
              />
              <PasswordField
                label="Password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                error={fieldErrors.password}
              />
              <Button type="submit" loading={busy} className="w-full">
                Continue to verification
              </Button>
            </form>
          ) : null}

          {step.kind === 'approval' ? (
            <div
              className="flex flex-col items-center gap-4 text-center"
              data-testid="login-approval"
            >
              <span className="flex size-12 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
                <Smartphone aria-hidden="true" className="size-6" />
              </span>
              <h1 className="text-headline-md">Approve on your phone</h1>
              <p className="text-body-md text-on-surface-variant">
                Open Correm OneAuth on your registered phone and type this number.
              </p>
              <p
                aria-label={`Number to type on your phone: ${step.started.number}`}
                className="font-mono text-display-lg text-primary tabular-nums"
                data-testid="login-number"
              >
                {step.started.number}
              </p>
              <p
                role="timer"
                className="flex items-center gap-1.5 text-label-md text-on-surface-variant tabular-nums"
              >
                <Timer aria-hidden="true" className="size-4" />
                {left > 0 ? `Expires in ${formatCountdown(left)}` : 'Expiring…'}
              </p>
              <p className="sr-only" role="status">
                Waiting for approval on your phone.
              </p>
              <div className="flex w-full flex-col gap-2 pt-2">
                <Button
                  variant="secondary"
                  onClick={() => setStep({ kind: 'recovery', started: step.started })}
                >
                  Use recovery code instead
                </Button>
                <Button variant="ghost" onClick={backToSignIn}>
                  Back to sign in
                </Button>
              </div>
            </div>
          ) : null}

          {step.kind === 'ended' ? (
            <div
              className="flex flex-col items-center gap-4 text-center"
              data-testid={`login-${step.outcome}`}
            >
              <span className="flex size-12 items-center justify-center rounded-full bg-error-container text-on-error-container">
                <ShieldAlert aria-hidden="true" className="size-6" />
              </span>
              <h1 className="text-headline-md">
                {step.outcome === 'denied'
                  ? 'Sign-in denied'
                  : step.outcome === 'failed'
                    ? 'Request blocked'
                    : step.outcome === 'cancelled'
                      ? 'Request cancelled'
                      : 'Approval request expired'}
              </h1>
              <p className="text-body-md text-on-surface-variant">
                {step.outcome === 'denied'
                  ? 'The request was denied on your phone. If you did not deny it, someone may know your password: change it and contact Security Operations.'
                  : step.outcome === 'failed'
                    ? 'The wrong number was typed too many times.'
                    : step.outcome === 'cancelled'
                      ? 'The request was cancelled.'
                      : 'No response was received within 2 minutes.'}
              </p>
              <div className="flex w-full flex-col gap-2 pt-2">
                <Button
                  icon={<RefreshCw aria-hidden="true" className="size-4" />}
                  onClick={() => startLogin()}
                  loading={busy}
                >
                  Send a new request
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setStep({ kind: 'recovery', started: step.started })}
                >
                  Use recovery code instead
                </Button>
                <Button variant="ghost" onClick={backToSignIn}>
                  Use another account
                </Button>
              </div>
            </div>
          ) : null}

          {step.kind === 'recovery' ? (
            <form
              noValidate
              onSubmit={submitCode}
              className="flex flex-col gap-5"
              aria-label="Sign in with a recovery code"
            >
              <div>
                <h1 className="text-headline-md">Use a recovery code</h1>
                <p className="text-body-md text-on-surface-variant">
                  Enter one of your single-use recovery codes. We will then email you a 6-digit
                  code.
                </p>
              </div>
              <TextField
                label="Recovery code"
                placeholder="ABCDE-12345"
                autoComplete="one-time-code"
                className="font-mono"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <Button
                type="submit"
                icon={<KeyRound aria-hidden="true" className="size-4" />}
                loading={busy}
              >
                Verify recovery code
              </Button>
              <Button variant="ghost" onClick={backToSignIn}>
                Back to sign in
              </Button>
            </form>
          ) : null}

          {step.kind === 'otp' ? (
            <form
              noValidate
              onSubmit={submitOtp}
              className="flex flex-col gap-5"
              aria-label="Confirm the email code"
            >
              <div>
                <h1 className="text-headline-md">Check your email</h1>
                <p className="text-body-md text-on-surface-variant">
                  Enter the 6-digit code we sent to your email.
                </p>
              </div>
              <TextField
                label="Email code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                className="font-mono tracking-widest"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
              />
              <Button type="submit" loading={busy}>
                Sign in
              </Button>
              <Button variant="ghost" onClick={backToSignIn}>
                Back to sign in
              </Button>
            </form>
          ) : null}
        </section>
      </main>
      <footer className="pb-6 text-center text-label-md text-on-surface-variant">
        Correm OneAuth Security Platform · Sign-in needs approval from your registered phone
      </footer>
    </div>
  );
}
