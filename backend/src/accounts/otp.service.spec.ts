import { HttpStatus } from '@nestjs/common';
import { deriveKey, hmacSha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { OtpService } from './otp.service.js';

/**
 * Minimal in-memory Valkey: just the commands OtpService uses. The
 * `oneauthOtpVerify` custom command (registered through defineCommand) mirrors
 * VERIFY_LUA: compare hash, consume on success, count failures, destroy after
 * maxAttempts.
 */
class FakeRedis {
  readonly hashes = new Map<string, Map<string, string>>();
  readonly strings = new Map<string, string>();
  readonly expiries = new Map<string, number>();
  readonly defined: string[] = [];
  oneauthOtpVerify?: (
    key: string,
    hash: string,
    maxAttempts: number,
  ) => Promise<(number | string)[]>;

  defineCommand = vi.fn(
    (name: string, _def: { numberOfKeys: number; lua: string }) => {
      this.defined.push(name);
      if (name === 'oneauthOtpVerify') {
        this.oneauthOtpVerify = (key, hash, maxAttempts) =>
          Promise.resolve(this.verifyScript(key, hash, maxAttempts));
      }
    },
  );

  private purge(key: string): void {
    const exp = this.expiries.get(key);
    if (exp !== undefined && exp <= Date.now()) this.del(key);
  }

  private del(key: string): void {
    this.hashes.delete(key);
    this.strings.delete(key);
    this.expiries.delete(key);
  }

  private verifyScript(
    key: string,
    hash: string,
    maxAttempts: number,
  ): (number | string)[] {
    this.purge(key);
    const h = this.hashes.get(key);
    const stored = h?.get('codeHash');
    if (!h || !stored) return [0];
    if (stored === hash) {
      const r = [h.get('purpose'), h.get('email'), h.get('payload')];
      this.del(key);
      return [1, ...(r as string[])];
    }
    const attempts = Number(h.get('attempts') ?? '0') + 1;
    h.set('attempts', String(attempts));
    if (attempts >= maxAttempts) this.del(key);
    return [2];
  }

  hsetSync(key: string, values: Record<string, string>): void {
    this.purge(key);
    const h = this.hashes.get(key) ?? new Map<string, string>();
    for (const [k, v] of Object.entries(values)) h.set(k, v);
    this.hashes.set(key, h);
  }

  expireSync(key: string, seconds: number): void {
    this.expiries.set(key, Date.now() + seconds * 1000);
  }

  hmget(key: string, ...fields: string[]): Promise<(string | null)[]> {
    this.purge(key);
    const h = this.hashes.get(key);
    return Promise.resolve(fields.map((f) => h?.get(f) ?? null));
  }

  ttl(key: string): Promise<number> {
    this.purge(key);
    if (!this.hashes.has(key) && !this.strings.has(key))
      return Promise.resolve(-2);
    const exp = this.expiries.get(key);
    if (exp === undefined) return Promise.resolve(-1);
    return Promise.resolve(Math.ceil((exp - Date.now()) / 1000));
  }

  multi() {
    const ops: (() => unknown)[] = [];
    const chain = {
      hset: (key: string, values: Record<string, string>) => {
        ops.push(() => this.hsetSync(key, values));
        return chain;
      },
      hincrby: (key: string, field: string, by: number) => {
        ops.push(() => {
          const h = this.hashes.get(key) ?? new Map<string, string>();
          h.set(field, String(Number(h.get(field) ?? '0') + by));
          this.hashes.set(key, h);
        });
        return chain;
      },
      expire: (key: string, seconds: number) => {
        ops.push(() => this.expireSync(key, seconds));
        return chain;
      },
      set: (key: string, value: string, mode: 'EX', seconds: number) => {
        ops.push(() => {
          expect(mode).toBe('EX');
          this.strings.set(key, value);
          this.expireSync(key, seconds);
        });
        return chain;
      },
      exec: () => Promise.resolve(ops.map((op) => [null, op()])),
    };
    return chain;
  }

  /** Every value currently stored (to prove the plain code never is). */
  allStoredValues(): string[] {
    const out: string[] = [...this.strings.values()];
    for (const h of this.hashes.values()) out.push(...h.values());
    return out;
  }
}

const PEPPER = Buffer.alloc(32, 7).toString('base64');
const CONFIG: Record<string, unknown> = {
  PASSWORD_PEPPER: PEPPER,
  OTP_TTL_SECONDS: 300,
  OTP_MAX_ATTEMPTS: 5,
  OTP_RESEND_COOLDOWN_SECONDS: 60,
  OTP_MAX_RESENDS: 3,
};

function makeService(overrides: Record<string, unknown> = {}) {
  const values = { ...CONFIG, ...overrides };
  const redis = new FakeRedis();
  const config = { get: (k: string) => values[k] };
  const service = new OtpService(redis as never, config as never);
  return { service, redis };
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

function wrongCode(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

const T0 = new Date('2026-12-07T10:00:00.000Z');

describe('OtpService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function advance(seconds: number): void {
    vi.setSystemTime(new Date(Date.now() + seconds * 1000));
  }

  describe('generateCode', () => {
    it('always returns 6 digits (zero padded)', () => {
      for (let i = 0; i < 200; i += 1)
        expect(OtpService.generateCode()).toMatch(/^\d{6}$/);
    });
  });

  describe('constructor', () => {
    it('registers the verify Lua command once per client', () => {
      const { redis } = makeService();
      expect(redis.defineCommand).toHaveBeenCalledTimes(1);
      expect(redis.defineCommand).toHaveBeenCalledWith(
        'oneauthOtpVerify',
        expect.objectContaining({ numberOfKeys: 1 }),
      );
      // A second service on the same (already prepared) client does not redefine it.
      new OtpService(
        redis as never,
        { get: (k: string) => CONFIG[k] } as never,
      );
      expect(redis.defineCommand).toHaveBeenCalledTimes(1);
    });

    it('exposes the configured TTL', () => {
      expect(makeService().service.ttlSeconds).toBe(300);
    });
  });

  describe('create', () => {
    it('returns a 22-char otpId, a 6-digit code and the TTL', async () => {
      const { service } = makeService();
      const created = await service.create('login', 'alice@example.com', {
        userId: 'u1',
      });
      expect(created.otpId).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(created.code).toMatch(/^\d{6}$/);
      expect(created.expiresIn).toBe(300);
    });

    it('stores only an HMAC of the code (never the code itself) with a TTL', async () => {
      const { service, redis } = makeService();
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
        { userId: 'u1' },
      );
      const stored = redis.hashes.get(`otp:${otpId}`);
      expect(stored).toBeDefined();
      const expectedHash = hmacSha256(
        deriveKey(Buffer.from(PEPPER, 'base64'), 'oneauth:email-otp:v1'),
        `${otpId}:${code}`,
      );
      expect(stored?.get('codeHash')).toBe(expectedHash);
      expect(stored?.get('attempts')).toBe('0');
      expect(stored?.get('purpose')).toBe('login');
      expect(JSON.parse(stored?.get('payload') ?? '')).toEqual({
        userId: 'u1',
      });
      for (const value of redis.allStoredValues())
        expect(value).not.toContain(code);
      expect(await redis.ttl(`otp:${otpId}`)).toBe(300);
      expect(await redis.ttl(`otp:${otpId}:cooldown`)).toBe(60);
    });

    it('decoy (noop) OTP has no code but looks like a real one', async () => {
      const { service, redis } = makeService();
      const created = await service.create('noop', 'exists@example.com');
      expect(created.code).toBeNull();
      expect(created.otpId).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(created.expiresIn).toBe(300);
      expect(redis.hashes.get(`otp:${created.otpId}`)?.get('codeHash')).toMatch(
        /^[A-Za-z0-9_-]{43}$/,
      );
    });

    it('two OTPs get different ids', async () => {
      const { service } = makeService();
      const a = await service.create('login', 'a@example.com');
      const b = await service.create('login', 'a@example.com');
      expect(a.otpId).not.toBe(b.otpId);
    });

    it('Redis failure -> 503 SERVICE_UNAVAILABLE', async () => {
      const { service, redis } = makeService();
      vi.spyOn(redis, 'multi').mockImplementation(() => {
        throw new Error('connection lost');
      });
      const error = await caught(service.create('login', 'alice@example.com'));
      expect(error.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect(error.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    });
  });

  describe('verify', () => {
    it('correct code -> purpose, email and payload', async () => {
      const { service } = makeService();
      const { otpId, code } = await service.create(
        'register',
        'new@example.com',
        { name: 'New', passwordHash: 'h' },
      );
      expect(await service.verify(otpId, code as string)).toEqual({
        purpose: 'register',
        email: 'new@example.com',
        payload: { name: 'New', passwordHash: 'h' },
      });
    });

    it('is single use: the second verify with the same code fails (duplicate submit)', async () => {
      const { service } = makeService();
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
        { userId: 'u1' },
      );
      expect(await service.verify(otpId, code as string)).not.toBeNull();
      expect(await service.verify(otpId, code as string)).toBeNull();
    });

    it('wrong code increments the attempt counter and returns null', async () => {
      const { service, redis } = makeService();
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
      );
      expect(await service.verify(otpId, wrongCode(code as string))).toBeNull();
      expect(redis.hashes.get(`otp:${otpId}`)?.get('attempts')).toBe('1');
      expect(await service.verify(otpId, wrongCode(code as string))).toBeNull();
      expect(redis.hashes.get(`otp:${otpId}`)?.get('attempts')).toBe('2');
    });

    it('right code still works after maxAttempts - 1 failures', async () => {
      const { service } = makeService();
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
      );
      for (let i = 0; i < 4; i += 1)
        expect(
          await service.verify(otpId, wrongCode(code as string)),
        ).toBeNull();
      expect(await service.verify(otpId, code as string)).not.toBeNull();
    });

    it('after OTP_MAX_ATTEMPTS wrong codes the OTP is dead, even with the right code', async () => {
      const { service, redis } = makeService();
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
      );
      for (let i = 0; i < 5; i += 1)
        await service.verify(otpId, wrongCode(code as string));
      expect(redis.hashes.has(`otp:${otpId}`)).toBe(false);
      expect(await service.verify(otpId, code as string)).toBeNull();
    });

    it('expired OTP -> null', async () => {
      const { service } = makeService();
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
      );
      advance(301);
      expect(await service.verify(otpId, code as string)).toBeNull();
    });

    it('unknown otpId -> null', async () => {
      const { service } = makeService();
      expect(await service.verify('A'.repeat(22), '123456')).toBeNull();
    });

    it('decoy (noop) OTP can never be verified, even with a matching hash', async () => {
      const { service, redis } = makeService();
      const { otpId } = await service.create('noop', 'exists@example.com');
      // Force the stored hash to match '123456' to prove the purpose check alone rejects it.
      const hash = hmacSha256(
        deriveKey(Buffer.from(PEPPER, 'base64'), 'oneauth:email-otp:v1'),
        `${otpId}:123456`,
      );
      redis.hashes.get(`otp:${otpId}`)?.set('codeHash', hash);
      expect(await service.verify(otpId, '123456')).toBeNull();
    });

    it.each([
      ['short otpId', 'abc', '123456'],
      ['otpId with illegal chars', `${'A'.repeat(21)}*`, '123456'],
      ['5-digit code', 'A'.repeat(22), '12345'],
      ['non-numeric code', 'A'.repeat(22), '12a456'],
      ['code with spaces', 'A'.repeat(22), ' 123456'],
      ['SQL-ish code', 'A'.repeat(22), "1' OR 1=1"],
    ])(
      'malformed input (%s) -> null without touching Redis',
      async (_label, otpId, code) => {
        const { service, redis } = makeService();
        const spy = vi.spyOn(redis, 'oneauthOtpVerify' as never);
        expect(await service.verify(otpId, code)).toBeNull();
        expect(spy).not.toHaveBeenCalled();
      },
    );

    it('a code for one otpId does not verify another otpId', async () => {
      const { service } = makeService();
      const a = await service.create('login', 'a@example.com');
      const b = await service.create('login', 'b@example.com');
      if (a.code !== b.code)
        expect(await service.verify(b.otpId, a.code as string)).toBeNull();
      expect(await service.verify(a.otpId, a.code as string)).not.toBeNull();
    });

    it('Redis failure -> 503 SERVICE_UNAVAILABLE (never silently passes)', async () => {
      const { service, redis } = makeService();
      redis.oneauthOtpVerify = () => Promise.reject(new Error('READONLY'));
      const error = await caught(service.verify('A'.repeat(22), '123456'));
      expect(error.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect(error.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    });
  });

  describe('resend', () => {
    it('within the cooldown -> 429 OTP_RESEND_TOO_SOON with Retry-After', async () => {
      const { service } = makeService();
      const { otpId } = await service.create('login', 'alice@example.com');
      advance(20);
      const error = await caught(service.resend(otpId));
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.code).toBe(ErrorCode.OTP_RESEND_TOO_SOON);
      expect(error.retryAfterSeconds).toBe(40);
    });

    it('after the cooldown -> new code; the old code stops working', async () => {
      const { service } = makeService();
      vi.spyOn(OtpService, 'generateCode')
        .mockReturnValueOnce('111111')
        .mockReturnValueOnce('222222');
      const { otpId, code } = await service.create(
        'login',
        'alice@example.com',
        { userId: 'u1' },
      );
      expect(code).toBe('111111');
      advance(61);
      const result = await service.resend(otpId);
      expect(result).toEqual({
        status: 'resent',
        email: 'alice@example.com',
        code: '222222',
        purpose: 'login',
      });
      expect(await service.verify(otpId, '111111')).toBeNull();
      expect(await service.verify(otpId, '222222')).toEqual({
        purpose: 'login',
        email: 'alice@example.com',
        payload: { userId: 'u1' },
      });
    });

    it('starts a new cooldown and refreshes the TTL', async () => {
      const { service, redis } = makeService();
      const { otpId } = await service.create('login', 'alice@example.com');
      advance(100);
      await service.resend(otpId);
      expect(await redis.ttl(`otp:${otpId}`)).toBe(300);
      expect((await caught(service.resend(otpId))).code).toBe(
        ErrorCode.OTP_RESEND_TOO_SOON,
      );
    });

    it('keeps the attempt counter (resend cannot reset brute-force attempts)', async () => {
      const { service } = makeService();
      vi.spyOn(OtpService, 'generateCode')
        .mockReturnValueOnce('111111')
        .mockReturnValueOnce('222222');
      const { otpId } = await service.create('login', 'alice@example.com');
      for (let i = 0; i < 4; i += 1) await service.verify(otpId, '999999');
      advance(61);
      await service.resend(otpId);
      expect(await service.verify(otpId, '999999')).toBeNull(); // 5th failure -> destroyed
      expect(await service.verify(otpId, '222222')).toBeNull();
    });

    it('more than OTP_MAX_RESENDS -> 429 TOO_MANY_ATTEMPTS', async () => {
      const { service } = makeService();
      const { otpId } = await service.create('login', 'alice@example.com');
      for (let i = 0; i < 3; i += 1) {
        advance(61);
        expect((await service.resend(otpId)).status).toBe('resent');
      }
      advance(61);
      const error = await caught(service.resend(otpId));
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.code).toBe(ErrorCode.TOO_MANY_ATTEMPTS);
      expect(error.retryAfterSeconds).toBe(300 - 61);
    });

    it('OTP_MAX_RESENDS=0 disables resend entirely', async () => {
      const { service } = makeService({ OTP_MAX_RESENDS: 0 });
      const { otpId } = await service.create('login', 'alice@example.com');
      advance(61);
      expect((await caught(service.resend(otpId))).code).toBe(
        ErrorCode.TOO_MANY_ATTEMPTS,
      );
    });

    it('unknown, expired, used or malformed ids -> { status: unknown }', async () => {
      const { service } = makeService();
      expect(await service.resend('B'.repeat(22))).toEqual({
        status: 'unknown',
      });
      expect(await service.resend('bad id')).toEqual({ status: 'unknown' });

      const used = await service.create('login', 'alice@example.com');
      await service.verify(used.otpId, used.code as string);
      expect(await service.resend(used.otpId)).toEqual({ status: 'unknown' });

      const expired = await service.create('login', 'alice@example.com');
      advance(301);
      expect(await service.resend(expired.otpId)).toEqual({
        status: 'unknown',
      });
    });

    it('decoy (noop) resend behaves like a real one but the new code never verifies', async () => {
      const { service } = makeService();
      const { otpId } = await service.create('noop', 'exists@example.com');
      advance(61);
      const result = await service.resend(otpId);
      expect(result.status).toBe('resent');
      if (result.status !== 'resent') throw new Error('unreachable');
      expect(result.purpose).toBe('noop');
      expect(await service.verify(otpId, result.code)).toBeNull();
    });

    it('Redis failure -> 503 SERVICE_UNAVAILABLE', async () => {
      const { service, redis } = makeService();
      vi.spyOn(redis, 'hmget').mockRejectedValue(new Error('ECONNRESET'));
      const error = await caught(service.resend('A'.repeat(22)));
      expect(error.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    });
  });
});
