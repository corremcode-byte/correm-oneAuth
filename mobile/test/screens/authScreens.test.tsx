import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import ApprovalRequiredScreen from '../../src/screens/ApprovalRequiredScreen';
import { InviteScreen, ResetPasswordScreen } from '../../src/screens/ActionLinkScreen';
import ForgotPasswordScreen from '../../src/screens/ForgotPasswordScreen';
import RecoveryScreen from '../../src/screens/RecoveryScreen';
import RegisterDeviceScreen from '../../src/screens/RegisterDeviceScreen';
import SignInScreen from '../../src/screens/SignInScreen';
import VerifyOtpScreen from '../../src/screens/VerifyOtpScreen';
import WelcomeScreen from '../../src/screens/WelcomeScreen';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';
import { setServices } from '../../src/services/app';
import { useAppStatusStore } from '../../src/stores/appStatusStore';
import { useAuthStore } from '../../src/stores/authStore';
import { usePreventScreenCapture } from 'expo-screen-capture';
import {
  deviceView,
  errorBody,
  FakeBackend,
  makeServices,
  tokenPair,
} from '../helpers/fakeBackend';
import { mockRouter } from '../helpers/router';

const OTP_ID = 'otp_abcdefghijklmnopqr';
let backend: FakeBackend;
let ctx: ReturnType<typeof makeServices>;
let online = true;

beforeEach(() => {
  online = true;
  ctx = makeServices({ online: () => online });
  backend = ctx.backend;
  setServices(ctx.services);
  useAuthStore.getState().reset();
  useAppStatusStore.setState({ online: true, updateRequired: null, pendingLink: null });
});

afterEach(() => setServices(null));

async function fillSignIn(email = 'alice@example.com', password = 'violet-harbor-lantern-93') {
  await fireEvent.changeText(screen.getByTestId('sign-in-email'), email);
  await fireEvent.changeText(screen.getByTestId('sign-in-password'), password);
}

function startOtp(overrides: Partial<ReturnType<typeof useAuthStore.getState>['pendingOtp'] & object> = {}) {
  const now = Date.now();
  useAuthStore.getState().startOtp({
    email: 'alice@example.com',
    otpId: OTP_ID,
    purpose: 'sign_in',
    expiresAt: now + 300_000,
    resendAvailableAt: now + 30_000,
    ...overrides,
  });
}

describe('WelcomeScreen', () => {
  it('sign in / local mode', async () => {
    await render(<WelcomeScreen />);
    await fireEvent.press(screen.getByTestId('welcome-sign-in'));
    expect(mockRouter.push).toHaveBeenCalledWith('/sign-in');
    await fireEvent.press(screen.getByTestId('welcome-local'));
    expect(useAuthStore.getState().status).toBe('local');
  });
});

