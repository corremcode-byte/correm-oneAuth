import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { validateEnv } from '../src/config/env.schema.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import { waitForRedisReady } from './support/e2e-helpers.js';
import { E2E_RATE_LIMIT_MAX } from './support/test-env.js';

const ALLOWED_ORIGIN = 'http://localhost:5710';
const UNREACHABLE_DB = 'postgresql://nobody:nothing@127.0.0.1:1/oneauth_test';
const UNREACHABLE_REDIS = 'redis://127.0.0.1:1/15';

interface Overrides {
  prisma?: PrismaClient;
  redis?: Redis;
}

async function createApp(
  overrides: Overrides = {},
): Promise<NestExpressApplication> {
  const env = validateEnv({ ...process.env, CORS_ORIGINS: ALLOWED_ORIGIN });
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (overrides.prisma) {
    builder = builder
      .overrideProvider(PrismaService)
      .useValue(overrides.prisma);
  }
  if (overrides.redis) {
    builder = builder.overrideProvider(REDIS_CLIENT).useValue(overrides.redis);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  configureApp(app, env);
  await app.init();
  // Only the real client must be ready; overridden "unreachable" stores are
  // expected to stay down.
  if (!overrides.redis) await waitForRedisReady(app);
  return app;
}

describe('Health API (real PostgreSQL + Valkey)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health -> 200 with database and redis up', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      checks: {
        database: { status: 'up' },
        redis: { status: 'up' },
      },
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /health/live -> 200', async () => {
    await request(app.getHttpServer())
      .get('/health/live')
      .expect(200, { status: 'ok' });
  });

  it('sends security headers and hides the framework', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('echoes a valid X-Request-Id and generates one otherwise', async () => {
    const echoed = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-Id', 'test-req-0001');
    expect(echoed.headers['x-request-id']).toBe('test-req-0001');

    const generated = await request(app.getHttpServer()).get('/health/live');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('allows CORS only for configured origins', async () => {
    const allowed = await request(app.getHttpServer())
      .options('/health')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'GET');
    expect(allowed.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const denied = await request(app.getHttpServer())
      .options('/health')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns a JSON 404 without stack traces for unknown routes', async () => {
    const res = await request(app.getHttpServer())
      .get('/does-not-exist')
      .expect(404);
    expect(res.body).toMatchObject({ statusCode: 404 });
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.(js|ts):\d+/);
  });

  it('has applied the baseline migration to the isolated test database', async () => {
    const prisma = app.get(PrismaService);
    const [db] = await prisma.$queryRaw<
      { name: string }[]
    >`SELECT current_database() AS name`;
    expect(db?.name).toMatch(/_test$/);

    const rows = await prisma.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    expect(rows.map((r) => r.migration_name)).toEqual(
      expect.arrayContaining([
        '20261207000000_init',
        '20261207100000_schema_v1',
      ]),
    );
  });

  it('uses the isolated test Redis database', () => {
    const redis = app.get<Redis>(REDIS_CLIENT);
    const expectedDb = Number(
      new URL(process.env.TEST_REDIS_URL as string).pathname.slice(1) || 0,
    );
    expect(redis.options.db).toBe(expectedDb);
    expect(process.env.REDIS_URL).toBe(process.env.TEST_REDIS_URL);
  });
});

describe('Rate limiting', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  // Phase 1: health probes are no longer throttled (load balancers poll
  // them), so the global limit is exercised on the public JWKS endpoint.
  it(`returns 429 after ${E2E_RATE_LIMIT_MAX} requests in the window`, async () => {
    const server = app.getHttpServer();
    await app.get<Redis>(REDIS_CLIENT).flushdb();
    for (let i = 0; i < E2E_RATE_LIMIT_MAX; i += 1) {
      await request(server).get('/.well-known/jwks.json').expect(200);
    }
    const blocked = await request(server)
      .get('/.well-known/jwks.json')
      .expect(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(blocked.body).toMatchObject({
      statusCode: 429,
      error: { code: 'RATE_LIMITED' },
    });
  });

  it('never throttles the readiness probe', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i < E2E_RATE_LIMIT_MAX + 5; i += 1) {
      await request(server).get('/health').expect(200);
    }
  });

  it('never throttles the liveness probe', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i < E2E_RATE_LIMIT_MAX + 5; i += 1) {
      await request(server).get('/health/live').expect(200);
    }
  });
});

describe('Health when dependencies are down', () => {
  let app: NestExpressApplication;
  let deadPrisma: PrismaClient;
  let deadRedis: Redis;

  beforeAll(async () => {
    deadPrisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: UNREACHABLE_DB,
        connectionTimeoutMillis: 1_000,
      }),
    });
    deadRedis = new Redis(UNREACHABLE_REDIS, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    app = await createApp({ prisma: deadPrisma, redis: deadRedis });
  });

  afterAll(async () => {
    await app.close();
    deadRedis.disconnect();
    await deadPrisma.$disconnect();
  });

  it('GET /health -> 503 with generic reasons and no connection details', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    expect(res.body).toMatchObject({
      status: 'error',
      checks: {
        database: { status: 'down' },
        redis: { status: 'down' },
      },
    });
    expect(['timeout', 'unreachable']).toContain(
      res.body.checks.database.error,
    );
    expect(JSON.stringify(res.body)).not.toMatch(
      /127\.0\.0\.1|nobody|nothing|ECONNREFUSED/,
    );
  });

  it('GET /health/live still -> 200 (process is alive)', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
