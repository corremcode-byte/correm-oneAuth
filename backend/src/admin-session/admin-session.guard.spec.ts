import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuthenticatedRequest } from '../common/auth/auth-context.js';
import { ErrorCode } from '../common/errors.js';
import { AdminSessionGuard } from './admin-session.guard.js';

const ORIGIN = 'http://localhost:5710';
const TOKEN = 'T'.repeat(43);

const session = {
  id: 'sess-1',
  userId: 'admin-1',
  email: 'root@correm.com',
  name: 'Root',
  approvedByDeviceId: 'dev-1' as string | null,
  authMethod: 'push',
  createdAt: new Date(),
  idleExpiresAt: new Date(),
  absoluteExpiresAt: new Date(),
  reauthenticatedAt: null,
};

function setup(meta: { peek?: boolean; reauth?: boolean } = {}) {
  const sessions = {
    cookieName: '__Host-oneauth_admin',
    authenticate: vi.fn().mockResolvedValue({ ...session }),
    verifyCsrf: vi.fn((id: string, token: unknown) => token === `csrf-${id}`),
    assertFreshReauth: vi.fn(),
  };
  const reflector = {
    getAllAndOverride: vi.fn((key: string) =>
      key === 'oneauth:admin-peek' ? meta.peek : meta.reauth,
    ),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const guard = new AdminSessionGuard(
    sessions as never,
    reflector as unknown as Reflector,
    audit as never,
    { get: () => [ORIGIN] } as never,
  );
  return { guard, sessions, audit };
}

function context(req: Partial<AuthenticatedRequest>): {
  ctx: ExecutionContext;
  req: AuthenticatedRequest;
} {
  const full = {
    method: 'GET',
    headers: {},
    ip: '203.0.113.7',
    ...req,
  } as AuthenticatedRequest;
  return {
    req: full,
    ctx: {
      switchToHttp: () => ({ getRequest: () => full }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as unknown as ExecutionContext,
  };
}

describe('AdminSessionGuard', () => {
  it('GET with a valid cookie: no CSRF needed; sets req.auth (superadmin, scope admin) and req.adminSession', async () => {
    const { guard, sessions } = setup();
    const { ctx, req } = context({
      headers: { cookie: `__Host-oneauth_admin=${TOKEN}` },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(sessions.authenticate).toHaveBeenCalledWith(
      TOKEN,
      expect.anything(),
      { slide: true },
    );
    expect(req.auth).toEqual({
      userId: 'admin-1',
      deviceId: 'dev-1',
      email: 'root@correm.com',
      role: 'superadmin',
      scope: 'admin',
      tokenId: 'sess-1',
    });
    expect(req.adminSession?.id).toBe('sess-1');
  });

  it('a bearer token alone is not enough (admin access is cookie-only)', async () => {
    const { guard, sessions } = setup();
    sessions.authenticate.mockRejectedValueOnce(new Error('no cookie'));
    const { ctx } = context({ headers: { authorization: 'Bearer a.b.c' } });
    await expect(guard.canActivate(ctx)).rejects.toThrow('no cookie');
    expect(sessions.authenticate).toHaveBeenCalledWith(
      null,
      expect.anything(),
      {
        slide: true,
      },
    );
  });

  it('peek routes do not slide the idle timeout', async () => {
    const { guard, sessions } = setup({ peek: true });
    await guard.canActivate(
      context({ headers: { cookie: `__Host-oneauth_admin=${TOKEN}` } }).ctx,
    );
    expect(sessions.authenticate).toHaveBeenCalledWith(
      TOKEN,
      expect.anything(),
      {
        slide: false,
      },
    );
  });

  it.each([
    ['missing Origin', {}],
    ['foreign Origin', { origin: 'https://evil.example' }],
    ['null Origin', { origin: 'null' }],
  ])(
    'POST with %s -> 403 ORIGIN_NOT_ALLOWED before the session is touched',
    async (_l, headers) => {
      const { guard, sessions, audit } = setup();
      const { ctx } = context({
        method: 'POST',
        headers: {
          ...headers,
          cookie: `__Host-oneauth_admin=${TOKEN}`,
          'x-csrf-token': 'csrf-sess-1',
        },
      });
      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        code: ErrorCode.ORIGIN_NOT_ALLOWED,
      });
      expect(sessions.authenticate).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: AuditEvent.ADMIN_CSRF_REJECTED }),
      );
    },
  );

  it.each([
    ['missing token', undefined],
    ['wrong token', 'csrf-sess-2'],
  ])('POST with %s -> 403 CSRF_INVALID (audited)', async (_l, token) => {
    const { guard, audit } = setup();
    const { ctx } = context({
      method: 'DELETE',
      headers: {
        origin: ORIGIN,
        cookie: `__Host-oneauth_admin=${TOKEN}`,
        ...(token ? { 'x-csrf-token': token } : {}),
      },
    });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: ErrorCode.CSRF_INVALID,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.ADMIN_CSRF_REJECTED,
        metadata: expect.objectContaining({ reason: 'csrf_token' }),
      }),
    );
  });

  it('POST with allowed Origin + CSRF passes; re-auth routes check freshness', async () => {
    const { guard, sessions } = setup({ reauth: true });
    const { ctx } = context({
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: `__Host-oneauth_admin=${TOKEN}`,
        'x-csrf-token': 'csrf-sess-1',
      },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(sessions.assertFreshReauth).toHaveBeenCalled();
  });

  it('recovery-code session: deviceId is empty (stored as NULL in audit)', async () => {
    const { guard, sessions } = setup();
    sessions.authenticate.mockResolvedValueOnce({
      ...session,
      approvedByDeviceId: null,
    });
    const { ctx, req } = context({
      headers: { cookie: `__Host-oneauth_admin=${TOKEN}` },
    });
    await guard.canActivate(ctx);
    expect(req.auth?.deviceId).toBe('');
  });
});
