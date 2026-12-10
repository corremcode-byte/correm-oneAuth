import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import { isWebPreview } from '../../src/config/webPreview';
import type { ChallengeView } from '../../src/api/schemas';
import { simulatedRequest } from '../../src/features/approvals/approvals';
import type { PushPlatform } from '../../src/push/pushPlatform';
import ApprovalDetailScreen from '../../src/screens/ApprovalDetailScreen';
import ApprovalRequiredScreen, {
  APPROVAL_POLL_INTERVAL_MS,
} from '../../src/screens/ApprovalRequiredScreen';
import ApprovalsScreen from '../../src/screens/ApprovalsScreen';
import RegisterDeviceScreen from '../../src/screens/RegisterDeviceScreen';
import SignInScreen from '../../src/screens/SignInScreen';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';
import { setServices } from '../../src/services/app';
import { useApprovalsStore } from '../../src/stores/approvalsStore';
import { useAuthStore } from '../../src/stores/authStore';
import {
  DEVICE_ID,
  deviceView,
  errorBody,
  makeServices,
  tokenPair,
} from '../helpers/fakeBackend';
import { mockRouter, setMockParams } from '../helpers/router';

jest.mock('../../src/config/webPreview', () => ({
  isWebPreview: jest.fn(() => false),
  webPreviewProblem: jest.fn(() => null),
}));
const mockIsWebPreview = isWebPreview as jest.Mock;

const CID = '0193a1b2-0000-7000-8000-0000000000c1';
const TOKEN = 'k'.repeat(43);
const RESPONSE = `POST /challenges/${CID}/response`;
const STATUS = 'GET /auth/challenge-status';
const FAKE_TIMERS = {
  doNotFake: [
    'nextTick',
    'setImmediate',
    'queueMicrotask',
    'performance',
  ] as const,
};

function view(overrides: Partial<ChallengeView> = {}): ChallengeView {
  return {
    id: CID,
    type: 'login_admin',
    requestingApplication: 'oneauth-admin',
    status: 'pending',
    context: {
      ip: '203.0.113.7',
      location: 'Unknown location',
      browser: 'Chrome on Windows',
    },
    createdAt: '2026-12-08T10:00:00.000Z',
    expiresAt: '2026-12-08T10:02:00.000Z',
    expiresIn: 100,
    remainingAttempts: 3,
    ...overrides,
  };
}

let ctx: ReturnType<typeof makeServices>;
let online = true;

async function signIn() {
  await ctx.keys.generateKey();
  await ctx.storage.setDeviceId(DEVICE_ID);
  await ctx.storage.setRefreshToken(tokenPair(0).refreshToken);
  await ctx.client.acceptTokens(tokenPair(1));
  useAuthStore.getState().completeSignIn({ deviceId: DEVICE_ID });
}

beforeEach(() => {
  online = true;
  ctx = makeServices({ online: () => online });
  setServices(ctx.services);
  useAuthStore.getState().reset();
  useApprovalsStore.getState().reset();
  mockIsWebPreview.mockReturnValue(false);
  setMockParams({});
});

afterEach(() => setServices(null));

// ------------------------------------------------------------ list (tab) ----

