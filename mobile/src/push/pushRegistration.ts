import type { AuthApi } from '../api/endpoints';
import { logger } from '../security/logger';
import type { DevicePushToken, PushPlatform } from './pushPlatform';

/**
 * Keeps the server's copy of this device's push token current
 * (PATCH /devices/me/push-token, device-signed = one biometric prompt).
 * The last token the server accepted is remembered in secure storage, so the
 * PATCH (and its prompt) happens only when the token really changed.
 * Tokens are never logged.
 */
export interface SentTokenStore {
  getSentPushToken(): Promise<string | null>;
  setSentPushToken(value: string): Promise<void>;
}

export type PushSyncResult =
  'unsupported' | 'permission_denied' | 'unchanged' | 'updated' | 'failed';

export function tokenKey(token: DevicePushToken): string {
  return `${token.provider}:${token.token}`;
}

/** Ask for permission only when the OS has not been asked yet. */
export async function ensurePushPermission(
  platform: PushPlatform,
): Promise<boolean> {
  if (!platform.supported) return false;
  try {
    await platform.ensureChannel();
    let permission = await platform.getPermission();
    if (permission === 'undetermined')
      permission = await platform.requestPermission();
    return permission === 'granted';
  } catch (error) {
    logger.warn('Push permission check failed', {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return false;
  }
}

/** Sends `token` (or the current one) if the server does not have it yet. */
export async function syncPushToken(deps: {
  platform: PushPlatform;
  api: Pick<AuthApi, 'updatePushToken'>;
  store: SentTokenStore;
  token?: DevicePushToken;
  /** Skip the permission prompt (token-change events). */
  askPermission?: boolean;
}): Promise<PushSyncResult> {
  const { platform, api, store } = deps;
  if (!platform.supported) return 'unsupported';
  try {
    if (!deps.token) {
      const granted =
        deps.askPermission === false
          ? (await platform.getPermission()) === 'granted'
          : await ensurePushPermission(platform);
      if (!granted) return 'permission_denied';
    }
    const token = deps.token ?? (await platform.getToken());
    const key = tokenKey(token);
    if ((await store.getSentPushToken()) === key) return 'unchanged';
    await api.updatePushToken(token.provider, token.token);
    await store.setSentPushToken(key);
    logger.info('Push token updated', { provider: token.provider });
    return 'updated';
  } catch (error) {
    // Approvals still work without push (pull list); try again next start.
    logger.warn('Push token sync failed', {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return 'failed';
  }
}

/**
 * Token to send WITH device registration (POST /devices), so a new phone
 * needs no extra signed PATCH. Asks for permission; never throws.
 */
export async function pushTokenForRegistration(
  platform: PushPlatform,
): Promise<DevicePushToken | null> {
  if (!(await ensurePushPermission(platform))) return null;
  try {
    return await platform.getToken();
  } catch (error) {
    logger.warn('Could not get a push token', {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return null;
  }
}
