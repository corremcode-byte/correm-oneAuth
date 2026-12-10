import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { randomBytes } from 'node:crypto';
import { BackupService } from '../../src/backup/BackupService';
import {
  BackupChangePassphraseScreen,
  BackupEnableScreen,
  BackupRestoreScreen,
  BackupScreen,
} from '../../src/screens/BackupScreens';
import AccountsScreen from '../../src/screens/AccountsScreen';
import DevicesScreen, {
  validateDeviceName,
} from '../../src/screens/DevicesScreen';
import RecoveryScreen, {
  validateRecoveryTicket,
} from '../../src/screens/RecoveryScreen';
import {
  AssistedRecoveryScreen,
  RecoveryCodesStatusScreen,
  RecoveryRequestsScreen,
} from '../../src/screens/RecoveryPhase5Screens';
import SettingsScreen from '../../src/screens/SettingsScreen';
import { DeviceRevokedScreen } from '../../src/screens/StatusScreens';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';
import { setServices } from '../../src/services/app';
import { useAppStatusStore } from '../../src/stores/appStatusStore';
import { useAuthStore } from '../../src/stores/authStore';
import { useBackupStore } from '../../src/stores/backupStore';
import { useLockStore } from '../../src/stores/lockStore';
import {
  DEFAULT_SETTINGS,
  useSettingsStore,
} from '../../src/stores/settingsStore';
import { useVaultStore } from '../../src/stores/vaultStore';
import { expoAead } from '../../src/vault/aead';
import {
  backupServer,
  fastDerive,
  OTHER_PASS,
  PASS,
} from '../helpers/backupServer';
import {
  DEVICE_ID,
  deviceView,
  errorBody,
  FakeBackend,
  makeServices,
  meView,
  tokenPair,
} from '../helpers/fakeBackend';
import { mockRouter, setMockParams } from '../helpers/router';
import { account, addAccount, secretFor } from '../helpers/vault';

/**
 * Phase 5 screens (UAT style): happy path, validation, empty, loading,
 * permission/biometric cancel, expired session, double submit, network failure.
 */

let ctx: ReturnType<typeof makeServices>;
let backend: FakeBackend;
let backup: BackupService;
let server: ReturnType<typeof backupServer>;

function newBackup(c: ReturnType<typeof makeServices>) {
  return new BackupService({
    api: c.services.api,
    vault: c.vault,
    storage: c.storage,
    aead: expoAead,
    randomBytes: (n) => Uint8Array.from(randomBytes(n)),
    derive: fastDerive,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
}

async function signIn(c = ctx) {
  await c.keys.generateKey();
  await c.storage.setDeviceId(DEVICE_ID);
  await c.client.acceptTokens(tokenPair(1));
  useAuthStore.getState().completeSignIn({ deviceId: DEVICE_ID });
}

beforeEach(async () => {
  ctx = makeServices();
  backend = ctx.backend;
  server = backupServer(backend);
  backup = newBackup(ctx);
  setServices({ ...ctx.services, backup });
  useAuthStore.getState().reset();
  useBackupStore.getState().reset();
  useAppStatusStore.setState({
    online: true,
    updateRequired: null,
    pendingLink: null,
  });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, hydrated: true });
  useLockStore.setState({ locked: false, backgroundedAt: null });
  useVaultStore.setState({
    status: 'ready',
    accounts: [],
    error: null,
    pendingUndo: null,
  });
  setMockParams({});
  await signIn();
  await ctx.vault.unlock();
});

afterEach(() => setServices(null));

async function typePassphrase(value: string, confirm = value) {
  await fireEvent.changeText(screen.getByTestId('backup-passphrase'), value);
  await fireEvent.changeText(
    screen.getByTestId('backup-passphrase-confirm'),
    confirm,
  );
}

// ------------------------------------------------------------------ backup ----

