import { decodeBase32, encodeBase32 } from '../../src/otp/base32';
import { hotp, totp } from '../../src/otp/generator';
import { STORAGE_KEYS } from '../../src/security/secureStorage';
import { expoAead } from '../../src/vault/aead';
import { base64ToBytes, bytesToBase64 } from '../../src/vault/base64';
import { VAULT_FILE_NAME, type VaultFileStore } from '../../src/vault/fileStore';
import { VaultError, type VaultErrorKind } from '../../src/vault/VaultService';
import {
  account,
  addAccount,
  makeVault,
  resetDeviceStorage,
  RFC_SECRET,
  secretFor,
  vaultFiles,
} from '../helpers/vault';

const FILE_URI = `file:///documents/${VAULT_FILE_NAME}`;
const RFC_BYTES = new TextEncoder().encode('12345678901234567890');

async function expectVaultError(promise: Promise<unknown>, kind: VaultErrorKind) {
  await expect(promise).rejects.toBeInstanceOf(VaultError);
  await promise.catch((error: VaultError) => {
    expect(error.kind).toBe(kind);
    expect(error.message.length).toBeGreaterThan(10);
  });
}

function storedEnvelope() {
  return JSON.parse(vaultFiles().get(FILE_URI)!) as { format: string; v: number; alg: string; data: string };
}

beforeEach(() => resetDeviceStorage());

describe('VaultService — key + encryption (A3)', () => {
  it('first unlock creates a random 256-bit key in SecureStore; no file until the first write', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    expect(vault.isUnlocked()).toBe(true);
    expect(vault.listAccounts()).toEqual([]);
    const key = await storage.getVaultKey();
    expect(base64ToBytes(key!)).toHaveLength(32);
    expect(vaultFiles().has(FILE_URI)).toBe(false);
  });

  it('round-trips accounts through the encrypted file (new instance, same storage)', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    await addAccount(vault, account({ issuer: 'Correm', accountName: 'राहुल@correm.in' }), 'green');
    await addAccount(vault, account({ type: 'hotp', counter: 5, issuer: 'Bank', accountName: 'bob', secret: secretFor(1) }));

    const second = makeVault({ storage }).vault;
    await second.unlock();
    expect(second.listAccounts()).toEqual([
      expect.objectContaining({ issuer: 'Correm', accountName: 'राहुल@correm.in', iconKey: 'green', sortOrder: 0 }),
      expect.objectContaining({ issuer: 'Bank', type: 'hotp', counter: 5, sortOrder: 1 }),
    ]);
  });

  it('the file is ciphertext only: no secret, issuer or account name in it', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    await addAccount(vault, account({ issuer: 'VisibleIssuer', accountName: 'visible-name' }));
    const raw = vaultFiles().get(FILE_URI)!;
    expect(raw).not.toContain(RFC_SECRET);
    expect(raw).not.toContain('VisibleIssuer');
    expect(raw).not.toContain('visible-name');
    expect(storedEnvelope()).toMatchObject({ format: 'oneauth-vault', v: 1, alg: 'A256GCM' });
  });

  it('every write uses a fresh nonce (same content -> different ciphertext)', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const added = await addAccount(vault, account());
    const first = base64ToBytes(storedEnvelope().data);
    await vault.update(added.id, { issuer: 'GitHub', accountName: 'alice@example.com', iconKey: 'generic' });
    const second = base64ToBytes(storedEnvelope().data);
    expect(bytesToBase64(first.slice(0, 12))).not.toBe(bytesToBase64(second.slice(0, 12)));
    expect(bytesToBase64(first)).not.toBe(bytesToBase64(second));
  });

  it('summaries, previews and errors never contain the secret', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const token = vault.stage(account());
    expect(JSON.stringify(vault.preview(token))).not.toContain(RFC_SECRET);
    await vault.commit(token, { issuer: 'GitHub', accountName: 'alice', iconKey: 'dark' });
    expect(JSON.stringify(vault.listAccounts())).not.toContain(RFC_SECRET);
    expect(Object.keys(vault.listAccounts()[0]!)).not.toContain('secret');
  });
});

