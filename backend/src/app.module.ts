import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AccountsModule } from './accounts/accounts.module.js';
import { AdminApiModule } from './admin-api/admin-api.module.js';
import { AdminAuthModule } from './admin-auth/admin-auth.module.js';
import { AppClientModule } from './app-client/app-client.module.js';
import { AuditModule } from './audit/audit.module.js';
import { BackupsModule } from './backups/backups.module.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { validateEnv, type Env } from './config/env.schema.js';
import { DevicesModule } from './devices/devices.module.js';
import { HealthModule } from './health/health.module.js';
import { KeysModule } from './keys/keys.module.js';
import { buildLoggerParams } from './logging/logger.config.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { parseRedisUrl } from './redis/redis-url.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { RedisModule } from './redis/redis.module.js';
import { RiskModule } from './risk/risk.module.js';

@Module({
  imports: [
    // process.env is loaded from backend/.env by main.ts (or the test setup)
    // before this module is imported; here it is validated and typed.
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
    // Global default limit per client IP, stored in Valkey (shared by all
    // instances). Auth endpoints add stricter per-IP / per-account / per-device
    // limits via @AuthRateLimit (rate-limit module).
    ThrottlerModule.forRootAsync({
      imports: [RateLimitModule],
      inject: [ConfigService, RedisThrottlerStorage],
      useFactory: (
        config: ConfigService<Env, true>,
        storage: RedisThrottlerStorage,
      ) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: config.get('RATE_LIMIT_TTL_SECONDS', { infer: true }) * 1000,
            limit: config.get('RATE_LIMIT_MAX', { infer: true }),
          },
        ],
      }),
    }),
    // Shared BullMQ connection settings; queues are registered by feature
    // modules (push, email, cleanup) in later phases.
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: parseRedisUrl(config.get('REDIS_URL', { infer: true })),
        prefix: 'oneauth',
      }),
    }),
    PrismaModule,
    RedisModule,
    HealthModule,
    // Phase 1: backend core
    AuditModule,
    RateLimitModule,
    KeysModule,
    AccountsModule,
    DevicesModule,
    AdminApiModule,
    AdminAuthModule,
    BackupsModule,
    // Phase 7: risk / abuse rules, force update + mobile bootstrap config
    RiskModule,
    AppClientModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