describe('BackupScreen (status + versions)', () => {
  it('off: explains end-to-end encryption, empty version list, links to turn on / restore', async () => {
    await render(<BackupScreen />);
    expect(await screen.findByTestId('backup-off')).toHaveTextContent(
      /Only your backup passphrase can open it/,
    );
    expect(
      await screen.findByTestId('backup-versions-empty'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('backup-enable'));
    expect(mockRouter.push).toHaveBeenCalledWith('/backup/enable');
    await fireEvent.press(screen.getByTestId('backup-restore'));
    expect(mockRouter.push).toHaveBeenCalledWith('/backup/restore');
  });

  it('loading state while the versions load', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    backend.set('GET /backups', async () => {
      await gate;
      return {
        status: 200,
        body: {
          backups: [],
          latestVersion: null,
          keepVersions: 5,
          maxBytes: 262_144,
        },
      };
    });
    await render(<BackupScreen />);
    expect(screen.getByLabelText('Loading backup versions')).toBeOnTheScreen();
    await act(async () => release());
    expect(
      await screen.findByTestId('backup-versions-empty'),
    ).toBeOnTheScreen();
  });

  it('versions: newest marked, restore of a given version; network failure -> retry', async () => {
    await backup.enable(PASS);
    await backup.backupNow();
    useBackupStore.getState().reset();
    backend.set('GET /backups', () => {
      throw new TypeError('Network request failed');
    });
    await render(<BackupScreen />);
    expect(
      await screen.findByTestId('backup-versions-error'),
    ).toBeOnTheScreen();
    backend.set('GET /backups', () => ({
      status: 200,
      body: {
        backups: [2, 1].map((version) => ({
          version,
          formatVersion: 1,
          cipher: 'AES-256-GCM',
          kdfAlgorithm: 'argon2id',
          sizeBytes: 2048,
          createdAt: '2026-12-08T10:00:00.000Z',
          createdByDevice: { id: DEVICE_ID, displayName: 'Pixel 9' },
        })),
        latestVersion: 2,
        keepVersions: 5,
        maxBytes: 262_144,
      },
    }));
    await fireEvent.press(screen.getByTestId('backup-versions-retry'));
    expect(await screen.findByTestId('backup-version-2')).toHaveTextContent(
      /Version 2 \(newest\)/,
    );
    expect(screen.getByTestId('backup-version-1')).toHaveTextContent(
      /2\.0 KB · from Pixel 9/,
    );
    await fireEvent.press(screen.getByTestId('backup-version-restore-1'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/backup/restore',
      params: { version: '1' },
    });
  });

  it('on: last backup + "Back up now" (double tap uploads once)', async () => {
    await backup.enable(PASS);
    await addAccount(
      ctx.vault,
      account({ issuer: 'New', secret: secretFor(3) }),
    );
    await render(<BackupScreen />);
    expect(await screen.findByTestId('backup-on')).toBeOnTheScreen();
    expect(screen.getByTestId('backup-last')).toHaveTextContent(/version 1/);
    const before = backend.calls('PUT /backups').length;
    const button = screen.getByTestId('backup-now');
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    expect(await screen.findByTestId('backup-notice')).toHaveTextContent(
      'Your accounts were backed up.',
    );
    expect(backend.calls('PUT /backups').length).toBe(before + 1);
  });

  it('versions reload when the backup changes elsewhere (screen below the enable / restore screen)', async () => {
    await render(<BackupScreen />);
    expect(
      await screen.findByTestId('backup-versions-empty'),
    ).toBeOnTheScreen();
    await act(async () => {
      await backup.enable(PASS);
    });
    expect(await screen.findByTestId('backup-version-1')).toBeOnTheScreen();
    expect(screen.getByTestId('backup-on')).toBeOnTheScreen();
  });

  it('biometric prompt cancelled on "Back up now" -> message, backup stays on', async () => {
    await backup.enable(PASS);
    await render(<BackupScreen />);
    await screen.findByTestId('backup-on');
    ctx.keys.nextSignError = new DeviceKeyError('canceled', 'Cancelled');
    await fireEvent.press(screen.getByTestId('backup-now'));
    expect(await screen.findByTestId('backup-error')).toBeOnTheScreen();
    expect(screen.getByTestId('backup-on')).toBeOnTheScreen();
  });

  it('conflict: newer backup from another phone -> choose restore or overwrite', async () => {
    await backup.enable(PASS);
    const other = makeServices({ backend });
    await signIn(other);
    await other.vault.unlock();
    await newBackup(other).enable(OTHER_PASS); // server: version 2
    await expect(backup.backupNow()).rejects.toMatchObject({
      kind: 'conflict',
    });
    await render(<BackupScreen />);
    expect(await screen.findByTestId('backup-conflict')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('backup-conflict-restore'));
    expect(mockRouter.push).toHaveBeenCalledWith('/backup/restore');
    await fireEvent.press(screen.getByTestId('backup-conflict-overwrite'));
    expect(await screen.findByTestId('backup-notice')).toHaveTextContent(
      'Backed up from this phone.',
    );
    expect(server.latest()).toBe(3);
    expect(screen.queryByTestId('backup-conflict')).toBeNull();
  });

  it('turn off needs a confirmation naming the versions, then deletes them all', async () => {
    await backup.enable(PASS);
    await backup.backupNow();
    await render(<BackupScreen />);
    await screen.findByTestId('backup-version-2');
    await fireEvent.press(screen.getByTestId('backup-disable'));
    expect(screen.getByTestId('backup-off-confirm')).toHaveTextContent(
      /all 2 backup versions/,
    );
    await fireEvent.press(screen.getByTestId('backup-off-confirm-button'));
    expect(await screen.findByTestId('backup-notice')).toHaveTextContent(
      /Backup is off/,
    );
    expect(server.store).toHaveLength(0);
    expect(await screen.findByTestId('backup-off')).toBeOnTheScreen();
  });

  it('expired session -> error banner, not a crash', async () => {
    await backup.enable(PASS);
    ctx.client.clearAccessToken();
    await ctx.storage.setRefreshToken(tokenPair(0).refreshToken);
    backend.on('POST /auth/refresh', {
      status: 401,
      body: errorBody(
        401,
        'INVALID_GRANT',
        'The refresh token is invalid or expired. Sign in again.',
      ),
    });
    await render(<BackupScreen />);
    expect(
      await screen.findByTestId('backup-versions-error'),
    ).toHaveTextContent(/Sign in again/);
  });

  it('no backup service (not signed in) -> unavailable', async () => {
    setServices(ctx.services);
    await render(<BackupScreen />);
    expect(screen.getByTestId('backup-unavailable')).toBeOnTheScreen();
  });
});

