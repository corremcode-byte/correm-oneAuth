import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminSessionService } from '../admin-session/admin-session.service.js';
import { AuditEvent } from '../audit/audit-events.js';
import { type AuditListItem, AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ApiError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import { type DeviceView, toDeviceView } from '../devices/devices.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PoliciesService } from '../policies/policies.service.js';
import type {
  SecurityPolicies,
  UpdatePoliciesInput,
} from '../policies/policy.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RefreshTokenService } from '../tokens/refresh-token.service.js';
import type { AdminDevicesQuery, AuditExportQuery } from './admin.schemas.js';
import { csvLine, CSV_HEADER } from './csv.js';

const DAY_MS = 86_400_000;

export interface DailyPoint {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  approvals: number;
  denials: number;
}

export interface AdminStats {
  generatedAt: string;
  users: {
    total: number;
    active: number;
    invited: number;
    locked: number;
    disabled: number;
  };
  devices: { active: number; attested: number };
  today: { approvals: number; denials: number; failedLogins: number };
  pendingRecovery: number;
  series: DailyPoint[];
  alerts: AdminAlert[];
}

export interface AdminAlert {
  /** Phase 7 adds 'risk' (a risk / abuse rule fired; see `rule`). */
  kind: 'token_reuse' | 'not_me' | 'pending_recovery' | 'risk';
  occurredAt: string;
  userId: string | null;
  email: string | null;
  ip: string | null;
  targetId: string | null;
  /** Phase 7, kind 'risk' only: which rule fired and a one-line summary. */
  rule?: string;
  summary?: string;
}

export interface AdminDeviceListItem extends DeviceView {
  user: { id: string; email: string; name: string | null };
}

export interface AppSessionView {
  deviceId: string;
  deviceName: string;
  platform: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

/** Audit list item + the emails of actor / target users for the console. */
export interface AuditConsoleItem extends AuditListItem {
  actorEmail: string | null;
  targetEmail: string | null;
}

const POLICY_KEYS = [
  'selfSignup',
  'allowedEmailDomains',
  'maxDevices',
  'attestationMode',
  'passwordPolicy',
  'lockoutPolicy',
  'sessionPolicy',
  'minAppVersion',
  'recoveryPolicy',
  'riskPolicy',
] as const;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Phase 6 console features (doc 4.11 / 5.3 W1): stats, user detail, force
 * sign-out, global device list, audit enrichment + CSV export, policies.
 */
@Injectable()
export class AdminConsoleService {
  readonly exportMaxRows: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly policies: PoliciesService,
    private readonly sessions: AdminSessionService,
    private readonly refreshTokens: RefreshTokenService,
    config: ConfigService<Env, true>,
  ) {
    this.exportMaxRows = config.get('ADMIN_AUDIT_EXPORT_MAX_ROWS', {
      infer: true,
    });
  }

  // ----------------------------------------------------------- stats ----

  async stats(now = new Date()): Promise<AdminStats> {
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const seriesStart = new Date(todayStart.getTime() - 29 * DAY_MS);

    const [userGroups, activeDevices, attestedDevices, pendingRecovery] =
      await Promise.all([
        this.prisma.user.groupBy({
          by: ['status'],
          _count: { _all: true },
          where: { status: { not: 'deleted' } },
        }),
        this.prisma.device.count({ where: { status: 'active' } }),
        this.prisma.device.count({
          where: { status: 'active', attestationStatus: 'passed' },
        }),
        this.prisma.recoveryRequest.count({ where: { status: 'pending' } }),
      ]);
    const byStatus = (status: string): number =>
      userGroups.find((g) => g.status === status)?._count._all ?? 0;

    const rows = await this.prisma.$queryRaw<
      { day: Date; event_type: string; n: bigint }[]
    >`SELECT date_trunc('day', occurred_at AT TIME ZONE 'UTC') AS day,
             event_type, count(*) AS n
        FROM audit_logs
       WHERE occurred_at >= ${seriesStart}
         AND event_type IN ('challenge.approved', 'challenge.denied', 'challenge.not_me',
                            'auth.login.failure', 'admin.login.failure')
       GROUP BY 1, 2`;
    const byDay = new Map<string, DailyPoint>();
    for (let i = 0; i < 30; i += 1) {
      const day = utcDay(new Date(seriesStart.getTime() + i * DAY_MS));
      byDay.set(day, { day, approvals: 0, denials: 0 });
    }
    const todayKey = utcDay(todayStart);
    let failedToday = 0;
    for (const row of rows) {
      const day = utcDay(new Date(row.day));
      const point = byDay.get(day);
      const n = Number(row.n);
      if (row.event_type === 'challenge.approved') {
        if (point) point.approvals += n;
      } else if (
        row.event_type === 'challenge.denied' ||
        row.event_type === 'challenge.not_me'
      ) {
        if (point) point.denials += n;
      } else if (day === todayKey) {
        failedToday += n;
      }
    }
    const series = [...byDay.values()];
    const today = byDay.get(todayKey) ?? { approvals: 0, denials: 0 };

    return {
      generatedAt: now.toISOString(),
      users: {
        total: userGroups.reduce((sum, g) => sum + g._count._all, 0),
        active: byStatus('active'),
        invited: byStatus('invited'),
        locked: byStatus('locked'),
        disabled: byStatus('disabled'),
      },
      devices: { active: activeDevices, attested: attestedDevices },
      today: {
        approvals: today.approvals,
        denials: today.denials,
        failedLogins: failedToday,
      },
      pendingRecovery,
      series,
      alerts: await this.alerts(now),
    };
  }

  /** Token reuse + "This wasn't me" in the last 7 days, and the pending recovery queue. */
  private async alerts(now: Date): Promise<AdminAlert[]> {
    const since = new Date(now.getTime() - 7 * DAY_MS);
    const events = await this.prisma.auditLog.findMany({
      where: {
        occurredAt: { gte: since },
        eventType: {
          in: [
            AuditEvent.TOKEN_REUSE_DETECTED,
            AuditEvent.CHALLENGE_NOT_ME,
            // Phase 7: risk / abuse rules
            AuditEvent.RISK_ALERT,
          ],
        },
      },
      orderBy: { occurredAt: 'desc' },
      take: 10,
    });
    const pending = await this.prisma.recoveryRequest.findMany({
      where: { status: 'pending' },
      orderBy: { requestedAt: 'desc' },
      take: 5,
      include: { user: { select: { email: true } } },
    });
    const emails = await this.emailsFor(
      events.flatMap((e) => [e.actorId, e.targetId]),
    );
    const list: AdminAlert[] = [
      ...events.map((e): AdminAlert => {
        if (e.eventType === AuditEvent.RISK_ALERT) {
          // Risk alerts are recorded by the system about a target user.
          const meta = (e.metadata ?? {}) as Record<string, unknown>;
          const userId = e.targetId ?? null;
          return {
            kind: 'risk',
            occurredAt: e.occurredAt.toISOString(),
            userId,
            email: (userId && emails.get(userId)) ?? null,
            ip: e.ip,
            targetId: e.targetId,
            rule: typeof meta.rule === 'string' ? meta.rule : 'unknown',
            summary: typeof meta.summary === 'string' ? meta.summary : '',
          };
        }
        const userId = e.actorId ?? null;
        return {
          kind:
            e.eventType === AuditEvent.CHALLENGE_NOT_ME
              ? ('not_me' as const)
              : ('token_reuse' as const),
          occurredAt: e.occurredAt.toISOString(),
          userId,
          email: (userId && emails.get(userId)) ?? null,
          ip: e.ip,
          targetId: e.targetId,
        };
      }),
      ...pending.map((r) => ({
        kind: 'pending_recovery' as const,
        occurredAt: r.requestedAt.toISOString(),
        userId: r.userId,
        email: r.user.email,
        ip: r.ip,
        targetId: r.id,
      })),
    ];
    return list.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }

  private async emailsFor(
    ids: (string | null)[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, email: true },
    });
    return new Map(users.map((u) => [u.id, u.email]));
  }

  async enrichAudit(items: AuditListItem[]): Promise<AuditConsoleItem[]> {
    const emails = await this.emailsFor(
      items.flatMap((i) => [
        i.actorId,
        i.targetType === 'user' ? i.targetId : null,
      ]),
    );
    return items.map((item) => ({
      ...item,
      actorEmail: (item.actorId && emails.get(item.actorId)) ?? null,
      targetEmail:
        item.targetType === 'user' && item.targetId
          ? (emails.get(item.targetId) ?? null)
          : null,
    }));
  }

  // ----------------------------------------------------------- users ----

  async userDetail(userId: string): Promise<{
    appSessions: AppSessionView[];
    adminSessions: ReturnType<AdminSessionService['view']>[];
    recoveryCodesLeft: number;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw ApiError.notFound('User not found.');
    const now = new Date();
    const tokens = await this.prisma.refreshToken.findMany({
      where: {
        userId,
        revokedAt: null,
        usedAt: null,
        expiresAt: { gt: now },
        device: { status: 'active' },
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        device: {
          select: { id: true, displayName: true, model: true, platform: true },
        },
      },
    });
    const families = await this.prisma.refreshToken.groupBy({
      by: ['familyId'],
      where: { familyId: { in: tokens.map((t) => t.familyId) } },
      _min: { createdAt: true },
    });
    const started = new Map(
      families.map((f) => [f.familyId, f._min.createdAt]),
    );
    const recoveryCodesLeft = await this.prisma.recoveryCode.count({
      where: { userId, usedAt: null },
    });
    return {
      appSessions: tokens.map((t) => ({
        deviceId: t.deviceId,
        deviceName: t.device.displayName ?? t.device.model ?? t.device.platform,
        platform: t.device.platform,
        createdAt: (started.get(t.familyId) ?? t.createdAt).toISOString(),
        lastUsedAt: t.createdAt.toISOString(),
        expiresAt: (t.expiresAt < t.absoluteExpiresAt
          ? t.expiresAt
          : t.absoluteExpiresAt
        ).toISOString(),
      })),
      adminSessions: await this.sessions.list({ userId }),
      recoveryCodesLeft,
    };
  }

  /**
   * Signs the user out everywhere: app refresh tokens (the phones must sign
   * in again; devices stay registered) and web admin sessions.
   */
  async forceSignout(
    admin: AuthContext,
    userId: string,
    reason: string | undefined,
    ctx: RequestContext,
  ): Promise<{ revokedAppSessions: number; revokedAdminSessions: number }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw ApiError.notFound('User not found.');
    const revokedAppSessions = await this.refreshTokens.revokeForUser(
      userId,
      'admin_force_signout',
    );
    const revokedAdminSessions = await this.sessions.revokeAllForUser(
      userId,
      'admin_force_signout',
      userId === admin.userId ? admin.tokenId : undefined,
    );
    await this.audit.record({
      eventType: AuditEvent.ADMIN_USER_FORCE_SIGNOUT,
      result: 'success',
      actorType: 'admin',
      actorId: admin.userId,
      targetType: 'user',
      targetId: userId,
      deviceId: admin.deviceId,
      ctx,
      metadata: {
        revokedAppSessions,
        revokedAdminSessions,
        ...(reason ? { reason } : {}),
      },
    });
    return { revokedAppSessions, revokedAdminSessions };
  }

  // --------------------------------------------------------- devices ----

  async listDevices(
    query: AdminDevicesQuery,
  ): Promise<{ items: AdminDeviceListItem[]; nextCursor: string | null }> {
    const where: Prisma.DeviceWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.platform ? { platform: query.platform } : {}),
      ...(query.q
        ? {
            OR: [
              { user: { email: { contains: query.q.toLowerCase() } } },
              { displayName: { contains: query.q, mode: 'insensitive' } },
              { model: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    };
    const rows = await this.prisma.device.findMany({
      where,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((row) => ({ ...toDeviceView(row), user: row.user })),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  // -------------------------------------------------------- policies ----

  getPolicies(): Promise<SecurityPolicies> {
    this.policies.invalidate();
    return this.policies.get();
  }

  async savePolicies(
    admin: AuthContext,
    input: UpdatePoliciesInput,
    ctx: RequestContext,
  ): Promise<SecurityPolicies> {
    const { before, after } = await this.policies.save(input, admin.userId);
    const changed = POLICY_KEYS.filter(
      (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
    );
    await this.audit.record({
      eventType: AuditEvent.ADMIN_POLICY_UPDATED,
      result: 'success',
      actorType: 'admin',
      actorId: admin.userId,
      targetType: 'security_policy',
      targetId: after.id,
      deviceId: admin.deviceId,
      ctx,
      metadata: {
        changed,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, after[k]])),
      },
    });
    return after;
  }

  // ------------------------------------------------------ CSV export ----

  /**
   * Streams the filtered audit log as CSV (newest first), at most
   * ADMIN_AUDIT_EXPORT_MAX_ROWS rows. Cells are formula-injection safe.
   */
  async *exportAudit(
    query: AuditExportQuery,
    onDone: (rows: number, truncated: boolean) => Promise<void>,
  ): AsyncGenerator<string> {
    yield CSV_HEADER;
    let cursor: string | undefined;
    let written = 0;
    let truncated = false;
    for (;;) {
      const batch = Math.min(500, this.exportMaxRows - written);
      if (batch <= 0) {
        truncated = cursor !== undefined;
        break;
      }
      const page = await this.audit.list({
        ...(query.eventType ? { eventType: query.eventType } : {}),
        ...(query.actorId ? { actorId: query.actorId } : {}),
        ...(query.targetId ? { targetId: query.targetId } : {}),
        ...(query.result ? { result: query.result } : {}),
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.deviceId ? { deviceId: query.deviceId } : {}),
        ...(query.ip ? { ip: query.ip } : {}),
        ...(query.from ? { from: new Date(query.from) } : {}),
        ...(query.to ? { to: new Date(query.to) } : {}),
        ...(cursor ? { cursor } : {}),
        limit: batch,
      });
      const items = await this.enrichAudit(page.items);
      for (const item of items) {
        yield csvLine([
          item.occurredAt,
          item.eventType,
          item.result,
          item.actorType,
          item.actorId,
          item.actorEmail,
          item.targetType,
          item.targetId,
          item.targetEmail,
          item.deviceId,
          item.ip,
          item.requestId,
          JSON.stringify(item.metadata ?? {}),
        ]);
      }
      written += items.length;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    await onDone(written, truncated);
  }
}