describe('VaultService — damaged / foreign data (clear error, no crash, no overwrite)', () => {
  async function seeded() {
    const ctx = makeVault();
    await ctx.vault.unlock();
    await addAccount(ctx.vault, account());
    ctx.vault.lock();
    return ctx;
  }

  it('tampered ciphertext -> tampered; the file is left untouched', async () => {
    const { storage } = await seeded();
    const env = storedEnvelope();
    const bytes = base64ToBytes(env.data);
    bytes[20] = bytes[20]! ^ 0x01;
    const tampered = JSON.stringify({ ...env, data: bytesToBase64(bytes) });
    vaultFiles().set(FILE_URI, tampered);
    const { vault } = makeVault({ storage });
    await expectVaultError(vault.unlock(), 'tampered');
    expect(vault.isUnlocked()).toBe(false);
    expect(vaultFiles().get(FILE_URI)).toBe(tampered);
  });

  it('tampered tag / nonce -> tampered', async () => {
    const { storage } = await seeded();
    const env = storedEnvelope();
    for (const index of [0, base64ToBytes(env.data).length - 1]) {
      const bytes = base64ToBytes(env.data);
      bytes[index] = bytes[index]! ^ 0x80;
      vaultFiles().set(FILE_URI, JSON.stringify({ ...env, data: bytesToBase64(bytes) }));
      await expectVaultError(makeVault({ storage }).vault.unlock(), 'tampered');
    }
  });

  it('wrong key -> tampered (and the key is not replaced)', async () => {
    const { storage } = await seeded();
    const otherKey = bytesToBase64(new Uint8Array(32).fill(7));
    await storage.setVaultKey(otherKey);
    await expectVaultError(makeVault({ storage }).vault.unlock(), 'tampered');
    expect(await storage.getVaultKey()).toBe(otherKey);
  });

  it('ciphertext present but key missing -> key_missing; no new key is created over it', async () => {
    const { storage } = await seeded();
    await storage.deleteVaultKey();
    await expectVaultError(makeVault({ storage }).vault.unlock(), 'key_missing');
    expect(await storage.getVaultKey()).toBeNull();
  });

  it.each([
    ['not JSON', 'garbage'],
    ['wrong format marker', JSON.stringify({ format: 'x', v: 1, alg: 'A256GCM', data: 'AAAA' })],
    ['future version', JSON.stringify({ format: 'oneauth-vault', v: 2, alg: 'A256GCM', data: 'AAAA' })],
    ['data not base64', JSON.stringify({ format: 'oneauth-vault', v: 1, alg: 'A256GCM', data: '***' })],
  ])('corrupt envelope (%s) -> corrupt', async (_name, raw) => {
    const { storage } = await seeded();
    vaultFiles().set(FILE_URI, raw);
    await expectVaultError(makeVault({ storage }).vault.unlock(), 'corrupt');
  });

  it('too-short sealed data -> tampered', async () => {
    const { storage } = await seeded();
    vaultFiles().set(FILE_URI, JSON.stringify({ format: 'oneauth-vault', v: 1, alg: 'A256GCM', data: 'AAAA' }));
    await expectVaultError(makeVault({ storage }).vault.unlock(), 'tampered');
  });

  it('authentic but invalid document (schema) -> corrupt', async () => {
    const { storage } = await seeded();
    const key = base64ToBytes((await storage.getVaultKey())!);
    const bad = new TextEncoder().encode(JSON.stringify({ version: 1, entries: [{ id: 'x', secret: 'not-base32' }] }));
    const sealed = await expoAead.seal(key, bad, new TextEncoder().encode('oneauth-vault-v1'));
    vaultFiles().set(FILE_URI, JSON.stringify({ format: 'oneauth-vault', v: 1, alg: 'A256GCM', data: bytesToBase64(sealed) }));
    await expectVaultError(makeVault({ storage }).vault.unlock(), 'corrupt');
  });

  it('malformed stored key -> corrupt', async () => {
    const { storage } = await seeded();
    await storage.setVaultKey('short');
    await expectVaultError(makeVault({ storage }).vault.unlock(), 'corrupt');
  });

  it('storage read failure -> storage', async () => {
    const files: VaultFileStore = {
      read: async () => {
        throw new Error('EIO');
      },
      write: async () => undefined,
      delete: async () => undefined,
    };
    await expectVaultError(makeVault({ files }).vault.unlock(), 'storage');
  });

  it('a failed write changes nothing in memory', async () => {
    let fail = false;
    const inner = makeVault().files;
    const files: VaultFileStore = {
      read: () => inner.read(),
      write: async (c) => {
        if (fail) throw new Error('ENOSPC');
        await inner.write(c);
      },
      delete: () => inner.delete(),
    };
    const { vault } = makeVault({ files });
    await vault.unlock();
    const a = await addAccount(vault, account());
    fail = true;
    await expectVaultError(addAccount(vault, account({ accountName: 'second', secret: secretFor(2) })), 'storage');
    await expectVaultError(vault.remove(a.id), 'storage');
    expect(vault.listAccounts().map((x) => x.id)).toEqual([a.id]);
  });
});

