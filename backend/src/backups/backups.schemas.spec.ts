import {
  backupVersionParamSchema,
  decodeBase64Strict,
  KDF_LIMITS,
  kdfSchema,
  MIN_CIPHERTEXT_BYTES,
  uploadBackupSchema,
  WRAPPED_KEY_BYTES,
} from './backups.schemas.js';

const b64 = (bytes: number, fill = 7) =>
  Buffer.alloc(bytes, fill).toString('base64');

function validUpload(overrides: Record<string, unknown> = {}) {
  return {
    baseVersion: null,
    formatVersion: 1,
    cipher: 'AES-256-GCM',
    kdf: {
      algorithm: 'argon2id',
      salt: b64(16),
      memoryKiB: 19_456,
      iterations: 2,
      parallelism: 1,
    },
    wrappedVaultKey: b64(WRAPPED_KEY_BYTES),
    ciphertext: b64(200),
    ...overrides,
  };
}

describe('decodeBase64Strict', () => {
  it('decodes standard padded base64', () => {
    expect(decodeBase64Strict('AAEC')?.toString('hex')).toBe('000102');
    expect(decodeBase64Strict('AAE=')?.toString('hex')).toBe('0001');
    expect(decodeBase64Strict('')?.length).toBe(0);
  });

  it.each(['AAE', 'AA E=', 'AA-_', 'AAE=AAAA', '====', 'A===', 'AAEC\n'])(
    'rejects non-canonical input %j',
    (value) => {
      expect(decodeBase64Strict(value)).toBeNull();
    },
  );
});

describe('kdfSchema (algorithm allow-list + bounds)', () => {
  it('accepts argon2id at the OWASP floor and scrypt at N=2^15', () => {
    expect(kdfSchema.safeParse(validUpload().kdf).success).toBe(true);
    expect(
      kdfSchema.safeParse({
        algorithm: 'scrypt',
        salt: b64(32),
        logN: 15,
        r: 8,
        p: 1,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['pbkdf2', { algorithm: 'pbkdf2', salt: b64(16), iterations: 600_000 }],
    ['argon2i', { algorithm: 'argon2i', salt: b64(16), memoryKiB: 19_456, iterations: 2, parallelism: 1 }],
    ['memory below floor', { ...validUpload().kdf, memoryKiB: 19_455 }],
    ['memory above ceiling (OOM on restore)', { ...validUpload().kdf, memoryKiB: KDF_LIMITS.argon2id.memoryKiB.max + 1 }],
    ['1 iteration', { ...validUpload().kdf, iterations: 1 }],
    ['parallelism 0', { ...validUpload().kdf, parallelism: 0 }],
    ['salt too short', { ...validUpload().kdf, salt: b64(15) }],
    ['salt too long', { ...validUpload().kdf, salt: b64(65) }],
    ['salt not base64', { ...validUpload().kdf, salt: 'not base64!' }],
    ['unknown field', { ...validUpload().kdf, pepper: 'x' }],
    ['scrypt N too small', { algorithm: 'scrypt', salt: b64(16), logN: 14, r: 8, p: 1 }],
    ['scrypt N too large', { algorithm: 'scrypt', salt: b64(16), logN: 21, r: 8, p: 1 }],
    ['scrypt r too small', { algorithm: 'scrypt', salt: b64(16), logN: 15, r: 7, p: 1 }],
    ['float parameter', { ...validUpload().kdf, iterations: 2.5 }],
  ])('rejects %s', (_label, kdf) => {
    expect(kdfSchema.safeParse(kdf).success).toBe(false);
  });
});

describe('uploadBackupSchema', () => {
  it('accepts a well-formed first upload', () => {
    const parsed = uploadBackupSchema.parse(validUpload());
    expect(parsed.baseVersion).toBeNull();
    expect(parsed.kdf.algorithm).toBe('argon2id');
  });

  it('accepts baseVersion of a later upload', () => {
    expect(
      uploadBackupSchema.safeParse(validUpload({ baseVersion: 4 })).success,
    ).toBe(true);
  });

  it.each([
    ['unsupported format version', { formatVersion: 2 }],
    ['format version as string', { formatVersion: '1' }],
    ['other cipher', { cipher: 'AES-128-CBC' }],
    ['ChaCha20 (not allow-listed)', { cipher: 'CHACHA20-POLY1305' }],
    ['wrapped key of wrong length', { wrappedVaultKey: b64(WRAPPED_KEY_BYTES - 1) }],
    ['wrapped key not base64', { wrappedVaultKey: '***' }],
    ['ciphertext shorter than nonce + tag + 1', { ciphertext: b64(MIN_CIPHERTEXT_BYTES - 1) }],
    ['ciphertext empty', { ciphertext: '' }],
    ['ciphertext url-safe base64', { ciphertext: 'AA-_AA-_AA-_AA-_AA-_AA-_AA-_AA-_AA-_AA-_' }],
    ['baseVersion 0', { baseVersion: 0 }],
    ['baseVersion negative', { baseVersion: -1 }],
    ['baseVersion missing', { baseVersion: undefined }],
    ['plaintext field smuggled in', { accounts: [{ secret: 'JBSWY3DPEHPK3PXP' }] }],
  ])('rejects %s', (_label, overrides) => {
    expect(uploadBackupSchema.safeParse(validUpload(overrides)).success).toBe(
      false,
    );
  });
});

describe('backupVersionParamSchema', () => {
  it('coerces a numeric path segment', () => {
    expect(backupVersionParamSchema.parse({ version: '3' })).toEqual({
      version: 3,
    });
  });

  it.each(['0', '-1', 'latest', '1.5', '99999999999'])(
    'rejects %j',
    (version) => {
      expect(backupVersionParamSchema.safeParse({ version }).success).toBe(
        false,
      );
    },
  );
});
