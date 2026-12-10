import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Stitch-vs-app visual comparison: screenshots of every main screen of the
 * WEB PREVIEW in the dark (hero) and light theme, phone-sized, into
 * docs/stitch-compare-mobile/. Opt-in (writes into docs/):
 *   STITCH_SCREENSHOTS=1 npx playwright test e2e/stitch-screens.spec.ts
 * The web preview is a UI harness: native-only parts (camera, biometrics,
 * app lock, FLAG_SECURE) are not shown here.
 */
const OUT = join(__dirname, '..', '..', 'docs', 'stitch-compare-mobile');
const URI = 'otpauth://totp/GitHub:elena%40correm.io?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=GitHub';
const URI2 = 'otpauth://totp/Google:elena.vance%40gmail.com?secret=JBSWY3DPEHPK3PXP&issuer=Google';
const T0 = new Date('2026-12-08T10:00:08.000Z');
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
};

test.skip(!process.env.STITCH_SCREENSHOTS, 'set STITCH_SCREENSHOTS=1 to refresh docs/stitch-compare-mobile');
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

async function json(route: Route, status: number, body: unknown) {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
}

async function shot(page: Page, scheme: string, name: string) {
  mkdirSync(OUT, { recursive: true });
  // Let fonts, the ring animation frame and toasts settle.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `${name}-${scheme}.png`) });
}

async function addByPaste(page: Page, uri: string) {
  const add = page.getByTestId('accounts-empty-add');
  if (await add.count()) await add.click();
  else await page.getByTestId('accounts-add').click();
  await page.getByTestId('add-paste').click();
  await page.getByTestId('paste-input').fill(uri);
  await page.getByTestId('paste-submit').click();
  await page.getByTestId('confirm-save').click();
  await expect(page.getByTestId('accounts-list')).toBeVisible();
}

for (const scheme of ['dark', 'light'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test.beforeEach(async ({ context, page }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.clock.install({ time: T0 });
      await page.route('**/health/live', (route) =>
        route.fulfill({ status: 200, headers: { ...CORS, 'Access-Control-Expose-Headers': 'Date' }, body: '{"status":"ok"}' }),
      );
    });

    test(`signed-out flow (${scheme})`, async ({ page }) => {
      await page.route('**/auth/login', (route) => json(route, 200, { status: 'otp_required', otpId: 'otp_0123456789abcdef', expiresIn: 300 }));
      await page.goto('/');
      await expect(page.getByTestId('welcome-screen')).toBeVisible();
      await shot(page, scheme, '01-welcome');
      await page.getByTestId('welcome-sign-in').click();
      await expect(page.getByTestId('sign-in-screen')).toBeVisible();
      await shot(page, scheme, '02-sign-in');
      await page.getByTestId('sign-in-submit').click();
      await expect(page.getByTestId('sign-in-email-error')).toBeVisible();
      await shot(page, scheme, '02b-sign-in-errors');
      await page.getByTestId('sign-in-email').fill('elena.vance@correm.io');
      await page.getByTestId('sign-in-password').fill('correct-horse-battery');
      await page.getByTestId('sign-in-submit').click();
      await expect(page.getByTestId('otp-screen')).toBeVisible();
      await page.getByTestId('otp-code').fill('482');
      await shot(page, scheme, '03-email-otp');
    });

    test(`codes (local mode) (${scheme})`, async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('welcome-local').click();
      await expect(page.getByTestId('accounts-empty')).toBeVisible();
      await shot(page, scheme, '07-codes-empty');
      await page.getByTestId('accounts-empty-add').click();
      await expect(page.getByTestId('add-account-screen')).toBeVisible();
      await shot(page, scheme, '08-add-account');
      await page.getByTestId('add-manual').click();
      await shot(page, scheme, '09-manual-entry');
      await page.goBack();
      await page.goBack();
      await addByPaste(page, URI);
      await addByPaste(page, URI2);
      await shot(page, scheme, '07a-codes');
      // Run the fake clock to 3 s before the end of the current 30 s period.
      const now = await page.evaluate(() => Date.now());
      await page.clock.runFor((60_000 - (now % 30_000) - 3_000) % 30_000);
      await expect(page.locator('[data-testid$="-seconds"]').first()).toHaveText('3');
      await shot(page, scheme, '07b-codes-last-5-seconds');
      await page.locator('[data-testid^="code-"][role="button"]').first().click();
      await expect(page.getByTestId('toast')).toBeVisible();
      await shot(page, scheme, '07c-codes-copied-toast');
      await page.locator('[data-testid^="edit-"]').first().click();
      await shot(page, scheme, '10-account-actions');
    });

    test(`approvals (simulated) (${scheme})`, async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('welcome-local').click();
      await page.getByRole('tab', { name: 'Approvals' }).click();
      await expect(page.getByTestId('approvals-web-note')).toBeVisible();
      await shot(page, scheme, '11a-approvals-empty');
      await page.getByTestId('approvals-simulate').click();
      await shot(page, scheme, '11b-approvals-list');
      await page.locator('[data-testid^="approval-item-"]').first().click();
      await expect(page.getByTestId('approval-detail-screen')).toBeVisible();
      await shot(page, scheme, '11c-approval-detail');
    });

    test(`signed-in demo screens (${scheme})`, async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('welcome-demo').click();
      await expect(page.getByTestId('accounts-screen')).toBeVisible();
      await page.getByRole('tab', { name: 'Settings' }).click();
      await expect(page.getByTestId('profile-email')).toBeVisible();
      await shot(page, scheme, '16-settings');
      await page.getByTestId('settings-devices').click();
      await expect(page.getByTestId('devices-screen')).toBeVisible();
      await page.locator('[data-testid^="device-current-"]').first().waitFor();
      await shot(page, scheme, '13-devices');
      await page.goBack();
      await page.getByTestId('settings-backup').click();
      await expect(page.getByTestId('backup-off')).toBeVisible();
      await shot(page, scheme, '14-backup');
      await page.goBack();
      await page.getByTestId('settings-recovery-requests').click();
      await page.locator('[data-testid^="recovery-request-"]').first().waitFor();
      await shot(page, scheme, '15-recovery-requests');
      await page.goBack();
      await page.getByTestId('settings-recovery-status').click();
      await page.getByTestId('recovery-status-regenerate').click();
      await page.getByTestId('recovery-status-confirm').click();
      await expect(page.getByTestId('recovery-codes-list')).toBeVisible();
      await shot(page, scheme, '06-recovery-codes');
    });
  });
}
