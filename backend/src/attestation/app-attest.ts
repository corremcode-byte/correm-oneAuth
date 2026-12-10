import {
  createHash,
  createPublicKey,
  verify as verifySignature,
  type X509Certificate,
} from 'node:crypto';
import { type CborValue, decodeCbor } from './cbor.js';
import {
  parseCertificates,
  pemsToCertificates,
  verifyChain,
} from './cert-chain.js';
import {
  children,
  DerError,
  findExtension,
  readTlv,
  type Tlv,
  UNIVERSAL,
} from './der.js';
import { APPLE_APP_ATTEST_ROOTS_PEM } from './trust-roots.js';

/**
 * Apple App Attest server-side validation (Phase 7, doc 9.5 / [R66]).
 * Steps verified 2026-12-09 against "Validating apps that connect to your
 * server" (developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server):
 *  1. x5c chain (credCert first) validates to the Apple App Attestation Root CA
 *  2. clientDataHash = SHA256(challenge), appended to authData
 *  3. nonce = SHA256(authData || clientDataHash)
 *  4. credCert extension 1.2.840.113635.100.8.2 holds a single OCTET STRING == nonce
 *  5. SHA256(credCert public key as X9.62 uncompressed point) == keyId
 *  6. rpIdHash == SHA256(App ID = "<TEAM_ID>.<BUNDLE_ID>")
 *  7. counter == 0
 *  8. aaguid == "appattestdevelop" (development) or "appattest" + 7 x 0x00 (production)
 *  9. credentialId == keyId
 * authenticatorData layout: rpIdHash(32) flags(1) signCount(4, BE)
 * [attested credential data: aaguid(16) credIdLen(2, BE) credId(credIdLen) COSE key...]
 */
export const APP_ATTEST_NONCE_OID = '1.2.840.113635.100.8.2';
export const AAGUID_DEVELOPMENT = Buffer.from('appattestdevelop', 'ascii');
export const AAGUID_PRODUCTION = Buffer.concat([
  Buffer.from('appattest', 'ascii'),
  Buffer.alloc(7),
]);

export type AppAttestEnv = 'development' | 'production';

export interface AuthenticatorData {
  rpIdHash: Buffer;
  flags: number;
  counter: number;
  aaguid?: Buffer;
  credentialId?: Buffer;
}

export function parseAuthenticatorData(data: Buffer): AuthenticatorData {
  if (data.length < 37) throw new DerError('authenticator data too short');
  const out: AuthenticatorData = {
    rpIdHash: data.subarray(0, 32),
    flags: data[32] as number,
    counter: data.readUInt32BE(33),
  };
  if (data.length >= 55) {
    out.aaguid = data.subarray(37, 53);
    const idLength = data.readUInt16BE(53);
    if (55 + idLength > data.length)
      throw new DerError('credential id exceeds authenticator data');
    out.credentialId = data.subarray(55, 55 + idLength);
  }
  return out;
}

export function appIdHash(teamId: string, bundleId: string): Buffer {
  return createHash('sha256').update(`${teamId}.${bundleId}`, 'utf8').digest();
}

/** X9.62 uncompressed point (0x04 || X || Y) of an EC P-256 key. */
function uncompressedPoint(cert: X509Certificate): Buffer {
  const jwk = cert.publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y)
    throw new DerError('credential key is not P-256');
  return Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
}

/** First 32-byte OCTET STRING anywhere inside the nonce extension. */
function findNonce(tlv: Tlv): Buffer | null {
  if (
    tlv.cls === 0 &&
    tlv.number === UNIVERSAL.OCTET_STRING &&
    !tlv.constructed
  )
    return tlv.value;
  if (!tlv.constructed) return null;
  for (const child of children(tlv)) {
    const found = findNonce(child);
    if (found) return found;
  }
  return null;
}

function mapGet(value: CborValue, key: string): CborValue | undefined {
  return value instanceof Map ? value.get(key) : undefined;
}

export interface AppAttestInput {
  /** base64 CBOR attestation object from DCAppAttestService.attestKey. */
  attestation: string;
  /** base64 key identifier returned by generateKey. */
  keyId: string;
  /** clientDataHash the app passed to attestKey (SHA256(utf8(nonce))). */
  clientDataHash: Buffer;
  teamId: string;
  bundleId: string;
  env: AppAttestEnv;
  now?: Date;
  /** Tests: other trust anchors. */
  roots?: X509Certificate[];
}

export interface AppAttestResult {
  ok: boolean;
  reasons: string[];
  /** SPKI DER base64 of the attested key: store it to verify later assertions. */
  publicKeySpki?: string;
  /** Receipt for the (optional) fraud-metric exchange with Apple. */
  receipt?: Buffer;
}

let appleRoots: X509Certificate[] | null = null;
export function appleAppAttestRoots(): X509Certificate[] {
  appleRoots ??= pemsToCertificates(APPLE_APP_ATTEST_ROOTS_PEM);
  return appleRoots;
}

