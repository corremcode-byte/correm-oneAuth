import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as LocalAuthentication from 'expo-local-authentication';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { Linking } from 'react-native';
import { useClockStore } from '../../src/otp/drift';
import { formatCode, hotp, totp } from '../../src/otp/generator';
import { resetSharedRingClock } from '../../src/otp/ringClock';
import { resetSharedTicker } from '../../src/otp/ticker';
import AccountsScreen from '../../src/screens/AccountsScreen';
import {
  AddAccountScreen,
  ConfirmAccountScreen,
  ManualEntryScreen,
  PasteLinkScreen,
  ScanQrScreen,
} from '../../src/screens/AddAccountScreens';
import EditAccountScreen from '../../src/screens/EditAccountScreen';
import SettingsScreen from '../../src/screens/SettingsScreen';
import { setServices } from '../../src/services/app';
import { useAppStatusStore } from '../../src/stores/appStatusStore';
import { useAuthStore } from '../../src/stores/authStore';
import { useLockStore } from '../../src/stores/lockStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '../../src/stores/settingsStore';
import { UNDO_WINDOW_MS, useVaultStore } from '../../src/stores/vaultStore';
import { closeVault, syncVaultStore } from '../../src/vault/useVaultLifecycle';
import { VaultError, type VaultService } from '../../src/vault/VaultService';
import { makeServices } from '../helpers/fakeBackend';
import { lightTheme } from '../../src/ui/theme';
import { mockRouter, setMockParams } from '../helpers/router';
import { account, addAccount, RFC_SECRET, secretFor } from '../helpers/vault';

const RFC_BYTES = new TextEncoder().encode('12345678901234567890');
const T0 = Date.UTC(2026, 11, 8, 10, 0, 0); // a 30 s boundary
const URI = `otpauth://totp/GitHub:alice@example.com?secret=${RFC_SECRET}&issuer=GitHub`;

const camera = (jest.requireMock('expo-camera') as {
  __camera: {
    permission: { granted: boolean; canAskAgain: boolean; status: string } | null;
    requestResult: { granted: boolean; canAskAgain: boolean; status: string };
    onScan: ((r: { data: string; type: string }) => void) | null;
    lastProps: Record<string, unknown> | null;
  };
}).__camera;

let vault: VaultService;
let unsubscribe: () => void;
let fetchMock: jest.Mock;

beforeEach(async () => {
  const ctx = makeServices();
  setServices(ctx.services);
  vault = ctx.vault;
  useVaultStore.getState().reset();
  useClockStore.getState().reset();
  useAuthStore.getState().enterLocalMode();
  useAppStatusStore.setState({ online: true, updateRequired: null, pendingLink: null });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, hydrated: true });
  useLockStore.setState({ locked: false, backgroundedAt: null });
  setMockParams({});
  resetSharedTicker();
  fetchMock = jest.fn(async () => ({ headers: { get: () => null } }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  camera.permission = { granted: true, canAskAgain: true, status: 'granted' };
  camera.requestResult = { granted: true, canAskAgain: true, status: 'granted' };
  camera.onScan = null;
  await vault.unlock();
  unsubscribe = vault.subscribe(() => syncVaultStore(vault));
  syncVaultStore(vault);
});

afterEach(() => {
  unsubscribe();
  vault.lock();
  setServices(null);
  jest.useRealTimers();
});

async function seed(n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = await addAccount(vault, account({ issuer: `Issuer${i}`, accountName: `user${i}@example.com`, secret: i === 0 ? RFC_SECRET : secretFor(i) }));
    ids.push(a.id);
  }
  return ids;
}

/** Fake clock for the shared ticker + copy timer. */
function useFakeClock(now = T0) {
  jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'performance'] });
  resetSharedTicker();
  resetSharedRingClock();
}

