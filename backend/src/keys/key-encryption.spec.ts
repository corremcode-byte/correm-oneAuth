import { randomBytes } from 'node:crypto';
import { decryptWithKek, encryptWithKek } from './key-encryption.js';

const AAD = 'oneauth:signing-key:v1:kid-1:kek-test-1';
// Envelope layout: version(1) | iv(12) | tag(16) | ciphertext.
const IV_OFFSET = 1;
const TAG_OFFSET = 13;
const CT_OFFSET = 29;

function flipByte(buf: Buffer, index: number): Buffer {
  const copy = Buffer.from(buf);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
}

describe('key-encryption (AES-256-GCM envelope)', () => {
  const kek = randomBytes(32);
  const plaintext = Buffer.from('super secret private key DER bytes');

  it('round-trips plaintext with the same KEK and AAD', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(decryptWithKek(kek, envelope, AAD).equals(plaintext)).toBe(true);
  });

  it('produces the documented layout: version 1, 12-byte IV, 16-byte tag, ciphertext of plaintext length', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(envelope[0]).toBe(1);
    expect(envelope.length).toBe(1 + 12 + 16 + plaintext.length);
  });

  it('never contains the plaintext and uses a fresh IV each time', () => {
    const a = encryptWithKek(kek, plaintext, AAD);
    const b = encryptWithKek(kek, plaintext, AAD);
    expect(a.indexOf(plaintext)).toBe(-1);
    expect(
      a
        .subarray(IV_OFFSET, TAG_OFFSET)
        .equals(b.subarray(IV_OFFSET, TAG_OFFSET)),
    ).toBe(false);
    expect(a.equals(b)).toBe(false);
  });

  it('round-trips an empty-ish 1-byte plaintext (minimum envelope size)', () => {
    const envelope = encryptWithKek(kek, Buffer.from([7]), AAD);
    expect(decryptWithKek(kek, envelope, AAD)).toEqual(Buffer.from([7]));
  });

  it('rejects a tampered ciphertext byte', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() =>
      decryptWithKek(kek, flipByte(envelope, CT_OFFSET + 3), AAD),
    ).toThrow();
  });

  it('rejects a tampered IV', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() =>
      decryptWithKek(kek, flipByte(envelope, IV_OFFSET), AAD),
    ).toThrow();
  });

  it('rejects a tampered auth tag', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() =>
      decryptWithKek(kek, flipByte(envelope, TAG_OFFSET + 5), AAD),
    ).toThrow();
  });

  it('rejects a truncated tag/ciphertext', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() =>
      decryptWithKek(kek, envelope.subarray(0, envelope.length - 1), AAD),
    ).toThrow();
    expect(() =>
      decryptWithKek(kek, envelope.subarray(0, CT_OFFSET), AAD),
    ).toThrow('Unsupported or corrupt key envelope');
  });

  it('rejects a different AAD (ciphertext moved to another row / KEK id)', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() =>
      decryptWithKek(kek, envelope, 'oneauth:signing-key:v1:kid-2:kek-test-1'),
    ).toThrow();
    expect(() => decryptWithKek(kek, envelope, '')).toThrow();
  });

  it('rejects a wrong KEK', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() => decryptWithKek(randomBytes(32), envelope, AAD)).toThrow();
  });

  it('rejects an unknown version byte', () => {
    const envelope = encryptWithKek(kek, plaintext, AAD);
    const v2 = Buffer.from(envelope);
    v2[0] = 2;
    expect(() => decryptWithKek(kek, v2, AAD)).toThrow(
      'Unsupported or corrupt key envelope',
    );
    const v0 = Buffer.from(envelope);
    v0[0] = 0;
    expect(() => decryptWithKek(kek, v0, AAD)).toThrow(
      'Unsupported or corrupt key envelope',
    );
  });

  it('rejects an empty envelope', () => {
    expect(() => decryptWithKek(kek, Buffer.alloc(0), AAD)).toThrow(
      'Unsupported or corrupt key envelope',
    );
  });

  it('requires a 32-byte KEK for both encrypt and decrypt', () => {
    expect(() => encryptWithKek(randomBytes(16), plaintext, AAD)).toThrow(
      'KEK must be 32 bytes',
    );
    expect(() => encryptWithKek(randomBytes(33), plaintext, AAD)).toThrow(
      'KEK must be 32 bytes',
    );
    const envelope = encryptWithKek(kek, plaintext, AAD);
    expect(() => decryptWithKek(randomBytes(31), envelope, AAD)).toThrow(
      'KEK must be 32 bytes',
    );
  });
});
