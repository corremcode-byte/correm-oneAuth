import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { normalizeIp } from '@nestjs/throttler';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { sha256 } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import type { LockoutPolicy } from '../policies/policy.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

/** Delay after `failures` failed attempts (0 below the threshold). Doubles per failure, capped. */
export function lockSeconds(failures: number, policy: LockoutPolicy): number {
  if (failures < policy.maxFailedAttempts) return 0;
  const exponent = Math.min(failures - policy.maxFailedAttempts, 20);
  return Math.min(
    policy.baseLockSeconds * 2 ** exponent,
    policy.maxLockSeconds,
  );
}

const SHADOW_TTL_SECONDS = 24 * 3_600;

/**
 * Progressive delays instead of permanent lockout (doc 9.10), per account and
 * per IP. Unknown emails get an identical "shadow" counter in Valkey, so
 * lockout responses do not reveal whether an account exists.
 */
@Injectable()
export class LockoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PoliciesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  private ipKey(ip: string): string {
    return `lockout:ip:${normalizeIp(ip, 64)}`;
  }

  private shadowKey(email: string): string {
    return `lockout:shadow:${sha256(email)}`;
  }

  async assertIpAllowed(ctx: RequestContext): Promise<void> {
    if (!ctx.ip) return;
    const ttl = await this.guard(() =>
      this.redis.pttl(`${this.ipKey(ctx.ip as string)}:until`),
    );
    if (ttl > 0) throw ApiError.tooManyAttempts(ttl / 1000);
  }

  async recordIpFailure(ctx: RequestContext): Promise<void> {
    if (!ctx.ip) return;
    const { lockoutPolicy: policy } = await this.policies.get();
    const key = this.ipKey(ctx.ip);
    await this.guard(async () => {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, policy.ipWindowSeconds);
      const ipPolicy = {
        ...policy,
        maxFailedAttempts: policy.ipMaxFailedAttempts,
      };
      const seconds = lockSeconds(count, ipPolicy);
      if (seconds > 0) await this.redis.set(`${key}:until`, '1', 'EX', seconds);
    });
  }

  /** Throws 429 TOO_MANY_ATTEMPTS while the account is delayed. */
  assertAccountAllowed(user: { lockedUntil: Date | null }): void {
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw ApiError.tooManyAttempts(
        (user.lockedUntil.getTime() - Date.now()) / 1000,
      );
    }
  }

  async recordAccountFailure(
    user: { id: string; email: string },
    ctx: RequestContext,
  ): Promise<void> {
    const { lockoutPolicy: policy } = await this.policies.get();
    // Atomic increment (concurrent failures must all count).
    const rows = await this.prisma.$queryRaw<{ failed_login_count: number }[]>`
      UPDATE users SET failed_login_count = failed_login_count + 1, updated_at = now()
      WHERE id = ${user.id}::uuid RETURNING failed_login_count`;
    const failures = rows[0]?.failed_login_count ?? 0;
    const seconds = lockSeconds(failures, policy);
    if (seconds <= 0) return;

    const until = new Date(Date.now() + seconds * 1000);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lockedUntil: until },
    });
    await this.audit.record({
      eventType: AuditEvent.ACCOUNT_LOCKED,
      result: 'denied',
      actorType: 'system',
      targetType: 'user',
      targetId: user.id,
      ctx,
      metadata: { failures, lockSeconds: seconds },
    });
    if (failures === policy.maxFailedAttempts) {
      await this.notifications.sendEmailBestEffort(user.email, 'lockout', {
        until: until.toISOString(),
      });
    }
  }

  async recordAccountSuccess(user: {
    id: string;
    failedLoginCount: number;
    lockedUntil: Date | null;
  }): Promise<void> {
    if (user.failedLoginCount > 0 || user.lockedUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    }
  }

  /** Same behaviour for emails without an account. */
  async assertShadowAllowed(email: string): Promise<void> {
    const ttl = await this.guard(() =>
      this.redis.pttl(`${this.shadowKey(email)}:until`),
    );
    if (ttl > 0) throw ApiError.tooManyAttempts(ttl / 1000);
  }

  async recordShadowFailure(email: string): Promise<void> {
    const { lockoutPolicy: policy } = await this.policies.get();
    const key = this.shadowKey(email);
    await this.guard(async () => {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, SHADOW_TTL_SECONDS);
      const seconds = lockSeconds(count, policy);
      if (seconds > 0) await this.redis.set(`${key}:until`, '1', 'EX', seconds);
    });
  }

  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch {
      throw ApiError.serviceUnavailable();
    }
  }
}
