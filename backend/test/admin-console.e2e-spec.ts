import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { AuditService } from '../src/audit/audit.service.js';
import { challengeKey } from '../src/challenges/challenge.store.js';
import { sha256 } from '../src/common/crypto.js';
import { PoliciesService } from '../src/policies/policies.service.js';
import { DEFAULT_POLICIES } from '../src/policies/policy.schema.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import {
  ALLOWED_ORIGIN,
  type AdminBrowser,
  adminHeaders,
  adminLogin,
  adminReauth,
  approveChallenge,
  bearer,
  createTestApp,
  createUser,
  flushRedis,
  lastOtpCode,
  refreshRequest,
  resetState,
  setPolicy,
  signInFirstDevice,
  type SignedInDevice,
  STRONG_PASSWORD,
  uniqueEmail,
} from './support/e2e-helpers.js';

/**
 * Phase 6 web admin (doc 4.6 / 4.10 / 4.11 / 9.9) against real PostgreSQL +
 * Valkey: password -> push approval with a software device key -> __Host-
 * cookie; CSRF + Origin; idle / absolute expiry; re-approval; console API.
 */
describe('Web admin console (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let redis: Redis;
  let admin: SignedInDevice & { userId: string };
  let browser: AdminBrowser;
  const server = () => app.getHttpServer();

  async function newSuperadminWithPhone(): Promise<
    SignedInDevice & { userId: string }
  > {
    const user = await createUser(app, {
      role: 'superadmin',
      email: uniqueEmail('root'),
    });
    const phone = await signInFirstDevice(app, user.email);
    await flushRedis(app);
    return { ...phone, userId: user.id };
  }

  function startLogin(email: string, password = STRONG_PASSWORD) {
    return request(server())
      .post('/admin/auth/login')
      .set('Origin', ALLOWED_ORIGIN)
      .send({ email, password });
  }

  function poll(id: string, token: string) {
    return request(server())
      .get(`/admin/auth/challenge-status/${id}`)
      .set('X-OneAuth-Challenge-Token', token);
  }

  async function auditCount(
    eventType: string,
    where: Record<string, unknown> = {},
  ) {
    return prisma.auditLog.count({ where: { eventType, ...where } });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    redis = app.get<Redis>(REDIS_CLIENT);
    await resetState(app);
    await setPolicy(app, {});
    admin = await newSuperadminWithPhone();
    browser = await adminLogin(app, admin);
  });

  beforeEach(async () => {
    await flushRedis(app);
  });

  afterAll(async () => {
    await app.close();
  });

  // ============================================================ sign in ====
  describe('sign in: password -> phone approval -> session cookie', () => {
    it('full flow: number shown, phone approves, __Host- cookie (Secure, HttpOnly, SameSite=Lax, Path=/), server stores only the hash', async () => {
      const root = await newSuperadminWithPhone();
      const login = await startLogin(root.email).expect(200);
      expect(login.body).toMatchObject({
        status: 'approval_required',
        number: expect.stringMatching(/^\d{2}$/),
        expiresIn: expect.any(Number),
        fallback: 'recovery_code',
      });
      expect(login.body.challengeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(login.headers['set-cookie']).toBeUndefined();

      const pending = await poll(
        login.body.challengeId,
        login.body.challengeToken,
      ).expect(200);
      expect(pending.body).toMatchObject({
        status: 'pending',
        number: login.body.number,
      });
      expect(pending.headers['set-cookie']).toBeUndefined();

      // The phone sees the request without the number (number matching).
      const onPhone = await request(server())
        .get(`/challenges/${login.body.challengeId}`)
        .set(bearer(root.accessToken))
        .expect(200);
      expect(onPhone.body).toMatchObject({
        type: 'login_admin',
        requestingApplication: 'oneauth-admin',
      });
      expect(JSON.stringify(onPhone.body)).not.toContain(`"number"`);

      await approveChallenge(
        app,
        root,
        login.body.challengeId,
        login.body.number,
      ).expect(200);
      const approved = await poll(
        login.body.challengeId,
        login.body.challengeToken,
      ).expect(200);
      expect(approved.body.status).toBe('approved');
      expect(approved.body.session).toMatchObject({
        user: { email: root.email, role: 'superadmin' },
        session: { authMethod: 'push' },
        csrfToken: expect.any(String),
      });
      const cookie =
        ([] as string[]).concat(approved.headers['set-cookie'] ?? [])[0] ?? '';
      expect(cookie).toMatch(/^__Host-oneauth_admin=[A-Za-z0-9_-]{43};/);
      expect(cookie).toMatch(/; Path=\//);
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; Secure/);
      expect(cookie).toMatch(/; SameSite=Lax/);
      expect(cookie).not.toMatch(/Domain=|Max-Age=|Expires=/);

      const value = cookie.split(';')[0]?.split('=')[1] ?? '';
      const row = await prisma.adminSession.findFirstOrThrow({
        where: { id: approved.body.session.session.id },
      });
      expect(row.sessionHash).toBe(sha256(value));
      expect(JSON.stringify(row)).not.toContain(value);
      expect(row.approvedByDeviceId).toBe(root.deviceId);
      // createdAt is the database default (rounded to ms by timestamptz(3)),
      // the expiries come from the app clock: allow a few ms between them.
      expect(
        Math.abs(
          row.absoluteExpiresAt.getTime() -
            row.createdAt.getTime() -
            12 * 3_600_000,
        ),
      ).toBeLessThanOrEqual(50);
      expect(
        Math.abs(
          row.idleExpiresAt.getTime() - row.createdAt.getTime() - 15 * 60_000,
        ),
      ).toBeLessThanOrEqual(50);

      // A second poll does not hand out another session.
      const again = await poll(
        login.body.challengeId,
        login.body.challengeToken,
      ).expect(200);
      expect(again.body).toEqual({ status: 'completed' });
      expect(again.headers['set-cookie']).toBeUndefined();
      expect(
        await prisma.adminSession.count({ where: { userId: root.userId } }),
      ).toBe(1);

      const me = await request(server())
        .get('/admin/me')
        .set('Cookie', cookie.split(';')[0] ?? '')
        .expect(200);
      expect(me.body.user.email).toBe(root.email);
      expect(
        await auditCount('admin.login.success', { actorId: root.userId }),
      ).toBe(1);
      expect(
        await auditCount('admin.login.approval_requested', {
          actorId: root.userId,
        }),
      ).toBe(1);
    });

    it('a regular user with the right password gets exactly the wrong-password answer', async () => {
      const bob = await createUser(app);
      const notAdmin = await startLogin(bob.email).expect(401);
      const wrong = await startLogin(admin.email, 'wrong-password-1234').expect(
        401,
      );
      expect(notAdmin.body.error).toEqual(wrong.body.error);
      expect(notAdmin.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('login and its fallback need an allowed Origin (no login CSRF)', async () => {
      for (const origin of [undefined, 'https://evil.example']) {
        const req = request(server()).post('/admin/auth/login');
        if (origin) req.set('Origin', origin);
        const res = await req
          .send({ email: admin.email, password: STRONG_PASSWORD })
          .expect(403);
        expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
      }
    });

    it('validation: missing / malformed fields -> 400', async () => {
      await request(server())
        .post('/admin/auth/login')
        .set('Origin', ALLOWED_ORIGIN)
        .send({ email: 'not-an-email', password: 'x' })
        .expect(400);
      await request(server())
        .post('/admin/auth/login')
        .set('Origin', ALLOWED_ORIGIN)
        .send({ email: admin.email, password: 'x', extra: 1 })
        .expect(400);
    });

    it('superadmin without a registered phone -> 409 APPROVAL_REQUIRED (register the app first)', async () => {
      const lonely = await createUser(app, { role: 'superadmin' });
      const res = await startLogin(lonely.email).expect(409);
      expect(res.body.error.code).toBe('APPROVAL_REQUIRED');
    });

    it('poll with a wrong token / token of another challenge / an app sign-in token -> 404', async () => {
      const login = await startLogin(admin.email).expect(200);
      await poll(login.body.challengeId, 'X'.repeat(43)).expect(404);
      await poll(login.body.challengeId, 'short').expect(404);
      await poll(
        '0190f000-0000-7000-8000-0000000000aa',
        login.body.challengeToken,
      ).expect(404);
      await request(server())
        .get(`/admin/auth/challenge-status/${login.body.challengeId}`)
        .expect(404);
    });

    it('denied / "this wasn\'t me" on the phone -> denied, no cookie', async () => {
      const root = await newSuperadminWithPhone();
      const login = await startLogin(root.email).expect(200);
      await approveChallenge(
        app,
        root,
        login.body.challengeId,
        '',
        'deny',
      ).expect(200);
      const res = await poll(
        login.body.challengeId,
        login.body.challengeToken,
      ).expect(200);
      expect(res.body).toEqual({ status: 'denied' });
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('expired request (2 min) -> expired; wrong number 3x -> failed', async () => {
      const root = await newSuperadminWithPhone();
      const login = await startLogin(root.email).expect(200);
      await redis.hset(
        challengeKey(root.userId, login.body.challengeId),
        'expiresAt',
        String(Date.now() - 1000),
      );
      expect(
        (
          await poll(login.body.challengeId, login.body.challengeToken).expect(
            200,
          )
        ).body,
      ).toEqual({
        status: 'expired',
      });

      const second = await startLogin(root.email).expect(200);
      const wrong = second.body.number === '10' ? '11' : '10';
      for (let i = 0; i < 3; i += 1) {
        await approveChallenge(app, root, second.body.challengeId, wrong);
      }
      expect(
        (
          await poll(
            second.body.challengeId,
            second.body.challengeToken,
          ).expect(200)
        ).body,
      ).toEqual({
        status: 'failed',
      });
    });

    it('"Back to sign in" cancels the waiting request', async () => {
      const login = await startLogin(admin.email).expect(200);
      const cancelled = await request(server())
        .delete(`/admin/auth/challenge-status/${login.body.challengeId}`)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-OneAuth-Challenge-Token', login.body.challengeToken)
        .expect(200);
      expect(cancelled.body.status).toBe('cancelled');
      expect(
        (await poll(login.body.challengeId, login.body.challengeToken)).body,
      ).toEqual({
        status: 'cancelled',
      });
    });

    it('lockout / rate limit: repeated wrong passwords end in 429', async () => {
      const root = await newSuperadminWithPhone();
      const statuses: number[] = [];
      for (let i = 0; i < 7; i += 1) {
        statuses.push(
          (await startLogin(root.email, `wrong-password-${i}xx`)).status,
        );
      }
      expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
      expect(statuses.at(-1)).toBe(429);
      // Even the right password is refused while locked / limited.
      expect((await startLogin(root.email)).status).toBe(429);
    });
  });

  // ============================================ recovery-code fallback ====
  describe('fallback: recovery code + email OTP (no TOTP for admins yet)', () => {
    it('wrong code -> 401; right code -> OTP email -> session (recovery_code, no device); code is single use', async () => {
      const root = await newSuperadminWithPhone();
      const code = root.recoveryCodes?.[0] as string;
      const login = await startLogin(root.email).expect(200);
      const base = `/admin/auth/challenge-status/${login.body.challengeId}/fallback`;

      const wrong = await request(server())
        .post(base)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-OneAuth-Challenge-Token', login.body.challengeToken)
        .send({ recoveryCode: 'ZZZZZ-ZZZZZ' })
        .expect(401);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

      const started = await request(server())
        .post(base)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-OneAuth-Challenge-Token', login.body.challengeToken)
        .send({ recoveryCode: code })
        .expect(200);
      expect(started.body.status).toBe('otp_required');

      // The OTP cannot be used on the app endpoint.
      const otp = await lastOtpCode(app, root.email);
      await request(server())
        .post(`${base}/verify`)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-OneAuth-Challenge-Token', login.body.challengeToken)
        .send({
          otpId: started.body.otpId,
          code: otp === '000000' ? '000001' : '000000',
        })
        .expect(400);
      const ok = await request(server())
        .post(`${base}/verify`)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-OneAuth-Challenge-Token', login.body.challengeToken)
        .send({ otpId: started.body.otpId, code: otp })
        .expect(200);
      expect(ok.body.session.session.authMethod).toBe('recovery_code');
      const cookie =
        ([] as string[]).concat(ok.headers['set-cookie'] ?? [])[0] ?? '';
      expect(cookie).toMatch(/^__Host-oneauth_admin=/);
      const row = await prisma.adminSession.findFirstOrThrow({
        where: { id: ok.body.session.session.id },
      });
      expect(row.approvedByDeviceId).toBeNull();
      expect(
        await prisma.recoveryCode.count({
          where: { userId: root.userId, usedAt: { not: null } },
        }),
      ).toBe(1);

      // Same code again (new sign-in) -> refused.
      await flushRedis(app);
      const next = await startLogin(root.email).expect(200);
      await request(server())
        .post(`/admin/auth/challenge-status/${next.body.challengeId}/fallback`)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-OneAuth-Challenge-Token', next.body.challengeToken)
        .send({ recoveryCode: code })
        .expect(401);
    });
  });

  // ============================================== session protections ====
  describe('session: CSRF, Origin, expiry, logout, concurrency', () => {
    it('GET needs only the cookie; POST without / with a wrong CSRF token -> 403 CSRF_INVALID (audited)', async () => {
      await request(server())
        .get('/admin/me')
        .set('Cookie', browser.cookie)
        .expect(200);
      const missing = await request(server())
        .post('/admin/auth/keepalive')
        .set('Cookie', browser.cookie)
        .set('Origin', ALLOWED_ORIGIN)
        .expect(403);
      expect(missing.body.error.code).toBe('CSRF_INVALID');
      const other = await adminLogin(app, admin);
      const wrong = await request(server())
        .post('/admin/auth/keepalive')
        .set('Cookie', browser.cookie)
        .set('Origin', ALLOWED_ORIGIN)
        .set('X-CSRF-Token', other.csrfToken)
        .expect(403);
      expect(wrong.body.error.code).toBe('CSRF_INVALID');
      expect(
        await auditCount('admin.csrf.rejected', { actorId: admin.userId }),
      ).toBeGreaterThanOrEqual(2);
      await request(server())
        .post('/admin/auth/keepalive')
        .set(adminHeaders(browser))
        .expect(200);
    });

    it('POST from a foreign / missing Origin -> 403 ORIGIN_NOT_ALLOWED even with the right CSRF token', async () => {
      for (const origin of ['https://evil.example', 'null']) {
        const res = await request(server())
          .post('/admin/auth/keepalive')
          .set({ ...adminHeaders(browser), Origin: origin })
          .expect(403);
        expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
      }
      const res = await request(server())
        .post('/admin/auth/keepalive')
        .set('Cookie', browser.cookie)
        .set('X-CSRF-Token', browser.csrfToken)
        .expect(403);
      expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    });

    it('no cookie / garbage cookie / bearer token -> 401', async () => {
      await request(server()).get('/admin/me').expect(401);
      await request(server())
        .get('/admin/me')
        .set('Cookie', '__Host-oneauth_admin=garbage')
        .expect(401);
      const fake = await request(server())
        .get('/admin/me')
        .set('Cookie', `__Host-oneauth_admin=${'A'.repeat(43)}`)
        .expect(401);
      expect(fake.body.error.code).toBe('ADMIN_SESSION_EXPIRED');
      await request(server())
        .get('/admin/me')
        .set(bearer(admin.accessToken))
        .expect(401);
    });

    it('idle timeout (15 min) -> 401 ADMIN_SESSION_EXPIRED, revoked + audited', async () => {
      const s = await adminLogin(app, admin);
      await prisma.adminSession.update({
        where: { id: s.sessionId },
        data: { idleExpiresAt: new Date(Date.now() - 1000) },
      });
      const res = await request(server())
        .get('/admin/me')
        .set('Cookie', s.cookie)
        .expect(401);
      expect(res.body.error.code).toBe('ADMIN_SESSION_EXPIRED');
      const row = await prisma.adminSession.findUniqueOrThrow({
        where: { id: s.sessionId },
      });
      expect(row.revokeReason).toBe('idle_timeout');
      expect(
        await auditCount('admin.session.expired', { targetId: s.sessionId }),
      ).toBe(1);
    });

    it('absolute timeout (12 h) -> 401 even while active', async () => {
      const s = await adminLogin(app, admin);
      await prisma.adminSession.update({
        where: { id: s.sessionId },
        data: { absoluteExpiresAt: new Date(Date.now() - 1000) },
      });
      await request(server())
        .get('/admin/me')
        .set('Cookie', s.cookie)
        .expect(401);
      const row = await prisma.adminSession.findUniqueOrThrow({
        where: { id: s.sessionId },
      });
      expect(row.revokeReason).toBe('absolute_timeout');
    });

    it('activity slides the idle timeout; the status peek does not', async () => {
      const s = await adminLogin(app, admin);
      const soon = new Date(Date.now() + 60_000);
      await prisma.adminSession.update({
        where: { id: s.sessionId },
        data: { idleExpiresAt: soon },
      });
      await request(server())
        .get('/admin/auth/session')
        .set('Cookie', s.cookie)
        .expect(200);
      expect(
        (
          await prisma.adminSession.findUniqueOrThrow({
            where: { id: s.sessionId },
          })
        ).idleExpiresAt,
      ).toEqual(soon);
      await request(server())
        .get('/admin/me')
        .set('Cookie', s.cookie)
        .expect(200);
      const slid = (
        await prisma.adminSession.findUniqueOrThrow({
          where: { id: s.sessionId },
        })
      ).idleExpiresAt;
      expect(slid.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    });

    it('logout: 204, cookie cleared, session dead, audited; double logout -> 401', async () => {
      const s = await adminLogin(app, admin);
      const out = await request(server())
        .post('/admin/auth/logout')
        .set(adminHeaders(s))
        .expect(204);
      const cleared =
        ([] as string[]).concat(out.headers['set-cookie'] ?? [])[0] ?? '';
      expect(cleared).toMatch(/^__Host-oneauth_admin=;/);
      expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
      await request(server())
        .get('/admin/me')
        .set('Cookie', s.cookie)
        .expect(401);
      await request(server())
        .post('/admin/auth/logout')
        .set(adminHeaders(s))
        .expect(401);
      expect(await auditCount('admin.logout', { targetId: s.sessionId })).toBe(
        1,
      );
    });

    it('concurrent sessions: both work, listed (current marked), one revoked by the other; own revoke -> 400', async () => {
      const a = await adminLogin(app, admin);
      const b = await adminLogin(app, admin);
      const list = await request(server())
        .get('/admin/sessions')
        .set('Cookie', a.cookie)
        .expect(200);
      const ids = (
        list.body.sessions as Array<{ id: string; isCurrent: boolean }>
      ).map((x) => x.id);
      expect(ids).toEqual(expect.arrayContaining([a.sessionId, b.sessionId]));
      expect(
        (list.body.sessions as Array<{ id: string; isCurrent: boolean }>).find(
          (x) => x.id === a.sessionId,
        )?.isCurrent,
      ).toBe(true);
      expect(JSON.stringify(list.body)).not.toMatch(/sessionHash/);

      await request(server())
        .post(`/admin/sessions/${b.sessionId}/revoke`)
        .set(adminHeaders(a))
        .expect(200);
      await request(server())
        .get('/admin/me')
        .set('Cookie', b.cookie)
        .expect(401);
      const own = await request(server())
        .post(`/admin/sessions/${a.sessionId}/revoke`)
        .set(adminHeaders(a))
        .expect(400);
      expect(own.body.error.code).toBe('CANNOT_MODIFY_SELF');
      expect(
        await auditCount('admin.session.revoked', { targetId: b.sessionId }),
      ).toBe(1);
    });

    it('a superadmin demoted to user loses the console at once', async () => {
      const root = await newSuperadminWithPhone();
      const s = await adminLogin(app, root);
      await prisma.user.update({
        where: { id: root.userId },
        data: { role: 'user' },
      });
      await request(server())
        .get('/admin/me')
        .set('Cookie', s.cookie)
        .expect(401);
    });
  });

  // ======================================================== re-approval ====
  describe('re-approval for sensitive actions (5 min)', () => {
    async function policyBody() {
      const res = await request(server())
        .get('/admin/policies')
        .set('Cookie', browser.cookie)
        .expect(200);
      const { id: _id, ...body } = res.body as Record<string, unknown>;
      return body;
    }

    it('policy change without re-approval -> 403 REAUTH_REQUIRED; after approval -> 200; expired after 5 min -> 403', async () => {
      const s = await adminLogin(app, admin);
      const body = await policyBody();
      const denied = await request(server())
        .put('/admin/policies')
        .set(adminHeaders(s))
        .send(body)
        .expect(403);
      expect(denied.body.error.code).toBe('REAUTH_REQUIRED');
      await adminReauth(app, admin, s);
      await request(server())
        .put('/admin/policies')
        .set(adminHeaders(s))
        .send(body)
        .expect(200);
      await prisma.adminSession.update({
        where: { id: s.sessionId },
        data: { reauthenticatedAt: new Date(Date.now() - 301_000) },
      });
      await request(server())
        .put('/admin/policies')
        .set(adminHeaders(s))
        .send(body)
        .expect(403);
    });

    it('re-approval is bound to the session that asked; denial leaves it locked', async () => {
      const a = await adminLogin(app, admin);
      const b = await adminLogin(app, admin);
      const started = await request(server())
        .post('/admin/auth/reauth')
        .set(adminHeaders(a))
        .expect(200);
      await request(server())
        .get(`/admin/auth/reauth/${started.body.challengeId}`)
        .set('Cookie', b.cookie)
        .expect(404);
      await approveChallenge(
        app,
        admin,
        started.body.challengeId,
        '',
        'deny',
      ).expect(200);
      const status = await request(server())
        .get(`/admin/auth/reauth/${started.body.challengeId}`)
        .set('Cookie', a.cookie)
        .expect(200);
      expect(status.body).toEqual({ status: 'denied' });
      const body = await policyBody();
      await request(server())
        .put('/admin/policies')
        .set(adminHeaders(a))
        .send(body)
        .expect(403);
    });
  });

  // ======================================================= console API ====
  describe('console API', () => {
    it('GET /admin/stats: users, devices, approvals / denials today + 30-day series, pending recovery, alerts', async () => {
      const res = await request(server())
        .get('/admin/stats')
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(res.body.users.total).toBeGreaterThan(0);
      expect(res.body.devices.active).toBeGreaterThan(0);
      expect(res.body.today.approvals).toBeGreaterThan(0);
      expect(res.body.series).toHaveLength(30);
      const series = res.body.series as Array<{ day: string }>;
      expect(series.at(-1)?.day).toBe(new Date().toISOString().slice(0, 10));
      expect(typeof res.body.pendingRecovery).toBe('number');
      expect(Array.isArray(res.body.alerts)).toBe(true);
    });

    it('policies: invalid body -> 400 (validated); valid change -> saved, effective, audited with the changed groups', async () => {
      await adminReauth(app, admin, browser);
      const current = (
        await request(server())
          .get('/admin/policies')
          .set('Cookie', browser.cookie)
          .expect(200)
      ).body;
      const { id: _id, ...body } = current as Record<string, unknown>;
      const bad = await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({
          ...body,
          maxDevices: 0,
          sessionPolicy: {
            ...(body.sessionPolicy as object),
            adminIdleMinutes: 60,
          },
        })
        .expect(400);
      expect(bad.body.error.code).toBe('VALIDATION_FAILED');
      await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({ ...body, hacker: true })
        .expect(400);

      const saved = await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({ ...body, maxDevices: 4, allowedEmailDomains: ['Correm.com'] })
        .expect(200);
      expect(saved.body).toMatchObject({
        maxDevices: 4,
        allowedEmailDomains: ['correm.com'],
      });
      expect((await app.get(PoliciesService).get()).maxDevices).toBe(4);
      const row = await prisma.auditLog.findFirstOrThrow({
        where: { eventType: 'admin.policy.updated', actorId: admin.userId },
        orderBy: { occurredAt: 'desc' },
      });
      expect((row.metadata as { changed: string[] }).changed).toEqual(
        expect.arrayContaining(['maxDevices', 'allowedEmailDomains']),
      );
      await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({ ...body })
        .expect(200);
      expect((await app.get(PoliciesService).get()).maxDevices).toBe(
        DEFAULT_POLICIES.maxDevices,
      );
    });

    it('policies (final phase): riskPolicy is validated, saved, effective and audited as its own group', async () => {
      await adminReauth(app, admin, browser);
      const current = (
        await request(server())
          .get('/admin/policies')
          .set('Cookie', browser.cookie)
          .expect(200)
      ).body as Record<string, unknown> & { riskPolicy: Record<string, unknown> };
      expect(current.riskPolicy).toMatchObject({ enabled: true, stuffingLockMinutes: expect.any(Number) });
      const { id: _id, ...body } = current;
      const bad = await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({ ...body, riskPolicy: { ...body.riskPolicy, stuffingLockMinutes: 0 } })
        .expect(400);
      expect(bad.body.error.code).toBe('VALIDATION_FAILED');
      await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({ ...body, riskPolicy: { ...body.riskPolicy, unknownRule: 1 } })
        .expect(400);
      const saved = await request(server())
        .put('/admin/policies')
        .set(adminHeaders(browser))
        .send({ ...body, riskPolicy: { ...body.riskPolicy, stuffingLockMinutes: 45, enabled: false } })
        .expect(200);
      expect(saved.body.riskPolicy).toMatchObject({ stuffingLockMinutes: 45, enabled: false });
      expect((await app.get(PoliciesService).get()).riskPolicy).toMatchObject({ stuffingLockMinutes: 45 });
      const row = await prisma.auditLog.findFirstOrThrow({
        where: { eventType: 'admin.policy.updated', actorId: admin.userId },
        orderBy: { occurredAt: 'desc' },
      });
      expect((row.metadata as { changed: string[] }).changed).toEqual(['riskPolicy']);
      expect(row.metadata).toMatchObject({
        before: { riskPolicy: { stuffingLockMinutes: body.riskPolicy.stuffingLockMinutes } },
        after: { riskPolicy: { stuffingLockMinutes: 45, enabled: false } },
      });
      // Restore.
      await request(server()).put('/admin/policies').set(adminHeaders(browser)).send({ ...body }).expect(200);
    });

    it('user detail: profile + app sessions + admin sessions + recovery codes left; unknown -> 404', async () => {
      const user = await createUser(app);
      await signInFirstDevice(app, user.email);
      const res = await request(server())
        .get(`/admin/users/${user.id}`)
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(res.body.user).toMatchObject({
        id: user.id,
        email: user.email,
        activeDevices: 1,
      });
      expect(res.body.appSessions).toHaveLength(1);
      expect(res.body.appSessions[0]).toMatchObject({
        deviceName: 'Pixel 9',
        platform: 'android',
      });
      expect(res.body.recoveryCodesLeft).toBe(10);
      expect(JSON.stringify(res.body)).not.toMatch(
        /tokenHash|passwordHash|refreshToken/,
      );
      await request(server())
        .get('/admin/users/0190f000-0000-7000-8000-0000000000ee')
        .set('Cookie', browser.cookie)
        .expect(404);
      // Recovery tab: the admin list filtered to this user only.
      const recovery = await request(server())
        .get(`/admin/recovery-requests?userId=${user.id}`)
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(recovery.body.items).toEqual([]);
      await request(server())
        .get('/admin/recovery-requests?userId=not-a-uuid')
        .set('Cookie', browser.cookie)
        .expect(400);
    });

    it('force sign-out (needs re-approval): phone refresh dies, admin sessions end, audited', async () => {
      const root = await newSuperadminWithPhone();
      const target = await adminLogin(app, root);
      // Start without a recent re-approval (earlier tests approved one).
      await prisma.adminSession.update({
        where: { id: browser.sessionId },
        data: { reauthenticatedAt: null },
      });
      const denied = await request(server())
        .post(`/admin/users/${root.userId}/force-signout`)
        .set(adminHeaders(browser))
        .send({})
        .expect(403);
      expect(denied.body.error.code).toBe('REAUTH_REQUIRED');
      await adminReauth(app, admin, browser);
      const res = await request(server())
        .post(`/admin/users/${root.userId}/force-signout`)
        .set(adminHeaders(browser))
        .send({ reason: 'Laptop stolen' })
        .expect(200);
      expect(res.body.revokedAppSessions).toBeGreaterThan(0);
      expect(res.body.revokedAdminSessions).toBe(1);
      await refreshRequest(app, root).expect(401);
      await request(server())
        .get('/admin/me')
        .set('Cookie', target.cookie)
        .expect(401);
      expect(
        await auditCount('admin.user.force_signout', { targetId: root.userId }),
      ).toBe(1);
    });

    it('disable a superadmin -> their console sessions end too', async () => {
      const root = await newSuperadminWithPhone();
      const target = await adminLogin(app, root);
      await adminReauth(app, admin, browser);
      await request(server())
        .patch(`/admin/users/${root.userId}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(200);
      await request(server())
        .get('/admin/me')
        .set('Cookie', target.cookie)
        .expect(401);
    });

    it('global devices list with owner, filters and pagination', async () => {
      const all = await request(server())
        .get('/admin/devices?limit=2')
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(all.body.items.length).toBeGreaterThan(0);
      expect(all.body.items[0]).toMatchObject({
        user: { email: expect.any(String) },
        platform: 'android',
      });
      const ios = await request(server())
        .get('/admin/devices?platform=ios')
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(ios.body.items).toEqual([]);
      const mine = await request(server())
        .get(`/admin/devices?q=${encodeURIComponent(admin.email)}`)
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(
        (mine.body.items as Array<{ id: string }>).map((d) => d.id),
      ).toContain(admin.deviceId);
      await request(server())
        .get('/admin/devices?platform=web')
        .set('Cookie', browser.cookie)
        .expect(400);
    });

    it('audit: user / IP / device filters + actor emails; event types list', async () => {
      const byUser = await request(server())
        .get(`/admin/audit?userId=${admin.userId}&limit=50`)
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(byUser.body.items.length).toBeGreaterThan(0);
      expect(
        (
          byUser.body.items as Array<{
            actorId: string | null;
            targetId: string | null;
          }>
        ).every(
          (i) => i.actorId === admin.userId || i.targetId === admin.userId,
        ),
      ).toBe(true);
      const items = byUser.body.items as Array<{
        actorId: string | null;
        actorEmail: string | null;
      }>;
      expect(items.find((i) => i.actorId === admin.userId)?.actorEmail).toBe(
        admin.email,
      );
      const byDevice = await request(server())
        .get(`/admin/audit?deviceId=${admin.deviceId}`)
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(
        (byDevice.body.items as Array<{ deviceId: string }>).every(
          (i) => i.deviceId === admin.deviceId,
        ),
      ).toBe(true);
      await request(server())
        .get('/admin/audit?ip=127.0.0.1')
        .set('Cookie', browser.cookie)
        .expect(200);
      await request(server())
        .get('/admin/audit?ip=1.1.1.1%27--')
        .set('Cookie', browser.cookie)
        .expect(400);
      const types = await request(server())
        .get('/admin/audit/event-types')
        .set('Cookie', browser.cookie)
        .expect(200);
      expect(types.body.eventTypes).toEqual(
        expect.arrayContaining(['admin.login.success', 'challenge.approved']),
      );
    });

    it('audit CSV export: streamed text/csv attachment, filters, formula injection neutralised, audited', async () => {
      await app.get(AuditService).record({
        eventType: 'admin.audit.exported',
        result: 'success',
        actorType: 'admin',
        actorId: admin.userId,
        targetType: '=HYPERLINK("http://evil.example")',
        metadata: { probe: 'csv' },
      });
      const res = await request(server())
        .get(`/admin/audit/export.csv?userId=${admin.userId}`)
        .set('Cookie', browser.cookie)
        .buffer(true)
        .parse((r, cb) => {
          let data = '';
          r.setEncoding('utf8');
          r.on('data', (c: string) => (data += c));
          r.on('end', () => cb(null, data));
        })
        .expect(200);
      expect(res.headers['content-type']).toMatch(/^text\/csv/);
      expect(res.headers['content-disposition']).toMatch(
        /^attachment; filename="oneauth-audit-.*\.csv"$/,
      );
      const csv = res.body as string;
      const lines = csv.trimEnd().split('\r\n');
      expect(lines[0]).toBe(
        '"occurred_at","event_type","result","actor_type","actor_id","actor_email","target_type","target_id","target_email","device_id","ip","request_id","metadata"',
      );
      expect(lines.length).toBeGreaterThan(2);
      expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"")"`);
      expect(csv).not.toMatch(/(^|,)"=HYPERLINK/m);
      expect(csv).not.toContain(STRONG_PASSWORD);
      expect(
        await auditCount('admin.audit.exported', { actorId: admin.userId }),
      ).toBeGreaterThanOrEqual(2);
    });

    it('every admin action leaves an audit row (invite, status, session revoke, policy, re-approval, login, logout)', async () => {
      const email = uniqueEmail('audited');
      const invite = await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email })
        .expect(201);
      expect(
        await auditCount('admin.user.invited', {
          targetId: invite.body.user.id,
        }),
      ).toBe(1);
      for (const eventType of [
        'admin.login.success',
        'admin.reauth.approved',
        'admin.policy.updated',
        'admin.session.revoked',
        'admin.logout',
        'admin.user.force_signout',
        'admin.user.disabled',
      ]) {
        expect(await auditCount(eventType)).toBeGreaterThan(0);
      }
    });
  });
});
