import { useRouter } from 'expo-router';
import { BellRing, ChevronRight, Monitor, RefreshCw } from 'lucide-react-native';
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
import { Badge, CodeCardSkeleton, cardShadow } from '../ui/kit';
import { RequestTime } from '../ui/RequestTime';
import { useTheme } from '../ui/theme';

/**
 * Approvals tab (Phase 4): sign-in requests waiting on this phone.
 * Loaded on the first visit, on pull-to-refresh / Refresh, and when a push
 * arrives while the app is open. Loading is a plain bearer GET (no biometric
 * prompt); only answering a request asks for the fingerprint / PIN.
 */
export default function ApprovalsScreen() {
  const router = useRouter();
  const t = useTheme();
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
          icon={<BellRing size={32} color={t.colors.primary} strokeWidth={1.75} />}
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
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.spacing.sm }}>
        <AppText variant="heading">Sign-in requests</AppText>
        {items.length > 0 ? <Badge label={`${items.length} pending`} tone="primary" testID="approvals-count" /> : null}
      </View>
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
        <View style={{ gap: t.spacing.gutter }}>
          <LoadingView label="Checking for sign-in requests" />
          <CodeCardSkeleton />
        </View>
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
          icon={<BellRing size={32} color={t.colors.primary} strokeWidth={1.75} />}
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
          icon={<RefreshCw size={16} color={t.colors.primary} strokeWidth={2} />}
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
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: t.spacing.gutter,
          padding: t.spacing.md,
          borderRadius: t.radius.card,
          borderWidth: 1,
          borderColor: left > 0 && left <= 30 ? t.colors.warning : t.colors.hairline,
          backgroundColor: t.colors.surface,
          opacity: pressed ? 0.85 : 1,
          minHeight: t.minTouch,
        },
        cardShadow(t),
      ]}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: t.radius.button,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: t.colors.primaryContainer,
        }}
      >
        <Monitor size={22} color={t.colors.primary} strokeWidth={1.75} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <AppText variant="label" numberOfLines={1}>
          {applicationLabel(item.requestingApplication)}
        </AppText>
        <AppText variant="small" numberOfLines={1}>
          {item.context.browser} · {item.context.location}
        </AppText>
        <RequestTime createdAt={item.createdAt} testID={`approval-item-time-${item.id}`} />
        <AppText
          variant="small"
          testID={`approval-item-countdown-${item.id}`}
          style={{ fontVariant: ['tabular-nums'], fontFamily: t.family.semibold, color: left > 0 ? t.colors.primary : t.colors.danger }}
        >
          {left > 0 ? `Expires in ${formatCountdown(left)}` : 'Expired'}
        </AppText>
      </View>
      <ChevronRight size={20} color={t.colors.textMuted} strokeWidth={1.75} />
    </Pressable>
  );
}
