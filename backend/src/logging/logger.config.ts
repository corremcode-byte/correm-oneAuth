import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import type { Env } from '../config/env.schema.js';

/**
 * Paths that must never reach the logs (research doc 11.8 + CLAUDE.md rule 6).
 * pino replaces their values with "[REDACTED]".
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-device-signature"]',
  'req.headers["x-oneauth-signature"]',
  'req.headers["x-oneauth-challenge-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.passphrase',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.idToken',
  '*.otp',
  '*.code',
  '*.recoveryCode',
  '*.secret',
  '*.pushToken',
  '*.pollToken',
  '*.challengeToken',
  '*.registrationTicket',
  '*.privateKey',
  '*.kek',
  '*.pepper',
] as const;

const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** Re-use a well-formed incoming X-Request-Id, otherwise generate one. */
export function resolveRequestId(
  req: IncomingMessage,
  res: ServerResponse,
): string {
  const incoming = req.headers['x-request-id'];
  const id =
    typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
      ? incoming
      : randomUUID();
  res.setHeader('x-request-id', id);
  return id;
}

/** Strip the query string: it can carry invite / reset tokens. */
export function safePath(url: string | undefined): string {
  if (!url) return '';
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

export function buildLoggerParams(
  env: Pick<Env, 'NODE_ENV' | 'LOG_LEVEL'>,
): Params {
  const pretty = env.NODE_ENV === 'development';
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
      genReqId: resolveRequestId,
      // Log only what is useful: never headers (cookies/tokens) or bodies.
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: safePath(req.url),
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (_req, res, error) => {
        if (error || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      ...(pretty
        ? {
            transport: {
              target: 'pino-pretty',
              options: { singleLine: true, translateTime: 'SYS:HH:MM:ss.l' },
            },
          }
        : {}),
    },
  };
}
