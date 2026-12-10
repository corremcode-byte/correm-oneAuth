import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import { BackupsController } from './backups.controller.js';
import { BackupsService } from './backups.service.js';

/** Backup Store (B5): end-to-end encrypted vault backups. */
@Module({
  // PoliciesModule: AttestationGateGuard (final phase) reads the attestation mode.
  imports: [DevicesModule, TokensModule, NotificationsModule, PoliciesModule],
  controllers: [BackupsController],
  providers: [BackupsService],
  exports: [BackupsService],
})
export class BackupsModule {}
