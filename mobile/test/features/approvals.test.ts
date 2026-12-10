import { ApiError } from '../../src/api/errors';
import type { ChallengeView } from '../../src/api/schemas';
import {
  answerRequest,
  applicationLabel,
  formatCountdown,
  loadPendingApprovals,
  requestTitle,
  simulatedRequest,
} from '../../src/features/approvals/approvals';
import {
  toPendingRequest,
  useApprovalsStore,
} from '../../src/stores/approvalsStore';

const CID = '0193a1b2-0000-7000-8000-0000000000c1';

export function challengeView(
  overrides: Partial<ChallengeView> = {},
): ChallengeView {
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

function httpError(status: number, code: string, details?: unknown) {
  return new ApiError({ kind: 'http', status, code, message: code, details });
}

beforeEach(() => useApprovalsStore.getState().reset());

describe('labels and formatting', () => {
  it('application labels', () => {
    expect(applicationLabel('oneauth-admin')).toBe('OneAuth admin panel');
    expect(applicationLabel('oneauth-mobile')).toBe(
      'OneAuth app on a new phone',
    );
    expect(applicationLabel('payroll')).toBe('payroll');
  });
  it('titles', () => {
    expect(requestTitle({ type: 'device_registration' })).toBe(
      'Add a new phone to your account?',
    );
    expect(requestTitle({ type: 'generic' })).toBe('Confirm an admin action?');
    expect(requestTitle({ type: 'login_admin' })).toBe(
      'Are you trying to sign in?',
    );
  });
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [65, '1:05'],
    [120, '2:00'],
    [-3, '0:00'],
  ])('formatCountdown(%i) = %s', (s, out) =>
    expect(formatCountdown(s)).toBe(out),
  );
});

describe('store', () => {
  it('local deadline from expiresIn (phone clock does not matter); only pending kept', () => {
    useApprovalsStore
      .getState()
      .setItems(
        [challengeView(), challengeView({ id: 'x', status: 'approved' })],
        1_000,
      );
    const { items, load } = useApprovalsStore.getState();
    expect(load).toBe('ready');
    expect(items).toHaveLength(1);
    expect(items[0]!.deadline).toBe(1_000 + 100_000);
  });
  it('refresh keeps simulated requests; reset clears everything', () => {
    const sim = simulatedRequest(0);
    useApprovalsStore.getState().addSimulated(sim);
    useApprovalsStore.getState().markIncoming();
    useApprovalsStore.getState().setItems([challengeView()], 0);
    expect(useApprovalsStore.getState().items.map((i) => i.id)).toEqual([
      CID,
      sim.id,
    ]);
    expect(useApprovalsStore.getState().incoming).toBe(false);
    useApprovalsStore.getState().reset();
    expect(useApprovalsStore.getState().items).toEqual([]);
  });
  it('requestOpen / consumeOpen hand out the id once', () => {
    useApprovalsStore.getState().requestOpen(CID);
    expect(useApprovalsStore.getState().consumeOpen()).toBe(CID);
    expect(useApprovalsStore.getState().consumeOpen()).toBeNull();
  });
});

describe('loadPendingApprovals', () => {
  it('success -> ready list', async () => {
    await loadPendingApprovals(
      { pendingChallenges: async () => ({ challenges: [challengeView()] }) },
      () => 0,
    );
    expect(useApprovalsStore.getState().items).toHaveLength(1);
  });
  it('failure -> error state with a user message (never throws)', async () => {
    await loadPendingApprovals({
      pendingChallenges: async () => {
        throw new ApiError({
          kind: 'offline',
          message: 'You are offline. Check your connection and try again.',
        });
      },
    });
    expect(useApprovalsStore.getState()).toMatchObject({
      load: 'error',
      error: 'You are offline. Check your connection and try again.',
    });
  });
});

