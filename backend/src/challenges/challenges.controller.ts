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
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  SIGNATURE_HEADERS,
  type SignedRequest,
} from '../devices/device-signature.guard.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import { AttestationGateGuard } from '../devices/attestation-gate.guard.js';
import { ChallengeResponseSignatureGuard } from './challenge-response.guard.js';
import type { ChallengeStatus, ChallengeView } from './challenge.types.js';
import {
  CHALLENGE_TOKEN_HEADER,
  challengeIdParamSchema,
  challengeResponseSchema,
  type ChallengeResponseInput,
  challengeTokenSchema,
} from './challenges.schemas.js';
import {
  challengeNotFound,
  ChallengesService,
  type ChallengeStatusResponse,
} from './challenges.service.js';

/**
 * Approving phone (B4). Reading requests (list / one request) needs only the
 * access token: it reveals no number and changes nothing, so the phone can
 * load it without a biometric prompt. Answering a request needs the access
 * token AND a device-signed body (hardware key + biometrics, single-use nonce).
 */
@ApiTags('challenges')
@Controller('challenges')
@ApiBearerAuth()
export class ChallengesController {
  constructor(private readonly challenges: ChallengesService) {}

  @Get('pending')
  @UseGuards(AccessTokenGuard)
  @AuthRateLimit('challengeRead')
  @ApiOperation({
    summary: 'Open sign-in requests for my account (pull fallback for push)',
  })
  async pending(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ challenges: ChallengeView[] }> {
    return { challenges: await this.challenges.listPending(auth.userId) };
  }

  @Get(':id')
  @UseGuards(AccessTokenGuard)
  @AuthRateLimit('challengeRead')
  @ApiOperation({
    summary:
      'Details of one request (app, location, browser, expiry; never the number)',
  })
  get(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<ChallengeView> {
    return this.challenges.getForUser(auth.userId, params.id, ctx);
  }

  @Post(':id/response')
  @HttpCode(HttpStatus.OK)
  // Body signature (one biometric prompt) instead of the header signature.
  @UseGuards(
    AccessTokenGuard,
    ChallengeResponseSignatureGuard,
    AttestationGateGuard,
  )
  @AuthRateLimit('challengeRespond')
  @ApiOperation({
    summary:
      'Approve (with the number) / deny / "this wasn\'t me", signed with the device key',
  })
  respond(
    @Param(new ZodValidationPipe(challengeIdParamSchema))
    params: { id: string },
    @Body(new ZodValidationPipe(challengeResponseSchema))
    body: ChallengeResponseInput,
    @CurrentAuth() auth: AuthContext,
    @Req() req: SignedRequest,
    @Ctx() ctx: RequestContext,
  ): Promise<{ id: string; status: ChallengeStatus }> {
    // The guard already verified the body signature with these two headers
    // and consumed the nonce; the service verifies it once more.
    const timestamp = req.headers[SIGNATURE_HEADERS.timestamp];
    const nonce = req.headers[SIGNATURE_HEADERS.nonce];
    return this.challenges.respond(
      { userId: auth.userId, deviceId: auth.deviceId },
      params.id,
      body,
      {
        timestamp: typeof timestamp === 'string' ? timestamp : '',
        nonce: typeof nonce === 'string' ? nonce : '',
      },
      ctx,
    );
  }
}

/**
 * Requester side of the new-device flow (doc 4.3): the new phone has no key
 * registered yet, so it polls with the single-purpose challenge token it got
 * from POST /auth/login (header, never in the URL: URLs end up in logs).
 */
@ApiTags('auth')
@Controller('auth/challenge-status')
export class ChallengeStatusController {
  constructor(private readonly challenges: ChallengesService) {}

  private token(raw: string | undefined): string {
    const parsed = challengeTokenSchema.safeParse(raw);
    if (!parsed.success) throw challengeNotFound();
    return parsed.data;
  }

  @Get()
  @AuthRateLimit('challengeStatus')
  @ApiHeader({ name: CHALLENGE_TOKEN_HEADER, required: true })
  @ApiOperation({
    summary:
      'New device: is my sign-in approved? (approved -> registration ticket, once)',
  })
  status(
    @Headers(CHALLENGE_TOKEN_HEADER) token: string | undefined,
    @Ctx() ctx: RequestContext,
  ): Promise<ChallengeStatusResponse> {
    return this.challenges.statusByPollToken(this.token(token), ctx);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit('challengeStatus')
  @ApiHeader({ name: CHALLENGE_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'New device: cancel my pending sign-in request' })
  cancel(
    @Headers(CHALLENGE_TOKEN_HEADER) token: string | undefined,
    @Ctx() ctx: RequestContext,
  ): Promise<{ status: ChallengeStatus }> {
    return this.challenges.cancelByPollToken(this.token(token), ctx);
  }
}
