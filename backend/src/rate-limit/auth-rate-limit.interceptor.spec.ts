import {
  type CallHandler,
  type ExecutionContext,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Redis } from 'ioredis';
import { lastValueFrom, of } from 'rxjs';
import { sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import {
  AUTH_RATE_LIMITS,
  type AuthRateLimitName,
} from './auth-rate-limits.js';
import {
  AuthRateLimit,
  AuthRateLimitInterceptor,
  DEVICE_ID_HEADER,
  rateLimitKeyParts,
} from './auth-rate-limit.interceptor.js';

type Req = Parameters<typeof rateLimitKeyParts>[0];

const DEVICE = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

function req(
  over: {
    ip?: string;
    body?: unknown;
    headers?: Record<string, unknown>;
    auth?: { userId: string; deviceId: string };
  } = {},
): Req {
  return {
    ip: '203.0.113.7',
    body: {},
    headers: {},
    ...over,
  } as unknown as Req;
}

/**
 * Fake Valkey: the custom command is pre-defined (so defineCommand is never
 * needed) and implements a plain fixed-window counter per hits key with no
 * expiry (each test uses a fresh fake). Full window semantics are covered in
 * fixed-window.spec.ts.
 */
function fakeRedis() {
  const counts = new Map<string, number>();
  const oneauthFixedWindow = vi.fn(
    (hitsKey: string, _blockKey: string, windowMs: number, limit: number) => {
      const hits = (counts.get(hitsKey) ?? 0) + 1;
      counts.set(hitsKey, hits);
      return Promise.resolve(
        hits > limit ? [hits, windowMs, 1, windowMs] : [hits, windowMs, 0, 0],
      );
    },
  );
  const redis = { oneauthFixedWindow, defineCommand: vi.fn() };
  return {
    redis: redis as unknown as Redis,
    oneauthFixedWindow,
    defineCommand: redis.defineCommand,
    counts,
  };
}

function contextFor(
  request: Req,
  handler: () => unknown = () => undefined,
  cls: unknown = class {},
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
    }),
    getHandler: () => handler,
    getClass: () => cls,
  } as unknown as ExecutionContext;
}

