import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { WRAPPED_KEY_BYTES } from './backups.schemas.js';
import { BackupsService } from './backups.service.js';

const USER = '01900000-0000-7000-8000-000000000001';
const DEVICE = '01900000-0000-7000-8000-0000000000d1';
const ctx = { ip: '203.0.113.5', requestId: 'req-1', userAgent: 'jest' };
const actor = { userId: USER, deviceId: DEVICE };

const kdf = {
  algorithm: 'argon2id' as const,
  salt: Buffer.alloc(16, 1).toString('base64'),
  memoryKiB: 19_456,
  iterations: 2,
  parallelism: 1,
};

function input(overrides: Record<string, unknown> = {}) {
  return {
    baseVersion: null,
    formatVersion: 1 as const,
    cipher: 'AES-256-GCM' as const,
    kdf,
    wrappedVaultKey: Buffer.alloc(WRAPPED_KEY_BYTES, 2).toString('base64'),
    ciphertext: Buffer.alloc(100, 3).toString('base64'),
    ...overrides,
  } as never;
}

function row(version: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `b-${version}`,
    userId: USER,
    version,
    ciphertext: new Uint8Array(Buffer.alloc(100, 3)),
    wrappedVaultKey: new Uint8Array(Buffer.alloc(WRAPPED_KEY_BYTES, 2)),
    kdf,
    cipher: 'AES-256-GCM',
    formatVersion: 1,
    createdByDeviceId: DEVICE,
    sizeBytes: 100,
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    ...overrides,
  };
}

