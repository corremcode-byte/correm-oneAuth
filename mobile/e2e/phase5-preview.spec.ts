import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Phase 5 in the WEB PREVIEW: the "demo account" (in-browser fake backend,
 * src/preview/previewBackend.ts) drives the signed-in screens: devices
 * (rename / remove), recovery codes (low warning / regenerate), recovery
 * requests (cancel), encrypted backup (turn on with the REAL Argon2id +
 * AES-GCM code, wrong passphrase, restore, turn off). The signed-out
 * lost-phone screens talk to a page.route() mock.
 */
const URI =
  'otpauth://totp/Correm:alice%40correm.in?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Correm';
const PASSPHRASE = 'violet harbor lantern 93';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
};

async function json(route: Route, status: number, body: unknown) {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: CORS,
    body: JSON.stringify(body),
  });
}

async function startDemo(page: Page) {
  await page.goto('/');
  await page.getByTestId('welcome-demo').click();
  await expect(page.getByTestId('accounts-screen')).toBeVisible();
  await expect(page.getByTestId('web-preview-banner')).toContainText(
    'WEB PREVIEW - not secure',
  );
}

async function openSettings(page: Page) {
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
}

test('demo devices: this-browser badge, rename with validation, remove another device', async ({
  page,
}) => {
  await startDemo(page);
  await openSettings(page);
  await page.getByTestId('settings-devices').click();
  const me = '0190f000-0000-7000-8000-00000000a001';
  const other = '0190f000-0000-7000-8000-00000000a002';
  await expect(page.getByTestId(`device-current-${me}`)).toContainText(
    'This phone',
  );
  await expect(page.getByTestId(`device-current-${other}`)).toHaveCount(0);

  await page.getByTestId(`device-rename-${other}`).click();
  await page.getByTestId(`device-name-input-${other}`).fill('   ');
  await page.getByTestId(`device-name-save-${other}`).click();
  await expect(
    page.getByTestId(`device-name-input-${other}-error`),
  ).toContainText('Enter a name.');
  await page.getByTestId(`device-name-input-${other}`).fill('Work phone');
  await page.getByTestId(`device-name-save-${other}`).click();
  await expect(page.getByTestId('devices-notice')).toContainText(
    'Device renamed.',
  );
  await expect(page.getByTestId(`device-${other}`)).toContainText('Work phone');

  await page.getByTestId(`device-remove-${other}`).click();
  await page.getByTestId(`device-remove-confirm-${other}`).click();
  await expect(page.getByTestId('devices-notice')).toContainText(
    'erase its OneAuth data',
  );
  await expect(page.getByTestId(`device-${other}`)).toHaveCount(0);
});

test('demo recovery codes: low warning, regenerate after confirmation, codes shown once', async ({
  page,
}) => {
  await startDemo(page);
  await openSettings(page);
  await expect(page.getByTestId('profile-codes-low')).toBeVisible();
  await page.getByTestId('settings-recovery-status').click();
  await expect(page.getByTestId('recovery-status-remaining')).toContainText(
    '2 of 10 codes left',
  );
  await expect(page.getByTestId('recovery-status-low')).toBeVisible();
  await page.getByTestId('recovery-status-regenerate').click();
  await page.getByTestId('recovery-status-confirm').click();
  await expect(page.getByTestId('recovery-codes-list')).toContainText(
    'PREV0-DEMO0',
  );
  await expect(page.getByTestId('recovery-codes-continue')).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByTestId('recovery-codes-saved').click();
  await page.getByTestId('recovery-codes-continue').click();
  await expect(page.getByTestId('recovery-codes-list')).toHaveCount(0);
});

test('demo recovery requests: an unexpected request can be cancelled', async ({
  page,
}) => {
  await startDemo(page);
  await openSettings(page);
  await page.getByTestId('settings-recovery-requests').click();
  const id = '0190f000-0000-7000-8000-00000000b001';
  await expect(page.getByTestId(`recovery-request-${id}`)).toContainText(
    'Waiting for an administrator',
  );
  await page.getByTestId(`recovery-request-cancel-${id}`).click();
  await expect(page.getByTestId('recovery-requests-notice')).toContainText(
    'was cancelled',
  );
  await expect(page.getByTestId(`recovery-request-${id}`)).toContainText(
    'Cancelled',
  );
  await expect(page.getByTestId(`recovery-request-cancel-${id}`)).toHaveCount(
    0,
  );
});

