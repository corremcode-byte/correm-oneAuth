/**
 * @jest-environment node
 */
import { createPublicKey } from 'node:crypto';
import {
  signedRequestMessage as backendSignedRequestMessage,
  verifyP256Signature,
} from '../../../backend/src/devices/public-key';
import { ApiClient } from '../../src/api/client';
import { createAuthApi } from '../../src/api/endpoints';
import { ApiError } from '../../src/api/errors';
import { meSchema } from '../../src/api/schemas';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';
import {
  DEVICE_ID,
  errorBody,
  FakeBackend,
  makeServices,
  meView,
  tokenPair,
} from '../helpers/fakeBackend';

async function signedIn(options: Parameters<typeof makeServices>[0] = {}) {
  const ctx = makeServices(options);
  await ctx.keys.generateKey();
  await ctx.storage.setDeviceId(DEVICE_ID);
  await ctx.storage.setRefreshToken(tokenPair(0).refreshToken);
  return ctx;
}

describe('ApiClient — success and validation', () => {
  it('validates responses and tolerates extra fields', async () => {
    const { backend, client } = await signedIn();
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(1) });
    backend.on('GET /me', { status: 200, body: { ...meView(), futureField: 'x' } });
    const me = await client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema });
    expect(me.email).toBe('alice@example.com');
    expect(me).not.toHaveProperty('futureField');
  });

  it('a 2xx with the wrong shape -> invalid_response', async () => {
    const { backend, client } = await signedIn();
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(1) });
    backend.on('GET /me', { status: 200, body: { email: 42 } });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema, retry: false }),
    ).rejects.toMatchObject({ kind: 'invalid_response', status: 200 });
  });

  it('sends app version / platform headers and JSON body', async () => {
    const { backend, services } = makeServices();
    backend.on('POST /auth/login', { status: 200, body: { status: 'otp_required', otpId: 'o'.repeat(22), expiresIn: 300 } });
    await services.api.login('alice@example.com', 'pw');
    const [req] = backend.calls('POST /auth/login');
    expect(req!.headers['x-app-version']).toBe('0.1.0');
    expect(req!.headers['x-app-platform']).toBe('android');
    expect(req!.headers['content-type']).toBe('application/json');
    expect(req!.headers.authorization).toBeUndefined();
    expect(req!.body).toEqual({ email: 'alice@example.com', password: 'pw' });
  });
});

