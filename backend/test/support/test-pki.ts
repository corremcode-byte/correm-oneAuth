import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  sign,
  X509Certificate,
} from 'node:crypto';
import { encodeCbor } from '../../src/attestation/cbor.js';

/**
 * Test-only PKI (Phase 7): builds SYNTHETIC X.509 chains with a tiny DER
 * encoder, so attestation verifiers can be tested with our own roots instead
 * of real device evidence. Never used by production code.
 */

// ---------------------------------------------------------------- DER encoder
function lengthBytes(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number | Buffer, content: Buffer): Buffer {
  const head = typeof tag === 'number' ? Buffer.from([tag]) : tag;
  return Buffer.concat([head, lengthBytes(content.length), content]);
}

export const der = {
  seq: (...items: Buffer[]) => tlv(0x30, Buffer.concat(items)),
  set: (...items: Buffer[]) => tlv(0x31, Buffer.concat(items)),
  int: (value: number | Buffer) => {
    if (Buffer.isBuffer(value)) {
      const body =
        (value[0] as number) & 0x80
          ? Buffer.concat([Buffer.from([0]), value])
          : value;
      return tlv(0x02, body);
    }
    const bytes: number[] = [];
    let n = value;
    do {
      bytes.unshift(n % 256);
      n = Math.floor(n / 256);
    } while (n > 0);
    if ((bytes[0] as number) & 0x80) bytes.unshift(0);
    return tlv(0x02, Buffer.from(bytes));
  },
  enumerated: (value: number) => tlv(0x0a, Buffer.from([value])),
  bool: (value: boolean) => tlv(0x01, Buffer.from([value ? 0xff : 0x00])),
  octet: (value: Buffer) => tlv(0x04, value),
  bitString: (value: Buffer) =>
    tlv(0x03, Buffer.concat([Buffer.from([0]), value])),
  utf8: (value: string) => tlv(0x0c, Buffer.from(value, 'utf8')),
  oid: (dotted: string) => {
    const parts = dotted.split('.').map(Number);
    const bytes: number[] = [(parts[0] as number) * 40 + (parts[1] as number)];
    for (const part of parts.slice(2)) {
      const chunk: number[] = [part & 0x7f];
      for (let n = Math.floor(part / 128); n > 0; n = Math.floor(n / 128))
        chunk.unshift((n & 0x7f) | 0x80);
      bytes.push(...chunk);
    }
    return tlv(0x06, Buffer.from(bytes));
  },
  time: (date: Date) => {
    const iso = date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    return date.getUTCFullYear() < 2050
      ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`, 'ascii'))
      : tlv(0x18, Buffer.from(`${iso}Z`, 'ascii'));
  },
  /** Context-specific constructed [n] (EXPLICIT), high-tag-number form for n >= 31. */
  explicit: (n: number, content: Buffer) => {
    if (n < 31) return tlv(0xa0 | n, content);
    const digits: number[] = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128))
      digits.unshift((v & 0x7f) | 0x80);
    return tlv(Buffer.from([0xbf, ...digits]), content);
  },
};

// ---------------------------------------------------------------- certificates
const ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const BASIC_CONSTRAINTS = '2.5.29.19';

export interface TestKey {
  privateKey: KeyObject;
  publicKey: KeyObject;
  spki: Buffer;
}

export function newKey(): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  return {
    privateKey,
    publicKey,
    spki: publicKey.export({ type: 'spki', format: 'der' }),
  };
}

function name(cn: string): Buffer {
  return der.seq(der.set(der.seq(der.oid('2.5.4.3'), der.utf8(cn))));
}

export interface CertOptions {
  subject: string;
  issuer: string;
  subjectKey: TestKey;
  issuerKey: TestKey;
  ca?: boolean;
  notBefore?: Date;
  notAfter?: Date;
  serial?: number;
  /** Extra extensions: [oid, extnValue DER]. */
  extensions?: Array<[string, Buffer]>;
}

export function makeCert(options: CertOptions): X509Certificate {
  const notBefore = options.notBefore ?? new Date(Date.now() - 86_400_000);
  const notAfter = options.notAfter ?? new Date(Date.now() + 365 * 86_400_000);
  const extensions: Buffer[] = [];
  if (options.ca) {
    extensions.push(
      der.seq(
        der.oid(BASIC_CONSTRAINTS),
        der.bool(true),
        der.octet(der.seq(der.bool(true))),
      ),
    );
  }
  for (const [oid, value] of options.extensions ?? [])
    extensions.push(der.seq(der.oid(oid), der.octet(value)));
  const tbs = der.seq(
    der.explicit(0, der.int(2)),
    der.int(options.serial ?? Math.floor(Math.random() * 1_000_000) + 1),
    der.seq(der.oid(ECDSA_SHA256)),
    name(options.issuer),
    der.seq(der.time(notBefore), der.time(notAfter)),
    name(options.subject),
    options.subjectKey.spki,
    ...(extensions.length > 0 ? [der.explicit(3, der.seq(...extensions))] : []),
  );
  const signature = sign('sha256', tbs, options.issuerKey.privateKey);
  return new X509Certificate(
    der.seq(tbs, der.seq(der.oid(ECDSA_SHA256)), der.bitString(signature)),
  );
}

export interface TestChain {
  root: X509Certificate;
  rootKey: TestKey;
  intermediate: X509Certificate;
  intermediateKey: TestKey;
}

export function makeCaChain(prefix = 'Test'): TestChain {
  const rootKey = newKey();
  const intermediateKey = newKey();
  const root = makeCert({
    subject: `${prefix} Root`,
    issuer: `${prefix} Root`,
    subjectKey: rootKey,
    issuerKey: rootKey,
    ca: true,
  });
  const intermediate = makeCert({
    subject: `${prefix} Intermediate`,
    issuer: `${prefix} Root`,
    subjectKey: intermediateKey,
    issuerKey: rootKey,
    ca: true,
  });
  return { root, rootKey, intermediate, intermediateKey };
}

export const b64 = (cert: X509Certificate): string =>
  cert.raw.toString('base64');

// ---------------------------------------------------------------- Android key attestation
export const SECURITY_LEVEL = { software: 0, tee: 1, strongbox: 2 } as const;

export function keyDescription(options: {
  challenge: Buffer;
  attestationLevel?: number;
  keyMintLevel?: number;
  verifiedBootState?: number;
  deviceLocked?: boolean;
  /** Put the root of trust in softwareEnforced instead (older devices). */
  rootOfTrustInSoftware?: boolean;
  omitRootOfTrust?: boolean;
}): Buffer {
  const rootOfTrust = der.explicit(
    704,
    der.seq(
      der.octet(Buffer.alloc(32, 7)),
      der.bool(options.deviceLocked ?? true),
      der.enumerated(options.verifiedBootState ?? 0),
      der.octet(Buffer.alloc(32, 9)),
    ),
  );
  const purpose = der.explicit(1, der.set(der.int(2)));
  const withRot = options.omitRootOfTrust
    ? der.seq(purpose)
    : der.seq(purpose, rootOfTrust);
  const plain = der.seq();
  return der.seq(
    der.int(300),
    der.enumerated(options.attestationLevel ?? SECURITY_LEVEL.tee),
    der.int(300),
    der.enumerated(options.keyMintLevel ?? SECURITY_LEVEL.tee),
    der.octet(options.challenge),
    der.octet(Buffer.alloc(0)),
    options.rootOfTrustInSoftware ? withRot : plain,
    options.rootOfTrustInSoftware ? plain : withRot,
  );
}

export function androidAttestationChain(options: {
  chain: TestChain;
  deviceKey: TestKey;
  description?: Buffer;
  notAfter?: Date;
}): string[] {
  const leaf = makeCert({
    subject: 'Android Keystore Key',
    issuer: options.chain.intermediate.subject.replace(/^CN=/, ''),
    subjectKey: options.deviceKey,
    issuerKey: options.chain.intermediateKey,
    ...(options.notAfter ? { notAfter: options.notAfter } : {}),
    extensions: options.description
      ? [['1.3.6.1.4.1.11129.2.1.17', options.description]]
      : [],
  });
  return [b64(leaf), b64(options.chain.intermediate), b64(options.chain.root)];
}

// ---------------------------------------------------------------- Apple App Attest
export const AAGUID_DEV = Buffer.from('appattestdevelop', 'ascii');
export const AAGUID_PROD = Buffer.concat([
  Buffer.from('appattest', 'ascii'),
  Buffer.alloc(7),
]);

export function uncompressedPoint(key: TestKey): Buffer {
  const jwk = key.publicKey.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x as string, 'base64url'),
    Buffer.from(jwk.y as string, 'base64url'),
  ]);
}

export function authenticatorData(options: {
  rpIdHash: Buffer;
  counter: number;
  aaguid?: Buffer;
  credentialId?: Buffer;
}): Buffer {
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.counter);
  const head = Buffer.concat([options.rpIdHash, Buffer.from([0x40]), counter]);
  if (!options.aaguid || !options.credentialId) return head;
  const idLength = Buffer.alloc(2);
  idLength.writeUInt16BE(options.credentialId.length);
  // A placeholder COSE key (the verifier reads the key from the certificate).
  const cose = encodeCbor(
    new Map<string | number, Buffer | number>([
      [1, 2],
      [3, -7],
    ]),
  );
  return Buffer.concat([
    head,
    options.aaguid,
    idLength,
    options.credentialId,
    cose,
  ]);
}

export function appAttestObject(options: {
  chain: TestChain;
  credKey: TestKey;
  teamId: string;
  bundleId: string;
  clientDataHash: Buffer;
  aaguid?: Buffer;
  counter?: number;
  /** Tamper: put another value into the nonce extension. */
  nonceOverride?: Buffer;
  credentialIdOverride?: Buffer;
  fmt?: string;
}): { attestation: string; keyId: string } {
  const keyId = createHash('sha256')
    .update(uncompressedPoint(options.credKey))
    .digest();
  const authData = authenticatorData({
    rpIdHash: createHash('sha256')
      .update(`${options.teamId}.${options.bundleId}`)
      .digest(),
    counter: options.counter ?? 0,
    aaguid: options.aaguid ?? AAGUID_DEV,
    credentialId: options.credentialIdOverride ?? keyId,
  });
  const nonce =
    options.nonceOverride ??
    createHash('sha256')
      .update(Buffer.concat([authData, options.clientDataHash]))
      .digest();
  const credCert = makeCert({
    subject: 'App Attest Credential',
    issuer: options.chain.intermediate.subject.replace(/^CN=/, ''),
    subjectKey: options.credKey,
    issuerKey: options.chain.intermediateKey,
    extensions: [
      ['1.2.840.113635.100.8.2', der.seq(der.explicit(1, der.octet(nonce)))],
    ],
  });
  const object = encodeCbor(
    new Map<string | number, Parameters<typeof encodeCbor>[0]>([
      ['fmt', options.fmt ?? 'apple-appattest'],
      [
        'attStmt',
        new Map<string | number, Parameters<typeof encodeCbor>[0]>([
          ['x5c', [credCert.raw, options.chain.intermediate.raw]],
          ['receipt', Buffer.from('receipt')],
        ]),
      ],
      ['authData', authData],
    ]),
  );
  return {
    attestation: object.toString('base64'),
    keyId: keyId.toString('base64'),
  };
}

export function appAssertion(options: {
  credKey: TestKey;
  teamId: string;
  bundleId: string;
  counter: number;
  clientData: Buffer;
}): string {
  const authData = authenticatorData({
    rpIdHash: createHash('sha256')
      .update(`${options.teamId}.${options.bundleId}`)
      .digest(),
    counter: options.counter,
  });
  const clientDataHash = createHash('sha256')
    .update(options.clientData)
    .digest();
  const nonce = createHash('sha256')
    .update(Buffer.concat([authData, clientDataHash]))
    .digest();
  const signature = sign('sha256', nonce, options.credKey.privateKey);
  return encodeCbor(
    new Map<string | number, Buffer>([
      ['signature', signature],
      ['authenticatorData', authData],
    ]),
  ).toString('base64');
}
