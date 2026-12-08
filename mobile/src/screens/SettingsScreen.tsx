import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import type { Me } from '../api/schemas';
import { getEnv } from '../config/env';
import { runGeneratorSelfTest, type SelfTestResult } from '../otp/selfTest';
import { userMessage } from '../features/errors/messages';
import { appVersion, services, signOut } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import { LOCK_TIMEOUT_OPTIONS, useSettingsStore } from '../stores/settingsStore';
import {
  AppText,
  Button,
  Checkbox,
  ErrorBanner,
  LoadingView,
  Screen,
} from '../ui/components';
import { useTheme } from '../ui/theme';

function timeoutLabel(seconds: number): string {
  if (seconds === 0) return 'Immediately';
  if (seconds < 60) return `${seconds} seconds`;
  return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
}

type ProfileState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; me: Me };

/** Doc 5.1 A10: profile, security, devices, recovery codes, sign out, about. */
export default function SettingsScreen() {
  const router = useRouter();
  const t = useTheme();
  const status = useAuthStore((s) => s.status);
  const setUser = useAuthStore((s) => s.setUser);
  const showRecoveryCodes = useAuthStore((s) => s.showRecoveryCodes);
  const reset = useAuthStore((s) => s.reset);
  const settings = useSettingsStore();
  const [profile, setProfile] = useState<ProfileState>({ kind: 'loading' });
  const [confirm, setConfirm] = useState<'signout' | 'codes' | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [selfTest, setSelfTest] = useState<SelfTestResult | null>(null);
  const signedIn = status === 'signedIn';

  // The result is applied from promise callbacks only (no synchronous
  // setState in the effect; the initial state is already 'loading').
  const fetchProfile = useCallback(
    (isActive: () => boolean = () => true) =>
      services()
        .api.me()
        .then(
          (me) => {
            if (!isActive()) return;
            setUser(me);
            setProfile({ kind: 'loaded', me });
          },
          (error: unknown) => {
            if (isActive()) setProfile({ kind: 'error', message: userMessage(error) });
          },
        ),
    [setUser],
  );

  const loadProfile = useCallback(async () => {
    setProfile({ kind: 'loading' });
    await fetchProfile();
  }, [fetchProfile]);

  useEffect(() => {
    if (!signedIn) return undefined;
    let active = true;
    void fetchProfile(() => active);
    return () => {
      active = false;
    };
  }, [signedIn, fetchProfile]);

  const regenerateCodes = async () => {
    setBanner(null);
    try {
      const { recoveryCodes } = await services().api.regenerateRecoveryCodes();
      setConfirm(null);
      showRecoveryCodes(recoveryCodes);
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="settings-screen">
      <AppText variant="heading">Settings</AppText>
      <ErrorBanner message={banner} />

      {signedIn ? (
        <View style={{ gap: t.spacing.sm }} testID="settings-profile">
          <AppText variant="title">Account</AppText>
          {profile.kind === 'loading' ? <LoadingView label="Loading profile" /> : null}
          {profile.kind === 'error' ? (
            <>
              <ErrorBanner message={profile.message} testID="profile-error" />
              <Button label="Try again" variant="secondary" onPress={loadProfile} testID="profile-retry" />
            </>
          ) : null}
          {profile.kind === 'loaded' ? (
            <>
              <AppText testID="profile-email">{profile.me.email}</AppText>
              {profile.me.name ? <AppText variant="muted">{profile.me.name}</AppText> : null}
              <AppText variant="small" testID="profile-codes">
                Unused recovery codes: {profile.me.unusedRecoveryCodes}
              </AppText>
            </>
          ) : null}
          <Button
            label="My devices"
            variant="secondary"
            onPress={() => router.push('/devices')}
            testID="settings-devices"
          />
          <Button
            label="Change password"
            variant="secondary"
            onPress={() => router.push('/change-password')}
            testID="settings-change-password"
          />
          {confirm === 'codes' ? (
            <View style={{ gap: t.spacing.sm }}>
              <AppText>
                New codes replace all your unused codes. Continue?
              </AppText>
              <Button label="Create new codes" onPress={regenerateCodes} testID="codes-confirm" />
              <Button label="Cancel" variant="link" onPress={() => setConfirm(null)} />
            </View>
          ) : (
            <Button
              label="New recovery codes"
              variant="secondary"
              onPress={() => setConfirm('codes')}
              testID="settings-codes"
            />
          )}
        </View>
      ) : (
        <Button
          label="Sign in to my OneAuth account"
          onPress={() => {
            reset();
            router.replace('/sign-in');
          }}
          testID="settings-sign-in"
        />
      )}

      <View style={{ gap: t.spacing.sm }}>
        <AppText variant="title">App lock</AppText>
        <Checkbox
          label="Ask for fingerprint, face or PIN to open OneAuth"
          checked={settings.lockEnabled}
          onChange={(v) => void settings.update({ lockEnabled: v })}
          testID="settings-lock-enabled"
        />
        <AppText variant="small">Lock again after the app is in the background for:</AppText>
        {LOCK_TIMEOUT_OPTIONS.map((seconds) => (
          <Checkbox
            key={seconds}
            label={timeoutLabel(seconds)}
            checked={settings.lockTimeoutSeconds === seconds}
            onChange={() => void settings.update({ lockTimeoutSeconds: seconds })}
            testID={`settings-timeout-${seconds}`}
          />
        ))}
      </View>

      <View style={{ gap: t.spacing.sm }}>
        <AppText variant="title">Appearance</AppText>
        {(['system', 'light', 'dark'] as const).map((theme) => (
          <Checkbox
            key={theme}
            label={theme === 'system' ? 'Same as phone' : theme === 'light' ? 'Light' : 'Dark'}
            checked={settings.theme === theme}
            onChange={() => void settings.update({ theme })}
            testID={`settings-theme-${theme}`}
          />
        ))}
      </View>

      <View style={{ gap: t.spacing.sm }} testID="settings-codes-section">
        <AppText variant="title">Codes</AppText>
        <Checkbox
          label="Show the next code under the current one"
          checked={settings.showNextCode}
          onChange={(v) => void settings.update({ showNextCode: v })}
          testID="settings-show-next-code"
        />
        <Button
          label="Check the code generator"
          variant="secondary"
          onPress={() => setSelfTest(runGeneratorSelfTest())}
          accessibilityHint="Runs the official test vectors on this phone"
          testID="settings-self-test"
        />
        {selfTest ? (
          <AppText testID="settings-self-test-result" variant={selfTest.ok ? 'body' : 'error'}>
            {selfTest.ok
              ? `Code generator OK: ${selfTest.passed}/${selfTest.total} official test vectors passed.`
              : `Code generator FAILED: ${selfTest.passed}/${selfTest.total} test vectors passed. Do not rely on the codes; contact support.`}
          </AppText>
        ) : null}
      </View>

      {signedIn ? (
        confirm === 'signout' ? (
          <View style={{ gap: t.spacing.sm }}>
            <AppText>Sign out of this phone? You will need your password and an email code to sign in again. Your authenticator codes stay on this phone.</AppText>
            <Button label="Sign out" variant="danger" onPress={() => signOut()} testID="signout-confirm" />
            <Button label="Cancel" variant="link" onPress={() => setConfirm(null)} />
          </View>
        ) : (
          <Button
            label="Sign out"
            variant="danger"
            onPress={() => setConfirm('signout')}
            testID="settings-signout"
          />
        )
      ) : null}

      <View testID="settings-about">
        <AppText variant="title">About</AppText>
        <AppText variant="small" testID="settings-version">
          Version {appVersion()} ({safeEnvName()})
        </AppText>
      </View>
    </Screen>
  );
}

function safeEnvName(): string {
  try {
    return getEnv().appEnv;
  } catch {
    return 'unknown';
  }
}
