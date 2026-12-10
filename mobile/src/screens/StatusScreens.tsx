import { useRouter } from 'expo-router';
import { useAppStatusStore } from '../stores/appStatusStore';
import { useAuthStore } from '../stores/authStore';
import { Download, ServerCrash, ShieldOff } from 'lucide-react-native';
import { AppText, Button, InfoBox, Screen } from '../ui/components';
import { StatusHero } from '../ui/kit';
import { useTheme } from '../ui/theme';
import { appVersion } from '../services/app';

/** 426 APP_UPDATE_REQUIRED: nothing else is reachable until the app is updated. */
export function UpdateRequiredScreen() {
  const t = useTheme();
  const message = useAppStatusStore((s) => s.updateRequired?.message);
  return (
    <Screen testID="update-required-screen">
      <StatusHero icon={<Download size={40} color={t.colors.primary} strokeWidth={1.5} />} title="Update OneAuth" />
      <AppText style={{ textAlign: 'center' }}>{message ?? 'This version of OneAuth is no longer supported.'}</AppText>
      <InfoBox>
        <AppText>
          Install the latest version from your app store, then open OneAuth
          again. Installed version: {appVersion()}.
        </AppText>
      </InfoBox>
    </Screen>
  );
}

/** Refresh refused (device removed / revoked) or device key invalidated. */
export function DeviceRevokedScreen() {
  const router = useRouter();
  const t = useTheme();
  const reason = useAuthStore((s) => s.sessionEnded);
  const acknowledge = useAuthStore((s) => s.acknowledgeSessionEnded);
  const keyChanged = reason === 'key_invalidated';
  const wiped = reason === 'device_revoked';
  return (
    <Screen testID="device-revoked-screen">
      <StatusHero
        tone="danger"
        icon={<ShieldOff size={40} color={t.colors.danger} strokeWidth={1.5} />}
        title={keyChanged ? 'Sign in again' : wiped ? 'This phone was removed' : 'You were signed out'}
      />
      <AppText testID="device-revoked-reason">
        {keyChanged
          ? 'The fingerprints or faces on this phone changed, so OneAuth switched off this phone’s key for your safety.'
          : wiped
            ? 'This phone was removed from your OneAuth account (from another phone or by an administrator). If you did not do this, sign in on a trusted phone and change your password.'
            : 'This phone was removed from your account, or your session ended. If you did not do this, change your password.'}
      </AppText>
      <AppText variant="muted" testID="device-revoked-wiped">
        {wiped
          ? 'For your safety OneAuth erased its data on this phone: your authenticator accounts, keys and sign-in. If backup was on, restore your accounts after signing in again.'
          : 'Local data for your account was removed from this phone.'}
      </AppText>
      <Button
        label="Sign in again"
        onPress={() => {
          acknowledge();
          router.replace('/sign-in');
        }}
        testID="device-revoked-sign-in"
      />
    </Screen>
  );
}

/** EXPO_PUBLIC_* config is invalid: shown instead of the app (dev builds). */
export function ConfigErrorScreen({ problems }: { problems: string[] }) {
  const t = useTheme();
  return (
    <Screen testID="config-error-screen">
      <StatusHero
        tone="danger"
        icon={<ServerCrash size={40} color={t.colors.danger} strokeWidth={1.5} />}
        title="App configuration error"
      />
      {problems.map((p) => (
        <AppText key={p} variant="error">
          {p}
        </AppText>
      ))}
      <AppText variant="muted">Fix mobile/.env and rebuild the app.</AppText>
    </Screen>
  );
}
