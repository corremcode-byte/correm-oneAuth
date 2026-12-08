import * as Network from 'expo-network';
import { useAppStatusStore } from '../stores/appStatusStore';

/**
 * Offline detection (expo-network). `isConnected === false` or
 * `isInternetReachable === false` count as offline; unknown (null/undefined)
 * counts as online so a flaky probe never blocks requests.
 */
export function isOnlineState(state: {
  isConnected?: boolean | null;
  isInternetReachable?: boolean | null;
}): boolean {
  if (state.isConnected === false) return false;
  if (state.isInternetReachable === false) return false;
  return true;
}

export async function probeOnline(): Promise<boolean> {
  try {
    return isOnlineState(await Network.getNetworkStateAsync());
  } catch {
    return true;
  }
}

/** Keeps appStatusStore.online up to date. Returns an unsubscribe function. */
export function watchConnectivity(): () => void {
  void probeOnline().then((online) =>
    useAppStatusStore.getState().setOnline(online),
  );
  const subscription = Network.addNetworkStateListener((state) => {
    useAppStatusStore.getState().setOnline(isOnlineState(state));
  });
  return () => subscription.remove();
}
