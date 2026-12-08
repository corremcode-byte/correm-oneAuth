import { File, Paths } from 'expo-file-system';

/**
 * Where the vault CIPHERTEXT lives (doc 6.2: "encrypted file/SQLite in app
 * storage"). Only opaque text produced by VaultService is ever passed in.
 * The key never touches this store (it is in SecureStore).
 */
export interface VaultFileStore {
  read(): Promise<string | null>;
  /** Atomic replace: write a temp file, then move it over the old one. */
  write(contents: string): Promise<void>;
  delete(): Promise<void>;
}

export const VAULT_FILE_NAME = 'oneauth-vault.v1.json';

/** Native: app sandbox Documents directory (excluded from nothing else). */
export function createFileStore(name: string = VAULT_FILE_NAME): VaultFileStore {
  const target = () => new File(Paths.document, name);
  return {
    async read() {
      const file = target();
      if (!file.exists) return null;
      return file.text();
    },
    async write(contents) {
      const temp = new File(Paths.document, `${name}.tmp`);
      if (temp.exists) temp.delete();
      temp.create();
      await temp.write(contents);
      await temp.move(target(), { overwrite: true });
    },
    async delete() {
      const file = target();
      if (file.exists) file.delete();
      const temp = new File(Paths.document, `${name}.tmp`);
      if (temp.exists) temp.delete();
    },
  };
}
