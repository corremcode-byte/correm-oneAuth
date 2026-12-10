import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { normalizeIp } from '@nestjs/throttler';
import { isIPv4, isIPv6 } from 'node:net';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { sha256 } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import type { RiskPolicy } from '../policies/policy.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export const RISK_RULES = [
  'approval_denials',
  'device_burst',
  'impossible_travel',
  'credential_stuffing',
  'refresh_token_reuse',
] as const;
export type RiskRule = (typeof RISK_RULES)[number];

/** Expands an IPv6 address into 8 hextets (null when invalid). */
function ipv6Hextets(ip: string): string[] | null {
  const halves = ip.toLowerCase().split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  return [...head, ...Array<string>(missing).fill('0'), ...tail].map((h) =>
    h.replace(/^0+(?=.)/, ''),
  );
}

/**
 * "Network" of an IP for the impossible-travel heuristic: IPv4 /16, IPv6 /48
 * (IPv4-mapped IPv6 counts as IPv4). No GeoIP database is used, so this only
 * says "a very different network", not a distance. Null for unknown input.
 */
export function networkPrefix(ip: string | null): string | null {
  if (!ip) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const v4 = mapped ? (mapped[1] as string) : ip;
  if (isIPv4(v4)) {
    const [a, b] = v4.split('.');
    return `${a}.${b}.0.0/16`;
  }
  if (isIPv6(ip)) {
    const hextets = ipv6Hextets(ip);
    if (!hextets) return null;
    return `${hextets.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

/**
 * Phase 7 risk / abuse rules (doc 9.x). Everything here is best-effort except
 * assertLoginAllowed(): a Valkey or database problem never breaks the request
 * that triggered a rule (it is logged instead).
 * - credential stuffing: many distinct accounts failing from one IP, or many
 *   IPs failing on one account -> temporary IP / account lock (+ alert). The
 *   account lock is keyed by the email hash, so it behaves the same for
 *   unknown emails (no user enumeration).
 * - many push denials, many device registrations, impossible travel (/16 or
 *   /48 change within N minutes), refresh-token reuse -> alert only.
 * Alert = audit event risk.alert (shown on the admin dashboard) + an email to
 * every active superadmin, at most one per rule per alertEmailIntervalMinutes.
 */
@Injectable()
export class RiskService {
  private readonly logger = new Logger(RiskService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PoliciesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  private async policy(): Promise<RiskPolicy | null> {
    const { riskPolicy } = await this.policies.get();
    return riskPolicy.enabled ? riskPolicy : null;
  }

  private async bestEffort(
    what: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.logger.warn(
        `risk rule ${what} skipped: ${error instanceof Error ? error.name : 'error'}`,
      );
    }
  }

  /** IPv6 clients are grouped per /64 (same as LockoutService). */
  private ipId(ip: string): string {
    return normalizeIp(ip, 64);
  }

  private ipLockKey(ip: string): string {
    return `risk:lock:ip:${this.ipId(ip)}`;
  }

  private accountLockKey(email: string): string {
    return `risk:lock:acct:${sha256(email.toLowerCase())}`;
  }

  /** Throws 429 TOO_MANY_ATTEMPTS while a credential-stuffing lock is active. */
  async assertLoginAllowed(ctx: RequestContext, email: string): Promise<void> {
    let ttl: number;
    try {
      const keys = [
        this.accountLockKey(email),
        ...(ctx.ip ? [this.ipLockKey(ctx.ip)] : []),
      ];
      const ttls = await Promise.all(keys.map((key) => this.redis.pttl(key)));
      ttl = Math.max(0, ...ttls);
    } catch {
      // Fail open: the progressive lockout (LockoutService) still applies.
      return;
    }
    if (ttl > 0) throw ApiError.tooManyAttempts(ttl / 1000);
  }

  /** Counts a failed password check for the stuffing rule. */
  async recordLoginFailure(
    ctx: RequestContext,
    email: string,
    userId: string | null,
  ): Promise<void> {
    await this.bestEffort('credential_stuffing', async () => {
      const policy = await this.policy();
      if (!policy || !ctx.ip) return;
      const window = policy.stuffingWindowMinutes * 60;
      const account = sha256(email.toLowerCase());
      const ip = this.ipId(ctx.ip);
      const ipSet = `risk:fail:ip:${ip}`;
      const accountSet = `risk:fail:acct:${account}`;
      const result = await this.redis
        .multi()
        .sadd(ipSet, account)
        .expire(ipSet, window, 'NX')
        .scard(ipSet)
        .sadd(accountSet, ip)
        .expire(accountSet, window, 'NX')
        .scard(accountSet)
        .exec();
      const accountsFromIp = Number(result?.[2]?.[1] ?? 0);
      const ipsOnAccount = Number(result?.[5]?.[1] ?? 0);
      const lockSeconds = policy.stuffingLockMinutes * 60;
      if (accountsFromIp >= policy.stuffingAccountsPerIp) {
        // NX: one lock (and one alert) per burst, not one per later failure.
        const set = await this.redis.set(
          this.ipLockKey(ctx.ip),
          '1',
          'EX',
          lockSeconds,
          'NX',
        );
        if (set) {
          await this.redis.del(ipSet);
          await this.lockApplied('ip', ctx, {
            accounts: accountsFromIp,
            lockSeconds,
          });
          await this.alert(policy, 'credential_stuffing', ctx, {
            summary: `Failed sign-ins for ${accountsFromIp} different accounts from one IP; the IP is blocked for ${policy.stuffingLockMinutes} min`,
            metadata: { scope: 'ip', accounts: accountsFromIp, lockSeconds },
          });
        }
      }
      if (ipsOnAccount >= policy.stuffingIpsPerAccount) {
        const set = await this.redis.set(
          this.accountLockKey(email),
          '1',
          'EX',
          lockSeconds,
          'NX',
        );
        if (set) {
          await this.redis.del(accountSet);
          await this.lockApplied(
            'account',
            ctx,
            { ips: ipsOnAccount, lockSeconds },
            userId,
          );
          await this.alert(policy, 'credential_stuffing', ctx, {
            userId,
            summary: `Failed sign-ins on one account from ${ipsOnAccount} different IPs; the account is paused for ${policy.stuffingLockMinutes} min`,
            metadata: { scope: 'account', ips: ipsOnAccount, lockSeconds },
          });
        }
      }
    });
  }

  /** A push approval was denied / ignored by the user. */
  async recordApprovalDenial(
    userId: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.bestEffort('approval_denials', async () => {
      const policy = await this.policy();
      if (!policy) return;
      const count = await this.windowCount(
        `risk:deny:${userId}`,
        policy.denialWindowMinutes,
      );
      if (count !== policy.denialAlertThreshold) return;
      await this.alert(policy, 'approval_denials', ctx, {
        userId,
        summary: `${count} sign-in approvals denied within ${policy.denialWindowMinutes} min`,
        metadata: { denials: count, windowMinutes: policy.denialWindowMinutes },
      });
    });
  }

  /** A device was registered for the user. */
  async recordDeviceRegistered(
    userId: string,
    deviceId: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.bestEffort('device_burst', async () => {
      const policy = await this.policy();
      if (!policy) return;
      const count = await this.windowCount(
        `risk:dev:${userId}`,
        policy.deviceBurstWindowMinutes,
      );
      if (count !== policy.deviceBurstThreshold) return;
      await this.alert(policy, 'device_burst', ctx, {
        userId,
        summary: `${count} devices registered within ${policy.deviceBurstWindowMinutes} min`,
        metadata: {
          devices: count,
          windowMinutes: policy.deviceBurstWindowMinutes,
          deviceId,
        },
      });
    });
  }

  /** Successful sign-in or token refresh: impossible-travel heuristic. */
  async recordSignIn(
    userId: string,
    ctx: RequestContext,
    source: 'login' | 'refresh',
  ): Promise<void> {
    await this.bestEffort('impossible_travel', async () => {
      const policy = await this.policy();
      const network = networkPrefix(ctx.ip);
      if (!policy || !policy.impossibleTravelEnabled || !network) return;
      const key = `risk:net:${userId}`;
      const window = policy.impossibleTravelWindowMinutes * 60;
      const previous = await this.redis.get(key);
      await this.redis.set(key, network, 'EX', window);
      if (!previous || previous === network) return;
      // One alert per network pair per window (phones switch Wi-Fi <-> mobile).
      const pair = [previous, network].sort().join('|');
      const fresh = await this.redis.set(
        `risk:travel:${userId}:${sha256(pair)}`,
        '1',
        'EX',
        window,
        'NX',
      );
      if (!fresh) return;
      await this.alert(policy, 'impossible_travel', ctx, {
        userId,
        summary: `Activity from two different networks (${previous} and ${network}) within ${policy.impossibleTravelWindowMinutes} min`,
        metadata: {
          previousNetwork: previous,
          network,
          source,
          windowMinutes: policy.impossibleTravelWindowMinutes,
        },
      });
    });
  }

  /** Refresh-token reuse was detected (the token family is already revoked). */
  async recordRefreshReuse(
    userId: string,
    ctx: RequestContext,
    familyId: string,
  ): Promise<void> {
    await this.bestEffort('refresh_token_reuse', async () => {
      const policy = await this.policy();
      if (!policy) return;
      // The audit event token.reuse_detected already exists (and is on the
      // dashboard): only the superadmin email is added here.
      await this.emailAdmins(policy, 'refresh_token_reuse', ctx, {
        summary: `A refresh token was reused (theft suspected); its session family ${familyId} was revoked`,
      });
    });
  }

  private async windowCount(
    key: string,
    windowMinutes: number,
  ): Promise<number> {
    const result = await this.redis
      .multi()
      .incr(key)
      .expire(key, windowMinutes * 60, 'NX')
      .exec();
    return Number(result?.[0]?.[1] ?? 0);
  }

  private async lockApplied(
    scope: 'ip' | 'account',
    ctx: RequestContext,
    metadata: Record<string, unknown>,
    userId: string | null = null,
  ): Promise<void> {
    await this.audit.record({
      eventType: AuditEvent.RISK_LOCK_APPLIED,
      result: 'denied',
      actorType: 'system',
      targetType: userId ? 'user' : null,
      targetId: userId,
      ctx,
      metadata: { rule: 'credential_stuffing', scope, ...metadata },
    });
  }

  private async alert(
    policy: RiskPolicy,
    rule: RiskRule,
    ctx: RequestContext,
    input: {
      userId?: string | null;
      summary: string;
      metadata: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.audit.record({
      eventType: AuditEvent.RISK_ALERT,
      result: 'denied',
      actorType: 'system',
      targetType: input.userId ? 'user' : null,
      targetId: input.userId ?? null,
      ctx,
      metadata: { rule, summary: input.summary, ...input.metadata },
    });
    await this.emailAdmins(policy, rule, ctx, { summary: input.summary });
  }

  private async emailAdmins(
    policy: RiskPolicy,
    rule: RiskRule,
    ctx: RequestContext,
    input: { summary: string },
  ): Promise<void> {
    if (!policy.alertEmailEnabled) return;
    const first = await this.redis.set(
      `risk:mail:${rule}`,
      '1',
      'EX',
      policy.alertEmailIntervalMinutes * 60,
      'NX',
    );
    if (!first) return;
    const admins = await this.prisma.user.findMany({
      where: { role: 'superadmin', status: 'active' },
      select: { email: true },
    });
    for (const admin of admins) {
      await this.notifications.sendEmailBestEffort(
        admin.email,
        'risk_alert_admin',
        {
          rule,
          summary: input.summary,
          at: new Date().toISOString(),
          ip: ctx.ip ?? 'unknown',
        },
      );
    }
  }
}
