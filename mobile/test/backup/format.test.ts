import {
  argon2Sync,
  createCipheriv,
  createDecipheriv,
  randomBytes as nodeRandomBytes,
  scryptSync,
} from 'node:crypto';
import {
  BackupError,
  benchmarkKdf,
  checkEnvelope,
  DEFAULT_ARGON2ID,
  deriveWrappingKey,
  KEY_AAD,
  newKdfParams,
  passphraseBytes,
  unwrapBackupKey,
  WRAPPED_KEY_BYTES,
  wrapBackupKey,
  type KdfParams,
} from '../../src/backup/format';
import { expoAead } from '../../src/vault/aead';
import { base64ToBytes, bytesToBase64 } from '../../src/vault/base64';

/**
 * Backup format v1 cross-checked against node:crypto (an independent
 * implementation): what the phone derives / wraps must be readable by any
 * standard Argon2id / scrypt / AES-256-GCM, on Android, iOS and the web.
 */
const SALT = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
const PASSPHRASE = 'violet harbor lantern quietly 93';

const argonParams: KdfParams = {
  ...DEFAULT_ARGON2ID,
  salt: SALT.toString('base64'),
};

function nodeArgon(
  passphrase: string,
  p: { memoryKiB: number; iterations: number; parallelism: number },
) {
  return argon2Sync('argon2id', {
    message: Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
    nonce: SALT,
    parallelism: p.parallelism,
    tagLength: 32,
    memory: p.memoryKiB,
    passes: p.iterations,
  });
}

const rnd = (n: number) => Uint8Array.from(nodeRandomBytes(n));

/** One real Argon2id run takes ~5 s under Jest's babel transform (slow machine). */
const SLOW_KDF_TIMEOUT = 90_000;

describe('KDF (Argon2id / scrypt) == node:crypto', () => {
  it(
    'Argon2id m=19 MiB t=2 p=1 (the default) matches node crypto.argon2Sync byte for byte',
    async () => {
      const progress: number[] = [];
      const key = await deriveWrappingKey(PASSPHRASE, argonParams, (f) =>
        progress.push(f),
      );
      expect(Buffer.from(key).toString('hex')).toBe(
        nodeArgon(PASSPHRASE, DEFAULT_ARGON2ID).toString('hex'),
      );
      expect(key).toHaveLength(32);
      expect(progress.length).toBeGreaterThan(0);
      expect(Math.max(...progress)).toBeLessThanOrEqual(1);
    },
    SLOW_KDF_TIMEOUT,
  );

  it(
    'scrypt N=2^15 r=8 p=1 (accepted on restore) matches node crypto.scryptSync',
    async () => {
      const params: KdfParams = {
        algorithm: 'scrypt',
        salt: SALT.toString('base64'),
        logN: 15,
        r: 8,
        p: 1,
      };
      const key = await deriveWrappingKey(PASSPHRASE, params);
      const expected = scryptSync(Buffer.from(PASSPHRASE), SALT, 32, {
        N: 2 ** 15,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
      });
      expect(Buffer.from(key).toString('hex')).toBe(expected.toString('hex'));
    },
    SLOW_KDF_TIMEOUT,
  );

  it(
    'passphrases are NFKC-normalised (same key whatever the keyboard produced)',
    async () => {
      const composed = 'café résumé lantern 93 ﬁsh';
      const decomposed = 'café résumé lantern 93 fish';
      expect(Buffer.from(passphraseBytes(composed))).toEqual(
        Buffer.from(passphraseBytes(decomposed)),
      );
      const a = await deriveWrappingKey(composed, argonParams);
      const b = await deriveWrappingKey(decomposed, argonParams);
      expect(Buffer.from(a)).toEqual(Buffer.from(b));
    },
    SLOW_KDF_TIMEOUT,
  );

  it(
    'a different passphrase or salt gives a different key',
    async () => {
      const a = await deriveWrappingKey(PASSPHRASE, argonParams);
      const b = await deriveWrappingKey(`${PASSPHRASE}!`, argonParams);
      const c = await deriveWrappingKey(PASSPHRASE, {
        ...argonParams,
        salt: Buffer.alloc(16, 9).toString('base64'),
      });
      expect(Buffer.from(a)).not.toEqual(Buffer.from(b));
      expect(Buffer.from(a)).not.toEqual(Buffer.from(c));
    },
    SLOW_KDF_TIMEOUT,
  );

  it.each([
    [
      'memory above the allow-list (OOM on the phone)',
      { ...argonParams, memoryKiB: 1024 * 1024 },
    ],
    ['memory below the floor (weak)', { ...argonParams, memoryKiB: 1024 }],
    ['1 iteration', { ...argonParams, iterations: 1 }],
    [
      'scrypt N=2^21',
      {
        algorithm: 'scrypt',
        salt: SALT.toString('base64'),
        logN: 21,
        r: 8,
        p: 1,
      },
    ],
    [
      'pbkdf2 (not allow-listed)',
      {
        algorithm: 'pbkdf2',
        salt: SALT.toString('base64'),
        iterations: 600_000,
      },
    ],
    [
      'short salt',
      { ...argonParams, salt: Buffer.alloc(8).toString('base64') },
    ],
  ])(
    'refuses server-supplied parameters: %s -> unsupported_format',
    async (_label, params) => {
      await expect(
        deriveWrappingKey(PASSPHRASE, params as KdfParams),
      ).rejects.toMatchObject({
        kind: 'unsupported_format',
      });
    },
  );

  it('newKdfParams: Argon2id defaults with a fresh 16-byte salt every time', () => {
    const a = newKdfParams(rnd);
    const b = newKdfParams(rnd);
    expect(a).toMatchObject({
      algorithm: 'argon2id',
      memoryKiB: 19_456,
      iterations: 2,
      parallelism: 1,
    });
    expect(base64ToBytes(a.salt)).toHaveLength(16);
    expect(a.salt).not.toBe(b.salt);
  });

  it('benchmarkKdf reports the elapsed time of one derivation', async () => {
    let t = 1_000;
    const derive = jest.fn(async () => {
      t += 850;
      return new Uint8Array(32);
    });
    await expect(benchmarkKdf(derive, undefined, () => t)).resolves.toBe(850);
    expect(derive).toHaveBeenCalledWith(
      'benchmark passphrase',
      expect.objectContaining({ algorithm: 'argon2id' }),
    );
  });
});

