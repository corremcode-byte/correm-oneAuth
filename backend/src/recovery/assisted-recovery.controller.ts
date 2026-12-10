import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdminOnly,
  RequireReauth,
} from '../admin-session/admin-session.guard.js';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { DeviceSignatureGuard } from '../devices/device-signature.guard.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  type AdminRecoveryListQuery,
  adminRecoveryListQuerySchema,
  cancelTokenBodySchema,
  recoveryDecisionSchema,
  type RecoveryDecisionInput,
  recoveryRequestIdParamSchema,
  recoveryRequestSchema,
  type RecoveryRequestInput,
} from './assisted-recovery.schemas.js';
import {
  AssistedRecoveryService,
  type RecoveryRequestAdminView,
  type RecoveryRequestUserView,
} from './assisted-recovery.service.js';
import {
  CANCEL_PAGE_CSP,
  CANCEL_PAGE_SCRIPT,
  renderCancelPage,
} from './cancel-page.js';
import {
  RECOVERY_CODE_COUNT,
  RecoveryCodesService,
} from './recovery-codes.service.js';

/** At or below this many unused codes the app shows a warning. */
export const LOW_RECOVERY_CODES = 2;

/** Anonymous side of assisted recovery (doc 4.8). */
@ApiTags('auth')
@Controller('auth/recovery')
export class AssistedRecoveryController {
  constructor(private readonly recovery: AssistedRecoveryService) {}

  @Post('request')
  @HttpCode(HttpStatus.ACCEPTED)
  @AuthRateLimit('recoveryRequest')
  @ApiOperation({
    summary:
      'Ask a superadmin for account recovery (no device, no recovery code). Always the same answer.',
  })
  request(
    @Body(new ZodValidationPipe(recoveryRequestSchema))
    body: RecoveryRequestInput,
    @Ctx() ctx: RequestContext,
  ): { status: 'request_received' } {
    const { status } = this.recovery.request(body, ctx);
    return { status };
  }

  @Get('cancel')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Security-Policy', CANCEL_PAGE_CSP)
  @ApiOperation({
    summary:
      'Landing page of the email cancel link (shows a form; never changes anything)',
  })
  cancelPage(): string {
    return renderCancelPage('form');
  }

  @Get('cancel.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  @ApiOperation({
    summary: 'Script of the cancel page (same origin, CSP-safe)',
  })
  cancelScript(): string {
    return CANCEL_PAGE_SCRIPT;
  }

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Security-Policy', CANCEL_PAGE_CSP)
  @AuthRateLimit('recoveryCancel')
  @ApiOperation({
    summary: 'Cancel a recovery request with the token from the email',
  })
  async cancel(
    @Body() body: unknown,
    @Ctx() ctx: RequestContext,
  ): Promise<string> {
    const parsed = cancelTokenBodySchema.safeParse(body);
    const result = parsed.success
      ? await this.recovery.cancelByToken(parsed.data.token.trim(), ctx)
      : 'not_open';
    return renderCancelPage(result);
  }
}

/** The signed-in user's view: recovery codes status + open requests. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeRecoveryController {
  constructor(
    private readonly recovery: AssistedRecoveryService,
    private readonly recoveryCodes: RecoveryCodesService,
  ) {}

  @Get('recovery-codes/status')
  @UseGuards(AccessTokenGuard)
  @AuthRateLimit('me')
  @ApiOperation({
    summary: 'How many unused recovery codes are left (low warning at <= 2)',
  })
  async recoveryCodesStatus(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ remaining: number; total: number; low: boolean }> {
    const remaining = await this.recoveryCodes.countUnused(auth.userId);
    return {
      remaining,
      total: RECOVERY_CODE_COUNT,
      low: remaining <= LOW_RECOVERY_CODES,
    };
  }

  @Get('recovery-requests')
  @UseGuards(AccessTokenGuard)
  @AuthRateLimit('me')
  @ApiOperation({
    summary:
      'Assisted-recovery requests for my account (security alert on my phones)',
  })
  async recoveryRequests(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ requests: RecoveryRequestUserView[] }> {
    return { requests: await this.recovery.listForUser(auth.userId) };
  }

  @Post('recovery-requests/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard)
  @AuthRateLimit('deviceSensitive')
  @ApiOperation({
    summary: '"This wasn\'t me": cancel a recovery request (device-signed)',
  })
  cancel(
    @Param(new ZodValidationPipe(recoveryRequestIdParamSchema))
    params: { id: string },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{ status: 'cancelled' }> {
    return this.recovery.cancelByDevice(auth, params.id, ctx);
  }
}

/**
 * Superadmin side (doc 4.11 "Recovery: approve assisted recovery requests").
 * Phase 6: web admin session only; approve / reject need a fresh push
 * re-approval (doc 9.9).
 */
@ApiTags('admin')
@Controller('admin/recovery-requests')
@AdminOnly()
@AuthRateLimit('admin')
export class AdminRecoveryController {
  constructor(private readonly recovery: AssistedRecoveryService) {}

  @Get()
  @ApiOperation({ summary: 'List assisted-recovery requests' })
  list(
    @Query(new ZodValidationPipe(adminRecoveryListQuerySchema))
    query: AdminRecoveryListQuery,
  ): Promise<{ items: RecoveryRequestAdminView[]; nextCursor: string | null }> {
    return this.recovery.adminList(query);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequireReauth()
  @ApiOperation({
    summary:
      'Approve after the safety delay: mails the user a one-time recovery ticket',
  })
  approve(
    @Param(new ZodValidationPipe(recoveryRequestIdParamSchema))
    params: { id: string },
    @Body(new ZodValidationPipe(recoveryDecisionSchema))
    body: RecoveryDecisionInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<RecoveryRequestUserView> {
    return this.recovery.approve(auth, params.id, body.notes, ctx);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequireReauth()
  @ApiOperation({ summary: 'Reject (or withdraw an approval)' })
  reject(
    @Param(new ZodValidationPipe(recoveryRequestIdParamSchema))
    params: { id: string },
    @Body(new ZodValidationPipe(recoveryDecisionSchema))
    body: RecoveryDecisionInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<RecoveryRequestUserView> {
    return this.recovery.reject(auth, params.id, body.notes, ctx);
  }
}
