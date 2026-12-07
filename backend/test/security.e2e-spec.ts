import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  bearer,
  createTestApp,
  createUser,
  flushRedis,
  resetState,
  setPolicy,
  signInFirstDevice,
  uniqueEmail,
} from './support/e2e-helpers.js';

describe('Security behaviour (e2e)', () => {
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

  describe('input handling', () => {
    it('SQL-injection-style email is rejected by validation; as a password it is just a wrong password', async () => {
      const sqlEmail = await request(server())
        .post('/auth/login')
        .send({ email: "admin'--@x.com OR 1=1", password: 'x' })
        .expect(400);
      expect(sqlEmail.body.error.code).toBe('VALIDATION_FAILED');
      const user = await createUser(app);
      const sqlPassword = await request(server())
        .post('/auth/login')
        .send({ email: user.email, password: "' OR '1'='1'; --" })
        .expect(401);
      expect(sqlPassword.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
    });

    it('oversized body -> 413 PAYLOAD_TOO_LARGE with a request id', async () => {
      const res = await request(server())
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(40_000) }))
        .expect(413);
      expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(res.body.requestId).toBe(res.headers['x-request-id']);
    });

    it('malformed JSON -> 400 INVALID_JSON and the body is never echoed', async () => {
      const res = await request(server())
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email":"a@b.co","password":"Sup3r-Secret-Value"')
        .expect(400);
      expect(res.body.error.code).toBe('INVALID_JSON');
      expect(JSON.stringify(res.body)).not.toContain('Sup3r-Secret-Value');
    });

    it('unknown route -> JSON 404 in the standard error format', async () => {
      const res = await request(server()).get('/nope').expect(404);
      expect(res.body).toMatchObject({
        statusCode: 404,
        error: { code: 'NOT_FOUND' },
      });
      expect(typeof res.body.requestId).toBe('string');
    });
  });

  describe('enumeration resistance', () => {
    it('unknown email and wrong password take similar time (dummy hash)', async () => {
      const user = await createUser(app);
      const time = async (email: string): Promise<number> => {
        await flushRedis(app);
        const start = performance.now();
        await request(server())
          .post('/auth/login')
          .send({ email, password: 'definitely-wrong-123' })
          .expect(401);
        return performance.now() - start;
      };
      // warm-up (lazy dummy hash, JIT)
      await time(uniqueEmail('warm'));
      const known: number[] = [];
      const unknown: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        known.push(await time(user.email));
        unknown.push(await time(uniqueEmail('ghost')));
      }
      const median = (xs: number[]) =>
        [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
      // Both paths run one Argon2id verification: unknown must not be clearly faster.
      expect(median(unknown)).toBeGreaterThan(median(known) * 0.5);
    });

    it('forgot-password answers identically for known and unknown emails', async () => {
      const user = await createUser(app);
      const a = await request(server())
        .post('/auth/password/forgot')
        .send({ email: user.email });
      const b = await request(server())
        .post('/auth/password/forgot')
        .send({ email: uniqueEmail('ghost') });
      expect(a.status).toBe(b.status);
      expect(a.body).toEqual(b.body);
    });
  });

  describe('rate limiting', () => {
    it('global per-IP limit -> 429 with Retry-After (JWKS endpoint)', async () => {
      const max = Number(process.env.RATE_LIMIT_MAX);
      for (let i = 0; i < max; i += 1) {
        await request(server()).get('/.well-known/jwks.json').expect(200);
      }
      const res = await request(server())
        .get('/.well-known/jwks.json')
        .expect(429);
      expect(res.headers['retry-after']).toBeDefined();
      expect(res.body.error.code).toBe('RATE_LIMITED');
    });

    it('health probes are never throttled', async () => {
      const max = Number(process.env.RATE_LIMIT_MAX);
      for (let i = 0; i < max + 5; i += 1) {
        await request(server()).get('/health/live').expect(200);
      }
    });
  });

  describe('JWKS', () => {
    it('publishes only public EC P-256 keys', async () => {
      const res = await request(server())
        .get('/.well-known/jwks.json')
        .expect(200);
      expect(res.body.keys.length).toBeGreaterThan(0);
      for (const key of res.body.keys) {
        expect(Object.keys(key).sort()).toEqual([
          'alg',
          'crv',
          'kid',
          'kty',
          'use',
          'x',
          'y',
        ]);
        expect(key).toMatchObject({
          kty: 'EC',
          crv: 'P-256',
          alg: 'ES256',
          use: 'sig',
        });
      }
      expect(res.headers['cache-control']).toContain('max-age');
    });

    it('signing keys are stored encrypted (no PEM / plaintext in the DB)', async () => {
      const rows = await prisma.signingKey.findMany();
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(
          Buffer.from(row.privateKeyCiphertext).toString('latin1'),
        ).not.toContain('PRIVATE KEY');
        expect(row.kekId).toBe(process.env.KEK_ID);
      }
    });
  });

  describe('audit log storage', () => {
    it('is append-only: UPDATE, DELETE and TRUNCATE are refused by the database', async () => {
      const user = await createUser(app);
      await signInFirstDevice(app, user.email);
      await expect(
        prisma.$executeRawUnsafe(
          `UPDATE audit_logs SET result = 'tampered' WHERE actor_id = '${user.id}'`,
        ),
      ).rejects.toThrow();
      await expect(
        prisma.$executeRawUnsafe(
          `DELETE FROM audit_logs WHERE actor_id = '${user.id}'`,
        ),
      ).rejects.toThrow();
      await expect(
        prisma.$executeRawUnsafe('TRUNCATE audit_logs'),
      ).rejects.toThrow();
      const partitions = await prisma.$queryRaw<Array<{ name: string }>>`
        SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'audit_logs'`;
      for (const { name } of partitions) {
        await expect(
          prisma.$executeRawUnsafe(`TRUNCATE audit_partitions."${name}"`),
        ).rejects.toThrow();
      }
    });

    it('has monthly partitions ahead and the creation function is idempotent', async () => {
      await prisma.$queryRaw`SELECT audit_partitions.ensure_audit_log_partitions(3) AS n`;
      const second = await prisma.$queryRaw<
        Array<{ n: number }>
      >`SELECT audit_partitions.ensure_audit_log_partitions(3) AS n`;
      expect(Number(second[0]?.n)).toBe(0); // nothing left to create
      const parts = await prisma.$queryRaw<Array<{ name: string }>>`
        SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'audit_logs'`;
      const now = new Date();
      const thisMonth = `audit_logs_y${now.getUTCFullYear()}m${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      expect(parts.map((p) => p.name)).toEqual(
        expect.arrayContaining([thisMonth, 'audit_logs_default']),
      );
    });

    it('audit metadata never contains secrets', async () => {
      const user = await createUser(app);
      const device = await signInFirstDevice(app, user.email);
      const rows = await prisma.auditLog.findMany({
        where: { OR: [{ actorId: user.id }, { targetId: user.id }] },
      });
      const json = JSON.stringify(rows);
      expect(json).not.toContain(user.password);
      expect(json).not.toContain(device.refreshToken);
      expect(json).not.toContain(device.accessToken);
      for (const code of device.recoveryCodes ?? [])
        expect(json).not.toContain(code);
    });
  });

  describe('database constraints', () => {
    it('emails are unique case-insensitively (lower(email) index)', async () => {
      const user = await createUser(app);
      await expect(
        prisma.$executeRawUnsafe(
          `INSERT INTO users (id, email, role, status, updated_at) VALUES (gen_random_uuid(), '${user.email.toUpperCase()}', 'user', 'invited', now())`,
        ),
      ).rejects.toThrow();
    });

    it('a push token belongs to one device (partial unique index)', async () => {
      const a = await signInFirstDevice(app, (await createUser(app)).email);
      const b = await signInFirstDevice(app, (await createUser(app)).email);
      await prisma.device.update({
        where: { id: a.deviceId },
        data: { pushToken: 'push-token-shared-123', pushProvider: 'fcm' },
      });
      await expect(
        prisma.device.update({
          where: { id: b.deviceId },
          data: { pushToken: 'push-token-shared-123', pushProvider: 'fcm' },
        }),
      ).rejects.toThrow();
    });
  });

  describe('swagger', () => {
    it('is served outside production', async () => {
      await request(server()).get('/docs').expect(200);
      const spec = await request(server()).get('/docs-json').expect(200);
      expect(Object.keys(spec.body.paths)).toEqual(
        expect.arrayContaining(['/auth/login', '/admin/users']),
      );
    });

    it('access token from /me works only with Bearer scheme', async () => {
      const device = await signInFirstDevice(
        app,
        (await createUser(app)).email,
      );
      await request(server())
        .get('/me')
        .set('Authorization', `Basic ${device.accessToken}`)
        .expect(401);
      await request(server())
        .get('/me')
        .set(bearer(device.accessToken))
        .expect(200);
    });
  });
});
