import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ErrorCode, hasCode, isApiError } from '../api/errors';
import { formatCountdown } from '../features/approvals/approvals';
import { userMessage } from '../features/errors/messages';
import { useCountdown } from '../hooks/useCountdown';
import { services } from '../services/app';
import { useAuthStore, type PendingApproval } from '../stores/authStore';
import {
  AppText,
  Button,
  EmptyState,
  ErrorBanner,
  InfoBox,
  Screen,
} from '../ui/components';
import { useTheme } from '../ui/theme';

/** How often the new phone asks "approved yet?" (server limit: 90/min/IP). */
export const APPROVAL_POLL_INTERVAL_MS = 2_500;

type Outcome = 'denied' | 'expired' | 'failed' | 'cancelled';

const OUTCOME_TEXT: Record<Outcome, { title: string; message: string }> = {
  denied: {
    title: 'Request denied',
    message:
      'The sign-in was denied on your other phone. If that was not you, change your password.',
  },
  expired: {
    title: 'Request expired',
    message:
      'Nobody approved this phone in time. Sign in again to get a new number.',
  },
  failed: {
    title: 'Request blocked',
    message:
      'The wrong number was typed too many times on your other phone. Sign in again.',
  },
  cancelled: {
    title: 'Request cancelled',
    message: 'This request was cancelled. Sign in again to get a new number.',
  },
};

/**
 * New phone, account already has a device (doc 4.3, Phase 4): show the
 * number, poll GET /auth/challenge-status until the other phone answers,
 * then register this phone with the ticket the server hands out once.
 * Without a pending request (old 501 / 409 APPROVAL_REQUIRED) it explains
 * the situation and offers the recovery code fallback.
 */
export default function ApprovalRequiredScreen() {
  const pending = useAuthStore((s) => s.pendingApproval);
  return pending ? (
    <WaitingForApproval pending={pending} />
  ) : (
    <ApprovalFallback />
  );
}

function WaitingForApproval({ pending }: { pending: PendingApproval }) {
  const t = useTheme();
  const router = useRouter();
  const left = useCountdown(pending.expiresAt);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [connection, setConnection] = useState<string | null>(null);
  const shown: Outcome | null = outcome ?? (left === 0 ? 'expired' : null);
  const finished = shown !== null;

  useEffect(() => {
    if (finished) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await services().api.challengeStatus(
          pending.challengeToken,
        );
        if (stopped) return;
        setConnection(null);
        switch (result.status) {
          case 'pending':
            break;
          case 'approved':
            stopped = true;
            useAuthStore.getState().setPendingRegistration({
              registrationTicket: result.registrationTicket,
              nonce: result.nonce,
              expiresAt: Date.now() + result.expiresIn * 1000,
            });
            router.replace('/register-device');
            return;
          case 'denied':
          case 'not_me':
            setOutcome('denied');
            return;
          case 'failed':
            setOutcome('failed');
            return;
          case 'cancelled':
            setOutcome('cancelled');
            return;
          default:
            // expired / completed (ticket already used): start again.
            setOutcome('expired');
            return;
        }
      } catch (error) {
        if (stopped) return;
        if (
          hasCode(error, ErrorCode.CHALLENGE_NOT_FOUND) ||
          (isApiError(error) && error.status === 404)
        ) {
          setOutcome('expired');
          return;
        }
        // Offline / timeout / 429 / 5xx: keep trying until the deadline.
        setConnection(`${userMessage(error)} Still trying…`);
      }
      if (!stopped)
        timer = setTimeout(() => void poll(), APPROVAL_POLL_INTERVAL_MS);
    };
    timer = setTimeout(() => void poll(), APPROVAL_POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [finished, pending.challengeToken, router]);

  const leave = async (to: '/sign-in' | '/recovery') => {
    if (!finished) {
      // Best effort: the request expires by itself anyway.
      await services()
        .api.cancelChallenge(pending.challengeToken)
        .catch(() => undefined);
    }
    useAuthStore.getState().clearApproval();
    router.replace(to);
  };

  if (shown) {
    const text = OUTCOME_TEXT[shown];
    return (
      <Screen testID="approval-required-screen">
        <EmptyState
          testID={`waiting-${shown}`}
          title={text.title}
          message={text.message}
          action={
            <Button
              label="Sign in again"
              onPress={() => leave('/sign-in')}
              testID="waiting-restart"
            />
          }
        />
        <RecoveryHint onPress={() => leave('/recovery')} />
      </Screen>
    );
  }

  return (
    <Screen testID="approval-required-screen">
      <AppText variant="heading">
        Waiting for approval on your other phone
      </AppText>
      <AppText>
        Open OneAuth on the phone you already use, open the request and type
        this number:
      </AppText>
      <AppText
        testID="waiting-number"
        accessibilityLabel={`Number ${pending.number.split('').join(' ')}`}
        style={{
          fontSize: 56,
          fontWeight: '700',
          textAlign: 'center',
          letterSpacing: 8,
          color: t.colors.primary,
        }}
      >
        {pending.number}
      </AppText>
      <AppText
        variant="muted"
        style={{ textAlign: 'center' }}
        testID="waiting-countdown"
        accessibilityLiveRegion="polite"
      >
        Expires in {formatCountdown(left)}
      </AppText>
      <ErrorBanner message={connection} testID="waiting-connection" />
      <Button
        label="Cancel"
        variant="secondary"
        onPress={() => leave('/sign-in')}
        testID="waiting-cancel"
      />
      <RecoveryHint onPress={() => leave('/recovery')} />
    </Screen>
  );
}

function RecoveryHint({ onPress }: { onPress: () => Promise<void> | void }) {
  return (
    <InfoBox>
      <AppText>
        Lost your other phone, or it no longer works? Use one of your recovery
        codes instead. The old phone will be signed out.
      </AppText>
      <Button
        label="Use a recovery code"
        variant="link"
        onPress={onPress}
        testID="approval-use-recovery"
      />
    </InfoBox>
  );
}

function ApprovalFallback() {
  const router = useRouter();
  return (
    <Screen testID="approval-required-screen">
      <AppText variant="heading">This account already has a phone</AppText>
      <AppText>
        For your security, a new phone has to be approved from the phone that is
        already registered. Sign in again to get a number to approve on that
        phone.
      </AppText>
      <InfoBox>
        <AppText>
          Lost the old phone, or it no longer works? Use one of your recovery
          codes. Your old phone will be signed out.
        </AppText>
      </InfoBox>
      <Button
        label="Use a recovery code"
        onPress={() => router.replace('/recovery')}
        testID="approval-use-recovery"
      />
      <Button
        label="Back to sign in"
        variant="secondary"
        onPress={() => router.replace('/sign-in')}
        testID="approval-back"
      />
      <AppText variant="small">
        No recovery codes? Ask your administrator for help.
      </AppText>
    </Screen>
  );
}
