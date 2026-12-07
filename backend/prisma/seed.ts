/**
 * Database seed (`npm run seed`).
 *
 * Phase 0 has no tables yet, so this only verifies the database connection.
 * Phase 1 adds idempotent seed data here (e.g. the single security_policies row).
 * Never seed real credentials or secrets.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (see backend/.env.example).');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
  try {
    await prisma.$queryRaw`SELECT 1`;
    console.log('Seed: database reachable. Nothing to seed yet (Phase 0).');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    'Seed failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});
