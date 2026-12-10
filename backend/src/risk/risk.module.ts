import { Global, Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { RiskService } from './risk.service.js';

/**
 * Phase 7 risk / abuse rules. Global so the auth, token, challenge and device
 * services can report events without new module imports (they inject it as
 * an optional dependency).
 */
@Global()
@Module({
  imports: [PoliciesModule, NotificationsModule],
  providers: [RiskService],
  exports: [RiskService],
})
export class RiskModule {}
