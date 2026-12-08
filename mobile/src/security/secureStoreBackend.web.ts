import type { KeyValueBackend } from './secureStorage';

/**
 * WEB PREVIEW ONLY — NOT SECURE. expo-secure-store has no web
 * implementation; this localStorage fallback exists only so the UI can be
 * exercised in a browser (Playwright). Production builds refuse to run on
 * web (see src/config/webPreview.ts), and the app shows a permanent
 * "WEB PREVIEW - not secure" banner.
 */
const PREFIX = 'oneauth.web-preview.secure.';

function storage(): Storage | undefined {
  return globalThis.localStorage;
}

export const secureStoreBackend: KeyValueBackend = {
  async getItemAsync(key) {
    return storage()?.getItem(PREFIX + key) ?? null;
  },
  async setItemAsync(key, value) {
    storage()?.setItem(PREFIX + key, value);
  },
  async deleteItemAsync(key) {
    storage()?.removeItem(PREFIX + key);
  },
};
