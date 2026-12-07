import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { parseRedisUrl } from '../redis/redis-url.js';
import { EmailProcessor } from './email.processor.js';
import { createEmailTransport, EMAIL_TRANSPORT } from './email-transport.js';
import { NotificationsService } from './notifications.service.js';
import { EMAIL_QUEUE } from './queues.js';

/**
 * API side: producer only. The queue connection fails fast (no offline queue)
 * so a request never hangs when Valkey is down.
 */
@Module({
  imports: [
    BullModule.registerQueueAsync({
      name: EMAIL_QUEUE,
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
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}

/** Worker side: consumes the email queue and sends through the transport. */
@Module({
  imports: [BullModule.registerQueue({ name: EMAIL_QUEUE })],
  providers: [
    EmailProcessor,
    {
      provide: EMAIL_TRANSPORT,
      inject: [ConfigService],
      useFactory: createEmailTransport,
    },
  ],
})
export class NotificationsWorkerModule {}
