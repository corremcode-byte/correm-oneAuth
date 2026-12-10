/// <reference lib="dom" />
import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { adminCredentials, approveReauth, phone, screenshot, signIn, withDb } from './support';

/**
 * Real backend + real browser: the seed superadmin signs in with password +
 * number matching approved by the software-key phone (npm run dev:approve),
 * then runs the main console flows. Screenshots of every main screen (light +
 * dark) go to docs/stitch-compare/ for comparison with the Stitch designs.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;
const stamp = Date.now().toString(36);
const invitee = `e2e.invite.${stamp}@example.com`;

async function a11y(p: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious.map(
      (v) =>
        `${label}: ${v.id} (${v.impact}) ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ') ?? ''}`,
    ),
  ).toEqual([]);
}

async function newSignedInPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const p = await context.newPage();
  await signIn(p);
  return p;
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  page = await context.newPage();
});

test('login screen, number on screen, phone approves -> dashboard (cookie is HttpOnly + __Host-)', async () => {
  const { email, password } = adminCredentials();
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to Admin Console' })).toBeVisible();
  await a11y(page, 'login');
  await screenshot(page, '01-login');

  await page.getByRole('button', { name: 'Continue to verification' }).click();
  await expect(page.getByText('Enter your work email.')).toBeVisible();

  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continue to verification' }).click();
  const number = (await page.getByTestId('login-number').textContent())?.trim() ?? '';
  expect(number).toMatch(/^\d{2}$/);
  await expect(page.getByRole('timer')).toContainText('Expires in');
  await screenshot(page, '02-login-approval');
  phone({ number });
  await expect(page.getByRole('heading', { name: 'Security overview' })).toBeVisible({
    timeout: 20_000,
  });

  const cookies = await page.context().cookies('http://localhost:4710');
  const session = cookies.find((c) => c.name === '__Host-oneauth_admin');
  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  // Nothing sensitive in web storage (theme preference only).
  const storage = await page.evaluate(() =>
    JSON.stringify({ ...window.localStorage, ...window.sessionStorage }),
  );
  expect(storage).not.toContain(session?.value ?? 'x');
  expect(storage).not.toMatch(/csrf/i);
});

test('dashboard: stats, 30-day chart, recent events (a11y)', async () => {
  await expect(page.getByRole('region', { name: 'Key metrics' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Approvals and denials per day/ })).toBeVisible();
  await a11y(page, 'dashboard');
  await screenshot(page, '03-dashboard');
});

test('phone says "Deny" -> the browser shows "Sign-in denied"', async ({ browser }) => {
  const context = await browser.newContext();
  const p = await context.newPage();
  const { email, password } = adminCredentials();
  await p.goto('/login');
  await p.getByLabel('Work email').fill(email);
  await p.getByLabel('Password', { exact: true }).fill(password);
  await p.getByRole('button', { name: 'Continue to verification' }).click();
  await expect(p.getByTestId('login-number')).toBeVisible();
  phone({ deny: true });
  await expect(p.getByRole('heading', { name: 'Sign-in denied' })).toBeVisible({ timeout: 20_000 });
  await screenshot(p, '02b-login-denied');
  await context.close();
});

test('users: invite, open detail, disable (phone re-approval) and enable', async () => {
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite user' });
  await dialog.getByLabel('Work email').fill(invitee);
  await dialog.getByLabel('Full name (optional)').fill('E2E Invitee');
  await screenshot(page, '04b-users-invite-modal');
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByText(`Invite sent to ${invitee}.`)).toBeVisible();

  await page.getByLabel('Search users').fill(invitee);
  const row = page.getByRole('row', { name: new RegExp(invitee.replace(/\./g, '\\.')) });
  await expect(row).toBeVisible();
  await expect(row.getByText('Invited')).toBeVisible();
  await page.getByLabel('Search users').fill('');
  await expect(page.getByRole('table', { name: 'Users' })).toBeVisible();
  await a11y(page, 'users');
  await screenshot(page, '04-users');

  await page.getByLabel('Search users').fill(invitee);
  await row.getByRole('link', { name: 'E2E Invitee' }).click();
  await expect(page.getByRole('heading', { name: /E2E Invitee/ })).toBeVisible();
  await screenshot(page, '05-user-detail');

  await page.getByRole('button', { name: 'Disable user' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disable user' }).click();
  await expect(page.getByRole('dialog', { name: 'Confirm on your phone' })).toBeVisible();
  await screenshot(page, '10-reauth-dialog');
  await approveReauth(page);
  await expect(page.getByText(`${invitee} is disabled.`)).toBeVisible();
  await page.getByRole('button', { name: 'Enable user' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Enable user' }).click();
  await expect(page.getByText(`${invitee} is enabled.`)).toBeVisible();
});

test('devices: global list with hardware key and attestation', async () => {
  await page.getByRole('link', { name: 'Devices' }).click();
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
  await expect(page.getByText('Software').first()).toBeVisible();
  await a11y(page, 'devices');
  await screenshot(page, '06-devices');
});

test('recovery: approve a request whose safety delay has passed', async () => {
  const email = `e2e.recovery.${stamp}@example.com`;
  await withDb(async (db) => {
    const user = await db.query(
      `INSERT INTO users (id, email, role, status, email_verified_at, created_at, updated_at)
       VALUES ($1, $2, 'user', 'active', now(), now(), now()) RETURNING id`,
      [randomUUID(), email],
    );
    await db.query(
      `INSERT INTO recovery_requests (id, user_id, status, requested_at, delay_until, expires_at, reason, ip, cancel_token_hash, created_at, updated_at)
       VALUES ($1, $2, 'pending', now() - interval '25 hours', now() - interval '1 hour', now() + interval '6 days',
               'Lost my phone on a train (e2e)', '203.0.113.7', $3, now(), now())`,
      [randomUUID(), user.rows[0]?.id, `e2e-${randomUUID()}`],
    );
  });
  await page.getByRole('link', { name: /Recovery/ }).click();
  const card = page.getByRole('article', { name: `Recovery request of ${email}` });
  await expect(card.getByText('Delay complete')).toBeVisible();
  await a11y(page, 'recovery');
  await screenshot(page, '07-recovery');
  await card.getByRole('button', { name: 'Approve recovery' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Approve recovery?' });
  await dialog.getByLabel('Identity-check notes (optional)').fill('Verified by video call (e2e)');
  await dialog.getByRole('button', { name: 'Approve recovery' }).click();
  if (
    await page
      .getByRole('dialog', { name: 'Confirm on your phone' })
      .isVisible()
      .catch(() => false)
  ) {
    await approveReauth(page);
  }
  await expect(
    page.getByText(`Recovery approved. ${email} receives a one-time ticket by email.`),
  ).toBeVisible();
});

test('audit: filter by event type, expand JSON, export CSV', async () => {
  await page.getByRole('link', { name: 'Audit logs' }).click();
  await page.getByLabel('Event type').selectOption('admin.user.invited');
  const first = page.getByRole('button', { name: 'Show details of admin.user.invited' }).first();
  await expect(first).toBeVisible();
  await first.click();
  await expect(page.locator('pre').first()).toContainText('"eventType": "admin.user.invited"');
  await a11y(page, 'audit');
  await screenshot(page, '08-audit');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^oneauth-audit-.*\.csv$/);
  const path = await download.path();
  const csv = readFileSync(path, 'utf8');
  expect(csv.split('\r\n')[0]).toBe(
    '"occurred_at","event_type","result","actor_type","actor_id","actor_email","target_type","target_id","target_email","device_id","ip","request_id","metadata"',
  );
  expect(csv).toContain('"admin.user.invited"');
});

test('policies: change with confirmation (+ phone re-approval when needed), then restore', async () => {
  await page.getByRole('link', { name: 'Security policies' }).click();
  const max = page.getByLabel('Max registered phones per user');
  const original = await max.inputValue();
  await a11y(page, 'policies');
  await screenshot(page, '09-policies');
  const next = original === '4' ? '5' : '4';
  for (const value of [next, original]) {
    await max.fill(value);
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeVisible();
    await page.getByRole('button', { name: 'Save policy changes' }).click();
    await page
      .getByRole('alertdialog', { name: 'Save policy changes?' })
      .getByRole('button', { name: 'Save policy changes' })
      .click();
    if (
      await page
        .getByRole('dialog', { name: 'Confirm on your phone' })
        .isVisible()
        .catch(() => false)
    ) {
      await approveReauth(page);
    }
    await expect(page.getByText(/Security policies saved/).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden();
  }
});

test('risk rules: edit a threshold (re-approval when needed), stored + audited, then restore', async () => {
  await page.getByRole('link', { name: 'Security policies' }).click();
  const group = page.getByRole('region', { name: 'Risk & abuse rules' });
  await expect(group).toBeVisible();
  const lock = group.getByLabel('Lock duration (minutes)');
  const original = await lock.inputValue();
  // Client validation first: nothing is sent.
  await lock.fill('0');
  await page.getByRole('button', { name: 'Save policy changes' }).click();
  await expect(page.getByText('Enter a whole number from 1 to 1440.')).toBeVisible();
  const next = original === '45' ? '46' : '45';
  for (const value of [next, original]) {
    await lock.fill(value);
    await page.getByRole('button', { name: 'Save policy changes' }).click();
    await page
      .getByRole('alertdialog', { name: 'Save policy changes?' })
      .getByRole('button', { name: 'Save policy changes' })
      .click();
    if (
      await page
        .getByRole('dialog', { name: 'Confirm on your phone' })
        .isVisible()
        .catch(() => false)
    ) {
      await approveReauth(page);
    }
    await expect(page.getByText(/Security policies saved/).first()).toBeVisible();
    const stored = await withDb((db) =>
      db.query(`SELECT risk_policy->>'stuffingLockMinutes' AS v FROM security_policies LIMIT 1`),
    );
    expect(stored.rows[0]?.v).toBe(value);
  }
  const audit = await withDb((db) =>
    db.query(
      `SELECT metadata FROM audit_logs WHERE event_type = 'admin.policy.updated' ORDER BY occurred_at DESC LIMIT 2`,
    ),
  );
  expect(JSON.stringify(audit.rows)).toContain('riskPolicy');
});

test('admin sessions: a second browser is listed and revoked; it is sent to sign-in', async ({
  browser,
}) => {
  const other = await newSignedInPage(browser);
  await page.getByRole('link', { name: 'Admin sessions' }).click();
  const table = page.getByRole('table', { name: 'Admin sessions' });
  await expect(table.getByText('Current')).toBeVisible();
  await a11y(page, 'sessions');
  await screenshot(page, '11-sessions');
  await table.getByRole('button', { name: 'Revoke' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke session' }).click();
  await expect(page.getByText('Session revoked.')).toBeVisible();
  await other.getByRole('link', { name: 'Users' }).click();
  await expect(other).toHaveURL(/\/login\?.*reason=expired/, { timeout: 15_000 });
  await expect(other.getByText(/Your admin session ended/)).toBeVisible();
  await other.context().close();
});

test('settings, 404 and theme toggle', async () => {
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'My approved phones' })).toBeVisible();
  await a11y(page, 'settings');
  await screenshot(page, '12-settings');
  await page.getByRole('radio', { name: /Dark theme/ }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await a11y(page, 'settings-dark');
  await page.getByRole('radio', { name: /Light theme/ }).click();
  await page.goto('/no-such-page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await screenshot(page, '13-not-found');
});

test('logout ends the session; idle timeout (15 min) sends the console back to sign-in', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await page
    .getByRole('button', { name: /Elena|superadmin|@/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Admin Console' })).toBeVisible();
  await page.goto('/users');
  await expect(page).toHaveURL(/\/login\?next=%2Fusers/);

  const idle = await newSignedInPage(browser);
  const session = (await idle.context().cookies('http://localhost:4710')).find(
    (c) => c.name === '__Host-oneauth_admin',
  );
  expect(session).toBeDefined();
  await withDb(async (db) => {
    await db.query(
      `UPDATE admin_sessions SET idle_expires_at = now() - interval '1 second'
        WHERE revoked_at IS NULL AND id = (SELECT id FROM admin_sessions WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1)`,
    );
  });
  await idle.reload();
  await expect(idle).toHaveURL(/\/login/, { timeout: 15_000 });
  await expect(idle.getByRole('heading', { name: 'Sign in to Admin Console' })).toBeVisible();
  await idle.context().close();
});
