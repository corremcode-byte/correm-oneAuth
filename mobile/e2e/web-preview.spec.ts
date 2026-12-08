import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

/**
 * Web preview (local mode): add an account by pasting an otpauth:// link,
 * watch the code roll over with a fake clock, copy it, delete + undo.
 * Expected codes come from an independent node:crypto RFC 6238 reference.
 */
const SECRET_ASCII = '12345678901234567890';
const SECRET_B32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const URI = `otpauth://totp/Correm:alice%40correm.in?secret=${SECRET_B32}&issuer=Correm`;
const T0 = new Date('2026-12-08T10:00:00.000Z'); // a 30-second boundary

function referenceTotp(ms: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(ms / 1000 / 30)));
  const mac = createHmac('sha1', Buffer.from(SECRET_ASCII)).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  const code = String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

async function mockHealth(page: Page, skewMs = 0) {
  await page.route('**/health/live', async (route) => {
    const now = await page.evaluate(() => Date.now());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Date',
        Date: new Date(now + skewMs).toUTCString(),
      },
      body: '{"status":"ok"}',
    });
  });
}

async function startLocal(page: Page) {
  await page.goto('/');
  await page.getByTestId('welcome-local').click();
  await expect(page.getByTestId('accounts-screen')).toBeVisible();
  await expect(page.getByTestId('web-preview-banner')).toContainText('WEB PREVIEW - not secure');
}

async function addByPaste(page: Page) {
  await page.getByTestId('accounts-empty-add').click();
  await expect(page.getByTestId('add-web-note')).toBeVisible();
  await expect(page.getByTestId('add-scan')).toHaveCount(0);
  await page.getByTestId('add-paste').click();
  await page.getByTestId('paste-input').fill(URI);
  await page.getByTestId('paste-submit').click();
  await expect(page.getByTestId('confirm-issuer')).toHaveValue('Correm');
  await expect(page.getByTestId('confirm-account')).toHaveValue('alice@correm.in');
  await page.getByTestId('icon-green').click();
  await page.getByTestId('confirm-save').click();
  await expect(page.getByTestId('accounts-list')).toBeVisible();
}

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.clock.install({ time: T0 });
});

test('add via paste; the code changes after 30 s (fake clock)', async ({ page }) => {
  await mockHealth(page);
  await page.clock.setSystemTime(new Date(T0.getTime() + 10_000));
  await startLocal(page);
  await addByPaste(page);
  const code = page.locator('[data-testid^="code-text-"]');
  await expect(code).toHaveText(referenceTotp(T0.getTime() + 10_000));
  await page.clock.runFor(21_000);
  await expect(code).toHaveText(referenceTotp(T0.getTime() + 31_000));
  await expect(page.getByTestId('drift-banner')).toHaveCount(0);
});

test('invalid link shows a clear error', async ({ page }) => {
  await mockHealth(page);
  await startLocal(page);
  await page.getByTestId('accounts-empty-add').click();
  await page.getByTestId('add-paste').click();
  await page.getByTestId('paste-input').fill('https://evil.test/otpauth://totp/a?secret=JBSWY3DPEHPK3PXP');
  await page.getByTestId('paste-submit').click();
  await expect(page.getByTestId('paste-input-error')).toContainText('not a 2-step verification code');
});

test('copy puts only the code on the clipboard and clears it after 30 s', async ({ page }) => {
  await mockHealth(page);
  await startLocal(page);
  await addByPaste(page);
  const shown = await page.locator('[data-testid^="code-text-"]').innerText();
  await page.locator('[data-testid^="code-"]:not([data-testid^="code-text-"])').first().click();
  await expect(page.getByTestId('toast')).toContainText('cleared in 30 seconds');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shown.replace(' ', ''));
  await page.clock.runFor(31_000);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('');
});

test('delete with undo, then delete for good', async ({ page }) => {
  await mockHealth(page);
  await startLocal(page);
  await addByPaste(page);
  await page.locator('[data-testid^="edit-"]').first().click();
  await page.getByTestId('edit-delete').click();
  await page.getByTestId('delete-confirm').click();
  await expect(page.getByTestId('undo-banner')).toContainText('Correm (alice@correm.in) was removed.');
  await page.getByTestId('undo-delete').click();
  await expect(page.locator('[data-testid^="code-text-"]')).toHaveCount(1);

  await page.locator('[data-testid^="edit-"]').first().click();
  await page.getByTestId('edit-delete').click();
  await page.getByTestId('delete-confirm').click();
  await expect(page.getByTestId('undo-banner')).toBeVisible();
  await page.clock.runFor(6_000);
  await expect(page.getByTestId('undo-banner')).toHaveCount(0);
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
});

test('clock drift banner when the server time differs by minutes', async ({ page }) => {
  await mockHealth(page, 5 * 60_000);
  await startLocal(page);
  await expect(page.getByTestId('drift-banner')).toContainText('5 minutes behind');
});

test('accounts survive a reload (encrypted vault in the preview storage)', async ({ page }) => {
  await mockHealth(page);
  await startLocal(page);
  await addByPaste(page);
  const raw = await page.evaluate(() =>
    Object.entries(localStorage)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
  );
  expect(raw).not.toContain(SECRET_B32);
  expect(raw).not.toContain('alice@correm.in');
  await page.reload();
  // Local mode is not remembered across launches yet: choose it again.
  await page.getByTestId('welcome-local').click();
  await expect(page.locator('[data-testid^="code-text-"]')).toHaveCount(1);
});

// ------------------------------------------------ Phase 4: approvals ----

async function openApprovalsTab(page: Page) {
  await mockHealth(page);
  await startLocal(page);
  await page.getByRole('tab', { name: 'Approvals' }).click();
  await expect(page.getByTestId('approvals-web-note')).toBeVisible();
}

test('approvals: simulate an incoming request, wrong number, then approve with the right one', async ({ page }) => {
  await openApprovalsTab(page);
  await page.getByTestId('approvals-simulate').click();
  const item = page.locator('[data-testid^="approval-item-sim-"]').first();
  await expect(item).toContainText('OneAuth admin panel');
  await item.click();

  const hint = page.getByTestId('approval-sim-number');
  await expect(hint).toBeVisible();
  const number = (await hint.textContent())!.match(/(\d{2})\./)![1]!;
  const wrong = number === '11' ? '12' : '11';

  await expect(page.getByTestId('approval-approve')).toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('approval-number').fill(wrong);
  await page.getByTestId('approval-approve').click();
  await expect(page.getByTestId('approval-number-error')).toContainText('2 attempts left');

  await page.getByTestId('approval-number').fill(number);
  await page.getByTestId('approval-approve').click();
  await expect(page.getByTestId('approval-result-approved')).toBeVisible();
});

test('approvals: "This wasn\'t me" needs a confirmation; the request expires after 2 minutes', async ({ page }) => {
  await openApprovalsTab(page);
  await page.getByTestId('approvals-simulate').click();
  await page.locator('[data-testid^="approval-item-sim-"]').first().click();
  await page.getByTestId('approval-not-me').click();
  await expect(page.getByTestId('approval-not-me-box')).toBeVisible();
  await page.getByTestId('approval-not-me-confirm').click();
  await expect(page.getByTestId('approval-result-not_me')).toBeVisible();

  await page.goBack();
  await page.getByTestId('approvals-simulate').click();
  await page.locator('[data-testid^="approval-item-sim-"]').first().click();
  await expect(page.getByTestId('approval-countdown')).toContainText('Expires in 2:00');
  await page.clock.runFor(121_000);
  await expect(page.getByTestId('approval-result-expired')).toBeVisible();
});
