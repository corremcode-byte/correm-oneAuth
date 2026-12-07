import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files by itself. Load backend/.env (if present)
// with Node's built-in loader. Variables that are already set in the
// environment are NOT overridden, so the test setup can point DATABASE_URL at
// the isolated test database.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // process.env (not env()) so that `prisma generate` works without a DB URL,
    // e.g. in CI. Commands that touch the DB still fail clearly if it is missing.
    url: process.env.DATABASE_URL ?? '',
  },
});
