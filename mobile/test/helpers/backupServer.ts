import { createHash } from 'node:crypto';
import { uploadBackupSchema } from '../../../backend/src/backups/backups.schemas';
import type { DeriveKey } from '../../src/backup/format';
import {
  DEVICE_ID,
  errorBody,
  FakeBackend,
  type RecordedRequest,
} from './fakeBackend';

/**
 * Phase 5 test helper: a fake /backups server on top of FakeBackend that
 * applies the real backend rules (the backend's own strict zod upload schema,
 * device signature required, 409 on a stale baseVersion, keep 5 versions).
 */
export const PASS = 'violet harbor lantern 93';
export const OTHER_PASS = 'quiet meadow copper 57!';

/** Fast stand-in for Argon2id (the real KDF is covered in format.test.ts). */
export const fastDerive: DeriveKey = async (passphrase, params) =>
  Uint8Array.from(
    createHash('sha256')
      .update(passphrase.normalize('NFKC'))
      .update(params.salt)
      .digest(),
  );

export interface ServerBackup {
  version: number;
  body: Record<string, unknown>;
  createdAt: string;
}

const servers = new WeakMap<
  FakeBackend,
  ReturnType<typeof installBackupServer>
>();

/** One backup server per fake backend (phones sharing a backend share it). */
export function backupServer(backend: FakeBackend) {
  let server = servers.get(backend);
  if (!server) {
    server = installBackupServer(backend);
    servers.set(backend, server);
  }
  return server;
}

/** Backend rules for /backups on top of FakeBackend (strict schema, 409, keep 5). */
function installBackupServer(backend: FakeBackend) {
  const store: ServerBackup[] = [];
  const latest = () => store.at(-1)?.version ?? null;
  const violations: string[] = [];
  backend.on('GET /backups', () => ({
    status: 200,
    body: {
      backups: [...store].reverse().map((b) => ({
        version: b.version,
        formatVersion: 1,
        cipher: 'AES-256-GCM',
        kdfAlgorithm: 'argon2id',
        sizeBytes: 100,
        createdAt: b.createdAt,
        createdByDevice: { id: DEVICE_ID, displayName: 'Test Phone' },
      })),
      latestVersion: latest(),
      keepVersions: 5,
      maxBytes: 262_144,
    },
  }));
  backend.on('PUT /backups', (req: RecordedRequest) => {
    const parsed = uploadBackupSchema.safeParse(req.body);
    if (!parsed.success) {
      violations.push(
        parsed.error.issues.map((i) => i.path.join('.')).join(','),
      );
      return {
        status: 400,
        body: errorBody(400, 'VALIDATION_FAILED', 'The request is invalid.'),
      };
    }
    if (!req.headers['x-oneauth-signature']) violations.push('unsigned upload');
    if (parsed.data.baseVersion !== latest()) {
      return {
        status: 409,
        body: errorBody(
          409,
          'BACKUP_VERSION_CONFLICT',
          'A newer backup exists.',
          { latestVersion: latest() },
        ),
      };
    }
    const version = (latest() ?? 0) + 1;
    const createdAt = new Date(
      1_765_000_000_000 + version * 1000,
    ).toISOString();
    store.push({
      version,
      body: req.body as Record<string, unknown>,
      createdAt,
    });
    while (store.length > 5) store.shift();
    return {
      status: 201,
      body: { version, sizeBytes: 100, createdAt, prunedVersions: 0 },
    };
  });
  const download = (b: ServerBackup | undefined) =>
    b
      ? {
          status: 200,
          body: {
            version: b.version,
            formatVersion: b.body.formatVersion,
            cipher: b.body.cipher,
            kdf: b.body.kdf,
            wrappedVaultKey: b.body.wrappedVaultKey,
            ciphertext: b.body.ciphertext,
            sizeBytes: 100,
            createdAt: b.createdAt,
            createdByDeviceId: DEVICE_ID,
          },
        }
      : { status: 404, body: errorBody(404, 'NOT_FOUND', 'Backup not found.') };
  backend.on('GET /backups/latest', () => download(store.at(-1)));
  for (let v = 1; v <= 9; v += 1) {
    backend.on(`GET /backups/${v}`, () =>
      download(store.find((b) => b.version === v)),
    );
    backend.on(`POST /backups/${v}/restored`, { status: 204 });
  }
  backend.on('DELETE /backups', () => {
    const deleted = store.length;
    store.length = 0;
    return { status: 200, body: { deleted } };
  });
  return { store, violations, latest };
}
