import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import {
  parseP256PublicKey,
  publicKeyFromSpki,
  publicKeyInputSchema,
  registrationMessage,
  signedRequestMessage,
  verifyP256Signature,
} from './public-key.js';

interface Jwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  d?: string;
}

function p256() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const spki = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64');
  const jwk = publicKey.export({ format: 'jwk' }) as Jwk;
  return { publicKey, privateKey, spki, jwk };
}

function signWith(
  privateKey: KeyObject,
  message: Buffer,
  encoding: 'der' | 'ieee-p1363',
): string {
  return sign('sha256', message, {
    key: privateKey,
    dsaEncoding: encoding,
  }).toString('base64');
}

describe('publicKeyInputSchema', () => {
  const { spki, jwk } = p256();

  it('accepts an SPKI base64 string and a P-256 JWK', () => {
    expect(publicKeyInputSchema.safeParse(spki).success).toBe(true);
    expect(publicKeyInputSchema.safeParse(jwk).success).toBe(true);
  });

  it('strips unknown JWK members such as the private scalar "d"', () => {
    const parsed = publicKeyInputSchema.parse({
      ...jwk,
      d: 'A'.repeat(43),
      kid: 'x',
    });
    expect(parsed).toEqual({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y });
  });

  it('rejects other curves / key types and too short strings', () => {
    expect(
      publicKeyInputSchema.safeParse({ ...jwk, crv: 'P-384' }).success,
    ).toBe(false);
    expect(publicKeyInputSchema.safeParse({ ...jwk, kty: 'RSA' }).success).toBe(
      false,
    );
    expect(publicKeyInputSchema.safeParse('short').success).toBe(false);
    expect(
      publicKeyInputSchema.safeParse({ kty: 'EC', crv: 'P-256', x: jwk.x })
        .success,
    ).toBe(false);
  });
});

describe('parseP256PublicKey', () => {
  it('accepts an SPKI DER base64 key and returns the canonical SPKI', () => {
    const { spki } = p256();
    const parsed = parseP256PublicKey(spki);
    expect(parsed).not.toBeNull();
    expect(parsed?.spki).toBe(spki);
    expect(parsed?.key.type).toBe('public');
    expect(parsed?.key.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
  });

  it('accepts a JWK and canonicalises it to the same SPKI', () => {
    const { spki, jwk } = p256();
    const parsed = parseP256PublicKey({
      kty: 'EC',
      crv: 'P-256',
      x: jwk.x,
      y: jwk.y,
    });
    expect(parsed?.spki).toBe(spki);
  });

  it('ignores a private "d" member on a JWK and still yields only the public key', () => {
    const { privateKey, spki } = p256();
    const privJwk = privateKey.export({ format: 'jwk' }) as Jwk;
    expect(privJwk.d).toBeDefined();
    const parsed = parseP256PublicKey(privJwk as never);
    expect(parsed?.key.type).toBe('public');
    expect(parsed?.spki).toBe(spki);
  });

  it('rejects a P-384 key (SPKI and JWK)', () => {
    const { publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'secp384r1',
    });
    expect(
      parseP256PublicKey(
        publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      ),
    ).toBeNull();
    const jwk = publicKey.export({ format: 'jwk' }) as Jwk;
    // P-384 coordinates labelled as P-256 must not slip through either.
    expect(
      parseP256PublicKey({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }),
    ).toBeNull();
  });

  it('rejects an RSA key', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(
      parseP256PublicKey(
        publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      ),
    ).toBeNull();
  });

  it('rejects an Ed25519 key', () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    expect(
      parseP256PublicKey(
        publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      ),
    ).toBeNull();
  });

  it('rejects a private key passed as PKCS#8 instead of SPKI', () => {
    const { privateKey } = p256();
    expect(
      parseP256PublicKey(
        privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      ),
    ).toBeNull();
  });

  it('rejects garbage without throwing', () => {
    expect(parseP256PublicKey('')).toBeNull();
    expect(parseP256PublicKey('not a key at all!!!'.repeat(6))).toBeNull();
    expect(
      parseP256PublicKey(Buffer.alloc(91, 7).toString('base64')),
    ).toBeNull();
  });

  it('rejects a JWK whose point is not on the curve', () => {
    const { jwk } = p256();
    // Swapping x and y almost surely yields a point that is not on P-256.
    expect(
      parseP256PublicKey({ kty: 'EC', crv: 'P-256', x: jwk.y, y: jwk.x }),
    ).toBeNull();
    expect(
      parseP256PublicKey({
        kty: 'EC',
        crv: 'P-256',
        x: 'A'.repeat(43),
        y: 'A'.repeat(43),
      }),
    ).toBeNull();
  });
});

