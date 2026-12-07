import {
  type AttestationInput,
  StubAttestationVerifier,
} from './attestation.js';

function input(
  mode: AttestationInput['mode'],
  attestation?: string,
): AttestationInput {
  return { platform: 'android', attestation, nonce: 'n', mode };
}

describe('StubAttestationVerifier', () => {
  const verifier = new StubAttestationVerifier();

  it('returns not_checked when attestation is off', async () => {
    await expect(verifier.verify(input('off', 'token'))).resolves.toBe(
      'not_checked',
    );
  });

  it('returns unverified in monitor mode (never "passed")', async () => {
    await expect(verifier.verify(input('monitor', 'token'))).resolves.toBe(
      'unverified',
    );
    await expect(verifier.verify(input('monitor'))).resolves.toBe('unverified');
  });

  it('returns unverified in enforce mode, so the caller fails closed', async () => {
    await expect(
      verifier.verify({ ...input('enforce', 'token'), platform: 'ios' }),
    ).resolves.toBe('unverified');
  });
});
