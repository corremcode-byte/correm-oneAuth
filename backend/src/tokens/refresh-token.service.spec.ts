import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { PoliciesService } from '../policies/policies.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AccessTokenService } from './access-token.service.js';
import { APP_SCOPE, RefreshTokenService } from './refresh-token.service.js';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-12-07T12:00:00.000Z');
const CTX: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'OneAuthApp/1.0',
};

interface RowOverrides {
  id?: string;
  familyId?: string;
  userId?: string;
  deviceId?: string;
  usedAt?: Date | null;
  revokedAt?: Date | null;
  expiresAt?: Date;
  absoluteExpiresAt?: Date;
  userStatus?: string;
  deviceStatus?: string;
}

function makeRow(raw: string, o: RowOverrides = {}) {
  return {
    id: o.id ?? 'rt-1',
    tokenHash: sha256(raw),
    familyId: o.familyId ?? 'fam-1',
    parentId: null,
    userId: o.userId ?? 'user-1',
    deviceId: o.deviceId ?? 'dev-1',
    usedAt: o.usedAt ?? null,
    revokedAt: o.revokedAt ?? null,
    revokeReason: null,
    expiresAt: o.expiresAt ?? new Date(NOW.getTime() + 10 * DAY_MS),
    absoluteExpiresAt:
      o.absoluteExpiresAt ?? new Date(NOW.getTime() + 100 * DAY_MS),
    user: {
      id: o.userId ?? 'user-1',
      email: 'user@example.com',
      status: o.userStatus ?? 'active',
    },
    device: { status: o.deviceStatus ?? 'active' },
  };
}

