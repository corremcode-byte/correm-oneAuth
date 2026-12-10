import { X509Certificate } from 'node:crypto';
import {
  androidAttestationChain,
  b64,
  keyDescription,
  makeCaChain,
  makeCert,
  newKey,
  SECURITY_LEVEL,
} from '../../test/support/test-pki.js';
import {
  googleAttestationRoots,
  parseKeyDescription,
  verifyAndroidKeyAttestation,
} from './android-key-attestation.js';
import { verifyChain } from './cert-chain.js';
import { keyAttestationChallenge } from './integrity-messages.js';
import {
  APPLE_APP_ATTEST_ROOTS_PEM,
  GOOGLE_ATTESTATION_ROOTS_PEM,
} from './trust-roots.js';

const NONCE = 'registration-nonce-0123456789';

function setup(overrides: Parameters<typeof keyDescription>[0] | null = null) {
  const chain = makeCaChain();
  const deviceKey = newKey();
  const description =
    overrides === null
      ? keyDescription({ challenge: keyAttestationChallenge(NONCE) })
      : keyDescription(overrides);
  return {
    chain,
    deviceKey,
    certs: androidAttestationChain({ chain, deviceKey, description }),
  };
}

function verify(
  s: ReturnType<typeof setup>,
  extra: Partial<Parameters<typeof verifyAndroidKeyAttestation>[0]> = {},
) {
  return verifyAndroidKeyAttestation({
    chain: s.certs,
    challenge: keyAttestationChallenge(NONCE),
    claimedLevel: 'tee',
    publicKeySpki: s.deviceKey.spki.toString('base64'),
    roots: [s.chain.root],
    ...extra,
  });
}

describe('pinned trust roots', () => {
  it('every pinned Google and Apple root parses and is a self-signed CA', () => {
    for (const pem of [
      ...GOOGLE_ATTESTATION_ROOTS_PEM,
      ...APPLE_APP_ATTEST_ROOTS_PEM,
    ]) {
      const cert = new X509Certificate(pem);
      expect(cert.ca).toBe(true);
      expect(cert.verify(cert.publicKey)).toBe(true);
    }
    expect(googleAttestationRoots()).toHaveLength(
      GOOGLE_ATTESTATION_ROOTS_PEM.length,
    );
  });
});

describe('verifyChain', () => {
  it('accepts leaf -> intermediate -> root and leaf -> intermediate (root pinned)', () => {
    const s = setup();
    const certs = s.certs.map(
      (c) => new X509Certificate(Buffer.from(c, 'base64')),
    );
    expect(verifyChain(certs, [s.chain.root]).ok).toBe(true);
    expect(verifyChain(certs.slice(0, 2), [s.chain.root]).ok).toBe(true);
  });

  it('rejects an unknown root, a broken link, a non-CA issuer and expiry', () => {
    const s = setup();
    const certs = s.certs.map(
      (c) => new X509Certificate(Buffer.from(c, 'base64')),
    );
    expect(verifyChain(certs, [makeCaChain('Other').root]).reason).toBe(
      'untrusted_root',
    );
    expect(verifyChain([certs[0]!, certs[2]!], [s.chain.root]).reason).toBe(
      'certificate_0_bad_signature',
    );
    expect(verifyChain([certs[0]!, certs[0]!], [s.chain.root]).reason).toBe(
      'certificate_1_not_a_ca',
    );
    expect(
      verifyChain(
        certs,
        [s.chain.root],
        new Date(Date.now() + 2 * 365 * 86_400_000),
      ).reason,
    ).toMatch(/expired_or_not_yet_valid/);
    expect(verifyChain([], [s.chain.root]).reason).toBe('empty_chain');
    expect(
      verifyChain(Array<X509Certificate>(11).fill(certs[0]!), [s.chain.root])
        .reason,
    ).toBe('chain_too_long');
  });
});

describe('parseKeyDescription', () => {
  it('reads levels, challenge and the hardware root of trust', () => {
    const parsed = parseKeyDescription(
      keyDescription({
        challenge: Buffer.from('abc'),
        attestationLevel: SECURITY_LEVEL.strongbox,
        keyMintLevel: SECURITY_LEVEL.strongbox,
        verifiedBootState: 2,
        deviceLocked: false,
      }),
    );
    expect(parsed).toMatchObject({
      attestationVersion: 300,
      attestationSecurityLevel: 'strongbox',
      keyMintSecurityLevel: 'strongbox',
      rootOfTrust: { verifiedBootState: 'unverified', deviceLocked: false },
    });
    expect(parsed.attestationChallenge.toString()).toBe('abc');
  });

  it('falls back to the software-enforced root of trust, or none', () => {
    expect(
      parseKeyDescription(
        keyDescription({
          challenge: Buffer.from('x'),
          rootOfTrustInSoftware: true,
        }),
      ).rootOfTrust,
    ).toEqual({ verifiedBootState: 'verified', deviceLocked: true });
    expect(
      parseKeyDescription(
        keyDescription({ challenge: Buffer.from('x'), omitRootOfTrust: true }),
      ).rootOfTrust,
    ).toBeNull();
  });
});

