import { createRequire } from 'node:module';

/**
 * "No secrets in logs": runs real flows with LOG_LEVEL=debug and captures
 * everything written to stdout/stderr (pino writes to fd 1 via sonic-boom,
 * Nest's logger via process.stdout), then searches it for the secrets used.
 *
 * App modules are imported dynamically AFTER LOG_LEVEL is set, because the
 * env is validated when app.module is first imported (per test file).
 */
process.env.LOG_LEVEL = 'debug';

const fs = createRequire(import.meta.url)(
  'node:fs',
) as typeof import('node:fs');
const captured: string[] = [];
const toText = (chunk: unknown): string =>
  typeof chunk === 'string'
    ? chunk
    : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array
      ? Buffer.from(chunk).toString('utf8')
      : '';

const helpers = await import('./support/e2e-helpers.js');
const { default: request } = await import('supertest');

describe('Logs never contain secrets (e2e)', () => {
  let app: Awaited<ReturnType<typeof helpers.createTestApp>>;

  beforeAll(async () => {
    const origWriteSync = fs.writeSync.bind(fs);
    const origWrite = fs.write.bind(fs);
    vi.spyOn(fs, 'writeSync').mockImplementation(
      (fd: number, data: unknown, ...rest: unknown[]) => {
        if (fd === 1 || fd === 2) {
          captured.push(toText(data));
          return typeof data === 'string'
            ? Buffer.byteLength(data)
            : (data as Uint8Array).length;
        }
        return (origWriteSync as (...a: unknown[]) => number)(
          fd,
          data,
          ...rest,
        );
      },
    );
    vi.spyOn(fs, 'write').mockImplementation(
      (fd: number, data: unknown, ...rest: unknown[]) => {
        if (fd === 1 || fd === 2) {
          captured.push(toText(data));
          const cb = rest.find((r) => typeof r === 'function') as
            ((e: null, n: number) => void) | undefined;
          cb?.(null, toText(data).length);
          return;
        }
        (origWrite as (...a: unknown[]) => void)(fd, data, ...rest);
      },
    );
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      captured.push(toText(chunk));
      return true;
    });

    app = await helpers.createTestApp();
    await helpers.resetState(app);
    await helpers.setPolicy(app, {});
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  it('login, OTP, device registration, refresh, wrong password, reset: no password / OTP / token in logs', async () => {
    const server = app.getHttpServer();
    const user = await helpers.createUser(app);
    const device = await helpers.signInFirstDevice(app, user.email);
    const refreshed = await helpers.refreshRequest(app, device).expect(200);
    await helpers.flushRedis(app);
    await request(server)
      .post('/auth/login')
      .send({ email: user.email, password: 'wrong-but-secret-pw-77' })
      .expect(401);
    await request(server)
      .post('/auth/password/forgot')
      .send({ email: user.email })
      .expect(202);
    await request(server)
      .get('/me')
      .set(helpers.bearer(refreshed.body.accessToken))
      .expect(200);
    await request(server)
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"password":"leaky-json-secret-99"')
      .expect(400);
    await new Promise((r) => setTimeout(r, 300)); // background reset email + async log flush

    const otpEmails = (await helpers.queuedEmails(app)).filter(
      (e) => e.template === 'otp',
    );
    const secrets = [
      user.password,
      'wrong-but-secret-pw-77',
      'leaky-json-secret-99',
      device.accessToken,
      device.refreshToken,
      refreshed.body.accessToken as string,
      refreshed.body.refreshToken as string,
      ...(device.recoveryCodes ?? []),
    ];
    const logs = captured.join('');
    expect(logs.length).toBeGreaterThan(0); // sanity: logging was captured
    expect(logs).toContain('/auth/login');
    for (const secret of secrets) {
      expect(
        logs.includes(secret),
        `secret of length ${secret.length} found in logs`,
      ).toBe(false);
    }
    // 6-digit OTPs: match only as a standalone token (not inside ids/timestamps).
    for (const otp of otpEmails.map((e) => (e.data as { code: string }).code)) {
      expect(
        new RegExp(`(?<![0-9A-Za-z-])${otp}(?![0-9A-Za-z-])`).test(logs),
        'OTP found in logs',
      ).toBe(false);
    }
    expect(logs).not.toMatch(/authorization":\s*"Bearer/i);
  });
});
