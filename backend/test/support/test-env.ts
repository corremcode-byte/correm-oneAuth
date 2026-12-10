import { isTestDatabase } from '../../src/config/env.schema.js';
import { loadEnvFile } from '../../src/config/load-env.js';

/** Rate limit used by e2e tests so the 429 path can be exercised quickly. */
export const E2E_RATE_LIMIT_MAX = 20;

/** Holds the dev REDIS_URL seen before the first override (see below). */
const DEV_REDIS_URL_MARKER = 'ONEAUTH_E2E_DEV_REDIS_URL';

/**
 * Points the process at the ISOLATED test stores before any app code loads:
 * DATABASE_URL <- TEST_DATABASE_URL (db name must end in _test)
 * REDIS_URL    <- TEST_REDIS_URL    (must differ from the dev REDIS_URL)
 */
export function prepareTestEnv(): void {
  loadEnvFile();

  const testDb = process.env.TEST_DATABASE_URL;
  const testRedis = process.env.TEST_REDIS_URL;
  if (!testDb || !testRedis) {
    throw new Error(
      'TEST_DATABASE_URL and TEST_REDIS_URL must be set (backend/.env) to run e2e tests.',
    );
  }
  if (!isTestDatabase(testDb)) {
    throw new Error(
      'Refusing to run: TEST_DATABASE_URL must point to a database whose name ends with "_test".',
    );
  }
  // globalSetup runs this first and its process.env (already switched to the
  // test stores) is inherited by every test worker, which runs it again.
  // Remember the ORIGINAL dev REDIS_URL on the first call so the guard keeps
  // comparing against the dev value instead of the already-overridden one.
  process.env[DEV_REDIS_URL_MARKER] ??= process.env.REDIS_URL ?? '';
  if (testRedis === process.env[DEV_REDIS_URL_MARKER]) {
    throw new Error(
      'Refusing to run: TEST_REDIS_URL must differ from REDIS_URL (tests flush it).',
    );
  }

  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = testDb;
  process.env.REDIS_URL = testRedis;
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'silent';
  process.env.RATE_LIMIT_MAX = String(E2E_RATE_LIMIT_MAX);
  // Never contact Google from tests: specs inject their own status list.
  process.env.ATTESTATION_STATUS_URL = 'off';
}
