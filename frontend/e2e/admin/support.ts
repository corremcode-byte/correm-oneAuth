/// <reference lib="dom" />
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

/**
 * Real-backend e2e helpers. The API (backend, NODE_ENV=development) must run
 * on :4710 with the dev database; `npm run dev:approve -- enroll` must have
 * registered the software-key "phone" of the seed superadmin.
 * Secrets are read from backend/.env and never printed.
 */
export const BACKEND_DIR = join(import.meta.dirname, '..', '..', '..', 'backend');
export const STITCH_COMPARE_DIR = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'docs',
  'stitch-compare',
);
export const AUTH_STATE = join(import.meta.dirname, '..', '.auth', 'admin.json');

export function backendEnv(): Record<string, string> {
  const text = readFileSync(join(BACKEND_DIR, '.env'), 'utf8');
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m?.[1]) out[m[1]] = (m[2] ?? '').replace(/^"|"$/g, '');
  }
  return out;
}

export function adminCredentials(): { email: string; password: string } {
  const env = backendEnv();
  const email = env.SEED_SUPERADMIN_EMAIL;
  const password = env.SEED_SUPERADMIN_PASSWORD;
  if (!email || !password)
    throw new Error('SEED_SUPERADMIN_EMAIL / _PASSWORD missing in backend/.env');
  return { email, password };
}

/** The software-key "phone" answers the newest request (like the app would). */
export function phone(decision: { number?: string; deny?: boolean }): string {
  const args = ['tsx', 'scripts/dev-approve.ts', 'approve'];
  if (decision.deny) args.push('--deny');
  else if (decision.number) args.push('--number', decision.number);
  else args.push('--auto');
  return execFileSync('npx', args, {
    cwd: BACKEND_DIR,
    shell: true,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

/** pg client on the dev database (test data setup only). */
export async function withDb<T>(
  work: (db: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  }) => Promise<T>,
): Promise<T> {
  const require = createRequire(join(BACKEND_DIR, 'package.json'));
  const { Client } = require('pg') as {
    Client: new (o: { connectionString: string }) => {
      connect(): Promise<void>;
      end(): Promise<void>;
      query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
    };
  };
  const client = new Client({ connectionString: backendEnv().DATABASE_URL ?? '' });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Password -> big number -> the phone types it -> dashboard. */
export async function signIn(page: Page): Promise<void> {
  const { email, password } = adminCredentials();
  await page.goto('/login');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  // The admin login is rate limited (5 / minute per IP + account): when a
  // test run signs in often, wait for the window and try once more.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.getByRole('button', { name: 'Continue to verification' }).click();
    const outcome = await Promise.race([
      page
        .getByTestId('login-number')
        .waitFor()
        .then(() => 'number' as const),
      page
        .getByRole('alert')
        .waitFor()
        .then(() => 'alert' as const),
    ]);
    if (outcome === 'number') break;
    await expect(page.getByRole('alert')).toContainText(/Too many|try again/i);
    await page.waitForTimeout(61_000);
  }
  const number = (await page.getByTestId('login-number').textContent())?.trim() ?? '';
  expect(number).toMatch(/^\d{2}$/);
  phone({ number });
  await expect(page.getByRole('heading', { name: 'Security overview' })).toBeVisible({
    timeout: 20_000,
  });
}

/** Answers an open "Confirm on your phone" dialog with its number. */
export async function approveReauth(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Confirm on your phone' });
  await expect(dialog).toBeVisible();
  const label = (await dialog.getByLabel(/^Number \d{2}$/).getAttribute('aria-label')) ?? '';
  phone({ number: label.replace('Number ', '') });
  await expect(dialog).toBeHidden({ timeout: 20_000 });
}

export async function screenshot(page: Page, name: string): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      document.documentElement.classList.toggle('dark', t === 'dark');
    }, theme);
    await page.waitForTimeout(150);
    await page.screenshot({
      path: join(STITCH_COMPARE_DIR, `${name}-${theme}.png`),
      fullPage: true,
    });
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
}
