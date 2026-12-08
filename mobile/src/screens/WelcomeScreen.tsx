import { useRouter } from 'expo-router';
import { AppText, Button, InfoBox, Screen } from '../ui/components';
import { useAuthStore } from '../stores/authStore';

/** Doc 4.2: first launch — local mode or sign in. */
export default function WelcomeScreen() {
  const router = useRouter();
  const enterLocalMode = useAuthStore((s) => s.enterLocalMode);

  return (
    <Screen testID="welcome-screen">
      <AppText variant="heading">Welcome to OneAuth</AppText>
      <AppText variant="muted">
        Keep your sign-in codes on this phone, protected by your fingerprint,
        face or PIN.
      </AppText>

      <Button
        label="Sign in to my OneAuth account"
        onPress={() => router.push('/sign-in')}
        testID="welcome-sign-in"
      />
      <Button
        label="Use without an account"
        variant="secondary"
        accessibilityHint="Local mode: codes stay on this phone, no backup or approvals"
        onPress={() => {
          enterLocalMode();
          router.replace('/');
        }}
        testID="welcome-local"
      />

      <InfoBox>
        <AppText variant="small">
          Got an invite email? Open its link on this phone to set your
          password. If your organisation has not invited you, ask your
          administrator.
        </AppText>
      </InfoBox>
    </Screen>
  );
}
