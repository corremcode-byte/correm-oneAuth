import { act, renderHook } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AppState, type AppStateStatus } from 'react-native';
import { AppConfigError, parseEnv } from '../src/config/env';
import { useAppLockLifecycle } from '../src/hooks/useAppLockLifecycle';
import { authenticate, getLockCapability } from '../src/security/biometrics';
import { toDeviceKeyError } from '../src/security/deviceKeyErrors';
import { isOnlineState } from '../src/services/network';
import { useLockStore } from '../src/stores/lockStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '../src/stores/settingsStore';

describe('env', () => {
  it('parses and trims the base URL', () => {
    expect(parseEnv({ EXPO_PUBLIC_API_BASE_URL: 'http://192.168.1.10:4710/' })).toEqual({
      apiBaseUrl: 'http://192.168.1.10:4710',
      appEnv: 'development',
      apiTimeoutMs: 15000,
    });
  });

  it.each([
    [{}, 'EXPO_PUBLIC_API_BASE_URL'],
    [{ EXPO_PUBLIC_API_BASE_URL: 'ftp://x' }, 'EXPO_PUBLIC_API_BASE_URL'],
    [{ EXPO_PUBLIC_API_BASE_URL: 'http://x', EXPO_PUBLIC_APP_ENV: 'staging' }, 'appEnv'],
    [{ EXPO_PUBLIC_API_BASE_URL: 'http://x', EXPO_PUBLIC_APP_ENV: 'production' }, 'https in production'],
    [{ EXPO_PUBLIC_API_BASE_URL: 'http://x', EXPO_PUBLIC_API_TIMEOUT_MS: '5' }, 'apiTimeoutMs'],
  ])('rejects %j', (raw, fragment) => {
    expect(() => parseEnv(raw)).toThrow(AppConfigError);
    expect(() => parseEnv(raw)).toThrow(fragment);
  });
});

describe('network', () => {
  it.each([
    [{ isConnected: true, isInternetReachable: true }, true],
    [{ isConnected: false, isInternetReachable: null }, false],
    [{ isConnected: true, isInternetReachable: false }, false],
    [{ isConnected: null, isInternetReachable: null }, true],
    [{}, true],
  ])('%j -> %s', (state, online) => {
    expect(isOnlineState(state)).toBe(online);
  });
});

describe('biometrics wrapper', () => {
  it('capability', async () => {
    expect(await getLockCapability()).toBe('available');
    (LocalAuthentication.getEnrolledLevelAsync as jest.Mock).mockResolvedValueOnce(0);
    expect(await getLockCapability()).toBe('not_enrolled');
    (LocalAuthentication.getEnrolledLevelAsync as jest.Mock).mockResolvedValueOnce(0);
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValueOnce(false);
    expect(await getLockCapability()).toBe('unsupported');
  });

  it.each([
    ['user_cancel', 'canceled'],
    ['lockout', 'lockout'],
    ['passcode_not_set', 'unavailable'],
    ['unknown', 'failed'],
  ])('error %s -> %s', async (error, reason) => {
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({ success: false, error });
    expect(await authenticate('x')).toEqual({ ok: false, reason });
  });
});

describe('device key error mapping', () => {
  it.each([
    ['ERR_DEVICE_KEY_INVALIDATED', 'invalidated'],
    ['ERR_DEVICE_KEY_USER_CANCELED', 'canceled'],
    ['ERR_DEVICE_KEY_AUTH_UNAVAILABLE', 'auth_unavailable'],
    ['ERR_DEVICE_KEY_HARDWARE_UNAVAILABLE', 'hardware_unavailable'],
    ['ERR_SOMETHING_ELSE', 'failed'],
  ])('%s -> %s', (code, kind) => {
    expect(toDeviceKeyError(Object.assign(new Error('native detail'), { code })).kind).toBe(kind);
  });

  it('never forwards native messages', () => {
    expect(toDeviceKeyError({ code: 'ERR_DEVICE_KEY_FAILED', message: 'secret stuff' }).message).not.toContain('secret');
  });
});

describe('useAppLockLifecycle', () => {
  let listener: ((s: AppStateStatus) => void) | undefined;
  beforeEach(() => {
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, l) => {
      listener = l as (s: AppStateStatus) => void;
      return { remove: jest.fn() } as never;
    });
    useLockStore.setState({ locked: false, backgroundedAt: null });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, hydrated: true });
  });
  afterEach(() => jest.restoreAllMocks());

  it('locks after >= timeout in background; iOS "inactive" (Face ID prompt) is ignored', async () => {
    let now = 0;
    await renderHook(() => useAppLockLifecycle(() => now));
    await act(async () => listener!('inactive'));
    expect(useLockStore.getState().backgroundedAt).toBeNull();
    await act(async () => listener!('background'));
    now = 61_000;
    await act(async () => listener!('active'));
    expect(useLockStore.getState().locked).toBe(true);
  });

  it('short background trip keeps it unlocked', async () => {
    let now = 0;
    await renderHook(() => useAppLockLifecycle(() => now));
    await act(async () => listener!('background'));
    now = 10_000;
    await act(async () => listener!('active'));
    expect(useLockStore.getState().locked).toBe(false);
  });
});
