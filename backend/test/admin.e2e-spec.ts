import type { NestExpressApplication } from '@nestjs/platform-express';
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
  refreshRequest,
  resetState,
  setPolicy,
  signInFirstDevice,
  type SignedInDevice,
  STRONG_PASSWORD,
  tokenFromLink,
  uniqueEmail,
} from './support/e2e-helpers.js';

describe('Admin API (e2e, superadmin only)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let admin: SignedInDevice & { userId: string };
  /** Phase 6: the admin console session (cookie + CSRF), signed in with the phone. */
  let browser: AdminBrowser;
  let regular: SignedInDevice;
  const server = () => app.getHttpServer();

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
    await flushRedis(app);
    regular = await signInFirstDevice(app, (await createUser(app)).email);
  });

  beforeEach(async () => {
    await flushRedis(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('permissions', () => {
    it.each([
      ['get', '/admin/users'],
      ['get', '/admin/audit'],
      ['post', '/admin/users/invite'],
    ] as const)('%s %s without a session -> 401', async (method, path) => {
      await request(server())
        [method](path)
        .set('Origin', ALLOWED_ORIGIN)
        .expect(401);
    });

    it('Phase 6: bearer tokens no longer work on admin routes (regular user AND superadmin) -> 401', async () => {
      for (const token of [regular.accessToken, admin.accessToken]) {
        await request(server())
          .get('/admin/users')
          .set(bearer(token))
          .expect(401);
      }
    });
  });

  describe('POST /admin/users/invite', () => {
    it('invites a new user; invite link (token in #fragment) lets them set a password', async () => {
      const email = uniqueEmail('invitee');
      const res = await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email, name: 'New Person' })
        .expect(201);
      expect(res.body.user).toMatchObject({
        email,
        status: 'invited',
        role: 'user',
      });

      const mail = await lastEmail(app, email, 'invite');
      expect(mail).toBeDefined();
      const token = tokenFromLink(
        (mail as { data: { inviteUrl: string } }).data.inviteUrl,
      );

      const weak = await request(server())
        .post('/auth/invite/accept')
        .send({ token, password: 'password1234' })
        .expect(400);
      expect(weak.body.error.code).toBe('PASSWORD_POLICY_VIOLATION');
      await request(server())
        .post('/auth/invite/accept')
        .send({ token, password: STRONG_PASSWORD })
        .expect(200);
      await request(server())
        .post('/auth/invite/accept')
        .send({ token, password: STRONG_PASSWORD })
        .expect(400);

      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.status).toBe('active');
      expect(user.emailVerifiedAt).not.toBeNull();
    });

    it('existing active user -> 409 USER_EXISTS; validation errors -> 400', async () => {
      const existing = await createUser(app);
      const res = await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email: existing.email })
        .expect(409);
      expect(res.body.error.code).toBe('USER_EXISTS');
      await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email: 'bad' })
        .expect(400);
      await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email: uniqueEmail(), role: 'god' })
        .expect(400);
    });

    it('re-inviting a still-invited user re-sends (no duplicate row)', async () => {
      const email = uniqueEmail('twice');
      await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email })
        .expect(201);
      await request(server())
        .post('/admin/users/invite')
        .set(adminHeaders(browser))
        .send({ email })
        .expect(201);
      expect(await prisma.user.count({ where: { email } })).toBe(1);
    });
  });

  describe('GET /admin/users', () => {
    it('lists with filters and cursor pagination', async () => {
      const page1 = await request(server())
        .get('/admin/users?limit=1')
        .set(adminHeaders(browser))
        .expect(200);
      expect(page1.body.items).toHaveLength(1);
      expect(page1.body.nextCursor).toBeTruthy();
      const page2 = await request(server())
        .get(`/admin/users?limit=1&cursor=${page1.body.nextCursor}`)
        .set(adminHeaders(browser))
        .expect(200);
      expect(page2.body.items[0].id).not.toBe(page1.body.items[0].id);

      const admins = await request(server())
        .get('/admin/users?role=superadmin')
        .set(adminHeaders(browser))
        .expect(200);
      expect(
        (admins.body.items as Array<{ role: string }>).every(
          (u) => u.role === 'superadmin',
        ),
      ).toBe(true);
      expect(JSON.stringify(admins.body)).not.toMatch(/passwordHash|argon2/);
    });

    it('SQL-injection-like search text is treated as plain text', async () => {
      const res = await request(server())
        .get(
          `/admin/users?q=${encodeURIComponent("' OR 1=1; DROP TABLE users; --")}`,
        )
        .set(adminHeaders(browser))
        .expect(200);
      expect(res.body.items).toEqual([]);
      expect(await prisma.user.count()).toBeGreaterThan(0);
    });

    it('invalid query values -> 400 (limit > 100, unknown filter)', async () => {
      await request(server())
        .get('/admin/users?limit=500')
        .set(adminHeaders(browser))
        .expect(400);
      await request(server())
        .get('/admin/users?sort=email')
        .set(adminHeaders(browser))
        .expect(400);
    });
  });

  describe('PATCH /admin/users/:id/status', () => {
    it('disable needs a fresh phone re-approval (403 REAUTH_REQUIRED without one)', async () => {
      const target = await createUser(app);
      const res = await request(server())
        .patch(`/admin/users/${target.id}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(403);
      expect(res.body.error.code).toBe('REAUTH_REQUIRED');
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: target.id } }))
          .status,
      ).toBe('active');
    });

    it('disable -> all sessions revoked; enable -> can sign in again', async () => {
      const target = await createUser(app);
      const device = await signInFirstDevice(app, target.email);
      await adminReauth(app, admin, browser);
      const res = await request(server())
        .patch(`/admin/users/${target.id}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(200);
      expect(res.body.status).toBe('disabled');
      await request(server())
        .get('/me')
        .set(bearer(device.accessToken))
        .expect(401);
      await refreshRequest(app, device).expect(401);

      const again = await request(server())
        .patch(`/admin/users/${target.id}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(409);
      expect(again.body.error.code).toBe('INVALID_STATE_TRANSITION');

      await request(server())
        .patch(`/admin/users/${target.id}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'enable' })
        .expect(200);
      await request(server())
        .post('/auth/login')
        .send({ email: target.email, password: target.password })
        .expect(200);
    });

    it('unlock clears the lockout', async () => {
      const target = await createUser(app);
      await prisma.user.update({
        where: { id: target.id },
        data: {
          failedLoginCount: 9,
          lockedUntil: new Date(Date.now() + 600_000),
        },
      });
      await request(server())
        .patch(`/admin/users/${target.id}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'unlock' })
        .expect(200);
      await request(server())
        .post('/auth/login')
        .send({ email: target.email, password: target.password })
        .expect(200);
    });

    it('cannot change own status; unknown id -> 404; bad id / action -> 400', async () => {
      await adminReauth(app, admin, browser);
      const self = await request(server())
        .patch(`/admin/users/${admin.userId}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(400);
      expect(self.body.error.code).toBe('CANNOT_MODIFY_SELF');
      await request(server())
        .patch('/admin/users/0190a000-0000-7000-8000-000000000000/status')
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(404);
      await request(server())
        .patch('/admin/users/not-a-uuid/status')
        .set(adminHeaders(browser))
        .send({ action: 'disable' })
        .expect(400);
      await request(server())
        .patch(`/admin/users/${regular.deviceId}/status`)
        .set(adminHeaders(browser))
        .send({ action: 'delete' })
        .expect(400);
    });

    it('a regular user cannot disable anyone (no admin session -> 401)', async () => {
      await request(server())
        .patch(`/admin/users/${admin.userId}/status`)
        .set(bearer(regular.accessToken))
        .set('Origin', ALLOWED_ORIGIN)
        .send({ action: 'disable' })
        .expect(401);
    });
  });

  describe('GET /admin/audit', () => {
    it('returns events with filters + pagination and never secrets', async () => {
      const res = await request(server())
        .get('/admin/audit?limit=5')
        .set(adminHeaders(browser))
        .expect(200);
      expect(res.body.items.length).toBeGreaterThan(0);
      const filtered = await request(server())
        .get('/admin/audit?eventType=auth.login.success')
        .set(adminHeaders(browser))
        .expect(200);
      expect(
        (filtered.body.items as Array<{ eventType: string }>).every(
          (e) => e.eventType === 'auth.login.success',
        ),
      ).toBe(true);
      if (res.body.nextCursor) {
        await request(server())
          .get(`/admin/audit?limit=5&cursor=${res.body.nextCursor}`)
          .set(adminHeaders(browser))
          .expect(200);
      }
      const json = JSON.stringify(res.body);
      expect(json).not.toContain(STRONG_PASSWORD);
      expect(json).not.toContain(admin.refreshToken);
    });

    it('bad cursor / bad filters -> 400', async () => {
      await request(server())
        .get('/admin/audit?cursor=zzzzzzzzzzzz')
        .set(adminHeaders(browser))
        .expect(400);
      await request(server())
        .get('/admin/audit?eventType=DROP%20TABLE')
        .set(adminHeaders(browser))
        .expect(400);
      await request(server())
        .get('/admin/audit?from=yesterday')
        .set(adminHeaders(browser))
        .expect(400);
    });
  });
});
