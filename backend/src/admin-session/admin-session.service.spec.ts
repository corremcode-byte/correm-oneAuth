import { AuditEvent } from '../audit/audit-events.js';
import { sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { DEFAULT_POLICIES } from '../policies/policy.schema.js';
import { AdminSessionService } from './admin-session.service.js';

const T0 = new Date('2026-12-09T10:00:00.000Z').getTime();
const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0',
};
const SECRET_A = 'a'.repeat(40);
const SECRET_B = 'b'.repeat(40);

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    sessionHash: 'h',
    userId: 'admin-1',
    approvedByDeviceId: 'dev-1',
    authMethod: 'push',
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    idleExpiresAt: new Date(T0 + 15 * 60_000),
    absoluteExpiresAt: new Date(T0 + 12 * 3_600_000),
    lastSeenAt: new Date(T0),
    reauthenticatedAt: null as Date | null,
    revokedAt: null as Date | null,
    revokeReason: null as string | null,
    createdAt: new Date(T0),
    user: {
      id: 'admin-1',
      email: 'root@correm.com',
      name: 'Root',
      role: 'superadmin',
      status: 'active',
    },
    approvedByDevice: {
      id: 'dev-1',
      displayName: 'Pixel 9',
      model: 'Pixel 9',
      platform: 'android',
    },
    ...overrides,
  };
}

function setup(
  options: {
    secrets?: string[];
    session?: Record<string, unknown>;
    idleMinutes?: number;
    absoluteHours?: number;
  } = {},
) {
  const prisma = {
    adminSession: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(row({ ...data, id: 'sess-new' })),
      ),
      findUnique: vi.fn().mockResolvedValue(row(options.session)),
      findMany: vi.fn().mockResolvedValue([row()]),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    user: { update: vi.fn().mockResolvedValue({}) },
  };
  const policies = {
    get: vi.fn().mockResolvedValue({
      ...DEFAULT_POLICIES,
      sessionPolicy: {
        ...DEFAULT_POLICIES.sessionPolicy,
        adminIdleMinutes: options.idleMinutes ?? 15,
        adminAbsoluteHours: options.absoluteHours ?? 12,
      },
    }),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const values: Record<string, unknown> = {
    ADMIN_COOKIE_SECURE: true,
    ADMIN_REAUTH_SECONDS: 300,
    COOKIE_SECRETS: options.secrets ?? [SECRET_A],
  };
  const service = new AdminSessionService(
    prisma as never,
    policies as never,
    audit as never,
    { get: (k: string) => values[k] } as never,
  );
  return { service, prisma, audit };
}

