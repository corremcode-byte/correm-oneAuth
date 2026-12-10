import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { AdminSessionGuard } from './admin-session.guard.js';
import { AdminSessionService } from './admin-session.service.js';

/**
 * Phase 6: web admin session store + guard. Deliberately free of the
 * accounts / challenges modules so every admin controller can import it
 * without module cycles.
 */
@Module({
  imports: [PoliciesModule],
  providers: [AdminSessionService, AdminSessionGuard],
  exports: [AdminSessionService, AdminSessionGuard],
})
export class AdminSessionModule {}
