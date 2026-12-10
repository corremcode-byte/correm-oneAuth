import { argon2idAsync } from '@noble/hashes/argon2.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { z } from 'zod';
import {
  AeadAuthError,
  KEY_BYTES,
  NONCE_BYTES,
  TAG_BYTES,
  type Aead,
} from '../vault/aead';
import { base64ToBytes, bytesToBase64 } from '../vault/base64';

/**
 * End-to-end encrypted backup format v1 (doc 3.23 / 4.7 / 9.8).
 *
 *   backup key (BK)   random 256-bit, kept in SecureStore while backup is on
 *   wrapping key      KDF(passphrase, salt): Argon2id m=19 MiB t=2 p=1
 *                     (scrypt N=2^15..2^20 accepted on restore)
 *   wrappedVaultKey   AES-256-GCM(wrapping key, BK, aad "oneauth-backup-key-v1")
 *                     = nonce(12) | ct(32) | tag(16) = 60 bytes
 *   ciphertext        AES-256-GCM(BK, backup document, aad "oneauth-backup-data-v1")
 *
 * The passphrase is never stored and never sent; the server only sees the
 * two ciphertexts + KDF parameters and cannot decrypt anything. A wrong
 * passphrase fails the tag check of the wrapped key (never "garbage data").
 * Pure JS + expo-crypto AES-GCM: identical on Android, iOS, the web preview
 * and Node (tests cross-check every step with node:crypto).
 */
export const BACKUP_FORMAT_VERSION = 1 as const;
export const BACKUP_CIPHER = 'AES-256-GCM' as const;
export const WRAPPED_KEY_BYTES = NONCE_BYTES + KEY_BYTES + TAG_BYTES;
export const SALT_BYTES = 16;
export const WRAPPING_KEY_BYTES = 32;

export const KEY_AAD = asciiBytes('oneauth-backup-key-v1');
export const DATA_AAD = asciiBytes('oneauth-backup-data-v1');

/** Same bounds as the backend allow-list (backend/src/backups/backups.schemas.ts). */
export const KDF_LIMITS = {
  argon2id: {
    memoryKiB: { min: 19_456, max: 262_144 },
    iterations: { min: 2, max: 10 },
    parallelism: { min: 1, max: 4 },
  },
  scrypt: {
    logN: { min: 15, max: 20 },
    r: { min: 8, max: 16 },
    p: { min: 1, max: 4 },
  },
  saltBytes: { min: 16, max: 64 },
} as const;

/** OWASP Password Storage Cheat Sheet minimum for Argon2id (19 MiB, 2 passes, 1 lane). */
export const DEFAULT_ARGON2ID = {
  algorithm: 'argon2id',
  memoryKiB: 19_456,
  iterations: 2,
  parallelism: 1,
} as const;

const saltField = z.string().refine((value) => {
  try {
    const bytes = base64ToBytes(value);
    return (
      bytes.length >= KDF_LIMITS.saltBytes.min &&
      bytes.length <= KDF_LIMITS.saltBytes.max
    );
  } catch {
    return false;
  }
}, 'salt must be base64 of 16-64 bytes');

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const argon2idParamsSchema = z
  .object({
    algorithm: z.literal('argon2id'),
    salt: saltField,
    memoryKiB: int(
      KDF_LIMITS.argon2id.memoryKiB.min,
      KDF_LIMITS.argon2id.memoryKiB.max,
    ),
    iterations: int(
      KDF_LIMITS.argon2id.iterations.min,
      KDF_LIMITS.argon2id.iterations.max,
    ),
    parallelism: int(
      KDF_LIMITS.argon2id.parallelism.min,
      KDF_LIMITS.argon2id.parallelism.max,
    ),
  })
  .strict();

export const scryptParamsSchema = z
  .object({
    algorithm: z.literal('scrypt'),
    salt: saltField,
    logN: int(KDF_LIMITS.scrypt.logN.min, KDF_LIMITS.scrypt.logN.max),
    r: int(KDF_LIMITS.scrypt.r.min, KDF_LIMITS.scrypt.r.max),
    p: int(KDF_LIMITS.scrypt.p.min, KDF_LIMITS.scrypt.p.max),
  })
  .strict();

export const kdfParamsSchema = z.discriminatedUnion('algorithm', [
  argon2idParamsSchema,
  scryptParamsSchema,
]);
export type KdfParams = z.output<typeof kdfParamsSchema>;
export type Argon2idParams = z.output<typeof argon2idParamsSchema>;

// ------------------------------------------------------------- errors ----

export type BackupErrorKind =
  | 'wrong_passphrase'
  | 'unsupported_format'
  | 'corrupt'
  | 'no_backup'
  | 'conflict'
  | 'too_large'
  | 'weak_passphrase'
  | 'not_enabled'
  | 'locked'
  | 'no_restore_pending';

const MESSAGES: Record<BackupErrorKind, string> = {
  wrong_passphrase:
    'That backup passphrase is not correct. Check it and try again.',
  unsupported_format:
    'This backup was made by a newer version of OneAuth. Update the app, then restore again.',
  corrupt:
    'This backup is damaged and cannot be restored. Try an older version.',
  no_backup: 'There is no backup for your account yet.',
  conflict:
    'A newer backup was uploaded from another phone. Restore it first, or replace it with this phone’s accounts.',
  too_large:
    'Your accounts are too large for one backup. Remove accounts you no longer use.',
  weak_passphrase: 'Choose a stronger backup passphrase.',
  not_enabled: 'Backup is off on this phone.',
  locked: 'Unlock OneAuth first.',
  no_restore_pending: 'Start the restore again.',
};

