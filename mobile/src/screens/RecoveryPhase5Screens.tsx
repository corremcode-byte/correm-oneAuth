import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import type { RecoveryCodesStatus, RecoveryRequestView } from '../api/schemas';
import { userMessage } from '../features/errors/messages';
import { validateEmail } from '../features/forms/validation';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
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

/**
 * Phase 5 recovery screens (doc 3.18 / 4.8):
 * - recovery codes status (remaining, low warning, regenerate);
 * - my assisted-recovery requests (an unexpected one can be cancelled);
 * - anonymous "ask an administrator" request (no device, no code).
 */

type Loadable<T> =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; value: T };

function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<Loadable<T>>({ kind: 'loading' });
  const fetchOnce = useCallback(
    (isActive: () => boolean = () => true) =>
      load().then(
        (value) => {
          if (isActive()) setState({ kind: 'loaded', value });
        },
        (error: unknown) => {
          if (isActive())
            setState({ kind: 'error', message: userMessage(error) });
        },
      ),
    [load],
  );
  useEffect(() => {
    let active = true;
    void fetchOnce(() => active);
    return () => {
      active = false;
    };
  }, [fetchOnce]);
  const reload = useCallback(async () => {
    setState({ kind: 'loading' });
    await fetchOnce();
  }, [fetchOnce]);
  return { state, reload };
}

// ------------------------------------------------- recovery codes status ----

const loadCodesStatus = () => services().api.recoveryCodesStatus();

