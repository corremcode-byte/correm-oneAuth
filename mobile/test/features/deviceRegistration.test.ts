/**
 * @jest-environment node
 */
import { createPublicKey } from 'node:crypto';
import {
  registrationMessage as backendRegistrationMessage,
  verifyP256Signature,
} from '../../../backend/src/devices/public-key';
import { registerDeviceSchema } from '../../../backend/src/devices/devices.schemas';
import { registerThisDevice, REGISTRATION_PROMPT } from '../../src/features/auth/deviceRegistration';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';
import { deviceView, errorBody, makeServices, tokenPair } from '../helpers/fakeBackend';

const NONCE = 'server-nonce-abcdefghijklmnopqrstuvwxyz012345';
const TICKET = 'T'.repeat(43);

describe('registerThisDevice', () => {
  it('generates a key, signs the nonce, POSTs a body the BACKEND schema accepts, stores tokens', async () => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', {
      status: 201,
      body: { device: deviceView(), tokens: tokenPair(1), recoveryCodes: ['AAAAA-BBBBB'] },
    });
    const result = await registerThisDevice({
      api: ctx.services.api,
      client: ctx.client,
      keys: ctx.keys,
      info: { ...ctx.services.deviceInfo, model: 'M'.repeat(150) },
      storage: ctx.storage,
      ticket: { registrationTicket: TICKET, nonce: NONCE },
    });

    expect(result).toEqual({
      deviceId: deviceView().id,
      attestationStatus: deviceView().attestationStatus,
      recoveryCodes: ['AAAAA-BBBBB'],
    });
    const [req] = ctx.backend.calls('POST /devices');
    const body = req!.body as Record<string, string>;
    // Strict backend schema (unknown fields -> 400) accepts the exact body.
    expect(registerDeviceSchema.safeParse(body).success).toBe(true);
    expect(body.model).toHaveLength(100);
    expect(body.keyHardwareLevel).toBe('strongbox');
    expect(body.platform).toBe('android');
    expect(body).not.toHaveProperty('pushToken');
    // Signature over the registration message verifies with the backend code.
    const key = createPublicKey({ key: Buffer.from(body.publicKey!, 'base64'), format: 'der', type: 'spki' });
    expect(verifyP256Signature(key, backendRegistrationMessage(NONCE), body.signature!)).toBe(true);
    expect(ctx.keys.prompts).toEqual([REGISTRATION_PROMPT]);
    // Session stored.
    expect(await ctx.storage.getDeviceId()).toBe(deviceView().id);
    expect(await ctx.storage.getRefreshToken()).toBe(tokenPair(1).refreshToken);
    expect(ctx.client.hasAccessToken()).toBe(true);
  });

  it.each([
    [426, 'APP_UPDATE_REQUIRED'],
    [400, 'REGISTRATION_TICKET_INVALID'],
    [501, 'APPROVAL_NOT_AVAILABLE'],
    [409, 'MAX_DEVICES_REACHED'],
  ])('server refuses (%i %s): error surfaces and the new key is deleted', async (status, code) => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', { status, body: errorBody(status, code, 'no') });
    await expect(
      registerThisDevice({
        api: ctx.services.api,
        client: ctx.client,
        keys: ctx.keys,
        info: ctx.services.deviceInfo,
        storage: ctx.storage,
        ticket: { registrationTicket: TICKET, nonce: NONCE },
      }),
    ).rejects.toMatchObject({ code });
    expect(await ctx.keys.getPublicKey()).toBeNull();
    expect(await ctx.storage.getRefreshToken()).toBeNull();
  });

  it('user cancels the biometric prompt: nothing is sent, key removed', async () => {
    const ctx = makeServices();
    ctx.keys.nextSignError = new DeviceKeyError('canceled', 'cancel');
    await expect(
      registerThisDevice({
        api: ctx.services.api,
        client: ctx.client,
        keys: ctx.keys,
        info: ctx.services.deviceInfo,
        storage: ctx.storage,
        ticket: { registrationTicket: TICKET, nonce: NONCE },
      }),
    ).rejects.toMatchObject({ kind: 'canceled' });
    expect(ctx.backend.requests).toHaveLength(0);
    expect(await ctx.keys.getPublicKey()).toBeNull();
  });

  it('drops an app version the backend would reject', async () => {
    const ctx = makeServices();
    ctx.backend.on('POST /devices', { status: 201, body: { device: deviceView(), tokens: tokenPair(1) } });
    await registerThisDevice({
      api: ctx.services.api,
      client: ctx.client,
      keys: ctx.keys,
      info: { ...ctx.services.deviceInfo, appVersion: '1.0.0-beta' },
      storage: ctx.storage,
      ticket: { registrationTicket: TICKET, nonce: NONCE },
    });
    expect(ctx.backend.calls('POST /devices')[0]!.body).not.toHaveProperty('appVersion');
  });
});