function setup(opts: { latest?: number | null; maxBytes?: number } = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    vaultBackup: {
      findFirst: vi
        .fn()
        .mockResolvedValue(
          opts.latest ? { version: opts.latest } : null,
        ),
      create: vi.fn((args: { data: { version: number; sizeBytes: number } }) =>
        Promise.resolve({
          version: args.data.version,
          sizeBytes: args.data.sizeBytes,
          createdAt: new Date('2026-12-08T11:00:00Z'),
        }),
      ),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const prisma = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    $executeRaw: vi.fn().mockResolvedValue(0),
    vaultBackup: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    device: {
      findUnique: vi.fn().mockResolvedValue({
        displayName: 'Pixel 9',
        model: 'Pixel 9',
        user: { email: 'ana@example.com' },
      }),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  const values: Record<string, number> = {
    BACKUP_MAX_BYTES: opts.maxBytes ?? 262_144,
    BACKUP_KEEP_VERSIONS: 5,
  };
  const config = { get: (key: string) => values[key] };
  const service = new BackupsService(
    prisma as never,
    audit as never,
    notifications as never,
    config as never,
  );
  return { service, prisma, tx, audit, notifications };
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('BackupsService', () => {
  describe('upload', () => {
    it('first upload -> version 1, locked per user, audited without any ciphertext', async () => {
      const s = setup();
      const result = await s.service.upload(actor, input(), ctx);
      expect(result).toMatchObject({ version: 1, sizeBytes: 100, prunedVersions: 0 });
      expect(s.tx.$queryRaw).toHaveBeenCalledTimes(1); // SELECT ... FOR UPDATE
      const data = s.tx.vaultBackup.create.mock.calls[0]?.[0].data as Record<string, unknown>;
      expect(data).toMatchObject({
        userId: USER,
        version: 1,
        createdByDeviceId: DEVICE,
        sizeBytes: 100,
        cipher: 'AES-256-GCM',
        formatVersion: 1,
      });
      expect(Buffer.from(data.ciphertext as Uint8Array)).toEqual(Buffer.alloc(100, 3));
      const event = s.audit.record.mock.calls[0]?.[0] as { eventType: string; metadata: object };
      expect(event.eventType).toBe(AuditEvent.BACKUP_UPLOADED);
      expect(event.metadata).toEqual({
        version: 1,
        sizeBytes: 100,
        formatVersion: 1,
        kdfAlgorithm: 'argon2id',
        prunedVersions: 0,
      });
      expect(JSON.stringify(s.audit.record.mock.calls)).not.toContain(
        Buffer.alloc(100, 3).toString('base64'),
      );
    });

    it('baseVersion matches latest -> next version; keeps the last 5 (prunes <= v-5)', async () => {
      const s = setup({ latest: 7 });
      s.tx.vaultBackup.deleteMany.mockResolvedValue({ count: 1 });
      const result = await s.service.upload(actor, input({ baseVersion: 7 }), ctx);
      expect(result.version).toBe(8);
      expect(result.prunedVersions).toBe(1);
      expect(s.tx.vaultBackup.deleteMany).toHaveBeenCalledWith({
        where: { userId: USER, version: { lte: 3 } },
      });
    });

    it.each([
      ['stale baseVersion', 7, 6],
      ['first upload but a backup exists', 2, null],
      ['baseVersion given but no backup exists', null, 3],
    ])('%s -> 409 BACKUP_VERSION_CONFLICT with latestVersion, nothing written', async (_l, latest, base) => {
      const s = setup({ latest });
      const error = await caught(
        s.service.upload(actor, input({ baseVersion: base }), ctx),
      );
      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(error.code).toBe(ErrorCode.BACKUP_VERSION_CONFLICT);
      expect(error.details).toEqual({ latestVersion: latest });
      expect(s.tx.vaultBackup.create).not.toHaveBeenCalled();
      expect(s.audit.record).not.toHaveBeenCalled();
    });

    it('ciphertext above BACKUP_MAX_BYTES -> 413 BACKUP_TOO_LARGE before any DB work', async () => {
      const s = setup({ maxBytes: 4_096 });
      const error = await caught(
        s.service.upload(
          actor,
          input({ ciphertext: Buffer.alloc(4_097).toString('base64') }),
          ctx,
        ),
      );
      expect(error.getStatus()).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
      expect(error.code).toBe(ErrorCode.BACKUP_TOO_LARGE);
      expect(error.details).toEqual({ maxBytes: 4_096, sizeBytes: 4_097 });
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('exactly BACKUP_MAX_BYTES is accepted', async () => {
      const s = setup({ maxBytes: 4_096 });
      await expect(
        s.service.upload(
          actor,
          input({ ciphertext: Buffer.alloc(4_096).toString('base64') }),
          ctx,
        ),
      ).resolves.toMatchObject({ version: 1, sizeBytes: 4_096 });
    });

    it('defensive: non-base64 that bypassed the pipe -> 400', async () => {
      const s = setup();
      const error = await caught(
        s.service.upload(actor, input({ ciphertext: '***' }), ctx),
      );
      expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });
  });

  describe('download', () => {
    it('latest: returns base64 fields + kdf and audits backup.downloaded', async () => {
      const s = setup();
      s.prisma.vaultBackup.findFirst.mockResolvedValue(row(4));
      const view = await s.service.download(actor, null, ctx);
      expect(view).toMatchObject({
        version: 4,
        cipher: 'AES-256-GCM',
        formatVersion: 1,
        kdf,
        sizeBytes: 100,
        createdByDeviceId: DEVICE,
      });
      expect(Buffer.from(view.ciphertext, 'base64')).toEqual(Buffer.alloc(100, 3));
      expect(Buffer.from(view.wrappedVaultKey, 'base64')).toHaveLength(WRAPPED_KEY_BYTES);
      expect(s.prisma.vaultBackup.findFirst).toHaveBeenCalledWith({
        where: { userId: USER },
        orderBy: { version: 'desc' },
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.BACKUP_DOWNLOADED,
          result: 'success',
          metadata: { version: 4, requested: 'latest', sizeBytes: 100 },
        }),
      );
    });

    it('a specific version is looked up for THIS user only', async () => {
      const s = setup();
      s.prisma.vaultBackup.findUnique.mockResolvedValue(row(2));
      await s.service.download(actor, 2, ctx);
      expect(s.prisma.vaultBackup.findUnique).toHaveBeenCalledWith({
        where: { userId_version: { userId: USER, version: 2 } },
      });
    });

    it('nothing found -> 404 and a failure audit', async () => {
      const s = setup();
      const error = await caught(s.service.download(actor, 9, ctx));
      expect(error.getStatus()).toBe(404);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          result: 'failure',
          metadata: { reason: 'not_found', requested: 9 },
        }),
      );
    });

    it('a stored row with KDF params outside the allow-list is never handed out (404)', async () => {
      const s = setup();
      s.prisma.vaultBackup.findFirst.mockResolvedValue(
        row(1, { kdf: { ...kdf, memoryKiB: 10_000_000 } }),
      );
      expect((await caught(s.service.download(actor, null, ctx))).getStatus()).toBe(404);
    });
  });

  describe('list / restored / delete / prune', () => {
    it('list: metadata only (no ciphertext / wrapped key), newest first, limits', async () => {
      const s = setup();
      s.prisma.vaultBackup.findMany.mockResolvedValue([
        { ...row(3), createdByDevice: { id: DEVICE, displayName: 'Pixel 9' } },
        { ...row(2, { kdf: { algorithm: 'weird' } }), createdByDevice: null },
      ]);
      const list = await s.service.list(USER);
      expect(list.latestVersion).toBe(3);
      expect(list.keepVersions).toBe(5);
      expect(list.maxBytes).toBe(262_144);
      expect(list.backups[0]).toEqual({
        version: 3,
        formatVersion: 1,
        cipher: 'AES-256-GCM',
        kdfAlgorithm: 'argon2id',
        sizeBytes: 100,
        createdAt: '2026-12-08T10:00:00.000Z',
        createdByDevice: { id: DEVICE, displayName: 'Pixel 9' },
      });
      expect(list.backups[1]?.kdfAlgorithm).toBe('unknown');
      const select = (s.prisma.vaultBackup.findMany.mock.calls[0]?.[0] as { select: object }).select;
      expect(select).not.toHaveProperty('ciphertext');
      expect(select).not.toHaveProperty('wrappedVaultKey');
    });

    it('list: empty -> latestVersion null', async () => {
      const s = setup();
      expect(await s.service.list(USER)).toMatchObject({ backups: [], latestVersion: null });
    });

    it('markRestored: audits backup.restored; unknown version -> 404', async () => {
      const s = setup();
      await expect(caught(s.service.markRestored(actor, 5, ctx))).resolves.toBeInstanceOf(ApiError);
      s.prisma.vaultBackup.findUnique.mockResolvedValue({ id: 'b-5' });
      await s.service.markRestored(actor, 5, ctx);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.BACKUP_RESTORED,
          metadata: { version: 5 },
        }),
      );
    });

    it('deleteAll: deletes every version, audits and emails the user', async () => {
      const s = setup();
      s.prisma.vaultBackup.deleteMany.mockResolvedValue({ count: 3 });
      expect(await s.service.deleteAll(actor, ctx)).toEqual({ deleted: 3 });
      expect(s.prisma.vaultBackup.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.BACKUP_DELETED,
          metadata: { deletedVersions: 3 },
        }),
      );
      expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'ana@example.com',
        'backups_deleted',
        expect.objectContaining({ deviceName: 'Pixel 9', count: 3 }),
      );
    });

    it('deleteAll with nothing stored: audited, no email', async () => {
      const s = setup();
      expect(await s.service.deleteAll(actor, ctx)).toEqual({ deleted: 0 });
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledTimes(1);
    });

    it('pruneAll: audits only when something was deleted', async () => {
      const s = setup();
      expect(await s.service.pruneAll()).toBe(0);
      expect(s.audit.record).not.toHaveBeenCalled();
      s.prisma.$executeRaw.mockResolvedValue(4);
      expect(await s.service.pruneAll(2)).toBe(4);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.BACKUP_PRUNED,
          actorType: 'system',
          metadata: { deletedVersions: 4, keepVersions: 2 },
        }),
      );
    });
  });
});
