import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { ApiClient, type SessionEndReason } from '../api/client';
import { createAuthApi, type AuthApi } from '../api/endpoints';
import { getEnv } from '../config/env';
import type {
  DeviceInfo,
  DeviceKeyProvider,
} from '../features/auth/deviceRegistration';
import { expoPushPlatform, type PushPlatform } from '../push/pushPlatform';
import { logger } from '../security/logger';
import { nativeDeviceKey } from '../security/nativeDeviceKey';
import { SecureStorage } from '../security/secureStorage';
import { secureStoreBackend } from '../security/secureStoreBackend';
import { expoAead } from '../vault/aead';
import { createFileStore } from '../vault/fileStore';
import { VaultService } from '../vault/VaultService';
import { useAppStatusStore } from '../stores/appStatusStore';
import { useApprovalsStore } from '../stores/approvalsStore';
import { useAuthStore } from '../stores/authStore';
import { useSettingsStore } from '../stores/settingsStore';
import { probeOnline } from './network';

/**
 * Composition root: the single ApiClient / AuthApi / SecureStorage / device
 * key used by the screens. Screens import `services()`; tests replace it
 * with `setServices()` (fakes, no native modules).
 */
export interface AppServices {
  client: ApiClient;
  api: AuthApi;
  storage: SecureStorage;
  keys: DeviceKeyProvider;
  deviceInfo: DeviceInfo;
  /** Phase 3: encrypted authenticator vault (local + signed-in mode). */
  vault: VaultService;
  /** Phase 4: OS push (FCM / APNs). Missing = no push (pull only). */
  push?: PushPlatform;
}

let current: AppServices | null = null;

export function services(): AppServices {
  current ??= createDefaultServices();
  return current;
}

export function setServices(next: AppServices | null): void {
  current = next;
}

export function appVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
}

function createDefaultServices(): AppServices {
  const env = getEnv();
  const storage = new SecureStorage(secureStoreBackend);
  const keys = nativeDeviceKey;
  const vault = new VaultService({
    keys: storage,
    files: createFileStore(),
    aead: expoAead,
    randomBytes: (n) => Crypto.getRandomBytes(n),
  });
  const client = new ApiClient({
    baseUrl: env.apiBaseUrl,
    timeoutMs: env.apiTimeoutMs,
    appVersion: appVersion(),
    platform: Platform.OS,
    tokenStore: storage,
    device: storage,
    signer: keys,
    randomBytes: (n) => Crypto.getRandomBytes(n),
    connectivity: { isOnline: probeOnline },
    events: sessionEvents(storage, keys),
    refreshPrompt: 'Confirm it is you to continue',
  });
  return {
    client,
    api: createAuthApi(client),
    storage,
    keys,
    deviceInfo: {
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      appVersion: appVersion(),
      model: Device.modelName ?? undefined,
      osVersion: Device.osVersion ?? undefined,
      displayName: Device.deviceName ?? Device.modelName ?? undefined,
    },
    vault,
    push: expoPushPlatform,
  };
}

/** Wires ApiClient events to the stores and wipes local state when needed. */
export function sessionEvents(
  storage: Pick<SecureStorage, 'clearSession'>,
  keys: Pick<DeviceKeyProvider, 'deleteKey'>,
) {
  return {
    onSessionEnded: (reason: SessionEndReason) => {
      logger.info('Session ended', { reason });
      void wipeLocalSession(storage, keys).finally(() => {
        useApprovalsStore.getState().reset();
        useAuthStore.getState().endSession(reason);
      });
    },
    onUpdateRequired: () =>
      useAppStatusStore
        .getState()
        .requireUpdate('This version of OneAuth is no longer supported.'),
  };
}

export async function wipeLocalSession(
  storage: Pick<SecureStorage, 'clearSession'>,
  keys: Pick<DeviceKeyProvider, 'deleteKey'>,
): Promise<void> {
  await Promise.allSettled([storage.clearSession(), keys.deleteKey()]);
}

/** Install-specific id (see SecureStorage.wipeIfNewInstall). */
export async function installId(): Promise<string> {
  const time = await Application.getInstallationTimeAsync();
  return `${Platform.OS}:${time.getTime()}`;
}

/**
 * Cold start: wipe Keychain leftovers of a previous install, load settings,
 * decide the initial auth status. Does NOT contact the server (the first
 * bearer call refreshes lazily, after the app lock).
 */
export async function bootstrap(
  s: AppServices = services(),
  getInstallId: () => Promise<string> = installId,
): Promise<void> {
  try {
    const id = await getInstallId();
    if (await s.storage.wipeIfNewInstall(id)) {
      await s.keys.deleteKey().catch(() => undefined);
      // The vault key went with wipeAll; drop the orphaned ciphertext too
      // (iOS keeps Keychain items across reinstalls, files are new anyway).
      await s.vault.wipe().catch(() => undefined);
    }
  } catch (error) {
    logger.warn('Install check failed', error);
  }
  await useSettingsStore.getState().hydrate({
    load: () => s.storage.loadSettings(),
    save: (json) => s.storage.saveSettings(json),
  });
  const [refreshToken, deviceId] = await Promise.all([
    s.storage.getRefreshToken(),
    s.storage.getDeviceId(),
  ]);
  const auth = useAuthStore.getState();
  if (refreshToken && deviceId) {
    auth.completeSignIn({ deviceId });
  } else {
    auth.setStatus('signedOut');
  }
}

/** Sign out: tell the server (best effort), then wipe everything local. */
export async function signOut(s: AppServices = services()): Promise<void> {
  try {
    await s.api.logout();
  } catch (error) {
    logger.info('Logout request failed; wiping locally anyway', {
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
  s.client.clearAccessToken();
  await wipeLocalSession(s.storage, s.keys);
  useApprovalsStore.getState().reset();
  useAuthStore.getState().reset();
}
