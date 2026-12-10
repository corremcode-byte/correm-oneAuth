import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import {
  DEFAULT_POLICIES,
  type SecurityPolicies,
} from '../policies/policy.schema.js';
import { AuthService } from './auth.service.js';
import { LockoutService } from './lockout.service.js';
import type { OtpPurpose } from './otp.service.js';

const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'vitest',
};
const PASSWORD = 'correct horse battery staple';

function activeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'alice@example.com',
    name: 'Alice',
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$stored',
    status: 'active',
    role: 'user',
    failedLoginCount: 0,
    lockedUntil: null as Date | null,
    emailVerifiedAt: new Date('2026-01-01T00:00:00Z') as Date | null,
    ...overrides,
  };
}

function makeService(policyOverrides: Partial<SecurityPolicies> = {}) {
  // Phase 7: risk / abuse rules
  const risk = {
    assertLoginAllowed: vi.fn().mockResolvedValue(undefined),
    recordLoginFailure: vi.fn().mockResolvedValue(undefined),
    recordSignIn: vi.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    user: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue({ id: 'new-user' }),
    },
    device: { count: vi.fn().mockResolvedValue(0) },
  };
  const hasher = {
    verify: vi.fn().mockResolvedValue(true),
    verifyDummy: vi.fn().mockResolvedValue(false),
    needsRehash: vi.fn().mockReturnValue(false),
    hash: vi.fn().mockResolvedValue('$argon2id$new-hash'),
  };
  const credentials = {
    assertAcceptable: vi.fn().mockResolvedValue(undefined),
  };
  const lockout = {
    assertIpAllowed: vi.fn().mockResolvedValue(undefined),
    recordIpFailure: vi.fn().mockResolvedValue(undefined),
    assertShadowAllowed: vi.fn().mockResolvedValue(undefined),
    recordShadowFailure: vi.fn().mockResolvedValue(undefined),
    // Real (pure) logic: throws 429 while lockedUntil is in the future.
    assertAccountAllowed: vi.fn((user: { lockedUntil: Date | null }) =>
      LockoutService.prototype.assertAccountAllowed.call(null, user),
    ),
    recordAccountFailure: vi.fn().mockResolvedValue(undefined),
    recordAccountSuccess: vi.fn().mockResolvedValue(undefined),
  };
  let otpSeq = 0;
  const otp = {
    create: vi.fn((purpose: OtpPurpose) => {
      otpSeq += 1;
      return Promise.resolve({
        otpId: `otp-${otpSeq}`,
        code: purpose === 'noop' ? null : '123456',
        expiresIn: 300,
      });
    }),
    verify: vi.fn().mockResolvedValue(null),
    resend: vi.fn().mockResolvedValue({ status: 'unknown' }),
    ttlSeconds: 300,
  };
  const tickets = {
    issue: vi.fn().mockResolvedValue({
      registrationTicket: 'ticket',
      nonce: 'nonce',
      expiresIn: 300,
    }),
  };
  const recoveryCodes = {
    findUnused: vi.fn().mockResolvedValue(null),
    consume: vi.fn().mockResolvedValue(true),
  };
  const policies = {
    get: vi.fn().mockResolvedValue({
      ...DEFAULT_POLICIES,
      selfSignup: true,
      ...policyOverrides,
    }),
  };
  const notifications = { sendEmail: vi.fn().mockResolvedValue(undefined) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const challenges = {
    create: vi.fn().mockResolvedValue({
      challenge: {
        id: 'challenge-1',
        number: '47',
        expiresAt: Date.now() + 120_000,
      },
      pollToken: 'poll-token',
      pushQueued: 1,
    }),
  };
  const assisted = {
    findApprovedByTicket: vi.fn().mockResolvedValue(null),
    consumeTicket: vi.fn().mockResolvedValue(true),
  };
  const service = new AuthService(
    prisma as never,
    hasher as never,
    credentials as never,
    lockout as never,
    otp as never,
    tickets as never,
    recoveryCodes as never,
    policies as never,
    notifications as never,
    audit as never,
    challenges as never,
    assisted as never,
    risk as never,
  );
  return {
    risk,
    assisted,
    challenges,
    service,
    prisma,
    hasher,
    credentials,
    lockout,
    otp,
    tickets,
    recoveryCodes,
    policies,
    notifications,
    audit,
  };
}

async function caught(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject');
}

