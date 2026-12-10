import { bootstrap, sessionEvents, signOut, wipeLocalSession } from '../../src/services/app';
import { STORAGE_KEYS } from '../../src/security/secureStorage';
import { useAppStatusStore } from '../../src/stores/appStatusStore';
import { useAuthStore } from '../../src/stores/authStore';
import { useSettingsStore } from '../../src/stores/settingsStore';
import { DEVICE_ID, errorBody, makeServices, tokenPair } from '../helpers/fakeBackend';

beforeEach(() => {
  useAuthStore.setState({ status: 'booting', sessionEnded: null, deviceId: null });
  useAppStatusStore.setState({ updateRequired: null });
});

describe('bootstrap', () => {
  it('new install: wipes Keychain leftovers AND deletes the device key', async () => {
    const ctx = makeServices();
    await ctx.keys.generateKey();
    ctx.kv.data.set(STORAGE_KEYS.refreshToken, 'left-over');
    ctx.kv.data.set(STORAGE_KEYS.deviceId, 'old');
    await bootstrap(ctx.services, async () => 'ios:2');
    expect(await ctx.keys.getPublicKey()).toBeNull();
    expect(await ctx.storage.getRefreshToken()).toBeNull();
    expect(useAuthStore.getState().status).toBe('signedOut');
  });

  it('same install with a stored session -> signedIn (no network call)', async () => {
    const ctx = makeServices();
    ctx.kv.data.set(STORAGE_KEYS.installMarker, 'android:1');
    await ctx.storage.setRefreshToken(tokenPair(1).refreshToken);
    await ctx.storage.setDeviceId(DEVICE_ID);
    await ctx.storage.saveSettings('{"lockTimeoutSeconds":300}');
    await bootstrap(ctx.services, async () => 'android:1');
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedIn', deviceId: DEVICE_ID });
    expect(useSettingsStore.getState().lockTimeoutSeconds).toBe(300);
    expect(ctx.backend.requests).toHaveLength(0);
  });

  it('install check failing does not block start-up', async () => {
    const ctx = makeServices();
    await bootstrap(ctx.services, async () => {
      throw new Error('no install time');
    });
    expect(useAuthStore.getState().status).toBe('signedOut');
  });
});

describe('signOut', () => {
  it('calls /auth/logout and wipes local session + key', async () => {
    const ctx = makeServices();
    await ctx.keys.generateKey();
    await ctx.client.acceptTokens(tokenPair(1));
    await ctx.storage.setDeviceId(DEVICE_ID);
    ctx.backend.on('POST /auth/logout', { status: 204 });
    await signOut(ctx.services);
    expect(ctx.backend.calls('POST /auth/logout')).toHaveLength(1);
    expect(await ctx.storage.getRefreshToken()).toBeNull();
    expect(await ctx.keys.getPublicKey()).toBeNull();
    expect(ctx.client.hasAccessToken()).toBe(false);
    expect(useAuthStore.getState().status).toBe('signedOut');
  });

  it('still wipes locally when the server is unreachable / session already gone', async () => {
    const ctx = makeServices();
    await ctx.keys.generateKey();
    await ctx.client.acceptTokens(tokenPair(1));
    ctx.backend.on('POST /auth/logout', { status: 401, body: errorBody(401, 'UNAUTHENTICATED', 'x') });
    ctx.backend.on('POST /auth/refresh', { status: 401, body: errorBody(401, 'INVALID_GRANT', 'x') });
    await signOut(ctx.services);
    expect(await ctx.storage.getRefreshToken()).toBeNull();
    expect(await ctx.keys.getPublicKey()).toBeNull();
  });

  it('Phase 5: default sign-out keeps the accounts; "erase" wipes them; backup stops either way', async () => {
    for (const eraseAccounts of [false, true]) {
      const ctx = makeServices();
      await ctx.keys.generateKey();
      await ctx.client.acceptTokens(tokenPair(1));
      await ctx.vault.unlock();
      await ctx.vault.commit(
        ctx.vault.stage({
          type: 'totp',
          issuer: 'GitHub',
          accountName: 'alice',
          secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
          counter: 0,
        }),
        { issuer: 'GitHub', accountName: 'alice', iconKey: 'generic' },
      );
      const stop = jest.fn();
      ctx.backend.on('POST /auth/logout', { status: 204 });
      await signOut({ ...ctx.services, backup: { stop } as never }, { eraseAccounts });
      expect(stop).toHaveBeenCalledTimes(1);
      ctx.vault.lock();
      // Erase: file + key gone, so unlock starts a new empty vault.
      await ctx.vault.unlock();
      expect(ctx.vault.listAccounts()).toHaveLength(eraseAccounts ? 0 : 1);
    }
  });
});

describe('session events', () => {
  it('session ended -> wipe + store shows the reason', async () => {
    const ctx = makeServices();
    await ctx.keys.generateKey();
    await ctx.storage.setRefreshToken('rt');
    sessionEvents(ctx.storage, ctx.keys).onSessionEnded('revoked');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(useAuthStore.getState().sessionEnded).toBe('revoked');
    expect(await ctx.storage.getRefreshToken()).toBeNull();
    expect(await ctx.keys.getPublicKey()).toBeNull();
  });

  it('Phase 5: device_revoked -> session wiped AND the accounts vault erased', async () => {
    const ctx = makeServices();
    await ctx.keys.generateKey();
    await ctx.storage.setRefreshToken('rt');
    await ctx.storage.setBackupKey('YmFja3VwLWtleQ==');
    const wipeDeviceData = jest.fn(async () => undefined);
    sessionEvents(ctx.storage, ctx.keys, wipeDeviceData).onSessionEnded('device_revoked');
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
    expect(wipeDeviceData).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().sessionEnded).toBe('device_revoked');
    expect(await ctx.storage.getRefreshToken()).toBeNull();
    expect(await ctx.storage.getBackupKey()).toBeNull();
    expect(await ctx.keys.getPublicKey()).toBeNull();
  });

  it('Phase 5: an ordinary revoke (sign-out elsewhere) keeps the accounts vault', async () => {
    const ctx = makeServices();
    const wipeDeviceData = jest.fn(async () => undefined);
    sessionEvents(ctx.storage, ctx.keys, wipeDeviceData).onSessionEnded('revoked');
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
    expect(wipeDeviceData).not.toHaveBeenCalled();
  });

  it('Phase 5: device_revoked still ends the session when erasing the vault fails', async () => {
    const ctx = makeServices();
    sessionEvents(ctx.storage, ctx.keys, async () => {
      throw new Error('disk busy');
    }).onSessionEnded('device_revoked');
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
    expect(useAuthStore.getState().sessionEnded).toBe('device_revoked');
  });

  it('update required -> app status blocks the app', () => {
    const ctx = makeServices();
    sessionEvents(ctx.storage, ctx.keys).onUpdateRequired();
    expect(useAppStatusStore.getState().updateRequired).not.toBeNull();
  });

  it('wipeLocalSession tolerates a failing key deletion', async () => {
    const ctx = makeServices();
    await ctx.storage.setRefreshToken('rt');
    await wipeLocalSession(ctx.storage, {
      deleteKey: async () => {
        throw new Error('keystore busy');
      },
    });
    expect(await ctx.storage.getRefreshToken()).toBeNull();
  });
});
