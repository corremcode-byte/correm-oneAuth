import * as Clipboard from 'expo-clipboard';
import { AppState, type AppStateStatus } from 'react-native';

/** Doc 9.6: clipboard auto-clear after ~30 s. */
export const CLIPBOARD_CLEAR_SECONDS = 30;

let pendingTimer: ReturnType<typeof setTimeout> | null = null;
/** What we copied and when it must be gone (wall clock, survives suspension). */
let pending: { text: string; expiresAt: number } | null = null;
let appStateSub: { remove(): void } | null = null;
let now: () => number = Date.now;

/** Tests: control the wall clock. */
export function setClipboardClock(clock: () => number): void {
  now = clock;
}

async function clearIfOurs(text: string): Promise<void> {
  try {
    const current = await Clipboard.getStringAsync();
    if (current === text) await Clipboard.setStringAsync('');
  } catch {
    // Clipboard access can fail in the background; nothing to do.
  }
}

function stopWatching(): void {
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  pending = null;
  appStateSub?.remove();
  appStateSub = null;
}

/**
 * Phase 7 (MASVS-STORAGE-2): JS timers do not run while the app is
 * suspended, so the expiry is also checked on every app-state change
 * (going to the background and coming back). Exported for tests.
 */
export async function checkClipboardExpiry(): Promise<void> {
  if (!pending || now() < pending.expiresAt) return;
  const { text } = pending;
  stopWatching();
  await clearIfOurs(text);
}

function onAppState(_state: AppStateStatus): void {
  void checkClipboardExpiry();
}

/**
 * Copies `text` and clears the clipboard after `seconds`, but only if it
 * still holds our value (do not wipe something the user copied since).
 */
export async function copySensitive(
  text: string,
  seconds: number = CLIPBOARD_CLEAR_SECONDS,
): Promise<void> {
  await Clipboard.setStringAsync(text);
  if (pendingTimer) clearTimeout(pendingTimer);
  pending = { text, expiresAt: now() + seconds * 1000 };
  appStateSub ??= AppState.addEventListener('change', onAppState);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const copied = pending?.text;
    stopWatching();
    if (copied !== undefined) void clearIfOurs(copied);
  }, seconds * 1000);
}
