import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppConfigError, getEnv } from '../src/config/env';
import { isWebPreview, webPreviewProblem } from '../src/config/webPreview';
import { useAppLockLifecycle } from '../src/hooks/useAppLockLifecycle';
import { usePushNotifications } from '../src/push/usePushNotifications';
import { logger } from '../src/security/logger';
import { enableAppSwitcherProtection } from '../src/security/screenProtection';
import { Platform } from 'react-native';
import { appVersion, bootstrap, services } from '../src/services/app';
import { startNetworkSecurity } from '../src/services/networkSecurity';
import { useIntegrityStore } from '../src/stores/integrityStore';
import { watchConnectivity } from '../src/services/network';
import { useAppStatusStore } from '../src/stores/appStatusStore';
import { useAuthStore } from '../src/stores/authStore';
import { useLockStore } from '../src/stores/lockStore';
import { useSettingsStore } from '../src/stores/settingsStore';
import { ConfigErrorScreen } from '../src/screens/StatusScreens';
import { LockScreen } from '../src/screens/LockScreen';
import { LoadingView } from '../src/ui/components';
import { useAppFonts } from '../src/ui/fonts';
import { OfflineBanner } from '../src/ui/OfflineBanner';
import { WebPreviewBanner } from '../src/ui/WebPreviewBanner';
import { useVaultLifecycle } from '../src/vault/useVaultLifecycle';
import { useTheme } from '../src/ui/theme';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

/**
 * Root: bootstrap, connectivity, app lock, and route guards
 * (Stack.Protected): update-required > device-revoked > signed out / in.
 */
export default function RootLayout() {
  const t = useTheme();
  const [configProblems] = useState<string[] | null>(() => {
    try {
      const problem = webPreviewProblem(getEnv());
      return problem ? [problem] : null;
    } catch (error) {
      return error instanceof AppConfigError ? error.problems : ['Unknown configuration error'];
    }
  });
  const status = useAuthStore((s) => s.status);
  const sessionEnded = useAuthStore((s) => s.sessionEnded);
  const updateRequired = useAppStatusStore((s) => s.updateRequired);
  const locked = useLockStore((s) => s.locked);
  const lockEnabled = useSettingsStore((s) => s.lockEnabled);

  // Stitch fonts: the splash stays until bootstrap AND fonts are done.
  const fontsReady = useAppFonts();
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    if (booted && fontsReady) void SplashScreen.hideAsync().catch(() => undefined);
  }, [booted, fontsReady]);

  useAppLockLifecycle();

  // Same guards as below, computed before any early return (hooks order).
  const blocked = updateRequired !== null;
  const ended = !blocked && sessionEnded !== null;
  const signedOut = !blocked && !ended && status === 'signedOut';
  const inApp = !blocked && !ended && (status === 'signedIn' || status === 'local');
  // No biometrics in a browser: the web preview skips the app lock.
  const lockActive = lockEnabled && !isWebPreview();
  const showLock = inApp && lockActive && locked;
  // Phase 3: the vault is decrypted only while the app is unlocked.
  useVaultLifecycle(!configProblems && inApp && !showLock);
  // Phase 4: push approvals (token sync, taps, foreground pushes).
  const pushSignedIn = !configProblems && inApp && status === 'signedIn';
  usePushNotifications(pushSignedIn, pushSignedIn && !showLock);

  useEffect(() => {
    if (configProblems) {
      void SplashScreen.hideAsync().catch(() => undefined);
      return undefined;
    }
    const stop = watchConnectivity();
    // Phase 7: pins + /app/config (kill-switch, minimum version, attestation
    // mode) in the background; the web preview has no native networking.
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      const s = services();
      void enableAppSwitcherProtection(Platform.OS);
      void startNetworkSecurity({
        baseUrl: getEnv().apiBaseUrl,
        appVersion: appVersion(),
        platform: Platform.OS,
        pinning: s.pinning,
        onUpdateRequired: () =>
          useAppStatusStore.getState().requireUpdate('This version of OneAuth is no longer supported.'),
        onAttestationMode: (mode) => useIntegrityStore.getState().setMode(mode),
      }).catch((error: unknown) => logger.warn('Network security start failed', error));
      void s.storage
        .getIntegrityStatus()
        .then((status) => useIntegrityStore.getState().setDeviceStatus(status))
        .catch(() => undefined);
    }
    bootstrap()
      .catch((error: unknown) => {
        logger.error('Bootstrap failed', error);
        useAuthStore.getState().setStatus('signedOut');
      })
      .finally(() => setBooted(true));
    return stop;
  }, [configProblems]);

  if (configProblems) {
    return (
      <SafeAreaProvider>
        <ConfigErrorScreen problems={configProblems} />
      </SafeAreaProvider>
    );
  }

  if (status === 'booting' || !fontsReady) {
    return (
      <SafeAreaProvider>
        <LoadingView label="Starting OneAuth" />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={t.dark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: t.colors.background },
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Protected guard={blocked}>
          <Stack.Screen name="update-required" />
        </Stack.Protected>
        <Stack.Protected guard={ended}>
          <Stack.Screen name="device-revoked" />
        </Stack.Protected>
        <Stack.Protected guard={signedOut}>
          <Stack.Screen name="(onboarding)" />
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        <Stack.Protected guard={inApp}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
      </Stack>
      <OfflineBanner />
      <WebPreviewBanner />
      {showLock ? <LockScreen /> : null}
    </SafeAreaProvider>
  );
}
