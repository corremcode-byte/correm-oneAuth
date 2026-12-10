import { randomBytes } from 'node:crypto';
import { BackupService } from '../../src/backup/BackupService';
import { deriveWrappingKey } from '../../src/backup/format';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';
import { useBackupStore } from '../../src/stores/backupStore';
import { expoAead } from '../../src/vault/aead';
import {
  backupServer,
  fastDerive,
  OTHER_PASS,
  PASS,
} from '../helpers/backupServer';
import {
  errorBody,
  FakeBackend,
  makeServices,
  tokenPair,
  DEVICE_ID,
} from '../helpers/fakeBackend';
import { account, addAccount, secretFor } from '../helpers/vault';

interface Timer {
  fn: () => void;
  ms: number;
}

async function phone(
  options: { backend?: FakeBackend; online?: () => boolean } = {},
) {
  const ctx = makeServices(options);
  const server = backupServer(ctx.backend);
  await ctx.keys.generateKey();
  await ctx.storage.setDeviceId(DEVICE_ID);
  await ctx.client.acceptTokens(tokenPair(1));
  await ctx.vault.unlock();
  const timers: Timer[] = [];
  const backup = new BackupService({
    api: ctx.services.api,
    vault: ctx.vault,
    storage: ctx.storage,
    aead: expoAead,
    randomBytes: (n) => Uint8Array.from(randomBytes(n)),
    derive: fastDerive,
    setTimer: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h as Timer);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  /** Fires every queued timer once (and waits for the async work). */
  const flushTimers = async () => {
    const due = timers.splice(0);
    for (const t of due) t.fn();
    await new Promise((r) => setTimeout(r, 20));
  };
  return { ...ctx, server, backup, timers, flushTimers };
}

beforeEach(() => useBackupStore.getState().reset());

describe('BackupService: turn on', () => {
  it('weak passphrase -> weak_passphrase; nothing stored or sent', async () => {
    const p = await phone();
    await expect(p.backup.enable('short')).rejects.toMatchObject({
      kind: 'weak_passphrase',
    });
    expect(await p.storage.getBackupKey()).toBeNull();
    expect(p.backend.calls('PUT /backups')).toHaveLength(0);
  });

  it('first upload: signed (one prompt), matches the backend schema, passphrase never stored or sent', async () => {
    const p = await phone();
    await addAccount(p.vault, account({ secret: secretFor(1) }));
    const prompts = p.keys.prompts.length;
    await expect(p.backup.enable(PASS)).resolves.toEqual({ uploaded: true });
    expect(p.server.violations).toEqual([]);
    expect(p.server.store).toHaveLength(1);
    const body = p.backend.calls('PUT /backups')[0]!.body as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      baseVersion: null,
      formatVersion: 1,
      cipher: 'AES-256-GCM',
    });
    expect(body.kdf).toMatchObject({
      algorithm: 'argon2id',
      memoryKiB: 19_456,
      iterations: 2,
      parallelism: 1,
    });
    expect(p.keys.prompts.slice(prompts)).toEqual([
      'Confirm to back up your accounts',
    ]);
    // Nothing secret leaves the phone or is kept: no passphrase, no TOTP secret.
    const everything = JSON.stringify([
      p.backend.requests.map((r) => r.body),
      [...p.kv.data.values()],
    ]);
    expect(everything).not.toContain(PASS);
    expect(everything).not.toContain(secretFor(1));
    expect(useBackupStore.getState()).toMatchObject({
      enabled: true,
      version: 1,
      pending: false,
      phase: 'idle',
    });
  });

  it('server already has backups (another phone): the new chain continues from latestVersion', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    const q = await phone({ backend: p.backend });
    await q.backup.enable(OTHER_PASS);
    expect(p.server.store.map((b) => b.version)).toEqual([1, 2]);
  });

  it('offline: backup is on, upload waits and is retried with backoff', async () => {
    let online = true;
    const p = await phone({ online: () => online });
    online = false;
    // listBackups needs the network: turning on offline fails cleanly.
    await expect(p.backup.enable(PASS)).rejects.toMatchObject({
      kind: 'offline',
    });
    expect(p.backup.isEnabled()).toBe(false);

    online = true;
    p.backend.set('PUT /backups', () => {
      throw new TypeError('Network request failed');
    });
    await expect(p.backup.enable(PASS)).resolves.toEqual({ uploaded: false });
    expect(p.backup.isEnabled()).toBe(true);
    expect(useBackupStore.getState()).toMatchObject({
      enabled: true,
      pending: true,
      phase: 'waiting',
    });
    expect(p.timers.map((t) => t.ms)).toEqual([30_000]);
  });

  it('biometric prompt cancelled on the first upload: on, waiting for "Back up now"', async () => {
    const p = await phone();
    p.keys.nextSignError = new DeviceKeyError('canceled', 'Cancelled');
    await expect(p.backup.enable(PASS)).resolves.toEqual({ uploaded: false });
    expect(useBackupStore.getState()).toMatchObject({
      enabled: true,
      pending: true,
      phase: 'waiting',
    });
    expect(p.timers).toHaveLength(0);
    await p.backup.backupNow();
    expect(useBackupStore.getState()).toMatchObject({
      pending: false,
      version: 1,
    });
  });

  it('locked vault -> locked', async () => {
    const p = await phone();
    p.vault.lock();
    await expect(p.backup.enable(PASS)).rejects.toMatchObject({
      kind: 'locked',
    });
  });
});

