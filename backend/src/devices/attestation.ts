import { Injectable } from '@nestjs/common';

export type AttestationMode = 'off' | 'monitor' | 'enforce';
export type AttestationOutcome =
  'not_checked' | 'passed' | 'failed' | 'unverified';

export interface AttestationInput {
  platform: 'android' | 'ios';
  /** Play Integrity token / App Attest object, opaque here. */
  attestation: string | undefined;
  /** Server nonce the attestation must be bound to. */
  nonce: string;
  mode: AttestationMode;
  /** Phase 7 (Android): key attestation certificates, base64 DER, leaf first. */
  keyAttestationChain?: string[];
  /** Phase 7 (iOS): App Attest key identifier, base64. */
  appAttestKeyId?: string;
  /** Phase 7: what the app claimed about its signing key. */
  keyHardwareLevel?: 'secure_enclave' | 'strongbox' | 'tee' | 'software';
  /** Phase 7: the registered device public key (SPKI DER, base64). */
  publicKeySpki?: string;
}

/** Phase 7: detailed result (reasons are short machine codes, never secrets). */
export interface AttestationReport {
  outcome: AttestationOutcome;
  reasons: string[];
  /** Per-check results for the audit trail. */
  checks: Record<string, unknown>;
  /** iOS: attested App Attest public key (SPKI base64) to verify assertions later. */
  appAttestPublicKey?: string;
}

/**
 * Plug-in point for Play Integrity / App Attest (doc 3.22 / 9.5, Phase 7).
 * Implementations return the verdict; DevicesService applies the policy
 * (`enforce` blocks anything that is not `passed`).
 */
export interface AttestationVerifier {
  verify(input: AttestationInput): Promise<AttestationOutcome>;
  /** Phase 7: optional detailed variant (used when present). */
  verifyDetailed?(input: AttestationInput): Promise<AttestationReport>;
}

export const ATTESTATION_VERIFIER = Symbol('ATTESTATION_VERIFIER');

/**
 * Phase 1 stub: no real verification yet.
 * - off      -> not_checked
 * - monitor  -> unverified (registration allowed, audited)
 * - enforce  -> unverified, which DevicesService rejects (fail closed)
 */
@Injectable()
export class StubAttestationVerifier implements AttestationVerifier {
  verify(input: AttestationInput): Promise<AttestationOutcome> {
    return Promise.resolve(input.mode === 'off' ? 'not_checked' : 'unverified');
  }
}
