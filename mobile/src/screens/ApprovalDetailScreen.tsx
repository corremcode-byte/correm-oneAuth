import { useLocalSearchParams, useRouter } from 'expo-router';
import { Clock, ShieldQuestion } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { AuthApi } from '../api/endpoints';
import type { ChallengeDecision } from '../api/signing';
import {
  answerRequest,
  applicationLabel,
  formatCountdown,
  loadPendingApprovals,
  requestTitle,
  type AnswerOutcome,
} from '../features/approvals/approvals';
import { userMessage } from '../features/errors/messages';
import { useCountdown } from '../hooks/useCountdown';
import { services } from '../services/app';
import {
  useApprovalsStore,
  type PendingRequest,
} from '../stores/approvalsStore';
import {
  AppText,
  Button,
  EmptyState,
  ErrorBanner,
  InfoBox,
  LoadingView,
  Screen,
} from '../ui/components';
import { Card, Divider, OtpBoxes } from '../ui/kit';
import { useRequestTimeLabel } from '../ui/RequestTime';
import { useTheme } from '../ui/theme';

/** Lazy: a simulated (web preview) request never touches services(). */
const lazyApi: Pick<AuthApi, 'respondChallenge'> = {
  respondChallenge: (...args) => services().api.respondChallenge(...args),
};

type Final = Exclude<AnswerOutcome, { kind: 'wrong_number' }>;

const FINAL_TEXT: Record<string, { title: string; message: string }> = {
  approved: {
    title: 'Approved',
    message: 'Go back to the sign-in screen: it continues by itself.',
  },
  denied: {
    title: 'Denied',
    message: 'The sign-in was blocked. Nothing else to do.',
  },
  not_me: {
    title: 'Reported',
    message:
      'Thank you. The sign-in was blocked, your account is locked for a while and your administrator was told. If someone may know your password, change it.',
  },
  blocked: {
    title: 'Request blocked',
    message:
      'The wrong number was entered too many times. If it was you, start the sign-in again.',
  },
  already_answered: {
    title: 'Already answered',
    message:
      'This request was already answered, maybe a moment ago or on another device.',
  },
  expired: {
    title: 'Request expired',
    message: 'This request is too old. If it was you, start the sign-in again.',
  },
  gone: {
    title: 'No longer waiting',
    message: 'This request was answered, cancelled or it expired.',
  },
};

function finalKey(outcome: Final): string {
  return outcome.kind === 'done' ? outcome.status : outcome.kind;
}

/**
 * One sign-in request (doc 4.6 number matching): the user types the two
 * digits shown on the sign-in screen, then Approve / Deny / "This wasn't me".
 * Each answer is ONE device-key signature (one biometric prompt).
 */
export default function ApprovalDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const item = useApprovalsStore(
    (s) => s.items.find((i) => i.id === id) ?? null,
  );
  const load = useApprovalsStore((s) => s.load);
  const error = useApprovalsStore((s) => s.error);
  const [final, setFinal] = useState<Final | null>(null);
  // Only a screen opened WITHOUT the request in memory (notification tap)
  // loads the list, once. Answering removes the item from the store: that
  // must not trigger a pointless reload of the list.
  const [lookupDone, setLookupDone] = useState(item !== null || !id);

  // Opened from a notification: the list may not be loaded yet.
  useEffect(() => {
    if (lookupDone) return undefined;
    let cancelled = false;
    void loadPendingApprovals(services().api).finally(() => {
      if (!cancelled) setLookupDone(true);
    });
    return () => {
      cancelled = true;
    };
  }, [lookupDone]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/approvals');
  };

  if (final) {
    const text = FINAL_TEXT[finalKey(final)]!;
    return (
      <Screen testID="approval-detail-screen">
        <EmptyState
          testID={`approval-result-${finalKey(final)}`}
          title={text.title}
          message={text.message}
          action={
            <Button label="Done" onPress={close} testID="approval-done" />
          }
        />
      </Screen>
    );
  }

  if (!item) {
    if (load === 'loading' || !lookupDone) {
      return <LoadingView label="Loading the request" />;
    }
    if (load === 'error') {
      return (
        <Screen testID="approval-detail-screen">
          <ErrorBanner message={error} testID="approval-load-error" />
          <Button
            label="Try again"
            onPress={() => loadPendingApprovals(services().api)}
            testID="approval-load-retry"
          />
          <Button label="Back" variant="secondary" onPress={close} />
        </Screen>
      );
    }
    return (
      <Screen testID="approval-detail-screen">
        <EmptyState
          testID="approval-gone"
          title={FINAL_TEXT.gone!.title}
          message={FINAL_TEXT.gone!.message}
          action={
            <Button label="Back" onPress={close} testID="approval-done" />
          }
        />
      </Screen>
    );
  }

  return <ActiveRequest item={item} onFinal={setFinal} />;
}

