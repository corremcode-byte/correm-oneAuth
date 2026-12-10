import { createHash } from 'node:crypto';
import {
  AAGUID_PROD,
  appAssertion,
  appAttestObject,
  makeCaChain,
  newKey,
} from '../../test/support/test-pki.js';
import { encodeCbor } from './cbor.js';
import {
  parseAuthenticatorData,
  verifyAppAssertion,
  verifyAppAttestation,
} from './app-attest.js';
import { appAttestClientDataHash } from './integrity-messages.js';

const TEAM = 'ABCDE12345';
const BUNDLE = 'com.correm.oneauth';
const NONCE = 'registration-nonce-0123456789';

function attest(
  overrides: Partial<Parameters<typeof appAttestObject>[0]> = {},
) {
  const chain = makeCaChain('Apple Test');
  const credKey = newKey();
  const object = appAttestObject({
    chain,
    credKey,
    teamId: TEAM,
    bundleId: BUNDLE,
    clientDataHash: appAttestClientDataHash(NONCE),
    ...overrides,
  });
  return { chain, credKey, ...object };
}

function verify(
  s: ReturnType<typeof attest>,
  extra: Partial<Parameters<typeof verifyAppAttestation>[0]> = {},
) {
  return verifyAppAttestation({
    attestation: s.attestation,
    keyId: s.keyId,
    clientDataHash: appAttestClientDataHash(NONCE),
    teamId: TEAM,
    bundleId: BUNDLE,
    env: 'development',
    roots: [s.chain.root],
    ...extra,
  });
}

describe('verifyAppAttestation (synthetic Apple-style chain)', () => {
  it('passes a valid attestation and returns the credential public key + receipt', () => {
    const s = attest();
    const result = verify(s);
    expect(result.reasons).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.publicKeySpki).toBe(s.credKey.spki.toString('base64'));
    expect(result.receipt?.toString()).toBe('receipt');
  });

  it('checks the production aaguid when APP_ATTEST_ENV=production', () => {
    expect(verify(attest(), { env: 'production' }).reasons).toEqual([
      'aaguid_mismatch',
    ]);
    expect(
      verify(attest({ aaguid: AAGUID_PROD }), { env: 'production' }).ok,
    ).toBe(true);
  });

  it('fails another challenge (nonce binding), another App ID and a non-zero counter', () => {
    expect(
      verify(attest(), { clientDataHash: appAttestClientDataHash('other') })
        .reasons,
    ).toEqual(['nonce_mismatch']);
    expect(verify(attest(), { bundleId: 'com.evil.app' }).reasons).toEqual([
      'app_id_mismatch',
    ]);
    expect(verify(attest({ counter: 1 })).reasons).toEqual([
      'counter_not_zero',
    ]);
    expect(verify(attest({ nonceOverride: Buffer.alloc(32) })).reasons).toEqual(
      ['nonce_mismatch'],
    );
  });

  it('fails a key id that does not match the credential key / credential id', () => {
    const other = createHash('sha256').update('x').digest().toString('base64');
    expect(verify(attest(), { keyId: other }).reasons).toEqual([
      'key_id_mismatch',
      'credential_id_mismatch',
    ]);
    expect(
      verify(attest({ credentialIdOverride: Buffer.alloc(32, 1) })).reasons,
    ).toEqual(['credential_id_mismatch']);
  });

  it('fails an untrusted chain (default: real Apple root) and a wrong format', () => {
    const s = attest();
    expect(
      verifyAppAttestation({
        attestation: s.attestation,
        keyId: s.keyId,
        clientDataHash: appAttestClientDataHash(NONCE),
        teamId: TEAM,
        bundleId: BUNDLE,
        env: 'development',
      }).reasons,
    ).toEqual(['untrusted_root']);
    expect(verify(attest({ fmt: 'packed' })).reasons).toEqual([
      'unexpected_format',
    ]);
  });

  it('reports garbage and incomplete objects without throwing', () => {
    const s = attest();
    expect(verify(s, { attestation: 'bm90LWNib3I=' }).reasons).toEqual([
      'attestation_unparseable',
    ]);
    const incomplete = encodeCbor(
      new Map([['fmt', 'apple-appattest']]),
    ).toString('base64');
    expect(verify(s, { attestation: incomplete }).reasons).toEqual([
      'attestation_incomplete',
    ]);
  });
});

describe('verifyAppAssertion', () => {
  const clientData = Buffer.from('{"challenge":"abc"}');

  it('passes a signed assertion with a higher counter and returns it', () => {
    const credKey = newKey();
    const assertion = appAssertion({
      credKey,
      teamId: TEAM,
      bundleId: BUNDLE,
      counter: 5,
      clientData,
    });
    expect(
      verifyAppAssertion({
        assertion,
        clientData,
        publicKeySpki: credKey.spki.toString('base64'),
        previousCounter: 4,
        teamId: TEAM,
        bundleId: BUNDLE,
      }),
    ).toEqual({ ok: true, reasons: [], counter: 5 });
  });

  it('fails a replayed counter, other client data, another key and another app', () => {
    const credKey = newKey();
    const assertion = appAssertion({
      credKey,
      teamId: TEAM,
      bundleId: BUNDLE,
      counter: 5,
      clientData,
    });
    const base = {
      assertion,
      clientData,
      publicKeySpki: credKey.spki.toString('base64'),
      previousCounter: 4,
      teamId: TEAM,
      bundleId: BUNDLE,
    };
    expect(verifyAppAssertion({ ...base, previousCounter: 5 }).reasons).toEqual(
      ['counter_not_increasing'],
    );
    expect(
      verifyAppAssertion({ ...base, clientData: Buffer.from('other') }).reasons,
    ).toEqual(['bad_signature']);
    expect(
      verifyAppAssertion({
        ...base,
        publicKeySpki: newKey().spki.toString('base64'),
      }).reasons,
    ).toEqual(['bad_signature']);
    expect(
      verifyAppAssertion({ ...base, bundleId: 'com.evil' }).reasons,
    ).toEqual(['app_id_mismatch']);
    expect(verifyAppAssertion({ ...base, assertion: 'AAAA' }).ok).toBe(false);
  });
});

describe('parseAuthenticatorData', () => {
  it('rejects short data and an overlong credential id', () => {
    expect(() => parseAuthenticatorData(Buffer.alloc(10))).toThrow();
    const data = Buffer.alloc(60);
    data.writeUInt16BE(500, 53);
    expect(() => parseAuthenticatorData(data)).toThrow();
  });
});
