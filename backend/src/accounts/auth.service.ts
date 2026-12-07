import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditEvent, type AuditEventType } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { emailDomain } from '../common/email.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { CredentialsService } from '../credentials/credentials.service.js';
import { PasswordHasher } from '../credentials/password-hasher.service.js';
import {
  type IssuedTicket,
  RegistrationTicketService,
} from '../devices/registration-ticket.service.js';
import type { User } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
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

function approvalNotAvailable(): ApiError {
  return new ApiError(
    HttpStatus.NOT_IMPLEMENTED,
    ErrorCode.APPROVAL_NOT_AVAILABLE,
    'This account already has a registered device. Approving a new device from it is not available yet.',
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
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user) {
      await this.lockout.assertShadowAllowed(email);
      await this.hasher.verifyDummy(password);
      await this.lockout.recordShadowFailure(email);
      await this.lockout.recordIpFailure(ctx);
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
    if (this.hasher.needsRehash(user.passwordHash as string)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await this.hasher.hash(password) },
      });
    }
    return user;
  }

  /** POST /auth/login */
  async login(
    input: LoginInput,
    ctx: RequestContext,
  ): Promise<OtpRequiredResponse> {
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
      // Doc 4.3: existing device must approve (Phase 4). Recovery code is the fallback.
      await this.audit.record({
        eventType: AuditEvent.LOGIN_APPROVAL_REQUIRED,
        result: 'denied',
        actorType: 'user',
        actorId: user.id,
        ctx,
        metadata: { activeDevices },
      });
      throw approvalNotAvailable();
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

    let userId: string;
    let purpose: 'first_device' | 'recovery' = 'first_device';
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

      if (verified.purpose === 'recovery') {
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
        if (activeDevices > 0) throw approvalNotAvailable();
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
    const ticket = await this.tickets.issue(userId, purpose);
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
    const recoveryCodeId = await this.recoveryCodes.findUnused(
      user.id,
      input.recoveryCode,
    );
    if (!recoveryCodeId) {
      await this.lockout.recordAccountFailure(user, ctx);
      await this.lockout.recordIpFailure(ctx);
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_FAILED,
        result: 'failure',
        actorType: 'user',
        actorId: user.id,
        ctx,
        metadata: { reason: 'wrong_recovery_code' },
      });
      throw ApiError.invalidCredentials();
    }
    await this.lockout.recordAccountSuccess(user);
    const otp = await this.otp.create('recovery', user.email, {
      userId: user.id,
      recoveryCodeId,
    });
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
