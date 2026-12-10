import {
  createCipheriv,
  createDecipheriv,
  randomBytes as nodeRandomBytes,
} from 'node:crypto';
import { DATA_AAD } from '../../src/backup/format';
import { expoAead } from '../../src/vault/aead';
import { VaultService } from '../../src/vault/VaultService';
import { memoryBackend, memoryFileStore } from '../helpers/fakeBackend';
import { SecureStorage } from '../../src/security/secureStorage';
import { account, addAccount, RFC_SECRET, secretFor } from '../helpers/vault';

const rnd = (n: number) => Uint8Array.from(nodeRandomBytes(n));

function makeVault() {
  const storage = new SecureStorage(memoryBackend());
  const files = memoryFileStore();
  const vault = new VaultService({
    keys: storage,
    files,
    aead: expoAead,
    randomBytes: rnd,
    now: () => 1_765_000_000_000,
  });
  return { vault, storage, files };
}

/** Independent node:crypto decryption of the backup ciphertext. */
function nodeOpen(key: Uint8Array, sealed: Uint8Array): unknown {
  const d = createDecipheriv('aes-256-gcm', key, sealed.slice(0, 12));
  d.setAAD(DATA_AAD);
  d.setAuthTag(sealed.slice(sealed.length - 16));
  return JSON.parse(
    Buffer.concat([
      d.update(sealed.slice(12, sealed.length - 16)),
      d.final(),
    ]).toString('utf8'),
  );
}

function nodeSeal(key: Uint8Array, doc: unknown): Uint8Array {
  const iv = nodeRandomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(DATA_AAD);
  const ct = Buffer.concat([
    c.update(Buffer.from(JSON.stringify(doc), 'utf8')),
    c.final(),
  ]);
  return Uint8Array.from(Buffer.concat([iv, ct, c.getAuthTag()]));
}

async function phoneWith(n: number, offset = 0) {
  const ctx = makeVault();
  await ctx.vault.unlock();
  for (let i = 0; i < n; i += 1) {
    await addAccount(
      ctx.vault,
      account({ issuer: `Site ${i + offset}`, secret: secretFor(i + offset) }),
    );
  }
  return ctx;
}

describe('VaultService backup export', () => {
  it('exports ciphertext only; node:crypto decrypts it to the documented v1 document', async () => {
    const { vault } = await phoneWith(2);
    const key = rnd(32);
    const { ciphertext, accountCount } = await vault.exportBackup(key);
    expect(accountCount).toBe(2);
    // No secret in the clear anywhere in the output.
    expect(Buffer.from(ciphertext).toString('latin1')).not.toContain(
      secretFor(0),
    );
    const doc = nodeOpen(key, ciphertext) as {
      format: string;
      version: number;
      createdAt: number;
      entries: { secret: string; issuer: string }[];
    };
    expect(doc.format).toBe('oneauth-backup');
    expect(doc.version).toBe(1);
    expect(doc.createdAt).toBe(1_765_000_000_000);
    expect(doc.entries.map((e) => e.issuer)).toEqual(['Site 0', 'Site 1']);
    expect(doc.entries[0]!.secret).toBe(secretFor(0));
  });

  it('locked vault -> BackupError locked (nothing exported)', async () => {
    const { vault } = makeVault();
    await expect(vault.exportBackup(rnd(32))).rejects.toMatchObject({
      kind: 'locked',
    });
  });

  it('contentRevision moves on every saved change, not on lock/unlock', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const r0 = vault.contentRevision();
    const added = await addAccount(vault, account());
    expect(vault.contentRevision()).toBe(r0 + 1);
    vault.lock();
    await vault.unlock();
    expect(vault.contentRevision()).toBe(r0 + 1);
    await vault.update(added.id, {
      issuer: 'GitHub 2',
      accountName: 'alice@example.com',
      iconKey: 'generic',
    });
    expect(vault.contentRevision()).toBe(r0 + 2);
  });
});