describe('BackupEnableScreen / BackupChangePassphraseScreen', () => {
  it('blocks screenshots and shows the big "cannot be reset" warning', async () => {
    await render(<BackupEnableScreen />);
    expect(usePreventScreenCapture).toHaveBeenCalledWith('backup-enable');
    expect(screen.getByTestId('backup-warning')).toHaveTextContent(
      /nobody can reset/,
    );
  });

  it('validation: weak passphrase, mismatch, not acknowledged -> nothing sent', async () => {
    await render(<BackupEnableScreen />);
    await typePassphrase('password', 'pass');
    expect(screen.getByTestId('passphrase-strength')).toHaveTextContent(
      /Too short/,
    );
    await fireEvent.press(screen.getByTestId('backup-enable-submit'));
    expect(screen.getByTestId('backup-passphrase-error')).toHaveTextContent(
      /at least 14/,
    );
    expect(
      screen.getByTestId('backup-passphrase-confirm-error'),
    ).toHaveTextContent(/do not match/);
    expect(screen.getByTestId('backup-understood-error')).toBeOnTheScreen();
    expect(backend.calls('PUT /backups')).toHaveLength(0);
  });

  it('happy path: strength meter, upload, done -> back to /backup; fields cleared', async () => {
    await addAccount(ctx.vault, account({ secret: secretFor(1) }));
    await render(<BackupEnableScreen />);
    await typePassphrase(PASS);
    expect(screen.getByTestId('passphrase-strength')).toHaveTextContent(
      /Good|Strong/,
    );
    await fireEvent.press(screen.getByTestId('backup-understood'));
    await fireEvent.press(screen.getByTestId('backup-enable-submit'));
    expect(await screen.findByTestId('backup-enable-done')).toHaveTextContent(
      /Your accounts were backed up/,
    );
    expect(server.store).toHaveLength(1);
    await fireEvent.press(screen.getByTestId('backup-enable-finish'));
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/backup');
  });

  it('offline -> clear error, backup not turned on', async () => {
    useAppStatusStore.setState({ online: false });
    const offline = makeServices({ backend, online: () => false });
    await signIn(offline);
    await offline.vault.unlock();
    setServices({ ...offline.services, backup: newBackup(offline) });
    await render(<BackupEnableScreen />);
    await typePassphrase(PASS);
    await fireEvent.press(screen.getByTestId('backup-understood'));
    await fireEvent.press(screen.getByTestId('backup-enable-submit'));
    expect(await screen.findByTestId('error-banner')).toBeOnTheScreen();
    expect(screen.queryByTestId('backup-enable-done')).toBeNull();
  });

  it('change passphrase when backup is on', async () => {
    await backup.enable(PASS);
    await render(<BackupChangePassphraseScreen />);
    expect(screen.getByTestId('backup-change-screen')).toHaveTextContent(
      /Older backup versions still open/,
    );
    await typePassphrase(OTHER_PASS);
    await fireEvent.press(screen.getByTestId('backup-understood'));
    await fireEvent.press(screen.getByTestId('backup-change-submit'));
    expect(await screen.findByTestId('backup-change-done')).toHaveTextContent(
      /passphrase was changed/,
    );
    expect(server.store).toHaveLength(2);
  });
});

