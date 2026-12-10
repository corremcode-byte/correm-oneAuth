import { useRouter } from 'expo-router';
import { Cpu, ShieldCheck, WifiOff } from 'lucide-react-native';
import { View } from 'react-native';
import { isWebPreview } from '../config/webPreview';
import { enterWebPreviewDemo } from '../preview/webPreviewDemo';
import { AppText, Button, InfoBox, Screen } from '../ui/components';
import { useAuthStore } from '../stores/authStore';
import { useTheme } from '../ui/theme';

/** Doc 4.2: first launch — local mode or sign in (Stitch "Splash / Welcome"). */
export default function WelcomeScreen() {
  const router = useRouter();
  const t = useTheme();
  const enterLocalMode = useAuthStore((s) => s.enterLocalMode);

  return (
    <Screen testID="welcome-screen">
      <View style={{ alignItems: 'center', gap: t.spacing.md, paddingTop: t.spacing.xl, paddingBottom: t.spacing.lg }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: t.radius.full,
            borderWidth: 1,
            borderColor: t.colors.hairline,
            backgroundColor: t.colors.surface,
          }}
        >
          <Cpu size={14} color={t.colors.primary} strokeWidth={2} />
          <AppText variant="small" style={{ fontFamily: t.family.semibold, fontSize: 12 }}>
            Hardware-backed 2FA
          </AppText>
        </View>
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={{
            width: 112,
            height: 112,
            borderRadius: 32,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: t.colors.primaryContainer,
            borderWidth: 1,
            borderColor: t.colors.hairline,
            marginVertical: t.spacing.md,
          }}
        >
          <ShieldCheck size={56} color={t.colors.primary} strokeWidth={1.5} />
        </View>
        <AppText variant="heading" style={{ textAlign: 'center', fontSize: 30, lineHeight: 36 }}>
          Welcome to OneAuth
        </AppText>
        <AppText variant="muted" style={{ textAlign: 'center', maxWidth: 320 }}>
          Your codes. Your device. Nobody else. Keep your sign-in codes on this
          phone, protected by your fingerprint, face or PIN.
        </AppText>
      </View>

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
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
        <WifiOff size={14} color={t.colors.textMuted} strokeWidth={2} />
        <AppText variant="small">Codes work offline</AppText>
      </View>

      {isWebPreview() ? (
        <Button
          label="Preview signed-in screens (demo account)"
          variant="link"
          accessibilityHint="Web preview only: fake server, nothing is sent anywhere"
          onPress={async () => {
            await enterWebPreviewDemo();
            router.replace('/');
          }}
          testID="welcome-demo"
        />
      ) : null}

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
