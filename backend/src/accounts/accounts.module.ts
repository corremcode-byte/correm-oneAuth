import { Module } from '@nestjs/common';
import { ChallengesModule } from '../challenges/challenges.module.js';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { DevicesModule } from '../devices/devices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { AssistedRecoveryModule } from '../recovery/assisted-recovery.module.js';
import { RecoveryModule } from '../recovery/recovery.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import { ActionTokensService } from './action-tokens.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { LockoutService } from './lockout.service.js';
import { MeController } from './me.controller.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';

/** Accounts & Auth (B1). */
@Module({
  imports: [
    ChallengesModule,
    CredentialsModule,
    DevicesModule,
    NotificationsModule,
    PoliciesModule,
    RecoveryModule,
    AssistedRecoveryModule,
    TokensModule,
  ],
  controllers: [AuthController, MeController],
  providers: [
    AuthService,
    PasswordService,
    OtpService,
    LockoutService,
    ActionTokensService,
  ],
  exports: [ActionTokensService, LockoutService, AuthService, OtpService],
})
export class AccountsModule {}
