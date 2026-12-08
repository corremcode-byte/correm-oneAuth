import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { AdminUsersService } from './admin-users.service.js';
import type { UserStatusAction } from './admin.schemas.js';

const T0 = new Date('2026-12-07T10:00:00.000Z');
const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'vitest',
};
const admin: AuthContext = {
  userId: 'admin-1',
  deviceId: 'admin-device',
  email: 'root@correm.com',
  role: 'superadmin',
  scope: '',
  tokenId: 'jti',
};
const TOKEN = 'I'.repeat(43);

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'bob@example.com',
    name: 'Bob',
    role: 'user',
    status: 'active',
    emailVerifiedAt: null as Date | null,
    lastLoginAt: null as Date | null,
    lockedUntil: null as Date | null,
    failedLoginCount: 0,
    createdAt: T0,
    _count: { devices: 0 },
    ...overrides,
  };
}

function makeService(configOverrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    APP_LINK_BASE_URL: 'https://app.example.com',
    PUBLIC_BASE_URL: 'https://api.example.com',
    INVITE_TTL_HOURS: 72,
    ...configOverrides,
  };
  const tx = {
    user: {
      create: vi.fn().mockResolvedValue(userRow({ status: 'invited' })),
      update: vi.fn().mockResolvedValue({}),
    },
    device: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
  };
  const prisma = {
    user: {
      findUnique: vi.fn().mockResolvedValue(null),
      findUniqueOrThrow: vi.fn().mockResolvedValue(userRow()),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
    },
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  const actionTokens = { issue: vi.fn().mockResolvedValue(TOKEN) };
  const refreshTokens = { revokeForUser: vi.fn().mockResolvedValue(5) };
  const notifications = { sendEmail: vi.fn().mockResolvedValue(undefined) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const config = { get: (k: string) => values[k] };
  const service = new AdminUsersService(
    prisma as never,
    actionTokens as never,
    refreshTokens as never,
    notifications as never,
    audit as never,
    config as never,
  );
  return {
    service,
    prisma,
    tx,
    actionTokens,
    refreshTokens,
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

describe('AdminUsersService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('invite', () => {
    const input = {
      email: 'bob@example.com',
      name: 'Bob',
      role: 'user' as const,
    };

    it('new email -> invited user + invite token + email with the link in the fragment + audit', async () => {
      const s = makeService();
      s.prisma.user.findUniqueOrThrow.mockResolvedValue(
        userRow({ status: 'invited' }),
      );
      const result = await s.service.invite(admin, input, ctx);

      expect(s.tx.user.create).toHaveBeenCalledWith({
        data: {
          email: 'bob@example.com',
          name: 'Bob',
          role: 'user',
          status: 'invited',
        },
      });
      expect(s.actionTokens.issue).toHaveBeenCalledWith(
        'invite',
        'user-1',
        72 * 3_600_000,
        'admin-1',
        s.tx,
      );
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'bob@example.com',
        'invite',
        {
          inviteUrl: `https://app.example.com/invite#token=${TOKEN}`,
          expiresInHours: 72,
        },
      );
      expect(s.audit.record).toHaveBeenCalledWith({
        eventType: AuditEvent.ADMIN_USER_INVITED,
        result: 'success',
        actorType: 'admin',
        actorId: 'admin-1',
        targetType: 'user',
        targetId: 'user-1',
        deviceId: 'admin-device',
        ctx,
        metadata: { role: 'user', resent: false },
      });
      expect(result).toEqual({
        user: {
          id: 'user-1',
          email: 'bob@example.com',
          name: 'Bob',
          role: 'user',
          status: 'invited',
          emailVerifiedAt: null,
          lastLoginAt: null,
          lockedUntil: null,
          failedLoginCount: 0,
          activeDevices: 0,
          createdAt: T0.toISOString(),
        },
        inviteExpiresAt: new Date(T0.getTime() + 72 * 3_600_000).toISOString(),
      });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    });

    it('name omitted -> null; superadmin role passed through', async () => {
      const s = makeService();
      await s.service.invite(
        admin,
        { email: 'root2@correm.com', role: 'superadmin' },
        ctx,
      );
      expect(s.tx.user.create).toHaveBeenCalledWith({
        data: {
          email: 'root2@correm.com',
          name: null,
          role: 'superadmin',
          status: 'invited',
        },
      });
    });

    it('uses PUBLIC_BASE_URL when APP_LINK_BASE_URL is not set', async () => {
      const s = makeService({ APP_LINK_BASE_URL: undefined });
      await s.service.invite(admin, input, ctx);
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'bob@example.com',
        'invite',
        expect.objectContaining({
          inviteUrl: `https://api.example.com/invite#token=${TOKEN}`,
        }),
      );
    });

    it.each(['', '   '])(
      'uses PUBLIC_BASE_URL when APP_LINK_BASE_URL is blank (%j)',
      async (blank) => {
        const s = makeService({ APP_LINK_BASE_URL: blank });
        await s.service.invite(admin, input, ctx);
        expect(s.notifications.sendEmail).toHaveBeenCalledWith(
          'bob@example.com',
          'invite',
          expect.objectContaining({
            inviteUrl: `https://api.example.com/invite#token=${TOKEN}`,
          }),
        );
      },
    );

    it.each(['active', 'disabled', 'locked', 'deleted'])(
      'existing %s user -> 409 USER_EXISTS, nothing sent',
      async (status) => {
        const s = makeService();
        s.prisma.user.findUnique.mockResolvedValue(userRow({ status }));
        const error = await caught(s.service.invite(admin, input, ctx));
        expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
        expect(error.code).toBe(ErrorCode.USER_EXISTS);
        expect(s.prisma.$transaction).not.toHaveBeenCalled();
        expect(s.notifications.sendEmail).not.toHaveBeenCalled();
        expect(s.audit.record).not.toHaveBeenCalled();
      },
    );

    it('still-invited user -> re-invite reuses the row (new token, resent: true)', async () => {
      const s = makeService();
      const existing = userRow({
        id: 'user-7',
        status: 'invited',
        role: 'superadmin',
      });
      s.prisma.user.findUnique.mockResolvedValue(existing);
      await s.service.invite(admin, input, ctx);
      expect(s.tx.user.create).not.toHaveBeenCalled();
      expect(s.actionTokens.issue).toHaveBeenCalledWith(
        'invite',
        'user-7',
        expect.any(Number),
        'admin-1',
        s.tx,
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          targetId: 'user-7',
          metadata: { role: 'superadmin', resent: true },
        }),
      );
    });

    it('email failure propagates after the user + token were committed (retry re-invites)', async () => {
      const s = makeService();
      s.notifications.sendEmail.mockRejectedValue(
        ApiError.serviceUnavailable(),
      );
      expect((await caught(s.service.invite(admin, input, ctx))).code).toBe(
        ErrorCode.SERVICE_UNAVAILABLE,
      );
      expect(s.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('no filters -> empty where, ordered by id desc, limit + 1 rows fetched', async () => {
      const s = makeService();
      expect(await s.service.list({ limit: 20 })).toEqual({
        items: [],
        nextCursor: null,
      });
      expect(s.prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {},
          orderBy: { id: 'desc' },
          take: 21,
        }),
      );
    });

    it('builds the where clause from status, role, q (lower-cased) and cursor', async () => {
      const s = makeService();
      await s.service.list({
        status: 'locked',
        role: 'superadmin',
        q: 'BoB@Example',
        cursor: '0190a8e4-5b7c-7d3e-8f2a-1b2c3d4e5f60',
        limit: 5,
      });
      expect(s.prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'locked',
            role: 'superadmin',
            email: { contains: 'bob@example' },
            id: { lt: '0190a8e4-5b7c-7d3e-8f2a-1b2c3d4e5f60' },
          },
          take: 6,
        }),
      );
    });

    it('more rows than the limit -> page of `limit` items and nextCursor = last item id', async () => {
      const s = makeService();
      s.prisma.user.findMany.mockResolvedValue([
        userRow({ id: 'c' }),
        userRow({ id: 'b' }),
        userRow({ id: 'a' }),
      ]);
      const result = await s.service.list({ limit: 2 });
      expect(result.items.map((u) => u.id)).toEqual(['c', 'b']);
      expect(result.nextCursor).toBe('b');
    });

    it('exactly `limit` rows -> no nextCursor', async () => {
      const s = makeService();
      s.prisma.user.findMany.mockResolvedValue([
        userRow({ id: 'b' }),
        userRow({ id: 'a' }),
      ]);
      expect((await s.service.list({ limit: 2 })).nextCursor).toBeNull();
    });

    it('maps rows to the admin view (ISO dates, active device count)', async () => {
      const s = makeService();
      const locked = new Date(T0.getTime() + 60_000);
      s.prisma.user.findMany.mockResolvedValue([
        userRow({
          emailVerifiedAt: T0,
          lastLoginAt: T0,
          lockedUntil: locked,
          failedLoginCount: 5,
          _count: { devices: 2 },
        }),
      ]);
      const [item] = (await s.service.list({ limit: 20 })).items;
      expect(item).toMatchObject({
        emailVerifiedAt: T0.toISOString(),
        lastLoginAt: T0.toISOString(),
        lockedUntil: locked.toISOString(),
        failedLoginCount: 5,
        activeDevices: 2,
      });
      expect(item).not.toHaveProperty('passwordHash');
      expect(item).not.toHaveProperty('_count');
    });
  });

  describe('changeStatus', () => {
    it.each<UserStatusAction>(['disable', 'enable', 'unlock'])(
      'own account (%s) -> 400 CANNOT_MODIFY_SELF, no lookup',
      async (action) => {
        const s = makeService();
        const error = await caught(
          s.service.changeStatus(admin, 'admin-1', action, ctx),
        );
        expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
        expect(error.code).toBe(ErrorCode.CANNOT_MODIFY_SELF);
        expect(s.prisma.user.findUnique).not.toHaveBeenCalled();
      },
    );

    it('unknown user -> 404 NOT_FOUND', async () => {
      const s = makeService();
      const error = await caught(
        s.service.changeStatus(admin, 'missing', 'disable', ctx),
      );
      expect(error.getStatus()).toBe(HttpStatus.NOT_FOUND);
      expect(error.code).toBe(ErrorCode.NOT_FOUND);
    });

    it('disable -> status, devices and refresh tokens revoked in ONE transaction, audited', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(userRow({ status: 'active' }));
      s.prisma.user.findUniqueOrThrow.mockResolvedValue(
        userRow({ status: 'disabled' }),
      );
      const view = await s.service.changeStatus(
        admin,
        'user-1',
        'disable',
        ctx,
      );

      expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(s.tx.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { status: 'disabled' },
      });
      expect(s.tx.device.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', status: 'active' },
        data: {
          status: 'revoked',
          revokedAt: T0,
          revokeReason: 'user_disabled',
          pushToken: null,
          pushProvider: null,
        },
      });
      expect(s.refreshTokens.revokeForUser).toHaveBeenCalledWith(
        'user-1',
        'user_disabled',
        undefined,
        s.tx,
      );
      expect(s.prisma.user.update).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith({
        eventType: AuditEvent.ADMIN_USER_DISABLED,
        result: 'success',
        actorType: 'admin',
        actorId: 'admin-1',
        targetType: 'user',
        targetId: 'user-1',
        deviceId: 'admin-device',
        ctx,
        metadata: {
          previousStatus: 'active',
          revokedDevices: 2,
          revokedTokens: 5,
        },
      });
      expect(view.status).toBe('disabled');
    });

    it('disable an invited or locked user is allowed', async () => {
      for (const status of ['invited', 'locked']) {
        const s = makeService();
        s.prisma.user.findUnique.mockResolvedValue(userRow({ status }));
        await expect(
          s.service.changeStatus(admin, 'user-1', 'disable', ctx),
        ).resolves.toBeDefined();
      }
    });

    it('transaction failure -> error propagates, nothing audited', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(userRow({ status: 'active' }));
      s.refreshTokens.revokeForUser.mockRejectedValue(new Error('db down'));
      await expect(
        s.service.changeStatus(admin, 'user-1', 'disable', ctx),
      ).rejects.toThrow('db down');
      expect(s.audit.record).not.toHaveBeenCalled();
    });

    it.each([
      ['disable', 'disabled'],
      ['disable', 'deleted'],
      ['enable', 'active'],
      ['enable', 'invited'],
      ['enable', 'locked'],
      ['enable', 'deleted'],
      ['unlock', 'disabled'],
      ['unlock', 'deleted'],
    ] as [UserStatusAction, string][])(
      '%s a %s user -> 409 INVALID_STATE_TRANSITION, nothing written',
      async (action, status) => {
        const s = makeService();
        s.prisma.user.findUnique.mockResolvedValue(userRow({ status }));
        const error = await caught(
          s.service.changeStatus(admin, 'user-1', action, ctx),
        );
        expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
        expect(error.code).toBe(ErrorCode.INVALID_STATE_TRANSITION);
        expect(error.message).toContain(status);
        expect(s.prisma.$transaction).not.toHaveBeenCalled();
        expect(s.prisma.user.update).not.toHaveBeenCalled();
        expect(s.audit.record).not.toHaveBeenCalled();
      },
    );

    it('double-click disable: the second request is rejected', async () => {
      const s = makeService();
      s.prisma.user.findUnique
        .mockResolvedValueOnce(userRow({ status: 'active' }))
        .mockResolvedValueOnce(userRow({ status: 'disabled' }));
      await s.service.changeStatus(admin, 'user-1', 'disable', ctx);
      expect(
        (await caught(s.service.changeStatus(admin, 'user-1', 'disable', ctx)))
          .code,
      ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
      expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('enable a disabled user -> active with counters reset', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(
        userRow({ status: 'disabled', failedLoginCount: 7 }),
      );
      await s.service.changeStatus(admin, 'user-1', 'enable', ctx);
      expect(s.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { status: 'active', failedLoginCount: 0, lockedUntil: null },
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_USER_ENABLED,
          actorType: 'admin',
          actorId: 'admin-1',
          metadata: { previousStatus: 'disabled' },
        }),
      );
    });

    it('unlock a locked user -> counters cleared and status back to active', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(
        userRow({
          status: 'locked',
          failedLoginCount: 9,
          lockedUntil: new Date(T0.getTime() + 1),
        }),
      );
      await s.service.changeStatus(admin, 'user-1', 'unlock', ctx);
      expect(s.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { failedLoginCount: 0, lockedUntil: null, status: 'active' },
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.ADMIN_USER_UNLOCKED,
          metadata: { previousStatus: 'locked' },
        }),
      );
    });

    it('unlock an active (delayed) user -> counters cleared, status unchanged', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(
        userRow({
          status: 'active',
          failedLoginCount: 5,
          lockedUntil: new Date(T0.getTime() + 60_000),
        }),
      );
      await s.service.changeStatus(admin, 'user-1', 'unlock', ctx);
      expect(s.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    });

    it('returns the fresh admin view of the user', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(
        userRow({ status: 'disabled' }),
      );
      s.prisma.user.findUniqueOrThrow.mockResolvedValue(
        userRow({ status: 'active', _count: { devices: 1 } }),
      );
      const view = await s.service.changeStatus(admin, 'user-1', 'enable', ctx);
      expect(view).toMatchObject({
        id: 'user-1',
        status: 'active',
        activeDevices: 1,
        createdAt: T0.toISOString(),
      });
      expect(s.prisma.user.findUniqueOrThrow).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'user-1' } }),
      );
    });
  });
});
