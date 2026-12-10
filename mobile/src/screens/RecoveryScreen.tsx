import { useRouter } from 'expo-router';
import { useState } from 'react';
import { userMessage } from '../features/errors/messages';
import {
  normaliseRecoveryCode,
  validateEmail,
  validatePasswordPresent,
  validateRecoveryCode,
} from '../features/forms/validation';
import { useSensitiveScreen } from '../security/screenProtection';
import { services } from '../services/app';
import { useAuthStore } from '../stores/authStore';
import {
  AppText,
  Button,
  ErrorBanner,
  InfoBox,
  Screen,
  TextField,
} from '../ui/components';
import { RESEND_COOLDOWN_SECONDS } from './SignInScreen';

/** Assisted-recovery ticket from the approval email: 4 x 5 characters. */
export function validateRecoveryTicket(value: string): string | null {
  const compact = value.replace(/[\s-]/g, '');
  if (compact.length === 0) return 'Enter the recovery ticket from the email.';
  if (!/^[A-Za-z0-9]{20}$/.test(compact)) return 'That does not look like a recovery ticket.';
  return null;
}

/**
 * Lost phone (doc 4.8): password + recovery code -> email OTP -> new device.
 * Phase 5: or password + the one-time ticket of an approved assisted
 * recovery; no code at all -> "Ask an administrator".
 */
export default function RecoveryScreen() {
  useSensitiveScreen('recovery-use');
  const router = useRouter();
  const startOtp = useAuthStore((s) => s.startOtp);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'code' | 'ticket'>('code');
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [banner, setBanner] = useState<string | null>(null);

  const submit = async () => {
    const next = {
      email: validateEmail(email),
      password: validatePasswordPresent(password),
      code: mode === 'code' ? validateRecoveryCode(code) : validateRecoveryTicket(code),
    };
    setErrors(next);
    setBanner(null);
    if (next.email || next.password || next.code) return;
    try {
      const result =
        mode === 'code'
          ? await services().api.useRecoveryCode(email.trim(), password, normaliseRecoveryCode(code))
          : await services().api.useRecoveryTicket(email.trim(), password, normaliseRecoveryCode(code));
      const now = Date.now();
      startOtp({
        email: email.trim(),
        otpId: result.otpId,
        purpose: 'recovery',
        expiresAt: now + result.expiresIn * 1000,
        resendAvailableAt: now + RESEND_COOLDOWN_SECONDS * 1000,
      });
      setPassword('');
      setCode('');
      router.push('/verify-otp');
    } catch (error) {
      setBanner(userMessage(error));
    }
  };

  return (
    <Screen testID="recovery-screen">
      <AppText variant="heading">
        {mode === 'code' ? 'Use a recovery code' : 'Use a recovery ticket'}
      </AppText>
      <InfoBox>
        <AppText>
          {mode === 'code'
            ? 'Each recovery code works once. Your other phones will be signed out and this phone becomes your device.'
            : 'Use the one-time ticket from the email you got when an administrator approved your request. Your other phones will be signed out.'}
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
        testID="recovery-email"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secret
        error={errors.password}
        testID="recovery-password"
      />
      <TextField
        label={mode === 'code' ? 'Recovery code' : 'Recovery ticket'}
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        error={errors.code}
        hint={mode === 'code' ? 'Looks like ABCDE-12345' : 'Looks like ABCDE-FGHJK-MNPQR-STVWX'}
        testID="recovery-code"
      />
      <Button label="Continue" onPress={submit} testID="recovery-submit" />
      <Button
        label={mode === 'code' ? 'I have a recovery ticket from an administrator' : 'I have a recovery code'}
        variant="link"
        onPress={() => {
          setMode(mode === 'code' ? 'ticket' : 'code');
          setCode('');
          setErrors({});
        }}
        testID="recovery-mode-toggle"
      />
      <Button
        label="No recovery code? Ask an administrator"
        variant="link"
        onPress={() => router.push('/assisted-recovery')}
        testID="recovery-assisted"
      />
      <Button label="Back to sign in" variant="link" onPress={() => router.replace('/sign-in')} />
    </Screen>
  );
}