describe('ApiClient — error mapping', () => {
  it('maps the backend error body (code, message, details, requestId)', async () => {
    const { backend, services } = makeServices();
    backend.on('POST /auth/login', {
      status: 401,
      body: errorBody(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'),
    });
    const error = await services.api.login('a@b.co', 'x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      kind: 'http',
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Email or password is incorrect.',
      requestId: 'req-test-1',
    });
  });

  it('429 carries Retry-After seconds', async () => {
    const { backend, services } = makeServices();
    backend.on('POST /auth/login', {
      status: 429,
      body: errorBody(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again later.'),
      headers: { 'Retry-After': '120' },
    });
    await expect(services.api.login('a@b.co', 'x')).rejects.toMatchObject({
      status: 429,
      code: 'TOO_MANY_ATTEMPTS',
      retryAfterSeconds: 120,
    });
  });

  it('a non-JSON error (proxy page) becomes a generic error', async () => {
    const { backend, services } = makeServices();
    backend.on('POST /auth/login', { status: 502, body: '<html>Bad gateway</html>' });
    await expect(services.api.login('a@b.co', 'x')).rejects.toMatchObject({
      kind: 'http',
      status: 502,
      code: null,
    });
  });

  it('426 -> onUpdateRequired', async () => {
    const onUpdateRequired = jest.fn();
    const { backend, services } = makeServices({ events: { onUpdateRequired } });
    backend.on('POST /devices', {
      status: 426,
      body: errorBody(426, 'APP_UPDATE_REQUIRED', 'Update the app.'),
    });
    await expect(
      services.api.registerDevice({
        registrationTicket: 't'.repeat(43),
        publicKey: 'k'.repeat(120),
        signature: 's'.repeat(80),
        platform: 'android',
        keyHardwareLevel: 'tee',
      }),
    ).rejects.toMatchObject({ status: 426 });
    expect(onUpdateRequired).toHaveBeenCalledTimes(1);
  });
});

describe('ApiClient — offline, network, timeout, retries', () => {
  it('offline: throws without sending anything', async () => {
    const { backend, services } = makeServices({ online: () => false });
    await expect(services.api.login('a@b.co', 'x')).rejects.toMatchObject({ kind: 'offline' });
    expect(backend.requests).toHaveLength(0);
  });

  it('network failure -> kind network (POST is not retried)', async () => {
    const { backend, services } = makeServices();
    backend.on('POST /auth/login', () => {
      throw new TypeError('Network request failed');
    });
    await expect(services.api.login('a@b.co', 'x')).rejects.toMatchObject({ kind: 'network' });
    expect(backend.calls('POST /auth/login')).toHaveLength(1);
  });

  it('GET is retried on 503 and then succeeds', async () => {
    const { backend, client } = await signedIn();
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(1) });
    backend
      .on('GET /me', { status: 503, body: errorBody(503, 'SERVICE_UNAVAILABLE', 'x') })
      .on('GET /me', { status: 200, body: meView() });
    const me = await client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema });
    expect(me.id).toBeDefined();
    expect(backend.calls('GET /me')).toHaveLength(2);
  });

  it('GET gives up after the retry budget', async () => {
    const { backend, client } = await signedIn();
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(1) });
    backend.on('GET /me', { status: 504, body: errorBody(504, 'SERVICE_UNAVAILABLE', 'x') });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ status: 504 });
    expect(backend.calls('GET /me')).toHaveLength(3); // 1 + 2 retries
  });

  it('timeout -> kind timeout', async () => {
    const backend = new FakeBackend();
    const { services } = makeServices({ backend });
    backend.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
    // Rebuild with a tiny timeout via a new client sharing the slow fetch.
    const client = new ApiClient({
      baseUrl: backend.baseUrl,
      timeoutMs: 20,
      appVersion: '0.1.0',
      platform: 'android',
      tokenStore: services.storage,
      device: services.storage,
      signer: services.keys,
      randomBytes: (n) => new Uint8Array(n),
      fetch: backend.fetch,
    });
    await expect(createAuthApi(client).login('a@b.co', 'x')).rejects.toMatchObject({
      kind: 'timeout',
    });
  });

  it('certificate-pinning hook can refuse a request', async () => {
    const backend = new FakeBackend();
    const { services } = makeServices({ backend });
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
      pinning: {
        assertAllowed: (url) => {
          if (!url.startsWith('https://')) throw new Error('not pinned');
        },
      },
    });
    await expect(
      client.request({ method: 'GET', path: '/health', schema: meSchema }),
    ).rejects.toThrow('not pinned');
    expect(backend.requests).toHaveLength(0);
  });
});