describe('SignInScreen', () => {
  it('validation errors, nothing sent', async () => {
    await render(<SignInScreen />);
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    expect(screen.getByTestId('sign-in-email-error')).toHaveTextContent('Enter your email.', { exact: false });
    expect(screen.getByTestId('sign-in-password-error')).toHaveTextContent('Enter your password.', { exact: false });
    expect(backend.requests).toHaveLength(0);
  });

  it('happy path -> OTP pending + navigate, password not kept', async () => {
    backend.on('POST /auth/login', { status: 200, body: { status: 'otp_required', otpId: OTP_ID, expiresIn: 300 } });
    await render(<SignInScreen />);
    await fillSignIn(' alice@example.com ');
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/verify-otp'));
    expect(useAuthStore.getState().pendingOtp).toMatchObject({ otpId: OTP_ID, email: 'alice@example.com' });
    expect(backend.calls('POST /auth/login')[0]!.body).toEqual({
      email: 'alice@example.com',
      password: 'violet-harbor-lantern-93',
    });
    expect(screen.getByTestId('sign-in-password').props.value).toBe('');
  });

  it('wrong password -> generic message', async () => {
    backend.on('POST /auth/login', { status: 401, body: errorBody(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.') });
    await render(<SignInScreen />);
    await fillSignIn();
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Email or password is incorrect.', { exact: false });
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('locked account -> 429 with Retry-After shown', async () => {
    backend.on('POST /auth/login', {
      status: 429,
      body: errorBody(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again later.'),
      headers: { 'Retry-After': '900' },
    });
    await render(<SignInScreen />);
    await fillSignIn();
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Too many attempts. Try again in 15 minutes.', { exact: false });
  });

  it('offline -> message, no request', async () => {
    online = false;
    await render(<SignInScreen />);
    await fillSignIn();
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent(/offline/i);
    expect(backend.requests).toHaveLength(0);
  });

  it('server error -> generic message', async () => {
    backend.on('POST /auth/login', { status: 500, body: errorBody(500, 'INTERNAL_ERROR', 'boom') });
    await render(<SignInScreen />);
    await fillSignIn();
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('The server had a problem. Try again later.', { exact: false });
  });

  it('double-tap submit sends ONE request', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    backend.on('POST /auth/login', async () => {
      await gate;
      return { status: 200, body: { status: 'otp_required', otpId: OTP_ID, expiresIn: 300 } };
    });
    await render(<SignInScreen />);
    await fillSignIn();
    const button = screen.getByTestId('sign-in-submit');
    // RNTL 14's fireEvent promise resolves only when the handler's promise
    // does (here: held at `gate`). Start each tap, let its act() scope close
    // (one macrotask) before the next one so act scopes never overlap, then
    // release the request and wait for all taps.
    const settleAct = () => new Promise((r) => setTimeout(r, 0));
    const taps: Promise<void>[] = [];
    for (let i = 0; i < 3; i += 1) {
      taps.push(fireEvent.press(button));
      await settleAct();
    }
    await act(async () => release());
    await Promise.all(taps);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(backend.calls('POST /auth/login')).toHaveLength(1);
  });

  it('account already has a device -> approval screen', async () => {
    backend.on('POST /auth/login', {
      status: 501,
      body: errorBody(501, 'APPROVAL_NOT_AVAILABLE', 'x', { nextStep: 'approval_required', fallback: 'POST /auth/recovery/use' }),
    });
    await render(<SignInScreen />);
    await fillSignIn();
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/approval-required'));
  });

  it('links to forgot password and recovery', async () => {
    await render(<SignInScreen />);
    await fireEvent.press(screen.getByTestId('sign-in-forgot'));
    await fireEvent.press(screen.getByTestId('sign-in-recovery'));
    expect(mockRouter.push).toHaveBeenCalledWith('/forgot-password');
    expect(mockRouter.push).toHaveBeenCalledWith('/recovery');
  });
});

describe('VerifyOtpScreen', () => {
  it('empty state when there is no pending sign-in', async () => {
    await render(<VerifyOtpScreen />);
    expect(screen.getByTestId('otp-missing')).toBeOnTheScreen();
  });

  it('validation: needs 6 digits, strips non-digits', async () => {
    startOtp();
    await render(<VerifyOtpScreen />);
    await fireEvent.changeText(screen.getByTestId('otp-code'), '12a3');
    expect(screen.getByTestId('otp-code').props.value).toBe('123');
    await fireEvent.press(screen.getByTestId('otp-submit'));
    expect(screen.getByTestId('otp-code-error')).toHaveTextContent('The code has 6 digits.', { exact: false });
    expect(backend.requests).toHaveLength(0);
  });

  it('happy path -> registration ticket stored, go to register', async () => {
    startOtp();
    backend.on('POST /auth/verify-otp', {
      status: 200,
      body: { status: 'device_registration_required', registrationTicket: 'T'.repeat(43), nonce: 'N'.repeat(43), expiresIn: 300 },
    });
    await render(<VerifyOtpScreen />);
    await fireEvent.changeText(screen.getByTestId('otp-code'), '123456');
    await fireEvent.press(screen.getByTestId('otp-submit'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/register-device'));
    expect(useAuthStore.getState().pendingRegistration?.registrationTicket).toBe('T'.repeat(43));
    expect(useAuthStore.getState().pendingOtp).toBeNull();
  });

  it('invalid / expired code -> message, field cleared', async () => {
    startOtp();
    backend.on('POST /auth/verify-otp', {
      status: 400,
      body: errorBody(400, 'OTP_INVALID', 'The code is invalid or expired. Request a new code.'),
    });
    await render(<VerifyOtpScreen />);
    await fireEvent.changeText(screen.getByTestId('otp-code'), '000000');
    await fireEvent.press(screen.getByTestId('otp-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('The code is invalid or expired', { exact: false });
    expect(screen.getByTestId('otp-code').props.value).toBe('');
  });

  it('shows the expired state of the code', async () => {
    startOtp({ expiresAt: Date.now() - 1000 });
    await render(<VerifyOtpScreen />);
    expect(screen.getByText(/The code has expired/)).toBeOnTheScreen();
  });

  it('resend cooldown: disabled with countdown, then enabled and works', async () => {
    jest.useFakeTimers({ now: Date.now() });
    try {
      startOtp({ resendAvailableAt: Date.now() + 3_000 });
      backend.on('POST /auth/otp/resend', { status: 202, body: { status: 'otp_resent' } });
      await render(<VerifyOtpScreen />);
      const resend = screen.getByTestId('otp-resend');
      expect(resend).toBeDisabled();
      expect(screen.getByText('Resend code in 3s')).toBeOnTheScreen();
      await act(async () => {
        jest.advanceTimersByTime(3_100);
      });
      expect(screen.getByTestId('otp-resend')).toBeEnabled();
      await fireEvent.press(screen.getByTestId('otp-resend'));
      await act(async () => {
        await Promise.resolve();
      });
      expect(backend.calls('POST /auth/otp/resend')).toHaveLength(1);
      expect(await screen.findByTestId('otp-info')).toHaveTextContent('A new code is on its way.', { exact: false });
      expect(screen.getByTestId('otp-resend')).toBeDisabled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('resend too soon (server cooldown) -> message + cooldown from Retry-After', async () => {
    startOtp({ resendAvailableAt: Date.now() - 1 });
    backend.on('POST /auth/otp/resend', {
      status: 429,
      body: errorBody(429, 'OTP_RESEND_TOO_SOON', 'Wait before requesting a new code.'),
      headers: { 'Retry-After': '20' },
    });
    await render(<VerifyOtpScreen />);
    await fireEvent.press(screen.getByTestId('otp-resend'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Try again in 20 seconds', { exact: false });
    expect(useAuthStore.getState().pendingOtp!.resendAvailableAt).toBeGreaterThan(Date.now() + 15_000);
  });

  it('too many wrong codes -> 429 message', async () => {
    startOtp();
    backend.on('POST /auth/verify-otp', {
      status: 429,
      body: errorBody(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts.'),
      headers: { 'Retry-After': '60' },
    });
    await render(<VerifyOtpScreen />);
    await fireEvent.changeText(screen.getByTestId('otp-code'), '111111');
    await fireEvent.press(screen.getByTestId('otp-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Try again in 1 minute', { exact: false });
  });
});

describe('RegisterDeviceScreen', () => {
  beforeEach(() => {
    useAuthStore.getState().setPendingRegistration({
      registrationTicket: 'T'.repeat(43),
      nonce: 'N'.repeat(43),
      expiresAt: Date.now() + 300_000,
    });
  });

  it('empty state without a ticket', async () => {
    useAuthStore.getState().reset();
    await render(<RegisterDeviceScreen />);
    expect(screen.getByTestId('register-missing')).toBeOnTheScreen();
  });

  it('happy path -> signed in with recovery codes to show', async () => {
    backend.on('POST /devices', {
      status: 201,
      body: { device: deviceView(), tokens: tokenPair(1), recoveryCodes: ['AAAAA-BBBBB'] },
    });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    expect(useAuthStore.getState()).toMatchObject({
      status: 'signedIn',
      deviceId: deviceView().id,
      recoveryCodesToShow: ['AAAAA-BBBBB'],
    });
  });

  it('biometric prompt cancelled -> stays, can retry', async () => {
    ctx.keys.nextSignError = new DeviceKeyError('canceled', 'Confirmation cancelled.');
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Confirmation cancelled.', { exact: false });
    expect(screen.getByTestId('register-submit')).toBeOnTheScreen();
    expect(backend.requests).toHaveLength(0);
  });

  it('no screen lock / biometrics -> explains how to fix', async () => {
    jest.spyOn(ctx.keys, 'generateKey').mockRejectedValueOnce(
      new DeviceKeyError('auth_unavailable', 'Set up a screen lock (PIN, fingerprint or face) on this phone to use OneAuth.'),
    );
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Set up a screen lock', { exact: false });
  });

  it('expired ticket -> must sign in again', async () => {
    backend.on('POST /devices', {
      status: 400,
      body: errorBody(400, 'REGISTRATION_TICKET_INVALID', 'The registration ticket is invalid or expired. Sign in again.'),
    });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    expect(await screen.findByTestId('register-restart')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('register-restart'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in');
  });

  it('426 -> update required flag set', async () => {
    const { sessionEvents } = jest.requireActual('../../src/services/app');
    const withEvents = makeServices({ backend, events: sessionEvents(ctx.storage, ctx.keys) });
    setServices(withEvents.services);
    backend.on('POST /devices', { status: 426, body: errorBody(426, 'APP_UPDATE_REQUIRED', 'Update the app.') });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    await waitFor(() => expect(useAppStatusStore.getState().updateRequired).not.toBeNull());
  });

  it('approval needed -> approval screen', async () => {
    backend.on('POST /devices', { status: 501, body: errorBody(501, 'APPROVAL_NOT_AVAILABLE', 'x') });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/approval-required'));
  });
});

describe('ApprovalRequiredScreen', () => {
  it('offers the recovery-code path', async () => {
    await render(<ApprovalRequiredScreen />);
    await fireEvent.press(screen.getByTestId('approval-use-recovery'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/recovery');
  });
});

describe('RecoveryScreen', () => {
  it('blocks screenshots', async () => {
    await render(<RecoveryScreen />);
    expect(usePreventScreenCapture).toHaveBeenCalledWith('recovery-use');
  });

  it('validation', async () => {
    await render(<RecoveryScreen />);
    await fireEvent.press(screen.getByTestId('recovery-submit'));
    expect(screen.getByTestId('recovery-code-error')).toBeOnTheScreen();
    expect(backend.requests).toHaveLength(0);
  });

  it('happy path -> OTP for recovery', async () => {
    backend.on('POST /auth/recovery/use', { status: 200, body: { status: 'otp_required', otpId: OTP_ID, expiresIn: 300 } });
    await render(<RecoveryScreen />);
    await fireEvent.changeText(screen.getByTestId('recovery-email'), 'alice@example.com');
    await fireEvent.changeText(screen.getByTestId('recovery-password'), 'violet-harbor-lantern-93');
    await fireEvent.changeText(screen.getByTestId('recovery-code'), 'abcde-12345');
    await fireEvent.press(screen.getByTestId('recovery-submit'));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/verify-otp'));
    expect(useAuthStore.getState().pendingOtp?.purpose).toBe('recovery');
    expect(backend.calls('POST /auth/recovery/use')[0]!.body).toMatchObject({ recoveryCode: 'ABCDE-12345' });
  });

  it('wrong code -> generic error', async () => {
    backend.on('POST /auth/recovery/use', { status: 401, body: errorBody(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.') });
    await render(<RecoveryScreen />);
    await fireEvent.changeText(screen.getByTestId('recovery-email'), 'alice@example.com');
    await fireEvent.changeText(screen.getByTestId('recovery-password'), 'x');
    await fireEvent.changeText(screen.getByTestId('recovery-code'), 'ABCDE-12345');
    await fireEvent.press(screen.getByTestId('recovery-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Email or password is incorrect.', { exact: false });
  });
});

describe('ForgotPasswordScreen', () => {
  it('validation + success message (same for any email)', async () => {
    backend.on('POST /auth/password/forgot', { status: 202, body: { status: 'accepted' } });
    await render(<ForgotPasswordScreen />);
    await fireEvent.press(screen.getByTestId('forgot-submit'));
    expect(screen.getByTestId('forgot-email-error')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('forgot-email'), 'alice@example.com');
    await fireEvent.press(screen.getByTestId('forgot-submit'));
    expect(await screen.findByTestId('forgot-sent')).toBeOnTheScreen();
  });

  it('rate limited', async () => {
    backend.on('POST /auth/password/forgot', { status: 429, body: errorBody(429, 'RATE_LIMITED', 'x'), headers: { 'Retry-After': '30' } });
    await render(<ForgotPasswordScreen />);
    await fireEvent.changeText(screen.getByTestId('forgot-email'), 'alice@example.com');
    await fireEvent.press(screen.getByTestId('forgot-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Try again in 30 seconds', { exact: false });
  });
});

describe('Invite / reset links', () => {
  const TOKEN = 'invite-token-abcdefghijklmnopqrstuvwxyz0123';

  it('no token -> explains to open the email link again', async () => {
    await render(<InviteScreen />);
    expect(screen.getByTestId('link-invalid')).toBeOnTheScreen();
  });

  it('token is consumed from global state (memory only)', async () => {
    useAppStatusStore.getState().setPendingLink({ kind: 'invite', token: TOKEN });
    await render(<InviteScreen />);
    expect(useAppStatusStore.getState().pendingLink).toBeNull();
    expect(screen.getByTestId('set-password-password')).toBeOnTheScreen();
  });

  it('hints update live; mismatch is caught locally', async () => {
    useAppStatusStore.getState().setPendingLink({ kind: 'invite', token: TOKEN });
    await render(<InviteScreen />);
    expect(screen.getByLabelText(/Not met: At least 12 characters/)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('set-password-password'), 'violet-harbor-lantern-93');
    expect(screen.getByLabelText(/Met: At least 12 characters/)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('set-password-confirm'), 'different');
    await fireEvent.press(screen.getByTestId('set-password-submit'));
    expect(screen.getByTestId('set-password-confirm-error')).toHaveTextContent('The passwords do not match.', { exact: false });
    expect(backend.requests).toHaveLength(0);
  });

  it('server policy violation details are listed', async () => {
    useAppStatusStore.getState().setPendingLink({ kind: 'invite', token: TOKEN });
    backend.on('POST /auth/invite/accept', {
      status: 400,
      body: errorBody(400, 'PASSWORD_POLICY_VIOLATION', 'The password does not meet the password policy.', [
        { rule: 'common_password', message: 'This password is too common. Choose a less predictable one.' },
      ]),
    });
    await render(<InviteScreen />);
    await fireEvent.changeText(screen.getByTestId('set-password-password'), 'violet-harbor-lantern-93');
    await fireEvent.changeText(screen.getByTestId('set-password-confirm'), 'violet-harbor-lantern-93');
    await fireEvent.press(screen.getByTestId('set-password-submit'));
    expect(await screen.findByTestId('set-password-policy')).toHaveTextContent(/too common/);
  });

  it('invite success -> sign in', async () => {
    useAppStatusStore.getState().setPendingLink({ kind: 'invite', token: TOKEN });
    backend.on('POST /auth/invite/accept', { status: 200, body: { status: 'active' } });
    await render(<InviteScreen />);
    await fireEvent.changeText(screen.getByTestId('invite-name'), '  Alice  ');
    await fireEvent.changeText(screen.getByTestId('set-password-password'), 'violet-harbor-lantern-93');
    await fireEvent.changeText(screen.getByTestId('set-password-confirm'), 'violet-harbor-lantern-93');
    await fireEvent.press(screen.getByTestId('set-password-submit'));
    expect(await screen.findByTestId('link-done')).toBeOnTheScreen();
    expect(backend.calls('POST /auth/invite/accept')[0]!.body).toEqual({
      token: TOKEN,
      password: 'violet-harbor-lantern-93',
      name: 'Alice',
    });
  });

  it('used / expired reset link -> invalid state', async () => {
    useAppStatusStore.getState().setPendingLink({ kind: 'reset', token: TOKEN });
    backend.on('POST /auth/password/reset', {
      status: 400,
      body: errorBody(400, 'TOKEN_INVALID', 'This link is invalid, expired or already used.'),
    });
    await render(<ResetPasswordScreen />);
    await fireEvent.changeText(screen.getByTestId('set-password-password'), 'violet-harbor-lantern-93');
    await fireEvent.changeText(screen.getByTestId('set-password-confirm'), 'violet-harbor-lantern-93');
    await fireEvent.press(screen.getByTestId('set-password-submit'));
    expect(await screen.findByTestId('link-invalid')).toBeOnTheScreen();
  });
});
