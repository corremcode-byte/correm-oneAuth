import { useEffect } from 'react';
import { logger } from '../security/logger';
import { services } from '../services/app';
import { useApprovalsStore } from '../stores/approvalsStore';
import { unsupportedPushPlatform, type PushEvent } from './pushPlatform';
import { syncPushToken } from './pushRegistration';

/** Each tapped notification opens its request once (taps can be re-delivered). */
const handledTaps = new Set<string>();

export function handlePushTap(event: PushEvent): void {
  if (handledTaps.has(event.id)) return;
  handledTaps.add(event.id);
  if (event.challengeId)
    useApprovalsStore.getState().requestOpen(event.challengeId);
}

/** Test helper. */
export function resetHandledTaps(): void {
  handledTaps.clear();
}

/**
 * Push wiring for a signed-in phone (Phase 4):
 * - taps are recorded while signed in, even while the app lock is shown;
 *   the request opens after unlock ((app)/_layout watches `openRequestId`);
 * - while signed in AND unlocked: Android channel + permission (Android 13+
 *   runtime prompt, asked once), token sent to the server when it changed,
 *   token-change listener, foreground pushes mark the list as stale, and the
 *   tap that cold-started the app is handled.
 */
export function usePushNotifications(
  signedIn: boolean,
  unlocked: boolean,
): void {
  useEffect(() => {
    if (!signedIn) return undefined;
    const platform = services().push ?? unsupportedPushPlatform;
    if (!platform.supported) return undefined;
    platform.configureForeground();
    return platform.onTap(handlePushTap);
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || !unlocked) return undefined;
    const s = services();
    const platform = s.push ?? unsupportedPushPlatform;
    if (!platform.supported) return undefined;

    const offForeground = platform.onForeground((event) => {
      if (event.challengeId) useApprovalsStore.getState().markIncoming();
    });
    const offToken = platform.onTokenChange((token) => {
      void syncPushToken({ platform, api: s.api, store: s.storage, token });
    });
    platform
      .lastTap()
      .then((event) => {
        if (event) handlePushTap(event);
      })
      .catch(() => logger.warn('Could not read the last notification tap'));
    void syncPushToken({ platform, api: s.api, store: s.storage });

    return () => {
      offForeground();
      offToken();
    };
  }, [signedIn, unlocked]);
}
