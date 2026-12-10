import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { randomInt, randomUUID } from 'node:crypto';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import {
  publicKeyFromSpki,
  verifyP256Signature,
} from '../devices/public-key.js';
import {
  type IssuedTicket,
  RegistrationTicketService,
} from '../devices/registration-ticket.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PushService } from '../push/push.service.js';
import { hitFixedWindow } from '../rate-limit/fixed-window.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { ApprovalFatigueService } from './approval-fatigue.service.js';
import { describeLocation, describeUserAgent } from './challenge-context.js';
import { ChallengeStore } from './challenge.store.js';
import {
  type Challenge,
  type ChallengeDecision,
  challengeResponseMessage,
  type ChallengeStatus,
  type ChallengeType,
  type ChallengeView,
  DEFAULT_REQUESTING_APPLICATION,
  effectiveStatus,
  toView,
} from './challenge.types.js';

export interface CreateChallengeInput {
  userId: string;
  type: ChallengeType;
  requestingApplication?: string;
  ctx: RequestContext;
  /** Give the requester a status token (new-device flow polls with it). */
  withPollToken?: boolean;
}

export interface CreatedChallenge {
  challenge: Challenge;
  /** Only when withPollToken: shown once, stored hashed. */
  pollToken?: string;
  pushQueued: number;
}

export interface RespondInput {
  decision: ChallengeDecision;
  number?: string;
  signature: string;
}

/** Answer of GET /auth/challenge-status (requester side). */
export type ChallengeStatusResponse =
  | { status: 'pending'; number: string; expiresIn: number; expiresAt: string }
  | ({ status: 'approved' } & IssuedTicket)
  | { status: 'completed' | 'denied' | 'failed' | 'expired' | 'cancelled' };

const CREATE_WINDOW_MS = 15 * 60_000;

function challengeError(
  status: HttpStatus,
  code: ErrorCode,
  message: string,
  details?: unknown,
): ApiError {
  return new ApiError(status, code, message, details);
}

export const challengeNotFound = (): ApiError =>
  challengeError(
    HttpStatus.NOT_FOUND,
    ErrorCode.CHALLENGE_NOT_FOUND,
    'This request does not exist or has expired.',
  );

/**
 * Challenge & push service (B4, doc 4.6). Creates number-matching challenges,
 * queues pushes, verifies signed answers and applies the MFA-fatigue rules.
 * The number never leaves the server towards the approving phone.
 */
@Injectable()
export class ChallengesService {
  private readonly ttlMs: number;
  private readonly maxOpen: number;
  private readonly maxAttempts: number;
  private readonly createLimit: number;

  constructor(
    private readonly store: ChallengeStore,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly push: PushService,
    private readonly fatigue: ApprovalFatigueService,
    private readonly tickets: RegistrationTicketService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs = config.get('CHALLENGE_TTL_SECONDS', { infer: true }) * 1000;
    this.maxOpen = config.get('CHALLENGE_MAX_OPEN', { infer: true });
    this.maxAttempts = config.get('CHALLENGE_MAX_NUMBER_ATTEMPTS', {
      infer: true,
    });
    this.createLimit = config.get('CHALLENGE_CREATE_LIMIT_PER_15_MIN', {
      infer: true,
    });
  }

  // ---------------------------------------------------------------- create --

