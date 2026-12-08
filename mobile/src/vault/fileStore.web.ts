import type { VaultFileStore } from './fileStore';

/**
 * WEB PREVIEW ONLY (not secure): expo-file-system has no web
 * implementation, so the vault ciphertext goes to localStorage. The key is
 * in localStorage too (see secureStoreBackend.web.ts), so this protects
 * nothing — it only lets the UI be exercised in a browser. A production
 * build refuses to start on web (src/config/webPreview.ts).
 */
export type { VaultFileStore } from './fileStore';
export const VAULT_FILE_NAME = 'oneauth-vault.v1.json';

export function createFileStore(name: string = VAULT_FILE_NAME): VaultFileStore {
  const key = `oneauth.web-preview.file.${name}`;
  return {
    async read() {
      return globalThis.localStorage?.getItem(key) ?? null;
    },
    async write(contents) {
      globalThis.localStorage?.setItem(key, contents);
    },
    async delete() {
      globalThis.localStorage?.removeItem(key);
    },
  };
}
