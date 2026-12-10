import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Deletes every backup version beyond the newest `keep` per user (doc 4.7:
 * keep the last N versions). Shared by the API (BackupsService.pruneAll) and
 * the worker's maintenance job. Returns the number of deleted rows.
 */
export async function pruneBackupVersions(
  prisma: Pick<PrismaService, '$executeRaw'>,
  keep: number,
): Promise<number> {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new RangeError('keep must be a positive integer');
  }
  return prisma.$executeRaw`
    DELETE FROM vault_backups vb
    USING (
      SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY version DESC) AS rn
      FROM vault_backups
    ) ranked
    WHERE vb.id = ranked.id AND ranked.rn > ${keep}`;
}
