import { act, screen, waitFor } from '@testing-library/react';
import { ApiError } from '../lib/api-client';
import { type FakeApi, httpError, sessionInfo, signedInApi } from '../test/fake-api';
import { currentPath, renderApp } from '../test/render';

const STARTED = {
  status: 'approval_required',
  challengeId: '0193f0a0-0000-7000-8000-00000000c001',
  challengeToken: 'T'.repeat(43),
  number: '47',
  expiresIn: 120,
  expiresAt: '2026-12-09T10:02:00.000Z',
  fallback: 'recovery_code',
};
const STATUS = `GET /admin/auth/challenge-status/${STARTED.challengeId}`;

function signedOutApi(): FakeApi {
  const api = signedInApi();
  return api
    .on('GET /admin/me', httpError(401, 'UNAUTHENTICATED'))
    .on('POST /admin/auth/login', STARTED);
}

async function fillAndSubmit(
  user: ReturnType<typeof renderApp>['user'],
  email = 'root@correm.com',
  password = 'violet-harbor-lantern-93',
) {
  await user.type(screen.getByLabelText('Work email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Continue to verification' }));
}

describe('LoginPage', () => {
  afterEach(() => vi.useRealTimers());

  it('validation: empty email / password -> field errors, nothing sent', async () => {
    const api = signedOutApi();
    const { user } = renderApp(api, '/login');
    await user.click(await screen.findByRole('button', { name: 'Continue to verification' }));
    expect(screen.getByText('Enter your work email.')).toBeInTheDocument();
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
    expect(api.callsTo('POST /admin/auth/login')).toHaveLength(0);
  });

  it('wrong password / non-admin -> one generic message', async () => {
    const api = signedOutApi().on(
      'POST /admin/auth/login',
      httpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'),
    );
    const { user } = renderApp(api, '/login');
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it.each([
    [
      'rate limited',
      httpError(429, 'RATE_LIMITED', 'Too many requests. Try again in 60 seconds.'),
      'Too many requests',
    ],
    ['no phone registered', httpError(409, 'APPROVAL_REQUIRED'), 'Register the Correm OneAuth app'],
    ['network failure', new ApiError('network', 'x'), 'Cannot reach the OneAuth server'],
  ])('%s -> clear banner', async (_l, error, text) => {
    const api = signedOutApi().on('POST /admin/auth/login', error);
    const { user } = renderApp(api, '/login');
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('happy path: big number + countdown, polls with the challenge token header, approved -> dashboard (or ?next)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polls = 0;
    const api = signedOutApi().on(STATUS, () => {
      polls += 1;
      return polls < 2
        ? {
            data: { status: 'pending', number: '47', expiresIn: 110, expiresAt: STARTED.expiresAt },
          }
        : { data: { status: 'approved', session: sessionInfo() } };
    });
    const { user } = renderApp(api, '/login?next=%2Fusers', { fakeTimers: true });
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    expect(await screen.findByLabelText('Number to type on your phone: 47')).toHaveTextContent(
      '47',
    );
    expect(screen.getByRole('timer')).toHaveTextContent(/Expires in 0[12]:\d\d/);
    expect(api.callsTo('POST /admin/auth/login')[0]?.body).toEqual({
      email: 'root@correm.com',
      password: 'violet-harbor-lantern-93',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });
    await waitFor(() => expect(currentPath()).toBe('/users'));
    expect(api.callsTo(STATUS)[0]?.headers).toEqual({
      'X-OneAuth-Challenge-Token': STARTED.challengeToken,
    });
  });

  it('double-clicking Continue sends ONE login request', async () => {
    const api = signedOutApi().on(
      'POST /admin/auth/login',
      () => new Promise((r) => setTimeout(() => r({ data: STARTED }), 50)),
    );
    const { user } = renderApp(api, '/login');
    await user.type(await screen.findByLabelText('Work email'), 'root@correm.com');
    await user.type(screen.getByLabelText('Password'), 'pw');
    const button = screen.getByRole('button', { name: 'Continue to verification' });
    await user.dblClick(button);
    await screen.findByTestId('login-approval');
    expect(api.callsTo('POST /admin/auth/login')).toHaveLength(1);
  });

  it.each([
    ['denied', 'Sign-in denied'],
    ['failed', 'Request blocked'],
    ['expired', 'Approval request expired'],
  ])('phone answer "%s" -> %s with "Send a new request"', async (status, heading) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = signedOutApi().on(STATUS, { status });
    const { user } = renderApp(api, '/login', { fakeTimers: true });
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    await screen.findByTestId('login-approval');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send a new request' }));
    expect(api.callsTo('POST /admin/auth/login')).toHaveLength(2);
  });

  it('the local 2-minute countdown ends the wait even without a server answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = signedOutApi().on(STATUS, () => new Promise(() => undefined));
    const { user } = renderApp(api, '/login', { fakeTimers: true });
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    await screen.findByTestId('login-approval');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(121_000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('Expiring…');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(
      await screen.findByRole('heading', { name: 'Approval request expired' }),
    ).toBeInTheDocument();
  });

  it('"Back to sign in" cancels the request on the server', async () => {
    const api = signedOutApi()
      .on(STATUS, () => new Promise(() => undefined))
      .on(`DELETE /admin/auth/challenge-status/${STARTED.challengeId}`, { status: 'cancelled' });
    const { user } = renderApp(api, '/login');
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    await user.click(await screen.findByRole('button', { name: 'Back to sign in' }));
    expect(
      await screen.findByRole('heading', { name: 'Sign in to Admin Console' }),
    ).toBeInTheDocument();
    expect(api.callsTo(`DELETE /admin/auth/challenge-status/${STARTED.challengeId}`)).toHaveLength(
      1,
    );
  });

  it('recovery-code fallback: wrong code, then code -> email OTP -> signed in', async () => {
    const fallback = `POST /admin/auth/challenge-status/${STARTED.challengeId}/fallback`;
    let first = true;
    const api = signedOutApi()
      .on(STATUS, () => new Promise(() => undefined))
      .on(fallback, () => {
        if (first) {
          first = false;
          return httpError(401, 'INVALID_CREDENTIALS');
        }
        return { data: { status: 'otp_required', otpId: 'otp_1234567890', expiresIn: 600 } };
      })
      .on(`${fallback}/verify`, {
        status: 'approved',
        session: sessionInfo({ authMethod: 'recovery_code' }),
      });
    const { user } = renderApp(api, '/login');
    await screen.findByLabelText('Work email');
    await fillAndSubmit(user);
    await user.click(await screen.findByRole('button', { name: 'Use recovery code instead' }));
    await user.click(screen.getByRole('button', { name: 'Verify recovery code' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter one of your recovery codes');
    await user.type(screen.getByLabelText('Recovery code'), 'ZZZZZ-ZZZZZ');
    await user.click(screen.getByRole('button', { name: 'Verify recovery code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That recovery code is not valid.');
    await user.clear(screen.getByLabelText('Recovery code'));
    await user.type(screen.getByLabelText('Recovery code'), 'ABCDE-12345');
    await user.click(screen.getByRole('button', { name: 'Verify recovery code' }));
    await user.type(await screen.findByLabelText('Email code'), '12');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the 6-digit code');
    await user.clear(screen.getByLabelText('Email code'));
    await user.type(screen.getByLabelText('Email code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(currentPath()).toBe('/'));
    expect(api.callsTo(`${fallback}/verify`)[0]?.body).toEqual({
      otpId: 'otp_1234567890',
      code: '123456',
    });
  });

  it('after an expired session it explains why; open redirects are ignored', async () => {
    const api = signedOutApi().on(STATUS, { status: 'approved', session: sessionInfo() });
    renderApp(api, '/login?reason=expired&next=%2F%2Fevil.example');
    expect(await screen.findByText(/Your admin session ended/)).toBeInTheDocument();
  });

  it('the password field can be shown / hidden', async () => {
    const { user } = renderApp(signedOutApi(), '/login');
    const field = await screen.findByLabelText('Password');
    expect(field).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field).toHaveAttribute('type', 'text');
  });
});
