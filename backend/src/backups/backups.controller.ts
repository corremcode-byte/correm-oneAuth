import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentAuth } from '../common/auth/auth-context.js';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AttestationGateGuard } from '../devices/attestation-gate.guard.js';
import { DeviceSignatureGuard } from '../devices/device-signature.guard.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.interceptor.js';
import {
  backupVersionParamSchema,
  uploadBackupSchema,
  type UploadBackupInput,
} from './backups.schemas.js';
import {
  type BackupList,
  BackupsService,
  type BackupView,
  type UploadResult,
} from './backups.service.js';

/**
 * Encrypted backups (B5, doc 4.7 / 9.8). Everything that writes, deletes or
 * downloads ciphertext is device-signed (registered phone + biometric); the
 * metadata list and the "restored" audit marker need the access token only.
 */
@ApiTags('backups')
@ApiBearerAuth()
@Controller('backups')
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  @Put()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard, AttestationGateGuard)
  @AuthRateLimit('backupUpload')
  @ApiOperation({
    summary:
      'Upload a new encrypted backup version (device-signed). baseVersion mismatch -> 409.',
  })
  upload(
    @Body(new ZodValidationPipe(uploadBackupSchema)) body: UploadBackupInput,
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<UploadResult> {
    return this.backups.upload(
      { userId: auth.userId, deviceId: auth.deviceId },
      body,
      ctx,
    );
  }

  @Get()
  @UseGuards(AccessTokenGuard, AttestationGateGuard)
  @AuthRateLimit('backupRead')
  @ApiOperation({
    summary: 'List my backup versions (metadata only, no ciphertext)',
  })
  list(@CurrentAuth() auth: AuthContext): Promise<BackupList> {
    return this.backups.list(auth.userId);
  }

  @Get('latest')
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard, AttestationGateGuard)
  @AuthRateLimit('backupDownload')
  @ApiOperation({
    summary: 'Download the latest backup (device-signed, rate limited, audited)',
  })
  latest(
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<BackupView> {
    return this.backups.download(
      { userId: auth.userId, deviceId: auth.deviceId },
      null,
      ctx,
    );
  }

  @Get(':version')
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard, AttestationGateGuard)
  @AuthRateLimit('backupDownload')
  @ApiOperation({
    summary:
      'Download one backup version (device-signed, rate limited, audited)',
  })
  byVersion(
    @Param(new ZodValidationPipe(backupVersionParamSchema))
    params: { version: number },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<BackupView> {
    return this.backups.download(
      { userId: auth.userId, deviceId: auth.deviceId },
      params.version,
      ctx,
    );
  }

  @Post(':version/restored')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AccessTokenGuard, AttestationGateGuard)
  @AuthRateLimit('backupRead')
  @ApiOperation({
    summary: 'Report a successful restore of this version (audit only)',
  })
  async restored(
    @Param(new ZodValidationPipe(backupVersionParamSchema))
    params: { version: number },
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<void> {
    await this.backups.markRestored(
      { userId: auth.userId, deviceId: auth.deviceId },
      params.version,
      ctx,
    );
  }

  @Delete()
  @UseGuards(AccessTokenGuard, DeviceSignatureGuard, AttestationGateGuard)
  @AuthRateLimit('backupDelete')
  @ApiOperation({
    summary: 'Delete ALL my backups (turn backup off; device-signed)',
  })
  deleteAll(
    @CurrentAuth() auth: AuthContext,
    @Ctx() ctx: RequestContext,
  ): Promise<{ deleted: number }> {
    return this.backups.deleteAll(
      { userId: auth.userId, deviceId: auth.deviceId },
      ctx,
    );
  }
}
