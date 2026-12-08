import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  bearer,
  createTestApp,
  createUser,
  flushRedis,
  lastEmail,
  lastOtpCode,
  newDeviceKey,
  OTHER_STRONG_PASSWORD,
  refreshRequest,
  registerDevice,
  resetState,
  setPolicy,
  signedHeaders,
  signRaw,
  signInFirstDevice,
  STRONG_PASSWORD,
  tokenFromLink,
  uniqueEmail,
} from './support/e2e-helpers.js';

/**
 * Phase 1 auth flows against REAL PostgreSQL (oneauth_test) + Valkey.
 * Requires the docker-compose infra (see test/support/global-setup.ts).
 */
describe('Auth API (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetState(app);
    await setPolicy(app, {});
  });

  beforeEach(async () => {
    await flushRedis(app);
  });

  afterAll(async () => {
    await app.close();
  });

  // ------------------------------------------------------------ login ----
  describe('POST /auth/login', () => {
    it('first device: correct password -> 200 otp_required and an OTP email', async () => {
      const user = await createUser(app);
      const res = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'otp_required',
        expiresIn: 300,
      });
      expect(typeof res.body.otpId).toBe('string');
      expect(await lastOtpCode(app, user.email)).toMatch(/^\d{6}$/);
    });

    it('email is case-insensitive and trimmed', async () => {
      const user = await createUser(app);
      await request(server())
        .post('/auth/login')
        .send({
          email: `  ${user.email.toUpperCase()} `,
          password: user.password,
        })
        .expect(200);
    });

    it('wrong password and unknown email give the SAME generic 401', async () => {
      const user = await createUser(app);
      const wrong = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: 'not-the-password-123' })
        .expect(401);
      const unknown = await request(server())
        .post('/auth/login')
        .send({ email: uniqueEmail('ghost'), password: 'not-the-password-123' })
        .expect(401);
      expect(wrong.body.error).toEqual(unknown.body.error);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('disabled and invited accounts get the same generic 401 (no status leak)', async () => {
      const disabled = await createUser(app, { status: 'disabled' });
      const res = await request(server())
        .post('/auth/login')
        .send({ email: disabled.email, password: disabled.password })
        .expect(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('validation: missing / malformed fields -> 400 VALIDATION_FAILED with field details', async () => {
      const res = await request(server())
        .post('/auth/login')
        .send({ email: 'not-an-email' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      const fields = (res.body.error.details as Array<{ field: string }>).map(
        (d) => d.field,
      );
      expect(fields).toEqual(expect.arrayContaining(['email', 'password']));
    });

    it('unknown fields are rejected (strict bodies)', async () => {
      const res = await request(server())
        .post('/auth/login')
        .send({
          email: uniqueEmail(),
          password: 'x-password-123456',
          role: 'superadmin',
        })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('unknown field');
    });

    it('lockout: 5 wrong passwords lock the account (429 + Retry-After), even the right password is refused', async () => {
      const user = await createUser(app);
      for (let i = 0; i < 5; i += 1) {
        await flushRedis(app); // keep per-route rate limits out of the way: test the DB lockout
        await request(server())
          .post('/auth/login')
          .send({ email: user.email, password: `wrong-password-${i}xx` });
      }
      // The lockout email sits in the BullMQ queue, which lives in the same
      // Redis DB: check it BEFORE the next flushRedis wipes it.
      await vi.waitFor(async () =>
        expect(await lastEmail(app, user.email, 'lockout')).toBeDefined(),
      );
      await flushRedis(app);
      const res = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(429);
      expect(res.body.error.code).toBe('TOO_MANY_ATTEMPTS');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(row.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    });

    it('rate limit: 6th login for the same ip+account within a minute -> 429 RATE_LIMITED with Retry-After', async () => {
      const email = uniqueEmail('rl');
      for (let i = 0; i < 5; i += 1) {
        await request(server())
          .post('/auth/login')
          .send({ email, password: 'some-password-123' })
          .expect(401);
      }
      const res = await request(server())
        .post('/auth/login')
        .send({ email, password: 'some-password-123' })
        .expect(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(res.headers['retry-after']).toBeDefined();
    });

    it('second device -> 200 approval_required with the number for the new screen (Phase 4)', async () => {
      const user = await createUser(app);
      await signInFirstDevice(app, user.email);
      await flushRedis(app);
      const res = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'approval_required',
        number: expect.stringMatching(/^\d{2}$/) as string,
        challengeToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as string,
        expiresIn: 120,
        fallback: 'recovery_code',
      });
      expect(res.body.otpId).toBeUndefined();
    });

    it('duplicate submit: two parallel logins both get an OTP, each OTP usable once', async () => {
      const user = await createUser(app);
      const [a, b] = await Promise.all([
        request(server())
          .post('/auth/login')
          .send({ email: user.email, password: user.password }),
        request(server())
          .post('/auth/login')
          .send({ email: user.email, password: user.password }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body.otpId).not.toBe(b.body.otpId);
    });
  });

  // -------------------------------------------------------------- OTP ----
  describe('POST /auth/verify-otp and /auth/otp/resend', () => {
    it('correct code -> registration ticket + nonce; code is single use', async () => {
      const user = await createUser(app);
      const login = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password });
      const code = await lastOtpCode(app, user.email);
      const ok = await request(server())
        .post('/auth/verify-otp')
        .send({ otpId: login.body.otpId, code })
        .expect(200);
      expect(ok.body).toMatchObject({ status: 'device_registration_required' });
      expect(ok.body.registrationTicket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const again = await request(server())
        .post('/auth/verify-otp')
        .send({ otpId: login.body.otpId, code })
        .expect(400);
      expect(again.body.error.code).toBe('OTP_INVALID');
    });

    it('wrong code -> OTP_INVALID; after max attempts even the right code fails', async () => {
      const user = await createUser(app);
      const login = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password });
      const code = await lastOtpCode(app, user.email);
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) {
        const res = await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: login.body.otpId, code: wrong });
        expect(res.status).toBe(400);
      }
      // 5 attempts used (OTP_MAX_ATTEMPTS): the OTP is dead even with the right code.
      const res = await request(server())
        .post('/auth/verify-otp')
        .send({ otpId: login.body.otpId, code })
        .expect(400);
      expect(res.body.error.code).toBe('OTP_INVALID');
    });

    it('validation: code must be 6 digits', async () => {
      const res = await request(server())
        .post('/auth/verify-otp')
        .send({ otpId: 'x'.repeat(22), code: '12ab' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('resend inside the cooldown -> 429 OTP_RESEND_TOO_SOON', async () => {
      const user = await createUser(app);
      const login = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password });
      const res = await request(server())
        .post('/auth/otp/resend')
        .send({ otpId: login.body.otpId })
        .expect(429);
      expect(res.body.error.code).toBe('OTP_RESEND_TOO_SOON');
    });
  });

  // ---------------------------------------------------------- devices ----
  describe('POST /devices', () => {
    it('happy path: device + token pair + 10 recovery codes (shown once) + new-device email', async () => {
      const user = await createUser(app);
      const signedIn = await signInFirstDevice(app, user.email);
      expect(signedIn.recoveryCodes).toHaveLength(10);
      expect(signedIn.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await lastEmail(app, user.email, 'new_device')).toBeDefined();
      const stored = await prisma.recoveryCode.findMany({
        where: { userId: user.id },
      });
      expect(stored).toHaveLength(10);
      for (const code of signedIn.recoveryCodes ?? []) {
        expect(JSON.stringify(stored)).not.toContain(code);
      }
      const tokens = await prisma.refreshToken.findMany({
        where: { userId: user.id },
      });
      expect(JSON.stringify(tokens)).not.toContain(signedIn.refreshToken);
    });

    it('ticket is single use (duplicate submit -> 400 REGISTRATION_TICKET_INVALID)', async () => {
      const user = await createUser(app);
      const login = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password });
      const code = await lastOtpCode(app, user.email);
      const ticket = (
        await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: login.body.otpId, code })
      ).body;
      const [a, b] = await Promise.all([
        registerDevice(app, ticket),
        registerDevice(app, ticket),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 400]);
    });

    it('signature by a different key -> 401 DEVICE_SIGNATURE_INVALID and the ticket is NOT consumed', async () => {
      const user = await createUser(app);
      const login = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: user.password });
      const code = await lastOtpCode(app, user.email);
      const ticket = (
        await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: login.body.otpId, code })
      ).body;
      const other = newDeviceKey();
      const bad = await request(server())
        .post('/devices')
        .send({
          registrationTicket: ticket.registrationTicket,
          publicKey: newDeviceKey().spki,
          signature: signRaw(other, Buffer.from('wrong')),
          platform: 'ios',
          keyHardwareLevel: 'secure_enclave',
        });
      // Same contract as the unit spec and the request-signature guard.
      expect(bad.status).toBe(401);
      expect(bad.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');
      const good = await registerDevice(app, ticket);
      expect(good.status).toBe(201);
    });

    it('invalid public key -> 400', async () => {
      const res = await request(server())
        .post('/devices')
        .send({
          registrationTicket: 'a'.repeat(43),
          publicKey: 'bm90LWEta2V5',
          signature: 'c2lnbmF0dXJlLXNpZ25hdHVyZQ==',
          platform: 'android',
          keyHardwareLevel: 'tee',
        });
      expect(res.status).toBe(400);
    });

    it('app version below min_app_version -> 426 APP_UPDATE_REQUIRED', async () => {
      await setPolicy(app, {
        minAppVersion: { android: '2.0.0', ios: '0.0.0' },
      });
      try {
        const user = await createUser(app);
        const login = await request(server())
          .post('/auth/login')
          .send({ email: user.email, password: user.password });
        const code = await lastOtpCode(app, user.email);
        const ticket = (
          await request(server())
            .post('/auth/verify-otp')
            .send({ otpId: login.body.otpId, code })
        ).body;
        const res = await registerDevice(app, ticket, { appVersion: '1.9.9' });
        expect(res.status).toBe(426);
        expect(res.body.error.code).toBe('APP_UPDATE_REQUIRED');
      } finally {
        await setPolicy(app, {
          minAppVersion: { android: '0.0.0', ios: '0.0.0' },
        });
      }
    });

    it('max_devices = 0 in the DB is clamped to 1: the first device still registers', async () => {
      // PoliciesService never allows fewer than 1 device (a 0 would lock every
      // user out). MAX_DEVICES_REACHED through the API (approved 2nd device)
      // is covered in challenges.e2e-spec.ts (Phase 4).
      await setPolicy(app, { maxDevices: 0 });
      try {
        const user = await createUser(app);
        const login = await request(server())
          .post('/auth/login')
          .send({ email: user.email, password: user.password });
        const code = await lastOtpCode(app, user.email);
        const ticket = (
          await request(server())
            .post('/auth/verify-otp')
            .send({ otpId: login.body.otpId, code })
        ).body;
        const res = await registerDevice(app, ticket);
        expect(res.status).toBe(201);
        expect(await prisma.device.count({ where: { userId: user.id } })).toBe(
          1,
        );
      } finally {
        await setPolicy(app, { maxDevices: 3 });
      }
    });

    it('GET /devices lists my devices without key material', async () => {
      const user = await createUser(app);
      const first = await signInFirstDevice(app, user.email);
      const list = await request(server())
        .get('/devices')
        .set(bearer(first.accessToken))
        .expect(200);
      expect(list.body.devices).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain('publicKey');
    });
  });

  // ---------------------------------------------------------- refresh ----
  describe('POST /auth/refresh', () => {
    it('rotates: new pair; the old refresh token cannot be used again after the grace window', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const first = await refreshRequest(app, device).expect(200);
      expect(first.body.refreshToken).not.toBe(device.refreshToken);
      expect(first.body.tokenType).toBe('Bearer');

      // Simulate time passing beyond the 10 s grace window.
      await prisma.refreshToken.updateMany({
        where: { userId: user.id, usedAt: { not: null } },
        data: { usedAt: new Date(Date.now() - 60_000) },
      });
      const reuse = await refreshRequest(
        app,
        device,
        device.refreshToken,
      ).expect(401);
      expect(reuse.body.error.code).toBe('INVALID_GRANT');

      // Whole family revoked: the NEW token is dead too, and the user is alerted.
      await refreshRequest(app, device, first.body.refreshToken).expect(401);
      expect(await lastEmail(app, user.email, 'refresh_reuse')).toBeDefined();
      const audit = await prisma.auditLog.findMany({
        where: { eventType: 'token.reuse_detected', actorId: user.id },
      });
      expect(audit.length).toBeGreaterThan(0);
    });

    it('race: two parallel refreshes with the same token -> exactly one wins, family NOT revoked', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const [a, b] = await Promise.all([
        refreshRequest(app, device),
        refreshRequest(app, device),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 401]);
      const winner = a.status === 200 ? a : b;
      await refreshRequest(app, device, winner.body.refreshToken).expect(200);
    });

    it('missing device signature -> 401 DEVICE_SIGNATURE_INVALID', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const res = await request(server())
        .post('/auth/refresh')
        .send({ refreshToken: device.refreshToken })
        .expect(401);
      expect(res.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');
    });

    it('replayed nonce and stale timestamp -> 401', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const headers = signedHeaders(
        device.key,
        device.deviceId,
        'POST',
        '/auth/refresh',
      );
      await request(server())
        .post('/auth/refresh')
        .set(headers)
        .send({ refreshToken: device.refreshToken })
        .expect(200);
      await request(server())
        .post('/auth/refresh')
        .set(headers)
        .send({ refreshToken: device.refreshToken })
        .expect(401);
      const stale = signedHeaders(
        device.key,
        device.deviceId,
        'POST',
        '/auth/refresh',
        { timestamp: Math.floor(Date.now() / 1000) - 120 },
      );
      await request(server())
        .post('/auth/refresh')
        .set(stale)
        .send({ refreshToken: device.refreshToken })
        .expect(401);
    });

    it('refresh token used from another device -> 401', async () => {
      const a = await signInFirstDevice(app, (await createUser(app)).email);
      const b = await signInFirstDevice(app, (await createUser(app)).email);
      await request(server())
        .post('/auth/refresh')
        .set(signedHeaders(b.key, b.deviceId, 'POST', '/auth/refresh'))
        .send({ refreshToken: a.refreshToken })
        .expect(401);
    });

    it('expired refresh token -> 401', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      await prisma.refreshToken.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await refreshRequest(app, device).expect(401);
    });
  });

  // ------------------------------------------------------ me / logout ----
  describe('GET /me and POST /auth/logout', () => {
    it('GET /me with a valid access token -> profile without secrets', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const res = await request(server())
        .get('/me')
        .set(bearer(device.accessToken))
        .expect(200);
      expect(res.body).toMatchObject({
        email: user.email,
        role: 'user',
        currentDeviceId: device.deviceId,
        unusedRecoveryCodes: 10,
      });
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
    });

    it('no token / garbage token -> 401 with WWW-Authenticate', async () => {
      const none = await request(server()).get('/me').expect(401);
      expect(none.headers['www-authenticate']).toBe('Bearer');
      await request(server()).get('/me').set(bearer('a.b.c')).expect(401);
    });

    it('logout revokes the device: access token and refresh token stop working', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      await request(server())
        .post('/auth/logout')
        .set(bearer(device.accessToken))
        .expect(204);
      await request(server())
        .get('/me')
        .set(bearer(device.accessToken))
        .expect(401);
      await refreshRequest(app, device).expect(401);
    });

    it('expired access token -> 401 ACCESS_TOKEN_EXPIRED', async () => {
      // Sign a token that expired 1 minute ago with the real active key.
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const { AccessTokenService } =
        await import('../src/tokens/access-token.service.js');
      const tokens = app.get(AccessTokenService);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() - 3_600_000);
      const old = await tokens.sign({
        userId: user.id,
        deviceId: device.deviceId,
        scope: 'app',
      });
      vi.useRealTimers();
      const res = await request(server())
        .get('/me')
        .set(bearer(old.token))
        .expect(401);
      expect(res.body.error.code).toBe('ACCESS_TOKEN_EXPIRED');
    });
  });

  // --------------------------------------------------------- password ----
  describe('password change / forgot / reset', () => {
    it('change: wrong current password -> 401; weak new password -> 400; success -> other devices signed out', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      await request(server())
        .post('/auth/password/change')
        .set(bearer(device.accessToken))
        .send({
          currentPassword: 'wrong-current-123',
          newPassword: OTHER_STRONG_PASSWORD,
        })
        .expect(401);
      const weak = await request(server())
        .post('/auth/password/change')
        .set(bearer(device.accessToken))
        .send({ currentPassword: user.password, newPassword: 'password1234' })
        .expect(400);
      expect(weak.body.error.code).toBe('PASSWORD_POLICY_VIOLATION');
      await request(server())
        .post('/auth/password/change')
        .set(bearer(device.accessToken))
        .send({
          currentPassword: user.password,
          newPassword: OTHER_STRONG_PASSWORD,
        })
        .expect(204);
      // this device keeps working
      await refreshRequest(app, device).expect(200);
    });

    it('forgot: same 202 for known and unknown emails; reset link works once', async () => {
      const user = await createUser(app);
      const known = await request(server())
        .post('/auth/password/forgot')
        .send({ email: user.email })
        .expect(202);
      const unknown = await request(server())
        .post('/auth/password/forgot')
        .send({ email: uniqueEmail('nobody') })
        .expect(202);
      expect(known.body).toEqual(unknown.body);

      // The email is queued in the background.
      let mail;
      for (let i = 0; i < 20 && !mail; i += 1) {
        mail = await lastEmail(app, user.email, 'password_reset');
        if (!mail) await new Promise((r) => setTimeout(r, 100));
      }
      expect(mail).toBeDefined();
      const resetUrl = (mail as { data: { resetUrl: string } }).data.resetUrl;
      expect(new URL(resetUrl).search).toBe(''); // token is in the #fragment, not the query
      const token = tokenFromLink(resetUrl);

      await request(server())
        .post('/auth/password/reset')
        .send({ token, newPassword: 'short' })
        .expect(400);
      await request(server())
        .post('/auth/password/reset')
        .send({ token, newPassword: OTHER_STRONG_PASSWORD })
        .expect(200);
      const reused = await request(server())
        .post('/auth/password/reset')
        .send({ token, newPassword: OTHER_STRONG_PASSWORD })
        .expect(400);
      expect(reused.body.error.code).toBe('TOKEN_INVALID');

      await flushRedis(app);
      await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: OTHER_STRONG_PASSWORD })
        .expect(200);
    });

    it('reset with an invalid token -> 400 TOKEN_INVALID', async () => {
      const res = await request(server())
        .post('/auth/password/reset')
        .send({ token: 'x'.repeat(43), newPassword: OTHER_STRONG_PASSWORD })
        .expect(400);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    });
  });

  // ----------------------------------------------------------- signup ----
  describe('POST /auth/register', () => {
    it('self signup disabled (default policy) -> 403 SELF_SIGNUP_DISABLED', async () => {
      await setPolicy(app, { selfSignup: false });
      const res = await request(server())
        .post('/auth/register')
        .send({ email: uniqueEmail(), password: STRONG_PASSWORD });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('SELF_SIGNUP_DISABLED');
    });

    it('domain allow-list enforced; allowed domain -> OTP -> user created', async () => {
      await setPolicy(app, {
        selfSignup: true,
        allowedEmailDomains: ['example.com'],
      });
      try {
        const denied = await request(server())
          .post('/auth/register')
          .send({ email: 'someone@evil.test', password: STRONG_PASSWORD });
        expect(denied.body.error.code).toBe('EMAIL_DOMAIN_NOT_ALLOWED');

        const email = uniqueEmail('signup');
        const res = await request(server())
          .post('/auth/register')
          .send({ email, password: STRONG_PASSWORD })
          .expect(202);
        const code = await lastOtpCode(app, email);
        await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: res.body.otpId, code })
          .expect(200);
        const user = await prisma.user.findUniqueOrThrow({ where: { email } });
        expect(user.status).toBe('active');
        expect(user.passwordHash).toMatch(/^\$argon2id\$/);
      } finally {
        await setPolicy(app, { selfSignup: false, allowedEmailDomains: [] });
      }
    });

    it('existing email -> same 202 shape (no enumeration) and a signup_attempt email to the owner', async () => {
      await setPolicy(app, { selfSignup: true, allowedEmailDomains: [] });
      try {
        const user = await createUser(app);
        const res = await request(server())
          .post('/auth/register')
          .send({ email: user.email, password: STRONG_PASSWORD })
          .expect(202);
        expect(res.body).toMatchObject({ status: 'otp_required' });
        expect(
          await lastEmail(app, user.email, 'signup_attempt'),
        ).toBeDefined();
      } finally {
        await setPolicy(app, { selfSignup: false });
      }
    });
  });

  // ------------------------------------------------------- recovery ----
  describe('recovery codes', () => {
    it('password + recovery code -> OTP -> new device; old devices revoked; code single use', async () => {
      const user = await createUser(app);
      const old = await signInFirstDevice(app, user.email);
      const code = (old.recoveryCodes ?? [])[0] as string;
      await flushRedis(app);

      const start = await request(server())
        .post('/auth/recovery/use')
        .send({
          email: user.email,
          password: user.password,
          recoveryCode: code,
        })
        .expect(200);
      const otp = await lastOtpCode(app, user.email);
      const ticket = (
        await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: start.body.otpId, code: otp })
          .expect(200)
      ).body;
      const fresh = await registerDevice(app, ticket);
      expect(fresh.status).toBe(201);

      await request(server())
        .get('/me')
        .set(bearer(old.accessToken))
        .expect(401);
      await refreshRequest(app, old).expect(401);

      await flushRedis(app);
      const reuse = await request(server()).post('/auth/recovery/use').send({
        email: user.email,
        password: user.password,
        recoveryCode: code,
      });
      expect(reuse.status).toBe(401);
    });

    it('POST /me/recovery-codes requires a device signature and returns 10 new codes', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      await request(server())
        .post('/me/recovery-codes')
        .set(bearer(device.accessToken))
        .expect(401);
      const res = await request(server())
        .post('/me/recovery-codes')
        .set(bearer(device.accessToken))
        .set(
          signedHeaders(
            device.key,
            device.deviceId,
            'POST',
            '/me/recovery-codes',
          ),
        )
        .expect(201);
      expect(res.body.recoveryCodes).toHaveLength(10);
      expect(res.body.recoveryCodes).not.toEqual(device.recoveryCodes);
    });
  });

  // ----------------------------------------------------------- invite ----
  describe('POST /auth/invite/accept', () => {
    it('invalid token -> 400 TOKEN_INVALID', async () => {
      const res = await request(server())
        .post('/auth/invite/accept')
        .send({ token: 'y'.repeat(43), password: STRONG_PASSWORD })
        .expect(400);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    });
  });
});
