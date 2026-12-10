import { z } from 'zod';

/**
 * Encrypted backup format (Phase 5, doc 4.7 / 9.8). The server never sees the
 * passphrase, the vault key or any TOTP secret: it validates only the SHAPE of
 * the opaque fields and allow-lists the algorithms, so a client can never
 * store a backup that a future app version could not (or should not) open.
 *
 * Byte layouts (both AES-256-GCM, 96-bit nonce, 128-bit tag):
 *   ciphertext      = nonce(12) | encrypted vault document | tag(16)
 *   wrappedVaultKey = nonce(12) | encrypted 32-byte vault key | tag(16)
 */
export const BACKUP_FORMAT_VERSIONS = [1] as const;
export const BACKUP_CIPHERS = ['AES-256-GCM'] as const;

export const GCM_NONCE_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const VAULT_KEY_BYTES = 32;
export const WRAPPED_KEY_BYTES = GCM_NONCE_BYTES + VAULT_KEY_BYTES + GCM_TAG_BYTES;
/** Smallest possible sealed payload: nonce + 1 byte + tag. */
export const MIN_CIPHERTEXT_BYTES = GCM_NONCE_BYTES + 1 + GCM_TAG_BYTES;

/**
 * KDF bounds. Lower bounds follow OWASP (Argon2id m=19 MiB, t=2, p=1; scrypt
 * N=2^15 r=8 is the floor we accept from slow phones). Upper bounds stop a
 * malicious upload from making the restoring phone run out of memory.
 */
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

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Strict standard base64 (padding required, no whitespace / url-safe chars). */
export function decodeBase64Strict(value: string): Buffer | null {
  if (!BASE64.test(value)) return null;
  return Buffer.from(value, 'base64');
}

function base64Bytes(min: number, max: number, label: string) {
  return z
    .string()
    .max(Math.ceil(max / 3) * 4)
    .refine((value) => {
      const bytes = decodeBase64Strict(value);
      return bytes !== null && bytes.length >= min && bytes.length <= max;
    }, `${label} must be standard base64 of ${min === max ? `${min}` : `${min}-${max}`} bytes`);
}

const int = (min: number, max: number) => z.number().int().min(min).max(max);

const salt = base64Bytes(
  KDF_LIMITS.saltBytes.min,
  KDF_LIMITS.saltBytes.max,
  'salt',
);

export const argon2idKdfSchema = z
  .object({
    algorithm: z.literal('argon2id'),
    salt,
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

export const scryptKdfSchema = z
  .object({
    algorithm: z.literal('scrypt'),
    salt,
    logN: int(KDF_LIMITS.scrypt.logN.min, KDF_LIMITS.scrypt.logN.max),
    r: int(KDF_LIMITS.scrypt.r.min, KDF_LIMITS.scrypt.r.max),
    p: int(KDF_LIMITS.scrypt.p.min, KDF_LIMITS.scrypt.p.max),
  })
  .strict();

export const kdfSchema = z.discriminatedUnion('algorithm', [
  argon2idKdfSchema,
  scryptKdfSchema,
]);
export type BackupKdf = z.output<typeof kdfSchema>;

/** Hard ceiling for the string length; the exact size limit comes from env. */
const MAX_CIPHERTEXT_STRING = Math.ceil(8_388_608 / 3) * 4;

export const uploadBackupSchema = z
  .object({
    /**
     * Optimistic concurrency: the version this upload replaces (null = the
     * first backup). A mismatch means another phone uploaded meanwhile: 409.
     */
    baseVersion: z.number().int().min(1).max(2_147_483_647).nullable(),
    formatVersion: z.union(
      BACKUP_FORMAT_VERSIONS.map((version) => z.literal(version)),
    ),
    cipher: z.enum(BACKUP_CIPHERS),
    kdf: kdfSchema,
    wrappedVaultKey: base64Bytes(
      WRAPPED_KEY_BYTES,
      WRAPPED_KEY_BYTES,
      'wrappedVaultKey',
    ),
    ciphertext: z
      .string()
      .min(1)
      .max(MAX_CIPHERTEXT_STRING)
      .refine((value) => {
        const bytes = decodeBase64Strict(value);
        return bytes !== null && bytes.length >= MIN_CIPHERTEXT_BYTES;
      }, `ciphertext must be standard base64 of at least ${MIN_CIPHERTEXT_BYTES} bytes`),
  })
  .strict();
export type UploadBackupInput = z.output<typeof uploadBackupSchema>;

export const backupVersionParamSchema = z
  .object({ version: z.coerce.number().int().min(1).max(2_147_483_647) })
  .strict();
