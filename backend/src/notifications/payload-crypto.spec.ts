import { randomBytes } from 'node:crypto';
import { type EncryptedPayload, PayloadCipher } from './payload-crypto.js';

const value = {
  to: 'alice@example.com',
  template: 'otp',
  data: { code: '482913', expiresInMinutes: 10 },
};

function flip(base64: string): string {
  const buf = Buffer.from(base64, 'base64');
  buf[0] = (buf[0] ?? 0) ^ 0x01;
  return buf.toString('base64');
}

describe('PayloadCipher', () => {
  const kek = randomBytes(32);
  const cipher = new PayloadCipher(kek);

  it('roundtrips a JSON value', () => {
    const payload = cipher.encrypt(value, 'email:otp');
    expect(payload.v).toBe(1);
    expect(Buffer.from(payload.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(payload.tag, 'base64')).toHaveLength(16);
    expect(cipher.decrypt(payload, 'email:otp')).toEqual(value);
  });

  it('another instance with the same KEK can decrypt', () => {
    expect(
      new PayloadCipher(kek).decrypt(cipher.encrypt(value, 'a'), 'a'),
    ).toEqual(value);
  });

  it('ciphertext does not contain the plaintext', () => {
    const payload = cipher.encrypt(value, 'email:otp');
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('482913');
    expect(Buffer.from(payload.ct, 'base64').toString('utf8')).not.toContain(
      '482913',
    );
  });

  it('uses a fresh IV per encryption', () => {
    const a = cipher.encrypt(value, 'x');
    const b = cipher.encrypt(value, 'x');
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it('tampered ciphertext / tag / iv -> throws', () => {
    const payload = cipher.encrypt(value, 'email:otp');
    expect(() =>
      cipher.decrypt({ ...payload, ct: flip(payload.ct) }, 'email:otp'),
    ).toThrow();
    expect(() =>
      cipher.decrypt({ ...payload, tag: flip(payload.tag) }, 'email:otp'),
    ).toThrow();
    expect(() =>
      cipher.decrypt({ ...payload, iv: flip(payload.iv) }, 'email:otp'),
    ).toThrow();
  });

  it('wrong AAD -> throws', () => {
    const payload = cipher.encrypt(value, 'email:otp');
    expect(() => cipher.decrypt(payload, 'email:invite')).toThrow();
  });

  it('wrong KEK -> throws', () => {
    const payload = cipher.encrypt(value, 'email:otp');
    expect(() =>
      new PayloadCipher(randomBytes(32)).decrypt(payload, 'email:otp'),
    ).toThrow();
  });

  // Regression (fixed): decrypt() does not pin authTagLength (createDecipheriv(..., { authTagLength: 16 })) nor
  // check the tag length, so Node 24 accepts a truncated tag (4 bytes) with only a DEP0182 warning.
  // That weakens GCM integrity of queue payloads (forgery needs ~2^32 tries instead of 2^128).
  it('truncated auth tag -> throws', () => {
    const payload = cipher.encrypt(value, 'email:otp');
    const short = Buffer.from(payload.tag, 'base64')
      .subarray(0, 4)
      .toString('base64');
    expect(() =>
      cipher.decrypt({ ...payload, tag: short }, 'email:otp'),
    ).toThrow();
  });

  it('unsupported version -> throws', () => {
    const payload = {
      ...cipher.encrypt(value, 'a'),
      v: 2,
    } as unknown as EncryptedPayload;
    expect(() => cipher.decrypt(payload, 'a')).toThrow(
      'Unsupported payload version',
    );
  });
});
