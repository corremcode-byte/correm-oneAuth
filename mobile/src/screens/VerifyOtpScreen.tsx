import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ErrorCode, hasCode, isApiError } from '../api/errors';
import { formatWait, userMessage } from '../features/errors/messages';
import { normaliseOtp, validateOtp } from '../features/forms/validation';
import { useCountdown } from '../hooks/useCountdown';
import { services } from '../services/app';
import { maskEmail, useAuthStore } from '../stores/authStore';
import { Clock, MailCheck } from 'lucide-react-native';
import { View } from 'react-native';
import {
  AppText,
  Button,
  EmptyState,
  ErrorBanner,
  Screen,
} from '../ui/components';
import { OtpBoxes, ScreenHeader } from '../ui/kit';
import { useTheme } from '../ui/theme';
import { RESEND_COOLDOWN_SECONDS } from './SignInScreen';

export default function VerifyOtpScreen() {
  const router = useRouter();
  const t = useTheme();
  const pending = useAuthStore((s) => s.pendingOtp);
  const updateOtp = useAuthStore((s) => s.updateOtp);
  const setPendingRegistration = useAuthStore((s) => s.setPendingRegistration);
  const [code, setCode] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const resendIn = useCountdown(pending?.resendAvailableAt ?? null);
  const expiresIn = useCountdown(pending?.expiresAt ?? null);

  if (!pending) {
    return (
      <Screen testID="otp-screen">
        <EmptyState
          testID="otp-missing"
          title="Sign-in expired"
          message="Start again to get a new code."
          action={
            <Button label="Back to sign in" onPress={() => router.replace('/sign-in')} />
          }
        />
      </Screen>
    );
  }

  const submit = async () => {
    const problem = validateOtp(code);
    setFieldError(problem);
    setBanner(null);
    setInfo(null);
    if (problem) return;
    try {
      const result = await services().api.verifyOtp(pending.otpId, code);
      setPendingRegistration({
        registrationTicket: result.registrationTicket,
        nonce: result.nonce,
        expiresAt: Date.now() + result.expiresIn * 1000,
      });
      router.replace('/register-device');
    } catch (error) {
      setCode('');
      setBanner(userMessage(error));
    }
  };

  const resend = async () => {
    setBanner(null);
    setInfo(null);
    try {
      await services().api.resendOtp(pending.otpId);
      const now = Date.now();
      updateOtp({
        resendAvailableAt: now + RESEND_COOLDOWN_SECONDS * 1000,
        expiresAt: now + 5 * 60 * 1000,
      });
      setInfo('A new code is on its way.');
    } catch (error) {
      if (
        hasCode(error, ErrorCode.OTP_RESEND_TOO_SOON) &&
        isApiError(error) &&
        error.retryAfterSeconds
      ) {
        updateOtp({ resendAvailableAt: Date.now() + error.retryAfterSeconds * 1000 });
      }
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="otp-screen">
      <ScreenHeader
        icon={<MailCheck size={28} color={t.colors.primary} strokeWidth={1.75} />}
        title="Check your email"
        subtitle={`We sent a 6-digit code to ${maskEmail(pending.email)}.`}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Clock size={16} color={expiresIn > 0 ? t.colors.textMuted : t.colors.danger} strokeWidth={2} />
        <AppText variant="small" style={expiresIn > 0 ? undefined : { color: t.colors.danger }} testID="otp-expiry">
          {expiresIn > 0 ? `It expires in ${formatWait(expiresIn)}.` : 'The code has expired; ask for a new one.'}
        </AppText>
      </View>
      <ErrorBanner message={banner} />
      {info ? (
        <AppText accessibilityLiveRegion="polite" testID="otp-info">
          {info}
        </AppText>
      ) : null}
      <OtpBoxes
        label="6-digit code"
        value={code}
        onChangeText={(v) => setCode(normaliseOtp(v))}
        error={fieldError}
        testID="otp-code"
        onSubmitEditing={() => void submit()}
      />
      <Button label="Verify" onPress={submit} testID="otp-submit" />
      <Button
        label={resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
        variant="secondary"
        disabled={resendIn > 0}
        onPress={resend}
        testID="otp-resend"
      />
      <Button
        label="Use a different account"
        variant="link"
        onPress={() => router.replace('/sign-in')}
      />
    </Screen>
  );
}
