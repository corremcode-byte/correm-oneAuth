import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads backend/.env into process.env using Node's built-in loader.
 * Already-set variables win (real environment > .env file), which is what
 * production deployments and the test setup rely on.
 * In production, configuration should come from the real environment /
 * secret manager; a .env file is still honoured if present.
 */
export function loadEnvFile(path = resolve(process.cwd(), '.env')): boolean {
  if (!existsSync(path)) {
    return false;
  }
  process.loadEnvFile(path);
  return true;
}