export class BackupError extends Error {
  constructor(readonly kind: BackupErrorKind) {
    super(MESSAGES[kind]);
    this.name = 'BackupError';
  }
}

export function isBackupError(error: unknown): error is BackupError {
  return error instanceof BackupError;
}

// ---------------------------------------------------------------- KDF ----

export type KdfProgress = (fraction: number) => void;
export type DeriveKey = (
  passphrase: string,
  params: KdfParams,
  onProgress?: KdfProgress,
) => Promise<Uint8Array>;

/** NFKC so the same passphrase typed on Android, iOS or a hardware keyboard derives the same key. */
export function passphraseBytes(passphrase: string): Uint8Array {
  return new TextEncoder().encode(passphrase.normalize('NFKC'));
}

/**
 * Wrapping key from the passphrase. Async + chunked (asyncTick) so the UI
 * keeps rendering a progress bar on Hermes. Parameters are validated
 * against the allow-list first: a hostile server cannot make the phone
 * allocate gigabytes or run a weak KDF.
 */
export const deriveWrappingKey: DeriveKey = async (
  passphrase,
  params,
  onProgress,
) => {
  const checked = kdfParamsSchema.safeParse(params);
  if (!checked.success) throw new BackupError('unsupported_format');
  const kdf = checked.data;
  const password = passphraseBytes(passphrase);
  const salt = base64ToBytes(kdf.salt);
  try {
    if (kdf.algorithm === 'argon2id') {
      return await argon2idAsync(password, salt, {
        t: kdf.iterations,
        m: kdf.memoryKiB,
        p: kdf.parallelism,
        dkLen: WRAPPING_KEY_BYTES,
        asyncTick: 10,
        onProgress,
      });
    }
    const N = 2 ** kdf.logN;
    return await scryptAsync(password, salt, {
      N,
      r: kdf.r,
      p: kdf.p,
      dkLen: WRAPPING_KEY_BYTES,
      maxmem: 128 * kdf.r * (N + kdf.p + 1) + 1024 * 1024,
      asyncTick: 10,
      onProgress,
    });
  } finally {
    password.fill(0);
  }
};

/** Fresh Argon2id parameters (new random salt) for enable / change passphrase. */
export function newKdfParams(
  randomBytes: (n: number) => Uint8Array,
): Argon2idParams {
  return { ...DEFAULT_ARGON2ID, salt: bytesToBase64(randomBytes(SALT_BYTES)) };
}

/**
 * How long the KDF takes on THIS phone (ms). Shown on the backup screen and
 * recorded in UAT; the dummy passphrase/salt never leave the function.
 */
export async function benchmarkKdf(
  derive: DeriveKey = deriveWrappingKey,
  params: KdfParams = {
    ...DEFAULT_ARGON2ID,
    salt: bytesToBase64(new Uint8Array(SALT_BYTES)),
  },
  now: () => number = Date.now,
): Promise<number> {
  const started = now();
  const key = await derive('benchmark passphrase', params);
  key.fill(0);
  return now() - started;
}

// ---------------------------------------------------------- key wrap ----

export async function wrapBackupKey(
  aead: Aead,
  wrappingKey: Uint8Array,
  backupKey: Uint8Array,
): Promise<Uint8Array> {
  return aead.seal(wrappingKey, backupKey, KEY_AAD);
}

/** Wrong passphrase -> BackupError('wrong_passphrase'). */
export async function unwrapBackupKey(
  aead: Aead,
  wrappingKey: Uint8Array,
  wrapped: Uint8Array,
): Promise<Uint8Array> {
  if (wrapped.length !== WRAPPED_KEY_BYTES) throw new BackupError('corrupt');
  let key: Uint8Array;
  try {
    key = await aead.open(wrappingKey, wrapped, KEY_AAD);
  } catch (error) {
    throw new BackupError(
      error instanceof AeadAuthError ? 'wrong_passphrase' : 'corrupt',
    );
  }
  if (key.length !== KEY_BYTES) throw new BackupError('corrupt');
  return key;
}

// ---------------------------------------------------------- envelope ----

/** What the server stores and returns (GET /backups/latest | /:version). */
export interface BackupEnvelope {
  version: number;
  formatVersion: number;
  cipher: string;
  kdf: unknown;
  wrappedVaultKey: string;
  ciphertext: string;
}

export interface CheckedEnvelope {
  version: number;
  kdf: KdfParams;
  wrappedKey: Uint8Array;
  ciphertext: Uint8Array;
}

/** Unknown format / cipher / KDF -> unsupported_format; bad base64 -> corrupt. */
export function checkEnvelope(envelope: BackupEnvelope): CheckedEnvelope {
  if (
    envelope.formatVersion !== BACKUP_FORMAT_VERSION ||
    envelope.cipher !== BACKUP_CIPHER
  ) {
    throw new BackupError('unsupported_format');
  }
  const kdf = kdfParamsSchema.safeParse(envelope.kdf);
  if (!kdf.success) throw new BackupError('unsupported_format');
  try {
    return {
      version: envelope.version,
      kdf: kdf.data,
      wrappedKey: base64ToBytes(envelope.wrappedVaultKey),
      ciphertext: base64ToBytes(envelope.ciphertext),
    };
  } catch {
    throw new BackupError('corrupt');
  }
}

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}
