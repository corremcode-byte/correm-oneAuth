import { AuditEvent } from '../audit/audit-events.js';
import { ErrorCode } from '../common/errors.js';
import { DEFAULT_POLICIES } from '../policies/policy.schema.js';
import { ApprovalFatigueService } from './approval-fatigue.service.js';
import type { Challenge } from './challenge.types.js';

const USER = 'user-1';
const ctx = { ip: '203.0.113.9', requestId: null, userAgent: null };

function setup(lockedUntil: Date | null = null) {
  let counter = 0;
  const redis = {
    incr: vi.fn(() => Promise.resolve((counter += 1))),
    expire: vi.fn().mockResolvedValue(1),
    del: vi.fn(() => {
      counter = 0;
      return Promise.resolve(1);
    }),
  };
  const prisma = {
    user: {
      findUnique: vi
        .fn()
        .mockResolvedValue({ email: 'ana@example.com', lockedUntil }),
      update: vi.fn().mockResolvedValue({}),
      findMany: vi
        .fn()
        .mockResolvedValue([
          { email: 'root@example.com' },
          { email: 'sec@example.com' },
        ]),
    },
  };
  const policies = { get: vi.fn().mockResolvedValue(DEFAULT_POLICIES) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  const risk = { recordApprovalDenial: vi.fn().mockResolvedValue(undefined) };
  const service = new ApprovalFatigueService(
    prisma as never,
    policies as never,
    audit as never,
    notifications as never,
    redis as never,
    risk as never,
  );
  return { service, redis, prisma, audit, notifications, risk };
}

const challenge = {
  id: 'c1',
  userId: USER,
  requestingApplication: 'oneauth-admin',
  createdAt: Date.parse('2026-12-08T10:00:00Z'),
  context: {
    ip: '203.0.113.9',
    location: 'Unknown location',
    userAgent: null,
    browser: 'Chrome on Windows',
  },
} as Challenge;

describe('ApprovalFatigueService.recordDenial', () => {
  it('below the threshold: counts in a window, no lock', async () => {
    const s = setup();
    expect(await s.service.recordDenial(USER, ctx)).toEqual({
      locked: false,
      denials: 1,
    });
    expect(s.redis.expire).toHaveBeenCalledWith('chdeny:{user-1}', 900);
    expect(await s.service.recordDenial(USER, ctx)).toEqual({
      locked: false,
      denials: 2,
    });
    expect(s.redis.expire).toHaveBeenCalledTimes(1);
    expect(s.prisma.user.update).not.toHaveBeenCalled();
    // Phase 7: every denial also feeds the risk rule (alert threshold).
    expect(s.risk.recordApprovalDenial).toHaveBeenCalledTimes(2);
    expect(s.risk.recordApprovalDenial).toHaveBeenCalledWith(USER, ctx);
  });

  it('3rd denial (policy default) locks the account for approvalLockSeconds, audits, emails the user', async () => {
    const s = setup();
    await s.service.recordDenial(USER, ctx);
    await s.service.recordDenial(USER, ctx);
    const before = Date.now();
    expect(await s.service.recordDenial(USER, ctx)).toEqual({
      locked: true,
      denials: 3,
    });
    const data = s.prisma.user.update.mock.calls[0]?.[0] as {
      data: { lockedUntil: Date };
    };
    expect(data.data.lockedUntil.getTime()).toBeGreaterThanOrEqual(
      before + 900_000,
    );
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ACCOUNT_LOCKED,
        targetId: USER,
        metadata: { reason: 'approval_denials', lockSeconds: 900, denials: 3 },
      }),
    );
    expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
      'ana@example.com',
      'approval_lock',
      {
        until: data.data.lockedUntil.toISOString(),
        reason: 'denials',
      },
    );
    expect(s.redis.del).toHaveBeenCalledWith('chdeny:{user-1}');
  });

  it('does not shorten a longer existing lock', async () => {
    const s = setup(new Date(Date.now() + 24 * 3600_000));
    for (let i = 0; i < 3; i += 1) await s.service.recordDenial(USER, ctx);
    expect(s.prisma.user.update).not.toHaveBeenCalled();
    expect(s.audit.record).toHaveBeenCalled();
  });

  it('Valkey down -> 503', async () => {
    const s = setup();
    s.redis.incr.mockRejectedValue(new Error('down'));
    await expect(s.service.recordDenial(USER, ctx)).rejects.toMatchObject({
      code: ErrorCode.SERVICE_UNAVAILABLE,
    });
  });
});

describe('ApprovalFatigueService.reportNotMe', () => {
  it('locks for notMeLockSeconds, alerts every active superadmin with app/IP/location, emails the user', async () => {
    const s = setup();
    await s.service.reportNotMe(challenge, ctx);
    expect(s.prisma.user.findMany).toHaveBeenCalledWith({
      where: { role: 'superadmin', status: 'active' },
      select: { email: true },
    });
    const data = {
      userEmail: 'ana@example.com',
      application: 'oneauth-admin',
      at: '2026-12-08T10:00:00.000Z',
      ip: '203.0.113.9',
      location: 'Unknown location',
    };
    expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
      'root@example.com',
      'approval_not_me_admin',
      data,
    );
    expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
      'sec@example.com',
      'approval_not_me_admin',
      data,
    );
    expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
      'ana@example.com',
      'approval_lock',
      expect.objectContaining({ reason: 'not_me' }),
    );
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ACCOUNT_LOCKED,
        metadata: {
          reason: 'approval_not_me',
          lockSeconds: 1800,
          challengeId: 'c1',
        },
      }),
    );
  });

  it('user deleted meanwhile -> nothing to lock, no alert', async () => {
    const s = setup();
    s.prisma.user.findUnique.mockResolvedValue(null);
    await s.service.reportNotMe(challenge, ctx);
    expect(s.prisma.user.update).not.toHaveBeenCalled();
    expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
  });

  it('unknown IP is reported as "unknown" in the admin alert', async () => {
    const s = setup();
    await s.service.reportNotMe(
      { ...challenge, context: { ...challenge.context, ip: null } },
      ctx,
    );
    expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
      'root@example.com',
      'approval_not_me_admin',
      expect.objectContaining({ ip: 'unknown' }),
    );
  });
});