describe('BackupRestoreScreen', () => {
  async function serverBackupFromOldPhone(count: number) {
    const old = makeServices({ backend });
    await signIn(old);
    await old.vault.unlock();
    for (let i = 0; i < count; i += 1) {
      await addAccount(
        old.vault,
        account({ issuer: `Old ${i}`, secret: secretFor(30 + i) }),
      );
    }
    await newBackup(old).enable(PASS);
  }

  it('empty passphrase -> field error; wrong passphrase -> field error; vault untouched', async () => {
    await serverBackupFromOldPhone(2);
    await render(<BackupRestoreScreen />);
    expect(usePreventScreenCapture).toHaveBeenCalledWith('backup-restore');
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    expect(screen.getByTestId('restore-passphrase-error')).toHaveTextContent(
      'Enter your backup passphrase.',
    );
    await fireEvent.changeText(
      screen.getByTestId('restore-passphrase'),
      'not the passphrase',
    );
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    expect(
      await screen.findByTestId('restore-passphrase-error'),
    ).toHaveTextContent(/not correct/);
    expect(ctx.vault.listAccounts()).toHaveLength(0);
  });

  it('no backup on the server -> clear message', async () => {
    await render(<BackupRestoreScreen />);
    await fireEvent.changeText(screen.getByTestId('restore-passphrase'), PASS);
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    expect(await screen.findByTestId('backup-restore-error')).toHaveTextContent(
      /no backup/i,
    );
  });

  it('merge: preview, add to this phone, summary, done -> accounts', async () => {
    await serverBackupFromOldPhone(2);
    await addAccount(
      ctx.vault,
      account({ issuer: 'Mine', secret: secretFor(50) }),
    );
    await render(<BackupRestoreScreen />);
    await fireEvent.changeText(screen.getByTestId('restore-passphrase'), PASS);
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    expect(await screen.findByTestId('restore-preview')).toHaveTextContent(
      /version 1 .* has 2 accounts/,
    );
    await fireEvent.press(screen.getByTestId('restore-merge'));
    expect(await screen.findByTestId('backup-restore-done')).toHaveTextContent(
      /Added 2 accounts\. You now have 3\./,
    );
    expect(ctx.vault.listAccounts()).toHaveLength(3);
    await fireEvent.press(screen.getByTestId('backup-restore-finish'));
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/accounts');
  });

  it('replace asks for confirmation first; a chosen version is downloaded', async () => {
    await serverBackupFromOldPhone(1);
    setMockParams({ version: '1' });
    useVaultStore.setState({ accounts: [{ id: 'x' } as never] });
    await addAccount(
      ctx.vault,
      account({ issuer: 'Mine', secret: secretFor(51) }),
    );
    await render(<BackupRestoreScreen />);
    expect(screen.getByTestId('backup-restore-screen')).toHaveTextContent(
      /Backup version 1 will be downloaded/,
    );
    await fireEvent.changeText(screen.getByTestId('restore-passphrase'), PASS);
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    await fireEvent.press(await screen.findByTestId('restore-replace'));
    expect(screen.getByTestId('restore-choose')).toHaveTextContent(
      /Replace the 1 account on this phone/,
    );
    await fireEvent.press(screen.getByTestId('restore-replace-confirm'));
    expect(await screen.findByTestId('backup-restore-done')).toHaveTextContent(
      /replaced .* 1 account\./,
    );
    expect(ctx.vault.listAccounts().map((a) => a.issuer)).toEqual(['Old 0']);
    expect(backend.calls('GET /backups/1')).toHaveLength(1);
  });

  it('damaged local vault: explains, offers a single "restore" (replace)', async () => {
    await serverBackupFromOldPhone(1);
    useVaultStore.setState({ status: 'error' });
    await render(<BackupRestoreScreen />);
    expect(screen.getByTestId('backup-restore-damaged')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('restore-passphrase'), PASS);
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    expect(await screen.findByTestId('restore-choose')).toBeOnTheScreen();
    expect(screen.queryByTestId('restore-merge')).toBeNull();
    await fireEvent.press(screen.getByTestId('restore-replace-confirm'));
    expect(await screen.findByTestId('backup-restore-done')).toBeOnTheScreen();
  });

  it('leaving the screen forgets the unlocked backup key', async () => {
    await serverBackupFromOldPhone(1);
    const view = await render(<BackupRestoreScreen />);
    await fireEvent.changeText(screen.getByTestId('restore-passphrase'), PASS);
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    await screen.findByTestId('restore-choose');
    expect(backup.hasPendingRestore()).toBe(true);
    await act(async () => view.unmount());
    expect(backup.hasPendingRestore()).toBe(false);
  });

  it('download rate limited -> retry hint', async () => {
    await serverBackupFromOldPhone(1);
    backend.set('GET /backups/latest', {
      status: 429,
      body: errorBody(429, 'RATE_LIMITED', 'Too many requests.'),
      headers: { 'Retry-After': '60' },
    });
    await render(<BackupRestoreScreen />);
    await fireEvent.changeText(screen.getByTestId('restore-passphrase'), PASS);
    await fireEvent.press(screen.getByTestId('restore-unlock'));
    expect(await screen.findByTestId('backup-restore-error')).toHaveTextContent(
      /Try again in/,
    );
  });
});

