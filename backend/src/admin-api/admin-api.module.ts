import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AdminSessionModule } from '../admin-session/admin-session.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { DevicesModule } from '../devices/devices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import { AdminDevicesController } from './admin-devices.controller.js';
import { AdminController } from './admin.controller.js';
import { AdminConsoleService } from './admin-console.service.js';
import { AdminUsersService } from './admin-users.service.js';

/** Interfaces layer for the web admin (doc 7.6 `admin-api`). */
@Module({
  imports: [
    AccountsModule,
    AdminSessionModule,
    DevicesModule,
    NotificationsModule,
    PoliciesModule,
    TokensModule,
  ],
  controllers: [AdminController, AdminDevicesController],
  providers: [AdminUsersService, AdminConsoleService],
})
export class AdminApiModule {}
