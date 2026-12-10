import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditEvent } from '../audit/audit-events.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.schema.js';
import type { VaultBackup } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { pruneBackupVersions } from './backup-prune.js';
import {
  type BackupKdf,
  decodeBase64Strict,
  kdfSchema,
  type UploadBackupInput,
} from './backups.schemas.js';

/** Full backup as the restoring phone needs it (opaque bytes as base64). */
export interface BackupView {
  version: number;
  formatVersion: number;
  cipher: string;
  kdf: BackupKdf;
  wrappedVaultKey: string;
  ciphertext: string;
  sizeBytes: number;
  createdAt: string;
  createdByDeviceId: string | null;
}

/** List entry: metadata only, never the ciphertext or the wrapped key. */
export interface BackupMetadata {
  version: number;
  formatVersion: number;
  cipher: string;
  kdfAlgorithm: string;
  sizeBytes: number;
  createdAt: string;
  createdByDevice: { id: string; displayName: string | null } | null;
}

export interface BackupList {
  backups: BackupMetadata[];
  latestVersion: number | null;
  keepVersions: number;
  maxBytes: number;
}

export interface UploadResult {
  version: number;
  sizeBytes: number;
  createdAt: string;
  prunedVersions: number;
}

interface Actor {
  userId: string;
  deviceId: string;
}

function toView(row: VaultBackup): BackupView {
  // The stored kdf was validated on upload; parse again so a hand-edited row
  // can never hand the phone parameters outside the allow-list.
  const kdf = kdfSchema.safeParse(row.kdf);
  if (!kdf.success) throw ApiError.notFound('Backup not found.');
  return {
    version: row.version,
    formatVersion: row.formatVersion,
    cipher: row.cipher,
    kdf: kdf.data,
    wrappedVaultKey: Buffer.from(row.wrappedVaultKey).toString('base64'),
    ciphertext: Buffer.from(row.ciphertext).toString('base64'),
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
    createdByDeviceId: row.createdByDeviceId,
  };
}

function kdfAlgorithm(kdf: unknown): string {
  const parsed = kdfSchema.safeParse(kdf);
  return parsed.success ? parsed.data.algorithm : 'unknown';
}

/**
 * Backup Store (B5, doc 4.7 / 9.8). Stores opaque end-to-end encrypted vault
 * copies: the server cannot decrypt them (no passphrase, no vault key). Keeps
 * the last BACKUP_KEEP_VERSIONS versions per user and audits every upload,
 * download, restore and delete.
 */
