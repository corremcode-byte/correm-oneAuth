import { execSync } from 'node:child_process';
import { Redis } from 'ioredis';
import { prepareTestEnv } from './test-env.js';

const START_INFRA_HINT =
  'Start the dev infrastructure first (repo root): docker compose --env-file backend/.env up -d';

/**
 * Runs once before the e2e suite:
 * 1. switch to the isolated test DB / Redis (with safety guards)
 * 2. apply all migrations to oneauth_test
 * 3. flush the test Redis logical DB
 */
export default async function globalSetup(): Promise<void> {
  prepareTestEnv();

  try {
    execSync('npx prisma migrate deploy', {
      env: process.env,
      stdio: 'pipe',
      timeout: 60_000,
    });
  } catch (error) {
    const output = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
    // Prisma error codes (e.g. P1001 = cannot reach DB) carry no credentials.
    const code = /\bP\d{4}\b/.exec(output)?.[0] ?? 'unknown';
    // `cause` keeps the original failure for debugging. Prisma messages name
    // host/port/user at most, never the password (local test output only).
    throw new Error(
      `e2e setup: could not migrate the test database (Prisma ${code}). ${START_INFRA_HINT}`,
      { cause: error },
    );
  }

  const redis = new Redis(process.env.REDIS_URL as string, {
    lazyConnect: true,
    connectTimeout: 3_000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  try {
    await redis.connect();
    await redis.flushdb();
  } catch {
    throw new Error(
      `e2e setup: test Redis is not reachable. ${START_INFRA_HINT}`,
    );
  } finally {
    redis.disconnect();
  }
}
