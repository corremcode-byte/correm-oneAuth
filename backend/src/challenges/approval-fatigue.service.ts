import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { RiskService } from '../risk/risk.service.js';
import type { Challenge } from './challenge.types.js';

/**
 * MFA-fatigue defences (doc 9.x): repeated denials lock the account for a
 * while; "This wasn't me" locks it at once and alerts every superadmin. The
 * lock reuses users.locked_until, so password sign-in answers 429 until then
 * (and an admin can unlock early).
 */
@Injectable()
export class ApprovalFatigueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PoliciesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    /** Phase 7: risk alert on many denials (optional for unit tests). */
    @Optional() private readonly risk?: RiskService,
  ) {}

  private denialKey(userId: string): string {
    return `chdeny:{${userId}}`;
  }

  /** Counts a deny / dead challenge; locks when the policy threshold is hit. */
  async recordDenial(
    userId: string,
    ctx: RequestContext,
  ): Promise<{ locked: boolean; denials: number }> {
    const { lockoutPolicy: policy } = await this.policies.get();
    await this.risk?.recordApprovalDenial(userId, ctx);
    const key = this.denialKey(userId);
    let denials: number;
    try {
      denials = await this.redis.incr(key);
      if (denials === 1)
        await this.redis.expire(key, policy.approvalDenialWindowSeconds);
    } catch {
      throw ApiError.serviceUnavailable();
    }
    if (denials < policy.approvalMaxDenials) return { locked: false, denials };
    await this.redis.del(key).catch(() => undefined);
    await this.lock(userId, policy.approvalLockSeconds, 'denials', ctx, {
      denials,
    });
    return { locked: true, denials };
  }

  /** "This wasn't me": lock now + alert superadmins (doc 4.6). */
  async reportNotMe(challenge: Challenge, ctx: RequestContext): Promise<void> {
    const { lockoutPolicy: policy } = await this.policies.get();
    const user = await this.lock(
      challenge.userId,
      policy.notMeLockSeconds,
      'not_me',
      ctx,
      { challengeId: challenge.id },
    );
    if (!user) return;
    const admins = await this.prisma.user.findMany({
      where: { role: 'superadmin', status: 'active' },
      select: { email: true },
    });
    for (const admin of admins) {
      await this.notifications.sendEmailBestEffort(
        admin.email,
        'approval_not_me_admin',
        {
          userEmail: user.email,
          application: challenge.requestingApplication,
          at: new Date(challenge.createdAt).toISOString(),
          ip: challenge.context.ip ?? 'unknown',
          location: challenge.context.location,
        },
      );
    }
  }

  private async lock(
    userId: string,
    seconds: number,
    reason: 'denials' | 'not_me',
    ctx: RequestContext,
    metadata: Record<string, unknown>,
  ): Promise<{ email: string } | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, lockedUntil: true },
    });
    if (!user) return null;
    const until = new Date(Date.now() + seconds * 1000);
    // Never shorten a longer lock that is already in place.
    if (!user.lockedUntil || user.lockedUntil < until) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { lockedUntil: until },
      });
    }
    await this.audit.record({
      eventType: AuditEvent.ACCOUNT_LOCKED,
      result: 'denied',
      actorType: 'system',
      targetType: 'user',
      targetId: userId,
      ctx,
      metadata: {
        reason: `approval_${reason}`,
        lockSeconds: seconds,
        ...metadata,
      },
    });
    await this.notifications.sendEmailBestEffort(user.email, 'approval_lock', {
      until: until.toISOString(),
      reason,
    });
    return { email: user.email };
  }
}