function ActiveRequest({
  item,
  onFinal,
}: {
  item: PendingRequest;
  onFinal: (outcome: Final) => void;
}) {
  const t = useTheme();
  const left = useCountdown(item.deadline);
  const [number, setNumber] = useState('');
  const [numberError, setNumberError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState<ChallengeDecision | null>(null);
  const [confirmNotMe, setConfirmNotMe] = useState(false);
  const inFlight = useRef(false);

  if (left === 0) {
    return (
      <Screen testID="approval-detail-screen">
        <EmptyState
          testID="approval-result-expired"
          title={FINAL_TEXT.expired!.title}
          message={FINAL_TEXT.expired!.message}
        />
      </Screen>
    );
  }

  const answer = async (decision: ChallengeDecision) => {
    // One answer at a time: a double tap or a second button does nothing.
    if (inFlight.current) return;
    if (decision === 'approve' && !/^\d{2}$/.test(number)) {
      setNumberError('Type the 2-digit number shown on the sign-in screen.');
      return;
    }
    inFlight.current = true;
    setBusy(decision);
    setBanner(null);
    setNumberError(null);
    try {
      const outcome = await answerRequest(lazyApi, item, decision, number);
      if (outcome.kind === 'wrong_number') {
        setNumber('');
        const n = outcome.remainingAttempts;
        setNumberError(
          `That number does not match the sign-in screen. ${n} attempt${n === 1 ? '' : 's'} left.`,
        );
      } else {
        onFinal(outcome);
      }
    } catch (error) {
      setBanner(userMessage(error));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  return (
    <Screen testID="approval-detail-screen">
      <View style={{ gap: t.spacing.sm }}>
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={{
            width: 56,
            height: 56,
            borderRadius: t.radius.lg - 2,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: t.colors.primaryContainer,
          }}
        >
          <ShieldQuestion size={28} color={t.colors.primary} strokeWidth={1.75} />
        </View>
        <AppText variant="heading">{requestTitle(item)}</AppText>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            alignSelf: 'flex-start',
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: t.radius.full,
            backgroundColor: left <= 30 ? t.colors.warningBg : t.colors.primaryContainer,
          }}
        >
          <Clock size={14} color={left <= 30 ? t.colors.warning : t.colors.primary} strokeWidth={2} />
          <AppText
            variant="small"
            testID="approval-countdown"
            accessibilityLiveRegion="polite"
            style={{
              fontFamily: t.family.semibold,
              fontVariant: ['tabular-nums'],
              color: left <= 30 ? t.colors.warning : t.colors.onPrimaryContainer,
            }}
          >
            Expires in {formatCountdown(left)}
          </AppText>
        </View>
      </View>
      <Card testID="approval-context" style={{ gap: 0, paddingVertical: 6 }}>
        <Detail label="App" value={applicationLabel(item.requestingApplication)} />
        <Divider />
        <Detail label="Browser / device" value={item.context.browser} />
        <Divider />
        <Detail label="Location" value={item.context.location} />
        {item.context.ip ? (
          <>
            <Divider />
            <Detail label="IP address" value={item.context.ip} />
          </>
        ) : null}
        <Divider />
        <TimeDetail createdAt={item.createdAt} />
      </Card>
      {item.simulatedNumber !== undefined ? (
        <InfoBox testID="approval-sim-number">
          <AppText>
            Simulated request: the sign-in screen shows {item.simulatedNumber}.
          </AppText>
        </InfoBox>
      ) : null}
      <ErrorBanner message={banner} testID="approval-error" />
      <View style={{ alignItems: 'center', gap: 8 }}>
        <AppText variant="label" style={{ textAlign: 'center' }} importantForAccessibility="no" accessibilityElementsHidden>
          Number shown on the sign-in screen
        </AppText>
        <View style={{ width: 132 }}>
          <OtpBoxes
            label="Number shown on the sign-in screen"
            hideLabel
            length={2}
            value={number}
            onChangeText={(v) => {
              setNumber(v.replace(/\D/g, '').slice(0, 2));
              setNumberError(null);
            }}
            error={numberError}
            editable={busy === null}
            textContentType="none"
            autoComplete="off"
            testID="approval-number"
            onSubmitEditing={() => void answer('approve')}
          />
        </View>
      </View>
      <AppText variant="small" style={{ textAlign: 'center' }}>
        Only approve if you are signing in right now.
      </AppText>
      <View style={{ flexDirection: 'row', gap: t.spacing.gutter }}>
        <View style={{ flex: 1 }}>
          <Button
            label="Deny"
            variant="secondary"
            onPress={() => answer('deny')}
            disabled={busy !== null}
            loading={busy === 'deny'}
            testID="approval-deny"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label="Approve"
            onPress={() => answer('approve')}
            disabled={busy !== null || number.length !== 2}
            loading={busy === 'approve'}
            testID="approval-approve"
          />
        </View>
      </View>
      {confirmNotMe ? (
        <InfoBox testID="approval-not-me-box" tone="warning">
          <AppText>
            Report this sign-in? It will be blocked, your account will be locked
            for a while and your administrator will be told.
          </AppText>
          <Button
            label="Yes, this wasn't me"
            variant="danger"
            onPress={() => answer('not_me')}
            disabled={busy !== null}
            loading={busy === 'not_me'}
            testID="approval-not-me-confirm"
          />
          <Button
            label="Cancel"
            variant="link"
            onPress={() => setConfirmNotMe(false)}
            disabled={busy !== null}
            testID="approval-not-me-cancel"
          />
        </InfoBox>
      ) : (
        <Button
          label="This wasn't me"
          variant="link"
          onPress={() => setConfirmNotMe(true)}
          disabled={busy !== null}
          testID="approval-not-me"
        />
      )}
    </Screen>
  );
}

/** "Just now · 03:30 PM" (Stitch), live. */
function TimeDetail({ createdAt }: { createdAt: string }) {
  return <Detail label="Time" value={useRequestTimeLabel(createdAt)} testID="approval-time" />;
}

function Detail({ label, value, testID }: { label: string; value: string; testID?: string }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      testID={testID}
      style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 8 }}
    >
      <AppText variant="small">{label}</AppText>
      <AppText variant="label" style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </AppText>
    </View>
  );
}
