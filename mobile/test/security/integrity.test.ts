/**
 * @jest-environment node
 */
import { createHash } from 'node:crypto';
import {
  appAttestClientDataHash,
  keyAttestationChallenge,
  playIntegrityRequestHash as backendRequestHash,
} from '../../../backend/src/attestation/integrity-messages';
import { registerDeviceSchema } from '../../../backend/src/devices/devices.schemas';
import { registerThisDevice, MAX_ATTESTATION_CHAIN } from '../../src/features/auth/deviceRegistration';
import { configureLogger } from '../../src/security/logger';
import { createIntegrityProvider, noIntegrity, type AppIntegrityModule } from '../../src/security/integrity';
import {
  appAttestChallenge,
  keyAttestationChallengeBase64,
  PLAY_INTEGRITY_PREFIX,
  playIntegrityRequestHash,
} from '../../src/security/integrityMessages';
import { deviceView, errorBody, makeServices, tokenPair } from '../helpers/fakeBackend';

/** Same vectors as backend/src/attestation/integrity-messages.spec.ts. */
const VECTORS = [
  {
    nonce: 'n0nce-ABC_123',
    keyAttestationChallengeBase64: 'bjBuY2UtQUJDXzEyMw==',
    playIntegrityRequestHash: '86f3773a7a917ffcb58ab39d92246967a01fae23baf104489ecced731796d09b',
    appAttestClientDataHashBase64: '0gpnuOuNHS2xwp15xhDLOI3IiizUtjev6r/DFhnEa/4=',
  },
  {
    nonce: 'Zm9vYmFy-registration-nonce',
    keyAttestationChallengeBase64: 'Wm05dlltRnktcmVnaXN0cmF0aW9uLW5vbmNl',
    playIntegrityRequestHash: 'b9628b31a59d136338c2a113c3775d24079ef17d5a135c14e390af0f4ab47b23',
    appAttestClientDataHashBase64: 'PlbmYltpI94CeWbP6RWWZHumiF4IunVpDgCr/LjPXwc=',
  },
];

const NONCE = 'server-nonce-abcdefghijklmnopqrstuvwxyz012345';
const TICKET = 'T'.repeat(43);

function fakeModule(overrides: Partial<AppIntegrityModule> = {}): jest.Mocked<AppIntegrityModule> {
  return {
    isSupported: true,
    generateKeyAsync: jest.fn(async () => Buffer.alloc(32, 7).toString('base64')),
    attestKeyAsync: jest.fn(async () => 'o2NmbXRvYXBwbGUtYXBwYXR0ZXN0'),
    prepareIntegrityTokenProviderAsync: jest.fn(async () => undefined),
    requestIntegrityCheckAsync: jest.fn(async () => 'play-integrity-token'),
    ...overrides,
  } as jest.Mocked<AppIntegrityModule>;
}

describe('integrity messages (shared vectors with the backend)', () => {
  it('uses the versioned prefix', () => {
    expect(PLAY_INTEGRITY_PREFIX).toBe('ONEAUTH-INTEGRITY-V1\n');
  });

  it.each(VECTORS)('matches the shared vectors for $nonce', (v) => {
    expect(keyAttestationChallengeBase64(v.nonce)).toBe(v.keyAttestationChallengeBase64);
    expect(playIntegrityRequestHash(v.nonce)).toBe(v.playIntegrityRequestHash);
    // App Attest: the app sends the nonce; Apple hashes it into clientDataHash.
    const hashed = createHash('sha256').update(appAttestChallenge(v.nonce), 'utf8').digest('base64');
    expect(hashed).toBe(v.appAttestClientDataHashBase64);
  });

  it.each(['x', NONCE, 'ünïcødé-nonce-✓'])('equals the backend implementation for %s', (nonce) => {
    expect(keyAttestationChallengeBase64(nonce)).toBe(keyAttestationChallenge(nonce).toString('base64'));
    expect(playIntegrityRequestHash(nonce)).toBe(backendRequestHash(nonce));
    expect(createHash('sha256').update(appAttestChallenge(nonce), 'utf8').digest('base64')).toBe(
      appAttestClientDataHash(nonce).toString('base64'),
    );
  });
});

