import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../errors.js';
import { AccessTokenGuard } from './access-token.guard.js';
import type { AuthenticatedRequest, Role } from './auth-context.js';

const ROLES = 'oneauth:roles';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) return true;
    const auth = context.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    if (!auth) throw ApiError.unauthenticated();
    if (!roles.includes(auth.role)) throw ApiError.forbidden();
    return true;
  }
}

/** Any signed-in user (valid access token, active user and device). */
export function Authenticated(): MethodDecorator & ClassDecorator {
  return applyDecorators(UseGuards(AccessTokenGuard));
}

/** Signed-in user with one of the given roles (403 otherwise). */
export function RequireRoles(
  ...roles: Role[]
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(ROLES, roles),
    UseGuards(AccessTokenGuard, RolesGuard),
  );
}