describe('BackupService: auto-backup', () => {
  it('several quick changes -> ONE debounced upload with the newest accounts', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.backup.start();
    await addAccount(p.vault, account({ issuer: 'A', secret: secretFor(2) }));
    await addAccount(p.vault, account({ issuer: 'B', secret: secretFor(3) }));
    await new Promise((r) => setTimeout(r, 10));
    expect(p.timers.map((t) => t.ms)).toEqual([5_000]);
    expect(useBackupStore.getState().pending).toBe(true);
    await p.flushTimers();
    expect(p.backend.calls('PUT /backups')).toHaveLength(2);
    expect(p.server.store.at(-1)!.version).toBe(2);
    expect(useBackupStore.getState()).toMatchObject({
      pending: false,
      version: 2,
    });
  });

  it('lock/unlock alone uploads nothing', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.backup.start();
    p.vault.lock();
    await p.vault.unlock();
    await new Promise((r) => setTimeout(r, 10));
    expect(p.timers).toHaveLength(0);
  });

  it('network failure -> retry 30 s, then 2 min; success resets', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.backup.start();
    const ok = p.backend.calls('PUT /backups').length;
    let fail = 2;
    const original = p.backend;
    original.set('PUT /backups', () => {
      if (fail > 0) {
        fail -= 1;
        throw new TypeError('Network request failed');
      }
      return {
        status: 201,
        body: {
          version: 2,
          sizeBytes: 1,
          createdAt: new Date().toISOString(),
          prunedVersions: 0,
        },
      };
    });
    await addAccount(p.vault, account({ issuer: 'A', secret: secretFor(4) }));
    await new Promise((r) => setTimeout(r, 10));
    await p.flushTimers();
    expect(p.timers.map((t) => t.ms)).toEqual([30_000]);
    await p.flushTimers();
    expect(p.timers.map((t) => t.ms)).toEqual([120_000]);
    await p.flushTimers();
    expect(p.timers).toHaveLength(0);
    expect(p.backend.calls('PUT /backups').length).toBe(ok + 3);
    expect(useBackupStore.getState().pending).toBe(false);
  });

  it('409 (newer backup from another phone) -> conflict, no automatic retry; overwrite resolves it', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.backup.start();
    const other = await phone({ backend: p.backend });
    await other.backup.enable(OTHER_PASS); // server now at version 2
    await addAccount(p.vault, account({ issuer: 'A', secret: secretFor(5) }));
    await new Promise((r) => setTimeout(r, 10));
    await p.flushTimers();
    expect(useBackupStore.getState()).toMatchObject({
      phase: 'conflict',
      pending: true,
    });
    expect(useBackupStore.getState().message).toMatch(/newer backup/);
    expect(p.timers).toHaveLength(0);
    await expect(p.backup.backupNow()).rejects.toMatchObject({
      kind: 'conflict',
    });
    await p.backup.backupNow({ overwrite: true });
    expect(p.server.store.at(-1)!.version).toBe(3);
    expect(useBackupStore.getState()).toMatchObject({
      phase: 'idle',
      pending: false,
      version: 3,
    });
  });

  it('413 too large -> too_large, waits for the user', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    p.backend.set('PUT /backups', {
      status: 413,
      body: errorBody(413, 'BACKUP_TOO_LARGE', 'The backup is too large.', {
        maxBytes: 1,
        sizeBytes: 2,
      }),
    });
    await expect(p.backup.backupNow()).rejects.toMatchObject({
      kind: 'too_large',
    });
    expect(useBackupStore.getState().phase).toBe('error');
  });

  it('stop() (sign-out) cancels the timer and forgets the in-memory state', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.backup.start();
    await addAccount(p.vault, account({ issuer: 'A', secret: secretFor(6) }));
    await new Promise((r) => setTimeout(r, 10));
    expect(p.timers).toHaveLength(1);
    p.backup.stop();
    expect(p.timers).toHaveLength(0);
    expect(useBackupStore.getState().enabled).toBeNull();
  });
});