describe('ApprovalsScreen (tab)', () => {
  it('local mode: explains that there is nothing to approve, no network', async () => {
    useAuthStore.getState().enterLocalMode();
    await render(<ApprovalsScreen />);
    expect(screen.getByTestId('approvals-local')).toBeOnTheScreen();
    expect(ctx.backend.requests).toHaveLength(0);
  });

  it('signed in: loads once (one bearer GET, no biometric prompt) and lists the request; tap opens it', async () => {
    await signIn();
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [view()] },
    });
    await render(<ApprovalsScreen />);
    expect(await screen.findByTestId(`approval-item-${CID}`)).toHaveTextContent(
      'OneAuth admin panel',
      {
        exact: false,
      },
    );
    expect(
      screen.getByTestId(`approval-item-countdown-${CID}`),
    ).toHaveTextContent('Expires in 1:40');
    expect(ctx.backend.calls('GET /challenges/pending')).toHaveLength(1);
    expect(ctx.keys.prompts).toEqual([]);
    const [req] = ctx.backend.calls('GET /challenges/pending');
    expect(req!.headers['x-oneauth-signature']).toBeUndefined();
    await fireEvent.press(screen.getByTestId(`approval-item-${CID}`));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/approval/[id]',
      params: { id: CID },
    });
  });

  it('empty state', async () => {
    await signIn();
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [] },
    });
    await render(<ApprovalsScreen />);
    expect(await screen.findByTestId('approvals-empty')).toBeOnTheScreen();
  });

  it('loading state while the request is in flight', async () => {
    await signIn();
    let release!: () => void;
    ctx.backend.on(
      'GET /challenges/pending',
      () =>
        new Promise(
          (r) => (release = () => r({ status: 200, body: { challenges: [] } })),
        ),
    );
    await render(<ApprovalsScreen />);
    expect(
      await screen.findByLabelText('Checking for sign-in requests'),
    ).toBeOnTheScreen();
    await act(async () => release());
    expect(await screen.findByTestId('approvals-empty')).toBeOnTheScreen();
  });

  it('network failure: error + Try again', async () => {
    await signIn();
    online = false;
    await render(<ApprovalsScreen />);
    expect(await screen.findByTestId('approvals-error')).toHaveTextContent(
      'You are offline',
      { exact: false },
    );
    online = true;
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [view()] },
    });
    await fireEvent.press(screen.getByTestId('approvals-retry'));
    expect(await screen.findByTestId(`approval-item-${CID}`)).toBeOnTheScreen();
  });

  it('expired session (refresh refused) shows an error, no crash', async () => {
    await signIn();
    ctx.client.clearAccessToken();
    ctx.backend.on('POST /auth/refresh', {
      status: 401,
      body: errorBody(401, 'INVALID_GRANT', 'Sign in again.'),
    });
    await render(<ApprovalsScreen />);
    expect(await screen.findByTestId('approvals-error')).toHaveTextContent(
      'Sign in again.',
    );
  });

  it('a push arriving while open reloads the list', async () => {
    await signIn();
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [] },
    });
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [view()] },
    });
    await render(<ApprovalsScreen />);
    await screen.findByTestId('approvals-empty');
    await act(async () => useApprovalsStore.getState().markIncoming());
    expect(await screen.findByTestId(`approval-item-${CID}`)).toBeOnTheScreen();
    expect(ctx.backend.calls('GET /challenges/pending')).toHaveLength(2);
  });

  it('Refresh reloads; a second tap while loading sends nothing more', async () => {
    await signIn();
    let calls = 0;
    let release!: () => void;
    ctx.backend.on('GET /challenges/pending', () => {
      calls += 1;
      const reply = { status: 200, body: { challenges: [] } };
      return calls === 1
        ? reply
        : new Promise((r) => (release = () => r(reply)));
    });
    await render(<ApprovalsScreen />);
    await screen.findByTestId('approvals-empty');
    await fireEvent.press(screen.getByTestId('approvals-refresh'));
    await fireEvent.press(screen.getByTestId('approvals-refresh'));
    await act(async () => release());
    await waitFor(() =>
      expect(useApprovalsStore.getState().load).toBe('ready'),
    );
    expect(ctx.backend.calls('GET /challenges/pending')).toHaveLength(2);
  });

  it('web preview: simulate an incoming request (no server)', async () => {
    mockIsWebPreview.mockReturnValue(true);
    useAuthStore.getState().enterLocalMode();
    await render(<ApprovalsScreen />);
    expect(screen.getByTestId('approvals-web-note')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('approvals-simulate'));
    const [item] = useApprovalsStore.getState().items;
    expect(
      await screen.findByTestId(`approval-item-${item!.id}`),
    ).toBeOnTheScreen();
    expect(ctx.backend.requests).toHaveLength(0);
  });
});

// ----------------------------------------------------------------- detail ----