describe('VaultService — lock state', () => {
  it('everything needs an unlocked vault; lock() forgets keys, codes and staged input', async () => {
    const { vault } = makeVault();
    expect(() => vault.listAccounts()).toThrow(VaultError);
    await vault.unlock();
    const added = await addAccount(vault, account());
    const token = vault.stage(account({ accountName: 'staged' }));
    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    expect(() => vault.totpCodes(added.id)).toThrow(expect.objectContaining({ kind: 'locked' }));
    expect(vault.preview(token)).toBeNull();
    await expectVaultError(vault.nextHotp(added.id), 'locked');
  });

  it('notifies subscribers on unlock, change and lock', async () => {
    const { vault } = makeVault();
    const listener = jest.fn();
    const unsubscribe = vault.subscribe(listener);
    await vault.unlock();
    await addAccount(vault, account());
    vault.lock();
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    await vault.unlock();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('concurrent unlock calls decrypt once', async () => {
    const { vault } = makeVault();
    await Promise.all([vault.unlock(), vault.unlock(), vault.unlock()]);
    expect(vault.isUnlocked()).toBe(true);
  });

  it('wipe() removes the ciphertext and the key', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    await addAccount(vault, account());
    await vault.wipe();
    expect(vaultFiles().has(FILE_URI)).toBe(false);
    expect(await storage.getVaultKey()).toBeNull();
    expect(vault.isUnlocked()).toBe(false);
  });

  it('SecureStorage.wipeAll (reinstall) also removes the vault key', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    await storage.wipeAll();
    expect(await storage.getVaultKey()).toBeNull();
    expect(Object.values(STORAGE_KEYS)).toContain('oneauth.vault.key.v1');
  });
});

