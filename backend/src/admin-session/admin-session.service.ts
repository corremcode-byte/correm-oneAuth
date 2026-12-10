import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { describeUserAgent } from '../challenges/challenge-context.js';
import type { AdminSessionContext } from '../common/auth/auth-context.js';
import {
  deriveKey,
  hmacSha256,
  randomToken,
  safeEqual,
  sha256,
} from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { adminCookieName, adminCookieOptions } from './admin-cookie.js';

export type AdminAuthMethod = 'push' | 'recovery_code';

/** Idle sliding is written at most this often (not on every request). */
const SLIDE_WRITE_MS = 15_000;

const sessionInclude = {
  user: {
    select: { id: true, email: true, name: true, role: true, status: true },
  },
  approvedByDevice: {
    select: { id: true, displayName: true, model: true, platform: true },
  },
} satisfies Prisma.AdminSessionInclude;

type SessionRow = Prisma.AdminSessionGetPayload<{
  include: typeof sessionInclude;
}>;

/** Admin-facing view of a session (never the token or its hash). */
export interface AdminSessionView {
  id: string;
  user: { id: string; email: string; name: string | null };
  authMethod: string;
  approvedByDevice: { id: string; name: string } | null;
  ip: string | null;
  browser: string;
  createdAt: string;
  lastSeenAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  active: boolean;
}

export interface CreatedAdminSession {
  token: string;
  session: AdminSessionContext;
  csrfToken: string;
}

function toContext(row: SessionRow): AdminSessionContext {
  return {
    id: row.id,
    userId: row.userId,
    email: row.user.email,
    name: row.user.name,
    approvedByDeviceId: row.approvedByDeviceId,
    authMethod: row.authMethod,
    createdAt: row.createdAt,
    idleExpiresAt: row.idleExpiresAt,
    absoluteExpiresAt: row.absoluteExpiresAt,
    reauthenticatedAt: row.reauthenticatedAt,
  };
}

/**
 * Server-side web admin sessions (doc 8.2 `admin_sessions`, 9.9). The cookie
 * value is a 256-bit random token; only its SHA-256 is stored. The CSRF token
 * is an HMAC of the session id (COOKIE_SECRETS, rotation-aware), so the
 * console can ask for it again after a page reload.
 */
@Injectable()
export class AdminSessionService {
  readonly cookieSecure: boolean;
  readonly cookieName: string;
  readonly reauthSeconds: number;
  private readonly csrfKeys: Buffer[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PoliciesService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.cookieSecure = config.get('ADMIN_COOKIE_SECURE', { infer: true });
    this.cookieName = adminCookieName(this.cookieSecure);
    this.reauthSeconds = config.get('ADMIN_REAUTH_SECONDS', { infer: true });
    this.csrfKeys = config
      .get('COOKIE_SECRETS', { infer: true })
      .map((secret) =>
        deriveKey(Buffer.from(secret, 'utf8'), 'oneauth-admin-csrf-v1'),
      );
  }

  cookieOptions() {
    return adminCookieOptions(this.cookieSecure);
  }

  private async timeouts(): Promise<{ idleMs: number; absoluteMs: number }> {
    const { sessionPolicy } = await this.policies.get();
    return {
      idleMs: sessionPolicy.adminIdleMinutes * 60_000,
      absoluteMs: sessionPolicy.adminAbsoluteHours * 3_600_000,
    };
  }

  async create(input: {
    userId: string;
    method: AdminAuthMethod;
    deviceId: string | null;
    ctx: RequestContext;
  }): Promise<CreatedAdminSession> {
    const { idleMs, absoluteMs } = await this.timeouts();
    const now = Date.now();
    const token = randomToken(32);
    const row = await this.prisma.adminSession.create({
      data: {
        sessionHash: sha256(token),
        userId: input.userId,
        approvedByDeviceId: input.deviceId,
        authMethod: input.method,
        ip: input.ctx.ip,
        userAgent: input.ctx.userAgent,
        idleExpiresAt: new Date(Math.min(now + idleMs, now + absoluteMs)),
        absoluteExpiresAt: new Date(now + absoluteMs),
        lastSeenAt: new Date(now),
      },
      include: sessionInclude,
    });
    await this.prisma.user.update({
      where: { id: input.userId },
      data: { lastLoginAt: new Date(now) },
    });
    await this.audit.record({
      eventType: AuditEvent.ADMIN_LOGIN_SUCCESS,
      result: 'success',
      actorType: 'admin',
      actorId: input.userId,
      targetType: 'admin_session',
      targetId: row.id,
      deviceId: input.deviceId,
      ctx: input.ctx,
      metadata: { method: input.method },
    });
    return {
      token,
      session: toContext(row),
      csrfToken: this.csrfToken(row.id),
    };
  }

  csrfToken(sessionId: string): string {
    return hmacSha256(this.csrfKeys[0] as Buffer, `csrf:${sessionId}`);
  }

  verifyCsrf(sessionId: string, token: unknown): boolean {
    if (typeof token !== 'string' || token.length === 0 || token.length > 128)
      return false;
    return this.csrfKeys.some((key) =>
      safeEqual(hmacSha256(key, `csrf:${sessionId}`), token),
    );
  }