describe('BackupService: passphrase change, turn off', () => {
  it('change passphrase: same backup key, new salt; new version opens only with the new passphrase', async () => {
    const p = await phone();
    await addAccount(p.vault, account({ secret: secretFor(7) }));
    await p.backup.enable(PASS);
    const key = await p.storage.getBackupKey();
    const salt1 = (p.server.store[0]!.body.kdf as { salt: string }).salt;
    await p.backup.changePassphrase(OTHER_PASS);
    expect(await p.storage.getBackupKey()).toBe(key);
    const salt2 = (p.server.store[1]!.body.kdf as { salt: string }).salt;
    expect(salt2).not.toBe(salt1);

    const fresh = await phone({ backend: p.backend });
    await expect(fresh.backup.prepareRestore(PASS, null)).rejects.toMatchObject(
      { kind: 'wrong_passphrase' },
    );
    await expect(
      fresh.backup.prepareRestore(OTHER_PASS, null),
    ).resolves.toMatchObject({ version: 2, accountCount: 1 });
    // The old version still opens with the old passphrase.
    await expect(fresh.backup.prepareRestore(PASS, 1)).resolves.toMatchObject({
      version: 1,
    });
  });

  it('change passphrase when backup is off -> not_enabled', async () => {
    const p = await phone();
    await expect(p.backup.changePassphrase(OTHER_PASS)).rejects.toMatchObject({
      kind: 'not_enabled',
    });
  });

  it('turn off: signed DELETE of every version, then the local key is gone', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.backup.backupNow();
    await expect(p.backup.disable()).resolves.toBe(2);
    expect(p.server.store).toHaveLength(0);
    expect(
      p.backend.calls('DELETE /backups')[0]!.headers['x-oneauth-signature'],
    ).toBeDefined();
    expect(await p.storage.getBackupKey()).toBeNull();
    expect(await p.storage.getBackupState()).toBeNull();
    expect(useBackupStore.getState()).toMatchObject({ enabled: false });
  });

  it('turn off fails (offline) -> backup stays on locally', async () => {
    let online = true;
    const p = await phone({ online: () => online });
    await p.backup.enable(PASS);
    online = false;
    await expect(p.backup.disable()).rejects.toMatchObject({ kind: 'offline' });
    expect(p.backup.isEnabled()).toBe(true);
  });

  it('sign-out (clearSession) removes the backup key and settings', async () => {
    const p = await phone();
    await p.backup.enable(PASS);
    await p.storage.clearSession();
    expect(await p.storage.getBackupKey()).toBeNull();
    expect(await p.storage.getBackupState()).toBeNull();
  });
});

