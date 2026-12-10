import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env.schema.js';
import { PrismaClient } from '../generated/prisma/client.js';

/** libpq startup options sent on every connection (see PrismaService). */
export const PG_SESSION_OPTIONS = '-c TimeZone=UTC';

/**
 * Prisma client for the whole app. Connects lazily (first query), so the API
 * can start while the database is down and report it via /health instead of
 * crash-looping.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        connectionTimeoutMillis: 3_000,
        // @prisma/adapter-pg reads timestamptz by replacing the offset with
        // +00:00, i.e. it assumes a UTC session. Force it, so a server whose
        // TimeZone is not UTC (seen: Asia/Calcutta) cannot shift every date
        // by hours against DB-side now() / defaults.
        options: PG_SESSION_OPTIONS,
      }),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