test('demo backup: weak passphrase refused, turn on, wrong passphrase, restore (merge), turn off', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await startDemo(page);
  // One account to back up.
  await page.getByTestId('accounts-empty-add').click();
  await page.getByTestId('add-paste').click();
  await page.getByTestId('paste-input').fill(URI);
  await page.getByTestId('paste-submit').click();
  await page.getByTestId('confirm-save').click();
  await expect(page.getByTestId('accounts-list')).toBeVisible();

  await openSettings(page);
  await page.getByTestId('settings-backup').click();
  await expect(page.getByTestId('backup-off')).toBeVisible();
  await expect(page.getByTestId('backup-versions-empty')).toBeVisible();
  await page.getByTestId('backup-enable').click();

  await expect(page.getByTestId('backup-warning')).toContainText(
    'nobody can reset',
  );
  await page.getByTestId('backup-passphrase').fill('password1234');
  await expect(page.getByTestId('passphrase-strength')).toContainText(
    'Too short',
  );
  await page.getByTestId('backup-passphrase-confirm').fill('password1234');
  await page.getByTestId('backup-enable-submit').click();
  await expect(page.getByTestId('backup-passphrase-error')).toContainText(
    'at least 14',
  );
  await expect(page.getByTestId('backup-understood-error')).toBeVisible();

  await page.getByTestId('backup-passphrase').fill(PASSPHRASE);
  await expect(page.getByTestId('passphrase-strength')).toContainText(
    /Good|Strong/,
  );
  await page.getByTestId('backup-passphrase-confirm').fill(PASSPHRASE);
  await page.getByTestId('backup-understood').click();
  await page.getByTestId('backup-enable-submit').click();
  await expect(page.getByTestId('backup-enable-done')).toContainText(
    'Your accounts were backed up',
    { timeout: 60_000 },
  );
  await page.getByTestId('backup-enable-finish').click();

  await expect(page.getByTestId('backup-on')).toBeVisible();
  await expect(page.getByTestId('backup-version-1')).toContainText(
    'Version 1 (newest)',
  );

  // Restore: wrong passphrase first.
  await page.getByTestId('backup-restore').click();
  await page.getByTestId('restore-passphrase').fill('not my passphrase at all');
  await page.getByTestId('restore-unlock').click();
  await expect(page.getByTestId('restore-passphrase-error')).toContainText(
    'not correct',
    { timeout: 60_000 },
  );
  await page.getByTestId('restore-passphrase').fill(PASSPHRASE);
  await page.getByTestId('restore-unlock').click();
  await expect(page.getByTestId('restore-preview')).toContainText(
    'has 1 account',
    { timeout: 60_000 },
  );
  await page.getByTestId('restore-merge').click();
  await expect(page.getByTestId('backup-restore-done')).toContainText(
    '1 already on this phone',
  );
  await page.getByTestId('backup-restore-finish').click();
  await expect(page.getByTestId('accounts-list')).toBeVisible();

  // Turn off: confirmation names the versions, then everything is deleted.
  await openSettings(page);
  await page.getByTestId('settings-backup').click();
  await page.getByTestId('backup-disable').click();
  await expect(page.getByTestId('backup-off-confirm')).toContainText(
    'all 1 backup version',
  );
  await page.getByTestId('backup-off-confirm-button').click();
  await expect(page.getByTestId('backup-notice')).toContainText(
    'Backup is off',
  );
  await expect(page.getByTestId('backup-off')).toBeVisible();
  await expect(page.getByTestId('backup-versions-empty')).toBeVisible();
});

test('lost phone, no code: ask an administrator (same answer for any email)', async ({
  page,
}) => {
  const bodies: unknown[] = [];
  await page.route('**/auth/recovery/request', async (route) => {
    if (route.request().method() === 'POST')
      bodies.push(route.request().postDataJSON());
    await json(route, 202, { status: 'request_received' });
  });
  await page.goto('/');
  await page.getByTestId('welcome-sign-in').click();
  await page.getByTestId('sign-in-recovery').click();
  await page.getByTestId('recovery-assisted').click();
  await page.getByTestId('assisted-submit').click();
  await expect(page.getByTestId('assisted-email-error')).toBeVisible();
  await page.getByTestId('assisted-email').fill('alice@example.com');
  await page.getByTestId('assisted-reason').fill('lost my phone\non the train');
  await page.getByTestId('assisted-submit').click();
  await expect(page.getByTestId('assisted-recovery-sent')).toContainText(
    'If an account exists',
  );
  expect(bodies).toEqual([
    { email: 'alice@example.com', reason: 'lost my phone on the train' },
  ]);
  await page.getByTestId('assisted-recovery-done').click();
  await expect(page.getByTestId('sign-in-recovery')).toBeVisible();
});

test('recovery ticket from an administrator: ticket mode -> email code screen', async ({
  page,
}) => {
  const bodies: unknown[] = [];
  await page.route('**/auth/recovery/use', async (route) => {
    if (route.request().method() === 'POST')
      bodies.push(route.request().postDataJSON());
    await json(route, 200, {
      status: 'otp_required',
      otpId: 'otp_abcdefghijklmnopqr',
      expiresIn: 300,
    });
  });
  await page.goto('/');
  await page.getByTestId('welcome-sign-in').click();
  await page.getByTestId('sign-in-recovery').click();
  await page.getByTestId('recovery-mode-toggle').click();
  await expect(page.getByTestId('recovery-screen')).toContainText(
    'Use a recovery ticket',
  );
  await page.getByTestId('recovery-email').fill('alice@example.com');
  await page.getByTestId('recovery-password').fill('violet-harbor-lantern-93');
  await page.getByTestId('recovery-code').fill('ABCDE-12345');
  await page.getByTestId('recovery-submit').click();
  await expect(page.getByTestId('recovery-code-error')).toContainText(
    'does not look like a recovery ticket',
  );
  await page.getByTestId('recovery-code').fill('abcde-fghjk-mnpqr-stvwx');
  await page.getByTestId('recovery-submit').click();
  await expect(page.getByTestId('otp-screen')).toBeVisible();
  expect(bodies).toEqual([
    {
      email: 'alice@example.com',
      password: 'violet-harbor-lantern-93',
      recoveryTicket: 'ABCDE-FGHJK-MNPQR-STVWX',
    },
  ]);
});