describe('verifyAndroidKeyAttestation', () => {
  it('passes a genuine TEE key bound to the nonce and the registered key', () => {
    const result = verify(setup());
    expect(result).toMatchObject({
      ok: true,
      reasons: [],
      securityLevel: 'tee',
      verifiedBootState: 'verified',
      deviceLocked: true,
    });
  });

  it('passes StrongBox only when StrongBox was claimed', () => {
    const s = setup({
      challenge: keyAttestationChallenge(NONCE),
      attestationLevel: SECURITY_LEVEL.strongbox,
      keyMintLevel: SECURITY_LEVEL.strongbox,
    });
    expect(verify(s, { claimedLevel: 'strongbox' }).ok).toBe(true);
    expect(verify(s, { claimedLevel: 'tee' }).reasons).toContain(
      'security_level_mismatch',
    );
  });

  it('fails a software key claimed as TEE, and a software claim', () => {
    const s = setup({
      challenge: keyAttestationChallenge(NONCE),
      attestationLevel: SECURITY_LEVEL.software,
      keyMintLevel: SECURITY_LEVEL.software,
    });
    expect(verify(s).reasons).toContain('security_level_mismatch');
    expect(verify(s, { claimedLevel: 'software' }).reasons).toContain(
      'claimed_level_not_hardware',
    );
  });

  it('fails a replayed challenge, another key and a failed boot', () => {
    expect(
      verify(setup(), { challenge: Buffer.from('other-nonce') }).reasons,
    ).toEqual(['challenge_mismatch']);
    expect(
      verify(setup(), { publicKeySpki: newKey().spki.toString('base64') })
        .reasons,
    ).toEqual(['public_key_mismatch']);
    const failedBoot = setup({
      challenge: keyAttestationChallenge(NONCE),
      verifiedBootState: 3,
    });
    expect(verify(failedBoot).reasons).toEqual(['verified_boot_failed']);
  });

  it('fails a chain that is not anchored in the pinned roots (default: real Google roots)', () => {
    const s = setup();
    expect(
      verifyAndroidKeyAttestation({
        chain: s.certs,
        challenge: keyAttestationChallenge(NONCE),
        claimedLevel: 'tee',
        publicKeySpki: s.deviceKey.spki.toString('base64'),
      }).reasons,
    ).toEqual(['untrusted_root']);
  });

  it('reports missing / unparseable evidence without throwing', () => {
    const chain = makeCaChain();
    const deviceKey = newKey();
    const noExtension = androidAttestationChain({ chain, deviceKey });
    expect(
      verifyAndroidKeyAttestation({
        chain: noExtension,
        challenge: Buffer.from('x'),
        claimedLevel: 'tee',
        publicKeySpki: deviceKey.spki.toString('base64'),
        roots: [chain.root],
      }).reasons,
    ).toEqual(['no_key_description']);
    expect(
      verifyAndroidKeyAttestation({
        chain: ['bm90LWEtY2VydA=='],
        challenge: Buffer.from('x'),
        claimedLevel: 'tee',
        publicKeySpki: deviceKey.spki.toString('base64'),
      }).reasons,
    ).toEqual(['chain_unparseable']);
    const garbage = makeCert({
      subject: 'leaf',
      issuer: 'Test Intermediate',
      subjectKey: deviceKey,
      issuerKey: chain.intermediateKey,
      extensions: [
        ['1.3.6.1.4.1.11129.2.1.17', Buffer.from([0x30, 0x01, 0x02])],
      ],
    });
    expect(
      verifyAndroidKeyAttestation({
        chain: [b64(garbage), b64(chain.intermediate)],
        challenge: Buffer.from('x'),
        claimedLevel: 'tee',
        publicKeySpki: deviceKey.spki.toString('base64'),
        roots: [chain.root],
      }).reasons,
    ).toEqual(['key_description_unparseable']);
  });
});
