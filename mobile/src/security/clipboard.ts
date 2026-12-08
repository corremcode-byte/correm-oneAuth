import * as Clipboard from 'expo-clipboard';

/** Doc 9.6: clipboard auto-clear after ~30 s. */
export const CLIPBOARD_CLEAR_SECONDS = 30;

let pendingTimer: ReturnType<typeof setTimeout> | null = null;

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
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    void (async () => {
      try {
        const current = await Clipboard.getStringAsync();
        if (current === text) await Clipboard.setStringAsync('');
      } catch {
        // Clipboard access can fail in the background; nothing to do.
      }
    })();
  }, seconds * 1000);
}
