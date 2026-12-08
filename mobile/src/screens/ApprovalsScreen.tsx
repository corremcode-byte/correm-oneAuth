import { useRouter } from 'expo-router';
import { useCallback, useEffect } from 'react';
import { Pressable, View } from 'react-native';
import { isWebPreview } from '../config/webPreview';
import {
  applicationLabel,
  formatCountdown,
  loadPendingApprovals,
  requestTitle,
  simulatedRequest,
} from '../features/approvals/approvals';
import { useCountdown } from '../hooks/useCountdown';
import { services } from '../services/app';
import {
  useApprovalsStore,
  type PendingRequest,
} from '../stores/approvalsStore';
import { useAuthStore } from '../stores/authStore';
import {
  AppText,
  Button,
  EmptyState,
  ErrorBanner,
  InfoBox,
  LoadingView,
  Screen,
} from '../ui/components';
import { useTheme } from '../ui/theme';

/**
 * Approvals tab (Phase 4): sign-in requests waiting on this phone.
 * Loaded on the first visit, on pull-to-refresh / Refresh, and when a push
 * arrives while the app is open. Each load is ONE device-signed request
 * (one biometric prompt), so the list is never polled in the background.
 */
export default function ApprovalsScreen() {
  const router = useRouter();
  const status = useAuthStore((s) => s.status);
  const items = useApprovalsStore((s) => s.items);
  const load = useApprovalsStore((s) => s.load);
  const error = useApprovalsStore((s) => s.error);
  const incoming = useApprovalsStore((s) => s.incoming);
  const signedIn = status === 'signedIn';
  const web = isWebPreview();

  const refresh = useCallback(() => {
    if (!signedIn || useApprovalsStore.getState().load === 'loading') return;
    void loadPendingApprovals(services().api);
  }, [signedIn]);

  useEffect(() => {
    if (signedIn && (load === 'idle' || incoming)) refresh();
  }, [signedIn, load, incoming, refresh]);

  const open = (item: PendingRequest) =>
    router.push({ pathname: '/approval/[id]', params: { id: item.id } });

  if (!signedIn && !web) {
    return (
      <Screen testID="approvals-screen">
        <EmptyState
          testID="approvals-local"
          title="No sign-in requests"
          message="Sign in to approve sign-ins from this phone. In local mode there is nothing to approve."
        />
      </Screen>
    );
  }

  const loading = load === 'loading';
  return (
    <Screen
      testID="approvals-screen"
      refreshing={loading && items.length > 0}
      onRefresh={signedIn ? refresh : undefined}
    >
      <AppText variant="heading">Sign-in requests</AppText>
      {web ? (
        <InfoBox testID="approvals-web-note">
          <AppText>
            Web preview: there are no push notifications in a browser. Use the
            button below to try the approval screen with a pretend request.
          </AppText>
          <Button
            label="Simulate incoming request"
            variant="secondary"
            onPress={() =>
              useApprovalsStore.getState().addSimulated(simulatedRequest())
            }
            testID="approvals-simulate"
          />
        </InfoBox>
      ) : null}
      {loading && items.length === 0 ? (
        <LoadingView label="Checking for sign-in requests" />
      ) : null}
      {load === 'error' ? (
        <View style={{ gap: 8 }}>
          <ErrorBanner message={error} testID="approvals-error" />
          <Button
            label="Try again"
            onPress={refresh}
            testID="approvals-retry"
          />
        </View>
      ) : null}
      {items.length === 0 && !loading && load !== 'error' ? (
        <EmptyState
          testID="approvals-empty"
          title="No sign-in requests"
          message="When you sign in somewhere else, the request shows up here and as a notification."
        />
      ) : null}
      {items.map((item) => (
        <RequestRow key={item.id} item={item} onPress={() => open(item)} />
      ))}
      {signedIn ? (
        <Button
          label="Refresh"
          variant="secondary"
          onPress={refresh}
          disabled={loading}
          testID="approvals-refresh"
        />
      ) : null}
    </Screen>
  );
}

function RequestRow({
  item,
  onPress,
}: {
  item: PendingRequest;
  onPress: () => void;
}) {
  const t = useTheme();
  const left = useCountdown(item.deadline);
  const label = `${requestTitle(item)} ${applicationLabel(item.requestingApplication)}, ${item.context.browser}, ${item.context.location}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Opens the request"
      onPress={onPress}
      testID={`approval-item-${item.id}`}
      style={({ pressed }) => ({
        padding: t.spacing.md,
        gap: t.spacing.xs,
        borderRadius: t.radius.md,
        borderWidth: 1,
        borderColor: t.colors.border,
        backgroundColor: t.colors.surface,
        opacity: pressed ? 0.85 : 1,
        minHeight: t.minTouch,
      })}
    >
      <AppText style={{ fontWeight: '700' }}>
        {applicationLabel(item.requestingApplication)}
      </AppText>
      <AppText variant="muted">
        {item.context.browser} · {item.context.location}
      </AppText>
      <AppText variant="small" testID={`approval-item-countdown-${item.id}`}>
        {left > 0 ? `Expires in ${formatCountdown(left)}` : 'Expired'}
      </AppText>
    </Pressable>
  );
}
