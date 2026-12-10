import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'node:crypto';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth/auth-context.js';
import {
  deriveKey,
  hmacSha256,
  randomToken,
  sha256,
} from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import type {
  RecoveryRequest,
  RecoveryRequestStatus,
} from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PoliciesService } from '../policies/policies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalizeRecoveryCode } from './recovery-codes.service.js';
import { expireRecoveryRequests } from './recovery-expiry.js';

const HOUR_MS = 3_600_000;
/** Crockford base32 (same alphabet as recovery codes). */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TICKET_GROUPS = 4;
const TICKET_GROUP = 5;
/** 20 base32 chars = 100 bits: long enough to be distinct from a 10-char recovery code. */
export const RECOVERY_TICKET_LENGTH = TICKET_GROUPS * TICKET_GROUP;
const CANCEL_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const OPEN: RecoveryRequestStatus[] = ['pending', 'approved'];

export function generateRecoveryTicket(): string {
  const groups: string[] = [];
  for (let g = 0; g < TICKET_GROUPS; g += 1) {
    let group = '';
    for (let i = 0; i < TICKET_GROUP; i += 1)
      group += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(group);
  }
  return groups.join('-');
}

/** What the user's own phones see (no hashes, no admin notes). */
export interface RecoveryRequestUserView {
  id: string;
  status: RecoveryRequestStatus;
  requestedAt: string;
  delayUntil: string;
  expiresAt: string;
  decidedAt: string | null;
  ticketExpiresAt: string | null;
}

export interface RecoveryRequestAdminView extends RecoveryRequestUserView {
  user: { id: string; email: string; status: string };
  reason: string | null;
  notes: string | null;
  decidedBy: string | null;
  ip: string | null;
  /** True when status is pending and the delay has passed. */
  canApprove: boolean;
}

function userView(row: RecoveryRequest): RecoveryRequestUserView {
  return {
    id: row.id,
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    delayUntil: row.delayUntil.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    ticketExpiresAt: row.ticketExpiresAt?.toISOString() ?? null,
  };
}

/**
 * Superadmin-assisted recovery (doc 4.8 / 9.12: "superadmin-assisted flow
 * with delay, notifications, old device revoked"). Recovery is never easier
 * than sign-in: the approved ticket still needs the password + an email OTP,
 * and the new phone's registration revokes every old device.
 *
 * Lifecycle: pending --(admin, after delay_until)--> approved --(ticket used)-->
 * completed; pending/approved --> rejected | cancelled | expired.
 */