async function openDetail(overrides: Partial<ChallengeView> = {}) {
  await signIn();
  useApprovalsStore.getState().setItems([view(overrides)], Date.now());
  setMockParams({ id: CID });
  await render(<ApprovalDetailScreen />);
}

async function typeNumber(value: string) {
  await fireEvent.changeText(screen.getByTestId('approval-number'), value);
}

describe('ApprovalDetailScreen', () => {
  it('shows app, browser, location, IP, countdown; Approve needs 2 digits', async () => {
    await openDetail();
    expect(screen.getByText('Are you trying to sign in?')).toBeOnTheScreen();
    const context = screen.getByTestId('approval-context');
    expect(context).toHaveTextContent('OneAuth admin panel', { exact: false });
    expect(context).toHaveTextContent('Chrome on Windows', { exact: false });
    expect(context).toHaveTextContent('Unknown location', { exact: false });
    expect(context).toHaveTextContent('203.0.113.7', { exact: false });
    expect(screen.getByTestId('approval-countdown')).toHaveTextContent(
      'Expires in 1:40',
    );
    expect(screen.getByTestId('approval-approve')).toBeDisabled();
    await typeNumber('4a7x9');
    expect(screen.getByTestId('approval-number').props.value).toBe('47');
    expect(screen.getByTestId('approval-approve')).toBeEnabled();
  });

  it('approve: ONE biometric prompt, body-signed, approved screen, removed from the list; Done goes back', async () => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status: 200,
      body: { id: CID, status: 'approved' },
    });
    await typeNumber('47');
    await fireEvent.press(screen.getByTestId('approval-approve'));
    expect(
      await screen.findByTestId('approval-result-approved'),
    ).toBeOnTheScreen();
    expect(ctx.keys.prompts).toEqual(['Confirm to approve this sign-in']);
    const [req] = ctx.backend.calls(RESPONSE);
    expect(req!.body).toMatchObject({ decision: 'approve', number: '47' });
    expect(req!.headers['x-oneauth-signature']).toBeUndefined();
    expect(useApprovalsStore.getState().items).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('approval-done'));
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('wrong number: message with attempts left, input cleared, still answerable', async () => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status: 400,
      body: errorBody(400, 'CHALLENGE_NUMBER_MISMATCH', 'x', {
        remainingAttempts: 1,
        status: 'pending',
      }),
    });
    await typeNumber('12');
    await fireEvent.press(screen.getByTestId('approval-approve'));
    expect(
      await screen.findByTestId('approval-number-error'),
    ).toHaveTextContent('1 attempt left', {
      exact: false,
    });
    expect(screen.getByTestId('approval-number').props.value).toBe('');
    expect(screen.getByTestId('approval-deny')).toBeEnabled();
  });

  it('last wrong number: blocked', async () => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status: 400,
      body: errorBody(400, 'CHALLENGE_NUMBER_MISMATCH', 'x', {
        remainingAttempts: 0,
        status: 'failed',
      }),
    });
    await typeNumber('12');
    await fireEvent.press(screen.getByTestId('approval-approve'));
    expect(
      await screen.findByTestId('approval-result-blocked'),
    ).toBeOnTheScreen();
  });

  it('deny -> denied (no number sent)', async () => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status: 200,
      body: { id: CID, status: 'denied' },
    });
    await typeNumber('47');
    await fireEvent.press(screen.getByTestId('approval-deny'));
    expect(
      await screen.findByTestId('approval-result-denied'),
    ).toBeOnTheScreen();
    expect(ctx.backend.calls(RESPONSE)[0]!.body).not.toHaveProperty('number');
    expect(ctx.keys.prompts).toEqual(['Confirm to deny this sign-in']);
  });

  it('"This wasn\'t me" asks for confirmation; Cancel sends nothing; confirm reports', async () => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status: 200,
      body: { id: CID, status: 'not_me' },
    });
    await fireEvent.press(screen.getByTestId('approval-not-me'));
    expect(screen.getByTestId('approval-not-me-box')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('approval-not-me-cancel'));
    expect(ctx.backend.calls(RESPONSE)).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('approval-not-me'));
    await fireEvent.press(screen.getByTestId('approval-not-me-confirm'));
    expect(
      await screen.findByTestId('approval-result-not_me'),
    ).toHaveTextContent('administrator', {
      exact: false,
    });
    expect(ctx.backend.calls(RESPONSE)[0]!.body).toMatchObject({
      decision: 'not_me',
    });
  });

  it.each([
    [
      409,
      'CHALLENGE_ALREADY_ANSWERED',
      { status: 'approved' },
      'approval-result-already_answered',
    ],
    [410, 'CHALLENGE_EXPIRED', undefined, 'approval-result-expired'],
    [404, 'CHALLENGE_NOT_FOUND', undefined, 'approval-result-gone'],
  ])('server %i %s -> %s', async (status, code, details, testId) => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status,
      body: errorBody(status, code, 'x', details),
    });
    await fireEvent.press(screen.getByTestId('approval-deny'));
    expect(await screen.findByTestId(testId)).toBeOnTheScreen();
  });

  it('network failure: banner, the request stays, retry works', async () => {
    await openDetail();
    online = false;
    await fireEvent.press(screen.getByTestId('approval-deny'));
    expect(await screen.findByTestId('approval-error')).toHaveTextContent(
      'You are offline',
      { exact: false },
    );
    expect(screen.getByTestId('approval-deny')).toBeEnabled();
    online = true;
    ctx.backend.on(RESPONSE, {
      status: 200,
      body: { id: CID, status: 'denied' },
    });
    await fireEvent.press(screen.getByTestId('approval-deny'));
    expect(
      await screen.findByTestId('approval-result-denied'),
    ).toBeOnTheScreen();
  });

  it('429 rate limit -> wait message', async () => {
    await openDetail();
    ctx.backend.on(RESPONSE, {
      status: 429,
      body: errorBody(429, 'RATE_LIMITED', 'x'),
      headers: { 'Retry-After': '30' },
    });
    await fireEvent.press(screen.getByTestId('approval-deny'));
    expect(await screen.findByTestId('approval-error')).toHaveTextContent(
      'Try again in 30 seconds',
      {
        exact: false,
      },
    );
  });

  it('biometric cancelled: message, nothing sent', async () => {
    await openDetail();
    ctx.keys.nextSignError = new DeviceKeyError(
      'canceled',
      'Confirmation was cancelled.',
    );
    await typeNumber('47');
    await fireEvent.press(screen.getByTestId('approval-approve'));
    expect(await screen.findByTestId('approval-error')).toHaveTextContent(
      'cancelled',
      { exact: false },
    );
    expect(ctx.backend.calls(RESPONSE)).toHaveLength(0);
  });

  it('double tap while busy -> ONE request', async () => {
    await openDetail();
    let release!: () => void;
    ctx.backend.on(
      RESPONSE,
      () =>
        new Promise(
          (r) =>
            (release = () =>
              r({ status: 200, body: { id: CID, status: 'denied' } })),
        ),
    );
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const taps = [fireEvent.press(screen.getByTestId('approval-deny'))];
    await settle();
    taps.push(fireEvent.press(screen.getByTestId('approval-deny')));
    await settle();
    await act(async () => release());
    await Promise.all(taps);
    expect(
      await screen.findByTestId('approval-result-denied'),
    ).toBeOnTheScreen();
    expect(ctx.backend.calls(RESPONSE)).toHaveLength(1);
  });

  it('countdown reaches 0 -> expired, no buttons', async () => {
    jest.useFakeTimers({
      now: Date.now(),
      ...FAKE_TIMERS,
      doNotFake: [...FAKE_TIMERS.doNotFake],
    });
    try {
      await openDetail({ expiresIn: 2 });
      expect(screen.getByTestId('approval-approve')).toBeOnTheScreen();
      await act(async () => {
        jest.advanceTimersByTime(2_100);
      });
      expect(screen.getByTestId('approval-result-expired')).toBeOnTheScreen();
      expect(screen.queryByTestId('approval-approve')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('opened from a notification with an empty list: loads it, then shows the request', async () => {
    await signIn();
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [view()] },
    });
    setMockParams({ id: CID });
    await render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-approve')).toBeOnTheScreen();
  });

  it('opened from a notification for an answered / expired request -> "no longer waiting"', async () => {
    await signIn();
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [] },
    });
    setMockParams({ id: CID });
    await render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-gone')).toBeOnTheScreen();
    expect(ctx.backend.calls('GET /challenges/pending')).toHaveLength(1);
  });

  it('opened offline from a notification -> error + Try again', async () => {
    await signIn();
    online = false;
    setMockParams({ id: CID });
    await render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-load-error')).toBeOnTheScreen();
    online = true;
    ctx.backend.on('GET /challenges/pending', {
      status: 200,
      body: { challenges: [view()] },
    });
    await fireEvent.press(screen.getByTestId('approval-load-retry'));
    expect(await screen.findByTestId('approval-approve')).toBeOnTheScreen();
  });

  it('web preview simulated request: shows the number hint and approves locally', async () => {
    const sim = simulatedRequest();
    useApprovalsStore.getState().addSimulated(sim);
    setMockParams({ id: sim.id });
    await render(<ApprovalDetailScreen />);
    expect(screen.getByTestId('approval-sim-number')).toHaveTextContent(
      sim.simulatedNumber!,
      { exact: false },
    );
    await typeNumber(sim.simulatedNumber!);
    await fireEvent.press(screen.getByTestId('approval-approve'));
    expect(
      await screen.findByTestId('approval-result-approved'),
    ).toBeOnTheScreen();
    expect(ctx.backend.requests).toHaveLength(0);
  });

  it('device_registration request has its own title', async () => {
    await openDetail({
      type: 'device_registration',
      requestingApplication: 'oneauth-mobile',
    });
    expect(
      screen.getByText('Add a new phone to your account?'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('approval-context')).toHaveTextContent(
      'OneAuth app on a new phone',
      {
        exact: false,
      },
    );
  });
});

