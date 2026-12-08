import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import type { OtpAlgorithm, OtpDigits } from './types';

/**
 * HOTP (RFC 4226) / TOTP (RFC 6238) on top of the audited, pure-JS
 * @noble/hashes HMAC. Pure JS so it runs the same on Hermes, the web
 * preview and Node (tests); verified against the RFC test vectors.
 */
const HASHES = { SHA1: sha1, SHA256: sha256, SHA512: sha512 } as const;

const MAX_SAFE_COUNTER = Number.MAX_SAFE_INTEGER;

/** 8-byte big-endian counter (moving factor). */
function counterBytes(counter: number): Uint8Array {
  if (!Number.isSafeInteger(counter) || counter < 0 || counter > MAX_SAFE_COUNTER) {
    throw new RangeError('counter must be a non-negative safe integer');
  }
  const out = new Uint8Array(8);
  let value = counter;
  for (let i = 7; i >= 0; i -= 1) {
    out[i] = value % 256;
    value = Math.floor(value / 256);
  }
  return out;
}

export function hotp(
  secret: Uint8Array,
  counter: number,
  algorithm: OtpAlgorithm = 'SHA1',
  digits: OtpDigits = 6,
): string {
  const mac = hmac(HASHES[algorithm], secret, counterBytes(counter));
  // Dynamic truncation (RFC 4226 section 5.3).
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return (binary % 10 ** digits).toString().padStart(digits, '0');
}

/** RFC 6238 time step for a unix time in milliseconds. */
export function timeStep(nowMs: number, period: number): number {
  return Math.floor(nowMs / 1000 / period);
}

export function totp(
  secret: Uint8Array,
  nowMs: number,
  period = 30,
  algorithm: OtpAlgorithm = 'SHA1',
  digits: OtpDigits = 6,
): string {
  return hotp(secret, timeStep(nowMs, period), algorithm, digits);
}

/** Whole seconds until the current TOTP code changes (1..period). */
export function secondsRemaining(nowMs: number, period: number): number {
  const elapsed = Math.floor(nowMs / 1000) % period;
  return period - elapsed;
}

/** "482913" -> "482 913", "48291373" -> "4829 1373" (easier to read aloud). */
export function formatCode(code: string): string {
  const half = Math.ceil(code.length / 2);
  return `${code.slice(0, half)} ${code.slice(half)}`;
}
