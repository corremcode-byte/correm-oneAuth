import { expect, test } from '@playwright/test';

const HEALTH_URL = 'http://localhost:4710/health';

const healthy = {
  status: 'ok',
  checks: {
    database: { status: 'up', latencyMs: 2 },
    redis: { status: 'up', latencyMs: 1 },
  },
  uptimeSeconds: 10,
  timestamp: '2026-12-07T10:00:00.000Z',
};

test('shell page shows title and healthy backend', async ({ page }) => {
  await page.route(HEALTH_URL, (route) => route.fulfill({ status: 200, json: healthy }));
  await page.goto('/status');
  await expect(page).toHaveTitle('Correm OneAuth Admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Correm OneAuth Admin');
  await expect(page.getByText('All systems operational')).toBeVisible();
});

test('shows degraded state on 503', async ({ page }) => {
  await page.route(HEALTH_URL, (route) =>
    route.fulfill({
      status: 503,
      json: {
        ...healthy,
        status: 'error',
        checks: {
          ...healthy.checks,
          database: { status: 'down', latencyMs: 2000, error: 'timeout' },
        },
      },
    }),
  );
  await page.goto('/status');
  await expect(page.getByText('Backend is running, but some services are down')).toBeVisible();
});

test('network failure, then retry succeeds', async ({ page }) => {
  let fail = true;
  await page.route(HEALTH_URL, (route) =>
    fail ? route.abort('connectionrefused') : route.fulfill({ status: 200, json: healthy }),
  );
  await page.goto('/status');
  await expect(page.getByText('Cannot reach the backend')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText('All systems operational')).toBeVisible();
});