function expectInvalidCredentials(error: ApiError): void {
  expect(error.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
  expect(error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
  expect(error.getResponse()).toEqual(
    ApiError.invalidCredentials().getResponse(),
  );
}

describe('AuthService', () => {
  describe('Phase 6: verifyAdminPassword', () => {
    it('unknown email -> generic error, audited as admin.login.failure', async () => {
      const s = makeService();
      const error = await caught(
        s.service.verifyAdminPassword('ghost@example.com', PASSWORD, ctx),
      );
      expectInvalidCredentials(error);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_LOGIN_FAILURE,
          metadata: { reason: 'unknown_email' },
        }),
      );
    });
  });

  describe('Phase 7: risk rules on the password step', () => {
    it('a credential-stuffing lock answers 429 before any account lookup', async () => {
      const s = makeService();
      s.risk.assertLoginAllowed.mockRejectedValue(ApiError.tooManyAttempts(60));
      const error = await caught(
        s.service.login({ email: 'alice@example.com', password: PASSWORD }, ctx),
      );
      expect(error.getStatus()).toBe(429);
      expect(s.risk.assertLoginAllowed).toHaveBeenCalledWith(
        ctx,
        'alice@example.com',
      );
      expect(s.prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('unknown email and wrong password both count for the stuffing rule', async () => {
      const unknown = makeService();
      await caught(
        unknown.service.login({ email: 'ghost@example.com', password: PASSWORD }, ctx),
      );
      expect(unknown.risk.recordLoginFailure).toHaveBeenCalledWith(
        ctx,
        'ghost@example.com',
        null,
      );
      const wrong = makeService();
      wrong.prisma.user.findUnique.mockResolvedValue(activeUser());
      wrong.hasher.verify.mockResolvedValue(false);
      await caught(
        wrong.service.login({ email: 'alice@example.com', password: 'nope' }, ctx),
      );
      expect(wrong.risk.recordLoginFailure).toHaveBeenCalledWith(
        ctx,
        'alice@example.com',
        'user-1',
      );
      expect(wrong.risk.recordSignIn).not.toHaveBeenCalled();
    });

    it('a correct password reports the sign-in (impossible travel)', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      await s.service
        .login({ email: 'alice@example.com', password: PASSWORD }, ctx)
        .catch(() => undefined);
      expect(s.risk.recordSignIn).toHaveBeenCalledWith('user-1', ctx, 'login');
      expect(s.risk.recordLoginFailure).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('unknown email -> INVALID_CREDENTIALS after a dummy verify and shadow/IP counting', async () => {
      const s = makeService();
      const error = await caught(
        s.service.login(
          { email: 'ghost@example.com', password: PASSWORD },
          ctx,
        ),
      );
      expectInvalidCredentials(error);
      expect(s.lockout.assertShadowAllowed).toHaveBeenCalledWith(
        'ghost@example.com',
      );
      expect(s.hasher.verifyDummy).toHaveBeenCalledWith(PASSWORD);
      expect(s.lockout.recordShadowFailure).toHaveBeenCalledWith(
        'ghost@example.com',
      );
      expect(s.lockout.recordIpFailure).toHaveBeenCalledWith(ctx);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.LOGIN_FAILURE,
          result: 'failure',
          metadata: { reason: 'unknown_email' },
        }),
      );
      expect(s.otp.create).not.toHaveBeenCalled();
      expect(s.notifications.sendEmail).not.toHaveBeenCalled();
    });

    it('wrong password -> the exact same error as an unknown email (no enumeration)', async () => {
      const unknown = makeService();
      const unknownError = await caught(
        unknown.service.login(
          { email: 'ghost@example.com', password: PASSWORD },
          ctx,
        ),
      );

      const wrong = makeService();
      wrong.prisma.user.findUnique.mockResolvedValue(activeUser());
      wrong.hasher.verify.mockResolvedValue(false);
      const wrongError = await caught(
        wrong.service.login(
          { email: 'alice@example.com', password: 'nope' },
          ctx,
        ),
      );

      expect(wrongError.getStatus()).toBe(unknownError.getStatus());
      expect(wrongError.getResponse()).toEqual(unknownError.getResponse());
    });

    it('wrong password -> failure counted on the account and the IP, audited', async () => {
      const s = makeService();
      const user = activeUser();
      s.prisma.user.findUnique.mockResolvedValue(user);
      s.hasher.verify.mockResolvedValue(false);
      expectInvalidCredentials(
        await caught(
          s.service.login({ email: user.email, password: 'nope' }, ctx),
        ),
      );
      expect(s.hasher.verify).toHaveBeenCalledWith(user.passwordHash, 'nope');
      expect(s.lockout.recordAccountFailure).toHaveBeenCalledWith(user, ctx);
      expect(s.lockout.recordIpFailure).toHaveBeenCalledWith(ctx);
      expect(s.lockout.recordAccountSuccess).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.LOGIN_FAILURE,
          actorId: user.id,
          metadata: { reason: 'wrong_password' },
        }),
      );
      expect(s.otp.create).not.toHaveBeenCalled();
    });

    it('locked account -> 429 TOO_MANY_ATTEMPTS before the password is checked', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(
        activeUser({
          lockedUntil: new Date(Date.now() + 120_000),
          failedLoginCount: 5,
        }),
      );
      const error = await caught(
        s.service.login(
          { email: 'alice@example.com', password: PASSWORD },
          ctx,
        ),
      );
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
      expect(error.retryAfterSeconds).toBeGreaterThan(100);
      expect(s.hasher.verify).not.toHaveBeenCalled();
      expect(s.otp.create).not.toHaveBeenCalled();
    });

    it('shadow-locked unknown email -> 429 like a real account', async () => {
      const s = makeService();
      s.lockout.assertShadowAllowed.mockRejectedValue(
        ApiError.tooManyAttempts(60),
      );
      const error = await caught(
        s.service.login(
          { email: 'ghost@example.com', password: PASSWORD },
          ctx,
        ),
      );
      expect(error.code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
      expect(s.hasher.verifyDummy).not.toHaveBeenCalled();
    });

    it('IP delayed -> 429 before any lookup', async () => {
      const s = makeService();
      s.lockout.assertIpAllowed.mockRejectedValue(ApiError.tooManyAttempts(30));
      expect(
        (
          await caught(
            s.service.login(
              { email: 'alice@example.com', password: PASSWORD },
              ctx,
            ),
          )
        ).code,
      ).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
      expect(s.prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it.each(['disabled', 'locked', 'deleted'])(
      '%s user with the correct password -> generic INVALID_CREDENTIALS',
      async (status) => {
        const s = makeService();
        s.prisma.user.findUnique.mockResolvedValue(activeUser({ status }));
        expectInvalidCredentials(
          await caught(
            s.service.login(
              { email: 'alice@example.com', password: PASSWORD },
              ctx,
            ),
          ),
        );
        expect(s.lockout.recordAccountFailure).not.toHaveBeenCalled();
        expect(s.audit.record).toHaveBeenCalledWith(
          expect.objectContaining({
            result: 'denied',
            metadata: { reason: `user_${status}` },
          }),
        );
        expect(s.otp.create).not.toHaveBeenCalled();
      },
    );

    it('invited user (no password yet) -> dummy verify, failure counted, generic INVALID_CREDENTIALS', async () => {
      const s = makeService();
      const user = activeUser({ status: 'invited', passwordHash: null });
      s.prisma.user.findUnique.mockResolvedValue(user);
      expectInvalidCredentials(
        await caught(
          s.service.login({ email: user.email, password: PASSWORD }, ctx),
        ),
      );
      expect(s.hasher.verify).not.toHaveBeenCalled();
      expect(s.hasher.verifyDummy).toHaveBeenCalledWith(PASSWORD);
      expect(s.lockout.recordAccountFailure).toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: { reason: 'no_password_set' } }),
      );
    });

    it('first device (0 active devices) -> otp_required and the code is emailed, never returned', async () => {
      const s = makeService();
      const user = activeUser({ failedLoginCount: 2 });
      s.prisma.user.findUnique.mockResolvedValue(user);
      const result = await s.service.login(
        { email: user.email, password: PASSWORD },
        ctx,
      );
      expect(result).toEqual({
        status: 'otp_required',
        otpId: 'otp-1',
        expiresIn: 300,
      });
      expect(JSON.stringify(result)).not.toContain('123456');
      expect(s.prisma.device.count).toHaveBeenCalledWith({
        where: { userId: user.id, status: 'active' },
      });
      expect(s.otp.create).toHaveBeenCalledWith('login', user.email, {
        userId: user.id,
      });
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        user.email,
        'otp',
        { code: '123456', expiresInMinutes: 5, purpose: 'login' },
      );
      expect(s.lockout.recordAccountSuccess).toHaveBeenCalledWith(user);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.LOGIN_OTP_REQUIRED,
          result: 'success',
        }),
      );
    });

    it('existing device -> approval_required: device_registration challenge with number + token, no OTP', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.prisma.device.count.mockResolvedValue(1);
      const result = await s.service.login(
        { email: 'alice@example.com', password: PASSWORD },
        ctx,
      );
      expect(result).toEqual({
        status: 'approval_required',
        challengeId: 'challenge-1',
        challengeToken: 'poll-token',
        number: '47',
        expiresIn: expect.any(Number) as number,
        expiresAt: expect.any(String) as string,
        fallback: 'recovery_code',
      });
      expect(s.challenges.create).toHaveBeenCalledWith({
        userId: 'user-1',
        type: 'device_registration',
        requestingApplication: 'oneauth-mobile',
        ctx,
        withPollToken: true,
      });
      expect(s.otp.create).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.LOGIN_APPROVAL_REQUIRED,
          result: 'success',
          targetId: 'challenge-1',
          metadata: { activeDevices: 1, pushQueued: 1 },
        }),
      );
    });

    it('existing devices at max_devices -> 409 MAX_DEVICES_REACHED, no challenge', async () => {
      const s = makeService({ maxDevices: 2 });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.prisma.device.count.mockResolvedValue(2);
      const error = await caught(
        s.service.login(
          { email: 'alice@example.com', password: PASSWORD },
          ctx,
        ),
      );
      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(error.code).toBe(ErrorCode.MAX_DEVICES_REACHED);
      expect(error.details).toEqual({ maxDevices: 2 });
      expect(s.challenges.create).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.LOGIN_APPROVAL_REQUIRED,
          result: 'denied',
          metadata: { activeDevices: 2, reason: 'max_devices_reached' },
        }),
      );
    });

    it('existing device + too many open challenges -> the challenge error passes through', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.prisma.device.count.mockResolvedValue(1);
      s.challenges.create.mockRejectedValue(
        new ApiError(429, ErrorCode.TOO_MANY_PENDING_CHALLENGES, 'x'),
      );
      expect(
        (
          await caught(
            s.service.login(
              { email: 'alice@example.com', password: PASSWORD },
              ctx,
            ),
          )
        ).code,
      ).toBe(ErrorCode.TOO_MANY_PENDING_CHALLENGES);
    });

    it('rehashes the password when the Argon2 parameters changed', async () => {
      const s = makeService();
      const user = activeUser();
      s.prisma.user.findUnique.mockResolvedValue(user);
      s.hasher.needsRehash.mockReturnValue(true);
      await s.service.login({ email: user.email, password: PASSWORD }, ctx);
      expect(s.hasher.needsRehash).toHaveBeenCalledWith(user.passwordHash);
      expect(s.hasher.hash).toHaveBeenCalledWith(PASSWORD);
      expect(s.prisma.user.update).toHaveBeenCalledWith({
        where: { id: user.id },
        data: { passwordHash: '$argon2id$new-hash' },
      });
    });

    it('does not rehash when the hash is current', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      await s.service.login(
        { email: 'alice@example.com', password: PASSWORD },
        ctx,
      );
      expect(s.hasher.hash).not.toHaveBeenCalled();
      expect(s.prisma.user.update).not.toHaveBeenCalled();
    });

    it('email delivery failure propagates (no silent success)', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.notifications.sendEmail.mockRejectedValue(
        ApiError.serviceUnavailable(),
      );
      expect(
        (
          await caught(
            s.service.login(
              { email: 'alice@example.com', password: PASSWORD },
              ctx,
            ),
          )
        ).code,
      ).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    });

    it('double submit -> two independent OTPs', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      const [a, b] = await Promise.all([
        s.service.login(
          { email: 'alice@example.com', password: PASSWORD },
          ctx,
        ),
        s.service.login(
          { email: 'alice@example.com', password: PASSWORD },
          ctx,
        ),
      ]);
      expect((a as { otpId: string }).otpId).not.toBe(
        (b as { otpId: string }).otpId,
      );
    });
  });

  describe('register', () => {
    const input = {
      email: 'new@correm.com',
      password: PASSWORD,
      name: 'New Person',
    };

    it('self sign-up disabled -> 403 SELF_SIGNUP_DISABLED without looking up the email', async () => {
      const s = makeService({ selfSignup: false });
      const error = await caught(s.service.register(input, ctx));
      expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
      expect(error.code).toBe(ErrorCode.SELF_SIGNUP_DISABLED);
      expect(s.prisma.user.findUnique).not.toHaveBeenCalled();
      expect(s.otp.create).not.toHaveBeenCalled();
    });

    it('domain not in the allow-list -> 403 EMAIL_DOMAIN_NOT_ALLOWED', async () => {
      const s = makeService({ allowedEmailDomains: ['correm.com'] });
      const error = await caught(
        s.service.register({ ...input, email: 'x@gmail.com' }, ctx),
      );
      expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
      expect(error.code).toBe(ErrorCode.EMAIL_DOMAIN_NOT_ALLOWED);
      expect(s.prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('lookalike subdomain is not the allowed domain', async () => {
      const s = makeService({ allowedEmailDomains: ['correm.com'] });
      expect(
        (
          await caught(
            s.service.register(
              { ...input, email: 'x@correm.com.evil.io' },
              ctx,
            ),
          )
        ).code,
      ).toBe(ErrorCode.EMAIL_DOMAIN_NOT_ALLOWED);
    });

    it('allowed domain -> proceeds', async () => {
      const s = makeService({ allowedEmailDomains: ['correm.com'] });
      await expect(s.service.register(input, ctx)).resolves.toMatchObject({
        status: 'otp_required',
      });
    });

    it('weak password -> PASSWORD_POLICY_VIOLATION, nothing created or sent', async () => {
      const s = makeService();
      s.credentials.assertAcceptable.mockRejectedValue(
        new ApiError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.PASSWORD_POLICY_VIOLATION,
          'The password does not meet the password policy.',
          ['too_short'],
        ),
      );
      const error = await caught(
        s.service.register({ ...input, password: 'short' }, ctx),
      );
      expect(error.code).toBe(ErrorCode.PASSWORD_POLICY_VIOLATION);
      expect(s.credentials.assertAcceptable).toHaveBeenCalledWith('short', {
        email: input.email,
        name: input.name,
      });
      expect(s.prisma.user.findUnique).not.toHaveBeenCalled();
      expect(s.otp.create).not.toHaveBeenCalled();
      expect(s.notifications.sendEmail).not.toHaveBeenCalled();
    });

    it('new email -> register OTP carrying the password HASH (never the password), OTP email', async () => {
      const s = makeService();
      const result = await s.service.register(input, ctx);
      expect(result).toEqual({
        status: 'otp_required',
        otpId: 'otp-1',
        expiresIn: 300,
      });
      expect(s.otp.create).toHaveBeenCalledWith('register', input.email, {
        name: 'New Person',
        passwordHash: '$argon2id$new-hash',
      });
      expect(JSON.stringify(s.otp.create.mock.calls)).not.toContain(PASSWORD);
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        input.email,
        'otp',
        { code: '123456', expiresInMinutes: 5, purpose: 'register' },
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.SIGNUP_REQUESTED,
          result: 'success',
          metadata: { domain: 'correm.com' },
        }),
      );
      expect(s.prisma.user.create).not.toHaveBeenCalled();
    });

    it('name omitted -> stored as null in the OTP payload', async () => {
      const s = makeService();
      await s.service.register({ email: input.email, password: PASSWORD }, ctx);
      expect(s.otp.create).toHaveBeenCalledWith(
        'register',
        input.email,
        expect.objectContaining({ name: null }),
      );
    });

    it('existing email -> same response shape, decoy OTP and a signup_attempt heads-up (no enumeration)', async () => {
      const fresh = makeService();
      const freshResult = await fresh.service.register(input, ctx);

      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue({ id: 'existing-user' });
      const result = await s.service.register(input, ctx);

      expect(Object.keys(result).sort()).toEqual(
        Object.keys(freshResult).sort(),
      );
      expect(result).toEqual({
        status: 'otp_required',
        otpId: 'otp-1',
        expiresIn: 300,
      });
      expect(s.otp.create).toHaveBeenCalledWith('noop', input.email);
      expect(s.notifications.sendEmail).toHaveBeenCalledTimes(1);
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        input.email,
        'signup_attempt',
        {},
      );
      // Same work as a new sign-up (timing): the password is still hashed.
      expect(s.hasher.hash).toHaveBeenCalledWith(PASSWORD);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          result: 'denied',
          targetId: 'existing-user',
          metadata: { reason: 'email_exists' },
        }),
      );
    });
  });

  describe('verifyOtp', () => {
    const input = { otpId: 'A'.repeat(22), code: '123456' };

    it('Phase 6: a web admin fallback OTP is never accepted here', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'admin_login',
        email: 'root@correm.com',
        payload: { userId: 'user-1', recoveryCodeId: 'c1' },
      });
      const error = await caught(s.service.verifyOtp(input, ctx));
      expect(error.code).toBe(ErrorCode.OTP_INVALID);
      expect(s.tickets.issue).not.toHaveBeenCalled();
      expect(s.recoveryCodes.consume).not.toHaveBeenCalled();
    });

    it('invalid / expired / used code -> 400 OTP_INVALID and audited', async () => {
      const s = makeService();
      const error = await caught(s.service.verifyOtp(input, ctx));
      expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      expect(error.code).toBe(ErrorCode.OTP_INVALID);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.OTP_FAILED,
          result: 'failure',
        }),
      );
      expect(s.tickets.issue).not.toHaveBeenCalled();
    });

    it('register -> creates the active user and returns a first_device registration ticket', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'register',
        email: 'new@correm.com',
        payload: { name: 'New', passwordHash: 'h' },
      });
      const result = await s.service.verifyOtp(input, ctx);
      expect(s.prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'new@correm.com',
          name: 'New',
          passwordHash: 'h',
          status: 'active',
          role: 'user',
        }),
      });
      expect(s.tickets.issue).toHaveBeenCalledWith('new-user', 'first_device');
      expect(result).toEqual({
        status: 'device_registration_required',
        registrationTicket: 'ticket',
        nonce: 'nonce',
        expiresIn: 300,
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.USER_REGISTERED,
          targetId: 'new-user',
        }),
      );
    });

    it('register race (email registered meanwhile) -> OTP_INVALID, no ticket', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'register',
        email: 'new@correm.com',
        payload: { name: null, passwordHash: 'h' },
      });
      s.prisma.user.create.mockRejectedValue(
        new Error('Unique constraint failed'),
      );
      expect((await caught(s.service.verifyOtp(input, ctx))).code).toBe(
        ErrorCode.OTP_INVALID,
      );
      expect(s.tickets.issue).not.toHaveBeenCalled();
    });

    it('login -> first_device ticket and login success audited', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'login',
        email: 'alice@example.com',
        payload: { userId: 'user-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      const result = await s.service.verifyOtp(input, ctx);
      expect(result.status).toBe('device_registration_required');
      expect(s.tickets.issue).toHaveBeenCalledWith('user-1', 'first_device');
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.LOGIN_SUCCESS,
          actorId: 'user-1',
        }),
      );
      expect(s.prisma.user.update).not.toHaveBeenCalled();
    });

    it('login marks the email verified when it was not', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'login',
        email: 'alice@example.com',
        payload: { userId: 'user-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(
        activeUser({ emailVerifiedAt: null }),
      );
      await s.service.verifyOtp(input, ctx);
      expect(s.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { emailVerifiedAt: expect.any(Date) },
      });
    });

    it('login: user disabled (or gone) since the OTP was sent -> OTP_INVALID', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'login',
        email: 'alice@example.com',
        payload: { userId: 'user-1' },
      });
      s.prisma.user.findUnique
        .mockResolvedValueOnce(activeUser({ status: 'disabled' }))
        .mockResolvedValueOnce(null);
      expect((await caught(s.service.verifyOtp(input, ctx))).code).toBe(
        ErrorCode.OTP_INVALID,
      );
      expect((await caught(s.service.verifyOtp(input, ctx))).code).toBe(
        ErrorCode.OTP_INVALID,
      );
      expect(s.tickets.issue).not.toHaveBeenCalled();
    });

    it('login: a device was registered meanwhile -> 409 APPROVAL_REQUIRED', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'login',
        email: 'alice@example.com',
        payload: { userId: 'user-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.prisma.device.count.mockResolvedValue(1);
      const error = await caught(s.service.verifyOtp(input, ctx));
      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(error.code).toBe(ErrorCode.APPROVAL_REQUIRED);
      expect(s.tickets.issue).not.toHaveBeenCalled();
    });

    it('recovery -> consumes the recovery code and returns a recovery ticket', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'recovery',
        email: 'alice@example.com',
        payload: { userId: 'user-1', recoveryCodeId: 'rc-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.prisma.device.count.mockResolvedValue(2); // recovery is allowed with existing devices
      const result = await s.service.verifyOtp(input, ctx);
      expect(result.status).toBe('device_registration_required');
      expect(s.recoveryCodes.consume).toHaveBeenCalledWith('rc-1');
      expect(s.tickets.issue).toHaveBeenCalledWith('user-1', 'recovery');
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: AuditEvent.RECOVERY_CODE_USED }),
      );
      expect(s.audit.record).not.toHaveBeenCalledWith(
        expect.objectContaining({ eventType: AuditEvent.LOGIN_SUCCESS }),
      );
    });

    it('recovery code already used (concurrent) -> OTP_INVALID', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'recovery',
        email: 'alice@example.com',
        payload: { userId: 'user-1', recoveryCodeId: 'rc-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.recoveryCodes.consume.mockResolvedValue(false);
      expect((await caught(s.service.verifyOtp(input, ctx))).code).toBe(
        ErrorCode.OTP_INVALID,
      );
      expect(s.tickets.issue).not.toHaveBeenCalled();
    });
  });

  describe('resendOtp', () => {
    it('real OTP -> new code emailed, same answer', async () => {
      const s = makeService();
      s.otp.resend.mockResolvedValue({
        status: 'resent',
        email: 'alice@example.com',
        code: '654321',
        purpose: 'login',
      });
      expect(await s.service.resendOtp('otp-1', ctx)).toEqual({
        status: 'otp_resent',
      });
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'alice@example.com',
        'otp',
        { code: '654321', expiresInMinutes: 5, purpose: 'login' },
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.OTP_RESENT,
          metadata: { purpose: 'login' },
        }),
      );
    });

    it('decoy and unknown ids -> same answer, nothing sent', async () => {
      const s = makeService();
      s.otp.resend.mockResolvedValueOnce({
        status: 'resent',
        email: 'x@example.com',
        code: '111111',
        purpose: 'noop',
      });
      expect(await s.service.resendOtp('otp-1', ctx)).toEqual({
        status: 'otp_resent',
      });
      expect(await s.service.resendOtp('unknown', ctx)).toEqual({
        status: 'otp_resent',
      });
      expect(s.notifications.sendEmail).not.toHaveBeenCalled();
      expect(s.audit.record).not.toHaveBeenCalled();
    });

    it('cooldown errors propagate (429)', async () => {
      const s = makeService();
      s.otp.resend.mockRejectedValue(
        new ApiError(
          HttpStatus.TOO_MANY_REQUESTS,
          ErrorCode.OTP_RESEND_TOO_SOON,
          'Wait',
          undefined,
          30,
        ),
      );
      expect((await caught(s.service.resendOtp('otp-1', ctx))).code).toBe(
        ErrorCode.OTP_RESEND_TOO_SOON,
      );
    });
  });

  describe('useRecoveryCode - Phase 5 assisted-recovery ticket', () => {
    const ticketInput = {
      email: 'alice@example.com',
      password: PASSWORD,
      recoveryTicket: 'ABCDE-FGHJK-MNPQR-STVWX',
    };

    it('valid password + approved ticket -> recovery OTP bound to the request (ticket not consumed yet)', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.assisted.findApprovedByTicket.mockResolvedValue('req-1');
      const result = await s.service.useRecoveryCode(ticketInput, ctx);
      expect(result.status).toBe('otp_required');
      expect(s.assisted.findApprovedByTicket).toHaveBeenCalledWith(
        'user-1',
        'ABCDE-FGHJK-MNPQR-STVWX',
      );
      expect(s.recoveryCodes.findUnused).not.toHaveBeenCalled();
      expect(s.assisted.consumeTicket).not.toHaveBeenCalled();
      expect(s.otp.create).toHaveBeenCalledWith(
        'recovery',
        'alice@example.com',
        {
          userId: 'user-1',
          recoveryRequestId: 'req-1',
        },
      );
    });

    it('wrong / expired ticket -> generic INVALID_CREDENTIALS + account failure', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      expectInvalidCredentials(
        await caught(s.service.useRecoveryCode(ticketInput, ctx)),
      );
      expect(s.lockout.recordAccountFailure).toHaveBeenCalledTimes(1);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_FAILED,
          metadata: { reason: 'wrong_recovery_ticket' },
        }),
      );
      expect(s.otp.create).not.toHaveBeenCalled();
    });

    it('verifyOtp with a ticket OTP -> consumes the ticket once, registration ticket marked "assisted"', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'recovery',
        email: 'alice@example.com',
        payload: { userId: 'user-1', recoveryRequestId: 'req-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      const result = await s.service.verifyOtp(
        { otpId: 'otp-1', code: '123456' },
        ctx,
      );
      expect(result.status).toBe('device_registration_required');
      expect(s.assisted.consumeTicket).toHaveBeenCalledWith(
        'req-1',
        'user-1',
        ctx,
      );
      expect(s.recoveryCodes.consume).not.toHaveBeenCalled();
      expect(s.tickets.issue).toHaveBeenCalledWith('user-1', 'recovery', {
        recoveryMethod: 'assisted',
      });
    });

    it('verifyOtp: ticket already used / expired meanwhile -> OTP_INVALID, no registration ticket', async () => {
      const s = makeService();
      s.otp.verify.mockResolvedValue({
        purpose: 'recovery',
        email: 'alice@example.com',
        payload: { userId: 'user-1', recoveryRequestId: 'req-1' },
      });
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.assisted.consumeTicket.mockResolvedValue(false);
      expect(
        (
          await caught(
            s.service.verifyOtp({ otpId: 'otp-1', code: '123456' }, ctx),
          )
        ).code,
      ).toBe(ErrorCode.OTP_INVALID);
      expect(s.tickets.issue).not.toHaveBeenCalled();
    });
  });

  describe('useRecoveryCode', () => {
    const input = {
      email: 'alice@example.com',
      password: PASSWORD,
      recoveryCode: 'ABCDE-FGHIJ',
    };

    it('valid password + code -> recovery OTP (code not consumed yet)', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.recoveryCodes.findUnused.mockResolvedValue('rc-1');
      const result = await s.service.useRecoveryCode(input, ctx);
      expect(result).toEqual({
        status: 'otp_required',
        otpId: 'otp-1',
        expiresIn: 300,
      });
      expect(s.recoveryCodes.findUnused).toHaveBeenCalledWith(
        'user-1',
        'ABCDE-FGHIJ',
      );
      expect(s.recoveryCodes.consume).not.toHaveBeenCalled();
      expect(s.otp.create).toHaveBeenCalledWith(
        'recovery',
        'alice@example.com',
        { userId: 'user-1', recoveryCodeId: 'rc-1' },
      );
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'alice@example.com',
        'otp',
        { code: '123456', expiresInMinutes: 5, purpose: 'recovery' },
      );
    });

    it('wrong recovery code -> generic INVALID_CREDENTIALS and an account failure', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      expectInvalidCredentials(
        await caught(s.service.useRecoveryCode(input, ctx)),
      );
      expect(s.lockout.recordAccountFailure).toHaveBeenCalledTimes(1);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_FAILED,
          metadata: { reason: 'wrong_recovery_code' },
        }),
      );
      expect(s.otp.create).not.toHaveBeenCalled();
    });

    it('wrong password / unknown email -> generic INVALID_CREDENTIALS, code never checked', async () => {
      const s = makeService();
      expectInvalidCredentials(
        await caught(
          s.service.useRecoveryCode(
            { ...input, email: 'ghost@example.com' },
            ctx,
          ),
        ),
      );
      s.prisma.user.findUnique.mockResolvedValue(activeUser());
      s.hasher.verify.mockResolvedValue(false);
      expectInvalidCredentials(
        await caught(s.service.useRecoveryCode(input, ctx)),
      );
      expect(s.recoveryCodes.findUnused).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: AuditEvent.RECOVERY_FAILED }),
      );
    });

    // Regression (fixed): verifyPassword() calls lockout.recordAccountSuccess() (resetting failed_login_count
    // to 0) BEFORE the recovery code is checked, and a wrong code then adds only 1. So an
    // attacker who knows the password can guess recovery codes forever without ever reaching
    // maxFailedAttempts (the counter oscillates 0 -> 1 -> 0 -> 1). The IP counter is not
    // incremented for wrong codes either. See src/accounts/auth.service.ts:108 and :265.
    it('repeated wrong recovery codes eventually lock the account (429)', async () => {
      const state = activeUser();
      const prisma = {
        user: {
          findUnique: vi.fn(() => Promise.resolve({ ...state })),
          update: vi.fn(({ data }: { data: Record<string, unknown> }) => {
            Object.assign(state, data);
            return Promise.resolve({ ...state });
          }),
          create: vi.fn(),
        },
        device: { count: vi.fn().mockResolvedValue(0) },
        $queryRaw: vi.fn(() => {
          state.failedLoginCount += 1;
          return Promise.resolve([
            { failed_login_count: state.failedLoginCount },
          ]);
        }),
      };
      const policies = { get: vi.fn().mockResolvedValue(DEFAULT_POLICIES) };
      const audit = { record: vi.fn().mockResolvedValue(undefined) };
      const notifications = {
        sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
        sendEmail: vi.fn(),
      };
      const lockout = new LockoutService(
        prisma as never,
        policies as never,
        audit as never,
        notifications as never,
        {} as never,
      );
      const base = makeService();
      const service = new AuthService(
        prisma as never,
        base.hasher as never,
        base.credentials as never,
        lockout,
        base.otp as never,
        base.tickets as never,
        base.recoveryCodes as never,
        policies as never,
        notifications as never,
        audit as never,
        base.challenges as never,
      );
      const noIpCtx = { ...ctx, ip: null };
      const codes: string[] = [];
      for (
        let i = 0;
        i < DEFAULT_POLICIES.lockoutPolicy.maxFailedAttempts + 1;
        i += 1
      ) {
        codes.push(
          (await caught(service.useRecoveryCode(input, noIpCtx))).code,
        );
      }
      expect(codes).toContain(ErrorCode.TOO_MANY_ATTEMPTS);
    });
  });
});
