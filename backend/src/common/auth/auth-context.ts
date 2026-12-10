import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../errors.js';

export type Role = 'user' | 'superadmin';

/** Set on the request by AccessTokenGuard. */
export interface AuthContext {
  userId: string;
  deviceId: string;
  email: string;
  role: Role;
  scope: string;
  tokenId: string;
}

/** Phase 6: the web admin session behind `auth` (set by AdminSessionGuard). */
export interface AdminSessionContext {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  approvedByDeviceId: string | null;
  authMethod: string;
  createdAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  reauthenticatedAt: Date | null;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
  adminSession?: AdminSessionContext;
}

/** Controller parameter: `@CurrentAuth() auth: AuthContext`. */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthContext => {
    const auth = context.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    if (!auth) throw ApiError.unauthenticated();
    return auth;
  },
);