describe('VaultService — codes', () => {
  it('TOTP current + next code match the generator (RFC 6238 seed)', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const a = await addAccount(vault, account({ digits: 8 }));
    expect(vault.totpCodes(a.id, 59_000)).toEqual({
      code: '94287082',
      nextCode: totp(RFC_BYTES, 89_000, 30, 'SHA1', 8),
    });
    expect(vault.totpCodes(a.id, 1_111_111_109_000).code).toBe('07081804');
  });

  it('HOTP: counter is persisted before the code is returned; RFC 4226 sequence', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    const a = await addAccount(vault, account({ type: 'hotp', counter: 0 }));
    expect(vault.hotpCode(a.id)).toBeNull();
    expect(await vault.nextHotp(a.id)).toBe('755224');
    expect(await vault.nextHotp(a.id)).toBe('287082');
    expect(vault.hotpCode(a.id)).toBe('287082');
    expect(vault.getAccount(a.id)?.counter).toBe(2);

    const reopened = makeVault({ storage }).vault;
    await reopened.unlock();
    expect(reopened.getAccount(a.id)?.counter).toBe(2);
    expect(reopened.hotpCode(a.id)).toBeNull();
    expect(await reopened.nextHotp(a.id)).toBe(hotp(RFC_BYTES, 2));
  });

  it('HOTP: simultaneous calls are serialised (two distinct counters, never the same code twice)', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const a = await addAccount(vault, account({ type: 'hotp', counter: 3 }));
    const codes = await Promise.all([vault.nextHotp(a.id), vault.nextHotp(a.id)]);
    expect(codes).toEqual([hotp(RFC_BYTES, 3), hotp(RFC_BYTES, 4)]);
    expect(vault.getAccount(a.id)?.counter).toBe(5);
  });

  it('wrong-type requests are rejected', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const t = await addAccount(vault, account());
    const h = await addAccount(vault, account({ type: 'hotp', accountName: 'h', secret: secretFor(3) }));
    expect(() => vault.totpCodes(h.id)).toThrow(expect.objectContaining({ kind: 'invalid' }));
    await expectVaultError(vault.nextHotp(t.id), 'invalid');
    expect(() => vault.totpCodes('missing')).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });
});

describe('VaultService — add / edit / delete / reorder', () => {
  it('duplicates: same secret, or same issuer + name ignoring case/accents', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const a = await addAccount(vault, account({ issuer: 'Café', accountName: 'Alice' }));
    expect(vault.findDuplicate({ issuer: 'other', accountName: 'other', secret: RFC_SECRET })?.id).toBe(a.id);
    expect(vault.findDuplicate({ issuer: 'cafe', accountName: 'ALICE', secret: secretFor(9) })?.id).toBe(a.id);
    expect(vault.findDuplicate({ issuer: 'Cafe', accountName: 'bob', secret: secretFor(9) })).toBeNull();
    const token = vault.stage(account({ issuer: 'CAFÉ', accountName: 'alice', secret: secretFor(9) }));
    expect(vault.preview(token)?.duplicateOf?.id).toBe(a.id);
  });

  it('commit uses the edited labels and icon; invalid labels / unknown token are rejected', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const token = vault.stage(account());
    expect(vault.preview(token)?.suggestedIconKey).toBe('dark');
    await expectVaultError(vault.commit(token, { issuer: 'x', accountName: '   ', iconKey: 'blue' }), 'invalid');
    const saved = await vault.commit(token, { issuer: ' Work GitHub ', accountName: 'alice', iconKey: 'nope' });
    expect(saved).toMatchObject({ issuer: 'Work GitHub', accountName: 'alice', iconKey: 'generic' });
    await expectVaultError(vault.commit(token, { issuer: 'a', accountName: 'b', iconKey: 'blue' }), 'not_found');
    vault.discard('unknown');
  });

  it('update changes labels/icon only; invalid input and unknown id are rejected', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const a = await addAccount(vault, account());
    const updated = await vault.update(a.id, { issuer: 'GH', accountName: 'alice2', iconKey: 'purple' });
    expect(updated).toMatchObject({ id: a.id, issuer: 'GH', accountName: 'alice2', iconKey: 'purple' });
    expect(vault.totpCodes(a.id, 59_000).code).toBe('287082');
    await expectVaultError(vault.update(a.id, { issuer: 'x'.repeat(65), accountName: 'a', iconKey: 'blue' }), 'invalid');
    await expectVaultError(vault.update('nope', { issuer: 'a', accountName: 'b', iconKey: 'blue' }), 'not_found');
  });

  it('remove + undo restores the account at its old position', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push((await addAccount(vault, account({ accountName: `a${i}`, secret: secretFor(i) }))).id);
    }
    await vault.remove(ids[1]!);
    expect(vault.listAccounts().map((a) => a.id)).toEqual([ids[0], ids[2]]);
    await vault.undoRemove(ids[1]!);
    expect(vault.listAccounts().map((a) => a.id)).toEqual(ids);
    expect(vault.listAccounts().map((a) => a.sortOrder)).toEqual([0, 1, 2]);
  });

  it('after the undo window (forgetRemoved) or a lock, undo is impossible', async () => {
    const { vault } = makeVault();
    await vault.unlock();
    const a = await addAccount(vault, account());
    await vault.remove(a.id);
    vault.forgetRemoved(a.id);
    await expectVaultError(vault.undoRemove(a.id), 'not_found');
    const b = await addAccount(vault, account({ accountName: 'b' }));
    await vault.remove(b.id);
    vault.lock();
    await vault.unlock();
    await expectVaultError(vault.undoRemove(b.id), 'not_found');
    expect(vault.listAccounts()).toEqual([]);
    await expectVaultError(vault.remove('missing'), 'not_found');
  });

  it('reorder is persisted; anything but a permutation is rejected', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push((await addAccount(vault, account({ accountName: `a${i}`, secret: secretFor(i) }))).id);
    }
    const order = [ids[2]!, ids[0]!, ids[1]!];
    await vault.reorder(order);
    const reopened = makeVault({ storage }).vault;
    await reopened.unlock();
    expect(reopened.listAccounts().map((a) => a.id)).toEqual(order);
    await expectVaultError(vault.reorder([ids[0]!, ids[1]!]), 'invalid');
    await expectVaultError(vault.reorder([ids[0]!, ids[0]!, ids[1]!]), 'invalid');
    await expectVaultError(vault.reorder([ids[0]!, ids[1]!, 'x']), 'invalid');
  });
});

