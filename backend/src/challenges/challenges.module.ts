import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { PushModule } from '../push/push.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import { AdminLoginApprovalService } from './admin-login-approval.service.js';
import { ApprovalFatigueService } from './approval-fatigue.service.js';
import { ChallengeResponseSignatureGuard } from './challenge-response.guard.js';
import { ChallengeStore } from './challenge.store.js';
import {
  ChallengesController,
  ChallengeStatusController,
} from './challenges.controller.js';
import { ChallengesService } from './challenges.service.js';

/** Challenge & Push Service (B4) + new-device approval glue (B3). */
@Module({
  imports: [
    DevicesModule,
    TokensModule,
    PoliciesModule,
    NotificationsModule,
    PushModule,
  ],
  controllers: [ChallengesController, ChallengeStatusController],
  providers: [
    ChallengesService,
    ChallengeStore,
    ApprovalFatigueService,
    AdminLoginApprovalService,
    ChallengeResponseSignatureGuard,
  ],
  exports: [ChallengesService, AdminLoginApprovalService],
})
export class ChallengesModule {}
