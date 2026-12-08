import { useRouter } from 'expo-router';
import { useAppStatusStore } from '../stores/appStatusStore';
import { useAuthStore } from '../stores/authStore';
import { AppText, Button, InfoBox, Screen } from '../ui/components';
import { appVersion } from '../services/app';

/** 426 APP_UPDATE_REQUIRED: nothing else is reachable until the app is updated. */
export function UpdateRequiredScreen() {
  const message = useAppStatusStore((s) => s.updateRequired?.message);
  return (
    <Screen testID="update-required-screen">
      <AppText variant="heading">Update OneAuth</AppText>
      <AppText>{message ?? 'This version of OneAuth is no longer supported.'}</AppText>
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
  const reason = useAuthStore((s) => s.sessionEnded);
  const acknowledge = useAuthStore((s) => s.acknowledgeSessionEnded);
  const keyChanged = reason === 'key_invalidated';
  return (
    <Screen testID="device-revoked-screen">
      <AppText variant="heading">
        {keyChanged ? 'Sign in again' : 'You were signed out'}
      </AppText>
      <AppText testID="device-revoked-reason">
        {keyChanged
          ? 'The fingerprints or faces on this phone changed, so OneAuth switched off this phone’s key for your safety.'
          : 'This phone was removed from your account, or your session ended. If you did not do this, change your password.'}
      </AppText>
      <AppText variant="muted">
        Local data for your account was removed from this phone.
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
  return (
    <Screen testID="config-error-screen">
      <AppText variant="heading">App configuration error</AppText>
      {problems.map((p) => (
        <AppText key={p} variant="error">
          {p}
        </AppText>
      ))}
      <AppText variant="muted">Fix mobile/.env and rebuild the app.</AppText>
    </Screen>
  );
}