describe('answerRequest', () => {
  const item = () => toPendingRequest(challengeView(), Date.now());

  beforeEach(() =>
    useApprovalsStore.getState().setItems([challengeView()], Date.now()),
  );

  it.each([
    ['approve', 'approved'],
    ['deny', 'denied'],
    ['not_me', 'not_me'],
  ] as const)(
    '%s -> done(%s), removed from the list',
    async (decision, status) => {
      const api = {
        respondChallenge: jest.fn(async () => ({ id: CID, status })),
      };
      expect(await answerRequest(api, item(), decision, '47')).toEqual({
        kind: 'done',
        status,
      });
      expect(api.respondChallenge).toHaveBeenCalledWith(
        CID,
        decision,
        decision === 'approve' ? '47' : undefined,
      );
      expect(useApprovalsStore.getState().items).toHaveLength(0);
    },
  );

  it.each([
    [
      httpError(400, 'CHALLENGE_NUMBER_MISMATCH', {
        remainingAttempts: 2,
        status: 'pending',
      }),
      { kind: 'wrong_number', remainingAttempts: 2 },
      1,
    ],
    [
      httpError(400, 'CHALLENGE_NUMBER_MISMATCH', {
        remainingAttempts: 0,
        status: 'failed',
      }),
      { kind: 'blocked' },
      0,
    ],
    [
      httpError(409, 'CHALLENGE_ALREADY_ANSWERED', { status: 'approved' }),
      { kind: 'already_answered' },
      0,
    ],
    [
      httpError(409, 'CHALLENGE_ALREADY_ANSWERED', { status: 'failed' }),
      { kind: 'blocked' },
      0,
    ],
    [
      httpError(409, 'CHALLENGE_ALREADY_ANSWERED', { status: 'expired' }),
      { kind: 'expired' },
      0,
    ],
    [httpError(410, 'CHALLENGE_EXPIRED'), { kind: 'expired' }, 0],
    [httpError(404, 'CHALLENGE_NOT_FOUND'), { kind: 'gone' }, 0],
  ])('server %j -> %j', async (error, outcome, left) => {
    const api = {
      respondChallenge: jest.fn(async () => Promise.reject(error)),
    };
    expect(await answerRequest(api, item(), 'approve', '12')).toEqual(outcome);
    expect(useApprovalsStore.getState().items).toHaveLength(left);
  });

  it.each([
    new ApiError({ kind: 'network', message: 'net' }),
    new ApiError({
      kind: 'http',
      status: 429,
      code: 'RATE_LIMITED',
      message: 'slow',
    }),
    new ApiError({
      kind: 'http',
      status: 401,
      code: 'DEVICE_SIGNATURE_INVALID',
      message: 'sig',
    }),
    new Error('biometric cancelled'),
  ])(
    'other failures are thrown (retry possible), request kept: %s',
    async (error) => {
      const api = {
        respondChallenge: jest.fn(async () => Promise.reject(error)),
      };
      await expect(answerRequest(api, item(), 'deny')).rejects.toBe(error);
      expect(useApprovalsStore.getState().items).toHaveLength(1);
    },
  );
});

describe('simulated request (web preview)', () => {
  it('right number approves without any network call', async () => {
    const sim = simulatedRequest();
    useApprovalsStore.getState().addSimulated(sim);
    const api = { respondChallenge: jest.fn() };
    expect(
      await answerRequest(api, sim, 'approve', sim.simulatedNumber),
    ).toEqual({ kind: 'done', status: 'approved' });
    expect(api.respondChallenge).not.toHaveBeenCalled();
  });
  it('3 wrong numbers -> blocked', async () => {
    const sim = simulatedRequest();
    const wrong = sim.simulatedNumber === '11' ? '12' : '11';
    const api = { respondChallenge: jest.fn() };
    expect(await answerRequest(api, sim, 'approve', wrong)).toEqual({
      kind: 'wrong_number',
      remainingAttempts: 2,
    });
    expect(await answerRequest(api, sim, 'approve', wrong)).toEqual({
      kind: 'wrong_number',
      remainingAttempts: 1,
    });
    expect(await answerRequest(api, sim, 'approve', wrong)).toEqual({
      kind: 'blocked',
    });
  });
  it('deny / not me / expired', async () => {
    const api = { respondChallenge: jest.fn() };
    expect(await answerRequest(api, simulatedRequest(), 'deny')).toEqual({
      kind: 'done',
      status: 'denied',
    });
    expect(await answerRequest(api, simulatedRequest(), 'not_me')).toEqual({
      kind: 'done',
      status: 'not_me',
    });
    expect(
      await answerRequest(api, simulatedRequest(Date.now() - 200_000), 'deny'),
    ).toEqual({ kind: 'expired' });
  });
});
