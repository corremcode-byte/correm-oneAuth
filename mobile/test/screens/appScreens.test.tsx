import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import * as LocalAuthentication from 'expo-local-authentication';
import { usePreventScreenCapture } from 'expo-screen-capture';
import Index from '../../app/index';
import { redirectSystemPath } from '../../app/+native-intent';
import AccountsScreen from '../../src/screens/AccountsScreen';
import ApprovalsScreen from '../../src/screens/ApprovalsScreen';
import ChangePasswordScreen from '../../src/screens/ChangePasswordScreen';
import DevicesScreen from '../../src/screens/DevicesScreen';
import { LockScreen } from '../../src/screens/LockScreen';
import RecoveryCodesScreen from '../../src/screens/RecoveryCodesScreen';
import SettingsScreen from '../../src/screens/SettingsScreen';
import {
  ConfigErrorScreen,
  DeviceRevokedScreen,
  UpdateRequiredScreen,
} from '../../src/screens/StatusScreens';
import { setServices } from '../../src/services/app';
import { useAppStatusStore } from '../../src/stores/appStatusStore';
import { useAuthStore } from '../../src/stores/authStore';
import { useLockStore } from '../../src/stores/lockStore';
import { useVaultStore } from '../../src/stores/vaultStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '../../src/stores/settingsStore';
import { OfflineBanner } from '../../src/ui/OfflineBanner';
import {
  DEVICE_ID,
  deviceView,
  errorBody,
  FakeBackend,
  makeServices,
  meView,
  tokenPair,
} from '../helpers/fakeBackend';
import { mockRouter } from '../helpers/router';

let ctx: ReturnType<typeof makeServices>;
let backend: FakeBackend;

async function signIn() {
  await ctx.keys.generateKey();
  await ctx.storage.setDeviceId(DEVICE_ID);
  await ctx.client.acceptTokens(tokenPair(1));
  useAuthStore.getState().completeSignIn({ deviceId: DEVICE_ID });
}

beforeEach(() => {
  ctx = makeServices();
  backend = ctx.backend;
  setServices(ctx.services);
  useAuthStore.getState().reset();
  useAppStatusStore.setState({ online: true, updateRequired: null, pendingLink: null });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, hydrated: true });
  useLockStore.setState({ locked: false, backgroundedAt: null });
});

afterEach(() => setServices(null));

describe('Accounts / Approvals (empty states)', () => {
  it('accounts: empty vault state; local-mode banner with sign in', async () => {
    useAuthStore.getState().enterLocalMode();
    useVaultStore.setState({ status: 'ready', accounts: [], error: null, pendingUndo: null });
    await render(<AccountsScreen />);
    expect(screen.getByTestId('accounts-empty')).toHaveTextContent(/No accounts yet/);
    await fireEvent.press(screen.getByTestId('local-sign-in'));
    expect(useAuthStore.getState().status).toBe('signedOut');
    expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in');
  });

  it('approvals: not signed in -> nothing to approve (full Phase 4 tests: approvalScreens.test.tsx)', async () => {
    await render(<ApprovalsScreen />);
    expect(screen.getByTestId('approvals-local')).toHaveTextContent(/Sign in to approve/);
  });
});