// ------------------------------------------------- new phone: waiting ----

function startApproval(expiresInMs = 120_000) {
  useAuthStore.getState().startApproval({
    challengeId: CID,
    challengeToken: TOKEN,
    number: '47',
    expiresAt: Date.now() + expiresInMs,
  });
}

const APPROVED = {
  status: 200,
  body: {
    status: 'approved',
    registrationTicket: 'r'.repeat(43),
    nonce: 'n'.repeat(43),
    expiresIn: 300,
  },
};

describe('ApprovalRequiredScreen (new phone waiting)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: Date.now(),
      doNotFake: [...FAKE_TIMERS.doNotFake],
    });
  });
  afterEach(() => jest.useRealTimers());

  async function tick(ms = APPROVAL_POLL_INTERVAL_MS) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  it('no pending request (old 501 / 409): explains + recovery fallback', async () => {
    await render(<ApprovalRequiredScreen />);
    expect(
      screen.getByText('This account already has a phone'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('approval-use-recovery'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/recovery');
  });

  it('shows the number + countdown; polls with the token header; approved -> register this phone', async () => {
    startApproval();
    ctx.backend.on(STATUS, {
      status: 200,
      body: { status: 'pending', number: '47', expiresIn: 100, expiresAt: 'x' },
    });
    ctx.backend.on(STATUS, APPROVED);
    await render(<ApprovalRequiredScreen />);
    expect(screen.getByTestId('waiting-number')).toHaveTextContent('47');
    expect(screen.getByTestId('waiting-countdown')).toHaveTextContent(
      'Expires in 2:00',
    );
    await tick();
    await tick();
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/register-device'),
    );
    const calls = ctx.backend.calls(STATUS);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers['x-oneauth-challenge-token']).toBe(TOKEN);
    expect(calls[0]!.path).toBe('/auth/challenge-status');
    expect(useAuthStore.getState().pendingRegistration).toMatchObject({
      registrationTicket: 'r'.repeat(43),
    });
    expect(useAuthStore.getState().pendingApproval).toBeNull();
  });

  it.each([
    ['denied', 'waiting-denied'],
    ['not_me', 'waiting-denied'],
    ['failed', 'waiting-failed'],
    ['cancelled', 'waiting-cancelled'],
    ['expired', 'waiting-expired'],
    ['completed', 'waiting-expired'],
  ])('server says %s -> %s; polling stops', async (status, testId) => {
    startApproval();
    ctx.backend.on(STATUS, { status: 200, body: { status } });
    await render(<ApprovalRequiredScreen />);
    await tick();
    expect(await screen.findByTestId(testId)).toBeOnTheScreen();
    await tick();
    await tick();
    expect(ctx.backend.calls(STATUS)).toHaveLength(1);
  });

  it('unknown token (404) -> expired', async () => {
    startApproval();
    ctx.backend.on(STATUS, {
      status: 404,
      body: errorBody(404, 'CHALLENGE_NOT_FOUND', 'x'),
    });
    await render(<ApprovalRequiredScreen />);
    await tick();
    expect(await screen.findByTestId('waiting-expired')).toBeOnTheScreen();
  });

  it('offline / server error: "still trying" and keeps polling until approved', async () => {
    startApproval();
    online = false;
    await render(<ApprovalRequiredScreen />);
    await tick();
    expect(await screen.findByTestId('waiting-connection')).toHaveTextContent(
      'Still trying',
      { exact: false },
    );
    online = true;
    ctx.backend.on(STATUS, {
      status: 503,
      body: errorBody(503, 'SERVICE_UNAVAILABLE', 'x'),
    });
    ctx.backend.on(STATUS, APPROVED);
    await tick();
    await tick();
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/register-device'),
    );
  });

  it('timeout: nobody approved before the deadline -> expired; Sign in again', async () => {
    startApproval(4_000);
    ctx.backend.on(STATUS, {
      status: 200,
      body: { status: 'pending', number: '47', expiresIn: 1, expiresAt: 'x' },
    });
    await render(<ApprovalRequiredScreen />);
    await tick(4_100);
    expect(await screen.findByTestId('waiting-expired')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('waiting-restart'));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in'),
    );
    expect(ctx.backend.calls('DELETE /auth/challenge-status')).toHaveLength(0);
  });

  it('Cancel: tells the server (DELETE with the token), forgets the request, back to sign in', async () => {
    startApproval();
    ctx.backend.on('DELETE /auth/challenge-status', {
      status: 200,
      body: { status: 'cancelled' },
    });
    await render(<ApprovalRequiredScreen />);
    await fireEvent.press(screen.getByTestId('waiting-cancel'));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in'),
    );
    const [del] = ctx.backend.calls('DELETE /auth/challenge-status');
    expect(del!.headers['x-oneauth-challenge-token']).toBe(TOKEN);
    expect(useAuthStore.getState().pendingApproval).toBeNull();
  });

  it('Cancel works offline too (best effort)', async () => {
    startApproval();
    online = false;
    await render(<ApprovalRequiredScreen />);
    await fireEvent.press(screen.getByTestId('waiting-cancel'));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in'),
    );
  });

  it('lost the other phone: recovery code fallback (request cancelled)', async () => {
    startApproval();
    ctx.backend.on('DELETE /auth/challenge-status', {
      status: 200,
      body: { status: 'cancelled' },
    });
    await render(<ApprovalRequiredScreen />);
    await fireEvent.press(screen.getByTestId('approval-use-recovery'));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/recovery'),
    );
    expect(ctx.backend.calls('DELETE /auth/challenge-status')).toHaveLength(1);
  });
});

