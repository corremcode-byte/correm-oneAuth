import * as SecureStore from 'expo-secure-store';
import { SecureStorage, STORAGE_KEYS } from '../../src/security/secureStorage';
import { memoryBackend } from '../helpers/fakeBackend';

describe('SecureStorage', () => {
  it('uses WHEN_UNLOCKED_THIS_DEVICE_ONLY for every access (expo-secure-store)', async () => {
    const storage = new SecureStorage();
    await storage.setRefreshToken('r'.repeat(43));
    await storage.getRefreshToken();
    await storage.clearSession();
    const opts = { keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' };
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(STORAGE_KEYS.refreshToken, 'r'.repeat(43), opts);
    expect(SecureStore.getItemAsync).toHaveBeenCalledWith(STORAGE_KEYS.refreshToken, opts);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(STORAGE_KEYS.refreshToken, opts);
  });

  it('keys only use characters expo-secure-store accepts', () => {
    for (const key of Object.values(STORAGE_KEYS)) {
      expect(key).toMatch(/^[A-Za-z0-9._-]+$/);
    }
  });

  it('clearSession drops the session but keeps settings', async () => {
    const kv = memoryBackend();
    const storage = new SecureStorage(kv);
    await storage.setRefreshToken('rt');
    await storage.setDeviceId('dev');
    await storage.saveSettings('{"theme":"dark"}');
    await storage.clearSession();
    expect(await storage.getRefreshToken()).toBeNull();
    expect(await storage.getDeviceId()).toBeNull();
    expect(await storage.loadSettings()).toBe('{"theme":"dark"}');
  });

  describe('wipeIfNewInstall (iOS Keychain leftovers)', () => {
    it('first launch: wipes leftovers and writes the marker', async () => {
      const kv = memoryBackend();
      kv.data.set(STORAGE_KEYS.refreshToken, 'old-install-token');
      kv.data.set(STORAGE_KEYS.deviceId, 'old-device');
      const storage = new SecureStorage(kv);
      expect(await storage.wipeIfNewInstall('ios:1')).toBe(true);
      expect(await storage.getRefreshToken()).toBeNull();
      expect(await storage.getDeviceId()).toBeNull();
      expect(kv.data.get(STORAGE_KEYS.installMarker)).toBe('ios:1');
    });

    it('same install: keeps everything', async () => {
      const kv = memoryBackend();
      const storage = new SecureStorage(kv);
      await storage.wipeIfNewInstall('ios:1');
      await storage.setRefreshToken('rt');
      expect(await storage.wipeIfNewInstall('ios:1')).toBe(false);
      expect(await storage.getRefreshToken()).toBe('rt');
    });

    it('reinstall (new install id): wipes', async () => {
      const kv = memoryBackend();
      const storage = new SecureStorage(kv);
      await storage.wipeIfNewInstall('ios:1');
      await storage.setRefreshToken('rt');
      expect(await storage.wipeIfNewInstall('ios:2')).toBe(true);
      expect(await storage.getRefreshToken()).toBeNull();
    });
  });
});
