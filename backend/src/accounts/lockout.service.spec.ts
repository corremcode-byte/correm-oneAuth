import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import {
  DEFAULT_POLICIES,
  type LockoutPolicy,
} from '../policies/policy.schema.js';
import { LockoutService, lockSeconds } from './lockout.service.js';

/** In-memory Valkey with the string commands LockoutService uses. */
class FakeRedis {
  readonly values = new Map<string, string>();
  readonly expiries = new Map<string, number>();

  private purge(key: string): void {
    const exp = this.expiries.get(key);
    if (exp !== undefined && exp <= Date.now()) {
      this.values.delete(key);
      this.expiries.delete(key);
    }
  }

  incr = vi.fn((key: string) => {
    this.purge(key);
    const next = Number(this.values.get(key) ?? '0') + 1;
    this.values.set(key, String(next));
    return Promise.resolve(next);
  });

  expire = vi.fn((key: string, seconds: number) => {
    this.expiries.set(key, Date.now() + seconds * 1000);
    return Promise.resolve(1);
  });

  set = vi.fn((key: string, value: string, _mode: 'EX', seconds: number) => {
    this.values.set(key, value);
    this.expiries.set(key, Date.now() + seconds * 1000);
    return Promise.resolve('OK');
  });

  pttl = vi.fn((key: string) => {
    this.purge(key);
    if (!this.values.has(key)) return Promise.resolve(-2);
    const exp = this.expiries.get(key);
    return Promise.resolve(exp === undefined ? -1 : exp - Date.now());
  });
}

const POLICY = DEFAULT_POLICIES.lockoutPolicy; // 5 failures, 60s base, 900s cap, IP 20 / 900s

function makeService() {
  const redis = new FakeRedis();
  const prisma = {
    $queryRaw: vi.fn(),
    user: { update: vi.fn().mockResolvedValue({}) },
  };
  const policies = { get: vi.fn().mockResolvedValue(DEFAULT_POLICIES) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  const service = new LockoutService(
    prisma as never,
    policies as never,
    audit as never,
    notifications as never,
    redis as never,
  );
  return { service, redis, prisma, policies, audit, notifications };
}

const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'vitest',
};
const user = {
  id: '0190a8e4-5b7c-7d3e-8f2a-1b2c3d4e5f60',
  email: 'alice@example.com',
};

