import { registerDeviceSchema } from './devices.schemas.js';

const base = {
  registrationTicket: 'x'.repeat(40),
  publicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(88),
  signature: 'c2lnbmF0dXJlLXNpZ25hdHVyZQ==',
  platform: 'android',
  keyHardwareLevel: 'tee',
};

const cert = Buffer.alloc(300, 1).toString('base64');
const keyId = Buffer.alloc(32, 2).toString('base64');

describe('Phase 7: registerDeviceSchema attestation evidence', () => {
  it('accepts a key attestation chain (1-10 base64 certificates) and an App Attest key id', () => {
    const parsed = registerDeviceSchema.parse({
      ...base,
      attestation: 'play-integrity-token',
      keyAttestationChain: [cert, cert, cert],
      appAttestKeyId: keyId,
    });
    expect(parsed.keyAttestationChain).toHaveLength(3);
    expect(parsed.appAttestKeyId).toBe(keyId);
  });

  it('keeps both fields optional (older apps)', () => {
    const parsed = registerDeviceSchema.parse(base);
    expect(parsed.keyAttestationChain).toBeUndefined();
    expect(parsed.appAttestKeyId).toBeUndefined();
  });

  it.each([
    ['empty chain', { keyAttestationChain: [] }],
    ['11 certificates', { keyAttestationChain: Array<string>(11).fill(cert) }],
    [
      'non-base64 certificate',
      { keyAttestationChain: ['not base64 !!'.repeat(10)] },
    ],
    ['tiny certificate', { keyAttestationChain: ['AAAA'] }],
    [
      'huge certificate',
      { keyAttestationChain: [Buffer.alloc(7_000).toString('base64')] },
    ],
    ['non-base64 key id', { appAttestKeyId: '%'.repeat(44) }],
    ['short key id', { appAttestKeyId: 'AAAA' }],
  ])('rejects %s', (_label, extra) => {
    expect(registerDeviceSchema.safeParse({ ...base, ...extra }).success).toBe(
      false,
    );
  });
});
