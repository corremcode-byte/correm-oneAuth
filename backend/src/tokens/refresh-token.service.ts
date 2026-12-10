import { Injectable, Optional } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { uuidv7 } from '../common/uuid.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RiskService } from '../risk/risk.service.js';
import { AccessTokenService } from './access-token.service.js';

type Db = PrismaService | Prisma.TransactionClient;

export interface TokenPair {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

/** Scope of tokens issued to the mobile app. */
export const APP_SCOPE = 'app';

const DAY_MS = 86_400_000;
/** Raw refresh tokens are 32 random bytes in base64url (43 chars). */
const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Refresh tokens (doc 7.4 / 9.3): opaque 256-bit, only the SHA-256 is stored,
 * bound to one device, rotated on every use, reuse detection with a grace
 * window, idle 30 d / absolute 180 d (policy).
 */
@Injectable()
export class RefreshTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accessTokens: AccessTokenService,
    private readonly policies: PoliciesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    /** Phase 7: impossible travel + reuse alert (optional for unit tests). */
    @Optional() private readonly risk?: RiskService,
  ) {}

  /** Starts a new token family for a freshly registered / signed-in device. */
  async issueForNewSession(
    db: Db,
    input: { userId: string; deviceId: string },
  ): Promise<{ refreshToken: string; expiresAt: Date }> {
    const { sessionPolicy } = await this.policies.get();
    const now = Date.now();
    const absolute = new Date(now + sessionPolicy.refreshAbsoluteDays * DAY_MS);
    const expiresAt = new Date(
      Math.min(
        now + sessionPolicy.refreshIdleDays * DAY_MS,
        absolute.getTime(),
      ),
    );
    const refreshToken = randomToken(32);
    await db.refreshToken.create({
      data: {
        tokenHash: sha256(refreshToken),
        familyId: uuidv7(now),
        userId: input.userId,
        deviceId: input.deviceId,
        expiresAt,
        absoluteExpiresAt: absolute,
      },
    });
    return { refreshToken, expiresAt };
  }

  /** Access + refresh pair for a new session on a device. */
  async createSession(
    db: Db,
    input: { userId: string; deviceId: string },
  ): Promise<TokenPair> {
    const refresh = await this.issueForNewSession(db, input);
    const access = await this.accessTokens.sign({ ...input, scope: APP_SCOPE });
    return {
      tokenType: 'Bearer',
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken: refresh.refreshToken,
      refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
    };
  }

  /**
   * Rotation, following the doc 9.3 flowchart. The device signature has
   * already been verified by DeviceSignatureGuard (`deviceId` comes from it).
   * Every failure answers the same generic INVALID_GRANT.
   */
  async rotate(
    rawToken: string,
    deviceId: string,
    ctx: RequestContext,
  ): Promise<TokenPair> {
    const fail = async (
      reason: string,
      extra: { userId?: string; familyId?: string } = {},
    ): Promise<never> => {
      await this.audit.record({
        eventType: AuditEvent.TOKEN_REFRESH_FAILED,
        result: 'failure',
        actorType: extra.userId ? 'user' : 'anonymous',
        actorId: extra.userId ?? null,
        deviceId,
        ctx,
        metadata: {
          reason,
          ...(extra.familyId ? { familyId: extra.familyId } : {}),
        },
      });
      throw ApiError.invalidGrant();
    };

    if (!REFRESH_TOKEN_PATTERN.test(rawToken)) return fail('malformed');

    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(rawToken) },
      include: {
        user: { select: { id: true, email: true, status: true } },
        device: { select: { status: true } },
      },
    });
    // "RT1 hash found and bound to this device?"
    if (!row) return fail('not_found');
    if (row.deviceId !== deviceId)
      return fail('device_mismatch', {
        userId: row.userId,
        familyId: row.familyId,
      });

    const { sessionPolicy } = await this.policies.get();
    const now = new Date();

    // "RT1 already used?"
    if (row.usedAt) {
      const ageMs = now.getTime() - row.usedAt.getTime();
      if (ageMs > sessionPolicy.refreshReuseGraceSeconds * 1000) {
        await this.handleReuse(row, ctx);
        throw ApiError.invalidGrant();
      }
      // Inside the grace window: a benign race (e.g. a retried request). The
      // first request already rotated; this one just fails without revoking.
      return fail('concurrent_refresh', {
        userId: row.userId,
        familyId: row.familyId,
      });
    }

    // "Expired, revoked, user disabled?"
    if (row.revokedAt)
      return fail('revoked', { userId: row.userId, familyId: row.familyId });
    if (row.expiresAt <= now || row.absoluteExpiresAt <= now)
      return fail('expired', { userId: row.userId, familyId: row.familyId });
    if (row.user.status !== 'active')
      return fail('user_not_active', {
        userId: row.userId,
        familyId: row.familyId,
      });
    if (row.device.status !== 'active')
      return fail('device_revoked', {
        userId: row.userId,
        familyId: row.familyId,
      });

    // "Transaction: mark RT1 used, insert RT2 same family". The conditional
    // update makes concurrent rotations of the same token race-safe: exactly
    // one request can flip used_at from NULL.
    const newToken = randomToken(32);
    const newExpiresAt = new Date(
      Math.min(
        now.getTime() + sessionPolicy.refreshIdleDays * DAY_MS,
        row.absoluteExpiresAt.getTime(),
      ),
    );
    const claimed = await this.prisma.$transaction(async (tx) => {
      const update = await tx.refreshToken.updateMany({
        where: { id: row.id, usedAt: null, revokedAt: null },
        data: { usedAt: now },
      });
      if (update.count !== 1) return false;
      await tx.refreshToken.create({
        data: {
          tokenHash: sha256(newToken),
          familyId: row.familyId,
          parentId: row.id,
          userId: row.userId,
          deviceId: row.deviceId,
          expiresAt: newExpiresAt,
          absoluteExpiresAt: row.absoluteExpiresAt,
        },
      });
      return true;
    });
    if (!claimed)
      return fail('concurrent_refresh', {
        userId: row.userId,
        familyId: row.familyId,
      });

    const access = await this.accessTokens.sign({
      userId: row.userId,
      deviceId: row.deviceId,
      scope: APP_SCOPE,
    });
    await this.audit.record({
      eventType: AuditEvent.TOKEN_REFRESHED,
      result: 'success',
      actorType: 'user',
      actorId: row.userId,
      deviceId: row.deviceId,
      ctx,
      metadata: { familyId: row.familyId },
    });
    await this.risk?.recordSignIn(row.userId, ctx, 'refresh');
    return {
      tokenType: 'Bearer',
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken: newToken,
      refreshTokenExpiresAt: newExpiresAt.toISOString(),
    };
  }

  /** "Theft suspected: revoke token family, alert user, audit". */
  private async handleReuse(
    row: {
      id: string;
      familyId: string;
      userId: string;
      deviceId: string;
      user: { email: string };
    },
    ctx: RequestContext,
  ): Promise<void> {
    const revoked = await this.revokeFamily(row.familyId, 'reuse_detected');
    await this.audit.record({
      eventType: AuditEvent.TOKEN_REUSE_DETECTED,
      result: 'denied',
      actorType: 'user',
      actorId: row.userId,
      targetType: 'refresh_token_family',
      deviceId: row.deviceId,
      ctx,
      metadata: {
        familyId: row.familyId,
        tokenId: row.id,
        revokedTokens: revoked,
      },
    });
    // Alert once per family (not again for every later replay).
    if (revoked > 0) {
      await this.notifications.sendEmailBestEffort(
        row.user.email,
        'refresh_reuse',
        { at: new Date().toISOString() },
      );
      await this.risk?.recordRefreshReuse(row.userId, ctx, row.familyId);
    }
  }

  async revokeFamily(
    familyId: string,
    reason: string,
    db: Db = this.prisma,
  ): Promise<number> {
    const result = await db.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return result.count;
  }

  async revokeForDevice(
    deviceId: string,
    reason: string,
    db: Db = this.prisma,
  ): Promise<number> {
    const result = await db.refreshToken.updateMany({
      where: { deviceId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return result.count;
  }

  /** Revoke every refresh token of a user (optionally keeping one device). */
  async revokeForUser(
    userId: string,
    reason: string,
    exceptDeviceId?: string,
    db: Db = this.prisma,
  ): Promise<number> {
    const result = await db.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptDeviceId ? { deviceId: { not: exceptDeviceId } } : {}),
      },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return result.count;
  }
}
