import * as Notifications from 'expo-notifications';
import {
  AndroidImportance,
  AndroidNotificationVisibility,
} from 'expo-notifications';
import { Platform } from 'react-native';
import type { PushProvider } from '../api/endpoints';

/**
 * Everything the app needs from the OS push system, behind one interface so
 * the logic is testable without native code (tests pass a fake).
 *
 * - Android: FCM registration token (native, NOT an Expo push token), a
 *   high-importance "approvals" channel, POST_NOTIFICATIONS runtime
 *   permission on Android 13+ (requestPermissionsAsync asks for it).
 * - iOS: APNs device token, time-sensitive alerts.
 * - Web preview: unsupported (no push); the Approvals tab offers a
 *   "simulate incoming request" button instead.
 */
export type PushPermission = 'granted' | 'denied' | 'undetermined';

export interface DevicePushToken {
  provider: PushProvider;
  token: string;
}

/** A notification the user tapped, or one that arrived in the foreground. */
export interface PushEvent {
  /** OS notification id, used to handle each tap only once. */
  id: string;
  challengeId: string | null;
}

export interface PushPlatform {
  readonly supported: boolean;
  configureForeground(): void;
  ensureChannel(): Promise<void>;
  getPermission(): Promise<PushPermission>;
  requestPermission(): Promise<PushPermission>;
  getToken(): Promise<DevicePushToken>;
  onTokenChange(listener: (token: DevicePushToken) => void): () => void;
  onTap(listener: (event: PushEvent) => void): () => void;
  onForeground(listener: (event: PushEvent) => void): () => void;
  /** The tap that launched / resumed the app (cold start), if any. */
  lastTap(): Promise<PushEvent | null>;
}

/** Android channel id; MUST equal backend ANDROID_APPROVAL_CHANNEL. */
export const APPROVAL_CHANNEL_ID = 'approvals';

/** `data.challengeId` of an approval push (backend buildFcmMessage / APNs). */
export function challengeIdFromData(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (record.kind !== undefined && record.kind !== 'approval') return null;
  const id = record.challengeId;
  return typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : null;
}

function toEvent(notification: Notifications.Notification): PushEvent {
  return {
    id: notification.request.identifier,
    challengeId: challengeIdFromData(notification.request.content.data),
  };
}

function toPermission(status: string): PushPermission {
  return status === 'granted'
    ? 'granted'
    : status === 'denied'
      ? 'denied'
      : 'undetermined';
}

function toToken(token: Notifications.DevicePushToken): DevicePushToken {
  if (typeof token.data !== 'string' || token.data.length === 0) {
    throw new Error('The push service returned no token');
  }
  return { provider: token.type === 'ios' ? 'apns' : 'fcm', token: token.data };
}

export const expoPushPlatform: PushPlatform = {
  supported: Platform.OS === 'android' || Platform.OS === 'ios',

  configureForeground() {
    // Show approval requests even while the app is open.
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  },

  async ensureChannel() {
    if (Platform.OS !== 'android') return;
    await Notifications.setNotificationChannelAsync(APPROVAL_CHANNEL_ID, {
      name: 'Sign-in approvals',
      description:
        'Requests to approve a sign-in. They expire after 2 minutes.',
      importance: AndroidImportance.MAX,
      lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
      vibrationPattern: [0, 250, 250, 250],
      enableVibrate: true,
      showBadge: true,
    });
  },

  async getPermission() {
    return toPermission((await Notifications.getPermissionsAsync()).status);
  },

  async requestPermission() {
    const result = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true, allowBadge: false },
    });
    return toPermission(result.status);
  },

  async getToken() {
    return toToken(await Notifications.getDevicePushTokenAsync());
  },

  onTokenChange(listener) {
    const sub = Notifications.addPushTokenListener((token) => {
      try {
        listener(toToken(token));
      } catch {
        // Ignore an empty token; the next start fetches it again.
      }
    });
    return () => sub.remove();
  },

  onTap(listener) {
    const sub = Notifications.addNotificationResponseReceivedListener((r) =>
      listener(toEvent(r.notification)),
    );
    return () => sub.remove();
  },

  onForeground(listener) {
    const sub = Notifications.addNotificationReceivedListener((n) =>
      listener(toEvent(n)),
    );
    return () => sub.remove();
  },

  async lastTap() {
    const response = await Notifications.getLastNotificationResponseAsync();
    return response ? toEvent(response.notification) : null;
  },
};

/** Web preview / tests without push. */
export const unsupportedPushPlatform: PushPlatform = {
  supported: false,
  configureForeground: () => undefined,
  ensureChannel: async () => undefined,
  getPermission: async () => 'denied',
  requestPermission: async () => 'denied',
  getToken: async () => {
    throw new Error('Push is not supported here');
  },
  onTokenChange: () => () => undefined,
  onTap: () => () => undefined,
  onForeground: () => () => undefined,
  lastTap: async () => null,
};
