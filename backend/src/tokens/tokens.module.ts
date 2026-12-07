import { Module } from '@nestjs/common';
import { AccessTokenGuard } from '../common/auth/access-token.guard.js';
import { RolesGuard } from '../common/auth/roles.guard.js';
import { KeysModule } from '../keys/keys.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { AccessTokenService } from './access-token.service.js';
import { RefreshTokenService } from './refresh-token.service.js';

@Module({
  imports: [KeysModule, PoliciesModule, NotificationsModule],
  providers: [
    AccessTokenService,
    RefreshTokenService,
    AccessTokenGuard,
    RolesGuard,
  ],
  exports: [
    AccessTokenService,
    RefreshTokenService,
    AccessTokenGuard,
    RolesGuard,
    KeysModule,
  ],
})
export class TokensModule {}
