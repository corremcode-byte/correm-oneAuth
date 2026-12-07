import {
  applyDecorators,
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  type NestInterceptor,
  SetMetadata,
  UseInterceptors,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { normalizeIp } from '@nestjs/throttler';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import type { Observable } from 'rxjs';
import { uuidOrNull } from '../audit/sanitize.js';
import { sha256 } from '../common/crypto.js';
import { normalizeEmail } from '../common/email.js';
import { ApiError } from '../common/errors.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import {
  AUTH_RATE_LIMITS,
  type AuthRateLimitName,
  type RateLimitKey,
  type RateLimitRule,
} from './auth-rate-limits.js';
import { hitFixedWindow } from './fixed-window.js';

const AUTH_RATE_LIMIT = 'oneauth:auth-rate-limit';
export const DEVICE_ID_HEADER = 'x-oneauth-device-id';

/** Applies the named limits (see auth-rate-limits.ts) to a route. */
export function AuthRateLimit(
  name: AuthRateLimitName,
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(AUTH_RATE_LIMIT, name),
    UseInterceptors(AuthRateLimitInterceptor),
  );
}

interface AuthAwareRequest extends Request {
  auth?: { userId: string; deviceId: string };
}

export function rateLimitKeyParts(
  req: AuthAwareRequest,
  keys: readonly RateLimitKey[],
): string[] | null {
  const parts: string[] = [];
  for (const key of keys) {
    let value: string | null;
    if (key === 'ip') {
      value = req.ip ? normalizeIp(req.ip, 64) : null;
    } else if (key === 'account') {
      const email: unknown = (req.body as { email?: unknown } | undefined)
        ?.email;
      value =
        typeof email === 'string' && email.trim().length > 0
          ? sha256(normalizeEmail(email))
          : null;
    } else if (key === 'device') {
      const header = req.headers[DEVICE_ID_HEADER];
      value =
        req.auth?.deviceId ??
        uuidOrNull(typeof header === 'string' ? header : null);
    } else {
      value = req.auth?.userId ?? null;
    }
    if (value === null) return null;
    parts.push(`${key}=${value}`);
  }
  return parts;
}

/**
 * Runs after guards (so `user`/`device` keys from the access token exist) and
 * before the handler. FAILS CLOSED: if Valkey is down, auth endpoints answer
 * 503 instead of running without brute-force protection.
 */
@Injectable()
export class AuthRateLimitInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuthRateLimitInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const name = this.reflector.getAllAndOverride<
      AuthRateLimitName | undefined
    >(AUTH_RATE_LIMIT, [context.getHandler(), context.getClass()]);
    if (name) {
      const req = context.switchToHttp().getRequest<AuthAwareRequest>();
      await this.enforce(name, AUTH_RATE_LIMITS[name], req);
    }
    return next.handle();
  }

  private async enforce(
    name: string,
    rules: readonly RateLimitRule[],
    req: AuthAwareRequest,
  ): Promise<void> {
    let retryAfterMs = 0;
    for (const rule of rules) {
      const parts = rateLimitKeyParts(req, rule.by);
      if (!parts) continue;
      const key = `auth:${name}:${rule.by.join('+')}:${sha256(parts.join('|'))}`;
      let result;
      try {
        result = await hitFixedWindow(
          this.redis,
          key,
          rule.windowSeconds * 1000,
          rule.limit,
        );
      } catch (error) {
        this.logger.error(
          `Auth rate limit storage unavailable: ${error instanceof Error ? error.name : 'error'}`,
        );
        throw ApiError.serviceUnavailable();
      }
      if (result.blocked)
        retryAfterMs = Math.max(retryAfterMs, result.blockMsLeft);
    }
    if (retryAfterMs > 0) throw ApiError.rateLimited(retryAfterMs / 1000);
  }
}
