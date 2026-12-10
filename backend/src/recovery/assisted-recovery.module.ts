import { Module } from '@nestjs/common';
import { AdminSessionModule } from '../admin-session/admin-session.module.js';
import { DevicesModule } from '../devices/devices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import {
  AdminRecoveryController,
  AssistedRecoveryController,
  MeRecoveryController,
} from './assisted-recovery.controller.js';
import { AssistedRecoveryService } from './assisted-recovery.service.js';
import { RecoveryModule } from './recovery.module.js';

/** Phase 5: superadmin-assisted recovery + recovery-code status (doc 4.8). */
@Module({
  imports: [
    AdminSessionModule,
    RecoveryModule,
    DevicesModule,
    TokensModule,
    PoliciesModule,
    NotificationsModule,
  ],
  controllers: [
    AssistedRecoveryController,
    MeRecoveryController,
    AdminRecoveryController,
  ],
  providers: [AssistedRecoveryService],
  exports: [AssistedRecoveryService],
})
export class AssistedRecoveryModule {}
