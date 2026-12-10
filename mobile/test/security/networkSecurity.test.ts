import { ApiClient } from '../../src/api/client';
import { meSchema } from '../../src/api/schemas';
import { FakeBackend, makeServices } from '../helpers/fakeBackend';
import { appConfigSchema, compareVersions, fetchAppConfig, isBelowMinimum, type AppConfig } from '../../src/security/appConfig';
import { MIN_PINS, parsePinningConfig, PinningController, type PinningNative } from '../../src/security/pinning';
import { enableAppSwitcherProtection } from '../../src/security/screenProtection';
import { startNetworkSecurity } from '../../src/services/networkSecurity';
import { enableAppSwitcherProtectionAsync } from 'expo-screen-capture';

const PIN_A = Buffer.alloc(32, 1).toString('base64');
const PIN_B = Buffer.alloc(32, 2).toString('base64');
const PIN_C = Buffer.alloc(32, 3).toString('base64');
const API = 'https://api.oneauth.example';

function nativePinning(available = true): jest.Mocked<PinningNative> & { errorListener?: (e: { serverHostname: string }) => void } {
  const n = {
    isSslPinningAvailable: jest.fn(() => available),
    initializeSslPinning: jest.fn(async () => undefined),
    disableSslPinning: jest.fn(async () => undefined),
    addSslPinningErrorListener: jest.fn((cb: (e: { serverHostname: string }) => void) => {
      n.errorListener = cb;
      return { remove: jest.fn() };
    }),
  } as unknown as jest.Mocked<PinningNative> & { errorListener?: (e: { serverHostname: string }) => void };
  return n;
}

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    minAppVersion: { android: '0.1.0', ios: '0.1.0' },
    certificatePinning: { enforce: true, pins: [] },
    attestation: { mode: 'monitor' },
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

