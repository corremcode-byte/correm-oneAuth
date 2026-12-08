import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { Authenticated } from '../common/auth/roles.guard.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  DeviceSignatureGuard,
  type SignedRequest,
} from '../devices/device-signature.guard.js';
import { DevicesService } from '../devices/devices.service.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  RefreshTokenService,
  type TokenPair,
} from '../tokens/refresh-token.service.js';
import { ApiError } from '../common/errors.js';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import {
  inviteAcceptSchema,
  type InviteAcceptInput,
  loginSchema,
  type LoginInput,
  passwordChangeSchema,
  type PasswordChangeInput,
  passwordForgotSchema,
  passwordResetSchema,
  type PasswordResetInput,
  recoveryUseSchema,
  type RecoveryUseInput,
  refreshSchema,
  registerSchema,
  type RegisterInput,
  resendOtpSchema,
  verifyOtpSchema,
  type VerifyOtpInput,
} from './auth.schemas.js';
import {
  type ApprovalRequiredResponse,
  AuthService,
  type DeviceRegistrationResponse,
  type OtpRequiredResponse,
} from './auth.service.js';
import { PasswordService } from './password.service.js';

/**
 * App-facing auth API (B1). Every route: strict zod validation, per-route
 * rate limits (AuthRateLimit), generic errors, consistent JSON error body.
 */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwords: PasswordService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly devices: DevicesService,
    private readonly audit: AuditService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('login')
  @ApiOperation({
    summary:
      'Email + password. First device -> email OTP; later devices -> approval from an existing device (number matching)',
  })
  login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Ctx() ctx: RequestContext,
  ): Promise<OtpRequiredResponse | ApprovalRequiredResponse> {
    return this.auth.login(body, ctx);
  }

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @AuthRateLimit('register')
  @ApiOperation({
    summary: 'Self sign-up (only if policy allows) -> email OTP',
  })
  register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterInput,
    @Ctx() ctx: RequestContext,
  ): Promise<OtpRequiredResponse> {
    return this.auth.register(body, ctx);
  }

  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('verifyOtp')
  @ApiOperation({
    summary:
      'Verify the email OTP -> registration ticket + nonce for POST /devices',
  })
  verifyOtp(
    @Body(new ZodValidationPipe(verifyOtpSchema)) body: VerifyOtpInput,
    @Ctx() ctx: RequestContext,
  ): Promise<DeviceRegistrationResponse> {
    return this.auth.verifyOtp(body, ctx);
  }

  @Post('otp/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @AuthRateLimit('resendOtp')
  @ApiOperation({
    summary: 'Send a new code for the same otpId (cooldown + max resends)',
  })
  resendOtp(
    @Body(new ZodValidationPipe(resendOtpSchema)) body: { otpId: string },
    @Ctx() ctx: RequestContext,
  ): Promise<{ status: 'otp_resent' }> {
    return this.auth.resendOtp(body.otpId, ctx);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(DeviceSignatureGuard)
  @AuthRateLimit('refresh')
  @ApiOperation({ summary: 'Rotate the refresh token (device-signed request)' })
  refresh(
    @Body(new ZodValidationPipe(refreshSchema)) body: { refreshToken: string },
    @Req() req: SignedRequest,
    @Ctx() ctx: RequestContext,
  ): Promise<TokenPair> {
    if (!req.signedDevice) throw ApiError.invalidGrant();
    return this.refreshTokens.rotate(
      body.refreshToken,
      req.signedDevice.id,
      ctx,
    );
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated()
  @AuthRateLimit('logout')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Sign out this device: revokes its refresh tokens and the device registration',
  })
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<void> {
    await this.devices.revoke(
      auth.userId,
      auth.deviceId,
      'signed_out',
      ctx,
      auth.deviceId,
    );
    await this.audit.record({
      eventType: AuditEvent.LOGOUT,
      result: 'success',
      actorType: 'user',
      actorId: auth.userId,
      deviceId: auth.deviceId,
      ctx,
    });
  }

  @Post('password/change')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AccessTokenGuard)
  @AuthRateLimit('passwordChange')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Change password (current password required); other devices are signed out',
  })
  async changePassword(
    @Body(new ZodValidationPipe(passwordChangeSchema))
    body: PasswordChangeInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<void> {
    await this.passwords.change(auth, body, ctx);
  }

  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  @AuthRateLimit('passwordForgot')
  @ApiOperation({
    summary:
      'Request a reset link (same answer whether or not the email exists)',
  })
  forgotPassword(
    @Body(new ZodValidationPipe(passwordForgotSchema)) body: { email: string },
    @Ctx() ctx: RequestContext,
  ): { status: 'accepted' } {
    return this.passwords.requestReset(body.email, ctx);
  }

  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('passwordReset')
  @ApiOperation({ summary: 'Set a new password with a single-use reset token' })
  resetPassword(
    @Body(new ZodValidationPipe(passwordResetSchema)) body: PasswordResetInput,
    @Ctx() ctx: RequestContext,
  ): Promise<{ status: 'password_reset' }> {
    return this.passwords.reset(body, ctx);
  }

  @Post('invite/accept')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('inviteAccept')
  @ApiOperation({
    summary:
      'Accept an invite: set the password (email is verified by the invite link)',
  })
  acceptInvite(
    @Body(new ZodValidationPipe(inviteAcceptSchema)) body: InviteAcceptInput,
    @Ctx() ctx: RequestContext,
  ): Promise<{ status: 'active' }> {
    return this.passwords.acceptInvite(body, ctx);
  }

  @Post('recovery/use')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('recoveryUse')
  @ApiOperation({
    summary:
      'Lost phone: password + recovery code -> email OTP -> new device (old devices revoked)',
  })
  useRecoveryCode(
    @Body(new ZodValidationPipe(recoveryUseSchema)) body: RecoveryUseInput,
    @Ctx() ctx: RequestContext,
  ): Promise<OtpRequiredResponse> {
    return this.auth.useRecoveryCode(body, ctx);
  }
}
