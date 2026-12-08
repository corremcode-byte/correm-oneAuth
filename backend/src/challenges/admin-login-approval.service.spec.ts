import { ErrorCode } from '../common/errors.js';
import { AdminLoginApprovalService } from './admin-login-approval.service.js';

const ctx = {
  ip: '203.0.113.9',
  requestId: null,
  userAgent: 'Mozilla/5.0 Firefox/140.0',
};

function setup(
  user: Record<string, unknown> | null = {
    role: 'superadmin',
    status: 'active',
    lockedUntil: null,
  },
  devices = 1,
) {
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue(user) },
    device: { count: vi.fn().mockResolvedValue(devices) },
  };
  const expiresAt = Date.now() + 120_000;
  const challenges = {
    create: vi.fn().mockResolvedValue({
      challenge: { id: 'c1', number: '58', expiresAt },
      pushQueued: 1,
    }),
    getResult: vi
      .fn()
      .mockResolvedValue({ type: 'login_admin', status: 'pending', expiresAt }),
  };
  return {
    service: new AdminLoginApprovalService(
      prisma as never,
      challenges as never,
    ),
    prisma,
    challenges,
    expiresAt,
  };
}

describe('AdminLoginApprovalService', () => {
  it('superadmin with a phone -> login_admin challenge for oneauth-admin; number returned for the login screen', async () => {
    const s = setup();
    const result = await s.service.createLoginChallenge('admin-1', ctx);
    expect(result).toEqual({
      challengeId: 'c1',
      number: '58',
      expiresAt: new Date(s.expiresAt).toISOString(),
      expiresIn: expect.any(Number) as number,
    });
    expect(s.challenges.create).toHaveBeenCalledWith({
      userId: 'admin-1',
      type: 'login_admin',
      requestingApplication: 'oneauth-admin',
      ctx,
    });
  });

  it.each([
    ['a normal user', { role: 'user', status: 'active', lockedUntil: null }],
    [
      'a disabled superadmin',
      { role: 'superadmin', status: 'disabled', lockedUntil: null },
    ],
    ['an unknown user', null],
  ])('%s -> generic INVALID_CREDENTIALS, no challenge', async (_n, user) => {
    const s = setup(user);
    await expect(
      s.service.createLoginChallenge('x', ctx),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
    expect(s.challenges.create).not.toHaveBeenCalled();
  });

  it('locked superadmin -> 429 TOO_MANY_ATTEMPTS', async () => {
    const s = setup({
      role: 'superadmin',
      status: 'active',
      lockedUntil: new Date(Date.now() + 60_000),
    });
    await expect(
      s.service.createLoginChallenge('x', ctx),
    ).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_ATTEMPTS });
  });

  it('superadmin without a registered phone -> 409 APPROVAL_REQUIRED (no_active_device)', async () => {
    const s = setup(undefined, 0);
    await expect(
      s.service.createLoginChallenge('x', ctx),
    ).rejects.toMatchObject({
      code: ErrorCode.APPROVAL_REQUIRED,
      details: { reason: 'no_active_device' },
    });
  });

  it('getStatus: pending / expired / final / wrong type / missing', async () => {
    const s = setup();
    expect(await s.service.getStatus('a', 'c1')).toBe('pending');
    s.challenges.getResult.mockResolvedValue({
      type: 'login_admin',
      status: 'pending',
      expiresAt: Date.now() - 1,
    });
    expect(await s.service.getStatus('a', 'c1')).toBe('expired');
    s.challenges.getResult.mockResolvedValue({
      type: 'login_admin',
      status: 'approved',
      expiresAt: Date.now() - 1,
    });
    expect(await s.service.getStatus('a', 'c1')).toBe('approved');
    s.challenges.getResult.mockResolvedValue({
      type: 'device_registration',
      status: 'approved',
      expiresAt: 0,
    });
    expect(await s.service.getStatus('a', 'c1')).toBe('not_found');
    s.challenges.getResult.mockResolvedValue(null);
    expect(await s.service.getStatus('a', 'c1')).toBe('not_found');
  });
});
