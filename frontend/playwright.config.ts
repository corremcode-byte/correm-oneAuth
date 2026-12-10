import { defineConfig, devices } from '@playwright/test';

// Browser e2e tests (e2e/*.spec.ts). The backend is mocked with page.route()
// so these run without Docker. One-time browser download: npm run test:e2e:install
export default defineConfig({
  testDir: './e2e',
  // Real-backend admin tests have their own config (playwright.admin.config.ts).
  testIgnore: ['admin/**'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:5710',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5710',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: { VITE_API_BASE_URL: 'http://localhost:4710' },
  },
});
