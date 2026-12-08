/**
 * RFC 4648 base32 (the alphabet used by otpauth:// secrets, Google Key URI
 * format). Decoding is strict about characters but tolerant about the usual
 * human formatting: lowercase, spaces / hyphens between groups and optional
 * '=' padding (which, if present, must be correct).
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LOOKUP: Record<string, number> = Object.fromEntries(
  [...ALPHABET].map((c, i) => [c, i]),
);

/** Valid lengths (mod 8) of unpadded base32 text: 0, 2, 4, 5, 7. */
const VALID_REMAINDERS = new Set([0, 2, 4, 5, 7]);

/** Decoded secret limits: 80 bits minimum (RFC 4226 recommends 160), 1024 bits max. */
export const MIN_SECRET_BYTES = 10;
export const MAX_SECRET_BYTES = 128;

export type Base32Error = 'empty' | 'invalid_characters' | 'invalid_padding' | 'invalid_length';

export class Base32DecodeError extends Error {
  constructor(readonly reason: Base32Error) {
    super(`Invalid base32 secret (${reason})`);
    this.name = 'Base32DecodeError';
  }
}

/** Uppercases and removes spaces / hyphens; padding is kept for validation. */
export function normalizeBase32(input: string): string {
  return input.replace(/[\s-]+/g, '').toUpperCase();
}

export function decodeBase32(input: string): Uint8Array {
  const text = normalizeBase32(input);
  if (text.length === 0) throw new Base32DecodeError('empty');
  const firstPad = text.indexOf('=');
  const body = firstPad === -1 ? text : text.slice(0, firstPad);
  if (firstPad !== -1) {
    const padding = text.slice(firstPad);
    if (!/^=+$/.test(padding) || text.length % 8 !== 0) {
      throw new Base32DecodeError('invalid_padding');
    }
  }
  if (body.length === 0) throw new Base32DecodeError('empty');
  if (!VALID_REMAINDERS.has(body.length % 8)) throw new Base32DecodeError('invalid_length');

  const out = new Uint8Array(Math.floor((body.length * 5) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of body) {
    const value = LOOKUP[char];
    if (value === undefined) throw new Base32DecodeError('invalid_characters');
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (buffer >>> bits) & 0xff;
      index += 1;
    }
    buffer &= (1 << bits) - 1;
  }
  return out;
}

/** Unpadded uppercase base32 (the canonical form stored in the vault). */
export function encodeBase32(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}
