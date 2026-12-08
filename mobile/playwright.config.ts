import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the WEB PREVIEW (e2e/*.spec.ts). The preview is only a
 * UI harness (not secure, local mode only); the backend is mocked with
 * page.route(). Build first: `npm run web:export`, then `npm run test:web`.
 * Port 5712 (5710/5711 are the admin panel).
 */
const PORT = Number(process.env.WEB_PREVIEW_PORT ?? 5712);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  // The shared Windows dev machine is slow (HDD, parallel builds).
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node scripts/serve-web.mjs',
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