describe('createIntegrityProvider', () => {
  it('Android: prepares the Standard provider once and binds the token to the nonce', async () => {
    const module = fakeModule();
    const provider = createIntegrityProvider({ platform: 'android', module, playCloudProjectNumber: '123456789012' });
    expect(await provider.collect(NONCE)).toEqual({ attestation: 'play-integrity-token' });
    await provider.collect('other-nonce');
    expect(module.prepareIntegrityTokenProviderAsync).toHaveBeenCalledTimes(1);
    expect(module.prepareIntegrityTokenProviderAsync).toHaveBeenCalledWith('123456789012');
    expect(module.requestIntegrityCheckAsync).toHaveBeenNthCalledWith(1, playIntegrityRequestHash(NONCE));
    expect(module.generateKeyAsync).not.toHaveBeenCalled();
  });

  it('Android without a cloud project number: no token (server policy decides)', async () => {
    const module = fakeModule();
    expect(await createIntegrityProvider({ platform: 'android', module }).collect(NONCE)).toEqual({});
    expect(module.requestIntegrityCheckAsync).not.toHaveBeenCalled();
  });

  it('Android: a failed prepare is retried on the next registration', async () => {
    const module = fakeModule({
      prepareIntegrityTokenProviderAsync: jest
        .fn()
        .mockRejectedValueOnce(new Error('play services missing'))
        .mockResolvedValue(undefined),
    });
    const provider = createIntegrityProvider({ platform: 'android', module, playCloudProjectNumber: '1' });
    expect(await provider.collect(NONCE)).toEqual({});
    expect(await provider.collect(NONCE)).toEqual({ attestation: 'play-integrity-token' });
    expect(module.prepareIntegrityTokenProviderAsync).toHaveBeenCalledTimes(2);
  });

  it('iOS: fresh App Attest key, attested with the nonce; key id sent along', async () => {
    const module = fakeModule();
    const result = await createIntegrityProvider({ platform: 'ios', module }).collect(NONCE);
    expect(module.attestKeyAsync).toHaveBeenCalledWith(Buffer.alloc(32, 7).toString('base64'), NONCE);
    expect(result).toEqual({
      attestation: 'o2NmbXRvYXBwbGUtYXBwYXR0ZXN0',
      appAttestKeyId: Buffer.alloc(32, 7).toString('base64'),
    });
  });

  it('iOS simulator / unsupported device: nothing', async () => {
    const module = fakeModule({ isSupported: false });
    expect(await createIntegrityProvider({ platform: 'ios', module }).collect(NONCE)).toEqual({});
    expect(module.generateKeyAsync).not.toHaveBeenCalled();
  });

  it('web / missing module: no evidence', async () => {
    expect(createIntegrityProvider({ platform: 'web', module: fakeModule() })).toBe(noIntegrity);
    expect(createIntegrityProvider({ platform: 'android', module: null })).toBe(noIntegrity);
    expect(await noIntegrity.collect(NONCE)).toEqual({});
  });

  it('errors and timeouts are swallowed; the log has no token or nonce', async () => {
    const lines: string[] = [];
    configureLogger({ sink: (_level, message, ctx) => lines.push(`${message} ${JSON.stringify(ctx ?? {})}`) });
    const failing = fakeModule({ attestKeyAsync: jest.fn(async () => Promise.reject(new Error(`bad ${NONCE}`))) });
    expect(await createIntegrityProvider({ platform: 'ios', module: failing }).collect(NONCE)).toEqual({});
    const hanging = fakeModule({ requestIntegrityCheckAsync: jest.fn(() => new Promise<string>(() => undefined)) });
    expect(
      await createIntegrityProvider({ platform: 'android', module: hanging, playCloudProjectNumber: '1', timeoutMs: 20 }).collect(NONCE),
    ).toEqual({});
    expect(lines.join('\n')).not.toContain(NONCE);
    expect(lines.join('\n')).not.toContain('play-integrity-token');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    configureLogger({ sink: () => undefined });
  });
});