function setup(name: AuthRateLimitName | undefined) {
  const fake = fakeRedis();
  const reflector = {
    getAllAndOverride: vi.fn(() => name),
  } as unknown as Reflector;
  const interceptor = new AuthRateLimitInterceptor(reflector, fake.redis);
  const next: CallHandler & { handle: ReturnType<typeof vi.fn> } = {
    handle: vi.fn(() => of('handled')),
  };
  const run = async (request: Req) =>
    lastValueFrom(await interceptor.intercept(contextFor(request), next));
  return { ...fake, interceptor, next, run };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('rateLimitKeyParts', () => {
  it('ip: uses the client IP (IPv4 unchanged)', () => {
    expect(rateLimitKeyParts(req(), ['ip'])).toEqual(['ip=203.0.113.7']);
  });

  it('ip: groups IPv6 clients by /64 so rotating the interface id does not bypass limits', () => {
    const a = rateLimitKeyParts(req({ ip: '2001:db8:1:2:aaaa:bbbb:cccc:1' }), [
      'ip',
    ]);
    const b = rateLimitKeyParts(req({ ip: '2001:db8:1:2:1111:2222:3333:4' }), [
      'ip',
    ]);
    const other = rateLimitKeyParts(req({ ip: '2001:db8:1:3::1' }), ['ip']);
    expect(a).toEqual(b);
    expect(a).not.toEqual(other);
  });

  it('ip: missing IP -> rule skipped (null)', () => {
    expect(rateLimitKeyParts(req({ ip: undefined }), ['ip'])).toBeNull();
  });

  it('account: SHA-256 of the normalised email, never the raw email', () => {
    const parts = rateLimitKeyParts(
      req({ body: { email: '  Alice@Example.COM ' } }),
      ['account'],
    );
    expect(parts).toEqual([`account=${sha256('alice@example.com')}`]);
    expect(parts?.join()).not.toMatch(/alice|example/i);
  });

  it('account: same bucket regardless of case / surrounding whitespace', () => {
    expect(
      rateLimitKeyParts(req({ body: { email: 'BOB@x.io' } }), ['account']),
    ).toEqual(
      rateLimitKeyParts(req({ body: { email: 'bob@x.io ' } }), ['account']),
    );
  });

  it('account: missing, blank, non-string email or missing body -> null', () => {
    expect(rateLimitKeyParts(req({ body: {} }), ['account'])).toBeNull();
    expect(
      rateLimitKeyParts(req({ body: { email: '   ' } }), ['account']),
    ).toBeNull();
    expect(
      rateLimitKeyParts(req({ body: { email: ['a@b.c'] } }), ['account']),
    ).toBeNull();
    expect(rateLimitKeyParts(req({ body: undefined }), ['account'])).toBeNull();
  });

  it('device: prefers the access token device, else a valid X-OneAuth-Device-Id header (lower-cased)', () => {
    const auth = { userId: 'u1', deviceId: 'token-device' };
    expect(
      rateLimitKeyParts(
        req({ auth, headers: { [DEVICE_ID_HEADER]: DEVICE } }),
        ['device'],
      ),
    ).toEqual(['device=token-device']);
    expect(
      rateLimitKeyParts(
        req({ headers: { [DEVICE_ID_HEADER]: DEVICE.toUpperCase() } }),
        ['device'],
      ),
    ).toEqual([`device=${DEVICE}`]);
  });

  it('device: malformed / missing / array header -> null', () => {
    expect(
      rateLimitKeyParts(
        req({ headers: { [DEVICE_ID_HEADER]: 'not-a-uuid' } }),
        ['device'],
      ),
    ).toBeNull();
    expect(rateLimitKeyParts(req(), ['device'])).toBeNull();
    expect(
      rateLimitKeyParts(
        req({ headers: { [DEVICE_ID_HEADER]: [DEVICE, DEVICE] } }),
        ['device'],
      ),
    ).toBeNull();
  });

  it('user: from the access token only', () => {
    expect(
      rateLimitKeyParts(req({ auth: { userId: 'u1', deviceId: 'd1' } }), [
        'user',
      ]),
    ).toEqual(['user=u1']);
    expect(rateLimitKeyParts(req(), ['user'])).toBeNull();
  });

  it('composite keys keep rule order; one missing part skips the whole rule', () => {
    expect(
      rateLimitKeyParts(req({ body: { email: 'a@b.c' } }), ['ip', 'account']),
    ).toEqual(['ip=203.0.113.7', `account=${sha256('a@b.c')}`]);
    expect(rateLimitKeyParts(req({ body: {} }), ['ip', 'account'])).toBeNull();
  });
});

describe('AuthRateLimitInterceptor', () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  it('routes without @AuthRateLimit pass straight through without touching Redis', async () => {
    const s = setup(undefined);
    await expect(s.run(req())).resolves.toBe('handled');
    expect(s.oneauthFixedWindow).not.toHaveBeenCalled();
  });

  it('reads the limit name from the handler, then the class', async () => {
    const s = setup('logout');
    const handler = () => undefined;
    const cls = class {};
    await s.interceptor.intercept(contextFor(req(), handler, cls), s.next);
    const reflector = (
      s.interceptor as unknown as {
        reflector: { getAllAndOverride: ReturnType<typeof vi.fn> };
      }
    ).reflector;
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(
      'oneauth:auth-rate-limit',
      [handler, cls],
    );
  });

  it('applies every rule of the named limit with hashed keys (no raw email / IP in Redis keys)', async () => {
    const s = setup('login');
    await s.run(req({ body: { email: 'Alice@Example.com' } }));
    expect(s.oneauthFixedWindow).toHaveBeenCalledTimes(
      AUTH_RATE_LIMITS.login.length,
    );
    const accountHash = sha256('alice@example.com');
    const expectedKey = `auth:login:ip+account:${sha256(`ip=203.0.113.7|account=${accountHash}`)}`;
    expect(s.oneauthFixedWindow).toHaveBeenCalledWith(
      `rl:{${expectedKey}}:h`,
      `rl:{${expectedKey}}:b`,
      60_000,
      5,
      0,
    );
    const keys = s.oneauthFixedWindow.mock.calls
      .map((c) => `${c[0]} ${c[1]}`)
      .join('\n');
    expect(keys).not.toMatch(/alice|example\.com|203\.0\.113\.7/i);
    expect(keys).not.toContain(accountHash);
  });

  it('login: 5 attempts per IP+account pass, the 6th is 429 RATE_LIMITED with Retry-After', async () => {
    const s = setup('login');
    const login = () => req({ body: { email: 'victim@example.com' } });
    for (let i = 0; i < 5; i += 1)
      await expect(s.run(login())).resolves.toBe('handled');
    const err = await rejection(s.run(login()));
    expect(err.getStatus()).toBe(429);
    expect(err.code).toBe(ErrorCode.RATE_LIMITED);
    expect(err.retryAfterSeconds).toBe(60);
    expect(s.next.handle).toHaveBeenCalledTimes(5);
  });

  it('login: email case changes do not create a fresh bucket', async () => {
    const s = setup('login');
    const emails = ['a@x.io', 'A@x.io', 'a@X.IO', ' a@x.io', 'A@X.io'];
    for (const email of emails) await s.run(req({ body: { email } }));
    await expect(
      rejection(s.run(req({ body: { email: 'a@x.IO' } }))),
    ).resolves.toMatchObject({ code: ErrorCode.RATE_LIMITED });
  });

  it('login: another account from the same IP still has its own IP+account budget', async () => {
    const s = setup('login');
    for (let i = 0; i < 6; i += 1)
      await s.run(req({ body: { email: 'a@x.io' } })).catch(() => undefined);
    await expect(s.run(req({ body: { email: 'b@x.io' } }))).resolves.toBe(
      'handled',
    );
  });

  it('rules whose key parts are missing are skipped (login without email -> only the IP rule)', async () => {
    const s = setup('login');
    await s.run(req({ body: {} }));
    expect(s.oneauthFixedWindow).toHaveBeenCalledTimes(1);
    expect(String(s.oneauthFixedWindow.mock.calls[0]?.[0])).toContain(
      'auth:login:ip:',
    );
  });

  it('when no rule applies (no IP, no auth) the request passes and Redis is not called', async () => {
    const s = setup('me');
    await expect(s.run(req({ ip: undefined }))).resolves.toBe('handled');
    expect(s.oneauthFixedWindow).not.toHaveBeenCalled();
  });

  it('user-keyed limit (passwordChange 5 / 300 s)', async () => {
    const s = setup('passwordChange');
    const authed = () => req({ auth: { userId: 'u1', deviceId: 'd1' } });
    for (let i = 0; i < 5; i += 1) await s.run(authed());
    const err = await rejection(s.run(authed()));
    expect(err.retryAfterSeconds).toBe(300);
    await expect(
      s.run(req({ auth: { userId: 'u2', deviceId: 'd2' } })),
    ).resolves.toBe('handled');
  });

  it('device-keyed limit uses the header when no access token (refresh)', async () => {
    const s = setup('refresh');
    await s.run(req({ headers: { [DEVICE_ID_HEADER]: DEVICE } }));
    const keys = s.oneauthFixedWindow.mock.calls.map((c) => String(c[0]));
    expect(keys.some((k) => k.includes('auth:refresh:device:'))).toBe(true);
    expect(keys.join()).not.toContain(DEVICE);
  });

  it('uses the largest remaining block of all exceeded rules for Retry-After (rounded up, min 1 s)', async () => {
    const s = setup('login');
    s.oneauthFixedWindow
      .mockResolvedValueOnce([31, 60_000, 1, 1_200])
      .mockResolvedValueOnce([6, 60_000, 1, 45_500])
      .mockResolvedValueOnce([2, 60_000, 0, 0]);
    const err = await rejection(s.run(req({ body: { email: 'a@b.c' } })));
    expect(err.retryAfterSeconds).toBe(46);
    expect(s.oneauthFixedWindow).toHaveBeenCalledTimes(3);
  });

  it('a tiny remaining block still yields Retry-After >= 1', async () => {
    const s = setup('logout');
    s.oneauthFixedWindow.mockResolvedValueOnce([31, 10, 1, 10]);
    await expect(rejection(s.run(req()))).resolves.toMatchObject({
      retryAfterSeconds: 1,
    });
  });

  it('FAILS CLOSED: Redis down -> 503 SERVICE_UNAVAILABLE, handler not called, no secret in the log', async () => {
    const s = setup('login');
    s.oneauthFixedWindow.mockRejectedValue(
      Object.assign(new Error('connect redis://:pw-secret@h'), {
        name: 'ConnectionError',
      }),
    );
    const err = await rejection(s.run(req({ body: { email: 'a@b.c' } })));
    expect(err.getStatus()).toBe(503);
    expect(err.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(s.next.handle).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0]?.[0]);
    expect(logged).toContain('ConnectionError');
    expect(logged).not.toContain('pw-secret');
    expect(logged).not.toContain('a@b.c');
  });

  it('a duplicate burst is counted per request (no double-counting, no free retries)', async () => {
    const s = setup('deviceRegister');
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => s.run(req())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
  });
});

