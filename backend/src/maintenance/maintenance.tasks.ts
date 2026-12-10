import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { pruneBackupVersions } from '../backups/backup-prune.js';
import type { Env } from '../config/env.schema.js';
import { KeysService } from '../keys/keys.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { expireRecoveryRequests } from '../recovery/recovery-expiry.js';

/** Months of audit_logs partitions kept ready ahead of time. */
export const AUDIT_PARTITIONS_AHEAD = 3;
/** Expired refresh / action tokens are kept this long for forensics, then deleted. */
export const TOKEN_RETENTION_DAYS = 30;

export const MaintenanceJob = {
  AUDIT_PARTITIONS: 'audit-partitions',
  SIGNING_KEY_ROTATION: 'signing-key-rotation',
  TOKEN_CLEANUP: 'token-cleanup',
  /** Phase 5: keep the last BACKUP_KEEP_VERSIONS backups per user (doc 4.7). */
  BACKUP_PRUNE: 'backup-prune',
  /** Phase 5: expire undecided recovery requests and unused tickets (doc 4.8). */
  RECOVERY_EXPIRY: 'recovery-expiry',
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
  { name: MaintenanceJob.BACKUP_PRUNE, pattern: '30 4 * * *' },
  { name: MaintenanceJob.RECOVERY_EXPIRY, pattern: '*/15 * * * *' },
];

/** Fallback when no ConfigService is wired (unit tests): the env default. */
const DEFAULT_KEEP_VERSIONS = 5;

/** The actual maintenance work; separated from the BullMQ processor for testing. */
@Injectable()
export class MaintenanceTasks {
  private readonly logger = new Logger(MaintenanceTasks.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly keys: KeysService,
    @Optional() private readonly config?: ConfigService<Env, true>,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async run(name: string): Promise<unknown> {
    switch (name) {
      case MaintenanceJob.AUDIT_PARTITIONS:
        return this.ensureAuditPartitions();
      case MaintenanceJob.SIGNING_KEY_ROTATION:
        return this.rotateSigningKey();
      case MaintenanceJob.TOKEN_CLEANUP:
        return this.cleanupTokens();
      case MaintenanceJob.BACKUP_PRUNE:
        return this.pruneBackups();
      case MaintenanceJob.RECOVERY_EXPIRY:
        return this.expireRecoveryRequests();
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

  /** Deletes backup versions beyond the per-user limit (safety net; uploads prune inline). */
  async pruneBackups(): Promise<number> {
    const keep =
      this.config?.get('BACKUP_KEEP_VERSIONS', { infer: true }) ??
      DEFAULT_KEEP_VERSIONS;
    const deleted = await pruneBackupVersions(this.prisma, keep);
    if (deleted > 0) {
      this.logger.log(`Backup prune removed ${deleted} old version(s)`);
      await this.audit?.record({
        eventType: AuditEvent.BACKUP_PRUNED,
        result: 'success',
        actorType: 'system',
        metadata: { deletedVersions: deleted, keepVersions: keep },
      });
    }
    return deleted;
  }

  /** Marks undecided requests / unused tickets as expired and audits each. */
  async expireRecoveryRequests(now = new Date()): Promise<number> {
    const expired = await expireRecoveryRequests(this.prisma, now);
    for (const row of expired) {
      await this.audit?.record({
        eventType: AuditEvent.RECOVERY_REQUEST_EXPIRED,
        result: 'success',
        actorType: 'system',
        targetType: 'recovery_request',
        targetId: row.id,
        metadata: { userId: row.userId, previousStatus: row.previousStatus },
      });
    }
    if (expired.length > 0)
      this.logger.log(`Expired ${expired.length} recovery request(s)`);
    return expired.length;
  }
}
