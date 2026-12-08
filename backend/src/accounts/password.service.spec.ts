import { HttpStatus, Logger } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { LockoutService } from './lockout.service.js';
import { PasswordService, actionLink } from './password.service.js';

const ctx: RequestContext = {
  ip: '203.0.113.7',
  requestId: 'req-1',
  userAgent: 'vitest',
};
const auth: AuthContext = {
  userId: 'user-1',
  deviceId: 'device-1',
  email: 'alice@example.com',
  role: 'user',
  scope: '',
  tokenId: 'jti',
};
const TOKEN = 'T'.repeat(43);

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'alice@example.com',
    name: 'Alice',
    passwordHash: '$argon2id$stored',
    status: 'active',
    failedLoginCount: 0,
    lockedUntil: null as Date | null,
    ...overrides,
  };
}

function policyError(): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    ErrorCode.PASSWORD_POLICY_VIOLATION,
    'The password does not meet the password policy.',
    ['too_short'],
  );
}

function makeService(configOverrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    APP_LINK_BASE_URL: 'https://app.example.com/',
    PUBLIC_BASE_URL: 'https://api.example.com',
    PASSWORD_RESET_TTL_MINUTES: 30,
    ...configOverrides,
  };
  const tx = {
    user: {
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  const hasher = { verify: vi.fn().mockResolvedValue(true) };
  const credentials = {
    hashNewPassword: vi.fn().mockResolvedValue('$argon2id$new'),
  };
  const actionTokens = {
    issue: vi.fn().mockResolvedValue(TOKEN),
    findValid: vi.fn().mockResolvedValue(null),
    consume: vi.fn().mockResolvedValue(true),
  };
  const refreshTokens = { revokeForUser: vi.fn().mockResolvedValue(2) };
  const lockout = {
    assertAccountAllowed: vi.fn((u: { lockedUntil: Date | null }) =>
      LockoutService.prototype.assertAccountAllowed.call(null, u),
    ),
    recordAccountFailure: vi.fn().mockResolvedValue(undefined),
  };
  const notifications = { sendEmail: vi.fn().mockResolvedValue(undefined) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const config = { get: (k: string) => values[k] };
  const service = new PasswordService(
    prisma as never,
    hasher as never,
    credentials as never,
    actionTokens as never,
    refreshTokens as never,
    lockout as never,
    notifications as never,
    audit as never,
    config as never,
  );
  return {
    service,
    prisma,
    tx,
    hasher,
    credentials,
    actionTokens,
    refreshTokens,
    lockout,
    notifications,
    audit,
  };
}

async function caught(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject');
}

function expectTokenInvalid(error: ApiError): void {
  expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
  expect(error.code).toBe(ErrorCode.TOKEN_INVALID);
}

describe('actionLink', () => {
  it('puts the token in the URL fragment, not the query string', () => {
    const link = actionLink(
      'https://app.example.com',
      '/reset-password',
      'abc',
    );
    expect(link).toBe('https://app.example.com/reset-password#token=abc');
    const url = new URL(link);
    expect(url.search).toBe('');
    expect(url.searchParams.has('token')).toBe(false);
    expect(url.hash).toBe('#token=abc');
  });

  it('strips trailing slashes from the base and URL-encodes the token', () => {
    expect(actionLink('https://app.example.com///', '/invite', 'a+b/c=')).toBe(
      'https://app.example.com/invite#token=a%2Bb%2Fc%3D',
    );
  });
});

describe('PasswordService', () => {
  describe('change', () => {
    const input = {
      currentPassword: 'old password',
      newPassword: 'brand new password',
    };

    it('success: new hash, counters reset, OTHER devices signed out, audited', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(user({ failedLoginCount: 2 }));
      await s.service.change(auth, input, ctx);
      expect(s.hasher.verify).toHaveBeenCalledWith(
        '$argon2id$stored',
        'old password',
      );
      expect(s.credentials.hashNewPassword).toHaveBeenCalledWith(
        'brand new password',
        { email: 'alice@example.com', name: 'Alice' },
      );
      expect(s.tx.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          passwordHash: '$argon2id$new',
          passwordChangedAt: expect.any(Date),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      expect(s.refreshTokens.revokeForUser).toHaveBeenCalledWith(
        'user-1',
        'password_changed',
        'device-1',
        s.tx,
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.PASSWORD_CHANGED,
          deviceId: 'device-1',
          metadata: { revokedOtherSessions: 2 },
        }),
      );
    });

    it('wrong current password -> INVALID_CREDENTIALS, failure counted, nothing changed', async () => {
      const s = makeService();
      const u = user();
      s.prisma.user.findUnique.mockResolvedValue(u);
      s.hasher.verify.mockResolvedValue(false);
      const error = await caught(s.service.change(auth, input, ctx));
      expect(error.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      expect(error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
      expect(s.lockout.recordAccountFailure).toHaveBeenCalledWith(u, ctx);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.PASSWORD_CHANGE_FAILED,
          result: 'failure',
          metadata: { reason: 'wrong_current_password' },
        }),
      );
      expect(s.credentials.hashNewPassword).not.toHaveBeenCalled();
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('locked account -> 429 before verifying', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(
        user({ lockedUntil: new Date(Date.now() + 60_000) }),
      );
      expect((await caught(s.service.change(auth, input, ctx))).code).toBe(
        ErrorCode.TOO_MANY_ATTEMPTS,
      );
      expect(s.hasher.verify).not.toHaveBeenCalled();
    });

    it('user gone / no password -> 401 UNAUTHENTICATED', async () => {
      const s = makeService();
      expect((await caught(s.service.change(auth, input, ctx))).code).toBe(
        ErrorCode.UNAUTHENTICATED,
      );
      s.prisma.user.findUnique.mockResolvedValue(user({ passwordHash: null }));
      expect((await caught(s.service.change(auth, input, ctx))).code).toBe(
        ErrorCode.UNAUTHENTICATED,
      );
    });

    it('new password violates the policy -> PASSWORD_POLICY_VIOLATION, nothing written', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(user());
      s.credentials.hashNewPassword.mockRejectedValue(policyError());
      expect((await caught(s.service.change(auth, input, ctx))).code).toBe(
        ErrorCode.PASSWORD_POLICY_VIOLATION,
      );
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
      expect(s.refreshTokens.revokeForUser).not.toHaveBeenCalled();
    });
  });

  describe('requestReset', () => {
    it('active user: same immediate answer; reset link (token in fragment) emailed in the background', async () => {
      const s = makeService();
      s.prisma.user.findUnique.mockResolvedValue(user());
      expect(s.service.requestReset('alice@example.com', ctx)).toEqual({
        status: 'accepted',
      });
      await vi.waitFor(() => expect(s.audit.record).toHaveBeenCalled());
      expect(s.actionTokens.issue).toHaveBeenCalledWith(
        'password_reset',
        'user-1',
        30 * 60_000,
      );
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'alice@example.com',
        'password_reset',
        {
          resetUrl: `https://app.example.com/reset-password#token=${TOKEN}`,
          expiresInMinutes: 30,
        },
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.PASSWORD_RESET_REQUESTED,
          result: 'success',
        }),
      );
    });

    it('falls back to PUBLIC_BASE_URL when APP_LINK_BASE_URL is not set', async () => {
      const s = makeService({ APP_LINK_BASE_URL: undefined });
      s.prisma.user.findUnique.mockResolvedValue(user());
      s.service.requestReset('alice@example.com', ctx);
      await vi.waitFor(() =>
        expect(s.notifications.sendEmail).toHaveBeenCalled(),
      );
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'alice@example.com',
        'password_reset',
        expect.objectContaining({
          resetUrl: `https://api.example.com/reset-password#token=${TOKEN}`,
        }),
      );
    });

    it('falls back to PUBLIC_BASE_URL when APP_LINK_BASE_URL is empty (`APP_LINK_BASE_URL=` in .env)', async () => {
      const s = makeService({ APP_LINK_BASE_URL: '' });
      s.prisma.user.findUnique.mockResolvedValue(user());
      s.service.requestReset('alice@example.com', ctx);
      await vi.waitFor(() =>
        expect(s.notifications.sendEmail).toHaveBeenCalled(),
      );
      expect(s.notifications.sendEmail).toHaveBeenCalledWith(
        'alice@example.com',
        'password_reset',
        expect.objectContaining({
          resetUrl: `https://api.example.com/reset-password#token=${TOKEN}`,
        }),
      );
    });

    it('unknown email: same answer, nothing issued or sent (no enumeration)', async () => {
      const s = makeService();
      expect(s.service.requestReset('ghost@example.com', ctx)).toEqual({
        status: 'accepted',
      });
      await vi.waitFor(() => expect(s.audit.record).toHaveBeenCalled());
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          result: 'failure',
          metadata: { reason: 'unknown_email' },
        }),
      );
      expect(s.actionTokens.issue).not.toHaveBeenCalled();
      expect(s.notifications.sendEmail).not.toHaveBeenCalled();
    });

    it.each(['disabled', 'invited', 'locked'])(
      '%s user: same answer, nothing sent',
      async (status) => {
        const s = makeService();
        s.prisma.user.findUnique.mockResolvedValue(user({ status }));
        expect(s.service.requestReset('alice@example.com', ctx)).toEqual({
          status: 'accepted',
        });
        await vi.waitFor(() => expect(s.audit.record).toHaveBeenCalled());
        expect(s.audit.record).toHaveBeenCalledWith(
          expect.objectContaining({ metadata: { reason: `user_${status}` } }),
        );
        expect(s.notifications.sendEmail).not.toHaveBeenCalled();
      },
    );

    it('background failure is logged without details and never reaches the caller', async () => {
      const s = makeService();
      const logSpy = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      s.prisma.user.findUnique.mockRejectedValue(
        new TypeError('db down for alice@example.com'),
      );
      expect(s.service.requestReset('alice@example.com', ctx)).toEqual({
        status: 'accepted',
      });
      await vi.waitFor(() => expect(logSpy).toHaveBeenCalled());
      expect(logSpy).toHaveBeenCalledWith(
        'Password reset request failed: TypeError',
      );
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain(
        'alice@example.com',
      );
    });
  });

  describe('reset', () => {
    const input = { token: TOKEN, newPassword: 'brand new password' };

    it('invalid / expired / used token -> TOKEN_INVALID, nothing hashed', async () => {
      const s = makeService();
      expectTokenInvalid(await caught(s.service.reset(input, ctx)));
      expect(s.actionTokens.findValid).toHaveBeenCalledWith(
        'password_reset',
        TOKEN,
      );
      expect(s.credentials.hashNewPassword).not.toHaveBeenCalled();
    });

    it('user no longer active -> TOKEN_INVALID', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-1',
        user: user({ status: 'disabled' }),
      });
      expectTokenInvalid(await caught(s.service.reset(input, ctx)));
      expect(s.actionTokens.consume).not.toHaveBeenCalled();
    });

    it('weak password -> policy error BEFORE the token is consumed (token stays usable)', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({ id: 'tok-1', user: user() });
      s.credentials.hashNewPassword.mockRejectedValue(policyError());
      expect((await caught(s.service.reset(input, ctx))).code).toBe(
        ErrorCode.PASSWORD_POLICY_VIOLATION,
      );
      expect(s.actionTokens.consume).not.toHaveBeenCalled();
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('success: consumes the token, sets the password, unlocks and revokes ALL sessions', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({ id: 'tok-1', user: user() });
      s.refreshTokens.revokeForUser.mockResolvedValue(4);
      expect(await s.service.reset(input, ctx)).toEqual({
        status: 'password_reset',
      });
      expect(s.actionTokens.consume).toHaveBeenCalledWith('tok-1', s.tx);
      expect(s.tx.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          passwordHash: '$argon2id$new',
          passwordChangedAt: expect.any(Date),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      expect(s.refreshTokens.revokeForUser).toHaveBeenCalledWith(
        'user-1',
        'password_reset',
        undefined,
        s.tx,
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.PASSWORD_RESET,
          metadata: { revokedSessions: 4 },
        }),
      );
    });

    it('token consumed concurrently (double submit) -> TOKEN_INVALID, password not changed', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({ id: 'tok-1', user: user() });
      s.actionTokens.consume
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      await s.service.reset(input, ctx);
      expectTokenInvalid(await caught(s.service.reset(input, ctx)));
      expect(s.tx.user.update).toHaveBeenCalledTimes(1);
      expect(s.refreshTokens.revokeForUser).toHaveBeenCalledTimes(1);
    });
  });

  describe('acceptInvite', () => {
    const input = {
      token: TOKEN,
      password: 'brand new password',
      name: 'Bob B.',
    };
    const invited = () =>
      user({
        id: 'user-2',
        email: 'bob@example.com',
        name: 'Bob',
        status: 'invited',
        passwordHash: null,
      });

    it('success: sets the password, activates the user, consumes the token', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-9',
        user: invited(),
      });
      expect(await s.service.acceptInvite(input, ctx)).toEqual({
        status: 'active',
      });
      expect(s.actionTokens.findValid).toHaveBeenCalledWith('invite', TOKEN);
      expect(s.credentials.hashNewPassword).toHaveBeenCalledWith(
        'brand new password',
        { email: 'bob@example.com', name: 'Bob B.' },
      );
      expect(s.actionTokens.consume).toHaveBeenCalledWith('tok-9', s.tx);
      expect(s.tx.user.updateMany).toHaveBeenCalledWith({
        where: { id: 'user-2', status: 'invited' },
        data: expect.objectContaining({
          passwordHash: '$argon2id$new',
          name: 'Bob B.',
          status: 'active',
          emailVerifiedAt: expect.any(Date),
        }),
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.INVITE_ACCEPTED,
          targetId: 'user-2',
        }),
      );
    });

    it('name omitted -> keeps the invited name', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-9',
        user: invited(),
      });
      await s.service.acceptInvite(
        { token: TOKEN, password: 'brand new password' },
        ctx,
      );
      expect(s.tx.user.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'Bob' }),
        }),
      );
    });

    it('invalid token or user not invited any more -> TOKEN_INVALID', async () => {
      const s = makeService();
      expectTokenInvalid(await caught(s.service.acceptInvite(input, ctx)));
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-9',
        user: user({ status: 'active' }),
      });
      expectTokenInvalid(await caught(s.service.acceptInvite(input, ctx)));
      expect(s.credentials.hashNewPassword).not.toHaveBeenCalled();
    });

    it('weak password -> policy error, token not consumed', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-9',
        user: invited(),
      });
      s.credentials.hashNewPassword.mockRejectedValue(policyError());
      expect((await caught(s.service.acceptInvite(input, ctx))).code).toBe(
        ErrorCode.PASSWORD_POLICY_VIOLATION,
      );
      expect(s.actionTokens.consume).not.toHaveBeenCalled();
    });

    it('token already consumed (double submit) -> TOKEN_INVALID, user untouched', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-9',
        user: invited(),
      });
      s.actionTokens.consume.mockResolvedValue(false);
      expectTokenInvalid(await caught(s.service.acceptInvite(input, ctx)));
      expect(s.tx.user.updateMany).not.toHaveBeenCalled();
      expect(s.audit.record).not.toHaveBeenCalled();
    });

    it('user status changed meanwhile (e.g. disabled) -> TOKEN_INVALID', async () => {
      const s = makeService();
      s.actionTokens.findValid.mockResolvedValue({
        id: 'tok-9',
        user: invited(),
      });
      s.tx.user.updateMany.mockResolvedValue({ count: 0 });
      expectTokenInvalid(await caught(s.service.acceptInvite(input, ctx)));
      expect(s.audit.record).not.toHaveBeenCalled();
    });
  });
});
