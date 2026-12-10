/**
 * Database seed (`npm run seed`). Idempotent: run it any number of times.
 *
 * - creates the single security_policies row with the doc defaults (if none);
 * - creates one superadmin from SEED_SUPERADMIN_EMAIL / SEED_SUPERADMIN_PASSWORD
 *   (backend/.env) if that email does not exist yet.
 *
 * Logic lives in src/seed/run-seed.ts (unit tested). The password is checked
 * against the password policy and NEVER logged.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { EnvValidationError, validateEnv } from '../src/config/env.schema.js';
import { loadEnvFile } from '../src/config/load-env.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PG_SESSION_OPTIONS } from '../src/prisma/prisma.service.js';
import { runSeed } from '../src/seed/run-seed.js';

async function main(): Promise<void> {
  loadEnvFile();
  const env = validateEnv(process.env);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: env.DATABASE_URL,
      options: PG_SESSION_OPTIONS,
    }),
  });
  try {
    await runSeed(prisma, env, (line) => console.log(line));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Error messages here never contain secret values (env errors name the
  // variable only; policy errors name the rule only).
  const message =
    error instanceof EnvValidationError || error instanceof Error
      ? error.message
      : String(error);
  console.error('Seed failed:', message);
  process.exit(1);
});