describe('AccountsScreen — list states', () => {
  it('0 accounts: empty state, Add opens the add flow; screenshots blocked', async () => {
    await render(<AccountsScreen />);
    expect(screen.getByTestId('accounts-empty')).toHaveTextContent('No accounts yet', { exact: false });
    expect(screen.queryByTestId('accounts-search')).toBeNull();
    await fireEvent.press(screen.getByTestId('accounts-empty-add'));
    expect(mockRouter.push).toHaveBeenCalledWith('/add-account');
    expect(usePreventScreenCapture).toHaveBeenCalledWith('accounts-codes');
  });

  it('1 account: issuer, name, grouped code and countdown', async () => {
    useFakeClock(T0 + 5_000);
    const [id] = await seed(1);
    await render(<AccountsScreen />);
    expect(screen.getByTestId(`account-issuer-${id}`)).toHaveTextContent('Issuer0');
    expect(screen.getByTestId(`account-name-${id}`)).toHaveTextContent('user0@example.com');
    expect(screen.getByTestId(`code-text-${id}`)).toHaveTextContent(formatCode(totp(RFC_BYTES, T0 + 5_000)));
    expect(screen.getByTestId(`countdown-${id}-seconds`)).toHaveTextContent('25');
    expect(screen.queryByTestId(`next-code-${id}`)).toBeNull();
  });

  it('50 accounts: virtualised list, search by name, no-match state, clear search', async () => {
    const ids = await seed(50);
    await render(<AccountsScreen />);
    const rows = screen.getAllByTestId(/^account-row-/);
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.length).toBeLessThanOrEqual(50);
    await fireEvent.changeText(screen.getByTestId('accounts-search'), 'USER37@');
    expect(screen.getAllByTestId(/^account-row-/)).toHaveLength(1);
    expect(screen.getByTestId(`account-row-${ids[37]}`)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('accounts-search'), 'nothing-like-this');
    expect(screen.getByTestId('accounts-no-match')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('accounts-search'), '');
    expect(screen.getAllByTestId(/^account-row-/).length).toBeGreaterThanOrEqual(10);
  });

  it('locked vault: no codes, locked message', async () => {
    await seed(1);
    closeVault(vault);
    await render(<AccountsScreen />);
    expect(screen.getByTestId('accounts-locked')).toBeTruthy();
    expect(screen.queryAllByTestId(/^code-/)).toHaveLength(0);
  });

  it('loading state while the vault opens', async () => {
    useVaultStore.setState({ status: 'opening', accounts: [] });
    await render(<AccountsScreen />);
    expect(screen.getByTestId('loading')).toBeTruthy();
  });

  it('damaged vault: clear message, no retry for tampered data', async () => {
    useVaultStore.setState({ status: 'error', accounts: [], error: { kind: 'tampered', message: new VaultError('tampered').message } });
    await render(<AccountsScreen />);
    expect(screen.getByTestId('vault-error-message')).toHaveTextContent('could not be verified', { exact: false });
    expect(screen.queryByTestId('vault-retry')).toBeNull();
  });

  it('storage error offers a retry that reopens the vault', async () => {
    vault.lock();
    useVaultStore.setState({ status: 'error', accounts: [], error: { kind: 'storage', message: new VaultError('storage').message } });
    await render(<AccountsScreen />);
    await fireEvent.press(screen.getByTestId('vault-retry'));
    await waitFor(() => expect(useVaultStore.getState().status).toBe('ready'));
  });
});