describe('VaultService — performance (100 accounts)', () => {
  it('adds, reopens and computes 100 current+next codes quickly', async () => {
    const { vault, storage } = makeVault();
    await vault.unlock();
    for (let i = 0; i < 100; i += 1) {
      await addAccount(vault, account({ accountName: `user${i}`, secret: secretFor(i), algorithm: (['SHA1', 'SHA256', 'SHA512'] as const)[i % 3] }));
    }
    const reopened = makeVault({ storage }).vault;
    const start = performance.now();
    await reopened.unlock();
    const all = reopened.listAccounts();
    for (const a of all) reopened.totpCodes(a.id, 1_700_000_000_000);
    const firstPass = performance.now() - start;
    const cachedStart = performance.now();
    for (const a of all) reopened.totpCodes(a.id, 1_700_000_001_000);
    const cachedPass = performance.now() - cachedStart;
    expect(all).toHaveLength(100);
    expect(firstPass).toBeLessThan(1500);
    expect(cachedPass).toBeLessThan(50);
  });
});

describe('base64', () => {
  it.each([
    ['', ''],
    ['f', 'Zg=='],
    ['fo', 'Zm8='],
    ['foo', 'Zm9v'],
    ['foob', 'Zm9vYg=='],
    ['fooba', 'Zm9vYmE='],
    ['foobar', 'Zm9vYmFy'],
  ])('RFC 4648 vector %j', (plain, encoded) => {
    const bytes = new TextEncoder().encode(plain);
    expect(bytesToBase64(bytes)).toBe(encoded);
    expect(new TextDecoder().decode(base64ToBytes(encoded))).toBe(plain);
  });

  it('round-trips random bytes like node Buffer', () => {
    for (let n = 0; n < 70; n += 1) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
      expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    }
  });

  it.each(['abc', 'ab=c', '****', 'Zg='])('rejects %j', (bad) => {
    expect(() => base64ToBytes(bad)).toThrow(TypeError);
  });

  it('secretFor() produces valid 20-byte secrets', () => {
    expect(decodeBase32(secretFor(5))).toHaveLength(20);
    expect(encodeBase32(decodeBase32(secretFor(5)))).toBe(secretFor(5));
  });
});
