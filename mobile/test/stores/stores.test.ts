import { maskEmail, useAuthStore } from '../../src/stores/authStore';
import { useAppStatusStore } from '../../src/stores/appStatusStore';
import { shouldLock, useLockStore } from '../../src/stores/lockStore';
import {
  DEFAULT_SETTINGS,
  parseSettings,
  useSettingsStore,
} from '../../src/stores/settingsStore';

describe('lock timeout', () => {
  beforeEach(() => useLockStore.setState({ locked: false, backgroundedAt: null }));

  it.each([
    [null, 10_000, 60, false],
    [0, 59_999, 60, false],
    [0, 60_000, 60, true],
    [0, 1, 0, true],
    [10_000, 5_000, 60, true], // clock moved backwards
  ])('shouldLock(%j, %j, %j) = %j', (bg, now, timeout, expected) => {
    expect(shouldLock(bg, now, timeout)).toBe(expected);
  });

  it('locks after the timeout in background (default 1 min)', () => {
    const s = useLockStore.getState();
    s.markBackground(1_000);
    expect(useLockStore.getState().evaluateForeground(61_000, 60, true)).toBe(true);
    expect(useLockStore.getState().locked).toBe(true);
  });

  it('does not lock for a short trip to the background', () => {
    useLockStore.getState().markBackground(1_000);
    expect(useLockStore.getState().evaluateForeground(30_000, 60, true)).toBe(false);
    expect(useLockStore.getState().locked).toBe(false);
    expect(useLockStore.getState().backgroundedAt).toBeNull();
  });

  it('the first background timestamp wins', () => {
    useLockStore.getState().markBackground(1_000);
    useLockStore.getState().markBackground(50_000);
    expect(useLockStore.getState().backgroundedAt).toBe(1_000);
  });

  it('disabled lock never locks', () => {
    useLockStore.getState().markBackground(0);
    expect(useLockStore.getState().evaluateForeground(10_000_000, 60, false)).toBe(false);
  });

  it('unlock clears the state', () => {
    useLockStore.setState({ locked: true, backgroundedAt: 5 });
    useLockStore.getState().unlock();
    expect(useLockStore.getState()).toMatchObject({ locked: false, backgroundedAt: null });
  });
});

describe('authStore', () => {
  beforeEach(() => useAuthStore.getState().reset());

  it('OTP -> registration -> signed in (recovery codes kept to show once)', () => {
    const s = useAuthStore.getState();
    s.startOtp({ email: 'a@b.co', otpId: 'o'.repeat(20), purpose: 'sign_in', expiresAt: 1, resendAvailableAt: 1 });
    s.setPendingRegistration({ registrationTicket: 't', nonce: 'n', expiresAt: 1 });
    expect(useAuthStore.getState().pendingOtp).toBeNull();
    s.completeSignIn({ deviceId: 'dev', recoveryCodes: ['A', 'B'] });
    expect(useAuthStore.getState()).toMatchObject({
      status: 'signedIn',
      deviceId: 'dev',
      pendingRegistration: null,
      recoveryCodesToShow: ['A', 'B'],
    });
    s.confirmRecoveryCodesSaved();
    expect(useAuthStore.getState().recoveryCodesToShow).toBeNull();
  });

  it('endSession clears everything and remembers why', () => {
    const s = useAuthStore.getState();
    s.completeSignIn({ deviceId: 'dev' });
    s.endSession('revoked');
    expect(useAuthStore.getState()).toMatchObject({ status: 'signedOut', deviceId: null, sessionEnded: 'revoked' });
    s.acknowledgeSessionEnded();
    expect(useAuthStore.getState().sessionEnded).toBeNull();
    s.endSession('signed_out');
    expect(useAuthStore.getState().sessionEnded).toBeNull();
  });

  it('local mode', () => {
    useAuthStore.getState().enterLocalMode();
    expect(useAuthStore.getState().status).toBe('local');
  });

  it.each([
    ['alice@example.com', 'a****@example.com'],
    ['ab@x.io', 'a**@x.io'],
    ['nope', 'nope'],
  ])('maskEmail(%s)', (input, expected) => {
    expect(maskEmail(input)).toBe(expected);
  });
});

describe('settingsStore', () => {
  it('parseSettings falls back to defaults on garbage', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('not json')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"lockTimeoutSeconds":-5}')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"theme":"dark"}')).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark' });
  });

  it('defaults: lock on, 60 s, system theme, next code hidden', () => {
    expect(DEFAULT_SETTINGS).toEqual({ lockEnabled: true, lockTimeoutSeconds: 60, theme: 'system', showNextCode: false });
  });

  it('hydrates and persists updates', async () => {
    const saved: string[] = [];
    await useSettingsStore.getState().hydrate({
      load: async () => '{"lockTimeoutSeconds":300}',
      save: async (json) => {
        saved.push(json);
      },
    });
    expect(useSettingsStore.getState().lockTimeoutSeconds).toBe(300);
    await useSettingsStore.getState().update({ lockEnabled: false });
    expect(JSON.parse(saved.at(-1)!)).toEqual({ lockEnabled: false, lockTimeoutSeconds: 300, theme: 'system', showNextCode: false });
  });

  it('a failing load still hydrates with defaults', async () => {
    await useSettingsStore.getState().hydrate({
      load: async () => {
        throw new Error('keychain locked');
      },
      save: async () => undefined,
    });
    expect(useSettingsStore.getState().hydrated).toBe(true);
  });
});

describe('appStatusStore pending link', () => {
  it('take returns the link once, only for the right kind', () => {
    const s = useAppStatusStore.getState();
    s.setPendingLink({ kind: 'invite', token: 't'.repeat(30) });
    expect(s.takePendingLink('reset')).toBeNull();
    expect(s.takePendingLink('invite')).toEqual({ kind: 'invite', token: 't'.repeat(30) });
    expect(s.takePendingLink('invite')).toBeNull();
  });
});
