import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { randomInt } from 'node:crypto';
import { deriveKey, hmacSha256, randomToken } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { Env } from '../config/env.schema.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

/**
 * login    - password verified, first device: email OTP proves the inbox
 * register - self-signup: account is created only after the code is verified
 * recovery - password + recovery code verified: OTP is the last factor
 * noop     - decoy for enumeration safety (e.g. sign-up with an existing email):
 *            behaves like a real OTP but can never be verified
 */
/** Phase 6: `admin_login` = web admin recovery-code fallback (never valid on /auth/verify-otp). */
export type OtpPurpose =
  'login' | 'register' | 'recovery' | 'admin_login' | 'noop';

export interface OtpCreated {
  otpId: string;
  /** null for decoys (nothing is sent). */
  code: string | null;
  expiresIn: number;
}

export interface OtpVerified {
  purpose: Exclude<OtpPurpose, 'noop'>;
  email: string;
  payload: Record<string, unknown>;
}

export type OtpResendResult =
  | { status: 'resent'; email: string; code: string; purpose: OtpPurpose }
  | { status: 'unknown' };

const OTP_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Atomic verify: compare hash, consume on success (single use), count failed
 * attempts and destroy the code after OTP_MAX_ATTEMPTS.
 * Returns {1, purpose, email, payload} | {0} unknown/expired | {2} wrong code.
 */
const VERIFY_LUA = `
local h = redis.call('HGET', KEYS[1], 'codeHash')
if not h then return {0} end
if h == ARGV[1] then
  local r = redis.call('HMGET', KEYS[1], 'purpose', 'email', 'payload')
  redis.call('DEL', KEYS[1])
  return {1, r[1], r[2], r[3]}
end
local a = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if a >= tonumber(ARGV[2]) then redis.call('DEL', KEYS[1]) end
return {2}
`;

type RedisWithOtp = Redis & {
  oneauthOtpVerify(
    key: string,
    hash: string,
    maxAttempts: number,
  ): Promise<(number | string)[]>;
};

/**
 * Email OTP (doc 3.7 / 8.1): 6 digits, only an HMAC of the code is stored in
 * Valkey with a TTL (no database table), max attempts, single use, resend
 * cooldown. The code itself appears only in the email body.
 */
@Injectable()
export class OtpService {
  private readonly key: Buffer;
  private readonly ttl: number;
  private readonly maxAttempts: number;
  private readonly cooldown: number;
  private readonly maxResends: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.key = deriveKey(
      Buffer.from(config.get('PASSWORD_PEPPER', { infer: true }), 'base64'),
      'oneauth:email-otp:v1',
    );
    this.ttl = config.get('OTP_TTL_SECONDS', { infer: true });
    this.maxAttempts = config.get('OTP_MAX_ATTEMPTS', { infer: true });
    this.cooldown = config.get('OTP_RESEND_COOLDOWN_SECONDS', { infer: true });
    this.maxResends = config.get('OTP_MAX_RESENDS', { infer: true });
    const client = redis as RedisWithOtp;
    if (typeof client.oneauthOtpVerify !== 'function') {
      redis.defineCommand('oneauthOtpVerify', {
        numberOfKeys: 1,
        lua: VERIFY_LUA,
      });
    }
  }

  get ttlSeconds(): number {
    return this.ttl;
  }

  private redisKey(otpId: string): string {
    return `otp:${otpId}`;
  }

  private hashCode(otpId: string, code: string): string {
    return hmacSha256(this.key, `${otpId}:${code}`);
  }

  static generateCode(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  async create(
    purpose: OtpPurpose,
    email: string,
    payload: Record<string, unknown> = {},
  ): Promise<OtpCreated> {
    const otpId = randomToken(16);
    const code = purpose === 'noop' ? null : OtpService.generateCode();
    const codeHash = code ? this.hashCode(otpId, code) : randomToken(32);
    await this.guard(async () => {
      await this.redis
        .multi()
        .hset(this.redisKey(otpId), {
          purpose,
          email,
          codeHash,
          attempts: '0',
          resends: '0',
          payload: JSON.stringify(payload),
        })
        .expire(this.redisKey(otpId), this.ttl)
        // First resend only after the cooldown.
        .set(`${this.redisKey(otpId)}:cooldown`, '1', 'EX', this.cooldown)
        .exec();
    });
    return { otpId, code, expiresIn: this.ttl };
  }

  /** Returns the verified OTP, or null (unknown, expired, used, wrong, too many attempts). */
  async verify(otpId: string, code: string): Promise<OtpVerified | null> {
    if (!OTP_ID_PATTERN.test(otpId) || !/^\d{6}$/.test(code)) return null;
    const result = await this.guard(() =>
      (this.redis as RedisWithOtp).oneauthOtpVerify(
        this.redisKey(otpId),
        this.hashCode(otpId, code),
        this.maxAttempts,
      ),
    );
    if (result[0] !== 1) return null;
    const purpose = String(result[1]) as OtpPurpose;
    if (purpose === 'noop') return null;
    return {
      purpose,
      email: String(result[2]),
      payload: JSON.parse(String(result[3] ?? '{}')) as Record<string, unknown>,
    };
  }

  /**
   * New code for the same otpId (attempt counter is kept). Unknown ids answer
   * `unknown` (the caller responds the same way, so nothing leaks).
   */
  async resend(otpId: string): Promise<OtpResendResult> {
    if (!OTP_ID_PATTERN.test(otpId)) return { status: 'unknown' };
    const key = this.redisKey(otpId);
    return this.guard(async () => {
      const record = await this.redis.hmget(key, 'purpose', 'email', 'resends');
      const [purpose, email, resends] = record;
      if (!purpose || !email) return { status: 'unknown' as const };

      const cooldownTtl = await this.redis.ttl(`${key}:cooldown`);
      if (cooldownTtl > 0) {
        throw new ApiError(
          HttpStatus.TOO_MANY_REQUESTS,
          ErrorCode.OTP_RESEND_TOO_SOON,
          'Wait before requesting a new code.',
          undefined,
          cooldownTtl,
        );
      }
      if (Number(resends ?? '0') >= this.maxResends) {
        throw ApiError.tooManyAttempts(await this.redis.ttl(key));
      }
      const code = OtpService.generateCode();
      const codeHash =
        purpose === 'noop' ? randomToken(32) : this.hashCode(otpId, code);
      await this.redis
        .multi()
        .hset(key, { codeHash })
        .hincrby(key, 'resends', 1)
        .expire(key, this.ttl)
        .set(`${key}:cooldown`, '1', 'EX', this.cooldown)
        .exec();
      return {
        status: 'resent' as const,
        email,
        code,
        purpose: purpose as OtpPurpose,
      };
    });
  }

  /** Valkey errors -> 503 (never silently skip an auth control). */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw ApiError.serviceUnavailable();
    }
  }
}
