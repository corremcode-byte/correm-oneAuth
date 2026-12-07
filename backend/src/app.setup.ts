import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import type { Env } from './config/env.schema.js';

/**
 * HTTP-level hardening shared by main.ts and the e2e tests, so tests exercise
 * exactly the production pipeline.
 */
export function configureApp(
  app: NestExpressApplication,
  env: Pick<Env, 'TRUST_PROXY_HOPS' | 'CORS_ORIGINS'>,
): void {
  // Correct client IPs (rate limiting, audit) behind Nginx / load balancer.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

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
    ],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });

  // Close DB / Redis connections cleanly on SIGTERM / SIGINT.
  app.enableShutdownHooks();
}