// ---------------------------------------------------------------- recovery ----

describe('RecoveryCodesStatusScreen', () => {
  it('loading -> remaining count; enough codes -> no warning', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    backend.on('GET /me/recovery-codes/status', async () => {
      await gate;
      return { status: 200, body: { remaining: 8, total: 10, low: false } };
    });
    await render(<RecoveryCodesStatusScreen />);
    expect(screen.getByLabelText('Loading recovery codes')).toBeOnTheScreen();
    await act(async () => release());
    expect(
      await screen.findByTestId('recovery-status-remaining'),
    ).toHaveTextContent('8 of 10 codes left');
    expect(screen.queryByTestId('recovery-status-low')).toBeNull();
  });

  it('low -> warning; regenerate needs confirmation and shows the new codes once', async () => {
    backend.on('GET /me/recovery-codes/status', {
      status: 200,
      body: { remaining: 2, total: 10, low: true },
    });
    const codes = Array.from({ length: 10 }, (_, i) => `ABCDE-1234${i}`);
    backend.on('POST /me/recovery-codes', {
      status: 200,
      body: { recoveryCodes: codes },
    });
    await render(<RecoveryCodesStatusScreen />);
    expect(await screen.findByTestId('recovery-status-low')).toHaveTextContent(
      /Only 2 recovery codes left/,
    );
    await fireEvent.press(screen.getByTestId('recovery-status-regenerate'));
    await fireEvent.press(screen.getByTestId('recovery-status-confirm'));
    await waitFor(() =>
      expect(useAuthStore.getState().recoveryCodesToShow).toEqual(codes),
    );
    expect(
      backend.calls('POST /me/recovery-codes')[0]!.headers[
        'x-oneauth-signature'
      ],
    ).toBeDefined();
  });

  it('none left -> strong warning', async () => {
    backend.on('GET /me/recovery-codes/status', {
      status: 200,
      body: { remaining: 0, total: 10, low: true },
    });
    await render(<RecoveryCodesStatusScreen />);
    expect(await screen.findByTestId('recovery-status-none')).toHaveTextContent(
      /no recovery codes left/,
    );
  });

  it('error -> retry; biometric cancel on regenerate -> message, codes not shown', async () => {
    // 500 is not retried by the client (network errors on GET are).
    backend
      .on('GET /me/recovery-codes/status', {
        status: 500,
        body: errorBody(500, 'INTERNAL_ERROR', 'x'),
      })
      .on('GET /me/recovery-codes/status', {
        status: 200,
        body: { remaining: 5, total: 10, low: false },
      });
    await render(<RecoveryCodesStatusScreen />);
    expect(
      await screen.findByTestId('recovery-status-error'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('recovery-status-retry'));
    expect(
      await screen.findByTestId('recovery-status-remaining'),
    ).toHaveTextContent(/5 of 10/);
    ctx.keys.nextSignError = new DeviceKeyError('canceled', 'Cancelled');
    await fireEvent.press(screen.getByTestId('recovery-status-regenerate'));
    await fireEvent.press(screen.getByTestId('recovery-status-confirm'));
    expect(await screen.findByTestId('error-banner')).toBeOnTheScreen();
    expect(useAuthStore.getState().recoveryCodesToShow).toBeNull();
  });
});

