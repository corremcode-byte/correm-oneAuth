import type { X509Certificate } from 'node:crypto';
import {
  pemsToCertificates,
  parseCertificates,
  verifyChain,
} from './cert-chain.js';
import {
  children,
  DerError,
  expectUniversal,
  findExtension,
  readBoolean,
  readSmallInt,
  readTlv,
  type Tlv,
  UNIVERSAL,
} from './der.js';
import { GOOGLE_ATTESTATION_ROOTS_PEM } from './trust-roots.js';

/**
 * Android Keystore key attestation (Phase 7, doc 9.5 / [R65]).
 * Source of the schema (verified 2026-12-09):
 * https://source.android.com/docs/security/features/keystore/attestation
 * - extension OID 1.3.6.1.4.1.11129.2.1.17 on the leaf certificate
 * - KeyDescription ::= SEQUENCE { attestationVersion INTEGER,
 *   attestationSecurityLevel SecurityLevel, keyMintVersion INTEGER,
 *   keyMintSecurityLevel SecurityLevel, attestationChallenge OCTET_STRING,
 *   uniqueId OCTET_STRING, softwareEnforced AuthorizationList,
 *   hardwareEnforced AuthorizationList }
 * - SecurityLevel: Software(0), TrustedEnvironment(1), StrongBox(2)
 * - rootOfTrust [704] EXPLICIT RootOfTrust { verifiedBootKey, deviceLocked,
 *   verifiedBootState, verifiedBootHash }; VerifiedBootState: Verified(0),
 *   SelfSigned(1), Unverified(2), Failed(3)
 */
export const KEY_ATTESTATION_OID = '1.3.6.1.4.1.11129.2.1.17';

export const SECURITY_LEVELS = ['software', 'tee', 'strongbox'] as const;
export type AttestedSecurityLevel = (typeof SECURITY_LEVELS)[number];
export const VERIFIED_BOOT_STATES = [
  'verified',
  'self_signed',
  'unverified',
  'failed',
] as const;
export type VerifiedBootState = (typeof VERIFIED_BOOT_STATES)[number];

export interface KeyDescription {
  attestationVersion: number;
  attestationSecurityLevel: AttestedSecurityLevel;
  keyMintVersion: number;
  keyMintSecurityLevel: AttestedSecurityLevel;
  attestationChallenge: Buffer;
  rootOfTrust: {
    deviceLocked: boolean;
    verifiedBootState: VerifiedBootState;
  } | null;
}

function level(tlv: Tlv | undefined): AttestedSecurityLevel {
  const value = readSmallInt(
    expectUniversal(tlv, UNIVERSAL.ENUMERATED, 'SecurityLevel'),
  );
  const name = SECURITY_LEVELS[value];
  if (!name) throw new DerError('unknown security level');
  return name;
}

function findRootOfTrust(list: Tlv | undefined): KeyDescription['rootOfTrust'] {
  if (!list) return null;
  for (const entry of children(
    expectUniversal(list, UNIVERSAL.SEQUENCE, 'AuthorizationList'),
  )) {
    if (entry.cls !== 2 || entry.number !== 704) continue;
    const rot = expectUniversal(
      children(entry)[0],
      UNIVERSAL.SEQUENCE,
      'RootOfTrust',
    );
    const fields = children(rot);
    const state = readSmallInt(
      expectUniversal(fields[2], UNIVERSAL.ENUMERATED, 'VerifiedBootState'),
    );
    return {
      deviceLocked: readBoolean(fields[1] as Tlv),
      verifiedBootState: VERIFIED_BOOT_STATES[state] ?? 'failed',
    };
  }
  return null;
}

