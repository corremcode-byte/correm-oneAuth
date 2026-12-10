import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ApiCookieAuth, ApiHeader } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  AdminSessionContext,
  AuthenticatedRequest,
} from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { requestContextFrom } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import { readAdminCookie } from './admin-cookie.js';
import { AdminSessionService } from './admin-session.service.js';

const PEEK = 'oneauth:admin-peek';
const REAUTH = 'oneauth:admin-reauth';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Browser-origin check for state-changing admin requests (doc 9.9: CSRF token
 * + Origin check). Only origins in CORS_ORIGINS are accepted; a missing
 * Origin header is refused (browsers always send it on cross-origin and on
 * same-origin POST requests).
 */
export function assertAllowedOrigin(
  req: Request,
  allowed: readonly string[],
): void {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !allowed.includes(origin)) {
    throw new ApiError(
      HttpStatus.FORBIDDEN,
      ErrorCode.ORIGIN_NOT_ALLOWED,
      'This request did not come from the admin console.',
    );
  }
}

/**
 * Web admin authentication (doc 9.9): the `__Host-` session cookie, plus for
 * every state-changing method an allowed Origin and the session's CSRF token
 * in X-CSRF-Token. Sets `req.auth` (role superadmin, scope admin) so existing
 * admin services keep working, and `req.adminSession`.
 */
@Injectable()
export class AdminSessionGuard implements CanActivate {
  private readonly allowedOrigins: readonly string[];

  constructor(
    private readonly sessions: AdminSessionService,
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.allowedOrigins = config.get('CORS_ORIGINS', { infer: true });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const ctx = requestContextFrom(req);
    const unsafe = !SAFE_METHODS.has(req.method.toUpperCase());

    if (unsafe) {
      try {
        assertAllowedOrigin(req, this.allowedOrigins);
      } catch (error) {
        await this.audit.record({
          eventType: AuditEvent.ADMIN_CSRF_REJECTED,
          result: 'denied',
          actorType: 'anonymous',
          ctx,
          metadata: { reason: 'origin', method: req.method },
        });
        throw error;
      }
    }

    const peek =
      this.reflector.getAllAndOverride<boolean | undefined>(PEEK, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    const token = readAdminCookie(req.headers.cookie, this.sessions.cookieName);
    const session = await this.sessions.authenticate(token, ctx, {
      slide: !peek,
    });

    if (
      unsafe &&
      !this.sessions.verifyCsrf(session.id, req.headers[CSRF_HEADER])
    ) {
      await this.audit.record({
        eventType: AuditEvent.ADMIN_CSRF_REJECTED,
        result: 'denied',
        actorType: 'admin',
        actorId: session.userId,
        targetType: 'admin_session',
        targetId: session.id,
        ctx,
        metadata: { reason: 'csrf_token', method: req.method },
      });
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        ErrorCode.CSRF_INVALID,
        'The security token is missing or invalid. Reload the page.',
      );
    }

    if (
      this.reflector.getAllAndOverride<boolean | undefined>(REAUTH, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    ) {
      this.sessions.assertFreshReauth(session);
    }

    req.adminSession = session;
    req.auth = {
      userId: session.userId,
      // Audit rows carry the approving phone; '' becomes NULL (fallback login).
      deviceId: session.approvedByDeviceId ?? '',
      email: session.email,
      role: 'superadmin',
      scope: 'admin',
      tokenId: session.id,
    };
    return true;
  }
}

/** Web admin session required (cookie; CSRF + Origin on unsafe methods). */
export function AdminOnly(): MethodDecorator & ClassDecorator {
  return applyDecorators(
    UseGuards(AdminSessionGuard),
    ApiCookieAuth('admin-session'),
    ApiHeader({
      name: 'X-CSRF-Token',
      required: false,
      description: 'Required on POST / PUT / PATCH / DELETE',
    }),
  );
}

/** Does not extend the idle timeout (status polling by the console). */
export function AdminPeek(): MethodDecorator {
  return SetMetadata(PEEK, true);
}

/** Needs a push re-approval in the last ADMIN_REAUTH_SECONDS (doc 9.9). */
export function RequireReauth(): MethodDecorator {
  return SetMetadata(REAUTH, true);
}

/** Controller parameter: `@CurrentAdminSession() session`. */
export const CurrentAdminSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AdminSessionContext => {
    const session = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>().adminSession;
    if (!session) throw ApiError.unauthenticated();
    return session;
  },
);
