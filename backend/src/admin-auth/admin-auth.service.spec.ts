import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { AdminAuthService } from './admin-auth.service.js';

const T0 = new Date('2026-12-09T10:00:00.000Z').getTime();
const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'r1',
  userAgent: 'vitest',
};
const TOKEN = 'P'.repeat(43);
const CID = '0193f0a0-0000-7000-8000-00000000c001';

function challenge(overrides: Record<string, unknown> = {}) {
  return {
    id: CID,
    userId: 'admin-1',
    type: 'login_admin',
    number: '47',
    status: 'pending',
    expiresAt: T0 + 120_000,
    answeredByDeviceId: null as string | null,
    ...overrides,
  };
}

const adminUser = {
  id: 'admin-1',
  email: 'root@correm.com',
  role: 'superadmin',
  status: 'active',
  lockedUntil: null,
};

const sessionCtx = {
  id: 'sess-1',
  userId: 'admin-1',
  email: 'root@correm.com',
  name: 'Root',
  approvedByDeviceId: 'dev-1',
  authMethod: 'push',
  createdAt: new Date(T0),
  idleExpiresAt: new Date(T0 + 900_000),
  absoluteExpiresAt: new Date(T0 + 43_200_000),
  reauthenticatedAt: null as Date | null,
};

function setup() {
  const auth = { verifyAdminPassword: vi.fn().mockResolvedValue(adminUser) };
  const approval = {
    createLoginChallenge: vi.fn().mockResolvedValue({
      challengeId: CID,
      number: '47',
      expiresIn: 120,
      expiresAt: new Date(T0 + 120_000).toISOString(),
      pollToken: TOKEN,
    }),
  };
  const challenges = {
    findByPollToken: vi.fn().mockResolvedValue(challenge()),
    claimIssued: vi.fn().mockResolvedValue(true),
    finishOpen: vi.fn().mockResolvedValue(true),
    getResult: vi.fn().mockResolvedValue(challenge({ type: 'generic' })),
    create: vi
      .fn()
      .mockResolvedValue({ challenge: challenge({ type: 'generic' }) }),
  };
  const sessions = {
    create: vi.fn().mockResolvedValue({
      token: 'S'.repeat(43),
      session: sessionCtx,
      csrfToken: 'csrf',
    }),
    csrfToken: vi.fn().mockReturnValue('csrf'),
    reauthUntil: vi.fn().mockReturnValue(null),
    revoke: vi.fn().mockResolvedValue(true),
    markReauthenticated: vi.fn().mockResolvedValue(new Date(T0)),
    reauthSeconds: 300,
  };
  const recoveryCodes = {
    findUnused: vi.fn().mockResolvedValue('code-1'),
    consume: vi.fn().mockResolvedValue(true),
  };
  const otp = {
    create: vi
      .fn()
      .mockResolvedValue({
        otpId: 'otp_1234567890',
        code: '123456',
        expiresIn: 600,
      }),
    verify: vi.fn(),
  };
  const lockout = {
    assertAccountAllowed: vi.fn(),
    assertIpAllowed: vi.fn().mockResolvedValue(undefined),
    recordAccountFailure: vi.fn().mockResolvedValue(undefined),
    recordIpFailure: vi.fn().mockResolvedValue(undefined),
  };
  const notifications = { sendEmail: vi.fn().mockResolvedValue(undefined) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue(adminUser) },
  };
  const redis = {
    set: vi.fn().mockResolvedValue('OK'),
    get: vi.fn().mockResolvedValue('sess-1'),
  };
  const service = new AdminAuthService(
    auth as never,
    approval as never,
    challenges as never,
    sessions as never,
    recoveryCodes as never,
    otp as never,
    lockout as never,
    notifications as never,
    audit as never,
    prisma as never,
    redis as never,
  );
  return {
    service,
    auth,
    approval,
    challenges,
    sessions,
    recoveryCodes,
    otp,
    lockout,
    notifications,
    audit,
    prisma,
    redis,
  };
}