describe('backup key wrapping (AES-256-GCM, aad "oneauth-backup-key-v1")', () => {
  const kek = rnd(32);
  const backupKey = rnd(32);

  it('wrapped key is nonce|ct|tag = 60 bytes and node:crypto can unwrap it', async () => {
    const wrapped = await wrapBackupKey(expoAead, kek, backupKey);
    expect(wrapped).toHaveLength(WRAPPED_KEY_BYTES);
    const iv = wrapped.slice(0, 12);
    const tag = wrapped.slice(wrapped.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', kek, iv);
    decipher.setAAD(KEY_AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(wrapped.slice(12, wrapped.length - 16)),
      decipher.final(),
    ]);
    expect(Buffer.from(plain)).toEqual(Buffer.from(backupKey));
  });

  it('a key wrapped by node:crypto (another platform) unwraps on the phone', async () => {
    const iv = nodeRandomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', kek, iv);
    cipher.setAAD(KEY_AAD);
    const ct = Buffer.concat([cipher.update(backupKey), cipher.final()]);
    const wrapped = Uint8Array.from(
      Buffer.concat([iv, ct, cipher.getAuthTag()]),
    );
    const key = await unwrapBackupKey(expoAead, kek, wrapped);
    expect(Buffer.from(key)).toEqual(Buffer.from(backupKey));
  });

  it('each wrap uses a fresh nonce', async () => {
    const a = await wrapBackupKey(expoAead, kek, backupKey);
    const b = await wrapBackupKey(expoAead, kek, backupKey);
    expect(Buffer.from(a.slice(0, 12))).not.toEqual(
      Buffer.from(b.slice(0, 12)),
    );
  });

  it('wrong passphrase (other KEK) -> wrong_passphrase; flipped bit -> wrong_passphrase; bad length -> corrupt', async () => {
    const wrapped = await wrapBackupKey(expoAead, kek, backupKey);
    await expect(
      unwrapBackupKey(expoAead, rnd(32), wrapped),
    ).rejects.toMatchObject({ kind: 'wrong_passphrase' });
    const flipped = wrapped.slice();
    flipped[20] = flipped[20]! ^ 0x01;
    await expect(unwrapBackupKey(expoAead, kek, flipped)).rejects.toMatchObject(
      { kind: 'wrong_passphrase' },
    );
    await expect(
      unwrapBackupKey(expoAead, kek, wrapped.slice(0, 59)),
    ).rejects.toMatchObject({ kind: 'corrupt' });
  });

  it(
    'end to end with the real KDF: right passphrase unwraps, wrong one fails the tag (never garbage)',
    async () => {
      const params = newKdfParams(rnd);
      const wrapping = await deriveWrappingKey(PASSPHRASE, params);
      const wrapped = await wrapBackupKey(expoAead, wrapping, backupKey);
      const again = await deriveWrappingKey(PASSPHRASE, params);
      expect(
        Buffer.from(await unwrapBackupKey(expoAead, again, wrapped)),
      ).toEqual(Buffer.from(backupKey));
      const wrong = await deriveWrappingKey(
        'violet harbor lantern quietly 94',
        params,
      );
      const error = await unwrapBackupKey(expoAead, wrong, wrapped).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(BackupError);
      expect((error as BackupError).message).toMatch(
        /passphrase is not correct/,
      );
    },
    SLOW_KDF_TIMEOUT,
  );
});

describe('checkEnvelope', () => {
  const good = {
    version: 3,
    formatVersion: 1,
    cipher: 'AES-256-GCM',
    kdf: argonParams,
    wrappedVaultKey: bytesToBase64(rnd(60)),
    ciphertext: bytesToBase64(rnd(64)),
  };

  it('accepts format v1 and decodes the bytes', () => {
    const checked = checkEnvelope(good);
    expect(checked.version).toBe(3);
    expect(checked.wrappedKey).toHaveLength(60);
    expect(checked.ciphertext).toHaveLength(64);
  });

  it.each([
    ['a newer format version', { formatVersion: 2 }, 'unsupported_format'],
    ['another cipher', { cipher: 'CHACHA20-POLY1305' }, 'unsupported_format'],
    ['an unknown KDF', { kdf: { algorithm: 'bcrypt' } }, 'unsupported_format'],
    ['broken base64', { ciphertext: '***' }, 'corrupt'],
  ])('%s -> %s', (_label, patch, kind) => {
    expect(() => checkEnvelope({ ...good, ...patch })).toThrow(
      expect.objectContaining({ kind }),
    );
  });
});