describe('AdminSessionService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it('create: random 43-char token, only its SHA-256 stored, idle 15 min / absolute 12 h, audited', async () => {
    const { service, prisma, audit } = setup();
    const created = await service.create({
      userId: 'admin-1',
      method: 'push',
      deviceId: 'dev-1',
      ctx,
    });
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const data = prisma.adminSession.create.mock.calls[0]?.[0].data as Record<
      string,
      unknown
    >;
    expect(data.sessionHash).toBe(sha256(created.token));
    expect(JSON.stringify(data)).not.toContain(created.token);
    expect(data.idleExpiresAt).toEqual(new Date(T0 + 15 * 60_000));
    expect(data.absoluteExpiresAt).toEqual(new Date(T0 + 12 * 3_600_000));
    expect(created.csrfToken).toBe(service.csrfToken('sess-new'));
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ADMIN_LOGIN_SUCCESS,
        targetId: 'sess-new',
        deviceId: 'dev-1',
        metadata: { method: 'push' },
      }),
    );
  });

  it('policy can shorten the timeouts (idle 5 min, absolute 1 h)', async () => {
    const { service, prisma } = setup({ idleMinutes: 5, absoluteHours: 1 });
    await service.create({
      userId: 'admin-1',
      method: 'push',
      deviceId: null,
      ctx,
    });
    const data = prisma.adminSession.create.mock.calls[0]?.[0].data as Record<
      string,
      unknown
    >;
    expect(data.idleExpiresAt).toEqual(new Date(T0 + 5 * 60_000));
    expect(data.absoluteExpiresAt).toEqual(new Date(T0 + 3_600_000));
  });

  it('CSRF: HMAC of the session id; other session / garbage / missing refused; old secret still accepted', () => {
    const { service } = setup({ secrets: [SECRET_B, SECRET_A] });
    const old = setup({ secrets: [SECRET_A] }).service.csrfToken('sess-1');
    expect(service.verifyCsrf('sess-1', service.csrfToken('sess-1'))).toBe(
      true,
    );
    expect(service.verifyCsrf('sess-1', old)).toBe(true);
    expect(service.verifyCsrf('sess-2', service.csrfToken('sess-1'))).toBe(
      false,
    );
    expect(service.verifyCsrf('sess-1', undefined)).toBe(false);
    expect(service.verifyCsrf('sess-1', '')).toBe(false);
    expect(service.verifyCsrf('sess-1', 'x'.repeat(500))).toBe(false);
    expect(service.verifyCsrf('sess-1', ['a'])).toBe(false);
  });

  it('authenticate: missing token -> 401 UNAUTHENTICATED; unknown / revoked -> 401 ADMIN_SESSION_EXPIRED', async () => {
    const { service, prisma } = setup();
    await expect(service.authenticate(null, ctx)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    });
    prisma.adminSession.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.authenticate('t'.repeat(43), ctx),
    ).rejects.toMatchObject({
      code: ErrorCode.ADMIN_SESSION_EXPIRED,
    });
    prisma.adminSession.findUnique.mockResolvedValueOnce(
      row({ revokedAt: new Date(T0) }),
    );
    await expect(
      service.authenticate('t'.repeat(43), ctx),
    ).rejects.toMatchObject({
      code: ErrorCode.ADMIN_SESSION_EXPIRED,
    });
  });

  it('authenticate looks the session up by SHA-256 of the cookie', async () => {
    const { service, prisma } = setup();
    await service.authenticate('t'.repeat(43), ctx);
    expect(prisma.adminSession.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sessionHash: sha256('t'.repeat(43)) },
      }),
    );
  });

  it.each([
    ['idle', { idleExpiresAt: new Date(T0 - 1) }, 'idle_timeout'],
    ['absolute', { absoluteExpiresAt: new Date(T0) }, 'absolute_timeout'],
  ])('%s timeout -> revoked once + audited, 401', async (_l, patch, reason) => {
    const { service, prisma, audit } = setup({ session: patch });
    await expect(
      service.authenticate('t'.repeat(43), ctx),
    ).rejects.toBeInstanceOf(ApiError);
    expect(prisma.adminSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'sess-1', revokedAt: null },
      data: { revokedAt: new Date(T0), revokeReason: reason },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ADMIN_SESSION_EXPIRED,
        metadata: { reason, userId: 'admin-1' },
      }),
    );
  });

  it.each([
    ['demoted to user', { role: 'user', status: 'active' }],
    ['disabled', { role: 'superadmin', status: 'disabled' }],
  ])('user %s -> session revoked, 401', async (_l, user) => {
    const { service, prisma } = setup({
      session: { user: { ...row().user, ...user } },
    });
    await expect(
      service.authenticate('t'.repeat(43), ctx),
    ).rejects.toMatchObject({
      code: ErrorCode.ADMIN_SESSION_EXPIRED,
    });
    expect(prisma.adminSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ revokeReason: 'user_not_allowed' }),
      }),
    );
  });

  it('slides the idle expiry (capped by the absolute one), at most every 15 s; peek does not slide', async () => {
    const { service, prisma } = setup({
      session: { idleExpiresAt: new Date(T0 + 60_000) },
    });
    const s = await service.authenticate('t'.repeat(43), ctx);
    expect(s.idleExpiresAt).toEqual(new Date(T0 + 15 * 60_000));
    expect(prisma.adminSession.updateMany).toHaveBeenCalledTimes(1);

    const fresh = setup({
      session: { idleExpiresAt: new Date(T0 + 15 * 60_000 - 5_000) },
    });
    await fresh.service.authenticate('t'.repeat(43), ctx);
    expect(fresh.prisma.adminSession.updateMany).not.toHaveBeenCalled();

    const peek = setup({ session: { idleExpiresAt: new Date(T0 + 60_000) } });
    await peek.service.authenticate('t'.repeat(43), ctx, { slide: false });
    expect(peek.prisma.adminSession.updateMany).not.toHaveBeenCalled();

    const nearEnd = setup({
      session: {
        idleExpiresAt: new Date(T0 + 60_000),
        absoluteExpiresAt: new Date(T0 + 120_000),
      },
    });
    const capped = await nearEnd.service.authenticate('t'.repeat(43), ctx);
    expect(capped.idleExpiresAt).toEqual(new Date(T0 + 120_000));
  });

  it('re-auth: none / older than 5 min -> 403 REAUTH_REQUIRED; fresh -> ok', () => {
    const { service } = setup();
    expect(() =>
      service.assertFreshReauth({ reauthenticatedAt: null }),
    ).toThrow(expect.objectContaining({ code: ErrorCode.REAUTH_REQUIRED }));
    expect(() =>
      service.assertFreshReauth({ reauthenticatedAt: new Date(T0 - 301_000) }),
    ).toThrow(expect.objectContaining({ code: ErrorCode.REAUTH_REQUIRED }));
    expect(() =>
      service.assertFreshReauth({ reauthenticatedAt: new Date(T0 - 299_000) }),
    ).not.toThrow();
    expect(
      service.reauthUntil({ reauthenticatedAt: new Date(T0 - 100_000) }),
    ).toEqual(new Date(T0 + 200_000));
  });

  it('revoke: logout vs admin revoke audit; unknown id 404; second revoke is a no-op', async () => {
    const { service, prisma, audit } = setup();
    await expect(
      service.revoke('sess-1', 'logout', { userId: 'admin-1', ctx }),
    ).resolves.toBe(true);
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventType: AuditEvent.ADMIN_LOGOUT }),
    );
    await service.revoke('sess-1', 'admin_revoked', { userId: 'admin-2', ctx });
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ADMIN_SESSION_REVOKED,
        actorId: 'admin-2',
      }),
    );
    prisma.adminSession.updateMany.mockResolvedValueOnce({ count: 0 });
    audit.record.mockClear();
    await expect(service.revoke('sess-1', 'logout', null)).resolves.toBe(false);
    expect(audit.record).not.toHaveBeenCalled();
    prisma.adminSession.findUnique.mockResolvedValueOnce(null);
    await expect(service.revoke('nope', 'logout', null)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('revokeAllForUser keeps the caller session when asked', async () => {
    const { service, prisma } = setup();
    await service.revokeAllForUser('admin-1', 'admin_force_signout', 'sess-1');
    expect(prisma.adminSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'admin-1', revokedAt: null, id: { not: 'sess-1' } },
      data: { revokedAt: new Date(T0), revokeReason: 'admin_force_signout' },
    });
  });

  it('view: no token / hash; device name + browser summary; active flag', async () => {
    const { service } = setup();
    const [view] = await service.list();
    expect(view).toMatchObject({
      id: 'sess-1',
      approvedByDevice: { id: 'dev-1', name: 'Pixel 9' },
      browser: 'Chrome on Windows',
      active: true,
    });
    expect(JSON.stringify(view)).not.toMatch(/sessionHash|"h"/);
  });
});
