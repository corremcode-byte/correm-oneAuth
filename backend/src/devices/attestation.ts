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
}

/**
 * Plug-in point for Play Integrity / App Attest (doc 3.22 / 9.5, Phase 7).
 * Implementations return the verdict; DevicesService applies the policy
 * (`enforce` blocks anything that is not `passed`).
 */
export interface AttestationVerifier {
  verify(input: AttestationInput): Promise<AttestationOutcome>;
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
