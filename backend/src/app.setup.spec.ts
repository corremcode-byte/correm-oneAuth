import { Body, Controller, Get, Header, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  BODY_LIMIT,
  backupBodyLimitBytes,
  configureApp,
  DEFAULT_BACKUP_MAX_BYTES,
} from './app.setup.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';

const ALLOWED_ORIGIN = 'http://localhost:5710';

@Controller('backups')
class TinyBackupController {
  @Post()
  upload(@Body() body: { ciphertext?: string }): { length: number } {
    return { length: body.ciphertext?.length ?? 0 };
  }
}

@Controller('t')
class TinyController {
  @Post('echo')
  echo(@Body() body: unknown): unknown {
    return { received: body };
  }

  @Get('ping')
  ping(): { ok: boolean } {
    return { ok: true };
  }

  @Get('cached')
  @Header('Cache-Control', 'public, max-age=60')
  cached(): { ok: boolean } {
    return { ok: true };
  }
}

type SetupEnv = Parameters<typeof configureApp>[1];

async function createApp(
  env: Partial<SetupEnv> = {},
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [TinyController, TinyBackupController],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  configureApp(app, {
    TRUST_PROXY_HOPS: 1,
    CORS_ORIGINS: [ALLOWED_ORIGIN],
    NODE_ENV: 'test',
    ...env,
  });
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  return app;
}

describe('BODY_LIMIT', () => {
  it('is 32kb', () => {
    expect(BODY_LIMIT).toBe('32kb');
  });
});