describe('pinning config (build flag)', () => {
  it('default OFF; ON needs https and >= 2 valid SPKI pins (current + backup)', () => {
    expect(parsePinningConfig({ apiBaseUrl: API })).toMatchObject({ enabled: false });
    expect(parsePinningConfig({ flag: 'on', pins: `${PIN_A}, ${PIN_B}`, apiBaseUrl: API })).toEqual({
      enabled: true,
      host: 'api.oneauth.example',
      pins: [PIN_A, PIN_B],
    });
    expect(MIN_PINS).toBe(2);
    expect(parsePinningConfig({ flag: 'on', pins: PIN_A, apiBaseUrl: API })).toMatchObject({
      enabled: false,
      problem: expect.stringContaining('at least 2'),
    });
    expect(parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_A}`, apiBaseUrl: API }).enabled).toBe(false);
    expect(parsePinningConfig({ flag: 'on', pins: `${PIN_A},not-a-pin`, apiBaseUrl: API }).problem).toContain('base64');
    expect(parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: 'http://192.168.1.10:4710' }).problem).toContain('https');
  });
});

describe('PinningController', () => {
  it('installs the pins before the first request and only allows https to the pinned host', async () => {
    const native = nativePinning();
    const pinning = new PinningController(native, parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API }));
    await expect(pinning.assertAllowed(`${API}/auth/login`)).resolves.toBeUndefined();
    expect(native.initializeSslPinning).toHaveBeenCalledWith({
      'api.oneauth.example': { includeSubdomains: false, publicKeyHashes: [PIN_A, PIN_B] },
    });
    expect(pinning.getState()).toBe('pinned');
    await expect(pinning.assertAllowed('https://evil.example/x')).rejects.toThrow('not pinned');
    await expect(pinning.assertAllowed('http://api.oneauth.example/x')).rejects.toThrow('not pinned');
    // start() is idempotent.
    await pinning.start();
    expect(native.initializeSslPinning).toHaveBeenCalledTimes(1);
  });

  it('remote kill-switch turns pinning off; enforce again re-installs; new pins are added for rotation', async () => {
    const native = nativePinning();
    const pinning = new PinningController(native, parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API }));
    await pinning.start();
    expect(await pinning.applyRemote({ enforce: false, pins: [] })).toBe('killed');
    expect(native.disableSslPinning).toHaveBeenCalledTimes(1);
    await expect(pinning.assertAllowed('https://anything.example')).resolves.toBeUndefined();
    expect(await pinning.applyRemote({ enforce: true, pins: [PIN_C, 'junk'] })).toBe('pinned');
    expect(pinning.getPins()).toEqual([PIN_A, PIN_B, PIN_C]);
    // Same set again: no re-initialisation.
    await pinning.applyRemote({ enforce: true, pins: [PIN_C] });
    expect(native.initializeSslPinning).toHaveBeenCalledTimes(2);
  });

  it('build without pinning: nothing installed, remote config ignored, requests allowed', async () => {
    const native = nativePinning();
    const pinning = new PinningController(native, parsePinningConfig({ apiBaseUrl: 'http://192.168.1.10:4710' }));
    await pinning.assertAllowed('http://192.168.1.10:4710/health');
    expect(await pinning.applyRemote({ enforce: true, pins: [PIN_A, PIN_B] })).toBe('off');
    expect(native.initializeSslPinning).not.toHaveBeenCalled();
  });

  it('fails CLOSED when the build pins but the native module is missing or fails', async () => {
    const missing = new PinningController(nativePinning(false), parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API }));
    await expect(missing.assertAllowed(`${API}/x`)).rejects.toThrow('not available');
    const broken = nativePinning();
    broken.initializeSslPinning.mockRejectedValueOnce(new Error('native'));
    const failing = new PinningController(broken, parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API }));
    await expect(failing.assertAllowed(`${API}/x`)).rejects.toThrow('not available');
    expect(failing.blocksRequests()).toBe(true);
  });

  it('the ApiClient refuses a request while pinning blocks it (no fetch is made)', async () => {
    const backend = new FakeBackend();
    const { services } = makeServices({ backend });
    const pinning = new PinningController(nativePinning(false), parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API }));
    const client = new ApiClient({
      baseUrl: backend.baseUrl,
      timeoutMs: 1000,
      appVersion: '0.1.0',
      platform: 'android',
      tokenStore: services.storage,
      device: services.storage,
      signer: services.keys,
      randomBytes: (n) => new Uint8Array(n),
      fetch: backend.fetch,
      pinning,
    });
    await expect(client.request({ method: 'GET', path: '/health', schema: meSchema })).rejects.toThrow('not available');
    expect(backend.requests).toHaveLength(0);
  });
});

describe('app config', () => {
  it('compares versions numerically', () => {
    expect(compareVersions('0.1.0', '0.2.0')).toBe(-1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('2.0', '2.0.0')).toBe(0);
    expect(compareVersions('junk', '0.0.1')).toBe(-1);
  });

  it('below-minimum only for android / ios', () => {
    const c = config({ minAppVersion: { android: '1.2.0', ios: '0.1.0' } });
    expect(isBelowMinimum('1.1.9', 'android', c)).toBe(true);
    expect(isBelowMinimum('1.1.9', 'ios', c)).toBe(false);
    expect(isBelowMinimum('0.0.1', 'web', c)).toBe(false);
  });

  it('fetches and validates; offline / bad JSON / HTTP errors give null', async () => {
    const good = jest.fn(async () => jsonResponse(200, config()));
    expect(await fetchAppConfig(API, { fetch: good as unknown as typeof fetch })).toEqual(config());
    expect(good).toHaveBeenCalledWith(`${API}/app/config`, expect.objectContaining({ method: 'GET' }));
    expect(await fetchAppConfig(API, { fetch: (async () => jsonResponse(200, { nope: 1 })) as unknown as typeof fetch })).toBeNull();
    expect(await fetchAppConfig(API, { fetch: (async () => jsonResponse(503, {})) as unknown as typeof fetch })).toBeNull();
    expect(await fetchAppConfig(API, { fetch: (async () => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch })).toBeNull();
    // Older backend without the attestation block still parses.
    const { attestation: _ignored, ...old } = config();
    expect(appConfigSchema.safeParse(old).success).toBe(true);
  });
});

describe('startNetworkSecurity', () => {
  it('pins first, then applies kill-switch, force update and attestation mode', async () => {
    const native = nativePinning();
    const pinning = new PinningController(native, parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API }));
    const order: string[] = [];
    native.initializeSslPinning.mockImplementation(async () => {
      order.push('pin');
    });
    const fetchImpl = jest.fn(async () => {
      order.push('config');
      return jsonResponse(200, config({ minAppVersion: { android: '9.0.0', ios: '0.1.0' }, certificatePinning: { enforce: false, pins: [] }, attestation: { mode: 'enforce' } }));
    });
    const onUpdateRequired = jest.fn();
    const onAttestationMode = jest.fn();
    await startNetworkSecurity({
      baseUrl: API,
      appVersion: '0.1.0',
      platform: 'android',
      pinning,
      fetch: fetchImpl as unknown as typeof fetch,
      onUpdateRequired,
      onAttestationMode,
    });
    expect(order).toEqual(['pin', 'config']);
    expect(fetchImpl).toHaveBeenCalledWith(
      `${API}/app/config`,
      expect.objectContaining({ headers: expect.objectContaining({ 'X-App-Version': '0.1.0', 'X-App-Platform': 'android' }) }),
    );
    expect(pinning.getState()).toBe('killed');
    expect(onUpdateRequired).toHaveBeenCalledTimes(1);
    expect(onAttestationMode).toHaveBeenCalledWith('enforce');
  });

  it('offline: nothing changes, no update screen', async () => {
    const onUpdateRequired = jest.fn();
    const onAttestationMode = jest.fn();
    expect(
      await startNetworkSecurity({
        baseUrl: API,
        appVersion: '0.1.0',
        platform: 'ios',
        fetch: (async () => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch,
        onUpdateRequired,
        onAttestationMode,
      }),
    ).toBeNull();
    expect(onUpdateRequired).not.toHaveBeenCalled();
    expect(onAttestationMode).not.toHaveBeenCalled();
  });

  it('a pinning build whose pinning failed does not even fetch the config', async () => {
    const fetchImpl = jest.fn();
    await startNetworkSecurity({
      baseUrl: API,
      appVersion: '0.1.0',
      platform: 'android',
      pinning: new PinningController(nativePinning(false), parsePinningConfig({ flag: 'on', pins: `${PIN_A},${PIN_B}`, apiBaseUrl: API })),
      fetch: fetchImpl as unknown as typeof fetch,
      onUpdateRequired: jest.fn(),
      onAttestationMode: jest.fn(),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('app switcher protection', () => {
  it('iOS blurs the app-switcher snapshot; other platforms rely on FLAG_SECURE', async () => {
    expect(await enableAppSwitcherProtection('ios')).toBe(true);
    expect(enableAppSwitcherProtectionAsync).toHaveBeenCalledWith(1);
    (enableAppSwitcherProtectionAsync as jest.Mock).mockClear();
    expect(await enableAppSwitcherProtection('android')).toBe(false);
    expect(enableAppSwitcherProtectionAsync).not.toHaveBeenCalled();
  });
});
