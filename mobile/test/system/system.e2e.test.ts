/**
 * @jest-environment node
 *
 * WHOLE-SYSTEM run against a REAL running backend (API + worker + PostgreSQL
 * + Valkey), using the app's own code (ApiClient, endpoints, device
 * registration, vault, backup) with SOFTWARE P-256 keys as "phones", and
 * the superadmin's dev software phone (backend `npm run dev:approve`).
 *
 * Opt-in (skipped in the normal jest run):
 *   SYSTEM_E2E=1 SYSTEM_E2E_BASE=http://127.0.0.1:4710 MAIL_SINK_DIR=<dir> \
 *     npx jest test/system --runInBand
 * Emails are read from the dev mail sink (scripts/dev-mail-sink.mjs) the
 * backend sends to — like reading an inbox; never from Redis / the queue.
 * Secrets (passwords, tokens, codes) are never printed.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, createHmac } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ApiClient } from '../../src/api/client';
import { createAuthApi } from '../../src/api/endpoints';
import { ApiError } from '../../src/api/errors';
import { BackupService } from '../../src/backup/BackupService';
import { registerThisDevice } from '../../src/features/auth/deviceRegistration';
import { formatCode } from '../../src/otp/generator';
import { SecureStorage } from '../../src/security/secureStorage';
import { expoAead } from '../../src/vault/aead';
import { VaultService } from '../../src/vault/VaultService';
import { SoftwareDeviceKey } from '../fakes/softwareDeviceKey';
import { memoryBackend, memoryFileStore } from '../helpers/fakeBackend';
import { account, addAccount } from '../helpers/vault';
import { nodeFetch, type NodeResponse } from './nodeFetch';

// jest-expo swaps the global fetch for Expo's (stubbed) native fetch; use real HTTP.
const fetch = nodeFetch;

const RUN = process.env.SYSTEM_E2E === '1';
const BASE = (process.env.SYSTEM_E2E_BASE ?? 'http://127.0.0.1:4710').replace(/\/+$/, '');
const MAIL_DIR = process.env.MAIL_SINK_DIR ?? 'C:/Users/dev6/oneauth-dev/mail';
const ORIGIN = process.env.SYSTEM_E2E_ORIGIN ?? 'http://localhost:5710';
const BACKEND = join(__dirname, '..', '..', '..', 'backend');
const STAMP = `${Date.now()}`;
const USER_EMAIL = `sys.e2e.${STAMP}@example.com`;
const USER_PASSWORD = `Sys-E2E-${randomBytes(9).toString('base64url')}-pass`;
const PASSPHRASE = 'violet harbor lantern 93 system';

const d = RUN ? describe : describe.skip;
jest.setTimeout(240_000);

// ------------------------------------------------------------ helpers ----

function backendEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(join(BACKEND, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^"(.*)"$/, '$1');
  }
  return out;
}

function decodeQuotedPrintable(raw: string): string {
  return raw
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** Newest email to `to` received after `since` (waits for the worker). */
async function waitForEmail(to: string, since: number, timeoutMs = 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const files = readdirSync(MAIL_DIR)
      .filter((f) => f.endsWith('.eml'))
      .map((f) => join(MAIL_DIR, f))
      .filter((f) => statSync(f).mtimeMs >= since)
      .sort();
    for (const file of files.reverse()) {
      const text = readFileSync(file, 'utf8');
      if (text.split(/\r?\n/, 1)[0]!.toLowerCase().includes(to.toLowerCase())) return decodeQuotedPrintable(text);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no email for ${to} within ${timeoutMs} ms`);
}

function otpFrom(mail: string): string {
  const m = /\b(\d{6})\b/.exec(mail.split(/\r?\n\r?\n/).slice(1).join('\n'));
  if (!m) throw new Error('no 6-digit code in the email');
  return m[1]!;
}

function tokenFrom(mail: string): string {
  const m = /#token=([A-Za-z0-9_-]+)/.exec(mail);
  if (!m) throw new Error('no #token= link in the email');
  return m[1]!;
}

/** The superadmin's dev software phone answers an admin challenge. */
function devApprove(challengeId: string): void {
  // tsx directly (no shell): `npm run dev:approve -- approve --auto --id <id> --api <base>`.
  runBackendTool(process.execPath, [
    join(BACKEND, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    'scripts/dev-approve.ts',
    'approve', '--auto', '--id', challengeId, '--api', BASE,
  ]);
}

/**
 * Runs a backend dev tool. Jest sets NODE_ENV=test, but the dev tools refuse to
 * run outside development, so the child gets NODE_ENV=development. On failure
 * the tool's stderr is part of the error (the tools never print secrets).
 */
function runBackendTool(file: string, args: string[]): void {
  try {
    execFileSync(file, args, {
      cwd: BACKEND,
      stdio: 'pipe',
      timeout: 120_000,
      env: { ...process.env, NODE_ENV: 'development' },
    });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString('utf8').trim() ?? '';
    throw new Error(`${file} ${args.slice(0, 4).join(' ')} failed: ${stderr.slice(-800)}`);
  }
}

/**
 * Test-only DB tweak (like the admin Playwright suite): end a recovery request's
 * safety delay. POST /auth/recovery/request answers 202 at once and stores the
 * request in the background (no user enumeration), so wait for the row.
 */
async function endRecoveryDelay(email: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      endRecoveryDelayOnce(email);
      return;
    } catch (err) {
      if (attempt >= 20) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function endRecoveryDelayOnce(email: string): void {
  const code = `
    const { Client } = await import('pg');
    process.loadEnvFile('.env');
    const c = new Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    const r = await c.query("UPDATE recovery_requests SET requested_at = now() - interval '25 hours', delay_until = now() - interval '1 minute' WHERE status = 'pending' AND user_id = (SELECT id FROM users WHERE lower(email) = lower($1))", [process.argv[1]]);
    await c.end();
    if (r.rowCount !== 1) { console.error('rows ' + r.rowCount); process.exit(1); }
  `;
  runBackendTool(process.execPath, ['--input-type=module', '-e', code, email]);
}

/**
 * DEV ONLY, same as the admin Playwright global setup: repeated runs trip the
 * admin sign-in / audit-export / challenge-creation rate limits and the "3 denials -> lock"
 * of the seed superadmin on purpose. Reset them in the dev Valkey + database.
 */
function resetDevProtections(): void {
  const code = `
    // Decide from backend/.env itself (the child's NODE_ENV is forced to development).
    const { parseEnv } = await import('node:util');
    const { readFileSync } = await import('node:fs');
    if (parseEnv(readFileSync('.env', 'utf8')).NODE_ENV !== 'development') process.exit(0);
    process.loadEnvFile('.env');
    const { Redis } = await import('ioredis');
    const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
    for (const pattern of ['rl:{auth:adminLogin:*', 'rl:{auth:adminExport:*', 'rl:{challenge-create:*', 'chdeny:*']) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
        if (keys.length > 0) await redis.del(...keys);
        cursor = next;
      } while (cursor !== '0');
    }
    await redis.quit();
    const { Client } = await import('pg');
    const c = new Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    await c.query('UPDATE users SET locked_until = NULL, failed_login_count = 0 WHERE lower(email) = lower($1)', [process.env.SEED_SUPERADMIN_EMAIL ?? '']);
    await c.end();
  `;
  runBackendTool(process.execPath, ['--input-type=module', '-e', code]);
}

class AdminBrowser {
  private cookie = '';
  private csrf = '';

  async login(email: string, password: string): Promise<void> {
    const started = await this.raw('POST', '/admin/auth/login', { email, password });
    expect(started.status).toBe(200);
    const { challengeId, challengeToken } = (await started.json()) as { challengeId: string; challengeToken: string };
    devApprove(challengeId);
    const status = await fetch(`${BASE}/admin/auth/challenge-status/${challengeId}`, {
      headers: { 'X-OneAuth-Challenge-Token': challengeToken, Origin: ORIGIN },
    });
    expect(status.status).toBe(200);
    const body = (await status.json()) as { status: string; session: { csrfToken: string } };
    expect(body.status).toBe('approved');
    const setCookie = status.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/HttpOnly/i);
    this.cookie = setCookie.split(';')[0]!;
    this.csrf = body.session.csrfToken;
  }

  raw(method: string, path: string, body?: unknown): Promise<NodeResponse> {
    return fetch(`${BASE}${path}`, {
      method,
      headers: {
        Origin: ORIGIN,
        ...(this.cookie ? { Cookie: this.cookie, 'X-CSRF-Token': this.csrf } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async json<T>(method: string, path: string, body?: unknown, expected = 200): Promise<T> {
    const res = await this.raw(method, path, body);
    if (res.status !== expected) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** Fresh phone re-approval for sensitive admin actions. */
  async reauth(): Promise<void> {
    const started = await this.json<{ challengeId: string }>('POST', '/admin/auth/reauth');
    devApprove(started.challengeId);
    const status = await this.json<{ status: string }>('GET', `/admin/auth/reauth/${started.challengeId}`);
    expect(status.status).toBe('approved');
  }
}

function phone(name: string) {
  const keys = new SoftwareDeviceKey('strongbox');
  const storage = new SecureStorage(memoryBackend());
  const client = new ApiClient({
    baseUrl: BASE,
    timeoutMs: 15_000,
    appVersion: '0.1.0',
    platform: 'android',
    tokenStore: storage,
    device: storage,
    signer: keys,
    randomBytes: (n) => Uint8Array.from(randomBytes(n)),
    fetch: nodeFetch as unknown as typeof globalThis.fetch,
  });
  const api = createAuthApi(client);
  const vault = new VaultService({
    keys: storage,
    files: memoryFileStore(),
    aead: expoAead,
    randomBytes: (n) => Uint8Array.from(randomBytes(n)),
  });
  const info = { platform: 'android' as const, appVersion: '0.1.0', model: `System E2E ${name}`, osVersion: '16', displayName: `E2E ${name}` };
  return { name, keys, storage, client, api, vault, info };
}
type Phone = ReturnType<typeof phone>;

async function register(p: Phone, ticket: { registrationTicket: string; nonce: string }) {
  return registerThisDevice({ api: p.api, client: p.client, keys: p.keys, info: p.info, storage: p.storage, ticket });
}

async function signInWithOtp(p: Phone, email: string, password: string) {
  const since = Date.now() - 1_000;
  const login = await p.api.login(email, password);
  expect(login.status).toBe('otp_required');
  if (login.status !== 'otp_required') throw new Error('unexpected');
  const code = otpFrom(await waitForEmail(email, since));
  const verified = await p.api.verifyOtp(login.otpId, code);
  return register(p, verified);
}

/** A second phone signs in; the approving phone answers; returns the poll result. */
async function secondPhoneLogin(newPhone: Phone, approver: Phone, decision: 'approve' | 'deny' | 'not_me') {
  const login = await newPhone.api.login(USER_EMAIL, USER_PASSWORD);
  expect(login.status).toBe('approval_required');
  if (login.status !== 'approval_required') throw new Error('unexpected');
  const pending = await approver.api.pendingChallenges();
  expect(pending.challenges.map((c) => c.id)).toContain(login.challengeId);
  await approver.api.respondChallenge(login.challengeId, decision, decision === 'approve' ? login.number : undefined);
  return { login, poll: await newPhone.api.challengeStatus(login.challengeToken) };
}

function referenceTotp(secretAscii: string, ms: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(ms / 1000 / 30)));
  const mac = createHmac('sha1', Buffer.from(secretAscii)).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// -------------------------------------------------------------- flow ----

d('whole system (real backend, software phones)', () => {
  const env = RUN ? backendEnv() : {};

  beforeAll(() => {
    resetDevProtections();
  });
  const admin = new AdminBrowser();
  const phoneA = phone('A');
  const phoneB = phone('B');
  const phoneE = phone('E (recovered)');
  let userId = '';

  it('health: API, database and Redis are up', async () => {
    const res = await fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });

  it('superadmin signs in to the admin console (phone approval via dev:approve)', async () => {
    await admin.login(env.SEED_SUPERADMIN_EMAIL!, env.SEED_SUPERADMIN_PASSWORD!);
    const me = await admin.json<{ user: { email: string; role: string } }>('GET', '/admin/me');
    expect(me.user.role).toBe('superadmin');
    expect(me.user.email.toLowerCase()).toBe(env.SEED_SUPERADMIN_EMAIL!.toLowerCase());
  });

  it('admin invites a user; the user accepts the emailed invite and sets a password', async () => {
    const since = Date.now() - 1_000;
    const invited = await admin.json<{ user: { id: string; status: string } }>('POST', '/admin/users/invite', {
      email: USER_EMAIL,
      name: 'System E2E',
    }, 201).catch(async () => admin.json<{ user: { id: string; status: string } }>('POST', '/admin/users/invite', { email: `${USER_EMAIL}`, name: 'System E2E' }));
    userId = invited.user.id;
    expect(invited.user.status).toBe('invited');
    const token = tokenFrom(await waitForEmail(USER_EMAIL, since));
    const accepted = await phoneA.api.acceptInvite(token, USER_PASSWORD, 'System E2E');
    expect(accepted).toBeTruthy();
  });

  it('user signs in on phone A: password + email OTP + hardware-key registration', async () => {
    const reg = await signInWithOtp(phoneA, USER_EMAIL, USER_PASSWORD);
    expect(reg.deviceId).toMatch(/[0-9a-f-]{36}/);
    expect(reg.recoveryCodes?.length).toBe(10);
    const me = await phoneA.api.me();
    expect(me.email).toBe(USER_EMAIL);
  });

  it('TOTP: phone A adds an account and generates RFC 6238 codes offline', async () => {
    await phoneA.vault.unlock();
    const added = await addAccount(
      phoneA.vault,
      account({ issuer: 'System', accountName: 'e2e', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' }),
    );
    const now = Date.now();
    const { code } = phoneA.vault.totpCodes(added.id, now);
    expect(code).toBe(referenceTotp('12345678901234567890', now));
    expect(formatCode(code)).toMatch(/^\d{3} \d{3}$/);
  });

  it('approval: phone B signs in, phone A APPROVES with the number, phone B registers', async () => {
    const { poll } = await secondPhoneLogin(phoneB, phoneA, 'approve');
    expect(poll.status).toBe('approved');
    if (poll.status !== 'approved') throw new Error('unexpected');
    const reg = await register(phoneB, poll);
    expect(reg.deviceId).toBeTruthy();
  });

  it('approval: phone A DENIES a sign-in', async () => {
    const { poll } = await secondPhoneLogin(phone('C'), phoneA, 'deny');
    expect(poll.status).toBe('denied');
  });

  it('encrypted backup: phone A uploads; phone B restores with the passphrase', async () => {
    const backupA = new BackupService({
      api: phoneA.api,
      vault: phoneA.vault,
      storage: phoneA.storage,
      aead: expoAead,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
    });
    const result = await backupA.enable(PASSPHRASE, { context: { email: USER_EMAIL } });
    expect(result.uploaded).toBe(true);
    const list = await phoneB.api.listBackups();
    expect(list.backups.length).toBeGreaterThanOrEqual(1);
    await phoneB.vault.unlock();
    const backupB = new BackupService({
      api: phoneB.api,
      vault: phoneB.vault,
      storage: phoneB.storage,
      aead: expoAead,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
    });
    const preview = await backupB.prepareRestore(PASSPHRASE, null);
    expect(preview.accountCount).toBe(1);
    const summary = await backupB.completeRestore('merge');
    expect(summary).toBeTruthy();
    expect(phoneB.vault.listAccounts().map((a) => a.issuer)).toContain('System');
  });

  it('assisted recovery: lost phones -> request -> admin approves (re-auth) -> ticket -> new phone', async () => {
    const requested = await phoneE.api.requestAssistedRecovery(USER_EMAIL, 'System E2E: lost both phones');
    expect(requested).toBeTruthy();
    await endRecoveryDelay(USER_EMAIL);
    const list = await admin.json<{ items: { id: string; email?: string; user?: { email: string } }[] }>(
      'GET',
      '/admin/recovery-requests?status=pending',
    );
    const item = list.items.find((i) => (i.email ?? i.user?.email ?? '').toLowerCase() === USER_EMAIL);
    expect(item).toBeDefined();
    await admin.reauth();
    const since = Date.now() - 1_000;
    await admin.json('POST', `/admin/recovery-requests/${item!.id}/approve`, { notes: 'System E2E identity check' });
    const mail = await waitForEmail(USER_EMAIL, since);
    const ticket = /\b([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)\b/.exec(mail.split(/\r?\n\r?\n/).slice(1).join('\n'))?.[1];
    expect(ticket).toBeDefined();
    const since2 = Date.now() - 1_000;
    const login = await phoneE.api.useRecoveryTicket(USER_EMAIL, USER_PASSWORD, ticket!);
    const code = otpFrom(await waitForEmail(USER_EMAIL, since2));
    const verified = await phoneE.api.verifyOtp(login.otpId, code);
    const reg = await register(phoneE, verified);
    expect(reg.deviceId).toBeTruthy();
  });

  it('approval: "This wasn\'t me" from the recovered phone blocks the sign-in', async () => {
    const intruder = phone('F');
    const { poll } = await secondPhoneLogin(intruder, phoneE, 'not_me');
    expect(['not_me', 'denied']).toContain(poll.status);
    // The account is locked for a while: even the right password is refused.
    await expect(intruder.api.login(USER_EMAIL, USER_PASSWORD)).rejects.toBeInstanceOf(ApiError);
  });

  it('admin: policy change with re-auth (then restored), audit CSV, sessions, logout', async () => {
    const before = await admin.json<Record<string, unknown>>('GET', '/admin/policies');
    // PUT takes only the editable groups (the GET view also has id / timestamps).
    const EDITABLE = [
      'selfSignup', 'allowedEmailDomains', 'maxDevices', 'attestationMode', 'passwordPolicy',
      'lockoutPolicy', 'sessionPolicy', 'minAppVersion', 'recoveryPolicy', 'riskPolicy',
    ];
    const editable = Object.fromEntries(EDITABLE.filter((k) => k in before).map((k) => [k, before[k]]));
    const original = editable.maxDevices as number;
    const next = original >= 10 ? original - 1 : original + 1;

    // Without a fresh phone re-approval the change is refused. (The recovery
    // approval above may still be inside its 5-minute window; check only then.)
    const info = await admin.json<{ session: { reauthUntil: string | null } }>('GET', '/admin/me');
    if (info.session.reauthUntil === null || Date.parse(info.session.reauthUntil) <= Date.now()) {
      const noReauth = await admin.raw('PUT', '/admin/policies', { ...editable, maxDevices: next });
      expect([401, 403]).toContain(noReauth.status);
    }

    await admin.reauth();
    const changed = await admin.json<{ maxDevices: number }>('PUT', '/admin/policies', { ...editable, maxDevices: next });
    expect(changed.maxDevices).toBe(next);
    const restored = await admin.json<{ maxDevices: number }>('PUT', '/admin/policies', editable);
    expect(restored.maxDevices).toBe(original);
    const csv = await admin.raw('GET', `/admin/audit/export.csv?userId=${userId}`);
    expect(csv.status).toBe(200);
    const text = await csv.text();
    expect(text.split('\n')[0]).toMatch(/event/i);
    expect(text).toMatch(/device\.registered|challenge\./);
    const sessions = await admin.json<{ sessions: { id: string; current?: boolean }[] }>('GET', '/admin/sessions');
    expect(sessions.sessions.length).toBeGreaterThanOrEqual(1);
    await admin.json('POST', '/admin/auth/logout', undefined, 204).catch(async () => admin.json('POST', '/admin/auth/logout'));
    const after = await admin.raw('GET', '/admin/me');
    expect(after.status).toBe(401);
  });

  it('user logs out on the recovered phone', async () => {
    await phoneE.api.logout();
    await expect(phoneE.api.me()).rejects.toBeInstanceOf(ApiError);
  });
});
