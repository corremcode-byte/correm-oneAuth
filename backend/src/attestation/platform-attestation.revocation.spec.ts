import {
  androidAttestationChain,
  keyDescription,
  makeCaChain,
  newKey,
} from '../../test/support/test-pki.js';
import type { AttestationInput } from '../devices/attestation.js';
import type { RevocationCheck } from './attestation-status-list.js';
import { keyAttestationChallenge, playIntegrityRequestHash } from './integrity-messages.js';
import { PlatformAttestationCore } from './platform-attestation.verifier.js';

/** Final phase: the revocation status list on top of the key attestation chain. */
const NONCE = 'registration-nonce-0123456789';
const PKG = 'com.correm.oneauth';
const NOW = new Date('2026-12-10T10:00:00Z');

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);

function setup(check: () => Promise<RevocationCheck>, mode: AttestationInput['mode'] = 'enforce') {
  const chain = makeCaChain();
  const deviceKey = newKey();
  const certs = androidAttestationChain({
    chain,
    deviceKey,
    description: keyDescription({ challenge: keyAttestationChallenge(NONCE) }),
  });
  const checkChain = vi.fn(check);
  const verifier = new PlatformAttestationCore({
    playIntegrity: {
      packageName: PKG,
      decoder: {
        decode: () => resolved({
          requestDetails: {
            requestPackageName: PKG,
            requestHash: playIntegrityRequestHash(NONCE),
            timestampMillis: String(NOW.getTime() - 1000),
          },
          appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: PKG },
          deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
        }),
      },
    },
    googleRoots: [chain.root],
    revocation: { checkChain },
    now: () => NOW,
  });
  const input: AttestationInput = {
    platform: 'android',
    attestation: 'token',
    nonce: NONCE,
    mode,
    keyAttestationChain: certs,
    keyHardwareLevel: 'tee',
    publicKeySpki: deviceKey.spki.toString('base64'),
  };
  return { verifier, input, checkChain, certs };
}

describe('PlatformAttestationCore — Android revocation status list', () => {
  it('not revoked: passed, every certificate of the chain was checked', async () => {
    const { verifier, input, checkChain, certs } = setup(() => resolved({ state: 'ok', stale: false }));
    const report = await verifier.verifyDetailed(input);
    expect(report.outcome).toBe('passed');
    expect(checkChain).toHaveBeenCalledWith(certs);
    expect(report.checks.keyAttestation).toMatchObject({ details: { revocation: 'ok' } });
  });

  it('revoked certificate: failed (any mode)', async () => {
    for (const mode of ['monitor', 'enforce'] as const) {
      const { verifier, input } = setup(() => resolved({ state: 'revoked', serials: ['ab'], stale: false }), mode);
      const report = await verifier.verifyDetailed(input);
      expect(report.outcome).toBe('failed');
      expect(report.reasons).toContain('key_attestation:certificate_revoked');
    }
  });

  it('list unavailable: monitor fails OPEN (audited reason), enforce fails CLOSED', async () => {
    const monitor = setup(() => resolved({ state: 'unavailable' }), 'monitor');
    const m = await monitor.verifier.verifyDetailed(monitor.input);
    expect(m.outcome).toBe('passed');
    expect(m.reasons).toContain('key_attestation:revocation_unchecked');
    const enforce = setup(() => resolved({ state: 'unavailable' }), 'enforce');
    const e = await enforce.verifier.verifyDetailed(enforce.input);
    expect(e.outcome).toBe('failed');
    expect(e.reasons).toContain('key_attestation:revocation_unavailable');
  });

  it('a throwing checker counts as unavailable; a stale list is noted', async () => {
    const throwing = setup(() => Promise.reject(new Error('boom')), 'enforce');
    expect((await throwing.verifier.verifyDetailed(throwing.input)).outcome).toBe('failed');
    const stale = setup(() => resolved({ state: 'ok', stale: true }));
    const s = await stale.verifier.verifyDetailed(stale.input);
    expect(s.outcome).toBe('passed');
    expect(s.reasons).toContain('key_attestation:revocation_list_stale');
  });

  it('a chain that already failed is not looked up (no request for garbage)', async () => {
    const { verifier, input, checkChain } = setup(() => resolved({ state: 'ok', stale: false }));
    const report = await verifier.verifyDetailed({ ...input, nonce: 'other-nonce' });
    expect(report.outcome).toBe('failed');
    expect(checkChain).not.toHaveBeenCalled();
  });
});
