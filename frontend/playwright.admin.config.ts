import { defineConfig, devices } from '@playwright/test';

/**
 * Real-backend browser tests of the admin console (e2e/admin). Needs:
 * - the backend API on :4710 (NODE_ENV=development, dev database + Valkey),
 * - `cd backend && npm run dev:approve -- enroll` once (software-key phone of
 *   the seed superadmin; the tests answer sign-in requests with it).
 * Vite dev server on :5710 is started here. Run: npm run test:e2e:admin
 */
export default defineConfig({
  testDir: './e2e/admin',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [['list']],
  globalSetup: './e2e/admin/global-setup.ts',
  use: {
    baseURL: 'http://localhost:5710',
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 960 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 960 } },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5710',
    reuseExistingServer: true,
    timeout: 60_000,
    env: { VITE_API_BASE_URL: 'http://localhost:4710' },
  },
});
