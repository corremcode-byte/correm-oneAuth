import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export type DependencyStatus =
  | { status: 'up'; latencyMs: number }
  | { status: 'down'; latencyMs: number; error: 'timeout' | 'unreachable' };

export interface HealthReport {
  status: 'ok' | 'error';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
  uptimeSeconds: number;
  timestamp: string;
}

/** Max time a single dependency check may take before it counts as down. */
export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

class CheckTimeoutError extends Error {}

/**
 * Checks PostgreSQL and Valkey/Redis. Errors are reduced to a generic reason
 * ("timeout" | "unreachable") so hosts, ports or credentials never leak.
 */
@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async check(): Promise<HealthReport> {
    const [database, redis] = await Promise.all([
      this.probe(() => this.prisma.$queryRaw`SELECT 1`),
      this.probe(() => this.redis.ping()),
    ]);
    return {
      status:
        database.status === 'up' && redis.status === 'up' ? 'ok' : 'error',
      checks: { database, redis },
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  private async probe(fn: () => Promise<unknown>): Promise<DependencyStatus> {
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new CheckTimeoutError()),
            HEALTH_CHECK_TIMEOUT_MS,
          );
        }),
      ]);
      return { status: 'up', latencyMs: elapsed(started) };
    } catch (error) {
      return {
        status: 'down',
        latencyMs: elapsed(started),
        error: error instanceof CheckTimeoutError ? 'timeout' : 'unreachable',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}
