import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { hitFixedWindow } from './fixed-window.js';

/** Not exported by @nestjs/throttler's public entry point, so derive it. */
type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

/**
 * Valkey-backed storage for @nestjs/throttler (global per-IP limit), shared by
 * all API instances. The community Redis storage package does not support
 * NestJS 12, so this is our own (doc B12).
 *
 * If Valkey is unreachable the GLOBAL limit fails open (logged once): auth
 * endpoints are additionally protected by AuthRateLimitGuard, which fails
 * closed.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private warned = false;

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    try {
      const result = await hitFixedWindow(
        this.redis,
        `throttle:${throttlerName}:${key}`,
        ttl,
        limit,
        blockDuration,
      );
      this.warned = false;
      return {
        totalHits: result.hits,
        timeToExpire: Math.ceil(result.windowMsLeft / 1000),
        isBlocked: result.blocked,
        timeToBlockExpire: Math.ceil(result.blockMsLeft / 1000),
      };
    } catch (error) {
      if (!this.warned) {
        this.logger.warn(
          `Rate-limit storage unavailable, global limit not enforced: ${error instanceof Error ? error.name : 'error'}`,
        );
        this.warned = true;
      }
      return {
        totalHits: 0,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
