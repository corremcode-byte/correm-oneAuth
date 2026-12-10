import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AuthService } from '../accounts/auth.service.js';
import { LockoutService } from '../accounts/lockout.service.js';
import { OtpService } from '../accounts/otp.service.js';
import { AdminSessionService } from '../admin-session/admin-session.service.js';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { AdminLoginApprovalService } from '../challenges/admin-login-approval.service.js';
import { effectiveStatus } from '../challenges/challenge.types.js';
import {
  challengeNotFound,
  ChallengesService,
} from '../challenges/challenges.service.js';
import type { AdminSessionContext } from '../common/auth/auth-context.js';
import { safeEqual, sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RecoveryCodesService } from '../recovery/recovery-codes.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

/** Step 1 answer: show the number, poll with the challenge token. */
export interface AdminLoginResponse {
  status: 'approval_required';
  challengeId: string;
  /** Secret for polling (header X-OneAuth-Challenge-Token); memory only. */
  challengeToken: string;
  /** Shown big on the login screen; the admin types it on the phone. */
  number: string;
  expiresIn: number;
  expiresAt: string;
  fallback: 'recovery_code';
}

export interface AdminSessionInfo {
  user: { id: string; email: string; name: string | null; role: 'superadmin' };
  session: {
    id: string;
    authMethod: string;
    createdAt: string;
    idleExpiresAt: string;
    absoluteExpiresAt: string;
    reauthUntil: string | null;
  };
  /** Send back in X-CSRF-Token on every POST / PUT / PATCH / DELETE. */
  csrfToken: string;
}

export type AdminChallengeStatus =
  | { status: 'pending'; number: string; expiresIn: number; expiresAt: string }
  | { status: 'approved'; session: AdminSessionInfo }
  | { status: 'denied' | 'expired' | 'failed' | 'cancelled' | 'completed' };

export type AdminReauthStatus =
  | { status: 'pending'; expiresIn: number; expiresAt: string }
  | { status: 'approved'; reauthUntil: string }
  | { status: 'denied' | 'expired' | 'failed' | 'cancelled' };

const REAUTH_KEY = (challengeId: string) => `admin-reauth:${challengeId}`;
/** The binding outlives the challenge (2 min) plus its result retention. */
const REAUTH_BINDING_SECONDS = 600;

/**
 * Web admin sign-in (doc 4.6 / 9.9): password -> number-matching push
 * approval from a registered phone -> server-side session cookie. Fallback
 * (no TOTP for admins yet): a single-use recovery code + an email OTP.
 * Sensitive actions need a fresh push re-approval ("reauth").
 */