function caughtSync(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a throw');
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

const T0 = new Date('2026-12-07T10:00:00.000Z');

describe('lockSeconds', () => {
  const policy: LockoutPolicy = {
    ...POLICY,
    maxFailedAttempts: 5,
    baseLockSeconds: 60,
    maxLockSeconds: 900,
  };

  it.each([
    [0, 0],
    [1, 0],
    [4, 0],
    [5, 60],
    [6, 120],
    [7, 240],
    [8, 480],
    [9, 900],
    [10, 900],
    [1_000, 900],
  ])('%i failures -> %i seconds', (failures, expected) => {
    expect(lockSeconds(failures, policy)).toBe(expected);
  });

  it('never overflows for huge failure counts (exponent capped)', () => {
    const big = { ...policy, maxLockSeconds: 86_400 };
    expect(lockSeconds(Number.MAX_SAFE_INTEGER, big)).toBe(86_400);
    expect(Number.isFinite(lockSeconds(10_000, big))).toBe(true);
  });
});

describe('LockoutService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('assertAccountAllowed', () => {
    it('passes when never locked or the lock expired', () => {
      const { service } = makeService();
      expect(() =>
        service.assertAccountAllowed({ lockedUntil: null }),
      ).not.toThrow();
      expect(() =>
        service.assertAccountAllowed({ lockedUntil: new Date(Date.now() - 1) }),
      ).not.toThrow();
      expect(() =>
        service.assertAccountAllowed({ lockedUntil: new Date(Date.now()) }),
      ).not.toThrow();
    });

    it('throws 429 TOO_MANY_ATTEMPTS with Retry-After while locked', () => {
      const { service } = makeService();
      const error = caughtSync(() =>
        service.assertAccountAllowed({
          lockedUntil: new Date(Date.now() + 90_500),
        }),
      );
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
      expect(error.retryAfterSeconds).toBe(91);
    });
  });

  describe('recordAccountFailure', () => {
    it('below the threshold: counts atomically, no lock, no audit, no email', async () => {
      const { service, prisma, audit, notifications } = makeService();
      prisma.$queryRaw.mockResolvedValue([{ failed_login_count: 4 }]);
      await service.recordAccountFailure(user, ctx);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      // Tagged template: the user id is a bound parameter, never string-concatenated.
      const call = prisma.$queryRaw.mock.calls[0] as unknown[];
      expect((call[0] as string[]).join('?')).toContain(
        'failed_login_count = failed_login_count + 1',
      );
      expect(call.slice(1)).toEqual([user.id]);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(notifications.sendEmailBestEffort).not.toHaveBeenCalled();
    });

    it('at the threshold: sets lockedUntil, audits account.locked and sends the lockout email', async () => {
      const { service, prisma, audit, notifications } = makeService();
      prisma.$queryRaw.mockResolvedValue([{ failed_login_count: 5 }]);
      await service.recordAccountFailure(user, ctx);
      const until = new Date(T0.getTime() + 60_000);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: user.id },
        data: { lockedUntil: until },
      });
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ACCOUNT_LOCKED,
          result: 'denied',
          actorType: 'system',
          targetId: user.id,
          ctx,
          metadata: { failures: 5, lockSeconds: 60 },
        }),
      );
      expect(notifications.sendEmailBestEffort).toHaveBeenCalledTimes(1);
      expect(notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        user.email,
        'lockout',
        { until: until.toISOString() },
      );
    });

    it('beyond the threshold: longer lock, audited, but the email is not sent again', async () => {
      const { service, prisma, audit, notifications } = makeService();
      prisma.$queryRaw.mockResolvedValue([{ failed_login_count: 6 }]);
      await service.recordAccountFailure(user, ctx);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: user.id },
        data: { lockedUntil: new Date(T0.getTime() + 120_000) },
      });
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(notifications.sendEmailBestEffort).not.toHaveBeenCalled();
    });

    it('sequence of failures sends exactly one lockout email', async () => {
      const { service, prisma, notifications } = makeService();
      for (let n = 1; n <= 8; n += 1) {
        prisma.$queryRaw.mockResolvedValueOnce([{ failed_login_count: n }]);
        await service.recordAccountFailure(user, ctx);
      }
      expect(notifications.sendEmailBestEffort).toHaveBeenCalledTimes(1);
    });

    it('user vanished (no row returned) -> nothing else happens', async () => {
      const { service, prisma, audit } = makeService();
      prisma.$queryRaw.mockResolvedValue([]);
      await service.recordAccountFailure(user, ctx);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  describe('recordAccountSuccess', () => {
    it('resets the counter and the lock when set', async () => {
      const { service, prisma } = makeService();
      await service.recordAccountSuccess({
        id: user.id,
        failedLoginCount: 3,
        lockedUntil: null,
      });
      await service.recordAccountSuccess({
        id: user.id,
        failedLoginCount: 0,
        lockedUntil: new Date(T0.getTime() - 1),
      });
      expect(prisma.user.update).toHaveBeenCalledTimes(2);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    });

    it('skips the write when there is nothing to reset', async () => {
      const { service, prisma } = makeService();
      await service.recordAccountSuccess({
        id: user.id,
        failedLoginCount: 0,
        lockedUntil: null,
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('IP counters', () => {
    it('no IP in the context -> no-op', async () => {
      const { service, redis } = makeService();
      const noIp = { ...ctx, ip: null };
      await service.assertIpAllowed(noIp);
      await service.recordIpFailure(noIp);
      expect(redis.incr).not.toHaveBeenCalled();
      expect(redis.pttl).not.toHaveBeenCalled();
    });

    it('starts the window on the first failure only', async () => {
      const { service, redis } = makeService();
      await service.recordIpFailure(ctx);
      await service.recordIpFailure(ctx);
      expect(redis.expire).toHaveBeenCalledTimes(1);
      expect(redis.expire).toHaveBeenCalledWith(
        'lockout:ip:203.0.113.7',
        POLICY.ipWindowSeconds,
      );
    });

    it('delays the IP after ipMaxFailedAttempts failures, then lets it through after the delay', async () => {
      const { service } = makeService();
      for (let i = 0; i < POLICY.ipMaxFailedAttempts - 1; i += 1)
        await service.recordIpFailure(ctx);
      await expect(service.assertIpAllowed(ctx)).resolves.toBeUndefined();

      await service.recordIpFailure(ctx);
      const error = await caught(service.assertIpAllowed(ctx));
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
      expect(error.retryAfterSeconds).toBe(POLICY.baseLockSeconds);

      vi.setSystemTime(
        new Date(T0.getTime() + POLICY.baseLockSeconds * 1000 + 1),
      );
      await expect(service.assertIpAllowed(ctx)).resolves.toBeUndefined();
    });

    it('other IPs are not affected', async () => {
      const { service } = makeService();
      for (let i = 0; i < POLICY.ipMaxFailedAttempts; i += 1)
        await service.recordIpFailure(ctx);
      await expect(
        service.assertIpAllowed({ ...ctx, ip: '198.51.100.1' }),
      ).resolves.toBeUndefined();
    });

    it('IPv6 addresses in the same /64 share one counter', async () => {
      const { service } = makeService();
      for (let i = 0; i < POLICY.ipMaxFailedAttempts; i += 1) {
        await service.recordIpFailure({
          ...ctx,
          ip: `2001:db8:1:2::${(i + 1).toString(16)}`,
        });
      }
      await expect(
        service.assertIpAllowed({ ...ctx, ip: '2001:db8:1:2:ffff::1' }),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(
        service.assertIpAllowed({ ...ctx, ip: '2001:db8:1:3::1' }),
      ).resolves.toBeUndefined();
    });

    it('Redis failure -> 503 (fail closed)', async () => {
      const { service, redis } = makeService();
      redis.pttl.mockRejectedValueOnce(new Error('down'));
      expect((await caught(service.assertIpAllowed(ctx))).getStatus()).toBe(
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      redis.incr.mockRejectedValueOnce(new Error('down'));
      expect((await caught(service.recordIpFailure(ctx))).code).toBe(
        ErrorCode.SERVICE_UNAVAILABLE,
      );
    });
  });

  describe('shadow counters (unknown emails)', () => {
    it('lock an unknown email exactly like a real account (same error, same Retry-After)', async () => {
      const { service, prisma } = makeService();
      const email = 'ghost@example.com';

      for (let i = 0; i < POLICY.maxFailedAttempts - 1; i += 1)
        await service.recordShadowFailure(email);
      await expect(service.assertShadowAllowed(email)).resolves.toBeUndefined();
      await service.recordShadowFailure(email);
      const shadowError = await caught(service.assertShadowAllowed(email));

      prisma.$queryRaw.mockResolvedValue([
        { failed_login_count: POLICY.maxFailedAttempts },
      ]);
      await service.recordAccountFailure(user, ctx);
      const { lockedUntil } = (
        prisma.user.update.mock.calls[0] as [{ data: { lockedUntil: Date } }]
      )[0].data;
      const realError = caughtSync(() =>
        service.assertAccountAllowed({ lockedUntil }),
      );

      expect(shadowError.getStatus()).toBe(realError.getStatus());
      expect(shadowError.getResponse()).toEqual(realError.getResponse());
      expect(shadowError.retryAfterSeconds).toBe(realError.retryAfterSeconds);
    });

    it('delay doubles with further failures, like the account delay', async () => {
      const { service } = makeService();
      const email = 'ghost@example.com';
      for (let i = 0; i < POLICY.maxFailedAttempts + 1; i += 1)
        await service.recordShadowFailure(email);
      expect(
        (await caught(service.assertShadowAllowed(email))).retryAfterSeconds,
      ).toBe(lockSeconds(POLICY.maxFailedAttempts + 1, POLICY));
    });

    it('keys are a hash of the email (no plain email in Valkey) and expire after 24h', async () => {
      const { service, redis } = makeService();
      await service.recordShadowFailure('ghost@example.com');
      const keys = [...redis.values.keys()];
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^lockout:shadow:[A-Za-z0-9_-]{43}$/);
      expect(keys.join()).not.toContain('ghost');
      expect(redis.expire).toHaveBeenCalledWith(keys[0], 24 * 3600);
    });

    it('different unknown emails have independent counters', async () => {
      const { service } = makeService();
      for (let i = 0; i < POLICY.maxFailedAttempts; i += 1)
        await service.recordShadowFailure('a@example.com');
      await expect(
        service.assertShadowAllowed('a@example.com'),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(
        service.assertShadowAllowed('b@example.com'),
      ).resolves.toBeUndefined();
    });

    it('Redis failure -> 503', async () => {
      const { service, redis } = makeService();
      redis.pttl.mockRejectedValueOnce(new Error('down'));
      expect(
        (await caught(service.assertShadowAllowed('x@example.com'))).code,
      ).toBe(ErrorCode.SERVICE_UNAVAILABLE);
      redis.incr.mockRejectedValueOnce(new Error('down'));
      expect(
        (await caught(service.recordShadowFailure('x@example.com'))).code,
      ).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    });
  });
});
