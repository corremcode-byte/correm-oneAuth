import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { MAINTENANCE_QUEUE } from '../notifications/queues.js';
import {
  MAINTENANCE_SCHEDULES,
  MaintenanceTasks,
} from './maintenance.tasks.js';

/**
 * Periodic jobs (audit partitions, signing-key rotation, token cleanup).
 * Schedules are upserted on every worker start (idempotent across instances),
 * and each job also runs once immediately so a fresh install is ready.
 */
@Processor(MAINTENANCE_QUEUE, { concurrency: 1 })
export class MaintenanceProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(MaintenanceProcessor.name);
  private lastErrorLog = 0;

  constructor(
    private readonly tasks: MaintenanceTasks,
    @InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue,
  ) {
    super();
    queue.on('error', (error: Error) => this.onError(error));
  }

  /**
   * Not awaited: if Valkey is down at start, BullMQ waits for the connection
   * and registration completes once it is back, without blocking startup.
   */
  onApplicationBootstrap(): void {
    this.registerSchedules().catch((error: unknown) => {
      this.logger.error(
        `Could not register maintenance schedules: ${error instanceof Error ? error.name : 'error'}`,
      );
    });
  }

  async registerSchedules(): Promise<void> {
    for (const schedule of MAINTENANCE_SCHEDULES) {
      await this.queue.upsertJobScheduler(
        schedule.name,
        { pattern: schedule.pattern, tz: 'UTC' },
        {
          name: schedule.name,
          opts: { removeOnComplete: 100, removeOnFail: 500 },
        },
      );
      await this.queue.add(
        schedule.name,
        {},
        { removeOnComplete: 100, removeOnFail: 500 },
      );
    }
    this.logger.log(
      `Maintenance schedules registered (${MAINTENANCE_SCHEDULES.length})`,
    );
  }

  async process(job: Job): Promise<unknown> {
    return this.tasks.run(job.name);
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLog < 60_000) return;
    this.lastErrorLog = now;
    this.logger.warn(`maintenance worker error: ${error.name}`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(
      `maintenance job ${job?.name ?? '?'} (${job?.id ?? '?'}) failed: ${error.name}: ${error.message}`,
    );
  }
}
