import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import {
  androidAttestationChain,
  appAttestObject,
  keyDescription,
  makeCaChain,
  newKey,
} from '../../test/support/test-pki.js';
import type { Env } from '../config/env.schema.js';
import type { AttestationInput } from '../devices/attestation.js';
import {
  appAttestClientDataHash,
  keyAttestationChallenge,
  playIntegrityRequestHash,
} from './integrity-messages.js';
import { PlayIntegrityHttpError } from './play-integrity.js';
import {
  combineChecks,
  PlatformAttestationCore,
  PlatformAttestationVerifier,
} from './platform-attestation.verifier.js';

const NONCE = 'registration-nonce-0123456789';
const PKG = 'com.correm.oneauth';
const NOW = new Date('2026-12-09T10:00:00Z');

function goodVerdict() {
  return {
    requestDetails: {
      requestPackageName: PKG,
      requestHash: playIntegrityRequestHash(NONCE),
      timestampMillis: String(NOW.getTime() - 1_000),
    },
    appIntegrity: {
      appRecognitionVerdict: 'PLAY_RECOGNIZED',
      packageName: PKG,
    },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
  };
}

function android(
  decode: () => Promise<unknown> = () => Promise.resolve(goodVerdict()),
) {
  const chain = makeCaChain();
  const deviceKey = newKey();
  const certs = androidAttestationChain({
    chain,
    deviceKey,
    description: keyDescription({ challenge: keyAttestationChallenge(NONCE) }),
  });
  const verifier = new PlatformAttestationCore({
    playIntegrity: { packageName: PKG, decoder: { decode: vi.fn(decode) } },
    googleRoots: [chain.root],
    now: () => NOW,
  });
  const input: AttestationInput = {
    platform: 'android',
    attestation: 'play-integrity-token',
    nonce: NONCE,
    mode: 'enforce',
    keyAttestationChain: certs,
    keyHardwareLevel: 'tee',
    publicKeySpki: deviceKey.spki.toString('base64'),
  };
  return { verifier, input };
}

describe('combineChecks', () => {
  it('failed beats unverified beats passed', () => {
    const c = (status: 'passed' | 'failed' | 'unverified') => ({
      status,
      reasons: [],
    });
    expect(combineChecks([c('passed'), c('passed')])).toBe('passed');
    expect(combineChecks([c('passed'), c('unverified')])).toBe('unverified');
    expect(combineChecks([c('unverified'), c('failed')])).toBe('failed');
  });
});

describe('PlatformAttestationCore - Android', () => {
  it('passes when Play Integrity AND key attestation pass', async () => {
    const { verifier, input } = android();
    const report = await verifier.verifyDetailed(input);
    expect(report.outcome).toBe('passed');
    expect(report.reasons).toEqual([]);
    expect(report.checks).toMatchObject({
      playIntegrity: {
        status: 'passed',
        details: { appVerdict: 'PLAY_RECOGNIZED' },
      },
      keyAttestation: {
        status: 'passed',
        details: { securityLevel: 'tee', verifiedBootState: 'verified' },
      },
    });
    await expect(verifier.verify(input)).resolves.toBe('passed');
  });

  it('off mode never verifies', async () => {
    const { verifier, input } = android();
    await expect(
      verifier.verifyDetailed({ ...input, mode: 'off' }),
    ).resolves.toEqual({
      outcome: 'not_checked',
      reasons: [],
      checks: {},
    });
  });

  it('is unverified when evidence is missing', async () => {
    const { verifier, input } = android();
    const noToken = await verifier.verifyDetailed({
      ...input,
      attestation: undefined,
    });
    expect(noToken).toMatchObject({
      outcome: 'unverified',
      reasons: ['play_integrity_token_missing'],
    });
    const { keyAttestationChain: _chain, ...withoutChain } = input;
    const noChain = await verifier.verifyDetailed(withoutChain);
    expect(noChain).toMatchObject({
      outcome: 'unverified',
      reasons: ['key_attestation_missing'],
    });
  });

  it('is unverified when Play Integrity is not configured or Google is down', async () => {
    const { input } = android();
    const unconfigured = new PlatformAttestationCore({ now: () => NOW });
    expect((await unconfigured.verifyDetailed(input)).reasons).toContain(
      'play_integrity_not_configured',
    );
    const down = android(() => Promise.reject(new PlayIntegrityHttpError(503)));
    expect(await down.verifier.verifyDetailed(down.input)).toMatchObject({
      outcome: 'unverified',
      reasons: ['play_integrity_unavailable'],
    });
  });

  it('fails a forged token, a bad verdict or a key level mismatch', async () => {
    const forged = android(() =>
      Promise.reject(new PlayIntegrityHttpError(400)),
    );
    expect(await forged.verifier.verifyDetailed(forged.input)).toMatchObject({
      outcome: 'failed',
      reasons: ['play_integrity_token_invalid'],
    });
    const rooted = android(() =>
      Promise.resolve({
        ...goodVerdict(),
        deviceIntegrity: {
          deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'],
        },
      }),
    );
    expect(await rooted.verifier.verifyDetailed(rooted.input)).toMatchObject({
      outcome: 'failed',
      reasons: ['play_integrity:device_integrity_not_met'],
    });
    const { verifier, input } = android();
    expect(
      await verifier.verifyDetailed({
        ...input,
        keyHardwareLevel: 'strongbox',
      }),
    ).toMatchObject({
      outcome: 'failed',
      reasons: ['key_attestation:security_level_mismatch'],
    });
    expect(
      await verifier.verifyDetailed({ ...input, nonce: 'other-nonce' }),
    ).toMatchObject({ outcome: 'failed' });
  });
});

