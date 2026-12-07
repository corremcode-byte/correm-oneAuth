import {
  Global,
  Inject,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../config/env.schema.js';

/** Injection token for the shared Valkey/Redis client (commands, not BullMQ). */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

export function createRedisClient(url: string, logger: Logger): Redis {
  const client = new Redis(url, {
    // Fail fast instead of queueing commands while disconnected, so /health
    // reports "down" immediately and requests do not hang.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3_000,
    retryStrategy: (attempt: number) => Math.min(attempt * 500, 5_000),
  });

  // Log state changes once (not on every retry) and never log the URL:
  // it contains the password.
  let lastState: 'up' | 'down' | undefined;
  client.on('ready', () => {
    if (lastState !== 'up') logger.log('Redis connection ready');
    lastState = 'up';
  });
  client.on('error', (error: Error) => {
    if (lastState !== 'down') {
      logger.error(`Redis connection error: ${error.name}`);
    }
    lastState = 'down';
  });
  return client;
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): Redis =>
        createRedisClient(
          config.get('REDIS_URL', { infer: true }),
          new Logger('Redis'),
        ),
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status !== 'end') {
      await this.redis.quit().catch(() => this.redis.disconnect());
    }
  }
}