export function RecoveryCodesStatusScreen() {
  const t = useTheme();
  const showRecoveryCodes = useAuthStore((s) => s.showRecoveryCodes);
  const { state, reload } = useLoad<RecoveryCodesStatus>(loadCodesStatus);
  const [confirm, setConfirm] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const regenerate = async () => {
    setBanner(null);
    try {
      const { recoveryCodes } = await services().api.regenerateRecoveryCodes();
      setConfirm(false);
      // The (app) layout shows them once, full screen, before anything else.
      showRecoveryCodes(recoveryCodes);
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="recovery-status-screen">
      <AppText variant="heading">Recovery codes</AppText>
      <AppText>
        A recovery code gets you back into your account if you lose this phone.
        Each code works once.
      </AppText>
      <ErrorBanner message={banner} />
      {state.kind === 'loading' ? (
        <LoadingView label="Loading recovery codes" />
      ) : null}
      {state.kind === 'error' ? (
        <>
          <ErrorBanner message={state.message} testID="recovery-status-error" />
          <Button
            label="Try again"
            variant="secondary"
            onPress={reload}
            testID="recovery-status-retry"
          />
        </>
      ) : null}
      {state.kind === 'loaded' ? (
        <View style={{ gap: t.spacing.sm }}>
          <AppText variant="title" testID="recovery-status-remaining">
            {state.value.remaining} of {state.value.total} codes left
          </AppText>
          {state.value.remaining === 0 ? (
            <View
              testID="recovery-status-none"
              style={{
                padding: t.spacing.md,
                borderRadius: t.radius.md,
                backgroundColor: t.colors.warningBg,
              }}
            >
              <AppText style={{ color: t.colors.warning }}>
                You have no recovery codes left. If you lose this phone you will
                need an administrator to get back in. Create new codes now.
              </AppText>
            </View>
          ) : state.value.low ? (
            <View
              testID="recovery-status-low"
              style={{
                padding: t.spacing.md,
                borderRadius: t.radius.md,
                backgroundColor: t.colors.warningBg,
              }}
            >
              <AppText style={{ color: t.colors.warning }}>
                Only {state.value.remaining} recovery code
                {state.value.remaining === 1 ? '' : 's'} left. Create new codes
                so you do not get locked out.
              </AppText>
            </View>
          ) : null}
          {confirm ? (
            <View style={{ gap: t.spacing.sm }}>
              <AppText>
                New codes replace all your unused codes. Continue?
              </AppText>
              <Button
                label="Create new codes"
                onPress={regenerate}
                testID="recovery-status-confirm"
              />
              <Button
                label="Cancel"
                variant="link"
                onPress={() => setConfirm(false)}
              />
            </View>
          ) : (
            <Button
              label="Create new recovery codes"
              variant={state.value.low ? 'primary' : 'secondary'}
              onPress={() => setConfirm(true)}
              testID="recovery-status-regenerate"
            />
          )}
        </View>
      ) : null}
    </Screen>
  );
}

// ------------------------------------------- my assisted-recovery requests ----

const STATUS_TEXT: Record<string, string> = {
  pending: 'Waiting for an administrator',
  approved: 'Approved: a one-time recovery ticket was emailed',
  rejected: 'Rejected',
  expired: 'Expired',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const loadRequests = () =>
  services()
    .api.recoveryRequests()
    .then((r) => r.requests);

export function RecoveryRequestsScreen() {
  const t = useTheme();
  const { state, reload } = useLoad<RecoveryRequestView[]>(loadRequests);
  const [banner, setBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const cancel = async (id: string) => {
    setBanner(null);
    setNotice(null);
    try {
      await services().api.cancelRecoveryRequest(id);
      setNotice('The recovery request was cancelled.');
      await reload();
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="recovery-requests-screen">
      <AppText variant="heading">Account recovery requests</AppText>
      <AppText variant="small">
        Requests to recover your account without a phone or recovery code. If
        you did not ask for one, cancel it and change your password.
      </AppText>
      <ErrorBanner message={banner} />
      {notice ? (
        <AppText testID="recovery-requests-notice">{notice}</AppText>
      ) : null}
      {state.kind === 'loading' ? (
        <LoadingView label="Loading requests" />
      ) : null}
      {state.kind === 'error' ? (
        <>
          <ErrorBanner
            message={state.message}
            testID="recovery-requests-error"
          />
          <Button
            label="Try again"
            variant="secondary"
            onPress={reload}
            testID="recovery-requests-retry"
          />
        </>
      ) : null}
      {state.kind === 'loaded' && state.value.length === 0 ? (
        <EmptyState
          testID="recovery-requests-empty"
          title="No recovery requests"
          message="Nobody asked to recover your account."
        />
      ) : null}
      {state.kind === 'loaded'
        ? state.value.map((r) => {
            const open = r.status === 'pending' || r.status === 'approved';
            return (
              <View
                key={r.id}
                testID={`recovery-request-${r.id}`}
                style={{
                  padding: t.spacing.md,
                  borderRadius: t.radius.md,
                  backgroundColor: t.colors.surface,
                  gap: t.spacing.xs,
                }}
              >
                <AppText variant="title">
                  {STATUS_TEXT[r.status] ?? r.status}
                </AppText>
                <AppText variant="small">
                  Requested {new Date(r.requestedAt).toLocaleString()}
                </AppText>
                {r.status === 'pending' ? (
                  <AppText variant="small">
                    Cannot be approved before{' '}
                    {new Date(r.delayUntil).toLocaleString()}.
                  </AppText>
                ) : null}
                {open ? (
                  <Button
                    label="Cancel this request"
                    variant="danger"
                    onPress={() => cancel(r.id)}
                    testID={`recovery-request-cancel-${r.id}`}
                  />
                ) : null}
              </View>
            );
          })
        : null}
    </Screen>
  );
}

// ----------------------------------------- anonymous assisted request ----

const REASON_MAX = 500;

export function AssistedRecoveryScreen() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{
    email: string | null;
    reason: string | null;
  }>({ email: null, reason: null });
  const [banner, setBanner] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    // One line for the admin list / email (the backend refuses control characters).
    const trimmed = reason.replace(/\s+/g, ' ').trim();
    const next = {
      email: validateEmail(email),
      reason:
        trimmed.length > REASON_MAX
          ? `Use at most ${REASON_MAX} characters.`
          : null,
    };
    setErrors(next);
    setBanner(null);
    if (next.email || next.reason) return;
    try {
      await services().api.requestAssistedRecovery(
        email.trim(),
        trimmed.length > 0 ? trimmed : undefined,
      );
      setSent(true);
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  if (sent) {
    return (
      <Screen testID="assisted-recovery-screen">
        <AppText variant="heading">Request sent</AppText>
        <InfoBox testID="assisted-recovery-sent">
          <AppText>
            If an account exists for this email, we emailed it and told an
            administrator. For your safety an administrator can approve the
            request only after a waiting period (usually 24 hours) and after
            checking who you are.
          </AppText>
        </InfoBox>
        <AppText>
          When it is approved you get a one-time recovery ticket by email. Then
          choose “Use a recovery code”, switch to “I have a recovery ticket” and
          sign in with your password and the ticket.
        </AppText>
        <AppText variant="small">
          Did not ask for this? Use the cancel link in the email.
        </AppText>
        <Button
          label="Back to sign in"
          onPress={() => router.dismissTo('/sign-in')}
          testID="assisted-recovery-done"
        />
      </Screen>
    );
  }

  return (
    <Screen testID="assisted-recovery-screen">
      <AppText variant="heading">Ask an administrator</AppText>
      <InfoBox>
        <AppText>
          Use this only if you lost your phone AND have no recovery code. An
          administrator checks who you are; this takes at least a day. All your
          old phones will be signed out when you recover.
        </AppText>
      </InfoBox>
      <ErrorBanner message={banner} />
      <TextField
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoComplete="email"
        error={errors.email}
        testID="assisted-email"
      />
      <TextField
        label="What happened? (optional)"
        value={reason}
        onChangeText={setReason}
        multiline
        maxLength={REASON_MAX + 50}
        error={errors.reason}
        hint="For example: lost my phone on the train. Do not write passwords or codes here."
        testID="assisted-reason"
      />
      <Button label="Send request" onPress={submit} testID="assisted-submit" />
      <Button
        label="Back to sign in"
        variant="link"
        onPress={() => router.dismissTo('/sign-in')}
      />
    </Screen>
  );
}
