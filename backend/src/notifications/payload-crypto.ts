import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { deriveKey } from '../common/crypto.js';

/**
 * Job payloads contain OTP codes, links and recipient addresses. They are
 * encrypted (AES-256-GCM, key derived from the KEK) before they are stored in
 * Valkey, so a Redis dump or BullMQ UI shows nothing sensitive.
 */
export interface EncryptedPayload {
  v: 1;
  iv: string;
  tag: string;
  ct: string;
}

const PURPOSE = 'oneauth:queue-payload:v1';
const TAG_BYTES = 16;

export class PayloadCipher {
  private readonly key: Buffer;

  constructor(kek: Buffer) {
    this.key = deriveKey(kek, PURPOSE);
  }

  encrypt(value: unknown, aad: string): EncryptedPayload {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([
      cipher.update(JSON.stringify(value), 'utf8'),
      cipher.final(),
    ]);
    return {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ct: ct.toString('base64'),
    };
  }

  decrypt<T>(payload: EncryptedPayload, aad: string): T {
    if (payload.v !== 1) throw new Error('Unsupported payload version');
    const tag = Buffer.from(payload.tag, 'base64');
    // A truncated tag would make forgery far easier: require the full 16 bytes.
    if (tag.length !== TAG_BYTES)
      throw new Error('Invalid payload authentication tag');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(payload.iv, 'base64'),
      { authTagLength: TAG_BYTES },
    );
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(payload.ct, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString('utf8')) as T;
  }
}
