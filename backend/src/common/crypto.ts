import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** Random opaque token, base64url (no padding). 32 bytes = 256 bits. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** SHA-256 as base64url - used to store high-entropy tokens (refresh, invite, reset). */
export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** HMAC-SHA256 as base64url. */
export function hmacSha256(key: Buffer, value: string | Buffer): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

/**
 * Derives an independent 32-byte sub-key from a master secret (HKDF-SHA256),
 * so one secret never serves two purposes directly.
 */
export function deriveKey(master: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), purpose, 32));
}

/** Constant-time string comparison (returns false on length mismatch). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
