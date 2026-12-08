import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnModuleDestroy } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { ChallengeStore } from '../challenges/challenge.store.js';
import { effectiveStatus } from '../challenges/challenge.types.js';
import { PUSH_QUEUE } from '../notifications/queues.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PUSH_GATEWAYS, type PushGateways } from './push.gateways.js';
import type { PushJobData } from './push.service.js';

export type PushJobOutcome =
  'sent' | 'skipped_not_pending' | 'skipped_no_token' | 'token_invalidated';

/**
 * Worker side of B7. Looks the token up at send time (a token changed or
 * cleared meanwhile is respected), sends, and:
 * - invalid token (FCM UNREGISTERED / APNs 410, BadDeviceToken) -> clears the
 *   device's push token (only if it is still the same token), no retry
 * - temporary failure -> throws, BullMQ retries with exponential backoff
 * - configuration failure -> UnrecoverableError (no retry)
 * Logs ids, provider and reasons only - never tokens.
 */
@Processor(PUSH_QUEUE, { concurrency: 10 })
export class PushProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(PushProcessor.name);
  private lastErrorLog = 0;

  constructor(
    @Inject(PUSH_GATEWAYS) private readonly gateways: PushGateways,
    private readonly challenges: ChallengeStore,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    super();
  }

  async process(job: Job<PushJobData>): Promise<PushJobOutcome> {
    const { challengeId, userId, deviceId } = job.data;
    const challenge = await this.challenges.get(userId, challengeId);
    if (!challenge || effectiveStatus(challenge) !== 'pending')
      return 'skipped_not_pending';

    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        status: true,
        userId: true,
        pushProvider: true,
        pushToken: true,
      },
    });
    if (
      !device ||
      device.status !== 'active' ||
      device.userId !== userId ||
      !device.pushToken ||
      !device.pushProvider
    )
      return 'skipped_no_token';

    const provider = device.pushProvider;
    const gateway = this.gateways[provider];
    const attempt = job.attemptsMade + 1;
    const maxAttempts = job.opts.attempts ?? 1;
    if (!gateway) {
      await this.recordFailure(job, provider, 'provider_not_configured', true);
      throw new UnrecoverableError(`${provider} not configured`);
    }

    const result = await gateway.send(device.pushToken, {
      challengeId,
      expiresAt: challenge.expiresAt,
    });
    switch (result.kind) {
      case 'ok':
        await this.audit.record({
          eventType: AuditEvent.PUSH_SENT,
          result: 'success',
          actorType: 'system',
          actorId: null,
          targetType: 'challenge',
          targetId: challengeId,
          deviceId,
          metadata: { provider, attempt },
        });
        return 'sent';
      case 'invalid_token': {
        const cleared = await this.prisma.device.updateMany({
          where: { id: deviceId, pushToken: device.pushToken },
          data: { pushToken: null, pushProvider: null },
        });
        await this.audit.record({
          eventType: AuditEvent.DEVICE_PUSH_TOKEN_INVALIDATED,
          result: 'success',
          actorType: 'system',
          targetType: 'device',
          targetId: deviceId,
          deviceId,
          metadata: { provider, reason: result.reason, cleared: cleared.count },
        });
        return 'token_invalidated';
      }
      case 'retryable': {
        const final = attempt >= maxAttempts;
        if (final) await this.recordFailure(job, provider, result.reason, true);
        throw new Error(`push ${provider} temporary failure: ${result.reason}`);
      }
      default:
        await this.recordFailure(job, provider, result.reason, true);
        throw new UnrecoverableError(
          `push ${provider} failed: ${result.reason}`,
        );
    }
  }

  private async recordFailure(
    job: Job<PushJobData>,
    provider: string,
    reason: string,
    final: boolean,
  ): Promise<void> {
    await this.audit.record({
      eventType: AuditEvent.PUSH_FAILED,
      result: 'failure',
      actorType: 'system',
      targetType: 'challenge',
      targetId: job.data.challengeId,
      deviceId: job.data.deviceId,
      metadata: { provider, reason, attempt: job.attemptsMade + 1, final },
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PushJobData> | undefined, error: Error): void {
    this.logger.warn(
      `push job ${job?.id ?? '?'} failed attempt ${job?.attemptsMade ?? 0}/${job?.opts.attempts ?? 1}: ${error.message}`,
    );
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLog < 60_000) return;
    this.lastErrorLog = now;
    this.logger.warn(`push worker error: ${error.name}`);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(
      Object.values(this.gateways).map((g) => g.close?.() ?? Promise.resolve()),
    );
  }
}
