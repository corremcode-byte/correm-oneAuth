import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { Env } from './config/env.schema.js';
import { resolveRequestId } from './logging/logger.config.js';

export const BODY_LIMIT = '32kb';

/**
 * HTTP-level hardening shared by main.ts and the e2e tests, so tests exercise
 * exactly the production pipeline.
 */
export function configureApp(
  app: NestExpressApplication,
  env: Pick<Env, 'TRUST_PROXY_HOPS' | 'CORS_ORIGINS'> &
    Partial<Pick<Env, 'NODE_ENV'>>,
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

  // Small JSON bodies only: auth payloads are tiny; large bodies are a DoS
  // vector. Oversized bodies get 413 PAYLOAD_TOO_LARGE from the error filter.
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: false });

  // Security headers (HSTS, nosniff, frameguard, CSP, no X-Powered-By ...).
  app.use(helmet());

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
    ],
    exposedHeaders: ['X-Request-Id'],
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
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document);
}
