import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  AdminOnly,
  AdminPeek,
  assertAllowedOrigin,
  CurrentAdminSession,
} from '../admin-session/admin-session.guard.js';
import { AdminSessionService } from '../admin-session/admin-session.service.js';
import {
  CHALLENGE_TOKEN_HEADER,
  challengeTokenSchema,
} from '../challenges/challenges.schemas.js';
import { challengeNotFound } from '../challenges/challenges.service.js';
import type { AdminSessionContext } from '../common/auth/auth-context.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Env } from '../config/env.schema.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  type AdminFallbackInput,
  adminFallbackSchema,
  type AdminFallbackVerifyInput,
  adminFallbackVerifySchema,
  type AdminLoginInput,
  adminLoginSchema,
  challengeIdParamSchema,
} from './admin-auth.schemas.js';
import {
  type AdminChallengeStatus,
  type AdminLoginResponse,
  type AdminReauthStatus,
  AdminAuthService,
  type AdminSessionInfo,
} from './admin-auth.service.js';

/**
 * Web admin sign-in and session (doc 4.6 / 9.9). Unauthenticated steps also
 * check the Origin (no login CSRF from other sites). The poll secret travels
 * in the X-OneAuth-Challenge-Token header, never in a URL.
 */
@ApiTags('admin-auth')
@Controller('admin')
export class AdminAuthController {
  private readonly allowedOrigins: readonly string[];

  constructor(
    private readonly adminAuth: AdminAuthService,
    private readonly sessions: AdminSessionService,
    config: ConfigService<Env, true>,
  ) {
    this.allowedOrigins = config.get('CORS_ORIGINS', { infer: true });
  }

  private token(raw: string | undefined): string {
    const parsed = challengeTokenSchema.safeParse(raw);
    if (!parsed.success) throw challengeNotFound();
    return parsed.data;
  }

  private setCookie(res: Response, token: string): void {
    res.cookie(this.sessions.cookieName, token, this.sessions.cookieOptions());
  }

  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('adminLogin')
  @ApiOperation({
    summary:
      'Superadmin email + password -> push approval request (number shown here, typed on the phone)',
  })
  login(
    @Body(new ZodValidationPipe(adminLoginSchema)) body: AdminLoginInput,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminLoginResponse> {
    assertAllowedOrigin(req, this.allowedOrigins);
    return this.adminAuth.login(body.email, body.password, ctx);
  }

  @Get('auth/challenge-status/:id')
  @AuthRateLimit('adminChallengeStatus')
  @ApiHeader({ name: CHALLENGE_TOKEN_HEADER, required: true })
  @ApiOperation({
    summary: 'Poll the approval; approved -> session cookie (once)',
  })
  async status(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @Headers(CHALLENGE_TOKEN_HEADER) token: string | undefined,
    @Ctx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminChallengeStatus> {
    const result = await this.adminAuth.status(
      params.id,
      this.token(token),
      ctx,
    );
    if (result.sessionToken) this.setCookie(res, result.sessionToken);
    return result.body;
  }

  @Delete('auth/challenge-status/:id')
  @AuthRateLimit('adminChallengeStatus')
  @ApiHeader({ name: CHALLENGE_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'Cancel the waiting approval ("Back to sign in")' })
  cancel(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @Headers(CHALLENGE_TOKEN_HEADER) token: string | undefined,
    @Req() req: Request,
  ): Promise<{ status: string }> {
    assertAllowedOrigin(req, this.allowedOrigins);
    return this.adminAuth.cancel(params.id, this.token(token));
  }

  @Post('auth/challenge-status/:id/fallback')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('adminFallback')
  @ApiHeader({ name: CHALLENGE_TOKEN_HEADER, required: true })
  @ApiOperation({
    summary: 'No phone at hand: single-use recovery code -> email OTP',
  })
  fallback(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @Headers(CHALLENGE_TOKEN_HEADER) token: string | undefined,
    @Body(new ZodValidationPipe(adminFallbackSchema)) body: AdminFallbackInput,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
  ): Promise<{ status: 'otp_required'; otpId: string; expiresIn: number }> {
    assertAllowedOrigin(req, this.allowedOrigins);
    return this.adminAuth.fallbackStart(
      params.id,
      this.token(token),
      body.recoveryCode,
      ctx,
    );
  }

  @Post('auth/challenge-status/:id/fallback/verify')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('adminFallback')
  @ApiHeader({ name: CHALLENGE_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'Email OTP of the fallback -> session cookie' })
  async fallbackVerify(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @Headers(CHALLENGE_TOKEN_HEADER) token: string | undefined,
    @Body(new ZodValidationPipe(adminFallbackVerifySchema))
    body: AdminFallbackVerifyInput,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ status: 'approved'; session: AdminSessionInfo }> {
    assertAllowedOrigin(req, this.allowedOrigins);
    const result = await this.adminAuth.fallbackVerify(
      params.id,
      this.token(token),
      body.otpId,
      body.code,
      ctx,
    );
    this.setCookie(res, result.sessionToken);
    return { status: 'approved', session: result.body };
  }

  // ------------------------------------------------- signed-in console ----

  @Get('me')
  @AdminOnly()
  @ApiOperation({ summary: 'Current admin, session timing and CSRF token' })
  me(@CurrentAdminSession() session: AdminSessionContext): AdminSessionInfo {
    return this.adminAuth.info(session);
  }

  @Get('auth/session')
  @AdminOnly()
  @AdminPeek()
  @ApiOperation({
    summary:
      'Session timing for the idle warning (does not extend the session)',
  })
  session(
    @CurrentAdminSession() session: AdminSessionContext,
  ): AdminSessionInfo {
    return this.adminAuth.info(session);
  }

  @Post('auth/keepalive')
  @HttpCode(HttpStatus.OK)
  @AdminOnly()
  @ApiOperation({ summary: '"Stay signed in": extends the idle timeout' })
  keepalive(
    @CurrentAdminSession() session: AdminSessionContext,
  ): AdminSessionInfo {
    return this.adminAuth.info(session);
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AdminOnly()
  @ApiOperation({ summary: 'Sign out (session revoked, cookie cleared)' })
  async logout(
    @CurrentAdminSession() session: AdminSessionContext,
    @Ctx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.adminAuth.logout(session, ctx);
    res.clearCookie(this.sessions.cookieName, this.sessions.cookieOptions());
  }

  @Post('auth/reauth')
  @HttpCode(HttpStatus.OK)
  @AdminOnly()
  @AuthRateLimit('adminReauth')
  @ApiOperation({
    summary: 'Start a push re-approval for sensitive actions (valid 5 min)',
  })
  reauth(
    @CurrentAdminSession() session: AdminSessionContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{
    challengeId: string;
    number: string;
    expiresIn: number;
    expiresAt: string;
  }> {
    return this.adminAuth.reauthStart(session, ctx);
  }

  @Get('auth/reauth/:id')
  @AdminOnly()
  @AdminPeek()
  @ApiOperation({ summary: 'Poll the re-approval' })
  reauthStatus(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @CurrentAdminSession() session: AdminSessionContext,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminReauthStatus> {
    return this.adminAuth.reauthStatus(session, params.id, ctx);
  }
}