/** Never throws: problems come back as reasons. */
export function verifyAppAttestation(input: AppAttestInput): AppAttestResult {
  let fmt: CborValue | undefined;
  let attStmt: CborValue | undefined;
  let authDataRaw: CborValue | undefined;
  try {
    const decoded = decodeCbor(Buffer.from(input.attestation, 'base64'));
    fmt = mapGet(decoded, 'fmt');
    attStmt = mapGet(decoded, 'attStmt');
    authDataRaw = mapGet(decoded, 'authData');
  } catch {
    return { ok: false, reasons: ['attestation_unparseable'] };
  }
  if (fmt !== 'apple-appattest')
    return { ok: false, reasons: ['unexpected_format'] };
  const x5c = mapGet(attStmt ?? null, 'x5c');
  const receipt = mapGet(attStmt ?? null, 'receipt');
  if (
    !Array.isArray(x5c) ||
    x5c.length === 0 ||
    !x5c.every((c) => Buffer.isBuffer(c)) ||
    !Buffer.isBuffer(authDataRaw)
  ) {
    return { ok: false, reasons: ['attestation_incomplete'] };
  }

  const reasons: string[] = [];
  let certs: X509Certificate[];
  try {
    certs = parseCertificates(x5c);
  } catch {
    return { ok: false, reasons: ['chain_unparseable'] };
  }
  // 1. certificate chain
  const chain = verifyChain(
    certs,
    input.roots ?? appleAppAttestRoots(),
    input.now,
  );
  if (!chain.ok) reasons.push(chain.reason ?? 'chain_invalid');
  const credCert = certs[0] as X509Certificate;

  // 2-4. nonce binding
  const nonce = createHash('sha256')
    .update(Buffer.concat([authDataRaw, input.clientDataHash]))
    .digest();
  try {
    const ext = findExtension(credCert.raw, APP_ATTEST_NONCE_OID);
    const certNonce = ext ? findNonce(readTlv(ext)) : null;
    if (!certNonce || !certNonce.equals(nonce)) reasons.push('nonce_mismatch');
  } catch {
    reasons.push('nonce_unparseable');
  }

  // 5. keyId == SHA256(public key)
  const keyId = Buffer.from(input.keyId, 'base64');
  let publicKeySpki: string | undefined;
  try {
    const point = uncompressedPoint(credCert);
    if (!createHash('sha256').update(point).digest().equals(keyId))
      reasons.push('key_id_mismatch');
    publicKeySpki = credCert.publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
  } catch {
    reasons.push('credential_key_invalid');
  }

  // 6-9. authenticator data
  let auth: AuthenticatorData;
  try {
    auth = parseAuthenticatorData(authDataRaw);
  } catch {
    return { ok: false, reasons: [...reasons, 'authenticator_data_invalid'] };
  }
  if (!auth.rpIdHash.equals(appIdHash(input.teamId, input.bundleId)))
    reasons.push('app_id_mismatch');
  if (auth.counter !== 0) reasons.push('counter_not_zero');
  const expectedAaguid =
    input.env === 'production' ? AAGUID_PRODUCTION : AAGUID_DEVELOPMENT;
  if (!auth.aaguid?.equals(expectedAaguid)) reasons.push('aaguid_mismatch');
  if (!auth.credentialId?.equals(keyId)) reasons.push('credential_id_mismatch');

  return {
    ok: reasons.length === 0,
    reasons,
    ...(publicKeySpki ? { publicKeySpki } : {}),
    ...(Buffer.isBuffer(receipt) ? { receipt } : {}),
  };
}

export interface AppAssertionInput {
  /** base64 CBOR { signature, authenticatorData } from generateAssertion. */
  assertion: string;
  /** The exact client data the app hashed (e.g. the request body / challenge). */
  clientData: Buffer;
  /** Stored at attestation time. */
  publicKeySpki: string;
  /** Stored counter: the new one must be strictly greater. */
  previousCounter: number;
  teamId: string;
  bundleId: string;
}

export interface AppAssertionResult {
  ok: boolean;
  reasons: string[];
  counter?: number;
}

/**
 * App Attest assertion (same Apple page, "Verify the assertion"):
 * nonce = SHA256(authenticatorData || SHA256(clientData)); ECDSA-SHA256
 * signature over nonce with the stored key; rpIdHash == App ID hash;
 * counter > stored counter (store the new value on success).
 */
export function verifyAppAssertion(
  input: AppAssertionInput,
): AppAssertionResult {
  let signature: CborValue | undefined;
  let authData: CborValue | undefined;
  try {
    const decoded = decodeCbor(Buffer.from(input.assertion, 'base64'));
    signature = mapGet(decoded, 'signature');
    authData = mapGet(decoded, 'authenticatorData');
  } catch {
    return { ok: false, reasons: ['assertion_unparseable'] };
  }
  if (!Buffer.isBuffer(signature) || !Buffer.isBuffer(authData))
    return { ok: false, reasons: ['assertion_incomplete'] };
  const reasons: string[] = [];
  const clientDataHash = createHash('sha256').update(input.clientData).digest();
  const nonce = createHash('sha256')
    .update(Buffer.concat([authData, clientDataHash]))
    .digest();
  try {
    const key = createPublicKey({
      key: Buffer.from(input.publicKeySpki, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (!verifySignature('sha256', nonce, key, signature))
      reasons.push('bad_signature');
  } catch {
    reasons.push('bad_signature');
  }
  let auth: AuthenticatorData;
  try {
    auth = parseAuthenticatorData(authData);
  } catch {
    return { ok: false, reasons: [...reasons, 'authenticator_data_invalid'] };
  }
  if (!auth.rpIdHash.equals(appIdHash(input.teamId, input.bundleId)))
    reasons.push('app_id_mismatch');
  if (auth.counter <= input.previousCounter)
    reasons.push('counter_not_increasing');
  return { ok: reasons.length === 0, reasons, counter: auth.counter };
}