@Injectable()
export class AdminAuthService {
  constructor(
    private readonly auth: AuthService,
    private readonly approval: AdminLoginApprovalService,
    private readonly challenges: ChallengesService,
    private readonly sessions: AdminSessionService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly otp: OtpService,
    private readonly lockout: LockoutService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  // ----------------------------------------------------------- sign in ----

  async login(
    email: string,
    password: string,
    ctx: RequestContext,
  ): Promise<AdminLoginResponse> {
    const user = await this.auth.verifyAdminPassword(email, password, ctx);
    if (user.role !== 'superadmin') {
      // Same answer as a wrong password: the console does not reveal roles.
      await this.audit.record({
        eventType: AuditEvent.ADMIN_LOGIN_FAILURE,
        result: 'denied',
        actorType: 'user',
        actorId: user.id,
        targetType: 'user',
        targetId: user.id,
        ctx,
        metadata: { reason: 'not_superadmin' },
      });
      throw ApiError.invalidCredentials();
    }
    const challenge = await this.approval.createLoginChallenge(user.id, ctx, {
      withPollToken: true,
    });
    await this.audit.record({
      eventType: AuditEvent.ADMIN_LOGIN_APPROVAL_REQUESTED,
      result: 'success',
      actorType: 'admin',
      actorId: user.id,
      targetType: 'challenge',
      targetId: challenge.challengeId,
      ctx,
    });
    return {
      status: 'approval_required',
      challengeId: challenge.challengeId,
      challengeToken: challenge.pollToken as string,
      number: challenge.number,
      expiresIn: challenge.expiresIn,
      expiresAt: challenge.expiresAt,
      fallback: 'recovery_code',
    };
  }

  private async loginChallenge(challengeId: string, token: string) {
    const challenge = await this.challenges.findByPollToken(token);
    if (
      !challenge ||
      challenge.id !== challengeId ||
      challenge.type !== 'login_admin'
    )
      throw challengeNotFound();
    return challenge;
  }

  /**
   * Polled by the login screen. On approval the session is created exactly
   * once; the caller sets the cookie from `token`.
   */
  async status(
    challengeId: string,
    token: string,
    ctx: RequestContext,
  ): Promise<{ body: AdminChallengeStatus; sessionToken?: string }> {
    const challenge = await this.loginChallenge(challengeId, token);
    const now = Date.now();
    const status = effectiveStatus(challenge, now);
    switch (status) {
      case 'pending':
        return {
          body: {
            status: 'pending',
            number: challenge.number,
            expiresIn: Math.max(
              0,
              Math.ceil((challenge.expiresAt - now) / 1000),
            ),
            expiresAt: new Date(challenge.expiresAt).toISOString(),
          },
        };
      case 'approved': {
        if (
          !(await this.challenges.claimIssued(challenge.userId, challenge.id))
        )
          return { body: { status: 'completed' } };
        await this.assertStillSuperadmin(challenge.userId);
        const created = await this.sessions.create({
          userId: challenge.userId,
          method: 'push',
          deviceId: challenge.answeredByDeviceId,
          ctx,
        });
        return {
          body: { status: 'approved', session: this.info(created.session) },
          sessionToken: created.token,
        };
      }
      case 'denied':
      case 'not_me':
        return { body: { status: 'denied' } };
      default:
        return { body: { status } };
    }
  }

  /** "Back to sign in": cancels the waiting request. */
  async cancel(
    challengeId: string,
    token: string,
  ): Promise<{ status: string }> {
    const challenge = await this.loginChallenge(challengeId, token);
    const changed = await this.challenges.finishOpen(
      challenge.userId,
      challenge.id,
      'cancelled',
    );
    return { status: changed ? 'cancelled' : effectiveStatus(challenge) };
  }

  private async assertStillSuperadmin(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true },
    });
    if (!user || user.role !== 'superadmin' || user.status !== 'active')
      throw ApiError.invalidCredentials();
  }

  // ---------------------------------------------- recovery-code fallback ----

  async fallbackStart(
    challengeId: string,
    token: string,
    recoveryCode: string,
    ctx: RequestContext,
  ): Promise<{ status: 'otp_required'; otpId: string; expiresIn: number }> {
    const challenge = await this.loginChallenge(challengeId, token);
    if (effectiveStatus(challenge) !== 'pending') throw challengeNotFound();
    const user = await this.prisma.user.findUnique({
      where: { id: challenge.userId },
    });
    if (!user || user.role !== 'superadmin' || user.status !== 'active')
      throw ApiError.invalidCredentials();
    this.lockout.assertAccountAllowed(user);
    await this.lockout.assertIpAllowed(ctx);

    const codeId = await this.recoveryCodes.findUnused(user.id, recoveryCode);
    if (!codeId) {
      await this.lockout.recordAccountFailure(user, ctx);
      await this.lockout.recordIpFailure(ctx);
      await this.audit.record({
        eventType: AuditEvent.ADMIN_LOGIN_FALLBACK_FAILED,
        result: 'failure',
        actorType: 'admin',
        actorId: user.id,
        ctx,
        metadata: { reason: 'wrong_recovery_code' },
      });
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.INVALID_CREDENTIALS,
        'That recovery code is not valid.',
      );
    }
    const otp = await this.otp.create('admin_login', user.email, {
      userId: user.id,
      recoveryCodeId: codeId,
      challengeId: challenge.id,
      tokenHash: sha256(token),
    });
    await this.notifications.sendEmail(user.email, 'otp', {
      code: otp.code as string,
      expiresInMinutes: Math.ceil(otp.expiresIn / 60),
      purpose: 'admin_login',
    });
    await this.audit.record({
      eventType: AuditEvent.ADMIN_LOGIN_FALLBACK_STARTED,
      result: 'success',
      actorType: 'admin',
      actorId: user.id,
      targetType: 'challenge',
      targetId: challenge.id,
      ctx,
    });
    return {
      status: 'otp_required',
      otpId: otp.otpId,
      expiresIn: otp.expiresIn,
    };
  }

  async fallbackVerify(
    challengeId: string,
    token: string,
    otpId: string,
    code: string,
    ctx: RequestContext,
  ): Promise<{ body: AdminSessionInfo; sessionToken: string }> {
    const verified = await this.otp.verify(otpId, code);
    const payload = verified?.payload ?? {};
    if (
      !verified ||
      verified.purpose !== 'admin_login' ||
      payload.challengeId !== challengeId ||
      typeof payload.tokenHash !== 'string' ||
      !safeEqual(payload.tokenHash, sha256(token))
    ) {
      await this.audit.record({
        eventType: AuditEvent.ADMIN_LOGIN_FALLBACK_FAILED,
        result: 'failure',
        actorType: 'anonymous',
        ctx,
        metadata: { reason: 'otp_invalid' },
      });
      throw ApiError.otpInvalid();
    }
    const userId = String(payload.userId);
    await this.assertStillSuperadmin(userId);
    if (!(await this.recoveryCodes.consume(String(payload.recoveryCodeId))))
      throw ApiError.otpInvalid();
    await this.audit.record({
      eventType: AuditEvent.RECOVERY_CODE_USED,
      result: 'success',
      actorType: 'admin',
      actorId: userId,
      ctx,
      metadata: { purpose: 'admin_login' },
    });
    // The phone request is no longer needed (best effort: it may be gone).
    await this.challenges
      .finishOpen(userId, challengeId, 'cancelled')
      .catch(() => false);
    const created = await this.sessions.create({
      userId,
      method: 'recovery_code',
      deviceId: null,
      ctx,
    });
    return { body: this.info(created.session), sessionToken: created.token };
  }

  // -------------------------------------------------- session + re-auth ----

  info(session: AdminSessionContext): AdminSessionInfo {
    const reauthUntil = this.sessions.reauthUntil(session);
    return {
      user: {
        id: session.userId,
        email: session.email,
        name: session.name,
        role: 'superadmin',
      },
      session: {
        id: session.id,
        authMethod: session.authMethod,
        createdAt: session.createdAt.toISOString(),
        idleExpiresAt: session.idleExpiresAt.toISOString(),
        absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
        reauthUntil: reauthUntil?.toISOString() ?? null,
      },
      csrfToken: this.sessions.csrfToken(session.id),
    };
  }

  async logout(
    session: AdminSessionContext,
    ctx: RequestContext,
  ): Promise<void> {
    await this.sessions.revoke(session.id, 'logout', {
      userId: session.userId,
      ctx,
    });
  }

  /** Starts a push re-approval bound to this session (doc 9.9 "Re-auth"). */
  async reauthStart(
    session: AdminSessionContext,
    ctx: RequestContext,
  ): Promise<{
    challengeId: string;
    number: string;
    expiresIn: number;
    expiresAt: string;
  }> {
    const { challenge } = await this.challenges.create({
      userId: session.userId,
      type: 'generic',
      requestingApplication: 'oneauth-admin',
      ctx,
    });
    await this.redis.set(
      REAUTH_KEY(challenge.id),
      session.id,
      'EX',
      REAUTH_BINDING_SECONDS,
    );
    await this.audit.record({
      eventType: AuditEvent.ADMIN_REAUTH_REQUESTED,
      result: 'success',
      actorType: 'admin',
      actorId: session.userId,
      targetType: 'challenge',
      targetId: challenge.id,
      ctx,
    });
    return {
      challengeId: challenge.id,
      number: challenge.number,
      expiresIn: Math.max(
        0,
        Math.ceil((challenge.expiresAt - Date.now()) / 1000),
      ),
      expiresAt: new Date(challenge.expiresAt).toISOString(),
    };
  }

  async reauthStatus(
    session: AdminSessionContext,
    challengeId: string,
    ctx: RequestContext,
  ): Promise<AdminReauthStatus> {
    const boundTo = await this.redis.get(REAUTH_KEY(challengeId));
    if (boundTo !== session.id) throw challengeNotFound();
    const challenge = await this.challenges.getResult(
      session.userId,
      challengeId,
    );
    if (!challenge) throw challengeNotFound();
    const now = Date.now();
    const status = effectiveStatus(challenge, now);
    switch (status) {
      case 'pending':
        return {
          status: 'pending',
          expiresIn: Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)),
          expiresAt: new Date(challenge.expiresAt).toISOString(),
        };
      case 'approved': {
        if (await this.challenges.claimIssued(session.userId, challengeId)) {
          const at = await this.sessions.markReauthenticated(session.id);
          await this.audit.record({
            eventType: AuditEvent.ADMIN_REAUTH_APPROVED,
            result: 'success',
            actorType: 'admin',
            actorId: session.userId,
            targetType: 'admin_session',
            targetId: session.id,
            deviceId: challenge.answeredByDeviceId,
            ctx,
          });
          return {
            status: 'approved',
            reauthUntil: new Date(
              at.getTime() + this.sessions.reauthSeconds * 1000,
            ).toISOString(),
          };
        }
        const until = this.sessions.reauthUntil(session);
        if (!until) return { status: 'expired' };
        return { status: 'approved', reauthUntil: until.toISOString() };
      }
      case 'not_me':
      case 'denied':
        return { status: 'denied' };
      default:
        return { status };
    }
  }
}
