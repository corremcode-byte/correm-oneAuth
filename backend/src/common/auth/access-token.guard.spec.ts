import type { ExecutionContext } from '@nestjs/common';
import { ApiError, ErrorCode } from '../errors.js';
import { AccessTokenGuard } from './access-token.guard.js';
import type { AuthenticatedRequest } from './auth-context.js';

const USER_ID = '01900000-0000-7000-8000-000000000001';
const DEVICE_ID = '01900000-0000-7000-8000-000000000002';
const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';

const claims = {
  sub: USER_ID,
  did: DEVICE_ID,
  scope: 'openid profile',
  jti: 'jti-1',
  iat: 1,
  exp: 2,
};

function activeDevice(
  overrides: Record<string, unknown> = {},
  userOverrides: Record<string, unknown> = {},
) {
  return {
    status: 'active',
    userId: USER_ID,
    user: {
      id: USER_ID,
      email: 'alice@example.com',
      role: 'superadmin',
      status: 'active',
      ...userOverrides,
    },
    ...overrides,
  };
}

function setup(authorization: unknown, device: unknown = activeDevice()) {
  const req = { headers: { authorization } } as unknown as AuthenticatedRequest;
  const context = {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  const accessTokens = { verify: vi.fn().mockResolvedValue(claims) };
  const prisma = { device: { findUnique: vi.fn().mockResolvedValue(device) } };
  const guard = new AccessTokenGuard(accessTokens as never, prisma as never);
  return { guard, req, context, accessTokens, prisma };
}

async function expectUnauthenticated(
  promise: Promise<unknown>,
): Promise<ApiError> {
  const error = (await promise.then(
    () => {
      throw new Error('expected rejection');
    },
    (e: unknown) => e,
  )) as ApiError;
  expect(error).toBeInstanceOf(ApiError);
  expect(error.getStatus()).toBe(401);
  expect(error.code).toBe(ErrorCode.UNAUTHENTICATED);
  return error;
}

describe('AccessTokenGuard', () => {
  it('happy path: verifies the token, checks the device and sets req.auth', async () => {
    const { guard, req, context, accessTokens, prisma } = setup(
      `Bearer ${TOKEN}`,
    );
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accessTokens.verify).toHaveBeenCalledWith(TOKEN);
    expect(prisma.device.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: DEVICE_ID } }),
    );
    expect(req.auth).toEqual({
      userId: USER_ID,
      deviceId: DEVICE_ID,
      email: 'alice@example.com',
      role: 'superadmin',
      scope: 'openid profile',
      tokenId: 'jti-1',
    });
  });

  it.each([
    ['missing header', undefined],
    ['empty header', ''],
    ['wrong scheme', `Basic ${TOKEN}`],
    ['lower-case scheme', `bearer ${TOKEN}`],
    ['no token', 'Bearer '],
    ['not a JWT (2 parts)', 'Bearer abc.def'],
    ['invalid characters', 'Bearer abc.d+f.ghi'],
    ['trailing garbage', `Bearer ${TOKEN} extra`],
    ['array header', [`Bearer ${TOKEN}`]],
  ])('%s -> 401 UNAUTHENTICATED without verifying', async (_label, header) => {
    const { guard, context, accessTokens, prisma } = setup(header);
    await expectUnauthenticated(guard.canActivate(context));
    expect(accessTokens.verify).not.toHaveBeenCalled();
    expect(prisma.device.findUnique).not.toHaveBeenCalled();
  });

  it('propagates the error thrown by verify (e.g. expired token)', async () => {
    const { guard, context, accessTokens, prisma } = setup(`Bearer ${TOKEN}`);
    const expired = new ApiError(
      401,
      ErrorCode.ACCESS_TOKEN_EXPIRED,
      'expired',
    );
    accessTokens.verify.mockRejectedValue(expired);
    await expect(guard.canActivate(context)).rejects.toBe(expired);
    expect(prisma.device.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['device not found', null],
    ["another user's revoked device", activeDevice({ status: 'revoked', userId: '01900000-0000-7000-8000-000000000999' })],
    [
      'device belongs to another user',
      activeDevice({ userId: '01900000-0000-7000-8000-000000000999' }),
    ],
    ['user disabled', activeDevice({}, { status: 'disabled' })],
    ['user pending', activeDevice({}, { status: 'pending' })],
  ])('%s -> 401 and req.auth is not set', async (_label, device) => {
    const { guard, req, context } = setup(`Bearer ${TOKEN}`, device);
    const error = await expectUnauthenticated(guard.canActivate(context));
    expect(error.message).toBe(
      'This session is no longer valid. Sign in again.',
    );
    expect(req.auth).toBeUndefined();
  });

  it('Phase 5: own device revoked -> 401 DEVICE_REVOKED with the wipe signal', async () => {
    const { guard, req, context } = setup(
      `Bearer ${TOKEN}`,
      activeDevice({ status: 'revoked' }),
    );
    const error = (await guard
      .canActivate(context)
      .catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.getStatus()).toBe(401);
    expect(error.code).toBe(ErrorCode.DEVICE_REVOKED);
    expect(error.details).toEqual({ wipe: true });
    expect(req.auth).toBeUndefined();
  });

  it('Phase 5: revoked device of a disabled user -> still DEVICE_REVOKED (wipe)', async () => {
    const { guard, context } = setup(
      `Bearer ${TOKEN}`,
      activeDevice({ status: 'revoked' }, { status: 'disabled' }),
    );
    const error = (await guard
      .canActivate(context)
      .catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe(ErrorCode.DEVICE_REVOKED);
  });

  it('propagates database errors (mapped to 503 by the filter)', async () => {
    const { guard, context, prisma } = setup(`Bearer ${TOKEN}`);
    const dbDown = Object.assign(new Error('down'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P1001',
    });
    prisma.device.findUnique.mockRejectedValue(dbDown);
    await expect(guard.canActivate(context)).rejects.toBe(dbDown);
  });
});
