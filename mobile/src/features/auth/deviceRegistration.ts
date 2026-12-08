import type { ApiClient } from '../../api/client';
import type { AuthApi, KeyHardwareLevel, Platform } from '../../api/endpoints';
import type { DeviceRegistrationRequired } from '../../api/schemas';
import { registrationMessage, utf8ToBase64 } from '../../api/signing';
import { logger } from '../../security/logger';

/**
 * Abstraction over the hardware device key (modules/device-key). The app uses
 * the native implementation; tests and the smoke script use a software P-256
 * key (test/fakes/softwareDeviceKey.ts). The private key never reaches JS in
 * the native implementation.
 */
export interface DeviceKeyProvider {
  generateKey(): Promise<{ publicKey: string; hardwareLevel: KeyHardwareLevel }>;
  getPublicKey(): Promise<string | null>;
  sign(base64Message: string, promptText: string): Promise<string>;
  deleteKey(): Promise<void>;
  getHardwareLevel(): Promise<KeyHardwareLevel | null>;
}

export interface DeviceInfo {
  platform: Platform;
  appVersion: string;
  model?: string;
  osVersion?: string;
  displayName?: string;
}

export interface DeviceIdStore {
  setDeviceId(id: string): Promise<void>;
  /** Phase 4: remember the push token sent with the registration. */
  setSentPushToken?(value: string): Promise<void>;
}

export const REGISTRATION_PROMPT = 'Confirm to register this device';

const APP_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

function clip(value: string | undefined, max: number): string | undefined {
  const v = value?.trim();
  return v ? v.slice(0, max) : undefined;
}

/**
 * Doc 4.3: create the P-256 key in secure hardware, sign the server nonce,
 * POST /devices, keep the tokens. A failed registration deletes the new key
 * so no orphan key stays behind.
 */
export async function registerThisDevice(deps: {
  api: AuthApi;
  client: ApiClient;
  keys: DeviceKeyProvider;
  info: DeviceInfo;
  storage: DeviceIdStore;
  ticket: Pick<DeviceRegistrationRequired, 'registrationTicket' | 'nonce'>;
  /** Phase 4: FCM / APNs token sent with the registration (no extra prompt). */
  push?: { provider: 'fcm' | 'apns'; token: string } | null;
}): Promise<{ deviceId: string; recoveryCodes?: string[] }> {
  const { api, client, keys, info, storage, ticket } = deps;
  const push = deps.push && deps.push.token.length >= 10 ? deps.push : null;
  const { publicKey, hardwareLevel } = await keys.generateKey();
  try {
    const signature = await keys.sign(
      utf8ToBase64(registrationMessage(ticket.nonce)),
      REGISTRATION_PROMPT,
    );
    const result = await api.registerDevice({
      registrationTicket: ticket.registrationTicket,
      publicKey,
      signature,
      platform: info.platform,
      keyHardwareLevel: hardwareLevel,
      model: clip(info.model, 100),
      osVersion: clip(info.osVersion, 50),
      appVersion: APP_VERSION.test(info.appVersion) ? info.appVersion : undefined,
      displayName: clip(info.displayName, 100),
      ...(push ? { pushProvider: push.provider, pushToken: push.token } : {}),
    });
    await storage.setDeviceId(result.device.id);
    if (push) {
      await storage
        .setSentPushToken?.(`${push.provider}:${push.token}`)
        .catch(() => undefined);
    }
    await client.acceptTokens(result.tokens);
    return {
      deviceId: result.device.id,
      ...(result.recoveryCodes ? { recoveryCodes: result.recoveryCodes } : {}),
    };
  } catch (error) {
    await keys.deleteKey().catch(() => {
      logger.warn('Could not delete the device key after a failed registration');
    });
    throw error;
  }
}