  async create(input: CreateChallengeInput): Promise<CreatedChallenge> {
    const { userId, ctx } = input;
    let window;
    try {
      window = await hitFixedWindow(
        this.redis,
        `challenge-create:${userId}`,
        CREATE_WINDOW_MS,
        this.createLimit,
      );
    } catch {
      throw ApiError.serviceUnavailable();
    }
    if (window.blocked) throw ApiError.rateLimited(window.blockMsLeft / 1000);

    const now = Date.now();
    const open = await this.store.openChallenges(userId, now);
    if (open.length >= this.maxOpen) throw this.tooManyOpen();
    const used = new Set(open.map((c) => c.number));
    let number = String(randomInt(10, 100));
    while (used.has(number)) number = String(randomInt(10, 100));

    const pollToken = input.withPollToken ? randomToken(32) : undefined;
    const challenge: Challenge = {
      id: randomUUID(),
      userId,
      type: input.type,
      requestingApplication:
        input.requestingApplication ?? DEFAULT_REQUESTING_APPLICATION,
      number,
      context: {
        ip: ctx.ip,
        location: describeLocation(ctx.ip),
        userAgent: ctx.userAgent,
        browser: describeUserAgent(ctx.userAgent),
      },
      status: 'pending',
      createdAt: now,
      expiresAt: now + this.ttlMs,
      attempts: 0,
      maxAttempts: this.maxAttempts,
      answeredByDeviceId: null,
      answeredAt: null,
      ticketIssued: false,
    };
    const created = await this.store.create(
      {
        id: challenge.id,
        userId,
        type: challenge.type,
        requestingApplication: challenge.requestingApplication,
        number,
        ip: challenge.context.ip,
        location: challenge.context.location,
        userAgent: challenge.context.userAgent,
        browser: challenge.context.browser,
        createdAt: challenge.createdAt,
        expiresAt: challenge.expiresAt,
        maxAttempts: challenge.maxAttempts,
        pollTokenHash: pollToken ? sha256(pollToken) : null,
      },
      this.maxOpen,
    );
    if (!created) throw this.tooManyOpen();

    const devices = await this.prisma.device.findMany({
      where: { userId, status: 'active', pushToken: { not: null } },
      select: { id: true },
    });
    const pushQueued = await this.push.enqueueApproval(
      challenge.id,
      userId,
      devices.map((d) => d.id),
    );
    await this.audit.record({
      eventType: AuditEvent.CHALLENGE_CREATED,
      result: 'success',
      actorType: 'user',
      actorId: userId,
      targetType: 'challenge',
      targetId: challenge.id,
      ctx,
      metadata: {
        type: challenge.type,
        requestingApplication: challenge.requestingApplication,
        pushQueued,
      },
    });
    return { challenge, pollToken, pushQueued };
  }

  private tooManyOpen(): ApiError {
    return new ApiError(
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCode.TOO_MANY_PENDING_CHALLENGES,
      'There are already sign-in requests waiting. Answer them on your phone or wait 2 minutes.',
      undefined,
      Math.ceil(this.ttlMs / 1000),
    );
  }

  // ------------------------------------------------------- approving phone --

  async listPending(userId: string): Promise<ChallengeView[]> {
    const now = Date.now();
    const open = await this.store.openChallenges(userId, now);
    return open
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((c) => toView(c, now));
  }

  async getForUser(
    userId: string,
    id: string,
    ctx: RequestContext,
  ): Promise<ChallengeView> {
    const challenge = await this.store.get(userId, id);
    if (!challenge) throw challengeNotFound();
    await this.markExpiredOnce(challenge, ctx);
    return toView(challenge);
  }

  async respond(
    signer: { userId: string; deviceId: string },
    id: string,
    input: RespondInput,
    signed: { timestamp: string; nonce: string },
    ctx: RequestContext,
  ): Promise<{ id: string; status: ChallengeStatus }> {
    const challenge = await this.store.get(signer.userId, id);
    // Unknown id and another user's challenge look the same (no oracle).
    if (!challenge) throw challengeNotFound();

    const device = await this.prisma.device.findUnique({
      where: { id: signer.deviceId },
      select: { publicKey: true, status: true, userId: true },
    });
    if (
      !device ||
      device.status !== 'active' ||
      device.userId !== signer.userId
    )
      throw challengeNotFound();
    const number = input.decision === 'approve' ? (input.number ?? '') : '';
    const message = challengeResponseMessage(
      id,
      input.decision,
      number,
      signed.timestamp,
      signed.nonce,
    );
    let valid: boolean;
    try {
      // verifyP256Signature never throws; publicKeyFromSpki can (corrupt row).
      valid = verifyP256Signature(
        publicKeyFromSpki(device.publicKey),
        message,
        input.signature,
      );
    } catch {
      valid = false;
    }
    if (!valid) {
      await this.auditChallenge(
        AuditEvent.CHALLENGE_RESPONSE_REJECTED,
        'denied',
        challenge,
        signer.deviceId,
        ctx,
        { reason: 'bad_signature', decision: input.decision },
      );
      throw challengeError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.CHALLENGE_SIGNATURE_INVALID,
        'The approval could not be verified on this device.',
      );
    }

