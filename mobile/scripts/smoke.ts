/**
 * e2e smoke test against a REAL running backend, using the app's own
 * ApiClient / endpoints / device-registration code with a SOFTWARE P-256 key
 * (test/fakes/softwareDeviceKey.ts) instead of the hardware module.
 *
 *   npm run smoke -- --base http://192.168.1.10:4710
 *       checks that need no account (health, error contract, guards)
 *
 *   SMOKE_PASSWORD=... npm run smoke -- --base http://... --email you@x.com --full
 *       + full flow: login -> OTP (you type the code from your inbox) ->
 *         POST /devices -> /me -> /devices -> refresh -> logout
 *
 * The password is read from the environment (never from argv), and nothing
 * secret is printed (tokens are shown as length only).
 */
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { ApiClient } from '../src/api/client';
import { createAuthApi } from '../src/api/endpoints';
import { ApiError } from '../src/api/errors';
import { registerThisDevice } from '../src/features/auth/deviceRegistration';
import { SoftwareDeviceKey } from '../test/fakes/softwareDeviceKey';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const base = (arg('base') ?? process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:4710').replace(/\/+$/, '');
const email = arg('email');
const full = process.argv.includes('--full');

let failures = 0;
async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  try {
    const note = await fn();
    console.log(`PASS  ${name}${note ? `  (${note})` : ''}`);
  } catch (error) {
    failures += 1;
    const detail =
      error instanceof ApiError
        ? `${error.kind} ${error.status ?? ''} ${error.code ?? ''} ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    console.log(`FAIL  ${name}  -> ${detail}`);
  }
}

function expectApiError(error: unknown, status: number, code: string): string {
  if (!(error instanceof ApiError)) throw new Error(`expected ApiError, got ${String(error)}`);
  if (error.status !== status || error.code !== code) {
    throw new Error(`expected ${status} ${code}, got ${error.status} ${error.code}`);
  }
  if (!error.requestId) throw new Error('missing requestId');
  return `${status} ${code}`;
}

async function main(): Promise<void> {
  console.log(`OneAuth mobile smoke test against ${base}\n`);
  const memory = new Map<string, string>();
  const store = {
    getRefreshToken: async () => memory.get('rt') ?? null,
    setRefreshToken: async (t: string) => void memory.set('rt', t),
    getDeviceId: async () => memory.get('device') ?? null,
    setDeviceId: async (id: string) => void memory.set('device', id),
  };
  const keys = new SoftwareDeviceKey('software');
  const client = new ApiClient({
    baseUrl: base,
    timeoutMs: 15_000,
    appVersion: '0.1.0',
    platform: 'android',
    tokenStore: store,
    device: store,
    signer: keys,
    randomBytes: (n) => Uint8Array.from(randomBytes(n)),
  });
  const api = createAuthApi(client);

  await check('GET /health/live', async () => {
    const res = await fetch(`${base}/health/live`);
    if (res.status !== 200) throw new Error(`status ${res.status}`);
  });

  await check('login with an unknown email -> generic 401', async () => {
    const e = await api.login(`nobody.${Date.now()}@example.com`, 'wrong-password-123').catch((x: unknown) => x);
    return expectApiError(e, 401, 'INVALID_CREDENTIALS');
  });

  await check('login with an invalid email -> 400 VALIDATION_FAILED', async () => {
    const e = await api.login('not-an-email', 'x').catch((x: unknown) => x);
    return expectApiError(e, 400, 'VALIDATION_FAILED');
  });

  await check('verify-otp with an unknown otpId -> 400 OTP_INVALID', async () => {
    const e = await api.verifyOtp('unknown-otp-id-123456', '123456').catch((x: unknown) => x);
    return expectApiError(e, 400, 'OTP_INVALID');
  });

  await check('POST /devices with a bogus ticket -> 400', async () => {
    await keys.generateKey();
    const e = await registerThisDevice({
      api,
      client,
      keys,
      info: { platform: 'android', appVersion: '0.1.0', model: 'smoke' },
      storage: store,
      ticket: { registrationTicket: 'A'.repeat(43), nonce: 'nonce-that-does-not-exist' },
    }).catch((x: unknown) => x);
    return expectApiError(e, 400, 'REGISTRATION_TICKET_INVALID');
  });

  await check('GET /me without a session -> 401 (no request sent without tokens)', async () => {
    const e = await api.me().catch((x: unknown) => x);
    if (!(e instanceof ApiError) || e.status !== 401) throw new Error('expected 401');
    return 'client refused locally';
  });

  await check('refresh signed by an unknown device -> 401 DEVICE_SIGNATURE_INVALID', async () => {
    memory.set('rt', 'A'.repeat(43));
    memory.set('device', '0193f0a0-0000-7000-8000-000000000999');
    await keys.generateKey();
    const e = await client.refreshSession().catch((x: unknown) => x);
    memory.clear();
    return expectApiError(e, 401, 'DEVICE_SIGNATURE_INVALID');
  });

  if (full) {
    const password = process.env.SMOKE_PASSWORD;
    if (!email || !password) {
      console.log('\n--full needs --email and SMOKE_PASSWORD in the environment.');
      failures += 1;
    } else {
      await fullFlow(api, client, keys, store, email, password);
    }
  } else {
    console.log('\n(full sign-in flow skipped: pass --full --email <addr> with SMOKE_PASSWORD set)');
  }

  console.log(`\n${failures === 0 ? 'ALL PASSED' : `${failures} FAILED`}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

async function fullFlow(
  api: ReturnType<typeof createAuthApi>,
  client: ApiClient,
  keys: SoftwareDeviceKey,
  store: { setDeviceId(id: string): Promise<void> },
  address: string,
  password: string,
): Promise<void> {
  const login = await api.login(address, password);
  if (login.status === 'approval_required') {
    // Phase 4: the account already has a device; the smoke script has none.
    console.log(
      `INFO  login -> approval_required (approve number ${login.number} on your registered phone; the smoke flow needs an account without devices)`,
    );
    return;
  }
  console.log(`PASS  login -> otp_required (expires in ${login.expiresIn}s)`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const code = (await rl.question('OTP email sent. Type the 6-digit code: ')).trim();
  rl.close();
  const ticket = await api.verifyOtp(login.otpId, code);
  console.log('PASS  verify-otp -> device_registration_required');
  const reg = await registerThisDevice({
    api,
    client,
    keys,
    info: { platform: 'android', appVersion: '0.1.0', model: 'smoke script', osVersion: `node ${process.versions.node}` },
    storage: store,
    ticket,
  });
  console.log(`PASS  POST /devices -> device ${reg.deviceId} (recovery codes: ${reg.recoveryCodes?.length ?? 0}, not printed)`);
  await check('GET /me', async () => (await api.me()).email);
  await check('GET /devices', async () => `${(await api.listDevices()).devices.length} device(s)`);
  await check('refresh (device-signed) then /me', async () => {
    client.clearAccessToken();
    await api.me();
  });
  await check('logout', async () => {
    await api.logout();
  });
  await check('after logout the session is dead', async () => {
    const e = await api.me().catch((x: unknown) => x);
    if (!(e instanceof ApiError) || e.status !== 401) throw new Error('expected 401');
  });
}

main().catch((error: unknown) => {
  console.error('Smoke test crashed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