describe('SettingsScreen', () => {
  it('loading -> profile loaded', async () => {
    await signIn();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    backend.on('GET /me', async () => {
      await gate;
      return { status: 200, body: meView() };
    });
    await render(<SettingsScreen />);
    expect(screen.getByLabelText('Loading profile')).toBeOnTheScreen();
    await act(async () => release());
    expect(await screen.findByTestId('profile-email')).toHaveTextContent('alice@example.com', { exact: false });
    expect(screen.getByTestId('profile-codes')).toHaveTextContent('10', { exact: false });
  });

  it('profile error -> retry works', async () => {
    await signIn();
    // 500 is not retried by the client (only 502-504 are).
    backend
      .on('GET /me', { status: 500, body: errorBody(500, 'INTERNAL_ERROR', 'x') })
      .on('GET /me', { status: 200, body: meView() });
    await render(<SettingsScreen />);
    expect(await screen.findByTestId('profile-error')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('profile-retry'));
    expect(await screen.findByTestId('profile-email')).toBeOnTheScreen();
  });

  it('expired session (refresh refused) surfaces as an error, not a crash', async () => {
    await ctx.keys.generateKey();
    await ctx.storage.setDeviceId(DEVICE_ID);
    await ctx.storage.setRefreshToken(tokenPair(0).refreshToken);
    useAuthStore.getState().completeSignIn({ deviceId: DEVICE_ID });
    backend.on('POST /auth/refresh', { status: 401, body: errorBody(401, 'INVALID_GRANT', 'The refresh token is invalid or expired. Sign in again.') });
    await render(<SettingsScreen />);
    expect(await screen.findByTestId('profile-error')).toHaveTextContent(/Sign in again/);
  });

  it('lock settings persist (timeout + toggle)', async () => {
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-timeout-300'));
    expect(useSettingsStore.getState().lockTimeoutSeconds).toBe(300);
    await fireEvent.press(screen.getByTestId('settings-lock-enabled'));
    expect(useSettingsStore.getState().lockEnabled).toBe(false);
    await fireEvent.press(screen.getByTestId('settings-theme-dark'));
    expect(useSettingsStore.getState().theme).toBe('dark');
  });

  it('shows version and environment', async () => {
    await render(<SettingsScreen />);
    expect(screen.getByTestId('settings-version')).toHaveTextContent(/Version .+\(development\)/);
  });

  it('sign out needs confirmation, then wipes', async () => {
    await signIn();
    backend.on('GET /me', { status: 200, body: meView() });
    backend.on('POST /auth/logout', { status: 204 });
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-signout'));
    expect(backend.calls('POST /auth/logout')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('signout-confirm'));
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signedOut'));
    expect(backend.calls('POST /auth/logout')).toHaveLength(1);
    expect(await ctx.storage.getRefreshToken()).toBeNull();
  });

  it('regenerate recovery codes (device-signed) -> codes to show', async () => {
    await signIn();
    backend.on('GET /me', { status: 200, body: meView() });
    backend.on('POST /me/recovery-codes', { status: 201, body: { recoveryCodes: ['NEW01-CODES'] } });
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-codes'));
    await fireEvent.press(screen.getByTestId('codes-confirm'));
    await waitFor(() => expect(useAuthStore.getState().recoveryCodesToShow).toEqual(['NEW01-CODES']));
    expect(backend.calls('POST /me/recovery-codes')[0]!.headers['x-oneauth-signature']).toBeDefined();
  });

  it('biometric prompt cancelled on regenerate -> message', async () => {
    await signIn();
    backend.on('GET /me', { status: 200, body: meView() });
    const { DeviceKeyError } = jest.requireActual('../../src/security/deviceKeyErrors');
    ctx.keys.nextSignError = new DeviceKeyError('canceled', 'Confirmation cancelled.');
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-codes'));
    await fireEvent.press(screen.getByTestId('codes-confirm'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('Confirmation cancelled.', { exact: false });
  });

  it('local mode: no profile, offers sign in', async () => {
    useAuthStore.getState().enterLocalMode();
    await render(<SettingsScreen />);
    expect(screen.queryByTestId('settings-profile')).toBeNull();
    await fireEvent.press(screen.getByTestId('settings-sign-in'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in');
  });
});

describe('DevicesScreen', () => {
  beforeEach(signIn);

  it('lists active devices, marks this phone', async () => {
    backend.on('GET /devices', {
      status: 200,
      body: { devices: [deviceView(), deviceView({ id: 'other-1', displayName: 'Old Phone', keyHardwareLevel: 'tee' }), deviceView({ id: 'gone', status: 'revoked' })] },
    });
    await render(<DevicesScreen />);
    // Phase 5: "This phone" is a badge next to the name.
    expect(await screen.findByText('Test Phone')).toBeOnTheScreen();
    expect(screen.getByTestId(`device-current-${DEVICE_ID}`)).toHaveTextContent('This phone');
    expect(screen.queryByTestId('device-current-other-1')).toBeNull();
    expect(screen.getByText('Old Phone')).toBeOnTheScreen();
    expect(screen.queryByTestId('device-gone')).toBeNull();
    expect(screen.queryByTestId(`device-remove-${DEVICE_ID}`)).toBeNull();
  });

  it('empty state', async () => {
    backend.on('GET /devices', { status: 200, body: { devices: [] } });
    await render(<DevicesScreen />);
    expect(await screen.findByTestId('devices-empty')).toBeOnTheScreen();
  });

  it('error -> retry', async () => {
    backend
      .on('GET /devices', () => {
        throw new TypeError('Network request failed');
      })
      .on('GET /devices', () => {
        throw new TypeError('Network request failed');
      })
      .on('GET /devices', () => {
        throw new TypeError('Network request failed');
      })
      .on('GET /devices', { status: 200, body: { devices: [deviceView()] } });
    await render(<DevicesScreen />);
    expect(await screen.findByTestId('devices-error')).toHaveTextContent(/Cannot reach the server/);
    await fireEvent.press(screen.getByTestId('devices-retry'));
    expect(await screen.findByTestId(`device-${DEVICE_ID}`)).toBeOnTheScreen();
  });

  it('remove another device: confirm, signed DELETE, list reloads', async () => {
    backend
      .on('GET /devices', { status: 200, body: { devices: [deviceView(), deviceView({ id: 'other-1', displayName: 'Old Phone' })] } })
      .on('GET /devices', { status: 200, body: { devices: [deviceView()] } });
    backend.on('DELETE /devices/other-1', { status: 204 });
    await render(<DevicesScreen />);
    await fireEvent.press(await screen.findByTestId('device-remove-other-1'));
    await fireEvent.press(screen.getByTestId('device-remove-confirm-other-1'));
    await waitFor(() => expect(screen.queryByTestId('device-other-1')).toBeNull());
    const [del] = backend.calls('DELETE /devices/other-1');
    expect(del!.headers['x-oneauth-signature']).toBeDefined();
  });

  it('permission denied (403) on remove -> message', async () => {
    backend.on('GET /devices', { status: 200, body: { devices: [deviceView(), deviceView({ id: 'other-1' })] } });
    backend.on('DELETE /devices/other-1', { status: 403, body: errorBody(403, 'FORBIDDEN', 'You do not have permission for this action.') });
    await render(<DevicesScreen />);
    await fireEvent.press(await screen.findByTestId('device-remove-other-1'));
    await fireEvent.press(screen.getByTestId('device-remove-confirm-other-1'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('You do not have permission', { exact: false });
  });
});

describe('ChangePasswordScreen', () => {
  beforeEach(signIn);

  async function fill(current: string) {
    await fireEvent.changeText(screen.getByTestId('change-password-current'), current);
    await fireEvent.changeText(screen.getByTestId('change-password-password'), 'quiet-meadow-copper-57');
    await fireEvent.changeText(screen.getByTestId('change-password-confirm'), 'quiet-meadow-copper-57');
    await fireEvent.press(screen.getByTestId('change-password-submit'));
  }

  it('requires the current password', async () => {
    await render(<ChangePasswordScreen />);
    await fill('');
    expect(screen.getByTestId('change-password-current-error')).toBeOnTheScreen();
    expect(backend.requests).toHaveLength(0);
  });

  it('wrong current password -> message', async () => {
    backend.on('POST /auth/password/change', { status: 401, body: errorBody(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.') });
    await render(<ChangePasswordScreen />);
    await fill('wrong');
    expect(await screen.findByTestId('error-banner')).toHaveTextContent('incorrect', { exact: false });
  });

  it('success', async () => {
    backend.on('POST /auth/password/change', { status: 204 });
    await render(<ChangePasswordScreen />);
    await fill('violet-harbor-lantern-93');
    expect(await screen.findByTestId('change-password-done')).toBeOnTheScreen();
  });
});

describe('RecoveryCodesScreen', () => {
  it('blocks screenshots; continue only after confirming; codes dropped after', async () => {
    useAuthStore.getState().completeSignIn({ deviceId: DEVICE_ID, recoveryCodes: ['AAAAA-11111', 'BBBBB-22222'] });
    await render(<RecoveryCodesScreen />);
    expect(usePreventScreenCapture).toHaveBeenCalledWith('recovery-codes');
    expect(screen.getByText('AAAAA-11111')).toBeOnTheScreen();
    expect(screen.getByTestId('recovery-codes-continue')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('recovery-codes-saved'));
    expect(screen.getByTestId('recovery-codes-continue')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('recovery-codes-continue'));
    expect(useAuthStore.getState().recoveryCodesToShow).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
  });

  it('copy puts codes on the clipboard and clears it after 30 s', async () => {
    jest.useFakeTimers();
    try {
      useAuthStore.getState().completeSignIn({ deviceId: DEVICE_ID, recoveryCodes: ['AAAAA-11111'] });
      await render(<RecoveryCodesScreen />);
      await fireEvent.press(screen.getByTestId('recovery-codes-copy'));
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith('AAAAA-11111');
      await act(async () => {
        jest.advanceTimersByTime(30_000);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('nothing to show -> empty state', async () => {
    await render(<RecoveryCodesScreen />);
    expect(screen.getByTestId('recovery-codes-none')).toBeOnTheScreen();
  });
});

describe('LockScreen', () => {
  beforeEach(() => useLockStore.setState({ locked: true }));

  it('prompts on mount and unlocks on success', async () => {
    await render(<LockScreen />);
    await waitFor(() => expect(useLockStore.getState().locked).toBe(false));
    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ promptMessage: 'Unlock OneAuth', disableDeviceFallback: false }),
    );
  });

  it('cancelled -> stays locked, Unlock retries', async () => {
    (LocalAuthentication.authenticateAsync as jest.Mock)
      .mockResolvedValueOnce({ success: false, error: 'user_cancel' })
      .mockResolvedValueOnce({ success: true });
    await render(<LockScreen />);
    expect(await screen.findByTestId('lock-message')).toHaveTextContent('still locked', { exact: false });
    expect(useLockStore.getState().locked).toBe(true);
    await fireEvent.press(screen.getByTestId('lock-unlock'));
    await waitFor(() => expect(useLockStore.getState().locked).toBe(false));
  });

  it('failed -> "Use PIN" opens the OS prompt pointing to the device credential', async () => {
    (LocalAuthentication.authenticateAsync as jest.Mock)
      .mockResolvedValueOnce({ success: false, error: 'authentication_failed' })
      .mockResolvedValueOnce({ success: true });
    await render(<LockScreen />);
    expect(await screen.findByTestId('lock-message')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('lock-use-pin'));
    await waitFor(() => expect(useLockStore.getState().locked).toBe(false));
    expect(LocalAuthentication.authenticateAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        disableDeviceFallback: false,
        promptDescription: expect.stringContaining('Use PIN'),
        fallbackLabel: 'Use Passcode',
      }),
    );
  });

  it('no "Use PIN" before a failed attempt', async () => {
    (LocalAuthentication.authenticateAsync as jest.Mock).mockImplementationOnce(() => new Promise(() => undefined));
    await render(<LockScreen />);
    expect(screen.queryByTestId('lock-use-pin')).toBeNull();
  });

  it('lockout -> explains', async () => {
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({ success: false, error: 'lockout' });
    await render(<LockScreen />);
    expect(await screen.findByTestId('lock-message')).toHaveTextContent('Too many attempts', { exact: false });
  });

  it('biometrics / screen lock not set up -> tells the user, no prompt', async () => {
    (LocalAuthentication.getEnrolledLevelAsync as jest.Mock).mockResolvedValueOnce(0);
    await render(<LockScreen />);
    expect(await screen.findByTestId('lock-unavailable')).toHaveTextContent('Set up a screen lock', { exact: false });
    expect(LocalAuthentication.authenticateAsync).not.toHaveBeenCalled();
    expect(useLockStore.getState().locked).toBe(true);
  });
});

describe('status screens', () => {
  it('update required', async () => {
    useAppStatusStore.getState().requireUpdate('This version of OneAuth is no longer supported.');
    await render(<UpdateRequiredScreen />);
    expect(screen.getByText('This version of OneAuth is no longer supported.')).toBeOnTheScreen();
  });

  it('device revoked', async () => {
    useAuthStore.getState().endSession('revoked');
    await render(<DeviceRevokedScreen />);
    expect(screen.getByTestId('device-revoked-reason')).toHaveTextContent(/removed from your account/);
    await fireEvent.press(screen.getByTestId('device-revoked-sign-in'));
    expect(useAuthStore.getState().sessionEnded).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in');
  });

  it('biometric enrolment changed (key invalidated)', async () => {
    useAuthStore.getState().endSession('key_invalidated');
    await render(<DeviceRevokedScreen />);
    expect(screen.getByTestId('device-revoked-reason')).toHaveTextContent(/fingerprints or faces/);
  });

  it('config error lists problems', async () => {
    await render(<ConfigErrorScreen problems={['EXPO_PUBLIC_API_BASE_URL: must be an http(s) URL']} />);
    expect(screen.getByText(/EXPO_PUBLIC_API_BASE_URL/)).toBeOnTheScreen();
  });

  it('offline banner follows connectivity', async () => {
    await render(<OfflineBanner />);
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    await act(async () => useAppStatusStore.getState().setOnline(false));
    expect(screen.getByTestId('offline-banner')).toBeOnTheScreen();
  });
});

describe('routing entry + deep links', () => {
  it.each([
    [() => useAppStatusStore.getState().requireUpdate('x'), '/update-required'],
    [() => useAuthStore.getState().endSession('revoked'), '/device-revoked'],
    [() => useAuthStore.getState().completeSignIn({ deviceId: 'd', recoveryCodes: ['A'] }), '/recovery-codes'],
    [() => useAuthStore.getState().completeSignIn({ deviceId: 'd' }), '/accounts'],
    [() => useAuthStore.getState().enterLocalMode(), '/accounts'],
    [() => useAppStatusStore.getState().setPendingLink({ kind: 'reset', token: 't'.repeat(30) }), '/reset-password'],
    [() => undefined, '/welcome'],
  ])('index redirect %#', async (arrange, href) => {
    arrange();
    await render(<Index />);
    expect(screen.getByTestId('redirect')).toHaveTextContent(href);
  });

  it('native intent moves the token to memory and strips it from the path', () => {
    const token = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
    expect(redirectSystemPath({ path: `oneauth://invite#token=${token}`, initial: true })).toBe('/invite');
    expect(useAppStatusStore.getState().pendingLink).toEqual({ kind: 'invite', token });
    expect(redirectSystemPath({ path: 'oneauth://sign-in#foo', initial: false })).toBe('oneauth://sign-in');
  });
});