describe('ApiClient — tokens and single-flight refresh', () => {
  it('no access token yet -> refreshes first (device-signed), then calls with Bearer', async () => {
    const { backend, client, keys, storage } = await signedIn();
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(1) });
    backend.on('GET /me', { status: 200, body: meView() });
    await client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema });

    const [refresh] = backend.calls('POST /auth/refresh');
    expect(refresh!.body).toEqual({ refreshToken: tokenPair(0).refreshToken });
    expect(refresh!.headers['x-oneauth-device-id']).toBe(DEVICE_ID);
    const key = createPublicKey({
      key: Buffer.from(keys.publicKeySpki!, 'base64'),
      format: 'der',
      type: 'spki',
    });
    expect(
      verifyP256Signature(
        key,
        backendSignedRequestMessage(
          'POST',
          '/auth/refresh',
          refresh!.headers['x-oneauth-timestamp']!,
          refresh!.headers['x-oneauth-nonce']!,
        ),
        refresh!.headers['x-oneauth-signature']!,
      ),
    ).toBe(true);
    expect(backend.calls('GET /me')[0]!.headers.authorization).toBe(
      `Bearer ${tokenPair(1).accessToken}`,
    );
    // Rotated refresh token persisted.
    expect(await storage.getRefreshToken()).toBe(tokenPair(1).refreshToken);
  });

  it('401 ACCESS_TOKEN_EXPIRED -> one refresh, then the call is retried once', async () => {
    const { backend, client } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(2) });
    backend
      .on('GET /me', { status: 401, body: errorBody(401, 'ACCESS_TOKEN_EXPIRED', 'expired') })
      .on('GET /me', { status: 200, body: meView() });
    await client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema });
    const calls = backend.calls('GET /me');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.headers.authorization).toBe(`Bearer ${tokenPair(2).accessToken}`);
    expect(backend.calls('POST /auth/refresh')).toHaveLength(1);
  });

  it('concurrent 401s share ONE refresh (single flight)', async () => {
    const { backend, client } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    backend.on('POST /auth/refresh', async () => {
      await gate;
      return { status: 200, body: tokenPair(2) };
    });
    backend.on('GET /me', (req) =>
      req.headers.authorization === `Bearer ${tokenPair(2).accessToken}`
        ? { status: 200, body: meView() }
        : { status: 401, body: errorBody(401, 'ACCESS_TOKEN_EXPIRED', 'expired') },
    );
    const calls = Promise.all(
      [1, 2, 3].map(() =>
        client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    release();
    await calls;
    expect(backend.calls('POST /auth/refresh')).toHaveLength(1);
  });

  it('a second 401 after refresh is NOT retried again (no loop)', async () => {
    const { backend, client } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(2) });
    backend.on('GET /me', { status: 401, body: errorBody(401, 'UNAUTHENTICATED', 'no') });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ status: 401 });
    expect(backend.calls('GET /me')).toHaveLength(2);
    expect(backend.calls('POST /auth/refresh')).toHaveLength(1);
  });

  it.each(['INVALID_GRANT', 'DEVICE_SIGNATURE_INVALID'])(
    'refresh refused (%s) -> session ended as revoked',
    async (code) => {
      const onSessionEnded = jest.fn();
      const { backend, client } = await signedIn({ events: { onSessionEnded } });
      backend.on('POST /auth/refresh', { status: 401, body: errorBody(401, code, 'no') });
      await expect(
        client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
      ).rejects.toMatchObject({ code });
      expect(onSessionEnded).toHaveBeenCalledWith('revoked', expect.any(ApiError));
      expect(client.hasAccessToken()).toBe(false);
    },
  );

  it('Phase 5: 401 DEVICE_REVOKED on any call -> device_revoked (no refresh attempt)', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client } = await signedIn({ events: { onSessionEnded } });
    await client.acceptTokens(tokenPair(1));
    backend.on('GET /me', {
      status: 401,
      body: errorBody(401, 'DEVICE_REVOKED', 'This device was removed.', { wipe: true }),
    });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ status: 401, code: 'DEVICE_REVOKED' });
    expect(onSessionEnded).toHaveBeenCalledWith('device_revoked', expect.any(ApiError));
    expect(backend.calls('POST /auth/refresh')).toHaveLength(0);
    expect(client.hasAccessToken()).toBe(false);
  });

  it('Phase 5: refresh answered with DEVICE_REVOKED -> device_revoked', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client } = await signedIn({ events: { onSessionEnded } });
    backend.on('POST /auth/refresh', {
      status: 401,
      body: errorBody(401, 'DEVICE_REVOKED', 'This device was removed.', { wipe: true }),
    });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    expect(onSessionEnded).toHaveBeenCalledWith('device_revoked', expect.any(ApiError));
  });

  it('refresh failing because of the network does NOT end the session', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client } = await signedIn({ events: { onSessionEnded } });
    backend.on('POST /auth/refresh', () => {
      throw new TypeError('offline');
    });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ kind: 'network' });
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('device key invalidated (biometrics changed) -> key_invalidated', async () => {
    const onSessionEnded = jest.fn();
    const { client, keys } = await signedIn({ events: { onSessionEnded } });
    keys.nextSignError = new DeviceKeyError('invalidated', 'changed');
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toBeInstanceOf(DeviceKeyError);
    expect(onSessionEnded).toHaveBeenCalledWith('key_invalidated', expect.any(DeviceKeyError));
  });

  it('user cancels the biometric prompt -> error, session kept', async () => {
    const onSessionEnded = jest.fn();
    const { client, keys } = await signedIn({ events: { onSessionEnded } });
    keys.nextSignError = new DeviceKeyError('canceled', 'cancel');
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ kind: 'canceled' });
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('nothing stored -> signed_out, no network call', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client } = makeServices({ events: { onSessionEnded } });
    await expect(
      client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema }),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(onSessionEnded).toHaveBeenCalledWith('signed_out', expect.any(ApiError));
    expect(backend.requests).toHaveLength(0);
  });

  it('refreshes proactively when the access token is about to expire', async () => {
    let now = 1_000_000;
    const { backend, client } = await signedIn({ now: () => now });
    await client.acceptTokens(tokenPair(1)); // expires in 600 s
    backend.on('POST /auth/refresh', { status: 200, body: tokenPair(2) });
    backend.on('GET /me', { status: 200, body: meView() });
    now += 590_000; // inside the 30 s margin
    await client.request({ method: 'GET', path: '/me', auth: 'bearer', schema: meSchema });
    expect(backend.calls('POST /auth/refresh')).toHaveLength(1);
    expect(backend.calls('GET /me')[0]!.headers.authorization).toContain('access-2');
  });

  it('signed endpoint (DELETE /devices/:id) carries bearer + signature for the exact path', async () => {
    const { backend, client, services } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend.on('DELETE /devices/abc-1', { status: 204 });
    await services.api.removeDevice('abc-1');
    const [req] = backend.calls('DELETE /devices/abc-1');
    expect(req!.headers.authorization).toBe(`Bearer ${tokenPair(1).accessToken}`);
    expect(req!.headers['x-oneauth-signature']).toBeDefined();
    expect(req!.headers['x-oneauth-device-id']).toBe(DEVICE_ID);
  });
});