describe('RecoveryRequestsScreen', () => {
  const request = (id: string, status: string) => ({
    id,
    status,
    requestedAt: '2026-12-07T10:00:00.000Z',
    delayUntil: '2026-12-08T10:00:00.000Z',
    expiresAt: '2026-12-14T10:00:00.000Z',
    decidedAt: null,
    ticketExpiresAt: null,
  });

  it('empty state', async () => {
    backend.on('GET /me/recovery-requests', {
      status: 200,
      body: { requests: [] },
    });
    await render(<RecoveryRequestsScreen />);
    expect(
      await screen.findByTestId('recovery-requests-empty'),
    ).toBeOnTheScreen();
  });

  it('pending request can be cancelled (signed); closed ones cannot', async () => {
    backend
      .on('GET /me/recovery-requests', {
        status: 200,
        body: {
          requests: [request('r1', 'pending'), request('r0', 'rejected')],
        },
      })
      .on('GET /me/recovery-requests', {
        status: 200,
        body: {
          requests: [request('r1', 'cancelled'), request('r0', 'rejected')],
        },
      });
    backend.on('POST /me/recovery-requests/r1/cancel', {
      status: 200,
      body: { status: 'cancelled' },
    });
    await render(<RecoveryRequestsScreen />);
    expect(await screen.findByTestId('recovery-request-r1')).toHaveTextContent(
      /Waiting for an administrator/,
    );
    expect(screen.queryByTestId('recovery-request-cancel-r0')).toBeNull();
    await fireEvent.press(screen.getByTestId('recovery-request-cancel-r1'));
    expect(
      await screen.findByTestId('recovery-requests-notice'),
    ).toHaveTextContent(/was cancelled/);
    expect(
      backend.calls('POST /me/recovery-requests/r1/cancel')[0]!.headers[
        'x-oneauth-signature'
      ],
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByTestId('recovery-request-cancel-r1')).toBeNull(),
    );
  });

  it('cancel too late (409) -> message; list error -> retry', async () => {
    backend
      .on('GET /me/recovery-requests', {
        status: 500,
        body: errorBody(500, 'INTERNAL_ERROR', 'x'),
      })
      .on('GET /me/recovery-requests', {
        status: 200,
        body: { requests: [request('r1', 'pending')] },
      });
    backend.on('POST /me/recovery-requests/r1/cancel', {
      status: 409,
      body: errorBody(
        409,
        'INVALID_STATE_TRANSITION',
        'This request can no longer be cancelled.',
      ),
    });
    await render(<RecoveryRequestsScreen />);
    await fireEvent.press(await screen.findByTestId('recovery-requests-retry'));
    await fireEvent.press(
      await screen.findByTestId('recovery-request-cancel-r1'),
    );
    expect(await screen.findByTestId('error-banner')).toBeOnTheScreen();
  });
});

describe('AssistedRecoveryScreen', () => {
  beforeEach(() => useAuthStore.getState().reset());

  it('validation: email required, reason too long -> nothing sent', async () => {
    await render(<AssistedRecoveryScreen />);
    await fireEvent.press(screen.getByTestId('assisted-submit'));
    expect(screen.getByTestId('assisted-email-error')).toBeOnTheScreen();
    await fireEvent.changeText(
      screen.getByTestId('assisted-email'),
      'alice@example.com',
    );
    await fireEvent.changeText(
      screen.getByTestId('assisted-reason'),
      'x'.repeat(501),
    );
    await fireEvent.press(screen.getByTestId('assisted-submit'));
    expect(screen.getByTestId('assisted-reason-error')).toHaveTextContent(
      /at most 500/,
    );
    expect(backend.requests).toHaveLength(0);
  });

  it('sends one line of reason; same answer for any email; double tap sends once', async () => {
    backend.on('POST /auth/recovery/request', {
      status: 202,
      body: { status: 'request_received' },
    });
    await render(<AssistedRecoveryScreen />);
    await fireEvent.changeText(
      screen.getByTestId('assisted-email'),
      ' alice@example.com ',
    );
    await fireEvent.changeText(
      screen.getByTestId('assisted-reason'),
      'lost my phone\n\non the train',
    );
    const submit = screen.getByTestId('assisted-submit');
    await act(async () => {
      fireEvent.press(submit);
      fireEvent.press(submit);
    });
    expect(
      await screen.findByTestId('assisted-recovery-sent'),
    ).toHaveTextContent(/If an account exists/);
    expect(backend.calls('POST /auth/recovery/request')).toHaveLength(1);
    expect(backend.calls('POST /auth/recovery/request')[0]!.body).toEqual({
      email: 'alice@example.com',
      reason: 'lost my phone on the train',
    });
    await fireEvent.press(screen.getByTestId('assisted-recovery-done'));
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/sign-in');
  });

  it('rate limited / network failure -> banner', async () => {
    backend.on('POST /auth/recovery/request', {
      status: 429,
      body: errorBody(429, 'RATE_LIMITED', 'x'),
      headers: { 'Retry-After': '30' },
    });
    await render(<AssistedRecoveryScreen />);
    await fireEvent.changeText(
      screen.getByTestId('assisted-email'),
      'alice@example.com',
    );
    await fireEvent.press(screen.getByTestId('assisted-submit'));
    expect(await screen.findByTestId('error-banner')).toHaveTextContent(
      'Try again in 30 seconds',
      { exact: false },
    );
  });
});

