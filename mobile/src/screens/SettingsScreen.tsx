import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import type { Me } from '../api/schemas';
import { getEnv } from '../config/env';
import { runGeneratorSelfTest, type SelfTestResult } from '../otp/selfTest';
import { userMessage } from '../features/errors/messages';
import { appVersion, services, signOut } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import { useBackupStore } from '../stores/backupStore';
import { LOCK_TIMEOUT_OPTIONS, useSettingsStore } from '../stores/settingsStore';
import {
  ChevronRight,
  CloudUpload,
  FlaskConical,
  KeyRound,
  LifeBuoy,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserCheck,
} from 'lucide-react-native';
import {
  AppText,
  Button,
  Checkbox,
  ErrorBanner,
  InfoBox,
  LoadingView,
  Screen,
} from '../ui/components';
import { IntegrityBanner } from '../ui/IntegrityBanner';
import { Badge, Card, Divider, ListRow, SectionLabel } from '../ui/kit';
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
  const backupEnabled = useBackupStore((s) => s.enabled);
  const backupPending = useBackupStore((s) => s.pending);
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

  const backupLabel =
    backupEnabled === null
      ? 'Encrypted backup'
      : backupEnabled
        ? backupPending
          ? 'Encrypted backup: on (changes waiting)'
          : 'Encrypted backup: on'
        : 'Encrypted backup: off';
  const icon = (Icon: typeof Smartphone, color = t.colors.primary) => <Icon size={20} color={color} strokeWidth={1.75} />;

  return (
    <Screen testID="settings-screen">
      <AppText variant="heading">Settings</AppText>
      <ErrorBanner message={banner} />
      <IntegrityBanner />

      {signedIn ? (
        <View style={{ gap: t.spacing.sm }} testID="settings-profile">
          <SectionLabel>Account</SectionLabel>
          <Card>
            {profile.kind === 'loading' ? <LoadingView label="Loading profile" /> : null}
            {profile.kind === 'error' ? (
              <>
                <ErrorBanner message={profile.message} testID="profile-error" />
                <Button label="Try again" variant="secondary" onPress={loadProfile} testID="profile-retry" />
              </>
            ) : null}
            {profile.kind === 'loaded' ? (
              <View style={{ gap: t.spacing.sm }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.gutter }}>
                  <View
                    importantForAccessibility="no-hide-descendants"
                    accessibilityElementsHidden
                    style={{
                      width: 48,
                      height: 48,
                      borderRadius: 24,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: t.colors.primaryContainer,
                    }}
                  >
                    <AppText style={{ fontFamily: t.family.bold, color: t.colors.onPrimaryContainer, fontSize: 18 }}>
                      {(profile.me.name || profile.me.email).trim().charAt(0).toUpperCase()}
                    </AppText>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {profile.me.name ? <AppText variant="label">{profile.me.name}</AppText> : null}
                    <AppText variant={profile.me.name ? 'small' : 'label'} numberOfLines={1} testID="profile-email">
                      {profile.me.email}
                    </AppText>
                  </View>
                </View>
                <AppText variant="small" testID="profile-codes">
                  Unused recovery codes: {profile.me.unusedRecoveryCodes}
                </AppText>
                {profile.me.unusedRecoveryCodes <= 2 ? (
                  <InfoBox tone="warning" testID="profile-codes-low-box">
                    <AppText testID="profile-codes-low" style={{ color: t.colors.text }}>
                      {profile.me.unusedRecoveryCodes === 0
                        ? 'You have no recovery codes left. Create new ones.'
                        : 'You are running low on recovery codes. Create new ones.'}
                    </AppText>
                  </InfoBox>
                ) : null}
              </View>
            ) : null}
          </Card>

          <SectionLabel>Security</SectionLabel>
          <Card style={{ paddingVertical: 6, gap: 0 }}>
            <ListRow title="My devices" icon={icon(Smartphone)} onPress={() => router.push('/devices')} testID="settings-devices" />
            <Divider />
            <ListRow
              title="Change password"
              icon={icon(KeyRound)}
              onPress={() => router.push('/change-password')}
              testID="settings-change-password"
            />
            <Divider />
            {/* Phase 5 */}
            <ListRow
              title="Encrypted backup"
              accessibilityLabel={backupLabel}
              icon={icon(CloudUpload)}
              trailing={
                backupEnabled === null ? undefined : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Badge
                      label={backupEnabled ? (backupPending ? 'Waiting' : 'On') : 'Off'}
                      tone={backupEnabled ? (backupPending ? 'warning' : 'success') : 'neutral'}
                    />
                    <ChevronRight size={20} color={t.colors.textMuted} strokeWidth={1.75} />
                  </View>
                )
              }
              onPress={() => router.push('/backup')}
              testID="settings-backup"
            />
            <Divider />
            <ListRow
              title="Recovery codes"
              icon={icon(LifeBuoy)}
              onPress={() => router.push('/recovery-codes-status')}
              testID="settings-recovery-status"
            />
            <Divider />
            <ListRow
              title="Account recovery requests"
              icon={icon(UserCheck)}
              onPress={() => router.push('/recovery-requests')}
              testID="settings-recovery-requests"
            />
            <Divider />
            {confirm === 'codes' ? (
              <View style={{ gap: t.spacing.sm, paddingVertical: t.spacing.sm }}>
                <AppText>New codes replace all your unused codes. Continue?</AppText>
                <Button label="Create new codes" onPress={regenerateCodes} testID="codes-confirm" />
                <Button label="Cancel" variant="link" onPress={() => setConfirm(null)} />
              </View>
            ) : (
              <ListRow
                title="New recovery codes"
                icon={icon(RefreshCw)}
                onPress={() => setConfirm('codes')}
                testID="settings-codes"
              />
            )}
          </Card>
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

      <SectionLabel>App lock</SectionLabel>
      <Card>
        <Checkbox
          label="Ask for fingerprint, face or PIN to open OneAuth"
          checked={settings.lockEnabled}
          onChange={(v) => void settings.update({ lockEnabled: v })}
          testID="settings-lock-enabled"
        />
        <Divider />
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
      </Card>

      <SectionLabel>Appearance</SectionLabel>
      <Card>
        {(['system', 'light', 'dark'] as const).map((theme) => (
          <Checkbox
            key={theme}
            label={theme === 'system' ? 'Same as phone' : theme === 'light' ? 'Light' : 'Dark'}
            checked={settings.theme === theme}
            onChange={() => void settings.update({ theme })}
            testID={`settings-theme-${theme}`}
          />
        ))}
      </Card>

      <SectionLabel>Codes</SectionLabel>
      <Card testID="settings-codes-section">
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
          icon={icon(FlaskConical)}
        />
        {selfTest ? (
          <AppText testID="settings-self-test-result" variant={selfTest.ok ? 'body' : 'error'}>
            {selfTest.ok
              ? `Code generator OK: ${selfTest.passed}/${selfTest.total} official test vectors passed.`
              : `Code generator FAILED: ${selfTest.passed}/${selfTest.total} test vectors passed. Do not rely on the codes; contact support.`}
          </AppText>
        ) : null}
      </Card>

      {signedIn ? (
        confirm === 'signout' ? (
          <Card tone="danger" testID="signout-choices">
            <AppText>
              Sign out of this phone? You will need your password and an email
              code to sign in again. This phone stops being one of your devices.
            </AppText>
            <AppText variant="small">
              Keep your authenticator accounts on this phone (they keep working
              offline), or erase them{backupEnabled ? ' (your encrypted backup is not affected)' : ''}.
            </AppText>
            <Button
              label="Sign out, keep my accounts on this phone"
              variant="danger"
              onPress={() => signOut()}
              testID="signout-confirm"
            />
            <Button
              label="Sign out and erase my accounts from this phone"
              variant="secondary"
              onPress={() => signOut(undefined, { eraseAccounts: true })}
              testID="signout-erase"
            />
            <Button label="Cancel" variant="link" onPress={() => setConfirm(null)} />
          </Card>
        ) : (
          <Button
            label="Sign out"
            variant="danger"
            onPress={() => setConfirm('signout')}
            testID="settings-signout"
            icon={icon(LogOut, t.colors.onDanger)}
          />
        )
      ) : null}

      <View testID="settings-about" style={{ alignItems: 'center', gap: 4, paddingVertical: t.spacing.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <ShieldCheck size={16} color={t.colors.textMuted} strokeWidth={2} />
          <AppText variant="small" style={{ fontFamily: t.family.semibold }} accessibilityRole="header">
            About
          </AppText>
        </View>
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
