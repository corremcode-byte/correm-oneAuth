import { AuditEvent } from '../audit/audit-events.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { DEFAULT_POLICIES } from '../policies/policy.schema.js';
import { AdminConsoleService } from './admin-console.service.js';

const NOW = new Date('2026-12-09T15:30:00.000Z');
const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'r1',
  userAgent: 'vitest',
};
const admin: AuthContext = {
  userId: 'admin-1',
  deviceId: 'dev-1',
  email: 'root@correm.com',
  role: 'superadmin',
  scope: 'admin',
  tokenId: 'sess-1',
};

function auditItem(i: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `e${i}`,
    occurredAt: new Date(NOW.getTime() - i * 1000).toISOString(),
    eventType: 'auth.login.failure',
    result: 'failure',
    actorType: 'user',
    actorId: 'u1',
    targetType: 'user',
    targetId: 'u2',
    deviceId: null,
    applicationId: null,
    ip: '203.0.113.7',
    requestId: 'r',
    metadata: { reason: 'wrong_password' },
    ...overrides,
  };
}

function setup(maxRows = 50_000) {
  const prisma = {
    user: {
      groupBy: vi.fn().mockResolvedValue([
        { status: 'active', _count: { _all: 7 } },
        { status: 'invited', _count: { _all: 2 } },
        { status: 'disabled', _count: { _all: 1 } },
      ]),
      findMany: vi.fn().mockResolvedValue([
        { id: 'u1', email: 'alice@correm.com' },
        { id: 'u2', email: 'bob@correm.com' },
      ]),
      findUnique: vi.fn().mockResolvedValue({ id: 'u2' }),
    },
    device: {
      count: vi.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(4),
      findMany: vi.fn().mockResolvedValue([]),
    },
    recoveryRequest: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'rr1',
          userId: 'u2',
          ip: '198.51.100.9',
          requestedAt: new Date(NOW.getTime() - 3_600_000),
          user: { email: 'bob@correm.com' },
        },
      ]),
    },
    auditLog: {
      findMany: vi.fn().mockResolvedValue([
        {
          eventType: AuditEvent.TOKEN_REUSE_DETECTED,
          occurredAt: new Date(NOW.getTime() - 60_000),
          actorId: 'u1',
          targetId: null,
          ip: '185.220.101.44',
        },
      ]),
    },
    $queryRaw: vi.fn().mockResolvedValue([
      {
        day: new Date('2026-12-09T00:00:00Z'),
        event_type: 'challenge.approved',
        n: 5n,
      },
      {
        day: new Date('2026-12-09T00:00:00Z'),
        event_type: 'challenge.denied',
        n: 1n,
      },
      {
        day: new Date('2026-12-09T00:00:00Z'),
        event_type: 'challenge.not_me',
        n: 1n,
      },
      {
        day: new Date('2026-12-09T00:00:00Z'),
        event_type: 'auth.login.failure',
        n: 3n,
      },
      {
        day: new Date('2026-12-09T00:00:00Z'),
        event_type: 'admin.login.failure',
        n: 2n,
      },
      {
        day: new Date('2026-12-01T00:00:00Z'),
        event_type: 'challenge.approved',
        n: 9n,
      },
      {
        day: new Date('2026-12-01T00:00:00Z'),
        event_type: 'auth.login.failure',
        n: 50n,
      },
    ]),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined), list: vi.fn() };
  const policies = {
    invalidate: vi.fn(),
    get: vi.fn().mockResolvedValue(DEFAULT_POLICIES),
    save: vi.fn().mockResolvedValue({
      before: DEFAULT_POLICIES,
      after: {
        ...DEFAULT_POLICIES,
        id: 'p1',
        maxDevices: 5,
        attestationMode: 'enforce',
      },
    }),
  };
  const sessions = {
    list: vi.fn().mockResolvedValue([]),
    revokeAllForUser: vi.fn().mockResolvedValue(2),
  };
  const refreshTokens = { revokeForUser: vi.fn().mockResolvedValue(3) };
  const service = new AdminConsoleService(
    prisma as never,
    audit as never,
    policies as never,
    sessions as never,
    refreshTokens as never,
    { get: () => maxRows } as never,
  );
  return { service, prisma, audit, policies, sessions, refreshTokens };
}

async function collect(gen: AsyncGenerator<string>): Promise<string> {
  let out = '';
  for await (const chunk of gen) out += chunk;
  return out;
}

