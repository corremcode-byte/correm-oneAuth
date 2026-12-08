import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { Env } from '../config/env.schema.js';
import { PUSH_QUEUE, pushJobOptions } from '../notifications/queues.js';

/** Queue job: ids only (no token, no number, no user data in Valkey). */
export interface PushJobData {
  challengeId: string;
  userId: string;
  deviceId: string;
}

const ENQUEUE_TIMEOUT_MS = 3_000;

/**
 * Producer side of the push gateway (B7). Best effort: when the queue is down
 * the challenge still works through the pull fallback (GET /challenges/pending).
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly options: ReturnType<typeof pushJobOptions>;

  constructor(
    @InjectQueue(PUSH_QUEUE) private readonly queue: Queue<PushJobData>,
    config: ConfigService<Env, true>,
  ) {
    this.options = pushJobOptions(
      config.get('PUSH_MAX_ATTEMPTS', { infer: true }),
      config.get('PUSH_RETRY_BASE_DELAY_MS', { infer: true }),
    );
    let lastLogged = 0;
    this.queue.on('error', (error: Error) => {
      const now = Date.now();
      if (now - lastLogged < 60_000) return;
      lastLogged = now;
      this.logger.warn(`Push queue connection error: ${error.name}`);
    });
  }

  /** Returns how many jobs were queued (0 when the queue is unavailable). */
  async enqueueApproval(
    challengeId: string,
    userId: string,
    deviceIds: string[],
  ): Promise<number> {
    if (deviceIds.length === 0) return 0;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.queue.addBulk(
          deviceIds.map((deviceId) => ({
            name: 'approval',
            data: { challengeId, userId, deviceId },
            opts: { ...this.options, jobId: `${challengeId}_${deviceId}` },
          })),
        ),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('enqueue timeout')),
            ENQUEUE_TIMEOUT_MS,
          );
        }),
      ]);
      return deviceIds.length;
    } catch (error) {
      this.logger.warn(
        `Could not enqueue approval push (pull fallback still works): ${error instanceof Error ? error.message : 'error'}`,
      );
      return 0;
    } finally {
      clearTimeout(timer);
    }
  }
}
