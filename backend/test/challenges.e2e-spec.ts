import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type Job, type Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { AdminLoginApprovalService } from '../src/challenges/admin-login-approval.service.js';
import { ChallengeStore } from '../src/challenges/challenge.store.js';
import {
  challengeResponseMessage,
  type ChallengeDecision,
} from '../src/challenges/challenge.types.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PUSH_QUEUE } from '../src/notifications/queues.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FcmGateway } from '../src/push/fcm.gateway.js';
import { PushProcessor } from '../src/push/push.processor.js';
import type { PushJobData } from '../src/push/push.service.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import { parseRedisUrl } from '../src/redis/redis-url.js';
import {
  bearer,
  createTestApp,
  createUser,
  flushRedis,
  lastEmail,
  registerDevice,
  resetState,
  setPolicy,
  type SignedInDevice,
  signedHeaders,
  signInFirstDevice,
  signRaw,
  STRONG_PASSWORD,
} from './support/e2e-helpers.js';

/**
 * Phase 4 push approvals against REAL PostgreSQL + Valkey (+ a real BullMQ
 * worker with a fake FCM server for the push tests).
 */
const NEW_PHONE_UA = 'OneAuth/1.0.0 (android; Pixel 9)';
const TOKEN_HEADER = 'X-OneAuth-Challenge-Token';

