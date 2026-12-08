import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ApiError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import { CredentialsService } from '../credentials/credentials.service.js';
import { PasswordHasher } from '../credentials/password-hasher.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RefreshTokenService } from '../tokens/refresh-token.service.js';
import { ActionTokensService } from './action-tokens.service.js';
import type {
  InviteAcceptInput,
  PasswordChangeInput,
  PasswordResetInput,
} from './auth.schemas.js';
import { LockoutService } from './lockout.service.js';

/** Builds an email link; the token goes in the fragment (never sent to servers / logs). */
export function actionLink(base: string, path: string, token: string): string {
  return `${base.replace(/\/+$/, '')}${path}#token=${encodeURIComponent(token)}`;
}

/**
 * Base URL for email links: APP_LINK_BASE_URL, or PUBLIC_BASE_URL when it is
 * unset OR empty. An empty `APP_LINK_BASE_URL=` in .env is not part of the
 * validated config, so ConfigService.get falls back to process.env and
 * returns '' (which `??` would keep, producing relative links).
 */
export function linkBaseFrom(config: ConfigService<Env, true>): string {
  const appBase = config.get('APP_LINK_BASE_URL', { infer: true });
  return appBase && appBase.trim() !== ''
    ? appBase
    : config.get('PUBLIC_BASE_URL', { infer: true });
}

/** Password change, forgot/reset and invite acceptance (B1). */
@Injectable()
export class PasswordService {
  private readonly logger = new Logger(PasswordService.name);
  private readonly linkBase: string;
  private readonly resetTtlMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly credentials: CredentialsService,
    private readonly actionTokens: ActionTokensService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly lockout: LockoutService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.linkBase = linkBaseFrom(config);
    this.resetTtlMinutes = config.get('PASSWORD_RESET_TTL_MINUTES', {
      infer: true,
    });
  }

  /** POST /auth/password/change - revokes the refresh tokens of all OTHER devices. */
  async change(
    auth: AuthContext,
    input: PasswordChangeInput,
    ctx: RequestContext,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
    });
    if (!user?.passwordHash) throw ApiError.unauthenticated();
    this.lockout.assertAccountAllowed(user);
    if (!(await this.hasher.verify(user.passwordHash, input.currentPassword))) {
      await this.lockout.recordAccountFailure(user, ctx);
      await this.audit.record({
        eventType: AuditEvent.PASSWORD_CHANGE_FAILED,
        result: 'failure',
        actorType: 'user',
        actorId: user.id,
        deviceId: auth.deviceId,
        ctx,
        metadata: { reason: 'wrong_current_password' },
      });
      throw ApiError.invalidCredentials();
    }
    const passwordHash = await this.credentials.hashNewPassword(
      input.newPassword,
      { email: user.email, name: user.name },
    );
    const revoked = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      return this.refreshTokens.revokeForUser(
        user.id,
        'password_changed',
        auth.deviceId,
        tx,
      );
    });
    await this.audit.record({
      eventType: AuditEvent.PASSWORD_CHANGED,
      result: 'success',
      actorType: 'user',
      actorId: user.id,
      deviceId: auth.deviceId,
      ctx,
      metadata: { revokedOtherSessions: revoked },
    });
  }

  /**
   * POST /auth/password/forgot - always the same answer, immediately. The
   * lookup + email happen in the background so timing does not reveal
   * whether the email exists.
   */
  requestReset(email: string, ctx: RequestContext): { status: 'accepted' } {
    void this.sendResetLink(email, ctx).catch((error: unknown) => {
      this.logger.error(
        `Password reset request failed: ${error instanceof Error ? error.name : 'error'}`,
      );
    });
    return { status: 'accepted' };
  }

  private async sendResetLink(
    email: string,
    ctx: RequestContext,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status !== 'active') {
      await this.audit.record({
        eventType: AuditEvent.PASSWORD_RESET_REQUESTED,
        result: 'failure',
        actorType: 'anonymous',
        ctx,
        metadata: { reason: user ? `user_${user.status}` : 'unknown_email' },
      });
      return;
    }
    const token = await this.actionTokens.issue(
      'password_reset',
      user.id,
      this.resetTtlMinutes * 60_000,
    );
    await this.notifications.sendEmail(user.email, 'password_reset', {
      resetUrl: actionLink(this.linkBase, '/reset-password', token),
      expiresInMinutes: this.resetTtlMinutes,
    });
    await this.audit.record({
      eventType: AuditEvent.PASSWORD_RESET_REQUESTED,
      result: 'success',
      actorType: 'user',
      actorId: user.id,
      ctx,
    });
  }

  /** POST /auth/password/reset - single-use token; unlocks and signs out everywhere. */
  async reset(
    input: PasswordResetInput,
    ctx: RequestContext,
  ): Promise<{ status: 'password_reset' }> {
    const found = await this.actionTokens.findValid(
      'password_reset',
      input.token,
    );
    if (!found || found.user.status !== 'active') throw ApiError.tokenInvalid();
    // Policy first: a weak password must not burn the token.
    const passwordHash = await this.credentials.hashNewPassword(
      input.newPassword,
      { email: found.user.email, name: found.user.name },
    );

    const revoked = await this.prisma.$transaction(async (tx) => {
      if (!(await this.actionTokens.consume(found.id, tx))) return null;
      await tx.user.update({
        where: { id: found.user.id },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      return this.refreshTokens.revokeForUser(
        found.user.id,
        'password_reset',
        undefined,
        tx,
      );
    });
    if (revoked === null) throw ApiError.tokenInvalid();

    await this.audit.record({
      eventType: AuditEvent.PASSWORD_RESET,
      result: 'success',
      actorType: 'user',
      actorId: found.user.id,
      ctx,
      metadata: { revokedSessions: revoked },
    });
    return { status: 'password_reset' };
  }

  /** POST /auth/invite/accept - sets the password; the invite link verified the email. */
  async acceptInvite(
    input: InviteAcceptInput,
    ctx: RequestContext,
  ): Promise<{ status: 'active' }> {
    const found = await this.actionTokens.findValid('invite', input.token);
    if (!found || found.user.status !== 'invited')
      throw ApiError.tokenInvalid();
    const name = input.name ?? found.user.name;
    const passwordHash = await this.credentials.hashNewPassword(
      input.password,
      { email: found.user.email, name },
    );

    const accepted = await this.prisma.$transaction(async (tx) => {
      if (!(await this.actionTokens.consume(found.id, tx))) return false;
      const update = await tx.user.updateMany({
        where: { id: found.user.id, status: 'invited' },
        data: {
          passwordHash,
          name,
          status: 'active',
          emailVerifiedAt: new Date(),
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      return update.count === 1;
    });
    if (!accepted) throw ApiError.tokenInvalid();

    await this.audit.record({
      eventType: AuditEvent.INVITE_ACCEPTED,
      result: 'success',
      actorType: 'user',
      actorId: found.user.id,
      targetType: 'user',
      targetId: found.user.id,
      ctx,
    });
    return { status: 'active' };
  }
}
