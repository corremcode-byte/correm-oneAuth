import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { utf8ToBase64 } from '../api/signing';

/**
 * Integrity bindings shared with the backend (Phase 7; mirror of
 * backend/src/attestation/integrity-messages.ts — the test vectors in
 * test/security/integrity.test.ts must match the backend spec).
 * Every attestation is bound to the registration `nonce`:
 *
 * - Android key attestation: attestationChallenge = UTF-8 bytes of nonce
 *   (the native module takes it as base64).
 * - Play Integrity (Standard request): requestHash =
 *   lowercase hex(SHA-256("ONEAUTH-INTEGRITY-V1\n" + nonce)).
 * - Apple App Attest: challenge = nonce (the library hashes it into
 *   clientDataHash = SHA-256(UTF-8 nonce)).
 */
export const PLAY_INTEGRITY_PREFIX = 'ONEAUTH-INTEGRITY-V1\n';

export function keyAttestationChallengeBase64(nonce: string): string {
  return utf8ToBase64(nonce);
}

export function playIntegrityRequestHash(nonce: string): string {
  return bytesToHex(sha256(utf8ToBytes(PLAY_INTEGRITY_PREFIX + nonce)));
}

export function appAttestChallenge(nonce: string): string {
  return nonce;
}