describe('AdminConsoleService', () => {
  it('stats: users, devices, today counts (not-me counts as a denial), 30-day series, alerts', async () => {
    const { service } = setup();
    const stats = await service.stats(NOW);
    expect(stats.users).toEqual({
      total: 10,
      active: 7,
      invited: 2,
      locked: 0,
      disabled: 1,
    });
    expect(stats.devices).toEqual({ active: 5, attested: 4 });
    expect(stats.today).toEqual({ approvals: 5, denials: 2, failedLogins: 5 });
    expect(stats.pendingRecovery).toBe(1);
    expect(stats.series).toHaveLength(30);
    expect(stats.series[0]?.day).toBe('2026-11-10');
    expect(stats.series.at(-1)).toEqual({
      day: '2026-12-09',
      approvals: 5,
      denials: 2,
    });
    expect(stats.series.find((p) => p.day === '2026-12-01')).toEqual({
      day: '2026-12-01',
      approvals: 9,
      denials: 0,
    });
    expect(stats.alerts.map((a) => a.kind)).toEqual([
      'token_reuse',
      'pending_recovery',
    ]);
    expect(stats.alerts[0]).toMatchObject({
      email: 'alice@correm.com',
      ip: '185.220.101.44',
    });
  });

  it('Phase 7: stats include risk alerts (rule + summary, target user email)', async () => {
    const { service, prisma } = setup();
    prisma.auditLog.findMany.mockResolvedValueOnce([
      {
        eventType: AuditEvent.RISK_ALERT,
        occurredAt: new Date(NOW.getTime() - 30_000),
        actorId: null,
        targetId: 'u2',
        ip: '203.0.113.9',
        metadata: {
          rule: 'impossible_travel',
          summary: 'Activity from two different networks',
        },
      },
      {
        eventType: AuditEvent.RISK_ALERT,
        occurredAt: new Date(NOW.getTime() - 40_000),
        actorId: null,
        targetId: null,
        ip: '198.51.100.1',
        metadata: null,
      },
    ]);
    const stats = await service.stats(NOW);
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventType: { in: expect.arrayContaining([AuditEvent.RISK_ALERT]) },
        }),
      }),
    );
    expect(stats.alerts[0]).toEqual({
      kind: 'risk',
      occurredAt: new Date(NOW.getTime() - 30_000).toISOString(),
      userId: 'u2',
      email: 'bob@correm.com',
      ip: '203.0.113.9',
      targetId: 'u2',
      rule: 'impossible_travel',
      summary: 'Activity from two different networks',
    });
    expect(stats.alerts[1]).toMatchObject({
      kind: 'risk',
      userId: null,
      rule: 'unknown',
      summary: '',
    });
  });

  it('enrichAudit adds actor / target emails (target only for users)', async () => {
    const { service } = setup();
    const [a, b] = await service.enrichAudit([
      auditItem(1),
      auditItem(2, { targetType: 'device', targetId: 'u2' }),
    ]);
    expect(a).toMatchObject({
      actorEmail: 'alice@correm.com',
      targetEmail: 'bob@correm.com',
    });
    expect(b).toMatchObject({
      actorEmail: 'alice@correm.com',
      targetEmail: null,
    });
  });

  it('CSV export: header + rows, formula cells neutralised, audited with row count', async () => {
    const { service, audit } = setup();
    audit.list.mockResolvedValueOnce({
      items: [auditItem(1, { metadata: { note: '=CMD()' } }), auditItem(2)],
      nextCursor: null,
    });
    const done = vi.fn().mockResolvedValue(undefined);
    const csv = await collect(service.exportAudit({ result: 'failure' }, done));
    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('"occurred_at","event_type"');
    expect(lines[1]).toContain('"alice@correm.com"');
    // JSON metadata starts with "{" (safe); a formula inside JSON is not at the cell start.
    expect(lines[1]).toContain('"{""note"":""=CMD()""}"');
    expect(audit.list).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'failure', limit: 500 }),
    );
    expect(done).toHaveBeenCalledWith(2, false);
  });

  it('CSV export stops at ADMIN_AUDIT_EXPORT_MAX_ROWS and reports truncation', async () => {
    const { service, audit } = setup(3);
    audit.list.mockResolvedValueOnce({
      items: [auditItem(1), auditItem(2), auditItem(3)],
      nextCursor: 'c1',
    });
    const done = vi.fn().mockResolvedValue(undefined);
    const csv = await collect(service.exportAudit({}, done));
    expect(csv.trimEnd().split('\r\n')).toHaveLength(4);
    expect(audit.list).toHaveBeenCalledTimes(1);
    expect(audit.list).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 3 }),
    );
    expect(done).toHaveBeenCalledWith(3, true);
  });

  it('savePolicies audits only the changed groups, with before / after', async () => {
    const { service, audit, policies } = setup();
    await service.savePolicies(admin, { ...DEFAULT_POLICIES }, ctx);
    expect(policies.save).toHaveBeenCalledWith(expect.anything(), 'admin-1');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ADMIN_POLICY_UPDATED,
        targetId: 'p1',
        deviceId: 'dev-1',
        metadata: {
          changed: ['maxDevices', 'attestationMode'],
          before: { maxDevices: 3, attestationMode: 'off' },
          after: { maxDevices: 5, attestationMode: 'enforce' },
        },
      }),
    );
  });

  it('forceSignout: app refresh tokens + admin sessions revoked, audited; unknown user 404', async () => {
    const { service, audit, refreshTokens, sessions, prisma } = setup();
    await expect(
      service.forceSignout(admin, 'u2', 'lost laptop', ctx),
    ).resolves.toEqual({
      revokedAppSessions: 3,
      revokedAdminSessions: 2,
    });
    expect(refreshTokens.revokeForUser).toHaveBeenCalledWith(
      'u2',
      'admin_force_signout',
    );
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(
      'u2',
      'admin_force_signout',
      undefined,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ADMIN_USER_FORCE_SIGNOUT,
        targetId: 'u2',
        metadata: {
          revokedAppSessions: 3,
          revokedAdminSessions: 2,
          reason: 'lost laptop',
        },
      }),
    );
    // Signing yourself out everywhere keeps the current console session.
    await service.forceSignout(admin, 'admin-1', undefined, ctx);
    expect(sessions.revokeAllForUser).toHaveBeenLastCalledWith(
      'admin-1',
      'admin_force_signout',
      'sess-1',
    );
    prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.forceSignout(admin, 'nope', undefined, ctx),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('listDevices filters by status / platform / owner email or name', async () => {
    const { service, prisma } = setup();
    await service.listDevices({
      status: 'active',
      platform: 'ios',
      q: 'Pixel',
      limit: 20,
    });
    expect(prisma.device.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'active',
          platform: 'ios',
          OR: [
            { user: { email: { contains: 'pixel' } } },
            { displayName: { contains: 'Pixel', mode: 'insensitive' } },
            { model: { contains: 'Pixel', mode: 'insensitive' } },
          ],
        }),
        take: 21,
      }),
    );
  });
});
