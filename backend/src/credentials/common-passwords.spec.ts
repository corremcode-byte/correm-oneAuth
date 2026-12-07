import { commonPasswords } from './common-passwords.js';

describe('commonPasswords', () => {
  const list = commonPasswords();

  it('loads the bundled list (> 90k entries)', () => {
    expect(list.size).toBeGreaterThan(90_000);
  });

  it('contains well-known common passwords', () => {
    for (const word of [
      'password',
      '123456',
      'qwerty',
      'iloveyou',
      'letmein',
      'dragon',
    ]) {
      expect(list.has(word)).toBe(true);
    }
  });

  it('stores entries lower-cased, trimmed and non-empty', () => {
    for (const entry of list) {
      expect(entry).toBe(entry.toLowerCase());
      expect(entry).toBe(entry.trim());
      expect(entry.length).toBeGreaterThan(0);
    }
  });

  it('does not contain upper-case variants (lookups must lower-case first)', () => {
    expect(list.has('Password')).toBe(false);
    expect(list.has('PASSWORD')).toBe(false);
  });

  it('does not contain a long random passphrase', () => {
    expect(list.has('zebra-copper-lantern-mosaic')).toBe(false);
  });

  it('is loaded once and cached (same instance on every call)', () => {
    expect(commonPasswords()).toBe(list);
    expect(commonPasswords()).toBe(commonPasswords());
  });
});
