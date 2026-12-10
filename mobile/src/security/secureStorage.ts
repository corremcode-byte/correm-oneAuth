import * as SecureStore from 'expo-secure-store';

/**
 * The only module that touches expo-secure-store (Keychain on iOS,
 * Keystore-encrypted storage on Android, doc 6.2 / 9.1).
 * - Accessibility WHEN_UNLOCKED_THIS_DEVICE_ONLY: readable only while the
 *   phone is unlocked, never synced/migrated to another device.
 * - iOS keeps Keychain items after uninstall/reinstall [V R59]: on the first
 *   launch of a NEW install everything is wiped (see `wipeIfNewInstall`).
 */
export const STORAGE_KEYS = {
  refreshToken: 'oneauth.session.refresh_token',
  deviceId: 'oneauth.session.device_id',
  settings: 'oneauth.settings.v1',
  installMarker: 'oneauth.install.marker',
  /** Phase 3: base64 AES-256 key of the authenticator vault (doc 6.2). */
  vaultKey: 'oneauth.vault.key.v1',
  /** Phase 4: last push token sent to the server ("provider:token"). */
  pushToken: 'oneauth.session.push_token',
  /** Phase 5: base64 random backup key (BK) while backup is on (doc 4.7). */
  backupKey: 'oneauth.backup.key.v1',
  /** Phase 5: backup settings JSON (wrapped key, KDF params, last version). No passphrase. */
  backupState: 'oneauth.backup.state.v1',
  /** Phase 7: this device's server-side attestation result ("passed", "failed", ...). */
  integrityStatus: 'oneauth.session.integrity_status',
} as const;

/**
 * Cleared on sign-out / revoked device. The backup key belongs to the
 * account: a different account signing in on this phone must not upload
 * with it. After signing in again, restoring the backup turns it back on.
 */
const SESSION_KEYS = [
  STORAGE_KEYS.refreshToken,
  STORAGE_KEYS.deviceId,
  STORAGE_KEYS.pushToken,
  STORAGE_KEYS.backupKey,
  STORAGE_KEYS.backupState,
  STORAGE_KEYS.integrityStatus,
];

export interface KeyValueBackend {
  getItemAsync(key: string, options?: SecureStore.SecureStoreOptions): Promise<string | null>;
  setItemAsync(
    key: string,
    value: string,
    options?: SecureStore.SecureStoreOptions,
  ): Promise<void>;
  deleteItemAsync(key: string, options?: SecureStore.SecureStoreOptions): Promise<void>;
}

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export class SecureStorage {
  constructor(private readonly backend: KeyValueBackend = SecureStore) {}

  private get(key: string): Promise<string | null> {
    return this.backend.getItemAsync(key, OPTIONS);
  }

  private set(key: string, value: string): Promise<void> {
    return this.backend.setItemAsync(key, value, OPTIONS);
  }

  private delete(key: string): Promise<void> {
    return this.backend.deleteItemAsync(key, OPTIONS);
  }

  getRefreshToken(): Promise<string | null> {
    return this.get(STORAGE_KEYS.refreshToken);
  }

  setRefreshToken(token: string): Promise<void> {
    return this.set(STORAGE_KEYS.refreshToken, token);
  }

  getDeviceId(): Promise<string | null> {
    return this.get(STORAGE_KEYS.deviceId);
  }

  setDeviceId(id: string): Promise<void> {
    return this.set(STORAGE_KEYS.deviceId, id);
  }

  loadSettings(): Promise<string | null> {
    return this.get(STORAGE_KEYS.settings);
  }

  saveSettings(json: string): Promise<void> {
    return this.set(STORAGE_KEYS.settings, json);
  }

  /** Vault key (base64). Kept on sign-out: local codes belong to the user. */
  getVaultKey(): Promise<string | null> {
    return this.get(STORAGE_KEYS.vaultKey);
  }

  setVaultKey(base64Key: string): Promise<void> {
    return this.set(STORAGE_KEYS.vaultKey, base64Key);
  }

  deleteVaultKey(): Promise<void> {
    return this.delete(STORAGE_KEYS.vaultKey);
  }

  /** Push token the server already has (skip a signed PATCH when equal). */
  getSentPushToken(): Promise<string | null> {
    return this.get(STORAGE_KEYS.pushToken);
  }

  setSentPushToken(value: string): Promise<void> {
    return this.set(STORAGE_KEYS.pushToken, value);
  }

  /** Phase 5: backup key (base64) — kept only while backup is on. */
  getBackupKey(): Promise<string | null> {
    return this.get(STORAGE_KEYS.backupKey);
  }

  setBackupKey(base64Key: string): Promise<void> {
    return this.set(STORAGE_KEYS.backupKey, base64Key);
  }

  getBackupState(): Promise<string | null> {
    return this.get(STORAGE_KEYS.backupState);
  }

  setBackupState(json: string): Promise<void> {
    return this.set(STORAGE_KEYS.backupState, json);
  }

  /** Phase 7: attestation result the server stored for this device. */
  getIntegrityStatus(): Promise<string | null> {
    return this.get(STORAGE_KEYS.integrityStatus);
  }

  setIntegrityStatus(status: string): Promise<void> {
    return this.set(STORAGE_KEYS.integrityStatus, status);
  }

  /** Turns backup off on this phone (the server copy is deleted separately). */
  async clearBackup(): Promise<void> {
    await Promise.all([
      this.delete(STORAGE_KEYS.backupKey),
      this.delete(STORAGE_KEYS.backupState),
    ]);
  }

  /** Sign-out / revoked device: drop the session (settings stay). */
  async clearSession(): Promise<void> {
    await Promise.all(SESSION_KEYS.map((k) => this.delete(k)));
  }

  async wipeAll(): Promise<void> {
    await Promise.all(Object.values(STORAGE_KEYS).map((k) => this.delete(k)));
  }

  /**
   * `installId` identifies THIS installation (expo-application install time:
   * on iOS the creation time of the app's Documents folder, which a reinstall
   * recreates; on Android firstInstallTime). If the stored marker differs,
   * this is a fresh install over leftover Keychain items: wipe everything and
   * let the caller delete the device key. Returns true when it wiped (also
   * on the very first launch, where the wipe is a harmless no-op).
   */
  async wipeIfNewInstall(installId: string): Promise<boolean> {
    const marker = await this.get(STORAGE_KEYS.installMarker);
    if (marker === installId) return false;
    await this.wipeAll();
    await this.set(STORAGE_KEYS.installMarker, installId);
    return true;
  }
}