describe('RecoveryScreen: recovery ticket mode (Phase 5)', () => {
  it.each([
    ['', 'Enter the recovery ticket'],
    ['ABCDE-12345', 'does not look like'],
    ['ABCDE-FGHJK-MNPQR-STVW!', 'does not look like'],
  ])('validateRecoveryTicket(%j)', (value, message) => {
    expect(validateRecoveryTicket(value)).toMatch(message);
  });

  it('accepts 4 x 5 characters with or without dashes', () => {
    expect(validateRecoveryTicket('abcde-fghjk-mnpqr-stvwx')).toBeNull();
    expect(validateRecoveryTicket('ABCDE FGHJK MNPQR STVWX')).toBeNull();
  });

  it('toggle to ticket mode -> sends recoveryTicket (not recoveryCode) -> OTP', async () => {
    backend.on('POST /auth/recovery/use', {
      status: 200,
      body: {
        status: 'otp_required',
        otpId: 'otp_abcdefghijklmnopqr',
        expiresIn: 300,
      },
    });
    await render(<RecoveryScreen />);
    await fireEvent.press(screen.getByTestId('recovery-mode-toggle'));
    expect(screen.getByTestId('recovery-screen')).toHaveTextContent(
      /Use a recovery ticket/,
    );
    await fireEvent.changeText(
      screen.getByTestId('recovery-email'),
      'alice@example.com',
    );
    await fireEvent.changeText(
      screen.getByTestId('recovery-password'),
      'violet-harbor-lantern-93',
    );
    await fireEvent.changeText(
      screen.getByTestId('recovery-code'),
      'abcde-fghjk-mnpqr-stvwx',
    );
    await fireEvent.press(screen.getByTestId('recovery-submit'));
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith('/verify-otp'),
    );
    const body = backend.calls('POST /auth/recovery/use')[0]!.body as Record<
      string,
      unknown
    >;
    expect(body).toEqual({
      email: 'alice@example.com',
      password: 'violet-harbor-lantern-93',
      recoveryTicket: 'ABCDE-FGHJK-MNPQR-STVWX',
    });
  });

  it('"no code at all" -> ask an administrator', async () => {
    await render(<RecoveryScreen />);
    await fireEvent.press(screen.getByTestId('recovery-assisted'));
    expect(mockRouter.push).toHaveBeenCalledWith('/assisted-recovery');
  });
});

// ----------------------------------------------------------------- devices ----

describe('DevicesScreen (Phase 5)', () => {
  const OTHER = '0193f0a0-0000-7000-8000-000000000002';

  it.each([
    ['', 'Enter a name.'],
    ['   ', 'Enter a name.'],
    ['x'.repeat(65), 'at most 64'],
    ['bad\u0007name', 'letters, numbers'],
  ])('validateDeviceName(%j)', (value, message) => {
    expect(validateDeviceName(value)).toMatch(message);
  });

  it('valid names (emoji count as one character)', () => {
    expect(validateDeviceName('Alice’s Pixel 📱')).toBeNull();
    expect(validateDeviceName('📱'.repeat(64))).toBeNull();
  });

  it('this-phone badge from isCurrent; rename (signed) -> notice + reload', async () => {
    backend
      .on('GET /devices', {
        status: 200,
        body: {
          devices: [
            deviceView({ isCurrent: true }),
            deviceView({
              id: OTHER,
              displayName: 'Old phone',
              isCurrent: false,
            }),
          ],
        },
      })
      .on('GET /devices', {
        status: 200,
        body: {
          devices: [
            deviceView({ isCurrent: true }),
            deviceView({ id: OTHER, displayName: 'Work phone' }),
          ],
        },
      });
    backend.on(`PATCH /devices/${OTHER}`, {
      status: 200,
      body: deviceView({ id: OTHER, displayName: 'Work phone' }),
    });
    await render(<DevicesScreen />);
    expect(
      await screen.findByTestId(`device-current-${DEVICE_ID}`),
    ).toHaveTextContent('This phone');
    expect(screen.queryByTestId(`device-current-${OTHER}`)).toBeNull();
    await fireEvent.press(screen.getByTestId(`device-rename-${OTHER}`));
    await fireEvent.changeText(
      screen.getByTestId(`device-name-input-${OTHER}`),
      '  Work phone  ',
    );
    await fireEvent.press(screen.getByTestId(`device-name-save-${OTHER}`));
    expect(await screen.findByTestId('devices-notice')).toHaveTextContent(
      'Device renamed.',
    );
    const call = backend.calls(`PATCH /devices/${OTHER}`)[0]!;
    expect(call.body).toEqual({ displayName: 'Work phone' });
    expect(call.headers['x-oneauth-signature']).toBeDefined();
    expect(await screen.findByTestId(`device-${OTHER}`)).toHaveTextContent(
      /Work phone/,
    );
  });

  it('rename validation error -> nothing sent', async () => {
    backend.on('GET /devices', {
      status: 200,
      body: { devices: [deviceView({ isCurrent: true })] },
    });
    await render(<DevicesScreen />);
    await fireEvent.press(
      await screen.findByTestId(`device-rename-${DEVICE_ID}`),
    );
    await fireEvent.changeText(
      screen.getByTestId(`device-name-input-${DEVICE_ID}`),
      '   ',
    );
    await fireEvent.press(screen.getByTestId(`device-name-save-${DEVICE_ID}`));
    expect(
      screen.getByTestId(`device-name-input-${DEVICE_ID}-error`),
    ).toHaveTextContent('Enter a name.');
    expect(backend.calls(`PATCH /devices/${DEVICE_ID}`)).toHaveLength(0);
  });

  it('rename: network failure -> banner, editor stays open', async () => {
    backend.on('GET /devices', {
      status: 200,
      body: { devices: [deviceView({ isCurrent: true })] },
    });
    backend.on(`PATCH /devices/${DEVICE_ID}`, () => {
      throw new TypeError('Network request failed');
    });
    await render(<DevicesScreen />);
    await fireEvent.press(
      await screen.findByTestId(`device-rename-${DEVICE_ID}`),
    );
    await fireEvent.changeText(
      screen.getByTestId(`device-name-input-${DEVICE_ID}`),
      'New name',
    );
    await fireEvent.press(screen.getByTestId(`device-name-save-${DEVICE_ID}`));
    expect(await screen.findByTestId('error-banner')).toBeOnTheScreen();
    expect(
      screen.getByTestId(`device-name-input-${DEVICE_ID}`),
    ).toBeOnTheScreen();
  });

  it('shows key protection and app check per device', async () => {
    backend.on('GET /devices', {
      status: 200,
      body: { devices: [deviceView({ isCurrent: true })] },
    });
    await render(<DevicesScreen />);
    expect(
      await screen.findByTestId(`device-security-${DEVICE_ID}`),
    ).toHaveTextContent(/StrongBox|strongbox/i);
  });
});