@Injectable()
export class AssistedRecoveryService {
  private readonly logger = new Logger(AssistedRecoveryService.name);
  private readonly ticketKey: Buffer;
  private readonly publicBaseUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly policies: PoliciesService,
    config: ConfigService<Env, true>,
  ) {
    this.ticketKey = deriveKey(
      Buffer.from(config.get('PASSWORD_PEPPER', { infer: true }), 'base64'),
      'oneauth:recovery-ticket:v1',
    );
    this.publicBaseUrl = config
      .get('PUBLIC_BASE_URL', { infer: true })
      .replace(/\/+$/, '');
  }

  /** Lazy expiry before reads / decisions (the worker job does the same every 15 min). */
  private async expireNow(): Promise<void> {
    const expired = await expireRecoveryRequests(this.prisma);
    for (const row of expired) {
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_REQUEST_EXPIRED,
        result: 'success',
        actorType: 'system',
        targetType: 'recovery_request',
        targetId: row.id,
        metadata: { userId: row.userId, previousStatus: row.previousStatus },
      });
    }
  }

  hashTicket(ticket: string): string {
    return hmacSha256(this.ticketKey, normalizeRecoveryCode(ticket));
  }

  /** The token is in the URL fragment: browsers never send it to a server log. */
  cancelUrl(token: string): string {
    return `${this.publicBaseUrl}/auth/recovery/cancel#token=${token}`;
  }

  // ------------------------------------------------------------ requests --

  /**
   * POST /auth/recovery/request (anonymous). Always the same answer, and the
   * work runs after the response so timing does not reveal whether the email
   * belongs to an account. Returns the background promise for tests.
   */
  request(
    input: { email: string; reason?: string | undefined },
    ctx: RequestContext,
  ): { status: 'request_received'; done: Promise<void> } {
    const done = this.processRequest(input, ctx).catch((error: unknown) => {
      this.logger.error(
        `Assisted recovery request failed: ${error instanceof Error ? error.name : 'error'}`,
      );
    });
    return { status: 'request_received', done };
  }

  private async processRequest(
    input: { email: string; reason?: string | undefined },
    ctx: RequestContext,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, email: true, status: true },
    });
    if (!user || user.status !== 'active') {
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_REQUESTED,
        result: 'failure',
        actorType: 'anonymous',
        ctx,
        metadata: { reason: 'unknown_or_inactive_account' },
      });
      return;
    }
    await this.expireNow();
    const open = await this.prisma.recoveryRequest.findFirst({
      where: { userId: user.id, status: { in: OPEN } },
      select: { id: true },
    });
    if (open) {
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_REQUESTED,
        result: 'denied',
        actorType: 'anonymous',
        targetType: 'user',
        targetId: user.id,
        ctx,
        metadata: { reason: 'already_open', requestId: open.id },
      });
      return;
    }

    const { recoveryPolicy } = await this.policies.get();
    const now = new Date();
    const delayUntil = new Date(
      now.getTime() + recoveryPolicy.assistedDelayHours * HOUR_MS,
    );
    const cancelToken = randomToken(32);
    let created: RecoveryRequest;
    try {
      created = await this.prisma.recoveryRequest.create({
        data: {
          userId: user.id,
          requestedAt: now,
          delayUntil,
          expiresAt: new Date(
            now.getTime() + recoveryPolicy.requestTtlHours * HOUR_MS,
          ),
          reason: input.reason ?? null,
          ip: ctx.ip,
          cancelTokenHash: sha256(cancelToken),
        },
      });
    } catch {
      // Unique "one open request per user" index: a parallel request won.
      await this.audit.record({
        eventType: AuditEvent.RECOVERY_REQUESTED,
        result: 'denied',
        actorType: 'anonymous',
        targetType: 'user',
        targetId: user.id,
        ctx,
        metadata: { reason: 'already_open' },
      });
      return;
    }

    await this.audit.record({
      eventType: AuditEvent.RECOVERY_REQUESTED,
      result: 'success',
      actorType: 'anonymous',
      targetType: 'user',
      targetId: user.id,
      ctx,
      metadata: {
        requestId: created.id,
        delayHours: recoveryPolicy.assistedDelayHours,
        reasonGiven: input.reason !== undefined,
      },
    });
    const at = now.toISOString();
    const approvableAfter = delayUntil.toISOString();
    const ip = ctx.ip ?? 'unknown';
    await this.notifications.sendEmailBestEffort(
      user.email,
      'assisted_recovery_requested',
      { at, ip, approvableAfter, cancelUrl: this.cancelUrl(cancelToken) },
    );
    const admins = await this.prisma.user.findMany({
      where: { role: 'superadmin', status: 'active', id: { not: user.id } },
      select: { email: true },
    });
    for (const admin of admins) {
      await this.notifications.sendEmailBestEffort(
        admin.email,
        'assisted_recovery_admin',
        { userEmail: user.email, at, ip, approvableAfter },
      );
    }
  }

  // -------------------------------------------------------------- cancel --

  /** Cancel link from the email (anonymous; the token is the credential). */
  async cancelByToken(
    token: string,
    ctx: RequestContext,
  ): Promise<'cancelled' | 'not_open'> {
    if (!CANCEL_TOKEN.test(token)) return 'not_open';
    const row = await this.prisma.recoveryRequest.findUnique({
      where: { cancelTokenHash: sha256(token) },
    });
    if (!row) return 'not_open';
    return this.cancel(row, 'user', ctx);
  }

  /** "This wasn't me" from one of the user's signed-in phones (device-signed). */
  async cancelByDevice(
    auth: Pick<AuthContext, 'userId' | 'deviceId'>,
    id: string,
    ctx: RequestContext,
  ): Promise<{ status: 'cancelled' }> {
    const row = await this.prisma.recoveryRequest.findFirst({
      where: { id, userId: auth.userId },
    });
    if (!row) throw ApiError.notFound('Recovery request not found.');
    const result = await this.cancel(row, 'device', ctx, auth.deviceId);
    if (result === 'not_open') {
      throw new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.INVALID_STATE_TRANSITION,
        'This recovery request is no longer open.',
      );
    }
    return { status: 'cancelled' };
  }

  private async cancel(
    row: RecoveryRequest,
    by: 'user' | 'device',
    ctx: RequestContext,
    deviceId?: string,
  ): Promise<'cancelled' | 'not_open'> {
    const now = new Date();
    const updated = await this.prisma.recoveryRequest.updateMany({
      where: { id: row.id, status: { in: OPEN } },
      data: { status: 'cancelled', cancelledAt: now },
    });
    if (updated.count === 0) return 'not_open';
    await this.audit.record({
      eventType: AuditEvent.RECOVERY_REQUEST_CANCELLED,
      result: 'success',
      actorType: by === 'device' ? 'user' : 'anonymous',
      actorId: by === 'device' ? row.userId : null,
      targetType: 'recovery_request',
      targetId: row.id,
      deviceId: deviceId ?? null,
      ctx,
      metadata: { by, previousStatus: row.status, userId: row.userId },
    });
    const user = await this.prisma.user.findUnique({
      where: { id: row.userId },
      select: { email: true },
    });
    if (user) {
      await this.notifications.sendEmailBestEffort(
        user.email,
        'assisted_recovery_cancelled',
        { at: now.toISOString(), by },
      );
    }
    return 'cancelled';
  }

  // ---------------------------------------------------------- user reads --

  /** Open + recent requests of the signed-in user (security alert on phones). */
  async listForUser(userId: string): Promise<RecoveryRequestUserView[]> {
    await this.expireNow();
    const rows = await this.prisma.recoveryRequest.findMany({
      where: { userId },
      orderBy: { requestedAt: 'desc' },
      take: 5,
    });
    return rows.map(userView);
  }

  // --------------------------------------------------------------- admin --

  async adminList(query: {
    status?: RecoveryRequestStatus | undefined;
    userId?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  }): Promise<{
    items: RecoveryRequestAdminView[];
    nextCursor: string | null;
  }> {
    await this.expireNow();
    const rows = await this.prisma.recoveryRequest.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      include: { user: { select: { id: true, email: true, status: true } } },
    });
    const page = rows.slice(0, query.limit);
    const now = Date.now();
    return {
      items: page.map((row) => ({
        ...userView(row),
        user: row.user,
        reason: row.reason,
        notes: row.notes,
        decidedBy: row.decidedBy,
        ip: row.ip,
        canApprove: row.status === 'pending' && row.delayUntil.getTime() <= now,
      })),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  private async loadForDecision(
    admin: AuthContext,
    id: string,
  ): Promise<RecoveryRequest> {
    await this.expireNow();
    const row = await this.prisma.recoveryRequest.findUnique({ where: { id } });
    if (!row) throw ApiError.notFound('Recovery request not found.');
    if (row.userId === admin.userId) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        ErrorCode.CANNOT_MODIFY_SELF,
        'You cannot decide your own recovery request.',
      );
    }
    return row;
  }

  private stateError(status: RecoveryRequestStatus): ApiError {
    return new ApiError(
      HttpStatus.CONFLICT,
      ErrorCode.INVALID_STATE_TRANSITION,
      `This recovery request is ${status}.`,
      { status },
    );
  }

  /** Approve: only pending, only after delay_until; mails a one-time ticket. */
  async approve(
    admin: AuthContext,
    id: string,
    notes: string | undefined,
    ctx: RequestContext,
  ): Promise<RecoveryRequestUserView> {
    const row = await this.loadForDecision(admin, id);
    if (row.status !== 'pending') throw this.stateError(row.status);
    const now = new Date();
    if (now < row.delayUntil) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.RECOVERY_DELAY_NOT_ELAPSED,
        'This request can be approved only after the safety delay.',
        { delayUntil: row.delayUntil.toISOString() },
      );
    }
    const user = await this.prisma.user.findUnique({
      where: { id: row.userId },
      select: { email: true, status: true },
    });
    if (!user || user.status !== 'active') {
      throw new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.INVALID_STATE_TRANSITION,
        'The account is not active.',
      );
    }
    const { recoveryPolicy } = await this.policies.get();
    const ticket = generateRecoveryTicket();
    const ticketExpiresAt = new Date(
      now.getTime() + recoveryPolicy.ticketTtlHours * HOUR_MS,
    );
    const updated = await this.prisma.recoveryRequest.updateManyAndReturn({
      where: { id, status: 'pending' },
      data: {
        status: 'approved',
        decidedBy: admin.userId,
        decidedAt: now,
        notes: notes ?? null,
        ticketHash: this.hashTicket(ticket),
        ticketExpiresAt,
      },
    });
    const saved = updated[0];
    if (!saved) throw this.stateError('approved');

    await this.audit.record({
      eventType: AuditEvent.RECOVERY_REQUEST_APPROVED,
      result: 'success',
      actorType: 'admin',
      actorId: admin.userId,
      targetType: 'recovery_request',
      targetId: id,
      ctx,
      metadata: {
        userId: row.userId,
        ticketTtlHours: recoveryPolicy.ticketTtlHours,
        notesGiven: notes !== undefined,
      },
    });
    // The ticket must reach the user, so this email is not best effort.
    await this.notifications.sendEmail(
      user.email,
      'assisted_recovery_approved',
      {
        ticket,
        expiresAt: ticketExpiresAt.toISOString(),
      },
    );
    return userView(saved);
  }

  /** Reject a pending request, or withdraw an approval (the ticket dies). */
  async reject(
    admin: AuthContext,
    id: string,
    notes: string | undefined,
    ctx: RequestContext,
  ): Promise<RecoveryRequestUserView> {
    const row = await this.loadForDecision(admin, id);
    if (!OPEN.includes(row.status)) throw this.stateError(row.status);
    const now = new Date();
    const updated = await this.prisma.recoveryRequest.updateManyAndReturn({
      where: { id, status: { in: OPEN } },
      data: {
        status: 'rejected',
        decidedBy: admin.userId,
        decidedAt: now,
        notes: notes ?? null,
      },
    });
    const saved = updated[0];
    if (!saved) throw this.stateError('rejected');
    await this.audit.record({
      eventType: AuditEvent.RECOVERY_REQUEST_REJECTED,
      result: 'success',
      actorType: 'admin',
      actorId: admin.userId,
      targetType: 'recovery_request',
      targetId: id,
      ctx,
      metadata: { userId: row.userId, previousStatus: row.status },
    });
    const user = await this.prisma.user.findUnique({
      where: { id: row.userId },
      select: { email: true },
    });
    if (user) {
      await this.notifications.sendEmailBestEffort(
        user.email,
        'assisted_recovery_rejected',
        { at: now.toISOString() },
      );
    }
    return userView(saved);
  }

  // -------------------------------------------------------------- ticket --

  /** Id of the approved, unexpired request this ticket belongs to (not consumed). */
  async findApprovedByTicket(
    userId: string,
    ticket: string,
  ): Promise<string | null> {
    if (normalizeRecoveryCode(ticket).length !== RECOVERY_TICKET_LENGTH)
      return null;
    const row = await this.prisma.recoveryRequest.findFirst({
      where: {
        userId,
        ticketHash: this.hashTicket(ticket),
        status: 'approved',
        ticketExpiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** Single use: approved -> completed atomically. */
  async consumeTicket(
    requestId: string,
    userId: string,
    ctx: RequestContext,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.prisma.recoveryRequest.updateMany({
      where: {
        id: requestId,
        userId,
        status: 'approved',
        ticketExpiresAt: { gt: now },
      },
      data: { status: 'completed', completedAt: now },
    });
    if (result.count !== 1) return false;
    await this.audit.record({
      eventType: AuditEvent.RECOVERY_REQUEST_COMPLETED,
      result: 'success',
      actorType: 'user',
      actorId: userId,
      targetType: 'recovery_request',
      targetId: requestId,
      ctx,
    });
    return true;
  }
}
