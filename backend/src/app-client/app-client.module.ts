import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PoliciesModule } from '../policies/policies.module.js';
import { AppConfigController } from './app-config.controller.js';
import { AppVersionGuard } from './app-version.guard.js';

/** Phase 7: mobile app bootstrap config + force update on every request. */
@Module({
  imports: [PoliciesModule],
  controllers: [AppConfigController],
  providers: [{ provide: APP_GUARD, useClass: AppVersionGuard }],
})
export class AppClientModule {}