describe('VaultService restore', () => {
  it('inspect: count + date, nothing changed', async () => {
    const source = await phoneWith(3);
    const key = rnd(32);
    const { ciphertext } = await source.vault.exportBackup(key);
    const target = await phoneWith(1, 10);
    await expect(target.vault.inspectBackup(key, ciphertext)).resolves.toEqual({
      accountCount: 3,
      createdAt: 1_765_000_000_000,
    });
    expect(target.vault.listAccounts()).toHaveLength(1);
  });

  it('merge: keeps local accounts, adds missing ones, skips duplicates (same secret or same issuer+name)', async () => {
    const source = await phoneWith(3);
    const key = rnd(32);
    const { ciphertext } = await source.vault.exportBackup(key);
    const target = makeVault();
    await target.vault.unlock();
    await addAccount(
      target.vault,
      account({ issuer: 'Local only', secret: secretFor(50) }),
    );
    await addAccount(
      target.vault,
      account({ issuer: 'Site 0', secret: secretFor(0) }),
    ); // same secret
    await addAccount(
      target.vault,
      account({ issuer: 'site 1', secret: secretFor(60) }),
    ); // same issuer+name (case-folded)
    const summary = await target.vault.restoreBackup(key, ciphertext, 'merge');
    expect(summary).toEqual({
      mode: 'merge',
      added: 1,
      updated: 0,
      skipped: 2,
      total: 4,
    });
    expect(target.vault.listAccounts().map((a) => a.issuer)).toEqual([
      'Local only',
      'Site 0',
      'site 1',
      'Site 2',
    ]);
  });

  it('merge: an HOTP counter only moves forward', async () => {
    const key = rnd(32);
    const source = makeVault();
    await source.vault.unlock();
    const hotp = await addAccount(
      source.vault,
      account({ type: 'hotp', issuer: 'Bank', secret: RFC_SECRET, counter: 0 }),
    );
    for (let i = 0; i < 5; i += 1) await source.vault.nextHotp(hotp.id); // counter 5
    const { ciphertext } = await source.vault.exportBackup(key);

    const behind = makeVault();
    await behind.vault.unlock();
    await addAccount(
      behind.vault,
      account({ type: 'hotp', issuer: 'Bank', secret: RFC_SECRET, counter: 2 }),
    );
    const s1 = await behind.vault.restoreBackup(key, ciphertext, 'merge');
    expect(s1.updated).toBe(1);
    expect(behind.vault.listAccounts()[0]!.counter).toBe(5);

    const ahead = makeVault();
    await ahead.vault.unlock();
    await addAccount(
      ahead.vault,
      account({ type: 'hotp', issuer: 'Bank', secret: RFC_SECRET, counter: 9 }),
    );
    const s2 = await ahead.vault.restoreBackup(key, ciphertext, 'merge');
    expect(s2).toMatchObject({ updated: 0, skipped: 1 });
    expect(ahead.vault.listAccounts()[0]!.counter).toBe(9);
  });

  it('replace: the vault becomes exactly the backup (persisted, survives lock/unlock)', async () => {
    const source = await phoneWith(2);
    const key = rnd(32);
    const { ciphertext } = await source.vault.exportBackup(key);
    const target = await phoneWith(3, 20);
    const before = target.vault.contentRevision();
    const summary = await target.vault.restoreBackup(
      key,
      ciphertext,
      'replace',
    );
    expect(summary).toEqual({
      mode: 'replace',
      added: 2,
      updated: 0,
      skipped: 0,
      total: 2,
    });
    expect(target.vault.contentRevision()).toBe(before + 1);
    target.vault.lock();
    await target.vault.unlock();
    expect(target.vault.listAccounts().map((a) => a.issuer)).toEqual([
      'Site 0',
      'Site 1',
    ]);
    // Codes work for restored accounts.
    expect(
      target.vault.totpCodes(target.vault.listAccounts()[0]!.id).code,
    ).toMatch(/^\d{6}$/);
  });

  it('damaged local vault (key missing): replace + discardUnreadable writes a NEW key; without the flag nothing is touched', async () => {
    const source = await phoneWith(2);
    const key = rnd(32);
    const { ciphertext } = await source.vault.exportBackup(key);

    const broken = await phoneWith(1, 30);
    broken.vault.lock();
    await broken.storage.deleteVaultKey();
    await expect(broken.vault.unlock()).rejects.toMatchObject({
      kind: 'key_missing',
    });
    const damaged = broken.files.contents();

    await expect(
      broken.vault.restoreBackup(key, ciphertext, 'merge', {
        discardUnreadable: true,
      }),
    ).rejects.toMatchObject({ kind: 'locked' });
    await expect(
      broken.vault.restoreBackup(key, ciphertext, 'replace'),
    ).rejects.toMatchObject({ kind: 'locked' });
    expect(broken.files.contents()).toBe(damaged);

    const summary = await broken.vault.restoreBackup(
      key,
      ciphertext,
      'replace',
      { discardUnreadable: true },
    );
    expect(summary.total).toBe(2);
    expect(await broken.storage.getVaultKey()).not.toBeNull();
    broken.vault.lock();
    await broken.vault.unlock();
    expect(broken.vault.listAccounts()).toHaveLength(2);
  });

  it('wrong key / tampered data -> corrupt; vault unchanged', async () => {
    const source = await phoneWith(1);
    const key = rnd(32);
    const { ciphertext } = await source.vault.exportBackup(key);
    const target = await phoneWith(1, 40);
    await expect(
      target.vault.restoreBackup(rnd(32), ciphertext, 'replace'),
    ).rejects.toMatchObject({ kind: 'corrupt' });
    const flipped = ciphertext.slice();
    flipped[15] = flipped[15]! ^ 1;
    await expect(
      target.vault.restoreBackup(key, flipped, 'merge'),
    ).rejects.toMatchObject({ kind: 'corrupt' });
    expect(target.vault.listAccounts().map((a) => a.issuer)).toEqual([
      'Site 40',
    ]);
  });

  it('a document from a newer app version -> unsupported_format; a malformed one -> corrupt', async () => {
    const key = rnd(32);
    const target = await phoneWith(1);
    const newer = nodeSeal(key, {
      format: 'oneauth-backup',
      version: 2,
      createdAt: 1,
      entries: [],
    });
    await expect(
      target.vault.restoreBackup(key, newer, 'replace'),
    ).rejects.toMatchObject({ kind: 'unsupported_format' });
    const bad = nodeSeal(key, {
      format: 'oneauth-backup',
      version: 1,
      createdAt: 1,
      entries: [{ id: 'x', secret: 'not base32!' }],
    });
    await expect(target.vault.inspectBackup(key, bad)).rejects.toMatchObject({
      kind: 'corrupt',
    });
    const other = nodeSeal(key, { hello: 'world' });
    await expect(target.vault.inspectBackup(key, other)).rejects.toMatchObject({
      kind: 'corrupt',
    });
  });

  it('a backup written by another platform (node:crypto, iOS/Android parity) restores', async () => {
    const key = rnd(32);
    const doc = {
      format: 'oneauth-backup',
      version: 1,
      createdAt: 1_700_000_000_000,
      entries: [
        {
          id: 'abc123',
          type: 'totp',
          issuer: 'Correm',
          accountName: 'alice@correm.in',
          secret: RFC_SECRET,
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
          counter: 0,
          iconKey: 'generic',
          sortOrder: 0,
          createdAt: 1_700_000_000_000,
        },
      ],
    };
    const target = makeVault();
    await target.vault.unlock();
    const summary = await target.vault.restoreBackup(
      key,
      nodeSeal(key, doc),
      'merge',
    );
    expect(summary.added).toBe(1);
    // RFC 6238 SHA1 vector at T=59 s.
    expect(target.vault.totpCodes('abc123', 59_000).code).toBe('287082');
  });
});
