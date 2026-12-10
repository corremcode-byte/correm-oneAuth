import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { AuditEvent, type AuditEventType } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { ChallengesService } from '../challenges/challenges.service.js';
import { emailDomain } from '../common/email.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { CredentialsService } from '../credentials/credentials.service.js';
import { PasswordHasher } from '../credentials/password-hasher.service.js';
import { RiskService } from '../risk/risk.service.js';
import {
  type IssuedTicket,
  RegistrationTicketService,
} from '../devices/registration-ticket.service.js';
import type { User } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssistedRecoveryService } from '../recovery/assisted-recovery.service.js';
import { RecoveryCodesService } from '../recovery/recovery-codes.service.js';
import type {
  LoginInput,
  RecoveryUseInput,
  RegisterInput,
  VerifyOtpInput,
} from './auth.schemas.js';
import { LockoutService } from './lockout.service.js';
import { OtpService } from './otp.service.js';

export interface OtpRequiredResponse {
  status: 'otp_required';
  otpId: string;
  expiresIn: number;
}

export interface DeviceRegistrationResponse extends IssuedTicket {
  status: 'device_registration_required';
}

/**
 * Doc 4.3 / B3: the account already has a phone, so that phone must approve
 * this one. The NEW phone shows `number`; the existing phone types it.
 * `challengeToken` is for GET /auth/challenge-status (header).
 */
export interface ApprovalRequiredResponse {
  status: 'approval_required';
  challengeId: string;
  challengeToken: string;
  number: string;
  expiresIn: number;
  expiresAt: string;
  /** Lost the other phone: POST /auth/recovery/use. */
  fallback: 'recovery_code';
}

/** Requesting application shown on the approving phone for a new phone. */
export const NEW_DEVICE_APPLICATION = 'oneauth-mobile';

function approvalRequired(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ErrorCode.APPROVAL_REQUIRED,
    'This account already has a registered device. Sign in again to approve this phone from it.',
    { nextStep: 'approval_required', fallback: 'POST /auth/recovery/use' },
  );
}