describe('publicKeyFromSpki', () => {
  it('round-trips the canonical SPKI', () => {
    const { spki } = p256();
    expect(
      publicKeyFromSpki(spki)
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
    ).toBe(spki);
  });
});

describe('verifyP256Signature', () => {
  const message = Buffer.from('hello device', 'utf8');

  it('accepts a DER signature and a raw r||s (64-byte) signature', () => {
    const { publicKey, privateKey } = p256();
    const der = signWith(privateKey, message, 'der');
    const raw = signWith(privateKey, message, 'ieee-p1363');
    expect(Buffer.from(raw, 'base64')).toHaveLength(64);
    expect(Buffer.from(der, 'base64').length).not.toBe(64);
    expect(verifyP256Signature(publicKey, message, der)).toBe(true);
    expect(verifyP256Signature(publicKey, message, raw)).toBe(true);
  });

  it('rejects a signature made with a different key', () => {
    const a = p256();
    const b = p256();
    expect(
      verifyP256Signature(
        a.publicKey,
        message,
        signWith(b.privateKey, message, 'der'),
      ),
    ).toBe(false);
    expect(
      verifyP256Signature(
        a.publicKey,
        message,
        signWith(b.privateKey, message, 'ieee-p1363'),
      ),
    ).toBe(false);
  });

  it('rejects a tampered message', () => {
    const { publicKey, privateKey } = p256();
    const sig = signWith(privateKey, message, 'ieee-p1363');
    expect(
      verifyP256Signature(publicKey, Buffer.from('hello device!', 'utf8'), sig),
    ).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const { publicKey, privateKey } = p256();
    const raw = Buffer.from(
      signWith(privateKey, message, 'ieee-p1363'),
      'base64',
    );
    raw[10] = (raw[10] ?? 0) ^ 0xff;
    expect(
      verifyP256Signature(publicKey, message, raw.toString('base64')),
    ).toBe(false);
  });

  it('returns false (never throws) for garbage, too short and too long signatures', () => {
    const { publicKey } = p256();
    expect(verifyP256Signature(publicKey, message, '')).toBe(false);
    expect(verifyP256Signature(publicKey, message, 'AAAA')).toBe(false);
    expect(
      verifyP256Signature(
        publicKey,
        message,
        Buffer.alloc(81, 1).toString('base64'),
      ),
    ).toBe(false);
    expect(
      verifyP256Signature(
        publicKey,
        message,
        Buffer.alloc(63, 1).toString('base64'),
      ),
    ).toBe(false);
    expect(verifyP256Signature(publicKey, message, '%%%not-base64%%%')).toBe(
      false,
    );
  });
});

describe('canonical messages', () => {
  it('registrationMessage has the exact V1 format', () => {
    expect(registrationMessage('abc123').toString('utf8')).toBe(
      'ONEAUTH-DEVICE-REGISTRATION-V1\nabc123',
    );
  });

  it('signedRequestMessage upper-cases the method and joins fields with newlines', () => {
    expect(
      signedRequestMessage(
        'post',
        '/v1/devices/x?a=1&b=2',
        '1700000000',
        'nonce_1',
      ).toString('utf8'),
    ).toBe('ONEAUTH-SIG-V1\nPOST\n/v1/devices/x?a=1&b=2\n1700000000\nnonce_1');
  });
});
