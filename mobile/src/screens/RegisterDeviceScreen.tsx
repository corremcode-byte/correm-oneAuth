import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ErrorCode, hasCode } from '../api/errors';
import { registerThisDevice } from '../features/auth/deviceRegistration';
import { useIntegrityStore } from '../stores/integrityStore';
import { userMessage } from '../features/errors/messages';
import { unsupportedPushPlatform } from '../push/pushPlatform';
import { pushTokenForRegistration } from '../push/pushRegistration';
import { isDeviceKeyError } from '../security/deviceKeyErrors';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import {
  AppText,
  Button,
  EmptyState,
  ErrorBanner,
  InfoBox,
  Screen,
} from '../ui/components';

/** Doc 4.3 steps 8-13: hardware key + POST /devices. */
export default function RegisterDeviceScreen() {
  const router = useRouter();
  const pending = useAuthStore((s) => s.pendingRegistration);
  const completeSignIn = useAuthStore((s) => s.completeSignIn);
  const [banner, setBanner] = useState<string | null>(null);
  const [mustRestart, setMustRestart] = useState(false);

  if (!pending) {
    return (
      <Screen testID="register-screen">
        <EmptyState
          testID="register-missing"
          title="Sign-in expired"
          message="Sign in again to register this phone."
          action={<Button label="Back to sign in" onPress={() => router.replace('/sign-in')} />}
        />
      </Screen>
    );
  }

  const register = async () => {
    setBanner(null);
    try {
      const s = services();
      // Phase 4: ask for notifications now and send the token with the
      // registration (no extra signed request later). Optional.
      const push = await pushTokenForRegistration(s.push ?? unsupportedPushPlatform);
      const result = await registerThisDevice({
        api: s.api,
        client: s.client,
        keys: s.keys,
        info: s.deviceInfo,
        storage: s.storage,
        ticket: pending,
        push,
        integrity: s.integrity,
      });
      // Phase 7: remember the server's integrity verdict for this phone.
      if (result.attestationStatus) {
        useIntegrityStore.getState().setDeviceStatus(result.attestationStatus);
        void s.storage.setIntegrityStatus?.(result.attestationStatus).catch(() => undefined);
      }
      completeSignIn(result);
      router.replace('/');
    } catch (error) {
      if (
        hasCode(error, ErrorCode.APPROVAL_NOT_AVAILABLE) ||
        hasCode(error, ErrorCode.APPROVAL_REQUIRED)
      ) {
        router.replace('/approval-required');
        return;
      }
      if (
        hasCode(error, ErrorCode.REGISTRATION_TICKET_INVALID) ||
        (isDeviceKeyError(error) && error.kind === 'not_found')
      ) {
        setMustRestart(true);
      }
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="register-screen">
      <AppText variant="heading">Register this phone</AppText>
      <AppText variant="muted">
        OneAuth creates a secure key that never leaves this phone. Your phone
        will ask for your fingerprint, face or PIN to confirm, and may ask to
        allow notifications so you can approve sign-ins.
      </AppText>
      <ErrorBanner message={banner} />
      {mustRestart ? (
        <Button
          label="Sign in again"
          onPress={() => router.replace('/sign-in')}
          testID="register-restart"
        />
      ) : (
        <Button label="Register this phone" onPress={register} testID="register-submit" />
      )}
      <InfoBox>
        <AppText variant="small">
          After this step you will see recovery codes once. Keep them somewhere
          safe: they are the only way back in if you lose this phone.
        </AppText>
      </InfoBox>
    </Screen>
  );
}