/**
 * Sign-in, self-signup, email OTP and recovery (B1, doc 4.2 / 4.3 / 4.8).
 * Failures are generic and take the same time whether or not the email
 * exists (dummy Argon2 verify, shadow lockout counters, decoy OTPs).
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly credentials: CredentialsService,
    private readonly lockout: LockoutService,
    private readonly otp: OtpService,
    private readonly tickets: RegistrationTicketService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly policies: PoliciesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly challenges: ChallengesService,
    /** Phase 5: assisted-recovery tickets (optional so older wiring keeps working). */
    @Optional() private readonly assisted?: AssistedRecoveryService,
    /** Phase 7: risk / abuse rules (optional: unit tests and the worker omit it). */
    @Optional() private readonly risk?: RiskService,
  ) {}

  /**
   * Shared first factor: lockout checks, Argon2id verify (dummy for unknown
   * emails), failure counting, rehash-on-login. Returns the active user or
   * throws INVALID_CREDENTIALS / TOO_MANY_ATTEMPTS.
   */
  private async verifyPassword(
    email: string,
    password: string,
    ctx: RequestContext,
    failureEvent: AuditEventType,
    /** false when a second factor (recovery code) is still to be checked: reset counters only after it. */
    resetFailuresOnSuccess = true,
  ): Promise<User> {
    await this.lockout.assertIpAllowed(ctx);
    await this.risk?.assertLoginAllowed(ctx, email);
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user) {
      await this.lockout.assertShadowAllowed(email);
      await this.hasher.verifyDummy(password);
      await this.lockout.recordShadowFailure(email);
      await this.lockout.recordIpFailure(ctx);
      await this.risk?.recordLoginFailure(ctx, email, null);
      await this.audit.record({
        eventType: failureEvent,
        result: 'failure',
        actorType: 'anonymous',
        ctx,
        metadata: { reason: 'unknown_email' },
      });
      throw ApiError.invalidCredentials();
    }

    this.lockout.assertAccountAllowed(user);
    const ok = user.passwordHash
      ? await this.hasher.verify(user.passwordHash, password)
      : await this.hasher.verifyDummy(password);
    if (!ok) {
      await this.lockout.recordAccountFailure(user, ctx);
      await this.lockout.recordIpFailure(ctx);
      await this.risk?.recordLoginFailure(ctx, email, user.id);
      await this.audit.record({
        eventType: failureEvent,
        result: 'failure',
        actorType: 'user',
        actorId: user.id,
        targetType: 'user',
        targetId: user.id,
        ctx,
        metadata: {
          reason: user.passwordHash ? 'wrong_password' : 'no_password_set',
        },
      });
      throw ApiError.invalidCredentials();
    }
    if (user.status !== 'active') {
      // Correct password but disabled/invited/locked: still the generic error.
      await this.audit.record({
        eventType: failureEvent,
        result: 'denied',
        actorType: 'user',
        actorId: user.id,
        targetType: 'user',
        targetId: user.id,
        ctx,
        metadata: { reason: `user_${user.status}` },
      });
      throw ApiError.invalidCredentials();
    }

    if (resetFailuresOnSuccess) await this.lockout.recordAccountSuccess(user);
    await this.risk?.recordSignIn(user.id, ctx, 'login');
    if (this.hasher.needsRehash(user.passwordHash as string)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await this.hasher.hash(password) },
      });
    }
    return user;
  }

  /** POST /auth/login */
  /**
   * Phase 6: password step of the web admin sign-in. Same checks, lockout,
   * rate limits and generic errors as the app login; the caller then requires
   * the superadmin role and a phone approval.
   */
  async verifyAdminPassword(
    email: string,
    password: string,
    ctx: RequestContext,
  ): Promise<User> {
    return this.verifyPassword(
      email,
      password,
      ctx,
      AuditEvent.ADMIN_LOGIN_FAILURE,
    );
  }

  async login(
    input: LoginInput,
    ctx: RequestContext,
  ): Promise<OtpRequiredResponse | ApprovalRequiredResponse> {
    const user = await this.verifyPassword(
      input.email,
      input.password,
      ctx,
      AuditEvent.LOGIN_FAILURE,
    );
    const activeDevices = await this.prisma.device.count({
      where: { userId: user.id, status: 'active' },
    });

    if (activeDevices > 0) {
      // Doc 4.3: an existing device must approve. Recovery code is the fallback.
      const policy = await this.policies.get();
      if (activeDevices >= policy.maxDevices) {
        await this.audit.record({
          eventType: AuditEvent.LOGIN_APPROVAL_REQUIRED,
          result: 'denied',
          actorType: 'user',
          actorId: user.id,
          ctx,
          metadata: { activeDevices, reason: 'max_devices_reached' },
        });
        throw new ApiError(
          HttpStatus.CONFLICT,
          ErrorCode.MAX_DEVICES_REACHED,
          'The maximum number of devices is reached. Remove a device first.',
          { maxDevices: policy.maxDevices },
        );
      }
      const created = await this.challenges.create({
        userId: user.id,
        type: 'device_registration',
        requestingApplication: NEW_DEVICE_APPLICATION,
        ctx,
        withPollToken: true,
      });
      await this.audit.record({
        eventType: AuditEvent.LOGIN_APPROVAL_REQUIRED,
        result: 'success',
        actorType: 'user',
        actorId: user.id,
        targetType: 'challenge',
        targetId: created.challenge.id,
        ctx,
        metadata: { activeDevices, pushQueued: created.pushQueued },
      });
      const now = Date.now();
      return {
        status: 'approval_required',
        challengeId: created.challenge.id,
        challengeToken: created.pollToken as string,
        number: created.challenge.number,
        expiresIn: Math.max(
          0,
          Math.ceil((created.challenge.expiresAt - now) / 1000),
        ),
        expiresAt: new Date(created.challenge.expiresAt).toISOString(),
        fallback: 'recovery_code',
      };
    }

    const otp = await this.otp.create('login', user.email, { userId: user.id });
    await this.notifications.sendEmail(user.email, 'otp', {
      code: otp.code as string,
      expiresInMinutes: Math.ceil(otp.expiresIn / 60),
      purpose: 'login',
    });
    await this.audit.record({
      eventType: AuditEvent.LOGIN_OTP_REQUIRED,
      result: 'success',
      actorType: 'user',
      actorId: user.id,
      ctx,
    });
    return {
      status: 'otp_required',
      otpId: otp.otpId,
      expiresIn: otp.expiresIn,
    };
  }

  /** POST /auth/register (only when policy.selfSignup is on). */
  async register(
    input: RegisterInput,
    ctx: RequestContext,
  ): Promise<OtpRequiredResponse> {
    const policy = await this.policies.get();
    if (!policy.selfSignup) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        ErrorCode.SELF_SIGNUP_DISABLED,
        'Self sign-up is disabled. Ask your administrator for an invite.',
      );
    }
    if (
      policy.allowedEmailDomains.length > 0 &&
      !policy.allowedEmailDomains.includes(emailDomain(input.email))
    ) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        ErrorCode.EMAIL_DOMAIN_NOT_ALLOWED,
        'This email domain is not allowed to sign up.',
      );
    }
    await this.credentials.assertAcceptable(input.password, {
      email: input.email,
      name: input.name,
    });
    // Always hash (same cost whether or not the email exists).
    const passwordHash = await this.hasher.hash(input.password);
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });

    let otpId: string;
    let expiresIn: number;
    if (existing) {
      // Same response as a new sign-up; the owner gets a heads-up email instead.
      const decoy = await this.otp.create('noop', input.email);
      ({ otpId, expiresIn } = decoy);
      await this.notifications.sendEmail(input.email, 'signup_attempt', {});
      await this.audit.record({
        eventType: AuditEvent.SIGNUP_REQUESTED,
        result: 'denied',
        actorType: 'anonymous',
        targetType: 'user',
        targetId: existing.id,
        ctx,
        metadata: { reason: 'email_exists' },
      });
    } else {
      const otp = await this.otp.create('register', input.email, {
        name: input.name ?? null,
        passwordHash,
      });
      ({ otpId, expiresIn } = otp);
      await this.notifications.sendEmail(input.email, 'otp', {
        code: otp.code as string,
        expiresInMinutes: Math.ceil(otp.expiresIn / 60),
        purpose: 'register',
      });
      await this.audit.record({
        eventType: AuditEvent.SIGNUP_REQUESTED,
        result: 'success',
        actorType: 'anonymous',
        ctx,
        metadata: { domain: emailDomain(input.email) },
      });
    }
    return { status: 'otp_required', otpId, expiresIn };
  }

  /** POST /auth/verify-otp -> registration ticket + nonce for POST /devices. */
  async verifyOtp(
    input: VerifyOtpInput,
    ctx: RequestContext,
  ): Promise<DeviceRegistrationResponse> {
    const verified = await this.otp.verify(input.otpId, input.code);
    if (!verified) {
      await this.audit.record({
        eventType: AuditEvent.OTP_FAILED,
        result: 'failure',
        actorType: 'anonymous',
        ctx,
      });
      throw ApiError.otpInvalid();
    }
    // Phase 6: a web admin fallback code is only valid on /admin/auth/fallback/verify.
    if (verified.purpose === 'admin_login') throw ApiError.otpInvalid();

    let userId: string;
    let purpose: 'first_device' | 'recovery' = 'first_device';
    let recoveryMethod: 'assisted' | undefined;
    if (verified.purpose === 'register') {
      const { name, passwordHash } = verified.payload as {
        name: string | null;
        passwordHash: string;
      };
      try {
        const user = await this.prisma.user.create({
          data: {
            email: verified.email,
            name,
            passwordHash,
            status: 'active',
            role: 'user',
            emailVerifiedAt: new Date(),
            passwordChangedAt: new Date(),
          },
        });
        userId = user.id;
      } catch {
        // Unique violation: the email was registered meanwhile.
        throw ApiError.otpInvalid();
      }
      await this.audit.record({
        eventType: AuditEvent.USER_REGISTERED,
        result: 'success',
        actorType: 'user',
        actorId: userId,
        targetType: 'user',
        targetId: userId,
        ctx,
      });
    } else {
      userId = String(verified.payload.userId);
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!user || user.status !== 'active') throw ApiError.otpInvalid();

      if (
        verified.purpose === 'recovery' &&
        typeof verified.payload.recoveryRequestId === 'string'
      ) {
        // Phase 5: approved assisted-recovery ticket, single use.
        if (
          !this.assisted ||
          !(await this.assisted.consumeTicket(
            verified.payload.recoveryRequestId,
            userId,
            ctx,
          ))
        )
          throw ApiError.otpInvalid();
        purpose = 'recovery';
        recoveryMethod = 'assisted';
      } else if (verified.purpose === 'recovery') {
        if (
          !(await this.recoveryCodes.consume(
            String(verified.payload.recoveryCodeId),
          ))
        )
          throw ApiError.otpInvalid();
        purpose = 'recovery';
        await this.audit.record({
          eventType: AuditEvent.RECOVERY_CODE_USED,
          result: 'success',
          actorType: 'user',
          actorId: userId,
          ctx,
        });
      } else {
        const activeDevices = await this.prisma.device.count({
          where: { userId, status: 'active' },
        });
        if (activeDevices > 0) throw approvalRequired();
      }
      if (!user.emailVerifiedAt) {
        // The email OTP proves the inbox.
        await this.prisma.user.update({
          where: { id: userId },
          data: { emailVerifiedAt: new Date() },
        });
      }
    }

    await this.audit.record({
      eventType: AuditEvent.OTP_VERIFIED,
      result: 'success',
      actorType: 'user',
      actorId: userId,
      ctx,
      metadata: { purpose: verified.purpose },
    });
    if (verified.purpose === 'login') {
      await this.audit.record({
        eventType: AuditEvent.LOGIN_SUCCESS,
        result: 'success',
        actorType: 'user',
        actorId: userId,
        ctx,
        metadata: { factor: 'password+email_otp' },
      });
    }
    const ticket = recoveryMethod
      ? await this.tickets.issue(userId, purpose, { recoveryMethod })
      : await this.tickets.issue(userId, purpose);
    return { status: 'device_registration_required', ...ticket };
  }

  /** POST /auth/otp/resend - same answer for unknown ids. */
  async resendOtp(
    otpId: string,
    ctx: RequestContext,
  ): Promise<{ status: 'otp_resent' }> {
    const result = await this.otp.resend(otpId);
    if (result.status === 'resent' && result.purpose !== 'noop') {
      await this.notifications.sendEmail(result.email, 'otp', {
        code: result.code,
        expiresInMinutes: Math.ceil(this.otp.ttlSeconds / 60),
        purpose: result.purpose,
      });
      await this.audit.record({
        eventType: AuditEvent.OTP_RESENT,
        result: 'success',
        actorType: 'anonymous',
        ctx,
        metadata: { purpose: result.purpose },
      });
    }
    return { status: 'otp_resent' };
  }

  /**
   * POST /auth/recovery/use - lost phone (doc 4.8): password + one recovery
   * code, then email OTP. The code is consumed only when the OTP is verified;
   * the new device's registration revokes all other devices.
   */
  async useRecoveryCode(
    input: RecoveryUseInput,
    ctx: RequestContext,
  ): Promise<OtpRequiredResponse> {
    // Failure counters are NOT reset by the correct password here: otherwise
    // someone who knows the password could guess recovery codes forever.
    const user = await this.verifyPassword(
      input.email,
      input.password,
      ctx,
      AuditEvent.RECOVERY_FAILED,
      false,
    );
    const usesTicket = input.recoveryTicket !== undefined;
    let otpPayload: Record<string, string> | null = null;
    if (usesTicket) {
      const recoveryRequestId = this.assisted
        ? await this.assisted.findApprovedByTicket(
            user.id,
            input.recoveryTicket ?? '',
          )
        : null;
      if (recoveryRequestId)
        otpPayload = { userId: user.id, recoveryRequestId };
    } else {
      const recoveryCodeId = await this.recoveryCodes.findUnused(
        user.id,
        input.recoveryCode ?? '',
      );
      if (recoveryCodeId) otpPayload = { userId: user.id, recoveryCodeId };
    }
    if (!otpPayload) {
      await this.lockout.recordAccountFailure(user, ctx);
      await this.lockout.recordIpFailure(ctx);
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_FAILED,
        result: 'failure',
        actorType: 'user',
        actorId: user.id,
        ctx,
        metadata: {
          reason: usesTicket ? 'wrong_recovery_ticket' : 'wrong_recovery_code',
        },
      });
      throw ApiError.invalidCredentials();
    }
    await this.lockout.recordAccountSuccess(user);
    const otp = await this.otp.create('recovery', user.email, otpPayload);
    await this.notifications.sendEmail(user.email, 'otp', {
      code: otp.code as string,
      expiresInMinutes: Math.ceil(otp.expiresIn / 60),
      purpose: 'recovery',
    });
    await this.audit.record({
      eventType: AuditEvent.OTP_SENT,
      result: 'success',
      actorType: 'user',
      actorId: user.id,
      ctx,
      metadata: { purpose: 'recovery' },
    });
    return {
      status: 'otp_required',
      otpId: otp.otpId,
      expiresIn: otp.expiresIn,
    };
  }
}