describe('registration sends the evidence (accepted by the BACKEND schema)', () => {
  function chainKeys(ctx: ReturnType<typeof makeServices>, chain: string[] | Error) {
    const generateKey = ctx.keys.generateKey.bind(ctx.keys);
    const options: unknown[] = [];
    Object.assign(ctx.keys, {
      generateKey: async (o?: { attestationChallenge?: string }) => {
        options.push(o);
        return generateKey();
      },
      getAttestationChain: async () => {
        if (chain instanceof Error) throw chain;
        return chain;
      },
    });
    return options;
  }

  it('Android: key attestation challenge = nonce, chain + Play Integrity token in the body', async () => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', { status: 201, body: { device: deviceView({ attestationStatus: 'passed' }), tokens: tokenPair(1) } });
    const certs = Array.from({ length: 12 }, (_, i) => Buffer.alloc(300, i + 1).toString('base64'));
    const options = chainKeys(ctx, certs);
    const module = fakeModule();
    const result = await registerThisDevice({
      api: ctx.services.api,
      client: ctx.client,
      keys: ctx.keys,
      info: ctx.services.deviceInfo,
      storage: ctx.storage,
      ticket: { registrationTicket: TICKET, nonce: NONCE },
      integrity: createIntegrityProvider({ platform: 'android', module, playCloudProjectNumber: '42' }),
    });
    expect(options).toEqual([{ attestationChallenge: keyAttestationChallengeBase64(NONCE) }]);
    const body = ctx.backend.calls('POST /devices')[0]!.body as Record<string, unknown>;
    expect(body.attestation).toBe('play-integrity-token');
    expect(body.keyAttestationChain).toEqual(certs.slice(0, MAX_ATTESTATION_CHAIN));
    expect(body).not.toHaveProperty('appAttestKeyId');
    expect(registerDeviceSchema.safeParse(body).success).toBe(true);
    expect(result.attestationStatus).toBe('passed');
  });

  it('iOS: App Attest object + key id, no key-attestation challenge', async () => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', { status: 201, body: { device: deviceView(), tokens: tokenPair(1) } });
    const options = chainKeys(ctx, ['should-not-be-read']);
    await registerThisDevice({
      api: ctx.services.api,
      client: ctx.client,
      keys: ctx.keys,
      info: { ...ctx.services.deviceInfo, platform: 'ios' },
      storage: ctx.storage,
      ticket: { registrationTicket: TICKET, nonce: NONCE },
      integrity: createIntegrityProvider({ platform: 'ios', module: fakeModule() }),
    });
    expect(options).toEqual([undefined]);
    const body = ctx.backend.calls('POST /devices')[0]!.body as Record<string, unknown>;
    expect(body.appAttestKeyId).toBe(Buffer.alloc(32, 7).toString('base64'));
    expect(body.attestation).toBe('o2NmbXRvYXBwbGUtYXBwYXR0ZXN0');
    expect(body).not.toHaveProperty('keyAttestationChain');
    expect(registerDeviceSchema.safeParse(body).success).toBe(true);
  });

  it('evidence failures never block registration (fields simply absent)', async () => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', { status: 201, body: { device: deviceView(), tokens: tokenPair(1) } });
    chainKeys(ctx, new Error('keystore busy'));
    await registerThisDevice({
      api: ctx.services.api,
      client: ctx.client,
      keys: ctx.keys,
      info: ctx.services.deviceInfo,
      storage: ctx.storage,
      ticket: { registrationTicket: TICKET, nonce: NONCE },
      integrity: createIntegrityProvider({
        platform: 'android',
        module: fakeModule({ requestIntegrityCheckAsync: jest.fn(async () => Promise.reject(new Error('x'))) }),
        playCloudProjectNumber: '1',
      }),
    });
    const body = ctx.backend.calls('POST /devices')[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('attestation');
    expect(body).not.toHaveProperty('keyAttestationChain');
  });

  it('enforce mode refusal (403 ATTESTATION_FAILED): error surfaces, key deleted', async () => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', {
      status: 403,
      body: errorBody(403, 'ATTESTATION_FAILED', 'Device integrity check failed'),
    });
    await expect(
      registerThisDevice({
        api: ctx.services.api,
        client: ctx.client,
        keys: ctx.keys,
        info: ctx.services.deviceInfo,
        storage: ctx.storage,
        ticket: { registrationTicket: TICKET, nonce: NONCE },
      }),
    ).rejects.toMatchObject({ code: 'ATTESTATION_FAILED' });
    expect(await ctx.keys.getPublicKey()).toBeNull();
  });
});
