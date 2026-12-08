import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { AuditModule } from './audit/audit.module.js';
import { validateEnv, type Env } from './config/env.schema.js';
import { buildLoggerParams } from './logging/logger.config.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { NotificationsWorkerModule } from './notifications/notifications.module.js';
import { PushWorkerModule } from './push/push.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { parseRedisUrl } from './redis/redis-url.js';
import { RedisModule } from './redis/redis.module.js';

/**
 * Background worker process (`npm run worker`): email + push delivery and maintenance
 * jobs. No HTTP server. Runs as a separate process so slow SMTP or cron work
 * never blocks API requests.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      ignoreEnvFile: true,
      validate: validateEnv,
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        buildLoggerParams({
          NODE_ENV: config.get('NODE_ENV', { infer: true }),
          LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
        }),
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: parseRedisUrl(config.get('REDIS_URL', { infer: true })),
        prefix: 'oneauth',
      }),
    }),
    PrismaModule,
    RedisModule,
    AuditModule,
    NotificationsWorkerModule,
    PushWorkerModule,
    MaintenanceModule,
  ],
})
export class WorkerModule {}