@Injectable()
export class BackupsService {
  private readonly maxBytes: number;
  private readonly keepVersions: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    config: ConfigService<Env, true>,
  ) {
    this.maxBytes = config.get('BACKUP_MAX_BYTES', { infer: true });
    this.keepVersions = config.get('BACKUP_KEEP_VERSIONS', { infer: true });
  }

  async upload(
    actor: Actor,
    input: UploadBackupInput,
    ctx: RequestContext,
  ): Promise<UploadResult> {
    const ciphertext = decodeBase64Strict(input.ciphertext);
    const wrappedKey = decodeBase64Strict(input.wrappedVaultKey);
    if (!ciphertext || !wrappedKey) {
      // Unreachable after the zod pipe; kept as a defensive check.
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.VALIDATION_FAILED,
        'The request is invalid.',
      );
    }
    if (ciphertext.length > this.maxBytes) {
      throw new ApiError(
        HttpStatus.PAYLOAD_TOO_LARGE,
        ErrorCode.BACKUP_TOO_LARGE,
        'The backup is too large.',
        { maxBytes: this.maxBytes, sizeBytes: ciphertext.length },
      );
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      // Serialise uploads of one user (version numbers + pruning).
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR UPDATE`;
      const latest = await tx.vaultBackup.findFirst({
        where: { userId: actor.userId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const latestVersion = latest?.version ?? null;
      if (latestVersion !== input.baseVersion) {
        return { conflict: latestVersion };
      }
      const version = (latestVersion ?? 0) + 1;
      const row = await tx.vaultBackup.create({
        data: {
          userId: actor.userId,
          version,
          ciphertext: new Uint8Array(ciphertext),
          wrappedVaultKey: new Uint8Array(wrappedKey),
          kdf: input.kdf,
          cipher: input.cipher,
          formatVersion: input.formatVersion,
          createdByDeviceId: actor.deviceId,
          sizeBytes: ciphertext.length,
        },
        select: { version: true, sizeBytes: true, createdAt: true },
      });
      const pruned = await tx.vaultBackup.deleteMany({
        where: {
          userId: actor.userId,
          version: { lte: version - this.keepVersions },
        },
      });
      return { row, pruned: pruned.count };
    });

    if ('conflict' in outcome) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        ErrorCode.BACKUP_VERSION_CONFLICT,
        'A newer backup exists (uploaded from another device). Download it first.',
        { latestVersion: outcome.conflict },
      );
    }

    await this.audit.record({
      eventType: AuditEvent.BACKUP_UPLOADED,
      result: 'success',
      actorType: 'user',
      actorId: actor.userId,
      targetType: 'backup',
      deviceId: actor.deviceId,
      ctx,
      metadata: {
        version: outcome.row.version,
        sizeBytes: outcome.row.sizeBytes,
        formatVersion: input.formatVersion,
        kdfAlgorithm: input.kdf.algorithm,
        prunedVersions: outcome.pruned,
      },
    });
    return {
      version: outcome.row.version,
      sizeBytes: outcome.row.sizeBytes,
      createdAt: outcome.row.createdAt.toISOString(),
      prunedVersions: outcome.pruned,
    };
  }

  async list(userId: string): Promise<BackupList> {
    const rows = await this.prisma.vaultBackup.findMany({
      where: { userId },
      orderBy: { version: 'desc' },
      take: this.keepVersions,
      select: {
        version: true,
        formatVersion: true,
        cipher: true,
        kdf: true,
        sizeBytes: true,
        createdAt: true,
        createdByDevice: { select: { id: true, displayName: true } },
      },
    });
    return {
      backups: rows.map((row) => ({
        version: row.version,
        formatVersion: row.formatVersion,
        cipher: row.cipher,
        kdfAlgorithm: kdfAlgorithm(row.kdf),
        sizeBytes: row.sizeBytes,
        createdAt: row.createdAt.toISOString(),
        createdByDevice: row.createdByDevice,
      })),
      latestVersion: rows[0]?.version ?? null,
      keepVersions: this.keepVersions,
      maxBytes: this.maxBytes,
    };
  }

  /** latest when version is null. Device-signed + rate limited + audited (doc 9.8). */
  async download(
    actor: Actor,
    version: number | null,
    ctx: RequestContext,
  ): Promise<BackupView> {
    const row =
      version === null
        ? await this.prisma.vaultBackup.findFirst({
            where: { userId: actor.userId },
            orderBy: { version: 'desc' },
          })
        : await this.prisma.vaultBackup.findUnique({
            where: {
              userId_version: { userId: actor.userId, version },
            },
          });
    if (!row) {
      await this.audit.record({
        eventType: AuditEvent.BACKUP_DOWNLOADED,
        result: 'failure',
        actorType: 'user',
        actorId: actor.userId,
        targetType: 'backup',
        deviceId: actor.deviceId,
        ctx,
        metadata: { reason: 'not_found', requested: version ?? 'latest' },
      });
      throw ApiError.notFound('Backup not found.');
    }
    const view = toView(row);
    await this.audit.record({
      eventType: AuditEvent.BACKUP_DOWNLOADED,
      result: 'success',
      actorType: 'user',
      actorId: actor.userId,
      targetType: 'backup',
      deviceId: actor.deviceId,
      ctx,
      metadata: {
        version: row.version,
        requested: version ?? 'latest',
        sizeBytes: row.sizeBytes,
      },
    });
    return view;
  }

  /** The phone reports a successful restore (doc 4.7 sequence: "Audit: backup.restored"). */
  async markRestored(
    actor: Actor,
    version: number,
    ctx: RequestContext,
  ): Promise<void> {
    const exists = await this.prisma.vaultBackup.findUnique({
      where: { userId_version: { userId: actor.userId, version } },
      select: { id: true },
    });
    if (!exists) throw ApiError.notFound('Backup not found.');
    await this.audit.record({
      eventType: AuditEvent.BACKUP_RESTORED,
      result: 'success',
      actorType: 'user',
      actorId: actor.userId,
      targetType: 'backup',
      deviceId: actor.deviceId,
      ctx,
      metadata: { version },
    });
  }

  /** Turn backup off: delete every version of the user (device-signed). */
  async deleteAll(
    actor: Actor,
    ctx: RequestContext,
  ): Promise<{ deleted: number }> {
    const result = await this.prisma.vaultBackup.deleteMany({
      where: { userId: actor.userId },
    });
    await this.audit.record({
      eventType: AuditEvent.BACKUP_DELETED,
      result: 'success',
      actorType: 'user',
      actorId: actor.userId,
      targetType: 'backup',
      deviceId: actor.deviceId,
      ctx,
      metadata: { deletedVersions: result.count },
    });
    if (result.count > 0) {
      const device = await this.prisma.device.findUnique({
        where: { id: actor.deviceId },
        select: { displayName: true, model: true, user: { select: { email: true } } },
      });
      if (device) {
        await this.notifications.sendEmailBestEffort(
          device.user.email,
          'backups_deleted',
          {
            at: new Date().toISOString(),
            deviceName: device.displayName ?? device.model ?? 'a device',
            count: result.count,
          },
        );
      }
    }
    return { deleted: result.count };
  }

  /**
   * Maintenance safety net (worker): uploads already prune inline, this
   * removes versions beyond the limit for every user (e.g. after the limit
   * was lowered). Returns the number of deleted rows.
   */
  async pruneAll(keep = this.keepVersions): Promise<number> {
    const deleted = await pruneBackupVersions(this.prisma, keep);
    if (deleted > 0) {
      await this.audit.record({
        eventType: AuditEvent.BACKUP_PRUNED,
        result: 'success',
        actorType: 'system',
        metadata: { deletedVersions: deleted, keepVersions: keep },
      });
    }
    return deleted;
  }
}