describe('AdminAuthService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  describe('login', () => {
    it('superadmin: creates a login_admin challenge with a poll token; number for the screen', async () => {
      const t = setup();
      await expect(
        t.service.login('root@correm.com', 'pw', ctx),
      ).resolves.toEqual({
        status: 'approval_required',
        challengeId: CID,
        challengeToken: TOKEN,
        number: '47',
        expiresIn: 120,
        expiresAt: new Date(T0 + 120_000).toISOString(),
        fallback: 'recovery_code',
      });
      expect(t.approval.createLoginChallenge).toHaveBeenCalledWith(
        'admin-1',
        ctx,
        {
          withPollToken: true,
        },
      );
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_LOGIN_APPROVAL_REQUESTED,
        }),
      );
    });

    it('a normal user with the right password gets the generic error (no role leak)', async () => {
      const t = setup();
      t.auth.verifyAdminPassword.mockResolvedValueOnce({
        ...adminUser,
        role: 'user',
      });
      await expect(
        t.service.login('bob@x.com', 'pw', ctx),
      ).rejects.toMatchObject({
        code: ErrorCode.INVALID_CREDENTIALS,
      });
      expect(t.approval.createLoginChallenge).not.toHaveBeenCalled();
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_LOGIN_FAILURE,
          result: 'denied',
          metadata: { reason: 'not_superadmin' },
        }),
      );
    });

    it('wrong password / lockout errors pass through unchanged', async () => {
      const t = setup();
      t.auth.verifyAdminPassword.mockRejectedValueOnce(
        ApiError.invalidCredentials(),
      );
      await expect(
        t.service.login('x@y.com', 'bad', ctx),
      ).rejects.toMatchObject({
        code: ErrorCode.INVALID_CREDENTIALS,
      });
      t.auth.verifyAdminPassword.mockRejectedValueOnce(
        ApiError.tooManyAttempts(60),
      );
      await expect(
        t.service.login('x@y.com', 'bad', ctx),
      ).rejects.toMatchObject({
        code: ErrorCode.TOO_MANY_ATTEMPTS,
      });
    });
  });

  describe('status (poll)', () => {
    it('pending: number + countdown, no session', async () => {
      const t = setup();
      const result = await t.service.status(CID, TOKEN, ctx);
      expect(result).toEqual({
        body: {
          status: 'pending',
          number: '47',
          expiresIn: 120,
          expiresAt: new Date(T0 + 120_000).toISOString(),
        },
      });
      expect(t.sessions.create).not.toHaveBeenCalled();
    });

    it.each([
      ['unknown token', null],
      ['token of another challenge', challenge({ id: 'other' })],
      [
        'a device-registration challenge',
        challenge({ type: 'device_registration' }),
      ],
    ])('%s -> 404', async (_l, found) => {
      const t = setup();
      t.challenges.findByPollToken.mockResolvedValueOnce(found);
      await expect(t.service.status(CID, TOKEN, ctx)).rejects.toMatchObject({
        code: ErrorCode.CHALLENGE_NOT_FOUND,
      });
    });

    it('approved: session created ONCE with the approving device; then "completed"', async () => {
      const t = setup();
      t.challenges.findByPollToken.mockResolvedValue(
        challenge({ status: 'approved', answeredByDeviceId: 'dev-1' }),
      );
      const first = await t.service.status(CID, TOKEN, ctx);
      expect(first.sessionToken).toBe('S'.repeat(43));
      expect(first.body).toMatchObject({
        status: 'approved',
        session: { user: { email: 'root@correm.com' }, csrfToken: 'csrf' },
      });
      expect(t.sessions.create).toHaveBeenCalledWith({
        userId: 'admin-1',
        method: 'push',
        deviceId: 'dev-1',
        ctx,
      });
      t.challenges.claimIssued.mockResolvedValueOnce(false);
      await expect(t.service.status(CID, TOKEN, ctx)).resolves.toEqual({
        body: { status: 'completed' },
      });
      expect(t.sessions.create).toHaveBeenCalledTimes(1);
    });

    it('approved but the admin was disabled meanwhile -> no session', async () => {
      const t = setup();
      t.challenges.findByPollToken.mockResolvedValue(
        challenge({ status: 'approved' }),
      );
      t.prisma.user.findUnique.mockResolvedValueOnce({
        ...adminUser,
        status: 'disabled',
      });
      await expect(t.service.status(CID, TOKEN, ctx)).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
      });
      expect(t.sessions.create).not.toHaveBeenCalled();
    });

    it.each([
      ['denied', 'denied'],
      ['not_me', 'denied'],
      ['failed', 'failed'],
      ['cancelled', 'cancelled'],
    ])('%s -> %s', async (status, expected) => {
      const t = setup();
      t.challenges.findByPollToken.mockResolvedValueOnce(challenge({ status }));
      await expect(t.service.status(CID, TOKEN, ctx)).resolves.toEqual({
        body: { status: expected },
      });
    });

    it('pending past its expiry -> expired', async () => {
      const t = setup();
      t.challenges.findByPollToken.mockResolvedValueOnce(
        challenge({ expiresAt: T0 - 1 }),
      );
      await expect(t.service.status(CID, TOKEN, ctx)).resolves.toEqual({
        body: { status: 'expired' },
      });
    });

    it('cancel ends the open challenge', async () => {
      const t = setup();
      await expect(t.service.cancel(CID, TOKEN)).resolves.toEqual({
        status: 'cancelled',
      });
      expect(t.challenges.finishOpen).toHaveBeenCalledWith(
        'admin-1',
        CID,
        'cancelled',
      );
    });
  });

  describe('recovery-code fallback', () => {
    it('wrong code: failure counted (account + IP), audited, generic 401; no OTP', async () => {
      const t = setup();
      t.recoveryCodes.findUnused.mockResolvedValueOnce(null);
      await expect(
        t.service.fallbackStart(CID, TOKEN, 'AAAAA-BBBBB', ctx),
      ).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
      expect(t.lockout.recordAccountFailure).toHaveBeenCalled();
      expect(t.lockout.recordIpFailure).toHaveBeenCalled();
      expect(t.otp.create).not.toHaveBeenCalled();
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_LOGIN_FALLBACK_FAILED,
        }),
      );
    });

    it('locked account -> 429 before the code is checked', async () => {
      const t = setup();
      t.lockout.assertAccountAllowed.mockImplementationOnce(() => {
        throw ApiError.tooManyAttempts(60);
      });
      await expect(
        t.service.fallbackStart(CID, TOKEN, 'AAAAA-BBBBB', ctx),
      ).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_ATTEMPTS });
      expect(t.recoveryCodes.findUnused).not.toHaveBeenCalled();
    });

    it('challenge no longer pending -> 404', async () => {
      const t = setup();
      t.challenges.findByPollToken.mockResolvedValueOnce(
        challenge({ status: 'denied' }),
      );
      await expect(
        t.service.fallbackStart(CID, TOKEN, 'AAAAA-BBBBB', ctx),
      ).rejects.toMatchObject({ code: ErrorCode.CHALLENGE_NOT_FOUND });
    });

    it('right code: admin_login OTP (bound to this challenge + poll token) is emailed; code not consumed yet', async () => {
      const t = setup();
      await expect(
        t.service.fallbackStart(CID, TOKEN, 'AAAAA-BBBBB', ctx),
      ).resolves.toEqual({
        status: 'otp_required',
        otpId: 'otp_1234567890',
        expiresIn: 600,
      });
      expect(t.otp.create).toHaveBeenCalledWith(
        'admin_login',
        'root@correm.com',
        {
          userId: 'admin-1',
          recoveryCodeId: 'code-1',
          challengeId: CID,
          tokenHash: sha256(TOKEN),
        },
      );
      expect(t.notifications.sendEmail).toHaveBeenCalledWith(
        'root@correm.com',
        'otp',
        expect.objectContaining({ purpose: 'admin_login' }),
      );
      expect(t.recoveryCodes.consume).not.toHaveBeenCalled();
    });

    const okPayload = {
      userId: 'admin-1',
      recoveryCodeId: 'code-1',
      challengeId: CID,
      tokenHash: sha256(TOKEN),
    };

    it.each([
      ['wrong / expired code', null],
      [
        'an app login OTP',
        { purpose: 'login', email: 'x', payload: okPayload },
      ],
      [
        'another challenge',
        {
          purpose: 'admin_login',
          email: 'x',
          payload: { ...okPayload, challengeId: 'other' },
        },
      ],
      [
        'another browser (poll token)',
        {
          purpose: 'admin_login',
          email: 'x',
          payload: { ...okPayload, tokenHash: sha256('X'.repeat(43)) },
        },
      ],
    ])('verify refuses %s (OTP_INVALID, no session)', async (_l, verified) => {
      const t = setup();
      t.otp.verify.mockResolvedValueOnce(verified);
      await expect(
        t.service.fallbackVerify(CID, TOKEN, 'otp_1234567890', '123456', ctx),
      ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID });
      expect(t.sessions.create).not.toHaveBeenCalled();
    });

    it('verify: recovery code already used meanwhile -> OTP_INVALID', async () => {
      const t = setup();
      t.otp.verify.mockResolvedValueOnce({
        purpose: 'admin_login',
        email: 'x',
        payload: okPayload,
      });
      t.recoveryCodes.consume.mockResolvedValueOnce(false);
      await expect(
        t.service.fallbackVerify(CID, TOKEN, 'otp_1234567890', '123456', ctx),
      ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID });
    });

    it('verify ok: code consumed, phone request cancelled, recovery_code session without device', async () => {
      const t = setup();
      t.otp.verify.mockResolvedValueOnce({
        purpose: 'admin_login',
        email: 'x',
        payload: okPayload,
      });
      const result = await t.service.fallbackVerify(
        CID,
        TOKEN,
        'otp_1234567890',
        '123456',
        ctx,
      );
      expect(t.recoveryCodes.consume).toHaveBeenCalledWith('code-1');
      expect(t.challenges.finishOpen).toHaveBeenCalledWith(
        'admin-1',
        CID,
        'cancelled',
      );
      expect(t.sessions.create).toHaveBeenCalledWith({
        userId: 'admin-1',
        method: 'recovery_code',
        deviceId: null,
        ctx,
      });
      expect(result.sessionToken).toBe('S'.repeat(43));
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_CODE_USED,
          metadata: { purpose: 'admin_login' },
        }),
      );
    });
  });

  describe('re-approval (reauth)', () => {
    it('start: generic challenge from the admin console, bound to this session', async () => {
      const t = setup();
      const started = await t.service.reauthStart(sessionCtx, ctx);
      expect(t.challenges.create).toHaveBeenCalledWith({
        userId: 'admin-1',
        type: 'generic',
        requestingApplication: 'oneauth-admin',
        ctx,
      });
      expect(t.redis.set).toHaveBeenCalledWith(
        `admin-reauth:${CID}`,
        'sess-1',
        'EX',
        600,
      );
      expect(started).toMatchObject({
        challengeId: CID,
        number: '47',
        expiresIn: 120,
      });
    });

    it('status of a challenge bound to another session -> 404', async () => {
      const t = setup();
      t.redis.get.mockResolvedValueOnce('sess-other');
      await expect(
        t.service.reauthStatus(sessionCtx, CID, ctx),
      ).rejects.toMatchObject({
        code: ErrorCode.CHALLENGE_NOT_FOUND,
      });
    });

    it('approved once -> session marked; repeated poll -> same window; denied -> denied', async () => {
      const t = setup();
      t.challenges.getResult.mockResolvedValue(
        challenge({
          type: 'generic',
          status: 'approved',
          answeredByDeviceId: 'dev-1',
        }),
      );
      await expect(
        t.service.reauthStatus(sessionCtx, CID, ctx),
      ).resolves.toEqual({
        status: 'approved',
        reauthUntil: new Date(T0 + 300_000).toISOString(),
      });
      expect(t.sessions.markReauthenticated).toHaveBeenCalledWith('sess-1');
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_REAUTH_APPROVED,
          deviceId: 'dev-1',
        }),
      );

      t.challenges.claimIssued.mockResolvedValueOnce(false);
      t.sessions.reauthUntil.mockReturnValueOnce(new Date(T0 + 250_000));
      await expect(
        t.service.reauthStatus(sessionCtx, CID, ctx),
      ).resolves.toEqual({
        status: 'approved',
        reauthUntil: new Date(T0 + 250_000).toISOString(),
      });

      t.challenges.getResult.mockResolvedValueOnce(
        challenge({ type: 'generic', status: 'not_me' }),
      );
      await expect(
        t.service.reauthStatus(sessionCtx, CID, ctx),
      ).resolves.toEqual({
        status: 'denied',
      });
    });
  });

  it('logout revokes the session with reason "logout"', async () => {
    const t = setup();
    await t.service.logout(sessionCtx, ctx);
    expect(t.sessions.revoke).toHaveBeenCalledWith('sess-1', 'logout', {
      userId: 'admin-1',
      ctx,
    });
  });
});