describe('BackupService: restore on a new phone', () => {
  async function oldPhoneWithBackup(n = 2) {
    const old = await phone();
    for (let i = 0; i < n; i += 1)
      await addAccount(
        old.vault,
        account({ issuer: `Old ${i}`, secret: secretFor(20 + i) }),
      );
    await old.backup.enable(PASS);
    return old;
  }

  it('no backup -> no_backup', async () => {
    const p = await phone();
    await expect(p.backup.prepareRestore(PASS, null)).rejects.toMatchObject({
      kind: 'no_backup',
    });
  });

  it('wrong passphrase -> wrong_passphrase, the vault is untouched', async () => {
    const old = await oldPhoneWithBackup();
    const fresh = await phone({ backend: old.backend });
    await addAccount(
      fresh.vault,
      account({ issuer: 'Mine', secret: secretFor(40) }),
    );
    await expect(
      fresh.backup.prepareRestore('wrong passphrase here', null),
    ).rejects.toMatchObject({ kind: 'wrong_passphrase' });
    expect(fresh.vault.listAccounts().map((a) => a.issuer)).toEqual(['Mine']);
    expect(fresh.backup.hasPendingRestore()).toBe(false);
  });

  it('download is device-signed and not retried; then merge -> audit restored, backup turned on with the same key', async () => {
    const old = await oldPhoneWithBackup();
    const fresh = await phone({ backend: old.backend });
    await addAccount(
      fresh.vault,
      account({ issuer: 'Mine', secret: secretFor(41) }),
    );
    const preview = await fresh.backup.prepareRestore(PASS, null);
    expect(preview).toMatchObject({ version: 1, accountCount: 2 });
    expect(
      fresh.backend.calls('GET /backups/latest')[0]!.headers[
        'x-oneauth-signature'
      ],
    ).toBeDefined();
    const summary = await fresh.backup.completeRestore('merge');
    expect(summary).toMatchObject({ added: 2, total: 3 });
    expect(fresh.backend.calls('POST /backups/1/restored')).toHaveLength(1);
    expect(await fresh.storage.getBackupKey()).toBe(
      await old.storage.getBackupKey(),
    );
    // Local "Mine" is not in the backup yet -> pending upload on version 1.
    expect(useBackupStore.getState()).toMatchObject({
      enabled: true,
      version: 1,
      pending: true,
    });
    await fresh.backup.backupNow();
    expect(old.server.store.at(-1)!.version).toBe(2);
  });

  it('replace from the newest version -> nothing pending', async () => {
    const old = await oldPhoneWithBackup(3);
    const fresh = await phone({ backend: old.backend });
    await fresh.backup.prepareRestore(PASS, null);
    const summary = await fresh.backup.completeRestore('replace');
    expect(summary).toMatchObject({ mode: 'replace', total: 3 });
    expect(useBackupStore.getState()).toMatchObject({
      enabled: true,
      pending: false,
      version: 1,
    });
  });

  it('an OLDER version restores, and the next upload is based on the newest server version', async () => {
    const old = await oldPhoneWithBackup(1);
    await addAccount(
      old.vault,
      account({ issuer: 'Later', secret: secretFor(50) }),
    );
    await old.backup.backupNow(); // version 2
    const fresh = await phone({ backend: old.backend });
    await expect(fresh.backup.prepareRestore(PASS, 1)).resolves.toMatchObject({
      version: 1,
      accountCount: 1,
    });
    await fresh.backup.completeRestore('replace');
    expect(useBackupStore.getState()).toMatchObject({
      version: 2,
      pending: true,
    });
    await fresh.backup.backupNow();
    expect(old.server.store.at(-1)!.version).toBe(3);
  });

  it('complete without prepare -> no_restore_pending; cancelRestore forgets the key', async () => {
    const old = await oldPhoneWithBackup();
    const fresh = await phone({ backend: old.backend });
    await expect(fresh.backup.completeRestore('merge')).rejects.toMatchObject({
      kind: 'no_restore_pending',
    });
    await fresh.backup.prepareRestore(PASS, null);
    fresh.backup.cancelRestore();
    await expect(fresh.backup.completeRestore('merge')).rejects.toMatchObject({
      kind: 'no_restore_pending',
    });
  });

  it('a backup with a format from the future -> unsupported_format', async () => {
    const old = await oldPhoneWithBackup();
    old.server.store[0]!.body.formatVersion = 2;
    const fresh = await phone({ backend: old.backend });
    await expect(fresh.backup.prepareRestore(PASS, null)).rejects.toMatchObject(
      { kind: 'unsupported_format' },
    );
  });

  it('download rate limited (429) -> ApiError with retry hint, nothing restored', async () => {
    const old = await oldPhoneWithBackup();
    old.backend.set('GET /backups/latest', {
      status: 429,
      body: errorBody(429, 'RATE_LIMITED', 'Too many requests.'),
      headers: { 'Retry-After': '120' },
    });
    const fresh = await phone({ backend: old.backend });
    await expect(fresh.backup.prepareRestore(PASS, null)).rejects.toMatchObject(
      { status: 429, retryAfterSeconds: 120 },
    );
  });

  it('real Argon2id end to end (enable on one phone, restore on another)', async () => {
    const backend = new FakeBackend();
    const old = await phone({ backend });
    await addAccount(
      old.vault,
      account({ issuer: 'Real KDF', secret: secretFor(60) }),
    );
    const real = new BackupService({
      api: old.services.api,
      vault: old.vault,
      storage: old.storage,
      aead: expoAead,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      derive: deriveWrappingKey,
    });
    await real.enable(PASS);
    const freshCtx = await phone({ backend });
    const restorer = new BackupService({
      api: freshCtx.services.api,
      vault: freshCtx.vault,
      storage: freshCtx.storage,
      aead: expoAead,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      derive: deriveWrappingKey,
    });
    await restorer.prepareRestore(PASS, null);
    await restorer.completeRestore('replace');
    expect(freshCtx.vault.listAccounts().map((a) => a.issuer)).toEqual([
      'Real KDF',
    ]);
  }, 90_000);
});