describe('Phase 4 endpoints', () => {
  const CID = '0193a1b2-0000-7000-8000-0000000000c1';
  const view = {
    id: CID,
    type: 'login_admin',
    requestingApplication: 'oneauth-admin',
    status: 'pending',
    context: { ip: '203.0.113.7', location: 'Unknown location', browser: 'Chrome on Windows' },
    createdAt: '2026-12-08T10:00:00.000Z',
    expiresAt: '2026-12-08T10:02:00.000Z',
    expiresIn: 100,
    remainingAttempts: 3,
  };

  it('login: otp_required and approval_required are both accepted; anything else is invalid', async () => {
    const { backend, services } = makeServices();
    backend.on('POST /auth/login', {
      status: 200,
      body: {
        status: 'approval_required',
        challengeId: CID,
        challengeToken: 't'.repeat(43),
        number: '47',
        expiresIn: 120,
        expiresAt: '2026-12-08T10:02:00.000Z',
        fallback: 'recovery_code',
      },
    });
    backend.on('POST /auth/login', { status: 200, body: { status: 'approval_required', number: '7' } });
    const result = await services.api.login('a@b.co', 'pw');
    expect(result.status).toBe('approval_required');
    await expect(services.api.login('a@b.co', 'pw')).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('respondChallenge: ONE signature in the body over id/decision/number/timestamp/nonce, no header signature', async () => {
    const { backend, client, services, keys } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend.on(`POST /challenges/${CID}/response`, { status: 200, body: { id: CID, status: 'approved' } });
    const before = keys.signCount;
    await services.api.respondChallenge(CID, 'approve', '47');
    expect(keys.signCount - before).toBe(1);
    expect(keys.prompts.at(-1)).toBe('Confirm to approve this sign-in');
    const [req] = backend.calls(`POST /challenges/${CID}/response`);
    expect(req!.headers['x-oneauth-signature']).toBeUndefined();
    expect(req!.headers['x-oneauth-device-id']).toBe(DEVICE_ID);
    const body = req!.body as { decision: string; number: string; signature: string };
    expect(Object.keys(body).sort()).toEqual(['decision', 'number', 'signature']);
    const { challengeResponseMessage } = jest.requireActual('../../../backend/src/challenges/challenge.types');
    const key = createPublicKey({ key: Buffer.from(keys.publicKeySpki!, 'base64'), format: 'der', type: 'spki' });
    expect(
      verifyP256Signature(
        key,
        challengeResponseMessage(CID, 'approve', '47', req!.headers['x-oneauth-timestamp'], req!.headers['x-oneauth-nonce']),
        body.signature,
      ),
    ).toBe(true);
  });

  it('respondChallenge deny / not_me: no number in the body', async () => {
    const { backend, client, services } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend.on(`POST /challenges/${CID}/response`, { status: 200, body: { id: CID, status: 'denied' } });
    await services.api.respondChallenge(CID, 'deny', '47');
    await services.api.respondChallenge(CID, 'not_me');
    const calls = backend.calls(`POST /challenges/${CID}/response`);
    expect(Object.keys(calls[0]!.body as object).sort()).toEqual(['decision', 'signature']);
    expect((calls[1]!.body as { decision: string }).decision).toBe('not_me');
  });

  it('respondChallenge: key invalidated while signing -> session ends, nothing sent', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client, services, keys } = await signedIn({ events: { onSessionEnded } });
    await client.acceptTokens(tokenPair(1));
    keys.nextSignError = new DeviceKeyError('invalidated', 'changed');
    await expect(services.api.respondChallenge(CID, 'approve', '47')).rejects.toBeInstanceOf(DeviceKeyError);
    expect(onSessionEnded).toHaveBeenCalledWith('key_invalidated', expect.any(DeviceKeyError));
    expect(backend.calls(`POST /challenges/${CID}/response`)).toHaveLength(0);
  });

  it('respondChallenge: biometric cancelled -> error, session kept, nothing sent', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client, services, keys } = await signedIn({ events: { onSessionEnded } });
    await client.acceptTokens(tokenPair(1));
    keys.nextSignError = new DeviceKeyError('canceled', 'cancel');
    await expect(services.api.respondChallenge(CID, 'deny')).rejects.toMatchObject({ kind: 'canceled' });
    expect(onSessionEnded).not.toHaveBeenCalled();
    expect(backend.requests).toHaveLength(0);
  });

  it('respondChallenge: no device id -> 401 locally', async () => {
    const { services, client } = makeServices();
    await client.acceptTokens(tokenPair(1));
    await expect(services.api.respondChallenge(CID, 'deny')).rejects.toMatchObject({ status: 401 });
  });

  it('pending / single challenge are bearer-only GETs: no device headers, no biometric prompt, retried on 503', async () => {
    const { backend, client, services, keys } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend
      .on('GET /challenges/pending', { status: 503, body: errorBody(503, 'SERVICE_UNAVAILABLE', 'x') })
      .on('GET /challenges/pending', { status: 200, body: { challenges: [view] } });
    expect((await services.api.pendingChallenges()).challenges).toHaveLength(1);
    expect(backend.calls('GET /challenges/pending')).toHaveLength(2);
    backend.on(`GET /challenges/${CID}`, { status: 200, body: view });
    expect((await services.api.getChallenge(CID)).remainingAttempts).toBe(3);
    for (const req of [...backend.calls('GET /challenges/pending'), ...backend.calls(`GET /challenges/${CID}`)]) {
      expect(req.headers.authorization).toContain('Bearer');
      expect(req.headers['x-oneauth-signature']).toBeUndefined();
      expect(req.headers['x-oneauth-device-id']).toBeUndefined();
      expect(req.headers['x-oneauth-nonce']).toBeUndefined();
    }
    expect(keys.prompts).toEqual([]);
  });

  it('pending: biometric key is never touched, even when the key would fail', async () => {
    const onSessionEnded = jest.fn();
    const { backend, client, services, keys } = await signedIn({ events: { onSessionEnded } });
    await client.acceptTokens(tokenPair(1));
    keys.nextSignError = new DeviceKeyError('canceled', 'cancel');
    backend.on('GET /challenges/pending', { status: 200, body: { challenges: [view] } });
    expect((await services.api.pendingChallenges()).challenges).toHaveLength(1);
    expect(keys.prompts).toEqual([]);
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('challenge-status / cancel send the token in a header (never in the URL), no auth', async () => {
    const { backend, services } = makeServices();
    const token = 'k'.repeat(43);
    backend.on('GET /auth/challenge-status', {
      status: 200,
      body: { status: 'approved', registrationTicket: 'r'.repeat(43), nonce: 'n'.repeat(43), expiresIn: 300 },
    });
    backend.on('DELETE /auth/challenge-status', { status: 200, body: { status: 'cancelled' } });
    expect((await services.api.challengeStatus(token)).status).toBe('approved');
    expect((await services.api.cancelChallenge(token)).status).toBe('cancelled');
    for (const req of backend.requests) {
      expect(req.path).toBe('/auth/challenge-status');
      expect(req.headers['x-oneauth-challenge-token']).toBe(token);
      expect(req.headers.authorization).toBeUndefined();
    }
  });

  it('challenge-status: unknown status value -> invalid_response', async () => {
    const { backend, services } = makeServices();
    backend.on('GET /auth/challenge-status', { status: 200, body: { status: 'teleported' } });
    await expect(services.api.challengeStatus('k'.repeat(43))).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('updatePushToken: signed PATCH with exactly provider + token (or null + null)', async () => {
    const { backend, client, services, keys } = await signedIn();
    await client.acceptTokens(tokenPair(1));
    backend.on('PATCH /devices/me/push-token', { status: 204 });
    await services.api.updatePushToken('fcm', 'f'.repeat(140));
    await services.api.updatePushToken(null, null);
    const calls = backend.calls('PATCH /devices/me/push-token');
    expect(calls[0]!.body).toEqual({ pushProvider: 'fcm', pushToken: 'f'.repeat(140) });
    expect(calls[1]!.body).toEqual({ pushProvider: null, pushToken: null });
    expect(calls[0]!.headers['x-oneauth-signature']).toBeDefined();
    expect(keys.prompts).toContain('Confirm to turn on sign-in notifications');
  });
});