describe('AccountsScreen — codes', () => {
  it('code changes after 30 s (shared ticker); red in the last 5 s', async () => {
    useFakeClock(T0 + 20_000);
    const [id] = await seed(1);
    await render(<AccountsScreen />);
    const first = formatCode(totp(RFC_BYTES, T0));
    expect(screen.getByTestId(`code-text-${id}`)).toHaveTextContent(first);
    // The ticker fires ~5 ms after each whole second.
    await act(async () => {
      jest.advanceTimersByTime(6_010);
    });
    expect(screen.getByTestId(`countdown-${id}-seconds`)).toHaveTextContent('4');
    expect(screen.getByTestId(`code-text-${id}`)).toHaveStyle({ color: lightTheme.colors.danger });
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    const second = formatCode(totp(RFC_BYTES, T0 + 30_000));
    expect(second).not.toBe(first);
    expect(screen.getByTestId(`code-text-${id}`)).toHaveTextContent(second);
    expect(screen.getByTestId(`countdown-${id}-seconds`)).toHaveTextContent('29');
  });

  it('next-code preview when enabled in Settings', async () => {
    useFakeClock(T0);
    useSettingsStore.setState({ showNextCode: true });
    const [id] = await seed(1);
    await render(<AccountsScreen />);
    expect(screen.getByTestId(`next-code-${id}`)).toHaveTextContent(`Next: ${formatCode(totp(RFC_BYTES, T0 + 30_000))}`);
  });

  it('tap copies ONLY the code (no spaces), haptic + toast, clipboard cleared after 30 s', async () => {
    useFakeClock(T0 + 1_000);
    const [id] = await seed(1);
    const code = totp(RFC_BYTES, T0 + 1_000);
    await render(<AccountsScreen />);
    await fireEvent.press(screen.getByTestId(`code-${id}`));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(code);
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('success');
    expect(screen.getByTestId('toast')).toHaveTextContent('cleared in 30 seconds', { exact: false });
    expect(await Clipboard.getStringAsync()).toBe(code);
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(await Clipboard.getStringAsync()).toBe('');
    for (const call of (Clipboard.setStringAsync as jest.Mock).mock.calls) {
      expect(call[0]).not.toContain(RFC_SECRET);
    }
  });

  it('offline: "Offline - codes still work" pill; codes still shown', async () => {
    useFakeClock(T0 + 5_000);
    const [id] = await seed(1);
    useAppStatusStore.setState({ online: false });
    await render(<AccountsScreen />);
    expect(screen.getByTestId('accounts-offline-pill')).toHaveTextContent('Offline - codes still work');
    expect(screen.getByTestId(`code-text-${id}`)).toHaveTextContent(formatCode(totp(RFC_BYTES, T0 + 5_000)));
  });

  it('online: no offline pill', async () => {
    await seed(1);
    await render(<AccountsScreen />);
    expect(screen.queryByTestId('accounts-offline-pill')).toBeNull();
  });

  it('HOTP shows its counter (#n) and the TOTP card does not', async () => {
    const h = await addAccount(vault, account({ type: 'hotp', counter: 14, issuer: 'VPN', accountName: 'bob' }));
    const [totpId] = await seed(1);
    await render(<AccountsScreen />);
    expect(screen.getByTestId(`hotp-counter-${h.id}`)).toHaveTextContent('Counter-based · #14');
    expect(screen.queryByTestId(`hotp-counter-${totpId}`)).toBeNull();
    await fireEvent.press(screen.getByTestId(`hotp-next-${h.id}`));
    await waitFor(() => expect(screen.getByTestId(`hotp-counter-${h.id}`)).toHaveTextContent(/#15$/));
  });

  it('HOTP: Get code shows the RFC code and persists the counter; double-tap increments once', async () => {
    const h = await addAccount(vault, account({ type: 'hotp', counter: 0, issuer: 'Bank', accountName: 'bob' }));
    const original = vault.nextHotp.bind(vault);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const spy = jest.spyOn(vault, 'nextHotp').mockImplementation(async (id) => {
      await gate;
      return original(id);
    });
    await render(<AccountsScreen />);
    expect(screen.getByTestId(`code-text-${h.id}`)).toHaveTextContent('••• •••');
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const taps = [fireEvent.press(screen.getByTestId(`hotp-next-${h.id}`))];
    await settle();
    taps.push(fireEvent.press(screen.getByTestId(`hotp-next-${h.id}`)));
    await settle();
    await act(async () => release());
    await Promise.all(taps);
    await waitFor(() => expect(screen.getByTestId(`code-text-${h.id}`)).toHaveTextContent('755 224'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(vault.getAccount(h.id)?.counter).toBe(1);
    spy.mockRestore();
    await fireEvent.press(screen.getByTestId(`hotp-next-${h.id}`));
    await waitFor(() => expect(screen.getByTestId(`code-text-${h.id}`)).toHaveTextContent(formatCode(hotp(RFC_BYTES, 1))));
  });

  it('HOTP: a failed save shows an error and does not show a code', async () => {
    const h = await addAccount(vault, account({ type: 'hotp', counter: 0 }));
    jest.spyOn(vault, 'nextHotp').mockRejectedValueOnce(new VaultError('storage'));
    await render(<AccountsScreen />);
    await fireEvent.press(screen.getByTestId(`hotp-next-${h.id}`));
    expect(screen.getByTestId(`hotp-error-${h.id}`)).toHaveTextContent('could not be saved', { exact: false });
    expect(screen.getByTestId(`code-text-${h.id}`)).toHaveTextContent('••• •••');
  });
});

describe('AccountsScreen — clock drift', () => {
  it('warns when the server clock differs by more than 30 s', async () => {
    fetchMock.mockImplementation(async () => ({
      headers: { get: (n: string) => (n === 'date' ? new Date(Date.now() + 5 * 60_000).toUTCString() : null) },
    }));
    await render(<AccountsScreen />);
    await waitFor(() => expect(screen.getByTestId('drift-banner')).toBeTruthy());
    expect(screen.getByTestId('drift-banner')).toHaveTextContent('behind', { exact: false });
    expect(fetchMock.mock.calls[0]![0]).toBe('http://192.0.2.10:4710/health/live');
  });

  it('no warning for a small difference', async () => {
    fetchMock.mockImplementation(async () => ({
      headers: { get: () => new Date(Date.now() + 10_000).toUTCString() },
    }));
    await render(<AccountsScreen />);
    await waitFor(() => expect(useClockStore.getState().offsetMs).not.toBeNull());
    expect(screen.queryByTestId('drift-banner')).toBeNull();
  });

  it('offline: no request, no warning (codes still shown)', async () => {
    useAppStatusStore.setState({ online: false });
    useClockStore.getState().setOffset(10 * 60_000, Date.now());
    const [id] = await seed(1);
    await render(<AccountsScreen />);
    await waitFor(() => expect(useClockStore.getState().offsetMs).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('drift-banner')).toBeNull();
    expect(screen.getByTestId(`code-text-${id}`)).toBeTruthy();
  });

  it('network failure while checking: no warning', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await render(<AccountsScreen />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('drift-banner')).toBeNull();
  });
});

describe('AccountsScreen — reorder', () => {
  it('arrows and accessibility actions reorder; the order is persisted', async () => {
    const ids = await seed(3);
    await render(<AccountsScreen />);
    await fireEvent.press(screen.getByTestId('accounts-reorder'));
    expect(screen.getByTestId('reorder-hint')).toBeTruthy();
    expect(screen.getByTestId(`move-up-${ids[0]}`)).toBeDisabled();
    await fireEvent.press(screen.getByTestId(`move-down-${ids[0]}`));
    await waitFor(() => expect(vault.listAccounts().map((a) => a.id)).toEqual([ids[1], ids[0], ids[2]]));
    await fireEvent(screen.getByTestId(`account-row-${ids[2]}`), 'accessibilityAction', { nativeEvent: { actionName: 'moveUp' } });
    await waitFor(() => expect(vault.listAccounts().map((a) => a.id)).toEqual([ids[1], ids[2], ids[0]]));
    await fireEvent.press(screen.getByTestId('accounts-reorder'));
    expect(screen.queryByTestId('reorder-hint')).toBeNull();
  });

  it('reorder is disabled while searching; a failed save shows an error', async () => {
    const ids = await seed(2);
    await render(<AccountsScreen />);
    await fireEvent.changeText(screen.getByTestId('accounts-search'), 'user1');
    expect(screen.getByTestId('accounts-reorder')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('accounts-search'), '');
    jest.spyOn(vault, 'reorder').mockRejectedValueOnce(new VaultError('storage'));
    await fireEvent.press(screen.getByTestId('accounts-reorder'));
    await fireEvent.press(screen.getByTestId(`move-down-${ids[0]}`));
    await waitFor(() => expect(screen.getByTestId('accounts-action-error')).toBeTruthy());
  });
});

describe('Edit / delete', () => {
  it('edit issuer, name and icon', async () => {
    const [id] = await seed(1);
    setMockParams({ id });
    await render(<EditAccountScreen />);
    await fireEvent.changeText(screen.getByTestId('edit-issuer'), 'Work GitHub');
    await fireEvent.press(screen.getByTestId('icon-purple'));
    await fireEvent.press(screen.getByTestId('edit-save'));
    expect(vault.getAccount(id!)).toMatchObject({ issuer: 'Work GitHub', iconKey: 'purple' });
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('edit validation: empty account name', async () => {
    const [id] = await seed(1);
    setMockParams({ id });
    await render(<EditAccountScreen />);
    await fireEvent.changeText(screen.getByTestId('edit-account'), '   ');
    await fireEvent.press(screen.getByTestId('edit-save'));
    expect(screen.getByTestId('edit-account-error')).toHaveTextContent('missing', { exact: false });
    expect(vault.getAccount(id!)?.accountName).toBe('user0@example.com');
  });

  it('unknown id: not-found state', async () => {
    setMockParams({ id: 'nope' });
    await render(<EditAccountScreen />);
    expect(screen.getByTestId('edit-missing')).toHaveTextContent('Account not found', { exact: false });
  });

  it('delete: confirm + biometric re-prompt, then undo from the list restores it', async () => {
    const ids = await seed(2);
    setMockParams({ id: ids[0] });
    const view = await render(<EditAccountScreen />);
    await fireEvent.press(screen.getByTestId('edit-delete'));
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledWith(expect.objectContaining({ promptMessage: 'Confirm to remove this account' }));
    expect(vault.listAccounts().map((a) => a.id)).toEqual([ids[1]]);
    expect(mockRouter.back).toHaveBeenCalled();
    await view.unmount();

    await render(<AccountsScreen />);
    expect(screen.getByTestId('undo-banner')).toHaveTextContent('Issuer0 (user0@example.com) was removed.', { exact: false });
    await fireEvent.press(screen.getByTestId('undo-delete'));
    await waitFor(() => expect(vault.listAccounts().map((a) => a.id)).toEqual(ids));
    expect(screen.queryByTestId('undo-banner')).toBeNull();
  });

  it('delete: after the undo window the account is gone for good', async () => {
    useFakeClock(T0);
    const [id] = await seed(1);
    await vault.remove(id!);
    useVaultStore.getState().set({ pendingUndo: { id: id!, label: 'x' } });
    await render(<AccountsScreen />);
    await act(async () => {
      jest.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    expect(screen.queryByTestId('undo-banner')).toBeNull();
    await expect(vault.undoRemove(id!)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('delete: cancelled biometric prompt keeps the account', async () => {
    const [id] = await seed(1);
    setMockParams({ id });
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({ success: false, error: 'user_cancel' });
    await render(<EditAccountScreen />);
    await fireEvent.press(screen.getByTestId('edit-delete'));
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    expect(screen.getByTestId('edit-error')).toHaveTextContent('was not removed', { exact: false });
    expect(vault.getAccount(id!)).not.toBeNull();
  });

  it('delete: cancel button closes the confirmation', async () => {
    const [id] = await seed(1);
    setMockParams({ id });
    await render(<EditAccountScreen />);
    await fireEvent.press(screen.getByTestId('edit-delete'));
    await fireEvent.press(screen.getByTestId('delete-cancel'));
    expect(screen.queryByTestId('delete-confirm-box')).toBeNull();
  });
});

describe('Add account — QR scan', () => {
  it('chooser offers scan, manual and paste', async () => {
    await render(<AddAccountScreen />);
    await fireEvent.press(screen.getByTestId('add-scan'));
    expect(mockRouter.push).toHaveBeenCalledWith('/add-account/scan');
    await fireEvent.press(screen.getByTestId('add-manual'));
    await fireEvent.press(screen.getByTestId('add-paste'));
    expect(mockRouter.push).toHaveBeenCalledWith('/add-account/paste');
  });

  it('valid QR -> confirm screen with an opaque token (no secret in route params)', async () => {
    await render(<ScanQrScreen />);
    expect(screen.getByTestId('camera-view')).toBeTruthy();
    expect(camera.lastProps).toMatchObject({ barcodeScannerSettings: { barcodeTypes: ['qr'] }, enableTorch: false });
    await act(async () => camera.onScan!({ data: URI, type: 'qr' }));
    const call = mockRouter.replace.mock.calls.at(-1)![0] as { pathname: string; params: { token: string } };
    expect(call.pathname).toBe('/add-account/confirm');
    expect(JSON.stringify(call)).not.toContain(RFC_SECRET);
    expect(vault.preview(call.params.token)).toMatchObject({ issuer: 'GitHub', accountName: 'alice@example.com' });
    // A second frame of the same QR is ignored.
    await act(async () => camera.onScan!({ data: URI, type: 'qr' }));
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(usePreventScreenCapture).toHaveBeenCalledWith('add-account-scan');
  });

  it('invalid QR: clear error, keeps scanning; torch toggles', async () => {
    await render(<ScanQrScreen />);
    await act(async () => camera.onScan!({ data: 'https://evil.test/otpauth://totp/a?secret=JBSWY3DPEHPK3PXP', type: 'qr' }));
    expect(screen.getByTestId('scan-error')).toHaveTextContent('not a 2-step verification code', { exact: false });
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('error');
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('scan-torch'));
    expect(camera.lastProps).toMatchObject({ enableTorch: true });
    await act(async () => camera.onScan!({ data: URI, type: 'qr' }));
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
  });

  it('duplicate account: the confirm screen warns', async () => {
    await addAccount(vault, account());
    await render(<ScanQrScreen />);
    await act(async () => camera.onScan!({ data: URI, type: 'qr' }));
    const { params } = mockRouter.replace.mock.calls.at(-1)![0] as { params: { token: string } };
    setMockParams({ token: params.token });
    await render(<ConfirmAccountScreen />);
    expect(screen.getByTestId('duplicate-warning')).toHaveTextContent('You already have GitHub (alice@example.com)', { exact: false });
  });

  it('permission not yet granted: explain, then ask', async () => {
    camera.permission = { granted: false, canAskAgain: true, status: 'undetermined' };
    await render(<ScanQrScreen />);
    expect(screen.getByTestId('camera-explain')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('camera-allow'));
    await waitFor(() => expect(screen.getByTestId('camera-view')).toBeTruthy());
  });

  it('permission denied permanently: link to Settings and manual entry', async () => {
    camera.permission = { granted: false, canAskAgain: true, status: 'undetermined' };
    camera.requestResult = { granted: false, canAskAgain: false, status: 'denied' };
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await render(<ScanQrScreen />);
    await fireEvent.press(screen.getByTestId('camera-allow'));
    await waitFor(() => expect(screen.getByTestId('camera-blocked')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('camera-open-settings'));
    expect(openSettings).toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('scan-manual'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/add-account/manual');
  });

  it('locked vault: the add flow is blocked', async () => {
    closeVault(vault);
    await render(<ScanQrScreen />);
    expect(screen.getByTestId('add-locked')).toBeTruthy();
    expect(screen.queryByTestId('camera-view')).toBeNull();
  });
});

describe('Add account — manual entry', () => {
  it('validation: missing name + invalid key, then success', async () => {
    await render(<ManualEntryScreen />);
    await fireEvent.press(screen.getByTestId('manual-submit'));
    expect(screen.getByTestId('manual-account-error')).toHaveTextContent('missing', { exact: false });
    expect(screen.getByTestId('manual-secret-error')).toHaveTextContent('missing', { exact: false });
    await fireEvent.changeText(screen.getByTestId('manual-account'), 'alice');
    await fireEvent.changeText(screen.getByTestId('manual-secret'), 'abc 189');
    await fireEvent.press(screen.getByTestId('manual-submit'));
    expect(screen.getByTestId('manual-secret-error')).toHaveTextContent('A-Z and digits 2-7', { exact: false });
    expect(screen.queryByTestId('manual-account-error')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('manual-secret'), 'gezd gnbv gy3t qojq gezd gnbv gy3t qojq');
    await fireEvent.changeText(screen.getByTestId('manual-issuer'), 'Bank');
    await fireEvent.press(screen.getByTestId('manual-submit'));
    const { params } = mockRouter.replace.mock.calls.at(-1)![0] as { params: { token: string } };
    expect(vault.preview(params.token)).toMatchObject({ issuer: 'Bank', accountName: 'alice', type: 'totp', period: 30 });
  });

  it('advanced options: invalid period opens them with an error; HOTP counter', async () => {
    await render(<ManualEntryScreen />);
    await fireEvent.changeText(screen.getByTestId('manual-account'), 'a');
    await fireEvent.changeText(screen.getByTestId('manual-secret'), RFC_SECRET);
    await fireEvent.press(screen.getByTestId('manual-advanced'));
    await fireEvent.changeText(screen.getByTestId('manual-period'), '5');
    await fireEvent.press(screen.getByTestId('manual-advanced'));
    await fireEvent.press(screen.getByTestId('manual-submit'));
    expect(screen.getByTestId('manual-period-error')).toHaveTextContent('between 15 and 120', { exact: false });
    await fireEvent.press(screen.getByTestId('manual-type-hotp'));
    await fireEvent.press(screen.getByTestId('manual-digits-8'));
    await fireEvent.press(screen.getByTestId('manual-algorithm-SHA256'));
    await fireEvent.changeText(screen.getByTestId('manual-counter'), '7');
    await fireEvent.press(screen.getByTestId('manual-submit'));
    const { params } = mockRouter.replace.mock.calls.at(-1)![0] as { params: { token: string } };
    expect(vault.preview(params.token)).toMatchObject({ type: 'hotp', counter: 7, digits: 8, algorithm: 'SHA256' });
  });

  it('the secret field never offers autofill/password saving', async () => {
    await render(<ManualEntryScreen />);
    const input = screen.getByTestId('manual-secret');
    expect(input.props.autoComplete).toBe('off');
    expect(input.props.textContentType).toBe('none');
    expect(input.props.secureTextEntry).toBe(true);
  });
});

describe('Add account — paste link (web preview path) + confirm', () => {
  it('invalid link -> error; valid link -> confirm', async () => {
    await render(<PasteLinkScreen />);
    expect(screen.getByTestId('paste-submit')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('paste-input'), 'javascript:alert(1)');
    await fireEvent.press(screen.getByTestId('paste-submit'));
    expect(screen.getByTestId('paste-input-error')).toHaveTextContent('not a 2-step verification code', { exact: false });
    await fireEvent.changeText(screen.getByTestId('paste-input'), URI);
    await fireEvent.press(screen.getByTestId('paste-submit'));
    expect(mockRouter.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/add-account/confirm' }));
  });

  it('confirm: edit labels + icon, save, back to the list', async () => {
    const token = vault.stage(account());
    setMockParams({ token });
    await render(<ConfirmAccountScreen />);
    expect(screen.getByTestId('confirm-details')).toHaveTextContent('Time-based, 6 digits, new code every 30 seconds, SHA1');
    expect(screen.queryByTestId('duplicate-warning')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('confirm-issuer'), 'GitHub (work)');
    await fireEvent.press(screen.getByTestId('icon-orange'));
    await fireEvent.press(screen.getByTestId('confirm-save'));
    expect(vault.listAccounts()).toEqual([expect.objectContaining({ issuer: 'GitHub (work)', iconKey: 'orange' })]);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/accounts');
  });

  it('confirm: double-tap Save stores the account once', async () => {
    const token = vault.stage(account());
    setMockParams({ token });
    await render(<ConfirmAccountScreen />);
    // Taps one macrotask apart: overlapping act() scopes break later renders.
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const taps = [fireEvent.press(screen.getByTestId('confirm-save'))];
    await settle();
    taps.push(fireEvent.press(screen.getByTestId('confirm-save')));
    await Promise.all(taps);
    expect(vault.listAccounts()).toHaveLength(1);
  });

  it('confirm: validation, storage failure, cancel', async () => {
    const token = vault.stage(account());
    setMockParams({ token });
    await render(<ConfirmAccountScreen />);
    await fireEvent.changeText(screen.getByTestId('confirm-account'), '');
    await fireEvent.press(screen.getByTestId('confirm-save'));
    expect(screen.getByTestId('confirm-account-error')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('confirm-account'), 'alice');
    jest.spyOn(vault, 'commit').mockRejectedValueOnce(new VaultError('storage'));
    await fireEvent.press(screen.getByTestId('confirm-save'));
    expect(screen.getByTestId('confirm-error')).toHaveTextContent('could not be saved', { exact: false });
    await fireEvent.press(screen.getByTestId('confirm-cancel'));
    expect(vault.preview(token)).toBeNull();
    expect(vault.listAccounts()).toHaveLength(0);
  });

  it('confirm: locking the app while on the screen drops the staged account', async () => {
    const token = vault.stage(account());
    setMockParams({ token });
    await render(<ConfirmAccountScreen />);
    expect(screen.getByTestId('confirm-save')).toBeTruthy();
    await act(async () => closeVault(vault));
    expect(screen.getByTestId('add-locked')).toBeTruthy();
    await act(async () => {
      await vault.unlock();
      syncVaultStore(vault);
    });
    expect(screen.getByTestId('confirm-expired')).toBeTruthy();
    expect(vault.listAccounts()).toHaveLength(0);
  });

  it('confirm: an expired token (app was locked) asks to start again', async () => {
    setMockParams({ token: 'deadbeef' });
    await render(<ConfirmAccountScreen />);
    expect(screen.getByTestId('confirm-expired')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('confirm-restart'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/add-account');
  });
});

describe('Performance', () => {
  it('renders 100 accounts and ticks a second quickly', async () => {
    useFakeClock(T0);
    await seed(100);
    const start = performance.now();
    await render(<AccountsScreen />);
    const renderMs = performance.now() - start;
    const tickStart = performance.now();
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    const tickMs = performance.now() - tickStart;
    expect(renderMs).toBeLessThan(3_000);
    expect(tickMs).toBeLessThan(1_000);
  });
});

describe('Settings — codes section', () => {
  it('next-code toggle and on-device generator self-test', async () => {
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-show-next-code'));
    expect(useSettingsStore.getState().showNextCode).toBe(true);
    await fireEvent.press(screen.getByTestId('settings-self-test'));
    expect(screen.getByTestId('settings-self-test-result')).toHaveTextContent('Code generator OK: 22/22', { exact: false });
  });
});
