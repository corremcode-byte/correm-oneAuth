import { useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useLockStore } from '../stores/lockStore';
import { useSettingsStore } from '../stores/settingsStore';

/**
 * Re-lock after `lockTimeoutSeconds` in the background (doc 4.10 / 9.6).
 * Only 'background' starts the timer: iOS reports 'inactive' while the
 * Face ID / passcode prompt is visible, which must not count.
 */
export function useAppLockLifecycle(now: () => number = Date.now): void {
  useEffect(() => {
    const onChange = (state: AppStateStatus) => {
      const lock = useLockStore.getState();
      if (state === 'background') {
        lock.markBackground(now());
      } else if (state === 'active') {
        const { lockEnabled, lockTimeoutSeconds } = useSettingsStore.getState();
        lock.evaluateForeground(now(), lockTimeoutSeconds, lockEnabled);
      }
    };
    const subscription = AppState.addEventListener('change', onChange);
    return () => subscription.remove();
  }, [now]);
}
