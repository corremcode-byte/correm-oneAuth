import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { TokensModule } from '../tokens/tokens.module.js';
import { AdminController } from './admin.controller.js';
import { AdminUsersService } from './admin-users.service.js';

/** Interfaces layer for the web admin (doc 7.6 `admin-api`). */
@Module({
  imports: [AccountsModule, NotificationsModule, TokensModule],
  controllers: [AdminController],
  providers: [AdminUsersService],
})
export class AdminApiModule {}
