import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  ALLOWED_ORIGIN,
  type AdminBrowser,
  adminHeaders,
  adminLogin,
  adminReauth,
  bearer,
  createTestApp,
  createUser,
  flushRedis,
  lastEmail,
  lastOtpCode,
  refreshRequest,
  registerDevice,
  resetState,
  setPolicy,
  signedHeaders,
  signInFirstDevice,
  type SignedInDevice,
  tokenFromLink,
  uniqueEmail,
} from './support/e2e-helpers.js';

/**
 * Phase 5 (doc 3.18 / 4.7 / 4.8 / 4.9 / 9.8 / 9.12): encrypted backups,
 * lost-phone recovery (codes + assisted), device management. Real PostgreSQL
 * + Valkey; no email worker (emails are read from the queue).
 */

const WRAPPED_KEY_BYTES = 60;

/** A syntactically valid upload. The bytes are random: the server never decrypts. */
function backupBody(
  baseVersion: number | null,
  ciphertextBytes = 512,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    baseVersion,
    formatVersion: 1,
    cipher: 'AES-256-GCM',
    kdf: {
      algorithm: 'argon2id',
      salt: randomBytes(16).toString('base64'),
      memoryKiB: 19_456,
      iterations: 2,
      parallelism: 1,
    },
    wrappedVaultKey: randomBytes(WRAPPED_KEY_BYTES).toString('base64'),
    ciphertext: randomBytes(ciphertextBytes).toString('base64'),
    ...overrides,
  };
}

