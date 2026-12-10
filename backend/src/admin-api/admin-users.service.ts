import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ActionTokensService } from '../accounts/action-tokens.service.js';
import { actionLink, linkBaseFrom } from '../accounts/password.service.js';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RefreshTokenService } from '../tokens/refresh-token.service.js';
import type {
  InviteUserInput,
  ListUsersQuery,
  UserStatusAction,
} from './admin.schemas.js';

export interface AdminUserView {
  id: string;
  email: string;
  name: string | null;
  role: string;
  status: string;
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  lockedUntil: string | null;
  failedLoginCount: number;
  activeDevices: number;
  createdAt: string;
}

const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  status: true,
  emailVerifiedAt: true,
  lastLoginAt: true,
  lockedUntil: true,
  failedLoginCount: true,
  createdAt: true,
  _count: { select: { devices: { where: { status: 'active' } } } },
} satisfies Prisma.UserSelect;

type SelectedUser = Prisma.UserGetPayload<{ select: typeof userSelect }>;

function toView(user: SelectedUser): AdminUserView {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    lockedUntil: user.lockedUntil?.toISOString() ?? null,
    failedLoginCount: user.failedLoginCount,
    activeDevices: user._count.devices,
    createdAt: user.createdAt.toISOString(),
  };
}

/** Minimal superadmin user management (B10). Full admin panel: Phase 6. */
@Injectable()
export class AdminUsersService {
  private readonly linkBase: string;
  private readonly inviteTtlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly actionTokens: ActionTokensService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.linkBase = linkBaseFrom(config);
    this.inviteTtlHours = config.get('INVITE_TTL_HOURS', { infer: true });
  }

  /** Creates an invited user (or re-sends to a still-invited one) and emails the link. */
  async invite(
    admin: AuthContext,
    input: InviteUserInput,
    ctx: RequestContext,
  ): Promise<{ user: AdminUserView; inviteExpiresAt: string }> {
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
    });
    if (existing && existing.status !== 'invited') {
      throw new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.USER_EXISTS,
        'A user with this email already exists.',
      );
    }
    const ttlMs = this.inviteTtlHours * 3_600_000;
    const { user, token } = await this.prisma.$transaction(async (tx) => {
      const row =
        existing ??
        (await tx.user.create({
          data: {
            email: input.email,
            name: input.name ?? null,
            role: input.role,
            status: 'invited',
          },
        }));
      const raw = await this.actionTokens.issue(
        'invite',
        row.id,
        ttlMs,
        admin.userId,
        tx,
      );
      return { user: row, token: raw };
    });
    await this.notifications.sendEmail(user.email, 'invite', {
      inviteUrl: actionLink(this.linkBase, '/invite', token),
      expiresInHours: this.inviteTtlHours,
    });
    await this.audit.record({
      eventType: AuditEvent.ADMIN_USER_INVITED,
      result: 'success',
      actorType: 'admin',
      actorId: admin.userId,
      targetType: 'user',
      targetId: user.id,
      deviceId: admin.deviceId,
      ctx,
      metadata: { role: user.role, resent: existing !== null },
    });
    const view = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: userSelect,
    });
    return {
      user: toView(view),
      inviteExpiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };
  }

  /** Phase 6: one user (404 when unknown). */
  async get(userId: string): Promise<AdminUserView> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: userSelect,
    });
    if (!user) throw ApiError.notFound('User not found.');
    return toView(user);
  }

  async list(
    query: ListUsersQuery,
  ): Promise<{ items: AdminUserView[]; nextCursor: string | null }> {
    const rows = await this.prisma.user.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.role ? { role: query.role } : {}),
        ...(query.q ? { email: { contains: query.q.toLowerCase() } } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      select: userSelect,
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map(toView),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** disable (revokes all devices + sessions, doc 4.9) | enable | unlock. */
  async changeStatus(
    admin: AuthContext,
    userId: string,
    action: UserStatusAction,
    ctx: RequestContext,
  ): Promise<AdminUserView> {
    if (userId === admin.userId) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.CANNOT_MODIFY_SELF,
        'You cannot change your own status.',
      );
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw ApiError.notFound('User not found.');

    const invalid = (): ApiError =>
      new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.INVALID_STATE_TRANSITION,
        `Cannot ${action} a user with status "${user.status}".`,
      );

    let eventType;
    let metadata: Record<string, unknown> = { previousStatus: user.status };
    if (action === 'disable') {
      if (user.status === 'disabled' || user.status === 'deleted')
        throw invalid();
      const revoked = await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { status: 'disabled' },
        });
        const devices = await tx.device.updateMany({
          where: { userId, status: 'active' },
          data: {
            status: 'revoked',
            revokedAt: new Date(),
            revokeReason: 'user_disabled',
            pushToken: null,
            pushProvider: null,
          },
        });
        const tokens = await this.refreshTokens.revokeForUser(
          userId,
          'user_disabled',
          undefined,
          tx,
        );
        return { devices: devices.count, tokens };
      });
      eventType = AuditEvent.ADMIN_USER_DISABLED;
      metadata = {
        ...metadata,
        revokedDevices: revoked.devices,
        revokedTokens: revoked.tokens,
      };
    } else if (action === 'enable') {
      if (user.status !== 'disabled') throw invalid();
      await this.prisma.user.update({
        where: { id: userId },
        data: { status: 'active', failedLoginCount: 0, lockedUntil: null },
      });
      eventType = AuditEvent.ADMIN_USER_ENABLED;
    } else {
      if (user.status === 'deleted' || user.status === 'disabled')
        throw invalid();
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          failedLoginCount: 0,
          lockedUntil: null,
          ...(user.status === 'locked' ? { status: 'active' } : {}),
        },
      });
      eventType = AuditEvent.ADMIN_USER_UNLOCKED;
    }

    await this.audit.record({
      eventType,
      result: 'success',
      actorType: 'admin',
      actorId: admin.userId,
      targetType: 'user',
      targetId: userId,
      deviceId: admin.deviceId,
      ctx,
      metadata,
    });
    return toView(
      await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: userSelect,
      }),
    );
  }
}