// ------------------------------------------- settings / status / accounts ----

describe('Settings, sign-out choices, status screens (Phase 5)', () => {
  it('low recovery codes warning + links to backup / codes / requests', async () => {
    backend.on('GET /me', {
      status: 200,
      body: meView({ unusedRecoveryCodes: 2 }),
    });
    await render(<SettingsScreen />);
    expect(await screen.findByTestId('profile-codes-low')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('settings-backup'));
    expect(mockRouter.push).toHaveBeenCalledWith('/backup');
    await fireEvent.press(screen.getByTestId('settings-recovery-status'));
    expect(mockRouter.push).toHaveBeenCalledWith('/recovery-codes-status');
    await fireEvent.press(screen.getByTestId('settings-recovery-requests'));
    expect(mockRouter.push).toHaveBeenCalledWith('/recovery-requests');
  });

  it('sign out offers "keep accounts" and "erase accounts"; erase wipes the vault', async () => {
    backend.on('GET /me', { status: 200, body: meView() });
    backend.on('POST /auth/logout', { status: 204 });
    await addAccount(ctx.vault, account({ secret: secretFor(9) }));
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-signout'));
    expect(screen.getByTestId('signout-choices')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('signout-erase'));
    await waitFor(() =>
      expect(useAuthStore.getState().status).toBe('signedOut'),
    );
    ctx.vault.lock();
    await ctx.vault.unlock();
    expect(ctx.vault.listAccounts()).toHaveLength(0);
    expect(await ctx.storage.getBackupKey()).toBeNull();
  });

  it('sign out "keep accounts" keeps the vault', async () => {
    backend.on('GET /me', { status: 200, body: meView() });
    backend.on('POST /auth/logout', { status: 204 });
    await addAccount(ctx.vault, account({ secret: secretFor(10) }));
    await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('settings-signout'));
    await fireEvent.press(screen.getByTestId('signout-confirm'));
    await waitFor(() =>
      expect(useAuthStore.getState().status).toBe('signedOut'),
    );
    ctx.vault.lock();
    await ctx.vault.unlock();
    expect(ctx.vault.listAccounts()).toHaveLength(1);
  });

  it('device removed -> "This phone was removed" + data erased text', async () => {
    useAuthStore.setState({ sessionEnded: 'device_revoked' });
    await render(<DeviceRevokedScreen />);
    expect(screen.getByText('This phone was removed')).toBeOnTheScreen();
    expect(screen.getByTestId('device-revoked-wiped')).toHaveTextContent(
      /erased its data/,
    );
  });

  it('accounts: damaged vault while signed in -> "Restore from backup"', async () => {
    useVaultStore.setState({
      status: 'error',
      accounts: [],
      error: {
        kind: 'key_missing',
        message: 'The key that protects your accounts is missing.',
      } as never,
    });
    await render(<AccountsScreen />);
    await fireEvent.press(await screen.findByTestId('vault-restore'));
    expect(mockRouter.push).toHaveBeenCalledWith('/backup/restore');
  });
});