    const outcome = await this.store.respond(
      signer.userId,
      id,
      input.decision,
      number,
      signer.deviceId,
      Date.now(),
    );
    switch (outcome.kind) {
      case 'not_found':
        throw challengeNotFound();
      case 'answered':
        throw challengeError(
          HttpStatus.CONFLICT,
          ErrorCode.CHALLENGE_ALREADY_ANSWERED,
          'This request was already answered.',
          { status: outcome.status },
        );
      case 'expired':
        await this.auditChallenge(
          AuditEvent.CHALLENGE_EXPIRED,
          'failure',
          challenge,
          signer.deviceId,
          ctx,
        );
        throw challengeError(
          HttpStatus.GONE,
          ErrorCode.CHALLENGE_EXPIRED,
          'This request has expired.',
        );
      case 'mismatch':
        await this.auditChallenge(
          AuditEvent.CHALLENGE_NUMBER_MISMATCH,
          'failure',
          challenge,
          signer.deviceId,
          ctx,
          { remainingAttempts: outcome.remainingAttempts },
        );
        throw challengeError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.CHALLENGE_NUMBER_MISMATCH,
          'That number does not match the one on the sign-in screen.',
          { remainingAttempts: outcome.remainingAttempts, status: 'pending' },
        );
      case 'failed':
        await this.auditChallenge(
          AuditEvent.CHALLENGE_FAILED,
          'failure',
          challenge,
          signer.deviceId,
          ctx,
          { reason: 'too_many_wrong_numbers' },
        );
        await this.fatigue.recordDenial(signer.userId, ctx);
        throw challengeError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.CHALLENGE_NUMBER_MISMATCH,
          'Wrong number too many times. This request was blocked.',
          { remainingAttempts: 0, status: 'failed' },
        );
      default:
        break;
    }

    const status = outcome.status;
    if (status === 'approved') {
      await this.auditChallenge(
        AuditEvent.CHALLENGE_APPROVED,
        'success',
        challenge,
        signer.deviceId,
        ctx,
      );
    } else if (status === 'denied') {
      await this.auditChallenge(
        AuditEvent.CHALLENGE_DENIED,
        'denied',
        challenge,
        signer.deviceId,
        ctx,
      );
      await this.fatigue.recordDenial(signer.userId, ctx);
    } else if (status === 'not_me') {
      await this.auditChallenge(
        AuditEvent.CHALLENGE_NOT_ME,
        'denied',
        challenge,
        signer.deviceId,
        ctx,
      );
      await this.cancelAllForUser(signer.userId, 'not_me_reported', ctx);
      await this.fatigue.reportNotMe(challenge, ctx);
    }
    return { id, status };
  }

  // -------------------------------------------- requester (new device) side --

  async statusByPollToken(
    pollToken: string,
    ctx: RequestContext,
  ): Promise<ChallengeStatusResponse> {
    const challenge = await this.store.findByPollToken(pollToken);
    if (!challenge) throw challengeNotFound();
    await this.markExpiredOnce(challenge, ctx);
    const now = Date.now();
    const status = effectiveStatus(challenge, now);
    switch (status) {
      case 'pending':
        return {
          status: 'pending',
          number: challenge.number,
          expiresIn: Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)),
          expiresAt: new Date(challenge.expiresAt).toISOString(),
        };
      case 'approved': {
        if (challenge.type !== 'device_registration')
          return { status: 'completed' };
        // The registration ticket is handed out exactly once.
        if (
          !(await this.store.markTicketIssued(challenge.userId, challenge.id))
        )
          return { status: 'completed' };
        const ticket = await this.tickets.issue(
          challenge.userId,
          'approved_device',
        );
        return { status: 'approved', ...ticket };
      }
      case 'denied':
      case 'not_me':
        // The requester does not learn whether it was "deny" or "not me".
        return { status: 'denied' };
      default:
        return { status };
    }
  }

  async cancelByPollToken(
    pollToken: string,
    ctx: RequestContext,
  ): Promise<{ status: ChallengeStatus }> {
    const challenge = await this.store.findByPollToken(pollToken);
    if (!challenge) throw challengeNotFound();
    const changed = await this.store.finish(
      challenge.userId,
      challenge.id,
      'cancelled',
      Date.now(),
    );
    if (changed) {
      await this.auditChallenge(
        AuditEvent.CHALLENGE_CANCELLED,
        'success',
        challenge,
        null,
        ctx,
        { reason: 'requester_cancelled' },
      );
      return { status: 'cancelled' };
    }
    return { status: effectiveStatus(challenge) };
  }

  /** Phase 6: raw challenge by the requester's poll token (web admin login). */
  async findByPollToken(pollToken: string): Promise<Challenge | null> {
    return this.store.findByPollToken(pollToken);
  }

  /**
   * Phase 6: true exactly once per approved challenge (the admin session or
   * the re-approval is granted once). Same single-use flag as the
   * registration ticket.
   */
  async claimIssued(userId: string, id: string): Promise<boolean> {
    return this.store.markTicketIssued(userId, id);
  }

  /** Phase 6: ends a still-open challenge (admin fallback took over). */
  async finishOpen(
    userId: string,
    id: string,
    status: 'cancelled',
  ): Promise<boolean> {
    return this.store.finish(userId, id, status, Date.now());
  }

  /** Raw challenge for in-process callers (admin login polling, Phase 6). */
  async getResult(userId: string, id: string): Promise<Challenge | null> {
    return this.store.get(userId, id);
  }

  /** Cancels every open challenge (not-me, account disabled). */
  async cancelAllForUser(
    userId: string,
    reason: string,
    ctx: RequestContext | null,
  ): Promise<number> {
    const ids = await this.store.openIds(userId);
    let cancelled = 0;
    for (const id of ids) {
      if (await this.store.finish(userId, id, 'cancelled', Date.now())) {
        cancelled += 1;
        await this.audit.record({
          eventType: AuditEvent.CHALLENGE_CANCELLED,
          result: 'success',
          actorType: 'system',
          targetType: 'challenge',
          targetId: id,
          ctx,
          metadata: { reason },
        });
      }
    }
    return cancelled;
  }

  // --------------------------------------------------------------- helpers --

  private async markExpiredOnce(
    challenge: Challenge,
    ctx: RequestContext,
  ): Promise<void> {
    if (
      effectiveStatus(challenge) !== 'expired' ||
      challenge.status !== 'pending'
    )
      return;
    if (
      await this.store.finish(
        challenge.userId,
        challenge.id,
        'expired',
        Date.now(),
      )
    ) {
      await this.auditChallenge(
        AuditEvent.CHALLENGE_EXPIRED,
        'failure',
        challenge,
        null,
        ctx,
      );
    }
  }

  private async auditChallenge(
    eventType: (typeof AuditEvent)[keyof typeof AuditEvent],
    result: 'success' | 'failure' | 'denied',
    challenge: Challenge,
    deviceId: string | null,
    ctx: RequestContext | null,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.audit.record({
      eventType,
      result,
      actorType: 'user',
      actorId: challenge.userId,
      targetType: 'challenge',
      targetId: challenge.id,
      deviceId,
      ctx,
      metadata: {
        type: challenge.type,
        requestingApplication: challenge.requestingApplication,
        ...metadata,
      },
    });
  }
}
