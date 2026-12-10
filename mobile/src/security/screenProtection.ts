import { enableAppSwitcherProtectionAsync, usePreventScreenCapture } from 'expo-screen-capture';

/**
 * Blocks screenshots / screen recording (Android FLAG_SECURE, iOS secure
 * overlay) while the calling screen is mounted (doc 9.6: code and recovery
 * screens). Each screen passes its own key so overlapping screens do not
 * re-enable capture for each other.
 */
export function useSensitiveScreen(key: string): void {
  usePreventScreenCapture(key);
}

/**
 * Phase 7 (MASVS-PLATFORM): iOS app-switcher / background snapshot
 * protection for the WHOLE app (blur overlay while inactive). On Android
 * FLAG_SECURE (useSensitiveScreen) already blanks the recent-apps preview of
 * the sensitive screens, and the app-lock overlay covers the rest.
 */
export async function enableAppSwitcherProtection(platform: string): Promise<boolean> {
  if (platform !== 'ios') return false;
  try {
    await enableAppSwitcherProtectionAsync(1);
    return true;
  } catch {
    return false;
  }
}
