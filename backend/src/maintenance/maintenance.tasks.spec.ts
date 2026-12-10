import { Logger } from '@nestjs/common';
import type { KeysService } from '../keys/keys.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  AUDIT_PARTITIONS_AHEAD,
  MAINTENANCE_SCHEDULES,
  MaintenanceJob,
  MaintenanceTasks,
  TOKEN_RETENTION_DAYS,
} from './maintenance.tasks.js';

const DAY_MS = 86_400_000;

function setup() {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([{ created: 0 }]),
    refreshToken: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    actionToken: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
  };
  const keys = { rotateIfDue: vi.fn().mockResolvedValue(false) };
  const tasks = new MaintenanceTasks(
    prisma as unknown as PrismaService,
    keys as unknown as KeysService,
  );
  const log = vi
    .spyOn(Logger.prototype, 'log')
    .mockImplementation(() => undefined);
  return { prisma, keys, tasks, log };
}

describe('MaintenanceTasks', () => {
  describe('run', () => {
    it('dispatches audit-partitions', async () => {
      const c = setup();
      c.prisma.$queryRaw.mockResolvedValue([{ created: 2 }]);
      await expect(c.tasks.run(MaintenanceJob.AUDIT_PARTITIONS)).resolves.toBe(
        2,
      );
      expect(c.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('dispatches signing-key-rotation to KeysService.rotateIfDue', async () => {
      const c = setup();
      c.keys.rotateIfDue.mockResolvedValue(true);
      await expect(
        c.tasks.run(MaintenanceJob.SIGNING_KEY_ROTATION),
      ).resolves.toBe(true);
      expect(c.keys.rotateIfDue).toHaveBeenCalledTimes(1);
    });

    it('dispatches token-cleanup', async () => {
      const c = setup();
      await expect(c.tasks.run(MaintenanceJob.TOKEN_CLEANUP)).resolves.toEqual({
        refreshTokens: 0,
        actionTokens: 0,
      });
      expect(c.prisma.refreshToken.deleteMany).toHaveBeenCalledTimes(1);
    });

    it.each(['', 'unknown', 'AUDIT-PARTITIONS', 'token-cleanup '])(
      'throws for an unknown job name %j',
      async (name) => {
        const c = setup();
        await expect(c.tasks.run(name)).rejects.toThrow(
          `Unknown maintenance job "${name}"`,
        );
        expect(c.prisma.$queryRaw).not.toHaveBeenCalled();
        expect(c.keys.rotateIfDue).not.toHaveBeenCalled();
        expect(c.prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
      },
    );

    it('propagates task failures so BullMQ marks the job failed', async () => {
      const c = setup();
      c.keys.rotateIfDue.mockRejectedValue(new Error('db down'));
      await expect(
        c.tasks.run(MaintenanceJob.SIGNING_KEY_ROTATION),
      ).rejects.toThrow('db down');
    });
  });

  describe('ensureAuditPartitions', () => {
    it('calls the partition function with the months-ahead parameter and returns the count', async () => {
      const c = setup();
      c.prisma.$queryRaw.mockResolvedValue([{ created: 3 }]);
      await expect(c.tasks.ensureAuditPartitions()).resolves.toBe(3);

      const [strings, ...values] = c.prisma.$queryRaw.mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      expect(strings.join('?')).toContain(
        'audit_partitions.ensure_audit_log_partitions(',
      );
      expect(values).toEqual([AUDIT_PARTITIONS_AHEAD]);
      expect(AUDIT_PARTITIONS_AHEAD).toBe(3);
      expect(c.log).toHaveBeenCalledWith('Created 3 audit_logs partition(s)');
    });

    it('converts bigint / string results from the driver to a number', async () => {
      const c = setup();
      c.prisma.$queryRaw.mockResolvedValueOnce([{ created: 4n }]);
      await expect(c.tasks.ensureAuditPartitions()).resolves.toBe(4);
      c.prisma.$queryRaw.mockResolvedValueOnce([{ created: '1' }]);
      await expect(c.tasks.ensureAuditPartitions()).resolves.toBe(1);
    });

    it('returns 0 and logs nothing when partitions already exist or the result is empty', async () => {
      const c = setup();
      await expect(c.tasks.ensureAuditPartitions()).resolves.toBe(0);
      c.prisma.$queryRaw.mockResolvedValueOnce([]);
      await expect(c.tasks.ensureAuditPartitions()).resolves.toBe(0);
      expect(c.log).not.toHaveBeenCalled();
    });
  });

  describe('cleanupTokens', () => {
    it('deletes refresh and action tokens expired more than 30 days before now', async () => {
      const c = setup();
      c.prisma.refreshToken.deleteMany.mockResolvedValue({ count: 7 });
      c.prisma.actionToken.deleteMany.mockResolvedValue({ count: 2 });
      const now = new Date('2026-12-07T03:45:00.000Z');
      const cutoff = new Date(now.getTime() - 30 * DAY_MS);

      await expect(c.tasks.cleanupTokens(now)).resolves.toEqual({
        refreshTokens: 7,
        actionTokens: 2,
      });
      expect(TOKEN_RETENTION_DAYS).toBe(30);
      expect(c.prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { absoluteExpiresAt: { lt: cutoff } },
      });
      expect(c.prisma.actionToken.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: cutoff } },
      });
      expect(c.log).toHaveBeenCalledWith(
        'Token cleanup removed 7 refresh and 2 action token(s)',
      );
    });

    it('defaults "now" to the current time', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const now = new Date('2026-12-07T00:00:00.000Z');
        vi.setSystemTime(now);
        const c = setup();
        await c.tasks.cleanupTokens();
        expect(c.prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
          where: {
            absoluteExpiresAt: { lt: new Date(now.getTime() - 30 * DAY_MS) },
          },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('logs nothing when nothing was deleted', async () => {
      const c = setup();
      await c.tasks.cleanupTokens(new Date());
      expect(c.log).not.toHaveBeenCalled();
    });
  });

  describe('MAINTENANCE_SCHEDULES', () => {
    it('defines one schedule per job with a 5-field cron pattern', () => {
      expect(MAINTENANCE_SCHEDULES.map((s) => s.name).sort()).toEqual(
        Object.values(MaintenanceJob).sort(),
      );
      for (const s of MAINTENANCE_SCHEDULES) {
        expect(s.pattern.split(' ')).toHaveLength(5);
      }
    });
  });

  describe('Phase 5 jobs', () => {
    function phase5(keep?: number) {
      const prisma = {
        $executeRaw: vi.fn().mockResolvedValue(0),
        recoveryRequest: {
          updateManyAndReturn: vi.fn().mockResolvedValue([]),
        },
      };
      const audit = { record: vi.fn().mockResolvedValue(undefined) };
      const config =
        keep === undefined ? undefined : { get: vi.fn().mockReturnValue(keep) };
      const tasks = new MaintenanceTasks(
        prisma as unknown as PrismaService,
        { rotateIfDue: vi.fn() } as unknown as KeysService,
        config as never,
        audit as never,
      );
      vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      return { prisma, audit, tasks };
    }

    it('backup-prune keeps BACKUP_KEEP_VERSIONS from config and audits deletions', async () => {
      const c = phase5(3);
      c.prisma.$executeRaw.mockResolvedValue(2);
      await expect(c.tasks.run(MaintenanceJob.BACKUP_PRUNE)).resolves.toBe(2);
      expect(c.prisma.$executeRaw.mock.calls[0]?.[1]).toBe(3);
      expect(c.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'backup.pruned',
          actorType: 'system',
          metadata: { deletedVersions: 2, keepVersions: 3 },
        }),
      );
    });

    it('backup-prune without config falls back to 5 and does not audit a no-op', async () => {
      const c = phase5();
      await expect(c.tasks.pruneBackups()).resolves.toBe(0);
      expect(c.prisma.$executeRaw.mock.calls[0]?.[1]).toBe(5);
      expect(c.audit.record).not.toHaveBeenCalled();
    });

    it('recovery-expiry expires and audits each request', async () => {
      const c = phase5(5);
      c.prisma.recoveryRequest.updateManyAndReturn
        .mockResolvedValueOnce([{ id: 'r1', userId: 'u1' }])
        .mockResolvedValueOnce([{ id: 'r2', userId: 'u2' }]);
      await expect(c.tasks.run(MaintenanceJob.RECOVERY_EXPIRY)).resolves.toBe(
        2,
      );
      expect(c.audit.record).toHaveBeenCalledTimes(2);
      expect(c.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'recovery.request_expired',
          targetId: 'r2',
          metadata: { userId: 'u2', previousStatus: 'approved' },
        }),
      );
    });
  });
});