export function parseKeyDescription(extensionValue: Buffer): KeyDescription {
  const fields = children(
    expectUniversal(
      readTlv(extensionValue),
      UNIVERSAL.SEQUENCE,
      'KeyDescription',
    ),
  );
  if (fields.length < 8) throw new DerError('KeyDescription too short');
  return {
    attestationVersion: readSmallInt(
      expectUniversal(fields[0], UNIVERSAL.INTEGER, 'attestationVersion'),
    ),
    attestationSecurityLevel: level(fields[1]),
    keyMintVersion: readSmallInt(
      expectUniversal(fields[2], UNIVERSAL.INTEGER, 'keyMintVersion'),
    ),
    keyMintSecurityLevel: level(fields[3]),
    attestationChallenge: Buffer.from(
      expectUniversal(fields[4], UNIVERSAL.OCTET_STRING, 'attestationChallenge')
        .value,
    ),
    // Prefer the hardware-enforced root of trust; fall back to software.
    rootOfTrust: findRootOfTrust(fields[7]) ?? findRootOfTrust(fields[6]),
  };
}

export interface KeyAttestationInput {
  /** base64 DER certificates, leaf first. */
  chain: string[];
  /** Expected attestationChallenge bytes (UTF-8 of the registration nonce). */
  challenge: Buffer;
  /** What the app claimed at registration. */
  claimedLevel: 'strongbox' | 'tee' | 'software' | 'secure_enclave';
  /** The registered device public key (SPKI DER, base64). */
  publicKeySpki: string;
  now?: Date;
  /** Tests: other trust anchors. */
  roots?: X509Certificate[];
}

export interface KeyAttestationResult {
  ok: boolean;
  reasons: string[];
  securityLevel?: AttestedSecurityLevel;
  keyMintSecurityLevel?: AttestedSecurityLevel;
  verifiedBootState?: VerifiedBootState;
  deviceLocked?: boolean;
}

let googleRoots: X509Certificate[] | null = null;
export function googleAttestationRoots(): X509Certificate[] {
  googleRoots ??= pemsToCertificates(GOOGLE_ATTESTATION_ROOTS_PEM);
  return googleRoots;
}

/**
 * Verifies the chain against the pinned Google roots and the key description
 * against the registration. Never throws: problems come back as reasons.
 * (The attestation status list / CRL is not checked yet: see SECURITY-REVIEW.)
 */
export function verifyAndroidKeyAttestation(
  input: KeyAttestationInput,
): KeyAttestationResult {
  const reasons: string[] = [];
  let certs: X509Certificate[];
  try {
    certs = parseCertificates(input.chain);
  } catch {
    return { ok: false, reasons: ['chain_unparseable'] };
  }
  const chain = verifyChain(
    certs,
    input.roots ?? googleAttestationRoots(),
    input.now,
  );
  if (!chain.ok) reasons.push(chain.reason ?? 'chain_invalid');

  const leaf = certs[0] as X509Certificate;
  let description: KeyDescription;
  try {
    const ext = findExtension(leaf.raw, KEY_ATTESTATION_OID);
    if (!ext) return { ok: false, reasons: [...reasons, 'no_key_description'] };
    description = parseKeyDescription(ext);
  } catch {
    return { ok: false, reasons: [...reasons, 'key_description_unparseable'] };
  }

  if (!description.attestationChallenge.equals(input.challenge))
    reasons.push('challenge_mismatch');
  const leafSpki = leaf.publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  if (
    leafSpki !== Buffer.from(input.publicKeySpki, 'base64').toString('base64')
  )
    reasons.push('public_key_mismatch');

  const expected =
    input.claimedLevel === 'strongbox'
      ? 'strongbox'
      : input.claimedLevel === 'tee'
        ? 'tee'
        : null;
  if (expected === null) {
    reasons.push('claimed_level_not_hardware');
  } else if (
    description.attestationSecurityLevel !== expected ||
    description.keyMintSecurityLevel !== expected
  ) {
    reasons.push('security_level_mismatch');
  }
  if (
    description.rootOfTrust &&
    description.rootOfTrust.verifiedBootState === 'failed'
  ) {
    reasons.push('verified_boot_failed');
  }

  return {
    ok: reasons.length === 0,
    reasons,
    securityLevel: description.attestationSecurityLevel,
    keyMintSecurityLevel: description.keyMintSecurityLevel,
    ...(description.rootOfTrust
      ? {
          verifiedBootState: description.rootOfTrust.verifiedBootState,
          deviceLocked: description.rootOfTrust.deviceLocked,
        }
      : {}),
  };
}
