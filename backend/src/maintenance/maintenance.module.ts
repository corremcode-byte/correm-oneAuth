import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { KeysModule } from '../keys/keys.module.js';
import { MAINTENANCE_QUEUE } from '../notifications/queues.js';
import { MaintenanceProcessor } from './maintenance.processor.js';
import { MaintenanceTasks } from './maintenance.tasks.js';

/** Worker-only module: scheduled maintenance jobs. */
@Module({
  imports: [BullModule.registerQueue({ name: MAINTENANCE_QUEUE }), KeysModule],
  providers: [MaintenanceTasks, MaintenanceProcessor],
})
export class MaintenanceModule {}