describe('Push approvals / challenges (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let redis: Redis;
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    redis = app.get<Redis>(REDIS_CLIENT);
    await resetState(app);
    await setPolicy(app, {});
  });

  beforeEach(async () => {
    await flushRedis(app);
  });

  afterAll(async () => {
    await app.close();
  });

  // ------------------------------------------------------------ helpers --

  interface NewLogin {
    challengeId: string;
    challengeToken: string;
    number: string;
    expiresIn: number;
  }

  async function loginNewPhone(email: string): Promise<NewLogin> {
    const res = await request(server())
      .post('/auth/login')
      .set('User-Agent', NEW_PHONE_UA)
      .send({ email, password: STRONG_PASSWORD });
    if (res.status !== 200 || res.body.status !== 'approval_required')
      throw new Error(
        `expected approval_required, got ${res.status} ${JSON.stringify(res.body)}`,
      );
    return res.body as NewLogin;
  }

  function poll(token: string) {
    return request(server())
      .get('/auth/challenge-status')
      .set(TOKEN_HEADER, token);
  }

  /** Reading requests needs only the access token (no device signature). */
  function bearerGet(device: SignedInDevice, path: string) {
    return request(server()).get(path).set(bearer(device.accessToken));
  }

  /** Builds a fully signed response request (headers + body signature). */
  function buildResponse(
    device: SignedInDevice,
    id: string,
    decision: ChallengeDecision,
    number?: string,
    overrides: { nonce?: string; signedNonce?: string } = {},
  ) {
    const path = `/challenges/${id}/response`;
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = overrides.nonce ?? randomBytes(16).toString('base64url');
    // One signature only (body): no X-OneAuth-Signature header.
    const headers: Record<string, string> = {
      'X-OneAuth-Device-Id': device.deviceId,
      'X-OneAuth-Timestamp': String(timestamp),
      'X-OneAuth-Nonce': nonce,
    };
    const signature = signRaw(
      device.key,
      challengeResponseMessage(
        id,
        decision,
        decision === 'approve' ? (number ?? '') : '',
        String(timestamp),
        overrides.signedNonce ?? nonce,
      ),
    );
    const body = {
      decision,
      ...(number === undefined ? {} : { number }),
      signature,
    };
    return { path, headers, body };
  }

  function respond(
    device: SignedInDevice,
    id: string,
    decision: ChallengeDecision,
    number?: string,
  ) {
    const r = buildResponse(device, id, decision, number);
    return request(server())
      .post(r.path)
      .set(bearer(device.accessToken))
      .set(r.headers)
      .send(r.body);
  }

  function wrongNumber(right: string): string {
    return right === '10' ? '11' : '10';
  }

  async function auditEvents(targetId: string): Promise<string[]> {
    const rows = await prisma.auditLog.findMany({
      where: { targetId },
      orderBy: { occurredAt: 'asc' },
    });
    return rows.map((r) => r.eventType);
  }

  async function userWithPhone(): Promise<{
    id: string;
    email: string;
    phoneA: SignedInDevice;
  }> {
    const user = await createUser(app);
    const phoneA = await signInFirstDevice(app, user.email);
    await flushRedis(app);
    return { id: user.id, email: user.email, phoneA };
  }

  /** Approve + register the new phone; returns it as a signed-in device. */
  async function approveAndRegister(
    email: string,
    approver: SignedInDevice,
  ): Promise<SignedInDevice & { login: NewLogin }> {
    const login = await loginNewPhone(email);
    await respond(approver, login.challengeId, 'approve', login.number).expect(
      200,
    );
    const status = await poll(login.challengeToken).expect(200);
    const reg = await registerDevice(app, status.body);
    if (reg.status !== 201)
      throw new Error(
        `register failed ${reg.status} ${JSON.stringify(reg.body)}`,
      );
    return {
      email,
      deviceId: reg.body.device.id,
      key: reg.key,
      accessToken: reg.body.tokens.accessToken,
      refreshToken: reg.body.tokens.refreshToken,
      login,
    };
  }

  // ------------------------------------------- 2nd device (happy path) --

  describe('second-device approval flow (B3)', () => {
    it('phone B login -> phone A sees the request (no number) -> approves with the number -> B gets a ticket once -> registers', async () => {
      const { id: userId, email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      expect(login.number).toMatch(/^\d{2}$/);
      expect(login.expiresIn).toBe(120);

      // Waiting screen on B.
      expect((await poll(login.challengeToken).expect(200)).body).toMatchObject(
        {
          status: 'pending',
          number: login.number,
        },
      );

      // Pull on A (no push token: pull fallback).
      const pending = await bearerGet(phoneA, '/challenges/pending').expect(
        200,
      );
      expect(pending.body.challenges).toHaveLength(1);
      const item = pending.body.challenges[0];
      expect(item).toMatchObject({
        id: login.challengeId,
        type: 'device_registration',
        requestingApplication: 'oneauth-mobile',
        status: 'pending',
        remainingAttempts: 3,
        context: {
          location: 'Local network',
          browser: 'OneAuth app on Android (Pixel 9)',
        },
      });
      expect(JSON.stringify(pending.body)).not.toContain('"number"');

      const detail = await bearerGet(
        phoneA,
        `/challenges/${login.challengeId}`,
      ).expect(200);
      expect(detail.body.id).toBe(login.challengeId);
      expect(detail.body.number).toBeUndefined();

      const answer = await respond(
        phoneA,
        login.challengeId,
        'approve',
        login.number,
      ).expect(200);
      expect(answer.body).toEqual({
        id: login.challengeId,
        status: 'approved',
      });

      const approved = await poll(login.challengeToken).expect(200);
      expect(approved.body).toMatchObject({
        status: 'approved',
        registrationTicket: expect.any(String) as string,
        nonce: expect.any(String) as string,
      });
      // The ticket is handed out exactly once.
      expect((await poll(login.challengeToken).expect(200)).body).toEqual({
        status: 'completed',
      });

      const reg = await registerDevice(app, approved.body, {
        model: 'Pixel 9 Pro',
      });
      expect(reg.status).toBe(201);
      const devices = await prisma.device.findMany({
        where: { userId, status: 'active' },
      });
      expect(devices).toHaveLength(2); // A stays active (not a recovery)

      expect(await auditEvents(login.challengeId)).toEqual(
        expect.arrayContaining([
          'challenge.created',
          'auth.login.approval_required',
          'challenge.approved',
        ]),
      );
      expect(await lastEmail(app, email, 'new_device')).toBeDefined();
      // Nothing pending any more.
      expect(
        (await bearerGet(phoneA, '/challenges/pending').expect(200)).body
          .challenges,
      ).toEqual([]);
    });

    it('deny -> B sees "denied" and never gets a ticket', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      expect(
        (await respond(phoneA, login.challengeId, 'deny').expect(200)).body
          .status,
      ).toBe('denied');
      expect((await poll(login.challengeToken).expect(200)).body).toEqual({
        status: 'denied',
      });
    });

    it('B cancels while waiting -> A can no longer answer (409)', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      expect(
        (
          await request(server())
            .delete('/auth/challenge-status')
            .set(TOKEN_HEADER, login.challengeToken)
            .expect(200)
        ).body,
      ).toEqual({ status: 'cancelled' });
      const res = await respond(
        phoneA,
        login.challengeId,
        'approve',
        login.number,
      ).expect(409);
      expect(res.body.error).toMatchObject({
        code: 'CHALLENGE_ALREADY_ANSWERED',
        details: { status: 'cancelled' },
      });
      expect((await poll(login.challengeToken).expect(200)).body).toEqual({
        status: 'cancelled',
      });
    });

    it('status token missing / malformed / unknown -> 404 (generic)', async () => {
      await request(server()).get('/auth/challenge-status').expect(404);
      await poll('short').expect(404);
      const res = await poll('a'.repeat(43)).expect(404);
      expect(res.body.error.code).toBe('CHALLENGE_NOT_FOUND');
    });

    it('recovery-code fallback still works for an account that has a phone', async () => {
      const { email, phoneA } = await userWithPhone();
      const code = phoneA.recoveryCodes?.[0];
      expect(code).toBeDefined();
      const res = await request(server())
        .post('/auth/recovery/use')
        .send({ email, password: STRONG_PASSWORD, recoveryCode: code })
        .expect(200);
      expect(res.body.status).toBe('otp_required');
    });
  });

  // ------------------------------------------------------- number matching --

  describe('number matching + edge cases', () => {
    it('wrong number x3 -> 2, 1 remaining, then the challenge is dead (failed)', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      const wrong = wrongNumber(login.number);
      const r1 = await respond(
        phoneA,
        login.challengeId,
        'approve',
        wrong,
      ).expect(400);
      expect(r1.body.error).toMatchObject({
        code: 'CHALLENGE_NUMBER_MISMATCH',
        details: { remainingAttempts: 2 },
      });
      const r2 = await respond(
        phoneA,
        login.challengeId,
        'approve',
        wrong,
      ).expect(400);
      expect(r2.body.error.details.remainingAttempts).toBe(1);
      const r3 = await respond(
        phoneA,
        login.challengeId,
        'approve',
        wrong,
      ).expect(400);
      expect(r3.body.error.details).toEqual({
        remainingAttempts: 0,
        status: 'failed',
      });
      // Even the right number is refused now.
      const r4 = await respond(
        phoneA,
        login.challengeId,
        'approve',
        login.number,
      ).expect(409);
      expect(r4.body.error.details.status).toBe('failed');
      expect((await poll(login.challengeToken).expect(200)).body).toEqual({
        status: 'failed',
      });
      expect(await auditEvents(login.challengeId)).toEqual(
        expect.arrayContaining([
          'challenge.number_mismatch',
          'challenge.failed',
        ]),
      );
    });

    it('expired challenge -> 410 on answer, "expired" for the waiting phone', async () => {
      const { id: userId, email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      await redis.hset(
        `challenge:{${userId}}:${login.challengeId}`,
        'expiresAt',
        String(Date.now() - 1000),
      );
      const res = await respond(
        phoneA,
        login.challengeId,
        'approve',
        login.number,
      ).expect(410);
      expect(res.body.error.code).toBe('CHALLENGE_EXPIRED');
      expect((await poll(login.challengeToken).expect(200)).body).toEqual({
        status: 'expired',
      });
      expect(
        (await bearerGet(phoneA, '/challenges/pending').expect(200)).body
          .challenges,
      ).toEqual([]);
    });

    it('replay of the exact same signed request -> 401 (nonce already used), challenge unchanged', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      const r = buildResponse(phoneA, login.challengeId, 'deny');
      await request(server())
        .post(r.path)
        .set(bearer(phoneA.accessToken))
        .set(r.headers)
        .send(r.body)
        .expect(200);
      const replay = await request(server())
        .post(r.path)
        .set(bearer(phoneA.accessToken))
        .set(r.headers)
        .send(r.body)
        .expect(401);
      expect(replay.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');
    });

    it('body signature bound to another nonce (copied body) -> 401 DEVICE_SIGNATURE_INVALID', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      const r = buildResponse(
        phoneA,
        login.challengeId,
        'approve',
        login.number,
        {
          signedNonce: 'some-older-nonce-value',
        },
      );
      const res = await request(server())
        .post(r.path)
        .set(bearer(phoneA.accessToken))
        .set(r.headers)
        .send(r.body)
        .expect(401);
      expect(res.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');
      // Still answerable with a correct signature.
      await respond(phoneA, login.challengeId, 'approve', login.number).expect(
        200,
      );
    });

    it('double response race: two parallel approvals -> exactly one 200, the other 409', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      const results = await Promise.all([
        respond(phoneA, login.challengeId, 'approve', login.number),
        respond(phoneA, login.challengeId, 'approve', login.number),
        respond(phoneA, login.challengeId, 'deny'),
      ]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409, 409]);
      expect(
        (await auditEvents(login.challengeId)).filter(
          (e) => e === 'challenge.approved' || e === 'challenge.denied',
        ),
      ).toHaveLength(1);
    });

    it("another user's phone cannot see or answer the challenge (404, not listed)", async () => {
      const { email } = await userWithPhone();
      const other = await userWithPhone();
      const login = await loginNewPhone(email);
      await bearerGet(other.phoneA, `/challenges/${login.challengeId}`).expect(
        404,
      );
      const res = await respond(
        other.phoneA,
        login.challengeId,
        'approve',
        login.number,
      ).expect(404);
      expect(res.body.error.code).toBe('CHALLENGE_NOT_FOUND');
      expect(
        (await bearerGet(other.phoneA, '/challenges/pending').expect(200)).body
          .challenges,
      ).toEqual([]);
      // Still pending for the owner's waiting phone.
      expect((await poll(login.challengeToken).expect(200)).body.status).toBe(
        'pending',
      );
    });

    it('a revoked phone cannot answer (401) - removed from the other phone', async () => {
      const { email, phoneA } = await userWithPhone();
      const phoneB = await approveAndRegister(email, phoneA);
      await flushRedis(app);
      await request(server())
        .delete(`/devices/${phoneA.deviceId}`)
        .set(bearer(phoneB.accessToken))
        .set(
          signedHeaders(
            phoneB.key,
            phoneB.deviceId,
            'DELETE',
            `/devices/${phoneA.deviceId}`,
          ),
        )
        .expect(204);
      const login = await loginNewPhone(email);
      // The revoked phone can no longer read requests either.
      await bearerGet(phoneA, '/challenges/pending').expect(401);
      await bearerGet(phoneA, `/challenges/${login.challengeId}`).expect(401);
      await respond(phoneA, login.challengeId, 'approve', login.number).expect(
        401,
      );
      await respond(phoneB, login.challengeId, 'approve', login.number).expect(
        200,
      );
    });

    it('reads are bearer-only (no device headers, no biometric); answering still needs the device-signed body', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);

      // No X-OneAuth-* headers at all: list and detail both work.
      const list = await request(server())
        .get('/challenges/pending')
        .set(bearer(phoneA.accessToken))
        .expect(200);
      const listed = list.body as { challenges: { id: string }[] };
      expect(listed.challenges.map((c) => c.id)).toEqual([login.challengeId]);
      const one = await request(server())
        .get(`/challenges/${login.challengeId}`)
        .set(bearer(phoneA.accessToken))
        .expect(200);
      expect(one.body.id).toBe(login.challengeId);
      expect(one.body.number).toBeUndefined();
      // Reading changes nothing: still pending, attempts untouched.
      expect(one.body).toMatchObject({
        status: 'pending',
        remainingAttempts: 3,
      });
      await bearerGet(phoneA, `/challenges/${login.challengeId}`).expect(200);

      // Answering with only the bearer token (no device headers / body signature) -> 401.
      await request(server())
        .post(`/challenges/${login.challengeId}/response`)
        .set(bearer(phoneA.accessToken))
        .send({ decision: 'approve', number: login.number })
        .expect(401);
      expect((await poll(login.challengeToken).expect(200)).body.status).toBe(
        'pending',
      );

      // A properly signed answer still works.
      await respond(phoneA, login.challengeId, 'approve', login.number).expect(
        200,
      );
    });

    it('read endpoints are rate limited per device from the access token (429 after 60/min)', async () => {
      const { phoneA } = await userWithPhone();
      let last = 0;
      for (let i = 0; i < 61; i += 1) {
        last = (await bearerGet(phoneA, '/challenges/pending')).status;
        if (last === 429) break;
      }
      expect(last).toBe(429);
    });

    it('unauthenticated access -> 401; bad id -> 400; malformed / extra body -> 401 / 400', async () => {
      const { phoneA } = await userWithPhone();
      await request(server()).get('/challenges/pending').expect(401);
      await request(server())
        .get('/challenges/0190f000-0000-7000-8000-0000000000c1')
        .expect(401);
      await request(server())
        .get('/challenges/pending')
        .set(bearer('not-a-real-token'))
        .expect(401);
      await bearerGet(phoneA, '/challenges/not-a-uuid').expect(400);
      const r = buildResponse(
        phoneA,
        '0190f000-0000-7000-8000-0000000000c1',
        'approve',
        '47',
      );
      // approve without the number: nothing valid to verify -> 401
      await request(server())
        .post(r.path)
        .set(bearer(phoneA.accessToken))
        .set(r.headers)
        .send({ decision: 'approve', signature: r.body.signature })
        .expect(401);
      // valid signature but an unknown field -> strict schema 400
      const d = buildResponse(
        phoneA,
        '0190f000-0000-7000-8000-0000000000c1',
        'deny',
      );
      const res = await request(server())
        .post(d.path)
        .set(bearer(phoneA.accessToken))
        .set(d.headers)
        .send({ ...d.body, extra: true })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      // no access token at all
      await request(server()).post(d.path).send(d.body).expect(401);
    });
  });

  // ------------------------------------------------------------ fatigue --

  describe('MFA fatigue protections', () => {
    it('max 3 open challenges per user -> the 4th login gets 429 TOO_MANY_PENDING_CHALLENGES', async () => {
      const { email } = await userWithPhone();
      await loginNewPhone(email);
      await loginNewPhone(email);
      await loginNewPhone(email);
      const res = await request(server())
        .post('/auth/login')
        .send({ email, password: STRONG_PASSWORD })
        .expect(429);
      expect(res.body.error.code).toBe('TOO_MANY_PENDING_CHALLENGES');
      expect(res.headers['retry-after']).toBeDefined();
    });

    it('3 denials -> account temporarily locked (login 429), user emailed', async () => {
      const { id: userId, email, phoneA } = await userWithPhone();
      for (let i = 0; i < 3; i += 1) {
        const login = await loginNewPhone(email);
        await respond(phoneA, login.challengeId, 'deny').expect(200);
      }
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
      });
      expect(user.lockedUntil?.getTime()).toBeGreaterThan(
        Date.now() + 10 * 60_000,
      );
      const res = await request(server())
        .post('/auth/login')
        .send({ email, password: STRONG_PASSWORD })
        .expect(429);
      expect(res.body.error.code).toBe('TOO_MANY_ATTEMPTS');
      expect(await lastEmail(app, email, 'approval_lock')).toMatchObject({
        data: { reason: 'denials' },
      });
    });

    it('"This wasn\'t me" -> lock now, every other open request cancelled, superadmins alerted, audited', async () => {
      const admin = await createUser(app, { role: 'superadmin' });
      const { id: userId, email, phoneA } = await userWithPhone();
      const first = await loginNewPhone(email);
      const second = await loginNewPhone(email);
      const res = await respond(phoneA, first.challengeId, 'not_me').expect(
        200,
      );
      expect(res.body.status).toBe('not_me');

      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
      });
      expect(user.lockedUntil?.getTime()).toBeGreaterThan(
        Date.now() + 25 * 60_000,
      );
      expect((await poll(second.challengeToken).expect(200)).body).toEqual({
        status: 'cancelled',
      });
      expect((await poll(first.challengeToken).expect(200)).body).toEqual({
        status: 'denied',
      });

      const alert = await lastEmail(app, admin.email, 'approval_not_me_admin');
      expect(alert?.data).toMatchObject({
        userEmail: email,
        application: 'oneauth-mobile',
      });
      expect(await lastEmail(app, email, 'approval_lock')).toMatchObject({
        data: { reason: 'not_me' },
      });
      expect(await auditEvents(first.challengeId)).toContain(
        'challenge.not_me',
      );
      expect(await auditEvents(second.challengeId)).toContain(
        'challenge.cancelled',
      );
      await request(server())
        .post('/auth/login')
        .send({ email, password: STRONG_PASSWORD })
        .expect(429);
    });

    it('response endpoint is rate limited per device (429 after 20/min)', async () => {
      const { phoneA } = await userWithPhone();
      const id = '0190f000-0000-7000-8000-0000000000c9';
      let last = 0;
      for (let i = 0; i < 21; i += 1) {
        last = (await respond(phoneA, id, 'deny')).status;
        if (last === 429) break;
      }
      expect(last).toBe(429);
    });
  });

  // ------------------------------------------------------------ devices --

  describe('max_devices + push token', () => {
    it('max_devices reached -> next login is refused with 409 MAX_DEVICES_REACHED (no challenge)', async () => {
      await setPolicy(app, { maxDevices: 2 });
      try {
        const { email, phoneA } = await userWithPhone();
        await approveAndRegister(email, phoneA);
        await flushRedis(app);
        const res = await request(server())
          .post('/auth/login')
          .send({ email, password: STRONG_PASSWORD })
          .expect(409);
        expect(res.body.error).toMatchObject({
          code: 'MAX_DEVICES_REACHED',
          details: { maxDevices: 2 },
        });
      } finally {
        await setPolicy(app, { maxDevices: 3 });
      }
    });

    it('limit lowered while waiting -> approved phone is refused at registration (409)', async () => {
      const { email, phoneA } = await userWithPhone();
      const login = await loginNewPhone(email);
      await respond(phoneA, login.challengeId, 'approve', login.number).expect(
        200,
      );
      const ticket = (await poll(login.challengeToken).expect(200)).body;
      await setPolicy(app, { maxDevices: 1 });
      try {
        const reg = await registerDevice(app, ticket);
        expect(reg.status).toBe(409);
        expect(reg.body.error.code).toBe('MAX_DEVICES_REACHED');
      } finally {
        await setPolicy(app, { maxDevices: 3 });
      }
    });

    it('PATCH /devices/me/push-token: set, move from another device, clear; validation and signature required', async () => {
      const { email, phoneA } = await userWithPhone();
      const phoneB = await approveAndRegister(email, phoneA);
      await flushRedis(app);
      const path = '/devices/me/push-token';
      const patch = (device: SignedInDevice, body: unknown) =>
        request(server())
          .patch(path)
          .set(bearer(device.accessToken))
          .set(signedHeaders(device.key, device.deviceId, 'PATCH', path))
          .send(body as object);
      const token = `fcm-${randomBytes(20).toString('hex')}`;
      await patch(phoneA, { pushProvider: 'fcm', pushToken: token }).expect(
        204,
      );
      expect(
        (
          await prisma.device.findUniqueOrThrow({
            where: { id: phoneA.deviceId },
          })
        ).pushToken,
      ).toBe(token);
      // Same token reported by B (e.g. restored install) -> moves to B.
      await patch(phoneB, { pushProvider: 'fcm', pushToken: token }).expect(
        204,
      );
      expect(
        (
          await prisma.device.findUniqueOrThrow({
            where: { id: phoneA.deviceId },
          })
        ).pushToken,
      ).toBeNull();
      expect(
        (
          await prisma.device.findUniqueOrThrow({
            where: { id: phoneB.deviceId },
          })
        ).pushToken,
      ).toBe(token);
      await patch(phoneB, { pushProvider: null, pushToken: null }).expect(204);
      const cleared = await prisma.device.findUniqueOrThrow({
        where: { id: phoneB.deviceId },
      });
      expect([cleared.pushToken, cleared.pushProvider]).toEqual([null, null]);
      expect(
        (await patch(phoneB, { pushProvider: 'fcm' }).expect(400)).body.error
          .code,
      ).toBe('VALIDATION_FAILED');
      await request(server())
        .patch(path)
        .set(bearer(phoneB.accessToken))
        .send({ pushProvider: null, pushToken: null })
        .expect(401);
    });

    it('creating a challenge queues one push job per phone with a token (ids only in Valkey)', async () => {
      const { email, phoneA } = await userWithPhone();
      await prisma.device.update({
        where: { id: phoneA.deviceId },
        data: {
          pushProvider: 'fcm',
          pushToken: `tok-${randomBytes(8).toString('hex')}`,
        },
      });
      const login = await loginNewPhone(email);
      const queue = app.get<Queue<PushJobData>>(getQueueToken(PUSH_QUEUE));
      const job = await queue.getJob(`${login.challengeId}_${phoneA.deviceId}`);
      expect(job?.data).toEqual({
        challengeId: login.challengeId,
        userId: expect.any(String) as string,
        deviceId: phoneA.deviceId,
      });
      expect(job?.opts.attempts).toBe(4);
      expect(JSON.stringify(job?.data)).not.toContain('tok-');
    });
  });

  // ----------------------------------------------- push worker + fake FCM --

  describe('push delivery (real BullMQ worker, fake FCM server)', () => {
    let fcm: Server;
    let fcmBase = '';
    let replies: { status: number; body: unknown }[] = [];
    let sends = 0;

    beforeAll(async () => {
      fcm = createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          if (req.url === '/token') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
            return;
          }
          sends += 1;
          const reply = replies.shift() ?? {
            status: 200,
            body: { name: 'projects/p/messages/1' },
          };
          res.writeHead(reply.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(reply.body));
        });
      });
      await new Promise<void>((r) => fcm.listen(0, '127.0.0.1', r));
      fcmBase = `http://127.0.0.1:${(fcm.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((r) => fcm.close(() => r()));
    });

    function startWorker(): Worker<PushJobData> {
      const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
        .privateKey.export({ type: 'pkcs8', format: 'pem' })
        .toString();
      const gateway = new FcmGateway({
        projectId: 'oneauth-test',
        serviceAccount: {
          client_email: 'push@oneauth-test.iam.gserviceaccount.com',
          private_key: pem,
        },
        baseUrl: fcmBase,
        tokenUri: `${fcmBase}/token`,
      });
      const processor = new PushProcessor(
        { fcm: gateway },
        app.get(ChallengeStore, { strict: false }),
        prisma,
        app.get(AuditService),
      );
      const queue = app.get<Queue<PushJobData>>(getQueueToken(PUSH_QUEUE));
      return new Worker<PushJobData>(
        PUSH_QUEUE,
        (job: Job<PushJobData>) => processor.process(job),
        {
          connection: parseRedisUrl(process.env.REDIS_URL as string),
          prefix: queue.opts.prefix,
        },
      );
    }

    async function waitForJob(
      id: string,
      states: string[],
      timeoutMs = 15_000,
    ): Promise<Job<PushJobData>> {
      const queue = app.get<Queue<PushJobData>>(getQueueToken(PUSH_QUEUE));
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const job = await queue.getJob(id);
        if (job && states.includes(await job.getState())) return job;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`job ${id} did not reach ${states.join('/')}`);
    }

    it('FCM 503 then 200 -> retried with backoff and delivered; push.sent audited', async () => {
      const { email, phoneA } = await userWithPhone();
      await prisma.device.update({
        where: { id: phoneA.deviceId },
        data: {
          pushProvider: 'fcm',
          pushToken: `tok-${randomBytes(8).toString('hex')}`,
        },
      });
      replies = [{ status: 503, body: { error: { status: 'UNAVAILABLE' } } }];
      sends = 0;
      const worker = startWorker();
      try {
        const login = await loginNewPhone(email);
        const job = await waitForJob(
          `${login.challengeId}_${phoneA.deviceId}`,
          ['completed'],
        );
        expect(job.attemptsMade).toBe(2);
        expect(job.returnvalue).toBe('sent');
        expect(sends).toBe(2);
        const events = await auditEvents(login.challengeId);
        expect(events).toContain('push.sent');
      } finally {
        await worker.close();
      }
    }, 30_000);

    it('FCM UNREGISTERED -> device push token cleared, no retry, audited', async () => {
      const { email, phoneA } = await userWithPhone();
      await prisma.device.update({
        where: { id: phoneA.deviceId },
        data: {
          pushProvider: 'fcm',
          pushToken: `tok-${randomBytes(8).toString('hex')}`,
        },
      });
      replies = [
        {
          status: 404,
          body: {
            error: {
              status: 'NOT_FOUND',
              details: [
                {
                  '@type':
                    'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                  errorCode: 'UNREGISTERED',
                },
              ],
            },
          },
        },
      ];
      sends = 0;
      const worker = startWorker();
      try {
        const login = await loginNewPhone(email);
        const job = await waitForJob(
          `${login.challengeId}_${phoneA.deviceId}`,
          ['completed'],
        );
        expect(job.returnvalue).toBe('token_invalidated');
        expect(sends).toBe(1);
        const device = await prisma.device.findUniqueOrThrow({
          where: { id: phoneA.deviceId },
        });
        expect([device.pushToken, device.pushProvider]).toEqual([null, null]);
        const rows = await prisma.auditLog.findMany({
          where: {
            targetId: phoneA.deviceId,
            eventType: 'device.push_token_invalidated',
          },
        });
        expect(rows).toHaveLength(1);
        // Pull fallback still shows the request.
        expect(
          (await bearerGet(phoneA, '/challenges/pending').expect(200)).body
            .challenges,
        ).toHaveLength(1);
      } finally {
        await worker.close();
      }
    }, 30_000);

    it('challenge answered before the push goes out -> job skipped', async () => {
      const { email, phoneA } = await userWithPhone();
      await prisma.device.update({
        where: { id: phoneA.deviceId },
        data: {
          pushProvider: 'fcm',
          pushToken: `tok-${randomBytes(8).toString('hex')}`,
        },
      });
      const login = await loginNewPhone(email);
      await respond(phoneA, login.challengeId, 'deny').expect(200);
      sends = 0;
      const worker = startWorker();
      try {
        const job = await waitForJob(
          `${login.challengeId}_${phoneA.deviceId}`,
          ['completed'],
        );
        expect(job.returnvalue).toBe('skipped_not_pending');
        expect(sends).toBe(0);
      } finally {
        await worker.close();
      }
    }, 30_000);
  });

  // ---------------------------------------------------- admin login (W1) --

  describe('admin login approval service (Phase 6 builds the HTTP route)', () => {
    it('creates a login_admin challenge for oneauth-admin; the phone approves; status = approved', async () => {
      const admin = await createUser(app, { role: 'superadmin' });
      const phone = await signInFirstDevice(app, admin.email);
      await flushRedis(app);
      const service = app.get(AdminLoginApprovalService, { strict: false });
      const created = await service.createLoginChallenge(admin.id, {
        ip: '203.0.113.50',
        requestId: null,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0',
      });
      expect(created.number).toMatch(/^\d{2}$/);
      const pending = await bearerGet(phone, '/challenges/pending').expect(200);
      expect(pending.body.challenges[0]).toMatchObject({
        id: created.challengeId,
        type: 'login_admin',
        requestingApplication: 'oneauth-admin',
        context: {
          ip: '203.0.113.50',
          location: 'Unknown location',
          browser: 'Chrome on Windows',
        },
      });
      expect(await service.getStatus(admin.id, created.challengeId)).toBe(
        'pending',
      );
      await respond(
        phone,
        created.challengeId,
        'approve',
        created.number,
      ).expect(200);
      expect(await service.getStatus(admin.id, created.challengeId)).toBe(
        'approved',
      );
    });
  });
});
