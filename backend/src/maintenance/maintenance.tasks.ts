import { Injectable, Logger } from '@nestjs/common';
import { KeysService } from '../keys/keys.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Months of audit_logs partitions kept ready ahead of time. */
export const AUDIT_PARTITIONS_AHEAD = 3;
/** Expired refresh / action tokens are kept this long for forensics, then deleted. */
export const TOKEN_RETENTION_DAYS = 30;

export const MaintenanceJob = {
  AUDIT_PARTITIONS: 'audit-partitions',
  SIGNING_KEY_ROTATION: 'signing-key-rotation',
  TOKEN_CLEANUP: 'token-cleanup',
} as const;
export type MaintenanceJobName =
  (typeof MaintenanceJob)[keyof typeof MaintenanceJob];

/** Job schedules (BullMQ job schedulers, idempotent upsert on every worker start). */
export const MAINTENANCE_SCHEDULES: ReadonlyArray<{
  name: MaintenanceJobName;
  pattern: string;
}> = [
  { name: MaintenanceJob.AUDIT_PARTITIONS, pattern: '15 2 * * *' },
  { name: MaintenanceJob.SIGNING_KEY_ROTATION, pattern: '0 * * * *' },
  { name: MaintenanceJob.TOKEN_CLEANUP, pattern: '45 3 * * *' },
];

/** The actual maintenance work; separated from the BullMQ processor for testing. */
@Injectable()
export class MaintenanceTasks {
  private readonly logger = new Logger(MaintenanceTasks.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly keys: KeysService,
  ) {}

  async run(name: string): Promise<unknown> {
    switch (name) {
      case MaintenanceJob.AUDIT_PARTITIONS:
        return this.ensureAuditPartitions();
      case MaintenanceJob.SIGNING_KEY_ROTATION:
        return this.rotateSigningKey();
      case MaintenanceJob.TOKEN_CLEANUP:
        return this.cleanupTokens();
      default:
        throw new Error(`Unknown maintenance job "${name}"`);
    }
  }

  /** Creates the next months' audit_logs partitions (function defined in the migration). */
  async ensureAuditPartitions(): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ created: number }>>`
      SELECT audit_partitions.ensure_audit_log_partitions(${AUDIT_PARTITIONS_AHEAD}::int) AS created`;
    const created = Number(rows[0]?.created ?? 0);
    if (created > 0)
      this.logger.log(`Created ${created} audit_logs partition(s)`);
    return created;
  }

  async rotateSigningKey(): Promise<boolean> {
    return this.keys.rotateIfDue();
  }

  /** Deletes refresh/action tokens that expired more than TOKEN_RETENTION_DAYS ago. */
  async cleanupTokens(
    now = new Date(),
  ): Promise<{ refreshTokens: number; actionTokens: number }> {
    const cutoff = new Date(now.getTime() - TOKEN_RETENTION_DAYS * 86_400_000);
    const refresh = await this.prisma.refreshToken.deleteMany({
      where: { absoluteExpiresAt: { lt: cutoff } },
    });
    const action = await this.prisma.actionToken.deleteMany({
      where: { expiresAt: { lt: cutoff } },
    });
    if (refresh.count + action.count > 0) {
      this.logger.log(
        `Token cleanup removed ${refresh.count} refresh and ${action.count} action token(s)`,
      );
    }
    return { refreshTokens: refresh.count, actionTokens: action.count };
  }
}
