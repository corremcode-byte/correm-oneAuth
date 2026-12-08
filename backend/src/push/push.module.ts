import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChallengeStore } from '../challenges/challenge.store.js';
import type { Env } from '../config/env.schema.js';
import { PUSH_QUEUE } from '../notifications/queues.js';
import { parseRedisUrl } from '../redis/redis-url.js';
import { createPushGateways, PUSH_GATEWAYS } from './push.gateways.js';
import { PushProcessor } from './push.processor.js';
import { PushService } from './push.service.js';

/** API side: producer only (fail-fast connection, like the email queue). */
@Module({
  imports: [
    BullModule.registerQueueAsync({
      name: PUSH_QUEUE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: {
          ...parseRedisUrl(config.get('REDIS_URL', { infer: true })),
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 3_000,
        },
      }),
    }),
  ],
  providers: [PushService],
  exports: [PushService],
})
export class PushModule {}

/** Worker side: sends through FCM / APNs. */
@Module({
  imports: [BullModule.registerQueue({ name: PUSH_QUEUE })],
  providers: [
    PushProcessor,
    ChallengeStore,
    {
      provide: PUSH_GATEWAYS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createPushGateways(config),
    },
  ],
})
export class PushWorkerModule {}
