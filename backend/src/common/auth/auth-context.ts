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

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
}

/** Controller parameter: `@CurrentAuth() auth: AuthContext`. */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthContext => {
    const auth = context.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    if (!auth) throw ApiError.unauthenticated();
    return auth;
  },
);