async function waitFor<T>(
  probe: () => Promise<T | null | undefined | false>,
  what: string,
  timeoutMs = 5_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('Phase 5: backups, recovery, device management (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let admin: SignedInDevice & { userId: string };
  /** Phase 6: admin console session (cookie + CSRF). */
  let browser: AdminBrowser;
  const server = () => app.getHttpServer();

  function signed(
    device: SignedInDevice,
    method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
  ): request.Test {
    const verb = method.toLowerCase() as
      'get' | 'put' | 'post' | 'patch' | 'delete';
    return request(server())
      [verb](path)
      .set(bearer(device.accessToken))
      .set(signedHeaders(device.key, device.deviceId, method, path));
  }

  const upload = (
    device: SignedInDevice,
    body: Record<string, unknown>,
  ): request.Test => signed(device, 'PUT', '/backups').send(body);

  async function newUserWithPhone(): Promise<
    SignedInDevice & { userId: string; password: string }
  > {
    const user = await createUser(app);
    const phone = await signInFirstDevice(app, user.email);
    await flushRedis(app);
    return { ...phone, userId: user.id, password: user.password };
  }

  async function auditRows(eventType: string, targetOrActor: string) {
    return prisma.auditLog.findMany({
      where: {
        eventType,
        OR: [{ actorId: targetOrActor }, { targetId: targetOrActor }],
      },
      orderBy: { occurredAt: 'asc' },
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetState(app);
    await setPolicy(app, {});
    const adminUser = await createUser(app, {
      role: 'superadmin',
      email: uniqueEmail('admin'),
    });
    admin = {
      ...(await signInFirstDevice(app, adminUser.email)),
      userId: adminUser.id,
    };
    await flushRedis(app);
    browser = await adminLogin(app, admin);
  });

  beforeEach(async () => {
    await flushRedis(app);
  });

  afterAll(async () => {
    await app.close();
  });

  // ================================================ clock consistency ====
  describe('database clock (regression: non-UTC server TimeZone)', () => {
    it('sessions run in UTC and Prisma reads DB now() without an hours-long shift', async () => {
      const [row] = await prisma.$queryRaw<
        { tz: string; dbNow: Date }[]
      >`SELECT current_setting('TimeZone') AS tz, now() AS "dbNow"`;
      expect(row?.tz).toBe('UTC');
      expect(Math.abs((row?.dbNow.getTime() ?? 0) - Date.now())).toBeLessThan(
        60_000,
      );
    });
  });

  // ============================================================ backups ====
  describe('encrypted backups', () => {
    it('upload -> list (metadata only) -> download latest + by version: bytes round-trip unchanged', async () => {
      const phone = await newUserWithPhone();
      const body = backupBody(null);
      const put = await upload(phone, body).expect(201);
      expect(put.body).toMatchObject({
        version: 1,
        sizeBytes: 512,
        prunedVersions: 0,
      });

      const list = await request(server())
        .get('/backups')
        .set(bearer(phone.accessToken))
        .expect(200);
      expect(list.body).toMatchObject({
        latestVersion: 1,
        keepVersions: 5,
        maxBytes: 262_144,
      });
      expect(list.body.backups).toHaveLength(1);
      expect(list.body.backups[0]).toMatchObject({
        version: 1,
        kdfAlgorithm: 'argon2id',
        createdByDevice: { id: phone.deviceId },
      });
      expect(list.body.backups[0]).not.toHaveProperty('ciphertext');
      expect(list.body.backups[0]).not.toHaveProperty('wrappedVaultKey');

      const latest = await signed(phone, 'GET', '/backups/latest').expect(200);
      expect(latest.body).toMatchObject({
        version: 1,
        formatVersion: 1,
        cipher: 'AES-256-GCM',
        ciphertext: body.ciphertext,
        wrappedVaultKey: body.wrappedVaultKey,
        kdf: body.kdf,
        createdByDeviceId: phone.deviceId,
      });
      const v1 = await signed(phone, 'GET', '/backups/1').expect(200);
      expect(v1.body.ciphertext).toBe(body.ciphertext);

      // Stored exactly as sent: opaque bytes, no server-side decoding/plaintext.
      const row = await prisma.vaultBackup.findFirstOrThrow({
        where: { userId: phone.userId },
      });
      expect(Buffer.from(row.ciphertext).toString('base64')).toBe(
        body.ciphertext,
      );
      expect(row.sizeBytes).toBe(512);

      const uploaded = await auditRows('backup.uploaded', phone.userId);
      expect(uploaded).toHaveLength(1);
      expect(uploaded[0]?.metadata).toMatchObject({
        version: 1,
        sizeBytes: 512,
      });
      expect(JSON.stringify(uploaded[0]?.metadata)).not.toContain(
        String(body.ciphertext).slice(0, 20),
      );
      expect(await auditRows('backup.downloaded', phone.userId)).toHaveLength(
        2,
      );
    });

    it('empty state: list is empty, latest -> 404 NOT_FOUND (audited as failure)', async () => {
      const phone = await newUserWithPhone();
      const list = await request(server())
        .get('/backups')
        .set(bearer(phone.accessToken))
        .expect(200);
      expect(list.body).toMatchObject({ backups: [], latestVersion: null });
      const res = await signed(phone, 'GET', '/backups/latest').expect(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      const rows = await auditRows('backup.downloaded', phone.userId);
      expect(rows.at(-1)?.result).toBe('failure');
    });

    it('baseVersion must match the latest: stale / duplicate submit -> 409 BACKUP_VERSION_CONFLICT with latestVersion', async () => {
      const phone = await newUserWithPhone();
      await upload(phone, backupBody(null)).expect(201);
      // Double submit of the same first upload (baseVersion null again).
      const dup = await upload(phone, backupBody(null)).expect(409);
      expect(dup.body.error.code).toBe('BACKUP_VERSION_CONFLICT');
      expect(dup.body.error.details).toEqual({ latestVersion: 1 });
      await upload(phone, backupBody(1)).expect(201);
      const stale = await upload(phone, backupBody(1)).expect(409);
      expect(stale.body.error.details).toEqual({ latestVersion: 2 });
      const future = await upload(phone, backupBody(7)).expect(409);
      expect(future.body.error.details).toEqual({ latestVersion: 2 });
    });

    it('two concurrent uploads on the same base: exactly one wins, the other gets 409', async () => {
      const phone = await newUserWithPhone();
      const results = await Promise.all([
        upload(phone, backupBody(null)),
        upload(phone, backupBody(null)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(
        await prisma.vaultBackup.count({ where: { userId: phone.userId } }),
      ).toBe(1);
    });

    it('keeps only the last 5 versions (older ones pruned on upload)', async () => {
      const phone = await newUserWithPhone();
      let base: number | null = null;
      for (let i = 0; i < 7; i += 1) {
        const res = await upload(phone, backupBody(base, 64)).expect(201);
        base = res.body.version as number;
      }
      const versions = (
        await prisma.vaultBackup.findMany({
          where: { userId: phone.userId },
          select: { version: true },
          orderBy: { version: 'asc' },
        })
      ).map((r) => r.version);
      expect(versions).toEqual([3, 4, 5, 6, 7]);
      await signed(phone, 'GET', '/backups/1').expect(404);
      await signed(phone, 'GET', '/backups/3').expect(200);
    });

    it('size limit: decoded ciphertext above BACKUP_MAX_BYTES -> 413 BACKUP_TOO_LARGE; at the limit -> 201', async () => {
      const phone = await newUserWithPhone();
      const tooBig = await upload(phone, backupBody(null, 262_145)).expect(413);
      expect(tooBig.body.error.code).toBe('BACKUP_TOO_LARGE');
      expect(tooBig.body.error.details).toEqual({
        maxBytes: 262_144,
        sizeBytes: 262_145,
      });
      await upload(phone, backupBody(null, 262_144)).expect(201);
    });

    it('a body far above the route limit -> 413 PAYLOAD_TOO_LARGE before any parsing', async () => {
      const phone = await newUserWithPhone();
      const res = await upload(
        phone,
        backupBody(null, 16, { ciphertext: 'A'.repeat(400 * 1024) }),
      ).expect(413);
      expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it.each([
      ['unsupported formatVersion', { formatVersion: 2 }],
      ['cipher not allow-listed', { cipher: 'AES-128-CBC' }],
      [
        'kdf not allow-listed',
        {
          kdf: {
            algorithm: 'pbkdf2',
            salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
            iterations: 1,
          },
        },
      ],
      [
        'argon2 memory below the floor',
        {
          kdf: {
            algorithm: 'argon2id',
            salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
            memoryKiB: 1024,
            iterations: 2,
            parallelism: 1,
          },
        },
      ],
      ['wrapped key wrong length', { wrappedVaultKey: 'AAAA' }],
      ['ciphertext not base64', { ciphertext: '***not base64***' }],
      ['plaintext smuggled in', { accounts: [{ secret: 'JBSWY3DPEHPK3PXP' }] }],
    ])(
      'malformed upload (%s) -> 400 VALIDATION_FAILED, nothing stored',
      async (_label, overrides) => {
        const phone = await newUserWithPhone();
        const res = await upload(phone, backupBody(null, 64, overrides)).expect(
          400,
        );
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(
          await prisma.vaultBackup.count({ where: { userId: phone.userId } }),
        ).toBe(0);
      },
    );

    it('permissions: no token -> 401; bearer without device signature -> 401 for upload/download/delete', async () => {
      const phone = await newUserWithPhone();
      await request(server()).get('/backups').expect(401);
      await request(server())
        .put('/backups')
        .send(backupBody(null))
        .expect(401);
      await request(server())
        .put('/backups')
        .set(bearer(phone.accessToken))
        .send(backupBody(null))
        .expect(401);
      await request(server())
        .get('/backups/latest')
        .set(bearer(phone.accessToken))
        .expect(401);
      await request(server())
        .delete('/backups')
        .set(bearer(phone.accessToken))
        .expect(401);
      // A signature made for another path does not authorise this one.
      await request(server())
        .get('/backups/latest')
        .set(bearer(phone.accessToken))
        .set(signedHeaders(phone.key, phone.deviceId, 'GET', '/backups/1'))
        .expect(401);
    });

    it("another user's backups are invisible (404), even by version number", async () => {
      const alice = await newUserWithPhone();
      await upload(alice, backupBody(null)).expect(201);
      const bob = await newUserWithPhone();
      await signed(bob, 'GET', '/backups/1').expect(404);
      await signed(bob, 'GET', '/backups/latest').expect(404);
      const list = await request(server())
        .get('/backups')
        .set(bearer(bob.accessToken))
        .expect(200);
      expect(list.body.backups).toEqual([]);
    });

    it('downloads are rate limited per device: the 11th within an hour -> 429', async () => {
      const phone = await newUserWithPhone();
      await upload(phone, backupBody(null, 64)).expect(201);
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) {
        statuses.push((await signed(phone, 'GET', '/backups/latest')).status);
      }
      expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
      expect(statuses[10]).toBe(429);
    });

    it('POST /backups/:version/restored audits backup.restored; unknown version -> 404', async () => {
      const phone = await newUserWithPhone();
      await upload(phone, backupBody(null, 64)).expect(201);
      await request(server())
        .post('/backups/1/restored')
        .set(bearer(phone.accessToken))
        .expect(204);
      await request(server())
        .post('/backups/9/restored')
        .set(bearer(phone.accessToken))
        .expect(404);
      expect(await auditRows('backup.restored', phone.userId)).toHaveLength(1);
    });

    it('DELETE /backups (signed) removes every version, audits and emails; then empty', async () => {
      const phone = await newUserWithPhone();
      await upload(phone, backupBody(null, 64)).expect(201);
      await upload(phone, backupBody(1, 64)).expect(201);
      const res = await signed(phone, 'DELETE', '/backups').expect(200);
      expect(res.body).toEqual({ deleted: 2 });
      expect(
        await prisma.vaultBackup.count({ where: { userId: phone.userId } }),
      ).toBe(0);
      expect(await auditRows('backup.deleted', phone.userId)).toHaveLength(1);
      expect(
        await lastEmail(app, phone.email, 'backups_deleted'),
      ).toBeDefined();
      // After turning backup off a new chain starts at version 1 again.
      const again = await upload(phone, backupBody(null, 64)).expect(201);
      expect(again.body.version).toBe(1);
    });
  });

  // ===================================================== recovery codes ====
  describe('recovery codes status + lost phone with a recovery code', () => {
    it('GET /me/recovery-codes/status: 10 fresh codes, not low; low at <= 2', async () => {
      const phone = await newUserWithPhone();
      const res = await request(server())
        .get('/me/recovery-codes/status')
        .set(bearer(phone.accessToken))
        .expect(200);
      expect(res.body).toEqual({ remaining: 10, total: 10, low: false });

      const codes = await prisma.recoveryCode.findMany({
        where: { userId: phone.userId },
        select: { id: true },
      });
      await prisma.recoveryCode.updateMany({
        where: { id: { in: codes.slice(0, 8).map((c) => c.id) } },
        data: { usedAt: new Date() },
      });
      const low = await request(server())
        .get('/me/recovery-codes/status')
        .set(bearer(phone.accessToken))
        .expect(200);
      expect(low.body).toEqual({ remaining: 2, total: 10, low: true });
      await request(server()).get('/me/recovery-codes/status').expect(401);
    });

    it('recovery code -> new device: old device wiped (DEVICE_REVOKED), refresh dead, email + audit; backup downloadable only on the new device', async () => {
      const old = await newUserWithPhone();
      await upload(old, backupBody(null, 64)).expect(201);
      const code = (old.recoveryCodes ?? [])[0] as string;

      const start = await request(server())
        .post('/auth/recovery/use')
        .send({ email: old.email, password: old.password, recoveryCode: code })
        .expect(200);
      const otp = await lastOtpCode(app, old.email);
      const ticket = (
        await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: start.body.otpId, code: otp })
          .expect(200)
      ).body;

      // Before the new device exists there is nothing that can download.
      await request(server())
        .get('/backups/latest')
        .set(bearer(ticket.registrationTicket as string))
        .expect(401);

      const fresh = await registerDevice(app, ticket);
      expect(fresh.status).toBe(201);
      const phone: SignedInDevice = {
        email: old.email,
        deviceId: fresh.body.device.id,
        key: fresh.key,
        accessToken: fresh.body.tokens.accessToken,
        refreshToken: fresh.body.tokens.refreshToken,
      };

      const wiped = await request(server())
        .get('/me')
        .set(bearer(old.accessToken))
        .expect(401);
      expect(wiped.body.error.code).toBe('DEVICE_REVOKED');
      expect(wiped.body.error.details).toEqual({ wipe: true });
      const refresh = await refreshRequest(app, old).expect(401);
      expect(refresh.body.error.code).toBe('DEVICE_REVOKED');

      const mail = await lastEmail(app, old.email, 'recovery_completed');
      expect(mail?.data).toMatchObject({ method: 'recovery_code' });
      const oldRow = await prisma.device.findUniqueOrThrow({
        where: { id: old.deviceId },
      });
      expect(oldRow).toMatchObject({
        status: 'revoked',
        revokeReason: 'recovered_on_new_device',
      });

      const latest = await signed(phone, 'GET', '/backups/latest').expect(200);
      expect(latest.body.version).toBe(1);
    });
  });

  // ================================================== assisted recovery ====
  describe('assisted recovery', () => {
    function requestRecovery(email: string): request.Test {
      return request(server())
        .post('/auth/recovery/request')
        .send({ email, reason: 'Lost my phone on the train' });
    }

    async function openRequest(userId: string) {
      return waitFor(
        () =>
          prisma.recoveryRequest.findFirst({
            where: { userId, status: { in: ['pending', 'approved'] } },
          }),
        'recovery request row',
      );
    }

    /** Moves the safety delay into the past (keeps delay_until >= requested_at). */
    async function elapseDelay(id: string) {
      await prisma.$executeRaw`UPDATE recovery_requests
        SET requested_at = now() - interval '25 hours',
            delay_until  = now() - interval '1 hour'
        WHERE id = ${id}::uuid`;
    }

    it('anonymous request: identical generic 202 for known, unknown and disabled accounts (no enumeration)', async () => {
      const phone = await newUserWithPhone();
      const disabled = await createUser(app, { status: 'disabled' });
      const known = await requestRecovery(phone.email).expect(202);
      const unknown = await requestRecovery(uniqueEmail('nobody')).expect(202);
      const off = await requestRecovery(disabled.email).expect(202);
      expect(known.body).toEqual({ status: 'request_received' });
      expect(unknown.body).toEqual(known.body);
      expect(off.body).toEqual(known.body);

      const row = await openRequest(phone.userId);
      expect(row.status).toBe('pending');
      expect(row.cancelTokenHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(row.ticketHash).toBeNull();
      expect(row.delayUntil.getTime() - row.requestedAt.getTime()).toBe(
        24 * 3_600_000,
      );
      const userMail = await waitFor(
        () => lastEmail(app, phone.email, 'assisted_recovery_requested'),
        'user email',
      );
      expect(userMail.data.cancelUrl).toMatch(
        /\/auth\/recovery\/cancel#token=/,
      );
      const adminMail = await waitFor(
        () => lastEmail(app, admin.email, 'assisted_recovery_admin'),
        'admin email',
      );
      expect(adminMail.data.userEmail).toBe(phone.email);
      expect(
        await prisma.recoveryRequest.count({ where: { userId: disabled.id } }),
      ).toBe(0);
    });

    it('validation: bad email / control characters in reason -> 400', async () => {
      await request(server())
        .post('/auth/recovery/request')
        .send({ email: 'not-an-email' })
        .expect(400);
      await request(server())
        .post('/auth/recovery/request')
        .send({ email: uniqueEmail(), reason: 'a\u0000b' })
        .expect(400);
      await request(server())
        .post('/auth/recovery/request')
        .send({ email: uniqueEmail(), extra: 1 })
        .expect(400);
    });

    it('a second request while one is open creates nothing new (still the generic 202)', async () => {
      const phone = await newUserWithPhone();
      await requestRecovery(phone.email).expect(202);
      const first = await openRequest(phone.userId);
      await requestRecovery(phone.email).expect(202);
      await waitFor(
        async () =>
          (await auditRows('recovery.requested', phone.userId)).some(
            (r) => r.result === 'denied',
          ),
        'denied audit',
      );
      const all = await prisma.recoveryRequest.findMany({
        where: { userId: phone.userId },
      });
      expect(all.map((r) => r.id)).toEqual([first.id]);
    });

    it('anonymous request endpoint is rate limited per IP (429)', async () => {
      let last = 0;
      for (let i = 0; i < 7; i += 1) {
        last = (await requestRecovery(uniqueEmail('rl'))).status;
        if (last === 429) break;
      }
      expect(last).toBe(429);
    });

    it('full lifecycle: admin sees it, approve blocked until delay, approve -> ticket email -> ticket + password + OTP -> new device; old devices revoked; ticket single use', async () => {
      await adminReauth(app, admin, browser);
      const old = await newUserWithPhone();
      await requestRecovery(old.email).expect(202);
      const row = await openRequest(old.userId);

      const list = await request(server())
        .get('/admin/recovery-requests?status=pending')
        .set(adminHeaders(browser))
        .expect(200);
      const item = (list.body.items as Array<Record<string, unknown>>).find(
        (i) => i.id === row.id,
      );
      expect(item).toMatchObject({
        status: 'pending',
        canApprove: false,
        reason: 'Lost my phone on the train',
        user: { id: old.userId, email: old.email },
      });
      expect(item).not.toHaveProperty('cancelTokenHash');
      expect(item).not.toHaveProperty('ticketHash');

      const early = await request(server())
        .post(`/admin/recovery-requests/${row.id}/approve`)
        .set(adminHeaders(browser))
        .send({})
        .expect(409);
      expect(early.body.error.code).toBe('RECOVERY_DELAY_NOT_ELAPSED');

      await elapseDelay(row.id);
      const approved = await request(server())
        .post(`/admin/recovery-requests/${row.id}/approve`)
        .set(adminHeaders(browser))
        .send({ notes: 'Verified by phone call' })
        .expect(200);
      expect(approved.body.status).toBe('approved');
      expect(approved.body).not.toHaveProperty('ticketHash');

      // Double click on approve -> 409, nothing changes.
      const again = await request(server())
        .post(`/admin/recovery-requests/${row.id}/approve`)
        .set(adminHeaders(browser))
        .send({})
        .expect(409);
      expect(again.body.error.code).toBe('INVALID_STATE_TRANSITION');

      const mail = await lastEmail(
        app,
        old.email,
        'assisted_recovery_approved',
      );
      const recoveryTicket = mail?.data.ticket as string;
      expect(recoveryTicket).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
      const stored = await prisma.recoveryRequest.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(stored.ticketHash).not.toContain(recoveryTicket);
      await flushRedis(app);

      // The user's open-request view (bearer) shows the approval, never the ticket.
      const mine = await request(server())
        .get('/me/recovery-requests')
        .set(bearer(old.accessToken))
        .expect(200);
      expect(mine.body.requests[0]).toMatchObject({
        id: row.id,
        status: 'approved',
      });
      expect(JSON.stringify(mine.body)).not.toContain(recoveryTicket);

      // Wrong password + valid ticket -> generic 401.
      const wrong = await request(server())
        .post('/auth/recovery/use')
        .send({
          email: old.email,
          password: 'wrong-password-123456',
          recoveryTicket,
        })
        .expect(401);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

      const start = await request(server())
        .post('/auth/recovery/use')
        .send({ email: old.email, password: old.password, recoveryTicket })
        .expect(200);
      const otp = await lastOtpCode(app, old.email);
      const ticket = (
        await request(server())
          .post('/auth/verify-otp')
          .send({ otpId: start.body.otpId, code: otp })
          .expect(200)
      ).body;
      const fresh = await registerDevice(app, ticket);
      expect(fresh.status).toBe(201);

      const done = await prisma.recoveryRequest.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(done.status).toBe('completed');
      expect(done.completedAt).not.toBeNull();
      const wiped = await request(server())
        .get('/me')
        .set(bearer(old.accessToken))
        .expect(401);
      expect(wiped.body.error.code).toBe('DEVICE_REVOKED');
      const completed = await lastEmail(app, old.email, 'recovery_completed');
      expect(completed?.data).toMatchObject({ method: 'assisted' });
      expect(
        await auditRows('recovery.request_completed', old.userId),
      ).toHaveLength(1);

      // Single use: the same ticket no longer starts a recovery.
      await flushRedis(app);
      await request(server())
        .post('/auth/recovery/use')
        .send({ email: old.email, password: old.password, recoveryTicket })
        .expect(401);
    });

    it('reject: request ends, user emailed, a later approve -> 409', async () => {
      await adminReauth(app, admin, browser);
      const phone = await newUserWithPhone();
      await requestRecovery(phone.email).expect(202);
      const row = await openRequest(phone.userId);
      const res = await request(server())
        .post(`/admin/recovery-requests/${row.id}/reject`)
        .set(adminHeaders(browser))
        .send({ notes: 'Could not verify identity' })
        .expect(200);
      expect(res.body.status).toBe('rejected');
      expect(
        await lastEmail(app, phone.email, 'assisted_recovery_rejected'),
      ).toBeDefined();
      await elapseDelay(row.id);
      await request(server())
        .post(`/admin/recovery-requests/${row.id}/approve`)
        .set(adminHeaders(browser))
        .send({})
        .expect(409);
    });

    it('admin endpoints: no session -> 401, bearer token (any user) -> 401, bad id -> 400, unknown id -> 404', async () => {
      const phone = await newUserWithPhone();
      await request(server()).get('/admin/recovery-requests').expect(401);
      for (const token of [phone.accessToken, admin.accessToken]) {
        await request(server())
          .get('/admin/recovery-requests')
          .set(bearer(token))
          .expect(401);
      }
      await adminReauth(app, admin, browser);
      await request(server())
        .post('/admin/recovery-requests/not-a-uuid/approve')
        .set(adminHeaders(browser))
        .send({})
        .expect(400);
      await request(server())
        .post(
          '/admin/recovery-requests/0190f000-0000-7000-8000-0000000000aa/approve',
        )
        .set(adminHeaders(browser))
        .send({})
        .expect(404);
    });

    it('expiry: a pending request past expires_at becomes "expired" and can no longer be approved', async () => {
      await adminReauth(app, admin, browser);
      const phone = await newUserWithPhone();
      await requestRecovery(phone.email).expect(202);
      const row = await openRequest(phone.userId);
      await prisma.$executeRaw`UPDATE recovery_requests
        SET requested_at = now() - interval '200 hours',
            delay_until  = now() - interval '176 hours',
            expires_at   = now() - interval '1 minute'
        WHERE id = ${row.id}::uuid`;
      const res = await request(server())
        .post(`/admin/recovery-requests/${row.id}/approve`)
        .set(adminHeaders(browser))
        .send({})
        .expect(409);
      expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');
      const after = await prisma.recoveryRequest.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(after.status).toBe('expired');
      expect(await auditRows('recovery.request_expired', row.id)).toHaveLength(
        1,
      );
    });

    it('cancel link: GET shows a no-JS form (never changes anything); POST with the token cancels; reuse shows "Nothing to cancel"', async () => {
      const phone = await newUserWithPhone();
      await requestRecovery(phone.email).expect(202);
      const row = await openRequest(phone.userId);
      const mail = await waitFor(
        () => lastEmail(app, phone.email, 'assisted_recovery_requested'),
        'user email',
      );
      const token = tokenFromLink(mail.data.cancelUrl);

      const page = await request(server())
        .get('/auth/recovery/cancel')
        .expect(200)
        .expect('Content-Type', /text\/html/)
        .expect('Cache-Control', 'no-store');
      expect(page.text).toContain('Cancel account recovery');
      expect(page.text).toContain('<form');
      expect(page.headers['content-security-policy']).toContain(
        "script-src 'self'",
      );
      await request(server())
        .get('/auth/recovery/cancel.js')
        .expect(200)
        .expect('Content-Type', /javascript/);
      expect(
        (
          await prisma.recoveryRequest.findUniqueOrThrow({
            where: { id: row.id },
          })
        ).status,
      ).toBe('pending');

      const bad = await request(server())
        .post('/auth/recovery/cancel')
        .type('form')
        .send({ token: 'x'.repeat(43) })
        .expect(200);
      expect(bad.text).toContain('Nothing to cancel');

      const ok = await request(server())
        .post('/auth/recovery/cancel')
        .type('form')
        .send({ token })
        .expect(200);
      expect(ok.text).toContain('Recovery request cancelled');
      expect(
        (
          await prisma.recoveryRequest.findUniqueOrThrow({
            where: { id: row.id },
          })
        ).status,
      ).toBe('cancelled');
      expect(
        await lastEmail(app, phone.email, 'assisted_recovery_cancelled'),
      ).toBeDefined();

      const reuse = await request(server())
        .post('/auth/recovery/cancel')
        .type('form')
        .send({ token })
        .expect(200);
      expect(reuse.text).toContain('Nothing to cancel');
    });

    it('in-app cancel from a signed-in phone (signed); other users cannot cancel it (404)', async () => {
      const phone = await newUserWithPhone();
      await requestRecovery(phone.email).expect(202);
      const row = await openRequest(phone.userId);
      const path = `/me/recovery-requests/${row.id}/cancel`;

      await request(server())
        .post(path)
        .set(bearer(phone.accessToken))
        .expect(401);
      const stranger = await newUserWithPhone();
      await signed(stranger, 'POST', path).expect(404);

      const res = await signed(phone, 'POST', path).expect(200);
      expect(res.body).toEqual({ status: 'cancelled' });
      const twice = await signed(phone, 'POST', path).expect(409);
      expect(twice.body.error.code).toBe('INVALID_STATE_TRANSITION');
    });
  });

  // ================================================= device management ====
  describe('device management', () => {
    it('GET /devices shows isCurrent, platform, keyHardwareLevel, attestationStatus, lastSeenAt', async () => {
      const phone = await newUserWithPhone();
      const res = await request(server())
        .get('/devices')
        .set(bearer(phone.accessToken))
        .expect(200);
      expect(res.body.devices).toHaveLength(1);
      expect(res.body.devices[0]).toMatchObject({
        id: phone.deviceId,
        isCurrent: true,
        platform: 'android',
        keyHardwareLevel: 'strongbox',
        attestationStatus: expect.any(String),
        revokeReason: null,
      });
      expect(res.body.devices[0]).toHaveProperty('lastSeenAt');
    });

    it('PATCH /devices/:id renames (signed); validation 400; unsigned 401; unknown 404', async () => {
      const phone = await newUserWithPhone();
      const path = `/devices/${phone.deviceId}`;
      const res = await signed(phone, 'PATCH', path)
        .send({ displayName: '  Work phone  ' })
        .expect(200);
      expect(res.body).toMatchObject({
        id: phone.deviceId,
        displayName: 'Work phone',
        isCurrent: true,
      });
      expect(await auditRows('device.renamed', phone.userId)).toHaveLength(1);

      await request(server())
        .patch(path)
        .set(bearer(phone.accessToken))
        .send({ displayName: 'x' })
        .expect(401);
      await signed(phone, 'PATCH', path).send({ displayName: '' }).expect(400);
      await signed(phone, 'PATCH', path)
        .send({ displayName: 'a'.repeat(65) })
        .expect(400);
      await signed(phone, 'PATCH', path)
        .send({ displayName: 'tab\there' })
        .expect(400);
      const unknown = '/devices/0190f000-0000-7000-8000-0000000000dd';
      await signed(phone, 'PATCH', unknown)
        .send({ displayName: 'Nope' })
        .expect(404);
    });

    it('removing my own device (DELETE, signed): the phone then gets DEVICE_REVOKED + wipe on its next call', async () => {
      const phone = await newUserWithPhone();
      await signed(phone, 'DELETE', `/devices/${phone.deviceId}`).expect(204);
      const res = await request(server())
        .get('/devices')
        .set(bearer(phone.accessToken))
        .expect(401);
      expect(res.body.error).toMatchObject({
        code: 'DEVICE_REVOKED',
        details: { wipe: true },
      });
    });

    it('a token that never belonged to a device is still the generic 401 (no DEVICE_REVOKED leak)', async () => {
      const res = await request(server())
        .get('/devices')
        .set(bearer('not-a-real-token'))
        .expect(401);
      expect(res.body.error.code).not.toBe('DEVICE_REVOKED');
    });

    it("admin: list a user's devices; revoke remotely -> tokens dead, wipe signal, user emailed, audited; idempotent", async () => {
      await adminReauth(app, admin, browser);
      const phone = await newUserWithPhone();
      const list = await request(server())
        .get(`/admin/users/${phone.userId}/devices`)
        .set(adminHeaders(browser))
        .expect(200);
      expect(list.body.devices).toHaveLength(1);
      expect(list.body.devices[0]).toMatchObject({
        id: phone.deviceId,
        status: 'active',
        isCurrent: false,
      });

      const revoked = await request(server())
        .post(`/admin/devices/${phone.deviceId}/revoke`)
        .set(adminHeaders(browser))
        .send({ reason: 'Reported stolen' })
        .expect(200);
      expect(revoked.body).toMatchObject({
        id: phone.deviceId,
        status: 'revoked',
      });

      const me = await request(server())
        .get('/me')
        .set(bearer(phone.accessToken))
        .expect(401);
      expect(me.body.error.code).toBe('DEVICE_REVOKED');
      const refresh = await refreshRequest(app, phone).expect(401);
      expect(refresh.body.error.code).toBe('DEVICE_REVOKED');
      expect(
        await prisma.refreshToken.count({
          where: { deviceId: phone.deviceId, revokedAt: null },
        }),
      ).toBe(0);
      expect(
        await lastEmail(app, phone.email, 'device_revoked_admin'),
      ).toBeDefined();
      expect(
        await auditRows('admin.device.revoked', phone.deviceId),
      ).toHaveLength(1);

      // Double click: still 200, no second audit row.
      await request(server())
        .post(`/admin/devices/${phone.deviceId}/revoke`)
        .set(adminHeaders(browser))
        .send({})
        .expect(200);
      expect(
        await auditRows('admin.device.revoked', phone.deviceId),
      ).toHaveLength(1);
    });

    it('admin device endpoints: bearer token -> 401; unknown user / device -> 404; bad id -> 400', async () => {
      const phone = await newUserWithPhone();
      await request(server())
        .get(`/admin/users/${phone.userId}/devices`)
        .set(bearer(phone.accessToken))
        .expect(401);
      await request(server())
        .post(`/admin/devices/${phone.deviceId}/revoke`)
        .set(bearer(phone.accessToken))
        .set('Origin', ALLOWED_ORIGIN)
        .send({})
        .expect(401);
      await adminReauth(app, admin, browser);
      await request(server())
        .get('/admin/users/0190f000-0000-7000-8000-0000000000ee/devices')
        .set(adminHeaders(browser))
        .expect(404);
      await request(server())
        .post('/admin/devices/0190f000-0000-7000-8000-0000000000ef/revoke')
        .set(adminHeaders(browser))
        .send({})
        .expect(404);
      await request(server())
        .post('/admin/devices/nope/revoke')
        .set(adminHeaders(browser))
        .send({})
        .expect(400);
    });
  });
});
