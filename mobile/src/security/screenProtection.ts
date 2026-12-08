import { usePreventScreenCapture } from 'expo-screen-capture';

/**
 * Blocks screenshots / screen recording (Android FLAG_SECURE, iOS secure
 * overlay) while the calling screen is mounted (doc 9.6: code and recovery
 * screens). Each screen passes its own key so overlapping screens do not
 * re-enable capture for each other.
 */
export function useSensitiveScreen(key: string): void {
  usePreventScreenCapture(key);
}