// ------------------------------------------- sign-in / register changes ----

function pendingRegistration() {
  useAuthStore.getState().setPendingRegistration({
    registrationTicket: 't'.repeat(43),
    nonce: 'n'.repeat(43),
    expiresAt: Date.now() + 300_000,
  });
}

describe('Phase 4 changes in sign-in and registration', () => {
  async function submitSignIn() {
    await render(<SignInScreen />);
    await fireEvent.changeText(
      screen.getByTestId('sign-in-email'),
      'alice@example.com',
    );
    await fireEvent.changeText(
      screen.getByTestId('sign-in-password'),
      'violet-harbor-lantern-93',
    );
    await fireEvent.press(screen.getByTestId('sign-in-submit'));
  }

  it('login answers approval_required -> waiting screen with the number; password cleared', async () => {
    ctx.backend.on('POST /auth/login', {
      status: 200,
      body: {
        status: 'approval_required',
        challengeId: CID,
        challengeToken: TOKEN,
        number: '47',
        expiresIn: 120,
        expiresAt: '2026-12-08T10:02:00.000Z',
        fallback: 'recovery_code',
      },
    });
    await submitSignIn();
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith('/approval-required'),
    );
    expect(useAuthStore.getState().pendingApproval).toMatchObject({
      challengeToken: TOKEN,
      number: '47',
    });
    expect(screen.getByTestId('sign-in-password').props.value).toBe('');
  });

  it('login 409 APPROVAL_REQUIRED -> approval screen (fallback)', async () => {
    ctx.backend.on('POST /auth/login', {
      status: 409,
      body: errorBody(409, 'APPROVAL_REQUIRED', 'x'),
    });
    await submitSignIn();
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith('/approval-required'),
    );
  });

  it('login 409 MAX_DEVICES_REACHED -> clear message', async () => {
    ctx.backend.on('POST /auth/login', {
      status: 409,
      body: errorBody(
        409,
        'MAX_DEVICES_REACHED',
        'The maximum number of devices is reached. Remove a device first.',
      ),
    });
    await submitSignIn();
    expect(await screen.findByTestId('error-banner')).toHaveTextContent(
      'maximum number of devices',
      {
        exact: false,
      },
    );
  });

  it('registration sends the push token (permission granted) and remembers it', async () => {
    const platform: PushPlatform = {
      supported: true,
      configureForeground: jest.fn(),
      ensureChannel: jest.fn(async () => undefined),
      getPermission: jest.fn(async () => 'undetermined' as const),
      requestPermission: jest.fn(async () => 'granted' as const),
      getToken: jest.fn(async () => ({
        provider: 'fcm' as const,
        token: 'f'.repeat(140),
      })),
      onTokenChange: jest.fn(() => () => undefined),
      onTap: jest.fn(() => () => undefined),
      onForeground: jest.fn(() => () => undefined),
      lastTap: jest.fn(async () => null),
    };
    setServices({ ...ctx.services, push: platform });
    pendingRegistration();
    ctx.backend.on('POST /devices', {
      status: 201,
      body: { device: deviceView(), tokens: tokenPair(1) },
    });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    expect(ctx.backend.calls('POST /devices')[0]!.body).toMatchObject({
      pushProvider: 'fcm',
      pushToken: 'f'.repeat(140),
    });
    expect(await ctx.storage.getSentPushToken()).toBe(`fcm:${'f'.repeat(140)}`);
  });

  it('registration without push still works (no push fields)', async () => {
    pendingRegistration();
    ctx.backend.on('POST /devices', {
      status: 201,
      body: { device: deviceView(), tokens: tokenPair(1) },
    });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    expect(ctx.backend.calls('POST /devices')[0]!.body).not.toHaveProperty(
      'pushToken',
    );
  });

  it('registration answered 409 APPROVAL_REQUIRED -> approval screen', async () => {
    pendingRegistration();
    ctx.backend.on('POST /devices', {
      status: 409,
      body: errorBody(409, 'APPROVAL_REQUIRED', 'x'),
    });
    await render(<RegisterDeviceScreen />);
    await fireEvent.press(screen.getByTestId('register-submit'));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith('/approval-required'),
    );
  });
});
