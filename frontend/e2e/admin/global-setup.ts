import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BACKEND_DIR, backendEnv, STITCH_COMPARE_DIR, withDb } from './support';

/**
 * Fails fast when the real backend or the dev phone is missing. DEV ONLY:
 * resets the protections that repeated test runs trip on purpose - the admin
 * sign-in / challenge-creation rate-limit counters and the "3 denials in
 * 15 min -> 15 min lock" of the seed superadmin (the deny test runs every
 * time) - in the dev Valkey and dev database.
 */
export default async function globalSetup(): Promise<void> {
  const healthy = await fetch('http://localhost:4710/health')
    .then((res) => res.ok)
    .catch(() => false);
  if (!healthy) {
    throw new Error(
      'The backend API is not running on http://localhost:4710 (cd backend && npm run dev).',
    );
  }
  if (!existsSync(join(BACKEND_DIR, '.dev-device.json'))) {
    throw new Error('No dev phone yet: cd backend && npm run dev:approve -- enroll');
  }
  mkdirSync(STITCH_COMPARE_DIR, { recursive: true });

  const env = backendEnv();
  if (env.NODE_ENV !== 'development' || !env.REDIS_URL) return;
  const require = createRequire(join(BACKEND_DIR, 'package.json'));
  const { Redis } = require('ioredis') as {
    Redis: new (
      url: string,
      o: object,
    ) => {
      scan(cursor: string, ...args: Array<string | number>): Promise<[string, string[]]>;
      del(...keys: string[]): Promise<number>;
      quit(): Promise<unknown>;
    };
  };
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  try {
    for (const pattern of ['rl:{auth:adminLogin:*', 'rl:{challenge-create:*', 'chdeny:*']) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
        if (keys.length > 0) await redis.del(...keys);
        cursor = next;
      } while (cursor !== '0');
    }
  } finally {
    await redis.quit();
  }
  await withDb(async (db) => {
    await db.query(
      `UPDATE users SET locked_until = NULL, failed_login_count = 0 WHERE lower(email) = lower($1)`,
      [env.SEED_SUPERADMIN_EMAIL ?? ''],
    );
  });
}
