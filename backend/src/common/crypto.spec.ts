import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  deriveKey,
  hmacSha256,
  randomToken,
  safeEqual,
  sha256,
} from './crypto.js';

const BASE64URL = /^[A-Za-z0-9_-]+$/;

describe('crypto helpers', () => {
  describe('randomToken', () => {
    it('is 43 base64url chars for 32 bytes (no padding)', () => {
      const token = randomToken();
      expect(token).toHaveLength(43);
      expect(token).toMatch(BASE64URL);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    });

    it('honours a custom byte length', () => {
      expect(Buffer.from(randomToken(16), 'base64url')).toHaveLength(16);
      expect(randomToken(16)).toHaveLength(22);
    });

    it('is unique across many calls', () => {
      const tokens = new Set(Array.from({ length: 1000 }, () => randomToken()));
      expect(tokens.size).toBe(1000);
    });
  });

  describe('sha256', () => {
    it('is deterministic base64url and matches node:crypto', () => {
      expect(sha256('abc')).toBe(sha256('abc'));
      expect(sha256('abc')).toBe(
        createHash('sha256').update('abc').digest('base64url'),
      );
      expect(sha256('abc')).toMatch(BASE64URL);
      expect(sha256('abc')).toHaveLength(43);
    });

    it('accepts buffers and differs for different input', () => {
      expect(sha256(Buffer.from('abc'))).toBe(sha256('abc'));
      expect(sha256('abc')).not.toBe(sha256('abd'));
    });
  });

  describe('hmacSha256', () => {
    it('matches node:crypto and differs by key and message', () => {
      const k1 = randomBytes(32);
      const k2 = randomBytes(32);
      expect(hmacSha256(k1, 'msg')).toBe(
        createHmac('sha256', k1).update('msg').digest('base64url'),
      );
      expect(hmacSha256(k1, 'msg')).toBe(hmacSha256(k1, 'msg'));
      expect(hmacSha256(k1, 'msg')).not.toBe(hmacSha256(k2, 'msg'));
      expect(hmacSha256(k1, 'msg')).not.toBe(hmacSha256(k1, 'msg2'));
      expect(hmacSha256(k1, 'msg')).toMatch(BASE64URL);
    });
  });

  describe('deriveKey', () => {
    const master = randomBytes(32);

    it('returns 32 deterministic bytes', () => {
      const key = deriveKey(master, 'purpose-a');
      expect(Buffer.isBuffer(key)).toBe(true);
      expect(key).toHaveLength(32);
      expect(deriveKey(master, 'purpose-a').equals(key)).toBe(true);
    });

    it('differs by purpose and by master, and never equals the master', () => {
      const a = deriveKey(master, 'purpose-a');
      expect(deriveKey(master, 'purpose-b').equals(a)).toBe(false);
      expect(deriveKey(randomBytes(32), 'purpose-a').equals(a)).toBe(false);
      expect(a.equals(master)).toBe(false);
    });
  });

  describe('safeEqual', () => {
    it('is true for equal strings, false otherwise', () => {
      expect(safeEqual('abc', 'abc')).toBe(true);
      expect(safeEqual('', '')).toBe(true);
      expect(safeEqual('abc', 'abd')).toBe(false);
    });

    it('returns false (does not throw) for different lengths', () => {
      expect(safeEqual('abc', 'abcd')).toBe(false);
      expect(safeEqual('', 'a')).toBe(false);
      // same char count, different byte length
      expect(safeEqual('é', 'e')).toBe(false);
    });
  });
});
