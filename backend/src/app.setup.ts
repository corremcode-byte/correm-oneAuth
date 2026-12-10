import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express from 'express';
import helmet from 'helmet';
import type { Env } from './config/env.schema.js';
import { resolveRequestId } from './logging/logger.config.js';

export const BODY_LIMIT = '32kb';

/** Phase 7: CSP of every JSON API response (nothing may load or frame it). */
export const API_CSP_DIRECTIVES = {
  defaultSrc: ["'none'"],
  baseUri: ["'none'"],
  formAction: ["'none'"],
  frameAncestors: ["'none'"],
};

/** Default for BACKUP_MAX_BYTES (env): 256 KiB of ciphertext per backup. */
export const DEFAULT_BACKUP_MAX_BYTES = 262_144;

/**
 * JSON body limit of the backup routes (Phase 5): the ciphertext travels as
 * base64 (4/3 larger) plus the small metadata (wrapped key, KDF params).
 */
export function backupBodyLimitBytes(maxBackupBytes: number): number {
  return Math.ceil((maxBackupBytes * 4) / 3) + 16 * 1024;
}

/**
 * HTTP-level hardening shared by main.ts and the e2e tests, so tests exercise
 * exactly the production pipeline.
 */
export function configureApp(
  app: NestExpressApplication,
  env: Pick<Env, 'TRUST_PROXY_HOPS' | 'CORS_ORIGINS'> &
    Partial<Pick<Env, 'NODE_ENV' | 'BACKUP_MAX_BYTES'>>,
): void {
  // Correct client IPs (rate limiting, audit) behind Nginx / load balancer.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  // Assign the request id BEFORE body parsing, so even 400 (bad JSON) / 413
  // responses carry X-Request-Id; pino-http re-uses req.id afterwards.
  app.use(
    (
      req: IncomingMessage & { id?: unknown },
      res: ServerResponse,
      next: () => void,
    ) => {
      req.id ??= resolveRequestId(req, res);
      next();
    },
  );

  // Encrypted backups (Phase 5) are the only larger JSON bodies. This parser
  // runs first for /backups only; the global parser below then skips the
  // already-read body. The service checks the decoded size exactly.
  app.use(
    '/backups',
    express.json({
      limit: backupBodyLimitBytes(
        env.BACKUP_MAX_BYTES ?? DEFAULT_BACKUP_MAX_BYTES,
      ),
    }),
  );

  // Small JSON bodies only: auth payloads are tiny; large bodies are a DoS
  // vector. Oversized bodies get 413 PAYLOAD_TOO_LARGE from the error filter.
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: false });

  // Security headers (HSTS, nosniff, frameguard, CSP, no X-Powered-By ...).
  // Phase 7 review: the API only answers JSON, so its CSP denies everything
  // (pages that render HTML set their own CSP per route, e.g. the recovery
  // cancel page). Swagger UI (/docs, never in production) keeps helmet's
  // default CSP because it needs its own scripts and styles.
  const apiHeaders = helmet({
    contentSecurityPolicy: { useDefaults: false, directives: API_CSP_DIRECTIVES },
    // 1 year + subdomains. Browsers ignore HSTS on plain http (local dev);
    // in production PUBLIC_BASE_URL must be https (env.schema).
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
    referrerPolicy: { policy: 'no-referrer' },
  });
  const docsHeaders = helmet();
  app.use((req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
    const path = req.url ?? '';
    const docs = path === '/docs' || path.startsWith('/docs/') || path.startsWith('/docs-json');
    (docs ? docsHeaders : apiHeaders)(req, res, next);
  });

  // Phase 7: API responses are never cached by browsers or proxies unless a
  // route opts in with its own Cache-Control (JWKS, cancel.js, /app/config).
  app.use((_req: IncomingMessage, res: ServerResponse, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // Only explicitly listed browser origins (the web admin) may call the API.
  app.enableCors({
    origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : false,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-CSRF-Token',
      // Device-signature headers (devices module)
      'X-OneAuth-Device-Id',
      'X-OneAuth-Timestamp',
      'X-OneAuth-Nonce',
      'X-OneAuth-Signature',
      'X-OneAuth-App-Assertion',
      // Phase 6: the web admin polls its sign-in approval with this header.
      'X-OneAuth-Challenge-Token',
      // Phase 7: app version headers (force update), sent by the mobile app
      // (also from its web preview, which is a browser).
      'X-App-Version',
      'X-App-Platform',
    ],
    // Phase 6: CSV file name, rate-limit hint and export cap for the console.
    exposedHeaders: [
      'X-Request-Id',
      'Content-Disposition',
      'Retry-After',
      'X-Export-Max-Rows',
    ],
    maxAge: 600,
  });

  // OpenAPI docs: never exposed in production.
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== 'production') {
    setupSwagger(app);
  }

  // Close DB / Redis connections cleanly on SIGTERM / SIGINT.
  app.enableShutdownHooks();
}

/** Swagger UI at /docs and the JSON spec at /docs-json (non-production only). */
export function setupSwagger(app: NestExpressApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Correm OneAuth API')
    .setDescription(
      'Backend core (Phase 1). Errors: { statusCode, error: { code, message, details? }, requestId }',
    )
    .setVersion('0.1.0')
    .addBearerAuth()
    // Phase 6: web admin session cookie (__Host-oneauth_admin).
    .addCookieAuth(
      '__Host-oneauth_admin',
      { type: 'apiKey', in: 'cookie' },
      'admin-session',
    )
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document);
}