  static sessionEnded(): ApiError {
    return new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.ADMIN_SESSION_EXPIRED,
      'Your admin session has ended. Sign in again.',
    );
  }

  /**
   * Resolves the cookie token to a live session (and slides the idle expiry
   * unless `slide` is false). Ended sessions are revoked on first sight.
   */
  async authenticate(
    token: string | null,
    ctx: RequestContext,
    options: { slide?: boolean } = {},
  ): Promise<AdminSessionContext> {
    if (!token) throw ApiError.unauthenticated('Sign in to the admin console.');
    const row = await this.prisma.adminSession.findUnique({
      where: { sessionHash: sha256(token) },
      include: sessionInclude,
    });
    if (!row || row.revokedAt) throw AdminSessionService.sessionEnded();

    const now = Date.now();
    if (
      now >= row.idleExpiresAt.getTime() ||
      now >= row.absoluteExpiresAt.getTime()
    ) {
      const reason =
        now >= row.absoluteExpiresAt.getTime()
          ? 'absolute_timeout'
          : 'idle_timeout';
      if (await this.markRevoked(row.id, reason)) {
        await this.audit.record({
          eventType: AuditEvent.ADMIN_SESSION_EXPIRED,
          result: 'success',
          actorType: 'system',
          targetType: 'admin_session',
          targetId: row.id,
          ctx,
          metadata: { reason, userId: row.userId },
        });
      }
      throw AdminSessionService.sessionEnded();
    }
    if (row.user.role !== 'superadmin' || row.user.status !== 'active') {
      await this.markRevoked(row.id, 'user_not_allowed');
      throw AdminSessionService.sessionEnded();
    }

    if (options.slide !== false) {
      const { idleMs } = await this.timeouts();
      const next = Math.min(now + idleMs, row.absoluteExpiresAt.getTime());
      if (next - row.idleExpiresAt.getTime() >= SLIDE_WRITE_MS) {
        await this.prisma.adminSession.updateMany({
          where: { id: row.id, revokedAt: null },
          data: { idleExpiresAt: new Date(next), lastSeenAt: new Date(now) },
        });
        row.idleExpiresAt = new Date(next);
      }
    }
    return toContext(row);
  }

  private async markRevoked(id: string, reason: string): Promise<boolean> {
    const result = await this.prisma.adminSession.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return result.count === 1;
  }

  /** Revokes one session (admin action or logout). True when it was active. */
  async revoke(
    id: string,
    reason: string,
    actor: { userId: string; ctx: RequestContext } | null,
  ): Promise<boolean> {
    const row = await this.prisma.adminSession.findUnique({ where: { id } });
    if (!row) throw ApiError.notFound('Session not found.');
    const changed = await this.markRevoked(id, reason);
    if (changed) {
      await this.audit.record({
        eventType:
          reason === 'logout'
            ? AuditEvent.ADMIN_LOGOUT
            : AuditEvent.ADMIN_SESSION_REVOKED,
        result: 'success',
        actorType: actor ? 'admin' : 'system',
        actorId: actor?.userId ?? null,
        targetType: 'admin_session',
        targetId: id,
        ctx: actor?.ctx ?? null,
        metadata: { reason, userId: row.userId },
      });
    }
    return changed;
  }

  /** Revokes every active session of a user (disable, force sign-out). */
  async revokeAllForUser(
    userId: string,
    reason: string,
    exceptId?: string,
  ): Promise<number> {
    const result = await this.prisma.adminSession.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return result.count;
  }

  async list(
    query: { userId?: string; includeEnded?: boolean; limit?: number } = {},
  ): Promise<AdminSessionView[]> {
    const now = new Date();
    const rows = await this.prisma.adminSession.findMany({
      where: {
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.includeEnded
          ? {}
          : {
              revokedAt: null,
              idleExpiresAt: { gt: now },
              absoluteExpiresAt: { gt: now },
            }),
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 100,
      include: sessionInclude,
    });
    return rows.map((row) => this.view(row, now.getTime()));
  }

  view(row: SessionRow, now = Date.now()): AdminSessionView {
    const device = row.approvedByDevice;
    return {
      id: row.id,
      user: { id: row.user.id, email: row.user.email, name: row.user.name },
      authMethod: row.authMethod,
      approvedByDevice: device
        ? {
            id: device.id,
            name: device.displayName ?? device.model ?? device.platform,
          }
        : null,
      ip: row.ip,
      browser: describeUserAgent(row.userAgent),
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      idleExpiresAt: row.idleExpiresAt.toISOString(),
      absoluteExpiresAt: row.absoluteExpiresAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      revokeReason: row.revokeReason,
      active:
        row.revokedAt === null &&
        row.idleExpiresAt.getTime() > now &&
        row.absoluteExpiresAt.getTime() > now,
    };
  }

  async markReauthenticated(id: string): Promise<Date> {
    const at = new Date();
    await this.prisma.adminSession.update({
      where: { id },
      data: { reauthenticatedAt: at },
    });
    return at;
  }

  reauthUntil(
    session: Pick<AdminSessionContext, 'reauthenticatedAt'>,
  ): Date | null {
    if (!session.reauthenticatedAt) return null;
    const until =
      session.reauthenticatedAt.getTime() + this.reauthSeconds * 1000;
    return until > Date.now() ? new Date(until) : null;
  }

  /** Sensitive actions (doc 9.9) need a fresh push re-approval. */
  assertFreshReauth(
    session: Pick<AdminSessionContext, 'reauthenticatedAt'>,
  ): void {
    if (!this.reauthUntil(session)) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        ErrorCode.REAUTH_REQUIRED,
        'Confirm this action on your phone first.',
        { reauthSeconds: this.reauthSeconds },
      );
    }
  }
}