describe('configureApp (in-process app + supertest)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a small JSON body', async () => {
    const res = await request(app.getHttpServer())
      .post('/t/echo')
      .send({ hello: 'world' })
      .expect(201);
    expect(res.body).toEqual({ received: { hello: 'world' } });
    expect(res.headers['x-request-id']).toEqual(expect.any(String));
  });

  it('sets trust proxy from TRUST_PROXY_HOPS', () => {
    const express = app.getHttpAdapter().getInstance() as {
      get(name: string): unknown;
    };
    expect(express.get('trust proxy')).toBe(1);
  });

  it('body over 32kb -> 413 PAYLOAD_TOO_LARGE with X-Request-Id', async () => {
    const big = JSON.stringify({ data: 'x'.repeat(40 * 1024) });
    const res = await request(app.getHttpServer())
      .post('/t/echo')
      .set('Content-Type', 'application/json')
      .send(big)
      .expect(413);
    expect(res.body).toMatchObject({
      statusCode: 413,
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'The request body is too large.',
      },
    });
    expect(res.headers['x-request-id']).toEqual(expect.any(String));
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('body just under 32kb is accepted', async () => {
    const body = JSON.stringify({ data: 'x'.repeat(31 * 1024) });
    await request(app.getHttpServer())
      .post('/t/echo')
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(201);
  });

  it('invalid JSON -> 400 INVALID_JSON, body not echoed, X-Request-Id present', async () => {
    const res = await request(app.getHttpServer())
      .post('/t/echo')
      .set('Content-Type', 'application/json')
      .set('X-Request-Id', 'client-req-0001')
      .send('{"email":"a@b.co","password":"hunter2-SECRET"')
      .expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      error: {
        code: 'INVALID_JSON',
        message: 'The request body is not valid JSON.',
      },
      requestId: 'client-req-0001',
    });
    expect(res.headers['x-request-id']).toBe('client-req-0001');
    expect(res.text).not.toContain('hunter2');
  });

  it('invalid JSON with the secret right at the error position is not echoed either', async () => {
    const res = await request(app.getHttpServer())
      .post('/t/echo')
      .set('Content-Type', 'application/json')
      .send('{"password": hunter2-SECRET}')
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
    expect(res.text).not.toContain('hunter2');
  });

  it('unknown route -> 404 NOT_FOUND in the standard error format', async () => {
    const res = await request(app.getHttpServer())
      .get('/t/missing')
      .expect(404);
    expect(res.body).toMatchObject({
      statusCode: 404,
      error: { code: 'NOT_FOUND', message: 'Not found.' },
    });
    expect(res.body.requestId).toEqual(expect.any(String));
  });

  it('sends security headers (helmet) and hides X-Powered-By', async () => {
    const res = await request(app.getHttpServer()).get('/t/ping').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('CORS preflight from an allowed origin lists the device-signature headers', async () => {
    const res = await request(app.getHttpServer())
      .options('/t/echo')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'x-oneauth-signature,content-type',
      );
    expect(res.status).toBeLessThan(300);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    const allowed = String(res.headers['access-control-allow-headers']).split(
      ',',
    );
    for (const header of [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-CSRF-Token',
      'X-OneAuth-Device-Id',
      'X-OneAuth-Timestamp',
      'X-OneAuth-Nonce',
      'X-OneAuth-Signature',
    ]) {
      expect(allowed).toContain(header);
    }
    expect(res.headers['access-control-max-age']).toBe('600');
  });

  it('CORS: a foreign origin gets no Access-Control-Allow-Origin', async () => {
    const res = await request(app.getHttpServer())
      .get('/t/ping')
      .set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('exposes X-Request-Id to allowed browser origins', async () => {
    const res = await request(app.getHttpServer())
      .get('/t/ping')
      .set('Origin', ALLOWED_ORIGIN);
    expect(res.headers['access-control-expose-headers']).toContain(
      'X-Request-Id',
    );
  });

  it('serves Swagger docs outside production', async () => {
    const res = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    expect(res.body.info.title).toBe('Correm OneAuth API');
    expect(res.body.paths).toHaveProperty('/t/echo');
  });
});

describe('configureApp in production', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp({ NODE_ENV: 'production', CORS_ORIGINS: [] });
  });

  afterAll(async () => {
    await app.close();
  });

  it('does not expose Swagger', async () => {
    const json = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(404);
    expect(json.body.error.code).toBe('NOT_FOUND');
    await request(app.getHttpServer()).get('/docs').expect(404);
  });

  it('with no CORS origins configured, no browser origin is allowed', async () => {
    const res = await request(app.getHttpServer())
      .get('/t/ping')
      .set('Origin', ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('configureApp without NODE_ENV', () => {
  it('does not expose Swagger', async () => {
    const app = await createApp({ NODE_ENV: undefined });
    try {
      await request(app.getHttpServer()).get('/docs-json').expect(404);
    } finally {
      await app.close();
    }
  });
});

describe('Phase 5: backup body limit', () => {
  it('backupBodyLimitBytes covers base64 expansion of the max backup + 16 KiB envelope', () => {
    expect(DEFAULT_BACKUP_MAX_BYTES).toBe(262_144);
    expect(backupBodyLimitBytes(262_144)).toBe(
      Math.ceil((262_144 * 4) / 3) + 16 * 1024,
    );
    expect(backupBodyLimitBytes(3)).toBe(4 + 16 * 1024);
  });

  describe('route-specific parser', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createApp({ BACKUP_MAX_BYTES: 65_536 });
    });

    afterAll(async () => {
      await app.close();
    });

    it('/backups accepts a body above the global 32kb limit (max backup in base64)', async () => {
      const ciphertext = Buffer.alloc(65_536, 1).toString('base64');
      const res = await request(app.getHttpServer())
        .post('/backups')
        .send({ ciphertext })
        .expect(201);
      expect(res.body).toEqual({ length: ciphertext.length });
    });

    it('/backups still rejects a body above its own limit -> 413', async () => {
      const ciphertext = 'A'.repeat(backupBodyLimitBytes(65_536) + 1024);
      const res = await request(app.getHttpServer())
        .post('/backups')
        .send({ ciphertext })
        .expect(413);
      expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('other routes keep the global 32kb limit', async () => {
      await request(app.getHttpServer())
        .post('/t/echo')
        .send({ data: 'x'.repeat(40 * 1024) })
        .expect(413);
    });
  });
});

describe('Phase 7: security headers review', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('API responses carry a deny-all CSP, HSTS (1 year), no-referrer and no-store', async () => {
    const res = await request(app.getHttpServer()).get('/t/ping').expect(200);
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'",
    );
    expect(res.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['pragma']).toBe('no-cache');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('errors are no-store too, and a route can opt in to caching', async () => {
    const missing = await request(app.getHttpServer()).get('/t/nope').expect(404);
    expect(missing.headers['cache-control']).toBe('no-store');
    const cached = await request(app.getHttpServer()).get('/t/cached').expect(200);
    expect(cached.headers['cache-control']).toBe('public, max-age=60');
  });

  it('Swagger UI (non-production) keeps a CSP that lets it load its assets', async () => {
    const res = await request(app.getHttpServer()).get('/docs').expect(200);
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
  });

  it('CORS allows the app version headers (mobile web preview)', async () => {
    const res = await request(app.getHttpServer())
      .options('/t/echo')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'x-app-version,x-app-platform');
    expect(res.headers['access-control-allow-headers']).toMatch(/X-App-Version/i);
    expect(res.headers['access-control-allow-headers']).toMatch(/X-App-Platform/i);
  });
});
