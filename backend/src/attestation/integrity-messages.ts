import { createHash } from 'node:crypto';

/**
 * Integrity bindings shared with the mobile app (Phase 7). The registration
 * `nonce` (from /auth/verify-otp or the approved challenge status) binds every
 * attestation to one registration:
 *
 * - Android key attestation:  attestationChallenge = UTF-8 bytes of `nonce`
 *   (the app passes base64(utf8(nonce)) to the native module).
 * - Play Integrity (Standard request): requestHash =
 *     lowercase hex( SHA-256( "ONEAUTH-INTEGRITY-V1\n" + nonce ) )
 * - Apple App Attest: challenge = `nonce`; the app calls
 *     attestKeyAsync(keyId, nonce) and the server checks
 *     clientDataHash = SHA-256( UTF-8 bytes of nonce ).
 *
 * Mobile mirrors these in src/security/integrityMessages.ts; the vectors in
 * integrity-messages.spec.ts must match the mobile test vectors.
 */
export const PLAY_INTEGRITY_PREFIX = 'ONEAUTH-INTEGRITY-V1\n';

export function keyAttestationChallenge(nonce: string): Buffer {
  return Buffer.from(nonce, 'utf8');
}

export function playIntegrityRequestHash(nonce: string): string {
  return createHash('sha256')
    .update(PLAY_INTEGRITY_PREFIX + nonce, 'utf8')
    .digest('hex');
}

export function appAttestClientDataHash(nonce: string): Buffer {
  return createHash('sha256').update(nonce, 'utf8').digest();
}
