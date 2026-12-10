import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AdminSessionModule } from '../admin-session/admin-session.module.js';
import { ChallengesModule } from '../challenges/challenges.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { RecoveryModule } from '../recovery/recovery.module.js';
import { AdminAuthController } from './admin-auth.controller.js';
import { AdminAuthService } from './admin-auth.service.js';

/** Phase 6: web admin sign-in (password + push approval) and re-approval. */
@Module({
  imports: [
    AccountsModule,
    AdminSessionModule,
    ChallengesModule,
    NotificationsModule,
    RecoveryModule,
  ],
  controllers: [AdminAuthController],
  providers: [AdminAuthService],
})
export class AdminAuthModule {}
