import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { Authenticated } from '../common/auth/roles.guard.js';
import { ApiError } from '../common/errors.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { AttestationGateGuard } from '../devices/attestation-gate.guard.js';
import { DeviceSignatureGuard } from '../devices/device-signature.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import { RecoveryCodesService } from '../recovery/recovery-codes.service.js';

export interface MeView {
  id: string;
  email: string;
  name: string | null;
  role: string;
  status: string;
  emailVerifiedAt: string | null;
  passwordChangedAt: string | null;
  createdAt: string;
  currentDeviceId: string;
  unusedRecoveryCodes: number;
}

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Authenticated()
  @AuthRateLimit('me')
  @ApiOperation({ summary: 'Current user' })
  async me(@CurrentAuth() auth: AuthContext): Promise<MeView> {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
    });
    if (!user) throw ApiError.unauthenticated();
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null,
      createdAt: user.createdAt.toISOString(),
      currentDeviceId: auth.deviceId,
      unusedRecoveryCodes: await this.recoveryCodes.countUnused(user.id),
    };
  }

  @Post('recovery-codes')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard, AttestationGateGuard)
  @AuthRateLimit('recoveryCodes')
  @ApiOperation({
    summary:
      'Generate a new set of 10 recovery codes (old unused codes stop working). Shown once.',
  })
  async regenerateRecoveryCodes(
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{ recoveryCodes: string[] }> {
    const codes = await this.recoveryCodes.generate(auth.userId);
    await this.audit.record({
      eventType: AuditEvent.RECOVERY_CODES_GENERATED,
      result: 'success',
      actorType: 'user',
      actorId: auth.userId,
      deviceId: auth.deviceId,
      ctx,
      metadata: { count: codes.length, trigger: 'user_request' },
    });
    return { recoveryCodes: codes };
  }
}
