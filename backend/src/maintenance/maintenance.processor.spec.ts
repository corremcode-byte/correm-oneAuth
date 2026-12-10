import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { MaintenanceProcessor } from './maintenance.processor.js';
import {
  MAINTENANCE_SCHEDULES,
  MaintenanceJob,
  type MaintenanceTasks,
} from './maintenance.tasks.js';

const JOB_OPTS = { removeOnComplete: 100, removeOnFail: 500 };

function setup() {
  const tasks = { run: vi.fn().mockResolvedValue('done') };
  const queue = {
    on: vi.fn(),
    upsertJobScheduler: vi.fn().mockResolvedValue({}),
    add: vi.fn().mockResolvedValue({}),
  };
  const log = vi
    .spyOn(Logger.prototype, 'log')
    .mockImplementation(() => undefined);
  const warn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  const error = vi
    .spyOn(Logger.prototype, 'error')
    .mockImplementation(() => undefined);
  const processor = new MaintenanceProcessor(
    tasks as unknown as MaintenanceTasks,
    queue as unknown as Queue,
  );
  return { tasks, queue, processor, log, warn, error };
}

describe('MaintenanceProcessor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers 5 UTC job schedulers and adds an immediate run of each job', async () => {
    const c = setup();
    await c.processor.registerSchedules();

    expect(c.queue.upsertJobScheduler).toHaveBeenCalledTimes(5);
    expect(c.queue.upsertJobScheduler).toHaveBeenNthCalledWith(
      1,
      MaintenanceJob.AUDIT_PARTITIONS,
      { pattern: '15 2 * * *', tz: 'UTC' },
      { name: MaintenanceJob.AUDIT_PARTITIONS, opts: JOB_OPTS },
    );
    expect(c.queue.upsertJobScheduler).toHaveBeenNthCalledWith(
      2,
      MaintenanceJob.SIGNING_KEY_ROTATION,
      { pattern: '0 * * * *', tz: 'UTC' },
      { name: MaintenanceJob.SIGNING_KEY_ROTATION, opts: JOB_OPTS },
    );
    expect(c.queue.upsertJobScheduler).toHaveBeenNthCalledWith(
      3,
      MaintenanceJob.TOKEN_CLEANUP,
      { pattern: '45 3 * * *', tz: 'UTC' },
      { name: MaintenanceJob.TOKEN_CLEANUP, opts: JOB_OPTS },
    );
    // Phase 5
    expect(c.queue.upsertJobScheduler).toHaveBeenNthCalledWith(
      4,
      MaintenanceJob.BACKUP_PRUNE,
      { pattern: '30 4 * * *', tz: 'UTC' },
      { name: MaintenanceJob.BACKUP_PRUNE, opts: JOB_OPTS },
    );
    expect(c.queue.upsertJobScheduler).toHaveBeenNthCalledWith(
      5,
      MaintenanceJob.RECOVERY_EXPIRY,
      { pattern: '*/15 * * * *', tz: 'UTC' },
      { name: MaintenanceJob.RECOVERY_EXPIRY, opts: JOB_OPTS },
    );

    expect(c.queue.add).toHaveBeenCalledTimes(5);
    for (const schedule of MAINTENANCE_SCHEDULES) {
      expect(c.queue.add).toHaveBeenCalledWith(schedule.name, {}, JOB_OPTS);
    }
    expect(c.log).toHaveBeenCalledWith('Maintenance schedules registered (5)');
  });

  it('is idempotent: registering twice upserts the same scheduler ids', async () => {
    const c = setup();
    await c.processor.registerSchedules();
    await c.processor.registerSchedules();
    const ids = c.queue.upsertJobScheduler.mock.calls.map(
      (call) => call[0] as string,
    );
    expect(new Set(ids).size).toBe(5);
  });

  it('onApplicationBootstrap does not block or throw, and catches + logs a registration failure', async () => {
    const c = setup();
    const failure = new Error('ECONNREFUSED 127.0.0.1:6389 password=secret');
    failure.name = 'ConnectionError';
    c.queue.upsertJobScheduler.mockRejectedValue(failure);

    expect(() => c.processor.onApplicationBootstrap()).not.toThrow();
    await vi.waitFor(() => expect(c.error).toHaveBeenCalled());

    expect(c.error).toHaveBeenCalledWith(
      'Could not register maintenance schedules: ConnectionError',
    );
    // Only the error name is logged, never the message (could contain connection details).
    expect(JSON.stringify(c.error.mock.calls)).not.toContain('secret');
    expect(c.queue.add).not.toHaveBeenCalled();
  });

  it('onApplicationBootstrap logs a generic label for non-Error rejections', async () => {
    const c = setup();
    c.queue.upsertJobScheduler.mockRejectedValue('boom');
    c.processor.onApplicationBootstrap();
    await vi.waitFor(() => expect(c.error).toHaveBeenCalled());
    expect(c.error).toHaveBeenCalledWith(
      'Could not register maintenance schedules: error',
    );
  });

  it('process() runs the task named by the job and returns its result', async () => {
    const c = setup();
    const job = { name: MaintenanceJob.TOKEN_CLEANUP, id: '1' } as Job;
    await expect(c.processor.process(job)).resolves.toBe('done');
    expect(c.tasks.run).toHaveBeenCalledWith(MaintenanceJob.TOKEN_CLEANUP);
  });

  it('process() propagates task errors so BullMQ records the failure', async () => {
    const c = setup();
    c.tasks.run.mockRejectedValue(new Error('Unknown maintenance job "x"'));
    await expect(c.processor.process({ name: 'x' } as Job)).rejects.toThrow(
      'Unknown maintenance job',
    );
  });

  it('subscribes to queue errors and throttles worker error logs to one per minute', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T00:00:00.000Z'));
    const c = setup();
    expect(c.queue.on).toHaveBeenCalledWith('error', expect.any(Function));
    const onQueueError = c.queue.on.mock.calls[0]?.[1] as (e: Error) => void;

    onQueueError(new Error('a'));
    c.processor.onError(new Error('b'));
    expect(c.warn).toHaveBeenCalledTimes(1);
    expect(c.warn).toHaveBeenCalledWith('maintenance worker error: Error');

    vi.setSystemTime(new Date('2026-12-07T00:01:00.000Z'));
    c.processor.onError(new Error('c'));
    expect(c.warn).toHaveBeenCalledTimes(2);
  });

  it('onFailed logs job name, id and error, and tolerates a missing job', () => {
    const c = setup();
    c.processor.onFailed(
      { name: 'token-cleanup', id: '42' } as Job,
      new Error('db down'),
    );
    expect(c.error).toHaveBeenCalledWith(
      'maintenance job token-cleanup (42) failed: Error: db down',
    );
    c.processor.onFailed(undefined, new TypeError('x'));
    expect(c.error).toHaveBeenCalledWith(
      'maintenance job ? (?) failed: TypeError: x',
    );
  });
});