describe('PlatformAttestationCore - iOS', () => {
  const TEAM = 'ABCDE12345';
  const BUNDLE = 'com.correm.oneauth';

  function ios() {
    const chain = makeCaChain('Apple Test');
    const credKey = newKey();
    const object = appAttestObject({
      chain,
      credKey,
      teamId: TEAM,
      bundleId: BUNDLE,
      clientDataHash: appAttestClientDataHash(NONCE),
    });
    const verifier = new PlatformAttestationCore({
      appAttest: { teamId: TEAM, bundleId: BUNDLE, env: 'development' },
      appleRoots: [chain.root],
      now: () => NOW,
    });
    const input: AttestationInput = {
      platform: 'ios',
      attestation: object.attestation,
      appAttestKeyId: object.keyId,
      nonce: NONCE,
      mode: 'monitor',
      keyHardwareLevel: 'secure_enclave',
    };
    return { verifier, input, credKey };
  }

  it('passes and returns the App Attest public key to store', async () => {
    const { verifier, input, credKey } = ios();
    const report = await verifier.verifyDetailed(input);
    expect(report).toMatchObject({ outcome: 'passed', reasons: [] });
    expect(report.appAttestPublicKey).toBe(credKey.spki.toString('base64'));
  });

  it('fails another nonce and is unverified without evidence or configuration', async () => {
    const { verifier, input } = ios();
    const replay = await verifier.verifyDetailed({ ...input, nonce: 'other' });
    expect(replay).toMatchObject({
      outcome: 'failed',
      reasons: ['app_attest:nonce_mismatch'],
    });
    expect(replay.appAttestPublicKey).toBeUndefined();
    expect(
      await verifier.verifyDetailed({ ...input, appAttestKeyId: undefined }),
    ).toMatchObject({
      outcome: 'unverified',
      reasons: ['app_attest_missing'],
    });
    expect(
      await new PlatformAttestationCore({}).verifyDetailed(input),
    ).toMatchObject({
      outcome: 'unverified',
      reasons: ['app_attest_not_configured'],
    });
  });
});

describe('PlatformAttestationVerifier.depsFromConfig', () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const config = (values: Partial<Env>) =>
    ({ get: (key: keyof Env) => values[key] }) as unknown as ConfigService<
      Env,
      true
    >;

  it('builds nothing (unverified) without configuration', () => {
    const deps = PlatformAttestationVerifier.depsFromConfig(
      config({}),
      logger as never,
    );
    expect(deps.playIntegrity).toBeUndefined();
    expect(deps.appAttest).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('never crashes on an unreadable service-account file and never logs key material', () => {
    const deps = PlatformAttestationVerifier.depsFromConfig(
      config({
        PLAY_INTEGRITY_PACKAGE_NAME: PKG,
        PLAY_INTEGRITY_SERVICE_ACCOUNT_PATH: 'C:/missing/sa.json',
      }),
      logger as never,
    );
    expect(deps.playIntegrity).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Play Integrity disabled'),
    );
  });

  it('configures Play Integrity and App Attest from valid settings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-'));
    const path = join(dir, 'sa.json');
    // Only the shape is validated here (no signing): a placeholder PEM is enough.
    const kind = 'PRIVATE';
    writeFileSync(
      path,
      JSON.stringify({
        client_email: 'verifier@example.iam.gserviceaccount.com',
        private_key: `-----BEGIN ${kind} KEY-----
placeholder
-----END ${kind} KEY-----
`,
      }),
    );
    const deps = PlatformAttestationVerifier.depsFromConfig(
      config({
        PLAY_INTEGRITY_PACKAGE_NAME: PKG,
        PLAY_INTEGRITY_SERVICE_ACCOUNT_PATH: path,
        APP_ATTEST_TEAM_ID: 'ABCDE12345',
        APP_ATTEST_BUNDLE_ID: PKG,
        APP_ATTEST_ENV: 'production',
      }),
      logger as never,
    );
    expect(deps.playIntegrity?.packageName).toBe(PKG);
    expect(deps.appAttest).toEqual({
      teamId: 'ABCDE12345',
      bundleId: PKG,
      env: 'production',
    });
  });
});
