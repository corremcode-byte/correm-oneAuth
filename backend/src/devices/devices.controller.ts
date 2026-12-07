import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { Authenticated } from '../common/auth/roles.guard.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import { DeviceSignatureGuard } from './device-signature.guard.js';
import {
  deviceIdParamSchema,
  registerDeviceSchema,
  type RegisterDeviceInput,
} from './devices.schemas.js';
import {
  type DeviceView,
  DevicesService,
  type RegisterDeviceResult,
} from './devices.service.js';

@ApiTags('devices')
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @AuthRateLimit('deviceRegister')
  @ApiOperation({
    summary:
      'Register this phone (registration ticket + P-256 key + signature over the nonce)',
  })
  register(
    @Body(new ZodValidationPipe(registerDeviceSchema))
    body: RegisterDeviceInput,
    @Ctx() ctx: RequestContext,
  ): Promise<RegisterDeviceResult> {
    return this.devices.register(body, ctx);
  }

  @Get()
  @Authenticated()
  @AuthRateLimit('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List my devices' })
  async list(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ devices: DeviceView[] }> {
    return { devices: await this.devices.list(auth.userId) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard)
  @AuthRateLimit('deviceSensitive')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove one of my devices (device-signed request)' })
  async revoke(
    @Param(new ZodValidationPipe(deviceIdParamSchema)) params: { id: string },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<void> {
    await this.devices.revoke(
      auth.userId,
      params.id,
      'removed_by_user',
      ctx,
      auth.deviceId,
    );
  }
}