describe('@AuthRateLimit decorator', () => {
  it('stores the limit name and registers the interceptor on a handler', () => {
    class Controller {
      login(): string {
        return 'x';
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(
      Controller.prototype,
      'login',
    ) as PropertyDescriptor;
    AuthRateLimit('login')(Controller.prototype, 'login', descriptor);
    const reflector = new Reflector();
    const handler = descriptor.value as () => string;
    expect(
      reflector.getAllAndOverride('oneauth:auth-rate-limit', [
        handler,
        Controller,
      ]),
    ).toBe('login');
    expect(reflector.get<unknown[]>('__interceptors__', handler)).toContain(
      AuthRateLimitInterceptor,
    );
  });

  it('works as a class decorator and the interceptor picks the name up via the real Reflector', async () => {
    class AdminController {
      list(): string {
        return 'x';
      }
    }
    AuthRateLimit('admin')(AdminController);
    const fake = fakeRedis();
    const interceptor = new AuthRateLimitInterceptor(
      new Reflector(),
      fake.redis,
    );
    const next = { handle: vi.fn(() => of('ok')) };
    const ctx = contextFor(
      req({ auth: { userId: 'admin-1', deviceId: 'd' } }),
      AdminController.prototype.list.bind(null),
      AdminController,
    );
    await expect(
      lastValueFrom(await interceptor.intercept(ctx, next)),
    ).resolves.toBe('ok');
    expect(String(fake.oneauthFixedWindow.mock.calls[0]?.[0])).toContain(
      'auth:admin:user:',
    );
  });
});
