import { type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { ApiError, ErrorCode } from '../errors.js';
import { AccessTokenGuard } from './access-token.guard.js';
import type { AuthContext } from './auth-context.js';
import { Authenticated, RequireRoles, RolesGuard } from './roles.guard.js';

class Handlers {
  @RequireRoles('superadmin')
  adminOnly(): void {}

  @Authenticated()
  anyUser(): void {}

  plain(): void {}
}

@RequireRoles('user', 'superadmin')
class BothRolesController {
  handler(): void {}
}

function context(
  handler: (...args: never[]) => unknown,
  cls: object,
  auth?: Partial<AuthContext>,
): ExecutionContext {
  const req = { auth };
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function capture(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected an error');
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  const proto = Handlers.prototype;

  it('allows when no roles metadata is set', () => {
    expect(guard.canActivate(context(proto.plain, Handlers))).toBe(true);
    expect(
      guard.canActivate(context(proto.anyUser, Handlers, { role: 'user' })),
    ).toBe(true);
  });

  it('allows when roles metadata is an empty list', () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue([]),
    } as unknown as Reflector;
    expect(
      new RolesGuard(reflector).canActivate(context(proto.plain, Handlers)),
    ).toBe(true);
  });

  it('wrong role -> 403 FORBIDDEN', () => {
    const error = capture(() =>
      guard.canActivate(context(proto.adminOnly, Handlers, { role: 'user' })),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error.getStatus()).toBe(403);
    expect(error.code).toBe(ErrorCode.FORBIDDEN);
  });

  it('right role -> allowed', () => {
    expect(
      guard.canActivate(
        context(proto.adminOnly, Handlers, { role: 'superadmin' }),
      ),
    ).toBe(true);
  });

  it('class-level roles apply to every handler', () => {
    const handler = BothRolesController.prototype.handler;
    expect(
      guard.canActivate(
        context(handler, BothRolesController, { role: 'user' }),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        context(handler, BothRolesController, { role: 'superadmin' }),
      ),
    ).toBe(true);
  });

  it('roles required but no req.auth -> 401 UNAUTHENTICATED', () => {
    const error = capture(() =>
      guard.canActivate(context(proto.adminOnly, Handlers)),
    );
    expect(error.getStatus()).toBe(401);
    expect(error.code).toBe(ErrorCode.UNAUTHENTICATED);
  });
});

describe('Authenticated / RequireRoles decorators', () => {
  it('Authenticated attaches AccessTokenGuard only', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, Handlers.prototype.anyUser),
    ).toEqual([AccessTokenGuard]);
  });

  it('RequireRoles attaches AccessTokenGuard before RolesGuard', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, Handlers.prototype.adminOnly),
    ).toEqual([AccessTokenGuard, RolesGuard]);
  });
});
