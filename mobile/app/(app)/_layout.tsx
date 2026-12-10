import { Stack, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { useBackupLifecycle } from '../../src/backup/useBackupLifecycle';
import { useApprovalsStore } from '../../src/stores/approvalsStore';
import { useAuthStore } from '../../src/stores/authStore';
import { useTheme } from '../../src/ui/theme';

/** Signed-in / local area. Fresh recovery codes must be confirmed first. */
export default function AppLayout() {
  const t = useTheme();
  const codesPending = useAuthStore((s) => s.recoveryCodesToShow !== null);
  const signedIn = useAuthStore((s) => s.status === 'signedIn');
  const router = useRouter();
  const openRequestId = useApprovalsStore((s) => s.openRequestId);
  // Phase 5: auto-backup while signed in.
  useBackupLifecycle(signedIn);

  // Phase 4: a tapped approval push opens its request (after the app lock).
  useEffect(() => {
    if (!signedIn || codesPending || openRequestId === null) return;
    const id = useApprovalsStore.getState().consumeOpen();
    if (id) router.push({ pathname: '/approval/[id]', params: { id } });
  }, [signedIn, codesPending, openRequestId, router]);

  return (
    <Stack
      screenOptions={{
        headerTitle: '',
        headerBackButtonDisplayMode: 'minimal',
        headerStyle: { backgroundColor: t.colors.background },
        headerTintColor: t.colors.primary,
        headerShadowVisible: false,
        headerTitleStyle: { fontFamily: t.family.semibold, color: t.colors.text },
        contentStyle: { backgroundColor: t.colors.background },
      }}
    >
      <Stack.Protected guard={codesPending}>
        <Stack.Screen name="recovery-codes" options={{ headerShown: false, gestureEnabled: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!codesPending}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        {/* Phase 3: authenticator (local and signed-in mode). */}
        <Stack.Screen name="add-account/index" options={{ title: 'Add account' }} />
        <Stack.Screen name="add-account/scan" options={{ title: 'Scan QR code' }} />
        <Stack.Screen name="add-account/manual" options={{ title: 'Enter setup key' }} />
        <Stack.Screen name="add-account/paste" options={{ title: 'Paste setup link' }} />
        <Stack.Screen name="add-account/confirm" options={{ title: 'Check the account' }} />
        <Stack.Screen name="account/[id]" options={{ title: 'Edit account' }} />
        {/* Phase 4: one sign-in request (simulated ones work in the web preview's local mode). */}
        <Stack.Screen name="approval/[id]" options={{ title: 'Sign-in request' }} />
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="devices" />
          <Stack.Screen name="change-password" />
          {/* Phase 5: backup, recovery, device management. */}
          <Stack.Screen name="backup/index" options={{ title: 'Backup' }} />
          <Stack.Screen name="backup/enable" options={{ title: 'Turn on backup' }} />
          <Stack.Screen name="backup/change-passphrase" options={{ title: 'Backup passphrase' }} />
          <Stack.Screen name="backup/restore" options={{ title: 'Restore' }} />
          <Stack.Screen name="recovery-codes-status" options={{ title: 'Recovery codes' }} />
          <Stack.Screen name="recovery-requests" options={{ title: 'Recovery requests' }} />
        </Stack.Protected>
      </Stack.Protected>
    </Stack>
  );
}
