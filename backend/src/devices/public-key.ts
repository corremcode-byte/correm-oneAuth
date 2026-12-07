import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import { z } from 'zod';

/** Device public key as sent by the app: SPKI DER (base64) or an EC JWK. */
export const publicKeyInputSchema = z.union([
  z.string().min(80).max(400),
  z
    .object({
      kty: z.literal('EC'),
      crv: z.literal('P-256'),
      x: z.string().min(40).max(50),
      y: z.string().min(40).max(50),
    })
    .strip(),
]);
export type PublicKeyInput = z.infer<typeof publicKeyInputSchema>;

export interface ParsedPublicKey {
  key: KeyObject;
  /** Canonical storage form: SPKI DER, base64. */
  spki: string;
}

/**
 * Accepts only EC P-256 public keys (doc 3.21: Secure Enclave supports only
 * P-256; one verification path for both platforms). Returns null otherwise.
 */
export function parseP256PublicKey(
  input: PublicKeyInput,
): ParsedPublicKey | null {
  try {
    const key =
      typeof input === 'string'
        ? createPublicKey({
            key: Buffer.from(input, 'base64'),
            format: 'der',
            type: 'spki',
          })
        : createPublicKey({
            key: { kty: 'EC', crv: 'P-256', x: input.x, y: input.y },
            format: 'jwk',
          });
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ec') return null;
    if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    const spki = key.export({ format: 'der', type: 'spki' }).toString('base64');
    return { key, spki };
  } catch {
    return null;
  }
}

export function publicKeyFromSpki(spki: string): KeyObject {
  return createPublicKey({
    key: Buffer.from(spki, 'base64'),
    format: 'der',
    type: 'spki',
  });
}

/**
 * ECDSA P-256 / SHA-256 verification. Accepts both signature encodings:
 * raw r||s (64 bytes, WebCrypto) and ASN.1 DER (Android Keystore, iOS SecKey).
 * Never throws.
 */
export function verifyP256Signature(
  key: KeyObject,
  message: Buffer,
  signatureB64: string,
): boolean {
  try {
    const signature = Buffer.from(signatureB64, 'base64');
    if (signature.length < 8 || signature.length > 80) return false;
    const dsaEncoding = signature.length === 64 ? 'ieee-p1363' : 'der';
    return verify('sha256', message, { key, dsaEncoding }, signature);
  } catch {
    return false;
  }
}

/** Message the app signs at registration (proves possession of the private key). */
export function registrationMessage(nonce: string): Buffer {
  return Buffer.from(`ONEAUTH-DEVICE-REGISTRATION-V1\n${nonce}`, 'utf8');
}

/**
 * Canonical string for device-signed requests (doc 7.4):
 * method + path (incl. query) + timestamp + nonce.
 */
export function signedRequestMessage(
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
): Buffer {
  return Buffer.from(
    ['ONEAUTH-SIG-V1', method.toUpperCase(), path, timestamp, nonce].join('\n'),
    'utf8',
  );
}