function setup(
  policy: Partial<{
    refreshIdleDays: number;
    refreshAbsoluteDays: number;
    refreshReuseGraceSeconds: number;
  }> = {},
) {
  const tx = {
    refreshToken: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    refreshToken: {
      create: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  const accessTokens = {
    sign: vi
      .fn()
      .mockResolvedValue({
        token: 'access.jwt.token',
        expiresIn: 600,
        jti: 'jti-1',
      }),
  };
  const policies = {
    get: vi.fn().mockResolvedValue({
      sessionPolicy: {
        refreshIdleDays: 30,
        refreshAbsoluteDays: 180,
        refreshReuseGraceSeconds: 10,
        ...policy,
      },
    }),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  // Phase 7: risk / abuse rules
  const risk = {
    recordSignIn: vi.fn().mockResolvedValue(undefined),
    recordRefreshReuse: vi.fn().mockResolvedValue(undefined),
  };
  const service = new RefreshTokenService(
    prisma as unknown as PrismaService,
    accessTokens as unknown as AccessTokenService,
    policies as unknown as PoliciesService,
    audit as unknown as AuditService,
    notifications as unknown as NotificationsService,
    risk as never,
  );
  return {
    service,
    prisma,
    tx,
    accessTokens,
    policies,
    audit,
    notifications,
    risk,
  };
}

type Ctx = ReturnType<typeof setup>;

async function expectInvalidGrant(promise: Promise<unknown>): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('expected rejection');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(ErrorCode.INVALID_GRANT);
  expect((error as ApiError).getStatus()).toBe(HttpStatus.UNAUTHORIZED);
  expect((error as ApiError).message).toBe(
    'The refresh token is invalid or expired. Sign in again.',
  );
}

function expectFailureAudit(
  c: Ctx,
  reason: string,
  extra: Record<string, unknown> = {},
): void {
  expect(c.audit.record).toHaveBeenCalledWith(
    expect.objectContaining({
      eventType: AuditEvent.TOKEN_REFRESH_FAILED,
      result: 'failure',
      deviceId: 'dev-1',
      ctx: CTX,
      metadata: { reason, ...extra },
    }),
  );
}

function expectNoRotation(c: Ctx): void {
  expect(c.prisma.$transaction).not.toHaveBeenCalled();
  expect(c.tx.refreshToken.create).not.toHaveBeenCalled();
  expect(c.accessTokens.sign).not.toHaveBeenCalled();
}

describe('RefreshTokenService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('issueForNewSession', () => {
    it('returns a 43-char base64url token and stores only its SHA-256 hash', async () => {
      const c = setup();
      const { refreshToken, expiresAt } = await c.service.issueForNewSession(
        c.prisma as never,
        {
          userId: 'user-1',
          deviceId: 'dev-1',
        },
      );

      expect(refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(c.prisma.refreshToken.create).toHaveBeenCalledTimes(1);
      const args = c.prisma.refreshToken.create.mock.calls[0]?.[0] as {
        data: Record<string, unknown>;
      };
      expect(args.data).toMatchObject({
        tokenHash: sha256(refreshToken),
        userId: 'user-1',
        deviceId: 'dev-1',
        expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
        absoluteExpiresAt: new Date(NOW.getTime() + 180 * DAY_MS),
      });
      expect(args.data.familyId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(
        JSON.stringify(c.prisma.refreshToken.create.mock.calls),
      ).not.toContain(refreshToken);
      expect(expiresAt).toEqual(new Date(NOW.getTime() + 30 * DAY_MS));
    });

    it('caps the idle expiry at the absolute expiry', async () => {
      const c = setup({ refreshIdleDays: 90, refreshAbsoluteDays: 60 });
      const { expiresAt } = await c.service.issueForNewSession(
        c.prisma as never,
        { userId: 'u', deviceId: 'd' },
      );
      expect(expiresAt).toEqual(new Date(NOW.getTime() + 60 * DAY_MS));
    });

    it('writes through the given transaction client, not the root client', async () => {
      const c = setup();
      const txClient = {
        refreshToken: { create: vi.fn().mockResolvedValue({}) },
      };
      await c.service.issueForNewSession(txClient as never, {
        userId: 'u',
        deviceId: 'd',
      });
      expect(txClient.refreshToken.create).toHaveBeenCalledTimes(1);
      expect(c.prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('starts a new family and a different token for every session', async () => {
      const c = setup();
      const a = await c.service.issueForNewSession(c.prisma as never, {
        userId: 'u',
        deviceId: 'd',
      });
      const b = await c.service.issueForNewSession(c.prisma as never, {
        userId: 'u',
        deviceId: 'd',
      });
      expect(a.refreshToken).not.toBe(b.refreshToken);
      const [first, second] = c.prisma.refreshToken.create.mock.calls.map(
        (call) => (call[0] as { data: { familyId: string } }).data.familyId,
      );
      expect(first).not.toBe(second);
    });
  });

  describe('createSession', () => {
    it('returns a Bearer pair with an app-scoped access token', async () => {
      const c = setup();
      const pair = await c.service.createSession(c.prisma as never, {
        userId: 'user-1',
        deviceId: 'dev-1',
      });
      expect(c.accessTokens.sign).toHaveBeenCalledWith({
        userId: 'user-1',
        deviceId: 'dev-1',
        scope: APP_SCOPE,
      });
      expect(pair).toEqual({
        tokenType: 'Bearer',
        accessToken: 'access.jwt.token',
        expiresIn: 600,
        refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        refreshTokenExpiresAt: new Date(
          NOW.getTime() + 30 * DAY_MS,
        ).toISOString(),
      });
    });
  });

  describe('rotate (doc 9.3)', () => {
    it('happy path: marks RT1 used (conditionally) and inserts RT2 in the same family', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(makeRow(raw));

      const pair = await c.service.rotate(raw, 'dev-1', CTX);
      // Phase 7: a refresh is a sign-in for the impossible-travel rule.
      expect(c.risk.recordSignIn).toHaveBeenCalledWith('user-1', CTX, 'refresh');

      expect(c.prisma.refreshToken.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tokenHash: sha256(raw) } }),
      );
      expect(c.tx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { id: 'rt-1', usedAt: null, revokedAt: null },
        data: { usedAt: NOW },
      });
      const newExpiry = new Date(NOW.getTime() + 30 * DAY_MS);
      expect(c.tx.refreshToken.create).toHaveBeenCalledWith({
        data: {
          tokenHash: sha256(pair.refreshToken),
          familyId: 'fam-1',
          parentId: 'rt-1',
          userId: 'user-1',
          deviceId: 'dev-1',
          expiresAt: newExpiry,
          absoluteExpiresAt: new Date(NOW.getTime() + 100 * DAY_MS),
        },
      });
      expect(pair).toEqual({
        tokenType: 'Bearer',
        accessToken: 'access.jwt.token',
        expiresIn: 600,
        refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        refreshTokenExpiresAt: newExpiry.toISOString(),
      });
      expect(pair.refreshToken).not.toBe(raw);
      // Neither the old nor the new raw token is ever written to the DB.
      const writes = JSON.stringify([
        c.tx.refreshToken.create.mock.calls,
        c.tx.refreshToken.updateMany.mock.calls,
      ]);
      expect(writes).not.toContain(pair.refreshToken);
      expect(writes).not.toContain(raw);

      expect(c.accessTokens.sign).toHaveBeenCalledWith({
        userId: 'user-1',
        deviceId: 'dev-1',
        scope: APP_SCOPE,
      });
      expect(c.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.TOKEN_REFRESHED,
          result: 'success',
          actorId: 'user-1',
          metadata: { familyId: 'fam-1' },
        }),
      );
      // No secrets in the audit trail.
      const audits = JSON.stringify(c.audit.record.mock.calls);
      expect(audits).not.toContain(raw);
      expect(audits).not.toContain(pair.refreshToken);
      expect(audits).not.toContain('access.jwt.token');
    });

    it('caps the new idle expiry at the family absolute expiry', async () => {
      const c = setup();
      const raw = randomToken(32);
      const absolute = new Date(NOW.getTime() + 5 * DAY_MS);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, { absoluteExpiresAt: absolute }),
      );
      const pair = await c.service.rotate(raw, 'dev-1', CTX);
      expect(pair.refreshTokenExpiresAt).toBe(absolute.toISOString());
      expect(c.tx.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          expiresAt: absolute,
          absoluteExpiresAt: absolute,
        }),
      });
    });

    it.each([
      ['empty', ''],
      ['too short', 'abc'],
      ['44 chars', 'a'.repeat(44)],
      ['standard base64 chars', `${'a'.repeat(41)}+/`],
      ['padding', `${'a'.repeat(42)}=`],
      ['whitespace', ` ${'a'.repeat(42)}`],
    ])(
      'rejects a malformed token (%s) without touching the DB',
      async (_label, raw) => {
        const c = setup();
        await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
        expect(c.prisma.refreshToken.findUnique).not.toHaveBeenCalled();
        expectFailureAudit(c, 'malformed');
        expect(c.audit.record).toHaveBeenCalledWith(
          expect.objectContaining({ actorType: 'anonymous', actorId: null }),
        );
        expectNoRotation(c);
      },
    );

    it('rejects an unknown token with invalid_grant', async () => {
      const c = setup();
      await expectInvalidGrant(c.service.rotate(randomToken(32), 'dev-1', CTX));
      expectFailureAudit(c, 'not_found');
      expectNoRotation(c);
    });

    it('rejects a token bound to another device without revoking anything', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, { deviceId: 'dev-OTHER' }),
      );
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expectFailureAudit(c, 'device_mismatch', { familyId: 'fam-1' });
      expect(c.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ actorType: 'user', actorId: 'user-1' }),
      );
      expect(c.prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(c.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      expectNoRotation(c);
    });

    it('reuse AFTER the grace window: revokes the whole family, audits TOKEN_REUSE_DETECTED and alerts the user', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, { usedAt: new Date(NOW.getTime() - 10_001) }),
      );
      c.prisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });

      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));

      expect(c.prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { familyId: 'fam-1', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'reuse_detected' },
      });
      expect(c.audit.record).toHaveBeenCalledWith({
        eventType: AuditEvent.TOKEN_REUSE_DETECTED,
        result: 'denied',
        actorType: 'user',
        actorId: 'user-1',
        targetType: 'refresh_token_family',
        deviceId: 'dev-1',
        ctx: CTX,
        metadata: { familyId: 'fam-1', tokenId: 'rt-1', revokedTokens: 3 },
      });
      expect(c.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'user@example.com',
        'refresh_reuse',
        {
          at: NOW.toISOString(),
        },
      );
      // Phase 7: superadmins are alerted too (rate-limited in RiskService).
      expect(c.risk.recordRefreshReuse).toHaveBeenCalledWith(
        'user-1',
        CTX,
        'fam-1',
      );
      expectNoRotation(c);
    });

    it('reuse after grace when the family is already revoked: audits again but does not re-alert', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, {
          usedAt: new Date(NOW.getTime() - DAY_MS),
          revokedAt: new Date(NOW.getTime() - 1000),
        }),
      );
      c.prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expect(c.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: AuditEvent.TOKEN_REUSE_DETECTED }),
      );
      expect(c.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      expect(c.risk.recordRefreshReuse).not.toHaveBeenCalled();
    });

    it.each([
      ['just used', 0],
      ['5 s ago', 5_000],
      ['exactly at the 10 s boundary', 10_000],
    ])(
      'reuse WITHIN the grace window (%s) is a concurrent refresh: rejected without revoking the family',
      async (_l, ageMs) => {
        const c = setup();
        const raw = randomToken(32);
        c.prisma.refreshToken.findUnique.mockResolvedValue(
          makeRow(raw, { usedAt: new Date(NOW.getTime() - ageMs) }),
        );
        await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
        expectFailureAudit(c, 'concurrent_refresh', { familyId: 'fam-1' });
        expect(c.prisma.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(c.audit.record).not.toHaveBeenCalledWith(
          expect.objectContaining({
            eventType: AuditEvent.TOKEN_REUSE_DETECTED,
          }),
        );
        expect(c.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
        expectNoRotation(c);
      },
    );

    it('honours a policy-configured grace window (0 s = any reuse is theft)', async () => {
      const c = setup({ refreshReuseGraceSeconds: 0 });
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, { usedAt: new Date(NOW.getTime() - 1) }),
      );
      c.prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expect(c.prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { familyId: 'fam-1', revokedAt: null },
        }),
      );
    });

    it('rejects a revoked token', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, { revokedAt: new Date(NOW.getTime() - 1) }),
      );
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expectFailureAudit(c, 'revoked', { familyId: 'fam-1' });
      expectNoRotation(c);
    });

    it.each([
      ['idle-expired', { expiresAt: new Date(NOW.getTime() - 1) }],
      ['idle expiry exactly now', { expiresAt: NOW }],
      ['absolute-expired', { absoluteExpiresAt: new Date(NOW.getTime() - 1) }],
      ['absolute expiry exactly now', { absoluteExpiresAt: NOW }],
    ])('rejects an %s token', async (_label, overrides) => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, overrides),
      );
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expectFailureAudit(c, 'expired', { familyId: 'fam-1' });
      expectNoRotation(c);
    });

    it.each(['invited', 'locked', 'disabled', 'deleted'])(
      'rejects when the user is %s',
      async (status) => {
        const c = setup();
        const raw = randomToken(32);
        c.prisma.refreshToken.findUnique.mockResolvedValue(
          makeRow(raw, { userStatus: status }),
        );
        await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
        expectFailureAudit(c, 'user_not_active', { familyId: 'fam-1' });
        expectNoRotation(c);
      },
    );

    it.each(['revoked'])('rejects when the device is %s', async (status) => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(
        makeRow(raw, { deviceStatus: status }),
      );
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expectFailureAudit(c, 'device_revoked', { familyId: 'fam-1' });
      expectNoRotation(c);
    });

    it('race: when the conditional update claims 0 rows, fails and creates no child token', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(makeRow(raw));
      c.tx.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      await expectInvalidGrant(c.service.rotate(raw, 'dev-1', CTX));
      expect(c.tx.refreshToken.create).not.toHaveBeenCalled();
      expect(c.accessTokens.sign).not.toHaveBeenCalled();
      expectFailureAudit(c, 'concurrent_refresh', { familyId: 'fam-1' });
      expect(c.prisma.refreshToken.updateMany).not.toHaveBeenCalled(); // no family revoke
    });

    it('double submit: two parallel rotations of the same token -> exactly one succeeds', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(makeRow(raw));
      c.tx.refreshToken.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      const results = await Promise.allSettled([
        c.service.rotate(raw, 'dev-1', CTX),
        c.service.rotate(raw, 'dev-1', CTX),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(rejected).toHaveLength(1);
      expect((rejected[0]?.reason as ApiError).code).toBe(
        ErrorCode.INVALID_GRANT,
      );
      expect(c.tx.refreshToken.create).toHaveBeenCalledTimes(1);
      expect(c.accessTokens.sign).toHaveBeenCalledTimes(1);
    });

    it('network/DB failure during the transaction propagates and issues no access token', async () => {
      const c = setup();
      const raw = randomToken(32);
      c.prisma.refreshToken.findUnique.mockResolvedValue(makeRow(raw));
      c.prisma.$transaction.mockRejectedValueOnce(new Error('ECONNRESET'));
      await expect(c.service.rotate(raw, 'dev-1', CTX)).rejects.toThrow(
        'ECONNRESET',
      );
      expect(c.accessTokens.sign).not.toHaveBeenCalled();
    });

    it('DB failure on lookup propagates (not masked as invalid_grant)', async () => {
      const c = setup();
      c.prisma.refreshToken.findUnique.mockRejectedValueOnce(
        new Error('db down'),
      );
      await expect(
        c.service.rotate(randomToken(32), 'dev-1', CTX),
      ).rejects.toThrow('db down');
    });

    it('every failure branch returns the same generic error (no oracle for attackers)', async () => {
      const raws = [randomToken(32), randomToken(32), randomToken(32)];
      const cases: Array<ReturnType<typeof makeRow> | null> = [
        null,
        makeRow(raws[1] ?? '', { deviceId: 'dev-x' }),
        makeRow(raws[2] ?? '', { revokedAt: NOW }),
      ];
      const messages = new Set<string>();
      for (const [i, row] of cases.entries()) {
        const c = setup();
        c.prisma.refreshToken.findUnique.mockResolvedValue(row);
        const err = await c.service
          .rotate(raws[i] ?? '', 'dev-1', CTX)
          .catch((e: unknown) => e as ApiError);
        messages.add(
          `${(err as ApiError).code}:${(err as ApiError).message}:${(err as ApiError).getStatus()}`,
        );
      }
      expect(messages.size).toBe(1);
    });
  });

  describe('revocation helpers', () => {
    it('revokeFamily revokes only not-yet-revoked tokens of the family and returns the count', async () => {
      const c = setup();
      c.prisma.refreshToken.updateMany.mockResolvedValue({ count: 4 });
      await expect(c.service.revokeFamily('fam-9', 'logout')).resolves.toBe(4);
      expect(c.prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { familyId: 'fam-9', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'logout' },
      });
    });

    it('revokeForDevice targets the device', async () => {
      const c = setup();
      c.prisma.refreshToken.updateMany.mockResolvedValue({ count: 2 });
      await expect(
        c.service.revokeForDevice('dev-9', 'device_removed'),
      ).resolves.toBe(2);
      expect(c.prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { deviceId: 'dev-9', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'device_removed' },
      });
    });

    it('revokeForUser without exceptDeviceId revokes every device', async () => {
      const c = setup();
      c.prisma.refreshToken.updateMany.mockResolvedValue({ count: 5 });
      await expect(
        c.service.revokeForUser('user-9', 'password_reset'),
      ).resolves.toBe(5);
      expect(c.prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-9', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'password_reset' },
      });
    });

    it('revokeForUser with exceptDeviceId keeps that device', async () => {
      const c = setup();
      await c.service.revokeForUser('user-9', 'sign_out_others', 'dev-keep');
      expect(c.prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-9',
          revokedAt: null,
          deviceId: { not: 'dev-keep' },
        },
        data: { revokedAt: NOW, revokeReason: 'sign_out_others' },
      });
    });

    it('all helpers use the given transaction client when provided', async () => {
      const c = setup();
      const txClient = {
        refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      await c.service.revokeFamily('f', 'r', txClient as never);
      await c.service.revokeForDevice('d', 'r', txClient as never);
      await c.service.revokeForUser('u', 'r', undefined, txClient as never);
      expect(txClient.refreshToken.updateMany).toHaveBeenCalledTimes(3);
      expect(c.prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });
  });
});
