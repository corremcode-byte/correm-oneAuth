import { useLocalSearchParams, useRouter } from 'expo-router';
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
  TextField,
} from '../ui/components';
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
  // must not trigger a load (it would cost another biometric prompt).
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

  const created = new Date(item.createdAt);
  const time = Number.isNaN(created.getTime())
    ? 'Unknown'
    : created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <Screen testID="approval-detail-screen">
      <AppText variant="heading">{requestTitle(item)}</AppText>
      <View
        style={{
          padding: t.spacing.md,
          gap: t.spacing.xs,
          borderRadius: t.radius.md,
          backgroundColor: t.colors.surface,
          borderWidth: 1,
          borderColor: t.colors.border,
        }}
        testID="approval-context"
      >
        <Detail
          label="App"
          value={applicationLabel(item.requestingApplication)}
        />
        <Detail label="Browser / device" value={item.context.browser} />
        <Detail label="Location" value={item.context.location} />
        {item.context.ip ? (
          <Detail label="IP address" value={item.context.ip} />
        ) : null}
        <Detail label="Time" value={time} />
        <AppText
          variant="small"
          testID="approval-countdown"
          accessibilityLiveRegion="polite"
        >
          Expires in {formatCountdown(left)}
        </AppText>
      </View>
      {item.simulatedNumber !== undefined ? (
        <InfoBox testID="approval-sim-number">
          <AppText>
            Simulated request: the sign-in screen shows {item.simulatedNumber}.
          </AppText>
        </InfoBox>
      ) : null}
      <ErrorBanner message={banner} testID="approval-error" />
      <TextField
        label="Number shown on the sign-in screen"
        value={number}
        onChangeText={(v) => {
          setNumber(v.replace(/\D/g, '').slice(0, 2));
          setNumberError(null);
        }}
        keyboardType="number-pad"
        maxLength={2}
        error={numberError}
        hint="Only approve if you are signing in right now."
        editable={busy === null}
        testID="approval-number"
        onSubmitEditing={() => void answer('approve')}
      />
      <Button
        label="Approve"
        onPress={() => answer('approve')}
        disabled={busy !== null || number.length !== 2}
        loading={busy === 'approve'}
        testID="approval-approve"
      />
      <Button
        label="Deny"
        variant="secondary"
        onPress={() => answer('deny')}
        disabled={busy !== null}
        loading={busy === 'deny'}
        testID="approval-deny"
      />
      {confirmNotMe ? (
        <InfoBox testID="approval-not-me-box">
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

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <View>
      <AppText variant="small">{label}</AppText>
      <AppText>{value}</AppText>
    </View>
  );
}
