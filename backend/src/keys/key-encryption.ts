import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * AES-256-GCM envelope used for server-side secrets encrypted with the KEK
 * (doc 9.10). Layout: version(1) | iv(12) | tag(16) | ciphertext.
 * `aad` binds the ciphertext to its owner (e.g. key id + KEK id): moving a
 * ciphertext to another row, or tampering with any byte, makes decrypt fail.
 */
export function encryptWithKek(
  kek: Buffer,
  plaintext: Buffer,
  aad: string,
): Buffer {
  if (kek.length !== 32) throw new Error('KEK must be 32 bytes');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', kek, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([
    Buffer.from([VERSION]),
    iv,
    cipher.getAuthTag(),
    ciphertext,
  ]);
}

export function decryptWithKek(
  kek: Buffer,
  envelope: Buffer,
  aad: string,
): Buffer {
  if (kek.length !== 32) throw new Error('KEK must be 32 bytes');
  if (
    envelope.length < 1 + IV_BYTES + TAG_BYTES + 1 ||
    envelope[0] !== VERSION
  ) {
    throw new Error('Unsupported or corrupt key envelope');
  }
  const iv = envelope.subarray(1, 1 + IV_BYTES);
  const tag = envelope.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const ciphertext = envelope.subarray(1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', kek, iv, {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
