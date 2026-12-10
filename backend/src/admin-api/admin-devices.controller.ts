import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdminOnly,
  RequireReauth,
} from '../admin-session/admin-session.guard.js';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  adminRevokeDeviceSchema,
  type AdminRevokeDeviceInput,
  deviceIdParamSchema,
} from '../devices/devices.schemas.js';
import { type DeviceView, DevicesService } from '../devices/devices.service.js';
import { userIdParamSchema } from './admin.schemas.js';

/**
 * Superadmin device management (doc 4.11: view per user, revoke, last seen,
 * platform, attestation status). Phase 6: web admin session only; revoking
 * needs a fresh push re-approval (doc 9.9).
 */
@ApiTags('admin')
@Controller('admin')
@AdminOnly()
@AuthRateLimit('admin')
export class AdminDevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get('users/:id/devices')
  @ApiOperation({ summary: "List a user's devices (active and revoked)" })
  async list(
    @Param(new ZodValidationPipe(userIdParamSchema)) params: { id: string },
  ): Promise<{ devices: DeviceView[] }> {
    return { devices: await this.devices.listForAdmin(params.id) };
  }

  @Post('devices/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequireReauth()
  @ApiOperation({
    summary:
      'Revoke a device remotely (tokens off, user emailed, phone wipes on reconnect)',
  })
  revoke(
    @Param(new ZodValidationPipe(deviceIdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(adminRevokeDeviceSchema))
    body: AdminRevokeDeviceInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<DeviceView> {
    return this.devices.adminRevoke(auth.userId, params.id, body.reason, ctx);
  }
}
