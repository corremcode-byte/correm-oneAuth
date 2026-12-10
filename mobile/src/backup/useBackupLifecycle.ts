import { useEffect } from 'react';
import { services } from '../services/app';
import { useAppStatusStore } from '../stores/appStatusStore';

/**
 * Auto-backup runs only while signed in (doc 4.7 "backup updates
 * automatically after each change"). Coming back online retries a waiting
 * upload. Sign-out / session end stops it and forgets its memory state.
 */
export function useBackupLifecycle(signedIn: boolean): void {
  const online = useAppStatusStore((s) => s.online);

  useEffect(() => {
    const backup = services().backup;
    if (!backup || !signedIn) return undefined;
    void backup.start();
    return () => backup.stop();
  }, [signedIn]);

  useEffect(() => {
    if (signedIn && online) services().backup?.retryPending();
  }, [signedIn, online]);
}
